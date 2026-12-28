import styles from '../../../../styles/Director.module.css';
import useTournamentToolSwitches from '../../../../src/hooks/useTournamentToolSwitches';
import { useToolShown } from '../../../../src/hooks/useToolShown';
import { DirectorNav, PhotoKey } from '../../../../src/components/commander/td/DirectorUI';
/**
 * Tournament Director - Control Center
 * /commander/td/[tournamentId]
 * Main command screen for the TD holding a tablet on the floor
 * Shows: tournament header, stats, alerts, activity feed
 * Shared event navigation keeps each workflow in the current tournament
 * UI: Dark theme, SmarterPoker colors, Inter font, 44px+ touch targets
 */
import CommanderMetricCard from '../../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import dynamic from 'next/dynamic';
const MysteryChestOverlay = dynamic(() => import('../../../../src/components/commander/MysteryChestOverlay'), { ssr: false });
import { returnToPreviousPage } from '../../../../src/lib/commander/returnToPreviousPage';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import ConnectionPill from '../../../../src/components/commander/shared/ConnectionPill';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../../../src/engine/EventBus';
import {
  Trophy, Users, DollarSign,
  AlertTriangle, ChevronRight, RefreshCw, Loader2,
  LayoutGrid, UserPlus, Monitor,
  Star, Volume2, X, FileText, Coins, Layers, History,
  Package, Play, Pause, Calendar, ArrowRightLeft, DoorOpen, Ban, Settings,
  Bell, Coffee, Hand, Megaphone, Send, CheckCircle2, TrendingUp
} from 'lucide-react';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { useDirectorTables } from '../../../../src/hooks/useDirectorTables';
import AlternatesDesk from '../../../../src/components/commander/td/AlternatesDesk';
import { resilientWrite } from '../../../../src/lib/commander/resilientWrite';
import PageHelp from '../../../../src/components/commander/shared/PageHelp';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import { apiData, apiError, apiFailed, asArray, asObject, isPlainObject, readJson } from '../../../../src/lib/commander/apiShape';
import { announceCustom } from '../../../../src/lib/commander/paAnnouncer';
import {
  getSelectedAnnouncerVoice,
  hasSavedLocalAnnouncerVoice,
} from '../../../../src/lib/commander/announcementVoices';
import { calculateOverlayRadar } from '../../../../src/lib/commander/tournamentMath';
import { directorClosed, directorPrizeLabel } from '../../../../src/lib/commander/directorOperations';
import { evaluateFloorCageExceptions } from '../../../../src/lib/commander/tournamentOperationsWave3';
import { toFloorCageRadarEntries } from '../../../../src/lib/commander/floorCageRadarEntries';
import { SatinPanel, SatinButton, SatinDialog } from '../../../../src/components/commander/shared/Satin';
const DirectorOperations = dynamic(() => import('../../../../src/components/commander/td/DirectorOperations'), { ssr: false });
const FloorDesk = dynamic(() => import('../../../../src/components/commander/td/FloorDesk'), { ssr: false });
const TdQrActionBar = dynamic(() => import('../../../../src/components/commander/td/TdQrActionBar'), { ssr: false });
const BlackoutCrashBinderPanel = dynamic(
  () => import('../../../../src/components/commander/system/BlackoutCrashBinderPanel'),
  { ssr: false }
);
const TdMediaFeedComposerPanel = dynamic(
  () => import('../../../../src/components/commander/td/TdMediaFeedComposerPanel'),
  { ssr: false }
);
const CombineFlightsModal = dynamic(
  () => import('../../../../src/components/commander/tournaments/CombineFlightsModal'),
  { ssr: false }
);
const ResumeDayModal = dynamic(
  () => import('../../../../src/components/commander/td/ResumeDayModal'),
  { ssr: false }
);

function computeLateRegRemainingMinutes(structure, currentIndex, remainingSeconds, lateRegLevels) {
  if (!Array.isArray(structure) || structure.length === 0) return 0;
  const targetPlayLevels = Math.max(0, Number(lateRegLevels) || 0);
  if (targetPlayLevels <= 0) return 0;
  let playCount = 0;
  let cutoff = structure.length - 1;
  for (let i = 0; i < structure.length; i++) {
    if (!structure[i]?.is_break) {
      playCount += 1;
      if (playCount === targetPlayLevels) {
        cutoff = i;
        break;
      }
    }
  }
  const idx = Math.max(0, Number(currentIndex) || 0);
  if (idx > cutoff) return 0;
  let secs = Math.max(0, Number(remainingSeconds) || 0);
  for (let i = idx + 1; i <= cutoff; i++) {
    const mins = Number(structure[i]?.duration ?? structure[i]?.duration_minutes ?? 0);
    if (Number.isFinite(mins) && mins > 0) secs += mins * 60;
  }
  return Math.round(secs / 60);
}

function getOverlayRadarBadge(status, overlayAmount) {
  const key = String(status || '').toLowerCase().trim();
  if (key === 'covered' || key === 'met' || overlayAmount <= 0) {
    return {
      label: 'Guarantee Covered',
      badgeClass: 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]',
      barColor: '#1054AE'
    };
  }
  if (key.includes('pace') || key.includes('track') || key === 'projected_covered' || key === 'healthy') {
    return {
      label: 'On Pace To Cover',
      badgeClass: 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]',
      barColor: '#1054AE'
    };
  }
  if (key.includes('locked') || key.includes('closed') || key.includes('confirmed')) {
    return {
      label: 'Overlay Locked',
      badgeClass: 'bg-[#DC2626]/15 border-[#DC2626]/40 text-[#F2F7FF]',
      barColor: '#DC2626'
    };
  }
  return {
    label: 'Overlay Risk',
    badgeClass: 'bg-[#DC2626]/15 border-[#DC2626]/40 text-[#F2F7FF]',
    barColor: '#DC2626'
  };
}

const extractErrorMessage = (err, fallback = 'Action Failed. Please Try Again.') =>
  typeof err === 'string' ? err : err?.message || fallback;

