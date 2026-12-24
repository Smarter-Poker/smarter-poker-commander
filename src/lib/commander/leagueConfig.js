/**
 * Poker League Configuration, Industry Templates & Pure Calculation Helpers
 *
 * Stores the complete league specification cleanly inside the existing
 * `commander_leagues.scoring_system` JSONB column while staying 100% backward
 * compatible with legacy string values ('points', 'bounty', 'chips', 'custom')
 * and legacy place-map objects ({ first: 100, second: 70, third: 50 }).
 */

export const LEAGUE_CONFIG_VERSION = 2;

export const DEFAULT_POINTS_BY_PLACE = Object.freeze({
  1: 100,
  2: 70,
  3: 50,
  4: 40,
  5: 30,
  6: 25,
  7: 20,
  8: 15,
  9: 10,
  10: 5,
});

export const POINTS_TABLE_PRESETS = Object.freeze({
  standard: {
    id: 'standard',
    label: 'Standard Top 10',
    points: { 1: 100, 2: 70, 3: 50, 4: 40, 5: 30, 6: 25, 7: 20, 8: 15, 9: 10, 10: 5 },
  },
  top_heavy: {
    id: 'top_heavy',
    label: 'Top-Heavy (WSOP Style)',
    points: { 1: 200, 2: 120, 3: 85, 4: 60, 5: 45, 6: 35, 7: 25, 8: 20, 9: 15, 10: 10 },
  },
  flat_ten: {
    id: 'flat_ten',
    label: 'Flat 10-To-1',
    points: { 1: 10, 2: 9, 3: 8, 4: 7, 5: 6, 6: 5, 7: 4, 8: 3, 9: 2, 10: 1 },
  },
});

export const FORMULA_TYPES = Object.freeze([
  {
    value: 'placement_table',
    label: 'Placement Points Table',
    shortLabel: 'Placement Table',
    description: 'Fixed Points Awarded By Finishing Position (1st Through 10th) Plus Attendance And Optional Bonuses.',
  },
  {
    value: 'field_linear',
    label: 'Field-Size Linear',
    shortLabel: 'Field Linear',
    description: 'Scales With Turnout: (Field Size - Finish + 1) X Multiplier, So Winning A Larger Field Earns More Points.',
  },
  {
    value: 'logarithmic_gpi',
    label: 'GPI / POY Formula (Field + Buy-In)',
    shortLabel: 'GPI / POY Formula',
    description: 'Industry Player Of The Year Curve Combining Field Size, Finishing Rank, And Optional Buy-In Weight.',
  },
  {
    value: 'bounty_ko',
    label: 'Knockout / Bounty Hybrid',
    shortLabel: 'Bounty / KO',
    description: 'Rewards Eliminations With Per-Knockout Points Alongside Attendance And Optional Placement Points.',
  },
  {
    value: 'itm_percentage',
    label: 'ITM & Final Table Ladder',
    shortLabel: 'ITM + Final Table',
    description: 'Awards Attendance, In-The-Money Bonus, Final Table Bonus, And Placement Ladder Points For Deep Runs.',
  },
]);

export const LEAGUE_TYPES = Object.freeze([
  { value: 'card_room', label: 'Card Room / Casino Series' },
  { value: 'bar_pub', label: 'Bar / Pub Social League' },
  { value: 'bounty_club', label: 'Club / Knockout Bounty Series' },
  { value: 'custom', label: 'Custom Poker League' },
]);

export const GAME_VARIANTS = Object.freeze([
  { value: 'NLH', label: "No-Limit Hold'em (NLH)" },
  { value: 'PLO', label: 'Pot-Limit Omaha (PLO)' },
  { value: 'Mixed', label: 'Mixed Games / HORSE' },
  { value: 'Any', label: 'All Tournament Variants' },
]);

export const CADENCE_OPTIONS = Object.freeze([
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Bi-Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'multi_day_series', label: 'Multi-Day Festival / Series' },
  { value: 'custom', label: 'Custom Schedule' },
]);

export const FUNDING_SOURCES = Object.freeze([
  { value: 'withholding', label: 'Buy-In Withholding (% Or $ Per Entry)' },
  { value: 'house_guaranteed', label: 'House Funded / Guaranteed' },
  { value: 'sponsor_bar', label: 'Venue / Sponsor Funded (Free-To-Play)' },
  { value: 'dues', label: 'Season Membership Dues' },
]);

export const QUALIFY_MODES = Object.freeze([
  { value: 'top_n_points', label: 'Top N Leaderboard Players' },
  { value: 'top_pct', label: 'Top % Of Active Field' },
  { value: 'min_points', label: 'Minimum Points Threshold' },
  { value: 'weekly_winners_plus_top_n', label: 'Event Winners + Top N Points' },
]);

export const STACK_MODES = Object.freeze([
  { value: 'base_plus_bonus', label: 'Base Stack + Chips Per Point' },
  { value: 'points_to_chips', label: 'Proportional (Chips Per Point Only)' },
  { value: 'equal_stacks', label: 'Equal Starting Stacks' },
]);

export const TIEBREAKER_OPTIONS = Object.freeze([
  { value: 'wins', label: 'Most 1st-Place Wins' },
  { value: 'cashes', label: 'Most Cashes (ITM)' },
  { value: 'earnings', label: 'Total Season Earnings ($)' },
  { value: 'events_played', label: 'Most Events Played' },
  { value: 'best_finish', label: 'Best Single Finish' },
]);

export const EVENT_FILTER_OPTIONS = Object.freeze([
  { value: 'all_completed', label: 'All Completed Room Tournaments In Season' },
  { value: 'min_buyin', label: 'Only Tournaments Meeting Min Buy-In' },
  { value: 'matching_game_type', label: 'Only Tournaments Matching Game Variant' },
  { value: 'linked_events', label: 'Only Events Scheduled For This League' },
]);

export const DEFAULT_TIEBREAKERS = Object.freeze(['wins', 'cashes', 'earnings', 'events_played']);

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatIsoDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function addDaysIso(startDate, days) {
  const d = new Date(startDate.getTime());
  d.setDate(d.getDate() + days);
  return formatIsoDate(d);
}

export function currentQuarterLabel(now = new Date()) {
  const q = Math.floor(now.getMonth() / 3) + 1;
  return `Q${q} ${now.getFullYear()}`;
}

/**
 * The 3 Industry-Standard One-Click Poker League Templates (100% Editable).
 */
