/**
 * Twilio Two-Way Inbound SMS Waitlist Webhook
 * POST /api/commander/webhooks/twilio/inbound
 *
 * Security & Reliability:
 *  - Verifies Twilio HMAC-SHA1 signature with crypto.timingSafeEqual (fail-closed 403/500)
 *  - Enforces Cache-Control: private, no-store
 *  - Enforces applyRateLimit(req, res, LIMITS.write) AFTER signature validation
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
  if (digits.length < 7) return '';
  return digits.slice(-10);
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
 * Pure helper: parses an inbound SMS body into a normalized waitlist or A2P 10DLC compliance action.
 * @param {string} bodyText
 * @returns {{ action: 'confirm'|'pass'|'status'|'leave'|'opt_out'|'opt_in'|'join'|'help', rawGame?: string, candidateClubCode?: string|null, keyword?: string }}
 */
export function parseInboundSmsCommand(bodyText) {
  const cleaned = String(bodyText ?? '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return { action: 'help' };

  const upper = cleaned.toUpperCase();
  const token = upper.replace(/[!?.]+$/g, '').trim();

  if (token === 'STOP' || token === 'STOPALL' || token === 'UNSUBSCRIBE' || token === 'END' || token === 'QUIT') {
    return { action: 'opt_out', keyword: token };
  }
  if (token === 'START' || token === 'UNSTOP') {
    return { action: 'opt_in', keyword: token };
  }
  if (token === 'HELP' || token === 'INFO') {
    return { action: 'help', keyword: token };
  }
  if (token === '1' || token === 'YES' || token === 'CONFIRM') {
    return { action: 'confirm' };
  }
  if (token === '2' || token === 'PASS' || token === 'DELAY') {
    return { action: 'pass' };
  }
  if (token === 'STATUS' || token === 'POS' || token === 'POSITION') {
    return { action: 'status' };
  }
  if (token === 'LEAVE' || token === 'CANCEL') {
    return { action: 'leave' };
  }

  const joinMatch = cleaned.match(/^JOIN(?:\s+(.+))?$/i);
  if (joinMatch) {
    const rest = String(joinMatch[1] || '').trim();
    // Optional leading club code: e.g. `JOIN ROYALS 1/3 NLH` or `JOIN #ROYALS 2/5 PLO`
    const codeMatch = rest.match(/^#?([A-Za-z][A-Za-z0-9_-]{1,15})\s+(.+)$/);
    const firstUpper = codeMatch ? codeMatch[1].toUpperCase() : '';
    const KNOWN_GAME_WORDS = new Set(['NLH', 'NLHE', 'HOLDEM', 'PLO', 'PLO5', 'OMAHA', 'MIXED', 'LIMIT', 'STUD', 'BIGO']);
    const candidateClubCode = codeMatch && !KNOWN_GAME_WORDS.has(firstUpper) ? firstUpper : null;
    if (candidateClubCode) {
      return {
        action: 'join',
        rawGame: rest,
        gameAfterClubCode: codeMatch[2].trim(),
        candidateClubCode,
      };
    }
    return {
      action: 'join',
      rawGame: rest,
    };
  }

  return { action: 'help' };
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

  // Relaxed match: every token appears in combined stakes + game_type
  for (const g of games) {
    const combined = `${normalizeStakes(g.stakes)} ${String(g.game_type || '').toLowerCase()}`;
    if (queryTokens.every((t) => combined.includes(t))) {
      return g;
    }
  }

  return null;
}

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

    // Rate limit AFTER signature validation (Wave 2A webhook security law)
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const fromPhone = String(params.From || '').trim();
    const toPhone = String(params.To || '').trim();
    const bodyText = String(params.Body || '').trim();
    const last10 = normalizePhoneLast10(fromPhone);
    const toLast10 = normalizePhoneLast10(toPhone);
    const cmd = parseInboundSmsCommand(bodyText);

    if (cmd.action === 'help') {
      return sendTwiml(
        res,
        'Club Commander Waitlist SMS: Reply 1 To Confirm Seat, 2 To Pass, STATUS For Queue Position, LEAVE To Cancel Waitlist, JOIN <ClubCode> <Stakes Game> To Join, Or STOP To Opt Out Of All SMS.'
      );
    }

    if (!last10) {
      return sendTwiml(
        res,
        'Could Not Identify Your Phone Number. Please Check In At The Poker Room Front Desk.'
      );
    }

    const supabase = getSupabase();

    // Resolve dedicated per-venue Twilio destination number (`To`) or explicit `club_code`
    let toVenueId = null;
    if (toLast10) {
      const toVariants = buildPhoneLookupVariants(toPhone);
      const { data: venueByPhone, error: toErr } = await supabase
        .from('commander_venue_settings')
        .select('venue_id, twilio_phone_number')
        .in('twilio_phone_number', toVariants.length > 0 ? toVariants : [toPhone])
        .limit(2);
      if (!toErr && Array.isArray(venueByPhone) && venueByPhone.length === 1) {
        toVenueId = venueByPhone[0].venue_id;
      }
    }

    let clubCodeVenueId = null;
    if (cmd.action === 'join' && cmd.candidateClubCode) {
      const { data: venueByCode, error: codeErr } = await supabase
        .from('commander_venue_settings')
        .select('venue_id, club_code')
        .ilike('club_code', cmd.candidateClubCode.replace(/[%_\\]/g, ''))
        .limit(2);
      if (!codeErr && Array.isArray(venueByCode) && venueByCode.length === 1) {
        clubCodeVenueId = venueByCode[0].venue_id;
      }
    }

    const phoneVariants = buildPhoneLookupVariants(fromPhone);

    // SQL-filtered active waitlist entries for this phone (never arbitrary global .limit(500) truncation)
    let waitlistQuery = supabase
      .from('commander_waitlist')
      .select('id, venue_id, player_id, player_name, player_phone, game_type, stakes, status, position, notes, pass_count, created_at')
      .in('status', ['waiting', 'called'])
      .order('created_at', { ascending: false })
      .limit(50);

    if (toVenueId) {
      waitlistQuery = waitlistQuery.eq('venue_id', toVenueId);
    }
    if (phoneVariants.length > 0) {
      waitlistQuery = waitlistQuery.in('player_phone', phoneVariants);
    } else {
      waitlistQuery = waitlistQuery.eq('player_phone', fromPhone);
    }

    const { data: activeRows, error: listError } = await waitlistQuery;
    if (listError) {
      console.warn('[twilio-inbound] Waitlist lookup error:', listError.message);
      return res.status(500).json({ error: 'Webhook Handler Failed' });
    }

    const matchedEntries = (activeRows || []).filter(
      (row) => normalizePhoneLast10(row.player_phone) === last10
    );

    // ── A2P 10DLC OPT-OUT (STOP / STOPALL / UNSUBSCRIBE / END / QUIT) ────────
    if (cmd.action === 'opt_out') {
      const optOutVenueId = toVenueId ?? null;
      const nowIso = new Date().toISOString();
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

      if (matchedEntries.length > 0) {
        let cancelQ = supabase
          .from('commander_waitlist')
          .update({ status: 'removed' })
          .in('id', matchedEntries.map((r) => r.id))
          .in('status', ['waiting', 'called']);
        if (toVenueId) cancelQ = cancelQ.eq('venue_id', toVenueId);
        const { error: cancelWaitlistErr } = await cancelQ;
        if (cancelWaitlistErr) {
          console.warn('[twilio-inbound] Opt-out waitlist cancel warning:', cancelWaitlistErr.message);
        }
      }

      return sendTwiml(
        res,
        'You Have Been Opted Out Of Club Commander Waitlist SMS Alerts And Any Active Waitlist Spot Was Cancelled. Reply START To Re-Subscribe.'
      );
    }

    // ── A2P 10DLC OPT-IN (START / UNSTOP) ────────────────────────────────────
    if (cmd.action === 'opt_in') {
      const nowIso = new Date().toISOString();
      const { error: optInErr } = await supabase
        .from('commander_sms_opt_outs')
        .upsert(
          {
            phone_digits10: last10,
            venue_id: toVenueId ?? null,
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

      return sendTwiml(
        res,
        'Club Commander Waitlist SMS Alerts Re-Enabled! Reply JOIN <ClubCode> <Stakes Game> Or Check In At The Desk.'
      );
    }

    // Refuse outbound waitlist enrollment if phone is actively opted out
    const { data: optOutRow, error: optOutReadErr } = await supabase
      .from('commander_sms_opt_outs')
      .select('opted_out')
      .eq('phone_digits10', last10)
      .maybeSingle();
    if (optOutReadErr) {
      console.warn('[twilio-inbound] Opt-out status lookup warning:', optOutReadErr.message);
    }
    if (optOutRow?.opted_out === true && cmd.action === 'join') {
      return sendTwiml(
        res,
        'Your Number Is Opted Out Of Club Commander SMS. Reply START First To Re-Enable Waitlist SMS.'
      );
    }

    const distinctEntryVenues = Array.from(new Set(matchedEntries.map((r) => String(r.venue_id))));
    const primaryEntry =
      matchedEntries.find((row) => row.status === 'called') || matchedEntries[0] || null;

    // ── CONFIRM (1 / YES / CONFIRM) ──────────────────────────────────────────
    if (cmd.action === 'confirm') {
      if (!primaryEntry) {
        return sendTwiml(
          res,
          'No Active Waitlist Entry Was Found For Your Number. Reply JOIN <Game> Or Visit The Front Desk.'
        );
      }

      const existingNotes = String(primaryEntry.notes || '').trim();
      const tag = '[SMS CONFIRMED]';
      const nextNotes = existingNotes.includes(tag)
        ? existingNotes
        : (existingNotes ? `${existingNotes} ${tag}` : tag);

      const { error: updateErr } = await supabase
        .from('commander_waitlist')
        .update({ notes: nextNotes })
        .eq('id', primaryEntry.id);

      if (updateErr) {
        console.warn('[twilio-inbound] Confirm update error:', updateErr.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }

      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      return sendTwiml(
        res,
        `Seat Confirmed For ${label}! Please Report To The Poker Room Desk.`
      );
    }

    // ── PASS (2 / PASS / DELAY) ──────────────────────────────────────────────
    if (cmd.action === 'pass') {
      if (!primaryEntry) {
        return sendTwiml(
          res,
          'No Active Waitlist Entry Was Found For Your Number. Reply JOIN <Game> Or Visit The Front Desk.'
        );
      }

      const nextPassCount = (Number(primaryEntry.pass_count) || 0) + 1;
      const nowIso = new Date().toISOString();

      const { error: passErr } = await supabase
        .from('commander_waitlist')
        .update({
          created_at: nowIso,
          pass_count: nextPassCount,
          status: 'waiting',
        })
        .eq('id', primaryEntry.id);

      if (passErr) {
        console.warn('[twilio-inbound] Pass update error:', passErr.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }

      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      return sendTwiml(
        res,
        `Passed On ${label} (Pass #${nextPassCount}). You Have Been Moved Down The Waitlist.`
      );
    }

    // ── LEAVE (LEAVE / CANCEL) ───────────────────────────────────────────────
    if (cmd.action === 'leave') {
      if (matchedEntries.length === 0) {
        return sendTwiml(
          res,
          'You Have No Active Waitlist Entries To Cancel.'
        );
      }

      const targetVenueId = toVenueId || primaryEntry.venue_id;
      const scopedEntries = matchedEntries.filter((row) => String(row.venue_id) === String(targetVenueId));
      const ids = scopedEntries.map((row) => row.id);
      const { error: cancelErr } = await supabase
        .from('commander_waitlist')
        .update({ status: 'removed' })
        .eq('venue_id', targetVenueId)
        .in('id', ids)
        .in('status', ['waiting', 'called']);

      if (cancelErr) {
        console.warn('[twilio-inbound] Leave update error:', cancelErr.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }

      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      return sendTwiml(
        res,
        `You Have Been Removed From The ${label} Waitlist. Reply JOIN <Game> Anytime To Rejoin.`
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

      return sendTwiml(
        res,
        `${label} Waitlist Status: Position #${pos} Of ${total} (${stateLabel}). Reply 1 To Confirm, 2 To Pass, Or LEAVE To Cancel.`
      );
    }

    // ── JOIN (JOIN [<ClubCode>] <stakes/game>) ──────────────────────────────
    if (cmd.action === 'join') {
      let resolvedVenueId =
        clubCodeVenueId ||
        toVenueId ||
        (distinctEntryVenues.length === 1 ? primaryEntry?.venue_id : null) ||
        null;
      let resolvedPlayerName = primaryEntry?.player_name || '';
      let matchedRoomMember = null;

      // SQL-filtered member lookup by phone variants (never unscoped .limit(500) table scan)
      let memberLookupQ = supabase
        .from('commander_members')
        .select('id, venue_id, first_name, last_name, phone')
        .limit(25);
      if (resolvedVenueId) {
        memberLookupQ = memberLookupQ.eq('venue_id', resolvedVenueId);
      }
      if (phoneVariants.length > 0) {
        memberLookupQ = memberLookupQ.in('phone', phoneVariants);
      } else {
        memberLookupQ = memberLookupQ.eq('phone', fromPhone);
      }

      const { data: members, error: membersErr } = await memberLookupQ;
      if (membersErr) {
        console.error('[twilio-inbound] member lookup error:', membersErr.message || membersErr);
        return sendTwiml(res, 'We Could Not Add You To The Waitlist Right Now. Please See The Front Desk.');
      }

      const phoneMembers = (members || []).filter(
        (m) => normalizePhoneLast10(m.phone) === last10
      );

      if (!resolvedVenueId) {
        const distinctMemberVenues = Array.from(new Set(phoneMembers.map((m) => String(m.venue_id))));
        if (distinctMemberVenues.length === 1) {
          resolvedVenueId = phoneMembers[0].venue_id;
        } else if (distinctMemberVenues.length > 1 || distinctEntryVenues.length > 1) {
          return sendTwiml(
            res,
            'Your Phone Number Belongs To Multiple Poker Clubs. Please Reply JOIN <ClubCode> <Stakes Game> (Example: JOIN ROYALS 1/3 NLH).'
          );
        }
      }

      if (!resolvedVenueId) {
        // Single-tenant room fallback: if the deployment has ONLY ONE active poker room
        // (checked via commander_venue_settings and active commander_games), route safely
        // to that single venue; if >1 venues exist, strictly require <ClubCode> (C-02).
        const { data: configuredVenues, error: cfgErr } = await supabase
          .from('commander_venue_settings')
          .select('venue_id')
          .limit(2);
        if (cfgErr) {
          console.warn('[twilio-inbound] venue settings count check warning:', cfgErr.message);
        }
        const distinctConfigured = Array.from(
          new Set((configuredVenues || []).map((v) => v?.venue_id).filter((v) => v !== null && v !== undefined))
        );
        if (distinctConfigured.length === 1) {
          resolvedVenueId = distinctConfigured[0];
        } else if (distinctConfigured.length === 0) {
          const { data: activeGameVenues, error: gvErr } = await supabase
            .from('commander_games')
            .select('venue_id')
            .in('status', ['running', 'waiting'])
            .limit(20);
          if (gvErr) {
            console.warn('[twilio-inbound] active game venues count warning:', gvErr.message);
          }
          const distinctGameVenues = Array.from(
            new Set((activeGameVenues || []).map((g) => g?.venue_id).filter((v) => v !== null && v !== undefined))
          );
          if (distinctGameVenues.length === 1) {
            resolvedVenueId = distinctGameVenues[0];
          }
        }
      }

      if (!resolvedVenueId) {
        return sendTwiml(
          res,
          'Please Include Your Club Code To Join By SMS (Example: JOIN <ClubCode> 1/3 NLH) Or Check In At The Front Desk.'
        );
      }

      matchedRoomMember = phoneMembers.find((m) => String(m.venue_id) === String(resolvedVenueId)) || null;
      if (!matchedRoomMember) {
        // Formatted phone fallback (e.g. `(713) 555-0100`) scoped strictly to `resolvedVenueId`
        const { data: venueMembers, error: vmErr } = await supabase
          .from('commander_members')
          .select('id, venue_id, first_name, last_name, phone')
          .eq('venue_id', resolvedVenueId)
          .limit(500);
        if (vmErr) {
          console.error('[twilio-inbound] venue member fallback lookup error:', vmErr.message || vmErr);
          return sendTwiml(res, 'We Could Not Add You To The Waitlist Right Now. Please See The Front Desk.');
        }
        matchedRoomMember = (venueMembers || []).find((m) => normalizePhoneLast10(m.phone) === last10) || null;
      }
      if (matchedRoomMember && !resolvedPlayerName) {
        resolvedPlayerName = `${matchedRoomMember.first_name || ''} ${matchedRoomMember.last_name || ''}`.trim();
      }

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
      const effectiveRawGame = clubCodeVenueId ? cmd.gameAfterClubCode : cmd.rawGame;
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

      // 2026-12-10 route audit: a text message put the sender straight onto
      // the list. A self-excluded or banned player joined by texting JOIN, and
      // the room's Max Waitlist Size did not apply. These are the two checks
      // the public join route runs (waitlist/public-join). The reply for an
      // excluded player says only to see the desk.
      // The member row is found by the last ten digits, as everywhere else in
      // this route: the stored phone is rarely in the format the carrier sends.
      // SQL-filtered member resolution already found `matchedRoomMember` for `resolvedVenueId`
      const excl = await checkPlayerSelfExclusion(supabase, {
        venueId: matchedGame.venue_id,
        memberId: matchedRoomMember?.id || null,
        playerPhone: fromPhone,
      });
      // An exclusion record that could not be read is "could not check",
      // never "not excluded": the join is refused, as public-join does.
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

      return sendTwiml(
        res,
        `Joined The ${gameLabel} Waitlist! Reply STATUS For Your Position Or LEAVE To Cancel.`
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
