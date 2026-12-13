/**
 * Compact Dashboard alert when a paired room TV is offline (>2 min stale
 * heartbeat) or running an outdated client build compared to /api/health.
 * Reads the existing venue-scoped display status route and links directly
 * to the Displays hub. Renders nothing when every paired TV is online and
 * current, when no TV is paired, or when status cannot be read.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { WifiOff, RotateCw } from 'lucide-react';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { asArray } from '../../../lib/commander/apiShape';
import { isTvDevice } from '../../../lib/commander/tvSchedule';
import { isTvVersionOutdated } from '../../../lib/commander/displayPrefs';
import { COMMANDER_HEALTH_PATH, extractVerifiedHealthVersion } from '../../../lib/commander/versionSkew';

const POLL_MS = 60000;

export function summarizeTvFleetHealth(devices, serverVersion) {
  const tvs = asArray(devices).filter((d) => isTvDevice(d));
  const offline = tvs.filter((d) => !d.is_online).length;
  const outdated = tvs.filter((d) => {
    if (!d.is_online) return false;
    const reported = d.app_version || d.config?.telemetry?.build_sha || d.config?.telemetry?.app_version || '';
    return isTvVersionOutdated(reported, serverVersion);
  }).length;
  return { total: tvs.length, offline, outdated };
}

export default function TvOfflineAlert({ venueId }) {
  const [health, setHealth] = useState({ offline: 0, outdated: 0 });
  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    let cachedVersion = '';

    const read = async () => {
      try {
        if (!cachedVersion) {
          const healthRes = await fetch(COMMANDER_HEALTH_PATH, {
            cache: 'no-store',
            signal: controller.signal,
          }).catch(() => null);
          if (healthRes?.ok && !controller.signal.aborted) {
            const hJson = await healthRes.json().catch(() => null);
            cachedVersion = extractVerifiedHealthVersion(healthRes, hJson) || '';
          }
        }
        const json = await commanderFetchJSON(
          `/api/commander/displays/status?venue_id=${encodeURIComponent(venueId)}`,
          { signal: controller.signal }
        );
        if (!json?.success || controller.signal.aborted) return;
        const summary = summarizeTvFleetHealth(json.data, cachedVersion);
        setHealth({ offline: summary.offline, outdated: summary.outdated });
      } catch { /* unreadable status: no alert */ }
    };
    read();
    const t = setInterval(read, POLL_MS);
    return () => { controller.abort(); clearInterval(t); };
  }, [venueId]);

  if (!health.offline && !health.outdated) return null;

  const parts = [];
  if (health.offline > 0) {
    parts.push(health.offline === 1 ? '1 Room TV Is Offline' : `${health.offline} Room TVs Are Offline`);
  }
  if (health.outdated > 0) {
    parts.push(health.outdated === 1 ? '1 Room TV Needs A Build Update' : `${health.outdated} Room TVs Need A Build Update`);
  }
  const color = health.offline > 0 ? '#EF4444' : '#DCE8F5';

  return (
    <p role="status" data-testid="tv-offline-alert" style={{ margin: '8px 0', display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color }}>
      {health.offline > 0
        ? <WifiOff size={15} aria-hidden="true" />
        : <RotateCw size={15} aria-hidden="true" />}
      <Link href="/commander/displays#display-devices" style={{ color, textDecoration: 'underline' }}>
        {parts.join(' · ')}. Check TV Displays
      </Link>
    </p>
  );
}
