-- ============================================================================
--  BunkSoft — checks for fixes_v2.sql (v2.0.0)
--  On a fresh test database, after every migration up to fixes_v2.sql:
--    psql -d <db> -v ON_ERROR_STOP=0 -f supabase/test_fixes_v2.sql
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
create or replace function pg_temp.works(what text, q text) returns void language plpgsql as $$
begin
  begin execute q; perform pg_temp.chk(what, true);
  exception when others then perform pg_temp.chk(what || '  [' || left(sqlerrm, 70) || ']', false); end;
end $$;
grant execute on all functions in schema pg_temp to authenticated;

set bunksoft.allow_direct_signup = 'on';
insert into auth.users(id,email) values
 ('f1111111-1111-1111-1111-111111111111','vowner@t.com'),
 ('f3333333-3333-3333-3333-333333333333','vmanager@t.com'),
 ('f4444444-4444-4444-4444-444444444444','vstranger@t.com');
set request.jwt.claim.sub = 'f1111111-1111-1111-1111-111111111111';
select public.create_bunk('V2 Fuels','IOCL','Thanjavur') as a \gset
insert into public.memberships(bunk_id,user_id,role) values (:'a','f3333333-3333-3333-3333-333333333333','operator');
select public.ist_today() as today \gset
select public.ist_today() - 1 as yday \gset
select public.ist_today() - 5 as old \gset
insert into public.products(bunk_id,code,name,short_name) values (:'a','tms','Petrol','MS') returning id as p1 \gset
insert into public.oil_products(bunk_id,name,sku,price) values (:'a','2T Oil','2T',300) returning id as o1 \gset
insert into public.oil_products(bunk_id,name,sku,price,gst) values (:'a','Racer 1L','R1',450,18) returning id as o2 \gset

\set QUIET off
\echo
\echo '=== 1. The Manager changes Settings like an Admin ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'f3333333-3333-3333-3333-333333333333';
select pg_temp.changes('manager renames the bunk', format($q$update public.bunks set name='V2 Fuels Ltd' where id=%L$q$, :'a'), 1);
select pg_temp.changes('manager adds a product', format($q$insert into public.products(bunk_id,code,name,short_name) values (%L,'thsd','Diesel','HSD')$q$, :'a'), 1);
select pg_temp.changes('manager adds a tank', format($q$insert into public.tanks(bunk_id,name,product_id,capacity) values (%L,'Tank 9',%L,9000)$q$, :'a', :'p1'), 1);
select pg_temp.works('manager sets its opening stock', format($q$select public.set_opening_stock(%L,(select id from public.tanks where name='Tank 9' and bunk_id=%L),4000)$q$, :'a', :'a'));
select pg_temp.changes('manager adds an oil', format($q$insert into public.oil_products(bunk_id,name,sku,price) values (%L,'Servo 1L','S1',400)$q$, :'a'), 1);
select pg_temp.changes('manager changes an oil price', format($q$update public.oil_products set price=320 where id=%L$q$, :'o1'), 1);
select pg_temp.works('manager adds oil stock with a rate', format($q$select public.add_oil_stock(%L,%L,10,%L,'B-1',250,false)$q$, :'a', :'o1', :'today'));
select pg_temp.changes('manager revises today''s rates', format($q$insert into public.business_days(bunk_id,day,rates) values (%L,%L,'{"x":{"sell":100,"buy":90}}')
   on conflict (bunk_id,day) do update set rates='{"x":{"sell":101,"buy":90}}'$q$, :'a', :'today'), 1);
select pg_temp.changes('manager still cannot change memberships', format($q$update public.memberships set role='owner' where bunk_id=%L$q$, :'a'), 0);
set request.jwt.claim.sub = 'f4444444-4444-4444-4444-444444444444';
select pg_temp.changes('a stranger cannot rename the bunk', format($q$update public.bunks set name='X' where id=%L$q$, :'a'), 0);
select pg_temp.refused('a stranger cannot add oil stock', format($q$select public.add_oil_stock(%L,%L,1,%L,null,1,false)$q$, :'a', :'o1', :'today'));
reset role;

