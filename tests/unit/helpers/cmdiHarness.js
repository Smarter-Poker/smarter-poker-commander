/**
 * CMD-I (2026-12-10) handler-test helpers.
 *
 * `routePath(rel)` resolves a route from the working tree or, with CMDI_PRE
 * set to a copy of the tree as it stood before this lane
 * (`git archive <base> pages src vendor package.json`), from that copy: that
 * is how each cmdi test was shown to fail on the old route.
 *
 * `resetCmdi(seed, unique)` is the CMD-H database plus unique indexes: an
 * insert that repeats the named columns of an existing row is refused with
 * 23505, as Postgres refuses it.
 */
import { resetCmdh } from './cmdhHarness';
import { harness } from './w2cHarness';

export function routePath(rel) {
  const base = process.env.CMDI_PRE;
  return base ? `${base}/${rel}` : `../../${rel}`;
}

export function resetCmdi(seed = {}, unique = {}) {
  const db = resetCmdh(seed);
  db.uniqueKeys = { ...(db.uniqueKeys || {}), ...unique };
  // `.filter('metadata->>key', 'eq', value)` as PostgREST reads a JSON path.
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const jsonFilters = [];
    b.filter = (path, op, value) => {
      const m = /^(\w+)->>(\w+)$/.exec(String(path));
      if (m && op === 'eq') jsonFilters.push((row) => row && row[m[1]] && String(row[m[1]][m[2]]) === String(value));
      return b;
    };
    const keep = (res) => (res && Array.isArray(res.data) && jsonFilters.length
      ? { ...res, data: res.data.filter((r) => jsonFilters.every((f) => f(r))) }
      : res);
    const baseThen = b.then;
    b.then = (ok, bad) => baseThen.call(b, (res) => ok(keep(res)), bad);
    return b;
  };
  return db;
}

export { harness };

/**
 * commander_txn_award_comp as the database implements it (2026-12-10 catalog
 * read): the log row is inserted first under a unique idempotency_key; a
 * repeat key returns { replayed: true } and moves nothing; otherwise the
 * member's balances move by the deltas (P0001 when the comp balance would go
 * below zero).
 */
export function installCompLedger(db) {
  db.tables.commander_member_comp_log = db.tables.commander_member_comp_log || [];
  db.rpcHandlers.commander_txn_award_comp = (a) => {
    const log = db.tables.commander_member_comp_log;
    if (a.p_idempotency_key && log.some((r) => r.idempotency_key === a.p_idempotency_key)) {
      const member = (db.tables.commander_members || []).find((m) => String(m.id) === String(a.p_member_id));
      return { data: { replayed: true, member: member ? { ...member } : null }, error: null };
    }
    const member = (db.tables.commander_members || []).find((m) => String(m.id) === String(a.p_member_id));
    if (!member) return { data: null, error: { code: 'P0002', message: 'member not found' } };
    const nextComp = (Number(member.comp_balance) || 0) + (Number(a.p_comp_delta) || 0);
    if (nextComp < 0) return { data: null, error: { code: 'P0001', message: 'insufficient comp balance' } };
    log.push({ id: `cl-${db.nextId++}`, venue_id: a.p_venue_id, member_id: a.p_member_id, amount: a.p_log_amount, type: a.p_type, idempotency_key: a.p_idempotency_key || null });
    member.comp_balance = Math.round(nextComp * 100) / 100;
    member.comp_lifetime_earned = Math.round(((Number(member.comp_lifetime_earned) || 0) + (Number(a.p_earned_delta) || 0)) * 100) / 100;
    return { data: { replayed: false, member: { ...member } }, error: null };
  };
}
