// @ts-check
/**
 * GET /api/commander/staff/second-factor (2026-12-11)
 *
 * The caller's own two-factor rule for the Settings panel: which policy row
 * governs their role (commander_owner / commander_manager / commander_cashier)
 * and whether it is ON. Signed staff session required; it reads one small
 * policy table through the one auth authority (auth.js) and names no one else.
 * Whether the account HAS a factor, and this sign-in's level, the browser reads
 * from its own Supabase session.
 */
import { guardStaff, staffSecondFactorStatus } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return undefined;
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    const status = await staffSecondFactorStatus(staff);
    return res.status(200).json({ success: true, data: status });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL', message: 'Internal Server Error' } });
    return undefined;
  }
}
