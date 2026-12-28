/**
 * First-Visit Express Door Pre-Registration & Check-In QR Pass API (P6-18)
 * GET  /api/public/express-preregister?venue_id=<int>
 * POST /api/public/express-preregister
 * (Also reachable via /api/commander/public/express-preregister through World Hub's proxy)
 *
 * Authenticates via the player's World Hub Supabase Bearer JWT (`sb.auth.getUser(token)`):
 *   - GET returns venue house rules, existing venue member pass (if already enrolled),
 *     or prefilled contact details from the authenticated player's Smarter.Poker profile.
 *   - POST idempotently returns the player's existing `commander_members` pass for `venue_id`
 *     OR creates their pre-populated `commander_members` record using ONLY verified
 *     `commander-schema-manifest.json` columns (`CMD-<venueId>-<hex>` `qr_code` and
 *     `PREFIX-NNNNN` `member_number`) so Cage, Brush Desk, and Kiosk scanners recognize
 *     the QR pass immediately with zero manual re-keying.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { kioskMembershipNeedsPayment } from '../../../src/lib/commander/kioskMembership';
import { buildMemberDigitalPassUrl } from '../../../src/lib/commander/memberPassToken';
import {
  evaluateMemberExclusionRecord,
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/express-preregister');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]+/g;

const SAFE_MEMBER_SELECT = [
  'id',
  'venue_id',
  'user_id',
  'member_number',
  'qr_code',
  'card_version',
  'first_name',
  'last_name',
  'email',
  'phone',
  'membership_tier',
  'membership_status',
  'membership_active',
  'waiver_signed_at',
  'waiver_version',
  'notes',
  'created_at',
].join(', ');

function extractBearerToken(req) {
  const raw = req.headers?.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (typeof header !== 'string') return '';
  const trimmed = header.trim();
  if (!/^Bearer\s+/i.test(trimmed)) return '';
  return trimmed.replace(/^Bearer\s+/i, '').trim();
}

function parsePositiveInt(raw) {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const s = String(val ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function escapeIlike(val) {
  return String(val || '').replace(/[\\%_]/g, '\\$&');
}

function normalizePhone(rawPhone) {
  if (typeof rawPhone !== 'string') return null;
  const cleaned = rawPhone.replace(CONTROL_CHAR_RE, '').trim();
  const digits = cleaned.replace(/\D/g, '');
  if (!cleaned || cleaned.length > 32 || digits.length < 10 || digits.length > 15) {
    return null;
  }
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return `+${digits}`;
}

export function validateExpressPreregisterInput(body, fallbackEmail = '') {
  const b = body && typeof body === 'object' ? body : {};
  const firstName = String(b.first_name || '').replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  const lastName = String(b.last_name || '').replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  const rawEmail = String(b.email || fallbackEmail || '').replace(CONTROL_CHAR_RE, '').trim().toLowerCase();
  const phone = normalizePhone(String(b.phone || ''));
  const houseRulesAccepted = b.house_rules_accepted === true || b.consent === true;

  if (!firstName || firstName.length > 80) {
    return { ok: false, error: 'First Name Is Required (Max 80 Characters)' };
  }
  if (!lastName || lastName.length > 80) {
    return { ok: false, error: 'Last Name Is Required (Max 80 Characters)' };
  }
  if (!phone) {
    return { ok: false, error: 'Valid 10-Digit Mobile Phone Number Is Required' };
  }
  if (!rawEmail || rawEmail.length > 200 || !EMAIL_RE.test(rawEmail)) {
    return { ok: false, error: 'Valid Email Address Is Required' };
  }
  if (!houseRulesAccepted) {
    return { ok: false, error: 'Accept Venue House Rules To Mint Your Express Door QR Pass' };
  }

  return {
    ok: true,
    value: {
      first_name: firstName,
      last_name: lastName,
      phone,
      email: rawEmail,
    },
  };
}

function buildPassResponseDto(member, venue) {
  const paymentRequired = kioskMembershipNeedsPayment(venue?.venue_type)
    && member?.membership_active === false
    && String(member?.membership_status || '').toLowerCase() === 'expired';
  let digitalPassUrl = null;
  try {
    digitalPassUrl = buildMemberDigitalPassUrl(member);
  } catch {
    digitalPassUrl = null;
  }
  return {
    id: member.id,
    venue_id: member.venue_id,
    venue_name: venue?.name || 'Poker Room',
    member_number: member.member_number,
    qr_code: member.qr_code,
    first_name: member.first_name,
    last_name: member.last_name,
    membership_tier: member.membership_tier || 'standard',
    membership_status: member.membership_status,
    membership_active: Boolean(member.membership_active),
    membership_payment_required: paymentRequired,
    waiver_signed_at: member.waiver_signed_at || null,
    digital_pass_url: digitalPassUrl,
  };
}

async function loadEligibleVenue(sb, venueId) {
  const { data: venue, error: venueErr } = await sb
    .from('poker_venues')
    .select('id, name, city, state, venue_type, commander_enabled, is_active, is_suppressed, canonical_venue_id')
    .eq('id', venueId)
    .maybeSingle();
  if (venueErr) throw venueErr;
  if (
    !venue
    || venue.commander_enabled === false
    || venue.is_active === false
    || venue.is_suppressed === true
    || (venue.canonical_venue_id !== null && venue.canonical_venue_id !== undefined && Number(venue.canonical_venue_id) !== Number(venueId))
  ) {
    return null;
  }
  return venue;
}

async function verifyExistingMemberCompliance(sb, member, venueId) {
  const status = String(member?.membership_status || '').toLowerCase();
  if (status === 'banned' || status === 'suspended') {
    return { ok: false, status: 403, code: 'MEMBER_RESTRICTED', message: 'Your Venue Membership Is Restricted. Please See Management.' };
  }
  const noteCheck = evaluateMemberExclusionRecord({ member });
  if (noteCheck?.excluded) {
    return { ok: false, status: 403, code: 'SELF_EXCLUDED', message: 'Self-Exclusion Active At This Venue.' };
  }
  const rg = await checkPlayerSelfExclusion(sb, {
    venueId,
    memberId: member.id,
    playerId: member.user_id || null,
  });
  if (rg?.unavailable) {
    return { ok: false, status: 503, code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE };
  }
  if (rg?.excluded) {
    return { ok: false, status: 403, code: 'SELF_EXCLUDED', message: 'Self-Exclusion Active At This Venue.' };
  }
  return { ok: true };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Or POST Allowed' },
      });
    }

    const limitTier = req.method === 'POST' ? LIMITS.write : LIMITS.read;
    if (!applyRateLimit(req, res, limitTier)) return;

    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Sign In To Smarter.Poker To Access Express Door Pre-Registration' },
      });
    }

    const sb = getSupabase();
    const { data: authData, error: authErr } = await sb.auth.getUser(token);
    const user = authData?.user;
    if (authErr || !user?.id) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Invalid Or Expired Authentication Token' },
      });
    }

    const venueId = parsePositiveInt(
      req.method === 'GET' ? (req.query?.venue_id ?? req.query?.venue) : (req.body?.venue_id ?? req.query?.venue_id)
    );
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Required' },
      });
    }

    const venue = await loadEligibleVenue(sb, venueId);
    if (!venue) {
      return res.status(404).json({
        success: false,
        error: { code: 'VENUE_NOT_FOUND', message: 'Venue Not Available For Express Door Pre-Registration' },
      });
    }

    // Check existing linked commander_members record for (venue_id, user.id)
    const { data: existingRows, error: existingErr } = await sb
      .from('commander_members')
      .select(SAFE_MEMBER_SELECT)
      .eq('venue_id', venueId)
      .eq('user_id', user.id)
      .order('created_at', { ascending: true })
      .limit(1);
    if (existingErr) throw existingErr;

    const existingMember = Array.isArray(existingRows) && existingRows.length > 0 ? existingRows[0] : null;

    if (req.method === 'GET') {
      let houseRules = '';
      try {
        const { data: settingsRow, error: sErr } = await sb
          .from('commander_venue_settings')
          .select('house_rules')
          .eq('venue_id', venueId)
          .maybeSingle();
        if (sErr) console.warn('[public/express-preregister] settings lookup warning:', sErr.message);
        if (typeof settingsRow?.house_rules === 'string') {
          houseRules = settingsRow.house_rules.trim();
        }
      } catch { /* optional in minimal mocks */ }

      if (existingMember) {
        const comp = await verifyExistingMemberCompliance(sb, existingMember, venueId);
        if (!comp.ok) {
          return res.status(comp.status).json({
            success: false,
            error: { code: comp.code, message: comp.message },
          });
        }
        const passDto = buildPassResponseDto(existingMember, venue);
        return res.status(200).json({
          success: true,
          data: {
            already_registered: true,
            venue: { id: venue.id, name: venue.name, city: venue.city, state: venue.state },
            house_rules: houseRules,
            member: passDto,
            qr_code: passDto.qr_code,
            member_number: passDto.member_number,
          },
        });
      }

      let prefill = {
        first_name: '',
        last_name: '',
        email: user.email || '',
        phone: '',
      };
      try {
        const { data: profile, error: pErr } = await sb
          .from('profiles')
          .select('first_name, last_name, full_name, display_name, email, phone')
          .eq('id', user.id)
          .maybeSingle();
        if (pErr) console.warn('[public/express-preregister] profile lookup warning:', pErr.message);
        if (profile) {
          let fn = String(profile.first_name || '').trim();
          let ln = String(profile.last_name || '').trim();
          if ((!fn || !ln) && typeof profile.full_name === 'string' && profile.full_name.trim()) {
            const parts = profile.full_name.trim().split(/\s+/);
            if (!fn) fn = parts[0] || '';
            if (!ln && parts.length > 1) ln = parts.slice(1).join(' ');
          }
          prefill = {
            first_name: fn,
            last_name: ln,
            email: String(profile.email || user.email || '').trim(),
            phone: String(profile.phone || '').trim(),
          };
        }
      } catch { /* non-fatal in minimal test mocks */ }

      return res.status(200).json({
        success: true,
        data: {
          already_registered: false,
          venue: { id: venue.id, name: venue.name, city: venue.city, state: venue.state },
          house_rules: houseRules,
          prefill,
          member: null,
        },
      });
    }

    // POST: Idempotently return existing member pass if already enrolled for (venue_id, user.id)
    if (existingMember) {
      const comp = await verifyExistingMemberCompliance(sb, existingMember, venueId);
      if (!comp.ok) {
        return res.status(comp.status).json({
          success: false,
          error: { code: comp.code, message: comp.message },
        });
      }
      const passDto = buildPassResponseDto(existingMember, venue);
      return res.status(200).json({
        success: true,
        data: {
          already_registered: true,
          member: passDto,
          qr_code: passDto.qr_code,
          member_number: passDto.member_number,
        },
      });
    }

    const parsed = validateExpressPreregisterInput(req.body, user.email || '');
    if (!parsed.ok) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: parsed.error },
      });
    }
    const { first_name: firstName, last_name: lastName, phone, email } = parsed.value;

    // Fail-closed Responsible Gaming self-exclusion check BEFORE creating any member record
    const rgCheck = await checkPlayerSelfExclusion(sb, {
      venueId,
      playerId: user.id,
      playerPhone: phone,
      playerEmail: email,
    });
    if (rgCheck?.unavailable) {
      return res.status(503).json({
        success: false,
        error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
      });
    }
    if (rgCheck?.excluded) {
      return res.status(403).json({
        success: false,
        error: { code: 'SELF_EXCLUDED', message: 'Cannot Complete Pre-Registration Due To An Active Self-Exclusion' },
      });
    }

    // Guard against unlinked existing desk cards sharing the same phone or email (zero PII leaked)
    const digits10 = phone.replace(/\D/g, '').slice(-10);
    const [byPhoneRes, byEmailRes] = await Promise.all([
      sb
        .from('commander_members')
        .select('id, user_id')
        .eq('venue_id', venueId)
        .ilike('phone', `%${escapeIlike(digits10)}%`)
        .limit(1),
      sb
        .from('commander_members')
        .select('id, user_id')
        .eq('venue_id', venueId)
        .ilike('email', escapeIlike(email))
        .limit(1),
    ]);
    if (byPhoneRes.error) throw byPhoneRes.error;
    if (byEmailRes.error) throw byEmailRes.error;

    if ((byPhoneRes.data && byPhoneRes.data.length > 0) || (byEmailRes.data && byEmailRes.data.length > 0)) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'EXISTING_DESK_RECORD',
          message: 'A Club Card With Your Contact Info Already Exists At This Venue - Show Your ID At The Desk To Link Your Card',
        },
      });
    }

    const paymentRequired = kioskMembershipNeedsPayment(venue.venue_type);
    const prefix = String(venue.name || 'CLUB')
      .replace(/[^A-Za-z]/g, '')
      .substring(0, 4)
      .toUpperCase() || 'CLUB';

    const { count, error: countErr } = await sb
      .from('commander_members')
      .select('id', { count: 'exact', head: true })
      .eq('venue_id', venueId);
    if (countErr) throw countErr;

    const nowIso = new Date().toISOString();
    const qrCode = `CMD-${venueId}-${crypto.randomUUID().split('-')[0]}`;
    const baseSeq = (count || 0) + 1;

    const insertPayload = {
      venue_id: venueId,
      user_id: user.id,
      qr_code: qrCode,
      first_name: firstName,
      last_name: lastName,
      email,
      phone,
      membership_tier: 'standard',
      membership_status: paymentRequired ? 'expired' : 'active',
      membership_active: !paymentRequired,
      time_balance_minutes: 0,
      waiver_signed_at: nowIso,
      waiver_signer_name: `${firstName} ${lastName}`.slice(0, 120),
      waiver_version: 'express-v1',
      notes: `[Express Door Pre-Registration ${nowIso}] House Rules Accepted Online Via Smarter.Poker World Hub.`,
    };

    let createdMember = null;
    for (let attempt = 0; attempt < 5 && !createdMember; attempt++) {
      insertPayload.member_number = attempt < 3
        ? `${prefix}-${String(baseSeq + attempt).padStart(5, '0')}`
        : `${prefix}-${crypto.randomUUID().split('-')[0].slice(0, 6).toUpperCase()}`;

      const { data: inserted, error: insErr } = await sb
        .from('commander_members')
        .insert(insertPayload)
        .select(SAFE_MEMBER_SELECT)
        .maybeSingle();

      if (!insErr && inserted) {
        createdMember = inserted;
        break;
      }

      if (insErr && String(insErr.code) === '23505') {
        const errText = `${insErr.message || ''} ${insErr.details || ''} ${insErr.constraint || ''}`.toLowerCase();
        if (errText.includes('user_id')) {
          // Concurrent request for the same user_id won the race: return that member idempotently
          const { data: concurrentRow, error: concErr } = await sb
            .from('commander_members')
            .select(SAFE_MEMBER_SELECT)
            .eq('venue_id', venueId)
            .eq('user_id', user.id)
            .maybeSingle();
          if (concErr) throw concErr;
          if (concurrentRow) {
            const passDto = buildPassResponseDto(concurrentRow, venue);
            return res.status(200).json({
              success: true,
              data: {
                already_registered: true,
                member: passDto,
                qr_code: passDto.qr_code,
                member_number: passDto.member_number,
              },
            });
          }
        }
        continue;
      }

      if (insErr) throw insErr;
    }

    if (!createdMember) {
      return res.status(500).json({
        success: false,
        error: { code: 'INSERT_FAILED', message: 'Could Not Complete Express Pre-Registration. Please See The Front Desk.' },
      });
    }

    const passDto = buildPassResponseDto(createdMember, venue);
    return res.status(201).json({
      success: true,
      data: {
        already_registered: false,
        member: passDto,
        qr_code: passDto.qr_code,
        member_number: passDto.member_number,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[public/express-preregister] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Express Door Pre-Registration Unavailable' },
      });
    }
  }
}
