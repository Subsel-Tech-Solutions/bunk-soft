/* ============================================================================
   BunkSoft — November 2026 regression suite
   Subsel Tech Solutions Pvt Ltd

   One section per fix and per new feature in v1.5.0, each run against the
   real app and the in-memory Supabase in test/fake-supabase.js, which mirrors
   supabase/fixes_nov.sql (proved against real PostgreSQL by
   supabase/test_fixes_nov.sql).

     node test/nov-e2e.mjs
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
await new Promise(r=>server.listen(4177,r));
const BASE='http://127.0.0.1:4177/';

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
      dip_readings:[],expenses:[],cash_deposits:[],bunk_audit:[]}));
    /* This suite checks the Manager as it was before fixes_v2.sql (Settings
       read-only for them). role-e2e.mjs and v2-e2e.mjs cover v2. */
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

const made = await seedPlatform();
if (!made || !made.bunk_id) { console.log('could not seed'); process.exit(1); }
await asOwner();

/* ====================================================================== F1 */
console.log('\nF1. Settings: Add product works, and works again');
await p.click('[data-tab="setup"]'); await wait(700);
const before = (await S()).config.products.filter(x=>!x.archived).length;
await p.click('[data-act="addprod"]'); await wait(400);
ok('Add product opens a form', await shown('#np_name'));
ok('name and short name are required; the rates are not (Dec 2026)', (await count('.modal .req')) === 2);
await p.click('[data-act="saveprod"]'); await wait(400);
ok('an empty form is refused, naming the product name', /product name/i.test(await toastText()));
await p.fill('#np_name','Speed 97'); await p.fill('#np_short','SP97');
await p.fill('#np_sell','111.50'); await p.fill('#np_buy','107.20');
await p.click('[data-act="saveprod"]'); await wait(1200);
ok('the first product is added', (await S()).config.products.filter(x=>!x.archived).length === before + 1,
   await toastText());
await p.click('[data-act="addprod"]'); await wait(400);
await p.fill('#np_name','Speed 97 Plus'); await p.fill('#np_short','sp97');
await p.click('[data-act="saveprod"]'); await wait(400);
ok('a second product with the same short name is refused by name', /already uses the short name SP97/i.test(await toastText()));
await p.fill('#np_short','SP97P'); await p.fill('#np_sell','118'); await p.fill('#np_buy','113');
await p.click('[data-act="saveprod"]'); await wait(1200);
ok('a second product is added too — the click that used to fail',
   (await S()).config.products.filter(x=>!x.archived).length === before + 2, await toastText());
await p.click('[data-act="addprod"]'); await wait(400);
await p.fill('#np_name','Third'); await p.fill('#np_short','T3'); await p.fill('#np_sell','90'); await p.fill('#np_buy','88');
await p.click('[data-act="saveprod"]'); await wait(1200);
ok('and a third', (await S()).config.products.filter(x=>!x.archived).length === before + 3);
const codes = (await S()).config.products.map(x=>x.code);
ok('every product has its own code '+JSON.stringify(codes), new Set(codes).size === codes.length);
const sp = (await S()).config.products.find(x=>x.short==='SP97');
ok('it is on today\'s rate board at the rate entered',
   (await p.textContent('#rateBoard')).includes('111.50'));
ok('its standing rates are what was typed', sp && sp.sell === 111.5 && sp.buy === 107.2);
/* retire one, then add again with the same short name: archived codes still count */
await p.evaluate(id=>{ const btn=[...document.querySelectorAll('[data-act="delprod"]')].find(x=>x.dataset.id===id); btn&&btn.click(); }, sp.id);
await wait(1200);
await p.click('[data-act="addprod"]'); await wait(400);
await p.fill('#np_name','Speed 97 again'); await p.fill('#np_short','SP97'); await p.fill('#np_sell','112'); await p.fill('#np_buy','108');
await p.click('[data-act="saveprod"]'); await wait(1200);
ok('re-adding a short name whose product was removed still works (archived codes counted)',
   (await S()).config.products.some(x=>!x.archived&&x.name==='Speed 97 again'), await toastText());

