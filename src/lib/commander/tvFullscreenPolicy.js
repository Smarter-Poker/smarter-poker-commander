export { shouldPreserveTvDocument } from './versionSkew';

// TV diagnostics stay in the TV bundle rather than every staff page.
export function markTvUpdatePending(win) {
  if (!win) return;
  const telemetry = win.__commanderTvTelemetry ||= {};
  telemetry.update_pending = true;
}

/** A board with no good data for this long is failing: a waiting release may be its cure. */
export const SILK_FAILING_AFTER_MS = 5 * 60_000;
/** Out of fullscreen for this long is how the TV is being used, not a passing toolbar. */
export const SILK_WINDOWED_AFTER_MS = 10 * 60_000;

/**
 * A healthy Silk TV in fullscreen keeps its page across releases: a reload drops the fullscreen
 * and sound a person allowed with the remote. When that has nothing to lose, keeping the old page
 * only strands the TV on it (2026-12-22: two room TVs could not receive their own repair):
 *  - the board has had no good data for five minutes and stays that way, or
 *  - the TV has been out of fullscreen for ten minutes and sound was never allowed.
 * Call only after the server has just answered, so a network outage never causes a reload.
 */
export function silkMayRefresh(win, nowMs = Date.now()) {
  if (!win) return false;
  const telemetry = win.__commanderTvTelemetry || {};
  if (telemetry.is_fullscreen === false) win.__commanderTvWindowedSince ||= nowMs;
  else win.__commanderTvWindowedSince = 0;
  const feed = win.__commanderTvFeedHealth || {};
  const good = Number(feed.last_good_at) || 0;
  const failed = Date.parse(feed.last_error_at || '') || 0;
  const stale = good ? nowMs - good >= SILK_FAILING_AFTER_MS : Boolean(failed);
  // A stick waking from sleep looks stale until its next refresh lands. Failing means stale at two
  // looks at least a minute apart with nothing good in between.
  const seen = win.__commanderTvStaleSeen;
  if (!stale) win.__commanderTvStaleSeen = null;
  else if (!seen || seen.good !== good) win.__commanderTvStaleSeen = { good, at: nowMs };
  else if (nowMs - seen.at >= 60_000) return true;
  const since = win.__commanderTvWindowedSince;
  return Boolean(since && nowMs - since >= SILK_WINDOWED_AFTER_MS && telemetry.audio_unlocked !== true);
}


/** Native UA is available before the injected bridge flag on the first frame. */
export function isNativeTvKiosk(win) {
  if (!win) return false;
  try {
    return win.__COMMANDER_NATIVE_TV_KIOSK__ === true || /CommanderTvKiosk\//i.test(String(win.navigator?.userAgent || ''));
  } catch { return false; }
}

export function hasBrowserFullscreenElement(doc) {
  return Boolean(doc && (doc.fullscreenElement || doc.webkitFullscreenElement || doc.mozFullScreenElement || doc.msFullscreenElement));
}

/** Actual browser, installed standalone, or native window fullscreen state. */
export function isFullscreenActive(doc, win) {
  if (hasBrowserFullscreenElement(doc) || isNativeTvKiosk(win)) return true;
  if (win) {
    try {
      if (win.matchMedia?.('(display-mode: fullscreen)')?.matches) return true;
      if (win.matchMedia?.('(display-mode: standalone)')?.matches) return true;
      if (win.navigator?.standalone) return true;
    } catch { /* Restricted display-mode API. */ }
  }
  return false;
}
