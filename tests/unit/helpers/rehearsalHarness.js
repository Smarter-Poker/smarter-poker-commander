/**
 * Tournament rehearsal harness (2026-12-14, Phase 3).
 *
 * Plays a practice tournament start to finish through the REAL Commander route
 * handlers against the in-memory database (tests/unit/helpers/w2cHarness), the
 * same way the operator walkthrough does, and checks the numbers after every
 * step. Each step is named so a failure reads as "step 7 (Day 2 merge): prize
 * pool 3,960 expected 4,000" rather than a bare assertion.
 */
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { call } from './w2cHarness';

export function createStepLog() {
  const steps = [];
  return {
    steps,
    async step(name, fn) {
      const started = Date.now();
      try {
        const out = await fn();
        steps.push({ name, ok: true, ms: Date.now() - started });
        return out;
      } catch (err) {
        steps.push({ name, ok: false, ms: Date.now() - started, error: String(err?.message || err).split('\n')[0] });
        err.message = `Rehearsal step "${name}" failed: ${err.message}`;
        throw err;
      }
    },
    summary() {
      return steps.map((s, i) => `${String(i + 1).padStart(2, '0')}. ${s.ok ? 'ok  ' : 'FAIL'} ${s.name}${s.ok ? '' : ` - ${s.error}`}`).join('\n');
    },
  };
}

/** Entries get UUIDs (PostgreSQL does it; the memory DB would use integers). */
export function uuidEntries(db) {
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const builder = baseFrom(name);
    if (name === 'commander_tournament_entries') {
      const insert = builder.insert;
      builder.insert = (value) => insert(Array.isArray(value)
        ? value.map((v) => ({ id: randomUUID(), ...v }))
        : { id: randomUUID(), ...value });
    }
    return builder;
  };
  return db;
}

export function makeCaller(headers) {
  const send = async (handler, { method = 'POST', query, body } = {}, expected = [200, 201]) => {
    const res = await call(handler, { method, query, body, headers });
    const ok = Array.isArray(expected) ? expected.includes(res.statusCode) : res.statusCode === expected;
    expect(ok, `${method} answered ${res.statusCode}: ${JSON.stringify(res.body).slice(0, 400)}`).toBe(true);
    return res.body;
  };
  return send;
}

export const sum = (rows, pick) => rows.reduce((t, r) => t + (Number(pick(r)) || 0), 0);
export const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Stand-ins for public.commander_txn_tournament_rebuy / _addon, written from
 * the live definitions (read 2026-12-14): an idempotency key that was already
 * used replays the first result without charging again; otherwise one
 * buy_in cash row plus the chip/count update, refused for eliminated entries,
 * past the rebuy cap, or a second add-on.
 */
const PLAYING = ['registered', 'seated', 'active'];
/** The first open chair at another table, else at the same one, as commander_claim_open_seat picks with p_avoid_table. */
function reseat(db, entry) {
  const from = entry.table_number ?? entry.metadata?.seat_at_bust?.table ?? null;
  const live = (db.tables.commander_tournament_entries || []).filter((e) => e !== entry && e.tournament_id === entry.tournament_id && PLAYING.includes(e.status));
  const tables = (db.tables.commander_tables || []).filter((t) => t.tournament_id === entry.tournament_id)
    .sort((a, b) => Number(a.table_number === from) - Number(b.table_number === from) || a.table_number - b.table_number);
  for (const t of tables) {
    for (let seat = 1; seat <= (t.max_seats || 9); seat += 1) {
      if (!live.some((e) => e.table_number === t.table_number && e.seat_number === seat)) return { status: 'seated', table_number: t.table_number, seat_number: seat };
    }
  }
  return { status: tables.length ? 'alternate' : 'active', table_number: null, seat_number: null };
}

