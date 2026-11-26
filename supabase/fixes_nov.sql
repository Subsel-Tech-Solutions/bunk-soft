-- ============================================================================
--  BunkSoft — November 2026 fixes (v1.5.0)
--  Subsel Tech Solutions Pvt Ltd
--
--  RUN ORDER:  schema.sql → admin.sql → fixes.sql → lock_signups.sql → THIS FILE
--
--  Safe to run more than once: every object is dropped or replaced before it
--  is created. New checks apply to NEW writes only, so rows already in a live
--  database cannot make this file fail.
--
--  If schema.sql is ever run again, run this file again after it: schema.sql
--  puts back the old "any member may write anything" policies.
--
--  What it fixes (see the QA report):
--    C-1  a closed shift could be reopened and changed by an operator
--    C-2  an operator could change or delete any money record
--    C-3  nothing recorded who changed what
--    H-1  the database accepted negative amounts, overfilled tanks and
--         duplicate invoices
--    M-1  entries could be dated in the future
--    M-4  reopening a shift threw away the rates it was closed at
--    M-6  a new bunk had no way to enter the stock already in its tanks
--    D-1  a shift and its readings were saved in two requests, not one
--    D-4  the admin console counted "signed up today" by the UTC date
-- ============================================================================

-- ============================================================================
--  1. Helpers
-- ============================================================================
-- Every bunk is in India. "Today" is the India date, not the server's UTC one.
create or replace function public.ist_today()
returns date language sql stable set search_path = public, pg_temp as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

create or replace function public.bunk_role(b uuid)
returns public.member_role language sql stable security definer
set search_path = public, pg_temp as $$
  select m.role from public.memberships m
  where m.bunk_id = b and m.user_id = auth.uid() limit 1;
$$;

create or replace function public.is_bunk_manager(b uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select public.has_bunk_role(b, array['owner','manager']::public.member_role[]);
$$;

-- An operator works today, and yesterday for a night shift that ran past
-- midnight. An owner or manager may work on any date.
create or replace function public.in_op_window(b uuid, d date)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select public.is_bunk_manager(b)
      or (public.is_bunk_member(b) and d between public.ist_today() - 1 and public.ist_today());
$$;

-- ============================================================================
--  2. Who may write what  (C-1, C-2)
--
--  Until now every operational table had one rule: any member of the bunk may
--  insert, update or delete anything. That is how an operator could reopen a
--  closed shift, delete a credit sale or raise a credit limit.
--
--  Now:
--    operator          adds today's (and yesterday's) records; changes and
--                      clears only a shift that is still open
--    owner / manager   everything, on any date
--  A shift and its readings are saved through save_shift() below, which makes
--  the same checks inside one transaction.
-- ============================================================================
do $$
declare t text;
begin
  foreach t in array array['business_days','shifts','readings','credit_customers','credit_txns',
                           'fuel_receipts','dip_readings','expenses','cash_deposits'] loop
    execute format('drop policy if exists %I_write  on public.%I', t, t);
    execute format('drop policy if exists %I_insert on public.%I', t, t);
    execute format('drop policy if exists %I_update on public.%I', t, t);
    execute format('drop policy if exists %I_delete on public.%I', t, t);
  end loop;
end $$;

-- day sheet: opening cash, cash counted, rates
create policy business_days_insert on public.business_days
  for insert with check (public.in_op_window(bunk_id, day));
create policy business_days_update on public.business_days
  for update using (public.in_op_window(bunk_id, day))
             with check (public.in_op_window(bunk_id, day));
create policy business_days_delete on public.business_days
  for delete using (public.is_bunk_manager(bunk_id));

-- shifts: an operator may add one and clear it while it is open; changing a
-- shift goes through save_shift(), which refuses a closed one to an operator
create policy shifts_insert on public.shifts
  for insert with check (public.in_op_window(bunk_id, day));
create policy shifts_update on public.shifts
  for update using (public.is_bunk_manager(bunk_id))
             with check (public.is_bunk_manager(bunk_id));
create policy shifts_delete on public.shifts
  for delete using (public.is_bunk_manager(bunk_id)
                    or (closed = false and public.in_op_window(bunk_id, day)));

-- readings: written by save_shift(); directly only by an owner or manager
create policy readings_insert on public.readings
  for insert with check (public.is_bunk_manager(bunk_id));
