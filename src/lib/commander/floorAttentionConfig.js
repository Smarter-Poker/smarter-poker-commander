/**
 * Lightweight floor-alert configuration constants and pure helpers split from
 * src/lib/commander/floorAttention.js so /commander/settings does not pull the
 * full 42 KB Needs Attention evaluator module onto its first load.
 * src/lib/commander/floorAttention.js re-exports every symbol here.
 */

export const DEFAULT_MAX_SESSION_HOURS = 24;
export const DEFAULT_SEAT_HOLD_ALERT_MINUTES = 15;
export const DEFAULT_MEAL_BREAK_ALERT_MINUTES = 45;
export const DEFAULT_RUNNER_SLA_ALERT_MINUTES = 5;
export const DEFAULT_UNVERIFIED_TOURNAMENT_MINUTES = 10;

export function clampInt(value, min, max, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

/**
 * Resolve per-room Wave 3 floor alert switches and minute thresholds from
 * settings, desk_customization, or tc_config. Defaults stay safe when unset.
 */
export function floorAlertThresholds(source) {
  const src = source && typeof source === 'object'
    ? (source.desk_customization?.tc_config && typeof source.desk_customization.tc_config === 'object'
      ? { ...source.desk_customization.tc_config, ...source }
      : (source.tc_config && typeof source.tc_config === 'object'
        ? { ...source.tc_config, ...source }
        : source))
    : {};
  return {
    floor_alert_overdue_holds_enabled: src.floor_alert_overdue_holds_enabled !== false,
    seat_hold_alert_minutes: clampInt(src.seat_hold_alert_minutes, 5, 120, DEFAULT_SEAT_HOLD_ALERT_MINUTES),
    meal_break_alert_minutes: clampInt(src.meal_break_alert_minutes, 10, 180, DEFAULT_MEAL_BREAK_ALERT_MINUTES),
    floor_alert_runner_sla_enabled: src.floor_alert_runner_sla_enabled !== false,
    runner_sla_alert_minutes: clampInt(src.runner_sla_alert_minutes, 1, 30, DEFAULT_RUNNER_SLA_ALERT_MINUTES),
  };
}
export function extractTabletOps(source) {
  if (!source || typeof source !== 'object') return {};
  const raw = source.tablet_ops ?? source.desk_customization?.tablet_ops;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

export function resolveUnverifiedAlertMinutes(source) {
  if (!source || typeof source !== 'object') return DEFAULT_UNVERIFIED_TOURNAMENT_MINUTES;
  const raw = source.tablet_ops?.unverified_alert_minutes
    ?? source.desk_customization?.tablet_ops?.unverified_alert_minutes
    ?? source.unverified_alert_minutes;
  return clampInt(raw, 3, 60, DEFAULT_UNVERIFIED_TOURNAMENT_MINUTES);
}

export function extractIdSecurity(source) {
  if (!source || typeof source !== 'object') return null;
  const raw = source.id_security ?? source.desk_customization?.id_security;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
}

// Per-room switches (Settings, Waitlist & Floor). A switch that was never
// saved is ON. Floor Calls, Dealer Coverage and Must-Move are always on.
export const FLOOR_ALERT_SWITCHES = [
  { key: 'floor_alert_push_due', label: 'Push Due', description: 'Show Dealers Due A Push, Late Pushes And Double Downs In Needs Attention And Shift Handoff' },
  { key: 'floor_alert_tablets', label: 'Table Tablets', description: 'Show Paired Tablets On Open Tables That Stopped Checking In' },
  { key: 'floor_alert_clocks', label: 'Clocks Running', description: 'Show Timed Seats Running Past The Longest Sitting Counted' },
];

export function floorAlertSwitches(settings) {
  const out = {};
  for (const item of FLOOR_ALERT_SWITCHES) out[item.key] = settings?.[item.key] !== false;
  return out;
}
