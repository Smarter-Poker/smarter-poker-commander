/**
 * Server checks for a Cage Down slip row (2026-12-22), run by the cashier POST
 * (pages/api/cashier.js handlePost, operation 'cage_down') before it writes.
 *
 * Closed days. The cage's own guard (closedDayGuard.refuseIfDayClosed) looks
 * at TODAY's business day and fails open on a lookup error, so the cage keeps
 * working through a database hiccup. A slip row is written into the business
 * day it HAPPENED in, which may be an earlier day, so here:
 *  - the day is the one the slip time falls in (venue time zone and rollover);
 *  - a filed close for an earlier day refuses (reopening only applies to
 *    today, exactly as voids of a closed day's row are refused);
 *  - a filed close for today refuses unless the owner reopened the room;
 *  - a lookup error refuses (503): a backdated write into a day whose close
 *    state is unknown could change a filed Z-report silently.
 *
 * Drawers. The database assigns every new ledger row to the open drawer of
 * processed_by (trigger commander_cash_drawer_assign), and it cannot be told
 * which drawer a paper row went through. A slip row entered by a manager who
 * holds an open drawer would silently change that drawer's expected cash, so
 * it is refused; with no open drawer the row lands in the main bank, where
 * the cage-down cash was reconciled.
 */
import { businessDateKey } from '../businessDate';
import { fetchVenueBusinessContext } from '../venueTimeZone';
import { readCageDownEntry } from './cageDownSlip';

export const CAGE_DOWN_DAY_CLOSED_MESSAGE = 'The Business Day This Slip Row Belongs To Is Closed - Reopen That Day With The Owner PIN Before Entering It';
export const CAGE_DOWN_DRAWER_OPEN_MESSAGE = 'You Have An Open Cash Drawer - Close It Or Enter Slips From A Manager Session Without An Open Drawer, So Slip Rows Land In The Main Bank';

/** { state: 'open' | 'closed' | 'unknown', dayKey } for the business day of `occurredAtIso`. */
export async function cageDownDayState(supabase, venueId, occurredAtIso, nowMs = Date.now()) {
  let dayKey = null;
  try {
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    dayKey = businessDateKey(new Date(occurredAtIso), timeZone, rolloverHour);
    const todayKey = businessDateKey(new Date(nowMs), timeZone, rolloverHour);
    const { data: closeRow, error } = await supabase
      .from('commander_day_closes').select('id').eq('venue_id', venueId).eq('close_date', dayKey).maybeSingle();
    if (error) return { state: 'unknown', dayKey };
    if (!closeRow) return { state: 'open', dayKey };
    if (dayKey !== todayKey) return { state: 'closed', dayKey };
    const { data: settings, error: settingsErr } = await supabase
      .from('commander_venue_settings').select('room_open').eq('venue_id', venueId).maybeSingle();
    if (settingsErr) return { state: 'unknown', dayKey };
    return { state: settings?.room_open === true ? 'open' : 'closed', dayKey };
  } catch (err) {
    console.error('[cashier/cage-down] day state lookup failed:', err?.message || err);
    return { state: 'unknown', dayKey };
  }
}

/** Writes the refusal and returns true when the slip row must not be written. */
export async function refuseCageDownWrite(supabase, res, { venueId, occurredAt, actorStaff }) {
  const day = await cageDownDayState(supabase, venueId, occurredAt);
  if (day.state === 'unknown') {
    res.status(503).json({ success: false, code: 'CAGE_DOWN_DAY_CHECK_UNAVAILABLE', error: 'Could Not Confirm The Business Day Is Open, Try Again' });
    return true;
  }
  if (day.state === 'closed') {
    res.status(409).json({ success: false, code: 'DAY_CLOSED', business_date: day.dayKey, error: CAGE_DOWN_DAY_CLOSED_MESSAGE });
    return true;
  }
  const staffId = actorStaff && typeof actorStaff === 'object' ? actorStaff.id : null;
  if (staffId) {
    const { data: drawers, error } = await supabase
      .from('commander_cashier_drawers').select('id')
      .eq('venue_id', venueId).eq('staff_id', staffId).eq('status', 'open').limit(1);
    if (error) {
      res.status(503).json({ success: false, code: 'CAGE_DOWN_DRAWER_CHECK_UNAVAILABLE', error: 'Could Not Check Your Cash Drawer, Try Again' });
      return true;
    }
    if (Array.isArray(drawers) && drawers.length > 0) {
      res.status(409).json({ success: false, code: 'CAGE_DOWN_DRAWER_OPEN', error: CAGE_DOWN_DRAWER_OPEN_MESSAGE });
      return true;
    }
  }
  return false;
}

/**
 * The cashier POST's first step for a cage-down row (handlePost, 'cage_down'):
 * a manager, a well-formed slip row, and a day and drawer it may land in.
 * Returns the parsed entry, or null once it has answered the request.
 * denyUnlessRole and MANAGER_ROLES are the route's own, passed in.
 */
export async function openCageDownRow(supabase, res, { req, venueId, actorStaff, denyUnlessRole, MANAGER_ROLES }) {
  if (denyUnlessRole(res, actorStaff, MANAGER_ROLES, 'Cage Down Slip Entry')) return null;
  const entry = readCageDownEntry(req.body);
  if (!entry.ok) {
    res.status(400).json({ success: false, code: entry.code, error: entry.error });
    return null;
  }
  if (await refuseCageDownWrite(supabase, res, { venueId, occurredAt: entry.occurredAt, actorStaff })) return null;
  return entry;
}
