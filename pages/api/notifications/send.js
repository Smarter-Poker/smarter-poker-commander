/**
 * Commander Send Notification API
 * GET  /api/commander/notifications/send?preview=1&target=all|waitlist|seated[&game_type=...] - Preview recipient count
 * POST /api/commander/notifications/send - Send direct notification, venue broadcast, or retry a failed notification
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { normalizePhoneNumber, isSmsConfigured } from '../../../src/lib/commander/notifications';
import { sendSMS as twilioSendSMS, isTwilioConfigured } from '../../../src/lib/commander/twilio';
import { isOneSignalConfigured } from '../../../src/lib/commander/pushNotifications';
import { isWebPushConfigured, sendWebPushToPlayer } from '../../../src/lib/commander/webPushSender';
import { guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { escapeHtml } from '../../../src/lib/commander/reportExport';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { sendCommanderEmail, emailConfigured } from '../../../src/lib/commander/emailSender';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyUnlessPermission } from '../../../src/lib/commander/roleGuard';
import { isSmsNumberSuppressed } from '../../../src/lib/commander/smsSafety';
import {
  evaluateMemberExclusionRecord,
  getExcludedPlayerIdsForVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import {
  loadEffectivePlayerNotificationPrefs,
  isChannelNotificationOptedOut,
} from '../../../src/lib/commander/playerNotificationPrefs';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('notifications/send');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_TYPES = ['seat_available', 'tournament_starting', 'called_for_seat', 'promotion', 'custom', 'announcement', 'alert'];

// commander_notifications_notification_type_check has no 'announcement' or
// 'alert'. Written as-is every row of an Announcements broadcast was refused
// (sent_count 0, failed_count = every recipient). Store them as 'custom' and
// keep the requested type in metadata.requested_type (QA 2026-12-07).
const STORED_TYPE = Object.freeze({ announcement: 'custom', alert: 'custom' });
export function storedNotificationType(type) {
  return STORED_TYPE[type] || type;
}
/**
 * Room-wide send or one recipient. A request that names a player or a phone
 * is never a broadcast, whatever its type. Pure.
 */
export function isBroadcastRequest({ type, target, player_id, phone } = {}) {
  if (player_id || phone) return false;
  return type === 'announcement' || Boolean(target);
}
const VALID_CHANNELS = ['sms', 'push', 'email', 'in_app'];
const VALID_TARGETS = ['all', 'waitlist', 'seated'];
const DISPATCH_CONCURRENCY = 8;

// 2026-12-10 route audit (CMD-I). Bounds on what a staff member may send.
export const MAX_NOTIFICATION_TITLE = 120;
export const MAX_NOTIFICATION_MESSAGE = 1600;
const MAX_METADATA_KEYS = 20;
const MAX_METADATA_TEXT = 200;
// The dispatchers read these metadata keys as delivery instructions (where
// to send, what happened). A caller's metadata never supplies them.
const RESERVED_METADATA_KEYS = new Set([
  'email', 'phone', 'error', 'message_sid', 'resend_id', 'onesignal_id',
  'recipients', 'web_push_sent', 'retried_at', 'email_pending',
]);
// 2026-12-10 route audit (CMD-J). A typed phone number is texted whatever
// the room writes, and the only limit was in memory (20 a minute per network
// address, reset by every new server instance). Texts to a typed number are
// now counted in Postgres (fn_rate_limit_hit, as staff PIN sign-in and the
// onboarding form count): per destination number across every room, 5 an
// hour, and per room, 60 an hour. One staff member sending come-back offers
// by hand stays far under both; a script walking numbers does not. When the
// limiter cannot answer, the text is refused (fail closed).
export const TYPED_PHONE_SMS_LIMITS = Object.freeze({
  number: { endpoint: 'notifications/send:sms:number', max: 5, windowMinutes: 60, lockoutMinutes: 60 },
  room: { endpoint: 'notifications/send:sms:room', max: 60, windowMinutes: 60, lockoutMinutes: 60 },
});

// M-26: Durable Postgres hourly venue SMS cap across ALL SMS sends (broadcasts,
// player_id-only direct sends, typed-phone direct sends, and SMS retries).
export const VENUE_HOURLY_SMS_CAP = Object.freeze({
  endpoint: 'notifications/send:sms:venue-hourly',
  max: 200,
  windowMinutes: 60,
  lockoutMinutes: 60,
});

async function checkVenueHourlySmsCap(venueId, count = 1) {
  const hits = Math.max(1, Math.floor(Number(count) || 1));
  if (hits > VENUE_HOURLY_SMS_CAP.max) {
    return { ok: false, retry: VENUE_HOURLY_SMS_CAP.lockoutMinutes * 60 };
  }
  try {
    for (let i = 0; i < hits; i += 1) {
      const { data, error } = await getSupabase().rpc('fn_rate_limit_hit', {
        p_identifier: `venue:${venueId}`,
        p_identifier_type: 'venue',
        p_endpoint: VENUE_HOURLY_SMS_CAP.endpoint,
        p_max_requests: VENUE_HOURLY_SMS_CAP.max,
        p_window_minutes: VENUE_HOURLY_SMS_CAP.windowMinutes,
        p_lockout_minutes: VENUE_HOURLY_SMS_CAP.lockoutMinutes,
      });
      if (error || !data || typeof data.allowed !== 'boolean') {
        console.error('[notifications/send] Venue hourly SMS cap unavailable:', error?.message || error || 'no answer');
        return { unavailable: true };
      }
      if (data.allowed === false) {
        return { ok: false, retry: Number(data.retry_after) || VENUE_HOURLY_SMS_CAP.lockoutMinutes * 60 };
      }
    }
    return { ok: true };
  } catch (e) {
    console.error('[notifications/send] Venue hourly SMS cap exception:', e?.message || e);
    return { unavailable: true };
  }
}

async function denyVenueHourlySms(res, venueId, count = 1) {
  const verdict = await checkVenueHourlySmsCap(venueId, count);
  if (verdict.ok) return false;
  if (verdict.unavailable) {
    res.status(503).json({
      success: false,
      error: { code: 'LIMIT_CHECK_UNAVAILABLE', message: 'Could Not Check The Venue Hourly Text Message Limit, Try Again' },
    });
    return true;
  }
  res.setHeader('Retry-After', String(verdict.retry));
  res.status(429).json({
    success: false,
    error: { code: 'SMS_RATE_LIMITED', message: 'Hourly Room Text Message Limit Reached. Try Again Later.' },
  });
  return true;
}

