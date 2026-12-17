-- ============================================================================
--  BunkSoft — tracker sheet update (December 2026, v1.9.0)
--  Subsel Tech Solutions Pvt Ltd
--
--  Run AFTER fixes_dec.sql, in the Supabase SQL editor. Safe to run on a
--  database that already has data, and safe to run more than once.
--
--  What it adds (tracker numbers in brackets):
--    1. Credit customers: address, email; vehicles are a comma list in the
--       existing vehicle column                              (F-2, F-13)
--    2. Credit sales: indent no., custom rate, status (Pending / Billed / Paid)
--       and who received a payment; bill no. is the existing slip_no
--                                                            (F-2, F-20)
--    3. Expenses: which shift's drawer paid it               (O-1, F-8, F-17)
--    4. Shifts: starting balance and actual cash on hand     (F-19)
--    5. Business days: a comment for the daily sales table   (F-6)
--    6. add_expense_head(): a manager may add an expense type (F-3)
--    7. save_shift(): also saves the starting balance and cash counted
--    8. Oil bills: split payment, email, cashier, discount % (F-20)
--
--  Nothing here changes an existing figure: every new column starts empty, and
--  an expense not tied to a shift counts exactly as it did before.
-- ============================================================================

-- ------------------------------------------------------------ 1. customers --
alter table public.credit_customers add column if not exists address text;
alter table public.credit_customers add column if not exists email   text;

-- The balances view gains the two columns at the END, so create or replace
-- works and nothing that reads it by position breaks.
create or replace view public.customer_balances
with (security_invoker = on) as
select
  c.id           as customer_id,
  c.bunk_id,
  c.name,
  c.phone,
  c.vehicle,
  c.credit_limit,
  c.opening_balance,
  c.archived,
  c.opening_balance + coalesce(sum(
    case t.kind when 'sale' then t.amount when 'payment' then -t.amount else 0 end
  ), 0) as balance,
  max(t.day) as last_txn_day,
  c.address,
  c.email
from public.credit_customers c
left join public.credit_txns t on t.customer_id = c.id
group by c.id;
grant select on public.customer_balances to authenticated;

-- --------------------------------------------------------- 2. credit sales --
alter table public.credit_txns add column if not exists indent_no   text;
alter table public.credit_txns add column if not exists rate        numeric(10,2);
alter table public.credit_txns add column if not exists status      text;
alter table public.credit_txns add column if not exists received_by text;
alter table public.credit_txns drop constraint if exists credit_txns_status_check;
alter table public.credit_txns add constraint credit_txns_status_check
  check (status is null or status in ('Pending','Billed','Paid'));
alter table public.credit_txns drop constraint if exists credit_txns_rate_check;
alter table public.credit_txns add constraint credit_txns_rate_check
  check (rate is null or rate >= 0);

