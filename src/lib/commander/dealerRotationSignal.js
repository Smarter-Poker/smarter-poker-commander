/**
 * The listener behind useDealerRotationSignal (loaded lazily by it).
 *
 * useCommanderSync's cross-device layer listens for database row changes, but
 * no Commander table is in the Realtime publication, so a push made at the
 * podium reached a second staff device only on its next poll. The server
 * already announces every dealer change on the wall TV channel; this listens
 * to the same announcement. If it cannot load, the page keeps polling.
 */
import { subscribeTvSignals } from './tvRealtime';

/** latest: a ref to the page's refetch. Returns the function that stops listening. */
export function listen(venueId, latest) {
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
  const unsubscribe = subscribeTvSignals(venueId, ['dealer_rotation'], fire);
  return () => {
    document.removeEventListener('visibilitychange', onVisible);
    unsubscribe();
  };
}
