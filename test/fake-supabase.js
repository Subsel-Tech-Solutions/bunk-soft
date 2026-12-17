/* ============================================================================
   A stand-in for @supabase/supabase-js, used only by the test harness.
   It implements the slice of the API that db.js actually calls, over
   in-memory tables, so the whole UI can be driven without a network.
   The SQL itself is verified separately against a real Postgres
   (supabase/test_rls.sql).
   ========================================================================== */
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
  const r = Math.random() * 16 | 0;
  return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
});

export function makeDb() {
  return {
    bunks: [], memberships: [], profiles: [],
    products: [], tanks: [], nozzles: [],
    business_days: [], shifts: [], readings: [],
    credit_customers: [], credit_txns: [],
    fuel_receipts: [], dip_readings: [], expenses: [], cash_deposits: []
  };
}

export function createFakeClient(T, state) {
  const me = () => state.user;

  /* ---- triggers, mirroring the ones in schema.sql ---- */
  /* Matches reading_sold() and trg_reading_stock() in supabase/fixes.sql:
     a totalizer wrap is carried as litres, not floored away. */
  const sold = r => Math.max(0, (+r.closing_reading || 0) + (+r.rollover_add || 0)
                              - (+r.opening_reading || 0) - (+r.test_litres || 0));
  /* trg_reading_sane(): a reading that cannot be true is refused. */
  const saneReading = r => {
    const moved = (+r.closing_reading || 0) + (+r.rollover_add || 0) - (+r.opening_reading || 0);
    if (moved < 0) throw new Error('Closing reading is below the opening reading. Correct it, or record a meter rollover.');
    if ((+r.test_litres || 0) < 0) throw new Error('Test litres cannot be negative.');
    if ((+r.test_litres || 0) > moved) throw new Error('Test litres (' + r.test_litres +
      ') exceed the ' + moved + ' litres that passed this meter.');
  };
  const bumpTank = (id, delta) => {
    const t = T.tanks.find(x => x.id === id);
    if (t) t.current_stock = Math.round((+t.current_stock + delta) * 100) / 100;
  };

  /* Set sessionStorage.__nomigration to make this fake behave like a database
     where supabase/fixes.sql was never run: the two columns and the two
     functions it adds are absent, and PostgREST answers the way it really
     does. The app is expected to keep working without them. */
  const noMigration = () => { try { return !!sessionStorage.getItem('__nomigration'); } catch { return false; } };
  const schemaCacheError = what => {
    const e = new Error(`Could not find the '${what}' column of 'shifts' in the schema cache`);
    e.code = 'PGRST204'; return e;
  };
  const MIGRATION_COLUMNS = { readings: 'rollover_add', shifts: 'rates_at_close' };
  function refuseMigrationColumns(table, row) {
    if (!noMigration()) return;
    const col = MIGRATION_COLUMNS[table];
    if (col && row && Object.prototype.hasOwnProperty.call(row, col)) throw schemaCacheError(col);
  }

  /* trg_row_sane() in fixes_nov.sql */
  const chk = (bad, msg) => { if (bad) { const e = new Error(msg); e.code = '23514'; throw e; } };
  const future = (r, extra = 0) => { if (noMigration()) return;
    chk(r.day && r.day > shiftIso(todayIso(), extra), 'Entries cannot be dated in the future.'); };
  const BEFORE_WRITE = {
    readings: saneReading,
    shifts: r => { future(r); if (noMigration()) return;
      chk(['cash','card','upi','bank','other_amount','other_cost'].some(k => +(r[k] || 0) < 0),
        'Cash, card, UPI, bank and other figures cannot be negative.'); },
    expenses: r => { future(r); if (!noMigration()) chk(!(+r.amount > 0), 'The amount must be more than zero.'); },
    cash_deposits: r => { future(r); if (!noMigration()) chk(!(+r.amount > 0), 'The amount must be more than zero.'); },
    credit_txns: r => { future(r); if (!noMigration()) chk(!(+r.amount > 0), 'The amount must be more than zero.'); },
    business_days: r => future(r, 1),
    fuel_receipts: r => { future(r); if (noMigration()) return;
      chk(!(+r.qty > 0), 'The quantity received must be more than zero.');
      chk(!(+r.rate > 0), 'The purchase rate must be more than zero.');
      const inv = String(r.invoice_no || '').trim().toLowerCase();
      if (inv) chk(T.fuel_receipts.some(x => x.bunk_id === r.bunk_id && x.id !== r.id &&
        String(x.invoice_no || '').trim().toLowerCase() === inv), 'Invoice ' + r.invoice_no + ' is already recorded.');
      if (!r.id) { const t = T.tanks.find(x => x.id === r.tank_id);
        if (t) chk(+r.qty > +t.capacity - Math.max(0, +t.current_stock) + 0.5, 'This tank cannot hold that much.'); }
    }
  };
  const AFTER_INSERT = {
    readings: r => bumpTank(r.tank_id, -sold(r)),
    fuel_receipts: r => {
      bumpTank(r.tank_id, +r.qty);
      if (r.rate > 0 && r.product_id) {
        const p = T.products.find(x => x.id === r.product_id);
        if (p) p.buy_rate = r.rate;
      }
    },
    dip_readings: r => { const t = T.tanks.find(x => x.id === r.tank_id); if (t) t.current_stock = +r.dip_qty; }
  };
  const AFTER_DELETE = {
    /* trg_dip_undo() in supabase/fixes.sql: removing a dip gives back what it
       took, unless a later dip on the same tank already decides the figure. */
    dip_readings: r => {
      const later = T.dip_readings.some(d => d.tank_id === r.tank_id && d.id !== r.id &&
        String((d.taken_at || '') + d.id) > String((r.taken_at || '') + r.id));
      if (later) return;
      bumpTank(r.tank_id, (+r.book_qty || 0) - (+r.dip_qty || 0));
    },
    readings: r => bumpTank(r.tank_id, +sold(r)),
    fuel_receipts: r => bumpTank(r.tank_id, -r.qty),
    /* trg_addition_undo() in fixes_dec.sql */
    stock_additions: r => {
      if (T.dip_readings.some(d => d.tank_id === r.tank_id && String(d.taken_at) > String(r.created_at))) return;
      bumpTank(r.tank_id, -(+r.applied));
    },
    shifts: s => T.readings.filter(r => r.shift_id === s.id).forEach(r => {
      bumpTank(r.tank_id, +sold(r));
      T.readings.splice(T.readings.indexOf(r), 1);
    })
  };

  function rowsOf(table) {
    if (table === 'customer_balances') {
      return T.credit_customers.map(c => {
        const ts = T.credit_txns.filter(t => t.customer_id === c.id);
        const bal = +c.opening_balance + ts.reduce((a, t) =>
          a + (t.kind === 'payment' ? -(+t.amount) : +t.amount), 0);
        return {
          customer_id: c.id, bunk_id: c.bunk_id, name: c.name, phone: c.phone, vehicle: c.vehicle,
          credit_limit: c.credit_limit, opening_balance: c.opening_balance, archived: c.archived,
          ...(noTracker() ? {} : { address: c.address ?? null, email: c.email ?? null }),
          balance: Math.round(bal * 100) / 100,
          last_txn_day: ts.length ? ts.map(t => t.day).sort().pop() : null
        };
      });
    }
    return T[table] || [];
  }

  /* row-level security, simplified to the rule that matters: membership */
  /* Mirrors is_bunk_member in admin.sql: membership AND an enabled bunk.
     A disabled bunk hides every row from everyone on it. */
  const bunkLive = id => { const b = T.bunks.find(x => x.id === id); return !!b && !b.disabled_at; };
  const myBunkIdsAny = () => T.memberships.filter(m => m.user_id === me()).map(m => m.bunk_id);
  const myBunkIds = () => myBunkIdsAny().filter(bunkLive);
  /* Mirrors profiles_read in admin.sql: yourself, and anyone on a bunk you
     belong to. Before that policy existed this was `r.id === me()`, which is
     why the team list could never show a colleague's name. */
  const sharesBunk = id => T.memberships.some(m =>
    m.user_id === id && myBunkIds().includes(m.bunk_id));
  const visible = (table, r) => {
    if (table === 'profiles') return r.id === me() || sharesBunk(r.id);
    /* bunks and memberships stay readable when disabled — see is_bunk_member_any */
    if (table === 'bunks') return myBunkIdsAny().includes(r.id);
    if (table === 'memberships') return myBunkIdsAny().includes(r.bunk_id);
    /* fixes_nov.sql: the audit trail is for owners and managers only */
    if (table === 'bunk_audit') { const ro = myRoleOn(r.bunk_id); return ro === 'owner' || ro === 'manager'; }
    return !r.bunk_id || myBunkIds().includes(r.bunk_id);
  };
  /* trg_audit() in fixes_nov.sql, for the tables the app shows changes to */
  const AUDITED = ['stock_additions','oil_products','oil_sales','shifts','credit_customers','credit_txns','fuel_receipts','dip_readings','expenses','cash_deposits'];
  function audit(table, op, oldRow, newRow) {
    if (noMigration() || !AUDITED.includes(table)) return;
    const b = (newRow || oldRow).bunk_id, u = state.users.find(x => x.id === me()) || {};
    T.bunk_audit.push({ id: T.bunk_audit.length + 1, bunk_id: b, at: new Date().toISOString(), actor: me(),
      actor_name: u.name || u.email || null, actor_role: myRoleOn(b) || null, table_name: table, op,
      row_id: (newRow || oldRow).id || null, old_row: oldRow ? { ...oldRow } : null, new_row: newRow ? { ...newRow } : null });
  }
  const myRoleOn = b => (T.memberships.find(x => x.bunk_id === b && x.user_id === me()) || {}).role;
  /* fixes_dec.sql: set sessionStorage.__nodec, or globalThis.__noDec, for a
     database where it was never run — its tables and functions are absent. */
  const noDec = () => { try { return !!globalThis.__noDec || !!sessionStorage.getItem('__nodec'); } catch { return !!globalThis.__noDec; } };
  const DEC_TABLES = ['stock_additions','oil_products','oil_moves','oil_sales'];
  const decMissing = what => { const e = new Error(`Could not find the table 'public.${what}' in the schema cache`); e.code = 'PGRST205'; throw e; };
  const decFnMissing = what => { const e = new Error(`Could not find the function public.${what} in the schema cache`); e.code = 'PGRST202'; throw e; };
  const isMgr = b => ['owner','manager'].includes(myRoleOn(b));
  /* fixes_v2.sql: set sessionStorage.__nov2 for a database without it. With
     it, the Manager (operator) edits Settings, and a closed day is locked
     to the Manager. */
  const noV2 = () => { try { return !!globalThis.__noV2 || !!sessionStorage.getItem('__nov2'); } catch { return !!globalThis.__noV2; } };
  const canSet = b => isMgr(b) || (!noV2() && myRoleOn(b) === 'operator');
  const dayClosed = (b, d) => !noV2() && !!(T.business_days.find(x => x.bunk_id === b && x.day === d) || {}).closed;
  const dmyD = d => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, ' ');
  /* trg_day_lock */
  const lockCheck = (b, d) => {
    if (myRoleOn(b) === 'operator' && d && dayClosed(b, d)) {
      const e = new Error('The day ' + dmyD(d) + ' is closed. Contact admin to make changes.'); e.code = '42501'; throw e; }
  };
  const DATED_TABLES = ['business_days','shifts','credit_txns','fuel_receipts','dip_readings','expenses','cash_deposits',
    'stock_additions','oil_sales','oil_moves','oil_purchases'];
  /* fixes_tracker.sql: set sessionStorage.__notracker for a database where it
     was never run — its columns and add_expense_head() are absent. */
  const noTracker = () => { try { return !!globalThis.__noTracker || !!sessionStorage.getItem('__notracker'); } catch { return !!globalThis.__noTracker; } };
  const TRACKER_COLS = { credit_txns: ['status','indent_no','rate','received_by'], expenses: ['shift_name'],
    credit_customers: ['address','email'], business_days: ['note'], shifts: ['opening_float','cash_counted'] };
  function refuseTrackerColumns(table, row) {
    if (!noTracker() || !row) return;
    const hit = (TRACKER_COLS[table] || []).find(c => Object.prototype.hasOwnProperty.call(row, c));
    if (hit) { const e = new Error(`Could not find the '${hit}' column of '${table}' in the schema cache`); e.code = 'PGRST204'; throw e; }
  }
  const canWrite = (table, r, op = 'insert') => {
    if (!myBunkIds().includes(r.bunk_id)) return false;
    /* fixes_dec.sql: oils are edited by an owner or manager; stock additions
       and bills are written only by their functions; an addition is deleted
       by an owner or manager. */
    if (table === 'oil_products') {
      return op !== 'delete' && canSet(r.bunk_id);
    }
    if (table === 'stock_additions') return op === 'delete' && isMgr(r.bunk_id);
    if (table === 'oil_sales' || table === 'oil_moves') return false;
    if (['products', 'tanks', 'nozzles', 'bunks'].includes(table)) return canSet(r.bunk_id);
    /* Mirrors can_manage_membership in admin.sql: an owner may do anything to
       the team; a manager may do anything that does not involve an owner. */
    if (table === 'memberships') {
      const role = myRoleOn(r.bunk_id);
      if (role === 'owner') return true;
      return role === 'manager' && r.role !== 'owner';
    }
    /* fixes_nov.sql section 2: an operator adds today's (and yesterday's)
       records and changes only a shift still open; an owner or manager does
       anything. Before that migration every member could write everything. */
    if (noMigration()) return true;
    const role = myRoleOn(r.bunk_id);
    if (role === 'owner' || role === 'manager') return true;
    const win = d => d >= shiftIso(todayIso(), -1) && d <= todayIso();
    const shiftOpen = id => { const sh = T.shifts.find(x => x.id === id); return !!sh && !sh.closed; };
    if (op === 'insert') {
      if (['business_days','shifts','fuel_receipts','dip_readings','expenses','cash_deposits'].includes(table))
        return win(r.day);
      if (table === 'credit_txns')
        return win(r.day) && ['sale','payment'].includes(r.kind) && (!r.shift_id || shiftOpen(r.shift_id));
      return false;
    }
    if (op === 'update') return table === 'business_days' && win(r.day);
    if (op === 'delete') {
      if (table === 'shifts') return !r.closed && win(r.day);
      if (table === 'credit_txns') return r.kind === 'sale' && win(r.day) && shiftOpen(r.shift_id);
      return false;
    }
    return true;
  };
  /* The India date, as ist_today() gives it; the app's own today(). */
  function todayIso() { const x = new Date(); return new Date(x.getTime() - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); }
  function shiftIso(d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }

  function embed(table, row, sel) {
    const out = { ...row };
    const m = /(\w+)\(([^)]*)\)/g; let g;
    while ((g = m.exec(sel))) {
      const child = g[1];
      if (child === 'readings') out.readings = T.readings.filter(r => r.shift_id === row.id);
      else if (child === 'profiles') out.profiles = T.profiles.find(p => p.id === row.user_id) || null;
    }
    return out;
  }

  function builder(table) {
    const q = { _f: [], _sel: '*', _order: [], _limit: null, _single: 0, _range: null };
    const api = {
      select(sel) { q._sel = sel || '*'; return api; },
      eq(c, v) { q._f.push([c, '=', v]); return api; },
      in(c, vs) { q._f.push([c, 'in', (vs || []).map(String)]); return api; },
      gte(c, v) { q._f.push([c, '>=', v]); return api; },
      lte(c, v) { q._f.push([c, '<=', v]); return api; },
      order(c, o) { q._order.push([c, (o && o.ascending === false) ? -1 : 1]); return api; },
      limit(n) { q._limit = n; return api; },
      /* PostgREST pages with Range; db.js walks a report period with it */
      range(from, to) { q._range = [from, to]; return api; },
      single() { q._single = 1; return api; },
      maybeSingle() { q._single = 2; return api; },
      insert(rows) { q._op = 'insert'; q._rows = [].concat(rows); return api; },
      update(obj) { q._op = 'update'; q._patch = obj; return api; },
      upsert(rows, opt) { q._op = 'upsert'; q._rows = [].concat(rows); q._conflict = (opt && opt.onConflict) || ''; return api; },
      delete() { q._op = 'delete'; return api; },
      then(res, rej) { return exec().then(res, rej); }
    };

    const match = r => q._f.every(([c, op, v]) =>
      op === '='  ? String(r[c]) === String(v) :
      op === 'in' ? v.includes(String(r[c]))   :
      op === '>=' ? r[c] >= v : r[c] <= v);

    async function exec() {
      try {
        let data = null;
        if (DEC_TABLES.includes(table) && noDec()) decMissing(table);
        if (table === 'oil_products' && q._op === 'update' && q._patch && 'stock' in q._patch)
          throw new Error('permission denied for table oil_products');
        if (table === 'oil_products' && (q._op === 'insert' || q._op === 'update')) {
          const rows = q._op === 'insert' ? q._rows : [q._patch];
          rows.forEach(x => {
            if (x.name !== undefined && !String(x.name).trim()) throw new Error('new row violates check constraint "oil_products_name_check"');
            if (x.price !== undefined && +x.price < 0) throw new Error('new row violates check constraint "oil_products_price_check"');
          });
          if (q._op === 'insert') q._rows.forEach(x => {
            /* the column grant leaves stock out: only add_oil_stock() moves it */
            if ('stock' in x) throw new Error('permission denied for table oil_products');
            if (T.oil_products.some(o => o.bunk_id === x.bunk_id && !o.archived &&
                o.name.trim().toLowerCase() === String(x.name).trim().toLowerCase())) {
              const e = new Error('duplicate key value violates unique constraint "oil_products_name_uq"'); e.code = '23505'; throw e; }
            x.stock = 0; x.buy_rate = 0; x.sku = x.sku || 'OIL'; x.gst = x.gst ?? 18; x.min_level = x.min_level ?? 0; x.sort_order = x.sort_order ?? 0; x.archived = false;
          });
        }
        if (!q._op) {
          data = rowsOf(table).filter(r => visible(table, r)).filter(match)
            .map(r => embed(table, r, q._sel));
          q._order.forEach(([c, dir]) => data.sort((a, b) =>
            a[c] === b[c] ? 0 : (a[c] > b[c] ? dir : -dir)));
          if (noMigration() && MIGRATION_COLUMNS[table] && q._sel.includes(MIGRATION_COLUMNS[table]))
            throw schemaCacheError(MIGRATION_COLUMNS[table]);
          if (noV2() && table === 'business_days' && q._sel.split(',').map(x => x.trim()).includes('closed')) {
            const e = new Error('column business_days.closed does not exist'); e.code = '42703'; throw e; }
          if (noV2() && table === 'oil_purchases') decMissing('oil_purchases');
          if (noTracker() && q._sel !== '*' && (TRACKER_COLS[table] || []).some(c => q._sel.split(',').map(x => x.trim()).includes(c))) {
            const e = new Error(`column ${table}.status does not exist`); e.code = '42703'; throw e; }
          if (q._limit) data = data.slice(0, q._limit);
          if (q._range) data = data.slice(q._range[0], q._range[1] + 1);
          if (q._single) {
            if (!data.length && q._single === 1) throw new Error('no rows returned');
            data = data[0] || null;
          }
        } else if (q._op === 'insert' || q._op === 'upsert') {
          const made = [];
          const existing0 = (tb, row) => q._op === 'upsert' && q._conflict &&
            T[tb].some(r => q._conflict.split(',').map(x => x.trim()).every(k => String(r[k]) === String(row[k])));
          for (const raw of q._rows) {
            const row = { ...raw };
            if (!canWrite(table, row, existing0(table, row) ? 'update' : 'insert')) throw new Error('new row violates row-level security policy for table "' + table + '"');
            let existing = null;
            if (q._op === 'upsert' && q._conflict) {
              const keys = q._conflict.split(',').map(s => s.trim());
              existing = T[table].find(r => keys.every(k => String(r[k]) === String(row[k])));
            }
            refuseMigrationColumns(table, row);
            refuseTrackerColumns(table, row);
            if (DATED_TABLES.includes(table)) {
              lockCheck(row.bunk_id, row.day);
              if (table === 'business_days' && existing && existing.closed && myRoleOn(row.bunk_id) === 'operator') lockCheck(row.bunk_id, row.day);
            }
            if (BEFORE_WRITE[table]) BEFORE_WRITE[table](row);
            if (existing) {
              /* an upsert over a reading moves stock twice unless the old
                 contribution is reversed first, as the real trigger does */
              if (table === 'readings' && AFTER_DELETE.readings) AFTER_DELETE.readings(existing);
              Object.assign(existing, row);
              if (table === 'readings' && AFTER_INSERT.readings) AFTER_INSERT.readings(existing);
              made.push(existing);
            }
            else {
              /* unique (bunk_id, code) on products, as schema.sql declares it —
                 archived rows count. Without this the fake let "Add product"
                 insert the same code twice, which the real database refuses. */
              if (table === 'products' && T.products.some(p => p.bunk_id === row.bunk_id && p.code === row.code)) {
                const e = new Error('duplicate key value violates unique constraint "products_bunk_id_code_key"');
                e.code = '23505'; throw e;
              }
              row.id = row.id || uuid();
              if (table === 'readings') row.rollover_add = row.rollover_add ?? 0;
              row.created_at = row.created_at || new Date().toISOString();
              /* column defaults, as the real schema declares them */
              if ('archived' in (T[table][0] || {}) || ['products','tanks','nozzles','credit_customers'].includes(table))
                row.archived = row.archived ?? false;
              if (table === 'shifts') { row.closed = row.closed ?? false;
                ['cash','card','upi','bank','other_amount','other_cost'].forEach(k => row[k] = row[k] ?? 0); }
              if (table === 'business_days') { row.rates = row.rates ?? {};
                row.opening_cash = row.opening_cash ?? 0;
                row.cash_counted = row.cash_counted === undefined ? null : row.cash_counted; }
              if (table === 'tanks') row.current_stock = row.current_stock ?? 0;
              if (table === 'shifts') row.updated_at = new Date().toISOString();
              if (table === 'fuel_receipts') row.received_at = row.received_at || new Date().toISOString();
              if (table === 'dip_readings') row.taken_at = row.taken_at || new Date().toISOString();
              if (table === 'cash_deposits') row.deposited_at = row.deposited_at || new Date().toISOString();
              T[table].push(row);
              if (AFTER_INSERT[table]) AFTER_INSERT[table](row);
              audit(table, 'INSERT', null, row);
              made.push(row);
            }
          }
          data = q._single ? made[0] : made;
        } else if (q._op === 'update') {
          const hit = rowsOf(table).filter(r => visible(table, r)).filter(match).filter(r => canWrite(table, r, 'update'));
          refuseMigrationColumns(table, q._patch);
          refuseTrackerColumns(table, q._patch);
          if (DATED_TABLES.includes(table)) hit.forEach(r => lockCheck(r.bunk_id, r.day));
          hit.forEach(r => {
            const before = { ...r };
            const next = { ...r, ...q._patch };
            if (BEFORE_WRITE[table]) BEFORE_WRITE[table](next);
            if (table === 'readings' && AFTER_DELETE.readings) AFTER_DELETE.readings(r);
            Object.assign(r, q._patch);
            if (table === 'readings' && AFTER_INSERT.readings) AFTER_INSERT.readings(r);
            /* shifts carry an updated_at the app uses to spot a second saver */
            if (table === 'shifts' && !('updated_at' in q._patch)) r.updated_at = new Date().toISOString();
            audit(table, 'UPDATE', before, r);
          });
          data = hit;
        } else if (q._op === 'delete') {
          const hit = rowsOf(table).filter(r => visible(table, r)).filter(match).filter(r => canWrite(table, r, 'delete'));
          if (DATED_TABLES.includes(table)) hit.forEach(r => lockCheck(r.bunk_id, r.day));
          if (table === 'readings') hit.forEach(r => { const sh = T.shifts.find(x => x.id === r.shift_id); if (sh) lockCheck(r.bunk_id, sh.day); });
          hit.forEach(r => {
            if (AFTER_DELETE[table]) AFTER_DELETE[table](r);
            audit(table, 'DELETE', r, null);
            const i = T[table].indexOf(r); if (i >= 0) T[table].splice(i, 1);
          });
          data = hit;
        }
        return { data, error: null };
      } catch (e) {
        return { data: null, error: { message: e.message } };
      }
    }
    return api;
  }

  /* ---- fixes_dec.sql ---- */
  const inWin = (b, d) => isMgr(b) || (myBunkIds().includes(b) && d >= shiftIso(todayIso(), -1) && d <= todayIso());
  const chkD = (bad, msg) => { if (bad) { const e = new Error(msg); e.code = '23514'; throw e; } };
  const decRpcs = {
    add_tank_stock: ({ p_bunk, p_day, p_tank, p_qty, p_note }) => {
      if (noDec()) decFnMissing('add_tank_stock');
      if (!inWin(p_bunk, p_day)) throw new Error('You do not have permission to add stock on this date.');
      chkD(p_day > todayIso(), 'Entries cannot be dated in the future.');
      lockCheck(p_bunk, p_day);
      chkD(!(+p_qty > 0), 'Enter the litres to add.');
      const t = T.tanks.find(x => x.id === p_tank && x.bunk_id === p_bunk); if (!t) throw new Error('No such tank.');
      const was = +t.current_stock, v = Math.max(was, 0) + +p_qty;
      chkD(+t.capacity > 0 && v > +t.capacity + 0.5, t.name + ' holds ' + t.capacity + ' L. It has ' + Math.max(was,0) + ' L, so at most ' + (t.capacity - Math.max(was,0)) + ' L more can go in.');
      const row = { id: uuid(), bunk_id: p_bunk, day: p_day, tank_id: p_tank, product_id: t.product_id, qty: +p_qty,
        book_qty: was, applied: v - was, note: (p_note || '').trim() || null, created_by: me(), created_at: new Date().toISOString() };
      T.stock_additions.push(row); t.current_stock = v; audit('stock_additions', 'INSERT', null, row);
      return { id: row.id, before: Math.max(was, 0), added: +p_qty, after: v };
    },
    add_oil_stock: ({ p_bunk, p_oil, p_qty, p_day, p_note, p_rate, p_opening }) => {
      if (noDec()) decFnMissing('add_oil_stock');
      if (noV2() ? !isMgr(p_bunk) : !inWin(p_bunk, p_day || todayIso())) throw new Error('You do not have permission to add stock on this date. Contact admin.');
      lockCheck(p_bunk, p_day || todayIso());
      chkD(!(+p_qty > 0) || +p_qty !== Math.trunc(+p_qty), 'Enter a whole number of pieces to add.');
      chkD((p_day || todayIso()) > todayIso(), 'Entries cannot be dated in the future.');
      chkD(p_rate != null && +p_rate < 0, 'The purchase rate cannot be negative.');
      chkD(!p_opening && !(+p_rate > 0), "Enter the purchase rate — it goes on the day's purchase invoice.");
      const o = T.oil_products.find(x => x.id === p_oil && x.bunk_id === p_bunk && !x.archived); if (!o) throw new Error('No such oil.');
      o.stock = +o.stock + +p_qty; if (+p_rate > 0) o.buy_rate = +p_rate;
      T.oil_moves.push({ id: uuid(), bunk_id: p_bunk, oil_id: p_oil, day: p_day || todayIso(), kind: p_opening ? 'opening' : 'stock',
        qty: +p_qty, rate: +p_rate > 0 ? +p_rate : null, ref: (p_note || '').trim() || null, created_at: new Date().toISOString() });
      return o.stock;
    },
    remove_oil_stock: ({ p_bunk, p_move }) => {
      if (noDec()) decFnMissing('remove_oil_stock');
      const k = T.oil_moves.findIndex(m => m.id === p_move && m.bunk_id === p_bunk && ['stock','opening'].includes(m.kind));
      if (k < 0) throw new Error('No such purchase line.');
      const m = T.oil_moves[k], o = T.oil_products.find(x => x.id === m.oil_id);
      if (noV2() ? !isMgr(p_bunk) : !inWin(p_bunk, m.day)) throw new Error('You do not have permission to change a purchase on this date. Contact admin.');
      lockCheck(p_bunk, m.day);
      if (!noV2() && m.purchase_id) { const pb = (T.oil_purchases || []).find(x => x.id === m.purchase_id);
        chkD(true, 'This line is on purchase bill #' + (pb ? pb.bill_no : '?') + '. Cancel that bill instead.'); }
      chkD(+o.stock < +m.qty, 'Only ' + Math.max(0, +o.stock) + ' of ' + o.name + ' are in stock now — the rest were sold. It cannot come off the invoice.');
      o.stock = +o.stock - +m.qty; T.oil_moves.splice(k, 1);
      return o.stock;
    },
    record_oil_sale: ({ p_bunk, p_day, p_sale }) => {
      if (noDec()) decFnMissing('record_oil_sale');
      if (!inWin(p_bunk, p_day)) throw new Error('You do not have permission to bill on this date.');
      lockCheck(p_bunk, p_day);
      chkD(p_day > todayIso(), 'Entries cannot be dated in the future.');
      let mode = p_sale.mode || 'Cash';
      const split = !noTracker() && p_sale.payments && typeof p_sale.payments === 'object';
      if (!split) chkD(!['Cash','UPI','Card','Credit'].concat(noTracker() ? [] : ['Others']).includes(mode), 'Choose how the customer paid.');
      chkD(!Array.isArray(p_sale.items) || !p_sale.items.length, 'The cart is empty.');
      const agg = {}; p_sale.items.forEach(i => agg[i.oil_id] = (agg[i.oil_id] || 0) + +i.qty);
      const items = []; let total = 0;
      for (const [id, q] of Object.entries(agg).sort()) {
        chkD(!(q > 0) || q !== Math.trunc(q), 'Quantities must be whole numbers above zero.');
        const o = T.oil_products.find(x => x.id === id && x.bunk_id === p_bunk && !x.archived);
        if (!o) throw new Error('An item in the cart is no longer sold.');
        chkD(!(+o.price > 0), o.name + ' has no price yet. Set it under Settings → Lubricant oils.');
        chkD(q > +o.stock, 'Only ' + Math.max(0, +o.stock) + ' of ' + o.name + ' in stock.');
        const amount = Math.round(q * +o.price * 100) / 100;
        items.push({ oil_id: o.id, name: o.name, sku: o.sku, qty: q, price: +o.price, gst: +o.gst, amount }); total += amount;
      }
      let disc = +(p_sale.discount || 0);
      const pct = noTracker() || p_sale.discount_pct == null || p_sale.discount_pct === '' ? null : +p_sale.discount_pct;
      if (pct != null) { chkD(pct < 0 || pct > 100, 'The discount must be between 0 and 100%.'); disc = Math.round(total * pct) / 100; }
      chkD(disc < 0 || disc > total, 'The discount must be between 0 and the bill total.');
      const grand = Math.round((total - disc) * 100) / 100;
      let cust = null, name = (p_sale.customer_name || '').trim() || null, txn = null;
      let pay = null, credit = mode === 'Credit' ? grand : 0;
      if (split) {
        pay = {}; let sum = 0, parts = 0;
        for (const [k, v0] of Object.entries(p_sale.payments)) {
          const v = Math.round((+v0 || 0) * 100) / 100;
          chkD(!['Cash','Card','UPI','Others','Credit'].includes(k), 'Unknown payment mode ' + k + '.');
          chkD(v < 0, 'A payment cannot be negative.');
          if (v > 0) { pay[k] = v; sum += v; parts++; }
        }
        chkD(!parts, 'Enter how the customer paid.');
        chkD(Math.abs(sum - grand) > 0.009, 'The payments add up to ' + sum.toFixed(2) + ', but the bill is ' + grand.toFixed(2) + '.');
        credit = pay.Credit || 0;
        mode = parts > 1 ? 'Split' : Object.keys(pay)[0];
      }
      if (credit > 0 || mode === 'Credit') {
        chkD(!p_sale.customer_id, 'Choose the credit customer.');
        const c = rowsOf('customer_balances').find(x => x.customer_id === p_sale.customer_id && x.bunk_id === p_bunk && !x.archived);
        if (!c) throw new Error('No such credit customer.');
        chkD(!(credit > 0), 'A credit bill must be for more than zero.');
        chkD(+c.credit_limit > 0 && +c.balance + credit > +c.credit_limit && !isMgr(p_bunk), c.name + ' would go over the credit limit. Ask an admin.');
        cust = c.customer_id; name = name || c.name;
      }
      const bill = T.oil_sales.filter(x => x.bunk_id === p_bunk).reduce((a, x) => Math.max(a, x.bill_no), 0) + 1;
      if (cust) {
        txn = { id: uuid(), bunk_id: p_bunk, customer_id: cust, day: p_day, kind: 'sale', amount: credit, slip_no: 'OIL-' + bill,
          note: items.map(i => i.qty + ' × ' + i.name).join(', '), shift_id: null, created_at: new Date().toISOString() };
        T.credit_txns.push(txn); audit('credit_txns', 'INSERT', null, txn);
      }
      const sale = { id: uuid(), bunk_id: p_bunk, day: p_day, bill_no: bill, customer_name: name, phone: (p_sale.phone || '').trim() || null,
        mode, customer_id: cust, credit_txn_id: txn && txn.id, items, total, discount: disc, grand_total: grand, voided: false,
        ...(noTracker() ? {} : { email: (p_sale.email || '').trim() || null, cashier: (p_sale.cashier || '').trim() || null,
          discount_pct: pct, payments: pay }),
        created_by: me(), created_at: new Date().toISOString() };
      T.oil_sales.push(sale); audit('oil_sales', 'INSERT', null, sale);
      items.forEach(i => { const o = T.oil_products.find(x => x.id === i.oil_id); o.stock = +o.stock - i.qty;
        T.oil_moves.push({ id: uuid(), bunk_id: p_bunk, oil_id: i.oil_id, day: p_day, kind: 'sale', qty: -i.qty, sale_id: sale.id }); });
      return { id: sale.id, bill_no: bill, total, discount: disc, grand_total: grand, mode };
    },
    void_oil_sale: ({ p_bunk, p_sale }) => {
      if (noDec()) decFnMissing('void_oil_sale');
      if (!isMgr(p_bunk)) throw new Error('Only the owner or a manager can cancel a bill.');
      const x = T.oil_sales.find(s => s.id === p_sale && s.bunk_id === p_bunk); if (!x) throw new Error('No such bill.');
      if (x.voided) return null;
      x.items.forEach(i => { const o = T.oil_products.find(z => z.id === i.oil_id); if (o) o.stock = +o.stock + +i.qty; });
      if (x.credit_txn_id) { const k = T.credit_txns.findIndex(t => t.id === x.credit_txn_id); if (k >= 0) T.credit_txns.splice(k, 1); }
      const before = { ...x }; x.voided = true; audit('oil_sales', 'UPDATE', before, x);
      return null;
    }
  };
  const rpcs = {
    ...decRpcs,
    my_bunks: () => T.memberships.filter(m => m.user_id === me())
      .map(m => {
        const b = T.bunks.find(x => x.id === m.bunk_id);
        return b ? { id: b.id, name: b.name, brand: b.brand, place: b.place,
                     role: m.role, disabled: !!b.disabled_at } : null;
      }).filter(Boolean),
    /* Since admin.sql, create_bunk() is not granted to a signed-in user.
       Fail the way Postgres does, so nothing in the app can quietly depend
       on a path that no longer exists in production. */
    create_bunk: () => { throw new Error('permission denied for function create_bunk'); },

    /* ---- supabase/fixes.sql ---- */
    /* fixes_nov.sql section 5: the shift and its readings in one go. Every
       check runs before anything is written, as one transaction would. */
    save_shift: ({ p_bunk, p_day, p_name, p_shift, p_readings, p_expected }) => {
      if (noMigration() || globalThis.__noSaveShift) { const e = new Error(
        'Could not find the function public.save_shift in the schema cache'); e.code = 'PGRST202'; throw e; }
      const role = myRoleOn(p_bunk);
      if (!role) throw new Error('You are not a member of this bunk.');
      const mgr = role === 'owner' || role === 'manager';
      const win = p_day >= shiftIso(todayIso(), -1) && p_day <= todayIso();
      if (!mgr && !win) throw new Error('Operators can enter shifts for today and yesterday only. Ask the owner or a manager.');
      const old = T.shifts.find(x => x.bunk_id === p_bunk && x.day === p_day && x.name === p_name);
      if (p_expected && (!old || old.updated_at !== p_expected)) throw new Error(
        'Somebody else saved this shift while you were working on it. Reopen the shift to see their entries before saving yours.');
      if (old && old.closed && !mgr) throw new Error('This shift is closed and handed over. Only an admin can change it.');
      lockCheck(p_bunk, p_day);
      const sh = p_shift || {}, closed = !!sh.closed;
      const row = { bunk_id: p_bunk, day: p_day, name: p_name, operator: sh.operator || null, closed,
        closed_at: closed ? (sh.closed_at || (old && old.closed_at) || new Date().toISOString()) : null,
        cash: +sh.cash || 0, card: +sh.card || 0, upi: +sh.upi || 0, bank: +sh.bank || 0,
        other_amount: +sh.other_amount || 0, other_cost: +sh.other_cost || 0, other_note: sh.other_note || null,
        rates_at_close: (old && old.rates_at_close) || (closed ? sh.rates_at_close || null : null) };
      if (!noTracker()) {
        row.opening_float = 'opening_float' in sh ? (+sh.opening_float || 0) : ((old && +old.opening_float) || 0);
        row.cash_counted = 'cash_counted' in sh ? (sh.cash_counted == null ? null : +sh.cash_counted) : (old ? old.cash_counted ?? null : null);
        if (row.opening_float < 0 || (row.cash_counted != null && row.cash_counted < 0))
          throw new Error('The starting balance and cash on hand cannot be negative.');
      }
      BEFORE_WRITE.shifts(row);
      const reads = (p_readings || []).map(r => ({ bunk_id: p_bunk, nozzle_id: r.nozzle_id, tank_id: r.tank_id || null,
        opening_reading: +r.opening_reading || 0, closing_reading: +r.closing_reading || 0,
        test_litres: +r.test_litres || 0, rollover_add: +r.rollover_add || 0 }));
      reads.forEach(r => saneReading(r));
      if (globalThis.__dropNextSave) { globalThis.__dropNextSave = false; throw new Error('Failed to fetch'); }
      /* all checks passed: write */
      let s = old; const before = old ? { ...old } : null;
      if (s) Object.assign(s, row);
      else { s = { id: uuid(), created_at: new Date().toISOString(), ...row }; T.shifts.push(s); }
      audit('shifts', before ? 'UPDATE' : 'INSERT', before, s);
      s.updated_at = new Date(Date.now() + Math.random()).toISOString();
      reads.forEach(r => {
        const ex = T.readings.find(x => x.shift_id === s.id && x.nozzle_id === r.nozzle_id);
        if (ex) { AFTER_DELETE.readings && AFTER_DELETE.readings(ex); Object.assign(ex, r); AFTER_INSERT.readings(ex); }
        else { const n = { id: uuid(), shift_id: s.id, created_at: new Date().toISOString(), ...r };
               T.readings.push(n); AFTER_INSERT.readings(n); }
      });
      return { id: s.id, updated_at: s.updated_at };
    },

    /* fixes_v2.sql */
    close_day: ({ p_bunk, p_day }) => {
      if (noV2()) decFnMissing('close_day');
      if (!myRoleOn(p_bunk)) throw new Error('You are not a member of this bunk.');
      if (!inWin(p_bunk, p_day)) throw new Error('Managers can close today and yesterday only. Contact admin.');
      chkD(p_day > todayIso(), 'A day in the future cannot be closed.');
      chkD(dayClosed(p_bunk, p_day), 'This day is already closed.');
      let d = T.business_days.find(x => x.bunk_id === p_bunk && x.day === p_day);
      if (!d) { d = { bunk_id: p_bunk, day: p_day, rates: {}, opening_cash: 0, cash_counted: null }; T.business_days.push(d); }
      const u = (T.profiles || []).find(x => x.id === me()) || {};
      Object.assign(d, { closed: true, closed_at: new Date().toISOString(), closed_by: me(), closed_by_name: u.full_name || u.email || 'user' });
      return { closed_at: d.closed_at, closed_by: d.closed_by_name };
    },
    reopen_day: ({ p_bunk, p_day }) => {
      if (noV2()) decFnMissing('reopen_day');
      if (!isMgr(p_bunk)) throw new Error('Only an admin can reopen a closed day.');
      const d = T.business_days.find(x => x.bunk_id === p_bunk && x.day === p_day);
      if (d) Object.assign(d, { closed: false, closed_at: null, closed_by: null, closed_by_name: null });
      return null;
    },
    record_oil_purchase: ({ p_bunk, p_day, p_buy }) => {
      if (noV2()) decFnMissing('record_oil_purchase');
      if (!inWin(p_bunk, p_day)) throw new Error('You do not have permission to buy on this date. Contact admin.');
      chkD(p_day > todayIso(), 'Entries cannot be dated in the future.');
      lockCheck(p_bunk, p_day);
      chkD(!Array.isArray(p_buy.items) || !p_buy.items.length, 'The purchase cart is empty.');
      const mode = p_buy.mode || 'Cash';
      chkD(!['Cash','Credit','UPI','Bank transfer','Cheque'].includes(mode), 'Choose how the supplier was paid.');
      const agg = {}; p_buy.items.forEach(i => { const a = agg[i.oil_id] || (agg[i.oil_id] = { qty: 0, rate: 0 }); a.qty += +i.qty; a.rate = Math.max(a.rate, +i.rate); });
      const items = []; let total = 0, gst = 0;
      for (const [id, a] of Object.entries(agg).sort()) {
        chkD(!(a.qty > 0) || a.qty !== Math.trunc(a.qty), 'Quantities must be whole numbers above zero.');
        chkD(!(a.rate > 0), 'Every oil needs its purchase rate.');
        const o = T.oil_products.find(x => x.id === id && x.bunk_id === p_bunk && !x.archived);
        if (!o) throw new Error('An oil in the cart is no longer on the list.');
        const amt = Math.round(a.qty * a.rate * 100) / 100, g = +(o.gst ?? 18);
        items.push({ oil_id: o.id, name: o.name, sku: o.sku, qty: a.qty, rate: a.rate, gst: g, amount: amt });
        total += amt; gst += Math.round((amt - amt / (1 + g / 100)) * 100) / 100;
      }
      total = Math.round(total * 100) / 100; gst = Math.round(gst * 100) / 100;
      let paid = p_buy.paid != null && p_buy.paid !== '' ? +p_buy.paid : (mode === 'Credit' ? 0 : total);
      chkD(paid < 0 || paid > total + 0.009, 'The amount paid must be between 0 and the bill total, ' + total.toFixed(2) + '.');
      paid = Math.min(paid, total);
      T.oil_purchases = T.oil_purchases || [];
      const bill = T.oil_purchases.filter(x => x.bunk_id === p_bunk).reduce((m, x) => Math.max(m, x.bill_no), 0) + 1;
      const id = uuid(), ref = (p_buy.supplier_bill || '').trim() || null;
      T.oil_purchases.push({ id, bunk_id: p_bunk, day: p_day, bill_no: bill, supplier: (p_buy.supplier || '').trim() || null,
        supplier_bill: ref, items, total, gst, mode, paid, note: (p_buy.note || '').trim() || null, voided: false,
        created_by: me(), created_at: new Date().toISOString() });
      items.forEach(i => { const o = T.oil_products.find(x => x.id === i.oil_id); o.stock = +o.stock + i.qty; o.buy_rate = i.rate;
        T.oil_moves.push({ id: uuid(), bunk_id: p_bunk, oil_id: i.oil_id, day: p_day, kind: 'stock', qty: i.qty, rate: i.rate,
          ref: ref || 'PB-' + bill, purchase_id: id, created_at: new Date().toISOString() }); });
      return { id, bill_no: bill, total, gst, paid, balance: total - paid, mode };
    },
    void_oil_purchase: ({ p_bunk, p_id }) => {
      if (noV2()) decFnMissing('void_oil_purchase');
      const pb = (T.oil_purchases || []).find(x => x.id === p_id && x.bunk_id === p_bunk);
      if (!pb) throw new Error('No such purchase bill.');
      if (!inWin(p_bunk, pb.day)) throw new Error('You do not have permission to change a purchase on this date. Contact admin.');
      lockCheck(p_bunk, pb.day);
      chkD(pb.voided, 'This bill is already cancelled.');
      const moves = T.oil_moves.filter(m => m.purchase_id === p_id);
      moves.forEach(m => { const o = T.oil_products.find(x => x.id === m.oil_id);
        chkD(+o.stock < +m.qty, 'Only ' + Math.max(0, +o.stock) + ' of ' + o.name + ' are in stock now — the rest were sold. The bill cannot be cancelled.'); });
      moves.forEach(m => { const o = T.oil_products.find(x => x.id === m.oil_id); o.stock = +o.stock - +m.qty;
        T.oil_moves.splice(T.oil_moves.indexOf(m), 1); });
      pb.voided = true; pb.voided_at = new Date().toISOString();
      return null;
    },

    /* fixes_tracker.sql */
    add_expense_head: ({ p_bunk, p_head }) => {
      if (noTracker()) decFnMissing('add_expense_head');
      if (!myRoleOn(p_bunk)) throw new Error('You are not a member of this bunk.');
      const h = String(p_head || '').trim();
      chkD(!h, 'Enter the expense type.');
      chkD(h.length > 40, 'Keep the expense type under 40 letters.');
      const b = T.bunks.find(x => x.id === p_bunk);
      const list = b.expense_heads || [];
      chkD(list.some(x => String(x).trim().toLowerCase() === h.toLowerCase()), h + ' is already on the list.');
      b.expense_heads = [...list, h];
      return b.expense_heads;
    },

    /* fixes_nov.sql 5b */
    set_opening_stock: ({ p_bunk, p_tank, p_qty }) => {
      if (!canSet(p_bunk)) throw new Error('Only the owner or a manager can set opening stock.');
      const t = T.tanks.find(x => x.id === p_tank && x.bunk_id === p_bunk);
      if (!t) throw new Error('No such tank.');
      if (!(+p_qty >= 0)) throw new Error('Enter the litres in the tank.');
      if (+p_qty > +t.capacity) throw new Error('This tank holds only ' + t.capacity + ' L.');
      if (T.readings.some(r => r.tank_id === p_tank) || T.fuel_receipts.some(r => r.tank_id === p_tank)
          || T.dip_readings.some(r => r.tank_id === p_tank))
        throw new Error('This tank already has sales, deliveries or dips on record. Correct its stock with a dip reading on the Stock page.');
      t.current_stock = +p_qty; return +p_qty;
    },

    /* The book figure is read on the server, so a stale browser cannot log the
       wrong gain or loss. */
    record_dip: ({ p_bunk, p_day, p_tank, p_dip }) => {
      if (noMigration()) { const e = new Error(
        'Could not find the function public.record_dip in the schema cache'); e.code = 'PGRST202'; throw e; }
      lockCheck(p_bunk, p_day);
      if (!T.memberships.some(m => m.bunk_id === p_bunk && m.user_id === me()))
        throw new Error('You do not have permission to do that.');
      if (p_dip == null || +p_dip < 0) throw new Error('Enter the measured quantity.');
      const t = T.tanks.find(x => x.id === p_tank && x.bunk_id === p_bunk);
      if (!t) throw new Error('No such tank.');
      const book = +t.current_stock;
      const row = { id: uuid(), bunk_id: p_bunk, day: p_day, tank_id: p_tank,
        product_id: t.product_id, book_qty: book, dip_qty: +p_dip,
        taken_at: new Date().toISOString() };
      T.dip_readings.push(row);
      t.current_stock = +p_dip;
      return { id: row.id, book, dip: +p_dip, variation: +p_dip - book };
    },
    /* The closing each nozzle last carried before p_before, from the records. */
    last_closings: ({ p_bunk, p_before }) => {
      if (noMigration()) { const e = new Error(
        'Could not find the function public.last_closings in the schema cache'); e.code = 'PGRST202'; throw e; }
      if (!T.memberships.some(m => m.bunk_id === p_bunk && m.user_id === me())) return [];
      const best = {};
      T.readings.filter(r => r.bunk_id === p_bunk).forEach(r => {
        const sh = T.shifts.find(x => x.id === r.shift_id);
        if (!sh || !(sh.day < p_before)) return;
        const key = sh.day + '\u0000' + (sh.closed_at || '') + '\u0000' + (sh.updated_at || '');
        const cur = best[r.nozzle_id];
        if (!cur || key > cur.key) best[r.nozzle_id] = { key, closing: +r.closing_reading, day: sh.day };
      });
      return Object.entries(best).map(([nozzle_id, v]) =>
        ({ nozzle_id, closing: v.closing, day: v.day }));
    },
    add_member: ({ p_bunk, p_email, p_role }) => {
      const u = state.users.find(x => x.email.toLowerCase() === String(p_email).toLowerCase());
      if (!u) throw new Error('no BunkSoft account for ' + p_email);
      const ex = T.memberships.find(m => m.bunk_id === p_bunk && m.user_id === u.id);
      if (ex) ex.role = p_role;
      else T.memberships.push({ bunk_id: p_bunk, user_id: u.id, role: p_role, created_at: new Date().toISOString() });
      return true;
    },

    /* ---------------------------------------------------------------------
       The platform administration layer, mirroring supabase/admin.sql.
       Every one of these begins with the same check the SQL does, so the
       tests can prove the refusal as well as the happy path.
       ------------------------------------------------------------------- */
    admin_whoami: () => {
      const u = state.users.find(x => x.id === me());
      return { user_id: me(), email: u ? u.email : null, name: u ? u.name : null,
               is_admin: isAdmin() };
    },

    admin_businesses: () => {
      if (!isAdmin()) return [];
      return T.bunks.map(b => {
        const own = T.memberships.find(m => m.bunk_id === b.id && m.role === 'owner');
        const u = own ? state.users.find(x => x.id === own.user_id) : null;
        return {
          bunk_id: b.id, name: b.name, brand: b.brand, place: b.place, created_at: b.created_at,
          owner_name: u ? u.name : null, owner_email: u ? u.email : null, owner_id: u ? u.id : null,
          owner_suspended: !!(u && u.suspended),
          disabled: !!b.disabled_at,
          staff_count: T.memberships.filter(m => m.bunk_id === b.id).length,
          days_recorded: T.business_days.filter(d => d.bunk_id === b.id).length,
          shifts_recorded: T.shifts.filter(s => s.bunk_id === b.id).length,
          last_activity: b.created_at
        };
      }).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    },

    admin_accounts: () => {
      if (!isAdmin()) return [];
      return state.users.map(u => ({
        user_id: u.id, email: u.email, full_name: u.name || null, phone: u.phone || null,
        created_at: u.created_at || new Date().toISOString(), last_sign_in_at: u.last_sign_in_at || null,
        confirmed: true, suspended: !!u.suspended, is_admin: state.admins.includes(u.id),
        bunks: T.memberships.filter(m => m.user_id === u.id).map(m => {
          const b = T.bunks.find(x => x.id === m.bunk_id);
          return b ? { bunk_id: b.id, name: b.name, role: m.role } : null;
        }).filter(Boolean)
      })).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    },

    admin_stats: () => isAdmin() ? {
      businesses: T.bunks.length, accounts: state.users.length,
      suspended: state.users.filter(u => u.suspended).length,
      admins: state.admins.length,
      disabled_bunks: T.bunks.filter(b => b.disabled_at).length,
      active_this_week: new Set(T.shifts.map(s => s.bunk_id)).size,
      shifts_this_week: T.shifts.length, signed_up_today: 0
    } : null,

    admin_audit_log: ({ p_limit } = {}) => isAdmin()
      ? state.audit.slice().reverse().slice(0, p_limit || 200) : [],

    admin_create_login: ({ p_email, p_password, p_full_name, p_phone }) =>
      makeLogin(p_email, p_password, p_full_name, p_phone),

    admin_create_business: ({ p_bunk_name, p_email, p_password, p_owner_name, p_brand, p_place, p_phone, p_seed }) => {
      needAdmin();
      if (!String(p_bunk_name || '').trim()) throw new Error('The bunk needs a name.');
      const uid = makeLogin(p_email, p_password, p_owner_name, p_phone);
      const bunk = seedBunk(String(p_bunk_name).trim(), p_brand, p_place, uid, p_seed !== false);
      log('create_business', String(p_bunk_name).trim(), { owner: norm(p_email) });
      return { user_id: uid, bunk_id: bunk.id, email: norm(p_email), bunk: bunk.name };
    },

    admin_create_staff: ({ p_bunk, p_email, p_password, p_role, p_full_name, p_phone }) => {
      needAdmin();
      const b = T.bunks.find(x => x.id === p_bunk);
      if (!b) throw new Error('No such bunk.');
      const uid = makeLogin(p_email, p_password, p_full_name, p_phone);
      setMember(p_bunk, uid, p_role);
      log('create_staff', norm(p_email), { bunk: b.name, role: p_role });
      return { user_id: uid, email: norm(p_email), bunk: b.name, role: p_role };
    },

    admin_set_bunk_disabled: ({ p_bunk, p_disabled }) => {
      needAdmin();
      const b = T.bunks.find(x => x.id === p_bunk);
      if (!b) throw new Error('No such bunk.');
      b.disabled_at = p_disabled ? new Date().toISOString() : null;
      log(p_disabled ? 'disable_bunk' : 'enable_bunk', b.name, {});
      return true;
    },

    admin_set_password: ({ p_user, p_password }) => {
      needAdmin(); checkPassword(p_password);
      const u = state.users.find(x => x.id === p_user);
      if (!u) throw new Error('No such account.');
      if (state.admins.includes(p_user) && p_user !== me())
        throw new Error('Another administrator must change their own password.');
      u.password = p_password;
      log('set_password', u.email, {});
      return true;
    },

    admin_set_suspended: ({ p_user, p_suspended }) => {
      needAdmin();
      const u = state.users.find(x => x.id === p_user);
      if (!u) throw new Error('No such account.');
      if (p_user === me()) throw new Error('You cannot suspend your own account.');
      if (p_suspended && state.admins.includes(p_user))
        throw new Error('Remove administrator access before suspending that account.');
      u.suspended = !!p_suspended;
      log(p_suspended ? 'suspend' : 'reactivate', u.email, {});
      return true;
    },

    admin_delete_account: ({ p_user, p_confirm_email }) => {
      needAdmin();
      const u = state.users.find(x => x.id === p_user);
      if (!u) throw new Error('No such account.');
      if (norm(p_confirm_email) !== norm(u.email))
        throw new Error('Type the account email exactly to confirm deletion.');
      if (p_user === me()) throw new Error('You cannot delete your own account.');
      if (state.admins.includes(p_user))
        throw new Error('Revoke administrator access before deleting that account.');
      log('delete_account', u.email, {});
      state.users.splice(state.users.indexOf(u), 1);
      T.memberships = T.memberships.filter(m => m.user_id !== p_user);
      return true;
    },

    admin_set_member: ({ p_bunk, p_user, p_role }) => {
      needAdmin();
      const u = state.users.find(x => x.id === p_user), b = T.bunks.find(x => x.id === p_bunk);
      if (!u || !b) throw new Error('No such account or bunk.');
      setMember(p_bunk, p_user, p_role);
      log('set_member', u.email, { bunk: b.name, role: p_role });
      return true;
    },

    admin_remove_member: ({ p_bunk, p_user }) => {
      needAdmin();
      const u = state.users.find(x => x.id === p_user), b = T.bunks.find(x => x.id === p_bunk);
      T.memberships = T.memberships.filter(m => !(m.bunk_id === p_bunk && m.user_id === p_user));
      log('remove_member', u ? u.email : p_user, { bunk: b ? b.name : '' });
      return true;
    },

    admin_delete_bunk: ({ p_bunk, p_confirm_name }) => {
      needAdmin();
      const b = T.bunks.find(x => x.id === p_bunk);
      if (!b) throw new Error('No such bunk.');
      if (norm(p_confirm_name) !== norm(b.name))
        throw new Error('Type the bunk name exactly to confirm deletion.');
      log('delete_bunk', b.name, {});
      T.bunks.splice(T.bunks.indexOf(b), 1);
      ['memberships','products','tanks','nozzles','business_days','shifts','readings',
       'credit_customers','credit_txns','fuel_receipts','dip_readings','expenses','cash_deposits']
        .forEach(t => { T[t] = T[t].filter(r => r.bunk_id !== p_bunk); });
      return true;
    },

    admin_grant_admin: ({ p_email, p_note }) => {
      needAdmin();
      const u = state.users.find(x => norm(x.email) === norm(p_email));
      if (!u) throw new Error('No BunkSoft account for ' + norm(p_email) + '.');
      if (!state.admins.includes(u.id)) state.admins.push(u.id);
      log('grant_admin', u.email, { note: p_note || '' });
      return true;
    },

    admin_revoke_admin: ({ p_user }) => {
      needAdmin();
      if (p_user === me()) throw new Error('You cannot revoke your own administrator access.');
      if (state.admins.length <= 1) throw new Error('There must always be at least one administrator.');
      const u = state.users.find(x => x.id === p_user);
      state.admins = state.admins.filter(id => id !== p_user);
      log('revoke_admin', u ? u.email : p_user, {});
      return true;
    }
  };

  /* ---- shared by the admin RPCs above ---- */
  const norm = e => String(e || '').trim().toLowerCase();
  const isAdmin = () => !!me() && state.admins.includes(me());
  function needAdmin() {
    if (!me()) throw new Error('Sign in first.');
    if (!isAdmin()) throw new Error('Administrator access required.');
  }
  function checkPassword(p) {
    if (!p || String(p).length < 10) throw new Error('Password must be at least 10 characters.');
    if (!/[A-Za-z]/.test(p) || !/[0-9]/.test(p))
      throw new Error('Password must contain both letters and digits.');
  }
  function log(action, target, detail) {
    const u = state.users.find(x => x.id === me());
    state.audit.push({ at: new Date().toISOString(), actor_email: u ? u.email : null,
                       action, target, detail: detail || {} });
  }
  function makeLogin(email, password, name, phone) {
    needAdmin();
    const e = norm(email);
    if (!/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(e)) throw new Error('That is not a valid email address.');
    checkPassword(password);
    if (state.users.some(u => norm(u.email) === e)) throw new Error('An account already exists for ' + e + '.');
    const u = { id: uuid(), email: e, password, name: name || e.split('@')[0], phone: phone || null,
                created_at: new Date().toISOString(), suspended: false };
    state.users.push(u);
    T.profiles.push({ id: u.id, full_name: u.name });
    log('create_login', e, { name: name || '' });
    return u.id;
  }
  function setMember(bunkId, userId, role) {
    const ex = T.memberships.find(m => m.bunk_id === bunkId && m.user_id === userId);
    if (ex) ex.role = role;
    else T.memberships.push({ bunk_id: bunkId, user_id: userId, role,
                              created_at: new Date().toISOString() });
  }
  function seedBunk(name, brand, place, ownerId, seed) {
    const b = { id: uuid(), name, brand: brand || null, place: place || null, created_by: ownerId,
      shift_names: ['Morning', 'Evening'],
      expense_heads: ['Salaries', 'Electricity', 'Maintenance', 'Bank / POS charges', 'Transport', 'Misc'],
      created_at: new Date().toISOString() };
    T.bunks.push(b);
    setMember(b.id, ownerId, 'owner');
    if (seed) {
      const mk = (code, nm, short, sort) => {
        const p = { id: uuid(), bunk_id: b.id, code, name: nm, short_name: short,
          sell_rate: 0, buy_rate: 0, sort_order: sort, archived: false };
        T.products.push(p); return p;
      };
      const ms = mk('ms','Petrol','MS',1), hsd = mk('hsd','Diesel','HSD',2), xp = mk('xp','XP-95 Premium','XP95',3);
      const mt = (nm, p, cap, min, sort) => {
        const t = { id: uuid(), bunk_id: b.id, name: nm, product_id: p.id, capacity: cap,
          current_stock: 0, min_level: min, sort_order: sort, archived: false };
        T.tanks.push(t); return t;
      };
      const t1 = mt('Tank 1', ms, 12000, 1500, 1), t2 = mt('Tank 2', hsd, 20000, 2500, 2),
            t3 = mt('Tank 3', xp, 6000, 800, 3);
      [['DU-1 / N1', ms, t1], ['DU-1 / N2', hsd, t2], ['DU-2 / N3', ms, t1],
       ['DU-2 / N4', hsd, t2], ['DU-3 / N5', xp, t3]].forEach(([n, p, t], i) =>
        T.nozzles.push({ id: uuid(), bunk_id: b.id, name: n, product_id: p.id, tank_id: t.id,
                         sort_order: i + 1, archived: false }));
    }
    return b;
  }

  /* The harness navigates between the app and the admin console, which would
     otherwise wipe these in-memory tables. Park them in sessionStorage so one
     page's work is still there on the next.

     Defined and published BEFORE the return below — after it, the assignment
     would be unreachable and every write made through rpc() or from() would
     be lost on the next navigation. */
  function save() {
    try {
      sessionStorage.setItem('__fakedb', JSON.stringify(T));
      sessionStorage.setItem('__fakestate', JSON.stringify({
        users: state.users, admins: state.admins, audit: state.audit
      }));
    } catch {}
  }
  __save = save;

  return {
    from: builder,
    async rpc(name, args) {
      try { return { data: rpcs[name](args || {}), error: null }; }
      catch (e) { return { data: null, error: { message: e.message } }; }
    },
    auth: {
      getSession: async () => ({ data: { session: state.user ? { user: { id: state.user, email: state.email } } : null } }),
      getUser: async () => ({ data: { user: state.user ? { id: state.user, email: state.email } : null } }),
      signInWithPassword: async ({ email, password }) => {
        const u = state.users.find(x => x.email === String(email).toLowerCase() && x.password === password);
        if (!u) return { data: {}, error: { message: 'Invalid login credentials' } };
        /* A suspended account is refused, the way GoTrue refuses a banned one. */
        if (u.suspended) return { data: {}, error: { message: 'User is banned' } };
        u.last_sign_in_at = new Date().toISOString();
        state.user = u.id; state.email = u.email;
        if (!T.profiles.find(p => p.id === u.id))
          T.profiles.push({ id: u.id, full_name: u.name || u.email.split('@')[0] });
        save();
        return { data: { session: { user: { id: u.id, email: u.email } } }, error: null };
      },
      /* No signUp(). Self sign-up is gone from the product, so the fake must
         not offer a door the real backend has bricked up. */
      updateUser: async ({ password }) => {
        const u = state.users.find(x => x.id === state.user);
        if (!u) return { data: {}, error: { message: 'Not signed in' } };
        if (!password || password.length < 10)
          return { data: {}, error: { message: 'Password should be at least 10 characters' } };
        u.password = password; save();
        return { data: { user: { id: u.id } }, error: null };
      },
      resetPasswordForEmail: async () => ({ data: {}, error: null }),
      signOut: async () => { state.user = null; state.email = ''; save(); return { error: null }; },
      onAuthStateChange: (fn) => { state.onChange = fn; return { data: { subscription: { unsubscribe() {} } } }; }
    }
  };

}

