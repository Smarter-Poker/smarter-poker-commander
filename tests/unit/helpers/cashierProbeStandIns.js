/**
 * Database stand-ins for the cashier probe's rebuy, add-on and seeding
 * adoption checks (src/lib/probe/cashierProbeCharges.mjs and
 * cashierProbeAdoption.mjs, 2026-12-22), written from the live definitions:
 *   - commander_txn_tournament_rebuy / _addon as migration
 *     20261218024235_commander_cash_rows_carry_member.sql defines them: a paid
 *     charge writes one buy_in cash row whose note leads with the member tag
 *     (commander_member_cash_tag on the entry's member), a key already used
 *     answers the original row with replayed true, a rebuy puts the entry in
 *     play in a new chair (status active when the event has no tables, as the sandbox has none), an add-on needs an entry in play and is one-time;
 *   - commander_adopt_live_entry as migration
 *     20261218160712_commander_seeding_adopts_live_entry.sql defines it.
 * The real functions run on PostgreSQL in tests/postgres/cashierProbe.test.js.
 */
import crypto from 'node:crypto';

const LIVE = ['registered', 'seated', 'active', 'bagged', 'alternate'];

export function installAdoptLiveEntry(db, fail = {}) {
  db.rpcHandlers.commander_adopt_live_entry = (a) => {
    if (fail.adoptError) return { data: null, error: { message: 'function commander_adopt_live_entry does not exist' } };
    const entries = (db.tables.commander_tournament_entries = db.tables.commander_tournament_entries || []);
    if (fail.adoptInserts) {
      // A seeder that inserts blind: the two-seat defect the migration removed.
      const row = { id: crypto.randomUUID(), tournament_id: a.p_tournament_id, status: 'registered', metadata: { member_id: a.p_member_id, ...(a.p_markers || {}) } };
      entries.push(row);
      return { data: { entry_id: row.id, in_play: false, previous_status: 'registered' }, error: null };
    }
    const member = String(a.p_member_id ?? '').trim() || null;
    const hits = entries
      .filter((e) => e.tournament_id === a.p_tournament_id && LIVE.includes(e.status)
        && ((a.p_player_id && e.player_id === a.p_player_id) || (member && e.metadata?.member_id === member)))
      .sort((x, y) => Number(Boolean(a.p_player_id && y.player_id === a.p_player_id)) - Number(Boolean(a.p_player_id && x.player_id === a.p_player_id))
        || String(x.id).localeCompare(String(y.id)));
    const e = hits[0];
    if (!e) return { data: null, error: null };
    const previous = e.status;
    const ready = ['registered', 'alternate'].includes(previous);
    e.metadata = { ...(e.metadata || {}), ...(a.p_markers || {}), adopted_by_seeding_at: new Date().toISOString(), adopted_from_status: previous };
    if (ready && a.p_chips != null) e.current_chips = a.p_chips;
    if (ready && a.p_table != null) e.table_number = a.p_table;
    if (ready && a.p_seat != null) e.seat_number = a.p_seat;
    if (ready && a.p_chips != null) e.status = 'seated';
    if (fail.adoptSeats) Object.assign(e, { status: 'seated', table_number: 1, seat_number: 1 });
    return { data: { entry_id: fail.adoptWrongId ? '99999999-9999-4999-8999-999999999999' : e.id, in_play: !ready, previous_status: previous }, error: null };
  };
  return db;
}

