import CobaltWorkspace, { CobaltMetrics, CobaltToolLink } from '../../src/components/commander/shared/CobaltWorkspace';
/**
 * Poker Room Functions - Live Command Center
 * /commander/poker-room
 * Real-time room operations dashboard:
 * - Explicit Open / Close Room toggle (NEVER auto-reopens over manual Close Room)
 * - End-Of-Night Closeout Modal when closing with active tables or waitlists
 * - Live table grid with properly unwrapped commander_games arrays
 * - Live Waitlist counts per cash game + Pending Floor Calls alert strip
 */
import CommanderMetricCard from '../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Power, PowerOff, Users, Settings, Loader2, RefreshCw, LayoutGrid,
  Wifi, WifiOff, ArrowRightLeft, AlertTriangle, Zap, Trophy, Bell, X, Check, Play,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import { SatinButton } from '../../src/components/commander/shared/Satin';
const SkeletonDark = dynamic(() => import('../../src/components/ui/SkeletonDark'), { ssr: false });
const OpenRoomWizardModal = dynamic(() => import('../../src/components/commander/ops/OpenRoomWizardModal'), { ssr: false });
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { floorOperationKey, finishFloorOperation } from '../../src/lib/commander/floorOperationKey';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession, getStaffData } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, apiError, readJson } from '../../src/lib/commander/apiShape';

const POKER_ROOM_STEPS = [
  { title: 'Room Open Or Closed', body: 'Managers Control Whether The Poker Room Is Open For New Signups. Manual Close Is Never Overridden Automatically.' },
  { title: 'Active Games & Waitlists', body: 'See Running Cash Tables, Seated Counts, Waiting Players, And Active Floor Calls In One View.' },
  { title: 'Table Floor Grid', body: 'Tap Any Table Card To Jump Straight Into Seating And Table Management.' },
];

function getActiveGame(table) {
  if (!table) return null;
  if (Array.isArray(table.commander_games)) {
    return table.commander_games.find(g => g && g.status !== 'closed') || null;
  }
  if (table.commander_games && typeof table.commander_games === 'object' && table.commander_games.status !== 'closed') {
    return table.commander_games;
  }
  return null;
}

function normalizeKey(gameType, stakes) {
  const g = String(gameType || '').trim().toUpperCase();
  const s = String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
  return `${g}|${s}`;
}

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

