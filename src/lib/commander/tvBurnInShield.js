/**
 * 24/7 Wall TV Burn-In Pixel-Orbiting & After-Hours Auto-Dim Shield (P2-26 & P5-12).
 *
 * Pure deterministic calculations and React hook keeping static OLED/QLED borders
 * from burning in on 24/7 wall displays (bounded integer pixel-orbit with zero
 * sub-pixel text blur and zero layout shift) and automatically dimming wall
 * displays during closed room hours.
 */
import { useEffect, useMemo, useState } from 'react';

export const TV_PIXEL_ORBIT_PERIOD_MS = 240_000;

export const TV_PIXEL_ORBIT_PATH = Object.freeze([
  Object.freeze({ dx: -2, dy: -1 }),
  Object.freeze({ dx: -1, dy: -2 }),
  Object.freeze({ dx: 1, dy: -2 }),
  Object.freeze({ dx: 2, dy: -1 }),
  Object.freeze({ dx: 2, dy: 1 }),
  Object.freeze({ dx: 1, dy: 2 }),
  Object.freeze({ dx: -1, dy: 2 }),
  Object.freeze({ dx: -2, dy: 1 }),
]);

/**
 * Pure deterministic 8-point integer perimeter pixel-orbit offset in `[-2, 2]` px
 * stepping every 30s (`periodMs / 8` = 30,000ms for default 240,000ms period).
 * Integer coordinates prevent sub-pixel text blur and prevent any layout shift.
 *
 * Path:
 *   (-2,-1) -> (-1,-2) -> (1,-2) -> (2,-1) -> (2,1) -> (1,2) -> (-1,2) -> (-2,1)
 *
 * @param {number} nowMs
 * @param {number} [periodMs=240000]
 * @returns {{ dx: number, dy: number }}
 */
export function computeTvPixelOrbitOffset(nowMs, periodMs = TV_PIXEL_ORBIT_PERIOD_MS) {
  const rawPeriod = Number(periodMs);
  const safePeriod = Number.isFinite(rawPeriod) && rawPeriod >= TV_PIXEL_ORBIT_PATH.length
    ? rawPeriod
    : TV_PIXEL_ORBIT_PERIOD_MS;
  const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
  const wrapped = ((ts % safePeriod) + safePeriod) % safePeriod;
  const stepMs = safePeriod / TV_PIXEL_ORBIT_PATH.length;
  const idx = Math.min(
    TV_PIXEL_ORBIT_PATH.length - 1,
    Math.max(0, Math.floor(wrapped / stepMs))
  );
  const point = TV_PIXEL_ORBIT_PATH[idx];
  return { dx: point.dx, dy: point.dy };
}

/**
 * Pure predicate deciding whether the 24/7 Wall-TV Burn-In Shield should be active.
 * Disabled when `prefersReducedMotion === true` or `burnInShieldConfig` explicitly
 * opts out (`false`, `'off'`, `'false'`, `'0'`, `'disabled'`, `'none'`); enabled by
 * default on all 24/7 wall TVs.
 *
 * @param {{ burnInShieldConfig?: unknown, prefersReducedMotion?: boolean }} [options]
 * @returns {boolean}
 */
export function shouldEnableTvBurnInShield({ burnInShieldConfig, prefersReducedMotion = false } = {}) {
  if (prefersReducedMotion === true) return false;
  if (burnInShieldConfig === false || burnInShieldConfig === 0) return false;
  if (typeof burnInShieldConfig === 'string') {
    const norm = burnInShieldConfig.trim().toLowerCase();
    if (norm === 'off' || norm === 'false' || norm === '0' || norm === 'disabled' || norm === 'none') {
      return false;
    }
  }
  if (burnInShieldConfig && typeof burnInShieldConfig === 'object') {
    if (burnInShieldConfig.enabled === false || burnInShieldConfig.active === false) return false;
    if (typeof burnInShieldConfig.mode === 'string' && burnInShieldConfig.mode.trim().toLowerCase() === 'off') {
      return false;
    }
  }
  return true;
}

/**
 * React hook driving the 24/7 Wall-TV OLED/QLED Pixel-Orbit Burn-In Shield.
 * Returns `{ active, dx, dy, orbitStyle }` (`{}` on SSR or when disabled),
 * respects `window.matchMedia('(prefers-reduced-motion: reduce)')` live changes,
 * and cleans up its step interval on unmount.
 *
 * @param {{ enabled?: unknown, burnInShieldConfig?: unknown, periodMs?: number }} [options]
 * @returns {{ active: boolean, dx: number, dy: number, orbitStyle: Record<string, string> }}
 */
export function useTvBurnInShield({
  enabled = true,
  burnInShieldConfig,
  periodMs = TV_PIXEL_ORBIT_PERIOD_MS,
} = {}) {
  const effectiveConfig = burnInShieldConfig !== undefined ? burnInShieldConfig : enabled;
  const [mounted, setMounted] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [offset, setOffset] = useState({ dx: 0, dy: 0 });

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    setMounted(true);

    let mql = null;
    try {
      if (typeof window.matchMedia === 'function') {
        mql = window.matchMedia('(prefers-reduced-motion: reduce)');
      }
    } catch {
      mql = null;
    }

    if (mql) {
      setPrefersReducedMotion(Boolean(mql.matches));
    }

    const onMotionChange = (ev) => {
      setPrefersReducedMotion(Boolean(ev?.matches ?? mql?.matches));
    };

    if (mql) {
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onMotionChange);
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(onMotionChange);
      }
    }

    return () => {
      if (mql) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', onMotionChange);
        } else if (typeof mql.removeListener === 'function') {
          mql.removeListener(onMotionChange);
        }
      }
    };
  }, []);

  const active = mounted && shouldEnableTvBurnInShield({
    burnInShieldConfig: effectiveConfig,
    prefersReducedMotion,
  });

  useEffect(() => {
    if (!active || typeof window === 'undefined') {
      setOffset((prev) => (prev.dx === 0 && prev.dy === 0 ? prev : { dx: 0, dy: 0 }));
      return undefined;
    }

    const safePeriod = Number.isFinite(Number(periodMs)) && Number(periodMs) >= TV_PIXEL_ORBIT_PATH.length
      ? Number(periodMs)
      : TV_PIXEL_ORBIT_PERIOD_MS;
    const stepMs = Math.max(1000, Math.round(safePeriod / TV_PIXEL_ORBIT_PATH.length));

    const tick = () => {
      const next = computeTvPixelOrbitOffset(Date.now(), safePeriod);
      setOffset((prev) => (prev.dx === next.dx && prev.dy === next.dy ? prev : next));
    };

    tick();
    const timer = setInterval(tick, stepMs);
    return () => clearInterval(timer);
  }, [active, periodMs]);

  const orbitStyle = useMemo(() => {
    if (!active) return {};
    return {
      transform: `translate3d(${offset.dx}px, ${offset.dy}px, 0)`,
      willChange: 'transform',
    };
  }, [active, offset.dx, offset.dy]);

  return {
    active,
    dx: active ? offset.dx : 0,
    dy: active ? offset.dy : 0,
    orbitStyle,
  };
}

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
      isAfterHours = localHour >= safeClose && localHour < safeOpen;
    } else {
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
