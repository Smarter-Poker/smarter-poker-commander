// @ts-check
/**
 * GET /api/staff-session/verify   (also /api/commander/staff-session/verify)
 *
 * Minimal guarded staff-session verification route (2026-12-02).
 *
 * Verifies the HMAC-signed `x-staff-session` via `guardStaff` with ZERO extra
 * business-table queries (settings, venues, print jobs, etc.). Used by the
 * login-bridge probe so an alert immediately separates "auth/HMAC signing is
 * broken" from "a downstream route like /api/commander/settings is 500ing".
 */
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    return res.status(200).json({
      success: true,
      data: {
        authenticated: true,
        venue_id: staff.venue_id,
        role: staff.role,
      },
    });
  } catch (/** @type {any} */ err) {
    try {
      reportApiError(err, req);
    } catch (_e) {
      // ignore logging failure
    }
    console.warn('[staff-session/verify]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
