/**
 * Automated member texts (2026-12-14, Phase 5 of Membership Plans & Earned
 * Rewards): "almost next tier", tier-up congratulations and membership
 * expiring reminders (7, 3 and 1 days before, and once inside the grace
 * window).
 *
 * Every text has to pass, in this order:
 *   1. the room switched member texts on (off by default, managers only) and
 *      the kind of text is on;
 *   2. it is not the room's quiet hours (21:00 to 10:00 room time by default);
 *   3. the member has a phone;
 *   4. the Responsible Gaming guard says the member may be encouraged
 *      (rgSuppression.js, fails closed);
 *   5. for reward texts, a linked account has not turned promotions off;
 *   6. the per-member claim in commander_member_message_claim: the same text
 *      is never sent twice (dedupe key) and no member gets two texts inside
 *      the room's cooldown;
 *   7. the shared SMS guard (memberInviteSms.sendMemberMessageSms): STOP
 *      replies, carrier suppression, the room's SMS switch, destination checks
 *      and rate limits.
 * At most one text per member per run, the most urgent first.
 *
 * Called by pages/api/internal/member-messages.js (hub relay ticket, Open Claw).
 */
import { readAllPages } from './pagedRead';
import { venueTimeZone } from './businessDate';
import { readGraceHours } from './membershipLifecycle';
import { isEarnedRewardPlan } from './venueRewards';
import { syncMemberTierMilestone } from './rewardTierEvents';
import { checkRgSuppression } from './rgSuppression';
import { sendMemberMessageSms } from './memberInviteSms';
import { sendWebPushToPlayer } from './webPushSender';
import { emitMemberEvent } from './memberEvents';

import {
  RELAY_PURPOSE_MEMBER_MESSAGES, MEMBER_MESSAGE_KINDS, DEFAULT_MEMBER_MESSAGE_SETTINGS,
  readMemberMessageSettings, normalizeMemberMessageSettings,
} from './memberMessageSettings';

export {
  RELAY_PURPOSE_MEMBER_MESSAGES, MEMBER_MESSAGE_KINDS, DEFAULT_MEMBER_MESSAGE_SETTINGS,
  readMemberMessageSettings, normalizeMemberMessageSettings,
};

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const RECENT_PLAY_MS = 48 * HOUR_MS;
const TIER_UP_FRESH_MS = 72 * HOUR_MS;
const MAX_SENDS_PER_ROOM_RUN = 50;
const MAX_CANDIDATES = 2000;
const RETRYABLE = new Set([
  'suppression_check_failed', 'preferences_check_failed', 'sms_unconfigured', 'rate_limit_unavailable',
  'sms_rate_limited', 'sms_send_failed', 'sms_network_error',
]);

/** The room's local hour (0..23) at `nowMs`. */
export function localHour(timeZone, nowMs = Date.now()) {
  try {
    const h = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(new Date(nowMs));
    const n = Number(h);
    return Number.isInteger(n) ? n % 24 : null;
  } catch {
    return null;
  }
}

/** True inside quiet hours. start == end means no quiet hours. An unknown hour is quiet. */
export function isQuietHour(hour, start, end) {
  if (hour === null || hour === undefined || !Number.isInteger(hour)) return true;
  if (start === end) return false;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

/** Which expiry reminder is due now, or null. */
export function expiryStage(expiresAt, graceHours = 0, nowMs = Date.now()) {
  const exp = Date.parse(expiresAt || '');
  if (!Number.isFinite(exp)) return null;
  if (exp <= nowMs) {
    return graceHours > 0 && exp + graceHours * HOUR_MS > nowMs ? 'expiry_grace' : null;
  }
  const days = (exp - nowMs) / DAY_MS;
  if (days <= 1) return 'expiry_1';
  if (days <= 3) return 'expiry_3';
  if (days <= 7) return 'expiry_7';
  return null;
}

const cleanName = (v, max = 40) => String(v || '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function shortDate(ms, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(new Date(ms));
  } catch {
    const d = new Date(ms);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  }
}

const STOP = 'Reply STOP To Opt Out.';

