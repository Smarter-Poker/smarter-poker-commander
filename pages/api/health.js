/**
 * GET /api/health
 * Health check endpoint for smarter-poker-commander.
 * Returns service name, status, and uptime metadata.
 *
 * WHY THIS ROUTE READS THE DATABASE (2026-09-18)
 * ----------------------------------------------
 * Commander's Supabase key stopped being registered for the project. Every
 * poker_venues read came back `Unregistered API key`, /api/venues answered 500
 * for hours, and the venue directory on smarter.poker served Googlebot an
 * empty page. This endpoint reported `status: 'ok'` the entire time, because
 * `supabase_service_role` only ever meant "the environment variable is a
 * non-empty string". It was, all along. It simply did not work.
 *
 * That is CLAUDE.md law 3.2 exactly: the absence of reported issues is not
 * proof of health. A monitor that stays green through a total data outage is
 * not a monitor.
 *
 * So the key is now EXERCISED rather than counted: one bounded read of one id.
 * The login-bridge probe asserts the result, and that probe is a CRITICAL_JOB
 * in Open Claw's dispatcher (threshold 2), so a dead credential reaches an
 * operator in about two hours instead of never.
 *
 * The STATUS CODE stays 200 on a bad key, deliberately. Deploy verification
 * reads `version` from here (CLAUDE.md section 2) and several watchdogs assert
 * 200; turning this route red would remove the ability to confirm a deploy
 * during exactly the incident when that matters most. The fault is carried in
 * the body as `status: 'degraded'`, and the probe is what escalates it.
 */
import crypto from 'crypto';
import { createClient } from '../../src/lib/supabaseServerClient';
import { verifyProbeTicket } from '../../src/lib/probe/ticket.js';

// One bounded read, cached briefly. /api/health is polled by several watchdogs
// and by the dispatcher; without this window a noisy monitor would multiply
// into real query load on poker_venues.
const CREDENTIAL_TTL_MS = 30_000;
const CREDENTIAL_TIMEOUT_MS = 3_000;
let _cached = { at: 0, valid: null, detail: null };

/**
 * true  - the service-role key was accepted and a read completed
 * false - a key is configured and the read failed (refused, or timed out)
 * null  - no key configured, so there is nothing to verify (local builds)
 */
async function serviceRoleWorks() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return { valid: null, detail: 'not configured' };

  const now = Date.now();
  if (_cached.valid !== null && now - _cached.at < CREDENTIAL_TTL_MS) {
    return { valid: _cached.valid, detail: _cached.detail };
  }

  let valid = false;
  let detail = null;
  try {
    const client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    // The cheapest possible proof that this key can read this project: one id.
    const { error } = await client
      .from('poker_venues')
      .select('id')
      .limit(1)
      .abortSignal(AbortSignal.timeout(CREDENTIAL_TIMEOUT_MS));
    if (error) {
      // The message names the fault ("Unregistered API key") and never carries
      // the key itself.
      detail = String(error.message || 'read failed').slice(0, 120);
    } else {
      valid = true;
    }
  } catch (err) {
    detail = String(err?.message || err).slice(0, 120);
  }

  _cached = { at: now, valid, detail };
  return { valid, detail };
}

/**
 * 2026-12-10 route audit (CMD-J). The public body named which secrets this
 * deployment has (staff-session, JWT, service-role) and carried Supabase's
 * error text for a refused key. That is a map for someone looking for a
 * misconfigured deploy. The public answer is now `status` plus one boolean,
 * `auth.ready` (every required secret present AND the service-role key
 * accepted). The per-secret detail goes only to the login-bridge probe, which
 * proves itself the way it does on its own route: the hub-signed
 * X-Probe-Ticket (SUPABASE_JWT_SECRET) or `Authorization: Bearer
 * <CRON_SECRET>`. The probe route mints a ticket for its /api/health call, so
 * the Open Claw CRITICAL_JOB still sees every row; a caller with neither
 * (the GitHub CLI leg, a browser) asserts `ready` and `status` instead.
 */
function bearerMatches(req, secret) {
  if (!secret) return false;
  const header = String(req.headers?.authorization || '');
  const m = /^Bearer\s+(.+)$/i.exec(header);
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(String(secret));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function mayReadHealthDetail(req) {
  const ticket = req.headers?.['x-probe-ticket'];
  if (ticket && verifyProbeTicket(ticket, process.env.SUPABASE_JWT_SECRET).ok) return true;
  return bearerMatches(req, process.env.CRON_SECRET);
}

export default async function handler(req, res) {
  const version = process.env.VERCEL_GIT_COMMIT_SHA?.substring(0, 8) ?? 'local';
  const reqId = (req.headers && req.headers['x-request-id'])
    ? String(req.headers['x-request-id']).slice(0, 128)
    : crypto.randomUUID();
  if (typeof res.setHeader === 'function') {
    // The probe's answer carries per-secret detail: never cached by a CDN or
    // shared cache (CMD-J, 2026-12-10).
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('x-request-id', reqId);
    res.setHeader('x-commander-version', version);
  }
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const credential = await serviceRoleWorks();

  const detail = {
    staff_session_secret: Boolean(
      process.env.COMMANDER_STAFF_SESSION_SECRET || process.env.SUPABASE_JWT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY,
    ),
    dedicated_staff_session_secret: Boolean(process.env.COMMANDER_STAFF_SESSION_SECRET),
    // Required to verify hub-relay X-Probe-Ticket and sign/verify JWTs.
    supabase_jwt_secret: Boolean(process.env.SUPABASE_JWT_SECRET),
    supabase_url: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL),
    // PRESENT: the environment variable is a non-empty string. This stayed
    // true for the whole 2026-09-18 outage.
    supabase_service_role: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
    // ACCEPTED: Supabase let this key read this project, just now.
    supabase_service_role_valid: credential.valid,
    supabase_service_role_detail: credential.valid === false ? credential.detail : null,
  };
  const ready = detail.staff_session_secret && detail.supabase_jwt_secret && detail.supabase_url
    && detail.supabase_service_role && credential.valid === true;
  const auth = mayReadHealthDetail(req) ? { ready, ...detail } : { ready };
  const webpushConfigured = Boolean(
    String(process.env.VAPID_PRIVATE_KEY || '').trim()
    && String(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '').trim(),
  );
  // Direct Twilio webhook/REST credentials check (outbound SMS relay readiness also checks isTwilioConfigured / smsTransport in /api/readiness).
  const capabilities = {
    tin_crypto_configured: Boolean(String(process.env.ACCOUNTING_TOKEN_KEY || '').trim()),
    twilio_configured: Boolean(
      String(process.env.TWILIO_ACCOUNT_SID || '').trim()
      && String(process.env.TWILIO_AUTH_TOKEN || '').trim(),
    ),
    webpush_configured: webpushConfigured,
    stripe_configured: Boolean(String(process.env.STRIPE_SECRET_KEY || '').trim()),
  };

  return res.status(200).json({
    // 'degraded' when a key is configured and does NOT work. The header
    // comment says why this is not a 503.
    status: credential.valid === false ? 'degraded' : 'ok',
    service: 'smarter-poker-commander',
    version,
    request_id: reqId,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? 'development',
    timestamp: new Date().toISOString(),
    // Presence only: never expose VAPID or provider key values.
    webpush_configured: Boolean(process.env.VAPID_PRIVATE_KEY && process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY),
    capabilities,
    // Public: one boolean. Per-secret presence only for the probe (above).
    auth,
  });
}
