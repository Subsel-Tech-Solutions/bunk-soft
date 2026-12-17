/* ============================================================================
   BunkSoft — the December tracker sheet (v1.9.0), item by item
   Subsel Tech Solutions Pvt Ltd

   v1.6.0: optional product rates, Add stock, lubricant oil sales, run against
   the real app and the in-memory Supabase in test/fake-supabase.js, which
   mirrors supabase/fixes_dec.sql (proved against real PostgreSQL by
   supabase/test_fixes_dec.sql).

     node test/dec-e2e.mjs
   ========================================================================== */
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';

const ROOT = path.resolve('web'), TEST = path.resolve('test');
const MIME = {'.html':'text/html','.js':'text/javascript','.css':'text/css',
  '.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png'};
const server = http.createServer((req,res)=>{
  let p = req.url.split('?')[0];
  if (p==='/') p='/index.html';
  const file = p.startsWith('/__test/') ? path.join(TEST, p.slice(8)) : path.join(ROOT, p);
  fs.readFile(file,(e,buf)=>{
    if(e){res.writeHead(404);return res.end('nf');}
    res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'text/plain'});
    res.end(buf);
  });
});
await new Promise(r=>server.listen(4185,r));
const BASE='http://127.0.0.1:4185/';

const exe = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome','/opt/pw-browsers/chromium/chrome']
  .find(p => { try { return fs.existsSync(p); } catch { return false; } });
/* bunk.test resolves here too: a hostname that is not "local", for L-1 */
const b = await chromium.launch({ ...(exe ? {executablePath:exe} : {}),
  args:['--host-resolver-rules=MAP bunk.test 127.0.0.1'] });
const ctx = await b.newContext({viewport:process.env.MOBILE?{width:390,height:844}:{width:1440,height:1000}, acceptDownloads:true});
const p = await ctx.newPage();
const errs=[]; p.on('pageerror',e=>{errs.push(e.message); if(process.env.STACK)console.log('PAGEERR',e.stack);});
p.on('console',m=>{if(m.type()==='error'&&!/favicon|manifest|sw\.js|fonts\.googleapis|TUNNEL|Failed to fetch|BunkSoft/i.test(m.text()))errs.push('console: '+m.text());});
const fake = fs.readFileSync('test/fake-supabase.js','utf8');
await ctx.route('**/@supabase/supabase-js**', r =>
  r.fulfill({status:200, contentType:'text/javascript', body:fake}));
await ctx.route('**/js/config.js', r=>r.fulfill({status:200,contentType:'text/javascript',
  body:`window.BUNKSOFT_CONFIG={supabaseUrl:'https://demo.supabase.co',supabaseAnonKey:'${'x'.repeat(60)}'};`}));
await ctx.route('**/fonts.googleapis.com/**',r=>r.fulfill({status:200,contentType:'text/css',body:''}));
/* The PDF library is not reachable from the test machine. This stand-in
   records what the app asks it to draw, so the test can read the table back. */
await ctx.route('**/cdnjs.cloudflare.com/**', r => r.fulfill({status:200, contentType:'text/javascript', body:`
  (function(){
    if (window.jspdf) return;
    function Doc(){ this.calls=[]; this.tables=[]; this.lastAutoTable={finalY:200};
      this.internal={getNumberOfPages:()=>1}; window.__pdf=this; }
    var P = Doc.prototype;
    ['setFillColor','rect','setTextColor','setFont','setFontSize','roundedRect','setDrawColor',
     'setLineWidth','line','addPage','setPage'].forEach(function(m){ P[m]=function(){ return this; }; });
    P.text=function(t){ this.calls.push(Array.isArray(t)?t.join(' '):String(t)); return this; };
    P.autoTable=function(o){ this.tables.push(o); this.lastAutoTable={finalY:(o.startY||0)+20}; return this; };
    P.output=function(){ return new Blob(['%PDF-1.4 stand-in'],{type:'application/pdf'}); };
    window.jspdf={jsPDF:Doc}; window.jspdf.jsPDF.API={autoTable:true};
  })();`}));

