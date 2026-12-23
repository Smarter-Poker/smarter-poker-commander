/**
 * Room TV behaviour shared by every TV screen under /commander/displays
 * (2026-12-11).
 *
 * 1. Ride out short outages: a screen keeps its last good board on screen when
 *    a refresh fails and, once that board is older than 90 seconds, shows a
 *    small "Updated N Min Ago" note. The note goes away on the next good
 *    refresh. Screens never blank or put an error over a board that has loaded.
 * 2. Quiet reload after a release: the screen polls Commander's health route
 *    and, when the deployed version differs from the one it loaded with,
 *    reloads once at a quiet moment (no takeover on screen, no finite
 *    animation running), at most once per version per browser tab.
 */
import { useCallback, useEffect, useState } from 'react';
import { shouldPreserveTvDocument, markTvUpdatePending, silkMayRefresh } from './tvFullscreenPolicy';
import {
  COMMANDER_HEALTH_PATH,
  extractVerifiedHealthVersion,
} from './versionSkew';
import { shouldDeferBrowserFullscreenReload } from './tvViewportFit';

export const TV_STALE_AFTER_MS = 90_000;
export const TV_STALE_TICK_MS = 15_000;
export const TV_VERSION_POLL_MS = 4 * 60_000;
export const TV_QUIET_RETRY_MS = 15_000;
export const TV_MAX_RELOAD_DEFER_MS = 10 * 60_000;
export const TV_RELOAD_STORAGE_KEY = 'commander_tv_reloaded_for_version';
export const TV_ORBITER_INTERVAL_MS = 4 * 60_000;

/**
 * 8-point +-3px OLED / LED burn-in pixel-shift orbit.
 * Advances once every 4 minutes (full orbit every 32 minutes).
 */
export const TV_ORBITER_POINTS = Object.freeze([
  Object.freeze({ x: 0, y: 0 }),
  Object.freeze({ x: 3, y: 0 }),
  Object.freeze({ x: 3, y: 3 }),
  Object.freeze({ x: 0, y: 3 }),
  Object.freeze({ x: -3, y: 3 }),
  Object.freeze({ x: -3, y: 0 }),
  Object.freeze({ x: -3, y: -3 }),
  Object.freeze({ x: 0, y: -3 }),
]);

/** Pure 8-point +-3px pixel-shift orbiter offset for a step index. */
export function computeOrbiterOffset(step, { enabled = true } = {}) {
  if (!enabled) return { x: 0, y: 0 };
  const idx = Math.abs(Math.floor(Number(step) || 0)) % TV_ORBITER_POINTS.length;
  const pt = TV_ORBITER_POINTS[idx];
  return { x: pt.x, y: pt.y };
}

/**
 * True when the current TV route is an OBS chroma/transparent overlay where
 * pixel shifting would break capture alignment.
 */
export function isObsOverlayUrl(search = '', pathname = '') {
  const pathStr = String(pathname || '').toLowerCase();
  if (pathStr.includes('/stream-overlay') || pathStr.includes('/l-bar')) return true;
  const raw = String(search || '').replace(/^\?/, '');
  if (!raw) return false;
  try {
    const params = new URLSearchParams(raw);
    const ov = String(params.get('overlay') || '').trim().toLowerCase();
    if (ov === '1' || ov === 'true') return true;
    const bg = String(params.get('bg') || '').trim().toLowerCase();
    if (bg === 'transparent' || bg === 'chroma') return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Gently orbits the root TV stage +-3px across 8 points every 4 minutes to
 * prevent OLED/LED burn-in. Honors prefers-reduced-motion, skips OBS overlay
 * URLs (?overlay=1, ?bg=transparent, /stream-overlay), and yields inline
 * transform when TvViewportFitController's CSS keyframe orbit
 * (html[data-tv-burn-in-orbit="1"]) already owns burn-in motion on the stage.
 */
export function useBurnInOrbiter({
  enabled = true,
  intervalMs = TV_ORBITER_INTERVAL_MS,
  search = null,
  pathname = null,
} = {}) {
  const [step, setStep] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [isObsOverlay, setIsObsOverlay] = useState(false);
  const [cssOrbitManaged, setCssOrbitManaged] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const curSearch = search !== null ? search : (window.location?.search || '');
    const curPath = pathname !== null ? pathname : (window.location?.pathname || '');
    setIsObsOverlay(isObsOverlayUrl(curSearch, curPath));

    let mq = null;
    try {
      if (typeof window.matchMedia === 'function') {
        mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        setReducedMotion(Boolean(mq.matches));
      }
    } catch {
      mq = null;
    }

    const onMotionChange = (ev) => setReducedMotion(Boolean(ev?.matches));
    if (mq && typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onMotionChange);
    } else if (mq && typeof mq.addListener === 'function') {
      mq.addListener(onMotionChange);
    }

    const syncCssOrbit = () => {
      try {
        setCssOrbitManaged(
          typeof document !== 'undefined' && document.documentElement?.dataset?.tvBurnInOrbit === '1'
        );
      } catch {
        setCssOrbitManaged(false);
      }
    };
    syncCssOrbit();

    let cssObserver = null;
    if (typeof document !== 'undefined' && document.documentElement && typeof MutationObserver !== 'undefined') {
      cssObserver = new MutationObserver(syncCssOrbit);
      cssObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-tv-burn-in-orbit'],
      });
    }

    return () => {
      if (cssObserver) cssObserver.disconnect();
      if (mq && typeof mq.removeEventListener === 'function') {
        mq.removeEventListener('change', onMotionChange);
      } else if (mq && typeof mq.removeListener === 'function') {
        mq.removeListener(onMotionChange);
      }
    };
  }, [search, pathname]);

  const active = Boolean(enabled && !reducedMotion && !isObsOverlay);
  const jsOrbitActive = Boolean(active && !cssOrbitManaged);

  useEffect(() => {
    if (!jsOrbitActive) {
      setStep(0);
      return undefined;
    }
    const safeMs = Math.max(10_000, Number(intervalMs) || TV_ORBITER_INTERVAL_MS);
    const timer = setInterval(() => {
      setStep((prev) => (prev + 1) % TV_ORBITER_POINTS.length);
    }, safeMs);
    return () => clearInterval(timer);
  }, [jsOrbitActive, intervalMs]);

  const offset = computeOrbiterOffset(step, { enabled: jsOrbitActive });
  const style = jsOrbitActive && (offset.x !== 0 || offset.y !== 0)
    ? {
        transform: `translate3d(${offset.x}px, ${offset.y}px, 0)`,
        transition: 'transform 1.2s ease',
      }
    : {};

  return {
    x: offset.x,
    y: offset.y,
    step,
    active,
    cssOrbitManaged,
    style,
  };
}

