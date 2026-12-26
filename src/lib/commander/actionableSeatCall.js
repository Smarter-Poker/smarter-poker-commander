/**
 * Actionable WebPush First + 45-Second Twilio SMS Failover Engine (#24)
 *
 * - Mints & verifies domain-separated HMAC seat-call action tokens:
 *     `SEATCALL1.<waitlistId>.<venueId>.<exp>.<hmac>`
 *   derived via `deriveSessionSubkey('seat-call-action')`.
 * - Builds rich WebPush payloads with native lock-screen buttons:
 *     `on_my_way` ("On My Way (10m)")
 *     `slide_back` ("Slide Back 2 Spots")
 *     `pass` ("Leave List")
 * - Evaluates active push subscriptions and `webpush_first_failover_seconds`
 *   (default 45s): when WebPush delivers, stamps `webpush_sent_at` and
 *   `sms_failover_due_at` WITHOUT burning an immediate paid Twilio SMS segment;
 *   when no push subscription exists (or `forceSms === true` or push fails),
 *   fires Twilio SMS immediately.
 */
import crypto from 'node:crypto';
import { deriveSessionSubkey } from './auth';
import { sendWebPushToPlayer } from './webPushSender';

function hasVapidEnvKeys(env = process.env) {
  const pub = String(env?.NEXT_PUBLIC_VAPID_PUBLIC_KEY || env?.VAPID_PUBLIC_KEY || '').trim();
  const priv = String(env?.VAPID_PRIVATE_KEY || '').trim();
  return Boolean(pub && priv);
}

export const SEAT_CALL_TOKEN_PREFIX = 'SEATCALL1';
export const SEAT_CALL_SUBKEY_LABEL = 'seat-call-action';
export const DEFAULT_FAILOVER_SECONDS = 45;
export const DEFAULT_SEAT_CALL_TOKEN_TTL_SECONDS = 1800; // 30 minutes

export const SEAT_CALL_PUSH_ACTIONS = Object.freeze([
  Object.freeze({ action: 'on_my_way', title: 'On My Way (10m)' }),
  Object.freeze({ action: 'slide_back', title: 'Slide Back 2 Spots' }),
  Object.freeze({ action: 'pass', title: 'Leave List' }),
]);

const SAFE_SEGMENT_RE = /^[A-Za-z0-9_-]{1,128}$/;
const B64URL_RE = /^[A-Za-z0-9_-]{16,128}$/;

function computeSeatCallHmac(subkey, waitlistId, venueId, expSeconds) {
  return crypto
    .createHmac('sha256', subkey)
    .update(`${SEAT_CALL_TOKEN_PREFIX}|${waitlistId}|${venueId}|${expSeconds}`, 'utf8')
    .digest('base64url');
}

export function resolveVenueFailoverSeconds(settingsRow) {
  const raw = Number(settingsRow?.webpush_first_failover_seconds);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_FAILOVER_SECONDS;
  return Math.min(600, Math.max(10, Math.round(raw)));
}

/**
 * Mints `SEATCALL1.<waitlistId>.<venueId>.<exp>.<hmac>`.
 */
export function signSeatCallActionToken({
  waitlistId,
  venueId,
  ttlSeconds = DEFAULT_SEAT_CALL_TOKEN_TTL_SECONDS,
  nowMs = Date.now(),
} = {}) {
  const cleanWaitlistId = String(waitlistId ?? '').trim();
  const cleanVenueId = String(venueId ?? '').trim();
  if (!SAFE_SEGMENT_RE.test(cleanWaitlistId)) {
    throw new Error('Valid waitlistId Required For SEATCALL1 Token');
  }
  if (!SAFE_SEGMENT_RE.test(cleanVenueId)) {
    throw new Error('Valid venueId Required For SEATCALL1 Token');
  }
  const safeTtl = Math.min(86400, Math.max(60, Math.round(Number(ttlSeconds) || DEFAULT_SEAT_CALL_TOKEN_TTL_SECONDS)));
  const exp = Math.floor(nowMs / 1000) + safeTtl;
  const subkey = deriveSessionSubkey(SEAT_CALL_SUBKEY_LABEL);
  const hmac = computeSeatCallHmac(subkey, cleanWaitlistId, cleanVenueId, exp);
  return `${SEAT_CALL_TOKEN_PREFIX}.${cleanWaitlistId}.${cleanVenueId}.${exp}.${hmac}`;
}

