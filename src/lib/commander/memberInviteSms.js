/**
 * Club Member Smarter.Poker Invite & Account-Connected SMS Delivery
 *
 * Sends concise, TCPA-compliant Smarter.Poker onboarding / club-connection SMS
 * links through either direct Twilio (when Twilio credentials are configured)
 * or World Hub's signed `commander-sms` relay.
 *
 * Security & Compliance invariants:
 *   - Fails closed on carrier suppression check errors (`fn_sms_number_is_suppressed`)
 *     and requires strict boolean return values.
 *   - Enforces TCPA opt-out fail-closed across venue kill-switch
 *     (`commander_venue_settings.sms_notifications_enabled`), inbound STOP records
 *     (`newsletter_subscribers`), venue + global `commander_player_preferences`,
 *     and World Hub `notification_preferences`.
 *   - Validates destination country & line type (`checkSmsDestination`, rejecting
 *     `FIXED_LINE` landlines), checks transport config BEFORE burning any rate
 *     limit bucket, and enforces per-venue (30/hr) -> per-phone (5/hr) BEFORE
 *     consuming the shared platform OTP/MFA ceiling (`globalSendAllowed`).
 *   - Never logs raw phone numbers, invite URLs, or raw invite tokens.
 */
import crypto from 'crypto';
import { mintRelayTicket, RELAY_PURPOSE_SMS } from '../relay/relayTicket';
import { smsStatusCallbackUrl } from './smsSafety';
import { checkSmsDestination, globalSendAllowed } from './smsSendGuard';

const DEFAULT_HUB_URL = 'https://smarter.poker';
const PHONE_LIMIT = { endpoint: 'commander/member-invite-sms:phone', identifierType: 'phone', max: 5, windowMinutes: 60, lockoutMinutes: 60 };
const VENUE_LIMIT = { endpoint: 'commander/member-invite-sms:venue', identifierType: 'venue', max: 30, windowMinutes: 60, lockoutMinutes: 60 };
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]+/g;

function trimEnv(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function resolveSmsRelayUrl(env = process.env) {
  const safeEnv = env || {};
  const explicit = trimEnv(safeEnv.COMMANDER_SMS_RELAY_URL);
  if (explicit) return explicit;
  const hubBase = (trimEnv(safeEnv.NEXT_PUBLIC_HUB_URL) || DEFAULT_HUB_URL).replace(/\/+$/, '');
  return `${hubBase}/api/internal/commander-sms`;
}

function resolveExplicitRelayStatusCallback(env = process.env) {
  const safeEnv = env || {};
  const explicit = trimEnv(safeEnv.TWILIO_STATUS_CALLBACK_URL);
  if (!explicit) return null;
  try {
    const parsed = new URL(explicit);
    if (parsed.protocol === 'https:' && parsed.pathname.replace(/\/+$/, '') === '/api/webhooks/twilio-status') {
      parsed.pathname = '/api/webhooks/twilio-status';
      return parsed.toString();
    }
  } catch { /* ignore invalid callback URL */ }
  return null;
}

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
  const sid = trimEnv(safeEnv.TWILIO_ACCOUNT_SID);
  const authToken = trimEnv(safeEnv.TWILIO_AUTH_TOKEN);
  const sender = trimEnv(safeEnv.TWILIO_MESSAGING_SERVICE_SID) || trimEnv(safeEnv.TWILIO_PHONE_NUMBER);
  if (sid && authToken && sender) {
    return 'direct';
  }
  if (trimEnv(safeEnv.SUPABASE_JWT_SECRET)) {
    return 'relay';
  }
  return null;
}

/**
 * Build concise, TCPA-compliant SMS body stripping ASCII control characters
 * and guaranteeing `"Reply STOP To Opt Out."` is never truncated.
 * Budget is <= 320 chars by default, or <= 480 chars when `digitalPassUrl`
 * is appended.
 */
