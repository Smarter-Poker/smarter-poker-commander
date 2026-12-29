/**
 * Expired-ID stop for promotion prize payouts (2026-12-23). Server only.
 *
 * A high hand, a promotion award and a bad beat jackpot share are paid in cash
 * from the cage as a `cash_out` row tagged to the winner's member
 * (fn_commander_promo_payout_atomic, cageTags.recordPromoPayout), so they count
 * toward that member's Title 31 cash out like any other. The cashier and the
 * tournament routes already stop Title 31 cash for a member whose ID has
 * expired (expiredIdStop.js); this is the same rule on the payout routes,
 * called before the dual-custody check and before any write.
 *
 * Override: the screens send `id_expired_override_reason` (3 to 200
 * characters) and `id_override_pin`, a manager's or owner's PIN or staff badge,
 * verified by the same verifier as the dual-custody second staff
 * (verifyPromoStaffPin, with the PIN guess budget). The override is audited
 * before the write; if the audit cannot be written the payout is refused.
 * Nothing is kept on the member, so the next payout is judged again.
 */
import { resolveMemberCashTag, memberTagOf } from './cashMemberTag';
import {
  checkExpiredIdStop, readIdExpiredOverrideReason, recordExpiredIdOverride, OVERRIDE_NOT_RECORDED,
} from './expiredIdStop';
import { verifyPromoStaffPin } from './promotionCompliance';
import { verifyPin } from './auth';

export const ID_OVERRIDE_PIN_FIELD = 'id_override_pin';

/**
 * Whether paying an award writes a cash row in the cage. High hand and bad beat
 * awards are paid at their own routes; a non-cash prize moves no cage cash.
 * The award routes decide their cage row and their expired-ID stop with this.
 * @param {any} kind
 * @param {any} prizeType
 */
export function awardPaysCageCash(kind, prizeType) {
  return !['high_hand', 'bad_beat'].includes(kind) && (!prizeType || prizeType === 'cash');
}

/**
 * @param {any} res
 * @param {any} status
 * @param {any} code
 * @param {any} error
 * @param {Record<string, any>} [extra]
 */
const send = (res, status, code, error, extra = {}) => {
  res.status(status).json({ success: false, code, error, ...extra });
  return { ok: false };
};

/**
 * Returns { ok: true, override } to carry on (override null or the recorded
 * manager override), or { ok: false } once it has answered the request.
 * `winners` is one or more { memberId, playerId, amount }; each named winner
 * paid cash is judged. `recordedKey` is the cage key the route writes (null only
 * where the route answers a repeat before this, with a comment).
 * @param {any} supabase
 * @param {any} req
 * @param {any} res
 * @param {Record<string, any>} [opts]
 */
export async function refusePromoPayoutIfIdExpired(supabase, req, res, {
  venueId = null, winners = [], actorStaff = null, recordedKey = undefined, route = null, verifyPinFn = verifyPin,
} = {}) {
  if (recordedKey === undefined) throw new Error('refusePromoPayoutIfIdExpired: recordedKey is required');
  const paid = (Array.isArray(winners) ? winners : [winners]).filter((w) => Number(w?.amount) > 0 && (w.memberId || w.playerId));
  if (!paid.length) return { ok: true, override: null };

  const reason = readIdExpiredOverrideReason(req?.body);
  let approving = actorStaff;
  if (reason.supplied) {
    const pin = String(req?.body?.[ID_OVERRIDE_PIN_FIELD] || '').trim();
    if (!pin) return send(res, 403, 'MANAGER_APPROVAL_REQUIRED', 'Manager Or Owner PIN Required To Override An Expired ID');
    const verified = await verifyPromoStaffPin(supabase, res, {
      pin, venueId, actorStaff, verifyPinFn, tag: 'promo-id-override', who: 'Manager',
      codes: { invalid: 'INVALID_OVERRIDE_PIN', wrongVenue: 'OVERRIDE_WRONG_VENUE' },
    });
    if (!verified) return { ok: false };
    approving = verified.staff;
  }

  let override = null;
  for (const w of paid) {
    let tag = '';
    try {
      tag = await resolveMemberCashTag(supabase, venueId, { memberId: w.memberId || null, playerId: w.playerId || null });
    } catch (err) {
      console.error('[promoPayoutIdStop] member lookup failed:', /** @type {any} */ (err)?.message || err);
      return send(res, 503, 'ID_EXPIRY_CHECK_UNAVAILABLE', 'Could Not Check The Member\'s ID Expiry, Try Again');
    }
    const memberId = memberTagOf(tag);
    if (!memberId) continue;
    const stop = await checkExpiredIdStop(supabase, {
      venueId, memberId, type: 'cash_out', paymentMethods: ['cash'], body: req?.body, approvingStaff: approving,
      recordedKey,
    });
    if (!stop.ok) return send(res, stop.status, stop.code, stop.message, { member_id: memberId });
    if (stop.override) {
      if (!(await recordExpiredIdOverride(stop.override, {
        venueId, amount: Number(w.amount), type: 'cash_out', operationKey: recordedKey, route, req,
      }))) {
        return send(res, OVERRIDE_NOT_RECORDED.status, OVERRIDE_NOT_RECORDED.code, OVERRIDE_NOT_RECORDED.message);
      }
      override = stop.override;
    }
  }
  return { ok: true, override };
}
