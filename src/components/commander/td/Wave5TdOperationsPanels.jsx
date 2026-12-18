/**
 * Wave 5 TD Console Operations Panels:
 *  1. Wave5ClockCommandBar (td/[tournamentId]/clock.js):
 *     - Live Floor Dispatch Queue + TDA Rulings Log
 *     - TDA Penalty & Orbit-Ban Tracker
 *     - Mixed-Game Rotation Switcher
 *     - Offline-First IndexedDB Mutation Queue Status & Replay
 *     - TD Keyboard Hotkeys (Space/B/M/H/A/F) + SpeechSynthesis Pro Voice Announcements
 *     - Pre-Flight Hardware Readiness Scorecard
 *  2. Wave5TablesLogisticsPanel (td/[tournamentId]/tables.js):
 *     - Multi-Room Zone-Aware Table Break Planner
 *     - Alternate Seat-Hold Countdown Queue
 *     - Seating Conflict-Of-Interest Guard
 *     - Auto-Targeted Seat Move Alerts & Find My Seat Lookup
 *  3. Wave5DealNegotiationPanel (td/[tournamentId]/payouts.js):
 *     - Final-Table Deal / Chop Negotiation Table (Exact ICM vs Chip-Chop vs Hybrid + Left-To-Play + Savers)
 *     - Pre-Final-Table Action-Swap Form 5754 Registry
 *  4. Wave5ReportsOwnerPnlPanel (td/[tournamentId]/reports.js):
 *     - Cage Shift-Handoff Dual-Custody Ledger
 *     - Owner Event Net P&L & Table-Hour Yield Scorecard
 *     - Guarantee Overlay & Cash-Floor Surge Forecaster
 *  5. Wave5ResultsMediaExportPanel (td/[tournamentId]/results.js):
 *     - 1-Click Hendon Mob CSV / GPI JSON Official Results Exporter (Privacy Opt-Out Aware)
 *     - 1-Click Winner Press Release & Social Media Results Pack Generator
 *
 * Loaded lazily via next/dynamic({ ssr: false }) across TD pages.
 */
import { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  Bell,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Gavel,
  HardDrive,
  Keyboard,
  Megaphone,
  Monitor,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Shuffle,
  TrendingUp,
  UserCheck,
  Users,
  Volume2,
  WifiOff,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import {
  FLOOR_DISPATCH_CATEGORIES,
  buildFloorDispatchTicket,
  summarizeFloorDispatchQueue,
  TDA_PENALTY_TYPES,
  evaluatePlayerPenaltyState,
  evaluateAlternateSeatHoldQueue,
  planZoneAwareTableBreakOrder,
  WAVE5_MIXED_GAME_ROTATIONS,
  computeMixedGameRotationState,
  forecastGuaranteeOverlayAndFeeders,
  buildSeatMoveNotifications,
  findPlayerSeatAssignment,
  buildPreFinalTableActionSwaps,
  buildOfficialResultsExports,
  TD_KEYBOARD_SHORTCUTS,
  TD_VOICE_ANNOUNCEMENT_TEMPLATES,
  reconcileOfflineMutationQueue,
  reconcileCageShiftHandoff,
  predictCashFloorSurgeFromTournament,
  auditAndResolveSeatingConflicts,
  evaluateTournamentHardwareReadiness,
  buildFinalTableDealComparison,
  buildWinnerPressAndSocialPack,
  computeOwnerEventPnlScorecard,
} from '../../../lib/commander/tournamentOperationsWave5';

function downloadTextFile(content, mime, filename) {
  if (typeof window === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
  }, 1000);
}

