/**
 * Club Member Smarter.Poker Invite & Account-Connected SMS Delivery
 *
 * Sends concise, TCPA-compliant Smarter.Poker onboarding / club-connection SMS
 * links through either direct Twilio (when Twilio credentials are configured)
 * or World Hub's signed `commander-sms` relay.
 *
 * Security & Compliance invariants:
 *   - Fails closed on carrier suppression check errors (`fn_sms_number_is_suppressed`).
 *   - Honors player SMS opt-out preferences (`commander_player_preferences`).
 *   - Validates destination country & line type (`checkSmsDestination`) and
 *     enforces platform + durable per-phone (5/hr) + per-venue (60/hr) ceilings.
 *   - Attaches `StatusCallback` -> `/api/webhooks/twilio-status` on every send.
 *   - Never logs raw phone numbers, invite URLs, or raw invite tokens.
 */
import crypto from 'crypto';
import { mintRelayTicket, RELAY_PURPOSE_SMS } from '../relay/relayTicket';
import { isSmsNumberSuppressed, smsStatusCallbackUrl } from './smsSafety';
import { checkSmsDestination, globalSendAllowed } from './smsSendGuard';

const DEFAULT_SMS_RELAY_URL = 'https://smarter.poker/api/internal/commander-sms';
const PHONE_LIMIT = { endpoint: 'commander/member-invite-sms:phone', max: 5, windowMinutes: 60, lockoutMinutes: 60 };
const VENUE_LIMIT = { endpoint: 'commander/member-invite-sms:venue', max: 60, windowMinutes: 60, lockoutMinutes: 60 };

/**
 * Format raw phone input into canonical E.164 (`+<digits>`).
 * Supports 10-digit US/CA numbers (`+1...`), 11-digit `1...` numbers (`+...`),
 * and explicit `+<digits>` international E.164 inputs.
 */
