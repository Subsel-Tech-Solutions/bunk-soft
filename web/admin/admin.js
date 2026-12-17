/* ============================================================================
   BunkSoft Admin Console
   Subsel Tech Solutions Pvt Ltd

   A separate page from the bunk application, with a separate session. This is
   where Subsel creates the login for each bunk that buys the software.

   Security notes, since this is the sensitive page in the project:

   - There is no secret in this file. Creating a login would normally need the
     Supabase `service_role` key; that key bypasses every policy and must never
     be served to a browser. Instead the work happens in `security definer`
     functions in the database (supabase/admin.sql), each of which checks
     `is_platform_admin()` first. The worst an attacker can do with this file
     is call functions that refuse them.

   - The gate below is convenience, not protection. A bunk owner who finds this
     URL and signs in sees a refusal because admin_whoami() says they are not
     an administrator — but even if they patched this JavaScript to skip that
     check, every call would still fail in the database. The interface hides
     nothing that the server does not also refuse.

   - The session lives in sessionStorage under its own key, so closing the tab
     ends it, and an admin session can never be confused with a bunk session
     in the same browser.
   ========================================================================== */
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';

const cfg = window.BUNKSOFT_CONFIG || {};
const URL_OK = /^https:\/\/[a-z0-9-]{1,64}\.supabase\.(co|in)$/i;
const configured = !!(cfg.supabaseUrl && cfg.supabaseAnonKey && URL_OK.test(cfg.supabaseUrl));

/* Sign the administrator out after this long without a click or a keystroke. */
const IDLE_LIMIT_MS = 20 * 60 * 1000;

const gate  = document.getElementById('gate');
const shell = document.getElementById('shell');
const view  = document.getElementById('aview');
const layer = document.getElementById('alayer');
const toastEl = document.getElementById('atoast');

let sb = null;
let me = null;                       /* {user_id, email, name, is_admin} */
let tab = 'overview';
let data = { stats: null, businesses: [], accounts: [], audit: [] };
let busy = false;
/* Set by a create/reset, read once by the next render(). */
let pendingHandover = null;

/* ------------------------------------------------------------- helpers -- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

function toast(msg, bad) {
  toastEl.textContent = msg;
  toastEl.className = 'atoast' + (bad ? ' bad' : '');
  toastEl.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { toastEl.hidden = true; }, bad ? 6500 : 3800);
}

function dmy(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return '—';
  return String(d.getDate()).padStart(2, '0') + ' ' +
    ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()] + ' ' +
    d.getFullYear();
}
function ago(iso) {
  if (!iso) return 'never';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (isNaN(s)) return '—';
  if (s < 90) return 'just now';
  if (s < 5400) return Math.round(s / 60) + ' min ago';
  if (s < 172800) return Math.round(s / 3600) + ' hr ago';
  if (s < 2592000) return Math.round(s / 86400) + ' days ago';
  return dmy(iso);
}

/* Readable words for the messages the database and auth service return. */
function human(e) {
  const m = String((e && e.message) || e || '');
  if (/Administrator access required/i.test(m)) return 'Administrator access required.';
  if (/invalid login credentials/i.test(m)) return 'That email and password do not match.';
  if (/banned|blocked/i.test(m)) return 'That account is suspended.';
  if (/rate limit|too many/i.test(m)) return 'Too many attempts. Wait a minute and try again.';
  if (/failed to fetch|network/i.test(m)) return 'No connection to the server.';
  if (/JWT|session/i.test(m)) return 'Your session expired. Sign in again.';
  return m || 'Something went wrong.';
}

/* A password worth handing over: long, mixed, and free of the characters
   people misread when copying it off a slip of paper. */
function suggestPassword() {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';   /* no I, O */
  const lower = 'abcdefghijkmnopqrstuvwxyz';   /* no l */
  const digit = '23456789';                    /* no 0, 1 */
  const all = upper + lower + digit;
  const pick = set => set[crypto.getRandomValues(new Uint32Array(1))[0] % set.length];
  const out = [pick(upper), pick(lower), pick(digit), pick(digit)];
  while (out.length < 14) out.push(pick(all));
  /* Fisher-Yates with real randomness, so the fixed positions above do not
     make the first four characters predictable in shape. */
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join('');
}

async function copy(text, label) {
  try { await navigator.clipboard.writeText(text); toast((label || 'Copied') + ' copied.'); }
  catch { toast('Could not reach the clipboard — select and copy by hand.', true); }
}

/* Wrap every mutating call: one at a time, refresh after, report clearly. */
async function act(fn, okMsg) {
  if (busy) return;
  busy = true;
  $$('.btn, .abtn').forEach(b => b.disabled = true);
  try {
    await fn();
    await load();
    if (okMsg) toast(okMsg);
  } catch (e) {
    toast(human(e), true);
  } finally {
    busy = false;
    $$('.btn, .abtn').forEach(b => b.disabled = false);
    render();
  }
}

/* ---------------------------------------------------------------- rpc --- */
async function rpc(name, args) {
  const { data: d, error } = await sb.rpc(name, args || {});
  if (error) throw new Error(error.message);
  return d;
}

/* --------------------------------------------------------------- theme -- */
try {
  const t = localStorage.getItem('bunksoft.theme');
  if (t) document.documentElement.setAttribute('data-theme', t);
} catch {}
function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : cur === 'light' ? 'dark'
    : (matchMedia('(prefers-color-scheme:dark)').matches ? 'light' : 'dark');
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('bunksoft.theme', next); } catch {}
}

/* =========================== sign-in screens ============================ */
const authCard = (title, sub, body, foot) => `
  <div class="authwrap">
    <div class="authbrand">
      <span class="amark" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3l7.5 3.5v5c0 4.3-3.1 8.2-7.5 9.5-4.4-1.3-7.5-5.2-7.5-9.5v-5z"/><path d="M9.3 12.2l1.9 1.9 3.6-3.7"/>
        </svg>
      </span>
      <span class="atitle">Bunk<i>Soft</i><b>Admin Console</b></span>
    </div>
    <div class="authcard">
      <h1>${title}</h1>
      ${sub ? `<p class="authsub">${sub}</p>` : ''}
      ${body}
    </div>
    ${foot ? `<div class="authfoot">${foot}</div>` : ''}
    <div class="authcredit">Subsel Tech Solutions Pvt Ltd · staff access only</div>
  </div>`;

function showGate(html) { shell.hidden = true; gate.hidden = false; gate.innerHTML = html; }

function screenNotConfigured() {
  showGate(authCard('Not configured',
    'This deployment has no database details baked in.',
    `<p class="authnote">Fill in <code>web/js/config.js</code> with the Supabase project URL and anon
     key, then deploy again. The admin console deliberately will not accept them typed in here —
     an administration page should never be pointed at an arbitrary database.</p>`));
}