\set QUIET off
\echo
\echo '=== 2. Close day ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'f3333333-3333-3333-3333-333333333333';
select public.save_shift(:'a', :'today', 'Morning', '{"operator":"Ravi","cash":100}'::jsonb, '[]'::jsonb) ->> 'id' as s1 \gset
select pg_temp.changes('before closing, the manager adds an expense', format($q$insert into public.expenses(bunk_id,day,head,mode,amount) values (%L,%L,'Tea','Cash',50)$q$, :'a', :'today'), 1);
select pg_temp.refused('the manager cannot close a day five days back', format('select public.close_day(%L,%L)', :'a', :'old'));
select public.close_day(:'a', :'today') as closed \gset
select pg_temp.chk('the manager closes today, with name and time', (:'closed'::jsonb->>'closed_by') is not null and (:'closed'::jsonb->>'closed_at') is not null);
select pg_temp.refused('closing twice is refused', format('select public.close_day(%L,%L)', :'a', :'today'));
select pg_temp.refused('after closing: no new expense', format($q$insert into public.expenses(bunk_id,day,head,mode,amount) values (%L,%L,'Tea','Cash',50)$q$, :'a', :'today'));
select pg_temp.refused('no change to the shift', format('select public.save_shift(%L,%L,%L,%L::jsonb,%L::jsonb)', :'a', :'today', 'Morning', '{"cash":999}', '[]'));
select pg_temp.refused('no new shift', format('select public.save_shift(%L,%L,%L,%L::jsonb,%L::jsonb)', :'a', :'today', 'Evening', '{"cash":1}', '[]'));
select pg_temp.refused('no credit payment dated that day', format($q$insert into public.credit_txns(bunk_id,customer_id,day,kind,amount,mode)
   values (%L,(select id from public.credit_customers limit 1),%L,'payment',10,'Cash')$q$, :'a', :'today'));
select pg_temp.refused('no oil bill', format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today',
   jsonb_build_object('mode','Cash','items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1)))));
select pg_temp.refused('no oil stock', format($q$select public.add_oil_stock(%L,%L,1,%L,null,250,false)$q$, :'a', :'o1', :'today'));
select pg_temp.refused('no rate revision', format($q$update public.business_days set rates='{}' where bunk_id=%L and day=%L$q$, :'a', :'today'));
select pg_temp.refused('the manager cannot reopen', format('select public.reopen_day(%L,%L)', :'a', :'today'));
select pg_temp.changes('the message says Contact admin (an expense delete changes nothing)',
  format($q$delete from public.expenses where bunk_id=%L and day=%L$q$, :'a', :'today'), 0);
select pg_temp.changes('yesterday is still open to the manager', format($q$insert into public.expenses(bunk_id,day,head,mode,amount) values (%L,%L,'Tea','Cash',20)$q$, :'a', :'yday'), 1);
set request.jwt.claim.sub = 'f1111111-1111-1111-1111-111111111111';
select pg_temp.changes('the admin can still add on the closed day', format($q$insert into public.expenses(bunk_id,day,head,mode,amount) values (%L,%L,'Admin fix','Cash',5)$q$, :'a', :'today'), 1);
select pg_temp.works('the admin reopens it', format('select public.reopen_day(%L,%L)', :'a', :'today'));
set request.jwt.claim.sub = 'f3333333-3333-3333-3333-333333333333';
select pg_temp.changes('reopened: the manager can add again', format($q$insert into public.expenses(bunk_id,day,head,mode,amount) values (%L,%L,'Tea','Cash',30)$q$, :'a', :'today'), 1);
reset role;
do $$ declare m text; begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub','f3333333-3333-3333-3333-333333333333', true);
  perform public.close_day((select id from public.bunks where name='V2 Fuels Ltd'), public.ist_today());
  begin
    insert into public.expenses(bunk_id,day,head,mode,amount) values ((select id from public.bunks where name='V2 Fuels Ltd'), public.ist_today(),'x','Cash',1);
  exception when others then m := sqlerrm; end;
  perform pg_temp.chk('the refusal reads "... is closed. Contact admin to make changes."', m like 'The day % is closed. Contact admin to make changes.');
end $$;
set request.jwt.claim.sub = 'f1111111-1111-1111-1111-111111111111';
select public.reopen_day(:'a', :'today') as ignore \gset

\set QUIET off
\echo
\echo '=== 3. Oil purchase bill ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'f3333333-3333-3333-3333-333333333333';
select (select stock from public.oil_products where id=:'o1') as st1 \gset
select public.record_oil_purchase(:'a', :'today', jsonb_build_object('supplier','Sri Lubes','supplier_bill','SL-77','mode','Credit','paid',1000,
  'items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',12,'rate',240), jsonb_build_object('oil_id',:'o2','qty',6,'rate',354)))) as pb \gset
