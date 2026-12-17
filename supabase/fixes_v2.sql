-- ============================================================================
--  BunkSoft — v2.0.0: the Manager runs the bunk, the day closes, oil purchase
--  bills.  Subsel Tech Solutions Pvt Ltd
--
--  Run AFTER fixes_tracker.sql, in the Supabase SQL editor. Safe to run on a
--  database with data, and safe to run more than once.
--
--  On screen a bunk has two logins: Admin (the database's owner and manager
--  roles) and Manager (the database's operator role).
--
--   1. The Manager may change Settings like an Admin: bunk details, shifts,
--      expense types, products, rates, tanks, nozzles, opening stock, oils
--      and oil stock.
--   2. Close day. At the end of a day it is closed; from then on a Manager
--      cannot add, change or remove anything dated that day — the database
--      answers "The day is closed. Contact admin." An Admin may still change
--      it, and may reopen it.
--   3. Oil purchase bills: several oils bought from one supplier as one bill,
--      with the payment mode, what was paid and what is still owed.
-- ============================================================================

-- ------------------------------------------------- 1. the Manager configures
-- products, tanks, nozzles: add a policy for the operator role. Policies OR
-- together, so the Admin's existing ones are untouched.
do $$
declare t text;
begin
  foreach t in array array['products','tanks','nozzles'] loop
    execute format('drop policy if exists %I_write_mgr on public.%I', t, t);
    execute format($f$create policy %I_write_mgr on public.%I for all
      using (public.has_bunk_role(bunk_id, array['operator']::public.member_role[]))
      with check (public.has_bunk_role(bunk_id, array['operator']::public.member_role[]))$f$, t, t);
  end loop;
end $$;

drop policy if exists bunks_update_mgr on public.bunks;
create policy bunks_update_mgr on public.bunks
  for update using (public.has_bunk_role(id, array['operator']::public.member_role[]))
  with check (public.has_bunk_role(id, array['operator']::public.member_role[]));

drop policy if exists oil_products_ins_mgr on public.oil_products;
drop policy if exists oil_products_upd_mgr on public.oil_products;
create policy oil_products_ins_mgr on public.oil_products for insert
  with check (public.has_bunk_role(bunk_id, array['operator']::public.member_role[]));
create policy oil_products_upd_mgr on public.oil_products for update
  using (public.has_bunk_role(bunk_id, array['operator']::public.member_role[]))
  with check (public.has_bunk_role(bunk_id, array['operator']::public.member_role[]));

-- The sanity trigger, as in fixes_nov.sql, except that revising the rate
-- board is now open to every member (the Manager included).
create or replace function public.trg_row_sane()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cap numeric; have numeric; room numeric; seen date;
  latest date := public.ist_today() + case when tg_table_name = 'business_days' then 1 else 0 end;
begin
  if new.day > latest then
    raise exception 'Entries cannot be dated in the future (%).', to_char(new.day, 'DD Mon YYYY')
      using errcode = 'check_violation';
  end if;

  if tg_table_name = 'fuel_receipts' then
    if coalesce(new.qty, 0) <= 0 then
      raise exception 'The quantity received must be more than zero.' using errcode = 'check_violation';
    end if;
    if coalesce(new.rate, 0) <= 0 then
      raise exception 'The purchase rate must be more than zero.' using errcode = 'check_violation';
    end if;
    if nullif(btrim(new.invoice_no), '') is not null then
      select r.day into seen from public.fuel_receipts r
      where r.bunk_id = new.bunk_id and r.id <> new.id
        and lower(btrim(r.invoice_no)) = lower(btrim(new.invoice_no)) limit 1;
      if found then
        raise exception 'Invoice % is already recorded, on %.', btrim(new.invoice_no), to_char(seen, 'DD Mon YYYY')
          using errcode = 'unique_violation';
      end if;
    end if;
    if tg_op = 'INSERT' then
      select t.capacity, greatest(t.current_stock, 0) into cap, have
      from public.tanks t where t.id = new.tank_id;
      room := cap - have;
      if cap is not null and new.qty > room + 0.5 then
        raise exception 'This tank holds % L and already has % L, so only % L fits. Record a dip first if the book stock is wrong.',
          round(cap), round(have), round(greatest(room, 0)) using errcode = 'check_violation';
      end if;
    end if;

  elsif tg_table_name in ('expenses', 'cash_deposits') then
    if coalesce(new.amount, 0) <= 0 then
      raise exception 'The amount must be more than zero.' using errcode = 'check_violation';
    end if;

  elsif tg_table_name = 'credit_txns' then
    if coalesce(new.amount, 0) <= 0 then
      raise exception 'The amount must be more than zero.' using errcode = 'check_violation';
    end if;
    if coalesce(new.qty, 0) < 0 then
      raise exception 'Litres cannot be negative.' using errcode = 'check_violation';
    end if;

  elsif tg_table_name = 'shifts' then
    if least(new.cash, new.card, new.upi, new.bank, new.other_amount, new.other_cost) < 0 then
      raise exception 'Cash, card, UPI, bank and other figures cannot be negative.' using errcode = 'check_violation';
    end if;

  elsif tg_table_name = 'dip_readings' then
    if coalesce(new.dip_qty, 0) < 0 then
      raise exception 'A dip cannot be negative.' using errcode = 'check_violation';
    end if;

  elsif tg_table_name = 'business_days' then
    if coalesce(new.opening_cash, 0) < 0 or coalesce(new.cash_counted, 0) < 0 then
      raise exception 'Cash figures cannot be negative.' using errcode = 'check_violation';
    end if;
    if tg_op = 'UPDATE' and new.rates is distinct from old.rates
       and not public.is_bunk_member(new.bunk_id) and auth.uid() is not null then
      raise exception 'You are not a member of this bunk.' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;

-- opening stock of a new tank
create or replace function public.set_opening_stock(p_bunk uuid, p_tank uuid, p_qty numeric)
returns numeric language plpgsql security definer set search_path = public, pg_temp as $$
declare cap numeric; was numeric;
begin
  if not public.is_bunk_member(p_bunk) then
    raise exception 'You are not a member of this bunk.' using errcode = 'insufficient_privilege';
  end if;
  if p_qty is null or p_qty < 0 then
    raise exception 'Enter the litres in the tank.' using errcode = 'check_violation';
  end if;
  select capacity, current_stock into cap, was from public.tanks
  where id = p_tank and bunk_id = p_bunk for update;
  if not found then raise exception 'No such tank.'; end if;
  if p_qty > cap then
    raise exception 'This tank holds only % L.', round(cap) using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.readings      where tank_id = p_tank)
     or exists (select 1 from public.fuel_receipts where tank_id = p_tank)
     or exists (select 1 from public.dip_readings  where tank_id = p_tank) then
    raise exception 'This tank already has sales, deliveries or dips on record. Correct its stock with a dip reading on the Stock page.'
      using errcode = 'check_violation';
  end if;
  update public.tanks set current_stock = p_qty where id = p_tank;
  insert into public.bunk_audit(bunk_id, actor, actor_name, actor_role, table_name, op, row_id, old_row, new_row)
  values (p_bunk, auth.uid(),
          (select p.full_name from public.profiles p where p.id = auth.uid()),
          public.bunk_role(p_bunk)::text, 'tanks', 'OPENING_STOCK', p_tank,
          jsonb_build_object('current_stock', was), jsonb_build_object('current_stock', p_qty));
  return p_qty;
