-- ============================================================================
--  BunkSoft — checks for fixes_nov.sql
--  Run after: _local_auth_stub, schema, admin, fixes, lock_signups, fixes_nov
--    psql -d <db> -v ON_ERROR_STOP=0 -f supabase/test_fixes_nov.sql
--  Prints PASS or FAIL per check, and a total at the end.
-- ============================================================================
\set QUIET on
\pset footer off
create temp table _r(n serial, ok boolean, what text);
grant all on _r to authenticated; grant all on sequence _r_n_seq to authenticated;

-- check(what, condition)
create or replace function pg_temp.chk(what text, ok boolean) returns void language plpgsql as $$
begin insert into _r(ok, what) values (coalesce(ok, false), what);
      raise notice '% %', case when coalesce(ok,false) then 'PASS' else 'FAIL' end, what; end $$;
-- refused(what, sql): the statement must raise an error
create or replace function pg_temp.refused(what text, q text) returns void language plpgsql as $$
begin
  begin execute q; perform pg_temp.chk(what, false);
  exception when others then perform pg_temp.chk(what || '  [' || left(sqlerrm, 70) || ']', true); end;
end $$;
-- changes(what, sql, want): the statement must touch exactly `want` rows
create or replace function pg_temp.changes(what text, q text, want int) returns void language plpgsql as $$
declare n int;
begin
  begin execute q; get diagnostics n = row_count; perform pg_temp.chk(what || '  [' || n || ' row(s)]', n = want);
  exception when others then perform pg_temp.chk(what || '  [' || left(sqlerrm, 70) || ']', want = 0); end;
end $$;
grant execute on all functions in schema pg_temp to authenticated;

-- ---------------------------------------------------------------- fixture --
set bunksoft.allow_direct_signup = 'on';
insert into auth.users(id,email) values
 ('b1111111-1111-1111-1111-111111111111','owner@t.com'),
 ('b2222222-2222-2222-2222-222222222222','manager@t.com'),
 ('b3333333-3333-3333-3333-333333333333','operator@t.com');
set request.jwt.claim.sub = 'b1111111-1111-1111-1111-111111111111';
select public.create_bunk('Nov Fuels','IOCL','Thanjavur') as a \gset
insert into public.memberships(bunk_id,user_id,role) values
  (:'a','b2222222-2222-2222-2222-222222222222','manager'),
  (:'a','b3333333-3333-3333-3333-333333333333','operator');
select id as t1, product_id as p1, capacity as cap1 from public.tanks where bunk_id=:'a' order by sort_order limit 1 \gset
select id as n1 from public.nozzles where bunk_id=:'a' and tank_id=:'t1' order by sort_order limit 1 \gset
select public.ist_today() as today \gset
select public.ist_today() - 3 as past \gset

-- the owner's records from three days ago: a delivery, a closed shift, a credit
-- customer with a sale, an expense, a counted cash figure
insert into public.fuel_receipts(bunk_id,day,tank_id,product_id,qty,rate,invoice_no)
  values (:'a',:'past',:'t1',:'p1',8000,95,'IOC/OWNER') returning id as rc1 \gset
select public.save_shift(:'a', :'past', 'Morning',
  jsonb_build_object('operator','Ravi','closed',true,'cash',50000,
                     'rates_at_close', jsonb_build_object(:'p1', jsonb_build_object('sell',100,'buy',95))),
  jsonb_build_array(jsonb_build_object('nozzle_id',:'n1','tank_id',:'t1',
                     'opening_reading',100000,'closing_reading',100500))) ->> 'id' as s1 \gset
insert into public.credit_customers(bunk_id,name,credit_limit) values (:'a','Annai Transports',20000) returning id as c1 \gset
insert into public.credit_txns(bunk_id,customer_id,day,kind,amount,slip_no,shift_id)
  values (:'a',:'c1',:'past','sale',15000,'S-1',:'s1') returning id as cs1 \gset
insert into public.expenses(bunk_id,day,head,amount) values (:'a',:'past','Electricity',4200) returning id as e1 \gset
insert into public.business_days(bunk_id,day,opening_cash,cash_counted) values (:'a',:'past',10000,60000);
\set QUIET off
\echo
\echo '=== 1. The operator attacks from the 14 Nov report are refused (C-1, C-2) ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'b3333333-3333-3333-3333-333333333333';
select pg_temp.changes('P1 operator cannot reopen a closed shift',
  format('update public.shifts set closed=false where id=%L', :'s1'), 0);
select pg_temp.changes('P2 operator cannot change the cash on a closed shift',
  format('update public.shifts set cash=40000 where id=%L', :'s1'), 0);
select pg_temp.changes('P3 operator cannot rewrite a closed shift''s meter',
  format('update public.readings set closing_reading=100300 where shift_id=%L', :'s1'), 0);
