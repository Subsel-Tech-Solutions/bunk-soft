/* ============================================================================
   BunkSoft — Supabase client, authentication and data repository.
   Subsel Tech Solutions Pvt Ltd

   The repository hands the UI exactly the shapes it already works with:
     config   {station, brand, place, shifts[], heads[], products[], nozzles[]}
     tanks    [{id,name,product,capacity,stock,min}]
     customers[{id,name,phone,vehicle,limit,opening,balance,txns[]}]
     day      {date, rates{}, shifts{}, receipts[], dips[], expenses[],
               payments[], deposits[], openingCash, cashCounted}
   Everything below that line is SQL. Tank stock is never written from here —
   database triggers own it, so we re-read tanks after anything that moves fuel.
   ========================================================================== */

export const cfg = window.BUNKSOFT_CONFIG || {};

/* Allow QA to point a deployed build at a database without a rebuild.
   A filled-in config.js always wins. That ordering matters: if a stored
   override could outrank it, anything able to write to localStorage on this
   origin could quietly aim a live deployment at someone else's database and
   collect every password typed into it. On a configured build the override is
   not read at all, and any leftover value is cleared. */
const OVERRIDE_KEY = 'bunksoft.supabase';
const VALID_URL = /^https:\/\/[a-z0-9-]{1,64}\.supabase\.(co|in)$/i;

export function storedOverride() {
  try {
    const o = JSON.parse(localStorage.getItem(OVERRIDE_KEY) || 'null');
    if (!o || typeof o.url !== 'string' || typeof o.key !== 'string') return null;
    if (!VALID_URL.test(o.url) || o.key.length < 40) return null;
    return o;
  } catch { return null; }
}
export function saveOverride(url, key) {
  if (!VALID_URL.test(String(url || ''))) throw new Error('That is not a Supabase project URL.');
  if (String(key || '').length < 40) throw new Error('That anon key looks too short.');
  try { localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ url, key })); } catch {}
}
export function clearOverride() {
  try { localStorage.removeItem(OVERRIDE_KEY); } catch {}
}

const baked = !!(cfg.supabaseUrl && cfg.supabaseAnonKey && !/YOUR_/.test(cfg.supabaseUrl));
const ov = baked ? null : storedOverride();
if (baked) clearOverride();

export const SUPABASE_URL = baked ? cfg.supabaseUrl : ((ov && ov.url) || '');
export const SUPABASE_KEY = baked ? cfg.supabaseAnonKey : ((ov && ov.key) || '');
export const configured = !!(SUPABASE_URL && SUPABASE_KEY);

export let sb = null;
export function initClient(createClient) {
  if (!configured) return null;
  sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      persistSession: true, autoRefreshToken: true, detectSessionInUrl: true,
      /* Named so the business app and the admin console cannot ever share a
         session, even in the same browser. */
      storageKey: 'bunksoft-app-auth'
    },
    global: { headers: { 'x-client-info': 'bunksoft-app' } }
  });
  return sb;
}

/* The signed-in email, for display only. Never used for a permission check —
   that is what the database policies are for. */
export let sessionEmail = '';
export function setSessionEmail(e) { sessionEmail = e || ''; }

/* ------------------------------------------------------------------ auth -- */
/* There is no signUp() here. Accounts are created by an administrator in the
   separate console, so the business app has no code path that can make one. */
export const auth = {
  async session() { const { data } = await sb.auth.getSession(); return data.session || null; },
  async user() { const { data } = await sb.auth.getUser(); return data.user || null; },
  signIn: (email, password) => sb.auth.signInWithPassword({ email: String(email || '').trim().toLowerCase(), password }),
  reset: (email) => sb.auth.resetPasswordForEmail(String(email || '').trim().toLowerCase(),
    { redirectTo: new URL('.', location.href).href }),
  /* Used by the screen a password-reset link lands on. Supabase puts the
     browser into a short-lived recovery session when the link is followed;
     this is what turns that into a new password. */
  setPassword: (password) => sb.auth.updateUser({ password }),
  signOut: () => sb.auth.signOut(),
  /* The event matters as well as the session: Supabase fires
     PASSWORD_RECOVERY when a reset link is followed, and the app has to show
     the "choose a new password" screen rather than open the bunk. */
  onChange: (fn) => sb.auth.onAuthStateChange((e, s) => fn(s, e))
};

/* Errors from PostgREST are readable but long; trim to something an operator
   can act on, while keeping the real message for the console. */
function fail(context, error) {
  if (!error) return;
  console.error('[BunkSoft]', context, error);
  const msg = error.message || String(error);
  if (/row-level security/i.test(msg))
    throw new Error('You do not have permission to do that. Ask your admin.');
  if (/duplicate key/i.test(msg)) throw new Error('That entry already exists.');
  if (/JWT|session/i.test(msg)) throw new Error('Your session expired — please sign in again.');
  throw new Error(msg);
}
async function run(context, q) {
  const { data, error } = await q;
  if (error) fail(context, error);
  return data;
}
/* An update or delete the database's rules filter out does not fail: it just
   touches no rows. Without this check the app said "Expense removed." when
   nothing had been removed. Use with a query that ends in .select('id'). */
async function runOne(context, q) {
  const data = await run(context, q);
  if (!data || (Array.isArray(data) && !data.length))
    throw new Error('Only an admin can change this.');
  return data;
}

/* --------------------------------------------------- the October migration --
   supabase/fixes.sql adds readings.rollover_add, shifts.rates_at_close,
   record_dip() and last_closings(). If someone deploys this build without
   running it, every one of those is missing and a shift save fails outright
   with "Could not find the 'rates_at_close' column of 'shifts' in the schema
   cache" — the operator cannot work, and the message means nothing to them.

   So we ask the database once, at startup, and keep working either way: the
   new fields are simply left off until the migration is there. The app shows
   the administrator what to run. Nothing silently produces a wrong figure —
   the parts that depend on the migration are the parts that get switched off.

   PostgREST caches the schema, so a column added a moment ago can still read
   as missing. fixes.sql ends with `notify pgrst, 'reload schema'` for that
   reason; anyone hitting it anyway can reload the page. */
let MIGRATION = null;
/* save_shift() from fixes_nov.sql: null = not tried yet, false = not there */
let SAVE_RPC = null;                 /* null = not asked yet */
/* fixes_tracker.sql (v1.9.0): null = not asked yet, true/false once known.
   Without it the app keeps working exactly as before; the new fields are left
   off every write and the admin is told what to run. */
let TRACKER = null;
async function checkTracker() {
  try {
    const { error } = await sb.from('credit_txns').select('status').limit(1);
    TRACKER = !error;
    if (error) console.warn('[BunkSoft] supabase/fixes_tracker.sql has not been run on this database.', error.message);
  } catch (e) { TRACKER = false; }
  return TRACKER;
}
const T_ON = () => TRACKER === true;
/* fixes_v2.sql (v2.0.0): Close day, the Manager in Settings, oil purchase
   bills. Same pattern: without it everything works as in 1.9. */