end $$;
grant execute on function public.set_opening_stock(uuid, uuid, numeric) to authenticated;

-- oil stock in (one oil). As in fixes_dec.sql; members may use it, the
-- Manager on today and yesterday.
create or replace function public.add_oil_stock(
  p_bunk uuid, p_oil uuid, p_qty numeric, p_day date default null, p_note text default null,
  p_rate numeric default null, p_opening boolean default false
) returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_day date := coalesce(p_day, public.ist_today()); v_stock numeric;
begin
  if not public.in_op_window(p_bunk, v_day) then
    raise exception 'You do not have permission to add stock on this date. Contact admin.' using errcode = 'insufficient_privilege';
  end if;
  if p_qty is null or p_qty <= 0 or p_qty <> trunc(p_qty) then
    raise exception 'Enter a whole number of pieces to add.' using errcode = 'check_violation';
  end if;
  if v_day > public.ist_today() then
    raise exception 'Entries cannot be dated in the future.' using errcode = 'check_violation';
  end if;
  if p_rate is not null and p_rate < 0 then
    raise exception 'The purchase rate cannot be negative.' using errcode = 'check_violation';
  end if;
  if not coalesce(p_opening, false) and (p_rate is null or p_rate <= 0) then
    raise exception 'Enter the purchase rate — it goes on the day''s purchase invoice.' using errcode = 'check_violation';
  end if;
  update public.oil_products
     set stock = stock + p_qty,
         buy_rate = case when coalesce(p_rate, 0) > 0 then p_rate else buy_rate end
   where id = p_oil and bunk_id = p_bunk and not archived
  returning stock into v_stock;
  if not found then raise exception 'No such oil.'; end if;
  insert into public.oil_moves(bunk_id, oil_id, day, kind, qty, rate, ref)
  values (p_bunk, p_oil, v_day, case when coalesce(p_opening, false) then 'opening' else 'stock' end,
          p_qty, nullif(p_rate, 0), nullif(trim(coalesce(p_note, '')), ''));
  return v_stock;
