/**
 * Cashier Drawers API (2026-12-18)
 * GET  /api/commander/cashier/drawers?venue_id=X
 *        Drawers still open, plus today's closed ones. A cashier sees their own
 *        drawer without its expected cash until it is counted (a blind count);
 *        a manager sees every figure and what is left in the main bank.
 * POST /api/commander/cashier/drawers { venue_id, action, ... }
 *        open   { opening_cash }                          X-Idempotency-Key
 *        move   { drawer_id, direction: add|drop, amount, note }  X-Idempotency-Key
 *        close  { drawer_id, counted_cash, note }
 *        reopen { drawer_id }   back to open while the count is not finished
 *
 * The acting person is the PIN override when there is one. They work their own
 * drawer; a manager may work anyone's. Which cash row belongs to which drawer is
 * decided by the database (migration commander_cashier_drawers), never here.
 *
 * Closing has two steps so no sale slips between them: the drawer is first set
 * to `counting` (the database then gives it no new rows), and only then is its
 * expected cash computed. A close that stopped half way is finished by closing
 * again.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardCageSecondFactor } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, hasRole, CASHIER_ROLES, CASHIER_VIEW_ROLES, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { businessDateKey, businessDayRange } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { resolveServerVarianceThreshold } from '../../../src/lib/commander/accountingPeriodLock';
import { buildCageZReport, openingBankForDay, readSnapshotRows, roundMoney } from '../../../src/lib/commander/cageReport';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { mainBankCash } from '../../../src/lib/commander/cashierDrawers';
import { DRAWER_ROW_COLUMNS, drawerCashNow, readDrawers } from '../../../src/lib/commander/cashierDrawersRead';
import { readCashierIdempotencyKey, resolveVerifiedActor } from '../cashier';
import { isClubJaqkProtectedDemoMutation } from '../../../src/lib/commander/clubJaqkDemo24x7';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CASH = 10000000;
const MAX_NOTE = 300;
export const DRAWER_DENOMINATION_KEYS = Object.freeze(['b100', 'b50', 'b20', 'b10', 'b5', 'b1', 'coins', 'chips']);
const DRAWER_DENOM_KEY_SET = new Set(DRAWER_DENOMINATION_KEYS);

export function parseDrawerDenominations(raw) {
  if (raw === undefined || raw === null) return { ok: true, denominations: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, denominations: null };
  for (const key of Object.keys(raw)) {
    if (!DRAWER_DENOM_KEY_SET.has(key)) return { ok: false, denominations: null };
  }
  const clean = {};
  for (const key of DRAWER_DENOMINATION_KEYS) {
    const val = raw[key];
    if (val === undefined) {
      clean[key] = 0;
      continue;
    }
    if (val === null || val === '' || typeof val === 'boolean' || typeof val === 'object') {
      return { ok: false, denominations: null };
    }
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0 || n > MAX_CASH) {
      return { ok: false, denominations: null };
    }
    clean[key] = roundMoney(n);
  }
  return { ok: true, denominations: clean };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('cashier/drawers'));
  }
  return _supabase;
}

const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });
const cash = (value) => {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= MAX_CASH ? roundMoney(n) : null;
};
const noteOf = (value) => (typeof value === 'string' ? value.trim().slice(0, MAX_NOTE) : '');

/** What one viewer may see of one drawer. */
function present(drawer, { manager, viewerId }) {
  const mine = String(drawer.staff_id) === String(viewerId);
  const closed = drawer.status === 'closed';
  return {
    id: drawer.id, staff_id: drawer.staff_id, staff_name: drawer.staff_name, status: drawer.status, mine,
    business_date: drawer.business_date, opened_at: drawer.opened_at, closed_at: drawer.closed_at || null,
    ...(manager || mine ? {
      opening_cash: Number(drawer.opening_cash), moves: drawer.moves_now ?? null,
      expected_cash: closed ? Number(drawer.expected_cash) : (manager ? drawer.expected_cash_now : null),
      counted_cash: closed ? Number(drawer.counted_cash) : null,
      variance: closed ? Number(drawer.variance) : null,
      variance_note: drawer.variance_note || null,
    } : {}),
  };
}