export function buildLeagueTemplates(now = new Date()) {
  const startIso = formatIsoDate(now);
  const quarter = currentQuarterLabel(now);
  const year = now.getFullYear();

  return [
    {
      template_id: 'card_room_quarterly',
      badge: 'Card Room Standard',
      name: `${quarter} Championship League`,
      season: quarter,
      duration_days: 90,
      tagline: '12-Week Card Room Series With GPI Field Scaling, Best-10 Scoring & Championship Freeroll.',
      description: `Quarterly poker room tournament league for ${quarter}. Points scale by field size and finishing position using our Player of the Year curve, counting each player's best 10 events. Top 18 players with at least 4 events qualify for the Quarterly Championship Freeroll with bonus starting chips earned from season points.`,
      highlights: [
        'GPI Field-Scaled Formula + 10 Attendance + 15 Final Table',
        'Best 10 Of 12 Events Count (Auto-Drops 2 Worst Weeks)',
        '10% Nightly Buy-In Withholding -> $5,000 Championship',
        'Top 18 Qualify (Min 4 Events) · 20,000 Base + 100 Chips/Pt',
      ],
      season_start: startIso,
      season_end: addDaysIso(now, 90),
      prize_pool: 5000,
      status: 'active',
      config: {
        version: LEAGUE_CONFIG_VERSION,
        template_id: 'card_room_quarterly',
        league_type: 'card_room',
        mode: 'points',
        formula_type: 'logarithmic_gpi',
        game_variant: 'NLH',
        cadence: 'weekly',
        schedule_note: 'Weekly Main League Events (12-Week Quarter)',
        planned_events: 12,
        event_filter: 'all_completed',
        min_buyin_amount: 0,
        min_players_for_points: 6,
        participation: 10,
        per_knockout: 0,
        final_table_bonus: 15,
        itm_bonus: 10,
        early_bird_bonus: 5,
        linear_multiplier: 2,
        gpi_scale: 40,
        field_size_multiplier: true,
        buyin_multiplier: true,
        points_by_place: { ...DEFAULT_POINTS_BY_PLACE },
        best_n_events: 10,
        drop_lowest_n: 0,
        min_events_to_qualify: 4,
        tiebreakers: ['wins', 'cashes', 'earnings', 'events_played'],
        funding_source: 'withholding',
        withholding_pct: 10,
        withholding_flat: 0,
        season_dues: 0,
        payout_structure: [
          { place: 1, pct: 40, label: '1st Place + Trophy' },
          { place: 2, pct: 25, label: '2nd Place' },
          { place: 3, pct: 15, label: '3rd Place' },
          { place: 4, pct: 10, label: '4th Place' },
          { place: 5, pct: 6, label: '5th Place' },
          { place: 6, pct: 4, label: '6th Place' },
        ],
        championship_enabled: true,
        championship_name: `${quarter} Championship Freeroll`,
        championship_qualify_mode: 'top_n_points',
        championship_qualify_count: 18,
        championship_qualify_pct: 20,
        championship_min_points: 0,
        championship_stack_mode: 'base_plus_bonus',
        championship_base_stack: 20000,
        championship_chips_per_point: 100,
      },
    },
    {
      template_id: 'bar_pub_social',
      badge: 'Free-To-Play Social',
      name: `Bar & Pub Weekly League (${year})`,
      season: `Season 1 - ${year}`,
      duration_days: 112,
      tagline: '16-Week Bar/Pub League Built For Attendance, Loyalty & Tournament Of Champions.',
      description: `Free-to-play 16-week social poker league designed for bars, taverns, and local clubs. Uses Field-Size Linear scoring plus generous attendance and early-bird bonuses so regulars stay in contention all season. Drops each player's 3 lowest weeks and advances weekly winners plus Top 27 points earners into the Venue Tournament of Champions.`,
      highlights: [
        'Field-Size Linear: (Field - Rank + 1) X 2 + 15 Show-Up Pts',
        'Auto-Drops 3 Lowest Weeks · Min 6 Events To Qualify',
        'Venue / Sponsor Funded (Zero Cash Buy-In Required)',
        'Event Winners + Top 27 -> TOC (15,000 Base + 50 Chips/Pt)',
      ],
      season_start: startIso,
      season_end: addDaysIso(now, 112),
      prize_pool: 1000,
      status: 'active',
      config: {
        version: LEAGUE_CONFIG_VERSION,
        template_id: 'bar_pub_social',
        league_type: 'bar_pub',
        mode: 'points',
        formula_type: 'field_linear',
        game_variant: 'NLH',
        cadence: 'weekly',
        schedule_note: 'Weekly Pub Night Games (16-Week Season)',
        planned_events: 16,
        event_filter: 'all_completed',
        min_buyin_amount: 0,
        min_players_for_points: 4,
        participation: 15,
        per_knockout: 0,
        final_table_bonus: 10,
        itm_bonus: 0,
        early_bird_bonus: 5,
        linear_multiplier: 2,
        gpi_scale: 35,
        field_size_multiplier: false,
        buyin_multiplier: false,
        points_by_place: { 1: 100, 2: 80, 3: 65, 4: 55, 5: 45, 6: 35, 7: 25, 8: 20, 9: 15, 10: 10 },
        best_n_events: 0,
        drop_lowest_n: 3,
        min_events_to_qualify: 6,
        tiebreakers: ['wins', 'events_played', 'cashes', 'best_finish'],
        funding_source: 'sponsor_bar',
        withholding_pct: 0,
        withholding_flat: 0,
        season_dues: 0,
        payout_structure: [
          { place: 1, pct: 50, label: 'Champion Trophy + Regional Seat' },
          { place: 2, pct: 30, label: 'Venue Gift Card + TOC Seat' },
          { place: 3, pct: 20, label: 'Venue Gift Card + TOC Seat' },
        ],
        championship_enabled: true,
        championship_name: 'Venue Tournament Of Champions (TOC)',
        championship_qualify_mode: 'weekly_winners_plus_top_n',
        championship_qualify_count: 27,
        championship_qualify_pct: 25,
        championship_min_points: 0,
        championship_stack_mode: 'base_plus_bonus',
        championship_base_stack: 15000,
        championship_chips_per_point: 50,
      },
    },
    {
      template_id: 'knockout_bounty_series',
      badge: 'Action & Knockouts',
      name: `Knockout Bounty Series (${quarter})`,
      season: quarter,
      duration_days: 60,
      tagline: '8-Event Action Series Rewarding Every Knockout Alongside Final Table Placement.',
      description: `High-action 8-event Knockout Bounty League built for poker clubs and private rooms. Combines 25 points per elimination with a full 10-place finish ladder and 10 attendance points so aggressive play is rewarded from hand one. Counts each player's best 6 events toward the Final Table Bounty Finale.`,
      highlights: [
        '25 Pts Per Knockout + Full Top-10 Placement Table + 10 Show-Up',
        'Best 6 Of 8 Events Count · Min 3 Events To Qualify',
        '15% Buy-In Withholding -> $2,500 Final Table Prize Pool',
        'Top 9 Final Table Qualify · 10,000 Base + 150 Chips/Pt',
      ],
      season_start: startIso,
      season_end: addDaysIso(now, 60),
      prize_pool: 2500,
      status: 'active',
      config: {
        version: LEAGUE_CONFIG_VERSION,
        template_id: 'knockout_bounty_series',
        league_type: 'bounty_club',
        mode: 'bounty',
        formula_type: 'bounty_ko',
        game_variant: 'NLH',
        cadence: 'weekly',
        schedule_note: '8-Event Knockout Series (Weekly / Bi-Weekly)',
        planned_events: 8,
        event_filter: 'all_completed',
        min_buyin_amount: 0,
        min_players_for_points: 5,
        participation: 10,
        per_knockout: 25,
        final_table_bonus: 10,
        itm_bonus: 5,
        early_bird_bonus: 0,
        linear_multiplier: 2,
        gpi_scale: 35,
        field_size_multiplier: false,
        buyin_multiplier: false,
        points_by_place: { 1: 100, 2: 75, 3: 55, 4: 40, 5: 30, 6: 25, 7: 20, 8: 15, 9: 10, 10: 5 },
        best_n_events: 6,
        drop_lowest_n: 0,
        min_events_to_qualify: 3,
        tiebreakers: ['wins', 'cashes', 'earnings', 'events_played'],
        funding_source: 'withholding',
        withholding_pct: 15,
        withholding_flat: 0,
        season_dues: 0,
        payout_structure: [
          { place: 1, pct: 50, label: '1st Place + Bounty Belt' },
          { place: 2, pct: 30, label: '2nd Place' },
          { place: 3, pct: 20, label: '3rd Place' },
        ],
        championship_enabled: true,
        championship_name: 'Bounty Hunter Championship Final Table',
        championship_qualify_mode: 'top_n_points',
        championship_qualify_count: 9,
        championship_qualify_pct: 15,
        championship_min_points: 0,
        championship_stack_mode: 'base_plus_bonus',
        championship_base_stack: 10000,
        championship_chips_per_point: 150,
      },
    },
  ];
}

