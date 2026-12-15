/**
 * VIP arrival and tier-up host alerts (Phase 4, 2026-12-14).
 *
 * When a member at or above the room's host alert tier checks in at the front
 * desk, or a tier-up milestone at or above it is first recorded, Floor / Brush /
 * Host staff are told who it is and which perks apply (seat discount, priority
 * waitlist, comp multiplier).
 *
 * Transport is the room's existing staff alert path: the row lands in
 * commander_host_alerts (one per member, business day and kind: the unique
 * index is the deduplication), the open staff screens show it in the Host
 * Alerts bar mounted beside the global Floor Call bar in CommanderLayout, and
 * the staff phones registered for Floor Call alerts (tc_config.push_subscriptions,
 * scope floor_staff) that are clocked in and may open Floor Calls get a web
 * push through the same sender and recipient rules as an urgent floor call.
 *
 * Threshold: tc_config.vip_host_alert_tier ('Gold' | 'Platinum' | 'VIP' |
 * 'Tier5' | 'off'); unset means the program's top tier. Nothing is raised when
 * the rewards program is off. Never throws: an alert is never a reason for a
 * check-in or a session stop to fail.
 */
import { tierRank, REWARD_TIER_CUSTOMIZATION_FIELDS } from './venueRewards';
import { normalizeSdColor } from './sdPaletteRuntime';
import { businessDateKey } from './businessDate';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { sendWebPushNotification, isWebPushConfigured, pruneExpiredVenueSettingsSubs } from './webPushSender';
import { syncMemberTierMilestone } from './rewardTierEvents';
import { staffSubscriptions, recipientsFor, loadPeople, deliverPushBatch, isStaffQuiet, floorAlertsConfig, roomClosed } from './floorCallAlerts';

export const HOST_ALERT_SETTING = 'vip_host_alert_tier';
export const HOST_ALERT_TIERS = Object.freeze(['Gold', 'Platinum', 'VIP', 'Tier5']);
export const HOST_ALERT_KINDS = Object.freeze(['arrival', 'tier_up']);
export const HOST_ALERTS_URL = '/commander/waitlist/desk';

function tcConfigOf(desk) {
  return desk && typeof desk === 'object' && desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
}

function clampCount(n) {
  const v = Number(n);
  return Number.isInteger(v) ? Math.max(3, Math.min(5, v)) : 4;
}

/** The stored setting, as saved ('off', a tier key, or null for the default). */
export function readHostAlertSetting(desk) {
  const raw = tcConfigOf(desk)[HOST_ALERT_SETTING];
  if (raw === 'off') return 'off';
  return HOST_ALERT_TIERS.includes(raw) ? raw : null;
}

/** The lowest rank that raises an alert (0 = off). Default: the top tier. */
export function hostAlertThresholdRank(desk, tierCount) {
  const setting = readHostAlertSetting(desk);
  const count = clampCount(tierCount);
  if (setting === 'off') return 0;
  if (!setting) return count;
  return Math.min(count, tierRank(setting));
}

/** Title Case perk lines for an evaluated rewards row (or perks object). */
export function perkLines(perks) {
  const p = perks && typeof perks === 'object' ? perks : {};
  const out = [];
  const disc = Math.round(Number(p.seat_fee_discount_pct) || 0);
  if (disc > 0) out.push(`${Math.min(100, disc)}% Seat Discount`);
  if (p.priority_waitlist === true) out.push('Priority Waitlist');
  const mult = Number(p.comp_multiplier);
  if (Number.isFinite(mult) && mult > 1) out.push(`${Math.round(mult * 100) / 100}x Comps`);
  return out;
}

export function memberDisplayName(member) {
  const name = [member?.first_name, member?.last_name].map((s) => String(s || '').trim()).filter(Boolean).join(' ');
  return (name || 'Member').slice(0, 120);
}

/** The push message the service worker shows. */
export function buildHostAlertPayload(alert) {
  const who = alert.member_name || 'Member';
  const tier = alert.tier_label || alert.tier;
  const perks = Array.isArray(alert.perks) && alert.perks.length ? alert.perks.join(' · ') : 'No Table Perks';
  return {
    title: alert.kind === 'tier_up' ? `${who} Reached ${tier}` : `${tier} Arrival: ${who}`,
    body: perks,
    tag: `host-alert-${alert.id}`,
    renotify: false,
    requireInteraction: false,
    data: { url: HOST_ALERTS_URL, host_alert_id: alert.id, venue_id: alert.venue_id },
  };
}

async function readDesk(db, venueId) {
  const { data, error } = await db.from('commander_venue_settings')
    .select('venue_id, room_open, desk_customization').eq('venue_id', Number(venueId)).maybeSingle();
  if (error) throw error;
  return data || null;
}