function screenSignIn(message) {
  showGate(authCard('Administrator sign-in',
    'For Subsel Tech Solutions staff. Bunk owners and operators sign in on the main app.',
    `${message ? `<div class="autherr">${esc(message)}</div>` : ''}
     <label class="f"><span>Email</span><input type="email" id="ai_email" autocomplete="username"
       inputmode="email" autocapitalize="none" spellcheck="false"></label>
     <label class="f"><span>Password</span><input type="password" id="ai_pass" autocomplete="current-password"></label>
     <button class="btn wide" id="ai_go">Sign in</button>`,
    'This page is not indexed and is not linked from the app.'));

  const go = async () => {
    const email = $('#ai_email').value, pass = $('#ai_pass').value;
    if (!email || !pass) return screenSignIn('Enter your email and password.');
    const b = $('#ai_go'); b.disabled = true; b.textContent = 'Signing in…';
    try {
      const { error } = await sb.auth.signInWithPassword({ email: email.trim().toLowerCase(), password: pass });
      if (error) return screenSignIn(human(error));
    } catch (e) { return screenSignIn(human(e)); }
    boot();
  };
  $('#ai_go').onclick = go;
  $('#ai_email').onkeydown = e => { if (e.key === 'Enter') $('#ai_pass').focus(); };
  $('#ai_pass').onkeydown = e => { if (e.key === 'Enter') go(); };
}

/* Signed in, but not an administrator. Say so plainly and end the session —
   leaving it open on this page invites someone to keep poking at it. */
function screenRefused(email) {
  showGate(authCard('Not an administrator',
    `The account <b>${esc(email || '')}</b> is signed in, but it is not a BunkSoft administrator.`,
    `<p class="authnote">This console manages BunkSoft accounts for Subsel Tech Solutions.
     If you run a petrol bunk, your records are in the main app, not here.</p>
     <a class="btn wide" href="/" style="display:block;text-align:center;text-decoration:none">Go to the BunkSoft app</a>
     <button class="linkbtn" id="ar_out">Sign out of this account</button>`));
  $('#ar_out').onclick = async () => { await sb.auth.signOut(); screenSignIn(''); };
  /* Drop the session after a moment so a walk-away does not leave it live. */
  setTimeout(() => { sb.auth.signOut().catch(() => {}); }, 30000);
}

/* ============================== idle timeout ============================ */
let idleAt = Date.now(), idleTimer = null, idleBound = false;
function bumpIdle() { idleAt = Date.now(); }
function startIdleWatch() {
  /* Signing out and back in must not stack another set of listeners. */
  if (!idleBound) {
    ['click', 'keydown', 'pointerdown', 'wheel'].forEach(ev =>
      addEventListener(ev, bumpIdle, { passive: true }));
    idleBound = true;
  }
  clearInterval(idleTimer);
  idleTimer = setInterval(async () => {
    const left = IDLE_LIMIT_MS - (Date.now() - idleAt);
    const el = $('#a_idle');
    if (left <= 0) {
      clearInterval(idleTimer);
      await sb.auth.signOut().catch(() => {});
      me = null;
      screenSignIn('Signed out after 20 minutes of inactivity.');
      return;
    }
    if (el) el.textContent = left < 5 * 60 * 1000
      ? `signing out in ${Math.ceil(left / 60000)} min without activity`
      : 'auto sign-out after 20 min idle';
  }, 15000);
}

/* ================================ loading =============================== */
async function load() {
  const [stats, businesses, accounts, audit] = await Promise.all([
    rpc('admin_stats'),
    rpc('admin_businesses'),
    rpc('admin_accounts'),
    rpc('admin_audit_log', { p_limit: 250 })
  ]);
  data = {
    stats: stats || {},
    businesses: businesses || [],
    accounts: accounts || [],
    audit: audit || []
  };
}

/* ================================ views =================================
   December 2026 redesign: built for someone who does not use computers much.
   Big buttons that say what they do, one job per screen, plain words
   ("Switch off" not "Disable"), and the login details handed over with one
   tap. Every element id and data-act the actions below rely on is kept. */
const TABS = [
  ['overview',  'Home',    'home'],
  ['business',  'Bunks',   'pump'],
  ['accounts',  'Users',   'users'],
  ['admins',    'Admins',  'shield'],
  ['activity',  'History', 'clock']
];
/* Screens reached from Home that are not tabs of their own. */
const SUBSCREENS = { new: 'overview', done: 'overview' };
/* The login details just created, for the "done" screen. */
let doneCard = null;

const ICON = {
  plus:  '<path d="M12 5v14M5 12h14"/>',
  user:  '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M18 8v6M15 11h6"/>',
  key:   '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/>',
  power: '<path d="M12 3v8"/><path d="M6.3 6.8a8 8 0 1 0 11.4 0"/>',
  back:  '<path d="M15 5l-7 7 7 7"/>',
  next:  '<path d="M9 5l7 7-7 7"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  copy:  '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  chat:  '<path d="M4 20l1.3-3.9A8 8 0 1 1 8 19z"/>',
  print: '<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
  search:'<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  info:  '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  home:  '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  pump:  '<path d="M4 21V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v16"/><path d="M3 21h13"/><path d="M7 8h5"/><path d="M15 10h2a2 2 0 0 1 2 2v5a1.5 1.5 0 0 0 3 0V9l-3-3"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.6c2 .7 3.2 2.5 3.5 5.4"/>',
  shield:'<path d="M12 3l7.5 3.5v5c0 4.3-3.1 8.2-7.5 9.5-4.4-1.3-7.5-5.2-7.5-9.5v-5z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  team:  '<circle cx="8" cy="9" r="3"/><circle cx="17" cy="10" r="2.5"/><path d="M2.5 19c.5-3 2.8-4.6 5.5-4.6s5 1.6 5.5 4.6M14 15.2c2.6-.4 5.6.6 6.5 3.8"/>'
};
const ico = (k, cls = '') => `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
const initials = s => String(s || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
/* Two kinds of bunk login (Dec 2026). The database keeps owner / manager /
   operator; on screen owner and manager are both "Admin" (full access) and
   operator is "Manager" (runs the day, no dashboard or settings). */
const roleName = r => r === 'operator' ? 'Manager' : r === 'owner' ? 'Admin · owner' : 'Admin';
/* The job choices for one person: the owner keeps "owner"; anyone else is
   an Admin (manager) or a Manager (operator). */
function roleOptions(cur, withNone) {
  const opts = [['operator', 'Manager'], ['manager', 'Admin']];
  if (cur === 'owner') opts.push(['owner', 'Admin · owner']);
  return (withNone ? `<option value=""${cur ? '' : ' selected'}>Not on this bunk</option>` : '') +
    opts.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`).join('');
}
const daysSince = iso => iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) : null;

/* One status a person can read at a glance: [pill class, words]. */
function bunkStatus(b) {
  if (b.disabled) return ['bad', 'Switched off'];
  if (b.owner_suspended) return ['wr', 'Owner blocked'];
  if (!(b.days_recorded > 0)) return ['wr', 'Not started yet'];
  const d = daysSince(b.last_activity);
  if (d === null || d >= 7) return ['wr', d === null ? 'Not used yet' : 'Not used for ' + d + ' days'];
  return ['ok', 'Working · ' + ago(b.last_activity)];
}
const needsLook = () => data.businesses.filter(b => !b.disabled && bunkStatus(b)[0] === 'wr').length;