function clampNum(val, fallback, min = 0, max = 1000000) {
  if (val === '' || val === null || val === undefined) return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizePointsByPlace(raw) {
  const base = { ...DEFAULT_POINTS_BY_PLACE };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  // Support legacy { first: 100, second: 70, third: 50 } shape
  const wordMap = {
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5,
    sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  };
  const out = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(raw)) {
    const pos = wordMap[String(k).toLowerCase()] || Number(k);
    const pts = Number(v);
    if (Number.isInteger(pos) && pos >= 1 && pos <= 50 && Number.isFinite(pts) && pts >= 0) {
      out[pos] = Math.round(pts);
      hasAny = true;
    }
  }
  return hasAny ? out : base;
}

function normalizePayoutStructure(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [
      { place: 1, pct: 50, label: '1st Place' },
      { place: 2, pct: 30, label: '2nd Place' },
      { place: 3, pct: 20, label: '3rd Place' },
    ];
  }
  return raw
    .slice(0, 20)
    .map((tier, idx) => ({
      place: Number.isInteger(Number(tier?.place)) && Number(tier.place) > 0 ? Number(tier.place) : idx + 1,
      pct: clampNum(tier?.pct, 0, 0, 100),
      label: typeof tier?.label === 'string' && tier.label.trim() ? tier.label.trim().slice(0, 80) : `${idx + 1} Place`,
    }));
}

function normalizeTiebreakers(raw) {
  const allowed = new Set(TIEBREAKER_OPTIONS.map(t => t.value));
  if (!Array.isArray(raw)) return [...DEFAULT_TIEBREAKERS];
  const deduped = [];
  for (const item of raw) {
    if (allowed.has(item) && !deduped.includes(item)) deduped.push(item);
  }
  return deduped.length > 0 ? deduped : [...DEFAULT_TIEBREAKERS];
}

/**
 * Parse any stored `scoring_system` (legacy string, JSON-encoded string,
 * legacy place-map object, or v2 structured object) into a complete,
 * normalized configuration object safe for both the UI and scoring engine.
 */