let pass=0, fail=0;
const ok=(l,v,extra)=>{ v?pass++:fail++; console.log((v?'  PASS  ':'  FAIL  ')+l+(v||extra===undefined?'':'\n         '+extra)); };
const wait = ms => p.waitForTimeout(ms);
const shown=async sel=>{ const el=await p.$(sel); return !!el && await el.isVisible(); };
const count=async sel=>{ let n=0; for (const e of await p.$$(sel)) if (await e.isVisible()) n++; return n; };
const toastText=async()=>(await p.$$eval('.toast',els=>els.map(e=>e.textContent).join(' | ')).catch(()=>''));
const S = () => p.evaluate(()=>window.BunkSoft.S);
const iso = n => { const d=new Date(); d.setDate(d.getDate()+n);
  return new Date(d.getTime()-d.getTimezoneOffset()*6e4).toISOString().slice(0,10); };
const setDate = async d => { await p.evaluate(v=>{const el=document.querySelector('#curDate');el.value=v;
  el.dispatchEvent(new Event('change',{bubbles:true}));},d); await wait(900); };
const fillRow = async (i,f,v) => {
  const rows = await p.$$('#nozTable tbody tr[data-noz]');
  await rows[i].$eval(`input[data-fld="${f}"]`,(el,x)=>{el.value=x;el.dispatchEvent(new Event('input',{bubbles:true}));},String(v));
};
/* confirm() answers, queued; with none queued the answer is yes */
const answers=[];
const answer=v=>answers.push(v);
p.on('dialog', async d => { const v = answers.length ? answers.shift() : true; lastDialog = d.message(); v ? d.accept() : d.dismiss(); });
let lastDialog='';

/* ------------------------------------------------------------- fixtures --- */
async function seedPlatform(){
  await p.goto(BASE); await wait(500);
  await p.evaluate(()=>{
    const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    sessionStorage.setItem('__fakedb',JSON.stringify({bunks:[],memberships:[],
      profiles:[{id,full_name:'Avinash S'}],products:[],tanks:[],nozzles:[],business_days:[],
      shifts:[],readings:[],credit_customers:[],credit_txns:[],fuel_receipts:[],
      dip_readings:[],expenses:[],cash_deposits:[],bunk_audit:[],stock_additions:[],oil_products:[],oil_moves:[],oil_sales:[]}));
    sessionStorage.setItem('__fakestate',JSON.stringify({
      users:[{id,email:'admin@subsel.in',password:'Subsel2026Admin',name:'Avinash S',
              created_at:new Date().toISOString(),suspended:false}], admins:[id], audit:[]}));
  });
  await p.goto(BASE); await wait(400);
  return p.evaluate(async ()=>{
    const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm');
    const sb = createClient('https://demo.supabase.co','x'.repeat(60),{auth:{storageKey:'setup'}});
    await sb.auth.signInWithPassword({email:'admin@subsel.in',password:'Subsel2026Admin'});
    const r = await sb.rpc('admin_create_business',{p_bunk_name:'Sri Balaji Fuels',
      p_email:'owner@subsel.com',p_password:'BunkSoft2026x',p_owner_name:'Kumaran',
      p_brand:'Indian Oil',p_place:'Coimbatore',p_seed:true});
    await sb.rpc('admin_create_staff',{p_bunk:r.data.bunk_id,p_email:'op@subsel.com',
      p_password:'OperPass2026x',p_role:'operator',p_full_name:'Ravi'});
    await sb.auth.signOut();
    return r.data;
  });
}
async function signIn(email,pw){
  await p.evaluate(()=>{ try{ sessionStorage.removeItem('__fakesess:bunksoft-app-auth');
    localStorage.removeItem('bunksoft.bunk'); }catch{} });
  await p.goto(BASE); await wait(700);
  await p.fill('#au_email',email); await p.fill('#au_pass',pw);
  await p.click('#au_go'); await wait(1600);
}
const asOwner = () => signIn('owner@subsel.com','BunkSoft2026x');
const asOperator = () => signIn('op@subsel.com','OperPass2026x');
async function setRates(sell,buy){
  await p.click('[data-act="rates"]'); await wait(300);
  const ids = await p.evaluate(()=>window.BunkSoft.S.config.products.filter(x=>!x.archived).map(x=>x.id.replace(/[^a-zA-Z0-9_-]/g,'_')));
  for (const id of ids){ await p.fill('#rt_s_'+id,String(sell)); await p.fill('#rt_b_'+id,String(buy)); }
  await p.click('[data-act="saverates"]'); await wait(700);
}
async function fillTanks(){
  await p.click('[data-tab="setup"]'); await wait(700);
  const ids = await p.evaluate(()=>window.BunkSoft.S.tanks.map(t=>t.id));
  for (const id of ids){
    await p.selectOption('#os_tank',id); await p.fill('#os_qty','5000');
    await p.click('[data-act="openstock"]'); await wait(700);
  }
}

