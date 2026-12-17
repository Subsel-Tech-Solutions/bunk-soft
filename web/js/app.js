/* ============================================================================
   BunkSoft — application layer (domain, rendering, reports)
   Subsel Tech Solutions Pvt Ltd
   Persistence lives in db.js; this file never talks to SQL directly.
   ========================================================================== */
import { repo } from './db.js';

/* ============================ helpers ============================ */
const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
const nf=(n,d=0)=>{n=Number(n)||0;return n.toLocaleString('en-IN',{minimumFractionDigits:d,maximumFractionDigits:d});};
const money=n=>'₹'+nf(Math.round(Number(n)||0));
const money2=n=>'₹'+nf(Number(n)||0,2);
const L=n=>nf(Number(n)||0,2)+' L';
const diffTxt=d=>Math.abs(d)<1?'In balance':(d>0?'+':'−')+'₹'+nf(Math.abs(Math.round(d)));
const diffCls=d=>Math.abs(d)<1?'':(d<0?'neg':'pos');
const plural=(n,w)=>n+' '+w+(n===1?'':'s');
const r2=n=>Math.round((Number(n)||0)*100)/100;   // money never drifts below a paisa
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=v=>{const n=parseFloat(v);return isFinite(n)?n:0;};
const uid=p=>p+Math.random().toString(36).slice(2,8)+Date.now().toString(36).slice(-3);
const iso=d=>{const x=new Date(d);return new Date(x.getTime()-x.getTimezoneOffset()*6e4).toISOString().slice(0,10);};
const today=()=>iso(new Date());
const shiftDate=(s,n)=>{const d=new Date(s+'T12:00:00');d.setDate(d.getDate()+n);return iso(d);};
const dmy=s=>{if(!s)return '';const[y,m,d]=s.split('-');return d+' '+['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m-1]+' '+y;};
const dshort=s=>{const[y,m,d]=s.split('-');return d+'/'+m;};
const monthStart=s=>s.slice(0,8)+'01';
const clone=o=>JSON.parse(JSON.stringify(o));
/* #toasts is deliberately not #layer: render() rewrites #layer wholesale, so a
   message raised inside a save — including every error from mutate() — used to
   be destroyed by the re-render that followed it, before anyone could read it. */
function toastHost(){
  let h=$('#toasts');
  if(!h){h=document.createElement('div');h.id='toasts';h.setAttribute('aria-live','polite');document.body.appendChild(h);}
  return h;
}
/* A bunk has two kinds of login (Dec 2026): an ADMIN — the database's
   owner and manager roles, full access — and a MANAGER — the database's
   operator role, who runs the day and sees PL Reports and Settings (read-only)
   but not the dashboard. The database keeps its three role names; only the words change. */
const roleName=r=>r==='operator'?'Manager':'Admin';
const roleWords=m=>String(m)
  .replace(/\b(the|an) owner or (a )?manager\b/gi,'an admin')
  .replace(/\bowner or manager\b/gi,'admin')
  .replace(/\bOperators\b/g,'Managers').replace(/\boperators\b/g,'managers')
  .replace(/\bAn operator\b/g,'A manager').replace(/\ban operator\b/g,'a manager');
/* Screens only the admin sees. */
const ADMIN_TABS=new Set(['dash']);
const tabsFor=()=>repo.canConfigure()?TABS:TABS.filter(([k])=>!ADMIN_TABS.has(k));
function toast(msg){
  msg=roleWords(msg);
  const h=toastHost();
  const t=document.createElement('div');t.className='toast';t.textContent=msg;
  h.appendChild(t);
  /* An error deserves longer on screen than a confirmation. */
  setTimeout(()=>t.remove(),String(msg).length>70?6000:2800);
}
/* Refuse a value AND point at the field that carries it. A toast on its own
   leaves the operator hunting for which box was wrong, and on a form the width
   of the Decantation row that is a real pause. Returns false so a caller can
   `return bad(...)`. */
function bad(sel,msg){
  toast(msg);
  const el=typeof sel==='string'?$(sel):sel;
  if(el){
    el.classList.add('inval');
    el.addEventListener('input',()=>el.classList.remove('inval'),{once:true});
    try{el.focus({preventScroll:false});}catch{el.focus();}
  }
  return false;
}

/* ============================ state ============================ */
const S={
  ready:false, preview:false, mode:'loading',
  config:null, tanks:[], customers:[], days:{},
  date:today(), tab:'dash', shift:null, range:null, modal:null, chartMode:'value', members:[], report:null,
  /* dates actually read from the database, and the opening readings the
     server gave us for the current date */
  loadedDates:new Set(), openings:{},
  /* Openings are read-only. An owner or manager unlocks them deliberately,
     for a meter that was reset or swapped, and the unlock lasts only until
     they save or move away. */
  openUnlocked:false
};
const CC=['var(--c0)','var(--c1)','var(--c2)','var(--c3)','var(--c4)'];
const pcol=pid=>{const i=(S.config?.products||[]).findIndex(p=>p.id===pid);return CC[(i<0?4:i)%5];};
const prod=pid=>(S.config?.products||[]).find(p=>p.id===pid)||{id:pid,short:'?',name:'Unknown',sell:0,buy:0};
const tank=tid=>S.tanks.find(t=>t.id===tid)||null;
const cust=cid=>S.customers.find(c=>c.id===cid)||null;

/* ============================ defaults / sample ============================ */
/* deterministic pseudo-random so the sample looks like a real week, not noise */
function rnd(seed){let x=Math.sin(seed)*10000;return x-Math.floor(x);}function blankDay(date,cfg){
  const rates={}; ((cfg||S.config)?.products||[]).forEach(p=>rates[p.id]={sell:p.sell,buy:p.buy});
  return {date,rates,shifts:{},receipts:[],dips:[],expenses:[],payments:[],deposits:[],openingCash:0,cashCounted:null};
}
function getDay(date){
  let d=S.days[date];
  if(!d){d=blankDay(date);S.days[date]=d;}
  if(!d.rates)d.rates={};
  (S.config?.products||[]).forEach(p=>{if(!d.rates[p.id])d.rates[p.id]={sell:p.sell,buy:p.buy};});
  ['receipts','dips','expenses','payments','deposits'].forEach(k=>{if(!Array.isArray(d[k]))d[k]=[];});
  if(d.openingCash==null)d.openingCash=0;
  if(!d.shifts)d.shifts={};
  return d;
}
function blankShift(){return {operator:'',readings:{},cash:0,card:0,upi:0,bank:0,credit:[],other:{amount:0,cost:0,note:''},closed:false};}
/* ---------------------------------------------------------------- flags --
   Settings -> Team is hidden for now at the customer's request; it will be
   turned back on once the invite flow is settled. Set this to true to bring
   the panel and its two actions back — nothing else needs changing, and the
   membership API it talks to is untouched. */
const SHOW_TEAM=false;

const PAYMODES=['Cash','UPI','Card','Bank transfer','Cheque'];
const isCash=m=>(m||'Cash')==='Cash';
/* "Diesel", "diesel" and "Diesel " were three separate expense heads in every
   report. They are one head typed three ways. */
const headKey=h=>String(h||'Other').trim().toLowerCase();
function addHead(bag,h,amt){
  const k=headKey(h); const b=bag[k]||(bag[k]={label:String(h||'Other').trim()||'Other',amount:0});
  b.amount+=amt; return b;
}
const headList=bag=>Object.values(bag).sort((a,b)=>b.amount-a.amount);

/* ============================ derived ============================

   Reference data comes back from the repository with the retired rows
   included, each carrying `archived`. Two different questions are asked of
   it, and answering both from one list is what used to lose money:

     activeNozzles()  — what an operator may enter against today
     nozzlesFor(sh)   — what this shift actually recorded, retired or not

   Retiring a dispenser used to erase its sales from every day it had ever
   worked, because the historic readings were joined to the current list. */
const activeNozzles=()=>(S.config?.nozzles||[]).filter(n=>!n.archived);
const activeProducts=()=>(S.config?.products||[]).filter(p=>!p.archived);
const nozzle=nid=>(S.config?.nozzles||[]).find(n=>n.id===nid)||null;
/* every nozzle still in service, plus any archived one this shift has a
   reading for, in configured order */
function nozzlesFor(sh){
  const all=S.config?.nozzles||[], read=sh?.readings||{};
  return all.filter(n=>!n.archived||read[n.id]!=null);
}
/* The sell/buy card a line should be valued at: frozen once a shift closes,
   live while it is open. Revising a rate no longer restates shifts already
   closed, signed and handed over. */
function ratesOf(day,sh){
  return (sh&&sh.closed&&sh.ratesAtClose)?sh.ratesAtClose:(day.rates||{});
}
/* One definition of a sale, matching reading_sold() in the database. */
const soldOf=r=>Math.max(0,num(r.close)+num(r.rollover)-num(r.open)-num(r.test));

function shiftLines(day,shiftName){
  const sh=day.shifts[shiftName]; if(!sh)return [];
  const rates=ratesOf(day,sh);
  return nozzlesFor(sh).map(n=>{
    const r=sh.readings[n.id]||{open:lastClose(day.date,shiftName,n.id),close:0,test:0,rollover:0};
    const qty=soldOf(r);
    const rate=rates[n.product]?.sell||0;
    const buy=rates[n.product]?.buy||0;
    return {noz:n,open:num(r.open),close:num(r.close),test:num(r.test),
      rollover:num(r.rollover),qty,rate,buy,amount:qty*rate};
  });
}
/* The previous closing for a nozzle, from the days held in memory. db.js
   answers the same question from the records (repo.lastClosings) and that is
   what the entry form seeds itself from; this is only a fallback for days
   already loaded, and it no longer silently returns 0 for an unknown nozzle —
   callers check for null. */
function lastClose(date,shiftName,nozId){
  const order=S.config.shifts||[]; const idx=order.indexOf(shiftName);
  const d=S.days[date];
  if(d) for(let i=idx-1;i>=0;i--){const r=d.shifts[order[i]]?.readings?.[nozId];if(r&&num(r.close))return num(r.close);}
  const prev=Object.keys(S.days).filter(k=>k<date).sort().reverse();
  for(const k of prev){const dd=S.days[k];for(let i=order.length-1;i>=0;i--){const r=dd.shifts[order[i]]?.readings?.[nozId];if(r&&num(r.close))return num(r.close);}}
  const seeded=S.openings&&S.openings[nozId];
  return seeded!=null?num(seeded):0;
}
/* Two different questions, and they were being answered with one number:

     collected — money that actually came in: cash, card, UPI, bank transfer
     accounted — collected PLUS credit slips, which is what has to match the
                 billed total before a shift balances

   "Received" used to mean the second, so issuing a ₹3,715 credit slip made the
   screen report ₹3,715 received when the drawer had not moved at all. They are
   now separate, and the short/excess still compares the right one — otherwise
   every credit sale would show as a shortage. */
function shiftTotals(day,shiftName){
  const sh=day.shifts[shiftName]||blankShift(), lines=shiftLines(day,shiftName);
  const fuel=lines.reduce((a,b)=>a+b.amount,0), qty=lines.reduce((a,b)=>a+b.qty,0);
  const test=lines.reduce((a,b)=>a+b.test,0);
  const credit=(sh.credit||[]).reduce((a,b)=>a+num(b.amount),0);
  const other=num(sh.other?.amount);
  const due=fuel+other;
  const collected=num(sh.cash)+num(sh.card)+num(sh.upi)+num(sh.bank);
  const accounted=collected+credit;
  return {lines,fuel,qty,test,credit,other,due,
    collected,accounted,
    /* kept so older call sites keep meaning "money in", not money + udhaar */
    recv:collected,
    diff:accounted-due,sh};
}
/* Slips that lost their shift when it was cleared. They still owe money, so
   they belong to the day even though they belong to no shift. */
const strayCredit=day=>(day.unassignedCredit||[]).reduce((a,b)=>a+num(b.amount),0);
function dayTotals(date){
  const day=getDay(date); const out={qty:0,fuel:0,other:0,otherCost:0,cash:0,card:0,upi:0,bank:0,
    credit:0,stray:0,diff:0,margin:0,byProd:{},shifts:0,closed:0,expenses:0,recovered:0,received:0,
    /* true when a product sold today has no purchase rate on record: the
       margin below is then understated, and the UI must say so rather than
       print a profit that counts the fuel as free. */
    costMissing:false};
  (S.config?.shifts||[]).forEach(nm=>{
    if(!day.shifts[nm])return; out.shifts++;
    const t=shiftTotals(day,nm); if(t.sh.closed)out.closed++;
    out.qty+=t.qty;out.fuel+=t.fuel;out.other+=t.other;out.otherCost+=num(t.sh.other?.cost);
    out.cash+=num(t.sh.cash);out.card+=num(t.sh.card);out.upi+=num(t.sh.upi);out.bank+=num(t.sh.bank);out.credit+=t.credit;out.diff+=t.diff;
    t.lines.forEach(l=>{
      const b=out.byProd[l.noz.product]||(out.byProd[l.noz.product]={qty:0,amount:0,cost:0});
      b.qty+=l.qty;b.amount+=l.amount;b.cost+=l.qty*l.buy;
      if(l.qty>0&&!l.buy)out.costMissing=true;
    });
  });
  /* Slips orphaned by a cleared shift are still receivable money. */
  out.stray=strayCredit(day);
  out.credit+=out.stray;
  Object.values(out.byProd).forEach(b=>out.margin+=b.amount-b.cost);
  out.margin+=out.other-out.otherCost;
  out.expenses=(day.expenses||[]).reduce((a,b)=>a+num(b.amount),0);
  out.recovered=(day.payments||[]).reduce((a,b)=>a+num(b.amount),0);
  out.received=out.cash+out.card+out.upi+out.bank;
  out.net=out.margin-out.expenses;
  return out;
}
/* The day's cash position: what came in, what went out, what should be in the drawer. */
/* The cash in the drawer at the end of a day: what was counted if anyone
   counted it, the book figure otherwise. */
function closingCashOf(date){
  const cb=S.days[date]?cashBook(date):null;
  if(cb&&cb.counted!==null)return cb.counted;
  const day=S.days[date]; if(!day)return 0;
  const T=dayTotals(date);
  const rc=(day.payments||[]).filter(p=>isCash(p.mode)).reduce((a,b)=>a+num(b.amount),0);
  const ec=(day.expenses||[]).filter(e=>isCash(e.mode)).reduce((a,b)=>a+num(b.amount),0);
  const dp=(day.deposits||[]).reduce((a,b)=>a+num(b.amount),0);
  return r2(num(day.openingCash)+T.cash+rc-ec-dp);
}
function cashBook(date){
  const day=getDay(date), T=dayTotals(date);
  const pay=day.payments||[], exp=day.expenses||[], dep=day.deposits||[];
  const recovCash=pay.filter(p=>isCash(p.mode)).reduce((a,b)=>a+num(b.amount),0);
  const recovBank=pay.filter(p=>!isCash(p.mode)).reduce((a,b)=>a+num(b.amount),0);
  const expCash=exp.filter(e=>isCash(e.mode)).reduce((a,b)=>a+num(b.amount),0);
  const expBank=exp.filter(e=>!isCash(e.mode)).reduce((a,b)=>a+num(b.amount),0);
  const deposits=dep.reduce((a,b)=>a+num(b.amount),0);
  const opening=num(day.openingCash);
  const closing=r2(opening+T.cash+recovCash-expCash-deposits);
  const counted=(day.cashCounted===''||day.cashCounted==null)?null:num(day.cashCounted);
  const toBank=r2(T.card+T.upi+T.bank+recovBank+deposits-expBank);
  return {T,day,opening,recovCash,recovBank,expCash,expBank,deposits,closing,counted,
    diff:counted===null?null:r2(counted-closing),toBank};
}
function outstanding(){return S.customers.reduce((a,c)=>a+num(c.balance),0);}
function soldToday(date,tankId){
  const day=getDay(date); let q=0;
  (S.config?.shifts||[]).forEach(nm=>{if(day.shifts[nm])shiftTotals(day,nm).lines.forEach(l=>{if(l.noz.tank===tankId)q+=l.qty;});});
  return q;
}
function addedToday(date,tankId){return (getDay(date).additions||[]).filter(a=>a.tank===tankId).reduce((a,b)=>a+num(b.qty),0);}
function recvToday(date,tankId){return (getDay(date).receipts||[]).filter(r=>r.tank===tankId).reduce((a,b)=>a+num(b.qty),0);}

/* ============================ persistence ============================
   Every write goes through the repository. The database owns tank stock and
   credit balances (triggers and a view), so after a write we re-read rather
   than patch memory — two operators on two phones stay consistent. */
let BUSY=false;
export let SESSION_EMAIL='';
export function setSessionEmail(e){ SESSION_EMAIL=e||''; }

/* Returns true only when the write went through, so a caller can hold back a
   success message or a report. A failure re-reads the day as well: when the
   write was refused because somebody else had already saved, the point is to
   put their entries on screen. */
async function mutate(fn,okMsg,opts){
  if(BUSY)return false;
  BUSY=true; renderStatus();
  let ok=false;
  try{
    await fn();
    await refreshDay();
    if(okMsg)toast(okMsg);
    ok=true;
  }catch(e){
    const keep=opts&&opts.keepOnFail&&opts.keepOnFail(e);
    toast((e.message||'Could not save.')+(keep&&/fetch|network/i.test(e.message||'')?' Nothing was saved; your entries are still here — try again.':''));
    if(!keep){ try{ await refreshDay(); }catch(_){} }
  }finally{
    BUSY=false; render();
  }
  return ok;
}

async function refreshDay(){
  const d=await repo.loadDay(S.date);
  await repo.attachCreditSlips(S.date,d);
  S.days[S.date]=d;
  S.loadedDates.add(S.date);
  /* The opening reading each nozzle last carried, answered from the records.
     Working it out from whatever days happened to be in memory meant a date
     outside the loaded window fell back to 0 — and a shift saved that way
     booked the meter's entire lifetime total as one day's sale. */
  try{ S.openings=await repo.lastClosings(S.date); }catch(_){ S.openings=S.openings||{}; }
  const [tanks,customers]=await Promise.all([repo.loadTanks(),repo.loadCustomers()]);
  S.tanks=tanks; S.customers=customers;
  S.ledger=null;               /* any save may have changed it: reload on next open */
}
async function refreshConfig(){
  S.config=await repo.loadConfig();
  S.tanks=await repo.loadTanks();
  if(!S.config.shifts.includes(S.shift))S.shift=S.config.shifts[0];
}
/* Which dates have actually been read. A report over a period that was never
   loaded used to be computed from whatever happened to be in memory and
   printed as if it were the whole period. */
function markLoaded(from,to){
  for(let d=from;d<=to;d=shiftDate(d,1))S.loadedDates.add(d);
}
function missingDays(from,to){
  const miss=[];
  for(let d=from;d<=to;d=shiftDate(d,1))if(!S.loadedDates.has(d))miss.push(d);
  return miss;
}
async function loadRange(from,to){
  try{
    Object.assign(S.days, await repo.loadRange(from,to));
    markLoaded(from,to);
    render();
  }
  catch(e){ toast(e.message||'Could not load that period.'); }
  return S.days;
}

/* A day row must exist before rates or cash can be written against it. */
function currentRates(){
  const r={}; (S.config?.products||[]).forEach(p=>r[p.id]={sell:p.sell,buy:p.buy}); return r;
}

/* Browser download — on our own domain there is no sandbox to work around. */
function download(blobOrText,filename){
  const blob=blobOrText instanceof Blob?blobOrText:new Blob([blobOrText],{type:'text/plain'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url; a.download=filename; document.body.appendChild(a); a.click();
  setTimeout(()=>{URL.revokeObjectURL(url); a.remove();},1500);
  toast('Downloaded '+filename);
}

/* ============================ boot ============================ */
export async function startApp(bunk){
  repo.setBunk(bunk.id,bunk.role);
  S.mode='loading'; S.date=today(); S.tab='dash'; S.days={};   /* a manager is sent on to Sales Entry by render() */
  S.config=null; S.tanks=[]; S.customers=[]; S.members=[]; S.membersLoaded=false;
  S.modal=null; S.report=null; S.range=null; S.error='';
  render();
  try{
    S.config=await repo.loadConfig();
    S.shift=S.config.shifts[0]||null;
    await refreshDay();
    S.mode='ready';
    render();
    loadRange(shiftDate(today(),-45),today());   // fills the trend chart in the background
  }catch(e){
    S.mode='error'; S.error=e.message||'Could not open this bunk.';
    render();
  }
}

/* Demo data for QA and sales demos. Writes through the same API a real
   operator uses, so it exercises every policy and trigger. */
export async function seedDemoData(onProgress){
  const cfg=S.config;
  const byCode={}; cfg.products.forEach(p=>byCode[p.code]=p.id);
  const custs=[
    {name:'Annai Transports',phone:'98430 11224',vehicle:'TN 37 BX 4410',limit:150000,opening:0},
    {name:'KMR Logistics',phone:'99529 60781',vehicle:'TN 66 AH 2093',limit:80000,opening:0},
    {name:'Sakthi Cabs',phone:'94433 50019',vehicle:'TN 38 CQ 7781',limit:40000,opening:0}
  ];
  const custIds=[];
  for(const c of custs){ const r=await repo.addCustomer(c); custIds.push(r.id); }
  /* Start every tank half full. The sample used to begin at 0 L, so its own
     sales took the book below zero and the empty-tank rule then refused the
     next real shift (M-6). Half leaves room for the sample's tanker loads; a
     top-up today, after the history, leaves no tank near empty. A tank that
     already has history keeps its stock. */
  for(const t of S.tanks){
    try{ await repo.setOpeningStock(t.id,Math.round(num(t.capacity)*0.5)); }catch(_){ /* has history, or an old database */ }
  }

  const rates={}; const RATE={ms:[102.63,99.35],hsd:[94.24,91.72],xp:[112.40,108.05]};
  cfg.products.forEach(p=>{ const r=RATE[p.code]||[100,97]; rates[p.id]={sell:r[0],buy:r[1]}; });

  const DAYS=14, meters={}; cfg.nozzles.forEach((n,i)=>meters[n.id]=100000+i*13750);
  let cash=25000, step=0, total=DAYS;
  for(let k=DAYS-1;k>=0;k--){
    const date=shiftDate(today(),-k);
    await repo.saveRates(date,rates);
    const dow=new Date(date+'T12:00:00').getDay();
    const busy=(dow===0?.78:dow===6?1.12:1)*(0.88+rnd(k*7.3)*0.3);
    let dayCash=0;
    for(let si=0;si<cfg.shifts.length;si++){
      const nm=cfg.shifts[si];
      const sh={operator:si===0?'Ravi K':'Muthu S',readings:{},cash:0,card:0,upi:0,bank:0,
                credit:[],other:{amount:0,cost:0,note:'Lubes / 2T oil'},closed:true,
                closedAtISO:new Date(date+'T'+(si===0?'14:10':'22:05')+':00').toISOString()};
      let sale=0;
      cfg.nozzles.forEach((n,ni)=>{
        const p=cfg.products.find(x=>x.id===n.product);
        const base=p&&p.code==='hsd'?320:p&&p.code==='ms'?210:70;
        const q=Math.round(base*busy*(si===0?1:0.92)*(0.85+rnd(k*3+ni*1.7+si)*0.32));
        const open=meters[n.id], test=(si===0&&ni===0)?5:0, close=open+q+test;
        meters[n.id]=close;
        sh.readings[n.id]={open,close,test,rollover:0};
        sale+=q*(rates[n.product]?.sell||0);
      });
      sh.other.amount=si===0?Math.round(900+rnd(k+9)*1400):Math.round(400+rnd(k+3)*900);
      sh.other.cost=Math.round(sh.other.amount*0.72);
      let cr=0;
      const slips=[];
      if(si===0&&k%4===0)slips.push({cust:custIds[0],product:byCode.hsd,qty:180,
        amount:Math.round(180*(rates[byCode.hsd]?.sell||94)),vehicle:'TN 37 BX 4410',slip:'S'+(1200+k)});
      if(si===1&&k%5===2)slips.push({cust:custIds[1],product:byCode.hsd,qty:120,
        amount:Math.round(120*(rates[byCode.hsd]?.sell||94)),vehicle:'TN 66 AH 2093',slip:'S'+(1300+k)});
      slips.forEach(s=>cr+=s.amount);
      const recv=sale-cr+sh.other.amount;
      sh.upi=Math.round(recv*(0.31+rnd(k+si)*0.08));
      sh.card=Math.round(recv*(0.17+rnd(k*2+si)*0.06));
      sh.bank=rnd(k*3+si)>.45?Math.round(recv*(0.05+rnd(k+si*2)*0.04)):0;
      sh.cash=Math.round(recv-sh.upi-sh.card-sh.bank);
      dayCash+=sh.cash;
      sh.ratesAtClose={...rates};
      const shiftId=await repo.saveShift(date,nm,sh,cfg.nozzles,rates);
      for(const s of slips) await repo.addCreditSlip(date,shiftId,s);
    }
    if(k===9)await repo.addReceipt(date,{tank:tankFor(byCode.hsd),product:byCode.hsd,qty:12000,rate:91.72,invoice:'IOC/8841',truck:'TN 45 K 9012'});
    if(k===5)await repo.addReceipt(date,{tank:tankFor(byCode.ms),product:byCode.ms,qty:8000,rate:99.35,invoice:'IOC/9107',truck:'TN 45 K 3388'});
    if(k===2)await repo.addReceipt(date,{tank:tankFor(byCode.xp),product:byCode.xp,qty:4000,rate:108.05,invoice:'IOC/9260',truck:'TN 45 K 1157'});
    let expCash=0;
    if(k%7===3)await repo.addExpense(date,{head:'Electricity',mode:'Bank transfer',amount:Math.round(2400+rnd(k)*900),note:'TNEB'});
    if(k%7===0){await repo.addExpense(date,{head:'Salaries',mode:'Cash',amount:18000,note:'Weekly wages — 6 staff'}); expCash+=18000;}
    if(k%6===1){const a=Math.round(700+rnd(k*2)*1500); await repo.addExpense(date,{head:'Maintenance',mode:'Cash',amount:a,note:'Nozzle service'}); expCash+=a;}
    let recovCash=0;
    if(k===6)await repo.addPayment(date,{cust:custIds[0],amount:30000,mode:'Bank transfer',note:'Part settlement'});
    if(k===1){await repo.addPayment(date,{cust:custIds[1],amount:11000,mode:'Cash',note:'Against slip S1302'}); recovCash+=11000;}
    const avail=cash+dayCash+recovCash-expCash;
    const dep=k===0?0:Math.max(0,Math.round((avail-30000)/500)*500);
    if(dep)await repo.addDeposit(date,{amount:dep,bank:'SBI current a/c',ref:'DEP'+(4400+k)});
    await repo.saveDayCash(date,cash,k===0?null:Math.round(avail-dep));
    cash=Math.round(avail-dep);
    if(onProgress)onProgress(++step,total);
  }
  /* A tanker today for any tank the sample left below a quarter full. */
  for(const t of await repo.loadTanks()){
    const cap=num(t.capacity), have=Math.max(0,num(t.stock));
    if(cap&&have<cap*0.25){
      const r=rates[t.product]||{buy:90};
      try{ await repo.addReceipt(today(),{tank:t.id,product:t.product,qty:Math.round(cap*0.7-have),
        rate:r.buy,invoice:'IOC/T'+String(t.id).slice(-4).toUpperCase(),truck:'TN 45 K 2026'}); }catch(_){}
    }
  }
  function tankFor(productId){
    const t=S.tanks.find(x=>x.product===productId); return t?t.id:(S.tanks[0]||{}).id;
  }
}

/* ============================ render ============================ */
const IC={
  dash:'<rect x="3" y="3" width="7" height="8" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="11" width="7" height="10" rx="1.5"/>',
  shift:'<path d="M4 20V6a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v14"/><path d="M2 20h13"/><path d="M4 10h9"/><path d="M16 9l3 3v6a1.5 1.5 0 0 0 3 0v-8l-3-3"/>',
  oil:'<path d="M9.5 2.5h5v3l2.5 3.5v11a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 20V9l2.5-3.5z"/><path d="M7 12.5h10"/><path d="M12 15v3"/>',
  stock:'<ellipse cx="12" cy="5.5" rx="7" ry="2.5"/><path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13"/><path d="M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/>',
  credit:'<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19"/><path d="M6 15h4"/>',
  expense:'<path d="M6 2.5h12v19l-2.4-1.6-2.4 1.6-2.4-1.6L8.4 21.5 6 19.9z"/><path d="M9.5 8h5"/><path d="M9.5 12h5"/>',
  report:'<path d="M3 3v18h18"/><path d="M7 15l4-5 3.5 3L20 6"/><path d="M20 6h-4"/><path d="M20 6v4"/>',
  setup:'<circle cx="12" cy="12" r="3.2"/><path d="M19.4 14.5a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-2.87 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.93-1.15l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 3 14.1a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.15-2.93l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9.9 3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.93 1.15l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 21 9.9a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1.1z"/>'
};
const svgIcon=k=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${IC[k]||IC.dash}</svg>`;
/* Actions only an owner or manager may take (C-2). The database refuses them
   to an operator anyway (supabase/fixes_nov.sql); this list makes the screen
   agree, so an operator never presses a button that cannot work. */
const MANAGER_ONLY=new Set(['loadaudit','openstock','delpay','delreceipt','deldip','delexpense','deldeposit',
  'newcust','savecust','rates','saverates','unlockopen',
  'deladd','addoil','addpurchase','delpurchase','saveoil','saveoils','stdoils','oilstock','saveoilstock','deloil','voidoil',
  /* Settings: a manager can look, only an admin changes (v1.8.1) */
  'savecfg','addprod','delprod','saveprods','saveprod','addtank','deltank','savetanks','addnoz','delnoz','savenoz',
  'addmember','delmember','seeddemo']);
/* Actions that write records dated S.date. None of them may be dated in the
   future (M-1): rates are the exception, set a day ahead. */
const DATED=new Set(['saveshift','clearshift','addcredit','delcredit','savepay','addreceipt',
  'adddip','addexpense','savecash','carrycash','adddeposit','addstock','oilcheckout','oilsubmit']);
/* An operator works on today, and yesterday for a night shift past midnight. */
const inOpWindow=d=>repo.canConfigure()||(d>=shiftDate(today(),-1)&&d<=today());
function readOnlyReason(){
  if(S.date>today())return dmy(S.date)+' is in the future. Entries can only be made for today or earlier.';
  if(!inOpWindow(S.date))return 'Operators can make entries for today and yesterday only. Ask the owner or a manager to change '+dmy(S.date)+'.';
  return '';
}

const TABS=[['dash','Dashboard'],['shift','Sales Entry'],['oil','Oil Sales'],['stock','Stock'],['expense','Expenses'],['report','PL Reports'],['credit','Credit'],['setup','Settings']];
/* Unsaved typing on Sales Entry must survive a redraw. Adding or removing a
   credit slip, unlocking an opening reading or a background refresh draws the
   shift again from what is saved, and every reading, tender and name typed but
   not yet saved used to vanish with it. What was typed is kept, per field,
   until the shift is saved or cleared, or another date or shift is opened. */
const SHIFT_DRAFT=new Map(); let SHIFT_DRAFT_KEY='';
const draftKey=el=>el.id?'#'+el.id
  :(el.closest('[data-noz]')?.dataset.noz||'')+'|'+el.tagName+JSON.stringify(Object.assign({},el.dataset))+(el.name||'');
const isField=el=>el&&/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)&&el.type!=='button'&&el.type!=='submit';
function rememberShiftField(e){
  const el=e.target;
  if(S.tab!=='shift'||!isField(el)||!el.closest('#view'))return;
  if(el.id&&el.id.startsWith('cr_'))return;            /* the slip form empties itself after Add slip */
  SHIFT_DRAFT.set(draftKey(el),el.type==='checkbox'?el.checked:el.value);
}
document.addEventListener('input',rememberShiftField);
document.addEventListener('change',rememberShiftField);
function restoreShiftDraft(){
  const k=S.tab+'|'+S.date+'|'+S.shift;
  if(k!==SHIFT_DRAFT_KEY){ SHIFT_DRAFT.clear(); SHIFT_DRAFT_KEY=k; return; }
  if(S.tab!=='shift'||!SHIFT_DRAFT.size)return;
  document.querySelectorAll('#view input, #view select, #view textarea').forEach(el=>{
    if(!isField(el)||el.disabled||el.readOnly)return;
    const v=SHIFT_DRAFT.get(draftKey(el)); if(v===undefined)return;
    if(el.type==='checkbox')el.checked=v; else el.value=v;
  });
}
const clearShiftDraft=()=>SHIFT_DRAFT.clear();

function render(){
  const view=$('#view');
  renderStatus();
  if(S.mode==='loading'||(S.mode!=='error'&&!S.config)){
    $('#tabs').innerHTML=''; $('#rateBoard').innerHTML='';
    view.innerHTML='<div class="panel"><div class="empty">Opening the bunk…</div></div>';
    return;
  }
  if(S.mode==='error'){
    $('#tabs').innerHTML=''; $('#rateBoard').innerHTML='';
    view.innerHTML=`<div class="panel"><div class="pb">
      <h2 style="margin-bottom:6px">Could not open this bunk</h2>
      <p style="color:var(--ink-2);margin:0 0 14px">${esc(S.error||'')}</p>
      <button class="btn" data-act="switchbunk">Choose another bunk</button>
      <button class="btn ghost" data-act="signout">Sign out</button></div></div>`;
    return;
  }
  if(S.mode==='setup'){ $('#tabs').innerHTML=''; $('#rateBoard').innerHTML=''; $('#hdName').textContent='BunkSoft'; $('#hdMeta').textContent='First-time setup'; view.innerHTML=vSetupFirst(); return; }
  if(!S.shift)S.shift=S.config.shifts?.[0]||null;
  $('#hdName').textContent=S.config.station||'BunkSoft';
  $('#hdMeta').textContent=[S.config.brand,S.config.place].filter(Boolean).join(' · ')||'by Subsel Tech Solutions';
  $('#curDate').value=S.date;
  if(!repo.canConfigure()&&ADMIN_TABS.has(S.tab))S.tab='shift';
  $('#tabs').innerHTML=tabsFor().map(([k,t])=>`<button class="nv" data-tab="${k}" aria-current="${S.tab===k}">${svgIcon(k)}<span>${t}</span></button>`).join('');
  renderRateBoard();
  pruneForRole();
  const fn={dash:vDash,shift:vShift,oil:vOil,stock:vStock,credit:vCredit,expense:vExpense,report:vReport,setup:vSetup}[S.tab]||vDash;
  if(SHOW_TEAM&&S.tab==='setup'&&repo.canConfigure()&&!S.membersLoaded){
    S.membersLoaded=true;
    repo.members().then(m=>{S.members=m;render();}).catch(()=>{});
  }
  view.innerHTML=(migrationBanner()+storageBanner()+fn())
    .replace(/\b(the|an) owner or (a )?manager\b/gi,'an admin').replace(/\bowner or manager\b/gi,'admin');
  if(S.modal)$('#layer').innerHTML=S.modal(); else $('#layer').innerHTML='';
  pruneForRole();
  restoreShiftDraft();
  wireLive();
  fitChartLabels();
  /* phone: the nav is a horizontal strip — keep the active section in view */
  if(window.innerWidth<=900) $('#tabs .nv[aria-current="true"]')?.scrollIntoView({block:'nearest',inline:'center'});
}
/* An operator does not see buttons for things only an owner or manager may
   do. Removed after rendering, from one list, rather than tested in thirty
   places in the views. */
function pruneForRole(){
  if(repo.canConfigure())return;
  document.querySelectorAll('#view [data-act], #layer [data-act], #rateBoard [data-act]').forEach(el=>{
    if(MANAGER_ONLY.has(el.dataset.act))el.remove();
  });
  /* Settings is view-only for a manager: every field is shown but locked,
     except the bunk switcher. */
  if(S.tab==='setup')document.querySelectorAll('#view input, #view select, #view textarea').forEach(el=>{
    if(el.dataset.act==='switchbunk'||el.closest('[data-act="switchbunk"]'))return;
    el.disabled=true;
  });
}
const banner=h=>`<div class="banner">${h}</div>`;
function renderStatus(){
  const el=$('#storageDot'); if(!el)return;
  const tone=repo.role==='operator'?'wr':'ok';
  el.className='pill '+(BUSY?'wr':tone);
  el.textContent=BUSY?'Saving…':(repo.role?roleName(repo.role):'Signed in');
  el.title='Signed in as '+(SESSION_EMAIL||'')+' — '+(repo.role?roleName(repo.role):'');
}
function storageBanner(){
  if(repo.canConfigure())return '';
  return banner('<b>Manager login.</b> You run the day: shifts, oil sales, stock, expenses and credit. You can see PL Reports and Settings; rates, tanks, nozzles and products are changed by the admin.');
}
/* The database is missing supabase/fixes.sql. The app keeps working without
   it, so say plainly what is switched off and what to run — the alternative
   is a PostgREST message about a schema cache, which means nothing to anyone
   standing at a forecourt. */
function migrationBanner(){
  if(!repo.migrationChecked||!repo.migrationChecked()||repo.migrationReady())return '';
  return `<div class="banner warn"><b>This database is one update behind.</b>
    Shifts, stock and credit all save normally, but meter rollover, the frozen
    closing rates and the server-side dip reading are switched off until it is applied.
    ${repo.canConfigure()
      ? 'Ask your BunkSoft administrator to run <code>supabase/fixes.sql</code> in the Supabase SQL editor, then reload this page.'
      : 'Tell the owner so they can have it applied.'}</div>`;
}
function renderRateBoard(){
  const d=getDay(S.date);
  $('#rateBoard').innerHTML=`<span class="rbtag">Rate board · ${dmy(S.date)}</span>`+
    activeProducts().map(p=>`<span class="rbitem"><b>${esc(p.short)}</b><span>₹${nf(d.rates[p.id]?.sell||0,2)}</span></span>`).join('')+
    `<button class="rbedit" data-act="rates">Revise rates</button>`;
}

/* ---------------- dashboard ---------------- */
function vDash(){
  const t=dayTotals(S.date), day=getDay(S.date);
  const prods=S.config.products.filter(p=>t.byProd[p.id]?.qty);
  const days=lastNDays(14);
  const slips=Object.values(day.shifts).reduce((a,s)=>a+(s.credit||[]).length,0);
  return `
  <div class="kpis">
    ${kpi('blue','shift','Total Sales',money(t.fuel+t.other),nf(t.qty,0)+' L on '+dmy(S.date))}
    ${kpi('teal','stock','Stock Value',money(stockValue()),'fuel held across '+plural(S.tanks.length,'tank'))}
    ${kpi('amber','expense','Total Expenses',money(t.expenses),plural((day.expenses||[]).length,'entry').replace('entrys','entries'))}
    ${kpi('red','credit','Pending Credits',money(outstanding()),plural(S.customers.length,'account')+' outstanding')}
  </div>

  <div class="stats">
    ${stat('Collected today',money(t.received),'cash + card + UPI')}
    ${t.costMissing
      ? stat('Gross margin','—','set a purchase rate to see this','wrn')
      : stat('Gross margin',money(t.margin),'fuel + lubes, before expenses',t.margin>=0?'pos':'neg')}
    ${t.costMissing
      ? stat('Net for the day','—','purchase rate missing','wrn')
      : stat('Net for the day',money(t.net),t.net>=0?'profit':'loss',t.net>=0?'pos':'neg')}
    ${stat('Credit given',money(t.credit),'on '+plural(slips,'slip'))}
    ${stat('Credit recovered',money(t.recovered),'from customers')}
    ${stat('Cash short / excess',diffTxt(t.diff),t.closed+' of '+S.config.shifts.length+' shifts closed',diffCls(t.diff))}
  </div>

  <div class="grid g23" style="margin-top:16px">
    <div class="panel" style="margin:0">
      <div class="ph"><h2>Sales Overview</h2><span class="hint">last 14 days</span><span class="spacer"></span>
        <button class="tb" data-act="chartmode">${S.chartMode==='value'?'Showing ₹':'Showing litres'}</button></div>
      ${chartStacked(days)}
    </div>
    <div class="panel" style="margin:0">
      <div class="ph"><h2>Fuel Wise Sales</h2><span class="hint">${dmy(S.date)}</span></div>
      ${prods.length?chartDonut(prods.map(p=>({label:p.short,value:t.byProd[p.id].qty,color:pcol(p.id)})),'L')
        :'<div class="empty">No readings entered for this date yet.</div>'}
      <div style="padding:2px 16px 16px;border-top:1px solid var(--line)">
        <div class="sectitle" style="margin-top:14px">Collections</div>
        <div class="kv"><span>Cash</span><span>${money(t.cash)}</span></div>
        <div class="kv"><span>UPI</span><span>${money(t.upi)}</span></div>
        <div class="kv"><span>Card</span><span>${money(t.card)}</span></div>
        <div class="kv"><span>Bank transfer</span><span>${money(t.bank)}</span></div>
        <div class="kv"><span>Credit</span><span>${money(t.credit)}</span></div>
        <div class="kv" style="border-top:1px solid var(--line);margin-top:6px;padding-top:7px"><span style="color:var(--ink)!important;font-weight:700">Total billed</span><span style="font-weight:700">${money(t.cash+t.card+t.upi+t.bank+t.credit)}</span></div>
      </div>
    </div>
  </div>

  <div class="panel">
    <div class="ph"><h2>Tank stock</h2><span class="hint">book stock after today's sales and receipts</span></div>
    <div class="pb"><div class="tanks">${S.tanks.map(tankCard).join('')||'<div class="empty">No tanks configured. Add them under Setup.</div>'}</div></div>
  </div>

  <div class="panel">
    <div class="ph"><h2>Shifts</h2><span class="hint">${dmy(S.date)}</span><span class="spacer"></span>
      <button class="btn sm" data-act="pdf-day">Day report PDF</button></div>
    <div class="pb tight"><div class="tw"><table>
      <thead><tr><th>Shift</th><th>Operator</th><th class="r">Litres</th><th class="r">Sale value</th><th class="r">Cash</th><th class="r">UPI</th><th class="r">Card</th><th class="r">Bank</th><th class="r">Credit</th><th class="r">Short / excess</th><th></th></tr></thead>
      <tbody>${S.config.shifts.map(nm=>{
        const has=!!day.shifts[nm]; const x=shiftTotals(day,nm);
        return `<tr>
          <td><b>${esc(nm)}</b> ${has?(x.sh.closed?'<span class="pill ok">closed</span>':'<span class="pill wr">draft</span>'):'<span class="pill">pending</span>'}</td>
          <td>${esc(x.sh.operator||'—')}</td>
          <td class="r num">${has?nf(x.qty,2):'—'}</td>
          <td class="r num">${has?money(x.due):'—'}</td>
          <td class="r num">${has?money(x.sh.cash):'—'}</td>
          <td class="r num">${has?money(x.sh.upi):'—'}</td>
          <td class="r num">${has?money(x.sh.card):'—'}</td>
          <td class="r num">${has?money(x.sh.bank):'—'}</td>
          <td class="r num">${has?money(x.credit):'—'}</td>
          <td class="r num ${has?diffCls(x.diff):''}">${has?diffTxt(x.diff):'—'}</td>
          <td class="r" style="white-space:nowrap">${has?`<button class="btn ghost sm" data-act="shiftreport" data-shift="${esc(nm)}">Report</button> `:''}<button class="btn ghost sm" data-act="goshift" data-shift="${esc(nm)}">${has?'Open':'Enter'}</button></td></tr>`;}).join('')}
      </tbody></table></div></div>
  </div>

  ${vCashBook()}`;
}

/* ---------------- cash book ---------------- */
function vCashBook(){
  const day=getDay(S.date), c=cashBook(S.date);
  const row=(k,v,cls='')=>`<div class="rline"><span>${k}</span><span class="${cls}">${v}</span></div>`;
  return `<div class="grid g2" style="margin-top:16px">
    <div class="panel" style="margin:0">
      <div class="ph"><h2>Cash book</h2><span class="hint">${dmy(S.date)}</span></div>
      <div class="pb" style="padding-bottom:6px"><div class="fr" style="max-width:520px">
        <label class="f"><span>Opening cash in hand ₹</span><input type="number" step="0.01" id="cb_open" value="${day.openingCash||''}" placeholder="0"></label>
        <label class="f"><span>Cash counted at close ₹</span><input type="number" step="0.01" id="cb_count" value="${day.cashCounted??''}" placeholder="not counted"></label>
        <button class="btn" data-act="savecash">Save</button>
        <button class="btn ghost" data-act="carrycash">Carry from yesterday</button>
      </div></div>
      <div style="padding-bottom:8px">
        ${row('Opening cash in hand',money(c.opening))}
        ${row('Add: cash sales',money(c.T.cash))}
        ${row('Add: credit recovered in cash',money(c.recovCash))}
        ${row('Less: expenses paid in cash','('+money(c.expCash).slice(1)+')')}
        ${row('Less: deposited to bank','('+money(c.deposits).slice(1)+')')}
        <div class="rline big"><span>Closing cash in hand</span><span>${money(c.closing)}</span></div>
        ${c.counted===null?'<div class="rline"><span style="color:var(--ink-3)">Cash not counted yet</span><span>—</span></div>'
          :row('Cash counted',money(c.counted))}
        ${c.diff===null?'':`<div class="rline big" style="background:${Math.abs(c.diff)<1?'var(--good-soft)':'var(--bad-soft)'};color:${Math.abs(c.diff)<1?'var(--good)':'var(--bad)'}">
          <span>Difference</span><span>${diffTxt(c.diff)}</span></div>`}
      </div>
    </div>

    <div class="panel" style="margin:0">
      <div class="ph"><h2>Receipts by mode</h2><span class="hint">last 24 hours</span></div>
      <div style="padding-bottom:8px">
        ${row('Cash',money(c.T.cash))}
        ${row('UPI',money(c.T.upi))}
        ${row('Card',money(c.T.card))}
        ${row('Bank transfer',money(c.T.bank))}
        ${row('Credit (unpaid)',money(c.T.credit))}
        <div class="rline big"><span>Total received</span><span>${money(c.T.received+c.T.credit)}</span></div>
        ${row('Sale value for the day',money(c.T.fuel+c.T.other))}
        <div class="rline big" style="background:${Math.abs(c.T.diff)<1?'var(--good-soft)':'var(--bad-soft)'};color:${Math.abs(c.T.diff)<1?'var(--good)':'var(--bad)'}">
          <span>Short / excess</span><span>${diffTxt(c.T.diff)}</span></div>
        ${row('Credit recovered by bank / UPI',money(c.recovBank))}
        <div class="rline big"><span>Into the bank today</span><span>${money(c.toBank)}</span></div>
      </div>
      <div class="pb" style="border-top:1px solid var(--line)">
        <div class="sectitle" style="margin-top:0">Cash deposited to bank</div>
        <div class="fr">
          <label class="f"><span>Amount ₹</span><input type="number" step="0.01" id="dp_amt" placeholder="0"></label>
          <label class="f"><span>Bank</span><input type="text" id="dp_bank" placeholder="e.g. SBI current"></label>
          <label class="f"><span>Slip / ref</span><input type="text" id="dp_ref" placeholder="optional"></label>
          <button class="btn" data-act="adddeposit">Add</button>
        </div>
        <div class="tw" style="margin-top:10px"><table>
          <thead><tr><th>Time</th><th>Bank</th><th>Ref</th><th class="r">Amount</th><th></th></tr></thead>
          <tbody>${(day.deposits||[]).map(d=>`<tr><td class="num">${esc(d.time||'—')}</td><td>${esc(d.bank||'—')}</td><td>${esc(d.ref||'—')}</td>
            <td class="r num">${money(d.amount)}</td><td class="r"><button class="x" data-act="deldeposit" data-id="${esc(d.id)}">✕</button></td></tr>`).join('')
            ||'<tr><td colspan="5" class="empty">No deposit recorded on this date.</td></tr>'}</tbody></table></div>
      </div>
    </div>
  </div>`;
}
function stat(k,v,s,cls=''){return `<div class="stat"><div class="k">${k}</div><div class="v ${cls}">${v}</div><div class="s">${s}</div></div>`;}
function kpi(tone,icon,k,v,s){
  return `<div class="kpi ${tone}"><div class="ki">${svgIcon(icon)}</div>
    <div class="kk">${k}</div><div class="kv">${v}</div><div class="ks">${s}</div></div>`;
}
/* Value of fuel sitting in the tanks, at the current purchase rate. */
function stockValue(){return S.tanks.reduce((a,t)=>a+num(t.stock)*num(prod(t.product).buy),0);}

/* Part-to-whole: donut with direct labels on every slice plus a valued legend. */
function chartDonut(items,unit){
  const total=items.reduce((a,b)=>a+b.value,0);
  if(!total)return '<div class="empty">Nothing sold on this date.</div>';
  const R=52,r=32,CX=60,CY=60,GAP=0.022;
  let a0=-Math.PI/2, arcs='';
  items.forEach(it=>{
    const frac=it.value/total, a1=a0+frac*Math.PI*2;
    const s=a0+GAP/2, e=Math.max(s+0.001,a1-GAP/2), large=(e-s)>Math.PI?1:0;
    const p=(rad,ang)=>[CX+rad*Math.cos(ang),CY+rad*Math.sin(ang)];
    if(frac>0.995){ arcs+=`<circle cx="${CX}" cy="${CY}" r="${(R+r)/2}" fill="none" stroke-width="${R-r}" style="stroke:${it.color}"/>`; }
    else{
      const[x1,y1]=p(R,s),[x2,y2]=p(R,e),[x3,y3]=p(r,e),[x4,y4]=p(r,s);
      arcs+=`<path d="M${x1} ${y1}A${R} ${R} 0 ${large} 1 ${x2} ${y2}L${x3} ${y3}A${r} ${r} 0 ${large} 0 ${x4} ${y4}Z" style="fill:${it.color}"/>`;
    }
    a0=a1;
  });
  return `<svg class="donut" viewBox="0 0 120 120" role="img" aria-label="Share of volume by fuel">
      ${arcs}
      <text x="${CX}" y="${CY-2}" text-anchor="middle" style="fill:var(--ink);font-family:var(--fd);font-size:15px;font-weight:700">${nf(total,0)}</text>
      <text x="${CX}" y="${CY+11}" text-anchor="middle" style="fill:var(--ink-3);font-family:var(--fb);font-size:8px">${unit==='L'?'litres':'total'}</text>
    </svg>
    <div class="dlegend">${items.map(it=>`<div class="dlrow"><i class="dot" style="background:${it.color}"></i>
      <span>${esc(it.label)}</span><i>${Math.round(it.value/total*100)}%</i><b>${nf(it.value,0)}${unit==='L'?' L':''}</b></div>`).join('')}</div>`;
}
/* A tank holds nothing less than nothing. A negative book figure is arithmetic,
   not fuel: it means the meters have recorded more litres out than the book
   ever had in, and showing "−5,056 L" states a quantity that cannot exist.
   The figure shown is floored at zero and the shortfall is named underneath as
   what it actually is — a measurement to settle with a dip. */
const stockOf=t=>Math.max(0,num(t.stock));
const oversoldBy=t=>Math.max(0,-num(t.stock));
function tankCard(t){
  const p=prod(t.product), have=stockOf(t), over=oversoldBy(t);
  const pct=Math.max(0,Math.min(100,(have/Math.max(1,num(t.capacity)))*100));
  const empty=have<=0;
  const low=!empty&&have<=num(t.min);
  const sold=soldToday(S.date,t.id), rec=recvToday(S.date,t.id);
  const avg=avgDaily(t.id); const dos=avg>0?(have/avg):null;
  return `<div class="tank">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
      <span class="chip"><i class="dot" style="background:${pcol(t.product)}"></i>${esc(t.name)} · ${esc(p.short)}</span>
      ${empty?'<span class="pill no">empty</span>'
        :low?'<span class="pill no">low</span>'
        :(dos!==null&&dos<2?'<span class="pill wr">'+dos.toFixed(1)+'d</span>':'')}
    </div>
    <div class="gauge"><div class="gfill" style="width:${pct}%;background:${pcol(t.product)}"></div>
      <div class="gmark" style="left:${Math.min(100,(num(t.min)/Math.max(1,num(t.capacity)))*100)}%" title="Reorder level"></div></div>
    <div class="kv"><span>Book stock</span><span>${nf(have,0)} L <span style="color:var(--ink-3)">/ ${nf(t.capacity,0)}</span></span></div>
    ${over?`<div class="tankwarn">Meters have recorded ${nf(over,0)} L more than this tank held. Record a dip to
      set the true figure, or a decantation if a delivery was missed.</div>`:''}
    <div class="kv"><span>Received today</span><span>${rec?'+'+nf(rec,0)+' L':'—'}</span></div>
    ${addedToday(S.date,t.id)?`<div class="kv"><span>Added today</span><span>+${nf(addedToday(S.date,t.id),0)} L</span></div>`:''}
    <div class="kv"><span>Sold today</span><span>${sold?'−'+nf(sold,2)+' L':'—'}</span></div>
    <div class="kv"><span>Cover at 7-day avg</span><span>${dos===null?'—':dos.toFixed(1)+' days'}</span></div>
  </div>`;
}
function avgDaily(tankId){
  const ds=lastNDays(7).filter(d=>d.hasData); if(!ds.length)return 0;
  let q=0; ds.forEach(d=>q+=soldToday(d.date,tankId)); return q/ds.length;
}
function lastNDays(n){
  const out=[];
  for(let i=n-1;i>=0;i--){
    const date=shiftDate(S.date,-i), d=S.days[date];
    const t=d?dayTotals(date):null;
    out.push({date,hasData:!!(t&&t.qty),byProd:t?t.byProd:{},value:t?t.fuel:0,qty:t?t.qty:0});
  }
  return out;
}

/* ---------------- chart ---------------- */
function chartStacked(days){
  const prods=S.config.products.filter(p=>!p.archived||days.some(d=>d.byProd[p.id]?.qty)), W=Math.max(520,days.length*46), H=210, PL=54, PR=12, PT=14, PB=30;
  const val=d=>prods.map(p=>S.chartMode==='value'?(d.byProd[p.id]?.amount||0):(d.byProd[p.id]?.qty||0));
  const tot=days.map(d=>val(d).reduce((a,b)=>a+b,0));
  const max=Math.max(1,...tot), step=niceStep(max), top=Math.ceil(max/step)*step;
  const iw=W-PL-PR, ih=H-PT-PB, bw=Math.min(30,iw/days.length*0.62);
  const x=i=>PL+iw*((i+0.5)/days.length), y=v=>PT+ih-(v/top)*ih;
  let ticks=''; for(let v=0;v<=top+1e-6;v+=step){const yy=y(v);
    ticks+=`<line x1="${PL}" x2="${W-PR}" y1="${yy}" y2="${yy}" stroke="var(--line)" stroke-width="1"/>
      <text x="${PL-8}" y="${yy+3.5}" text-anchor="end" style="fill:var(--ink-3);font-family:var(--fm);font-size:var(--lbl,8px)">${S.chartMode==='value'?compact(v):nf(v,0)}</text>`;}
  let bars='';
  days.forEach((d,i)=>{
    const vs=val(d); let acc=0;
    vs.forEach((v,pi)=>{
      if(v<=0)return;
      const y1=y(acc+v), y0=y(acc), h=Math.max(1,y0-y1-2);
      const topSeg=vs.slice(pi+1).every(z=>z<=0);
      bars+=`<rect x="${x(i)-bw/2}" y="${y1}" width="${bw}" height="${h}" rx="${topSeg?3:0}" style="fill:${pcol(prods[pi].id)}"></rect>`;
      acc+=v;
    });
    bars+=`<rect class="hit" x="${x(i)-iw/days.length/2}" y="${PT}" width="${iw/days.length}" height="${ih}" fill="transparent" data-i="${i}"></rect>`;
    if(days.length<=16||i%2===0)
      bars+=`<text x="${x(i)}" y="${H-10}" text-anchor="middle" style="fill:var(--ink-3);font-family:var(--fm);font-size:var(--lbl,8px)">${dshort(d.date)}</text>`;
  });
  const data=days.map(d=>({date:d.date,vals:val(d)}));
  window.__chart={data,prods:prods.map(p=>p.short),mode:S.chartMode};
  return `<div class="chartwrap"><svg class="chart" id="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily fuel sales, last ${days.length} days">
    ${ticks}<line x1="${PL}" x2="${W-PR}" y1="${PT+ih}" y2="${PT+ih}" stroke="var(--line-2)" stroke-width="1"/>${bars}
  </svg></div>
  <div class="legend">${prods.map(p=>`<span class="chip"><i class="dot" style="background:${pcol(p.id)}"></i>${esc(p.short)}</span>`).join('')}</div>`;
}
/* The chart is drawn in its own coordinate system and then stretched to fill
   the panel, so a label written as 10px came out at 19 on a wide screen —
   which is why the dates and the rupee scale looked oversized. The size is
   given in chart units, so it must be divided by however much the chart was
   stretched for the text to land at the size asked for on the glass.
   LABEL_PX is that size, in real screen pixels. */
const LABEL_PX=11;
function fitChartLabels(){
  const svg=$('#trend'); if(!svg)return;
  const box=svg.viewBox&&svg.viewBox.baseVal;
  const drawn=svg.getBoundingClientRect().width;
  if(!box||!box.width||!drawn)return;
  const scale=drawn/box.width;
  svg.style.setProperty('--lbl',(LABEL_PX/scale).toFixed(2)+'px');
}
/* Stretching changes with the window, so the size is worked out again when it
   does. Nothing is re-rendered — only the one custom property moves. */
let fitPending=0;
window.addEventListener('resize',()=>{
  clearTimeout(fitPending);
  fitPending=setTimeout(fitChartLabels,120);
});

function niceStep(max){const raw=max/4,mag=Math.pow(10,Math.floor(Math.log10(raw)||0)),n=raw/mag;return (n<=1?1:n<=2?2:n<=5?5:10)*mag;}
function compact(v){return v>=1e7?'₹'+(v/1e7).toFixed(1)+'cr':v>=1e5?'₹'+(v/1e5).toFixed(1)+'L':v>=1000?'₹'+Math.round(v/1000)+'k':'₹'+Math.round(v);}

/* ---------------- shift entry ---------------- */
function vShift(){
  const day=getDay(S.date); const nm=S.shift;
  if(!day.shifts[nm])day.shifts[nm]=blankShift();
  const sh=day.shifts[nm], t=shiftTotals(day,nm);
  /* A closed shift has been signed and handed over: an operator can read it
     but not change it (C-1). Nor can anyone enter a shift for a future date,
     or an operator for a date outside today and yesterday. */
  const lockReason=sh.closed&&!repo.canConfigure()
    ?'This shift is closed and handed over'+(sh.closedAt?' (at '+esc(sh.closedAt)+')':'')+'. Only the owner or a manager can change it.'
    :readOnlyReason();
  const ro=!!lockReason, dis=ro?' disabled':'';
  return `
  <div class="panel${ro?' ro':''}">
    <div class="ph">
      <h2>Shift entry</h2><span class="hint">${dmy(S.date)}</span><span class="spacer"></span>
      ${S.config.shifts.map(x=>`<button class="tb" data-act="setshift" data-shift="${esc(x)}" style="${x===nm?'border-color:var(--accent);color:var(--accent)':''}">${esc(x)}</button>`).join('')}
    </div>
    <div class="pb">
      ${ro?`<div class="banner warn" id="shiftLock"><b>Read only.</b> ${lockReason}</div>`:''}
      <div class="fr" style="max-width:560px">
        <label class="f"><span>Operator / cashier</span><input type="text" id="f_operator" value="${esc(sh.operator||'')}" placeholder="Name on the shift sheet"${dis}></label>
        <label class="f"><span>Status</span><select id="f_closed"${dis}><option value="0"${!sh.closed?' selected':''}>Draft</option><option value="1"${sh.closed?' selected':''}>Closed &amp; handed over</option></select></label>
      </div>

      <div class="sectitle">Nozzle meter readings</div>
      ${(()=>{const dry=S.date===today()?emptyTanksInUse():[];
        return dry.length?`<div class="banner bad" id="dryWarn">
          <b>${dry.map(t=>esc(t.name)).join(', ')} ${dry.length>1?'are':'is'} empty.</b>
          Readings on ${dry.length>1?'their':'its'} nozzles cannot be saved until a decantation is recorded —
          or a dip, if the book figure is the thing that is wrong.
        </div>`:'';})()}
      <div class="tw"><table id="nozTable">
        <thead><tr><th>Nozzle</th><th>Product</th><th class="r">Opening</th><th class="r">Closing</th><th class="r">Test (L)</th><th class="r">Rollover (L)</th><th class="r">Sold (L)</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead>
        <tbody>${t.lines.map(l=>`<tr data-noz="${esc(l.noz.id)}">
          <td><b>${esc(l.noz.name)}</b>${l.noz.archived?' <span class="chip" title="This nozzle has been retired. Its past readings stay on the books.">retired</span>':''}</td>
          <td><span class="chip"><i class="dot" style="background:${pcol(l.noz.product)}"></i>${esc(prod(l.noz.product).short)}</span></td>
          <td class="r"><input class="mono r" type="number" step="0.01" data-fld="open" value="${l.open||''}" style="text-align:right"${S.openUnlocked?'':' readonly tabindex="-1"'} title="${S.openUnlocked?'Unlocked. Correct this only if the meter was reset or swapped.':'Carried from the previous shift\'s closing. An owner or manager can unlock it if a meter was reset or swapped.'}"></td>
          <td class="r"><input class="mono r" type="number" step="0.01" min="0" inputmode="decimal" data-fld="close" value="${l.close||''}" style="text-align:right" placeholder="totalizer"${dis}></td>
          <td class="r"><input class="mono r" type="number" step="0.01" min="0" inputmode="decimal" data-fld="test" value="${l.test||''}" style="text-align:right" placeholder="0"${dis}></td>
          <td class="r"><input class="mono r" type="number" step="1" min="0" inputmode="numeric" data-fld="roll" value="${l.rollover||''}" style="text-align:right" placeholder="0" title="Only when the totalizer wrapped past all nines. Use the Check readings button to fill this in."${dis}></td>
          <td class="r num" data-out="qty">${nf(l.qty,2)}</td>
          <td class="r num" style="color:var(--ink-3)">${nf(l.rate,2)}</td>
          <td class="r num" data-out="amt">${money(l.amount)}</td></tr>`).join('')}
          <tr class="totalrow"><td colspan="6">Total</td><td class="r num" id="tQty">${nf(t.qty,2)}</td><td></td><td class="r num" id="tAmt">${money(t.fuel)}</td></tr>
        </tbody></table></div>
      <div class="setupnote" id="nozWarn">Opening is carried from the previous shift's closing and cannot be typed over — that is what stops a meter being walked backwards. Test litres are returned to the tank and are not billed. Rollover stays 0 unless the totalizer wrapped past all nines; if a closing is below its opening the app will offer to record the wrap for you.</div>
      ${repo.canConfigure()&&!ro?`<div style="margin-top:8px">
        <button class="btn ghost sm" data-act="unlockopen">${S.openUnlocked?'Lock opening readings':'Correct an opening reading'}</button>
        ${S.openUnlocked?'<span class="hint" style="margin-left:8px">Openings are editable until you save or leave this shift.</span>':''}
      </div>`:''}
      ${sh.closed&&sh.ratesAtClose?`<div class="setupnote">Valued at the rates this shift was closed at. Later rate revisions do not restate it.</div>`:''}

      <div class="sectitle">Credit slips (udhaar)</div>
      <div class="tw"><table><thead><tr><th>Customer</th><th>Vehicle</th><th>Slip no.</th><th class="r">Litres</th><th class="r">Amount</th><th></th></tr></thead>
        <tbody id="creditRows">${(sh.credit||[]).map(c=>{const cu=cust(c.cust);return `<tr>
          <td>${esc(cu?cu.name:'Deleted account')}</td><td>${esc(c.vehicle||'—')}</td><td class="num">${esc(c.slip||'—')}</td>
          <td class="r num">${c.qty?nf(c.qty,2):'—'}</td><td class="r num">${money(c.amount)}</td>
          <td class="r">${ro?'':`<button class="x" data-act="delcredit" data-id="${esc(c.id)}" title="Remove slip">✕</button>`}</td></tr>`;}).join('')
          ||'<tr><td colspan="6" class="empty">No credit sales in this shift.</td></tr>'}
        </tbody></table></div>
      ${(day.unassignedCredit||[]).length?`<div class="setupnote" style="border-color:var(--wrn,#caa)">
        <b>${plural(day.unassignedCredit.length,'slip')} on this day belongs to no shift</b> — the shift it was entered in was cleared.
        ${money(strayCredit(day))} is still owed and is counted in the day's credit.
        <div class="tw" style="margin-top:8px"><table><thead><tr><th>Customer</th><th>Slip no.</th><th class="r">Amount</th><th></th></tr></thead>
        <tbody>${day.unassignedCredit.map(c=>{const cu=cust(c.cust);return `<tr>
          <td>${esc(cu?cu.name:'Deleted account')}</td><td class="num">${esc(c.slip||'—')}</td>
          <td class="r num">${money(c.amount)}</td>
          <td class="r"><button class="x" data-act="delcredit" data-id="${esc(c.id)}" title="Remove slip">✕</button></td></tr>`;}).join('')}
        </tbody></table></div></div>`:''}
      ${ro?'':S.customers.length?`<div class="fr" style="margin-top:10px">
        <label class="f"><span>Customer</span><select id="cr_cust">${S.customers.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></label>
        <label class="f"><span>Product</span><select id="cr_prod">${activeProducts().map(p=>`<option value="${esc(p.id)}">${esc(p.short)}</option>`).join('')}</select></label>
        <label class="f"><span>Litres</span><input type="number" step="0.01" id="cr_qty" placeholder="0.00"></label>
        <label class="f"><span>Amount ₹</span><input type="number" step="0.01" id="cr_amt" placeholder="auto"></label>
        <label class="f"><span>Slip no.</span><input type="text" id="cr_slip" placeholder="e.g. 1284"></label>
        <button class="btn" data-act="addcredit">Add slip</button></div>`
        :`<div class="setupnote">Add credit customers under the Credit tab first.</div>`}

      <div class="sectitle">Collections &amp; other sales</div>
      <div class="fr" style="max-width:820px">
        <label class="f"><span>Cash ₹</span><input type="number" step="0.01" min="0" inputmode="decimal" id="f_cash" value="${sh.cash||''}" placeholder="0"${dis}></label>
        <label class="f"><span>Card ₹</span><input type="number" step="0.01" min="0" inputmode="decimal" id="f_card" value="${sh.card||''}" placeholder="0"${dis}></label>
        <label class="f"><span>UPI ₹</span><input type="number" step="0.01" min="0" inputmode="decimal" id="f_upi" value="${sh.upi||''}" placeholder="0"${dis}></label>
        <label class="f"><span>Bank transfer ₹</span><input type="number" step="0.01" min="0" inputmode="decimal" id="f_bank" value="${sh.bank||''}" placeholder="0"${dis}></label>
        <label class="f"><span>Lube / other sale ₹</span><input type="number" step="0.01" min="0" id="f_other" value="${sh.other?.amount||''}" placeholder="0"${dis}></label>
        <label class="f"><span>Cost of that ₹</span><input type="number" step="0.01" min="0" id="f_othercost" value="${sh.other?.cost||''}" placeholder="0"${dis}></label>
      </div>

      <div class="meter" style="margin-top:14px">
        <div class="m"><b>Due</b><span id="mDue">${money(t.due)}</span></div>
        <div class="m"><b>Collected</b><span id="mRecv" title="Cash, card, UPI and bank transfer. Credit slips are counted separately.">${money(t.collected)}</span></div>
        <div class="m"><b>Credit</b><span class="d" id="mCredit">${money(t.credit)}</span></div>
        <div class="m"><b>Accounted</b><span id="mAcct" title="Collected plus credit slips — this is what has to match the amount due.">${money(t.accounted)}</span></div>
        <div class="m" style="margin-left:auto"><b>Short / excess</b><span id="mDiff" style="color:${Math.abs(t.diff)<1?'var(--display-ink)':(t.diff<0?'#FF7A7A':'#7BE0A8')}">${t.diff>=0?'+':'−'}₹${nf(Math.abs(t.diff),2)}</span></div>
      </div>

      <div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap">
        ${ro?(sh.closed?`<button class="btn ghost" data-act="shiftreport" data-shift="${esc(nm)}">View closing report</button>`:''):`
        <button class="btn" data-act="saveshift">Save shift</button>
        <button class="btn ghost" data-act="saveshift" data-close="1">Save &amp; close shift</button>
        ${day.shifts[nm]&&(t.qty||t.accounted)
          ?'<button class="btn ghost" data-act="clearshift" style="margin-left:auto">Clear this shift</button>':''}`}
      </div>
    </div>
  </div>`;
}

/* ---------------- stock ---------------- */
function vStock(){
  const day=getDay(S.date);
  const tankOpts=S.tanks.map(t=>`<option value="${esc(t.id)}">${esc(t.name)} · ${esc(prod(t.product).short)}</option>`).join('');
  const adds=day.additions||[];
  return `
  <div class="panel">
    <div class="ph"><h2>Tanks</h2><span class="hint">${dmy(S.date)}</span></div>
    <div class="pb"><div class="tanks">${S.tanks.map(tankCard).join('')||'<div class="empty">No tanks yet — add them in Setup.</div>'}</div></div>
  </div>

  <div class="panel">
    <div class="ph"><h2>Decantation</h2><span class="hint">tanker receipt with invoice</span></div>
    <div class="pb">
      <div class="fr">
        <label class="f"><span>Tank</span><select id="rc_tank">${tankOpts}</select></label>
        <label class="f"><span>Quantity (L) <b class="req" title="Required">*</b></span><input type="number" step="1" min="1" id="rc_qty" required placeholder="e.g. 12000"></label>
        <label class="f"><span>Rate ₹/L <b class="req" title="Required">*</b></span><input type="number" step="0.01" min="0.01" id="rc_rate" required placeholder="invoice rate"></label>
        <label class="f"><span>Invoice no.</span><input type="text" id="rc_inv" placeholder="IOC/…"></label>
        <label class="f"><span>Tanker no.</span><input type="text" id="rc_truck" placeholder="TN 45 K …"></label>
        <button class="btn" data-act="addreceipt">Add receipt</button>
      </div>
      <div class="setupnote">The invoice rate becomes the product's purchase cost for margin from this date on.</div>
      <div class="tw boxed"><table>
        <thead><tr><th>Tank</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Value</th><th>Invoice</th><th></th></tr></thead>
        <tbody>${(day.receipts||[]).map(r=>`<tr>
          <td><span class="chip"><i class="dot" style="background:${pcol(r.product)}"></i>${esc(tank(r.tank)?.name||r.tank)}</span></td>
          <td class="r num">${nf(r.qty,0)} L</td><td class="r num">${nf(r.rate,2)}</td><td class="r num">${money(num(r.qty)*num(r.rate))}</td>
          <td>${esc(r.invoice||'—')}<div class="sub">${esc(r.truck||'')}</div></td>
          <td class="r"><button class="x" data-act="delreceipt" data-id="${esc(r.id)}" title="Remove">✕</button></td></tr>`).join('')
          ||'<tr><td colspan="6" class="empty">No decantation recorded on this date.</td></tr>'}
        </tbody></table></div>
    </div>
  </div>

  <div class="grid g2" style="margin-top:16px">
    <div class="panel" style="margin:0">
      <div class="ph"><h2>Dip reading</h2><span class="hint">physical vs book</span></div>
      <div class="pb">
        <div class="fr">
          <label class="f"><span>Tank</span><select id="dp_tank">${S.tanks.map(t=>`<option value="${esc(t.id)}">${esc(t.name)} · ${esc(prod(t.product).short)}</option>`).join('')}</select></label>
          <label class="f"><span>Dip stock (L) <b class="req" title="Required">*</b></span><input type="number" step="1" min="0" id="dp_qty" required placeholder="from dip chart"></label>
          <button class="btn" data-act="adddip">Record dip</button>
        </div>
        <div class="setupnote">Recording a dip sets book stock to the measured quantity and logs the difference as gain or loss.
          ${repo.migrationChecked&&repo.migrationChecked()&&!repo.migrationReady()
            ? `<b style="color:#C0392B">Deleting one removes the record but will NOT put the stock back</b> on this
               database — the update that does it has not been applied, so a deleted dip leaves the tank where the dip
               set it. Until then, correct a wrong dip by recording another one with the right figure.`
            : `<b>Deleting one means it was entered by mistake</b>, so the stock goes back to where it stood before it —
               keeping any sales and decantation since. If you measured again and got a different figure, do not delete:
               record another dip, and the newer one decides the stock. Deleting an older dip that a newer one has
               already overwritten changes nothing.`}</div>
        <div class="tw boxed"><table>
          <thead><tr><th>Tank</th><th class="r">Book</th><th class="r">Dip</th><th class="r">Variation</th><th class="r">Valued</th><th></th></tr></thead>
          <tbody>${(day.dips||[]).map(d=>{const v=num(d.dip)-num(d.book);return `<tr>
            <td><span class="chip"><i class="dot" style="background:${pcol(d.product)}"></i>${esc(tank(d.tank)?.name||d.tank)}</span></td>
            <td class="r num">${nf(d.book,0)}</td><td class="r num">${nf(d.dip,0)}</td>
            <td class="r num ${v>=0?'pos':'neg'}">${v>=0?'+':'−'}${nf(Math.abs(v),0)} L</td>
            <td class="r num ${v>=0?'pos':'neg'}">${money(v*(day.rates[d.product]?.buy||0))}</td>
            <td class="r"><button class="x" data-act="deldip" data-id="${esc(d.id)}" title="Remove">✕</button></td></tr>`;}).join('')
            ||'<tr><td colspan="6" class="empty">No dip recorded on this date.</td></tr>'}
          </tbody></table></div>
      </div>
    </div>

    <div class="panel" style="margin:0" id="addStockPanel">
      <div class="ph"><h2>Add stock</h2><span class="hint">litres put into a tank</span></div>
      <div class="pb">
        <div class="fr">
          <label class="f"><span>Tank</span><select id="as_tank">${tankOpts}</select></label>
          <label class="f"><span>Litres to add <b class="req" title="Required">*</b></span><input type="number" step="1" min="1" id="as_qty" required placeholder="e.g. 1000"></label>
          <button class="btn" data-act="addstock">Add stock</button>
        </div>
        <label class="f" style="margin-top:11px"><span>Note</span><input type="text" id="as_note" maxlength="80" placeholder="optional — e.g. transfer from barrel"></label>
        <div class="preview" id="as_preview" hidden></div>
        <div class="setupnote">Adds to book stock: a tank at 2,400 L with 1,000 L added stands at 3,400 L.
          No invoice, rate or purchase is recorded, so sales, margin and P&amp;L do not change.
          For a tanker load with an invoice use <b>Decantation</b>; to set the measured figure use <b>Dip reading</b>.</div>
        <div class="tw boxed"><table id="addTable">
          <thead><tr><th>Tank</th><th class="r">Before</th><th class="r">Added</th><th class="r">After</th><th>Note</th><th></th></tr></thead>
          <tbody>${adds.map(a=>`<tr>
            <td><span class="chip"><i class="dot" style="background:${pcol(a.product)}"></i>${esc(tank(a.tank)?.name||'Tank')}</span><div class="sub">${esc(a.time)}</div></td>
            <td class="r num">${nf(a.before,0)}</td><td class="r num pos">+${nf(a.qty,0)} L</td><td class="r num">${nf(a.after,0)}</td>
            <td>${esc(a.note||'—')}</td>
            <td class="r"><button class="x" data-act="deladd" data-id="${esc(a.id)}" title="Remove">✕</button></td></tr>`).join('')
            ||'<tr><td colspan="6" class="empty">No stock added on this date.</td></tr>'}
          </tbody></table></div>
      </div>
    </div>
  </div>`;
}

/* ---------------- lubricant oils (Dec 2026) ----------------
   Packed oils sold over the counter, counted in pieces and kept apart from
   fuel: nothing here touches tanks, shifts, the cash book or the P&L. A credit
   bill goes on the customer's ledger like any other credit sale. Prices and
   stock are checked by the database (supabase/fixes_dec.sql). */
const OIL_MODES=['Cash','UPI','Card','Credit'];
const STD_OILS=['2T Oil','20/40 - 5 Lit','20/40 - 1 Lit','20/40 - 1/2 Lit','Racer - 2.5 Lit','Racer - 20 ml',
  'Racer - 40 ml','Racer 4 - 1 Lit','Racer 4 - 900 ml','Milcy - 5 Lit','Milcy - 1 Lit','Gear Oil - 5 Lit',
  'Gear Oil - 1/2 Lit','Brake Oil - 1/2 Lit','Cool-Guard','Hydraulic Oil','Skutex','Acid','Distilled Water',
  'Grease 1/2 Kg','Waste','Steering Oil 1/2 Lit','Wet Brake Oil - 5 Lit','AFT - 5 Lit','ATF - 1/2 Lit',
  'Neo Syn','D Plus 100 ml','P Plus 200 ml','DOT 4 - 1/2 Lit','AD-Blue - 5 Lit','AD-Blue - 20 Lit'];
const oilList=()=>Array.isArray(S.oils)?S.oils:[];
const oilOf=id=>oilList().find(o=>o.id===id)||null;
function ensureOils(){
  if(S.oils!==undefined)return;
  S.oils='loading';
  repo.loadOils().then(o=>{S.oils=o===null?'missing':o;render();})
    .catch(e=>{S.oils='error';S.oilErr=e.message||'Could not load the oils.';render();});
}
function ensureOilSales(){
  if(S.oilSales&&S.oilSales.date===S.date)return;
  const d=S.date; S.oilSales={date:d,list:null};
  repo.loadOilSales(d).then(l=>{ if(S.oilSales&&S.oilSales.date===d){S.oilSales.list=l;render();} })
    .catch(e=>{ if(S.oilSales&&S.oilSales.date===d){S.oilSales.list=[];toast(e.message||'Could not load the bills.');} });
}
async function reloadOils(){
  const o=await repo.loadOils(); S.oils=o===null?'missing':o; S.oilSales=null; S.oilBuys=null;
}
function oilState(){
  if(S.oils==='loading'||S.oils===undefined)return '<div class="empty">Loading the oils…</div>';
  if(S.oils==='missing')return `<div class="pb"><div class="banner warn" style="margin:0"><b>Oil sales need the December update.</b>
    ${repo.canConfigure()?'Ask your BunkSoft administrator to run <code>supabase/fixes_dec.sql</code> in the Supabase SQL editor, then reload this page.'
      :'Tell the owner so they can have it applied.'}</div></div>`;
  if(S.oils==='error')return `<div class="empty">${esc(S.oilErr||'Could not load the oils.')}</div>`;
  return '';
}
const cartLines=()=>Object.entries(S.oilCart||{}).map(([id,q])=>{const o=oilOf(id);return o?{o,q,amt:q*num(o.price)}:null;}).filter(Boolean);
const cartTotal=()=>cartLines().reduce((a,l)=>a+l.amt,0);
const cartCount=()=>cartLines().reduce((a,l)=>a+l.q,0);

function vOil(){
  ensureOils(); ensureOilSales();
  const state=oilState();
  if(state)return `<div class="panel"><div class="ph"><h2>Oil sales</h2><span class="hint">${dmy(S.date)}</span></div>${state}</div>`;
  const oils=oilList(), sales=S.oilSales?.list, live=(sales||[]).filter(x=>!x.voided);
  const view=S.oilView||'products', lines=cartLines(), total=cartTotal();
  const out=oils.filter(o=>num(o.stock)<=0).length;
  const low=oils.filter(o=>num(o.stock)>0&&num(o.min)>0&&num(o.stock)<=num(o.min)).length;
  const q=(S.oilQuery||'').toLowerCase();
  const prodRows=oils.map(o=>{
    const st=num(o.stock), noPrice=!(num(o.price)>0), inCart=(S.oilCart||{})[o.id]||0;
    const hide=q&&!(o.name+' '+o.sku).toLowerCase().includes(q);
    return `<tr data-oilrow="${esc(o.id)}" data-name="${esc((o.name+' '+o.sku).toLowerCase())}"${hide?' hidden':''}>
      <td><div class="pname">${esc(o.name)}</div><div class="sub">SKU ${esc(o.sku)}${num(o.gst)?' · GST '+nf(o.gst,0)+'%':''}</div></td>
      <td class="r num">${noPrice?'<span class="sub">no price</span>':money2(o.price)}</td>
      <td class="r">${st<=0?'<span class="pill no">Out of stock</span>'
        :`<span class="num">${nf(st,0)}</span>${num(o.min)>0&&st<=num(o.min)?' <span class="pill wr">low</span>':''}`}</td>
      <td class="r">${st<=0||noPrice?'':`<div class="addcell">
          <input type="number" min="1" step="1" value="1" class="qtyin" data-oq="${esc(o.id)}" aria-label="Quantity of ${esc(o.name)}">
          <button class="btn sm" data-act="oiladd" data-id="${esc(o.id)}">${inCart?'Add more':'Add to cart'}</button></div>`}
        ${noPrice&&st>0?'<span class="sub">Set its price in Settings</span>':''}</td></tr>`;}).join('');
  const billRows=(sales||[]).map(x=>`<tr class="${x.voided?'voided':''}">
      <td class="num">#${x.bill}</td><td class="num">${esc(x.time)}</td>
      <td>${esc(x.name||'Walk-in')}${x.phone?`<div class="sub">${esc(x.phone)}</div>`:''}</td>
      <td style="color:var(--ink-2)">${esc(x.items.map(i=>nf(i.qty,0)+' × '+i.name).join(', '))}</td>
      <td><span class="pill ${x.mode==='Credit'?'wr':''}">${esc(x.mode)}</span>${x.voided?' <span class="pill no">cancelled</span>':''}</td>
      <td class="r num">${money2(x.grand)}</td>
      <td class="r nowrap"><button class="btn ghost sm" data-act="oilbill" data-id="${esc(x.id)}">View</button>
        ${x.voided?'':`<button class="x" data-act="voidoil" data-id="${esc(x.id)}" title="Cancel this bill">✕</button>`}</td></tr>`).join('');
  const byMode=OIL_MODES.map(m=>[m,live.filter(x=>x.mode===m).reduce((a,x)=>a+x.grand,0)]);
  return `
  <div class="stats">
    ${stat('Oil sales',money(live.reduce((a,x)=>a+x.grand,0)),dmy(S.date),'pos')}
    ${stat('Bills',String(live.length),sales===null?'loading…':plural(live.length,'bill')+' today')}
    ${stat('Pieces sold',nf(live.reduce((a,x)=>a+x.items.reduce((b,i)=>b+num(i.qty),0),0),0),'across all bills')}
    ${stat('Out of stock',String(out),low?low+' running low':'of '+plural(oils.length,'oil'),out?'neg':'')}
  </div>
  <div class="grid g23 oilgrid" style="margin-top:16px">
    <div class="panel" style="margin:0">
      <div class="ph"><h2>Lubricant oils</h2>
        <div class="seg" role="tablist">
          <button role="tab" data-act="oilview" data-v="products" aria-selected="${view==='products'}">Products</button>
          <button role="tab" data-act="oilview" data-v="bills" aria-selected="${view==='bills'}">Bills <span class="cnt">${(sales||[]).length}</span></button>
        </div><span class="spacer"></span>
        ${view==='products'?`<input type="search" id="oilSearch" class="search" placeholder="Search oils…" value="${esc(S.oilQuery||'')}" aria-label="Search oils">`:''}
      </div>
      ${view==='products'
        ? (oils.length?`<div class="tw"><table id="oilTable">
            <thead><tr><th>Product</th><th class="r">Price</th><th class="r">In stock</th><th class="r">Quantity</th></tr></thead>
            <tbody>${prodRows}</tbody></table></div>`
          :`<div class="empty">No oils yet. ${repo.canConfigure()?'Add them under <b>Settings → Lubricant oils</b>.':'Ask the owner to add them in Settings.'}</div>`)
        : `<div class="tw"><table id="billTable">
            <thead><tr><th>Bill</th><th>Time</th><th>Customer</th><th>Items</th><th>Paid by</th><th class="r">Amount</th><th></th></tr></thead>
            <tbody>${sales===null?'<tr><td colspan="7" class="empty">Loading the bills…</td></tr>'
              :billRows||'<tr><td colspan="7" class="empty">No oil bills on this date.</td></tr>'}</tbody>
            ${live.length?`<tfoot><tr class="totalrow"><td colspan="5">${byMode.filter(m=>m[1]).map(m=>esc(m[0])+' '+money(m[1])).join(' · ')}</td>
              <td class="r num">${money2(live.reduce((a,x)=>a+x.grand,0))}</td><td></td></tr></tfoot>`:''}</table></div>`}
    </div>
    <div class="panel cartpanel" style="margin:0">
      <div class="ph"><h2>Cart</h2><span class="pill">${plural(cartCount(),'item')}</span><span class="spacer"></span>
        ${lines.length?'<button class="btn ghost sm" data-act="oilclear">Clear</button>':''}</div>
      <div class="pb">
        ${lines.length?`<div class="cart">${lines.map(l=>`<div class="cline">
            <div class="cname">${esc(l.o.name)}<div class="sub">${money2(l.o.price)} each</div></div>
            <div class="stepper"><button data-act="oildec" data-id="${esc(l.o.id)}" aria-label="One less">−</button>
              <span class="num">${l.q}</span><button data-act="oilinc" data-id="${esc(l.o.id)}" aria-label="One more">+</button></div>
            <div class="camt num">${money2(l.amt)}</div>
            <button class="x" data-act="oilrm" data-id="${esc(l.o.id)}" title="Remove">✕</button></div>`).join('')}</div>
          <div class="ctotal"><span>Total</span><span class="num">${money2(total)}</span></div>
          <button class="btn wide" data-act="oilcheckout">Proceed to checkout</button>`
        :`<div class="empty" style="padding:30px 8px">The cart is empty.<br>Add oils from the list to start a bill.</div>`}
      </div>
    </div>
  </div>`;
}

function oilAdd(id,n){
  const o=oilOf(id); if(!o)return;
  const cart=S.oilCart||(S.oilCart={}), have=cart[id]||0;
  const want=have+n;
  if(!(num(o.price)>0))return toast(o.name+' has no price yet. Set it under Settings → Lubricant oils.');
  if(want>num(o.stock))return toast('Only '+nf(o.stock,0)+' of '+o.name+' in stock'+(have?' — '+have+' already in the cart.':'.'));
  if(want<=0)delete cart[id]; else cart[id]=want;
  render();
}
function openOilCheckout(){
  const lines=cartLines(); if(!lines.length)return toast('The cart is empty.');
  const total=cartTotal();
  const custs=S.customers.slice().sort((a,b)=>a.name.localeCompare(b.name));
  S.modal=wrapModal('Checkout',
    `<div class="fr two">
      <label class="f"><span>Customer name</span><input type="text" id="oc_name" maxlength="60" placeholder="walk-in"></label>
      <label class="f"><span>Customer phone</span><input type="tel" id="oc_phone" maxlength="15" inputmode="tel" placeholder="optional"></label>
      <label class="f"><span>Discount ₹</span><input type="number" id="oc_disc" min="0" step="1" value="0" data-total="${total}"></label>
      <label class="f"><span>Payment mode <b class="req" title="Required">*</b></span><select id="oc_mode">
        <option value="">Select mode</option>${OIL_MODES.map(m=>`<option>${m}</option>`).join('')}</select></label>
      <label class="f span2" id="oc_custwrap" hidden><span>Credit customer <b class="req" title="Required">*</b></span><select id="oc_cust">
        <option value="">Choose the account</option>${custs.map(c=>`<option value="${esc(c.id)}">${esc(c.name)} · due ${money(c.balance)}</option>`).join('')}</select></label>
    </div>
    <div class="tw boxed"><table>
      <thead><tr><th>Product</th><th class="r">Qty</th><th class="r">Price</th><th class="r">Amount</th></tr></thead>
      <tbody>${lines.map(l=>`<tr><td>${esc(l.o.name)}</td><td class="r num">${l.q}</td><td class="r num">${money2(l.o.price)}</td><td class="r num">${money2(l.amt)}</td></tr>`).join('')}</tbody>
    </table></div>
    <div class="sumbox">
      <div><span>Total amount</span><span class="num">${money2(total)}</span></div>
      <div><span>Discount</span><span class="num" id="oc_discv">−${money2(0)}</span></div>
      <div class="grand"><span>Grand total</span><span class="num" id="oc_grand">${money2(total)}</span></div>
    </div>`,
    `<button class="btn ghost" data-act="closemodal">Cancel</button><button class="btn" data-act="oilsubmit">Submit bill</button>`);
  render();
}
function checkoutLive(e){
  if(e.target.id==='oc_mode'){ const w=$('#oc_custwrap'); if(w)w.hidden=e.target.value!=='Credit'; }
  if(e.target.id==='oc_cust'){ const c=cust(e.target.value), n=$('#oc_name'); if(c&&n&&!n.value.trim())n.value=c.name; }
  if(e.target.id==='oc_disc'){
    const t=num(e.target.dataset.total), d=Math.max(0,num(e.target.value));
    const dv=$('#oc_discv'), g=$('#oc_grand');
    if(dv)dv.textContent='−'+money2(Math.min(d,t)); if(g)g.textContent=money2(Math.max(0,t-d));
  }
}
function submitOilBill(){
  const lines=cartLines(); if(!lines.length){S.modal=null;render();return toast('The cart is empty.');}
  const total=cartTotal(), disc=num($('#oc_disc').value), mode=$('#oc_mode').value;
  if(disc<0)return bad('#oc_disc','The discount cannot be negative.');
  if(disc>total)return bad('#oc_disc','The discount cannot be more than the bill, '+money2(total)+'.');
  if(!mode)return bad('#oc_mode','Choose how the customer paid.');
  const custId=mode==='Credit'?$('#oc_cust').value:'';
  if(mode==='Credit'&&!custId)return bad('#oc_cust','Choose the credit account to put this bill on.');
  if(mode==='Credit'){
    const c=cust(custId), after=num(c?.balance)+total-disc;
    if(c&&num(c.limit)>0&&after>num(c.limit)){
      if(!repo.canConfigure())return toast(c.name+' would go over the credit limit of '+money(c.limit)+'. Ask the owner or a manager.');
      if(!confirm(c.name+' would owe '+money(after)+', over the limit of '+money(c.limit)+'.\n\nBill it anyway?'))return;
    }
  }
  const sale={customer_name:$('#oc_name').value.trim(),phone:$('#oc_phone').value.trim(),mode,
    customer_id:custId||null,discount:disc,items:lines.map(l=>({oil_id:l.o.id,qty:l.q}))};
  let res=null;
  return mutate(async()=>{
    res=await repo.recordOilSale(S.date,sale);
    S.oilCart={}; S.modal=null;
    await reloadOils();
  },'').then(ok=>{
    if(!ok||!res)return;
    toast('Bill #'+res.bill_no+' saved · '+money2(res.grand_total));
    S.oilBillOpen=res.id;
    repo.loadOilSales(S.date).then(l=>{ S.oilSales={date:S.date,list:l}; if(S.oilBillOpen===res.id)openOilBill(res.id); });
  });
}
const billOf=id=>(S.oilSales?.list||[]).find(x=>x.id===id)||null;
function openOilBill(id){
  const x=billOf(id); if(!x)return;
  S.modal=()=>`<div class="scrim"><div class="modal" role="dialog" aria-modal="true">
    <div class="ph"><h2>Bill #${x.bill}</h2>${x.voided?'<span class="pill no">cancelled</span>':`<span class="pill ${x.mode==='Credit'?'wr':'ok'}">${esc(x.mode)}</span>`}
      <span class="spacer"></span><button class="x" data-act="closemodal">✕</button></div>
    <div class="pb">
      <div class="kvgrid">
        <div><span>Date</span><b>${dmy(x.day)} · ${esc(x.time)}</b></div>
        <div><span>Customer</span><b>${esc(x.name||'Walk-in')}</b></div>
        ${x.phone?`<div><span>Phone</span><b>${esc(x.phone)}</b></div>`:''}
        <div><span>Paid by</span><b>${esc(x.mode)}</b></div>
      </div>
      <div class="tw boxed"><table>
        <thead><tr><th>Product</th><th class="r">Qty</th><th class="r">Price</th><th class="r">GST</th><th class="r">Amount</th></tr></thead>
        <tbody>${x.items.map(i=>`<tr><td>${esc(i.name)}</td><td class="r num">${nf(i.qty,0)}</td><td class="r num">${money2(i.price)}</td>
          <td class="r num">${nf(num(i.gst),0)}%</td><td class="r num">${money2(i.amount)}</td></tr>`).join('')}</tbody></table></div>
      <div class="sumbox">
        <div><span>Total amount</span><span class="num">${money2(x.total)}</span></div>
        ${x.discount?`<div><span>Discount</span><span class="num">−${money2(x.discount)}</span></div>`:''}
        <div class="grand"><span>Grand total</span><span class="num">${money2(x.grand)}</span></div>
      </div>
      <div class="setupnote">Prices include GST.</div>
    </div>
    <div class="pb mfoot"><button class="btn ghost" data-act="closemodal">Close</button>
      <button class="btn" data-act="oilbillpdf" data-id="${esc(x.id)}">Download PDF</button></div></div></div>`;
  render();
}
async function pdfOilBill(id){
  const x=billOf(id); if(!x)return;
  let lib; try{ lib=await pdfReady(); }catch(e){ return toast('Could not load the PDF library. Check the connection and try again.'); }
  const doc=new lib.jsPDF({unit:'pt',format:'a4'});
  let y=pdfHead(doc,'BILL'+(x.voided?' (CANCELLED)':''),'No. '+x.bill+'   ·   '+dmy(x.day)+' '+x.time);
  const pcs=x.items.reduce((a,i)=>a+num(i.qty),0);
  y=pdfCards(doc,y,[
    {k:'Grand total',v:R2(x.grand),s:x.discount?'after '+R2(x.discount)+' discount':'prices include GST',tint:[228,238,253],ink:BLUE},
    {k:'Items',v:String(pcs),s:plural(x.items.length,'product'),tint:[236,242,251],ink:BLUE},
    {k:'Paid by',v:x.mode,s:x.mode==='Credit'?'on account':'received',tint:x.mode==='Credit'?[253,241,224]:[226,245,236],ink:x.mode==='Credit'?[176,96,0]:[14,122,78]},
    {k:'Bill no.',v:'#'+x.bill,s:dmy(x.day),tint:[236,242,251],ink:BLUE}
  ]);
  y=pdfSec(doc,y,'Customer');
  y=pdfRows(doc,y,[['Name',x.name||'Walk-in'],...(x.phone?[['Phone',x.phone]]:[]),['Payment mode',x.mode]]);
  y=pdfSec(doc,y,'Items');
  y=pdfTable(doc,y,['#','Product','SKU','Qty','Price','GST','Amount'],
    [...x.items.map((i,k)=>[String(k+1),i.name,i.sku||'',nf(i.qty,0),R2(i.price),nf(num(i.gst),0)+'%',R2(i.amount)]),
     [{content:'Total',colSpan:6,styles:{fontStyle:'bold'}},{content:R2(x.total),styles:{fontStyle:'bold'}}]],
    {0:{cellWidth:24},3:{halign:'right',cellWidth:40},4:{halign:'right',cellWidth:70},5:{halign:'right',cellWidth:40},6:{halign:'right',cellWidth:80}});
  y=pdfRows(doc,y,[
    ['Total amount',R2(x.total)],
    ...(x.discount?[['Discount','- '+R2(x.discount)]]:[]),
    ['Grand total',R2(x.grand),true],
    ['Rupees '+inWords(Math.round(x.grand))+' only',''],
    ['Prices include GST.','']
  ]);
  pdfFinish(doc,false,y);
  await savePdf(doc,'bill-'+x.bill+'-'+x.day+'.pdf');
}

/* ---- oil purchase invoices: everything bought on a day is one invoice ---- */
const PUR_DAYS=60;
const purNo=d=>'PUR-'+String(d).replace(/-/g,'');
function ensureOilBuys(){
  const to=S.date, from=shiftDate(S.date,-PUR_DAYS);
  if(S.oilBuys&&S.oilBuys.to===to)return;
  S.oilBuys={from,to,list:undefined};
  repo.loadOilPurchases(from,to).then(l=>{ if(S.oilBuys&&S.oilBuys.to===to){S.oilBuys.list=l;render();} })
    .catch(e=>{ if(S.oilBuys&&S.oilBuys.to===to){S.oilBuys.list=[];toast(e.message||'Could not load the purchases.');} });
}
/* {day, lines:[{...move, o, amt}], pieces, amount} */
function purchaseDays(){
  const by={};
  (S.oilBuys?.list||[]).forEach(m=>{ (by[m.day]=by[m.day]||[]).push({...m,o:oilOf(m.oil)||{name:'(removed oil)',sku:''},amt:num(m.qty)*num(m.rate)}); });
  return Object.keys(by).sort().reverse().map(day=>({day,lines:by[day],
    pieces:by[day].reduce((a,l)=>a+num(l.qty),0),amount:by[day].reduce((a,l)=>a+l.amt,0)}));
}
const purchaseOf=d=>purchaseDays().find(x=>x.day===d)||{day:d,lines:[],pieces:0,amount:0};
function vOilInvoices(){
  ensureOilBuys();
  const list=S.oilBuys?.list;
  if(list===undefined)return '<div class="empty">Loading the invoices…</div>';
  if(list===null)return `<div class="pb"><div class="banner warn" style="margin:0"><b>Purchase invoices need the latest December update.</b>
    Run <code>supabase/fixes_dec.sql</code> again in the Supabase SQL editor, then reload this page.</div></div>`;
  const can=repo.canConfigure(), inv=purchaseOf(S.date), days=purchaseDays().filter(x=>x.day!==S.date);
  const oils=oilList(), first=oils[0];
  return `<div class="pb">
      <div class="invhead">
        <div><div class="invno">${purNo(S.date)}</div><div class="sub">Purchase invoice · ${dmy(S.date)}${S.date===today()?' (today)':''}</div></div>
        <div class="invsum"><div><span>Items</span><b class="num">${inv.lines.length}</b></div><div><span>Pieces</span><b class="num">${nf(inv.pieces,0)}</b></div>
          <div><span>Amount</span><b class="num">${money2(inv.amount)}</b></div></div>
        ${inv.lines.length?`<button class="btn ghost sm" data-act="purpdf" data-day="${esc(S.date)}">Download PDF</button>`:''}
      </div>
      ${can&&oils.length&&S.date<=today()?`<div class="fr" style="margin-top:16px">
        <label class="f" style="flex:2 1 220px"><span>Oil</span><select id="pu_oil">${oils.map(o=>`<option value="${esc(o.id)}" data-rate="${num(o.buy)||''}">${esc(o.name)}</option>`).join('')}</select></label>
        <label class="f"><span>Pieces <b class="req" title="Required">*</b></span><input type="number" id="pu_qty" min="1" step="1" placeholder="e.g. 24"></label>
        <label class="f"><span>Rate ₹ / piece <b class="req" title="Required">*</b></span><input type="number" id="pu_rate" min="0.01" step="0.01" value="${num(first?.buy)||''}" placeholder="purchase rate"></label>
        <label class="f"><span>Supplier bill no.</span><input type="text" id="pu_ref" maxlength="40" placeholder="optional"></label>
        <button class="btn" data-act="addpurchase">Add to invoice</button>
      </div>`:''}
      <div class="tw boxed"><table id="purTable">
        <thead><tr><th>#</th><th>Oil</th><th>Supplier bill</th><th class="r">Pieces</th><th class="r">Rate</th><th class="r">Amount</th><th></th></tr></thead>
        <tbody>${inv.lines.map((l,i)=>`<tr><td class="num">${i+1}</td>
          <td><div class="pname">${esc(l.o.name)}</div><div class="sub">${esc(l.time)}</div></td><td>${esc(l.ref||'—')}</td>
          <td class="r num">${nf(l.qty,0)}</td><td class="r num">${l.rate==null?'—':money2(l.rate)}</td><td class="r num">${money2(l.amt)}</td>
          <td class="r">${can?`<button class="x" data-act="delpurchase" data-id="${esc(l.id)}" title="Take off the invoice">✕</button>`:''}</td></tr>`).join('')
          ||`<tr><td colspan="7" class="empty">Nothing bought on ${dmy(S.date)}.${can?' Add what came in above, or with + Stock on the Oils tab.':''}</td></tr>`}</tbody>
        ${inv.lines.length?`<tfoot><tr class="totalrow"><td colspan="3">Total</td><td class="r num">${nf(inv.pieces,0)}</td><td></td><td class="r num">${money2(inv.amount)}</td><td></td></tr></tfoot>`:''}
      </table></div>
      <div class="setupnote">Everything added on one date goes on that date's invoice; the next day starts a new one. Change the date at the top to see or add to another day.</div>
      <div class="sectitle" style="margin-top:22px">Earlier invoices <span class="sub" style="text-transform:none;letter-spacing:0">· last ${PUR_DAYS} days</span></div>
      <div class="tw boxed" style="margin-top:0"><table id="purList">
        <thead><tr><th>Invoice</th><th>Date</th><th class="r">Items</th><th class="r">Pieces</th><th class="r">Amount</th><th></th></tr></thead>
        <tbody>${days.map(x=>`<tr><td class="num">${purNo(x.day)}</td><td>${dmy(x.day)}</td><td class="r num">${x.lines.length}</td>
          <td class="r num">${nf(x.pieces,0)}</td><td class="r num">${money2(x.amount)}</td>
          <td class="r nowrap"><button class="btn ghost sm" data-act="purview" data-day="${esc(x.day)}">View</button>
            <button class="btn ghost sm" data-act="purpdf" data-day="${esc(x.day)}">PDF</button></td></tr>`).join('')
          ||'<tr><td colspan="6" class="empty">No other purchases in this period.</td></tr>'}</tbody></table></div>
    </div>`;
}
function addPurchase(){
  const id=$('#pu_oil').value, o=oilOf(id); if(!o)return toast('Pick an oil.');
  const q=num($('#pu_qty').value), rate=num($('#pu_rate').value), ref=$('#pu_ref').value.trim();
  if(!(q>0)||q!==Math.floor(q))return bad('#pu_qty','Enter a whole number of pieces, more than zero.');
  if(!(rate>0))return bad('#pu_rate','Enter the purchase rate per piece.');
  return mutate(async()=>{ await repo.addOilStock(id,q,S.date,{rate,ref}); await reloadOils(); },
    nf(q,0)+' × '+o.name+' added to '+purNo(S.date)+'.');
}
function delPurchase(mid){
  const m=(S.oilBuys?.list||[]).find(x=>x.id===mid); if(!m)return;
  const o=oilOf(m.oil);
  if(!confirm('Take '+nf(m.qty,0)+' × '+(o?o.name:'this oil')+' off the invoice?\n\nThe pieces come out of stock too.'))return;
  return mutate(async()=>{ await repo.removeOilStock(mid); await reloadOils(); },'Taken off the invoice.');
}
function openPurchase(day){
  const inv=purchaseOf(day);
  S.modal=()=>`<div class="scrim"><div class="modal wide" role="dialog" aria-modal="true">
    <div class="ph"><h2>${purNo(day)}</h2><span class="hint">Purchase invoice · ${dmy(day)}</span><span class="spacer"></span><button class="x" data-act="closemodal">✕</button></div>
    <div class="pb"><div class="tw boxed" style="margin-top:0"><table>
      <thead><tr><th>#</th><th>Oil</th><th>Supplier bill</th><th class="r">Pieces</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead>
      <tbody>${inv.lines.map((l,i)=>`<tr><td class="num">${i+1}</td><td>${esc(l.o.name)}</td><td>${esc(l.ref||'—')}</td>
        <td class="r num">${nf(l.qty,0)}</td><td class="r num">${l.rate==null?'—':money2(l.rate)}</td><td class="r num">${money2(l.amt)}</td></tr>`).join('')}</tbody>
      <tfoot><tr class="totalrow"><td colspan="3">Total</td><td class="r num">${nf(inv.pieces,0)}</td><td></td><td class="r num">${money2(inv.amount)}</td></tr></tfoot>
    </table></div></div>
    <div class="pb mfoot"><button class="btn ghost" data-act="closemodal">Close</button>
      <button class="btn" data-act="purpdf" data-day="${esc(day)}">Download PDF</button></div></div></div>`;
  render();
}
async function pdfPurchase(day){
  const inv=purchaseOf(day); if(!inv.lines.length)return toast('Nothing was bought on '+dmy(day)+'.');
  let lib; try{ lib=await pdfReady(); }catch(e){ return toast('Could not load the PDF library. Check the connection and try again.'); }
  const doc=new lib.jsPDF({unit:'pt',format:'a4'});
  let y=pdfHead(doc,'PURCHASE INVOICE','No. '+purNo(day)+'   ·   '+dmy(day));
  const refs=[...new Set(inv.lines.map(l=>l.ref).filter(Boolean))];
  y=pdfCards(doc,y,[
    {k:'Amount',v:R2(inv.amount),s:'lubricant oils bought',tint:[228,238,253],ink:BLUE},
    {k:'Items',v:String(inv.lines.length),s:'lines on this invoice',tint:[236,242,251],ink:BLUE},
    {k:'Pieces',v:nf(inv.pieces,0),s:'added to stock',tint:[226,245,236],ink:[14,122,78]},
    {k:'Supplier bills',v:String(refs.length||'—'),s:refs.slice(0,2).join(', ')||'none entered',tint:[236,242,251],ink:BLUE}
  ]);
  y=pdfSec(doc,y,'Items bought');
  y=pdfTable(doc,y,['#','Oil','SKU','Supplier bill','Pieces','Rate','Amount'],
    [...inv.lines.map((l,i)=>[String(i+1),l.o.name,l.o.sku||'',l.ref||'',nf(l.qty,0),l.rate==null?'':R2(l.rate),R2(l.amt)]),
     [{content:'Total',colSpan:4,styles:{fontStyle:'bold'}},{content:nf(inv.pieces,0),styles:{fontStyle:'bold'}},'',
      {content:R2(inv.amount),styles:{fontStyle:'bold'}}]],
    {0:{cellWidth:24},4:{halign:'right',cellWidth:48},5:{halign:'right',cellWidth:70},6:{halign:'right',cellWidth:80}});
  y=pdfRows(doc,y,[['Invoice total',R2(inv.amount),true],['Rupees '+inWords(Math.round(inv.amount))+' only','']]);
  pdfFinish(doc,true,y);
  await savePdf(doc,'purchase-'+purNo(day)+'.pdf');
}

/* Settings → Lubricant oils */
function vOilSettings(){
  ensureOils();
  const state=oilState(), can=repo.canConfigure(), oils=oilList();
  const have=new Set(oils.map(o=>o.name.trim().toLowerCase()));
  const missingStd=STD_OILS.filter(n=>!have.has(n.toLowerCase())).length;
  const dis=can?'':' disabled';
  return `<div class="panel" id="oilSettings">
    <div class="ph"><h2>Lubricant oils</h2>
      ${state?'':`<div class="seg" role="tablist">
        <button role="tab" data-act="oilsetview" data-v="oils" aria-selected="${(S.oilSetView||'oils')==='oils'}">Oils</button>
        <button role="tab" data-act="oilsetview" data-v="invoices" aria-selected="${S.oilSetView==='invoices'}">Invoices</button></div>`}
      <span class="hint">${S.oilSetView==='invoices'?'what was bought, one invoice a day':'2T oil, engine oil, coolant — billed on the Oil Sales page'}</span>
      <span class="spacer"></span>${!state&&can&&S.oilSetView!=='invoices'?'<button class="btn sm" data-act="addoil">Add oil</button>':''}</div>
    ${state||(S.oilSetView==='invoices'?vOilInvoices():'')||`${oils.length?`<div class="pb tight"><div class="tw"><table id="oilSetTable">
      <thead><tr><th>Name</th><th>SKU</th><th class="r">Price ₹</th><th class="r">GST %</th><th class="r">In stock</th><th class="r">Reorder at</th><th></th></tr></thead>
      <tbody>${oils.map(o=>`<tr data-oil="${esc(o.id)}">
        <td><input type="text" data-of="name" value="${esc(o.name)}" maxlength="60" class="w-name"${dis}></td>
        <td><input type="text" data-of="sku" value="${esc(o.sku)}" maxlength="20" class="w-sm"${dis}></td>
        <td class="r"><input type="number" data-of="price" value="${num(o.price)||''}" min="0" step="0.01" placeholder="0.00" class="w-num"${dis}></td>
        <td class="r"><input type="number" data-of="gst" value="${num(o.gst)}" min="0" max="28" step="0.5" class="w-xs"${dis}></td>
        <td class="r num">${num(o.stock)<=0?'<span class="pill no">0</span>':nf(o.stock,0)}</td>
        <td class="r"><input type="number" data-of="min" value="${num(o.min)||''}" min="0" step="1" placeholder="0" class="w-xs"${dis}></td>
        <td class="r nowrap"><button class="btn ghost sm" data-act="oilstock" data-id="${esc(o.id)}">+ Stock</button>
          <button class="x" data-act="deloil" data-id="${esc(o.id)}" title="Remove from the list">✕</button></td></tr>`).join('')}
      </tbody></table></div></div>`:`<div class="empty">No oils yet.</div>`}
      ${can?`<div class="pb actions">${oils.length?'<button class="btn" data-act="saveoils">Save oils</button>':''}
        <button class="btn ghost" data-act="addoil">Add oil</button>
        ${missingStd?`<button class="btn ghost" data-act="stdoils">Add the standard list (${missingStd})</button>`:''}</div>`:''}
      <div class="pb" style="padding-top:0"><div class="setupnote" style="margin:0">Prices include GST. Stock is counted in pieces:
        add it with <b>+ Stock</b>, and every bill takes it down. An oil without a price stays on the list but cannot be billed.</div></div>`}
  </div>`;
}
function openAddOil(){
  if(!repo.canConfigure())return toast('Only the owner or a manager can add oils.');
  S.modal=wrapModal('Add oil',
    `<div class="fr two">
      <label class="f span2"><span>Product name <b class="req" title="Required">*</b></span><input type="text" id="no_name" maxlength="60" placeholder="e.g. 20/40 - 1 Lit"></label>
      <label class="f"><span>SKU</span><input type="text" id="no_sku" maxlength="20" value="OIL"></label>
      <label class="f"><span>Price ₹ (incl. GST)</span><input type="number" id="no_price" min="0" step="0.01" placeholder="e.g. 290"></label>
      <label class="f"><span>GST %</span><input type="number" id="no_gst" min="0" max="28" step="0.5" value="18"></label>
      <label class="f"><span>Opening stock (pieces)</span><input type="number" id="no_stock" min="0" step="1" placeholder="0"></label>
      <label class="f"><span>Reorder at (pieces)</span><input type="number" id="no_min" min="0" step="1" placeholder="optional"></label>
    </div>`,
    `<button class="btn ghost" data-act="closemodal">Cancel</button><button class="btn" data-act="saveoil">Add oil</button>`);
  render();
}
function saveNewOil(){
  const name=$('#no_name').value.trim().replace(/\s+/g,' ');
  if(!name)return bad('#no_name','Enter the product name.');
  if(oilList().some(o=>o.name.trim().toLowerCase()===name.toLowerCase()))return bad('#no_name',name+' is already on the list.');
  const price=num($('#no_price').value), gst=$('#no_gst').value.trim()===''?18:num($('#no_gst').value);
  const stock=num($('#no_stock').value), min=num($('#no_min').value);
  if(price<0)return bad('#no_price','The price cannot be negative.');
  if(gst<0||gst>28)return bad('#no_gst','GST is between 0 and 28%.');
  if(stock<0||stock!==Math.floor(stock))return bad('#no_stock','Opening stock is a whole number of pieces.');
  return mutate(async()=>{
    const r=await repo.saveOil({name,sku:$('#no_sku').value.trim().toUpperCase()||'OIL',price,gst,min,sort:oilList().length+1});
    if(stock>0)await repo.addOilStock(r.id,stock,S.date,{opening:true});
    S.modal=null; await reloadOils();
  },name+' added.');
}
function saveOils(){
  const rows=[...document.querySelectorAll('#oilSetTable tr[data-oil]')];
  const out=[];
  for(const tr of rows){
    const g=f=>tr.querySelector(`[data-of="${f}"]`), o=oilOf(tr.dataset.oil); if(!o)continue;
    const name=g('name').value.trim().replace(/\s+/g,' ');
    if(!name){g('name').classList.add('inval');return toast('Every oil needs a name.');}
    const price=num(g('price').value), gst=num(g('gst').value), min=num(g('min').value);
    if(price<0){g('price').classList.add('inval');return toast(name+': the price cannot be negative.');}
    if(gst<0||gst>28){g('gst').classList.add('inval');return toast(name+': GST is between 0 and 28%.');}
    const sku=g('sku').value.trim().toUpperCase()||'OIL';
    if(name!==o.name||sku!==o.sku||price!==num(o.price)||gst!==num(o.gst)||min!==num(o.min))
      out.push({id:o.id,name,sku,price,gst,min,sort:o.sort});
  }
  const names=rows.map(tr=>tr.querySelector('[data-of="name"]').value.trim().toLowerCase());
  const dup=names.find((n,i)=>names.indexOf(n)!==i); if(dup)return toast('Two oils are called "'+dup+'". Give each its own name.');
  if(!out.length)return toast('Nothing has changed.');
  return mutate(async()=>{ for(const o of out)await repo.saveOil(o); await reloadOils(); },plural(out.length,'oil')+' saved.');
}
function addStdOils(){
  const have=new Set(oilList().map(o=>o.name.trim().toLowerCase()));
  const todo=STD_OILS.filter(n=>!have.has(n.toLowerCase()));
  if(!todo.length)return toast('The standard list is already in.');
  if(!confirm('Add '+plural(todo.length,'oil')+' from the standard list?\n\n'+todo.slice(0,8).join(', ')+(todo.length>8?' …':'')+
    '\n\nThey start with no price and no stock — fill those in before billing.'))return;
  const base=oilList().length;
  return mutate(async()=>{
    for(let i=0;i<todo.length;i++)await repo.saveOil({name:todo[i],sku:'OIL',price:0,gst:18,sort:base+i+1});
    await reloadOils();
  },plural(todo.length,'oil')+' added. Set their prices and add stock.');
}
function openOilStock(id){
  const o=oilOf(id); if(!o)return;
  S.modal=wrapModal('Add stock · '+esc(o.name),
    `<div class="kvgrid"><div><span>In stock now</span><b>${nf(o.stock,0)} pieces</b></div><div><span>Price</span><b>${num(o.price)?money2(o.price):'not set'}</b></div></div>
    <div class="fr two" style="margin-top:14px">
      <label class="f"><span>Pieces to add <b class="req" title="Required">*</b></span><input type="number" id="os_oilqty" min="1" step="1" placeholder="e.g. 24"></label>
      <label class="f"><span>Purchase rate ₹ / piece <b class="req" title="Required">*</b></span><input type="number" id="os_oilrate" min="0.01" step="0.01" value="${num(o.buy)||''}" placeholder="from the supplier's bill"></label>
      <label class="f span2"><span>Supplier bill no.</span><input type="text" id="os_oilref" maxlength="40" placeholder="optional"></label>
    </div>
    <div class="setupnote">Goes on the purchase invoice for ${dmy(S.date)}, with everything else bought that day.</div>`,
    `<button class="btn ghost" data-act="closemodal">Cancel</button><button class="btn" data-act="saveoilstock" data-id="${esc(o.id)}">Add stock</button>`);
  render();
  setTimeout(()=>$('#os_oilqty')?.focus(),30);
}
function saveOilStock(id){
  const o=oilOf(id); if(!o)return;
  const q=num($('#os_oilqty').value);
  if(!(q>0)||q!==Math.floor(q))return bad('#os_oilqty','Enter a whole number of pieces, more than zero.');
  const rate=num($('#os_oilrate').value);
  if(!(rate>0))return bad('#os_oilrate','Enter the purchase rate per piece — it goes on the day\'s invoice.');
  return mutate(async()=>{ await repo.addOilStock(id,q,S.date,{rate,ref:$('#os_oilref').value.trim()}); S.modal=null; await reloadOils(); },
    nf(q,0)+' × '+o.name+' added — '+nf(num(o.stock)+q,0)+' in stock.');
}

/* ---------------- credit ---------------- */
function vCredit(){
  const day=getDay(S.date);
  const over=S.customers.filter(c=>num(c.limit)>0&&num(c.balance)>num(c.limit)).length;
  return `
  <div class="stats">
    ${stat('Total outstanding',money(outstanding()),S.customers.length+' accounts',outstanding()>0?'wrn':'')}
    ${stat('Recovered today',money((day.payments||[]).reduce((a,b)=>a+num(b.amount),0)),(day.payments||[]).length+' receipts')}
    ${stat('Issued today',money(dayTotals(S.date).credit),'credit sales')}
    ${stat('Over limit',String(over),over?'accounts need attention':'all within limit',over?'neg':'pos')}
  </div>

  <div class="panel">
    <div class="ph"><h2>Credit accounts</h2><span class="spacer"></span>
      <button class="btn sm" data-act="newcust">Add customer</button>
      <button class="btn ghost sm" data-act="export-credit">Export CSV</button></div>
    <div class="pb tight"><div class="tw"><table>
      <thead><tr><th>Customer</th><th>Vehicle</th><th>Phone</th><th class="r">Limit</th><th class="r">Outstanding</th><th class="r">Used</th><th></th></tr></thead>
      <tbody>${S.customers.length?S.customers.slice().sort((a,b)=>num(b.balance)-num(a.balance)).map(c=>{
        const pct=num(c.limit)>0?Math.min(100,num(c.balance)/num(c.limit)*100):0;
        return `<tr>
        <td><b>${esc(c.name)}</b></td><td class="num">${esc(c.vehicle||'—')}</td><td class="num">${esc(c.phone||'—')}</td>
        <td class="r num">${num(c.limit)?money(c.limit):'—'}</td>
        <td class="r num ${num(c.balance)>0?'wrn':''}">${money(c.balance)}</td>
        <td class="r" style="width:110px">${num(c.limit)?`<div class="gauge" style="margin:0"><div class="gfill" style="width:${pct}%;background:${pct>=100?'var(--bad)':pct>80?'var(--warn)':'var(--c0)'}"></div></div>`:'—'}</td>
        <td class="r" style="white-space:nowrap">
          <button class="btn ghost sm" data-act="ledger" data-id="${esc(c.id)}">Ledger</button>
          <button class="btn ghost sm" data-act="pay" data-id="${esc(c.id)}">Receive</button></td></tr>`;}).join('')
        :'<tr><td colspan="7" class="empty">No credit accounts yet. Add your regular fleet and cab customers here.</td></tr>'}
      </tbody></table></div></div>
  </div>

  <div class="panel">
    <div class="ph"><h2>Receipts on ${dmy(S.date)}</h2></div>
    <div class="pb tight"><div class="tw"><table>
      <thead><tr><th>Customer</th><th>Mode</th><th>Note</th><th class="r">Amount</th><th></th></tr></thead>
      <tbody>${(day.payments||[]).map(p=>`<tr><td>${esc(cust(p.cust)?.name||'—')}</td><td>${esc(p.mode)}</td><td>${esc(p.note||'—')}</td>
        <td class="r num">${money(p.amount)}</td>
        <td class="r" style="white-space:nowrap">
          <button class="btn ghost sm" data-act="payreceipt" data-id="${esc(p.id)}" data-cust="${esc(p.cust)}">Receipt</button>
          <button class="x" data-act="delpay" data-id="${esc(p.id)}">✕</button></td></tr>`).join('')
        ||'<tr><td colspan="5" class="empty">No payments received on this date.</td></tr>'}
      </tbody></table></div></div>
  </div>`;
}

/* ---------------- expenses ---------------- */
function vExpense(){
  const day=getDay(S.date), from=monthStart(S.date), to=S.date;
  const rows=[]; let total=0; const byHead={};
  Object.keys(S.days).filter(d=>d>=from&&d<=to).sort().forEach(d=>{
    (S.days[d].expenses||[]).forEach(e=>{rows.push({...e,date:d});total+=num(e.amount);addHead(byHead,e.head,num(e.amount));});
  });
  rows.reverse();
  return `
  <div class="panel">
    <div class="ph"><h2>Add expense</h2><span class="hint">${dmy(S.date)}</span></div>
    <div class="pb"><div class="fr" style="max-width:700px">
      <label class="f"><span>Head</span><select id="ex_head">${(S.config.heads||[]).map(h=>`<option>${esc(h)}</option>`).join('')}</select></label>
      <label class="f"><span>Paid by</span><select id="ex_mode">${PAYMODES.map(m=>`<option>${esc(m)}</option>`).join('')}</select></label>
      <label class="f"><span>Amount ₹</span><input type="number" step="0.01" id="ex_amt" placeholder="0"></label>
      <label class="f"><span>Note</span><input type="text" id="ex_note" placeholder="paid to / bill no."></label>
      <button class="btn" data-act="addexpense">Add</button>
    </div>
    <div class="tw" style="margin-top:12px"><table>
      <thead><tr><th>Head</th><th>Paid by</th><th>Note</th><th class="r">Amount</th><th></th></tr></thead>
      <tbody>${(day.expenses||[]).map(e=>`<tr><td>${esc(e.head)}</td><td><span class="pill">${esc(e.mode||'Cash')}</span></td><td>${esc(e.note||'—')}</td><td class="r num">${money(e.amount)}</td>
        <td class="r"><button class="x" data-act="delexpense" data-id="${esc(e.id)}">✕</button></td></tr>`).join('')
        ||'<tr><td colspan="5" class="empty">Nothing spent on this date yet.</td></tr>'}</tbody></table></div>
    </div>
  </div>

  <div class="grid g2" style="margin-top:16px">
    <div class="panel" style="margin:0">
      <div class="ph"><h2>Month to date</h2><span class="hint">${dmy(from)} – ${dmy(to)}</span></div>
      <div class="pb tight"><div class="tw"><table id="headTable">
        <thead><tr><th>Head</th><th class="r">Amount</th><th class="r">Share</th></tr></thead>
        <tbody>${headList(byHead).map(h=>`<tr><td>${esc(h.label)}</td><td class="r num">${money(h.amount)}</td>
          <td class="r num" style="color:var(--ink-3)">${total?Math.round(h.amount/total*100):0}%</td></tr>`).join('')
          ||'<tr><td colspan="3" class="empty">No expenses this month.</td></tr>'}
          ${total?`<tr class="totalrow"><td>Total</td><td class="r num">${money(total)}</td><td></td></tr>`:''}
        </tbody></table></div></div>
    </div>
    <div class="panel" style="margin:0">
      <div class="ph"><h2>Recent entries</h2></div>
      <div class="pb tight"><div class="tw"><table>
        <thead><tr><th>Date</th><th>Head</th><th>Note</th><th class="r">Amount</th></tr></thead>
        <tbody>${rows.slice(0,25).map(e=>`<tr><td class="num">${dshort(e.date)}</td><td>${esc(e.head)}</td><td>${esc(e.note||'—')}</td><td class="r num">${money(e.amount)}</td></tr>`).join('')
          ||'<tr><td colspan="4" class="empty">Nothing recorded yet.</td></tr>'}</tbody></table></div></div>
    </div>
  </div>`;
}

/* ---------------- reports ---------------- */
function reportRange(){
  if(S.range)return S.range;
  return {from:monthStart(S.date),to:S.date};
}
function vReport(){
  const {from,to}=reportRange();
  const dates=Object.keys(S.days).filter(d=>d>=from&&d<=to).sort();
  /* Days never read cannot be distinguished from days with no trade, so say
     so rather than print a profit that is quietly missing a fortnight. */
  const gap=missingDays(from,to);
  const agg={qty:0,sales:0,cost:0,other:0,otherCost:0,expenses:0,byProd:{},byHead:{},cash:0,card:0,upi:0,bank:0,credit:0,recovered:0,diff:0,varQty:0,varVal:0,days:0};
  dates.forEach(d=>{
    const t=dayTotals(d); if(t.qty||t.expenses||t.other)agg.days++;
    if(t.costMissing)agg.costMissing=true;
    agg.qty+=t.qty;agg.other+=t.other;agg.otherCost+=t.otherCost;agg.expenses+=t.expenses;
    agg.cash+=t.cash;agg.card+=t.card;agg.upi+=t.upi;agg.bank+=t.bank;agg.credit+=t.credit;agg.recovered+=t.recovered;agg.diff+=t.diff;
    Object.entries(t.byProd).forEach(([p,b])=>{const x=agg.byProd[p]||(agg.byProd[p]={qty:0,amount:0,cost:0});x.qty+=b.qty;x.amount+=b.amount;x.cost+=b.cost;agg.sales+=b.amount;agg.cost+=b.cost;});
    (S.days[d].expenses||[]).forEach(e=>addHead(agg.byHead,e.head,num(e.amount)));
    (S.days[d].dips||[]).forEach(dp=>{const v=num(dp.dip)-num(dp.book);agg.varQty+=v;agg.varVal+=v*(S.days[d].rates?.[dp.product]?.buy||0);});
  });
  const grossFuel=agg.sales-agg.cost, grossOther=agg.other-agg.otherCost;
  const gross=grossFuel+grossOther+agg.varVal, net=gross-agg.expenses;
  const chartDays=dates.slice(-31).map(d=>{const t=dayTotals(d);return {date:d,byProd:t.byProd,value:t.fuel,qty:t.qty,hasData:!!t.qty};});
  const pl=[
    ['Fuel sales',agg.sales,'h'],
    ...S.config.products.filter(p=>agg.byProd[p.id]?.qty).map(p=>['   '+esc(p.name)+(p.archived?' (retired)':'')+' · '+nf(agg.byProd[p.id].qty,0)+' L',agg.byProd[p.id].amount,'s']),
    ['Less: cost of fuel sold',-agg.cost,''],
    ['Gross margin on fuel',grossFuel,'t'],
    ['Lube &amp; other sales',agg.other,''],
    ['Less: cost of lubes',-agg.otherCost,''],
    ['Stock variation (dip vs book)',agg.varVal,''],
    ['Gross profit',gross,'t'],
    ...headList(agg.byHead).map(h=>['   '+esc(h.label),-h.amount,'s']),
    ['Total expenses',-agg.expenses,''],
    ['Net profit',net,'g']
  ];
  return `
  <div class="panel">
    <div class="ph"><h2>Period</h2><span class="spacer"></span>
      <button class="tb" data-act="range" data-r="mtd">This month</button>
      <button class="tb" data-act="range" data-r="last">Last month</button>
      <button class="tb" data-act="range" data-r="30">Last 30 days</button>
      <button class="tb" data-act="range" data-r="fy">This FY</button>
    </div>
    <div class="pb"><div class="fr" style="max-width:520px">
      <label class="f"><span>From</span><input type="date" id="rg_from" value="${from}"></label>
      <label class="f"><span>To</span><input type="date" id="rg_to" value="${to}"></label>
      <button class="btn" data-act="applyrange">Apply</button>
    </div><div class="setupnote">${dmy(from)} – ${dmy(to)} · ${agg.days} business day${agg.days===1?'':'s'} with entries</div>
    ${gap.length?`<div class="setupnote" style="color:#c0392b"><b>${plural(gap.length,'day')} in this period has not been read from the database yet</b>
      — the figures below would be understated. <button class="btn sm" data-act="loadperiod">Load the whole period</button></div>`:''}</div>
  </div>

  <div class="stats">
    ${stat('Volume sold',nf(agg.qty,0)+' L',agg.days?nf(agg.qty/agg.days,0)+' L / day':'—')}
    ${stat('Sales value',money(agg.sales+agg.other),'fuel + lubes')}
    ${stat('Gross profit',money(gross),'after cost of goods',gross>=0?'pos':'neg')}
    ${stat('Expenses',money(agg.expenses),Object.keys(agg.byHead).length+' heads')}
    ${stat('Net profit',money(net),agg.qty?money2(net/agg.qty).replace('₹','₹')+' / litre':'—',net>=0?'pos':'neg')}
    ${stat('Cash short / excess',diffTxt(agg.diff),'across all shifts',diffCls(agg.diff))}
  </div>

  <div class="grid g23" style="margin-top:16px">
    <div class="panel" style="margin:0">
      <div class="ph"><h2>Profit &amp; loss</h2><span class="spacer"></span><button class="btn ghost sm" data-act="export-pl">Export CSV</button></div>
      ${agg.costMissing?`<div class="pb" style="padding-bottom:0"><div class="setupnote" style="color:#c0392b;margin:0">
        A product sold in this period has no purchase rate on record, so the cost of fuel sold — and every profit line below it — is understated.
        Set it under <b>Revise rates</b> for the days concerned.</div></div>`:''}
      <div class="pb tight"><div class="tw"><table>
        <tbody>${pl.map(([k,v,kind])=>`<tr class="${kind==='t'||kind==='g'?'totalrow':''}">
          <td style="${kind==='s'?'color:var(--ink-3);font-size:12.5px':kind==='g'?'font-weight:600':''}">${k}</td>
          <td class="r num" style="${kind==='g'?'font-size:16px;':''}${v<0&&kind!=='s'?'color:var(--ink-2);':''}${kind==='g'?(v>=0?'color:var(--good)':'color:var(--bad)'):''}">${v<0?'('+money(Math.abs(v)).slice(1)+')':money(v)}</td></tr>`).join('')}
        </tbody></table></div></div>
    </div>
    <div class="panel" style="margin:0">
      <div class="ph"><h2>Collections</h2></div>
      <div class="pb tight"><div class="tw"><table>
        <tbody>
          <tr><td>Cash</td><td class="r num">${money(agg.cash)}</td></tr>
          <tr><td>UPI</td><td class="r num">${money(agg.upi)}</td></tr>
          <tr><td>Card</td><td class="r num">${money(agg.card)}</td></tr>
          <tr><td>Bank transfer</td><td class="r num">${money(agg.bank)}</td></tr>
          <tr><td>Credit issued</td><td class="r num">${money(agg.credit)}</td></tr>
          <tr class="totalrow"><td>Total billed</td><td class="r num">${money(agg.cash+agg.card+agg.upi+agg.bank+agg.credit)}</td></tr>
          <tr><td>Credit recovered</td><td class="r num">${money(agg.recovered)}</td></tr>
          <tr><td>Outstanding now</td><td class="r num wrn">${money(outstanding())}</td></tr>
          <tr><td>Stock variation</td><td class="r num ${agg.varQty>=0?'pos':'neg'}">${agg.varQty>=0?'+':'−'}${nf(Math.abs(agg.varQty),0)} L</td></tr>
        </tbody></table></div></div>
    </div>
  </div>

  <div class="panel">
    <div class="ph"><h2>Daily sales</h2><span class="hint">${chartDays.length} day${chartDays.length===1?'':'s'}</span><span class="spacer"></span>
      <button class="tb" data-act="chartmode">${S.chartMode==='value'?'Showing ₹':'Showing litres'}</button>
      <button class="btn ghost sm" data-act="export-day">Export day book</button>
      <button class="btn sm" data-act="pdf-day">Day report PDF</button></div>
    ${chartDays.length?chartStacked(chartDays):'<div class="empty">No sales in this period.</div>'}
  </div>

  <div class="panel">
    <div class="ph"><h2>Product performance</h2></div>
    <div class="pb tight"><div class="tw"><table>
      <thead><tr><th>Product</th><th class="r">Litres</th><th class="r">Sales</th><th class="r">Cost</th><th class="r">Margin</th><th class="r">₹ / litre</th><th class="r">Share</th></tr></thead>
      <tbody>${S.config.products.filter(p=>agg.byProd[p.id]?.qty).map(p=>{const b=agg.byProd[p.id];return `<tr>
        <td><span class="chip"><i class="dot" style="background:${pcol(p.id)}"></i>${esc(p.name)}</span></td>
        <td class="r num">${nf(b.qty,0)}</td><td class="r num">${money(b.amount)}</td><td class="r num">${money(b.cost)}</td>
        <td class="r num ${b.amount-b.cost>=0?'pos':'neg'}">${money(b.amount-b.cost)}</td>
        <td class="r num">${money2((b.amount-b.cost)/Math.max(1,b.qty))}</td>
        <td class="r num" style="color:var(--ink-3)">${agg.qty?Math.round(b.qty/agg.qty*100):0}%</td></tr>`;}).join('')
        ||'<tr><td colspan="7" class="empty">No sales in this period.</td></tr>'}
      </tbody></table></div></div>
  </div>`;
}

/* ---------------- setup ---------------- */
function vSetupFirst(){
  return `<div class="panel" style="max-width:520px;margin:26px auto"><div class="empty">
    No bunk selected. <button class="btn sm" data-act="switchbunk">Choose a bunk</button></div></div>`;
}
function vSetup(){
  const c=S.config;
  return `
  <div class="panel">
    <div class="ph"><h2>Bunk details</h2></div>
    <div class="pb"><div class="fr" style="max-width:760px">
      <label class="f"><span>Bunk name</span><input type="text" id="cf_station" value="${esc(c.station||'')}"></label>
      <label class="f"><span>Oil company</span><input type="text" id="cf_brand" value="${esc(c.brand||'')}"></label>
      <label class="f"><span>Location</span><input type="text" id="cf_place" value="${esc(c.place||'')}"></label>
      <label class="f"><span>Shifts (comma separated)</span><input type="text" id="cf_shifts" value="${esc((c.shifts||[]).join(', '))}"></label>
      <label class="f"><span>Expense heads</span><input type="text" id="cf_heads" value="${esc((c.heads||[]).join(', '))}"></label>
      <button class="btn" data-act="savecfg">Save details</button>
    </div></div>
  </div>

  <div class="panel">
    <div class="ph"><h2>Products &amp; rates</h2><span class="hint">the standing rate, and what today is actually set to</span></div>
    <div class="pb tight"><div class="tw"><table>
      <thead><tr><th>Name</th><th>Short</th><th class="r">Selling ₹/L</th><th class="r">Purchase ₹/L</th><th class="r">Margin</th><th class="r">Today</th><th></th></tr></thead>
      <tbody>${c.products.filter(p=>!p.archived).map(p=>{
        const dr=getDay(S.date).rates[p.id]||{};
        const same=num(dr.sell)===num(p.sell)&&num(dr.buy)===num(p.buy);
        return `<tr data-pid="${esc(p.id)}">
        <td><span class="chip"><i class="dot" style="background:${pcol(p.id)}"></i></span> <input type="text" data-pf="name" value="${esc(p.name)}" style="width:150px;display:inline-block"></td>
        <td><input type="text" data-pf="short" value="${esc(p.short)}" style="width:72px"></td>
        <td class="r"><input type="number" step="0.01" data-pf="sell" value="${p.sell}" style="text-align:right"></td>
        <td class="r"><input type="number" step="0.01" data-pf="buy" value="${p.buy}" style="text-align:right"></td>
        <td class="r num ${p.sell-p.buy>=0?'pos':'neg'}">${money2(p.sell-p.buy)}</td>
        <td class="r num" style="color:${same?'var(--ink-3)':'#C0392B'}"
            title="${same?'Today is on the standing rate.':'Today is set to a different rate. Open Revise rates to see or change it.'}">
          ${nf(num(dr.sell),2)} / ${nf(num(dr.buy),2)}${same?'':' ⚠'}</td>
        <td class="r">${c.products.length>1?`<button class="x" data-act="delprod" data-id="${esc(p.id)}">✕</button>`:''}</td></tr>`;}).join('')}
      </tbody></table></div>
      <div class="pb" style="padding-top:0"><div class="setupnote" style="margin:0">
        The <b>Selling</b> and <b>Purchase</b> boxes are the standing rate — what a new day starts from, and what
        values your stock. The <b>Today</b> column is what ${dmy(S.date)} is actually set to. Revising rates for
        today or later from the rate board changes both together; a correction back-dated to an earlier day changes
        that day alone, which is when these two can differ.</div></div>
      <div class="pb" style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn" data-act="saveprods">Save products</button>
        <button class="btn ghost" data-act="addprod">Add product</button></div>
    </div>
  </div>

  <div class="panel">
    <div class="ph"><h2>Tanks</h2></div>
    <div class="pb tight"><div class="tw"><table>
      <thead><tr><th>Name</th><th>Product</th><th class="r">Capacity (L)</th><th class="r">Book stock (L)</th><th class="r">Reorder at</th><th></th></tr></thead>
      <tbody>${S.tanks.map(t=>`<tr data-tid="${esc(t.id)}">
        <td><input type="text" data-tf="name" value="${esc(t.name)}" style="width:130px"></td>
        <td><select data-tf="product">${c.products.filter(p=>!p.archived).map(p=>`<option value="${esc(p.id)}"${p.id===t.product?' selected':''}>${esc(p.short)}</option>`).join('')}</select></td>
        <td class="r"><input type="number" data-tf="capacity" value="${t.capacity}" style="text-align:right"></td>
        <td class="r num" title="Book stock is maintained by the database. Correct it with a dip reading under Stock.">${nf(t.stock,2)}</td>
        <td class="r"><input type="number" data-tf="min" value="${t.min||0}" style="text-align:right"></td>
        <td class="r"><button class="x" data-act="deltank" data-id="${esc(t.id)}">✕</button></td></tr>`).join('')
        ||'<tr><td colspan="6" class="empty">No tanks yet.</td></tr>'}
      </tbody></table></div>
      <div class="pb" style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn" data-act="savetanks">Save tanks</button>
        <button class="btn ghost" data-act="addtank">Add tank</button></div>
      ${repo.canConfigure()&&S.tanks.length?`<div class="pb" style="padding-top:0">
        <div class="sectitle" style="margin-top:0">Opening stock</div>
        <div class="setupnote" style="margin:0 0 10px">For a tank that is new to BunkSoft: enter what is in it today, from the dip chart.
          It is refused once a tank has any sale, delivery or dip on record — from then on, a dip on the Stock page corrects it.</div>
        <div class="fr" style="max-width:560px">
          <label class="f"><span>Tank</span><select id="os_tank">${S.tanks.map(t=>`<option value="${esc(t.id)}">${esc(t.name)} · ${esc(prod(t.product).short)}</option>`).join('')}</select></label>
          <label class="f"><span>Litres in the tank <b class="req" title="Required">*</b></span><input type="number" step="1" min="0" id="os_qty" placeholder="from dip chart"></label>
          <button class="btn ghost" data-act="openstock">Set opening stock</button>
        </div></div>`:''}
      <div class="pb" style="padding-top:0"><div class="setupnote" style="margin:0">Book stock is shown, not edited.
        The database owns it — sales reduce it, decantation raises it — so two people entering shifts at once
        cannot corrupt it. To correct it, record a dip under <b>Stock</b>; that sets the figure and leaves a trail.</div></div>
    </div>
  </div>

  <div class="panel">
    <div class="ph"><h2>Nozzles</h2><span class="hint">one row per gun on the forecourt</span></div>
    <div class="pb tight"><div class="tw"><table>
      <thead><tr><th>Label</th><th>Product</th><th>Draws from</th><th></th></tr></thead>
      <tbody>${c.nozzles.filter(n=>!n.archived).map(n=>`<tr data-nid="${esc(n.id)}">
        <td><input type="text" data-nf="name" value="${esc(n.name)}" style="width:150px"></td>
        <td><select data-nf="product">${c.products.filter(p=>!p.archived).map(p=>`<option value="${esc(p.id)}"${p.id===n.product?' selected':''}>${esc(p.short)}</option>`).join('')}</select></td>
        <td><select data-nf="tank">${S.tanks.map(t=>`<option value="${esc(t.id)}"${t.id===n.tank?' selected':''}>${esc(t.name)}</option>`).join('')}</select></td>
        <td class="r"><button class="x" data-act="delnoz" data-id="${esc(n.id)}">✕</button></td></tr>`).join('')
        ||'<tr><td colspan="4" class="empty">No nozzles yet.</td></tr>'}
      </tbody></table></div>
      <div class="pb" style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn" data-act="savenoz">Save nozzles</button>
        <button class="btn ghost" data-act="addnoz">Add nozzle</button></div>
    </div>
  </div>

  ${(SHOW_TEAM&&repo.canConfigure())?`<div class="panel">
    <div class="ph"><h2>Team</h2><span class="hint">who can open this bunk</span></div>
    <div class="pb">
      <div class="fr" style="max-width:640px">
        <label class="f"><span>Their BunkSoft email</span><input type="email" id="mb_email" placeholder="name@example.com"
          inputmode="email" autocapitalize="none" spellcheck="false"></label>
        <label class="f"><span>Role</span><select id="mb_role">
          <option value="operator">Manager — runs shifts, oil sales, stock, credit</option>
          <option value="manager">Admin — everything, with dashboard and settings</option>
        </select></label>
        <button class="btn" data-act="addmember">Give access</button>
      </div>
      <div class="setupnote">Staff cannot sign themselves up. Ask your BunkSoft administrator to create
        the login, then give it access here. Removing someone here takes away their access to this bunk
        but leaves their login alone.</div>
      <div class="tw" style="margin-top:12px"><table>
        <thead><tr><th>Name</th><th>Role</th><th>Since</th><th></th></tr></thead>
        <tbody>${(S.members||[]).map(m=>`<tr><td>${esc(m.name)}</td>
          <td><span class="pill ${m.role==='operator'?'':'ok'}">${esc(roleName(m.role))}${m.role==='owner'?' · owner':''}</span></td>
          <td class="num">${m.since?dmy(m.since.slice(0,10)):'—'}</td>
          <td class="r"><button class="x" data-act="delmember" data-id="${esc(m.userId)}" title="Remove access">✕</button></td></tr>`).join('')
          ||'<tr><td colspan="4" class="empty">Loading the team…</td></tr>'}
        </tbody></table></div>
    </div>
  </div>`:''}

  <div class="panel">
    <div class="ph"><h2>Data</h2></div>
    <div class="pb" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      <button class="btn ghost" data-act="export-day">Export day book (CSV)</button>
      <button class="btn ghost" data-act="export-credit">Export credit ledger (CSV)</button>
      <button class="btn ghost" data-act="pdf-day">Day report (PDF)</button>
      ${repo.canConfigure()?`<button class="btn ghost" data-act="seeddemo">Load 14 days of sample data</button>
      <span class="setupnote" id="seedProg" style="margin:0"></span>`:''}
    </div>
    <div class="pb" style="padding-top:0"><div class="setupnote" style="margin:0">
      Entries are stored in your Supabase database and shared live with everyone you give access to.
      Sample data is for testing — load it into a test bunk, never a live one.
    </div></div>
  </div>
  ${vOilSettings()}
  ${repo.canConfigure()?vAudit():''}`;
}

/* ---- C-3: who changed what ---- */
const AUDIT_TABLE={shifts:'Shift',readings:'Meter reading',credit_customers:'Credit account',
  credit_txns:'Credit entry',fuel_receipts:'Decantation',dip_readings:'Dip reading',expenses:'Expense',
  cash_deposits:'Bank deposit',business_days:'Day sheet',products:'Product',tanks:'Tank',nozzles:'Nozzle',
  stock_additions:'Stock added',oil_products:'Oil',oil_sales:'Oil bill'};
const AUDIT_OP={INSERT:'added',UPDATE:'changed',DELETE:'deleted',OPENING_STOCK:'opening stock set'};
const AUDIT_SKIP=new Set(['id','bunk_id','updated_at','created_at','current_stock','received_at','taken_at',
  'deposited_at','shift_id','customer_id','tank_id','product_id','nozzle_id','rates_at_close','rates']);
const auditVal=v=>v===null||v===undefined||v===''?'—':typeof v==='boolean'?(v?'yes':'no')
  :typeof v==='number'||/^-?\d+(\.\d+)?$/.test(String(v))?nf(Number(v),2).replace(/\.00$/,''):String(v).slice(0,40);
function auditWhat(a){
  const o=a.old_row||{}, n=a.new_row||{};
  let what=(AUDIT_TABLE[a.table_name]||a.table_name);
  if(a.table_name==='credit_txns')what=((n.kind||o.kind)==='payment'?'Credit payment':(n.kind||o.kind)==='opening'?'Opening balance':'Credit slip');
  if(a.table_name==='shifts')what+=' '+(n.name||o.name||'')+' · '+dshort(n.day||o.day||'');
  return what+' '+(AUDIT_OP[a.op]||a.op.toLowerCase());
}
function auditDetail(a){
  const o=a.old_row||{}, n=a.new_row||{};
  if(a.op==='UPDATE'||a.op==='OPENING_STOCK'){
    const keys=Object.keys(n).filter(k=>(a.op==='OPENING_STOCK'||!AUDIT_SKIP.has(k))&&JSON.stringify(o[k])!==JSON.stringify(n[k]));
    return keys.map(k=>k.replace(/_/g,' ')+' '+auditVal(o[k])+' → '+auditVal(n[k])).join('; ');
  }
  const r=a.op==='DELETE'?o:n;
  return ['bill_no','name','head','amount','grand_total','qty','cash','closing_reading','dip_qty','credit_limit','invoice_no','slip_no','day']
    .filter(k=>r[k]!==undefined&&r[k]!==null&&r[k]!=='').slice(0,4)
    .map(k=>k.replace(/_/g,' ')+' '+auditVal(r[k])).join(' · ');
}
function vAudit(){
  const rows=S.audit;
  return `<div class="panel">
    <div class="ph"><h2>Activity log</h2><span class="hint">who changed what</span><span class="spacer"></span>
      <button class="btn ghost sm" data-act="loadaudit">${rows?'Refresh':'Show recent changes'}</button></div>
    ${rows===undefined||rows===null?`<div class="pb"><div class="setupnote" style="margin:0">Every entry, change and deletion is recorded with who made it and the figures before and after. Only the owner and managers can see this log, and nobody can edit it.</div></div>`
    :typeof rows==='string'?`<div class="pb"><div class="setupnote" style="margin:0">${esc(rows)}</div></div>`
    :`<div class="pb tight"><div class="tw" style="max-height:60vh;overflow-y:auto"><table id="auditTable">
      <thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead>
      <tbody>${rows.map(a=>`<tr><td class="num" style="white-space:nowrap">${esc(new Date(a.at).toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}))}</td>
        <td>${esc(a.actor_name||'—')}<div class="hint">${esc(a.actor_role||'')}</div></td>
        <td>${esc(auditWhat(a))}</td><td style="color:var(--ink-2)">${esc(auditDetail(a))}</td></tr>`).join('')
        ||'<tr><td colspan="4" class="empty">No changes recorded yet.</td></tr>'}</tbody></table></div></div>`}
  </div>`;
}

/* ============================ live calculation ============================ */
function wireLive(){
  const tbl=$('#nozTable'); if(!tbl)return;
  const warn=$('#nozWarn'); if(warn&&!warn.dataset.orig)warn.dataset.orig=warn.innerHTML;
  const recalc=()=>{
    const day=getDay(S.date);
    const rates=ratesOf(day,day.shifts[S.shift]);
    let tq=0,ta=0; const bad=[];
    $$('#nozTable tbody tr[data-noz]').forEach(tr=>{
      const nz=nozzle(tr.dataset.noz); if(!nz)return;
      const g=f=>num($(`input[data-fld="${f}"]`,tr)?.value);
      const moved=g('close')+g('roll')-g('open');
      const q=Math.max(0,moved-g('test')), rate=rates[nz.product]?.sell||0;
      $('[data-out="qty"]',tr).textContent=nf(q,2);
      $('[data-out="amt"]',tr).textContent=money(q*rate);
      /* Flag the two readings that cannot be true, rather than silently
         flooring the litres at zero and losing the sale. */
      if(moved<0)bad.push(nz.name+': closing is below opening');
      else if(g('test')>moved)bad.push(nz.name+': test litres exceed what passed the meter');
      tq+=q; ta+=q*rate;
    });
    $('#tQty').textContent=nf(tq,2); $('#tAmt').textContent=money(ta);
    const w=$('#nozWarn');
    if(w){
      if(bad.length){ w.style.color='#c0392b'; w.innerHTML='<b>Check these readings:</b> '+bad.map(esc).join('; ')+'.'; }
      else if(w.dataset.orig){ w.style.color=''; w.innerHTML=w.dataset.orig; }
    }
    const sh=day.shifts[S.shift]||blankShift();
    const credit=(sh.credit||[]).reduce((a,b)=>a+num(b.amount),0);
    const other=num($('#f_other')?.value), due=ta+other;
    /* Collected is money in the drawer or the bank; credit is not. The
       short/excess compares the two added together against what is due. */
    const collected=num($('#f_cash')?.value)+num($('#f_card')?.value)+num($('#f_upi')?.value)+num($('#f_bank')?.value);
    const accounted=collected+credit;
    const diff=accounted-due;
    $('#mDue').textContent=money(due); $('#mRecv').textContent=money(collected);
    $('#mCredit').textContent=money(credit);
    if($('#mAcct'))$('#mAcct').textContent=money(accounted);
    const el=$('#mDiff'); el.textContent=(diff>=0?'+':'−')+'₹'+nf(Math.abs(diff),2);
    el.style.color=Math.abs(diff)<1?'var(--display-ink)':(diff<0?'#FF7A7A':'#7BE0A8');
  };
  ['input','change'].forEach(ev=>{
    tbl.addEventListener(ev,recalc);
    ['f_cash','f_card','f_upi','f_bank','f_other'].forEach(id=>$('#'+id)?.addEventListener(ev,recalc));
  });
  if(SHIFT_DRAFT.size)recalc();      /* readings restored after a redraw: show their totals */
  const q=$('#cr_qty'), a=$('#cr_amt'), p=$('#cr_prod');
  const sync=()=>{if(!q||!p)return;const r=getDay(S.date).rates[p.value]?.sell||0; if(num(q.value))a.value=(num(q.value)*r).toFixed(2);};
  q?.addEventListener('input',sync); p?.addEventListener('change',sync);
}

/* ============================ chart hover ============================ */
let tipEl=null;
document.addEventListener('mousemove',e=>{
  const hit=e.target.closest?.('#trend .hit');
  if(!hit){if(tipEl){tipEl.remove();tipEl=null;}return;}
  /* __chart is written when a chart renders; a stale hit area after a tab
     switch would otherwise dereference nothing. */
  const c=window.__chart, i=+hit.dataset.i, row=c?.data?.[i];
  if(!row){if(tipEl){tipEl.remove();tipEl=null;}return;}
  if(!tipEl){tipEl=document.createElement('div');tipEl.className='tip';$('#layer').appendChild(tipEl);}
  const tot=row.vals.reduce((a,b)=>a+b,0);
  tipEl.innerHTML=`<div class="tt">${dmy(row.date)}</div>`+
    c.prods.map((p,k)=>row.vals[k]>0?`<div class="tr"><span><i class="dot" style="display:inline-block;background:${CC[k%5]}"></i> ${esc(p)}</span><span>${c.mode==='value'?money(row.vals[k]):nf(row.vals[k],0)+' L'}</span></div>`:'').join('')+
    `<div class="tr" style="border-top:1px solid var(--line);margin-top:4px;padding-top:4px"><span>Total</span><span>${c.mode==='value'?money(tot):nf(tot,0)+' L'}</span></div>`;
  tipEl.style.left=Math.min(window.innerWidth-190,e.clientX+14)+'px';
  tipEl.style.top=Math.max(8,e.clientY-70)+'px';
});

/* ============================ actions ============================ */
document.addEventListener('change',e=>{
  if(e.target.id==='curDate'&&e.target.value){ S.date=e.target.value; mutate(async()=>{},''); }
});
document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&S.modal){S.modal=null;render();} });
/* Typing that should not wait for a re-render: the add-stock preview, the
   oil search, and the checkout's discount and payment mode. */
document.addEventListener('input',e=>{
  const id=e.target.id;
  if(id==='as_qty'||id==='as_tank')stockPreview();
  if(id==='oilSearch'){
    S.oilQuery=e.target.value; const q=S.oilQuery.trim().toLowerCase();
    document.querySelectorAll('#oilTable tr[data-oilrow]').forEach(tr=>{ tr.hidden=!!q&&!tr.dataset.name.includes(q); });
  }
  if(id&&id.startsWith('oc_'))checkoutLive(e);
  if(e.target.classList?.contains('inval'))e.target.classList.remove('inval');
});
document.addEventListener('change',e=>{
  if(e.target.id==='as_tank')stockPreview();
  if(e.target.id==='pu_oil'){ const r=e.target.selectedOptions[0]?.dataset.rate, el=$('#pu_rate'); if(el)el.value=r||''; }
  if(e.target.id&&e.target.id.startsWith('oc_'))checkoutLive(e);
});
document.addEventListener('click',async e=>{
  if(e.target.classList?.contains('scrim')){ S.modal=null; render(); return; }   // click outside the dialog
  const tabBtn=e.target.closest('[data-tab]');
  if(tabBtn){S.tab=tabBtn.dataset.tab;S.modal=null;render();window.scrollTo({top:0});return;}
  const b=e.target.closest('[data-act]'); if(!b)return;
  const act=b.dataset.act, day=S.config?getDay(S.date):null;
  const goDate=d=>{ S.date=d; S.openUnlocked=false; mutate(async()=>{},''); };

  const A={
    /* ---- navigation ---- */
    'day-prev':()=>goDate(shiftDate(S.date,-1)),
    'day-next':()=>goDate(shiftDate(S.date,1)),
    'today':()=>goDate(today()),
    'theme':()=>{const r=document.documentElement;const cur=r.getAttribute('data-theme');
      const dark=cur?cur==='dark':matchMedia('(prefers-color-scheme:dark)').matches;
      r.setAttribute('data-theme',dark?'light':'dark');
      try{localStorage.setItem('bunksoft.theme',dark?'light':'dark');}catch(_){}
      render();},
    'chartmode':()=>{S.chartMode=S.chartMode==='value'?'qty':'value';render();},
    'goshift':()=>{S.shift=b.dataset.shift;S.tab='shift';render();window.scrollTo({top:0});},
    'setshift':()=>{S.shift=b.dataset.shift;S.openUnlocked=false;render();},
    'unlockopen':()=>{
      if(!repo.canConfigure())return toast('Only an owner or manager can correct an opening reading.');
      if(!S.openUnlocked&&!confirm('Opening readings are carried from the previous shift\'s closing.\n\n'
        +'Change one only if the meter was reset or swapped — editing it otherwise changes how many litres this shift is shown to have sold.\n\nUnlock them?'))return;
      S.openUnlocked=!S.openUnlocked; render();
    },
    'closemodal':()=>{S.modal=null;render();},
    'signout':()=>{ window.dispatchEvent(new CustomEvent('bunksoft:signout')); },
    'switchbunk':()=>{ window.dispatchEvent(new CustomEvent('bunksoft:switchbunk')); },

    /* ---- shift ---- */
    'saveshift':()=>saveShift(b.dataset.close==='1'),
    'clearshift':()=>{
      const cs=getDay(S.date).shifts[S.shift];
      if(cs&&cs.closed&&!repo.canConfigure())return toast('A closed shift can only be cleared by the owner or a manager.');
      if(!confirm('Clear all entries for the '+S.shift+' shift on '+dmy(S.date)+'?'+
        (cs&&cs.closed?'\n\nThis shift is closed. Clearing it removes its readings and moves the tank stock back.':'')))return;
      return mutate(async()=>{ await repo.deleteShift(S.date,S.shift); clearShiftDraft(); },'Shift cleared.');
    },
    'shiftreport':()=>openShiftReport(S.date,b.dataset.shift),

    /* ---- credit ---- */
    'addcredit':()=>addCredit(),
    'delcredit':()=>mutate(()=>repo.deleteTxn(b.dataset.id),'Slip removed.'),
    'newcust':()=>openCust(),
    'ledger':()=>openLedger(b.dataset.id),
    'pay':()=>openPay(b.dataset.id),
    'savecust':()=>saveCustForm(),
    'savepay':()=>savePayForm(),
    'delpay':()=>mutate(()=>repo.deleteTxn(b.dataset.id),'Receipt removed.'),
    'payreceipt':()=>openPayReceipt(b.dataset.cust,b.dataset.id),
    'ledgerpdf':()=>pdfLedger(b.dataset.id),
    'copy-pay':()=>copyText(payText()),
    'pdf-pay':()=>pdfPayReceipt(),

    /* ---- stock ---- */
    'addreceipt':()=>addReceipt(),
    'delreceipt':()=>mutate(()=>repo.deleteReceipt(b.dataset.id),'Receipt removed.'),
    'adddip':()=>addDip(),
    'deldip':()=>mutate(()=>repo.deleteDip(b.dataset.id),'Dip removed.'),
    'addstock':()=>addStock(),
    'deladd':()=>{
      if(!confirm('Remove this stock addition?\n\nThe litres come back out of the tank, unless a dip taken since has already set its figure.'))return;
      return mutate(()=>repo.deleteAddition(b.dataset.id),'Stock addition removed.');
    },

    /* ---- lubricant oils ---- */
    'oilview':()=>{S.oilView=b.dataset.v;render();},
    'oiladd':()=>{
      const inp=document.querySelector(`[data-oq="${CSS.escape(b.dataset.id)}"]`);
      const n=inp?num(inp.value):1;
      if(!(n>0)||n!==Math.floor(n)){ if(inp)inp.classList.add('inval'); return toast('Enter a whole number, 1 or more.'); }
      oilAdd(b.dataset.id,n);
    },
    'oilinc':()=>oilAdd(b.dataset.id,1),
    'oildec':()=>oilAdd(b.dataset.id,-1),
    'oilrm':()=>{ delete (S.oilCart||{})[b.dataset.id]; render(); },
    'oilclear':()=>{ S.oilCart={}; render(); },
    'oilcheckout':()=>openOilCheckout(),
    'oilsubmit':()=>submitOilBill(),
    'oilbill':()=>openOilBill(b.dataset.id),
    'oilbillpdf':()=>pdfOilBill(b.dataset.id),
    'voidoil':()=>{
      const x=billOf(b.dataset.id); if(!x)return;
      if(!confirm('Cancel bill #'+x.bill+' for '+money2(x.grand)+'?\n\nThe stock goes back'+(x.mode==='Credit'?' and the amount comes off the customer\'s ledger':'')+
        '. The bill stays on record, marked cancelled.'))return;
      return mutate(async()=>{ await repo.voidOilSale(x.id); await reloadOils(); },'Bill #'+x.bill+' cancelled.');
    },
    'addoil':()=>openAddOil(),
    'oilsetview':()=>{S.oilSetView=b.dataset.v;render();},
    'addpurchase':()=>addPurchase(),
    'delpurchase':()=>delPurchase(b.dataset.id),
    'purview':()=>openPurchase(b.dataset.day),
    'purpdf':()=>pdfPurchase(b.dataset.day),
    'saveoil':()=>saveNewOil(),
    'saveoils':()=>saveOils(),
    'stdoils':()=>addStdOils(),
    'oilstock':()=>openOilStock(b.dataset.id),
    'saveoilstock':()=>saveOilStock(b.dataset.id),
    'deloil':()=>{
      const o=oilOf(b.dataset.id); if(!o)return;
      if(!confirm('Remove '+o.name+' from the oil list?\n\nIts past bills stay as they are.'))return;
      return mutate(async()=>{ await repo.archiveOil(o.id); delete (S.oilCart||{})[o.id]; await reloadOils(); },o.name+' removed.');
    },

    /* ---- expenses & cash ---- */
    'addexpense':()=>{
      const amt=num($('#ex_amt').value);
      /* A negative expense is a credit entered in the wrong place; it used to
         be accepted and quietly raised the day's profit. */
      if(amt<=0)return toast('Enter an amount greater than zero.');
      return mutate(()=>repo.addExpense(S.date,{head:$('#ex_head').value,mode:$('#ex_mode').value,
        amount:amt,note:$('#ex_note').value.trim()}),'Expense added.');
    },
    'delexpense':()=>mutate(()=>repo.deleteExpense(b.dataset.id),'Expense removed.'),
    'savecash':()=>mutate(()=>repo.saveDayCash(S.date,num($('#cb_open').value),
      $('#cb_count').value===''?null:num($('#cb_count').value)),'Cash book updated.'),
    /* H-2: today opens with the cash that was actually COUNTED in the drawer
       last night, not the book figure. Carrying the book figure repeated a
       shortage every day after it, as if the missing cash were still there.
       And it is the calendar day before, loaded if need be — not whichever
       earlier day happened to be in memory. */
    'carrycash':async()=>{
      const prev=shiftDate(S.date,-1);
      if(!S.loadedDates.has(prev)){ await loadRange(prev,prev); }
      const pd=S.days[prev];
      const has=pd&&((pd.shifts&&Object.keys(pd.shifts).length)||pd.cashCounted!=null||num(pd.openingCash));
      if(!has)return toast('Nothing is on record for '+dmy(prev)+'. Enter the opening cash by hand.');
      const c=cashBook(prev), counted=c.counted!==null;
      const v=counted?c.counted:c.closing;
      $('#cb_open').value=v;
      toast('Carried '+money(v)+(counted?', the cash counted on ':', the book closing for ')+dmy(prev)+
        (counted?'':' (cash was not counted that day)')+'. Press Save to confirm.');
    },
    'adddeposit':()=>{
      const amt=num($('#dp_amt').value);
      if(amt<=0)return toast('Enter an amount greater than zero.');
      /* You cannot bank cash that is not in the drawer. Allowed on a
         confirmation, because the drawer may hold cash carried over that was
         never entered as an opening balance. */
      const cb=cashBook(S.date);
      if(amt>cb.closing+0.5&&
         !confirm('The cash book shows only '+money(cb.closing)+' in hand today.\n\n'+
                  'Banking '+money(amt)+' will leave the drawer '+money(amt-cb.closing)+
                  ' short.\n\nRecord it anyway?')) return;
      return mutate(()=>repo.addDeposit(S.date,{amount:amt,bank:$('#dp_bank').value.trim(),
        ref:$('#dp_ref').value.trim()}),'Deposit recorded.');
    },
    'deldeposit':()=>mutate(()=>repo.deleteDeposit(b.dataset.id),'Deposit removed.'),

    /* ---- reports ---- */
    'range':()=>setRange(b.dataset.r),
    'loadperiod':()=>{const {from,to}=reportRange();return loadRange(from,to);},
    'applyrange':()=>{const f=$('#rg_from').value,t=$('#rg_to').value;
      if(f&&t){S.range={from:f,to:t};loadRange(f,t);render();}},
    'copy-shift':()=>copyText(shiftText(S.report.date,S.report.shift)),
    'pdf-shift':()=>pdfShift(S.report.date,S.report.shift),
    'pdf-day':()=>pdfDay(S.report?S.report.date:S.date),
    'export-pl':()=>exportPL(),
    'export-day':()=>exportDayBook(),
    'export-credit':()=>exportCredit(),

    /* ---- rates ---- */
    'rates':()=>openRates(),
    /* Revising the rate for today — or for a day still to come — is the owner
       saying what the rate now IS, so the product's standing rate moves with
       it. Without that, Settings kept showing the old number, the rate board
       and the stock valuation disagreed with the day's own rates, and every
       new day started from a figure nobody had used for weeks. Back-dating a
       correction to a past day still only touches that day. */
    'saverates':()=>{
      const rates={};
      activeProducts().forEach(p=>{rates[p.id]={sell:num($('#rt_s_'+cssId(p.id)).value),
        buy:num($('#rt_b_'+cssId(p.id)).value)};});
      S.modal=null;
      const forward=S.date>=today();
      return mutate(async()=>{
        await repo.saveRates(S.date,rates);
        if(forward){
          for(const p of activeProducts()){
            const r=rates[p.id]; if(!r)continue;
            if(num(p.sell)===num(r.sell)&&num(p.buy)===num(r.buy))continue;
            await repo.saveProduct({...p,sell:r.sell,buy:r.buy});
          }
          await refreshConfig();
        }
      },forward?'Rates revised. Settings now shows the same figures.'
              :'Rates revised for '+dmy(S.date)+' only.');
    },

    /* ---- settings (owner / manager) ---- */
    'savecfg':()=>{
      const c={station:$('#cf_station').value.trim(),brand:$('#cf_brand').value.trim(),
        place:$('#cf_place').value.trim(),
        shifts:$('#cf_shifts').value.split(',').map(s=>s.trim()).filter(Boolean),
        heads:$('#cf_heads').value.split(',').map(s=>s.trim()).filter(Boolean)};
      if(!c.shifts.length)c.shifts=['Day'];
      return mutate(async()=>{ await repo.saveBunkSettings(c); await refreshConfig(); },'Saved.');
    },
    /* Editing the standing rate here while standing on today is the same
       intention as revising it on the rate board, so today moves too. Any
       other date is left alone — you are editing the default, not that day. */
    'saveprods':()=>mutate(async()=>{
      const onToday=S.date>=today();
      const dayRates={...(getDay(S.date).rates||{})};
      let touched=false;
      for(const tr of $$('#view tr[data-pid]')){
        const p=prod(tr.dataset.pid); if(!p)continue;
        const upd={...p};
        $$('[data-pf]',tr).forEach(i=>{const f=i.dataset.pf;
          upd[f]=(f==='sell'||f==='buy')?num(i.value):i.value.trim();});
        await repo.saveProduct(upd);
        if(onToday&&(num(upd.sell)!==num(p.sell)||num(upd.buy)!==num(p.buy))){
          dayRates[p.id]={sell:num(upd.sell),buy:num(upd.buy)}; touched=true;
        }
      }
      if(touched){ await repo.ensureDay(S.date,dayRates); await repo.saveRates(S.date,dayRates); }
      await refreshConfig();
    },'Products saved.'),
    /* Used to insert a placeholder with the fixed code "new". The database
       allows each code once per bunk, archived products included, so the
       first press worked and every press after it failed. A form now asks
       for the real figures and the code is made unique. */
    'addprod':()=>openProdForm(),
    'saveprod':()=>saveProdForm(),
    'delprod':()=>mutate(async()=>{ await repo.archiveProduct(b.dataset.id); await refreshConfig(); },'Product removed.'),
    'savetanks':()=>mutate(async()=>{
      for(const tr of $$('#view tr[data-tid]')){
        const t=tank(tr.dataset.tid); if(!t)continue;
        const upd={...t};
        $$('[data-tf]',tr).forEach(i=>{const f=i.dataset.tf;
          upd[f]=['capacity','stock','min'].includes(f)?num(i.value):i.value.trim();});
        await repo.saveTank(upd);
      }
      await refreshConfig();
    },'Tanks saved.'),
    'addtank':()=>mutate(async()=>{
      await repo.saveTank({name:'Tank '+(S.tanks.length+1),product:activeProducts()[0]?.id,
        capacity:10000,min:1500,sort:S.tanks.length+1});
      await refreshConfig();
    },'Tank added.'),
    'loadaudit':async()=>{
      try{ S.audit=await repo.loadAudit(200); }
      catch(e){ S.audit=/bunk_audit|schema cache|does not exist/i.test(e.message||'')
        ?'The activity log needs supabase/fixes_nov.sql to be run in the Supabase SQL editor.'
        :(e.message||'Could not load the activity log.'); }
      render();
    },
    'openstock':()=>{
      const tid=$('#os_tank').value, t=tank(tid), raw=$('#os_qty').value.trim(), q=num(raw);
      if(!t)return toast('Pick a tank.');
      if(raw===''||q<0)return bad('#os_qty','Enter the litres in the tank.');
      if(q>num(t.capacity))return bad('#os_qty',t.name+' holds only '+nf(t.capacity,0)+' L.');
      return mutate(async()=>{ await repo.setOpeningStock(tid,q); await refreshConfig(); },
        t.name+' opening stock set to '+nf(q,0)+' L.');
    },
    'deltank':()=>mutate(async()=>{ await repo.archiveTank(b.dataset.id); await refreshConfig(); },'Tank removed.'),
    'savenoz':()=>mutate(async()=>{
      for(const tr of $$('#view tr[data-nid]')){
        const n=nozzle(tr.dataset.nid); if(!n)continue;
        const upd={...n};
        $$('[data-nf]',tr).forEach(i=>upd[i.dataset.nf]=i.value.trim());
        await repo.saveNozzle(upd);
      }
      await refreshConfig();
    },'Nozzles saved.'),
    'addnoz':()=>mutate(async()=>{
      await repo.saveNozzle({name:'DU-? / N'+(activeNozzles().length+1),
        product:activeProducts()[0]?.id,tank:S.tanks[0]?.id,sort:activeNozzles().length+1});
      await refreshConfig();
    },'Nozzle added.'),
    'delnoz':()=>mutate(async()=>{ await repo.archiveNozzle(b.dataset.id); await refreshConfig(); },'Nozzle removed.'),

    /* ---- team ---- */
    'addmember':()=>{
      if(!SHOW_TEAM)return;
      const em=$('#mb_email').value.trim(), role=$('#mb_role').value;
      if(!em)return toast('Enter their BunkSoft email.');
      return mutate(async()=>{ await repo.addMember(em,role); S.members=await repo.members(); },'Access granted to '+em+'.');
    },
    'delmember':()=>{ if(!SHOW_TEAM)return;
      return mutate(async()=>{ await repo.removeMember(b.dataset.id); S.members=await repo.members(); },'Access removed.'); },

    /* ---- demo data ---- */
    'seeddemo':()=>{
      if(!confirm('Load 14 days of sample figures into this bunk? Use a test bunk, not a live one.'))return;
      return mutate(async()=>{
        await seedDemoData((n,t)=>{ const el=$('#seedProg'); if(el)el.textContent='Day '+n+' of '+t+'…'; });
        await refreshConfig();
        await loadRange(shiftDate(today(),-45),today());
      },'Sample data loaded.');
    }
  };
  if(!A[act])return;
  e.preventDefault();
  if(MANAGER_ONLY.has(act)&&!repo.canConfigure())return toast('Only the owner or a manager can do that.');
  if(DATED.has(act)){ const why=readOnlyReason(); if(why)return toast(why); }
  await A[act]();
});

/* ids from Postgres are uuids with dashes — fine in CSS selectors only if escaped */
const cssId=s=>String(s).replace(/[^a-zA-Z0-9_-]/g,'_');

function setRange(r){
  const t=S.date;
  if(r==='mtd')S.range={from:monthStart(t),to:t};
  else if(r==='30')S.range={from:shiftDate(t,-29),to:t};
  else if(r==='last'){const d=new Date(t+'T12:00:00');d.setDate(1);d.setDate(0);const to=iso(d);S.range={from:monthStart(to),to};}
  else if(r==='fy'){const y=+t.slice(0,4),m=+t.slice(5,7);const fy=m>=4?y:y-1;S.range={from:fy+'-04-01',to:t};}
  loadRange(S.range.from,S.range.to); render();
}

/* ---- shift save ----
   Nothing is written until every reading can be true. A closing below its
   opening is either a typo or a totalizer that wrapped past all nines; the
   operator says which, and a wrap is recorded as litres rather than being
   floored away. */
function readMeterRows(){
  const rows=[];
  $$('#nozTable tbody tr[data-noz]').forEach(tr=>{
    const g=f=>num($(`input[data-fld="${f}"]`,tr)?.value);
    /* A blank closing box is "not read yet", not a reading of 0. Read as 0 it
       fell below the opening and the app offered it as a meter rollover — one
       hurried OK booked a whole wrap of the totalizer as sold (D-2). */
    const blank=String($(`input[data-fld="close"]`,tr)?.value??'').trim()==='';
    const open=g('open');
    rows.push({tr,id:tr.dataset.noz,noz:nozzle(tr.dataset.noz),blank,
      open,close:blank?open:g('close'),test:g('test'),roll:g('roll')});
  });
  return rows;
}
/* 10^digits for the meter: an eight-digit head wrapping at 99,999,999 gives
   back 100,000,000 litres. Taken from the width of the opening reading. */
const wrapSpan=open=>Math.pow(10,Math.max(4,String(Math.floor(Math.abs(open))).length));

/* Litres cannot come out of a tank that is empty. Letting the reading through
   drives the book figure further below nothing and books a margin on fuel that
   was never bought — and the forecourt finds out weeks later, in the P&L.
   Book stock is one live figure rather than one per day, so this can only
   speak for today; a shift being entered for a past date is judged by its
   readings alone, as before. */
function emptyTanksInUse(){
  const used={};
  activeNozzles().forEach(n=>{ if(n.tank)used[n.tank]=1; });
  /* Named in the order the tanks are listed everywhere else, not in whatever
     order the nozzles happen to come back in. */
  return S.tanks.filter(t=>used[t.id]&&stockOf(t)<=0);
}
function checkTanks(rows){
  if(S.date!==today())return null;
  for(const r of rows){
    if(!r.noz)continue;
    const moved=Math.max(0,r.close+r.roll-r.open-r.test);
    if(moved<=0)continue;
    const t=tank(r.noz.tank);
    if(t&&stockOf(t)<=0)
      return t.name+' is empty, so '+r.noz.name+' cannot have sold '+nf(moved,2)+' L. '+
        'Record the decantation that filled it, or a dip if the book figure is wrong.';
  }
  return null;
}

function checkMeters(rows){
  for(const r of rows){
    const name=r.noz?r.noz.name:'This nozzle';
    if(r.blank){ if(r.test>0)return name+': enter the closing reading before any test litres.'; continue; }
    if(r.open<0||r.close<0)return name+': a meter reading cannot be negative.';
    if(r.test<0)return name+': test litres cannot be negative.';
    let moved=r.close+r.roll-r.open;
    if(moved<0){
      const span=wrapSpan(r.open);
      if(r.close+span-r.open>=0&&confirm(name+': the closing reading ('+nf(r.close,2)+
         ') is below the opening ('+nf(r.open,2)+').\n\nDid the totalizer roll over past all nines?\n\n'+
         'OK records a rollover of '+nf(span,0)+' L, giving '+nf(r.close+span-r.open-r.test,2)+
         ' L sold.\nCancel lets you correct the reading.')){
        r.roll=span;
        const el=$('input[data-fld="roll"]',r.tr); if(el)el.value=String(span);
        moved=r.close+r.roll-r.open;
      } else {
        return name+': the closing reading is below the opening. Correct it, or confirm a rollover.';
      }
    }
    if(r.test>moved)return name+': test litres ('+nf(r.test,2)+') exceed the '+nf(moved,2)+
      ' litres that passed this meter.';
  }
  return null;
}

function saveShift(close){
  const day=getDay(S.date), nm=S.shift;
  const sh=day.shifts[nm]||blankShift();
  const wasClosed=!!sh.closed;
  if(wasClosed&&!repo.canConfigure())
    return toast('This shift is closed and handed over. Only the owner or a manager can change it.');
  /* H-3: a negative collection is never a real figure. */
  for(const [id,label] of [['#f_cash','Cash'],['#f_card','Card'],['#f_upi','UPI'],['#f_bank','Bank transfer'],
                           ['#f_other','Lube / other sale'],['#f_othercost','Its cost']]){
    if(num($(id)?.value)<0)return bad(id,label+' cannot be negative.');
  }
  const rows=readMeterRows();
  const badRead=checkMeters(rows);
  if(badRead){ toast(badRead); return; }
  /* An empty tank stops the operator outright. An owner or manager can still
     put the reading through — a bunk that started using BunkSoft mid-month has
     fuel in the ground that the book has never been told about, and refusing
     every shift until someone works out the opening figure would shut the
     forecourt. They are told exactly what it costs before they agree. */
  const dry=checkTanks(rows);
  if(dry){
    if(!repo.canConfigure()){ toast(dry); return; }
    if(!confirm(dry+'\n\nSaving anyway will take the book stock further below zero '+
      'and value these litres against fuel that was never recorded as bought.\n\n'+
      'Save it anyway?')) return;
  }

  const closing=close?true:$('#f_closed').value==='1';
  /* Closing a shift with a nozzle not read is almost always a missed box.
     Say which, and let them confirm it really sold nothing. */
  if(closing){
    const unread=rows.filter(r=>r.blank&&r.noz&&!r.noz.archived);
    if(unread.length&&!confirm('No closing reading for '+unread.map(r=>r.noz.name).join(', ')+'.\n\n'+
       'OK records '+(unread.length>1?'them':'it')+' as no sale (closing = opening).\n'+
       'Cancel lets you enter the reading.'))return;
  }
  /* A shift cannot be closed against a rate card that is not set: the sale
     would be valued at zero and the handover would show the whole take as
     short. The margin needs the purchase rate too, but that is a warning. */
  if(closing){
    const sold={}; rows.forEach(r=>{const q=Math.max(0,r.close+r.roll-r.open-r.test);
      if(q>0&&r.noz)sold[r.noz.product]=(sold[r.noz.product]||0)+q;});
    const rates=day.rates||{};
    const noSell=Object.keys(sold).filter(pid=>!num(rates[pid]?.sell));
    if(noSell.length){
      toast('Set today\'s selling rate for '+noSell.map(pid=>prod(pid).short).join(', ')+
            ' before closing this shift.');
      return;
    }
    const noBuy=Object.keys(sold).filter(pid=>!num(rates[pid]?.buy));
    if(noBuy.length&&!confirm('No purchase rate is set for '+noBuy.map(pid=>prod(pid).short).join(', ')+
        '.\n\nThe shift will close correctly, but the margin cannot be worked out until you enter it under Revise rates.\n\nClose the shift anyway?')) return;
  }

  sh.operator=$('#f_operator').value.trim();
  sh.closed=closing;
  /* Stamp the close time once. The database keeps closed_at, and db.js falls
     back to now() whenever closedAtISO is absent — so without carrying the
     original forward, every later edit to a closed shift would quietly move
     its closing time to the moment of the edit. */
  if(!sh.closed) sh.closedAtISO=null;
  else if(!sh.closedAtISO) sh.closedAtISO=new Date().toISOString();
  sh.cash=num($('#f_cash').value); sh.card=num($('#f_card').value);
  sh.upi=num($('#f_upi').value);   sh.bank=num($('#f_bank').value);
  sh.other={amount:num($('#f_other').value),cost:num($('#f_othercost').value),note:sh.other?.note||''};
  sh.readings=sh.readings||{};
  rows.forEach(r=>{ sh.readings[r.id]={open:r.open,close:r.close,test:r.test,rollover:r.roll}; });
  /* Freeze the rate card onto the shift as it closes, so a later revision
     does not restate a handover that has already been signed. */
  /* Frozen at the FIRST close and kept through a reopen, so re-closing a
     shift does not restate it at whatever the rates are now (M-4). */
  if(sh.closed&&!sh.ratesAtClose)sh.ratesAtClose=clone(day.rates||currentRates());
  day.shifts[nm]=sh;
  S.openUnlocked=false;          /* relock as soon as the correction is saved */
  /* The database recalculates tank stock from the readings we send. */
  /* D-1: if the save fails — a dropped connection, a refusal — the database
     has kept nothing of it (one transaction), so keep what the operator typed
     on screen to try again, and put the status back as it was. Reloading
     from the database here used to wipe every reading they had entered. */
  const typed={closed:wasClosed,closedAtISO:sh.closedAtISO};
  return mutate(async()=>{
    await repo.ensureDay(S.date,day.rates&&Object.keys(day.rates).length?day.rates:currentRates());
    /* nozzlesFor, not the active list: a retired nozzle this shift still has
       a reading for must keep being written, or its litres vanish. */
    await repo.saveShift(S.date,nm,sh,nozzlesFor(sh),day.rates||currentRates());
    clearShiftDraft();                 /* saved: the screen now shows the database */
  },'',{keepOnFail:e=>{
    if(e&&e.code==='stale')return false;        /* their entries win: reload */
    sh.closed=typed.closed; if(!typed.closed)sh.closedAtISO=null;
    return true;
  }}).then(ok=>{
    if(!ok)return;
    if(sh.closed&&(close||!wasClosed)){ openShiftReport(S.date,nm); toast(nm+' shift closed.'); }
    else toast('Shift saved.');
  });
}

function addCredit(){
  const day=getDay(S.date), nm=S.shift;
  const cid=$('#cr_cust').value, pid=$('#cr_prod').value, qty=num($('#cr_qty').value);
  const rate=num(day.rates[pid]?.sell);
  let amt=num($('#cr_amt').value); if(!amt&&qty)amt=r2(qty*rate);
  if(qty<0)return bad('#cr_qty','Litres cannot be negative.');
  if(num($('#cr_amt').value)<0)return bad('#cr_amt','The amount cannot be negative.');
  if(amt<=0)return toast('Enter litres or an amount.');
  const c=cust(cid); if(!c)return toast('Pick a customer.');
  /* M-3: litres and amount typed separately must agree with the rate board,
     or the slip bills one figure and the stock moves by another. */
  if(qty>0&&num($('#cr_amt').value)>0&&rate>0&&Math.abs(amt-qty*rate)>1&&
     !confirm(nf(qty,2)+' L of '+prod(pid).short+' at '+money(rate)+' is '+money(qty*rate)+
              ', but the slip says '+money(amt)+'.\n\nSave the slip at '+money(amt)+' anyway?'))return;
  /* A credit limit that is never enforced is a limit in name only. The owner
     can still allow it — the point is that it is a decision, not an accident. */
  const limit=num(c.limit);
  /* M-2: going over a limit is the owner's decision, not the forecourt's. */
  if(limit&&num(c.balance)+amt>limit&&!repo.canConfigure())
    return toast(c.name+' would be '+money(num(c.balance)+amt-limit)+' over the credit limit of '+money(limit)+
                 '. Only the owner or a manager can allow that.');
  if(limit&&num(c.balance)+amt>limit&&
     !confirm(c.name+' has a credit limit of '+money(limit)+' and owes '+money(c.balance)+'.\n\n'+
              'This slip takes the outstanding to '+money(num(c.balance)+amt)+
              ', which is '+money(num(c.balance)+amt-limit)+' over the limit.\n\nIssue it anyway?')) return;
  const sh=day.shifts[nm];
  return mutate(async()=>{
    let shiftId=sh&&sh.id;
    if(!shiftId){   /* a slip before the shift is saved still needs a shift row */
      await repo.ensureDay(S.date,currentRates());
      shiftId=await repo.saveShift(S.date,nm,sh||blankShift(),activeNozzles(),day.rates||currentRates());
    }
    await repo.addCreditSlip(S.date,shiftId,{cust:cid,product:pid,qty,amount:amt,
      vehicle:c.vehicle||'',slip:$('#cr_slip').value.trim()});
  },'Credit slip added to '+c.name+'.');
}

function addReceipt(){
  const tid=$('#rc_tank').value, qty=num($('#rc_qty').value), rate=num($('#rc_rate').value);
  /* Both figures are required. The rate used to be optional and defaulted to
     nothing, which quietly valued the delivery at zero and made every margin
     after it wrong — easier to let through than to find afterwards. */
  if($('#rc_qty').value.trim()===''||qty<=0)return bad('#rc_qty','Enter the quantity decanted.');
  if($('#rc_rate').value.trim()==='')return bad('#rc_rate','Enter the invoice rate — it sets the purchase cost for margin.');
  if(rate<=0)return bad('#rc_rate','The purchase rate must be more than zero.');
  const t=tank(tid); if(!t)return toast('Pick a tank.');
  /* A decantation larger than the tank can hold is not a judgement call — the
     fuel physically will not go in. It used to be a confirmation, which meant
     a mis-keyed 80,000 for 8,000 went through on a reflex OK and left the
     tank holding more than it can. Refused outright now, with the one
     legitimate way out named: if the book figure itself is wrong, a dip
     corrects it and leaves a trail. */
  const cap=num(t.capacity), room=r2(cap-num(t.stock));
  if(cap&&qty>room){
    return toast(t.name+' holds '+nf(cap,0)+' L and already has '+nf(t.stock,0)+' L in it, '+
      'so only '+nf(Math.max(0,room),0)+' L will fit. If the book figure is wrong, record a dip first.');
  }
  return mutate(()=>repo.addReceipt(S.date,{tank:tid,product:t.product,qty,rate,
    invoice:$('#rc_inv').value.trim(),truck:$('#rc_truck').value.trim()}),
    nf(qty,0)+' L decanted into '+t.name+'.');
}
/* Add stock (Dec 2026): litres put into a tank, added to the book figure on
   screen — 2,400 + 1,000 = 3,400 — and nothing else. The database starts from
   the figure shown, which is never below zero, and refuses an overfill. */
function addStock(){
  const tid=$('#as_tank').value, t=tank(tid); if(!t)return toast('Pick a tank.');
  if($('#as_qty').value.trim()==='')return bad('#as_qty','Enter the litres to add.');
  const qty=num($('#as_qty').value);
  if(!(qty>0))return bad('#as_qty','Enter the litres to add — more than zero.');
  const have=stockOf(t), room=num(t.capacity)-have;
  if(num(t.capacity)&&qty>room+0.5)
    return bad('#as_qty',t.name+' holds '+nf(t.capacity,0)+' L and has '+nf(have,0)+' L, so at most '+nf(Math.max(0,room),0)+' L more can go in.');
  const note=$('#as_note').value.trim();
  let res=null;
  return mutate(async()=>{ res=await repo.addStock(S.date,{tank:tid,qty,note}); })
    .then(ok=>{ if(ok&&res)toast(nf(res.added,0)+' L added to '+t.name+' — '+nf(res.before,0)+' L → '+nf(res.after,0)+' L.'); });
}
function stockPreview(){
  const el=$('#as_preview'); if(!el)return;
  const t=tank($('#as_tank')?.value), q=num($('#as_qty')?.value);
  if(!t||!(q>0)){el.hidden=true;return;}
  const have=stockOf(t), after=have+q, over=num(t.capacity)&&after>num(t.capacity)+0.5;
  el.hidden=false; el.className='preview'+(over?' bad':'');
  el.innerHTML=over?`${esc(t.name)} holds ${nf(t.capacity,0)} L — only ${nf(Math.max(0,num(t.capacity)-have),0)} L more fits.`
    :`${esc(t.name)}: <b>${nf(have,0)} L</b> + ${nf(q,0)} L = <b>${nf(after,0)} L</b>`;
}
/* The dip SETS the tank, so the book figure it is compared against must be the
   one in the database at that instant, not the one this browser last saw. The
   repository asks the server to read it inside the same statement. */
function addDip(){
  const tid=$('#dp_tank').value;
  if($('#dp_qty').value.trim()==='')return bad('#dp_qty','Enter the dip quantity.');
  const dip=num($('#dp_qty').value), t=tank(tid); if(!t)return toast('Pick a tank.');
  if(dip<0)return bad('#dp_qty','A dip cannot be negative.');
  /* A tank cannot measure more than it holds. */
  if(num(t.capacity)&&dip>num(t.capacity)){
    return toast(t.name+' holds '+nf(t.capacity,0)+' L, so it cannot dip at '+nf(dip,0)+' L. '+
      'Check the figure, or correct the capacity under Settings.');
  }
  let res=null;
  return mutate(async()=>{ res=await repo.addDip(S.date,{tank:tid,dip}); })
    .then(ok=>{
      if(!ok)return;
      const v=res&&res.variation!=null?Number(res.variation):dip-num(t.stock);
      toast(Math.abs(v)<0.5?'Dip matches the book figure.'
        :(v>0?'Gain of '+nf(v,0)+' L recorded.':'Loss of '+nf(Math.abs(v),0)+' L recorded.'));
    });
}

/* ---- modals ---- */
/* The scrim closes on a click on ITSELF (handled in the click dispatcher).
   Never stop propagation inside the modal — the buttons rely on the
   document-level dispatcher, and swallowing the event makes them all dead. */
const wrapModal=(title,body,footer)=>()=>`<div class="scrim"><div class="modal" role="dialog" aria-modal="true">
  <div class="ph"><h2>${title}</h2><span class="spacer"></span><button class="x" data-act="closemodal">✕</button></div>
  <div class="pb">${body}</div>${footer?`<div class="pb" style="border-top:1px solid var(--line);display:flex;gap:10px;justify-content:flex-end">${footer}</div>`:''}</div></div>`;
function openRates(){
  const day=getDay(S.date);
  S.modal=wrapModal('Revise rates · '+dmy(S.date),
    `<div class="setupnote" style="margin:0 0 12px">Oil companies revise the retail price at 6 a.m. Changing it here applies to this date only; Setup holds the standing rate for new days.</div>`+
    activeProducts().map(p=>`<div class="fr" style="margin-bottom:10px">
      <label class="f"><span>${esc(p.name)} — selling ₹/L</span><input type="number" step="0.01" id="rt_s_${cssId(p.id)}" value="${day.rates[p.id]?.sell||0}"></label>
      <label class="f"><span>Purchase ₹/L</span><input type="number" step="0.01" id="rt_b_${cssId(p.id)}" value="${day.rates[p.id]?.buy||0}"></label>
    </div>`).join(''),
    `<button class="btn ghost" data-act="closemodal">Cancel</button><button class="btn" data-act="saverates">Save rates</button>`);
  render();
}
/* ---- products ---- */
function openProdForm(){
  if(!repo.canConfigure())return toast('Only the owner or a manager can add products.');
  const req='<b class="req" title="Required">*</b>';
  S.modal=wrapModal('New product',
    `<div class="fr">
      <label class="f"><span>Product name ${req}</span><input type="text" id="np_name" maxlength="40" placeholder="e.g. Speed 97"></label>
      <label class="f"><span>Short name ${req}</span><input type="text" id="np_short" maxlength="8" placeholder="e.g. SP97"></label>
      <label class="f"><span>Selling rate ₹/L</span><input type="number" step="0.01" min="0" id="np_sell" placeholder="optional"></label>
      <label class="f"><span>Purchase rate ₹/L</span><input type="number" step="0.01" min="0" id="np_buy" placeholder="optional"></label>
    </div>
    <div class="setupnote" style="margin:12px 0 0">Rates can be left blank and set later on the rate board.
      To sell it, add a tank for it under Tanks and point a nozzle at that tank.</div>`,
    `<button class="btn ghost" data-act="closemodal">Cancel</button><button class="btn" data-act="saveprod">Add product</button>`);
  render();
}
/* A code free among ALL this bunk's products, archived ones too: the
   database's unique (bunk_id, code) counts those as well. */
function freeProductCode(short){
  const base=(String(short).toLowerCase().replace(/[^a-z0-9]/g,'')||'prod').slice(0,12);
  const taken=new Set((S.config.products||[]).map(p=>String(p.code)));
  if(!taken.has(base))return base;
  for(let i=2;i<1000;i++){ if(!taken.has(base+i))return base+i; }
  return base+Date.now().toString(36);
}
function saveProdForm(){
  const name=$('#np_name').value.trim(), short=$('#np_short').value.trim().toUpperCase();
  const sell=num($('#np_sell').value), buy=num($('#np_buy').value);
  if(!name)return bad('#np_name','Enter the product name.');
  if(!short)return bad('#np_short','Enter a short name, as it should appear on the rate board.');
  const clash=activeProducts().find(p=>String(p.short).toUpperCase()===short);
  if(clash)return bad('#np_short',clash.name+' already uses the short name '+short+'.');
  /* Rates are optional (Dec 2026): blank is 0, set later on the rate board. */
  if(sell<0)return bad('#np_sell','A rate cannot be negative.');
  if(buy<0)return bad('#np_buy','A rate cannot be negative.');
  if(sell>0&&buy>sell&&!confirm('The purchase rate '+money(buy)+' is above the selling rate '+money(sell)+
     '.\n\nEvery litre would sell at a loss. Add it anyway?'))return;
  S.modal=null;
  return mutate(async()=>{
    const res=await repo.saveProduct({name,short,sell,buy,code:freeProductCode(short),
      sort:(activeProducts().length||0)+1});
    /* Today's rate board is a saved copy; put the new product on it too, so a
       shift can close without "no selling rate set". */
    if(S.date>=today()&&res&&res.id){
      const dayRates={...(getDay(S.date).rates||currentRates()),[res.id]:{sell,buy}};
      await repo.ensureDay(S.date,dayRates); await repo.saveRates(S.date,dayRates);
    }
    await refreshConfig();
  },name+' added. Add a tank for it to start selling.');
}

function openCust(){
  S.modal=wrapModal('New credit account',
    `<div class="fr">
      <label class="f"><span>Name</span><input type="text" id="cu_name" placeholder="Firm or person"></label>
      <label class="f"><span>Phone</span><input type="tel" id="cu_phone" placeholder="98xxx xxxxx"></label>
      <label class="f"><span>Vehicle no.</span><input type="text" id="cu_veh" placeholder="TN 37 …"></label>
      <label class="f"><span>Credit limit ₹</span><input type="number" id="cu_limit" placeholder="0"></label>
      <label class="f"><span>Opening balance ₹</span><input type="number" id="cu_open" placeholder="0"></label>
    </div>`,
    `<button class="btn ghost" data-act="closemodal">Cancel</button><button class="btn" data-act="savecust">Add account</button>`);
  render();
}
function saveCustForm(){
  const name=$('#cu_name').value.trim(); if(!name)return toast('Enter a name.');
  const c={name,phone:$('#cu_phone').value.trim(),vehicle:$('#cu_veh').value.trim(),
    limit:num($('#cu_limit').value),opening:num($('#cu_open').value)};
  S.modal=null;
  return mutate(()=>repo.addCustomer(c),name+' added.');
}
function openPay(id){
  const c=cust(id); if(!c)return;
  S.modal=wrapModal('Receive from '+esc(c.name),
    `<div class="setupnote" style="margin:0 0 12px">Outstanding today: <b class="num">${money(c.balance)}</b></div>
     <div class="fr">
      <label class="f"><span>Amount ₹</span><input type="number" step="0.01" id="pm_amt" data-cust="${esc(id)}" placeholder="0"></label>
      <label class="f"><span>Mode</span><select id="pm_mode">${PAYMODES.map(m=>`<option>${esc(m)}</option>`).join('')}</select></label>
      <label class="f"><span>Note</span><input type="text" id="pm_note" placeholder="ref no."></label>
     </div>`,
    `<button class="btn ghost" data-act="closemodal">Cancel</button><button class="btn" data-act="savepay">Record receipt</button>`);
  render();
}
function savePayForm(){
  const el=$('#pm_amt'), amt=num(el.value), c=cust(el.dataset.cust);
  if(!c)return toast('Pick a customer.');
  if(amt<=0)return toast('Enter an amount greater than zero.');
  /* Paying more than is owed leaves the account in credit. Legitimate as an
     advance, but worth a glance — it is usually a mistyped figure. */
  if(amt>num(c.balance)+0.5&&
     !confirm(c.name+' owes '+money(c.balance)+'.\n\nReceiving '+money(amt)+' leaves '+
              money(amt-num(c.balance))+' as an advance.\n\nRecord it anyway?')) return;
  const row={cust:c.id,amount:amt,mode:$('#pm_mode').value,note:$('#pm_note').value.trim()};
  S.modal=null;
  const before=num(c.balance);
  return mutate(()=>repo.addPayment(S.date,row),money(amt)+' received from '+c.name+'.')
    .then(ok=>{
      if(!ok)return;
      /* Hand them the slip straight away. The newest payment for this
         customer on this date is the one just written. */
      return ensureLedger(c.id).then(L=>{
        const t=(L?L.rows:[]).find(x=>x.type==='payment'&&x.date===S.date
          &&Math.abs(num(x.amount)-amt)<0.01);
        if(t)openPayReceipt(c.id,t.id);
        else toast('Receipt saved. Open it from the Receipts list below.');
      });
    });
}
/* ============================ payment receipt ============================
   A credit customer rarely clears the whole outstanding — they pay what they
   have and the rest carries. The slip they walk away with has to say all
   three figures, or the next argument is about which one was agreed.

   Everything here is derived from the ledger, so an old receipt reprints
   exactly as it was issued: txn.bal is the balance AFTER that entry, and the
   balance before it is simply that plus what was paid. */

/* Indian numbering, for the "Rupees ... only" line every receipt carries. */
const ONES=['','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve',
  'Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen'];
const TENS=['','','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety'];
function under100(n){ return n<20?ONES[n]:(TENS[Math.floor(n/10)]+(n%10?' '+ONES[n%10]:'')); }
function under1000(n){
  const h=Math.floor(n/100), r=n%100;
  return (h?ONES[h]+' Hundred'+(r?' ':''):'')+(r?under100(r):'');
}
function inWords(amount){
  let n=Math.floor(Math.abs(Number(amount)||0));
  const paise=Math.round((Math.abs(Number(amount)||0)-n)*100);
  if(n===0&&!paise)return 'Zero';
  const parts=[];
  const take=(div,label)=>{const q=Math.floor(n/div); if(q){parts.push(under1000(q)+' '+label); n%=div;}};
  take(10000000,'Crore'); take(100000,'Lakh'); take(1000,'Thousand');
  if(n)parts.push(under1000(n));
  let out=parts.join(' ').replace(/\s+/g,' ').trim();
  if(paise)out+=' and '+under100(paise)+' Paise';
  return out;
}

/* A stable number for the slip: the same payment always reprints the same
   one, and it carries its date. */
const receiptNo=(txn)=>'RC-'+String(txn.date||'').replace(/-/g,'').slice(2)+'-'+
  String(txn.id||'').replace(/[^a-zA-Z0-9]/g,'').slice(-5).toUpperCase();

function payData(custId,txnId){
  const c=cust(custId); if(!c)return null;
  const L=ledgerOf(custId);
  const txn=(L?L.rows:[]).find(t=>t.id===txnId&&t.type==='payment');
  if(!txn)return null;
  const after=num(txn.bal), paid=num(txn.amount);
  return {c,txn,paid,before:r2(after+paid),after:r2(after)};
}
async function openPayReceipt(custId,txnId){
  if(!ledgerOf(custId)){ try{ await ensureLedger(custId); }catch(e){ return toast(e.message||'Could not load the ledger.'); } }
  if(!payData(custId,txnId))return toast('That receipt is no longer on record.');
  S.report={pay:{cust:custId,txn:txnId}}; S.modal=vPayReceipt; render();
}

function vPayReceipt(){
  const d=payData(S.report.pay.cust,S.report.pay.txn);
  if(!d)return '<div class="scrim"><div class="modal"><div class="pb">That receipt is no longer on record.</div></div></div>';
  const {c,txn,paid,before,after}=d;
  const settled=after<=0.5;
  return `<div class="scrim"><div class="modal"><div class="rpt">
    <div class="rpthead">
      <div class="rt">${esc(S.config.station||'BunkSoft')}</div>
      <div class="rs">${esc([S.config.brand,S.config.place].filter(Boolean).join(' · '))}</div>
      <div class="rb">Payment receipt</div>
      <div class="rs" style="margin-top:8px">No. ${esc(receiptNo(txn))} · ${dmy(txn.date)}</div>
    </div>

    <div class="rsec">Received from</div>
    <div class="rline"><span>Name</span><span><b>${esc(c.name)}</b></span></div>
    ${c.vehicle?`<div class="rline"><span>Vehicle</span><span>${esc(c.vehicle)}</span></div>`:''}
    ${c.phone?`<div class="rline"><span>Phone</span><span>${esc(c.phone)}</span></div>`:''}
    <div class="rline"><span>Mode</span><span>${esc(txn.label||'Cash')}</span></div>

    <div class="rsec">Account</div>
    <div class="rline"><span>Outstanding before this payment</span><span>${money2(before)}</span></div>
    <div class="rline big" style="background:var(--good-soft);color:var(--good)">
      <span>Amount received</span><span>${money2(paid)}</span></div>
    <div class="rline" style="padding-top:0;color:var(--ink-3);font-size:12px">
      <span>Rupees ${esc(inWords(paid))} only</span><span></span></div>
    <div class="rline big" style="background:${settled?'var(--good-soft)':'var(--bad-soft)'};color:${settled?'var(--good)':'var(--bad)'}">
      <span>${settled?'Balance — account settled':'Balance still due'}</span><span>${money2(Math.max(0,after))}</span></div>
    ${after<-0.5?`<div class="rline"><span>Advance held</span><span>${money2(Math.abs(after))}</span></div>`:''}

    <div class="rsign"><div>Customer signature</div><div>Received by${SESSION_EMAIL?' · '+esc(SESSION_EMAIL):''}</div></div>
  </div>
  <div class="pb" style="border-top:1px solid var(--line);display:flex;gap:9px;justify-content:flex-end;flex-wrap:wrap">
    <button class="btn ghost" data-act="closemodal">Close</button>
    <button class="btn ghost" data-act="copy-pay">Copy for WhatsApp</button>
    <button class="btn" data-act="pdf-pay">Download PDF</button>
  </div></div></div>`;
}

function payText(){
  const d=payData(S.report.pay.cust,S.report.pay.txn); if(!d)return '';
  const {c,txn,paid,before,after}=d; const L=[];
  L.push('*'+(S.config.station||'BunkSoft')+'*');
  if(S.config.place)L.push(S.config.place);
  L.push('');
  L.push('*PAYMENT RECEIPT*');
  L.push('No. '+receiptNo(txn)+'  ·  '+dmy(txn.date));
  L.push('');
  L.push('Received from: '+c.name);
  if(c.vehicle)L.push('Vehicle: '+c.vehicle);
  L.push('Mode: '+(txn.label||'Cash'));
  L.push('');
  L.push('Outstanding before  '+money2(before));
  L.push('*Amount received    '+money2(paid)+'*');
  L.push('Rupees '+inWords(paid)+' only');
  L.push(after<=0.5?'*Balance            NIL — settled*':'*Balance still due   '+money2(Math.max(0,after))+'*');
  L.push('');
  L.push('Thank you.');
  return L.join('\n');
}

async function pdfPayReceipt(){
  let lib; try{ lib=await pdfReady(); }catch(e){ return toast('Could not load the PDF library. Check the connection and try again.'); }
  const d=payData(S.report.pay.cust,S.report.pay.txn); if(!d)return;
  const {c,txn,paid,before,after}=d;
  const doc=new lib.jsPDF({unit:'pt',format:'a4'});
  let y=pdfHead(doc,'PAYMENT RECEIPT','No. '+receiptNo(txn)+'   ·   '+dmy(txn.date));
  y=pdfCards(doc,y,[
    {k:'Amount received',v:R(paid),s:txn.label||'Cash',tint:[226,245,236],ink:[14,122,78]},
    {k:'Outstanding before',v:R(before),s:'as it stood',tint:[228,238,253],ink:BLUE},
    {k:after<=0.5?'Balance':'Balance still due',v:after<=0.5?'NIL':R(Math.max(0,after)),
      s:after<=0.5?'account settled':'carried forward',
      tint:after<=0.5?[226,245,236]:[252,228,233],ink:after<=0.5?[14,122,78]:[200,30,66]}
  ]);
  y=pdfSec(doc,y,'Received from');
  y=pdfRows(doc,y,[
    ['Name',c.name],
    ...(c.vehicle?[['Vehicle',c.vehicle]]:[]),
    ...(c.phone?[['Phone',c.phone]]:[]),
    ['Payment mode',txn.label||'Cash']
  ]);
  y=pdfSec(doc,y,'Account');
  y=pdfRows(doc,y,[
    ['Outstanding before this payment',R(before)],
    ['Amount received',R(paid),true],
    /* left-aligned as the label: right-aligning a long sentence at the amount
       column would run it back under the one beside it */
    ['Rupees '+inWords(paid)+' only',''],
    [after<=0.5?'Balance — account settled':'Balance still due',
      R(Math.max(0,after)),true, after<=0.5?[14,122,78]:[200,30,66]]
  ]);
  pdfFinish(doc,true,y);
  await savePdf(doc,'receipt-'+receiptNo(txn)+'.pdf');
}

/* The customer's whole statement as a PDF: the same table as the ledger on
   screen, every row of it, newest first, with totals under it. */
async function pdfLedger(id){
  const c=cust(id); if(!c)return;
  let lib; try{ lib=await pdfReady(); }catch(e){ return toast('Could not load the PDF library. Check the connection and try again.'); }
  let L=ledgerOf(id); if(!L){ try{ L=await ensureLedger(id); }catch(e){ return toast(e.message||'Could not load the ledger.'); } }
  const rows=L?L.rows:[];
  const debit=rows.filter(t=>t.type!=='payment').reduce((a,t)=>a+num(t.amount),0);
  const credit=rows.filter(t=>t.type==='payment').reduce((a,t)=>a+num(t.amount),0);
  const over=num(c.limit)&&num(c.balance)>num(c.limit);
  const doc=new lib.jsPDF({unit:'pt',format:'a4'});
  let y=pdfHead(doc,'ACCOUNT STATEMENT','As on '+dmy(today()));
  y=pdfCards(doc,y,[
    {k:'Outstanding',v:R2(c.balance),s:num(c.balance)>0.5?'due from customer':'nothing due',
      tint:num(c.balance)>0.5?[253,241,224]:[226,245,236],ink:num(c.balance)>0.5?[176,96,0]:[14,122,78]},
    {k:'Credit limit',v:num(c.limit)?R(c.limit):'—',s:num(c.limit)?(over?'over limit':'within limit'):'no limit set',
      tint:over?[252,228,233]:[228,238,253],ink:over?[200,30,66]:BLUE},
    {k:'Total debit',v:R2(debit),s:'sales and opening',tint:[228,238,253],ink:BLUE},
    {k:'Total credit',v:R2(credit),s:'payments received',tint:[226,245,236],ink:[14,122,78]}
  ]);
  y=pdfSec(doc,y,'Customer');
  y=pdfRows(doc,y,[
    ['Name',c.name],
    ...(c.vehicle?[['Vehicle',c.vehicle]]:[]),
    ...(c.phone?[['Phone',c.phone]]:[]),
    ['Entries',String(rows.length)+(L&&L.partial?' (most recent only)':'')]
  ]);
  y=pdfSec(doc,y,'Ledger');
  if(rows.length){
    y=pdfTable(doc,y,['Date','Detail','Debit','Credit','Balance'],
      [...rows.map(t=>[t.date?dmy(t.date):'—',t.label||'',
        t.type!=='payment'?R2(t.amount):'',t.type==='payment'?R2(t.amount):'',R2(t.bal)]),
       [{content:'Total',styles:{fontStyle:'bold'}},'',
        {content:R2(debit),styles:{fontStyle:'bold'}},{content:R2(credit),styles:{fontStyle:'bold'}},
        {content:R2(c.balance),styles:{fontStyle:'bold'}}]],
      {0:{cellWidth:62},2:{halign:'right',cellWidth:80},3:{halign:'right',cellWidth:80},4:{halign:'right',cellWidth:86}});
  } else {
    y=pdfRows(doc,y,[['No transactions yet.','']]);
  }
  pdfFinish(doc,false,y);
  const slug=String(c.name).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40)||'customer';
  await savePdf(doc,'ledger-'+slug+'-'+today()+'.pdf');
}

/* A customer's ledger, loaded when it is opened. Kept for the one customer
   on screen; any save clears it, so a reopened ledger is always current. */
function ledgerOf(id){ return S.ledger&&S.ledger.id===id?S.ledger:null; }
async function ensureLedger(id){
  const c=cust(id); if(!c)return null;
  const L=await repo.loadLedger(id,c.balance);
  const rows=L.rows.slice();
  /* The opening balance lives on the account, not as an entry, so the ledger
     never showed it: the rows did not add up to the outstanding figure above
     them. It goes in as the oldest row. Left out when only the most recent
     entries were loaded, where it would sit in the wrong place. */
  if(!L.partial&&num(c.opening)){
    rows.push({id:'opening-'+id,date:rows.length?rows.at(-1).date:'',type:'opening',
      amount:num(c.opening),label:'Opening balance',bal:r2(num(c.opening))});
  }
  S.ledger={id,rows,partial:L.partial};
  return S.ledger;
}
const LEDGER_ON_SCREEN=300;
async function openLedger(id){
  const c=cust(id); if(!c)return;
  let L; try{ L=await ensureLedger(id); }catch(e){ return toast(e.message||'Could not load the ledger.'); }
  const all=L?L.rows:[], rows=all.slice(0,LEDGER_ON_SCREEN);
  S.modal=wrapModal(esc(c.name)+' · ledger',
    `<div class="stats" style="margin:0 0 14px">
      ${stat('Outstanding',money(c.balance),c.vehicle||'—',num(c.balance)>0?'wrn':'')}
      ${stat('Limit',num(c.limit)?money(c.limit):'—',num(c.limit)&&num(c.balance)>num(c.limit)?'over limit':'within limit',num(c.limit)&&num(c.balance)>num(c.limit)?'neg':'')}
      ${stat('Phone',esc(c.phone||'—'),'')}
    </div>
    ${L&&L.partial?`<div class="setupnote" style="margin:0 0 10px">Only the most recent ${nf(all.length,0)} transactions are loaded. The outstanding figure above is the full balance from the database.</div>`
      :all.length>rows.length?`<div class="setupnote" style="margin:0 0 10px">Showing the latest ${rows.length} of ${nf(all.length,0)} entries. The PDF has all of them.</div>`:''}
    <div class="tw" style="max-height:44vh;overflow-y:auto"><table><thead><tr><th>Date</th><th>Detail</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">Balance</th><th></th></tr></thead>
    <tbody>${rows.length?rows.map(t=>`<tr><td class="num">${t.date?dshort(t.date):'—'}</td><td>${esc(t.label||t.ref||'')}</td>
      <td class="r num">${t.type!=='payment'?money(t.amount):''}</td><td class="r num">${t.type==='payment'?money(t.amount):''}</td>
      <td class="r num">${money(t.bal)}</td>
      <td class="r">${t.type==='payment'?`<button class="btn ghost sm" data-act="payreceipt" data-id="${esc(t.id)}" data-cust="${esc(id)}">Receipt</button>`:''}</td></tr>`).join('')
      :'<tr><td colspan="6" class="empty">No transactions yet.</td></tr>'}</tbody></table></div>`,
    `<button class="btn ghost" data-act="closemodal">Close</button><button class="btn ghost" data-act="ledgerpdf" data-id="${esc(id)}">Download PDF</button><button class="btn" data-act="pay" data-id="${esc(id)}">Receive payment</button>`);
  render();
}

/* ============================ reports ============================
   A shift closing report on screen when a shift is closed, and a full
   day sheet as a PDF: readings, sales, credit, stock and expenses. */
function shiftData(date,nm){
  const day=getDay(date), t=shiftTotals(day,nm), byProd={};
  t.lines.forEach(l=>{ if(!l.qty)return;
    const b=byProd[l.noz.product]||(byProd[l.noz.product]={qty:0,amount:0,cost:0});
    /* l.buy is the frozen rate for a closed shift, the live one otherwise. */
    b.qty+=l.qty; b.amount+=l.amount; b.cost+=l.qty*l.buy; });
  return {day,t,byProd};
}
function openShiftReport(date,nm){ S.report={date,shift:nm}; S.modal=vShiftReport; render(); }

function vShiftReport(){
  const {date,shift:nm}=S.report, {day,t,byProd}=shiftData(date,nm), sh=t.sh;
  const prods=Object.keys(byProd);
  return `<div class="scrim"><div class="modal wide"><div class="rpt">
    <div class="rpthead">
      <div class="rt">${esc(S.config.station||'BunkSoft')}</div>
      <div class="rs">${esc([S.config.brand,S.config.place].filter(Boolean).join(' · '))}</div>
      <div class="rb">Shift closing report</div>
      <div class="rs" style="margin-top:8px">${dmy(date)} · ${esc(nm)} shift · Operator ${esc(sh.operator||'—')}${sh.closedAt?' · closed '+esc(sh.closedAt):''}</div>
      ${sh.closed&&sh.ratesAtClose?`<div class="rs" style="margin-top:4px;font-size:11px">Valued at the rates in force when this shift closed.</div>`:''}
    </div>

    <div class="rsec">Nozzle meter readings</div>
    <div class="tw"><table>
      <thead><tr><th>Nozzle</th><th>Product</th><th class="r">Opening</th><th class="r">Closing</th><th class="r">Test</th><th class="r">Sold L</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead>
      <tbody>${t.lines.filter(l=>l.qty||l.close).map(l=>`<tr>
        <td>${esc(l.noz.name)}</td><td>${esc(prod(l.noz.product).short)}</td>
        <td class="r num">${nf(l.open,2)}</td><td class="r num">${nf(l.close,2)}${l.rollover?' <span class="chip" title="Totalizer rolled over">+'+nf(l.rollover,0)+'</span>':''}</td><td class="r num">${l.test?nf(l.test,2):'—'}</td>
        <td class="r num">${nf(l.qty,2)}</td><td class="r num">${nf(l.rate,2)}</td><td class="r num">${money(l.amount)}</td></tr>`).join('')
        ||'<tr><td colspan="8" class="empty">No readings recorded.</td></tr>'}
        <tr class="totalrow"><td colspan="5">Total</td><td class="r num">${nf(t.qty,2)}</td><td></td><td class="r num">${money(t.fuel)}</td></tr>
      </tbody></table></div>

    ${prods.length?`<div class="rsec">Fuel sold</div>
    ${prods.map(p=>`<div class="rline"><span><span class="chip"><i class="dot" style="background:${pcol(p)}"></i>${esc(prod(p).name)}</span></span>
      <span>${nf(byProd[p].qty,2)} L · ${money(byProd[p].amount)}</span></div>`).join('')}`:''}
    ${t.other?`<div class="rline"><span>${esc(sh.other?.note||'Lubes / other sales')}</span><span>${money(t.other)}</span></div>`:''}
    <div class="rline big"><span>Total due</span><span>${money(t.due)}</span></div>

    <div class="rsec">Collections</div>
    <div class="rline"><span>Cash</span><span>${money(sh.cash)}</span></div>
    <div class="rline"><span>UPI</span><span>${money(sh.upi)}</span></div>
    <div class="rline"><span>Card</span><span>${money(sh.card)}</span></div>
    <div class="rline"><span>Bank transfer</span><span>${money(sh.bank)}</span></div>
    <div class="rline big"><span>Collected in money</span><span>${money(t.collected)}</span></div>
    <div class="rline"><span>Credit — ${plural((sh.credit||[]).length,'slip')}</span><span>${money(t.credit)}</span></div>
    ${(sh.credit||[]).map(c=>`<div class="rslip"><span>${esc(cust(c.cust)?.name||'—')}${c.vehicle?' · '+esc(c.vehicle):''}${c.slip?' · slip '+esc(c.slip):''}</span><span>${money(c.amount)}</span></div>`).join('')}
    <div class="rline big"><span>Total accounted</span><span>${money(t.accounted)}</span></div>
    <div class="rline big" style="background:${Math.abs(t.diff)<1?'var(--good-soft)':'var(--bad-soft)'};color:${Math.abs(t.diff)<1?'var(--good)':'var(--bad)'}">
      <span>Short / excess</span><span>${diffTxt(t.diff)}</span></div>

    <div class="rsec">Tank stock after this shift</div>
    ${S.tanks.map(tk=>`<div class="rline"><span>${esc(tk.name)} · ${esc(prod(tk.product).short)}</span><span>${nf(tk.stock,0)} L</span></div>`).join('')
      ||'<div class="rline"><span>No tanks configured.</span><span></span></div>'}

    <div class="rsign"><div>Operator signature</div><div>Manager signature</div></div>
  </div>
  <div class="pb" style="border-top:1px solid var(--line);display:flex;gap:9px;justify-content:flex-end;flex-wrap:wrap">
    <button class="btn ghost" data-act="closemodal">Close</button>
    <button class="btn ghost" data-act="copy-shift">Copy for WhatsApp</button>
    <button class="btn ghost" data-act="pdf-day">Full day PDF</button>
    <button class="btn" data-act="pdf-shift">Download PDF</button>
  </div></div></div>`;
}

function shiftText(date,nm){
  const {t,byProd}=shiftData(date,nm), sh=t.sh, L=[];
  L.push('*'+(S.config.station||'BunkSoft')+'*');
  L.push(dmy(date)+' · '+nm+' shift'+(sh.operator?' · '+sh.operator:''));
  L.push('');
  L.push('*Fuel sold*');
  Object.keys(byProd).forEach(p=>L.push(prod(p).short+'  '+nf(byProd[p].qty,2)+' L  '+money(byProd[p].amount)));
  if(t.other)L.push('Lubes / other  '+money(t.other));
  L.push('Total due  '+money(t.due));
  L.push('');
  L.push('*Collections*');
  L.push('Cash  '+money(sh.cash));
  L.push('UPI   '+money(sh.upi));
  L.push('Card  '+money(sh.card));
  if(num(sh.bank))L.push('Bank  '+money(sh.bank));
  L.push('Collected  '+money(t.collected));
  L.push('Credit '+money(t.credit)+' ('+plural((sh.credit||[]).length,'slip')+')');
  (sh.credit||[]).forEach(c=>L.push('  - '+(cust(c.cust)?.name||'—')+(c.slip?' slip '+c.slip:'')+'  '+money(c.amount)));
  L.push('Accounted  '+money(t.accounted));
  L.push('Short/excess  '+diffTxt(t.diff));
  L.push('');
  L.push('*Tank stock*');
  S.tanks.forEach(tk=>L.push(tk.name+' ('+prod(tk.product).short+')  '+nf(tk.stock,0)+' L'));
  return L.join('\n');
}
async function copyText(txt){
  try{ await navigator.clipboard.writeText(txt); toast('Report copied — paste it into WhatsApp.'); return; }catch(e){}
  S.modal=wrapModal('Copy the report',
    `<div class="setupnote" style="margin:0 0 10px">Select all and copy.</div>
     <textarea id="cpbox" rows="16" style="font-family:var(--fm);font-size:12px;line-height:1.5">${esc(txt)}</textarea>`,
    `<button class="btn" data-act="closemodal">Done</button>`);
  render(); const b=$('#cpbox'); b?.focus(); b?.select();
}

/* ---- PDF ---- */
let PDFLIB=null;
const CDN=['https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
           'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js'];
function loadScript(src){return new Promise((res,rej)=>{const s=document.createElement('script');s.src=src;s.onload=()=>res();s.onerror=()=>rej(new Error('could not load'));document.head.appendChild(s);});}
async function pdfReady(){
  if(PDFLIB)return PDFLIB;
  if(!window.jspdf) await loadScript(CDN[0]);
  if(!window.jspdf?.jsPDF?.API?.autoTable) await loadScript(CDN[1]);
  if(!window.jspdf?.jsPDF) throw new Error('no library');
  PDFLIB=window.jspdf; return PDFLIB;
}
/* The PDF's built-in fonts have no rupee glyph, so money is written "Rs." there. */
const R=n=>'Rs. '+nf(Math.round(Number(n)||0));
const R2=n=>'Rs. '+nf(Number(n)||0,2);
const NAVY=[10,42,92], BLUE=[21,101,216], LINE=[223,232,243], INK=[15,32,56], MUTE=[110,130,155];

function pdfHead(d,title,sub){
  d.setFillColor(...NAVY); d.rect(0,0,595,80,'F');
  d.setTextColor(255,255,255); d.setFont('helvetica','bold'); d.setFontSize(15);
  d.text(String(S.config.station||'BunkSoft').slice(0,42),40,32);
  d.setFont('helvetica','normal'); d.setFontSize(8.5); d.setTextColor(185,212,241);
  d.text([S.config.brand,S.config.place].filter(Boolean).join('  ·  ').slice(0,60),40,47);
  d.setTextColor(255,255,255); d.setFont('helvetica','bold'); d.setFontSize(11.5);
  d.text(title,555,32,{align:'right'});
  d.setFont('helvetica','normal'); d.setFontSize(9); d.setTextColor(185,212,241);
  d.text(sub,555,47,{align:'right'});
  return 106;
}
function pdfCards(d,y,cards){
  const W=(515-3*11)/4;
  cards.forEach((c,i)=>{
    const x=40+i*(W+11);
    d.setFillColor(...(c.tint||[236,242,251])); d.setDrawColor(...LINE);
    d.roundedRect(x,y,W,52,6,6,'FD');
    d.setFont('helvetica','bold'); d.setFontSize(7.5); d.setTextColor(...(c.ink||BLUE));
    d.text(c.k.toUpperCase(),x+10,y+16);
    d.setFontSize(13); d.text(String(c.v),x+10,y+34);
    if(c.s){d.setFont('helvetica','normal');d.setFontSize(7);d.setTextColor(...MUTE);d.text(String(c.s).slice(0,30),x+10,y+45);}
  });
  return y+52+20;
}
function pdfSec(d,y,t){
  if(y>752){d.addPage();y=52;}
  d.setFont('helvetica','bold'); d.setFontSize(9); d.setTextColor(...BLUE);
  d.text(t.toUpperCase(),40,y);
  d.setDrawColor(...LINE); d.setLineWidth(.7); d.line(40,y+5,555,y+5);
  return y+14;
}
function pdfTable(d,y,head,body,colStyles){
  if(!body.length)return y;
  d.autoTable({startY:y,head:[head],body,theme:'grid',
    styles:{font:'helvetica',fontSize:7.6,cellPadding:4,lineColor:LINE,lineWidth:.5,textColor:INK,overflow:'linebreak'},
    headStyles:{fillColor:BLUE,textColor:[255,255,255],fontStyle:'bold',fontSize:7.2},
    alternateRowStyles:{fillColor:[246,249,253]},
    columnStyles:colStyles||{}, margin:{left:40,right:40}});
  return d.lastAutoTable.finalY+18;
}
function pdfRows(d,y,rows){
  rows.forEach(([k,v,bold,col])=>{
    if(y>790){d.addPage();y=52;}
    d.setFont('helvetica',bold?'bold':'normal'); d.setFontSize(bold?9.5:8.6);
    d.setTextColor(...(col||(bold?INK:[70,90,115])));
    d.text(String(k),44,y); d.text(String(v),551,y,{align:'right'});
    if(bold){d.setDrawColor(...LINE);d.line(40,y+4,555,y+4);}
    y+=bold?17:13.5;
  });
  return y+8;
}
function pdfFinish(d,sign,y){
  if(sign){
    y=(y||0)+42;
    if(y>756){d.addPage();y=120;}
    d.setDrawColor(...LINE); d.setLineWidth(.8);
    d.line(60,y,250,y); d.line(345,y,535,y);
    d.setFont('helvetica','normal'); d.setFontSize(8); d.setTextColor(...MUTE);
    d.text('Operator signature',155,y+13,{align:'center'});
    d.text('Manager signature',440,y+13,{align:'center'});
  }
  const n=d.internal.getNumberOfPages(), stamp=new Date().toLocaleString('en-IN');
  for(let i=1;i<=n;i++){
    d.setPage(i);
    d.setDrawColor(...LINE); d.setLineWidth(.7); d.line(40,806,555,806);
    d.setFont('helvetica','normal'); d.setFontSize(7); d.setTextColor(...MUTE);
    d.text('BunkSoft · Subsel Tech Solutions Pvt Ltd · generated '+stamp,40,818);
    d.text('Page '+i+' of '+n,555,818,{align:'right'});
  }
}
async function savePdf(d,filename){ download(d.output('blob'),filename); }

async function pdfShift(date,nm){
  let lib; try{ lib=await pdfReady(); }catch(e){ return toast('Could not load the PDF library. Check the connection and try again.'); }
  const {day,t,byProd}=shiftData(date,nm), sh=t.sh;
  const d=new lib.jsPDF({unit:'pt',format:'a4'});
  let y=pdfHead(d,'SHIFT CLOSING REPORT',dmy(date)+'  ·  '+nm+' shift');
  y=pdfCards(d,y,[
    {k:'Sale value',v:R(t.due),s:nf(t.qty,0)+' litres',tint:[228,238,253],ink:BLUE},
    {k:'Collected',v:R(t.collected),s:'cash, card, UPI, bank',tint:[223,243,242],ink:[0,120,115]},
    {k:'Credit given',v:R(t.credit),s:plural((sh.credit||[]).length,'slip'),tint:[253,240,220],ink:[190,110,10]},
    {k:'Short / excess',v:Math.abs(t.diff)<1?'In balance':R(t.diff),s:'against sale value',
      tint:Math.abs(t.diff)<1?[226,245,236]:[252,228,233],ink:Math.abs(t.diff)<1?[14,122,78]:[200,30,66]}
  ]);
  d.setFont('helvetica','normal'); d.setFontSize(8.5); d.setTextColor(...MUTE);
  d.text('Operator: '+(sh.operator||'-')+'     Status: '+(sh.closed?'Closed and handed over':'Draft')
    +(sh.closedAt?'     Closed at: '+sh.closedAt:''),40,y);
  y+=20;
  y=pdfSec(d,y,'Nozzle meter readings');
  y=pdfTable(d,y,['Nozzle','Product','Opening','Closing','Test','Sold L','Rate','Amount'],
    t.lines.filter(l=>l.qty||l.close).map(l=>[l.noz.name+(l.noz.archived?' (retired)':''),prod(l.noz.product).short,nf(l.open,2),
      nf(l.close,2)+(l.rollover?' (+'+nf(l.rollover,0)+' rollover)':''),l.test?nf(l.test,2):'-',nf(l.qty,2),nf(l.rate,2),R(l.amount)])
      .concat([[{content:'TOTAL',colSpan:5,styles:{fontStyle:'bold'}},{content:nf(t.qty,2),styles:{fontStyle:'bold'}},'',{content:R(t.fuel),styles:{fontStyle:'bold'}}]]),
    {2:{halign:'right'},3:{halign:'right'},4:{halign:'right'},5:{halign:'right'},6:{halign:'right'},7:{halign:'right'}});
  if(Object.keys(byProd).length){
    y=pdfSec(d,y,'Fuel sold');
    y=pdfTable(d,y,['Product','Litres','Value'],Object.keys(byProd).map(p=>[prod(p).name,nf(byProd[p].qty,2),R(byProd[p].amount)]),
      {1:{halign:'right'},2:{halign:'right'}});
  }
  y=pdfSec(d,y,'Collections');
  const cr=(sh.credit||[]).map(c=>['   '+(cust(c.cust)?.name||'-')+(c.slip?' · slip '+c.slip:''),R(c.amount)]);
  y=pdfRows(d,y,[['Cash',R(sh.cash)],['UPI',R(sh.upi)],['Card',R(sh.card)],['Bank transfer',R(sh.bank)],
    ['Credit ('+plural((sh.credit||[]).length,'slip')+')',R(t.credit)],...cr,
    ...(t.other?[[sh.other?.note||'Lubes / other sales',R(t.other)]]:[]),
    ['Total due',R(t.due),true],['Collected in money',R(t.collected),true],
    ['Total accounted (collected + credit)',R(t.accounted),true],
    ['Short / excess',Math.abs(t.diff)<1?'In balance':R(t.diff),true,
      Math.abs(t.diff)<1?[14,122,78]:[200,30,66]]]);
  y=pdfSec(d,y,'Tank stock after this shift');
  y=pdfTable(d,y,['Tank','Product','Book stock (L)','Capacity (L)'],
    S.tanks.map(tk=>[tk.name,prod(tk.product).short,nf(tk.stock,0),nf(tk.capacity,0)]),{2:{halign:'right'},3:{halign:'right'}});
  pdfFinish(d,true,y);
  await savePdf(d,'shift-report-'+date+'-'+nm.toLowerCase().replace(/\s+/g,'-')+'.pdf');
}

async function pdfDay(date){
  let lib; try{ lib=await pdfReady(); }catch(e){ return toast('Could not load the PDF library. Check the connection and try again.'); }
  const day=getDay(date), T=dayTotals(date);
  const d=new lib.jsPDF({unit:'pt',format:'a4'});
  let y=pdfHead(d,'DAILY SALES REPORT',dmy(date));
  y=pdfCards(d,y,[
    {k:'Total sales',v:R(T.fuel+T.other),s:nf(T.qty,0)+' litres',tint:[228,238,253],ink:BLUE},
    {k:'Stock value',v:R(stockValue()),s:plural(S.tanks.length,'tank'),tint:[223,243,242],ink:[0,120,115]},
    {k:'Expenses',v:R(T.expenses),s:plural((day.expenses||[]).length,'entry').replace('entrys','entries'),tint:[253,240,220],ink:[190,110,10]},
    {k:'Pending credits',v:R(outstanding()),s:plural(S.customers.length,'account'),tint:[252,228,233],ink:[200,30,66]}
  ]);

  y=pdfSec(d,y,'Rates for the day');
  y=pdfTable(d,y,['Product','Selling Rs./L','Purchase Rs./L','Margin Rs./L'],
    activeProducts().map(p=>[p.name,nf(day.rates[p.id]?.sell||0,2),nf(day.rates[p.id]?.buy||0,2),nf((day.rates[p.id]?.sell||0)-(day.rates[p.id]?.buy||0),2)]),
    {1:{halign:'right'},2:{halign:'right'},3:{halign:'right'}});

  /* readings, shift by shift */
  (S.config.shifts||[]).forEach(nm=>{
    if(!day.shifts[nm])return;
    const t=shiftTotals(day,nm);
    y=pdfSec(d,y,nm+' shift — meter readings'+(t.sh.operator?'  ·  '+t.sh.operator:''));
    y=pdfTable(d,y,['Nozzle','Product','Opening','Closing','Test','Sold L','Rate','Amount'],
      t.lines.filter(l=>l.qty||l.close).map(l=>[l.noz.name,prod(l.noz.product).short,nf(l.open,2),nf(l.close,2),l.test?nf(l.test,2):'-',nf(l.qty,2),nf(l.rate,2),R(l.amount)])
        .concat([[{content:'TOTAL',colSpan:5,styles:{fontStyle:'bold'}},{content:nf(t.qty,2),styles:{fontStyle:'bold'}},'',{content:R(t.fuel),styles:{fontStyle:'bold'}}]]),
      {2:{halign:'right'},3:{halign:'right'},4:{halign:'right'},5:{halign:'right'},6:{halign:'right'},7:{halign:'right'}});
  });

  y=pdfSec(d,y,'Sales summary by product');
  y=pdfTable(d,y,['Product','Litres','Sales','Cost','Margin'],
    S.config.products.filter(p=>T.byProd[p.id]?.qty).map(p=>{const b=T.byProd[p.id];
      return [p.name,nf(b.qty,2),R(b.amount),R(b.cost),R(b.amount-b.cost)];}),
    {1:{halign:'right'},2:{halign:'right'},3:{halign:'right'},4:{halign:'right'}});

  const C=cashBook(date);
  y=pdfSec(d,y,'Collections by shift');
  y=pdfTable(d,y,['Shift','Operator','Cash','UPI','Card','Bank transfer','Credit','Short / excess'],
    (S.config.shifts||[]).filter(nm=>day.shifts[nm]).map(nm=>{const t=shiftTotals(day,nm);
      return [nm,t.sh.operator||'-',R(t.sh.cash),R(t.sh.upi),R(t.sh.card),R(t.sh.bank),R(t.credit),Math.abs(t.diff)<1?'In balance':R(t.diff)];})
      .concat(T.stray?[['(shift cleared)','-','-','-','-','-',R(T.stray),'-']]:[])
      .concat([[{content:'TOTAL',colSpan:2,styles:{fontStyle:'bold'}},
        ...[T.cash,T.upi,T.card,T.bank,T.credit].map(v=>({content:R(v),styles:{fontStyle:'bold'}})),
        {content:Math.abs(T.diff)<1?'In balance':R(T.diff),styles:{fontStyle:'bold'}}]]),
    {2:{halign:'right'},3:{halign:'right'},4:{halign:'right'},5:{halign:'right'},6:{halign:'right'},7:{halign:'right'}});

  y=pdfSec(d,y,'Payment tally — 24 hours');
  y=pdfRows(d,y,[
    ['Cash',R(T.cash)],['UPI',R(T.upi)],['Card',R(T.card)],['Bank transfer',R(T.bank)],
    ['Credit given (unpaid)',R(T.credit)],
    ['Total received against sales',R(T.received+T.credit),true],
    ['Sale value for the day',R(T.fuel+T.other)],
    ['Short / excess',Math.abs(T.diff)<1?'In balance':R(T.diff),true,
      Math.abs(T.diff)<1?[14,122,78]:[200,30,66]]
  ]);

  y=pdfSec(d,y,'Cash book');
  y=pdfRows(d,y,[
    ['Opening cash in hand',R(C.opening)],
    ['Add: cash sales',R(T.cash)],
    ['Add: credit recovered in cash',R(C.recovCash)],
    ['Less: expenses paid in cash','('+R(C.expCash)+')'],
    ['Less: cash deposited to bank','('+R(C.deposits)+')'],
    ['Closing cash in hand (expected)',R(C.closing),true],
    ['Cash counted',C.counted===null?'not counted':R(C.counted)],
    ...(C.diff===null?[]:[['Difference',Math.abs(C.diff)<1?'In balance':R(C.diff),true,
      Math.abs(C.diff)<1?[14,122,78]:[200,30,66]]])
  ]);

  y=pdfSec(d,y,'Bank and digital');
  y=pdfRows(d,y,[
    ['UPI',R(T.upi)],['Card',R(T.card)],['Bank transfer',R(T.bank)],
    ['Credit recovered by bank / UPI / cheque',R(C.recovBank)],
    ['Cash deposited to bank',R(C.deposits)],
    ['Less: expenses paid by bank / UPI / card','('+R(C.expBank)+')'],
    ['Net into the bank today',R(C.toBank),true]
  ]);
  if((day.deposits||[]).length){
    y=pdfSec(d,y,'Cash deposits');
    y=pdfTable(d,y,['Time','Bank','Slip / ref','Amount'],
      day.deposits.map(dp=>[dp.time||'-',dp.bank||'-',dp.ref||'-',R(dp.amount)])
        .concat([[{content:'TOTAL',colSpan:3,styles:{fontStyle:'bold'}},{content:R(C.deposits),styles:{fontStyle:'bold'}}]]),
      {3:{halign:'right'}});
  }

  const slips=[]; (S.config.shifts||[]).forEach(nm=>(day.shifts[nm]?.credit||[]).forEach(c=>
    slips.push([nm,cust(c.cust)?.name||'-',c.vehicle||'-',c.slip||'-',c.qty?nf(c.qty,2):'-',R(c.amount)])));
  /* Slips whose shift was cleared still owe money; they belong on the sheet. */
  (day.unassignedCredit||[]).forEach(c=>
    slips.push(['(shift cleared)',cust(c.cust)?.name||'-',c.vehicle||'-',c.slip||'-',c.qty?nf(c.qty,2):'-',R(c.amount)]));
  if(slips.length){
    y=pdfSec(d,y,'Credit slips issued');
    y=pdfTable(d,y,['Shift','Customer','Vehicle','Slip no.','Litres','Amount'],slips,{4:{halign:'right'},5:{halign:'right'}});
  }
  if((day.payments||[]).length){
    y=pdfSec(d,y,'Credit received');
    y=pdfTable(d,y,['Customer','Mode','Note','Amount'],
      day.payments.map(p=>[cust(p.cust)?.name||'-',p.mode||'-',p.note||'-',R(p.amount)]),{3:{halign:'right'}});
  }
  if(S.customers.length){
    y=pdfSec(d,y,'Credit outstanding');
    y=pdfTable(d,y,['Customer','Vehicle','Limit','Outstanding'],
      S.customers.slice().sort((a,b)=>num(b.balance)-num(a.balance))
        .map(c=>[c.name,c.vehicle||'-',num(c.limit)?R(c.limit):'-',R(c.balance)])
        .concat([[{content:'TOTAL',colSpan:3,styles:{fontStyle:'bold'}},{content:R(outstanding()),styles:{fontStyle:'bold'}}]]),
      {2:{halign:'right'},3:{halign:'right'}});
  }

  y=pdfSec(d,y,'Stock position');
  y=pdfTable(d,y,['Tank','Product','Received','Sold','Closing book (L)','Capacity (L)'],
    S.tanks.map(tk=>[tk.name,prod(tk.product).short,recvToday(date,tk.id)?nf(recvToday(date,tk.id),0):'-',
      soldToday(date,tk.id)?nf(soldToday(date,tk.id),2):'-',nf(tk.stock,0),nf(tk.capacity,0)]),
    {2:{halign:'right'},3:{halign:'right'},4:{halign:'right'},5:{halign:'right'}});
  if((day.receipts||[]).length){
    y=pdfSec(d,y,'Decantation');
    y=pdfTable(d,y,['Tank','Qty (L)','Rate','Value','Invoice','Tanker'],
      day.receipts.map(r=>[tank(r.tank)?.name||r.tank,nf(r.qty,0),nf(r.rate,2),R(num(r.qty)*num(r.rate)),r.invoice||'-',r.truck||'-']),
      {1:{halign:'right'},2:{halign:'right'},3:{halign:'right'}});
  }
  if((day.dips||[]).length){
    y=pdfSec(d,y,'Dip readings');
    y=pdfTable(d,y,['Tank','Book (L)','Dip (L)','Variation (L)','Valued'],
      day.dips.map(dp=>{const v=num(dp.dip)-num(dp.book);
        return [tank(dp.tank)?.name||dp.tank,nf(dp.book,0),nf(dp.dip,0),(v>=0?'+':'-')+nf(Math.abs(v),0),R(v*(day.rates[dp.product]?.buy||0))];}),
      {1:{halign:'right'},2:{halign:'right'},3:{halign:'right'},4:{halign:'right'}});
  }
  y=pdfSec(d,y,'Expenses');
  y=pdfTable(d,y,['Head','Paid by','Note','Amount'],
    (day.expenses||[]).length?day.expenses.map(e=>[e.head,e.mode||'Cash',e.note||'-',R(e.amount)])
      .concat([[{content:'TOTAL',colSpan:3,styles:{fontStyle:'bold'}},{content:R(T.expenses),styles:{fontStyle:'bold'}}]])
      :[['No expenses recorded','','','-']],{3:{halign:'right'}});

  y=pdfSec(d,y,'Profit and loss for the day');
  const cogs=Object.values(T.byProd).reduce((a,b)=>a+b.cost,0);
  y=pdfRows(d,y,[
    ['Fuel sales',R(T.fuel)],['Less: cost of fuel sold','('+R(cogs)+')'],
    ['Gross margin on fuel',R(T.fuel-cogs),true],
    ['Lubes and other sales',R(T.other)],['Less: cost of those','('+R(T.otherCost)+')'],
    ['Gross profit',R(T.margin),true],
    ['Less: expenses','('+R(T.expenses)+')'],
    ['Net profit for the day',R(T.net),true,T.net>=0?[14,122,78]:[200,30,66]]
  ]);
  pdfFinish(d,true,y);
  await savePdf(d,'daily-sales-report-'+date+'.pdf');
}

/* ---- CSV export ---- */
/* H-4: a text cell that starts with = + - @ (or a tab or carriage return) is
   run by Excel as a formula. A customer named =HYPERLINK(...) became a live
   link in the owner's spreadsheet. Such text gets a leading apostrophe, which
   Excel shows as plain text. Numbers are left alone, so -500 stays a number. */
const cell=v=>{
  if(typeof v==='number')return String(v);
  let s=String(v??'');
  if(/^[=+\-@\t\r]/.test(s)&&!/^-?\d+(\.\d+)?$/.test(s))s="'"+s;
  return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;
};
function csv(filename,rows){
  const text=rows.map(r=>r.map(cell).join(',')).join('\r\n');
  download(new Blob(['\ufeff'+text],{type:'text/csv;charset=utf-8'}),filename);
}
function exportPL(){
  const {from,to}=reportRange(); const rows=[['Profit & loss',S.config.station],['Period',from+' to '+to]];
  /* Say it in the file as well as on screen: a reader of the CSV has no other
     way to know the period was only partly read. */
  const gap=missingDays(from,to);
  if(gap.length)rows.push(['WARNING',gap.length+' day(s) in this period were not loaded; the figures below are incomplete.']);
  rows.push([]);
  rows.push(['Product','Litres','Sales','Cost','Margin']);
  const dates=Object.keys(S.days).filter(d=>d>=from&&d<=to);
  const agg={},heads={}; let other=0,otherCost=0,exp=0;
  dates.forEach(d=>{const t=dayTotals(d);Object.entries(t.byProd).forEach(([p,b])=>{const x=agg[p]||(agg[p]={qty:0,amount:0,cost:0});x.qty+=b.qty;x.amount+=b.amount;x.cost+=b.cost;});
    other+=t.other;otherCost+=t.otherCost;exp+=t.expenses;
    (S.days[d].expenses||[]).forEach(e=>addHead(heads,e.head,num(e.amount)));});
  let gm=0; Object.entries(agg).forEach(([p,b])=>{rows.push([prod(p).name,b.qty.toFixed(2),b.amount.toFixed(2),b.cost.toFixed(2),(b.amount-b.cost).toFixed(2)]);gm+=b.amount-b.cost;});
  rows.push([],['Lube & other sales','',other.toFixed(2),otherCost.toFixed(2),(other-otherCost).toFixed(2)]);
  rows.push([],['Expenses','']); headList(heads).forEach(h=>rows.push([h.label,h.amount.toFixed(2)]));
  rows.push(['Total expenses',exp.toFixed(2)],[],['Gross profit',(gm+other-otherCost).toFixed(2)],['Net profit',(gm+other-otherCost-exp).toFixed(2)]);
  csv('profit-loss-'+from+'-to-'+to+'.csv',rows);
}
function exportDayBook(){
  const {from,to}=reportRange();
  const rows=[['Date','Shift','Nozzle','Product','Opening','Closing','Test','Rollover','Litres','Rate','Amount']];
  Object.keys(S.days).filter(d=>d>=from&&d<=to).sort().forEach(d=>{
    const day=S.days[d];
    (S.config.shifts||[]).forEach(nm=>{ if(!day.shifts?.[nm])return;
      shiftTotals(day,nm).lines.forEach(l=>{ if(!l.close&&!l.qty)return;
        rows.push([d,nm,l.noz.name+(l.noz.archived?' (retired)':''),prod(l.noz.product).short,
          l.open,l.close,l.test,l.rollover,l.qty.toFixed(2),l.rate.toFixed(2),l.amount.toFixed(2)]);});});
  });
  csv('day-book-'+from+'-to-'+to+'.csv',rows);
}
async function exportCredit(){
  let led; try{ led=await repo.loadAllLedgers(S.customers); }catch(e){ return toast(e.message||'Could not load the ledgers.'); }
  const rows=[['Customer','Vehicle','Phone','Limit','Outstanding']];
  S.customers.forEach(c=>rows.push([c.name,c.vehicle||'',c.phone||'',num(c.limit).toFixed(2),num(c.balance).toFixed(2)]));
  rows.push([],['Ledger']); rows.push(['Customer','Date','Type','Detail','Amount','Balance']);
  S.customers.forEach(c=>(led[c.id]||[]).forEach(t=>rows.push([c.name,t.date,t.type,t.label||'',num(t.amount).toFixed(2),num(t.bal).toFixed(2)])));
  csv('credit-ledger-'+today()+'.csv',rows);
}


/* A small surface for the test suites and for support work in the console.
   Nothing in the app reads from here. L-1: it used to be on every live site,
   handing the app's state and data layer to anyone with the browser console.
   Now only on a local machine, or when config.js sets debug: true. */
const DEBUG_HANDLE=['localhost','127.0.0.1'].includes(location.hostname)||!!window.BUNKSOFT_CONFIG?.debug;
if(DEBUG_HANDLE)window.BunkSoft={ get S(){return S;}, repo, get repoRole(){return repo.role;}, LABEL_PX,
  cashBook, dayTotals, shiftTotals, shiftLines, lastClose, strayCredit,
  activeNozzles, activeProducts, nozzlesFor, ratesOf, missingDays,
  render, getDay };
