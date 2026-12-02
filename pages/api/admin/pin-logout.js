/**
 * POST /api/admin/pin-logout
 *
 * Clear the commander_admin_session cookie. Called by the admin
 * UI's Lock Admin button.
 */
import { buildLogoutCookie } from '../../../src/lib/auth/pinSession.js';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

export default function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }
    res.setHeader('Set-Cookie', buildLogoutCookie());
    return res.status(200).json({ ok: true });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { /* ignore telemetry failure */ }
    return res.status(500).json({ ok: false, error: 'Internal Server Error' });
  }
}
