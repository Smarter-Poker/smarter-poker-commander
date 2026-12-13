export const REWARD_TIERS = Object.freeze(['Standard', 'Gold', 'Platinum', 'VIP']);
export const STANDARD_MEMBERSHIP_PERIODS = Object.freeze(['daily', 'weekly', 'monthly', 'yearly']);

export const DEFAULT_REWARD_RULES = Object.freeze({
  enabled: false,
  template_key: 'classic_club',
  program_name: 'Earned Venue Rewards',
  points_per_hour: 10,
  gold_points: 100,
  platinum_points: 250,
  vip_points: 500,
  max_session_hours: 24,
  standard_label: 'Standard',
  gold_label: 'Gold',
  platinum_label: 'Platinum',
  vip_label: 'VIP',
  standard_perk: '',
  gold_perk: '',
  platinum_perk: '',
  vip_perk: '',
});

export const REWARD_RULE_FIELDS = Object.freeze([
  { key: 'points_per_hour', label: 'Points Per Hour', max: 10000 },
  { key: 'gold_points', label: 'Gold Points', max: 1000000000 },
  { key: 'platinum_points', label: 'Platinum Points', max: 1000000000 },
  { key: 'vip_points', label: 'VIP Points', max: 1000000000 },
  // Optional on write so a page loaded before this rule existed still saves.
  { key: 'max_session_hours', label: 'Longest Sitting Counted (Hours)', max: 72, optional: true },
]);

export const REWARD_TIER_CUSTOMIZATION_FIELDS = Object.freeze([
  { tier: 'Standard', labelKey: 'standard_label', perkKey: 'standard_perk', pointsKey: null, defaultLabel: 'Standard' },
  { tier: 'Gold', labelKey: 'gold_label', perkKey: 'gold_perk', pointsKey: 'gold_points', defaultLabel: 'Gold' },
  { tier: 'Platinum', labelKey: 'platinum_label', perkKey: 'platinum_perk', pointsKey: 'platinum_points', defaultLabel: 'Platinum' },
  { tier: 'VIP', labelKey: 'vip_label', perkKey: 'vip_perk', pointsKey: 'vip_points', defaultLabel: 'VIP' },
]);

export const REWARD_TEMPLATES = Object.freeze([
  Object.freeze({
    key: 'classic_club',
    title: 'Classic Poker Room',
    subtitle: 'Balanced Hourly Loyalty For Traditional Card Rooms',
    rules: Object.freeze({
      enabled: true,
      template_key: 'classic_club',
      program_name: 'Classic Club Rewards',
      points_per_hour: 10,
      gold_points: 100,
      platinum_points: 250,
      vip_points: 500,
      max_session_hours: 24,
      standard_label: 'Standard',
      gold_label: 'Gold',
      platinum_label: 'Platinum',
      vip_label: 'VIP',
      standard_perk: 'Member Check-In And Hourly Point Tracking',
      gold_perk: 'Priority Waitlist Call-Ahead',
      platinum_perk: '1.5x Comp Rate And Free Non-Alcoholic Drinks',
      vip_perk: '2x Comp Rate, Reserved Seating, And Free Parking',
    }),
  }),
  Object.freeze({
    key: 'fast_track',
    title: 'Fast-Track Casual',
    subtitle: 'Quick Tier Unlocks For Weekend And Neighborhood Players',
    rules: Object.freeze({
      enabled: true,
      template_key: 'fast_track',
      program_name: 'Fast-Track Player Rewards',
      points_per_hour: 15,
      gold_points: 60,
      platinum_points: 150,
      vip_points: 300,
      max_session_hours: 12,
      standard_label: 'Bronze',
      gold_label: 'Silver',
      platinum_label: 'Gold',
      vip_label: 'VIP',
      standard_perk: 'Welcome Tracking From Your First Session',
      gold_perk: 'Free Coffee, Soda, And Priority Seat Changes',
      platinum_perk: 'Complimentary Meal Voucher Each Week',
      vip_perk: 'VIP Lounge Access And Waived Tournament Entry Fees',
    }),
  }),
  Object.freeze({
    key: 'grinders_club',
    title: 'High-Volume Grinders',
    subtitle: 'Built For Daily Regulars And High-Hour Cash Rooms',
    rules: Object.freeze({
      enabled: true,
      template_key: 'grinders_club',
      program_name: 'Grinders Club Loyalty',
      points_per_hour: 10,
      gold_points: 250,
      platinum_points: 750,
      vip_points: 1500,
      max_session_hours: 16,
      standard_label: 'Regular',
      gold_label: 'Pro',
      platinum_label: 'Master',
      vip_label: 'Legend',
      standard_perk: 'Standard Hourly Points On All Cash Tables',
      gold_perk: '10% Seat Fee Discount And Priority Waitlist',
      platinum_perk: '20% Seat Fee Discount And Free Food',
      vip_perk: 'VIP Comp Multiplier, Locker Access, And Free Entry',
    }),
  }),
  Object.freeze({
    key: 'high_stakes_elite',
    title: 'High-Stakes Elite',
    subtitle: 'Prestige Tiers For Private Clubs And High-Limit Rooms',
    rules: Object.freeze({
      enabled: true,
      template_key: 'high_stakes_elite',
      program_name: 'High-Stakes Elite Rewards',
      points_per_hour: 25,
      gold_points: 500,
      platinum_points: 1500,
      vip_points: 3500,
      max_session_hours: 24,
      standard_label: 'Member',
      gold_label: 'Executive',
      platinum_label: 'Chairman',
      vip_label: 'Black Card',
      standard_perk: 'Private Room Access And Concierge Support',
      gold_perk: 'Private Dining Credit And Priority Seating',
      platinum_perk: 'Dedicated Host, Valet, And Private Table Priority',
      vip_perk: 'Full VIP Comp Multiplier, Private Vault, And All-Access',
    }),
  }),
  Object.freeze({
    key: 'social_home_game',
    title: 'Social & Home Game',
    subtitle: 'Friendly Milestone Ladder For League And Home Game Nights',
    rules: Object.freeze({
      enabled: true,
      template_key: 'social_home_game',
      program_name: 'Home Game Loyalty Ladder',
      points_per_hour: 5,
      gold_points: 25,
      platinum_points: 75,
      vip_points: 150,
      max_session_hours: 10,
      standard_label: 'Rookie',
      gold_label: 'Contender',
      platinum_label: 'Shark',
      vip_label: 'Hall Of Fame',
      standard_perk: 'Tracked Season Hours And Friendly Leaderboard',
      gold_perk: 'Early Seat RSVP For Weekly Games',
      platinum_perk: 'Free Bounty Chip Or League Add-On Bonus',
      vip_perk: 'Season Championship Seat And Custom Trophy',
    }),
  }),
]);

