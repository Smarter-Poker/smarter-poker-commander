/**
 * Concurrency Control, Request Schema Validation, Server-Timing & PII Redaction
 *
 * Shared zero-dependency backend hardening primitives for Club Commander APIs:
 *  1. Optimistic Concurrency Control (`If-Match` / `X-Expected-Updated-At` CAS -> 409 CONFLICT)
 *  2. Declarative Request Body Schema Validation (`validateRequestBody`)
 *  3. RFC 6797 / W3C `Server-Timing` Response Header Helper (`createServerTimer`)
 *  4. Server-side `X-Idempotency-Key` Deduplication Cache (`beginIdempotentRequest`)
 *  5. PII Masking & Redaction (`maskPiiValue`, `redactRecordPii`) for W-2G / Title 31 / KYC
 */
import crypto from 'crypto';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ─── 1. Optimistic Concurrency Control (CAS) ─────────────────────────────── */

function normalizeTimestampMs(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const cleaned = String(raw).trim().replace(/^W\//i, '').replace(/^"(.*)"$/, '$1').trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (Number.isFinite(num) && cleaned !== '') return num;
  const parsed = Date.parse(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

export function extractExpectedUpdatedAt(req) {
  if (!req) return null;
  const headerVal =
    req.headers?.['x-expected-updated-at'] ||
    req.headers?.['if-match'] ||
    req.headers?.['If-Match'];
  if (headerVal) return String(headerVal).trim();
  const bodyVal = req.body?.expected_updated_at;
  if (bodyVal) return String(bodyVal).trim();
  return null;
}

/**
 * Checks whether the client's `If-Match` / `X-Expected-Updated-At` matches the
 * server's current `updated_at`. If the server row is strictly newer, sends
 * HTTP 409 with `server_state` and returns `false`.
 */
export function checkExpectedUpdatedAt(req, currentUpdatedAt, res, serverState = null) {
  const expectedRaw = extractExpectedUpdatedAt(req);
  if (!expectedRaw || expectedRaw === '*') return true;
  if (!currentUpdatedAt) return true;

  const expectedMs = normalizeTimestampMs(expectedRaw);
  const actualMs = normalizeTimestampMs(currentUpdatedAt);

  if (expectedMs !== null && actualMs !== null && actualMs > expectedMs) {
    if (res && typeof res.status === 'function') {
      res.status(409).json({
        success: false,
        error: {
          code: 'CONFLICT',
          message: 'Record Was Updated By Another Device — Refresh And Retry',
          expected_updated_at: expectedRaw,
          current_updated_at: currentUpdatedAt,
        },
        server_state: serverState,
      });
    }
    return false;
  }

  return true;
}

/* ─── 2. Declarative Request Schema Validator ─────────────────────────────── */

export function validateRequestBody(rawBody, schema = {}) {
  const body = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) ? rawBody : {};
  const value = {};
  const errors = [];

  for (const [field, rules] of Object.entries(schema)) {
    const raw = body[field];
    const isMissing = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');

    if (isMissing) {
      if (rules.required) {
        errors.push(`${field} is required`);
      } else if (rules.default !== undefined) {
        value[field] = typeof rules.default === 'function' ? rules.default() : rules.default;
      }
      continue;
    }

    switch (rules.type) {
      case 'string': {
        if (typeof raw !== 'string') {
          errors.push(`${field} must be a string`);
          break;
        }
        const trimmed = rules.trim === false ? raw : raw.trim();
        if (rules.minLength !== undefined && trimmed.length < rules.minLength) {
          errors.push(`${field} must be at least ${rules.minLength} characters`);
          break;
        }
        if (rules.maxLength !== undefined && trimmed.length > rules.maxLength) {
          errors.push(`${field} must be at most ${rules.maxLength} characters`);
          break;
        }
        if (rules.pattern && !rules.pattern.test(trimmed)) {
          errors.push(`${field} has invalid format`);
          break;
        }
        value[field] = trimmed;
        break;
      }
      case 'uuid': {
        const str = String(raw).trim();
        if (!UUID_RE.test(str)) {
          errors.push(`${field} must be a valid UUID`);
          break;
        }
        value[field] = str;
        break;
      }
      case 'number':
      case 'integer': {
        const n = Number(raw);
        if (!Number.isFinite(n)) {
          errors.push(`${field} must be a valid number`);
          break;
        }
        if (rules.type === 'integer' && !Number.isInteger(n)) {
          errors.push(`${field} must be an integer`);
          break;
        }
        if (rules.min !== undefined && n < rules.min) {
          errors.push(`${field} must be at least ${rules.min}`);
          break;
        }
        if (rules.max !== undefined && n > rules.max) {
          errors.push(`${field} must be at most ${rules.max}`);
          break;
        }
        value[field] = n;
        break;
      }
      case 'boolean': {
        if (typeof raw === 'boolean') {
          value[field] = raw;
        } else if (raw === 'true' || raw === '1' || raw === 1) {
          value[field] = true;
        } else if (raw === 'false' || raw === '0' || raw === 0) {
          value[field] = false;
        } else {
          errors.push(`${field} must be a boolean`);
        }
        break;
      }
      case 'enum': {
        const allowed = Array.isArray(rules.values) ? rules.values : [];
        if (!allowed.includes(raw)) {
          errors.push(`${field} must be one of: ${allowed.join(', ')}`);
          break;
        }
        value[field] = raw;
        break;
      }
      case 'array': {
        if (!Array.isArray(raw)) {
          errors.push(`${field} must be an array`);
          break;
        }
        if (rules.maxItems !== undefined && raw.length > rules.maxItems) {
          errors.push(`${field} must have at most ${rules.maxItems} items`);
          break;
        }
        value[field] = raw;
        break;
      }
      case 'object': {
        if (typeof raw !== 'object' || Array.isArray(raw)) {
          errors.push(`${field} must be an object`);
          break;
        }
        value[field] = raw;
        break;
      }
      default:
        value[field] = raw;
    }
  }

  return errors.length > 0 ? { ok: false, errors, value } : { ok: true, errors: [], value };
}

/* ─── 3. RFC Server-Timing Helper ─────────────────────────────────────────── */

export function createServerTimer(res) {
  const startedAt = Date.now();
  const marks = [];

  return {
    mark(name, durationMs) {
      const safeName = String(name || 'step').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'step';
      const dur = Math.max(0, Math.round(Number(durationMs) * 10) / 10);
      marks.push(`${safeName};dur=${dur}`);
    },
    async time(name, fn) {
      const t0 = Date.now();
      try {
        return await fn();
      } finally {
        this.mark(name, Date.now() - t0);
      }
    },
    flush() {
      const total = Math.max(0, Date.now() - startedAt);
      const headerValue = [...marks, `total;dur=${total}`].join(', ');
      if (res && typeof res.setHeader === 'function' && !res.headersSent) {
        res.setHeader('Server-Timing', headerValue);
      }
      return headerValue;
    },
  };
}

/* ─── 4. Bounded Server Idempotency Deduplication ─────────────────────────── */

const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const MAX_IDEMPOTENCY_ENTRIES = 5000;
const idempotencyStore = new Map();

function pruneIdempotencyStore(now) {
  for (const [k, v] of idempotencyStore.entries()) {
    if (now > v.expiresAt) idempotencyStore.delete(k);
  }
  while (idempotencyStore.size >= MAX_IDEMPOTENCY_ENTRIES) {
    const oldest = idempotencyStore.keys().next().value;
    if (oldest === undefined) break;
    idempotencyStore.delete(oldest);
  }
}

export function extractIdempotencyKey(req) {
  const raw =
    req?.headers?.['x-idempotency-key'] ||
    req?.headers?.['idempotency-key'] ||
    req?.headers?.['X-Idempotency-Key'] ||
    req?.body?.idempotency_key ||
    '';
  const trimmed = String(raw || '').trim();
  return trimmed.length >= 6 && trimmed.length <= 128 ? trimmed : null;
}

export function lookupIdempotentResponse(scope, key) {
  if (!key) return null;
  const cacheKey = `${scope}::${crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
  const entry = idempotencyStore.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    idempotencyStore.delete(cacheKey);
    return null;
  }
  return entry;
}

export function storeIdempotentResponse(scope, key, status, payload) {
  if (!key) return;
  const now = Date.now();
  pruneIdempotencyStore(now);
  const cacheKey = `${scope}::${crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
  idempotencyStore.set(cacheKey, {
    status: Number(status) || 200,
    payload,
    expiresAt: now + IDEMPOTENCY_TTL_MS,
  });
}

/* ─── 5. PII Auto-Masking & Role-Gated Redaction ──────────────────────────── */

export function maskPiiValue(value, kind = 'generic') {
  const raw = String(value ?? '').trim();
  if (!raw) return '';

  if (kind === 'ssn' || kind === 'tin') {
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 4) return '***-**-****';
    return `***-**-${digits.slice(-4)}`;
  }

  if (kind === 'phone') {
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 4) return '***-****';
    return `(***) ***-${digits.slice(-4)}`;
  }

  if (kind === 'email') {
    const [local, domain] = raw.split('@');
    if (!domain) return '***';
    const prefix = local.slice(0, 2);
    return `${prefix}${'*'.repeat(Math.max(2, local.length - 2))}@${domain}`;
  }

  if (kind === 'dl' || kind === 'id_number') {
    if (raw.length <= 4) return '****';
    return `${'*'.repeat(Math.min(8, raw.length - 4))}${raw.slice(-4)}`;
  }

  if (raw.length <= 4) return '****';
  return `${'*'.repeat(Math.min(8, raw.length - 4))}${raw.slice(-4)}`;
}

export function redactRecordPii(record = {}) {
  if (!record || typeof record !== 'object') return record;
  const out = { ...record };
  if (out.ssn) out.ssn = maskPiiValue(out.ssn, 'ssn');
  if (out.tin) out.tin = maskPiiValue(out.tin, 'tin');
  if (out.tax_id) out.tax_id = maskPiiValue(out.tax_id, 'tin');
  if (out.recipient_tin) out.recipient_tin = maskPiiValue(out.recipient_tin, 'tin');
  if (out.drivers_license) out.drivers_license = maskPiiValue(out.drivers_license, 'dl');
  if (out.id_number) out.id_number = maskPiiValue(out.id_number, 'dl');
  if (out.phone) out.phone = maskPiiValue(out.phone, 'phone');
  if (out.player_phone) out.player_phone = maskPiiValue(out.player_phone, 'phone');
  return out;
}

export default {
  extractExpectedUpdatedAt,
  checkExpectedUpdatedAt,
  validateRequestBody,
  createServerTimer,
  extractIdempotencyKey,
  lookupIdempotentResponse,
  storeIdempotentResponse,
  maskPiiValue,
  redactRecordPii,
};
