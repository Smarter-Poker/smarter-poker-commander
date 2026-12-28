/**
 * Dim-Room High-Contrast & Large-Type Floor Mode (Phase-5 P5-09)
 *
 * SSR-safe `localStorage` persistence + `document.documentElement` attribute
 * wiring (`data-floor-contrast="high"`, `data-floor-text="large"`), paired with
 * WCAG 2.1 AA contrast math helpers so the regression law proves every token
 * pair meets >= 4.5:1 (normal text) and >= 3:1 (large text / UI controls).
 */

export const FLOOR_CONTRAST_STORAGE_KEY = 'commander_floor_contrast';
export const FLOOR_TEXT_STORAGE_KEY = 'commander_floor_text';
export const FLOOR_THEME_CHANGE_EVENT = 'commander:floor-theme-change';

/**
 * Authoritative high-contrast color tokens mirrored in `styles/globals.css`
 * under `:root[data-floor-contrast="high"]`.
 */
export const FLOOR_CONTRAST_TOKENS = Object.freeze({
  bg: '#000000',
  surface: '#081220',
  surface2: '#0E1E33',
  border: '#6A94BD',
  border2: '#8AB4DC',
  text: '#FFFFFF',
  muted: '#DCE8F7',
  subtle: '#C5D8EE',
  accent: '#1B6EF3',
  accentText: '#FFFFFF',
  danger: '#FF4D6D',
  minTouchTargetPx: 44,
});

/**
 * Standard Commander tokens mirrored in `styles/globals.css` `:root`.
 */
export const STANDARD_COMMANDER_TOKENS = Object.freeze({
  bg: '#040D18',
  surface: '#0A1829',
  surface2: '#0F2236',
  border: '#2A4560',
  text: '#F2F7FF',
  muted: '#BDD0E2',
  subtle: '#9FB3C8',
  accent: '#1054AE',
  accentText: '#FFFFFF',
  danger: '#F02849',
});

/**
 * @typedef {{ highContrast: boolean, largeText: boolean }} FloorThemeState
 */

/**
 * Parse a 6-digit hex color string into `[r, g, b]` in 0..255.
 * @param {string} hex
 * @returns {[number, number, number]}
 */
export function parseHexColor(hex) {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new RangeError(`Expected 6-Digit Hex Color, Got "${hex}"`);
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

/**
 * Compute WCAG 2.1 relative luminance for a 6-digit hex color.
 * @param {string} hex
 * @returns {number}
 */
export function relativeLuminance(hex) {
  const [r, g, b] = parseHexColor(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Compute WCAG 2.1 contrast ratio between two hex colors (1..21).
 * @param {string} hexA
 * @param {string} hexB
 * @returns {number}
 */
export function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Verify whether two hex colors meet WCAG 2.1 AA contrast threshold
 * (4.5:1 normal text, 3.0:1 large text / non-text UI components).
 * @param {string} hexA
 * @param {string} hexB
 * @param {{ largeText?: boolean }} [options]
 * @returns {boolean}
 */
export function meetsWcagAA(hexA, hexB, options = {}) {
  const threshold = options.largeText ? 3.0 : 4.5;
  return contrastRatio(hexA, hexB) >= threshold;
}

/**
 * Read persisted Floor Mode preferences safely (SSR-safe).
 * @returns {FloorThemeState}
 */
export function readFloorTheme() {
  if (typeof window === 'undefined') {
    return { highContrast: false, largeText: false };
  }
  try {
    const contrast = window.localStorage.getItem(FLOOR_CONTRAST_STORAGE_KEY);
    const text = window.localStorage.getItem(FLOOR_TEXT_STORAGE_KEY);
    return {
      highContrast: contrast === 'high',
      largeText: text === 'large',
    };
  } catch {
    return { highContrast: false, largeText: false };
  }
}

/**
 * Apply Floor Mode attributes to `document.documentElement`, persist to
 * `localStorage`, and notify listeners on the window.
 * @param {FloorThemeState} state
 * @returns {FloorThemeState}
 */
export function applyFloorTheme(state) {
  const normalized = {
    highContrast: Boolean(state?.highContrast),
    largeText: Boolean(state?.largeText),
  };

  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
    if (normalized.highContrast) root.setAttribute('data-floor-contrast', 'high');
    else root.removeAttribute('data-floor-contrast');

    if (normalized.largeText) root.setAttribute('data-floor-text', 'large');
    else root.removeAttribute('data-floor-text');
  }

  if (typeof window !== 'undefined') {
    try {
      if (normalized.highContrast) window.localStorage.setItem(FLOOR_CONTRAST_STORAGE_KEY, 'high');
      else window.localStorage.removeItem(FLOOR_CONTRAST_STORAGE_KEY);

      if (normalized.largeText) window.localStorage.setItem(FLOOR_TEXT_STORAGE_KEY, 'large');
      else window.localStorage.removeItem(FLOOR_TEXT_STORAGE_KEY);
    } catch {
      /* ignore storage quota / private-mode restrictions */
    }

    try {
      window.dispatchEvent(new CustomEvent(FLOOR_THEME_CHANGE_EVENT, { detail: normalized }));
    } catch {
      /* ignore environments without CustomEvent */
    }
  }

  return normalized;
}

/**
 * Initialize Floor Mode from persisted `localStorage` on client mount.
 * @returns {FloorThemeState}
 */
export function initFloorTheme() {
  return applyFloorTheme(readFloorTheme());
}

/**
 * 1-tap toggle for Dim-Room Floor Mode (high contrast + large type together).
 * @param {FloorThemeState} [current]
 * @returns {FloorThemeState}
 */
export function toggleFloorMode(current) {
  const prev = current || readFloorTheme();
  const nextActive = !(prev.highContrast && prev.largeText);
  return applyFloorTheme({ highContrast: nextActive, largeText: nextActive });
}
