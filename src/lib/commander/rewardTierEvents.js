/**
 * Server-side helpers for Earned Venue Rewards tier-up milestone events
 * and authoritative structured perk resolution (comp_multiplier,
 * seat_fee_discount_pct, priority_waitlist).
 *
 * Non-stacking rule: when a member holds both an active paid membership plan
 * and an active earned rewards tier, Commander always applies the single
 * highest benefit (never multiplies or stacks discounts past 100%).
 */
import { isEarnedRewardPlan, tierRank } from './venueRewards';
import { isPendingKioskMembership } from './kioskMembership';
import { readGraceHours } from './membershipLifecycle';
import { applySisterTierFloor } from './sisterClubs';
import { emitMemberEvent } from './memberEvents';

/**
 * Authoritative active paid-membership check: a paid plan's perks (seat fee
 * discount, comp multiplier, priority waitlist) apply ONLY when the member's
 * paid membership is actively paid and unexpired (never for expired, inactive,
 * suspended, banned, or pending-kiosk-payment members).
 */
export function isActivePaidMembership(member, nowMs = Date.now()) {
  if (!member || typeof member !== 'object') return false;
  const tier = String(member.membership_tier || '').trim().toLowerCase();
  if (!tier || isEarnedRewardPlan({ tier })) return false;
  const status = String(member.membership_status || '').trim().toLowerCase();
  if (status !== 'active') return false;
  if (member.membership_active === false || isPendingKioskMembership(member)) return false;
  if (!member.membership_expires) return false;
  const expMs = Date.parse(member.membership_expires);
  if (!Number.isFinite(expMs) || expMs <= nowMs) return false;
  return true;
}

const GRACE_CACHE_MS = 60 * 1000;
const graceCache = new Map();
const MAX_GRACE_MS = 72 * 60 * 60 * 1000;

/** Venue grace hours (0/24/48/72) from desk_customization, cached for a minute. */
async function readVenueGraceHours(db, venueId, nowMs) {
  const key = String(venueId);
  const hit = graceCache.get(key);
  if (hit && nowMs - hit.at < GRACE_CACHE_MS) return hit.hours;
  let hours = 0;
  try {
    const { data, error } = await db.from('commander_venue_settings')
      .select('desk_customization').eq('venue_id', Number(venueId)).maybeSingle();
    if (!error) hours = readGraceHours(data?.desk_customization);
  } catch { /* fail closed: no grace */ }
  graceCache.set(key, { hours, at: nowMs });
  return hours;
}

/**
 * A paid membership that lapsed inside the venue's grace window keeps its
 * plan perks. Only an active status with a real expiry qualifies; the same
 * pending-payment and status rules as an unexpired membership still apply.
 */
export async function isInVenueGrace(db, venueId, member, nowMs = Date.now()) {
  const expMs = Date.parse(member?.membership_expires || '');
  if (!Number.isFinite(expMs) || expMs > nowMs || nowMs - expMs >= MAX_GRACE_MS) return false;
  // Only a member who would qualify inside the widest window costs a settings read.
  if (!isActivePaidMembership({ ...member, membership_expires: new Date(expMs + MAX_GRACE_MS).toISOString() }, nowMs)) return false;
  const hours = await readVenueGraceHours(db, venueId, nowMs);
  if (!hours) return false;
  const shifted = { ...member, membership_expires: new Date(expMs + hours * 3600 * 1000).toISOString() };
  return isActivePaidMembership(shifted, nowMs);
}

export function __resetGraceCache() { graceCache.clear(); }

const TIER_BY_RANK = { 1: 'Standard', 2: 'Gold', 3: 'Platinum', 4: 'VIP', 5: 'Tier5' };
const RECENT_MILESTONE_MS = 7 * 24 * 60 * 60 * 1000;
const ANNOUNCE_WINDOW_MS = 10 * 60 * 1000;

/**
 * Record a deduplicated tier-up milestone when a member reaches a tier above
 * Standard under an enabled venue rewards program, and return the newest
 * unacknowledged milestone within the last 7 days (or null).
 */
