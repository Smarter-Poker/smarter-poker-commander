/**
 * Staff screens hear a dealer change made on another device (2026-12-23).
 * The listener (dealerRotationSignal.js) and the Realtime client load after
 * first paint: every staff page sits close to its first-load budget.
 */
import { useEffect, useRef } from 'react';

export default function useDealerRotationSignal(venueId, onChange) {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (!venueId) return undefined;
    let stop = null;
    let gone = false;
    import('./dealerRotationSignal').then((m) => { if (!gone) stop = m.listen(venueId, latest); }).catch(() => {});
    return () => { gone = true; stop?.(); };
  }, [venueId]);
}
