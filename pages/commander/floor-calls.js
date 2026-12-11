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
import CommanderMetricCard from '../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';

import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import {
  Check, Clock, Loader2, RefreshCw, Bell, Plus, X, Volume2, VolumeX,
  Users, Shield, Wrench, DollarSign, Gavel, Coffee, HelpCircle, ArrowRight,
  CheckCircle2, Timer, Utensils, ArrowLeftRight, Undo2, Download, AlertTriangle, BookOpen, Coins, QrCode
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import FloorPhoneAlerts from '../../src/components/commander/floor/FloorPhoneAlerts';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { resilientWrite } from '../../src/lib/commander/resilientWrite';
import { pushUndoAction } from '../../src/lib/commander/undoBus';
import { apiData, asArray, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import { downloadCsv } from '../../src/lib/commander/reportExport';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClientNow from '../../src/hooks/useClientNow';
import { cleanFloorCallCategories, floorCallCodeForLabel, DEFAULT_FLOOR_CALL_CATEGORIES } from '../../src/lib/commander/floorCallCategories';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import FloorDataStatus from '../../src/components/commander/shared/FloorDataStatus';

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
  urgent: { color: '#EF4444', label: 'Urgent', bg: 'rgba(239,68,68,0.14)', border: 'rgba(239,68,68,0.45)' },
  high: { color: '#22D3EE', label: 'High', bg: 'rgba(34,211,238,0.12)', border: 'rgba(34,211,238,0.35)' },
  normal: { color: '#1981EC', label: 'Normal', bg: 'rgba(25,129,236,0.10)', border: 'rgba(25,129,236,0.28)' },
  low: { color: '#9FB3C8', label: 'Low', bg: 'rgba(159,179,200,0.08)', border: 'rgba(159,179,200,0.24)' },
};

const STATUS_CONFIG = {
  pending: { color: '#EF4444', label: 'Pending', icon: Bell },
  acknowledged: { color: '#22D3EE', label: 'Claimed', icon: Check },
  en_route: { color: '#1981EC', label: 'En Route', icon: ArrowRight },
  resolved: { color: '#5AA9FF', label: 'Resolved', icon: CheckCircle2 },
  cancelled: { color: '#9FB3C8', label: 'Cancelled', icon: X },
};

const REASON_CONFIG = {
  dispute: { icon: Gavel, label: 'Dispute', color: '#EF4444' },
  chip_fill: { icon: DollarSign, label: 'Chip Fill', color: '#22D3EE' },
  buyin: { icon: DollarSign, label: 'Buy-In / Cash', color: '#5AA9FF' },
  player_issue: { icon: Users, label: 'Player Issue', color: '#38BDF8' },
  security: { icon: Shield, label: 'Security', color: '#EF4444' },
  food_beverage: { icon: Utensils, label: 'Food & Drink', color: '#86DAFF' },
  table_change: { icon: ArrowLeftRight, label: 'Table Change', color: '#5AA9FF' },
  dealer_relief: { icon: Coffee, label: 'Dealer Relief', color: '#5AA9FF' },
  floor_assistance: { icon: Bell, label: 'Floor Assist', color: '#1981EC' },
  maintenance: { icon: Wrench, label: 'Maintenance', color: '#9FB3C8' },
  other: { icon: HelpCircle, label: 'Other', color: '#BDD0E2' },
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
  const [soundOn, setSoundOn] = useState(true);
  const [showNewCall, setShowNewCall] = useState(false);
  const [resolveModal, setResolveModal] = useState(null);
  const [resolveNote, setResolveNote] = useState('');
  const [rulebookMode, setRulebookMode] = useState(null);
  const [showChipFills, setShowChipFills] = useState(false);
  const [showConciergeQueue, setShowConciergeQueue] = useState(true);
  const [conciergeCount, setConciergeCount] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState(null);
  const [urgentFlashBanner, setUrgentFlashBanner] = useState(null);
  const prevPendingIdsRef = useRef(new Set());
  const hasHydratedRef = useRef(false);
  const audioRef = useRef(null);

  // New call form state
  const [newTable, setNewTable] = useState('');
  const [newReason, setNewReason] = useState(floorCallCodeForLabel(DEFAULT_FLOOR_CALL_CATEGORIES[0]));
  // The room's Floor Call Categories (Settings) are the reasons offered here.
  const [roomCategories, setRoomCategories] = useState([...DEFAULT_FLOOR_CALL_CATEGORIES]);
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
    if (!venueId) return;
    const sigOpt = signal instanceof AbortSignal ? { signal } : {};
    const targetId = router.query.callId;
    try {
      const responses = await Promise.allSettled([
        commanderFetch(`/api/commander/floor-calls?status=pending,acknowledged,en_route&venue_id=${venueId}`, sigOpt),
        commanderFetch(`/api/commander/floor-calls?status=resolved,cancelled&venue_id=${venueId}&limit=50`, sigOpt),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, sigOpt),
      ]);

      const [activeResp, resolvedResp, tablesResp] = responses.map(r => r.status === 'fulfilled' ? r.value : null);
      const [activeJson, resolvedJson, tablesJson] = await Promise.all([
        readJson(activeResp),
        readJson(resolvedResp),
        readJson(tablesResp),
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
      if (signal?.aborted) return;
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
        setCalls(sorted);
      }

      if (!resolvedResp || apiFailed(resolvedResp, resolvedJson)) {
        if (!keepLastHistory()) setHistoryError(apiError(resolvedResp, resolvedJson, 'Call History'));
      } else {
        setHistoryError(null);
        markHistoryLoaded();
        setResolved(asArray(resolvedJson?.data));
      }

      if (tablesResp && !apiFailed(tablesResp, tablesJson)) {
        const tData = apiData(tablesJson);
        const tList = asArray(tData.tables).length > 0 ? asArray(tData.tables) : asArray(tablesJson?.data);
        setTables(tList);
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('Floor calls fetch error:', err);
      if (!keepLastGood()) setLoadError('Could Not Load Floor Calls');
      if (!keepLastHistory()) setHistoryError('Could Not Load Call History');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, router.query.callId, markLoaded, keepLastGood, markHistoryLoaded, keepLastHistory]);

  useCommanderSync(venueId, () => fetchCalls(), { entities: ['floor_calls', 'tables'] });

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

  // Sound + visual alert when new pending or urgent calls arrive
  useEffect(() => {
    const pendingList = calls.filter(c => c.status === 'pending');
    const currentIds = new Set(pendingList.map(c => c.id));

    if (hasHydratedRef.current) {
      const newlyArrived = pendingList.filter(c => !prevPendingIdsRef.current.has(c.id));
      if (newlyArrived.length > 0) {
        const urgentNew = newlyArrived.find(c => c.priority === 'urgent');
        if (soundOn) {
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
  }, [calls, soundOn, loading, playAlert]);

  useEffect(() => {
    if (!urgentFlashBanner) return;
    const t = setTimeout(() => setUrgentFlashBanner(null), 8000);
    return () => clearTimeout(t);
  }, [urgentFlashBanner]);

  /* ─── Actions ──────────────────────────────────────────────── */

  const updateCall = async (id, status, resolution, undoToken) => {
    if (actionLoadingId) return false;
    setActionLoadingId(id);
    try {
      const res = await commanderFetch('/api/commander/floor-calls', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status, resolution, undo_token: undoToken }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (res.status === 409) await fetchCalls();
        const msg = extractErrorMsg(json, `Update Failed (${res.status})`);
        setToast({ type: 'error', text: msg });
        return false;
      }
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
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
      return false;
    } finally {
      setActionLoadingId(null);
    }
  };

  const createCall = async () => {
    if (!newTable || submitting) return;
    const parsedTable = parseInt(newTable, 10);
    if (!Number.isFinite(parsedTable) || parsedTable <= 0) {
      setToast({ type: 'error', text: 'Please Enter A Valid Table Number' });
      return;
    }
    setSubmitting(true);
    try {
      const wr = await resilientWrite(
        '/api/commander/floor-calls',
        {
          method: 'POST',
          body: {
            venue_id: venueId,
            table_number: parsedTable,
            reason: newReason,
            priority: newPriority,
            description: newDesc.trim(),
            called_by: staff?.display_name || staff?.name || 'Staff',
          },
        },
        {
          actionType: 'floor_call',
          label: `Floor Call Table ${parsedTable} (${newReason})`,
        }
      );
      if (!wr.ok) {
        setToast({ type: 'error', text: wr.error || 'Failed To Create Floor Call' });
        return;
      }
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
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
    } finally {
      setSubmitting(false);
    }
  };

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

  const exportHistoryCsv = () => {
    if (resolved.length === 0) return;
    downloadCsv({
      filename: 'floor-calls-history.csv',
      headers: ['Table', 'Reason', 'Priority', 'Status', 'Responder', 'Response Seconds', 'Resolution', 'Created At'],
      rows: resolved.map(c => [
        c.table_number ?? '',
        reasonCfg(c.reason).label,
        c.priority || 'normal',
        c.status || 'resolved',
        getResponderDisplay(c) || 'Unassigned',
        responseSeconds(c),
        c.resolution || '',
        c.created_at || '',
      ]),
    });
  };

  /* ─── Derived Data ─────────────────────────────────────────── */

  const filtered = calls.filter(c => {
    if (reasonFilter !== 'all' && (c.reason === 'floor_request' ? 'floor_assistance' : c.reason) !== reasonFilter) return false;
    if (priorityFilter !== 'all' && c.priority !== priorityFilter) return false;
    return true;
  });

  const followedCall = useRef(null);
  useEffect(() => {
    const id = router.query.callId;
    if (!router.isReady || !id || !venueId || loading) return;
    const key = `${venueId}:${id}`;
    if (followedCall.current === key) return;
    const targetTab = calls.some(c => String(c.id) === id) ? 'active'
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
  }, [router.isReady, router.query.callId, venueId, calls, resolved, tab, loading, loadError, historyError]);

  const runnerCalls = calls.filter(c => RUNNER_REASONS.has(c.reason));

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
          <Loader2 size={32} color="#86DAFF" style={{ animation: 'spin 1s linear infinite' }} />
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
            <h1 className="sr-only">Floor Calls</h1>
            <p style={{ fontSize: 13, fontWeight: 700, color: '#BDD0E2', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bell size={18} color={pendingCount > 0 ? '#EF4444' : '#86DAFF'} aria-hidden="true" />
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
            <button
              type="button"
              onClick={() => setShowConciergeQueue((prev) => !prev)}
              aria-pressed={showConciergeQueue}
              style={{
                height: 44, padding: '0 14px', borderRadius: 10,
                background: showConciergeQueue ? '#0D192E' : '#132240',
                color: '#86DAFF',
                border: `1px solid ${showConciergeQueue ? '#22D3EE' : '#445E77'}`,
                fontSize: 13, fontWeight: 700, cursor: 'pointer',
                display: 'flex', alignItems: 'center', gap: 6,
              }}
            >
              <QrCode size={16} color="#22D3EE" />
              QR Table Concierge
              {conciergeCount > 0 && (
                <span style={{
                  fontSize: 12, fontWeight: 800, padding: '1px 7px', borderRadius: 999,
                  background: '#0C55C0', color: '#FFFFFF', border: '1px solid #86DAFF',
                }}>
                  {conciergeCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setShowChipFills(true)}
              style={{
                height: 44, padding: '0 14px', borderRadius: 10,
                background: '#132240', color: '#22D3EE', border: '1px solid #445E77',
                fontSize: 13, fontWeight: 700, cursor: 'pointer',
                display: 'flex', alignItems: 'center', gap: 6,
              }}
            >
              <Coins size={16} /> Chip Runner / Fills
            </button>
            <button
              type="button"
              onClick={() => setRulebookMode('browse')}
              style={{
                height: 44, padding: '0 14px', borderRadius: 10,
                background: '#132240', color: '#22D3EE', border: '1px solid #445E77',
                fontSize: 13, fontWeight: 700, cursor: 'pointer',
                display: 'flex', alignItems: 'center', gap: 6,
              }}
            >
              <BookOpen size={16} /> TDA Rulebook
            </button>
            <button
              type="button"
              onClick={() => setShowNewCall(true)}
              style={{
                height: 44, padding: '0 14px', borderRadius: 10,
                background: '#0C55C0', color: '#fff', border: '1px solid #1981EC',
                fontSize: 13, fontWeight: 700, cursor: 'pointer',
                display: 'flex', alignItems: 'center', gap: 6,
              }}
            >
              <Plus size={16} /> New Call
            </button>
            <FloorPhoneAlerts venueId={venueId} staff={staff} calls={calls} onNotice={setToast} />
            <button type="button" onClick={() => setSoundOn(!soundOn)} style={iconBtnStyle} title={soundOn ? 'Mute Alerts' : 'Unmute Alerts'} aria-label={soundOn ? 'Mute Alerts' : 'Unmute Alerts'}>
              {soundOn ? <Volume2 size={18} color="#5AA9FF" /> : <VolumeX size={18} color="#9FB3C8" />}
            </button>
            <button type="button" onClick={() => fetchCalls()} style={iconBtnStyle} aria-label="Refresh">
              <RefreshCw size={18} color="#BDD0E2" />
            </button>
            <PageHelp
              title="Floor Calls"
              summary="Requests From Tables For A Floor Person: Rulings, Seat Changes, Chips And Service. New Calls Arrive Live With A Sound Alert You Can Mute. Claim A Call When You Go, Then Resolve It. History Keeps Every Resolved Call."
            />
          </div>
        </div>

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

        {/* ── Tabs ─────────────────────────────────────── */}
        <div style={{ display: 'flex', background: '#040D18', borderBottom: '1px solid #2A4560' }}>
          {[
            { key: 'active', label: loading || loadError ? 'Live Queue' : `Live Queue (${calls.length})`, color: '#EF4444' },
            { key: 'runner', label: loading || loadError ? 'Runner Queue' : `Runner Queue (${runnerCalls.length})`, color: '#22D3EE' },
            { key: 'history', label: loading || historyError ? 'History' : `History (${resolved.length})`, color: '#5AA9FF' },
          ].map(t => (
            <button
              type="button"
              key={t.key}
              onClick={() => setTab(t.key)}
              style={{
                flex: 1, padding: '12px 0', fontSize: 13, fontWeight: 700, textAlign: 'center',
                background: 'transparent', border: 'none', cursor: 'pointer',
                color: tab === t.key ? t.color : '#9FB3C8',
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
          <details style={{ padding: '10px 16px', background: '#102438', borderBottom: '1px solid #344e65' }}>
            <summary style={{ cursor: 'pointer', fontWeight: 650 }}>Filter Calls{priorityFilter !== 'all' || reasonFilter !== 'all' ? ' (active)' : ''}</summary>
          <div style={{ padding: '10px 16px 6px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {/* Priority filter pills */}
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', flexWrap: 'nowrap' }}>
              {[
                { key: 'all', label: 'All Priorities', color: '#1981EC' },
                { key: 'urgent', label: 'Urgent', color: '#EF4444' },
                { key: 'high', label: 'High', color: '#22D3EE' },
                { key: 'normal', label: 'Normal', color: '#1981EC' },
                { key: 'low', label: 'Low', color: '#9FB3C8' },
              ].map(p => (
                <button
                  type="button"
                  key={p.key}
                  onClick={() => setPriorityFilter(p.key)}
                  style={{
                    padding: '6px 12px', borderRadius: 20, fontSize: 12, fontWeight: 700,
                    background: priorityFilter === p.key ? p.color : '#0A1829',
                    color: priorityFilter === p.key ? (p.key === 'high' ? '#040D18' : '#fff') : '#BDD0E2',
                    border: `1px solid ${priorityFilter === p.key ? p.color : '#2A4560'}`,
                    cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* Category filter pills */}
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', flexWrap: 'nowrap' }}>
              {[
                { key: 'all', label: 'All Reasons' },
                ...Object.entries(REASON_CONFIG).map(([k, v]) => ({ key: k, label: v.label })),
              ].map(f => (
                <button
                  type="button"
                  key={f.key}
                  onClick={() => setReasonFilter(f.key)}
                  style={{
                    padding: '6px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600,
                    background: reasonFilter === f.key ? '#0C55C0' : '#0A1829',
                    color: reasonFilter === f.key ? '#fff' : '#BDD0E2',
                    border: `1px solid ${reasonFilter === f.key ? '#1981EC' : '#2A4560'}`,
                    cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          </details>
        )}

        {/* ── Content ──────────────────────────────────── */}
        <FloorDataStatus lastGood={tab === 'history' ? historyGood : lastGood} onRetry={() => fetchCalls()} />
        {loading ? (
          <div style={{ padding: '80px 0', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Loader2 size={32} color="#1981EC" style={{ animation: 'spin 1s linear infinite' }} />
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
                  <div style={{ width: 64, height: 64, borderRadius: 32, background: 'rgba(90, 169, 255,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
                    <Check size={28} color="#5AA9FF" />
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
                          border: `1px solid ${isUrgent ? 'rgba(239,68,68,0.65)' : isSlaWarn ? 'rgba(34,211,238,0.5)' : '#2A4560'}`,
                          animation: isUrgent ? 'urgent-pulse 2s ease-in-out infinite' : 'none',
                        }}
                      >
                        {/* Card body */}
                        <div style={{ padding: '14px 16px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 18, fontWeight: 800, color: '#fff' }}>Table {call.table_number}</span>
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
                                  background: 'rgba(34,211,238,0.16)', color: '#22D3EE', border: '1px solid rgba(34,211,238,0.45)',
                                }}>
                                  SLA Over 3m
                                </span>
                              )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Clock size={13} color={isSlaCrit ? '#EF4444' : isSlaWarn ? '#22D3EE' : '#9FB3C8'} />
                              <span style={{ fontSize: 13, color: isSlaCrit ? '#EF4444' : isSlaWarn ? '#22D3EE' : '#BDD0E2', fontWeight: 700 }}>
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
                              <span style={{ fontSize: 12, color: '#86DAFF', fontWeight: 600 }}>
                                Claimed By {responderName}{call.responded_at ? ` (${formatElapsed(call.responded_at, now)})` : ''}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Action buttons */}
                        <div style={{ display: 'flex', borderTop: '1px solid #2A4560', flexWrap: 'wrap' }}>
                          {call.status === 'pending' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => updateCall(call.id, 'acknowledged')}
                                style={{ ...actionBtnStyle, color: '#22D3EE', borderRight: '1px solid #2A4560' }}
                              >
                                {isBusy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Check size={14} />}
                                Claim
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => updateCall(call.id, 'en_route')}
                                style={{ ...actionBtnStyle, color: '#86DAFF', borderRight: '1px solid #2A4560' }}
                              >
                                <ArrowRight size={14} /> On My Way
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => { setResolveModal(call); setResolveNote(''); }}
                                style={{ ...actionBtnStyle, color: '#5AA9FF', borderRight: '1px solid #2A4560' }}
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
                                style={{ ...actionBtnStyle, color: '#86DAFF', borderRight: '1px solid #2A4560' }}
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
                                style={{ ...actionBtnStyle, color: '#5AA9FF', borderRight: '1px solid #2A4560' }}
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
                                style={{ ...actionBtnStyle, color: '#5AA9FF', borderRight: '1px solid #2A4560' }}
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

            {/* ━━━ RUNNER QUEUE TAB ━━━ */}
            {tab === 'runner' && (
              runnerCalls.length === 0 ? (
                <div style={{ padding: '60px 0', textAlign: 'center' }}>
                  <div style={{ width: 64, height: 64, borderRadius: 32, background: 'rgba(34,211,238,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
                    <CheckCircle2 size={28} color="#22D3EE" />
                  </div>
                  <p style={{ fontSize: 18, fontWeight: 700, color: '#fff', margin: '0 0 4px' }}>Runner Queue Clear</p>
                  <p style={{ fontSize: 13, color: '#9FB3C8', margin: 0 }}>No Pending Food, Chip Fill, Or Buy-In Orders</p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {runnerCalls.map(call => {
                    const pCfg = PRIORITY_CONFIG[call.priority] || PRIORITY_CONFIG.normal;
                    const sCfg = STATUS_CONFIG[call.status] || STATUS_CONFIG.pending;
                    const rCfg = reasonCfg(call.reason);
                    const StatusIcon = sCfg.icon;
                    const ReasonIcon = rCfg.icon;
                    const waitSec = elapsedSeconds(call.created_at, now);
                    const isSlaCrit = waitSec >= SLA_CRIT_SEC;
                    const isSlaWarn = !isSlaCrit && waitSec >= SLA_WARN_SEC;
                    const claimedByOther = call.responded_by && !(call.claimed_by_me ?? String(call.responded_by) === String(staff.id || staff.user_id || staff.linked_user_id));
                    const isBusy = actionLoadingId === call.id || Boolean(claimedByOther);
                    const responderName = getResponderDisplay(call);

                    return (
                      <div
                        key={call.id}
                        id={`floor-call-${call.id}`} tabIndex={-1}
                        style={{
                          background: '#0A1829', borderRadius: 14, overflow: 'hidden',
                          border: `1px solid ${isSlaCrit ? 'rgba(239,68,68,0.65)' : 'rgba(34,211,238,0.45)'}`,
                        }}
                      >
                        <div style={{ padding: '14px 16px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 18, fontWeight: 800, color: '#fff' }}>Table {call.table_number}</span>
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
                                  background: 'rgba(34,211,238,0.16)', color: '#22D3EE', border: '1px solid rgba(34,211,238,0.45)',
                                }}>
                                  SLA Over 3m
                                </span>
                              )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Clock size={13} color={isSlaCrit ? '#EF4444' : isSlaWarn ? '#22D3EE' : '#9FB3C8'} />
                              <span style={{ fontSize: 13, color: isSlaCrit ? '#EF4444' : isSlaWarn ? '#22D3EE' : '#BDD0E2', fontWeight: 700 }}>
                                {formatElapsed(call.created_at, now)}
                              </span>
                            </div>
                          </div>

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

                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                              <StatusIcon size={13} color={sCfg.color} />
                              <span style={{ fontSize: 12, color: sCfg.color, fontWeight: 700 }}>{sCfg.label}</span>
                            </div>
                            {call.called_by && (
                              <span style={{ fontSize: 12, color: '#9FB3C8' }}>By {call.called_by}</span>
                            )}
                            {responderName && (
                              <span style={{ fontSize: 12, color: '#86DAFF', fontWeight: 600 }}>
                                Claimed By {responderName}{call.responded_at ? ` (${formatElapsed(call.responded_at, now)})` : ''}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Runner 1-Tap Action Row */}
                        <div style={{ display: 'flex', borderTop: '1px solid #2A4560', flexWrap: 'wrap' }}>
                          {call.status === 'pending' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => updateCall(call.id, 'en_route')}
                              style={{ ...actionBtnStyle, color: '#86DAFF', borderRight: '1px solid #2A4560' }}
                            >
                              <ArrowRight size={14} /> On My Way
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleMarkDelivered(call)}
                            style={{
                              ...actionBtnStyle,
                              flex: 2,
                              background: 'rgba(90, 169, 255,0.14)',
                              color: '#5AA9FF',
                              fontWeight: 700,
                              borderRight: '1px solid #2A4560',
                            }}
                          >
                            {isBusy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <CheckCircle2 size={15} />}
                            Mark Delivered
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
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            )}

            {/* ━━━ HISTORY TAB ━━━ */}
            {tab === 'history' && (
              <>
                {resolved.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 12, alignItems: 'center' }}>
                    <StatCard label="Total Closed" value={resolved.length} color="#5AA9FF" />
                    <StatCard label="Avg Response" value={formatDuration(avgResponse)} color="#86DAFF" />
                    <button
                      type="button"
                      onClick={exportHistoryCsv}
                      style={{
                        marginLeft: 'auto', height: 44, padding: '0 14px', borderRadius: 10,
                        background: '#0A1829', border: '1px solid #2A4560', color: '#BDD0E2',
                        fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0,
                      }}
                    >
                      <Download size={15} /> Export CSV
                    </button>
                  </div>
                )}

                {resolved.length === 0 ? (
                  <p style={{ padding: '40px 0', textAlign: 'center', color: '#9FB3C8', fontSize: 14 }}>No Resolved Calls Today</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {resolved.map(call => {
                      const rCfg = reasonCfg(call.reason);
                      const ReasonIcon = rCfg.icon;
                      const isCancelled = call.status === 'cancelled';
                      const responderName = getResponderDisplay(call);
                      return (
                        <div
                          key={call.id}
                          id={`floor-call-${call.id}`} tabIndex={-1}
                          style={{
                            display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px',
                            background: '#0A1829', border: '1px solid #2A4560', borderRadius: 12, opacity: 0.92,
                          }}
                        >
                          <div style={{
                            width: 34, height: 34, borderRadius: 8,
                            background: isCancelled ? 'rgba(159,179,200,0.12)' : 'rgba(90, 169, 255,0.12)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                          }}>
                            {isCancelled ? <X size={16} color="#9FB3C8" /> : <CheckCircle2 size={16} color="#5AA9FF" />}
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>Table {call.table_number}</span>
                              <ReasonIcon size={13} color={rCfg.color} />
                              <span style={{ fontSize: 12, color: rCfg.color, fontWeight: 600 }}>{rCfg.label}</span>
                              {responderName && (
                                <span style={{ fontSize: 12, color: '#86DAFF' }}>· {responderName}</span>
                              )}
                            </div>
                            {call.resolution && (
                              <p style={{ fontSize: 13, color: '#9FB3C8', margin: '2px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {call.resolution}
                              </p>
                            )}
                          </div>
                          <div style={{ textAlign: 'right', flexShrink: 0 }}>
                            {responseSeconds(call) > 0 && (
                              <span style={{ fontSize: 12, fontWeight: 700, color: '#86DAFF', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4 }}>
                                <Timer size={12} /> {formatDuration(responseSeconds(call))}
                              </span>
                            )}
                            <span style={{ fontSize: 12, color: '#9FB3C8' }}>
                              {formatElapsed(call.responded_at || call.created_at, now)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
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
          <button
            type="button"
            onClick={() => setShowNewCall(true)}
            aria-label="New Floor Call"
            style={{
              position: 'fixed', bottom: 24, right: 20, width: 56, height: 56, borderRadius: 28,
              background: 'linear-gradient(135deg, #1981EC, #0A4AA8)', color: '#fff',
              border: 'none', cursor: 'pointer', boxShadow: '0 4px 20px rgba(25,129,236,0.4)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 30,
            }}
          >
            <Plus size={24} />
          </button>
        )}

        {/* ── New Call Modal ───────────────────────────── */}
        {showNewCall && (
          <div style={overlayStyle} onClick={() => setShowNewCall(false)}>
            <div style={modalStyle} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <h3 style={{ fontSize: 18, fontWeight: 800, color: '#fff', margin: 0 }}>New Floor Call</h3>
                <button type="button" onClick={() => setShowNewCall(false)} style={iconBtnStyle} aria-label="Close">
                  <X size={18} color="#BDD0E2" />
                </button>
              </div>

              {/* Active Table Picker Grid */}
              {pickerTables.length > 0 && (
                <div style={{ marginBottom: 12 }}>
                  <label style={labelStyle}>Tap Active Table</label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, maxHeight: 140, overflowY: 'auto' }}>
                    {pickerTables.map(t => {
                      const selected = String(newTable) === String(t.table_number);
                      return (
                        <button
                          type="button"
                          key={t.id || t.table_number}
                          onClick={() => setNewTable(String(t.table_number))}
                          style={{
                            padding: '10px 6px', borderRadius: 10, fontSize: 13, fontWeight: 700,
                            background: selected ? '#0C55C0' : '#040D18',
                            color: selected ? '#fff' : '#BDD0E2',
                            border: `1px solid ${selected ? '#1981EC' : '#2A4560'}`,
                            cursor: 'pointer',
                          }}
                        >
                          T{t.table_number}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Manual Table Number Fallback */}
              <label style={labelStyle}>Table Number</label>
              <input
                type="number"
                min="1"
                value={newTable}
                onChange={e => setNewTable(e.target.value)}
                placeholder="Enter Table Number"
                style={inputStyle}
              />

              {/* Reason */}
              <label style={{ ...labelStyle, marginTop: 14 }}>Reason</label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginBottom: 8 }}>
                {roomCategories.map((label) => [floorCallCodeForLabel(label), { ...reasonCfg(floorCallCodeForLabel(label)), label }]).map(([key, cfg]) => {
                  const Icon = cfg.icon;
                  return (
                    <button
                      type="button"
                      key={key}
                      onClick={() => setNewReason(key)}
                      style={{
                        padding: '10px 6px', borderRadius: 10, fontSize: 12, fontWeight: 600,
                        background: newReason === key ? `${cfg.color}22` : '#040D18',
                        color: newReason === key ? cfg.color : '#BDD0E2',
                        border: `1px solid ${newReason === key ? cfg.color : '#2A4560'}`,
                        cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
                      }}
                    >
                      <Icon size={16} />
                      {cfg.label}
                    </button>
                  );
                })}
              </div>

              {/* Priority */}
              <label style={{ ...labelStyle, marginTop: 8 }}>Priority</label>
              <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                {Object.entries(PRIORITY_CONFIG).map(([key, cfg]) => (
                  <button
                    type="button"
                    key={key}
                    onClick={() => setNewPriority(key)}
                    style={{
                      flex: 1, padding: '10px 0', borderRadius: 8, fontSize: 12, fontWeight: 700,
                      background: newPriority === key ? cfg.bg : '#040D18',
                      color: newPriority === key ? cfg.color : '#9FB3C8',
                      border: `1px solid ${newPriority === key ? cfg.border : '#2A4560'}`,
                      cursor: 'pointer',
                    }}
                  >
                    {cfg.label}
                  </button>
                ))}
              </div>

              {/* Description */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8, marginBottom: 6 }}>
                <label style={{ ...labelStyle, marginBottom: 0 }}>Notes (Optional)</label>
                <button
                  type="button"
                  onClick={() => setRulebookMode('new')}
                  style={{
                    padding: '4px 10px', borderRadius: 8, fontSize: 12, fontWeight: 700,
                    background: '#132240', color: '#22D3EE', border: '1px solid #445E77',
                    cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5,
                  }}
                >
                  <BookOpen size={13} /> Cite TDA Rule
                </button>
              </div>
              <textarea
                value={newDesc}
                onChange={e => setNewDesc(e.target.value)}
                placeholder="Additional Details..."
                rows={2}
                style={{ ...inputStyle, resize: 'none', fontFamily: 'Inter, sans-serif' }}
              />

              {/* Submit */}
              <button
                type="button"
                onClick={createCall}
                disabled={!newTable || submitting}
                style={{
                  width: '100%', padding: '14px 0', borderRadius: 12, fontSize: 15, fontWeight: 700,
                  background: newTable && !submitting ? 'linear-gradient(135deg, #1981EC, #0A4AA8)' : '#2A4560',
                  color: newTable && !submitting ? '#fff' : '#9FB3C8',
                  border: 'none', cursor: newTable && !submitting ? 'pointer' : 'default', marginTop: 14,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                }}
              >
                {submitting ? <Loader2 size={18} style={{ animation: 'spin 1s linear infinite' }} /> : <Bell size={18} />}
                {submitting ? 'Creating...' : 'Create Floor Call'}
              </button>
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
                <button
                  type="button"
                  onClick={() => setRulebookMode('resolve')}
                  style={{
                    padding: '5px 10px', borderRadius: 8, fontSize: 12, fontWeight: 700,
                    background: '#132240', color: '#22D3EE', border: '1px solid #22D3EE',
                    cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5,
                  }}
                >
                  <BookOpen size={13} /> Cite TDA Rule
                </button>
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
                  <button
                    type="button"
                    key={q}
                    onClick={() => setResolveNote(q)}
                    style={{
                      padding: '8px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600,
                      background: resolveNote === q ? '#5AA9FF' : '#040D18',
                      color: resolveNote === q ? '#fff' : '#BDD0E2',
                      border: `1px solid ${resolveNote === q ? '#5AA9FF' : '#2A4560'}`,
                      cursor: 'pointer',
                    }}
                  >
                    {q}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setResolveModal(null)}
                  style={{ flex: 1, padding: '12px 0', borderRadius: 10, background: '#040D18', color: '#BDD0E2', fontSize: 14, fontWeight: 600, border: '1px solid #2A4560', cursor: 'pointer' }}
                >
                  Cancel
                </button>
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
      `} />

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#5AA9FF' : '#EF4444',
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
    </CommanderLayout>
  );
}

/* ─── Sub-components ─────────────────────────────────────────── */

function StatCard({ label, value, color }) {
  return (
    <CommanderMetricCard
      label={label} value={value} color={color}
      className="basis-32 grow p-3 text-xl"
    />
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