const T = () => p.evaluate(()=>window.__T);
const tankStock = id => p.evaluate(i=>window.__T.tanks.find(t=>t.id===i).current_stock, id);
const dayFig = () => p.evaluate(()=>{ const B=window.BunkSoft; return JSON.stringify(B.dayTotals?B.dayTotals(B.S.date):null); });


/* ======================================================================== */
const today = await p.evaluate(()=>{ const x=new Date(); return new Date(x.getTime()-x.getTimezoneOffset()*6e4).toISOString().slice(0,10); });
const view = () => p.textContent('#view');
const vis = shown;
const shot = async (n,full=true) => { if(process.env.SHOTS){ await p.screenshot({path:'/tmp/shots/'+n+'.png',fullPage:full}); } };
await seedPlatform();
await asOwner();
await setRates(100,90);
await fillTanks();

console.log('\n1. Customers tab (F-14), address / email / vehicles (F-13), opening balance (F-20)');
await p.click('[data-tab="cust"]'); await wait(500);
ok('the admin has a Customers tab', await vis('#custTable'));
await p.click('[data-act="newcust"]'); await wait(300);
ok('the form asks email and address', await vis('#cu_email') && await vis('#cu_addr'));
await p.fill('#cu_name','Annai Transports'); await p.fill('#cu_phone','9876500000');
await p.fill('#cu_email','annai@t.com'); await p.fill('#cu_addr','12 East St, Thanjavur');
await p.fill('#cu_veh','tn49 ab 1234, TN49 CD 5678'); await p.fill('#cu_limit','5000'); await p.fill('#cu_open','1000');
await p.click('[data-act="savecust"]'); await wait(1200);
const c1 = await p.evaluate(()=>window.__T.credit_customers.find(c=>c.name==='Annai Transports'));
ok('saved with email, address, two vehicles (upper-cased) and opening 1,000',
  c1 && c1.email==='annai@t.com' && c1.address==='12 East St, Thanjavur' && c1.vehicle==='TN49 AB 1234, TN49 CD 5678' && +c1.opening_balance===1000, JSON.stringify(c1));
ok('the list shows the outstanding from the opening balance', /Annai Transports[\s\S]*₹1,000/.test(await p.textContent('#custTable')));
await p.click('[data-act="viewcust"]'); await wait(300);
ok('View shows the details', /annai@t\.com/.test(await p.textContent('.modal')) && /TN49 CD 5678/.test(await p.textContent('.modal')));
await p.click('.modal [data-act="editcust"]'); await wait(300);
await p.fill('#cu_phone','9876511111'); await p.click('[data-act="savecust"]'); await wait(1000);
ok('Edit saves a change', await p.evaluate(()=>window.__T.credit_customers.find(c=>c.name==='Annai Transports').phone)==='9876511111');
/* 24 more customers: the list pages at 20 */
await p.evaluate(()=>{ const b=window.__T.bunks[0].id; for(let i=1;i<=24;i++) window.__T.credit_customers.push({id:'cccccccc-0000-4000-8000-'+String(i).padStart(12,'0'),
  bunk_id:b,name:'Fleet '+String(i).padStart(2,'0'),phone:null,vehicle:null,credit_limit:0,opening_balance:0,archived:false,created_at:new Date().toISOString()}); });
