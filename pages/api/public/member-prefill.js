/**
 * Public Lobby / Counter QR Member Self-Pre-Fill API
 * GET  /api/public/member-prefill?venue=<id> - Validate commander-enabled venue and return club name
 * POST /api/public/member-prefill            - Submit player's own contact info and mint 15-min single-use code
 *
 * Strictly zero existing-member PII is ever returned. Pre-fill records expire
 * after 15 minutes and are consumed atomically at the desk via `/api/members/prefill`.
 */
// Auth: PUBLIC - player self-submitted lobby pre-fill form (15-min single-use code, strictly zero existing-member PII).
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]+/g;
// 32 unambiguous uppercase characters (omits I, O, 0, 1) -> unbiased byte & 31 selection.
const PREFILL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PREFILL_TTL_MS = 15 * 60 * 1000;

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
        .select('id, name, commander_enabled')
        .eq('id', venueId)
        .eq('commander_enabled', true)
        .maybeSingle();

      if (venueErr) {
        console.warn('[public/member-prefill] venue lookup error:', venueErr.message || venueErr);
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      if (!venue) {
        return res.status(404).json({ success: false, error: 'Club Not Found Or Not Enabled' });
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venue.id,
          venue_name: venue.name || 'Club Commander',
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

      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
        return res.status(400).json({ success: false, error: 'A Valid Email Address Is Required' });
      }

      const phone = typeof body.phone === 'string' ? body.phone.replace(CONTROL_CHAR_RE, '').trim() : '';
      const digits = phone.replace(/\D/g, '');
      if (!phone || phone.length > 32 || digits.length < 10 || digits.length > 15) {
        return res.status(400).json({ success: false, error: 'A Complete Phone Number (10 To 15 Digits) Is Required' });
      }

      const firstNameCheck = cleanOptionalName(body.first_name);
      const lastNameCheck = cleanOptionalName(body.last_name);
      if (!firstNameCheck.ok || !lastNameCheck.ok) {
        return res.status(400).json({ success: false, error: 'Names Must Be 80 Characters Or Fewer' });
      }

      const sb = getSupabase();
      const { data: venue, error: venueErr } = await sb
        .from('poker_venues')
        .select('id, name, commander_enabled')
        .eq('id', venueId)
        .eq('commander_enabled', true)
        .maybeSingle();

      if (venueErr) {
        console.warn('[public/member-prefill] venue verify error:', venueErr.message || venueErr);
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      if (!venue) {
        return res.status(404).json({ success: false, error: 'Club Not Found Or Not Enabled' });
      }

      const expiresAt = new Date(Date.now() + PREFILL_TTL_MS).toISOString();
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