export async function syncMemberTierMilestone(db, { venueId, memberId, earned, onRecorded = null } = {}) {
  if (!db || !venueId || !memberId || !earned || typeof earned !== 'object') return null;
  if (earned.configured !== true || earned.enabled !== true) return null;

  const rank = tierRank(earned.tier);
  if (rank <= 1) return null;
  const bucket = String(earned.cadence_bucket || 'lifetime');
  try {
    const prevTier = TIER_BY_RANK[rank - 1] || 'Standard';
    const upsert = db
      .from('commander_reward_tier_events')
      .upsert(
        {
          venue_id: Number(venueId),
          member_id: memberId,
          previous_tier: prevTier,
          new_tier: earned.tier,
          new_tier_label: String(earned.tier_label || earned.tier),
          points_at_event: Math.max(0, Math.round(Number(earned.points) || 0)),
          cadence_bucket: bucket,
        },
        { onConflict: 'venue_id,member_id,new_tier,cadence_bucket', ignoreDuplicates: true }
      );
    // With ignoreDuplicates, the returned rows are only the ones this call inserted.
    const wantsRows = typeof onRecorded === 'function' && upsert && typeof upsert.select === 'function';
    const { data: insertedRows, error: upsertErr } = await (wantsRows ? upsert.select('id') : upsert);
    if (upsertErr) {
      console.warn('[rewardTierEvents] upsert warning:', upsertErr.message || upsertErr);
    } else if (wantsRows && Array.isArray(insertedRows) && insertedRows.length > 0) {
      try { await onRecorded(insertedRows[0]); } catch (hookErr) {
        console.warn('[rewardTierEvents] milestone hook warning:', hookErr?.message || hookErr);
      }
    }

    const cutoffIso = new Date(Date.now() - RECENT_MILESTONE_MS).toISOString();
    const { data: events, error: readErr } = await db
      .from('commander_reward_tier_events')
      .select('id, previous_tier, new_tier, new_tier_label, points_at_event, cadence_bucket, acknowledged_at, created_at')
      .eq('venue_id', Number(venueId))
      .eq('member_id', memberId)
      .eq('new_tier', earned.tier)
      .eq('cadence_bucket', bucket)
      .is('acknowledged_at', null)
      .gte('created_at', cutoffIso)
      .order('created_at', { ascending: false })
      .limit(1);

    if (readErr) {
      console.warn('[rewardTierEvents] read warning:', readErr.message || readErr);
      return null;
    }
    const latest = Array.isArray(events) && events.length > 0 ? events[0] : null;
    // A milestone recorded in the last few minutes is announced on the member
    // event stream once (its id is the dedupe key); older ones were announced
    // when they were recorded.
    if (latest?.id && Date.now() - Date.parse(latest.created_at) < ANNOUNCE_WINDOW_MS) {
      await emitMemberEvent(db, {
        venueId, type: 'member.tier_upgraded', memberId, subjectId: latest.id,
        dedupeKey: `member.tier_upgraded:earned:${latest.id}`,
        payload: {
          source: 'earned', previous_tier: latest.previous_tier, new_tier: latest.new_tier,
          new_tier_label: latest.new_tier_label, points: latest.points_at_event, cadence_bucket: latest.cadence_bucket,
        },
      });
    }
    return latest;
  } catch (err) {
    console.warn('[rewardTierEvents] sync warning:', err?.message || err);
    return null;
  }
}

/**
 * Resolve the effective structured perks for a club member at a venue by
 * comparing their active paid plan perks with their enabled earned rewards
 * tier perks (non-stacking: takes the highest multiplier, highest discount,
 * and boolean OR for priority waitlist).
 */