/* ====================================================================== M-6 */
console.log('\nM-6. Opening stock for a new bunk');
await p.click('[data-tab="setup"]'); await wait(700);
ok('Settings has an opening stock form', await shown('#os_qty'));
const t0 = (await S()).tanks[0];
await p.selectOption('#os_tank', t0.id); await p.fill('#os_qty','6500');
await p.click('[data-act="openstock"]'); await wait(1000);
ok('it sets the tank\'s book stock', (await S()).tanks.find(t=>t.id===t0.id).stock === 6500, await toastText());
await p.fill('#os_qty', String(t0.capacity + 1));
await p.click('[data-act="openstock"]'); await wait(500);
ok('more than the tank holds is refused', /holds only/i.test(await toastText()));
await fillTanks();
await setRates(100, 95);

/* ====================================================================== F2 */
console.log('\nF2. Customer ledger: Download PDF beside Close');
await p.click('[data-tab="credit"]'); await wait(700);
await p.click('[data-act="newcust"]'); await wait(400);
await p.fill('#cu_name','Annai Transports'); await p.fill('#cu_limit','150000'); await p.fill('#cu_open','2000');
await p.click('[data-act="savecust"]'); await wait(1000);
const cid = (await S()).customers.find(c=>c.name==='Annai Transports').id;
await p.click('[data-tab="shift"]'); await wait(800);
for (const [amt,slip] of [[16963,'S1212'],[16963,'S1208'],[4000,'S1300']]) {
  await p.selectOption('#cr_cust', cid); await p.fill('#cr_amt', String(amt)); await p.fill('#cr_slip', slip);
  await p.click('[data-act="addcredit"]'); await wait(900);
}
await p.click('[data-tab="credit"]'); await wait(700);
await p.evaluate(id=>[...document.querySelectorAll('[data-act="pay"]')].find(x=>x.dataset.id===id).click(), cid); await wait(400);
await p.fill('#pm_amt','30000'); await p.click('[data-act="savepay"]'); await wait(1400);
await p.evaluate(()=>{ document.querySelector('#layer').innerHTML=''; }); await p.click('[data-act="closemodal"]').catch(()=>{});
await p.click('[data-tab="credit"]'); await wait(700);
await p.evaluate(id=>[...document.querySelectorAll('[data-act="ledger"]')].find(x=>x.dataset.id===id).click(), cid);
await wait(900);
const footer = await p.$$eval('.modal > .pb:last-child [data-act]', els=>els.map(e=>e.dataset.act));
ok('the ledger opens with all its rows (loaded on demand): 4 entries and the opening balance', (await count('.modal tbody tr')) === 5, await count('.modal tbody tr'));
ok('the opening balance of Rs 2,000 is in it, at the bottom', /Opening balance/.test(await p.$eval('.modal tbody tr:last-child', e=>e.textContent)));
const iClose = footer.indexOf('closemodal'), iPdf = footer.indexOf('ledgerpdf');
ok('there is a Download PDF button', iPdf >= 0);
ok('it sits right beside Close', iPdf === iClose + 1, JSON.stringify(footer));
const [dl] = await Promise.all([ p.waitForEvent('download',{timeout:8000}).catch(()=>null),
                                 p.click('[data-act="ledgerpdf"]') ]);
ok('clicking it downloads a PDF', !!dl && /^ledger-annai-transports-\d{4}-\d{2}-\d{2}\.pdf$/.test(dl.suggestedFilename()),
   dl ? dl.suggestedFilename() : 'no download');