export function getRewardTemplate(templateKey) {
  return REWARD_TEMPLATES.find((t) => t.key === templateKey) || REWARD_TEMPLATES[0];
}

export function buildRewardRulesFromTemplate(templateKey = 'classic_club', overrides = {}) {
  const tpl = getRewardTemplate(templateKey);
  return {
    ...DEFAULT_REWARD_RULES,
    ...tpl.rules,
    ...overrides,
  };
}

/**
 * Coerce UI draft values into a payload suitable for parseRewardRules / API writes.
 */
export function buildRewardRulesPayload(draft) {
  const merged = { ...DEFAULT_REWARD_RULES, ...(draft || {}) };
  const payload = {
    enabled: Boolean(merged.enabled),
    points_per_hour: Number(merged.points_per_hour),
    gold_points: Number(merged.gold_points),
    platinum_points: Number(merged.platinum_points),
    vip_points: Number(merged.vip_points),
  };
  if (merged.max_session_hours !== undefined && merged.max_session_hours !== null && merged.max_session_hours !== '') {
    payload.max_session_hours = Number(merged.max_session_hours);
  }
  if (merged.template_key !== undefined) {
    payload.template_key = merged.template_key ? String(merged.template_key).trim() : null;
  }
  if (merged.program_name !== undefined) {
    payload.program_name = String(merged.program_name || '').trim();
  }
  for (const { labelKey, perkKey } of REWARD_TIER_CUSTOMIZATION_FIELDS) {
    if (merged[labelKey] !== undefined) {
      payload[labelKey] = String(merged[labelKey] || '').trim();
    }
    if (merged[perkKey] !== undefined) {
      payload[perkKey] = String(merged[perkKey] ?? '').trim();
    }
  }
  return payload;
}

// Matches the database's active-plan boundary. Names and slugs can use separators.
const REWARD_PLAN = /^(?:standard|gold|platinum|vip)(?:[\s_-]+(?:reward|rewards|member|membership|plan|pass|tier|status|perks|access|club|card|level))*$/i;
const TEMPLATE_KEY_RE = /^[a-z0-9_-]{1,40}$/i;

export function isEarnedRewardPlan({ tier, name } = {}) {
  return [tier, name].some((value) => typeof value === 'string' && REWARD_PLAN.test(value.trim()));
}

export function parseRewardRules(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (typeof input.enabled !== 'boolean') return null;
  const rules = { enabled: input.enabled };
  for (const { key, max, optional } of REWARD_RULE_FIELDS) {
    const value = input[key];
    if (optional && value === undefined) continue;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) return null;
    rules[key] = value;
  }
  if (rules.gold_points >= rules.platinum_points || rules.platinum_points >= rules.vip_points) return null;

  if (input.template_key !== undefined) {
    if (input.template_key === null || (typeof input.template_key === 'string' && input.template_key.trim() === '')) {
      rules.template_key = null;
    } else if (typeof input.template_key === 'string' && TEMPLATE_KEY_RE.test(input.template_key.trim())) {
      rules.template_key = input.template_key.trim().toLowerCase();
    } else {
      return null;
    }
  }

  if (input.program_name !== undefined) {
    if (typeof input.program_name !== 'string') return null;
    const trimmed = input.program_name.trim();
    if (trimmed.length < 1 || trimmed.length > 80) return null;
    rules.program_name = trimmed;
  }

  for (const labelKey of ['standard_label', 'gold_label', 'platinum_label', 'vip_label']) {
    if (input[labelKey] === undefined) continue;
    if (typeof input[labelKey] !== 'string') return null;
    const trimmed = input[labelKey].trim();
    if (trimmed.length < 1 || trimmed.length > 40) return null;
    rules[labelKey] = trimmed;
  }

  for (const perkKey of ['standard_perk', 'gold_perk', 'platinum_perk', 'vip_perk']) {
    if (input[perkKey] === undefined) continue;
    if (input[perkKey] === null) {
      rules[perkKey] = '';
      continue;
    }
    if (typeof input[perkKey] !== 'string') return null;
    const trimmed = input[perkKey].trim();
    if (trimmed.length > 120) return null;
    rules[perkKey] = trimmed;
  }

  return rules;
}
