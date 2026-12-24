/**
 * Server-Only Multi-Channel Freeroll Delivery & Signed Single-Use 1-Tap RSVP Helper
 *
 * - Generates & verifies HMAC-SHA256 signed 1-tap RSVP tokens (`rsvp_token`) with
 *   unique `jti` replay-protection nonces and scheduled-start expiration caps.
 * - Generates distinct Confirm & Decline dual 1-tap RSVP links (`createDualSignedRsvpLinks`)
 *   and enforces single-use replay prevention via `commander_freeroll_rsvp_nonces`
 *   (`consumeSignedRsvpNonce`).
 * - Dispatches in-app `commander_notifications` + optional RFC 8292 Web Push
 *   (`sendWebPushToPlayer`) + optional TCPA-guarded Twilio SMS (`smsSendGuard` / `smsSafety`)
 *   + optional Email (`emailSender`), never throwing when external channels are unconfigured.
 */
import crypto from 'crypto';
import { sendWebPushToPlayer, isWebPushConfigured } from './webPushSender';
import { checkSmsDestination, globalSendAllowed } from './smsSendGuard';
import { isSmsNumberSuppressed, smsStatusCallbackUrl } from './smsSafety';
import { emailConfigured, sendCommanderEmail } from './emailSender';
import { isTwilioConfigured as isSharedTwilioConfigured, sendSMS, smsTransport } from './twilio';

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DEFAULT_PUBLIC_BASE_URL = 'https://smarter.poker';
const DEFAULT_TIMEZONE = 'America/Chicago';
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]+/g;

