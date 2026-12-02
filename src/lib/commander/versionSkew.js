/**
 * Client-side version-skew & stale-chunk recovery for Club Commander floor
 * tablets, kiosks, and TV displays (2026-12-02).
 *
 * Uses the exact same contract as `@smarter-poker/commander-shared/lib/commander/versionSkew`
 * (PR #103) so once upstream merges and syncs, this module re-exports upstream directly.
 */
export const VERSION_HEADER = 'x-commander-version';
export const RELOAD_COOLDOWN_MS = 60_000;
export const RELOAD_STORAGE_KEY = 'commander_skew_reload_at';

export function isChunkLoadError(err) {
  if (!err) return false;
  const name = typeof err === 'object' ? String(err.name || '') : '';
  const msg = typeof err === 'string' ? err : String(err.message || err.reason?.message || err.reason || '');
  return (
    name === 'ChunkLoadError' ||
    /Loading chunk [\w-]+ failed/i.test(msg) ||
    /Loading CSS chunk [\w-]+ failed/i.test(msg) ||
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg)
  );
}

export function isVersionSkewed(currentVersion, observedVersion) {
  const cur = String(currentVersion || '').trim();
  const obs = String(observedVersion || '').trim();
  if (!cur || !obs || cur === 'local' || cur === 'dev' || obs === 'local' || obs === 'dev') {
    return false;
  }
  return cur !== obs;
}

export function canAttemptSkewReload(storage, nowMs = Date.now(), cooldownMs = RELOAD_COOLDOWN_MS) {
  if (!storage || typeof storage.getItem !== 'function') return false;
  try {
    const raw = storage.getItem(RELOAD_STORAGE_KEY);
    if (!raw) return true;
    const prev = Number(raw);
    if (!Number.isFinite(prev)) return true;
    return nowMs - prev >= cooldownMs;
  } catch {
    return false;
  }
}

export function triggerSafeReload(storage, reloadFn, nowMs = Date.now(), cooldownMs = RELOAD_COOLDOWN_MS) {
  if (!canAttemptSkewReload(storage, nowMs, cooldownMs)) {
    return { reloaded: false, reason: 'cooldown' };
  }
  try {
    storage.setItem(RELOAD_STORAGE_KEY, String(nowMs));
  } catch {
    return { reloaded: false, reason: 'storage_unavailable' };
  }
  if (typeof reloadFn === 'function') reloadFn();
  return { reloaded: true, reason: 'reloaded' };
}

export function extractResponseVersion(response) {
  const raw = response?.headers?.get?.(VERSION_HEADER);
  return raw ? String(raw).trim() || null : null;
}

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
