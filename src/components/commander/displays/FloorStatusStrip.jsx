import { useEffect, useRef, useState } from 'react';
import { Coffee, Repeat2 } from 'lucide-react';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';

export default function FloorStatusStrip({ venueId }) {
  const [status, setStatus] = useState(null);
  const refresh = useRef(null);

  useEffect(() => {
    setStatus(null);
    if (!venueId) return;
    let controller;
    const load = async () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      try {
        const res = await commanderFetch(`/api/commander/displays/room-board?venue_id=${encodeURIComponent(venueId)}&section=floor`, { signal: request.signal });
        const json = await res.json();
        if (!request.signal.aborted) {
          setStatus({ venueId, data: res.ok && json?.success ? apiData(json) : null });
        }
      } catch {
        if (!request.signal.aborted) setStatus({ venueId, data: null });
      }
    };
    refresh.current = load;
    load();
    const timer = setInterval(load, 30000);
    return () => { controller?.abort(); refresh.current = null; clearInterval(timer); };
  }, [venueId]);
  useCommanderSync(venueId, () => refresh.current?.(), { entities: ['dealers', 'tables', 'games'] });

  if (!venueId || status?.venueId !== venueId) return null;
  const rotations = asArray(status.data?.dealer_rotation_tables);
  const breaks = asArray(status.data?.table_breaks);
  if (status.data && !rotations.length && !breaks.length) return null;
  return (
    <aside aria-label="Dealer Rotation And Table Breaks" className="shrink-0 border-t border-[#445E77] bg-[#0A1829] px-4 py-2 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm font-semibold text-[#F2F7FF]">
      {!status.data && <span className="text-[#BDD0E2]">Floor Status Unavailable</span>}
      {rotations.length > 0 && <span className="inline-flex items-center gap-2"><Repeat2 size={18} className="shrink-0 text-[#F2F7FF]" aria-hidden="true" /> Dealer Rotation · {rotations.map(n => `T${n}`).join(', ')}</span>}
      {breaks.length > 0 && <span className="inline-flex items-center gap-2"><Coffee size={18} className="shrink-0 text-[#F2F7FF]" aria-hidden="true" /> Table Break · {breaks.map(n => `T${n}`).join(', ')}</span>}
    </aside>
  );
}
