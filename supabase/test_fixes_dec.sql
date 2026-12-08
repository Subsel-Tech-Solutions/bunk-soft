-- ============================================================================
--  BunkSoft — checks for fixes_dec.sql (Add stock, lubricant oils)
--  Run after: _local_auth_stub, schema, admin, fixes, lock_signups, fixes_nov,
--  fixes_dec, on a database where test_fixes_nov.sql has NOT made its bunk:
--    psql -d <db> -v ON_ERROR_STOP=0 -f supabase/test_fixes_dec.sql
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
 ('d1111111-1111-1111-1111-111111111111','downer@t.com'),
 ('d2222222-2222-2222-2222-222222222222','dmanager@t.com'),
 ('d3333333-3333-3333-3333-333333333333','doperator@t.com'),
 ('d4444444-4444-4444-4444-444444444444','stranger@t.com');
set request.jwt.claim.sub = 'd1111111-1111-1111-1111-111111111111';
select public.create_bunk('Dec Fuels','IOCL','Thiruvarur') as a \gset
insert into public.memberships(bunk_id,user_id,role) values
  (:'a','d2222222-2222-2222-2222-222222222222','manager'),
  (:'a','d3333333-3333-3333-3333-333333333333','operator');
select id as t1, product_id as p1, capacity as cap1 from public.tanks where bunk_id=:'a' order by sort_order limit 1 \gset
select id as t2 from public.tanks where bunk_id=:'a' order by sort_order offset 1 limit 1 \gset
select public.ist_today() as today \gset
select public.ist_today() - 3 as past \gset
-- the owner's books before anything in this file runs
select (select count(*) from public.fuel_receipts where bunk_id=:'a')
     + (select count(*) from public.dip_readings  where bunk_id=:'a')
     + (select count(*) from public.expenses      where bunk_id=:'a') as other_rows \gset
select buy_rate as buy0 from public.products where id=:'p1' \gset
update public.tanks set current_stock = 2400 where id=:'t1';
update public.tanks set current_stock = -500 where id=:'t2';

\set QUIET off
\echo
\echo '=== 1. Add stock: 2,400 + 1,000 = 3,400, and nothing else moves ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'd3333333-3333-3333-3333-333333333333';
select public.add_tank_stock(:'a', :'today', :'t1', 1000) as add1 \gset
reset role;
select pg_temp.chk('operator adds 1,000 L today: 2,400 becomes 3,400',
  (select current_stock from public.tanks where id=:'t1') = 3400);
select pg_temp.chk('the function says so: before 2400, after 3400',
  (:'add1'::jsonb->>'before')::numeric = 2400 and (:'add1'::jsonb->>'after')::numeric = 3400);
select pg_temp.chk('no receipt, dip or expense was written',
  (select count(*) from public.fuel_receipts where bunk_id=:'a')
  + (select count(*) from public.dip_readings where bunk_id=:'a')
  + (select count(*) from public.expenses where bunk_id=:'a') = :other_rows);
select pg_temp.chk('the purchase rate is untouched',
  (select buy_rate from public.products where id=:'p1') = :buy0);
select pg_temp.chk('the addition is on the audit trail',
  exists (select 1 from public.bunk_audit where table_name='stock_additions' and op='INSERT'));
set role authenticated;
set request.jwt.claim.sub = 'd3333333-3333-3333-3333-333333333333';
select pg_temp.refused('operator cannot add stock three days back',
  format('select public.add_tank_stock(%L,%L,%L,100)', :'a', :'past', :'t1'));
select pg_temp.refused('nor a future date',
  format('select public.add_tank_stock(%L,%L,%L,100)', :'a', (:'today'::date + 1)::text, :'t1'));
select pg_temp.refused('zero litres refused',
  format('select public.add_tank_stock(%L,%L,%L,0)', :'a', :'today', :'t1'));
select pg_temp.refused('negative litres refused',
  format('select public.add_tank_stock(%L,%L,%L,-50)', :'a', :'today', :'t1'));
select pg_temp.refused('more than the tank can hold refused',
  format('select public.add_tank_stock(%L,%L,%L,%s)', :'a', :'today', :'t1', :'cap1'::numeric));
