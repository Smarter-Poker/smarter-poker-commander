/**
 * True when the browser is currently running fullscreen or standalone kiosk PWA.
 */
export function isFullscreenActive(doc, win) {
  if (doc) {
    if (
      doc.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement
    ) {
      return true;
    }
  }
  if (win) {
    try {
      if (win.matchMedia?.('(display-mode: fullscreen)')?.matches) return true;
      if (win.matchMedia?.('(display-mode: standalone)')?.matches) return true;
      if (win.navigator?.standalone) return true;
      if (win.__COMMANDER_NATIVE_TV_KIOSK__ === true) return true;
    } catch {
      // ignore matchMedia errors on restricted environments
    }
  }
  return false;
}


/** A document reload discards Silk's user-granted fullscreen session. */
export function shouldPreserveTvDocument(doc, win) {
  if (!doc?.querySelector?.('[data-tv-stage-viewport]') || !win) return false;
  if (win.__COMMANDER_NATIVE_TV_KIOSK__ === true) return false;
  try {
    const browserFullscreen = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement || doc.mozFullScreenElement || doc.msFullscreenElement);
    if (win.matchMedia?.('(display-mode: standalone)')?.matches || win.navigator?.standalone) return false;
    if (!browserFullscreen && win.matchMedia?.('(display-mode: fullscreen)')?.matches) return false;
  } catch { /* Restricted display-mode API: retain the browser checks below. */ }
  return isFullscreenActive(doc, win) || /Silk\/|\bAFT[A-Z0-9]+\b|FireTV|Fire TV/i.test(win.navigator?.userAgent || '');
}

export function markTvUpdatePending(win, version = '') {
  if (!win) return;
  win.__commanderTvTelemetry = {
    ...(win.__commanderTvTelemetry || {}),
    update_pending: true,
    ...(version ? { pending_version: version } : {}),
  };
}
