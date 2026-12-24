/**
 * Expired-ID stop, the cashier's side (2026-12-22).
 *
 * The server refuses Title 31 cash for a member whose ID has expired with
 * 409 code ID_EXPIRED_UPDATE_REQUIRED (src/lib/commander/expiredIdStop.js).
 * The cage routes answer either { code, error } or { error: { code, message } },
 * so both shapes are read here. A refusal wrote nothing, so the action can be
 * pressed again after an updated ID is captured, or sent again once with a
 * manager override (the manager PIN session plus a reason).
 */
export const ID_EXPIRED_STOP_CODE = 'ID_EXPIRED_UPDATE_REQUIRED';
export const ID_EXPIRED_OVERRIDE_REASON_FIELD = 'id_expired_override_reason';
export const ID_EXPIRED_OVERRIDE_REASON_MIN = 3;

/** True when a cage answer is the expired-ID stop. */
export function isIdExpiredStop(json) {
  if (!json || typeof json !== 'object') return false;
  const code = typeof json.code === 'string' ? json.code
    : (json.error && typeof json.error === 'object' ? json.error.code : null);
  return code === ID_EXPIRED_STOP_CODE;
}

/** The body fields an override adds: the reason. Nothing without one. */
export function idExpiredOverrideFields(override) {
  const reason = typeof override?.reason === 'string' ? override.reason.trim() : '';
  return reason.length >= ID_EXPIRED_OVERRIDE_REASON_MIN ? { [ID_EXPIRED_OVERRIDE_REASON_FIELD]: reason } : {};
}

/** True for a reason the server accepts (3 characters or more after trimming). */
export function isUsableOverrideReason(reason) {
  return typeof reason === 'string' && reason.trim().length >= ID_EXPIRED_OVERRIDE_REASON_MIN;
}