let V2 = null;
async function checkV2() {
  try {
    const { error } = await sb.from('business_days').select('closed').limit(1);
    V2 = !error;
    if (error) console.warn('[BunkSoft] supabase/fixes_v2.sql has not been run on this database.', error.message);
  } catch (e) { V2 = false; }
  return V2;
}
/* Ledger rows, newest first, from credit_txns rows in that order and the
   customer's current balance. */
function ledgerRows(list, balance) {
  /* the same rule as the customer_balances view: sales add, payments take away */
  const effect = t => t.kind === 'payment' ? -Number(t.amount) : t.kind === 'sale' ? Number(t.amount) : 0;
  let running = Number(balance) || 0;
  return list.map(t => {
    const row = {
      id: t.id, date: t.day, type: t.kind, amount: Number(t.amount),
      label: t.kind === 'payment' ? (t.mode || 'Cash') + (t.note ? ' · ' + t.note : '')
           : t.kind === 'opening' ? 'Opening balance'
           : (t.slip_no ? 'Slip ' + t.slip_no : 'Credit sale'),
      qty: Number(t.qty) || 0,
      bal: Math.round(running * 100) / 100
    };
    running -= effect(t);
    return row;
  });
}

/* A credit bill from the oil counter (fixes_dec.sql) is a credit_txns sale
   with no shift and slip "OIL-<bill>". It belongs on the customer's ledger,
   but not in a day's fuel credit: the shift and cash figures never saw it. */
const isOilTxn = t => !t.shift_id && /^OIL-\d+$/.test(t.slip_no || '');
/* fixes_tracker.sql: what else a credit sale carries. Bill no. is slip_no. */
/* One oil bill as the app uses it. payments is the split (fixes_tracker.sql);
   a bill paid one way has it worked out from its mode. */
const oilSaleRow = s => {
  const grand = Number(s.grand_total);
  const pay = s.payments && typeof s.payments === 'object' ? s.payments
    : { [s.mode === 'Credit' ? 'Credit' : s.mode]: grand };
  return {
    id: s.id, bill: s.bill_no, day: s.day, name: s.customer_name || '', phone: s.phone || '', mode: s.mode,
    cust: s.customer_id, items: s.items || [], total: Number(s.total), discount: Number(s.discount),
    grand, voided: !!s.voided, email: s.email || '', cashier: s.cashier || '',
    pct: s.discount_pct == null ? null : Number(s.discount_pct),
    pay: Object.fromEntries(Object.entries(pay).map(([k, v]) => [k, Number(v) || 0])),
    time: new Date(s.created_at).toTimeString().slice(0, 5)
  };
};
const slipExtras = t => ({
  indent: t.indent_no || '', rate: t.rate == null ? null : Number(t.rate),
  status: t.status || '', note: t.note || ''
});
/* A table or function from fixes_dec.sql is not on this database yet. */
const missingTable = e => {
  const m = String((e && (e.message || e)) || '');
  return missingFunction(e) || /relation .* does not exist/i.test(m) || /Could not find the table/i.test(m)
    || e?.code === 'PGRST205' || e?.code === '42P01';
};
function decNotRun(e) {
  if (!missingTable(e)) return;
  throw new Error('This needs the December update. Ask your BunkSoft administrator to run supabase/fixes_dec.sql in Supabase.');
}

export function migrationReady() { return MIGRATION === true; }
export function migrationChecked() { return MIGRATION !== null; }

/* "column not found" from PostgREST, in either of the shapes it sends. */
const missingColumn = e => {
  const m = String((e && (e.message || e)) || '');
  return /schema cache/i.test(m) || /column .* does not exist/i.test(m) || e?.code === 'PGRST204';
};
const missingFunction = e => {
  const m = String((e && (e.message || e)) || '');
  return /schema cache/i.test(m) || /function .* does not exist/i.test(m) || e?.code === 'PGRST202';
};

async function checkMigration() {
  try {
    const { error } = await sb.from('shifts').select('rates_at_close').limit(1);
    MIGRATION = !error;
    if (error) console.warn('[BunkSoft] supabase/fixes.sql has not been run on this database.', error.message);
  } catch (e) {
    MIGRATION = false;
  }
  return MIGRATION;
}

