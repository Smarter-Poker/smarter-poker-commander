/**
 * Outbound Partner Webhooks: HMAC-SHA256 Signing, SSRF Guard, Retry Backoff,
 * and AES-256-GCM Secret Encryption at Rest (Phase 5 - P5-19)
 *
 * Security invariants:
 *  - Strict HTTPS-only target URL validation rejecting loopback, RFC1918 private,
 *    link-local, CGNAT, IPv6 loopback/ULA/link-local/IPv4-mapped, and `.local`/`.internal` hosts.
 *  - `signWebhookPayload` produces `t=<ts>,v1=<hmac-sha256-hex>`;
 *    `verifyWebhookSignature` compares with `crypto.timingSafeEqual`.
 *  - Exponential retry backoff: 30s, 2m, 10m, 30m, 2h -> `dead_letter` after 5 failures.
 *  - Signing secrets are encrypted at rest with AES-256-GCM derived via HKDF from
 *    `ACCOUNTING_TOKEN_KEY` (with `ACCOUNTING_TOKEN_KEY_PREVIOUS` rotation fallback)
 *    and bound to `(venueId, webhookId)` via AAD.
 */
import crypto from 'node:crypto';
import net from 'node:net';

export const WEBHOOK_KEY_ENV = 'ACCOUNTING_TOKEN_KEY';
export const WEBHOOK_KEY_PREVIOUS_ENV = 'ACCOUNTING_TOKEN_KEY_PREVIOUS';
export const MAX_WEBHOOK_ATTEMPTS = 5;
export const RETRY_BACKOFF_DELAYS_MS = Object.freeze([
  30 * 1000,       // Attempt 1 -> 30s
  2 * 60 * 1000,   // Attempt 2 -> 2m
  10 * 60 * 1000,  // Attempt 3 -> 10m
  30 * 60 * 1000,  // Attempt 4 -> 30m
  120 * 60 * 1000, // Attempt 5 -> 2h
]);

export const SUPPORTED_WEBHOOK_EVENTS = Object.freeze([
  'waitlist.joined',
  'waitlist.called',
  'waitlist.seated',
  'jackpot.verified',
  'day.closed',
  'tournament.started',
  'tournament.completed',
  'table.opened',
  'table.broken',
  'member.enrolled',
  'member.checked_in',
]);

export class PartnerWebhookError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'PartnerWebhookError';
    this.code = code;
  }
}

function isPrivateOrReservedIpv4(ip) {
  const parts = String(ip).split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true;                          // 0.0.0.0/8
  if (a === 10) return true;                         // 10.0.0.0/8
  if (a === 127) return true;                        // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true;           // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12
  if (a === 192 && b === 168) return true;           // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a >= 224) return true;                         // Multicast / reserved
  return false;
}

function isPrivateOrReservedIpv6(rawIp) {
  const ip = String(rawIp || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;
  if (ip === '::' || ip === '::1' || ip === '0:0:0:0:0:0:0:1' || ip === '0:0:0:0:0:0:0:0') {
    return true;
  }
  // IPv4-mapped IPv6 dotted form: ::ffff:127.0.0.1
  if (ip.startsWith('::ffff:')) {
    const rest = ip.slice('::ffff:'.length);
    if (net.isIPv4(rest)) {
      return isPrivateOrReservedIpv4(rest);
    }
    // Hex form: ::ffff:7f00:0001
    const hexParts = rest.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateOrReservedIpv4(ipv4);
      }
    }
    return true;
  }
  // Unique Local Addresses fc00::/7 (fc.. or fd..)
  if (/^f[cd][0-9a-f]{0,2}:/i.test(ip)) return true;
  // Link-Local fe80::/10 (fe80..febf)
  if (/^fe[89ab][0-9a-f]?:/i.test(ip)) return true;
  // Multicast ff00::/8
  if (/^ff[0-9a-f]{0,2}:/i.test(ip)) return true;
  return false;
}

/**
 * Strict SSRF-safe HTTPS-only URL validator for outbound partner webhooks.
 */