create policy readings_update on public.readings
  for update using (public.is_bunk_manager(bunk_id))
             with check (public.is_bunk_manager(bunk_id));
create policy readings_delete on public.readings
  for delete using (public.is_bunk_manager(bunk_id));

-- credit accounts and their limits: owner or manager
create policy credit_customers_insert on public.credit_customers
  for insert with check (public.is_bunk_manager(bunk_id));
create policy credit_customers_update on public.credit_customers
  for update using (public.is_bunk_manager(bunk_id))
             with check (public.is_bunk_manager(bunk_id));
create policy credit_customers_delete on public.credit_customers
  for delete using (public.is_bunk_manager(bunk_id));

-- credit slips and payments: an operator adds them today, and may take back a
-- slip only while its shift is still open
create policy credit_txns_insert on public.credit_txns
  for insert with check (
    public.is_bunk_manager(bunk_id)
    or (public.in_op_window(bunk_id, day)
        and kind in ('sale','payment')
        and (shift_id is null
             or exists (select 1 from public.shifts s where s.id = shift_id and s.closed = false))));
create policy credit_txns_update on public.credit_txns
  for update using (public.is_bunk_manager(bunk_id))
             with check (public.is_bunk_manager(bunk_id));
create policy credit_txns_delete on public.credit_txns
  for delete using (
    public.is_bunk_manager(bunk_id)
    or (kind = 'sale' and public.in_op_window(bunk_id, day)
        and exists (select 1 from public.shifts s where s.id = shift_id and s.closed = false)));

