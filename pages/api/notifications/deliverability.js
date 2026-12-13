/**
 * Notification Deliverability & Reach Health API
 * GET /api/commander/notifications/deliverability[?venue_id=<id>]
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue` + `canRoleAccessRoute(staff.role, '/commander/notifications')`).
 * Aggregates last 7 days of `commander_notifications` (via `readAllPages`),
 * member reachability (`commander_members` linked vs unlinked accounts, valid phone/email),
 * SMS opt-outs (`commander_player_preferences` + suppressed SMS failures),
 * and active Web Push subscriptions (`commander_push_subscriptions` + venue settings).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { canRoleAccessRoute } from '../../../src/lib/commander/roleAccess';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { normalizePhoneNumber } from '../../../src/lib/commander/notifications';
import { loadEffectivePlayerNotificationPrefs } from '../../../src/lib/commander/playerNotificationPrefs';

const WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const CHANNELS = ['sms', 'email', 'push', 'in_app'];
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const READ_CAP = 50000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('notifications/deliverability');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function round1(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

function computeRatePct(sent, failed) {
  const attempted = sent + failed;
  if (attempted <= 0) return 0;
  return round1((sent / attempted) * 100);
}

/**
 * Pure aggregation helper for Notification Deliverability & Reach Health.
 */