/** The text for one message. Plain sentences, no emoji, under 320 characters. */
export function buildMemberMessageBody(kind, { venueName, timeZone = 'America/Chicago', tierLabel, nextTierLabel, hoursToNext, planName, expiresAt, graceHours = 0 } = {}) {
  const room = cleanName(venueName) || 'Your Poker Room';
  const plan = cleanName(planName, 32) || 'membership';
  const exp = Date.parse(expiresAt || '');
  switch (kind) {
    case 'almost_next_tier': {
      const h = Math.max(0.5, Math.ceil(Number(hoursToNext || 0) * 2) / 2);
      return `${room}: you are about ${h} ${h === 1 ? 'hour' : 'hours'} of play from ${cleanName(nextTierLabel, 32) || 'the next tier'}. ${STOP}`;
    }
    case 'tier_up':
      return `${room}: congratulations, you reached ${cleanName(tierLabel, 32) || 'a new tier'}. ${STOP}`;
    case 'expiry_7':
    case 'expiry_3':
      return `${room}: your ${plan} plan ends ${Number.isFinite(exp) ? shortDate(exp, timeZone) : 'soon'}. Renew at the front desk to keep your perks. ${STOP}`;
    case 'expiry_1':
      return `${room}: your ${plan} plan ends within a day. Renew at the front desk to keep your perks. ${STOP}`;
    case 'expiry_grace': {
      const until = Number.isFinite(exp) ? shortDate(exp + graceHours * HOUR_MS, timeZone) : 'soon';
      return `${room}: your ${plan} plan has ended. Your perks stay on until ${until} if you renew at the front desk. ${STOP}`;
    }
    default:
      return '';
  }
}

/** Build the ordered list of messages due for one member. Pure. */
export function messagesDueForMember({ member, settings, earned = null, tierEvents = [], graceHours = 0, nowMs = Date.now() }) {
  const due = [];
  if (settings.tier_up) {
    const fresh = (tierEvents || []).filter((e) => e && e.id && Date.parse(e.created_at || '') > nowMs - TIER_UP_FRESH_MS);
    fresh.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    if (fresh[0]) due.push({ kind: 'tier_up', key: `tier_up:${fresh[0].id}`, tierLabel: fresh[0].new_tier_label || fresh[0].new_tier });
  }
  if (settings.expiring && member?.membership_tier && !isEarnedRewardPlan({ tier: member.membership_tier })
    && String(member.membership_status || '').toLowerCase() === 'active') {
    const stage = expiryStage(member.membership_expires, graceHours, nowMs);
    if (stage) due.push({ kind: stage, key: `${stage}:${new Date(Date.parse(member.membership_expires)).toISOString()}` });
  }
  if (settings.almost_next_tier && earned && earned.configured !== false && earned.enabled !== false && earned.next_tier) {
    const h = Number(earned.hours_to_next);
    if (Number.isFinite(h) && h > 0 && h <= settings.near_tier_hours) {
      due.push({
        kind: 'almost_next_tier',
        key: `almost_next_tier:${earned.next_tier}:${earned.cadence_bucket || 'lifetime'}`,
        nextTierLabel: earned.next_tier_label || earned.next_tier,
        hoursToNext: h,
      });
    }
  }
  const rank = (k) => MEMBER_MESSAGE_KINDS.indexOf(k);
  return due.sort((a, b) => rank(a.kind) - rank(b.kind));
}

async function promotionsOptedOut(sb, venueId, userId) {
  if (!userId) return false;
  const { data, error } = await sb.from('commander_player_preferences')
    .select('notification_preferences')
    .eq('player_id', userId)
    .or(`venue_id.eq.${Number(venueId)},venue_id.is.null`)
    .limit(10);
  if (error) throw error;
  return (data || []).some((r) => {
    const np = r?.notification_preferences;
    return np && typeof np === 'object' && (np.promotions === false || np.promotions_enabled === false || np.mute_all === true);
  });
}

async function readRecentPlayers(sb, venueId, nowMs) {
  const since = new Date(nowMs - RECENT_PLAY_MS).toISOString();
  const { rows } = await readAllPages(() => sb.from('commander_table_sessions')
    .select('id, member_id')
    .eq('venue_id', venueId)
    .gte('ended_at', since)
    .not('member_id', 'is', null), { maxRows: 20000 });
  return [...new Set(rows.map((r) => r.member_id).filter(Boolean).map(String))];
}

const MEMBER_COLUMNS = 'id, venue_id, user_id, first_name, phone, membership_status, membership_tier, membership_expires, notes';

async function readMembersByIds(sb, venueId, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data, error } = await sb.from('commander_members').select(MEMBER_COLUMNS)
      .eq('venue_id', venueId).in('id', chunk).limit(200);
    if (error) throw error;
    out.push(...(data || []));
  }
  return out;
}

