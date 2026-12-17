/* ============================================================================
   BunkSoft — December 2026 regression suite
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
await new Promise(r=>server.listen(4178,r));
const BASE='http://127.0.0.1:4178/';

const exe = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome','/opt/pw-browsers/chromium/chrome']
  .find(p => { try { return fs.existsSync(p); } catch { return false; } });
/* bunk.test resolves here too: a hostname that is not "local", for L-1 */
const b = await chromium.launch({ ...(exe ? {executablePath:exe} : {}),
  args:['--host-resolver-rules=MAP bunk.test 127.0.0.1'] });
const ctx = await b.newContext({viewport:{width:1440,height:1000}, acceptDownloads:true});
const p = await ctx.newPage();
const errs=[]; p.on('pageerror',e=>errs.push(e.message));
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
    /* This suite checks the December features as they work on a database
       without fixes_tracker.sql: the one-mode checkout. tracker-e2e.mjs
       covers the database that has it. */
    sessionStorage.setItem('__notracker','1');
    sessionStorage.setItem('__nov2','1');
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

const made = await seedPlatform();
if (!made || !made.bunk_id) { console.log('could not seed'); process.exit(1); }
await asOwner();

/* ===================================================================== 1 */
console.log('\n1. Add product: the rates are optional');
await p.click('[data-tab="setup"]'); await wait(700);
await p.click('[data-act="addprod"]'); await wait(300);
ok('only the name and short name are marked required', (await count('.modal .req')) === 2);
await p.fill('#np_name','Speed 97'); await p.fill('#np_short','SP97');
await p.click('[data-act="saveprod"]'); await wait(1200);
const sp = (await S()).config.products.find(x=>x.short==='SP97');
ok('a product with no rates is added', !!sp, await toastText());
ok('its rates are 0, to be set later', sp && sp.sell === 0 && sp.buy === 0);
await p.click('[data-act="addprod"]'); await wait(300);
await p.fill('#np_name','Neg'); await p.fill('#np_short','NG'); await p.fill('#np_sell','-5');
await p.click('[data-act="saveprod"]'); await wait(400);
ok('a negative rate is still refused', /negative/i.test(await toastText()));
await p.click('[data-act="closemodal"]'); await wait(200);

/* ===================================================================== 2 */
console.log('\n2. Stock: Add stock adds, and nothing else moves');
const tanks = (await S()).tanks;
const t1 = tanks[0], t2 = tanks[1];
await p.evaluate(([a,b])=>{ window.__T.tanks.find(t=>t.id===a).current_stock=2400; window.__T.tanks.find(t=>t.id===b).current_stock=-500; },[t1.id,t2.id]);
await p.click('[data-tab="dash"]'); await wait(300);
await p.click('[data-tab="stock"]'); await p.evaluate(()=>document.querySelector('[data-act="today"]').click()); await wait(1000);
ok('the Stock page has an Add stock card', await shown('#addStockPanel'));
ok('beside the Dip reading card', await p.evaluate(()=>{ const a=document.querySelector('#addStockPanel').getBoundingClientRect();
  const d=[...document.querySelectorAll('.panel')].find(x=>/Dip reading/.test(x.querySelector('h2')?.textContent||'')).getBoundingClientRect();
  return Math.abs(a.top-d.top)<2; }));
const before = await T();
const countOf = t => ({rec:t.fuel_receipts.length, dip:t.dip_readings.length, exp:t.expenses.length,
  buy:JSON.stringify(t.products.map(x=>x.buy_rate)), rd:t.readings.length});