-- deliveries, dips, expenses, bank deposits: an operator adds; only an owner
-- or manager changes or deletes
do $$
declare t text;
begin
  foreach t in array array['fuel_receipts','dip_readings','expenses','cash_deposits'] loop
    execute format('create policy %I_insert on public.%I for insert
      with check (public.in_op_window(bunk_id, day))', t, t);
    execute format('create policy %I_update on public.%I for update
      using (public.is_bunk_manager(bunk_id)) with check (public.is_bunk_manager(bunk_id))', t, t);
    execute format('create policy %I_delete on public.%I for delete
      using (public.is_bunk_manager(bunk_id))', t, t);
  end loop;
end $$;

-- ============================================================================
--  3. Records no bunk could have  (H-1, M-1)
--
--  Checked on every new write by a trigger rather than a CHECK constraint, so
--  the message says what is wrong in words, and old rows are not re-judged.
-- ============================================================================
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
    -- the rate board decides what every litre is worth: an operator may put
    -- the standing rates on a new day, but not change them afterwards
    if tg_op = 'UPDATE' and new.rates is distinct from old.rates
       and not public.is_bunk_manager(new.bunk_id) and auth.uid() is not null then
      raise exception 'Only the owner or a manager can revise rates.' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['business_days','shifts','credit_txns','fuel_receipts',
                           'dip_readings','expenses','cash_deposits'] loop
    execute format('drop trigger if exists %I_sane on public.%I', t, t);
    execute format('create trigger %I_sane before insert or update on public.%I
      for each row execute function public.trg_row_sane()', t, t);
  end loop;
end $$;

-- ============================================================================
--  4. Audit trail  (C-3)
--
--  Every insert, change and delete on the money, stock and setup tables, with
--  who did it, their role, and the row before and after. Written only by the
--  trigger; nobody can edit or delete it through the app or the API.
-- ============================================================================
create table if not exists public.bunk_audit (
  id         bigint generated always as identity primary key,
  bunk_id    uuid not null,
  at         timestamptz not null default now(),
  actor      uuid,
  actor_name text,
  actor_role text,
  table_name text not null,
  op         text not null,
  row_id     uuid,
  old_row    jsonb,
  new_row    jsonb
);
create index if not exists bunk_audit_bunk_at_idx on public.bunk_audit(bunk_id, at desc);

alter table public.bunk_audit enable row level security;
drop policy if exists bunk_audit_read on public.bunk_audit;
create policy bunk_audit_read on public.bunk_audit
  for select using (public.is_bunk_manager(bunk_id));
revoke all on public.bunk_audit from anon, authenticated;
grant select on public.bunk_audit to authenticated;

create or replace function public.trg_audit()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare o jsonb; n jsonb; b uuid;
begin
  if tg_op <> 'INSERT' then o := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then n := to_jsonb(new); end if;
  -- a save that changed nothing, or only the stock the triggers keep, is noise
  if tg_op = 'UPDATE'
     and (o - 'updated_at' - 'current_stock') = (n - 'updated_at' - 'current_stock') then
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

do $$
declare t text;
begin
  foreach t in array array['business_days','shifts','readings','credit_customers','credit_txns',
                           'fuel_receipts','dip_readings','expenses','cash_deposits',
                           'products','tanks','nozzles'] loop
    execute format('drop trigger if exists %I_audit on public.%I', t, t);
    execute format('create trigger %I_audit after insert or update or delete on public.%I
      for each row execute function public.trg_audit()', t, t);
  end loop;
end $$;

-- ============================================================================
--  5. One shift, one save  (D-1, C-1, M-4)
--
--  The app wrote the shift row and then its readings, in two requests. A
--  dropped connection between them left a shift closed with cash but no
--  readings. This does both in one transaction: all of it lands, or none.
-- ============================================================================
create or replace function public.save_shift(
  p_bunk uuid, p_day date, p_name text,
  p_shift jsonb, p_readings jsonb, p_expected timestamptz default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role public.member_role;
  v_old  public.shifts%rowtype;
  v_had  boolean;
  v_id   uuid;
  v_closed boolean := coalesce((p_shift->>'closed')::boolean, false);
  v_at   timestamptz;
  r      jsonb;
begin
  if not public.is_bunk_member(p_bunk) then
    raise exception 'You are not a member of this bunk.' using errcode = 'insufficient_privilege';
  end if;
  v_role := public.bunk_role(p_bunk);

  if v_role = 'operator' and not public.in_op_window(p_bunk, p_day) then
    raise exception 'Operators can enter shifts for today and yesterday only. Ask the owner or a manager.'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_old from public.shifts
  where bunk_id = p_bunk and day = p_day and name = p_name
  for update;
  v_had := found;

  -- two phones on one shift: the second to save is told, not silently overwritten
  if p_expected is not null and (not v_had or v_old.updated_at <> p_expected) then
    raise exception 'Somebody else saved this shift while you were working on it. Reopen the shift to see their entries before saving yours.'
      using errcode = 'serialization_failure';
  end if;

  if v_had and v_old.closed and v_role = 'operator' then
    raise exception 'This shift is closed and handed over. Only the owner or a manager can change it.'
      using errcode = 'insufficient_privilege';
  end if;

  if v_had then
    update public.shifts set
      operator     = nullif(p_shift->>'operator', ''),
      closed       = v_closed,
      closed_at    = case when v_closed then coalesce((p_shift->>'closed_at')::timestamptz, v_old.closed_at, now()) end,
      cash         = coalesce((p_shift->>'cash')::numeric, 0),
      card         = coalesce((p_shift->>'card')::numeric, 0),
      upi          = coalesce((p_shift->>'upi')::numeric, 0),
      bank         = coalesce((p_shift->>'bank')::numeric, 0),
      other_amount = coalesce((p_shift->>'other_amount')::numeric, 0),
      other_cost   = coalesce((p_shift->>'other_cost')::numeric, 0),
      other_note   = nullif(p_shift->>'other_note', ''),
      -- frozen once, at the first close: a reopen and re-close keeps the rates
      -- the shift was handed over at (M-4)
      rates_at_close = coalesce(v_old.rates_at_close,
                                case when v_closed then p_shift->'rates_at_close' end)
    where id = v_old.id
    returning id into v_id;
  else
    insert into public.shifts(bunk_id, day, name, operator, closed, closed_at, cash, card, upi, bank,
                              other_amount, other_cost, other_note, rates_at_close)
    values (p_bunk, p_day, p_name, nullif(p_shift->>'operator', ''), v_closed,
            case when v_closed then coalesce((p_shift->>'closed_at')::timestamptz, now()) end,
            coalesce((p_shift->>'cash')::numeric, 0), coalesce((p_shift->>'card')::numeric, 0),
            coalesce((p_shift->>'upi')::numeric, 0), coalesce((p_shift->>'bank')::numeric, 0),
            coalesce((p_shift->>'other_amount')::numeric, 0), coalesce((p_shift->>'other_cost')::numeric, 0),
            nullif(p_shift->>'other_note', ''),
            case when v_closed then p_shift->'rates_at_close' end)
    returning id into v_id;
  end if;

  for r in select * from jsonb_array_elements(coalesce(p_readings, '[]'::jsonb)) loop
    insert into public.readings(bunk_id, shift_id, nozzle_id, tank_id,
                                opening_reading, closing_reading, test_litres, rollover_add)
    values (p_bunk, v_id, (r->>'nozzle_id')::uuid, nullif(r->>'tank_id', '')::uuid,
            coalesce((r->>'opening_reading')::numeric, 0), coalesce((r->>'closing_reading')::numeric, 0),
            coalesce((r->>'test_litres')::numeric, 0), coalesce((r->>'rollover_add')::numeric, 0))
    on conflict (shift_id, nozzle_id) do update set
      tank_id = excluded.tank_id,
      opening_reading = excluded.opening_reading,
      closing_reading = excluded.closing_reading,
      test_litres     = excluded.test_litres,
      rollover_add    = excluded.rollover_add
    where (readings.opening_reading, readings.closing_reading, readings.test_litres,
           readings.rollover_add, readings.tank_id)
          is distinct from
          (excluded.opening_reading, excluded.closing_reading, excluded.test_litres,
           excluded.rollover_add, excluded.tank_id);
  end loop;

  select updated_at into v_at from public.shifts where id = v_id;
  return jsonb_build_object('id', v_id, 'updated_at', v_at);
end $$;

-- ============================================================================
--  5b. Opening stock on day one  (M-6)
--
--  A new bunk's tanks start at 0 L in the book, and the empty-tank rule then
--  blocks every sale. Recording the opening figure as a dip would book the
--  whole tank as a stock GAIN in the variation report, so it is set here
--  instead: owner or manager only, only on a tank with nothing on record yet,
--  and written to the audit trail. After that, stock is corrected by a dip.
-- ============================================================================
create or replace function public.set_opening_stock(p_bunk uuid, p_tank uuid, p_qty numeric)
returns numeric language plpgsql security definer set search_path = public, pg_temp as $$
declare cap numeric; was numeric;
begin
  if not public.is_bunk_manager(p_bunk) then
    raise exception 'Only the owner or a manager can set opening stock.' using errcode = 'insufficient_privilege';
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

-- ============================================================================
--  6. Admin console: "signed up today" by the India date  (D-4)
-- ============================================================================
create or replace function public.admin_stats()
returns jsonb language sql stable security definer set search_path = public, auth, pg_temp as $$
  select case when not public.is_platform_admin() then null else jsonb_build_object(
    'businesses',        (select count(*) from public.bunks),
    'disabled_bunks',    (select count(*) from public.bunks where disabled_at is not null),
    'accounts',          (select count(*) from auth.users),
    'suspended',         (select count(*) from auth.users where banned_until > now()),
    'admins',            (select count(*) from public.platform_admins),
    'active_this_week',  (select count(distinct bunk_id) from public.shifts
                           where updated_at > now() - interval '7 days'),
    'shifts_this_week',  (select count(*) from public.shifts
                           where updated_at > now() - interval '7 days'),
    'signed_up_today',   (select count(*) from auth.users
                           where (created_at at time zone 'Asia/Kolkata')::date = public.ist_today())
  ) end;
$$;

-- ============================================================================
--  7. Grants
-- ============================================================================
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
  loop execute format('revoke all on function %s from public, anon', r.sig); end loop;
end $$;
grant execute on function public.ist_today()                                          to authenticated;
grant execute on function public.bunk_role(uuid)                                      to authenticated;
grant execute on function public.is_bunk_manager(uuid)                                to authenticated;
grant execute on function public.in_op_window(uuid, date)                             to authenticated;
grant execute on function public.save_shift(uuid, date, text, jsonb, jsonb, timestamptz) to authenticated;
grant execute on function public.admin_stats()                                        to authenticated;
grant execute on function public.set_opening_stock(uuid, uuid, numeric)               to authenticated;
-- trigger functions are never called directly
revoke execute on function public.trg_row_sane() from public, anon, authenticated;
revoke execute on function public.trg_audit()    from public, anon, authenticated;

-- ============================================================================
--  8. Tell the API about the new function and table
-- ============================================================================
notify pgrst, 'reload schema';
