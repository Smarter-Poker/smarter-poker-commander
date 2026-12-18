import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw, X } from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import CagePayoutsCard from '../tournaments/CagePayoutsCard';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { cashierPayoutBelongsToPlayer, cashierTournamentPayoutRows } from '../../../lib/commander/cashierTournamentPayouts';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import useTournamentRealtime from '../../../hooks/useTournamentRealtime';
import styles from './CobaltCashier.module.css';

function tournamentLabel(tournament) {
  const start = tournament.scheduled_start ? new Date(tournament.scheduled_start) : null;
  const date = !start || Number.isNaN(start.getTime()) ? '' : start.toLocaleDateString();
  const status = String(tournament.status || '').replace(/_/g, ' ');
  return [tournament.name || 'Tournament', date, status].filter(Boolean).join(' · ');
}

export default function CashierTournamentCashOutModal({ venueId, selectedPlayer, onClose, onNotify, onPaid }) {
  const [events, setEvents] = useState([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState('');
  const [selectedEventId, setSelectedEventId] = useState('');
  const [payouts, setPayouts] = useState({ venueId: null, eventId: null, rows: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showAllPlayers, setShowAllPlayers] = useState(false);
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
        rows.push(...data.tournaments.filter(event => event?.id && event.status !== 'cancelled'));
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
    setSelectedEventId('');
    setEvents([]);
    setPayouts({ venueId: null, eventId: null, rows: [] });
    setShowAllPlayers(false);
    if (venueId) loadEvents(controller.signal);
    return () => { controller.abort(); eventsRequest.current += 1; payoutRequest.current += 1; };
  }, [venueId, loadEvents]);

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
  useTournamentRealtime(selectedEventId || null, () => loadPayouts());

  const allRows = payouts.venueId === venueId && payouts.eventId === selectedEventId ? payouts.rows : [];
  const rows = useMemo(() => selectedPlayer && !showAllPlayers
    ? allRows.filter(row => cashierPayoutBelongsToPlayer(row, selectedPlayer))
    : allRows, [allRows, selectedPlayer, showAllPlayers]);

  const refreshAfterPayment = async () => {
    await loadPayouts();
    broadcastChange('tournaments');
    broadcastChange('cashier');
    await onPaid?.();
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
              <select id="cashier-payout-tournament" value={selectedEventId} onChange={event => setSelectedEventId(event.target.value)}>
                <option value="">Choose A Tournament</option>
                {events.map(event => <option key={event.id} value={event.id}>{tournamentLabel(event)}</option>)}
              </select>
            </label>}

      {selectedEventId && <>
        <div className={styles.sheetTools}>
          {selectedPlayer ? <div>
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
              {selectedPlayer && !showAllPlayers
                ? 'No Recorded Payout Matches This Player In This Tournament.'
                : 'No Payouts Have Been Recorded For This Tournament.'}
            </SatinPanel>
              : <CagePayoutsCard key={`${venueId}:${selectedEventId}:${showAllPlayers ? 'all' : selectedPlayer?.id || 'all'}`}
                tournamentId={selectedEventId} rows={rows} onRefresh={refreshAfterPayment} setToast={onNotify} title="Recorded Tournament Payouts" />}
      </>}
    </SatinDialog>
  );
}