reset role;
select pg_temp.chk('12 × 240 + 6 × 354 = 5,004', (:'pb'::jsonb->>'total')::numeric = 5004);
select pg_temp.chk('GST inside at 18%: 439.32 + 324.00 = 763.32', (:'pb'::jsonb->>'gst')::numeric = 763.32);
select pg_temp.chk('paid 1,000 on credit, 4,004 still owed', (:'pb'::jsonb->>'paid')::numeric = 1000 and (:'pb'::jsonb->>'balance')::numeric = 4004);
select pg_temp.chk('stock went up by 12 and 6', (select stock from public.oil_products where id=:'o1') = :st1 + 12 and (select stock from public.oil_products where id=:'o2') = 6);
select pg_temp.chk('purchase rates updated', (select buy_rate from public.oil_products where id=:'o2') = 354);
select pg_temp.chk('both lines are on the day''s invoice with the supplier bill', (select count(*) from public.oil_moves where purchase_id=(:'pb'::jsonb->>'id')::uuid and ref='SL-77') = 2);
set role authenticated;
set request.jwt.claim.sub = 'f3333333-3333-3333-3333-333333333333';
select public.record_oil_purchase(:'a', :'today', jsonb_build_object('mode','Cash',
  'items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',2,'rate',250)))) as pb2 \gset
select pg_temp.chk('paid by cash with no amount given: paid in full', (:'pb2'::jsonb->>'paid')::numeric = 500 and (:'pb2'::jsonb->>'bill_no')::int = 2);
select pg_temp.refused('an empty cart is refused', format('select public.record_oil_purchase(%L,%L,%L)', :'a', :'today', '{"mode":"Cash","items":[]}'));
select pg_temp.refused('a rate of 0 is refused', format('select public.record_oil_purchase(%L,%L,%L)', :'a', :'today',
  jsonb_build_object('mode','Cash','items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1,'rate',0)))));
select pg_temp.refused('paying more than the bill is refused', format('select public.record_oil_purchase(%L,%L,%L)', :'a', :'today',
  jsonb_build_object('mode','Cash','paid',999,'items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1,'rate',100)))));
select pg_temp.refused('an unknown mode is refused', format('select public.record_oil_purchase(%L,%L,%L)', :'a', :'today',
  jsonb_build_object('mode','Gold','items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1,'rate',100)))));
select pg_temp.refused('a line of a bill cannot come off alone', format('select public.remove_oil_stock(%L,(select id from public.oil_moves where purchase_id=%L limit 1))',
  :'a', (:'pb2'::jsonb->>'id')));
select pg_temp.works('cancel the cash bill', format('select public.void_oil_purchase(%L,%L)', :'a', (:'pb2'::jsonb->>'id')));
reset role;
select pg_temp.chk('cancelled: stock back down by 2, bill kept and marked', (select stock from public.oil_products where id=:'o1') = :st1 + 12
   and (select voided from public.oil_purchases where id=(:'pb2'::jsonb->>'id')::uuid));
set role authenticated;
set request.jwt.claim.sub = 'f3333333-3333-3333-3333-333333333333';
select public.close_day(:'a', :'today') as ignore \gset
select pg_temp.refused('a closed day takes no purchase from the manager', format('select public.record_oil_purchase(%L,%L,%L)', :'a', :'today',
  jsonb_build_object('mode','Cash','items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1,'rate',100)))));
select pg_temp.refused('and no cancelling', format('select public.void_oil_purchase(%L,%L)', :'a', (:'pb'::jsonb->>'id')));
select pg_temp.changes('purchase bills cannot be written directly', format($q$update public.oil_purchases set paid=0 where bunk_id=%L$q$, :'a'), 0);
reset role;

\set QUIET off
\echo
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from _r;
