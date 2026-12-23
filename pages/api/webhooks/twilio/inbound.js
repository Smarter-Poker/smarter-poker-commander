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
import { checkPlayerSelfExclusion } from '../../../../src/lib/commander/selfExclusionGuard';
import { waitlistCapacity, WAITLIST_FULL_MESSAGE } from '../../../../src/lib/commander/venueSettings';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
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
 * Pure helper: parses an inbound SMS body into a normalized waitlist action.
 * @param {string} bodyText
 * @returns {{ action: 'confirm'|'pass'|'status'|'leave'|'join'|'help', rawGame?: string }}
 */
export function parseInboundSmsCommand(bodyText) {
  const cleaned = String(bodyText ?? '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return { action: 'help' };

  const upper = cleaned.toUpperCase();
  const token = upper.replace(/[!?.]+$/g, '').trim();

  if (token === '1' || token === 'YES' || token === 'CONFIRM') {
    return { action: 'confirm' };
  }
  if (token === '2' || token === 'PASS' || token === 'DELAY') {
    return { action: 'pass' };
  }
  if (token === 'STATUS' || token === 'POS' || token === 'POSITION') {
    return { action: 'status' };
  }
  if (token === 'LEAVE' || token === 'CANCEL' || token === 'STOP') {
    return { action: 'leave' };
  }

  const joinMatch = cleaned.match(/^JOIN(?:\s+(.+))?$/i);
  if (joinMatch) {
    return { action: 'join', rawGame: String(joinMatch[1] || '').trim() };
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
    const bodyText = String(params.Body || '').trim();
    const last10 = normalizePhoneLast10(fromPhone);
    const cmd = parseInboundSmsCommand(bodyText);

    if (cmd.action === 'help') {
      return sendTwiml(
        res,
        'Club Commander Waitlist SMS: Reply 1 To Confirm Seat, 2 To Pass, STATUS For Queue Position, LEAVE To Cancel, Or JOIN <Stakes Game>.'
      );
    }

    if (!last10) {
      return sendTwiml(
        res,
        'Could Not Identify Your Phone Number. Please Check In At The Poker Room Front Desk.'
      );
    }

    const supabase = getSupabase();

    // Load active waitlist entries (waiting / called) and match by last 10 digits
    const { data: activeRows, error: listError } = await supabase
      .from('commander_waitlist')
      .select('id, venue_id, player_id, player_name, player_phone, game_type, stakes, status, position, notes, pass_count, created_at')
      .in('status', ['waiting', 'called'])
      .order('created_at', { ascending: false })
      .limit(500);

    if (listError) {
      console.warn('[twilio-inbound] Waitlist lookup error:', listError.message);
      return res.status(500).json({ error: 'Webhook Handler Failed' });
    }

    const matchedEntries = (activeRows || []).filter(
      (row) => normalizePhoneLast10(row.player_phone) === last10
    );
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

    // ── LEAVE (LEAVE / CANCEL / STOP) ────────────────────────────────────────
    if (cmd.action === 'leave') {
      if (matchedEntries.length === 0) {
        return sendTwiml(
          res,
          'You Have No Active Waitlist Entries To Cancel.'
        );
      }

      const ids = matchedEntries.map((row) => row.id);
      const { error: cancelErr } = await supabase
        .from('commander_waitlist')
        .update({ status: 'removed' })
        .in('id', ids);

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

    // ── JOIN (JOIN <stakes/game>) ────────────────────────────────────────────
    if (cmd.action === 'join') {
      let resolvedVenueId = primaryEntry?.venue_id || null;
      let resolvedPlayerName = primaryEntry?.player_name || '';

      if (!resolvedVenueId || !resolvedPlayerName) {
        const { data: members, error: membersErr } = await supabase
          .from('commander_members')
          .select('id, venue_id, first_name, last_name, phone')
          .limit(500);
        if (membersErr) {
          console.error('[twilio-inbound] member lookup error:', membersErr.message || membersErr);
        }

        const matchedMember = (members || []).find(
          (m) => normalizePhoneLast10(m.phone) === last10
        );
        if (matchedMember) {
          resolvedVenueId = resolvedVenueId || matchedMember.venue_id;
          const fullName = `${matchedMember.first_name || ''} ${matchedMember.last_name || ''}`.trim();
          resolvedPlayerName = resolvedPlayerName || fullName;
        }
      }

      let gamesQuery = supabase
        .from('commander_games')
        .select('id, venue_id, game_type, stakes, status')
        .in('status', ['running', 'waiting'])
        .limit(50);

      if (resolvedVenueId) {
        gamesQuery = gamesQuery.eq('venue_id', resolvedVenueId);
      }

      const { data: activeGames, error: gamesErr } = await gamesQuery;
      if (gamesErr) {
        console.warn('[twilio-inbound] Active games lookup error:', gamesErr.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }

      const games = activeGames || [];
      const matchedGame = matchActiveGame(games, cmd.rawGame);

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
      let roomMembers;
      try {
        ({ rows: roomMembers } = await readAllPages(
          () => supabase
            .from('commander_members')
            .select('id, phone')
            .eq('venue_id', matchedGame.venue_id),
          { maxRows: 100000 }
        ));
      } catch (roomMembersErr) {
        console.warn('[twilio-inbound] Member lookup for exclusion check failed:', roomMembersErr?.message || roomMembersErr);
        return sendTwiml(res, 'We Could Not Add You To The Waitlist Right Now. Please See The Front Desk.');
      }
      const roomMember = (roomMembers || []).find((m) => normalizePhoneLast10(m.phone) === last10) || null;
      const excl = await checkPlayerSelfExclusion(supabase, {
        venueId: matchedGame.venue_id,
        memberId: roomMember?.id || null,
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