function parseLeagueConfigCore(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      try { obj = JSON.parse(trimmed); } catch { obj = trimmed; }
    }
  }

  // Legacy plain string: 'points' | 'bounty' | 'chips' | 'custom'
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    const modeStr = String(obj || 'points').toLowerCase();
    const isBounty = modeStr === 'bounty';
    return {
      version: LEAGUE_CONFIG_VERSION,
      template_id: null,
      league_type: isBounty ? 'bounty_club' : 'card_room',
      mode: isBounty ? 'bounty' : 'points',
      formula_type: isBounty ? 'bounty_ko' : 'placement_table',
      game_variant: 'NLH',
      cadence: 'weekly',
      schedule_note: '',
      planned_events: 12,
      event_filter: 'all_completed',
      min_buyin_amount: 0,
      min_players_for_points: 0,
      participation: 10,
      per_knockout: isBounty ? 25 : 0,
      bounty_include_placement: false,
      final_table_bonus: 0,
      itm_bonus: 0,
      early_bird_bonus: 0,
      linear_multiplier: 2,
      gpi_scale: 40,
      field_size_multiplier: false,
      buyin_multiplier: false,
      points_by_place: { 1: 100, 2: 70, 3: 50, 4: 40, 5: 30, 6: 25, 7: 20, 8: 15, 9: 10 },
      best_n_events: 0,
      drop_lowest_n: 0,
      min_events_to_qualify: 0,
      tiebreakers: [...DEFAULT_TIEBREAKERS],
      funding_source: 'withholding',
      withholding_pct: 10,
      withholding_flat: 0,
      season_dues: 0,
      payout_structure: normalizePayoutStructure(null),
      championship_enabled: false,
      championship_name: 'Season Championship',
      championship_qualify_mode: 'top_n_points',
      championship_qualify_count: 18,
      championship_qualify_pct: 20,
      championship_min_points: 0,
      championship_stack_mode: 'base_plus_bonus',
      championship_base_stack: 20000,
      championship_chips_per_point: 100,
      is_legacy: true,
      legacy_mode: modeStr,
    };
  }

  // Legacy flat place-map object like { first: 100, second: 70, third: 50 }
  const isLegacyFlatPlaceMap = !obj.formula_type && !obj.mode && !obj.points_by_place && (
    obj.first !== undefined || obj.second !== undefined || obj['1'] !== undefined
  );

  const validFormulas = new Set(FORMULA_TYPES.map(f => f.value));
  const rawFormula = String(obj.formula_type || '').toLowerCase();
  const inferredFormula = validFormulas.has(rawFormula)
    ? rawFormula
    : (obj.mode === 'bounty' ? 'bounty_ko' : 'placement_table');

  const pointsByPlace = isLegacyFlatPlaceMap
    ? normalizePointsByPlace(obj)
    : normalizePointsByPlace(obj.points_by_place);

  const validLeagueTypes = new Set(LEAGUE_TYPES.map(t => t.value));
  const validVariants = new Set(GAME_VARIANTS.map(v => v.value));
  const validCadences = new Set(CADENCE_OPTIONS.map(c => c.value));
  const validFunding = new Set(FUNDING_SOURCES.map(f => f.value));
  const validQualify = new Set(QUALIFY_MODES.map(q => q.value));
  const validStack = new Set(STACK_MODES.map(s => s.value));
  const validFilters = new Set(EVENT_FILTER_OPTIONS.map(e => e.value));

  return {
    version: LEAGUE_CONFIG_VERSION,
    template_id: typeof obj.template_id === 'string' ? obj.template_id.slice(0, 64) : null,
    league_type: validLeagueTypes.has(obj.league_type) ? obj.league_type : 'card_room',
    mode: inferredFormula === 'bounty_ko' || obj.mode === 'bounty' ? 'bounty' : 'points',
    formula_type: inferredFormula,
    game_variant: validVariants.has(obj.game_variant) ? obj.game_variant : 'NLH',
    cadence: validCadences.has(obj.cadence) ? obj.cadence : 'weekly',
    schedule_note: typeof obj.schedule_note === 'string' ? obj.schedule_note.slice(0, 140) : '',
    planned_events: clampNum(obj.planned_events, 12, 1, 365),
    event_filter: validFilters.has(obj.event_filter) ? obj.event_filter : 'all_completed',
    min_buyin_amount: clampNum(obj.min_buyin_amount, 0, 0, 100000),
    min_players_for_points: clampNum(obj.min_players_for_points, 0, 0, 500),
    participation: clampNum(obj.participation, 10, 0, 10000),
    per_knockout: clampNum(obj.per_knockout, inferredFormula === 'bounty_ko' ? 25 : 0, 0, 10000),
    bounty_include_placement: obj.bounty_include_placement !== undefined
      ? Boolean(obj.bounty_include_placement)
      : (obj.version === LEAGUE_CONFIG_VERSION && inferredFormula === 'bounty_ko'),
    final_table_bonus: clampNum(obj.final_table_bonus, 0, 0, 10000),
    itm_bonus: clampNum(obj.itm_bonus, 0, 0, 10000),
    early_bird_bonus: clampNum(obj.early_bird_bonus, 0, 0, 10000),
    linear_multiplier: clampNum(obj.linear_multiplier, 2, 0.5, 100),
    gpi_scale: clampNum(obj.gpi_scale, 40, 5, 500),
    field_size_multiplier: Boolean(obj.field_size_multiplier),
    buyin_multiplier: Boolean(obj.buyin_multiplier),
    points_by_place: pointsByPlace,
    best_n_events: clampNum(obj.best_n_events, 0, 0, 200),
    drop_lowest_n: clampNum(obj.drop_lowest_n, 0, 0, 100),
    min_events_to_qualify: clampNum(obj.min_events_to_qualify, 0, 0, 200),
    tiebreakers: normalizeTiebreakers(obj.tiebreakers),
    funding_source: validFunding.has(obj.funding_source) ? obj.funding_source : 'withholding',
    withholding_pct: clampNum(obj.withholding_pct, 10, 0, 50),
    withholding_flat: clampNum(obj.withholding_flat, 0, 0, 500),
    season_dues: clampNum(obj.season_dues, 0, 0, 10000),
    payout_structure: normalizePayoutStructure(obj.payout_structure),
    championship_enabled: Boolean(obj.championship_enabled),
    championship_name: typeof obj.championship_name === 'string' && obj.championship_name.trim()
      ? obj.championship_name.trim().slice(0, 120)
      : 'Season Championship',
    championship_qualify_mode: validQualify.has(obj.championship_qualify_mode) ? obj.championship_qualify_mode : 'top_n_points',
    championship_qualify_count: clampNum(obj.championship_qualify_count, 18, 1, 500),
    championship_qualify_pct: clampNum(obj.championship_qualify_pct, 20, 1, 100),
    championship_min_points: clampNum(obj.championship_min_points, 0, 0, 1000000),
    championship_stack_mode: validStack.has(obj.championship_stack_mode) ? obj.championship_stack_mode : 'base_plus_bonus',
    championship_base_stack: clampNum(obj.championship_base_stack, 20000, 0, 10000000),
    championship_chips_per_point: clampNum(obj.championship_chips_per_point, 100, 0, 1000000),
    is_legacy: false,
  };
}

// ---------------------------------------------------------------------------
// Season operations (2026-12-13, leagues phase 2): enrollment, chop, re-entry,
// guests, rules lock, divisions, teams, awards and hybrid cash-game points.
// Stored in the same scoring_system JSONB, so no league row changes shape and
// every older league reads with these defaults. Per-event exclusions and
// multipliers live in commander_league_event_overrides (one row per event).
// ---------------------------------------------------------------------------
export const ENROLLMENT_MODES = Object.freeze([
  { value: 'auto', label: 'Auto-Enroll Every Entrant' },
  { value: 'opt_in', label: 'Registered League Members Only' },
  { value: 'paid_only', label: 'Paid Members Only' },
]);
export const DEAL_CHOP_RULES = Object.freeze([
  { value: 'official_order', label: 'Official Recorded Finish Order' },
  { value: 'split_equal', label: 'Equal Split Of Remaining Finish Points' },
  { value: 'chip_leader_order', label: 'Chip Leader Gets 1st, Rest Split' },
]);
export const REENTRY_RULES = Object.freeze([
  { value: 'best_finish_only', label: 'Best Finish Only (One Points Entry Per Event)' },
  { value: 'first_entry_only', label: 'First Entry Only Counts' },
]);
export const FIELD_SIZE_BASES = Object.freeze([
  { value: 'unique_players', label: 'Unique Players' },
  { value: 'total_entries', label: 'Total Entries (Re-Entries Count)' },
]);
export const GUEST_RULES = Object.freeze([
  { value: 'hold_slot', label: 'Hold Slot (Members Keep Their Finish)' },
  { value: 'compress_up', label: 'Compress Up (Members Move Up Past Guests)' },
]);
export const GUEST_POLICIES = Object.freeze([
  { value: 'allow_all', label: 'All Entrants Earn Points' },
  { value: 'count_field_skip_points', label: 'Guests Count For Field Size, Skip Points' },
  { value: 'members_only', label: 'Enrolled League Members Only' },
]);
export const EVENT_MULTIPLIERS = Object.freeze([1, 1.5, 2, 3]);

const PLAYER_KEY_RE = /^[pmn]:.{1,200}$/;

/** Follow merge aliases to the surviving player key (cycle-safe). */
export function resolvePlayerAlias(key, aliases) {
  let k = key;
  const seen = new Set();
  while (aliases && aliases[k] && !seen.has(k)) { seen.add(k); k = aliases[k]; }
  return k;
}

/** A league sponsor shown on standings, the TV, the poster, the recap card and the widget. */
export function readSponsor(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
  if (!name) return null;
  const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]{3,300}$/i.test(u.trim()) ? u.trim() : null);
  return {
    name,
    tagline: typeof raw.tagline === 'string' ? raw.tagline.trim().slice(0, 120) : '',
    logo_url: safeUrl(raw.logo_url),
    url: safeUrl(raw.url),
  };
}

