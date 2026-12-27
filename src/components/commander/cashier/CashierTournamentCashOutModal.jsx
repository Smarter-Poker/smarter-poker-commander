import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, ExternalLink, Loader2, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import CashierClosingCheck from './CashierClosingCheck';
import CagePayoutsCard from '../tournaments/CagePayoutsCard';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { cashierPayoutBelongsToPlayer, cashierTournamentPayoutRows } from '../../../lib/commander/cashierTournamentPayouts';
import { POKER_TOURNAMENT_NET_THRESHOLD, isReportable, backupWithholdingAmount } from '../../../lib/commander/w2gRules';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import useTournamentRealtime from '../../../hooks/useTournamentRealtime';
import { signCashierReceiptUrl } from './cashierUtils';
import { practiceOn } from './cashierPageBasics';
import { staysInPractice } from './staysInPractice';
import styles from './CobaltCashier.module.css';

function tournamentLabel(tournament) {
  const start = tournament.scheduled_start ? new Date(tournament.scheduled_start) : null;
  const date = !start || Number.isNaN(start.getTime()) ? '' : start.toLocaleDateString();
  const status = String(tournament.status || '').replace(/_/g, ' ');
  return [tournament.name || 'Tournament', date, status].filter(Boolean).join(' · ');
}

export default function CashierTournamentCashOutModal({ venueId, selectedPlayer, initialEventId = '', payoutScan = null, onClose, onNotify, onPaid, onMirrorDisplay = null, onOpenTaxConsole = null }) {
  const [events, setEvents] = useState([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState('');
  const [selectedEventId, setSelectedEventId] = useState('');
  const [payouts, setPayouts] = useState({ venueId: null, eventId: null, rows: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showAllPlayers, setShowAllPlayers] = useState(false);
  const [w2gConfirmedEventId, setW2gConfirmedEventId] = useState('');
  const eventsRequest = useRef(0);
  const payoutRequest = useRef(0);
  const activeScope = useRef({ venueId, selectedEventId });
  activeScope.current = { venueId, selectedEventId };

  const loadEvents = useCallback(async (signal) => {
    const request = ++eventsRequest.current;
    setEventsLoading(true);
    setEventsError('');
    try {
      const params = new URLSearchParams({ venue_id: String(venueId), view: 'manager', history: '1', status: 'all' });
      const rows = [];
      for (;;) {
        const response = await commanderFetch(`/api/commander/tournaments?${params}`, { signal });
        const json = await readJson(response);
        if (signal?.aborted || request !== eventsRequest.current) return;
        const data = apiData(json);
        if (apiFailed(response, json) || !Array.isArray(data.tournaments)) {
          throw new Error(extractErrorMessage(json, 'Could Not Load Tournaments'));
        }
        // Nothing can be won before play starts, so an event that has not started is not listed.
        rows.push(...data.tournaments.filter(event => event?.id && !['cancelled', 'scheduled', 'registration'].includes(event.status)));
        if (!data.next_cursor) break;
        if (typeof data.next_cursor !== 'string' || data.next_cursor <= (params.get('after') || '')) {
          throw new Error('Could Not Read The Complete Tournament List');
        }
        params.set('after', data.next_cursor);
      }
      setEvents(rows.sort((a, b) => (Date.parse(b.scheduled_start) || 0) - (Date.parse(a.scheduled_start) || 0)));
    } catch (err) {
      if (signal?.aborted || request !== eventsRequest.current) return;
      setEvents([]);
      setEventsError(err?.message || 'Could Not Load Tournaments');
    } finally {
      if (!signal?.aborted && request === eventsRequest.current) setEventsLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const controller = new AbortController();
    setSelectedEventId(String(initialEventId || ''));
    setEvents([]);
    setPayouts({ venueId: null, eventId: null, rows: [] });
    setShowAllPlayers(false);
    if (venueId) loadEvents(controller.signal);
    return () => { controller.abort(); eventsRequest.current += 1; payoutRequest.current += 1; };
  }, [venueId, initialEventId, loadEvents]);

  const loadPayouts = useCallback(async (signal) => {
    if (!venueId || !selectedEventId) return;
    const request = ++payoutRequest.current;
    const current = () => !signal?.aborted && request === payoutRequest.current
      && activeScope.current.venueId === venueId && activeScope.current.selectedEventId === selectedEventId;
    setLoading(true);
    setError('');
    try {
      const [eventResponse, entryResponse] = await Promise.all([
        commanderFetch(`/api/commander/tournaments/${encodeURIComponent(selectedEventId)}`, { signal }),
        commanderFetch(`/api/commander/tournaments/${encodeURIComponent(selectedEventId)}/entries?status=all`, { signal }),
      ]);
      const [eventJson, entryJson] = await Promise.all([readJson(eventResponse), readJson(entryResponse)]);
      if (!current()) return;
      if (apiFailed(eventResponse, eventJson)) throw new Error(extractErrorMessage(eventJson, 'Could Not Load Tournament'));
      if (apiFailed(entryResponse, entryJson)) throw new Error(extractErrorMessage(entryJson, 'Could Not Load Tournament Payouts'));
      const eventData = apiData(eventJson);
      const tournament = eventData.tournament || eventData;
      const entries = apiData(entryJson).entries;
      if (!tournament?.id || String(tournament.id) !== String(selectedEventId)
        || String(tournament.venue_id) !== String(venueId) || !Array.isArray(entries)) {
        throw new Error('Tournament Payouts Are Unavailable For This Venue');
      }
      setPayouts({ venueId, eventId: selectedEventId, rows: cashierTournamentPayoutRows(tournament, entries) });
    } catch (err) {
      if (!current()) return;
      setPayouts({ venueId, eventId: selectedEventId, rows: [] });
      setError(err?.message || 'Could Not Load Tournament Payouts');
    } finally {
      if (current()) setLoading(false);
    }
  }, [venueId, selectedEventId]);

  useEffect(() => {
    const controller = new AbortController();
    loadPayouts(controller.signal);
    return () => { controller.abort(); payoutRequest.current += 1; };
  }, [loadPayouts]);
  // A practice event exists in this tab only: nothing to subscribe to.
  useTournamentRealtime(practiceOn() ? null : selectedEventId || null, () => loadPayouts());

  const allRows = payouts.venueId === venueId && payouts.eventId === selectedEventId ? payouts.rows : [];
  const scannedEntry = payoutScan?.tournamentId === selectedEventId ? payoutScan.entryId : null;
  const rows = useMemo(() => scannedEntry
    ? allRows.filter(row => String(row.entry_id) === scannedEntry && !row.projected && Number(row.amount) > 0)
    : selectedPlayer && !showAllPlayers
    ? allRows.filter(row => cashierPayoutBelongsToPlayer(row, selectedPlayer))
    : allRows, [allRows, selectedPlayer, showAllPlayers, scannedEntry]);

  const w2gUnpaidRows = useMemo(() => rows
    .filter((row) => !row.paid && !row.projected && Number(row.amount) > 0)
    .map((row) => {
      const gross = Number(row.amount) || 0;
      const invested = Number(row.invested) || 0;
      const net = Math.max(0, Math.round((gross - invested) * 100) / 100);
      return {
        ...row,
        net,
        reportable: isReportable('tournament_win', net),
        backupWithholding: backupWithholdingAmount('tournament_win', gross, net),
      };
    })
    .filter((row) => row.reportable), [rows]);

  const w2gConfirmed = w2gUnpaidRows.length === 0 || w2gConfirmedEventId === String(selectedEventId);
  const w2gHeldIds = useMemo(() => new Set(w2gUnpaidRows.map((r) => String(r.entry_id))), [w2gUnpaidRows]);
  const displayRows = useMemo(() => (w2gConfirmed
    ? rows
    : rows.map((row) => (w2gHeldIds.has(String(row.entry_id)) ? { ...row, projected: true, w2g_hold: true } : row))),
  [rows, w2gConfirmed, w2gHeldIds]);

  const refreshAfterPayment = async () => {
    const beforePaidIds = new Set(allRows.filter((r) => r.paid).map((r) => String(r.entry_id)));
    await loadPayouts();
    broadcastChange('tournaments');
    broadcastChange('cashier');
    await onPaid?.();
    if (onMirrorDisplay && venueId) {
      try {
        const txRes = await commanderFetch(`/api/commander/cashier?venue_id=${encodeURIComponent(venueId)}&date=today&limit=5`, {});
        const txJson = await readJson(txRes);
        const recentCashOut = txRes.ok && !apiFailed(txRes, txJson)
          ? asArray(txJson?.data).find((t) => t && t.type === 'cash_out' && !t.voided_at)
          : null;
        const newlyPaid = rows.find((r) => !beforePaidIds.has(String(r.entry_id))) || rows[0] || null;
        const receiptVerificationUrl = recentCashOut?.id
          ? await signCashierReceiptUrl(commanderFetch, recentCashOut.id, venueId)
          : null;
        onMirrorDisplay({
          title: 'Tournament Payout Complete',
          playerName: recentCashOut?.player_name || newlyPaid?.player_name || selectedPlayer?.player_name || 'Finisher',
          items: [{
            label: newlyPaid?.tournament_name ? `${newlyPaid.tournament_name} Payout` : 'Tournament Prize Payout',
            amount: Number(recentCashOut?.amount ?? newlyPaid?.amount ?? 0) || undefined,
          }],
          total: Number(recentCashOut?.amount ?? newlyPaid?.amount ?? 0) || '',
          status: 'completed',
          ...(receiptVerificationUrl ? { receiptVerificationUrl } : {}),
        });
      } catch {
        /* non-blocking customer display projection */
      }
    }
  };

  return (
    <SatinDialog id="cashier-tournament-cash-out" open onDismiss={onClose}
      labelledBy="cashier-tournament-cash-out-title" sheetClassName={styles.tournamentSheet}>
      <header className={styles.sheetHeader}>
        <div>
          <h2 id="cashier-tournament-cash-out-title">Tournament Cash Out</h2>
          <p>Select A Tournament To Review Recorded Winnings And Payment Status.</p>
        </div>
        <SatinButton className="px-2.5 py-1.5" variant="ghost" size="sm" onClick={onClose} aria-label="Close Tournament Cash Out"><X size={20} /></SatinButton>
      </header>

      {eventsLoading ? <div className={styles.sheetStatus} role="status"><Loader2 size={18} className="animate-spin" /> Loading Tournaments...</div>
        : eventsError ? <div role="alert" className={styles.sheetError}>{eventsError} <SatinButton className="px-3 py-1.5" onClick={() => loadEvents()} size="sm">Retry Tournaments</SatinButton></div>
          : events.length === 0 ? <p className={styles.sheetStatus}>No Tournaments Are Available At This Venue.</p>
            : <label className={styles.eventField} htmlFor="cashier-payout-tournament">
              Tournament
              <select id="cashier-payout-tournament" disabled={!!payoutScan} value={selectedEventId} onChange={event => setSelectedEventId(event.target.value)}>
                <option value="">Choose A Tournament</option>
                {events.map(event => <option key={event.id} value={event.id}>{tournamentLabel(event)}</option>)}
              </select>
            </label>}

      {selectedEventId && <>
        <CashierClosingCheck tournamentId={selectedEventId} />
        <div className={styles.sheetTools}>
          {scannedEntry ? <p>Scanned Payout</p> : selectedPlayer ? <div>
            <p>{showAllPlayers ? 'Showing All Players' : `Selected Player: ${selectedPlayer.player_name || 'Player'}`}</p>
            <SatinButton className="px-3 py-1.5" size="sm" pressed={showAllPlayers} onClick={() => setShowAllPlayers(value => !value)}>
              {showAllPlayers ? 'Show Selected Player' : 'Show All Players'}
            </SatinButton>
          </div> : <p>Showing All Players</p>}
          <SatinButton className="px-3 py-1.5" size="sm" disabled={loading} onClick={() => loadPayouts()}><RefreshCw size={15} /> Refresh Payouts</SatinButton>
        </div>
        {error ? <p role="alert" className={styles.sheetError}>{error}</p>
          : loading && !allRows.length ? <div className={styles.sheetStatus} role="status"><Loader2 size={18} className="animate-spin" /> Loading Recorded Payouts...</div>
            : !rows.length ? <SatinPanel depth="inset" className={styles.sheetStatus}>
              {scannedEntry ? 'No Recorded Payout Matches This Receipt.' : selectedPlayer && !showAllPlayers
                ? 'No Recorded Payout Matches This Player In This Tournament.'
                : 'No Payouts Have Been Recorded For This Tournament.'}
            </SatinPanel>
              : <>
                {w2gUnpaidRows.length > 0 && (
                  <SatinPanel
                    depth="inset"
                    role="alert"
                    data-testid="cashier-w2g-tax-hold-banner"
                    className="mb-3 p-3.5 grid gap-2.5"
                  >
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                      <div className="flex items-start gap-2.5">
                        <ShieldAlert size={18} className="shrink-0 mt-0.5 text-[#EF4444]" aria-hidden="true" />
                        <div className="grid gap-1">
                          <strong className="text-sm">
                            {`IRS Form W-2G Tax Hold ($${POKER_TOURNAMENT_NET_THRESHOLD.toLocaleString()}+ Net Winnings)`}
                          </strong>
                          <p className="text-xs text-[#BDD0E2]">
                            Collect Form W-9 / Taxpayer ID Before Disbursing Prize Cash. If TIN Is Refused, 24% Federal Backup Withholding Applies To Gross Winnings.
                          </p>
                        </div>
                      </div>
                      <SatinButton
                        size="sm"
                        variant="secondary"
                        className="px-3 py-1.5 shrink-0"
                        data-testid="cashier-open-w2g-console"
                        onClick={() => {
                          if (staysInPractice()) return;
                          onClose?.();
                          if (typeof onOpenTaxConsole === 'function') onOpenTaxConsole();
                          else if (typeof window !== 'undefined') window.location.assign('/commander/reports/tax-compliance');
                        }}
                      >
                        <ExternalLink size={14} aria-hidden="true" /> Open W-2G Tax Console
                      </SatinButton>
                    </div>
                    <div className="grid gap-1 text-xs">
                      {w2gUnpaidRows.map((w) => (
                        <div key={`w2g-${w.entry_id}`} className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold">{w.player_name}</span>
                          <span>
                            {`Gross $${Math.round(w.amount).toLocaleString()} · Buy-In $${Math.round(w.invested).toLocaleString()} · Net $${Math.round(w.net).toLocaleString()} · 24% Backup If Refused: $${Math.round(w.backupWithholding).toLocaleString()}`}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                      <SatinChip
                        selected={w2gConfirmed}
                        onClick={() => setW2gConfirmedEventId((prev) => (prev === String(selectedEventId) ? '' : String(selectedEventId)))}
                        data-testid="cashier-w2g-confirm-toggle"
                        className="px-3 py-2 text-xs font-bold"
                      >
                        {w2gConfirmed && <CheckCircle2 size={14} aria-hidden="true" />}
                        {w2gConfirmed
                          ? 'W-9 / TIN Clearance Confirmed (Payouts Unlocked)'
                          : 'Confirm W-9 / TIN Verified Or 24% Backup Withholding Recorded'}
                      </SatinChip>
                    </div>
                  </SatinPanel>
                )}
                <CagePayoutsCard key={`${venueId}:${selectedEventId}:${showAllPlayers ? 'all' : selectedPlayer?.id || 'all'}:${w2gConfirmed ? 'clr' : 'hold'}`}
                  onTicketClose={scannedEntry ? onClose : null}
                  focusedEntryTrigger={scannedEntry && w2gConfirmed ? { id: scannedEntry, nonce: payoutScan.nonce, ticket: true } : null}
                  tournamentId={selectedEventId} rows={displayRows} onRefresh={refreshAfterPayment} setToast={onNotify} title="Recorded Tournament Payouts" />
              </>}
      </>}
    </SatinDialog>
  );
}