export function installTaggedRebuyAddon(db) {
  const cash = () => (db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || []);
  const entries = () => db.tables.commander_tournament_entries || [];
  const err = (code, message) => ({ data: null, error: { code, message } });
  const tagOf = (a, entry) => db.rpcHandlers.commander_member_cash_tag({ p_venue_id: a.p_venue_id, p_member_id: entry?.metadata?.member_id ?? null, p_player_id: entry?.player_id ?? null }).data || '';
  const priorCharge = (a) => (Number(a.p_amount) > 0 && a.p_idempotency_key
    ? cash().find((t) => t.idempotency_key === a.p_idempotency_key) || null : null);
  const charge = (a, label, entry) => {
    if (!(Number(a.p_amount) > 0)) return null;
    const tag = tagOf(a, entry);
    const txn = {
      id: crypto.randomUUID(), venue_id: a.p_venue_id, tournament_id: a.p_tournament_id, player_name: a.p_player_name || 'Unknown',
      type: 'buy_in', amount: Number(a.p_amount), payment_method: 'cash', processed_by: a.p_processed_by || null,
      notes: `${tag ? `${tag} ` : ''}Tournament ${label}: ${a.p_player_name || 'Unknown'} (ID: ${a.p_entry_id})`,
      idempotency_key: a.p_idempotency_key || null, voided_at: null, created_at: new Date().toISOString(),
    };
    cash().push(txn);
    return txn;
  };
  db.rpcHandlers.commander_txn_tournament_rebuy = (a) => {
    const entry = entries().find((e) => e.id === a.p_entry_id && e.tournament_id === a.p_tournament_id);
    const replay = priorCharge(a);
    if (replay) return { data: { replayed: true, entry: { ...entry }, transaction: replay }, error: null };
    // One transaction in the database: a refusal leaves no cash row.
    if (!entry) return err('P0002', 'entry not found');
    if ((Number(entry.rebuy_count) || 0) >= (a.p_max_rebuys ?? 999)) return err('P0001', 'maximum rebuys reached');
    const txn = charge(a, 'Rebuy', entry);
    const from = { status: entry.status, current_chips: entry.current_chips, table_number: entry.table_number ?? null, seat_number: entry.seat_number ?? null };
    Object.assign(entry, {
      current_chips: Number(a.p_chips), rebuy_count: (Number(entry.rebuy_count) || 0) + 1, status: 'active', table_number: null, seat_number: null,
      metadata: { ...(entry.metadata || {}), last_rebuy_at: new Date().toISOString(), last_rebuy_level: a.p_level ?? 0, rebuy_from: from },
    });
    return { data: { replayed: false, entry: { ...entry }, transaction: txn || null }, error: null };
  };
  db.rpcHandlers.commander_txn_tournament_addon = (a) => {
    const entry = entries().find((e) => e.id === a.p_entry_id && e.tournament_id === a.p_tournament_id);
    const replay = priorCharge(a);
    if (replay) return { data: { replayed: true, entry: { ...entry }, transaction: replay }, error: null };
    if (!entry) return err('P0002', 'entry not found');
    if (entry.addon_taken) return err('P0001', 'add-on already taken');
    if (!['active', 'seated'].includes(entry.status)) return err('P0001', `entry must be active (status ${entry.status})`);
    const txn = charge(a, 'Add-on', entry);
    Object.assign(entry, { current_chips: (Number(entry.current_chips) || 0) + Number(a.p_chips), addon_taken: true, metadata: { ...(entry.metadata || {}), addon_at: new Date().toISOString(), addon_chips: Number(a.p_chips) } });
    return { data: { replayed: false, entry: { ...entry }, transaction: txn || null }, error: null };
  };
  // commander_void_tournament_charge: the money, and the entry as that charge found it.
  db.rpcHandlers.commander_void_tournament_charge = (a) => {
    const row = cash().find((t) => t.id === a.p_tx && t.venue_id === a.p_venue);
    if (!row) return err('P0002', 'Transaction Not Found');
    if (row.voided_at) return err('P0409', 'Transaction Already Voided');
    const kind = /Tournament Rebuy:/.test(row.notes) ? 'rebuy' : 'addon';
    const entry = entries().find((e) => row.notes.includes(`(ID: ${e.id})`));
    Object.assign(row, { voided_at: new Date().toISOString(), void_reason: a.p_reason, voided_by: a.p_actor });
    if (entry && kind === 'addon') Object.assign(entry, { addon_taken: false, current_chips: Math.max(0, entry.current_chips - (entry.metadata?.addon_chips || 0)) });
    else if (entry?.metadata?.rebuy_from) Object.assign(entry, entry.metadata.rebuy_from, { rebuy_count: Math.max(0, entry.rebuy_count - 1) });
    return { data: { transaction: { ...row }, entry: entry ? { ...entry } : null, kind, undone: Boolean(entry) }, error: null };
  };
  return db;
}
