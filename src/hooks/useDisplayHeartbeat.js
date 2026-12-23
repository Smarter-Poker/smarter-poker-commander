/**
 * useDisplayHeartbeat
 *
 * Shared hook for all Club Commander TV display pages.
 * Reads ?device_id= from router.query, sends a 45-second heartbeat with live
 * fleet telemetry (app_version, viewport, orientation) to
 * /api/commander/displays/heartbeat, polls /api/commander/displays/:deviceId/config
 * for remote display_mode / rotation / orientation / audio / force_reload_nonce
 * changes, and subscribes to venue Realtime signals so config and force-reload
 * commands take effect in <1s without waiting for the next 45s poll.
 */
import { readReceiver, impressionBatch, acknowledgeImpressions } from '../lib/commander/tvReceiver';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import { commanderFetch } from '../lib/commander/commanderFetch';
import { getStaffSession } from '../lib/commander/clientAuth';
import {
  DEVICE_CREDENTIAL_HEADER,
  clearAllTvCredentials,
  clearTvCredentialIfCurrent,
  acceptTvCredentialRenewal,
  tvCredentialHeaders,
  getTvCredential,
  reconnectTvCredential,
  isTvReceiver,
  tvPairingUrl,
  isDeviceCredentialRefusal,
  TV_CREDENTIAL_REVOKED_EVENT,
} from '../lib/commander/deviceCredentialClient';
import { apiData, asArray } from '../lib/commander/apiShape';
import {
  claimTvForceReload,
  claimTvHardRepair,
  shouldTriggerForceReload,
  resolveTvOrientation,
} from '../lib/commander/displayPrefs';
import {
  updateServerClockOffset,
  getServerClockOffsetMs,
  getSyncedServerNowMs,
  computePhaseLockedSlot,
  msUntilNextPhaseBoundary,
} from '../lib/commander/tvClockSync';
import {
  COMMANDER_HEALTH_PATH,
  extractVerifiedHealthVersion,
} from '../lib/commander/versionSkew';
import { clearTvBoardSnapshots, clearTvMediaCache } from '../lib/commander/tvOfflineCache';
import { playZonePaCallout } from '../lib/commander/tvAudio';
import { useTvRealtime } from '../lib/commander/tvRealtime';
import {
  getCachedDeviceConfig,
  setCachedDeviceConfig,
  prefetchNextTvScreenData,
} from '../lib/commander/tvSessionCache';

const HEARTBEAT_INTERVAL_MS = 45000;
const FORCE_RELOAD_RETRY_MS = 5000;
const FORCE_RELOAD_MAX_DEFER_MS = 10 * 60 * 1000;
// Consecutive sync cycles a screen may stay refused with no saved pairing before it shows its pairing code.
const LOST_PAIRING_CYCLES = 2;

const SCREEN_TO_PATH = {
  waitlist: '/commander/displays/waitlist',
  tables: '/commander/displays/tables',
  promotions: '/commander/displays/promotions',
  high_hand: '/commander/displays/promotions',
  freerolls: '/commander/displays/freerolls',
  announcements: '/commander/displays/announcements',
  dealers: '/commander/displays/dealers',
  leaderboard: '/commander/displays/leaderboard',
  clock: '/commander/displays/live-clock',
  live_clock: '/commander/displays/live-clock',
  combined: '/commander/displays/combined',
  stream_overlay: '/commander/displays/stream-overlay',
  l_bar: '/commander/displays/l-bar',
  'floor-wallboard': '/commander/displays/floor-wallboard',
};

let cachedAppVersion = '';
let versionFetchPromise = null;

function envAppVersion() {
  const rawSha = process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA || '';
  const sha = String(rawSha).trim();
  if (sha && !['local', 'dev', 'unknown'].includes(sha.toLowerCase())) {
    return sha.slice(0, 8);
  }
  const raw = process.env.NEXT_PUBLIC_APP_VERSION || process.env.NEXT_PUBLIC_COMMANDER_VERSION || '';
  const trimmed = String(raw).trim();
  return ['local', 'dev', 'unknown'].includes(trimmed.toLowerCase()) ? '' : trimmed;
}

/** Resolve current build SHA from NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA or app version env. */
export function resolveBuildShaFromEnv() {
  return envAppVersion();
}

/** Convert server-sent reload_requested_at or force_reload_nonce into a single comparable numeric/string token. */
export function parseReloadRequestToken({ reloadRequestedAt = null, forceReloadNonce = null } = {}) {
  if (reloadRequestedAt && typeof reloadRequestedAt === 'string' && reloadRequestedAt.trim()) {
    const parsedMs = new Date(reloadRequestedAt.trim()).getTime();
    if (Number.isFinite(parsedMs) && parsedMs > 0) return String(parsedMs);
    return reloadRequestedAt.trim();
  }
  if (forceReloadNonce !== undefined && forceReloadNonce !== null && String(forceReloadNonce).trim() !== '') {
    return String(forceReloadNonce).trim();
  }
  return '';
}

/** True when a takeover card or emergency banner is currently visible on screen. */
export function isTakeoverActiveInDom(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    return Boolean(doc.querySelector('.tv-takeover-card, [data-tv-emergency]'));
  } catch {
    return false;
  }
}

async function resolveAppVersion(signal) {
  if (cachedAppVersion) return cachedAppVersion;
  const fromEnv = envAppVersion();
  if (fromEnv) {
    cachedAppVersion = fromEnv;
    return cachedAppVersion;
  }
  if (typeof window === 'undefined') return '';
  if (!versionFetchPromise) {
    versionFetchPromise = fetch(COMMANDER_HEALTH_PATH, { cache: 'no-store', signal })
      .then(async (res) => {
        if (!res?.ok) return '';
        const body = await res.json().catch(() => null);
        const v = extractVerifiedHealthVersion(res, body) || '';
        if (v) cachedAppVersion = v;
        return cachedAppVersion;
      })
      .catch(() => '')
      .finally(() => { versionFetchPromise = null; });
  }
  return versionFetchPromise;
}

