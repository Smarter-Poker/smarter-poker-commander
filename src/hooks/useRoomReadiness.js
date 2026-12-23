import { useEffect, useState } from 'react';
import { commanderFetch } from '../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../lib/commander/apiShape';

const REFRESH_MS = 60000;

/**
 * The event's room readiness check (GET /tournaments/[id]/readiness): paired
 * tablets and TVs by their own heartbeats. Read on open, on reconnect and once
 * a minute while the page is visible. Null until read, and null again when a
 * read fails, so a panel says it does not know instead of showing old news.
 */
export default function useRoomReadiness(tournamentId, isOnline = true) {
  const [readiness, setReadiness] = useState(null);
  useEffect(() => {
    if (!tournamentId || !isOnline) return undefined;
    const controller = new AbortController();
    const load = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/readiness`, { signal: controller.signal });
        const json = await readJson(res);
        if (!controller.signal.aborted) setReadiness(apiFailed(res, json) ? null : apiData(json));
      } catch {
        if (!controller.signal.aborted) setReadiness(null);
      }
    };
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => { controller.abort(); clearInterval(id); };
  }, [tournamentId, isOnline]);
  return readiness;
}
