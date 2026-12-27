/**
 * CombineFlightsModal - Multi-Flight Day 1 To Day 2 Bag Combine & Best-Stack-Forward TD Wizard (P5-05)
 *
 * Discovers linked Day 1 flights (`parent_tournament_id === tournamentId`) and sibling
 * multi-day flights in the venue (`/api/commander/tournaments?venue_id=...`), lets the
 * Tournament Director auto-discover linked flights or select explicit `flight_ids`,
 * configure `best_stack_forward`, `duplicate_bag_min_cash`, `strict_walkin_identity`
 * (default true so distinct walk-ins sharing a name are never merged), and optional
 * `reseed_day2_seats`, then posts to `/api/commander/tournaments/[id]/combine-flights`
 * via `commanderFetch` and displays the complete Day 2 rollup summary.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitMerge,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  ShieldCheck,
  Shuffle,
  X,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { getStaffData, getVenueId } from '../../../lib/commander/clientAuth';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';

function resolveVenueId(propVenueId, tournament) {
  if (propVenueId) return propVenueId;
  if (tournament?.venue_id) return tournament.venue_id;
  try {
    const staff = getStaffData();
    if (staff?.venue_id) return staff.venue_id;
  } catch { /* ignore */ }
  try {
    return getVenueId();
  } catch {
    return null;
  }
}

function formatMoneyValue(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '$0';
  return '$' + Math.round(num).toLocaleString();
}