async function pushToHosts(db, settings, alert, { env, send, now }) {
  if (!isWebPushConfigured(env) || roomClosed(settings)) return { sent: 0, failed: 0 };
  const subs = staffSubscriptions(settings);
  if (!subs.length) return { sent: 0, failed: 0 };
  const people = await loadPeople(db, Number(alert.venue_id), subs);
  const config = floorAlertsConfig(settings);
  let tz = 'America/Chicago';
  try { tz = (await fetchVenueBusinessContext(db, alert.venue_id)).timeZone || tz; } catch { /* default zone */ }
  const targets = recipientsFor(1, subs, people).filter((s) => !isStaffQuiet(s.staff_id, config, { now, timeZone: tz }));
  const expired = new Set();
  const res = await deliverPushBatch(targets, buildHostAlertPayload(alert), { send, env, expired });
  if (expired.size) await pruneExpiredVenueSettingsSubs(db, Number(alert.venue_id), expired);
  return { sent: res.sent, failed: res.failed };
}

/**
 * Raise one host alert if the member's tier qualifies and none of this kind
 * was raised for them this business day. Returns the new row or null.
 *
 * @param {object} earned  the member's evaluated rewards row (sister floor applied)
 */
export async function raiseHostAlert(db, {
  venueId, member, earned, kind = 'arrival', now = Date.now(), env = process.env, send = sendWebPushNotification,
} = {}) {
  try {
    if (!db || !member?.id || !HOST_ALERT_KINDS.includes(kind)) return null;
    if (!earned || earned.configured !== true || earned.enabled !== true) return null;
    const vid = Number(venueId || member.venue_id);
    if (!Number.isSafeInteger(vid) || vid <= 0) return null;
    const settings = await readDesk(db, vid);
    const threshold = hostAlertThresholdRank(settings?.desk_customization, earned.tier_count);
    const rank = tierRank(earned.tier);
    if (!threshold || rank <= 1 || rank < threshold) return null;

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(db, vid);
    const businessDate = businessDateKey(new Date(now), timeZone, rolloverHour);
    if (!businessDate) return null;
    const field = REWARD_TIER_CUSTOMIZATION_FIELDS.find((f) => f.rank === rank);
    const row = {
      venue_id: vid,
      member_id: member.id,
      business_date: businessDate,
      kind,
      tier: field ? field.tier : 'Standard',
      tier_label: String(earned.tier_label || earned.tier || '').slice(0, 60),
      tier_color: normalizeSdColor(earned.tier_color || '', '#1054AE'),
      member_name: memberDisplayName(member),
      perks: perkLines(earned),
      sister_venue_id: earned.sister_floor?.venue_id ? Number(earned.sister_floor.venue_id) : null,
    };
    const { data, error } = await db.from('commander_host_alerts')
      .upsert(row, { onConflict: 'venue_id,member_id,business_date,kind', ignoreDuplicates: true })
      .select('id, venue_id, member_id, business_date, kind, tier, tier_label, tier_color, member_name, perks, sister_venue_id, created_at');
    if (error) {
      console.warn('[hostAlerts] insert warning:', error.message || error);
      return null;
    }
    const inserted = Array.isArray(data) ? data[0] : null;
    if (!inserted) return null;
    try {
      await pushToHosts(db, settings, inserted, { env, send, now });
    } catch (pushErr) {
      console.warn('[hostAlerts] push warning:', pushErr?.message || pushErr);
    }
    return inserted;
  } catch (err) {
    console.warn('[hostAlerts] raise warning:', err?.message || err);
    return null;
  }
}

/** Today's open host alerts for the room (newest first). */
export async function listOpenHostAlerts(db, venueId, now = Date.now()) {
  const vid = Number(venueId);
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(db, vid);
  const businessDate = businessDateKey(new Date(now), timeZone, rolloverHour);
  const { data, error } = await db.from('commander_host_alerts')
    .select('id, member_id, kind, tier, tier_label, tier_color, member_name, perks, sister_venue_id, created_at')
    .eq('venue_id', vid)
    .eq('business_date', businessDate)
    .is('acknowledged_at', null)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw error;
  return { business_date: businessDate, alerts: data || [] };
}

/**
 * Record the member's tier milestone (syncMemberTierMilestone) and, when this
 * call is the one that recorded it, raise a tier-up host alert. Returns what
 * syncMemberTierMilestone returns.
 */
export async function syncTierAndAlert(db, { venueId, memberId, earned, member = null, now = Date.now() } = {}) {
  return syncMemberTierMilestone(db, {
    venueId,
    memberId,
    earned,
    onRecorded: async () => {
      let who = member;
      if (!who || (who.first_name === undefined && who.last_name === undefined)) {
        const { data, error } = await db.from('commander_members').select('id, venue_id, first_name, last_name')
          .eq('id', memberId).eq('venue_id', Number(venueId)).maybeSingle();
        if (error) console.warn('[hostAlerts] member name lookup warning:', error.message || error);
        who = data || { id: memberId };
      }
      await raiseHostAlert(db, { venueId, member: { ...who, id: memberId }, earned, kind: 'tier_up', now });
    },
  });
}
