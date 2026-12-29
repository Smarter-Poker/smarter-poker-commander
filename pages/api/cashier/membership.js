// @ts-check
// Separate path keeps old app instances from handling this as a ledger-only sale.
import { handlePatch, handlePost } from '../cashier';
import { guardStaff } from '../../../src/lib/commander/auth';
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

/**
 * Every refusal given before the sale is sent to the database says so
 * (not_posted: true), whoever gives it: the cashier may then drop that sale's
 * key and choose again. handlePost calls beginPosting() just before the write.
 */
function markRefusalsNotPosted(res) {
  const send = res.json.bind(res);
  let posting = false;
  res.beginPosting = () => { posting = true; };
  res.json = (body) => send(!posting && body?.success === false ? { ...body, not_posted: true } : body);
}

export default async function membership(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['POST', 'PATCH'].includes(req.method)) {
    res.setHeader('Allow', ['POST', 'PATCH']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (req.method === 'POST') markRefusalsNotPosted(res);
  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (req.method === 'POST') {
      const out = await handlePost(req, res, staff, 'membership');
      if (res.statusCode >= 200 && res.statusCode < 300) {
        await logAudit({
          venueId: Number(req.body?.venue_id ?? staff.venue_id) || null,
          staffId: staff.id || null,
          userId: staff.user_id || staff.linked_user_id || null,
          actorType: 'staff',
          action: 'cashier_membership_sale',
          actionCategory: 'admin',
          targetType: 'commander_cash_transactions',
          targetId: String(req.body?.member_id || req.body?.operation_id || ''),
          changes: {
            plan_id: req.body?.plan_id || null,
            amount: req.body?.amount ?? null,
          },
          req,
        });
      }
      return out;
    }
    const patchOut = await handlePatch(req, res, staff, 'membership');
    if (res.statusCode >= 200 && res.statusCode < 300) {
      await logAudit({
        venueId: Number(req.body?.venue_id ?? staff.venue_id) || null,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'cashier_membership_void',
        actionCategory: 'admin',
        targetType: 'commander_cash_transactions',
        targetId: String(req.body?.transaction_id || req.body?.id || ''),
        changes: { void_reason: req.body?.void_reason || null },
        req,
      });
    }
    return patchOut;
  } catch (error) {
    reportApiError(error, req);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Membership Transaction Unconfirmed' });
  }
}
