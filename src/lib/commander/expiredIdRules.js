/**
 * The expired-ID stop, as a decision. Pure: no I/O, nothing from the server.
 * expiredIdStop.js reads the member, audits the override and answers for the
 * money routes; the practice cashier (practice/) decides with the same rule.
 */
import { TITLE31_CASH_IN_TYPES, TITLE31_CASH_OUT_TYPES, title31EffectiveType } from './complianceGuard';
import { memberTagOf, memberTagFor, stripMemberTags, placeMemberTag, noteRoomBesideTag } from './cashMemberTag';
import { hasRole, MANAGER_ROLES } from './roleGuard';

export const ID_EXPIRED_STOP_CODE = 'ID_EXPIRED_UPDATE_REQUIRED';
export const ID_EXPIRED_STOP_MESSAGE = 'This Member\'s ID Has Expired. Capture An Updated ID Or Get A Manager Override';
export const ID_EXPIRED_OVERRIDE_REASON_FIELD = 'id_expired_override_reason';
export const ID_EXPIRED_OVERRIDE_REASON_MIN = 3;
export const ID_EXPIRED_OVERRIDE_REASON_MAX = 200;
export const ID_EXPIRED_OVERRIDE_MARKER = '[ID EXPIRED OVERRIDE]';

const TITLE31_TYPES = new Set([...TITLE31_CASH_IN_TYPES, ...TITLE31_CASH_OUT_TYPES]);

/**
 * True when a ledger row of `type` paid by `paymentMethods` counts toward
 * Title 31: the same rule evaluateTitle31DailyCash applies (its type lists,
 * title31EffectiveType for chip fill / table credit notes, cash only).
 * `paymentMethods` is one method or a list (split tender: any cash leg counts).
 */
export function countsTowardTitle31({ type, paymentMethods, notes = null } = {}) {
  const effective = title31EffectiveType({ type, notes });
  if (!TITLE31_TYPES.has(effective)) return false;
  const methods = (Array.isArray(paymentMethods) ? paymentMethods : [paymentMethods])
    .map((m) => String(m || 'cash').trim().toLowerCase());
  return methods.some((m) => m === 'cash');
}

/**
 * The override reason a request carries. Returns { supplied, reason, valid }.
 * `supplied` is true for any non-empty value; `valid` only for text of
 * ID_EXPIRED_OVERRIDE_REASON_MIN..MAX characters after trimming.
 */
export function readIdExpiredOverrideReason(body) {
  const raw = body && typeof body === 'object' ? body[ID_EXPIRED_OVERRIDE_REASON_FIELD] : undefined;
  if (raw === undefined || raw === null || raw === '') return { supplied: false, reason: '', valid: false };
  if (typeof raw !== 'string') return { supplied: true, reason: '', valid: false };
  const reason = raw.trim().replace(/\s+/g, ' ');
  const valid = reason.length >= ID_EXPIRED_OVERRIDE_REASON_MIN && reason.length <= ID_EXPIRED_OVERRIDE_REASON_MAX;
  return { supplied: true, reason: valid ? reason : '', valid };
}

/**
 * The decision, pure. Returns one of
 *   { action: 'allow' }
 *   { action: 'override', reason, manager }
 *   { action: 'refuse', status, code, message }
 */
export function decideExpiredIdStop({ counts, memberId, idExpired, approvingStaff, override } = {}) {
  if (!counts || !memberId || !idExpired) return { action: 'allow' };
  const o = override || { supplied: false, reason: '', valid: false };
  if (!o.supplied) {
    return { action: 'refuse', status: 409, code: ID_EXPIRED_STOP_CODE, message: ID_EXPIRED_STOP_MESSAGE };
  }
  if (!o.valid) {
    return {
      action: 'refuse', status: 400, code: 'ID_EXPIRED_OVERRIDE_REASON_REQUIRED',
      message: `Enter A Reason Of At Least ${ID_EXPIRED_OVERRIDE_REASON_MIN} Characters For The Manager Override`,
    };
  }
  if (!approvingStaff || approvingStaff === true || !hasRole(approvingStaff, MANAGER_ROLES)) {
    return {
      action: 'refuse', status: 403, code: 'MANAGER_APPROVAL_REQUIRED',
      message: 'Manager Or Owner PIN Required To Override An Expired ID',
    };
  }
  return { action: 'override', reason: o.reason, manager: approvingStaff };
}

/**
 * The note with the override marker appended (no member data: the row's own
 * member tag already names the member). The marker goes last so a
 * classifying prefix ([PROMO PAYOUT], [CHIP FILL], [TABLE CREDIT]) and the
 * note readers that test how a note begins are untouched; the member tag is
 * kept where placeMemberTag puts it, and `maxLength` trims the text, never the
 * marker or the tag.
 */
export function withIdExpiredOverrideMarker(notes, maxLength = null) {
  const taggedId = memberTagOf(notes);
  const tag = taggedId ? memberTagFor(taggedId) : '';
  let body = stripMemberTags(notes).replace(ID_EXPIRED_OVERRIDE_MARKER, '').trim();
  const cap = maxLength == null ? Infinity : Number(maxLength);
  const room = noteRoomBesideTag(tag, cap) - (body ? ID_EXPIRED_OVERRIDE_MARKER.length + 1 : ID_EXPIRED_OVERRIDE_MARKER.length);
  if (Number.isFinite(room) && body.length > room) body = body.slice(0, Math.max(0, room)).trim();
  const text = body ? `${body} ${ID_EXPIRED_OVERRIDE_MARKER}` : ID_EXPIRED_OVERRIDE_MARKER;
  return placeMemberTag(text, tag, { maxLength: maxLength == null ? null : cap });
}
