/**
 * Floor Calls - Complete Table Captain 1:1+ Queue
 * /commander/floor-calls
 *
 * Floor managers see:
 * - Live queue sorted by priority -> elapsed time
 * - Category & Priority filter pills
 * - Instant sound/visual alert on new urgent/pending floor calls
 * - SLA escalation timers (>3m cyan warning, >5m crimson critical)
 * - Claim/Acknowledge, On My Way, Release/Unclaim, Resolve (with notes), Cancel
 * - New Call modal with live tappable active table grid + manual fallback
 * - History with response time metrics & CSV export
 */
import { DEALER_REQUESTS } from '../../src/lib/commander/dealerRequests';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';

import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import {
  Check, Clock, Loader2, RefreshCw, Bell, Plus, X, Volume2, VolumeX,
  Users, Shield, Wrench, DollarSign, Gavel, Coffee, HelpCircle, ArrowRight,
  CheckCircle2, Utensils, ArrowLeftRight, Undo2, AlertTriangle, BookOpen, Coins, QrCode, UserCheck
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import FloorPhoneAlerts from '../../src/components/commander/floor/FloorPhoneAlerts';
import { SatinButton, SatinPanel } from '../../src/components/commander/shared/Satin';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { resilientWrite, createIdempotencyKey, isOfflineNetworkError } from '../../src/lib/commander/resilientWrite';
import { pushUndoAction } from '../../src/lib/commander/undoBus';
import { apiData, asArray, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClientNow from '../../src/hooks/useClientNow';
import { cleanFloorCallCategories, floorCallCodeForLabel, DEFAULT_FLOOR_CALL_CATEGORIES } from '../../src/lib/commander/floorCallCategories';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import FloorDataStatus from '../../src/components/commander/shared/FloorDataStatus';
import {
  FloorWriteRecoveryBanner,
  isNetworkInterruptionError,
  useFloorWriteRecovery,
} from '../../src/lib/commander/floorReconnectRecovery';
import {
  URGENT_ALERT_RING_CSS,
  useUrgentAlertCue,
} from '../../src/lib/commander/floorUrgentAlertCue';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';

const FloorCallsSecondaryPanels = dynamic(
  () => import('../../src/components/commander/floor/FloorCallsSecondaryPanels'),
  { ssr: false }
);
const FloorQuickJumpBar = dynamic(
  () => import('../../src/components/commander/floor/FloorQuickJumpBar'),
  { ssr: false }
);

const RulebookLookupModal = dynamic(
  () => import('../../src/components/commander/ops/RulebookLookupModal'),
  { ssr: false }
);
const ChipFillRunnerDrawer = dynamic(
  () => import('../../src/components/commander/cashier/ChipFillRunnerDrawer'),
  { ssr: false }
);
const TableConciergeQueuePanel = dynamic(
  () => import('../../src/components/commander/floor/TableConciergeQueuePanel'),
  { ssr: false }
);
const FloorRequestsPanel = dynamic(
  () => import('../../src/components/commander/FloorRequestsPanel'),
  { ssr: false }
);
const ShiftHandoverPanel = dynamic(
  () => import('../../src/components/commander/floor/ShiftHandoverPanel'),
  { ssr: false }
);
const ServiceRequestsDispatchPanel = dynamic(
  () => import('../../src/components/commander/floor/ServiceRequestsDispatchPanel'),
  { ssr: false }
);

/* ─── Constants ──────────────────────────────────────────────── */

const PRIORITY_CONFIG = {
  urgent: { color: 'var(--sd-danger-ink, #EF4444)', label: 'Urgent', bg: 'rgba(239,68,68,0.14)', border: 'rgba(239,68,68,0.45)' },
  high: { color: 'var(--sd-text, #F2F7FF)', label: 'High', bg: 'rgba(16, 84, 174,0.12)', border: 'rgba(16, 84, 174,0.35)' },
  normal: { color: 'var(--sd-text, #F2F7FF)', label: 'Normal', bg: 'rgba(16, 84, 174,0.10)', border: 'rgba(16, 84, 174,0.28)' },
  low: { color: 'var(--sd-muted, #9FB3C8)', label: 'Low', bg: 'rgba(159,179,200,0.08)', border: 'rgba(159,179,200,0.24)' },
};

const STATUS_CONFIG = {
  pending: { color: 'var(--sd-danger-ink, #EF4444)', label: 'Pending', icon: Bell },
  acknowledged: { color: 'var(--sd-text, #F2F7FF)', label: 'Claimed', icon: Check },
  en_route: { color: 'var(--sd-text, #F2F7FF)', label: 'En Route', icon: ArrowRight },
  resolved: { color: 'var(--sd-text, #F2F7FF)', label: 'Resolved', icon: CheckCircle2 },
  cancelled: { color: 'var(--sd-muted, #9FB3C8)', label: 'Cancelled', icon: X },
};

const REASON_CONFIG = {
  ...Object.fromEntries(Object.entries(DEALER_REQUESTS).map(([code, label]) =>
    [code, { icon: Bell, label, color: 'var(--sd-text, #F2F7FF)' }])),

  dispute: { icon: Gavel, label: 'Dispute', color: 'var(--sd-danger-ink, #EF4444)' },
  chip_fill: { icon: DollarSign, label: 'Chip Fill', color: 'var(--sd-text, #F2F7FF)' },
  buyin: { icon: DollarSign, label: 'Buy-In / Cash', color: 'var(--sd-text, #F2F7FF)' },
  player_issue: { icon: Users, label: 'Player Issue', color: 'var(--sd-text, #F2F7FF)' },
  security: { icon: Shield, label: 'Security', color: 'var(--sd-danger-ink, #EF4444)' },
  food_beverage: { icon: Utensils, label: 'Food & Drink', color: 'var(--sd-text, #F2F7FF)' },
  table_change: { icon: ArrowLeftRight, label: 'Table Change', color: 'var(--sd-text, #F2F7FF)' },
  dealer_relief: { icon: Coffee, label: 'Dealer Relief', color: 'var(--sd-text, #F2F7FF)' },
  floor_assistance: { icon: Bell, label: 'Floor Assist', color: 'var(--sd-text, #F2F7FF)' },
  maintenance: { icon: Wrench, label: 'Maintenance', color: 'var(--sd-muted, #9FB3C8)' },
  other: { icon: HelpCircle, label: 'Other', color: 'var(--sd-silver, #BDD0E2)' },
};

// A call filed under a category the room added itself is stored with that
// label: show the label, not "Other".
function reasonCfg(reason) {
  return REASON_CONFIG[reason === 'floor_request' ? 'floor_assistance' : reason] || (reason ? { ...REASON_CONFIG.other, label: String(reason) } : REASON_CONFIG.other);
}

const PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2, low: 3 };
const RUNNER_REASONS = new Set(['food_beverage', 'chip_fill', 'buyin']);
const SLA_WARN_SEC = 180; // 3 minutes
const SLA_CRIT_SEC = 300; // 5 minutes
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const FILL_HANDOFF_STEPS = [
  { key: 'requested', label: 'Requested', nextStage: 'cage_counting', nextAction: 'Start Cage Count' },
  { key: 'cage_counting', label: 'Cage Counting', nextStage: 'runner_en_route', nextAction: 'Runner En Route' },
  { key: 'runner_en_route', label: 'Runner En Route', nextStage: 'delivered', nextAction: 'Confirm Delivered' },
  { key: 'delivered', label: 'Delivered', nextStage: null, nextAction: null },
];

/**
 * Pure reconciliation helper: inspects refreshed live + resolved floor calls
 * after a mid-action network drop to determine whether the pending action
 * already landed on the server, was superseded by another operator, or still
 * needs a safe retry with the original idempotency key.
 */
export function reconcilePendingFloorAction(pending, { activeCalls = [], resolvedCalls = [] } = {}) {
  if (!pending || typeof pending !== 'object') return { verdict: 'none' };
  const allCalls = [...(Array.isArray(activeCalls) ? activeCalls : []), ...(Array.isArray(resolvedCalls) ? resolvedCalls : [])];

  if (pending.actionType === 'update') {
    const match = allCalls.find((c) => c && String(c.id) === String(pending.callId));
    if (!match) return { verdict: 'missing' };
    if (match.status === pending.targetStatus) {
      if (pending.targetStatus === 'pending') return { verdict: 'landed', call: match };
      if (!match.responded_by || match.claimed_by_me !== false) return { verdict: 'landed', call: match };
      return { verdict: 'superseded', call: match };
    }
    if (match.responded_by && match.claimed_by_me === false) {
      return { verdict: 'superseded', call: match };
    }
    return { verdict: 'missing', call: match };
  }

  if (pending.actionType === 'create') {
    const startedMs = Number(pending.createdAt) || 0;
    const match = (Array.isArray(activeCalls) ? activeCalls : []).find((c) => {
      if (!c) return false;
      if (Number(c.table_number) !== Number(pending.tableNumber)) return false;
      if (pending.reason && c.reason !== pending.reason) return false;
      const createdMs = Date.parse(c.created_at || '');
      return !startedMs || !Number.isFinite(createdMs) || createdMs >= startedMs - 60000;
    });
    return match ? { verdict: 'landed', call: match } : { verdict: 'missing' };
  }

  if (pending.actionType === 'fill_status') {
    const match = allCalls.find((c) => c && String(c.id) === String(pending.callId));
    if (!match) return { verdict: 'missing' };
    const stageOrder = FILL_HANDOFF_STEPS.map((s) => s.key);
    const curIdx = stageOrder.indexOf(match.fill_status?.stage || 'requested');
    const targetIdx = stageOrder.indexOf(pending.targetFillStage);
    if (targetIdx >= 0 && curIdx >= targetIdx) return { verdict: 'landed', call: match };
    return { verdict: 'missing', call: match };
  }

  if (pending.actionType === 'assign_runner') {
    const match = allCalls.find((c) => c && String(c.id) === String(pending.callId));
    if (!match) return { verdict: 'missing' };
    if (pending.runnerId && String(match.fill_status?.runner_id || '') === String(pending.runnerId)) {
      return { verdict: 'landed', call: match };
    }
    return { verdict: 'missing', call: match };
  }

  return { verdict: 'missing' };
}

/* ─── Helpers ────────────────────────────────────────────────── */

function elapsedSeconds(dateStr, nowMs) {
  if (!dateStr || !nowMs) return 0;
  const diff = Math.floor((nowMs - new Date(dateStr).getTime()) / 1000);
  return diff > 0 ? diff : 0;
}

function formatElapsed(dateStr, nowMs) {
  if (!dateStr || !nowMs) return '--';
  const diff = elapsedSeconds(dateStr, nowMs);
  if (diff < 60) return `${diff}s`;
  if (diff < 3600) {
    const m = Math.floor(diff / 60);
    const s = diff % 60;
    return `${m}m ${s < 10 ? '0' : ''}${s}s`;
  }
  return `${Math.floor(diff / 3600)}h ${Math.floor((diff % 3600) / 60)}m`;
}

function formatDuration(seconds) {
  if (!seconds && seconds !== 0) return '-';
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

function responseSeconds(call) {
  if (call?.response_time_seconds != null) return call.response_time_seconds;
  if (call?.responded_at && call?.created_at) {
    const s = Math.round((new Date(call.responded_at).getTime() - new Date(call.created_at).getTime()) / 1000);
    return s > 0 ? s : 0;
  }
  return 0;
}

function getResponderDisplay(call) {
  if (call?.responded_by_name) return call.responded_by_name;
  if (call?.responded_by && !UUID_RE.test(String(call.responded_by))) {
    return String(call.responded_by);
  }
  return call?.responded_by ? 'Floor Staff' : '';
}

function extractErrorMsg(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

/* ─── Page ───────────────────────────────────────────────────── */

export default function FloorCalls() {
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-floor-calls'); }, []);

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [calls, setCalls] = useState([]);
  const [resolved, setResolved] = useState([]);
  const [tables, setTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [historyError, setHistoryError] = useState(null);
  const lastGood = useLastGoodData();
  const historyGood = useLastGoodData();
  const { succeed: markLoaded, fail: keepLastGood } = lastGood;
  const { succeed: markHistoryLoaded, fail: keepLastHistory } = historyGood;
  const [tab, setTab] = useState('active');
  const [now, setNow] = useClientNow({ asNumber: true });
  const [reasonFilter, setReasonFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [showNewCall, setShowNewCall] = useState(false);
  const [resolveModal, setResolveModal] = useState(null);
  const [resolveNote, setResolveNote] = useState('');
  const [rulebookMode, setRulebookMode] = useState(null);
  const [showChipFills, setShowChipFills] = useState(false);
  const [showConciergeQueue, setShowConciergeQueue] = useState(true);
  const [conciergeCount, setConciergeCount] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState(null);
  const [fillLoadingId, setFillLoadingId] = useState(null);
  const [assignLoadingId, setAssignLoadingId] = useState(null);
  const [runnerWorkload, setRunnerWorkload] = useState([]);
  const [availableRunners, setAvailableRunners] = useState([]);
  const [overdueFills, setOverdueFills] = useState([]);
  const [runnerSlaMinutes, setRunnerSlaMinutes] = useState(5);
  const [urgentFlashBanner, setUrgentFlashBanner] = useState(null);
  const prevPendingIdsRef = useRef(new Set());
  const hasHydratedRef = useRef(false);
  const audioRef = useRef(null);

  // New call form state
  const [newTable, setNewTable] = useState('');
  const [newReason, setNewReason] = useState(floorCallCodeForLabel(DEFAULT_FLOOR_CALL_CATEGORIES[0]));
  // The room's Floor Call Categories (Settings) are the reasons offered here.
  const [roomCategories, setRoomCategories] = useState([...DEFAULT_FLOOR_CALL_CATEGORIES]);
  const roomCategoryLabels = useMemo(
    () => roomCategories.map((label) => String(label)),
    [roomCategories]
  );
  const [newPriority, setNewPriority] = useState('normal');
  const [newDesc, setNewDesc] = useState('');

  const handleCiteRule = useCallback((citation) => {
    if (!citation) return;
    if (rulebookMode === 'resolve') {
      setResolveNote((prev) => (prev.trim() ? `${prev.trim()} ${citation}` : citation));
      setToast({ type: 'success', text: `Cited ${citation}` });
    } else if (rulebookMode === 'new') {
      setNewDesc((prev) => (prev.trim() ? `${prev.trim()} ${citation}` : citation));
      setToast({ type: 'success', text: `Cited ${citation}` });
    }
    setRulebookMode(null);
  }, [rulebookMode]);

  // Toast notification state
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Auth guard
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const parsed = JSON.parse(stored);
      if (!parsed || !parsed.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(parsed);
      setVenueId(parsed.venue_id);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  /* ─── Sound Alert ──────────────────────────────────────────── */

  const playAlert = useCallback((isUrgent = false) => {
    try {
      if (!audioRef.current) {
        audioRef.current = new Audio('data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAAD+/wIA+/8EAPz/AwD+/wEA//8BAAAA//8AAAEA//8BAAAA/v8CAAEA/v8DAAEA/f8EAAIA/P8GAAQA+v8IAAgA9/8MAA4A8/8SABgA7f8bACMA5f8nADEA2v81AEEA0P9GAE8Axf9eAGMAuf92AHsAr/+SAJEAo/+sAKoAmf/EAMMAlP/dAN0AkP/2APYA');
      }
      audioRef.current.currentTime = 0;
      audioRef.current.play().catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(isUrgent ? [250, 100, 250, 100, 250] : [200, 100, 200]);
      }
    } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
  }, []);

  /* ─── API Fetch ────────────────────────────────────────────── */

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/settings?venue_id=${venueId}`, { signal: ctrl.signal });
        const json = await readJson(res);
        if (apiFailed(res, json)) return;
        const cats = cleanFloorCallCategories(apiData(json).floor_call_types);
        setRoomCategories(cats);
        setNewReason((prev) => (cats.some((c) => floorCallCodeForLabel(c) === prev) ? prev : floorCallCodeForLabel(cats[0])));
      } catch (e) {
        if (e?.name !== 'AbortError') console.warn('[floor-calls] categories:', e?.message || e);
      }
    })();
    return () => ctrl.abort();
  }, [venueId]);

  const fetchCalls = useCallback(async (signal) => {
    if (!venueId) return null;
    const sigOpt = signal instanceof AbortSignal ? { signal } : {};
    const targetId = router.query.callId;
    let nextActive = null;
    let nextResolved = null;
    try {
      const responses = await Promise.allSettled([
        commanderFetch(`/api/commander/floor-calls?status=pending,acknowledged,en_route&venue_id=${venueId}`, sigOpt),
        commanderFetch(`/api/commander/floor-calls?status=resolved,cancelled&venue_id=${venueId}&limit=50`, sigOpt),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, sigOpt),
        commanderFetch(`/api/commander/floor/call-fill-status?venue_id=${venueId}`, sigOpt),
      ]);

      const [activeResp, resolvedResp, tablesResp, fillStatusResp] = responses.map(r => r.status === 'fulfilled' ? r.value : null);
      const [activeJson, resolvedJson, tablesJson, fillStatusJson] = await Promise.all([
        readJson(activeResp),
        readJson(resolvedResp),
        readJson(tablesResp),
        readJson(fillStatusResp),
      ]);

      // A handoff link may point outside the queue's most recent 50 rows.
      if (typeof targetId === 'string' && !asArray(activeJson?.data).some(c => c.id === targetId)
          && !asArray(resolvedJson?.data).some(c => c.id === targetId)) {
        const target = await commanderFetch(`/api/commander/floor-calls?id=${encodeURIComponent(targetId)}&venue_id=${venueId}&status=pending,acknowledged,en_route,resolved,cancelled`, sigOpt);
        const payload = await readJson(target);
        const call = target.ok && asArray(payload?.data).find(c => String(c.id) === targetId);
        const list = call && (['resolved', 'cancelled'].includes(call.status) ? resolvedJson : activeJson);
        if (list && Array.isArray(list.data)) list.data = [call, ...list.data];
      }
      if (signal?.aborted) return null;
      if (!activeResp || apiFailed(activeResp, activeJson)) {
        // After the first load a failed refresh keeps the last queue on screen.
        if (!keepLastGood()) setLoadError(apiError(activeResp, activeJson, 'Floor Calls'));
      } else {
        setLoadError(null);
        markLoaded();
        const rawActive = asArray(activeJson?.data);
        const sorted = [...rawActive].sort((a, b) => {
          const pA = PRIORITY_ORDER[a?.priority] ?? 2;
          const pB = PRIORITY_ORDER[b?.priority] ?? 2;
          if (pA !== pB) return pA - pB;
          return new Date(a?.created_at || 0).getTime() - new Date(b?.created_at || 0).getTime();
        });
        nextActive = sorted;
        setCalls(sorted);
      }

      if (!resolvedResp || apiFailed(resolvedResp, resolvedJson)) {
        if (!keepLastHistory()) setHistoryError(apiError(resolvedResp, resolvedJson, 'Call History'));
      } else {
        setHistoryError(null);
        markHistoryLoaded();
        nextResolved = asArray(resolvedJson?.data);
        setResolved(nextResolved);
      }

      if (tablesResp && !apiFailed(tablesResp, tablesJson)) {
        const tData = apiData(tablesJson);
        const tList = asArray(tData.tables).length > 0 ? asArray(tData.tables) : asArray(tablesJson?.data);
        setTables(tList);
      }
      if (fillStatusResp && !apiFailed(fillStatusResp, fillStatusJson)) {
        const fsData = apiData(fillStatusJson);
        if (Array.isArray(fsData.runner_workload)) setRunnerWorkload(fsData.runner_workload);
        if (Array.isArray(fsData.available_runners)) setAvailableRunners(fsData.available_runners);
        if (Array.isArray(fsData.overdue_fills)) setOverdueFills(fsData.overdue_fills);
        if (Number.isInteger(Number(fsData.runner_sla_alert_minutes)) && Number(fsData.runner_sla_alert_minutes) >= 1) {
          setRunnerSlaMinutes(Number(fsData.runner_sla_alert_minutes));
        }
      }
      return nextActive !== null ? { ok: true, activeCalls: nextActive, resolvedCalls: nextResolved || [] } : { ok: false };
    } catch (err) {
      if (err?.name === 'AbortError') return null;
      console.warn('Floor calls fetch error:', err);
      if (!keepLastGood()) setLoadError('Could Not Load Floor Calls');
      if (!keepLastHistory()) setHistoryError('Could Not Load Call History');
      return { ok: false };
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, router.query.callId, markLoaded, keepLastGood, markHistoryLoaded, keepLastHistory]);

  useCommanderSync(venueId, () => fetchCalls(), { entities: ['floor_calls', 'tables', 'settings'] });

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchCalls(controller.signal);
    const poll = setInterval(() => fetchCalls(controller.signal), 30000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      controller.abort();
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [venueId, fetchCalls, setNow]);

  const urgentCueIds = useMemo(() => {
    const ids = [];
    for (const c of calls) {
      if (c && c.status === 'pending' && c.priority === 'urgent') ids.push(`call:${c.id}`);
    }
    for (const f of overdueFills) {
      if (f && f.call_id) ids.push(`fill:${f.call_id}`);
    }
    return ids;
  }, [calls, overdueFills]);

  const urgentCue = useUrgentAlertCue({
    urgentIds: urgentCueIds,
    ready: !loading,
    storageKey: venueId ? `commander_floor_calls_sound_${venueId}` : 'commander_floor_calls_sound',
  });

  // Sound + visual banner when new pending or urgent calls arrive
  useEffect(() => {
    const pendingList = calls.filter(c => c.status === 'pending');
    const currentIds = new Set(pendingList.map(c => c.id));

    if (hasHydratedRef.current) {
      const newlyArrived = pendingList.filter(c => !prevPendingIdsRef.current.has(c.id));
      if (newlyArrived.length > 0) {
        const urgentNew = newlyArrived.find(c => c.priority === 'urgent');
        if (urgentCue.soundEnabled) {
          playAlert(Boolean(urgentNew));
          busEmit.screenShake(urgentNew ? 'high' : 'medium');
        }
        if (urgentNew) {
          const rLabel = reasonCfg(urgentNew.reason).label;
          setUrgentFlashBanner(`Urgent Call At Table ${urgentNew.table_number}: ${rLabel}`);
        }
      }
    } else if (!loading) {
      hasHydratedRef.current = true;
    }

    prevPendingIdsRef.current = currentIds;
  }, [calls, urgentCue.soundEnabled, loading, playAlert]);

  useEffect(() => {
    if (!urgentFlashBanner) return;
    const t = setTimeout(() => setUrgentFlashBanner(null), 8000);
    return () => clearTimeout(t);
  }, [urgentFlashBanner]);

  const handleWriteReconcile = useCallback(async (pending) => {
    const meta = pending?.meta;
    if (!meta) return { confirmed: false };
    const fresh = await fetchCalls();
    if (!fresh || !fresh.ok) {
      return { confirmed: false, message: 'Connection Interrupted - Confirming Whether Action Landed...' };
    }
    const check = reconcilePendingFloorAction(meta, fresh);
    if (check.verdict === 'landed') {
      broadcastChange('floor_calls');
      setToast({ type: 'success', text: `Connection Restored: ${pending.actionLabel} Confirmed` });
      return { confirmed: true, message: `Connection Restored: ${pending.actionLabel} Confirmed` };
    }
    if (check.verdict === 'superseded') {
      setToast({ type: 'error', text: 'Connection Restored: Another Operator Already Updated This Call' });
      return { confirmed: true, message: 'Connection Restored: Another Operator Already Updated This Call' };
    }
    return { confirmed: false, message: 'Connection Restored - Action Did Not Land Yet' };
  }, [fetchCalls]);

  const writeRecovery = useFloorWriteRecovery({ onReconcile: handleWriteReconcile });

  /* ─── Actions ──────────────────────────────────────────────── */

  const updateCall = useCallback(async (id, status, resolution, undoToken, idempotencyKeyOverride) => {
    if (actionLoadingId) return false;
    setActionLoadingId(id);
    const idempotencyKey = idempotencyKeyOverride || createIdempotencyKey('floor-call-update');
    const targetCall = calls.find((c) => String(c.id) === String(id)) || null;
    const actionLabelMap = {
      acknowledged: 'Claim',
      en_route: 'Mark En Route',
      pending: 'Release',
      resolved: 'Resolve',
      cancelled: 'Cancel',
    };
    const actionDesc = `${actionLabelMap[status] || 'Update'} ${targetCall ? `Table ${targetCall.table_number}` : 'Floor Call'}`;
    try {
      const res = await commanderFetch('/api/commander/floor-calls', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({ id, status, resolution, undo_token: undoToken }),
      });
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        writeRecovery.recordInterrupted({
          actionLabel: actionDesc,
          operationKey: idempotencyKey,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: {
            actionType: 'update',
            callId: id,
            targetStatus: status,
            resolution,
            undoToken,
            createdAt: Date.now(),
          },
        });
        return false;
      }
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (res.status === 409) await fetchCalls();
        const msg = extractErrorMsg(json, `Update Failed (${res.status})`);
        setToast({ type: 'error', text: msg });
        return false;
      }
      writeRecovery.clear();
      await fetchCalls();
      broadcastChange('floor_calls');
      const labels = {
        acknowledged: 'Call Claimed',
        en_route: 'Marked En Route',
        pending: 'Call Released To Queue',
        resolved: 'Call Resolved',
        cancelled: 'Call Cancelled',
      };
      setToast({ type: 'success', text: labels[status] || 'Call Updated' });
      if (status === 'resolved') busEmit.celebration('confetti');
      return json;
    } catch (err) {
      console.warn(err);
      if (isOfflineNetworkError(err) || isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: actionDesc,
          operationKey: idempotencyKey,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: {
            actionType: 'update',
            callId: id,
            targetStatus: status,
            resolution,
            undoToken,
            createdAt: Date.now(),
          },
        });
      } else {
        setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
      }
      return false;
    } finally {
      setActionLoadingId(null);
    }
  }, [actionLoadingId, calls, fetchCalls, writeRecovery]);

  const advanceFillStage = useCallback(async (call, nextStage, idempotencyKeyOverride) => {
    if (!call?.id || !nextStage || fillLoadingId) return false;
    setFillLoadingId(call.id);
    const idempotencyKey = idempotencyKeyOverride || createIdempotencyKey('floor-fill-stage');
    const stepMeta = FILL_HANDOFF_STEPS.find((s) => s.key === nextStage);
    const actionDesc = `Chip Fill Table ${call.table_number} (${stepMeta?.label || nextStage})`;
    try {
      const res = await commanderFetch('/api/commander/floor/call-fill-status', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          call_id: call.id,
          stage: nextStage,
        }),
      });
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        writeRecovery.recordInterrupted({
          actionLabel: actionDesc,
          operationKey: idempotencyKey,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: {
            actionType: 'fill_status',
            callId: call.id,
            tableNumber: call.table_number,
            targetFillStage: nextStage,
            createdAt: Date.now(),
          },
        });
        return false;
      }
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (res.status === 409) await fetchCalls();
        setToast({ type: 'error', text: extractErrorMsg(json, 'Failed To Update Chip Fill Handoff') });
        return false;
      }
      writeRecovery.clear();
      await fetchCalls();
      broadcastChange('floor_calls');
      broadcastChange('cashier');
      setToast({ type: 'success', text: `Table ${call.table_number} Chip Fill: ${stepMeta?.label || 'Updated'}` });
      return true;
    } catch (err) {
      console.warn(err);
      if (isOfflineNetworkError(err) || isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: actionDesc,
          operationKey: idempotencyKey,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: {
            actionType: 'fill_status',
            callId: call.id,
            tableNumber: call.table_number,
            targetFillStage: nextStage,
            createdAt: Date.now(),
          },
        });
      } else {
        setToast({ type: 'error', text: 'Failed To Update Chip Fill Handoff' });
      }
      return false;
    } finally {
      setFillLoadingId(null);
    }
  }, [fillLoadingId, fetchCalls, writeRecovery]);

  const assignRunner = useCallback(async (call, runnerId, runnerName = '', idempotencyKeyOverride = null) => {
    if (!call?.id || !runnerId || assignLoadingId) return false;
    setAssignLoadingId(call.id);
    const idempotencyKey = idempotencyKeyOverride || createIdempotencyKey('floor-fill-runner');
    const actionDesc = `Assign Runner Table ${call.table_number}`;
    try {
      const res = await commanderFetch('/api/commander/floor/call-fill-status', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          action: 'assign_runner',
          call_id: call.id,
          runner_id: runnerId,
          runner_name: runnerName,
        }),
      });
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        writeRecovery.recordInterrupted({
          actionLabel: actionDesc,
          operationKey: idempotencyKey,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: {
            actionType: 'assign_runner',
            callId: call.id,
            tableNumber: call.table_number,
            runnerId,
            runnerName,
            createdAt: Date.now(),
          },
        });
        return false;
      }
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (res.status === 409) await fetchCalls();
        setToast({ type: 'error', text: extractErrorMsg(json, 'Failed To Assign Chip Runner') });
        return false;
      }
      writeRecovery.clear();
      await fetchCalls();
      broadcastChange('floor_calls');
      const assignedName = apiData(json).fill_status?.runner_name || runnerName || 'Runner';
      setToast({ type: 'success', text: `Table ${call.table_number} Assigned To ${assignedName}` });
      return true;
    } catch (err) {
      console.warn(err);
      if (isOfflineNetworkError(err) || isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: actionDesc,
          operationKey: idempotencyKey,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: {
            actionType: 'assign_runner',
            callId: call.id,
            tableNumber: call.table_number,
            runnerId,
            runnerName,
            createdAt: Date.now(),
          },
        });
      } else {
        setToast({ type: 'error', text: 'Failed To Assign Chip Runner' });
      }
      return false;
    } finally {
      setAssignLoadingId(null);
    }
  }, [assignLoadingId, fetchCalls, writeRecovery]);

  const createCall = useCallback(async (overridePayload = null, idempotencyKeyOverride = null) => {
    const rawTable = overridePayload ? overridePayload.table_number : newTable;
    const rawReason = overridePayload ? overridePayload.reason : newReason;
    const rawPriority = overridePayload ? overridePayload.priority : newPriority;
    const rawDesc = overridePayload ? overridePayload.description : newDesc.trim();
    if (!rawTable || submitting) return;
    const parsedTable = parseInt(rawTable, 10);
    if (!Number.isFinite(parsedTable) || parsedTable <= 0) {
      setToast({ type: 'error', text: 'Please Enter A Valid Table Number' });
      return;
    }
    const idempotencyKey = idempotencyKeyOverride || createIdempotencyKey('floor-call-create');
    const body = {
      venue_id: venueId,
      table_number: parsedTable,
      reason: rawReason,
      priority: rawPriority,
      description: rawDesc,
      called_by: staff?.display_name || staff?.name || 'Staff',
    };
    setSubmitting(true);
    try {
      const wr = await resilientWrite(
        '/api/commander/floor-calls',
        {
          method: 'POST',
          headers: { 'X-Idempotency-Key': idempotencyKey },
          body,
        },
        {
          actionType: 'floor_call',
          label: `Floor Call Table ${parsedTable} (${rawReason})`,
        }
      );
      if (!wr.ok) {
        if (wr.status === 0 || wr.status === 502 || wr.status === 503 || wr.status === 504) {
          writeRecovery.recordInterrupted({
            actionLabel: `Create Floor Call For Table ${parsedTable}`,
            operationKey: idempotencyKey,
            message: 'Connection Interrupted - Confirming Whether Action Landed...',
            meta: {
              actionType: 'create',
              tableNumber: parsedTable,
              reason: rawReason,
              payload: body,
              createdAt: Date.now(),
            },
          });
          return;
        }
        setToast({ type: 'error', text: wr.error || 'Failed To Create Floor Call' });
        return;
      }
      writeRecovery.clear();
      setShowNewCall(false);
      setNewTable('');
      setNewReason(floorCallCodeForLabel(roomCategories[0]));
      setNewPriority('normal');
      setNewDesc('');
      if (wr.queuedOffline) {
        setToast({
          type: 'success',
          text: `Offline - Floor Call For Table ${parsedTable} Queued For Auto-Sync`,
        });
        return;
      }
      await fetchCalls();
      broadcastChange('floor_calls');
      setToast({
        type: 'success',
        text: wr.data?.duplicate ? 'Floor Call Already Active For This Table' : `Floor Call Created For Table ${parsedTable}`,
      });
    } catch (err) {
      console.warn(err);
      if (isOfflineNetworkError(err) || isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: `Create Floor Call For Table ${parsedTable}`,
          operationKey: idempotencyKey,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: {
            actionType: 'create',
            tableNumber: parsedTable,
            reason: rawReason,
            payload: body,
            createdAt: Date.now(),
          },
        });
      } else {
        setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
      }
    } finally {
      setSubmitting(false);
    }
  }, [newTable, newReason, newPriority, newDesc, submitting, venueId, staff, roomCategories, fetchCalls, writeRecovery]);

  const handleRetryWriteRecovery = useCallback(async (pending) => {
    const meta = pending?.meta;
    if (!meta) return;
    if (meta.actionType === 'update') {
      await updateCall(meta.callId, meta.targetStatus, meta.resolution, meta.undoToken, pending.operationKey);
    } else if (meta.actionType === 'create' && meta.payload) {
      await createCall(meta.payload, pending.operationKey);
    } else if (meta.actionType === 'fill_status') {
      await advanceFillStage({ id: meta.callId, table_number: meta.tableNumber }, meta.targetFillStage, pending.operationKey);
    } else if (meta.actionType === 'assign_runner') {
      await assignRunner({ id: meta.callId, table_number: meta.tableNumber }, meta.runnerId, meta.runnerName, pending.operationKey);
    }
  }, [updateCall, createCall, advanceFillStage, assignRunner]);

  // Refresh the live queue immediately whenever browser connectivity returns.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onOnline = () => {
      fetchCalls();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [fetchCalls]);

  const handleResolve = async () => {
    if (!resolveModal || submitting) return;
    const resolvedCall = resolveModal;
    setSubmitting(true);
    const ok = await updateCall(resolvedCall.id, 'resolved', resolveNote.trim() || 'Resolved');
    setSubmitting(false);
    if (ok) {
      setResolveModal(null);
      setResolveNote('');
      if (ok.undo_token) pushUndoAction({
        label: `Resolved Floor Call (Table ${resolvedCall.table_number})`,
        detail: 'Tap Undo Within 15s To Re-Open Call',
        onUndo: async () => Boolean(await updateCall(resolvedCall.id, 'pending', undefined, ok.undo_token)),
      });
    }
  };

  const handleCancelCall = (call) => {
    requestConfirm(
      `Cancel Floor Call For Table ${call.table_number}?`,
      () => updateCall(call.id, 'cancelled', 'Cancelled By Floor'),
      { confirmLabel: 'Cancel Call', cancelLabel: 'Keep Call', variant: 'danger' }
    );
  };

  const handleMarkDelivered = async (call) => {
    await updateCall(call.id, 'resolved', 'Delivered By Runner');
  };

  // Hardware QR Scan on Floor Calls -> matches active table/player calls and offers 1-Tap Resolve
  const [scannedFloorAction, setScannedFloorAction] = useState(null);
  const callsRef = useRef(calls);
  callsRef.current = calls;

  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      // Runner / Staff Badge QR Scan -> surfaces open runner/chip-fill calls for 1-Tap Delivery Confirmation
      if (parsed?.kind === 'staff_badge' || /^STAFF-/i.test(String(parsed?.code || parsed?.raw || ''))) {
        const badgeCode = parsed.code || parsed.raw;
        if (!badgeCode) return;
        event.preventDefault();
        try {
          const vRes = await commanderFetch('/api/commander/staff/verify-pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ venue_id: venueId, qr_code: badgeCode, purpose: 'runner_delivery' }),
          });
          const vJson = await readJson(vRes);
          const verifiedStaff = apiData(vJson).staff || vJson?.staff || null;
          if (!vRes.ok || !vJson?.success || !verifiedStaff) {
            playScanTone('error');
            setScannedFloorAction({ error: 'Staff Badge Not Recognized For This Club' });
            return;
          }
          const runnerCalls = (callsRef.current || []).filter((c) =>
            ['chip_fill', 'food', 'drink', 'service', 'floor_call', 'security'].includes(String(c.reason || '').toLowerCase()),
          );
          playScanTone('staff_override');
          recordScanTelemetry({
            venueId,
            eventType: 'runner_qr_deliver',
            message: `Runner Badge Scan: ${verifiedStaff.display_name || verifiedStaff.name || 'Staff'}`,
            metadata: { staff_id: verifiedStaff.id || null, open_calls: runnerCalls.length },
          });
          setScannedFloorAction({
            memberName: `${verifiedStaff.display_name || verifiedStaff.name || 'Staff'} (Runner Badge)`,
            seatedTable: null,
            matchedCalls: runnerCalls.slice(0, 5),
            isRunnerBadge: true,
          });
        } catch {
          playScanTone('error');
          setScannedFloorAction({ error: 'Could Not Verify Staff Badge' });
        }
        return;
      }
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
        });
        const json = await readJson(res);
        const scanPayload = apiData(json);
        const member = scanPayload.member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          const serverErr =
            (typeof json?.error === 'string' && json.error.trim()) ||
            (json?.error && typeof json.error.message === 'string' && json.error.message.trim()) ||
            'Member Card Not Found';
          setScannedFloorAction({ error: serverErr });
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
        const normName = fullName.toLowerCase();
        // Use authoritative active_table_number returned directly by /api/commander/members/scan
        // (works for all staff roles including security without hitting table-scoped /dealer/sessions).
        const rawTable = scanPayload.active_table_number ?? member.active_table_number ?? null;
        const seatedTable = rawTable !== null && rawTable !== undefined ? Number(rawTable) : null;

        const activeCalls = callsRef.current || [];
        const matchedCalls = activeCalls.filter((c) => {
          if (seatedTable != null && Number(c.table_number) === seatedTable) return true;
          const desc = `${c.description || ''} ${c.called_by || ''}`.toLowerCase();
          return normName && desc.includes(normName);
        });
        playScanTone(matchedCalls.length > 0 ? 'success' : 'alert');
        recordScanTelemetry({
          venueId,
          eventType: 'floor_call_qr_scan',
          message: `Floor Calls QR Scan: ${fullName}${seatedTable ? ` (Table ${seatedTable})` : ''}`,
          memberId: member.id,
          tableNumber: seatedTable,
        });
        setScannedFloorAction({
          memberName: fullName,
          seatedTable,
          matchedCalls,
        });
      } catch {
        playScanTone('error');
        setScannedFloorAction({ error: 'Could Not Verify Member Card' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId]);

  /* ─── Derived Data ─────────────────────────────────────────── */

  const filtered = calls.filter(c => {
    if (reasonFilter !== 'all' && (c.reason === 'floor_request' ? 'floor_assistance' : c.reason) !== reasonFilter) return false;
    if (priorityFilter !== 'all' && c.priority !== priorityFilter) return false;
    return true;
  });

  const followedCall = useRef(null);
  const followedTable = useRef(null);
  useEffect(() => {
    if (!router.isReady) return;
    const requestedTab = String(router.query.tab || '').trim().toLowerCase();
    if (requestedTab === 'runner' || requestedTab === 'active' || requestedTab === 'history') {
      setTab(requestedTab);
    }
    const tableParam = typeof router.query.table === 'string' ? router.query.table.trim() : '';
    if (tableParam && !newTable) {
      setNewTable(tableParam);
    }
  }, [router.isReady, router.query.tab, router.query.table]);

  useEffect(() => {
    const id = router.query.callId;
    if (!router.isReady || !id || !venueId || loading) return;
    const key = `${venueId}:${id}`;
    if (followedCall.current === key) return;
    const requestedTab = String(router.query.tab || '').trim().toLowerCase();
    const inActive = calls.some(c => String(c.id) === id);
    const inRunner = calls.some(c => String(c.id) === id && (RUNNER_REASONS.has(c.reason) || Boolean(c.fill_status)));
    const targetTab = (requestedTab === 'runner' && inRunner) ? 'runner'
      : inActive ? 'active'
      : resolved.some(c => String(c.id) === id) ? 'history' : null;
    if (!targetTab) {
      if (loadError || historyError) return;
      followedCall.current = key;
      setToast({ type: 'error', text: 'Call Is No Longer In This Room Queue Or Recent History' });
      return;
    }
    if (tab !== targetTab) { setTab(targetTab); return; }
    const target = document.getElementById(`floor-call-${id}`);
    if (target) { target.focus(); followedCall.current = key; }
  }, [router.isReady, router.query.callId, router.query.tab, venueId, calls, resolved, tab, loading, loadError, historyError]);

  useEffect(() => {
    const tableParam = typeof router.query.table === 'string' ? router.query.table.trim() : '';
    if (!router.isReady || !tableParam || router.query.callId || !venueId || loading) return;
    const key = `${venueId}:table:${tableParam}`;
    if (followedTable.current === key) return;
    const requestedTab = String(router.query.tab || '').trim().toLowerCase();
    const activeMatch = calls.find(c => String(c.table_number) === tableParam);
    const runnerMatch = calls.find(c => String(c.table_number) === tableParam && (RUNNER_REASONS.has(c.reason) || Boolean(c.fill_status)));
    const historyMatch = resolved.find(c => String(c.table_number) === tableParam);
    const matched = (requestedTab === 'runner' && runnerMatch) ? runnerMatch : (activeMatch || historyMatch);
    if (!matched) {
      if (loadError || historyError) return;
      followedTable.current = key;
      return;
    }
    const targetTab = (requestedTab === 'runner' && runnerMatch) ? 'runner'
      : activeMatch ? 'active' : 'history';
    if (tab !== targetTab) { setTab(targetTab); return; }
    const el = document.getElementById(`floor-call-${matched.id}`);
    if (el) {
      el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      el.focus();
      followedTable.current = key;
    }
  }, [router.isReady, router.query.table, router.query.callId, router.query.tab, venueId, calls, resolved, tab, loading, loadError, historyError]);

  const runnerCalls = calls.filter(c => RUNNER_REASONS.has(c.reason) || Boolean(c.fill_status));

  const pendingCount = calls.filter(c => c.status === 'pending').length;
  const urgentCount = calls.filter(c => c.priority === 'urgent' && c.status === 'pending').length;
  // Exclude cancelled calls from Avg Response so 0-second cancellations never deflate KPIs
  const resolvedOnly = resolved.filter(c => c && c.status !== 'cancelled');
  const avgResponse = resolvedOnly.length > 0
    ? Math.round(resolvedOnly.reduce((s, c) => s + responseSeconds(c), 0) / resolvedOnly.length)
    : 0;

  const sortedTables = [...tables]
    .filter(t => t && t.table_number != null)
    .sort((a, b) => Number(a.table_number) - Number(b.table_number));
  const activeTables = sortedTables.filter(t =>
    t.status === 'in_use' || (Array.isArray(t.commander_games) && t.commander_games.some(g => g && g.status !== 'closed'))
  );
  const pickerTables = activeTables.length > 0 ? activeTables : sortedTables;

  if (!staff) {
    return (
      <CommanderLayout title={`Floor Calls${pendingCount > 0 ? ` (${pendingCount})` : ''}`} backHref="/commander/dashboard?card=floor">
        <div style={{ minHeight: '100vh', background: '#040D18', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Loader2 size={32} color="#1054AE" style={{ animation: 'spin 1s linear infinite' }} />
        </div>
      </CommanderLayout>
    );
  }

  /* ─── Render ───────────────────────────────────────────────── */

  return (
    <CommanderLayout title={`Floor Calls${pendingCount > 0 ? ` (${pendingCount})` : ''}`} backHref="/commander/dashboard?card=floor">
      <SEOHead title="Commander - Floor Calls" description="Club Commander Floor Call Management." noindex={true} />
      <div style={{ minHeight: '100vh', background: '#040D18', color: '#F2F7FF', fontFamily: 'Inter, sans-serif' }}>

        {/* ── Header Bar ───────────────────────────────── */}
        <div data-page-bar="" style={{ background: '#040D18', borderBottom: '1px solid #2A4560', padding: '8px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div role="status">
            <p style={{ fontSize: 13, fontWeight: 700, color: '#BDD0E2', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bell size={18} color={pendingCount > 0 ? '#EF4444' : '#1054AE'} aria-hidden="true" />
              {loading ? 'Loading Calls' : loadError ? 'Queue Unavailable' : pendingCount > 0 ? (
                <span style={{ fontSize: 13, fontWeight: 700, background: '#EF4444', color: '#fff', borderRadius: 12, padding: '2px 10px', minWidth: 22, textAlign: 'center' }}>
                  {pendingCount} Pending
                </span>
              ) : 'No Pending Calls'}
            </p>
            {urgentCount > 0 && (
              <p style={{ fontSize: 12, color: '#EF4444', fontWeight: 700, margin: '3px 0 0', animation: 'pulse-text 1.5s ease-in-out infinite' }}>
                {urgentCount} Urgent {urgentCount === 1 ? 'Call' : 'Calls'} Waiting
              </p>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <SatinButton variant="secondary"
              type="button"
              onClick={() => setShowConciergeQueue((prev) => !prev)}
              aria-pressed={showConciergeQueue}
              style={{ height: 44, padding: '0 14px', borderRadius: 10, color: '#F2F7FF', border: `1px solid ${showConciergeQueue ? '#1054AE' : '#445E77'}`, fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <QrCode size={16} color="#1054AE" />
              QR Table Concierge
              {conciergeCount > 0 && (
                <span style={{
                  fontSize: 12, fontWeight: 800, padding: '1px 7px', borderRadius: 999,
                  background: '#0C55C0', color: '#FFFFFF', border: '1px solid #1054AE',
                }}>
                  {conciergeCount}
                </span>
              )}
            </SatinButton>
            <SatinButton variant="secondary"
              type="button"
              onClick={() => setShowChipFills(true)}
              style={{ height: 44, padding: '0 14px', borderRadius: 10, color: '#F2F7FF', border: '1px solid #445E77', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <Coins size={16} /> Chip Runner / Fills
            </SatinButton>
            <SatinButton variant="secondary"
              type="button"
              onClick={() => setRulebookMode('browse')}
              style={{ height: 44, padding: '0 14px', borderRadius: 10, color: '#F2F7FF', border: '1px solid #445E77', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <BookOpen size={16} /> TDA Rulebook
            </SatinButton>
            <SatinButton variant="primary"
              type="button"
              onClick={() => setShowNewCall(true)}
              style={{ height: 44, padding: '0 14px', borderRadius: 10, color: '#fff', border: '1px solid #1054AE', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <Plus size={16} /> New Call
            </SatinButton>
            <FloorPhoneAlerts venueId={venueId} staff={staff} calls={calls} onNotice={setToast} />
            <SatinButton
              variant="secondary"
              size="sm"
              pressed={urgentCue.soundEnabled}
              onClick={urgentCue.toggleSound}
              aria-label={urgentCue.soundEnabled ? 'Sound Alerts On' : 'Sound Alerts Muted'}
              style={{
                minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700,
                color: urgentCue.soundEnabled ? '#F2F7FF' : '#9FB3C8',
              }}
            >
              {urgentCue.soundEnabled ? <Volume2 size={16} color="#F2F7FF" aria-hidden="true" /> : <VolumeX size={16} color="#9FB3C8" aria-hidden="true" />}
              {urgentCue.soundEnabled ? 'Sound Alerts On' : 'Sound Alerts Muted'}
            </SatinButton>
            <button type="button" onClick={() => fetchCalls()} style={iconBtnStyle} aria-label="Refresh">
              <RefreshCw size={18} color="#BDD0E2" />
            </button>
            <PageHelp
              title="Floor Calls"
              summary="Requests From Tables For A Floor Person: Rulings, Seat Changes, Chips And Service. New Calls Arrive Live With A Sound Alert You Can Mute. Claim A Call When You Go, Then Resolve It. History Keeps Every Resolved Call."
            />
          </div>
        </div>

        {/* ── Loud-Room Screen-Edge Urgent Flash Ring & Live Region ── */}
        {urgentCue.flashing && (
          <div
            data-urgent-flash-ring="true"
            aria-hidden="true"
            className={urgentCue.reducedMotion ? 'cmd-urgent-flash-ring--reduced' : 'cmd-urgent-flash-ring'}
          />
        )}
        <div
          aria-live="assertive"
          aria-atomic="true"
          style={{
            position: 'absolute',
            width: 1,
            height: 1,
            padding: 0,
            margin: -1,
            overflow: 'hidden',
            clip: 'rect(0, 0, 0, 0)',
            whiteSpace: 'nowrap',
            border: 0,
          }}
        >
          {urgentCue.flashing ? urgentCue.announcement : ''}
        </div>

        {/* ── Mid-Action Reconnect Recovery Banner ─────── */}
        {writeRecovery.state && (
          <div style={{ padding: '10px 16px 0' }}>
            <FloorWriteRecoveryBanner
              state={writeRecovery.state}
              onRetry={handleRetryWriteRecovery}
              onDismiss={writeRecovery.dismiss}
            />
          </div>
        )}

        {/* ── Live Urgent Flash Alert Banner ──────────── */}
        {urgentFlashBanner && (
          <div role="alert" style={{
            background: 'rgba(239,68,68,0.18)', borderBottom: '1px solid rgba(239,68,68,0.5)',
            padding: '10px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
              <AlertTriangle size={16} color="#EF4444" />
              <span>{urgentFlashBanner}</span>
            </div>
            <button type="button" onClick={() => setUrgentFlashBanner(null)} aria-label="Dismiss Alert" style={{ background: 'none', border: 'none', color: '#F2F7FF', cursor: 'pointer', padding: 4 }}>
              <X size={16} />
            </button>
          </div>
        )}

        {/* ── Scanned Player QR Floor-Call Quick Action Bar ── */}
        {scannedFloorAction && (
          <div
            data-testid="floor-calls-qr-action-bar"
            style={{
              background: '#0A1829',
              borderBottom: '1px solid #1054AE',
              padding: '12px 16px',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            {scannedFloorAction.error ? (
              <span style={{ color: '#EF4444', fontSize: 13, fontWeight: 700 }}>{scannedFloorAction.error}</span>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, flex: 1 }}>
                <QrCode size={18} color="#F2F7FF" />
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
                    {scannedFloorAction.memberName}
                    {scannedFloorAction.seatedTable ? ` · Table ${scannedFloorAction.seatedTable}` : ''}
                  </div>
                  <div style={{ fontSize: 12, color: '#BDD0E2' }}>
                    {scannedFloorAction.matchedCalls.length > 0
                      ? `${scannedFloorAction.matchedCalls.length} Active Floor Call${scannedFloorAction.matchedCalls.length === 1 ? '' : 's'} Found`
                      : 'No Active Floor Call Matching This Player Right Now'}
                  </div>
                </div>
                {scannedFloorAction.matchedCalls.slice(0, 2).map((c) => (
                  <SatinButton
                    key={c.id}
                    variant="primary"
                    size="sm"
                    onClick={async () => {
                      const ok = await updateCall(c.id, 'resolved', `Fulfilled Via QR Scan (${scannedFloorAction.memberName})`);
                      if (ok !== false) setScannedFloorAction(null);
                    }}
                    className="text-xs px-3 py-1.5 font-bold"
                  >
                    Fulfill Table {c.table_number} ({c.reason || 'Call'})
                  </SatinButton>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => setScannedFloorAction(null)}
              aria-label="Dismiss Floor QR Bar"
              style={{ background: 'none', border: 'none', color: '#9FB3C8', cursor: 'pointer', padding: 4 }}
            >
              <X size={16} />
            </button>
          </div>
        )}

        {/* ── Tabs ─────────────────────────────────────── */}
        <div style={{ display: 'flex', background: 'var(--sd-surface-base, #040D18)', borderBottom: '1px solid var(--sd-border, #2A4560)' }}>
          {[
            { key: 'active', label: loading || loadError ? 'Live Queue' : `Live Queue (${calls.length})`, color: 'var(--sd-danger-ink, #EF4444)' },
            { key: 'runner', label: loading || loadError ? 'Runner Queue' : `Runner Queue (${runnerCalls.length})`, color: 'var(--sd-text, #F2F7FF)' },
            { key: 'history', label: loading || historyError ? 'History' : `History (${resolved.length})`, color: 'var(--sd-text, #F2F7FF)' },
          ].map(t => (
            <button
              type="button"
              key={t.key}
              onClick={() => setTab(t.key)}
              style={{
                flex: 1, padding: '12px 0', fontSize: 13, fontWeight: 700, textAlign: 'center',
                background: 'transparent', border: 'none', cursor: 'pointer',
                color: tab === t.key ? t.color : 'var(--sd-muted, #9FB3C8)',
                borderBottom: tab === t.key ? `2px solid ${t.color}` : '2px solid transparent',
                marginBottom: -1,
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* ── Filters (active tab only) ────────────────── */}
        {tab === 'active' && (
          <details style={{ padding: '10px 16px', background: 'var(--sd-surface-subtle, #102438)', borderBottom: '1px solid var(--sd-border, #344e65)' }}>
            <summary style={{ cursor: 'pointer', fontWeight: 650, minHeight: 44, display: 'flex', alignItems: 'center', color: 'var(--sd-text, #F2F7FF)' }}>Filter Calls{priorityFilter !== 'all' || reasonFilter !== 'all' ? ' (Active)' : ''}</summary>
          <div style={{ padding: '10px 16px 6px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {/* Priority filter pills */}
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', flexWrap: 'nowrap' }}>
              {[
                { key: 'all', label: 'All Priorities', color: 'var(--sd-text, #F2F7FF)' },
                { key: 'urgent', label: 'Urgent', color: 'var(--sd-danger-ink, #EF4444)' },
                { key: 'high', label: 'High', color: 'var(--sd-text, #F2F7FF)' },
                { key: 'normal', label: 'Normal', color: 'var(--sd-text, #F2F7FF)' },
                { key: 'low', label: 'Low', color: 'var(--sd-muted, #9FB3C8)' },
              ].map(p => (
                <SatinButton variant={priorityFilter === p.key ? 'primary' : 'secondary'}
                  type="button"
                  key={p.key}
                  onClick={() => setPriorityFilter(p.key)}
                  style={{ minHeight: 44, padding: '6px 12px', borderRadius: 20, fontSize: 12, fontWeight: 700, color: priorityFilter === p.key ? '#FFFFFF' : '#BDD0E2', border: `1px solid ${priorityFilter === p.key ? p.color : '#2A4560'}`, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
                >
                  {p.label}
                </SatinButton>
              ))}
            </div>

            {/* Category filter pills */}
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', flexWrap: 'nowrap' }}>
              {[
                { key: 'all', label: 'All Reasons' },
                ...Object.entries(REASON_CONFIG).map(([k, v]) => ({ key: k, label: v.label })),
              ].map(f => (
                <SatinButton variant={reasonFilter === f.key ? 'primary' : 'secondary'}
                  type="button"
                  key={f.key}
                  onClick={() => setReasonFilter(f.key)}
                  style={{ padding: '6px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600, color: reasonFilter === f.key ? '#fff' : '#BDD0E2', border: `1px solid ${reasonFilter === f.key ? '#1054AE' : '#2A4560'}`, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
                >
                  {f.label}
                </SatinButton>
              ))}
            </div>
          </div>
          </details>
        )}

        {/* ── Content ──────────────────────────────────── */}
        <FloorDataStatus lastGood={tab === 'history' ? historyGood : lastGood} onRetry={() => fetchCalls()} />
        {loading ? (
          <div style={{ padding: '80px 0', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Loader2 size={32} color="#1054AE" style={{ animation: 'spin 1s linear infinite' }} />
          </div>
        ) : (tab === 'history' ? historyError : loadError) ? (
          <div style={{ padding: '16px' }}>
            <LoadError message={tab === 'history' ? historyError : loadError} onRetry={() => fetchCalls()} />
          </div>
        ) : (
          <div style={{ padding: '10px 16px 100px' }}>

            {/* ━━━ ACTIVE TAB ━━━ */}
            {tab === 'active' && (
              filtered.length === 0 ? (
                <div style={{ padding: '60px 0', textAlign: 'center' }}>
                  <div style={{ width: 64, height: 64, borderRadius: 32, background: 'rgba(16, 84, 174,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
                    <Check size={28} color="#1054AE" />
                  </div>
                  <p style={{ fontSize: 18, fontWeight: 700, color: '#fff', margin: '0 0 4px' }}>{calls.length ? 'No Matching Calls' : 'All Clear'}</p>
                  <p style={{ fontSize: 13, color: '#9FB3C8', margin: 0 }}>{calls.length ? 'Change The Priority Or Reason To See More Calls.' : 'No Active Floor Calls'}</p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {filtered.map(call => {
                    const pCfg = PRIORITY_CONFIG[call.priority] || PRIORITY_CONFIG.normal;
                    const sCfg = STATUS_CONFIG[call.status] || STATUS_CONFIG.pending;
                    const rCfg = reasonCfg(call.reason);
                    const StatusIcon = sCfg.icon;
                    const ReasonIcon = rCfg.icon;
                    const waitSec = elapsedSeconds(call.created_at, now);
                    const isSlaCrit = waitSec >= SLA_CRIT_SEC;
                    const isSlaWarn = !isSlaCrit && waitSec >= SLA_WARN_SEC;
                    const isUrgent = (call.priority === 'urgent' && call.status === 'pending') || isSlaCrit;
                    const claimedByOther = call.responded_by && !(call.claimed_by_me ?? String(call.responded_by) === String(staff.id || staff.user_id || staff.linked_user_id));
                    const isBusy = actionLoadingId === call.id || Boolean(claimedByOther);
                    const responderName = getResponderDisplay(call);

                    return (
                      <div
                        key={call.id}
                        id={`floor-call-${call.id}`} tabIndex={-1}
                        style={{
                          background: '#0A1829', borderRadius: 14, overflow: 'hidden',
                          border: `1px solid ${isUrgent ? 'rgba(239,68,68,0.65)' : isSlaWarn ? 'rgba(16, 84, 174,0.5)' : '#2A4560'}`,
                          animation: isUrgent ? 'urgent-pulse 2s ease-in-out infinite' : 'none',
                        }}
                      >
                        {/* Card body */}
                        <div style={{ padding: '14px 16px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 18, fontWeight: 800, color: '#fff' }}>
                                {Number(call.table_number) > 0 ? `Table ${call.table_number}` : 'Desk / Kiosk'}
                              </span>
                              <span style={{
                                fontSize: 12, fontWeight: 700, padding: '3px 8px', borderRadius: 6,
                                background: pCfg.bg, color: pCfg.color, border: `1px solid ${pCfg.border}`,
                              }}>
                                {pCfg.label}
                              </span>
                              {isSlaCrit && (
                                <span style={{
                                  fontSize: 12, fontWeight: 700, padding: '3px 8px', borderRadius: 6,
                                  background: 'rgba(239,68,68,0.2)', color: '#EF4444', border: '1px solid rgba(239,68,68,0.5)',
                                }}>
                                  SLA Over 5m
                                </span>
                              )}
                              {isSlaWarn && (
                                <span style={{
                                  fontSize: 12, fontWeight: 700, padding: '3px 8px', borderRadius: 6,
                                  background: 'rgba(16, 84, 174,0.16)', color: '#F2F7FF', border: '1px solid rgba(16, 84, 174,0.45)',
                                }}>
                                  SLA Over 3m
                                </span>
                              )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Clock size={13} color={isSlaCrit ? '#EF4444' : isSlaWarn ? '#1054AE' : '#9FB3C8'} />
                              <span style={{ fontSize: 13, color: isSlaCrit ? '#EF4444' : isSlaWarn ? '#F2F7FF' : '#BDD0E2', fontWeight: 700 }}>
                                {formatElapsed(call.created_at, now)}
                              </span>
                            </div>
                          </div>

                          {/* Reason + description */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                            <div style={{
                              width: 28, height: 28, borderRadius: 8,
                              background: `${rCfg.color}18`, display: 'flex', alignItems: 'center', justifyContent: 'center',
                            }}>
                              <ReasonIcon size={14} color={rCfg.color} />
                            </div>
                            <span style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>
                              {rCfg.label}
                            </span>
                          </div>
                          {call.description && (
                            <p style={{ fontSize: 13, color: '#9FB3C8', margin: '0 0 6px', lineHeight: 1.4 }}>{call.description}</p>
                          )}

                          {/* Status + caller + claimed responder */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                              <StatusIcon size={13} color={sCfg.color} />
                              <span style={{ fontSize: 12, color: sCfg.color, fontWeight: 700 }}>{sCfg.label}</span>
                            </div>
                            {call.called_by && (
                              <span style={{ fontSize: 12, color: '#9FB3C8' }}>By {call.called_by}</span>
                            )}
                            {responderName && (
                              <span style={{ fontSize: 12, color: '#F2F7FF', fontWeight: 600 }}>
                                Claimed By {responderName}{call.responded_at ? ` (${formatElapsed(call.responded_at, now)})` : ''}
                              </span>
                            )}
                          </div>

                          {/* 4-Step Floor-To-Cage Chip Fill Handoff Stepper */}
                          {(call.reason === 'chip_fill' || call.reason === 'buyin' || call.fill_status) && (
                            <ChipFillHandoffStepper
                              call={call}
                              busy={fillLoadingId === call.id}
                              assignBusy={assignLoadingId === call.id}
                              availableRunners={availableRunners}
                              onAdvance={advanceFillStage}
                              onAssignRunner={assignRunner}
                            />
                          )}
                        </div>

                        {/* Action buttons */}
                        <div style={{ display: 'flex', borderTop: '1px solid #2A4560', flexWrap: 'wrap' }}>
                          {call.status === 'pending' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => updateCall(call.id, 'acknowledged')}
                                style={{ ...actionBtnStyle, color: '#F2F7FF', borderRight: '1px solid #2A4560' }}
                              >
                                {isBusy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Check size={14} />}
                                Claim
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => updateCall(call.id, 'en_route')}
                                style={{ ...actionBtnStyle, color: '#F2F7FF', borderRight: '1px solid #2A4560' }}
                              >
                                <ArrowRight size={14} /> On My Way
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => { setResolveModal(call); setResolveNote(''); }}
                                style={{ ...actionBtnStyle, color: '#F2F7FF', borderRight: '1px solid #2A4560' }}
                              >
                                <CheckCircle2 size={14} /> Resolve
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleCancelCall(call)}
                                style={{ ...actionBtnStyle, color: '#9FB3C8', flex: '0 0 auto', padding: '12px 14px' }}
                                aria-label="Cancel Call"
                              >
                                <X size={14} /> Cancel
                              </button>
                            </>
                          )}
                          {call.status === 'acknowledged' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => updateCall(call.id, 'en_route')}
                                style={{ ...actionBtnStyle, color: '#F2F7FF', borderRight: '1px solid #2A4560' }}
                              >
                                <ArrowRight size={14} /> On My Way
                              </button>
                              <button
                                type="button"
                                disabled={actionLoadingId === call.id || (claimedByOther && !['owner', 'manager', 'admin'].includes(staff.role))}
                                onClick={() => updateCall(call.id, 'pending')}
                                style={{ ...actionBtnStyle, color: '#BDD0E2', borderRight: '1px solid #2A4560' }}
                              >
                                <Undo2 size={14} /> Release
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => { setResolveModal(call); setResolveNote(''); }}
                                style={{ ...actionBtnStyle, color: '#F2F7FF', borderRight: '1px solid #2A4560' }}
                              >
                                <CheckCircle2 size={14} /> Resolve
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleCancelCall(call)}
                                style={{ ...actionBtnStyle, color: '#9FB3C8', flex: '0 0 auto', padding: '12px 14px' }}
                                aria-label="Cancel Call"
                              >
                                <X size={14} />
                              </button>
                            </>
                          )}
                          {call.status === 'en_route' && (
                            <>
                              <button
                                type="button"
                                disabled={actionLoadingId === call.id || (claimedByOther && !['owner', 'manager', 'admin'].includes(staff.role))}
                                onClick={() => updateCall(call.id, 'pending')}
                                style={{ ...actionBtnStyle, color: '#BDD0E2', borderRight: '1px solid #2A4560' }}
                              >
                                <Undo2 size={14} /> Release
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => { setResolveModal(call); setResolveNote(''); }}
                                style={{ ...actionBtnStyle, color: '#F2F7FF', borderRight: '1px solid #2A4560' }}
                              >
                                <CheckCircle2 size={14} /> Mark Resolved
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleCancelCall(call)}
                                style={{ ...actionBtnStyle, color: '#9FB3C8', flex: '0 0 auto', padding: '12px 14px' }}
                                aria-label="Cancel Call"
                              >
                                <X size={14} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            )}

            {/* ━━━ RUNNER QUEUE TAB (LAZY-LOADED) ━━━ */}
            {tab === 'runner' && (
              <FloorCallsSecondaryPanels
                mode="runner"
                runnerCalls={runnerCalls}
                runnerWorkload={runnerWorkload}
                availableRunners={availableRunners}
                runnerSlaMinutes={runnerSlaMinutes}
                staff={staff}
                now={now}
                actionLoadingId={actionLoadingId}
                fillLoadingId={fillLoadingId}
                assignLoadingId={assignLoadingId}
                priorityConfig={PRIORITY_CONFIG}
                statusConfig={STATUS_CONFIG}
                reasonCfg={reasonCfg}
                elapsedSeconds={elapsedSeconds}
                formatElapsed={formatElapsed}
                getResponderDisplay={getResponderDisplay}
                onUpdateCall={updateCall}
                onMarkDelivered={handleMarkDelivered}
                onCancelCall={handleCancelCall}
                onAdvanceFill={advanceFillStage}
                onAssignRunner={assignRunner}
              />
            )}

            {/* ━━━ HISTORY & SLA ANALYTICS TAB (LAZY-LOADED) ━━━ */}
            {tab === 'history' && (
              <FloorCallsSecondaryPanels
                mode="history"
                resolved={resolved}
                avgResponse={avgResponse}
                now={now}
                reasonCfg={reasonCfg}
                responseSeconds={responseSeconds}
                formatDuration={formatDuration}
                formatElapsed={formatElapsed}
                getResponderDisplay={getResponderDisplay}
              />
            )}
            {/* ━━━ INCOMING QR TABLE CONCIERGE SECTION ━━━ */}
            {showConciergeQueue && (tab === 'active' || tab === 'runner') && venueId && (
              <div style={{ marginBottom: 14 }}>
                <TableConciergeQueuePanel
                  venueId={venueId}
                  title="QR Table Concierge"
                  onNotify={setToast}
                  onCountChange={setConciergeCount}
                />
              </div>
            )}

            {/* ━━━ TYPED FLOOR DISPATCH REQUESTS (CHIP RUNNER / F&B / SEAT CHANGE / TRANSFER) ━━━ */}
            {(tab === 'active' || tab === 'runner') && venueId && (
              <FloorRequestsPanel onNotify={setToast} />
            )}

            {/* ━━━ TABLE SERVICE REQUESTS DISPATCH (LAZY-LOADED) ━━━ */}
            {venueId && (
              <ServiceRequestsDispatchPanel />
            )}

            {/* ━━━ SHIFT HANDOVER BRIEF & FLOOR INCIDENT LOG (LAZY-LOADED) ━━━ */}
            {venueId && (
              <div style={{ marginBottom: 14 }}>
                <ShiftHandoverPanel />
              </div>
            )}

          </div>
        )}

        {/* ── FAB: New Call ────────────────────────────── */}
        {(tab === 'active' || tab === 'runner') && (
          <SatinButton variant="primary"
            type="button"
            onClick={() => setShowNewCall(true)}
            aria-label="New Floor Call"
            style={{ position: 'fixed', bottom: 24, right: 20, width: 56, height: 56, borderRadius: 28, color: '#fff', border: 'none', cursor: 'pointer', boxShadow: 'var(--sd-key-depth), 0 4px 20px rgba(16, 84, 174,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 30 }}
          >
            <Plus size={24} />
          </SatinButton>
        )}

        {/* ── New Call Modal (Body Lazy-Loaded) ────────── */}
        {showNewCall && (
          <div style={overlayStyle} onClick={() => setShowNewCall(false)}>
            <div style={modalStyle} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
              <FloorCallsSecondaryPanels
                mode="new_call"
                pickerTables={pickerTables}
                roomCategories={roomCategoryLabels}
                priorityConfig={PRIORITY_CONFIG}
                reasonCfg={reasonCfg}
                newTable={newTable}
                setNewTable={setNewTable}
                newReason={newReason}
                setNewReason={setNewReason}
                newPriority={newPriority}
                setNewPriority={setNewPriority}
                newDesc={newDesc}
                setNewDesc={setNewDesc}
                submitting={submitting}
                onClose={() => setShowNewCall(false)}
                onCreateCall={() => createCall()}
                onOpenRulebook={() => setRulebookMode('new')}
              />
            </div>
          </div>
        )}

        {/* ── Resolve Modal ────────────────────────────── */}
        {resolveModal && (
          <div style={overlayStyle} onClick={() => setResolveModal(null)}>
            <div style={modalStyle} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
              <h3 style={{ fontSize: 18, fontWeight: 800, color: '#fff', margin: '0 0 4px' }}>Resolve Call</h3>
              <p style={{ fontSize: 13, color: '#9FB3C8', margin: '0 0 16px' }}>
                Table {resolveModal.table_number}, {reasonCfg(resolveModal.reason).label}
              </p>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                <label style={{ ...labelStyle, marginBottom: 0 }}>Resolution Notes</label>
                <SatinButton variant="primary"
                  type="button"
                  onClick={() => setRulebookMode('resolve')}
                  style={{ padding: '5px 10px', borderRadius: 8, fontSize: 12, fontWeight: 700, color: '#F2F7FF', border: '1px solid #1054AE', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                >
                  <BookOpen size={13} /> Cite TDA Rule
                </SatinButton>
              </div>
              <textarea
                value={resolveNote}
                onChange={e => setResolveNote(e.target.value)}
                placeholder="How Was It Resolved?"
                rows={3}
                autoFocus
                style={{ ...inputStyle, resize: 'none', fontFamily: 'Inter, sans-serif' }}
              />

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '8px 0 16px' }}>
                {['Ruling Made', 'Chips Delivered', 'Player Warned', 'Issue Resolved', 'Dealer Relieved', 'Seat Changed'].map(q => (
                  <SatinButton variant={resolveNote === q ? 'primary' : 'secondary'}
                    type="button"
                    key={q}
                    onClick={() => setResolveNote(q)}
                    style={{ padding: '8px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600, color: resolveNote === q ? '#fff' : '#BDD0E2', border: `1px solid ${resolveNote === q ? '#1054AE' : '#2A4560'}`, cursor: 'pointer' }}
                  >
                    {q}
                  </SatinButton>
                ))}
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => setResolveModal(null)}
                  style={{ flex: 1, padding: '12px 0', borderRadius: 10, color: '#BDD0E2', fontSize: 14, fontWeight: 600, border: '1px solid #2A4560', cursor: 'pointer' }}
                >
                  Cancel
                </SatinButton>
                <button
                  type="button"
                  onClick={handleResolve}
                  className="cmd-btn-primary"
                  disabled={submitting}
                  style={{ flex: 1, padding: '12px 0', borderRadius: 10, color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                >
                  {submitting ? <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} /> : <CheckCircle2 size={16} />}
                  Resolve
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog />

      {showChipFills && (
        <ChipFillRunnerDrawer
          venueId={venueId}
          tables={tables}
          onClose={() => setShowChipFills(false)}
          onNotify={setToast}
        />
      )}

      {rulebookMode && (
        <RulebookLookupModal
          isOpen={Boolean(rulebookMode)}
          onClose={() => setRulebookMode(null)}
          onSelectRule={rulebookMode === 'browse' ? null : handleCiteRule}
          selectLabel="Cite TDA Rule"
        />
      )}

      <InlineStyle css={`
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes urgent-pulse {
          0%, 100% { border-color: rgba(239,68,68,0.55); box-shadow: 0 0 0 0 rgba(239,68,68,0); }
          50% { border-color: rgba(239,68,68,0.9); box-shadow: 0 0 20px 0 rgba(239,68,68,0.18); }
        }
        @keyframes pulse-text { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
        ${URGENT_ALERT_RING_CSS}
      `} />

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{
              background: 'none', border: 'none', color: '#fff',
              cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}
      <FloorQuickJumpBar />
    </CommanderLayout>
  );
}

/* ─── Sub-components ─────────────────────────────────────────── */

function formatFillAmount(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return '';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

function ChipFillHandoffStepper({
  call,
  busy,
  assignBusy = false,
  availableRunners = [],
  onAdvance,
  onAssignRunner,
}) {
  const fillStatus = call?.fill_status || { stage: 'requested' };
  const activeIdx = Math.max(0, FILL_HANDOFF_STEPS.findIndex((s) => s.key === fillStatus.stage));
  const currentStep = FILL_HANDOFF_STEPS[activeIdx] || FILL_HANDOFF_STEPS[0];
  const isDelivered = fillStatus.stage === 'delivered';

  return (
    <SatinPanel depth="inset" style={{ marginTop: 10, padding: '10px 12px', borderRadius: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Coins size={14} color="#1054AE" aria-hidden="true" />
          Chip Fill Handoff
          {fillStatus.amount ? ` · ${formatFillAmount(fillStatus.amount)}` : ''}
          {fillStatus.ticket_number ? ` · ${fillStatus.ticket_number}` : ''}
        </span>
        {fillStatus.runner_name && (
          <span style={{ fontSize: 12, color: '#BDD0E2', fontWeight: 600 }}>
            Runner: {fillStatus.runner_name}
          </span>
        )}
      </div>

      {!isDelivered && onAssignRunner && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          <label
            htmlFor={`active-assign-runner-${call.id}`}
            style={{ fontSize: 12, fontWeight: 700, color: '#9FB3C8', display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}
          >
            <UserCheck size={13} color="#F2F7FF" aria-hidden="true" />
            Assign Runner
          </label>
          <select
            id={`active-assign-runner-${call.id}`}
            aria-label={`Assign Runner For Table ${call.table_number}`}
            value={fillStatus.runner_id || ''}
            disabled={assignBusy || busy}
            onChange={(e) => {
              const selectedId = e.target.value;
              if (!selectedId) return;
              const match = availableRunners.find((r) => String(r.id) === String(selectedId));
              onAssignRunner(call, selectedId, match?.display_name || '');
            }}
            style={{
              flex: 1,
              minWidth: 160,
              minHeight: 44,
              padding: '8px 12px',
              borderRadius: 10,
              fontSize: 13,
              fontWeight: 600,
              background: '#040D18',
              color: '#F2F7FF',
              border: '1px solid #2A4560',
              outline: 'none',
            }}
          >
            <option value="">
              {fillStatus.runner_name ? `Current: ${fillStatus.runner_name}` : 'Select Runner...'}
            </option>
            {availableRunners.map((runner) => (
              <option key={runner.id} value={runner.id}>
                {runner.display_name}{runner.clocked_in ? ' (On Shift)' : ''}
              </option>
            ))}
          </select>
          {assignBusy && (
            <Loader2 size={16} color="#F2F7FF" style={{ animation: 'spin 1s linear infinite', flexShrink: 0 }} aria-hidden="true" />
          )}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, marginBottom: currentStep.nextStage ? 8 : 0 }}>
        {FILL_HANDOFF_STEPS.map((step, idx) => {
          const reached = idx <= activeIdx;
          const isCurrent = idx === activeIdx;
          return (
            <div
              key={step.key}
              style={{
                padding: '6px 6px',
                borderRadius: 8,
                textAlign: 'center',
                fontSize: 12,
                fontWeight: isCurrent ? 800 : 600,
                background: isCurrent ? 'rgba(16, 84, 174,0.22)' : reached ? 'rgba(16, 84, 174,0.10)' : '#040D18',
                color: isCurrent ? '#F2F7FF' : reached ? '#F2F7FF' : '#9FB3C8',
                border: `1px solid ${isCurrent ? '#1054AE' : reached ? '#1054AE' : '#2A4560'}`,
              }}
            >
              {step.label}
            </div>
          );
        })}
      </div>

      {currentStep.nextStage && onAdvance && (
        <SatinButton
          variant="primary"
          size="sm"
          disabled={busy || assignBusy}
          onClick={() => onAdvance(call, currentStep.nextStage)}
          style={{ width: '100%', minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 13, fontWeight: 700 }}
        >
          {busy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <ArrowRight size={14} />}
          {currentStep.nextAction}
        </SatinButton>
      )}
    </SatinPanel>
  );
}

/* ─── Shared styles ──────────────────────────────────────────── */

const iconBtnStyle = {
  width: 44, height: 44, borderRadius: 10,
  background: '#0A1829', border: '1px solid #2A4560',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  cursor: 'pointer', flexShrink: 0,
};

const actionBtnStyle = {
  flex: 1, minHeight: 44, padding: '12px 8px', fontSize: 13, fontWeight: 600,
  background: 'transparent', border: 'none', cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
};

const overlayStyle = {
  position: 'fixed', inset: 0, zIndex: 50,
  background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(4px)',
  display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
};

const modalStyle = {
  background: '#0A1829', borderRadius: '20px 20px 0 0',
  width: '100%', maxWidth: 500, maxHeight: '90vh', overflowY: 'auto',
  padding: '20px 20px 28px', border: '1px solid #2A4560',
};

const labelStyle = {
  display: 'block', fontSize: 12, fontWeight: 700, color: '#9FB3C8',
  textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 6,
};

const inputStyle = {
  width: '100%', padding: '12px 14px', borderRadius: 10, fontSize: 14,
  background: '#040D18', color: '#F2F7FF', border: '1px solid #2A4560',
  outline: 'none', boxSizing: 'border-box',
};
