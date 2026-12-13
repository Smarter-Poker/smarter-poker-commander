/**
 * Client-side Theme Synchronization Bridge (lazy-loaded via next/dynamic in _app.js).
 *
 * Pre-paint theme application is handled synchronously with zero FOUC by
 * public/scripts/theme-boot.js. This bridge keeps theme state synchronized across:
 *  - client-side SPA route transitions & ?theme=reset recovery
 *  - cross-tab storage, BroadcastChannel('sp-commander-theme'), and tab-focus visibilitychange
 *  - real-time venue-wide settings updates via BroadcastChannel('commander-sync') (VenuePushBridge)
 *  - per-TV hardware overrides via commander-tv-config (useDisplayHeartbeat)
 *  - cross-device personal staff theme persistence (my_theme_preference on /api/commander/settings)
 *  - optional venue day/night auto-schedules (reactive 60s timer)
 *  - safe iframe embed postMessage handshake (smarter-poker:set-theme)
 *  - global Alt+Shift+T quick toggle shortcut (outside editable fields)
 *  - first-party window.__SP_THEME_DIAGNOSTICS__ snapshot
 */
import { useEffect, useRef } from 'react';
import {
  HIGH_CONTRAST_STORAGE_KEY,
  NIGHT_DIM_STORAGE_KEY,
  THEME_BROADCAST_CHANNEL,
  THEME_CHANGE_EVENT,
  THEME_STORAGE_KEY,
  TV_THEME_OVERRIDE_KEY,
  VENUE_THEME_CACHE_KEY,
  applyThemeToDocument,
  classifyThemeRoute,
  clearStoredThemeOverride,
  detectOsPrefersLight,
  getThemeDiagnosticsSnapshot,
  hasExplicitThemeOverride,
  readCachedVenueTheme,
  readStoredThemeMode,
  resolveEffectiveTheme,
  syncCurrentDocumentTheme,
  triggerThemeTransition,
  writeCachedVenueTheme,
  writeStoredThemeMode,
  writeTvThemeOverride,
} from '@smarter-poker/commander-shared/lib/commander/themeMode';
import PublicThemeToggle from './PublicThemeToggle';
import { apiData } from '../../../lib/commander/apiShape';
import { installVersionSkewRecovery } from '../../../lib/commander/versionSkew';

export function classifyAppThemeRoute(pathname) {
  const p = String(pathname || '');
  if (p === '/commander/verify-receipt') return 'public';
  return classifyThemeRoute(p);
}

const VENUE_THEME_HYDRATE_TS_KEY = 'commander_venue_theme_hydrated_at';
const VENUE_THEME_HYDRATE_TTL_MS = 5 * 60 * 1000;
const SYNC_CHANNEL = 'commander-sync';

function buildPassiveAuthHeaders() {
  const headers = {};
  try {
    const rawStaff = localStorage.getItem('commander_staff') || '';
    if (rawStaff) headers['x-staff-session'] = rawStaff;
    const authRaw = localStorage.getItem('smarter-poker-auth');
    if (authRaw) {
      const parsed = JSON.parse(authRaw);
      const token = parsed?.access_token || parsed?.currentSession?.access_token || null;
      if (token) headers.Authorization = `Bearer ${token}`;
    }
    const tvRaw = localStorage.getItem('commander_paired_tv_v1');
    if (tvRaw) {
      const tv = JSON.parse(tvRaw);
      if (tv?.token) headers['x-device-token'] = tv.token;
    }
  } catch { /* ignore */ }
  return headers;
}

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target.isContentEditable);
}

function hasStaffOrTvCredentials() {
  try {
    if (localStorage.getItem('commander_staff')) return 'staff';
    if (localStorage.getItem('commander_paired_tv_v1')) return 'tv';
  } catch { /* ignore */ }
  return null;
}

