/**
 * useDisplayHeartbeat
 *
 * Shared hook for all Club Commander TV display pages.
 * Reads ?device_id= from router.query (or window.location.search), sends a
 * 45-second heartbeat to /api/commander/displays/heartbeat so paired TVs stay
 * ONLINE in the Display Hub, and polls /api/commander/displays/:deviceId/config
 * so remote display_mode / rotation_screens / rotation_interval changes take
 * effect automatically on wall TVs.
 */
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { commanderFetch } from '../lib/commander/commanderFetch';
import { apiData, asArray } from '../lib/commander/apiShape';

const HEARTBEAT_INTERVAL_MS = 45000;

const SCREEN_TO_PATH = {
  waitlist: '/commander/displays/waitlist',
  tables: '/commander/displays/tables',
  promotions: '/commander/displays/promotions',
  high_hand: '/commander/displays/promotions',
  announcements: '/commander/displays/announcements',
  dealers: '/commander/displays/dealers',
  leaderboard: '/commander/displays/leaderboard',
  clock: '/commander/displays/combined',
  combined: '/commander/displays/combined',
};

export function buildScreenUrl(screen, deviceId, venueId, tournamentId) {
  const slug = String(screen || '').trim().toLowerCase();
  const basePath = slug === 'clock' && tournamentId
    ? `/commander/tournaments/${encodeURIComponent(tournamentId)}/clock-display`
    : SCREEN_TO_PATH[slug];
  if (!basePath) return null;
  const params = new URLSearchParams();
  if (deviceId) params.set('device_id', String(deviceId));
  if (venueId) params.set('venue_id', String(venueId));
  if (slug === 'clock' && !tournamentId) params.set('layout', 'clock');
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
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
  const [deviceConfig, setDeviceConfig] = useState(null);
  const onConfigRef = useRef(onConfig);
  onConfigRef.current = onConfig;

  const rawQueryDeviceId = router?.query?.device_id;
  const deviceId = typeof rawQueryDeviceId === 'string' && rawQueryDeviceId.trim()
    ? rawQueryDeviceId.trim()
    : '';
  const isPreview = router?.query?.preview === '1';

  // 45s heartbeat + remote /config polling
  useEffect(() => {
    if (disabled || isPreview || !deviceId) return undefined;

    let cancelled = false;
    const controller = new AbortController();

    const syncDevice = async () => {
      if (cancelled) return;

      // 1. Send heartbeat when venueId is known
      if (venueId && screenReady) {
        try {
          // 2026-12-08: the heartbeat route needs a staff session (or a paired
          // floor device), so it goes through commanderFetch like the config
          // poll below; a plain fetch carried no session and is now refused.
          await commanderFetch('/api/commander/displays/heartbeat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ device_id: deviceId, venue_id: venueId, screen: currentScreen || undefined, tournament_id: tournamentId }),
            signal: controller.signal,
          });
        } catch { /* non-fatal network blip */ }
      }

      // 2. Poll remote config (display_mode, rotation_screens, rotation_interval)
      try {
        const res = await commanderFetch(
          `/api/commander/displays/${encodeURIComponent(deviceId)}/config`,
          { signal: controller.signal }
        );
        if (!res || !res.ok || cancelled) return;
        const json = await res.json().catch(() => null);
        if (!json?.success || cancelled) return;
        const display = apiData(json).display || null;
        if (!display) return;
        setDeviceConfig(display);
        if (typeof onConfigRef.current === 'function') {
          onConfigRef.current(display);
        }

        // Follow remote pinned display_mode changes on non-preview TVs
        const mode = String(display.display_mode || '').trim().toLowerCase();
        const wrongEvent = mode === 'clock' && display.clock_tournament_id && display.clock_tournament_id !== tournamentId;
        if (mode && mode !== 'rotation' && currentScreen && (mode !== currentScreen || wrongEvent)) {
          const target = buildScreenUrl(mode, deviceId, venueId || display.venue_id, display.clock_tournament_id);
          const currentPath = router.pathname || '';
          if (target && (wrongEvent || !target.startsWith(currentPath))) {
            router.replace(target).catch(() => {});
          }
        }
      } catch { /* non-fatal when display runs without staff session */ }
    };

    syncDevice();
    const timer = setInterval(syncDevice, HEARTBEAT_INTERVAL_MS);

    return () => {
      cancelled = true;
      controller.abort();
      clearInterval(timer);
    };
  }, [disabled, deviceId, venueId, currentScreen, tournamentId, screenReady, isPreview, router]);

  // Remote rotation playlist cycling when display_mode === 'rotation'
  useEffect(() => {
    if (disabled || isPreview || !deviceId || !deviceConfig) return undefined;
    if (String(deviceConfig.display_mode || '').toLowerCase() !== 'rotation') return undefined;

    const screens = asArray(deviceConfig.rotation_screens)
      .map(s => String(s || '').trim().toLowerCase())
      .filter(s => Boolean(SCREEN_TO_PATH[s]));
    if (screens.length < 2) return undefined;

    const intervalSec = Math.min(300, Math.max(10, Number(deviceConfig.rotation_interval) || 30));
    const currentIdx = Math.max(0, screens.indexOf(String(currentScreen || '').toLowerCase()));
    const nextScreen = screens[(currentIdx + 1) % screens.length];
    if (!nextScreen || nextScreen === String(currentScreen || '').toLowerCase()) return undefined;

    const timer = setTimeout(() => {
      const target = buildScreenUrl(nextScreen, deviceId, venueId || deviceConfig.venue_id, deviceConfig.clock_tournament_id);
      if (target) {
        router.replace(target).catch(() => {});
      }
    }, intervalSec * 1000);

    return () => clearTimeout(timer);
  }, [disabled, isPreview, deviceId, deviceConfig, currentScreen, venueId, router]);

  return { deviceId, deviceConfig };
}