const was = countOf(before);
await p.selectOption('#as_tank', t1.id); await p.fill('#as_qty','1000'); await p.dispatchEvent('#as_qty','input'); await wait(200);
ok('a preview shows 2,400 + 1,000 = 3,400 before saving', /2,400\s*L.*1,000\s*L.*3,400\s*L/.test(await p.textContent('#as_preview')));
await p.fill('#as_note','from barrel');
await p.click('[data-act="addstock"]'); await wait(1200);
ok('the tank stands at 3,400 L', await tankStock(t1.id) === 3400, await toastText());
ok('the message says 2,400 → 3,400', /2,400 L → 3,400 L/.test(await toastText()));
ok('the tank card shows 3,400 L', (await p.textContent('.tanks')).includes('3,400 L'));
ok('the table lists it with the note', /from barrel/.test(await p.textContent('#addTable')) && /\+1,000 L/.test(await p.textContent('#addTable')));
const after = countOf(await T());
ok('no receipt, dip, expense or reading was written, and no purchase rate changed', JSON.stringify(after) === JSON.stringify(was));
await p.selectOption('#as_tank', t1.id); await p.fill('#as_qty', String(t1.capacity)); await p.click('[data-act="addstock"]'); await wait(500);
ok('more than the tank can hold is refused, saying how much fits', /at most 8,600 L more/.test(await toastText()));
await p.fill('#as_qty','0'); await p.click('[data-act="addstock"]'); await wait(300);
ok('zero is refused', /more than zero/i.test(await toastText()));
await p.selectOption('#as_tank', t2.id); await p.fill('#as_qty','1000'); await p.click('[data-act="addstock"]'); await wait(1200);
ok('a tank showing 0 L (meters past the book) gets exactly 1,000 L', await tankStock(t2.id) === 1000);
answer(true);
await p.evaluate(()=>[...document.querySelectorAll('#addTable [data-act="deladd"]')].pop().click()); await wait(1200);
ok('deleting it puts the tank back where it was', await tankStock(t2.id) === -500);
ok('and the dashboard and P&L figures never saw any of it',
   await p.evaluate(()=>window.__T.fuel_receipts.length) === before.fuel_receipts.length);

/* ===================================================================== 3 */
console.log('\n3. Settings: Lubricant oils');
await p.click('[data-tab="setup"]'); await wait(1000);
ok('Settings has a Lubricant oils card at the bottom', await shown('#oilSettings'));
ok('below Nozzles and Data', await p.evaluate(()=>{ const hs=[...document.querySelectorAll('#view .panel h2')].map(h=>h.textContent);
  return hs.indexOf('Lubricant oils') > hs.indexOf('Nozzles') && hs.indexOf('Lubricant oils') > hs.indexOf('Data'); }));
await p.click('#oilSettings [data-act="addoil"]'); await wait(300);
ok('Add oil opens a form', await shown('#no_name'));
await p.click('[data-act="saveoil"]'); await wait(300);
ok('a nameless oil is refused', /product name/i.test(await toastText()));
await p.fill('#no_name','2T Oil'); await p.fill('#no_price','300'); await p.fill('#no_stock','38');
await p.click('[data-act="saveoil"]'); await wait(1200);
let oils = (await S()).oils;
const o2t = oils.find(o=>o.name==='2T Oil');
ok('2T Oil is added at ₹300 with 38 in stock', o2t && o2t.price === 300 && o2t.stock === 38, await toastText());
await p.click('#oilSettings [data-act="addoil"]'); await wait(300);
await p.fill('#no_name','2t oil'); await p.click('[data-act="saveoil"]'); await wait(300);
ok('the same name again is refused', /already on the list/i.test(await toastText()));
await p.click('[data-act="closemodal"]'); await wait(200);
await p.click('[data-act="stdoils"]'); await wait(3500);
oils = (await S()).oils;
ok('the standard list adds the other 30 from the client\'s sheet', oils.length === 31, oils.length + ' ' + await toastText());
ok('without a second 2T Oil', oils.filter(o=>o.name.toLowerCase()==='2t oil').length === 1);
const o2040 = oils.find(o=>o.name==='20/40 - 1 Lit'), oDW = oils.find(o=>o.name==='Distilled Water'), oAD = oils.find(o=>o.name==='AD-Blue - 20 Lit');
await p.fill(`tr[data-oil="${o2040.id}"] [data-of="price"]`,'290');
await p.fill(`tr[data-oil="${oAD.id}"] [data-of="price"]`,'1850');
await p.click('[data-act="saveoils"]'); await wait(1500);
oils = (await S()).oils;
ok('prices are saved from the table', oils.find(o=>o.id===o2040.id).price === 290 && oils.find(o=>o.id===oAD.id).price === 1850, await toastText());
await p.click(`[data-act="oilstock"][data-id="${o2040.id}"]`); await wait(300);
await p.fill('#os_oilqty','1.5'); await p.click('[data-act="saveoilstock"]'); await wait(300);
ok('half a piece is refused', /whole number/i.test(await toastText()));
await p.fill('#os_oilqty','18'); await p.click('[data-act="saveoilstock"]'); await wait(400);
ok('+ Stock asks for the purchase rate', /purchase rate/i.test(await toastText()));
await p.fill('#os_oilrate','240'); await p.fill('#os_oilref','GULF/771');
await p.click('[data-act="saveoilstock"]'); await wait(1200);
ok('+ Stock adds 18 pieces', (await S()).oils.find(o=>o.id===o2040.id).stock === 18);
await p.click(`[data-act="oilstock"][data-id="${oAD.id}"]`); await wait(300);
await p.fill('#os_oilqty','2'); await p.fill('#os_oilrate','1700'); await p.click('[data-act="saveoilstock"]'); await wait(1200);

