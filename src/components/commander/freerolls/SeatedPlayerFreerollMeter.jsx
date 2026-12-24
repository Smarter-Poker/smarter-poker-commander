/**
 * SeatedPlayerFreerollMeter
 *
 * Compact, high-contrast #SMARTERDESIGN table-tablet qualification strip & drawer.
 * Displays live per-seat freeroll countdowns ("Seat 3: 45m More To Lock $5,000 Freeroll Seat!"
 * or "Locked In!") for seated cash players.
 *
 * Dynamically loaded via `next/dynamic` (`ssr: false`) on `/commander/tablet/[tableNumber]`.
 * Uses tablet-scoped guarded fetch only (no staff console fetch or eager Supabase/Node crypto).
 */
import { useState, useEffect, useCallback } from 'react';
import { Trophy, CheckCircle2, ChevronUp, ChevronDown } from 'lucide-react';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { SatinButton } from '../shared/Satin';

export function formatRemainingDurationLabel(hoursRemaining) {
  const hrs = Math.max(0, Number(hoursRemaining) || 0);
  if (hrs <= 0) return '0m';
  const totalMinutes = Math.max(1, Math.round(hrs * 60));
  const wholeHours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (wholeHours === 0) return `${mins}m`;
  if (mins === 0) return `${wholeHours}h`;
  return `${wholeHours}h ${mins}m`;
}

export function formatFreerollSeatCountdown(seat = {}) {
  const seatNum = seat?.seat_number ?? '?';
  const pool = Math.max(0, Math.round(Number(seat?.prize_pool) || 0));
  const prizeLabel = pool > 0 ? `$${pool.toLocaleString('en-US')} Freeroll Seat` : 'Freeroll Seat';

  if (seat?.is_qualified || Number(seat?.hours_remaining) <= 0) {
    return `Seat ${seatNum}: Locked In!`;
  }
  const remLabel = formatRemainingDurationLabel(seat?.hours_remaining);
  return `Seat ${seatNum}: ${remLabel} More To Lock ${prizeLabel}!`;
}

export default function SeatedPlayerFreerollMeter({
  venueId,
  tableNumber,
  fetchFn = null,
  preview = false,
  isTournamentTable = false,
}) {
  const [seats, setSeats] = useState([]);
  const [freeroll, setFreeroll] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const loadSeatProgress = useCallback(
    async (signal) => {
      if (isTournamentTable || !venueId || !tableNumber) return;
      try {
        const url = `/api/commander/freerolls/seat-progress?venue_id=${encodeURIComponent(
          String(venueId)
        )}&table_number=${encodeURIComponent(String(tableNumber))}`;
        const runner = typeof fetchFn === 'function' ? fetchFn : fetch;
        const opts = signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {};
        const res = await runner(url, opts);
        if (!res || !res.ok) return;
        const json = await res.json().catch(() => null);
        if (!json || json.success !== true) return;
        const payload = apiData(json);
        setFreeroll(payload?.freeroll || null);
        setSeats(asArray(payload?.seats));
      } catch {
        /* fail-silent on kiosk tablets */
      }
    },
    [isTournamentTable, venueId, tableNumber, fetchFn]
  );

  useEffect(() => {
    if (isTournamentTable || !venueId || !tableNumber) {
      setSeats([]);
      setFreeroll(null);
      return undefined;
    }
    const ctrl = new AbortController();
    loadSeatProgress(ctrl.signal);
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadSeatProgress(ctrl.signal);
    }, 30000);
    return () => {
      ctrl.abort();
      clearInterval(interval);
    };
  }, [isTournamentTable, venueId, tableNumber, loadSeatProgress]);

  if (isTournamentTable || !venueId || !tableNumber || seats.length === 0) {
    return null;
  }

  const eventTitle = freeroll?.name || seats[0]?.freeroll_name || 'Club Free Roll';
  const pool = Math.max(0, Math.round(Number(freeroll?.prize_pool ?? seats[0]?.prize_pool) || 0));

  return (
    <div
      data-testid="seated-player-freeroll-meter"
      className="shrink-0 w-full bg-[#0D192E] border-t border-[#1054AE] text-[#F2F7FF] z-20"
    >
      {drawerOpen && (
        <div className="px-4 py-3 bg-[#132240] border-b border-[#445E77]">
          <div className="flex items-center justify-between gap-3 mb-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <Trophy className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
              <span className="text-sm font-extrabold text-[#FFFFFF] truncate">
                {eventTitle}
                {pool > 0 ? ` · $${pool.toLocaleString('en-US')} GTD` : ''}
              </span>
            </div>
            <span className="text-xs font-bold text-[#BDD0E2] shrink-0">
              Live Table Qualification Progress
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {seats.map((seat) => {
              const pct = Math.max(0, Math.min(100, Number(seat.pct_complete) || 0));
              return (
                <div
                  key={seat.seat_number}
                  className="rounded-xl bg-[#132240] border border-[#445E77] px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-bold">
                    <span className="text-[#FFFFFF] truncate">
                      {`Seat ${seat.seat_number} · ${seat.player_first_name || 'Player'}`}
                    </span>
                    <span className="text-[#EBF3FF] shrink-0">
                      {seat.is_qualified ? 'Locked In!' : `${pct}%`}
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-[#0D192E] border border-[#445E77] overflow-hidden mt-1.5">
                    <div
                      className="h-full bg-[#1054AE]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <p className="text-[11px] font-semibold text-[#BDD0E2] mt-1 truncate">
                    {formatFreerollSeatCountdown(seat)}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="px-3 py-1.5 flex items-center justify-between gap-2.5 overflow-hidden">
        <div className="flex items-center gap-2 overflow-x-auto min-w-0">
          <span className="inline-flex items-center gap-1 rounded-md bg-[#1054AE] px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-wider text-[#FFFFFF] shrink-0">
            <Trophy className="w-3 h-3 text-[#FFFFFF]" aria-hidden="true" />
            Free Roll Meter
          </span>
          {seats.slice(0, 4).map((seat) => (
            <span
              key={seat.seat_number}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#132240] border border-[#445E77] px-2.5 py-0.5 text-xs font-bold text-[#F2F7FF] whitespace-nowrap shrink-0"
            >
              {seat.is_qualified && (
                <CheckCircle2 className="w-3.5 h-3.5 text-[#EBF3FF] shrink-0" aria-hidden="true" />
              )}
              <span>{formatFreerollSeatCountdown(seat)}</span>
            </span>
          ))}
        </div>

        {!preview && (
          <SatinButton
            variant="secondary"
            size="sm"
            type="button"
            onClick={() => setDrawerOpen((prev) => !prev)}
            aria-expanded={drawerOpen}
            className="px-2.5 py-1 text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1 shrink-0"
          >
            <span>{drawerOpen ? 'Hide Meter' : `All Seats (${seats.length})`}</span>
            {drawerOpen ? (
              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
            )}
          </SatinButton>
        )}
      </div>
    </div>
  );
}