select pg_temp.refused('operator cannot write the table directly',
  format('insert into public.stock_additions(bunk_id,day,tank_id,qty,book_qty,applied) values (%L,%L,%L,99999,0,99999)', :'a', :'today', :'t1'));
select pg_temp.changes('operator cannot delete an addition',
  format('delete from public.stock_additions where bunk_id=%L', :'a'), 0);
set request.jwt.claim.sub = 'd4444444-4444-4444-4444-444444444444';
select pg_temp.refused('someone from another bunk cannot add stock',
  format('select public.add_tank_stock(%L,%L,%L,100)', :'a', :'today', :'t1'));
select pg_temp.chk('nor see the additions', (select count(*) from public.stock_additions) = 0);

set request.jwt.claim.sub = 'd1111111-1111-1111-1111-111111111111';
select public.add_tank_stock(:'a', :'today', :'t2', 1000) as add2 \gset
reset role;
select pg_temp.chk('a tank showing 0 (book -500) gets exactly the 1,000 added',
  (select current_stock from public.tanks where id=:'t2') = 1000);
set role authenticated;
set request.jwt.claim.sub = 'd1111111-1111-1111-1111-111111111111';
select pg_temp.changes('owner deletes the mistaken addition',
  format('delete from public.stock_additions where id=%L', :'add2'::jsonb->>'id'), 1);
reset role;
select pg_temp.chk('and the tank goes back to where it was (-500)',
  (select current_stock from public.tanks where id=:'t2') = -500);
-- a dip after an addition decides the stock; deleting the addition then changes nothing
set role authenticated;
set request.jwt.claim.sub = 'd1111111-1111-1111-1111-111111111111';
select public.add_tank_stock(:'a', :'today', :'t2', 300) ->> 'id' as add3 \gset
select pg_sleep(0.01);
select public.record_dip(:'a', :'today', :'t2', 250);
delete from public.stock_additions where id=:'add3';
reset role;
select pg_temp.chk('an addition deleted after a dip leaves the dip''s figure',
  (select current_stock from public.tanks where id=:'t2') = 250);

\set QUIET off
\echo
\echo '=== 2. Lubricant oils: products and stock ==='
\set QUIET on
set role authenticated;
set request.jwt.claim.sub = 'd2222222-2222-2222-2222-222222222222';
insert into public.oil_products(bunk_id,name,sku,price,gst) values (:'a','2T Oil','OIL',300,18) returning id as o1 \gset
insert into public.oil_products(bunk_id,name,sku,price,gst) values (:'a','20/40 - 1 Lit','OIL',290,18) returning id as o2 \gset
insert into public.oil_products(bunk_id,name,sku,price) values (:'a','Distilled Water','OIL',0) returning id as o3 \gset
select pg_temp.chk('manager adds oils', (select count(*) from public.oil_products where bunk_id=:'a') = 3);
select pg_temp.refused('the same name twice is refused',
  format('insert into public.oil_products(bunk_id,name,price) values (%L,%L,10)', :'a', ' 2t oil '));
select pg_temp.refused('nobody types a stock figure in',
  format('insert into public.oil_products(bunk_id,name,price,stock) values (%L,%L,10,500)', :'a', 'Grease'));
select pg_temp.refused('nor edits it',
  format('update public.oil_products set stock=999 where id=%L', :'o1'));
select public.add_oil_stock(:'a', :'o1', 30, :'today', 'SUP/1', 250);
select public.add_oil_stock(:'a', :'o1', 8, :'today', 'SUP/2', 255);
select public.add_oil_stock(:'a', :'o2', 18, null, null, null, true);
select pg_temp.chk('manager adds 38 and 18 pieces',
  (select stock from public.oil_products where id=:'o1') = 38 and (select stock from public.oil_products where id=:'o2') = 18);
select pg_temp.refused('half a piece refused', format('select public.add_oil_stock(%L,%L,1.5,null,null,10)', :'a', :'o1'));
select pg_temp.refused('a purchase without a rate refused', format('select public.add_oil_stock(%L,%L,5)', :'a', :'o1'));
select pg_temp.refused('a negative rate refused', format('select public.add_oil_stock(%L,%L,5,null,null,-1)', :'a', :'o1'));
select pg_temp.chk('today''s purchase invoice: two lines, 30 × 250 + 8 × 255 = 9,540',
  (select count(*) from public.oil_moves where bunk_id=:'a' and day=:'today' and kind='stock') = 2
  and (select sum(qty*rate) from public.oil_moves where bunk_id=:'a' and day=:'today' and kind='stock') = 9540);