function render() {
  if (!me || !me.is_admin) return;
  gate.hidden = true; gate.innerHTML = '';
  shell.hidden = false;

  const navTab = SUBSCREENS[tab] || tab;
  $('#atabs').innerHTML = TABS.map(([k, label, icon]) =>
    `<button class="atab" data-tab="${k}" aria-current="${k === navTab}">${ico(icon)}<span>${esc(label)}</span>${
      k === 'business' ? `<span class="cnt">${data.businesses.length}</span>` : ''}</button>`).join('');
  $('#awho').innerHTML = `<span class="av person sm">${esc(initials(me.name || me.email))}</span>
    <span class="awhot"><b>${esc(me.name || 'Administrator')}</b><span> · </span><i>${esc(me.email || '')}</i></span>`;

  view.innerHTML =
      tab === 'overview' ? vOverview()
    : tab === 'new'      ? vNewBusiness()
    : tab === 'done'     ? vDone()
    : tab === 'business' ? vBusinesses()
    : tab === 'accounts' ? vAccounts()
    : tab === 'admins'   ? vAdmins()
    :                      vActivity();

  /* A handover card outlives the re-render that follows creating a login:
     the administrator still has to send the password on. */
  if (pendingHandover) {
    const host = $('#' + pendingHandover.into) || $('#ho_out') || view;
    host.innerHTML = handover(pendingHandover.title, pendingHandover.rows);
    host.scrollIntoView({ behavior: 'smooth', block: 'center' });
    pendingHandover = null;
  }

  restoreDraft();
  wire();
}

/* ------------------------------------------------------------ home ----- */
function vOverview() {
  const s = data.stats || {};
  const off = data.businesses.filter(b => b.disabled).length;
  const first = (me.name || '').split(/\s+/)[0];
  const look = data.businesses.filter(b => !b.disabled && bunkStatus(b)[0] === 'wr');
  const shown = data.businesses.slice(0, 8);
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return `
  <div id="nb_out"></div>
  <section class="hero">
    <div><p class="eyebrow">${esc(today)}</p>
      <h1>${first ? 'Hi ' + esc(first) + ', what' : 'What'} do you want to do?</h1></div>
    <div class="stats">
      ${stat('Bunks', s.businesses ?? data.businesses.length, off ? (data.businesses.length - off) + ' on · ' + off + ' off' : 'all switched on')}
      ${stat('Used this week', s.active_this_week ?? 0, 'entered sales', 'good')}
      ${stat('Need a look', look.length, 'not started or quiet', look.length ? 'warn' : '')}
    </div>
  </section>

  <div class="tiles">
    <button class="tile main" data-act="gonew">
      <span class="tico">${ico('plus')}</span>
      <span class="ttx"><span class="tt">Add a new bunk</span><span class="ts">Creates the bunk and the owner's login</span></span>
    </button>
    <button class="tile" data-act="goworker">
      <span class="tico teal">${ico('user')}</span>
      <span class="ttx"><span class="tt">Add a worker</span><span class="ts">A manager or admin for a bunk</span></span>
    </button>
    <button class="tile" data-act="gopassword">
      <span class="tico amber">${ico('key')}</span>
      <span class="ttx"><span class="tt">Forgot password</span><span class="ts">Make a new one for someone</span></span>
    </button>
    <button class="tile" data-tab="business">
      <span class="tico red">${ico('power')}</span>
      <span class="ttx"><span class="tt">Switch a bunk off or on</span><span class="ts">For unpaid bills — nothing is deleted</span></span>
    </button>
  </div>

  <div class="split">
    <section class="p">
      <div class="ph"><h2>Your bunks</h2><span class="hint">newest first</span><span class="grow"></span>
        ${data.businesses.length ? `<button class="btn ghost" data-tab="business">See all ${data.businesses.length} ${ico('next')}</button>` : ''}</div>
      ${shown.length ? `<div class="bgrid">${shown.map(miniCard).join('')}</div>`
        : `<div class="empty big">No bunks yet.<button class="btn" data-act="gonew">${ico('plus')} Add the first bunk</button></div>`}
    </section>

    <div class="side">
      <section class="p">
        <div class="ph"><h2>Need a look</h2><span class="hint">not started, or quiet for a week</span></div>
        <div class="looklist">${look.slice(0, 6).map(b => `<button class="lookrow" data-act="openbunk" data-id="${esc(b.bunk_id)}">
            <span class="bmain"><span class="bname">${esc(b.name)}</span><span class="bsub">${esc(bunkStatus(b)[1])}${b.owner_name ? ' · ' + esc(b.owner_name) : ''}</span></span>
            ${ico('next')}</button>`).join('')
          || `<div class="empty">${ico('check')} Every bunk is in use. Nothing to chase.</div>`}
          ${look.length > 6 ? `<button class="linkbtn" data-tab="business">and ${look.length - 6} more</button>` : ''}</div>
      </section>
      <div class="note">${ico('info')}<span>Admins cannot read a customer's sales, cash, credit or expense figures —
        the database keeps every bunk sealed, from this console too.</span></div>
    </div>
  </div>`;
}

/* A bunk as a small tile, for Home. */
function miniCard(b) {
  const [tone, words] = bunkStatus(b);
  return `<button class="mini${b.disabled ? ' off' : ''}" data-act="openbunk" data-id="${esc(b.bunk_id)}">
    <span class="mtop"><span class="av">${esc(initials(b.name))}</span>
      <span class="bmain"><span class="bname">${esc(b.name)}</span>
      <span class="bsub">${esc([b.brand, b.place].filter(Boolean).join(' · ') || '—')}</span></span></span>
    <span class="mfoot2"><span class="pill ${tone}">${esc(words)}</span><span class="sub">${esc(b.owner_name || '')}</span></span>
  </button>`;
}

const stat = (k, v, s, tone) => `<div class="stat ${tone || ''}"><div class="k">${esc(k)}</div>
  <div class="v">${esc(String(v))}</div><div class="s">${esc(s)}</div></div>`;