function readSeasonExtensions(obj) {
  const o = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  const pick = (list, v, d) => (list.some(x => x.value === v) ? v : d);
  const aliases = {};
  if (o.player_aliases && typeof o.player_aliases === 'object' && !Array.isArray(o.player_aliases)) {
    for (const [from, to] of Object.entries(o.player_aliases).slice(0, 2000)) {
      if (PLAYER_KEY_RE.test(from) && PLAYER_KEY_RE.test(String(to)) && from !== to) aliases[from] = String(to);
    }
  }
  const cancelled = Array.isArray(o.cancelled_weeks)
    ? o.cancelled_weeks
      .filter(w => w && typeof w === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(String(w.date || '')))
      .slice(0, 60)
      .map(w => ({ date: String(w.date), reason: typeof w.reason === 'string' ? w.reason.slice(0, 120) : '' }))
    : [];
  const movedOut = {};
  if (o.moved_out && typeof o.moved_out === 'object' && !Array.isArray(o.moved_out)) {
    for (const [k, v] of Object.entries(o.moved_out).slice(0, 2000)) {
      if (PLAYER_KEY_RE.test(k) && /^[0-9a-f-]{36}$/i.test(String(v))) movedOut[k] = String(v);
    }
  }
  return {
    player_aliases: aliases,
    cancelled_weeks: cancelled,
    moved_out: movedOut,
    dispute_window_hours: clampNum(o.dispute_window_hours, 48, 0, 336),
    sponsor: readSponsor(o.sponsor),
    dues_included_with_membership: Boolean(o.dues_included_with_membership),
    practice: Boolean(o.practice),
    rules_language: o.rules_language === 'es' ? 'es' : 'en',
    enrollment_mode: pick(ENROLLMENT_MODES, o.enrollment_mode, 'auto'),
    dues_required_for_championship: Boolean(o.dues_required_for_championship),
    deal_chop_rule: pick(DEAL_CHOP_RULES, o.deal_chop_rule, 'official_order'),
    reentry_rule: pick(REENTRY_RULES, o.reentry_rule, 'best_finish_only'),
    field_size_basis: pick(FIELD_SIZE_BASES, o.field_size_basis, 'unique_players'),
    max_reentries: clampNum(o.max_reentries, 0, 0, 50),
    freezeout_bonus: clampNum(o.freezeout_bonus, 0, 0, 10000),
    guest_rule: pick(GUEST_RULES, o.guest_rule, 'hold_slot'),
    rules_locked: Boolean(o.rules_locked),
    max_buyin_amount: clampNum(o.max_buyin_amount, 0, 0, 1000000),
    division_name: typeof o.division_name === 'string' ? o.division_name.slice(0, 60) : '',
    teams_enabled: Boolean(o.teams_enabled),
    team_max_size: clampNum(o.team_max_size, 5, 2, 10),
    team_counting_scores: clampNum(o.team_counting_scores, 0, 0, 10),
    awards_enabled: o.awards_enabled === undefined ? true : Boolean(o.awards_enabled),
    cash_points_per_hour: clampNum(o.cash_points_per_hour, 0, 0, 1000),
    max_cash_hours_per_day: clampNum(o.max_cash_hours_per_day, 0, 0, 24),
    high_hand_points: clampNum(o.high_hand_points, 0, 0, 10000),
    leader_bounty_bonus: clampNum(o.leader_bounty_bonus, 0, 0, 10000),
    best_flight_per_day: Boolean(o.best_flight_per_day),
    semi_final_enabled: Boolean(o.semi_final_enabled),
    semi_final_qualify_count: clampNum(o.semi_final_qualify_count, 36, 2, 500),
    parent_league_id: typeof o.parent_league_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(o.parent_league_id.trim())
      ? o.parent_league_id.trim()
      : null,
    public_standings: o.public_standings === undefined ? true : Boolean(o.public_standings),
    divisions_enabled: Boolean(o.divisions_enabled),
    silver_qualify_count: clampNum(o.silver_qualify_count, 20, 0, 500),
    wildcard_seats: clampNum(o.wildcard_seats, 0, 0, 50),
    guest_policy: pick(GUEST_POLICIES, o.guest_policy, 'allow_all'),
    automation: {
      auto_reminders_hours: clampNum(o.automation?.auto_reminders_hours, 0, 0, 72),
      auto_social_recap: Boolean(o.automation?.auto_social_recap),
      auto_cutline_alerts: Boolean(o.automation?.auto_cutline_alerts),
    },
    defending_champion_key: typeof o.defending_champion_key === 'string' && PLAYER_KEY_RE.test(o.defending_champion_key.trim())
      ? o.defending_champion_key.trim()
      : null,
    ...(o.sponsor_metrics && typeof o.sponsor_metrics === 'object' && !Array.isArray(o.sponsor_metrics)
      ? { sponsor_metrics: o.sponsor_metrics }
      : {}),
    ...(Array.isArray(o.roster_requests)
      ? { roster_requests: o.roster_requests.slice(0, 100) }
      : {}),
    ...(o.notification_prefs && typeof o.notification_prefs === 'object' && !Array.isArray(o.notification_prefs)
      ? { notification_prefs: o.notification_prefs }
      : {}),
  };
}

export function parseLeagueConfig(raw) {
  const core = parseLeagueConfigCore(raw);
  let obj = raw;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try { obj = JSON.parse(raw.trim()); } catch { obj = null; }
  }
  return { ...core, ...readSeasonExtensions(obj) };
}

/**
 * Sanitize and prepare a scoring_system payload for DB storage (POST/PUT).
 * Accepts either a legacy string ('points' | 'bounty' | 'chips' | 'custom')
 * or a v2 structured configuration object.
 */
export function sanitizeScoringSystemInput(raw) {
  if (raw === undefined || raw === null || raw === '') return 'points';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      const cfg = parseLeagueConfig(trimmed);
      const { is_legacy: _l, legacy_mode: _m, ...clean } = cfg;
      return clean;
    }
    return trimmed.slice(0, 64);
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const cfg = parseLeagueConfig(raw);
    const { is_legacy: _l, legacy_mode: _m, ...clean } = cfg;
    return clean;
  }
  return 'points';
}

/**
 * Human-readable short label for any scoring_system value (safe in React & TV Displays).
 */
export function getScoringLabel(raw) {
  const cfg = parseLeagueConfig(raw);
  if (cfg.is_legacy) {
    if (cfg.legacy_mode === 'bounty') return 'Bounty / KO';
    if (cfg.legacy_mode === 'chips') return 'Chip Count';
    if (cfg.legacy_mode === 'custom') return 'Custom Points';
    return 'Placement Table';
  }
  const found = FORMULA_TYPES.find(f => f.value === cfg.formula_type);
  return found ? found.shortLabel : 'Placement Table';
}

/**
 * Calculate points for a single event result under a normalized config.
 * Pure, deterministic, used by both the live preview calculator and the
 * server-side `leagueStandings.js` engine.
 */