export function buildMemberInviteSmsBody({
  venueName,
  mode = 'invite',
  inviteUrl = '',
  clubUrl = '',
  digitalPassUrl = '',
} = {}) {
  const safeMode = mode === 'connected' ? 'connected' : 'invite';
  const sanitizeUrl = (val) => String(val || '').replace(CONTROL_CHAR_RE, '').trim();
  const targetUrl = safeMode === 'invite'
    ? (sanitizeUrl(inviteUrl) || `${DEFAULT_HUB_URL}/auth/signup`)
    : (sanitizeUrl(clubUrl) || `${DEFAULT_HUB_URL}/hub/social-pages?tab=following`);
  const safePassUrl = sanitizeUrl(digitalPassUrl);
  const maxLen = safePassUrl ? 480 : 320;
  const cleanClub = String(venueName || 'Your Poker Club')
    .replace(CONTROL_CHAR_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Your Poker Club';
  const suffix = 'Reply STOP To Opt Out.';
  const passSegment = safePassUrl ? ` Pass: ${safePassUrl}` : '';

  const compose = (clubLabel, passPart = passSegment) => (
    safeMode === 'invite'
      ? `${clubLabel}: Finish Your Smarter.Poker Account & Profile Photo: ${targetUrl}${passPart} ${suffix}`
      : `${clubLabel} Added To Your Smarter.Poker Account. View Club & Photo: ${targetUrl}${passPart} ${suffix}`
  );

  let body = compose(cleanClub.slice(0, 64));
  if (body.length <= maxLen) return body;

  const overhead = compose('').length;
  const maxClubLen = Math.max(6, maxLen - overhead);
  body = compose(cleanClub.slice(0, maxClubLen).trim() || 'Club');
  if (body.length <= maxLen) return body;

  if (safePassUrl) {
    // Still over 480 chars with both URLs: try concise template preserving both URLs and STOP footer.
    const compact = `${cleanClub.slice(0, 24).trim() || 'Club'}: ${targetUrl} Pass: ${safePassUrl} ${suffix}`;
    if (compact.length <= maxLen) return compact;
    // Drop pass link only if combined URLs physically exceed 480 chars.
    const withoutPass = compose(cleanClub.slice(0, 48).trim() || 'Club', '');
    if (withoutPass.length <= maxLen) return withoutPass;
  }

  const maxUrlLen = Math.max(0, maxLen - suffix.length - 1);
  const safeUrl = targetUrl.length <= maxUrlLen ? targetUrl : targetUrl.slice(0, maxUrlLen);
  return safeUrl ? `${safeUrl} ${suffix}` : suffix;
}

/**
 * Send a Smarter.Poker onboarding or club-connected SMS link with full safety,
 * suppression, TCPA opt-out, and durable rate-limit enforcement. Never throws.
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
  digitalPassUrl = '',
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const safeMode = mode === 'connected' ? 'connected' : 'invite';
  return deliverGuardedMemberSms({
    supabase,
    venueId,
    phone,
    userId,
    mode: safeMode,
    buildBody: () => buildMemberInviteSmsBody({ venueName, mode: safeMode, inviteUrl, clubUrl, digitalPassUrl }),
    limits: { venue: VENUE_LIMIT, phone: PHONE_LIMIT, keyPrefix: 'member-invite-sms' },
    env,
    fetchImpl,
  });
}

/**
 * Member texts from scheduled room messages (2026-12-14, Phase 5): almost
 * next tier, tier up, membership expiring. The same opt-out, suppression,
 * venue kill switch, destination and per-venue/per-phone limits as the
 * invite path. They do NOT draw on the platform OTP/MFA ceiling, so a busy
 * reminder run can never starve a verification code: they count against
 * their own platform-wide ceiling instead (MEMBER_MESSAGE_GLOBAL_LIMITS).
 * Never throws.
 */
export const MEMBER_MESSAGE_GLOBAL_LIMITS = Object.freeze([
  { key: 'member-message-sms:global:hour', limit: 200, windowSeconds: 3600 },
]);
const MESSAGE_PHONE_LIMIT = { endpoint: 'commander/member-message-sms:phone', identifierType: 'phone', max: 3, windowMinutes: 60 * 24, lockoutMinutes: 60 };
const MESSAGE_VENUE_LIMIT = { endpoint: 'commander/member-message-sms:venue', identifierType: 'venue', max: 60, windowMinutes: 60, lockoutMinutes: 30 };

export async function sendMemberMessageSms({
  supabase, venueId, phone, userId = null, body, env = process.env, fetchImpl = fetch,
} = {}) {
  const clean = String(body || '').replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 320) return { sent: false, reason: 'invalid_body' };
  return deliverGuardedMemberSms({
    supabase,
    venueId,
    phone,
    userId,
    mode: 'member_message',
    buildBody: () => clean,
    limits: { venue: MESSAGE_VENUE_LIMIT, phone: MESSAGE_PHONE_LIMIT, keyPrefix: 'member-message-sms' },
    globalCeiling: async (client) => {
      for (const { key, limit, windowSeconds } of MEMBER_MESSAGE_GLOBAL_LIMITS) {
        try {
          const { data, error } = await client.rpc('check_rate_limit_strict', { p_key: key, p_limit: limit, p_window_seconds: windowSeconds });
          if (error) return 'unavailable';
          if (data !== true) return 'limited';
        } catch {
          return 'unavailable';
        }
      }
      return 'ok';
    },
    env,
    fetchImpl,
  });
}