export default function PokerRoomFunctions() {
  useEffect(() => { busEmit.sessionStart('commander-poker-room'); }, []);
  const router = useRouter();

  const [roomOpen, setRoomOpen] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [tables, setTables] = useState([]);
  const [waitlist, setWaitlist] = useState([]);
  const [floorCalls, setFloorCalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [staffRole, setStaffRole] = useState('');
  const [dismissedMismatchBanner, setDismissedMismatchBanner] = useState(false);
  const [showCloseoutModal, setShowCloseoutModal] = useState(false);
  const [showOpenRoomWizard, setShowOpenRoomWizard] = useState(false);
  const [closingNight, setClosingNight] = useState(false);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // Auth guard + init venueId & role
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const s = getStaffData();
      if (!s || !s.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setVenueId(s.venue_id);
      setStaffRole(String(s.role || '').toLowerCase());
    } catch (e) {
      console.warn('[App] Handled exception:', e?.message || e);
      router.push('/commander/login').catch(err => console.warn('[App] Handled promise rejection:', err?.message || err));
    }
  }, [router]);

  const canManageRoom = ['owner', 'manager', 'admin'].includes(staffRole);

  const fetchData = useCallback(async (signal) => {
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const fetchOpts = validSignal ? { signal: validSignal } : {};
    try {
      const vRes = await commanderFetch('/api/commander/settings', fetchOpts);
      const vJson = await readJson(vRes);
      if (validSignal?.aborted) return;
      if (!vRes.ok || !vJson?.success) {
        setLoadError(apiError(vRes, vJson, 'Poker Room'));
        throw new Error(extractError(vJson, `Request Failed (${vRes.status})`));
      }
      setLoadError(null);

      const settingsData = apiData(vJson);
      setRoomOpen(Boolean(settingsData.room_open));
      const vid = settingsData.venue_id || venueId;
      if (vid && vid !== venueId) setVenueId(vid);

      if (vid) {
        const readOrFail = (url) =>
          commanderFetch(url, fetchOpts)
            .then((r) => readJson(r))
            .catch((err) => {
              if (err?.name === 'AbortError') throw err;
              return { success: false };
            });
        const [tabJson, gamesJson, wlJson, fcJson] = await Promise.all([
          readOrFail(`/api/commander/tables?venue_id=${vid}`),
          readOrFail(`/api/commander/games/venue/${vid}`),
          readOrFail(`/api/commander/waitlist?venue_id=${vid}`),
          readOrFail(`/api/commander/floor-calls?venue_id=${vid}&status=pending,acknowledged,en_route`),
        ]);
        if (validSignal?.aborted) return;

        if (tabJson?.success) {
          const tabPayload = apiData(tabJson);
          let tList = (Array.isArray(tabJson.data) ? tabJson.data : asArray(tabPayload.tables)).map(t => ({
            ...t, assignment_snapshot: { status: t.status ?? null, mode: t.mode ?? null, game: t.current_game_id ?? null,
              tournament: t.tournament_id ?? null, game_type: t.game_type ?? null, stakes: t.stakes ?? null },
          }));

          const gamesPayload = apiData(gamesJson);
          const gamesArr = Array.isArray(gamesJson?.data) ? gamesJson.data : asArray(gamesPayload.games);
          const activeGames = gamesArr.filter(g => g && ['running', 'waiting', 'active'].includes(g.status));

          if (tList.length > 0 && activeGames.length > 0) {
            tList = tList.map(t => {
              const game = activeGames.find(g => g.table_id === t.id);
              if (game) {
                return {
                  ...t,
                  status: 'in_use',
                  game_type: String(game.game_type || t.game_type || '').toUpperCase(),
                  stakes: game.stakes || t.stakes || '',
                  current_players: Math.max(game.current_players || 0, t.seated_count || 0),
                  max_players: game.max_players || t.max_seats || 9,
                };
              }
              return t;
            });
          }

          // IMPORTANT: Do NOT auto-open room when room_open is false and tables are active!
          // Respect manual Close Room actions and surface a dismissible advisory banner instead.
          setTables(tList);
        }

        if (wlJson?.success) {
          const wlPayload = apiData(wlJson);
          const wlList = Array.isArray(wlJson.data) ? wlJson.data : asArray(wlPayload.entries || wlPayload.waitlist);
          setWaitlist(wlList.filter(w => w && w.status === 'waiting'));
        }

        if (fcJson?.success) {
          const fcPayload = apiData(fcJson);
          const fcList = Array.isArray(fcJson.data) ? fcJson.data : asArray(fcPayload.calls || fcPayload.floor_calls);
          setFloorCalls(fcList.filter(c => c && ['pending', 'acknowledged', 'en_route'].includes(c.status)));
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn(err);
        setLoadError(prev => prev || 'Could Not Load Poker Room');
        setToast({ type: 'error', text: err?.message || 'Failed To Load Room Status' });
      }
    } finally {
      if (!validSignal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    const intervalId = setInterval(() => fetchData(controller.signal), 30000);
    return () => {
      controller.abort();
      clearInterval(intervalId);
    };
  }, [venueId, fetchData]);

  useCommanderSync(venueId, () => fetchData(), { entities: ['tables', 'games', 'waitlist', 'settings'] });

  const updateRoomOpenState = async (nextOpen) => {
    if (!canManageRoom) {
      setToast({ type: 'error', text: 'Manager Or Owner Access Required To Change Room Status' });
      return false;
    }
    if (nextOpen) {
      setShowOpenRoomWizard(true);
      return false;
    }
    setToggling(true);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room_open: false }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success !== true) {
        setToast({ type: 'error', text: extractError(json, `Failed To Update Room Status (${res.status})`) });
        return false;
      }
      setRoomOpen(nextOpen);
      if (nextOpen) setDismissedMismatchBanner(false);
      broadcastChange('settings');
      setToast({ type: 'success', text: nextOpen ? 'Poker Room Is Now Open' : 'Poker Room Marked Closed' });
      return true;
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
      return false;
    } finally {
      setToggling(false);
    }
  };

  const activeTables = useMemo(() => tables.filter(t => t.status === 'in_use'), [tables]);
  const cashTables = useMemo(
    () => activeTables.filter(t => (t.mode || t.table_purpose || 'cash') !== 'tournament'),
    [activeTables]
  );
  const tournamentTables = useMemo(
    () => activeTables.filter(t => (t.mode || t.table_purpose) === 'tournament'),
    [activeTables]
  );

  const handleToggleRoomClick = () => {
    if (!canManageRoom) {
      setToast({ type: 'error', text: 'Manager Or Owner Access Required To Change Room Status' });
      return;
    }
    // If closing while tables or waitlist are active, open End-Of-Night Closeout Checklist
    if (roomOpen && (activeTables.length > 0 || waitlist.length > 0)) {
      setShowCloseoutModal(true);
      return;
    }
    updateRoomOpenState(!roomOpen);
  };

  const handleCloseAllCashAndRoom = async () => {
    setClosingNight(true);
    try {
      const intent = { mode: 'inactive', table_ids: cashTables.map(t => t.id),
        expected: Object.fromEntries(cashTables.map(t => [t.id, t.assignment_snapshot])) };
      const response = await commanderFetch('/api/commander/table-assignments', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...intent, request_id: floorOperationKey(venueId, 'closeout', intent) }),
      });
      const result = await response.json().catch(() => null);
      const released = new Set(asArray(result?.data?.updated).map(t => t.id));
      if (!response.ok || result?.success !== true || !intent.table_ids.every(id => released.has(id))) {
        setToast({ type: 'error', text: `Room Remains Open. ${extractError(result, 'Could Not Confirm All Cash Table Releases. Refresh Before Retrying.')}` });
        await fetchData();
        return;
      }
      finishFloorOperation(venueId, 'closeout');
      broadcastChange('tables');
      broadcastChange('games');
      if (await updateRoomOpenState(false)) {
        setShowCloseoutModal(false);
        setToast({ type: 'success', text: `Room Closed And ${released.size} Cash Table${released.size !== 1 ? 's' : ''} Closed` });
      }
      await fetchData();
    } catch {
      setToast({ type: 'error', text: 'Could Not Confirm The Table Releases. Refresh Before Retrying.' });
    } finally {
      setClosingNight(false);
    }
  };

  const cashSeated = cashTables.reduce((sum, t) => sum + Math.max(t.current_players || 0, t.seated_count || 0), 0);
  const tournamentSeated = tournamentTables.reduce((sum, t) => sum + Math.max(t.current_players || 0, t.seated_count || 0), 0);
  const totalSeated = cashSeated + tournamentSeated;
  const totalCapacity = tables.reduce((sum, t) => sum + (t.max_seats || 9), 0);
  const occupancyPct = totalCapacity > 0 ? Math.round((totalSeated / totalCapacity) * 100) : 0;

  // Live waitlist counts keyed by normalized game_type + stakes
  const waitlistByGameKey = useMemo(() => {
    const map = {};
    for (const w of waitlist) {
      const k = normalizeKey(w.game_type, w.stakes);
      map[k] = (map[k] || 0) + 1;
    }
    return map;
  }, [waitlist]);

  // Group cash tables by game type + stakes using safe array unwrapping
  const cashGameGroups = useMemo(() => {
    const groups = {};
    cashTables.forEach(t => {
      const activeGame = getActiveGame(t);
      const rawGame = t.game_type || activeGame?.game_type || 'Cash Game';
      const game = String(rawGame).toUpperCase();
      const stakes = t.stakes || activeGame?.stakes || '';
      const label = `${game}${stakes ? ` ${stakes}` : ''}`;
      if (!groups[label]) {
        groups[label] = {
          tables: 0,
          players: 0,
          waiting: waitlistByGameKey[normalizeKey(game, stakes)] || 0,
        };
      }
      groups[label].tables += 1;
      groups[label].players += Math.max(activeGame?.current_players || 0, t.current_players || 0, t.seated_count || 0);
    });
    return groups;
  }, [cashTables, waitlistByGameKey]);

  const tournamentGameGroups = useMemo(() => {
    const groups = {};
    tournamentTables.forEach(t => {
      const activeGame = getActiveGame(t);
      const game = t.game_type || activeGame?.game_type || 'Tournament';
      const stakes = t.stakes || activeGame?.stakes || '';
      const label = `${game}${stakes ? ` ${stakes}` : ''}`;
      if (!groups[label]) groups[label] = { tables: 0, players: 0 };
      groups[label].tables += 1;
      groups[label].players += Math.max(activeGame?.current_players || 0, t.current_players || 0, t.seated_count || 0);
    });
    return groups;
  }, [tournamentTables]);

  const sortedTables = useMemo(
    () => [...tables].sort((a, b) => (a.table_number || 0) - (b.table_number || 0)),
    [tables]
  );

  if (loading) {
    return (
      <CommanderLayout title="Poker Room Functions" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
        <div className="min-h-screen bg-[#040D18] p-4" style={{ maxWidth: 1200, margin: '0 auto' }}>
          <div style={{ marginBottom: 16 }}>
            <div style={{ background: '#132A42', height: 28, width: 220, borderRadius: 6, marginBottom: 8 }} />
            <div style={{ background: '#132A42', height: 14, width: 140, borderRadius: 6 }} />
          </div>
          <SkeletonDark variant="stat-cards" count={4} />
          <div style={{ marginTop: 16 }}>
            <SkeletonDark variant="poker-room" count={6} rows={4} />
          </div>
        </div>

      </CobaltWorkspace>
    </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Poker Room Functions" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
      <SEOHead
        title="Commander - Poker Room Functions"
        description="Club Commander Live Poker Room Command Center."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Poker Room Functions"
          summary="Control Live Room Open And Close Status, Monitor Active Cash And Tournament Tables, Track Live Waitlist Demand, And Jump Into Pending Floor Calls."
          steps={POKER_ROOM_STEPS}
          status={roomOpen ? `Open - ${activeTables.length} Active` : 'Closed'}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <button
            type="button"
            onClick={() => fetchData()}
            className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]"
            aria-label="Refresh Room"
          >
            <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </PageBar>

        {loadError && (
          <div className="px-4">
            <LoadError message={loadError} onRetry={() => fetchData()} />
          </div>
        )}

        {/* Room Status Banner */}
        <div className="px-4 pt-4 pb-2">
          <SatinButton variant="secondary"
            type="button"
            onClick={handleToggleRoomClick}
            disabled={toggling || !canManageRoom}
            className={`w-full rounded-2xl border-2 p-5 flex items-center justify-between transition-transform ${
              canManageRoom ? 'active:scale-[0.99] cursor-pointer' : 'cursor-default'
            } ${
              roomOpen
                ? 'border-[#1054AE]/40'
                : 'border-[#EF4444]/40'
            }`}
          >
            <div className="flex items-center gap-4">
              {roomOpen ? (
                <div className="w-14 h-14 rounded-2xl bg-[#1054AE]/20 flex items-center justify-center">
                  <Wifi className="w-7 h-7 text-[#F2F7FF]" />
                </div>
              ) : (
                <div className="w-14 h-14 rounded-2xl bg-[#EF4444]/20 flex items-center justify-center">
                  <WifiOff className="w-7 h-7 text-[#EF4444]" />
                </div>
              )}
              <div className="text-left">
                <h2 className="text-xl font-bold text-white">
                  Room {roomOpen ? 'Open' : 'Closed'}
                </h2>
                <p className="text-sm text-[#BDD0E2]">
                  {roomOpen
                    ? `${activeTables.length} Table${activeTables.length !== 1 ? 's' : ''} Running · ${totalSeated} Seated · ${waitlist.length} Waiting`
                    : canManageRoom
                      ? 'Tap To Open The Room'
                      : 'Manager Access Required To Open Room'}
                </p>
              </div>
            </div>
            {canManageRoom && (
              <div className={`w-14 h-14 rounded-2xl flex items-center justify-center ${roomOpen ? 'bg-[#EF4444]' : 'bg-[#0C55C0]'}`}>
                {toggling
                  ? <Loader2 className="w-6 h-6 text-white animate-spin" />
                  : roomOpen
                    ? <PowerOff className="w-6 h-6 text-white" />
                    : <Power className="w-6 h-6 text-white" />}
              </div>
            )}
          </SatinButton>
        </div>

        {/* Dismissible Advisory Banner when Room Is Closed while Tables Are Active (Replaces Destructive Auto-Open) */}
        {!roomOpen && activeTables.length > 0 && !dismissedMismatchBanner && (
          <div className="px-4 py-1.5">
            <div className="bg-[#1054AE]/10 border border-[#1054AE]/40 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <AlertTriangle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                <p className="text-xs text-[#F2F7FF] font-medium">
                  Room Is Marked Closed While {activeTables.length} Table{activeTables.length !== 1 ? 's Are' : ' Is'} Active.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {canManageRoom && (
                  <SatinButton variant="primary"
                    type="button"
                    disabled={toggling}
                    onClick={() => updateRoomOpenState(true)}
                    className="px-3 py-1.5 rounded-lg text-white text-xs font-semibold"
                  >
                    Re-Open Room
                  </SatinButton>
                )}
                <button
                  type="button"
                  onClick={() => setDismissedMismatchBanner(true)}
                  aria-label="Dismiss Room Notice"
                  className="inline-grid place-items-center min-h-11 min-w-11 p-1.5 rounded-lg hover:bg-[#132A42] text-[#BDD0E2]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Active Floor Calls Alert Strip */}
        {floorCalls.length > 0 && (
          <div className="px-4 py-1.5">
            <SatinButton variant="danger"
              type="button"
              onClick={() => router.push('/commander/floor-calls')}
              className="w-full border border-[#EF4444]/40 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-left active:scale-[0.99] transition-transform"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-[#EF4444]/20 flex items-center justify-center">
                  <Bell className="w-4 h-4 text-[#EF4444]" />
                </div>
                <div>
                  <p className="text-sm font-bold text-white">
                    {floorCalls.length} Active Floor Call{floorCalls.length !== 1 ? 's' : ''}
                  </p>
                  <p className="text-xs text-[#BDD0E2]">Tap To Respond In Floor Calls Queue</p>
                </div>
              </div>
              <span className="px-3 py-1.5 rounded-lg bg-[#EF4444] text-white text-xs font-bold">
                View Calls
              </span>
            </SatinButton>
          </div>
        )}

        {/* Live Stats Bar */}
        <div className="px-4 py-2">
          <CobaltMetrics items={[
            { value: cashTables.length, label: 'Cash Tables', icon: LayoutGrid },
            { value: tournamentTables.length, label: 'Tournament Tables', icon: Trophy },
            { value: totalSeated, label: 'Seated Players', icon: Users },
            { value: `${occupancyPct}%`, label: 'Occupancy', icon: Zap, tone: occupancyPct > 80 ? 'danger' : undefined },
          ]} />
        </div>

        <div className="px-4 py-2 grid gap-3 sm:grid-cols-3" data-cobalt-room-shortcuts="">
          <CobaltToolLink href="/commander/floor" label="Floor Map" art="floor" />
          <CobaltToolLink href="/commander/waitlist/desk" label="Waiting List" art="waitlist-desk" />
          <CobaltToolLink href="/commander/room-presets" label="Daily Presets" art="room-presets" />
        </div>
        {/* Active Cash Games Breakdown with Live Waitlist Counts */}
        {Object.keys(cashGameGroups).length > 0 && (
          <div className="px-4 py-2">
            <h3 className="text-xs font-semibold text-[#F2F7FF] uppercase tracking-wider mb-2">
              Cash Games ({cashTables.length})
            </h3>
            <div className="space-y-1.5">
              {Object.entries(cashGameGroups).map(([game, data]) => (
                <div key={game} className="bg-[#0A1829] rounded-xl border border-[#445E77] px-4 py-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-2 h-2 rounded-full bg-[#0C55C0] animate-pulse flex-shrink-0" />
                    <span className="text-sm font-medium text-white truncate">{game}</span>
                  </div>
                  <div className="flex items-center gap-3 flex-shrink-0">
                    <span className="text-xs text-[#BDD0E2]">{data.tables} Table{data.tables !== 1 ? 's' : ''}</span>
                    <span className="text-sm font-bold text-[#F2F7FF]">
                      {data.players} <span className="text-[#BDD0E2] font-normal text-xs">Players</span>
                    </span>
                    {data.waiting > 0 && (
                      <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30">
                        {data.waiting} Waiting
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tournament Tables Breakdown */}
        {Object.keys(tournamentGameGroups).length > 0 && (
          <div className="px-4 py-2">
            <h3 className="text-xs font-semibold text-[#F2F7FF] uppercase tracking-wider mb-2">
              Tournament Tables ({tournamentTables.length})
            </h3>
            <div className="space-y-1.5">
              {Object.entries(tournamentGameGroups).map(([game, data]) => (
                <div key={game} className="bg-[#0A1829] rounded-xl border border-[#1054AE]/20 px-4 py-3 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-2 h-2 rounded-full bg-[#1054AE] animate-pulse" />
                    <span className="text-sm font-medium text-white">{game}</span>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="text-xs text-[#BDD0E2]">{data.tables} Table{data.tables !== 1 ? 's' : ''}</span>
                    <span className="text-sm font-bold text-[#F2F7FF]">
                      {data.players} <span className="text-[#BDD0E2] font-normal text-xs">Players</span>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Live Table Grid */}
        <div className="px-4 py-2">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider">Table Floor</h3>
            <button
              type="button"
              onClick={() => fetchData()}
              className="flex min-h-11 items-center gap-1 text-xs text-[#F2F7FF] active:text-[#0A4AA8]"
            >
              <RefreshCw className="w-3 h-3" /> Refresh
            </button>
          </div>

          {sortedTables.length > 0 ? (
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
              {sortedTables.map(table => {
                const isActive = table.status === 'in_use';
                const activeGame = getActiveGame(table);
                const players = Math.max(activeGame?.current_players || 0, table.current_players || 0, table.seated_count || 0);
                const maxSeats = table.max_seats || 9;
                const fillPct = maxSeats > 0 ? Math.min(100, Math.round((players / maxSeats) * 100)) : 0;
                const game = String(table.game_type || activeGame?.game_type || '').toUpperCase();
                const stakes = table.stakes || activeGame?.stakes || '';
                const isTournament = (table.mode || table.table_purpose) === 'tournament';

                return (
                  <SatinButton variant={isActive ? 'primary' : 'secondary'}
                    key={table.id || table.table_number}
                    type="button"
                    onClick={() => router.push(`/commander/table/${table.id || table.table_number}`)}
                    className={`rounded-xl border p-3 text-center active:scale-[0.97] transition-transform relative ${
                      isActive
                        ? isTournament
                          ? 'border-[#1054AE]/40'
                          : 'border-[#1054AE]/40'
                        : 'border-[#445E77]/50 opacity-70'
                    }`}
                  >
                    <div
                      className={`cmd-status-chip absolute top-1 right-1 text-[10px] font-bold px-1.5 py-0.5 rounded-md ${
                        isTournament
                          ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30'
                          : 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30'
                      }`}
                    >
                      {isTournament ? 'T' : 'C'}
                    </div>
                    <div className="text-lg font-bold text-white">T{table.table_number}</div>
                    {isActive ? (
                      <>
                        <div
                          className={`text-xl font-black ${
                            fillPct >= 90 ? 'text-[#EF4444]' : fillPct >= 60 ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'
                          }`}
                        >
                          {players}/{maxSeats}
                        </div>
                        {game && <div className="text-[11px] text-[#BDD0E2] truncate mt-0.5">{game}</div>}
                        {stakes && (
                          <div className={`text-xs font-medium ${isTournament ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                            {stakes}
                          </div>
                        )}
                        <div className="mt-1.5 h-1 bg-[#132A42] rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              fillPct >= 90 ? 'bg-[#EF4444]' : fillPct >= 60 ? 'bg-[#1054AE]' : 'bg-[#0C55C0]'
                            }`}
                            style={{ width: `${fillPct}%` }}
                          />
                        </div>
                      </>
                    ) : (
                      <div className="text-xs text-[#93A9C0] mt-1">
                        {table.status === 'maintenance'
                          ? 'Maintenance'
                          : table.status === 'reserved'
                            ? 'Reserved'
                            : 'Available'}
                      </div>
                    )}
                  </SatinButton>
                );
              })}
            </div>
          ) : (
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-8 text-center">
              <LayoutGrid className="w-10 h-10 text-[#7F97B0] mx-auto mb-2" />
              <p className="text-[#BDD0E2] text-sm">No Tables Configured</p>
              <SatinButton variant="primary"
                type="button"
                onClick={() => router.push('/commander/tables')}
                className="mt-3 px-4 py-2 rounded-lg text-white text-sm font-medium active:bg-[#0A4AA8]"
              >
                Set Up Tables
              </SatinButton>
            </div>
          )}
        </div>

        {/* Quick Actions */}
        <div className="px-4 py-3">
          <h3 className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Quick Actions</h3>
          <div className="grid grid-cols-2 gap-2">
            <QuickAction icon={Play} label="Open Cash Game" desc="Launch Table & Call Waitlist" path="/commander/open-game" router={router} />
            <QuickAction icon={LayoutGrid} label="Manage Tables" desc="Add, Edit, Close Tables" path="/commander/tables" router={router} />
            <QuickAction icon={ArrowRightLeft} label="Must-Move" desc="Move Players Between Games" path="/commander/must-move" router={router} />
            <QuickAction icon={Users} label="Waitlists" desc="Manage Game Waitlists" path="/commander/waitlist/desk" router={router} />
            <QuickAction icon={Bell} label="Floor Calls" desc="Respond To Active Calls" path="/commander/floor-calls" router={router} />
            <QuickAction icon={Settings} label="Game Types" desc="Stakes, Buy-Ins & Rake" path="/commander/game-types" router={router} />
          </div>
        </div>

        {/* Capacity Alert */}
        {occupancyPct >= 80 && roomOpen && (
          <div className="px-4 pb-6">
            <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl px-4 py-3 flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
              <div>
                <p className="text-sm font-medium text-[#F2F7FF]">High Occupancy</p>
                <p className="text-xs text-[#BDD0E2]">{occupancyPct}% Of Seats Filled - Consider Opening More Tables</p>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* End-Of-Night Closeout Modal */}
      {showCloseoutModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4" onClick={() => setShowCloseoutModal(false)}>
          <div
            role="dialog"
            aria-modal="true"
            className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md p-5 space-y-4"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <PowerOff className="w-5 h-5 text-[#EF4444]" />
                <h3 className="text-lg font-bold text-white">End-Of-Night Room Closeout</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCloseoutModal(false)}
                aria-label="Close Closeout Dialog"
                className="p-1.5 rounded-lg hover:bg-[#132A42] text-[#BDD0E2]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-[#132A42]/60 border border-[#445E77] rounded-xl p-3.5 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-[#BDD0E2]">Active Cash Tables</span>
                <span className="font-bold text-white">{cashTables.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#BDD0E2]">Active Tournament Tables</span>
                <span className="font-bold text-[#F2F7FF]">{tournamentTables.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#BDD0E2]">Seated Players</span>
                <span className="font-bold text-white">{totalSeated}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#BDD0E2]">Waiting Players</span>
                <span className="font-bold text-[#F2F7FF]">{waitlist.length}</span>
              </div>
            </div>

            <div className="space-y-2">
              <SatinButton variant="primary"
                type="button"
                disabled={toggling || closingNight}
                onClick={async () => {
                  await updateRoomOpenState(false);
                  setShowCloseoutModal(false);
                }}
                className="w-full py-3 min-h-[44px] rounded-xl text-white text-sm font-semibold active:bg-[#0A4AA8] disabled:opacity-50"
              >
                Close Room Only (Stop New Signups)
              </SatinButton>
              {cashTables.length > 0 && (
                <SatinButton variant="danger"
                  type="button"
                  disabled={toggling || closingNight}
                  onClick={handleCloseAllCashAndRoom}
                  className="w-full py-3 min-h-[44px] rounded-xl text-white text-sm font-semibold active:bg-[#EF4444]/80 disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {closingNight && <Loader2 className="w-4 h-4 animate-spin" />}
                  Close All Cash Tables & Close Room
                </SatinButton>
              )}
              <SatinButton variant="secondary"
                type="button"
                onClick={() => setShowCloseoutModal(false)}
                className="w-full py-3 min-h-[44px] rounded-xl text-[#BDD0E2] text-sm font-semibold"
              >
                Cancel
              </SatinButton>
            </div>
          </div>
        </div>
      )}

      {/* Fixed Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 max-w-sm border ${
            toast.type === 'success'
              ? 'bg-[#0A1829] border-[#1054AE] text-[#F2F7FF]'
              : 'bg-[#0A1829] border-[#EF4444] text-[#EF4444]'
          }`}
        >
          {toast.type === 'success'
            ? <Check className="w-4 h-4 flex-shrink-0" />
            : <AlertTriangle className="w-4 h-4 flex-shrink-0" />}
          <span className="text-xs font-semibold text-[#F2F7FF] flex-1">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            className="p-1 rounded hover:bg-[#132A42] text-[#BDD0E2]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {showOpenRoomWizard && (
        <OpenRoomWizardModal
          venueId={venueId}
          onClose={() => setShowOpenRoomWizard(false)}
          onOpened={() => {
            setDismissedMismatchBanner(false);
            fetchData();
          }}
        />
      )}

      </CobaltWorkspace>
    </CommanderLayout>
  );
}

function StatCard({ value, label, icon: Icon, color }) {
  return (
    <CommanderMetricCard
      label={label} value={value}
      className="p-2.5 text-lg"
      header={<Icon className="w-4 h-4 mx-auto mb-1" style={{ color }} />}
    />
  );
}

function QuickAction({ icon: Icon, label, desc, path, router }) {
  return (
    <SatinButton variant="secondary"
      type="button"
      onClick={() => router.push(path)}
      className="rounded-xl border border-[#445E77] p-3.5 flex items-start gap-3 active:bg-[#132A42] text-left"
    >
      <div className="w-9 h-9 rounded-lg bg-[#0C55C0]/15 flex items-center justify-center flex-shrink-0 mt-0.5">
        <Icon className="w-4 h-4 text-[#F2F7FF]" />
      </div>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-white">{label}</p>
        <p className="text-xs text-[#BDD0E2]">{desc}</p>
      </div>
    </SatinButton>
  );
}
