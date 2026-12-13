export { shouldPreserveTvDocument } from './versionSkew';

// TV diagnostics stay in the TV bundle rather than every staff page.
export function markTvUpdatePending(win) {
  if (!win) return;
  const telemetry = win.__commanderTvTelemetry ||= {};
  telemetry.update_pending = true;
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
