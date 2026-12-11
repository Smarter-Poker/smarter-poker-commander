/**
 * One line on the dashboard when a paired room TV is offline (2026-12-11,
 * lane 2). Reads the existing display status route (staff session, venue
 * scoped; a TV is offline after two minutes without a heartbeat) and links
 * to the Displays hub. Renders nothing when every TV is online, when no TV
 * is paired or when the status cannot be read. No SMS, push or external alert.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { WifiOff } from 'lucide-react';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { asArray } from '../../../lib/commander/apiShape';
import { isTvDevice } from '../../../lib/commander/tvSchedule';

const POLL_MS = 60000;

export default function TvOfflineAlert({ venueId }) {
  const [offline, setOffline] = useState(0);
  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    const read = async () => {
      try {
        const json = await commanderFetchJSON(`/api/commander/displays/status?venue_id=${encodeURIComponent(venueId)}`, { signal: controller.signal });
        if (!json?.success || controller.signal.aborted) return;
        setOffline(asArray(json.data).filter((d) => isTvDevice(d) && !d.is_online).length);
      } catch { /* unreadable status: no alert */ }
    };
    read();
    const t = setInterval(read, POLL_MS);
    return () => { controller.abort(); clearInterval(t); };
  }, [venueId]);
  if (!offline) return null;
  return (
    <p role="status" data-testid="tv-offline-alert" style={{ margin: '8px 0', display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: '#EF4444' }}>
      <WifiOff size={15} aria-hidden="true" />
      <Link href="/commander/displays#display-devices" style={{ color: '#EF4444', textDecoration: 'underline' }}>
        {offline === 1 ? '1 Room TV Is Offline' : `${offline} Room TVs Are Offline`}. Check TV Displays
      </Link>
    </p>
  );
}
