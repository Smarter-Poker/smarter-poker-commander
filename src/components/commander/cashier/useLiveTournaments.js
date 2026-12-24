/** Today's live tournaments for the cage. A failed read keeps the last list and says so. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { practiceOn } from './cashierPageBasics';

const NONE = [];

export function useLiveTournaments({ venueId, refreshKey = '' }) {
  const [state, setState] = useState({ venueId: null, tournaments: [], failed: false });
  const request = useRef(0);

  const reload = useCallback(async () => {
    if (!venueId) return;
    const mine = ++request.current;
    const fail = () => {
      if (mine === request.current) setState((prev) => ({ venueId, tournaments: prev.venueId === venueId ? prev.tournaments : [], failed: true }));
    };
    try {
      const res = await commanderFetch(`/api/commander/tournaments/live-today?venue_id=${encodeURIComponent(venueId)}`, {});
      const json = await readJson(res);
      const list = apiData(json)?.tournaments;
      if (apiFailed(res, json) || !Array.isArray(list)) { fail(); return; }
      if (mine === request.current) setState({ venueId, tournaments: list, failed: false });
    } catch { fail(); }
  }, [venueId]);

  useEffect(() => { reload(); return () => { request.current += 1; }; }, [reload, refreshKey]);
  // Levels and registration windows move with the clock, so the list also polls.
  useCommanderSync(practiceOn() ? null : venueId, reload, { entities: ['tournaments', 'cashier'], poll: true });

  const tournaments = state.venueId === venueId ? state.tournaments : NONE;
  return { tournaments, failed: state.failed, reload };
}
