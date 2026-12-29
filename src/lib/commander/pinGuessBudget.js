// @ts-check
/**
 * The staff PIN guess budget, in one place (2026-12-08, wave 2).
 *
 * A staff PIN is four digits and the PIN picks the staff member, so every
 * route that checks one is a place to guess it. /api/staff/verify-pin got a
 * failure budget on 2026-12-08 (F2.2); six other routes called
 * fn_verify_staff_pin (or auth.js verifyPin) with no failure count at all:
 * cashier fills co-sign, vault marker sign-off, the time clock punch, kiosk
 * time purchase approval, close-day owner PIN and shift handoff counter-sign.
 * Each sits behind a staff session, so the guesser there is a signed-in staff
 * member reaching for a manager's or owner's PIN. All of them now draw on the
 * same budget verify-pin uses.
 *
 * Failures are counted in Postgres (fn_rate_limit_hit), never in process
 * memory. The tier tables below are the ones verify-pin introduced; it imports
 * them from here.
 *
 * FAIL CLOSED: for the routes that use openPinGate, a budget that cannot be
 * read, or a failure that cannot be counted, refuses (503). "Could not count"
 * is never "allowed".
 */

// Callers a route cannot place share ONE budget per venue across all source
// addresses, in three tiers that escalate.
export const VENUE_FAILURE_TIERS = Object.freeze([
  { endpoint: 'staff/verify-pin:fail', max: 6, windowMinutes: 10, lockoutMinutes: 15 },
  { endpoint: 'staff/verify-pin:fail:hour', max: 15, windowMinutes: 60, lockoutMinutes: 120 },
  { endpoint: 'staff/verify-pin:fail:day', max: 30, windowMinutes: 1440, lockoutMinutes: 1440 },
]);
// A caller a route can place (enrolled device, signed staff session) draws on
// its own budget instead.
export const KNOWN_CALLER_TIERS = Object.freeze([
  { endpoint: 'staff/verify-pin:known-fail', max: 8, windowMinutes: 10, lockoutMinutes: 10 },
  { endpoint: 'staff/verify-pin:known-fail:day', max: 60, windowMinutes: 1440, lockoutMinutes: 720 },
]);

/** caller: { kind: 'unknown' } | { kind: 'staff' | 'device', id } */
export function pinBudgetFor(caller, venueId) {
  if (!caller || caller.kind === 'unknown') {
    return { identifier: `venue:${venueId}`, type: 'venue', tiers: VENUE_FAILURE_TIERS, code: 'VENUE_LOCKED_OUT' };
  }
  return { identifier: `${caller.kind}:${caller.id}:${venueId}`, type: 'ip', tiers: KNOWN_CALLER_TIERS, code: 'LOCKED_OUT' };
}

/** Seconds this budget is still locked (0 = open), or null when it cannot be read. */
export async function pinLockoutSeconds(supabase, budget, tag = 'pin-budget') {
  try {
    const results = await Promise.all(budget.tiers.map((tier) => supabase.rpc('fn_rate_limit_blocked', {
      p_identifier: budget.identifier,
      p_endpoint: tier.endpoint,
      p_identifier_type: budget.type,
    })));
    let worst = 0;
    for (const { data, error } of results) {
      if (error) {
        console.error(`[${tag}] lockout check unavailable:`, error.message || error);
        return null;
      }
      const n = Number(data);
      // A room with no counter row answers null or 0: both mean open.
      if (!Number.isFinite(n)) return null;
      worst = Math.max(worst, n);
    }
    return worst;
  } catch (e) {
    console.error(`[${tag}] lockout check unavailable:`, e?.message || e);
    return null;
  }
}

/**
 * Count one failure on every tier with escalation details.
 * Returns { counted, triggeredTiers, maxBlockedSeconds, maxTier }.
 */
