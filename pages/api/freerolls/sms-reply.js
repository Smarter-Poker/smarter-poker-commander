/**
 * Two-Way SMS Freeroll RSVP Reply Webhook
 * POST /api/commander/freerolls/sms-reply
 *
 * Inbound Twilio SMS webhook allowing qualified freeroll players to reply:
 *  - YES / Y / CONFIRM / IN          -> confirm RSVP (`rsvp_status = 'confirmed'`)
 *  - NO / N / DECLINE / OUT / DROP   -> decline RSVP + auto-promote top waiting alternate
 *  - DEFER / NEXT / POSTPONE         -> defer seat to venue's next upcoming freeroll via RPC
 *  - STOP / UNSUBSCRIBE              -> compliant opt-out confirmation without mutating seats
 *
 * Auth: PUBLIC Twilio HMAC-SHA1 X-Twilio-Signature validated via crypto.timingSafeEqual
 * (fail-closed 403 when TWILIO_AUTH_TOKEN is set and signature is missing/invalid),
 * or authenticated staff/test bearer via guardStaff when no Twilio signature is sent.
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { normalizePhoneDigits, buildTwimlResponse } from '../../../src/lib/commander/smsReplyParser';
import { parseFreerollSmsReply } from '../../../src/lib/commander/freerollPhase5Engine';
import { formatSmsPhoneE164 } from '../../../src/lib/commander/freerollDelivery';
import { processFreerollSmsReply } from '../../../src/lib/commander/freerollSmsReplyProcessor';

export { processFreerollSmsReply };

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/sms-reply');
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

/**
 * Saves the choice and returns whether it now holds. The player is told only
 * what this returns: until 2026-12-23 every write failed (it sent an
 * updated_at column the table never had), the failure was logged, and the
 * reply said "Opted Out" to people who still received texts.
 */
async function persistSmsOptStatus(supabase, e164, isActive) {
  const { data, error } = await supabase
    .from('newsletter_subscribers')
    .upsert(
      { email: `sms:${e164}`, is_active: isActive, unsubscribed_at: isActive ? null : new Date().toISOString() },
      { onConflict: 'email' }
    )
    .select('is_active');
  if (error) {
    console.error('[freerolls/sms-reply] SMS choice was not saved:', error.message || error);
    return false;
  }
  // The database drops the row, without an error, for a number that is
  // suppressed platform-wide: it gets no texts, so STOP holds and START does not.
  if (!data?.length) return !isActive;
  return data[0].is_active === isActive;
}

// Auth: PUBLIC (Twilio HMAC-SHA1 signature or authenticated staff bearer)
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

    const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN;
    const twilioSignature = req.headers?.['x-twilio-signature'];
    const hasBearerOrStaff = Boolean(req.headers?.authorization || req.headers?.['x-staff-session']);

    let staffGuard = null;
    if (twilioSignature || !hasBearerOrStaff) {
      if (!twilioAuthToken) {
        console.error('[freerolls/sms-reply] TWILIO_AUTH_TOKEN not configured - rejecting webhook');
        return res.status(500).json({
          success: false,
          error: { code: 'WEBHOOK_NOT_CONFIGURED', message: 'Webhook Auth Token Not Configured' },
        });
      }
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
          : '/api/commander/freerolls/sms-reply';
      const candidateUrls = Array.from(
        new Set([
          `${proto}://${host}${reqUrl}`,
          `${proto}://${host}/api/commander/freerolls/sms-reply`,
          `${proto}://${host}/api/freerolls/sms-reply`,
        ])
      );

      const valid = verifyTwilioRequestSignature(twilioAuthToken, twilioSignature, candidateUrls, params);
      if (!valid) {
        return res.status(403).json({
          success: false,
          error: { code: 'INVALID_SIGNATURE', message: 'Invalid Twilio Webhook Signature' },
        });
      }
    } else {
      const guard = await guardStaff(req, res);
      if (!guard) return;
      if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Processing Freeroll SMS Replies')) return;
      staffGuard = guard;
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

    // Rate-limit AFTER Twilio signature validation, scoped per sender phone
    // so Twilio webhook bursts from hundreds of players never 429-starve a shared webhook IP.
    if (!applyRateLimit(req, res, { ...LIMITS.write, scope: `:phone:${digits}` })) return;

    const parsed = parseFreerollSmsReply(bodyRaw);

    if (parsed.command === 'stop') {
      const e164 = formatSmsPhoneE164(fromRaw) || (digits.length === 10 ? `+1${digits}` : `+${digits}`);
      if (!(await persistSmsOptStatus(getSupabase(), e164, false))) {
        // Twilio shows the player only a 200 reply.
        return sendReply(
          res,
          useTwiml,
          useTwiml ? 200 : 503,
          'We Could Not Save Your Opt Out. Please Reply STOP Again Or Tell The Front Desk.',
          { command: 'stop', opted_out: false }
        );
      }
      return sendReply(
        res,
        useTwiml,
        200,
        'You Have Been Opted Out Of Free Roll SMS Alerts. Your Current Seat Was Not Changed. Reply START To Re-Subscribe.',
        { command: 'stop', opted_out: true }
      );
    }

    if (parsed.command === 'start') {
      const e164 = formatSmsPhoneE164(fromRaw) || (digits.length === 10 ? `+1${digits}` : `+${digits}`);
      if (!(await persistSmsOptStatus(getSupabase(), e164, true))) {
        return sendReply(
          res,
          useTwiml,
          useTwiml ? 200 : 503,
          'We Could Not Turn Free Roll SMS Alerts Back On. Please See The Front Desk.',
          { command: 'start', resubscribed: false }
        );
      }
      return sendReply(
        res,
        useTwiml,
        200,
        'You Have Been Re-Subscribed To Free Roll SMS Alerts. Reply YES To Confirm, NO To Decline, Or STOP To Opt Out.',
        { command: 'start', opted_out: false, resubscribed: true }
      );
    }

    if (parsed.command === 'unknown') {
      return sendReply(
        res,
        useTwiml,
        200,
        'Reply YES To Confirm Your Free Roll Seat, NO To Decline, DEFER To Move To Next Event, Or STOP To Opt Out.',
        { command: 'unknown' }
      );
    }

    const supabase = getSupabase();
    const outcome = await processFreerollSmsReply({
      supabase,
      fromPhone: fromRaw,
      command: parsed.command,
      venueId: staffGuard?.venue_id ?? null,
    });

    if (outcome.statusCode >= 500 && outcome.error) {
      return res.status(outcome.statusCode).json({
        success: false,
        error: outcome.error,
      });
    }

    return sendReply(
      res,
      useTwiml,
      outcome.statusCode,
      outcome.reply,
      outcome.data || {},
    );
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[freerolls/sms-reply] Error reporting failed:', _loggingErr?.message || _loggingErr);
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