async function readExpiringMembers(sb, venueId, graceHours, nowMs) {
  const from = new Date(nowMs - Math.max(0, graceHours) * HOUR_MS).toISOString();
  const until = new Date(nowMs + 7 * DAY_MS).toISOString();
  const { rows } = await readAllPages(() => sb.from('commander_members').select(MEMBER_COLUMNS)
    .eq('venue_id', venueId).eq('membership_status', 'active')
    .gte('membership_expires', from).lte('membership_expires', until), { maxRows: 5000 });
  return rows;
}

async function readPlanNames(sb, venueId) {
  const { data, error } = await sb.from('commander_membership_plans').select('tier, name')
    .eq('venue_id', venueId).eq('is_active', true).limit(200);
  if (error) return {};
  const names = {};
  for (const p of data || []) if (p?.tier && !names[p.tier]) names[p.tier] = p.name;
  return names;
}

/**
 * Run one room. `send` and `claim` are injectable for tests.
 * @returns {Promise<object>} a summary with counts, never member details.
 */
export async function runRoomMemberMessages(sb, { venue, settingsRow, nowMs = Date.now(), dry = false, send = sendMemberMessageSms, push = sendWebPushToPlayer } = {}) {
  const summary = { venue_id: venue.id, considered: 0, sent: 0, skipped: {}, skipped_room: null };
  const bump = (reason) => { summary.skipped[reason] = (summary.skipped[reason] || 0) + 1; };
  const settings = readMemberMessageSettings(settingsRow?.desk_customization);
  if (!settings.enabled) { summary.skipped_room = 'switched_off'; return summary; }
  if (!settings.almost_next_tier && !settings.tier_up && !settings.expiring) { summary.skipped_room = 'no_kinds_on'; return summary; }
  const timeZone = venueTimeZone(venue);
  if (isQuietHour(localHour(timeZone, nowMs), settings.quiet_start, settings.quiet_end)) { summary.skipped_room = 'quiet_hours'; return summary; }
  const graceHours = readGraceHours(settingsRow?.desk_customization);

  const byId = new Map();
  if (settings.tier_up || settings.almost_next_tier) {
    const ids = (await readRecentPlayers(sb, venue.id, nowMs)).slice(0, MAX_CANDIDATES);
    for (const m of await readMembersByIds(sb, venue.id, ids)) byId.set(String(m.id), { member: m, played: true });
  }
  if (settings.expiring) {
    for (const m of await readExpiringMembers(sb, venue.id, graceHours, nowMs)) {
      const k = String(m.id);
      byId.set(k, { member: m, played: byId.get(k)?.played || false });
    }
  }
  const planNames = settings.expiring ? await readPlanNames(sb, venue.id) : {};

  for (const { member, played } of byId.values()) {
    if (summary.sent >= MAX_SENDS_PER_ROOM_RUN) { bump('room_cap'); continue; }
    summary.considered += 1;
    const hasPhone = Boolean(String(member.phone || '').replace(/\D/g, ''));
    const hasUser = Boolean(member.user_id);
    if (!hasPhone && !hasUser) { bump('no_phone'); continue; }

    let earned = null;
    let tierEvents = [];
    if (played && (settings.tier_up || settings.almost_next_tier)) {
      const { data, error } = await sb.rpc('commander_member_play_rewards', { p_venue: venue.id, p_member: member.id });
      if (error) { bump('rewards_unavailable'); continue; }
      earned = Array.isArray(data) ? data[0] : data;
      if (settings.tier_up && earned && earned.configured === true && earned.enabled === true) {
        if (!dry) await syncMemberTierMilestone(sb, { venueId: venue.id, memberId: member.id, earned });
        const { data: ev, error: evErr } = await sb.from('commander_reward_tier_events')
          .select('id, new_tier, new_tier_label, created_at')
          .eq('venue_id', venue.id).eq('member_id', member.id)
          .gte('created_at', new Date(nowMs - TIER_UP_FRESH_MS).toISOString())
          .order('created_at', { ascending: false }).limit(5);
        if (!evErr) tierEvents = ev || [];
      }
    }

    const due = messagesDueForMember({ member, settings, earned, tierEvents, graceHours, nowMs });
    if (!due.length) { bump('nothing_due'); continue; }

    const rg = await checkRgSuppression(sb, { venueId: venue.id, memberId: member.id, member, nowMs });
    if (rg.suppressed) { bump('rg_suppressed'); continue; }

    let rewardOptOut = null;
    let done = false;
    for (const msg of due) {
      if (done) break;
      if (msg.kind === 'tier_up' || msg.kind === 'almost_next_tier') {
        if (rewardOptOut === null) {
          try { rewardOptOut = await promotionsOptedOut(sb, venue.id, member.user_id); } catch { rewardOptOut = true; }
        }
        if (rewardOptOut) { bump('promotions_opted_out'); continue; }
      }
      if (dry) { bump(`due_${msg.kind}`); done = true; break; }

      const { data: claim, error: claimErr } = await sb.rpc('commander_member_message_claim', {
        p_venue: venue.id, p_member: member.id, p_kind: msg.kind, p_dedupe_key: msg.key, p_cooldown_hours: settings.cooldown_hours,
      });
      if (claimErr) { bump('claim_unavailable'); done = true; break; }
      if (!claim?.claimed) {
        if (claim?.reason === 'duplicate') continue;
        bump(claim?.reason || 'cooldown');
        done = true;
        break;
      }
      const body = buildMemberMessageBody(msg.kind, {
        venueName: venue.name, timeZone, tierLabel: msg.tierLabel, nextTierLabel: msg.nextTierLabel,
        hoursToNext: msg.hoursToNext, planName: planNames[member.membership_tier] || member.membership_tier,
        expiresAt: member.membership_expires, graceHours,
      });
      if (msg.kind === 'expiry_grace') {
        try {
          await emitMemberEvent(sb, {
            venueId: venue.id,
            type: 'membership.expired',
            memberId: member.id,
            subjectId: member.id,
            dedupeKey: `membership.expired:${member.id}:${member.membership_expires || ''}`,
            payload: { membership_tier: member.membership_tier || null, membership_expires: member.membership_expires || null },
          });
        } catch { /* non-fatal */ }
      }
      let result = null;
      if (hasUser && typeof push === 'function') {
        try {
          const pushRes = await push(sb, {
            playerId: member.user_id,
            venueId: venue.id,
            title: cleanName(venue.name) || 'Club Commander',
            body: body.replace(/\s*Reply STOP To Opt Out\.?$/i, ''),
            url: `https://commander.smarter.poker/commander/rewards/${venue.id}`,
            tag: `member_msg:${msg.kind}`,
          });
          if (pushRes && Number(pushRes.sent || 0) > 0) {
            result = { sent: true, channel: 'push' };
          }
        } catch { /* fall back to SMS cleanly */ }
      }
      if (!result) {
        result = hasPhone
          ? await send({ supabase: sb, venueId: venue.id, phone: member.phone, userId: member.user_id || null, body })
          : { sent: false, reason: 'no_phone' };
      }
      const status = result?.sent ? 'sent' : RETRYABLE.has(result?.reason) ? 'retry' : 'skipped';
      const { error: finErr } = await sb.from('commander_member_message_log')
        .update({ status, reason: result?.sent ? null : String(result?.reason || 'unknown').slice(0, 80), sent_at: result?.sent ? new Date(nowMs).toISOString() : null })
        .eq('id', claim.id);
      if (finErr) console.warn('[memberMessages] log update failed:', finErr.code || 'unknown');
      if (result?.sent) summary.sent += 1;
      else bump(String(result?.reason || 'send_failed'));
      done = true;
    }
  }
  return summary;
}

