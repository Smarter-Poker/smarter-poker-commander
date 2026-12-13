/**
 * Client-side Theme Synchronization Bridge (lazy-loaded via next/dynamic in _app.js).
 *
 * Pre-paint theme application is handled synchronously with zero FOUC by
 * public/scripts/theme-boot.js. This bridge keeps theme state synchronized
 * across client-side route transitions, cross-tab localStorage updates,
 * OS prefers-color-scheme changes, and optional venue day/night auto-schedules,
 * hydrates room theme_config + timezone for signed-in staff on every route,
 * and mounts the compact floating Light/Dark pill on public player routes.
 */
import { useEffect } from 'react';
import {
  THEME_CHANGE_EVENT,
  THEME_STORAGE_KEY,
  VENUE_THEME_CACHE_KEY,
  applyThemeToDocument,
  classifyThemeRoute,
  detectOsPrefersLight,
  readCachedVenueTheme,
  readStoredThemeMode,
  resolveEffectiveTheme,
  syncCurrentDocumentTheme,
  writeCachedVenueTheme,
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

export default function ThemeSyncBridge({ pathname, asPath, isOutputOnly = false, isDisplayRoute = false }) {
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

  // Hydrate venue theme_config + venue timezone from /api/commander/settings
  // on any signed-in staff route (including StandaloneGlobalHeader pages such
  // as Dashboard, Waitlist Desk, Tables, and Cashier, and owners/managers who
  // bypass the PIN gate sync). Bounded by a 5-minute sessionStorage TTL.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    let rawStaff = '';
    try {
      rawStaff = localStorage.getItem('commander_staff') || '';
      if (!rawStaff) return undefined;
      const last = Number(sessionStorage.getItem(VENUE_THEME_HYDRATE_TS_KEY) || 0);
      if (last && Date.now() - last < VENUE_THEME_HYDRATE_TTL_MS && readCachedVenueTheme()) {
        return undefined;
      }
    } catch {
      return undefined;
    }

    let cancelled = false;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeout = setTimeout(() => { try { ctrl?.abort(); } catch { /* ignore */ } }, 4000);
    const headers = { 'x-staff-session': rawStaff };
    try {
      const authRaw = localStorage.getItem('smarter-poker-auth');
      if (authRaw) {
        const parsed = JSON.parse(authRaw);
        const token = parsed?.access_token || parsed?.currentSession?.access_token || null;
        if (token) headers.Authorization = `Bearer ${token}`;
      }
    } catch { /* ignore */ }

    fetch('/api/commander/settings', { headers, signal: ctrl?.signal })
      .then((res) => (res.ok ? res.json().catch(() => null) : null))
      .then((json) => {
        if (cancelled) return;
        const payload = apiData(json);
        if (!payload?.theme_config) return;
        try { sessionStorage.setItem(VENUE_THEME_HYDRATE_TS_KEY, String(Date.now())); } catch { /* ignore */ }
        writeCachedVenueTheme(payload.theme_config, payload.venue_profile?.timezone || null);
      })
      .catch(() => {})
      .finally(() => clearTimeout(timeout));

    return () => {
      cancelled = true;
      clearTimeout(timeout);
      try { ctrl?.abort(); } catch { /* ignore */ }
    };
  }, [pathname]);

  useEffect(() => {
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

    const onThemeEvent = () => sync();
    const onStorage = (e) => {
      if (!e || e.key === null || e.key === THEME_STORAGE_KEY || e.key === VENUE_THEME_CACHE_KEY) sync();
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeEvent);
    window.addEventListener('storage', onStorage);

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
      window.removeEventListener('storage', onStorage);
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
