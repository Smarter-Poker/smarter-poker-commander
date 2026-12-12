import { useEffect, useRef, useState } from 'react';
import { Coffee, Repeat2 } from 'lucide-react';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { useTvRealtime } from '../../../lib/commander/tvRealtime';
import { triggerTvAudioAlert } from '../../../lib/commander/tvAudio';

// Room TVs read this strip from across the room, so the default is the TV size
// (28 px text at 1920x1080, see .cmd-tv-floor-strip). size="compact" keeps the
// original 14 px row for staff surfaces.
export default function FloorStatusStrip({ venueId, size = 'tv', deviceConfig = null }) {
  const [status, setStatus] = useState(null);
  const refresh = useRef(null);
  const seenBreaksRef = useRef(null);
  const deviceConfigRef = useRef(deviceConfig);
  deviceConfigRef.current = deviceConfig;

  useEffect(() => {
    setStatus(null);
    if (!venueId) return;
    let controller;
    // A failed refresh keeps the last good strip on the TV; "Unavailable" is
    // only for a screen that has never had one.
    const keepLastGood = () => setStatus(previous => (previous?.venueId === venueId && previous.data ? previous : { venueId, data: null }));
    const load = async () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      try {
        const res = await commanderFetch(`/api/commander/displays/room-board?venue_id=${encodeURIComponent(venueId)}&section=floor`, { signal: request.signal });
        const json = await res.json();
        if (!request.signal.aborted) {
          if (res.ok && json?.success) {
            const payload = apiData(json);
            setStatus({ venueId, data: payload });
            const nextBreaks = asArray(payload?.table_breaks);
            if (seenBreaksRef.current === null) {
              seenBreaksRef.current = new Set(nextBreaks.map(String));
            } else {
              const newlyBreaking = nextBreaks.find((n) => !seenBreaksRef.current.has(String(n)));
              seenBreaksRef.current = new Set(nextBreaks.map(String));
              if (newlyBreaking !== undefined && deviceConfigRef.current) {
                triggerTvAudioAlert('table_break', { tableNumber: newlyBreaking }, deviceConfigRef.current);
              }
            }
          } else keepLastGood();
        }
      } catch {
        if (!request.signal.aborted) keepLastGood();
      }
    };
    refresh.current = load;
    load();
    const timer = setInterval(load, 30000);
    return () => { controller?.abort(); refresh.current = null; clearInterval(timer); };
  }, [venueId]);
  useCommanderSync(venueId, () => refresh.current?.(), { entities: ['dealers', 'tables', 'games'] });
  useTvRealtime(venueId, () => refresh.current?.(), { events: ['dealer_rotation'], enabled: Boolean(venueId && size !== 'compact') });

  if (!venueId || status?.venueId !== venueId) return null;
  const rotations = asArray(status.data?.dealer_rotation_tables);
  const breaks = asArray(status.data?.table_breaks);
  if (status.data && !rotations.length && !breaks.length) return null;
  const tv = size !== 'compact';
  const iconSize = tv ? 34 : 18;
  return (
    <aside aria-label="Dealer Rotation And Table Breaks" data-size={tv ? 'tv' : 'compact'}
      className={tv ? 'cmd-tv-floor-strip shrink-0 border-t border-[#445E77] bg-[#0A1829] flex flex-wrap items-center font-semibold text-[#F2F7FF]'
        : 'shrink-0 border-t border-[#445E77] bg-[#0A1829] px-4 py-2 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm font-semibold text-[#F2F7FF]'}>
      {!status.data && <span className="text-[#BDD0E2]">Floor Status Unavailable</span>}
      {rotations.length > 0 && <span className="inline-flex items-center gap-2"><Repeat2 size={iconSize} className="shrink-0 text-[#86DAFF]" aria-hidden="true" /> Dealer Rotation · {rotations.map(n => `T${n}`).join(', ')}</span>}
      {breaks.length > 0 && <span className="inline-flex items-center gap-2"><Coffee size={iconSize} className="shrink-0 text-[#86DAFF]" aria-hidden="true" /> Table Break · {breaks.map(n => `T${n}`).join(', ')}</span>}
    </aside>
  );
}
