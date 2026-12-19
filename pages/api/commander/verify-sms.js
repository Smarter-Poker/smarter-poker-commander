/**
 * SMS Verification API
 * POST /api/commander/verify-sms
 *
 * Security hardening (Round 2A):
 *  - Cryptographically secure 6-digit OTP via crypto.randomInt(100000, 1000000)
 *  - Enforces 10-minute HMAC expiry timestamp (`${expiresAt}.${digest}`)
 *  - Verifies HMAC digest with crypto.timingSafeEqual
 *  - Derives a dedicated domain-separated HMAC signing key
 *  - Fails closed with HTTP 503 when Prelude is unconfigured
 *  - Applies IP + per-phone rate limits and sets `Cache-Control: private, no-store`
 *
 * 2026-12-11 (security lane X1, SMS pumping): codes go through Prelude only
 * (the Twilio fallback is retired), after the platform send guard
 * (src/lib/commander/smsSendGuard.js): allowed country and line type, durable
 * per-number (10 minutes and day) and per-address (hour and day) counters,
 * and the platform-wide ceiling shared with the World Hub. Prelude receives
 * the caller's address and user agent as anti-fraud signals.
 *  - Sanitizes HTTP 500 error responses
 */
import crypto from 'crypto';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { checkSmsDestination, globalSendAllowed, preludeSignalsFor } from '../../../src/lib/commander/smsSendGuard';
import { normalizePhone, signPhoneProof } from '../../../src/lib/commander/phoneProof';

const SMS_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const OTP_RESEND_SECONDS = 60;
const OTP_RESEND_MS = OTP_RESEND_SECONDS * 1000;
const HASH_TOKEN_RE = /^(\d{10,16})\.([0-9a-f]{64})$/;
const PRELUDE_TOKEN_RE = /^prelude\.(\d{10,16})\.([0-9a-f]{64})$/;
const PRELUDE_API_BASE = 'https://api.prelude.dev';

function getPreludeApiKey() {
  return (process.env.PRELUDE_API_KEY || '').trim();
}

/**
 * Derive a dedicated HMAC key for SMS verification tokens.
 */
function getSmsHmacKey() {
  const dedicated = process.env.COMMANDER_SMS_HMAC_SECRET || process.env.SMS_VERIFICATION_SECRET;
  if (dedicated) {
    return crypto.createHmac('sha256', dedicated).update('commander:verify-sms:v1').digest();
  }
  const fallbackBase =
    process.env.COMMANDER_STAFF_SESSION_SECRET ||
    process.env.SUPABASE_JWT_SECRET;
  if (!fallbackBase) return null;
  return crypto.createHmac('sha256', fallbackBase).update('commander:verify-sms:v1').digest();
}


function computeVerificationDigest(hmacKey, code, formattedPhone, expiresAt) {
  return crypto
    .createHmac('sha256', hmacKey)
    .update(`${code}:${formattedPhone}:${expiresAt}`)
    .digest('hex');
}

function computePreludeTokenDigest(hmacKey, formattedPhone, expiresAt) {
  return crypto
    .createHmac('sha256', hmacKey)
    .update(`prelude:${formattedPhone}:${expiresAt}`)
    .digest('hex');
}

async function sendPreludeOtp(apiKey, formattedPhone, signals = {}) {
  const res = await fetch(`${PRELUDE_API_BASE}/v2/verification`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      target: { type: 'phone_number', value: formattedPhone },
      options: { code_size: 6, preferred_channel: 'sms' },
      ...(Object.keys(signals).length > 0 ? { signals } : {}),
    }),
    signal: AbortSignal.timeout(10000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body?.message || body?.error || `Prelude HTTP ${res.status}`);
    err.status = res.status;
    err.code = body?.code || null;
    err.retryAfter = Number(res.headers?.get?.('retry-after')) || null;
    throw err;
  }
  if (body?.status === 'blocked') {
    const err = new Error(`Prelude blocked verification (${body?.reason || 'policy'})`);
    err.status = 400;
    err.code = 'blocked';
    throw err;
  }
  return body;
}

