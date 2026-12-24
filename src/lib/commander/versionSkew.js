/**
 * Client-side version-skew & stale-chunk recovery for Club Commander floor
 * tablets, kiosks, and TV displays (2026-12-02).
 *
 * Pure helpers are owned upstream in `@smarter-poker/commander-shared/lib/commander/versionSkew`
 * (PR #103) and re-exported here; this module adds the browser `useEffect` listener.
 */
import {
  VERSION_HEADER,
  COMMANDER_HEALTH_PATH,
  COMMANDER_SERVICE_NAME,
  RELOAD_COOLDOWN_MS,
  RELOAD_STORAGE_KEY,
  isChunkLoadError,
  isVersionSkewed,
  canAttemptSkewReload,
  triggerSafeReload,
  extractResponseVersion,
  extractVerifiedHealthVersion,
} from '@smarter-poker/commander-shared/lib/commander/versionSkew';

/** Keep common staff bundles independent of the full TV geometry module.
 * Browser fullscreen and windowed Silk TV stages retain their document:
 * reloading discards the gesture needed to restore browser fullscreen.
 * Native and installed standalone kiosks own their window and may refresh.
 */
function shouldDeferBrowserFullscreenReload(doc, win) {
  if (!doc || !win) return false;
  const ua = win.navigator?.userAgent;
  if (win.__COMMANDER_NATIVE_TV_KIOSK__ === true || /CommanderTvKiosk\//i.test(ua)) return false;
  const browserFullscreen = doc.fullscreenElement || doc.webkitFullscreenElement || doc.mozFullScreenElement || doc.msFullscreenElement;
  try {
    const installedMode = '(display-mode: standalone)' + (browserFullscreen ? '' : ', (display-mode: fullscreen)');
    if (win.navigator?.standalone || win.matchMedia?.(installedMode)?.matches) return false;
  } catch { /* Restricted display-mode API: retain browser checks. */ }
  // The pairing screen has no board to protect, and must never run an old release.
  return Boolean(browserFullscreen || doc.querySelector?.('[data-tv-stage-viewport]')
    && !doc.querySelector?.('[data-tv-pairing-screen]') && /Silk\/|\bAFT[A-Z0-9]+\b|Fire ?TV/i.test(ua));
}

export { shouldDeferBrowserFullscreenReload as shouldPreserveTvDocument };

export {
  VERSION_HEADER,
  COMMANDER_HEALTH_PATH,
  COMMANDER_SERVICE_NAME,
  RELOAD_COOLDOWN_MS,
  RELOAD_STORAGE_KEY,
  isChunkLoadError,
  isVersionSkewed,
  canAttemptSkewReload,
  triggerSafeReload,
  extractResponseVersion,
  extractVerifiedHealthVersion,
};

/**
 * Install global chunk-error + periodic visibility version-skew recovery in the browser.
 * Safe no-op during SSR. Returns a cleanup function for React `useEffect`.
 */
export function installVersionSkewRecovery({
  currentVersion,
  pollIntervalMs = 5 * 60 * 1000,
  disablePolling = false,
} = {}) {
  if (typeof window === 'undefined') return () => {};

  const attemptReload = () => {
    if (shouldDeferBrowserFullscreenReload(document, window)) return false;
    return triggerSafeReload(window.sessionStorage, () => window.location.reload());
  };

  // A file also fails to load when the internet is down, and a reload then swaps
  // the working page, with what staff typed in it, for the browser's "No
  // Internet" screen (2026-12-24). Reload only once the server has answered:
  // any answer will do, and the next press asks for the file again anyway.
  const recoverMissingFile = async () => {
    if (window.navigator?.onLine === false) return;
    try {
      await fetch(COMMANDER_HEALTH_PATH, { cache: 'no-store' });
    } catch {
      return;
    }
    attemptReload();
  };
  const onError = (event) => {
    if (isChunkLoadError(event?.error || event?.message)) return recoverMissingFile();
    return undefined;
  };
  const onRejection = (event) => {
    if (isChunkLoadError(event?.reason)) return recoverMissingFile();
    return undefined;
  };

  let timer = null;
  const checkServerVersion = async () => {
    if (!currentVersion || currentVersion === 'local' || currentVersion === 'dev') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    // Room TVs reload at a quiet moment through useTvAutoReload (tvScreen.js).
    if (window.__commanderTvReloadOwner > 0) return;
    // Never kick a wall TV actively locked in browser Fullscreen Mode (e.g.
    // Amazon Silk on Fire TV) back to the URL bar for a routine version poll.
    if (shouldDeferBrowserFullscreenReload(document, window)) return;
    try {
      // ALWAYS use `/api/commander/health` (NOT bare `/api/health`) so proxied
      // sessions on `smarter.poker/commander/*` hit Commander rather than
      // World Hub's `/api/health`, AND verify `body.service === 'smarter-poker-commander'`
      // before comparing SHAs so a foreign-service payload can never reload-loop.
      const res = await fetch(COMMANDER_HEALTH_PATH, { cache: 'no-store' });
      if (!res || !res.ok) return;
      const body = await res.json().catch(() => null);
      const serverVersion = extractVerifiedHealthVersion(res, body, COMMANDER_SERVICE_NAME);
      if (isVersionSkewed(currentVersion, serverVersion)) {
        attemptReload();
      }
    } catch {
      // Transient offline / network blip: never reload while offline.
    }
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      checkServerVersion();
    }
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  if (!disablePolling) {
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (currentVersion && currentVersion !== 'local' && currentVersion !== 'dev' && pollIntervalMs > 0) {
      timer = window.setInterval(checkServerVersion, pollIntervalMs);
    }
  }

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    if (!disablePolling) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (timer) window.clearInterval(timer);
  };
}
