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

/**
 * Tiny zero-dependency check kept out of tvViewportFit.js so _app.js pays
 * zero extra First-Load JS on staff routes. Returns true ONLY when a web
 * browser tab (Amazon Silk / Chromium) holds an active HTML5 fullscreen
 * element — never in the native Fire TV Kiosk APK or windowed tabs.
 */
function shouldDeferBrowserFullscreenReload(doc, win) {
  if (!doc || !win) return false;
  try {
    if (win.__COMMANDER_NATIVE_TV_KIOSK__ === true) return false;
    if (/CommanderTvKiosk\//i.test(String(win.navigator?.userAgent || ''))) return false;
  } catch { /* ignore */ }
  return Boolean(
    doc.fullscreenElement ||
    doc.webkitFullscreenElement ||
    doc.mozFullScreenElement ||
    doc.msFullscreenElement
  );
}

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

  const attemptReload = () =>
    triggerSafeReload(window.sessionStorage, () => window.location.reload());

  const onError = (event) => {
    if (isChunkLoadError(event?.error || event?.message)) {
      attemptReload();
    }
  };
  const onRejection = (event) => {
    if (isChunkLoadError(event?.reason)) {
      attemptReload();
    }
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