function activePreludeResendCooldown(hmacKey, formattedPhone, suppliedHash) {
  if (typeof suppliedHash !== 'string' || !suppliedHash.trim()) return null;
  const trimmed = suppliedHash.trim();
  const match = PRELUDE_TOKEN_RE.exec(trimmed);
  if (!match) return null;
  const expiresAt = Number(match[1]);
  const suppliedDigest = match[2];
  const now = Date.now();
  if (!Number.isFinite(expiresAt) || now >= expiresAt || expiresAt > now + SMS_CODE_TTL_MS + 60_000) {
    return null;
  }
  const expectedDigest = computePreludeTokenDigest(hmacKey, formattedPhone, expiresAt);
  const a = Buffer.from(suppliedDigest, 'hex');
  const b = Buffer.from(expectedDigest, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const sentAt = expiresAt - SMS_CODE_TTL_MS;
  const elapsedMs = now - sentAt;
  if (elapsedMs < 0 || elapsedMs >= OTP_RESEND_MS) return null;
  const retryAfter = Math.max(1, Math.ceil((OTP_RESEND_MS - elapsedMs) / 1000));
  return {
    hash: trimmed,
    retryAfter,
    expires_in_seconds: Math.max(1, Math.round((expiresAt - now) / 1000)),
  };
}

async function checkPreludeOtp(apiKey, formattedPhone, cleanCode) {
  const res = await fetch(`${PRELUDE_API_BASE}/v2/verification/check`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      target: { type: 'phone_number', value: formattedPhone },
      code: cleanCode,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body?.message || body?.error || `Prelude check HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return {
    approved: body?.status === 'success',
    expired: body?.status === 'expired_or_not_found',
  };
}

// Durable send limits (Postgres, fn_rate_limit_hit). Per number: the same 3
// per 10 minutes the in-memory limit states. Per caller address: 10 an hour,
// which a room registering several staff phones from one connection stays
// under and a script walking a number range does not.
export const SMS_SEND_LIMITS = Object.freeze({
  phone: { endpoint: 'commander/verify-sms:send:phone', max: 3, windowMinutes: 10, lockoutMinutes: 10 },
  phoneDay: { endpoint: 'commander/verify-sms:send:phone-day', max: 8, windowMinutes: 1440, lockoutMinutes: 1440 },
  address: { endpoint: 'commander/verify-sms:send:address', max: 10, windowMinutes: 60, lockoutMinutes: 60 },
  addressDay: { endpoint: 'commander/verify-sms:send:address-day', max: 20, windowMinutes: 1440, lockoutMinutes: 1440 },
});

let _limiterClient = null;
function limiterClient() {
  if (!_limiterClient) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _limiterClient = createClient(url, requireServiceRoleKey('commander/verify-sms'));
  }
  return _limiterClient;
}

/** { ok: true } | { ok: false, retry } | { unavailable: true } */
async function durableSendLimit(req, formattedPhone) {
  // The platform-set address: x-real-ip, else the rightmost forwarded hop
  // (the leftmost x-forwarded-for value is whatever the client wrote).
  const realIp = typeof req.headers?.['x-real-ip'] === 'string' ? req.headers['x-real-ip'].trim() : '';
  const fwd = req.headers?.['x-forwarded-for'];
  const lastHop = typeof fwd === 'string' ? fwd.split(',').pop().trim() : '';
  const address = realIp || lastHop || req.socket?.remoteAddress || 'unknown';
  const phoneKey = crypto.createHash('sha256').update(`sms-send|${formattedPhone}`).digest('hex').slice(0, 32);
  try {
    const client = limiterClient();
    const checks = [
      ['phone', phoneKey, SMS_SEND_LIMITS.phone],
      ['phone', phoneKey, SMS_SEND_LIMITS.phoneDay],
      ['address', address, SMS_SEND_LIMITS.address],
      ['address', address, SMS_SEND_LIMITS.addressDay],
    ];
    let worst = 0;
    for (const [kind, identifier, limit] of checks) {
      const { data, error } = await client.rpc('fn_rate_limit_hit', {
        p_identifier: `${kind}:${identifier}`,
        p_endpoint: limit.endpoint,
        p_max_requests: limit.max,
        p_window_minutes: limit.windowMinutes,
        p_lockout_minutes: limit.lockoutMinutes,
      });
      if (error || !data || typeof data.allowed !== 'boolean') {
        console.error('[verify-sms] send limiter unavailable:', error?.message || error || 'no answer');
        return { unavailable: true };
      }
      if (data.allowed === false) worst = Math.max(worst, Number(data.retry_after) || limit.lockoutMinutes * 60);
    }
    if (worst > 0) return { ok: false, retry: worst };
    const global = await globalSendAllowed(client);
    if (global === 'unavailable') return { unavailable: true };
    if (global !== 'ok') return { ok: false, retry: 3600, global: true };
    return { ok: true };
  } catch (e) {
    console.error('[verify-sms] send limiter unavailable:', e?.message || e);
    return { unavailable: true };
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  if (!applyRateLimit(req, res, LIMITS.auth)) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const { action, phone, code, hash } = req.body || {};

  if (!phone || typeof phone !== 'string') {
    return res.status(400).json({ error: 'Phone Number Is Required.' });
  }

  const formattedPhone = normalizePhone(phone);
  if (!formattedPhone) {
    return res.status(400).json({ error: 'Invalid Phone Number Format.' });
  }

  const hmacKey = getSmsHmacKey();
  if (!hmacKey) {
    console.warn('[verify-sms] SMS verification HMAC secret is not configured');
    return res.status(503).json({ error: 'SMS Verification Service Is Unavailable.' });
  }

  try {
    if (action === 'send') {
      // Destination first: refused numbers cost nothing and count nothing.
      const destination = checkSmsDestination(formattedPhone);
      if (!destination.ok) {
        return res.status(400).json({
          error: destination.reason === 'invalid'
            ? 'Invalid Phone Number Format.'
            : 'This Number Cannot Receive Verification Codes. Please Use A Personal Mobile Number In A Supported Country.',
        });
      }

      // Repeat-tap guard (2026-12-18): if the caller already holds a fresh
      // (<60s) HMAC-verified Prelude token for this number, keep the code
      // already sent without spending durable quota or triggering a Prelude 429.
      const recent = activePreludeResendCooldown(hmacKey, formattedPhone, hash);
      if (recent) {
        return res.status(200).json({
          hash: recent.hash,
          alreadySent: true,
          retryAfter: recent.retryAfter,
          expires_in_seconds: recent.expires_in_seconds,
          message: 'Code Already Sent. Check Your Messages.',
        });
      }

      // Additional per-phone throttle to prevent SMS toll pumping
      if (!applyRateLimit(req, res, { max: 3, windowMs: 10 * 60_000, scope: `:sms-send:${formattedPhone}` })) {
        return;
      }

      // 2026-12-08 (wave 2): the limits above live in one server instance's
      // memory, so they reset on every deploy and are multiplied by however
      // many instances are warm. This route sends a paid text message to any
      // number for anyone, which is what SMS-pumping fraud looks for. The
      // same limits are now also counted in the database, per phone number
      // and per caller address, and a limiter that cannot answer refuses.
      const durable = await durableSendLimit(req, formattedPhone);
      if (durable.unavailable) {
        res.setHeader('Retry-After', 30);
        return res.status(503).json({ error: 'SMS Verification Service Is Unavailable.' });
      }
      if (!durable.ok) {
        res.setHeader('Retry-After', durable.retry);
        return res.status(429).json({ error: 'Too Many Verification Requests. Please Try Again Later.' });
      }

      const preludeApiKey = getPreludeApiKey();
      if (!preludeApiKey) {
        console.warn('[verify-sms] PRELUDE_API_KEY is not configured; failing closed');
        return res.status(503).json({ error: 'SMS Verification Service Is Unavailable.' });
      }
      const expiresAt = Date.now() + SMS_CODE_TTL_MS;
      const digest = computePreludeTokenDigest(hmacKey, formattedPhone, expiresAt);
      const tokenHash = `prelude.${expiresAt}.${digest}`;
      try {
        await sendPreludeOtp(preludeApiKey, formattedPhone, preludeSignalsFor(req));
      } catch (preludeErr) {
        if (preludeErr?.status === 429 || preludeErr?.code === 'too_many_requests') {
          const retryAfter = Math.max(1, Math.min(OTP_RESEND_SECONDS, Number(preludeErr.retryAfter) || OTP_RESEND_SECONDS));
          return res.status(200).json({
            hash: tokenHash,
            alreadySent: true,
            retryAfter,
            expires_in_seconds: SMS_CODE_TTL_MS / 1000,
            message: 'Code Already Sent. Check Your Messages.',
          });
        }
        if (preludeErr?.status === 400 || preludeErr?.code === 'blocked') {
          return res.status(400).json({
            error: 'This Number Cannot Receive Verification Codes. Please Use A Personal Mobile Number In A Supported Country.',
          });
        }
        throw preludeErr;
      }
      return res.status(200).json({
        hash: tokenHash,
        retryAfter: OTP_RESEND_SECONDS,
        expires_in_seconds: SMS_CODE_TTL_MS / 1000,
      });
    }

    if (action === 'verify') {
      if (!code || !hash || typeof hash !== 'string') {
        return res.status(400).json({ error: 'Code And Hash Are Required.' });
      }

      const cleanCode = String(code).trim();
      if (!/^\d{6}$/.test(cleanCode)) {
        return res.status(400).json({ valid: false, error: 'Invalid Verification Code.' });
      }

      const trimmedHash = hash.trim();
      const preludeMatch = PRELUDE_TOKEN_RE.exec(trimmedHash);
      if (preludeMatch) {
        const expiresAt = Number(preludeMatch[1]);
        const suppliedDigest = preludeMatch[2];
        const now = Date.now();
        if (!Number.isFinite(expiresAt) || now > expiresAt || expiresAt > now + SMS_CODE_TTL_MS + 60_000) {
          return res.status(400).json({ valid: false, error: 'Verification Code Has Expired.' });
        }
        const expectedDigest = computePreludeTokenDigest(hmacKey, formattedPhone, expiresAt);
        const a = Buffer.from(suppliedDigest, 'hex');
        const b = Buffer.from(expectedDigest, 'hex');
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          return res.status(400).json({ valid: false, error: 'Invalid Verification Token.' });
        }
        const preludeApiKey = getPreludeApiKey();
        if (!preludeApiKey) {
          return res.status(503).json({ valid: false, error: 'SMS Verification Service Is Unavailable.' });
        }
        const check = await checkPreludeOtp(preludeApiKey, formattedPhone, cleanCode);
        if (check.expired) {
          return res.status(400).json({ valid: false, error: 'Verification Code Has Expired.' });
        }
        if (check.approved) {
          return res.status(200).json({ valid: true, phone_proof: signPhoneProof(formattedPhone) });
        }
        return res.status(400).json({ valid: false, error: 'Invalid Verification Code.' });
      }

      const match = HASH_TOKEN_RE.exec(trimmedHash);
      if (!match) {
        return res.status(400).json({ valid: false, error: 'Invalid Verification Token.' });
      }

      const expiresAt = Number(match[1]);
      const suppliedDigest = match[2];
      const now = Date.now();

      if (!Number.isFinite(expiresAt) || now > expiresAt || expiresAt > now + SMS_CODE_TTL_MS + 60_000) {
        return res.status(400).json({ valid: false, error: 'Verification Code Has Expired.' });
      }

      const expectedDigest = computeVerificationDigest(hmacKey, cleanCode, formattedPhone, expiresAt);
      const a = Buffer.from(suppliedDigest, 'hex');
      const b = Buffer.from(expectedDigest, 'hex');
      const valid = a.length === b.length && crypto.timingSafeEqual(a, b);

      if (valid) {
        return res.status(200).json({ valid: true, phone_proof: signPhoneProof(formattedPhone) });
      }
      return res.status(400).json({ valid: false, error: 'Invalid Verification Code.' });
    }

    return res.status(400).json({ error: 'Invalid Action.' });
  } catch (error) {
    console.error('[verify-sms] Error:', error?.message || error);
    return res.status(500).json({ error: 'Failed To Process Verification.' });
  }
}
