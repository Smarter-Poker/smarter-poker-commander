/**
 * Wave 6 TD Console Operations Panels:
 *  1. Wave6ClockLiveTelemetryBar (td/[tournamentId]/clock.js):
 *     - Live Seat Availability & Alternate Wait-Time Meter
 *     - Real-Time Integrity & Anti-Collusion Anomaly Detector Alert Strip
 *     - Sub-250ms Realtime Floor Channel Status Indicator
 *     - Auto-Sync IndexedDB Offline Queue & Conflict Resolver (Keep Server / Force Client)
 *  2. Wave6ReportsIntegrityAndPulsePanel (td/[tournamentId]/reports.js):
 *     - Best-Stack-Forward Forfeiture Audit Card & Record Action
 *     - Player Satisfaction Pulse Vs. Owner Net P&L Side-By-Side Scorecard
 *  3. Wave6ResultsAuditBinderPanel (td/[tournamentId]/results.js):
 *     - 1-Click Festival Compliance & CPA Audit Binder JSON Export
 *
 * Loaded lazily via next/dynamic({ ssr: false }) across TD pages.
 */
import { useState, useMemo, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Coins,
  Cpu,
  Database,
  Download,
  FileCheck2,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  TrendingUp,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import {
  computeLiveSeatAvailabilityMeter,
  detectTournamentIntegrityAnomalies,
  evaluateIndexedDbSyncBatch,
  evaluateBestStackForwardForfeiture,
  summarizePlayerSatisfactionPulse,
  buildFestivalAuditBinderManifest,
  buildRealtimeFloorBroadcastPayload,
} from '../../../lib/commander/tournamentOperationsWave6';
import {
  LIFECYCLE_CADENCE_TEMPLATES,
  buildFloorWalkQuickQueue,
  buildTournamentLifecycleCadencePlan,
  normalizeRfidFeatureTableSnapshot,
  computeTournamentCompAccrual,
} from '../../../lib/commander/tournamentOperationsWave7';

const IDB_NAME = 'commander_wave6_offline_db';
const IDB_STORE = 'pending_mutations';
const IDB_VERSION = 1;

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

function formatMoney(amount) {
  const n = Number(amount) || 0;
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function downloadJsonFile(payload, filename) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function openOfflineDb() {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      resolve(null);
      return;
    }
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'idempotency_key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB Open Failed'));
    } catch (err) {
      reject(err);
    }
  });
}