const pdf = await p.evaluate(()=>{ const d=window.__pdf; return d ? { text:d.calls, tables:d.tables.map(t=>({head:t.head, body:t.body.map(r=>r.map(c=>typeof c==='object'?c.content:c))})) } : null; });
ok('it is an account statement', pdf && pdf.text.some(t=>/ACCOUNT STATEMENT/.test(t)));
const tbl = pdf && pdf.tables[0];
ok('the table has the same columns as the screen', tbl && JSON.stringify(tbl.head[0]) === JSON.stringify(['Date','Detail','Debit','Credit','Balance']));
ok('every entry is in it — 5 entries, plus a total row', tbl && tbl.body.length === 6, tbl && tbl.body.length);
const last = tbl && tbl.body.at(-1);
ok('the total row adds the debits (Rs. 39,926.00)', last && last[0]==='Total' && last[2]==='Rs. 39,926.00', JSON.stringify(last));
ok('and the credits (Rs. 30,000.00)', last && last[3]==='Rs. 30,000.00');
ok('and ends on the outstanding balance (Rs. 9,926.00)', last && last[4]==='Rs. 9,926.00');
ok('the newest entry is first, as on screen', tbl && /Bank|Cash/.test(tbl.body[0][1]));
ok('the opening balance is the last entry, so the rows add up to the balance', tbl && tbl.body.at(-2)[1] === 'Opening balance');
await p.click('[data-act="closemodal"]').catch(()=>{}); await wait(300);

/* ====================================================================== D-3 */
console.log('\nD-3. A save no longer reloads every ledger');
ok('the customer list carries balances only, no ledger rows',
   await p.evaluate(()=>window.BunkSoft.S.customers.every(c=>c.txns===undefined)));

/* ====================================================================== H-4 */
console.log('\nH-4. Exports cannot carry a live formula');
await p.click('[data-act="newcust"]'); await wait(400);
await p.fill('#cu_name','=HYPERLINK("http://evil.example/x","Click")'); await p.fill('#cu_limit','1000');
await p.click('[data-act="savecust"]'); await wait(1000);
const [csvDl] = await Promise.all([ p.waitForEvent('download',{timeout:8000}).catch(()=>null),
  p.click('[data-act="export-credit"]') ]);