/* A bunk as a card. Full actions on the Bunks screen; a summary on Home. */
function bunkCard(b, full) {
  const [tone, words] = bunkStatus(b);
  return `<div class="bcard${b.disabled ? ' off' : ''}">
    <div class="bhead">
      <div class="av">${esc(initials(b.name))}</div>
      <div class="bmain">
        <div class="bname">${esc(b.name)}</div>
        <div class="bsub">${esc([b.brand, b.place].filter(Boolean).join(' · ') || '—')}</div>
      </div>
      <span class="pill ${tone}">${esc(words)}</span>
    </div>
    <dl class="bfacts">
      <div><dt>Owner</dt><dd>${esc(b.owner_name || '—')}<span>${esc(b.owner_email || 'no owner')}</span></dd></div>
      <div><dt>Team</dt><dd>${b.staff_count ?? 0}<span>people</span></dd></div>
      <div><dt>Entries</dt><dd>${b.days_recorded ?? 0}<span>days</span></dd></div>
      <div><dt>Added</dt><dd>${dmy(b.created_at)}<span>${b.last_activity ? 'used ' + ago(b.last_activity) : 'not used yet'}</span></dd></div>
    </dl>
    ${full === false ? '' : `<div class="bacts">
      <button class="btn ghost" data-act="team" data-id="${esc(b.bunk_id)}">${ico('team')} Team (${b.staff_count ?? 0})</button>
      ${b.owner_id ? `<button class="btn ghost" data-act="resetpw" data-id="${esc(b.owner_id)}"
          data-email="${esc(b.owner_email || '')}" title="New password for the owner">${ico('key')} Password</button>` : ''}
      <span class="grow"></span>
      <button class="btn ${b.disabled ? 'go' : 'danger-ghost'}" data-act="togglebunk"
        data-id="${esc(b.bunk_id)}" data-name="${esc(b.name)}" data-on="${b.disabled ? '0' : '1'}">
        ${ico('power')} ${b.disabled ? 'Switch on' : 'Switch off'}</button>
    </div>`}
  </div>`;
}

