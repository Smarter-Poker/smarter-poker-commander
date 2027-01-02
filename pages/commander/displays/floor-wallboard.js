/**
 * Pit Boss / Podium Command Wallboard
 * /commander/displays/floor-wallboard
 *
 * Zero-chrome, high-contrast 10-foot-readable live command wallboard combining:
 *  - Room Summary KPIs (Active Tables, Occupancy, Floor Calls, Waitlist, Maintenance)
 *  - Active Tables with Seat Occupancy & 30-Minute Dealer Push Countdowns
 *  - Active Floor Calls with Urgency Icons + Text
 *  - Waitlist Depth By Stakes
 *
 * Auth: follows the displays/dealers.js staff/display pattern (display page;
 * never mounts CommanderLayout or the global header). Live updates via useCommanderSync + 15s refresh.
 */
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import {
  Loader2, AlertTriangle, ShieldAlert, Bell, Clock, Users, Wrench,
  Maximize2, Minimize2, Play, Pause, ArrowLeft, Layers, Volume2, VolumeX, Coins, Timer,
} from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import { SatinButton, SatinChip } from '../../../src/components/commander/shared/Satin';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import WaitlistQr from '../../../src/components/commander/displays/WaitlistQr';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { useTvRealtime } from '../../../src/lib/commander/tvRealtime';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData, getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import useClientNow, { formatClientTime } from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import { requestElementFullscreen } from '../../../src/lib/commander/tvViewportFit';
import { URGENT_ALERT_RING_CSS, useUrgentAlertCue } from '../../../src/lib/commander/floorUrgentAlertCue';
import {
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../../src/lib/commander/tvOfflineSnapshot';

const DOWN_DURATION_MIN = 30;
const WARN_DOWN_MIN = 25;
const CYCLE_VIEWS = ['all', 'tables', 'calls', 'waitlist'];
export const WALLBOARD_DENSITY_MODES = Object.freeze(['compact', 'standard', 'large']);

export const WALLBOARD_DENSITY_CONFIG = Object.freeze({
  compact: {
    label: 'Compact',
    tableGrid: 'grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-2.5',
    cardPadding: 'p-3',
    tableNumClass: 'text-xl',
    stakesClass: 'text-base',
    metaClass: 'text-xs',
  },
  standard: {
    label: 'Standard',
    tableGrid: 'grid-cols-1 md:grid-cols-2 gap-3',
    cardPadding: 'p-4',
    tableNumClass: 'text-2xl',
    stakesClass: 'text-lg',
    metaClass: 'text-sm',
  },
  large: {
    label: 'Large',
    tableGrid: 'grid-cols-1 lg:grid-cols-2 gap-4',
    cardPadding: 'p-5',
    tableNumClass: 'text-3xl',
    stakesClass: 'text-xl',
    metaClass: 'text-base',
  },
});

export function normalizeWallboardDensity(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  return WALLBOARD_DENSITY_MODES.includes(clean) ? clean : 'standard';
}

function titleWords(raw) {
  return String(raw || '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

function normalizeStakesKey(raw) {
  return String(raw || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

export function buildWallboardModel({
  tables = [],
  attention = null,
  rotationData = null,
  rotations = [],
  waitlist = [],
  nowMs = 0,
  // The room's saved down length; the warning keeps its lead time.
  downMinutes = DOWN_DURATION_MIN,
}) {
  const warnMinutes = downMinutes - (DOWN_DURATION_MIN - WARN_DOWN_MIN);
  const tableList = asArray(tables);
  const activeRots = asArray(rotations).filter((r) => r && !r.ended_at);
  const currentString = asArray(rotationData?.current_string?.assignments || rotationData?.current_string);

  // Map active rotation by table number or id
  const rotByTableNum = new Map();
  for (const r of activeRots) {
    if (r.table_number != null) rotByTableNum.set(String(r.table_number), r);
  }
  const stringByTableNum = new Map();
  for (const s of currentString) {
    if (s?.table_number != null) stringByTableNum.set(String(s.table_number), s);
  }

  // Extract open floor calls from attention feed (supports both raw DB call columns
  // and enriched Needs Attention call rows from floorAttention.js).
  const rawCalls = asArray(attention?.feeds?.calls?.rows || attention?.data?.feeds?.calls?.rows);
  const callsByTableNum = new Map();
  const activeCalls = rawCalls.map((c, idx) => {
    const hrefCallId = typeof c.href === 'string'
      ? (c.href.match(/[?&]callId=([^&]+)/)?.[1] || null)
      : null;
    let decodedHrefCallId = null;
    if (hrefCallId) {
      try { decodedHrefCallId = decodeURIComponent(hrefCallId); } catch { decodedHrefCallId = hrefCallId; }
    }
    const callId = c.id || c.call_id || c.callId || c.inlineAction?.callId || decodedHrefCallId || `call-${idx}`;

    const labelTableMatch = typeof c.label === 'string' ? c.label.match(/\bTable\s+(\d+)\b/i) : null;
    const rawTableNum = c.table_number ?? c.tableNumber ?? c.inlineAction?.tableNumber ?? (labelTableMatch ? Number(labelTableMatch[1]) : null);
    const tNum = rawTableNum !== null && rawTableNum !== undefined && rawTableNum !== ''
      ? (Number.isFinite(Number(rawTableNum)) ? Number(rawTableNum) : rawTableNum)
      : null;

    const labelUrgencyMatch = typeof c.label === 'string' ? c.label.match(/·\s*(urgent|high|normal|low)\b/i) : null;
    const priorityRaw = String(
      c.priority
      || c.inlineAction?.priority
      || (c.urgent === true || c.rank === 0 ? 'urgent' : '')
      || labelUrgencyMatch?.[1]
      || 'normal'
    ).trim().toLowerCase();
    const urgency = priorityRaw === 'urgent' ? 'Urgent' : priorityRaw === 'high' ? 'High' : 'Normal';

    const sinceMs = Number(c.since);
    const createdAtIso = c.created_at
      || (Number.isFinite(sinceMs) && sinceMs > 0 ? new Date(sinceMs).toISOString() : null);
    const createdMs = createdAtIso ? new Date(createdAtIso).getTime() : NaN;
    const waitMin = nowMs > 0 && Number.isFinite(createdMs)
      ? Math.max(0, Math.floor((nowMs - createdMs) / 60000))
      : null;

    let rawReason = c.reason || '';
    if (!rawReason && typeof c.label === 'string') {
      const cleaned = c.label
        .replace(/^Table\s+\d+\s*·\s*/i, '')
        .replace(/^(?:Urgent|High|Normal|Low)\s+/i, '')
        .trim();
      rawReason = cleaned || c.label;
    }

    let claimedBy = c.responded_by_name || c.claimed_by || null;
    if (!claimedBy && typeof c.detail === 'string' && !c.created_at && Number.isFinite(sinceMs) && sinceMs > 0) {
      const detailMatch = c.detail.match(/^([^·]+?)(?:\s*·\s*\d+\s*Min)?$/i);
      const candidate = detailMatch ? detailMatch[1].trim() : '';
      if (candidate && candidate.toLowerCase() !== 'unclaimed') {
        claimedBy = candidate;
      }
    }

    const call = {
      id: callId,
      table_number: tNum,
      reason: titleWords(rawReason || 'Floor Call'),
      urgency,
      status: titleWords(c.status || (claimedBy ? 'acknowledged' : 'pending')),
      claimed_by: claimedBy,
      wait_minutes: waitMin,
      created_at: createdAtIso,
      detail: c.detail || c.description || '',
    };
    if (tNum != null) {
      const k = String(tNum);
      if (!callsByTableNum.has(k)) callsByTableNum.set(k, []);
      callsByTableNum.get(k).push(call);
    }
    return call;
  });

  // Build active tables + maintenance tables + room KPIs
  let totalSeats = 0;
  let occupiedSeats = 0;
  let maintenanceCount = 0;
  const activeTables = [];

  for (const t of tableList) {
    const tNum = t.table_number ?? t.number ?? '?';
    const maxSeats = Number(t.max_seats) || 9;
    const activeGame = asArray(t.commander_games).find((g) => g && g.status !== 'closed') || null;
    const isActive = t.status === 'in_use' || Boolean(activeGame);
    const openIssue = t.features?.maintenance_issue && !t.features.maintenance_issue.resolved_at
      ? t.features.maintenance_issue
      : null;
    const isMaintenance = t.status === 'maintenance' || Boolean(openIssue);
    if (isMaintenance) maintenanceCount += 1;

    const seatsLen = Array.isArray(t.seats) ? t.seats.filter((s) => s.status === 'occupied').length : 0;
    const seated = Math.min(maxSeats, Math.max(Number(t.current_players) || 0, Number(t.seated_count) || 0, Number(activeGame?.current_players) || 0, seatsLen));
    totalSeats += maxSeats;
    occupiedSeats += isActive ? seated : 0;

    if (!isActive) continue;

    const rot = rotByTableNum.get(String(tNum)) || null;
    const strSlot = stringByTableNum.get(String(tNum)) || null;
    const dealerName = rot?.dealer_name || rot?.commander_dealers?.name || strSlot?.dealer_name || strSlot?.dealer?.name || t.dealer_name || 'Unassigned';
    const startedAt = rot?.started_at || null;
    const elapsedMin = startedAt && nowMs > 0
      ? Math.max(0, Math.floor((nowMs - new Date(startedAt).getTime()) / 60000))
      : null;
    const pushDue = elapsedMin !== null && elapsedMin >= downMinutes;
    const pushWarning = elapsedMin !== null && !pushDue && elapsedMin >= warnMinutes;
    const minsLeft = elapsedMin !== null ? Math.max(0, downMinutes - elapsedMin) : null;
    const tableCalls = callsByTableNum.get(String(tNum)) || [];

    activeTables.push({
      id: t.id || `table-${tNum}`,
      table_number: tNum,
      table_name: t.table_name || null,
      game_type: String(activeGame?.game_type || t.game_type || 'NLH').toUpperCase(),
      stakes: String(activeGame?.stakes || t.stakes || '').trim(),
      seated,
      max_seats: maxSeats,
      occupancy_pct: maxSeats > 0 ? Math.round((seated / maxSeats) * 100) : 0,
      dealer_name: dealerName,
      elapsed_min: elapsedMin,
      mins_left: minsLeft,
      push_due: pushDue,
      push_warning: pushWarning,
      active_call_count: tableCalls.length,
      has_urgent_call: tableCalls.some((c) => c.urgency === 'Urgent'),
      maintenance_label: openIssue ? (openIssue.category_label || titleWords(openIssue.category)) : null,
    });
  }

  activeTables.sort((a, b) => (Number(a.table_number) || 999) - (Number(b.table_number) || 999));

  // Group active waitlist entries by game_type + stakes
  const runningByGame = new Map();
  for (const t of activeTables) {
    const k = `${t.game_type}|${normalizeStakesKey(t.stakes)}`;
    runningByGame.set(k, (runningByGame.get(k) || 0) + 1);
  }

  const waitlistGroupsMap = new Map();
  let totalWaiting = 0;
  for (const w of asArray(waitlist)) {
    if (!w || w.status !== 'waiting') continue;
    totalWaiting += 1;
    const gameType = String(w.game_type || 'NLH').trim().toUpperCase();
    const stakes = String(w.stakes || '').trim();
    const key = `${gameType}|${normalizeStakesKey(stakes)}`;
    if (!waitlistGroupsMap.has(key)) {
      waitlistGroupsMap.set(key, {
        key,
        game_type: gameType,
        stakes,
        waiting_count: 0,
        running_tables: runningByGame.get(key) || 0,
      });
    }
    waitlistGroupsMap.get(key).waiting_count += 1;
  }

  const waitlistDepth = Array.from(waitlistGroupsMap.values())
    .sort((a, b) => (b.waiting_count - a.waiting_count) || a.game_type.localeCompare(b.game_type));

  const activeSeatCapacity = activeTables.reduce((sum, t) => sum + t.max_seats, 0);
  const occupancyPct = activeSeatCapacity > 0 ? Math.round((occupiedSeats / activeSeatCapacity) * 100) : 0;

  const overdueHolds = asArray(attention?.overdue_hold_alerts?.rows).map((row, idx) => ({
    id: row.id || `overdue-hold-${idx}`,
    table_number: row.tableNumber ?? row.table_number ?? null,
    seat_number: row.seatNumber ?? row.seat_number ?? null,
    player_name: row.playerName || row.player_name || 'Player',
    hold_type: row.holdType || row.hold_type || 'seat_hold',
    elapsed_minutes: Number(row.elapsedMinutes ?? row.elapsed_minutes) || 0,
    label: row.label || 'Overdue Seat Hold',
    detail: row.detail || '',
    severity: row.severity || 'high',
  }));

  const overdueFills = asArray(attention?.overdue_fill_alerts?.rows).map((row, idx) => ({
    id: row.id || `overdue-fill-${idx}`,
    call_id: row.callId || row.call_id || null,
    table_number: row.tableNumber ?? row.table_number ?? null,
    stage: row.stage || 'requested',
    runner_name: row.runnerName || row.runner_name || null,
    elapsed_minutes: Number(row.elapsedMinutes ?? row.elapsed_minutes) || 0,
    label: row.label || 'Overdue Chip Fill',
    detail: row.detail || '',
    severity: row.severity || 'high',
  }));

  return {
    kpis: {
      active_tables: activeTables.length,
      total_tables: tableList.length,
      occupied_seats: occupiedSeats,
      active_seat_capacity: activeSeatCapacity,
      total_seats: totalSeats,
      occupancy_pct: occupancyPct,
      active_calls: activeCalls.length,
      total_waiting: totalWaiting,
      maintenance_tables: maintenanceCount,
      overdue_holds: overdueHolds.length,
      overdue_fills: overdueFills.length,
    },
    activeTables,
    activeCalls,
    waitlistDepth,
    overdueHolds,
    overdueFills,
  };
}

export default function FloorWallboardDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-displays-floor-wallboard'); }, []);
  const router = useRouter();
  const isTvMode = router.query.tv === '1' || router.query.tv === 'true';

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [tables, setTables] = useState([]);
  const [attention, setAttention] = useState(null);
  const [rotationData, setRotationData] = useState(null);
  const [downMinutes, setDownMinutes] = useState(DOWN_DURATION_MIN);
  const [rotations, setRotations] = useState([]);
  const [waitlist, setWaitlist] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [autoCycle, setAutoCycle] = useState(false);
  const [cycleIndex, setCycleIndex] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [density, setDensity] = useState('standard');
  const [tvBarVisible, setTvBarVisible] = useState(false);
  const [now, setNow] = useClientNow();
  const wakeLockRef = useRef(null);
  const tvBarTimerRef = useRef(null);

  const isPreview = router.query.preview === '1';
  // Floor calls show on the staff computer view only, never on a room TV.
  const showFloorCalls = isPreview && !isTvMode;
  const cycleViews = showFloorCalls ? CYCLE_VIEWS : CYCLE_VIEWS.filter((view) => view !== 'calls');
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'floor-wallboard' });
  const { loaded: boardLoaded, staleLabel, markGood } = useTvScreen();
  const [offlineSnapLabel, setOfflineSnapLabel] = useState('');
  const boardLoadedRef = useRef(false);
  boardLoadedRef.current = boardLoaded;
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;

  useEffect(() => {
    try {
      const s = getStaffData();
      const vid = router.query.venue_id || router.query.venue || s?.venue_id || getVenueId() || null;
      if (vid) setVenueId(vid);
      if (s?.venue_name) setVenueName(s.venue_name);
    } catch { /* ignore */ }
  }, [router.query.venue_id, router.query.venue]);

  // Restore saved or query-requested wallboard density mode.
  useEffect(() => {
    if (router.query.density) {
      setDensity(normalizeWallboardDensity(router.query.density));
      return;
    }
    if (!venueId) return;
    try {
      const saved = localStorage.getItem(`commander_wallboard_density_${venueId}`);
      if (saved) setDensity(normalizeWallboardDensity(saved));
    } catch { /* ignore */ }
  }, [router.query.density, venueId]);

  const selectDensity = useCallback((nextMode) => {
    const clean = normalizeWallboardDensity(nextMode);
    setDensity(clean);
    if (!venueId) return;
    try {
      localStorage.setItem(`commander_wallboard_density_${venueId}`, clean);
    } catch { /* ignore */ }
  }, [venueId]);

  // Reveal floating TV control bar on pointer/touch interaction in ?tv=1 mode, then auto-hide.
  const revealTvControls = useCallback(() => {
    if (!isTvMode) return;
    setTvBarVisible(true);
    if (tvBarTimerRef.current) clearTimeout(tvBarTimerRef.current);
    tvBarTimerRef.current = setTimeout(() => {
      setTvBarVisible(false);
      tvBarTimerRef.current = null;
    }, 6000);
  }, [isTvMode]);

  useEffect(() => () => {
    if (tvBarTimerRef.current) clearTimeout(tvBarTimerRef.current);
  }, []);

  // Hydrate immediately from reboot-resilient offline snapshot during brief Wi-Fi drops.
  useEffect(() => {
    if (!venueId) return;
    const cached = loadTvBoardSnapshot(venueId, 'floor-wallboard');
    if (cached?.data) {
      if (Array.isArray(cached.data.tables) && cached.data.tables.length > 0) {
        setTables((prev) => (prev.length > 0 ? prev : cached.data.tables));
      }
      if (Array.isArray(cached.data.waitlist) && cached.data.waitlist.length > 0) {
        setWaitlist((prev) => (prev.length > 0 ? prev : cached.data.waitlist));
      }
      if (Array.isArray(cached.data.rotations) && cached.data.rotations.length > 0) {
        setRotations((prev) => (prev.length > 0 ? prev : cached.data.rotations));
      }
      if (cached.data.attention) setAttention((prev) => prev || cached.data.attention);
      if (cached.data.rotationData) setRotationData((prev) => prev || cached.data.rotationData);
      setLoading(false);
    }
  }, [venueId]);

  const fetchData = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    const opts = signal ? { signal } : {};
    try {
      const [attnRes, tablesRes, rotationRes, rotsRes, waitlistRes] = await Promise.all([
        commanderFetch(`/api/commander/floor/attention?handoff=1&venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/dealers/rotation?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, opts).catch(() => null),
      ]);

      const [attnJson, tablesJson, rotationJson, rotsJson, waitlistJson] = await Promise.all(
        [attnRes, tablesRes, rotationRes, rotsRes, waitlistRes].map((r) => (r?.ok ? r.json().catch(() => null) : null))
      );
      if (signal?.aborted) return;

      let nextTables = null;
      let nextRotations = null;
      let nextWaitlist = null;
      let nextRotationData = null;
      if (attnJson?.success) setAttention(attnJson);
      if (tablesJson?.success) {
        const d = apiData(tablesJson);
        nextTables = asArray(d.tables).length > 0 ? asArray(d.tables) : asArray(tablesJson.data);
        setTables(nextTables);
      }
      if (rotationJson?.success) {
        nextRotationData = apiData(rotationJson);
        setRotationData(nextRotationData);
      }
      if (rotsJson?.success) {
        const d = apiData(rotsJson);
        if (Number(d.down_minutes) > 0) setDownMinutes(Number(d.down_minutes));
        nextRotations = asArray(d.rotations).length > 0 ? asArray(d.rotations) : asArray(rotsJson.data);
        setRotations(nextRotations);
      }
      if (waitlistJson?.success) {
        const d = apiData(waitlistJson);
        nextWaitlist = Array.isArray(waitlistJson.data) ? waitlistJson.data : asArray(d.entries || d.waitlist);
        setWaitlist(nextWaitlist);
      }

      const healthy = Boolean(tablesJson?.success && waitlistJson?.success);
      setFetchError(healthy ? '' : 'Some Wallboard Feeds Are Unavailable. Reconnecting.');
      if (healthy) {
        markGood();
        setOfflineSnapLabel('');
        saveTvBoardSnapshot(venueId, 'floor-wallboard', {
          tables: nextTables || [],
          rotations: nextRotations || [],
          waitlist: nextWaitlist || [],
          ...(attnJson?.success ? { attention: attnJson } : {}),
          ...(nextRotationData ? { rotationData: nextRotationData } : {}),
        });
      } else if (!boardLoadedRef.current && !tablesJson?.success && !waitlistJson?.success) {
        const snap = loadTvBoardSnapshot(venueId, 'floor-wallboard');
        if (snap?.data) {
          if (Array.isArray(snap.data.tables)) setTables(snap.data.tables);
          if (Array.isArray(snap.data.rotations)) setRotations(snap.data.rotations);
          if (Array.isArray(snap.data.waitlist)) setWaitlist(snap.data.waitlist);
          if (snap.data.attention) setAttention(snap.data.attention);
          if (snap.data.rotationData) setRotationData(snap.data.rotationData);
          setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[displays/floor-wallboard]', err);
        if (!boardLoadedRef.current) {
          const snap = loadTvBoardSnapshot(venueId, 'floor-wallboard');
          if (snap?.data) {
            if (Array.isArray(snap.data.tables)) setTables(snap.data.tables);
            if (Array.isArray(snap.data.rotations)) setRotations(snap.data.rotations);
            if (Array.isArray(snap.data.waitlist)) setWaitlist(snap.data.waitlist);
            if (snap.data.attention) setAttention(snap.data.attention);
            setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
          }
        }
        setFetchError('Connection Interrupted - Retrying');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
    setNow(new Date());
  }, [venueId, setNow, markGood]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    fetchData(controller.signal);
    const poll = setInterval(() => fetchData(controller.signal), 15000);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => {
      controller.abort();
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [venueId, fetchData, setNow]);

  useCommanderSync(venueId, () => fetchData(), {
    entities: ['tables', 'games', 'floor_calls', 'dealers', 'waitlist'],
  });
  useTvRealtime(venueId, () => fetchData(), {
    events: ['dealer_rotation'],
    enabled: Boolean(venueId),
  });

  // Auto-cycle focus between podium zones when enabled
  useEffect(() => {
    if (!autoCycle) return undefined;
    const timer = setInterval(() => {
      setCycleIndex((idx) => (idx + 1) % cycleViews.length);
    }, 12000);
    return () => clearInterval(timer);
  }, [autoCycle, cycleViews.length]);

  // Wake lock + fullscreen change tracking
  useEffect(() => {
    const requestWakeLock = async () => {
      try {
        if ('wakeLock' in navigator) wakeLockRef.current = await navigator.wakeLock.request('screen');
      } catch { /* ignore */ }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') requestWakeLock();
    };
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    requestWakeLock();
    document.addEventListener('visibilitychange', handleVisibility);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      wakeLockRef.current?.release?.().catch?.(() => {});
    };
  }, []);

  const toggleFullscreen = () => {
    try {
      if (document.fullscreenElement) {
        const p = document.exitFullscreen?.();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } else {
        requestElementFullscreen(document.documentElement);
      }
    } catch { /* ignore */ }
  };

  const nowMs = now ? now.getTime() : 0;
  const model = useMemo(
    () => buildWallboardModel({
      tables,
      attention: showFloorCalls || !attention ? attention : { ...attention, feeds: { ...attention.feeds, calls: null } },
      rotationData, rotations, waitlist, nowMs, downMinutes,
    }),
    [tables, attention, showFloorCalls, rotationData, rotations, waitlist, nowMs, downMinutes]
  );

  const urgentCueIds = useMemo(() => {
    const ids = [];
    for (const c of model.activeCalls) {
      if (c && c.urgency === 'Urgent') ids.push(`call:${c.id}`);
    }
    for (const h of model.overdueHolds) {
      if (h && h.id) ids.push(`hold:${h.id}`);
    }
    for (const f of model.overdueFills) {
      if (f && f.id) ids.push(`fill:${f.id}`);
    }
    return ids;
  }, [model.activeCalls, model.overdueHolds, model.overdueFills]);

  const urgentCue = useUrgentAlertCue({
    urgentIds: urgentCueIds,
    ready: !loading,
    storageKey: venueId ? `commander_wallboard_sound_${venueId}` : 'commander_wallboard_sound',
  });

  const densityCfg = WALLBOARD_DENSITY_CONFIG[density] || WALLBOARD_DENSITY_CONFIG.standard;
  const activeView = autoCycle ? (cycleViews[cycleIndex] || 'all') : 'all';
  const showTables = activeView === 'all' || activeView === 'tables';
  const showCalls = showFloorCalls && (activeView === 'all' || activeView === 'calls');
  const showWaitlist = activeView === 'all' || activeView === 'waitlist';

  const tvControls = (
    <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Wallboard Controls">
      <div className="inline-flex items-center gap-1 rounded-xl border border-[#2A4560] bg-[#040D18] p-1" role="group" aria-label="Wallboard Density">
        {WALLBOARD_DENSITY_MODES.map((mode) => (
          <SatinChip
            key={mode}
            selected={density === mode}
            onClick={() => selectDensity(mode)}
            style={{ minHeight: 44, padding: '0 10px', fontSize: 12, fontWeight: 700 }}
          >
            {WALLBOARD_DENSITY_CONFIG[mode].label}
          </SatinChip>
        ))}
      </div>
      <SatinButton
        variant="secondary"
        pressed={urgentCue.soundEnabled}
        onClick={urgentCue.toggleSound}
        aria-label={urgentCue.soundEnabled ? 'Sound Alerts On' : 'Sound Alerts Muted'}
        style={{
          minHeight: 44, padding: '0 12px', gap: 6, fontSize: 13, fontWeight: 700,
          color: urgentCue.soundEnabled ? '#F2F7FF' : '#9FB3C8',
        }}
      >
        {urgentCue.soundEnabled ? <Volume2 className="w-4 h-4" aria-hidden="true" /> : <VolumeX className="w-4 h-4" aria-hidden="true" />}
        {urgentCue.soundEnabled ? 'Sound Alerts On' : 'Sound Alerts Muted'}
      </SatinButton>
      <SatinButton
        variant="secondary"
        pressed={autoCycle}
        onClick={() => { setAutoCycle((v) => !v); setCycleIndex(0); }}
        style={{ minHeight: 44, padding: '0 14px', gap: 6, fontSize: 13, fontWeight: 700, color: autoCycle ? '#FFFFFF' : '#F2F7FF' }}
      >
        {autoCycle ? <Pause className="w-4 h-4" aria-hidden="true" /> : <Play className="w-4 h-4" aria-hidden="true" />}
        {autoCycle ? `Auto-Cycle: ${titleWords(activeView)}` : 'Auto-Cycle Off'}
      </SatinButton>
      <SatinButton
        variant="secondary"
        onClick={toggleFullscreen}
        aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
        style={{ minHeight: 44, padding: '0 14px', gap: 6, fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}
      >
        {isFullscreen ? <Minimize2 className="w-4 h-4" aria-hidden="true" /> : <Maximize2 className="w-4 h-4" aria-hidden="true" />}
        {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
      </SatinButton>
    </div>
  );

  const content = (
    <>
      <SEOHead
        title="Commander - Pit Boss Command Wallboard"
        description="High-Contrast Poker Room Pit Boss And Podium Command Wallboard."
        noindex={true}
      />
      <InlineStyle css={`
        @keyframes wb-push-due { 0%, 100% { box-shadow: 0 0 0 0 rgba(239,68,68,0.55); } 50% { box-shadow: 0 0 24px 4px rgba(239,68,68,0.75); } }
        .wb-push-due { animation: wb-push-due 1.5s ease-in-out infinite; }
        ${URGENT_ALERT_RING_CSS}
      `} />

      {urgentCue.flashing && (
        <div
          data-urgent-flash-ring="true"
          aria-hidden="true"
          className={urgentCue.reducedMotion ? 'cmd-urgent-flash-ring--reduced' : 'cmd-urgent-flash-ring'}
        />
      )}
      <div aria-live="assertive" aria-atomic="true" className="sr-only">
        {urgentCue.flashing ? urgentCue.announcement : ''}
      </div>

      <TvDisplayShell
        screenName="Floor Wallboard"
        venueId={venueId}
        venueName={venueName || ''}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        staleLabel={tr(staleLabel) || offlineSnapLabel}
        isPreview={isPreview}
      >
      <div
        data-wallboard-density={density}
        onMouseMove={revealTvControls}
        onTouchStart={revealTvControls}
        className="h-screen bg-[#040D18] text-[#F2F7FF] font-sans select-none overflow-hidden flex flex-col"
      >
        {/* Top Command Header */}
        <header className="bg-[#0A1829] border-b border-[#445E77] px-4 sm:px-6 cmd-tv-desktop-px-8 py-3 flex flex-wrap items-center justify-between gap-3 flex-shrink-0">
          <div className="flex flex-wrap items-center gap-3">
            {isPreview && !isTvMode && (
              <SatinButton
                variant="secondary"
                onClick={() => router.push('/commander/floor').catch(() => {})}
                style={{ minHeight: 44, padding: '0 14px', gap: 6, fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back To Floor Map
              </SatinButton>
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-black tracking-wide text-white">
                  {tr('PIT BOSS COMMAND WALLBOARD')}
                </h1>
                {bilingual.badgeLabel && (
                  <span data-tv-bilingual-badge={bilingual.mode} className="text-sm font-extrabold px-2.5 py-0.5 rounded-full bg-[#040D18]/60 border border-[#445E77] text-[#F2F7FF]">
                    {bilingual.badgeLabel}
                  </span>
                )}
              </div>
              {venueName && <p className="text-xs font-semibold text-[#F2F7FF]">{venueName}</p>}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {isPreview && !isTvMode && tvControls}
            <div className="pl-2 text-right">
              <p className="text-2xl sm:text-3xl cmd-tv-desktop-text-3xl font-mono font-black tabular-nums text-white leading-none">
                {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
              </p>
            </div>
          </div>
        </header>

        {/* Floating Auto-Hidden TV Control Bar when ?tv=1 */}
        {isTvMode && (
          <div
            data-tv-control-bar="true"
            onMouseEnter={revealTvControls}
            className={`fixed bottom-4 right-4 z-50 rounded-2xl border border-[#445E77] bg-[#0A1829]/95 p-2.5 shadow-2xl backdrop-blur transition-opacity duration-200 ${
              tvBarVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
            }`}
          >
            {tvControls}
          </div>
        )}

        {/* Room Summary KPIs Strip */}
        <section aria-label="Room Summary KPIs" className={`bg-[#0A1829]/80 border-b border-[#2A4560] px-4 sm:px-6 cmd-tv-desktop-px-8 py-3 grid grid-cols-2 ${showFloorCalls ? 'sm:grid-cols-5 cmd-tv-desktop-cols-5' : 'sm:grid-cols-4 cmd-tv-desktop-cols-4'} gap-3 flex-shrink-0`}>
          <div className="rounded-xl border border-[#2A4560] bg-[#040D18] px-4 py-2.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">{tr('Active Tables')}</p>
            <p className="text-2xl sm:text-3xl font-black text-[#F2F7FF] tabular-nums">
              {model.kpis.active_tables}
              <span className="text-sm font-semibold text-[#9FB3C8]"> / {model.kpis.total_tables}</span>
            </p>
          </div>
          <div className="rounded-xl border border-[#2A4560] bg-[#040D18] px-4 py-2.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">{tr('Seat Occupancy')}</p>
            <p className="text-2xl sm:text-3xl font-black text-white tabular-nums">
              {model.kpis.occupied_seats}/{model.kpis.active_seat_capacity}
              <span className="text-sm font-bold text-[#F2F7FF] ml-1.5">{model.kpis.occupancy_pct}%</span>
            </p>
          </div>
          {showFloorCalls && (
            <div className={`rounded-xl border px-4 py-2.5 ${model.kpis.active_calls > 0 ? 'border-[#EF4444] bg-[#EF4444]/15' : 'border-[#2A4560] bg-[#040D18]'}`}>
              <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">{tr('Active Floor Calls')}</p>
              <p className={`text-2xl sm:text-3xl font-black tabular-nums ${model.kpis.active_calls > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                {model.kpis.active_calls}
              </p>
            </div>
          )}
          <div className="rounded-xl border border-[#2A4560] bg-[#040D18] px-4 py-2.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">{tr('Waitlist Players')}</p>
            <p className="text-2xl sm:text-3xl font-black text-[#F2F7FF] tabular-nums">{model.kpis.total_waiting}</p>
          </div>
          <div className={`rounded-xl border px-4 py-2.5 ${model.kpis.maintenance_tables > 0 ? 'border-[#EF4444]/60 bg-[#EF4444]/10' : 'border-[#2A4560] bg-[#040D18]'}`}>
            <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">{tr('Maintenance')}</p>
            <p className={`text-2xl sm:text-3xl font-black tabular-nums ${model.kpis.maintenance_tables > 0 ? 'text-[#EF4444]' : 'text-[#BDD0E2]'}`}>
              {model.kpis.maintenance_tables}
            </p>
          </div>
        </section>

        {fetchError && !boardLoaded && (
          <div role="alert" className="bg-[#3A1420] border-b border-[#EF4444]/40 px-6 py-2 flex items-center justify-center gap-2 text-base font-bold text-white">
            <AlertTriangle className="w-5 h-5 text-[#EF4444]" aria-hidden="true" /> {fetchError}
          </div>
        )}

        {/* Overdue Seat Holds & Chip Fills Alert Ticker */}
        {(model.overdueHolds.length > 0 || model.overdueFills.length > 0) && (
          <section
            aria-label="Overdue Seat Holds And Chip Fills"
            className="bg-[#2A0A0A] border-b border-[#EF4444]/60 px-4 sm:px-6 py-2.5 flex flex-wrap items-center gap-2.5 flex-shrink-0"
          >
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#EF4444] px-2.5 py-1 text-xs font-black uppercase tracking-wider text-white shrink-0">
              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
              Overdue Floor Alerts
            </span>
            {model.overdueFills.map((fill) => (
              <span
                key={fill.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#EF4444]/70 bg-[#040D18]/80 px-3 py-1 text-xs sm:text-sm font-bold text-[#FCA5A5]"
              >
                <Coins className="w-3.5 h-3.5 text-[#EF4444] shrink-0" aria-hidden="true" />
                {fill.label}
                {fill.runner_name ? ` · ${fill.runner_name}` : ''}
              </span>
            ))}
            {model.overdueHolds.map((hold) => (
              <span
                key={hold.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#1054AE]/60 bg-[#040D18]/80 px-3 py-1 text-xs sm:text-sm font-bold text-[#F2F7FF]"
              >
                <Timer className="w-3.5 h-3.5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
                {hold.label} · {hold.player_name}
              </span>
            ))}
          </section>
        )}

        {/* Main 10-Foot Podium Grid */}
        <main className="flex-1 p-4 sm:p-6 cmd-tv-desktop-p-6 grid grid-cols-1 xl:grid-cols-12 cmd-tv-desktop-wallboard gap-4 min-h-0 overflow-hidden">
          {loading ? (
            <div className="xl:col-span-12 cmd-tv-desktop-col-12 flex items-center justify-center py-20">
              <Loader2 className="w-12 h-12 text-[#F2F7FF] animate-spin" aria-hidden="true" />
            </div>
          ) : (
            <>
              {/* Active Tables with Seat Occupancy & Dealer Push Countdowns */}
              {showTables && (
                <section
                  aria-label="Active Tables And Dealer Push Countdowns"
                  className={`${activeView === 'tables' ? 'xl:col-span-12 cmd-tv-desktop-col-12' : 'xl:col-span-8 cmd-tv-desktop-col-8'} rounded-2xl border border-[#2A4560] bg-[#0A1829] p-4 flex flex-col min-h-0 overflow-hidden`}
                >
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h2 className="text-base sm:text-lg font-extrabold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-2">
                      <Layers className="w-5 h-5" aria-hidden="true" />
                      Active Tables &amp; Dealer Countdowns ({model.activeTables.length})
                    </h2>
                    {isPreview && (
                      <SatinChip selected={false} onClick={() => fetchData()} style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}>
                        Refresh Now
                      </SatinChip>
                    )}
                  </div>

                  {model.activeTables.length === 0 ? (
                    <p className="text-xl font-bold text-[#9FB3C8] text-center py-12">No Active Tables Running</p>
                  ) : (
                    <div className={`grid ${densityCfg.tableGrid} cmd-tv-desktop-cols-2`}>
                      {model.activeTables.map((t) => (
                        <div
                          key={t.id}
                          className={`rounded-2xl border-2 ${densityCfg.cardPadding} flex flex-col gap-2.5 ${
                            t.push_due || t.has_urgent_call
                              ? 'border-[#EF4444] bg-[#EF4444]/12 wb-push-due'
                              : t.push_warning
                                ? 'border-[#1054AE] bg-[#1054AE]/12'
                                : 'border-[#2A4560] bg-[#040D18]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className={`${densityCfg.tableNumClass} font-black text-white`}>T{t.table_number}</span>
                                <span className={`${densityCfg.stakesClass} font-extrabold text-[#F2F7FF] truncate`}>
                                  {t.game_type} {t.stakes}
                                </span>
                              </div>
                              <p className={`${densityCfg.metaClass} font-semibold text-[#BDD0E2] truncate`}>
                                Dealer: {t.dealer_name}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              {t.push_due ? (
                                <span className="inline-flex items-center gap-1 rounded-lg bg-[#EF4444] px-2.5 py-1 text-sm font-black text-white">
                                  <Clock className="w-4 h-4" aria-hidden="true" /> PUSH DUE
                                </span>
                              ) : t.mins_left !== null ? (
                                <span className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-base font-mono font-black ${
                                  t.push_warning
                                    ? 'border-[#1054AE] bg-[#1054AE]/20 text-[#F2F7FF]'
                                    : 'border-[#445E77] bg-[#132A42] text-[#F2F7FF]'
                                }`}>
                                  <Clock className="w-4 h-4" aria-hidden="true" /> {t.mins_left}m Left
                                </span>
                              ) : (
                                <span className="text-xs font-semibold text-[#9FB3C8]">No Push Timer</span>
                              )}
                            </div>
                          </div>

                          {/* Seat Occupancy Progress */}
                          <div>
                            <div className="mb-1 flex items-center justify-between text-sm font-bold">
                              <span className="flex items-center gap-1.5 text-white">
                                <Users className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                                {t.seated} / {t.max_seats} Seated
                              </span>
                              <span className="text-[#F2F7FF]">{t.max_seats - t.seated} Open</span>
                            </div>
                            <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#132A42]">
                              <div
                                className="h-full rounded-full bg-[#1054AE]"
                                style={{ width: `${Math.min(100, t.occupancy_pct)}%` }}
                              />
                            </div>
                          </div>

                          {(t.active_call_count > 0 || t.maintenance_label) && (
                            <div className="flex flex-wrap gap-2">
                              {t.active_call_count > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-[#EF4444] px-2.5 py-0.5 text-xs font-extrabold text-white">
                                  <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                                  {t.active_call_count} Floor {t.active_call_count === 1 ? 'Call' : 'Calls'}
                                </span>
                              )}
                              {t.maintenance_label && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-[#EF4444] bg-[#EF4444]/15 px-2.5 py-0.5 text-xs font-bold text-[#EF4444]">
                                  <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
                                  {t.maintenance_label}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {/* Right Column: Active Floor Calls + Waitlist Depth By Stakes */}
              {(showCalls || showWaitlist) && (
                <div className={`${activeView === 'all' ? 'xl:col-span-4 cmd-tv-desktop-col-4' : 'xl:col-span-12 cmd-tv-desktop-col-12'} flex flex-col gap-4 min-h-0 overflow-hidden`}>
                  {showCalls && (
                    <section
                      aria-label="Active Floor Calls"
                      className="rounded-2xl border border-[#2A4560] bg-[#0A1829] p-4 flex-1"
                    >
                      <h2 className="mb-3 text-base sm:text-lg font-extrabold uppercase tracking-wider text-[#EF4444] flex items-center gap-2">
                        <Bell className="w-5 h-5" aria-hidden="true" />
                        {tr('Active Floor Calls')} ({model.activeCalls.length})
                      </h2>
                      {model.activeCalls.length === 0 ? (
                        <p className="text-base font-semibold text-[#BDD0E2] py-4">{tr('All Floor Calls Clear')}</p>
                      ) : (
                        <ul className="space-y-2.5">
                          {model.activeCalls.map((call) => {
                            const isUrgent = call.urgency === 'Urgent';
                            const isHigh = call.urgency === 'High';
                            return (
                              <li
                                key={call.id}
                                className={`rounded-xl border-2 p-3 flex items-start justify-between gap-2.5 ${
                                  isUrgent
                                    ? 'border-[#EF4444] bg-[#EF4444]/18'
                                    : isHigh
                                      ? 'border-[#1054AE] bg-[#1054AE]/12'
                                      : 'border-[#445E77] bg-[#040D18]'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-black uppercase ${
                                      isUrgent
                                        ? 'bg-[#EF4444] text-white'
                                        : isHigh
                                          ? 'bg-[#1054AE]/25 text-[#F2F7FF]'
                                          : 'bg-[#132A42] text-[#F2F7FF]'
                                    }`}>
                                      {isUrgent ? (
                                        <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                                      ) : (
                                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                                      )}
                                      {call.urgency}
                                    </span>
                                    <span className="text-base font-black text-white">
                                      {call.table_number != null ? `Table ${call.table_number}` : 'Floor'}
                                    </span>
                                  </div>
                                  <p className="text-sm font-bold text-[#F2F7FF] mt-1">{call.reason}</p>
                                  <p className="text-xs font-semibold text-[#BDD0E2]">
                                    {call.claimed_by ? `Claimed By ${call.claimed_by}` : call.status}
                                  </p>
                                </div>
                                {call.wait_minutes !== null && (
                                  <span className="text-lg font-mono font-black text-white shrink-0">
                                    {call.wait_minutes}m
                                  </span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                  )}

                  {showWaitlist && (
                    <section
                      aria-label="Waitlist Depth By Stakes"
                      className="rounded-2xl border border-[#2A4560] bg-[#0A1829] p-4 flex-1"
                    >
                      <h2 className="mb-3 text-base sm:text-lg font-extrabold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-2">
                        <Users className="w-5 h-5" aria-hidden="true" />
                        Waitlist Depth By Stakes ({model.kpis.total_waiting})
                      </h2>
                      {model.waitlistDepth.length === 0 ? (
                        <p className="text-base font-semibold text-[#BDD0E2] py-4">{tr('No Players Waiting')}</p>
                      ) : (
                        <ul className="space-y-2">
                          {model.waitlistDepth.map((grp) => (
                            <li
                              key={grp.key}
                              className="rounded-xl border border-[#2A4560] bg-[#040D18] px-3.5 py-2.5 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="text-lg font-black text-white truncate">
                                  {grp.game_type} {grp.stakes}
                                </p>
                                <p className="text-xs font-semibold text-[#9FB3C8]">
                                  {grp.running_tables} Active {grp.running_tables === 1 ? 'Table' : 'Tables'}
                                </p>
                              </div>
                              <span className="rounded-xl bg-[#0C55C0]/25 border border-[#1054AE]/50 px-3 py-1 text-xl font-black text-[#F2F7FF] tabular-nums">
                                {grp.waiting_count}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {venueId && (
                        <div
                          data-testid="wallboard-lobby-qr-badge"
                          className="mt-3 pt-3 border-t border-[#2A4560] flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                              Mobile Pass &amp; Self-Waitlist
                            </p>
                            <p className="text-[11px] text-[#9FB3C8]">
                              Scan With Your Phone Camera To Join Waitlist Or Open Pass
                            </p>
                          </div>
                          <div className="bg-white p-1.5 rounded-lg shrink-0">
                            <WaitlistQr target={`https://smarter.poker/hub/commander/waitlist/${venueId}`} size={64} />
                          </div>
                        </div>
                      )}
                    </section>
                  )}
                </div>
              )}
            </>
          )}
        </main>
      </div>
      </TvDisplayShell>
    </>
  );

  return content;
}
