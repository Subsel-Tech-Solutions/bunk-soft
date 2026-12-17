/* ============================================================================
   BunkSoft — Sales Entry keeps unsaved typing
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
await new Promise(r=>server.listen(4179,r));
const BASE='http://127.0.0.1:4179/';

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
await asOwner();
/* stock in the tanks and one credit customer */
const tanks = (await S()).tanks;
await p.evaluate(ids=>ids.forEach(id=>{ window.__T.tanks.find(t=>t.id===id).current_stock=5000; }), tanks.map(t=>t.id));
await p.click('[data-tab="credit"]'); await wait(500);
await p.click('[data-act="newcust"]'); await wait(300);
await p.fill('#cu_name','Annai Transports'); await p.click('[data-act="savecust"]'); await wait(1200);
await p.click('[data-tab="shift"]'); await wait(900);

console.log('\nSales Entry: typing survives Add slip');
const rows = await p.$$eval('#nozTable tbody tr[data-noz]', trs=>trs.map(t=>t.dataset.noz));
const closeOf = id => `#nozTable tr[data-noz="${id}"] input[data-fld="close"]`;
await p.fill(closeOf(rows[0]), '1250');
await p.fill(closeOf(rows[1]), '830.5');
await p.fill('#f_cash', '5000'); await p.fill('#f_upi', '1200');
const op = await p.$('#f_op, input[placeholder="Name on the shift sheet"]');
if (op) await op.fill('Murugan');
await p.selectOption('#cr_cust', { label: 'Annai Transports' }).catch(()=>{});
await p.fill('#cr_qty', '5'); await p.fill('#cr_amt', '1250');
await p.click('[data-act="addcredit"]'); await wait(1600);
ok('the slip was added', (await p.evaluate(()=>window.__T.credit_txns.length)) === 1, await toastText());
ok('closing readings typed before it are still there', await p.inputValue(closeOf(rows[0])) === '1250' && await p.inputValue(closeOf(rows[1])) === '830.5');
ok('cash and UPI are still there', await p.inputValue('#f_cash') === '5000' && await p.inputValue('#f_upi') === '1200');
if (op) ok('the operator name is still there', await p.inputValue('#f_op, input[placeholder="Name on the shift sheet"]') === 'Murugan');
ok('the litres column is worked out from them', (await p.textContent(`#nozTable tr[data-noz="${rows[0]}"] [data-out="qty"]`)).trim() !== '0.00');
ok('the slip form is empty again', await p.inputValue('#cr_qty') === '' || await p.inputValue('#cr_qty') === '0');

answer(true);
await p.evaluate(()=>document.querySelector('[data-act="delcredit"]').click()); await wait(1500);
ok('removing the slip keeps them too', await p.inputValue(closeOf(rows[0])) === '1250' && await p.inputValue('#f_cash') === '5000');

await p.click('[data-act="saveshift"]:not([data-close="1"])'); await wait(1800);
const saved = await p.evaluate(()=>window.__T.readings.length);
ok('Save writes them', saved > 0, await toastText());
await p.evaluate(()=>{ const sh=window.BunkSoft.S.config.shifts; document.querySelector(`[data-act="setshift"][data-shift="${sh[1]}"]`).click(); }); await wait(900);
ok('another shift opens without the first one\'s typing', await p.inputValue('#f_cash') === '' || await p.inputValue('#f_cash') === '0');
ok('no page errors', !errs.length, errs.slice(0,3).join(' | '));
console.log(`\n  ${pass} passed, ${fail} failed`);
await b.close(); server.close();
process.exit(fail?1:0);
