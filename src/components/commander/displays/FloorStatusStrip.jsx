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
// staff size. The Waiting List places the inline strip next to its ticker.
// Tournament Clocks use the strip's own bottom bar with product attribution.
export default function FloorStatusStrip({ venueId, strings, size = 'tv', deviceConfig = null, showPoweredBy = false, inline = false }) {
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
  const grouped = Array.isArray(strings);
  const groups = asArray(strings).filter(group => Array.isArray(group) && group.length);
  const hasRotation = grouped ? groups.length > 0 : rotations.length > 0;
  const hasFloorContent = hasRotation || (hasStatusForVenue && (!status.data || breaks.length > 0));

  if (!hasFloorContent && !showPoweredBy) return null;

  const tv = size !== 'compact';
  const iconSize = tv ? 34 : 18;
  const floorItems = hasFloorContent ? (
    <aside
      aria-label="Dealer Rotation And Table Breaks"
      data-size={tv ? 'tv' : 'compact'}
      className={showPoweredBy || inline
        ? (tv
          ? 'cmd-tv-floor-strip cmd-tv-floor-strip--inline flex flex-nowrap items-center min-w-0 overflow-hidden font-semibold text-[#F2F7FF]'
          : 'flex flex-nowrap items-center gap-x-6 min-w-0 overflow-hidden text-sm font-semibold text-[#F2F7FF]')
        : (tv
          ? 'cmd-tv-floor-strip shrink-0 border-t border-[#445E77] bg-[#0A1829] flex flex-wrap items-center font-semibold text-[#F2F7FF]'
          : 'shrink-0 border-t border-[#445E77] bg-[#0A1829] px-4 py-2 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm font-semibold text-[#F2F7FF]')}
    >
      {!grouped && !status.data && <span className="text-[#BDD0E2] truncate">Floor Status Unavailable</span>}
      {grouped && hasRotation && (
        <span className="inline-flex items-center gap-3 min-w-0 whitespace-nowrap" data-dealer-strings="">
          Dealer Rotation ·
          {groups.map(group => <span key={group[0]} className="inline-flex items-center gap-2 mr-4">
            {group.map(n => `T${n}`).join(' ')}
            <b className="px-1 border border-[#BDD0E2] rounded" title="Break">B</b>
          </span>)}
        </span>
      )}
      {!grouped && rotations.length > 0 && <span className="inline-flex items-center gap-2 min-w-0 truncate"><Repeat2 size={iconSize} className="shrink-0 text-[#F2F7FF]" aria-hidden="true" /><span className="truncate">Dealer Rotation · {rotations.map(n => `T${n}`).join(', ')}</span></span>}
      {breaks.length > 0 && <span className="inline-flex items-center gap-2 shrink-0"><Coffee size={iconSize} className="shrink-0 text-[#F2F7FF]" aria-hidden="true" /> Table Break · {breaks.map(n => `T${n}`).join(', ')}</span>}
    </aside>
  ) : null;

  if (!showPoweredBy) return floorItems;

  return (
    <div
      data-tv-bottom-bar="1"
      className="cmd-tv-bottom-bar shrink-0 border-t border-[#445E77] bg-[#0A1829] flex flex-nowrap items-center justify-between gap-x-6 text-[#F2F7FF] overflow-hidden"
    >
      <div className="cmd-tv-bottom-copy">{floorItems}</div>
      <span
        data-tv-powered-by="1"
        className="cmd-tv-powered-by ml-auto shrink-0 text-right font-semibold tracking-wider text-[#BDD0E2] whitespace-nowrap"
      >
        Powered By Smarter Poker
      </span>
    </div>
  );
}