/* ------------------------------------------------------------- the bunk -- */
export const repo = {
  bunkId: null,
  role: 'operator',

  setBunk(id, role) { this.bunkId = id; this.role = role || 'operator'; },
  canConfigure() { return this.role === 'owner' || this.role === 'manager'; },
  /* Has supabase/fixes.sql been applied to this database? See checkMigration. */
  migrationReady() { return MIGRATION === true; },
  migrationChecked() { return MIGRATION !== null; },
  /* Has supabase/fixes_tracker.sql been applied? */
  trackerReady() { return TRACKER === true; },
  trackerChecked() { return TRACKER !== null; },
  v2Ready() { return V2 === true; },
  v2Checked() { return V2 !== null; },
  /* Settings (products, rates, tanks, nozzles, oils, oil stock): the Admin
     always; the Manager too once fixes_v2.sql is on the database. */
  canSetup() { return this.canConfigure() || (V2 === true && this.role === 'operator'); },

  myBunks() { return run('my_bunks', sb.rpc('my_bunks')); },

  /* createBunk() used to live here. Bunks are now created by an administrator
     in the /admin/ console, and the database no longer grants create_bunk()
     to a signed-in user, so calling it from here would fail anyway. */

  addMember(email, role) {
    return run('add_member', sb.rpc('add_member', { p_bunk: this.bunkId, p_email: email, p_role: role }));
  },
  /* Two queries rather than one embedded select. PostgREST can only embed
     across a foreign key, and memberships has none to profiles — both point
     at auth.users instead — so `profiles(full_name)` fails with PGRST200 and
     the team list never loads. Joining here needs no relationship at all. */
  async members() {
    const rows = await run('members', sb.from('memberships')
      .select('user_id, role, created_at').eq('bunk_id', this.bunkId));
    const ids = (rows || []).map(r => r.user_id);
    let names = {};
    if (ids.length) {
      const profs = await run('memberProfiles',
        sb.from('profiles').select('id, full_name').in('id', ids));
      (profs || []).forEach(p => { names[p.id] = p.full_name; });
    }
    return (rows || []).map(r => ({
      userId: r.user_id, role: r.role,
      name: names[r.user_id] || '—', since: r.created_at
    })).sort((a, b) =>
      ({ owner: 0, manager: 1, operator: 2 }[a.role] - { owner: 0, manager: 1, operator: 2 }[b.role])
      || String(a.name).localeCompare(String(b.name)));
  },
  removeMember(userId) {
    return run('removeMember', sb.from('memberships').delete()
      .eq('bunk_id', this.bunkId).eq('user_id', userId));
  },

  /* ---------------------------------------------------- reference data -- */
  /* Archived products and nozzles are loaded too, carrying an `archived`
     flag. They used to be filtered out here, which meant historic readings
     were joined to the CURRENT nozzle list: retiring a dispenser erased its
     sales from every day it had ever worked. The app hides archived items
     from the entry forms and from Settings; only reads of the past use
     them. */
  async loadConfig() {
    /* Asked once per session, before anything that depends on it. */
    if (MIGRATION === null) await checkMigration();
    if (TRACKER === null) await checkTracker();
    if (V2 === null) await checkV2();
    const [bunk, products, nozzles] = await Promise.all([
      run('bunk', sb.from('bunks').select('*').eq('id', this.bunkId).single()),
      run('products', sb.from('products').select('*').eq('bunk_id', this.bunkId).order('sort_order')),
      run('nozzles', sb.from('nozzles').select('*').eq('bunk_id', this.bunkId).order('sort_order'))
    ]);
    return {
      station: bunk.name, brand: bunk.brand || '', place: bunk.place || '',
      shifts: bunk.shift_names || ['Morning', 'Evening'],
      heads: bunk.expense_heads || [],
      products: (products || []).map(p => ({
        id: p.id, code: p.code, name: p.name, short: p.short_name,
        sell: Number(p.sell_rate), buy: Number(p.buy_rate), sort: p.sort_order,
        archived: !!p.archived
      })),
      nozzles: (nozzles || []).map(n => ({
        id: n.id, name: n.name, product: n.product_id, tank: n.tank_id, sort: n.sort_order,
        archived: !!n.archived
      }))
    };
  },

  /* The closing reading each nozzle last carried before `date`, answered from
     the records rather than from whatever days happen to be in memory. The
     app used to fall back to 0, and a shift saved that way booked the meter's
     whole lifetime total as one day's sale. */
  async lastClosings(date) {
    if (MIGRATION === false) return {};      /* fall back to days in memory */
    const { data, error } = await sb.rpc('last_closings', { p_bunk: this.bunkId, p_before: date });
    if (error) {
      if (missingFunction(error)) { MIGRATION = false; return {}; }
      fail('last_closings', error);
    }
    const out = {};
    (data || []).forEach(r => { out[r.nozzle_id] = Number(r.closing); });
    return out;
  },

  async loadTanks() {
    const rows = await run('tanks', sb.from('tanks').select('*')
      .eq('bunk_id', this.bunkId).eq('archived', false).order('sort_order'));
    return (rows || []).map(t => ({
      id: t.id, name: t.name, product: t.product_id, capacity: Number(t.capacity),
      stock: Number(t.current_stock), min: Number(t.min_level), sort: t.sort_order
    }));
  },

  saveBunkSettings(c) {
    return run('saveBunkSettings', sb.from('bunks').update({
      name: c.station, brand: c.brand || null, place: c.place || null,
      shift_names: c.shifts, expense_heads: c.heads
    }).eq('id', this.bunkId));
  },

  async saveProduct(p) {
    const row = {
      bunk_id: this.bunkId, code: p.code || (p.short || 'new').toLowerCase().replace(/[^a-z0-9]/g, ''),
      name: p.name, short_name: p.short, sell_rate: p.sell, buy_rate: p.buy, sort_order: p.sort || 0
    };
    if (p.id && !String(p.id).startsWith('new')) {
      return run('updateProduct', sb.from('products').update(row).eq('id', p.id));
    }
    return run('insertProduct', sb.from('products').insert(row).select('id').single());
  },
  /* fixes_nov.sql: the audit trail, newest first. Owners and managers only;
     the database returns nothing to anyone else. */
  loadAudit(limit = 200) {
    return run('audit', sb.from('bunk_audit').select('*').eq('bunk_id', this.bunkId)
      .order('at', { ascending: false }).limit(limit));
  },
  /* fixes_nov.sql: the stock already in a tank on day one. */
  setOpeningStock(tankId, qty) {
    return run('setOpeningStock', sb.rpc('set_opening_stock', { p_bunk: this.bunkId, p_tank: tankId, p_qty: qty }));
  },
  archiveProduct(id) {
    return run('archiveProduct', sb.from('products').update({ archived: true }).eq('id', id));
  },

  async saveTank(t) {
    const row = {
      bunk_id: this.bunkId, name: t.name, product_id: t.product || null,
      capacity: t.capacity, min_level: t.min, sort_order: t.sort || 0
    };
    /* current_stock is deliberately absent — triggers own it. An owner
       correcting stock does it through a dip reading, which leaves a trail. */
    if (t.id && !String(t.id).startsWith('new')) {
      return run('updateTank', sb.from('tanks').update(row).eq('id', t.id));
    }
    return run('insertTank', sb.from('tanks').insert({ ...row, current_stock: 0 }).select('id').single());
  },
  archiveTank(id) { return run('archiveTank', sb.from('tanks').update({ archived: true }).eq('id', id)); },

  async saveNozzle(n) {
    const row = {
      bunk_id: this.bunkId, name: n.name, product_id: n.product || null,
      tank_id: n.tank || null, sort_order: n.sort || 0
    };
    if (n.id && !String(n.id).startsWith('new')) {
      return run('updateNozzle', sb.from('nozzles').update(row).eq('id', n.id));
    }
    return run('insertNozzle', sb.from('nozzles').insert(row).select('id').single());
  },
  archiveNozzle(id) { return run('archiveNozzle', sb.from('nozzles').update({ archived: true }).eq('id', id)); },

  /* --------------------------------------------------------- customers -- */
  /* The ledger's running balance is walked BACKWARDS from the balance the
     database computed, not forwards from the opening balance.

     Forwards was wrong the moment the fetch was incomplete: the 2,000-row cap
     is shared across every customer, so a busy bunk showed a ledger that
     started from the opening balance but held only part of the history, and
     its last line disagreed with the outstanding figure above it. Backwards
     reconciles by construction — the newest row always lands exactly on the
     balance the view reports, however many older rows were fetched. */
  /* Balances only: one small query, run after every save. The ledger rows
     used to come with it, up to 4,000 of them on every single save, which
     is slow on forecourt mobile data. A customer's rows are now fetched when
     their ledger, a receipt or a statement is opened (loadLedger). */
  async loadCustomers() {
    const bal = await run('balances', sb.from('customer_balances').select('*')
      .eq('bunk_id', this.bunkId).eq('archived', false));
    return (bal || []).map(c => ({
      id: c.customer_id, name: c.name, phone: c.phone || '', vehicle: c.vehicle || '',
      limit: Number(c.credit_limit), opening: Number(c.opening_balance),
      balance: Number(c.balance),
      address: c.address || '', email: c.email || '', lastDay: c.last_txn_day || null
    })).sort((a, b) => b.balance - a.balance);
  },

  /* One customer's ledger, newest first, each row carrying the balance AFTER
     it. Worked backwards from the balance the database stands behind, so the
     top row always agrees with the outstanding figure. */
  async loadLedger(customerId, balance) {
    const CAP = 5000;
    const list = await run('ledger', sb.from('credit_txns').select('*')
      .eq('bunk_id', this.bunkId).eq('customer_id', customerId)
      .order('day', { ascending: false }).order('created_at', { ascending: false })
      .limit(CAP));
    return { rows: ledgerRows(list || [], balance), partial: (list || []).length >= CAP };
  },

  /* Every customer's ledger at once, for the CSV export only. */
  async loadAllLedgers(customers) {
    const PAGE = 1000, all = [];
    for (let page = 0; page < 50; page++) {
      const rows = await run('ledgers', sb.from('credit_txns').select('*').eq('bunk_id', this.bunkId)
        .order('day', { ascending: false }).order('created_at', { ascending: false })
        .range(page * PAGE, page * PAGE + PAGE - 1));
      if (!rows || !rows.length) break;
      all.push(...rows);
      if (rows.length < PAGE) break;
    }
    const by = {};
    all.forEach(t => (by[t.customer_id] = by[t.customer_id] || []).push(t));
    const out = {};
    (customers || []).forEach(c => { out[c.id] = ledgerRows(by[c.id] || [], c.balance); });
    return out;
  },

  addCustomer(c) {
    const row = {
      bunk_id: this.bunkId, name: c.name, phone: c.phone || null, vehicle: c.vehicle || null,
      credit_limit: c.limit || 0, opening_balance: c.opening || 0
    };
    if (T_ON()) { row.address = c.address || null; row.email = c.email || null; }
    return run('addCustomer', sb.from('credit_customers').insert(row).select('id').single());
  },
  /* Admin only (the database refuses anyone else). */
  updateCustomer(id, c) {
    const row = {
      name: c.name, phone: c.phone || null, vehicle: c.vehicle || null,
      credit_limit: c.limit || 0, opening_balance: c.opening || 0
    };
    if (T_ON()) { row.address = c.address || null; row.email = c.email || null; }
    return runOne('updateCustomer', sb.from('credit_customers').update(row)
      .eq('id', id).eq('bunk_id', this.bunkId).select('id'));
  },
  archiveCustomer(id) {
    return run('archiveCustomer', sb.from('credit_customers').update({ archived: true }).eq('id', id));
  },

  /* ---------------------------------------------------------- one day --- */
  async loadDay(date) {
    const B = this.bunkId;
    const [dayRow, shifts, expenses, receipts, dips, deposits, payments] = await Promise.all([
      run('day', sb.from('business_days').select('*').eq('bunk_id', B).eq('day', date).maybeSingle()),
      run('shifts', sb.from('shifts').select('*, readings(*)').eq('bunk_id', B).eq('day', date)),
      run('expenses', sb.from('expenses').select('*').eq('bunk_id', B).eq('day', date).order('created_at')),
      run('receipts', sb.from('fuel_receipts').select('*').eq('bunk_id', B).eq('day', date).order('received_at')),
      run('dips', sb.from('dip_readings').select('*').eq('bunk_id', B).eq('day', date).order('taken_at')),
      run('deposits', sb.from('cash_deposits').select('*').eq('bunk_id', B).eq('day', date).order('deposited_at')),
      run('payments', sb.from('credit_txns').select('*').eq('bunk_id', B).eq('day', date).eq('kind', 'payment'))
    ]);
    const day = this._assembleDay(date, dayRow, shifts, expenses, receipts, dips, deposits, payments);
    day.additions = await this.loadAdditions(date);
    /* oil purchase bills: what was paid in cash leaves the cash book */
    day.purBills = await this.loadOilPurchaseBills(date, date);
    /* oil counter bills: their cash is in the drawer, so in the cash book */
    try { day.oilBills = (await this.loadOilSales(date)) || []; } catch (e) { day.oilBills = []; }
    return day;
  },
  /* fixes_dec.sql: litres added to a tank without an invoice. An empty list on
     a database that does not have the table yet. */
  async loadAdditions(date) {
    const { data, error } = await sb.from('stock_additions').select('*')
      .eq('bunk_id', this.bunkId).eq('day', date).order('created_at');
    if (error) { if (missingTable(error)) return []; fail('additions', error); }
    return (data || []).map(a => ({
      id: a.id, tank: a.tank_id, product: a.product_id, qty: Number(a.qty),
      before: Math.max(0, Number(a.book_qty)), after: Number(a.book_qty) + Number(a.applied),
      note: a.note || '', time: new Date(a.created_at).toTimeString().slice(0, 5)
    }));
  },

  _assembleDay(date, dayRow, shifts, expenses, receipts, dips, deposits, payments) {
    const day = {
      date,
      rates: (dayRow && dayRow.rates) || {},
      openingCash: dayRow ? Number(dayRow.opening_cash) : 0,
      note: (dayRow && dayRow.note) || '',
      /* fixes_v2.sql: Close day */
      closed: !!(dayRow && dayRow.closed),
      closedAt: (dayRow && dayRow.closed_at) || null,
      closedBy: (dayRow && dayRow.closed_by_name) || '',
      cashCounted: dayRow && dayRow.cash_counted != null ? Number(dayRow.cash_counted) : null,
      shifts: {}, receipts: [], dips: [], expenses: [], payments: [], deposits: [],
      /* Credit slips whose shift was cleared; see attachCreditSlips. */
      unassignedCredit: []
    };
    (shifts || []).forEach(s => {
      const readings = {};
      (s.readings || []).forEach(r => {
        readings[r.nozzle_id] = {
          open: Number(r.opening_reading), close: Number(r.closing_reading),
          test: Number(r.test_litres),
          /* litres a totalizer wrap swallowed; 0 on an ordinary reading */
          rollover: Number(r.rollover_add || 0)
        };
      });
      day.shifts[s.name] = {
        id: s.id, operator: s.operator || '', closed: !!s.closed,
        closedAt: s.closed_at ? new Date(s.closed_at).toTimeString().slice(0, 5) : '',
        /* The raw timestamp travels with the shift so that re-saving a closed
           shift keeps the time it was actually closed, rather than stamping
           it again on every edit. */
        closedAtISO: s.closed_at || null,
        /* the rate card this shift was closed at, if it is closed */
        ratesAtClose: s.rates_at_close || null,
        /* used to detect a second person saving the same shift */
        updatedAt: s.updated_at || null,
        cash: Number(s.cash), card: Number(s.card), upi: Number(s.upi), bank: Number(s.bank),
        other: { amount: Number(s.other_amount), cost: Number(s.other_cost), note: s.other_note || '' },
        /* fixes_tracker.sql: the cash closure */
        openingFloat: Number(s.opening_float || 0),
        cashCounted: s.cash_counted == null ? null : Number(s.cash_counted),
        credit: [], readings
      };
    });
    (expenses || []).forEach(e => day.expenses.push({
      id: e.id, head: e.head, mode: e.mode, amount: Number(e.amount), note: e.note || '',
      /* the shift whose drawer paid it; '' = paid from outside the shifts */
      shift: e.shift_name || ''
    }));
    (receipts || []).forEach(r => day.receipts.push({
      id: r.id, tank: r.tank_id, product: r.product_id, qty: Number(r.qty), rate: Number(r.rate),
      invoice: r.invoice_no || '', truck: r.tanker_no || '',
      time: new Date(r.received_at).toTimeString().slice(0, 5)
    }));
    (dips || []).forEach(d => day.dips.push({
      id: d.id, tank: d.tank_id, product: d.product_id, book: Number(d.book_qty), dip: Number(d.dip_qty),
      time: new Date(d.taken_at).toTimeString().slice(0, 5)
    }));
    (deposits || []).forEach(d => day.deposits.push({
      id: d.id, amount: Number(d.amount), bank: d.bank || '', ref: d.ref || '',
      time: new Date(d.deposited_at).toTimeString().slice(0, 5)
    }));
    (payments || []).forEach(p => day.payments.push({
      id: p.id, cust: p.customer_id, amount: Number(p.amount), mode: p.mode || 'Cash', note: p.note || '',
      by: p.received_by || '', date
    }));
    return day;
  },

  /* Credit sales belong to a shift, so they are attached after shifts load. */
  async attachCreditSlips(date, day) {
    const rows = await run('creditSales', sb.from('credit_txns').select('*')
      .eq('bunk_id', this.bunkId).eq('day', date).eq('kind', 'sale'));
    const byShift = {};
    Object.entries(day.shifts).forEach(([name, s]) => { if (s.id) byShift[s.id] = s; });
    /* A slip whose shift was cleared keeps its money but loses its shift
       (credit_txns.shift_id is "on delete set null"). It used to be adopted
       by whichever shift happened to be first, which inflated that shift's
       credit and threw its short/excess out. It now sits in the day's own
       list, counted in the day's totals and shown as unassigned. */
    day.unassignedCredit = [];
    (rows || []).filter(t => !isOilTxn(t)).forEach(t => {
      const slip = {
        id: t.id, cust: t.customer_id, product: t.product_id, qty: t.qty ? Number(t.qty) : 0,
        amount: Number(t.amount), vehicle: t.vehicle || '', slip: t.slip_no || '', ...slipExtras(t)
      };
      const target = t.shift_id && byShift[t.shift_id];
      if (target) target.credit.push(slip);
      else day.unassignedCredit.push(slip);
    });
    return day;
  },

  /* Reports need many days at once; one round trip per table, not per day.

     PostgREST caps a response (1000 rows by default, and Supabase will not
     return more however the query is written). A year of a four-nozzle,
     two-shift bunk is well past that on the readings alone, so the P&L used
     to be computed from however much of the period fitted in the cap — a
     wrong figure, printed with no hint that anything was missing. Every table
     is now walked in pages until it is exhausted. */
  async loadRange(from, to) {
    const B = this.bunkId;
    const PAGE = 1000;
    const all = async (label, build) => {
      const out = [];
      for (let page = 0; ; page++) {
        const rows = await run(label, build().range(page * PAGE, page * PAGE + PAGE - 1));
        if (!rows || !rows.length) break;
        out.push(...rows);
        if (rows.length < PAGE) break;
        /* A bunk this size is not a real one; stop rather than loop forever. */
        if (page > 200) break;
      }
      return out;
    };
    const [dayRows, shifts, expenses, receipts, dips, deposits, txns] = await Promise.all([
      all('r-days', () => sb.from('business_days').select('*').eq('bunk_id', B).gte('day', from).lte('day', to).order('day')),
      all('r-shifts', () => sb.from('shifts').select('*, readings(*)').eq('bunk_id', B).gte('day', from).lte('day', to).order('day')),
      all('r-exp', () => sb.from('expenses').select('*').eq('bunk_id', B).gte('day', from).lte('day', to).order('day')),
      all('r-rec', () => sb.from('fuel_receipts').select('*').eq('bunk_id', B).gte('day', from).lte('day', to).order('day')),
      all('r-dip', () => sb.from('dip_readings').select('*').eq('bunk_id', B).gte('day', from).lte('day', to).order('day')),
      all('r-dep', () => sb.from('cash_deposits').select('*').eq('bunk_id', B).gte('day', from).lte('day', to).order('day')),
      all('r-txn', () => sb.from('credit_txns').select('*').eq('bunk_id', B).gte('day', from).lte('day', to).order('day'))
    ]);
    const group = (rows, key = 'day') => {
      const m = {}; (rows || []).forEach(r => (m[r[key]] = m[r[key]] || []).push(r)); return m;
    };
    const gS = group(shifts), gE = group(expenses), gR = group(receipts),
          gD = group(dips), gDep = group(deposits), gT = group(txns);
    const dayRowBy = {}; (dayRows || []).forEach(r => dayRowBy[r.day] = r);
    const gB = {}; (await this.loadOilPurchaseBills(from, to)).forEach(b => (gB[b.day] = gB[b.day] || []).push(b));
    const gO = {}; (await this.loadOilSalesRange(from, to).catch(() => [])).forEach(b => (gO[b.day] = gO[b.day] || []).push(b));
    const out = {};
    const dates = new Set([...Object.keys(gS), ...Object.keys(gE), ...Object.keys(gR),
      ...Object.keys(gD), ...Object.keys(gDep), ...Object.keys(gT), ...Object.keys(dayRowBy), ...Object.keys(gB), ...Object.keys(gO)]);
    dates.forEach(date => {
      const payments = (gT[date] || []).filter(t => t.kind === 'payment');
      const day = this._assembleDay(date, dayRowBy[date], gS[date], gE[date],
        gR[date], gD[date], gDep[date], payments);
      day.purBills = gB[date] || [];
      day.oilBills = gO[date] || [];
      const byShift = {}; Object.values(day.shifts).forEach(s => { if (s.id) byShift[s.id] = s; });
      (gT[date] || []).filter(t => t.kind === 'sale' && !isOilTxn(t)).forEach(t => {
        const slip = {
          id: t.id, cust: t.customer_id, product: t.product_id, qty: t.qty ? Number(t.qty) : 0,
          amount: Number(t.amount), vehicle: t.vehicle || '', slip: t.slip_no || '', ...slipExtras(t)
        };
        const target = t.shift_id && byShift[t.shift_id];
        if (target) target.credit.push(slip);
        else day.unassignedCredit.push(slip);   /* never adopted by shift one */
      });
      out[date] = day;
    });
    return out;
  },

  /* ------------------------------------------------------------ writes -- */
  async ensureDay(date, rates) {
    return run('ensureDay', sb.from('business_days').upsert({
      bunk_id: this.bunkId, day: date, rates: rates || {}
    }, { onConflict: 'bunk_id,day', ignoreDuplicates: true }));
  },

  saveRates(date, rates) {
    return run('saveRates', sb.from('business_days').upsert({
      bunk_id: this.bunkId, day: date, rates
    }, { onConflict: 'bunk_id,day' }));
  },

  saveDayCash(date, openingCash, cashCounted) {
    return run('saveDayCash', sb.from('business_days').upsert({
      bunk_id: this.bunkId, day: date, opening_cash: openingCash, cash_counted: cashCounted
    }, { onConflict: 'bunk_id,day' }));
  },

  /* One shift and all of its nozzle readings, saved together.

     Every write here is attempted with the migration's columns and, if the
     database turns out not to have them, attempted again without. The shift
     is saved either way: an operator at a forecourt must never lose a set of
     readings because an administrator has not run a SQL file. */
  async saveShift(date, name, sh, nozzles, rates) {
    const baseRow = {
      bunk_id: this.bunkId, day: date, name,
      operator: sh.operator || null, closed: !!sh.closed,
      closed_at: sh.closed ? (sh.closedAtISO || new Date().toISOString()) : null,
      cash: sh.cash || 0, card: sh.card || 0, upi: sh.upi || 0, bank: sh.bank || 0,
      other_amount: sh.other?.amount || 0, other_cost: sh.other?.cost || 0,
      other_note: sh.other?.note || null
    };
    /* Frozen when the shift closes, so revising a rate afterwards cannot
       restate a shift that has already been signed and handed over. */
    const shiftRow = () => MIGRATION === false ? { ...baseRow }
      : { ...baseRow, rates_at_close: sh.closed ? (sh.ratesAtClose || rates || null) : null };

    /* Runs `attempt`, and if the only thing wrong was a column this database
       does not have, remembers that and runs it once more without. */
    const withFallback = async (label, attempt) => {
      const first = await attempt();
      if (!first.error) return first;
      if (!missingColumn(first.error)) fail(label, first.error);
      MIGRATION = false;
      const second = await attempt();
      if (second.error) fail(label, second.error);
      return second;
    };

    /* An upsert alone is last-write-wins: two phones on one shift and a set
       of readings disappears with nothing to say so. When we know the row we
       loaded, update THAT revision; 0 rows back means somebody saved in the
       meantime. */
    /* fixes_nov.sql: the shift and its readings in one transaction, so a
       dropped connection cannot leave a closed shift with cash and no
       readings (D-1). Falls back to the two-step save below only on a
       database that has not had that migration. */
    if (SAVE_RPC !== false) {
      const reads = (nozzles || []).map(n => {
        const r = sh.readings[n.id] || {};
        return { nozzle_id: n.id, tank_id: n.tank || null, opening_reading: r.open || 0,
          closing_reading: r.close || 0, test_litres: r.test || 0, rollover_add: r.rollover || 0 };
      });
      const { data, error } = await sb.rpc('save_shift', {
        p_bunk: this.bunkId, p_day: date, p_name: name,
        p_shift: { operator: sh.operator || '', closed: !!sh.closed,
          closed_at: sh.closed ? (sh.closedAtISO || null) : null,
          cash: sh.cash || 0, card: sh.card || 0, upi: sh.upi || 0, bank: sh.bank || 0,
          other_amount: sh.other?.amount || 0, other_cost: sh.other?.cost || 0,
          other_note: sh.other?.note || '',
          rates_at_close: sh.closed ? (sh.ratesAtClose || rates || null) : null,
          /* an older save_shift() ignores these two keys */
          opening_float: sh.openingFloat || 0,
          cash_counted: sh.cashCounted == null || sh.cashCounted === '' ? null : Number(sh.cashCounted) },
        p_readings: reads,
        p_expected: (sh.id && sh.updatedAt) ? sh.updatedAt : null
      });
      if (!error) { SAVE_RPC = true; return data.id; }
      if (!missingFunction(error)) {
        if (/somebody else saved/i.test(error.message || '')) {
          const e = new Error(error.message); e.code = 'stale'; throw e;
        }
        fail('saveShift', error);
      }
      SAVE_RPC = false;
    }

    let shiftId;
    if (sh.id && sh.updatedAt) {
      const { data: hit } = await withFallback('updateShift', () => sb.from('shifts')
        .update(shiftRow()).eq('id', sh.id).eq('updated_at', sh.updatedAt).select('id'));
      if (!hit || !hit.length) {
        const e = new Error('Somebody else saved this shift while you were working on it. '
          + 'Reopen the shift to see their entries before saving yours.');
        e.code = 'stale'; throw e;
      }
      shiftId = hit[0].id;
    } else {
      const { data: saved } = await withFallback('upsertShift', () => sb.from('shifts')
        .upsert(shiftRow(), { onConflict: 'bunk_id,day,name' }).select('id').single());
      shiftId = saved.id;
    }

    const readingRows = () => (nozzles || []).map(n => {
      const r = sh.readings[n.id] || { open: 0, close: 0, test: 0, rollover: 0 };
      const base = {
        bunk_id: this.bunkId, shift_id: shiftId, nozzle_id: n.id, tank_id: n.tank || null,
        opening_reading: r.open || 0, closing_reading: r.close || 0, test_litres: r.test || 0
      };
      return MIGRATION === false ? base : { ...base, rollover_add: r.rollover || 0 };
    });
    if ((nozzles || []).length) {
      await withFallback('upsertReadings', () => sb.from('readings')
        .upsert(readingRows(), { onConflict: 'shift_id,nozzle_id' }));
    }
    return shiftId;
  },

  async deleteShift(date, name) {
    const s = await run('findShift', sb.from('shifts').select('id')
      .eq('bunk_id', this.bunkId).eq('day', date).eq('name', name).maybeSingle());
    if (!s) return;
    /* readings cascade, which unwinds their effect on tank stock */
    return runOne('deleteShift', sb.from('shifts').delete().eq('id', s.id).select('id'));
  },

  addCreditSlip(date, shiftId, slip) {
    const row = {
      bunk_id: this.bunkId, customer_id: slip.cust, day: date, kind: 'sale',
      amount: slip.amount, shift_id: shiftId || null, product_id: slip.product || null,
      qty: slip.qty || null, vehicle: slip.vehicle || null, slip_no: slip.slip || null,
      note: slip.note || null
    };
    if (T_ON()) {
      row.indent_no = slip.indent || null;
      row.rate = slip.rate == null || slip.rate === '' ? null : Number(slip.rate);
    }
    return run('addCreditSlip', sb.from('credit_txns').insert(row).select('id').single());
  },
  /* Pending / Billed / Paid. A label only: the outstanding moves with
     payments, never with this. Admin only. */
  setSlipStatus(id, status) {
    return runOne('setSlipStatus', sb.from('credit_txns').update({ status })
      .eq('id', id).eq('bunk_id', this.bunkId).select('id'));
  },
  addPayment(date, p) {
    const row = {
      bunk_id: this.bunkId, customer_id: p.cust, day: date, kind: 'payment',
      amount: p.amount, mode: p.mode || 'Cash', note: p.note || null
    };
    if (T_ON()) row.received_by = p.by || null;
    else if (p.by) row.note = [p.note, 'received by ' + p.by].filter(Boolean).join(' · ');
    return run('addPayment', sb.from('credit_txns').insert(row).select('id').single());
  },
  /* Credit sales (not payments) between two dates, for the report. Oil
     counter credit bills are included and flagged. */
  async loadCreditSales(from, to) {
    const PAGE = 1000, out = [];
    for (let page = 0; page < 100; page++) {
      const rows = await run('creditSalesRange', sb.from('credit_txns').select('*')
        .eq('bunk_id', this.bunkId).eq('kind', 'sale').gte('day', from).lte('day', to)
        .order('day').order('created_at').range(page * PAGE, page * PAGE + PAGE - 1));
      if (!rows || !rows.length) break;
      out.push(...rows);
      if (rows.length < PAGE) break;
    }
    return out.map(t => ({
      id: t.id, date: t.day, cust: t.customer_id, product: t.product_id, qty: t.qty ? Number(t.qty) : 0,
      amount: Number(t.amount), vehicle: t.vehicle || '', slip: t.slip_no || '', shift: t.shift_id || null,
      oil: isOilTxn(t), ...slipExtras(t)
    }));
  },
  deleteTxn(id) { return runOne('deleteTxn', sb.from('credit_txns').delete().eq('id', id).select('id')); },

  addExpense(date, e) {
    const row = {
      bunk_id: this.bunkId, day: date, head: e.head, mode: e.mode || 'Cash',
      amount: e.amount, note: e.note || null
    };
    /* Only cash leaves a drawer: a shift is recorded for a cash expense only. */
    if (T_ON()) row.shift_name = (e.shift && (e.mode || 'Cash') === 'Cash') ? e.shift : null;
    return run('addExpense', sb.from('expenses').insert(row).select('id').single());
  },
  /* A new expense type. A manager may add one (add_expense_head); on a
     database without that function only an admin can, through the bunk row. */
  async addExpenseHead(head, current) {
    const { data, error } = await sb.rpc('add_expense_head', { p_bunk: this.bunkId, p_head: head });
    if (!error) return data;
    if (!missingFunction(error)) fail('addExpenseHead', error);
    if (!this.canConfigure()) throw new Error('Adding an expense type needs the latest update. Ask your BunkSoft administrator to run supabase/fixes_tracker.sql.');
    const list = [...(current || []), head];
    await runOne('addExpenseHead', sb.from('bunks').update({ expense_heads: list }).eq('id', this.bunkId).select('id'));
    return list;
  },
  /* Close day (fixes_v2.sql): any member, the Manager on today and
     yesterday. Reopen: an Admin only. */
  async closeDay(date) {
    const { data, error } = await sb.rpc('close_day', { p_bunk: this.bunkId, p_day: date });
    if (error) {
      if (missingFunction(error)) throw new Error('Close day needs the latest update. Ask your BunkSoft administrator to run supabase/fixes_v2.sql.');
      fail('closeDay', error);
    }
    return data;
  },
  async reopenDay(date) {
    const { error } = await sb.rpc('reopen_day', { p_bunk: this.bunkId, p_day: date });
    if (error) fail('reopenDay', error);
  },
  /* Oil purchase bills (fixes_v2.sql). */
  async recordOilPurchase(date, buy) {
    const { data, error } = await sb.rpc('record_oil_purchase', { p_bunk: this.bunkId, p_day: date, p_buy: buy });
    if (error) {
      if (missingFunction(error)) throw new Error('Purchase bills need the latest update. Ask your BunkSoft administrator to run supabase/fixes_v2.sql.');
      fail('recordOilPurchase', error);
    }
    return data;
  },
  async voidOilPurchase(id) {
    const { error } = await sb.rpc('void_oil_purchase', { p_bunk: this.bunkId, p_id: id });
    if (error) fail('voidOilPurchase', error);
  },
  async loadOilPurchaseBills(from, to) {
    if (V2 !== true) return [];
    const { data, error } = await sb.from('oil_purchases').select('*')
      .eq('bunk_id', this.bunkId).gte('day', from).lte('day', to).order('day').order('bill_no');
    if (error) { if (missingTable(error)) return []; fail('oilPurchaseBills', error); }
    return (data || []).map(b => ({
      id: b.id, day: b.day, bill: b.bill_no, supplier: b.supplier || '', ref: b.supplier_bill || '',
      items: b.items || [], total: Number(b.total), gst: Number(b.gst), mode: b.mode, paid: Number(b.paid),
      balance: Number(b.total) - Number(b.paid), note: b.note || '', voided: !!b.voided,
      time: new Date(b.created_at).toTimeString().slice(0, 5)
    }));
  },
  /* The comment on a day, shown in the daily sales table. */
  saveDayNote(date, note) {
    if (!T_ON()) throw new Error('Comments need the latest update. Ask your BunkSoft administrator to run supabase/fixes_tracker.sql.');
    return run('saveDayNote', sb.from('business_days').upsert({
      bunk_id: this.bunkId, day: date, note: note || null
    }, { onConflict: 'bunk_id,day' }));
  },
  deleteExpense(id) { return runOne('deleteExpense', sb.from('expenses').delete().eq('id', id).select('id')); },

  addReceipt(date, r) {
    return run('addReceipt', sb.from('fuel_receipts').insert({
      bunk_id: this.bunkId, day: date, tank_id: r.tank, product_id: r.product || null,
      qty: r.qty, rate: r.rate || 0, invoice_no: r.invoice || null, tanker_no: r.truck || null
    }).select('id').single());
  },
  deleteReceipt(id) { return runOne('deleteReceipt', sb.from('fuel_receipts').delete().eq('id', id).select('id')); },

  /* The book figure is read on the server, inside the same statement that
     writes the dip and under a row lock. It used to be sent from the browser:
     if another device had sold fuel since this page loaded, the gain or loss
     logged was wrong — and because a dip SETS stock, that error was then baked
     into the tank. Returns {id, book, dip, variation}. */
  async addDip(date, d) {
    if (MIGRATION !== false) {
      const { data, error } = await sb.rpc('record_dip', {
        p_bunk: this.bunkId, p_day: date, p_tank: d.tank, p_dip: d.dip
      });
      if (!error) return data;
      if (!missingFunction(error)) fail('addDip', error);
      MIGRATION = false;
    }
    /* No record_dip() on this database. Read the tank first and write the dip
       the old way — a hair less safe against a concurrent sale, but the dip
       still gets recorded and the variation is still computed from a figure
       read now rather than whenever the page last loaded. */
    const tank = await run('dipTank', sb.from('tanks')
      .select('current_stock, product_id').eq('id', d.tank).eq('bunk_id', this.bunkId).single());
    const book = Number(tank.current_stock);
    const made = await run('addDip', sb.from('dip_readings').insert({
      bunk_id: this.bunkId, day: date, tank_id: d.tank, product_id: tank.product_id,
      book_qty: book, dip_qty: d.dip
    }).select('id').single());
    return { id: made.id, book, dip: Number(d.dip), variation: Number(d.dip) - book };
  },
  deleteDip(id) { return runOne('deleteDip', sb.from('dip_readings').delete().eq('id', id).select('id')); },

  /* fixes_dec.sql: put litres into a tank. Book stock goes up by exactly that
     much from the figure shown (never below zero); nothing else changes. */
  async addStock(date, a) {
    const { data, error } = await sb.rpc('add_tank_stock', {
      p_bunk: this.bunkId, p_day: date, p_tank: a.tank, p_qty: a.qty, p_note: a.note || null });
    if (error) { decNotRun(error); fail('addStock', error); }
    return { id: data.id, before: Number(data.before), added: Number(data.added), after: Number(data.after) };
  },
  deleteAddition(id) {
    return runOne('deleteAddition', sb.from('stock_additions').delete().eq('id', id).select('id'));
  },

  /* ------------------------------------------------ lubricant oils ------ */
  /* null when the December update is not on this database */
  async loadOils() {
    const { data, error } = await sb.from('oil_products').select('*')
      .eq('bunk_id', this.bunkId).eq('archived', false).order('sort_order').order('name');
    if (error) { if (missingTable(error)) return null; fail('oils', error); }
    return (data || []).map(o => ({
      id: o.id, name: o.name, sku: o.sku || 'OIL', price: Number(o.price), gst: Number(o.gst),
      stock: Number(o.stock), min: Number(o.min_level), sort: o.sort_order,
      buy: Number(o.buy_rate || 0)
    }));
  },
  async saveOil(o) {
    const row = { name: o.name, sku: o.sku || 'OIL', price: o.price || 0, gst: o.gst ?? 18,
                  min_level: o.min || 0, sort_order: o.sort || 0 };
    if (o.id) {
      const { error } = await sb.from('oil_products').update(row).eq('id', o.id);
      if (error) { decNotRun(error); fail('saveOil', error); }
      return { id: o.id };
    }
    const { data, error } = await sb.from('oil_products').insert({ ...row, bunk_id: this.bunkId }).select('id').single();
    if (error) {
      decNotRun(error);
      if (/duplicate key/i.test(error.message || '')) throw new Error(o.name + ' is already on the list.');
      fail('addOil', error);
    }
    return data;
  },
  async archiveOil(id) {
    const { error } = await sb.from('oil_products').update({ archived: true }).eq('id', id);
    if (error) { decNotRun(error); fail('archiveOil', error); }
  },
  /* opts: {rate, ref, opening}. A purchase needs its rate and goes on that
     day's purchase invoice; opening stock needs none and stays off it. */
  async addOilStock(id, qty, date, opts = {}) {
    const { data, error } = await sb.rpc('add_oil_stock', { p_bunk: this.bunkId, p_oil: id, p_qty: qty,
      p_day: date || null, p_note: opts.ref || null, p_rate: opts.rate ?? null, p_opening: !!opts.opening });
    if (error) {
      /* the first December file had a five-argument add_oil_stock(): the
         oil tables are there, only the function is old. Say that, not "run
         the December update", which reads as if it was never run. */
      if (/p_rate|p_opening|add_oil_stock/i.test(error.message || '') && /schema cache|does not exist/i.test(error.message || ''))
        throw new Error('Adding oil stock needs the latest supabase/fixes_dec.sql. Ask your BunkSoft administrator to run it again in Supabase.');
      decNotRun(error);
      fail('addOilStock', error);
    }
    return Number(data);
  },
  async removeOilStock(moveId) {
    const { error } = await sb.rpc('remove_oil_stock', { p_bunk: this.bunkId, p_move: moveId });
    if (error) {
      decNotRun(error); fail('removeOilStock', error);
    }
  },
  /* Oil bought between two dates: one invoice per day. null when this
     database does not have purchase rates yet. */
  async loadOilPurchases(from, to) {
    const { data, error } = await sb.from('oil_moves').select('*').eq('bunk_id', this.bunkId)
      .eq('kind', 'stock').gte('day', from).lte('day', to).order('day', { ascending: false }).order('created_at');
    if (error) { if (missingTable(error) || /rate|ref/i.test(error.message || '')) return null; fail('oilPurchases', error); }
    return (data || []).map(m => ({
      id: m.id, oil: m.oil_id, day: m.day, qty: Number(m.qty), rate: m.rate == null ? null : Number(m.rate),
      ref: m.ref || m.note || '', time: new Date(m.created_at).toTimeString().slice(0, 5)
    }));
  },
  /* One bill: {customer_name, phone, mode, customer_id, discount, items:[{oil_id, qty}]}.
     Prices and stock are checked by the database. */
  async recordOilSale(date, sale) {
    const { data, error } = await sb.rpc('record_oil_sale', { p_bunk: this.bunkId, p_day: date, p_sale: sale });
    if (error) { decNotRun(error); fail('oilSale', error); }
    return data;
  },
  async loadOilSales(date) {
    const { data, error } = await sb.from('oil_sales').select('*')
      .eq('bunk_id', this.bunkId).eq('day', date).order('bill_no', { ascending: false });
    if (error) { if (missingTable(error)) return []; fail('oilSales', error); }
    return (data || []).map(s => ({
      ...oilSaleRow(s)
    }));
  },
  /* Every bill between two dates, for the reports. */
  async loadOilSalesRange(from, to) {
    const PAGE = 1000, out = [];
    for (let page = 0; page < 100; page++) {
      const { data, error } = await sb.from('oil_sales').select('*')
        .eq('bunk_id', this.bunkId).gte('day', from).lte('day', to)
        .order('day').order('bill_no').range(page * PAGE, page * PAGE + PAGE - 1);
      if (error) { if (missingTable(error)) return []; fail('oilSalesRange', error); }
      if (!data || !data.length) break;
      out.push(...data);
      if (data.length < PAGE) break;
    }
    return out.map(oilSaleRow);
  },
  async voidOilSale(id) {
    const { error } = await sb.rpc('void_oil_sale', { p_bunk: this.bunkId, p_sale: id });
    if (error) { decNotRun(error); fail('voidOilSale', error); }
  },

  addDeposit(date, d) {
    return run('addDeposit', sb.from('cash_deposits').insert({
      bunk_id: this.bunkId, day: date, amount: d.amount, bank: d.bank || null, ref: d.ref || null
    }).select('id').single());
  },
  deleteDeposit(id) { return runOne('deleteDeposit', sb.from('cash_deposits').delete().eq('id', id).select('id')); }
};
