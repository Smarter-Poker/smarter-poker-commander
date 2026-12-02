/**
 * FlightMergeModal - Day 2 Flight Merge & Redraw + Satellite Ticket Issuance
 * Lazy-loaded #SMARTERDESIGN modal for Tournament Directors.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  X,
  GitMerge,
  Ticket,
  Printer,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Users,
  Shuffle,
  Check,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { openPrintReport } from '../../../lib/commander/reportExport';
import { getStaffData } from '../../../lib/commander/clientAuth';

function resolveVenueContext(propVenueId) {
  let staff = {};
  try {
    staff = getStaffData() || {};
  } catch {
    staff = {};
  }
  let venue = {};
  try {
    if (typeof window !== 'undefined') {
      venue = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {};
    }
  } catch {
    venue = {};
  }
  return {
    venueId: propVenueId || staff.venue_id || venue.id || null,
    venueName: staff.venue_name || venue.name || 'Club Commander',
  };
}

function formatMoney(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '$0';
  return '$' + Math.round(num).toLocaleString();
}

function formatIssuedTime(ts) {
  if (!ts) return '--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function FlightMergeModal({
  isOpen,
  onClose,
  tournamentId,
  tournament,
  entries = [],
  venueId: propVenueId,
  onMerged,
  onToast,
}) {
  const [activeTab, setActiveTab] = useState('merge'); // 'merge' | 'satellites'
  const [venueTournaments, setVenueTournaments] = useState([]);
  const [loadingTournaments, setLoadingTournaments] = useState(false);

  // ── Tab 1: Day 2 Flight Merge & Redraw ──
  const [selectedFlightIds, setSelectedFlightIds] = useState([]);
  const [mergeMode, setMergeMode] = useState('best_stack'); // 'best_stack' | 'cumulative'
  const [seatsPerTable, setSeatsPerTable] = useState(9);
  const [tableNumbersInput, setTableNumbersInput] = useState('');
  const [merging, setMerging] = useState(false);
  const [mergeResult, setMergeResult] = useState(null);
  const [mergeError, setMergeError] = useState('');

  // ── Tab 2: Satellite Ticket Issuance ──
  const [tickets, setTickets] = useState([]);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [selectedEntryId, setSelectedEntryId] = useState('');
  const [playerName, setPlayerName] = useState('');
  const [targetEventId, setTargetEventId] = useState('');
  const [seatValue, setSeatValue] = useState('');
  const [autoRegister, setAutoRegister] = useState(true);
  const [issuing, setIssuing] = useState(false);
  const [ticketError, setTicketError] = useState('');

  const { venueId, venueName } = useMemo(
    () => resolveVenueContext(propVenueId || tournament?.venue_id),
    [propVenueId, tournament?.venue_id]
  );

  const loadData = useCallback(
    async (signal) => {
      if (!tournamentId) return;
      const opts = signal ? { signal } : {};
      setLoadingTournaments(true);
      setLoadingTickets(true);
      try {
        const requests = [
          commanderFetch(`/api/commander/tournaments/${tournamentId}/satellite-tickets`, opts),
        ];
        if (venueId) {
          requests.push(
            commanderFetch(
              `/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&limit=100`,
              opts
            )
          );
        }

        const [ticketsRes, tournamentsRes] = await Promise.all(requests);
        const ticketsJson = await readJson(ticketsRes);
        if (ticketsRes.ok && ticketsJson?.success) {
          setTickets(asArray(apiData(ticketsJson).tickets));
        }

        if (tournamentsRes) {
          const tJson = await readJson(tournamentsRes);
          if (tournamentsRes.ok && tJson?.success) {
            const list = asArray(apiData(tJson).tournaments).filter(
              (t) => String(t.id) !== String(tournamentId)
            );
            setVenueTournaments(list);
          }
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          console.warn('[FlightMergeModal] load error:', err);
        }
      } finally {
        setLoadingTournaments(false);
        setLoadingTickets(false);
      }
    },
    [tournamentId, venueId]
  );

  useEffect(() => {
    if (!isOpen || !tournamentId) return;
    const controller = new AbortController();
    loadData(controller.signal);
    return () => {
      controller.abort();
    };
  }, [isOpen, tournamentId, loadData]);

  const toggleFlight = (id) => {
    setSelectedFlightIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleMergeFlights = async () => {
    if (selectedFlightIds.length === 0) {
      setMergeError('Select At Least One Source Flight To Merge.');
      return;
    }
    setMergeError('');
    setMerging(true);
    try {
      const parsedTables = tableNumbersInput
        .split(/[,\s]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);

      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/merge-flights`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_tournament_ids: selectedFlightIds,
          mode: mergeMode,
          seats_per_table: Number(seatsPerTable) || 9,
          table_numbers: parsedTables,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractErrorMessage(json, 'Flight Merge Failed. Please Try Again.');
        setMergeError(msg);
        onToast?.({ type: 'error', text: msg });
        return;
      }

      const data = apiData(json);
      setMergeResult(data);
      onToast?.({
        type: 'success',
        text: `Merged ${data.merged_count || 0} Players Across ${asArray(data.tables_used).length} Tables.`,
      });
      if (onMerged) {
        await onMerged();
      }
    } catch (err) {
      console.warn('[FlightMergeModal] merge error:', err);
      const msg = 'Flight Merge Failed. Check Your Connection And Try Again.';
      setMergeError(msg);
      onToast?.({ type: 'error', text: msg });
    } finally {
      setMerging(false);
    }
  };

  const handlePrintMergeAssignments = () => {
    const assignments = asArray(mergeResult?.assignments);
    if (assignments.length === 0) return;
    const printed = openPrintReport({
      title: `Day 2 Seat Assignments — ${tournament?.name || 'Tournament'}`,
      subtitle: `${mergeMode === 'cumulative' ? 'Cumulative Stack' : 'Best Stack Forward'} | ${assignments.length} Players Seated`,
      venueName,
      summaryPairs: [
        { label: 'Merged Players', value: String(mergeResult?.merged_count || assignments.length) },
        { label: 'Surrendered Bags', value: String(mergeResult?.surrendered_bags || 0) },
        { label: 'Tables Used', value: asArray(mergeResult?.tables_used).join(', ') || '--' },
        { label: 'Seats Per Table', value: String(seatsPerTable) },
      ],
      sections: [
        {
          title: 'Day 2 Seat Redraw Batch',
          headers: ['Table', 'Seat', 'Player Name', 'Day 2 Chips', 'Source Flight'],
          rows: assignments.map((a) => [
            `Table ${a.table_number}`,
            `Seat ${a.seat_number}`,
            a.player_name || 'Player',
            Number(a.current_chips || 0).toLocaleString(),
            asArray(a.source_flight_names).join(', ') || '--',
          ]),
        },
      ],
      notice: 'Official Day 2 Redraw Sheet. Verify Bag Seal And Chip Count With Floor Staff Before Play.',
    });
    if (!printed) {
      onToast?.({ type: 'error', text: 'Popup Blocked. Allow Popups To Print Seat Assignments.' });
    }
  };

  const handlePickPlayerEntry = (entryId) => {
    setSelectedEntryId(entryId);
    const match = asArray(entries).find((e) => String(e.entry_id || e.id) === String(entryId));
    if (match) {
      setPlayerName(match.player_name || match.profiles?.display_name || '');
    }
  };

  const handlePickTargetEvent = (evId) => {
    setTargetEventId(evId);
    const match = venueTournaments.find((t) => String(t.id) === String(evId));
    if (match && match.buyin_amount != null) {
      setSeatValue(String(match.buyin_amount));
    }
  };

  const handleIssueTicket = async (e) => {
    e.preventDefault();
    const trimmedName = playerName.trim();
    if (!trimmedName) {
      setTicketError('Player Name Is Required.');
      return;
    }
    setTicketError('');
    setIssuing(true);
    try {
      const matchedEntry = asArray(entries).find(
        (item) => String(item.entry_id || item.id) === String(selectedEntryId)
      );
      const selectedTarget = venueTournaments.find((t) => String(t.id) === String(targetEventId));

      const res = await commanderFetch(
        `/api/commander/tournaments/${tournamentId}/satellite-tickets`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            player_name: trimmedName,
            player_id: matchedEntry?.player_id || null,
            target_tournament_id: targetEventId || null,
            target_tournament_name: selectedTarget?.name || undefined,
            buyin_value: seatValue !== '' ? Number(seatValue) : undefined,
            auto_register: Boolean(autoRegister && targetEventId),
          }),
        }
      );

      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractErrorMessage(json, 'Could Not Issue Satellite Voucher.');
        setTicketError(msg);
        onToast?.({ type: 'error', text: msg });
        return;
      }

      const data = apiData(json);
      if (data.ticket) {
        setTickets((prev) => [...prev, data.ticket]);
      }
      setSelectedEntryId('');
      setPlayerName('');
      onToast?.({
        type: 'success',
        text: data.auto_registered
          ? `Voucher ${data.ticket?.voucher_code || ''} Issued And Player Auto-Registered.`
          : `Voucher ${data.ticket?.voucher_code || ''} Issued Successfully.`,
      });
    } catch (err) {
      console.warn('[FlightMergeModal] issue ticket error:', err);
      const msg = 'Could Not Issue Satellite Voucher. Check Your Connection.';
      setTicketError(msg);
      onToast?.({ type: 'error', text: msg });
    } finally {
      setIssuing(false);
    }
  };

  const handlePrintVoucher = (ticket) => {
    if (!ticket) return;
    const printed = openPrintReport({
      title: `Satellite Seat Voucher — ${ticket.voucher_code}`,
      subtitle: `Issued From ${tournament?.name || 'Satellite Event'}`,
      venueName,
      summaryPairs: [
        { label: 'Voucher Code', value: ticket.voucher_code || '--' },
        { label: 'Player', value: ticket.player_name || 'Player' },
        { label: 'Seat Value', value: formatMoney(ticket.buyin_value) },
        { label: 'Status', value: ticket.status === 'redeemed' ? 'Redeemed' : 'Issued' },
      ],
      sections: [
        {
          title: 'Voucher Details',
          headers: ['Field', 'Value'],
          rows: [
            ['Target Main Event', ticket.target_tournament_name || 'Main Event'],
            ['Voucher Code', ticket.voucher_code || '--'],
            ['Player Name', ticket.player_name || 'Player'],
            ['Buy-In Value', formatMoney(ticket.buyin_value)],
            ['Issued By', ticket.issued_by || 'Manager'],
            ['Issued At', formatIssuedTime(ticket.issued_at)],
            ['Status', ticket.status === 'redeemed' ? 'Redeemed (Registered)' : 'Issued (Valid For Redemption)'],
          ],
        },
      ],
      notice: 'Present This Voucher With Photo ID At The Tournament Registration Cage To Claim Your Seat.',
    });
    if (!printed) {
      onToast?.({ type: 'error', text: 'Popup Blocked. Allow Popups To Print This Voucher.' });
    }
  };

  if (!isOpen) return null;

  const assignments = asArray(mergeResult?.assignments);
  const playerOptions = asArray(entries).filter((e) => e && e.status !== 'cancelled');

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Flights And Satellites"
      onClick={onClose}
    >
      <div
        className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col text-[#F2F7FF]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#445E77] flex items-center justify-between gap-3 bg-[#040D18]">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-[#F2F7FF] truncate">
              Flights &amp; Satellites
            </h2>
            <p className="text-xs text-[#9FB3C8] truncate">
              {tournament?.name || 'Tournament Operations'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Flights And Satellites"
            className="w-10 h-10 rounded-xl bg-[#132A42] border border-[#2A4560] flex items-center justify-center text-[#F2F7FF] active:bg-[#2A4560] flex-shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 pb-2 border-b border-[#2A4560] bg-[#040D18] flex gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('merge')}
            className={`flex-1 min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-2 border transition-colors ${
              activeTab === 'merge'
                ? 'bg-[#0C55C0] border-[#1981EC] text-[#F2F7FF]'
                : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2] active:bg-[#132A42]'
            }`}
          >
            <GitMerge className="w-4 h-4" /> Day 2 Flight Merge &amp; Redraw
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('satellites')}
            className={`flex-1 min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-2 border transition-colors ${
              activeTab === 'satellites'
                ? 'bg-[#0C55C0] border-[#1981EC] text-[#F2F7FF]'
                : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2] active:bg-[#132A42]'
            }`}
          >
            <Ticket className="w-4 h-4" /> Satellite Ticket Issuance
            {tickets.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-[#22D3EE]/20 text-[#22D3EE] text-xs font-bold">
                {tickets.length}
              </span>
            )}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {activeTab === 'merge' ? (
            <>
              {/* Source Flights Picker */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">
                    Select Source Day 1 Flights
                  </label>
                  <span className="text-xs text-[#86DAFF] font-semibold">
                    {selectedFlightIds.length} Selected
                  </span>
                </div>
                {loadingTournaments ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#9FB3C8]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#22D3EE]" /> Loading Venue Flights...
                  </div>
                ) : venueTournaments.length === 0 ? (
                  <div className="p-4 rounded-xl bg-[#040D18] border border-[#2A4560] text-xs text-[#9FB3C8] text-center">
                    No Other Venue Tournaments Available To Merge.
                  </div>
                ) : (
                  <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                    {venueTournaments.map((flight) => {
                      const checked = selectedFlightIds.includes(flight.id);
                      return (
                        <button
                          key={flight.id}
                          type="button"
                          onClick={() => toggleFlight(flight.id)}
                          className={`w-full px-3 py-2.5 rounded-xl border text-left flex items-center gap-3 transition-colors ${
                            checked
                              ? 'bg-[#0C55C0]/20 border-[#1981EC] text-[#F2F7FF]'
                              : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2] active:bg-[#132A42]'
                          }`}
                        >
                          <span
                            className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ${
                              checked
                                ? 'bg-[#1981EC] border-[#86DAFF] text-[#F2F7FF]'
                                : 'bg-[#0A1829] border-[#445E77]'
                            }`}
                          >
                            {checked && <Check className="w-3.5 h-3.5" />}
                          </span>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold text-[#F2F7FF] truncate">
                              {flight.name}
                              {flight.flight_label ? ` (${flight.flight_label})` : ''}
                            </p>
                            <p className="text-xs text-[#9FB3C8]">
                              {flight.players_remaining ?? flight.current_entries ?? 0} Players · {formatMoney(flight.buyin_amount)}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Merge Mode Selector */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-2">
                  Multi-Bag Rule
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setMergeMode('best_stack')}
                    className={`p-3 rounded-xl border text-left transition-colors ${
                      mergeMode === 'best_stack'
                        ? 'bg-[#0C55C0]/25 border-[#22D3EE] text-[#F2F7FF]'
                        : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2]'
                    }`}
                  >
                    <p className="text-sm font-bold text-[#F2F7FF]">Best Stack Forward</p>
                    <p className="text-xs text-[#9FB3C8] mt-0.5">
                      Keeps Highest Bag And Surrenders Smaller Bags
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMergeMode('cumulative')}
                    className={`p-3 rounded-xl border text-left transition-colors ${
                      mergeMode === 'cumulative'
                        ? 'bg-[#0C55C0]/25 border-[#22D3EE] text-[#F2F7FF]'
                        : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2]'
                    }`}
                  >
                    <p className="text-sm font-bold text-[#F2F7FF]">Cumulative Stack</p>
                    <p className="text-xs text-[#9FB3C8] mt-0.5">
                      Combines Chip Stacks Across All Qualified Flights
                    </p>
                  </button>
                </div>
              </div>

              {/* Table Configuration */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                    Seats Per Table
                  </label>
                  <select
                    value={seatsPerTable}
                    onChange={(e) => setSeatsPerTable(Number(e.target.value))}
                    aria-label="Seats Per Table"
                    className="w-full h-11 px-3 rounded-xl bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] focus:border-[#22D3EE] focus:outline-none"
                  >
                    {[6, 7, 8, 9, 10].map((n) => (
                      <option key={n} value={n}>
                        {n}-Handed
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                    Table Numbers (Optional)
                  </label>
                  <input
                    type="text"
                    value={tableNumbersInput}
                    onChange={(e) => setTableNumbersInput(e.target.value)}
                    placeholder="Auto (1, 2, 3...)"
                    aria-label="Table Numbers"
                    className="w-full h-11 px-3 rounded-xl bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#22D3EE] focus:outline-none"
                  />
                </div>
              </div>

              {mergeError && (
                <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center gap-2 text-xs text-[#EF4444] font-semibold">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                  <span>{mergeError}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleMergeFlights}
                disabled={merging || selectedFlightIds.length === 0}
                className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#0C55C0] border border-[#1981EC] text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 active:bg-[#1981EC] disabled:opacity-50"
              >
                {merging ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Merging Flights &amp; Drawing Seats...
                  </>
                ) : (
                  <>
                    <Shuffle className="w-4 h-4 text-[#22D3EE]" /> Merge Flights &amp; Redraw Seats
                  </>
                )}
              </button>

              {/* Merge Result Table */}
              {mergeResult && (
                <div className="rounded-xl border border-[#10B981]/40 bg-[#040D18] overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#2A4560] flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-[#10B981]" />
                      <span className="text-sm font-bold text-[#F2F7FF]">
                        Day 2 Redraw Complete ({mergeResult.merged_count || 0} Seated)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handlePrintMergeAssignments}
                      disabled={assignments.length === 0}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#10B981] text-[#040D18] text-xs font-bold flex items-center gap-1.5 active:opacity-90 disabled:opacity-50"
                    >
                      <Printer className="w-4 h-4" /> Print Seat Assignments
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-2 p-3 border-b border-[#2A4560] text-center">
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-xs text-[#9FB3C8]">Merged Players</p>
                      <p className="text-base font-bold text-[#22D3EE]">
                        {mergeResult.merged_count || 0}
                      </p>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-xs text-[#9FB3C8]">Surrendered Bags</p>
                      <p className="text-base font-bold text-[#F2F7FF]">
                        {mergeResult.surrendered_bags || 0}
                      </p>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-xs text-[#9FB3C8]">Tables Used</p>
                      <p className="text-base font-bold text-[#10B981]">
                        {asArray(mergeResult.tables_used).length}
                      </p>
                    </div>
                  </div>

                  {assignments.length > 0 ? (
                    <div className="max-h-56 overflow-y-auto">
                      <table className="w-full text-xs">
                        <thead className="bg-[#132A42] text-[#BDD0E2] sticky top-0">
                          <tr>
                            <th className="px-3 py-2 text-left">Table</th>
                            <th className="px-3 py-2 text-left">Seat</th>
                            <th className="px-3 py-2 text-left">Player</th>
                            <th className="px-3 py-2 text-right">Chips</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#2A4560]">
                          {assignments.map((a, idx) => (
                            <tr key={a.entry_id || `${a.table_number}-${a.seat_number}-${idx}`}>
                              <td className="px-3 py-2 font-mono font-bold text-[#86DAFF]">
                                T{a.table_number}
                              </td>
                              <td className="px-3 py-2 font-mono text-[#BDD0E2]">
                                S{a.seat_number}
                              </td>
                              <td className="px-3 py-2 font-semibold text-[#F2F7FF]">
                                {a.player_name}
                              </td>
                              <td className="px-3 py-2 text-right font-mono font-bold text-[#10B981]">
                                {Number(a.current_chips || 0).toLocaleString()}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="px-4 py-4 text-xs text-[#9FB3C8] text-center">
                      All Selected Survivors Are Already Seated In This Event.
                    </p>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              {/* Satellite Ticket Issuance Form */}
              <form onSubmit={handleIssueTicket} className="space-y-3 bg-[#040D18] border border-[#2A4560] rounded-xl p-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                      Pick Registered Player
                    </label>
                    <select
                      value={selectedEntryId}
                      onChange={(e) => handlePickPlayerEntry(e.target.value)}
                      aria-label="Pick Registered Player"
                      className="w-full h-11 px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] focus:border-[#22D3EE] focus:outline-none"
                    >
                      <option value="">Select Player Or Type Below</option>
                      {playerOptions.map((p) => {
                        const eid = p.entry_id || p.id;
                        const label = p.player_name || p.profiles?.display_name || 'Player';
                        return (
                          <option key={eid} value={eid}>
                            {label}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                      Player Name
                    </label>
                    <input
                      type="text"
                      value={playerName}
                      onChange={(e) => setPlayerName(e.target.value)}
                      placeholder="Enter Winner Full Name"
                      aria-label="Player Name"
                      className="w-full h-11 px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#22D3EE] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                      Target Main Event
                    </label>
                    <select
                      value={targetEventId}
                      onChange={(e) => handlePickTargetEvent(e.target.value)}
                      aria-label="Target Main Event"
                      className="w-full h-11 px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] focus:border-[#22D3EE] focus:outline-none"
                    >
                      <option value="">Open Seat Voucher (No Target)</option>
                      {venueTournaments.map((ev) => (
                        <option key={ev.id} value={ev.id}>
                          {ev.name} ({formatMoney(ev.buyin_amount)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                      Seat Value ($)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={seatValue}
                      onChange={(e) => setSeatValue(e.target.value)}
                      placeholder="500"
                      aria-label="Seat Value"
                      className="w-full h-11 px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#22D3EE] focus:outline-none"
                    />
                  </div>
                </div>

                {/* Auto-Register Toggle */}
                <label className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-[#0A1829] border border-[#2A4560] cursor-pointer">
                  <div>
                    <p className="text-sm font-semibold text-[#F2F7FF]">
                      Auto-Register In Target Event
                    </p>
                    <p className="text-xs text-[#9FB3C8]">
                      Automatically Adds Winner To The Selected Main Event Roster
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoRegister}
                    onChange={(e) => setAutoRegister(e.target.checked)}
                    disabled={!targetEventId}
                    className="w-5 h-5 accent-[#1981EC] flex-shrink-0"
                  />
                </label>

                {ticketError && (
                  <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center gap-2 text-xs text-[#EF4444] font-semibold">
                    <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                    <span>{ticketError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={issuing || !playerName.trim()}
                  className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#0C55C0] border border-[#1981EC] text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 active:bg-[#1981EC] disabled:opacity-50"
                >
                  {issuing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Issuing Voucher...
                    </>
                  ) : (
                    <>
                      <Ticket className="w-4 h-4 text-[#22D3EE]" /> Issue Satellite Voucher
                    </>
                  )}
                </button>
              </form>

              {/* Issued Vouchers List */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-[#86DAFF]" /> Issued Vouchers ({tickets.length})
                  </h3>
                </div>

                {loadingTickets ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#9FB3C8]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#22D3EE]" /> Loading Vouchers...
                  </div>
                ) : tickets.length === 0 ? (
                  <div className="p-5 rounded-xl bg-[#040D18] border border-[#2A4560] text-xs text-[#9FB3C8] text-center">
                    No Satellite Vouchers Issued For This Tournament Yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {[...tickets].reverse().map((tk) => (
                      <div
                        key={tk.id || tk.voucher_code}
                        className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2 py-0.5 rounded-md bg-[#0C55C0]/30 border border-[#1981EC]/50 text-[#86DAFF] font-mono text-xs font-bold">
                              {tk.voucher_code}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-md text-xs font-bold ${
                                tk.status === 'redeemed'
                                  ? 'bg-[#10B981]/20 text-[#10B981]'
                                  : 'bg-[#22D3EE]/20 text-[#22D3EE]'
                              }`}
                            >
                              {tk.status === 'redeemed' ? 'Redeemed' : 'Issued'}
                            </span>
                          </div>
                          <p className="text-sm font-bold text-[#F2F7FF] mt-1 truncate">
                            {tk.player_name}
                          </p>
                          <p className="text-xs text-[#9FB3C8] truncate">
                            {tk.target_tournament_name || 'Main Event'} · {formatMoney(tk.buyin_value)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handlePrintVoucher(tk)}
                          className="min-h-[40px] px-3 py-2 rounded-xl bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 active:bg-[#2A4560] flex-shrink-0"
                        >
                          <Printer className="w-4 h-4 text-[#22D3EE]" /> Print Voucher
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
