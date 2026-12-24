/**
 * Public Lobby / Counter QR Member Self-Pre-Fill API
 * GET  /api/public/member-prefill?venue=<id> - Validate commander-enabled venue and return club name
 * POST /api/public/member-prefill            - Submit player's own contact info and mint 15-min single-use code
 *
 * v2 (2026-12-13): the GET also returns the club's current Club Rules & Waiver
 * (version + text, the same source Add Member uses) and the POST may carry a
 * pre-signed waiver: { waiver_accepted: true, waiver_version, waiver_signature }
 * together with the signer's first and last name.
 * The signature is a PNG data URL bounded to the counter iPad's cap, stored only
 * on the pre-fill row (service-role only) and deleted with it. It is never
 * returned by this endpoint; only staff holding the code get it back.
 *
 * Strictly zero existing-member PII is ever returned. Pre-fill records expire
 * after 15 minutes and are consumed atomically at the desk via `/api/members/prefill`.
 */
// Auth: PUBLIC - player self-submitted lobby pre-fill form (15-min single-use code, strictly zero existing-member PII).
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { validatePrefillSignature } from '../../../src/lib/commander/prefillWaiverServer';
import { clubWaiver } from '../../../src/lib/commander/clubWaiver';

// A signature is at most 150,000 characters; nothing else in the body is large.
export const config = { api: { bodyParser: { sizeLimit: '200kb' } } };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]+/g;
// 32 unambiguous uppercase characters (omits I, O, 0, 1) -> unbiased byte & 31 selection.
const PREFILL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PREFILL_TTL_MS = 15 * 60 * 1000;
const CONSUMED_RETENTION_MS = 60 * 60 * 1000;
const PREFILL_SWEEP_BATCH_LIMIT = 200;

function isVenueEligibleForPublicPrefill(venue) {
  if (!venue || typeof venue !== 'object') return false;
  if (venue.commander_enabled !== true) return false;
  if (venue.is_active === false) return false;
  if (venue.is_suppressed === true) return false;
  if (venue.canonical_venue_id !== null && venue.canonical_venue_id !== undefined) return false;
  return true;
}

