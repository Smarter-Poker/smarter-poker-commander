/**
 * Reward rule version history helpers (2026-12-14, Phase 4).
 *
 * ruleChangeAuthor: the attribution columns every update of
 * commander_venue_reward_rules carries; the trigger from
 * 20261214184912_commander_reward_staff_tools.sql copies them into the version
 * row and clears them on the live row.
 *
 * describeRuleChanges: plain words for the history drawer.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ruleChangeAuthor(staff, via) {
  return {
    changed_by_staff_id: UUID.test(String(staff?.id || '')) ? staff.id : null,
    changed_by_name: String(staff?.display_name || staff?.name || 'Staff').slice(0, 120),
    changed_via: ['rules', 'loyalty', 'restore'].includes(via) ? via : '',
  };
}

const FIELD_LABELS = {
  enabled: 'Program On',
  program_name: 'Program Name',
  template_key: 'Template',
  tier_count: 'Tier Count',
  points_per_hour: 'Points Per Hour',
  points_per_tournament: 'Points Per Tournament',
  promo_multiplier: 'Promo Multiplier',
  promo_multiplier_label: 'Promo Label',
  reset_cadence: 'Season Reset',
  max_session_hours: 'Session Cap Hours',
  gold_points: 'Tier 2 Points',
  platinum_points: 'Tier 3 Points',
  vip_points: 'Tier 4 Points',
  tier5_points: 'Tier 5 Points',
  standard_label: 'Tier 1 Name',
  gold_label: 'Tier 2 Name',
  platinum_label: 'Tier 3 Name',
  vip_label: 'Tier 4 Name',
  tier5_label: 'Tier 5 Name',
  promo_schedule: 'Bonus Windows',
  game_multipliers: 'Game Multipliers',
  streak_days: 'Streak Days',
  streak_bonus: 'Streak Bonus',
  referral_bonus: 'Referral Bonus',
  birthday_bonus: 'Birthday Bonus',
  store_enabled: 'Rewards Store',
  publish_on_public_page: 'Public Page',
};

function titleFromKey(key) {
  return String(key).split('_').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

function shortValue(value) {
  if (value === null || value === undefined || value === '') return 'None';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? 'Rule' : 'Rules'}`;
  if (typeof value === 'object') return 'Changed';
  const text = String(value);
  return text.length > 24 ? `${text.slice(0, 23)}...` : text;
}

/** [{ key, label, from, to }] for a version's `changes` object, labelled fields first. */
export function describeRuleChanges(changes) {
  if (!changes || typeof changes !== 'object') return [];
  const keys = Object.keys(changes).filter((k) => k !== 'revision');
  keys.sort((a, b) => (FIELD_LABELS[a] ? 0 : 1) - (FIELD_LABELS[b] ? 0 : 1) || a.localeCompare(b));
  return keys.map((key) => ({
    key,
    label: FIELD_LABELS[key] || titleFromKey(key),
    from: shortValue(changes[key]?.from),
    to: shortValue(changes[key]?.to),
  }));
}

export function versionSourceLabel(changedVia) {
  if (changedVia === 'restore') return 'Restore';
  if (changedVia === 'loyalty') return 'Loyalty Settings';
  if (changedVia === 'rules') return 'Rewards Rules';
  return 'Other Change';
}