async function context(db, venueId) {
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(db, venueId);
  const today = businessDateKey(new Date(), timeZone, rolloverHour);
  return { today, range: businessDayRange(today, timeZone, rolloverHour) };
}

async function handleGet(req, res, staff, venueId) {
  const db = getSupabase();
  const { today, range } = await context(db, venueId);
  const manager = hasRole(staff, MANAGER_ROLES);
  const drawers = await readDrawers(db, venueId, today);
  let room = null;
  if (manager && drawers.length) {
    const [rows, settings] = await Promise.all([
      readSnapshotRows(() => db.from('commander_cash_transactions').select(DRAWER_ROW_COLUMNS)
        .eq('venue_id', venueId).gte('created_at', range.start).lt('created_at', range.end)),
      db.from('commander_venue_settings').select('desk_customization').eq('venue_id', venueId).maybeSingle(),
    ]);
    if (settings.error) throw settings.error;
    const bank = openingBankForDay(settings.data, today);
    const expected = buildCageZReport(rows, bank ?? 0).expected_cash_drawer;
    room = { opening_bank: bank, expected_cash: expected, main_bank: mainBankCash({ roomExpected: expected, businessDate: today, drawers }) };
  }
  return res.status(200).json({
    success: true,
    data: { business_date: today, can_manage: manager, drawers: drawers.map((d) => present(d, { manager, viewerId: staff.id })), room },
  });
}