/** { ok: true } | { ok: false, retry } | { unavailable: true } */
async function typedPhoneSmsLimit(venueId, phone) {
  const normalized = normalizePhoneNumber(String(phone || '')) || String(phone || '').replace(/\D/g, '');
  const numberKey = crypto.createHash('sha256').update(`notif-sms|${normalized}`).digest('hex').slice(0, 32);
  try {
    let worst = 0;
    for (const [identifier, limit] of [
      [`number:${numberKey}`, TYPED_PHONE_SMS_LIMITS.number],
      [`room:${venueId}`, TYPED_PHONE_SMS_LIMITS.room],
    ]) {
      const { data, error } = await getSupabase().rpc('fn_rate_limit_hit', {
        p_identifier: identifier,
        p_endpoint: limit.endpoint,
        p_max_requests: limit.max,
        p_window_minutes: limit.windowMinutes,
        p_lockout_minutes: limit.lockoutMinutes,
      });
      if (error || !data || typeof data.allowed !== 'boolean') {
        console.error('[notifications/send] SMS limiter unavailable:', error?.message || error || 'no answer');
        return { unavailable: true };
      }
      if (data.allowed === false) worst = Math.max(worst, Number(data.retry_after) || limit.lockoutMinutes * 60);
    }
    return worst > 0 ? { ok: false, retry: worst } : { ok: true };
  } catch (e) {
    console.error('[notifications/send] SMS limiter unavailable:', e?.message || e);
    return { unavailable: true };
  }
}

/** Writes the refusal and returns true when the text must not go out. */
async function denyTypedPhoneSms(res, venueId, phone) {
  const verdict = await typedPhoneSmsLimit(venueId, phone);
  if (verdict.ok) return false;
  if (verdict.unavailable) {
    res.status(503).json({
      success: false,
      error: { code: 'LIMIT_CHECK_UNAVAILABLE', message: 'Could Not Check The Text Message Limit, Try Again' },
    });
    return true;
  }
  res.setHeader('Retry-After', String(verdict.retry));
  res.status(429).json({
    success: false,
    error: { code: 'SMS_RATE_LIMITED', message: 'Too Many Text Messages To This Number Or From This Room. Try Again Later.' },
  });
  return true;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Caller metadata reduced to plain labels: no delivery keys, bounded size. */
export function sanitizeNotificationMetadata(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  let kept = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (kept >= MAX_METADATA_KEYS) break;
    const k = String(key).slice(0, 40);
    if (RESERVED_METADATA_KEYS.has(k.toLowerCase())) continue;
    if (value === null || typeof value === 'boolean') { out[k] = value; kept += 1; continue; }
    if (typeof value === 'number') { if (Number.isFinite(value)) { out[k] = value; kept += 1; } continue; }
    if (typeof value === 'string') { out[k] = value.slice(0, MAX_METADATA_TEXT); kept += 1; continue; }
    if (Array.isArray(value)) {
      out[k] = value.filter((v) => typeof v === 'string').slice(0, 10).map((v) => v.slice(0, 40));
      kept += 1;
    }
  }
  return out;
}

const NO_LINKED_IN_APP_REASON = 'No Player Account Linked For In-App Notification';

function isChannelOptedOut(prefs, channel, notificationType) {
  return isChannelNotificationOptedOut(prefs, channel, notificationType);
}

function optOutReasonFor(prefs, channel, notificationType) {
  if (notificationType === 'promotion' && (prefs?.promotions === false || prefs?.promotional === false)) {
    return 'Player Opted Out Of Promotional Alerts';
  }
  const label = channel === 'sms' ? 'SMS' : channel === 'in_app' ? 'In-App' : channel.charAt(0).toUpperCase() + channel.slice(1);
  return `Player Opted Out Of ${label} Notifications`;
}

async function fetchPlayerNotificationPrefsMap(venueId, playerIds) {
  if (venueId == null) return new Map();
  return loadEffectivePlayerNotificationPrefs(getSupabase(), venueId, playerIds);
}

/**
 * A direct notification goes to a player this room knows: a member of the
 * room (the composer sends the member id) or a player account the room has
 * seen (stats, waitlist or a check-in). Anyone else on the platform is not
 * this room's to message.
 */
async function playerBelongsToVenue(venueId, playerId) {
  const id = String(playerId || '').trim();
  if (!UUID_RE.test(id)) return { ok: false };
  const sb = getSupabase();
  const checks = [
    sb.from('commander_members').select('id, user_id, email, phone, membership_status, notes').eq('venue_id', venueId).eq('id', id).limit(1),
    sb.from('commander_members').select('id, user_id, email, phone, membership_status, notes').eq('venue_id', venueId).eq('user_id', id).limit(1),
    sb.from('commander_player_stats').select('id').eq('venue_id', venueId).eq('player_id', id).limit(1),
    sb.from('commander_waitlist').select('id').eq('venue_id', venueId).eq('player_id', id).limit(1),
    sb.from('commander_player_sessions').select('id').eq('venue_id', venueId).eq('player_id', id).limit(1),
  ];
  let readFailed = false;
  for (const [i, q] of checks.entries()) {
    const { data, error } = await q;
    if (error) { readFailed = true; continue; }
    // The first two checks match the room roster (by member id or linked user_id).
    if (Array.isArray(data) && data.length > 0) return i <= 1 ? { ok: true, member: data[0] } : { ok: true };
  }
  return { ok: false, unknown: readFailed };
}

/**
 * Where a direct send reaches a room member: the typed phone, else the
 * member's roster phone; the member's roster email; and the member id kept in
 * metadata so the row says who it was for. Not a member: only the typed phone.
 */
export function memberContactForSend(member, typedPhone) {
  const typed = typeof typedPhone === 'string' && typedPhone.trim() ? typedPhone.trim() : null;
  if (!member) return { phone: typed, extra: {} };
  const rosterPhone = typeof member.phone === 'string' && member.phone.trim() ? member.phone.trim() : null;
  const rosterEmail = typeof member.email === 'string' && member.email.trim() ? member.email.trim() : null;
  return {
    phone: typed || rosterPhone,
    extra: { member_id: String(member.id), ...(rosterEmail ? { email: rosterEmail } : {}) },
  };
}