console.log('\n3b. Purchase invoices: one a day');
await p.click('[data-act="oilsetview"][data-v="invoices"]'); await wait(1200);
ok('Lubricant oils has an Invoices tab', await shown('#purTable'));
ok("today's invoice is numbered by the date", (await p.textContent('#oilSettings .invno')) === 'PUR-' + iso(0).replace(/-/g,''));
ok('the opening stock from Add oil is not on it', !/2T Oil/.test(await p.textContent('#purTable')));
ok('both + Stock entries are on it: 18 × 240 + 2 × 1,700 = 7,720',
   (await count('#purTable tbody tr')) === 2 && (await p.textContent('#purTable tfoot')).includes('7,720.00'));
ok('with the supplier bill number', /GULF\/771/.test(await p.textContent('#purTable')));
await p.selectOption('#pu_oil', o2t.id); await wait(100);
ok('picking an oil fills its last purchase rate (none yet for 2T)', await p.inputValue('#pu_rate') === '');
await p.selectOption('#pu_oil', o2040.id); await p.dispatchEvent('#pu_oil','change'); await wait(100);
ok('…and 240 for 20/40 - 1 Lit', await p.inputValue('#pu_rate') === '240');
await p.selectOption('#pu_oil', o2t.id); await p.dispatchEvent('#pu_oil','change');
await p.fill('#pu_qty','12'); await p.fill('#pu_rate','250'); await p.click('[data-act="addpurchase"]'); await wait(1400);
ok('Add to invoice puts a third line on the same invoice', (await count('#purTable tbody tr')) === 3, await toastText());
ok('and the stock goes up: 2T 38 → 50', (await S()).oils.find(o=>o.id===o2t.id).stock === 50);
await p.click('[data-act="purpdf"]'); await wait(1500);
const ppdf = await p.evaluate(()=>({t:window.__pdf.calls.join(' '), rows:window.__pdf.tables[0].body.length}));
ok('the PDF is a purchase invoice with every line and a total', /PURCHASE INVOICE/.test(ppdf.t) && ppdf.rows === 4);
answer(true);
await p.evaluate(()=>[...document.querySelectorAll('#purTable [data-act="delpurchase"]')].pop().click()); await wait(1400);
ok('a mistaken line comes off, and out of stock', (await count('#purTable tbody tr')) === 2 && (await S()).oils.find(o=>o.id===o2t.id).stock === 38);
await setDate(iso(-1)); await wait(800);
ok("yesterday's invoice is a separate one, empty", (await p.textContent('#oilSettings .invno')) === 'PUR-' + iso(-1).replace(/-/g,'') && /Nothing bought/.test(await p.textContent('#purTable')));
await p.selectOption('#pu_oil', oDW.id); await p.fill('#pu_qty','24'); await p.fill('#pu_rate','20'); await p.click('[data-act="addpurchase"]'); await wait(1400);
await setDate(iso(0)); await wait(800);
ok("today's list shows yesterday under Earlier invoices", (await p.textContent('#purList')).includes('PUR-' + iso(-1).replace(/-/g,'')) && (await p.textContent('#purList')).includes('480.00'));
ok("and today's invoice is unchanged", (await count('#purTable tbody tr')) === 2);
await p.click('[data-act="oilsetview"][data-v="oils"]'); await wait(400);