export async function recordPinFailureDetailed(supabase, budget, venueId, tag = 'pin-budget') {
  try {
    const results = await Promise.all(budget.tiers.map((tier) => supabase.rpc('fn_rate_limit_hit', {
      p_identifier: budget.identifier,
      p_endpoint: tier.endpoint,
      p_max_requests: tier.max,
      p_window_minutes: tier.windowMinutes,
      p_lockout_minutes: tier.lockoutMinutes,
      p_identifier_type: budget.type,
    })));
    let counted = true;
    const triggeredTiers = [];
    let maxBlockedSeconds = 0;
    let maxTier = 0;
    results.forEach(({ data, error }, i) => {
      if (error) {
        counted = false;
        console.error(`[${tag}] failure counter unavailable:`, error.message || error);
      } else if (data && data.allowed === false && data.reason === 'RATE_LIMITED') {
        const tier = budget.tiers[i];
        const tierNumber = i + 1;
        const retryAfter = Number(data.retry_after) || (tier.lockoutMinutes * 60);
        triggeredTiers.push({
          tierIndex: i,
          tierNumber,
          endpoint: tier.endpoint,
          max: tier.max,
          lockoutMinutes: tier.lockoutMinutes,
          retryAfter,
        });
        if (retryAfter > maxBlockedSeconds) maxBlockedSeconds = retryAfter;
        if (tierNumber > maxTier) maxTier = tierNumber;
        // The attempt that crossed the line. One line per lock, at error level.
        console.error(`[${tag}] PIN LOGIN LOCKED: venue ${venueId} budget ${budget.identifier} tier ${tier.endpoint} for ${tier.lockoutMinutes} minutes after ${tier.max} failed attempts`);
      }
    });
    return { counted, triggeredTiers, maxBlockedSeconds, maxTier };
  } catch (e) {
    console.error(`[${tag}] failure counter unavailable:`, e?.message || e);
    return { counted: false, triggeredTiers: [], maxBlockedSeconds: 0, maxTier: 0 };
  }
}

/** Count one failure on every tier. Returns false when any tier could not be written. */
export async function recordPinFailure(supabase, budget, venueId, tag = 'pin-budget') {
  const result = await recordPinFailureDetailed(supabase, budget, venueId, tag);
  return result.counted;
}

export function pinWaitText(seconds) {
  if (seconds >= 7200) return `${Math.ceil(seconds / 3600)} Hours`;
  if (seconds >= 120) return `${Math.ceil(seconds / 60)} Minutes`;
  return `${seconds} Seconds`;
}

const UNAVAILABLE = Object.freeze({
  status: 503,
  code: 'LIMITER_UNAVAILABLE',
  message: 'PIN Check Is Temporarily Unavailable. Try Again Shortly.',
  retryAfter: 30,
});

/**
 * Gate one PIN check made on behalf of a verified staff session.
 *
 *   const gate = await openPinGate(supabase, { staff, venueId, tag: 'cashier/fills' });
 *   if (gate.refusal) return sendPinRefusal(res, gate.refusal);
 *   ... check the PIN (and that it belongs to somebody allowed to approve) ...
 *   if (wrong) { const down = await gate.fail(); if (down) return sendPinRefusal(res, down); ... }
 *
 * `staff` is the row guardStaff returned and `venueId` the room already bound
 * to that session (never taken from the request unchecked). A PIN that is
 * valid but belongs to somebody who may not approve is a failure too: the
 * answer would otherwise tell a guesser which PINs exist.
 *
 * Returns { refusal, fail }: `refusal` is null or { status, code, message,
 * retryAfter }; `fail()` counts one failure and returns null, or a refusal
 * when the failure could not be counted.
 */
export async function openPinGate(supabase, { staff, venueId, tag = 'pin-gate' }) {
  const callerId = staff && (staff.id || staff.user_id);
  if (!callerId || venueId === undefined || venueId === null || venueId === '') {
    return { refusal: { status: 403, code: 'FORBIDDEN', message: 'Staff Access Required' }, fail: async () => null };
  }
  const budget = pinBudgetFor({ kind: 'staff', id: String(callerId) }, String(venueId));
  const fail = async () => ((await recordPinFailure(supabase, budget, String(venueId), tag)) ? null : UNAVAILABLE);

  const locked = await pinLockoutSeconds(supabase, budget, tag);
  if (locked === null) return { refusal: UNAVAILABLE, fail };
  if (locked > 0) {
    return {
      refusal: {
        status: 429,
        code: budget.code,
        message: `Too Many Failed PIN Attempts. Try Again In ${pinWaitText(locked)}.`,
        retryAfter: locked,
      },
      fail,
    };
  }
  return { refusal: null, fail };
}

/** Write a gate refusal in the standard error envelope. Always returns undefined. */
export function sendPinRefusal(res, refusal) {
  if (refusal.retryAfter && typeof res.setHeader === 'function') res.setHeader('Retry-After', refusal.retryAfter);
  res.status(refusal.status).json({ success: false, error: { code: refusal.code, message: refusal.message } });
}

export default {
  VENUE_FAILURE_TIERS,
  KNOWN_CALLER_TIERS,
  pinBudgetFor,
  pinLockoutSeconds,
  recordPinFailure,
  recordPinFailureDetailed,
  pinWaitText,
  openPinGate,
  sendPinRefusal,
};
