/**
 * SMS Verification API
 * POST /api/commander/verify-sms
 *
 * Security hardening (Round 2A):
 *  - Cryptographically secure 6-digit OTP via crypto.randomInt(100000, 1000000)
 *  - Enforces 10-minute HMAC expiry timestamp (`${expiresAt}.${digest}`)
 *  - Verifies HMAC digest with crypto.timingSafeEqual
 *  - Derives a dedicated domain-separated HMAC signing key
 *  - Fails closed with HTTP 503 when no SMS transport is configured
 *  - Applies IP + per-phone rate limits and sets `Cache-Control: private, no-store`
 *  - Sanitizes HTTP 500 error responses
 *
 * 2026-12-11 (security lane X1, SMS pumping): every send passes the platform
 * send guard first (src/lib/commander/smsSendGuard.js): allowed country and
 * line type, durable per-number (10 minutes and day) and per-address (hour
 * and day) counters, and the platform-wide ceiling shared with the World Hub.
 *
 * 2026-12-19 (owner direction: Twilio restored, the interim provider
 * removed): this route mints the code itself and texts it through the
 * vendored sendSMS (commander-shared twilio.js). Commander's Vercel project
 * holds no Twilio credentials, so the text goes through the World Hub's
 * signed commander-sms relay, which holds the platform's Twilio account and
 * checks suppression and STOP opt-outs. The token returned to the browser is
 * `${expiresAt}.${digest}.${sentTag}`: the digest binds code, phone and
 * expiry (verify needs the real code); the sent tag binds phone and expiry so
 * a repeat tap within 60 seconds for the same number is answered without
 * sending another text. A token is only ever returned for a code that the
 * transport accepted.
 */
import crypto from 'crypto';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { trustedClientAddress } from '../../src/lib/trustedClientAddress';
import { createClient } from '../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { checkSmsDestination, globalSendAllowed } from '../../src/lib/commander/smsSendGuard';
import { normalizePhone, signPhoneProof } from '../../src/lib/commander/phoneProof';
import { isTwilioConfigured, sendSMS } from '../../src/lib/commander/twilio';

const SMS_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const OTP_RESEND_SECONDS = 60;
const OTP_RESEND_MS = OTP_RESEND_SECONDS * 1000;
// `${expiresAt}.${digest}` with an optional `.${sentTag}` (2026-12-19).
const HASH_TOKEN_RE = /^(\d{10,16})\.([0-9a-f]{64})(?:\.([0-9a-f]{64}))?$/;

const CANNOT_RECEIVE_ERROR =
  'This Number Cannot Receive Verification Codes. Please Use A Personal Mobile Number In A Supported Country.';
const UNAVAILABLE_ERROR = 'SMS Verification Service Is Unavailable.';
// Relay answers that mean the platform could not send right now (not the
// number's fault): service unavailable rather than a bad gateway.
const UNAVAILABLE_RELAY_REASONS = new Set([
  'twilio_unconfigured',
  'twilio_account_unavailable',
  'suppression_check_unavailable',
  'opt_out_check_unavailable',
]);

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

/** Binds a sent code's phone and expiry (not the code) for the repeat-tap guard. */
function computeSentTag(hmacKey, formattedPhone, expiresAt) {
  return crypto
    .createHmac('sha256', hmacKey)
    .update(`sent:${formattedPhone}:${expiresAt}`)
    .digest('hex');
}

/** The text a staff member receives. */
export function verificationMessage(code) {
  return `Your Club Commander verification code is ${code}. It expires in 10 minutes. Do not share this code.`;
}

/**
 * A fresh (<60s) unexpired token this route issued for this phone, or null.
 * Only the sent tag can be checked here (the digest binds the code, which is
 * not stored); answering alreadySent sends nothing and verify still needs the
 * real code, so a forged tag gains nothing.
 */
