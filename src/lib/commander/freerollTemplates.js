/**
 * Club Commander Free Rolls Domain Engine & 5 Editable 1-Click Templates
 *
 * Built from live casino & poker club industry standards (The Lodge, TCH,
 * Seminole Hard Rock, Borgata, Caesars/WSOP, Turning Stone, TDA rules):
 *  - 8 qualification methods (Cash Hours, Points System & Leaderboard,
 *    Hybrid Hours/Points, High-Hand/Splash, VIP Tier, New Player Welcome,
 *    Custom Rules, Open Entry)
 *  - Configurable Points Engine (Field-Scaled Square-Root / Dr. Neau formula,
 *    Fixed Attendance + ITM/Podium + Final Table + Bounties, and Cash-Hour
 *    Points with Stake & Off-Peak Multipliers)
 *  - Tiered, Progressive Per-Unit, and Flat Starting Stack calculators +
 *    Early-Bird Check-In, VIP Member, and Dealer Appreciation Add-On chips
 *  - Complete Payout Presets, Late Reg, Alternate Cutoff & No-Show Policies
 *  - 5 Complete 1-Click Editable Freeroll Templates
 */

export const FREEROLL_QUALIFICATION_TYPES = [
  {
    value: 'cash_hours',
    label: 'Cash Game Hours',
    shortLabel: 'Cash Hours',
    unit: 'hrs',
    description: 'Players qualify by logging live raked cash game hours during the qualifying window.',
  },
  {
    value: 'tournament_points',
    label: 'Points System & Leaderboard',
    shortLabel: 'Points System',
    unit: 'pts',
    description: 'Players earn points from tournaments and/or cash play; qualify by point threshold or Top-N rank.',
  },
  {
    value: 'hybrid',
    label: 'Hybrid (Hours + Points)',
    shortLabel: 'Hours + Points',
    unit: 'hrs / pts',
    description: 'Qualify by hitting either the cash-hour target OR the club points target (or require both).',
  },
  {
    value: 'high_hand',
    label: 'High-Hand & Promo Splash',
    shortLabel: 'High Hand',
    unit: 'hits',
    description: 'Players qualify by winning a qualifying High Hand, Royal Flush, Aces Cracked, or Splash Pot.',
  },
  {
    value: 'vip_tier',
    label: 'VIP & Membership Tier',
    shortLabel: 'VIP Tier',
    unit: 'visits',
    description: 'Exclusive Invitational For Active Club Membership Tiers Or Loyalty Visit Milestones.',
  },
  {
    value: 'new_player',
    label: 'New Player Welcome',
    shortLabel: 'New Player',
    unit: 'days',
    description: 'Acquisition Freeroll For Newly Registered Members Or First-Time Live Check-Ins.',
  },
  {
    value: 'custom',
    label: 'Custom House Rules',
    shortLabel: 'Custom Rules',
    unit: 'custom',
    description: 'Define Bespoke Qualification Criteria And Approve Qualifiers From The Floor Desk.',
  },
  {
    value: 'open',
    label: 'Open Entry (All Members)',
    shortLabel: 'Open Entry',
    unit: 'open',
    description: 'Zero-barrier promotional freeroll open to any verified club member up to seating capacity.',
  },
];

export const FREEROLL_QUALIFICATION_TYPE_VALUES = FREEROLL_QUALIFICATION_TYPES.map((t) => t.value);

export const FREEROLL_QUALIFICATION_PERIODS = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Bi-Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'season', label: 'Season' },
  { value: 'custom', label: 'Custom Window' },
];

export const FREEROLL_QUALIFICATION_PERIOD_VALUES = FREEROLL_QUALIFICATION_PERIODS.map((p) => p.value);

export const FREEROLL_STATUSES = [
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'qualifying', label: 'Qualifying' },
  { value: 'closed', label: 'Qualifying Closed' },
  { value: 'running', label: 'Running' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
];

export const FREEROLL_STATUS_VALUES = FREEROLL_STATUSES.map((s) => s.value);

export const FUNDING_SOURCES = [
  { value: 'promo_fund', label: 'Promotional Drop / Promo Fund' },
  { value: 'house_budget', label: 'House Marketing Budget' },
  { value: 'rake_back', label: 'Rake-Back / Loyalty Pool' },
  { value: 'sponsor', label: 'Sponsor-Backed' },
  { value: 'league_holdback', label: 'League / Series Holdback' },
  { value: 'mixed', label: 'House + Promo Fund Split' },
];

export const PRIZE_TYPES = [
  { value: 'cash', label: 'Cash Guarantee' },
  { value: 'seats_vouchers', label: 'Tournament Seats / Vouchers' },
  { value: 'cash_and_seats', label: 'Cash + Main Event Seats' },
  { value: 'club_credit', label: 'Club Credit / Session Time' },
  { value: 'merchandise', label: 'Packages / Merchandise / Trophy' },
];

export const GAME_VARIANTS = [
  { value: 'nlhe', label: "No-Limit Hold'em (NLHE)" },
  { value: 'plo', label: 'Pot-Limit Omaha (PLO)' },
  { value: 'plo8', label: 'PLO Hi-Lo (PLO8)' },
  { value: 'big_o', label: 'Big O (5-Card PLO8)' },
  { value: 'mixed', label: 'Mixed Games (HORSE / ROE)' },
  { value: 'limit', label: "Limit Hold'em" },
  { value: 'all', label: 'All Live Raked Games' },
];

export const TOURNAMENT_FORMATS = [
  { value: 'freezeout', label: 'Freezeout (Single Entry)' },
  { value: 'rebuy', label: 'Optional Rebuy / Add-On' },
  { value: 'reentry', label: 'Single Re-Entry' },
  { value: 'bounty', label: 'Bounty / Knockout' },
  { value: 'survivor', label: 'Survivor / Equal Payout' },
  { value: 'turbo', label: 'Turbo Freezeout' },
];