const csvText = csvDl ? fs.readFileSync(await csvDl.path(),'utf8') : '';
const evil = csvText.split(/\r?\n/).find(l=>/HYPERLINK/.test(l)) || '';
ok('the formula is written as text, behind an apostrophe', /^"'=HYPERLINK/.test(evil), evil.slice(0,60));
ok('the ledger section is still in the export', /Annai Transports,\d{4}-\d{2}-\d{2},payment/.test(csvText));

/* ====================================================================== M-3 */
console.log('\nM-3. A slip\'s amount is checked against litres × rate');
await p.click('[data-tab="shift"]'); await wait(800);
answer(false);
await p.selectOption('#cr_cust', cid); await p.fill('#cr_qty','50'); await p.fill('#cr_amt','100');
const slipsBefore = (await S()).days[iso(0)].shifts.Morning?.credit?.length || 0;
await p.click('[data-act="addcredit"]'); await wait(900);
ok('50 L for Rs 100 is questioned, with the right figure', /50\.00 L .* is ₹5,000/.test(lastDialog), lastDialog.slice(0,80));
ok('and declining it saves nothing', ((await S()).days[iso(0)].shifts.Morning?.credit?.length || 0) === slipsBefore);

/* ====================================================================== H-3 */
console.log('\nH-3. Negative collections are refused');
await p.fill('#f_cash','-25000');
await p.click('[data-act="saveshift"]'); await wait(800);
ok('negative cash is refused', /Cash cannot be negative/.test(await toastText()));
ok('and the cash box is marked', await p.$eval('#f_cash', e=>e.classList.contains('inval')));
await p.fill('#f_cash','');

/* ====================================================================== D-2 */
console.log('\nD-2. A blank closing box is not a reading of zero');
/* give the first nozzle an opening above zero: close yesterday's Morning */
await setDate(iso(-1));
await p.click('[data-tab="shift"]'); await wait(800);
const nrows = (await p.$$('#nozTable tbody tr[data-noz]')).length;
for (let i=0;i<nrows;i++) await fillRow(i,'close',1000*(i+1));
answer(true);
await p.click('[data-act="saveshift"][data-close="1"]'); await wait(1500);
await p.click('[data-act="closemodal"]').catch(()=>{}); await p.evaluate(()=>{ document.querySelector('#layer').innerHTML=''; });
await setDate(iso(0));
await p.click('[data-tab="shift"]'); await wait(900);
lastDialog='';
await fillRow(0,'close',1050);                        /* one nozzle read, the rest blank */
await p.click('[data-act="saveshift"]'); await wait(1300);
ok('saving a draft with blank closings asks nothing about a rollover', !/roll over/i.test(lastDialog), lastDialog.slice(0,80));
const sh0 = (await S()).days[iso(0)].shifts.Morning;
const nz = await p.evaluate(()=>[...document.querySelectorAll('#nozTable tbody tr[data-noz]')].map(r=>r.dataset.noz));
ok('a blank nozzle is saved as no sale, not as a rollover',
   sh0.readings[nz[1]] && sh0.readings[nz[1]].close === sh0.readings[nz[1]].open && !sh0.readings[nz[1]].rollover);
for (let i=1;i<nrows;i++) await fillRow(i,'close','');
answer(false);
await p.click('[data-act="saveshift"][data-close="1"]'); await wait(900);
ok('closing with blanks names the nozzles not read', /No closing reading for /.test(lastDialog) && /no sale/.test(lastDialog), lastDialog.slice(0,90));
ok('and Cancel leaves the shift open', !(await S()).days[iso(0)].shifts.Morning.closed);

/* ====================================================================== D-1 */
console.log('\nD-1. A dropped connection loses nothing');
await fillRow(0,'close',1080);
await p.fill('#f_operator','Ravi'); await p.fill('#f_cash','30000');
await p.evaluate(()=>{ globalThis.__dropNextSave = true; });
answer(true);
await p.click('[data-act="saveshift"][data-close="1"]'); await wait(1500);
const t1 = await toastText();
ok('the operator is told nothing was saved and their entries are still here', /Nothing was saved; your entries are still here/.test(t1), t1);
ok('the typed closing is still in its box', (await p.$eval('#nozTable tbody tr[data-noz] input[data-fld="close"]', e=>e.value)) === '1080');
ok('the typed cash is still in its box', (await p.inputValue('#f_cash')) === '30000');
ok('the status is back to Draft, so they can try again', (await p.inputValue('#f_closed')) === '0');
const dbAfterDrop = await p.evaluate(()=>{ const s=window.__T.shifts.find(x=>x.name==='Morning'&&x.day===window.BunkSoft.S.date); return s?{closed:s.closed,cash:s.cash}:null; });
ok('and the database kept nothing of the failed save', dbAfterDrop && !dbAfterDrop.closed && dbAfterDrop.cash === 0, JSON.stringify(dbAfterDrop));
answer(true);
await p.click('[data-act="saveshift"][data-close="1"]'); await wait(1600);
const dbRetry = await p.evaluate(()=>{ const s=window.__T.shifts.find(x=>x.name==='Morning'&&x.day===window.BunkSoft.S.date);
  const r=window.__T.readings.filter(x=>x.shift_id===s.id); return {closed:s.closed,cash:s.cash,max:Math.max(...r.map(x=>x.closing_reading))}; });
ok('pressing Save again saves all of it at once: closed, Rs 30,000, readings in', dbRetry.closed && dbRetry.cash===30000 && dbRetry.max===1080, JSON.stringify(dbRetry));
await p.click('[data-act="closemodal"]').catch(()=>{}); await p.evaluate(()=>{ document.querySelector('#layer').innerHTML=''; });

/* ====================================================================== M-4 */
console.log('\nM-4. Reopening a shift keeps the rates it was closed at');
const frozen = (await S()).days[iso(0)].shifts.Morning.ratesAtClose;
await setRates(200, 190);
await p.click('[data-tab="shift"]'); await wait(800);
await p.selectOption('#f_closed','0'); await p.click('[data-act="saveshift"]'); await wait(1200);
answer(true);
await p.click('[data-act="saveshift"][data-close="1"]'); await wait(1400);
await p.click('[data-act="closemodal"]').catch(()=>{}); await p.evaluate(()=>{ document.querySelector('#layer').innerHTML=''; });
const refrozen = (await S()).days[iso(0)].shifts.Morning.ratesAtClose;
ok('after a reopen and re-close it is still valued at 100, not the new 200',
   JSON.stringify(frozen) === JSON.stringify(refrozen) && Object.values(refrozen)[0].sell === 100, JSON.stringify(refrozen).slice(0,80));
await setRates(100, 95);

/* ====================================================================== H-2 */
console.log('\nH-2. Today opens with the cash counted last night');
await setDate(iso(-1)); await p.click('[data-tab="dash"]'); await wait(900);
const yb = await p.evaluate(()=>window.BunkSoft.cashBook(window.BunkSoft.S.date));
await p.fill('#cb_count', String(Math.round(yb.closing - 500)));
await p.click('[data-act="savecash"]'); await wait(1100);
await setDate(iso(0)); await p.click('[data-tab="dash"]'); await wait(900);
await p.evaluate(()=>{ window.BunkSoft.S.loadedDates.delete((d=>{const x=new Date(d);x.setDate(x.getDate()-1);return new Date(x.getTime()-x.getTimezoneOffset()*6e4).toISOString().slice(0,10);})(window.BunkSoft.S.date)); });
await p.click('[data-act="carrycash"]'); await wait(1200);
const carried = Number(await p.inputValue('#cb_open'));
ok('Carry from yesterday puts in the COUNTED cash (book less Rs 500)', Math.abs(carried - (yb.closing - 500)) < 1, carried+' vs book '+yb.closing);
ok('and says that is what it carried', /cash counted on/i.test(await toastText()));

/* ====================================================================== M-1 */
console.log('\nM-1. Nothing is entered on a future date');
await setDate(iso(3));
await p.click('[data-tab="expense"]'); await wait(800);
await p.fill('#ex_amt','777').catch(()=>{});
await p.click('[data-act="addexpense"]').catch(()=>{}); await wait(700);
ok('an expense three days ahead is refused', /in the future/i.test(await toastText()));
ok('and nothing was written', ((await S()).days[iso(3)]?.expenses||[]).length === 0);
await p.click('[data-tab="shift"]'); await wait(800);
ok('the shift screen for that date is read only', await shown('#shiftLock') && !(await shown('[data-act="saveshift"]')));
await setDate(iso(0));

/* ====================================================================== C-3 */
console.log('\nC-3. Every change is on the record');
await p.click('[data-tab="expense"]'); await wait(800);
await p.fill('#ex_amt','4200'); await p.click('[data-act="addexpense"]'); await wait(1000);
answer(true);
await p.click('[data-act="delexpense"]'); await wait(1100);
await p.click('[data-tab="setup"]'); await wait(800);
await p.click('[data-act="loadaudit"]'); await wait(900);
const auditTxt = await p.textContent('#auditTable').catch(()=>'');
ok('Settings shows an activity log', await shown('#auditTable'));
ok('it shows the expense deletion, with the amount it had', /Expense deleted/.test(auditTxt) && /4,200/.test(auditTxt), auditTxt.slice(0,160));
ok('and who did it', /Kumaran|owner@subsel\.com/.test(auditTxt));
ok('and the shift reopen, closed yes → no', /closed yes → no/.test(auditTxt));

/* ====================================================================== C-1 / C-2 */
console.log('\nC-1, C-2. What an operator can and cannot do');
await asOperator();
ok('the operator is in', await shown('[data-tab="shift"]'));
ok('no Revise rates button on the rate board', !(await shown('#rateBoard [data-act="rates"]')));
await p.click('[data-tab="shift"]'); await wait(900);
ok('today\'s closed Morning shift is read only for them', await shown('#shiftLock'));
ok('it says who can change it', /Only an admin can change it/.test(await p.textContent('#shiftLock')));
ok('its boxes are locked', await p.$eval('#f_cash', e=>e.disabled) && await p.$eval('#f_closed', e=>e.disabled));
ok('and there is no Save button to press', !(await shown('[data-act="saveshift"]')));
const forced = await p.evaluate(async()=>{ try{ const d=window.BunkSoft.S.days[window.BunkSoft.S.date];
  const sh=d.shifts.Morning; await window.BunkSoft.repo.saveShift(window.BunkSoft.S.date,'Morning',{...sh,closed:false,cash:1},
  window.BunkSoft.activeNozzles(), d.rates); return 'saved'; }catch(e){ return e.message; } });
ok('even sent around the screen, the database refuses it', /closed and handed over/.test(forced), forced);
await p.click('[data-act="setshift"][data-shift="Evening"]'); await wait(600);
ok('an open shift is still theirs to fill in', !(await shown('#shiftLock')) && await shown('[data-act="saveshift"]'));
await p.click('[data-tab="expense"]'); await wait(800);
ok('no delete buttons on expenses', (await count('[data-act="delexpense"]')) === 0);
await p.fill('#ex_amt','120'); await p.click('[data-act="addexpense"]'); await wait(1000);
ok('but they can still add today\'s expense', /Expense added/i.test(await toastText()));
await p.click('[data-tab="credit"]'); await wait(800);
ok('no Add customer button', !(await shown('[data-act="newcust"]')));
await setDate(iso(-4));
await p.click('[data-tab="shift"]'); await wait(800);
ok('four days back is read only for them', await shown('#shiftLock') && /today and yesterday/.test(await p.textContent('#shiftLock')));
await setDate(iso(0));

/* ====================================================================== M-2 */
console.log('\nM-2. Going over a credit limit is the owner\'s call');
await p.click('[data-tab="shift"]'); await wait(800);
await p.click('[data-act="setshift"][data-shift="Evening"]'); await wait(600);
const cust2 = (await S()).customers.find(c=>c.name==='Annai Transports');
await p.selectOption('#cr_cust', cust2.id); await p.fill('#cr_qty',''); await p.fill('#cr_amt','200000');
lastDialog='';
await p.click('[data-act="addcredit"]'); await wait(800);
ok('an operator is refused a slip over the limit', /Only an admin can allow that/.test(await toastText()));
ok('without being offered an OK to push it through', !/Issue it anyway/.test(lastDialog));

/* ====================================================================== M-5 */
console.log('\nM-5. On a phone');
await p.setViewportSize({width:375,height:800}); await wait(500);
await p.click('[data-tab="shift"]'); await wait(800);
const w = await p.$eval('#nozTable input[data-fld="close"]', e=>e.getBoundingClientRect().width);
ok('a closing box is wide enough for an eight-digit reading ('+Math.round(w)+' px)', w >= 90);
ok('the page itself does not scroll sideways', await p.evaluate(()=>document.documentElement.scrollWidth - innerWidth) <= 1);
await p.fill('#f_cash','-1').catch(()=>{});
await p.evaluate(()=>{ const el=document.querySelector('#f_cash'); if(el){ el.disabled=false; } });
await p.evaluate(()=>window.dispatchEvent(new Event('resize')));
await p.evaluate(()=>{ const t=document.createElement('div'); });
await p.evaluate(()=>{ /* raise a long toast */ document.querySelector('[data-act="saveshift"]')?.click(); });
await wait(500);
const tb = await p.$eval('#toasts .toast', e=>{ const r=e.getBoundingClientRect(); return {l:r.left, r:r.right}; }).catch(()=>null);
ok('a message stays inside the screen', tb && tb.l >= 0 && tb.r <= 375, JSON.stringify(tb));
await p.setViewportSize({width:1440,height:1000}); await wait(300);

/* ====================================================================== L-1 */
console.log('\nL-1. No console handle on a live site');
ok('on this machine (127.0.0.1) the test handle is there', await p.evaluate(()=>!!window.BunkSoft));
const p2 = await ctx.newPage();
await p2.goto('http://bunk.test:4177/'); await p2.waitForTimeout(1200);
ok('on any other hostname it is not', await p2.evaluate(()=>window.BunkSoft === undefined));
await p2.close();

console.log('\n  page errors: '+(errs.length?errs.join(' | '):'none'));
ok('no page errors', errs.length === 0, errs.join(' | '));
console.log(`\n${pass} passed, ${fail} failed`);
await b.close(); server.close();
process.exit(fail ? 1 : 0);