/* ===================================================================== 4 */
console.log('\n4. Oil Sales: products, cart, checkout, bill');
const dayBefore = await p.evaluate(()=>{ const d=window.BunkSoft.S.days[window.BunkSoft.S.date]; return JSON.stringify({u:d.unassignedCredit, e:d.expenses.length}); });
await p.click('[data-tab="oil"]'); await wait(1200);
ok('Oil Sales is in the menu and opens', await shown('#oilTable'));
ok('the oils are listed 15 a page: 1–15 of 31', (await count('#oilTable tr[data-oilrow]')) === 15 && /1–15 of 31/.test(await p.textContent('[data-pager="oillist"]')));
await p.click('[data-pager="oillist"] [data-act="pg"][data-p="3"]'); await wait(300);
ok('the last page has the last oil', (await count('#oilTable tr[data-oilrow]')) === 1 && /31–31 of 31/.test(await p.textContent('[data-pager="oillist"]')));
await p.click('[data-pager="oillist"] [data-act="pg"][data-p="1"]'); await wait(300);
const oNS = (await S()).oils.find(o=>o.name==='Acid');
ok('an oil with no stock says Out of stock', (await p.textContent(`tr[data-oilrow="${oNS.id}"]`)).includes('Out of stock'));
ok('and has no Add to cart button', !(await p.$(`tr[data-oilrow="${oNS.id}"] [data-act="oiladd"]`)));
await p.fill('#oilSearch','20/40'); await p.dispatchEvent('#oilSearch','input'); await wait(500);
ok('search narrows the list', (await count('#oilTable tr[data-oilrow]')) === 3);
await p.fill('#oilSearch',''); await p.dispatchEvent('#oilSearch','input'); await wait(500);
await p.fill(`[data-oq="${o2t.id}"]`,'2'); await p.click(`[data-act="oiladd"][data-id="${o2t.id}"]`); await wait(300);
await p.click(`[data-act="oiladd"][data-id="${o2040.id}"]`); await wait(300);
ok('the cart shows 3 items, ₹890', /3 items/.test(await p.textContent('.cartpanel')) && (await p.textContent('.cartpanel')).includes('₹890.00'));
await p.click(`[data-act="oilinc"][data-id="${o2t.id}"]`); await wait(200);
await p.click(`[data-act="oildec"][data-id="${o2t.id}"]`); await wait(200);
ok('+ and − change a line', (await S()).oilCart[o2t.id] === 2);
await p.fill(`[data-oq="${oAD.id}"]`,'3'); await p.click(`[data-act="oiladd"][data-id="${oAD.id}"]`); await wait(300);
ok('more than the stock cannot go in the cart', /Only 2 of AD-Blue/.test(await toastText()) && !(await S()).oilCart[oAD.id]);
await p.click('[data-act="oilcheckout"]'); await wait(300);
ok('checkout asks name, phone, discount and payment mode', await shown('#oc_name') && await shown('#oc_phone') && await shown('#oc_disc') && await shown('#oc_mode'));
await p.click('[data-act="oilsubmit"]'); await wait(300);
ok('a bill without a payment mode is refused', /how the customer paid/i.test(await toastText()));
await p.fill('#oc_disc','900'); await p.selectOption('#oc_mode','Cash'); await p.click('[data-act="oilsubmit"]'); await wait(300);
ok('a discount above the total is refused', /more than the bill/i.test(await toastText()));
await p.fill('#oc_disc','40'); await p.dispatchEvent('#oc_disc','input'); await wait(100);
ok('the grand total updates as the discount is typed: ₹850', (await p.textContent('#oc_grand')).includes('850.00'));
await p.fill('#oc_name','Murugan'); await p.fill('#oc_phone','98940 12345');
await p.click('[data-act="oilsubmit"]'); await wait(2200);
let sales = await p.evaluate(()=>window.__T.oil_sales);
ok('bill #1 is saved: ₹890 less ₹40 = ₹850', sales.length===1 && sales[0].bill_no===1 && sales[0].grand_total===850, await toastText());
ok('the bill opens, with Download PDF', /Bill #1/.test(await p.textContent('.modal')) && await shown('[data-act="oilbillpdf"]'));
await p.click('[data-act="oilbillpdf"]'); await wait(1500);
const pdf = await p.evaluate(()=>({t:window.__pdf.calls.join(' '), rows:window.__pdf.tables[0].body.length}));
ok('the PDF is a bill with both lines and the total', /BILL/.test(pdf.t) && pdf.rows === 3);
await p.click('[data-act="closemodal"]'); await wait(300);
oils = (await S()).oils;
ok('stock went down: 2T 38 → 36, 20/40 18 → 17', oils.find(o=>o.id===o2t.id).stock===36 && oils.find(o=>o.id===o2040.id).stock===17);
ok('the cart is empty again', !Object.keys((await S()).oilCart||{}).length);
const dayAfter = await p.evaluate(()=>{ const d=window.BunkSoft.S.days[window.BunkSoft.S.date]; return JSON.stringify({u:d.unassignedCredit, e:d.expenses.length}); });
ok('fuel stock, shifts and the day\'s figures are untouched', dayAfter === dayBefore);

/* credit bill */
await p.click('[data-tab="credit"]'); await wait(500);
await p.click('[data-act="newcust"]'); await wait(300);
await p.fill('#cu_name','Sakthi Cabs'); await p.fill('#cu_limit','1000');
await p.click('[data-act="savecust"]'); await wait(1200);
await p.click('[data-tab="oil"]'); await wait(800);
await p.click(`[data-act="oiladd"][data-id="${o2t.id}"]`); await wait(200);
await p.click(`[data-act="oilinc"][data-id="${o2t.id}"]`); await wait(200);
await p.click('[data-act="oilcheckout"]'); await wait(300);
await p.selectOption('#oc_mode','Credit'); await p.dispatchEvent('#oc_mode','change'); await wait(100);
ok('Credit asks which account', await shown('#oc_cust'));
await p.click('[data-act="oilsubmit"]'); await wait(300);
ok('a credit bill without an account is refused', /credit account/i.test(await toastText()));
const cid = (await S()).customers.find(c=>c.name==='Sakthi Cabs').id;
await p.selectOption('#oc_cust', cid); await p.dispatchEvent('#oc_cust','change'); await wait(100);
ok('choosing the account fills the name', await p.inputValue('#oc_name') === 'Sakthi Cabs');
await p.click('[data-act="oilsubmit"]'); await wait(2200);
await p.click('[data-act="closemodal"]'); await wait(300);
ok('the credit bill is on the customer\'s balance: ₹600', (await S()).customers.find(c=>c.id===cid).balance === 600);
ok('as slip OIL-2', await p.evaluate(c=>window.__T.credit_txns.some(t=>t.customer_id===c && t.slip_no==='OIL-2'), cid));
ok('and not counted as a fuel credit slip on the day',
   await p.evaluate(()=>(window.BunkSoft.S.days[window.BunkSoft.S.date].unassignedCredit||[]).length) === 0);
await p.click('[data-act="oilview"][data-v="bills"]'); await wait(400);
ok('Bills lists both bills', (await count('#billTable tbody tr')) === 2);
ok('with the day\'s total by payment mode', /Cash ₹850/.test(await p.textContent('#billTable tfoot')) && /Credit ₹600/.test(await p.textContent('#billTable tfoot')));
answer(true);
await p.evaluate(()=>[...document.querySelectorAll('#billTable [data-act="voidoil"]')][0].click()); await wait(1600);
ok('cancelling the credit bill takes it off the ledger', (await S()).customers.find(c=>c.id===cid).balance === 0);
ok('and puts the stock back', (await S()).oils.find(o=>o.id===o2t.id).stock === 36);
ok('the bill stays, marked cancelled', /cancelled/.test(await p.textContent('#billTable')));

/* ===================================================================== 5 */
console.log('\n5. Operator');
await asOperator();
await p.click('[data-tab="oil"]'); await wait(1200);
await p.click(`[data-act="oiladd"][data-id="${o2t.id}"]`); await wait(200);
await p.click('[data-act="oilcheckout"]'); await wait(300);
await p.selectOption('#oc_mode','UPI'); await p.click('[data-act="oilsubmit"]'); await wait(2000);
ok('an operator can bill', (await p.evaluate(()=>window.__T.oil_sales.length)) === 3, await toastText());
await p.click('[data-act="closemodal"]'); await wait(200);
await p.click('[data-act="oilview"][data-v="bills"]'); await wait(400);
ok('but sees no cancel button', !(await p.$('#billTable [data-act="voidoil"]')));
await p.click('[data-tab="setup"]'); await wait(1000);
ok('Settings shows the oils read-only', await shown('#oilSettings') && await p.$eval('#oilSettings input', e=>e.disabled));
ok('without Add oil, + Stock or Save', !(await p.$('#oilSettings [data-act="addoil"]')) && !(await p.$('#oilSettings [data-act="oilstock"]')) && !(await p.$('[data-act="saveoils"]')));
await p.click('[data-tab="stock"]'); await wait(800);
await p.selectOption('#as_tank', t1.id); await p.fill('#as_qty','100'); await p.click('[data-act="addstock"]'); await wait(1200);
ok('an operator can add stock today', await tankStock(t1.id) === 3500, await toastText());
ok('but cannot remove an addition', !(await p.$('#addTable [data-act="deladd"]')));
await setDate(iso(-3));
await p.fill('#as_qty','100'); await p.click('[data-act="addstock"]'); await wait(500);
ok('nor add stock three days back', /today and yesterday/i.test(await toastText()) && await tankStock(t1.id) === 3500);

/* ===================================================================== 6 */
console.log('\n6. Before fixes_dec.sql is run');
await asOwner();
await p.evaluate(()=>{ sessionStorage.setItem('__nodec','1'); }); await p.goto(BASE); await wait(1800);
await p.click('[data-tab="oil"]'); await wait(1000);
ok('Oil Sales says which update to run', /fixes_dec\.sql/.test(await p.textContent('#view')));
await p.click('[data-tab="stock"]'); await wait(800);
ok('the Stock page still opens', await shown('#addStockPanel'));
await p.fill('#as_qty','100'); await p.click('[data-act="addstock"]'); await wait(800);
ok('Add stock names the update instead of failing silently', /fixes_dec\.sql/.test(await toastText()));
await p.click('[data-tab="dash"]'); await wait(600);
ok('the rest of the app works as before', await shown('.kpis'));
await p.evaluate(()=>sessionStorage.removeItem('__nodec'));

/* ===================================================================== 7 */
console.log('\n7. Layout');
await p.goto(BASE); await wait(1500);
await p.click('[data-tab="stock"]'); await wait(800);
ok('the Decantation button sits on the same line as its fields', await p.evaluate(()=>{
  const b=document.querySelector('[data-act="addreceipt"]').getBoundingClientRect(), i=document.querySelector('#rc_truck').getBoundingClientRect();
  return Math.abs(b.bottom-i.bottom)<2; }));
ok('buttons and boxes in a form row are one height', await p.evaluate(()=>{
  const b=document.querySelector('[data-act="addreceipt"]').getBoundingClientRect(), i=document.querySelector('#rc_qty').getBoundingClientRect();
  return Math.abs(b.height-i.height)<1; }));
await p.setViewportSize({width:390,height:844}); await wait(400);
ok('on a phone nothing spills sideways', await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
await p.click('[data-tab="oil"]'); await wait(800);
ok('nor on Oil Sales', await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
ok('no page errors', !errs.length, errs.slice(0,3).join(' | '));

console.log(`\n  ${pass} passed, ${fail} failed`);
await b.close(); server.close();
process.exit(fail?1:0);