end $$;
revoke all on function public.add_oil_stock(uuid, uuid, numeric, date, text, numeric, boolean) from public, anon;
grant execute on function public.add_oil_stock(uuid, uuid, numeric, date, text, numeric, boolean) to authenticated;

-- ---------------------------------------------------------- 2. close the day
alter table public.business_days add column if not exists closed         boolean not null default false;
alter table public.business_days add column if not exists closed_at      timestamptz;
alter table public.business_days add column if not exists closed_by      uuid;
alter table public.business_days add column if not exists closed_by_name text;

create or replace function public.day_closed(b uuid, d date)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select closed from public.business_days where bunk_id = b and day = d), false);
$$;
grant execute on function public.day_closed(uuid, date) to authenticated;

create or replace function public.close_day(p_bunk uuid, p_day date)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_name text; v_at timestamptz := now();
begin
  if not public.is_bunk_member(p_bunk) then
    raise exception 'You are not a member of this bunk.' using errcode = 'insufficient_privilege';
  end if;
  if not public.in_op_window(p_bunk, p_day) then
    raise exception 'Managers can close today and yesterday only. Contact admin.' using errcode = 'insufficient_privilege';
  end if;
  if p_day > public.ist_today() then
    raise exception 'A day in the future cannot be closed.' using errcode = 'check_violation';
  end if;
  if public.day_closed(p_bunk, p_day) then
    raise exception 'This day is already closed.' using errcode = 'check_violation';
  end if;
  select coalesce(nullif(p.full_name, ''), u.email) into v_name
    from auth.users u left join public.profiles p on p.id = u.id where u.id = auth.uid();
  insert into public.business_days(bunk_id, day, closed, closed_at, closed_by, closed_by_name)
  values (p_bunk, p_day, true, v_at, auth.uid(), v_name)
  on conflict (bunk_id, day) do update
    set closed = true, closed_at = v_at, closed_by = auth.uid(), closed_by_name = v_name;
  return jsonb_build_object('closed_at', v_at, 'closed_by', v_name);
end $$;

create or replace function public.reopen_day(p_bunk uuid, p_day date)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_bunk_manager(p_bunk) then
    raise exception 'Only an admin can reopen a closed day.' using errcode = 'insufficient_privilege';
  end if;
  update public.business_days set closed = false, closed_at = null, closed_by = null, closed_by_name = null
   where bunk_id = p_bunk and day = p_day;
