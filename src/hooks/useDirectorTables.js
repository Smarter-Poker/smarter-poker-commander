import { useEffect, useMemo, useState } from 'react';
import { commanderFetch } from '../lib/commander/commanderFetch';
import { apiData, readJson } from '../lib/commander/apiShape';
import { seatMap } from '../lib/commander/directorDesk';

// Refresh the room snapshot with the confirmed floor, including empty tables.
// An incomplete refresh must never make a previously occupied chair selectable.
export function useDirectorTables(id, floor) {
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!id || !floor || id !== floor.tournament?.id) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      const res = await commanderFetch('/api/commander/tournaments/' + id + '/tables', {signal});
      const json = await readJson(res);
      if (signal.aborted) return;
      const room = apiData(json);
      if (!res.ok || !json?.success || room.tournament_id !== id || !Array.isArray(room.assigned_tables)) {
        setSnapshot({ floor, failed: true });
      } else setSnapshot({ floor, assigned: room.assigned_tables });
    }
    read().catch(() => { if (!signal.aborted) setSnapshot({ floor, failed: true }); });
    return () => controller.abort();
  }, [id, floor]);
  return useMemo(() => {
    const active = Array.isArray(floor?.tables) ? floor.tables : [];
    const current = snapshot?.floor === floor ? snapshot : null;
    const destinations = seatMap(current?.assigned || [], active, floor?.entries || []);
    return { destinations, loading: !current, failed: current?.failed, empty: destinations.filter(t => t.player_count === 0 &&
      !t.players.length && !active.some(a => a.table_number === t.table_number)) };
  }, [snapshot, floor]);
}