await setDate(today); await p.click('[data-tab="cust"]'); await wait(500);
ok('25 customers: page 1 of 2', /1–20 of 25/.test(await p.textContent('[data-pager="customers"]')));
await p.click('[data-pager="customers"] [data-act="pg"]:has-text("Next")'); await wait(300);
ok('Next shows 21–25', /21–25 of 25/.test(await p.textContent('[data-pager="customers"]')));
await p.fill('#custSearch','annai'); await wait(500);
ok('search finds one customer', (await p.$$('#custTable tbody tr')).length===1 && /Annai/.test(await p.textContent('#custTable')));
await p.fill('#custSearch',''); await wait(400);

console.log('\n2. Credit sale (F-2): vehicles of the customer, bill / indent / rate / status / comments; limit (O-3)');
await p.click('[data-tab="shift"]'); await wait(600);
const cid = c1.id;
await p.selectOption('#cr_cust',cid); await p.dispatchEvent('#cr_cust','change'); await wait(150);
const vopts = await p.$$eval('#cr_veh option',o=>o.map(x=>x.textContent));
ok('picking the customer lists their two vehicles', vopts.includes('TN49 AB 1234') && vopts.includes('TN49 CD 5678'), vopts.join('|'));
await p.selectOption('#cr_veh','TN49 CD 5678');
await p.fill('#cr_qty','10'); await p.fill('#cr_rate','95'); await p.dispatchEvent('#cr_rate','input'); await wait(100);
ok('a custom rate works out the amount: 10 × 95 = 950', await p.inputValue('#cr_amt')==='950.00');
ok('the limit line shows what they will owe', /1,950/.test(await p.textContent('#cr_warn')));
ok('there is no Status field on a credit sale (follow-up 6)', !(await p.$('#cr_status')));
await p.fill('#cr_slip','B-101'); await p.fill('#cr_indent','IND-7'); await p.fill('#cr_note','driver Kumar');
await p.click('[data-act="addcredit"]'); await wait(1200);
const s1 = await p.evaluate(()=>window.__T.credit_txns.find(t=>t.slip_no==='B-101'));
ok('saved with vehicle, bill, indent, rate and comment',
  s1 && s1.vehicle==='TN49 CD 5678' && s1.indent_no==='IND-7' && +s1.rate===95 && s1.note==='driver Kumar' && +s1.amount===950, JSON.stringify(s1));
ok('the shift lists it with indent and comment, no status', /IND-7[\s\S]*driver Kumar/.test(await p.textContent('#creditTable')) && !/Status/.test(await p.textContent('#creditTable thead')));

console.log('\n3. Expenses in Sales Entry (F-17, O-1) and the short / excess (F-8)');
await p.fill('#se_amt','2000'); await p.fill('#se_note','tea and snacks');
await p.click('[data-act="addshiftexp"]'); await wait(1100);
const e1 = await p.evaluate(()=>window.__T.expenses.find(e=>e.note==='tea and snacks'));
ok('saved against this shift, paid in cash', e1 && e1.shift_name && e1.mode==='Cash', JSON.stringify(e1));
ok('the shift lists it', /tea and snacks/.test(await p.textContent('#shiftExpTable')));
ok('the meter has an Expenses box with ₹2,000', /2,000/.test(await p.textContent('#mExp')));
await fillRow(0,'close',100);
const due = await p.evaluate(()=>{ const t=document.querySelector('#mDue').textContent; return +t.replace(/[^\d]/g,''); });
await p.fill('#f_cash',String(due-950-2000)); await p.dispatchEvent('#f_cash','input'); await wait(100);
ok(`due ${due}, credit 950, expenses 2,000, cash ${due-2950}: in balance`, /₹0\.00/.test(await p.textContent('#mDiff')), await p.textContent('#mDiff'));
ok('Accounted counts the expense', +(await p.textContent('#mAcct')).replace(/[^\d]/g,'')===due);