-- ------------------------------------------------------------- 3. expenses --
-- The shift whose cash drawer paid it. Null = paid from outside the shift
-- (the office, the owner's account): those count as before.
alter table public.expenses add column if not exists shift_name text;

-- --------------------------------------------------------------- 4. shifts --
alter table public.shifts add column if not exists opening_float numeric(14,2) not null default 0;
alter table public.shifts add column if not exists cash_counted  numeric(14,2);
alter table public.shifts drop constraint if exists shifts_cash_closure_check;
alter table public.shifts add constraint shifts_cash_closure_check
  check (opening_float >= 0 and (cash_counted is null or cash_counted >= 0));

-- ---------------------------------------------------------- 5. day comment --
alter table public.business_days add column if not exists note text;

-- ----------------------------------------------------- 6. add_expense_head --
-- Expense types live on the bunk row, which only an admin may change. A
-- manager adding one type goes through here: members only, the one list only.
create or replace function public.add_expense_head(p_bunk uuid, p_head text)
returns text[]
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_head text := trim(coalesce(p_head, '')); v_list text[];
begin
  if not public.is_bunk_member(p_bunk) then
    raise exception 'You are not a member of this bunk.' using errcode = 'insufficient_privilege';
  end if;
  if v_head = '' then
    raise exception 'Enter the expense type.' using errcode = 'check_violation';
  end if;
  if length(v_head) > 40 then
    raise exception 'Keep the expense type under 40 letters.' using errcode = 'check_violation';
  end if;
  select coalesce(expense_heads, '{}') into v_list from public.bunks where id = p_bunk for update;
  if exists (select 1 from unnest(v_list) h where lower(trim(h)) = lower(v_head)) then
    raise exception '% is already on the list.', v_head using errcode = 'unique_violation';
  end if;
  update public.bunks set expense_heads = v_list || v_head where id = p_bunk
  returning expense_heads into v_list;
  return v_list;
end $$;
revoke all on function public.add_expense_head(uuid, text) from public, anon;
grant execute on function public.add_expense_head(uuid, text) to authenticated;

-- ------------------------------------------------------------ 7. save_shift --
-- As in fixes_nov.sql, plus the cash closure. A key that is not sent keeps
-- what the shift already had, so an older app version cannot wipe it.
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
  v_float numeric;
  v_count numeric;
  r      jsonb;
begin
  if not public.is_bunk_member(p_bunk) then
    raise exception 'You are not a member of this bunk.' using errcode = 'insufficient_privilege';
  end if;
  v_role := public.bunk_role(p_bunk);

  if v_role = 'operator' and not public.in_op_window(p_bunk, p_day) then
    raise exception 'Managers can enter shifts for today and yesterday only. Ask an admin.'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_old from public.shifts
  where bunk_id = p_bunk and day = p_day and name = p_name
  for update;
  v_had := found;

  if p_expected is not null and (not v_had or v_old.updated_at <> p_expected) then
    raise exception 'Somebody else saved this shift while you were working on it. Reopen the shift to see their entries before saving yours.'
      using errcode = 'serialization_failure';
  end if;

  if v_had and v_old.closed and v_role = 'operator' then
    raise exception 'This shift is closed and handed over. Only an admin can change it.'
      using errcode = 'insufficient_privilege';
  end if;

  v_float := case when p_shift ? 'opening_float'
                  then coalesce((p_shift->>'opening_float')::numeric, 0)
                  else coalesce(v_old.opening_float, 0) end;
  v_count := case when p_shift ? 'cash_counted'
                  then (p_shift->>'cash_counted')::numeric
                  else v_old.cash_counted end;
  if v_float < 0 or v_count < 0 then
    raise exception 'The starting balance and cash on hand cannot be negative.' using errcode = 'check_violation';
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
      opening_float = v_float,
      cash_counted  = v_count,
      rates_at_close = coalesce(v_old.rates_at_close,
                                case when v_closed then p_shift->'rates_at_close' end)
    where id = v_old.id
    returning id into v_id;
  else
    insert into public.shifts(bunk_id, day, name, operator, closed, closed_at, cash, card, upi, bank,
                              other_amount, other_cost, other_note, rates_at_close,
                              opening_float, cash_counted)
    values (p_bunk, p_day, p_name, nullif(p_shift->>'operator', ''), v_closed,
            case when v_closed then coalesce((p_shift->>'closed_at')::timestamptz, now()) end,
            coalesce((p_shift->>'cash')::numeric, 0), coalesce((p_shift->>'card')::numeric, 0),
            coalesce((p_shift->>'upi')::numeric, 0), coalesce((p_shift->>'bank')::numeric, 0),
            coalesce((p_shift->>'other_amount')::numeric, 0), coalesce((p_shift->>'other_cost')::numeric, 0),
            nullif(p_shift->>'other_note', ''),
            case when v_closed then p_shift->'rates_at_close' end,
            v_float, v_count)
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
grant execute on function public.save_shift(uuid, date, text, jsonb, jsonb, timestamptz) to authenticated;

-- -------------------------------------------------------- 8. oil invoices --
alter table public.oil_sales add column if not exists email        text;
alter table public.oil_sales add column if not exists cashier      text;
alter table public.oil_sales add column if not exists discount_pct numeric(5,2);
alter table public.oil_sales add column if not exists payments     jsonb;
alter table public.oil_sales drop constraint if exists oil_sales_mode_check;
alter table public.oil_sales add constraint oil_sales_mode_check
  check (mode in ('Cash','UPI','Card','Credit','Others','Split'));

-- One bill. p_sale as before ({customer_name, phone, mode, customer_id,
-- discount, items:[{oil_id, qty}]}) plus, optionally:
--   email, cashier, discount_pct (0-100: the discount is that share of the
--   total), and payments {Cash, Card, UPI, Others, Credit} — the split. The
--   split must add up to the grand total. Its Credit part goes on the
--   customer's ledger. Without payments, mode works exactly as it did.
create or replace function public.record_oil_sale(p_bunk uuid, p_day date, p_sale jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  it jsonb; o record; v_items jsonb := '[]'::jsonb; v_total numeric := 0;
  v_disc numeric := coalesce((p_sale->>'discount')::numeric, 0);
  v_pct  numeric := nullif(p_sale->>'discount_pct', '')::numeric;
  v_mode text := coalesce(p_sale->>'mode', 'Cash');
  v_cust uuid := nullif(p_sale->>'customer_id', '')::uuid;
  c record; v_bill int; v_id uuid := gen_random_uuid(); v_txn uuid; v_grand numeric;
  v_name text := nullif(trim(coalesce(p_sale->>'customer_name', '')), '');
  v_pay jsonb := null; v_credit numeric := 0; v_sum numeric := 0; v_parts int := 0;
  k text; v numeric;
begin
  if not public.in_op_window(p_bunk, p_day) then
    raise exception 'You do not have permission to bill on this date.' using errcode = 'insufficient_privilege';
  end if;
  if p_day > public.ist_today() then
    raise exception 'Entries cannot be dated in the future.' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_sale->'items') is distinct from 'array' or jsonb_array_length(p_sale->'items') = 0 then
    raise exception 'The cart is empty.' using errcode = 'check_violation';
  end if;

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

  if v_pct is not null then
    if v_pct < 0 or v_pct > 100 then
      raise exception 'The discount must be between 0 and 100%%.' using errcode = 'check_violation';
    end if;
    v_disc := round(v_total * v_pct / 100, 2);
  end if;
  if v_disc < 0 or v_disc > v_total then
    raise exception 'The discount must be between 0 and the bill total.' using errcode = 'check_violation';
  end if;
  v_grand := v_total - v_disc;

  -- the split, if one was sent
  if jsonb_typeof(p_sale->'payments') = 'object' then
    v_pay := '{}'::jsonb;
    for k, v in select key, coalesce(nullif(value #>> '{}', '')::numeric, 0) from jsonb_each(p_sale->'payments') loop
      if k not in ('Cash','Card','UPI','Others','Credit') then
        raise exception 'Unknown payment mode %.', k using errcode = 'check_violation';
      end if;
      if v < 0 then
        raise exception 'A payment cannot be negative.' using errcode = 'check_violation';
      end if;
      if v > 0 then
        v_pay := v_pay || jsonb_build_object(k, round(v, 2));
        v_sum := v_sum + round(v, 2); v_parts := v_parts + 1;
        if k = 'Credit' then v_credit := round(v, 2); end if;
      end if;
    end loop;
    if v_parts = 0 then
      raise exception 'Enter how the customer paid.' using errcode = 'check_violation';
    end if;
    if abs(v_sum - v_grand) > 0.009 then
      raise exception 'The payments add up to %, but the bill is %.', v_sum, v_grand using errcode = 'check_violation';
    end if;
    v_mode := case when v_parts > 1 then 'Split' else (select key from jsonb_each(v_pay) limit 1) end;
  else
    if v_mode not in ('Cash','UPI','Card','Credit','Others') then
      raise exception 'Choose how the customer paid.' using errcode = 'check_violation';
    end if;
    if v_mode = 'Credit' then v_credit := v_grand; end if;
  end if;

  if v_credit > 0 or v_mode = 'Credit' then
    if v_cust is null then
      raise exception 'Choose the credit customer.' using errcode = 'check_violation';
    end if;
    select cb.*, cc.archived as gone into c from public.customer_balances cb
      join public.credit_customers cc on cc.id = cb.customer_id
     where cb.customer_id = v_cust and cb.bunk_id = p_bunk;
    if not found or c.gone then raise exception 'No such credit customer.'; end if;
    if v_credit <= 0 then
      raise exception 'A credit bill must be for more than zero.' using errcode = 'check_violation';
    end if;
    if c.credit_limit > 0 and c.balance + v_credit > c.credit_limit
       and not public.is_bunk_manager(p_bunk) then
      raise exception '% would go over the credit limit. Ask an admin.', c.name
        using errcode = 'check_violation';
    end if;
    v_name := coalesce(v_name, c.name);
  else
    v_cust := null;
  end if;

  perform pg_advisory_xact_lock(hashtext('oil_bill:' || p_bunk::text));
  select coalesce(max(bill_no), 0) + 1 into v_bill from public.oil_sales where bunk_id = p_bunk;

  if v_credit > 0 then
    insert into public.credit_txns(bunk_id, customer_id, day, kind, amount, slip_no, note)
    values (p_bunk, v_cust, p_day, 'sale', v_credit, 'OIL-' || v_bill,
            (select string_agg((x->>'qty') || ' × ' || (x->>'name'), ', ') from jsonb_array_elements(v_items) x))
    returning id into v_txn;
  end if;

  insert into public.oil_sales(id, bunk_id, day, bill_no, customer_name, phone, mode, customer_id,
                               credit_txn_id, items, total, discount, grand_total,
                               email, cashier, discount_pct, payments)
  values (v_id, p_bunk, p_day, v_bill, v_name, nullif(trim(coalesce(p_sale->>'phone', '')), ''),
          v_mode, v_cust, v_txn, v_items, v_total, v_disc, v_grand,
          nullif(trim(coalesce(p_sale->>'email', '')), ''),
          nullif(trim(coalesce(p_sale->>'cashier', '')), ''),
          v_pct, v_pay);

  for it in select * from jsonb_array_elements(v_items) loop
    update public.oil_products set stock = stock - (it->>'qty')::numeric where id = (it->>'oil_id')::uuid;
    insert into public.oil_moves(bunk_id, oil_id, day, kind, qty, sale_id)
    values (p_bunk, (it->>'oil_id')::uuid, p_day, 'sale', -(it->>'qty')::numeric, v_id);
  end loop;

  return jsonb_build_object('id', v_id, 'bill_no', v_bill, 'total', v_total,
                            'discount', v_disc, 'grand_total', v_grand, 'mode', v_mode);
end $$;
revoke all on function public.record_oil_sale(uuid, date, jsonb) from public, anon;
grant execute on function public.record_oil_sale(uuid, date, jsonb) to authenticated;

notify pgrst, 'reload schema';
