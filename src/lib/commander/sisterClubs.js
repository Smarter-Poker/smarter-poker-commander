/**
 * Sister-club reciprocity for Earned Venue Rewards (Phase 4, 2026-12-14).
 *
 * Two rooms link as sister clubs only when BOTH owners opt in: each room keeps
 * the other's venue id in desk_customization.reward_reciprocity.sister_venue_ids
 * (written through patchDeskKeyIfUnchanged by /api/commander/memberships/floor-host).
 * A one-sided entry is an invitation and changes nothing.
 *
 * For a mutual link, a member's earned tier at the sister room (matched by the
 * member's linked user_id, evaluated by the sister room's own
 * commander_member_play_rewards) is a MINIMUM tier here: it can raise the tier
 * shown and the perks applied, never lower them. The raised tier uses this
 * room's own label, colour and perks for that rank, capped at this room's tier
 * count. Nothing applies when this room's rewards program is off, when the
 * sister room's program is off, or when the member has no linked account.
 * The SQL evaluation itself is unchanged; the floor is applied after it.
 */
import { REWARD_TIER_CUSTOMIZATION_FIELDS, tierRank } from './venueRewards';

export const RECIPROCITY_KEY = 'reward_reciprocity';
export const MAX_SISTER_CLUBS = 10;
const CACHE_MS = 60 * 1000;
const MAX_IDS = 200;

const sisterCache = new Map();
const rulesCache = new Map();

export function __resetSisterCache() {
  sisterCache.clear();
  rulesCache.clear();
}

