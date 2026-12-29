// @ts-check
/**
 * Per-cashier drawers: the arithmetic (2026-12-18). Pure: no database, no React.
 *
 * Cash moves by the ledger's one rule (rawLedgerDrawer): paid in cash in,
 * paid in cash out, promotions paid in cash out. A row belongs to the drawer
 * the database tied it to (drawer_id; NULL is the room's main bank). A void is
 * the same cash going back, through void_drawer_id.
 *
 * Every row's effect lands exactly once, so for any set of rows
 *   sum of every drawer's net + the main bank's net = the room's net.
 */
import { classifyCashTxType, roundMoney } from './cageReport';
import { rawLedgerDrawer } from './cageReconciliationCheck';

const net = (rows) => rawLedgerDrawer(rows.map((row) => ({ ...row, voided_at: null })), 0, classifyCashTxType);

/** Net cash the rows put into one drawer. `drawerId` null is the main bank. */
export function drawerNetCash(rows, drawerId) {
  const taken = []; const returned = [];
  for (const row of rows || []) {
    const home = (row.drawer_id ?? null) === drawerId;
    const back = Boolean(row.voided_at) && (row.void_drawer_id ?? null) === drawerId;
    if (home && !back) taken.push(row);
    else if (back && !home) returned.push(row);
  }
  return roundMoney(net(taken) - net(returned));
}

export function drawerMovesTotal(moves) {
  return roundMoney((moves || []).reduce((sum, move) => sum + (Number(move.amount) || 0), 0));
}

/** What the drawer should hold: opening cash, its own rows, and bank moves. */
export function drawerExpectedCash(drawer, rows, moves) {
  return roundMoney(Number(drawer.opening_cash) + drawerNetCash(rows, drawer.id) + drawerMovesTotal(moves));
}

/**
 * What is left in the main bank: the room's expected cash, less what the
 * drawers hold, plus what closed drawers were over or short. Null when a drawer
 * from another business day is still open: its cash is not this day's.
 */
export function mainBankCash({ roomExpected, businessDate, drawers }) {
  const active = drawers.filter((d) => d.status !== 'closed');
  if (active.some((d) => d.business_date !== businessDate)) return null;
  const held = active.reduce((sum, d) => sum + Number(d.expected_cash_now || 0), 0);
  const variance = drawers.filter((d) => d.status === 'closed' && d.business_date === businessDate)
    .reduce((sum, d) => sum + Number(d.variance || 0), 0);
  return roundMoney(roomExpected - held + variance);
}
