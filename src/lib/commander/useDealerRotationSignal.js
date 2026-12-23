/**
 * Staff screens hear a dealer change made on another device (2026-12-23).
 *
 * useCommanderSync's cross-device layer listens for database row changes, but
 * no Commander table is in the Realtime publication, so a push made at the
 * podium reached a second staff device only on its next poll. The server
 * already announces every dealer change on the wall TV channel; this listens
 * to the same announcement. The Realtime client loads after first paint, so no
 * staff page carries it in its first load.
 */
import { useEffect, useRef } from 'react';

export default function useDealerRotationSignal(venueId, onChange) {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (!venueId || typeof window === 'undefined') return undefined;
    let stopped = false;
    let unsubscribe = null;
    let missed = false;
    const fire = () => {
      // A hidden tab catches up once when it is looked at again.
      if (document.hidden) { missed = true; return; }
      latest.current?.();
    };
    const onVisible = () => {
      if (!document.hidden && missed) { missed = false; latest.current?.(); }
    };
    document.addEventListener('visibilitychange', onVisible);
    import('./tvRealtime')
      .then(({ subscribeTvSignals }) => {
        if (!stopped) unsubscribe = subscribeTvSignals(venueId, ['dealer_rotation'], fire);
      })
      .catch((err) => console.warn('[dealer signal] unavailable, the page keeps polling:', err?.message || err));
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisible);
      unsubscribe?.();
    };
  }, [venueId]);
}
