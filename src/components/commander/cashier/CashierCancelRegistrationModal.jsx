/**
 * Cancel A Registration (2026-12-18). The cage's undo for a wrong tournament
 * registration. Until now no staff screen called the unregister route, so a
 * wrong registration meant a manager calling the API by hand.
 *
 * The server owns every rule (who may cancel, what money goes back, manager
 * approval, closed days); this dialog asks, shows its answer and offers the
 * one follow-up each refusal allows. Closing it changes nothing.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw, Search, TicketX, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput, SatinSelect } from '../shared/SatinForms';
import StaffPinModal from '../shared/StaffPinModal';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { apiData, apiFailed, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { MANAGER_ROLES } from '../../../lib/commander/roleGuard';
import { isPreStart } from '../../../lib/commander/tournamentRefunds';
import { cancellableEntries, cancelRegistrationNotice } from '../../../lib/commander/cancelRegistrationRules';
import dlg from './CashierDialogs.module.css';

const OPEN_EVENTS_QUERY = 'status=scheduled,registration,running&limit=500';
const REASONS = ['Wrong Player', 'Wrong Event', 'Player Changed Mind', 'Duplicate'];
/** Refusals the cashier may answer by cancelling and leaving the cage alone. */
const KEEP_BUY_IN_CODES = new Set(['DAY_CLOSED', 'REFUND_NOT_LINKED']);

function eventLabel(event) {
  const start = new Date(event.scheduled_start || '');
  const when = Number.isNaN(start.getTime()) ? '' : start.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return [event.name || 'Tournament', when].filter(Boolean).join(' · ');
}

