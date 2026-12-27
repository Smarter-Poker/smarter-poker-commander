/**
 * 60-Second "Fiber-Cut" Emergency Paper Floor Packet Modal (P2-16)
 *
 * Maintains a rolling 60-second local snapshot in `localStorage`
 * (`commander_emergency_packet_${venueId}`) of:
 *   - Active Cash Games & Seated Rosters
 *   - Ordered FIFO Waitlists By Game & Stakes
 *   - Active Tournament Clock, Level, Blinds & Seat Assignments
 *   - Active Time-Billing Sessions & Accrued Time
 *
 * Provides a 1-click "Print Emergency Paper Packet" `@media print` sheet layout
 * so the poker room keeps operating seamlessly on paper clipboards if street
 * fiber or ISP connectivity drops mid-shift.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { FileText, Printer, RefreshCw, AlertTriangle, CheckCircle2, X, Clock } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import {
  listUnifiedOfflineMutations,
  listUnifiedOutboxConflicts,
  importLegacySurfaceQueues,
} from '../../../lib/commander/unifiedOfflineOutbox';
import InlineStyle from './InlineStyle';
import { SatinButton, SatinDialog, SatinPanel } from './Satin';

export const EMERGENCY_PACKET_STORAGE_PREFIX = 'commander_emergency_packet_';
export const EMERGENCY_SNAPSHOT_INTERVAL_MS = 60_000;

export function emergencyPacketStorageKey(venueId) {
  return `${EMERGENCY_PACKET_STORAGE_PREFIX}${String(venueId || 'default').trim()}`;
}

export function readSavedEmergencyPacket(venueId, storage = null) {
  if (!venueId) return null;
  const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return null;
  try {
    const raw = store.getItem(emergencyPacketStorageKey(venueId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function saveEmergencyPacket(venueId, packet, storage = null) {
  if (!venueId || !packet || typeof packet !== 'object') return false;
  const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return false;
  try {
    store.setItem(emergencyPacketStorageKey(venueId), JSON.stringify(packet));
    return true;
  } catch {
    return false;
  }
}

export function buildEmergencyPacketPayload({
  venueId,
  venueName = 'Poker Room',
  tables = [],
  waitlist = [],
  timeSessions = [],
  tournaments = [],
  tournamentEntries = [],
  capturedAt = new Date().toISOString(),
} = {}) {
  const activeCashTables = (Array.isArray(tables) ? tables : [])
    .filter((t) => t && (t.status === 'in_use' || Number(t.current_players) > 0) && (t.mode || t.table_purpose) !== 'tournament')
    .map((t) => ({
      table_number: t.table_number ?? t.number ?? null,
      game_type: String(t.game_type || 'NLH').toUpperCase(),
      stakes: String(t.stakes || ''),
      current_players: Number(t.current_players ?? t.occupied_seats ?? 0) || 0,
      max_seats: Number(t.max_seats ?? t.max_players ?? 9) || 9,
      seats: Array.isArray(t.seats)
        ? t.seats
            .filter((s) => s && s.status === 'occupied')
            .map((s) => ({
              seat_number: s.seat_number,
              player_name: s.player_name || 'Seated Player',
            }))
        : [],
    }))
    .sort((a, b) => (Number(a.table_number) || 0) - (Number(b.table_number) || 0));

  const orderedWaitlists = (Array.isArray(waitlist) ? waitlist : [])
    .filter((w) => w && ['waiting', 'called'].includes(String(w.status || 'waiting').toLowerCase()))
    .sort((a, b) => {
      const posDiff = (Number(a.position) || 9999) - (Number(b.position) || 9999);
      if (posDiff !== 0) return posDiff;
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    })
    .map((w, index) => ({
      order: index + 1,
      position: w.position ?? index + 1,
      player_name: w.player_name || 'Guest',
      game_type: String(w.game_type || 'NLH').toUpperCase(),
      stakes: String(w.stakes || ''),
      status: String(w.status || 'waiting'),
      phone_last4: w.phone ? String(w.phone).replace(/\D/g, '').slice(-4) : '',
    }));

  const activeTimeSessions = (Array.isArray(timeSessions) ? timeSessions : [])
    .filter((s) => s && ['active', 'paused', 'meal_break'].includes(String(s.status || 'active').toLowerCase()))
    .sort((a, b) => (Number(a.table_number) || 0) - (Number(b.table_number) || 0) || (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0))
    .map((s) => ({
      id: s.id || null,
      table_number: s.table_number ?? null,
      seat_number: s.seat_number ?? null,
      player_name: s.player_name || 'Player',
      member_number: s.member_number || null,
      status: s.status || 'active',
      rate_per_hour: Number(s.rate_per_hour) || 0,
      time_allocated_minutes: (Number(s.time_allocated_minutes) || 0) + (Number(s.time_added_minutes) || 0),
      started_at: s.started_at || null,
    }));

  const entriesByTournament = new Map();
  for (const e of Array.isArray(tournamentEntries) ? tournamentEntries : []) {
    if (!e || !e.tournament_id) continue;
    const key = String(e.tournament_id);
    if (!entriesByTournament.has(key)) entriesByTournament.set(key, []);
    entriesByTournament.get(key).push({
      player_name: e.player_name || 'Player',
      table_number: e.table_number ?? null,
      seat_number: e.seat_number ?? null,
      current_chips: Number(e.current_chips) || 0,
      status: e.status || 'active',
    });
  }

  const activeTournaments = (Array.isArray(tournaments) ? tournaments : [])
    .filter((t) => t && ['running', 'paused', 'final_table', 'registration'].includes(String(t.status || '').toLowerCase()))
    .map((t) => {
      const levelIdx = Math.max(0, (Number(t.current_level) || 1) - 1);
      const levels = Array.isArray(t.blind_structure) ? t.blind_structure : [];
      const currentBlind = levels[levelIdx] || null;
      return {
        id: t.id,
        name: t.name || 'Tournament',
        status: t.status || 'running',
        current_level: Number(t.current_level) || 1,
        level_time_remaining: t.level_time_remaining ?? null,
        blinds_label: currentBlind
          ? (currentBlind.is_break
              ? 'Break'
              : `${currentBlind.small_blind || 0}/${currentBlind.big_blind || 0}${currentBlind.ante ? ` (Ante ${currentBlind.ante})` : ''}`)
          : 'Live Structure',
        players_remaining: Number(t.players_remaining ?? t.current_entries ?? 0) || 0,
        seats: (entriesByTournament.get(String(t.id)) || [])
          .sort((a, b) => (Number(a.table_number) || 0) - (Number(b.table_number) || 0) || (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0)),
      };
    });

  return {
    venue_id: venueId,
    venue_name: venueName || 'Poker Room',
    captured_at: capturedAt,
    cash_games: activeCashTables,
    waitlist: orderedWaitlists,
    time_sessions: activeTimeSessions,
    tournaments: activeTournaments,
  };
}

const PRINT_PACKET_CSS = `
  @media print {
    body * { visibility: hidden !important; }
    [data-emergency-print-sheet], [data-emergency-print-sheet] * {
      visibility: visible !important;
    }
    [data-emergency-print-sheet] {
      position: fixed !important;
      inset: 0 !important;
      background: #ffffff !important;
      color: #000000 !important;
      padding: 18px !important;
      overflow: visible !important;
      z-index: 2147483647 !important;
    }
    [data-emergency-no-print] {
      display: none !important;
    }
  }
`;

export default function EmergencyFloorPacketModal({
  venueId,
  venueName = 'Poker Room',
  open: controlledOpen,
  onClose,
  showTrigger = true,
  triggerLabel = 'Emergency Paper Packet',
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = controlledOpen !== undefined ? Boolean(controlledOpen) : internalOpen;

  const [packet, setPacket] = useState(() => readSavedEmergencyPacket(venueId));
  const [refreshing, setRefreshing] = useState(false);
  const [outboxStats, setOutboxStats] = useState({ queued: 0, conflicts: 0 });

  const closeDialog = useCallback(() => {
    if (onClose) onClose();
    else setInternalOpen(false);
  }, [onClose]);

  const syncOutboxCounts = useCallback(() => {
    if (!venueId) return;
    importLegacySurfaceQueues(venueId);
    const queued = listUnifiedOfflineMutations(venueId).length;
    const conflicts = listUnifiedOutboxConflicts(venueId).length;
    setOutboxStats({ queued, conflicts });
  }, [venueId]);

  const captureRollingSnapshot = useCallback(async (signal) => {
    if (!venueId) return;
    setRefreshing(true);
    try {
      const opt = signal ? { signal } : {};
      const [tablesRes, waitlistRes, sessionsRes, tournamentsRes] = await Promise.all([
        commanderFetch(`/api/commander/tables?venue_id=${encodeURIComponent(venueId)}`, opt)
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .catch(() => null),
        commanderFetch(`/api/commander/waitlist?venue_id=${encodeURIComponent(venueId)}`, opt)
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .catch(() => null),
        commanderFetch(`/api/commander/time-billing/sessions?venue_id=${encodeURIComponent(venueId)}&status=active,paused,meal_break&limit=200`, opt)
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .catch(() => null),
        commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&status=running,paused,final_table,registration`, opt)
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .catch(() => null),
      ]);

      if (signal?.aborted) return;

      const gotAnyLiveFeed = Boolean(
        tablesRes?.success || waitlistRes?.success || sessionsRes?.success || tournamentsRes?.success
      );
      if (!gotAnyLiveFeed) {
        const cached = readSavedEmergencyPacket(venueId);
        if (cached) setPacket(cached);
        return;
      }

      const tables = Array.isArray(tablesRes?.data)
        ? tablesRes.data
        : asArray(apiData(tablesRes)?.tables);
      const waitlist = Array.isArray(waitlistRes?.data)
        ? waitlistRes.data
        : asArray(apiData(waitlistRes)?.waitlist);
      const timeSessions = Array.isArray(sessionsRes?.data)
        ? sessionsRes.data
        : asArray(apiData(sessionsRes)?.sessions);
      const tournaments = Array.isArray(tournamentsRes?.data)
        ? tournamentsRes.data
        : asArray(apiData(tournamentsRes)?.tournaments);

      // Fetch seat rosters for up to 3 running tournaments so TD paper sheets carry seat assignments
      const liveMtts = tournaments
        .filter((t) => t?.id && ['running', 'paused', 'final_table'].includes(String(t.status || '').toLowerCase()))
        .slice(0, 3);
      const entriesNested = await Promise.all(
        liveMtts.map((t) =>
          commanderFetch(`/api/commander/tournaments/${encodeURIComponent(t.id)}/entries`, opt)
            .then((r) => (r.ok ? r.json().catch(() => null) : null))
            .then((j) => (Array.isArray(j?.data) ? j.data : asArray(apiData(j)?.entries)))
            .catch(() => [])
        )
      );

      if (signal?.aborted) return;

      const built = buildEmergencyPacketPayload({
        venueId,
        venueName,
        tables,
        waitlist,
        timeSessions,
        tournaments,
        tournamentEntries: entriesNested.flat(),
        capturedAt: new Date().toISOString(),
      });
      saveEmergencyPacket(venueId, built);
      setPacket(built);
    } finally {
      setRefreshing(false);
      syncOutboxCounts();
    }
  }, [venueId, venueName, syncOutboxCounts]);

  // Rolling 60-second snapshot loop while floor/handoff screen is mounted
  useEffect(() => {
    if (!venueId) return undefined;
    const saved = readSavedEmergencyPacket(venueId);
    if (saved) setPacket(saved);
    syncOutboxCounts();

    const ctrl = new AbortController();
    captureRollingSnapshot(ctrl.signal);
    const timer = setInterval(() => {
      captureRollingSnapshot(ctrl.signal);
    }, EMERGENCY_SNAPSHOT_INTERVAL_MS);

    return () => {
      ctrl.abort();
      clearInterval(timer);
    };
  }, [venueId, captureRollingSnapshot, syncOutboxCounts]);

  const capturedLabel = useMemo(() => {
    if (!packet?.captured_at) return 'No Snapshot Saved Yet';
    const dt = new Date(packet.captured_at);
    if (Number.isNaN(dt.getTime())) return 'Saved Locally';
    return dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  }, [packet?.captured_at]);

  const handlePrintPaperPacket = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  return (
    <>
      <InlineStyle css={PRINT_PACKET_CSS} />
      {showTrigger && (
        <SatinButton
          type="button"
          variant="secondary"
          size="sm"
          data-testid="open-emergency-floor-packet"
          onClick={() => {
            syncOutboxCounts();
            setInternalOpen(true);
          }}
          className="inline-flex items-center gap-1.5 px-3 min-h-[44px] text-xs font-semibold text-[#F2F7FF]"
        >
          <FileText size={14} aria-hidden="true" />
          <span>{triggerLabel}</span>
          {(outboxStats.queued > 0 || outboxStats.conflicts > 0) && (
            <span className="px-1.5 py-0.5 rounded-full bg-[#EF4444] text-white text-[11px] font-bold">
              {outboxStats.queued + outboxStats.conflicts}
            </span>
          )}
        </SatinButton>
      )}

      {isOpen && (
        <SatinDialog
          id="emergency-floor-packet-dialog"
          open
          onDismiss={closeDialog}
          labelledBy="emergency-packet-title"
          sheetClassName="w-full max-w-4xl max-h-[90vh] overflow-y-auto p-0"
        >
          <div data-emergency-print-sheet="" className="p-5 space-y-4 text-[#F2F7FF]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#445E77] pb-3">
              <div>
                <h2 id="emergency-packet-title" className="text-lg font-bold text-[#F2F7FF]">
                  Fiber-Cut Emergency Floor Packet — {packet?.venue_name || venueName}
                </h2>
                <p className="text-xs text-[#BDD0E2] flex items-center gap-1.5 mt-0.5">
                  <Clock size={13} aria-hidden="true" />
                  <span>Rolling 60-Second Local Snapshot · Last Saved: {capturedLabel}</span>
                </p>
              </div>
              <div data-emergency-no-print="" className="flex items-center gap-2">
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={refreshing}
                  onClick={() => captureRollingSnapshot()}
                  className="px-3 min-h-[44px] text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} aria-hidden="true" />
                  <span>{refreshing ? 'Refreshing...' : 'Refresh Snapshot'}</span>
                </SatinButton>
                <SatinButton
                  type="button"
                  variant="primary"
                  size="sm"
                  data-testid="print-emergency-paper-packet"
                  onClick={handlePrintPaperPacket}
                  className="px-4 min-h-[44px] text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Printer size={14} aria-hidden="true" />
                  <span>Print Emergency Paper Packet</span>
                </SatinButton>
                <SatinButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Close Emergency Floor Packet"
                  onClick={closeDialog}
                  className="min-h-[44px] min-w-[44px] p-2 justify-center"
                >
                  <X size={16} aria-hidden="true" />
                </SatinButton>
              </div>
            </div>

            {(outboxStats.queued > 0 || outboxStats.conflicts > 0) && (
              <SatinPanel depth="inset" className="rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 border border-[#1054AE]/50">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF]">
                  <AlertTriangle size={15} className="text-[#EF4444]" aria-hidden="true" />
                  <span>
                    Unified Offline Outbox: {outboxStats.queued} Queued Mutation(s) · {outboxStats.conflicts} Conflict(s) Pending Supervisor Review
                  </span>
                </div>
              </SatinPanel>
            )}

            {!packet ? (
              <SatinPanel depth="inset" className="rounded-xl p-6 text-center text-sm text-[#BDD0E2]">
                Capturing Initial Room Snapshot...
              </SatinPanel>
            ) : (
              <div className="space-y-4">
                {/* Summary Counts */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <SatinPanel depth="inset" className="rounded-lg p-2.5">
                    <div className="text-xs text-[#9FB3C8]">Active Cash Tables</div>
                    <div className="text-base font-bold text-[#F2F7FF]">{packet.cash_games?.length || 0}</div>
                  </SatinPanel>
                  <SatinPanel depth="inset" className="rounded-lg p-2.5">
                    <div className="text-xs text-[#9FB3C8]">Ordered Waitlist</div>
                    <div className="text-base font-bold text-[#F2F7FF]">{packet.waitlist?.length || 0}</div>
                  </SatinPanel>
                  <SatinPanel depth="inset" className="rounded-lg p-2.5">
                    <div className="text-xs text-[#9FB3C8]">Time-Billing Clocks</div>
                    <div className="text-base font-bold text-[#F2F7FF]">{packet.time_sessions?.length || 0}</div>
                  </SatinPanel>
                  <SatinPanel depth="inset" className="rounded-lg p-2.5">
                    <div className="text-xs text-[#9FB3C8]">Live Tournaments</div>
                    <div className="text-base font-bold text-[#F2F7FF]">{packet.tournaments?.length || 0}</div>
                  </SatinPanel>
                </div>

                {/* 1. Active Cash Games */}
                <section className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">
                    1. Active Cash Games ({packet.cash_games?.length || 0})
                  </h3>
                  {(!packet.cash_games || packet.cash_games.length === 0) ? (
                    <p className="text-xs text-[#9FB3C8]">No Active Cash Tables In Snapshot.</p>
                  ) : (
                    <div className="overflow-x-auto border border-[#445E77] rounded-lg">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#132A42] text-[#F2F7FF]">
                          <tr>
                            <th className="p-2">Table</th>
                            <th className="p-2">Game &amp; Stakes</th>
                            <th className="p-2">Occupied</th>
                            <th className="p-2">Paper Clipboard Notes</th>
                          </tr>
                        </thead>
                        <tbody>
                          {packet.cash_games.map((g, idx) => (
                            <tr key={`${g.table_number}-${idx}`} className="border-t border-[#2A4560]">
                              <td className="p-2 font-bold">Table {g.table_number}</td>
                              <td className="p-2">{g.game_type} {g.stakes}</td>
                              <td className="p-2">{g.current_players}/{g.max_seats}</td>
                              <td className="p-2 text-[#9FB3C8]">
                                {g.seats?.length > 0
                                  ? g.seats.map((s) => `S${s.seat_number}: ${s.player_name}`).join(', ')
                                  : 'Manual Seat Sheet Ready'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* 2. Ordered Waitlists */}
                <section className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">
                    2. Ordered Waitlist Queue ({packet.waitlist?.length || 0})
                  </h3>
                  {(!packet.waitlist || packet.waitlist.length === 0) ? (
                    <p className="text-xs text-[#9FB3C8]">No Waiting Players In Snapshot.</p>
                  ) : (
                    <div className="overflow-x-auto border border-[#445E77] rounded-lg">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#132A42] text-[#F2F7FF]">
                          <tr>
                            <th className="p-2">#</th>
                            <th className="p-2">Player</th>
                            <th className="p-2">Game</th>
                            <th className="p-2">Status</th>
                            <th className="p-2">Seat Assigned (Write-In)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {packet.waitlist.map((w) => (
                            <tr key={`${w.order}-${w.player_name}`} className="border-t border-[#2A4560]">
                              <td className="p-2 font-bold">{w.order}</td>
                              <td className="p-2">{w.player_name}{w.phone_last4 ? ` (••${w.phone_last4})` : ''}</td>
                              <td className="p-2">{w.game_type} {w.stakes}</td>
                              <td className="p-2 uppercase">{w.status}</td>
                              <td className="p-2 text-[#9FB3C8]">Table ____ / Seat ____</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* 3. Active Time-Billing Sessions */}
                <section className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">
                    3. Active Time-Billing Sessions ({packet.time_sessions?.length || 0})
                  </h3>
                  {(!packet.time_sessions || packet.time_sessions.length === 0) ? (
                    <p className="text-xs text-[#9FB3C8]">No Active Time-Billing Clocks In Snapshot.</p>
                  ) : (
                    <div className="overflow-x-auto border border-[#445E77] rounded-lg">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#132A42] text-[#F2F7FF]">
                          <tr>
                            <th className="p-2">Table / Seat</th>
                            <th className="p-2">Player</th>
                            <th className="p-2">Rate</th>
                            <th className="p-2">Prepaid Min</th>
                            <th className="p-2">Manual Out Time</th>
                          </tr>
                        </thead>
                        <tbody>
                          {packet.time_sessions.map((s, idx) => (
                            <tr key={s.id || idx} className="border-t border-[#2A4560]">
                              <td className="p-2 font-bold">T{s.table_number} · S{s.seat_number}</td>
                              <td className="p-2">{s.player_name}{s.member_number ? ` (#${s.member_number})` : ''}</td>
                              <td className="p-2">${s.rate_per_hour}/Hr</td>
                              <td className="p-2">{s.time_allocated_minutes}m ({s.status})</td>
                              <td className="p-2 text-[#9FB3C8]">____:____</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* 4. Active Tournaments */}
                <section className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">
                    4. Active Tournament Clocks &amp; Seats ({packet.tournaments?.length || 0})
                  </h3>
                  {(!packet.tournaments || packet.tournaments.length === 0) ? (
                    <p className="text-xs text-[#9FB3C8]">No Running Tournaments In Snapshot.</p>
                  ) : (
                    <div className="space-y-2">
                      {packet.tournaments.map((t) => (
                        <div key={t.id} className="border border-[#445E77] rounded-lg p-3 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
                            <span>{t.name} ({String(t.status || '').toUpperCase()})</span>
                            <span>Level {t.current_level} · Blinds {t.blinds_label} · {t.players_remaining} Players</span>
                          </div>
                          {t.seats?.length > 0 && (
                            <div className="text-[11px] text-[#BDD0E2] leading-relaxed">
                              {t.seats.slice(0, 60).map((s, idx) => (
                                <span key={idx} className="inline-block mr-3">
                                  T{s.table_number ?? '?'}-S{s.seat_number ?? '?'}: {s.player_name} ({s.current_chips.toLocaleString()})
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <div className="flex items-center gap-2 text-xs text-[#9FB3C8] pt-1">
                  <CheckCircle2 size={14} className="text-[#F2F7FF]" aria-hidden="true" />
                  <span>Snapshot Persisted Locally Every 60 Seconds For Zero-Data-Loss Outage Continuity.</span>
                </div>
              </div>
            )}
          </div>
        </SatinDialog>
      )}
    </>
  );
}
