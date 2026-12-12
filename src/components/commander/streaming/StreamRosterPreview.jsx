/**
 * Lazy-loaded Selected Feature Table Live Roster & Quick Actions Preview.
 */
import { Tv, Copy, Settings } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { asArray } from '../../../lib/commander/apiShape';
import { buildObsOverlayUrl } from './streamOverlayUtils';

export default function StreamRosterPreview({
  stream,
  venueId,
  origin,
  onCopyUrl,
  onConfigure,
}) {
  if (!stream) return null;
  const seats = asArray(stream.seated_players);
  const obsUrl = buildObsOverlayUrl(origin, venueId, stream);

  return (
    <SatinPanel as="section" depth="raised" className="p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Tv className="w-5 h-5 text-[#00D4FF]" />
            Feature Table {stream.table_number} - OBS Overlay &amp; Live Roster
          </h2>
          <p className="text-xs text-[#93A9C0] mt-0.5">
            {stream.game_info || 'No Active Game'} | Delay: {stream.delay_minutes ?? 15}m
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => onCopyUrl(obsUrl, stream.table_number)}
            className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
          >
            <Copy className="w-4 h-4" />
            Copy Overlay URL
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => onConfigure(stream)}
            className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
          >
            <Settings className="w-4 h-4" />
            Configure RFID &amp; Overlay
          </SatinButton>
        </div>
      </div>

      <div>
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
          Seated Players ({seats.length}/{stream.max_seats || 9})
        </p>
        {seats.length === 0 ? (
          <SatinPanel depth="inset" className="p-4 text-sm text-[#93A9C0]">
            No Seated Players Reported For Table {stream.table_number} Yet.
          </SatinPanel>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
            {seats.map((seat) => (
              <div
                key={`${stream.table_id}-seat-${seat.seat_number}`}
                className="p-2.5 rounded-lg bg-[#040D18] border border-[#2A4560] flex items-center gap-2"
              >
                <span className="w-7 h-7 rounded-full bg-[#0C55C0]/30 border border-[#38BDF8]/40 text-[#86DAFF] text-xs font-bold flex items-center justify-center shrink-0">
                  S{seat.seat_number}
                </span>
                <span className="text-xs font-medium text-white truncate">
                  {seat.player_name}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </SatinPanel>
  );
}