export default function ThemeSyncBridge({ pathname, asPath, isOutputOnly = false, isDisplayRoute = false }) {
  const hydratingPersonalRef = useRef(false);
  // Recover floor tablets, kiosks, and TVs cleanly after production deploys
  // when a stale Next.js chunk fails to load or `/api/commander/health` serves a newer SHA.
  // On TV display routes, keep chunk-error recovery active while letting
  // useTvScreen() own quiet deploy reloads (avoiding redundant 5-min polling).
  useEffect(
    () =>
      installVersionSkewRecovery({
        currentVersion: process.env.NEXT_PUBLIC_COMMANDER_VERSION || 'local',
        disablePolling: isDisplayRoute,
      }),
    [isDisplayRoute]
  );

  // Hydrate venue theme_config + timezone + personal staff my_theme_preference from
  // /api/commander/settings (works for all staff routes AND paired TVs), bounded by a
  // 5-min TTL AND immediately invalidated when VenuePushBridge relays a live settings save.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    let cancelled = false;
    let activeCtrl = null;
    let activeTimeout = null;

    const hydrateFromServer = ({ force = false } = {}) => {
      const credKind = hasStaffOrTvCredentials();
      if (!credKind) return;
      try {
        if (!force) {
          const last = Number(sessionStorage.getItem(VENUE_THEME_HYDRATE_TS_KEY) || 0);
          if (last && Date.now() - last < VENUE_THEME_HYDRATE_TTL_MS && readCachedVenueTheme()) {
            return;
          }
        }
      } catch {
        return;
      }

      if (activeCtrl) {
        try { activeCtrl.abort(); } catch { /* ignore */ }
      }
      if (activeTimeout) clearTimeout(activeTimeout);

      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      activeCtrl = ctrl;
      activeTimeout = setTimeout(() => { try { ctrl?.abort(); } catch { /* ignore */ } }, 4000);

      const headers = buildPassiveAuthHeaders();
      fetch('/api/commander/settings', { headers, signal: ctrl?.signal })
        .then((res) => (res.ok ? res.json().catch(() => null) : null))
        .then((json) => {
          if (cancelled) return;
          const payload = apiData(json);
          if (!payload) return;
          if (payload.theme_config) {
            try { sessionStorage.setItem(VENUE_THEME_HYDRATE_TS_KEY, String(Date.now())); } catch { /* ignore */ }
            writeCachedVenueTheme(payload.theme_config, payload.venue_profile?.timezone || null);
          }
          // Cross-device personal staff preference: hydrate on fresh devices that
          // have no explicit local override yet without clobbering local overrides.
          if (
            credKind === 'staff'
            && !hasExplicitThemeOverride()
            && typeof payload.my_theme_preference === 'string'
            && ['dark', 'light', 'auto'].includes(payload.my_theme_preference)
          ) {
            hydratingPersonalRef.current = true;
            try {
              writeStoredThemeMode(payload.my_theme_preference);
            } finally {
              hydratingPersonalRef.current = false;
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          if (activeTimeout) {
            clearTimeout(activeTimeout);
            activeTimeout = null;
          }
        });
    };

    hydrateFromServer({ force: false });

    // Listen for real-time venue-push settings updates relayed by VenuePushBridge.
    let syncBc = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        syncBc = new BroadcastChannel(SYNC_CHANNEL);
        syncBc.onmessage = (event) => {
          const msg = event?.data;
          if (msg && msg.type === 'data-changed' && msg.entity === 'settings') {
            try { sessionStorage.removeItem(VENUE_THEME_HYDRATE_TS_KEY); } catch { /* ignore */ }
            hydrateFromServer({ force: true });
          }
        };
      }
    } catch { /* BroadcastChannel unavailable */ }

    return () => {
      cancelled = true;
      if (activeTimeout) clearTimeout(activeTimeout);
      try { activeCtrl?.abort(); } catch { /* ignore */ }
      try { syncBc?.close(); } catch { /* ignore */ }
    };
  }, [pathname]);

  // Persist explicit staff Dark/Light/Auto/Reset changes to the caller's cross-device
  // profile entry (my_theme_preference) without blocking local paint or triggering venue push.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onLocalThemeChange = (event) => {
      if (hydratingPersonalRef.current) return;
      const detail = event?.detail;
      if (!detail || (detail.mode === undefined && detail.reset !== true)) return;
      if (hasStaffOrTvCredentials() !== 'staff') return;
      const nextPref = detail.reset === true ? null : detail.mode;
      if (nextPref !== null && !['dark', 'light', 'auto'].includes(nextPref)) return;
      const headers = { ...buildPassiveAuthHeaders(), 'Content-Type': 'application/json' };
      fetch('/api/commander/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ my_theme_preference: nextPref }),
      }).catch(() => {});
    };
    window.addEventListener(THEME_CHANGE_EVENT, onLocalThemeChange);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, onLocalThemeChange);
  }, []);

  // Keep DOM synchronized across SPA routes, cross-tab storage & BroadcastChannel,
  // tab-focus cookie changes, OS color-scheme, auto_schedule ticks, per-TV overrides,
  // iframe embed postMessage handshakes, and Alt+Shift+T shortcut.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    let scheduleTimer = null;

    const syncDocument = () => {
      const routeKind = classifyAppThemeRoute(pathname);
      if (routeKind !== classifyThemeRoute(pathname)) {
        let urlOverride = null;
        try {
          const q = new URLSearchParams(window.location.search).get('theme');
          if (q === 'light' || q === 'dark') urlOverride = q;
        } catch { /* ignore */ }
        const mode = readStoredThemeMode();
        const venue = readCachedVenueTheme();
        const osPrefersLight = detectOsPrefersLight();
        const effective = resolveEffectiveTheme({
          mode,
          venueConfig: venue,
          osPrefersLight,
          routeKind,
          urlThemeOverride: urlOverride,
        });
        applyThemeToDocument(effective, mode || effective);
        return;
      }
      syncCurrentDocumentTheme({ pathname });
    };

    const refreshScheduleTimer = () => {
      const venueTheme = readCachedVenueTheme();
      const shouldRun = Boolean(venueTheme?.auto_schedule?.enabled);
      if (shouldRun && !scheduleTimer) {
        scheduleTimer = setInterval(syncDocument, 60_000);
      } else if (!shouldRun && scheduleTimer) {
        clearInterval(scheduleTimer);
        scheduleTimer = null;
      }
    };

    const sync = () => {
      syncDocument();
      refreshScheduleTimer();
    };
    sync();

    // First-party read-only theme diagnostics helper.
    try {
      window.__SP_THEME_DIAGNOSTICS__ = () => getThemeDiagnosticsSnapshot(pathname);
    } catch { /* ignore */ }

    const applyTvConfigDetail = (detail) => {
      if (!detail || typeof detail !== 'object') return;
      const cfg = detail.config && typeof detail.config === 'object' ? detail.config : {};
      const nextOverride = typeof cfg.theme_override === 'string' ? cfg.theme_override : 'follow';
      writeTvThemeOverride(nextOverride);
      sync();
    };

    // Hydrate any per-TV theme override already fetched by useDisplayHeartbeat.
    if (classifyThemeRoute(pathname) === 'tv' && window.__commanderLastTvConfig) {
      applyTvConfigDetail(window.__commanderLastTvConfig);
    }

    const onThemeEvent = () => sync();
    const onTvConfigEvent = (event) => applyTvConfigDetail(event?.detail);
    const onStorage = (e) => {
      if (
        !e
        || e.key === null
        || e.key === THEME_STORAGE_KEY
        || e.key === VENUE_THEME_CACHE_KEY
        || e.key === HIGH_CONTRAST_STORAGE_KEY
        || e.key === NIGHT_DIM_STORAGE_KEY
        || e.key === TV_THEME_OVERRIDE_KEY
      ) {
        sync();
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') sync();
    };
    const onKeyDown = (e) => {
      if (!e.altKey || !e.shiftKey || e.metaKey || e.ctrlKey) return;
      if (e.code !== 'KeyT' && String(e.key || '').toLowerCase() !== 't') return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      const current = document.documentElement?.dataset?.sdTheme === 'light' ? 'light' : 'dark';
      triggerThemeTransition();
      writeStoredThemeMode(current === 'light' ? 'dark' : 'light');
      sync();
    };
    const onEmbedMessage = (event) => {
      if (window.self === window.top) return;
      const msg = event?.data;
      if (!msg || typeof msg !== 'object' || msg.type !== 'smarter-poker:set-theme') return;
      const requested = String(msg.theme || '').trim().toLowerCase();
      if (requested === 'reset') {
        clearStoredThemeOverride();
        sync();
      } else if (requested === 'light' || requested === 'dark' || requested === 'auto') {
        triggerThemeTransition();
        writeStoredThemeMode(requested);
        sync();
      }
    };

    window.addEventListener(THEME_CHANGE_EVENT, onThemeEvent);
    window.addEventListener('commander-tv-config', onTvConfigEvent);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('message', onEmbedMessage);

    let themeBc = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        themeBc = new BroadcastChannel(THEME_BROADCAST_CHANNEL);
        themeBc.onmessage = () => sync();
      }
    } catch { /* BroadcastChannel unavailable */ }

    let mq = null;
    const onMedia = () => sync();
    try {
      if (typeof window.matchMedia === 'function') {
        mq = window.matchMedia('(prefers-color-scheme: light)');
        if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMedia);
        else if (typeof mq.addListener === 'function') mq.addListener(onMedia);
      }
    } catch { /* ignore */ }

    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeEvent);
      window.removeEventListener('commander-tv-config', onTvConfigEvent);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('message', onEmbedMessage);
      try { themeBc?.close(); } catch { /* ignore */ }
      if (mq) {
        if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onMedia);
        else if (typeof mq.removeListener === 'function') mq.removeListener(onMedia);
      }
      if (scheduleTimer) clearInterval(scheduleTimer);
    };
  }, [pathname, asPath]);

  // Mount the compact floating Light/Dark pill on public player screens
  // (lobby, my-promos, verify-receipt, check-in, waitlist status, public tournament).
  // Omit on /commander/kiosk because the approved player kiosk flow board
  // ([data-player-kiosk]) renders opaque dark-metallic WebP panel artwork.
  const routeKind = classifyAppThemeRoute(pathname);
  if (!isOutputOnly && routeKind === 'public') {
    return <PublicThemeToggle />;
  }
  return null;
}