console.log('\n4. Paytm and CCMS / HP Pay (F-9, F-18)');
const coll = await p.textContent('#view');
ok('Collections offers Paytm and CCMS / HP Pay, not Card and UPI', /Paytm ₹/.test(coll) && /CCMS \/ HP Pay ₹/.test(coll) && !/>Card ₹</.test(await p.innerHTML('#view')));

console.log('\n5. Cash closure (F-19)');
ok('Starting balance, Total available, Actual cash on hand, Excess / shortage are there',
  await vis('#f_float') && await vis('#ccAvail') && await vis('#f_counted') && await vis('#ccDiff'));
await p.fill('#f_float','5000'); await p.dispatchEvent('#f_float','input');
const cash = due-2950;
await p.fill('#f_counted',String(cash+5000-50)); await p.dispatchEvent('#f_counted','input'); await wait(100);
ok('total available = 5,000 + cash', +(await p.textContent('#ccAvail')).replace(/[^\d.]/g,'')===cash+5000);
ok('50 short is shown as a shortage', /−₹50\.00/.test(await p.textContent('#ccDiff')) && /shortage/.test(await p.textContent('#ccDiffNote')));
await p.click('[data-act="saveshift"]:not([data-close="1"])'); await wait(1500);
const sh = await p.evaluate(()=>window.__T.shifts[0]);
ok('saved: starting balance 5,000 and cash on hand', +sh.opening_float===5000 && +sh.cash_counted===cash+4950, JSON.stringify({f:sh.opening_float,c:sh.cash_counted}));
await setDate(today); await p.click('[data-tab="shift"]'); await wait(500);
await shot('01-sales-entry');
ok('and read back after a reload', await p.inputValue('#f_float')==='5000' && /shortage/.test(await p.textContent('#ccDiffNote')));

console.log('\n6. Daily sales records (F-6, F-12)');
ok('the table has today, Open, with its total', /Open/.test(await p.textContent('#dailyTable')) && await p.$('#dailyTable tr.cur'));
await p.click('#dailyTable tr.cur [data-act="daynote"]'); await wait(300);
await p.fill('#dn_text','Power cut 2 hrs'); await p.click('[data-act="savedaynote"]'); await wait(1000);
ok('a comment is saved and shown', /Power cut 2 hrs/.test(await p.textContent('#dailyTable')));
await p.click('[data-act="saveshift"][data-close="1"]'); await wait(1500);
await p.click('[data-act="closemodal"]').catch(()=>{}); await wait(200);
await p.evaluate(()=>{ const sh=window.BunkSoft.S.config.shifts; document.querySelector(`[data-act="setshift"][data-shift="${sh[1]}"]`).click(); }); await wait(500);
await p.click('[data-act="saveshift"][data-close="1"]'); await wait(1500);
await p.click('[data-act="closemodal"]').catch(()=>{}); await wait(300);
ok('both shifts closed, the day is still Open until Close day', /Open/.test(await p.textContent('#dailyTable tr.cur')));
await p.click('[data-act="closeday"]'); await wait(300); await p.click('[data-act="confirmcloseday"]'); await wait(1200);
ok('Close day: the day is Closed with its time', /Closed/.test(await p.textContent('#dailyTable tr.cur')) && !/—\s*Power/.test(await p.textContent('#dailyTable tr.cur')));

console.log('\n7. Expense types (F-3)');
await p.click('[data-tab="expense"]'); await wait(500);
await p.click('[data-act="addexphead"]'); await wait(300);
await p.fill('#eh_name','Generator diesel'); await p.click('[data-act="saveexphead"]'); await wait(1000);
ok('the admin adds "Generator diesel"', (await p.$$eval('#ex_head option',o=>o.map(x=>x.textContent))).includes('Generator diesel'));
ok('an expense added here defaults to the office, not a drawer', await p.inputValue('#ex_shift')==='');

console.log('\n8. Oil sales: quick add (F-7), split payment, email, cashier, discount % (F-20)');
const oil = await p.evaluate(async d=>{ const r=window.BunkSoft.repo; const o=await r.saveOil({name:'2T Oil',price:300});
  await r.addOilStock(o.id,20,d,{opening:true}); return o.id; }, today);
