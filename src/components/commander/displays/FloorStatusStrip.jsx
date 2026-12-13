import { useEffect, useRef, useState } from 'react';
import { Coffee, Repeat2 } from 'lucide-react';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { deviceCredentialHeaders } from '../../../lib/commander/deviceCredentialClient';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { useTvRealtime } from '../../../lib/commander/tvRealtime';
import { triggerTvAudioAlert } from '../../../lib/commander/tvAudio';

// Room TVs read this strip from across the room, so the default is the TV size
// (28 px text at 1920x1080, see .cmd-tv-floor-strip). size="compact" keeps the
// original 14 px row for staff surfaces. When showPoweredBy is true (Waiting List
// and Tournament Clock TVs), the strip renders as a single locked bottom frame
// with Dealer Rotation / Table Breaks on the left and "Powered By Smarter Poker"
// aligned all the way to the right on the exact same row, with nothing beneath it.
export default function FloorStatusStrip({ venueId, size = 'tv', deviceConfig = null, showPoweredBy = false, children = null, footerNote = null }) {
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
        const res = await commanderFetch(`/api/commander/displays/room-board?venue_id=${encodeURIComponent(venueId)}&section=floor`, { signal: request.signal, headers: deviceCredentialHeaders(venueId, null) });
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
          } else if ([401, 403].includes(res.status)) setStatus({ venueId, data: null });
          else keepLastGood();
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

  const hasStatusForVenue = Boolean(venueId && status?.venueId === venueId);
  const rotations = hasStatusForVenue ? asArray(status.data?.dealer_rotation_tables) : [];
  const breaks = hasStatusForVenue ? asArray(status.data?.table_breaks) : [];
  const hasFloorContent = hasStatusForVenue && (!status.data || rotations.length > 0 || breaks.length > 0);

  if (!hasFloorContent && !showPoweredBy) return null;

  const tv = size !== 'compact';
  const iconSize = tv ? 34 : 18;
  const floorItems = hasFloorContent ? (
    <aside
      aria-label="Dealer Rotation And Table Breaks"
      data-size={tv ? 'tv' : 'compact'}
      className={showPoweredBy
        ? (tv
          ? 'cmd-tv-floor-strip cmd-tv-floor-strip--inline flex flex-nowrap items-center min-w-0 overflow-hidden font-semibold text-[#F2F7FF]'
          : 'flex flex-nowrap items-center gap-x-6 min-w-0 overflow-hidden text-sm font-semibold text-[#F2F7FF]')
        : (tv
          ? 'cmd-tv-floor-strip shrink-0 border-t border-[#445E77] bg-[#0A1829] flex flex-wrap items-center font-semibold text-[#F2F7FF]'
          : 'shrink-0 border-t border-[#445E77] bg-[#0A1829] px-4 py-2 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm font-semibold text-[#F2F7FF]')}
    >
      {!status.data && <span className="text-[#BDD0E2] truncate">Floor Status Unavailable</span>}
      {rotations.length > 0 && <span className="inline-flex items-center gap-2 min-w-0 truncate"><Repeat2 size={iconSize} className="shrink-0 text-[#F2F7FF]" aria-hidden="true" /><span className="truncate">Dealer Rotation · {rotations.map(n => `T${n}`).join(', ')}</span></span>}
      {breaks.length > 0 && <span className="inline-flex items-center gap-2 shrink-0"><Coffee size={iconSize} className="shrink-0 text-[#F2F7FF]" aria-hidden="true" /> Table Break · {breaks.map(n => `T${n}`).join(', ')}</span>}
    </aside>
  ) : null;

  if (!showPoweredBy) return floorItems;

  return (
    <div
      data-tv-bottom-bar="1"
      className={`cmd-tv-bottom-bar ${children ? 'cmd-tv-bottom-bar--with-qr' : ''} shrink-0 border-t border-[#445E77] bg-[#0A1829] flex flex-nowrap items-center justify-between gap-x-6 text-[#F2F7FF] overflow-hidden`}
    >
      <div className="cmd-tv-bottom-copy">{footerNote}{floorItems}</div>
      <span
        data-tv-powered-by="1"
        className="cmd-tv-powered-by ml-auto shrink-0 text-right font-semibold tracking-wider text-[#BDD0E2] whitespace-nowrap"
      >
        Powered By Smarter Poker
      </span>
      {children}
    </div>
  );
}
