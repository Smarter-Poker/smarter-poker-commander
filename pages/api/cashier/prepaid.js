// @ts-check
// Separate routing prevents an older cashier deployment from treating this
// request as an ordinary cash receipt during a rolling client deployment.
import { handlePost, handlePatch } from '../cashier';
import { resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';
import { guardStaff, guardCageSecondFactor } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import * as commanderAudit from '../../../src/lib/commander/audit';

/** @param {Record<string, any>} payload */
async function logAudit(payload) {
  try {
    if (typeof commanderAudit.logAudit === 'function') {
      return await commanderAudit.logAudit(/** @type {any} */ (payload));
    }
  } catch { /* legacy unit test mock without logAudit */ }
  try {
    if (typeof commanderAudit.logAction === 'function') {
      return await commanderAudit.logAction(
        { action: payload.action, category: payload.actionCategory },
        payload,
      );
    }
  } catch { /* non-blocking */ }
  return null;
}

export default async function prepaid(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!['POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', ['POST', 'PATCH']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    const resolved = await resolveApprovingStaff(req, staff);
    if (resolved.error) {
      return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
    }
    if (!(await guardCageSecondFactor(req, res, resolved.staff))) return;
    req._cage2faChecked = true;
    const body = req.body || {};
    if (req.method === 'POST' && body.type === 'time_purchase' && body.prepaid_card) {
      const out = await handlePost(req, res, staff);
      if (res.statusCode >= 200 && res.statusCode < 300) {
        await logAudit({
          venueId: Number(body.venue_id ?? staff.venue_id) || null,
          staffId: staff.id || null,
          userId: staff.user_id || staff.linked_user_id || null,
          actorType: 'staff',
          action: 'prepaid_time_purchase',
          actionCategory: 'admin',
          targetType: 'commander_cash_transactions',
          targetId: String(body.prepaid_card?.member_id || body.prepaid_card?.operation_id || ''),
          changes: {
            amount: body.amount ?? null,
            minutes: body.prepaid_card?.minutes ?? null,
          },
          req,
        });
      }
      return out;
    }
    if (req.method === 'PATCH' && body.prepaid_void === true) {
      const out = await handlePatch(req, res, staff);
      if (res.statusCode >= 200 && res.statusCode < 300) {
        await logAudit({
          venueId: Number(body.venue_id ?? staff.venue_id) || null,
          staffId: staff.id || null,
          userId: staff.user_id || staff.linked_user_id || null,
          actorType: 'staff',
          action: 'prepaid_time_void',
          actionCategory: 'admin',
          targetType: 'commander_cash_transactions',
          targetId: String(body.transaction_id || body.id || ''),
          changes: { void_reason: body.void_reason || null },
          req,
        });
      }
      return out;
    }
    return res.status(400).json({ success: false, error: 'Invalid Prepaid Cashier Operation' });
  } catch (error) {
    reportApiError(error, req);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Prepaid Card Operation Unconfirmed' });
  }
}
