// @ts-check
/** Reading per-cashier drawers with their rows and bank moves (server only, 2026-12-18). */
import { readSnapshotRows } from './cageReport';
import { drawerExpectedCash, drawerMovesTotal } from './cashierDrawers';

export const DRAWER_ROW_COLUMNS = 'id, type, amount, payment_method, notes, voided_at, created_at, drawer_id, void_drawer_id';

/**
 * @param {any} db
 * @param {any} drawer
 */
export async function drawerCashNow(db, drawer) {
  /** @param {string} column */
  const rows = (column) => readSnapshotRows(() => db.from('commander_cash_transactions').select(DRAWER_ROW_COLUMNS).eq(column, drawer.id));
  const [home, back, movesRes] = await Promise.all([
    rows('drawer_id'), rows('void_drawer_id'),
    readSnapshotRows(() => db.from('commander_cashier_drawer_moves').select('id, amount').eq('drawer_id', drawer.id)),
  ]);
  const byId = new Map([...home, ...back].map((row) => [row.id, row]));
  return { expected: drawerExpectedCash(drawer, [...byId.values()], movesRes), moves: drawerMovesTotal(movesRes) };
}

/**
 * Drawers still open in the room, and the business day's closed ones.
 * @param {any} db
 * @param {any} venueId
 * @param {string} today
 */
export async function readDrawers(db, venueId, today) {
  const { data, error } = await db.from('commander_cashier_drawers').select('*')
    .eq('venue_id', venueId).or(`status.neq.closed,business_date.eq.${today}`)
    .order('opened_at', { ascending: true }).limit(200);
  if (error) throw error;
  return Promise.all((data || []).map(async (/** @type {any} */ drawer) => {
    if (drawer.status === 'closed') return drawer;
    const now = await drawerCashNow(db, drawer);
    return { ...drawer, expected_cash_now: now.expected, moves_now: now.moves };
  }));
}

/**
 * The nightly check: every drawer closed on the day still adds up from its own
 * rows and moves. A finding means a row was changed outside the cage's routes.
 * @param {any} db
 * @param {any} venueId
 * @param {string} dayKey
 */
export async function drawerRecordFindings(db, venueId, dayKey) {
  const { data, error } = await db.from('commander_cashier_drawers').select('*')
    .eq('venue_id', venueId).eq('business_date', dayKey).eq('status', 'closed').limit(200);
  if (error) throw error;
  const findings = [];
  for (const drawer of data || []) {
    const { expected } = await drawerCashNow(db, drawer);
    if (Math.abs(Math.round(expected * 100) - Math.round(Number(drawer.expected_cash) * 100)) > 1) {
      findings.push({ drawer_id: drawer.id, staff_name: drawer.staff_name, recorded: Number(drawer.expected_cash), recomputed: expected });
    }
  }
  return findings;
}