/* ----------------------------------------------------- new bunk ------- */
function vNewBusiness() {
  return `
  <div class="pagehead">
    <button class="btn ghost" data-tab="overview">${ico('back')} Back</button>
    <div><h1>Add a new bunk</h1><p>Three short parts. Only the ones marked <b class="req">*</b> must be filled.</p></div>
  </div>

  <div class="steps">
  <section class="p step">
    <div class="stephead"><span class="sn">1</span><div><h2>The bunk</h2><p>As written on its board.</p></div></div>
    <div class="pb">
      <label class="f"><span>Bunk name <b class="req">*</b></span><input type="text" id="nb_bunk" placeholder="e.g. Sri Balaji Fuels"></label>
      <div class="f"><span>Oil company</span>
        <div class="chips">${['Indian Oil', 'BPCL', 'HPCL', 'Nayara', 'Shell', 'Jio-bp'].map(c =>
          `<button class="chip" data-act="pickbrand" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>
        <input type="text" id="nb_brand" placeholder="or type it here" aria-label="Oil company"></div>
      <label class="f"><span>Town</span><input type="text" id="nb_place" placeholder="e.g. Thanjavur, Tamil Nadu"></label>
    </div>
  </section>

  <section class="p step">
    <div class="stephead"><span class="sn">2</span><div><h2>The owner</h2><p>Their email is the username they sign in with.</p></div></div>
    <div class="pb">
      <label class="f"><span>Owner's name</span><input type="text" id="nb_name" placeholder="e.g. R Balaji"></label>
      <label class="f"><span>Phone</span><input type="tel" id="nb_phone" placeholder="e.g. 98765 43210" inputmode="tel"></label>
      <label class="f"><span>Owner's email <b class="req">*</b></span>
        <input type="email" id="nb_email" placeholder="e.g. balaji@example.com" inputmode="email"
               autocapitalize="none" spellcheck="false"></label>
    </div>
  </section>

  <section class="p step">
    <div class="stephead"><span class="sn">3</span><div><h2>Their password</h2><p>Made for you. You will send it to the owner on the next screen.</p></div></div>
    <div class="pb">
      <div class="pwrow">
        <label class="f"><span>Password</span><input type="text" id="nb_pass" class="pw" value="${esc(suggestPassword())}" spellcheck="false"></label>
        <button class="btn ghost" data-act="regen">Make another</button>
      </div>
      <p class="pwhint">At least 10 letters and numbers. The owner can change it after signing in.</p>
      <div class="note">${ico('info')}<span>Press <b>Create the bunk</b> and the next screen shows the login details,
        ready to send on WhatsApp, copy or print.</span></div>
    </div>
  </section>
  </div>

  <div class="actionbar">
    <button class="btn ghost big" data-tab="overview">Cancel</button>
    <button class="btn big" data-act="createbusiness">${ico('check')} Create the bunk</button>
  </div>
  <div id="nb_out"></div>`;
}

/* ------------------------------------------------- done: hand over ---- */
function vDone() {
  if (!doneCard) return vOverview();
  return `
  <div class="donehead">
    <span class="okmark">${ico('check')}</span>
    <div><h1>${esc(doneCard.bunk)} is ready</h1>
      <p>Now send these login details to ${esc(doneCard.owner || 'the owner')}.</p></div>
  </div>
  <div id="ho_out">${handover('Login details', doneCard.rows)}</div>
  <div class="actionbar">
    <button class="btn ghost big" data-act="gonew">${ico('plus')} Add another bunk</button>
    <button class="btn big" data-act="donehome">I have sent it — go home</button>
  </div>`;
}

/* The one moment the password is visible. Shown until dismissed, because the
   administrator has to get it to the customer before it disappears. */
function handover(title, rows, note) {
  const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
  return `<div class="handover">
    <h3>${esc(title)}</h3>
    <dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <div class="hacts">
      <a class="btn wa" href="https://wa.me/?text=${encodeURIComponent('BunkSoft login\n' + text)}" target="_blank" rel="noopener">${ico('chat')} Send on WhatsApp</a>
      <button class="btn ghost" data-act="copyblock" data-text="${esc(text)}">${ico('copy')} Copy</button>
      <button class="btn ghost" data-act="printhand">${ico('print')} Print</button>
      <button class="btn ghost" data-act="dismiss">Done</button>
    </div>
    <div class="warnline">${ico('info')}<span>${esc(note || 'This password is shown once. It is stored only as a hash, so it cannot be read back — if it is lost, make a new one with Forgot password.')}</span></div>
  </div>`;
}

/* -------------------------------------------------------- bunks ------- */
function vBusinesses() {
  const off = data.businesses.filter(b => b.disabled).length;
  return `
  <div class="pagehead">
    <div><h1>Bunks</h1><p>${data.businesses.length} bunk${data.businesses.length === 1 ? '' : 's'}${off ? ` · ${off} switched off` : ''}</p></div>
    <span class="grow"></span>
    <button class="btn" data-act="gonew">${ico('plus')} Add a new bunk</button>
  </div>
  <label class="searchbox">${ico('search')}
    <input type="search" id="bq" placeholder="Find a bunk — type its name, owner or town" aria-label="Find a bunk"></label>
  <div id="nb_out"></div>
  <div class="blist cards" id="btbody">${rowsBusinesses(data.businesses)}</div>
  <div class="note">${ico('info')}<span><b>Switch off</b> closes the whole bunk: its admins and managers cannot
    sign in until you switch it on again. Nothing is deleted and no figure changes. Use it when a bill is unpaid.</span></div>`;
}

function rowsBusinesses(list) {
  if (!list.length) return `<div class="empty big">No bunk matches.</div>`;
  return list.map(b => bunkCard(b, true)).join('');
}

/* -------------------------------------------------------- users ------- */
function vAccounts() {
  return `
  <div class="pagehead">
    <div><h1>Users</h1><p>Everyone who can sign in to BunkSoft</p></div>
  </div>
  <label class="searchbox">${ico('search')}
    <input type="search" id="aq" placeholder="Find a person — type their name or email" aria-label="Find a person"></label>
  <div class="split">
  <div class="blist cards" id="atbody">${rowsAccounts(data.accounts)}</div>

  <section class="p sticky">
    <div class="ph"><h2>Add a login</h2><span class="hint">for a worker — pick the bunk now, or later</span></div>
    <div class="pb">
      <label class="f"><span>Name</span><input type="text" id="nl_name" placeholder="e.g. M Raja"></label>
      <label class="f"><span>Email — their username <b class="req">*</b></span><input type="email" id="nl_email"
        inputmode="email" autocapitalize="none" spellcheck="false" placeholder="e.g. raja@example.com"></label>
      <label class="f"><span>Bunk</span><select id="nl_bunk">
        <option value="">Not yet</option>
        ${data.businesses.map(b => `<option value="${esc(b.bunk_id)}">${esc(b.name)}</option>`).join('')}
      </select></label>
      <label class="f"><span>Job at that bunk</span><select id="nl_role">
        <option value="operator">Manager — runs the day: sales, stock, oil, credit</option>
        <option value="manager">Admin — everything, with dashboard and settings</option>
      </select></label>
      <div class="pwrow span2">
        <label class="f"><span>Password</span><input type="text" id="nl_pass" class="pw" spellcheck="false"
          value="${esc(suggestPassword())}"></label>
        <button class="btn ghost" data-act="regen2">Make another</button>
        <button class="btn" data-act="createlogin">${ico('check')} Create the login</button>
      </div>
    </div>
    <div class="pb" style="padding-top:0"><div id="nl_out"></div></div>
  </section>
  </div>`;
}

function rowsAccounts(list) {
  if (!list.length) return `<div class="empty big">Nobody matches.</div>`;
  return list.map(a => {
    const bunks = Array.isArray(a.bunks) ? a.bunks : [];
    const status = a.suspended ? '<span class="pill bad">Blocked</span>'
      : a.confirmed ? '<span class="pill ok">Can sign in</span>' : '<span class="pill wr">Not confirmed</span>';
    return `<div class="bcard${a.suspended ? ' off' : ''}">
    <div class="bhead">
      <div class="av person">${esc(initials(a.full_name || a.email))}</div>
      <div class="bmain">
        <div class="bname">${esc(a.full_name || '—')}${a.is_admin ? ' <span class="pill ac">admin</span>' : ''}</div>
        <div class="bsub">${esc(a.email || '')}</div>
      </div>
      ${status}
    </div>
    <div class="bmeta">${bunks.length
        ? bunks.map(b => `${esc(b.name)} · <b>${esc(roleName(b.role))}</b>`).join(' &nbsp;|&nbsp; ')
        : 'Not on any bunk yet'} · ${a.last_sign_in_at ? 'last signed in ' + ago(a.last_sign_in_at) : 'never signed in yet'}</div>
    <div class="bacts">
      <button class="btn ghost" data-act="resetpw" data-id="${esc(a.user_id)}" data-email="${esc(a.email || '')}">${ico('key')} Password</button>
      <button class="btn ghost" data-act="attach" data-id="${esc(a.user_id)}" data-email="${esc(a.email || '')}">Bunks</button>
      ${a.user_id === me.user_id ? '' : `
        <button class="btn ghost" data-act="suspend" data-id="${esc(a.user_id)}"
          data-email="${esc(a.email || '')}" data-on="${a.suspended ? '0' : '1'}">${a.suspended ? 'Unblock' : 'Block'}</button>
        <button class="btn danger-ghost" data-act="delacct" data-id="${esc(a.user_id)}" data-email="${esc(a.email || '')}">Delete</button>`}
    </div></div>`;
  }).join('');
}

/* ------------------------------------------------------- admins ------- */
function vAdmins() {
  const admins = data.accounts.filter(a => a.is_admin);
  return `
  <div class="pagehead"><div><h1>Admins</h1><p>Subsel staff who can open this console</p></div></div>
  <div class="split">
  <div class="blist cards one">${admins.map(a => `<div class="bcard">
      <div class="bhead"><div class="av person">${esc(initials(a.full_name || a.email))}</div>
      <div class="bmain"><div class="bname">${esc(a.full_name || '—')}${a.user_id === me.user_id ? ' <span class="pill ac">you</span>' : ''}</div>
        <div class="bsub">${esc(a.email || '')} · last signed in ${ago(a.last_sign_in_at)}</div></div></div>
      <div class="bacts">${a.user_id === me.user_id
        ? '<span class="sub">You cannot remove yourself</span>'
        : `<button class="btn danger-ghost" data-act="revokeadmin" data-id="${esc(a.user_id)}"
             data-email="${esc(a.email || '')}">Remove admin</button>`}</div>
    </div>`).join('') || `<div class="empty big">No admins.</div>`}</div>
  <div class="side">

  <section class="p">
    <div class="ph"><h2>Make someone an admin</h2><span class="hint">they need a BunkSoft login first</span></div>
    <div class="pb two">
      <label class="f"><span>Their email</span>
        <input type="email" id="ga_email" inputmode="email" autocapitalize="none" spellcheck="false"
          placeholder="e.g. colleague@subsel.in"></label>
      <label class="f"><span>Note</span><input type="text" id="ga_note" placeholder="e.g. support desk"></label>
      <div class="span2"><button class="btn" data-act="grantadmin">Make admin</button></div>
    </div>
    <div class="pb" style="padding-top:0"><div class="note warn">${ico('info')}<span>An admin can create, block and delete
      every login. Give it only to Subsel staff. They still cannot see any bunk's sales.</span></div></div>
  </section>

  <section class="p">
    <div class="ph"><h2>Change your own password</h2></div>
    <div class="pb two">
      <label class="f"><span>New password</span><input type="password" id="mp_pass" autocomplete="new-password"></label>
      <label class="f"><span>Type it again</span><input type="password" id="mp_pass2" autocomplete="new-password"></label>
      <div class="span2"><button class="btn" data-act="mypassword">Change my password</button></div>
    </div>
  </section>
  </div></div>`;
}

/* ------------------------------------------------------ history ------- */
const ACTION_LABEL = {
  create_business: 'Created business', create_login: 'Created login', create_staff: 'Created staff login',
  set_password: 'Reset password', suspend: 'Suspended', reactivate: 'Reactivated',
  delete_account: 'Deleted account', delete_bunk: 'Removed bunk', set_member: 'Changed bunk access',
  remove_member: 'Removed bunk access', grant_admin: 'Granted admin', revoke_admin: 'Revoked admin',
  disable_bunk: 'Disabled business', enable_bunk: 'Enabled business',
  bootstrap_admin: 'First administrator created'
};
function vActivity() {
  return `
  <div class="pagehead"><div><h1>History</h1>
    <p>Everything done in this console, newest first. This log cannot be edited or deleted.</p></div></div>
  <section class="p"><div class="tw"><table class="t-audit">
      <thead><tr><th>When</th><th>Who</th><th>What</th><th>For</th><th>Detail</th></tr></thead>
      <tbody>${data.audit.map(r => `<tr>
        <td class="sub" title="${esc(r.at || '')}">${ago(r.at)}</td>
        <td class="sub">${esc(r.actor_email || '—')}</td>
        <td><b>${esc(ACTION_LABEL[r.action] || r.action)}</b></td>
        <td>${esc(r.target || '—')}</td>
        <td class="sub mono">${esc(detailLine(r.detail))}</td>
      </tr>`).join('') || `<tr><td colspan="5" class="empty">Nothing yet.</td></tr>`}
      </tbody></table></div></section>`;
}
function detailLine(d) {
  if (!d || typeof d !== 'object') return '';
  return Object.entries(d)
    .filter(([k]) => !/^(user_id|bunk_id)$/.test(k))
    .map(([k, v]) => `${k}=${v}`).join('  ') || '';
}

/* ================================ modals ================================ */
function modal(title, body, onOpen) {
  /* A modal opened from inside another one would otherwise strand the first
     Escape handler on window, and every modal after it would add one more. */
  if (modal._esc) removeEventListener('keydown', modal._esc);
  layer.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="ph"><h2>${esc(title)}</h2><span class="grow"></span>
      <button class="btn ghost" data-act="closemodal">Close</button></div>
    <div class="pb">${body}</div></div>`;
  layer.onclick = e => { if (e.target === layer) closeModal(); };
  const esckey = e => { if (e.key === 'Escape') closeModal(); };
  addEventListener('keydown', esckey);
  modal._esc = esckey;
  wire();
  if (onOpen) onOpen();
  const first = layer.querySelector('input,select,button');
  if (first) first.focus();
}
function closeModal() {
  layer.innerHTML = '';
  if (modal._esc) { removeEventListener('keydown', modal._esc); modal._esc = null; }
}

