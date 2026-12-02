/**
 * Client-side version-skew & stale-chunk recovery for Club Commander floor
 * tablets, kiosks, and TV displays (2026-12-02).
 *
 * Pure helpers are owned upstream in `@smarter-poker/commander-shared/lib/commander/versionSkew`
 * (PR #103) and re-exported here; this module adds the browser `useEffect` listener.
 */
import {
  VERSION_HEADER,
  RELOAD_COOLDOWN_MS,
  RELOAD_STORAGE_KEY,
  isChunkLoadError,
  isVersionSkewed,
  canAttemptSkewReload,
  triggerSafeReload,
  extractResponseVersion,
} from '@smarter-poker/commander-shared/lib/commander/versionSkew';

export {
  VERSION_HEADER,
  RELOAD_COOLDOWN_MS,
  RELOAD_STORAGE_KEY,
  isChunkLoadError,
  isVersionSkewed,
  canAttemptSkewReload,
  triggerSafeReload,
  extractResponseVersion,
};

/**
 * Install global chunk-error + periodic visibility version-skew recovery in the browser.
 * Safe no-op during SSR. Returns a cleanup function for React `useEffect`.
 */
export function installVersionSkewRecovery({ currentVersion, pollIntervalMs = 5 * 60 * 1000 } = {}) {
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
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      const headerVersion = extractResponseVersion(res);
      let serverVersion = headerVersion;
      if (!serverVersion && res.ok) {
        const body = await res.json().catch(() => null);
        serverVersion = body?.version || null;
      }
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
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (currentVersion && currentVersion !== 'local' && currentVersion !== 'dev' && pollIntervalMs > 0) {
    timer = window.setInterval(checkServerVersion, pollIntervalMs);
  }

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (timer) window.clearInterval(timer);
  };
}
