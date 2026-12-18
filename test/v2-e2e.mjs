/* ============================================================================
   BunkSoft — v2.0.0 end to end: Close day, the Manager in Settings, oil purchases, every figure checked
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
await new Promise(r=>server.listen(4187,r));
const BASE='http://127.0.0.1:4187/';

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
const view = () => p.textContent('#view');
const vis = shown;
const amt = s => +String(s).replace(/[^\d.\-−]/g,'').replace('−','-');
const shot = async (n,full=true) => { if(process.env.SHOTS){ await p.screenshot({path:'/tmp/shots/'+n+'.png',fullPage:full}); } };
await seedPlatform();
await asOwner();
await setRates(100,90);
await fillTanks();
const oil = await p.evaluate(async ()=>{ const r=window.BunkSoft.repo; const o=await r.saveOil({name:'2T Oil',price:300}); return o.id; });
const cid = await p.evaluate(async ()=>{ const r=window.BunkSoft.repo; const c=await r.addCustomer({name:'Annai Transports',vehicle:'TN49 AB 1234',limit:50000,opening:0}); return c.id; });

console.log('\n1. The Manager runs Settings (point 1)');
await asOperator();
await p.click('[data-tab="setup"]'); await wait(800);
ok('the manager sees Settings with Save buttons', !!(await p.$('[data-act="savecfg"]')) && !!(await p.$('#oilSettings [data-act="addoil"]')));
ok('and the Revise rates button', !!(await p.$('#rateBoard [data-act="rates"]')));
await p.click('[data-act="rates"]'); await wait(300);
const pid = await p.evaluate(()=>window.BunkSoft.S.config.products[0].id);
const pidc = pid.replace(/[^a-zA-Z0-9_-]/g,'_');
await p.fill('#rt_s_'+pidc,'101'); await p.click('[data-act="saverates"]'); await wait(900);
ok('the manager revised MS to ₹101', await p.evaluate(id=>window.BunkSoft.S.days[window.BunkSoft.S.date].rates[id].sell, pid)==101);
await p.click('[data-act="rates"]'); await wait(300); await p.fill('#rt_s_'+pidc,'100'); await p.click('[data-act="saverates"]'); await wait(900);
ok('no Dashboard for the manager', !(await p.$('[data-tab="dash"]')));

console.log('\n2. A day of business, every figure checked');
await p.click('[data-tab="shift"]'); await wait(700);
ok('the day bar says Day open, with Close day', /Day open/.test(await p.textContent('#dayBar')) && !!(await p.$('[data-act="closeday"]')));
await p.selectOption('#cr_cust',cid); await p.dispatchEvent('#cr_cust','change');
await p.fill('#cr_qty','10'); await p.fill('#cr_rate','95'); await p.dispatchEvent('#cr_rate','input');
await p.fill('#cr_slip','B-1'); await p.click('[data-act="addcredit"]'); await wait(1200);
await p.fill('#se_amt','2000'); await p.fill('#se_note','tea'); await p.click('[data-act="addshiftexp"]'); await wait(1100);
await fillRow(0,'close',100);
await p.fill('#f_cash','7050'); await p.dispatchEvent('#f_cash','input'); await wait(100);
ok('meter: due 10,000 = 7,050 + 950 + 2,000, short/excess 0', amt(await p.textContent('#mDue'))===10000 && amt(await p.textContent('#mAcct'))===10000 && /₹0\.00/.test(await p.textContent('#mDiff')));
await p.click('[data-act="saveshift"][data-close="1"]'); await wait(1500);
await p.click('[data-act="closemodal"]').catch(()=>{}); await wait(300);

console.log('\n3. Oil purchase cart (point 2)');
await p.click('[data-tab="oil"]'); await wait(800);
await p.click('[data-act="oilview"][data-v="purchase"]'); await wait(400);
ok('Oil Sales has a Purchase tab with qty, rate and Add to cart', !!(await p.$(`[data-pq="${oil}"]`)) && !!(await p.$(`[data-pr="${oil}"]`)) && !!(await p.$(`[data-act="purcart"][data-id="${oil}"]`)));
await p.fill(`[data-pq="${oil}"]`,'10'); await p.fill(`[data-pr="${oil}"]`,'240'); await p.click(`[data-act="purcart"][data-id="${oil}"]`); await wait(300);
ok('the purchase cart shows 10 × 240 = 2,400', /2,400\.00/.test(await p.textContent('#purCart')));
await p.click('[data-act="purcheckout"]'); await wait(300);
ok('the popup has supplier, bill no., items, GST, total, mode, paid and balance',
  await vis('#pc_sup') && await vis('#pc_ref') && await vis('#pcItems') && /GST/.test(await p.textContent('.modal')) && await vis('#pc_mode') && await vis('#pc_paid') && await vis('#pc_bal'));
ok('total 2,400 with 366.10 of GST inside (18%)', /2,400\.00/.test(await p.textContent('#pc_total')) && /366\.10/.test(await p.textContent('.modal')));
await p.selectOption('#pc_mode','Credit'); await p.dispatchEvent('#pc_mode','input'); await wait(100);
ok('Credit: paid 0, balance 2,400', await p.inputValue('#pc_paid')==='0.00' && /2,400\.00/.test(await p.textContent('#pc_bal')));
await p.selectOption('#pc_mode','Cash'); await p.dispatchEvent('#pc_mode','input'); await wait(100);
ok('Cash: paid 2,400, balance 0', await p.inputValue('#pc_paid')==='2400.00' && /₹0\.00/.test(await p.textContent('#pc_bal')));
await p.fill('#pc_paid','2000'); await p.dispatchEvent('#pc_paid','input'); await wait(100);
ok('part payment: balance 400', /400\.00/.test(await p.textContent('#pc_bal')));
await p.fill('#pc_sup','Sri Lubes'); await p.fill('#pc_ref','SL-77');
await shot('v2-01-purchase-popup',false);
await p.click('[data-act="pursubmit"]'); await wait(1500);
const pb = await p.evaluate(()=>window.__T.oil_purchases[0]);
ok('bill saved: Cash, paid 2,000 of 2,400, supplier and bill no.', pb && pb.mode==='Cash' && +pb.paid===2000 && +pb.total===2400 && pb.supplier==='Sri Lubes' && pb.supplier_bill==='SL-77', JSON.stringify(pb));
ok('stock 0 → 10 and purchase rate 240', await p.evaluate(id=>{const o=window.__T.oil_products.find(x=>x.id===id);return +o.stock===10&&+o.buy_rate===240;}, oil));
ok('the bill view shows paid and balance', /Paid \(Cash\)[\s\S]*2,000\.00[\s\S]*Balance to pay[\s\S]*400\.00/.test(await p.textContent('.modal')));
await p.click('[data-act="closemodal"]'); await wait(300);
ok('the purchase bills list totals it', /PB-1[\s\S]*Sri Lubes[\s\S]*SL-77/.test(await p.textContent('#purBillTable')) && /2,400\.00[\s\S]*2,000\.00[\s\S]*400\.00/.test(await p.textContent('#purBillTable tfoot')));
ok('and the line is on the day\'s purchase invoice', await p.evaluate(()=>window.__T.oil_moves.some(m=>m.kind==='stock'&&m.ref==='SL-77'&&+m.qty===10)));
/* sell 4 of them */
await p.click('[data-act="oilview"][data-v="products"]'); await wait(300);
await p.fill(`[data-oq="${oil}"]`,'4'); await p.click(`[data-act="oiladd"][data-id="${oil}"]`); await wait(200);
await p.click('[data-act="oilcheckout"]'); await wait(300);
await p.fill('#oc_pct','10'); await p.dispatchEvent('#oc_pct','input');
await p.fill('#oc_pay_Cash','800'); await p.fill('#oc_pay_UPI','280'); await p.dispatchEvent('#oc_pay_UPI','input');
await p.click('[data-act="oilsubmit"]'); await wait(1500);
await p.click('[data-act="closemodal"]').catch(()=>{}); await wait(200);
ok('sold 4 × 300 less 10% = 1,080 (cash 800, UPI 280)', await p.evaluate(()=>{const b=window.__T.oil_sales[0];return +b.grand_total===1080&&b.payments.Cash===800&&b.payments.UPI===280;}));