const UNVERSIONED = new Set(['', 'local', 'dev', 'unknown']);

/** "Updated 3 Min Ago" once the last good board is older than 90 s, else ''. */
export function tvStaleLabel(lastGoodAt, nowMs) {
  if (!Number.isFinite(lastGoodAt) || !Number.isFinite(nowMs)) return '';
  const age = nowMs - lastGoodAt;
  if (!(age > TV_STALE_AFTER_MS)) return '';
  const minutes = Math.max(1, Math.floor(age / 60_000));
  if (minutes < 60) return `Updated ${minutes} Min Ago`;
  const hours = Math.floor(minutes / 60);
  return `Updated ${hours} ${hours === 1 ? 'Hour' : 'Hours'} Ago`;
}

/**
 * Tracks the last good refresh of a TV board.
 * Call markGood() after a refresh that produced a complete board.
 * `loaded` is true once any board has been shown; screens use it to keep
 * their content and drop error banners after the first load.
 */
export function useTvFreshness() {
  const [lastGoodAt, setLastGoodAt] = useState(null);
  const [nowMs, setNowMs] = useState(0);
  const loaded = lastGoodAt != null;
  const markGood = useCallback(() => {
    const at = Date.now();
    setLastGoodAt(at);
    setNowMs(at);
    if (typeof window !== 'undefined') {
      try {
        window.__commanderTvFeedHealth = {
          last_good_at: at,
          last_error_code: '',
          last_error_at: '',
        };
      } catch { /* ignore */ }
    }
  }, []);
  const markError = useCallback((code = 'FETCH_ERROR') => {
    const at = Date.now();
    if (typeof window !== 'undefined') {
      try {
        const prev = window.__commanderTvFeedHealth && typeof window.__commanderTvFeedHealth === 'object'
          ? window.__commanderTvFeedHealth
          : {};
        window.__commanderTvFeedHealth = {
          ...prev,
          last_error_code: String(code || 'FETCH_ERROR').trim().slice(0, 48),
          last_error_at: new Date(at).toISOString(),
        };
      } catch { /* ignore */ }
    }
  }, []);
  useEffect(() => {
    if (!loaded) return undefined;
    const timer = setInterval(() => setNowMs(Date.now()), TV_STALE_TICK_MS);
    return () => clearInterval(timer);
  }, [loaded]);
  return { loaded, lastGoodAt, staleLabel: tvStaleLabel(lastGoodAt, nowMs), markGood, markError };
}

function normalVersion(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return UNVERSIONED.has(text.toLowerCase()) ? '' : text;
}

/** The version baked into this bundle at build time ('' in local builds). */
export function bundleVersion() {
  return normalVersion(process.env.NEXT_PUBLIC_COMMANDER_VERSION || '');
}

/**
 * True when this tab may reload for `version`. Fails closed: without a
 * readable and writable sessionStorage the screen never reloads, so a locked
 * down browser can never loop.
 */