let __save = () => {};

/* One signed-in session per storageKey, the way two Supabase clients on the
   same origin behave. Without this the admin console and the bunk app would
   appear to share a login — exactly what the real build prevents, so the fake
   must not paper over it. */
function sessionSlot(key) {
  const k = '__fakesess:' + key;
  return {
    get() { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } },
    set(v) { try { v ? sessionStorage.setItem(k, JSON.stringify(v)) : sessionStorage.removeItem(k); } catch {} }
  };
}

export function createClient(_url, _key, opts) {
  const storageKey = (opts && opts.auth && opts.auth.storageKey) || 'sb-default';

  /* Tables and the account directory are shared — there is one database. */
  if (!window.__T) {
    let t = null, s = null;
    try {
      t = JSON.parse(sessionStorage.getItem('__fakedb') || 'null');
      s = JSON.parse(sessionStorage.getItem('__fakestate') || 'null');
    } catch {}
    window.__T = t || makeDb();
    window.__T.bunk_audit = window.__T.bunk_audit || [];
    ['stock_additions','oil_products','oil_moves','oil_sales'].forEach(k => window.__T[k] = window.__T[k] || []);
    window.__DIR = s || {};
    window.__DIR.users  = window.__DIR.users  || [];
    window.__DIR.admins = window.__DIR.admins || [];
    window.__DIR.audit  = window.__DIR.audit  || [];
  }
  const dir = window.__DIR;
  const slot = sessionSlot(storageKey);

  /* Shared directory, private session. */
  const state = { users: dir.users, admins: dir.admins, audit: dir.audit, onChange: null };
  Object.defineProperty(state, 'user', {
    get: () => (slot.get() || {}).id || null,
    set: v => { const s = slot.get() || {}; slot.set(v ? { id: v, email: s.email || '' } : null); }
  });
  Object.defineProperty(state, 'email', {
    get: () => (slot.get() || {}).email || '',
    set: v => { const s = slot.get() || {}; slot.set(s.id ? { id: s.id, email: v } : null); }
  });
  window.__S = state;

  const client = createFakeClient(window.__T, state);

  /* Persist after every call, so a navigation never loses a write. */
  const wrap = obj => new Proxy(obj, {
    get(t, k) {
      const v = t[k];
      if (typeof v !== 'function') return v;
      return (...a) => {
        const r = v.apply(t, a);
        __save();
        return (r && typeof r.then === 'function') ? r.then(x => { __save(); return x; }) : r;
      };
    }
  });
  return {
    ...client,
    auth: wrap(client.auth),
    rpc: (...a) => client.rpc(...a).then(r => { __save(); return r; }),
    from: (t) => {
      const bld = client.from(t);
      const th = bld.then.bind(bld);
      bld.then = (res, rej) => th(x => { __save(); return x; }, rej).then(res, rej);
      return bld;
    }
  };
}
