/**
 * SMS Verification API
 * POST /api/commander/verify-sms
 *
 * Security hardening (Round 2A):
 *  - Cryptographically secure 6-digit OTP via crypto.randomInt(100000, 1000000)
 *  - Enforces 10-minute HMAC expiry timestamp (`${expiresAt}.${digest}`)
 *  - Verifies HMAC digest with crypto.timingSafeEqual
 *  - Derives a dedicated domain-separated HMAC signing key
 *  - Fails closed with HTTP 503 when Twilio is unconfigured
 *  - Applies IP + per-phone rate limits and sets `Cache-Control: private, no-store`
 *  - Sanitizes HTTP 500 error responses
 */
import crypto from 'crypto';
import twilio from 'twilio';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { smsStatusCallbackUrl } from '../../../src/lib/commander/smsSafety';

const SMS_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const HASH_TOKEN_RE = /^(\d{10,16})\.([0-9a-f]{64})$/;
const PRELUDE_TOKEN_RE = /^prelude\.(\d{10,16})\.([0-9a-f]{64})$/;
const PRELUDE_API_BASE = 'https://api.prelude.dev';

function getPreludeApiKey() {
  return (process.env.PRELUDE_API_KEY || '').trim();
}

let _twilioClient = null;
function getTwilioClient() {
  if (_twilioClient) return _twilioClient;
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (sid && token) {
    _twilioClient = twilio(sid, token);
  }
  return _twilioClient;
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
    process.env.TWILIO_AUTH_TOKEN ||
    process.env.SUPABASE_JWT_SECRET;
  if (!fallbackBase) return null;
  return crypto.createHmac('sha256', fallbackBase).update('commander:verify-sms:v1').digest();
}

function normalizePhone(rawPhone) {
  if (typeof rawPhone !== 'string') return null;
  const trimmed = rawPhone.trim();
  if (!trimmed || trimmed.length > 32) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (trimmed.startsWith('+') && digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }
  return null;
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

async function sendPreludeOtp(apiKey, formattedPhone) {
  const res = await fetch(`${PRELUDE_API_BASE}/v2/verification`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      target: { type: 'phone_number', value: formattedPhone },
      options: { code_size: 6, preferred_channel: 'sms' },
    }),
    signal: AbortSignal.timeout(10000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body?.message || body?.error || `Prelude HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  if (body?.status === 'blocked') {
    const err = new Error(`Prelude blocked verification (${body?.reason || 'policy'})`);
    err.status = 400;
    throw err;
  }
  return body;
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
      // Additional per-phone throttle to prevent SMS toll pumping
      if (!applyRateLimit(req, res, { max: 3, windowMs: 10 * 60_000, scope: `:sms-send:${formattedPhone}` })) {
        return;
      }

      const preludeApiKey = getPreludeApiKey();
      if (preludeApiKey) {
        const expiresAt = Date.now() + SMS_CODE_TTL_MS;
        const digest = computePreludeTokenDigest(hmacKey, formattedPhone, expiresAt);
        const tokenHash = `prelude.${expiresAt}.${digest}`;
        await sendPreludeOtp(preludeApiKey, formattedPhone);
        return res.status(200).json({ hash: tokenHash, expires_in_seconds: SMS_CODE_TTL_MS / 1000 });
      }

      const twilioClient = getTwilioClient();
      const fromNumber = process.env.TWILIO_PHONE_NUMBER;
      if (!twilioClient || !fromNumber) {
        console.warn('[verify-sms] Neither Prelude nor Twilio is configured — failing closed');
        return res.status(503).json({ error: 'SMS Verification Service Is Unavailable.' });
      }

      // Cryptographically secure 6-digit OTP
      const verificationCode = crypto.randomInt(100000, 1000000).toString();
      const expiresAt = Date.now() + SMS_CODE_TTL_MS;
      const digest = computeVerificationDigest(hmacKey, verificationCode, formattedPhone, expiresAt);
      const tokenHash = `${expiresAt}.${digest}`;

      await twilioClient.messages.create({
        body: `Your Smarter.Poker Commander verification code is: ${verificationCode}. It expires in 10 minutes.`,
        from: fromNumber,
        to: formattedPhone,
        statusCallback: smsStatusCallbackUrl(),
      });

      return res.status(200).json({ hash: tokenHash, expires_in_seconds: SMS_CODE_TTL_MS / 1000 });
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
          return res.status(200).json({ valid: true });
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
        return res.status(200).json({ valid: true });
      }
      return res.status(400).json({ valid: false, error: 'Invalid Verification Code.' });
    }

    return res.status(400).json({ error: 'Invalid Action.' });
  } catch (error) {
    console.error('[verify-sms] Error:', error?.message || error);
    return res.status(500).json({ error: 'Failed To Process Verification.' });
  }
}