select pg_temp.changes('P4 operator cannot delete a credit sale',
  format('delete from public.credit_txns where id=%L', :'cs1'), 0);
select pg_temp.changes('P5 operator cannot raise a credit limit',
  format('update public.credit_customers set credit_limit=9999999 where id=%L', :'c1'), 0);
select pg_temp.changes('P6 operator cannot delete an expense',
  format('delete from public.expenses where id=%L', :'e1'), 0);
select pg_temp.changes('P7 operator cannot delete the owner''s delivery',
  format('delete from public.fuel_receipts where id=%L', :'rc1'), 0);
select pg_temp.changes('P8 operator cannot change a past day''s counted cash',
  format('update public.business_days set cash_counted=45000 where bunk_id=%L and day=%L', :'a', :'past'), 0);
select pg_temp.changes('P9 operator cannot delete a customer and their ledger',
  format('delete from public.credit_customers where id=%L', :'c1'), 0);
select pg_temp.refused('operator cannot reopen it through save_shift either',
  format($q$select public.save_shift(%L, %L, 'Morning', '{"closed":false,"cash":40000}'::jsonb, '[]'::jsonb)$q$, :'a', :'past'));
select pg_temp.refused('operator cannot create a credit customer',
  format($q$insert into public.credit_customers(bunk_id,name,credit_limit) values (%L,'Walk-in',100000)$q$, :'a'));
select pg_temp.refused('operator cannot add a slip to a closed shift',
  format($q$insert into public.credit_txns(bunk_id,customer_id,day,kind,amount,shift_id) values (%L,%L,%L,'sale',500,%L)$q$, :'a', :'c1', :'today', :'s1'));
select pg_temp.refused('operator cannot enter a shift three days back',
  format($q$select public.save_shift(%L, %L, 'Evening', '{"cash":100}'::jsonb, '[]'::jsonb)$q$, :'a', :'past'));

reset role;
select pg_temp.chk('the closed shift is untouched (closed, Rs 50,000)',
  (select closed and cash = 50000 from public.shifts where id = :'s1'));
select pg_temp.chk('its meter is untouched (100500)',
  (select closing_reading = 100500 from public.readings where shift_id = :'s1'));
select pg_temp.chk('the credit sale, expense, delivery and customer are all still there',
  (select count(*) = 4 from (
     select id from public.credit_txns where id = :'cs1' union all
     select id from public.expenses where id = :'e1' union all
     select id from public.fuel_receipts where id = :'rc1' union all
     select id from public.credit_customers where id = :'c1' and credit_limit = 20000) x));

\set QUIET off
\echo
\echo '=== 2. What an operator still does every day ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'b3333333-3333-3333-3333-333333333333';
select public.save_shift(:'a', :'today', 'Morning', '{"operator":"Ravi","cash":1000}'::jsonb,
  jsonb_build_array(jsonb_build_object('nozzle_id',:'n1','tank_id',:'t1',
    'opening_reading',100500,'closing_reading',100520))) ->> 'updated_at' as up1 \gset
select pg_temp.chk('operator saves today''s shift', :'up1' <> '');
select public.save_shift(:'a', :'today', 'Morning', '{"operator":"Ravi","cash":2000}'::jsonb,
  jsonb_build_array(jsonb_build_object('nozzle_id',:'n1','tank_id',:'t1',
    'opening_reading',100500,'closing_reading',100540)), :'up1') ->> 'id' as s2 \gset
select pg_temp.chk('and changes it while it is open', :'s2' <> '');
select pg_temp.changes('operator adds today''s expense',
  format($q$insert into public.expenses(bunk_id,day,head,amount) values (%L,%L,'Tea',120)$q$, :'a', :'today'), 1);
select pg_temp.changes('operator adds a credit slip to the open shift',
  format($q$insert into public.credit_txns(bunk_id,customer_id,day,kind,amount,shift_id) values (%L,%L,%L,'sale',800,%L)$q$, :'a', :'c1', :'today', :'s2'), 1);
select pg_temp.changes('operator takes back a slip while the shift is open',
  format($q$delete from public.credit_txns where shift_id=%L and amount=800$q$, :'s2'), 1);
select pg_temp.changes('operator receives a payment',
  format($q$insert into public.credit_txns(bunk_id,customer_id,day,kind,amount,mode) values (%L,%L,%L,'payment',1000,'Cash')$q$, :'a', :'c1', :'today'), 1);
select pg_temp.changes('operator records today''s cash count',
  format($q$insert into public.business_days(bunk_id,day,opening_cash,cash_counted) values (%L,%L,500,2400)$q$, :'a', :'today'), 1);
select pg_temp.chk('operator closes the shift',
  (public.save_shift(:'a', :'today', 'Morning', '{"operator":"Ravi","cash":2000,"closed":true}'::jsonb,
     '[]'::jsonb) ->> 'id') = :'s2');