function posInt(v) {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The venue ids a room has opted in to, from its desk_customization. */
export function readSisterIds(desk) {
  const block = desk && typeof desk === 'object' ? desk[RECIPROCITY_KEY] : null;
  const list = block && typeof block === 'object' && Array.isArray(block.sister_venue_ids) ? block.sister_venue_ids : [];
  const out = [];
  for (const raw of list) {
    const id = posInt(raw);
    if (id && !out.includes(id)) out.push(id);
    if (out.length >= MAX_SISTER_CLUBS) break;
  }
  return out;
}

/**
 * Link status for every room either side has named.
 * linked: both opted in. waiting: we opted in, they have not. invited: they
 * opted in, we have not.
 */
export function sisterLinkStatuses(venueId, ownIds, invitingIds) {
  const me = posInt(venueId);
  const own = new Set((ownIds || []).map(posInt).filter((id) => id && id !== me));
  const inviting = new Set((invitingIds || []).map(posInt).filter((id) => id && id !== me));
  const rows = [];
  for (const id of own) rows.push({ venue_id: id, status: inviting.has(id) ? 'linked' : 'waiting' });
  for (const id of inviting) if (!own.has(id)) rows.push({ venue_id: id, status: 'invited' });
  return rows;
}

/** Venue ids linked to this room by BOTH owners (cached for a minute). */
export async function mutualSisterVenues(db, venueId, nowMs = Date.now()) {
  const me = posInt(venueId);
  if (!db || typeof db.from !== 'function' || !me) return [];
  const hit = sisterCache.get(me);
  if (hit && nowMs - hit.at < CACHE_MS) return hit.ids;
  let ids = [];
  try {
    const { data: own, error } = await db.from('commander_venue_settings')
      .select('venue_id, desk_customization').eq('venue_id', me).maybeSingle();
    const mine = !error ? readSisterIds(own?.desk_customization).filter((id) => id !== me) : [];
    if (mine.length) {
      const { data: theirs, error: theirErr } = await db.from('commander_venue_settings')
        .select('venue_id, desk_customization').in('venue_id', mine).limit(MAX_SISTER_CLUBS);
      if (!theirErr && Array.isArray(theirs)) {
        ids = theirs
          .filter((row) => mine.includes(posInt(row?.venue_id)) && readSisterIds(row?.desk_customization).includes(me))
          .map((row) => posInt(row.venue_id));
      }
    }
  } catch { ids = []; }
  sisterCache.set(me, { ids, at: nowMs });
  return ids;
}

/** This room's saved reward rules (cached for a minute), or null. */
export async function readRewardRules(db, venueId, nowMs = Date.now()) {
  const me = posInt(venueId);
  if (!db || typeof db.from !== 'function' || !me) return null;
  const hit = rulesCache.get(me);
  if (hit && nowMs - hit.at < CACHE_MS) return hit.rules;
  let rules = null;
  try {
    const { data, error } = await db.from('commander_venue_reward_rules').select('*').eq('venue_id', me).maybeSingle();
    if (!error && data && typeof data === 'object') rules = data;
  } catch { rules = null; }
  rulesCache.set(me, { rules, at: nowMs });
  return rules;
}

function tierCountOf(rules, earned) {
  const n = Number(rules?.tier_count ?? earned?.tier_count ?? 4);
  return Number.isInteger(n) ? Math.max(3, Math.min(5, n)) : 4;
}

/** This room's label, colour and perks for a tier rank (1-5). */
export function tierForRank(rules, rank) {
  const field = REWARD_TIER_CUSTOMIZATION_FIELDS.find((f) => f.rank === rank) || REWARD_TIER_CUSTOMIZATION_FIELDS[0];
  const r = rules && typeof rules === 'object' ? rules : {};
  return {
    tier: field.tier,
    tier_label: String(r[field.labelKey] || field.defaultLabel),
    tier_color: r[field.colorKey] || null,
    tier_perk: field.perkKey ? String(r[field.perkKey] || '') : '',
    comp_multiplier: field.compMultKey ? Number(r[field.compMultKey]) || 1 : 1,
    seat_fee_discount_pct: field.seatDiscKey ? Math.min(100, Math.max(0, Math.round(Number(r[field.seatDiscKey]) || 0))) : 0,
    priority_waitlist: field.priorityKey ? r[field.priorityKey] === true : false,
    points: field.pointsKey ? Number(r[field.pointsKey]) || 0 : 0,
  };
}

/**
 * Raise an evaluated rewards row to at least `rank` (capped at the room's tier
 * count), using the room's own tier fields. Never lowers a tier.
 */
export function raiseEarnedToRank(earned, rules, rank, sister = null) {
  if (!earned || typeof earned !== 'object') return earned;
  const count = tierCountOf(rules, earned);
  const target = Math.min(count, Math.max(1, Number(rank) || 1));
  if (target <= tierRank(earned.tier)) return earned;
  const t = tierForRank(rules, target);
  const out = {
    ...earned,
    tier: t.tier,
    tier_label: t.tier_label,
    tier_color: t.tier_color || earned.tier_color || null,
    tier_perk: t.tier_perk,
    comp_multiplier: t.comp_multiplier,
    seat_fee_discount_pct: t.seat_fee_discount_pct,
    priority_waitlist: t.priority_waitlist,
    sister_floor: sister ? { venue_id: sister.venue_id, venue_name: sister.venue_name || null, tier: t.tier } : null,
  };
  if (target >= count) {
    Object.assign(out, { next_tier: null, next_tier_label: null, next_tier_color: null, points_to_next: 0, hours_to_next: 0 });
  } else {
    const next = tierForRank(rules, target + 1);
    const points = Number(earned.points) || 0;
    const toNext = Math.max(0, next.points - points);
    const rate = (Number(rules?.points_per_hour) || 0) * (Number(earned.promo_multiplier) || 1);
    Object.assign(out, {
      next_tier: next.tier,
      next_tier_label: next.tier_label,
      next_tier_color: next.tier_color,
      points_to_next: toNext,
      hours_to_next: rate > 0 ? Math.round((toNext / rate) * 10) / 10 : 0,
    });
  }
  return out;
}

/**
 * Best earned rank at a mutual sister room for each local member, matched by
 * linked user_id. Returns Map<localMemberId, { rank, venue_id }>.
 * `members` is a list of { id, user_id } (user_id is read when missing).
 */
export async function sisterFloorsFor(db, venueId, members) {
  const floors = new Map();
  const me = posInt(venueId);
  const list = (Array.isArray(members) ? members : []).filter((m) => m && m.id).slice(0, MAX_IDS);
  if (!me || !list.length || !db || typeof db.rpc !== 'function') return floors;
  const sisters = await mutualSisterVenues(db, me);
  if (!sisters.length) return floors;
  try {
    const missing = list.filter((m) => m.user_id === undefined).map((m) => m.id);
    const userByMember = new Map(list.filter((m) => m.user_id).map((m) => [String(m.id), String(m.user_id)]));
    if (missing.length) {
      const { data, error } = await db.from('commander_members').select('id, user_id').eq('venue_id', me).in('id', missing).limit(MAX_IDS);
      if (error) return floors;
      for (const row of data || []) if (row?.user_id) userByMember.set(String(row.id), String(row.user_id));
    }
    const userIds = [...new Set(userByMember.values())];
    if (!userIds.length) return floors;
    const { data: twins, error: twinErr } = await db.from('commander_members')
      .select('id, venue_id, user_id').in('venue_id', sisters).in('user_id', userIds).limit(1000);
    if (twinErr || !Array.isArray(twins) || !twins.length) return floors;
    const byVenue = new Map();
    for (const t of twins) {
      const v = posInt(t?.venue_id);
      if (!v || !sisters.includes(v) || !t.user_id) continue;
      if (!byVenue.has(v)) byVenue.set(v, []);
      byVenue.get(v).push(t);
    }
    const bestByUser = new Map();
    await Promise.all([...byVenue.entries()].map(async ([v, rows]) => {
      const { data, error } = await db.rpc('commander_member_earned_tiers', { p_venue: v, p_members: rows.map((r) => r.id) });
      if (error || !data || typeof data !== 'object') return;
      for (const r of rows) {
        const ev = data[String(r.id)];
        if (!ev || ev.enabled !== true || ev.configured !== true) continue;
        const rank = tierRank(ev.tier);
        const prev = bestByUser.get(String(r.user_id));
        if (rank > 1 && (!prev || rank > prev.rank)) bestByUser.set(String(r.user_id), { rank, venue_id: v });
      }
    }));
    for (const [memberId, userId] of userByMember) {
      const best = bestByUser.get(userId);
      if (best) floors.set(memberId, best);
    }
  } catch { return new Map(); }
  return floors;
}

async function venueName(db, venueId) {
  try {
    const { data, error } = await db.from('poker_venues').select('id, name').eq('id', venueId).maybeSingle();
    return !error && data?.name ? String(data.name) : null;
  } catch { return null; }
}

/** Apply a sister room's tier as a minimum to one member's evaluated row. */
export async function applySisterTierFloor(db, venueId, memberId, earned, { userId } = {}) {
  if (!earned || typeof earned !== 'object' || earned.configured !== true || earned.enabled !== true) return earned;
  try {
    const floors = await sisterFloorsFor(db, venueId, [{ id: memberId, ...(userId !== undefined ? { user_id: userId } : {}) }]);
    const floor = floors.get(String(memberId));
    if (!floor || floor.rank <= tierRank(earned.tier)) return earned;
    const rules = await readRewardRules(db, venueId);
    if (!rules) return earned;
    const name = await venueName(db, floor.venue_id);
    return raiseEarnedToRank(earned, rules, floor.rank, { venue_id: floor.venue_id, venue_name: name });
  } catch {
    return earned;
  }
}

/**
 * commander_member_play_rewards with the sister-club minimum applied. Answers
 * like the RPC ({ data, error }) so a route can swap one for the other.
 */
export async function readMemberPlayRewards(db, venueId, memberId, opts = {}) {
  const { data, error } = await db.rpc('commander_member_play_rewards', { p_venue: Number(venueId), p_member: memberId });
  if (error || !data) return { data, error };
  const earned = Array.isArray(data) ? data[0] : data;
  if (!earned || typeof earned !== 'object') return { data, error };
  return { data: await applySisterTierFloor(db, venueId, memberId, earned, opts), error: null };
}
