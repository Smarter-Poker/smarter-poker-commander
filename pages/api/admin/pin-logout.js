// @ts-check
/**
 * POST /api/admin/pin-logout
 *
 * Clear the commander_admin_session cookie. Called by the admin
 * UI's Lock Admin button and Commander sign-out.
 *
 * Security hardening (Wave 3, D3-3):
 *  - Enforces same-origin / same-site verification via `Sec-Fetch-Site` and
 *    `Origin` (with `Referer` fallback) to block cross-site Logout CSRF.
 */
import { buildLogoutCookie, readSessionCookieFromHeader, verifyPinSession } from '../../../src/lib/auth/pinSession.js';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { ALLOWED_SMARTER_POKER_ORIGINS } from '../../../src/lib/commander/safeRedirectPath';
import { logAudit } from '../../../src/lib/commander/audit';

function allowedOriginsForRequest(req) {
  const allowed = new Set(ALLOWED_SMARTER_POKER_ORIGINS);
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '')
    .split(',')[0]
    .trim();
  if (host) {
    allowed.add(`https://${host}`);
    if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)) {
      allowed.add(`http://${host}`);
    }
  }
  return allowed;
}

function isSameOriginLogoutRequest(req) {
  const headers = req?.headers || {};
  const secFetchSite = String(headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'same-site' && secFetchSite !== 'none') {
    return false;
  }

  const allowed = allowedOriginsForRequest(req);
  const origin = String(headers.origin || '').trim();
  if (origin) {
    return allowed.has(origin);
  }

  const referer = String(headers.referer || '').trim();
  if (referer) {
    try {
      return allowed.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  return true;
}

// Auth: PUBLIC - clears admin PIN session cookie (same-origin CSRF-verified)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    if (!isSameOriginLogoutRequest(req)) {
      return res.status(403).json({
        ok: false,
        error: 'Cross-Site Logout Request Refused',
        code: 'CSRF_ORIGIN_REFUSED',
      });
    }

    let sessionUserId = null;
    try {
      const cookieVal = readSessionCookieFromHeader(req?.headers?.cookie);
      const pinSession = cookieVal ? await verifyPinSession(cookieVal) : null;
      sessionUserId = pinSession?.userId || null;
    } catch { /* non-fatal */ }

    res.setHeader('Set-Cookie', buildLogoutCookie());
    await logAudit({
      venueId: null,
      userId: sessionUserId,
      staffId: null,
      actorType: 'user',
      action: 'admin_pin_logout',
      actionCategory: 'auth',
      targetType: 'commander_admin_session',
      targetId: sessionUserId ? String(sessionUserId) : null,
      req,
    });
    return res.status(200).json({ ok: true });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { /* ignore telemetry failure */ }
    return res.status(500).json({ ok: false, error: 'Internal Server Error' });
  }
}