await p.evaluate(()=>{ window.BunkSoft.S.oils=undefined; });
await p.click('[data-tab="oil"]'); await wait(800);
ok('the list shows Unit price, Stock and Quantity with Add to cart', /Unit price/.test(await p.textContent('#oilTable thead')) && /Stock/.test(await p.textContent('#oilTable thead')) && await vis(`[data-act="oiladd"][data-id="${oil}"]`));
await p.fill(`[data-oq="${oil}"]`,'4'); await p.click(`[data-act="oiladd"][data-id="${oil}"]`); await wait(300);
await p.click('[data-act="oilcheckout"]'); await wait(300);
ok('checkout asks email, cashier, discount % and the split', await vis('#oc_email') && await vis('#oc_cashier') && await vis('#oc_pct') && await vis('#oc_pay_Cash') && await vis('#oc_pay_Credit'));
await p.fill('#oc_name','Raja'); await p.fill('#oc_email','raja@t.com'); await p.fill('#oc_cashier','Ravi');
await p.fill('#oc_pct','10'); await p.dispatchEvent('#oc_pct','input'); await wait(100);
ok('10% off 1,200 = 1,080, and cash takes it all to start', /1,080\.00/.test(await p.textContent('#oc_grand')) && await p.inputValue('#oc_pay_Cash')==='1080.00');
await p.fill('#oc_pay_Cash','500'); await p.fill('#oc_pay_UPI','280'); await p.dispatchEvent('#oc_pay_UPI','input');
ok('the split says what is still to collect', /300\.00 still to collect/.test(await p.textContent('#oc_paystate')));
await p.fill('#oc_pay_Credit','300'); await p.dispatchEvent('#oc_pay_Credit','input'); await wait(100);
ok('a credit part asks for the account', await vis('#oc_cust'));
await shot('02-checkout',false);
await p.selectOption('#oc_cust',cid);
await p.click('[data-act="oilsubmit"]'); await wait(1600);
const bill = await p.evaluate(()=>window.__T.oil_sales[window.__T.oil_sales.length-1]);
ok('saved as Split with email, cashier, 10% and the parts', bill && bill.mode==='Split' && bill.email==='raja@t.com' && bill.cashier==='Ravi'
  && +bill.discount_pct===10 && bill.payments.Cash===500 && bill.payments.UPI===280 && bill.payments.Credit===300 && +bill.grand_total===1080, JSON.stringify(bill));
ok('only the credit part (300) goes on the ledger', await p.evaluate(b=>+window.__T.credit_txns.find(t=>t.slip_no==='OIL-'+b).amount, bill.bill_no)===300);
ok('the bill shows the split', /Cash ₹500\.00 · UPI ₹280\.00 · Credit ₹300\.00/.test(await p.textContent('.modal')));
await p.click('[data-act="closemodal"]'); await wait(200);
await p.click('[data-act="oilview"][data-v="bills"]'); await wait(300);
ok('the bills list totals by tender (F-20.5)', /Cash ₹500[\s\S]*UPI ₹280[\s\S]*Credit ₹300/.test(await p.textContent('#billTable tfoot')));