function trimStr(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getRsvpSigningKey() {
  const secret =
    process.env.FREEROLL_RSVP_SIGNING_SECRET ||
    process.env.CRON_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    '';
  if (!secret) return null;
  return crypto.createHash('sha256').update(`commander-freeroll-rsvp-v1:${secret}`).digest();
}

export function createSignedRsvpToken({
  freerollId,
  qualificationId,
  playerId,
  venueId,
  status = 'confirmed',
  expiresAtMs = null,
  jti = null,
} = {}) {
  const key = getRsvpSigningKey();
  if (!key || !freerollId || !qualificationId || !playerId) return null;

  const defaultExp = Date.now() + TOKEN_TTL_MS;
  const resolvedExp =
    expiresAtMs !== null && expiresAtMs !== undefined && Number.isFinite(Number(expiresAtMs))
      ? Math.min(defaultExp, Math.trunc(Number(expiresAtMs)))
      : defaultExp;
  const resolvedJti =
    jti !== null && jti !== undefined && String(jti).trim()
      ? String(jti).trim()
      : crypto.randomBytes(12).toString('base64url');

  const payloadObj = {
    f: String(freerollId),
    q: String(qualificationId),
    p: String(playerId),
    v: Number(venueId) || 0,
    s: status === 'declined' ? 'declined' : 'confirmed',
    j: resolvedJti,
    exp: resolvedExp,
  };
  const body = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySignedRsvpToken(token) {
  const key = getRsvpSigningKey();
  if (!key || !token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', key).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!parsed || !parsed.f || !parsed.q || !parsed.p) return null;
    const expNum = Number(parsed.exp);
    if (!Number.isFinite(expNum) || Date.now() > expNum) return null;
    return {
      freerollId: String(parsed.f),
      qualificationId: String(parsed.q),
      playerId: String(parsed.p),
      venueId: Number(parsed.v) || 0,
      status: parsed.s === 'declined' ? 'declined' : 'confirmed',
      jti: parsed.j ? String(parsed.j) : null,
      exp: expNum,
    };
  } catch {
    return null;
  }
}

export function buildRsvpDeepLink(token) {
  if (!token) return '/commander/my-promos';
  return `/commander/my-promos?rsvp_token=${encodeURIComponent(token)}`;
}

/**
 * Generates dual single-use Confirm and Decline 1-tap signed RSVP links,
 * capping token expiration at scheduledDate when scheduledDate is in the future.
 */
export function createDualSignedRsvpLinks({
  freerollId,
  qualificationId,
  playerId,
  venueId,
  scheduledDate = null,
} = {}) {
  const nowMs = Date.now();
  const defaultExpMs = nowMs + TOKEN_TTL_MS;
  let expiresAtMs = defaultExpMs;
  if (scheduledDate) {
    const startMs = new Date(scheduledDate).getTime();
    if (Number.isFinite(startMs) && startMs > nowMs) {
      expiresAtMs = Math.min(defaultExpMs, startMs);
    }
  }

  const confirmToken = createSignedRsvpToken({
    freerollId,
    qualificationId,
    playerId,
    venueId,
    status: 'confirmed',
    expiresAtMs,
  });
  const declineToken = createSignedRsvpToken({
    freerollId,
    qualificationId,
    playerId,
    venueId,
    status: 'declined',
    expiresAtMs,
  });

  return {
    confirmToken,
    declineToken,
    confirmUrl: buildRsvpDeepLink(confirmToken),
    declineUrl: buildRsvpDeepLink(declineToken),
    expiresAtMs,
  };
}

/**
 * Consumes a single-use RSVP token `jti` in `commander_freeroll_rsvp_nonces`.
 * Rejects duplicate replays with `{ ok: false, code: 'TOKEN_ALREADY_USED' }`.
 * Handles older Phase 3 tokens without `jti` and unmocked test clients gracefully.
 */
export async function consumeSignedRsvpNonce(supabase, verifiedToken) {
  if (!verifiedToken || typeof verifiedToken !== 'object') {
    return {
      ok: false,
      code: 'INVALID_TOKEN',
      message: 'Invalid Or Expired RSVP Token',
    };
  }

  const jti = verifiedToken.jti ? String(verifiedToken.jti).trim() : '';
  if (!jti) {
    return { ok: true, legacy: true, jti: null };
  }

  if (!supabase || typeof supabase.from !== 'function') {
    return { ok: true, skipped: true, jti };
  }

  const isDuplicateError = (err) => {
    if (!err) return false;
    const code = String(err.code || '');
    const msg = String(err.message || '');
    return code === '23505' || /duplicate key|unique constraint|already exists|already_used/i.test(msg);
  };

  const isMissingTableError = (err) => {
    if (!err) return false;
    const code = String(err.code || '').toUpperCase();
    const msg = String(err.message || '');
    return (
      code === '42P01' ||
      /relation .* does not exist/i.test(msg)
    );
  };

  try {
    const tableRef = supabase.from('commander_freeroll_rsvp_nonces');
    if (!tableRef) {
      return { ok: true, skipped: true, jti };
    }

    if (typeof tableRef.select === 'function') {
      const selChain = tableRef.select('jti');
      if (selChain && typeof selChain.eq === 'function') {
        const eqChain = selChain.eq('jti', jti);
        if (eqChain && typeof eqChain.maybeSingle === 'function') {
          const { data: existing, error: selErr } = await eqChain.maybeSingle();
          if (selErr) {
            if (isMissingTableError(selErr)) {
              return { ok: true, skipped: true, jti };
            }
            return {
              ok: false,
              code: 'NONCE_CHECK_UNAVAILABLE',
              message: 'RSVP Token Verification Temporarily Unavailable',
              error: selErr,
            };
          }
          if (existing && existing.jti === jti) {
            return {
              ok: false,
              code: 'TOKEN_ALREADY_USED',
              message: 'This One-Tap RSVP Link Was Already Used',
            };
          }
        }
      }
    }

    const insertRef = supabase.from('commander_freeroll_rsvp_nonces');
    if (!insertRef || typeof insertRef.insert !== 'function') {
      return { ok: true, skipped: true, jti };
    }

    const expMs = Number.isFinite(Number(verifiedToken.exp))
      ? Number(verifiedToken.exp)
      : Date.now() + TOKEN_TTL_MS;

    const { error: insErr } = await insertRef.insert({
      jti,
      freeroll_id: String(verifiedToken.freerollId),
      venue_id: Number(verifiedToken.venueId) || 0,
      player_id: String(verifiedToken.playerId),
      action_status: verifiedToken.status === 'declined' ? 'declined' : 'confirmed',
      expires_at: new Date(expMs).toISOString(),
    });

    if (insErr) {
      if (isDuplicateError(insErr)) {
        return {
          ok: false,
          code: 'TOKEN_ALREADY_USED',
          message: 'This One-Tap RSVP Link Was Already Used',
        };
      }
      if (isMissingTableError(insErr)) {
        return { ok: true, skipped: true, jti };
      }
      return {
        ok: false,
        code: 'NONCE_CHECK_UNAVAILABLE',
        message: 'RSVP Token Verification Temporarily Unavailable',
        error: insErr,
      };
    }

    return { ok: true, jti };
  } catch (err) {
    if (isDuplicateError(err)) {
      return {
        ok: false,
        code: 'TOKEN_ALREADY_USED',
        message: 'This One-Tap RSVP Link Was Already Used',
      };
    }
    if (isMissingTableError(err)) {
      return { ok: true, skipped: true, jti };
    }
    return {
      ok: false,
      code: 'NONCE_CHECK_UNAVAILABLE',
      message: 'RSVP Token Verification Temporarily Unavailable',
      error: err,
    };
  }
}

export function formatSmsPhoneE164(rawPhone) {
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

function parseHhMm(value, fallbackMinutes) {
  if (typeof value !== 'string') return fallbackMinutes;
  const m = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMinutes;
  const h = parseInt(m[1], 10);
  const mins = parseInt(m[2], 10);
  if (h < 0 || h > 23 || mins < 0 || mins > 59) return fallbackMinutes;
  return h * 60 + mins;
}

function localMinutesOfDay(dateInput, timeZone = DEFAULT_TIMEZONE) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return 12 * 60;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || DEFAULT_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d);
    const hourPart = parts.find((p) => p.type === 'hour');
    const minPart = parts.find((p) => p.type === 'minute');
    const h = parseInt(hourPart?.value ?? '', 10);
    const m = parseInt(minPart?.value ?? '', 10);
    if (Number.isFinite(h) && Number.isFinite(m)) {
      return (h % 24) * 60 + m;
    }
  } catch {
    // Fallback to UTC clock if invalid timezone identifier supplied
  }
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/**
 * Checks TCPA & player SMS quiet hours (default 21:00 to 09:00 local venue time).
 */
export function isWithinSmsQuietHours(
  dateInput = new Date(),
  timeZone = DEFAULT_TIMEZONE,
  quietRule = null
) {
  if (quietRule && quietRule.enabled === false) return false;
  const startMin = quietRule?.start ? parseHhMm(quietRule.start, 21 * 60) : 21 * 60;
  const endMin = quietRule?.end ? parseHhMm(quietRule.end, 9 * 60) : 9 * 60;
  if (startMin === endMin) return false;

  const currentMin = localMinutesOfDay(dateInput, timeZone);
  if (startMin > endMin) {
    return currentMin >= startMin || currentMin < endMin;
  }
  return currentMin >= startMin && currentMin < endMin;
}

function isTwilioConfigured(env = process.env) {
  return isSharedTwilioConfigured(env);
}

function toAbsoluteUrl(urlOrPath, env = process.env) {
  const clean = String(urlOrPath || '').replace(CONTROL_CHAR_RE, '').trim();
  if (!clean) return `${DEFAULT_PUBLIC_BASE_URL}/commander/my-promos`;
  if (/^https?:\/\//i.test(clean)) return clean;
  const base = (
    trimStr(env?.NEXT_PUBLIC_SITE_URL) ||
    trimStr(env?.NEXT_PUBLIC_HUB_URL) ||
    DEFAULT_PUBLIC_BASE_URL
  ).replace(/\/+$/, '');
  return `${base}${clean.startsWith('/') ? '' : '/'}${clean}`;
}

function buildFreerollSmsBody(notification, env = process.env) {
  const title = String(notification?.title || 'Club Commander Free Roll')
    .replace(CONTROL_CHAR_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const freerollName = String(notification?.metadata?.freeroll_name || title)
    .replace(CONTROL_CHAR_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const confirmUrl = notification?.metadata?.confirm_url
    ? toAbsoluteUrl(notification.metadata.confirm_url, env)
    : null;
  const declineUrl = notification?.metadata?.decline_url
    ? toAbsoluteUrl(notification.metadata.decline_url, env)
    : null;

  if (confirmUrl && declineUrl) {
    return `Club Commander: You Qualified For ${freerollName.slice(0, 80)}! Confirm: ${confirmUrl} Decline: ${declineUrl} Reply STOP To Opt Out.`;
  }

  const rawMsg = String(notification?.message || title)
    .replace(CONTROL_CHAR_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  const actionUrl = toAbsoluteUrl(notification?.metadata?.action_url || '/commander/my-promos', env);
  return `${rawMsg} ${actionUrl} Reply STOP To Opt Out.`;
}

function buildFreerollEmailContent(notification, env = process.env) {
  const subject = String(notification?.title || 'Club Commander Free Roll')
    .replace(CONTROL_CHAR_RE, ' ')
    .trim()
    .slice(0, 180);
  const message = String(notification?.message || '')
    .replace(CONTROL_CHAR_RE, ' ')
    .trim();

  const confirmUrl = notification?.metadata?.confirm_url
    ? toAbsoluteUrl(notification.metadata.confirm_url, env)
    : null;
  const declineUrl = notification?.metadata?.decline_url
    ? toAbsoluteUrl(notification.metadata.decline_url, env)
    : null;
  const actionUrl = toAbsoluteUrl(notification?.metadata?.action_url || '/commander/my-promos', env);

  const ctasHtml =
    confirmUrl && declineUrl
      ? `<p style="margin:20px 0;">
          <a href="${escapeHtml(confirmUrl)}" style="display:inline-block;padding:10px 18px;background:#1054AE;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;margin-right:10px;">Confirm My Seat</a>
          <a href="${escapeHtml(declineUrl)}" style="display:inline-block;padding:10px 18px;background:#475569;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Can&#39;t Make It</a>
        </p>`
      : `<p style="margin:20px 0;">
          <a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:10px 18px;background:#1054AE;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">View My Freeroll Status</a>
        </p>`;

  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#0f172a;">
    <h2 style="margin:0 0 12px;font-size:18px;">${escapeHtml(subject)}</h2>
    <p style="margin:0 0 16px;line-height:1.5;">${escapeHtml(message)}</p>
    ${ctasHtml}
  </div>`;

  const text =
    confirmUrl && declineUrl
      ? `${subject}\n\n${message}\n\nConfirm Seat: ${confirmUrl}\nCan't Make It: ${declineUrl}`
      : `${subject}\n\n${message}\n\n${actionUrl}`;

  return { subject, html, text };
}

async function loadRecipientDirectory(supabase, notifications) {
  const profileById = new Map();
  const memberByVenuePlayer = new Map();
  const prefsByPlayer = new Map();
  const venueSettingsById = new Map();
  const venueTimezoneById = new Map();

  if (!supabase || typeof supabase.from !== 'function') {
    return { profileById, memberByVenuePlayer, prefsByPlayer, venueSettingsById, venueTimezoneById };
  }

  const playerIds = Array.from(new Set(notifications.map((n) => n?.player_id).filter(Boolean)));
  const venueIds = Array.from(
    new Set(notifications.map((n) => Number(n?.venue_id)).filter((v) => Number.isInteger(v) && v > 0))
  );

  await Promise.all([
    (async () => {
      if (!playerIds.length) return;
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('id, phone, email, display_name')
          .in('id', playerIds);
        if (!error && Array.isArray(data)) {
          for (const row of data) {
            if (row?.id) profileById.set(String(row.id), row);
          }
        }
      } catch {
        // Optional lookup
      }
    })(),
    (async () => {
      if (!playerIds.length) return;
      try {
        const { data, error } = await supabase
          .from('commander_members')
          .select('user_id, venue_id, phone, email')
          .in('user_id', playerIds);
        if (!error && Array.isArray(data)) {
          for (const row of data) {
            if (!row?.user_id) continue;
            const key = `${Number(row.venue_id) || 0}:${String(row.user_id)}`;
            memberByVenuePlayer.set(key, row);
            const fallbackKey = `0:${String(row.user_id)}`;
            if (!memberByVenuePlayer.has(fallbackKey)) {
              memberByVenuePlayer.set(fallbackKey, row);
            }
          }
        }
      } catch {
        // Optional lookup
      }
    })(),
    (async () => {
      if (!playerIds.length) return;
      try {
        const { data, error } = await supabase
          .from('commander_player_preferences')
          .select('player_id, venue_id, notification_preferences')
          .in('player_id', playerIds);
        if (!error && Array.isArray(data)) {
          for (const row of data) {
            if (!row?.player_id) continue;
            const pid = String(row.player_id);
            const list = prefsByPlayer.get(pid) || [];
            list.push(row);
            prefsByPlayer.set(pid, list);
          }
        }
      } catch {
        // Optional lookup
      }
    })(),
    (async () => {
      if (!venueIds.length) return;
      try {
        const { data, error } = await supabase
          .from('commander_venue_settings')
          .select('venue_id, sms_notifications_enabled')
          .in('venue_id', venueIds);
        if (!error && Array.isArray(data)) {
          for (const row of data) {
            if (row?.venue_id) venueSettingsById.set(Number(row.venue_id), row);
          }
        }
      } catch {
        // Optional lookup
      }
    })(),
    (async () => {
      if (!venueIds.length) return;
      try {
        const { data, error } = await supabase
          .from('poker_venues')
          .select('id, timezone')
          .in('id', venueIds);
        if (!error && Array.isArray(data)) {
          for (const row of data) {
            if (row?.id && typeof row.timezone === 'string' && row.timezone.trim()) {
              venueTimezoneById.set(Number(row.id), row.timezone.trim());
            }
          }
        }
      } catch {
        // Optional lookup
      }
    })(),
  ]);

  return { profileById, memberByVenuePlayer, prefsByPlayer, venueSettingsById, venueTimezoneById };
}

function evaluatePlayerChannelPreferences(prefRows = [], venueId = 0) {
  let smsOptedOut = false;
  let emailOptedOut = false;
  let quietRule = null;
  const vNum = Number(venueId) || 0;

  for (const row of prefRows) {
    const rowVenue = row?.venue_id !== null && row?.venue_id !== undefined ? Number(row.venue_id) : null;
    if (rowVenue !== null && vNum > 0 && rowVenue !== vNum) continue;
    const np =
      row?.notification_preferences && typeof row.notification_preferences === 'object'
        ? row.notification_preferences
        : row;
    if (np?.mute_all === true || np?.sms === false || np?.sms_enabled === false) {
      smsOptedOut = true;
    }
    if (np?.mute_all === true || np?.email === false || np?.email_enabled === false) {
      emailOptedOut = true;
    }
    if (np?.quiet_hours && typeof np.quiet_hours === 'object') {
      quietRule = np.quiet_hours;
    }
  }

  return { smsOptedOut, emailOptedOut, quietRule };
}

async function isPhoneOptedOutViaStopTable(supabase, e164) {
  if (!supabase || typeof supabase.from !== 'function' || !e164) return false;
  try {
    const { data, error } = await supabase
      .from('newsletter_subscribers')
      .select('id, email, is_active')
      .eq('email', `sms:${e164}`)
      .eq('is_active', false)
      .limit(1);
    if (error || !Array.isArray(data) || data.length === 0) return false;
    const first = data[0];
    if (first?.email && first.email !== `sms:${e164}`) return false;
    return first?.is_active === false || !('is_active' in first);
  } catch {
    return false;
  }
}

async function sendSingleTwilioSms({ toE164, body, env = process.env, fetchImpl = fetch }) {
  const transport = smsTransport(env);
  if (!transport) return false;
  if (transport === 'relay') {
    const res = await sendSMS(toE164, body, { env, fetchImpl, isSuppressed: async () => false });
    return Boolean(res?.success && res?.messageId);
  }
  const sid = trimStr(env?.TWILIO_ACCOUNT_SID);
  const token = trimStr(env?.TWILIO_AUTH_TOKEN);
  const messagingServiceSid = trimStr(env?.TWILIO_MESSAGING_SERVICE_SID);
  const fromPhone = trimStr(env?.TWILIO_PHONE_NUMBER);
  if (!sid || !token || (!messagingServiceSid && !fromPhone)) return false;

  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`;
  const auth = Buffer.from(`${sid}:${token}`).toString('base64');
  const params = new URLSearchParams({
    To: toE164,
    Body: body,
    StatusCallback: smsStatusCallbackUrl(env),
  });
  if (messagingServiceSid) {
    params.set('MessagingServiceSid', messagingServiceSid);
  } else {
    params.set('From', fromPhone);
  }

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(12000),
    });
    const resBody = await res.json().catch(() => ({}));
    return Boolean(res.ok && resBody?.sid);
  } catch {
    return false;
  }
}

/**
 * Delivers freeroll notifications to in-app `commander_notifications` AND optionally fans out
 * Web Push, guarded Twilio SMS (`options.smsEnabled`), and Email (`options.emailEnabled`).
 * Never throws on Web Push, SMS, or Email channel failures or missing configuration.
 */
export async function deliverFreerollNotifications(
  supabase,
  notifications = [],
  {
    pushTag = 'freeroll',
    smsEnabled = false,
    emailEnabled = false,
    timeZone = null,
    nowDate = null,
    env = process.env,
    fetchImpl = fetch,
  } = {}
) {
  if (!Array.isArray(notifications) || notifications.length === 0) {
    return {
      inAppCount: 0,
      pushSentCount: 0,
      smsSentCount: 0,
      emailSentCount: 0,
    };
  }

  let inAppCount = 0;
  const chunkSize = 200;
  for (let i = 0; i < notifications.length; i += chunkSize) {
    const chunk = notifications.slice(i, i + chunkSize);
    const { error } = await supabase.from('commander_notifications').insert(chunk);
    if (error) throw error;
    inAppCount += chunk.length;
  }

  let pushSentCount = 0;
  if (isWebPushConfigured()) {
    const batchSize = 10;
    for (let i = 0; i < notifications.length; i += batchSize) {
      const slice = notifications.slice(i, i + batchSize);
      const results = await Promise.all(
        slice.map(async (n) => {
          if (!n.player_id) return 0;
          try {
            const r = await sendWebPushToPlayer(supabase, {
              venueId: n.venue_id,
              playerId: n.player_id,
              title: n.title || 'Club Commander Free Roll',
              body: n.message || '',
              url: n.metadata?.confirm_url || n.metadata?.action_url || '/commander/my-promos',
              tag: `${pushTag}-${n.metadata?.freeroll_id || 'event'}`,
            });
            return Number(r?.sent) || 0;
          } catch {
            return 0;
          }
        })
      );
      pushSentCount += results.reduce((sum, c) => sum + c, 0);
    }
  }

  const canSendSms = Boolean(smsEnabled && isTwilioConfigured(env));
  const canSendEmail = Boolean(emailEnabled && emailConfigured(env));

  let smsSentCount = 0;
  let emailSentCount = 0;

  if (canSendSms || canSendEmail) {
    const effectiveNow = nowDate instanceof Date ? nowDate : nowDate ? new Date(nowDate) : new Date();
    const directory = await loadRecipientDirectory(supabase, notifications);

    for (const n of notifications) {
      const pid = n?.player_id ? String(n.player_id) : '';
      const venueNum = Number(n?.venue_id) || 0;
      const profile = pid ? directory.profileById.get(pid) : null;
      const member =
        (pid && directory.memberByVenuePlayer.get(`${venueNum}:${pid}`)) ||
        (pid && directory.memberByVenuePlayer.get(`0:${pid}`)) ||
        null;
      const prefRows = pid ? directory.prefsByPlayer.get(pid) || [] : [];
      const prefs = evaluatePlayerChannelPreferences(prefRows, venueNum);
      const venueSettings = directory.venueSettingsById.get(venueNum) || null;

      if (canSendSms) {
        try {
          const venueSmsAllowed = venueSettings?.sms_notifications_enabled !== false;
          const memberOptedIn = member?.sms_opt_in !== false;
          const effectiveTz =
            timeZone ||
            directory.venueTimezoneById?.get(venueNum) ||
            venueSettings?.timezone ||
            DEFAULT_TIMEZONE;
          const inQuietHours = isWithinSmsQuietHours(effectiveNow, effectiveTz, prefs.quietRule);

          if (venueSmsAllowed && memberOptedIn && !prefs.smsOptedOut && !inQuietHours) {
            const rawPhone = n?.metadata?.player_phone || member?.phone || profile?.phone || '';
            const e164 = formatSmsPhoneE164(rawPhone);
            if (e164) {
              const dest = checkSmsDestination(e164);
              if (dest.ok && dest.type !== 'FIXED_LINE') {
                const [suppressed, stopOptOut] = await Promise.all([
                  isSmsNumberSuppressed(supabase, e164),
                  isPhoneOptedOutViaStopTable(supabase, e164),
                ]);

                if (!suppressed && !stopOptOut) {
                  let rateAllowed = true;
                  if (supabase && typeof supabase.rpc === 'function') {
                    const globalVerdict = await globalSendAllowed(supabase);
                    rateAllowed = globalVerdict === 'ok';
                  }
                  if (rateAllowed) {
                    const smsBody = buildFreerollSmsBody(n, env);
                    const ok = await sendSingleTwilioSms({
                      toE164: e164,
                      body: smsBody,
                      env,
                      fetchImpl,
                    });
                    if (ok) smsSentCount += 1;
                  }
                }
              }
            }
          }
        } catch {
          // Never throw on optional SMS channel failure
        }
      }

      if (canSendEmail) {
        try {
          if (!prefs.emailOptedOut) {
            const toEmail = trimStr(n?.metadata?.player_email || profile?.email || member?.email || '');
            if (toEmail) {
              const { subject, html, text } = buildFreerollEmailContent(n, env);
              const emailRes = await sendCommanderEmail(
                {
                  to: toEmail,
                  subject,
                  html,
                  text,
                  fromName: 'Club Commander',
                },
                { env, fetchImpl }
              );
              if (emailRes?.ok) emailSentCount += 1;
            }
          }
        } catch {
          // Never throw on optional Email channel failure
        }
      }
    }
  }

  return {
    inAppCount,
    pushSentCount,
    smsSentCount,
    emailSentCount,
  };
}