export async function resolveEffectiveMemberPerks(
  db,
  { venueId, memberId, member = null, membershipTier = null, nowMs = Date.now() } = {}
) {
  const result = {
    comp_multiplier: 1,
    seat_fee_discount_pct: 0,
    priority_waitlist: false,
    earned_rewards: null,
    paid_plan: null,
    sources: {
      comp_multiplier: null,
      seat_fee_discount_pct: null,
      priority_waitlist: null,
    },
  };
  if (!db || !venueId || !memberId) return result;
  void membershipTier;

  // 1. Earned venue rewards tier perks (only when configured & enabled).
  if (typeof db.rpc === 'function') {
    try {
      const { data: rewardRow, error: rewardErr } = await db.rpc('commander_member_play_rewards', {
        p_venue: Number(venueId),
        p_member: memberId,
      });
      if (!rewardErr && rewardRow) {
        const evaluated = Array.isArray(rewardRow) ? rewardRow[0] : rewardRow;
        // Sister-club reciprocity: a linked room's earned tier is a minimum here.
        const earned = evaluated && typeof evaluated === 'object'
          ? await applySisterTierFloor(db, venueId, memberId, evaluated, member && member.user_id !== undefined ? { userId: member.user_id } : {})
          : evaluated;
        if (earned && typeof earned === 'object') {
          result.earned_rewards = earned;
          if (earned.configured !== false && earned.enabled !== false) {
            const mult = Number(earned.comp_multiplier);
            if (Number.isFinite(mult) && mult > result.comp_multiplier) {
              result.comp_multiplier = Math.round(mult * 100) / 100;
              result.sources.comp_multiplier = `earned:${earned.tier_label || earned.tier}`;
            }
            const disc = Number(earned.seat_fee_discount_pct);
            if (Number.isFinite(disc) && disc > result.seat_fee_discount_pct) {
              result.seat_fee_discount_pct = Math.min(100, Math.max(0, Math.round(disc)));
              result.sources.seat_fee_discount_pct = `earned:${earned.tier_label || earned.tier}`;
            }
            if (earned.priority_waitlist === true) {
              result.priority_waitlist = true;
              result.sources.priority_waitlist = `earned:${earned.tier_label || earned.tier}`;
            }
          }
        }
      }
    } catch { /* non-fatal: fall back to paid plan / defaults */ }
  }

  // 2. Active, unexpired paid membership plan perks (fail closed if status/expiry unavailable).
  let authoritativeMember = null;
  if (
    member && typeof member === 'object'
    && member.membership_tier !== undefined
    && member.membership_status !== undefined
    && member.membership_expires !== undefined
  ) {
    authoritativeMember = member;
  } else if (typeof db.from === 'function') {
    try {
      const { data: memberRow, error: memberErr } = await db
        .from('commander_members')
        .select('id, venue_id, membership_tier, membership_status, membership_active, membership_expires, notes')
        .eq('id', memberId)
        .eq('venue_id', Number(venueId))
        .maybeSingle();
      if (!memberErr && memberRow && typeof memberRow === 'object') {
        authoritativeMember = memberRow;
      }
    } catch { /* fail closed: do not grant paid plan perks when member status cannot be verified */ }
  }

  let paidActive = isActivePaidMembership(authoritativeMember, nowMs);
  if (!paidActive && authoritativeMember && typeof db.from === 'function') {
    paidActive = await isInVenueGrace(db, venueId, authoritativeMember, nowMs);
    if (paidActive) result.in_grace_period = true;
  }

  if (paidActive && typeof db.from === 'function') {
    const paidTier = String(authoritativeMember.membership_tier).trim().toLowerCase();
    try {
      const { data: plan, error: planErr } = await db
        .from('commander_membership_plans')
        .select('id, tier, name, comp_multiplier, seat_fee_discount_pct, priority_waitlist, is_active')
        .eq('venue_id', Number(venueId))
        .eq('tier', paidTier)
        .eq('is_active', true)
        .maybeSingle();
      if (!planErr && plan) {
        result.paid_plan = plan;
        const mult = Number(plan.comp_multiplier);
        if (Number.isFinite(mult) && mult > result.comp_multiplier) {
          result.comp_multiplier = Math.round(mult * 100) / 100;
          result.sources.comp_multiplier = `plan:${plan.name || plan.tier}`;
        }
        const disc = Number(plan.seat_fee_discount_pct);
        if (Number.isFinite(disc) && disc > result.seat_fee_discount_pct) {
          result.seat_fee_discount_pct = Math.min(100, Math.max(0, Math.round(disc)));
          result.sources.seat_fee_discount_pct = `plan:${plan.name || plan.tier}`;
        }
        if (plan.priority_waitlist === true && !result.priority_waitlist) {
          result.priority_waitlist = true;
          result.sources.priority_waitlist = `plan:${plan.name || plan.tier}`;
        }
      }
    } catch { /* non-fatal */ }
  }

  return result;
}
