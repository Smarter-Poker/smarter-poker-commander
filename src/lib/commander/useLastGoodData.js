/**
 * useLastGoodData - keep the last good floor data on screen when a refresh
 * fails (2026-12-11, floor resilience).
 *
 * A floor page loads once (loading, then LoadError if that first read fails)
 * and then refreshes on a poll and on realtime events. Before this hook a
 * single failed refresh replaced the whole page with LoadError, so a floor
 * person lost the tables they were looking at because one request timed out.
 *
 * Now the page asks the hook whether a failure should still be a LoadError:
 *
 *   const lastGood = useLastGoodData();
 *   ...on success:  lastGood.succeed();
 *   ...on failure:  if (lastGood.fail()) return;  // data kept, banner shown
 *                   setLoadError('Could Not Load ...');
 *   ...render:      <FloorDataStatus lastGood={lastGood} onRetry={refresh} venueId={venueId} />
 *
 * `fail()` returns true once data has loaded at least once: the caller keeps
 * its last data and the banner says "Not Updated Since 2:41 PM. Retry".
 * Writes stay usable while the banner shows; every write route re-validates
 * the table, game and venue on the server, so a stale screen cannot write a
 * stale state.
 */
import { useCallback, useMemo, useRef, useState } from 'react';

export default function useLastGoodData() {
  // When the last good read landed; null until the first load succeeds.
  const loadedAt = useRef(null);
  // The last good time while a refresh is failing, else null.
  const [staleSince, setStaleSince] = useState(null);
  // A healthy poll sets null over null, which React skips: no extra render.
  const succeed = useCallback(() => { loadedAt.current = Date.now(); setStaleSince(null); }, []);
  const fail = useCallback(() => {
    if (loadedAt.current == null) return false;
    setStaleSince(loadedAt.current);
    return true;
  }, []);
  return useMemo(() => ({ stale: staleSince != null, loadedAt: staleSince, succeed, fail }), [staleSince, succeed, fail]);
}