export const POINTS_FORMULAS = [
  {
    value: 'field_scaled_sqrt',
    label: 'Field-Scaled Square Root (Dr. Neau)',
    description: 'Attendance + On-Time + Scale × √(Field / Finish) + Final Table + Bounties + Cash Hours',
  },
  {
    value: 'fixed_finish',
    label: 'Fixed Attendance + Finish + ITM',
    description: 'Flat Attendance + Reverse-Place Finish Points + ITM & Podium Kickers + Bounties',
  },
  {
    value: 'cash_hours_weighted',
    label: 'Stake-Weighted Cash Hours Points',
    description: 'Points per raked cash hour multiplied by stakes tier and off-peak happy-hour bonus',
  },
  {
    value: 'hybrid_cash_and_mtt',
    label: 'Combined Cash + Tournament Points',
    description: 'Awards Both Live Cash-Hour Points And Tournament Finish/Knockout Points Into One Pool',
  },
];

export const STACK_MODES = [
  { value: 'flat', label: 'Flat Stack (Equal For All)' },
  { value: 'tiered', label: 'Tiered Stacks (By Hours / Points / Rank)' },
  { value: 'per_unit', label: 'Progressive Bonus (+Chips Per Extra Hour/Point)' },
];

export const PAYOUT_PRESETS = [
  {
    value: 'top_10',
    label: 'Standard Top 10%',
    description: 'Balanced Tournament Curve Paying Roughly The Top 10% Of The Field.',
    splits: [30, 20, 14, 10, 8, 6, 5, 4, 3],
  },
  {
    value: 'top_15_flat',
    label: 'Regular-Friendly Flat Top 15%',
    description: 'Flatter Payouts So More Loyal Regulars Cash In Weekly Freerolls.',
    splits: [24, 17, 13, 10, 8, 7, 6, 5, 4, 3, 3],
  },
  {
    value: 'final_table_9',
    label: 'Final Table Only (Top 9)',
    description: 'Top-Heavy Payouts Concentrated On The 9-Handed Final Table.',
    splits: [32, 20, 13, 10, 8, 6, 4.5, 3.5, 3],
  },
  {
    value: 'top_3_heavy',
    label: 'Top 3 Podium Heavy',
    description: 'Ideal For Smaller Fields, VIP Invitationals, Or Seat Packages.',
    splits: [50, 30, 20],
  },
  {
    value: 'survivor_equal',
    label: 'Survivor / Equal Equity Split',
    description: 'All ITM finishers split the prize pool equally (e.g., Top 10 earn identical shares).',
    splits: [10, 10, 10, 10, 10, 10, 10, 10, 10, 10],
  },
  {
    value: 'custom',
    label: 'Custom Payout Table',
    description: 'Set Exact Custom Payout Percentages By Finishing Place.',
    splits: [35, 25, 15, 10, 8, 7],
  },
];

export const CHOP_POLICIES = [
  { value: 'icm_allowed', label: 'ICM Chop Allowed (Unanimous FT)' },
  { value: 'even_allowed', label: 'Even / ICM Chop Allowed' },
  { value: 'final_table_only', label: 'Final Table Only (TD Supervised)' },
  { value: 'no_chops', label: 'No Chops Permitted (Sponsor Rules)' },
];

export const NO_SHOW_POLICIES = [
  { value: 'blind_off', label: 'Place Stack On Table & Blind Off' },
  { value: 'forfeit_at_start', label: 'Forfeit Unclaimed Seat At Start (Seat Alternate)' },
  { value: 'hold_level_1', label: 'Hold Through End Of Level 1, Then Release' },
];

export const DOUBLE_QUALIFIER_POLICIES = [
  { value: 'bonus_chips', label: 'Convert Extra Seat Into Bonus Starting Chips' },
  { value: 'defer_next', label: 'Defer Extra Seat To Next Series Freeroll' },
  { value: 'club_voucher', label: 'Issue Club Tournament Voucher' },
  { value: 'single_seat_only', label: 'Single Seat Only (No Stack/Deferral)' },
];

export const MULTI_FLIGHT_MODES = [
  { value: 'single_day', label: 'Single-Day Event' },
  { value: 'best_stack_forward', label: 'Multi-Flight (Best Stack Forward To Day 2)' },
  { value: 'multi_bag_bonus', label: 'Multi-Flight (Multi-Bag Bonus + Best Stack)' },
];