function formatClock(seconds) {
  if (seconds == null) return '--:--';
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '--:--';
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function findNextColorUpLocal(structure, currentIndex, remainingSeconds) {
  if (!Array.isArray(structure) || structure.length === 0) return null;
  const startIdx = Math.max(0, Number(currentIndex) || 0);
  let secs = Math.max(0, Number(remainingSeconds) || 0);
  for (let i = startIdx; i < structure.length; i++) {
    const row = structure[i];
    if (!row) continue;
    if (row.is_break && (row.color_up || /color[\s-]*up/i.test(String(row.label || '')))) {
      return {
        break_index: i,
        label: row.label || 'Color-Up Break',
        color_up: row.color_up || null,
        minutes_until: i === startIdx ? 0 : Math.max(0, Math.ceil(secs / 60))
      };
    }
    if (i > startIdx) {
      const mins = Number(row.duration ?? row.duration_minutes ?? 0);
      if (Number.isFinite(mins) && mins > 0) secs += mins * 60;
    }
  }
  return null;
}

function buildBlindsAnnouncement(row, displayLevel) {
  if (!row) return 'Attention Players, Please Check The Tournament Clock For Current Blinds.';
  if (row.is_break) {
    return `Attention Players, The Tournament Is Currently On Break. ${row.label || 'Scheduled Break'}.`;
  }
  const sb = Number(row.small_blind || 0);
  const bb = Number(row.big_blind || 0);
  const ante = Number(row.ante || 0);
  if (ante > 0 && bb > 0 && ante === bb) {
    return `Attention Players, Level ${displayLevel}. Blinds Are ${sb.toLocaleString()} And ${bb.toLocaleString()} With A ${ante.toLocaleString()} Big Blind Ante.`;
  }
  if (ante > 0) {
    return `Attention Players, Level ${displayLevel}. Blinds Are ${sb.toLocaleString()} And ${bb.toLocaleString()} With A ${ante.toLocaleString()} Ante.`;
  }
  return `Attention Players, Level ${displayLevel}. Blinds Are ${sb.toLocaleString()} And ${bb.toLocaleString()}.`;
}

const PUSH_ALERT_TYPES = [
  { key: 'tournament_starting', label: 'Tournament Starting' },
  { key: 'break', label: 'Break Started' },
  { key: 'break_ending', label: 'Break Ending Soon' },
  { key: 'level_up', label: 'Next Blind Level' },
  { key: 'final_table', label: 'Final Table Ready' },
  { key: 'custom', label: 'Custom Alert' }
];

const ANNOUNCEMENT_PRESETS = [
  'Late-Reg Closing Next Level',
  'Break In 2 Minutes',
  'Color-Up Next Break',
  'Hand-For-Hand Active',
  'Final Table',
  'Dealers Stand'
];

/**
 * One shape for the floor view, whatever the server sent (2026-11-28: an
 * answer without `stats` white-screened the Control Center). Null when there
 * is no tournament in it.
 */
function normaliseFloor(d) {
  if (!isPlainObject(d) || !isPlainObject(d.tournament)) return null;
  const stats = asObject(d.stats);
  const alerts = asObject(d.alerts);
  return {
    ...d,
    tournament: d.tournament,
    clock: asObject(d.clock),
    stats: { ...stats, player_stacks: asArray(stats.player_stacks) },
    alerts: { ...alerts, seat_conflicts: asArray(alerts.seat_conflicts) },
    tables: asArray(d.tables),
    alternates: asArray(d.alternates),
    entries: asArray(d.entries),
    eliminated: asArray(d.eliminated),
  };
}

const STATUS_CONFIG = {
  scheduled: { bg: 'bg-[#BDD0E2]/10', text: 'text-[#BDD0E2]', border: 'border-[#BDD0E2]/30', label: 'Scheduled' },
  registration: { bg: 'bg-[#0C55C0]/10', text: 'text-[#F2F7FF]', border: 'border-[#1054AE]/30', label: 'Registration' },
  running: { bg: 'bg-[#1054AE]/10', text: 'text-[#F2F7FF]', border: 'border-[#1054AE]/30', label: 'Running' },
  paused: { bg: 'bg-[#1054AE]/10', text: 'text-[#F2F7FF]', border: 'border-[#1054AE]/30', label: 'Paused' },
  break: { bg: 'bg-[#1054AE]/10', text: 'text-[#F2F7FF]', border: 'border-[#1054AE]/30', label: 'On Break' },
  final_table: { bg: 'bg-[#0C55C0]/10', text: 'text-[#F2F7FF]', border: 'border-[#1054AE]/30', label: 'Final Table' },
  hand_for_hand: { bg: 'bg-[#EF4444]/10', text: 'text-[#EF4444]', border: 'border-[#EF4444]/30', label: 'Hand For Hand' },
  completed: { bg: 'bg-[#BDD0E2]/10', text: 'text-[#BDD0E2]', border: 'border-[#BDD0E2]/30', label: 'Completed' },
  cancelled: { bg: 'bg-[#EF4444]/10', text: 'text-[#EF4444]', border: 'border-[#EF4444]/30', label: 'Cancelled' }
};


function formatChips(n) {
  if (!n) return '0';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'K';
  return n.toLocaleString();
}

function formatMoney(n) {
  if (!n) return '$0';
  return '$' + n.toLocaleString();
}

function AssignTablesDialog({ busy, onClose, children }) {
  return (
    <SatinDialog
      id="td-control-assign-tables"
      open
      onDismiss={busy ? undefined : onClose}
      disableEscape={busy}
      labelledBy="td-assign-tables-title"
      sheetClassName="w-full max-w-lg max-h-[90dvh] overflow-y-auto p-5"
    >
      <h2 className="sr-only" id="td-assign-tables-title">Assign Tables</h2>
      {children}
    </SatinDialog>
  );
}

export default function TDControlCenter() {

  useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-index'); }, []);
  const router = useRouter();
  const [task, setTask] = useState(null);
  const { tournamentId } = router.query;
  const [floor, setFloor] = useState(null);
  const toolSwitches = useTournamentToolSwitches();
  // Tool usage for Tournament Settings (once per device per day while the tool is on).
  useToolShown('exception_radar', toolSwitches.isOn('exception_radar'));
  const seatRoom = useDirectorTables(tournamentId, floor);
  const [floorConfirmedAt, setFloorConfirmedAt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [messageModal, setMessageModal] = useState(false);
  const [messageText, setMessageText] = useState('');
  const [sendingMessage, setSendingMessage] = useState(false);
  const [pushModal, setPushModal] = useState(false);
  const [pushType, setPushType] = useState('custom');
  const [pushText, setPushText] = useState('');
  const [sendingPush, setSendingPush] = useState(false);
  const [floorControlBusy, setFloorControlBusy] = useState(null);
  const [confirmFinalTable, setConfirmFinalTable] = useState(false);
  const [showActivityLog, setShowActivityLog] = useState(false);

  // ── Table assignment state ──
  // floor-view derives its tables[] from SEATED ENTRIES, so a table that is
  // assigned but still empty is invisible to it. Auto-break and the seat draw
  // both read commander_tables, so the setup check has to read that directly.
  const [tableSetup, setTableSetup] = useState(null);

  // ── Lifecycle controls ──
  // Ported 2026-08-20 from the retired /commander/tournaments/[id] screen, which
  // was the ONLY place a tournament could be moved from scheduled to open
  // registration, or cancelled at all. The modern console could start a clock
  // but not open the doors and not close the event, so a room still had to keep
  // the old screen bookmarked.
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  // ── Multi-day state ──
  // 'bag'    -> close the current day, bag every surviving stack
  // 'resume' -> bring the bagged field back and redraw seats
  const [multiDayAction, setMultiDayAction] = useState(null);
  const [multiDayBusy, setMultiDayBusy] = useState(false);
  const [resumeDayOpen, setResumeDayOpen] = useState(false);
  const [combineFlightsOpen, setCombineFlightsOpen] = useState(false);
  const [pausedElapsedSeconds, setPausedElapsedSeconds] = useState(0);
  const [venueDefaultVoice, setVenueDefaultVoice] = useState('');
  const undoToastTimerRef = useRef(null);

  // ── Live synced clock state ──
  const [clockMeta, setClockMeta] = useState(null);
  const [clockSeconds, setClockSeconds] = useState(null);
  const serverOffsetRef = useRef(0);
  const targetEndServerMsRef = useRef(null);
  const clockTimerRef = useRef(null);

  // ── Synchronized Hand-For-Hand Table Tracker state ──
  const [h4hState, setH4hState] = useState(null);
  const [h4hBusy, setH4hBusy] = useState('');

  // ── Toast notification state ──
  const [toast, setToast] = useState(null);

  // ── Toast auto-dismiss (5.5s when an Undo action is attached) ──
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undoAction ? 5500 : 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const readVersion = useRef(0);
  const fetchFloor = useCallback(async (signal) => {
    const version = ++readVersion.current;
    if (!tournamentId) return;
    const fetchOpts = signal ? { signal } : {};
    try {
      const [res, clockRes] = await Promise.all([
        commanderFetch(`/api/commander/tournaments/${tournamentId}/floor-view`, fetchOpts),
        commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, fetchOpts).catch(() => null)
      ]);
      const json = await readJson(res);
      const clockJson = clockRes && clockRes.ok ? await readJson(clockRes) : null;
      if (signal?.aborted || version !== readVersion.current) return;
      const next = apiFailed(res, json) ? null : normaliseFloor(apiData(json));

      if (clockJson?.success) {
        const cData = apiData(clockJson);
        const serverNowMs = cData.server_now_ms || Date.now();
        serverOffsetRef.current = serverNowMs - Date.now();
        setClockMeta({
          is_bba: Boolean(cData.is_bba),
          next_color_up: cData.next_color_up || null,
          currentBlind: cData.currentBlind || null
        });
      }

      if (next && String(next.tournament.id) === String(tournamentId)) {
        setFloor(next);
        setFloorConfirmedAt(Date.now());
        setError(null);
        const cs = next.clock?.clock_state;
        const cData = clockJson?.success ? apiData(clockJson) : null;
        const authSecs = cData?.clock?.timeRemaining !== undefined
          ? cData.clock.timeRemaining
          : cs?.remaining_seconds;
        if (authSecs !== undefined && authSecs !== null) {
          const clamped = Math.max(0, Number(authSecs) || 0);
          setClockSeconds(clamped);
          if (cs?.status === 'running') {
            targetEndServerMsRef.current = (Date.now() + serverOffsetRef.current) + clamped * 1000;
          } else {
            targetEndServerMsRef.current = null;
          }
        }
      } else {
        setError(apiFailed(res, json) ? apiError(res, json, 'Tournament Data') : 'Tournament Not Found');
      }
    } catch (err) {
      if (version === readVersion.current && err.name !== 'AbortError') setError('Could Not Load Tournament Data');
    } finally {
      if (!signal?.aborted && version === readVersion.current) setLoading(false);
    }
  }, [tournamentId]);

  const fetchTables = useCallback(async (signal) => {
    if (!tournamentId) return;
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/tables`, { ...(signal ? { signal } : {}) });
      if (!res.ok) return;
      const json = await readJson(res);
      if (!apiFailed(res, json)) setTableSetup(apiData(json));
    } catch (err) {
      if (err.name !== 'AbortError') console.warn('Table setup check failed:', err);
    }
  }, [tournamentId]);

  const fetchHandForHand = useCallback(async (signal) => {
    if (!tournamentId) return;
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, { ...(signal ? { signal } : {}) });
      if (!res.ok) return;
      const json = await readJson(res);
      if (!apiFailed(res, json)) setH4hState(apiData(json));
    } catch (err) {
      if (err.name !== 'AbortError') console.warn('Hand-for-hand state fetch failed:', err);
    }
  }, [tournamentId]);

  // Keep the TD Overview clock display live and drift-free while running,
  // and tick elapsed pause duration while paused.
  const pausedAtIso = floor?.clock?.clock_state?.pause_started_at || floor?.clock?.clock_state?.pausedAt || null;
  useEffect(() => {
    if (clockTimerRef.current) clearInterval(clockTimerRef.current);
    if (directorClosed(floor?.tournament?.status)) {
      targetEndServerMsRef.current = null;
      return;
    }
    const status = floor?.clock?.clock_state?.status;
    if (status === 'running') {
      setPausedElapsedSeconds(0);
      clockTimerRef.current = setInterval(() => {
        if (targetEndServerMsRef.current == null) return;
        const nextSecs = Math.max(0, Math.round((targetEndServerMsRef.current - (Date.now() + serverOffsetRef.current)) / 1000));
        setClockSeconds(prev => (prev === nextSecs ? prev : nextSecs));
      }, 500);
    } else if ((status === 'paused' || floor?.tournament?.status === 'paused') && pausedAtIso) {
      const updatePaused = () => {
        const startedMs = new Date(pausedAtIso).getTime();
        if (!Number.isFinite(startedMs)) return;
        setPausedElapsedSeconds(Math.max(0, Math.floor((Date.now() + serverOffsetRef.current - startedMs) / 1000)));
      };
      updatePaused();
      clockTimerRef.current = setInterval(updatePaused, 1000);
    } else {
      setPausedElapsedSeconds(0);
    }
    return () => { if (clockTimerRef.current) clearInterval(clockTimerRef.current); };
  }, [floor?.clock?.clock_state?.status, floor?.tournament?.status, pausedAtIso]);

  // Inherit venue default announcer voice when operator has no local override
  useEffect(() => {
    const venueId = floor?.tournament?.venue_id;
    if (!venueId) return;
    let cancelled = false;
    commanderFetch(`/api/commander/settings?venue_id=${encodeURIComponent(venueId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled) return;
        const defVoice = json?.data?.default_announcer_voice;
        if (typeof defVoice === 'string' && defVoice.trim()) {
          // Keep venue default in React state only (never pollute localStorage override)
          setVenueDefaultVoice(defVoice);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [floor?.tournament?.venue_id]);

  useEffect(() => () => {
    if (undoToastTimerRef.current) clearTimeout(undoToastTimerRef.current);
  }, []);

  // Initial load + Realtime subscription + adaptive fallback poll.
  // The Control Center is the one screen that genuinely reads every section
  // (the activity log walks the whole entry list), so it deliberately does
  // NOT pass ?include and keeps the full payload.
  const conn = useTournamentRealtime(tournamentId, () => {
    fetchFloor();
    fetchHandForHand();
  }, {
    poll: true,
    fastMs: 300000,
    slowMs: 300000
  });
  useEffect(() => {
    const _c = new AbortController();
    fetchFloor(_c.signal);
    fetchTables(_c.signal);
    fetchHandForHand(_c.signal);
    return () => { _c.abort(); };
  }, [fetchFloor, fetchTables, fetchHandForHand]);

  // Fast 5-second synchronization poll while Hand-For-Hand mode is active
  const isH4hActiveNow = Boolean(floor?.alerts?.hand_for_hand || h4hState?.active);
  useEffect(() => {
    if (!tournamentId || !isH4hActiveNow) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchHandForHand();
    }, 5000);
    return () => clearInterval(interval);
  }, [tournamentId, isH4hActiveNow, fetchHandForHand]);


  // ── Multi-day: close the day / start the next one ──
  // Both endpoints answer with the standard { success, data | error } envelope
  // and both can answer success:false with a partial result, so the toast is
  // driven by json.success and never by res.ok alone.
  const runMultiDayAction = async () => {
    if (!multiDayAction) return;
    const isBag = multiDayAction === 'bag';
    const path = isBag ? 'bag-and-tag' : 'resume-day';
    setMultiDayBusy(true);
    try {
      const wr = await resilientWrite(
        `/api/commander/tournaments/${tournamentId}/${path}`,
        { method: 'POST', body: {} },
        {
          actionType: isBag ? 'tournament_bag_and_tag' : 'tournament_resume_day',
          label: isBag ? 'Close Tournament Day' : 'Resume Tournament Day',
          allowOfflineQueue: false,
        }
      );
      const json = wr.data;
      if (wr.ok && json?.success) {
        setToast({
          type: 'success',
          text: apiData(json).message || (isBag ? 'Day Closed.' : 'Day Resumed.')
        });
        setMultiDayAction(null);
      } else {
        setToast({
          type: 'error',
          text: wr.error || extractErrorMessage(json?.error, apiData(json).message ||
            (isBag ? 'The Day Could Not Be Closed.' : 'The Day Could Not Be Resumed.'))
        });
      }
      await fetchFloor();
      await fetchTables();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('Multi-day action failed:', err);
      setToast({ type: 'error', text: 'The Action Failed. Check The Connection And Retry.' });
    } finally {
      setMultiDayBusy(false);
    }
  };

  // Memoize sorted activity entries (prevents re-sorting 5000 entries on every render)
  const sortedActivityEntries = useMemo(() => {
    if (!floor?.entries?.length) return [];
    return [...floor.entries]
      .sort((a, b) => {
        const aTime = a.eliminated_at || a.registered_at || '1970';
        const bTime = b.eliminated_at || b.registered_at || '1970';
        return new Date(bTime) - new Date(aTime);
      })
      .slice(0, 50);
  }, [floor?.entries]);

  const handleSendMessage = async () => {
    if (!messageText.trim()) return;
    setSendingMessage(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: messageText.trim(), type: 'announcement', duration_seconds: 120 })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Broadcast Announcement. Please Try Again.')
        });
        return;
      }
      setMessageText('');
      setMessageModal(false);
      setToast({ type: 'success', text: 'Floor Announcement Broadcast To Displays.' });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('Send message failed:', err);
      setToast({ type: 'error', text: 'Failed To Broadcast Announcement. Please Try Again.' });
    } finally {
      setSendingMessage(false);
    }
  };

  const handleSendPush = async () => {
    if (pushType === 'custom' && !pushText.trim()) return;
    setSendingPush(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: pushType,
          ...(pushText.trim() ? { message: pushText.trim() } : {})
        })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Push Player Alert. Please Try Again.')
        });
        return;
      }
      const d = apiData(json);
      const count = d.in_app ?? d.sent ?? 0;
      setPushText('');
      setPushModal(false);
      setToast({
        type: 'success',
        text: count > 0
          ? `Player Alert Sent To ${Number(count).toLocaleString()} Player${count === 1 ? '' : 's'}.`
          : (d.message || 'Player Alert Sent.')
      });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('Push notify failed:', err);
      setToast({ type: 'error', text: 'Failed To Push Player Alert. Please Try Again.' });
    } finally {
      setSendingPush(false);
    }
  };

  const handleHandForHand = async () => {
    const isActive = Boolean(floor?.alerts?.hand_for_hand || h4hState?.active);
    setFloorControlBusy('h4h');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !isActive, action: !isActive ? 'start' : 'stop' })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Toggle Hand-For-Hand.')
        });
        return;
      }
      setH4hState(apiData(json));
      setToast({
        type: 'success',
        text: !isActive ? 'Hand-For-Hand Enabled.' : 'Hand-For-Hand Ended.'
      });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('H4H toggle failed:', err);
      setToast({ type: 'error', text: 'Hand-For-Hand Toggle Failed.' });
    } finally {
      setFloorControlBusy(null);
    }
  };

  const handleH4HTableToggle = async (tableNum, currentlyComplete) => {
    setH4hBusy(`table-${tableNum}`);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: currentlyComplete ? 'table_in_progress' : 'table_complete',
          table_number: tableNum
        })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Update Table Status.')
        });
        return;
      }
      setH4hState(apiData(json));
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('H4H table toggle failed:', err);
      setToast({ type: 'error', text: 'Failed To Update Table Status.' });
    } finally {
      setH4hBusy('');
    }
  };

  const handleH4HNextHand = async () => {
    setH4hBusy('next_hand');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'next_hand' })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Start Next Hand.')
        });
        return;
      }
      const nextData = apiData(json);
      setH4hState(nextData);
      setToast({
        type: 'success',
        text: `Round #${nextData.round_number || 1} Active - Deal Next Hand.`
      });
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('H4H next hand failed:', err);
      setToast({ type: 'error', text: 'Failed To Start Next Hand.' });
    } finally {
      setH4hBusy('');
    }
  };

  const handleClockPauseResume = async (overrideAction = null) => {
    if (!floor?.tournament || floorControlBusy) return;
    const tStatus = floor.tournament.status;
    const cs = floor.clock?.clock_state || {};
    const notStarted = cs.status === 'not_started' ||
      (['scheduled', 'registration', 'registering'].includes(tStatus) && !cs.levelStartedAt);
    const running = !notStarted && (
      cs.status === 'running' ||
      (['running', 'final_table', 'hand_for_hand'].includes(tStatus) && cs.status !== 'paused')
    );
    const action = typeof overrideAction === 'string' && overrideAction
      ? overrideAction
      : (notStarted ? 'start' : running ? 'pause' : 'resume');
    setFloorControlBusy('clock');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Update Tournament Clock.')
        });
        return;
      }
      await fetchFloor();
      broadcastChange('tournaments');
      setFloorControlBusy(null);
      if (undoToastTimerRef.current) clearTimeout(undoToastTimerRef.current);
      const isUndoable = !overrideAction && (action === 'pause' || action === 'resume');
      setToast({
        type: 'success',
        text: action === 'pause'
          ? 'Tournament Clock Paused.'
          : action === 'resume'
            ? 'Tournament Clock Resumed.'
            : 'Tournament Clock Started.',
        ...(isUndoable ? {
          undoAction: action === 'pause' ? 'resume' : 'pause',
          undoLabel: action === 'pause' ? 'Undo Pause' : 'Undo Resume',
        } : {}),
      });
      if (isUndoable) {
        undoToastTimerRef.current = setTimeout(() => {
          setToast((prev) => (prev?.undoAction ? null : prev));
        }, 5500);
      }
    } catch (err) {
      console.warn('Clock pause/resume failed:', err);
      setToast({ type: 'error', text: 'Failed To Update Tournament Clock.' });
    } finally {
      setFloorControlBusy(null);
    }
  };

  const handleBreakToggle = async () => {
    const onBreak = !!floor?.alerts?.on_break;
    setFloorControlBusy('break');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: onBreak ? 'end_break' : 'start_break' })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Update Break State.')
        });
        return;
      }
      setToast({
        type: 'success',
        text: onBreak ? 'Break Ended. Clock Resumed.' : 'Break Started. Clock Paused.'
      });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('Break toggle failed:', err);
      setToast({ type: 'error', text: 'Failed To Update Break State.' });
    } finally {
      setFloorControlBusy(null);
    }
  };

  const handleFinalTable = async () => {
    setFloorControlBusy('final_table');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/final-table`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ final_table_number: 1 })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Start Final Table.')
        });
        return;
      }
      const ftData = apiData(json);
      setConfirmFinalTable(false);
      setToast({
        type: 'success',
        text: ftData?.auto_paused ? 'Final Table Set. Clock Auto-Paused.' : 'Final Table Set.',
      });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('Final table failed:', err);
      setToast({ type: 'error', text: 'Failed To Start Final Table.' });
    } finally {
      setFloorControlBusy(null);
    }
  };

  /**
   * Open registration on a scheduled tournament.
   *
   * 'registration' is the value commander_tournaments_status_check actually
   * allows. The legacy screen sent 'registering', which is not in the CHECK and
   * never matched, so a room that used it silently stayed 'scheduled'.
   */
  const openRegistration = async () => {
    setLifecycleBusy(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'registration' })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Failed To Open Registration.') });
        return;
      }
      setToast({ type: 'success', text: 'Registration Is Open.' });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('Open registration failed:', err);
      setToast({ type: 'error', text: 'Failed To Open Registration.' });
    } finally {
      setLifecycleBusy(false);
    }
  };

  /**
   * Start the event.
   *
   * Goes through the clock route rather than a bare status PATCH (which is what
   * the legacy screen did): the clock action also stamps actual_start, resets
   * the level, clears any stale break flag and fires the "we are underway" push.
   * A status-only write left every display showing a paused clock on level 0.
   */
  const startTournament = async () => {
    setLifecycleBusy(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Failed To Start The Tournament.') });
        return;
      }
      setToast({ type: 'success', text: 'Tournament Started. Cards Are In The Air.' });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('Start tournament failed:', err);
      setToast({ type: 'error', text: 'Failed To Start The Tournament.' });
    } finally {
      setLifecycleBusy(false);
    }
  };

  /**
   * Cancel the event. Soft: status 'cancelled' plus ended_at, nothing deleted.
   * Owner / manager / dual rate only, enforced server side.
   */
  const cancelTournament = async () => {
    setLifecycleBusy(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}`, { method: 'DELETE' });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Failed To Cancel The Tournament.') });
        return;
      }
      setToast({ type: 'success', text: 'Tournament Cancelled.' });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn('Cancel tournament failed:', err);
      setToast({ type: 'error', text: 'Failed To Cancel The Tournament.' });
    } finally {
      setLifecycleBusy(false);
      setConfirmCancel(false);
    }
  };

  const navigateTo = (screen) => {
    if (screen === 'control') return;
    router.push(`/commander/td/${tournamentId}/${screen}`);
  };

  // Loading and error states render inside the layout, so the global header
  // and the page image header stay (2026-11-28).
  if (loading) {
    return (
      <CommanderLayout title="Commander - Control Center" backHref="/commander/tournament-controls">
        <div className="min-h-[50vh] bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  const currentEvent = floor && String(floor.tournament.id) === String(tournamentId);
  if (error || !currentEvent) {
    return (
      <CommanderLayout title="Commander - Control Center" backHref="/commander/tournament-controls">
        <div className="bg-[#040D18] p-4">
          <LoadError message={error || 'Tournament Not Found'} onRetry={() => { setLoading(true); fetchFloor(); }}>
            <SatinButton variant="secondary" onClick={() => returnToPreviousPage(router, '/commander/tournaments')}
              className="min-h-[44px] px-6 py-3 text-[#F2F7FF] rounded-lg text-base font-medium">
              Back
            </SatinButton>
          </LoadError>
        </div>
      </CommanderLayout>
    );
  }

  const { tournament, clock, stats, alerts, tables, alternates } = floor;
  const chipLeader = stats.player_stacks.reduce((top, p) => (!top || p.chips > top.chips) ? p : top, null);
  const statusConf = STATUS_CONFIG[tournament.status] || STATUS_CONFIG.scheduled;
  const blindStructure = asArray(tournament.blind_structure);
  const currentLevelIdx = clock?.current_level ?? 0;
  const currentBlindRow = blindStructure[currentLevelIdx] || clock?.current_blinds || null;
  const displayLevel = clock?.display_level || 1;
  const liveClockSeconds = clockSeconds ?? clock?.clock_state?.remaining_seconds ?? null;
  const clockStatus = clock?.clock_state?.status;
  const isClockNotStarted = clockStatus === 'not_started' ||
    (['scheduled', 'registration', 'registering'].includes(tournament.status) && !clock?.clock_state?.levelStartedAt);
  const isClockRunning = !isClockNotStarted && (
    clockStatus === 'running' ||
    (['running', 'final_table', 'hand_for_hand'].includes(tournament.status) && clockStatus !== 'paused')
  );
  const isClockPaused = !isClockNotStarted && (
    clockStatus === 'paused' || tournament.status === 'paused'
  );
  const open = !directorClosed(tournament.status);
  const canToggleClock = open && !['scheduled','registration','registering'].includes(tournament.status);
  const nextLevel = blindStructure[currentLevelIdx + 1] || clock?.next_blinds;
  const roomTables = tableSetup?.tournament_id === tournamentId ? tableSetup : null;
  const isBba = Boolean(
    clockMeta?.is_bba ||
    (currentBlindRow && !currentBlindRow.is_break && Number(currentBlindRow.ante || 0) > 0 && Number(currentBlindRow.ante) === Number(currentBlindRow.big_blind))
  );
  const nextColorUp = clockMeta?.next_color_up !== undefined
    ? clockMeta.next_color_up
    : findNextColorUpLocal(blindStructure, currentLevelIdx, liveClockSeconds ?? 0);

  const guaranteedPoolAmount = Number(tournament.guaranteed_pool) || 0;
  const lateRegRemainingMinutes = stats.late_reg_open
    ? computeLateRegRemainingMinutes(
        blindStructure,
        currentLevelIdx,
        liveClockSeconds ?? 0,
        tournament.late_registration_levels
      )
    : 0;
  const elapsedMinutes = tournament.actual_start
    ? Math.max(0, Math.round((Date.now() - new Date(tournament.actual_start).getTime()) / 60000))
    : 0;
  const overlayRadar = guaranteedPoolAmount > 0
    ? calculateOverlayRadar({
        guaranteedPool: guaranteedPoolAmount,
        buyinAmount: Number(tournament.buyin_amount) || 0,
        entriesCount: Number(stats.initial_entries ?? stats.total_entries) || 0,
        reentriesCount: Number(stats.total_rebuys) || 0,
        lateRegRemainingMinutes,
        elapsedMinutes
      })
    : null;
  const overlayBadge = overlayRadar
    ? getOverlayRadarBadge(overlayRadar.status, overlayRadar.overlayAmount)
    : null;
  // Plain value, not a hook: this runs after the loading/error early returns above.
  const floorCageRadar = evaluateFloorCageExceptions({ entries: toFloorCageRadarEntries(floor?.entries) });

  const h4hActive = Boolean(alerts.hand_for_hand || h4hState?.active);
  const h4hActiveTables = asArray(h4hState?.active_tables).length > 0
    ? asArray(h4hState.active_tables)
    : tables.map((t) => Number(t.table_number)).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  const h4hCompletedTables = asArray(h4hState?.completed_tables);
  const h4hCompletedSet = new Set(h4hCompletedTables.map((t) => Number(t)));
  const h4hCompletedCount = h4hState?.completed_count ?? h4hActiveTables.filter((t) => h4hCompletedSet.has(t)).length;
  const h4hTotalTables = h4hState?.total_tables ?? h4hActiveTables.length;
  const h4hAllComplete = Boolean(
    h4hState?.all_tables_complete ?? (h4hTotalTables > 0 && h4hCompletedCount >= h4hTotalTables)
  );
  const h4hRoundNumber = Math.max(1, Number(h4hState?.round_number) || 1);

  const bossBountyConfig =
    tournament?.metadata?.freeroll_boss_bounty ||
    tournament?.settings?.boss_bounty ||
    tournament?.settings?.freeroll_boss_bounty ||
    null;
  const bossBountyTargets = Array.isArray(bossBountyConfig?.targets)
    ? bossBountyConfig.targets.map((x) => String(x || '').trim()).filter(Boolean)
    : typeof bossBountyConfig?.target_names === 'string'
      ? bossBountyConfig.target_names.split(',').map((x) => x.trim()).filter(Boolean)
      : [];
  const bossBountyAmount = Math.max(0, Number(bossBountyConfig?.bounty_amount ?? tournament?.bounty_amount ?? 0) || 0);
  const bossMysteryEnvelopes = Boolean(bossBountyConfig?.mystery_envelopes);
  const showBossBountyBanner = Boolean(
    (bossBountyConfig && bossBountyConfig.enabled !== false && (bossBountyTargets.length > 0 || bossBountyAmount > 0 || bossMysteryEnvelopes)) ||
    Number(tournament?.bounty_amount || 0) > 0
  );

  const handleAnnounceBlinds = () => {
    const msg = buildBlindsAnnouncement(currentBlindRow, displayLevel);
    const voiceId = hasSavedLocalAnnouncerVoice()
      ? getSelectedAnnouncerVoice()
      : (venueDefaultVoice || getSelectedAnnouncerVoice());
    const spoken = announceCustom(msg, {
      force: true,
      clipKey: currentBlindRow?.is_break ? 'break_started' : 'level_up',
      voiceId,
    });
    setToast({
      type: spoken ? 'success' : 'error',
      text: spoken ? 'Current Blinds Announced Over Room PA.' : 'Voice PA Is Unavailable On This Browser.'
    });
  };

  return (
    <CommanderLayout title="Commander - Control Center" backHref="/commander/tournament-controls">
      {floor?.tournament?.tournament_type === 'mystery_bounty' && <MysteryChestOverlay tournamentId={tournamentId} role="director" request={commanderFetch} />}
      <SEOHead
        title="Commander - Control Center"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className={styles.root}>
        <DirectorNav active="control" id={tournamentId} />
        <SatinPanel className={styles.eventBar} data-page-bar="">
            <h2 className="sr-only">{tournament.name}</h2>
            <div className="flex-1 min-w-0" role="status">
              <p className="text-xl font-bold text-white break-words" aria-hidden="true">{tournament.name}</p>
              <div className="flex items-center flex-wrap gap-2 mt-1">
                <span className={`px-2 py-0.5 rounded text-xs font-medium ${statusConf.bg} ${statusConf.text}`}>
                  {statusConf.label}
                </span>
                {/* Multi-day: which day of the event is on the floor right now. */}
                {tournament.is_multi_day && (
                  <span className="px-2 py-0.5 rounded text-xs font-medium bg-[#0C55C0]/10 text-[#F2F7FF] whitespace-nowrap">
                    Day {tournament.current_day || 1}
                    {tournament.total_days > 1 ? ` Of ${tournament.total_days}` : ''}
                    {tournament.flight_label ? `, ${tournament.flight_label}` : ''}
                  </span>
                )}
                {alerts.hand_for_hand && (
                  <span className="px-2 py-0.5 rounded text-xs font-medium bg-[#EF4444]/10 text-[#EF4444]">
                    H4H
                  </span>
                )}
                {alerts.on_break && (
                  <span className="px-2 py-0.5 rounded text-xs font-medium bg-[#1054AE]/10 text-[#F2F7FF]">
                    Break
                  </span>
                )}
                {isBba && (
                  <span className="px-2 py-0.5 rounded text-xs font-bold bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF]">
                    BBA
                  </span>
                )}
                {/* Realtime health. Live means the channel is delivering and
                    the safety poll has backed off. Reconnecting means the
                    screen is running on the fast fallback poll instead, which
                    is what it always used to do. */}
                {open && <ConnectionPill conn={conn} />}
              </div>
            </div>
            <div className={styles.icons}>
              <button onClick={() => setMessageModal(true)} title="Broadcast Announcement"
                className="p-2 rounded-lg hover:bg-[#132A42] active:bg-[#1B3753]">
                <Volume2 className="w-5 h-5 text-[#BDD0E2]" />
              </button>
              {/* Pop the TV clock into its own window. Ported from the retired
                  /commander/tournaments/[id] screen: the modern Clock screen
                  only mirrors it in an iframe, so there was no way to throw the
                  board onto a second monitor from the console. */}
              <button onClick={() => window.open(`/commander/tournaments/${tournamentId}/clock-display`, '_blank')}
                title="Open The Clock Display In A New Window"
                className="p-2 rounded-lg hover:bg-[#132A42] active:bg-[#1B3753]">
                <Monitor className="w-5 h-5 text-[#BDD0E2]" />
              </button>
              <button onClick={() => setShowActivityLog(true)} title="Activity Log" aria-label="Activity Log"
                className="p-2 rounded-lg hover:bg-[#132A42] active:bg-[#1B3753]">
                <History className="w-5 h-5 text-[#BDD0E2]" />
              </button>
              <button onClick={() => fetchFloor()} className="p-2 rounded-lg hover:bg-[#132A42] active:bg-[#1B3753]" aria-label="Refresh">
                <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
              </button>
              <PageHelp
                title="Tournament Director"
                summary="The Director Console For This Tournament. The Pills Show Status, Event Day, Hand For Hand, Break And Whether The Screen Is Live. Use Floor Controls For Breaks, Hand-For-Hand, Final Table And Alerts. Review Changes Before Moving Players Or Breaking Tables. Below Are The Clock, Floor Stats And Shortcuts To Every Director Tool."
              />
            </div>
        </SatinPanel>
        {/* ===== ACTIVE FLOOR-WIDE ANNOUNCEMENT BANNER ===== */}
        {clock?.clock_state?.current_message?.text && (
          <div className="min-w-0">
            <div className="bg-[#132240] border border-[#1054AE]/40 rounded-xl px-4 py-3 flex items-center gap-3">
              <Megaphone className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Floor-Wide Announcement</p>
                <p className="text-sm font-semibold text-white truncate">{clock.clock_state.current_message.text}</p>
              </div>
              <SatinButton variant="secondary" onClick={() => setMessageModal(true)}
                className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg border border-[#445E77] text-[#F2F7FF] text-xs font-bold active:bg-[#1E3A5F] flex-shrink-0">
                Update
              </SatinButton>
            </div>
          </div>
        )}

        {showBossBountyBanner && (
          <div className="min-w-0" data-testid="td-boss-bounty-banner">
            <div className="bg-[#0D192E] border border-[#1054AE]/60 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Trophy className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                    Free Roll Boss / Mystery Bounty Target
                  </p>
                  <p className="text-xs text-[#BDD0E2] mt-0.5 truncate">
                    {bossBountyTargets.length > 0
                      ? `Targets: ${bossBountyTargets.join(', ')}`
                      : bossMysteryEnvelopes
                        ? 'Mystery Bounty Envelopes Active For Eliminations'
                        : 'Bounty Active For Table Eliminations'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {bossBountyAmount > 0 && (
                  <span className="rounded-full bg-[#1054AE] px-2.5 py-0.5 text-xs font-extrabold text-[#FFFFFF]">
                    {`${formatMoney(bossBountyAmount)} Bounty`}
                  </span>
                )}
                {bossMysteryEnvelopes && (
                  <span className="rounded-full bg-[#132240] border border-[#445E77] px-2.5 py-0.5 text-xs font-bold text-[#F2F7FF]">
                    Mystery Envelopes
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        <DirectorOperations floor={floor} navigateTo={navigateTo} router={router} refreshFloor={fetchFloor} />

        {/* ===== REAL-TIME FLOOR-VS-CAGE EXCEPTION RADAR ===== */}
        {toolSwitches.isOn('exception_radar') && stats.payment_status_visible === true && !floorCageRadar.healthy && (
        <div
          role="region"
          aria-label="Floor Vs Cage Exception Radar"
          className="rounded-xl px-4 py-3 border"
          style={{
            background: '#0D192E',
            borderColor: floorCageRadar.healthy ? '#1E3A5F' : '#EF4444',
          }}
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              {floorCageRadar.healthy
                ? <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                : <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />}
              <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                Floor-Vs-Cage Exception Radar
              </span>
              <span
                className="px-2 py-0.5 rounded-full text-[11px] font-bold"
                style={{
                  background: floorCageRadar.healthy ? '#132240' : '#DC2626',
                  color: '#FFFFFF',
                }}
              >
                {floorCageRadar.healthy ? 'All Clear' : `${floorCageRadar.totalCount} Exception${floorCageRadar.totalCount === 1 ? '' : 's'}`}
              </span>
            </div>
            <SatinButton size="sm" onClick={() => navigateTo('reports?tab=reconciliation')}>
              Open Reconciliation
            </SatinButton>
          </div>
          {!floorCageRadar.healthy && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2 mt-2.5">
              {floorCageRadar.unseatedPaid.length > 0 && (
                <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[#EF4444]">
                      {floorCageRadar.unseatedPaid.length} Unseated Paid &gt; 5m
                    </div>
                    <div className="text-[11px] text-[#A9BDD1] truncate">
                      {floorCageRadar.unseatedPaid.slice(0, 2).map((u) => `${u.player_name} (${u.minutes_waiting}m)`).join(', ')}
                    </div>
                  </div>
                  <SatinButton size="sm" variant="primary" onClick={() => navigateTo('tables')}>Seat</SatinButton>
                </div>
              )}
              {floorCageRadar.unpaidItm.length > 0 && (
                <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[#EF4444]">
                      {floorCageRadar.unpaidItm.length} Pending Prize{floorCageRadar.unpaidItm.length === 1 ? '' : 's'}
                    </div>
                    <div className="text-[11px] text-[#A9BDD1] truncate">
                      {floorCageRadar.unpaidItm.slice(0, 2).map((u) => `${u.player_name} ($${u.payout_amount.toLocaleString()})`).join(', ')}
                    </div>
                  </div>
                  <SatinButton size="sm" variant="primary" onClick={() => navigateTo('results')}>Review</SatinButton>
                </div>
              )}
              {floorCageRadar.zeroChipActive.length > 0 && (
                <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[#EF4444]">
                      {floorCageRadar.zeroChipActive.length} Zero-Chip Active Seat{floorCageRadar.zeroChipActive.length === 1 ? '' : 's'}
                    </div>
                    <div className="text-[11px] text-[#A9BDD1] truncate">
                      {floorCageRadar.zeroChipActive.slice(0, 2).map((u) => `${u.player_name} (T${u.table_number})`).join(', ')}
                    </div>
                  </div>
                  <SatinButton size="sm" variant="primary" onClick={() => navigateTo('players')}>Fix</SatinButton>
                </div>
              )}
            </div>
          )}
        </div>
        )}

        <div className={styles.metrics}>
            <StatCard icon={Users} label="Remaining" value={stats.players_remaining} color="#F2F7FF" />
            <StatCard icon={Trophy} label="Entries" value={stats.total_entries} color="#F2F7FF" />
            <StatCard icon={DollarSign} label="Prize Pool" value={formatMoney(stats.prize_pool)} color="#F2F7FF" />
            <StatCard icon={RefreshCw} label="Rebuys" value={stats.total_rebuys} color="#BDD0E2" />
            <StatCard icon={Star} label="Add-Ons" value={stats.total_addons} color="#BDD0E2" />
            <StatCard icon={DollarSign} label="Avg Stack" value={formatChips(stats.average_stack)} color="#BDD0E2" />
            {/* Bagged players are inside Remaining above. This breaks out how
                many of them are in a bag rather than in a chair. */}
            {stats.players_bagged > 0 && (
              <StatCard icon={Package} label="Bagged" value={stats.players_bagged} color="#F2F7FF" />
            )}
        </div>

        <div className={styles.two}>
          {open && (
          <SatinPanel className={styles.pad}>
            <SatinButton variant="card" className={styles.clock} onClick={() => navigateTo('clock')}>
                <div className="min-w-0">
                  <div className="flex items-center flex-wrap gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                      {currentBlindRow?.is_break
                        ? (currentBlindRow.label || 'Scheduled Break')
                        : `Level ${displayLevel}`}
                    </span>
                    {isBba && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF]">
                        BBA
                      </span>
                    )}
                    {isClockPaused && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#DC2626]/20 border border-[#EF4444]/50 text-[#F2F7FF]">
                        {pausedElapsedSeconds > 0 ? `PAUSED ${formatClock(pausedElapsedSeconds)}` : 'PAUSED'}
                      </span>
                    )}
                    {isClockPaused && clock?.clock_state?.pause_reason && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                        {clock.clock_state.pause_reason}
                      </span>
                    )}
                  </div>
                  <p className="text-xl font-bold text-white mt-1">
                    {currentBlindRow && !currentBlindRow.is_break
                      ? `${Number(currentBlindRow.small_blind || 0).toLocaleString()} / ${Number(currentBlindRow.big_blind || 0).toLocaleString()}${Number(currentBlindRow.ante || 0) > 0 ? ` (${Number(currentBlindRow.ante).toLocaleString()} ${isBba ? 'BBA' : 'Ante'})` : ''}`
                      : (currentBlindRow?.is_break ? 'Players On Break' : 'Tournament Clock')}
                  </p>
                  {nextLevel && <small>Next · {nextLevel.is_break ? (nextLevel.label || 'Break') :
                    [nextLevel.small_blind, nextLevel.big_blind].map(n => Number(n || 0).toLocaleString()).join(' / ')}</small>}
                </div>
                <div className="text-right">
                  <strong className={styles.time}>{formatClock(liveClockSeconds)}</strong>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-[#9FB3C8] mt-1">
                    {clock?.clock_state?.status === 'running'
                      ? 'Running'
                      : clock?.clock_state?.status === 'paused'
                        ? 'Paused'
                        : 'Ready'}
                  </p>
                </div>
            </SatinButton>
            {nextColorUp && (
              <div className="px-3 py-2 rounded-lg bg-[#132240] border border-[#1054AE]/35 flex items-center gap-2 text-xs">
                <Layers className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                <span className="font-bold text-[#F2F7FF]">Next Color-Up:</span>
                <span className="text-[#F2F7FF] font-medium truncate">
                  {nextColorUp.color_up ? `${nextColorUp.color_up} Chips` : nextColorUp.label}
                </span>
                <span className="ml-auto flex-shrink-0 font-bold text-[#F2F7FF]">
                  {nextColorUp.minutes_until === 0 ? 'Now' : `In ${nextColorUp.minutes_until} Min`}
                </span>
              </div>
            )}

            <div className={styles.clockActions}>
              {canToggleClock && (
                <SatinButton
                  variant={isClockRunning ? 'danger' : 'primary'}
                  type="button"
                  disabled={!!floorControlBusy}
                  onClick={() => handleClockPauseResume()}
                  title={isClockNotStarted ? 'Start Clock' : isClockRunning ? 'Pause Clock' : 'Resume Clock'}
                  aria-label={isClockRunning ? 'Pause Tournament Clock' : isClockPaused ? 'Resume Tournament Clock' : 'Start Tournament Clock'}
                  className="min-h-[44px] px-3 rounded-xl text-white text-xs font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50"
                >
                  {floorControlBusy === 'clock'
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : isClockRunning ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  {isClockRunning ? 'Pause Clock' : isClockPaused ? 'Resume Clock' : 'Start Clock'}
                </SatinButton>
              )}
              <SatinButton variant="secondary"
                type="button"
                onClick={() => navigateTo('clock')}
                className="min-h-[44px] px-3 rounded-xl text-white text-xs font-bold flex items-center justify-center gap-2 active:opacity-90"
              >
                <Monitor className="w-4 h-4" />
                Open Clock
              </SatinButton>
              <SatinButton variant="secondary"
                type="button"
                onClick={handleAnnounceBlinds}
                className="min-h-[44px] px-3 rounded-xl border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:bg-[#1E3A5F]"
              >
                <Volume2 className="w-4 h-4" />
                Announce Blinds
              </SatinButton>
            </div>
          </SatinPanel>
          )}
          <SatinPanel className={styles.pad}>
            <div className={styles.between}>
              <h2>Floor Controls</h2>
              <small>{roomTables?.assigned_count ?? tables.length} Tables · {stats.players_seated ?? 0} Seated</small>
            </div>
            <div className={styles.two}>
              {tournament.status === 'scheduled' && (
                <SatinButton variant="primary" onClick={openRegistration} disabled={lifecycleBusy}
                  className="w-full h-12 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50">
                  {lifecycleBusy ? <Loader2 className="w-5 h-5 animate-spin" /> : <DoorOpen className="w-5 h-5" />}
                  Open Registration
                </SatinButton>
              )}

              {['registration', 'registering'].includes(tournament.status) && (
                <SatinButton variant="primary" onClick={startTournament} disabled={lifecycleBusy}
                  className="w-full h-12 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50">
                  {lifecycleBusy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Play className="w-5 h-5" />}
                  Start Tournament
                </SatinButton>
              )}
              {canToggleClock && <>
                <SatinButton variant={alerts.on_break ? 'primary' : 'secondary'}
                  onClick={handleBreakToggle}
                  disabled={!!floorControlBusy}
                  className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-50 ${alerts.on_break
                    ? 'text-white'
                    : 'text-[#F2F7FF] border border-[#445E77]'
                    }`}
                >
                  {floorControlBusy === 'break' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Coffee className="w-4 h-4" />}
                  {alerts.on_break ? 'End Break' : 'Start Break'}
                </SatinButton>
                <SatinButton variant={alerts.hand_for_hand ? 'danger' : 'secondary'}
                  onClick={handleHandForHand}
                  disabled={!!floorControlBusy}
                  className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-50 ${alerts.hand_for_hand
                    ? 'text-white'
                    : 'text-[#F2F7FF] border border-[#445E77]'
                    }`}
                >
                  {floorControlBusy === 'h4h' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Hand className="w-4 h-4" />}
                  {alerts.hand_for_hand ? 'End H4H' : 'Hand-For-Hand'}
                </SatinButton>
                <SatinButton variant="secondary"
                  onClick={() => setConfirmFinalTable(true)}
                  disabled={!!floorControlBusy || tournament.status === 'final_table' || alerts.final_table || (stats.players_remaining || 0) > 10}
                  className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 active:scale-[0.98] disabled:opacity-40 ${(tournament.status === 'final_table' || alerts.final_table)
                    ? 'text-white'
                    : 'text-[#F2F7FF] border border-[#1054AE]/40'
                    }`}
                >
                  {floorControlBusy === 'final_table' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Star className="w-4 h-4" />}
                  {(tournament.status === 'final_table' || alerts.final_table) ? 'Final Table Live' : 'Final Table'}
                </SatinButton>
              </>}
              <SatinButton variant="primary" title="Push Alert To Players" onClick={() => setPushModal(true)}>
                <Bell size={17} />Push Alert
              </SatinButton>
              {open && <SatinButton onClick={() => setTask({ mode: 'assign' })}><LayoutGrid size={17}/>Assign Tables</SatinButton>}
              <SatinButton onClick={() => navigateTo('tables')}><LayoutGrid size={17}/>Seat Draw &amp; Balance</SatinButton>
            </div>
          </SatinPanel>
        </div>
        <div className={styles.quick}>
          <PhotoKey title="Add Player" detail="Entry & Re-Entry" art="commander-waitlist-desk" onClick={() => navigateTo('register')} />
          <PhotoKey title="Move Player" detail="Assign A Seat" art="players" disabled={!open} onClick={() => setTask({mode: 'move'})} />
          <PhotoKey title="Break Table" detail="Review Seat Moves" art="commander-tables" disabled={!open} onClick={() => setTask({mode: 'break'})} />
          <PhotoKey title="Print Receipt" detail="Find A Ticket" art="cashier" onClick={() => setTask({mode: 'print'})} />
        </div>
        {task && tournament && <FloorDesk key={tournamentId} tournament={tournament} task={task} Sheet={task.mode === 'assign' ? AssignTablesDialog : undefined}
          onClose={() => setTask(null)} onChange={() => Promise.all([fetchFloor(), fetchTables()])} />}
        {/* ===== ALERT BANNER ===== */}
        {(alerts.seat_conflicts?.length > 0 || alerts.imbalanced || alerts.can_break_table || stats.late_reg_open) && (
          <div className="px-4 py-2 space-y-2">
            {/* Seat conflicts outrank every other alert: two players are sitting
                in one chair right now and the floor has to move one of them. */}
            {alerts.seat_conflicts?.length > 0 && (
              <SatinButton variant="danger" onClick={() => navigateTo('tables')}
                className="w-full flex items-start gap-3 px-4 py-3 border-2 border-[#EF4444]/50 rounded-xl active:bg-[#EF4444]/25">
                <AlertTriangle className="w-5 h-5 text-[#EF4444] flex-shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0 text-left">
                  {alerts.seat_conflicts.slice(0, 3).map((c, i) => (
                    <span key={`${c.table_number}-${c.seat_number}-${i}`} className="block text-[#EF4444] text-sm font-bold">
                      Seat Conflict: Table {c.table_number} Seat {c.seat_number} Has {c.players?.length || 2} Players
                    </span>
                  ))}
                  {alerts.seat_conflicts.length > 3 && (
                    <span className="block text-[#EF4444] text-xs font-medium mt-0.5">
                      And {alerts.seat_conflicts.length - 3} More
                    </span>
                  )}
                </div>
                <ChevronRight className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
              </SatinButton>
            )}
            {alerts.imbalanced && (
              <SatinButton variant="danger" onClick={() => navigateTo('tables')}
                className="w-full flex items-center gap-3 px-4 py-3 border border-[#EF4444]/30 rounded-xl">
                <AlertTriangle className="w-5 h-5 text-[#EF4444] flex-shrink-0" />
                <span className="text-[#EF4444] text-sm font-medium flex-1 text-left">Tables Are Imbalanced</span>
                <ChevronRight className="w-4 h-4 text-[#EF4444]" />
              </SatinButton>
            )}
            {alerts.can_break_table && (
              <SatinButton variant="primary" onClick={() => navigateTo('tables')}
                className="w-full flex items-center gap-3 px-4 py-3 border border-[#1054AE]/30 rounded-xl">
                <LayoutGrid className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                <span className="text-[#F2F7FF] text-sm font-medium flex-1 text-left">A Table Can Be Broken</span>
                <ChevronRight className="w-4 h-4 text-[#F2F7FF]" />
              </SatinButton>
            )}
            {stats.late_reg_open && (
              <div className="flex items-center gap-3 px-4 py-3 bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-xl">
                <UserPlus className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                <span className="text-[#F2F7FF] text-sm font-medium">
                  Late Registration Open, {stats.levels_until_late_reg_closes} Level{stats.levels_until_late_reg_closes !== 1 ? 's' : ''} Remaining
                </span>
              </div>
            )}
          </div>
        )}

        <AlternatesDesk
          tournament={tournament}
          alternates={alternates}
          room={seatRoom}
          write={commanderFetch}
          onToast={setToast}
          onSeated={() => fetchFloor()}
        />

        {/* ===== SYNCHRONIZED HAND-FOR-HAND TABLE TRACKER ===== */}
        {h4hActive && (
          <div className="min-w-0">
            <div className="bg-[#0A1829] border-2 border-[#1054AE]/50 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <Hand className="w-5 h-5 text-[#F2F7FF]" />
                  <div>
                    <p className="text-sm font-bold text-[#F2F7FF]">Hand-For-Hand Table Tracker</p>
                    <p className="text-xs text-[#F2F7FF] font-semibold">
                      Round #{h4hRoundNumber} · {h4hCompletedCount} Of {h4hTotalTables} Tables Complete
                    </p>
                  </div>
                </div>
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => fetchHandForHand()}
                  disabled={!!h4hBusy}
                  aria-label="Refresh Hand-For-Hand Tracker"
                  className="min-h-[44px] sm:min-h-[36px] px-2.5 rounded-lg border border-[#445E77] text-[#BDD0E2] text-xs font-bold flex items-center gap-1.5 active:bg-[#1B3753]"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Sync
                </SatinButton>
              </div>

              {h4hAllComplete && (
                <div className="px-3.5 py-2.5 rounded-xl bg-[#1054AE]/15 border border-[#1054AE]/50 flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                  <span className="text-sm font-bold text-[#F2F7FF]">
                    All Tables Complete - Ready To Deal Next Hand
                  </span>
                </div>
              )}

              {h4hActiveTables.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {h4hActiveTables.map((tableNum) => {
                    const isComplete = h4hCompletedSet.has(Number(tableNum));
                    const isBusy = h4hBusy === `table-${tableNum}`;
                    return (
                      <SatinButton variant={isComplete ? 'primary' : 'secondary'}
                        key={tableNum}
                        type="button"
                        disabled={!!h4hBusy}
                        onClick={() => handleH4HTableToggle(tableNum, isComplete)}
                        className={`min-h-[48px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2 active:scale-[0.98] transition-all disabled:opacity-50 ${
                          isComplete
                            ? 'border-[#1054AE] text-[#F2F7FF]'
                            : 'border-[#445E77] text-[#BDD0E2]'
                        }`}
                      >
                        <div className="min-w-0">
                          <span className="block text-sm font-bold text-[#F2F7FF]">Table {tableNum}</span>
                          <span className={`block text-[11px] font-semibold ${isComplete ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                            {isComplete ? 'Complete' : 'In Progress'}
                          </span>
                        </div>
                        {isBusy ? (
                          <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF] flex-shrink-0" />
                        ) : isComplete ? (
                          <CheckCircle2 className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                        ) : (
                          <Hand className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                        )}
                      </SatinButton>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-[#BDD0E2]">No Active Seated Tables Found For Hand-For-Hand Tracking.</p>
              )}

              <SatinButton variant="primary"
                type="button"
                disabled={!!h4hBusy}
                onClick={handleH4HNextHand}
                className={`w-full min-h-[48px] px-4 rounded-xl text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50 ${
                  h4hAllComplete
                    ? 'text-white'
                    : 'text-white border border-[#1054AE]/40'
                }`}
              >
                {h4hBusy === 'next_hand' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                Deal Next Hand
              </SatinButton>
            </div>
          </div>
        )}

        {open && roomTables?.assigned_count === 0 && <SatinPanel className={styles.pad}>
          <div className={styles.between}><b>No Tables Assigned</b>
            <SatinButton onClick={() => router.push('/commander/table-assignments')}>Table Assignments</SatinButton></div>
        </SatinPanel>}
        <SatinPanel className={styles.pad}>
          <div className={styles.between}>
            <h2>Table Map</h2>
            <SatinButton onClick={() => navigateTo('tables')}>Manage Tables <ChevronRight size={16}/></SatinButton>
          </div>
          <div className={styles.tableStrip}>
            {tables.map(t => <SatinButton key={t.table_number} variant={t.color === 'red' ? 'danger' : 'secondary'}
              onClick={() => navigateTo('tables?table=' + t.table_number)}>
              <span>Table {t.table_number}</span><b>{t.player_count} / {t.max_seats}</b>
            </SatinButton>)}
            {roomTables?.assigned_tables?.filter(t => !t.player_count && !tables.some(x => x.table_number === t.table_number))
              .map(t => <SatinButton key={t.table_number} onClick={() => setTask({ mode: 'move', destination: t.table_number })}>
                Table {t.table_number}<small>Empty</small>
              </SatinButton>)}
            {!tables.length && !roomTables?.assigned_count && <small>No Seated Players</small>}
          </div>
        </SatinPanel>
        <div className={styles.tools}>
          <SatinButton onClick={() => navigateTo('chips')}><Coins size={18}/>Chip Counts</SatinButton>
          <SatinButton onClick={() => navigateTo('color-up')}><Layers size={18}/>Color Up</SatinButton>
          <SatinButton onClick={() => navigateTo('dealers')}><ArrowRightLeft size={18}/>Dealer Rotation</SatinButton>
          <SatinButton
            onClick={() => setCombineFlightsOpen(true)}
            data-testid="td-index-combine-flights-btn"
            className="min-h-[44px]"
          >
            <Package size={18} />Combine Day 1 Flights
          </SatinButton>
          <SatinButton onClick={() => router.push(`/commander/tournaments/${tournamentId}/settings`)}><Settings size={18}/>Event Settings</SatinButton>
        </div>
        {/* ===== FINAL RESULTS =====
            Only surfaces once the event is actually near its end. Deliberately
            a button and not a bottom-nav item: a seventh nav entry shrinks
            every target below the 44px minimum at 375px. */}
        {['final_table', 'completed', 'hand_for_hand'].includes(tournament.status) && (
          <div className="min-w-0">
            <SatinButton variant="primary" onClick={() => navigateTo('results')}
              className="w-full border border-[#1054AE]/30 rounded-xl p-4 flex items-center justify-between active:bg-[#1054AE]/20 transition-colors">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-[#1054AE]/20 flex items-center justify-center">
                  <Trophy className="w-5 h-5 text-[#F2F7FF]" />
                </div>
                <div className="flex flex-col items-start">
                  <span className="text-white font-semibold text-base">Final Results</span>
                  <span className="text-[#BDD0E2] text-xs text-left">
                    {tournament.status === 'completed'
                      ? 'View, Print And Export The Results'
                      : 'Finishing Order, Payouts And Finalize'}
                  </span>
                </div>
              </div>
              <ChevronRight className="w-5 h-5 text-[#F2F7FF]" />
            </SatinButton>
          </div>
        )}

        {/* ===== MULTI-DAY: END DAY / RESUME DAY =====
            Only rendered for a multi-day event. Two mutually exclusive states:
              - field is bagged  -> the next thing to do is resume
              - field is seated  -> the next thing to do is close the day
            Resume wins when anything is bagged, because a half-bagged field
            still has to be brought back before it can be closed again. */}
        {tournament.is_multi_day && !['completed', 'cancelled'].includes(tournament.status) && (
          <div className="min-w-0">
            {stats.players_bagged > 0 ? (
              <SatinButton
                variant="primary"
                onClick={() => setResumeDayOpen(true)}
                data-testid="td-open-resume-day-btn"
                className="w-full min-h-[44px] border border-[#1054AE]/30 rounded-xl p-4 flex items-center justify-between active:bg-[#1054AE]/20 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-[#1054AE]/20 flex items-center justify-center">
                    <Play className="w-5 h-5 text-[#F2F7FF]" />
                  </div>
                  <div className="flex flex-col items-start">
                    <span className="text-white font-semibold text-base">
                      Start Next Day (Day {(tournament.current_day || 1) + 1})
                    </span>
                    <span className="text-[#BDD0E2] text-xs text-left">
                      {stats.players_bagged.toLocaleString()} Bagged Player{stats.players_bagged === 1 ? '' : 's'} Waiting, Fresh Random Seat Draw
                    </span>
                  </div>
                </div>
                <ChevronRight className="w-5 h-5 text-[#F2F7FF]" />
              </SatinButton>
            ) : (
              <SatinButton variant="primary" onClick={() => setMultiDayAction('bag')}
                disabled={!stats.players_seated}
                className="w-full border border-[#1054AE]/30 rounded-xl p-4 flex items-center justify-between active:bg-[#1054AE]/20 transition-colors disabled:opacity-50">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-[#1054AE]/20 flex items-center justify-center">
                    <Package className="w-5 h-5 text-[#F2F7FF]" />
                  </div>
                  <div className="flex flex-col items-start">
                    <span className="text-white font-semibold text-base">End Day, Bag And Tag</span>
                    <span className="text-[#BDD0E2] text-xs text-left">
                      {stats.players_seated
                        ? `Bag ${stats.players_seated.toLocaleString()} Stack${stats.players_seated === 1 ? '' : 's'}, Print Tags, Release The Tables`
                        : 'Nobody Is Seated Right Now'}
                    </span>
                  </div>
                </div>
                <ChevronRight className="w-5 h-5 text-[#F2F7FF]" />
              </SatinButton>
            )}
            {tournament.resume_time && stats.players_bagged > 0 && (
              <p className="text-[#BDD0E2] text-xs mt-2 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-[#BDD0E2]" />
                Scheduled Restart: {new Date(tournament.resume_time).toLocaleString()}
              </p>
            )}
          </div>
        )}

        {/* ===== GUARANTEE OVERLAY RADAR STRIP ===== */}
        {overlayRadar && overlayBadge && (
          <div className="min-w-0">
            <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <TrendingUp className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                  <span className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">
                    Guarantee Overlay Radar
                  </span>
                </div>
                <span className={`px-2.5 py-1 rounded-full text-xs font-bold border ${overlayBadge.badgeClass}`}>
                  {overlayBadge.label}
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-[#132A42] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.min(100, Math.max(0, Number(overlayRadar.coveragePercent) || 0))}%`,
                    backgroundColor: overlayBadge.barColor
                  }}
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="bg-[#040D18] rounded-lg px-2.5 py-1.5 border border-[#132A42]">
                  <p className="text-[10px] text-[#BDD0E2] uppercase tracking-wider">Coverage</p>
                  <p className="font-bold text-[#F2F7FF] tabular-nums">
                    {Math.round(Number(overlayRadar.coveragePercent) || 0)}% Of {formatMoney(guaranteedPoolAmount)}
                  </p>
                </div>
                <div className="bg-[#040D18] rounded-lg px-2.5 py-1.5 border border-[#132A42]">
                  <p className="text-[10px] text-[#BDD0E2] uppercase tracking-wider">Current Overlay</p>
                  <p className={`font-bold tabular-nums ${overlayRadar.overlayAmount > 0 ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                    {overlayRadar.overlayAmount > 0 ? formatMoney(overlayRadar.overlayAmount) : 'Covered'}
                  </p>
                </div>
                <div className="bg-[#040D18] rounded-lg px-2.5 py-1.5 border border-[#132A42]">
                  <p className="text-[10px] text-[#BDD0E2] uppercase tracking-wider">Entries Needed</p>
                  <p className="font-bold text-[#F2F7FF] tabular-nums">
                    {overlayRadar.entriesNeededToCover > 0
                      ? `${Number(overlayRadar.entriesNeededToCover).toLocaleString()} More`
                      : '0 Needed'}
                  </p>
                </div>
                <div className="bg-[#040D18] rounded-lg px-2.5 py-1.5 border border-[#132A42]">
                  <p className="text-[10px] text-[#BDD0E2] uppercase tracking-wider">Projected Pool</p>
                  <p className="font-bold text-[#F2F7FF] tabular-nums">
                    {formatMoney(Math.round(Number(overlayRadar.projectedFinalPrizePool) || 0))}
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ===== CHIP LEADER & PAYOUTS ===== */}
        {(chipLeader || tournament.paying_places || tournament.actual_prizepool) && (
          <div className="px-4 py-2 grid grid-cols-2 gap-2">
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-3">
              <div className="flex items-center gap-1 mb-1">
                <Trophy className="w-3.5 h-3.5" style={{ color: '#F2F7FF' }} />
                <span className="text-[10px] text-[#BDD0E2] uppercase tracking-wider">Chip Leader</span>
              </div>
              <p className="text-sm font-bold text-white truncate">{chipLeader ? chipLeader.name : '--'}</p>
              <p className="text-xs text-[#F2F7FF] font-medium">{chipLeader ? `${formatChips(chipLeader.chips)} Chips` : ''}</p>
            </div>
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-3">
              <div className="flex items-center gap-1 mb-1">
                <DollarSign className="w-3.5 h-3.5" style={{ color: '#F2F7FF' }} />
                <span className="text-[10px] text-[#BDD0E2] uppercase tracking-wider">{open ? 'Prize Pool / Paying' : 'Prize Pool'}</span>
              </div>
              <p className="text-sm font-bold text-white truncate">{formatMoney(tournament.actual_prizepool || stats.prize_pool)}</p>
              <p className="text-xs text-[#BDD0E2] font-medium">{directorPrizeLabel(floor)}</p>
              {stats.overlay_amount > 0 && (
                <p className="text-xs text-[#EF4444] font-medium">Overlay {formatMoney(stats.overlay_amount)}</p>
              )}
            </div>
          </div>
        )}

        {/* ===== RECENT ELIMINATIONS ===== */}
        {floor.eliminated && floor.eliminated.length > 0 && (
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
              Recent Eliminations
            </h2>
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] divide-y divide-[#445E77]">
              {floor.eliminated.slice(0, 5).map((e, i) => (
                <div key={e.entry_id} className="px-4 py-3 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-[#BDD0E2] w-6 text-right">
                      {e.finish_position ? `#${e.finish_position}` : '--'}
                    </span>
                    <span className="text-sm text-[#F2F7FF]">{e.player_name}</span>
                  </div>
                  {e.payout_amount > 0 && (
                    <span className="text-sm font-medium text-[#F2F7FF]">
                      {formatMoney(e.payout_amount)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <TdMediaFeedComposerPanel
          tournamentId={tournamentId}
          tournament={floor?.tournament || null}
          venueName={floor?.tournament?.venue_name || ''}
          entries={floor?.entries || []}
          onNotify={setToast}
        />

        <BlackoutCrashBinderPanel
          venueId={floor?.tournament?.venue_id || null}
          venueName={floor?.tournament?.venue_name || ''}
          tournamentId={tournamentId}
        />

        <details className="rounded-xl border border-[#445E77] bg-[#0A1829]">
          <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold">Shift Handoff</summary>
          <div className="space-y-3 px-4 pb-4">
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div><dt className="text-[#BDD0E2]">Event</dt><dd className="break-words">{tournament.name}</dd></div>
              <div><dt className="text-[#BDD0E2]">Day And Flight</dt><dd>Day {tournament.current_day || 1}{tournament.flight_label ? ` · ${tournament.flight_label}` : ''}</dd></div>
              <div><dt className="text-[#BDD0E2]">Level</dt><dd>{!open ? statusConf.label : clock?.clock_state?.status === 'not_started' ? 'Awaiting Start' : (currentBlindRow?.is_break || alerts.on_break ? 'Break' : `Level ${displayLevel}`)}</dd></div>
              <div><dt className="text-[#BDD0E2]">Registration</dt><dd>{open && stats.late_reg_open ? `Open · ${stats.levels_until_late_reg_closes ?? 0} Levels Remaining` : ['registration', 'registering'].includes(tournament.status) ? 'Open' : 'Closed'}</dd></div>
            </dl>
            <div>
              <p className="text-sm font-semibold">Floor Issues</p>
              <ul className="mt-1 space-y-1 text-sm text-[#BDD0E2]">
                {alerts.seat_conflicts.length > 0 && <li><button className="min-h-11 underline" onClick={() => navigateTo('tables')}>{alerts.seat_conflicts.length} Seat {alerts.seat_conflicts.length === 1 ? 'conflict' : 'conflicts'}</button></li>}
                {alerts.imbalanced && <li>Tables Are Imbalanced</li>}
                {stats.players_alternate > 0 && <li>{stats.players_alternate} Waiting In Alternates</li>}
                {h4hActive && !h4hAllComplete && <li>Hand-For-Hand Is Waiting For {Math.max(0, h4hTotalTables - h4hCompletedCount)} Tables</li>}
                {!alerts.seat_conflicts.length && !alerts.imbalanced && !stats.players_alternate && (!h4hActive || h4hAllComplete) && <li>No Active Floor Alerts</li>}
              </ul>
            </div>
            {floorConfirmedAt && <p className="text-xs text-[#BDD0E2]">Last Confirmed <time dateTime={new Date(floorConfirmedAt).toISOString()}>{new Date(floorConfirmedAt).toLocaleTimeString()}</time></p>}
          </div>
        </details>

        {open && <SatinPanel as="details">
          <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold">Cancel Event</summary>
          <div className="px-4 pb-4">
              {!['completed', 'cancelled'].includes(tournament.status) && (
                !confirmCancel ? (
                  <SatinButton variant="secondary" onClick={() => setConfirmCancel(true)} disabled={lifecycleBusy}
                    className="w-full h-11 rounded-xl text-[#BDD0E2] text-sm font-medium flex items-center justify-center gap-2 active:bg-[#1B3753] disabled:opacity-50">
                    <Ban className="w-4 h-4" /> Cancel Tournament
                  </SatinButton>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-[#F2F7FF]">
                      Cancel {tournament.name}? The Event Is Marked Cancelled And Ended. {['scheduled', 'registration', 'registering'].includes(tournament.status) ? 'Every Buy-In Is Voided In The Drawer As A Refund.' : 'Play Has Started, So Buy-Ins Are Not Refunded Automatically.'}
                    </p>
                    <div className="flex gap-2">
                      <SatinButton variant="secondary" onClick={() => setConfirmCancel(false)} disabled={lifecycleBusy}
                        className="flex-1 h-12 rounded-xl text-[#F2F7FF] text-sm font-bold active:bg-[#1B3753] disabled:opacity-50">
                        Keep It
                      </SatinButton>
                      <SatinButton variant="danger" onClick={cancelTournament} disabled={lifecycleBusy}
                        className="flex-1 h-12 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50">
                        {lifecycleBusy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Ban className="w-5 h-5" />}
                        Yes, Cancel
                      </SatinButton>
                    </div>
                  </div>
                )
              )}
          </div>
        </SatinPanel>}
        {/* ===== ACTIVITY LOG SHEET =====
            Opened from the header icon row. The floating button that used to
            open it covered the Next Color-Up bar (2026-12-07 QA, B-22). */}
        {showActivityLog && (
          <SatinDialog
            id="td-control-activity-log"
            open
            onDismiss={() => setShowActivityLog(false)}
            labelledBy="td-activity-log-title"
            className="items-end sm:items-center p-0 sm:p-4"
            sheetClassName="w-full max-w-lg max-h-[70vh] flex flex-col p-0 overflow-hidden rounded-t-2xl sm:rounded-2xl"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#445E77]">
              <h3 id="td-activity-log-title" className="text-lg font-bold text-white">Activity Log</h3>
              <SatinButton
                variant="secondary"
                onClick={() => setShowActivityLog(false)}
                aria-label="Close Activity Log"
                className="w-11 h-11 sm:w-10 sm:h-10 rounded-full flex items-center justify-center"
              >
                <X className="w-5 h-5 text-white" />
              </SatinButton>
            </div>
            <div className="overflow-y-auto px-2 py-2">
              {floor.entries && floor.entries.length > 0 ? (
                <div className="divide-y divide-[#445E77]">
                  {sortedActivityEntries.map((e, i) => {
                    const isEliminated = e.status === 'eliminated';
                    const isAlternate = e.status === 'alternate';
                    // Seat-holding statuses only. A bagged player is still in
                    // the tournament but is not in a chair, so they get their
                    // own line rather than being shown "Seated T?-S?".
                    const isActive = ['active', 'seated'].includes(e.status);
                    const isBagged = e.status === 'bagged';
                    const time = e.eliminated_at || e.registered_at;
                    const timeStr = time ? new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

                    return (
                      <div key={e.entry_id + '-' + i} className="px-4 py-3 flex items-center gap-3">
                        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${isEliminated ? 'bg-[#EF4444]' :
                          isAlternate || isBagged ? 'bg-[#1054AE]' :
                            isActive ? 'bg-[#0C55C0]' : 'bg-[#0C55C0]'
                          }`} />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm text-[#F2F7FF] truncate">{e.player_name}</p>
                          <p className="text-xs text-[#BDD0E2] mt-0.5">
                            {isEliminated ? `Eliminated #${e.finish_position || '?'}` :
                              isAlternate ? 'Added To Alternates' :
                                isBagged ? `Bagged ${formatChips(e.current_chips)}` :
                                  isActive ? `Seated T${e.table_number || '?'}-S${e.seat_number || '?'}` :
                                    'Registered'}
                            {e.rebuy_count > 0 ? ` • ${e.rebuy_count}R` : ''}
                            {e.addon_taken ? ' • Add-On' : ''}
                          </p>
                        </div>
                        <span className="text-xs text-[#BDD0E2] flex-shrink-0">{timeStr}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-8 text-center text-[#BDD0E2]">No Activity Yet</div>
              )}
            </div>
          </SatinDialog>
        )}

        {/* ===== MULTI-DAY CONFIRMATION MODAL =====
            Both actions move the whole field at once, so both are confirmed.
            The copy spells out the side effects the TD cannot see from the
            button: bag-and-tag RELEASES the tables, and resume needs them
            back before it will run. */}
        {multiDayAction && (
          <SatinDialog
            id="td-control-multi-day"
            open
            onDismiss={() => { if (!multiDayBusy) setMultiDayAction(null); }}
            disableEscape={multiDayBusy}
            labelledBy="td-multi-day-title"
            className="items-end sm:items-center"
            sheetClassName="w-full max-w-lg p-5 space-y-4"
          >
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-full flex items-center justify-center bg-[#1054AE]/20">
                {multiDayAction === 'bag'
                  ? <Package className="w-5 h-5 text-[#F2F7FF]" />
                  : <Play className="w-5 h-5 text-[#F2F7FF]" />}
              </div>
              <h3 id="td-multi-day-title" className="text-lg font-bold text-white">
                {multiDayAction === 'bag'
                  ? `End Day ${tournament.current_day || 1}?`
                  : `Start Day ${(tournament.current_day || 1) + 1}?`}
              </h3>
            </div>
            {multiDayAction === 'bag' ? (
              <div className="text-[#BDD0E2] text-sm space-y-2">
                <p>
                  Every Seated Player Is Bagged With Their Current Chip Count
                  ({stats.players_seated ? stats.players_seated.toLocaleString() : 0} Player
                  {stats.players_seated === 1 ? '' : 's'}, {formatChips(stats.total_chips)} In Play).
                </p>
                <p>Bag Tags Are Sent To The Print Station, One Per Player.</p>
                <p>The Tournament Is Paused And Its Tables Are Released Back To The Room.</p>
                <p className="text-[#F2F7FF]">
                  You Will Need To Assign Tables Again Before The Next Day Can Start.
                </p>
              </div>
            ) : (
              <div className="text-[#BDD0E2] text-sm space-y-2">
                <p>
                  {stats.players_bagged.toLocaleString()} Bagged Player
                  {stats.players_bagged === 1 ? '' : 's'} Return With The Chip Count They Bagged.
                </p>
                <p>A Fresh Random Seat Draw Is Run Across The Assigned Tables.</p>
                <p>Seat Cards Are Sent To The Print Station And The Tournament Goes Back To Running.</p>
                <p>Start The Clock From The Clock Screen When The Field Is Seated.</p>
                {tableSetup && tableSetup.assigned_count < 1 && (
                  <p className="text-[#EF4444]">
                    No Tables Are Assigned Yet. Assign Tables First Or This Will Be Refused.
                  </p>
                )}
              </div>
            )}
            <div className="flex gap-3">
              <SatinButton variant="secondary" onClick={() => setMultiDayAction(null)} disabled={multiDayBusy}
                className="flex-1 py-3 rounded-xl text-[#F2F7FF] text-base font-medium active:bg-[#1B3753] disabled:opacity-50">
                Cancel
              </SatinButton>
              <SatinButton variant="primary" onClick={runMultiDayAction} disabled={multiDayBusy}
                className="flex-1 py-3 rounded-xl text-white text-base font-bold active:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2">
                {multiDayBusy
                  ? <Loader2 className="w-4 h-4 animate-spin" />
                  : (multiDayAction === 'bag' ? <Package className="w-4 h-4" /> : <Play className="w-4 h-4" />)}
                {multiDayAction === 'bag' ? 'Bag And Tag' : 'Start The Day'}
              </SatinButton>
            </div>
          </SatinDialog>
        )}

        {/* ===== BROADCAST MESSAGE MODAL ===== */}
        {messageModal && (
          <SatinDialog
            id="td-control-broadcast-message"
            open
            onDismiss={() => { if (!sendingMessage) setMessageModal(false); }}
            disableEscape={sendingMessage}
            labelledBy="td-broadcast-message-title"
            className="items-end sm:items-center"
            sheetClassName="w-full max-w-lg p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="td-broadcast-message-title" className="text-lg font-bold text-white">Broadcast Announcement</h3>
              <SatinButton variant="primary" onClick={() => { setMessageModal(false); setPushModal(true); }}
                className="px-3 py-1.5 rounded-lg text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5" /> Push To Players
              </SatinButton>
            </div>
            <textarea
              value={messageText}
              onChange={e => setMessageText(e.target.value)}
              placeholder="Enter Message For Clock Displays..."
              rows={3}
              className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-4 py-3 text-[#F2F7FF] text-base placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE] resize-none"
              autoFocus
            />
            <div className="flex gap-2 flex-wrap">
              {ANNOUNCEMENT_PRESETS.map(q => (
                <SatinButton variant="secondary" key={q} onClick={() => setMessageText(q)}
                  className="px-3 py-2 rounded-lg text-[#BDD0E2] text-xs active:bg-[#1B3753]">
                  {q}
                </SatinButton>
              ))}
            </div>
            <div className="flex gap-3">
              <SatinButton variant="secondary" onClick={() => setMessageModal(false)}
                className="flex-1 py-3 rounded-xl text-[#F2F7FF] text-base font-medium active:bg-[#1B3753]">
                Cancel
              </SatinButton>
              <SatinButton variant="primary" onClick={handleSendMessage}
                disabled={!messageText.trim() || sendingMessage}
                className="flex-1 py-3 rounded-xl text-white text-base font-medium active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2">
                {sendingMessage ? <Loader2 className="w-4 h-4 animate-spin" /> : <Volume2 className="w-4 h-4" />}
                Broadcast
              </SatinButton>
            </div>
          </SatinDialog>
        )}

        {/* ===== PLAYER PUSH NOTIFICATION MODAL ===== */}
        {pushModal && (
          <SatinDialog
            id="td-control-push-alert"
            open
            onDismiss={() => { if (!sendingPush) setPushModal(false); }}
            disableEscape={sendingPush}
            labelledBy="td-push-alert-title"
            className="items-end sm:items-center"
            sheetClassName="w-full max-w-lg p-5 space-y-4"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-[#0C55C0]/20 flex items-center justify-center">
                <Bell className="w-5 h-5 text-[#F2F7FF]" />
              </div>
              <div>
                <h3 id="td-push-alert-title" className="text-lg font-bold text-white">Push Alert To Players</h3>
                <p className="text-xs text-[#BDD0E2]">Sends A Push And In-App Alert To All Active And Bagged Players.</p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {PUSH_ALERT_TYPES.map(pt => (
                <SatinButton variant={pushType === pt.key ? 'primary' : 'secondary'}
                  key={pt.key}
                  onClick={() => setPushType(pt.key)}
                  className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold text-left border ${pushType === pt.key
                    ? 'border-[#1054AE] text-white'
                    : 'border-[#445E77] text-[#BDD0E2]'
                    }`}
                >
                  {pt.label}
                </SatinButton>
              ))}
            </div>
            <textarea
              value={pushText}
              onChange={e => setPushText(e.target.value)}
              placeholder={pushType === 'custom' ? 'Enter Custom Player Alert...' : 'Optional Custom Message Override...'}
              rows={2}
              className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-4 py-3 text-[#F2F7FF] text-sm placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE] resize-none"
            />
            <div className="flex gap-3">
              <SatinButton variant="secondary" onClick={() => setPushModal(false)} disabled={sendingPush}
                className="flex-1 py-3 rounded-xl text-[#F2F7FF] text-base font-medium active:bg-[#1B3753] disabled:opacity-50">
                Cancel
              </SatinButton>
              <SatinButton variant="primary" onClick={handleSendPush}
                disabled={sendingPush || (pushType === 'custom' && !pushText.trim())}
                className="flex-1 py-3 rounded-xl text-white text-base font-bold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2">
                {sendingPush ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                {sendingPush ? 'Sending...' : 'Send Push Alert'}
              </SatinButton>
            </div>
          </SatinDialog>
        )}

        {/* ===== FINAL TABLE CONFIRMATION MODAL ===== */}
        {confirmFinalTable && (
          <SatinDialog
            id="td-control-final-table"
            open
            onDismiss={() => { if (!floorControlBusy) setConfirmFinalTable(false); }}
            disableEscape={Boolean(floorControlBusy)}
            labelledBy="td-final-table-title"
            sheetClassName="w-full max-w-sm p-6"
          >
            <div className="text-center mb-4">
              <div className="w-12 h-12 rounded-full bg-[#0C55C0]/20 mx-auto mb-3 flex items-center justify-center">
                <Star className="w-6 h-6 text-[#F2F7FF]" />
              </div>
              <h3 id="td-final-table-title" className="text-lg font-bold text-white">Start Final Table?</h3>
              <p className="text-sm text-[#BDD0E2] mt-1">
                Combines All Remaining Players Onto Table 1 And Activates Final Table Mode.
              </p>
            </div>
            <div className="flex gap-3">
              <SatinButton variant="secondary" onClick={() => setConfirmFinalTable(false)} disabled={!!floorControlBusy}
                className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753] disabled:opacity-50">
                Cancel
              </SatinButton>
              <SatinButton variant="primary" onClick={handleFinalTable} disabled={!!floorControlBusy}
                className="flex-1 py-3 rounded-xl text-white font-bold active:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2">
                {floorControlBusy === 'final_table' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Star className="w-4 h-4" />}
                Confirm
              </SatinButton>
            </div>
          </SatinDialog>
        )}

        {combineFlightsOpen && (
          <CombineFlightsModal
            open={combineFlightsOpen}
            onClose={() => setCombineFlightsOpen(false)}
            tournamentId={tournamentId}
            tournament={floor?.tournament || null}
            venueId={floor?.tournament?.venue_id || null}
            onToast={setToast}
            onCombined={() => Promise.all([fetchFloor(), fetchTables()])}
          />
        )}

        {resumeDayOpen && (
          <ResumeDayModal
            open={resumeDayOpen}
            onClose={() => setResumeDayOpen(false)}
            tournamentId={tournamentId}
            tournament={floor?.tournament || null}
            stats={floor?.stats || null}
            tableSetup={tableSetup}
            entries={floor?.entries || []}
            onResumed={(data, ok) => {
              setToast({
                type: ok ? 'success' : 'error',
                text: data?.message || (ok ? 'Day Resumed.' : 'Day Partially Started.'),
              });
              Promise.all([fetchFloor(), fetchTables()]);
              broadcastChange('tournaments');
            }}
          />
        )}

      </div>

      <TdQrActionBar
        tournamentId={tournamentId}
        tournament={floor?.tournament || null}
        venueId={floor?.tournament?.venue_id || null}
        onRefresh={fetchFloor}
      />

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', top: 18, right: 16, left: 'auto', width: 'calc(100% - 32px)', zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,

          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          {toast.undoAction && (
            <button
              type="button"
              disabled={!!floorControlBusy}
              onClick={() => {
                const nextAction = toast.undoAction;
                if (undoToastTimerRef.current) clearTimeout(undoToastTimerRef.current);
                setToast(null);
                handleClockPauseResume(nextAction);
              }}
              style={{
                background: 'transparent',
                border: '1px solid rgba(255,255,255,0.65)',
                borderRadius: 8,
                color: '#fff',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 700,
                padding: '4px 8px',
                whiteSpace: 'nowrap',
              }}
            >
              {toast.undoLabel || 'Undo'}
            </button>
          )}
          <button onClick={() => setToast(null)} style={{
            background: 'none', border: 'none', color: '#fff',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
          }}>×</button>
        </div>
      )}
    </CommanderLayout>
  );
}

function StatCard({ icon: Icon, label, value, color }) {
  return (
    <CommanderMetricCard
      label={label} value={value}
      className={styles.stat}
      header={<Icon className="w-4 h-4 mx-auto mb-1" style={{ color }} />}
    />
  );
}