end $$;
revoke all on function public.close_day(uuid, date)  from public, anon;
revoke all on function public.reopen_day(uuid, date) from public, anon;
grant execute on function public.close_day(uuid, date)  to authenticated;
grant execute on function public.reopen_day(uuid, date) to authenticated;

-- The lock. For the Manager (operator role) nothing dated a closed day may be
-- added, changed or removed, whichever way it is written — directly or
-- through any of the functions above. An Admin is not stopped.
create or replace function public.trg_day_lock()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare b uuid; d date; d_old date;
begin
  if auth.uid() is null then return coalesce(new, old); end if;      -- SQL editor, service key
  b := case when tg_op = 'DELETE' then old.bunk_id else new.bunk_id end;
  if public.bunk_role(b) is distinct from 'operator' then return coalesce(new, old); end if;

  if tg_table_name = 'business_days' then
    if tg_op in ('UPDATE','DELETE') and old.closed then
      raise exception 'The day % is closed. Contact admin to make changes.', to_char(old.day, 'DD Mon YYYY')
        using errcode = 'insufficient_privilege';
    end if;
    return coalesce(new, old);
  end if;

  if tg_table_name = 'readings' then
    select s.day into d from public.shifts s
     where s.id = case when tg_op = 'DELETE' then old.shift_id else new.shift_id end;
  else
    d := case when tg_op = 'DELETE' then old.day else new.day end;
    if tg_op = 'UPDATE' then d_old := old.day; end if;
  end if;

  if (d is not null and public.day_closed(b, d)) or (d_old is not null and public.day_closed(b, d_old)) then
    raise exception 'The day % is closed. Contact admin to make changes.', to_char(coalesce(d, d_old), 'DD Mon YYYY')
      using errcode = 'insufficient_privilege';
  end if;
  return coalesce(new, old);
end $$;
revoke execute on function public.trg_day_lock() from public, anon, authenticated;

-- ----------------------------------------------------- 3. oil purchase bills
create table if not exists public.oil_purchases (
  id            uuid primary key default gen_random_uuid(),
  bunk_id       uuid not null references public.bunks(id) on delete cascade,
  day           date not null,
  bill_no       integer not null,
  supplier      text,
  supplier_bill text,
  items         jsonb not null default '[]'::jsonb,   -- [{oil_id,name,qty,rate,gst,amount}]
  total         numeric(12,2) not null default 0,     -- rates include GST
  gst           numeric(12,2) not null default 0,     -- the GST inside the total
  mode          text not null check (mode in ('Cash','Credit','UPI','Bank transfer','Cheque')),
  paid          numeric(12,2) not null default 0,
  note          text,
  voided        boolean not null default false,
  voided_at     timestamptz,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  unique (bunk_id, bill_no),
  constraint oil_purchases_paid_check check (paid >= 0 and paid <= total)
);
create index if not exists oil_purchases_bunk_day_idx on public.oil_purchases(bunk_id, day);
alter table public.oil_purchases enable row level security;
drop policy if exists oil_purchases_read on public.oil_purchases;
create policy oil_purchases_read on public.oil_purchases for select using (public.is_bunk_member(bunk_id));
revoke all on public.oil_purchases from anon, authenticated;
grant select on public.oil_purchases to authenticated;      -- written only by the functions below

alter table public.oil_moves add column if not exists purchase_id uuid references public.oil_purchases(id) on delete set null;