function modalTeam(bunkId) {
  const b = data.businesses.find(x => x.bunk_id === bunkId);
  if (!b) return;
  const team = data.accounts
    .filter(a => (a.bunks || []).some(x => x.bunk_id === bunkId))
    .map(a => ({ ...a, role: (a.bunks || []).find(x => x.bunk_id === bunkId).role }));
  modal(b.name + ' — team', `
    <div class="mlist">${team.map(t => `<div class="mrow">
        <div class="av person sm">${esc(initials(t.full_name || t.email))}</div>
        <div class="bmain"><div class="bname">${esc(t.full_name || '—')}</div><div class="bsub">${esc(t.email)}</div></div>
        <select data-role-for="${esc(t.user_id)}" aria-label="Job of ${esc(t.full_name || t.email)}">
          ${roleOptions(t.role)}
        </select>
        <button class="btn ghost" data-act="saverole" data-bunk="${esc(bunkId)}" data-id="${esc(t.user_id)}">Save</button>
        <button class="btn danger-ghost" data-act="unassign" data-bunk="${esc(bunkId)}" data-id="${esc(t.user_id)}"
          data-email="${esc(t.email)}">Remove</button>
      </div>`).join('') || `<div class="empty">Nobody is on this bunk yet.</div>`}</div>
    <button class="btn big wide" data-act="addstaff" data-id="${esc(bunkId)}">${ico('plus')} Add a worker to this bunk</button>
    <div class="note">${ico('info')}<span>Remove only takes them off this bunk. Their login stays, so they can be added to another bunk.</span></div>`);
}

function modalAddStaff(bunkId) {
  const b = data.businesses.find(x => x.bunk_id === bunkId);
  if (!b) return;
  modal('Add a worker to ' + b.name, `
    <label class="f"><span>Name</span><input type="text" id="as_name" placeholder="e.g. M Raja"></label>
    <label class="f"><span>Email — their username <b class="req">*</b></span><input type="email" id="as_email"
      inputmode="email" autocapitalize="none" spellcheck="false" placeholder="e.g. raja@example.com"></label>
    <label class="f"><span>Job</span><select id="as_role">
      <option value="operator">Manager — runs the day: sales, stock, oil, credit</option>
      <option value="manager">Admin — everything, with dashboard and settings</option>
    </select></label>
    <div class="pwrow">
      <label class="f"><span>Password</span>
        <input type="text" id="as_pass" class="pw" spellcheck="false" value="${esc(suggestPassword())}"></label>
      <button class="btn ghost" data-act="regen3">Make another</button>
    </div>
    <button class="btn big wide" data-act="dostaff" data-bunk="${esc(bunkId)}">${ico('check')} Create the login</button>
    <div id="as_out"></div>`);
}

function modalResetPw(userId, email) {
  modal('New password', `
    <p class="msub">For <b>${esc(email)}</b>. The old password stops working at once.</p>
    <div class="pwrow">
      <label class="f"><span>New password</span>
        <input type="text" id="rp_pass" class="pw" spellcheck="false" value="${esc(suggestPassword())}"></label>
      <button class="btn ghost" data-act="regen4">Make another</button>
    </div>
    <button class="btn big wide" data-act="doreset" data-id="${esc(userId)}" data-email="${esc(email)}">${ico('check')} Save the new password</button>
    <div id="rp_out"></div>`);
}

function modalAttach(userId, email) {
  const acct = data.accounts.find(a => a.user_id === userId);
  const has = new Set((acct?.bunks || []).map(b => b.bunk_id));
  modal('Bunks for ' + email, `
    <p class="msub">Pick a job at each bunk this person works at, then press Save on that line.</p>
    <div class="mlist">${data.businesses.map(b => {
        const cur = (acct?.bunks || []).find(x => x.bunk_id === b.bunk_id);
        return `<div class="mrow">
          <div class="bmain"><div class="bname">${esc(b.name)}</div><div class="bsub">${esc(b.place || '')}</div></div>
          <select data-att-for="${esc(b.bunk_id)}" aria-label="Job at ${esc(b.name)}">
            ${roleOptions(cur ? cur.role : '', true)}
          </select>
          <button class="btn ghost" data-act="doattach" data-bunk="${esc(b.bunk_id)}"
            data-id="${esc(userId)}">Save</button></div>`;
      }).join('') || `<div class="empty">No bunks yet.</div>`}</div>
    ${has.size ? '' : `<div class="note warn">${ico('info')}<span>This person is not on any bunk yet, so the app will ask them to contact you.</span></div>`}`);
}

