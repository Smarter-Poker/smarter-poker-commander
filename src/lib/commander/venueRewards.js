import { normalizeSdColor } from './sdPalette';

export const REWARD_TIERS = Object.freeze(['Standard', 'Gold', 'Platinum', 'VIP']);
export const ALL_REWARD_TIERS = Object.freeze(['Standard', 'Gold', 'Platinum', 'VIP', 'Tier5']);
export const STANDARD_MEMBERSHIP_PERIODS = Object.freeze(['daily', 'weekly', 'monthly', 'yearly']);
export const REWARD_RESET_CADENCES = Object.freeze(['lifetime', 'annual', 'quarterly', 'monthly']);
export const PRICE_CHANGE_POLICIES = Object.freeze(['apply_at_next_renewal', 'grandfather_existing']);

export const DEFAULT_MEMBERSHIP_PLAN_PRICES = Object.freeze({
  daily: 5,
  weekly: 10,
  monthly: 30,
  yearly: 199,
});

export const DEFAULT_TIER_COLORS = Object.freeze({
  standard_color: '#7F97B0',
  gold_color: '#1054AE',
  platinum_color: '#BDD0E2',
  vip_color: '#0C55C0',
  tier5_color: '#F2F7FF',
});

export const DEFAULT_REWARD_RULES = Object.freeze({
  enabled: false,
  template_key: 'classic_club',
  program_name: 'Earned Venue Rewards',
  tier_count: 4,
  points_per_hour: 10,
  gold_points: 100,
  platinum_points: 250,
  vip_points: 500,
  tier5_points: 1000,
  max_session_hours: 24,
  standard_label: 'Standard',
  gold_label: 'Gold',
  platinum_label: 'Platinum',
  vip_label: 'VIP',
  tier5_label: 'Elite',
  standard_perk: '',
  gold_perk: '',
  platinum_perk: '',
  vip_perk: '',
  tier5_perk: '',
  standard_color: '#7F97B0',
  gold_color: '#1054AE',
  platinum_color: '#BDD0E2',
  vip_color: '#0C55C0',
  tier5_color: '#F2F7FF',
  gold_comp_multiplier: 1,
  platinum_comp_multiplier: 1,
  vip_comp_multiplier: 1,
  tier5_comp_multiplier: 1,
  gold_seat_discount_pct: 0,
  platinum_seat_discount_pct: 0,
  vip_seat_discount_pct: 0,
  tier5_seat_discount_pct: 0,
  gold_priority_waitlist: false,
  platinum_priority_waitlist: false,
  vip_priority_waitlist: false,
  tier5_priority_waitlist: false,
  reset_cadence: 'lifetime',
  points_per_tournament: 0,
  promo_multiplier: 1,
  promo_multiplier_label: '',
  publish_on_public_page: false,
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
  {
    tier: 'Standard',
    rank: 1,
    labelKey: 'standard_label',
    perkKey: 'standard_perk',
    pointsKey: null,
    colorKey: 'standard_color',
    compMultKey: null,
    seatDiscKey: null,
    priorityKey: null,
    defaultLabel: 'Standard',
  },
  {
    tier: 'Gold',
    rank: 2,
    labelKey: 'gold_label',
    perkKey: 'gold_perk',
    pointsKey: 'gold_points',
    colorKey: 'gold_color',
    compMultKey: 'gold_comp_multiplier',
    seatDiscKey: 'gold_seat_discount_pct',
    priorityKey: 'gold_priority_waitlist',
    defaultLabel: 'Gold',
  },
  {
    tier: 'Platinum',
    rank: 3,
    labelKey: 'platinum_label',
    perkKey: 'platinum_perk',
    pointsKey: 'platinum_points',
    colorKey: 'platinum_color',
    compMultKey: 'platinum_comp_multiplier',
    seatDiscKey: 'platinum_seat_discount_pct',
    priorityKey: 'platinum_priority_waitlist',
    defaultLabel: 'Platinum',
  },
  {
    tier: 'VIP',
    rank: 4,
    labelKey: 'vip_label',
    perkKey: 'vip_perk',
    pointsKey: 'vip_points',
    colorKey: 'vip_color',
    compMultKey: 'vip_comp_multiplier',
    seatDiscKey: 'vip_seat_discount_pct',
    priorityKey: 'vip_priority_waitlist',
    defaultLabel: 'VIP',
  },
  {
    tier: 'Tier5',
    rank: 5,
    labelKey: 'tier5_label',
    perkKey: 'tier5_perk',
    pointsKey: 'tier5_points',
    colorKey: 'tier5_color',
    compMultKey: 'tier5_comp_multiplier',
    seatDiscKey: 'tier5_seat_discount_pct',
    priorityKey: 'tier5_priority_waitlist',
    defaultLabel: 'Elite',
  },
]);

