-- ============================================================================
--  BunkSoft — checks for fixes_tracker.sql (v1.9.0)
--  Run after: _local_auth_stub, schema, admin, fixes, lock_signups, fixes_nov,
--  fixes_dec, fixes_tracker, on a fresh test database:
--    psql -d <db> -v ON_ERROR_STOP=0 -f supabase/test_fixes_tracker.sql
--  NEVER run a test_ file on the live database.
-- ============================================================================
\set QUIET on
\pset footer off
create temp table _r(n serial, ok boolean, what text);
grant all on _r to authenticated; grant all on sequence _r_n_seq to authenticated;
create or replace function pg_temp.chk(what text, ok boolean) returns void language plpgsql as $$
begin insert into _r(ok, what) values (coalesce(ok, false), what);
      raise notice '% %', case when coalesce(ok,false) then 'PASS' else 'FAIL' end, what; end $$;
create or replace function pg_temp.refused(what text, q text) returns void language plpgsql as $$
begin
  begin execute q; perform pg_temp.chk(what, false);
  exception when others then perform pg_temp.chk(what || '  [' || left(sqlerrm, 70) || ']', true); end;
end $$;
create or replace function pg_temp.changes(what text, q text, want int) returns void language plpgsql as $$
declare n int;
begin
  begin execute q; get diagnostics n = row_count; perform pg_temp.chk(what || '  [' || n || ' row(s)]', n = want);
  exception when others then perform pg_temp.chk(what || '  [' || left(sqlerrm, 70) || ']', want = 0); end;
end $$;
grant execute on all functions in schema pg_temp to authenticated;

set bunksoft.allow_direct_signup = 'on';
insert into auth.users(id,email) values
 ('e1111111-1111-1111-1111-111111111111','towner@t.com'),
 ('e3333333-3333-3333-3333-333333333333','tmanager@t.com'),
 ('e4444444-4444-4444-4444-444444444444','tstranger@t.com');
set request.jwt.claim.sub = 'e1111111-1111-1111-1111-111111111111';
select public.create_bunk('Tracker Fuels','IOCL','Thanjavur') as a \gset
-- the bunk's "Manager" login is the database's operator role
insert into public.memberships(bunk_id,user_id,role) values
  (:'a','e3333333-3333-3333-3333-333333333333','operator');
select public.ist_today() as today \gset
select public.ist_today() - 3 as past \gset

\set QUIET off
\echo
\echo '=== 1. Customers: address, email, several vehicles ==='
\set QUIET on
insert into public.credit_customers(bunk_id,name,phone,vehicle,credit_limit,opening_balance,address,email)
values (:'a','Annai Transports','9876500000','TN49 AB 1234, TN49 CD 5678',10000,1500,'12 East St, Thanjavur','annai@t.com')
returning id as c1 \gset
select pg_temp.chk('the balances view carries address and email',
  (select address = '12 East St, Thanjavur' and email = 'annai@t.com' from public.customer_balances where customer_id=:'c1'));
select pg_temp.chk('opening balance is the starting outstanding',
  (select balance from public.customer_balances where customer_id=:'c1') = 1500);

\set QUIET off
\echo
\echo '=== 2. Credit sale: bill, indent, vehicle, custom rate, status ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'e3333333-3333-3333-3333-333333333333';
select public.save_shift(:'a', :'today', 'Morning', '{"operator":"Ravi","cash":0}'::jsonb, '[]'::jsonb) ->> 'id' as s1 \gset
select pg_temp.changes('manager adds a slip with indent, rate and status',
  format($q$insert into public.credit_txns(bunk_id,customer_id,day,kind,amount,shift_id,qty,vehicle,slip_no,indent_no,rate,status,note)
           values (%L,%L,%L,'sale',1000,%L,10,'TN49 CD 5678','B-101','IND-7',100,'Pending','driver Kumar')$q$,
         :'a', :'c1', :'today', :'s1'), 1);
select pg_temp.refused('a status other than Pending / Billed / Paid is refused',
  format($q$insert into public.credit_txns(bunk_id,customer_id,day,kind,amount,shift_id,status)
           values (%L,%L,%L,'sale',10,%L,'Maybe')$q$, :'a', :'c1', :'today', :'s1'));