export function buildDefaultFreerollSettings(overrides = {}) {
  const base = {
    funding_source: 'promo_fund',
    prize_type: 'cash',
    prize_seats_count: 0,
    prize_seat_value: 0,
    hybrid_logic: 'or', // 'or' | 'and'
    points_threshold: 0,
    top_n_cutoff: 0,
    min_sessions: 0,
    new_player_window_days: 30,
    required_vip_tiers: [],
    off_peak_multiplier: 1,
    off_peak_schedule: '',
    points_redemption_mode: 'automatic', // 'automatic' | 'redeem_points'
    points_redemption_cost: 0,
    points_config: {
      formula: 'hybrid_cash_and_mtt',
      attendance_points: 10,
      on_time_bonus_points: 5,
      itm_bonus_points: 15,
      final_table_bonus_points: 25,
      final_table_size: 9,
      podium_bonus: [50, 35, 20],
      knockout_points: 5,
      sqrt_scale: 25,
      buyin_weight_enabled: true,
      points_per_cash_hour: 10,
      stake_multipliers: {
        low: 1.0, // $1/$2 - $1/$3
        mid: 1.5, // $2/$5
        high: 2.0, // $5/$10+
      },
    },
    stack_config: {
      mode: 'flat', // 'flat' | 'tiered' | 'per_unit'
      base_chips: 15000,
      unit_bonus_chips: 0,
      unit_step: 1,
      max_chips_cap: 50000,
      tiers: [], // [{ label, min_value, max_rank, chips }]
    },
    bonus_chips: {
      early_bird_enabled: true,
      early_bird_chips: 2000,
      early_bird_minutes_before: 15,
      dealer_addon_enabled: false,
      dealer_addon_fee: 20,
      dealer_addon_chips: 5000,
      vip_bonus_enabled: false,
      vip_bonus_chips: 2500,
    },
    tournament_config: {
      game_variant: 'nlhe',
      format: 'freezeout',
      blind_level_minutes: 15,
      starting_blinds: '100/200',
      big_blind_ante: true,
      rebuy_allowed: false,
      rebuy_cost: 0,
      rebuy_chips: 0,
      rebuy_until_level: 0,
      max_rebuys: 0,
      addon_allowed: false,
      addon_cost: 0,
      addon_chips: 0,
      bounty_amount: 0,
    },
    payout_config: {
      preset: 'top_15_flat',
      chop_policy: 'icm_allowed',
      custom_splits: [30, 20, 14, 10, 8, 6, 5, 4, 3],
    },
    registration_rules: {
      checkin_opens_minutes: 60,
      checkin_closes_minutes: 15,
      late_reg_allowed: false,
      late_reg_levels: 0,
      alternates_allowed: true,
      alternate_cutoff_level: 3,
      no_show_policy: 'forfeit_at_start',
      require_players_card: true,
      require_photo_id: true,
      min_age: 21,
      non_transferable: true,
      must_be_present: true,
      anti_stalling_rule: true,
    },
    sponsor: {
      enabled: false,
      name: '',
      logo_url: '',
      tagline: '',
      contribution_amount: 0,
    },
    double_qualifier_policy: 'bonus_chips',
    double_qualifier_bonus_chips: 5000,
    double_qualifier_voucher_value: 0,
    consolation_drawing: {
      enabled: false,
      hours_per_ticket: 2,
      max_tickets: 10,
      seats_awarded: 2,
    },
    hour_rollover: {
      enabled: false,
      percent: 25,
      max_hours_cap: 10,
    },
    multi_flight: {
      mode: 'single_day',
      flights_count: 1,
      multi_bag_bonus_amount: 0,
      day2_date: '',
      source_flight_ids: [],
    },
    sister_venues: {
      enabled: false,
      venue_ids: [],
    },
    boss_bounty: {
      enabled: false,
      target_names: '',
      bounty_amount: 100,
      mystery_envelopes: false,
    },
    table_eligibility: {
      excluded_table_numbers: [],
      exclude_private_games: true,
      require_promo_drop: true,
    },
    recurring: {
      auto_rollover: false,
      cadence: 'weekly',
      carry_progressive_pool: true,
      next_spawned_freeroll_id: null,
    },
    anti_stalling: {
      meal_break_grace_minutes: 30,
      deduct_excess_pause: true,
      ghost_clock_tablet_crosscheck: true,
    },
    podium: {
      auto_seat_on_checkin: true,
      silent_cloudprnt: false,
      max_seats_per_table: 9,
    },
    messaging: {
      sms_enabled: true,
      email_enabled: false,
      dual_rsvp_links: true,
    },
    tv_display: {
      auto_paginate: true,
      page_seconds: 15,
      rows_per_page: 12,
      pixel_shift_burn_in_guard: true,
      bilingual_enabled: false,
      default_language: 'en',
      cutoff_alerts_enabled: true,
      cutoff_chime_enabled: false,
    },
    feeder_ladder: {
      enabled: false,
      target_freeroll_id: null,
      top_n_advance: 9,
      advance_bonus_chips: 0,
    },
    referral_bonus: {
      enabled: false,
      min_referee_hours: 4,
      bonus_chips_per_referral: 2500,
      max_bonus_chips: 10000,
    },
    ironman_streak: {
      enabled: false,
      min_consecutive_weeks: 3,
      bonus_chips_per_streak: 1500,
      max_bonus_chips: 6000,
    },
    alternate_callup: {
      enabled: true,
      claim_countdown_minutes: 5,
      auto_page_sms_push: true,
    },
    wallet_pass: {
      enabled: true,
      geofence_radius_meters: 250,
    },
    embed_theme: {
      default_theme: 'cobalt',
      allow_sponsor_tracking: true,
    },
    rsvp: {
      enabled: true,
      send_hours_before: 24,
      seats_per_table: 9,
      bubble_nudge_hours: 3,
    },
    tax_reporting: {
      flag_1099_threshold: 600,
      flag_w2g_threshold: 5000,
    },
    progressive_pool: {
      enabled: false,
      rate_per_hour: 0,
      cap: 0,
      promo_fund_pool_key: '',
    },
    no_show_policy: {
      enabled: false,
      max_consecutive_no_shows: 2,
      penalty: 'standby_confirm',
    },
    security_controls: {
      require_manager_pin_for_overrides: false,
      pin_chip_threshold: 5000,
    },
    automation: {
      auto_sync_nightly: false,
      auto_rsvp_24h: false,
      auto_bubble_48h: false,
      auto_freeze_at_cutoff: false,
    },
    linked_tournament_id: null,
  };

  return deepMergeSettings(base, overrides);
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

const FORBIDDEN_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function deepMergeSettings(base, patch) {
  if (!isPlainObject(patch)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (FORBIDDEN_MERGE_KEYS.has(k) || v === undefined) continue;
    const hasOwnBase = Object.prototype.hasOwnProperty.call(base, k);
    if (hasOwnBase && isPlainObject(v) && isPlainObject(base[k])) {
      out[k] = deepMergeSettings(base[k], v);
    } else if (hasOwnBase) {
      out[k] = v;
    }
  }
  return out;
}

export function normalizeFreerollSettings(raw) {
  return buildDefaultFreerollSettings(isPlainObject(raw) ? raw : {});
}

/**
 * Pure Tournament Points Calculator.
 * Supports Dr. Neau field-scaled square-root and fixed-finish formulas.
 */
export function calculateTournamentPoints({
  formula = 'field_scaled_sqrt',
  fieldSize = 30,
  finishPlace = 1,
  knockouts = 0,
  buyInMultiplier = 1,
  onTime = false,
  itm = false,
  config = {},
} = {}) {
  const n = Math.max(1, Number(fieldSize) || 1);
  const p = Math.max(1, Math.min(n, Number(finishPlace) || n));
  const ko = Math.max(0, Number(knockouts) || 0);
  const weight = config.buyin_weight_enabled === false ? 1 : Math.max(0.25, Number(buyInMultiplier) || 1);
  const attendance = Math.max(0, Number(config.attendance_points ?? 10));
  const onTimePts = onTime ? Math.max(0, Number(config.on_time_bonus_points ?? 5)) : 0;
  const ftSize = Math.max(2, Number(config.final_table_size ?? 9));
  const ftBonus = p <= ftSize ? Math.max(0, Number(config.final_table_bonus_points ?? 15)) : 0;
  const koPts = ko * Math.max(0, Number(config.knockout_points ?? 5));

  let finishPts = 0;
  if (formula === 'fixed_finish') {
    const baseFinish = Math.max(0, (n - p + 1) * 2);
    const itmPts = itm ? Math.max(0, Number(config.itm_bonus_points ?? 15)) : 0;
    const podiumArr = Array.isArray(config.podium_bonus) ? config.podium_bonus : [50, 35, 20];
    const podiumPts = p >= 1 && p <= podiumArr.length ? Number(podiumArr[p - 1] || 0) : 0;
    finishPts = baseFinish + itmPts + podiumPts;
  } else {
    // Field-scaled square root (Dr. Neau style): rewards winning larger fields
    const scale = Math.max(1, Number(config.sqrt_scale ?? 25));
    finishPts = Math.round(scale * Math.sqrt(n / p));
  }

  return Math.max(0, Math.round((attendance + onTimePts + finishPts + ftBonus + koPts) * weight));
}

/**
 * Pure Cash-Game Hours Points Calculator with Stake & Off-Peak Multipliers.
 */
export function calculateCashHoursPoints({
  hours = 0,
  offPeakHours = 0,
  stakeTier = 'low', // 'low' | 'mid' | 'high'
  offPeakMultiplier = 1,
  config = {},
} = {}) {
  const totalHrs = Math.max(0, Number(hours) || 0);
  const bonusHrs = Math.max(0, Math.min(totalHrs, Number(offPeakHours) || 0));
  const standardHrs = Math.max(0, totalHrs - bonusHrs);
  const rate = Math.max(0, Number(config.points_per_cash_hour ?? 10));
  const multMap = config.stake_multipliers || { low: 1, mid: 1.5, high: 2 };
  const stakeMult = Math.max(0.5, Number(multMap[stakeTier] ?? 1));
  const offMult = Math.max(1, Number(offPeakMultiplier) || 1);

  const weightedHours = standardHrs + bonusHrs * offMult;
  return Math.round(weightedHours * rate * stakeMult);
}

/**
 * Computes payout table in dollars from prizePool and preset/custom splits.
 */
export function computePayoutBreakdown(prizePool, payoutConfig = {}) {
  const pool = Math.max(0, Number(prizePool) || 0);
  const presetKey = payoutConfig?.preset || 'top_15_flat';
  const presetObj = PAYOUT_PRESETS.find((p) => p.value === presetKey);
  const rawSplits =
    presetKey === 'custom' && Array.isArray(payoutConfig?.custom_splits) && payoutConfig.custom_splits.length > 0
      ? payoutConfig.custom_splits
      : presetObj?.splits || [50, 30, 20];

  const numericSplits = rawSplits.map((n) => Math.max(0, Number(n) || 0));
  const sum = numericSplits.reduce((acc, v) => acc + v, 0);
  if (sum <= 0) return [];

  let allocated = 0;
  return numericSplits.map((pct, idx) => {
    const normalizedPct = Math.round((pct / sum) * 1000) / 10;
    const isLast = idx === numericSplits.length - 1;
    const amount = isLast ? Math.max(0, Math.round(pool - allocated)) : Math.round((pool * pct) / sum);
    allocated += amount;
    return {
      place: idx + 1,
      percent: normalizedPct,
      amount,
    };
  });
}

/**
 * Pure Starting Stack + Bonus Chips calculator for a qualified player.
 */
export function calculatePlayerStartingStack(freeroll, qualification = {}) {
  const settings = normalizeFreerollSettings(freeroll?.settings);
  const sc = settings.stack_config;
  const bc = settings.bonus_chips;
  const baseChips = Math.max(0, Number(sc.base_chips) || 15000);
  const qType = freeroll?.qualification_type || 'cash_hours';
  const hours = Number(qualification.hours_logged) || 0;
  const points = Number(qualification.points_earned) || 0;
  const hits = Number(qualification.custom_value) || Number(qualification.points_earned) || 0;
  const rank = qualification.seat_priority ? Number(qualification.seat_priority) : null;

  let tierChips = baseChips;
  let tierLabel = 'Standard';

  if (sc.mode === 'tiered' && Array.isArray(sc.tiers) && sc.tiers.length > 0) {
    // Rank-based tiers (e.g. Top 5, 6-15) vs Metric-based tiers (hours/points/hits)
    const hasRankTiers = sc.tiers.some((t) => Number(t.max_rank) > 0);
    if (hasRankTiers && rank && rank > 0) {
      const sortedByRank = [...sc.tiers]
        .filter((t) => Number(t.max_rank) > 0)
        .sort((a, b) => Number(a.max_rank) - Number(b.max_rank));
      const matched = sortedByRank.find((t) => rank <= Number(t.max_rank)) || sortedByRank[sortedByRank.length - 1];
      if (matched) {
        tierChips = Number(matched.chips) || baseChips;
        tierLabel = matched.label || `Top ${matched.max_rank}`;
      }
    } else {
      const metricValue =
        qType === 'tournament_points'
          ? points
          : qType === 'high_hand'
            ? hits
            : qType === 'hybrid'
              ? Math.max(hours, points)
              : hours;
      const sorted = [...sc.tiers].sort((a, b) => Number(b.min_value || 0) - Number(a.min_value || 0));
      const matched = sorted.find((t) => metricValue >= Number(t.min_value || 0));
      if (matched) {
        tierChips = Number(matched.chips) || baseChips;
        tierLabel = matched.label || 'Qualified';
      } else {
        tierLabel = sorted[sorted.length - 1]?.label || 'Base';
      }
    }
  } else if (sc.mode === 'per_unit') {
    const threshold = Math.max(0, Number(freeroll?.qualification_threshold) || 0);
    const metricValue = qType === 'tournament_points' ? points : hours;
    const extraUnits = Math.max(0, metricValue - threshold);
    const step = Math.max(1, Number(sc.unit_step) || 1);
    const extraChips = Math.floor(extraUnits / step) * Math.max(0, Number(sc.unit_bonus_chips) || 0);
    const cap = Number(sc.max_chips_cap) > 0 ? Number(sc.max_chips_cap) : Infinity;
    tierChips = Math.min(cap, baseChips + extraChips);
    tierLabel = extraChips > 0 ? 'Volume Bonus' : 'Base Stack';
  }

  let bonusChips = Number(qualification.bonus_chips);
  if (!Number.isFinite(bonusChips) || bonusChips < 0) {
    bonusChips = 0;
    if (bc.early_bird_enabled && qualification.early_bird) {
      bonusChips += Math.max(0, Number(bc.early_bird_chips) || 0);
    }
    if (bc.vip_bonus_enabled && qualification.is_vip) {
      bonusChips += Math.max(0, Number(bc.vip_bonus_chips) || 0);
    }
  }

  return {
    baseChips,
    tierChips,
    bonusChips,
    totalChips: tierChips + bonusChips,
    tierLabel,
  };
}

/**
 * Evaluates whether a player qualifies under any of the 8 freeroll modes.
 */
export function evaluateQualification(freeroll, entry = {}) {
  const settings = normalizeFreerollSettings(freeroll?.settings);
  const qType = freeroll?.qualification_type || 'cash_hours';
  const threshold = Math.max(0, Number(freeroll?.qualification_threshold) || 0);
  const pointsThreshold = Math.max(0, Number(settings.points_threshold) || threshold);
  const hours = Math.max(0, Number(entry.hours_logged) || 0);
  const points = Math.max(0, Number(entry.points_earned) || 0);
  const rank = entry.seat_priority ? Number(entry.seat_priority) : null;
  const topN = Math.max(0, Number(settings.top_n_cutoff) || 0);

  let isQualified = Boolean(entry.is_qualified);
  let progressPercent = 0;

  if (entry.manually_added && entry.is_qualified !== false) {
    isQualified = true;
    progressPercent = 100;
  } else if (qType === 'open') {
    isQualified = true;
    progressPercent = 100;
  } else if (qType === 'cash_hours') {
    isQualified = threshold <= 0 ? hours > 0 || isQualified : hours >= threshold;
    progressPercent = threshold > 0 ? Math.min(100, Math.round((hours / threshold) * 100)) : isQualified ? 100 : 0;
  } else if (qType === 'tournament_points') {
    const meetsPts = pointsThreshold <= 0 ? points > 0 : points >= pointsThreshold;
    const meetsRank = topN > 0 && rank !== null && rank <= topN;
    if (topN > 0 && pointsThreshold > 0) {
      isQualified = meetsPts && (rank === null || meetsRank);
    } else if (topN > 0) {
      isQualified = meetsRank;
    } else {
      isQualified = meetsPts;
    }
    progressPercent =
      pointsThreshold > 0 ? Math.min(100, Math.round((points / pointsThreshold) * 100)) : isQualified ? 100 : 0;
  } else if (qType === 'hybrid') {
    const meetsHours = threshold > 0 ? hours >= threshold : false;
    const meetsPoints = pointsThreshold > 0 ? points >= pointsThreshold : false;
    isQualified = settings.hybrid_logic === 'and' ? meetsHours && meetsPoints : meetsHours || meetsPoints;
    const hPct = threshold > 0 ? Math.min(100, Math.round((hours / threshold) * 100)) : 0;
    const pPct = pointsThreshold > 0 ? Math.min(100, Math.round((points / pointsThreshold) * 100)) : 0;
    progressPercent = settings.hybrid_logic === 'and' ? Math.min(hPct, pPct) : Math.max(hPct, pPct);
  } else if (qType === 'high_hand') {
    const hits = Math.max(0, Number(entry.points_earned) || Number(entry.custom_value) || 0);
    const minHits = Math.max(1, threshold || 1);
    isQualified = hits >= minHits;
    progressPercent = Math.min(100, Math.round((hits / minHits) * 100));
  } else if (qType === 'vip_tier' || qType === 'new_player') {
    isQualified = Boolean(entry.is_qualified || entry.custom_value || (threshold > 0 && hours >= threshold));
    progressPercent = isQualified ? 100 : threshold > 0 ? Math.min(100, Math.round((hours / threshold) * 100)) : 0;
  } else {
    // custom
    progressPercent = isQualified ? 100 : 0;
  }

  const stack = calculatePlayerStartingStack(freeroll, entry);
  return {
    isQualified,
    progressPercent,
    tierLabel: entry.tier_label || stack.tierLabel,
    startingChips: Number(entry.starting_chips) > 0 ? Number(entry.starting_chips) : stack.tierChips,
    bonusChips: Number(entry.bonus_chips) >= 0 && entry.bonus_chips !== undefined && entry.bonus_chips !== null
      ? Number(entry.bonus_chips)
      : stack.bonusChips,
    totalChips: stack.totalChips,
  };
}

/**
 * Computes an upcoming smart local datetime string (YYYY-MM-DDTHH:mm) for 1-click templates.
 */
export function computeNextScheduledLocal(rule = {}, nowInput = new Date()) {
  const now = nowInput instanceof Date ? new Date(nowInput.getTime()) : new Date(nowInput);
  const pad = (n) => String(n).padStart(2, '0');
  const hour = Number.isFinite(rule.hour) ? rule.hour : 14;
  const minute = Number.isFinite(rule.minute) ? rule.minute : 0;
  const target = new Date(now.getTime());

  if (rule.kind === 'next_weekday') {
    const targetDay = Number.isFinite(rule.weekday) ? rule.weekday : 0; // 0 = Sun
    let diff = (targetDay - target.getDay() + 7) % 7;
    if (diff === 0) diff = 7;
    target.setDate(target.getDate() + diff);
  } else if (rule.kind === 'first_saturday_next_month') {
    target.setDate(1);
    target.setMonth(target.getMonth() + 1);
    while (target.getDay() !== 6) target.setDate(target.getDate() + 1);
  } else if (rule.kind === 'last_sunday_month') {
    target.setMonth(target.getMonth() + 1, 0); // last day of current month
    while (target.getDay() !== 0) target.setDate(target.getDate() - 1);
    if (target <= now) {
      target.setMonth(target.getMonth() + 2, 0);
      while (target.getDay() !== 0) target.setDate(target.getDate() - 1);
    }
  } else if (rule.kind === 'next_quarter_finale') {
    const currentQuarterEndMonth = Math.floor(target.getMonth() / 3) * 3 + 2;
    target.setMonth(currentQuarterEndMonth + 1, 0);
    while (target.getDay() !== 6) target.setDate(target.getDate() - 1);
    if (target <= now) {
      target.setMonth(currentQuarterEndMonth + 4, 0);
      while (target.getDay() !== 6) target.setDate(target.getDate() - 1);
    }
  } else {
    target.setDate(target.getDate() + 7);
  }

  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(hour)}:${pad(minute)}`;
}

/**
 * 5 COMPLETE, FULLY EDITABLE 1-CLICK FREEROLL TEMPLATES
 */
export const FREEROLL_TEMPLATES = [
  {
    id: 'weekly-cash-grinder',
    name: 'Weekly Cash Grinder Freeroll',
    badge: 'CASH HOURS',
    tagline: '20 live cash hours with Bronze / Silver / Gold starting stacks & 1.5x off-peak hours.',
    idealFor: 'Driving Consistent Weekday & Morning Cash Game Traffic.',
    scheduleRule: { kind: 'next_weekday', weekday: 0, hour: 14, minute: 0 }, // Next Sunday 2:00 PM
    defaults: {
      name: 'Sunday $2,500 Cash Grinder Freeroll',
      description:
        'Weekly loyalty freeroll rewarding active cash game regulars. Log 20+ live raked hours during the week to lock in your seat, with larger starting stacks for Silver and Gold volume tiers.',
      qualification_type: 'cash_hours',
      qualification_threshold: 20,
      qualification_period: 'weekly',
      qualification_game_types: ['nlhe', 'plo'],
      qualification_min_stakes: '$1/$2+',
      qualification_rules_text:
        'Log 20+ raked cash hours Mon–Sat with your active players card swiped in. Off-peak hours (Mon–Thu 10AM–4PM) count at 1.5x. Bronze (20+ hrs) = 10,000 chips; Silver (35+ hrs) = 15,000 chips; Gold (50+ hrs) = 20,000 chips. +2,000 Early Bird chips for checking in 15 min prior. Optional $20 Dealer Appreciation Add-On (+5,000 chips). Unclaimed seats release to alternates at shuffle up & deal.',
      prize_pool: 2500,
      prize_description: '$2,500 Guaranteed Cash Prize Pool (Promo Fund)',
      max_qualifiers: 90,
      status: 'qualifying',
      settings: buildDefaultFreerollSettings({
        funding_source: 'promo_fund',
        prize_type: 'cash',
        off_peak_multiplier: 1.5,
        off_peak_schedule: 'Mon–Thu 10:00 AM – 4:00 PM',
        min_sessions: 2,
        stack_config: {
          mode: 'tiered',
          base_chips: 10000,
          tiers: [
            { label: 'Bronze (20+ Hrs)', min_value: 20, chips: 10000 },
            { label: 'Silver (35+ Hrs)', min_value: 35, chips: 15000 },
            { label: 'Gold (50+ Hrs)', min_value: 50, chips: 20000 },
          ],
        },
        bonus_chips: {
          early_bird_enabled: true,
          early_bird_chips: 2000,
          early_bird_minutes_before: 15,
          dealer_addon_enabled: true,
          dealer_addon_fee: 20,
          dealer_addon_chips: 5000,
          vip_bonus_enabled: false,
          vip_bonus_chips: 0,
        },
        tournament_config: {
          game_variant: 'nlhe',
          format: 'turbo',
          blind_level_minutes: 15,
          starting_blinds: '100/200',
          big_blind_ante: true,
          rebuy_allowed: false,
          addon_allowed: false,
        },
        payout_config: {
          preset: 'top_15_flat',
          chop_policy: 'icm_allowed',
        },
        registration_rules: {
          checkin_opens_minutes: 60,
          checkin_closes_minutes: 15,
          late_reg_allowed: false,
          late_reg_levels: 0,
          alternates_allowed: true,
          alternate_cutoff_level: 3,
          no_show_policy: 'forfeit_at_start',
          require_players_card: true,
          require_photo_id: true,
          min_age: 21,
          non_transferable: true,
          must_be_present: true,
          anti_stalling_rule: true,
        },
      }),
    },
  },
  {
    id: 'monthly-points-championship',
    name: 'Monthly Points Leaderboard Championship',
    badge: 'POINTS SYSTEM',
    tagline: 'Top 45 point earners with Dr. Neau field-scaled tournament points, cash-hour points & rank-tiered stacks.',
    idealFor: 'Running A Competitive Monthly Race Across Daily Tournaments And Cash Games.',
    scheduleRule: { kind: 'first_saturday_next_month', hour: 13, minute: 0 }, // 1st Sat next month 1:00 PM
    defaults: {
      name: 'Monthly $10,000 Points Championship Freeroll',
      description:
        'Flagship monthly invitational for the Top 45 point earners. Earn points from daily tournament finishes (field-scaled formula), knockouts, final tables, and stake-weighted cash game hours.',
      qualification_type: 'tournament_points',
      qualification_threshold: 100,
      qualification_period: 'monthly',
      qualification_game_types: ['nlhe', 'plo', 'mixed'],
      qualification_min_stakes: 'All Stakes & Daily MTTs',
      qualification_rules_text:
        'Top 45 players with at least 100 monthly points qualify. Tournament Points: 10 attendance + 5 on-time + 25×√(Field/Finish) + 15 Final Table + 5 per KO (weighted by buy-in). Cash Play: 10 pts/hr ($1/$2 = 1x, $2/$5 = 1.5x, $5/$10+ = 2x). Rank-Tiered Starting Stacks: #1–5 get 30,000; #6–15 get 22,500; #16–30 get 17,500; #31–45 get 12,500. No late registration; no-show stacks blind off.',
      prize_pool: 10000,
      prize_description: '$10,000 Guaranteed Cash + Championship Trophy (Top 10%)',
      max_qualifiers: 45,
      status: 'qualifying',
      settings: buildDefaultFreerollSettings({
        funding_source: 'mixed',
        prize_type: 'cash',
        points_threshold: 100,
        top_n_cutoff: 45,
        points_redemption_mode: 'automatic',
        points_config: {
          formula: 'field_scaled_sqrt',
          attendance_points: 10,
          on_time_bonus_points: 5,
          itm_bonus_points: 15,
          final_table_bonus_points: 15,
          final_table_size: 9,
          podium_bonus: [50, 35, 20],
          knockout_points: 5,
          sqrt_scale: 25,
          buyin_weight_enabled: true,
          points_per_cash_hour: 10,
          stake_multipliers: { low: 1.0, mid: 1.5, high: 2.0 },
        },
        stack_config: {
          mode: 'tiered',
          base_chips: 12500,
          tiers: [
            { label: 'Rank #1–5 (Leader Stack)', max_rank: 5, chips: 30000 },
            { label: 'Rank #6–15 (Contender)', max_rank: 15, chips: 22500 },
            { label: 'Rank #16–30 (Challenger)', max_rank: 30, chips: 17500 },
            { label: 'Rank #31–45 (Qualifier)', max_rank: 45, chips: 12500 },
          ],
        },
        bonus_chips: {
          early_bird_enabled: true,
          early_bird_chips: 2500,
          early_bird_minutes_before: 15,
          dealer_addon_enabled: false,
          dealer_addon_fee: 0,
          dealer_addon_chips: 0,
          vip_bonus_enabled: false,
          vip_bonus_chips: 0,
        },
        tournament_config: {
          game_variant: 'nlhe',
          format: 'freezeout',
          blind_level_minutes: 20,
          starting_blinds: '100/200',
          big_blind_ante: true,
        },
        payout_config: {
          preset: 'top_10',
          chop_policy: 'final_table_only',
        },
        registration_rules: {
          checkin_opens_minutes: 90,
          checkin_closes_minutes: 15,
          late_reg_allowed: false,
          late_reg_levels: 0,
          alternates_allowed: false,
          alternate_cutoff_level: 0,
          no_show_policy: 'blind_off',
          require_players_card: true,
          require_photo_id: true,
          min_age: 21,
          non_transferable: true,
          must_be_present: true,
          anti_stalling_rule: true,
        },
      }),
    },
  },
  {
    id: 'quarterly-mega-invitational',
    name: 'Quarterly Mega Invitational',
    badge: 'HYBRID MEGA',
    tagline: '80 cash hours OR 500 club points with progressive volume chips up to 50K, cash + Main Event seats.',
    idealFor: 'Marquee Quarterly Retention Event Uniting Cash Grinders And Tournament Regulars.',
    scheduleRule: { kind: 'next_quarter_finale', hour: 12, minute: 0 }, // Quarterly Finale Sat 12:00 PM
    defaults: {
      name: 'Quarterly $25,000 Mega Invitational Freeroll',
      description:
        'Premier quarterly championship uniting the room’s highest-volume cash players and top tournament scorers. Qualify with 80 live cash hours OR 500 club points, and grow your starting stack with every extra hour played.',
      qualification_type: 'hybrid',
      qualification_threshold: 80,
      qualification_period: 'quarterly',
      qualification_game_types: ['all'],
      qualification_min_stakes: 'All Live Cash & MTTs',
      qualification_rules_text:
        'Qualify by logging 80+ live cash hours OR earning 500+ club points during the quarter. Starting Stack: 20,000 base + 250 bonus chips per extra hour above 80 (capped at 50,000). Active VIP/Annual members receive +5,000 loyalty bonus chips. Optional $30 Dealer Appreciation Add-On (+10,000 chips). Top 3 finishers also earn $1,100 Main Event seats. 25-minute deepstack BBA levels.',
      prize_pool: 25000,
      prize_description: '$25,000 Guaranteed ($21,700 Cash + 3 × $1,100 Main Event Seats)',
      max_qualifiers: 150,
      status: 'qualifying',
      settings: buildDefaultFreerollSettings({
        funding_source: 'promo_fund',
        prize_type: 'cash_and_seats',
        prize_seats_count: 3,
        prize_seat_value: 1100,
        hybrid_logic: 'or',
        points_threshold: 500,
        min_sessions: 5,
        points_config: {
          formula: 'hybrid_cash_and_mtt',
          attendance_points: 15,
          on_time_bonus_points: 5,
          itm_bonus_points: 20,
          final_table_bonus_points: 25,
          final_table_size: 9,
          podium_bonus: [60, 40, 25],
          knockout_points: 5,
          sqrt_scale: 30,
          buyin_weight_enabled: true,
          points_per_cash_hour: 10,
          stake_multipliers: { low: 1.0, mid: 1.5, high: 2.0 },
        },
        stack_config: {
          mode: 'per_unit',
          base_chips: 20000,
          unit_bonus_chips: 250,
          unit_step: 1,
          max_chips_cap: 50000,
          tiers: [],
        },
        bonus_chips: {
          early_bird_enabled: true,
          early_bird_chips: 3000,
          early_bird_minutes_before: 20,
          dealer_addon_enabled: true,
          dealer_addon_fee: 30,
          dealer_addon_chips: 10000,
          vip_bonus_enabled: true,
          vip_bonus_chips: 5000,
        },
        tournament_config: {
          game_variant: 'nlhe',
          format: 'freezeout',
          blind_level_minutes: 25,
          starting_blinds: '100/200',
          big_blind_ante: true,
        },
        payout_config: {
          preset: 'top_10',
          chop_policy: 'icm_allowed',
        },
        registration_rules: {
          checkin_opens_minutes: 90,
          checkin_closes_minutes: 15,
          late_reg_allowed: false,
          late_reg_levels: 0,
          alternates_allowed: true,
          alternate_cutoff_level: 4,
          no_show_policy: 'hold_level_1',
          require_players_card: true,
          require_photo_id: true,
          min_age: 21,
          non_transferable: true,
          must_be_present: true,
          anti_stalling_rule: true,
        },
      }),
    },
  },
  {
    id: 'new-player-welcome',
    name: 'New Player Welcome Freeroll',
    badge: 'NEW MEMBERS',
    tagline: 'First-time visitors (last 30 days) with flat 15K stack, +3K early bird & flat Top 20% payouts.',
    idealFor: 'Converting First-Time Signups Into Repeat Club Regulars With Zero Barrier To Entry.',
    scheduleRule: { kind: 'next_weekday', weekday: 4, hour: 19, minute: 0 }, // Next Thursday 7:00 PM
    defaults: {
      name: 'New Member $1,000 Welcome Freeroll',
      description:
        'Welcoming bi-weekly freeroll exclusively for newly registered members who joined within the last 30 days. Flat starting stacks, friendly payout curve, and fast 15-minute levels.',
      qualification_type: 'new_player',
      qualification_threshold: 1,
      qualification_period: 'biweekly',
      qualification_game_types: ['all'],
      qualification_min_stakes: 'No Minimum Stakes',
      qualification_rules_text:
        'Open to new members who registered within the last 30 days and completed at least 1 club check-in. Every player receives 15,000 starting chips (+3,000 Early Bird chips if checked in 15 min before start). Optional $10 Dealer Appreciation (+5,000 chips). Late registration and alternates open through Level 4 (first break). Valid government ID required.',
      prize_pool: 1000,
      prize_description: '$1,000 Guaranteed (Cash + Tournament Entry Vouchers)',
      max_qualifiers: 80,
      status: 'qualifying',
      settings: buildDefaultFreerollSettings({
        funding_source: 'house_budget',
        prize_type: 'cash_and_seats',
        prize_seats_count: 5,
        prize_seat_value: 100,
        new_player_window_days: 30,
        min_sessions: 1,
        stack_config: {
          mode: 'flat',
          base_chips: 15000,
          tiers: [],
        },
        bonus_chips: {
          early_bird_enabled: true,
          early_bird_chips: 3000,
          early_bird_minutes_before: 15,
          dealer_addon_enabled: true,
          dealer_addon_fee: 10,
          dealer_addon_chips: 5000,
          vip_bonus_enabled: false,
          vip_bonus_chips: 0,
        },
        tournament_config: {
          game_variant: 'nlhe',
          format: 'freezeout',
          blind_level_minutes: 15,
          starting_blinds: '100/200',
          big_blind_ante: true,
        },
        payout_config: {
          preset: 'top_15_flat',
          chop_policy: 'even_allowed',
        },
        registration_rules: {
          checkin_opens_minutes: 60,
          checkin_closes_minutes: 0,
          late_reg_allowed: true,
          late_reg_levels: 4,
          alternates_allowed: true,
          alternate_cutoff_level: 4,
          no_show_policy: 'forfeit_at_start',
          require_players_card: true,
          require_photo_id: true,
          min_age: 21,
          non_transferable: true,
          must_be_present: true,
          anti_stalling_rule: false,
        },
      }),
    },
  },
  {
    id: 'high-hand-splash-freeroll',
    name: 'High-Hand & Promo Splash Freeroll',
    badge: 'HIGH HAND + BOUNTY',
    tagline: 'Hit a monthly High Hand or Splash Pot to qualify; repeat hits stack +5K chips each + $50 KO bounties.',
    idealFor: 'Supercharging Cash-Table Excitement And Rewarding Promo Winners With A Bounty Finale.',
    scheduleRule: { kind: 'last_sunday_month', hour: 15, minute: 0 }, // Last Sunday of month 3:00 PM
    defaults: {
      name: 'Monthly $5,000 High-Hand & Bounty Freeroll',
      description:
        'Action-packed bounty freeroll for every player who hits a qualifying High Hand, Royal Flush, Aces Cracked, or Mystery Splash during the month. Multiple hits stack additional starting chips!',
      qualification_type: 'high_hand',
      qualification_threshold: 1,
      qualification_period: 'monthly',
      qualification_game_types: ['nlhe', 'plo'],
      qualification_min_stakes: '$1/$2+ Promotional Tables',
      qualification_rules_text:
        'Hit any qualifying High Hand (Aces Full of Tens or better, both hole cards playing) or promo splash during the calendar month to earn a freeroll seat. Stack Tiers: 1 Hit = 12,000 chips; 2 Hits = 17,000 chips; 3 Hits = 22,000 chips; 4+ Hits = 27,000 chips. Includes $50 cash bounty per player eliminated! Final Table (Top 9) cash payouts.',
      prize_pool: 5000,
      prize_description: '$5,000 Guaranteed + $50 Cash Bounty Per Knockout (Promo Drop Funded)',
      max_qualifiers: 72,
      status: 'qualifying',
      settings: buildDefaultFreerollSettings({
        funding_source: 'promo_fund',
        prize_type: 'cash',
        stack_config: {
          mode: 'tiered',
          base_chips: 12000,
          tiers: [
            { label: '1 Qualifying Hit', min_value: 1, chips: 12000 },
            { label: '2 Qualifying Hits', min_value: 2, chips: 17000 },
            { label: '3 Qualifying Hits', min_value: 3, chips: 22000 },
            { label: '4+ Qualifying Hits', min_value: 4, chips: 27000 },
          ],
        },
        bonus_chips: {
          early_bird_enabled: true,
          early_bird_chips: 2000,
          early_bird_minutes_before: 15,
          dealer_addon_enabled: true,
          dealer_addon_fee: 20,
          dealer_addon_chips: 5000,
          vip_bonus_enabled: false,
          vip_bonus_chips: 0,
        },
        tournament_config: {
          game_variant: 'nlhe',
          format: 'bounty',
          blind_level_minutes: 15,
          starting_blinds: '100/200',
          big_blind_ante: true,
          bounty_amount: 50,
        },
        payout_config: {
          preset: 'final_table_9',
          chop_policy: 'final_table_only',
        },
        registration_rules: {
          checkin_opens_minutes: 60,
          checkin_closes_minutes: 15,
          late_reg_allowed: false,
          late_reg_levels: 0,
          alternates_allowed: true,
          alternate_cutoff_level: 3,
          no_show_policy: 'forfeit_at_start',
          require_players_card: true,
          require_photo_id: true,
          min_age: 21,
          non_transferable: true,
          must_be_present: true,
          anti_stalling_rule: true,
        },
      }),
    },
  },
];

export function getFreerollTemplateById(id) {
  return FREEROLL_TEMPLATES.find((t) => t.id === id) || null;
}

/**
 * Builds a complete editable form/API object from one of the 5 templates.
 */
export function buildFreerollDraftFromTemplate(templateId, now = new Date()) {
  const tpl = getFreerollTemplateById(templateId);
  if (!tpl) return null;
  const d = tpl.defaults;
  return {
    template_id: tpl.id,
    name: d.name,
    description: d.description,
    qualification_type: d.qualification_type,
    qualification_threshold: String(d.qualification_threshold ?? ''),
    qualification_period: d.qualification_period,
    qualification_game_types: [...(d.qualification_game_types || ['nlhe'])],
    qualification_min_stakes: d.qualification_min_stakes || '',
    qualification_rules_text: d.qualification_rules_text || '',
    qualification_start: '',
    qualification_end: '',
    scheduled_date: computeNextScheduledLocal(tpl.scheduleRule, now),
    prize_pool: String(d.prize_pool ?? ''),
    prize_description: d.prize_description || '',
    max_qualifiers: d.max_qualifiers ? String(d.max_qualifiers) : '',
    status: d.status || 'qualifying',
    settings: normalizeFreerollSettings(d.settings),
  };
}
