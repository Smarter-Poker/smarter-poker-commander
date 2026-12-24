/** Cashier drawers of the practice room: opening cash, bank moves and the blind count. */
import { roundMoney } from '../cageReport';
import { drawerExpectedCash, drawerMovesTotal } from '../cashierDrawers';
import { amountOf, ok, refuseCoded } from './answers';

export function drawerDesk(room) {
  const { drawers, moves, ledger, cashier, today, at, newId, keyOf, finish } = room;
  const drawerMoves = (d) => moves.filter((m) => m.drawer_id === d.id);
  const drawerCash = (d) => drawerExpectedCash(d, ledger, drawerMoves(d));
  const cashOf = (value) => { const n = amountOf(value); return Number.isFinite(n) && n >= 0 && n <= 10000000 ? roundMoney(n) : null; };

  function readDrawers() {
    return ok({
      // The terminal is a cashier, so the count is blind: expected cash only after closing.
      business_date: today, can_manage: false, room: null,
      drawers: drawers.map((d) => ({
        id: d.id, staff_id: d.staff_id, staff_name: d.staff_name, status: d.status, mine: true, business_date: today, opened_at: d.opened_at, closed_at: d.closed_at,
        opening_cash: d.opening_cash, moves: d.status === 'closed' ? null : drawerMovesTotal(drawerMoves(d)), expected_cash: d.expected_cash, counted_cash: d.counted_cash, variance: d.variance, variance_note: d.variance_note,
      })),
    });
  }

  function workDrawer(body, headers) {
    const key = keyOf(headers);
    const { action } = body;
    if (action === 'open') {
      const opening = cashOf(body.opening_cash);
      if (opening === null) return refuseCoded(400, 'INVALID_AMOUNT', 'Enter The Opening Cash In The Drawer');
      if (!key) return refuseCoded(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency Key Is Required');
      const held = drawers.find((d) => d.status !== 'closed');
      if (held) return held.key === key ? ok({ drawer_id: held.id }, { replayed: true }) : refuseCoded(409, 'DRAWER_ALREADY_OPEN', 'This Cashier Already Has A Drawer Open. Close It First');
      const d = { id: newId(), key, staff_id: cashier.id, staff_name: cashier.display_name, status: 'open', opening_cash: opening, opened_at: at(), closed_at: null, expected_cash: null, counted_cash: null, variance: null, variance_note: null };
      drawers.push(d);
      finish();
      return ok({ drawer_id: d.id }, {}, 201);
    }
    if (!['move', 'close', 'reopen'].includes(action)) return refuseCoded(400, 'VALIDATION_ERROR', 'Unknown Drawer Action');
    const d = drawers.find((x) => x.id === body.drawer_id);
    if (!d) return refuseCoded(404, 'NOT_FOUND', 'Drawer Not Found In This Room');
    if (action === 'move') {
      const amount = cashOf(body.amount);
      if (!amount || !['add', 'drop'].includes(body.direction)) return refuseCoded(400, 'INVALID_AMOUNT', 'Enter An Amount Above Zero');
      if (!key) return refuseCoded(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency Key Is Required');
      const signed = body.direction === 'add' ? amount : -amount;
      const before = moves.find((m) => m.key === key);
      if (before) return before.drawer_id === d.id && before.amount === signed ? ok({ drawer_id: d.id }, { replayed: true }) : refuseCoded(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency Key Was Already Used For A Different Move');
      if (d.status !== 'open') return refuseCoded(409, 'DRAWER_NOT_OPEN', 'This Drawer Is Not Open');
      moves.push({ key, drawer_id: d.id, amount: signed });
      finish();
      return ok({ drawer_id: d.id }, {}, 201);
    }
    if (action === 'reopen') {
      if (d.status !== 'counting') return refuseCoded(409, 'DRAWER_CHANGED', 'Only A Drawer Being Counted Can Go Back To Open');
      d.status = 'open';
      return ok({ drawer_id: d.id });
    }
    const counted = cashOf(body.counted_cash);
    if (counted === null) return refuseCoded(400, 'INVALID_AMOUNT', 'Enter The Cash Counted In The Drawer');
    const closed = (extra) => ok({ drawer_id: d.id, staff_name: d.staff_name, expected_cash: d.expected_cash, counted_cash: d.counted_cash, variance: d.variance }, extra);
    if (d.status === 'closed') return d.counted_cash === counted ? closed({ replayed: true }) : refuseCoded(409, 'DRAWER_CLOSED', 'This Drawer Is Already Closed');
    d.status = 'counting';
    const expected = drawerCash(d);
    const note = String(body.note || '').trim();
    if (counted !== expected && !note) return refuseCoded(409, 'VARIANCE_NOTE_REQUIRED', 'The Count Does Not Match. Count Again, Or Add A Note To Close It');
    Object.assign(d, { status: 'closed', closed_at: at(), expected_cash: expected, counted_cash: counted, variance: roundMoney(counted - expected), variance_note: note || null });
    finish('drawer');
    return closed();
  }

  return { readDrawers, workDrawer, drawerCash };
}