async function openDrawer(req, res, { db, venueId, actor }) {
  const opening = cash(req.body?.opening_cash);
  if (opening === null) return refuse(res, 400, 'INVALID_AMOUNT', 'Enter The Opening Cash In The Drawer');
  const denomRes = parseDrawerDenominations(req.body?.denominations);
  if (!denomRes.ok) return refuse(res, 400, 'INVALID_DENOMINATIONS', 'Enter Valid Non-Negative Denomination Counts');
  const { denominations } = denomRes;
  const key = readCashierIdempotencyKey(req);
  if (!key) return refuse(res, 400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency Key Is Required');
  const stored = `drawer:${venueId}:${key}`;
  const { today } = await context(db, venueId);
  const { data, error } = await db.from('commander_cashier_drawers').insert({
    venue_id: venueId, business_date: today, staff_id: actor.id, staff_name: actor.display_name || 'Staff',
    opening_cash: opening, opened_by: actor.id, idempotency_key: stored,
  }).select('*').maybeSingle();
  if (error && String(error.code) === '23505') {
    const { data: held, error: heldErr } = await db.from('commander_cashier_drawers').select('*')
      .eq('venue_id', venueId).eq('staff_id', actor.id).neq('status', 'closed').maybeSingle();
    if (heldErr) throw heldErr;
    if (held && held.idempotency_key === stored) {
      return res.status(200).json({
        success: true, replayed: true,
        data: { drawer_id: held.id, ...(denominations ? { denominations } : {}) },
      });
    }
    return refuse(res, 409, 'DRAWER_ALREADY_OPEN', 'This Cashier Already Has A Drawer Open. Close It First');
  }
  if (error) throw error;
  await logAction({ action: 'cashier_drawer_open', category: 'cashier' }, {
    venueId, staffId: actor.id, targetId: data.id, targetType: 'commander_cashier_drawers', targetName: data.staff_name,
    metadata: { opening_cash: opening, ...(denominations ? { denominations } : {}) }, req,
  });
  return res.status(201).json({
    success: true,
    data: { drawer_id: data.id, ...(denominations ? { denominations } : {}) },
  });
}

async function moveCash(req, res, { db, venueId, actor, drawer }) {
  const amount = cash(req.body?.amount);
  const direction = req.body?.direction;
  if (!amount || !['add', 'drop'].includes(direction)) return refuse(res, 400, 'INVALID_AMOUNT', 'Enter An Amount Above Zero');
  const key = readCashierIdempotencyKey(req);
  if (!key) return refuse(res, 400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency Key Is Required');
  const row = { drawer_id: drawer.id, venue_id: venueId, amount: direction === 'add' ? amount : -amount, note: noteOf(req.body?.note) || null, staff_id: actor.id, idempotency_key: `drawer_move:${venueId}:${key}` };
  const { error } = await db.from('commander_cashier_drawer_moves').insert(row);
  if (error && String(error.code) === '23505') {
    const { data: before, error: beforeErr } = await db.from('commander_cashier_drawer_moves').select('drawer_id, amount').eq('idempotency_key', row.idempotency_key).maybeSingle();
    if (beforeErr) throw beforeErr;
    if (before && before.drawer_id === row.drawer_id && Number(before.amount) === row.amount) return res.status(200).json({ success: true, replayed: true, data: { drawer_id: drawer.id } });
    return refuse(res, 409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency Key Was Already Used For A Different Move');
  }
  if (error && String(error.code) === '55000') return refuse(res, 409, 'DRAWER_NOT_OPEN', 'This Drawer Is Not Open');
  if (error) throw error;
  await logAction({ action: direction === 'add' ? 'cashier_drawer_add' : 'cashier_drawer_drop', category: 'cashier' }, { venueId, staffId: actor.id, targetId: drawer.id, targetType: 'commander_cashier_drawers', targetName: drawer.staff_name, metadata: { amount, note: row.note }, req });
  return res.status(201).json({ success: true, data: { drawer_id: drawer.id } });
}

const closedAnswer = (drawer, replayed, denominations = null) => ({
  success: true, ...(replayed ? { replayed: true } : {}),
  data: {
    drawer_id: drawer.id, staff_name: drawer.staff_name,
    expected_cash: Number(drawer.expected_cash), counted_cash: Number(drawer.counted_cash), variance: Number(drawer.variance),
    ...(denominations ? { denominations } : {}),
  },
});

async function closeDrawer(req, res, { db, venueId, actor, drawer }) {
  const counted = cash(req.body?.counted_cash);
  if (counted === null) return refuse(res, 400, 'INVALID_AMOUNT', 'Enter The Cash Counted In The Drawer');
  const denomRes = parseDrawerDenominations(req.body?.denominations);
  if (!denomRes.ok) return refuse(res, 400, 'INVALID_DENOMINATIONS', 'Enter Valid Non-Negative Denomination Counts');
  const { denominations } = denomRes;
  if (drawer.status === 'closed') {
    return Number(drawer.counted_cash) === counted ? res.status(200).json(closedAnswer(drawer, true, denominations))
      : refuse(res, 409, 'DRAWER_CLOSED', 'This Drawer Is Already Closed');
  }
  if (drawer.status === 'open') {
    const { error } = await db.from('commander_cashier_drawers').update({ status: 'counting' }).eq('id', drawer.id).eq('status', 'open');
    if (error) throw error;
  }
  const [{ expected }, settings] = await Promise.all([
    drawerCashNow(db, drawer),
    db.from('commander_venue_settings').select('*').eq('venue_id', venueId).maybeSingle(),
  ]);
  if (settings.error) throw settings.error;
  const variance = roundMoney(counted - expected);
  const note = noteOf(req.body?.note);
  // The count is blind: a mismatch is said, its size is not, until it is explained.
  if (Math.abs(variance) > resolveServerVarianceThreshold(settings.data) && !note) {
    return refuse(res, 409, 'VARIANCE_NOTE_REQUIRED', 'The Count Does Not Match. Count Again, Or Add A Note To Close It');
  }
  const { data, error } = await db.from('commander_cashier_drawers').update({
    status: 'closed', expected_cash: expected, counted_cash: counted, variance, variance_note: note || null, closed_by: actor.id, closed_at: new Date().toISOString(),
  }).eq('id', drawer.id).eq('status', 'counting').select('*').maybeSingle();
  if (error) throw error;
  if (!data) return refuse(res, 409, 'DRAWER_CHANGED', 'This Drawer Was Changed By Someone Else. Refresh And Try Again');
  await logAction({ action: 'cashier_drawer_close', category: 'cashier' }, {
    venueId, staffId: actor.id, targetId: drawer.id, targetType: 'commander_cashier_drawers', targetName: drawer.staff_name,
    metadata: { expected_cash: expected, counted_cash: counted, variance, note: note || null, ...(denominations ? { denominations } : {}) }, req,
  });
  return res.status(200).json(closedAnswer(data, false, denominations));
}

async function reopenDrawer(req, res, { db, drawer }) {
  const { data, error } = await db.from('commander_cashier_drawers').update({ status: 'open' }).eq('id', drawer.id).eq('status', 'counting').select('id').maybeSingle();
  if (error) throw error;
  if (!data) return refuse(res, 409, 'DRAWER_CHANGED', 'Only A Drawer Being Counted Can Go Back To Open');
  return res.status(200).json({ success: true, data: { drawer_id: data.id } });
}

const ACTIONS = { move: moveCash, close: closeDrawer, reopen: reopenDrawer };

// Auth: STAFF - any verified staff session in its own venue; cage roles to act, own drawer unless a manager.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return undefined;
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    const venueId = Number((req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id);
    if (!Number.isInteger(venueId)) return refuse(res, 400, 'VALIDATION_ERROR', 'Venue ID Required');
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Cashier Drawers')) return undefined;
    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Cashier Drawers')) return undefined;
      return await handleGet(req, res, staff, venueId);
    }
    if (req.method !== 'POST') return refuse(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');

    const resolved = await resolveVerifiedActor(req, staff);
    if (resolved.error) return refuse(res, resolved.error.status, 'STAFF_OVERRIDE_REFUSED', resolved.error.message);
    const actor = resolved.staff;
    if (!(await guardCageSecondFactor(req, res, actor))) return undefined;
    if (denyUnlessRole(res, actor, CASHIER_ROLES, 'Cashier Drawers')) return undefined;
    const db = getSupabase();
    const action = req.body?.action;
    if (
      action === 'close'
      && (isClubJaqkProtectedDemoMutation(req, actor, venueId)
        || isClubJaqkProtectedDemoMutation(req, staff, venueId))
    ) {
      return res.status(403).json({
        success: false,
        code: 'DEMO_PROTECTED',
        demo_protected: true,
        error: {
          code: 'DEMO_PROTECTED',
          message: 'Closing The Shared 24/7 Sample Cage Drawer Is Disabled In Demo Mode.',
        },
      });
    }
    if (action === 'open') return await openDrawer(req, res, { db, venueId, actor });
    if (!Object.hasOwn(ACTIONS, String(action))) return refuse(res, 400, 'VALIDATION_ERROR', 'Unknown Drawer Action');
    const drawerId = String(req.body?.drawer_id || '');
    if (!UUID_RE.test(drawerId)) return refuse(res, 400, 'VALIDATION_ERROR', 'Drawer ID Required');
    const { data: drawer, error } = await db.from('commander_cashier_drawers').select('*').eq('id', drawerId).eq('venue_id', venueId).maybeSingle();
    if (error) throw error;
    if (!drawer) return refuse(res, 404, 'NOT_FOUND', 'Drawer Not Found In This Room');
    if (String(drawer.staff_id) !== String(actor.id) && !hasRole(actor, MANAGER_ROLES)) {
      return refuse(res, 403, 'NOT_YOUR_DRAWER', 'Only This Cashier Or A Manager Can Work This Drawer');
    }
    return await ACTIONS[action](req, res, { db, venueId, actor, drawer });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* the answer below still goes out */ }
    console.error('[cashier/drawers]', err?.message || err);
    if (!res.headersSent) return refuse(res, 500, 'SERVER_ERROR', 'The Drawer Could Not Be Updated. Try Again');
    return undefined;
  }
}