/**
 * Verifies `SEATCALL1.<waitlistId>.<venueId>.<exp>.<hmac>` in constant time.
 */
export function verifySeatCallActionToken(rawToken, { nowMs = Date.now() } = {}) {
  if (typeof rawToken !== 'string') {
    return { valid: false, status: 400, code: 'INVALID_SEATCALL_TOKEN', message: 'Invalid Seat-Call Token Format' };
  }
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length > 512) {
    return { valid: false, status: 400, code: 'INVALID_SEATCALL_TOKEN', message: 'Invalid Seat-Call Token Format' };
  }
  const parts = trimmed.split('.');
  if (parts.length !== 5 || parts[0] !== SEAT_CALL_TOKEN_PREFIX) {
    return { valid: false, status: 400, code: 'INVALID_SEATCALL_TOKEN', message: 'Malformed SEATCALL1 Token' };
  }

  const [, waitlistId, venueId, rawExp, rawHmac] = parts;
  if (!SAFE_SEGMENT_RE.test(waitlistId) || !SAFE_SEGMENT_RE.test(venueId) || !/^\d{9,12}$/.test(rawExp) || !B64URL_RE.test(rawHmac)) {
    return { valid: false, status: 400, code: 'INVALID_SEATCALL_TOKEN', message: 'Malformed SEATCALL1 Token Segments' };
  }

  const exp = Number(rawExp);
  if (!Number.isSafeInteger(exp) || exp <= 0) {
    return { valid: false, status: 400, code: 'INVALID_SEATCALL_TOKEN', message: 'Invalid Token Expiration' };
  }

  let subkey;
  try {
    subkey = deriveSessionSubkey(SEAT_CALL_SUBKEY_LABEL);
  } catch {
    return {
      valid: false,
      status: 503,
      code: 'SIGNING_KEY_UNAVAILABLE',
      message: 'Seat-Call Verification Unavailable',
    };
  }

  const expectedHmac = computeSeatCallHmac(subkey, waitlistId, venueId, exp);
  const a = Buffer.from(rawHmac, 'utf8');
  const b = Buffer.from(expectedHmac, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return {
      valid: false,
      status: 403,
      code: 'INVALID_SEATCALL_SIGNATURE',
      message: 'Seat-Call Action Token Signature Is Invalid Or Tampered',
    };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec > exp) {
    return {
      valid: false,
      status: 403,
      code: 'SEATCALL_TOKEN_EXPIRED',
      message: 'Seat-Call Action Token Has Expired',
    };
  }

  return {
    valid: true,
    waitlistId,
    venueId,
    exp,
  };
}

/**
 * Builds rich WebPush payload with native lock-screen actions.
 */
export function buildActionableSeatCallPushPayload({
  entry,
  venueName = 'Your Poker Room',
  gameLabel = 'Cash Game',
  tableNumber = null,
  timeoutMinutes = 5,
  isRecall = false,
  statusUrl = '',
  actionToken = '',
} = {}) {
  const tableInfo = tableNumber ? ` at Table ${tableNumber}` : '';
  return {
    title: isRecall ? 'Seat Reminder — Report Now' : 'Your Seat Is Ready!',
    body: `${venueName}: ${gameLabel}${tableInfo} — Check In Within ${timeoutMinutes} Min.`,
    tag: `waitlist-call-${entry?.id || 'seat'}`,
    requireInteraction: true,
    actions: SEAT_CALL_PUSH_ACTIONS.map((a) => ({ action: a.action, title: a.title })),
    data: {
      url: statusUrl || `/commander/waitlist/status/${entry?.id || ''}`,
      action_endpoint: '/api/commander/waitlist/call-action',
      ...(actionToken ? { action_token: actionToken } : {}),
      type: 'seat_ready',
      waitlist_id: entry?.id || null,
      venue_id: entry?.venue_id ?? null,
      table_number: tableNumber || null,
      actions: SEAT_CALL_PUSH_ACTIONS.map((a) => ({ action: a.action, title: a.title })),
    },
  };
}