console.log('\n4. The figures agree everywhere');
await asOwner(); await setDate(await p.evaluate(()=>window.BunkSoft.S.date));
await p.click('[data-tab="dash"]'); await wait(1500);
const cb = await p.evaluate(()=>{ const c=window.BunkSoft.cashBook(window.BunkSoft.S.date); return {closing:c.closing,oilCash:c.oilCash,purCash:c.purCash,toBank:c.toBank}; });
ok('cash book: 0 + 7,050 cash sales + 800 oil cash − 2,000 oil purchase cash = 5,850', cb.closing===5850 && cb.oilCash===800 && cb.purCash===2000, JSON.stringify(cb));
ok('into the bank: 280 oil UPI', cb.toBank===280, JSON.stringify(cb));
const dv = await view();
ok('dashboard Total Sales = 10,000 fuel + 1,080 oil = 11,080', /Total Sales[\s\S]*₹11,080/.test(dv));
ok('dashboard net = fuel 1,000 + oil (1,080 − 4×240) − expenses 2,000 = −880', /Net for the day[\s\S]*−₹880/.test(dv), (dv.match(/Net for the day.{0,40}/)||[''])[0]);
ok('the cash book shows the oil cash and the purchase', /Add: oil sales in cash[\s\S]*800/.test(dv) && /Less: oil purchases paid in cash[\s\S]*2,000/.test(dv));
/* donut hover (point 4) */
const box = await p.$('svg.donut .slice');
ok('the fuel donut has hoverable slices', !!box);
if (box) { const bb=await box.boundingBox(); await p.mouse.move(bb.x+bb.width/2, bb.y+Math.min(6,bb.height/2)); await wait(200); }
ok('hover shows a tooltip with litres and share', /MS[\s\S]*100\.00 L[\s\S]*100\.0%/.test(await p.evaluate(()=>document.querySelector('.tip')?.textContent||'')),
  await p.evaluate(()=>document.querySelector('.tip')?.textContent||'none'));