export function installRebuyAddon(db) {
  const cashRows = () => (db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || []);
  const entryRows = () => db.tables.commander_tournament_entries || [];
  const charge = (a, label) => {
    if (!(Number(a.p_amount) > 0)) return { txn: null };
    const prior = a.p_idempotency_key ? cashRows().find((t) => t.idempotency_key === a.p_idempotency_key) : null;
    if (prior) return { replay: prior };
    const txn = {
      id: (db.nextId = (db.nextId || 1000) + 1), venue_id: a.p_venue_id, tournament_id: a.p_tournament_id,
      player_name: a.p_player_name || 'Unknown', type: 'buy_in', amount: Number(a.p_amount), payment_method: 'cash',
      processed_by: a.p_processed_by || null, notes: `Tournament ${label}: ${a.p_player_name || 'Unknown'} (ID: ${a.p_entry_id})`,
      idempotency_key: a.p_idempotency_key || null, created_at: new Date().toISOString(),
    };
    cashRows().push(txn);
    return { txn };
  };
  const err = (code, message) => ({ data: null, error: { code, message } });

  db.rpcHandlers.commander_txn_tournament_rebuy = (a) => {
    if (!a.p_entry_id || !a.p_tournament_id) return err('22023', 'p_entry_id and p_tournament_id are required');
    if (!(Number(a.p_chips) > 0)) return err('22023', 'p_chips must be positive');
    const entry = entryRows().find((e) => e.id === a.p_entry_id && e.tournament_id === a.p_tournament_id);
    const { txn, replay } = charge(a, 'Rebuy');
    if (replay) return { data: { replayed: true, entry: { ...entry }, transaction: replay }, error: null };
    if (!entry) return err('P0002', 'entry not found');
    if ((Number(entry.rebuy_count) || 0) >= (a.p_max_rebuys ?? 999)) return err('P0001', 'maximum rebuys reached');
    const fee = Number(db.tables.commander_tournaments.find((t) => t.id === a.p_tournament_id).buyin_fee || 0);
    if (txn) txn.rebuy_fee = fee;
    Object.assign(entry, {
      ...reseat(db, entry),
      rebuy_fees: Number(entry.rebuy_fees || 0) + fee,
      current_chips: Number(a.p_chips),
      rebuy_count: (Number(entry.rebuy_count) || 0) + 1,
      finish_position: null,
      metadata: { ...(entry.metadata || {}), last_rebuy_at: new Date().toISOString(), last_rebuy_level: a.p_level ?? 0 },
    });
    return { data: { replayed: false, entry: { ...entry }, transaction: txn }, error: null };
  };

  db.rpcHandlers.commander_txn_tournament_addon = (a) => {
    if (!a.p_entry_id || !a.p_tournament_id) return err('22023', 'p_entry_id and p_tournament_id are required');
    if (!(Number(a.p_chips) > 0)) return err('22023', 'p_chips must be positive');
    const entry = entryRows().find((e) => e.id === a.p_entry_id && e.tournament_id === a.p_tournament_id);
    const { txn, replay } = charge(a, 'Add-on');
    if (replay) return { data: { replayed: true, entry: { ...entry }, transaction: replay }, error: null };
    if (!entry) return err('P0002', 'entry not found');
    if (entry.addon_taken) return err('P0001', 'add-on already taken');
    if (!['active', 'seated'].includes(entry.status)) return err('P0001', `entry must be active (status ${entry.status})`);
    Object.assign(entry, {
      current_chips: (Number(entry.current_chips) || 0) + Number(a.p_chips),
      addon_taken: true,
      metadata: { ...(entry.metadata || {}), addon_at: new Date().toISOString() },
    });
    return { data: { replayed: false, entry: { ...entry }, transaction: txn }, error: null };
  };
  return db;
}

/**
 * The general memory DB ignores ORDER BY. Reports that drain by id
 * (readTournamentRows) need it, so the rehearsal sorts SELECT results by the
 * requested order columns, as PostgreSQL would.
 */
export function honourOrderBy(db) {
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const builder = baseFrom(name);
    const orders = [];
    const baseOrder = builder.order;
    builder.order = (column, options = {}) => { orders.push([column, options]); baseOrder.call(builder, column, options); return builder; };
    const baseThen = builder.then;
    builder.then = (ok, bad) => baseThen.call(builder, (res) => {
      if (res && Array.isArray(res.data) && orders.length) {
        res.data = [...res.data].sort((x, y) => {
          for (const [col, opt] of orders) {
            const a = x?.[col]; const b = y?.[col];
            if (a === b) continue;
            const dir = opt && opt.ascending === false ? -1 : 1;
            if (a == null) return 1;
            if (b == null) return -1;
            return (a < b ? -1 : 1) * dir;
          }
          return 0;
        });
      }
      return ok ? ok(res) : res;
    }, bad);
    return builder;
  };
  return db;
}
