/**
 * Member directory earned-tier tools (2026-12-14, Phase 4): the tier filter
 * choices, the CSV columns and the bulk bonus request, shared by
 * pages/commander/members.js and pages/api/memberships/member-tiers.js.
 */

export const BULK_BONUS_MAX_MEMBERS = 500;
export const BULK_BONUS_MAX_POINTS = 100000;
// Same gap commander_venue_rewards_summary and commander_members_by_earned_tier use.
export const ALMOST_NEXT_TIER_HOURS = 2;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIERS = [
  { tier: 'Standard', labelKey: 'standard_label', fallback: 'Standard', minCount: 1 },
  { tier: 'Gold', labelKey: 'gold_label', fallback: 'Gold', minCount: 2 },
  { tier: 'Platinum', labelKey: 'platinum_label', fallback: 'Platinum', minCount: 3 },
  { tier: 'VIP', labelKey: 'vip_label', fallback: 'VIP', minCount: 4 },
  { tier: 'Tier5', labelKey: 'tier5_label', fallback: 'Elite', minCount: 5 },
];

/** Filter choices: each configured tier by its own label, then Almost Next Tier. */
export function earnedTierFilterOptions(rules) {
  if (!rules) return [];
  const count = Math.max(3, Math.min(5, Number(rules.tier_count) || 4));
  return [
    ...TIERS.filter((t) => t.minCount <= count).map((t) => ({
      id: t.tier,
      label: String(rules[t.labelKey] || '').trim() || t.fallback,
    })),
    { id: 'almost_next', label: 'Almost Next Tier' },
  ];
}

export function tierLabelFor(rules, tier) {
  const def = TIERS.find((t) => t.tier === tier) || TIERS[0];
  return String(rules?.[def.labelKey] || '').trim() || def.fallback;
}

/** member_id -> { tier_label, points } from the member-tiers API rows. */
export function indexMemberTiers(rows) {
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.member_id) map.set(String(row.member_id), row);
  }
  return map;
}

/** The two CSV cells for one member; a member without tracked activity is Standard at 0. */
export function earnedTierCells(tierIndex, rules, memberId) {
  if (!rules) return ['', ''];
  const row = tierIndex?.get(String(memberId || ''));
  return [row?.tier_label || tierLabelFor(rules, 'Standard'), Number(row?.points || 0)];
}

/** Validates a bulk bonus request body. Returns { value } or { error }. */
export function parseBulkBonus(body) {
  const b = body && typeof body === 'object' ? body : {};
  const ids = Array.isArray(b.member_ids) ? [...new Set(b.member_ids.map((x) => String(x || '')))] : [];
  if (ids.length === 0) return { error: 'No Members Match These Filters' };
  if (ids.length > BULK_BONUS_MAX_MEMBERS) return { error: `Narrow The Filters To ${BULK_BONUS_MAX_MEMBERS} Members Or Fewer` };
  if (!ids.every((id) => UUID.test(id))) return { error: 'Invalid Member List' };
  const points = Number(b.points);
  if (!Number.isInteger(points) || points < 1 || points > BULK_BONUS_MAX_POINTS) {
    return { error: 'Bonus Points Must Be A Whole Number From 1 To 100,000' };
  }
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (!reason || reason.length > 240) return { error: 'A Reason Of Up To 240 Characters Is Required' };
  const operationId = String(b.operation_id || '');
  if (!UUID.test(operationId)) return { error: 'Invalid Request Key' };
  const filters = b.filters && typeof b.filters === 'object' && !Array.isArray(b.filters)
    ? Object.fromEntries(Object.entries(b.filters).slice(0, 12).map(([k, v]) => [String(k).slice(0, 40), String(v ?? '').slice(0, 80)]))
    : {};
  return { value: { memberIds: ids, points, reason, operationId, filters } };
}