export function calculateEventPoints(result, configInput, eventContext = {}) {
  const cfg = configInput?.version === LEAGUE_CONFIG_VERSION && configInput?.formula_type
    ? configInput
    : parseLeagueConfig(configInput);

  const rank = Number(result?.finish_position) > 0 ? Number(result.finish_position) : null;
  const fieldSize = Math.max(Number(eventContext.fieldSize) || 0, rank || 0, 1);
  const buyin = Math.max(0, Number(eventContext.buyin) || 0);
  const knockouts = Math.max(0, Number(result?.knockouts) || 0);
  const cashed = Boolean(result?.cashed || (Number(result?.earnings) > 0));

  let pts = Number(cfg.participation) || 0;

  const placePts = rank
    ? (Number(cfg.points_by_place?.[rank] ?? cfg.points_by_place?.[String(rank)] ?? 0) || 0)
    : 0;

  const buyinFactor = cfg.buyin_multiplier && buyin > 0
    ? Math.min(2.5, Math.max(0.75, Math.sqrt(buyin / 100)))
    : 1;

  const fieldFactor = cfg.field_size_multiplier && fieldSize > 0
    ? Math.min(3.0, Math.max(0.75, Math.sqrt(fieldSize / 20)))
    : 1;

  switch (cfg.formula_type) {
    case 'field_linear': {
      if (rank && rank <= fieldSize) {
        const linear = (fieldSize - rank + 1) * (Number(cfg.linear_multiplier) || 1);
        pts += linear * buyinFactor;
      }
      if (cfg.per_knockout > 0) pts += knockouts * cfg.per_knockout;
      break;
    }
    case 'logarithmic_gpi': {
      if (rank && rank <= fieldSize) {
        // GPI / POY style curve: scale * sqrt(fieldSize / rank) * buyinFactor
        const scale = Number(cfg.gpi_scale) || 40;
        const base = scale * Math.sqrt(fieldSize) / Math.sqrt(rank);
        pts += base * buyinFactor;
      }
      if (cfg.per_knockout > 0) pts += knockouts * cfg.per_knockout;
      break;
    }
    case 'bounty_ko': {
      pts += knockouts * (Number(cfg.per_knockout) || 25);
      if (cfg.bounty_include_placement) {
        pts += placePts * fieldFactor * buyinFactor;
      }
      break;
    }
    case 'itm_percentage': {
      pts += placePts * fieldFactor * buyinFactor;
      if (cfg.per_knockout > 0) pts += knockouts * cfg.per_knockout;
      break;
    }
    case 'placement_table':
    default: {
      pts += placePts * fieldFactor * buyinFactor;
      if (cfg.per_knockout > 0) pts += knockouts * cfg.per_knockout;
      break;
    }
  }

  // Final Table bonus (top 9) & ITM cash bonus
  if (cfg.final_table_bonus > 0 && rank && rank <= 9) {
    pts += cfg.final_table_bonus;
  }
  if (cfg.itm_bonus > 0 && cashed) {
    pts += cfg.itm_bonus;
  }
  // Early-bird: registered before the event started (set by the engine from
  // the entry's own timestamps, never typed by staff).
  if (cfg.early_bird_bonus > 0 && result?.early_bird) {
    pts += cfg.early_bird_bonus;
  }
  // Freezeout bonus: played the event on a single entry.
  if (cfg.freezeout_bonus > 0 && Number(result?.entries) === 1) {
    pts += cfg.freezeout_bonus;
  }
  // Leader bounty ("Target On Their Back"): bonus points per elimination of a Top-3 league leader.
  if (cfg.leader_bounty_bonus > 0 && Number(result?.leader_knockouts) > 0) {
    pts += Number(result.leader_knockouts) * cfg.leader_bounty_bonus;
  }
  // Major / double-points event multiplier applies to the whole score.
  const mult = Number(eventContext.multiplier);
  if (Number.isFinite(mult) && mult > 0 && mult !== 1) pts *= mult;

  return Math.max(0, Math.round(pts));
}

/**
 * Compute Championship Final starting stack for a player based on league rules.
 */
export function computeChampionshipStack(points, configInput) {
  const cfg = parseLeagueConfig(configInput);
  if (!cfg.championship_enabled) return null;
  const pts = Math.max(0, Number(points) || 0);
  if (cfg.championship_stack_mode === 'equal_stacks') {
    return Math.round(cfg.championship_base_stack || 20000);
  }
  if (cfg.championship_stack_mode === 'points_to_chips') {
    return Math.round(pts * (cfg.championship_chips_per_point || 100));
  }
  // base_plus_bonus
  return Math.round((cfg.championship_base_stack || 0) + pts * (cfg.championship_chips_per_point || 0));
}

/**
 * Determine whether a ranked standing entry qualifies for the Championship Final.
 */
export function isPlayerQualifiedForChampionship(entry, rank, totalPlayers, configInput) {
  const cfg = parseLeagueConfig(configInput);
  if (!cfg.championship_enabled) return false;
  const eventsPlayed = Number(entry?.events_played) || 0;
  if (cfg.min_events_to_qualify > 0 && eventsPlayed < cfg.min_events_to_qualify) {
    return false;
  }
  const points = Number(entry?.points) || 0;
  const wins = Number(entry?.wins) || 0;
  switch (cfg.championship_qualify_mode) {
    case 'min_points':
      return points >= (cfg.championship_min_points || 0);
    case 'top_pct': {
      const cutoff = Math.max(1, Math.ceil((totalPlayers || 1) * ((cfg.championship_qualify_pct || 20) / 100)));
      return rank <= cutoff;
    }
    case 'weekly_winners_plus_top_n':
      return wins > 0 || rank <= (cfg.championship_qualify_count || 18);
    case 'top_n_points':
    default:
      return rank <= (cfg.championship_qualify_count || 18);
  }
}

/**
 * Format a concise human-readable rules sheet suitable for copying or player display.
 */