function formatMoney(amount) {
  const n = Number(amount) || 0;
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function copyText(text, label, onToast) {
  if (typeof navigator === 'undefined' || !navigator.clipboard) {
    onToast?.({ type: 'error', text: 'Clipboard Unavailable In This Browser.' });
    return;
  }
  navigator.clipboard.writeText(String(text || ''))
    .then(() => onToast?.({ type: 'success', text: `Copied ${label} To Clipboard.` }))
    .catch(() => onToast?.({ type: 'error', text: `Could Not Copy ${label}.` }));
}

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 1. WAVE 5 CLOCK COMMAND BAR (pages/commander/td/[tournamentId]/clock.js)
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave5ClockCommandBar({
  tournamentId,
  tournament = {},
  floor = {},
  wave5Telemetry = null,
  isOnline = true,
  onToggleClock,
  onOpenBust,
  onOpenMoveSeat,
  onToggleHandForHand,
  onOpenAnnouncement,
  onToast,
}) {
  const [activeTab, setActiveTab] = useState(null);
  const [hotkeysEnabled, setHotkeysEnabled] = useState(false);

  // Floor Dispatch Queue & TDA Rulings
  const [tickets, setTickets] = useState([]);
  const [dispatchTable, setDispatchTable] = useState('1');
  const [dispatchCategory, setDispatchCategory] = useState('floor_call');
  const [dispatchNotes, setDispatchNotes] = useState('');
  const [rulingCode, setRulingCode] = useState('');
  const [rulingSummary, setRulingSummary] = useState('');
  const [dispatchSaving, setDispatchSaving] = useState(false);

  // TDA Penalty Tracker
  const [penalties, setPenalties] = useState([]);
  const [penPlayer, setPenPlayer] = useState('');
  const [penTable, setPenTable] = useState('1');
  const [penType, setPenType] = useState('1_orbit');
  const [penReason, setPenReason] = useState('');
  const [penaltySaving, setPenaltySaving] = useState(false);

  // Mixed-Game Rotation Switcher
  const [rotationKey, setRotationKey] = useState(
    String(tournament?.settings?.wave5_mixed_game?.rotation_key || tournament?.settings?.mixed_game_rotation || 'horse').toLowerCase()
  );
  const [rotationMode, setRotationMode] = useState(
    String(tournament?.settings?.wave5_mixed_game?.mode || 'hands')
  );
  const [handsPerGame, setHandsPerGame] = useState(
    Number(tournament?.settings?.wave5_mixed_game?.hands_per_game) || 8
  );
  const [currentHandNumber, setCurrentHandNumber] = useState(
    Number(tournament?.settings?.wave5_mixed_game?.current_hand_number) || 1
  );
  const [elapsedMins, setElapsedMins] = useState(0);
  const [dealerChoiceGame, setDealerChoiceGame] = useState(
    String(tournament?.settings?.wave5_mixed_game?.dealer_selected_game || 'Pot-Limit Omaha')
  );
  const [mixedSaving, setMixedSaving] = useState(false);

  // Offline Queue
  const [offlineQueue, setOfflineQueue] = useState([]);
  const [replaying, setReplaying] = useState(false);

  // Voice Announcements
  const [customVoiceText, setCustomVoiceText] = useState('');
  const [speakingId, setSpeakingId] = useState(null);

  // Tick timer for SLA & penalty elapsed times (hydration-safe)
  const [nowMs, setNowMs] = useState(0);
  useEffect(() => {
    setNowMs(Date.now());
    if (!activeTab) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 5000);
    return () => clearInterval(id);
  }, [activeTab]);

  // Hydrate Wave 5 telemetry & persisted tournament settings when loaded or updated
  useEffect(() => {
    const serverTickets = asArray(tournament?.settings?.wave5_floor_dispatch);
    const telemetryTickets = asArray(wave5Telemetry?.floor_dispatch_queue?.open_tickets);
    if (serverTickets.length > 0) {
      setTickets(serverTickets);
    } else if (telemetryTickets.length > 0) {
      setTickets(telemetryTickets);
    }
  }, [tournament?.settings?.wave5_floor_dispatch, wave5Telemetry?.floor_dispatch_queue?.open_tickets]);

  useEffect(() => {
    const serverPenalties = asArray(wave5Telemetry?.active_penalties);
    const settingsPenalties = asArray(tournament?.settings?.wave5_penalties);
    if (serverPenalties.length > 0) {
      setPenalties(serverPenalties);
    } else if (settingsPenalties.length > 0) {
      setPenalties(settingsPenalties);
    }
  }, [wave5Telemetry?.active_penalties, tournament?.settings?.wave5_penalties]);

  useEffect(() => {
    const cfg = asObject(tournament?.settings?.wave5_mixed_game);
    const rot = asObject(wave5Telemetry?.mixed_game_rotation);
    const nextKey = cfg.rotation_key || rot.rotation_key || tournament?.settings?.mixed_game_rotation;
    if (nextKey) setRotationKey(String(nextKey).toLowerCase());
    if (cfg.mode || rot.mode) setRotationMode(String(cfg.mode || rot.mode));
    if (Number(cfg.hands_per_game || rot.hands_per_game) > 0) {
      setHandsPerGame(Number(cfg.hands_per_game || rot.hands_per_game));
    }
    if (Number(cfg.current_hand_number || rot.current_hand_number) > 0) {
      setCurrentHandNumber(Number(cfg.current_hand_number || rot.current_hand_number));
    }
    if (cfg.dealer_selected_game) setDealerChoiceGame(String(cfg.dealer_selected_game));
  }, [tournament?.settings?.wave5_mixed_game, tournament?.settings?.mixed_game_rotation, wave5Telemetry?.mixed_game_rotation]);

  // Load offline queue from localStorage (IndexedDB fallback mirror)
  useEffect(() => {
    if (typeof window === 'undefined' || !tournamentId) return;
    try {
      const raw = localStorage.getItem(`commander_td_offline_queue_${tournamentId}`);
      const parsed = raw ? JSON.parse(raw) : [];
      setOfflineQueue(Array.isArray(parsed) ? parsed : []);
    } catch {
      setOfflineQueue([]);
    }
  }, [tournamentId, isOnline]);

  // Keyboard Hotkeys (Space/B/M/H/A/F)
  useEffect(() => {
    if (!hotkeysEnabled || typeof window === 'undefined') return undefined;
    const handleKeyDown = (e) => {
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.code === 'Space' ? 'Space' : String(e.key || '').toUpperCase();
      if (key === 'Space') {
        e.preventDefault();
        onToggleClock?.();
      } else if (key === 'B') {
        e.preventDefault();
        onOpenBust?.();
      } else if (key === 'M') {
        e.preventDefault();
        onOpenMoveSeat?.();
      } else if (key === 'H') {
        e.preventDefault();
        onToggleHandForHand?.();
      } else if (key === 'A') {
        e.preventDefault();
        onOpenAnnouncement?.();
      } else if (key === 'F') {
        e.preventDefault();
        setActiveTab((prev) => (prev === 'dispatch' ? null : 'dispatch'));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hotkeysEnabled, onToggleClock, onOpenBust, onOpenMoveSeat, onToggleHandForHand, onOpenAnnouncement]);

  const dispatchSummary = useMemo(
    () => summarizeFloorDispatchQueue(tickets, { nowMs }),
    [tickets, nowMs]
  );

  const evaluatedPenalties = useMemo(
    () => penalties.map((p) => ({
      ...p,
      state: evaluatePlayerPenaltyState({
        penaltyType: p.penalty_type,
        tableSeats: p.table_seats || 9,
        handsElapsed: p.hands_elapsed || 0,
        startedAtMs: p.started_at_ms,
        nowMs,
        priorPenaltyCount: p.prior_penalty_count || 0,
        reason: p.reason,
      }),
    })),
    [penalties, nowMs]
  );

  const activePenaltyCount = evaluatedPenalties.filter((p) => p.state.is_active).length;

  const mixedState = useMemo(
    () => computeMixedGameRotationState({
      rotationKey,
      mode: rotationMode,
      handsPerGame,
      minutesPerGame: 30,
      currentHandNumber,
      elapsedMinutes: elapsedMins,
      dealerSelectedGame: dealerChoiceGame,
    }),
    [rotationKey, rotationMode, handsPerGame, currentHandNumber, elapsedMins, dealerChoiceGame]
  );

  const offlineReconciled = useMemo(
    () => reconcileOfflineMutationQueue(offlineQueue),
    [offlineQueue]
  );

  const hardwareReadiness = useMemo(() => {
    const serverHw = asObject(wave5Telemetry?.hardware_readiness);
    if (Number(serverHw.total_devices) > 0) {
      return serverHw;
    }
    const tablets = asArray(floor?.tablets);
    const wallTvs = asArray(floor?.wall_tvs);
    const printers = asArray(floor?.printers);
    return evaluateTournamentHardwareReadiness({ tablets, wallTvs, printers });
  }, [wave5Telemetry?.hardware_readiness, floor?.tablets, floor?.wall_tvs, floor?.printers]);

  const handleAddDispatchTicket = async () => {
    if (!tournamentId || dispatchSaving) return;
    setDispatchSaving(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'floor_dispatch_ticket',
          table_number: Number(dispatchTable) || 1,
          category: dispatchCategory,
          requested_by: 'TD Console',
          notes: dispatchNotes.trim(),
          ruling_code: rulingCode.trim(),
          ruling_summary: rulingSummary.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Log Floor Dispatch Ticket.') });
        return;
      }
      const d = apiData(json);
      const savedTicket = d.ticket || buildFloorDispatchTicket({
        tableNumber: Number(dispatchTable) || 1,
        category: dispatchCategory,
        requestedBy: 'TD Console',
        notes: dispatchNotes,
        rulingCode,
        rulingSummary,
        nowMs: Date.now(),
      });
      if (Array.isArray(d.floor_dispatch_queue?.open_tickets)) {
        setTickets(d.floor_dispatch_queue.open_tickets);
      } else {
        setTickets((prev) => [savedTicket, ...prev]);
      }
      setDispatchNotes('');
      setRulingCode('');
      setRulingSummary('');
      onToast?.({ type: 'success', text: `Logged ${savedTicket.category_label || dispatchCategory} Ticket ${savedTicket.id} For Table ${savedTicket.table_number}.` });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Log Floor Dispatch Ticket.' });
    } finally {
      setDispatchSaving(false);
    }
  };

  const handleResolveTicket = async (id) => {
    if (!tournamentId || !id) return;
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'resolve_floor_dispatch',
          ticket_id: id,
          ...(rulingCode.trim() ? { ruling_code: rulingCode.trim() } : {}),
          ...(rulingSummary.trim() ? { ruling_summary: rulingSummary.trim() } : {}),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Resolve Floor Dispatch Ticket.') });
        return;
      }
      const d = apiData(json);
      if (Array.isArray(d.floor_dispatch_queue?.open_tickets)) {
        setTickets(d.floor_dispatch_queue.open_tickets);
      } else {
        setTickets((prev) => prev.map((t) => (
          t.id === id ? { ...t, status: 'resolved', resolved_at_ms: Date.now(), resolved_by: 'TD' } : t
        )));
      }
      onToast?.({ type: 'success', text: `Resolved Floor Dispatch Ticket ${id}.` });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Resolve Floor Dispatch Ticket.' });
    }
  };

  const handleAddPenalty = async () => {
    if (!penPlayer.trim()) {
      onToast?.({ type: 'error', text: 'Enter A Player Name To Record A Penalty.' });
      return;
    }
    if (!tournamentId || penaltySaving) return;
    setPenaltySaving(true);
    try {
      const prior = penalties.filter((p) => String(p.player_name || '').toLowerCase() === penPlayer.trim().toLowerCase()).length;
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'record_player_penalty',
          player_name: penPlayer.trim(),
          table_number: Number(penTable) || 1,
          penalty_type: penType,
          table_seats: Number(tournament?.settings?.table_max) || 9,
          hands_elapsed: 0,
          prior_penalty_count: prior,
          reason: penReason.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Record Player Penalty.') });
        return;
      }
      const d = apiData(json);
      if (Array.isArray(d.active_penalties)) {
        setPenalties(d.active_penalties);
      } else if (d.penalty) {
        setPenalties((prev) => [d.penalty, ...prev]);
      }
      setPenPlayer('');
      setPenReason('');
      onToast?.({ type: 'success', text: 'TDA Penalty Recorded And Synced.' });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Record Player Penalty.' });
    } finally {
      setPenaltySaving(false);
    }
  };

  const handleAdvancePenaltyHand = async (id) => {
    const target = penalties.find((p) => p.id === id);
    if (!target || !tournamentId) return;
    const nextHands = (Number(target.hands_elapsed) || 0) + 1;
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'record_player_penalty',
          penalty_id: target.id,
          player_id: target.player_id || null,
          player_name: target.player_name,
          table_number: target.table_number ?? 1,
          penalty_type: target.penalty_type,
          table_seats: target.table_seats || Number(tournament?.settings?.table_max) || 9,
          hands_elapsed: nextHands,
          started_at_ms: target.started_at_ms,
          prior_penalty_count: target.prior_penalty_count || 0,
          reason: target.reason || '',
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Update Penalty Hand Count.') });
        return;
      }
      const d = apiData(json);
      if (Array.isArray(d.active_penalties)) {
        setPenalties(d.active_penalties);
      } else {
        setPenalties((prev) => prev.map((p) => (
          p.id === id ? { ...p, hands_elapsed: nextHands } : p
        )));
      }
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Update Penalty Hand Count.' });
    }
  };

  const handleSyncMixedGame = async (nextHand) => {
    if (!tournamentId || mixedSaving) return;
    const resolvedHand = Math.max(1, Number(nextHand) || 1);
    setMixedSaving(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'advance_mixed_game',
          rotation_key: rotationKey,
          mode: rotationMode,
          hands_per_game: handsPerGame,
          current_hand_number: resolvedHand,
          dealer_selected_game: dealerChoiceGame,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Update Mixed-Game Rotation.') });
        return;
      }
      setCurrentHandNumber(resolvedHand);
      onToast?.({ type: 'success', text: `Mixed-Game Rotation Synced (Hand #${resolvedHand}).` });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Update Mixed-Game Rotation.' });
    } finally {
      setMixedSaving(false);
    }
  };

  const handleSpeakAnnouncement = useCallback((id, text) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      onToast?.({ type: 'error', text: 'Browser Speech Synthesis Is Not Available.' });
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(String(text || ''));
      utter.rate = 0.96;
      utter.pitch = 1.0;
      setSpeakingId(id);
      utter.onend = () => setSpeakingId(null);
      utter.onerror = () => setSpeakingId(null);
      window.speechSynthesis.speak(utter);
    } catch {
      setSpeakingId(null);
      onToast?.({ type: 'error', text: 'Could Not Play Voice Announcement.' });
    }
  }, [onToast]);

  const handleReplayOfflineQueue = async () => {
    if (replaying || !tournamentId || offlineQueue.length === 0) return;
    setReplaying(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'replay_offline_queue',
          queue: offlineQueue,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Replay Offline Queue. Local Queue Preserved.') });
        return;
      }
      const d = apiData(json);
      const result = d.offline_replay || reconcileOfflineMutationQueue(offlineQueue);
      const remainingConflicts = asArray(result.conflicts);
      if (typeof window !== 'undefined') {
        localStorage.setItem(`commander_td_offline_queue_${tournamentId}`, JSON.stringify(remainingConflicts));
      }
      setOfflineQueue(remainingConflicts);
      onToast?.({
        type: 'success',
        text: `Replayed ${asArray(result.replay_batch).length} Queued Mutation(s), Deduplicated ${Number(result.deduplicated_count) || 0}, ${Number(result.conflict_count) || 0} Conflict(s) Remaining.`,
      });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Replay Offline Queue. Local Queue Preserved.' });
    } finally {
      setReplaying(false);
    }
  };

  const toggleTab = (key) => setActiveTab((prev) => (prev === key ? null : key));

  return (
    <section
      aria-label="Wave 5 TD Command Bar"
      className="w-full max-w-lg mb-4 rounded-xl p-3 space-y-2.5"
      style={{ background: '#0D192E', border: '1px solid #1E3A5F' }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Gavel className="w-4 h-4 text-[#F2F7FF]" />
          <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            TD Operations Command Bar
          </span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{
              background: '#0D192E',
              border: `1px solid ${hardwareReadiness.total_devices === 0 ? '#1E3A5F' : (hardwareReadiness.overall_ready ? '#1054AE' : '#EF4444')}`,
              color: '#F2F7FF',
            }}
          >
            {hardwareReadiness.total_devices > 0 ? `Hardware ${hardwareReadiness.readiness_score_pct}%` : 'No Hardware Telemetry'}
          </span>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{
              background: '#0D192E',
              border: `1px solid ${offlineReconciled.replay_batch.length > 0 ? '#1054AE' : '#1E3A5F'}`,
              color: '#F2F7FF',
            }}
          >
            Queue {offlineReconciled.replay_batch.length}
          </span>
        </div>
      </div>

      {/* Focused Pill Navigation */}
      <div className="flex flex-wrap gap-1.5">
        <SatinButton className="text-xs" size="sm" variant={activeTab === 'dispatch' ? 'primary' : 'secondary'} aria-pressed={activeTab === 'dispatch'} onClick={() => toggleTab('dispatch')}>
          <Bell className="w-3.5 h-3.5" /> Floor Dispatch ({dispatchSummary.open_count})
        </SatinButton>
        <SatinButton className="text-xs" size="sm" variant={activeTab === 'penalties' ? 'primary' : 'secondary'} aria-pressed={activeTab === 'penalties'} onClick={() => toggleTab('penalties')}>
          <ShieldAlert className="w-3.5 h-3.5" /> TDA Penalties ({activePenaltyCount})
        </SatinButton>
        <SatinButton className="text-xs" size="sm" variant={activeTab === 'mixed' ? 'primary' : 'secondary'} aria-pressed={activeTab === 'mixed'} onClick={() => toggleTab('mixed')}>
          <Shuffle className="w-3.5 h-3.5" /> Mixed Rotation
        </SatinButton>
        <SatinButton className="text-xs" size="sm" variant={activeTab === 'voice' ? 'primary' : 'secondary'} aria-pressed={activeTab === 'voice'} onClick={() => toggleTab('voice')}>
          <Volume2 className="w-3.5 h-3.5" /> Voice &amp; Hotkeys
        </SatinButton>
        <SatinButton className="text-xs" size="sm" variant={activeTab === 'offline' ? 'primary' : 'secondary'} aria-pressed={activeTab === 'offline'} onClick={() => toggleTab('offline')}>
          <HardDrive className="w-3.5 h-3.5" /> Offline &amp; Hardware
        </SatinButton>
      </div>

      {/* TAB 1: Floor Dispatch & TDA Rulings */}
      {activeTab === 'dispatch' && (
        <div className="pt-2 border-t border-[#1E3A5F] space-y-2.5">
          <div className="flex items-center justify-between text-xs text-[#A9BDD1]">
            <span>{dispatchSummary.shift_handover_digest}</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <input
              type="number"
              min="1"
              value={dispatchTable}
              onChange={(e) => setDispatchTable(e.target.value)}
              placeholder="Table #"
              aria-label="Dispatch Table Number"
              className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
            <select
              value={dispatchCategory}
              onChange={(e) => setDispatchCategory(e.target.value)}
              aria-label="Dispatch Category"
              className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            >
              {FLOOR_DISPATCH_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
            <input
              type="text"
              value={rulingCode}
              onChange={(e) => setRulingCode(e.target.value)}
              placeholder="TDA Rule Code"
              aria-label="TDA Rule Code"
              className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="text"
              value={dispatchNotes}
              onChange={(e) => setDispatchNotes(e.target.value)}
              placeholder="Floor Call Notes"
              aria-label="Floor Call Notes"
              className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
            <input
              type="text"
              value={rulingSummary}
              onChange={(e) => setRulingSummary(e.target.value)}
              placeholder="TDA Ruling Summary"
              aria-label="TDA Ruling Summary"
              className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
          </div>
          <div className="flex justify-end">
            <SatinButton className="text-xs" size="sm" variant="primary" disabled={dispatchSaving} onClick={handleAddDispatchTicket}>
              <Plus className="w-3.5 h-3.5" /> {dispatchSaving ? 'Logging...' : 'Log Ticket'}
            </SatinButton>
          </div>
          {dispatchSummary.open_tickets.length > 0 && (
            <div className="space-y-1.5">
              {dispatchSummary.open_tickets.map((t) => (
                <div
                  key={t.id}
                  className="p-2 rounded-lg bg-[#0A1829] border flex items-center justify-between gap-2"
                  style={{ borderColor: t.overdue ? '#EF4444' : '#1E3A5F' }}
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-[#F2F7FF]">
                      Table {t.table_number} · {t.category_label} {t.ruling_code ? `(${t.ruling_code})` : ''}
                    </p>
                    <p className="text-[11px] text-[#A9BDD1] truncate">
                      {t.notes || t.ruling_summary || 'Active Floor Call'} · {t.elapsed_seconds}s Elapsed
                    </p>
                  </div>
                  <SatinButton className="text-xs" size="sm" variant="secondary" onClick={() => handleResolveTicket(t.id)}>
                    Resolve
                  </SatinButton>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: TDA Penalty & Orbit-Ban Tracker */}
      {activeTab === 'penalties' && (
        <div className="pt-2 border-t border-[#1E3A5F] space-y-2.5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <input
              type="text"
              value={penPlayer}
              onChange={(e) => setPenPlayer(e.target.value)}
              placeholder="Player Name"
              aria-label="Penalty Player Name"
              className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
            <input
              type="number"
              min="1"
              value={penTable}
              onChange={(e) => setPenTable(e.target.value)}
              placeholder="Table #"
              aria-label="Penalty Table Number"
              className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
            <select
              value={penType}
              onChange={(e) => setPenType(e.target.value)}
              aria-label="Penalty Type"
              className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            >
              {TDA_PENALTY_TYPES.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
            <SatinButton className="text-xs" size="sm" variant="primary" disabled={penaltySaving} onClick={handleAddPenalty}>
              {penaltySaving ? 'Saving...' : 'Issue Penalty'}
            </SatinButton>
          </div>
          <input
            type="text"
            value={penReason}
            onChange={(e) => setPenReason(e.target.value)}
            placeholder="Reason (Example: Exposed Cards Or Etiquette Breach)"
            aria-label="Penalty Reason"
            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
          />
          {evaluatedPenalties.length === 0 ? (
            <p className="text-xs text-[#A9BDD1]">No Active TDA Penalties Recorded For This Tournament.</p>
          ) : (
            <div className="space-y-1.5">
              {evaluatedPenalties.map((p) => (
                <div key={p.id} className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-[#F2F7FF]">
                      {p.player_name} (Table {p.table_number}) {p.state.repeat_offender_flag ? '· Repeat Offender' : ''}
                    </p>
                    <p className="text-[11px] text-[#A9BDD1]">{p.state.sitting_out_banner}</p>
                  </div>
                  {p.state.mode === 'hands' && p.state.is_active && (
                    <SatinButton className="text-xs" size="sm" variant="secondary" onClick={() => handleAdvancePenaltyHand(p.id)}>
                      +1 Hand Dealt
                    </SatinButton>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Mixed-Game Rotation Switcher */}
      {activeTab === 'mixed' && (
        <div className="pt-2 border-t border-[#1E3A5F] space-y-2.5">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <select
              value={rotationKey}
              onChange={(e) => setRotationKey(e.target.value)}
              aria-label="Mixed Game Rotation Preset"
              className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            >
              {Object.keys(WAVE5_MIXED_GAME_ROTATIONS).map((k) => (
                <option key={k} value={k}>{k.replace(/_/g, ' ').toUpperCase()}</option>
              ))}
            </select>
            <select
              value={rotationMode}
              onChange={(e) => setRotationMode(e.target.value)}
              aria-label="Rotation Mode"
              className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            >
              <option value="hands">By Orbit / Hands</option>
              <option value="minutes">By Minutes</option>
            </select>
            {rotationKey === 'dealers_choice' ? (
              <input
                type="text"
                value={dealerChoiceGame}
                onChange={(e) => setDealerChoiceGame(e.target.value)}
                aria-label="Dealer Choice Game"
                className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            ) : (
              <input
                type="number"
                min="1"
                value={rotationMode === 'hands' ? handsPerGame : elapsedMins}
                onChange={(e) => (
                  rotationMode === 'hands'
                    ? setHandsPerGame(Math.max(1, Number(e.target.value) || 8))
                    : setElapsedMins(Math.max(0, Number(e.target.value) || 0))
                )}
                aria-label={rotationMode === 'hands' ? 'Hands Per Game' : 'Elapsed Minutes'}
                className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            )}
          </div>
          <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2 flex-wrap">
            <div>
              <p className="text-xs font-bold text-[#F2F7FF]">{mixedState.active_game}</p>
              <p className="text-[11px] text-[#A9BDD1]">{mixedState.orbit_label}</p>
            </div>
            <div className="flex items-center gap-1.5">
              <SatinButton className="text-xs" size="sm" variant="secondary" disabled={mixedSaving} onClick={() => handleSyncMixedGame(Math.max(1, currentHandNumber - 1))}>
                Prev Hand
              </SatinButton>
              <SatinButton className="text-xs" size="sm" variant="primary" disabled={mixedSaving} onClick={() => handleSyncMixedGame(currentHandNumber + 1)}>
                Next Hand
              </SatinButton>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: TD Keyboard Hotkeys & Pro Voice Announcements */}
      {activeTab === 'voice' && (
        <div className="pt-2 border-t border-[#1E3A5F] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#F2F7FF]">
              <Keyboard className="w-3.5 h-3.5" /> TD Keyboard Hotkeys
            </div>
            <SatinButton className="text-xs"
              size="sm"
              variant={hotkeysEnabled ? 'primary' : 'secondary'}
              onClick={() => setHotkeysEnabled((v) => !v)}
            >
              {hotkeysEnabled ? 'Hotkeys Active' : 'Enable Hotkeys'}
            </SatinButton>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
            {TD_KEYBOARD_SHORTCUTS.map((sc) => (
              <div key={sc.key} className="px-2 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] flex items-center gap-1.5 text-[11px]">
                <kbd className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#445E77] font-mono font-bold text-[#F2F7FF]">
                  {sc.key}
                </kbd>
                <span className="text-[#A9BDD1] truncate">{sc.label}</span>
              </div>
            ))}
          </div>

          <div className="pt-2 border-t border-[#1E3A5F]/60 space-y-2">
            <div className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
              <Megaphone className="w-3.5 h-3.5" /> Pro Voice Announcements
            </div>
            <div className="flex flex-wrap gap-1.5">
              {TD_VOICE_ANNOUNCEMENT_TEMPLATES.map((tpl) => (
                <SatinButton className="text-xs"
                  key={tpl.id}
                  size="sm"
                  variant={speakingId === tpl.id ? 'primary' : 'secondary'}
                  onClick={() => handleSpeakAnnouncement(tpl.id, tpl.text)}
                >
                  <Volume2 className="w-3 h-3" /> {tpl.label}
                </SatinButton>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={customVoiceText}
                onChange={(e) => setCustomVoiceText(e.target.value)}
                placeholder="Type Custom PA Voice Announcement..."
                aria-label="Custom Voice Announcement"
                className="min-w-0 flex-1 px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <SatinButton className="text-xs"
                size="sm"
                variant="primary"
                disabled={!customVoiceText.trim()}
                onClick={() => handleSpeakAnnouncement('custom', customVoiceText.trim())}
              >
                Speak Announcement
              </SatinButton>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: Offline Queue & Pre-Flight Hardware Readiness */}
      {activeTab === 'offline' && (
        <div className="pt-2 border-t border-[#1E3A5F] space-y-2.5">
          <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2 flex-wrap">
            <div>
              <p className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <WifiOff className="w-3.5 h-3.5" /> Offline Mutation Queue Reconciler
              </p>
              <p className="text-[11px] text-[#A9BDD1]">
                {offlineReconciled.replay_batch.length} Ready · {offlineReconciled.deduplicated_count} Deduplicated · {offlineReconciled.conflict_count} Conflicts
              </p>
            </div>
            <SatinButton className="text-xs"
              size="sm"
              variant="primary"
              disabled={replaying || offlineQueue.length === 0}
              onClick={handleReplayOfflineQueue}
            >
              <RefreshCw className="w-3.5 h-3.5" /> Replay Offline Queue
            </SatinButton>
          </div>

          <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <Monitor className="w-3.5 h-3.5" /> Pre-Flight Hardware Readiness Scorecard
              </span>
              {hardwareReadiness.total_devices > 0 && (
                <span
                  className="px-2 py-0.5 rounded text-[11px] font-bold"
                  style={{
                    background: '#0D192E',
                    border: `1px solid ${hardwareReadiness.overall_ready ? '#1054AE' : '#EF4444'}`,
                    color: '#F2F7FF',
                  }}
                >
                  {hardwareReadiness.overall_ready ? 'All Systems Ready' : 'Attention Required'} ({hardwareReadiness.readiness_score_pct}%)
                </span>
              )}
            </div>
            {hardwareReadiness.total_devices === 0 ? (
              <p className="text-[11px] text-[#A9BDD1]">
                No Hardware Telemetry Reported Yet
              </p>
            ) : (
              <p className="text-[11px] text-[#A9BDD1]">
                {hardwareReadiness.total_devices} Monitored Devices · {asArray(hardwareReadiness.offline_tablets).length} Offline Tablets · {asArray(hardwareReadiness.low_battery_tablets).length} Low Battery · {asArray(hardwareReadiness.offline_tvs).length} Offline TVs · {asArray(hardwareReadiness.printer_alerts).length} Printer Alerts
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 2. WAVE 5 TABLES LOGISTICS PANEL (pages/commander/td/[tournamentId]/tables.js)
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave5TablesLogisticsPanel({
  tournamentId,
  tournament = {},
  tables = [],
  alternates = [],
  wave5TablesData = null,
  onToast,
}) {
  const [expanded, setExpanded] = useState(false);
  const [seatQuery, setSeatQuery] = useState('');
  const [holdSeconds, setHoldSeconds] = useState(
    Number(tournament?.settings?.wave5_alternate_hold_seconds) || 180
  );
  const [conflictInputA, setConflictInputA] = useState('');
  const [conflictInputB, setConflictInputB] = useState('');
  const [conflictPairs, setConflictPairs] = useState(
    () => asArray(tournament?.settings?.wave5_seating_conflicts)
  );
  const [overflowCutoff, setOverflowCutoff] = useState(
    Number(tournament?.settings?.wave5_overflow_cutoff) || 10
  );
  const [savingLogistics, setSavingLogistics] = useState(false);

  const safeTables = asArray(tables);

  useEffect(() => {
    const tSettings = asObject(tournament?.settings || wave5TablesData?.tournament?.settings);
    if (Array.isArray(tSettings.wave5_seating_conflicts)) {
      setConflictPairs(tSettings.wave5_seating_conflicts);
    }
    if (Number(tSettings.wave5_overflow_cutoff) >= 2) {
      setOverflowCutoff(Number(tSettings.wave5_overflow_cutoff));
    }
    if (Number(tSettings.wave5_alternate_hold_seconds) >= 30) {
      setHoldSeconds(Number(tSettings.wave5_alternate_hold_seconds));
    }
  }, [tournament?.settings, wave5TablesData?.tournament?.settings]);

  const persistTablesSettings = async (patch, successText) => {
    if (!tournamentId || savingLogistics) return;
    setSavingLogistics(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'wave5_settings_patch',
          patch,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Save Tables Logistics Settings.') });
        return;
      }
      if (successText) onToast?.({ type: 'success', text: successText });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Save Tables Logistics Settings.' });
    } finally {
      setSavingLogistics(false);
    }
  };

  const seatAssignments = useMemo(() => {
    const out = [];
    asArray(tables).forEach((tbl) => {
      const tNum = Number(tbl?.table_number) || 0;
      const zoneName = tNum >= overflowCutoff ? 'Ballroom Overflow' : 'Main Poker Room';
      asArray(tbl?.players).forEach((p) => {
        if (!p) return;
        out.push({
          player_id: String(p.player_id || p.id || `${tNum}-${p.seat_number}`),
          player_name: p.player_name || 'Player',
          table_number: tNum,
          seat_number: Number(p.seat_number) || 0,
          zone_name: zoneName,
          chip_count: Number(p.current_chips ?? p.chip_count ?? 0),
        });
      });
    });
    return out;
  }, [tables, overflowCutoff]);

  const zonePlan = useMemo(() => {
    const zones = [
      { id: 'overflow', name: 'Ballroom Overflow', break_priority: 1, release_deadline: 'Level 8' },
      { id: 'main', name: 'Main Poker Room', break_priority: 2, release_deadline: null },
    ];
    const mappedTables = asArray(tables).map((t) => ({
      table_number: Number(t.table_number) || 0,
      zone_id: (Number(t.table_number) || 0) >= overflowCutoff ? 'overflow' : 'main',
      active_players: asArray(t.players).length || Number(t.active_players) || 0,
      max_seats: Number(t.max_seats) || Number(tournament?.settings?.table_max) || 9,
    }));
    return planZoneAwareTableBreakOrder(zones, mappedTables);
  }, [tables, overflowCutoff, tournament?.settings?.table_max]);

  const alternateQueue = useMemo(
    () => evaluateAlternateSeatHoldQueue(asArray(alternates), { holdSeconds, openSeats: Math.max(1, asArray(tables).length) }),
    [alternates, holdSeconds, tables]
  );

  const conflictAudit = useMemo(
    () => auditAndResolveSeatingConflicts(seatAssignments, conflictPairs, { totalOpenTables: Math.max(1, asArray(tables).length) }),
    [seatAssignments, conflictPairs, tables]
  );

  const seatMatches = useMemo(
    () => findPlayerSeatAssignment(seatAssignments, seatQuery),
    [seatAssignments, seatQuery]
  );

  const seatMovePreview = useMemo(
    () => buildSeatMoveNotifications(seatAssignments, conflictAudit.updated_seats, {
      eventLabel: tournament?.name || 'Tournament',
    }),
    [seatAssignments, conflictAudit.updated_seats, tournament?.name]
  );

  const handleAddConflictPair = async () => {
    if (!conflictInputA.trim() || !conflictInputB.trim()) return;
    const nextPairs = [...conflictPairs, [conflictInputA.trim(), conflictInputB.trim()]];
    setConflictPairs(nextPairs);
    setConflictInputA('');
    setConflictInputB('');
    await persistTablesSettings(
      {
        wave5_seating_conflicts: nextPairs,
        wave5_overflow_cutoff: overflowCutoff,
        wave5_alternate_hold_seconds: holdSeconds,
      },
      'Saved Mutual Separation Pair To Conflict Guard.'
    );
  };

  const handleSaveZoneSettings = async () => {
    await persistTablesSettings(
      {
        wave5_seating_conflicts: conflictPairs,
        wave5_overflow_cutoff: overflowCutoff,
        wave5_alternate_hold_seconds: holdSeconds,
      },
      'Saved Zone Break & Alternate Hold Settings.'
    );
  };

  return (
    <section
      aria-label="Wave 5 Floor Logistics And Fairness Suite"
      className="rounded-xl p-3.5 my-3 space-y-3"
      style={{ background: '#0D192E', border: '1px solid #1E3A5F' }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Building2 className="w-4 h-4 text-[#F2F7FF]" />
          <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Zone-Aware Break Planner &amp; Seating Integrity Suite
          </strong>
          {zonePlan.next_table_to_break && (
            <span
              className="px-2 py-0.5 rounded text-[11px] font-bold"
              style={{ background: '#0D192E', border: '1px solid #1E3A5F', color: '#F2F7FF' }}
            >
              Next Break: Table {zonePlan.next_table_to_break.table_number} ({zonePlan.next_table_to_break.zone_name})
            </span>
          )}
        </div>
        <SatinButton className="text-xs" size="sm" variant="secondary" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? <><ChevronUp className="w-3.5 h-3.5" /> Hide Logistics</> : <><ChevronDown className="w-3.5 h-3.5" /> Expand Logistics</>}
        </SatinButton>
      </div>

      {/* Find My Seat Quick Lookup */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-[#A9BDD1] absolute left-2.5 top-2.5" />
          <input
            type="text"
            value={seatQuery}
            onChange={(e) => setSeatQuery(e.target.value)}
            placeholder="Find My Seat Lookup (Player Name Or Seat Code)..."
            aria-label="Find My Seat Lookup"
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
          />
        </div>
        <span
          className="px-2.5 py-1.5 rounded-lg text-xs font-bold"
          style={{ background: '#0D192E', border: '1px solid #1E3A5F', color: '#F2F7FF' }}
        >
          {seatAssignments.length} Seated
        </span>
      </div>

      {seatMatches.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          {seatMatches.slice(0, 6).map((m) => (
            <div key={`${m.player_id}-${m.table_number}-${m.seat_number}`} className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between text-xs">
              <span className="font-bold text-[#F2F7FF] truncate">{m.player_name}</span>
              <span className="text-[#A9BDD1] font-mono">T{m.table_number} · S{m.seat_number} ({m.zone_name})</span>
            </div>
          ))}
        </div>
      )}

      {expanded && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#1E3A5F]">
          {/* Multi-Room Zone Heat Map */}
          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#F2F7FF]">Multi-Room Zone Break Priority</span>
              <label className="text-[11px] text-[#A9BDD1] flex items-center gap-1">
                Overflow Table &ge;
                <input
                  type="number"
                  min="2"
                  value={overflowCutoff}
                  onChange={(e) => setOverflowCutoff(Math.max(2, Number(e.target.value) || 10))}
                  className="w-12 px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
              </label>
            </div>
            {zonePlan.zone_heat_map.map((z) => (
              <div key={z.zone_id} className="p-2 rounded bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between text-xs">
                <div>
                  <p className="font-bold text-[#F2F7FF]">{z.zone_name} (Priority {z.break_priority})</p>
                  <p className="text-[11px] text-[#A9BDD1]">{z.active_tables} Tables · {z.active_players}/{z.total_capacity} Seats ({z.occupancy_pct}%)</p>
                </div>
                <span
                  className="px-2 py-0.5 rounded text-[11px] font-bold"
                  style={{
                    background: '#0D192E',
                    border: `1px solid ${z.ready_to_release ? '#1054AE' : '#1E3A5F'}`,
                    color: '#F2F7FF',
                  }}
                >
                  {z.ready_to_release ? 'Ready To Release' : 'Active'}
                </span>
              </div>
            ))}
          </div>

          {/* Alternate Seat-Hold Countdown Queue */}
          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#F2F7FF]">Alternate Seat-Hold Queue</span>
              <label className="text-[11px] text-[#A9BDD1] flex items-center gap-1">
                Hold (Sec)
                <input
                  type="number"
                  min="30"
                  max="900"
                  value={holdSeconds}
                  onChange={(e) => setHoldSeconds(Number(e.target.value) || 180)}
                  className="w-16 px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
              </label>
            </div>
            <p className="text-[11px] text-[#A9BDD1]">
              {alternateQueue.active_holds.length} Active Holds · {alternateQueue.expired_holds.length} Expired · {alternateQueue.waiting_count} Waiting
            </p>
            {alternateQueue.lobby_banner_items.length === 0 ? (
              <p className="text-xs text-[#A9BDD1]">No Active Alternate Seat Holds Currently Calling.</p>
            ) : (
              alternateQueue.lobby_banner_items.slice(0, 4).map((b, i) => (
                <div key={i} className="p-2 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]">
                  {b.banner_text}
                </div>
              ))
            )}
          </div>

          {/* Seating Conflict-of-Interest Guard & Auto-Targeted Move Preview */}
          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-2 md:col-span-2">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" /> Seating Conflict-Of-Interest Guard &amp; Seat Move Alerts
              </span>
              <span
                className="px-2 py-0.5 rounded text-[11px] font-bold"
                style={{
                  background: '#0D192E',
                  border: `1px solid ${conflictAudit.conflicts_detected > 0 ? '#EF4444' : '#1054AE'}`,
                  color: '#F2F7FF',
                }}
              >
                {conflictAudit.conflicts_detected} Conflicts · {seatMovePreview.moved_count} Auto-Move Alerts · Digest {conflictAudit.audit_digest.slice(0, 6)}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={conflictInputA}
                onChange={(e) => setConflictInputA(e.target.value)}
                placeholder="Player A ID"
                aria-label="Conflict Player A ID"
                className="flex-1 min-w-[120px] px-2.5 py-1.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <input
                type="text"
                value={conflictInputB}
                onChange={(e) => setConflictInputB(e.target.value)}
                placeholder="Player B ID"
                aria-label="Conflict Player B ID"
                className="flex-1 min-w-[120px] px-2.5 py-1.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <SatinButton className="text-xs" size="sm" variant="primary" disabled={savingLogistics} onClick={handleAddConflictPair}>
                {savingLogistics ? 'Saving...' : 'Add Separation Pair'}
              </SatinButton>
              <SatinButton className="text-xs" size="sm" variant="secondary" disabled={savingLogistics || !tournamentId} onClick={handleSaveZoneSettings}>
                Save Zone Settings
              </SatinButton>
            </div>
            {seatMovePreview.notifications.length > 0 && (
              <div className="space-y-1">
                {seatMovePreview.notifications.slice(0, 4).map((n) => (
                  <div key={n.player_id} className="text-xs text-[#F2F7FF] p-1.5 rounded bg-[#0D192E] border border-[#1E3A5F]">
                    {n.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 3. WAVE 5 DEAL NEGOTIATION PANEL (pages/commander/td/[tournamentId]/payouts.js)
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave5DealNegotiationPanel({
  tournamentId,
  tournament = {},
  entries = [],
  remainingPayouts = [],
  wave5DealData = null,
  onToast,
}) {
  const [expanded, setExpanded] = useState(false);
  const [leftToPlayPct, setLeftToPlayPct] = useState(10);
  const [saverAmountEach, setSaverAmountEach] = useState(0);
  const [saverCount, setSaverCount] = useState(0);
  const [serverComparison, setServerComparison] = useState(null);
  const [verifyingDeal, setVerifyingDeal] = useState(false);
  const [savingSwap, setSavingSwap] = useState(false);

  // Action-Swap Form 5754 Registry state
  const [swapPayoutDollars, setSwapPayoutDollars] = useState(0);
  const [swapRecipient, setSwapRecipient] = useState('');
  const [swapPct, setSwapPct] = useState('10');
  const [swaps, setSwaps] = useState([]);

  useEffect(() => {
    if (wave5DealData?.wave5_deal_comparison) {
      setServerComparison(wave5DealData.wave5_deal_comparison);
    }
    const existingSwaps = asArray(
      wave5DealData?.action_swaps?.form_5754_recipients
      || tournament?.settings?.wave5_action_swaps?.[0]?.swaps
    );
    if (existingSwaps.length > 0) {
      setSwaps(existingSwaps.map((s) => ({
        recipient_name: s.recipient_name || 'Partner',
        share_pct: Number(s.share_pct) || 0,
      })));
    }
  }, [wave5DealData, tournament?.settings?.wave5_action_swaps]);

  const activePlayers = useMemo(() => {
    return asArray(entries)
      .filter((e) => e && (e.status === 'active' || !e.finish_position) && Number(e.current_chips || e.chip_count || 0) > 0)
      .slice(0, 9)
      .map((e, i) => ({
        player_id: String(e.id || e.player_id || `P${i + 1}`),
        player_name: e.player_name || `Player ${i + 1}`,
        chips: Number(e.current_chips || e.chip_count || 0),
      }));
  }, [entries]);

  const effectivePayouts = useMemo(() => {
    if (activePlayers.length < 2) return [];
    const raw = asArray(remainingPayouts).map((p) => Number(typeof p === 'object' ? (p?.amount ?? 0) : p)).filter((v) => v > 0);
    if (raw.length >= activePlayers.length) return raw.slice(0, activePlayers.length);
    const pool = Math.max(0, Number(tournament?.prize_pool) || 0);
    if (pool <= 0) return [];
    const weights = activePlayers.map((_, idx) => Math.max(1, activePlayers.length - idx));
    const sumW = weights.reduce((s, w) => s + w, 0);
    return weights.map((w) => Math.round((pool * w) / sumW));
  }, [remainingPayouts, activePlayers, tournament?.prize_pool]);

  const localDealComparison = useMemo(
    () => (activePlayers.length >= 2
      ? buildFinalTableDealComparison({
        players: activePlayers,
        remainingPayouts: effectivePayouts,
        leftToPlayPct,
        saverAmountEach,
        saverCount,
      })
      : {
        rows: [],
        total_remaining_pool: 0,
        distributable_pool: 0,
        left_to_play_pct: leftToPlayPct,
        left_to_play_amount: 0,
        savers_total: 0,
        penny_exact_verified: false,
      }),
    [activePlayers, effectivePayouts, leftToPlayPct, saverAmountEach, saverCount]
  );

  const dealComparison = serverComparison && asArray(serverComparison.rows).length === activePlayers.length && activePlayers.length >= 2
    ? serverComparison
    : localDealComparison;

  const actionSwapSummary = useMemo(
    () => buildPreFinalTableActionSwaps(swaps, swapPayoutDollars),
    [swaps, swapPayoutDollars]
  );

  const handleVerifyDealOnServer = async () => {
    if (!tournamentId || activePlayers.length < 2 || verifyingDeal) return;
    setVerifyingDeal(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/payout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'deal_comparison',
          players: activePlayers,
          remaining_payouts: effectivePayouts,
          left_to_play_pct: leftToPlayPct,
          saver_amount_each: saverAmountEach,
          saver_count: saverCount,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Verify Deal Comparison On Server.') });
        return;
      }
      const d = apiData(json);
      if (d.wave5_deal_comparison) {
        setServerComparison(d.wave5_deal_comparison);
      }
      onToast?.({ type: 'success', text: 'Verified Final-Table Deal Comparison With Server.' });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Verify Deal Comparison On Server.' });
    } finally {
      setVerifyingDeal(false);
    }
  };

  const handleAddSwap = async () => {
    if (!swapRecipient.trim() || savingSwap) return;
    const nextSwaps = [...swaps, { recipient_name: swapRecipient.trim(), share_pct: Number(swapPct) || 0 }];
    if (!tournamentId) {
      setSwaps(nextSwaps);
      setSwapRecipient('');
      return;
    }
    setSavingSwap(true);
    try {
      const primaryPlayer = activePlayers[0];
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/payout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'action_swaps',
          player_id: primaryPlayer?.player_id || null,
          player_name: primaryPlayer?.player_name || 'Final Table Player',
          swaps: nextSwaps,
          total_payout_dollars: Number(swapPayoutDollars) || 0,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Save Action-Swap Share.') });
        return;
      }
      setSwaps(nextSwaps);
      setSwapRecipient('');
      onToast?.({ type: 'success', text: 'Saved Form 5754 Action-Swap Share.' });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Save Action-Swap Share.' });
    } finally {
      setSavingSwap(false);
    }
  };

  const handleCopyDealSummary = () => {
    const lines = [
      `${tournament?.name || 'Tournament'} Final-Table Deal Comparison`,
      `Remaining Pool: ${formatMoney(dealComparison.total_remaining_pool)} | Savers: ${formatMoney(dealComparison.savers_total)} | Left To Play (${dealComparison.left_to_play_pct}%): ${formatMoney(dealComparison.left_to_play_amount)}`,
      ...dealComparison.rows.map((r) => `${r.player_name} (${r.chip_pct}%): ICM ${formatMoney(r.icm_payout)} | Chip-Chop ${formatMoney(r.chip_chop_payout)} | Hybrid ${formatMoney(r.hybrid_payout)}`),
    ];
    copyText(lines.join('\n'), 'Final-Table Deal Comparison', onToast);
  };

  return (
    <section
      aria-label="Wave 5 Final-Table Deal Negotiation And Form 5754 Registry"
      className="rounded-xl p-4 space-y-3"
      style={{ background: '#0D192E', border: '1px solid #1E3A5F' }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Scale className="w-4 h-4 text-[#F2F7FF]" />
          <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Final-Table Deal Suite &amp; Form 5754 Action-Swap Registry
          </strong>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{
              background: '#0D192E',
              border: `1px solid ${dealComparison.penny_exact_verified ? '#1054AE' : '#EF4444'}`,
              color: '#F2F7FF',
            }}
          >
            {dealComparison.penny_exact_verified ? 'Penny-Exact Verified' : 'Check Pool'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <SatinButton className="text-xs" size="sm" variant="secondary" disabled={activePlayers.length < 2} onClick={handleCopyDealSummary}>
            <Copy className="w-3.5 h-3.5" /> Copy Deal Sheet
          </SatinButton>
          <SatinButton className="text-xs" size="sm" variant="secondary" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? <><ChevronUp className="w-3.5 h-3.5" /> Collapse</> : <><ChevronDown className="w-3.5 h-3.5" /> Open Negotiation Suite</>}
          </SatinButton>
        </div>
      </div>

      {expanded && (
        <div className="space-y-4 pt-2 border-t border-[#1E3A5F]">
          {/* Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="text-xs text-[#A9BDD1] space-y-1">
              <span>Left To Play (%)</span>
              <input
                type="number"
                min="0"
                max="50"
                value={leftToPlayPct}
                onChange={(e) => setLeftToPlayPct(Number(e.target.value) || 0)}
                className="w-full px-2.5 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </label>
            <label className="text-xs text-[#A9BDD1] space-y-1">
              <span>Saver Amount Each ($)</span>
              <input
                type="number"
                min="0"
                value={saverAmountEach}
                onChange={(e) => setSaverAmountEach(Number(e.target.value) || 0)}
                className="w-full px-2.5 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </label>
            <label className="text-xs text-[#A9BDD1] space-y-1">
              <span>Saver Count</span>
              <input
                type="number"
                min="0"
                value={saverCount}
                onChange={(e) => setSaverCount(Number(e.target.value) || 0)}
                className="w-full px-2.5 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </label>
          </div>

          {/* Side-By-Side Comparison Table */}
          {activePlayers.length < 2 ? (
            <div className="p-4 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#A9BDD1]">
              Need At Least 2 Active Players With Chips
            </div>
          ) : (
            <>
              <div className="flex justify-end">
                <SatinButton className="text-xs" size="sm" variant="primary" disabled={!tournamentId || verifyingDeal} onClick={handleVerifyDealOnServer}>
                  <Scale className="w-3.5 h-3.5" /> {verifyingDeal ? 'Verifying...' : 'Verify Deal On Server'}
                </SatinButton>
              </div>
              <div className="overflow-x-auto rounded-lg border border-[#1E3A5F]">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#0A1829] text-[#A9BDD1]">
                    <tr>
                      <th className="px-3 py-2">Player</th>
                      <th className="px-3 py-2 text-right">Chips (%)</th>
                      <th className="px-3 py-2 text-right">Exact ICM</th>
                      <th className="px-3 py-2 text-right">Chip-Chop</th>
                      <th className="px-3 py-2 text-right">Hybrid (50/50)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E3A5F]">
                    {dealComparison.rows.map((r) => (
                      <tr key={r.player_id || r.player_name} className="text-[#F2F7FF]">
                        <td className="px-3 py-2 font-semibold">{r.player_name}</td>
                        <td className="px-3 py-2 text-right font-mono">{r.chips.toLocaleString()} ({r.chip_pct}%)</td>
                        <td className="px-3 py-2 text-right font-mono font-bold">{formatMoney(r.icm_payout)}</td>
                        <td className="px-3 py-2 text-right font-mono">{formatMoney(r.chip_chop_payout)}</td>
                        <td className="px-3 py-2 text-right font-mono">{formatMoney(r.hybrid_payout)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-[#A9BDD1]">
                Distributable Pool: {formatMoney(dealComparison.distributable_pool)} · Left To Play For 1st: {formatMoney(dealComparison.left_to_play_amount)} · Savers Reserved: {formatMoney(dealComparison.savers_total)}
              </p>
            </>
          )}

          {/* Pre-Final-Table Action-Swap Form 5754 Registry */}
          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-2.5">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs font-bold text-[#F2F7FF]">Pre-Final-Table Action-Swap Form 5754 Registry</span>
              <span
                className="px-2 py-0.5 rounded text-[11px] font-bold"
                style={{
                  background: '#0D192E',
                  border: `1px solid ${actionSwapSummary.valid ? '#1054AE' : '#EF4444'}`,
                  color: '#F2F7FF',
                }}
              >
                {actionSwapSummary.valid
                  ? `Player Retains ${actionSwapSummary.player_retained_pct}% (${formatMoney(actionSwapSummary.player_retained_amount)})`
                  : 'Exceeds 100% Allocation'}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                type="number"
                min="0"
                value={swapPayoutDollars}
                onChange={(e) => setSwapPayoutDollars(Number(e.target.value) || 0)}
                placeholder="Gross Payout ($)"
                aria-label="Action Swap Gross Payout"
                className="px-2.5 py-1.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <input
                type="text"
                value={swapRecipient}
                onChange={(e) => setSwapRecipient(e.target.value)}
                placeholder="Backer / Swapper Name"
                aria-label="Action Swap Recipient Name"
                className="px-2.5 py-1.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <input
                type="number"
                min="0"
                max="100"
                value={swapPct}
                onChange={(e) => setSwapPct(e.target.value)}
                placeholder="Share %"
                aria-label="Action Swap Share Percentage"
                className="px-2.5 py-1.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <SatinButton className="text-xs" size="sm" variant="primary" disabled={savingSwap} onClick={handleAddSwap}>
                <Plus className="w-3.5 h-3.5" /> {savingSwap ? 'Saving...' : 'Add Form 5754 Share'}
              </SatinButton>
            </div>
            {actionSwapSummary.form_5754_recipients.length > 0 && (
              <div className="space-y-1">
                {actionSwapSummary.form_5754_recipients.map((r, i) => (
                  <div key={i} className="flex items-center justify-between text-xs text-[#F2F7FF] px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F]">
                    <span>{r.recipient_name} ({r.share_pct}%)</span>
                    <span className="font-mono font-bold">{formatMoney(r.gross_amount)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 4. WAVE 5 REPORTS & OWNER P&L PANEL (pages/commander/td/[tournamentId]/reports.js)
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave5ReportsOwnerPnlPanel({
  tournamentId,
  reportData = {},
  radarEntries = [],
  onToast,
}) {
  const [expanded, setExpanded] = useState(false);
  const [savingReport, setSavingReport] = useState(false);

  const safeRadarEntries = asArray(radarEntries);
  const summary = asObject(reportData?.summary || reportData);
  const savedHandoff = asObject(reportData?.wave5_cage_shift_handoff || reportData?.tournament?.settings?.wave5_cage_shift_handoff);
  const savedPnl = asObject(reportData?.wave5_owner_pnl || reportData?.tournament?.settings?.wave5_owner_pnl);

  const totalEntries = Number(summary.total_entries ?? safeRadarEntries.length ?? 0);
  const activePlayers = Number(summary.players_remaining ?? Math.max(0, safeRadarEntries.filter((e) => e?.status === 'active').length));

  // Cage Shift-Handoff Dual-Custody inputs
  const [openingCash, setOpeningCash] = useState(() => Number(savedHandoff.opening_cash || 0));
  const [buyinsCash, setBuyinsCash] = useState(() => Number(savedHandoff.buyins_cash ?? summary.total_buyins_collected ?? 0));
  const [payoutsCash, setPayoutsCash] = useState(() => Number(savedHandoff.payouts_cash ?? summary.total_payouts_paid ?? 0));
  const [physicalCountedCash, setPhysicalCountedCash] = useState(
    () => Number(savedHandoff.physical_counted_cash ?? (Number(savedHandoff.opening_cash || 0) + Number(summary.total_buyins_collected || 0) - Number(summary.total_payouts_paid || 0)))
  );
  const [outgoingCashier, setOutgoingCashier] = useState(() => String(savedHandoff.outgoing_cashier || ''));
  const [incomingCashier, setIncomingCashier] = useState(() => String(savedHandoff.incoming_cashier || ''));

  // Owner P&L inputs
  const [adminFeePerEntry, setAdminFeePerEntry] = useState(() => Number(savedPnl.admin_fee_per_entry ?? summary.buyin_fee ?? 0));
  const [overlayAbsorbed, setOverlayAbsorbed] = useState(() => Number(savedPnl.overlay_absorbed ?? summary.overlay_amount ?? 0));
  const [dealerDownCost, setDealerDownCost] = useState(() => Number(savedPnl.dealer_down_cost ?? 0));
  const [floorCageLaborCost, setFloorCageLaborCost] = useState(() => Number(savedPnl.floor_cage_labor_cost ?? 0));
  const [cashCrossoverRake, setCashCrossoverRake] = useState(() => Number(savedPnl.cash_crossover_rake ?? 0));
  const [totalTableHours, setTotalTableHours] = useState(() => Number(savedPnl.total_table_hours ?? 0));

  // Guarantee & Cash Surge inputs
  const [guaranteedPool, setGuaranteedPool] = useState(() => Number(summary.guaranteed_pool ?? reportData?.tournament?.guaranteed_pool ?? 0));
  const [buyinPrizeContrib, setBuyinPrizeContrib] = useState(() => Number(summary.buyin_amount ?? reportData?.tournament?.buyin_amount ?? 0));

  // Sync state when reportData loads asynchronously
  useEffect(() => {
    if (!reportData || typeof reportData !== 'object') return;
    const sum = asObject(reportData.summary || reportData);
    const ho = asObject(reportData.wave5_cage_shift_handoff || reportData.tournament?.settings?.wave5_cage_shift_handoff);
    const pnl = asObject(reportData.wave5_owner_pnl || reportData.tournament?.settings?.wave5_owner_pnl);
    const nextOpening = Number(ho.opening_cash || 0);
    const nextBuyins = Number(ho.buyins_cash ?? sum.total_buyins_collected ?? 0);
    const nextPayouts = Number(ho.payouts_cash ?? sum.total_payouts_paid ?? 0);
    setOpeningCash(nextOpening);
    setBuyinsCash(nextBuyins);
    setPayoutsCash(nextPayouts);
    setPhysicalCountedCash(Number(ho.physical_counted_cash ?? (nextOpening + nextBuyins - nextPayouts)));
    setOutgoingCashier(String(ho.outgoing_cashier || ''));
    setIncomingCashier(String(ho.incoming_cashier || ''));
    setAdminFeePerEntry(Number(pnl.admin_fee_per_entry ?? sum.buyin_fee ?? reportData.tournament?.buyin_fee ?? 0));
    setOverlayAbsorbed(Number(pnl.overlay_absorbed ?? sum.overlay_amount ?? 0));
    setDealerDownCost(Number(pnl.dealer_down_cost ?? 0));
    setFloorCageLaborCost(Number(pnl.floor_cage_labor_cost ?? 0));
    setCashCrossoverRake(Number(pnl.cash_crossover_rake ?? 0));
    setTotalTableHours(Number(pnl.total_table_hours ?? 0));
    setGuaranteedPool(Number(sum.guaranteed_pool ?? reportData.tournament?.guaranteed_pool ?? 0));
    setBuyinPrizeContrib(Number(sum.buyin_amount ?? reportData.tournament?.buyin_amount ?? 0));
  }, [reportData]);

  const handleSaveShiftHandoffAndPnl = async () => {
    if (!tournamentId || savingReport) return;
    setSavingReport(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'wave5_settings_patch',
          patch: {
            wave5_cage_shift_handoff: {
              opening_cash: openingCash,
              buyins_cash: buyinsCash,
              payouts_cash: payoutsCash,
              physical_counted_cash: physicalCountedCash,
              outgoing_cashier: outgoingCashier.trim(),
              incoming_cashier: incomingCashier.trim(),
            },
            wave5_owner_pnl: {
              admin_fee_per_entry: adminFeePerEntry,
              overlay_absorbed: overlayAbsorbed,
              dealer_down_cost: dealerDownCost,
              floor_cage_labor_cost: floorCageLaborCost,
              cash_crossover_rake: cashCrossoverRake,
              total_table_hours: totalTableHours,
            },
          },
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Save Shift Handoff & P&L.') });
        return;
      }
      onToast?.({ type: 'success', text: 'Saved Shift Handoff & Owner P&L To Tournament Ledger.' });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Save Shift Handoff & P&L.' });
    } finally {
      setSavingReport(false);
    }
  };

  const cageHandoff = useMemo(
    () => reconcileCageShiftHandoff({
      openingCash,
      buyinsCash,
      payoutsCash,
      physicalCountedCash,
      outgoingCashier: outgoingCashier.trim(),
      incomingCashier: incomingCashier.trim(),
    }),
    [openingCash, buyinsCash, payoutsCash, physicalCountedCash, outgoingCashier, incomingCashier]
  );

  const ownerPnl = useMemo(
    () => computeOwnerEventPnlScorecard({
      totalEntries,
      adminFeePerEntry,
      overlayAbsorbed,
      dealerDownCost,
      floorCageLaborCost,
      estimatedCashCrossoverRake: cashCrossoverRake,
      totalTableHours,
    }),
    [totalEntries, adminFeePerEntry, overlayAbsorbed, dealerDownCost, floorCageLaborCost, cashCrossoverRake, totalTableHours]
  );

  const overlayForecast = useMemo(
    () => forecastGuaranteeOverlayAndFeeders({
      guaranteedPool,
      buyinPrizeContribution: buyinPrizeContrib,
      currentEntries: totalEntries,
      flightsCompleted: 1,
      totalFlights: 3,
    }),
    [guaranteedPool, buyinPrizeContrib, totalEntries]
  );

  const cashSurge = useMemo(
    () => predictCashFloorSurgeFromTournament({
      activePlayers,
      totalEntries,
      minutesToLateRegClose: 30,
      playersToBubble: Math.max(0, activePlayers - Number(summary.paying_places || 0)),
    }),
    [activePlayers, totalEntries, summary.paying_places]
  );

  return (
    <section
      aria-label="Wave 5 Owner P&L, Cage Handoff And Surge Forecaster"
      className="rounded-xl p-4 space-y-3"
      style={{ background: '#0D192E', border: '1px solid #1E3A5F' }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <TrendingUp className="w-4 h-4 text-[#F2F7FF]" />
          <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Owner Event P&amp;L, Dual-Custody Cage &amp; Cash-Floor Surge Suite
          </strong>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{ background: '#0D192E', border: '1px solid #1E3A5F', color: '#F2F7FF' }}
          >
            Grade {ownerPnl.grade} · {formatMoney(ownerPnl.net_per_table_hour)}/Tbl-Hr
          </span>
        </div>
        <SatinButton className="text-xs" size="sm" variant="secondary" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? <><ChevronUp className="w-3.5 h-3.5" /> Hide Scorecards</> : <><ChevronDown className="w-3.5 h-3.5" /> Open Scorecards</>}
        </SatinButton>
      </div>

      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
          <p className="text-[11px] text-[#A9BDD1]">Owner Net Margin</p>
          <p className="text-sm font-bold text-[#F2F7FF] font-mono">{formatMoney(ownerPnl.net_margin)} ({ownerPnl.margin_pct}%)</p>
        </div>
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
          <p className="text-[11px] text-[#A9BDD1]">Cage Handoff Variance</p>
          <p className="text-sm font-bold text-[#F2F7FF] font-mono">{formatMoney(cageHandoff.variance_dollars)}</p>
        </div>
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
          <p className="text-[11px] text-[#A9BDD1]">Projected GTD Overlay</p>
          <p className="text-sm font-bold text-[#F2F7FF] font-mono">{formatMoney(overlayForecast.projected_overlay_dollars)}</p>
        </div>
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
          <p className="text-[11px] text-[#A9BDD1]">Cash Surge (+30m)</p>
          <p className="text-sm font-bold text-[#F2F7FF] font-mono">+{cashSurge.recommended_cash_tables_to_open} Cash Tbls ({cashSurge.projected_cash_signups} Players)</p>
        </div>
      </div>

      {expanded && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#1E3A5F]">
          {/* Dual-Custody Cage Shift Handoff */}
          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#F2F7FF]">Cage Shift-Handoff Dual-Custody Ledger</span>
              <span
                className="px-2 py-0.5 rounded text-[11px] font-bold"
                style={{
                  background: '#0D192E',
                  border: `1px solid ${cageHandoff.dual_custody_verified ? '#1054AE' : '#EF4444'}`,
                  color: '#F2F7FF',
                }}
              >
                {cageHandoff.status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-[#A9BDD1]">
                Opening Cash ($)
                <input type="number" value={openingCash} onChange={(e) => setOpeningCash(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
              </label>
              <label className="text-[11px] text-[#A9BDD1]">
                Physical Count ($)
                <input type="number" value={physicalCountedCash} onChange={(e) => setPhysicalCountedCash(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
              </label>
              <label className="text-[11px] text-[#A9BDD1]">
                Outgoing Cashier
                <input type="text" value={outgoingCashier} onChange={(e) => setOutgoingCashier(e.target.value)} placeholder="Cashier Name" className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
              </label>
              <label className="text-[11px] text-[#A9BDD1]">
                Incoming Cashier
                <input type="text" value={incomingCashier} onChange={(e) => setIncomingCashier(e.target.value)} placeholder="Cashier Name" className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
              </label>
            </div>
            <p className="text-[11px] text-[#A9BDD1]">
              Expected Drawer: {formatMoney(cageHandoff.expected_cash)} · Counted: {formatMoney(cageHandoff.physical_counted_cash)}
            </p>
          </div>

          {/* Owner P&L & Guarantee / Cash-Surge Forecaster */}
          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-2">
            <span className="text-xs font-bold text-[#F2F7FF]">Owner Event Yield &amp; Guarantee Forecaster</span>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-[#A9BDD1]">
                Admin Fee / Entry ($)
                <input type="number" value={adminFeePerEntry} onChange={(e) => setAdminFeePerEntry(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
              </label>
              <label className="text-[11px] text-[#A9BDD1]">
                Dealer + Floor Labor ($)
                <input type="number" value={dealerDownCost + floorCageLaborCost} onChange={(e) => { setDealerDownCost(Number(e.target.value) || 0); setFloorCageLaborCost(0); }} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
              </label>
              <label className="text-[11px] text-[#A9BDD1]">
                Cash Crossover Rake ($)
                <input type="number" value={cashCrossoverRake} onChange={(e) => setCashCrossoverRake(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
              </label>
              <label className="text-[11px] text-[#A9BDD1]">
                Guaranteed Pool ($)
                <input type="number" value={guaranteedPool} onChange={(e) => setGuaranteedPool(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
              </label>
            </div>
            <p className="text-[11px] text-[#A9BDD1]">
              GTD Coverage: {overlayForecast.coverage_pct}% (Projected {overlayForecast.projected_coverage_pct}%) · Feeder Seats Needed: {overlayForecast.recommended_turbo_satellite_seats} · Dealers Freed: {cashSurge.dealers_freed_from_breaks}
            </p>
          </div>
          <div className="md:col-span-2 flex justify-end">
            <SatinButton className="text-xs" size="sm" variant="primary" disabled={!tournamentId || savingReport} onClick={handleSaveShiftHandoffAndPnl}>
              {savingReport ? 'Saving...' : 'Save Shift Handoff & P&L'}
            </SatinButton>
          </div>
        </div>
      )}
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 5. WAVE 5 RESULTS MEDIA EXPORT PANEL (pages/commander/td/[tournamentId]/results.js)
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave5ResultsMediaExportPanel({
  tournamentId,
  tournament = {},
  entries = [],
  venueName = 'Poker Room',
  onToast,
}) {
  const safeTournament = tournament && typeof tournament === 'object' ? tournament : {};
  const officialExports = useMemo(
    () => buildOfficialResultsExports(safeTournament, asArray(entries)),
    [safeTournament, entries]
  );

  const computedDurationMinutes = useMemo(() => {
    const startTs = Date.parse(tournament?.actual_start || tournament?.scheduled_start || '');
    const endTs = Date.parse(tournament?.completed_at || tournament?.ended_at || '');
    if (Number.isFinite(startTs) && Number.isFinite(endTs) && endTs > startTs) {
      return Math.max(1, Math.round((endTs - startTs) / 60000));
    }
    const levels = asArray(tournament?.blind_structure);
    const sum = levels.reduce((acc, row) => acc + (Number(row?.duration ?? row?.duration_minutes ?? 0) || 0), 0);
    return sum > 0 ? sum : 0;
  }, [tournament?.actual_start, tournament?.scheduled_start, tournament?.completed_at, tournament?.ended_at, tournament?.blind_structure]);

  const mediaPack = useMemo(
    () => buildWinnerPressAndSocialPack({
      tournamentName: tournament?.name || 'Tournament',
      venueName,
      totalEntries: Number(tournament?.total_entries) || asArray(entries).length,
      prizePool: Number(tournament?.prize_pool) || 0,
      durationMinutes: computedDurationMinutes,
      payouts: asArray(entries),
    }),
    [tournament, venueName, entries, computedDurationMinutes]
  );

  const safeId = String(tournamentId || 'event').replace(/[^a-zA-Z0-9_-]/g, '');

  const handleDownloadHendonCsv = () => {
    downloadTextFile(`${officialExports.hendon_mob_csv}\n`, 'text/csv;charset=utf-8;', `hendon_mob_results_${safeId}.csv`);
    onToast?.({ type: 'success', text: `Exported ${officialExports.result_count} Official Results To Hendon Mob CSV.` });
  };

  const handleDownloadGpiJson = () => {
    downloadTextFile(JSON.stringify(officialExports.gpi_json, null, 2), 'application/json;charset=utf-8;', `gpi_official_results_${safeId}.json`);
    onToast?.({ type: 'success', text: `Exported ${officialExports.result_count} Official Results To GPI JSON.` });
  };

  const handleDownloadMediaPack = () => {
    downloadTextFile(JSON.stringify(mediaPack, null, 2), 'application/json;charset=utf-8;', `winner_media_pack_${safeId}.json`);
    onToast?.({ type: 'success', text: 'Downloaded Winner Press Release & Social Media Pack.' });
  };

  return (
    <section
      aria-label="Wave 5 Official Results Exporter And Winner Media Pack"
      className="rounded-xl p-4 space-y-3 no-print"
      style={{ background: '#0D192E', border: '1px solid #1E3A5F' }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <Award className="w-4 h-4 text-[#F2F7FF]" />
          <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Hendon Mob / GPI Official Export &amp; Winner Media Pack
          </strong>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{ background: '#0D192E', border: '1px solid #1E3A5F', color: '#F2F7FF' }}
          >
            {officialExports.result_count} Ranked · {officialExports.anonymized_count} Privacy Opt-Out
          </span>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <SatinButton className="text-xs" size="sm" variant="primary" onClick={handleDownloadHendonCsv}>
            <FileSpreadsheet className="w-3.5 h-3.5" /> Hendon Mob CSV
          </SatinButton>
          <SatinButton className="text-xs" size="sm" variant="secondary" onClick={handleDownloadGpiJson}>
            <Download className="w-3.5 h-3.5" /> GPI JSON
          </SatinButton>
          <SatinButton className="text-xs" size="sm" variant="secondary" onClick={handleDownloadMediaPack}>
            <Share2 className="w-3.5 h-3.5" /> Media Pack JSON
          </SatinButton>
        </div>
      </div>

      <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-2">
        <p className="text-xs font-bold text-[#F2F7FF]">{mediaPack.headline}</p>
        <p className="text-xs text-[#A9BDD1]">{mediaPack.press_release_text}</p>
        <div className="flex items-center gap-2 flex-wrap pt-1">
          <SatinButton className="text-xs" size="sm" variant="secondary" onClick={() => copyText(mediaPack.press_release_text, 'Press Release', onToast)}>
            <FileText className="w-3.5 h-3.5" /> Copy Press Release
          </SatinButton>
          <SatinButton className="text-xs" size="sm" variant="secondary" onClick={() => copyText(mediaPack.social_caption, 'Social Caption', onToast)}>
            <Copy className="w-3.5 h-3.5" /> Copy Social Caption
          </SatinButton>
        </div>
      </div>
    </section>
  );
}

export default function Wave5TdOperationsPanels(props) {
  switch (props.mode) {
    case 'clock':
      return <Wave5ClockCommandBar {...props} />;
    case 'tables':
      return <Wave5TablesLogisticsPanel {...props} />;
    case 'payouts':
      return <Wave5DealNegotiationPanel {...props} />;
    case 'reports':
      return <Wave5ReportsOwnerPnlPanel {...props} />;
    case 'results':
      return <Wave5ResultsMediaExportPanel {...props} />;
    default:
      return null;
  }
}
