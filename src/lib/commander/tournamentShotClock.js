import { buildShotClockSettingsPatch, normalizeShotClockConfig } from './tournamentAnalytics';

const FIELDS = [
  ['enabled', 'shot_clock_enabled'],
  ['seconds', 'shot_clock_seconds'],
  ['time_bank_chips', 'shot_clock_time_banks'],
  ['time_bank_seconds', 'shot_clock_time_bank_seconds'],
];
const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const BEFORE_START = new Set(['draft', 'scheduled', 'registration', 'registering']);

export function tournamentHasStarted(tournament) {
  return Boolean(tournament?.actual_start)
    || (typeof tournament?.status === 'string' && !BEFORE_START.has(tournament.status.toLowerCase()));
}

export function tournamentShotClockEnableLocked(tournament) {
  return tournamentHasStarted(tournament) && !normalizeShotClockConfig(tournament).enabled;
}

export function tournamentShotClockTransitionError(tournament, changes) {
  if (!hasTournamentShotClockSettings(changes) || !tournamentShotClockEnableLocked(tournament)) return null;
  const next = tournamentShotClockSettingsPatch(tournament?.settings, changes);
  if (!next.shot_clock.enabled) return null;
  const error = new Error('Shot Clock Must Be Enabled Before The Tournament Starts');
  error.code = 'SHOT_CLOCK_LOCKED';
  return error;
}

export function hasTournamentShotClockSettings(settings) {
  return object(settings) && (own(settings, 'shot_clock') || FIELDS.some(([, flat]) => own(settings, flat)));
}

/** Validate supplied settings before the shared reader can coerce/clamp them. */
export function validateTournamentShotClockSettings(settings, { allowRemoval = false } = {}) {
  if (!hasTournamentShotClockSettings(settings)) return null;
  const nested = settings.shot_clock;
  if (own(settings, 'shot_clock') && !(allowRemoval && nested === null) && !object(nested)) {
    return 'Shot Clock Must Be An Object';
  }
  const validate = (field, value) => {
    if (allowRemoval && value === null) return null;
    if (field === 'enabled') return typeof value === 'boolean' ? null : 'Shot Clock Enabled Must Be True Or False';
    const isBanks = field === 'time_bank_chips';
    const min = isBanks ? 0 : 10;
    const max = isBanks ? 20 : 120;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      return `${isBanks ? 'Time Bank Chips' : field === 'time_bank_seconds' ? 'Time Bank Seconds' : 'Shot Clock Seconds'} Must Be A Whole Number From ${min} To ${max}`;
    }
    return null;
  };
  for (const [field, flat] of FIELDS) {
    if (own(settings, flat)) {
      const error = validate(field, settings[flat]);
      if (error) return error;
    }
    if (object(nested) && own(nested, field)) {
      const error = validate(field, nested[field]);
      if (error) return error;
    }
  }
  if (object(nested) && own(nested, 'time_banks')) {
    const error = validate('time_bank_chips', nested.time_banks);
    if (error) return error;
  }
  if (object(nested) && own(nested, 'device_target') && nested.device_target !== 'table_tablet') {
    return 'Shot Clocks Run On Table Tablets';
  }
  return null;
}

/** Keep both existing representations in sync, deriving partial edits from the fresh row. */
export function tournamentShotClockSettingsPatch(settings, changes) {
  if (!hasTournamentShotClockSettings(changes)) return { ...changes };
  const nested = object(changes.shot_clock) ? changes.shot_clock : {};
  const defaults = normalizeShotClockConfig();
  const newEnabled = own(nested, 'enabled') ? nested.enabled : changes.shot_clock_enabled;
  const cfg = changes.shot_clock === null
    ? { ...defaults }
    : hasTournamentShotClockSettings(settings)
      ? normalizeShotClockConfig(settings)
      : normalizeShotClockConfig({ shot_clock: { enabled: newEnabled === true } });

  for (const [field, flat] of FIELDS) {
    let value;
    if (own(nested, field)) value = nested[field];
    else if (field === 'time_bank_chips' && own(nested, 'time_banks')) value = nested.time_banks;
    else if (own(changes, flat)) value = changes[flat];
    else continue;
    cfg[field] = value === null ? defaults[field] : value;
  }
  const patch = buildShotClockSettingsPatch(cfg);
  return {
    ...changes,
    ...patch,
    ...(!patch.shot_clock.enabled ? { fleet_shot_clock_active: false } : {}),
  };
}

export function requireTournamentShotClock(settings) {
  if (normalizeShotClockConfig(settings).enabled) return;
  const error = new Error('Enable The Shot Clock In Tournament Settings Before Using It');
  error.code = 'SHOT_CLOCK_DISABLED';
  throw error;
}