console.log('\n9. Credit limit warning (O-3, F-13)');
await p.click('[data-tab="shift"]'); await wait(500);
await p.evaluate(()=>{ const sh=window.BunkSoft.S.config.shifts; document.querySelector(`[data-act="setshift"][data-shift="${sh[0]}"]`).click(); }); await wait(300);
const owes = await p.evaluate(id=>window.BunkSoft.S.customers.find(c=>c.id===id).balance, cid);
ok('they now owe 1,000 + 950 + 300 = 2,250', owes===2250, owes);
// the morning shift is closed: an admin can still add; reopen not needed for the warning
await p.selectOption('#cr_cust',cid).catch(()=>{}); await p.dispatchEvent('#cr_cust','change').catch(()=>{});
await p.fill('#cr_amt','3000').catch(()=>{}); await p.dispatchEvent('#cr_amt','input').catch(()=>{}); await wait(100);
ok('a sale that goes over says so before Add', await p.evaluate(()=>document.querySelector('#cr_warn')?.classList.contains('bad')) && /Over the credit limit/.test(await p.textContent('#cr_warn')));
await p.click('[data-act="addcredit"]'); await wait(1300);
await p.click('[data-tab="credit"]'); await wait(500);
await shot('03-credit');
ok('the Credit tab warns about the account over its limit', /over the credit limit/i.test(await p.textContent('#limitBanner')) && /Annai/.test(await p.textContent('#limitBanner')));
ok('a payment records who received it and links to the day', await (async()=>{
  await p.click(`[data-act="pay"][data-id="${cid}"]`); await wait(300);
  await p.fill('#pm_amt','500'); await p.fill('#pm_by','Ravi'); await p.click('[data-act="savepay"]'); await wait(1400);
  await p.click('[data-act="closemodal"]').catch(()=>{}); await wait(300);
  const t=await p.evaluate(()=>window.__T.credit_txns.find(x=>x.kind==='payment'));
  return t && t.received_by==='Ravi' && /Ravi/.test(await view()) && await vis('[data-act="openday"]'); })());

console.log('\n10. Reports (F-4, F-10, F-11, O-4) with pagination');
await p.evaluate(()=>{ const b=window.__T.bunks[0].id, d=window.BunkSoft.S.date; for(let i=1;i<=25;i++) window.__T.expenses.push({id:'eeeeeeee-0000-4000-8000-'+String(i).padStart(12,'0'),
  bunk_id:b,day:d,head:'Misc',mode:'Cash',amount:10,note:'bulk '+i,shift_name:null,created_at:new Date().toISOString()}); });
await setDate(today);
await p.click('[data-tab="report"]'); await wait(1500);
const reps = await p.$$eval('#repPick option',o=>o.map(x=>x.value));
ok('ten reports to pick from', reps.length===10, reps.join(','));
for (const r of reps){
  await p.selectOption('#repPick',r); await wait(500);
  ok('report '+r+' draws', await vis('#repTable') && !/undefined|NaN/.test(await p.textContent('#repTable')), (await p.textContent('#repTable')).slice(0,200));
}
await p.selectOption('#repPick','daily'); await wait(400);
ok('daily sales: today, with oil sales in the total', /1,080/.test(await p.textContent('#repTable')));
await p.selectOption('#repPick','expense'); await wait(400);
ok('expense report pages: 1–20 of 26', /1–20 of 26/.test(await p.textContent('[data-pager="rep-expense"]')), await p.textContent('[data-pager="rep-expense"]').catch(()=>''));
await p.click('[data-pager="rep-expense"] [data-act="pg"]:has-text("Next")'); await wait(300);
ok('Next shows 21–26', /21–26 of 26/.test(await p.textContent('[data-pager="rep-expense"]')));
ok('the total is the whole period, not the page', /2,000[\s\S]*Total[\s\S]*5,250|Total[\s\S]*2,250/.test(await p.textContent('#repTable')) || /2,250/.test(await p.textContent('#repTable .totalrow')), await p.textContent('#repTable .totalrow'));
const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-act="exportrep"]')]);
const csvText = fs.readFileSync(await dl.path(),'utf8');
ok('Export CSV carries all 26 rows and the total', csvText.split(/\r\n/).filter(l=>/^\d{4}-\d\d-\d\d,/.test(l)).length===26 && /Total/.test(csvText), csvText.split(/\r\n/).length);
await p.selectOption('#repPick','credit'); await wait(800);
ok('credit sales report lists the slip with bill and indent', /B-101[\s\S]*IND-7/.test(await p.textContent('#repTable')));
/* follow-up 5: the credit report filters by customer */
await p.selectOption('#repCust', s1.customer_id); await wait(400);
ok('filtered to one customer, only their sales', (await p.$$eval('#repTable tbody tr:not(.totalrow)', r => r.length)) >= 1 && !/Fleet/.test(await p.textContent('#repTable')) && /Annai/.test(await p.textContent('#repTable')));
await p.selectOption('#repCust', ''); await wait(300);
await shot('04-report-credit');
ok('no status column in the credit report', !/Status/.test(await p.textContent('#repTable thead')));
ok('P&L counts the oils', /Lubricant oil sales \(counter\)[\s\S]*1,080/.test(await view()));
/* F-5: a month's export reads the whole month first */
await p.evaluate(()=>{ window.BunkSoft.S.loadedDates=new Set([window.BunkSoft.S.date]); });
await p.click('[data-act="range"][data-r="30"]'); await wait(200);
const [dl2] = await Promise.all([p.waitForEvent('download'), p.click('[data-act="export-pl"]')]);
ok('the P&L export is for the whole period', /Period,.*to/.test(fs.readFileSync(await dl2.path(),'utf8')) && await p.evaluate(()=>!window.BunkSoft.missingDays(window.BunkSoft.S.range.from,window.BunkSoft.S.range.to).length));

