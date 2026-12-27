/**
 * Dealer Tablet Ergonomics, Table-Spotlight High-Contrast Mode & Palm/Spill Touch Debounce (P2-27).
 *
 * Enforces:
 *  - One-handed 56px+ minimum thumb-zone target height for primary dealer controls
 *  - 320ms per-action touch-debounce guard blocking wet-felt palm brushes and accidental double-taps
 *  - Overhead LED glare-proof #SMARTERDESIGN high-contrast tokens (#000000 / #FFFFFF / #1054AE / #F2F7FF)
 */

export const DEALER_THUMB_TARGET_MIN_PX = 56;
export const DEALER_TOUCH_DEBOUNCE_MS = 320;
export const SPOTLIGHT_STORAGE_KEY = 'commander_dealer_spotlight_contrast';

/**
 * Create a per-action timestamp touch guard that blocks duplicate taps or palm
 * brushes within `windowMs` (default 320ms) while allowing distinct action keys
 * simultaneously.
 *
 * The returned guard is directly callable (`guard('seat:1') -> boolean`) and
 * also exposes `.allow(key, nowMs)`, `.wrap(key, handler)`, and `.reset()`.
 *
 * @param {number} [windowMs=DEALER_TOUCH_DEBOUNCE_MS]
 */
export function createDealerTouchGuard(windowMs = DEALER_TOUCH_DEBOUNCE_MS) {
  const safeWindowMs = Number.isFinite(Number(windowMs)) && Number(windowMs) >= 0
    ? Number(windowMs)
    : DEALER_TOUCH_DEBOUNCE_MS;
  const lastTapByAction = new Map();

  function allow(actionKey = 'default', nowMs = Date.now()) {
    const key = String(actionKey || 'default');
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const prev = lastTapByAction.get(key);
    if (prev !== undefined && now - prev >= 0 && now - prev < safeWindowMs) {
      return false;
    }
    if (lastTapByAction.size > 256) {
      lastTapByAction.clear();
    }
    lastTapByAction.set(key, now);
    return true;
  }

  allow.allow = allow;
  allow.windowMs = safeWindowMs;
  allow.reset = (actionKey) => {
    if (actionKey === undefined) {
      lastTapByAction.clear();
      return;
    }
    lastTapByAction.delete(String(actionKey));
  };
  allow.wrap = (actionKey, fn) => (...args) => {
    if (!allow(actionKey)) return undefined;
    return typeof fn === 'function' ? fn(...args) : undefined;
  };

  return allow;
}

/**
 * Return overhead LED glare-proof high-contrast CSS custom properties and root
 * surface tokens when Table-Spotlight Contrast Mode is enabled.
 *
 * @param {boolean} enabled
 * @returns {Record<string, string>}
 */
export function getSpotlightContrastVars(enabled) {
  if (!enabled) return {};
  return {
    '--dealer-spotlight-bg': '#000000',
    '--dealer-spotlight-surface': '#000000',
    '--dealer-spotlight-fg': '#FFFFFF',
    '--dealer-spotlight-accent': '#1054AE',
    '--dealer-spotlight-focus': '#FFFFFF',
    '--dealer-spotlight-border': '#F2F7FF',
    backgroundColor: '#000000',
    color: '#FFFFFF',
  };
}

export function readStoredSpotlightContrast(storage = typeof window !== 'undefined' ? window.localStorage : null) {
  if (!storage) return false;
  try {
    return storage.getItem(SPOTLIGHT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeStoredSpotlightContrast(enabled, storage = typeof window !== 'undefined' ? window.localStorage : null) {
  const next = Boolean(enabled);
  if (storage) {
    try {
      if (next) storage.setItem(SPOTLIGHT_STORAGE_KEY, '1');
      else storage.removeItem(SPOTLIGHT_STORAGE_KEY);
    } catch {
      /* ignore storage restrictions */
    }
  }
  return next;
}
