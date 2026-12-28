/**
 * 30-Day Credential, Certificate & OAuth Token Expiry Watchdog API (P2-18 + P4-01)
 * GET /api/commander/internal/credential-expiry-watch
 *
 * Guarded by:
 *   1. `X-Probe-Ticket: v1.<ms>.<hmac>` verified against `SUPABASE_JWT_SECRET`
 *      (`verifyProbeTicket` in `src/lib/probe/ticket.js`), OR
 *   2. Constant-time `CRON_SECRET` / `INTERNAL_API_KEY` Bearer check (`checkInternalBearer`), OR
 *   3. `guardStaff` with `OWNER` role (`role === 'owner'`).
 *
 * Security Invariant:
 *   - Checks boolean presence ONLY of environment secrets - NEVER reads, echoes,
 *     hashes, or returns secret values, lengths, or substrings.
 *   - Parses `APPLE_WALLET_SIGNER_CERT` X.509 `validTo` via `node:crypto`
 *     `X509Certificate` when present.
 *   - Inspects active `commander_accounting_connections.token_expires_at` windows
 *     and flags any certificate or token expiring within `<= 30` days.
 *   - Records `cron_execution_log` telemetry (`job_name: '/commander/internal/credential-expiry-watch'`)
 *     on every probe/bearer run.
 */
import crypto, { X509Certificate } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isTwilioConfigured } from '../../../src/lib/commander/twilio';
import { verifyProbeTicket } from '../../../src/lib/probe/ticket';

export const CRON_JOB_NAME = '/commander/internal/credential-expiry-watch';
export const EXPIRY_WARNING_DAYS = 30;
const MS_PER_DAY = 86_400_000;

export const WATCHED_SECRET_ENV_NAMES = Object.freeze([
  'TWILIO_ACCOUNT_SID',
  'STRIPE_SECRET_KEY',
  'APPLE_WALLET_SIGNER_CERT',
  'GOOGLE_WALLET_ISSUER_ID',
  'COMMANDER_PIN_SESSION_SECRET',
  'ACCOUNTING_TOKEN_KEY',
]);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('internal/credential-expiry-watch');
    _supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _supabase;
}

/**
 * @param {any} req
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ configured: boolean, matched: boolean, hadBearer: boolean }}
 */
export function checkInternalBearer(req, env = process.env) {
  const configured = [env?.CRON_SECRET, env?.INTERNAL_API_KEY]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter((v) => v.length > 0);

  const rawAuth = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
  const presented = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';

  if (configured.length === 0) {
    return { configured: false, matched: false, hadBearer: Boolean(presented) };
  }
  if (!presented) {
    return { configured: true, matched: false, hadBearer: false };
  }

  const presentedDigest = crypto.createHash('sha256').update(presented, 'utf8').digest();
  let matched = false;
  for (const secret of configured) {
    const expectedDigest = crypto.createHash('sha256').update(secret, 'utf8').digest();
    if (crypto.timingSafeEqual(presentedDigest, expectedDigest)) {
      matched = true;
    }
  }
  return { configured: true, matched, hadBearer: true };
}

/**
 * Best-effort, non-throwing telemetry write to `cron_execution_log` on probe/bearer runs.
 *
 * @param {any} supabase
 * @param {{ startedAt: number, status: 'success' | 'error', result: any, error?: string | null }} entry
 */
