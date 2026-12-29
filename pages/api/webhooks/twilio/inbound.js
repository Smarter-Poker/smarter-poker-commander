/**
 * Twilio Two-Way Inbound SMS Waitlist Webhook
 * POST /api/commander/webhooks/twilio/inbound
 *
 * Security & Reliability:
 *  - Verifies Twilio HMAC-SHA1 signature with crypto.timingSafeEqual (fail-closed 403/500) BEFORE rate limiting
 *  - Enforces Cache-Control: private, no-store
 *  - Enforces post-signature rate limiting keyed by sender From phone (never blocking Twilio shared egress IPs)
 *  - Uses indexed RPC commander_lookup_phone_last10 + deterministic multi-tenant venue routing
 *  - Responds with XML-escaped TwiML (Content-Type: text/xml)
 */
import crypto from 'crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  checkPlayerSelfExclusion,
  buildPhoneLookupVariants,
} from '../../../../src/lib/commander/selfExclusionGuard';
import { waitlistCapacity, WAITLIST_FULL_MESSAGE } from '../../../../src/lib/commander/venueSettings';
import { nextWaitlistPosition, normalizeStakes } from '../../../../src/lib/commander/waitlistPosition';
import { emitServerVenuePulse } from '../../../../src/lib/commander/venueRealtimePulse';
import {
  normalizePlayerLocale,
  formatLocalizedWaitlistSms,
} from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';
import {
  classifyInboundFreerollSms,
  processFreerollSmsReply,
} from '../../../../src/lib/commander/freerollSmsReplyProcessor';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('webhooks/twilio/inbound');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function verifyTwilioSignature(authToken, receivedSig, candidateUrls, params) {
  const sortedKeys = Object.keys(params || {}).sort();
  const paramString = sortedKeys.reduce((acc, key) => acc + key + String(params[key] ?? ''), '');
  const receivedBuf = Buffer.from(String(receivedSig), 'utf8');

  for (const url of candidateUrls) {
    const expectedSig = crypto
      .createHmac('sha1', authToken)
      .update(Buffer.from(url + paramString, 'utf8'))
      .digest('base64');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (expectedBuf.length === receivedBuf.length && crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
      return true;
    }
  }
  return false;
}

function normalizePhoneLast10(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 10) return '';
  return digits.slice(-10);
}

function buildPhoneScopedRateLimitReq(req, fromPhone) {
  const digits = String(fromPhone || '').replace(/\D/g, '');
  const key = `twilio-from:${digits ? digits.slice(-10) : 'unknown'}`;
  return {
    ...req,
    headers: {
      ...(req?.headers || {}),
      'x-real-ip': key,
      'x-forwarded-for': key,
    },
    socket: {
      ...(req?.socket || {}),
      remoteAddress: key,
    },
  };
}

function formatGameLabel(gameType, stakes) {
  const st = String(stakes || '').trim();
  const gt = String(gameType || 'NLH').trim().toUpperCase();
  return [st, gt].filter(Boolean).join(' ') || 'Poker Waitlist';
}

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Extracts an optional explicit club prefix from an inbound SMS body:
 *   "@LODGE JOIN 1/2 NLH", "#12 STATUS", "[LODGE] 1", or "CLUB:LODGE LEAVE"
 */