export function getActiveRewardTierFields(tierCount = 4) {
  const n = Number(tierCount);
  const clamped = Number.isInteger(n) ? Math.max(3, Math.min(5, n)) : 4;
  return REWARD_TIER_CUSTOMIZATION_FIELDS.slice(0, clamped);
}

export function getActiveRewardTiers(tierCount = 4) {
  return getActiveRewardTierFields(tierCount).map((f) => f.tier);
}

export function computeHoursRequired(points, pointsPerHour, promoMultiplier = 1) {
  const pts = Number(points);
  const rate = Number(pointsPerHour);
  const mult = Number(promoMultiplier) || 1;
  if (!Number.isFinite(pts) || pts <= 0 || !Number.isFinite(rate) || rate <= 0 || mult <= 0) return null;
  const hrs = pts / (rate * mult);
  return Math.round(hrs * 10) / 10;
}

export function tierRank(tier) {
  const k = String(tier || '').trim().toLowerCase();
  if (k === 'tier5') return 5;
  if (k === 'vip') return 4;
  if (k === 'platinum') return 3;
  if (k === 'gold') return 2;
  return 1;
}

export const REWARD_TEMPLATES = Object.freeze([
  Object.freeze({
    key: 'classic_club',
    title: 'Classic Poker Room',
    subtitle: 'Balanced Hourly Loyalty For Traditional Card Rooms',
    rules: Object.freeze({
      ...DEFAULT_REWARD_RULES,
      enabled: true,
      template_key: 'classic_club',
      program_name: 'Classic Club Rewards',
      tier_count: 4,
      points_per_hour: 10,
      gold_points: 100,
      platinum_points: 250,
      vip_points: 500,
      tier5_points: 1000,
      max_session_hours: 24,
      standard_label: 'Standard',
      gold_label: 'Gold',
      platinum_label: 'Platinum',
      vip_label: 'VIP',
      tier5_label: 'Elite',
      standard_perk: 'Member Check-In And Hourly Point Tracking',
      gold_perk: 'Priority Waitlist Call-Ahead',
      platinum_perk: '1.5x Comp Rate And Free Non-Alcoholic Drinks',
      vip_perk: '2x Comp Rate, Reserved Seating, And Free Parking',
      tier5_perk: '2.5x Comp Rate And Dedicated Host Support',
      gold_comp_multiplier: 1.1,
      platinum_comp_multiplier: 1.5,
      vip_comp_multiplier: 2,
      tier5_comp_multiplier: 2.5,
      gold_seat_discount_pct: 0,
      platinum_seat_discount_pct: 5,
      vip_seat_discount_pct: 10,
      tier5_seat_discount_pct: 15,
      gold_priority_waitlist: true,
      platinum_priority_waitlist: true,
      vip_priority_waitlist: true,
      tier5_priority_waitlist: true,
      points_per_tournament: 10,
    }),
  }),
  Object.freeze({
    key: 'fast_track',
    title: 'Fast-Track Casual',
    subtitle: 'Quick Tier Unlocks For Weekend And Neighborhood Players',
    rules: Object.freeze({
      ...DEFAULT_REWARD_RULES,
      enabled: true,
      template_key: 'fast_track',
      program_name: 'Fast-Track Player Rewards',
      tier_count: 4,
      points_per_hour: 15,
      gold_points: 60,
      platinum_points: 150,
      vip_points: 300,
      tier5_points: 600,
      max_session_hours: 12,
      standard_label: 'Bronze',
      gold_label: 'Silver',
      platinum_label: 'Gold',
      vip_label: 'VIP',
      tier5_label: 'All-Star',
      standard_perk: 'Welcome Tracking From Your First Session',
      gold_perk: 'Free Coffee, Soda, And Priority Seat Changes',
      platinum_perk: 'Complimentary Meal Voucher Each Week',
      vip_perk: 'VIP Lounge Access And Waived Tournament Entry Fees',
      tier5_perk: '2x Comp Rate And Priority Weekend Reservations',
      gold_comp_multiplier: 1.15,
      platinum_comp_multiplier: 1.25,
      vip_comp_multiplier: 1.5,
      tier5_comp_multiplier: 2,
      gold_seat_discount_pct: 0,
      platinum_seat_discount_pct: 5,
      vip_seat_discount_pct: 10,
      tier5_seat_discount_pct: 15,
      gold_priority_waitlist: false,
      platinum_priority_waitlist: true,
      vip_priority_waitlist: true,
      tier5_priority_waitlist: true,
      points_per_tournament: 15,
    }),
  }),
  Object.freeze({
    key: 'grinders_club',
    title: 'High-Volume Grinders',
    subtitle: 'Built For Daily Regulars And High-Hour Cash Rooms',
    rules: Object.freeze({
      ...DEFAULT_REWARD_RULES,
      enabled: true,
      template_key: 'grinders_club',
      program_name: 'Grinders Club Loyalty',
      tier_count: 4,
      points_per_hour: 10,
      gold_points: 250,
      platinum_points: 750,
      vip_points: 1500,
      tier5_points: 3000,
      max_session_hours: 16,
      standard_label: 'Regular',
      gold_label: 'Pro',
      platinum_label: 'Master',
      vip_label: 'Legend',
      tier5_label: 'Immortal',
      standard_perk: 'Standard Hourly Points On All Cash Tables',
      gold_perk: '10% Seat Fee Discount And Priority Waitlist',
      platinum_perk: '20% Seat Fee Discount And Free Food',
      vip_perk: 'VIP Comp Multiplier, Locker Access, And Free Entry',
      tier5_perk: '30% Seat Fee Discount And 2.5x Comp Multiplier',
      gold_comp_multiplier: 1.25,
      platinum_comp_multiplier: 1.5,
      vip_comp_multiplier: 2,
      tier5_comp_multiplier: 2.5,
      gold_seat_discount_pct: 10,
      platinum_seat_discount_pct: 20,
      vip_seat_discount_pct: 25,
      tier5_seat_discount_pct: 30,
      gold_priority_waitlist: true,
      platinum_priority_waitlist: true,
      vip_priority_waitlist: true,
      tier5_priority_waitlist: true,
      reset_cadence: 'quarterly',
      points_per_tournament: 20,
    }),
  }),
  Object.freeze({
    key: 'high_stakes_elite',
    title: 'High-Stakes Elite',
    subtitle: 'Prestige Tiers For Private Clubs And High-Limit Rooms',
    rules: Object.freeze({
      ...DEFAULT_REWARD_RULES,
      enabled: true,
      template_key: 'high_stakes_elite',
      program_name: 'High-Stakes Elite Rewards',
      tier_count: 4,
      points_per_hour: 25,
      gold_points: 500,
      platinum_points: 1500,
      vip_points: 3500,
      tier5_points: 7500,
      max_session_hours: 24,
      standard_label: 'Member',
      gold_label: 'Executive',
      platinum_label: 'Chairman',
      vip_label: 'Black Card',
      tier5_label: 'Founder',
      standard_perk: 'Private Room Access And Concierge Support',
      gold_perk: 'Private Dining Credit And Priority Seating',
      platinum_perk: 'Dedicated Host, Valet, And Private Table Priority',
      vip_perk: 'Full VIP Comp Multiplier, Private Vault, And All-Access',
      tier5_perk: '3x Comp Multiplier And Complimentary Private Suite',
      gold_comp_multiplier: 1.25,
      platinum_comp_multiplier: 1.75,
      vip_comp_multiplier: 2.5,
      tier5_comp_multiplier: 3,
      gold_seat_discount_pct: 10,
      platinum_seat_discount_pct: 15,
      vip_seat_discount_pct: 25,
      tier5_seat_discount_pct: 50,
      gold_priority_waitlist: true,
      platinum_priority_waitlist: true,
      vip_priority_waitlist: true,
      tier5_priority_waitlist: true,
      reset_cadence: 'annual',
      points_per_tournament: 50,
    }),
  }),
  Object.freeze({
    key: 'social_home_game',
    title: 'Social & Home Game',
    subtitle: 'Friendly Milestone Ladder For League And Home Game Nights',
    rules: Object.freeze({
      ...DEFAULT_REWARD_RULES,
      enabled: true,
      template_key: 'social_home_game',
      program_name: 'Home Game Loyalty Ladder',
      tier_count: 4,
      points_per_hour: 5,
      gold_points: 25,
      platinum_points: 75,
      vip_points: 150,
      tier5_points: 300,
      max_session_hours: 10,
      standard_label: 'Rookie',
      gold_label: 'Contender',
      platinum_label: 'Shark',
      vip_label: 'Hall Of Fame',
      tier5_label: 'MVP',
      standard_perk: 'Tracked Season Hours And Friendly Leaderboard',
      gold_perk: 'Early Seat RSVP For Weekly Games',
      platinum_perk: 'Free Bounty Chip Or League Add-On Bonus',
      vip_perk: 'Season Championship Seat And Custom Trophy',
      tier5_perk: 'League Captain Badge And Custom Seat Choice',
      gold_comp_multiplier: 1,
      platinum_comp_multiplier: 1.25,
      vip_comp_multiplier: 1.5,
      tier5_comp_multiplier: 2,
      gold_seat_discount_pct: 0,
      platinum_seat_discount_pct: 0,
      vip_seat_discount_pct: 0,
      tier5_seat_discount_pct: 0,
      gold_priority_waitlist: false,
      platinum_priority_waitlist: false,
      vip_priority_waitlist: true,
      tier5_priority_waitlist: true,
      reset_cadence: 'annual',
      points_per_tournament: 10,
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
  const tierCount = Number(merged.tier_count ?? 4);
  const payload = {
    enabled: Boolean(merged.enabled),
    tier_count: Number.isInteger(tierCount) ? tierCount : 4,
    points_per_hour: Number(merged.points_per_hour),
    gold_points: Number(merged.gold_points),
    platinum_points: Number(merged.platinum_points),
    vip_points: Number(merged.vip_points),
    tier5_points: Number(merged.tier5_points ?? Math.max(1000, Number(merged.vip_points || 500) * 2)),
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
  for (const field of REWARD_TIER_CUSTOMIZATION_FIELDS) {
    if (merged[field.labelKey] !== undefined) {
      payload[field.labelKey] = String(merged[field.labelKey] || '').trim();
    }
    if (merged[field.perkKey] !== undefined) {
      payload[field.perkKey] = String(merged[field.perkKey] ?? '').trim();
    }
    if (field.colorKey && merged[field.colorKey] !== undefined) {
      payload[field.colorKey] = normalizeSdColor(merged[field.colorKey], DEFAULT_TIER_COLORS[field.colorKey]);
    }
    if (field.compMultKey && merged[field.compMultKey] !== undefined && merged[field.compMultKey] !== '') {
      payload[field.compMultKey] = Number(merged[field.compMultKey]);
    }
    if (field.seatDiscKey && merged[field.seatDiscKey] !== undefined && merged[field.seatDiscKey] !== '') {
      payload[field.seatDiscKey] = Number(merged[field.seatDiscKey]);
    }
    if (field.priorityKey && merged[field.priorityKey] !== undefined) {
      payload[field.priorityKey] = Boolean(merged[field.priorityKey]);
    }
  }
  if (merged.reset_cadence !== undefined) {
    payload.reset_cadence = String(merged.reset_cadence || 'lifetime').trim().toLowerCase();
  }
  if (merged.points_per_tournament !== undefined && merged.points_per_tournament !== '') {
    payload.points_per_tournament = Number(merged.points_per_tournament);
  }
  if (merged.promo_multiplier !== undefined && merged.promo_multiplier !== '') {
    payload.promo_multiplier = Number(merged.promo_multiplier);
  }
  if (merged.promo_multiplier_label !== undefined) {
    payload.promo_multiplier_label = String(merged.promo_multiplier_label ?? '').trim();
  }
  if (merged.publish_on_public_page !== undefined) {
    payload.publish_on_public_page = Boolean(merged.publish_on_public_page);
  }
  return payload;
}

/**
 * Build the 4 default paid membership plans for a venue (used by both
 * registration seeding and first-load seeding in /api/membership-plans).
 */
export function buildDefaultMembershipPlans(venueId, priceOverrides = {}) {
  const vId = parseInt(venueId, 10);
  const p = (key) => {
    const raw = priceOverrides?.[key];
    if (raw === undefined || raw === null || raw === '') return DEFAULT_MEMBERSHIP_PLAN_PRICES[key];
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : DEFAULT_MEMBERSHIP_PLAN_PRICES[key];
  };
  return [
    {
      venue_id: vId,
      tier: 'daily', name: 'Daily Membership', description: 'One-Day Access Pass',
      color: '#F2F7FF', sort_order: 0,
      price_daily: p('daily'), price_weekly: null, price_monthly: null, price_yearly: null,
      comp_multiplier: 1.0, seat_fee_discount_pct: 0, tournament_discount_pct: 0,
      priority_waitlist: false, reserved_seating: false,
      free_food_drinks: false, free_parking: false,
      guest_passes_per_month: 0, custom_perks: [], max_members: null, is_active: true,
    },
    {
      venue_id: vId,
      tier: 'weekly', name: 'Weekly Membership', description: 'Seven-Day Access Pass',
      color: '#F2F7FF', sort_order: 1,
      price_daily: null, price_weekly: p('weekly'), price_monthly: null, price_yearly: null,
      comp_multiplier: 1.0, seat_fee_discount_pct: 0, tournament_discount_pct: 0,
      priority_waitlist: false, reserved_seating: false,
      free_food_drinks: false, free_parking: false,
      guest_passes_per_month: 0, custom_perks: [], max_members: null, is_active: true,
    },
    {
      venue_id: vId,
      tier: 'monthly', name: 'Monthly Membership', description: '30-Day Access Pass',
      color: '#F2F7FF', sort_order: 2,
      price_daily: null, price_weekly: null, price_monthly: p('monthly'), price_yearly: null,
      comp_multiplier: 1.0, seat_fee_discount_pct: 0, tournament_discount_pct: 0,
      priority_waitlist: false, reserved_seating: false,
      free_food_drinks: false, free_parking: false,
      guest_passes_per_month: 0, custom_perks: [], max_members: null, is_active: true,
    },
    {
      venue_id: vId,
      tier: 'yearly', name: 'Yearly Membership', description: 'Full-Year Access Pass',
      color: '#F2F7FF', sort_order: 3,
      price_daily: null, price_weekly: null, price_monthly: null, price_yearly: p('yearly'),
      comp_multiplier: 1.0, seat_fee_discount_pct: 0, tournament_discount_pct: 0,
      priority_waitlist: false, reserved_seating: false,
      free_food_drinks: false, free_parking: false,
      guest_passes_per_month: 0, custom_perks: [], max_members: null, is_active: true,
    },
  ];
}

export function validateMembershipPlansSetup(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'Invalid Membership Plans Setup';
  if (raw.paidMembershipsEnabled !== undefined && typeof raw.paidMembershipsEnabled !== 'boolean') {
    return 'Invalid Paid Memberships Selection';
  }
  if (raw.prices !== undefined && raw.prices !== null) {
    if (typeof raw.prices !== 'object' || Array.isArray(raw.prices)) return 'Invalid Membership Plan Prices';
    for (const period of STANDARD_MEMBERSHIP_PERIODS) {
      const val = raw.prices[period];
      if (val === undefined || val === null || val === '') continue;
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0 || n > 1000000) {
        return 'Membership Plan Prices Must Be Between 0 And 1,000,000';
      }
    }
  }
  return null;
}

// Matches the database's active-plan boundary. Names and slugs can use separators.
const REWARD_PLAN = /^(?:standard|gold|platinum|vip)(?:[\s_-]+(?:reward|rewards|member|membership|plan|pass|tier|status|perks|access|club|card|level))*$/i;
const TEMPLATE_KEY_RE = /^[a-z0-9_-]{1,40}$/i;
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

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

  let effectiveTierCount = 4;
  if (input.tier_count !== undefined) {
    if (typeof input.tier_count !== 'number' || !Number.isSafeInteger(input.tier_count)
        || input.tier_count < 3 || input.tier_count > 5) return null;
    rules.tier_count = input.tier_count;
    effectiveTierCount = input.tier_count;
  }

  if (input.tier5_points !== undefined) {
    if (typeof input.tier5_points !== 'number' || !Number.isSafeInteger(input.tier5_points)
        || input.tier5_points < 1 || input.tier5_points > 1000000000) return null;
    if (effectiveTierCount === 5 && input.tier5_points <= rules.vip_points) return null;
    rules.tier5_points = input.tier5_points;
  } else if (effectiveTierCount === 5) {
    return null;
  }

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

  for (const labelKey of ['standard_label', 'gold_label', 'platinum_label', 'vip_label', 'tier5_label']) {
    if (input[labelKey] === undefined) continue;
    if (typeof input[labelKey] !== 'string') return null;
    const trimmed = input[labelKey].trim();
    if (trimmed.length < 1 || trimmed.length > 40) return null;
    rules[labelKey] = trimmed;
  }

  for (const perkKey of ['standard_perk', 'gold_perk', 'platinum_perk', 'vip_perk', 'tier5_perk']) {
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

  for (const colorKey of ['standard_color', 'gold_color', 'platinum_color', 'vip_color', 'tier5_color']) {
    if (input[colorKey] === undefined) continue;
    if (typeof input[colorKey] !== 'string' || !HEX_COLOR_RE.test(input[colorKey].trim())) return null;
    rules[colorKey] = normalizeSdColor(input[colorKey].trim(), DEFAULT_TIER_COLORS[colorKey]);
  }

  for (const multKey of ['gold_comp_multiplier', 'platinum_comp_multiplier', 'vip_comp_multiplier', 'tier5_comp_multiplier']) {
    if (input[multKey] === undefined) continue;
    if (typeof input[multKey] !== 'number' || !Number.isFinite(input[multKey])
        || input[multKey] < 1 || input[multKey] > 10) return null;
    rules[multKey] = Math.round(input[multKey] * 100) / 100;
  }

  for (const discKey of ['gold_seat_discount_pct', 'platinum_seat_discount_pct', 'vip_seat_discount_pct', 'tier5_seat_discount_pct']) {
    if (input[discKey] === undefined) continue;
    if (typeof input[discKey] !== 'number' || !Number.isSafeInteger(input[discKey])
        || input[discKey] < 0 || input[discKey] > 100) return null;
    rules[discKey] = input[discKey];
  }

  for (const prioKey of ['gold_priority_waitlist', 'platinum_priority_waitlist', 'vip_priority_waitlist', 'tier5_priority_waitlist']) {
    if (input[prioKey] === undefined) continue;
    if (typeof input[prioKey] !== 'boolean') return null;
    rules[prioKey] = input[prioKey];
  }

  if (input.reset_cadence !== undefined) {
    if (typeof input.reset_cadence !== 'string') return null;
    const c = input.reset_cadence.trim().toLowerCase();
    if (!REWARD_RESET_CADENCES.includes(c)) return null;
    rules.reset_cadence = c;
  }

  if (input.points_per_tournament !== undefined) {
    if (typeof input.points_per_tournament !== 'number' || !Number.isSafeInteger(input.points_per_tournament)
        || input.points_per_tournament < 0 || input.points_per_tournament > 100000) return null;
    rules.points_per_tournament = input.points_per_tournament;
  }

  if (input.promo_multiplier !== undefined) {
    if (typeof input.promo_multiplier !== 'number' || !Number.isFinite(input.promo_multiplier)
        || input.promo_multiplier < 1 || input.promo_multiplier > 10) return null;
    rules.promo_multiplier = Math.round(input.promo_multiplier * 100) / 100;
  }

  if (input.promo_multiplier_label !== undefined) {
    if (input.promo_multiplier_label === null) {
      rules.promo_multiplier_label = '';
    } else if (typeof input.promo_multiplier_label === 'string') {
      const trimmed = input.promo_multiplier_label.trim();
      if (trimmed.length > 60) return null;
      rules.promo_multiplier_label = trimmed;
    } else {
      return null;
    }
  }

  if (input.publish_on_public_page !== undefined) {
    if (typeof input.publish_on_public_page !== 'boolean') return null;
    rules.publish_on_public_page = input.publish_on_public_page;
  }

  return rules;
}