select pg_temp.refused('and from then on cannot change it',
  format($q$select public.save_shift(%L, %L, 'Morning', '{"cash":1}'::jsonb, '[]'::jsonb)$q$, :'a', :'today'));
select pg_temp.refused('operator cannot revise today''s rates',
  format($q$update public.business_days set rates='{"x":{"sell":1}}' where bunk_id=%L and day=%L$q$, :'a', :'today'));

\set QUIET off
\echo
\echo '=== 3. An owner or manager can still correct anything ==='
\set QUIET on
set request.jwt.claim.sub = 'b2222222-2222-2222-2222-222222222222';
select pg_temp.chk('manager reopens a closed shift',
  (public.save_shift(:'a', :'past', 'Morning', '{"operator":"Ravi","cash":50000,"closed":false}'::jsonb,
     '[]'::jsonb) ->> 'id') = :'s1');
select pg_temp.chk('manager re-closes it',
  (public.save_shift(:'a', :'past', 'Morning', jsonb_build_object('operator','Ravi','cash',50000,'closed',true,
     'rates_at_close', jsonb_build_object(:'p1', jsonb_build_object('sell',999,'buy',999))),
     '[]'::jsonb) ->> 'id') = :'s1');
reset role;
select pg_temp.chk('M-4: the re-close kept the rates it was first handed over at (100, not 999)',
  (select (rates_at_close -> :'p1' ->> 'sell')::numeric = 100 from public.shifts where id = :'s1'));
set role authenticated;
set request.jwt.claim.sub = 'b1111111-1111-1111-1111-111111111111';
select pg_temp.changes('owner deletes an expense',
  format('delete from public.expenses where id=%L', :'e1'), 1);
select pg_temp.changes('owner changes a credit limit',
  format('update public.credit_customers set credit_limit=25000 where id=%L', :'c1'), 1);

\set QUIET off
\echo
\echo '=== 4. Records no bunk could have are refused (H-1, M-1) ==='
\set QUIET on
select pg_temp.refused('D1 a delivery of minus 5000 litres',
  format($q$insert into public.fuel_receipts(bunk_id,day,tank_id,product_id,qty,rate) values (%L,%L,%L,%L,-5000,95)$q$, :'a', :'today', :'t1', :'p1'));
select pg_temp.refused('D2 an expense of minus 3000',
  format($q$insert into public.expenses(bunk_id,day,head,amount) values (%L,%L,'Refund?',-3000)$q$, :'a', :'today'));
select pg_temp.refused('D3 an entry dated a year ahead',
  format($q$insert into public.expenses(bunk_id,day,head,amount) values (%L,%L,'Future',100)$q$, :'a', (current_date + 365)::text));
select pg_temp.refused('D4 negative cash on a shift',
  format($q$select public.save_shift(%L, %L, 'Night', '{"cash":-25000}'::jsonb, '[]'::jsonb)$q$, :'a', :'today'));
select pg_temp.refused('D5 a credit payment of minus 10000',
  format($q$insert into public.credit_txns(bunk_id,customer_id,day,kind,amount,mode) values (%L,%L,%L,'payment',-10000,'Cash')$q$, :'a', :'c1', :'today'));
select pg_temp.refused('D6 a delivery bigger than the tank',
  format($q$insert into public.fuel_receipts(bunk_id,day,tank_id,product_id,qty,rate) values (%L,%L,%L,%L,999999,95)$q$, :'a', :'today', :'t1', :'p1'));
select pg_temp.changes('a delivery that fits is accepted',
  format($q$insert into public.fuel_receipts(bunk_id,day,tank_id,product_id,qty,rate,invoice_no) values (%L,%L,%L,%L,100,95,'DUP/1')$q$, :'a', :'today', :'t1', :'p1'), 1);
select pg_temp.refused('D7 the same invoice number twice',
  format($q$insert into public.fuel_receipts(bunk_id,day,tank_id,product_id,qty,rate,invoice_no) values (%L,%L,%L,%L,100,95,' dup/1 ')$q$, :'a', :'today', :'t1', :'p1'));
select pg_temp.refused('a delivery with no purchase rate',
  format($q$insert into public.fuel_receipts(bunk_id,day,tank_id,product_id,qty,rate) values (%L,%L,%L,%L,100,0)$q$, :'a', :'today', :'t1', :'p1'));

\set QUIET off
\echo
\echo '=== 5. One save, one transaction (D-1) ==='
\set QUIET on
select public.save_shift(:'a', :'today', 'Evening', '{"operator":"Kumar","cash":3000}'::jsonb,
  jsonb_build_array(jsonb_build_object('nozzle_id',:'n1','tank_id',:'t1',
    'opening_reading',100540,'closing_reading',100560))) ->> 'updated_at' as up2 \gset
