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
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  ArrowRightLeft, Loader2, RefreshCw, Users, Unlink, Link2,
  CheckCircle2, AlertTriangle, Crown, ArrowRight,
  Hash, List, ChevronRight, Bell, Armchair
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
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
import FloorDataStatus from '../../src/components/commander/shared/FloorDataStatus';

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

  // Hydration-safe live timer for elapsed seated minutes
  useEffect(() => {
    setNowMs(Date.now());
    const iv = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(iv);
  }, []);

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
    if (!venueId) return;
    if (!silent) setLoading(true);
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/games/must-move-status?venue_id=${venueId}`, fetchOpts);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        if (markStale()) return;
        setLoadError(extractApiError(json, `Failed To Load Must-Move Data (${res.status})`));
        return;
      }
      const payload = apiData(json);
      if (payload && typeof payload === 'object') {
        setData(payload);
        setLoadError(null);
        markGood();
        return payload;
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn(err);
        if (markStale()) return;
        setLoadError('Network Error Loading Must-Move Games');
      }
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
  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    const iv = setInterval(() => fetchData(controller.signal, true), 15000);
    return () => { controller.abort(); clearInterval(iv); };
  }, [venueId, fetchData]);

  // Cross-tab + cross-device real-time sync (wrapped callback so entity string never reaches signal)
  useCommanderSync(venueId, () => fetchData(undefined, true), { entities: ['games', 'tables'] });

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
      // Reset selections for this game
      setTargetSeatByGame(prev => ({ ...prev, [mustMoveGameId]: null }));
      setSelectedPlayerByGame(prev => ({ ...prev, [mustMoveGameId]: null }));
      await fetchData(undefined, true);
      broadcastChange('games');
      broadcastChange('tables');
    } catch (err) {
      console.warn(err);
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
      setChainReview(null);
      setMessage({ type: 'success', text: apiData(json)?.message || 'Chain Moved' });
      await fetchData(undefined, true);
      broadcastChange('games');
      broadcastChange('tables');
    } catch (err) {
      console.warn(err);
      setMessage({ type: 'error', text: 'Network Error Moving The Chain. Review It Again To Retry.' });
    } finally {
      setChainLoading(false);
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
          <button
            type="button"
            onClick={() => fetchData(undefined, false)}
            aria-label="Refresh Must-Move Games"
            style={{
              width: 44, height: 44, borderRadius: 8, background: '#132A42', border: '1px solid #3A5873',
              cursor: 'pointer', color: '#BDD0E2', display: 'flex', alignItems: 'center', justifyContent: 'center'
            }}
          >
            <RefreshCw size={16} />
          </button>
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
            background: message.type === 'success' ? 'rgba(90, 169, 255,0.14)' : 'rgba(239,68,68,0.14)',
            color: message.type === 'success' ? '#86DAFF' : '#F87171',
            border: `1px solid ${message.type === 'success' ? 'rgba(90, 169, 255,0.35)' : 'rgba(239,68,68,0.35)'}`
          }}>
            {message.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span style={{ flex: 1 }}>{message.text}</span>
          </div>
        )}

        {/* Load Error Banner */}
        <FloorDataStatus lastGood={lastGood} onRetry={() => fetchData(undefined, true)} />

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
            <button
              type="button"
              onClick={() => fetchData(undefined, false)}
              style={{
                minHeight: 44, padding: '8px 14px', borderRadius: 8, background: '#0C55C0', color: '#F2F7FF',
                border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer'
              }}
            >
              Retry
            </button>
          </div>
        )}

        {loadError && !loading ? null : loading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '80px 0' }}>
            <Loader2 size={32} color="#1981EC" className="animate-spin" />
          </div>
        ) : (
          <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 18 }}>

            {/* ── Move Ready Auto-Alert Banner (P1-16) ── */}
            {moveAlerts.length > 0 && (
              <div style={{
                background: 'rgba(25,129,236,0.12)', border: '1px solid rgba(134,218,255,0.45)',
                borderRadius: 14, padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#86DAFF', fontSize: 13, fontWeight: 800 }}>
                  <Bell size={15} />
                  <span>Move Ready ({moveAlerts.length})</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {moveAlerts.map((alert) => (
                    <div
                      key={`${alert.must_move_game_id}-${alert.target_game_id}`}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px',
                        borderRadius: 10, background: '#0A1829', border: '1px solid #2A4560',
                        flexWrap: 'wrap'
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
                        {alert.player_name}
                      </span>
                      <span style={{ fontSize: 12, color: '#22D3EE', fontWeight: 600 }}>
                        T{alert.from_table} S{alert.from_seat} → T{alert.to_table} Seat {alert.suggested_seat}
                      </span>
                      <button
                        type="button"
                        data-focus={`move-${alert.must_move_game_id}`}
                        disabled={moveLoading === alert.must_move_game_id}
                        onClick={() => reviewMove(alert.must_move_game_id, alert.target_game_id, alert.seat, alert.suggested_seat, alert.to_table)}
                        style={{
                          padding: '6px 12px', borderRadius: 6, background: '#5AA9FF', color: '#FFFFFF',
                          border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                          display: 'inline-flex', alignItems: 'center', gap: 4
                        }}
                      >
                        {moveLoading === alert.must_move_game_id
                          ? <Loader2 size={12} className="animate-spin" />
                          : <ArrowRight size={12} />}
                        Move Now
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Chain Movement Summary */}
            <div style={{
              background: 'rgba(34,211,238,0.06)', border: '1px solid rgba(34,211,238,0.22)',
              borderRadius: 14, padding: '12px 16px'
            }}>
              <p style={{ fontSize: 13, color: '#BDD0E2', margin: 0, lineHeight: 1.5 }}>
                <span style={{ color: '#22D3EE', fontWeight: 700 }}>Chain Movement:</span> Longest-Seated Player On Each Feeder Moves One Step Toward The Main Game. Pick Any Open Target Seat Or Auto-Assign.
              </p>
            </div>

            {/* ── Must-Move Groups ── */}
            {groups.length > 0 ? orderedGroups.map((group, gi) => {
              const chain = Array.isArray(group.chain) ? group.chain : (Array.isArray(group.all) ? group.all : []);
              const unlinkedGames = Array.isArray(group.unlinked) ? group.unlinked : [];
              const mainGame = group.main || chain[0] || null;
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
                          background: 'rgba(90,169,255,0.12)', border: '1px solid rgba(90,169,255,0.3)',
                          color: '#93C5FD', fontSize: 12, fontWeight: 700
                        }}>
                          <List size={13} /> {group.waitlist_count} Waiting
                        </div>
                      )}
                      {chainPlan.length > 0 && !reviewing && (
                        <button
                          type="button"
                          onClick={() => reviewChain(group)}
                          style={{
                            minHeight: 44, padding: '0 14px', borderRadius: 8, background: '#0C55C0', color: '#FFFFFF',
                            border: 'none', fontSize: 12, fontWeight: 800, cursor: 'pointer',
                            display: 'inline-flex', alignItems: 'center', gap: 6
                          }}
                        >
                          <ArrowRightLeft size={14} /> Review Whole Chain ({chainPlan.length} Move{chainPlan.length === 1 ? '' : 's'})
                        </button>
                      )}
                    </div>
                  </div>

                  {/* ── Whole-Chain Preview: Every Pending Move, In Order, Before Confirming ── */}
                  {reviewing && (
                    <section aria-label={`Whole Chain Preview For ${gameLabel}`} style={{
                      padding: '14px 18px', borderBottom: '1px solid #2A4560', background: '#061220',
                      display: 'flex', flexDirection: 'column', gap: 10
                    }}>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#86DAFF' }}>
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
                        <button
                          type="button"
                          onClick={runChain}
                          disabled={chainLoading || reviewing.steps.length === 0}
                          style={{
                            minHeight: 44, padding: '0 16px', borderRadius: 8, border: 'none', fontSize: 13, fontWeight: 800,
                            background: reviewing.steps.length ? '#1981EC' : '#132A42',
                            color: reviewing.steps.length ? '#FFFFFF' : '#9FB3C8',
                            cursor: reviewing.steps.length ? 'pointer' : 'not-allowed',
                            display: 'inline-flex', alignItems: 'center', gap: 6, opacity: chainLoading ? 0.65 : 1
                          }}
                        >
                          {chainLoading ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                          Confirm All {reviewing.steps.length} Move{reviewing.steps.length === 1 ? '' : 's'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setChainReview(null)}
                          disabled={chainLoading}
                          style={{
                            minHeight: 44, padding: '0 16px', borderRadius: 8, background: '#132A42', color: '#BDD0E2',
                            border: '1px solid #2A4560', fontSize: 13, fontWeight: 700, cursor: 'pointer'
                          }}
                        >
                          Cancel
                        </button>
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

                      return (
                        <div key={game.id} style={{ display: 'flex', alignItems: 'stretch', flexShrink: 0 }}>
                          {/* Table Card */}
                          <div style={{
                            width: 310, minHeight: 260,
                            border: `1px solid ${isMain ? 'rgba(90, 169, 255,0.45)' : 'rgba(34,211,238,0.35)'}`,
                            background: isMain ? 'rgba(90, 169, 255,0.06)' : '#0F2236',
                            borderRadius: 12,
                            display: 'flex', flexDirection: 'column',
                            overflow: 'hidden'
                          }}>
                            {/* Card Header */}
                            <div style={{
                              padding: '12px 14px',
                              borderBottom: `1px solid ${isMain ? 'rgba(90, 169, 255,0.25)' : '#2A4560'}`,
                              display: 'flex', alignItems: 'center', justifyContent: 'space-between'
                            }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                {isMain ? <Crown size={16} color="#86DAFF" /> : <ArrowRightLeft size={15} color="#22D3EE" />}
                                <div>
                                  <div style={{ fontSize: 15, fontWeight: 800, color: '#F2F7FF' }}>
                                    Table {game.table_number}
                                  </div>
                                  <div style={{
                                    fontSize: 11, fontWeight: 700, letterSpacing: 0.4,
                                    color: isMain ? '#86DAFF' : '#22D3EE'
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
                                  color: openSeats.length > 0 ? '#86DAFF' : '#F87171'
                                }}>
                                  {openSeats.length > 0 ? `${openSeats.length} Open` : 'Full'}
                                </div>
                              </div>
                            </div>

                            {/* Card Body */}
                            <div style={{ flex: 1, padding: '10px 12px', overflowY: 'auto', maxHeight: 320 }}>
                              {isMain ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                  {/* Open Seats At Main */}
                                  <div>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#86DAFF', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                                      <Armchair size={12} /> Open Seats At Main ({openSeats.length})
                                    </div>
                                    {openSeats.length > 0 ? (
                                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                                        {openSeats.map(sn => (
                                          <span
                                            key={sn}
                                            style={{
                                              padding: '4px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700,
                                              background: 'rgba(90, 169, 255,0.18)', border: '1px solid rgba(134, 218, 255,0.4)',
                                              color: '#86DAFF'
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
                                    <span style={{ color: '#86DAFF' }}>Longest Seated First</span>
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                    {gameSeats.map((seat, idx) => {
                                      const isLongest = idx === 0;
                                      const isSelected = String(seat.id) === String(chosenSeatId);
                                      return (
                                        <button
                                          key={seat.id}
                                          type="button"
                                          onClick={() => setSelectedPlayerByGame(prev => ({ ...prev, [game.id]: seat.id }))}
                                          style={{
                                            width: '100%', textAlign: 'left', cursor: 'pointer',
                                            display: 'flex', alignItems: 'center', gap: 8,
                                            padding: '7px 8px', borderRadius: 8,
                                            background: isSelected
                                              ? 'rgba(25,129,236,0.18)'
                                              : isLongest
                                                ? 'rgba(34,211,238,0.1)'
                                                : '#0A1829',
                                            border: isSelected
                                              ? '1px solid #86DAFF'
                                              : isLongest
                                                ? '1px solid rgba(34,211,238,0.35)'
                                                : '1px solid #1E3A52'
                                          }}
                                        >
                                          <div style={{
                                            width: 22, height: 22, borderRadius: 5,
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            fontSize: 11, fontWeight: 800, flexShrink: 0,
                                            background: isLongest ? '#22D3EE' : '#2A4560',
                                            color: isLongest ? '#040D18' : '#BDD0E2'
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
                                              background: targetOpenSeats > 0 ? '#5AA9FF' : '#132A42',
                                              color: targetOpenSeats > 0 ? '#FFFFFF' : '#86DAFF',
                                              fontSize: 10, fontWeight: 800, whiteSpace: 'nowrap'
                                            }}>
                                              Next Up To Move
                                            </span>
                                          )}
                                        </button>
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
                                            <button
                                              key={sn}
                                              type="button"
                                              onClick={() => setTargetSeatByGame(prev => ({ ...prev, [game.id]: sn }))}
                                              style={{
                                                padding: '4px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700,
                                                cursor: 'pointer',
                                                background: active ? '#86DAFF' : '#132A42',
                                                color: active ? '#040D18' : '#BDD0E2',
                                                border: `1px solid ${active ? '#86DAFF' : '#2A4560'}`
                                              }}
                                            >
                                              Seat {sn}
                                            </button>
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
                                <button
                                  type="button"
                                  onClick={() => reviewMove(game.id, targetGame.id, chosenPlayer, chosenTargetSeat, targetGame.table_number)}
                                  disabled={!canMove || moveLoading === game.id}
                                  style={{
                                    width: '100%', padding: '10px 12px', borderRadius: 8, fontSize: 12, fontWeight: 800,
                                    cursor: canMove ? 'pointer' : 'not-allowed',
                                    background: canMove ? '#1981EC' : '#132A42',
                                    color: canMove ? '#FFFFFF' : '#9FB3C8',
                                    border: 'none',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                                    opacity: moveLoading === game.id ? 0.65 : 1
                                  }}
                                >
                                  {moveLoading === game.id
                                    ? <Loader2 size={14} className="animate-spin" />
                                    : <ArrowRight size={14} />}
                                  {canMove
                                    ? `Move ${chosenPlayer?.player_name?.split(' ')[0] || 'Player'} → T${targetGame.table_number} S${chosenTargetSeat}`
                                    : targetOpenSeats === 0
                                      ? `Table ${targetGame?.table_number ?? '?'} Full`
                                      : 'No Players To Move'}
                                </button>
                                {chosenSeatId && (
                                  <button
                                    type="button"
                                    onClick={() => declineMustMove(game.id, chosenSeatId, chosenPlayer?.player_name || 'Player', 'lock_seat')}
                                    disabled={moveLoading === game.id}
                                    style={{
                                      width: '100%', marginTop: 6, padding: '8px 10px', borderRadius: 8, fontSize: 11, fontWeight: 700,
                                      cursor: 'pointer', background: 'rgba(239,68,68,0.14)', color: '#FCA5A5',
                                      border: '1px solid rgba(239,68,68,0.45)', opacity: moveLoading === game.id ? 0.6 : 1
                                    }}
                                  >
                                    Declined Move - Lock Seat &amp; Advance Next
                                  </button>
                                )}

                                {/* Secondary Controls: Promote Main + Unlink */}
                                <div style={{ display: 'flex', gap: 6 }}>
                                  {mainGame && (
                                    <button
                                      type="button"
                                      onClick={() => promoteMain(game, mainGame)}
                                      disabled={actionLoading === game.id}
                                      style={{
                                        flex: 1, padding: '7px 8px', borderRadius: 7, cursor: 'pointer',
                                        background: '#132A42', color: '#86DAFF',
                                        border: '1px solid #2A4560', fontSize: 11, fontWeight: 700,
                                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4
                                      }}
                                    >
                                      <Crown size={12} /> Set As Main
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => unlinkMustMove(game.id, game.table_number)}
                                    disabled={actionLoading === game.id}
                                    style={{
                                      flex: 1, padding: '7px 8px', borderRadius: 7, cursor: 'pointer',
                                      background: '#132A42', color: '#BDD0E2',
                                      border: '1px solid #2A4560', fontSize: 11, fontWeight: 700,
                                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4
                                    }}
                                  >
                                    {actionLoading === game.id ? <Loader2 size={12} className="animate-spin" /> : <Unlink size={12} />}
                                    Unlink
                                  </button>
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
                                <ChevronRight size={22} color="#22D3EE" />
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
                        <Unlink size={13} color="#86DAFF" /> Unlinked Tables ({unlinkedGames.length})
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
                              <button
                                type="button"
                                disabled={!chosenParent || actionLoading === ug.id}
                                onClick={() => linkMustMove(ug.id, chosenParent)}
                                style={{
                                  height: 36, padding: '0 14px', borderRadius: 6,
                                  background: '#0C55C0', color: '#FFFFFF', border: 'none',
                                  fontSize: 12, fontWeight: 700, cursor: 'pointer',
                                  display: 'inline-flex', alignItems: 'center', gap: 5
                                }}
                              >
                                {actionLoading === ug.id ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />}
                                Link To Chain
                              </button>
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
            )}

            {/* Single-Table Games */}
            {singles.length > 0 && (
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
                      <div style={{ fontSize: 14, fontWeight: 800, color: '#86DAFF' }}>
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
      <ConfirmDialog />
    </CommanderLayout>
  );
}