select pg_temp.refused('a negative custom rate is refused',
  format($q$insert into public.credit_txns(bunk_id,customer_id,day,kind,amount,shift_id,rate)
           values (%L,%L,%L,'sale',10,%L,-1)$q$, :'a', :'c1', :'today', :'s1'));
select pg_temp.changes('a payment records who received it',
  format($q$insert into public.credit_txns(bunk_id,customer_id,day,kind,amount,mode,received_by)
           values (%L,%L,%L,'payment',500,'Cash','Ravi')$q$, :'a', :'c1', :'today'), 1);
select pg_temp.changes('the manager cannot change a slip''s status afterwards',
  format($q$update public.credit_txns set status='Paid' where bunk_id=%L and slip_no='B-101'$q$, :'a'), 0);
reset role;
select pg_temp.chk('outstanding = 1500 + 1000 - 500',
  (select balance from public.customer_balances where customer_id=:'c1') = 2000);
set role authenticated;
set request.jwt.claim.sub = 'e1111111-1111-1111-1111-111111111111';
select pg_temp.changes('the admin marks it Billed',
  format($q$update public.credit_txns set status='Billed' where bunk_id=%L and slip_no='B-101'$q$, :'a'), 1);
reset role;
select pg_temp.chk('and the balance does not move with the status',
  (select balance from public.customer_balances where customer_id=:'c1') = 2000);

\set QUIET off
\echo
\echo '=== 3. Expenses paid from a shift drawer; a manager adds an expense type ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'e3333333-3333-3333-3333-333333333333';
select pg_temp.changes('manager records a ₹2,000 expense paid from the Morning drawer',
  format($q$insert into public.expenses(bunk_id,day,head,mode,amount,shift_name) values (%L,%L,'Tea','Cash',2000,'Morning')$q$,
         :'a', :'today'), 1);
select public.add_expense_head(:'a', 'Generator diesel') as heads \gset
select pg_temp.chk('manager adds the expense type "Generator diesel"', :'heads' like '%Generator diesel%');
select pg_temp.refused('the same type twice is refused',
  format('select public.add_expense_head(%L,%L)', :'a', 'generator DIESEL '));
select pg_temp.refused('an empty type is refused',
  format('select public.add_expense_head(%L,%L)', :'a', '  '));
select pg_temp.changes('but cannot change the bunk row itself',
  format($q$update public.bunks set name='Hacked' where id=%L$q$, :'a'), 0);
set request.jwt.claim.sub = 'e4444444-4444-4444-4444-444444444444';
select pg_temp.refused('someone from another bunk cannot add a type',
  format('select public.add_expense_head(%L,%L)', :'a', 'Bribe'));
reset role;

\set QUIET off
\echo
\echo '=== 4. Cash closure on the shift ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'e3333333-3333-3333-3333-333333333333';
select public.save_shift(:'a', :'today', 'Morning',
  '{"operator":"Ravi","cash":182000,"opening_float":5000,"cash_counted":187000}'::jsonb, '[]'::jsonb) ->> 'id' as s1b \gset
reset role;
select pg_temp.chk('starting balance 5,000 and cash on hand 187,000 are saved',
  (select opening_float = 5000 and cash_counted = 187000 and cash = 182000 from public.shifts where id=:'s1b'));
set role authenticated;
set request.jwt.claim.sub = 'e3333333-3333-3333-3333-333333333333';
select public.save_shift(:'a', :'today', 'Morning', '{"operator":"Ravi","cash":182000}'::jsonb, '[]'::jsonb) as ignore \gset
reset role;
select pg_temp.chk('an older app that does not send them leaves them as they were',
  (select opening_float = 5000 and cash_counted = 187000 from public.shifts where id=:'s1b'));
set role authenticated;
set request.jwt.claim.sub = 'e3333333-3333-3333-3333-333333333333';
select pg_temp.refused('a negative starting balance is refused',
  format('select public.save_shift(%L,%L,%L,%L::jsonb,%L::jsonb)', :'a', :'today', 'Morning',
         '{"cash":1,"opening_float":-5}', '[]'));