export function buildLeagueRulesSummary(league) {
  const cfg = parseLeagueConfig(league?.scoring_system);
  const formula = FORMULA_TYPES.find(f => f.value === cfg.formula_type)?.label || 'Placement Points Table';
  const lines = [
    `${league?.name || 'Poker League'}${league?.season ? ` (${league.season})` : ''}`,
    `Format: ${cfg.game_variant} · ${CADENCE_OPTIONS.find(c => c.value === cfg.cadence)?.label || 'Weekly'} (${cfg.planned_events} Planned Events)`,
    `Season: ${league?.season_start ? String(league.season_start).slice(0, 10) : 'TBD'} To ${league?.season_end ? String(league.season_end).slice(0, 10) : 'TBD'}`,
    `Scoring: ${formula} · ${cfg.participation} Attendance Pts${cfg.per_knockout > 0 ? ` · ${cfg.per_knockout} Pts/KO` : ''}${cfg.final_table_bonus > 0 ? ` · +${cfg.final_table_bonus} Final Table` : ''}${cfg.itm_bonus > 0 ? ` · +${cfg.itm_bonus} ITM` : ''}${cfg.early_bird_bonus > 0 ? ` · +${cfg.early_bird_bonus} Early Bird` : ''}`,
  ];
  if (cfg.best_n_events > 0) {
    lines.push(`Season Cap: Best ${cfg.best_n_events} Event Scores Count`);
  } else if (cfg.drop_lowest_n > 0) {
    lines.push(`Dropped Weeks: Lowest ${cfg.drop_lowest_n} Event Score${cfg.drop_lowest_n === 1 ? '' : 's'} Dropped`);
  }
  if (cfg.min_events_to_qualify > 0) {
    lines.push(`Minimum Attendance: ${cfg.min_events_to_qualify} Events Required To Qualify`);
  }
  if (cfg.best_flight_per_day) {
    lines.push('Double-Header Rule: Best Single Flight Score Per Business Day Counts');
  }
  if (cfg.leader_bounty_bonus > 0) {
    lines.push(`Leader Bounty: +${cfg.leader_bounty_bonus} Bonus Pts For Eliminating A Top-3 League Leader`);
  }
  if (cfg.cash_points_per_hour > 0) {
    lines.push(`Hybrid Cash Points: ${cfg.cash_points_per_hour} Pts/Hr${cfg.max_cash_hours_per_day > 0 ? ` (Max ${cfg.max_cash_hours_per_day} Hrs/Day)` : ''}`);
  }
  if (cfg.semi_final_enabled) {
    lines.push(`Playoff Stage: Top ${cfg.semi_final_qualify_count} Advance To Semi-Final Flights Before Final Table`);
  }
  if (Number(league?.prize_pool) > 0) {
    lines.push(`Projected Prize Pool: $${Number(league.prize_pool).toLocaleString()} (${FUNDING_SOURCES.find(f => f.value === cfg.funding_source)?.label || 'Season Pool'})`);
  }
  if (cfg.championship_enabled) {
    const stackDesc = cfg.championship_stack_mode === 'equal_stacks'
      ? `${cfg.championship_base_stack.toLocaleString()} Equal Stack`
      : cfg.championship_stack_mode === 'points_to_chips'
        ? `${cfg.championship_chips_per_point.toLocaleString()} Chips/Pt`
        : `${cfg.championship_base_stack.toLocaleString()} Base + ${cfg.championship_chips_per_point.toLocaleString()} Chips/Pt`;
    lines.push(`Championship Final: ${cfg.championship_name} · ${QUALIFY_MODES.find(q => q.value === cfg.championship_qualify_mode)?.label || 'Top Qualifiers'} (${cfg.championship_qualify_count}) · ${stackDesc}`);
  }
  lines.push(`Tiebreakers: ${cfg.tiebreakers.map(t => TIEBREAKER_OPTIONS.find(o => o.value === t)?.label || t).join(' > ')}`);
  return lines.join('\n');
}

/**
 * Spanish rules sheet for the printed poster (2026-12-13). Same content as
 * buildLeagueRulesSummary, written in Spanish rather than machine-matched.
 */
const ES = {
  formula: {
    placement_table: 'Tabla De Puntos Por Posición',
    field_linear: 'Lineal Por Tamaño Del Campo',
    logarithmic_gpi: 'Fórmula GPI / POY (Campo + Entrada)',
    bounty_ko: 'Híbrido De Eliminaciones / Recompensas',
    itm_percentage: 'Escalera De Premios Y Mesa Final',
  },
  cadence: { weekly: 'Semanal', biweekly: 'Quincenal', monthly: 'Mensual', multi_day_series: 'Festival / Serie De Varios Días', custom: 'Calendario Personalizado' },
  funding: { withholding: 'Retención De La Entrada', house_guaranteed: 'Garantizado Por La Casa', sponsor_bar: 'Patrocinado (Gratis Para Jugar)', dues: 'Cuotas De Temporada' },
  qualify: { top_n_points: 'Mejores Jugadores De La Tabla', top_pct: 'Mejor Porcentaje Del Campo', min_points: 'Puntos Mínimos', weekly_winners_plus_top_n: 'Ganadores De Evento + Mejores Puntos' },
  tiebreak: { wins: 'Más Victorias', cashes: 'Más Premios (ITM)', earnings: 'Ganancias De Temporada', events_played: 'Más Eventos Jugados', best_finish: 'Mejor Posición' },
};

export function buildLeagueRulesSummaryEs(league) {
  const cfg = parseLeagueConfig(league?.scoring_system);
  const n = (v) => Number(v || 0).toLocaleString('es-US');
  const lines = [
    `${league?.name || 'Liga De Póker'}${league?.season ? ` (${league.season})` : ''}`,
    `Formato: ${cfg.game_variant} · ${ES.cadence[cfg.cadence] || 'Semanal'} (${cfg.planned_events} Eventos Planeados)`,
    `Temporada: ${league?.season_start ? String(league.season_start).slice(0, 10) : 'Por Definir'} A ${league?.season_end ? String(league.season_end).slice(0, 10) : 'Por Definir'}`,
    `Puntuación: ${ES.formula[cfg.formula_type] || ES.formula.placement_table} · ${cfg.participation} Ptos Por Asistencia${cfg.per_knockout > 0 ? ` · ${cfg.per_knockout} Ptos Por Eliminación` : ''}${cfg.final_table_bonus > 0 ? ` · +${cfg.final_table_bonus} Mesa Final` : ''}${cfg.itm_bonus > 0 ? ` · +${cfg.itm_bonus} En Premios` : ''}${cfg.early_bird_bonus > 0 ? ` · +${cfg.early_bird_bonus} Llegada Temprana` : ''}`,
  ];
  if (cfg.best_n_events > 0) lines.push(`Límite De Temporada: Cuentan Los Mejores ${cfg.best_n_events} Resultados`);
  else if (cfg.drop_lowest_n > 0) lines.push(`Semanas Descartadas: Se Descarta${cfg.drop_lowest_n === 1 ? '' : 'n'} ${cfg.drop_lowest_n === 1 ? 'El Peor Resultado' : `Los ${cfg.drop_lowest_n} Peores Resultados`}`);
  if (cfg.min_events_to_qualify > 0) lines.push(`Asistencia Mínima: ${cfg.min_events_to_qualify} Eventos Para Clasificar`);
  if (cfg.best_flight_per_day) lines.push('Regla De Doble Turno: Cuenta El Mejor Resultado Por Día');
  if (cfg.leader_bounty_bonus > 0) lines.push(`Recompensa Al Líder: +${cfg.leader_bounty_bonus} Ptos Por Eliminar A Un Top-3 De La Liga`);
  if (cfg.cash_points_per_hour > 0) lines.push(`Puntos En Efectivo: ${cfg.cash_points_per_hour} Ptos/Hora${cfg.max_cash_hours_per_day > 0 ? ` (Máx ${cfg.max_cash_hours_per_day} Horas/Día)` : ''}`);
  if (cfg.semi_final_enabled) lines.push(`Semifinales: Los Mejores ${cfg.semi_final_qualify_count} Avanzan A Las Semifinales`);
  if (Number(league?.prize_pool) > 0) lines.push(`Bolsa De Premios Proyectada: $${n(league.prize_pool)} (${ES.funding[cfg.funding_source] || 'Bolsa De Temporada'})`);
  if (cfg.championship_enabled) {
    const stack = cfg.championship_stack_mode === 'equal_stacks'
      ? `${n(cfg.championship_base_stack)} Fichas Iguales`
      : cfg.championship_stack_mode === 'points_to_chips'
        ? `${n(cfg.championship_chips_per_point)} Fichas Por Punto`
        : `${n(cfg.championship_base_stack)} Base + ${n(cfg.championship_chips_per_point)} Fichas Por Punto`;
    lines.push(`Final Del Campeonato: ${cfg.championship_name} · ${ES.qualify[cfg.championship_qualify_mode] || 'Mejores Clasificados'} (${cfg.championship_qualify_count}) · ${stack}`);
  }
  lines.push(`Desempates: ${cfg.tiebreakers.map(t => ES.tiebreak[t] || t).join(' > ')}`);
  return lines.join('\n');
}