select pg_temp.chk('the opening stock is not on the invoice',
  not exists (select 1 from public.oil_moves where oil_id=:'o2' and kind='stock'));
select pg_temp.chk('the oil remembers its last purchase rate', (select buy_rate from public.oil_products where id=:'o1') = 255);
select public.add_oil_stock(:'a', :'o2', 4, :'past', 'SUP/0', 200);
select pg_temp.chk('an earlier day''s purchase is its own invoice',
  (select count(*) from public.oil_moves where bunk_id=:'a' and day=:'past' and kind='stock') = 1);
select id as mv from public.oil_moves where oil_id=:'o2' and day=:'past' \gset
select public.remove_oil_stock(:'a', :'mv');
select pg_temp.chk('a mistaken line comes off the invoice and out of stock',
  (select stock from public.oil_products where id=:'o2') = 18
  and not exists (select 1 from public.oil_moves where id=:'mv'));
set request.jwt.claim.sub = 'd3333333-3333-3333-3333-333333333333';
select pg_temp.refused('operator cannot add an oil',
  format('insert into public.oil_products(bunk_id,name,price) values (%L,%L,10)', :'a', 'Grease'));
select pg_temp.changes('nor change a price',
  format('update public.oil_products set price=1 where id=%L', :'o1'), 0);
select pg_temp.refused('nor add stock', format('select public.add_oil_stock(%L,%L,5,null,null,10)', :'a', :'o1'));
select id as mv1 from public.oil_moves where oil_id=:'o1' and ref='SUP/1' \gset
select pg_temp.refused('nor take a line off an invoice', format('select public.remove_oil_stock(%L,%L)', :'a', :'mv1'));
select pg_temp.chk('but sees the list', (select count(*) from public.oil_products where bunk_id=:'a') = 3);

\set QUIET off
\echo
\echo '=== 3. Bills ==='
\set QUIET on
-- the operator bills 3 × 2T oil and 1 × 20/40, with a discount, for cash
select public.record_oil_sale(:'a', :'today', jsonb_build_object('customer_name','Walk-in','mode','Cash','discount',50,
  'items', jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',2), jsonb_build_object('oil_id',:'o2','qty',1),
                             jsonb_build_object('oil_id',:'o1','qty',1)))) as b1 \gset
reset role;
select pg_temp.chk('bill 1: 3 × 300 + 290 = 1,190, less 50 = 1,140',
  (:'b1'::jsonb->>'bill_no')::int = 1 and (:'b1'::jsonb->>'total')::numeric = 1190
  and (:'b1'::jsonb->>'grand_total')::numeric = 1140);
select pg_temp.chk('the two lines for 2T oil are one line of 3',
  (select jsonb_array_length(items) from public.oil_sales where bill_no=1 and bunk_id=:'a') = 2);
select pg_temp.chk('stock went down: 38 → 35 and 18 → 17',
  (select stock from public.oil_products where id=:'o1') = 35 and (select stock from public.oil_products where id=:'o2') = 17);
select pg_temp.chk('no fuel tank moved',
  (select current_stock from public.tanks where id=:'t1') = 3400);
set role authenticated;
set request.jwt.claim.sub = 'd3333333-3333-3333-3333-333333333333';
select pg_temp.refused('more than the stock refused',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today',
    jsonb_build_object('mode','Cash','items',jsonb_build_array(jsonb_build_object('oil_id',:'o2','qty',18)))));
select pg_temp.refused('an oil with no price refused',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today',
    jsonb_build_object('mode','Cash','items',jsonb_build_array(jsonb_build_object('oil_id',:'o3','qty',1)))));
select pg_temp.refused('an empty cart refused',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today', jsonb_build_object('mode','Cash','items','[]'::jsonb)));
select pg_temp.refused('a discount above the total refused',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today',
    jsonb_build_object('mode','Cash','discount',301,'items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1)))));
select pg_temp.refused('a quantity of zero refused',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today',
    jsonb_build_object('mode','Cash','items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',0)))));
