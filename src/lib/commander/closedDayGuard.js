/**
 * Closed business day guard.
 *
 * Close Day writes commander_day_closes for the venue's business day and sets
 * room_open = false. QA 2026-12-07 (O-6): after that, the cashier and time
 * billing still accepted writes, so money landed in a day whose Z-report was
 * already filed and the closed totals no longer matched the ledger.
 *
 * Rule chosen: while today's business day is closed (a close row exists for
 * today AND the room has not been reopened), cage and time-billing writes are
 * refused with a clear message. The owner reopens the day (Owner PIN) to
 * record a late transaction, which amends the close. At the next business day
 * the guard no longer applies. Voids of a transaction from a closed day are
 * refused the same way, so a filed Z-report cannot change silently.
 */
import { businessDateKey } from './businessDate';
import { fetchVenueBusinessContext } from './venueTimeZone';

export const DAY_CLOSED_MESSAGE = 'Business Day Is Closed - Reopen The Day With The Owner PIN Before Recording Cage Or Time Billing Activity';
export const CLOSED_DAY_VOID_MESSAGE = 'This Transaction Belongs To A Closed Business Day - Reopen That Day With The Owner PIN Before Voiding It';

/** Pure: is the business day closed for writes? */
export function isDayClosedForWrites({ closeRow, roomOpen }) {
  return Boolean(closeRow) && roomOpen !== true;
}

/**
 * Returns { closed, dayKey } for the venue's current business day.
 * Fails open on a lookup error (logged): a database hiccup must not stop the
 * cage from working.
 */
export async function currentDayClosedState(supabase, venueId) {
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const dayKey = businessDateKey(new Date(), timeZone, rolloverHour);
  const [closeRes, settingsRes] = await Promise.all([
    supabase.from('commander_day_closes').select('id').eq('venue_id', venueId).eq('close_date', dayKey).maybeSingle(),
    supabase.from('commander_venue_settings').select('room_open').eq('venue_id', venueId).maybeSingle(),
  ]);
  if (closeRes.error || settingsRes.error) {
    console.warn('[closedDayGuard] lookup failed:', (closeRes.error || settingsRes.error).message);
    return { closed: false, dayKey, timeZone };
  }
  return {
    closed: isDayClosedForWrites({ closeRow: closeRes.data, roomOpen: settingsRes.data?.room_open }),
    dayKey,
    timeZone,
  };
}

/** Writes the 409 and returns true when the caller must stop. */
export async function refuseIfDayClosed(supabase, res, venueId) {
  if (!venueId) return false;
  const state = await currentDayClosedState(supabase, venueId);
  if (!state.closed) return false;
  res.status(409).json({
    success: false,
    code: 'DAY_CLOSED',
    error: DAY_CLOSED_MESSAGE,
  });
  return true;
}

/** Is the business day a transaction was made in already closed (and not reopened today)? */
export async function transactionDayIsClosed(supabase, venueId, createdAtIso) {
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const txDay = businessDateKey(new Date(createdAtIso), timeZone, rolloverHour);
  const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
  const { data: closeRow, error } = await supabase
    .from('commander_day_closes').select('id').eq('venue_id', venueId).eq('close_date', txDay).maybeSingle();
  if (error) {
    console.warn('[closedDayGuard] close lookup failed:', error.message);
    return false;
  }
  if (!closeRow) return false;
  if (txDay !== todayKey) return true;
  const { data: settings, error: sErr } = await supabase
    .from('commander_venue_settings').select('room_open').eq('venue_id', venueId).maybeSingle();
  if (sErr) return false;
  return settings?.room_open !== true;
}
