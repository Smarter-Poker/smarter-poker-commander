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
 * Auth: PUBLIC (Twilio HMAC-SHA1 X-Twilio-Signature validated via crypto.timingSafeEqual,
 * plus write rate limiting). With TWILIO_AUTH_TOKEN unset the request cannot be
 * verified and is refused (2026-12-08): it used to be accepted unsigned, which
 * let anyone cancel or check in a waitlist entry by phone number.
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

const deadlineReply = (gameLabel) => `Your ${gameLabel} Waitlist Hold Has Expired Or Changed. Please See The Desk.`;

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

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const params = req.body && typeof req.body === 'object' ? req.body : {};
    const useTwiml = wantsTwiml(req, params);

    // Validate the Twilio signature on EVERY request. No token means no way to
    // tell Twilio from anybody else, so refuse, like webhooks/twilio/inbound.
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
    const bodyRaw = String(params.Body || params.body || params.message || '').trim();
    const digits = normalizePhoneDigits(fromRaw);

    if (!digits || digits.length < 7) {
      return sendReply(
        res,
        useTwiml,
        400,
        'Valid Sender Phone Number Is Required.',
        { command: 'invalid' }
      );
    }

    const parsed = parseSmsReplyCommand(bodyRaw);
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

    // Find active waitlist entries matching this phone number (bounded query)
    const { data: candidates, error: findErr } = await supabase
      .from('commander_waitlist')
      .select(
        'id, venue_id, player_id, player_name, player_phone, game_type, stakes, status, signup_method, position, checked_in_at, estimated_wait_minutes, notes, created_at, hold_expires_at, call_expires_at, last_called_at, call_count, arrival_extension_used'
      )
      .in('status', ['waiting', 'called'])
      // Any punctuation may sit between the digits: "(512) 555-0100".
      .ilike('player_phone', `%${digits.slice(-7).split('').join('%')}%`)
      .order('created_at', { ascending: false })
      .limit(20);

    if (findErr) {
      console.error('[waitlist/sms-reply] Lookup error:', findErr.message || findErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Waitlist Entry' },
      });
    }

    const entry = (candidates || []).find(
      (row) => normalizePhoneDigits(row.player_phone) === digits
    );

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

      // 2026-12-23: this answered "Extended" after changing only the notes and
      // the wait estimate, so the hold still ran out at the old time.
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
