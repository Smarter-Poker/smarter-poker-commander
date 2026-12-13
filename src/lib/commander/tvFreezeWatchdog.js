/**
 * Client-Side Freeze / Blank-Screen Self-Recovery Watchdog for Wall TVs
 *
 * Pure testable state machine and sessionStorage-capped recovery claimer
 * (max 2 recoveries per hour) mounted inside TvDisplayShell to recover a
 * wedged Fire TV / Smart TV render or sustained (>20s) blank screen.
 *
 * Safety guarantees:
 *  - NEVER fires in staff preview (?preview=1), hidden tabs, or automated
 *    browser runs (navigator.webdriver === true, e.g. 24-hour soak tests).
 *  - Fails closed when sessionStorage is unreadable/unwritable so a locked
 *    browser can never enter a reload loop.
 */

export const WATCHDOG_STORAGE_KEY = 'commander_tv_watchdog_recoveries_v1';
export const WATCHDOG_MAX_RECOVERIES_PER_HOUR = 2;
export const WATCHDOG_WINDOW_MS = 60 * 60 * 1000;
export const WATCHDOG_BLANK_THRESHOLD_MS = 20_000;
export const WATCHDOG_FREEZE_THRESHOLD_MS = 25_000;

/**
 * Evaluate whether a live wall TV is wedged (main-thread stall beyond
 * freezeThresholdMs) or showing a sustained blank screen beyond
 * blankThresholdMs.
 */
export function evaluateWatchdogHealth({
  nowMs = Date.now(),
  lastHeartbeatMs = 0,
  blankSinceMs = null,
  hasVisibleContent = true,
  isHidden = false,
  isPreview = false,
  isWebdriver = false,
  preserveDocument = false,
  freezeThresholdMs = WATCHDOG_FREEZE_THRESHOLD_MS,
  blankThresholdMs = WATCHDOG_BLANK_THRESHOLD_MS,
} = {}) {
  if (isPreview || isWebdriver || isHidden) {
    return {
      healthy: true,
      shouldRecover: false,
      reason: null,
      nextBlankSinceMs: null,
    };
  }

  const now = Number(nowMs);
  const lastBeat = Number(lastHeartbeatMs);
  const freezeLimit = Math.max(5_000, Number(freezeThresholdMs) || WATCHDOG_FREEZE_THRESHOLD_MS);
  const blankLimit = Math.max(5_000, Number(blankThresholdMs) || WATCHDOG_BLANK_THRESHOLD_MS);

  // Amazon Silk / HTML5 browser-fullscreen wall TVs (preserveDocument=true)
  // lose fullscreen permission permanently on any document reload. Never reload
  // them for a transient timer gap / NTP jump while the board is visibly healthy.
  if (
    !preserveDocument &&
    Number.isFinite(now) &&
    Number.isFinite(lastBeat) &&
    lastBeat > 0 &&
    now - lastBeat >= freezeLimit
  ) {
    return {
      healthy: false,
      shouldRecover: true,
      reason: 'main_thread_freeze',
      nextBlankSinceMs: blankSinceMs,
    };
  }

  if (hasVisibleContent) {
    return {
      healthy: true,
      shouldRecover: false,
      reason: null,
      nextBlankSinceMs: null,
    };
  }

  const since = Number.isFinite(Number(blankSinceMs)) && Number(blankSinceMs) > 0
    ? Number(blankSinceMs)
    : now;

  if (Number.isFinite(now) && now - since >= blankLimit) {
    return {
      healthy: false,
      shouldRecover: true,
      reason: 'blank_screen',
      nextBlankSinceMs: since,
    };
  }

  return {
    healthy: true,
    shouldRecover: false,
    reason: null,
    nextBlankSinceMs: since,
  };
}

/**
 * Claim one watchdog recovery slot inside `sessionStorage`, enforcing at most
 * `maxPerHour` (default 2) reloads within any rolling 60-minute window.
 * Fails closed when storage is absent or throws.
 */
export function claimWatchdogRecovery(
  storage,
  {
    nowMs = Date.now(),
    maxPerHour = WATCHDOG_MAX_RECOVERIES_PER_HOUR,
    windowMs = WATCHDOG_WINDOW_MS,
    key = WATCHDOG_STORAGE_KEY,
  } = {}
) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    return { allowed: false, countInWindow: 0 };
  }
  const now = Number(nowMs);
  if (!Number.isFinite(now) || now <= 0) {
    return { allowed: false, countInWindow: 0 };
  }
  const cap = Math.max(1, Math.floor(Number(maxPerHour) || WATCHDOG_MAX_RECOVERIES_PER_HOUR));
  const win = Math.max(60_000, Number(windowMs) || WATCHDOG_WINDOW_MS);

  try {
    const raw = storage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    const existing = Array.isArray(parsed)
      ? parsed.map(Number).filter((ts) => Number.isFinite(ts) && ts > 0 && now - ts < win && ts <= now + 5_000)
      : [];

    if (existing.length >= cap) {
      return { allowed: false, countInWindow: existing.length };
    }

    const updated = [...existing, now];
    const encoded = JSON.stringify(updated);
    storage.setItem(key, encoded);
    const verify = storage.getItem(key);
    if (verify !== encoded) {
      return { allowed: false, countInWindow: existing.length };
    }
    return { allowed: true, countInWindow: updated.length };
  } catch {
    return { allowed: false, countInWindow: 0 };
  }
}

/**
 * Inspect whether the primary TV stage currently renders meaningful visible
 * text or graphical elements (SVG / IMG / CANVAS).
 */
export function hasVisibleTvStageContent(doc) {
  if (!doc || !doc.body) return true;
  try {
    const root = doc.querySelector('[data-tv-stage-canvas]') || doc.body;
    if (!root) return false;
    const text = String(root.textContent || '').replace(/\s+/g, '').trim();
    if (text.length >= 6) return true;
    const mediaCount = root.querySelectorAll('svg, img, canvas').length;
    return mediaCount > 0;
  } catch {
    return true;
  }
}

export default {
  WATCHDOG_STORAGE_KEY,
  WATCHDOG_MAX_RECOVERIES_PER_HOUR,
  WATCHDOG_WINDOW_MS,
  WATCHDOG_BLANK_THRESHOLD_MS,
  WATCHDOG_FREEZE_THRESHOLD_MS,
  evaluateWatchdogHealth,
  claimWatchdogRecovery,
  hasVisibleTvStageContent,
};
