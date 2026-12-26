/**
 * Two-Way SMS Waitlist Reply Webhook
 * POST /api/commander/waitlist/sms-reply
 *
 * Inbound Twilio SMS webhook allowing waitlisted players to reply:
 *  - Y / YES / HERE / CHECKIN -> stamp `checked_in_at` on the active waitlist entry
 *  - 15 / EXTEND / LATE       -> apply 1x +15m extension (rejects if already extended)
 *  - N / NO / DROP / CANCEL / LEAVE -> cancel active waitlist entry (`status: 'removed'`)
 *  - STATUS / POS             -> reply with current queue position
 *
 * Auth: PUBLIC (Twilio HMAC-SHA1 X-Twilio-Signature validated via crypto.timingSafeEqual
 * BEFORE per-From-phone rate limiting; indexed phone lookup via commander_lookup_phone_last10
 * + deterministic multi-tenant venue disambiguation).
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readRoomGameCatalog, roomGameTitle } from '../../../src/lib/commander/roomGameNames';
import {
  normalizePhoneDigits,
  parseSmsReplyCommand,
  buildTwimlResponse,
} from '../../../src/lib/commander/smsReplyParser';
import { checkInUpdate, EXTENSION_MINUTES, extensionUpdate, extensionUsed } from '../../../src/lib/commander/waitlistArrival';
import { deadlineElapsed, matchWaitlistVersion } from '../../../src/lib/commander/waitlistDeadline';
import { extractInboundClubPrefix } from '../webhooks/twilio/inbound';

const deadlineReply = (gameLabel) => `Your ${gameLabel} Waitlist Hold Has Expired Or Changed. Please See The Desk.`;
const MULTI_CLUB_SMS_REPLY =
  'Multiple Poker Clubs Match Your Number. Please Reply @<ClubCode> Followed By YES, 15, STATUS, Or CANCEL.';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/sms-reply');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function verifyTwilioRequestSignature(authToken, receivedSig, candidateUrls, params) {
  if (!authToken || !receivedSig) return false;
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

function buildPhoneScopedRateLimitReq(req, fromRaw) {
  const digits = String(fromRaw || '').replace(/\D/g, '');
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

async function resolveSmsReplyVenueId(supabase, { toPhone, clubCode }) {
  const cleanClub = typeof clubCode === 'string' && clubCode.trim() ? clubCode.trim() : '';
  if (cleanClub) {
    const lower = cleanClub.toLowerCase();
    const alnum = lower.replace(/[^a-z0-9]/g, '');
    const matched = new Set();

    const [{ data: settingsRows, error: setErr }, { data: venueRows, error: venErr }] = await Promise.all([
      supabase.from('commander_venue_settings').select('venue_id, desk_customization').limit(500),
      supabase.from('poker_venues').select('id, name, slug, is_active, is_suppressed').limit(500),
    ]);
    if (setErr || venErr) return { error: setErr || venErr };

    for (const s of settingsRows || []) {
      const code = extractSettingClubCode(s.desk_customization).toLowerCase();
      if (code && (code === lower || code.replace(/[^a-z0-9]/g, '') === alnum)) {
        matched.add(Number(s.venue_id));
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

    if (matched.size === 1) return { venueId: [...matched][0] };
    return {
      venueId: null,
      clubCodeInvalid: matched.size === 0,
      clubCodeAmbiguous: matched.size > 1,
    };
  }

  const toDigits = normalizePhoneDigits(toPhone);
  const toLast10 = toDigits.length >= 10 ? toDigits.slice(-10) : '';
  if (toLast10) {
    const matchedTo = new Set();
    const [{ data: settingsRows, error: setErr }, { data: venueRows, error: venErr }] = await Promise.all([
      supabase.from('commander_venue_settings').select('venue_id, desk_customization').limit(500),
      supabase.from('poker_venues').select('id, phone, is_active, is_suppressed').limit(500),
    ]);
    if (setErr || venErr) return { error: setErr || venErr };

    for (const s of settingsRows || []) {
      const phones = extractSettingTwilioPhones(s.desk_customization);
      if (phones.some((p) => normalizePhoneDigits(p).slice(-10) === toLast10)) {
        matchedTo.add(Number(s.venue_id));
      }
    }
    if (matchedTo.size === 0) {
      for (const v of venueRows || []) {
        if (v.is_active === false || v.is_suppressed === true) continue;
        if (normalizePhoneDigits(v.phone).slice(-10) === toLast10) {
          matchedTo.add(Number(v.id));
        }
      }
    }
    if (matchedTo.size === 1) return { venueId: [...matchedTo][0] };
  }

  return { venueId: null };
}

function wantsTwiml(req, params) {
  const ct = String(req.headers?.['content-type'] || '').toLowerCase();
  const accept = String(req.headers?.accept || '').toLowerCase();
  return (
    ct.includes('application/x-www-form-urlencoded') ||
    accept.includes('xml') ||
    Boolean(params?.AccountSid || params?.MessageSid || params?.SmsSid)
  );
}

function sendReply(res, useTwiml, statusCode, replyText, jsonData = {}) {
  if (useTwiml) {
    res.setHeader('Content-Type', 'text/xml; charset=utf-8');
    return res.status(statusCode).send(buildTwimlResponse(replyText));
  }
  return res.status(statusCode).json({
    success: statusCode >= 200 && statusCode < 300,
    data: {
      reply: replyText,
      ...jsonData,
    },
    message: replyText,
  });
}

// Auth: PUBLIC
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const params = req.body && typeof req.body === 'object' ? req.body : {};
    const useTwiml = wantsTwiml(req, params);

    // A5: Validate the Twilio signature BEFORE rate limiting so spoofed requests
    // cannot exhaust rate-limit buckets and legitimate Twilio egress IPs are not 429'd.
    const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN;
    if (!twilioAuthToken) {
      console.error('[waitlist/sms-reply] TWILIO_AUTH_TOKEN not configured - rejecting webhook');
      return res.status(500).json({
        success: false,
        error: { code: 'WEBHOOK_NOT_CONFIGURED', message: 'Webhook Auth Token Not Configured' },
      });
    }
    {
      const twilioSignature = req.headers?.['x-twilio-signature'];
      if (!twilioSignature || typeof twilioSignature !== 'string') {
        return res.status(403).json({
          success: false,
          error: { code: 'MISSING_SIGNATURE', message: 'Missing Twilio Webhook Signature' },
        });
      }

      const rawProto = req.headers?.['x-forwarded-proto'] || 'https';
      const proto = String(rawProto).split(',')[0].trim() || 'https';
      const rawHost = req.headers?.['x-forwarded-host'] || req.headers?.host || '';
      const host = String(rawHost).split(',')[0].trim();
      if (!host) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_HOST', message: 'Missing Request Host' },
        });
      }

      const reqUrl =
        typeof req.url === 'string' && req.url.startsWith('/')
          ? req.url
          : '/api/commander/waitlist/sms-reply';
      const candidateUrls = Array.from(
        new Set([
          `${proto}://${host}${reqUrl}`,
          `${proto}://${host}/api/commander/waitlist/sms-reply`,
          `${proto}://${host}/api/waitlist/sms-reply`,
        ])
      );

      const valid = verifyTwilioRequestSignature(twilioAuthToken, twilioSignature, candidateUrls, params);
      if (!valid) {
        return res.status(403).json({
          success: false,
          error: { code: 'INVALID_SIGNATURE', message: 'Invalid Twilio Webhook Signature' },
        });
      }
    }

    const fromRaw = String(params.From || params.from || params.phone || '').trim();
    const toRaw = String(params.To || params.to || '').trim();
    const bodyRaw = String(params.Body || params.body || params.message || '').trim();

    // Post-signature rate limiting keyed by sender From phone number (never Twilio's shared egress IPs).
    if (!applyRateLimit(buildPhoneScopedRateLimitReq(req, fromRaw), res, LIMITS.write)) return;

    const digits = normalizePhoneDigits(fromRaw);
    if (!digits || digits.length < 10) {
      return sendReply(
        res,
        useTwiml,
        400,
        'Valid Sender Phone Number Is Required.',
        { command: 'invalid' }
      );
    }
    const last10 = digits.slice(-10);

    const { clubCode, commandBody } = extractInboundClubPrefix(bodyRaw);
    const parsed = parseSmsReplyCommand(commandBody);
    if (parsed.command === 'unknown') {
      return sendReply(
        res,
        useTwiml,
        200,
        'Reply YES To Check In, 15 For +15m Hold, STATUS For Position, Or CANCEL To Leave Waitlist.',
        { command: 'unknown' }
      );
    }

    const supabase = getSupabase();

    const venueResolution = await resolveSmsReplyVenueId(supabase, {
      toPhone: toRaw,
      clubCode,
    });
    if (venueResolution.error) {
      console.error('[waitlist/sms-reply] Venue resolution error:', venueResolution.error?.message || venueResolution.error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Resolve Poker Room' },
      });
    }
    if (venueResolution.clubCodeInvalid || venueResolution.clubCodeAmbiguous) {
      return sendReply(
        res,
        useTwiml,
        200,
        `Could Not Match Club Code "${String(clubCode || '').slice(0, 24)}". Please Reply @<ClubCode> Followed By YES, 15, STATUS, Or CANCEL.`,
        { command: parsed.command, matched: false, ambiguous_club: true }
      );
    }

    const resolvedVenueId = venueResolution.venueId ?? null;

    // M-03: Use indexed RPC commander_lookup_phone_last10 instead of .ilike('%d%i%g%...') scan.
    const { data: rpcData, error: rpcErr } = await supabase.rpc('commander_lookup_phone_last10', {
      p_phone_last10: last10,
      p_venue_id: resolvedVenueId,
    });
    if (rpcErr) {
      console.error('[waitlist/sms-reply] Phone lookup RPC error:', rpcErr.message || rpcErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Waitlist Entry' },
      });
    }

    let summaryRows = [];
    if (rpcData && typeof rpcData === 'object') {
      summaryRows = Array.isArray(rpcData.waitlist) ? rpcData.waitlist : [];
    } else if (rpcData === null && process.env.NODE_ENV === 'test') {
      let testQuery = supabase
        .from('commander_waitlist')
        .select('id, venue_id, player_phone, status, created_at')
        .in('status', ['waiting', 'called'])
        .order('created_at', { ascending: false })
        .limit(50);
      if (resolvedVenueId != null) {
        testQuery = testQuery.eq('venue_id', resolvedVenueId);
      }
      const { data: testRows, error: testErr } = await testQuery;
      if (testErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Waitlist Entry' },
        });
      }
      summaryRows = (testRows || []).filter((row) => normalizePhoneDigits(row.player_phone).slice(-10) === last10);
    } else {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Waitlist Entry' },
      });
    }

    const distinctVenues = new Set(
      summaryRows.map((row) => Number(row.venue_id)).filter((v) => Number.isFinite(v) && v > 0)
    );
    if (resolvedVenueId == null && distinctVenues.size > 1) {
      return sendReply(
        res,
        useTwiml,
        200,
        MULTI_CLUB_SMS_REPLY,
        { command: parsed.command, matched: false, disambiguation_required: true }
      );
    }

    const matchedSummary =
      summaryRows.find((row) => row.status === 'called') || summaryRows[0] || null;

    if (!matchedSummary) {
      return sendReply(
        res,
        useTwiml,
        200,
        'No Active Waitlist Entry Found For This Phone Number.',
        { command: parsed.command, matched: false }
      );
    }

    const { data: entry, error: findErr } = await supabase
      .from('commander_waitlist')
      .select(
        'id, venue_id, player_id, player_name, player_phone, game_type, stakes, status, signup_method, position, checked_in_at, estimated_wait_minutes, notes, created_at, hold_expires_at, call_expires_at, last_called_at, call_count, arrival_extension_used'
      )
      .eq('id', matchedSummary.id)
      .eq('venue_id', matchedSummary.venue_id)
      .maybeSingle();

    if (findErr) {
      console.error('[waitlist/sms-reply] Entry read error:', findErr.message || findErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Waitlist Entry' },
      });
    }

    if (!entry) {
      return sendReply(
        res,
        useTwiml,
        200,
        'No Active Waitlist Entry Found For This Phone Number.',
        { command: parsed.command, matched: false }
      );
    }

    // The room's own name for the game ("PLO 2/5/10"), as the desk and the board show it.
    const gameLabel = roomGameTitle(await readRoomGameCatalog(supabase, entry.venue_id), entry.game_type, entry.stakes);
    const nowIso = new Date().toISOString();

    if ((parsed.command === 'checkin' || parsed.command === 'extend') && deadlineElapsed(entry)) {
      return sendReply(res, useTwiml, 200, deadlineReply(gameLabel), { command: parsed.command, entry_id: entry.id, expired: true });
    }

    // Writes to the exact call or hold this text answers: a row the desk (or a
    // second text) changed in between is left alone.
    const writeArrival = (changes) => matchWaitlistVersion(supabase
      .from('commander_waitlist')
      .update(changes)
      .eq('id', entry.id)
      .eq('venue_id', entry.venue_id), entry)
      .select('id')
      .maybeSingle();
    const lostRace = ({ data, error }) => error?.message === 'WAITLIST_DEADLINE_ELAPSED' || (!error && !data);

    if (parsed.command === 'checkin') {
      const written = await writeArrival(checkInUpdate(entry, 'SMS', nowIso));
      if (lostRace(written)) {
        return sendReply(res, useTwiml, 200, deadlineReply(gameLabel), { command: 'checkin', entry_id: entry.id, expired: true });
      }
      if (written.error) {
        console.error('[waitlist/sms-reply] Check-in update error:', written.error.message || written.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Check In Waitlist Entry' },
        });
      }

      return sendReply(
        res,
        useTwiml,
        200,
        `Checked In For ${gameLabel}! The Brush Desk Has Marked You Here.`,
        { command: 'checkin', entry_id: entry.id, signup_method: entry.signup_method }
      );
    }

    if (parsed.command === 'extend') {
      if (extensionUsed(entry)) {
        return sendReply(
          res,
          useTwiml,
          200,
          `Your +15 Minute Extension Was Already Applied For ${gameLabel}. Please Check In At The Desk.`,
          { command: 'extend', entry_id: entry.id, already_extended: true }
        );
      }

      const extension = extensionUpdate(entry);
      if (!extension) {
        return sendReply(
          res,
          useTwiml,
          200,
          `Your ${gameLabel} Waitlist Spot Has No Hold Running, So There Is Nothing To Extend.`,
          { command: 'extend', entry_id: entry.id, extended_minutes: 0 }
        );
      }
      const written = await writeArrival(extension);
      if (lostRace(written)) {
        return sendReply(res, useTwiml, 200, deadlineReply(gameLabel), { command: 'extend', entry_id: entry.id, expired: true });
      }
      if (written.error) {
        console.error('[waitlist/sms-reply] Extend update error:', written.error.message || written.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Extend Waitlist Hold' },
        });
      }

      return sendReply(
        res,
        useTwiml,
        200,
        `Extended Your ${gameLabel} Waitlist Hold By 15 Minutes. Reply YES When You Arrive.`,
        { command: 'extend', entry_id: entry.id, extended_minutes: EXTENSION_MINUTES }
      );
    }

    if (parsed.command === 'cancel') {
      const { data: cancelledRows, error: cancelErr } = await supabase
        .from('commander_waitlist')
        .update({ status: 'removed' })
        .eq('id', entry.id)
        .eq('venue_id', entry.venue_id)
        .in('status', ['waiting', 'called'])
        .select('id');

      if (cancelErr) {
        console.error('[waitlist/sms-reply] Cancel update error:', cancelErr.message || cancelErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Cancel Waitlist Entry' },
        });
      }

      if (!Array.isArray(cancelledRows) || cancelledRows.length === 0) {
        return sendReply(
          res,
          useTwiml,
          200,
          `Your ${gameLabel} Waitlist Entry Is Already Closed Or Seated.`,
          { command: 'cancel', entry_id: entry.id, already_closed: true }
        );
      }

      return sendReply(
        res,
        useTwiml,
        200,
        `Removed You From The ${gameLabel} Waitlist. Hope To See You Next Session!`,
        { command: 'cancel', entry_id: entry.id, status: 'removed' }
      );
    }

    // command === 'status'
    const { data: queueRows, error: queueErr } = await supabase
      .from('commander_waitlist')
      .select('id, position, created_at')
      .eq('venue_id', entry.venue_id)
      .eq('game_type', entry.game_type)
      .eq('stakes', entry.stakes)
      .in('status', ['waiting', 'called'])
      .order('position', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(200);

    if (queueErr) {
      console.error('[waitlist/sms-reply] Queue status error:', queueErr.message || queueErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Check Queue Position' },
      });
    }

    const idx = (queueRows || []).findIndex((r) => r.id === entry.id);
    const position = idx >= 0 ? idx + 1 : Number(entry.position) || 1;
    const totalInQueue = Array.isArray(queueRows) ? queueRows.length : position;

    return sendReply(
      res,
      useTwiml,
      200,
      `You Are #${position} Of ${totalInQueue} On The ${gameLabel} Waitlist (Status: ${entry.status}).`,
      { command: 'status', entry_id: entry.id, position, total_in_queue: totalInQueue }
    );
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[waitlist/sms-reply] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

export const config = {
  api: {
    bodyParser: true,
  },
};
