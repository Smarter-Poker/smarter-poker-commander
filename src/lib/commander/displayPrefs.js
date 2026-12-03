/**
 * TV Display Accessibility, Overscan & OLED Burn-In Protection Preferences
 *
 * Persisted per-display device in localStorage so wall TVs in bright casino
 * rooms or 24/7 OLED/LED lobbies can independently toggle:
 *  - High-Contrast / Color-Blind Safe palette (distinct markers + high contrast)
 *  - TV Overscan Safe-Area Margin (0% | 2.5% | 5% for legacy HDMI monitors)
 *  - OLED Burn-In Pixel-Shift (gentle periodic 2px micro-orbit)
 */

export const DISPLAY_PREFS_KEY = 'commander_tv_display_prefs_v1';

export const DEFAULT_DISPLAY_PREFS = Object.freeze({
  highContrast: false,
  overscanPct: 0, // 0 | 2.5 | 5
  burnInShift: false,
});

export const OVERSCAN_OPTIONS = Object.freeze([0, 2.5, 5]);

export function loadDisplayPrefs(scope = 'default') {
  if (typeof window === 'undefined') return { ...DEFAULT_DISPLAY_PREFS };
  try {
    const raw = window.localStorage.getItem(`${DISPLAY_PREFS_KEY}:${scope}`);
    if (!raw) return { ...DEFAULT_DISPLAY_PREFS };
    const parsed = JSON.parse(raw);
    const overscanPct = OVERSCAN_OPTIONS.includes(Number(parsed?.overscanPct))
      ? Number(parsed.overscanPct)
      : 0;
    return {
      highContrast: Boolean(parsed?.highContrast),
      overscanPct,
      burnInShift: Boolean(parsed?.burnInShift),
    };
  } catch {
    return { ...DEFAULT_DISPLAY_PREFS };
  }
}

export function saveDisplayPrefs(prefs, scope = 'default') {
  const sanitized = {
    highContrast: Boolean(prefs?.highContrast),
    overscanPct: OVERSCAN_OPTIONS.includes(Number(prefs?.overscanPct)) ? Number(prefs.overscanPct) : 0,
    burnInShift: Boolean(prefs?.burnInShift),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(`${DISPLAY_PREFS_KEY}:${scope}`, JSON.stringify(sanitized));
    } catch {
      // ignore storage errors
    }
  }
  return sanitized;
}

const PIXEL_SHIFT_OFFSETS = Object.freeze([
  { x: 0, y: 0 },
  { x: 2, y: 0 },
  { x: 2, y: 2 },
  { x: 0, y: 2 },
  { x: -2, y: 2 },
  { x: -2, y: 0 },
  { x: -2, y: -2 },
  { x: 0, y: -2 },
]);

export function getBurnInShiftOffset(stepIndex, enabled) {
  if (!enabled) return { x: 0, y: 0 };
  const idx = Math.abs(Math.floor(Number(stepIndex) || 0)) % PIXEL_SHIFT_OFFSETS.length;
  return PIXEL_SHIFT_OFFSETS[idx];
}

export function buildDisplayContainerStyle(prefs, shiftStep = 0) {
  const p = prefs || DEFAULT_DISPLAY_PREFS;
  const offset = getBurnInShiftOffset(shiftStep, Boolean(p.burnInShift));
  const style = {};
  if (p.overscanPct > 0) {
    style.padding = `${p.overscanPct}vh ${p.overscanPct}vw`;
    style.boxSizing = 'border-box';
  }
  if (offset.x !== 0 || offset.y !== 0) {
    style.transform = `translate3d(${offset.x}px, ${offset.y}px, 0)`;
    style.transition = 'transform 1.2s ease';
  }
  if (p.highContrast) {
    style.filter = 'contrast(1.18) saturate(1.1)';
  }
  return style;
}

export default {
  DISPLAY_PREFS_KEY,
  DEFAULT_DISPLAY_PREFS,
  OVERSCAN_OPTIONS,
  loadDisplayPrefs,
  saveDisplayPrefs,
  getBurnInShiftOffset,
  buildDisplayContainerStyle,
};