export function formatInviteSmsPhoneE164(rawPhone) {
  if (typeof rawPhone !== 'string' && typeof rawPhone !== 'number') return null;
  const trimmed = String(rawPhone).trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('+')) {
    const digits = trimmed.slice(1).replace(/\D/g, '');
    if (/^[1-9]\d{6,14}$/.test(digits)) return `+${digits}`;
    return null;
  }

  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10 && /^[2-9]/.test(digits)) {
    return `+1${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('1')) {
    return `+${digits}`;
  }
  return null;
}

/** 'direct' | 'relay' | null */
export function smsInviteTransport(env = process.env) {
  const safeEnv = env || {};
  if (
    safeEnv.TWILIO_ACCOUNT_SID &&
    safeEnv.TWILIO_AUTH_TOKEN &&
    (safeEnv.TWILIO_MESSAGING_SERVICE_SID || safeEnv.TWILIO_PHONE_NUMBER)
  ) {
    return 'direct';
  }
  if (safeEnv.SUPABASE_JWT_SECRET) {
    return 'relay';
  }
  return null;
}

/**
 * Build concise, <= 320-char TCPA-compliant SMS body preserving link & STOP opt-out.
 */
export function buildMemberInviteSmsBody({
  venueName,
  mode = 'invite',
  inviteUrl = '',
  clubUrl = '',
} = {}) {
  const safeMode = mode === 'connected' ? 'connected' : 'invite';
  const targetUrl = safeMode === 'invite'
    ? String(inviteUrl || 'https://smarter.poker/auth/signup').trim()
    : String(clubUrl || 'https://smarter.poker/hub/social-pages?tab=following').trim();
  const cleanClub = String(venueName || 'Your Poker Club').replace(/\s+/g, ' ').trim() || 'Your Poker Club';
  const suffix = 'Reply STOP To Opt Out.';

  const compose = (clubLabel) => (
    safeMode === 'invite'
      ? `${clubLabel}: Finish Your Smarter.Poker Account & Profile Photo: ${targetUrl} ${suffix}`
      : `${clubLabel} Added To Your Smarter.Poker Account. View Club & Photo: ${targetUrl} ${suffix}`
  );

  let body = compose(cleanClub.slice(0, 64));
  if (body.length <= 320) return body;

  const overhead = compose('').length;
  const maxClubLen = Math.max(6, 320 - overhead);
  body = compose(cleanClub.slice(0, maxClubLen).trim() || 'Club');
  if (body.length <= 320) return body;

  return `${targetUrl} ${suffix}`.slice(0, 320);
}

/**
 * Send a Smarter.Poker onboarding or club-connected SMS link with full safety,
 * suppression, preference, and durable rate-limit enforcement. Never throws.
 */
export async function sendMemberInviteSms({
  supabase,
  venueId,
  phone,
  userId = null,
  venueName,
  mode = 'invite',
  inviteUrl = '',
  clubUrl = '',
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const e164 = formatInviteSmsPhoneE164(phone);
  if (!e164) {
    return { sent: false, reason: 'invalid_phone' };
  }

  const dest = checkSmsDestination(e164);
  if (!dest.ok) {
    return { sent: false, reason: 'destination_blocked' };
  }

  if (!supabase || typeof supabase.rpc !== 'function') {
    return { sent: false, reason: 'suppression_check_failed' };
  }

  // Fail closed if fn_sms_number_is_suppressed RPC errors or throws
  let suppressionRpcErrored = false;
  const trackedSuppressionClient = {
    rpc: async (fn, args) => {
      try {
        const res = await supabase.rpc(fn, args);
        if (res?.error) suppressionRpcErrored = true;
        return res;
      } catch (err) {
        suppressionRpcErrored = true;
        throw err;
      }
    },
  };
  const suppressed = await isSmsNumberSuppressed(trackedSuppressionClient, e164);
  if (suppressionRpcErrored) {
    return { sent: false, reason: 'suppression_check_failed' };
  }
  if (suppressed) {
    return { sent: false, suppressed: true, reason: 'sms_suppressed' };
  }

  // Respect linked member's venue notification opt-out preferences
  if (userId) {
    if (typeof supabase.from !== 'function') {
      return { sent: false, reason: 'preferences_check_failed' };
    }
    try {
      const { data: prefsRow, error: prefsErr } = await supabase
        .from('commander_player_preferences')
        .select('notification_preferences')
        .eq('venue_id', Number(venueId))
        .eq('player_id', userId)
        .maybeSingle();

      if (prefsErr) {
        return { sent: false, reason: 'preferences_check_failed' };
      }

      const np = prefsRow?.notification_preferences && typeof prefsRow.notification_preferences === 'object'
        ? prefsRow.notification_preferences
        : null;
      const smsOptedOut = np
        ? (typeof np.sms === 'boolean' ? np.sms === false : np.sms_enabled === false)
        : (prefsRow?.sms === false || prefsRow?.sms_enabled === false);

      if (smsOptedOut) {
        return { sent: false, reason: 'sms_opted_out' };
      }
    } catch {
      return { sent: false, reason: 'preferences_check_failed' };
    }
  }

  const globalStatus = await globalSendAllowed(supabase);
  if (globalStatus === 'limited') {
    return { sent: false, reason: 'sms_rate_limited' };
  }
  if (globalStatus !== 'ok') {
    return { sent: false, reason: 'rate_limit_unavailable' };
  }

  const phoneHash = crypto.createHash('sha256').update(e164).digest('hex');
  const limitChecks = [
    [`member-invite-sms|${phoneHash}`, PHONE_LIMIT],
    [`member-invite-sms:venue:${venueId}`, VENUE_LIMIT],
  ];

  for (const [identifier, rule] of limitChecks) {
    try {
      const { data, error } = await supabase.rpc('fn_rate_limit_hit', {
        p_identifier: identifier,
        p_endpoint: rule.endpoint,
        p_max_requests: rule.max,
        p_window_minutes: rule.windowMinutes,
        p_lockout_minutes: rule.lockoutMinutes,
      });
      if (error || !data || typeof data.allowed !== 'boolean') {
        return { sent: false, reason: 'rate_limit_unavailable' };
      }
      if (data.allowed === false) {
        return { sent: false, reason: 'sms_rate_limited' };
      }
    } catch {
      return { sent: false, reason: 'rate_limit_unavailable' };
    }
  }

  const transport = smsInviteTransport(env);
  if (!transport) {
    return { sent: false, reason: 'sms_unconfigured' };
  }

  const safeMode = mode === 'connected' ? 'connected' : 'invite';
  const body = buildMemberInviteSmsBody({ venueName, mode: safeMode, inviteUrl, clubUrl });

  try {
    if (transport === 'direct') {
      const sid = String(env.TWILIO_ACCOUNT_SID).trim();
      const token = String(env.TWILIO_AUTH_TOKEN).trim();
      const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`;
      const auth = Buffer.from(`${sid}:${token}`).toString('base64');

      const params = new URLSearchParams({
        To: e164,
        Body: body,
        StatusCallback: smsStatusCallbackUrl(env),
      });
      if (env.TWILIO_MESSAGING_SERVICE_SID) {
        params.set('MessagingServiceSid', String(env.TWILIO_MESSAGING_SERVICE_SID).trim());
      } else {
        params.set('From', String(env.TWILIO_PHONE_NUMBER).trim());
      }

      const res = await fetchImpl(twilioUrl, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
        signal: AbortSignal.timeout(15000),
      });
      const resBody = await res.json().catch(() => ({}));
      if (res.ok && resBody?.sid) {
        return { sent: true, id: resBody.sid, transport: 'direct' };
      }
      const errCode = Number(resBody?.code);
      if (resBody?.suppressed === true || [21211, 21610, 21614].includes(errCode)) {
        return { sent: false, suppressed: true, reason: 'sms_suppressed', transport: 'direct' };
      }
      console.warn('[memberInviteSms] direct Twilio delivery failed:', res.status, Number.isFinite(errCode) ? errCode : 'unknown');
      return { sent: false, reason: 'sms_send_failed', transport: 'direct' };
    }

    const payload = JSON.stringify({
      to: e164,
      body,
      statusCallback: smsStatusCallbackUrl(env),
      venueId: Number.isFinite(Number(venueId)) ? Number(venueId) : null,
      mode: safeMode,
    });
    const relayUrl = env.COMMANDER_SMS_RELAY_URL || DEFAULT_SMS_RELAY_URL;
    const res = await fetchImpl(relayUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-relay-ticket': mintRelayTicket(env.SUPABASE_JWT_SECRET, RELAY_PURPOSE_SMS, payload),
      },
      body: JSON.stringify({ payload }),
      signal: AbortSignal.timeout(20000),
    });
    const resBody = await res.json().catch(() => ({}));
    if (res.status === 422 && resBody?.suppressed === true) {
      return { sent: false, suppressed: true, reason: 'sms_suppressed', transport: 'relay' };
    }
    if (res.status === 503 && (resBody?.reason === 'twilio_unconfigured' || resBody?.error === 'twilio_unconfigured')) {
      return { sent: false, reason: 'sms_unconfigured', transport: 'relay' };
    }
    if (res.ok && resBody?.ok) {
      return { sent: true, id: resBody.sid || resBody.id || null, transport: 'relay' };
    }
    console.warn('[memberInviteSms] relay delivery failed:', res.status, resBody?.reason || 'unknown');
    return { sent: false, reason: 'sms_send_failed', transport: 'relay' };
  } catch {
    console.warn('[memberInviteSms] delivery request failed');
    return { sent: false, reason: 'sms_network_error', transport };
  }
}
