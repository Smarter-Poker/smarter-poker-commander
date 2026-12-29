/**
 * Dedicated Kitchen / Bar / Chip-Runner Bump-Screen KDS (/commander/kds) (P4-20)
 *
 * Displays active F&B and Chip-Runner tickets in Commander's Satin & Royal Cobalt
 * workspace palette (#040D18 / #0A1829 / #132A42 / #0C55C0 / #EF4444 accent for >10m overdue),
 * live SLA elapsed-minute badges (<5m, 5-10m, >10m), automatic seat-move rerouting indicators,
 * 1-tap bump buttons, and USB bump-bar hotkeys (keys 1 through 9 bump tickets 1 through 9).
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  UtensilsCrossed,
  Coins,
  Clock,
  RefreshCw,
  ArrowRight,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { SatinButton, SatinChip, SatinPanel, SatinBadge } from '../../src/components/commander/shared/Satin';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { getVenueId } from '../../src/lib/commander/clientAuth';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { apiData, asArray, readJson } from '../../src/lib/commander/apiShape';
import { enqueueOfflineWrite, replayOfflineQueue } from '../../src/lib/commander/offlineQueue';

const STATION_TABS = [
  { key: 'all', label: 'All Active Tickets' },
  { key: 'kitchen', label: 'Kitchen And Bar' },
  { key: 'runner', label: 'Chip Runner' },
];

const BUMP_ACTION_LABELS = {
  queued: 'Start Prep',
  preparing: 'Dispatch Runner',
  dispatched: 'Mark Delivered',
};

const STAGE_TITLES = {
  queued: 'Queued',
  preparing: 'Preparing',
  dispatched: 'Dispatched',
  delivered: 'Delivered',
};

function resolveNextKdsStage(stage) {
  const s = String(stage || 'queued').toLowerCase();
  if (s === 'queued') return 'preparing';
  if (s === 'preparing') return 'dispatched';
  return 'delivered';
}

function formatCentsUsd(cents) {
  const num = Number(cents);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `$${(num / 100).toFixed(2)}`;
}

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

export function resolveKdsSlaLabel(ageMinutes) {
  const mins = Math.max(0, Number(ageMinutes) || 0);
  if (mins > 10) return '>10m';
  if (mins >= 5) return '5-10m';
  return '<5m';
}

export default function CommanderKdsPage() {
  const [venueId, setVenueId] = useState('');
  const [station, setStation] = useState('all');
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [bumpingId, setBumpingId] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [searchFilter, setSearchFilter] = useState('');
  const [queuedOfflineById, setQueuedOfflineById] = useState({});

  useEffect(() => {
    const resolved = getVenueId();
    if (resolved) setVenueId(String(resolved));
  }, []);

  const fetchTickets = useCallback(async () => {
    const activeVenue = venueId || getVenueId();
    if (!activeVenue) {
      setLoading(false);
      return;
    }
    try {
      const res = await commanderFetch(
        `/api/commander/services/kds?venue_id=${encodeURIComponent(String(activeVenue))}&station=${encodeURIComponent(station)}`
      );
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setTickets(asArray(apiData(json)?.tickets));
        setErrorMsg('');
      } else {
        setErrorMsg(json?.error?.message || json?.error || 'Unable To Load KDS Tickets');
      }
    } catch {
      setErrorMsg('Network Error Loading KDS Tickets');
    } finally {
      setLoading(false);
    }
  }, [venueId, station]);

  useEffect(() => {
    fetchTickets();
  }, [fetchTickets]);

  useCommanderSync(venueId, fetchTickets, { entities: ['services', 'tables'] });

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleOnline = async () => {
      try {
        await replayOfflineQueue();
        setQueuedOfflineById({});
        await fetchTickets();
      } catch {
        // Queue retains items if network drops again mid-replay
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [fetchTickets]);

  const visibleTickets = useMemo(() => {
    const query = searchFilter.trim().toLowerCase();
    if (!query) return tickets;
    return tickets.filter((ticket) => {
      const tableStr = String(
        ticket.unseated ? 'unseated' : (ticket.effective_table_number ?? ticket.table_number ?? ticket.details?.table_number ?? '')
      ).toLowerCase();
      const notesStr = String(ticket.notes || '').toLowerCase();
      const rerouteStr = String(ticket.reroute_label || '').toLowerCase();
      const typeStr = String(ticket.request_type || '').toLowerCase();
      return tableStr.includes(query) || notesStr.includes(query) || rerouteStr.includes(query) || typeStr.includes(query);
    });
  }, [tickets, searchFilter]);

  const bumpTicket = useCallback(async (ticket) => {
    if (!ticket?.id || bumpingId) return;
    const ticketIdStr = String(ticket.id);
    const currentStage = String(ticket.kds_status || 'queued').toLowerCase();
    const nextStage = resolveNextKdsStage(currentStage);
    const nextServiceStatus = nextStage === 'delivered' ? 'delivered' : 'in_progress';
    const attemptKey = `kds_bump:${ticketIdStr}:${currentStage}:${nextStage}`;

    const queueBumpOffline = async () => {
      const queued = await enqueueOfflineWrite({
        id: attemptKey,
        attempt_key: attemptKey,
        idempotency_key: attemptKey,
        action_type: 'kds_ticket_bump',
        method: 'PATCH',
        entity_key: `kds:${ticketIdStr}`,
        label: `Bump KDS Ticket ${ticketIdStr} To ${nextStage}`,
        body: {
          id: ticket.id,
          request_id: ticket.id,
          venue_id: ticket.venue_id || venueId,
          kds_status: nextStage,
          status: nextServiceStatus,
          attempt_key: attemptKey,
        },
      });
      if (queued) {
        setQueuedOfflineById((prev) => ({
          ...prev,
          [ticketIdStr]: { nextStage, status: nextServiceStatus, attemptKey },
        }));
        setErrorMsg('');
      } else {
        setErrorMsg('Offline Queue Full Or Unavailable - Could Not Queue Ticket Bump');
      }
    };

    setBumpingId(ticketIdStr);
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        await queueBumpOffline();
        return;
      }
      const res = await commanderFetch('/api/commander/services/kds', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': attemptKey,
        },
        body: JSON.stringify({
          id: ticket.id,
          request_id: ticket.id,
          venue_id: ticket.venue_id || venueId,
          kds_status: nextStage,
          status: nextServiceStatus,
          attempt_key: attemptKey,
        }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setQueuedOfflineById((prev) => {
          if (!prev[ticketIdStr]) return prev;
          const next = { ...prev };
          delete next[ticketIdStr];
          return next;
        });
        await fetchTickets();
      } else {
        setErrorMsg(json?.error?.message || 'Could Not Bump Ticket');
      }
    } catch (err) {
      const isNetworkOffline =
        (typeof navigator !== 'undefined' && navigator.onLine === false)
        || err?.name === 'TypeError'
        || /failed to fetch|network/i.test(String(err?.message || ''));
      if (isNetworkOffline) {
        await queueBumpOffline();
      } else {
        setErrorMsg('Network Error Advancing Ticket');
      }
    } finally {
      setBumpingId('');
    }
  }, [bumpingId, venueId, fetchTickets]);

  // USB bump-bar hotkeys: keys 1 through 9 bump tickets 1 through 9 when focus is not inside an input/textarea
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (isEditableTarget(event.target)) return;
      if (!/^[1-9]$/.test(event.key)) return;
      const slotIdx = Number(event.key) - 1;
      const targetTicket = visibleTickets[slotIdx];
      if (!targetTicket) return;
      event.preventDefault();
      bumpTicket(targetTicket);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visibleTickets, bumpTicket]);

  const overdueCount = useMemo(
    () => visibleTickets.filter((t) => (Number(t.age_minutes) || 0) > 10).length,
    [visibleTickets]
  );

  return (
    <CommanderLayout title="Kitchen And Runner KDS">
      <SEOHead
        title="Kitchen And Runner KDS | Club Commander"
        description="Real-time F&B and Chip-Runner bump screen with automatic seat-move rerouting."
        noindex={true}
      />
      <main
        data-testid="commander-kds-screen"
        style={{ background: '#040D18', color: '#F2F7FF', minHeight: 'calc(100vh - 64px)' }}
        className="px-4 py-4 space-y-4 max-w-[1600px] mx-auto"
      >
        {/* Toolbar & Station Filters */}
        <SatinPanel depth="raised" className="p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {STATION_TABS.map((tab) => (
              <SatinChip
                key={tab.key}
                selected={station === tab.key}
                onClick={() => setStation(tab.key)}
                className="min-h-[44px] sm:min-h-[36px] px-3.5"
              >
                {tab.label}
              </SatinChip>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <SatinBadge tone={overdueCount > 0 ? 'danger' : 'default'} className="px-3 py-1.5">
              {overdueCount > 0 ? `${overdueCount} Overdue (>10m)` : `${visibleTickets.length} Open Tickets`}
            </SatinBadge>
            <input
              type="search"
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
              placeholder="Filter Table Or Item"
              aria-label="Filter KDS Tickets"
              className="rounded-xl px-3 py-2 text-sm text-[#F2F7FF] placeholder-[#9FB3C8] border border-[#354D66] bg-[#040D18] min-h-[44px] sm:min-h-[36px]"
            />
            <SatinButton
              variant="secondary"
              size="md"
              onClick={fetchTickets}
              className="min-h-[44px] sm:min-h-[36px] px-3.5 flex items-center gap-2"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              <span>Refresh Board</span>
            </SatinButton>
          </div>
        </SatinPanel>

        {errorMsg && (
          <SatinPanel depth="inset" className="p-3.5 rounded-xl border border-[#EF4444] text-sm text-[#F2F7FF]">
            {errorMsg}
          </SatinPanel>
        )}

        {/* Active Ticket Grid */}
        {loading ? (
          <SatinPanel depth="raised" className="p-12 rounded-2xl flex flex-col items-center justify-center gap-3 text-center">
            <Loader2 className="w-7 h-7 animate-spin text-[#0C55C0]" aria-hidden="true" />
            <p className="text-sm font-semibold text-[#BDD0E2]">Loading Active Service Tickets...</p>
          </SatinPanel>
        ) : visibleTickets.length === 0 ? (
          <SatinPanel depth="raised" className="p-12 rounded-2xl flex flex-col items-center justify-center gap-3 text-center">
            <CheckCircle2 className="w-10 h-10 text-[#0C55C0]" aria-hidden="true" />
            <h2 className="text-lg font-bold text-[#FFFFFF]">All Service Tickets Cleared</h2>
            <p className="text-sm text-[#BDD0E2]">
              New Table Orders And Chip-Runner Requests Appear Instantly With Keys 1 To 9 Enabled For Rapid Bump.
            </p>
          </SatinPanel>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {visibleTickets.map((ticket, index) => {
              const ageMins = Math.max(0, Number(ticket.age_minutes) || 0);
              const slaLabel = ticket.sla_bucket || resolveKdsSlaLabel(ageMins);
              const isOverdue = ageMins > 10;
              const isMidSla = ageMins >= 5 && ageMins <= 10;
              const stage = String(ticket.kds_status || 'queued').toLowerCase();
              const bumpLabel = BUMP_ACTION_LABELS[stage] || 'Mark Delivered';
              const isRunnerType = ['chips', 'cashout'].includes(String(ticket.request_type || '').toLowerCase());
              const isUnseated = Boolean(ticket.unseated || ticket.details?.unseated);
              const effectiveTable = isUnseated ? null : (ticket.effective_table_number ?? ticket.table_number ?? ticket.details?.table_number);
              const effectiveSeat = isUnseated ? null : (ticket.effective_seat_number ?? ticket.seat_number ?? ticket.details?.seat_number);
              const reroutedFrom = ticket.rerouted_from_table;
              const rerouteBannerText = typeof ticket.reroute_label === 'string' && ticket.reroute_label.trim()
                ? ticket.reroute_label.trim()
                : (ticket.rerouted
                    && reroutedFrom != null
                    && effectiveTable != null
                    && Number(reroutedFrom) !== Number(effectiveTable)
                    ? `Rerouted From Table ${reroutedFrom} To Table ${effectiveTable}`
                    : '');
              const showRerouted = Boolean(rerouteBannerText);
              const items = Array.isArray(ticket.menu_items) ? ticket.menu_items : [];
              const cashDue = formatCentsUsd(ticket.cash_due_cents);
              const compUsed = formatCentsUsd(ticket.comp_deducted_cents);
              const hotkeyNum = index < 9 ? index + 1 : null;
              const queuedOffline = queuedOfflineById[String(ticket.id)] || null;

              return (
                <SatinPanel
                  key={ticket.id}
                  depth="raised"
                  data-testid={`kds-ticket-${index + 1}`}
                  data-overdue={isOverdue ? 'true' : 'false'}
                  style={{
                    borderColor: isOverdue ? '#EF4444' : isMidSla ? '#0C55C0' : '#354D66',
                    borderWidth: isOverdue ? 2 : 1,
                    borderStyle: 'solid',
                  }}
                  className="p-4 rounded-2xl flex flex-col justify-between gap-3"
                >
                  <div className="space-y-3">
                    {/* Ticket Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div
                          style={{ background: '#132A42', border: '1px solid #0C55C0' }}
                          className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                        >
                          {isRunnerType ? (
                            <Coins className="w-5 h-5 text-[#FFFFFF]" aria-hidden="true" />
                          ) : (
                            <UtensilsCrossed className="w-5 h-5 text-[#FFFFFF]" aria-hidden="true" />
                          )}
                        </div>
                        <div>
                          <div className="text-base font-extrabold text-[#FFFFFF]">
                            {isUnseated
                              ? 'Unseated (Table Broke)'
                              : (effectiveTable ? `Table ${effectiveTable}` : 'Floor Counter')}
                            {!isUnseated && effectiveSeat ? ` | Seat ${effectiveSeat}` : ''}
                          </div>
                          <div className="text-xs font-semibold text-[#BDD0E2]">
                            {isRunnerType ? 'Chip Runner Dispatch' : 'Food And Beverage'} | {STAGE_TITLES[stage] || 'Queued'}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {hotkeyNum !== null && (
                          <span
                            aria-label={`Bump Hotkey ${hotkeyNum}`}
                            style={{ background: '#132A42', border: '1px solid #445E77', color: '#F2F7FF' }}
                            className="px-2 py-0.5 rounded-md text-xs font-mono font-bold"
                          >
                            Key {hotkeyNum}
                          </span>
                        )}
                        <SatinBadge
                          tone={isOverdue ? 'danger' : 'default'}
                          className="px-2.5 py-1 flex items-center gap-1"
                        >
                          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{ageMins}m ({slaLabel})</span>
                        </SatinBadge>
                      </div>
                    </div>

                    {/* Automatic Seat-Move Reroute Banner */}
                    {queuedOffline && (
                      <div
                        role="status"
                        data-testid="kds-queued-offline-badge"
                        style={{ background: '#0D192E', border: '1px solid #0C55C0', color: '#F2F7FF' }}
                        className="px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-between gap-2"
                      >
                        <span>Queued Offline (Will Sync)</span>
                        <span className="text-[#BDD0E2] capitalize">{queuedOffline.nextStage}</span>
                      </div>
                    )}

                    {showRerouted && (
                      <div
                        data-testid="kds-rerouted-banner"
                        style={{ background: '#132A42', border: '1px solid #0C55C0', color: '#FFFFFF' }}
                        className="px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-2"
                      >
                        <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>{rerouteBannerText}</span>
                      </div>
                    )}

                    {/* Line Items & Notes */}
                    <div
                      style={{ background: '#0A1829', border: '1px solid #243B55' }}
                      className="p-3 rounded-xl space-y-1.5"
                    >
                      {items.length > 0 ? (
                        <ul className="space-y-1 text-sm text-[#F2F7FF]">
                          {items.map((item, idx) => (
                            <li key={idx} className="flex items-center justify-between gap-2 font-semibold">
                              <span>{Number(item.qty || item.quantity || 1)}x {item.name || item.title || 'Menu Item'}</span>
                              {item.modifiers && <span className="text-xs text-[#BDD0E2]">{String(item.modifiers)}</span>}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm font-semibold text-[#F2F7FF]">
                          {ticket.notes || ticket.details?.summary || `${String(ticket.request_type || 'Service').toUpperCase()} Request`}
                        </p>
                      )}
                      {items.length > 0 && ticket.notes && (
                        <p className="text-xs text-[#BDD0E2] pt-1 border-t border-[#243B55]">
                          Note: {ticket.notes}
                        </p>
                      )}
                    </div>

                    {(cashDue || compUsed) && (
                      <div className="flex items-center justify-between text-xs font-bold text-[#BDD0E2] px-1">
                        {compUsed ? <span>Comp Applied: {compUsed}</span> : <span />}
                        {cashDue ? <span className="text-[#FFFFFF]">Cash Due: {cashDue}</span> : null}
                      </div>
                    )}
                  </div>

                  {/* 1-Tap Bump Action */}
                  <SatinButton
                    variant={isOverdue ? 'danger' : 'primary'}
                    size="lg"
                    disabled={bumpingId === String(ticket.id)}
                    onClick={() => bumpTicket(ticket)}
                    className="w-full min-h-[44px] flex items-center justify-center gap-2"
                  >
                    {bumpingId === String(ticket.id) ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : null}
                    <span>{bumpLabel}{hotkeyNum !== null ? ` (${hotkeyNum})` : ''}</span>
                  </SatinButton>
                </SatinPanel>
              );
            })}
          </div>
        )}
      </main>
    </CommanderLayout>
  );
}