async function deliverGuardedMemberSms({
  supabase,
  venueId,
  phone,
  userId = null,
  mode,
  buildBody,
  limits,
  globalCeiling = globalSendAllowed,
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
  if (dest.type === 'FIXED_LINE' || dest.lineType === 'FIXED_LINE') {
    return { sent: false, reason: 'invalid_phone' };
  }

  if (!supabase || typeof supabase.rpc !== 'function') {
    return { sent: false, reason: 'suppression_check_failed' };
  }

  // Strict fail-closed carrier suppression check (requires boolean true/false)
  try {
    const { data, error } = await supabase.rpc('fn_sms_number_is_suppressed', { p_phone: e164 });
    if (error || typeof data !== 'boolean') {
      return { sent: false, reason: 'suppression_check_failed' };
    }
    if (data === true) {
      return { sent: false, suppressed: true, reason: 'sms_suppressed' };
    }
  } catch {
    return { sent: false, reason: 'suppression_check_failed' };
  }

  if (typeof supabase.from !== 'function') {
    return { sent: false, reason: 'preferences_check_failed' };
  }

  const venueNum = Number(venueId);
  const hasValidVenue = Number.isInteger(venueNum) && venueNum > 0;

  // P1-9: Venue-wide SMS kill switch (`commander_venue_settings.sms_notifications_enabled === false`)
  if (hasValidVenue) {
    try {
      const { data: venueSettingsRows, error: venueSettingsErr } = await supabase
        .from('commander_venue_settings')
        .select('sms_notifications_enabled')
        .eq('venue_id', venueNum)
        .limit(1);
      if (venueSettingsErr) {
        return { sent: false, reason: 'preferences_check_failed' };
      }
      if (Array.isArray(venueSettingsRows) && venueSettingsRows[0]?.sms_notifications_enabled === false) {
        return { sent: false, reason: 'venue_sms_disabled' };
      }
    } catch {
      return { sent: false, reason: 'preferences_check_failed' };
    }
  }

  // P0-1: Inbound carrier STOP opt-out check (`newsletter_subscribers` email='sms:<e164>', is_active=false)
  try {
    const { data: stopRows, error: stopErr } = await supabase
      .from('newsletter_subscribers')
      .select('id')
      .eq('email', `sms:${e164}`)
      .eq('is_active', false)
      .limit(1);
    if (stopErr) {
      return { sent: false, reason: 'preferences_check_failed' };
    }
    if (Array.isArray(stopRows) && stopRows.length > 0) {
      return { sent: false, optedOut: true, reason: 'sms_opted_out' };
    }
  } catch {
    return { sent: false, reason: 'preferences_check_failed' };
  }

  // P0-1: Linked user's venue + global Commander preferences AND World Hub notification_preferences
  if (userId) {
    try {
      let ppQuery = supabase
        .from('commander_player_preferences')
        .select('notification_preferences')
        .eq('player_id', userId);
      ppQuery = hasValidVenue
        ? ppQuery.or(`venue_id.eq.${venueNum},venue_id.is.null`)
        : ppQuery.is('venue_id', null);
      const { data: prefsRows, error: prefsErr } = await ppQuery.limit(10);

      if (prefsErr) {
        return { sent: false, reason: 'preferences_check_failed' };
      }

      for (const row of Array.isArray(prefsRows) ? prefsRows : []) {
        const np = row?.notification_preferences && typeof row.notification_preferences === 'object'
          ? row.notification_preferences
          : null;
        const optedOut = Boolean(
          np?.sms === false ||
          np?.sms_enabled === false ||
          np?.mute_all === true ||
          row?.sms === false ||
          row?.sms_enabled === false ||
          row?.mute_all === true
        );
        if (optedOut) {
          return { sent: false, optedOut: true, reason: 'sms_opted_out' };
        }
      }
    } catch {
      return { sent: false, reason: 'preferences_check_failed' };
    }

    try {
      const { data: hubPrefsRows, error: hubPrefsErr } = await supabase
        .from('notification_preferences')
        .select('sms_enabled, mute_all')
        .eq('user_id', userId)
        .limit(5);
      if (hubPrefsErr) {
        return { sent: false, reason: 'preferences_check_failed' };
      }
      if (
        Array.isArray(hubPrefsRows) &&
        hubPrefsRows.some((row) => row?.sms_enabled === false || row?.mute_all === true)
      ) {
        return { sent: false, optedOut: true, reason: 'sms_opted_out' };
      }
    } catch {
      return { sent: false, reason: 'preferences_check_failed' };
    }
  }

  // P0-2: Check transport configuration BEFORE burning ANY rate-limit counter!
  const transport = smsInviteTransport(env);
  if (!transport) {
    return { sent: false, reason: 'sms_unconfigured' };
  }

  // P0-2: Enforce per-venue (30/hr) -> per-phone (5/hr) FIRST, and ONLY consume
  // the shared platform OTP/MFA global ceiling after both pass.
  const phoneHash = crypto.createHash('sha256').update(e164).digest('hex');
  const venueKey = hasValidVenue ? String(venueNum) : String(venueId ?? 'unknown').trim();
  const limitChecks = [
    [`${limits.keyPrefix}:venue:${venueKey}`, limits.venue],
    [`${limits.keyPrefix}|${phoneHash}`, limits.phone],
  ];

  for (const [identifier, rule] of limitChecks) {
    try {
      const { data, error } = await supabase.rpc('fn_rate_limit_hit', {
        p_identifier: identifier,
        p_identifier_type: rule.identifierType,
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

  const globalStatus = await globalCeiling(supabase);
  if (globalStatus === 'limited') {
    return { sent: false, reason: 'sms_rate_limited' };
  }
  if (globalStatus !== 'ok') {
    return { sent: false, reason: 'rate_limit_unavailable' };
  }

  const safeMode = mode;
  const body = buildBody();

  try {
    if (transport === 'direct') {
      const sid = trimEnv(env?.TWILIO_ACCOUNT_SID);
      const token = trimEnv(env?.TWILIO_AUTH_TOKEN);
      const messagingServiceSid = trimEnv(env?.TWILIO_MESSAGING_SERVICE_SID);
      const fromPhone = trimEnv(env?.TWILIO_PHONE_NUMBER);
      const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`;
      const auth = Buffer.from(`${sid}:${token}`).toString('base64');

      const params = new URLSearchParams({
        To: e164,
        Body: body,
        StatusCallback: smsStatusCallbackUrl(env),
      });
      if (messagingServiceSid) {
        params.set('MessagingServiceSid', messagingServiceSid);
      } else {
        params.set('From', fromPhone);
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

    const explicitCallback = resolveExplicitRelayStatusCallback(env);
    const payload = JSON.stringify({
      to: e164,
      body,
      ...(explicitCallback ? { statusCallback: explicitCallback } : {}),
      venueId: hasValidVenue ? venueNum : null,
      mode: safeMode,
    });
    const relayUrl = resolveSmsRelayUrl(env);
    const relaySecret = trimEnv(env?.SUPABASE_JWT_SECRET);
    const res = await fetchImpl(relayUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-relay-ticket': mintRelayTicket(relaySecret, RELAY_PURPOSE_SMS, payload),
      },
      body: JSON.stringify({ payload }),
      signal: AbortSignal.timeout(30000),
    });
    const resBody = await res.json().catch(() => ({}));
    if (res.status === 422 && (resBody?.reason === 'sms_opted_out' || resBody?.optedOut === true)) {
      return { sent: false, optedOut: true, reason: 'sms_opted_out', transport: 'relay' };
    }
    if (res.status === 422 && resBody?.suppressed === true) {
      return { sent: false, suppressed: true, reason: 'sms_suppressed', transport: 'relay' };
    }
    if (res.status === 503) {
      const reason = String(resBody?.reason || resBody?.error || '').trim();
      if (reason === 'suppression_check_unavailable') {
        return { sent: false, reason: 'suppression_check_failed', transport: 'relay' };
      }
      if (reason === 'opt_out_check_unavailable') {
        return { sent: false, reason: 'preferences_check_failed', transport: 'relay' };
      }
      if (reason === 'twilio_unconfigured' || reason === 'twilio_account_unavailable') {
        return { sent: false, reason: 'sms_unconfigured', transport: 'relay' };
      }
    }
    if (res.ok && resBody?.ok) {
      return { sent: true, id: resBody.messageId || resBody.sid || resBody.id || null, transport: 'relay' };
    }
    console.warn('[memberInviteSms] relay delivery failed:', res.status, resBody?.reason || 'unknown');
    return { sent: false, reason: 'sms_send_failed', transport: 'relay' };
  } catch {
    console.warn('[memberInviteSms] delivery request failed');
    return { sent: false, reason: 'sms_network_error', transport };
  }
}