/**
 * Season state that lives in scoring_system but is owned by the server, not
 * by the rules editor: merges, division moves, cancelled weeks and the lock.
 * The builder edits RULES. These keys are only ever written by their own
 * season actions, so a stale builder copy can never undo a merge, bring a
 * moved player back or un-cancel a week, and a copy of a league (duplicate,
 * template, next season) never inherits them.
 */
export const SEASON_STATE_KEYS = Object.freeze([
  'player_aliases',
  'moved_out',
  'cancelled_weeks',
  'rules_locked',
  'sponsor_metrics',
  'roster_requests',
  'notification_prefs',
]);

/** The rules alone, with every season-state key removed. */
export function rulesOnly(scoring) {
  const s = sanitizeScoringSystemInput(scoring);
  if (!s || typeof s !== 'object') return s;
  const out = { ...s };
  for (const k of SEASON_STATE_KEYS) delete out[k];
  return out;
}

/** Incoming rules with the league's CURRENT season state carried over untouched. */
export function rulesWithSeasonState(incoming, existingScoring) {
  const rules = rulesOnly(incoming);
  if (!rules || typeof rules !== 'object') return rules;
  const prev = parseLeagueConfig(existingScoring);
  const keep = {};
  for (const k of SEASON_STATE_KEYS) if (prev[k] !== undefined) keep[k] = prev[k];
  return sanitizeScoringSystemInput({ ...rules, ...keep });
}

/**
 * Deterministic verification digest of a league's locked scoring rules (safe in
 * both browser and Node without crypto dependencies). Used on official printed
 * rulebook disclosures and audit logs when rules_locked is active.
 */
export function computeLockedRulesDigest(league) {
  const rules = rulesOnly(league?.scoring_system);
  const canonical = JSON.stringify({
    name: league?.name || '',
    season: league?.season || '',
    season_start: league?.season_start ? String(league.season_start).slice(0, 10) : '',
    season_end: league?.season_end ? String(league.season_end).slice(0, 10) : '',
    prize_pool: Number(league?.prize_pool) || 0,
    rules,
  });
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hex = `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`.toUpperCase();
  return `LG-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

/**
 * Pure filter checking whether a tournament qualifies for a league under its
 * configured event_filter, min_players_for_points, buy-in band, and game variant.
 * Lives in leagueConfig.js so client components (e.g. TdLeagueContextStrip)
 * never pull server-only leagueStandings.js / leagueAlerts.js into the browser.
 */
export function matchesEventFilter(cfg, tournament, fieldSize, leagueId = null) {
  if (cfg.is_legacy) return true;
  if (cfg.event_filter === 'linked_events') {
    const linked = tournament?.settings?.league_ids;
    if (!Array.isArray(linked) || !linked.map(String).includes(String(leagueId))) return false;
  }
  if (cfg.min_players_for_points > 0 && fieldSize < cfg.min_players_for_points) return false;
  const buyin = Number(tournament?.buyin_amount) || 0;
  if (cfg.event_filter === 'min_buyin' && cfg.min_buyin_amount > 0 && buyin < cfg.min_buyin_amount) return false;
  // Buy-in division ceiling (e.g. "Daily Grind" under $200).
  if (cfg.max_buyin_amount > 0 && buyin >= cfg.max_buyin_amount) return false;
  if (cfg.event_filter === 'matching_game_type' && cfg.game_variant && cfg.game_variant !== 'Any') {
    const gt = String(tournament?.variant || tournament?.tournament_type || tournament?.name || '').toUpperCase();
    if (gt) {
      if (cfg.game_variant === 'NLH' && !gt.includes('NLH') && !gt.includes('HOLD') && !gt.includes('NO_LIMIT')) return false;
      if (cfg.game_variant === 'PLO' && !gt.includes('PLO') && !gt.includes('OMAHA')) return false;
      if (cfg.game_variant === 'Mixed' && !gt.includes('MIX') && !gt.includes('HORSE')) return false;
    }
  }
  return true;
}

/**
 * Pure Scoring "What-If" Simulator for League Builders: compares 3 canonical
 * 12-week player archetypes under the current scoring rules so owners can verify
 * whether winning beats pure attendance before locking a rulebook.
 */
export function simulateWhatIfSeason(cfgInput, { fieldSize = 40, buyin = 100 } = {}) {
  const cfg = parseLeagueConfig(cfgInput);
  const field = Math.max(6, Number(fieldSize) || 40);
  const bi = Math.max(0, Number(buyin) || 0);
  const scoreRun = (events) => {
    const raw = events.map((ev) => calculateEventPoints(ev, cfg, { fieldSize: field, buyin: bi, multiplier: 1 }));
    let counted = [...raw].sort((a, b) => b - a);
    if (cfg.best_n_events > 0) counted = counted.slice(0, cfg.best_n_events);
    else if (cfg.drop_lowest_n > 0 && counted.length > cfg.drop_lowest_n) counted = counted.slice(0, counted.length - cfg.drop_lowest_n);
    return counted.reduce((sum, p) => sum + p, 0);
  };

  const archetypes = [
    {
      id: 'winner_spike',
      label: '1 Win + 2 Cashes (3 Events)',
      points: scoreRun([
        { finish_position: 1, knockouts: 4, cashed: true, early_bird: true },
        { finish_position: 5, knockouts: 1, cashed: true, early_bird: true },
        { finish_position: 8, knockouts: 0, cashed: true, early_bird: false },
      ]),
    },
    {
      id: 'consistent_grinder',
      label: '8 Attendances, 0 Wins (Min-Cash Twice)',
      points: scoreRun([
        { finish_position: 9, knockouts: 0, cashed: true, early_bird: true },
        { finish_position: 10, knockouts: 1, cashed: true, early_bird: true },
        ...Array.from({ length: 6 }, () => ({ finish_position: Math.min(field, 22), knockouts: 0, cashed: false, early_bird: true })),
      ]),
    },
    {
      id: 'final_table_bounty',
      label: '3 Final Tables + 6 Knockouts (5 Events)',
      points: scoreRun([
        { finish_position: 2, knockouts: 3, cashed: true, early_bird: true },
        { finish_position: 4, knockouts: 2, cashed: true, early_bird: true },
        { finish_position: 6, knockouts: 1, cashed: true, early_bird: false },
        { finish_position: 16, knockouts: 0, cashed: false, early_bird: true },
        { finish_position: 20, knockouts: 0, cashed: false, early_bird: true },
      ]),
    },
  ].sort((a, b) => b.points - a.points);

  return {
    field_size: field,
    buyin: bi,
    archetypes,
    leader_id: archetypes[0]?.id || null,
  };
}

