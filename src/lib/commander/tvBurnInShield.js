/**
 * 24/7 Wall TV Burn-In Pixel-Orbiting & After-Hours Auto-Dim Shield (P2-26).
 *
 * Pure deterministic calculations driven by existing clock/poll ticks (no extra
 * timers), keeping static OLED/LED borders from burning in and automatically
 * dimming wall displays during closed room hours.
 */

/**
 * Compute a smooth perimeter pixel-orbit offset around `[-maxPx, +maxPx]` over
 * `cycleMs` so static borders and high-contrast edges never rest on one pixel.
 *
 * @param {number} timestampMs
 * @param {{ maxPx?: number, cycleMs?: number }} [options]
 * @returns {{ dx: number, dy: number, transform: string }}
 */
export function computeBurnInPixelOrbit(timestampMs, { maxPx = 2, cycleMs = 180_000 } = {}) {
  const rawMax = Number(maxPx);
  const safeMax = Number.isFinite(rawMax) && rawMax >= 0 ? rawMax : 2;
  if (safeMax === 0) {
    return { dx: 0, dy: 0, transform: 'translate3d(0px, 0px, 0)' };
  }
  const safeCycle = Number.isFinite(Number(cycleMs)) && Number(cycleMs) >= 1000
    ? Number(cycleMs)
    : 180_000;
  const ts = Number.isFinite(Number(timestampMs)) ? Number(timestampMs) : 0;
  const phase = (((ts % safeCycle) + safeCycle) % safeCycle) / safeCycle;

  const side = 2 * safeMax;
  const perimeter = 4 * side;
  const pos = phase * perimeter;

  let x = 0;
  let y = 0;
  if (pos < side) {
    x = -safeMax + pos;
    y = -safeMax;
  } else if (pos < 2 * side) {
    x = safeMax;
    y = -safeMax + (pos - side);
  } else if (pos < 3 * side) {
    x = safeMax - (pos - 2 * side);
    y = safeMax;
  } else {
    x = -safeMax;
    y = safeMax - (pos - 3 * side);
  }

  const clampRound = (val) => {
    const clamped = Math.max(-safeMax, Math.min(safeMax, val));
    const rounded = Number(clamped.toFixed(2));
    return rounded === 0 ? 0 : rounded;
  };

  const dx = clampRound(x);
  const dy = clampRound(y);
  return {
    dx,
    dy,
    transform: `translate3d(${dx}px, ${dy}px, 0)`,
  };
}

function resolveHourInTimeZone(dateObj, timeZone) {
  const validDate = dateObj instanceof Date && Number.isFinite(dateObj.getTime())
    ? dateObj
    : new Date(Number.isFinite(Number(dateObj)) ? Number(dateObj) : Date.now());
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'America/Chicago',
      hour: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(validDate);
    const hourPart = parts.find((p) => p.type === 'hour');
    const parsed = Number(hourPart?.value);
    if (Number.isFinite(parsed)) return parsed % 24;
  } catch {
    /* fall back to UTC/local Date hours if invalid IANA timezone passed */
  }
  return validDate.getHours();
}

/**
 * Compute after-hours auto-dim state for 24/7 wall TVs according to room
 * operating hours in the venue's IANA timezone.
 *
 * Supports overnight poker schedules (e.g., `openHour = 10`, `closeHour = 4` ->
 * after-hours from 04:00 to 09:59) as well as same-day schedules (`openHour < closeHour`)
 * and 24-hour rooms (`openHour === closeHour`).
 *
 * @param {{
 *   now?: Date | number,
 *   openHour?: number,
 *   closeHour?: number,
 *   timeZone?: string,
 *   closedOpacity?: number,
 * }} [options]
 * @returns {{ isAfterHours: boolean, opacity: number, brightnessFilter: string, localHour: number }}
 */
export function computeAfterHoursDimState({
  now = new Date(),
  openHour = 10,
  closeHour = 4,
  timeZone = 'America/Chicago',
  closedOpacity = 0.38,
} = {}) {
  const safeOpen = ((Math.floor(Number(openHour) || 0) % 24) + 24) % 24;
  const safeClose = ((Math.floor(Number(closeHour) || 0) % 24) + 24) % 24;
  const rawOpacity = Number(closedOpacity);
  const safeClosedOpacity = Number.isFinite(rawOpacity)
    ? Math.min(1, Math.max(0.1, rawOpacity))
    : 0.38;

  const localHour = resolveHourInTimeZone(now, timeZone);

  let isAfterHours = false;
  if (safeOpen !== safeClose) {
    if (safeOpen > safeClose) {
      // Overnight schedule (e.g. open 10:00 -> close 04:00): closed between [04:00, 10:00)
      isAfterHours = localHour >= safeClose && localHour < safeOpen;
    } else {
      // Same-day schedule (e.g. open 09:00 -> close 23:00): closed outside [09:00, 23:00)
      isAfterHours = localHour < safeOpen || localHour >= safeClose;
    }
  }

  const opacity = isAfterHours ? safeClosedOpacity : 1;
  const brightnessFilter = isAfterHours ? `brightness(${safeClosedOpacity})` : 'none';
  return {
    isAfterHours,
    opacity,
    brightnessFilter,
    localHour,
  };
}
