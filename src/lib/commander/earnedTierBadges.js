/**
 * Earned-tier badges for the Waitlist Desk and the table tablets (Phase 4,
 * 2026-12-14). One call resolves every row on a screen: one members read, one
 * commander_member_earned_tiers call and, for sister clubs, one per linked
 * room. Answers { enabled: false } when the room's rewards program is off, so
 * the screens render nothing. Only tiers above the base tier get a badge.
 */
import { tierRank } from './venueRewards';
import { normalizeSdColor } from './sdPaletteRuntime';
import { readRewardRules, sisterFloorsFor, tierForRank } from './sisterClubs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_BADGE_IDS = 120;
const MEMO_MS = 20 * 1000;
const memo = new Map();

export function __resetBadgeMemo() { memo.clear(); }

/** Clean a list of uuids from a query string or array. */
export function cleanIds(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const out = [];
  for (const v of list) {
    const s = String(v || '').trim();
    if (UUID_RE.test(s) && !out.includes(s.toLowerCase())) out.push(s.toLowerCase());
    if (out.length >= MAX_BADGE_IDS) break;
  }
  return out;
}

function tierCount(rules) {
  const n = Number(rules?.tier_count);
  return Number.isInteger(n) ? Math.max(3, Math.min(5, n)) : 4;
}

function badgeFor(rules, rank, fromSister) {
  const t = tierForRank(rules, Math.min(tierCount(rules), rank));
  return {
    tier: t.tier,
    label: t.tier_label,
    color: normalizeSdColor(t.tier_color || '', '#1054AE'),
    ...(fromSister ? { sister: true } : {}),
  };
}

/**
 * @returns {Promise<{ enabled: boolean, by_member: object, by_user: object }>}
 */
export async function resolveEarnedTierBadges(db, venueId, { memberIds = [], userIds = [] } = {}, nowMs = Date.now()) {
  const empty = { enabled: false, by_member: {}, by_user: {} };
  const vid = Number(venueId);
  if (!db || !Number.isSafeInteger(vid) || vid <= 0) return empty;
  const mids = cleanIds(memberIds);
  const uids = cleanIds(userIds);
  const rules = await readRewardRules(db, vid, nowMs);
  if (!rules || rules.enabled !== true) return empty;
  if (!mids.length && !uids.length) return { enabled: true, by_member: {}, by_user: {} };

  const key = `${vid}|${mids.slice().sort().join(',')}|${uids.slice().sort().join(',')}`;
  const hit = memo.get(key);
  if (hit && nowMs - hit.at < MEMO_MS) return hit.value;

  const reads = [];
  if (mids.length) reads.push(db.from('commander_members').select('id, user_id').eq('venue_id', vid).in('id', mids).limit(MAX_BADGE_IDS));
  if (uids.length) reads.push(db.from('commander_members').select('id, user_id').eq('venue_id', vid).in('user_id', uids).limit(MAX_BADGE_IDS));
  const results = await Promise.all(reads);
  const members = new Map();
  for (const r of results) {
    if (r.error) throw r.error;
    for (const row of r.data || []) if (row?.id) members.set(String(row.id), row);
  }
  const value = { enabled: true, by_member: {}, by_user: {} };
  if (members.size) {
    const [tiersRes, floors] = await Promise.all([
      db.rpc('commander_member_earned_tiers', { p_venue: vid, p_members: [...members.keys()] }),
      sisterFloorsFor(db, vid, [...members.values()].map((m) => ({ id: m.id, user_id: m.user_id || null }))),
    ]);
    if (tiersRes.error) throw tiersRes.error;
    const tiers = tiersRes.data && typeof tiersRes.data === 'object' ? tiersRes.data : {};
    for (const [id, m] of members) {
      const own = tiers[id] && tiers[id].enabled === true ? tierRank(tiers[id].tier) : 1;
      const floor = floors.get(id)?.rank || 0;
      const rank = Math.max(own, floor);
      if (rank <= 1) continue;
      const badge = badgeFor(rules, rank, floor > own);
      value.by_member[id] = badge;
      if (m.user_id) value.by_user[String(m.user_id).toLowerCase()] = badge;
    }
  }
  memo.set(key, { value, at: nowMs });
  if (memo.size > 500) memo.delete(memo.keys().next().value);
  return value;
}
