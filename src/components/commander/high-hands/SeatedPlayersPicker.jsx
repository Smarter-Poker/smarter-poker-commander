/**
 * 1-Tap Seated-Player Picker & Live Eligibility Check (Phase 4 Item #21)
 *
 * Fetches GET /api/commander/high-hands/seated-players?table_number=... when
 * staff enter a valid table number, renders 1-tap seat chips, and surfaces
 * fail-closed Self-Excluded and Unlinked Member eligibility badges.
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, Info, Loader2, Users } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { SatinChip } from '../shared/Satin';

export default function SeatedPlayersPicker({
  venueId,
  tableNumber,
  selectedSeatNumber = null,
  onSelectPlayer,
  disabled = false,
}) {
  const [players, setPlayers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [lookupError, setLookupError] = useState('');

  const parsedTable = parseInt(String(tableNumber ?? '').trim(), 10);
  const hasValidTable = Number.isInteger(parsedTable) && parsedTable > 0 && parsedTable <= 500;

  useEffect(() => {
    if (!venueId || !hasValidTable) {
      setPlayers([]);
      setLookupError('');
      setLoading(false);
      return undefined;
    }

    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setLookupError('');
      try {
        const res = await commanderFetch(
          `/api/commander/high-hands/seated-players?table_number=${encodeURIComponent(parsedTable)}&venue_id=${encodeURIComponent(venueId)}`,
          { signal: ctrl.signal }
        );
        const json = await readJson(res);
        if (ctrl.signal.aborted) return;
        if (!res.ok || json?.success === false) {
          const msg = (typeof json?.error === 'string' && json.error)
            || json?.error?.message
            || 'Could Not Verify Seated Players';
          setPlayers([]);
          setLookupError(msg);
          return;
        }
        const d = apiData(json);
        const list = asArray(json?.players).length > 0 ? asArray(json.players) : asArray(d.players);
        setPlayers(list);
      } catch (err) {
        if (err?.name !== 'AbortError') {
          setPlayers([]);
          setLookupError('Could Not Load Seated Players For This Table');
        }
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 200);

    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [venueId, parsedTable, hasValidTable]);

  if (!hasValidTable) return null;

  return (
    <div
      data-testid="seated-players-picker"
      className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[#BDD0E2] inline-flex items-center gap-1.5">
          <Users className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
          Seated Players At Table {parsedTable}
        </span>
        {loading && <Loader2 className="w-3.5 h-3.5 text-[#F2F7FF] animate-spin" aria-hidden="true" />}
      </div>

      {lookupError && (
        <div role="alert" className="p-2 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#FCA5A5] font-medium flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{lookupError}</span>
        </div>
      )}

      {!loading && !lookupError && players.length === 0 && (
        <p className="text-xs text-[#93A9C0]">No Seated Players Found At Table {parsedTable}.</p>
      )}

      {players.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {players.map((p) => {
            const isSelected = selectedSeatNumber === p.seat_number;
            return (
              <SatinChip
                key={`${p.seat_number}-${p.id || p.display_name}`}
                selected={isSelected}
                tone={p.excluded ? 'danger' : 'default'}
                disabled={disabled}
                onClick={() => onSelectPlayer?.(p)}
                data-testid="seated-player-chip"
                className="min-h-[44px] px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <span>Seat {p.seat_number} · {p.display_name}</span>
                {p.excluded && (
                  <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444]" aria-hidden="true" />
                )}
                {!p.excluded && !p.linked && (
                  <Info className="w-3.5 h-3.5 text-[#BDD0E2]" aria-hidden="true" />
                )}
              </SatinChip>
            );
          })}
        </div>
      )}
    </div>
  );
}