select public.save_shift(:'a', :'today', 'Morning', '{"operator":"Ravi","cash":182000,"cash_counted":null}'::jsonb, '[]'::jsonb) as ignore \gset
reset role;
select pg_temp.chk('cash on hand can be cleared back to "not counted"',
  (select cash_counted is null from public.shifts where id=:'s1b'));

\set QUIET off
\echo
\echo '=== 5. A comment on the day ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'e3333333-3333-3333-3333-333333333333';
select pg_temp.changes('manager writes today''s comment',
  format($q$insert into public.business_days(bunk_id,day,note) values (%L,%L,'Power cut 2 hrs')
           on conflict (bunk_id,day) do update set note=excluded.note$q$, :'a', :'today'), 1);
select pg_temp.changes('but not on a day three days back',
  format($q$insert into public.business_days(bunk_id,day,note) values (%L,%L,'late')
           on conflict (bunk_id,day) do update set note=excluded.note$q$, :'a', :'past'), 0);
reset role;

\set QUIET off
\echo
\echo '=== 6. Oil bill with a split payment ==='
\set QUIET on
set request.jwt.claim.sub = 'e1111111-1111-1111-1111-111111111111';
insert into public.oil_products(bunk_id,name,sku,price) values (:'a','2T Oil','2T',300) returning id as o1 \gset
select public.add_oil_stock(:'a', :'o1', 20, :'today', null, null, true) as ignore \gset
set role authenticated;
set request.jwt.claim.sub = 'e3333333-3333-3333-3333-333333333333';
select public.record_oil_sale(:'a', :'today', jsonb_build_object(
  'customer_name','Walk-in Raja','phone','9000000000','email','raja@t.com','cashier','Ravi',
  'discount_pct',10,'customer_id',:'c1',
  'payments',jsonb_build_object('Cash',1000,'UPI',500,'Credit',1200),
  'items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',10)))) as bill \gset
reset role;
select pg_temp.chk('10 × 300 = 3,000 less 10% = 2,700',
  (:'bill'::jsonb->>'grand_total')::numeric = 2700 and (:'bill'::jsonb->>'discount')::numeric = 300);
select pg_temp.chk('the bill is marked Split, with email, cashier and the split kept',
  (select mode='Split' and email='raja@t.com' and cashier='Ravi' and discount_pct=10
          and (payments->>'Cash')::numeric=1000 and (payments->>'Credit')::numeric=1200
     from public.oil_sales where id=(:'bill'::jsonb->>'id')::uuid));
select pg_temp.chk('only the credit part (1,200) goes on the ledger',
  (select amount from public.credit_txns where slip_no='OIL-' || (:'bill'::jsonb->>'bill_no')) = 1200);
select pg_temp.chk('stock went 20 → 10', (select stock from public.oil_products where id=:'o1') = 10);
set role authenticated;
set request.jwt.claim.sub = 'e3333333-3333-3333-3333-333333333333';
select pg_temp.refused('a split that does not add up is refused',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today', jsonb_build_object(
    'payments',jsonb_build_object('Cash',100),'items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1)))));
select pg_temp.refused('a credit part without a customer is refused',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today', jsonb_build_object(
    'payments',jsonb_build_object('Cash',200,'Credit',100),'items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1)))));
select pg_temp.refused('a discount above 100% is refused',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today', jsonb_build_object(
    'mode','Cash','discount_pct',150,'items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1)))));
select pg_temp.refused('an unknown payment mode is refused',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today', jsonb_build_object(
    'payments',jsonb_build_object('Gold',300),'items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1)))));
select public.record_oil_sale(:'a', :'today', jsonb_build_object('mode','Cash',
  'items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1)))) as old \gset
reset role;
select pg_temp.chk('a bill sent the old way (one mode) still works',
  (select mode='Cash' and payments is null and grand_total=300 from public.oil_sales where id=(:'old'::jsonb->>'id')::uuid));
select pg_temp.chk('failed bills took no stock: 10 - 1 = 9', (select stock from public.oil_products where id=:'o1') = 9);

\set QUIET off
\echo
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from _r;