export function aggregateDeliverabilityHealth({
  notifications = [],
  members = [],
  preferences = [],
  pushSubscriptions = [],
  settingsPushSubscriptions = [],
  truncated = false,
} = {}) {
  const byChannel = {};
  for (const ch of CHANNELS) {
    byChannel[ch] = { sent: 0, failed: 0, pending: 0, delivery_rate_pct: 0 };
  }

  let totalSent = 0;
  let totalFailed = 0;
  let totalPending = 0;
  const optedOutKeys = new Set();

  for (const row of Array.isArray(notifications) ? notifications : []) {
    if (!row || typeof row !== 'object') continue;
    const ch = CHANNELS.includes(row.channel) ? row.channel : 'in_app';
    const status = String(row.status || 'sent').toLowerCase();
    const bucket = byChannel[ch];

    if (status === 'sent' || status === 'delivered') {
      bucket.sent += 1;
      totalSent += 1;
    } else if (status === 'failed') {
      bucket.failed += 1;
      totalFailed += 1;
      if (ch === 'sms') {
        const errText = String(row.metadata?.error || '');
        if (/opted out/i.test(errText)) {
          if (row.player_id) {
            optedOutKeys.add(`player:${String(row.player_id)}`);
          } else if (row.metadata?.phone) {
            const norm = normalizePhoneNumber(String(row.metadata.phone)) || String(row.metadata.phone).replace(/\D/g, '');
            if (norm) optedOutKeys.add(`phone:${norm}`);
          } else if (row.id) {
            optedOutKeys.add(`notif:${String(row.id)}`);
          }
        }
      }
    } else {
      bucket.pending += 1;
      totalPending += 1;
    }
  }

  for (const ch of CHANNELS) {
    byChannel[ch].delivery_rate_pct = computeRatePct(byChannel[ch].sent, byChannel[ch].failed);
  }

  for (const pref of Array.isArray(preferences) ? preferences : []) {
    const np = pref?.notification_preferences;
    if (!np || typeof np !== 'object') continue;
    if (np.sms === false || (typeof np.sms !== 'boolean' && np.sms_enabled === false)) {
      if (pref.player_id) optedOutKeys.add(`player:${String(pref.player_id)}`);
      else if (pref.id) optedOutKeys.add(`pref:${String(pref.id)}`);
    }
  }

  let rosterTotal = 0;
  let linkedAccountCount = 0;
  let validPhoneCount = 0;
  let validEmailCount = 0;

  for (const m of Array.isArray(members) ? members : []) {
    if (!m || typeof m !== 'object') continue;
    rosterTotal += 1;
    if (m.user_id && String(m.user_id).trim()) {
      linkedAccountCount += 1;
    }
    if (m.phone && normalizePhoneNumber(String(m.phone))) {
      validPhoneCount += 1;
    }
    if (typeof m.email === 'string' && BASIC_EMAIL_RE.test(m.email.trim())) {
      validEmailCount += 1;
    }
  }

  const pushEndpoints = new Set();
  for (const sub of Array.isArray(pushSubscriptions) ? pushSubscriptions : []) {
    if (!sub || sub.is_active === false) continue;
    if (sub.endpoint) pushEndpoints.add(String(sub.endpoint));
    else if (sub.id) pushEndpoints.add(`row:${String(sub.id)}`);
  }
  for (const sub of Array.isArray(settingsPushSubscriptions) ? settingsPushSubscriptions : []) {
    if (sub?.endpoint) pushEndpoints.add(String(sub.endpoint));
  }

  return {
    window_days: WINDOW_DAYS,
    total_sent: totalSent,
    total_failed: totalFailed,
    total_pending: totalPending,
    delivery_rate_pct: computeRatePct(totalSent, totalFailed),
    by_channel: byChannel,
    sms_opt_out_count: optedOutKeys.size,
    roster_total: rosterTotal,
    linked_account_count: linkedAccountCount,
    unlinked_member_count: Math.max(0, rosterTotal - linkedAccountCount),
    valid_phone_count: validPhoneCount,
    valid_email_count: validEmailCount,
    push_subscriber_count: pushEndpoints.size,
    truncated: Boolean(truncated),
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const role = staff === true ? 'owner' : String(staff.role || '').trim().toLowerCase();
    if (!canRoleAccessRoute(role, '/commander/notifications')) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Notification Deliverability Is Not Available For Your Role' },
      });
    }

    const requestedVenueId = req.query?.venue_id;
    if (requestedVenueId !== undefined && requestedVenueId !== null && requestedVenueId !== '') {
      if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Venue')) return;
    }

    const venueId = Number(
      staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null
        ? staff.venue_id
        : requestedVenueId
    );
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }

    const supabase = getSupabase();
    const cutoffIso = new Date(Date.now() - WINDOW_DAYS * DAY_MS).toISOString();

    const [notifsRes, membersRes, prefsRes, pushSubsRes, settingsRes] = await Promise.all([
      readAllPages(
        () => supabase
          .from('commander_notifications')
          .select('id, channel, status, player_id, metadata, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', cutoffIso),
        { maxRows: READ_CAP }
      ),
      readAllPages(
        () => supabase
          .from('commander_members')
          .select('id, user_id, phone, email, membership_status')
          .eq('venue_id', venueId),
        { maxRows: READ_CAP }
      ),
      readAllPages(
        () => supabase
          .from('commander_player_preferences')
          .select('id, player_id, notification_preferences')
          .eq('venue_id', venueId),
        { maxRows: READ_CAP }
      ),
      readAllPages(
        () => supabase
          .from('commander_push_subscriptions')
          .select('id, user_id, endpoint, is_active')
          .eq('venue_id', venueId)
          .eq('is_active', true),
        { maxRows: READ_CAP }
      ),
      supabase
        .from('commander_venue_settings')
        .select('venue_id, desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    if (settingsRes.error) {
      console.warn('[notifications/deliverability] settings lookup warning:', settingsRes.error.message || settingsRes.error);
    }

    const settingsSubs = Array.isArray(settingsRes.data?.desk_customization?.tc_config?.push_subscriptions)
      ? settingsRes.data.desk_customization.tc_config.push_subscriptions
      : [];

    const candidatePlayerIds = new Set();
    for (const m of membersRes.rows || []) {
      if (m?.user_id) candidatePlayerIds.add(String(m.user_id));
    }
    for (const p of prefsRes.rows || []) {
      if (p?.player_id) candidatePlayerIds.add(String(p.player_id));
    }
    for (const n of notifsRes.rows || []) {
      if (n?.player_id) candidatePlayerIds.add(String(n.player_id));
    }

    const effectivePrefsMap = await loadEffectivePlayerNotificationPrefs(
      supabase,
      venueId,
      Array.from(candidatePlayerIds),
      { venueRows: prefsRes.rows || [] }
    );
    const mergedPreferences = [];
    for (const [playerId, notification_preferences] of effectivePrefsMap.entries()) {
      mergedPreferences.push({
        id: `eff:${playerId}`,
        player_id: playerId,
        notification_preferences,
      });
    }
    for (const p of prefsRes.rows || []) {
      if (!p?.player_id && p?.notification_preferences) {
        mergedPreferences.push(p);
      }
    }

    const health = aggregateDeliverabilityHealth({
      notifications: notifsRes.rows,
      members: membersRes.rows,
      preferences: mergedPreferences,
      pushSubscriptions: pushSubsRes.rows,
      settingsPushSubscriptions: settingsSubs,
      truncated: Boolean(
        notifsRes.truncated ||
        membersRes.truncated ||
        prefsRes.truncated ||
        pushSubsRes.truncated
      ),
    });

    return res.status(200).json({
      success: true,
      data: health,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[notifications/deliverability] error reporter failed:', _loggingErr?.message || _loggingErr); }
    console.error('[notifications/deliverability] unhandled error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