export function validateWebhookUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input || input.length > 2048) {
    return { valid: false, code: 'INVALID_URL', error: 'A valid HTTPS webhook URL is required' };
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return { valid: false, code: 'INVALID_URL', error: 'Malformed Webhook URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, code: 'HTTPS_REQUIRED', error: 'Webhook URL Must Use https://' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, code: 'CREDENTIALS_IN_URL', error: 'Webhook URL Must Not Embed Credentials' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname) {
    return { valid: false, code: 'INVALID_HOST', error: 'Webhook URL Hostname Is Missing' };
  }

  if (
    hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')
    || hostname.endsWith('.localdomain')
    || hostname === '0.0.0.0'
  ) {
    return { valid: false, code: 'SSRF_BLOCKED_HOST', error: 'Local And Internal Hostnames Are Forbidden' };
  }

  // Reject pure-integer or hex/octal obfuscated IPv4 hostnames (e.g., 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(hostname)) {
    return { valid: false, code: 'SSRF_BLOCKED_IP', error: 'Numeric IP Obfuscation Is Forbidden' };
  }

  const bareHost = hostname.replace(/^\[|\]$/g, '');
  const ipVersion = net.isIP(bareHost);
  if (ipVersion === 4) {
    if (isPrivateOrReservedIpv4(bareHost)) {
      return { valid: false, code: 'SSRF_BLOCKED_PRIVATE_IPV4', error: 'Private, Loopback, Or Link-Local IPv4 Addresses Are Forbidden' };
    }
  } else if (ipVersion === 6) {
    if (isPrivateOrReservedIpv6(bareHost)) {
      return { valid: false, code: 'SSRF_BLOCKED_PRIVATE_IPV6', error: 'Private, Loopback, ULA, Or Link-Local IPv6 Addresses Are Forbidden' };
    }
  } else if (!hostname.includes('.')) {
    // Reject single-label intranet hostnames (e.g., https://redis/hook)
    return { valid: false, code: 'SSRF_BLOCKED_HOST', error: 'Webhook URL Must Use A Public Fully Qualified Domain Name' };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

/**
 * Signs a webhook body string as `t=<timestampSec>,v1=<hmac-sha256-hex>`.
 */
export function signWebhookPayload(secret, timestampSec, bodyString) {
  const key = String(secret || '');
  if (!key) {
    throw new PartnerWebhookError('SIGNING_SECRET_REQUIRED', 'Webhook Signing Secret Is Required');
  }
  const ts = Math.floor(Number(timestampSec));
  if (!Number.isFinite(ts) || ts <= 0) {
    throw new PartnerWebhookError('INVALID_TIMESTAMP', 'Valid Unix Timestamp In Seconds Is Required');
  }
  const payload = typeof bodyString === 'string' ? bodyString : JSON.stringify(bodyString ?? {});
  const digest = crypto
    .createHmac('sha256', key)
    .update(`${ts}.${payload}`, 'utf8')
    .digest('hex');
  return `t=${ts},v1=${digest}`;
}

/**
 * Verifies a `t=<ts>,v1=<hex>` signature header in constant time using
 * `crypto.timingSafeEqual` and enforces replay timestamp tolerance.
 */
export function verifyWebhookSignature(
  secret,
  headerValue,
  bodyString,
  { nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300 } = {},
) {
  const key = String(secret || '');
  const header = String(headerValue || '').trim();
  if (!key || !header) {
    return { valid: false, code: 'MISSING_SIGNATURE' };
  }

  const parts = Object.fromEntries(
    header
      .split(',')
      .map((pair) => pair.trim().split('='))
      .filter((kv) => kv.length === 2),
  );
  const ts = Number(parts.t);
  const v1 = String(parts.v1 || '').toLowerCase();
  if (!Number.isFinite(ts) || ts <= 0 || !/^[0-9a-f]{64}$/.test(v1)) {
    return { valid: false, code: 'MALFORMED_SIGNATURE' };
  }

  if (Math.abs(Math.floor(nowSec) - ts) > Math.max(1, Number(toleranceSec) || 300)) {
    return { valid: false, code: 'TIMESTAMP_OUT_OF_RANGE' };
  }

  const payload = typeof bodyString === 'string' ? bodyString : JSON.stringify(bodyString ?? {});
  const expectedHex = crypto
    .createHmac('sha256', key)
    .update(`${ts}.${payload}`, 'utf8')
    .digest('hex');

  const actualBuf = Buffer.from(v1, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) {
    return { valid: false, code: 'SIGNATURE_MISMATCH' };
  }
  const ok = crypto.timingSafeEqual(actualBuf, expectedBuf);
  return ok ? { valid: true, timestampSec: ts } : { valid: false, code: 'SIGNATURE_MISMATCH' };
}

/**
 * Exponential retry delay in milliseconds for 1-indexed failure attempts:
 * 1 -> 30s, 2 -> 2m, 3 -> 10m, 4 -> 30m, 5 -> 2h.
 * Returns `null` once attempts exceed 5 (dead-letter).
 */
export function computeRetryDelayMs(attempt) {
  const n = Math.floor(Number(attempt));
  if (!Number.isFinite(n) || n < 1) return RETRY_BACKOFF_DELAYS_MS[0];
  if (n > MAX_WEBHOOK_ATTEMPTS) return null;
  return RETRY_BACKOFF_DELAYS_MS[n - 1];
}

export function getWebhookRetryDisposition(attempt) {
  const n = Math.floor(Number(attempt));
  const delayMs = computeRetryDelayMs(n);
  if (delayMs === null) {
    return { attempt: n, status: 'dead_letter', delayMs: null };
  }
  return { attempt: n, status: 'retry_scheduled', delayMs };
}

function parseBase64Key32(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return null;
  try {
    const buf = Buffer.from(clean, 'base64');
    return buf.length === 32 ? buf : null;
  } catch {
    return null;
  }
}

function deriveWebhookSubkey(rawKey) {
  return Buffer.from(
    crypto.hkdfSync('sha256', rawKey, Buffer.alloc(0), 'commander-partner-webhooks:secret-v1', 32),
  );
}

function buildWebhookAad({ venueId, webhookId = 'default' } = {}) {
  return Buffer.from(`${String(venueId)}|${String(webhookId)}|webhook_secret`, 'utf8');
}

export function generateWebhookSigningSecret() {
  return `whsec_${crypto.randomBytes(32).toString('hex')}`;
}

/**
 * Encrypts a webhook signing secret at rest using AES-256-GCM and `ACCOUNTING_TOKEN_KEY`.
 */
export function encryptWebhookSecret(plaintextSecret, binding, env = process.env) {
  const rawKey = parseBase64Key32(env?.[WEBHOOK_KEY_ENV]);
  if (!rawKey) {
    throw new PartnerWebhookError(
      'WEBHOOK_KEY_MISSING',
      'ACCOUNTING_TOKEN_KEY must be configured with 32 bytes to encrypt webhook secrets',
    );
  }
  const secret = String(plaintextSecret || '');
  if (!secret) {
    throw new PartnerWebhookError('SIGNING_SECRET_REQUIRED', 'Plaintext Secret Is Required');
  }
  const subkey = deriveWebhookSubkey(rawKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', subkey, iv);
  cipher.setAAD(buildWebhookAad(binding));
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}.${encrypted.toString('base64url')}.${tag.toString('base64url')}`;
}

/**
 * Decrypts a webhook signing secret at rest using `ACCOUNTING_TOKEN_KEY` (with
 * `ACCOUNTING_TOKEN_KEY_PREVIOUS` fallback).
 */
export function decryptWebhookSecret(ciphertext, binding, env = process.env) {
  const primary = parseBase64Key32(env?.[WEBHOOK_KEY_ENV]);
  const previous = parseBase64Key32(env?.[WEBHOOK_KEY_PREVIOUS_ENV]);
  const ring = [];
  if (primary) ring.push(primary);
  if (previous && (!primary || !previous.equals(primary))) ring.push(previous);
  if (ring.length === 0) {
    throw new PartnerWebhookError('WEBHOOK_KEY_MISSING', 'ACCOUNTING_TOKEN_KEY is not configured');
  }
  const raw = String(ciphertext || '');
  if (!raw.startsWith('v1:')) {
    throw new PartnerWebhookError('SECRET_UNREADABLE', 'Unsupported Webhook Secret Ciphertext Format');
  }
  const parts = raw.slice(3).split('.');
  if (parts.length !== 3) {
    throw new PartnerWebhookError('SECRET_UNREADABLE', 'Malformed Webhook Secret Ciphertext');
  }
  const iv = Buffer.from(parts[0], 'base64url');
  const body = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new PartnerWebhookError('SECRET_UNREADABLE', 'Invalid Webhook Secret Envelope');
  }

  const aad = buildWebhookAad(binding);
  for (const rawKey of ring) {
    try {
      const subkey = deriveWebhookSubkey(rawKey);
      const decipher = crypto.createDecipheriv('aes-256-gcm', subkey, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    } catch {
      // Try next key in rotation ring
    }
  }
  throw new PartnerWebhookError('SECRET_UNREADABLE', 'Webhook Secret Could Not Be Decrypted');
}

/**
 * Strips all secret fields before returning a webhook row to any client.
 */
export function sanitizeWebhookRow(row) {
  if (!row || typeof row !== 'object') return null;
  const {
    secret_ciphertext: _ct,
    signing_secret_encrypted: _sse,
    signing_secret: _ss,
    secret: _s,
    ...safe
  } = row;
  return safe;
}
