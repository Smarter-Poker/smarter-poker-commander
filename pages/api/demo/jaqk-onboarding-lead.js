/**
 * POST /api/commander/demo/jaqk-onboarding-lead
 *
 * Captures an explicit Club JAQK 24/7 Live Sample hand-raiser lead into
 * `commander_onboarding_leads`, bridges fault-isolated attribution to World Hub
 * `POST https://smarter.poker/api/growth/capture` (`action: 'capture_jaqk_demo_handraiser'`)
 * under a strict 2.5s AbortController timeout (never failing the response if
 * upstream times out, zero PII logged), and returns a pre-filled `/commander/register`
 * self-serve trial URL.
 */
// Auth: PUBLIC - rate-limited Club JAQK 24/7 sample hand-raiser capture endpoint
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DEFAULT_WORLD_HUB_ORIGIN,
  JAQK_OUTREACH_COOKIE_NAME,
  JAQK_OUTREACH_TOKEN_RE,
  isClubJaqkDemoEmail,
  isClubJaqkDemoPhone,
  normalizeProspectContactEmail,
  normalizeProspectCallbackPhone,
  mergeExploredDemoSurfaces,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

const DEFAULT_SUPABASE_URL = 'https://kuklfnapbkmacvwxktbh.supabase.co';
const HUB_CAPTURE_TIMEOUT_MS = 2500;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || DEFAULT_SUPABASE_URL;
    const key = requireServiceRoleKey('demo/jaqk-onboarding-lead');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function extractOutreachTokenFromReq(req) {
  const rawBodyToken =
    typeof req?.body?.outreach_token === 'string' && req.body.outreach_token.trim()
      ? req.body.outreach_token.trim()
      : typeof req?.body?.outreachToken === 'string' && req.body.outreachToken.trim()
        ? req.body.outreachToken.trim()
        : '';
  if (rawBodyToken) {
    return JAQK_OUTREACH_TOKEN_RE.test(rawBodyToken) ? rawBodyToken : null;
  }

  const rawCookieHeader =
    typeof req?.headers?.cookie === 'string'
      ? req.headers.cookie
      : Array.isArray(req?.headers?.cookie)
        ? req.headers.cookie.join('; ')
        : '';
  if (!rawCookieHeader) return null;

  const cookieName = JAQK_OUTREACH_COOKIE_NAME || 'sp_jaqk_outreach';
  for (const segment of rawCookieHeader.split(';')) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex === -1) continue;
    const name = segment.slice(0, eqIndex).trim();
    if (name !== cookieName) continue;
    const rawValue = segment.slice(eqIndex + 1).trim();
    if (!rawValue) continue;
    try {
      const decoded = decodeURIComponent(rawValue).replace(/^"|"$/g, '').trim();
      if (JAQK_OUTREACH_TOKEN_RE.test(decoded)) return decoded;
    } catch {
      continue;
    }
  }
  return null;
}

function cleanBoundedText(value, fallback, maxLen = 120) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

function parseOptionalTableCountText(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return '';
  const num = Number(raw);
  if (Number.isFinite(num) && num >= 1 && num <= 500) {
    return String(Math.round(num));
  }
  const clean = String(raw).replace(/[^0-9+-]/g, '').trim().slice(0, 16);
  return clean || '';
}