/* Home → Add a worker: which bunk first, then the usual form. */
function modalPickBunk() {
  if (!data.businesses.length) return toast('Add a bunk first — a worker belongs to a bunk.', true);
  modal('Add a worker', `
    <label class="f"><span>Which bunk will they work at?</span><select id="pk_bunk">
      ${data.businesses.map(b => `<option value="${esc(b.bunk_id)}">${esc(b.name)}${b.place ? ' — ' + esc(b.place) : ''}</option>`).join('')}
    </select></label>
    <button class="btn big wide" data-act="pickworker">Next ${ico('next')}</button>`);
}
/* Home → Forgot password: whose, then the usual form. */
function modalPickUser() {
  const list = data.accounts.slice().sort((a, b) => String(a.full_name || a.email).localeCompare(String(b.full_name || b.email)));
  modal('Forgot password', `
    <label class="f"><span>Whose password?</span><select id="pk_user">
      ${list.map(a => `<option value="${esc(a.user_id)}" data-email="${esc(a.email || '')}">${esc(a.full_name || a.email)}${a.full_name ? ' — ' + esc(a.email) : ''}</option>`).join('')}
    </select></label>
    <button class="btn big wide" data-act="pickpw">Next ${ico('next')}</button>`);
}

function modalConfirm(title, bodyHtml, confirmLabel, expected, onConfirm) {
  modal(title, `
    ${bodyHtml}
    <label class="f"><span>To be sure, type <code>${esc(expected)}</code> here</span>
      <input type="text" id="cf_txt" spellcheck="false" autocomplete="off"></label>
    <div class="mfoot">
      <button class="btn ghost big" data-act="closemodal">Cancel</button>
      <button class="btn danger big" id="cf_do">${esc(confirmLabel)}</button>
    </div>`, () => {
    $('#cf_do').onclick = () => {
      const typed = $('#cf_txt').value.trim();
      if (typed.toLowerCase() !== String(expected).toLowerCase())
        return toast('That does not match. Nothing was changed.', true);
      closeModal();
      onConfirm(typed);
    };
  });
}

/* ================================ wiring ================================ */
/* What was typed into a form, so a refusal (a short password, an email in
   use) does not wipe it when the screen is drawn again. Kept until the next
   successful create, never stored anywhere. */
let draft = {};
function keepDraft(prefix) {
  $$(`[id^="${prefix}"]`).forEach(e => { if ('value' in e) draft[e.id] = e.value; });
}
function restoreDraft() {
  Object.entries(draft).forEach(([id, v]) => { const e = document.getElementById(id); if (e && 'value' in e) e.value = v; });
}
function wire() {
  $$('[data-tab]').forEach(el => el.onclick = () => { tab = el.dataset.tab; draft = {}; render(); scrollTo(0, 0); });

  const bq = $('#bq');
  if (bq) bq.oninput = () => {
    const q = bq.value.trim().toLowerCase();
    $('#btbody').innerHTML = rowsBusinesses(!q ? data.businesses : data.businesses.filter(b =>
      [b.name, b.brand, b.place, b.owner_name, b.owner_email].some(v => String(v || '').toLowerCase().includes(q))));
    wire();
  };
  const aq = $('#aq');
  if (aq) aq.oninput = () => {
    const q = aq.value.trim().toLowerCase();
    $('#atbody').innerHTML = rowsAccounts(!q ? data.accounts : data.accounts.filter(a =>
      [a.email, a.full_name].some(v => String(v || '').toLowerCase().includes(q))));
    wire();
  };

  $$('[data-act]').forEach(el => { el.onclick = () => handle(el.dataset.act, el); });
}