await shot('v2-02-dashboard-hover',false);
await p.mouse.move(5,5); await wait(100);
ok('and it goes away', !(await p.$('.tip')));
await p.click('[data-tab="report"]'); await wait(1500);
await p.selectOption('#repPick','daily'); await wait(500);
const drow = await p.textContent('#repTable tbody tr');
ok('daily report: total 11,080, cash 7,050, credit 950, expenses 2,000, short/excess 0', /11,080/.test(drow) && /7,050/.test(drow) && /950/.test(drow) && /2,000/.test(drow), drow);
await p.selectOption('#repPick','purchase'); await wait(500);
ok('oil purchase report: PB-1, Sri Lubes, 2,400 / 2,000 / 400', /PB-1[\s\S]*Sri Lubes[\s\S]*2,400[\s\S]*2,000[\s\S]*400/.test(await p.textContent('#repTable')));
await p.selectOption('#repPick','credit'); await wait(800);
ok('credit report has a customer filter', await vis('#repCust'));
const pl = await view();
ok('PL Reports also lists the oil purchase: 2,400, paid 2,000, owed 400', /Oil purchases \(1 bill\)[\s\S]*2,400[\s\S]*paid[\s\S]*2,000[\s\S]*owed to suppliers[\s\S]*400/.test(pl));
ok('P&L: oil sales 1,080 and cost of oils 960', /Lubricant oil sales \(counter\)[\s\S]*1,080/.test(pl) && /Less: cost of oils sold[\s\S]*960/.test(pl));