select pg_temp.refused('a bad reading refuses the whole save',
  format($q$select public.save_shift(%L, %L, 'Evening', '{"operator":"Kumar","cash":9999,"closed":true}'::jsonb,
     jsonb_build_array(jsonb_build_object('nozzle_id',%L,'tank_id',%L,'opening_reading',100540,'closing_reading',100100)))$q$,
     :'a', :'today', :'n1', :'t1'));
reset role;
select pg_temp.chk('and the shift row did not change with it: still open, Rs 3,000',
  (select not closed and cash = 3000 from public.shifts where bunk_id = :'a' and day = :'today' and name = 'Evening'));
set role authenticated;
select pg_temp.refused('a second phone saving over a newer version is told',
  format($q$select public.save_shift(%L, %L, 'Evening', '{"cash":1}'::jsonb, '[]'::jsonb, %L)$q$,
     :'a', :'today', '2000-01-01T00:00:00+00'));

\set QUIET off
\echo
\echo '=== 6. Every change is on the record (C-3) ==='
\set QUIET on
reset role;
select pg_temp.chk('the owner''s delete of an expense is logged, with who and what it was',
  exists (select 1 from public.bunk_audit where table_name = 'expenses' and op = 'DELETE'
          and actor = 'b1111111-1111-1111-1111-111111111111' and actor_role = 'owner'
          and (old_row ->> 'amount')::numeric = 4200));
select pg_temp.chk('the manager''s reopen is logged, closed true -> false',
  exists (select 1 from public.bunk_audit where table_name = 'shifts' and op = 'UPDATE' and actor_role = 'manager'
          and (old_row ->> 'closed')::boolean and not (new_row ->> 'closed')::boolean));
select pg_temp.chk('the credit limit change is logged, 20000 -> 25000',
  exists (select 1 from public.bunk_audit where table_name = 'credit_customers' and op = 'UPDATE'
          and (old_row ->> 'credit_limit')::numeric = 20000 and (new_row ->> 'credit_limit')::numeric = 25000));
select pg_temp.chk('stock moved by the triggers is not logged as a change to the tank',
  not exists (select 1 from public.bunk_audit where table_name = 'tanks' and op = 'UPDATE'));
set role authenticated;
set request.jwt.claim.sub = 'b1111111-1111-1111-1111-111111111111';
select pg_temp.chk('the owner can read the log', (select count(*) > 0 from public.bunk_audit));
select pg_temp.changes('nobody can delete from it, owner included', 'delete from public.bunk_audit', 0);
select pg_temp.refused('nobody can write to it', format($q$insert into public.bunk_audit(bunk_id,table_name,op) values (%L,'x','y')$q$, :'a'));
set request.jwt.claim.sub = 'b3333333-3333-3333-3333-333333333333';
select pg_temp.chk('an operator cannot read it', (select count(*) = 0 from public.bunk_audit));

\set QUIET off
\echo
\echo '=== 6b. Opening stock (M-6) ==='
\set QUIET on
reset role;
select id as t2, capacity as cap2 from public.tanks where bunk_id=:'a' and id <> :'t1' order by sort_order limit 1 \gset
set role authenticated;
set request.jwt.claim.sub = 'b3333333-3333-3333-3333-333333333333';
select pg_temp.refused('an operator cannot set opening stock',
  format('select public.set_opening_stock(%L,%L,5000)', :'a', :'t2'));
set request.jwt.claim.sub = 'b1111111-1111-1111-1111-111111111111';
select pg_temp.chk('the owner sets it on a tank with nothing on record',
  public.set_opening_stock(:'a', :'t2', 5000) = 5000);
reset role;
select pg_temp.chk('the tank now holds it', (select current_stock = 5000 from public.tanks where id = :'t2'));
select pg_temp.chk('and no stock gain is booked: no dip was written',
  not exists (select 1 from public.dip_readings where tank_id = :'t2'));
select pg_temp.chk('it is on the audit trail', exists (select 1 from public.bunk_audit
  where op = 'OPENING_STOCK' and row_id = :'t2' and (new_row ->> 'current_stock')::numeric = 5000));
set role authenticated;
select pg_temp.refused('it is refused on a tank that already has history',
  format('select public.set_opening_stock(%L,%L,5000)', :'a', :'t1'));
select pg_temp.refused('and above the tank''s capacity',
  format('select public.set_opening_stock(%L,%L,%s)', :'a', :'t2', :'cap2'::numeric + 1));

\set QUIET off
\echo
\echo '=== 7. Admin console date (D-4) ==='
\set QUIET on
reset role;
select pg_temp.chk('"today" is the India date',
  public.ist_today() = (now() at time zone 'Asia/Kolkata')::date);

\set QUIET off
\echo
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from _r;