function handle(action, el) {
  const H = {
    closemodal: closeModal,
    dismiss: () => { const p = el.closest('.handover'); if (p) p.remove(); },
    copyblock: () => copy(el.dataset.text, 'Details'),
    regen:  () => { $('#nb_pass').value = suggestPassword(); },
    regen2: () => { $('#nl_pass').value = suggestPassword(); },
    regen3: () => { $('#as_pass').value = suggestPassword(); },
    regen4: () => { $('#rp_pass').value = suggestPassword(); },

    /* ---- screens and pickers (no data changes) ---- */
    gonew: () => { tab = 'new'; doneCard = null; draft = {}; render(); scrollTo(0, 0); },
    donehome: () => { tab = 'overview'; doneCard = null; render(); scrollTo(0, 0); },
    goworker: modalPickBunk,
    gopassword: modalPickUser,
    pickworker: () => { const id = $('#pk_bunk')?.value; if (id) modalAddStaff(id); },
    pickpw: () => { const o = $('#pk_user')?.selectedOptions[0]; if (o) modalResetPw(o.value, o.dataset.email); },
    pickbrand: () => {
      $('#nb_brand').value = el.dataset.v;
      $$('.chip').forEach(c => c.setAttribute('aria-pressed', String(c === el)));
    },
    printhand: () => { document.body.classList.add('printing-handover'); print();
      setTimeout(() => document.body.classList.remove('printing-handover'), 500); },
    openbunk: () => {
      const b = data.businesses.find(x => x.bunk_id === el.dataset.id); tab = 'business'; render();
      const q = $('#bq'); if (b && q) { q.value = b.name; q.oninput(); }
    },

    /* ---- create a whole business ---- */
    createbusiness: () => {
      const v = id => ($('#' + id)?.value || '').trim();
      keepDraft('nb_');
      const bunk = v('nb_bunk'), email = v('nb_email'), pass = $('#nb_pass').value;
      if (!bunk) return toast('Give the bunk a name.', true);
      if (!email) return toast("Enter the owner's email — that is their username.", true);
      return act(async () => {
        const res = await rpc('admin_create_business', {
          p_bunk_name: bunk, p_email: email, p_password: pass,
          p_owner_name: v('nb_name') || null, p_brand: v('nb_brand') || null,
          p_place: v('nb_place') || null, p_phone: v('nb_phone') || null, p_seed: true
        });
        doneCard = {
          bunk: res.bunk || bunk, owner: v('nb_name'),
          rows: [['Bunk', res.bunk], ['Sign in at', new URL('../', location.href).href],
                 ['Username', res.email], ['Password', pass]]
        };
        tab = 'done'; draft = {};
      }, 'Bunk created.');
    },

    /* ---- create a standalone login ---- */
    createlogin: () => {
      keepDraft('nl_');
      const name = ($('#nl_name')?.value || '').trim();
      const email = ($('#nl_email')?.value || '').trim();
      const pass = $('#nl_pass').value;
      const bunk = $('#nl_bunk').value, role = $('#nl_role').value;
      if (!email) return toast('Enter the email for the login.', true);
      return act(async () => {
        if (bunk) {
          await rpc('admin_create_staff', {
            p_bunk: bunk, p_email: email, p_password: pass, p_role: role,
            p_full_name: name || null, p_phone: null
          });
        } else {
          await rpc('admin_create_login', {
            p_email: email, p_password: pass, p_full_name: name || null, p_phone: null
          });
        }
        draft = {};
        pendingHandover = {
          into: 'nl_out',
          title: 'Hand these over to ' + (name || email),
          rows: [['Sign in at', new URL('../', location.href).href],
                 ['Username', email.toLowerCase()], ['Password', pass]]
        };
      }, 'Login created.');
    },

    /* ---- staff, from the modal ---- */
    dostaff: () => {
      const email = ($('#as_email')?.value || '').trim();
      const pass = $('#as_pass').value, name = ($('#as_name')?.value || '').trim();
      const role = $('#as_role').value, bunk = el.dataset.bunk;
      if (!email) return toast('Enter their email.', true);
      return act(async () => {
        await rpc('admin_create_staff', {
          p_bunk: bunk, p_email: email, p_password: pass, p_role: role,
          p_full_name: name || null, p_phone: null
        });
        closeModal();
        pendingHandover = {
          into: tab === 'accounts' ? 'nl_out' : 'nb_out',
          title: 'Hand these over to ' + (name || email),
          rows: [['Sign in at', new URL('../', location.href).href],
                 ['Username', email.toLowerCase()], ['Password', pass], ['Role', role]]
        };
      }, 'Staff login created.');
    },

    /* ---- passwords ---- */
    resetpw: () => modalResetPw(el.dataset.id, el.dataset.email),
    doreset: () => {
      const pass = $('#rp_pass').value, id = el.dataset.id, email = el.dataset.email;
      return act(async () => {
        await rpc('admin_set_password', { p_user: id, p_password: pass });
        closeModal();
        pendingHandover = {
          into: tab === 'accounts' ? 'nl_out' : 'nb_out',
          title: 'New password for ' + email,
          rows: [['Sign in at', new URL('../', location.href).href],
                 ['Username', email], ['Password', pass]]
        };
      }, 'Password changed.');
    },
    mypassword: () => {
      const a = $('#mp_pass').value, b = $('#mp_pass2').value;
      if (!a) return toast('Enter a new password.', true);
      if (a !== b) return toast('The two passwords do not match.', true);
      return act(async () => {
        const { error } = await sb.auth.updateUser({ password: a });
        if (error) throw new Error(error.message);
        $('#mp_pass').value = ''; $('#mp_pass2').value = '';
      }, 'Your password has been changed.');
    },

    /* ---- disable or enable a whole business ---- */
    togglebunk: () => {
      const off = el.dataset.on === '1', id = el.dataset.id, name = el.dataset.name;
      return act(() => rpc('admin_set_bunk_disabled', { p_bunk: id, p_disabled: off }),
        off ? name + ' switched off — nobody on that bunk can sign in now.'
            : name + ' switched on — the bunk is working again.');
    },

    /* ---- suspend, delete ---- */
    suspend: () => {
      const on = el.dataset.on === '1', email = el.dataset.email, id = el.dataset.id;
      if (!on) return act(() => rpc('admin_set_suspended', { p_user: id, p_suspended: false }),
        email + ' unblocked — they can sign in again.');
      return modalConfirm('Block ' + email,
        `<div class="note warn">${ico('info')}<span>They will not be able to sign in. Every record stays exactly as it is,
          and you can unblock them at any time.</span></div>`,
        'Block the login', email,
        () => act(() => rpc('admin_set_suspended', { p_user: id, p_suspended: true }), email + ' blocked.'));
    },
    delacct: () => {
      const email = el.dataset.email, id = el.dataset.id;
      modalConfirm('Delete ' + email,
        `<div class="note bad">${ico('info')}<span>This removes the login for good. The bunk and its records stay, but
          this person loses access and the login cannot be brought back. <b>Block</b> is usually what you want.</span></div>`,
        'Delete the login', email,
        typed => act(() => rpc('admin_delete_account', { p_user: id, p_confirm_email: typed }), 'Account deleted.'));
    },
    /* ---- membership ---- */
    team: () => modalTeam(el.dataset.id),
    addstaff: () => modalAddStaff(el.dataset.id),
    attach: () => modalAttach(el.dataset.id, el.dataset.email),
    saverole: () => {
      const role = layer.querySelector(`[data-role-for="${el.dataset.id}"]`)?.value;
      return act(() => rpc('admin_set_member', { p_bunk: el.dataset.bunk, p_user: el.dataset.id, p_role: role }),
        'Job changed to ' + roleName(role) + '.');
    },
    unassign: () => act(async () => {
      await rpc('admin_remove_member', { p_bunk: el.dataset.bunk, p_user: el.dataset.id });
      closeModal();
    }, 'Removed from the bunk.'),
    doattach: () => {
      const role = layer.querySelector(`[data-att-for="${el.dataset.bunk}"]`)?.value;
      return act(async () => {
        if (role) await rpc('admin_set_member', { p_bunk: el.dataset.bunk, p_user: el.dataset.id, p_role: role });
        else await rpc('admin_remove_member', { p_bunk: el.dataset.bunk, p_user: el.dataset.id });
        closeModal();
      }, role ? 'Access set: ' + roleName(role) + '.' : 'Access removed.');
    },

    /* ---- administrators ---- */
    grantadmin: () => {
      const email = ($('#ga_email')?.value || '').trim();
      if (!email) return toast('Enter the email of an existing login.', true);
      return modalConfirm('Make ' + email + ' an admin',
        `<div class="note warn">${ico('info')}<span>${esc(email)} will be able to create, block and delete every login.
          Only for Subsel staff.</span></div>`,
        'Make admin', email,
        () => act(() => rpc('admin_grant_admin', { p_email: email, p_note: ($('#ga_note')?.value || '').trim() || null }),
          email + ' is now an administrator.'));
    },
    revokeadmin: () => {
      const email = el.dataset.email, id = el.dataset.id;
      modalConfirm('Remove ' + email + ' as admin',
        `<div class="note warn">${ico('info')}<span>${esc(email)} keeps their login but can no longer open this console.</span></div>`,
        'Remove admin', email,
        () => act(() => rpc('admin_revoke_admin', { p_user: id }), 'Admin removed.'));
    }
  };
  const fn = H[action];
  if (fn) fn();
}

/* ================================= boot ================================= */
async function boot() {
  let session = null;
  try { const { data: d } = await sb.auth.getSession(); session = d.session; } catch {}
  if (!session) return screenSignIn('');

  try { me = await rpc('admin_whoami'); }
  catch (e) { return screenSignIn(human(e)); }

  if (!me || me.is_admin !== true) return screenRefused(session.user.email);

  try { await load(); }
  catch (e) { return screenSignIn(human(e)); }

  bumpIdle();
  startIdleWatch();
  render();
}

if (!configured) {
  screenNotConfigured();
} else {
  sb = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: {
      /* Its own key and its own storage: closing the tab ends the admin
         session, and it never collides with a bunk session in this browser. */
      storageKey: 'bunksoft-admin-auth',
      storage: (() => { try { sessionStorage.setItem('_t', '1'); sessionStorage.removeItem('_t'); return sessionStorage; } catch { return undefined; } })(),
      persistSession: true, autoRefreshToken: true, detectSessionInUrl: false
    },
    global: { headers: { 'x-client-info': 'bunksoft-admin' } }
  });
  sb.auth.onAuthStateChange((_e, s) => { if (!s && me) { me = null; screenSignIn(''); } });
  document.getElementById('a_out').onclick = async () => {
    await sb.auth.signOut(); me = null; screenSignIn('');
  };
  document.getElementById('a_theme').onclick = toggleTheme;
  boot();
}