select pg_temp.refused('operator cannot bill three days back',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'past',
    jsonb_build_object('mode','Cash','items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1)))));
select pg_temp.refused('a credit bill needs a customer',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today',
    jsonb_build_object('mode','Credit','items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1)))));
select pg_temp.refused('operator cannot write a bill directly',
  format('insert into public.oil_sales(bunk_id,day,bill_no,mode,items,total,grand_total) values (%L,%L,99,%L,%L,1,1)',
    :'a', :'today', 'Cash', '[]'));
select pg_temp.chk('failed bills took no stock',
  (select stock from public.oil_products where id=:'o1') = 35 and (select stock from public.oil_products where id=:'o2') = 17);

-- credit
reset role;
insert into public.credit_customers(bunk_id,name,credit_limit) values (:'a','Sakthi Cabs',1000) returning id as c1 \gset
set role authenticated;
set request.jwt.claim.sub = 'd3333333-3333-3333-3333-333333333333';
select public.record_oil_sale(:'a', :'today', jsonb_build_object('mode','Credit','customer_id',:'c1',
  'items', jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',2)))) as b2 \gset
select pg_temp.chk('a credit bill puts 600 on the customer''s ledger',
  (select balance from public.customer_balances where customer_id=:'c1') = 600);
select pg_temp.chk('as slip OIL-2, naming what was sold',
  exists (select 1 from public.credit_txns where customer_id=:'c1' and slip_no='OIL-2' and note like '2 × 2T Oil%'));
select pg_temp.chk('the bill carries the customer''s name',
  (select customer_name from public.oil_sales where bill_no=2 and bunk_id=:'a') = 'Sakthi Cabs');
select pg_temp.refused('operator cannot take the customer past the limit',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today',
    jsonb_build_object('mode','Credit','customer_id',:'c1','items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',2)))));
select pg_temp.refused('operator cannot cancel a bill',
  format('select public.void_oil_sale(%L,%L)', :'a', :'b2'::jsonb->>'id'));
set request.jwt.claim.sub = 'd1111111-1111-1111-1111-111111111111';
select public.void_oil_sale(:'a', (:'b2'::jsonb->>'id')::uuid);
select pg_temp.chk('owner cancels bill 2: stock back to 35',
  (select stock from public.oil_products where id=:'o1') = 35);
select pg_temp.chk('and the credit comes off the ledger',
  (select balance from public.customer_balances where customer_id=:'c1') = 0);
select pg_temp.chk('the bill stays, marked cancelled',
  (select voided from public.oil_sales where bill_no=2 and bunk_id=:'a'));
select public.void_oil_sale(:'a', (:'b2'::jsonb->>'id')::uuid);
select pg_temp.chk('cancelling twice changes nothing',
  (select stock from public.oil_products where id=:'o1') = 35);
select public.record_oil_sale(:'a', :'today', jsonb_build_object('mode','UPI',
  'items', jsonb_build_array(jsonb_build_object('oil_id',:'o2','qty',1)))) ->> 'bill_no' as b3 \gset
select pg_temp.chk('the next bill is number 3 — no reuse, no gap', :'b3'::int = 3);
set request.jwt.claim.sub = 'd4444444-4444-4444-4444-444444444444';
select pg_temp.chk('another bunk sees no bills', (select count(*) from public.oil_sales) = 0);
select pg_temp.refused('nor can bill on this one',
  format('select public.record_oil_sale(%L,%L,%L)', :'a', :'today',
    jsonb_build_object('mode','Cash','items',jsonb_build_array(jsonb_build_object('oil_id',:'o1','qty',1)))));
set request.jwt.claim.sub = 'd1111111-1111-1111-1111-111111111111';
select id as mv2 from public.oil_moves where oil_id=:'o2' and kind='opening' \gset
select pg_temp.refused('a purchase line whose pieces were sold cannot come off',
  format('select public.remove_oil_stock(%L,%L)', :'a', :'mv2'));
reset role;
select pg_temp.chk('a sale does not fill the audit trail with stock changes',
  not exists (select 1 from public.bunk_audit where table_name='oil_products' and op='UPDATE'
               and old_row->>'buy_rate' is not distinct from new_row->>'buy_rate'));

\set QUIET off
\echo
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from _r;
