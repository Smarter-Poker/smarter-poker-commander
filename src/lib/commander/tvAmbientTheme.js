/**
 * Day / Late-Night Ambient Luminance Curves for Wall TVs
 *
 * Resolves whether a wall display should apply daytime glare-fighting crispness
 * ('day'), late-night dim-room glare reduction ('night'), or no curve ('off')
 * based on deviceConfig.config.ambient_mode, URL ?ambient=, and venue timezone.
 */

export const TV_AMBIENT_MODES = Object.freeze(['auto', 'day', 'night', 'off']);
export const DEFAULT_DAY_START_HOUR = 7;
export const DEFAULT_NIGHT_START_HOUR = 19;

function extractLocalHour(nowInput, timeZone) {
  const d = nowInput instanceof Date ? nowInput : new Date(nowInput || Date.now());
  if (Number.isNaN(d.getTime())) return 12;

  if (timeZone && typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(d);
      const hr = Number(parts.find((p) => p.type === 'hour')?.value);
      if (Number.isFinite(hr)) return ((hr % 24) + 24) % 24;
    } catch {
      // Fallback to local clock when an unknown IANA zone is provided.
    }
  }
  return d.getHours();
}

/**
 * Resolve effective ambient luminance curve for a TV display.
 *
 * @param {object} [opts]
 * @param {'auto'|'day'|'night'|'off'|string} [opts.mode='auto']
 * @param {Date|number|string} [opts.now=new Date()]
 * @param {string} [opts.timeZone='America/Chicago']
 * @param {number} [opts.dayStartHour=7]
 * @param {number} [opts.nightStartHour=19]
 * @returns {'day'|'night'|'off'}
 */
export function resolveTvAmbientMode({
  mode = 'auto',
  now = new Date(),
  timeZone = 'America/Chicago',
  dayStartHour = DEFAULT_DAY_START_HOUR,
  nightStartHour = DEFAULT_NIGHT_START_HOUR,
} = {}) {
  const clean = String(mode || 'auto').trim().toLowerCase();
  if (clean === 'off' || clean === 'none' || clean === 'disabled') return 'off';
  if (clean === 'day') return 'day';
  if (clean === 'night') return 'night';

  const startDay = Number.isFinite(Number(dayStartHour)) ? Math.max(0, Math.min(23, Number(dayStartHour))) : DEFAULT_DAY_START_HOUR;
  const startNight = Number.isFinite(Number(nightStartHour)) ? Math.max(0, Math.min(23, Number(nightStartHour))) : DEFAULT_NIGHT_START_HOUR;
  const hour = extractLocalHour(now, timeZone);

  if (startDay < startNight) {
    return hour >= startDay && hour < startNight ? 'day' : 'night';
  }
  return hour >= startDay || hour < startNight ? 'day' : 'night';
}

export default {
  TV_AMBIENT_MODES,
  DEFAULT_DAY_START_HOUR,
  DEFAULT_NIGHT_START_HOUR,
  resolveTvAmbientMode,
};
