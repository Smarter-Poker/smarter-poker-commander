/**
 * Client-side Theme Synchronization Bridge (lazy-loaded via next/dynamic in _app.js).
 *
 * Pre-paint theme application is handled synchronously with zero FOUC by
 * public/scripts/theme-boot.js. This bridge keeps theme state synchronized
 * across client-side route transitions, cross-tab localStorage updates,
 * OS prefers-color-scheme changes, and optional venue day/night auto-schedules,
 * and mounts the compact floating Light/Dark pill on player-facing & kiosk routes.
 */
import { useEffect } from 'react';
import {
  THEME_CHANGE_EVENT,
  THEME_STORAGE_KEY,
  VENUE_THEME_CACHE_KEY,
  classifyThemeRoute,
  readCachedVenueTheme,
  syncCurrentDocumentTheme,
} from '@smarter-poker/commander-shared/lib/commander/themeMode';
import PublicThemeToggle from './PublicThemeToggle';
import { installVersionSkewRecovery } from '../../../lib/commander/versionSkew';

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
  useEffect(() => {
    const sync = () => syncCurrentDocumentTheme({ pathname });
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

    const venueTheme = readCachedVenueTheme();
    const scheduleTimer = venueTheme?.auto_schedule?.enabled ? setInterval(sync, 60_000) : null;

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

  const routeKind = classifyThemeRoute(pathname);
  if (!isOutputOnly && (routeKind === 'public' || routeKind === 'kiosk')) {
    return <PublicThemeToggle />;
  }
  return null;
}
