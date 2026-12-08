-- ############################################################################
-- #  BunkSoft — December 2026 update  (v1.6.0)                                #
-- #                                                                          #
-- #  RUN ORDER:  schema -> admin -> fixes -> lock_signups -> fixes_nov       #
-- #              -> fixes_dec  (this file)                                   #
-- #                                                                          #
-- #  Safe to run again. Deploy the web app first, then run this.             #
-- #                                                                          #
-- #  1. Add stock: litres put into a tank without a tanker invoice            #
-- #  2. Lubricant oils: products, stock, sales with bills, credit sales       #
-- #  3. Oil purchase invoices: one per day (added 7 Dec — run this again)    #
-- ############################################################################

-- ============================================================================
--  1. Add stock
--
--  A dip SETS a tank to what was measured. Decantation adds a tanker load and
--  restates the product's purchase cost. Owners also asked for a plain "put
--  this many litres in": book stock 2,400 + 1,000 = 3,400, with no invoice,
--  no rate and nothing else touched — not purchases, not margin, not P&L.
--
--  The addition starts from the stock shown on screen, which is never below
--  zero: a tank whose meters ran past its book figure shows 0 L, and adding
--  1,000 L to it leaves 1,000 L, as the owner expects.
-- ============================================================================
create table if not exists public.stock_additions (
  id         uuid primary key default gen_random_uuid(),
  bunk_id    uuid not null references public.bunks(id) on delete cascade,
  day        date not null,
  tank_id    uuid not null references public.tanks(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  qty        numeric(12,2) not null check (qty > 0),
  book_qty   numeric(12,2) not null,           -- book stock just before
  applied    numeric(12,2) not null,           -- what the tank actually moved by
  note       text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists stock_additions_bunk_day_idx on public.stock_additions(bunk_id, day);

alter table public.stock_additions enable row level security;
drop policy if exists stock_additions_read   on public.stock_additions;
drop policy if exists stock_additions_delete on public.stock_additions;
create policy stock_additions_read on public.stock_additions
  for select using (public.is_bunk_member(bunk_id));
create policy stock_additions_delete on public.stock_additions
  for delete using (public.is_bunk_manager(bunk_id));
-- rows are written only by add_tank_stock(), which checks everything
revoke all on public.stock_additions from anon, authenticated;
grant select, delete on public.stock_additions to authenticated;

create or replace function public.add_tank_stock(
  p_bunk uuid, p_day date, p_tank uuid, p_qty numeric, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare t record; v_id uuid; v_new numeric;
begin
  if not public.in_op_window(p_bunk, p_day) then
    raise exception 'You do not have permission to add stock on this date.' using errcode = 'insufficient_privilege';
  end if;
  if p_day > public.ist_today() then
    raise exception 'Entries cannot be dated in the future.' using errcode = 'check_violation';
  end if;
  if p_qty is null or p_qty <= 0 then
    raise exception 'Enter the litres to add.' using errcode = 'check_violation';
  end if;
  select * into t from public.tanks where id = p_tank and bunk_id = p_bunk for update;
  if not found then raise exception 'No such tank.'; end if;
  v_new := greatest(t.current_stock, 0) + p_qty;
  if t.capacity > 0 and v_new > t.capacity + 0.5 then
    raise exception '% holds % L. It has % L, so at most % L more can go in.',
      t.name, round(t.capacity), round(greatest(t.current_stock, 0)),
      round(t.capacity - greatest(t.current_stock, 0)) using errcode = 'check_violation';
  end if;
  insert into public.stock_additions(bunk_id, day, tank_id, product_id, qty, book_qty, applied, note)
  values (p_bunk, p_day, p_tank, t.product_id, p_qty, t.current_stock, v_new - t.current_stock,
          nullif(trim(coalesce(p_note, '')), ''))
  returning id into v_id;
  update public.tanks set current_stock = v_new where id = p_tank;
  return jsonb_build_object('id', v_id, 'before', greatest(t.current_stock, 0), 'added', p_qty, 'after', v_new);
end $$;

-- Deleting an addition means it was entered by mistake: take it back out,
-- unless a later dip has already measured the tank.
create or replace function public.trg_addition_undo()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.dip_readings d
             where d.tank_id = old.tank_id and d.taken_at > old.created_at) then
    return old;
  end if;
  update public.tanks set current_stock = current_stock - old.applied where id = old.tank_id;
  return old;
end $$;
drop trigger if exists additions_undo on public.stock_additions;
create trigger additions_undo after delete on public.stock_additions
  for each row execute function public.trg_addition_undo();

-- ============================================================================
--  2. Lubricant oils
--
--  Packed goods sold over the counter: 2T oil, 20/40, coolant, distilled
--  water. Counted in pieces, not litres, and kept apart from fuel so nothing
--  in the fuel stock, shifts or P&L changes. A credit sale goes on the
--  customer's ledger like any other credit sale.
-- ============================================================================
create table if not exists public.oil_products (
  id         uuid primary key default gen_random_uuid(),
  bunk_id    uuid not null references public.bunks(id) on delete cascade,
  name       text not null check (length(trim(name)) > 0),
  sku        text not null default 'OIL',
  price      numeric(10,2) not null default 0 check (price >= 0),
  gst        numeric(5,2)  not null default 18 check (gst >= 0 and gst <= 28),
  stock      numeric(12,2) not null default 0,  -- kept by the functions below
  min_level  numeric(12,2) not null default 0 check (min_level >= 0),
  sort_order int not null default 0,
  archived   boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists oil_products_name_uq
  on public.oil_products(bunk_id, lower(trim(name))) where not archived;

create table if not exists public.oil_moves (
  id         uuid primary key default gen_random_uuid(),
  bunk_id    uuid not null references public.bunks(id) on delete cascade,
  oil_id     uuid not null references public.oil_products(id) on delete cascade,
  day        date not null,
  kind       text not null check (kind in ('stock','sale','void')),
  qty        numeric(12,2) not null,            -- + in, - out
  sale_id    uuid,
  note       text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists oil_moves_bunk_day_idx on public.oil_moves(bunk_id, day);

-- Purchase invoices (7 Dec): every oil bought on a day is one invoice for that
-- day. Each stock-in carries what it cost and the supplier's bill number; an
-- oil's opening stock is kept apart, because it was not bought that day.
alter table public.oil_moves add column if not exists rate numeric(10,2);
alter table public.oil_moves add column if not exists ref  text;
alter table public.oil_moves drop constraint if exists oil_moves_rate_check;
alter table public.oil_moves add constraint oil_moves_rate_check check (rate is null or rate >= 0);
alter table public.oil_moves drop constraint if exists oil_moves_kind_check;
alter table public.oil_moves add constraint oil_moves_kind_check
  check (kind in ('stock','opening','sale','void'));
alter table public.oil_products add column if not exists buy_rate numeric(10,2) not null default 0;
create index if not exists oil_moves_purchase_idx on public.oil_moves(bunk_id, day) where kind = 'stock';

create table if not exists public.oil_sales (
  id            uuid primary key default gen_random_uuid(),
  bunk_id       uuid not null references public.bunks(id) on delete cascade,
  day           date not null,
  bill_no       int  not null,
  customer_name text,
  phone         text,
  mode          text not null check (mode in ('Cash','UPI','Card','Credit')),
  customer_id   uuid references public.credit_customers(id) on delete set null,
  credit_txn_id uuid references public.credit_txns(id) on delete set null,
  items         jsonb not null,                 -- [{oil_id,name,sku,qty,price,gst,amount}]
  total         numeric(14,2) not null,
  discount      numeric(14,2) not null default 0 check (discount >= 0),
  grand_total   numeric(14,2) not null check (grand_total >= 0),
  voided        boolean not null default false,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  unique (bunk_id, bill_no)
);
create index if not exists oil_sales_bunk_day_idx on public.oil_sales(bunk_id, day);

alter table public.oil_products enable row level security;
alter table public.oil_moves    enable row level security;
alter table public.oil_sales    enable row level security;

drop policy if exists oil_products_read  on public.oil_products;
drop policy if exists oil_products_ins   on public.oil_products;
drop policy if exists oil_products_upd   on public.oil_products;
drop policy if exists oil_moves_read     on public.oil_moves;
drop policy if exists oil_sales_read     on public.oil_sales;
create policy oil_products_read on public.oil_products for select using (public.is_bunk_member(bunk_id));
create policy oil_products_ins  on public.oil_products for insert with check (public.is_bunk_manager(bunk_id));
create policy oil_products_upd  on public.oil_products for update using (public.is_bunk_manager(bunk_id))
                                                              with check (public.is_bunk_manager(bunk_id));
create policy oil_moves_read    on public.oil_moves    for select using (public.is_bunk_member(bunk_id));
create policy oil_sales_read    on public.oil_sales    for select using (public.is_bunk_member(bunk_id));

-- Stock moves only through the functions; no one types a stock figure in.
revoke all on public.oil_products, public.oil_moves, public.oil_sales from anon, authenticated;
grant select on public.oil_products, public.oil_moves, public.oil_sales to authenticated;
grant insert (bunk_id, name, sku, price, gst, min_level, sort_order) on public.oil_products to authenticated;
grant update (name, sku, price, gst, min_level, sort_order, archived) on public.oil_products to authenticated;

-- Stock in. A purchase (the default) needs its rate and lands on that day's
-- purchase invoice; p_opening marks an oil's first stock, which needs none.
drop function if exists public.add_oil_stock(uuid, uuid, numeric, date, text);
create or replace function public.add_oil_stock(
  p_bunk uuid, p_oil uuid, p_qty numeric, p_day date default null, p_note text default null,
  p_rate numeric default null, p_opening boolean default false
) returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_day date := coalesce(p_day, public.ist_today()); v_stock numeric;
begin
  if not public.is_bunk_manager(p_bunk) then
    raise exception 'Only the owner or a manager can add oil stock.' using errcode = 'insufficient_privilege';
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

-- Take a mistaken line off a purchase invoice. Refused if the pieces have
-- already been sold: stock never goes below zero.
create or replace function public.remove_oil_stock(p_bunk uuid, p_move uuid)
returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare m record; o record;
begin
  if not public.is_bunk_manager(p_bunk) then
    raise exception 'Only the owner or a manager can change a purchase invoice.' using errcode = 'insufficient_privilege';
  end if;
  select * into m from public.oil_moves where id = p_move and bunk_id = p_bunk and kind in ('stock','opening') for update;
  if not found then raise exception 'No such purchase line.'; end if;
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

-- One bill. Prices come from the database, not the browser, and every line's
-- stock is checked and taken in the same transaction.
--   p_sale = {customer_name, phone, mode, customer_id, discount,
--             items: [{oil_id, qty}]}
create or replace function public.record_oil_sale(p_bunk uuid, p_day date, p_sale jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  it jsonb; o record; v_items jsonb := '[]'::jsonb; v_total numeric := 0;
  v_disc numeric := coalesce((p_sale->>'discount')::numeric, 0);
  v_mode text := coalesce(p_sale->>'mode', 'Cash');
  v_cust uuid := nullif(p_sale->>'customer_id', '')::uuid;
  c record; v_bill int; v_id uuid := gen_random_uuid(); v_txn uuid; v_grand numeric;
  v_name text := nullif(trim(coalesce(p_sale->>'customer_name', '')), '');
begin
  if not public.in_op_window(p_bunk, p_day) then
    raise exception 'You do not have permission to bill on this date.' using errcode = 'insufficient_privilege';
  end if;
  if p_day > public.ist_today() then
    raise exception 'Entries cannot be dated in the future.' using errcode = 'check_violation';
  end if;
  if v_mode not in ('Cash','UPI','Card','Credit') then
    raise exception 'Choose how the customer paid.' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_sale->'items') <> 'array' or jsonb_array_length(p_sale->'items') = 0 then
    raise exception 'The cart is empty.' using errcode = 'check_violation';
  end if;

  -- one line per oil, locked in a fixed order so two bills cannot deadlock
  for it in
    select jsonb_build_object('oil_id', x->>'oil_id', 'qty', sum((x->>'qty')::numeric))
      from jsonb_array_elements(p_sale->'items') x
     group by x->>'oil_id' order by x->>'oil_id'
  loop
    if (it->>'qty')::numeric <= 0 or (it->>'qty')::numeric <> trunc((it->>'qty')::numeric) then
      raise exception 'Quantities must be whole numbers above zero.' using errcode = 'check_violation';
    end if;
    select * into o from public.oil_products
     where id = (it->>'oil_id')::uuid and bunk_id = p_bunk and not archived for update;
    if not found then raise exception 'An item in the cart is no longer sold.'; end if;
    if o.price <= 0 then
      raise exception '% has no price yet. Set it under Settings → Lubricant oils.', o.name using errcode = 'check_violation';
    end if;
    if (it->>'qty')::numeric > o.stock then
      raise exception 'Only % of % in stock.', round(greatest(o.stock, 0)), o.name using errcode = 'check_violation';
    end if;
    v_items := v_items || jsonb_build_object('oil_id', o.id, 'name', o.name, 'sku', o.sku,
      'qty', (it->>'qty')::numeric, 'price', o.price, 'gst', o.gst,
      'amount', round((it->>'qty')::numeric * o.price, 2));
    v_total := v_total + round((it->>'qty')::numeric * o.price, 2);
  end loop;

  if v_disc < 0 or v_disc > v_total then
    raise exception 'The discount must be between 0 and the bill total.' using errcode = 'check_violation';
  end if;
  v_grand := v_total - v_disc;

  if v_mode = 'Credit' then
    if v_cust is null then
      raise exception 'Choose the credit customer.' using errcode = 'check_violation';
    end if;
    select cb.*, cc.archived as gone into c from public.customer_balances cb
      join public.credit_customers cc on cc.id = cb.customer_id
     where cb.customer_id = v_cust and cb.bunk_id = p_bunk;
    if not found or c.gone then raise exception 'No such credit customer.'; end if;
    if v_grand <= 0 then
      raise exception 'A credit bill must be for more than zero.' using errcode = 'check_violation';
    end if;
    if c.credit_limit > 0 and c.balance + v_grand > c.credit_limit
       and not public.is_bunk_manager(p_bunk) then
      raise exception '% would go over the credit limit. Ask the owner or a manager.', c.name
        using errcode = 'check_violation';
    end if;
    v_name := coalesce(v_name, c.name);
  else
    v_cust := null;
  end if;

  perform pg_advisory_xact_lock(hashtext('oil_bill:' || p_bunk::text));
  select coalesce(max(bill_no), 0) + 1 into v_bill from public.oil_sales where bunk_id = p_bunk;

  if v_mode = 'Credit' then
    insert into public.credit_txns(bunk_id, customer_id, day, kind, amount, slip_no, note)
    values (p_bunk, v_cust, p_day, 'sale', v_grand, 'OIL-' || v_bill,
            (select string_agg((x->>'qty') || ' × ' || (x->>'name'), ', ') from jsonb_array_elements(v_items) x))
    returning id into v_txn;
  end if;

  insert into public.oil_sales(id, bunk_id, day, bill_no, customer_name, phone, mode, customer_id,
                               credit_txn_id, items, total, discount, grand_total)
  values (v_id, p_bunk, p_day, v_bill, v_name, nullif(trim(coalesce(p_sale->>'phone', '')), ''),
          v_mode, v_cust, v_txn, v_items, v_total, v_disc, v_grand);

  for it in select * from jsonb_array_elements(v_items) loop
    update public.oil_products set stock = stock - (it->>'qty')::numeric where id = (it->>'oil_id')::uuid;
    insert into public.oil_moves(bunk_id, oil_id, day, kind, qty, sale_id)
    values (p_bunk, (it->>'oil_id')::uuid, p_day, 'sale', -(it->>'qty')::numeric, v_id);
  end loop;

  return jsonb_build_object('id', v_id, 'bill_no', v_bill, 'total', v_total,
                            'discount', v_disc, 'grand_total', v_grand);
end $$;

-- Cancel a bill: stock goes back, a credit sale comes off the ledger. The bill
-- stays on record, marked cancelled, so bill numbers never have gaps.
create or replace function public.void_oil_sale(p_bunk uuid, p_sale uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s record; it jsonb;
begin
  if not public.is_bunk_manager(p_bunk) then
    raise exception 'Only the owner or a manager can cancel a bill.' using errcode = 'insufficient_privilege';
  end if;
  select * into s from public.oil_sales where id = p_sale and bunk_id = p_bunk for update;
  if not found then raise exception 'No such bill.'; end if;
  if s.voided then return; end if;
  for it in select * from jsonb_array_elements(s.items) loop
    update public.oil_products set stock = stock + (it->>'qty')::numeric where id = (it->>'oil_id')::uuid;
    insert into public.oil_moves(bunk_id, oil_id, day, kind, qty, sale_id)
    values (p_bunk, (it->>'oil_id')::uuid, public.ist_today(), 'void', (it->>'qty')::numeric, s.id);
  end loop;
  if s.credit_txn_id is not null then
    delete from public.credit_txns where id = s.credit_txn_id;
  end if;
  update public.oil_sales set voided = true where id = s.id;
end $$;

-- ============================================================================
--  3. Audit trail, as for every other table
--
--  trg_audit() again, now also ignoring oil stock: every bill moves it, and
--  the bill itself is already on the trail.
-- ============================================================================
create or replace function public.trg_audit()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare o jsonb; n jsonb; b uuid;
begin
  if tg_op <> 'INSERT' then o := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then n := to_jsonb(new); end if;
  -- a save that changed nothing, or only the stock the functions keep, is noise
  if tg_op = 'UPDATE'
     and (o - 'updated_at' - 'current_stock' - 'stock') = (n - 'updated_at' - 'current_stock' - 'stock') then
    return null;
  end if;
  b := coalesce(n->>'bunk_id', o->>'bunk_id')::uuid;
  insert into public.bunk_audit(bunk_id, actor, actor_name, actor_role, table_name, op, row_id, old_row, new_row)
  values (b, auth.uid(),
          (select p.full_name from public.profiles p where p.id = auth.uid()),
          (select m.role::text from public.memberships m where m.bunk_id = b and m.user_id = auth.uid() limit 1),
          tg_table_name, tg_op, coalesce(n->>'id', o->>'id')::uuid, o, n);
  return null;
end $$;
revoke execute on function public.trg_audit() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['stock_additions','oil_products','oil_sales'] loop
    execute format('drop trigger if exists %I_audit on public.%I', t, t);
    execute format('create trigger %I_audit after insert or update or delete on public.%I
      for each row execute function public.trg_audit()', t, t);
  end loop;
end $$;

-- ============================================================================
--  4. Grants
-- ============================================================================
revoke all on function public.add_tank_stock(uuid, date, uuid, numeric, text)   from public, anon;
revoke all on function public.add_oil_stock(uuid, uuid, numeric, date, text, numeric, boolean) from public, anon;
revoke all on function public.remove_oil_stock(uuid, uuid)                     from public, anon;
revoke all on function public.record_oil_sale(uuid, date, jsonb)               from public, anon;
revoke all on function public.void_oil_sale(uuid, uuid)                        from public, anon;
revoke all on function public.trg_addition_undo()                              from public, anon, authenticated;
grant execute on function public.add_tank_stock(uuid, date, uuid, numeric, text) to authenticated;
grant execute on function public.add_oil_stock(uuid, uuid, numeric, date, text, numeric, boolean) to authenticated;
grant execute on function public.remove_oil_stock(uuid, uuid)                   to authenticated;
grant execute on function public.record_oil_sale(uuid, date, jsonb)             to authenticated;
grant execute on function public.void_oil_sale(uuid, uuid)                      to authenticated;

notify pgrst, 'reload schema';