/** Every room with member texts switched on (or one room). */
export async function runMemberMessages(sb, { venueId = null, dry = false, nowMs = Date.now(), send } = {}) {
  const { rows: settingsRows } = await readAllPages(() => {
    let q = sb.from('commander_venue_settings').select('venue_id, desk_customization');
    if (venueId) q = q.eq('venue_id', venueId);
    return q;
  }, { keyColumn: 'venue_id', maxRows: 10000 });
  const enabledRows = settingsRows.filter((r) => readMemberMessageSettings(r?.desk_customization).enabled);
  const rooms = [];
  if (!enabledRows.length) return { rooms, sent: 0, failed: 0 };
  const ids = enabledRows.map((r) => r.venue_id);
  const { data: venues, error } = await sb.from('poker_venues').select('id, name, timezone, state, commander_enabled')
    .in('id', ids).limit(1000);
  if (error) throw error;
  const venueById = new Map((venues || []).map((v) => [String(v.id), v]));
  let failed = 0;
  for (const row of enabledRows) {
    const venue = venueById.get(String(row.venue_id));
    if (!venue || venue.commander_enabled === false) continue;
    try {
      rooms.push(await runRoomMemberMessages(sb, { venue, settingsRow: row, nowMs, dry, send }));
    } catch (err) {
      failed += 1;
      console.warn('[memberMessages] room run failed:', row.venue_id, err?.code || err?.message || 'unknown');
      rooms.push({ venue_id: row.venue_id, considered: 0, sent: 0, skipped: {}, skipped_room: 'error' });
    }
  }
  return { rooms, sent: rooms.reduce((n, r) => n + r.sent, 0), failed };
}