export default function CombineFlightsModal({
  open = false,
  onClose,
  tournamentId,
  tournament,
  venueId: propVenueId,
  onCombined,
  onToast,
  write = commanderFetch,
}) {
  const [selectionMode, setSelectionMode] = useState('auto'); // 'auto' | 'explicit'
  const [availableFlights, setAvailableFlights] = useState([]);
  const [selectedFlightIds, setSelectedFlightIds] = useState([]);
  const [loadingFlights, setLoadingFlights] = useState(false);
  const [loadFlightsError, setLoadFlightsError] = useState('');

  const [bestStackForward, setBestStackForward] = useState(true);
  const [duplicateBagMinCash, setDuplicateBagMinCash] = useState('');
  const [strictWalkinIdentity, setStrictWalkinIdentity] = useState(true);
  const [reseedDay2Seats, setReseedDay2Seats] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [combineSummary, setCombineSummary] = useState(null);

  const venueId = useMemo(
    () => resolveVenueId(propVenueId, tournament),
    [propVenueId, tournament]
  );

  const loadFlights = useCallback(async (signal) => {
    if (!tournamentId) return;
    setLoadingFlights(true);
    setLoadFlightsError('');
    try {
      const opts = signal ? { signal } : {};
      const queryUrl = venueId
        ? `/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&limit=100`
        : '/api/commander/tournaments?limit=100';
      const res = await write(queryUrl, opts);
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!res.ok || !json?.success) {
        setLoadFlightsError(extractErrorMessage(json?.error, 'Could Not Load Venue Flights.'));
        return;
      }
      const d = apiData(json);
      const rows = asArray(d?.tournaments || d);
      const targetGroupId = tournament?.settings?.schedule_group_id || tournament?.schedule_group_id || null;

      const candidates = rows
        .filter((row) => row && String(row.id) !== String(tournamentId) && row.status !== 'cancelled')
        .map((row) => {
          const isParentLinked = String(row.parent_tournament_id || '') === String(tournamentId);
          const rowGroupId = row.settings?.schedule_group_id || row.schedule_group_id || null;
          const isGroupLinked = Boolean(targetGroupId && rowGroupId && String(rowGroupId) === String(targetGroupId));
          const isFlightLike = Boolean(
            isParentLinked
            || isGroupLinked
            || row.flight_label
            || row.is_multi_day
            || Number(row.current_day || 1) === 1
          );
          return {
            ...row,
            _linkedToDay2: isParentLinked,
            _groupLinked: isGroupLinked,
            _isFlightCandidate: isFlightLike,
          };
        })
        .filter((row) => row._isFlightCandidate)
        .sort((a, b) => {
          if (a._linkedToDay2 !== b._linkedToDay2) return a._linkedToDay2 ? -1 : 1;
          if (a._groupLinked !== b._groupLinked) return a._groupLinked ? -1 : 1;
          return String(a.flight_label || a.name || '').localeCompare(String(b.flight_label || b.name || ''));
        });

      setAvailableFlights(candidates);
      const linkedIds = candidates.filter((c) => c._linkedToDay2 || c._groupLinked).map((c) => c.id);
      if (linkedIds.length > 0) {
        setSelectedFlightIds((prev) => (prev.length > 0 ? prev : linkedIds));
      } else if (candidates.length > 0) {
        setSelectionMode('explicit');
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setLoadFlightsError('Could Not Load Venue Flights. Check Your Connection.');
      }
    } finally {
      if (!signal?.aborted) setLoadingFlights(false);
    }
  }, [tournamentId, venueId, tournament?.schedule_group_id, tournament?.settings?.schedule_group_id, write]);

  useEffect(() => {
    if (!open || !tournamentId) return undefined;
    setSubmitError('');
    const controller = new AbortController();
    loadFlights(controller.signal);
    return () => controller.abort();
  }, [open, tournamentId, loadFlights]);

  const linkedFlights = useMemo(
    () => availableFlights.filter((f) => f._linkedToDay2),
    [availableFlights]
  );

  const toggleFlightSelection = (flightId) => {
    setSelectedFlightIds((prev) => (
      prev.includes(flightId)
        ? prev.filter((id) => id !== flightId)
        : [...prev, flightId]
    ));
  };

  const handleCombineSubmit = async () => {
    if (!tournamentId || submitting) return;
    if (selectionMode === 'explicit' && selectedFlightIds.length === 0) {
      setSubmitError('Select At Least One Day 1 Flight Or Switch To Auto-Discover Linked Flights.');
      return;
    }

    const parsedMinCash = duplicateBagMinCash.trim() === ''
      ? 0
      : Number(duplicateBagMinCash);
    if (!Number.isFinite(parsedMinCash) || parsedMinCash < 0) {
      setSubmitError('Enter A Valid Non-Negative Duplicate Bag Min-Cash Amount.');
      return;
    }

    setSubmitError('');
    setSubmitting(true);
    try {
      const payload = {
        ...(selectionMode === 'explicit' ? { flight_ids: selectedFlightIds } : {}),
        best_stack_forward: Boolean(bestStackForward),
        duplicate_bag_min_cash: parsedMinCash,
        duplicate_bag_bonus: parsedMinCash,
        strict_walkin_identity: Boolean(strictWalkinIdentity),
        merge_walkin_names: !strictWalkinIdentity,
        reseed_day2_seats: Boolean(reseedDay2Seats),
      };

      const res = await write(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/combine-flights`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractErrorMessage(json?.error, 'Failed To Combine Day 1 Flights.');
        setSubmitError(msg);
        onToast?.({ type: 'error', text: msg });
        return;
      }

      const d = apiData(json);
      const playersAdvanced = Number(d.players_advanced ?? d.advancing_count ?? 0);
      const duplicateBagsForfeited = Number(d.duplicate_bags_forfeited ?? d.surrendered_bags ?? 0);
      const bagsProcessed = Number(d.bags_processed ?? (playersAdvanced + duplicateBagsForfeited));
      const minCashAwards = Number(d.min_cash_awards ?? (parsedMinCash > 0 ? duplicateBagsForfeited : 0));
      const rolledUpEntries = Number(d.rolled_up_entries ?? d.cumulative_entries ?? 0);
      const rolledUpPrizePool = Number(d.rolled_up_prize_pool ?? d.actual_prizepool ?? 0);

      const normalizedSummary = {
        flights_combined: Number(d.flights_combined ?? 0),
        bags_processed: bagsProcessed,
        players_advanced: playersAdvanced,
        duplicate_bags_forfeited: duplicateBagsForfeited,
        min_cash_awards: minCashAwards,
        min_cash_total: Number(d.min_cash_total ?? (minCashAwards * parsedMinCash)),
        rolled_up_entries: rolledUpEntries,
        rolled_up_prize_pool: rolledUpPrizePool,
        total_chips_in_play: Number(d.total_chips_in_play ?? 0),
        average_stack: Number(d.average_stack ?? 0),
        inserted_count: Number(d.inserted_count ?? 0),
        reseeded_seats: Number(d.reseeded_seats ?? 0),
      };

      setCombineSummary(normalizedSummary);
      broadcastChange('tournaments');
      if (reseedDay2Seats) broadcastChange('tables');
      onToast?.({
        type: 'success',
        text: `Combined ${normalizedSummary.flights_combined} Flight${normalizedSummary.flights_combined === 1 ? '' : 's'}: ${normalizedSummary.players_advanced} Advanced To Day 2 (${formatMoneyValue(normalizedSummary.rolled_up_prize_pool)} Prize Pool).`,
      });
      if (typeof onCombined === 'function') {
        await onCombined(normalizedSummary);
      }
    } catch {
      const msg = 'Could Not Combine Day 1 Flights. Check Connection And Retry.';
      setSubmitError(msg);
      onToast?.({ type: 'error', text: msg });
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <SatinDialog
      id="td-combine-flights"
      open={open}
      onDismiss={submitting ? undefined : onClose}
      disableEscape={submitting}
      labelledBy="td-combine-flights-title"
      sheetClassName="w-full max-w-2xl max-h-[90dvh] overflow-y-auto p-5 space-y-4 text-[#F2F7FF]"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[#445E77] pb-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-xl bg-[#1054AE]/20 border border-[#1054AE]/50 flex items-center justify-center flex-shrink-0">
            <GitMerge className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div className="min-w-0">
            <h2 id="td-combine-flights-title" className="text-lg font-bold text-white truncate">
              Combine Day 1 Flights Into Day 2
            </h2>
            <p className="text-xs text-[#BDD0E2] truncate">
              {tournament?.name || 'Day 2 Target Event'} · Best-Stack-Forward &amp; Cumulative Prize Pool Rollup
            </p>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          type="button"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close Combine Day 1 Flights"
          className="min-h-[44px] min-w-[44px] p-2 rounded-xl flex items-center justify-center flex-shrink-0"
        >
          <X className="w-5 h-5 text-[#F2F7FF]" />
        </SatinButton>
      </div>

      {/* Flight Discovery Mode */}
      <SatinPanel depth="inset" className="p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#F2F7FF]" />
            <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              Source Day 1 Flight Selection
            </span>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            type="button"
            disabled={loadingFlights || submitting}
            onClick={() => loadFlights()}
            className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingFlights ? 'animate-spin' : ''}`} />
            Refresh Flights
          </SatinButton>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <SatinButton
            variant={selectionMode === 'auto' ? 'primary' : 'secondary'}
            pressed={selectionMode === 'auto'}
            type="button"
            onClick={() => setSelectionMode('auto')}
            className="min-h-[44px] px-3 py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2"
          >
            Auto-Discover Linked Flights ({linkedFlights.length})
          </SatinButton>
          <SatinButton
            variant={selectionMode === 'explicit' ? 'primary' : 'secondary'}
            pressed={selectionMode === 'explicit'}
            type="button"
            onClick={() => setSelectionMode('explicit')}
            className="min-h-[44px] px-3 py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2"
          >
            Select Explicit Flights ({selectedFlightIds.length})
          </SatinButton>
        </div>

        {loadFlightsError && (
          <div role="alert" className="p-2.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/50 text-xs text-[#FCA5A5]">
            {loadFlightsError}
          </div>
        )}

        {selectionMode === 'auto' ? (
          <div className="text-xs text-[#BDD0E2] space-y-1.5">
            <p>
              Automatically Combines All Day 1 Flights Linked To This Day 2 Event By Parent Tournament ID.
            </p>
            {linkedFlights.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {linkedFlights.map((flight) => (
                  <span
                    key={flight.id}
                    className="px-2.5 py-1 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-semibold"
                  >
                    {flight.flight_label ? `${flight.flight_label} · ${flight.name}` : flight.name}
                    {Number(flight.current_entries) > 0 ? ` (${Number(flight.current_entries).toLocaleString()} Entries)` : ''}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-[#F2F7FF]">
                {loadingFlights
                  ? 'Checking Venue Flights...'
                  : 'No Parent-Linked Flights Detected Yet. Switch To Select Explicit Flights To Pick Sibling Flights Manually.'}
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs text-[#BDD0E2]">
                Choose Which Day 1 Flights To Roll Into Day 2:
              </span>
              <div className="flex items-center gap-1.5">
                <SatinChip
                  selected={availableFlights.length > 0 && selectedFlightIds.length === availableFlights.length}
                  onClick={() => setSelectedFlightIds(availableFlights.map((f) => f.id))}
                  className="min-h-[44px] px-3 text-xs font-bold"
                >
                  Select All
                </SatinChip>
                <SatinChip
                  selected={false}
                  onClick={() => setSelectedFlightIds([])}
                  className="min-h-[44px] px-3 text-xs font-bold"
                >
                  Clear
                </SatinChip>
              </div>
            </div>
            {availableFlights.length > 0 ? (
              <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                {availableFlights.map((flight) => {
                  const checked = selectedFlightIds.includes(flight.id);
                  return (
                    <SatinButton
                      key={flight.id}
                      variant={checked ? 'primary' : 'secondary'}
                      pressed={checked}
                      type="button"
                      onClick={() => toggleFlightSelection(flight.id)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl text-left flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-white truncate">
                          {flight.flight_label ? `${flight.flight_label} · ${flight.name}` : flight.name}
                        </div>
                        <div className="text-[11px] text-[#BDD0E2]">
                          {Number(flight.current_entries || 0).toLocaleString()} Entries · {formatMoneyValue(flight.actual_prizepool)} Pool
                          {flight._linkedToDay2 ? ' · Linked To Day 2' : ''}
                        </div>
                      </div>
                      <span className="text-xs font-bold text-[#F2F7FF] flex-shrink-0">
                        {checked ? 'Selected' : 'Select'}
                      </span>
                    </SatinButton>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-[#BDD0E2] py-2">
                {loadingFlights ? 'Loading Venue Flights...' : 'No Eligible Multi-Day Flights Found In This Venue.'}
              </p>
            )}
          </div>
        )}
      </SatinPanel>

      {/* Bag Combine Rules & Identity Safeguards */}
      <SatinPanel depth="inset" className="p-3.5 space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
          <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Bag Deduplication, Min-Cash &amp; Identity Rules
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <SatinButton
            variant={bestStackForward ? 'primary' : 'secondary'}
            pressed={bestStackForward}
            type="button"
            data-testid="combine-flights-bsf-toggle"
            onClick={() => setBestStackForward((v) => !v)}
            className="min-h-[44px] px-3 py-2.5 rounded-xl text-left flex flex-col items-start justify-center"
          >
            <span className="text-xs font-bold text-white">
              Best Stack Forward: {bestStackForward ? 'Enabled' : 'Off (Keep All Bags)'}
            </span>
            <span className="text-[11px] text-[#BDD0E2]">
              Advances Largest Verified Stack Per Player And Forfeits Smaller Duplicate Bags
            </span>
          </SatinButton>

          <SatinButton
            variant={strictWalkinIdentity ? 'primary' : 'secondary'}
            pressed={strictWalkinIdentity}
            type="button"
            data-testid="combine-flights-strict-walkin-toggle"
            onClick={() => setStrictWalkinIdentity((v) => !v)}
            className="min-h-[44px] px-3 py-2.5 rounded-xl text-left flex flex-col items-start justify-center"
          >
            <span className="text-xs font-bold text-white">
              Strict Walk-In Identity: {strictWalkinIdentity ? 'Protected' : 'Merge Same Names'}
            </span>
            <span className="text-[11px] text-[#BDD0E2]">
              Never Merges Unlinked Walk-Ins Who Only Share A Name
            </span>
          </SatinButton>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
          <label className="block space-y-1">
            <span className="text-xs font-bold text-[#F2F7FF]">
              Duplicate Bag Min-Cash Bonus (Optional USD)
            </span>
            <input
              type="number"
              min="0"
              step="1"
              value={duplicateBagMinCash}
              onChange={(e) => setDuplicateBagMinCash(e.target.value)}
              placeholder="0"
              aria-label="Duplicate Bag Min-Cash Bonus"
              className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3.5 py-2.5 text-sm text-white placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
            />
          </label>

          <SatinButton
            variant={reseedDay2Seats ? 'primary' : 'secondary'}
            pressed={reseedDay2Seats}
            type="button"
            data-testid="combine-flights-reseed-toggle"
            onClick={() => setReseedDay2Seats((v) => !v)}
            className="min-h-[44px] px-3 py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2"
          >
            <Shuffle className="w-4 h-4" />
            Reseed Day 2 Seats: {reseedDay2Seats ? 'Yes' : 'Off'}
          </SatinButton>
        </div>
      </SatinPanel>

      {submitError && (
        <div
          role="alert"
          data-testid="combine-flights-error"
          className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/50 flex items-start gap-2.5 text-xs text-[#FCA5A5]"
        >
          <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
          <span>{submitError}</span>
        </div>
      )}

      {/* Returned Combine Summary */}
      {combineSummary && (
        <SatinPanel depth="raised" data-testid="combine-flights-summary" className="p-4 space-y-3 border border-[#1054AE]">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-[#F2F7FF]" />
            <h3 className="text-sm font-bold text-white uppercase tracking-wider">
              Day 2 Flight Combine Summary
            </h3>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#132A42]">
              <div className="text-[11px] text-[#BDD0E2]">Flights Combined</div>
              <div className="text-base font-bold text-white tabular-nums">
                {combineSummary.flights_combined.toLocaleString()}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#132A42]">
              <div className="text-[11px] text-[#BDD0E2]">Bags Processed</div>
              <div className="text-base font-bold text-white tabular-nums">
                {combineSummary.bags_processed.toLocaleString()}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#132A42]">
              <div className="text-[11px] text-[#BDD0E2]">Players Advanced</div>
              <div className="text-base font-bold text-white tabular-nums">
                {combineSummary.players_advanced.toLocaleString()}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#132A42]">
              <div className="text-[11px] text-[#BDD0E2]">Duplicate Bags Forfeited</div>
              <div className="text-base font-bold text-white tabular-nums">
                {combineSummary.duplicate_bags_forfeited.toLocaleString()}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#132A42]">
              <div className="text-[11px] text-[#BDD0E2]">Min-Cash Awards</div>
              <div className="text-base font-bold text-white tabular-nums">
                {combineSummary.min_cash_awards.toLocaleString()}
                {combineSummary.min_cash_total > 0 ? ` (${formatMoneyValue(combineSummary.min_cash_total)})` : ''}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#132A42]">
              <div className="text-[11px] text-[#BDD0E2]">Rolled-Up Entries</div>
              <div className="text-base font-bold text-white tabular-nums">
                {combineSummary.rolled_up_entries.toLocaleString()}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#132A42]">
              <div className="text-[11px] text-[#BDD0E2]">Rolled-Up Prize Pool</div>
              <div className="text-base font-bold text-white tabular-nums">
                {formatMoneyValue(combineSummary.rolled_up_prize_pool)}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#132A42]">
              <div className="text-[11px] text-[#BDD0E2]">Day 2 Avg Stack</div>
              <div className="text-base font-bold text-white tabular-nums">
                {combineSummary.average_stack.toLocaleString()}
              </div>
            </div>
          </div>
          {combineSummary.reseeded_seats > 0 && (
            <p className="text-xs text-[#F2F7FF]">
              Reseeded {combineSummary.reseeded_seats.toLocaleString()} Day 2 Seat Assignment{combineSummary.reseeded_seats === 1 ? '' : 's'} Across Active Tables.
            </p>
          )}
        </SatinPanel>
      )}

      {/* Footer Actions */}
      <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#445E77]">
        <SatinButton
          variant="secondary"
          type="button"
          disabled={submitting}
          onClick={onClose}
          className="min-h-[44px] px-5 rounded-xl text-sm font-semibold text-[#F2F7FF]"
        >
          {combineSummary ? 'Close' : 'Cancel'}
        </SatinButton>
        <SatinButton
          variant="primary"
          type="button"
          disabled={submitting}
          data-testid="combine-flights-submit-btn"
          onClick={handleCombineSubmit}
          className="min-h-[44px] px-5 rounded-xl text-sm font-bold text-white flex items-center gap-2"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Package className="w-4 h-4" />}
          {submitting ? 'Combining Flights...' : 'Combine Day 1 Flights'}
        </SatinButton>
      </div>
    </SatinDialog>
  );
}