async function recordWatchdogCronRun(supabase, { startedAt, status, result, error = null }) {
  if (!supabase || typeof supabase.from !== 'function') return;
  try {
    const completedAtMs = Date.now();
    const insertChain = supabase
      .from('cron_execution_log')
      .insert({
        job_name: CRON_JOB_NAME,
        status,
        started_at: new Date(startedAt).toISOString(),
        completed_at: new Date(completedAtMs).toISOString(),
        duration_ms: Math.max(0, completedAtMs - startedAt),
        result,
        error: error || null,
      });

    const writeRes = typeof insertChain?.abortSignal === 'function'
      ? await insertChain.abortSignal(AbortSignal.timeout(4000))
      : await insertChain;
    if (writeRes?.error) {
      console.warn('[internal/credential-expiry-watch] cron_execution_log write warning:', writeRes.error.message || writeRes.error);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[internal/credential-expiry-watch] cron_execution_log write warning:', msg);
  }
}

/**
 * Inspects boolean presence ONLY for watched integration keys (never values).
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {Record<string, boolean>}
 */
export function inspectCredentialPresence(env = process.env) {
  /** @type {Record<string, boolean>} */
  const presence = {};
  for (const key of WATCHED_SECRET_ENV_NAMES) {
    if (key === 'COMMANDER_PIN_SESSION_SECRET') {
      presence[key] = Boolean(
        (typeof env?.COMMANDER_PIN_SESSION_SECRET === 'string' && env.COMMANDER_PIN_SESSION_SECRET.trim())
        || (typeof env?.COMMANDER_STAFF_SESSION_SECRET === 'string' && env.COMMANDER_STAFF_SESSION_SECRET.trim())
      );
    } else if (key === 'TWILIO_ACCOUNT_SID') {
      const val = env?.[key];
      presence[key] = Boolean((typeof val === 'string' && val.trim()) || (env === process.env && isTwilioConfigured()));
    } else {
      const val = env?.[key];
      presence[key] = Boolean(typeof val === 'string' && val.trim());
    }
  }
  return presence;
}

/**
 * Parse X.509 certificate expiry (`validTo`) without exposing certificate bytes or serial/subject PII.
 *
 * @param {unknown} rawCertValue
 * @param {number} [nowMs]
 */
export function inspectAppleWalletCertificate(rawCertValue, nowMs = Date.now()) {
  if (typeof rawCertValue !== 'string' || !rawCertValue.trim()) {
    return {
      configured: false,
      valid_to: null,
      days_remaining: null,
      expiring_soon: false,
      expired: false,
      parse_error: false,
    };
  }
  try {
    const trimmed = rawCertValue.trim();
    const pemBuffer = trimmed.includes('-----BEGIN CERTIFICATE-----')
      ? Buffer.from(trimmed.replace(/\\n/g, '\n'), 'utf8')
      : Buffer.from(trimmed, 'base64');
    const cert = new X509Certificate(pemBuffer);
    const validToMs = Date.parse(cert.validTo);
    if (!Number.isFinite(validToMs)) {
      return {
        configured: true,
        valid_to: null,
        days_remaining: null,
        expiring_soon: true,
        expired: false,
        parse_error: true,
      };
    }
    const daysRemaining = Math.floor((validToMs - nowMs) / MS_PER_DAY);
    return {
      configured: true,
      valid_to: new Date(validToMs).toISOString(),
      days_remaining: daysRemaining,
      expiring_soon: daysRemaining <= EXPIRY_WARNING_DAYS,
      expired: daysRemaining < 0,
      parse_error: false,
    };
  } catch {
    return {
      configured: true,
      valid_to: null,
      days_remaining: null,
      expiring_soon: true,
      expired: false,
      parse_error: true,
    };
  }
}

/**
 * @param {any} req
 * @param {any} res
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const ticketSecret = typeof process.env.SUPABASE_JWT_SECRET === 'string'
      ? process.env.SUPABASE_JWT_SECRET.trim()
      : '';
    const rawHeaderTicket = req?.headers?.['x-probe-ticket'] ?? req?.headers?.['X-Probe-Ticket'];
    const rawTicket = Array.isArray(rawHeaderTicket) ? rawHeaderTicket[0] : rawHeaderTicket;
    const ticketCheck = ticketSecret && rawTicket
      ? verifyProbeTicket(rawTicket, ticketSecret)
      : { ok: false, reason: ticketSecret ? 'missing' : 'no_secret' };

    const internalCheck = checkInternalBearer(req);
    /** @type {number | null} */
    let scopedVenueId = null;
    /** @type {'hub-ticket' | 'internal' | 'owner_staff'} */
    let authMode = 'internal';

    if (ticketCheck.ok) {
      authMode = 'hub-ticket';
    } else if (internalCheck.matched) {
      authMode = 'internal';
    } else {
      const hasStaffSessionHeader = Boolean(req.headers?.['x-staff-session']);
      if (hasStaffSessionHeader) {
        const staff = await guardStaff(req, res);
        if (!staff) return;
        if (denyUnlessRole(res, staff, ['owner'], 'Credential Expiry Watchdog')) return;
        scopedVenueId = Number(staff.venue_id) || null;
        authMode = 'owner_staff';
      } else if (!ticketSecret && !internalCheck.configured) {
        return res.status(503).json({
          success: false,
          error: {
            code: 'SECRET_NOT_CONFIGURED',
            message: 'Internal Watchdog Secret Is Not Configured',
          },
        });
      } else {
        return res.status(401).json({
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Valid Probe Ticket, Internal Bearer Token, Or Owner Staff Session Required',
          },
        });
      }
    }

    const nowMs = Date.now();
    const isCronOrProbeRun = authMode === 'hub-ticket' || authMode === 'internal';
    const credentialPresence = inspectCredentialPresence(process.env);
    const appleWalletCert = inspectAppleWalletCertificate(process.env.APPLE_WALLET_SIGNER_CERT, nowMs);

    const sb = getSupabase();
    let connQuery = sb
      .from('commander_accounting_connections')
      .select('venue_id, provider, org_name, connected_at, disconnected_at, token_expires_at')
      .is('disconnected_at', null)
      .limit(500);

    if (scopedVenueId !== null) {
      connQuery = connQuery.eq('venue_id', scopedVenueId);
    }

    const { data: connections, error: connErr } = await connQuery;
    if (connErr) {
      const errMsg = String(connErr.message || connErr || 'Failed To Inspect Accounting Token Expiry Windows');
      console.error('[internal/credential-expiry-watch] connections query error:', errMsg);
      if (isCronOrProbeRun) {
        await recordWatchdogCronRun(sb, {
          startedAt: nowMs,
          status: 'error',
          result: { auth_mode: authMode },
          error: errMsg.slice(0, 500),
        });
      }
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Inspect Accounting Token Expiry Windows' },
      });
    }

    /** @type {Array<Record<string, any>>} */
    const warnings = [];
    if (appleWalletCert.configured && (appleWalletCert.expiring_soon || appleWalletCert.parse_error)) {
      warnings.push({
        kind: 'apple_wallet_certificate',
        severity: appleWalletCert.expired || appleWalletCert.parse_error ? 'critical' : 'warning',
        days_remaining: appleWalletCert.days_remaining,
        valid_to: appleWalletCert.valid_to,
        message: appleWalletCert.parse_error
          ? 'Apple Wallet Signer Certificate Could Not Be Parsed'
          : appleWalletCert.expired
            ? 'Apple Wallet Signer Certificate Has Expired'
            : `Apple Wallet Signer Certificate Expires In ${appleWalletCert.days_remaining} Day(s)`,
      });
    }

    const accountingWindows = (Array.isArray(connections) ? connections : []).map((/** @type {any} */ row) => {
      const expMs = row.token_expires_at ? Date.parse(row.token_expires_at) : NaN;
      const daysRemaining = Number.isFinite(expMs) ? Math.floor((expMs - nowMs) / MS_PER_DAY) : null;
      const expiringSoon = daysRemaining !== null && daysRemaining <= EXPIRY_WARNING_DAYS;
      const expired = daysRemaining !== null && daysRemaining < 0;
      if (expiringSoon) {
        warnings.push({
          kind: 'accounting_oauth_token',
          venue_id: row.venue_id,
          provider: row.provider,
          severity: expired ? 'critical' : 'warning',
          days_remaining: daysRemaining,
          expires_at: row.token_expires_at,
          message: expired
            ? `Accounting Token (${row.provider}) For Venue #${row.venue_id} Has Expired`
            : `Accounting Token (${row.provider}) For Venue #${row.venue_id} Expires In ${daysRemaining} Day(s)`,
        });
      }
      return {
        venue_id: row.venue_id,
        provider: row.provider,
        org_name: row.org_name || null,
        token_expires_at: row.token_expires_at || null,
        days_remaining: daysRemaining,
        expiring_soon: expiringSoon,
        expired,
      };
    });

    const payload = {
      healthy: warnings.length === 0,
      auth_mode: authMode,
      warning_window_days: EXPIRY_WARNING_DAYS,
      credential_presence: credentialPresence,
      apple_wallet_certificate: appleWalletCert,
      accounting_connections: accountingWindows,
      expiring_warnings: warnings,
      checked_at: new Date(nowMs).toISOString(),
    };

    if (isCronOrProbeRun) {
      await recordWatchdogCronRun(sb, {
        startedAt: nowMs,
        status: 'success',
        result: {
          healthy: payload.healthy,
          auth_mode: authMode,
          warning_count: warnings.length,
          accounting_connection_count: accountingWindows.length,
          checked_at: payload.checked_at,
        },
        error: null,
      });
    }

    return res.status(200).json({
      success: true,
      job_name: CRON_JOB_NAME,
      data: payload,
      ...payload,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[internal/credential-expiry-watch] unexpected error:', msg);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Credential Expiry Watchdog Failed' },
      });
    }
  }
}