function normalizePrefillPhone(rawPhone) {
  const cleaned = typeof rawPhone === 'string' ? rawPhone.replace(CONTROL_CHAR_RE, '').trim() : '';
  const digits = cleaned.replace(/\D/g, '');
  if (!cleaned || cleaned.length > 32 || digits.length < 10 || digits.length > 15) {
    return null;
  }
  if (cleaned.startsWith('+')) {
    return `+${digits}`;
  }
  if (digits.length === 10) {
    return `+1${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('1')) {
    return `+${digits}`;
  }
  return `+${digits}`;
}

export const PREFILL_VENUE_IP_LIMIT = Object.freeze({
  endpoint: 'public:member-prefill:venue-ip',
  max: 15,
  windowMinutes: 15,
  lockoutMinutes: 15,
});
export const PREFILL_GLOBAL_IP_LIMIT = Object.freeze({
  endpoint: 'public:member-prefill:ip',
  max: 30,
  windowMinutes: 15,
  lockoutMinutes: 15,
});

function extractClientIp(req) {
  // The limiter's rule: x-real-ip, else the rightmost forwarded hop. The
  // leftmost X-Forwarded-For value is whatever the caller wrote.
  const ip = String(trustedClientAddress(req) || 'unknown').trim().slice(0, 64);
  return ip || 'unknown';
}

async function checkDurablePrefillRateLimit(sb, ip, venueId) {
  if (typeof sb?.rpc !== 'function') return { unavailable: true };
  try {
    const checks = [
      sb.rpc('fn_rate_limit_hit', {
        p_identifier: `ip:${ip}:v:${venueId}`,
        p_endpoint: PREFILL_VENUE_IP_LIMIT.endpoint,
        p_max_requests: PREFILL_VENUE_IP_LIMIT.max,
        p_window_minutes: PREFILL_VENUE_IP_LIMIT.windowMinutes,
        p_lockout_minutes: PREFILL_VENUE_IP_LIMIT.lockoutMinutes,
      }),
      sb.rpc('fn_rate_limit_hit', {
        p_identifier: `ip:${ip}`,
        p_endpoint: PREFILL_GLOBAL_IP_LIMIT.endpoint,
        p_max_requests: PREFILL_GLOBAL_IP_LIMIT.max,
        p_window_minutes: PREFILL_GLOBAL_IP_LIMIT.windowMinutes,
        p_lockout_minutes: PREFILL_GLOBAL_IP_LIMIT.lockoutMinutes,
      }),
    ];
    const results = await Promise.all(checks);
    for (const { data, error } of results) {
      if (error || !data || typeof data.allowed !== 'boolean') {
        return { unavailable: true };
      }
      if (data.allowed === false) {
        return { ok: false, retryAfter: Math.max(1, Number(data.retry_after) || 900) };
      }
    }
    return { ok: true };
  } catch {
    return { unavailable: true };
  }
}

async function purgeStalePrefills(sb, venueId, nowMs) {
  try {
    const nowIso = new Date(nowMs).toISOString();
    const consumedCutoffIso = new Date(nowMs - CONSUMED_RETENTION_MS).toISOString();
    // Sweep expired prefill rows globally (bounded & indexed on expires_at)
    // so transient PII from quiet venues is purged promptly as well.
    const { data: expiredRows, error: expSelErr } = await sb
      .from('commander_member_prefills')
      .select('id')
      .lt('expires_at', nowIso)
      .order('expires_at', { ascending: true })
      .limit(PREFILL_SWEEP_BATCH_LIMIT);
    if (expSelErr) {
      console.warn('[public/member-prefill] expired select warning:', expSelErr.message || expSelErr);
    } else if (Array.isArray(expiredRows) && expiredRows.length > 0) {
      const expiredIds = expiredRows.map((r) => r?.id).filter(Boolean);
      if (expiredIds.length > 0) {
        const { error: expDelErr } = await sb
          .from('commander_member_prefills')
          .delete()
          .in('id', expiredIds);
        if (expDelErr) {
          console.warn('[public/member-prefill] expired purge warning:', expDelErr.message || expDelErr);
        }
      }
    }
    const { error: consDelErr } = await sb
      .from('commander_member_prefills')
      .delete()
      .eq('venue_id', venueId)
      .lt('consumed_at', consumedCutoffIso);
    if (consDelErr) {
      console.warn('[public/member-prefill] consumed purge warning:', consDelErr.message || consDelErr);
    }
  } catch (err) {
    console.warn('[public/member-prefill] stale purge warning:', err?.message || err);
  }
}

async function loadVenueWaiver(sb, venueId) {
  const { data, error } = await sb
    .from('commander_venue_settings')
    .select('desk_customization, house_rules')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) {
    console.warn('[public/member-prefill] waiver settings warning:', error.message || error);
    return null;
  }
  return clubWaiver(data || null);
}

/** Parse the optional pre-signed waiver. { present: false } | { ok: true, ... } | { ok: false, status, code, error }. */
export function parsePrefillWaiverInput(body) {
  const touched = body.waiver_accepted !== undefined
    || body.waiver_signature !== undefined
    || body.waiver_version !== undefined;
  if (!touched) return { present: false };
  if (body.waiver_accepted !== true) {
    return { present: true, ok: false, status: 400, code: 'WAIVER_AGREEMENT_REQUIRED', error: 'Tick I Agree To Pre-Sign The Club Waiver' };
  }
  const version = typeof body.waiver_version === 'string' ? body.waiver_version.trim() : '';
  if (!version || version.length > 32) {
    return { present: true, ok: false, status: 400, code: 'WAIVER_VERSION_REQUIRED', error: 'Waiver Version Is Missing. Reload The Page And Sign Again.' };
  }
  const sig = validatePrefillSignature(body.waiver_signature);
  if (!sig.ok) {
    return { present: true, ok: false, status: sig.code === 'WAIVER_SIGNATURE_TOO_LARGE' ? 413 : 400, code: sig.code, error: sig.error };
  }
  return { present: true, ok: true, version, signature: sig.value };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/member-prefill');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function generatePrefillCode() {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += PREFILL_ALPHABET[bytes[i] & 31];
  }
  return code;
}

function parsePositiveInt(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const s = String(Array.isArray(raw) ? raw[0] : raw).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function cleanOptionalName(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, value: null };
  const cleaned = raw.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return { ok: true, value: null };
  if (cleaned.length > 80) return { ok: false, value: null };
  return { ok: true, value: cleaned };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;

      const venueId = parsePositiveInt(req.query?.venue ?? req.query?.venue_id);
      if (!venueId) {
        return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
      }

      const sb = getSupabase();
      const { data: venue, error: venueErr } = await sb
        .from('poker_venues')
        .select('id, name, commander_enabled, is_active, is_suppressed, canonical_venue_id')
        .eq('id', venueId)
        .eq('commander_enabled', true)
        .maybeSingle();

      if (venueErr) {
        console.warn('[public/member-prefill] venue lookup error:', venueErr.message || venueErr);
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      if (!isVenueEligibleForPublicPrefill(venue)) {
        return res.status(404).json({ success: false, error: 'Club Not Found Or Not Enabled' });
      }

      const waiver = await loadVenueWaiver(sb, venueId);
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venue.id,
          venue_name: venue.name || 'Club Commander',
          // Only offer pre-signing when the club asks for a waiver at enrollment.
          waiver: waiver && waiver.required && waiver.method !== 'paper' ? { version: waiver.version, text: waiver.text } : null,
        },
      });
    }

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const venueId = parsePositiveInt(body.venue_id ?? body.venue);
      if (!venueId) {
        return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
      }

      const sb = getSupabase();
      const clientIp = extractClientIp(req);
      const durableLimit = await checkDurablePrefillRateLimit(sb, clientIp, venueId);
      if (durableLimit.unavailable) {
        return res.status(503).json({
          success: false,
          code: 'RATE_LIMIT_UNAVAILABLE',
          error: 'Registration Rate Limiter Is Temporarily Unavailable. Please Try Again Shortly.',
        });
      }
      if (!durableLimit.ok) {
        res.setHeader('Retry-After', String(durableLimit.retryAfter));
        return res.status(429).json({
          success: false,
          code: 'RATE_LIMITED',
          error: 'Too Many Pre-Fill Requests. Please Wait A Few Minutes And Try Again.',
        });
      }

      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
        return res.status(400).json({ success: false, error: 'A Valid Email Address Is Required' });
      }

      const phone = normalizePrefillPhone(body.phone);
      if (!phone) {
        return res.status(400).json({ success: false, error: 'A Complete Phone Number (10 To 15 Digits) Is Required' });
      }

      const firstNameCheck = cleanOptionalName(body.first_name);
      const lastNameCheck = cleanOptionalName(body.last_name);
      if (!firstNameCheck.ok || !lastNameCheck.ok) {
        return res.status(400).json({ success: false, error: 'Names Must Be 80 Characters Or Fewer' });
      }

      const waiverInput = parsePrefillWaiverInput(body);
      if (waiverInput.present && !waiverInput.ok) {
        return res.status(waiverInput.status).json({ success: false, code: waiverInput.code, error: waiverInput.error });
      }
      // The desk compares this name with the member being added, so a signature
      // without a name could be put on anybody's record.
      if (waiverInput.present && (!firstNameCheck.value || !lastNameCheck.value)) {
        return res.status(400).json({
          success: false,
          code: 'WAIVER_SIGNER_REQUIRED',
          error: 'Enter Your First And Last Name To Sign The Waiver',
        });
      }

      const { data: venue, error: venueErr } = await sb
        .from('poker_venues')
        .select('id, name, commander_enabled, is_active, is_suppressed, canonical_venue_id')
        .eq('id', venueId)
        .eq('commander_enabled', true)
        .maybeSingle();

      if (venueErr) {
        console.warn('[public/member-prefill] venue verify error:', venueErr.message || venueErr);
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      if (!isVenueEligibleForPublicPrefill(venue)) {
        return res.status(404).json({ success: false, error: 'Club Not Found Or Not Enabled' });
      }

      let waiverColumns = {};
      if (waiverInput.present) {
        const current = await loadVenueWaiver(sb, venueId);
        if (!current) {
          return res.status(503).json({
            success: false,
            code: 'WAIVER_UNAVAILABLE',
            error: 'Club Waiver Is Temporarily Unavailable. Please Try Again Shortly.',
          });
        }
        if (!current.required) {
          return res.status(400).json({
            success: false,
            code: 'WAIVER_NOT_ENABLED',
            error: 'This Club Does Not Collect A Waiver At Sign-Up',
          });
        }
        if (current.version !== waiverInput.version) {
          return res.status(409).json({
            success: false,
            code: 'WAIVER_VERSION_CHANGED',
            error: 'The Club Updated Its Waiver. Please Read The New Version And Sign Again.',
            data: { waiver: { version: current.version, text: current.text } },
          });
        }
        waiverColumns = {
          waiver_accepted: true,
          waiver_version: current.version,
          waiver_signer_name: `${firstNameCheck.value} ${lastNameCheck.value}`,
          waiver_signature_data: waiverInput.signature,
          waiver_signed_at: new Date().toISOString(),
        };
      }

      const nowMs = Date.now();
      await purgeStalePrefills(sb, venueId, nowMs);

      const expiresAt = new Date(nowMs + PREFILL_TTL_MS).toISOString();
      let created = null;
      let lastError = null;

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const code = generatePrefillCode();
        const { data: row, error: insertErr } = await sb
          .from('commander_member_prefills')
          .insert({
            venue_id: venueId,
            code,
            email,
            phone,
            first_name: firstNameCheck.value,
            last_name: lastNameCheck.value,
            expires_at: expiresAt,
            ...waiverColumns,
          })
          .select('code, expires_at')
          .maybeSingle();

        if (!insertErr && row) {
          created = row;
          lastError = null;
          break;
        }
        lastError = insertErr;
        if (String(insertErr?.code || '') === '23505') {
          continue;
        }
        break;
      }

      if (lastError || !created) {
        console.warn('[public/member-prefill] insert error:', lastError?.message || 'unknown');
        return res.status(500).json({ success: false, error: 'Could Not Save Pre-Fill Registration' });
      }

      const venueName = venue.name || 'Club Commander';
      return res.status(201).json({
        success: true,
        data: {
          code: created.code,
          expires_at: created.expires_at || expiresAt,
          venue_name: venueName,
          qr_payload: `PREFILL:${venueId}:${created.code}`,
          waiver_presigned: waiverColumns.waiver_accepted === true,
          ...(waiverColumns.waiver_version ? { waiver_version: waiverColumns.waiver_version } : {}),
        },
      });
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] public/member-prefill:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
