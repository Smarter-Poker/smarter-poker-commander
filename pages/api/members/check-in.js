// @ts-check
/**
 * Member Check-In API Alias (hyphenated route compatibility -> /api/commander/members/check-in)
 * Delegates to pages/api/members/checkin.js with explicit rate-limit, staff auth, and error boundary.
 */
import checkinHandler from './checkin';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    return await checkinHandler(req, res);
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