export async function dispatchJaqkHandraiserToWorldHub({
  venueName,
  contactName,
  email,
  phone,
  city,
  state,
  tableCount,
  vertical,
  rolePersona,
  exploredSurfaces,
  outreachToken,
  hubOrigin = process.env.WORLD_HUB_ORIGIN || process.env.NEXT_PUBLIC_WORLD_HUB_ORIGIN || DEFAULT_WORLD_HUB_ORIGIN,
  fetchImpl = globalThis.fetch,
  timeoutMs = HUB_CAPTURE_TIMEOUT_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false };
  const cleanOrigin = String(hubOrigin || DEFAULT_WORLD_HUB_ORIGIN).replace(/\/+$/, '');
  const endpoint = `${cleanOrigin}/api/growth/capture`;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        action: 'capture_jaqk_demo_handraiser',
        venueName,
        contactName,
        email: email || null,
        phone: phone || null,
        city,
        state,
        tableCount,
        ...(vertical ? { vertical } : {}),
        rolePersona,
        exploredSurfaces,
        outreachToken: outreachToken || null,
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    return { ok: Boolean(response && response.ok) };
  } catch {
    // Fault-isolated: never fail lead capture or log contact PII when upstream times out
    return { ok: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const ip = trustedClientAddress(req);
    const rl = checkMemoryRateLimit(`jaqk-onboarding-lead:${ip}`, 12, 60000);
    if (!rl.allowed) {
      return res.status(429).json({
        ok: false,
        error: 'Too Many Trial Setup Requests. Please Wait A Moment And Try Again.',
      });
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const rawVenueName = typeof (body.venue_name ?? body.venueName) === 'string'
      ? String(body.venue_name ?? body.venueName).replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim()
      : '';

    if (rawVenueName.length < 2 || rawVenueName.length > 120) {
      return res.status(400).json({
        ok: false,
        error: 'Please Enter A Valid Club Or Room Name (2-120 Characters).',
      });
    }

    const rawEmail = typeof body.email === 'string' ? body.email.trim() : '';
    if (rawEmail && isClubJaqkDemoEmail(rawEmail)) {
      return res.status(400).json({
        ok: false,
        error: 'Please Enter Your Real Work Email Address (Not demo@clubjaqk.com).',
      });
    }
    const cleanEmail = rawEmail ? normalizeProspectContactEmail(rawEmail) : null;
    if (rawEmail && !cleanEmail) {
      return res.status(400).json({
        ok: false,
        error: 'Please Enter A Valid Work Email Address.',
      });
    }

    const rawPhone = typeof body.phone === 'string' ? body.phone.trim() : '';
    if (rawPhone && isClubJaqkDemoPhone(rawPhone)) {
      return res.status(400).json({
        ok: false,
        error: 'Please Enter A Real Callback Phone Number.',
      });
    }
    const cleanPhone = rawPhone ? normalizeProspectCallbackPhone(rawPhone) : null;
    if (rawPhone && !cleanPhone) {
      return res.status(400).json({
        ok: false,
        error: 'Please Enter A Valid 10-15 Digit Phone Number.',
      });
    }

    if (!cleanEmail && !cleanPhone) {
      return res.status(400).json({
        ok: false,
        error: 'Please Provide A Valid Work Email Or Callback Phone Number.',
      });
    }

    const contactName = cleanBoundedText(body.contact_name ?? body.contactName, 'Club Manager', 100);
    const city = cleanBoundedText(body.city, '', 80);
    const rawState = cleanBoundedText(body.state, '', 32).toUpperCase();
    const state = /^[A-Z]{2}$/.test(rawState) ? rawState : '';
    const tableCount = parseOptionalTableCountText(body.table_count ?? body.tableCount);
    const rawVertical = typeof body.vertical === 'string'
      ? cleanBoundedText(body.vertical, '', 40).toLowerCase()
      : '';
    const isCharityVertical =
      rawVertical === 'charity' || rawVertical === 'charities' || /^charity(?:_|$)/.test(rawVertical);
    const rawVenueId = body.venue_id ?? body.venueId;
    const parsedVenueId =
      rawVenueId !== null && rawVenueId !== undefined && /^\d+$/.test(String(rawVenueId).trim())
        ? Number.parseInt(String(rawVenueId).trim(), 10)
        : null;
    const cleanVenueId =
      parsedVenueId && parsedVenueId > 0 && parsedVenueId !== 1996 ? parsedVenueId : null;
    const rolePersona = cleanBoundedText(body.role_persona ?? body.rolePersona, 'gm', 40).toLowerCase();
    const rawSurfaces = Array.isArray(body.explored_surfaces ?? body.exploredSurfaces)
      ? (body.explored_surfaces ?? body.exploredSurfaces)
      : [];
    const exploredSurfaces = mergeExploredDemoSurfaces(rawSurfaces, null, 12);
    const outreachToken = extractOutreachTokenFromReq(req);
    const carrySetup =
      body.carry_setup === true
      || body.carry_setup === '1'
      || body.carry_setup === 1
      || body.carrySetup === true
      || Boolean(typeof (body.stakes ?? body.tested_stakes) === 'string' && String(body.stakes ?? body.tested_stakes).trim());
    const cleanTestedStakes = carrySetup
      ? cleanBoundedText(
          body.stakes ?? body.tested_stakes ?? '',
          '$1/$2 NLH + $2/$5 NLH + $2/$2 PLO + Daily Deepstack',
          180,
        )
      : '';

    // commander_onboarding_leads.email is NOT NULL in Postgres; synthesize a deterministic
    // non-PII callback placeholder only when the prospect submitted phone-only.
    const phoneDigits = cleanPhone ? cleanPhone.replace(/\D/g, '') : '';
    const persistedEmail = cleanEmail || `callback-${phoneDigits || 'phone'}@leads.smarter.poker`;

    const notesParts = [
      `Persona: ${rolePersona}`,
      exploredSurfaces.length > 0
        ? `Explored Surfaces: ${exploredSurfaces.join(', ')}`
        : 'Explored Surfaces: dashboard',
    ];
    if (carrySetup && cleanTestedStakes) {
      notesParts.push(`Carry Setup: ${cleanTestedStakes}`);
    }
    if (outreachToken) {
      notesParts.push('Outreach Attribution Linked');
    }

    const nowIso = new Date().toISOString();
    const sb = getSupabase();
    const { data: insertedLead, error: insertErr } = await sb
      .from('commander_onboarding_leads')
      .insert({
        venue_name: rawVenueName,
        contact_name: contactName,
        email: persistedEmail,
        phone: cleanPhone,
        city: city || '',
        state: state || '',
        table_count: tableCount || null,
        status: 'demo_completed',
        demo_completed_at: nowIso,
        source: 'jaqk_live_demo',
        notes: notesParts.join(' | ').slice(0, 500),
        utm_source: 'club_jaqk_24x7',
        updated_at: nowIso,
      })
      .select('id')
      .maybeSingle();

    if (insertErr) {
      console.warn('[demo/jaqk-onboarding-lead] lead insert warning:', insertErr.code || 'DB_ERROR');
      return res.status(500).json({
        ok: false,
        error: 'Could Not Save Your Room Setup Details. Please Try Again.',
      });
    }

    await dispatchJaqkHandraiserToWorldHub({
      venueName: rawVenueName,
      contactName,
      email: cleanEmail,
      phone: cleanPhone,
      city: city || null,
      state: state || null,
      tableCount: tableCount || null,
      vertical: rawVertical || null,
      rolePersona,
      exploredSurfaces,
      outreachToken,
    });

    const params = new URLSearchParams();
    params.set('tier', isCharityVertical ? 'charity' : 'club');
    params.set('org', rawVenueName);
    if (city) {
      params.set('city', city);
    }
    if (state) {
      params.set('state', state);
    }
    if (tableCount) {
      params.set('tables', tableCount);
    }
    if (cleanEmail) {
      params.set('email', cleanEmail);
    }
    if (cleanPhone) {
      params.set('phone', cleanPhone);
    }
    if (cleanVenueId) {
      params.set('venue_id', String(cleanVenueId));
    }
    if (isCharityVertical) {
      params.set('vertical', 'charity');
    } else if (rawVertical) {
      params.set('vertical', rawVertical);
    }
    if (carrySetup) {
      params.set('carry_setup', '1');
      if (cleanTestedStakes) {
        params.set('stakes', cleanTestedStakes);
      }
    }
    if (outreachToken) {
      params.set('outreach', outreachToken);
    }
    const registerHref = `/commander/register?${params.toString()}`;

    return res.status(200).json({
      ok: true,
      lead_id: insertedLead?.id || null,
      register_href: registerHref,
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch {
      /* ignore reporting error */
    }
    console.warn('[demo/jaqk-onboarding-lead] unexpected error:', err?.code || 'ERR');
    if (!res.headersSent) {
      return res.status(500).json({ ok: false, error: 'Internal Server Error' });
    }
  }
}