-- the lock covers every dated table
do $$
declare t text;
begin
  foreach t in array array['business_days','shifts','readings','credit_txns','fuel_receipts','dip_readings',
                           'expenses','cash_deposits','stock_additions','oil_sales','oil_moves','oil_purchases'] loop
    execute format('drop trigger if exists %I_day_lock on public.%I', t, t);
    execute format('create trigger %I_day_lock before insert or update or delete on public.%I
      for each row execute function public.trg_day_lock()', t, t);
  end loop;
end $$;

-- One purchase bill. p_buy: {supplier, supplier_bill, mode, paid, note,
-- items:[{oil_id, qty, rate}]}. Rates are per piece and include GST.
create or replace function public.record_oil_purchase(p_bunk uuid, p_day date, p_buy jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  it jsonb; o record; v_items jsonb := '[]'::jsonb; v_total numeric := 0; v_gst numeric := 0;
  v_mode text := coalesce(nullif(p_buy->>'mode', ''), 'Cash'); v_paid numeric; v_bill int;
  v_id uuid := gen_random_uuid(); v_amt numeric; v_qty numeric; v_rate numeric;
  v_ref text := nullif(trim(coalesce(p_buy->>'supplier_bill', '')), '');
begin
  if not public.in_op_window(p_bunk, p_day) then
    raise exception 'You do not have permission to buy on this date. Contact admin.' using errcode = 'insufficient_privilege';
  end if;
  if p_day > public.ist_today() then
    raise exception 'Entries cannot be dated in the future.' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_buy->'items') is distinct from 'array' or jsonb_array_length(p_buy->'items') = 0 then
    raise exception 'The purchase cart is empty.' using errcode = 'check_violation';
  end if;
  if v_mode not in ('Cash','Credit','UPI','Bank transfer','Cheque') then
    raise exception 'Choose how the supplier was paid.' using errcode = 'check_violation';
  end if;

  for it in
    select jsonb_build_object('oil_id', x->>'oil_id', 'qty', sum((x->>'qty')::numeric), 'rate', max((x->>'rate')::numeric))
      from jsonb_array_elements(p_buy->'items') x group by x->>'oil_id' order by x->>'oil_id'
  loop
    v_qty := (it->>'qty')::numeric; v_rate := (it->>'rate')::numeric;
    if v_qty is null or v_qty <= 0 or v_qty <> trunc(v_qty) then
      raise exception 'Quantities must be whole numbers above zero.' using errcode = 'check_violation';
    end if;
    if v_rate is null or v_rate <= 0 then
      raise exception 'Every oil needs its purchase rate.' using errcode = 'check_violation';
    end if;
    select * into o from public.oil_products
     where id = (it->>'oil_id')::uuid and bunk_id = p_bunk and not archived for update;
    if not found then raise exception 'An oil in the cart is no longer on the list.'; end if;
    v_amt := round(v_qty * v_rate, 2);
    v_items := v_items || jsonb_build_object('oil_id', o.id, 'name', o.name, 'sku', o.sku, 'qty', v_qty,
      'rate', v_rate, 'gst', o.gst, 'amount', v_amt);
    v_total := v_total + v_amt;
    v_gst := v_gst + round(v_amt - v_amt / (1 + coalesce(o.gst, 0) / 100), 2);
  end loop;

  v_paid := case when p_buy ? 'paid' and nullif(p_buy->>'paid', '') is not null then (p_buy->>'paid')::numeric
                 when v_mode = 'Credit' then 0 else v_total end;
  if v_paid < 0 or v_paid > v_total + 0.009 then
    raise exception 'The amount paid must be between 0 and the bill total, %.', v_total using errcode = 'check_violation';
  end if;
  v_paid := least(v_paid, v_total);

  perform pg_advisory_xact_lock(hashtext('oil_purchase:' || p_bunk::text));
  select coalesce(max(bill_no), 0) + 1 into v_bill from public.oil_purchases where bunk_id = p_bunk;

  insert into public.oil_purchases(id, bunk_id, day, bill_no, supplier, supplier_bill, items, total, gst, mode, paid, note)
  values (v_id, p_bunk, p_day, v_bill, nullif(trim(coalesce(p_buy->>'supplier', '')), ''), v_ref,
          v_items, v_total, v_gst, v_mode, v_paid, nullif(trim(coalesce(p_buy->>'note', '')), ''));

  for it in select * from jsonb_array_elements(v_items) loop
    update public.oil_products set stock = stock + (it->>'qty')::numeric, buy_rate = (it->>'rate')::numeric
     where id = (it->>'oil_id')::uuid;
    insert into public.oil_moves(bunk_id, oil_id, day, kind, qty, rate, ref, purchase_id)
    values (p_bunk, (it->>'oil_id')::uuid, p_day, 'stock', (it->>'qty')::numeric, (it->>'rate')::numeric,
            coalesce(v_ref, 'PB-' || v_bill), v_id);
  end loop;

  return jsonb_build_object('id', v_id, 'bill_no', v_bill, 'total', v_total, 'gst', v_gst,
                            'paid', v_paid, 'balance', v_total - v_paid, 'mode', v_mode);
end $$;

-- Cancel a purchase bill: its pieces come back out of stock (refused if they
-- have been sold), the bill stays on record marked cancelled.
create or replace function public.void_oil_purchase(p_bunk uuid, p_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare pb record; m record; o record;
begin
  select * into pb from public.oil_purchases where id = p_id and bunk_id = p_bunk for update;
  if not found then raise exception 'No such purchase bill.'; end if;
  if not public.in_op_window(p_bunk, pb.day) then
    raise exception 'You do not have permission to change a purchase on this date. Contact admin.' using errcode = 'insufficient_privilege';
  end if;
  if pb.voided then raise exception 'This bill is already cancelled.'; end if;
  for m in select * from public.oil_moves where purchase_id = p_id for update loop
    select * into o from public.oil_products where id = m.oil_id for update;
    if o.stock < m.qty then
      raise exception 'Only % of % are in stock now — the rest were sold. The bill cannot be cancelled.',
        round(greatest(o.stock, 0)), o.name using errcode = 'check_violation';
    end if;
    update public.oil_products set stock = stock - m.qty where id = m.oil_id;
    delete from public.oil_moves where id = m.id;
  end loop;
  update public.oil_purchases set voided = true, voided_at = now() where id = p_id;
end $$;

-- A line that belongs to a purchase bill comes off with the bill, not alone.
create or replace function public.remove_oil_stock(p_bunk uuid, p_move uuid)
returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare m record; o record; v_bill int;
begin
  select * into m from public.oil_moves where id = p_move and bunk_id = p_bunk and kind in ('stock','opening') for update;
  if not found then raise exception 'No such purchase line.'; end if;
  if not public.in_op_window(p_bunk, m.day) then
    raise exception 'You do not have permission to change a purchase on this date. Contact admin.' using errcode = 'insufficient_privilege';
  end if;
  if m.purchase_id is not null then
    select bill_no into v_bill from public.oil_purchases where id = m.purchase_id;
    raise exception 'This line is on purchase bill #%. Cancel that bill instead.', v_bill using errcode = 'check_violation';
  end if;
  select * into o from public.oil_products where id = m.oil_id for update;
  if o.stock < m.qty then
    raise exception 'Only % of % are in stock now — the rest were sold. It cannot come off the invoice.',
      round(greatest(o.stock, 0)), o.name using errcode = 'check_violation';
  end if;
  update public.oil_products set stock = stock - m.qty where id = m.oil_id;
  delete from public.oil_moves where id = m.id;
  insert into public.bunk_audit(bunk_id, actor, actor_name, actor_role, table_name, op, row_id, old_row, new_row)
  values (p_bunk, auth.uid(), (select p.full_name from public.profiles p where p.id = auth.uid()),
          public.bunk_role(p_bunk)::text, 'oil_moves', 'DELETE', m.id,
          to_jsonb(m) || jsonb_build_object('name', o.name), null);
  return o.stock - m.qty;
end $$;

revoke all on function public.record_oil_purchase(uuid, date, jsonb) from public, anon;
revoke all on function public.void_oil_purchase(uuid, uuid)         from public, anon;
revoke all on function public.remove_oil_stock(uuid, uuid)          from public, anon;
grant execute on function public.record_oil_purchase(uuid, date, jsonb) to authenticated;
grant execute on function public.void_oil_purchase(uuid, uuid)         to authenticated;
grant execute on function public.remove_oil_stock(uuid, uuid)          to authenticated;

notify pgrst, 'reload schema';