async function runWithBoundedConcurrency(items, limit, worker) {
  const results = [];
  let idx = 0;
  async function next() {
    while (idx < items.length) {
      const current = idx++;
      try {
        const value = await worker(items[current]);
        results[current] = { status: 'fulfilled', value };
      } catch (reason) {
        results[current] = { status: 'rejected', reason };
      }
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

/**
 * Resolve deduped broadcast recipients across waitlist, active player sessions,
 * active table sessions, and occupied game seats (AN-P0-2).
 */
async function resolveBroadcastRecipients(venueId, target, gameType) {
  const recipients = new Map();
  let waitlistCount = 0;
  let seatedCount = 0;

  const addRecipient = (playerId, phone, source, email = null, memberId = null) => {
    const cleanEmail = typeof email === 'string' && email.trim() ? email.trim() : null;
    const key = playerId ? `p:${playerId}` : (phone ? `ph:${phone}` : (cleanEmail ? `em:${cleanEmail.toLowerCase()}` : null));
    if (!key) return;
    if (!recipients.has(key)) {
      recipients.set(key, {
        player_id: playerId || null,
        phone: phone || null,
        email: cleanEmail,
        member_id: memberId || null,
      });
      if (source === 'waitlist') waitlistCount++;
      if (source === 'seated') seatedCount++;
    } else {
      const existing = recipients.get(key);
      if (phone && !existing.phone) existing.phone = phone;
      if (cleanEmail && !existing.email) existing.email = cleanEmail;
      if (memberId && !existing.member_id) existing.member_id = memberId;
    }
  };

  const normalizedGame = gameType && gameType !== 'all' ? String(gameType).trim().toLowerCase() : null;

  if (target === 'waitlist' || target === 'all') {
    let wlQuery = getSupabase()
      .from('commander_waitlist')
      .select('player_id, player_phone, game_type')
      .eq('venue_id', venueId)
      .in('status', ['waiting', 'called']);

    const { data: wlRows, error: wlError } = await wlQuery;
    if (wlError) console.warn('Announcement waitlist query error:', wlError);
    for (const row of wlRows || []) {
      if (normalizedGame && row.game_type && String(row.game_type).toLowerCase() !== normalizedGame) {
        continue;
      }
      addRecipient(row.player_id, row.player_phone, 'waitlist');
    }
  }

  if (target === 'seated' || target === 'all') {
    // Source 1: active commander_player_sessions
    const { data: sessionRows, error: sessError } = await getSupabase()
      .from('commander_player_sessions')
      .select('player_id')
      .eq('venue_id', venueId)
      .is('check_out_at', null);
    if (sessError) console.warn('Announcement player sessions query error:', sessError);
    for (const row of sessionRows || []) {
      if (row.player_id) addRecipient(row.player_id, null, 'seated');
    }

    // Source 2: active/paused/meal_break commander_table_sessions (NO nonexistent player_id column!)
    // Resolve commander_members.user_id + phone so we never insert member UUIDs into profiles FK player_id.
    const { data: tableSessRows, error: tsError } = await getSupabase()
      .from('commander_table_sessions')
      .select('member_id')
      .eq('venue_id', venueId)
      .in('status', ['active', 'paused', 'meal_break']);
    if (tsError) {
      console.warn('Announcement table sessions query error:', tsError.message || tsError);
    } else if (Array.isArray(tableSessRows) && tableSessRows.length > 0) {
      const memberIds = [...new Set(tableSessRows.map(r => r.member_id).filter(Boolean))];
      if (memberIds.length > 0) {
        const { data: seatedMembers, error: memErr } = await getSupabase()
          .from('commander_members')
          .select('id, user_id, phone, email')
          .eq('venue_id', venueId)
          .in('id', memberIds);
        if (memErr) {
          console.warn('Announcement seated members lookup error:', memErr.message || memErr);
        } else {
          for (const m of seatedMembers || []) {
            if (m.user_id || m.phone || m.email) {
              addRecipient(m.user_id || null, m.phone || null, 'seated', m.email || null, m.id || null);
            }
          }
        }
      }
    }

    // Source 3: occupied seats on active venue games (also supports game_type filtering)
    let gamesQuery = getSupabase()
      .from('commander_games')
      .select('id, game_type')
      .eq('venue_id', venueId)
      .in('status', ['waiting', 'running'])
      .limit(100);
    const { data: activeGames, error: gamesErr } = await gamesQuery;
    if (!gamesErr && Array.isArray(activeGames) && activeGames.length > 0) {
      const matchingGames = normalizedGame
        ? activeGames.filter(g => String(g.game_type || '').toLowerCase() === normalizedGame)
        : activeGames;
      const gameIds = matchingGames.map(g => g.id).filter(Boolean);
      if (gameIds.length > 0) {
        const { data: seatRows, error: seatErr } = await getSupabase()
          .from('commander_seats')
          .select('player_id')
          .in('game_id', gameIds)
          .eq('status', 'occupied')
          .limit(500);
        if (!seatErr) {
          for (const seat of seatRows || []) {
            if (seat.player_id) addRecipient(seat.player_id, null, 'seated');
          }
        }
      }
    }
  }

  return {
    recipients: Array.from(recipients.values()),
    waitlistCount,
    seatedCount
  };
}

// Auth: STAFF - GET preview uses guardStaff; POST uses guardWriteStaff
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      const staff = await guardStaff(req, res);
      if (!staff) return;

      const requestedVenueId = req.query?.venue_id ?? staff.venue_id;
      if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Notification Audience')) return;

      const target = req.query?.target || 'all';
      if (!VALID_TARGETS.includes(target)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: `Invalid Target. Must Be One Of: ${VALID_TARGETS.join(', ')}` }
        });
      }

      const { recipients, waitlistCount, seatedCount } = await resolveBroadcastRecipients(
        staff.venue_id,
        target,
        req.query?.game_type
      );

      return res.status(200).json({
        success: true,
        data: {
          recipient_count: recipients.length,
          waitlist_count: waitlistCount,
          seated_count: seatedCount,
          target
        }
      });
    }

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = await guardWriteStaff(req, res);
    if (!_g) return;

    // Rate limit: 20 notifications per minute per IP
    const ip = trustedClientAddress(req);
    const rl = checkMemoryRateLimit(`notif:${ip}`, 20, 60000);
    if (!rl.allowed) {
      return res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMITED', message: `Rate Limited. Retry In ${rl.retryAfter}s.` }
      });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    try {
      const staff = _g;
      // 2026-12-10 route audit: any staff session could text, email or push
      // every member of the room (or one typed phone number) in the room's
      // name. Messaging players is the staff page's Send Notifications
      // permission; the route now asks for it, as the screens do.
      if (denyUnlessPermission(res, staff, 'send_notifications', 'Sending Notifications')) return;
      const {
        retry_notification_id,
        player_id,
        phone,
        venue_id: bodyVenueId,
        type,
        target,
        game_type,
        channels = ['in_app'],
        title,
        message,
        metadata: rawMetadata = {}
      } = req.body || {};

      // Enforce venue scope
      if (bodyVenueId !== undefined && bodyVenueId !== null && bodyVenueId !== '') {
        if (denyCrossVenue(res, staff, { venue_id: bodyVenueId }, 'Notification')) return;
      }
      const venue_id = staff.venue_id;

      // Retry an existing failed notification row (NT-P1-2)
      if (retry_notification_id) {
        const { data: existing, error: loadErr } = await getSupabase()
          .from('commander_notifications')
          .select('*')
          .eq('id', retry_notification_id)
          .maybeSingle();

        if (loadErr) throw loadErr;
        if (!existing) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Notification Not Found' }
          });
        }
        if (denyCrossVenue(res, staff, existing, 'Notification')) return;
        if (existing.channel === 'sms' && existing.notification_type === 'called_for_seat' && existing.metadata?.waitlist_id) {
          return res.status(409).json({ success: false, error: {
            code: 'USE_WAITLIST_DESK', message: 'Check The Current Seat Call At The Waitlist Desk'
          } });
        }
        // A retried text is counted against both the per-number/room cap and the durable hourly venue SMS cap.
        if ((existing.channel || 'in_app') === 'sms') {
          if (existing.metadata?.phone) {
            if (await denyTypedPhoneSms(res, existing.venue_id ?? venue_id, existing.metadata.phone)) return;
          }
          if (await denyVenueHourlySms(res, existing.venue_id ?? venue_id, 1)) return;
        }

        noteWrite(await getSupabase()
          .from('commander_notifications')
          .update({
            status: 'pending',
            metadata: { ...(existing.metadata || {}), retried_at: new Date().toISOString(), error: null }
          })
          .eq('id', existing.id), 'notifications/send:commander_notifications.update');

        await processNotification(existing, existing.channel || 'in_app', existing.metadata?.phone || null);

        const { data: refreshed, error: refreshErr } = await getSupabase()
          .from('commander_notifications')
          .select('*')
          .eq('id', existing.id)
          .maybeSingle();
        if (refreshErr) {
          console.error('[notifications/send] notification refresh error:', refreshErr.message || refreshErr);
        }

        return res.status(200).json({
          success: true,
          data: { notification: refreshed || existing }
        });
      }

      // Validation
      if (!type || !message || !String(message).trim()) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Type And Message Are Required'
          }
        });
      }

      if (String(message).length > MAX_NOTIFICATION_MESSAGE || (title && String(title).length > MAX_NOTIFICATION_TITLE)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `Message Must Be At Most ${MAX_NOTIFICATION_MESSAGE} Characters And Title At Most ${MAX_NOTIFICATION_TITLE}`
          }
        });
      }
      const metadata = sanitizeNotificationMetadata(rawMetadata);

      if (!VALID_TYPES.includes(type)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `Invalid Type. Must Be One Of: ${VALID_TYPES.join(', ')}`
          }
        });
      }

      const requestedChannels = Array.isArray(channels) && channels.length > 0 ? channels : ['in_app'];
      const invalidChannels = requestedChannels.filter(c => !VALID_CHANNELS.includes(c));
      if (invalidChannels.length > 0) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `Invalid Channels: ${invalidChannels.join(', ')}. Must Be One Of: ${VALID_CHANNELS.join(', ')}`
          }
        });
      }

      // Venue-wide / audience broadcast path (AN-P0-2: honors channels, supports push/sms/email/in_app, batched DB inserts + bounded concurrency)
      // 2026-12-11: a named player or a typed phone is always a direct send.
      // The test used to be `type === 'announcement' || ...`, and Announcement
      // is the composer's default type, so "Specific Member" with the default
      // type went to every active player in the room.
      const isBroadcast = isBroadcastRequest({ type, target, player_id, phone });
      if (isBroadcast) {
        const tgt = target || 'all';
        if (!VALID_TARGETS.includes(tgt)) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: `Invalid Target. Must Be One Of: ${VALID_TARGETS.join(', ')}`
            }
          });
        }

        const { recipients: rawRecipients } = await resolveBroadcastRecipients(venue_id, tgt, game_type);
        let recipients = rawRecipients;
        if (type === 'promotion') {
          let excludedIds;
          try {
            excludedIds = new Set((await getExcludedPlayerIdsForVenue(getSupabase(), venue_id)).map(String));
          } catch (exErr) {
            console.error('[notifications/send] promotional broadcast self-exclusion lookup failed:', exErr?.message || exErr);
            return res.status(503).json({
              success: false,
              error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
            });
          }
          if (excludedIds.size > 0) {
            recipients = rawRecipients.filter((r) => {
              if (r.player_id && excludedIds.has(String(r.player_id))) return false;
              if (r.member_id && excludedIds.has(String(r.member_id))) return false;
              return true;
            });
          }
        }

        const prefsByPlayer = await fetchPlayerNotificationPrefsMap(
          venue_id,
          recipients.map((r) => r.player_id).filter(Boolean)
        );
        const nowIso = new Date().toISOString();
        const trimmedMessage = String(message).trim();
        const resolvedTitle = title ? String(title).trim() : getDefaultTitle(type);

        let sent_count = 0;
        let failed_count = 0;

        // Build batched rows per requested channel
        const inAppRows = [];
        const dispatchRows = [];

        for (const recipient of recipients) {
          const recipientPrefs = recipient.player_id ? prefsByPlayer.get(String(recipient.player_id)) || null : null;
          for (const channel of requestedChannels) {
            // Never insert phantom player_id=null in_app rows (inflates staff unread counts)
            if (channel === 'in_app' && !recipient.player_id) {
              continue;
            }
            if (recipient.player_id && isChannelOptedOut(recipientPrefs, channel, type)) {
              continue;
            }
            const baseRow = {
              venue_id,
              player_id: recipient.player_id,
              notification_type: storedNotificationType(type),
              channel,
              title: resolvedTitle,
              message: trimmedMessage,
              status: channel === 'in_app' ? 'sent' : 'pending',
              ...(channel === 'in_app' ? { sent_at: nowIso } : {}),
              ...(!recipient.player_id ? { read_at: nowIso } : {}),
              metadata: {
                ...metadata,
                requested_type: type,
                target: tgt,
                game_type: game_type || null,
                phone: recipient.phone || null,
                ...(recipient.email ? { email: recipient.email } : {}),
                ...(recipient.member_id ? { member_id: recipient.member_id } : {}),
              }
            };
            if (channel === 'in_app') {
              inAppRows.push(baseRow);
            } else {
              dispatchRows.push(baseRow);
            }
          }
        }

        // M-26: Enforce durable Postgres hourly venue SMS cap before queuing/dispatching broadcast SMS.
        if (requestedChannels.includes('sms')) {
          const smsBroadcastCount = dispatchRows.filter((r) => r.channel === 'sms').length;
          if (await denyVenueHourlySms(res, venue_id, Math.max(1, smsBroadcastCount))) return;
        }

        // Batch insert in_app rows
        if (inAppRows.length > 0) {
          const { data: insertedInApp, error: inAppErr } = await getSupabase()
            .from('commander_notifications')
            .insert(inAppRows)
            .select();
          if (inAppErr) {
            console.warn('Broadcast in_app batch insert error:', inAppErr);
            failed_count += inAppRows.length;
          } else {
            sent_count += (insertedInApp || inAppRows).length;
          }
        }

        // Batch insert external channel rows (sms, push, email), then dispatch with bounded concurrency
        if (dispatchRows.length > 0) {
          const { data: insertedDispatch, error: dispatchErr } = await getSupabase()
            .from('commander_notifications')
            .insert(dispatchRows)
            .select();

          if (dispatchErr) {
            console.warn('Broadcast external channel batch insert error:', dispatchErr);
            failed_count += dispatchRows.length;
          } else {
            const rowsToDispatch = insertedDispatch || [];
            const dispatchResults = await runWithBoundedConcurrency(
              rowsToDispatch,
              DISPATCH_CONCURRENCY,
              async (row) => {
                const rowPrefs = row.player_id ? (prefsByPlayer.get(String(row.player_id)) || null) : null;
                const outcome = await processNotification(row, row.channel, row.metadata?.phone || null, rowPrefs);
                return { id: row.id, ok: Boolean(outcome?.ok), status: outcome?.status || 'failed' };
              }
            );
            for (const r of dispatchResults) {
              if (r.status === 'fulfilled' && r.value?.ok) sent_count++;
              else failed_count++;
            }
          }
        }

        return res.status(200).json({
          success: true,
          data: {
            sent_count,
            failed_count,
            recipient_count: recipients.length,
            channels: requestedChannels,
            target: tgt
          }
        });
      }

      if (!player_id && !phone) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Either Player ID Or Phone Is Required'
          }
        });
      }

      // Direct notification to a specific player/phone across requested channels
      // 2026-12-10 route audit (CMD-I): player_id was any account on the
      // platform, so a room could push, email (profile address) or text
      // (profile phone) a person it has never seen.
      let roomMember = null;
      if (player_id) {
        const belongs = await playerBelongsToVenue(venue_id, player_id);
        if (!belongs.ok) {
          return res.status(belongs.unknown ? 503 : 403).json({
            success: false,
            error: belongs.unknown
              ? { code: 'CHECK_UNAVAILABLE', message: 'Could Not Verify The Player, Try Again' }
              : { code: 'FORBIDDEN', message: 'That Player Is Not A Member Or Guest Of This Room' }
          });
        }
        roomMember = belongs.member || null;
      }

      if (phone !== undefined && phone !== null && phone !== ''
          && (typeof phone !== 'string' || phone.length > 32)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Phone Number Is Not Valid' }
        });
      }
      if (phone && requestedChannels.includes('sms')) {
        if (await denyTypedPhoneSms(res, venue_id, phone)) return;
      }

      // Direct sends to a room member resolve to the member's linked Smarter.Poker
      // profile (commander_members.user_id) for player_id so in-app and push reach
      // the player's account without ever writing a member UUID into the profiles FK.
      // Email and SMS still prefer the member's roster contact (typed phone wins for SMS).
      const contact = memberContactForSend(roomMember, phone);
      const resolvedPlayerId = roomMember ? (roomMember.user_id || null) : (player_id || null);

      // Promotional direct sends refuse self-excluded players (fail closed)
      if (type === 'promotion') {
        if (roomMember && evaluateMemberExclusionRecord({ member: roomMember }).excluded) {
          return res.status(403).json({
            success: false,
            code: 'SELF_EXCLUDED',
            error: { code: 'SELF_EXCLUDED', message: 'Player Is Self-Excluded From Promotional Notifications' },
          });
        }
        let excludedIds;
        try {
          excludedIds = new Set((await getExcludedPlayerIdsForVenue(getSupabase(), venue_id)).map(String));
        } catch (exErr) {
          console.error('[notifications/send] promotional direct self-exclusion lookup failed:', exErr?.message || exErr);
          return res.status(503).json({
            success: false,
            error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
          });
        }
        const checkIds = [resolvedPlayerId, roomMember?.id, player_id].filter(Boolean).map(String);
        if (checkIds.some((cid) => excludedIds.has(cid))) {
          return res.status(403).json({
            success: false,
            code: 'SELF_EXCLUDED',
            error: { code: 'SELF_EXCLUDED', message: 'Player Is Self-Excluded From Promotional Notifications' },
          });
        }
      }

      // A roster phone is a text destination like a typed one: same per-number
      // and per-room limit, so picking a member cannot route around it.
      if (!phone && contact.phone && requestedChannels.includes('sms')) {
        if (await denyTypedPhoneSms(res, venue_id, contact.phone)) return;
      }
      // M-26: Every direct SMS send (including player_id-only sends whose phone lives in profiles)
      // must pass the durable Postgres hourly venue SMS cap.
      if (requestedChannels.includes('sms')) {
        if (await denyVenueHourlySms(res, venue_id, 1)) return;
      }

      let playerPrefs = null;
      if (resolvedPlayerId) {
        const prefsMap = await fetchPlayerNotificationPrefsMap(venue_id, [resolvedPlayerId]);
        playerPrefs = prefsMap.get(String(resolvedPlayerId)) || null;
      }

      const notifications = [];
      const errors = [];
      let directSentCount = 0;
      const nowIso = new Date().toISOString();

      for (const channel of requestedChannels) {
        // Never insert phantom player_id=null in_app rows (inflates staff unread counts)
        if (channel === 'in_app' && !resolvedPlayerId) {
          notifications.push({
            venue_id,
            player_id: null,
            notification_type: storedNotificationType(type),
            channel: 'in_app',
            status: 'failed',
            error: NO_LINKED_IN_APP_REASON,
          });
          errors.push({ channel, error: NO_LINKED_IN_APP_REASON });
          continue;
        }

        // Enforce player channel/promotional opt-outs across SMS, push, email, and promo in-app
        if (resolvedPlayerId && isChannelOptedOut(playerPrefs, channel, type)) {
          const optOutError = optOutReasonFor(playerPrefs, channel, type);
          const { data: optedOutRow, error: optInsErr } = await getSupabase()
            .from('commander_notifications')
            .insert({
              venue_id,
              player_id: resolvedPlayerId,
              notification_type: storedNotificationType(type),
              channel,
              title: title ? String(title).trim() : getDefaultTitle(type),
              message: String(message).trim(),
              status: 'failed',
              read_at: nowIso,
              metadata: {
                ...metadata,
                requested_type: type,
                phone: contact.phone,
                ...contact.extra,
                error: optOutError,
              }
            })
            .select()
            .maybeSingle();
          if (optInsErr) {
            console.warn(`Commander opted-out notification insert warning (${channel}):`, optInsErr);
          }
          notifications.push(optedOutRow || {
            venue_id,
            player_id: resolvedPlayerId,
            notification_type: storedNotificationType(type),
            channel,
            status: 'failed',
            error: optOutError,
          });
          errors.push({ channel, error: optOutError });
          continue;
        }

        const { data: notification, error } = await getSupabase()
          .from('commander_notifications')
          .insert({
            venue_id,
            player_id: resolvedPlayerId,
            notification_type: storedNotificationType(type),
            channel,
            title: title ? String(title).trim() : getDefaultTitle(type),
            message: String(message).trim(),
            status: 'pending',
            ...(!resolvedPlayerId ? { read_at: nowIso } : {}),
            metadata: {
              ...metadata,
              requested_type: type,
              phone: contact.phone,
              ...contact.extra
            }
          })
          .select()
          .maybeSingle();

        if (error) {
          console.warn(`Commander notification insert error (${channel}):`, error);
          errors.push({ channel, error: 'Failed To Queue Notification' });
        } else if (notification) {
          const outcome = await processNotification(notification, channel, contact.phone, playerPrefs);
          notifications.push({ ...notification, status: outcome?.status || notification.status });
          if (outcome?.ok) {
            directSentCount++;
          } else {
            errors.push({ channel, error: outcome?.error || 'Notification Delivery Failed' });
          }
        }
      }

      return res.status(201).json({
        success: true,
        data: {
          notifications,
          sent_count: directSentCount,
          failed_count: errors.length,
          errors: errors.length > 0 ? errors : undefined
        }
      });
    } catch (error) {
      console.warn('Commander send notification error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

function getDefaultTitle(type) {
  const titles = {
    seat_available: 'Seat Available',
    tournament_starting: 'Tournament Starting',
    called_for_seat: 'Your Seat Is Ready',
    promotion: 'Promotion Alert',
    announcement: 'Announcement',
    alert: 'Room Alert',
    custom: 'Notification'
  };
  return titles[type] || 'Notification';
}

async function processNotification(notification, channel, phone, prefOverride = undefined) {
  try {
    const requestedType = notification.metadata?.requested_type || notification.notification_type;
    let prefs = prefOverride;
    if (prefs === undefined && notification.player_id && notification.venue_id != null) {
      const prefsMap = await fetchPlayerNotificationPrefsMap(notification.venue_id, [notification.player_id]);
      prefs = prefsMap.get(String(notification.player_id)) || null;
    }
    if (notification.player_id && isChannelOptedOut(prefs, channel, requestedType)) {
      const optOutError = optOutReasonFor(prefs, channel, requestedType);
      noteWrite(await getSupabase()
        .from('commander_notifications')
        .update({
          status: 'failed',
          read_at: new Date().toISOString(),
          metadata: { ...(notification.metadata || {}), error: optOutError }
        })
        .eq('id', notification.id), 'notifications/send:commander_notifications.update');
      return { ok: false, status: 'failed', error: optOutError };
    }

    switch (channel) {
      case 'sms':
        return await sendSmsNotification(notification, phone, prefs);

      case 'push':
        return await sendPushNotification(notification);

      case 'in_app': {
        if (!notification.player_id) {
          noteWrite(await getSupabase()
            .from('commander_notifications')
            .update({
              status: 'failed',
              read_at: new Date().toISOString(),
              metadata: { ...(notification.metadata || {}), error: NO_LINKED_IN_APP_REASON }
            })
            .eq('id', notification.id), 'notifications/send:commander_notifications.update');
          return { ok: false, status: 'failed', error: NO_LINKED_IN_APP_REASON };
        }
        const { error: inAppUpdateErr } = await getSupabase()
          .from('commander_notifications')
          .update({
            status: 'sent',
            sent_at: new Date().toISOString()
          })
          .eq('id', notification.id);
        if (inAppUpdateErr) throw inAppUpdateErr;
        return { ok: true, status: 'sent' };
      }

      case 'email':
        return await sendEmailNotification(notification);

      default:
        return { ok: false, status: 'failed', error: 'Unsupported Channel' };
    }
  } catch (error) {
    console.warn(`Error processing ${channel} notification:`, error);
    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({
        status: 'failed',
        metadata: { ...(notification.metadata || {}), error: error?.message || 'Dispatch Failed' }
      })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return { ok: false, status: 'failed', error: error?.message || 'Dispatch Failed' };
  }
}

async function sendSmsNotification(notification, phone, preloadedPrefs = null) {
  if (!isSmsConfigured() && !isTwilioConfigured()) {
    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({ status: 'pending' })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return { ok: false, status: 'pending', error: 'SMS Provider Not Configured' };
  }

  let toPhone = phone;
  if (!toPhone && notification.player_id) {
    let prefPhone = preloadedPrefs?.phone || null;
    if (!prefPhone && !preloadedPrefs && notification.venue_id != null) {
      const prefsMap = await fetchPlayerNotificationPrefsMap(notification.venue_id, [notification.player_id]);
      prefPhone = prefsMap.get(String(notification.player_id))?.phone || null;
    }

    if (!prefPhone) {
      const { data: profile, error: profileErr } = await getSupabase()
        .from('profiles')
        .select('phone')
        .eq('id', notification.player_id)
        .maybeSingle();
      if (profileErr) {
        console.error('[notifications/send] profile phone lookup error:', profileErr.message || profileErr);
      }
      toPhone = profile?.phone;
    } else {
      toPhone = prefPhone;
    }
  }

  if (!toPhone) {
    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({
        status: 'failed',
        metadata: { ...(notification.metadata || {}), error: 'No Phone Number Available' }
      })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return { ok: false, status: 'failed', error: 'No Phone Number Available' };
  }

  try {
    const normalizedPhone = normalizePhoneNumber(toPhone);
    if (!normalizedPhone) {
      noteWrite(await getSupabase()
        .from('commander_notifications')
        .update({
          status: 'failed',
          metadata: { ...(notification.metadata || {}), error: 'Invalid Phone Number Format' }
        })
        .eq('id', notification.id), 'notifications/send:commander_notifications.update');
      return { ok: false, status: 'failed', error: 'Invalid Phone Number Format' };
    }

    // Every other Commander SMS path checks the suppression list (numbers that
    // replied STOP or that carriers refused) before dialing; this one did not.
    if (await isSmsNumberSuppressed(getSupabase(), normalizedPhone)) {
      noteWrite(await getSupabase()
        .from('commander_notifications')
        .update({
          status: 'failed',
          metadata: { ...(notification.metadata || {}), error: 'Number Has Opted Out Of Text Messages' }
        })
        .eq('id', notification.id), 'notifications/send:commander_notifications.update');
      return { ok: false, status: 'failed', error: 'Number Has Opted Out Of Text Messages' };
    }

    const smsResult = await twilioSendSMS(normalizedPhone, notification.message);

    if (smsResult.success) {
      noteWrite(await getSupabase()
        .from('commander_notifications')
        .update({
          status: 'sent',
          sent_at: new Date().toISOString(),
          metadata: { ...(notification.metadata || {}), message_sid: smsResult.messageId }
        })
        .eq('id', notification.id), 'notifications/send:commander_notifications.update');
      return { ok: true, status: 'sent' };
    } else {
      noteWrite(await getSupabase()
        .from('commander_notifications')
        .update({
          status: 'failed',
          metadata: { ...(notification.metadata || {}), error: smsResult.reason }
        })
        .eq('id', notification.id), 'notifications/send:commander_notifications.update');
      return { ok: false, status: 'failed', error: smsResult.reason || 'SMS Send Failed' };
    }
  } catch (error) {
    console.warn('Twilio SMS error:', error);
    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({
        status: 'failed',
        metadata: { ...(notification.metadata || {}), error: error.message }
      })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return { ok: false, status: 'failed', error: error.message || 'SMS Send Failed' };
  }
}

async function sendEmailNotification(notification) {
  if (!emailConfigured()) {
    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({
        status: 'pending',
        metadata: { ...(notification.metadata || {}), email_pending: true }
      })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return { ok: false, status: 'pending', error: 'Email Provider Not Configured' };
  }

  let toEmail = notification.metadata?.email;
  if (!toEmail && notification.player_id) {
    const { data: profile, error: profileErr } = await getSupabase()
      .from('profiles')
      .select('email')
      .eq('id', notification.player_id)
      .maybeSingle();
    if (profileErr) {
      console.error('[notifications/send] profile email lookup error:', profileErr.message || profileErr);
    }
    toEmail = profile?.email;
  }

  if (!toEmail) {
    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({
        status: 'failed',
        metadata: { ...(notification.metadata || {}), error: 'No Email Address Available' }
      })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return { ok: false, status: 'failed', error: 'No Email Address Available' };
  }

  try {
    const safeTitle = escapeHtml(notification.title || 'Notification');
    const safeMessage = escapeHtml(notification.message || '').replace(/\r?\n/g, '<br />');

    const result = await sendCommanderEmail({
      to: toEmail,
      subject: notification.title || 'Club Commander Notification',
      html: `
          <div style="font-family: Inter, -apple-system, sans-serif; max-width: 600px; margin: 0 auto;">
            <div style="background: #1054AE; padding: 20px; text-align: center;">
              <h1 style="color: white; margin: 0; font-size: 24px;">Club Commander</h1>
            </div>
            <div style="padding: 30px; background: #F9FAFB;">
              <h2 style="color: #1F2937; margin-top: 0;">${safeTitle}</h2>
              <p style="color: #4B5563; font-size: 16px; line-height: 1.6;">${safeMessage}</p>
            </div>
            <div style="padding: 20px; text-align: center; color: #9CA3AF; font-size: 12px;">
              <p>Sent By Club Commander - Poker Room Management</p>
            </div>
          </div>
        `,
    });

    if (result.ok) {
      noteWrite(await getSupabase()
        .from('commander_notifications')
        .update({
          status: 'sent',
          sent_at: new Date().toISOString(),
          metadata: { ...(notification.metadata || {}), resend_id: result.id || null }
        })
        .eq('id', notification.id), 'notifications/send:commander_notifications.update');
      return { ok: true, status: 'sent' };
    } else {
      noteWrite(await getSupabase()
        .from('commander_notifications')
        .update({
          status: 'failed',
          metadata: { ...(notification.metadata || {}), error: result.error || 'Email Send Failed' }
        })
        .eq('id', notification.id), 'notifications/send:commander_notifications.update');
      return { ok: false, status: 'failed', error: result.error || 'Email Send Failed' };
    }
  } catch (error) {
    console.warn('Resend email error:', error);
    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({
        status: 'failed',
        metadata: { ...(notification.metadata || {}), error: error.message }
      })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return { ok: false, status: 'failed', error: error.message || 'Email Send Failed' };
  }
}

async function sendPushNotification(notification) {
  if (!notification.player_id) {
    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({
        status: 'failed',
        metadata: { ...(notification.metadata || {}), error: 'No Player Account For Push' }
      })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return { ok: false, status: 'failed', error: 'No Player Account For Push' };
  }

  // Dispatch the room's own VAPID Web Push whenever configured (independent of
  // OneSignal env state), because Commander browsers subscribe to VAPID keys.
  // If Web Push has 0 active devices and OneSignal is also configured, fall
  // through to OneSignal before reporting no active device.
  if (isWebPushConfigured() && notification.player_id) {
    const wp = await sendWebPushToPlayer(getSupabase(), {
      venueId: notification.venue_id || null,
      playerId: notification.player_id,
      payload: {
        title: notification.title || 'Club Commander',
        body: notification.message || '',
        tag: `commander-notification-${notification.id}`,
        data: { type: notification.notification_type || 'notification', notification_id: notification.id },
      },
    });
    const delivered = (wp?.sent || 0) > 0;
    if (delivered) {
      noteWrite(await getSupabase()
        .from('commander_notifications')
        .update({
          status: 'sent',
          sent_at: new Date().toISOString(),
          metadata: { ...(notification.metadata || {}), web_push_sent: wp.sent }
        })
        .eq('id', notification.id), 'notifications/send:commander_notifications.update');
      return { ok: true, status: 'sent' };
    }
    if (!isOneSignalConfigured()) {
      noteWrite(await getSupabase()
        .from('commander_notifications')
        .update({
          status: 'failed',
          metadata: { ...(notification.metadata || {}), error: 'Player Has Not Turned On Notifications On Any Device' }
        })
        .eq('id', notification.id), 'notifications/send:commander_notifications.update');
      return { ok: false, status: 'failed', error: 'Player Has Not Turned On Notifications On Any Device' };
    }
  }

  if (!isOneSignalConfigured()) {
    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({ status: 'pending' })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return { ok: false, status: 'pending', error: 'Push Provider Not Configured' };
  }

  const appId = process.env.ONESIGNAL_APP_ID;
  const apiKey = process.env.ONESIGNAL_REST_API_KEY;

  const { data: subscriptions, error: subsErr } = await getSupabase()
    .from('commander_push_subscriptions')
    .select('subscription_data, endpoint')
    .eq('user_id', notification.player_id)
    .eq('is_active', true);
  if (subsErr) {
    console.error('[notifications/send] push subscriptions lookup error:', subsErr.message || subsErr);
  }

  if (!subscriptions || subscriptions.length === 0) {
    try {
      const response = await fetch('https://onesignal.com/api/v1/notifications', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Basic ${apiKey}`
        },
        body: JSON.stringify({
          app_id: appId,
          include_external_user_ids: [notification.player_id],
          headings: { en: notification.title },
          contents: { en: notification.message },
          data: {
            notification_id: notification.id,
            type: notification.notification_type,
            venue_id: notification.venue_id,
            ...(notification.metadata || {})
          }
        })
      });

      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      const result = await response.json();

      if (result.id) {
        noteWrite(await getSupabase()
          .from('commander_notifications')
          .update({
            status: 'sent',
            sent_at: new Date().toISOString(),
            metadata: { ...(notification.metadata || {}), onesignal_id: result.id }
          })
          .eq('id', notification.id), 'notifications/send:commander_notifications.update');
        return { ok: true, status: 'sent' };
      } else {
        noteWrite(await getSupabase()
          .from('commander_notifications')
          .update({
            status: 'failed',
            metadata: { ...(notification.metadata || {}), error: result.errors?.[0] || 'No Recipients' }
          })
          .eq('id', notification.id), 'notifications/send:commander_notifications.update');
        return { ok: false, status: 'failed', error: result.errors?.[0] || 'No Recipients' };
      }
    } catch (error) {
      console.warn('OneSignal push error:', error);
      noteWrite(await getSupabase()
        .from('commander_notifications')
        .update({
          status: 'failed',
          metadata: { ...(notification.metadata || {}), error: error.message }
        })
        .eq('id', notification.id), 'notifications/send:commander_notifications.update');
      return { ok: false, status: 'failed', error: error.message || 'Push Send Failed' };
    }
  }

  try {
    const playerIds = subscriptions
      .map(s => s.subscription_data?.playerId)
      .filter(Boolean);

    const payload = {
      app_id: appId,
      ...(playerIds.length > 0
        ? { include_player_ids: playerIds }
        : { include_external_user_ids: [notification.player_id] }),
      headings: { en: notification.title },
      contents: { en: notification.message },
      data: {
        notification_id: notification.id,
        type: notification.notification_type,
        venue_id: notification.venue_id,
        ...(notification.metadata || {})
      }
    };

    const response = await fetch('https://onesignal.com/api/v1/notifications', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${apiKey}`
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const result = await response.json();

    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({
        status: result.id ? 'sent' : 'failed',
        sent_at: result.id ? new Date().toISOString() : null,
        metadata: {
          ...(notification.metadata || {}),
          onesignal_id: result.id,
          recipients: result.recipients,
          ...(result.id ? {} : { error: result.errors?.[0] || 'Push Send Failed' })
        }
      })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return result.id
      ? { ok: true, status: 'sent' }
      : { ok: false, status: 'failed', error: result.errors?.[0] || 'Push Send Failed' };
  } catch (error) {
    try { reportApiError(error, null); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('OneSignal push error:', error);
    noteWrite(await getSupabase()
      .from('commander_notifications')
      .update({
        status: 'failed',
        metadata: { ...(notification.metadata || {}), error: error.message }
      })
      .eq('id', notification.id), 'notifications/send:commander_notifications.update');
    return { ok: false, status: 'failed', error: error.message || 'Push Send Failed' };
  }
}
