export const REWARD_TIERS = Object.freeze(['Standard', 'Gold', 'Platinum', 'VIP']);
export const STANDARD_MEMBERSHIP_PERIODS = Object.freeze(['daily', 'weekly', 'monthly', 'yearly']);
export const DEFAULT_REWARD_RULES = Object.freeze({
  enabled: true, points_per_hour: 10, gold_points: 100, platinum_points: 250, vip_points: 500,
  max_session_hours: 24,
});

export const REWARD_RULE_FIELDS = Object.freeze([
  { key: 'points_per_hour', label: 'Points Per Hour', max: 10000 },
  { key: 'gold_points', label: 'Gold Points', max: 1000000000 },
  { key: 'platinum_points', label: 'Platinum Points', max: 1000000000 },
  { key: 'vip_points', label: 'VIP Points', max: 1000000000 },
  // Optional on write so a page loaded before this rule existed still saves.
  { key: 'max_session_hours', label: 'Longest Sitting Counted (Hours)', max: 72, optional: true },
]);

// Matches the database's active-plan boundary. Names and slugs can use separators.
const REWARD_PLAN = /^(?:standard|gold|platinum|vip)(?:[\s_-]+(?:reward|rewards|member|membership|plan|pass|tier|status|perks|access|club|card|level))*$/i;

export function isEarnedRewardPlan({ tier, name } = {}) {
  return [tier, name].some((value) => typeof value === 'string' && REWARD_PLAN.test(value.trim()));
}

export function parseRewardRules(input) {
  if (typeof input?.enabled !== 'boolean') return null;
  const rules = { enabled: input.enabled };
  for (const { key, max, optional } of REWARD_RULE_FIELDS) {
    const value = input[key];
    if (optional && value === undefined) continue;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) return null;
    rules[key] = value;
  }
  if (rules.gold_points >= rules.platinum_points || rules.platinum_points >= rules.vip_points) return null;
  return rules;
}