async function readPendingMutationsForTournament(tournamentId) {
  if (!tournamentId) return [];
  try {
    const db = await openOfflineDb();
    if (!db) return [];
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const all = asArray(req.result);
        resolve(all.filter((item) => !item.tournament_id || String(item.tournament_id) === String(tournamentId)));
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

async function deletePendingMutationsByKeys(keys) {
  const keyList = asArray(keys).filter(Boolean);
  if (keyList.length === 0) return;
  try {
    const db = await openOfflineDb();
    if (!db) return;
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const k of keyList) {
        store.delete(String(k));
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore IndexedDB cleanup errors in restricted browsers.
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 1. WAVE 6 CLOCK LIVE TELEMETRY, INTEGRITY & OFFLINE SYNC BAR
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave6ClockLiveTelemetryBar({
  tournamentId,
  tournament = {},
  floor = {},
  wave6Telemetry = null,
  wave7Telemetry = null,
  isOnline = true,
  onToast,
  onRefresh,
}) {
  const safeTelemetry = asObject(wave6Telemetry);
  const safeWave7 = asObject(wave7Telemetry);
  const safeFloor = asObject(floor);
  const safeTournament = asObject(tournament);

  const [pendingItems, setPendingItems] = useState([]);
  const [syncing, setSyncing] = useState(false);
  const [resolvingKey, setResolvingKey] = useState('');
  const [lastSyncNote, setLastSyncNote] = useState('');

  // Wave 7 Floor-Walk & Suite drawer state
  const [wave7Open, setWave7Open] = useState(false);
  const [wave7Busy, setWave7Busy] = useState('');
  const [cadenceStageId, setCadenceStageId] = useState('pre_event_24h');
  const [rfidSource, setRfidSource] = useState('pokergfx');
  const [rfidTableNumber, setRfidTableNumber] = useState(1);
  const [rfidHandNumber, setRfidHandNumber] = useState(1);
  const [rfidPotSize, setRfidPotSize] = useState(0);
  const [rfidBoardText, setRfidBoardText] = useState('');
  const [compPlayerName, setCompPlayerName] = useState('');
  const [compPctOfFee, setCompPctOfFee] = useState(10);
  const [compEarlyBird, setCompEarlyBird] = useState(false);
  const [compFinishedItm, setCompFinishedItm] = useState(false);

  const loadPendingQueue = useCallback(async () => {
    const rows = await readPendingMutationsForTournament(tournamentId);
    setPendingItems(rows);
  }, [tournamentId]);

  useEffect(() => {
    loadPendingQueue();
  }, [loadPendingQueue]);

  // 1. Live Seat Availability & Alternate Wait-Time Meter
  const seatMeter = useMemo(() => {
    const serverMeter = safeTelemetry.seat_availability_meter;
    if (serverMeter && typeof serverMeter === 'object' && typeof serverMeter.label === 'string') {
      return computeLiveSeatAvailabilityMeter({
        totalSeatsConfigured: serverMeter.total_seats_configured,
        seatedPlayers: serverMeter.seated_players,
        alternatesWaiting: serverMeter.alternates_waiting,
        avgBustsPerHour: serverMeter.avg_busts_per_hour || 12,
      });
    }
    const tables = asArray(safeFloor.tables);
    const totalSeatsFromTables = tables.reduce((sum, t) => sum + (Number(t.max_seats || t.seats || 9) || 0), 0);
    const seatedFromTables = tables.reduce((sum, t) => sum + (Number(t.player_count ?? t.occupied_seats ?? asArray(t.players).length) || 0), 0);
    const totalSeatsConfigured = totalSeatsFromTables || Number(safeTournament.max_players) || 0;
    const seatedPlayers = seatedFromTables || Number(safeTournament.players_remaining ?? safeFloor.stats?.players_remaining) || 0;
    const alternatesWaiting = Number(safeFloor.stats?.alternates_waiting ?? safeTournament.alternates_count) || 0;
    const avgBustsPerHour = Number(safeFloor.stats?.busts_per_hour) || 12;
    return computeLiveSeatAvailabilityMeter({
      totalSeatsConfigured,
      seatedPlayers,
      alternatesWaiting,
      avgBustsPerHour,
    });
  }, [safeTelemetry.seat_availability_meter, safeFloor.tables, safeFloor.stats, safeTournament.max_players, safeTournament.players_remaining, safeTournament.alternates_count]);

  // 2. Real-Time Integrity & Anti-Collusion Anomaly Detector
  const integrityAudit = useMemo(() => {
    const serverAnomalies = safeTelemetry.integrity_anomalies;
    if (serverAnomalies && typeof serverAnomalies === 'object' && Array.isArray(serverAnomalies.alerts)) {
      return {
        anomaly_count: Number(serverAnomalies.anomaly_count ?? serverAnomalies.alerts.length) || 0,
        high_severity_count: Number(serverAnomalies.high_severity_count) || serverAnomalies.alerts.filter((a) => a?.severity === 'high').length,
        clean: serverAnomalies.alerts.length === 0,
        alerts: serverAnomalies.alerts,
      };
    }
    return detectTournamentIntegrityAnomalies({
      entries: asArray(safeTelemetry.entries || safeFloor.entries),
      eliminations: asArray(safeTelemetry.eliminations || safeFloor.eliminations),
      manualEdits: asArray(safeTelemetry.manual_edits || safeFloor.manual_edits),
      bountyClaims: asArray(safeTelemetry.bounty_claims || safeFloor.bounty_claims),
    });
  }, [safeTelemetry, safeFloor]);

  // 3. Sub-250ms Realtime Floor Channel Status
  const realtimeChannel = useMemo(() => {
    const serverChannel = asObject(safeTelemetry.realtime_channel);
    const envelope = buildRealtimeFloorBroadcastPayload({
      tournamentId,
      eventType: 'floor_heartbeat',
    });
    const latencyMs = serverChannel.latency_ms != null ? Number(serverChannel.latency_ms) : null;
    const connected = isOnline && serverChannel.connected !== false;
    return {
      channel: String(serverChannel.channel || envelope.channel),
      connected,
      latency_ms: Number.isFinite(latencyMs) ? Math.max(0, Math.round(latencyMs)) : null,
      sub_250ms: Number.isFinite(latencyMs) ? latencyMs <= 250 : connected,
    };
  }, [safeTelemetry.realtime_channel, tournamentId, isOnline]);

  // 4. Auto-Sync IndexedDB Offline Queue & Conflict Resolver
  const serverVersionMap = useMemo(
    () => asObject(safeTelemetry.server_version_map),
    [safeTelemetry.server_version_map]
  );

  const syncBatch = useMemo(
    () => evaluateIndexedDbSyncBatch({ pendingItems, serverVersionMap }),
    [pendingItems, serverVersionMap]
  );

  const replayMutations = useCallback(async (itemsToReplay, { forceClient = false, silentEmpty = false } = {}) => {
    const batch = asArray(itemsToReplay);
    if (!tournamentId || batch.length === 0 || syncing) {
      if (!silentEmpty && batch.length === 0) {
        onToast?.({ type: 'info', text: 'No Ready Offline Mutations To Sync.' });
      }
      return;
    }
    setSyncing(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'replay_offline_queue',
          queue: batch.map((item) => (forceClient ? { ...item, force_client: true } : item)),
          force_client: forceClient,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Offline Queue Sync Failed.') });
        return;
      }
      const keys = batch.map((item) => item.idempotency_key).filter(Boolean);
      await deletePendingMutationsByKeys(keys);
      await loadPendingQueue();
      setLastSyncNote(`Synced ${batch.length} Queued Action${batch.length === 1 ? '' : 's'}`);
      onToast?.({
        type: 'success',
        text: `Synced ${batch.length} Offline Queue Action${batch.length === 1 ? '' : 's'} To Live Server.`,
      });
      onRefresh?.();
    } catch {
      onToast?.({ type: 'error', text: 'Network Error While Syncing Offline Queue.' });
    } finally {
      setSyncing(false);
    }
  }, [tournamentId, syncing, loadPendingQueue, onToast, onRefresh]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleOnline = () => {
      if (syncBatch.ready_to_replay.length > 0 && !syncing) {
        replayMutations(syncBatch.ready_to_replay, { silentEmpty: true });
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [syncBatch.ready_to_replay, syncing, replayMutations]);

  const handleKeepServerConflict = async (conflict) => {
    if (!conflict?.idempotency_key || resolvingKey) return;
    setResolvingKey(conflict.idempotency_key);
    try {
      await deletePendingMutationsByKeys([conflict.idempotency_key]);
      await loadPendingQueue();
      onToast?.({ type: 'info', text: `Kept Server Version For ${conflict.entity_id || 'Entity'}.` });
      onRefresh?.();
    } finally {
      setResolvingKey('');
    }
  };

  const handleForceClientConflict = async (conflict) => {
    if (!conflict?.idempotency_key || resolvingKey) return;
    const targetItem = pendingItems.find((p) => String(p.idempotency_key) === String(conflict.idempotency_key));
    if (!targetItem) return;
    setResolvingKey(conflict.idempotency_key);
    try {
      await replayMutations([targetItem], { forceClient: true });
    } finally {
      setResolvingKey('');
    }
  };

  // Wave 7 derived plans (pure, deterministic, zero fake data)
  const floorWalkQueue = useMemo(() => {
    const serverQueue = safeWave7.floor_walk_queue;
    if (serverQueue && typeof serverQueue === 'object' && Array.isArray(serverQueue.items)) {
      return {
        total_items: Number(serverQueue.total_items ?? serverQueue.items.length) || 0,
        urgent_count: Number(serverQueue.urgent_count) || serverQueue.items.filter((i) => i?.urgency === 1).length,
        items: serverQueue.items,
      };
    }
    return buildFloorWalkQuickQueue({
      floorTickets: asArray(safeWave7.floor_tickets),
      activePenalties: asArray(safeWave7.active_penalties),
      pendingChipApprovals: asArray(safeWave7.pending_chip_approvals),
      readyTableBreaks: asArray(safeWave7.ready_table_breaks),
    });
  }, [safeWave7]);

  const cadencePlan = useMemo(() => {
    const liveRecipients = asArray(safeWave7.lifecycle_recipients || safeFloor.entries);
    return buildTournamentLifecycleCadencePlan({
      tournamentName: safeTournament.name || 'Tournament',
      stageId: cadenceStageId,
      localHour: 12,
      recipients: liveRecipients,
    });
  }, [safeWave7.lifecycle_recipients, safeFloor.entries, safeTournament.name, cadenceStageId]);

  const rfidPreview = useMemo(() => {
    const liveTables = asArray(safeFloor.tables);
    const matchingTable = liveTables.find((t) => Number(t.table_number ?? t.number) === Number(rfidTableNumber));
    const tableSeats = asArray(matchingTable?.players || matchingTable?.seats);
    const boardCards = String(rfidBoardText || '')
      .split(/[\s,]+/)
      .map((c) => c.trim())
      .filter(Boolean);
    return normalizeRfidFeatureTableSnapshot({
      source: rfidSource,
      tableNumber: rfidTableNumber,
      handNumber: rfidHandNumber,
      potSize: rfidPotSize,
      totalChipsExpected: Number(safeTournament.total_chips_in_play) || 0,
      boardCards,
      seats: tableSeats,
    });
  }, [safeFloor.tables, rfidSource, rfidTableNumber, rfidHandNumber, rfidPotSize, rfidBoardText, safeTournament.total_chips_in_play]);

  const compPreview = useMemo(
    () => computeTournamentCompAccrual({
      buyinAmount: Number(safeTournament.buyin_amount) || 0,
      houseFee: Number(safeTournament.buyin_fee) || 0,
      compPctOfFee,
      earlyBirdCheckedIn: compEarlyBird,
      finishedItm: compFinishedItm,
    }),
    [safeTournament.buyin_amount, safeTournament.buyin_fee, compPctOfFee, compEarlyBird, compFinishedItm]
  );

  const handleFloorWalkAction = async (item) => {
    if (!tournamentId || !item || wave7Busy) return;
    setWave7Busy(`fw-${item.id}`);
    try {
      let actionPayload;
      if (item.kind === 'tda_penalty') {
        actionPayload = { action: 'advance_player_penalty_hand', penalty_id: item.id, table_number: item.table_number };
      } else if (item.kind === 'chip_edit_approval') {
        actionPayload = { action: 'approve_chip_edit_queue', approval_id: item.id, table_number: item.table_number };
      } else if (item.kind === 'table_break') {
        actionPayload = { action: 'table_break_ready', table_number: item.table_number };
      } else {
        actionPayload = { action: 'resolve_floor_dispatch', ticket_id: item.id };
      }
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(actionPayload),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Floor-Walk Action Failed.') });
        return;
      }
      onToast?.({ type: 'success', text: `Completed ${item.action_label || 'Floor Action'} For Table ${item.table_number || '?'}.` });
      onRefresh?.();
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Executing Floor-Walk Action.' });
    } finally {
      setWave7Busy('');
    }
  };

  const handleDispatchLifecycleCadence = async () => {
    if (!tournamentId || wave7Busy) return;
    setWave7Busy('cadence');
    try {
      const localHour = new Date().getHours();
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'dispatch_lifecycle_cadence',
          stage_id: cadenceStageId,
          local_hour: localHour,
          recipients: asArray(safeWave7.lifecycle_recipients || safeFloor.entries),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Failed To Dispatch Lifecycle Cadence.') });
        return;
      }
      onToast?.({ type: 'success', text: `Dispatched ${cadencePlan.stage_label} To ${cadencePlan.eligible_count} Eligible Player(s).` });
      onRefresh?.();
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Dispatching Lifecycle Cadence.' });
    } finally {
      setWave7Busy('');
    }
  };

  const handleIngestRfidSnapshot = async () => {
    if (!tournamentId || wave7Busy) return;
    setWave7Busy('rfid');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ingest_rfid_snapshot',
          source: rfidPreview.source,
          table_number: rfidPreview.table_number,
          hand_number: rfidPreview.hand_number,
          pot_size: rfidPreview.pot_size,
          board_cards: rfidPreview.board_cards,
          seats: rfidPreview.seats,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'RFID Snapshot Ingest Failed.') });
        return;
      }
      onToast?.({
        type: 'success',
        text: `Ingested RFID Snapshot Table ${rfidPreview.table_number} Hand #${rfidPreview.hand_number} (${rfidPreview.seat_count} Seats).`,
      });
      onRefresh?.();
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Ingesting RFID Snapshot.' });
    } finally {
      setWave7Busy('');
    }
  };

  const handleRecordCompAccrual = async () => {
    if (!tournamentId || wave7Busy) return;
    const trimmedName = String(compPlayerName || '').trim();
    if (!trimmedName) {
      onToast?.({ type: 'error', text: 'Enter A Player Name Before Recording Comp Accrual.' });
      return;
    }
    setWave7Busy('comp');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'record_comp_accrual',
          player_name: trimmedName,
          buyin_amount: Number(safeTournament.buyin_amount) || 0,
          house_fee: Number(safeTournament.buyin_fee) || 0,
          comp_pct_of_fee: compPctOfFee,
          early_bird_checked_in: compEarlyBird,
          finished_itm: compFinishedItm,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Failed To Record Comp Accrual.') });
        return;
      }
      onToast?.({
        type: 'success',
        text: `Credited ${formatMoney(compPreview.total_comp_dollars)} Comps & ${compPreview.total_tier_points} Tier Points To ${trimmedName}.`,
      });
      setCompPlayerName('');
      onRefresh?.();
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Recording Comp Accrual.' });
    } finally {
      setWave7Busy('');
    }
  };

  return (
    <section
      aria-label="Wave 6 Live Floor Telemetry And Integrity Controls"
      className="w-full max-w-4xl mb-4 space-y-2.5"
    >
      {/* Top Row: Live Seat Availability Meter + Sub-250ms Realtime Channel + Offline Queue Pill */}
      <div
        className="rounded-xl p-3.5 grid grid-cols-1 md:grid-cols-3 gap-3"
        style={{ background: '#0D192E', border: '1px solid #445E77' }}
      >
        {/* Seat Availability & Alternate Wait-Time Meter */}
        <div
          className="rounded-lg p-2.5 space-y-1"
          style={{ background: '#0A1829', border: '1px solid #445E77' }}
          data-testid="wave6-seat-availability-meter"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-[#F2F7FF]" /> Seat Availability Meter
            </span>
            <span
              className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
              style={{
                background: seatMeter.status === 'alternate_queue' ? '#EF4444' : '#1054AE',
                color: '#F2F7FF',
              }}
            >
              {seatMeter.status === 'immediate_seating'
                ? 'Open Seats'
                : seatMeter.status === 'alternate_queue'
                  ? 'Alternates'
                  : 'At Capacity'}
            </span>
          </div>
          <p className="text-xs font-bold text-[#F2F7FF]">{seatMeter.label}</p>
          <p className="text-[11px] text-[#BDD0E2]">
            Seated {seatMeter.seated_players} / {seatMeter.total_seats_configured} · Est. Wait {seatMeter.est_wait_minutes}m
          </p>
        </div>

        {/* Sub-250ms Realtime Floor Channel */}
        <div
          className="rounded-lg p-2.5 space-y-1"
          style={{ background: '#0A1829', border: '1px solid #445E77' }}
          data-testid="wave6-realtime-channel-status"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-[#F2F7FF]" /> Realtime Floor Channel
            </span>
            <span
              className="px-2 py-0.5 rounded text-[10px] font-bold uppercase flex items-center gap-1"
              style={{
                background: realtimeChannel.connected ? '#1054AE' : '#EF4444',
                color: '#F2F7FF',
              }}
            >
              {realtimeChannel.connected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              {realtimeChannel.connected
                ? (realtimeChannel.latency_ms != null ? `${realtimeChannel.latency_ms}ms` : 'Sub-250ms')
                : 'Offline'}
            </span>
          </div>
          <p className="text-xs font-bold text-[#F2F7FF] truncate" title={realtimeChannel.channel}>
            {realtimeChannel.channel}
          </p>
          <p className="text-[11px] text-[#BDD0E2]">
            {realtimeChannel.connected ? 'Live Broadcast Sync Active' : 'Queued Locally Until Reconnect'}
          </p>
        </div>

        {/* Auto-Sync IndexedDB Offline Queue */}
        <div
          className="rounded-lg p-2.5 space-y-1.5"
          style={{ background: '#0A1829', border: '1px solid #445E77' }}
          data-testid="wave6-offline-sync-status"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-[#F2F7FF]" /> IndexedDB Offline Sync
            </span>
            <SatinButton
              size="sm"
              variant={syncBatch.ready_count > 0 ? 'primary' : 'secondary'}
              disabled={syncing || syncBatch.ready_count === 0 || !isOnline}
              onClick={() => replayMutations(syncBatch.ready_to_replay)}
              className="px-2 py-1 text-[11px]"
            >
              <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing...' : 'Sync Now'}
            </SatinButton>
          </div>
          <p className="text-xs font-bold text-[#F2F7FF]">
            {syncBatch.ready_count} Ready · {syncBatch.conflict_count} Conflict{syncBatch.conflict_count === 1 ? '' : 's'}
          </p>
          <p className="text-[11px] text-[#BDD0E2]">
            {lastSyncNote || (isOnline ? 'Auto-Replays Immediately On Reconnect' : 'Offline Mode Recording Locally')}
          </p>
        </div>
      </div>

      {/* Real-Time Integrity & Anti-Collusion Anomaly Detector Strip */}
      <div
        className="rounded-xl p-3 space-y-2"
        style={{
          background: '#0D192E',
          border: `1px solid ${integrityAudit.clean ? '#445E77' : '#EF4444'}`,
        }}
        data-testid="wave6-integrity-anomaly-strip"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            {integrityAudit.clean
              ? <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
              : <ShieldAlert className="w-4 h-4 text-[#EF4444]" />}
            <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              Real-Time Integrity &amp; Anti-Collusion Monitor
            </strong>
          </div>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{
              background: integrityAudit.clean ? '#1054AE' : '#EF4444',
              color: '#F2F7FF',
            }}
          >
            {integrityAudit.clean
              ? 'Clean · 0 Anomalies'
              : `${integrityAudit.anomaly_count} Alert${integrityAudit.anomaly_count === 1 ? '' : 's'} (${integrityAudit.high_severity_count} High)`}
          </span>
        </div>

        {!integrityAudit.clean && (
          <div className="space-y-1.5">
            {integrityAudit.alerts.map((alert, idx) => (
              <div
                key={`${alert.code || 'alert'}-${alert.player_id || idx}`}
                className="rounded-lg px-3 py-2 flex items-start justify-between gap-2 flex-wrap"
                style={{ background: '#0A1829', border: '1px solid #EF4444' }}
              >
                <div className="space-y-0.5">
                  <p className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                    {alert.title || 'Integrity Alert'}
                  </p>
                  <p className="text-xs text-[#BDD0E2]">{alert.detail}</p>
                </div>
                <span
                  className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
                  style={{
                    background: alert.severity === 'high' ? '#EF4444' : '#1054AE',
                    color: '#F2F7FF',
                  }}
                >
                  {alert.severity === 'high' ? 'High Severity' : 'Medium Severity'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* IndexedDB Conflict Resolver Strip (Shown Only When Conflicts Exist) */}
      {syncBatch.conflicts.length > 0 && (
        <div
          className="rounded-xl p-3 space-y-2"
          style={{ background: '#0D192E', border: '1px solid #EF4444' }}
          data-testid="wave6-offline-conflict-resolver"
        >
          <div className="flex items-center justify-between gap-2">
            <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
              Offline Queue Version Conflicts ({syncBatch.conflicts.length})
            </strong>
          </div>
          <div className="space-y-2">
            {syncBatch.conflicts.map((conflict) => {
              const busy = resolvingKey === conflict.idempotency_key || syncing;
              return (
                <div
                  key={conflict.idempotency_key || `${conflict.entity_id}-${conflict.client_version}`}
                  className="rounded-lg p-2.5 flex items-center justify-between gap-3 flex-wrap"
                  style={{ background: '#0A1829', border: '1px solid #445E77' }}
                >
                  <div>
                    <p className="text-xs font-bold text-[#F2F7FF]">
                      {conflict.action || 'Queued Mutation'} · {conflict.entity_id}
                    </p>
                    <p className="text-[11px] text-[#BDD0E2]">
                      Client Version {conflict.client_version} Vs. Server Version {conflict.server_version}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <SatinButton
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => handleKeepServerConflict(conflict)}
                    >
                      Keep Server
                    </SatinButton>
                    <SatinButton
                      size="sm"
                      variant="primary"
                      disabled={busy || !isOnline}
                      onClick={() => handleForceClientConflict(conflict)}
                    >
                      Force Client
                    </SatinButton>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Collapsible Floor-Walk & Wave 7 Suite Drawer */}
      <div
        className="rounded-xl p-3 space-y-3"
        style={{ background: '#0D192E', border: '1px solid #445E77' }}
        data-testid="wave7-floor-walk-suite"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <Smartphone className="w-4 h-4 text-[#F2F7FF]" />
            <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              Floor-Walk &amp; Wave 7 Suite
            </strong>
            <span
              className="px-2 py-0.5 rounded text-[10px] font-bold uppercase"
              style={{
                background: floorWalkQueue.urgent_count > 0 ? '#EF4444' : '#1054AE',
                color: '#F2F7FF',
              }}
            >
              {floorWalkQueue.total_items} Queued · {floorWalkQueue.urgent_count} Urgent
            </span>
          </div>
          <SatinButton
            size="sm"
            variant="secondary"
            onClick={() => setWave7Open((prev) => !prev)}
            data-testid="wave7-suite-toggle-btn"
          >
            {wave7Open ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            {wave7Open ? 'Hide Suite' : 'Open Suite'}
          </SatinButton>
        </div>

        {wave7Open && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            {/* 1. Phone-First Floor-Walk 1-Hand Queue */}
            <div
              className="rounded-lg p-3 space-y-2"
              style={{ background: '#0A1829', border: '1px solid #445E77' }}
              data-testid="wave7-floor-walk-queue"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5" /> Phone-First Floor-Walk Queue
                </span>
                <span className="text-[11px] text-[#BDD0E2]">{floorWalkQueue.total_items} Active</span>
              </div>
              {floorWalkQueue.items.length === 0 ? (
                <p className="text-xs text-[#BDD0E2]">No Active Floor Calls Or Penalties In Queue.</p>
              ) : (
                <div className="space-y-1.5 max-h-44 overflow-y-auto">
                  {floorWalkQueue.items.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-lg p-2 flex items-center justify-between gap-2 flex-wrap"
                      style={{
                        background: '#0D192E',
                        border: `1px solid ${item.urgency === 1 ? '#EF4444' : '#445E77'}`,
                      }}
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#F2F7FF] truncate">{item.title}</p>
                        <p className="text-[11px] text-[#BDD0E2] truncate">{item.subtitle}</p>
                      </div>
                      <SatinButton
                        size="sm"
                        variant={item.urgency === 1 ? 'primary' : 'secondary'}
                        disabled={wave7Busy === `fw-${item.id}`}
                        onClick={() => handleFloorWalkAction(item)}
                      >
                        {item.kind === 'tda_penalty' ? 'Advance Hand' : (item.action_label || 'Resolve Call')}
                      </SatinButton>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 2. Lifecycle SMS/Push Cadence */}
            <div
              className="rounded-lg p-3 space-y-2"
              style={{ background: '#0A1829', border: '1px solid #445E77' }}
              data-testid="wave7-lifecycle-cadence"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                  <Bell className="w-3.5 h-3.5" /> Lifecycle SMS/Push Cadence
                </span>
                <span className="text-[11px] text-[#BDD0E2]">
                  {cadencePlan.eligible_count} Eligible · {cadencePlan.suppressed_count} Suppressed
                </span>
              </div>
              <select
                aria-label="Lifecycle Cadence Stage"
                value={cadenceStageId}
                onChange={(e) => setCadenceStageId(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0D192E', border: '1px solid #445E77' }}
              >
                {LIFECYCLE_CADENCE_TEMPLATES.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>{tpl.label}</option>
                ))}
              </select>
              <SatinButton
                size="sm"
                variant="primary"
                disabled={wave7Busy === 'cadence' || !isOnline}
                onClick={handleDispatchLifecycleCadence}
                className="w-full"
              >
                {wave7Busy === 'cadence' ? 'Dispatching...' : 'Dispatch Lifecycle Cadence'}
              </SatinButton>
            </div>

            {/* 3. RFID Feature-Table Ingest */}
            <div
              className="rounded-lg p-3 space-y-2"
              style={{ background: '#0A1829', border: '1px solid #445E77' }}
              data-testid="wave7-rfid-ingest"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5" /> RFID Feature-Table Ingest
                </span>
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase"
                  style={{ background: rfidPreview.sanity_ok ? '#1054AE' : '#EF4444', color: '#F2F7FF' }}
                >
                  {rfidPreview.sanity_ok ? 'Chip Sanity OK' : 'Chip Drift Alert'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <select
                  aria-label="RFID Source"
                  value={rfidSource}
                  onChange={(e) => setRfidSource(e.target.value)}
                  className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                >
                  <option value="pokergfx">PokerGFX</option>
                  <option value="rfid_stream">RFID Stream</option>
                </select>
                <input
                  type="number"
                  min="1"
                  aria-label="Feature Table Number"
                  value={rfidTableNumber}
                  onChange={(e) => setRfidTableNumber(Math.max(1, Number(e.target.value) || 1))}
                  placeholder="Table"
                  className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                />
                <input
                  type="number"
                  min="1"
                  aria-label="Feature Hand Number"
                  value={rfidHandNumber}
                  onChange={(e) => setRfidHandNumber(Math.max(1, Number(e.target.value) || 1))}
                  placeholder="Hand #"
                  className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  min="0"
                  aria-label="Feature Pot Size"
                  value={rfidPotSize}
                  onChange={(e) => setRfidPotSize(Math.max(0, Number(e.target.value) || 0))}
                  placeholder="Pot Size"
                  className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                />
                <input
                  type="text"
                  aria-label="Board Cards"
                  value={rfidBoardText}
                  onChange={(e) => setRfidBoardText(e.target.value)}
                  placeholder="Board Cards (e.g. Ah Kd 7c)"
                  className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                />
              </div>
              <SatinButton
                size="sm"
                variant="primary"
                disabled={wave7Busy === 'rfid' || !isOnline}
                onClick={handleIngestRfidSnapshot}
                className="w-full"
              >
                {wave7Busy === 'rfid' ? 'Ingesting...' : `Ingest Table ${rfidPreview.table_number} Snapshot`}
              </SatinButton>
            </div>

            {/* 4. Tournament-To-Comp Wallet Accrual */}
            <div
              className="rounded-lg p-3 space-y-2"
              style={{ background: '#0A1829', border: '1px solid #445E77' }}
              data-testid="wave7-comp-accrual"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                  <Coins className="w-3.5 h-3.5" /> Tournament-To-Comp Accrual
                </span>
                <span className="text-[11px] font-bold text-[#F2F7FF]">
                  {formatMoney(compPreview.total_comp_dollars)} · {compPreview.total_tier_points} Pts
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="text"
                  aria-label="Player Name For Comp Accrual"
                  value={compPlayerName}
                  onChange={(e) => setCompPlayerName(e.target.value)}
                  placeholder="Player Name"
                  className="col-span-2 px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                />
                <input
                  type="number"
                  min="0"
                  max="100"
                  aria-label="Comp Percent Of Fee"
                  value={compPctOfFee}
                  onChange={(e) => setCompPctOfFee(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                  placeholder="Fee %"
                  className="px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0D192E', border: '1px solid #445E77' }}
                />
              </div>
              <div className="flex items-center gap-3 text-[11px] text-[#BDD0E2]">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={compEarlyBird}
                    onChange={(e) => setCompEarlyBird(e.target.checked)}
                  />
                  <span>Early Bird</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={compFinishedItm}
                    onChange={(e) => setCompFinishedItm(e.target.checked)}
                  />
                  <span>ITM Bonus</span>
                </label>
              </div>
              <SatinButton
                size="sm"
                variant="primary"
                disabled={wave7Busy === 'comp' || !isOnline}
                onClick={handleRecordCompAccrual}
                className="w-full"
              >
                {wave7Busy === 'comp' ? 'Recording...' : 'Record Comp Accrual'}
              </SatinButton>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 2. WAVE 6 REPORTS: BEST-STACK-FORWARD FORFEITURE & SATISFACTION PULSE
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave6ReportsIntegrityAndPulsePanel({
  tournamentId,
  reportData = null,
  radarEntries = [],
  onToast,
}) {
  const safeReport = asObject(reportData);
  const safeSummary = asObject(safeReport.summary);
  const safeTournament = asObject(safeReport.tournament);
  const safeOwnerPnl = asObject(safeReport.owner_pnl);

  const [minCashBonusDollars, setMinCashBonusDollars] = useState(
    () => Number(safeTournament.min_cash_bonus || safeReport.min_cash_bonus || 0) || 0
  );
  const [recordingBagId, setRecordingBagId] = useState('');
  const [recordedCodes, setRecordedCodes] = useState({});

  const liveBags = useMemo(() => {
    const explicit = asArray(safeReport.bagged_entries || safeReport.flight_bags || safeReport.bsf_bags);
    if (explicit.length > 0) return explicit;
    return asArray(radarEntries)
      .filter((e) => String(e?.status || '').toLowerCase() === 'bagged' || Boolean(e?.bag_id || e?.flight_label))
      .map((e, idx) => ({
        bag_id: e.bag_id || e.id || `bag-${idx + 1}`,
        player_id: e.player_id || null,
        player_name: e.player_name || 'Player',
        flight_label: e.flight_label || 'Day 1',
        chip_count: Number(e.current_chips ?? e.chip_count ?? e.bagged_chips ?? 0) || 0,
      }));
  }, [safeReport.bagged_entries, safeReport.flight_bags, safeReport.bsf_bags, radarEntries]);

  const bsfAudit = useMemo(
    () => evaluateBestStackForwardForfeiture({
      bags: liveBags,
      minCashBonusDollars,
    }),
    [liveBags, minCashBonusDollars]
  );

  const satisfactionPulse = useMemo(() => {
    const rawResponses = asArray(
      safeReport.satisfaction_responses || safeReport.player_satisfaction_pulse?.responses
    );
    if (rawResponses.length > 0) {
      return summarizePlayerSatisfactionPulse({ responses: rawResponses });
    }
    const pre = asObject(safeReport.player_satisfaction_pulse);
    if (Number(pre.response_count) > 0) {
      return {
        response_count: Number(pre.response_count) || 0,
        avg_overall: Number(pre.avg_overall) || 0,
        avg_structure: Number(pre.avg_structure) || 0,
        avg_dealers: Number(pre.avg_dealers) || 0,
        avg_room: Number(pre.avg_room) || 0,
        nps_score: Number(pre.nps_score) || 0,
      };
    }
    return summarizePlayerSatisfactionPulse({ responses: [] });
  }, [safeReport.satisfaction_responses, safeReport.player_satisfaction_pulse]);

  const ownerPnlSnapshot = useMemo(() => {
    const grossFees = Number(
      safeOwnerPnl.gross_fees ?? safeSummary.total_fees ?? safeSummary.house_fees ?? safeTournament.total_fees ?? 0
    ) || 0;
    const overlayCost = Number(
      safeOwnerPnl.overlay_cost ?? safeSummary.overlay ?? safeSummary.guarantee_overlay ?? 0
    ) || 0;
    const operatingCost = Number(
      safeOwnerPnl.operating_cost ?? safeSummary.operating_cost ?? 0
    ) || 0;
    const netPnl = safeOwnerPnl.net_pnl != null
      ? Number(safeOwnerPnl.net_pnl) || 0
      : grossFees - overlayCost - operatingCost;
    return {
      gross_fees: grossFees,
      overlay_cost: overlayCost,
      operating_cost: operatingCost,
      net_pnl: netPnl,
    };
  }, [safeOwnerPnl, safeSummary, safeTournament]);

  const handleRecordForfeiture = async (bag) => {
    if (!tournamentId || !bag || recordingBagId) return;
    const key = String(bag.bag_id || bag.forfeiture_receipt_code);
    setRecordingBagId(key);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'record_bsf_forfeiture',
          bags: liveBags,
          min_cash_bonus_dollars: minCashBonusDollars,
          bag_id: bag.bag_id,
          player_id: bag.player_id,
          player_name: bag.player_name,
          flight_label: bag.flight_label,
          chip_count: bag.chip_count,
          min_cash_bonus: bag.min_cash_bonus,
          forfeiture_receipt_code: bag.forfeiture_receipt_code,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Failed To Record Forfeiture.') });
        return;
      }
      setRecordedCodes((prev) => ({ ...prev, [bag.forfeiture_receipt_code]: true }));
      onToast?.({
        type: 'success',
        text: `Recorded Forfeiture ${bag.forfeiture_receipt_code} For ${bag.player_name}.`,
      });
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Recording Forfeiture.' });
    } finally {
      setRecordingBagId('');
    }
  };

  return (
    <section
      aria-label="Wave 6 Best-Stack-Forward Audit And Satisfaction Pulse"
      className="space-y-3"
    >
      {/* Best-Stack-Forward Forfeiture Audit Card */}
      <div
        className="rounded-xl p-4 space-y-3"
        style={{ background: '#0D192E', border: '1px solid #445E77' }}
        data-testid="wave6-bsf-forfeiture-card"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <FileCheck2 className="w-4 h-4 text-[#F2F7FF]" />
            <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              Best-Stack-Forward Forfeiture Audit
            </strong>
          </div>
          <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
            <span>Min-Cash Bonus ($)</span>
            <input
              type="number"
              min="0"
              step="10"
              value={minCashBonusDollars}
              onChange={(e) => setMinCashBonusDollars(Math.max(0, Number(e.target.value) || 0))}
              className="w-24 px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
              style={{ background: '#0A1829', border: '1px solid #445E77' }}
            />
          </label>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-lg p-2.5" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
            <p className="text-[11px] text-[#BDD0E2]">Unique Day 2 Players</p>
            <p className="text-base font-bold text-[#F2F7FF]">{bsfAudit.unique_day2_players}</p>
          </div>
          <div className="rounded-lg p-2.5" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
            <p className="text-[11px] text-[#BDD0E2]">Forfeited Bags</p>
            <p className="text-base font-bold text-[#F2F7FF]">{bsfAudit.forfeited_bag_count}</p>
          </div>
          <div className="rounded-lg p-2.5" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
            <p className="text-[11px] text-[#BDD0E2]">Total Min-Cash Bonus</p>
            <p className="text-base font-bold text-[#F2F7FF]">{formatMoney(bsfAudit.total_min_cash_bonus)}</p>
          </div>
        </div>

        {bsfAudit.forfeited_bags.length === 0 ? (
          <p className="text-xs text-[#BDD0E2]">
            No Duplicate Flight Bags Detected For Best-Stack-Forward Forfeiture.
          </p>
        ) : (
          <div className="space-y-2">
            {bsfAudit.forfeited_bags.map((bag) => {
              const isRecorded = Boolean(recordedCodes[bag.forfeiture_receipt_code]);
              const isBusy = recordingBagId === String(bag.bag_id || bag.forfeiture_receipt_code);
              return (
                <div
                  key={bag.forfeiture_receipt_code}
                  className="rounded-lg p-2.5 flex items-center justify-between gap-2 flex-wrap"
                  style={{ background: '#0A1829', border: '1px solid #445E77' }}
                >
                  <div>
                    <p className="text-xs font-bold text-[#F2F7FF]">
                      {bag.player_name} · {bag.flight_label} ({Number(bag.chip_count).toLocaleString('en-US')} Chips)
                    </p>
                    <p className="text-[11px] text-[#BDD0E2]">
                      Receipt {bag.forfeiture_receipt_code} · Bonus {formatMoney(bag.min_cash_bonus)} · Locked From Day 2 Redraw
                    </p>
                  </div>
                  <SatinButton
                    size="sm"
                    variant={isRecorded ? 'secondary' : 'primary'}
                    disabled={isRecorded || isBusy}
                    onClick={() => handleRecordForfeiture(bag)}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {isRecorded ? 'Recorded' : isBusy ? 'Recording...' : 'Record Forfeiture'}
                  </SatinButton>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Player Satisfaction Pulse Vs. Owner Net P&L Side-By-Side Scorecard */}
      <div
        className="grid grid-cols-1 md:grid-cols-2 gap-3"
        data-testid="wave6-pulse-vs-pnl-scorecard"
      >
        <div
          className="rounded-xl p-4 space-y-2.5"
          style={{ background: '#0D192E', border: '1px solid #445E77' }}
        >
          <div className="flex items-center justify-between gap-2">
            <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-[#F2F7FF]" /> Player Satisfaction Pulse
            </strong>
            <span
              className="px-2 py-0.5 rounded text-[11px] font-bold"
              style={{ background: '#1054AE', color: '#F2F7FF' }}
            >
              NPS {satisfactionPulse.nps_score}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Overall Score</p>
              <p className="text-sm font-bold text-[#F2F7FF]">{satisfactionPulse.avg_overall} / 5.0</p>
            </div>
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Responses</p>
              <p className="text-sm font-bold text-[#F2F7FF]">{satisfactionPulse.response_count}</p>
            </div>
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Structure / Dealers</p>
              <p className="text-xs font-bold text-[#F2F7FF]">
                {satisfactionPulse.avg_structure} / {satisfactionPulse.avg_dealers}
              </p>
            </div>
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Room Rating</p>
              <p className="text-xs font-bold text-[#F2F7FF]">{satisfactionPulse.avg_room} / 5.0</p>
            </div>
          </div>
        </div>

        <div
          className="rounded-xl p-4 space-y-2.5"
          style={{ background: '#0D192E', border: '1px solid #445E77' }}
        >
          <div className="flex items-center justify-between gap-2">
            <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
              <TrendingUp className="w-4 h-4 text-[#F2F7FF]" /> Owner Net P&amp;L
            </strong>
            <span
              className="px-2 py-0.5 rounded text-[11px] font-bold"
              style={{
                background: ownerPnlSnapshot.net_pnl < 0 ? '#EF4444' : '#1054AE',
                color: '#F2F7FF',
              }}
            >
              {formatMoney(ownerPnlSnapshot.net_pnl)}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Gross House Fees</p>
              <p className="text-sm font-bold text-[#F2F7FF]">{formatMoney(ownerPnlSnapshot.gross_fees)}</p>
            </div>
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Guarantee Overlay</p>
              <p className="text-sm font-bold text-[#F2F7FF]">{formatMoney(ownerPnlSnapshot.overlay_cost)}</p>
            </div>
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Operating Cost</p>
              <p className="text-xs font-bold text-[#F2F7FF]">{formatMoney(ownerPnlSnapshot.operating_cost)}</p>
            </div>
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Net Margin</p>
              <p className="text-xs font-bold text-[#F2F7FF]">{formatMoney(ownerPnlSnapshot.net_pnl)}</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 3. WAVE 6 RESULTS: 1-CLICK FESTIVAL COMPLIANCE & CPA AUDIT BINDER
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave6ResultsAuditBinderPanel({
  tournamentId,
  tournament = {},
  entries = [],
  venueName = 'Poker Room',
  onToast,
}) {
  const safeTournament = asObject(tournament);
  const safeEntries = asArray(entries);

  const manifest = useMemo(() => {
    const festivalEvents = asArray(safeTournament.festival_events);
    const events = festivalEvents.length > 0
      ? festivalEvents
      : [
          {
            id: tournamentId || safeTournament.id || 'event-1',
            name: safeTournament.name || 'Tournament Event',
            total_entries: Number(safeTournament.total_entries) || safeEntries.length,
            prize_pool: Number(safeTournament.prize_pool) || 0,
            tax_forms_count: Number(safeTournament.tax_forms_count) || safeEntries.filter((e) => Number(e?.payout_amount || 0) >= 5000).length,
            tda_rulings_count: Number(safeTournament.tda_rulings_count) || 0,
            cage_handoffs_count: Number(safeTournament.cage_handoffs_count) || 0,
            closeout_verified: String(safeTournament.status || '').toLowerCase() === 'completed',
          },
        ];

    return buildFestivalAuditBinderManifest({
      festivalName: safeTournament.series_name || safeTournament.name || 'Tournament Festival',
      venueName,
      events,
    });
  }, [tournamentId, safeTournament, safeEntries, venueName]);

  const handleExportBinder = () => {
    const safeId = String(tournamentId || 'event').replace(/[^a-zA-Z0-9_-]/g, '');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const payload = {
      ...manifest,
      tournament_id: tournamentId || null,
      exported_at: new Date().toISOString(),
    };
    downloadJsonFile(payload, `cpa_audit_binder_${safeId}_${stamp}.json`);
    onToast?.({
      type: 'success',
      text: `Exported CPA Audit Binder ${manifest.binder_id} (${manifest.event_count} Event${manifest.event_count === 1 ? '' : 's'}).`,
    });
  };

  return (
    <section
      aria-label="Wave 6 Festival Compliance And CPA Audit Binder"
      className="rounded-xl p-4 space-y-3 no-print"
      style={{ background: '#0D192E', border: '1px solid #445E77' }}
      data-testid="wave6-cpa-audit-binder-panel"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <FileCheck2 className="w-4 h-4 text-[#F2F7FF]" />
          <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Festival Compliance &amp; CPA Audit Binder
          </strong>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{ background: '#0A1829', border: '1px solid #445E77', color: '#F2F7FF' }}
          >
            {manifest.binder_id}
          </span>
        </div>
        <SatinButton
          size="sm"
          variant="primary"
          onClick={handleExportBinder}
          data-testid="wave6-export-cpa-binder-btn"
        >
          <Download className="w-3.5 h-3.5" /> Export CPA Audit Binder JSON
        </SatinButton>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="rounded-lg p-2.5" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
          <p className="text-[11px] text-[#BDD0E2]">Events / Entries</p>
          <p className="text-xs font-bold text-[#F2F7FF]">
            {manifest.event_count} · {manifest.total_entries}
          </p>
        </div>
        <div className="rounded-lg p-2.5" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
          <p className="text-[11px] text-[#BDD0E2]">Prize Pool</p>
          <p className="text-xs font-bold text-[#F2F7FF]">{formatMoney(manifest.total_prize_pool)}</p>
        </div>
        <div className="rounded-lg p-2.5" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
          <p className="text-[11px] text-[#BDD0E2]">Tax Forms / Rulings</p>
          <p className="text-xs font-bold text-[#F2F7FF]">
            {manifest.total_tax_forms} / {manifest.total_tda_rulings}
          </p>
        </div>
        <div className="rounded-lg p-2.5" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
          <p className="text-[11px] text-[#BDD0E2]">Integrity Digest</p>
          <p className="text-xs font-bold text-[#F2F7FF] truncate" title={manifest.integrity_sha_digest}>
            {manifest.integrity_sha_digest}
          </p>
        </div>
      </div>
    </section>
  );
}

const Wave8TdOperationsPanels = dynamic(
  () => import('./Wave8TdOperationsPanels'),
  { ssr: false }
);

export default function Wave6TdOperationsPanels({ wave8Telemetry = null, ...props }) {
  switch (props.mode) {
    case 'clock':
      return (
        <>
          <Wave6ClockLiveTelemetryBar {...props} />
          <Wave8TdOperationsPanels {...props} wave8Telemetry={wave8Telemetry} />
        </>
      );
    case 'reports':
      return (
        <>
          <Wave6ReportsIntegrityAndPulsePanel {...props} />
          <Wave8TdOperationsPanels {...props} wave8Telemetry={wave8Telemetry} />
        </>
      );
    case 'results':
      return (
        <>
          <Wave6ResultsAuditBinderPanel {...props} />
          <Wave8TdOperationsPanels {...props} wave8Telemetry={wave8Telemetry} />
        </>
      );
    default:
      return null;
  }
}