/** True when a takeover or emergency alert is currently visible on screen (never reload mid-takeover). */
function hasActiveTakeover(doc) {
  return isTakeoverActiveInDom(doc);
}

export function buildScreenUrl(screen, deviceId, venueId, tournamentId, extra = null) {
  const slug = String(screen || '').trim().toLowerCase();
  const basePath = slug === 'clock' && tournamentId
    ? `/commander/tournaments/${encodeURIComponent(tournamentId)}/clock-display`
    : SCREEN_TO_PATH[slug];
  if (!basePath) return null;
  const params = new URLSearchParams();
  if (deviceId) params.set('device_id', String(deviceId));
  if (venueId) params.set('venue_id', String(venueId));
  if (slug === 'high_hand') params.set('screen', 'high_hand');
  if (slug === 'stream_overlay') {
    const ov = extra && typeof extra === 'object' ? extra : {};
    if (tournamentId || ov.tournament_id) params.set('tournamentId', String(tournamentId || ov.tournament_id));
    if (ov.table_number !== undefined && ov.table_number !== null && String(ov.table_number).trim() !== '') {
      params.set('table', String(ov.table_number).trim());
    }
    if (venueId) params.set('venueId', String(venueId));
    if (ov.bg === 'chroma' || ov.bg === 'transparent') params.set('bg', ov.bg);
    if (ov.position === 'top' || ov.position === 'bottom') params.set('position', ov.position);
  }
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export function nextRotationScreen(playlist, currentScreen) {
  if (!playlist) return null;
  const screens = playlist.split(',');
  const current = String(currentScreen || '').toLowerCase();
  const index = screens.indexOf(current);
  const next = screens[(index + 1) % screens.length];
  return next === current ? null : next;
}

let rotationSlot = { key: '', startedAt: 0 };

/**
 * How long the display on screen still has in a rotation. Its time runs from when that display
 * came up, not from the last page load: the live clock is two pages, and a clock whose event cannot
 * load moves between them every 15 seconds, which used to restart the wait and hold the TV there.
 */
export function rotationTimeLeft(key, totalMs, nowMs = Date.now()) {
  if (rotationSlot.key !== key || nowMs < rotationSlot.startedAt) rotationSlot = { key, startedAt: nowMs };
  return Math.max(1000, totalMs - (nowMs - rotationSlot.startedAt));
}

export function clearRotationSlot() {
  rotationSlot = { key: '', startedAt: 0 };
}

const MAX_CLAIMED_STAGGER_KEYS = 64;
const claimedStaggerKeys = new Set();

/** Resolve staggered starting slot index for multi-TV wall zones. */
export function staggeredRotationIndex(playlist, staggerIndex = 0) {
  const screens = String(playlist || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (screens.length === 0) return 0;
  const n = Math.max(0, Math.floor(Number(staggerIndex) || 0));
  return n % screens.length;
}

/**
 * Determine whether a rotating TV should jump ONCE to its staggered initial
 * screen. Prevents both double-staggering (when `/api/displays/zones` already
 * pre-rotated `rotation_screens`) and infinite screen-skipping across Next.js
 * page remounts by tracking claimed `(deviceId, playlist, staggerIndex)` keys
 * at module scope rather than per-page component refs.
 */
export function shouldApplyInitialStagger({
  deviceId = '',
  playlist = '',
  staggerIndex = 0,
  staggerPreRotated = false,
  currentScreen = '',
  claimedKeys = claimedStaggerKeys,
} = {}) {
  if (staggerPreRotated) return { apply: false, targetScreen: null };
  const idx = Math.max(0, Math.floor(Number(staggerIndex) || 0));
  if (idx <= 0 || !deviceId || !playlist) return { apply: false, targetScreen: null };
  const screens = String(playlist).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (screens.length <= 1) return { apply: false, targetScreen: null };

  const key = `${deviceId}|${screens.join(',')}|${idx}`;
  if (claimedKeys.has(key)) return { apply: false, targetScreen: null };
  if (claimedKeys.size >= MAX_CLAIMED_STAGGER_KEYS) {
    claimedKeys.clear();
  }
  claimedKeys.add(key);

  const target = screens[staggeredRotationIndex(playlist, idx)];
  const current = String(currentScreen || '').trim().toLowerCase();
  if (!target || target === current) return { apply: false, targetScreen: null };
  return { apply: true, targetScreen: target };
}

function parseLocalScreenUrl(url) {
  try {
    const parsed = new URL(String(url || ''), 'http://localhost');
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return { pathname, params: parsed.searchParams };
  } catch {
    return null;
  }
}

/**
 * Determine whether a paired TV should navigate to `targetUrl` for its remote
 * pinned `mode`. Compares pathname and mode-specific query params so changes
 * such as clearing `clock_tournament_id` back to null or updating
 * `stream_overlay` bg/position propagate without redirect loops.
 */
export function shouldNavigateToTargetScreen({
  mode,
  currentScreen,
  currentUrl = '',
  targetUrl = '',
  currentTournamentId = null,
  targetTournamentId = null,
}) {
  const cleanMode = String(mode || '').trim().toLowerCase();
  if (!cleanMode || cleanMode === 'rotation' || !currentScreen || !targetUrl) return false;

  const cur = currentUrl ? parseLocalScreenUrl(currentUrl) : null;
  const tgt = parseLocalScreenUrl(targetUrl);
  if (cur && tgt) {
    // Auto-following live clock stays on the active tournament's clock-display
    // until that event completes or staff switches the TV's display_mode.
    const followsRoomClock = cleanMode === 'live_clock'
      || (cleanMode === 'clock' && tgt.pathname === '/commander/displays/live-clock');
    if (followsRoomClock && cur.pathname.endsWith('/clock-display') && cur.params.get('auto_follow') === '1') {
      return false;
    }
    if (cur.pathname !== tgt.pathname) return true;
    if (cleanMode === 'stream_overlay') {
      for (const key of ['tournamentId', 'table', 'bg', 'position']) {
        if ((cur.params.get(key) || '') !== (tgt.params.get(key) || '')) return true;
      }
      const targetVenue = tgt.params.get('venue_id') || '';
      const currentVenue = cur.params.get('venue_id') || cur.params.get('venueId') || '';
      if (targetVenue && currentVenue !== targetVenue) return true;
      return false;
    }
    if (cleanMode === 'clock') {
      return (cur.params.get('layout') || '') !== (tgt.params.get('layout') || '')
        || (cur.params.get('auto_follow') || '') !== (tgt.params.get('auto_follow') || '');
    }
    if (cleanMode === 'high_hand') {
      return (cur.params.get('screen') || '') !== (tgt.params.get('screen') || '');
    }
    return false;
  }

  if (cleanMode !== String(currentScreen).trim().toLowerCase()) return true;
  if (cleanMode === 'clock' || cleanMode === 'stream_overlay') {
    const curTid = currentTournamentId ? String(currentTournamentId) : '';
    const tgtTid = targetTournamentId ? String(targetTournamentId) : '';
    return curTid !== tgtTid;
  }
  return false;
}

export default function useDisplayHeartbeat({
  venueId = null,
  currentScreen = '',
  tournamentId = null,
  screenReady = true,
  disabled = false,
  onConfig = null,
} = {}) {
  const router = useRouter();
  const rawQueryDeviceId = router?.query?.device_id;
  const queryDeviceId = typeof rawQueryDeviceId === 'string' && rawQueryDeviceId.trim()
    ? rawQueryDeviceId.trim()
    : '';
  const isPreview = router?.query?.preview === '1';

  const [storedTv, setStoredTv] = useState(null);
  const deviceId = queryDeviceId || storedTv?.device_id || '';
  const effectiveVenueId = venueId || storedTv?.venue_id || null;

  const [deviceConfig, setDeviceConfig] = useState(() => (
    !disabled && !isPreview && queryDeviceId ? getCachedDeviceConfig(queryDeviceId) : null
  ));
  const [credentialRevoked, setCredentialRevoked] = useState(false);
  const [deviceRemoved, setDeviceRemoved] = useState(false);
  const lowBandwidthMode = Boolean(deviceConfig?.low_bandwidth_mode || deviceConfig?.config?.low_bandwidth_mode);
  const onConfigRef = useRef(onConfig);
  onConfigRef.current = onConfig;
  const deviceConfigRef = useRef(null);
  deviceConfigRef.current = deviceConfig;
  const pageLoadedAtRef = useRef(Date.now());
  const lastSeenReloadNonceRef = useRef(undefined);
  const lastSeenRepairNonceRef = useRef(undefined);
  const forceReloadRetryRef = useRef(null);
  const syncNowRef = useRef(null);
  const refreshStoredTvRef = useRef(null);
  const unauthorizedRef = useRef(false);
  const lostPairingCyclesRef = useRef(0);

  useEffect(() => {
    if (disabled || isPreview || !deviceId || deviceConfigRef.current) return;
    const cached = getCachedDeviceConfig(deviceId);
    if (cached) setDeviceConfig(cached);
  }, [disabled, isPreview, deviceId]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const refresh = () => {
      try {
        const tvCred = getTvCredential(queryDeviceId || null);
        if (tvCred) {
          setStoredTv(tvCred);
          return;
        }
        const shortPaired = JSON.parse(window.localStorage.getItem('commander_paired_tv_v1') || 'null');
        if (shortPaired?.device_id && shortPaired?.venue_id) {
          setStoredTv({
            device_id: String(shortPaired.device_id),
            venue_id: String(shortPaired.venue_id),
            device_name: shortPaired.device_name || '',
            source: 'tv_short',
          });
          return;
        }
        setStoredTv(null);
      } catch {
        setStoredTv(null);
      }
    };
    const onRevoked = (ev) => {
      const source = ev?.detail?.source || (storedTv?.source === 'tv_short' ? 'tv_short' : 'tv_pair');
      setCredentialRevoked(true);
      setDeviceConfig(null);
      clearAllTvCredentials(queryDeviceId || null, effectiveVenueId || null);
      refresh();
      if (!isPreview && !disabled) {
        const pairTarget = source === 'tv_short'
          ? '/commander/tv?reset=1'
          : (effectiveVenueId
              ? `/commander/displays/pair?unpaired=1&venue=${encodeURIComponent(effectiveVenueId)}`
              : '/commander/displays/pair?unpaired=1');
        router.replace(pairTarget).catch(() => {});
      }
    };
    refreshStoredTvRef.current = refresh;
    refresh();
    window.addEventListener(TV_CREDENTIAL_REVOKED_EVENT, onRevoked);
    return () => window.removeEventListener(TV_CREDENTIAL_REVOKED_EVENT, onRevoked);
  }, [queryDeviceId, isPreview, disabled, effectiveVenueId, storedTv?.source, router]);

  const scheduleForceReload = useCallback((id, nonce, delayMs = 0) => {
    if (typeof window === 'undefined') return;
    const boundedDelay = Number.isFinite(Number(delayMs)) && Number(delayMs) > 0
      ? Math.min(120000, Math.round(Number(delayMs)))
      : 0;
    let deferredSince = 0;
    const attempt = () => {
      forceReloadRetryRef.current = null;
      const waited = deferredSince ? Date.now() - deferredSince : 0;
      if (hasActiveTakeover(document) && waited < FORCE_RELOAD_MAX_DEFER_MS) {
        if (!deferredSince) deferredSince = Date.now();
        forceReloadRetryRef.current = setTimeout(attempt, FORCE_RELOAD_RETRY_MS);
        return;
      }
      let storage = null;
      try { storage = window.sessionStorage; } catch { storage = null; }
      if (storage && claimTvForceReload(storage, id, nonce)) {
        window.location.reload();
      }
    };
    if (forceReloadRetryRef.current) clearTimeout(forceReloadRetryRef.current);
    if (boundedDelay > 0) {
      forceReloadRetryRef.current = setTimeout(attempt, boundedDelay);
    } else {
      attempt();
    }
  }, []);

  const executeHardRepair = useCallback(async (id, nonce) => {
    if (typeof window === 'undefined') return;
    let storage = null;
    try { storage = window.sessionStorage; } catch { storage = null; }
    if (!storage || !claimTvHardRepair(storage, id, nonce)) return;
    // Purge Service Worker / CacheStorage and transient UI preferences while
    // strictly preserving signed TV credentials in localStorage.
    try {
      if (typeof window.caches !== 'undefined' && typeof window.caches.keys === 'function') {
        const keys = await window.caches.keys();
        await Promise.all(keys.map(async (k) => {
          try { return await window.caches.delete(k); } catch { return false; }
        }));
      }
    } catch { /* ignore cache API restrictions */ }
    try {
      window.localStorage.removeItem('commander_tv_display_prefs_v1');
      window.localStorage.removeItem('commander_tv_overnight_refresh_date');
      window.sessionStorage.removeItem('commander_tv_remote_scale');
      clearTvBoardSnapshots();
      await clearTvMediaCache();
    } catch { /* ignore */ }
    window.location.reload();
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.__commanderLowBandwidth = lowBandwidthMode;
      if (document?.documentElement?.dataset) {
        document.documentElement.dataset.tvLowBandwidth = lowBandwidthMode ? '1' : '0';
      }
    } catch { /* ignore */ }
  }, [lowBandwidthMode]);

  // 45s heartbeat + remote /config polling (90s in Low Bandwidth mode, below the 120s offline threshold)
  useEffect(() => {
    if (disabled || isPreview || !deviceId) return undefined;

    let cancelled = false;
    const controller = new AbortController();

    const syncDevice = async () => {
      if (cancelled) return;

      let resolvedVenue = effectiveVenueId || deviceConfigRef.current?.venue_id;
      let credHeaders = tvCredentialHeaders(deviceId, resolvedVenue);
      // No usable credential: recover this screen's saved pairing before anything is sent.
      // A leftover staff session only counts while the server still accepts it.
      if (!credHeaders[DEVICE_CREDENTIAL_HEADER] && (!getStaffSession() || unauthorizedRef.current)) {
        const recovered = await reconnectTvCredential({ deviceId });
        if (cancelled) return;
        if (recovered.ok) {
          unauthorizedRef.current = false;
          lostPairingCyclesRef.current = 0;
          setCredentialRevoked(false);
          resolvedVenue = recovered.display.venue_id || resolvedVenue;
          credHeaders = tvCredentialHeaders(deviceId, resolvedVenue);
          refreshStoredTvRef.current?.();
        } else if (recovered.refused && unauthorizedRef.current) {
          lostPairingCyclesRef.current += 1;
          const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();
          if (lostPairingCyclesRef.current >= LOST_PAIRING_CYCLES && !framed) {
            // Show this screen's own pairing code instead of an error nobody can act on.
            router.replace(tvPairingUrl({ lost: true, deviceId })).catch(() => {});
            return;
          }
        }
      }
      const attachedTv = getTvCredential(deviceId);
      const credentialSource = attachedTv?.token && attachedTv.token === credHeaders[DEVICE_CREDENTIAL_HEADER]
        ? (attachedTv.source === 'tv_short' ? 'tv_short' : 'tv_pair') : 'tv_short';
      const useDirectDeviceFetch = Boolean(credHeaders[DEVICE_CREDENTIAL_HEADER]) && !getStaffSession();
      const sendTvReq = (url, init) => (useDirectDeviceFetch ? fetch(url, init) : commanderFetch(url, init));

      const clearIfCredentialRevoked = async (response) => {
        if (!response) return false;
        if (response.status === 404 && deviceId) {
          if (!cancelled) setDeviceRemoved(true);
          if (typeof window !== 'undefined') {
            try {
              window.dispatchEvent(new CustomEvent('commander-tv-removed', {
                detail: { device_id: deviceId, venue_id: resolvedVenue || '' },
              }));
            } catch { /* ignore */ }
          }
          if (useDirectDeviceFetch) {
            clearTvCredentialIfCurrent(deviceId, resolvedVenue, credHeaders[DEVICE_CREDENTIAL_HEADER]);
            if (typeof window !== 'undefined') {
              try {
                window.dispatchEvent(new CustomEvent(TV_CREDENTIAL_REVOKED_EVENT, {
                  detail: {
                    device_id: deviceId || '',
                    venue_id: resolvedVenue || '',
                    source: credentialSource,
                    code: 'DISPLAY_REMOVED',
                  },
                }));
              } catch { /* ignore */ }
            }
          }
          return true;
        }
        if (response.status === 401 && !credHeaders[DEVICE_CREDENTIAL_HEADER]) unauthorizedRef.current = true;
        if (response.ok) { unauthorizedRef.current = false; lostPairingCyclesRef.current = 0; }
        if (response.status !== 401 || !useDirectDeviceFetch) return false;
        const errJson = await response.clone().json().catch(() => null);
        if (!isDeviceCredentialRefusal(response.status, errJson)) return false;
        if (!clearTvCredentialIfCurrent(deviceId, resolvedVenue, credHeaders[DEVICE_CREDENTIAL_HEADER])) return false;
        // The stored credential was refused. The saved pairing may still stand: ask for a
        // fresh one before treating this screen as unpaired.
        const recovered = await reconnectTvCredential({ deviceId, force: true });
        if (recovered.ok) {
          refreshStoredTvRef.current?.();
          if (!cancelled) setTimeout(() => { syncNowRef.current?.(); }, 0);
          return true;
        }
        if (typeof window !== 'undefined') {
          try {
            window.dispatchEvent(new CustomEvent(TV_CREDENTIAL_REVOKED_EVENT, {
              detail: {
                device_id: deviceId || '',
                venue_id: resolvedVenue || '',
                source: credentialSource,
                code: errJson?.error?.code || 'DEVICE_CREDENTIAL_REVOKED',
              },
            }));
          } catch { /* ignore */ }
        }
        return true;
      };

      // 1. Send heartbeat with live fleet telemetry (rendered_screen, build_sha, viewport, orientation, Fire TV state)
      // Opening a TV's link on a staff computer must not report that TV as connected:
      // a check-in without the TV's own credential counts only from a Fire TV receiver.
      if (effectiveVenueId && (credHeaders[DEVICE_CREDENTIAL_HEADER] || isTvReceiver())) {
        try {
          const buildSha = await resolveAppVersion(controller.signal);
          const viewport = typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0
            ? `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`
            : undefined;
          const renderedScreen = (typeof window !== 'undefined' && window.location?.pathname)
            ? window.location.pathname
            : (currentScreen || undefined);
          const orientation = resolveTvOrientation(router?.query?.orientation, deviceConfigRef.current, router?.query?.rotation);
          const tvTele = typeof window !== 'undefined' && window.__commanderTvTelemetry && typeof window.__commanderTvTelemetry === 'object'
            ? window.__commanderTvTelemetry
            : null;
          const api_p95_ms = tvTele ? tvTele.api_p95_ms : null;
          const navConn = typeof navigator !== 'undefined' ? (navigator.connection || navigator.mozConnection || navigator.webkitConnection || null) : null;
          const devMemGb = typeof navigator !== 'undefined' && Number.isFinite(Number(navigator.deviceMemory)) ? Number(navigator.deviceMemory) : null;
          const feedHealth = typeof window !== 'undefined' && window.__commanderTvFeedHealth && typeof window.__commanderTvFeedHealth === 'object'
            ? window.__commanderTvFeedHealth
            : null;
          let nativeInfo = null;
          if (typeof window !== 'undefined') {
            if (window.CommanderNativeKiosk && typeof window.CommanderNativeKiosk.getDeviceInfoJson === 'function') {
              try {
                const fresh = JSON.parse(window.CommanderNativeKiosk.getDeviceInfoJson() || 'null');
                if (fresh && typeof fresh === 'object') {
                  nativeInfo = fresh;
                  window.__commanderNativeInfo = fresh;
                }
              } catch { /* fallback below */ }
            }
            if (!nativeInfo && window.__commanderNativeInfo && typeof window.__commanderNativeInfo === 'object') {
              nativeInfo = window.__commanderNativeInfo;
            }
          }
          const batch = window.__commanderSlideDeviceId === String(deviceId)
            ? impressionBatch(deviceId, window.__commanderSlideImpressions)
            : null;
          const dataAgeSec = feedHealth && Number.isFinite(Number(feedHealth.last_good_at)) && Number(feedHealth.last_good_at) > 0
            ? Math.max(0, Math.round((Date.now() - Number(feedHealth.last_good_at)) / 1000))
            : undefined;
          const hbStartMs = Date.now();
          const hbRes = await sendTvReq('/api/commander/displays/heartbeat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...credHeaders },
            body: JSON.stringify({
              device_id: deviceId,
              venue_id: effectiveVenueId,
              // Connectivity is not proof the loaded screen or tournament is visible.
              screen_ready: Boolean(screenReady),
              ...(screenReady ? {
                screen: currentScreen || undefined,
                rendered_screen: renderedScreen,
                tournament_id: tournamentId,
              } : {}),
              ...(buildSha ? { app_version: buildSha, build_sha: buildSha } : {}),
              receiver: readReceiver(nativeInfo),
              ...(viewport ? { viewport } : {}),
              orientation,
              ...(tvTele && typeof tvTele.is_fullscreen === 'boolean' ? { is_fullscreen: tvTele.is_fullscreen } : {}),
              ...(tvTele && tvTele.wake_lock ? { wake_lock: tvTele.wake_lock } : {}),
              ...(tvTele && Number.isFinite(tvTele.stage_scale) ? { stage_scale: tvTele.stage_scale } : {}),
              ...(tvTele && Number.isFinite(tvTele.rotation_deg) ? { rotation_deg: tvTele.rotation_deg } : {}),
              ...(tvTele && Number.isFinite(tvTele.overscan_pct) ? { overscan_pct: tvTele.overscan_pct } : {}),
              ...(tvTele && Number.isFinite(tvTele.text_scale) ? { text_scale: tvTele.text_scale } : {}),
              ...(tvTele && typeof tvTele.is_fire_tv === 'boolean' ? { is_fire_tv: tvTele.is_fire_tv } : {}),
              ...(tvTele && typeof tvTele.audio_unlocked === 'boolean' ? { audio_unlocked: tvTele.audio_unlocked } : {}),
              ...(tvTele && typeof tvTele.voice_pa_enabled === 'boolean' ? { voice_pa_enabled: tvTele.voice_pa_enabled } : {}),
              ...(tvTele && typeof tvTele.announcer_voice === 'string' && tvTele.announcer_voice ? { announcer_voice: tvTele.announcer_voice } : {}),
              ...(tvTele && typeof tvTele.last_announcement_at === 'string' && tvTele.last_announcement_at ? { last_announcement_at: tvTele.last_announcement_at } : {}),
              ...(tvTele && Number.isFinite(tvTele.fps) ? { fps: tvTele.fps } : {}),
              ...(tvTele && Number.isFinite(tvTele.frame_gap_ms) ? { frame_gap_ms: tvTele.frame_gap_ms } : {}),
              ...(tvTele && tvTele.motion ? { motion: tvTele.motion } : {}),
              ...(tvTele && tvTele.gpu ? { gpu: tvTele.gpu } : {}),
              ...(tvTele && Number.isFinite(tvTele.heap_mb) ? { heap_mb: tvTele.heap_mb } : {}),
              ...(tvTele && Number.isFinite(tvTele.ws_reconnects) ? { ws_reconnects: tvTele.ws_reconnects } : {}),
              ...(Number.isFinite(api_p95_ms) ? { api_p95_ms } : {}),
              ...(tvTele && tvTele.health_status ? { health_status: tvTele.health_status } : {}),
              ...(tvTele && tvTele.degraded_reason ? { degraded_reason: tvTele.degraded_reason } : {}),
              ...(navConn && Number.isFinite(Number(navConn.rtt)) ? { rtt_ms: Number(navConn.rtt) } : {}),
              ...(navConn && Number.isFinite(Number(navConn.downlink)) ? { downlink_mbps: Number(navConn.downlink) } : {}),
              ...(navConn && typeof navConn.effectiveType === 'string' ? { effective_type: navConn.effectiveType } : {}),
              ...(devMemGb !== null ? { device_memory_gb: devMemGb } : {}),
              ...(tvTele && typeof tvTele.fullscreen_recovery_required === 'boolean' ? { fullscreen_recovery_required: tvTele.fullscreen_recovery_required } : {}),
              ...(dataAgeSec !== undefined ? { data_age_sec: dataAgeSec } : {}),
              ...(feedHealth && feedHealth.last_error_code ? { last_error_code: feedHealth.last_error_code } : {}),
              ...(feedHealth && feedHealth.last_error_at ? { last_error_at: feedHealth.last_error_at } : {}),
              ...(nativeInfo && nativeInfo.lan_ip ? { lan_ip: nativeInfo.lan_ip } : {}),
              ...(nativeInfo && nativeInfo.wifi_rssi != null && Number.isFinite(Number(nativeInfo.wifi_rssi)) ? { wifi_rssi: Number(nativeInfo.wifi_rssi) } : {}),
              ...(nativeInfo && nativeInfo.app_version ? { native_app_version: nativeInfo.app_version } : {}),
              ...(nativeInfo && typeof nativeInfo.hdmi_connected === 'boolean' ? { hdmi_connected: nativeInfo.hdmi_connected } : {}),
              ...(nativeInfo && Number.isFinite(Number(nativeInfo.render_crashes)) ? { render_crashes: Number(nativeInfo.render_crashes) } : {}),
              clock_drift_ms: getServerClockOffsetMs(),
              ...(batch ? { slide_impressions: batch.delta, impression_batch: batch.id } : {}),
            }),
            signal: controller.signal,
          });
          if (await clearIfCredentialRevoked(hbRes)) return;
          if (hbRes?.ok && !cancelled) {
            const hbEndMs = Date.now();
            const hbJson = await hbRes.json().catch(() => null);
            if (hbJson?.impressions_saved === true && window.__commanderSlideDeviceId === String(deviceId)) {
              acknowledgeImpressions(batch, window.__commanderSlideImpressions);
            }
            acceptTvCredentialRenewal(deviceId, resolvedVenue, credHeaders[DEVICE_CREDENTIAL_HEADER], hbJson?.credential_renewal);
            credHeaders = tvCredentialHeaders(deviceId, resolvedVenue);
            if (hbJson && Number.isFinite(Number(hbJson.server_now_ms))) {
              updateServerClockOffset(hbStartMs, Number(hbJson.server_now_ms), hbEndMs);
            }
            const hbReloadToken = parseReloadRequestToken({ reloadRequestedAt: hbJson?.reload_requested_at });
            if (hbReloadToken) {
              let storage = null;
              try { storage = window.sessionStorage; } catch { storage = null; }
              const decision = shouldTriggerForceReload({
                storage,
                deviceId,
                nonce: hbReloadToken,
                pageLoadedAtMs: pageLoadedAtRef.current,
                lastSeenNonce: lastSeenReloadNonceRef.current,
              });
              lastSeenReloadNonceRef.current = hbReloadToken;
              if (decision.recordOnly && storage) {
                claimTvForceReload(storage, deviceId, hbReloadToken);
              } else if (decision.reload) {
                scheduleForceReload(deviceId, hbReloadToken, Number(hbJson?.reload_delay_ms) || 0);
                return;
              }
            }
          }
        } catch { /* non-fatal network blip */ }
      }

      // 2. Poll remote config (display_mode, rotation, orientation, overscan, audio, identify, force_reload_nonce / reload_requested_at)
      try {
        const res = await sendTvReq(
          `/api/commander/displays/${encodeURIComponent(deviceId)}/config`,
          {
            headers: credHeaders,
            signal: controller.signal,
          }
        );
        if (await clearIfCredentialRevoked(res)) return;
        if (!res || !res.ok || cancelled) return;
        const json = await res.json().catch(() => null);
        if (!json?.success || cancelled) return;
        const display = apiData(json).display || null;
        if (!display) return;
        setDeviceConfig(display);
        setCachedDeviceConfig(deviceId, display);
        if (typeof window !== 'undefined') {
          try {
            window.__commanderLastTvConfig = display;
            window.dispatchEvent(new CustomEvent('commander-tv-config', { detail: display }));
            if (window.CommanderNativeKiosk && typeof window.CommanderNativeKiosk.setClosedHoursWakeLock === 'function') {
              const dimMode = String(display?.config?.dim_mode || 'branded').toLowerCase();
              window.CommanderNativeKiosk.setClosedHoursWakeLock(
                Boolean(display.dimmed && (dimMode === 'oled_black' || dimMode === 'blackout'))
              );
            }
          } catch { /* ignore */ }
        }
        if (typeof onConfigRef.current === 'function') {
          onConfigRef.current(display);
        }


        // Check per-TV remote hard_repair_nonce (purges caches while preserving signed TV credentials)
        const repairToken = display?.config?.hard_repair_nonce
          ? String(display.config.hard_repair_nonce).trim()
          : '';
        if (repairToken) {
          let storage = null;
          try { storage = window.sessionStorage; } catch { storage = null; }
          const repairNum = Number(repairToken);
          const isStaleOnMount = lastSeenRepairNonceRef.current === undefined
            && Number.isFinite(repairNum)
            && repairNum <= pageLoadedAtRef.current;
          const isNewRepair = lastSeenRepairNonceRef.current !== repairToken;
          lastSeenRepairNonceRef.current = repairToken;
          if (isStaleOnMount && storage) {
            claimTvHardRepair(storage, deviceId, repairToken);
          } else if (isNewRepair && !isStaleOnMount) {
            await executeHardRepair(deviceId, repairToken);
            return;
          }
        } else if (lastSeenRepairNonceRef.current === undefined) {
          lastSeenRepairNonceRef.current = '';
        }

        // Check per-TV remote reload_requested_at / force_reload_nonce (single-shot via sessionStorage)
        const remoteToken = parseReloadRequestToken({
          reloadRequestedAt: display?.config?.reload_requested_at,
          forceReloadNonce: display?.config?.force_reload_nonce,
        });
        if (remoteToken) {
          let storage = null;
          try { storage = window.sessionStorage; } catch { storage = null; }
          const decision = shouldTriggerForceReload({
            storage,
            deviceId,
            nonce: remoteToken,
            pageLoadedAtMs: pageLoadedAtRef.current,
            lastSeenNonce: lastSeenReloadNonceRef.current,
          });
          lastSeenReloadNonceRef.current = remoteToken;
          if (decision.recordOnly && storage) {
            claimTvForceReload(storage, deviceId, remoteToken);
          } else if (decision.reload) {
            scheduleForceReload(deviceId, remoteToken, Number(display?.config?.reload_delay_ms) || 0);
            return;
          }
        } else if (lastSeenReloadNonceRef.current === undefined) {
          lastSeenReloadNonceRef.current = '';
        }

        // Follow remote pinned display_mode, tournament, and stream_overlay config changes on non-preview TVs
        const mode = String(display.display_mode || '').trim().toLowerCase();
        if (mode && mode !== 'rotation' && currentScreen) {
          const target = buildScreenUrl(
            mode,
            deviceId,
            effectiveVenueId || display.venue_id,
            display.clock_tournament_id,
            display.config?.stream_overlay || null
          );
          const currentUrl = router?.asPath
            || (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '');
          const shouldNav = shouldNavigateToTargetScreen({
            mode,
            currentScreen,
            currentUrl,
            targetUrl: target,
            currentTournamentId: tournamentId,
            targetTournamentId: display.clock_tournament_id || display.config?.stream_overlay?.tournament_id || null,
          });
          if (target && shouldNav) {
            router.replace(target).catch(() => {});
          }
        }
      } catch { /* non-fatal when display runs without staff session */ }
    };

    syncNowRef.current = syncDevice;
    syncDevice();
    const intervalMs = lowBandwidthMode ? HEARTBEAT_INTERVAL_MS * 2 : HEARTBEAT_INTERVAL_MS;
    const timer = setInterval(syncDevice, intervalMs);

    return () => {
      cancelled = true;
      syncNowRef.current = null;
      controller.abort();
      clearInterval(timer);
      if (forceReloadRetryRef.current) {
        clearTimeout(forceReloadRetryRef.current);
        forceReloadRetryRef.current = null;
      }
    };
  }, [disabled, deviceId, effectiveVenueId, currentScreen, tournamentId, screenReady, isPreview, lowBandwidthMode, router, scheduleForceReload, executeHardRepair]);

  // React immediately (<1s) to remote config, identify, calibrate, test_audio, hard_repair, or force_reload broadcast signals
  useTvRealtime(effectiveVenueId, (batch) => {
    const events = Array.isArray(batch?.events) ? batch.events : (batch?.event ? [batch.event] : []);
    if (events.includes('identify') && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('commander-tv-identify', { detail: batch?.payload || {} }));
      } catch { /* ignore */ }
    }
    if (events.includes('calibrate') && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('commander-tv-calibrate', { detail: batch?.payload || {} }));
      } catch { /* ignore */ }
    }
    if (events.includes('test_audio') && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('commander-tv-audio-test', { detail: batch?.payload || {} }));
      } catch { /* ignore */ }
    }
    if (events.includes('pa_callout') && typeof window !== 'undefined') {
      try {
        playZonePaCallout(batch?.payload, deviceConfigRef.current, {
          now: getSyncedServerNowMs(),
          timeZone: deviceConfigRef.current?.time_zone,
        });
        window.dispatchEvent(new CustomEvent('commander-tv-pa-callout', { detail: batch?.payload || {} }));
      } catch { /* ignore */ }
    }
    if (events.length === 0 || events.includes('config') || events.includes('force_reload') || events.includes('hard_repair')) {
      const targetDeviceId = typeof batch?.payload?.device_id === 'string' ? batch.payload.device_id.trim() : '';
      const isRoomWideReload = events.includes('force_reload') || events.includes('hard_repair');
      if (!targetDeviceId || isRoomWideReload || String(targetDeviceId) === String(deviceId)) {
        syncNowRef.current?.();
      }
    }
  }, {
    events: ['config', 'force_reload', 'identify', 'calibrate', 'test_audio', 'hard_repair', 'pa_callout'],
    enabled: Boolean(!disabled && !isPreview && deviceId && effectiveVenueId),
  });

  const rotationMode = String(deviceConfig?.display_mode || '').toLowerCase();
  const playlist = asArray(deviceConfig?.rotation_screens)
    .map(s => String(s || '').trim().toLowerCase())
    .filter(s => Boolean(SCREEN_TO_PATH[s])).join(',');
  const intervalSec = Math.min(300, Math.max(10, Number(deviceConfig?.rotation_interval) || 30));
  const syncPlaylist = deviceConfig?.config?.sync_playlist === true;
  const playlistOffset = Math.max(0, Math.min(10, Math.floor(Number(deviceConfig?.config?.playlist_offset) || 0)));
  const rotationVenue = effectiveVenueId || deviceConfig?.venue_id;
  const rotationTournament = deviceConfig?.clock_tournament_id;
  const rotationStreamOverlay = deviceConfig?.config?.stream_overlay && typeof deviceConfig.config.stream_overlay === 'object'
    ? deviceConfig.config.stream_overlay
    : null;
  const rotationStreamOverlayKey = rotationStreamOverlay ? JSON.stringify(rotationStreamOverlay) : '';
  const staggerIndex = Math.max(0, Math.floor(Number(deviceConfig?.config?.stagger_index) || 0));
  const staggerPreRotated = Boolean(deviceConfig?.config?.stagger_pre_rotated);

  // Identical config readbacks must not restart the countdown every 45 seconds.
  // When sync_playlist is enabled, rotation flips lockstep to synced server epoch boundaries.
  // Otherwise, applies initial stagger once and prefetches the next board's read-only JSON
  // endpoints 5 seconds prior to rotation so rotation renders with 0ms data delay on cycle 1.
  useEffect(() => {
    if (disabled || isPreview || !deviceId) return undefined;
    if (rotationMode !== 'rotation') {
      if (rotationMode) clearRotationSlot();
      return undefined;
    }
    const screensList = playlist ? playlist.split(',') : [];
    if (screensList.length < 2) return undefined;
    const streamOverlayExtra = rotationStreamOverlayKey ? JSON.parse(rotationStreamOverlayKey) : null;

    if (syncPlaylist) {
      const syncedNow = getSyncedServerNowMs();
      const { screen: desiredNow } = computePhaseLockedSlot(screensList, intervalSec, syncedNow, playlistOffset);
      const currentNorm = String(currentScreen || '').toLowerCase();
      if (desiredNow && desiredNow !== currentNorm) {
        const alignTimer = setTimeout(() => {
          const target = buildScreenUrl(desiredNow, deviceId, rotationVenue, rotationTournament, streamOverlayExtra);
          if (target) router.replace(target).catch(() => {});
        }, 400);
        return () => clearTimeout(alignTimer);
      }
      const waitMs = msUntilNextPhaseBoundary(intervalSec, syncedNow);
      const boundaryTimer = setTimeout(() => {
        const nextSlot = computePhaseLockedSlot(screensList, intervalSec, getSyncedServerNowMs() + 100, playlistOffset);
        const nextScreen = nextSlot.screen && nextSlot.screen !== currentNorm
          ? nextSlot.screen
          : nextRotationScreen(playlist, currentScreen);
        if (!nextScreen) return;
        const target = buildScreenUrl(nextScreen, deviceId, rotationVenue, rotationTournament, streamOverlayExtra);
        if (target) router.replace(target).catch(() => {});
      }, waitMs);
      return () => clearTimeout(boundaryTimer);
    }

    const staggerDecision = shouldApplyInitialStagger({
      deviceId,
      playlist,
      staggerIndex,
      staggerPreRotated,
      currentScreen,
    });
    if (staggerDecision.apply && staggerDecision.targetScreen) {
      const target = buildScreenUrl(
        staggerDecision.targetScreen,
        deviceId,
        rotationVenue,
        rotationTournament,
        streamOverlayExtra
      );
      if (target) router.replace(target).catch(() => {});
      return undefined;
    }

    const nextScreen = nextRotationScreen(playlist, currentScreen);
    if (!nextScreen) return undefined;
    const target = buildScreenUrl(
      nextScreen,
      deviceId,
      rotationVenue,
      rotationTournament,
      streamOverlayExtra
    );
    const totalMs = rotationTimeLeft([deviceId, playlist, intervalSec, currentScreen].join('|'), intervalSec * 1000);
    const prefetchDelayMs = Math.max(0, totalMs - 5000);
    const prefetchController = new AbortController();

    const prefetchTimer = setTimeout(() => {
      if (target && typeof router.prefetch === 'function') {
        Promise.resolve(router.prefetch(target)).catch(() => {});
      }
      prefetchNextTvScreenData(nextScreen, rotationVenue, rotationTournament, {
        signal: prefetchController.signal,
      }).catch(() => {});
    }, prefetchDelayMs);

    const timer = setTimeout(() => {
      if (target) router.replace(target).catch(() => {});
    }, totalMs);

    return () => {
      clearTimeout(prefetchTimer);
      clearTimeout(timer);
      prefetchController.abort();
    };
  }, [disabled, isPreview, deviceId, rotationMode, playlist, intervalSec, staggerIndex, staggerPreRotated, syncPlaylist, playlistOffset, currentScreen, rotationVenue, rotationTournament, rotationStreamOverlayKey, router]);

  return { deviceId, deviceConfig, credentialRevoked, deviceRemoved };
}
