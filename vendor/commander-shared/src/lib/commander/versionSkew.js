/**
 * Client-side Version Skew & Chunk-Load Recovery Utility
 *
 * Pure ESM, zero runtime dependencies. Shared across Club Commander and
 * World Hub to detect stale client bundles after a rolling deployment and
 * perform a cooldown-guarded reload without risking reload loops.
 */

export const VERSION_HEADER = 'x-commander-version';
export const COMMANDER_HEALTH_PATH = '/api/commander/health';
export const COMMANDER_SERVICE_NAME = 'smarter-poker-commander';
export const RELOAD_COOLDOWN_MS = 60_000;
export const RELOAD_STORAGE_KEY = 'commander_skew_reload_at';

const NON_SKEWING_VERSIONS = new Set(['dev', 'local']);

const CHUNK_ERROR_PATTERNS = [
  /ChunkLoadError/i,
  /Loading\s+(?:CSS\s+)?chunk\b[^\n]*failed/i,
  /Failed\s+to\s+fetch\s+dynamically\s+imported\s+module/i,
  /Importing\s+a\s+module\s+script\s+failed/i,
  /error\s+loading\s+dynamically\s+imported\s+module/i,
  /Unable\s+to\s+preload\s+CSS/i,
  /Failed\s+to\s+load\s+script\b[^\n]*\/_next\/static\//i,
];

function extractErrorFields(err) {
  if (!err) return [];
  if (typeof err === 'string') return [err];
  if (typeof err !== 'object') return [];
  if (err.cancelled === true) return [];

  const fields = [];
  if (typeof err.name === 'string') fields.push(err.name);
  if (typeof err.message === 'string') fields.push(err.message);
  if (err.reason && err.reason !== err) {
    fields.push(...extractErrorFields(err.reason));
  }
  if (err.cause && err.cause !== err) {
    fields.push(...extractErrorFields(err.cause));
  }
  return fields;
}

/**
 * Detect Next.js / webpack / dynamic-import / CSS chunk load errors that
 * commonly occur when a live tab tries to lazy-load an asset from a superseded
 * deployment.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
export function isChunkLoadError(err) {
  const fields = extractErrorFields(err);
  if (fields.length === 0) return false;
  return fields.some((text) => CHUNK_ERROR_PATTERNS.some((re) => re.test(text)));
}

/**
 * Determine whether the running client bundle version differs from a server-
 * reported deployment version. Returns false if either version is missing,
 * blank, `'dev'`, or `'local'` (case-insensitive).
 *
 * @param {unknown} currentVersion
 * @param {unknown} observedVersion
 * @returns {boolean}
 */
export function isVersionSkewed(currentVersion, observedVersion) {
  if (typeof currentVersion !== 'string' || typeof observedVersion !== 'string') {
    return false;
  }
  const current = currentVersion.trim();
  const observed = observedVersion.trim();
  if (!current || !observed) return false;
  if (
    NON_SKEWING_VERSIONS.has(current.toLowerCase()) ||
    NON_SKEWING_VERSIONS.has(observed.toLowerCase())
  ) {
    return false;
  }
  return current !== observed;
}

/**
 * Check whether enough time has elapsed since the last skew-triggered reload
 * stored under `commander_skew_reload_at` in `storage` (typically
 * `window.sessionStorage`). Fails closed (`false`) if storage is missing or
 * unreadable so restricted environments cannot enter an infinite reload loop.
 *
 * @param {Pick<Storage, 'getItem'> | null | undefined} storage
 * @param {number} [nowMs=Date.now()]
 * @param {number} [cooldownMs=RELOAD_COOLDOWN_MS]
 * @returns {boolean}
 */