console.log('\n11. Dashboard (F-10) and the day report PDF (F-16)');
await p.click('[data-tab="dash"]'); await wait(900);
await shot('05-dashboard');
ok('six report tiles', (await p.$$('.rtile')).length===6);
ok("today's sales include the oils", /Total Sales[\s\S]*\+ ₹1,080 oils/.test(await view()));
await p.click('.rtile[data-r="tanks"]'); await wait(600);
ok('a tile opens its report', await p.evaluate(()=>window.BunkSoft.S.tab)==='report' && await p.inputValue('#repPick')==='tanks');
await p.click('[data-tab="dash"]'); await wait(500);
if(process.env.STACK)console.log('DBG', await p.evaluate(async d=>{ try{ const l=await window.BunkSoft.repo.loadOilSales(d); return JSON.stringify({n:l.length,d,report:window.BunkSoft.S.report,sd:window.BunkSoft.S.date}); }catch(e){return 'ERR '+e.message;} }, today));
await p.click('[data-act="pdf-day"]'); await wait(1500);
const pdfT = await p.evaluate(()=>(window.__pdf?.tables||[]).map(t=>({h:t.head[0],b:t.body})));
const oilT = pdfT.find(t=>t.h.join('|')==='Name|Total Amount|Total Discount');
const invT = pdfT.find(t=>t.h.join('|')==='Product|Unit Price|Quantity|Total Amount|Available Stock');
ok('Day PDF: OILS PRODUCTS SALES has Name, Total Amount, Total Discount', oilT && JSON.stringify(oilT.b[0]).includes('2T Oil') && JSON.stringify(oilT.b[0]).includes('120.00'), JSON.stringify(oilT));
ok('Day PDF: INVOICE PRODUCT DETAILS has Product, Unit Price, Quantity, Total Amount, Available Stock', invT && JSON.stringify(invT.b[0]).includes('"4"') && JSON.stringify(invT.b[0]).includes('"16"'), JSON.stringify(invT));
ok('Day PDF: collections use Paytm and CCMS / HP Pay', pdfT.some(t=>t.h.includes('Paytm')&&t.h.includes('CCMS / HP Pay')));

console.log('\n12. The Manager login');
await asOperator();
ok('the manager has Customers but no Add or Edit', await (async()=>{ await p.click('[data-tab="cust"]'); await wait(500); await shot('06-customers-manager');
  return await vis('#custTable') && !(await p.$('[data-act="newcust"]')) && !(await p.$('[data-act="editcust"]')); })());
await p.click('[data-tab="expense"]'); await wait(500);
await p.click('[data-act="addexphead"]'); await wait(300);
await p.fill('#eh_name','Water can'); await p.click('[data-act="saveexphead"]'); await wait(1000);
ok('the manager can add an expense type too', (await p.$$eval('#ex_head option',o=>o.map(x=>x.textContent))).includes('Water can'));
await p.click('[data-tab="report"]'); await wait(900);
await p.selectOption('#repPick','credit'); await wait(800);
ok('the manager sees the credit report', /B-101/.test(await p.textContent('#repTable')));
ok('no page errors', !errs.length, errs.slice(0,3).join(' | '));
console.log(`\n  ${pass} passed, ${fail} failed`);
await b.close(); server.close();
process.exit(fail?1:0);