export default function CashierCancelRegistrationModal({ venueId, selectedPlayer, initial = null, onClose, onNotify, onCancelled }) {
  const [events, setEvents] = useState([]);
  const [eventsState, setEventsState] = useState('loading');
  const [eventId, setEventId] = useState('');
  const [entries, setEntries] = useState([]);
  const [entriesState, setEntriesState] = useState('idle');
  const [loadError, setLoadError] = useState('');
  const [filter, setFilter] = useState('');
  const [entry, setEntry] = useState(null);
  const [reason, setReason] = useState('');
  const [refusal, setRefusal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [askManager, setAskManager] = useState(false);
  const entriesRequest = useRef(0);
  const busyRef = useRef(false);
  // Opened from the player card: that entry, once. After it, the dialog is the ordinary one.
  const initialRef = useRef(initial);

  const loadEvents = useCallback(async (signal) => {
    setEventsState('loading');
    setLoadError('');
    try {
      const res = await commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&${OPEN_EVENTS_QUERY}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      const rows = apiData(json).tournaments;
      if (apiFailed(res, json) || !Array.isArray(rows)) throw new Error(extractErrorMessage(json, 'Could Not Load Tournaments'));
      setEvents(rows);
      setEventsState('ready');
      const wanted = rows.find((row) => String(row.id) === String(initialRef.current?.tournamentId));
      if (wanted) setEventId(String(wanted.id));
      else if (rows.length === 1) setEventId(String(rows[0].id));
    } catch (err) {
      if (signal?.aborted) return;
      setLoadError(err?.message || 'Could Not Load Tournaments');
      setEventsState('error');
    }
  }, [venueId]);

  useEffect(() => {
    const controller = new AbortController();
    loadEvents(controller.signal);
    return () => controller.abort();
  }, [loadEvents]);

  const loadEntries = useCallback(async () => {
    const request = ++entriesRequest.current;
    if (!eventId) return;
    setEntriesState('loading');
    setLoadError('');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(eventId)}/entries?status=all`);
      const json = await readJson(res);
      if (request !== entriesRequest.current) return;
      const rows = apiData(json).entries;
      if (apiFailed(res, json) || !Array.isArray(rows)) throw new Error(extractErrorMessage(json, 'Could Not Load Registrations'));
      setEntries(rows);
      setEntriesState('ready');
      const wanted = initialRef.current?.tournamentId === eventId
        && cancellableEntries(rows, {}).find((row) => String(row.id) === String(initialRef.current.entryId));
      initialRef.current = null;
      if (wanted) setEntry(wanted);
    } catch (err) {
      if (request !== entriesRequest.current) return;
      setEntries([]);
      setLoadError(err?.message || 'Could Not Load Registrations');
      setEntriesState('error');
    }
  }, [eventId]);

  useEffect(() => {
    setEntries([]);
    setEntry(null);
    setRefusal(null);
    setFilter('');
    loadEntries();
    return () => { entriesRequest.current += 1; };
  }, [loadEntries]);

  const event = events.find((e) => String(e.id) === eventId) || null;
  const started = Boolean(event) && !isPreStart(event.status);
  const rows = useMemo(() => cancellableEntries(entries, { selectedPlayer, filter }), [entries, selectedPlayer, filter]);

  const choose = (row) => { setEntry(row); setReason(''); setRefusal(null); };
  const back = () => { if (!busy) { setEntry(null); setRefusal(null); } };

  const cancelEntry = async ({ keepBuyIn = false, approver = null } = {}) => {
    if (busyRef.current || !entry || !reason) return;
    busyRef.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(eventId)}/entries`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...(approver?.sig ? { 'x-staff-override': JSON.stringify(approver) } : {}) },
        body: JSON.stringify({ entry_id: entry.id, reason, ...(keepBuyIn ? { keep_buy_in: true } : {}) }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const code = json?.error?.code || json?.code || '';
        if (code === 'MANAGER_APPROVAL_REQUIRED' && !approver) { setAskManager(true); return; }
        setRefusal({ code, text: extractErrorMessage(json, 'The Registration Was Not Cancelled. Try Again') });
        return;
      }
      onNotify?.({ type: 'success', text: cancelRegistrationNotice(entry, apiData(json), { started }) });
      broadcastChange('tournaments');
      broadcastChange('cashier');
      setEntry(null);
    } catch {
      // The answer was lost, not the cancellation. Asking again is safe: the
      // server finishes what is left and never refunds twice.
      setRefusal({ code: 'NO_ANSWER', text: 'No Answer From The Server. Press Cancel Registration Again To Finish Safely' });
      return;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
    // Done: the window no longer holds the cashier. Opened for one entry, it closes.
    onCancelled?.();
    if (initial) onClose(); else loadEntries();
  };

  return (
    <>
    <SatinDialog id="cashier-cancel-registration" open onDismiss={() => { if (!busy) onClose(); }} tone="danger"
      labelledBy="cashier-cancel-registration-title" className={dlg.scrim} sheetClassName={dlg.sheet}>
      <header className={dlg.head}>
        <div className={dlg.headText}>
          <span className={dlg.headIcon} aria-hidden="true"><TicketX size={20} /></span>
          <div>
            <h2 id="cashier-cancel-registration-title" className={dlg.title}>Cancel A Registration</h2>
            <p className={dlg.subtitle}>Undo A Wrong Tournament Registration</p>
          </div>
        </div>
        <SatinButton variant="ghost" className={dlg.close} onClick={onClose} disabled={busy} aria-label="Close Cancel A Registration"><X size={20} /></SatinButton>
      </header>

      <div className={dlg.body}>
        {loadError && (
          <div role="alert" className={`${dlg.notice} ${dlg.noticeDanger} ${dlg.noticeBetween}`}>
            <p className={dlg.alertText}>{loadError}</p>
            <SatinButton className={dlg.touch} onClick={() => (eventsState === 'error' ? loadEvents() : loadEntries())}>Retry</SatinButton>
          </div>
        )}

        {!entry && <>
          {eventsState === 'loading' && <div className={dlg.status} role="status"><Loader2 size={18} className="animate-spin" /> Loading Tournaments...</div>}
          {eventsState === 'ready' && events.length === 0 && <SatinPanel depth="inset" className={dlg.empty}>No Open Tournaments</SatinPanel>}
          {events.length > 0 && (
            <label className={dlg.fieldLabel} htmlFor="cancel-registration-event">
              <span className={dlg.label}>Tournament</span>
              <SatinSelect id="cancel-registration-event" className={dlg.field} value={eventId} onChange={(e) => setEventId(e.target.value)}>
                <option value="">Choose A Tournament</option>
                {events.map((e) => <option key={e.id} value={e.id}>{eventLabel(e)}</option>)}
              </SatinSelect>
            </label>
          )}
          {eventId && <>
            <div className={dlg.fieldRow}>
              <div className={`${dlg.fieldIcon} flex-1`}>
                <Search size={17} aria-hidden="true" />
                <SatinInput className={dlg.field} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find A Player" aria-label="Find A Player" autoComplete="off" />
              </div>
              <SatinButton className={dlg.iconKey} onClick={loadEntries} disabled={entriesState === 'loading'} aria-label="Refresh Registrations"><RefreshCw size={17} className={entriesState === 'loading' ? 'animate-spin' : ''} /></SatinButton>
            </div>
            {entriesState === 'loading' && entries.length === 0
              ? <div className={dlg.status} role="status"><Loader2 size={18} className="animate-spin" /> Loading Registrations...</div>
              : entriesState === 'ready' && rows.length === 0
                ? <SatinPanel depth="inset" className={dlg.empty}>{filter.trim() ? 'No Registration Matches That Name' : 'No Live Registrations In This Tournament'}</SatinPanel>
                : <ul className={dlg.list} aria-label="Live Registrations">
                  {rows.map((row) => (
                    <SatinPanel as="li" depth="row" key={row.id} className={dlg.row} data-selected-player={row.isSelectedPlayer || undefined}>
                      <div className={dlg.rowCopy}>
                        <p className={dlg.rowTitle}>{row.player_name || 'Player'}</p>
                        <p className={dlg.rowMeta}>{row.detail}</p>
                      </div>
                      <SatinButton variant={row.isSelectedPlayer ? 'danger' : 'secondary'} className={dlg.touch} onClick={() => choose(row)}
                        aria-label={`Cancel ${row.player_name || 'Player'}, ${row.detail}`}>Cancel</SatinButton>
                    </SatinPanel>
                  ))}
                </ul>}
          </>}
        </>}

        {entry && <>
          <SatinPanel depth="inset" className={dlg.player}>
            <div className={dlg.playerCopy}>
              <p className={dlg.playerName}>{entry.player_name || 'Player'}</p>
              <p className={dlg.playerMeta}>{event?.name || 'Tournament'}</p>
              <p className={dlg.playerMeta}>{entry.detail}</p>
            </div>
          </SatinPanel>
          <div className={`${dlg.notice} ${started ? dlg.noticeDanger : ''}`}>
            <div>
              <p className={dlg.noticeTitle}>{started ? 'This Event Has Started' : 'The Buy-In Goes Back To The Player'}</p>
              <p className={dlg.noticeCopy}>{started
                ? 'The Seat Is Freed, But The Buy-In Is Not Refunded. Void It On The Transaction Log If Money Goes Back.'
                : 'Every Cage Payment For This Entry Is Voided. Hand The Money Back After It Is Confirmed.'}</p>
            </div>
          </div>
          <div className={dlg.group} role="group" aria-labelledby="cancel-registration-reason">
            <p id="cancel-registration-reason" className={dlg.label}>Reason</p>
            <div className={dlg.chipRow}>
              {REASONS.map((r) => <SatinChip key={r} className={dlg.chip} selected={reason === r} onClick={() => setReason(r)} disabled={busy}>{r}</SatinChip>)}
            </div>
          </div>
          {refusal && (
            <div role="alert" className={`${dlg.notice} ${dlg.noticeDanger} ${dlg.noticeColumn}`}>
              <p className={dlg.alertText}>{refusal.text}</p>
              {KEEP_BUY_IN_CODES.has(refusal.code) && (
                <SatinButton className={dlg.touch} disabled={busy} onClick={() => cancelEntry({ keepBuyIn: true })}>Cancel Without A Refund</SatinButton>
              )}
            </div>
          )}
          <div className={dlg.submitBlock}>
            <SatinButton variant="danger" size="lg" className={dlg.submit} disabled={busy || !reason} onClick={() => cancelEntry()}>
              {busy ? <><Loader2 size={18} className="animate-spin" /> Cancelling...</> : 'Cancel Registration'}
            </SatinButton>
            <SatinButton className={`${dlg.touch} ${dlg.block}`} onClick={back} disabled={busy}>Keep Registration</SatinButton>
          </div>
        </>}
      </div>
    </SatinDialog>
    <StaffPinModal
      open={askManager}
      onClose={() => setAskManager(false)}
      venueId={venueId}
      title="Manager Approval"
      subtitle="Manager Or Owner PIN To Refund This Buy-In"
      requiredRoles={MANAGER_ROLES}
      roleErrorMessage="Manager Or Owner PIN Required"
      purpose="override"
      onVerified={async (staff) => { setAskManager(false); await cancelEntry({ approver: staff }); }}
    />
    </>
  );
}
