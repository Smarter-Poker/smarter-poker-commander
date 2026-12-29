import { readActiveReceiptVenueBrand } from '../../src/lib/commander/receiptVenueBrand';
import { floorOperationKey, finishFloorOperation } from '../../src/lib/commander/floorOperationKey';
/**
 * Must-Move Games Manager - Chain-Based Horizontal Layout
 * /commander/must-move
 * Table Captain 1:1+ parity:
 * - Visual Main vs Feeder chain with open seat availability on every table
 * - Longest-seated player auto-highlighted as "Next Up To Move"
 * - One-tap Move To Target Table with interactive open seat picker & specific-player selection
 * - Persistent Link / Unlink controls and Main-Table promotion
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  ArrowRightLeft, Loader2, RefreshCw, Users, Unlink, Link2,
  CheckCircle2, AlertTriangle, Crown, ArrowRight,
  Hash, List, ChevronRight, Bell, Armchair,
  Clock, ArrowUp, ArrowDown, Plus, X, Send, Scale
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { SatinButton, SatinChip, SatinPanel } from '../../src/components/commander/shared/Satin';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { useFocusParam } from '../../src/lib/commander/useFocusParam';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { apiData } from '../../src/lib/commander/apiShape';
import { planMustMoveChain, describeChainStep, chainRequestSteps, diffChainPlans } from '../../src/lib/commander/mustMoveChain';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import FloorDataStatus from '../../src/components/commander/shared/FloorDataStatus';
import {
  useFloorWriteRecovery,
  FloorWriteRecoveryBanner,
  isNetworkInterruptionError,
} from '../../src/lib/commander/floorReconnectRecovery';

const TableChangeTransferModal = dynamic(
  () => import('../../src/components/commander/mustmove/TableChangeTransferModal'),
  { ssr: false }
);
const FloorQuickJumpBar = dynamic(
  () => import('../../src/components/commander/floor/FloorQuickJumpBar'),
  { ssr: false }
);
const TableBalanceAdvisorDrawer = dynamic(
  () => import('../../src/components/commander/floor/TableBalanceAdvisorDrawer'),
  { ssr: false }
);

const GAME_LABELS = {
  nlh: 'NLH', plo: 'PLO', plo5: 'PLO5', plo8: 'PLO8', o8: 'O8',
  NLH: 'NLH', PLO: 'PLO', mixed: 'Mixed', limit: 'Limit', lhe: 'LHE',
  stud: 'Stud', razz: 'Razz', bigo: 'Big O', sd: 'Short Deck', other: 'Other'
};

function extractApiError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message;
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

function formatSeatedAgo(dateStr, nowMs) {
  if (!dateStr || !nowMs) return '';
  const diff = Math.max(0, nowMs - new Date(dateStr).getTime());
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

function ordinal(n) {
  if (n === 0) return 'Main';
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function formatGraceCountdown(expiresAt, nowMs) {
  if (!expiresAt || !nowMs) return { expired: false, label: '--:--', remainingMs: null };
  const expMs = Date.parse(expiresAt);
  if (!Number.isFinite(expMs)) return { expired: false, label: '--:--', remainingMs: null };
  const diff = expMs - nowMs;
  if (diff <= 0) return { expired: true, label: '00:00', remainingMs: 0 };
  const totalSec = Math.ceil(diff / 1000);
  const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const secs = String(totalSec % 60).padStart(2, '0');
  return { expired: false, label: `${mins}:${secs}`, remainingMs: diff };
}

export default function MustMoveManager() {
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-must-move'); }, []);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const lastGood = useLastGoodData();
  const [venueId, setVenueId] = useState(null);
  const [actionLoading, setActionLoading] = useState(null);
  const [moveLoading, setMoveLoading] = useState(null);
  const [message, setMessage] = useState(null);
  const [nowMs, setNowMs] = useState(null);

  // Per-feeder selected target open seat (null = auto-pick lowest open seat)
  const [targetSeatByGame, setTargetSeatByGame] = useState({});
  // Per-feeder selected player seat_id (null = longest-seated index 0)
  const [selectedPlayerByGame, setSelectedPlayerByGame] = useState({});
  // Per-unlinked-game chosen parent game_id for linking
  const [linkTargetByGame, setLinkTargetByGame] = useState({});
  // Whole-chain preview: { groupKey, steps, notice: [Title Case lines of what changed] }
  const [chainReview, setChainReview] = useState(null);
  const [chainLoading, setChainLoading] = useState(false);

  // Wave 2: Notify + Grace Countdown, Feeder Priority, Room-Wide Table-Change Queue, Online Auto-Reconcile
  const [activeView, setActiveView] = useState('all'); // 'all' | 'chains' | 'table_changes'
  const [showAdvisor, setShowAdvisor] = useState(false);
  const [settingsByGame, setSettingsByGame] = useState({});
  const [graceMinutesByGame, setGraceMinutesByGame] = useState({});
  const [sendSmsByGame, setSendSmsByGame] = useState({});
  const [notifyLoadingGame, setNotifyLoadingGame] = useState(null);
  const [priorityLoadingKey, setPriorityLoadingKey] = useState(null);
  const [tableChangeQueue, setTableChangeQueue] = useState([]);
  const [recentTableChanges, setRecentTableChanges] = useState([]);
  const [showTableChangeHistory, setShowTableChangeHistory] = useState(false);
  const [tcForm, setTcForm] = useState({
    player_name: '',
    from_table: '',
    to_table: '',
    game_type: 'NLH',
    stakes: '1/3',
    notes: '',
  });
  useEffect(() => {
    if (!router.isReady) return;
    const qTab = typeof router.query?.tab === 'string' ? router.query.tab.trim().toLowerCase() : '';
    const qFrom = typeof router.query?.from_table === 'string'
      ? router.query.from_table.trim()
      : (typeof router.query?.fromTable === 'string' ? router.query.fromTable.trim() : '');
    const qTo = typeof router.query?.to_table === 'string'
      ? router.query.to_table.trim()
      : (typeof router.query?.toTable === 'string' ? router.query.toTable.trim() : '');
    if (qTab === 'changes' || qTab === 'table_changes') {
      setActiveView('table_changes');
    } else if (qTab === 'chains') {
      setActiveView('chains');
    } else if (qFrom || qTo) {
      setActiveView('table_changes');
    }
    if (qFrom || qTo) {
      setTcForm((prev) => ({
        ...prev,
        ...(qFrom ? { from_table: qFrom } : {}),
        ...(qTo ? { to_table: qTo } : {}),
      }));
    }
  }, [router.isReady, router.query?.tab, router.query?.from_table, router.query?.fromTable, router.query?.to_table, router.query?.toTable]);
  const [tcSubmitting, setTcSubmitting] = useState(false);
  const [tcActionId, setTcActionId] = useState(null);
  const [transferModalRequest, setTransferModalRequest] = useState(null);

  // Hydration-safe 1-second live timer for elapsed seated minutes & grace countdowns
  useEffect(() => {
    setNowMs(Date.now());
  }, []);
  useVisibilityPolling(() => setNowMs(Date.now()), 1000);

  // Auth guard: never spin forever if unauthenticated
  useEffect(() => {
    try {
      const session = getStaffSession();
      if (!session) {
        router.replace('/commander/login');
        return;
      }
      const s = getStaffData();
      if (s && s.venue_id) {
        setVenueId(s.venue_id);
      } else {
        setLoadError('Venue Session Missing. Please Sign In Again.');
        setLoading(false);
      }
    } catch (e) {
      console.warn('[App] Handled exception:', e?.message || e);
      setLoadError('Failed To Load Staff Session');
      setLoading(false);
    }
  }, [router]);

  const { succeed: markGood, fail: markStale } = lastGood;

  const fetchData = useCallback(async (signal, silent = false) => {
    if (!venueId) return null;
    if (!silent) setLoading(true);
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const [res, priorityRes, tcRes] = await Promise.all([
        commanderFetch(`/api/commander/games/must-move-status?venue_id=${venueId}`, fetchOpts),
        commanderFetch(`/api/commander/games/must-move-priority?venue_id=${venueId}`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/floor/table-changes?venue_id=${venueId}`, fetchOpts).catch(() => null),
      ]);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        if (markStale()) return null;
        setLoadError(extractApiError(json, `Failed To Load Must-Move Data (${res.status})`));
        return null;
      }
      if (priorityRes && priorityRes.ok) {
        const pJson = await priorityRes.json().catch(() => ({}));
        if (pJson?.success) {
          const pData = apiData(pJson);
          if (pData?.settings_by_game && typeof pData.settings_by_game === 'object') {
            setSettingsByGame(pData.settings_by_game);
          }
        }
      }
      if (tcRes && tcRes.ok) {
        const tcJson = await tcRes.json().catch(() => ({}));
        if (tcJson?.success) {
          const tcData = apiData(tcJson);
          setTableChangeQueue(Array.isArray(tcData?.active_requests) ? tcData.active_requests : []);
          setRecentTableChanges(Array.isArray(tcData?.recent_history) ? tcData.recent_history : []);
        }
      }
      const payload = apiData(json);
      if (payload && typeof payload === 'object') {
        setData(payload);
        setLoadError(null);
        markGood();
        return payload;
      }
      return null;
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn(err);
        if (markStale()) return null;
        setLoadError('Network Error Loading Must-Move Games');
      }
      return null;
    } finally {
      if (!silent) setLoading(false);
    }
  }, [venueId, markGood, markStale]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal, false);
    return () => controller.abort();
  }, [venueId, fetchData]);

  // Silent 15-second background refresh (preserves scroll position, never flashes spinner)
  useVisibilityPolling(() => { fetchData(undefined, true); }, 15000, { enabled: Boolean(venueId) });

  // Cross-tab + cross-device real-time sync (wrapped callback so entity string never reaches signal)
  useCommanderSync(venueId, () => fetchData(undefined, true), { entities: ['games', 'tables'] });

  // Shared write-recovery hook for interrupted moves, declines, chains, and table-change transfers
  const writeRecovery = useFloorWriteRecovery({
    onReconcile: async () => {
      const fresh = await fetchData(undefined, true);
      if (fresh) {
        return {
          confirmed: false,
          message: 'Connection Restored - Review Room State Or Tap Retry Action',
        };
      }
      return { confirmed: false };
    },
  });

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(t);
  }, [message]);

  // Link unlinked table to a parent/main game (persists cleanly)
  const linkMustMove = async (gameId, parentGameId) => {
    if (!parentGameId || actionLoading) return;
    setActionLoading(gameId);
    try {
      const res = await commanderFetch(`/api/commander/games/${gameId}/must-move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parent_game_id: parentGameId })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setMessage({ type: 'error', text: extractApiError(json, `Failed To Link Table (${res.status})`) });
        return;
      }
      setMessage({ type: 'success', text: apiData(json)?.message || 'Must-Move Link Saved' });
      await fetchData(undefined, true);
      broadcastChange('games');
    } catch (err) {
      console.warn(err);
      setMessage({ type: 'error', text: 'Network Error Linking Table' });
    } finally {
      setActionLoading(null);
    }
  };

  // Unlink must-move (persists cleanly because GET never auto-relinks!)
  const unlinkMustMove = (gameId, tableNumber) => {
    if (actionLoading) return;
    requestConfirm(
      `Unlink Table ${tableNumber} From The Must-Move Chain? It Will Operate Independently Until Re-Linked.`,
      async () => {
        setActionLoading(gameId);
        try {
          const res = await commanderFetch(`/api/commander/games/${gameId}/must-move`, {
            method: 'DELETE'
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json.success) {
            setMessage({ type: 'error', text: extractApiError(json, `Failed To Unlink Table (${res.status})`) });
            return;
          }
          setMessage({ type: 'success', text: `Table ${tableNumber} Unlinked From Chain` });
          await fetchData(undefined, true);
          broadcastChange('games');
        } catch (err) {
          console.warn(err);
          setMessage({ type: 'error', text: 'Network Error Unlinking Table' });
        } finally {
          setActionLoading(null);
        }
      },
      { confirmLabel: 'Unlink Table', cancelLabel: 'Cancel', variant: 'warning' }
    );
  };

  // Promote a table in the group to Main
  const promoteMain = (newMainGame, oldMainGame) => {
    if (actionLoading || !newMainGame || !oldMainGame) return;
    requestConfirm(
      `Promote Table ${newMainGame.table_number} To Main Game And Set Table ${oldMainGame.table_number} As Feeder?`,
      async () => {
        setActionLoading(newMainGame.id);
        try {
          const res = await commanderFetch('/api/commander/games/must-move-status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              request_id: floorOperationKey(venueId, 'promote', [newMainGame.id, oldMainGame.id]),
              action: 'promote_main',
              new_main_game_id: newMainGame.id,
              old_main_game_id: oldMainGame.id
            })
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json.success) {
            setMessage({ type: 'error', text: extractApiError(json, 'Failed To Promote Main Table') });
            return;
          }
          finishFloorOperation(venueId, 'promote');
          setMessage({ type: 'success', text: `Table ${newMainGame.table_number} Is Now Main Game` });
          await fetchData(undefined, true);
          broadcastChange('games');
        } catch (err) {
          console.warn(err);
          setMessage({ type: 'error', text: 'Network Error Promoting Table' });
        } finally {
          setActionLoading(null);
        }
      },
      { confirmLabel: 'Promote To Main', cancelLabel: 'Cancel', variant: 'info' }
    );
  };

  // Move player (longest-seated or selected) to target table (specific open seat or auto)
  const movePlayer = async (mustMoveGameId, targetGameId, seat, targetSeatNumber) => {
    if (moveLoading) return;
    setMoveLoading(mustMoveGameId);
    try {
      const payload = {
        must_move_game_id: mustMoveGameId,
        target_game_id: targetGameId
      };
      if (!seat?.id || !targetSeatNumber) return;
      payload.seat_id = seat.id;
      payload.expected = { seated_at: seat.seated_at ?? null, player_id: seat.player_id ?? null, player_name: seat.player_name ?? null };
      payload.target_seat_number = targetSeatNumber;
      payload.request_id = floorOperationKey(venueId, 'move', payload);

      const res = await commanderFetch('/api/commander/games/must-move-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        await fetchData(undefined, true);
        setMessage({ type: 'error', text: extractApiError(json, `Failed To Move Player (${res.status})`) });
        return;
      }
      setMessage({ type: 'success', text: apiData(json)?.message || 'Player Moved Successfully' });
      finishFloorOperation(venueId, 'move');
      writeRecovery.clear();
      // Reset selections for this game
      setTargetSeatByGame(prev => ({ ...prev, [mustMoveGameId]: null }));
      setSelectedPlayerByGame(prev => ({ ...prev, [mustMoveGameId]: null }));
      if (venueId) {
        const allGames = (Array.isArray(data?.must_move_groups) ? data.must_move_groups : [])
          .flatMap((g) => (Array.isArray(g.games) ? g.games : []));
        const srcGame = allGames.find((g) => String(g.id) === String(mustMoveGameId));
        const dstGame = allGames.find((g) => String(g.id) === String(targetGameId));
        const moveRes = apiData(json);
        const fromTable = moveRes?.from_table ?? srcGame?.table_number ?? null;
        const toTable = moveRes?.to_table ?? dstGame?.table_number ?? null;
        const gameLabel = srcGame
          ? `${String(srcGame.game_type || '').toUpperCase()} ${srcGame.stakes || ''}`.trim()
          : '';
        Promise.all([
          import('../../src/lib/commander/tvRealtime'),
          import('../../src/lib/commander/displayPrivacy'),
        ])
          .then(([rt, priv]) => {
            const maskedName = seat?.player_name && priv.displayPlayerName
              ? priv.displayPlayerName(seat.player_name, false)
              : '';
            rt.broadcastTvSignal?.(venueId, 'must_move_call', {
              from_table: fromTable,
              to_table: toTable,
              player_name: maskedName,
              game_label: gameLabel,
            });
          })
          .catch(() => {});
      }
      await fetchData(undefined, true);
      broadcastChange('games');
      broadcastChange('tables');
    } catch (err) {
      console.warn(err);
      if (isNetworkInterruptionError(err) || err) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Must-Move Transfer',
          operationKey: floorOperationKey(venueId, 'move', {
            must_move_game_id: mustMoveGameId,
            target_game_id: targetGameId,
            seat_id: seat?.id,
            expected: { seated_at: seat?.seated_at ?? null, player_id: seat?.player_id ?? null, player_name: seat?.player_name ?? null },
            target_seat_number: targetSeatNumber,
          }),
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: { kind: 'move', mustMoveGameId, targetGameId, seat, targetSeatNumber },
        });
      }
      setMessage({ type: 'error', text: 'Network Error Moving Player' });
    } finally {
      setMoveLoading(null);
    }
  };

  const reviewMove = (gameId, targetId, seat, targetSeat, tableNumber) => {
    if (!seat?.id || !targetSeat) return;
    requestConfirm(`Move ${seat.player_name || 'Player'} From Seat ${seat.seat_number} To Table ${tableNumber}, Seat ${targetSeat}?`,
      () => movePlayer(gameId, targetId, seat, targetSeat), { confirmLabel: 'Move Player', cancelLabel: 'Cancel' });
  };

  // Record a player declining a Must-Move seat, apply lock/back-of-queue policy, and surface next player
  const declineMustMove = async (mustMoveGameId, seatId, playerName, policy = 'lock_seat') => {
    if (moveLoading || !seatId) return;
    setMoveLoading(mustMoveGameId);
    try {
      // One decline per tap: a double tap or a retry after a timeout reuses this ID.
      const request_id = floorOperationKey(venueId, 'decline', { game_id: mustMoveGameId, seat_id: seatId, policy });
      const res = await commanderFetch(`/api/commander/games/${encodeURIComponent(mustMoveGameId)}/must-move-decline`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seat_id: seatId, player_name: playerName, policy, request_id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setMessage({ type: 'error', text: extractApiError(json, `Failed To Record Decline (${res.status})`) });
        return;
      }
      finishFloorOperation(venueId, 'decline');
      writeRecovery.clear();
      const nextCandidate = apiData(json)?.next_candidate;
      const nextName = nextCandidate?.player_name;
      setMessage({
        type: 'success',
        text: nextName
          ? `Decline Recorded - Next Must-Move: ${nextName} (Seat ${nextCandidate.seat_number})`
          : 'Must-Move Decline Recorded & Seat Updated',
      });
      setSelectedPlayerByGame(prev => ({ ...prev, [mustMoveGameId]: null }));
      await fetchData(undefined, true);
      broadcastChange('games');
      broadcastChange('tables');
    } catch (err) {
      console.warn(err);
      if (isNetworkInterruptionError(err) || err) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Must-Move Decline',
          operationKey: floorOperationKey(venueId, 'decline', { game_id: mustMoveGameId, seat_id: seatId, policy }),
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: { kind: 'decline', mustMoveGameId, seatId, playerName, policy },
        });
      }
      setMessage({ type: 'error', text: 'Network Error Recording Must-Move Decline' });
    } finally {
      setMoveLoading(null);
    }
  };

  const groupPlan = (payload, groupKey) => {
    const found = (Array.isArray(payload?.must_move_groups) ? payload.must_move_groups : []).find(g => g.key === groupKey);
    return found ? planMustMoveChain(found) : [];
  };

  const reviewChain = (group) => {
    setChainReview({ groupKey: group.key, steps: planMustMoveChain(group), notice: [] });
  };

  // A background refresh while the preview is open rebuilds it and says what changed.
  useEffect(() => {
    if (!chainReview || chainLoading || !data) return;
    const fresh = groupPlan(data, chainReview.groupKey);
    const changed = diffChainPlans(chainReview.steps, fresh);
    if (changed.length) setChainReview({ groupKey: chainReview.groupKey, steps: fresh, notice: changed });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  // Run every reviewed move in order through the transactional move path.
  const runChain = async () => {
    if (!chainReview?.steps?.length || chainLoading) return;
    const { groupKey, steps } = chainReview;
    setChainLoading(true);
    try {
      const requestSteps = chainRequestSteps(steps);
      const res = await commanderFetch('/api/commander/games/must-move-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'move_chain', group_key: groupKey, steps: requestSteps,
          request_id: floorOperationKey(venueId, 'chain', { groupKey, steps: requestSteps }) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        const fresh = await fetchData(undefined, true);
        const reported = apiData(json).changes;
        const changes = (Array.isArray(reported) ? reported : []).map(c => c?.message).filter(Boolean);
        const rebuilt = fresh ? groupPlan(fresh, groupKey) : steps;
        if (changes.length || res.status === 409) {
          setChainReview({ groupKey, steps: rebuilt, notice: changes.length ? changes : diffChainPlans(steps, rebuilt) });
        }
        setMessage({ type: 'error', text: extractApiError(json, `Failed To Move The Chain (${res.status})`) });
        broadcastChange('games');
        return;
      }
      finishFloorOperation(venueId, 'chain');
      writeRecovery.clear();
      setChainReview(null);
      setMessage({ type: 'success', text: apiData(json)?.message || 'Chain Moved' });
      await fetchData(undefined, true);
      broadcastChange('games');
      broadcastChange('tables');
    } catch (err) {
      console.warn(err);
      if (isNetworkInterruptionError(err) || err) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Must-Move Chain',
          operationKey: floorOperationKey(venueId, 'chain', { groupKey, steps: chainRequestSteps(steps) }),
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: { kind: 'chain' },
        });
      }
      setMessage({ type: 'error', text: 'Network Error Moving The Chain. Review It Again To Retry.' });
    } finally {
      setChainLoading(false);
    }
  };

  // Notify Must-Move player with configurable grace window and optional SMS
  const notifyMustMovePlayer = async (game, seat, destinationTableNumber) => {
    if (!game?.id || !seat || !destinationTableNumber || notifyLoadingGame) return;
    setNotifyLoadingGame(game.id);
    try {
      const graceMinutes = Number(graceMinutesByGame[game.id]) || 5;
      const sendSms = Boolean(sendSmsByGame[game.id]);
      const res = await commanderFetch(`/api/commander/games/${encodeURIComponent(game.id)}/must-move-notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          player_name: seat.player_name || 'Player',
          seat_number: seat.seat_number,
          seat_id: seat.id,
          player_id: seat.player_id || null,
          destination_table: destinationTableNumber,
          grace_minutes: graceMinutes,
          send_sms: sendSms,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setMessage({ type: 'error', text: extractApiError(json, `Failed To Notify Player (${res.status})`) });
        return;
      }
      writeRecovery.clear();
      const payload = apiData(json);
      if (payload?.must_move_notice) {
        setSettingsByGame((prev) => ({
          ...prev,
          [String(game.id)]: {
            ...(prev[String(game.id)] || {}),
            must_move_notice: payload.must_move_notice,
          },
        }));
      }
      const smsNote = sendSms && !payload?.sms_sent && payload?.reason ? ` (${payload.reason})` : '';
      setMessage({
        type: 'success',
        text: `${payload?.message || 'Player Notified'}${smsNote}`,
      });
      if (venueId) {
        const gameLabel = `${String(game.game_type || '').toUpperCase()} ${game.stakes || ''}`.trim();
        Promise.all([
          import('../../src/lib/commander/tvRealtime'),
          import('../../src/lib/commander/displayPrivacy'),
        ])
          .then(([rt, priv]) => {
            const maskedName = seat?.player_name && priv.displayPlayerName
              ? priv.displayPlayerName(seat.player_name, false)
              : '';
            rt.broadcastTvSignal?.(venueId, 'must_move_call', {
              from_table: game.table_number ?? null,
              to_table: destinationTableNumber,
              player_name: maskedName,
              game_label: gameLabel,
            });
          })
          .catch(() => {});
      }
      await fetchData(undefined, true);
      broadcastChange('games');
    } catch (err) {
      console.warn(err);
      if (isNetworkInterruptionError(err) || err) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Notify Must-Move Player',
          operationKey: `notify-${game.id}-${seat.seat_number}`,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: { kind: 'notify', game, seat, destinationTableNumber },
        });
      }
      setMessage({ type: 'error', text: 'Network Error Notifying Player' });
    } finally {
      setNotifyLoadingGame(null);
    }
  };

  // Reorder feeder chain priority (Move Up / Move Down)
  const reorderFeederPriority = async (mainGameId, currentOrderedFeeders, feederIndex, direction, groupKey) => {
    if (!mainGameId || priorityLoadingKey) return;
    const targetIdx = direction === 'up' ? feederIndex - 1 : feederIndex + 1;
    if (targetIdx < 0 || targetIdx >= currentOrderedFeeders.length) return;
    const nextOrder = currentOrderedFeeders.slice();
    const tmp = nextOrder[targetIdx];
    nextOrder[targetIdx] = nextOrder[feederIndex];
    nextOrder[feederIndex] = tmp;
    const orderedIds = nextOrder.map((g) => g.id);

    setPriorityLoadingKey(groupKey);
    try {
      const res = await commanderFetch('/api/commander/games/must-move-priority', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          main_game_id: mainGameId,
          ordered_feeder_ids: orderedIds,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setMessage({ type: 'error', text: extractApiError(json, `Failed To Reorder Priority (${res.status})`) });
        return;
      }
      writeRecovery.clear();
      setSettingsByGame((prev) => {
        const next = { ...prev };
        orderedIds.forEach((fid, i) => {
          next[String(fid)] = { ...(next[String(fid)] || {}), must_move_priority: i + 1 };
        });
        return next;
      });
      setMessage({ type: 'success', text: apiData(json)?.message || 'Must-Move Feeder Priority Updated' });
      await fetchData(undefined, true);
      broadcastChange('games');
    } catch (err) {
      console.warn(err);
      if (isNetworkInterruptionError(err) || err) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Feeder Priority Reorder',
          operationKey: `priority-${mainGameId}`,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: { kind: 'priority', mainGameId, currentOrderedFeeders, feederIndex, direction, groupKey },
        });
      }
      setMessage({ type: 'error', text: 'Network Error Updating Feeder Priority' });
    } finally {
      setPriorityLoadingKey(null);
    }
  };

  // Room-wide Table-Change Request Queue actions
  const submitTableChangeRequest = async (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (tcSubmitting) return;
    const playerName = tcForm.player_name.trim();
    const fromTable = Number(tcForm.from_table);
    const toTable = tcForm.to_table.trim() ? Number(tcForm.to_table) : null;
    if (!playerName || !Number.isInteger(fromTable) || fromTable < 1) {
      setMessage({ type: 'error', text: 'Enter Player Name And Valid Origin Table Number' });
      return;
    }
    setTcSubmitting(true);
    try {
      const res = await commanderFetch('/api/commander/floor/table-changes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          player_name: playerName,
          from_table: fromTable,
          to_table: toTable,
          game_type: tcForm.game_type.trim() || 'NLH',
          stakes: tcForm.stakes.trim() || '1/3',
          notes: tcForm.notes.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setMessage({ type: 'error', text: extractApiError(json, `Failed To Add Table-Change Request (${res.status})`) });
        return;
      }
      const payload = apiData(json);
      if (Array.isArray(payload?.active_requests)) setTableChangeQueue(payload.active_requests);
      if (Array.isArray(payload?.recent_history)) setRecentTableChanges(payload.recent_history);
      setTcForm((prev) => ({ ...prev, player_name: '', from_table: '', to_table: '', notes: '' }));
      writeRecovery.clear();
      setMessage({ type: 'success', text: payload?.message || 'Table-Change Request Added' });
      broadcastChange('tables');
    } catch (err) {
      console.warn(err);
      if (isNetworkInterruptionError(err) || err) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Add Table-Change Request',
          operationKey: `tc-add-${fromTable}-${playerName}`,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: { kind: 'tc_add' },
        });
      }
      setMessage({ type: 'error', text: 'Network Error Adding Table-Change Request' });
    } finally {
      setTcSubmitting(false);
    }
  };

  const updateTableChangeRequest = async (id, action) => {
    if (!id || tcActionId) return;
    setTcActionId(id);
    try {
      const res = await commanderFetch('/api/commander/floor/table-changes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, id, action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setMessage({ type: 'error', text: extractApiError(json, `Failed To Update Table-Change Request (${res.status})`) });
        return;
      }
      const payload = apiData(json);
      if (Array.isArray(payload?.active_requests)) setTableChangeQueue(payload.active_requests);
      if (Array.isArray(payload?.recent_history)) setRecentTableChanges(payload.recent_history);
      writeRecovery.clear();
      setMessage({ type: 'success', text: payload?.message || 'Table-Change Queue Updated' });
      broadcastChange('tables');
    } catch (err) {
      console.warn(err);
      if (isNetworkInterruptionError(err) || err) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Table-Change Queue Update',
          operationKey: `tc-${action}-${id}`,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: { kind: 'tc_patch', id, action },
        });
      }
      setMessage({ type: 'error', text: 'Network Error Updating Table-Change Queue' });
    } finally {
      setTcActionId(null);
    }
  };

  const handleTableChangeTransferred = async (payload) => {
    if (Array.isArray(payload?.active_requests)) setTableChangeQueue(payload.active_requests);
    if (Array.isArray(payload?.recent_history)) setRecentTableChanges(payload.recent_history);
    writeRecovery.clear();
    setMessage({ type: 'success', text: payload?.message || 'Player Moved To New Table' });
    await fetchData(undefined, true);
    broadcastChange('tables');
    broadcastChange('games');
  };

  const handleRetryInterruptedWrite = async (pending) => {
    const meta = pending?.meta;
    if (!meta) {
      await writeRecovery.reconcileNow();
      return;
    }
    if (meta.kind === 'move') {
      await movePlayer(meta.mustMoveGameId, meta.targetGameId, meta.seat, meta.targetSeatNumber);
    } else if (meta.kind === 'decline') {
      await declineMustMove(meta.mustMoveGameId, meta.seatId, meta.playerName, meta.policy);
    } else if (meta.kind === 'chain') {
      await runChain();
    } else if (meta.kind === 'notify') {
      await notifyMustMovePlayer(meta.game, meta.seat, meta.destinationTableNumber);
    } else if (meta.kind === 'priority') {
      await reorderFeederPriority(meta.mainGameId, meta.currentOrderedFeeders, meta.feederIndex, meta.direction, meta.groupKey);
    } else if (meta.kind === 'tc_patch') {
      await updateTableChangeRequest(meta.id, meta.action);
    } else if (meta.kind === 'table_change_transfer' && meta.body) {
      try {
        const res = await commanderFetch('/api/commander/floor/table-changes', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(meta.body),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) {
          setMessage({ type: 'error', text: extractApiError(json, `Seat Transfer Failed (${res.status})`) });
          await fetchData(undefined, true);
          return;
        }
        finishFloorOperation(venueId, 'table_change_transfer');
        await handleTableChangeTransferred(apiData(json));
      } catch (err) {
        console.warn(err);
        setMessage({ type: 'error', text: 'Network Error Retrying Seat Transfer' });
      }
    } else {
      await writeRecovery.reconcileNow();
    }
  };

  const groups = Array.isArray(data?.must_move_groups) ? data.must_move_groups : [];
  const containingGroup = groups.find(group => group.all?.some(game =>
    String(game.table_id) === router.query?.tableId || String(game.id) === router.query?.gameId));
  const orderedGroups = containingGroup ? [containingGroup, ...groups.filter(group => group !== containingGroup)] : groups;
  const singles = Array.isArray(data?.single_games) ? data.single_games : [];
  const moveAlerts = Array.isArray(data?.move_alerts) ? data.move_alerts : [];
  // ?focus=move-<game id> lands on that move's review button (Needs Attention).
  useFocusParam();

  return (
    <CommanderLayout title="Must-Move Games" backHref="/commander/dashboard?card=floor">
      <SEOHead
        title="Commander - Must-Move Games"
        description="Club Commander Must-Move Games Management."
        noindex={true}
      />
      <div style={{ minHeight: '100vh', background: '#040D18', color: '#F2F7FF', fontFamily: "var(--font-inter), sans-serif" }}>
        {/* Header Bar */}
        <div style={{
          background: '#0A1829', borderBottom: '1px solid #2A4560',
          padding: '6px 20px',
          display: 'flex', alignItems: 'center', gap: 12
        }} data-page-bar="">
          <p role="status" style={{ flex: 1, fontSize: 13, fontWeight: 600, color: '#BDD0E2', margin: 0 }}>
            {loadError ? 'Room Status Unavailable' : !data ? 'Loading Games…' : `${data.total_active || 0} Active Games · ${groups.length} Must-Move Group${groups.length !== 1 ? 's' : ''}`}
            {!loadError && moveAlerts.length > 0 ? ` · ${moveAlerts.length} Move Ready` : ''}
          </p>
          <SatinButton variant="secondary"
            type="button"
            onClick={() => fetchData(undefined, false)}
            aria-label="Refresh Must-Move Games"
            style={{ width: 44, height: 44, padding: 0, borderRadius: 8, border: '1px solid #3A5873', cursor: 'pointer', color: '#BDD0E2', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <RefreshCw size={16} />
          </SatinButton>
          <PageHelp
            title="Must-Move Games"
            summary="Must-Move Games Feed A Main Game. When A Seat Opens In The Main Game, The Longest-Seated Player Moves Up. Link Or Unlink Feeder Tables And Choose Any Open Target Seat."
          />
        </div>

        {/* Message Toast */}
        {message && (
          <div style={{
            margin: '12px 16px 0', padding: '12px 16px', borderRadius: 12,
            display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600,
            background: message.type === 'success' ? 'rgba(16, 84, 174,0.14)' : 'rgba(239,68,68,0.14)',
            color: message.type === 'success' ? '#F2F7FF' : '#F87171',
            border: `1px solid ${message.type === 'success' ? 'rgba(16, 84, 174,0.35)' : 'rgba(239,68,68,0.35)'}`
          }}>
            {message.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span style={{ flex: 1 }}>{message.text}</span>
          </div>
        )}

        {/* Load Error Banner */}
        <FloorDataStatus lastGood={lastGood} onRetry={() => fetchData(undefined, true)} />

        {/* Shared Write-Recovery Banner */}
        {writeRecovery.state && (
          <div style={{ padding: '12px 16px 0' }}>
            <FloorWriteRecoveryBanner
              state={writeRecovery.state}
              onRetry={handleRetryInterruptedWrite}
              onDismiss={writeRecovery.dismiss}
            />
          </div>
        )}

        {loadError && !loading && (
          <div style={{
            margin: '12px 16px 0', padding: '14px 16px', borderRadius: 12,
            background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#F87171', fontSize: 13, fontWeight: 600 }}>
              <AlertTriangle size={16} />
              <span>{loadError}</span>
            </div>
            <SatinButton variant="primary"
              type="button"
              onClick={() => fetchData(undefined, false)}
              style={{ minHeight: 44, padding: '8px 14px', borderRadius: 8, color: '#F2F7FF', border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
            >
              Retry
            </SatinButton>
          </div>
        )}

        {loadError && !loading ? null : loading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '80px 0' }}>
            <Loader2 size={32} color="#F2F7FF" className="animate-spin" />
          </div>
        ) : (
          <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 18 }}>

            {/* View Switcher Tabs: Unified Desk / Must-Move Chains / Table-Change Requests */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }} role="group" aria-label="Must-Move And Table-Change Views">
              <SatinChip
                selected={activeView === 'all'}
                onClick={() => setActiveView('all')}
                className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <ArrowRightLeft size={14} />
                <span>Unified Desk</span>
              </SatinChip>
              <SatinChip
                selected={activeView === 'chains'}
                onClick={() => setActiveView('chains')}
                className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Crown size={14} />
                <span>Must-Move Chains ({groups.length})</span>
              </SatinChip>
              <SatinChip
                selected={activeView === 'table_changes'}
                onClick={() => setActiveView('table_changes')}
                className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <List size={14} />
                <span>Table-Change Requests ({tableChangeQueue.length})</span>
              </SatinChip>
              <SatinButton
                type="button"
                variant={showAdvisor ? 'primary' : 'secondary'}
                pressed={showAdvisor}
                aria-expanded={showAdvisor}
                data-testid="must-move-balance-advisor-toggle"
                onClick={() => setShowAdvisor((prev) => !prev)}
                className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Scale size={14} />
                <span>Balance &amp; Must-Move Advisor</span>
              </SatinButton>
            </div>

            {showAdvisor && (
              <TableBalanceAdvisorDrawer
                mode="cash"
                venueId={venueId}
                onClose={() => setShowAdvisor(false)}
              />
            )}

            {/* ── Move Ready Auto-Alert Banner (P1-16) ── */}
            {moveAlerts.length > 0 && (
              <div style={{
                background: 'rgba(16, 84, 174,0.12)', border: '1px solid rgba(16, 84, 174,0.45)',
                borderRadius: 14, padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#F2F7FF', fontSize: 13, fontWeight: 800 }}>
                  <Bell size={15} />
                  <span>Move Ready ({moveAlerts.length})</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {moveAlerts.map((alert) => (
                    <div
                      key={`${alert.must_move_game_id}-${alert.target_game_id}-${alert.seat?.id ?? alert.from_seat}`}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px',
                        borderRadius: 10, background: '#0A1829', border: '1px solid #2A4560',
                        flexWrap: 'wrap'
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
                        {alert.player_name}
                      </span>
                      <span style={{ fontSize: 12, color: '#F2F7FF', fontWeight: 600 }}>
                        T{alert.from_table} S{alert.from_seat} → T{alert.to_table} Seat {alert.suggested_seat}
                      </span>
                      <SatinButton variant="primary"
                        type="button"
                        data-focus={`move-${alert.must_move_game_id}`}
                        disabled={moveLoading === alert.must_move_game_id}
                        onClick={() => reviewMove(alert.must_move_game_id, alert.target_game_id, alert.seat, alert.suggested_seat, alert.to_table)}
                        style={{ padding: '6px 12px', borderRadius: 6, color: '#FFFFFF', border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      >
                        {moveLoading === alert.must_move_game_id
                          ? <Loader2 size={12} className="animate-spin" />
                          : <ArrowRight size={12} />}
                        Move Now
                      </SatinButton>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Chain Movement Summary */}
            <div style={{
              background: 'rgba(16, 84, 174,0.06)', border: '1px solid rgba(16, 84, 174,0.22)',
              borderRadius: 14, padding: '12px 16px'
            }}>
              <p style={{ fontSize: 13, color: '#BDD0E2', margin: 0, lineHeight: 1.5 }}>
                <span style={{ color: '#F2F7FF', fontWeight: 700 }}>Chain Movement:</span> Longest-Seated Player On Each Feeder Moves One Step Toward The Main Game. Pick Any Open Target Seat Or Auto-Assign.
              </p>
            </div>

            {/* ── Must-Move Groups ── */}
            {activeView !== 'table_changes' && (groups.length > 0 ? orderedGroups.map((group, gi) => {
              const rawChain = Array.isArray(group.chain) ? group.chain : (Array.isArray(group.all) ? group.all : []);
              const mainGame = group.main || rawChain[0] || null;
              const rawFeeders = mainGame
                ? rawChain.filter((g) => String(g.id) !== String(mainGame.id))
                : rawChain.slice(1);
              const orderedFeeders = rawFeeders
                .slice()
                .sort((a, b) => {
                  const pa = settingsByGame[String(a.id)]?.must_move_priority;
                  const pb = settingsByGame[String(b.id)]?.must_move_priority;
                  const hasA = Number.isInteger(pa);
                  const hasB = Number.isInteger(pb);
                  if (hasA && hasB && pa !== pb) return pa - pb;
                  if (hasA !== hasB) return hasA ? -1 : 1;
                  return (a.chain_position ?? 99) - (b.chain_position ?? 99);
                });
              const chain = mainGame ? [mainGame, ...orderedFeeders] : rawChain;
              const unlinkedGames = Array.isArray(group.unlinked) ? group.unlinked : [];
              const gameLabel = `${GAME_LABELS[group.game_type] || String(group.game_type || '').toUpperCase()} ${group.stakes || ''}`.trim();
              const chainPlan = planMustMoveChain(group);
              const reviewing = chainReview?.groupKey === group.key ? chainReview : null;

              return (
                <div
                  key={group.key || gi}
                  style={{
                    background: '#0A1829', border: '1px solid #2A4560',
                    borderRadius: 14, overflow: 'hidden'
                  }}
                >
                  {/* Group Header */}
                  <div style={{
                    padding: '14px 18px', borderBottom: '1px solid #2A4560',
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10
                  }}>
                    <div>
                      <div style={{ fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
                        {gameLabel}
                      </div>
                      <div style={{ fontSize: 12, color: '#9FB3C8', marginTop: 2 }}>
                        {chain.length} Linked Table{chain.length !== 1 ? 's' : ''}
                        {unlinkedGames.length > 0 ? ` · ${unlinkedGames.length} Unlinked` : ''}
                        {chain.length > 1 ? ` · Chain: ${[...chain].reverse().map(g => `T${g.table_number}`).join(' → ')}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      {group.waitlist_count > 0 && (
                        <div style={{
                          display: 'flex', alignItems: 'center', gap: 5,
                          padding: '5px 10px', borderRadius: 8,
                          background: 'rgba(16, 84, 174,0.12)', border: '1px solid rgba(16, 84, 174,0.3)',
                          color: '#F2F7FF', fontSize: 12, fontWeight: 700
                        }}>
                          <List size={13} /> {group.waitlist_count} Waiting
                        </div>
                      )}
                      {chainPlan.length > 0 && !reviewing && (
                        <SatinButton variant="primary"
                          type="button"
                          onClick={() => reviewChain(group)}
                          style={{ minHeight: 44, padding: '0 14px', borderRadius: 8, color: '#FFFFFF', border: 'none', fontSize: 12, fontWeight: 800, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                        >
                          <ArrowRightLeft size={14} /> Review Whole Chain ({chainPlan.length} Move{chainPlan.length === 1 ? '' : 's'})
                        </SatinButton>
                      )}
                    </div>
                  </div>

                  {/* ── Whole-Chain Preview: Every Pending Move, In Order, Before Confirming ── */}
                  {reviewing && (
                    <section aria-label={`Whole Chain Preview For ${gameLabel}`} style={{
                      padding: '14px 18px', borderBottom: '1px solid #2A4560', background: '#061220',
                      display: 'flex', flexDirection: 'column', gap: 10
                    }}>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#F2F7FF' }}>
                        Whole Chain Preview: {reviewing.steps.length} Move{reviewing.steps.length === 1 ? '' : 's'} In Order
                      </div>
                      {reviewing.notice.length > 0 && (
                        <div role="alert" style={{
                          padding: '10px 12px', borderRadius: 10, background: 'rgba(239,68,68,0.12)',
                          border: '1px solid rgba(239,68,68,0.35)', color: '#FCA5A5', fontSize: 12, fontWeight: 600
                        }}>
                          <div style={{ fontWeight: 800, marginBottom: 4 }}>Changed Since The Last Preview. Review The Updated Moves.</div>
                          <ul style={{ margin: 0, paddingLeft: 18 }}>
                            {reviewing.notice.map(line => <li key={line}>{line}</li>)}
                          </ul>
                        </div>
                      )}
                      {reviewing.steps.length > 0 ? (
                        <ol style={{ margin: 0, paddingLeft: 22, display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {reviewing.steps.map(step => (
                            <li key={step.seat_id} style={{ fontSize: 13, color: '#F2F7FF', fontWeight: 600 }}>
                              {describeChainStep(step)}
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <div style={{ fontSize: 12, color: '#BDD0E2' }}>No Moves Are Pending In This Chain Now.</div>
                      )}
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <SatinButton variant={reviewing.steps.length ? 'primary' : 'secondary'}
                          type="button"
                          onClick={runChain}
                          disabled={chainLoading || reviewing.steps.length === 0}
                          style={{ minHeight: 44, padding: '0 16px', borderRadius: 8, border: 'none', fontSize: 13, fontWeight: 800, color: reviewing.steps.length ? '#FFFFFF' : '#9FB3C8', cursor: reviewing.steps.length ? 'pointer' : 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 6, opacity: chainLoading ? 0.65 : 1 }}
                        >
                          {chainLoading ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                          Confirm All {reviewing.steps.length} Move{reviewing.steps.length === 1 ? '' : 's'}
                        </SatinButton>
                        <SatinButton variant="secondary"
                          type="button"
                          onClick={() => setChainReview(null)}
                          disabled={chainLoading}
                          style={{ minHeight: 44, padding: '0 16px', borderRadius: 8, color: '#BDD0E2', border: '1px solid #2A4560', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                        >
                          Cancel
                        </SatinButton>
                      </div>
                    </section>
                  )}

                  {/* ── Horizontal Linked Chain (Furthest Feeder Left → Main Right) ── */}
                  <div style={{
                    padding: 16,
                    display: 'flex',
                    gap: 0,
                    overflowX: 'auto',
                    WebkitOverflowScrolling: 'touch'
                  }}>
                    {[...chain].reverse().map((game, revIdx) => {
                      const chainIdx = chain.length - 1 - revIdx;
                      const isMain = chainIdx === 0;
                      const isLinked = !!(game.is_must_move && game.parent_game_id);
                      const targetGame = !isMain
                        ? (chain.find(g => String(g.id) === String(game.parent_game_id)) || chain[chainIdx - 1])
                        : null;
                      const gameSeats = Array.isArray(game.seats) ? game.seats : [];
                      const openSeats = Array.isArray(game.open_seats) ? game.open_seats : [];
                      const targetOpenSeatsList = Array.isArray(targetGame?.open_seats) ? targetGame.open_seats : [];
                      const targetOpenSeats = targetOpenSeatsList.length;
                      const chosenTargetSeat = targetSeatByGame[game.id] && targetOpenSeatsList.includes(targetSeatByGame[game.id])
                        ? targetSeatByGame[game.id]
                        : (targetOpenSeatsList[0] || null);
                      const chosenSeatId = selectedPlayerByGame[game.id] && gameSeats.some(s => String(s.id) === String(selectedPlayerByGame[game.id]))
                        ? selectedPlayerByGame[game.id]
                        : (gameSeats[0]?.id || null);
                      const chosenPlayer = gameSeats.find(s => String(s.id) === String(chosenSeatId)) || gameSeats[0] || null;
                      const canMove = isLinked && targetOpenSeats > 0 && gameSeats.length > 0 && targetGame;
                      const feederIdx = !isMain ? orderedFeeders.findIndex((f) => String(f.id) === String(game.id)) : -1;
                      const gameSettings = settingsByGame[String(game.id)] || {};
                      const activeNotice = gameSettings.must_move_notice || null;
                      const graceStatus = activeNotice ? formatGraceCountdown(activeNotice.expires_at, nowMs) : null;
                      const selectedGrace = Number(graceMinutesByGame[game.id]) || 5;
                      const selectedSendSms = Boolean(sendSmsByGame[game.id]);

                      return (
                        <div key={game.id} style={{ display: 'flex', alignItems: 'stretch', flexShrink: 0 }}>
                          {/* Table Card */}
                          <div style={{
                            width: 310, minHeight: 260,
                            border: `1px solid ${isMain ? 'rgba(16, 84, 174,0.45)' : 'rgba(16, 84, 174,0.35)'}`,
                            background: isMain ? 'rgba(16, 84, 174,0.06)' : '#0F2236',
                            borderRadius: 12,
                            display: 'flex', flexDirection: 'column',
                            overflow: 'hidden'
                          }}>
                            {/* Card Header */}
                            <div style={{
                              padding: '12px 14px',
                              borderBottom: `1px solid ${isMain ? 'rgba(16, 84, 174,0.25)' : '#2A4560'}`,
                              display: 'flex', alignItems: 'center', justifyContent: 'space-between'
                            }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                {isMain ? <Crown size={16} color="#F2F7FF" /> : <ArrowRightLeft size={15} color="#F2F7FF" />}
                                <div>
                                  <div style={{ fontSize: 15, fontWeight: 800, color: '#F2F7FF' }}>
                                    Table {game.table_number}
                                  </div>
                                  <div style={{
                                    fontSize: 11, fontWeight: 700, letterSpacing: 0.4,
                                    color: isMain ? '#F2F7FF' : '#F2F7FF'
                                  }}>
                                    {isMain ? 'Main Table' : `${ordinal(chainIdx)} Feeder → T${targetGame?.table_number ?? '?'}`}
                                  </div>
                                </div>
                              </div>
                              <div style={{ textAlign: 'right' }}>
                                <div style={{ fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
                                  {game.player_count}/{game.max_seats}
                                </div>
                                <div style={{
                                  fontSize: 11, fontWeight: 700,
                                  color: openSeats.length > 0 ? '#F2F7FF' : '#F87171'
                                }}>
                                  {openSeats.length > 0 ? `${openSeats.length} Open` : 'Full'}
                                </div>
                              </div>
                            </div>

                            {/* Card Body */}
                            <div tabIndex={0} role="group" aria-label="Seated Players" style={{ flex: 1, padding: '10px 12px', overflowY: 'auto', maxHeight: 320 }}>
                              {isMain ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                  {/* Open Seats At Main */}
                                  <div>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#F2F7FF', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                                      <Armchair size={12} /> Open Seats At Main ({openSeats.length})
                                    </div>
                                    {openSeats.length > 0 ? (
                                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                                        {openSeats.map(sn => (
                                          <span
                                            key={sn}
                                            style={{
                                              padding: '4px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700,
                                              background: 'rgba(16, 84, 174,0.18)', border: '1px solid rgba(16, 84, 174,0.4)',
                                              color: '#F2F7FF'
                                            }}
                                          >
                                            Seat {sn} Open
                                          </span>
                                        ))}
                                      </div>
                                    ) : (
                                      <div style={{ fontSize: 12, color: '#F87171', fontWeight: 600 }}>
                                        All {game.max_seats} Seats Occupied
                                      </div>
                                    )}
                                  </div>

                                  {/* Seated Players At Main */}
                                  <div>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#9FB3C8', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
                                      <Users size={11} /> Seated At Main ({gameSeats.length})
                                    </div>
                                    {gameSeats.length === 0 ? (
                                      <div style={{ fontSize: 12, color: '#9FB3C8', padding: '8px 0' }}>
                                        No Players Seated Yet
                                      </div>
                                    ) : (
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                        {gameSeats.map(seat => (
                                          <div
                                            key={seat.id}
                                            style={{
                                              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                              padding: '5px 8px', borderRadius: 6, background: '#0A1829',
                                              border: '1px solid #1E3A52', fontSize: 12
                                            }}
                                          >
                                            <span style={{ color: '#F2F7FF', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                              S{seat.seat_number} · {seat.player_name || 'Unknown'}
                                            </span>
                                            <span style={{ fontSize: 11, color: '#9FB3C8', flexShrink: 0 }}>
                                              {formatSeatedAgo(seat.seated_at, nowMs)}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              ) : gameSeats.length > 0 ? (
                                <>
                                  <div style={{
                                    fontSize: 11, fontWeight: 700, color: '#9FB3C8',
                                    marginBottom: 6, display: 'flex', alignItems: 'center', justifyContent: 'space-between'
                                  }}>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                      <Users size={11} /> Must-Move Queue
                                    </span>
                                    <span style={{ color: '#F2F7FF' }}>Longest Seated First</span>
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                    {gameSeats.map((seat, idx) => {
                                      const isLongest = idx === 0;
                                      const isSelected = String(seat.id) === String(chosenSeatId);
                                      return (
                                        <SatinButton variant="primary"
                                          key={seat.id}
                                          type="button"
                                          onClick={() => setSelectedPlayerByGame(prev => ({ ...prev, [game.id]: seat.id }))}
                                          style={{ width: '100%', textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, padding: '7px 8px', borderRadius: 8, border: isSelected
                                              ? '1px solid #1054AE'
                                              : isLongest
                                                ? '1px solid rgba(16, 84, 174,0.35)'
                                                : '1px solid #1E3A52' }}
                                        >
                                          <div style={{
                                            width: 22, height: 22, borderRadius: 5,
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            fontSize: 11, fontWeight: 800, flexShrink: 0,
                                            background: isLongest ? '#1054AE' : '#2A4560',
                                            color: isLongest ? '#FFFFFF' : '#BDD0E2'
                                          }}>
                                            {idx + 1}
                                          </div>
                                          <div style={{ flex: 1, minWidth: 0 }}>
                                            <div style={{
                                              fontSize: 13, fontWeight: isLongest || isSelected ? 700 : 500,
                                              color: '#F2F7FF',
                                              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
                                            }}>
                                              {seat.player_name || 'Unknown'}
                                            </div>
                                            <div style={{ fontSize: 11, color: '#9FB3C8' }}>
                                              Seat {seat.seat_number}{seat.seated_at ? ` · ${formatSeatedAgo(seat.seated_at, nowMs)}` : ''}
                                            </div>
                                          </div>
                                          {isLongest && (
                                            <span style={{
                                              padding: '2px 6px', borderRadius: 4,
                                              background: targetOpenSeats > 0 ? '#1054AE' : '#132A42',
                                              color: targetOpenSeats > 0 ? '#FFFFFF' : '#F2F7FF',
                                              fontSize: 10, fontWeight: 800, whiteSpace: 'nowrap'
                                            }}>
                                              Next Up To Move
                                            </span>
                                          )}
                                        </SatinButton>
                                      );
                                    })}
                                  </div>
                                </>
                              ) : (
                                <div style={{ textAlign: 'center', padding: '24px 0' }}>
                                  <Users size={24} color="#445E77" style={{ margin: '0 auto 6px' }} />
                                  <div style={{ fontSize: 12, color: '#9FB3C8' }}>No Players Seated</div>
                                </div>
                              )}
                            </div>

                            {/* Feeder Controls: Open Seat Picker + Move + Unlink + Promote */}
                            {!isMain && (
                              <div style={{
                                padding: '10px 12px 12px',
                                display: 'flex', flexDirection: 'column', gap: 8,
                                borderTop: '1px solid #2A4560', background: '#0A1829'
                              }}>
                                {/* Available Open Seat Picker On Target Table */}
                                {targetGame && (
                                  <div>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#9FB3C8', marginBottom: 4 }}>
                                      Target Open Seat At Table {targetGame.table_number}:
                                    </div>
                                    {targetOpenSeatsList.length > 0 ? (
                                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                        {targetOpenSeatsList.map(sn => {
                                          const active = chosenTargetSeat === sn;
                                          return (
                                            <SatinButton variant={active ? 'primary' : 'secondary'}
                                              key={sn}
                                              type="button"
                                              onClick={() => setTargetSeatByGame(prev => ({ ...prev, [game.id]: sn }))}
                                              style={{ padding: '4px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: 'pointer', color: active ? '#FFFFFF' : '#BDD0E2', border: `1px solid ${active ? '#1054AE' : '#2A4560'}` }}
                                            >
                                              Seat {sn}
                                            </SatinButton>
                                          );
                                        })}
                                      </div>
                                    ) : (
                                      <div style={{ fontSize: 11, color: '#F87171', fontWeight: 600 }}>
                                        Table {targetGame.table_number} Is Currently Full
                                      </div>
                                    )}
                                  </div>
                                )}

                                {/* Primary Move Button */}
                                <SatinButton variant={canMove ? 'primary' : 'secondary'}
                                  type="button"
                                  onClick={() => reviewMove(game.id, targetGame.id, chosenPlayer, chosenTargetSeat, targetGame.table_number)}
                                  disabled={!canMove || moveLoading === game.id}
                                  style={{ width: '100%', padding: '10px 12px', borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: canMove ? 'pointer' : 'not-allowed', color: canMove ? '#FFFFFF' : '#9FB3C8', border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, opacity: moveLoading === game.id ? 0.65 : 1 }}
                                >
                                  {moveLoading === game.id
                                    ? <Loader2 size={14} className="animate-spin" />
                                    : <ArrowRight size={14} />}
                                  {canMove
                                    ? `Move ${chosenPlayer?.player_name?.split(' ')[0] || 'Player'} → T${targetGame.table_number} S${chosenTargetSeat}`
                                    : targetOpenSeats === 0
                                      ? `Table ${targetGame?.table_number ?? '?'} Full`
                                      : 'No Players To Move'}
                                </SatinButton>
                                {chosenSeatId && (
                                  <SatinButton variant="danger"
                                    type="button"
                                    onClick={() => declineMustMove(game.id, chosenSeatId, chosenPlayer?.player_name || 'Player', 'lock_seat')}
                                    disabled={moveLoading === game.id}
                                    style={{ width: '100%', marginTop: 6, padding: '8px 10px', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer', color: '#FCA5A5', border: '1px solid rgba(239,68,68,0.45)', opacity: moveLoading === game.id ? 0.6 : 1 }}
                                  >
                                    Declined Move - Lock Seat &amp; Advance Next
                                  </SatinButton>
                                )}

                                {/* Live Grace Countdown Badge */}
                                {activeNotice && graceStatus && (
                                  <div
                                    role="status"
                                    style={{
                                      padding: '8px 10px',
                                      borderRadius: 8,
                                      background: graceStatus.expired ? 'rgba(239,68,68,0.16)' : 'rgba(16, 84, 174,0.12)',
                                      border: `1px solid ${graceStatus.expired ? 'rgba(239,68,68,0.5)' : 'rgba(16, 84, 174,0.45)'}`,
                                      color: graceStatus.expired ? '#FCA5A5' : '#F2F7FF',
                                      fontSize: 11,
                                      fontWeight: 800,
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: 2,
                                    }}
                                  >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                                      {graceStatus.expired ? <AlertTriangle size={13} /> : <Clock size={13} />}
                                      <span>
                                        {graceStatus.expired
                                          ? 'Grace Expired - Stalled Move'
                                          : `Grace Countdown: ${graceStatus.label} Remaining`}
                                      </span>
                                    </div>
                                    <div style={{ fontSize: 11, fontWeight: 600, color: '#BDD0E2' }}>
                                      {activeNotice.player_name} (S{activeNotice.seat_number}) → Table {activeNotice.destination_table}
                                      {activeNotice.sms_sent ? ' · SMS Sent' : ''}
                                    </div>
                                  </div>
                                )}

                                {/* Notify Player + Grace Window + Optional SMS */}
                                {isLinked && chosenPlayer && targetGame && (
                                  <div style={{
                                    padding: '8px 10px',
                                    borderRadius: 8,
                                    background: '#061220',
                                    border: '1px solid #2A4560',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 6,
                                  }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                      <label htmlFor={`grace-${game.id}`} style={{ fontSize: 11, fontWeight: 700, color: '#9FB3C8', whiteSpace: 'nowrap' }}>
                                        Grace:
                                      </label>
                                      <select
                                        id={`grace-${game.id}`}
                                        aria-label={`Grace Window For Table ${game.table_number}`}
                                        value={selectedGrace}
                                        onChange={(e) => setGraceMinutesByGame((prev) => ({ ...prev, [game.id]: Number(e.target.value) }))}
                                        style={{
                                          flex: 1, minHeight: 44, padding: '0 8px', borderRadius: 6,
                                          background: '#0A1829', border: '1px solid #3A5873', color: '#F2F7FF',
                                          fontSize: 12, fontWeight: 700,
                                        }}
                                      >
                                        <option value={3}>3 Minutes</option>
                                        <option value={5}>5 Minutes (Default)</option>
                                        <option value={10}>10 Minutes</option>
                                        <option value={15}>15 Minutes</option>
                                      </select>
                                    </div>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, color: '#BDD0E2', cursor: 'pointer', minHeight: 44 }}>
                                      <input
                                        type="checkbox"
                                        checked={selectedSendSms}
                                        onChange={(e) => setSendSmsByGame((prev) => ({ ...prev, [game.id]: e.target.checked }))}
                                        style={{ width: 16, height: 16 }}
                                      />
                                      <span>Send SMS If Phone On File</span>
                                    </label>
                                    <SatinButton
                                      variant="secondary"
                                      size="sm"
                                      disabled={notifyLoadingGame === game.id}
                                      onClick={() => notifyMustMovePlayer(game, chosenPlayer, targetGame.table_number)}
                                      className="w-full min-h-[44px] px-3 text-xs font-bold inline-flex items-center justify-center gap-1.5"
                                    >
                                      {notifyLoadingGame === game.id ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                                      <span>Notify Player</span>
                                    </SatinButton>
                                  </div>
                                )}

                                {/* Feeder Priority Reorder (When Main Has 2+ Feeders) */}
                                {orderedFeeders.length >= 2 && feederIdx >= 0 && mainGame && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <span style={{ fontSize: 11, fontWeight: 700, color: '#9FB3C8', marginRight: 'auto' }}>
                                      Feeder Priority #{feederIdx + 1}
                                    </span>
                                    <SatinButton
                                      variant="ghost"
                                      size="sm"
                                      disabled={feederIdx === 0 || priorityLoadingKey === group.key}
                                      onClick={() => reorderFeederPriority(mainGame.id, orderedFeeders, feederIdx, 'up', group.key)}
                                      aria-label={`Move Table ${game.table_number} Priority Up`}
                                      className="min-h-[44px] px-2.5 text-xs font-bold inline-flex items-center gap-1"
                                    >
                                      <ArrowUp size={13} /> Move Up
                                    </SatinButton>
                                    <SatinButton
                                      variant="ghost"
                                      size="sm"
                                      disabled={feederIdx === orderedFeeders.length - 1 || priorityLoadingKey === group.key}
                                      onClick={() => reorderFeederPriority(mainGame.id, orderedFeeders, feederIdx, 'down', group.key)}
                                      aria-label={`Move Table ${game.table_number} Priority Down`}
                                      className="min-h-[44px] px-2.5 text-xs font-bold inline-flex items-center gap-1"
                                    >
                                      <ArrowDown size={13} /> Move Down
                                    </SatinButton>
                                  </div>
                                )}

                                {/* Secondary Controls: Promote Main + Unlink */}
                                <div style={{ display: 'flex', gap: 6 }}>
                                  {mainGame && (
                                    <SatinButton variant="secondary"
                                      type="button"
                                      onClick={() => promoteMain(game, mainGame)}
                                      disabled={actionLoading === game.id}
                                      style={{ flex: 1, padding: '7px 8px', borderRadius: 7, cursor: 'pointer', color: '#F2F7FF', border: '1px solid #2A4560', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}
                                    >
                                      <Crown size={12} /> Set As Main
                                    </SatinButton>
                                  )}
                                  <SatinButton variant="secondary"
                                    type="button"
                                    onClick={() => unlinkMustMove(game.id, game.table_number)}
                                    disabled={actionLoading === game.id}
                                    style={{ flex: 1, padding: '7px 8px', borderRadius: 7, cursor: 'pointer', color: '#BDD0E2', border: '1px solid #2A4560', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}
                                  >
                                    {actionLoading === game.id ? <Loader2 size={12} className="animate-spin" /> : <Unlink size={12} />}
                                    Unlink
                                  </SatinButton>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Chain Arrow */}
                          {revIdx < chain.length - 1 && (
                            <div style={{
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                              padding: '0 8px', flexShrink: 0
                            }}>
                              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                                <ChevronRight size={22} color="#F2F7FF" />
                                <div style={{ fontSize: 10, color: '#9FB3C8', fontWeight: 700, whiteSpace: 'nowrap' }}>
                                  Feeds
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* ── Unlinked Tables In This Group (With Persistent Link Controls) ── */}
                  {unlinkedGames.length > 0 && (
                    <div style={{
                      padding: '12px 16px 16px',
                      borderTop: '1px solid #2A4560',
                      background: '#061220'
                    }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: '#9FB3C8', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Unlink size={13} color="#F2F7FF" /> Unlinked Tables ({unlinkedGames.length})
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                        {unlinkedGames.map(ug => {
                          const defaultParent = chain[chain.length - 1]?.id || mainGame?.id || '';
                          const chosenParent = linkTargetByGame[ug.id] || defaultParent;
                          return (
                            <div
                              key={ug.id}
                              style={{
                                display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
                                padding: '10px 12px', borderRadius: 10,
                                background: '#0F2236', border: '1px solid #2A4560'
                              }}
                            >
                              <div>
                                <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
                                  Table {ug.table_number}
                                </div>
                                <div style={{ fontSize: 11, color: '#9FB3C8' }}>
                                  {ug.player_count}/{ug.max_seats} Seated · Independent
                                </div>
                              </div>
                              <select
                                aria-label={`Select Target Table For Table ${ug.table_number}`}
                                value={chosenParent}
                                onChange={e => setLinkTargetByGame(prev => ({ ...prev, [ug.id]: e.target.value }))}
                                style={{
                                  height: 36, padding: '0 10px', borderRadius: 6,
                                  background: '#0A1829', border: '1px solid #3A5873',
                                  color: '#F2F7FF', fontSize: 12, fontWeight: 600
                                }}
                              >
                                {chain.map(cGame => (
                                  <option key={cGame.id} value={cGame.id}>
                                    Feed Into Table {cGame.table_number}{cGame.chain_position === 0 ? ' (Main)' : ''}
                                  </option>
                                ))}
                              </select>
                              <SatinButton variant="primary"
                                type="button"
                                disabled={!chosenParent || actionLoading === ug.id}
                                onClick={() => linkMustMove(ug.id, chosenParent)}
                                className="min-h-[44px] sm:min-h-[36px]"
                                style={{ padding: '0 14px', borderRadius: 6, color: '#FFFFFF', border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                              >
                                {actionLoading === ug.id ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />}
                                Link To Chain
                              </SatinButton>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            }) : (
              <div style={{
                background: '#0A1829', border: '1px solid #2A4560',
                borderRadius: 14, padding: 'clamp(24px, 4vw, 54px)', textAlign: 'center'
              }}>
                <ArrowRightLeft size={40} color="#445E77" style={{ margin: '0 auto 12px' }} />
                <p style={{ color: '#BDD0E2', fontSize: 15, fontWeight: 700, margin: '0 0 6px' }}>
                  No Must-Move Games Active
                </p>
                <p style={{ color: '#9FB3C8', fontSize: 13, margin: 0 }}>
                  Open Two Tables With The Same Game And Stakes To Manage Feeder Seats Here.
                </p>
                <Link href="/commander/open-game" className="inline-flex mt-4 rounded-lg bg-[#0C55C0] px-4 py-3 text-white font-semibold">Open Cash Game</Link>
              </div>
            ))}

            {/* ── Room-Wide Table-Change Request Queue ── */}
            {activeView !== 'chains' && (
              <SatinPanel as="section" depth="raised" aria-label="Room-Wide Table-Change Requests" style={{ padding: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 800, color: '#F2F7FF' }}>
                      <ArrowRightLeft size={16} color="#F2F7FF" />
                      <span>Table-Change Requests ({tableChangeQueue.length})</span>
                    </div>
                    <div style={{ fontSize: 12, color: '#9FB3C8', marginTop: 2 }}>
                      Unified Desk For Seated Players Requesting A Move To Another Table In The Room.
                    </div>
                  </div>
                  {recentTableChanges.length > 0 && (
                    <SatinButton
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowTableChangeHistory((prev) => !prev)}
                      className="min-h-[44px] px-3 text-xs font-bold"
                    >
                      {showTableChangeHistory ? 'Hide Recent History' : `Recent History (${recentTableChanges.length})`}
                    </SatinButton>
                  )}
                </div>

                {/* Add Table-Change Request Form */}
                <form
                  onSubmit={submitTableChangeRequest}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                    gap: 8,
                    marginBottom: 14,
                    padding: 12,
                    borderRadius: 10,
                    background: '#061220',
                    border: '1px solid #2A4560',
                  }}
                >
                  <input
                    type="text"
                    aria-label="Player Name For Table Change"
                    placeholder="Player Name"
                    value={tcForm.player_name}
                    onChange={(e) => setTcForm((prev) => ({ ...prev, player_name: e.target.value }))}
                    style={{
                      minHeight: 44, padding: '0 10px', borderRadius: 8,
                      background: '#0A1829', border: '1px solid #3A5873', color: '#F2F7FF', fontSize: 13,
                    }}
                  />
                  <input
                    type="number"
                    min={1}
                    max={500}
                    aria-label="From Table Number"
                    placeholder="From Table #"
                    value={tcForm.from_table}
                    onChange={(e) => setTcForm((prev) => ({ ...prev, from_table: e.target.value }))}
                    style={{
                      minHeight: 44, padding: '0 10px', borderRadius: 8,
                      background: '#0A1829', border: '1px solid #3A5873', color: '#F2F7FF', fontSize: 13,
                    }}
                  />
                  <input
                    type="number"
                    min={1}
                    max={500}
                    aria-label="Destination Table Number Optional"
                    placeholder="To Table # (Or Any)"
                    value={tcForm.to_table}
                    onChange={(e) => setTcForm((prev) => ({ ...prev, to_table: e.target.value }))}
                    style={{
                      minHeight: 44, padding: '0 10px', borderRadius: 8,
                      background: '#0A1829', border: '1px solid #3A5873', color: '#F2F7FF', fontSize: 13,
                    }}
                  />
                  <input
                    type="text"
                    aria-label="Game Type For Table Change"
                    placeholder="Game (NLH / PLO)"
                    value={tcForm.game_type}
                    onChange={(e) => setTcForm((prev) => ({ ...prev, game_type: e.target.value }))}
                    style={{
                      minHeight: 44, padding: '0 10px', borderRadius: 8,
                      background: '#0A1829', border: '1px solid #3A5873', color: '#F2F7FF', fontSize: 13,
                    }}
                  />
                  <input
                    type="text"
                    aria-label="Stakes For Table Change"
                    placeholder="Stakes (1/3)"
                    value={tcForm.stakes}
                    onChange={(e) => setTcForm((prev) => ({ ...prev, stakes: e.target.value }))}
                    style={{
                      minHeight: 44, padding: '0 10px', borderRadius: 8,
                      background: '#0A1829', border: '1px solid #3A5873', color: '#F2F7FF', fontSize: 13,
                    }}
                  />
                  <input
                    type="text"
                    aria-label="Notes For Table Change"
                    placeholder="Notes (Optional)"
                    value={tcForm.notes}
                    onChange={(e) => setTcForm((prev) => ({ ...prev, notes: e.target.value }))}
                    style={{
                      minHeight: 44, padding: '0 10px', borderRadius: 8,
                      background: '#0A1829', border: '1px solid #3A5873', color: '#F2F7FF', fontSize: 13,
                    }}
                  />
                  <SatinButton
                    type="submit"
                    variant="primary"
                    disabled={tcSubmitting}
                    className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    {tcSubmitting ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                    <span>Add Request</span>
                  </SatinButton>
                </form>

                {/* Active Table-Change Queue */}
                {tableChangeQueue.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '20px 12px', fontSize: 13, color: '#9FB3C8' }}>
                    No Active Table-Change Requests Right Now.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {tableChangeQueue.map((reqItem, idx) => (
                      <SatinPanel key={reqItem.id} depth="row" style={{ padding: '10px 12px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                            <span style={{
                              minWidth: 28, height: 28, borderRadius: 7,
                              background: 'rgba(16, 84, 174,0.16)', border: '1px solid rgba(16, 84, 174,0.4)',
                              color: '#F2F7FF', fontSize: 12, fontWeight: 800,
                              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                            }}>
                              #{idx + 1}
                            </span>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>
                                {reqItem.player_name}
                              </div>
                              <div style={{ fontSize: 12, color: '#9FB3C8', marginTop: 2 }}>
                                <span style={{ color: '#F2F7FF', fontWeight: 700 }}>
                                  Table {reqItem.from_table} → {reqItem.to_table ? `Table ${reqItem.to_table}` : 'Any Table'}
                                </span>
                                {' · '}{reqItem.game_type} {reqItem.stakes}
                                {reqItem.created_at ? ` · ${formatSeatedAgo(reqItem.created_at, nowMs)}` : ''}
                                {reqItem.notes ? ` · ${reqItem.notes}` : ''}
                              </div>
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <SatinButton
                              variant="ghost"
                              size="sm"
                              disabled={idx === 0 || tcActionId === reqItem.id}
                              onClick={() => updateTableChangeRequest(reqItem.id, 'move_up')}
                              aria-label={`Move ${reqItem.player_name} Up`}
                              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
                            >
                              <ArrowUp size={14} />
                            </SatinButton>
                            <SatinButton
                              variant="ghost"
                              size="sm"
                              disabled={idx === tableChangeQueue.length - 1 || tcActionId === reqItem.id}
                              onClick={() => updateTableChangeRequest(reqItem.id, 'move_down')}
                              aria-label={`Move ${reqItem.player_name} Down`}
                              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
                            >
                              <ArrowDown size={14} />
                            </SatinButton>
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              disabled={tcActionId === reqItem.id}
                              onClick={async () => {
                                try {
                                  const [{ buildSeatTransferToken }, { buildActionReceiptsHtml, buildThermalReceiptsForJob, autoPrintReceipt }] = await Promise.all([
                                    import('../../src/lib/commander/hardwareWedge'),
                                    import('../../src/lib/commander/receiptTemplates'),
                                  ]);
                                  const memberKey = reqItem.member_id || reqItem.player_id || reqItem.id || 'Player';
                                  const qrPayload = buildSeatTransferToken({
                                    venueId,
                                    fromTable: reqItem.from_table || 0,
                                    toTable: reqItem.to_table || 1,
                                    toSeat: reqItem.to_seat || 0,
                                    memberId: memberKey,
                                  });
                                  const brand = await readActiveReceiptVenueBrand(venueId);
                                  const receipt = {
                                    receipt_kind: 'seat_transfer',
                                    action_type: 'seat_transfer',
                                    venue_name: brand.venueName || data?.venue_name || 'Club Commander',
                                    venue_logo_url: brand.venueLogoUrl,
                                    player_name: reqItem.player_name,
                                    from_table: reqItem.from_table || null,
                                    to_table: reqItem.to_table || null,
                                    to_seat: reqItem.to_seat || null,
                                    game_label: [reqItem.game_type, reqItem.stakes].filter(Boolean).join(' '),
                                    qr_payload: qrPayload,
                                    timestamp: new Date().toISOString(),
                                  };
                                  const thermal = buildThermalReceiptsForJob({ job_type: 'custom', payload: { receipts: [receipt] } });
                                  await autoPrintReceipt({
                                    html: buildActionReceiptsHtml([receipt]),
                                    thermalReceipts: thermal,
                                    title: `Seat Transfer - ${reqItem.player_name}`,
                                  });
                                  setMessage({ type: 'success', text: `Transfer QR Slip Printed For ${reqItem.player_name}` });
                                } catch {
                                  setMessage({ type: 'error', text: 'Could Not Print Transfer QR Slip' });
                                }
                              }}
                              aria-label={`Print Transfer QR For ${reqItem.player_name}`}
                              className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1"
                            >
                              Transfer QR
                            </SatinButton>
                            <SatinButton
                              variant="primary"
                              size="sm"
                              disabled={tcActionId === reqItem.id}
                              onClick={() => setTransferModalRequest(reqItem)}
                              aria-label={`Move Seat Or Mark Moved For ${reqItem.player_name}`}
                              className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1"
                            >
                              <ArrowRightLeft size={13} /> Move Seat
                            </SatinButton>
                            <SatinButton
                              variant="danger"
                              size="sm"
                              disabled={tcActionId === reqItem.id}
                              onClick={() => updateTableChangeRequest(reqItem.id, 'cancel')}
                              className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1"
                            >
                              <X size={13} /> Cancel
                            </SatinButton>
                          </div>
                        </div>
                      </SatinPanel>
                    ))}
                  </div>
                )}

                {/* Recent Completed / Canceled History */}
                {showTableChangeHistory && recentTableChanges.length > 0 && (
                  <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid #2A4560' }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#9FB3C8', marginBottom: 8 }}>
                      Recent Completed &amp; Canceled Requests
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {recentTableChanges.slice(0, 10).map((item) => (
                        <div
                          key={item.id}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                            padding: '6px 10px', borderRadius: 8, background: '#061220',
                            border: '1px solid #1E3A52', fontSize: 12, color: '#9FB3C8',
                          }}
                        >
                          <span>
                            <b style={{ color: '#F2F7FF' }}>{item.player_name}</b> · Table {item.from_table} → {item.transfer_receipt?.to_table ? `Table ${item.transfer_receipt.to_table} Seat ${item.transfer_receipt.to_seat}` : (item.to_table ? `Table ${item.to_table}` : 'Any Table')} ({item.game_type} {item.stakes})
                          </span>
                          <span style={{
                            fontSize: 11, fontWeight: 700,
                            color: item.status === 'completed' ? '#F2F7FF' : '#F87171',
                          }}>
                            {item.status === 'completed' ? 'Moved' : 'Canceled'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </SatinPanel>
            )}

            {/* Single-Table Games */}
            {activeView !== 'table_changes' && singles.length > 0 && (
              <div style={{
                background: '#0A1829', border: '1px solid #2A4560',
                borderRadius: 14, padding: 16
              }}>
                <div style={{
                  fontSize: 13, fontWeight: 700, color: '#BDD0E2',
                  marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6
                }}>
                  <Hash size={14} /> Single-Table Games ({singles.length})
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                  {singles.map(g => (
                    <div
                      key={g.id}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        padding: '10px 12px', background: '#0F2236', border: '1px solid #2A4560', borderRadius: 8
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
                          {GAME_LABELS[g.game_type] || String(g.game_type || '').toUpperCase()} {g.stakes}
                        </div>
                        <div style={{ fontSize: 11, color: '#9FB3C8' }}>
                          Table {g.table_number} · {Array.isArray(g.open_seats) ? g.open_seats.length : Math.max(0, (g.max_seats || 9) - (g.player_count || 0))} Open
                        </div>
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 800, color: '#F2F7FF' }}>
                        {g.player_count}/{g.max_seats}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {transferModalRequest && (
        <TableChangeTransferModal
          open={Boolean(transferModalRequest)}
          venueId={venueId}
          requestItem={transferModalRequest}
          onClose={() => setTransferModalRequest(null)}
          onTransferred={handleTableChangeTransferred}
          onInterrupted={(entry) => writeRecovery.recordInterrupted(entry)}
        />
      )}
      <FloorQuickJumpBar />
      <ConfirmDialog />
    </CommanderLayout>
  );
}