export function canAttemptSkewReload(
  storage,
  nowMs = Date.now(),
  cooldownMs = RELOAD_COOLDOWN_MS,
) {
  if (!storage || typeof storage.getItem !== 'function') {
    return false;
  }

  let raw;
  try {
    raw = storage.getItem(RELOAD_STORAGE_KEY);
  } catch {
    return false;
  }

  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return true;
  }

  const lastAttemptMs = Number(raw);
  if (!Number.isFinite(lastAttemptMs) || lastAttemptMs <= 0) {
    return true;
  }

  const safeCooldown = Number.isFinite(cooldownMs) ? Math.max(0, cooldownMs) : RELOAD_COOLDOWN_MS;
  return nowMs - lastAttemptMs >= safeCooldown;
}

/**
 * Record the reload timestamp in `storage` and invoke `reloadFn()` only if
 * the cooldown has elapsed. Always writes the timestamp before calling
 * `reloadFn()` and fails closed if storage cannot be read or written.
 *
 * @param {Pick<Storage, 'getItem' | 'setItem'> | null | undefined} storage
 * @param {() => void} reloadFn
 * @param {number} [nowMs=Date.now()]
 * @param {number} [cooldownMs=RELOAD_COOLDOWN_MS]
 * @returns {{ reloaded: boolean, reason: string }}
 */
export function triggerSafeReload(
  storage,
  reloadFn,
  nowMs = Date.now(),
  cooldownMs = RELOAD_COOLDOWN_MS,
) {
  if (typeof reloadFn !== 'function') {
    return { reloaded: false, reason: 'no_reload_fn' };
  }
  if (
    !storage ||
    typeof storage.getItem !== 'function' ||
    typeof storage.setItem !== 'function'
  ) {
    return { reloaded: false, reason: 'storage_unavailable' };
  }

  // Verify storage read does not throw before checking cooldown so the reason
  // distinguishes unreadable storage from an active cooldown.
  try {
    storage.getItem(RELOAD_STORAGE_KEY);
  } catch {
    return { reloaded: false, reason: 'storage_unavailable' };
  }

  if (!canAttemptSkewReload(storage, nowMs, cooldownMs)) {
    return { reloaded: false, reason: 'cooldown_active' };
  }

  try {
    storage.setItem(RELOAD_STORAGE_KEY, String(nowMs));
  } catch {
    return { reloaded: false, reason: 'storage_write_failed' };
  }

  reloadFn();
  return { reloaded: true, reason: 'reloaded' };
}

/**
 * Safely extract and trim the `x-commander-version` header from a Fetch
 * Response (or compatible response-like object). Returns `null` if absent,
 * blank, or unreadable.
 *
 * @param {{ headers?: { get?: (name: string) => string | null } } | null | undefined} response
 * @returns {string | null}
 */