console.log('\n5. Close day (point 1)');
await asOperator();
await p.click('[data-tab="shift"]'); await wait(700);
await p.click('[data-act="closeday"]'); await wait(300);
ok('the close popup sums the day', /11,080/.test(await p.textContent('.modal')) && /5,850/.test(await p.textContent('.modal')));
await shot('v2-03-closeday-popup',false);
await p.click('[data-act="confirmcloseday"]'); await wait(1300);
ok('the day bar says Day closed, by whom, and Contact admin', /Day closed/.test(await p.textContent('#dayBar')) && /contact admin/i.test(await p.textContent('#dayBar')));
ok('a lock banner says Contact admin', /closed[\s\S]*Contact admin to make changes/.test(await p.textContent('#dayLockBanner')));
ok('no Save shift, Add credit sale or Add expense buttons', !(await p.$('[data-act="saveshift"]')) && !(await p.$('[data-act="addcredit"]')) && !(await p.$('[data-act="addshiftexp"]')));
ok('the shift inputs are locked', await p.$eval('#f_cash', e=>e.disabled));
await shot('v2-04-closed-day');
await p.click('[data-tab="expense"]'); await wait(500);
ok('Expenses: no Add on the closed day', !(await p.$('[data-act="addexpense"]')));
await p.click('[data-tab="oil"]'); await wait(500);
ok('Oil Sales: no Add to cart on the closed day', !(await p.$('[data-act="oiladd"]')));
/* and the database refuses it even if the button were there */
const refused = await p.evaluate(async d=>{ try{ await window.BunkSoft.repo.addExpense(d,{head:'Tea',mode:'Cash',amount:10}); return 'saved'; }catch(e){ return e.message; } }, await p.evaluate(()=>window.BunkSoft.S.date));
ok('the database refuses: "… is closed. Contact admin to make changes."', /is closed\. Contact admin to make changes/.test(refused), refused);
ok('the daily table says Closed', /Closed/.test(await (async()=>{ await p.click('[data-tab="shift"]'); await wait(500); return p.textContent('#dailyTable tr.cur'); })()));
ok('the manager has no Reopen', !(await p.$('[data-act="reopenday"]')));

console.log('\n6. The Admin');
await asOwner();
await p.click('[data-tab="shift"]'); await wait(700);
ok('the admin can still edit the closed day', !!(await p.$('[data-act="saveshift"]')) && !(await p.$('#dayLockBanner')));
await p.click('[data-act="reopenday"]'); await wait(1300);
ok('the admin reopens it', /Day open/.test(await p.textContent('#dayBar')));
await asOperator(); await p.click('[data-tab="shift"]'); await wait(700);
ok('the manager can work on it again', !(await p.$('#dayLockBanner')) && !!(await p.$('[data-act="closeday"]'))
  && await (async()=>{ await p.click('[data-tab="expense"]'); await wait(500); return !!(await p.$('[data-act="addexpense"]')); })());

console.log('\n7. Cancel a purchase bill');
await p.click('[data-tab="oil"]'); await wait(600); await p.click('[data-act="oilview"][data-v="purchase"]'); await wait(400);
await p.click('[data-act="voidpur"]'); await wait(1300);
ok('only 6 of the 10 are left, so the bill cannot be cancelled', /cannot be cancelled|rest were sold/.test(await p.textContent('#toasts').catch(()=>'')) || await p.evaluate(()=>!window.__T.oil_purchases[0].voided));

console.log('\n8. v2.0.2: PL Reports dates and Switch bunk');
ok('no Switch bunk button in the side menu', !(await p.$('.sideacct [data-act="switchbunk"]')));
await p.click('[data-tab="report"]'); await wait(700);
const td = await p.evaluate(()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');});
ok('From date cannot pick a future date', (await p.getAttribute('#rg_from','max'))===td);
ok('To date cannot pick a future date', (await p.getAttribute('#rg_to','max'))===td);
const before = await p.evaluate(()=>JSON.stringify(window.BunkSoft.S.range));
await p.fill('#rg_from','2099-01-01'); await p.fill('#rg_to','2099-01-31');
await p.click('[data-act="applyrange"]'); await wait(500);
ok('a typed future From date is refused', /future date/.test(await p.textContent('#toasts').catch(()=>'')) && await p.evaluate(()=>JSON.stringify(window.BunkSoft.S.range))===before);
ok('no page errors', !errs.length, errs.slice(0,3).join(' | '));
console.log(`\n  ${pass} passed, ${fail} failed`);
await b.close(); server.close();
process.exit(fail?1:0);
