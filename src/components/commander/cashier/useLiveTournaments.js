/** Today's live tournaments for the cage. A failed read keeps the last list and says so. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { rememberRoomReceiptCopies } from '../../../lib/commander/receiptCopyPolicy';
import { practiceOn } from './cashierPageBasics';

const NONE = [];

export function useLiveTournaments({ venueId, refreshKey = '' }) {
  const [state, setState] = useState({ venueId: null, tournaments: [], floor: null, failed: false });
  const request = useRef(0);

  const reload = useCallback(async () => {
    if (!venueId) return;
    const mine = ++request.current;
    const fail = () => {
      if (mine === request.current) setState((prev) => ({ venueId, tournaments: prev.venueId === venueId ? prev.tournaments : [], floor: prev.venueId === venueId ? prev.floor : null, failed: true }));
    };
    try {
      const res = await commanderFetch(`/api/commander/tournaments/live-today?venue_id=${encodeURIComponent(venueId)}`, {});
      const json = await readJson(res);
      const data = apiData(json);
      const list = data?.tournaments;
      if (apiFailed(res, json) || !Array.isArray(list)) { fail(); return; }
      if (mine !== request.current) return;
      if (!practiceOn()) rememberRoomReceiptCopies(data.receipt_copies);
      setState({ venueId, tournaments: list, floor: { tableCash: data.table_cash || null, roomPrinter: data.room_printer || null }, failed: false });
    } catch { fail(); }
  }, [venueId]);

  useEffect(() => { reload(); return () => { request.current += 1; }; }, [reload, refreshKey]);
  // Levels and registration windows move with the clock, so the list also polls.
  useCommanderSync(practiceOn() ? null : venueId, reload, { entities: ['tournaments', 'cashier'], poll: true });

  const tournaments = state.venueId === venueId ? state.tournaments : NONE;
  return { tournaments, floor: state.venueId === venueId ? state.floor : null, failed: state.failed, reload };
}
