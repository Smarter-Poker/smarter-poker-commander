/**
 * CMD-RPC (2026-12-10): stand-ins for the two Club Arena database functions
 * Commander now writes through, implementing the documented semantics of
 * 20261210071232_commander_desk_value_is_patched_by_key_under_a_row_lock and
 * 20261210071238_commander_tournament_payouts_recheck_the_total_under_a_lock
 * over the in-memory tables. The function body runs synchronously, which is
 * what the row lock / advisory lock gives: nothing else interleaves with it.
 */

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function deskPatch(db, a) {
  const path = a.p_path;
  if (a.p_venue_id === null || a.p_venue_id === undefined) return { ok: false, reason: 'venue_required' };
  if (!Array.isArray(path) || path.length < 1 || path.length > 2 || path.some((k) => !k)) {
    return { ok: false, reason: 'path_must_name_one_or_two_keys' };
  }
  const rows = (db.tables.commander_venue_settings = db.tables.commander_venue_settings || []);
  let row = rows.find((r) => String(r.venue_id) === String(a.p_venue_id));
  const found = Boolean(row);
  const was = row ? row.updated_at ?? null : null;
  if (a.p_expected_updated_at) {
    const same = was !== null && new Date(was).getTime() === new Date(a.p_expected_updated_at).getTime();
    if (!found || !same) return { ok: false, reason: 'desk_changed', updated_at: was };
  }
  if (!row) {
    row = { venue_id: a.p_venue_id, desk_customization: {}, updated_at: null };
    rows.push(row);
  }
  let desk = row.desk_customization && typeof row.desk_customization === 'object' && !Array.isArray(row.desk_customization)
    ? clone(row.desk_customization) : {};
  const value = a.p_value === null || a.p_value === undefined ? null : clone(a.p_value);
  if (path.length === 1) {
    if (value === null) delete desk[path[0]]; else desk[path[0]] = value;
  } else {
    let parent = desk[path[0]];
    parent = parent && typeof parent === 'object' && !Array.isArray(parent) ? parent : {};
    if (value === null) delete parent[path[1]]; else parent[path[1]] = value;
    desk[path[0]] = parent;
  }
  let stamp = Date.now();
  if (was !== null && stamp <= new Date(was).getTime()) stamp = new Date(was).getTime() + 1;
  const stampIso = new Date(stamp).toISOString();
  row.desk_customization = desk;
  row.updated_at = stampIso;
  if (a.p_updated_by) row.updated_by = a.p_updated_by;
  if (Array.isArray(db.writes)) db.writes.push({ table: 'commander_venue_settings', op: 'rpc:fn_commander_desk_patch', payload: a });
  return { ok: true, updated_at: stampIso, created: !found };
}

export function installDeskPatch(db) {
  db.rpcHandlers.fn_commander_desk_patch = (a) => ({ data: deskPatch(db, a), error: null });
  db.rpcHandlers.fn_commander_open_day = (a) => ({ data: openDay(db, a), error: null });
  return db;
}

// Actual transaction/constraint/rollback behavior is qualified separately on
// native PostgreSQL. This stand-in supplies the API's documented RPC result.
export function openDay(db, a) {
  const record = a.p_opening_record;
  if (!record || !a.p_venue_id) return { ok: false, reason: 'invalid_opening' };
  deskPatch(db, { p_venue_id: a.p_venue_id, p_path: ['tc_config', 'last_open_day'], p_value: record, p_updated_by: a.p_updated_by });
  const saved = deskPatch(db, { p_venue_id: a.p_venue_id, p_path: ['tc_config', 'room_status'], p_value: 'open', p_updated_by: a.p_updated_by });
  const row = db.tables.commander_venue_settings.find((r) => String(r.venue_id) === String(a.p_venue_id));
  row.room_open = true;
  return { ok: true, updated_at: saved.updated_at };
}

const UUIDISH = /^[0-9a-zA-Z-]+$/;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function recordPayouts(db, a) {
  const EPS = 0.01;
  const rows = a.p_rows;
  if (!a.p_tournament_id) return { ok: false, reason: 'tournament_required' };
  if (!Array.isArray(rows) || rows.length === 0) return { ok: false, reason: 'rows_required' };
  if (rows.length > 5000) return { ok: false, reason: 'too_many_rows' };
  const bad = rows.find((r) => !r || typeof r !== 'object'
    || !UUIDISH.test(String(r.entry_id || ''))
    || !isNum(r.payout_amount) || r.payout_amount < 0
    || ('payout_position' in r && r.payout_position !== null && !isNum(r.payout_position))
    || ('finish_position' in r && r.finish_position !== null && !isNum(r.finish_position))
    || ('status' in r && !['winner', 'cashed'].includes(r.status)));
  if (bad) return { ok: false, reason: 'invalid_row', row: bad };
  if (new Set(rows.map((r) => String(r.entry_id).toLowerCase())).size !== rows.length) {
    return { ok: false, reason: 'an_entry_is_named_twice' };
  }
  if (!(db.tables.commander_tournaments || []).some((t) => String(t.id) === String(a.p_tournament_id))) {
    return { ok: false, reason: 'tournament_not_found' };
  }
  const entries = (db.tables.commander_tournament_entries || []).filter((e) => String(e.tournament_id) === String(a.p_tournament_id));
  const missing = rows.find((r) => !entries.some((e) => String(e.id) === String(r.entry_id)));
  if (missing) return { ok: false, reason: 'entry_not_in_tournament', entry_id: missing.entry_id };

  const byId = new Map(rows.map((r) => [String(r.entry_id), r]));
  let before = 0;
  let after = 0;
  for (const e of entries) {
    const recorded = e.status !== 'cancelled' ? Math.max(Number(e.payout_amount) || 0, 0) : 0;
    before += recorded;
    const c = byId.get(String(e.id));
    after += c ? c.payout_amount : recorded;
  }
  if (after > before + EPS) {
    if (a.p_ceiling === null || a.p_ceiling === undefined) {
      return { ok: false, reason: 'ceiling_required', recorded_before: before, recorded_total: after };
    }
    if (after > Number(a.p_ceiling) + EPS) {
      return { ok: false, reason: 'payouts_exceed_prize_pool', recorded_before: before, recorded_total: after, ceiling: a.p_ceiling };
    }
  }
  const written = [];
  for (const e of entries) {
    const c = byId.get(String(e.id));
    if (!c) continue;
    e.payout_amount = c.payout_amount;
    if ('payout_position' in c) e.payout_position = c.payout_position === null ? null : Math.round(c.payout_position);
    if ('finish_position' in c) e.finish_position = c.finish_position === null ? null : Math.round(c.finish_position);
    if ('status' in c) e.status = c.status;
    written.push({ ...e });
  }
  db.writes.push({ table: 'commander_tournament_entries', op: 'rpc:fn_commander_record_tournament_payouts', payload: a });
  return { ok: true, recorded_before: before, recorded_total: after, ceiling: a.p_ceiling, entries: written };
}

export function installTournamentPayouts(db) {
  db.rpcHandlers.fn_commander_record_tournament_payouts = (a) => ({ data: recordPayouts(db, a), error: null });
  return db;
}