export function extractInboundClubPrefix(bodyText) {
  const trimmed = String(bodyText ?? '').trim();
  if (!trimmed) return { clubCode: null, commandBody: '' };

  const bracketMatch = trimmed.match(/^\[([A-Za-z0-9_-]{1,32})\]\s*([\s\S]+)$/);
  if (bracketMatch) {
    return { clubCode: bracketMatch[1].trim(), commandBody: bracketMatch[2].trim() };
  }

  const symbolMatch = trimmed.match(/^(?:@|#)([A-Za-z0-9_-]{1,32})\s+([\s\S]+)$/);
  if (symbolMatch) {
    return { clubCode: symbolMatch[1].trim(), commandBody: symbolMatch[2].trim() };
  }

  const wordMatch = trimmed.match(/^CLUB(?::|\s+)([A-Za-z0-9_-]{1,32})\s+([\s\S]+)$/i);
  if (wordMatch) {
    return { clubCode: wordMatch[1].trim(), commandBody: wordMatch[2].trim() };
  }

  return { clubCode: null, commandBody: trimmed };
}

/**
 * Extract an optional explicit 2-letter SMS locale prefix (`ES `, `VI `, `ZH `, `KO `)
 * either before or after an optional `@ClubCode` prefix.
 */
export function extractInboundSmsLocalePrefix(rawText) {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) return { explicitLocale: null, strippedText: '' };
  const leadMatch = trimmed.match(/^(ES|VI|ZH|KO)\s+([\s\S]+)$/i);
  if (leadMatch) {
    return {
      explicitLocale: normalizePlayerLocale(leadMatch[1]),
      strippedText: leadMatch[2].trim(),
    };
  }
  return { explicitLocale: null, strippedText: trimmed };
}

/**
 * Pure helper: parses an inbound SMS body into a normalized waitlist or A2P 10DLC compliance action.
 * @param {string} bodyText
 * @returns {{ action: 'confirm'|'pass'|'status'|'leave'|'opt_out'|'opt_in'|'join'|'help', rawGame?: string, gameAfterClubCode?: string, candidateClubCode?: string|null, clubCode?: string, keyword?: string, explicitLocale?: string }}
 */
export function parseInboundSmsCommand(bodyText) {
  const pre = extractInboundSmsLocalePrefix(bodyText);
  const { clubCode, commandBody } = extractInboundClubPrefix(pre.strippedText);
  const post = extractInboundSmsLocalePrefix(commandBody);
  const explicitLocale = pre.explicitLocale || post.explicitLocale || null;
  const cleaned = String(post.strippedText ?? '').trim().replace(/\s+/g, ' ');
  const withClub = (obj) => {
    const next = clubCode ? { ...obj, clubCode } : { ...obj };
    if (explicitLocale && explicitLocale !== 'en') next.explicitLocale = explicitLocale;
    return next;
  };
  if (!cleaned) return withClub({ action: 'help' });

  const upper = cleaned.toUpperCase();
  const token = upper.replace(/[!?.]+$/g, '').trim();

  if (token === 'STOP' || token === 'STOPALL' || token === 'UNSUBSCRIBE' || token === 'END' || token === 'QUIT') {
    return withClub({ action: 'opt_out', keyword: token });
  }
  if (token === 'START' || token === 'UNSTOP') {
    return withClub({ action: 'opt_in', keyword: token });
  }
  if (token === 'HELP' || token === 'INFO') {
    return withClub({ action: 'help', keyword: token });
  }
  if (token === '1' || token === 'YES' || token === 'CONFIRM' || token === 'HOLD') {
    return withClub({ action: 'confirm' });
  }
  if (
    token === '2' ||
    token === 'PASS' ||
    token === 'DELAY' ||
    token === 'PUSH BACK' ||
    token === 'PUSHBACK' ||
    token === 'LATER'
  ) {
    return withClub({ action: 'pass' });
  }
  if (token === 'STATUS' || token === 'POS' || token === 'POSITION') {
    return withClub({ action: 'status' });
  }
  if (
    token === '9' ||
    token === 'LEAVE' ||
    token === 'CANCEL' ||
    token === 'RELEASE' ||
    token === 'DROP'
  ) {
    return withClub({ action: 'leave' });
  }

  const joinMatch = cleaned.match(/^JOIN(?:\s+(.+))?$/i);
  if (joinMatch) {
    const rest = String(joinMatch[1] || '').trim();
    if (!clubCode) {
      // Optional leading club code: e.g. `JOIN ROYALS 1/3 NLH` or `JOIN #ROYALS 2/5 PLO`
      const codeMatch = rest.match(/^#?([A-Za-z][A-Za-z0-9_-]{1,15})\s+(.+)$/);
      const firstUpper = codeMatch ? codeMatch[1].toUpperCase() : '';
      const KNOWN_GAME_WORDS = new Set(['NLH', 'NLHE', 'HOLDEM', 'PLO', 'PLO5', 'OMAHA', 'MIXED', 'LIMIT', 'STUD', 'BIGO']);
      const candidateClubCode = codeMatch && !KNOWN_GAME_WORDS.has(firstUpper) ? firstUpper : null;
      if (candidateClubCode) {
        return withClub({
          action: 'join',
          rawGame: rest,
          gameAfterClubCode: codeMatch[2].trim(),
          candidateClubCode,
        });
      }
    }
    return withClub({
      action: 'join',
      rawGame: rest,
    });
  }

  return withClub({ action: 'help' });
}

/**
 * Conversational SMS action parser alias (P3-14):
 *  - '1' / 'HOLD' / 'CONFIRM' / 'YES' -> 'confirm' (10-minute seat hold)
 *  - '2' / 'PUSH BACK' / 'LATER' / 'PASS' -> 'pass' (push back 2 spots)
 *  - '9' / 'RELEASE' / 'CANCEL' / 'DROP' / 'LEAVE' -> 'leave' (release waitlist spot)
 */
export function parseInboundSmsAction(bodyText) {
  return parseInboundSmsCommand(bodyText);
}

/**
 * Pure helper: builds an XML-escaped TwiML SMS response.
 * @param {string} message
 * @returns {string}
 */
export function buildTwimlResponse(message) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(message)}</Message></Response>`;
}

function sendTwiml(res, message) {
  res.setHeader('Content-Type', 'text/xml');
  return res.status(200).send(buildTwimlResponse(message));
}

function extractSettingTwilioPhones(deskCustomization) {
  if (!deskCustomization || typeof deskCustomization !== 'object') return [];
  const tc = deskCustomization.tc_config && typeof deskCustomization.tc_config === 'object'
    ? deskCustomization.tc_config
    : {};
  return [
    tc.twilio_phone_number,
    tc.sms_phone_number,
    tc.sms_from_number,
    deskCustomization.twilio_phone_number,
    deskCustomization.sms_phone_number,
    deskCustomization.sms_from_number,
  ].filter((v) => typeof v === 'string' && v.trim().length > 0);
}

function extractSettingClubCode(deskCustomization) {
  if (!deskCustomization || typeof deskCustomization !== 'object') return '';
  const tc = deskCustomization.tc_config && typeof deskCustomization.tc_config === 'object'
    ? deskCustomization.tc_config
    : {};
  const raw = tc.sms_club_code || deskCustomization.sms_club_code || '';
  return typeof raw === 'string' ? raw.trim() : '';
}

async function resolveInboundVenueId(supabase, { toPhone, clubCode }) {
  const cleanClub = typeof clubCode === 'string' && clubCode.trim() ? clubCode.trim() : '';
  if (cleanClub) {
    const lower = cleanClub.toLowerCase();
    const alnum = lower.replace(/[^a-z0-9]/g, '');
    const matched = new Set();

    const [{ data: settingsRows, error: setErr }, { data: venueRows, error: venErr }] = await Promise.all([
      supabase.from('commander_venue_settings').select('venue_id, club_code, twilio_phone_number, desk_customization').limit(500),
      supabase.from('poker_venues').select('id, name, slug, is_active, is_suppressed').limit(500),
    ]);
    if (setErr || venErr) {
      return { error: setErr || venErr };
    }

    for (const s of settingsRows || []) {
      const explicitColCode = typeof s.club_code === 'string' ? s.club_code.trim().toLowerCase() : '';
      const deskCode = extractSettingClubCode(s.desk_customization).toLowerCase();
      for (const code of [explicitColCode, deskCode].filter(Boolean)) {
        if (code === lower || code.replace(/[^a-z0-9]/g, '') === alnum) {
          matched.add(Number(s.venue_id));
        }
      }
    }
    for (const v of venueRows || []) {
      if (v.is_active === false || v.is_suppressed === true) continue;
      if (/^\d+$/.test(lower) && Number(v.id) === Number(lower)) {
        matched.add(Number(v.id));
        continue;
      }
      const slug = String(v.slug || '').trim().toLowerCase();
      const nameAlnum = String(v.name || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if ((slug && (slug === lower || slug.replace(/[^a-z0-9]/g, '') === alnum)) || (alnum && nameAlnum === alnum)) {
        matched.add(Number(v.id));
      }
    }

    if (matched.size === 1) {
      return { venueId: [...matched][0] };
    }
    return {
      venueId: null,
      clubCodeInvalid: matched.size === 0,
      clubCodeAmbiguous: matched.size > 1,
    };
  }

  const toLast10 = normalizePhoneLast10(toPhone);
  if (toLast10) {
    const matchedTo = new Set();
    const [{ data: settingsRows, error: setErr }, { data: venueRows, error: venErr }] = await Promise.all([
      supabase.from('commander_venue_settings').select('venue_id, twilio_phone_number, desk_customization').limit(500),
      supabase.from('poker_venues').select('id, phone, is_active, is_suppressed').limit(500),
    ]);
    if (setErr || venErr) {
      return { error: setErr || venErr };
    }
    for (const s of settingsRows || []) {
      const phones = [
        ...(typeof s.twilio_phone_number === 'string' && s.twilio_phone_number.trim() ? [s.twilio_phone_number] : []),
        ...extractSettingTwilioPhones(s.desk_customization),
      ];
      if (phones.some((p) => normalizePhoneLast10(p) === toLast10)) {
        matchedTo.add(Number(s.venue_id));
      }
    }
    if (matchedTo.size === 0) {
      for (const v of venueRows || []) {
        if (v.is_active === false || v.is_suppressed === true) continue;
        if (normalizePhoneLast10(v.phone) === toLast10) {
          matchedTo.add(Number(v.id));
        }
      }
    }
    if (matchedTo.size === 1) {
      return { venueId: [...matchedTo][0] };
    }
    if (matchedTo.size > 1) {
      return { venueId: null, sharedToNumber: true };
    }
  }

  return { venueId: null };
}

async function lookupPhoneViaIndexedRpc(supabase, last10, resolvedVenueId) {
  const { data: rpcData, error: rpcErr } = await supabase.rpc('commander_lookup_phone_last10', {
    p_phone_last10: last10,
    p_venue_id: resolvedVenueId ?? null,
  });
  if (rpcErr) {
    return { error: rpcErr };
  }
  if (rpcData && typeof rpcData === 'object') {
    return {
      waitlist: Array.isArray(rpcData.waitlist) ? rpcData.waitlist : [],
      members: Array.isArray(rpcData.members) ? rpcData.members : [],
    };
  }
  // Test-only memoryDb compatibility when an older unit test did not register rpcHandlers.commander_lookup_phone_last10.
  if (rpcData === null && process.env.NODE_ENV === 'test') {
    let wlQuery = supabase
      .from('commander_waitlist')
      .select('id, venue_id, player_id, player_name, player_phone, game_type, stakes, status, position, call_count, created_at')
      .in('status', ['waiting', 'called'])
      .order('created_at', { ascending: false })
      .limit(100);
    let memQuery = supabase
      .from('commander_members')
      .select('id, venue_id, user_id, first_name, last_name, phone, email, membership_status, preferred_locale, notes')
      .limit(100);
    if (resolvedVenueId != null) {
      wlQuery = wlQuery.eq('venue_id', resolvedVenueId);
      memQuery = memQuery.eq('venue_id', resolvedVenueId);
    }
    const [wlRes, memRes] = await Promise.all([wlQuery, memQuery]);
    if (wlRes.error || memRes.error) {
      return { error: wlRes.error || memRes.error };
    }
    return {
      waitlist: (wlRes.data || []).filter((r) => normalizePhoneLast10(r.player_phone) === last10),
      members: (memRes.data || []).filter((m) => normalizePhoneLast10(m.phone) === last10 && !String(m.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:')),
    };
  }
  return { error: new Error('RPC commander_lookup_phone_last10 returned empty response') };
}

function matchActiveGame(games, rawGame) {
  const query = String(rawGame || '').trim().toLowerCase();
  if (!query || !Array.isArray(games) || games.length === 0) return null;

  const queryStakes = normalizeStakes(query.replace(/[a-z\s]+/gi, ''));
  const queryTokens = query.replace(/\$/g, '').split(/\s+/).filter(Boolean);

  for (const g of games) {
    const gt = String(g.game_type || '').toLowerCase();
    const st = normalizeStakes(g.stakes);
    const full = `${st} ${gt}`.trim();
    const reverse = `${gt} ${st}`.trim();
    if (query.replace(/\$/g, '') === full || query.replace(/\$/g, '') === reverse) {
      return g;
    }
    if (queryStakes && st && st === queryStakes) {
      const mentionsType = queryTokens.some((t) => t === gt || (gt === 'nlh' && (t === 'holdem' || t === 'nlhe')));
      if (mentionsType || queryTokens.length === 1) return g;
    }
  }

  for (const g of games) {
    const combined = `${normalizeStakes(g.stakes)} ${String(g.game_type || '').toLowerCase()}`;
    if (queryTokens.every((t) => combined.includes(t))) {
      return g;
    }
  }

  return null;
}

const MULTI_CLUB_PROMPT =
  'Multiple Poker Clubs Match Your Number. Please Reply @<ClubCode> Followed By Your Command (Example: @CLUBCODE STATUS Or @CLUBCODE JOIN 1/2 NLH).';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    // ── Twilio Signature Validation (runs BEFORE rate limiting) ──────────────
    const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN;
    if (!twilioAuthToken) {
      console.warn('[twilio-inbound] TWILIO_AUTH_TOKEN not configured - rejecting webhook');
      return res.status(500).json({ error: 'Webhook Auth Token Not Configured' });
    }

    const twilioSignature = req.headers['x-twilio-signature'];
    if (!twilioSignature || typeof twilioSignature !== 'string') {
      console.warn('[twilio-inbound] Missing X-Twilio-Signature header - rejecting');
      return res.status(403).json({ error: 'Missing Webhook Signature' });
    }

    const rawProto = req.headers['x-forwarded-proto'] || 'https';
    const proto = String(rawProto).split(',')[0].trim() || 'https';
    const rawHost = req.headers['x-forwarded-host'] || req.headers.host || '';
    const host = String(rawHost).split(',')[0].trim();

    if (!host) {
      return res.status(400).json({ error: 'Missing Request Host' });
    }

    const reqUrl = typeof req.url === 'string' && req.url.startsWith('/')
      ? req.url
      : '/api/commander/webhooks/twilio/inbound';
    const candidateUrls = Array.from(
      new Set([
        `${proto}://${host}${reqUrl}`,
        `${proto}://${host}/api/commander/webhooks/twilio/inbound`,
        `${proto}://${host}/api/webhooks/twilio/inbound`,
      ])
    );

    const params = req.body && typeof req.body === 'object' ? req.body : {};
    const valid = verifyTwilioSignature(twilioAuthToken, twilioSignature, candidateUrls, params);

    if (!valid) {
      console.warn('[twilio-inbound] Invalid signature - possible spoofed request');
      return res.status(403).json({ error: 'Invalid Webhook Signature' });
    }
    // ─────────────────────────────────────────────────────────────────────────

    const fromPhone = String(params.From || '').trim();
    const toPhone = String(params.To || '').trim();
    const bodyText = String(params.Body || '').trim();

    // A5: Rate-limit AFTER signature validation by From phone number (never by Twilio's shared egress IPs).
    req = buildPhoneScopedRateLimitReq(req, fromPhone);
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    // P3-26: Durable MessageSid Replay Deduplication (guards Twilio 15s timeout retries from double-mutating)
    const messageSid = String(params.MessageSid || params.SmsSid || '').trim();
    if (messageSid) {
      let dedupClient = null;
      try {
        dedupClient = getSupabase();
      } catch {
        dedupClient = null;
      }
      if (dedupClient && typeof dedupClient.rpc === 'function') {
        try {
          const { data: claimData, error: claimErr } = await dedupClient.rpc('commander_claim_webhook_event', {
            p_event_key: `twilio_inbound:${messageSid}`,
            p_provider: 'twilio_sms',
            p_lease_seconds: 300,
          });
          if (!claimErr && claimData && claimData.claimed === false) {
            res.setHeader('X-Webhook-Dedup', 'duplicate');
            res.setHeader('Content-Type', 'text/xml');
            return res.status(200).send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
          }
        } catch (dedupErr) {
          console.warn('[twilio-inbound] webhook claim warning:', dedupErr?.message || dedupErr);
        }
      }
    }

    const last10 = normalizePhoneLast10(fromPhone);
    const cmd = parseInboundSmsCommand(bodyText);
    const freerollIntent = classifyInboundFreerollSms(bodyText);

    if (cmd.action === 'help' && !freerollIntent.isExplicitFreeroll && !freerollIntent.isGenericFallback) {
      return sendTwiml(
        res,
        'Club Commander Waitlist SMS: Reply 1 To Confirm Seat, 2 To Push Back 2 Spots, 9 Or LEAVE To Cancel Waitlist, STATUS For Queue Position, JOIN <ClubCode> <Stakes Game> To Join, Or STOP To Opt Out Of All SMS.'
      );
    }

    if (!last10) {
      return sendTwiml(
        res,
        'Could Not Identify Your Phone Number. Please Check In At The Poker Room Front Desk.'
      );
    }

    const supabase = getSupabase();

    const completeAndSendTwiml = async (message) => {
      if (messageSid && typeof supabase?.rpc === 'function') {
        try {
          const { error: completeErr } = await supabase.rpc('commander_complete_webhook_event', {
            p_event_key: `twilio_inbound:${messageSid}`,
          });
          if (completeErr) {
            console.warn('[webhooks/twilio/inbound] complete claim warning:', completeErr.message || completeErr);
          }
        } catch {
          // Best-effort completion marker; lease record already prevents duplicate claim
        }
      }
      return sendTwiml(res, message);
    };

    const fireWaitlistPulse = (targetVenueId) => {
      if (targetVenueId == null) return;
      Promise.resolve(
        emitServerVenuePulse({ venueId: targetVenueId, entity: 'waitlist' })
      ).catch(() => {});
    };

    // M-03: Deterministically resolve venue_id from explicit club prefix / JOIN candidateClubCode or inbound Twilio `To` phone.
    let clubCodeMatched = false;
    let venueResolution = await resolveInboundVenueId(supabase, {
      toPhone,
      clubCode: cmd.clubCode || null,
    });
    if (venueResolution.error) {
      console.warn('[twilio-inbound] Venue resolution error:', venueResolution.error?.message || venueResolution.error);
      return res.status(500).json({ error: 'Webhook Handler Failed' });
    }
    if (cmd.clubCode && (venueResolution.clubCodeInvalid || venueResolution.clubCodeAmbiguous)) {
      return sendTwiml(
        res,
        `Could Not Match Club Code "${String(cmd.clubCode || '').slice(0, 24)}". Please Reply @<ClubCode> Followed By Your Command.`
      );
    }
    if (cmd.clubCode && venueResolution.venueId != null) {
      clubCodeMatched = true;
    }

    if (venueResolution.venueId == null && cmd.action === 'join' && cmd.candidateClubCode) {
      const candidateRes = await resolveInboundVenueId(supabase, {
        toPhone: '',
        clubCode: cmd.candidateClubCode,
      });
      if (!candidateRes.error && candidateRes.venueId != null) {
        venueResolution = candidateRes;
        clubCodeMatched = true;
      }
    }

    let resolvedVenueId = venueResolution.venueId ?? null;

    // M-03: Indexed phone lookup via commander_lookup_phone_last10 RPC (replaces .limit(500) full-table scan).
    let lookup = await lookupPhoneViaIndexedRpc(supabase, last10, resolvedVenueId);
    if (lookup.error) {
      // Fallback to SQL-filtered phoneVariants query when running against mocks or pre-migration environments
      const phoneVariants = buildPhoneLookupVariants(fromPhone);
      let waitlistQuery = supabase
        .from('commander_waitlist')
        .select('id, venue_id, player_id, player_name, player_phone, game_type, stakes, status, position, notes, pass_count, created_at')
        .in('status', ['waiting', 'called'])
        .order('created_at', { ascending: false })
        .limit(50);
      if (resolvedVenueId != null) {
        waitlistQuery = waitlistQuery.eq('venue_id', resolvedVenueId);
      }
      waitlistQuery = phoneVariants.length > 0
        ? waitlistQuery.in('player_phone', phoneVariants)
        : waitlistQuery.eq('player_phone', fromPhone);

      let memberLookupQ = supabase
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, phone, email, membership_status, preferred_locale, notes')
        .limit(25);
      if (resolvedVenueId != null) {
        memberLookupQ = memberLookupQ.eq('venue_id', resolvedVenueId);
      }
      memberLookupQ = phoneVariants.length > 0
        ? memberLookupQ.in('phone', phoneVariants)
        : memberLookupQ.eq('phone', fromPhone);

      const [wlFallback, memFallback] = await Promise.all([waitlistQuery, memberLookupQ]);
      if (wlFallback.error) {
        console.warn('[twilio-inbound] Waitlist lookup error:', wlFallback.error.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }
      lookup = {
        waitlist: wlFallback.data || [],
        members: (memFallback.data || []).filter((m) => normalizePhoneLast10(m.phone) === last10),
      };
    }

    const matchedEntries = lookup.waitlist;
    const matchedMembers = lookup.members;

    const resolveEffectiveSmsLocale = (targetVenueId = null) => {
      if (cmd.explicitLocale && cmd.explicitLocale !== 'en') return cmd.explicitLocale;
      const scopedMember = targetVenueId != null
        ? matchedMembers.find((m) => String(m.venue_id) === String(targetVenueId))
        : (matchedMembers.length === 1 ? matchedMembers[0] : null);
      return normalizePlayerLocale(scopedMember?.preferred_locale || 'en');
    };

    const appendLocalizedReply = (englishMsg, templateKey, vars = {}, targetVenueId = null) => {
      const locale = resolveEffectiveSmsLocale(targetVenueId);
      if (!locale || locale === 'en') return englishMsg;
      const localized = formatLocalizedWaitlistSms(templateKey, {
        locale,
        venueName: 'Club Commander',
        ...vars,
      });
      return localized ? `${englishMsg}\n${localized}` : englishMsg;
    };

    const waitlistVenueIds = new Set(
      matchedEntries.map((r) => Number(r.venue_id)).filter((v) => Number.isFinite(v) && v > 0)
    );
    const memberVenueIds = new Set(
      matchedMembers.map((m) => Number(m.venue_id)).filter((v) => Number.isFinite(v) && v > 0)
    );

    // ── A2P 10DLC OPT-OUT (STOP / STOPALL / UNSUBSCRIBE / END / QUIT) ────────
    if (cmd.action === 'opt_out') {
      const optOutVenueId = resolvedVenueId ?? null;
      const nowIso = new Date().toISOString();
      try {
        const { error: optOutErr } = await supabase
          .from('commander_sms_opt_outs')
          .upsert(
            {
              phone_digits10: last10,
              venue_id: optOutVenueId,
              opted_out: true,
              last_keyword: cmd.keyword || 'STOP',
              source: 'twilio_inbound',
              opted_out_at: nowIso,
              updated_at: nowIso,
            },
            { onConflict: 'phone_digits10' }
          );
        if (optOutErr) {
          console.warn('[twilio-inbound] Opt-out persistence warning:', optOutErr.message);
        }
      } catch (optErr) {
        console.warn('[twilio-inbound] Opt-out table warning:', optErr?.message || optErr);
      }

      if (matchedEntries.length > 0 && (resolvedVenueId != null || waitlistVenueIds.size <= 1)) {
        let cancelQ = supabase
          .from('commander_waitlist')
          .update({ status: 'removed' })
          .in('id', matchedEntries.map((r) => r.id))
          .in('status', ['waiting', 'called']);
        if (resolvedVenueId != null) cancelQ = cancelQ.eq('venue_id', resolvedVenueId);
        const { error: cancelWaitlistErr } = await cancelQ;
        if (cancelWaitlistErr) {
          console.warn('[twilio-inbound] Opt-out waitlist cancel warning:', cancelWaitlistErr.message);
        } else {
          fireWaitlistPulse(resolvedVenueId ?? matchedEntries[0]?.venue_id);
        }
      }

      return completeAndSendTwiml(
        'You Have Been Opted Out Of Club Commander Waitlist SMS Alerts And Any Active Waitlist Spot Was Cancelled. Reply START To Re-Subscribe.'
      );
    }

    // ── A2P 10DLC OPT-IN (START / UNSTOP) ────────────────────────────────────
    if (cmd.action === 'opt_in') {
      const nowIso = new Date().toISOString();
      try {
        const { error: optInErr } = await supabase
          .from('commander_sms_opt_outs')
          .upsert(
            {
              phone_digits10: last10,
              venue_id: resolvedVenueId ?? null,
              opted_out: false,
              last_keyword: cmd.keyword || 'START',
              source: 'twilio_inbound',
              opted_in_at: nowIso,
              updated_at: nowIso,
            },
            { onConflict: 'phone_digits10' }
          );
        if (optInErr) {
          console.warn('[twilio-inbound] Opt-in persistence warning:', optInErr.message);
        }
      } catch (optInEx) {
        console.warn('[twilio-inbound] Opt-in table warning:', optInEx?.message || optInEx);
      }

      return completeAndSendTwiml(
        'Club Commander Waitlist SMS Alerts Re-Enabled! Reply JOIN <ClubCode> <Stakes Game> Or Check In At The Desk.'
      );
    }

    // ── EXPLICIT FREEROLL RSVP KEYWORDS (RSVP / FREEROLL / CONFIRM FREEROLL / DECLINE FREEROLL / CANCEL RSVP) ──
    if (freerollIntent.isExplicitFreeroll && freerollIntent.freerollCommand) {
      const frExplicit = await processFreerollSmsReply({
        supabase,
        fromPhone,
        command: freerollIntent.freerollCommand,
        venueId: resolvedVenueId,
        prematchedMembers: matchedMembers,
        locale: resolveEffectiveSmsLocale(resolvedVenueId),
      });
      if (frExplicit.statusCode >= 500) {
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }
      return completeAndSendTwiml(frExplicit.localizedReply);
    }

    // Refuse outbound waitlist enrollment if phone is actively opted out
    if (cmd.action === 'join') {
      try {
        const { data: optOutRow, error: optOutReadErr } = await supabase
          .from('commander_sms_opt_outs')
          .select('opted_out')
          .eq('phone_digits10', last10)
          .maybeSingle();
        if (optOutReadErr) {
          console.warn('[twilio-inbound] Opt-out status lookup warning:', optOutReadErr.message);
        }
        if (optOutRow?.opted_out === true) {
          return sendTwiml(
            res,
            'Your Number Is Opted Out Of Club Commander SMS. Reply START First To Re-Enable Waitlist SMS.'
          );
        }
      } catch { /* non-fatal when commander_sms_opt_outs is absent in unit-test mock */ }
    }

    // CRITICAL Multi-Tenant Rule: if venue_id was not uniquely fixed by `To` or `@ClubCode`
    // and active waitlist rows span >1 distinct venue_id, NEVER guess or mutate across clubs!
    if (resolvedVenueId == null && waitlistVenueIds.size > 1) {
      return sendTwiml(res, MULTI_CLUB_PROMPT);
    }

    const primarySummary =
      matchedEntries.find((row) => row.status === 'called') || matchedEntries[0] || null;

    let primaryEntry = null;
    if (primarySummary) {
      const { data: fullEntry, error: entryErr } = await supabase
        .from('commander_waitlist')
        .select('id, venue_id, player_id, player_name, player_phone, game_type, stakes, status, position, notes, pass_count, created_at')
        .eq('id', primarySummary.id)
        .eq('venue_id', primarySummary.venue_id)
        .maybeSingle();
      if (entryErr) {
        console.warn('[twilio-inbound] Primary entry read error:', entryErr.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }
      primaryEntry = fullEntry || primarySummary;
    }

    // ── CONFIRM (1 / YES / CONFIRM / HOLD, plus Y when active waitlist row exists) ──
    if (cmd.action === 'confirm' || (freerollIntent.token === 'Y' && primaryEntry)) {
      if (!primaryEntry) {
        if (freerollIntent.isGenericFallback && freerollIntent.freerollCommand) {
          const frConfirmFallback = await processFreerollSmsReply({
            supabase,
            fromPhone,
            command: freerollIntent.freerollCommand,
            venueId: resolvedVenueId,
            prematchedMembers: matchedMembers,
            locale: resolveEffectiveSmsLocale(resolvedVenueId),
          });
          if (frConfirmFallback.statusCode >= 500) {
            return res.status(500).json({ error: 'Webhook Handler Failed' });
          }
          if (frConfirmFallback.matched) {
            return completeAndSendTwiml(frConfirmFallback.localizedReply);
          }
        }
        return completeAndSendTwiml(
          'No Active Waitlist Entry Was Found For Your Number. Reply JOIN <Game> Or Visit The Front Desk.'
        );
      }

      const existingNotes = String(primaryEntry.notes || '').trim();
      const tag = '[SMS CONFIRMED]';
      const nextNotes = existingNotes.includes(tag)
        ? existingNotes
        : (existingNotes ? `${existingNotes} ${tag}` : tag);
      const holdExpiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

      const { error: updateErr } = await supabase
        .from('commander_waitlist')
        .update({
          notes: nextNotes,
          hold_expires_at: holdExpiresAt,
        })
        .eq('id', primaryEntry.id)
        .eq('venue_id', primaryEntry.venue_id);

      if (updateErr) {
        console.warn('[twilio-inbound] Confirm update error:', updateErr.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }

      fireWaitlistPulse(primaryEntry.venue_id);

      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      return completeAndSendTwiml(
        `Seat Confirmed For ${label}! Your Seat Is Held For 10 Minutes. Please Report To The Poker Room Desk.`
      );
    }

    // ── PASS / PUSH BACK 2 SPOTS (2 / PUSH BACK / LATER / PASS / DELAY) ─────
    if (cmd.action === 'pass') {
      if (!primaryEntry) {
        if (freerollIntent.isGenericFallback && freerollIntent.freerollCommand) {
          const frPassFallback = await processFreerollSmsReply({
            supabase,
            fromPhone,
            command: freerollIntent.freerollCommand,
            venueId: resolvedVenueId,
            prematchedMembers: matchedMembers,
            locale: resolveEffectiveSmsLocale(resolvedVenueId),
          });
          if (frPassFallback.statusCode >= 500) {
            return res.status(500).json({ error: 'Webhook Handler Failed' });
          }
          if (frPassFallback.matched) {
            return completeAndSendTwiml(frPassFallback.localizedReply);
          }
        }
        return completeAndSendTwiml(
          'No Active Waitlist Entry Was Found For Your Number. Reply JOIN <Game> Or Visit The Front Desk.'
        );
      }

      const currentPosition = Math.max(1, Number(primaryEntry.position) || 1);
      const nextPosition = currentPosition + 2;
      const nextPassCount = (Number(primaryEntry.pass_count) || 0) + 1;

      const { error: passErr } = await supabase
        .from('commander_waitlist')
        .update({
          position: nextPosition,
          pass_count: nextPassCount,
          status: 'waiting',
          last_called_at: null,
          call_expires_at: null,
        })
        .eq('id', primaryEntry.id)
        .eq('venue_id', primaryEntry.venue_id);

      if (passErr) {
        console.warn('[twilio-inbound] Pass update error:', passErr.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }

      fireWaitlistPulse(primaryEntry.venue_id);

      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      return completeAndSendTwiml(
        `Pushed Back 2 Spots On ${label} To Position #${nextPosition} (Pass #${nextPassCount}). You Have Been Moved Down The Waitlist.`
      );
    }

    // ── LEAVE / RELEASE (9 / RELEASE / LEAVE / CANCEL / DROP) ────────────────
    if (cmd.action === 'leave') {
      if (matchedEntries.length === 0 || !primaryEntry) {
        return completeAndSendTwiml(
          'You Have No Active Waitlist Entries To Cancel.'
        );
      }

      const targetVenueId = resolvedVenueId ?? primaryEntry.venue_id;
      const scopedEntries = matchedEntries.filter((row) => String(row.venue_id) === String(targetVenueId));
      const ids = scopedEntries.map((row) => row.id);
      const { error: cancelErr } = await supabase
        .from('commander_waitlist')
        .update({
          status: 'removed',
          hold_expires_at: null,
          call_expires_at: null,
        })
        .eq('venue_id', targetVenueId)
        .in('id', ids)
        .in('status', ['waiting', 'called']);

      if (cancelErr) {
        console.warn('[twilio-inbound] Leave update error:', cancelErr.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }

      fireWaitlistPulse(targetVenueId);

      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      return completeAndSendTwiml(
        appendLocalizedReply(
          `You Have Been Removed From The ${label} Waitlist. Reply JOIN <Game> Anytime To Rejoin.`,
          'sms_waitlist_left',
          { gameLabel: label },
          targetVenueId,
        )
      );
    }

    // ── STATUS (STATUS / POS / POSITION) ─────────────────────────────────────
    if (cmd.action === 'status') {
      if (!primaryEntry) {
        return sendTwiml(
          res,
          'You Are Not Currently On An Active Waitlist. Reply JOIN <Stakes Game> To Join.'
        );
      }

      const { data: queueRows, error: queueErr } = await supabase
        .from('commander_waitlist')
        .select('id, stakes, position, created_at, status')
        .eq('venue_id', primaryEntry.venue_id)
        .ilike('game_type', primaryEntry.game_type || '')
        .in('status', ['waiting', 'called'])
        .order('position', { ascending: true })
        .order('created_at', { ascending: true })
        .limit(500);

      if (queueErr) {
        console.warn('[twilio-inbound] Status queue lookup error:', queueErr.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }

      const targetStakes = normalizeStakes(primaryEntry.stakes);
      const sameGame = (queueRows || []).filter(
        (row) => normalizeStakes(row.stakes) === targetStakes
      );
      const idx = sameGame.findIndex((row) => String(row.id) === String(primaryEntry.id));
      const pos = idx >= 0 ? idx + 1 : 1;
      const total = Math.max(sameGame.length, pos);
      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      const stateLabel = primaryEntry.status === 'called' ? 'Seat Called' : 'Waiting';

      return completeAndSendTwiml(
        appendLocalizedReply(
          `${label} Waitlist Status: Position #${pos} Of ${total} (${stateLabel}). Reply 1 To Confirm, 2 To Push Back, Or 9 To Cancel.`,
          primaryEntry.status === 'called' ? 'sms_seat_called' : 'sms_waitlist_status',
          { gameLabel: label, position: pos },
          primaryEntry.venue_id,
        )
      );
    }

    // ── JOIN (JOIN [<ClubCode>] <stakes/game>) ──────────────────────────────
    if (cmd.action === 'join') {
      const candidateVenues = new Set([...waitlistVenueIds, ...memberVenueIds]);

      if (resolvedVenueId == null) {
        if (candidateVenues.size > 1) {
          return sendTwiml(res, MULTI_CLUB_PROMPT);
        }
        if (candidateVenues.size === 1) {
          resolvedVenueId = [...candidateVenues][0];
        } else {
          // Brand-new phone number with no @ClubCode prefix and no dedicated To number:
          // ONLY default to a venue if this deployment has exactly 1 configured venue.
          // In multi-tenant environments (2+ configured rooms), NEVER enumerate or join random rooms!
          const { data: configuredRooms, error: roomsErr } = await supabase
            .from('commander_venue_settings')
            .select('venue_id')
            .limit(3);
          if (roomsErr) {
            console.warn('[twilio-inbound] Configured rooms check error:', roomsErr.message);
            return res.status(500).json({ error: 'Webhook Handler Failed' });
          }
          const distinctConfigured = new Set(
            (configuredRooms || []).map((r) => Number(r.venue_id)).filter((v) => Number.isFinite(v) && v > 0)
          );
          if (distinctConfigured.size === 1 && !venueResolution.sharedToNumber) {
            resolvedVenueId = [...distinctConfigured][0];
          } else if (distinctConfigured.size === 0 && !venueResolution.sharedToNumber) {
            const { data: activeGameVenues, error: gvErr } = await supabase
              .from('commander_games')
              .select('venue_id')
              .in('status', ['running', 'waiting'])
              .limit(20);
            if (gvErr) {
              console.warn('[twilio-inbound] active game venues count warning:', gvErr.message);
            }
            const distinctGameVenues = Array.from(
              new Set((activeGameVenues || []).map((g) => Number(g?.venue_id)).filter((v) => Number.isFinite(v) && v > 0))
            );
            if (distinctGameVenues.length === 1) {
              resolvedVenueId = distinctGameVenues[0];
            }
          }
          if (resolvedVenueId == null) {
            return sendTwiml(
              res,
              'Please Include Your Club Code To Join By Text (Example: @CLUBCODE JOIN 1/2 NLH).'
            );
          }
        }
      }

      const venueMember = matchedMembers.find((m) => String(m.venue_id) === String(resolvedVenueId)) || null;
      const resolvedPlayerName =
        (primaryEntry && String(primaryEntry.venue_id) === String(resolvedVenueId) ? primaryEntry.player_name : '')
        || (venueMember ? `${venueMember.first_name || ''} ${venueMember.last_name || ''}`.trim() : '');

      // Strictly scoped to resolvedVenueId — NEVER query unscoped commander_games across tenants
      const { data: activeGames, error: gamesErr } = await supabase
        .from('commander_games')
        .select('id, venue_id, game_type, stakes, status')
        .eq('venue_id', resolvedVenueId)
        .in('status', ['running', 'waiting'])
        .limit(50);

      if (gamesErr) {
        console.warn('[twilio-inbound] Active games lookup error:', gamesErr.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }

      const games = activeGames || [];
      const effectiveRawGame = (!cmd.clubCode && clubCodeMatched && cmd.gameAfterClubCode)
        ? cmd.gameAfterClubCode
        : cmd.rawGame;
      const matchedGame = matchActiveGame(games, effectiveRawGame);

      if (!matchedGame) {
        const uniqueLabels = Array.from(
          new Set(games.map((g) => formatGameLabel(g.game_type, g.stakes)))
        ).slice(0, 8);
        if (uniqueLabels.length === 0) {
          return sendTwiml(
            res,
            'No Active Poker Games Were Found Right Now. Please Check In At The Front Desk.'
          );
        }
        return sendTwiml(
          res,
          `Active Games: ${uniqueLabels.join(', ')}. Reply JOIN <Stakes Game> To Join A Waitlist.`
        );
      }

      const alreadyOnSame = matchedEntries.find(
        (row) =>
          String(row.venue_id) === String(matchedGame.venue_id) &&
          String(row.game_type || '').toLowerCase() === String(matchedGame.game_type || '').toLowerCase() &&
          normalizeStakes(row.stakes) === normalizeStakes(matchedGame.stakes)
      );

      const gameLabel = formatGameLabel(matchedGame.game_type, matchedGame.stakes);
      if (alreadyOnSame) {
        return sendTwiml(
          res,
          `You Are Already On The ${gameLabel} Waitlist. Reply STATUS For Your Position Or LEAVE To Cancel.`
        );
      }

      const excl = await checkPlayerSelfExclusion(supabase, {
        venueId: matchedGame.venue_id,
        memberId: venueMember?.id || null,
        playerPhone: fromPhone,
      });
      if (!excl || excl.excluded || excl.unavailable) {
        return sendTwiml(res, 'We Could Not Add You To The Waitlist. Please See The Front Desk.');
      }
      const cap = await waitlistCapacity(supabase, matchedGame.venue_id);
      if (cap.full) {
        return sendTwiml(res, WAITLIST_FULL_MESSAGE);
      }

      const joinedGame = {
        gameType: String(matchedGame.game_type || 'nlh').toLowerCase(),
        stakes: String(matchedGame.stakes || '').trim(),
      };
      const { position, error: positionErr } = await nextWaitlistPosition(supabase, {
        venueId: matchedGame.venue_id, ...joinedGame,
      });
      if (positionErr) {
        console.warn('[twilio-inbound] Waitlist position lookup failed:', positionErr.message);
        return sendTwiml(res, 'We Could Not Add You To The Waitlist Right Now. Please See The Front Desk.');
      }

      const { error: insertErr } = await supabase
        .from('commander_waitlist')
        .insert({
          venue_id: matchedGame.venue_id,
          game_type: joinedGame.gameType,
          stakes: joinedGame.stakes,
          position,
          player_name: resolvedPlayerName || `SMS Player ${last10.slice(-4)}`,
          player_phone: fromPhone,
          status: 'waiting',
          signup_method: 'phone',
          notes: '[SMS JOIN]',
        });

      if (insertErr) {
        console.error('[twilio-inbound] Waitlist join insert error:', insertErr.message);
        return sendTwiml(res, 'We Could Not Add You To The Waitlist Right Now. Please See The Front Desk.');
      }

      fireWaitlistPulse(matchedGame.venue_id);

      return completeAndSendTwiml(
        appendLocalizedReply(
          `Joined The ${gameLabel} Waitlist! Reply STATUS For Your Position Or LEAVE To Cancel.`,
          'sms_waitlist_joined',
          { gameLabel, position },
          matchedGame.venue_id,
        )
      );
    }

    // ── GENERIC FREEROLL RSVP FALLBACK (Y / NO / N / DECLINE / DEFER when no waitlist command handled it) ──
    if (freerollIntent.isGenericFallback && freerollIntent.freerollCommand) {
      const frGeneric = await processFreerollSmsReply({
        supabase,
        fromPhone,
        command: freerollIntent.freerollCommand,
        venueId: resolvedVenueId,
        prematchedMembers: matchedMembers,
        locale: resolveEffectiveSmsLocale(resolvedVenueId),
      });
      if (frGeneric.statusCode >= 500) {
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }
      if (frGeneric.matched) {
        return completeAndSendTwiml(frGeneric.localizedReply);
      }
      return completeAndSendTwiml(
        'No Active Waitlist Or Free Roll Entry Was Found For Your Number. Reply JOIN <Game> Or Visit The Front Desk.'
      );
    }

    return sendTwiml(
      res,
      'Club Commander Waitlist SMS: Reply 1 To Confirm, 2 To Pass, STATUS, LEAVE, Or JOIN <Game>.'
    );
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[twilio-inbound] unhandled error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

// Body parsing enabled - Twilio sends form-encoded data
export const config = {
  api: {
    bodyParser: true,
  },
};