export function extractResponseVersion(response) {
  try {
    const raw = response?.headers?.get?.(VERSION_HEADER);
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Extract the server version from a health response ONLY when the JSON body
 * explicitly proves it came from `expectedService` (default:
 * `'smarter-poker-commander'`).
 *
 * Why: when Commander is served through the World Hub origin
 * (`smarter.poker/commander/*`), any accidental fetch to a non-Commander health
 * endpoint returns World Hub's own commit SHA without
 * `service: 'smarter-poker-commander'`. Requiring the service identifier
 * guarantees a foreign-service health payload can never trigger a reload loop.
 *
 * @param {{ headers?: { get?: (name: string) => string | null } } | null | undefined} response
 * @param {unknown} body
 * @param {string} [expectedService=COMMANDER_SERVICE_NAME]
 * @returns {string | null}
 */
export function extractVerifiedHealthVersion(
  response,
  body,
  expectedService = COMMANDER_SERVICE_NAME,
) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  if (typeof expectedService !== 'string' || !expectedService.trim()) {
    return null;
  }
  if (body.service !== expectedService) {
    return null;
  }
  const headerVersion = extractResponseVersion(response);
  if (headerVersion) return headerVersion;
  if (typeof body.version === 'string') {
    const trimmed = body.version.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

/**
 * Keep common staff bundles independent of the full TV geometry module.
 * Browser fullscreen and windowed Silk TV stages retain their document:
 * reloading discards the gesture needed to restore browser fullscreen.
 * Native and installed standalone kiosks own their window and may refresh.
 */
export function shouldPreserveTvDocument(doc, win) {
  if (!doc || !win) return false;
  const ua = win.navigator?.userAgent;
  if (win.__COMMANDER_NATIVE_TV_KIOSK__ === true || /CommanderTvKiosk\//i.test(ua)) return false;
  const browserFullscreen = doc.fullscreenElement || doc.webkitFullscreenElement || doc.mozFullScreenElement || doc.msFullscreenElement;
  try {
    const installedMode = '(display-mode: standalone)' + (browserFullscreen ? '' : ', (display-mode: fullscreen)');
    if (win.navigator?.standalone || win.matchMedia?.(installedMode)?.matches) return false;
  } catch { /* Restricted display-mode API: retain browser checks. */ }
  return Boolean(
    browserFullscreen ||
      (doc.querySelector?.('[data-tv-stage-viewport]') &&
        !doc.querySelector?.('[data-tv-pairing-screen]') &&
        /Silk\/|\bAFT[A-Z0-9]+\b|Fire ?TV/i.test(ua)),
  );
}

/**
 * Install global chunk-error + periodic visibility version-skew recovery in the browser.
 * Safe no-op during SSR. Returns a cleanup function for React `useEffect`.
 */
export function installVersionSkewRecovery({
  currentVersion,
  pollIntervalMs = 5 * 60 * 1000,
  disablePolling = false,
  routerEvents = null,
  healthPath = COMMANDER_HEALTH_PATH,
} = {}) {
  if (typeof window === 'undefined') return () => {};

  const safeTargetUrl = (url) => {
    if (typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
    return trimmed;
  };

  const attemptReload = (targetUrl = null) => {
    if (shouldPreserveTvDocument(document, window)) return false;
    const nextUrl = safeTargetUrl(targetUrl);
    return triggerSafeReload(window.sessionStorage, () => {
      if (nextUrl && typeof window.location?.assign === 'function') {
        window.location.assign(nextUrl);
      } else {
        window.location.reload();
      }
    });
  };

  const recoverMissingFile = async (targetUrl = null) => {
    if (window.navigator?.onLine === false) return;
    try {
      await fetch(healthPath || COMMANDER_HEALTH_PATH, { cache: 'no-store' });
    } catch {
      return;
    }
    attemptReload(targetUrl);
  };
  const onError = (event) => {
    if (isChunkLoadError(event?.error || event?.message)) return recoverMissingFile();
    return undefined;
  };
  const onRejection = (event) => {
    if (isChunkLoadError(event?.reason)) return recoverMissingFile();
    return undefined;
  };
  const onRouteChangeError = (err, url) => {
    if (err && typeof err === 'object' && err.cancelled === true) return undefined;
    if (isChunkLoadError(err)) return recoverMissingFile(url);
    return undefined;
  };

  let timer = null;
  const checkServerVersion = async () => {
    if (!currentVersion || currentVersion === 'local' || currentVersion === 'dev') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (window.__commanderTvReloadOwner > 0) return;
    if (shouldPreserveTvDocument(document, window)) return;
    try {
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
  const canBindRouter =
    routerEvents &&
    typeof routerEvents.on === 'function' &&
    typeof routerEvents.off === 'function';
  if (canBindRouter) {
    routerEvents.on('routeChangeError', onRouteChangeError);
  }
  if (!disablePolling) {
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (currentVersion && currentVersion !== 'local' && currentVersion !== 'dev' && pollIntervalMs > 0) {
      timer = window.setInterval(checkServerVersion, pollIntervalMs);
    }
  }

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    if (canBindRouter) {
      routerEvents.off('routeChangeError', onRouteChangeError);
    }
    if (!disablePolling) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (timer) window.clearInterval(timer);
  };
}

export default {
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
  shouldPreserveTvDocument,
  installVersionSkewRecovery,
};
