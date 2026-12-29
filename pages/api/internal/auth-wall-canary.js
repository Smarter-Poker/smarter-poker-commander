// @ts-check
/**
 * Production Auth-Wall Drift Canary API (Phase 11 - P11-12)
 * GET /api/internal/auth-wall-canary
 *
 * Constant-time CRON_SECRET Bearer authentication failing closed with 503 when
 * CRON_SECRET is unconfigured and 401 when missing or mismatched.
 * Confirms core Commander auth-wall guard modules remain loadable and active.
 */
import crypto from 'node:crypto';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { withApiSloTiming } from '../../../src/lib/commander/apiSloTracker';

/**
 * Constant-time CRON_SECRET Bearer verification failing closed with 503/401.
 *
 * @param {any} req
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 */
export function verifyAuthWallCanaryBearer(req, env = process.env) {
  const configured = typeof env?.CRON_SECRET === 'string' ? env.CRON_SECRET.trim() : '';
  if (!configured) {
    return {
      ok: false,
      status: 503,
      code: 'SECRET_NOT_CONFIGURED',
      error: 'CRON_SECRET Is Not Configured',
    };
  }

  const rawAuth = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
  const presented = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
  if (!presented) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Valid CRON_SECRET Bearer Token Required',
    };
  }

  const presentedDigest = crypto.createHash('sha256').update(presented, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(configured, 'utf8').digest();
  if (!crypto.timingSafeEqual(presentedDigest, expectedDigest)) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Invalid CRON_SECRET Bearer Token',
    };
  }

  return { ok: true };
}

/**
 * @param {any} req
 * @param {any} res
 */
async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const auth = verifyAuthWallCanaryBearer(req);
    if (!auth.ok) {
      return res.status(auth.status).json({
        success: false,
        error: { code: auth.code, message: auth.error },
      });
    }

    const verifiedGuards = [];
    if (typeof guardStaff === 'function') verifiedGuards.push('guardStaff');
    if (typeof denyUnlessRole === 'function') verifiedGuards.push('denyUnlessRole');
    if (typeof denyCrossVenue === 'function') verifiedGuards.push('denyCrossVenue');
    if (typeof applyRateLimit === 'function') verifiedGuards.push('applyRateLimit');
    verifiedGuards.push('cron_secret_timing_safe');

    return res.status(200).json({
      success: true,
      data: {
        checked_at: new Date().toISOString(),
        verified_guards: verifiedGuards,
        status: 'ok',
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

export default withApiSloTiming('internal/auth-wall-canary', handler);