export function claimTvReload(storage, version) {
  if (!version) return false;
  try {
    if (storage.getItem(TV_RELOAD_STORAGE_KEY) === version) return false;
    storage.setItem(TV_RELOAD_STORAGE_KEY, version);
    return storage.getItem(TV_RELOAD_STORAGE_KEY) === version;
  } catch {
    return false;
  }
}

/** A takeover, emergency notice, identify/interrupt/celebration banner, or finite animation means "not now". */
export function isTvQuiet(doc) {
  try {
    if (doc.querySelector('.tv-takeover-card, [data-tv-busy], [data-tv-emergency], [data-tv-identify-overlay], [data-tv-seat-call-banner], [data-tv-tournament-moment], [data-tv-celebration-overlay], [data-tv-commissioning-grid]')) return false;
    const animations = typeof doc.getAnimations === 'function' ? doc.getAnimations() : [];
    return !animations.some(animation => {
      if (animation.playState !== 'running') return false;
      const target = animation.effect?.target;
      if (target && typeof target.hasAttribute === 'function' && target.hasAttribute('data-tv-orbiter')) {
        return false;
      }
      const end = animation.effect?.getComputedTiming?.().endTime;
      return Number.isFinite(end);
    });
  } catch {
    return true;
  }
}

/**
 * Polls Commander's health route and reloads once, quietly, after a release.
 * The health route is reached as /api/commander/health so a screen opened
 * through smarter.poker/commander/* asks Commander and not the World Hub, and
 * only an answer that names service "smarter-poker-commander" counts.
 */
export function useTvAutoReload({ pollMs = TV_VERSION_POLL_MS, healthPath = COMMANDER_HEALTH_PATH } = {}) {
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    // The app-wide skew check reloads immediately; on a TV this hook owns it.
    window.__commanderTvReloadOwner = (window.__commanderTvReloadOwner || 0) + 1;
    let baseline = bundleVersion();
    let pending = '';
    let held = false; // a release waits on a Silk page; asked again at every poll
    let deferredSince = 0;
    let retry = null;
    let inFlight = null;

    const tryReload = () => {
      retry = null;
      if (!pending) return;
      // Silk keeps its page while that protects something (silkMayRefresh). Native and
      // standalone kiosks remain eligible for automatic release refresh.
      const mayRefresh = silkMayRefresh(window);
      if (!mayRefresh && (shouldDeferBrowserFullscreenReload(document, window) || shouldPreserveTvDocument(document, window))) {
        markTvUpdatePending(window);
        held = true;
        return;
      }
      held = false;
      // Never interrupt an active emergency alert, even past the max defer cap.
      let emergencyActive = false;
      try { emergencyActive = Boolean(document.querySelector('[data-tv-emergency]')); } catch { emergencyActive = false; }
      const waited = deferredSince ? Date.now() - deferredSince : 0;
      if (emergencyActive || (!isTvQuiet(document) && waited < TV_MAX_RELOAD_DEFER_MS)) {
        if (!deferredSince) deferredSince = Date.now();
        retry = setTimeout(tryReload, TV_QUIET_RETRY_MS);
        return;
      }
      const version = pending;
      pending = '';
      let storage = null;
      try { storage = window.sessionStorage; } catch { storage = null; }
      if (storage && claimTvReload(storage, version)) window.location.reload();
    };

    const onFullscreenChange = () => {
      if (pending && !shouldDeferBrowserFullscreenReload(document, window)) {
        tryReload();
      }
    };

    const check = async () => {
      if (inFlight || (pending && !held) || document.visibilityState === 'hidden') return;
      const controller = new AbortController();
      inFlight = controller;
      try {
        const res = await fetch(healthPath, { cache: 'no-store', signal: controller.signal });
        if (!res?.ok) return;
        const body = await res.json().catch(() => null);
        const observed = normalVersion(extractVerifiedHealthVersion(res, body) || '');
        if (!observed) return;
        if (!baseline) { baseline = observed; return; }
        if (observed === baseline) { pending = ''; held = false; return; }
        pending = observed;
        deferredSince = 0;
        tryReload();
      } catch {
        // Offline or a blip: never reload on a failed check.
      } finally {
        if (inFlight === controller) inFlight = null;
      }
    };

    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    check();
    const timer = setInterval(check, pollMs);
    return () => {
      clearInterval(timer);
      if (retry) clearTimeout(retry);
      inFlight?.abort();
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      window.__commanderTvReloadOwner = Math.max(0, (window.__commanderTvReloadOwner || 1) - 1);
    };
  }, [pollMs, healthPath]);
}

/** Both TV behaviours plus the stale note label, for a screen's top component. */
export function useTvScreen() {
  useTvAutoReload();
  return useTvFreshness();
}