/**
 * Checks whether the waitlist entry or linked player currently has at least one
 * active WebPush subscription on file.
 */
export async function hasActiveSeatCallPushSubscription(
  supabase,
  { venueId, playerId = null, waitlistEntryId = null, settingsRow = null } = {}
) {
  if (!supabase || (!playerId && !waitlistEntryId)) return false;

  try {
    let resolvedSettings = settingsRow;
    if (!resolvedSettings && venueId && waitlistEntryId) {
      const { data, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select('venue_id, desk_customization, webpush_first_failover_seconds')
        .eq('venue_id', venueId)
        .maybeSingle();
      if (settingsErr) console.warn('[actionableSeatCall] venue settings warning:', settingsErr.message);
      resolvedSettings = data || null;
    }

    const settingsSubs = resolvedSettings?.desk_customization?.tc_config?.push_subscriptions;
    if (waitlistEntryId && Array.isArray(settingsSubs)) {
      const hasEntrySub = settingsSubs.some(
        (s) => s?.endpoint && String(s.waitlist_entry_id || '') === String(waitlistEntryId)
      );
      if (hasEntrySub) return true;
    }

    if (playerId) {
      const { data: tableSubs, error } = await supabase
        .from('commander_push_subscriptions')
        .select('id, endpoint')
        .eq('user_id', playerId)
        .eq('is_active', true)
        .limit(1);
      if (!error && Array.isArray(tableSubs) && tableSubs.length > 0 && tableSubs[0]?.endpoint) {
        return true;
      }
    }
  } catch (err) {
    console.warn('[actionableSeatCall] subscription check warning:', err?.message || err);
  }

  return false;
}

/**
 * Orchestrates WebPush-First seat-call delivery with automatic 45-second SMS failover.
 *
 * - If active WebPush subscription exists, `forceSms !== true`, and WebPush delivers >= 1 message:
 *   stamps `webpush_sent_at` and `sms_failover_due_at` on `commander_waitlist` WITHOUT
 *   immediately burning a paid Twilio SMS segment.
 * - Otherwise (no push subscription, `forceSms === true`, VAPID unconfigured, or push send count === 0):
 *   immediately executes `sendSmsFn` so players without push receive instant Twilio SMS.
 */
export async function deliverSeatCallWebPushFirst(
  supabase,
  {
    entry,
    updatedEntry = null,
    venueName = 'Your Poker Room',
    gameLabel = 'Cash Game',
    tableNumber = null,
    timeoutMinutes = 5,
    isRecall = false,
    statusUrl = '',
    smsMessage = '',
    smsEnabled = false,
    pushEnabled = true,
    forceSms = false,
    settingsRow = null,
    failoverSeconds = null,
    nowMs = Date.now(),
    sendWebPushFn = sendWebPushToPlayer,
    sendSmsFn = null,
    webPushOptions = undefined,
  } = {}
) {
  const effectivePushFn = typeof sendWebPushFn === 'function' ? sendWebPushFn : sendWebPushToPlayer;
  const targetRow = updatedEntry || entry;
  const resolvedFailoverSeconds = Number.isFinite(Number(failoverSeconds)) && Number(failoverSeconds) > 0
    ? Math.min(600, Math.max(10, Math.round(Number(failoverSeconds))))
    : resolveVenueFailoverSeconds(settingsRow);

  let actionToken = '';
  try {
    if (entry?.id && entry?.venue_id !== undefined && entry?.venue_id !== null) {
      actionToken = signSeatCallActionToken({
        waitlistId: entry.id,
        venueId: entry.venue_id,
        ttlSeconds: Math.max(900, (Number(timeoutMinutes) || 15) * 120),
        nowMs,
      });
    }
  } catch {
    // Non-fatal if test harness mocks auth without signing secret
    actionToken = '';
  }

  const pushPayload = buildActionableSeatCallPushPayload({
    entry,
    venueName,
    gameLabel,
    tableNumber,
    timeoutMinutes,
    isRecall,
    statusUrl,
    actionToken,
  });

  let webPushResult = null;
  let hasSub = false;

  if (pushEnabled && typeof effectivePushFn === 'function') {
    const isCustomPushFn = Boolean(sendWebPushFn && sendWebPushFn !== sendWebPushToPlayer);
    const canSendPush = hasVapidEnvKeys(webPushOptions?.env || process.env)
      || Boolean(webPushOptions?.publicKey && webPushOptions?.privateKey)
      || isCustomPushFn;

    if (canSendPush) {
      hasSub = await hasActiveSeatCallPushSubscription(supabase, {
        venueId: entry?.venue_id,
        playerId: entry?.player_id || null,
        waitlistEntryId: entry?.id || null,
        settingsRow,
      });
    }

    if (hasSub || isCustomPushFn) {
      try {
        webPushResult = await effectivePushFn(supabase, {
          venueId: entry?.venue_id,
          playerId: entry?.player_id || null,
          waitlistEntryId: entry?.id || null,
          payload: pushPayload,
          ...(webPushOptions ? { options: webPushOptions } : {}),
        });
      } catch (wpErr) {
        console.warn('[actionableSeatCall] WebPush delivery warning:', wpErr?.message || wpErr);
      }
    }
  }

  const pushDeliveredCount = Number(webPushResult?.sent) || 0;

  if (!forceSms && pushEnabled && pushDeliveredCount > 0) {
    const webPushSentAt = new Date(nowMs).toISOString();
    const smsFailoverDueAt = smsEnabled && Boolean(entry?.player_phone)
      ? new Date(nowMs + resolvedFailoverSeconds * 1000).toISOString()
      : null;

    try {
      const { error: stampUpdErr } = await supabase
        .from('commander_waitlist')
        .update({
          webpush_sent_at: webPushSentAt,
          webpush_ack_at: null,
          webpush_action: null,
          sms_failover_due_at: smsFailoverDueAt,
          sms_failover_sent_at: null,
        })
        .eq('id', entry.id)
        .eq('venue_id', entry.venue_id);
      if (stampUpdErr) console.warn('[actionableSeatCall] failover stamp warning:', stampUpdErr.message);
    } catch (stampErr) {
      console.warn('[actionableSeatCall] failover stamp warning:', stampErr?.message || stampErr);
    }

    return {
      mode: 'webpush_first',
      actionToken,
      pushPayload,
      webPushResult,
      webPushSentAt,
      smsFailoverDueAt,
      failoverSeconds: resolvedFailoverSeconds,
      smsStatus: smsFailoverDueAt
        ? 'deferred_failover'
        : (entry?.player_phone ? 'not_sent' : 'no_phone'),
    };
  }

  const smsStatus = typeof sendSmsFn === 'function'
    ? await sendSmsFn(supabase, targetRow, { message: smsMessage, enabled: smsEnabled })
    : (entry?.player_phone ? 'not_sent' : 'no_phone');

  return {
    mode: 'immediate_sms',
    actionToken,
    pushPayload,
    webPushResult,
    webPushSentAt: null,
    smsFailoverDueAt: null,
    failoverSeconds: resolvedFailoverSeconds,
    smsStatus,
  };
}