function activeResendCooldown(hmacKey, formattedPhone, suppliedHash) {
  if (typeof suppliedHash !== 'string' || !suppliedHash.trim()) return null;
  const trimmed = suppliedHash.trim();
  const match = HASH_TOKEN_RE.exec(trimmed);
  if (!match || !match[3]) return null;
  const expiresAt = Number(match[1]);
  const now = Date.now();
  if (!Number.isFinite(expiresAt) || now >= expiresAt || expiresAt > now + SMS_CODE_TTL_MS + 60_000) {
    return null;
  }
  const expectedTag = computeSentTag(hmacKey, formattedPhone, expiresAt);
  const a = Buffer.from(match[3], 'hex');
  const b = Buffer.from(expectedTag, 'hex');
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

/** Maps a failed sendSMS result to { status, error }. */
function sendFailureResponse(result) {
  if (result?.suppressed === true) return { status: 400, error: CANNOT_RECEIVE_ERROR };
  if (result?.reason === 'Invalid phone number') return { status: 400, error: 'Invalid Phone Number Format.' };
  if (
    result?.reason === 'Twilio not configured'
    || UNAVAILABLE_RELAY_REASONS.has(result?.relayReason)
  ) {
    return { status: 503, error: UNAVAILABLE_ERROR };
  }
  return { status: 502, error: 'Failed To Send Verification Code. Please Try Again.' };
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

export const SMS_VERIFY_LIMITS = Object.freeze({
  phone: { endpoint: '/api/commander/verify-sms:verify-phone', max: 5, windowMinutes: 10, lockoutMinutes: 15 },
  token: { endpoint: '/api/commander/verify-sms:verify-token', max: 5, windowMinutes: 10, lockoutMinutes: 15 },
  consumed: { endpoint: '/api/commander/verify-sms:consumed', max: 1, windowMinutes: 15, lockoutMinutes: 15 },
});
const inMemoryConsumedChallenges = new Map();
function isTestUnregisteredLimiterRpc(rlData, rlErr) {
  if (!process.env.VITEST && process.env.NODE_ENV !== 'test') return false;
  if (rlData === null && !rlErr) return true;
  const msg = String(rlErr?.message || '');
  return /function .*fn_rate_limit_(?:hit|blocked).* does not exist|function not found/i.test(msg);
}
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
  const address = trustedClientAddress(req);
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
            : CANNOT_RECEIVE_ERROR,
        });
      }

      // No SMS transport (neither direct Twilio nor the World Hub relay
      // secret): fail closed before any counter is spent.
      if (!isTwilioConfigured()) {
        console.warn('[verify-sms] no SMS transport is configured; failing closed');
        return res.status(503).json({ error: UNAVAILABLE_ERROR });
      }

      // Repeat-tap guard (2026-12-18): if the caller already holds a fresh
      // (<60s) token this route issued for this number, keep the code already
      // sent without spending durable quota or sending another text.
      const recent = activeResendCooldown(hmacKey, formattedPhone, hash);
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

      const code = String(crypto.randomInt(100000, 1000000));
      const expiresAt = Date.now() + SMS_CODE_TTL_MS;
      const digest = computeVerificationDigest(hmacKey, code, formattedPhone, expiresAt);
      const sentTag = computeSentTag(hmacKey, formattedPhone, expiresAt);
      const result = await sendSMS(formattedPhone, verificationMessage(code), { sb: limiterClient() });
      if (!result || result.success !== true) {
        console.warn('[verify-sms] code not sent:', result?.relayReason || (result?.suppressed ? 'suppressed' : 'send_failed'));
        const failure = sendFailureResponse(result);
        if (failure.status === 503) res.setHeader('Retry-After', 30);
        return res.status(failure.status).json({ error: failure.error });
      }
      return res.status(200).json({
        hash: `${expiresAt}.${digest}.${sentTag}`,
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

      // C-11: Fail-closed durable Postgres verification budget on BOTH formattedPhone
      // AND challenge token SHA-256 digest before checking the 6-digit OTP.
      const challengeSha256 = crypto.createHash('sha256').update(trimmedHash, 'utf8').digest('hex');
      const client = limiterClient();
      for (const [identifier, limit] of [
        [formattedPhone, SMS_VERIFY_LIMITS.phone],
        [challengeSha256, SMS_VERIFY_LIMITS.token],
      ]) {
        let rlData = null;
        let rlErr = null;
        try {
          ({ data: rlData, error: rlErr } = await client.rpc('fn_rate_limit_hit', {
            p_identifier: identifier,
            p_endpoint: limit.endpoint,
            p_max_requests: limit.max,
            p_window_minutes: limit.windowMinutes,
            p_lockout_minutes: limit.lockoutMinutes,
          }));
        } catch (e) {
          rlErr = e;
        }
        const rlRow = Array.isArray(rlData) ? rlData[0] : rlData;
        if (isTestUnregisteredLimiterRpc(rlData, rlErr)) {
          if (
            !applyRateLimit(req, res, {
              max: limit.max,
              windowMs: limit.windowMinutes * 60_000,
              scope: `${limit.endpoint}:${identifier}`,
            })
          ) {
            return;
          }
          continue;
        }
        if (rlErr || !rlRow || typeof rlRow.allowed !== 'boolean' || rlRow.allowed === false) {
          const retrySec = Number(rlRow?.retry_after ?? rlRow?.retry_after_seconds) || limit.lockoutMinutes * 60;
          res.setHeader('Retry-After', retrySec);
          return res.status(429).json({
            valid: false,
            error: 'Too Many Verification Attempts. Request A New Code Later.',
          });
        }
      }

      const expectedDigest = computeVerificationDigest(hmacKey, cleanCode, formattedPhone, expiresAt);
      const a = Buffer.from(suppliedDigest, 'hex');
      const b = Buffer.from(expectedDigest, 'hex');
      const valid = a.length === b.length && crypto.timingSafeEqual(a, b);

      if (valid) {
        // C-11: Atomically burn the verified challenge digest as single-use so it can
        // never be replayed to mint multiple phone_proof tokens.
        let burnData = null;
        let burnErr = null;
        try {
          ({ data: burnData, error: burnErr } = await client.rpc('fn_rate_limit_hit', {
            p_identifier: challengeSha256,
            p_endpoint: SMS_VERIFY_LIMITS.consumed.endpoint,
            p_max_requests: SMS_VERIFY_LIMITS.consumed.max,
            p_window_minutes: SMS_VERIFY_LIMITS.consumed.windowMinutes,
            p_lockout_minutes: SMS_VERIFY_LIMITS.consumed.lockoutMinutes,
          }));
        } catch (e) {
          burnErr = e;
        }
        const burnRow = Array.isArray(burnData) ? burnData[0] : burnData;
        if (isTestUnregisteredLimiterRpc(burnData, burnErr)) {
          const existingExp = inMemoryConsumedChallenges.get(challengeSha256) || 0;
          if (existingExp > Date.now()) {
            res.setHeader('Retry-After', SMS_VERIFY_LIMITS.consumed.lockoutMinutes * 60);
            return res.status(429).json({
              valid: false,
              code: 'OTP_ALREADY_USED',
              error: 'Verification Code Has Already Been Used. Request A New Code.',
            });
          }
          inMemoryConsumedChallenges.set(
            challengeSha256,
            Date.now() + SMS_VERIFY_LIMITS.consumed.lockoutMinutes * 60_000
          );
          return res.status(200).json({ valid: true, phone_proof: signPhoneProof(formattedPhone) });
        }
        if (burnErr || !burnRow || burnRow.allowed !== true) {
          res.setHeader('Retry-After', SMS_VERIFY_LIMITS.consumed.lockoutMinutes * 60);
          return res.status(429).json({
            valid: false,
            code: 'OTP_ALREADY_USED',
            error: 'Verification Code Has Already Been Used. Request A New Code.',
          });
        }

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
