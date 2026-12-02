/**
 * Commander Table Management Page
 * Oval poker table visualization with real-time seat data
 * Staff actions: start/close game, set status, add/delete tables, direct seat actions
 * UI: #SMARTERDESIGN navy + Club Arena Ocean Suite felt, Inter font
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import { Plus, Trash2, Table2, Users, Loader2, Play, Square, X, ExternalLink, Bell, Search } from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import Pagination from '../../src/components/commander/shared/Pagination';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClientNow from '../../src/hooks/useClientNow';
import ClubArenaTableFelt, { clubArenaRoomStyle, clubArenaDealerPuckStyle, seatScale, seatClass, SEAT_BOX_CLASS, SEAT_BOX_STYLE } from '../../src/components/commander/shared/ClubArenaTable';
import { apiData, asArray } from '../../src/lib/commander/apiShape';

const SeatActionDrawer = dynamic(() => import('../../src/components/commander/tables/SeatActionDrawer'), { ssr: false });

// Seat badges scale with the seat box; 1050px is its width on a 1280px desktop.
const sp = seatScale(1050);

const STATUS_COLORS = {
  available: { bg: 'rgba(49,162,76,0.15)', border: '#31A24C', text: '#31A24C', label: 'Available' },
  in_use: { bg: 'rgba(25, 129, 236,0.15)', border: '#1981EC', text: '#1981EC', label: 'In Use' },
  reserved: { bg: 'rgba(34, 211, 238,0.15)', border: '#22D3EE', text: '#22D3EE', label: 'Reserved' },
  maintenance: { bg: 'rgba(239,68,68,0.15)', border: '#EF4444', text: '#EF4444', label: 'Maintenance' },
};

const PURPOSE_COLORS = {
  cash_game: { bg: 'rgba(49,162,76,0.15)', border: '#31A24C', text: '#31A24C', label: 'Cash Game' },
  tournament: { bg: 'rgba(34, 211, 238,0.15)', border: '#22D3EE', text: '#22D3EE', label: 'Tournament' },
};

const DEFAULT_GAME_TYPES = ['NLH', 'PLO', 'PLO5', 'Mixed', 'Limit', 'Stud', 'Razz'];
const DEFAULT_STAKES = ['$1/$2', '$1/$3', '$2/$5', '$5/$10', '$10/$20', '$25/$50'];

function extractApiError(json, fallback = 'Action Failed. Please Try Again.') {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

// Arc-length parameterized ellipse for equal visual spacing of seats
function computeSeatPositions(maxSeats) {
  const rx = 47, ry = 22, cxE = 50, cyE = 50;
  const STEPS = 360;
  const startAngle = Math.PI / 2;
  const cumArc = [0];
  for (let i = 1; i <= STEPS; i++) {
    const t0 = startAngle + ((i - 1) / STEPS) * 2 * Math.PI;
    const t1 = startAngle + (i / STEPS) * 2 * Math.PI;
    const dx = rx * (Math.cos(t1) - Math.cos(t0));
    const dy = ry * (Math.sin(t1) - Math.sin(t0));
    cumArc.push(cumArc[i - 1] + Math.sqrt(dx * dx + dy * dy));
  }
  const totalArc = cumArc[STEPS];
  const totalSlots = maxSeats + 1; // +1 for dealer
  const allPos = [];
  for (let p = 0; p < totalSlots; p++) {
    const target = (p / totalSlots) * totalArc;
    let idx = 1;
    while (idx <= STEPS && cumArc[idx] < target) idx++;
    const angle = startAngle + (idx / STEPS) * 2 * Math.PI;
    allPos.push({
      top: `${cyE + ry * Math.sin(angle)}%`,
      left: `${cxE + rx * Math.cos(angle)}%`,
    });
  }
  const dealerPos = allPos[0];
  const seatPositions = allPos.slice(1);
  seatPositions.forEach((p) => { const t = parseFloat(p.top); if (t < 30) p.top = '30%'; });
  return { dealerPos, seatPositions };
}

export default function CommanderTablesPage() {
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-tables'); }, []);
  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venue, setVenue] = useState(null);
  const [tables, setTables] = useState([]);
  const [games, setGames] = useState([]);
  const [sessions, setSessions] = useState({}); // keyed by table_number
  const [dealerMap, setDealerMap] = useState({}); // table_number -> dealer_name
  const [floorCallMap, setFloorCallMap] = useState({}); // table_number -> active calls count
  const [venueGameTypes, setVenueGameTypes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [selectedTableId, setSelectedTableId] = useState(null);
  const [seatDrawer, setSeatDrawer] = useState(null); // { tableId, seatNumber }
  const [showAddModal, setShowAddModal] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'live' | 'idle' | 'tournament' | 'maintenance'
  const [searchQuery, setSearchQuery] = useState('');
  const [toast, setToast] = useState(null);

  const fetchedAtRef = useRef(0);
  const [nowMs] = useClientNow({ asNumber: true, intervalMs: 10000 });

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Start Game state
  const [showStartGame, setShowStartGame] = useState(false);
  const [newGameType, setNewGameType] = useState('NLH');
  const [newStakes, setNewStakes] = useState('$1/$2');
  const [newMaxPlayers, setNewMaxPlayers] = useState(9);

  // Check staff session (never return Promise from useEffect)
  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const staffData = JSON.parse(storedStaff);
      if (!staffData.venue_id) {
        router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(staffData);
      setVenueId(staffData.venue_id);
      if (staffData.venue_name) setVenue({ id: staffData.venue_id, name: staffData.venue_name });
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  // Load venue configured game types (non-blocking)
  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    commanderFetch('/api/commander/game-types', { signal: controller.signal })
      .then((r) => r.json().catch(() => ({})))
      .then((json) => {
        const list = Array.isArray(json?.data) ? json.data : [];
        if (list.length > 0) setVenueGameTypes(list);
      })
      .catch(() => { /* fallback to defaults */ });
    return () => controller.abort();
  }, [venueId]);

  // Fetch tables + games + batched sessions + rotations + floor calls
  const fetchTables = useCallback(async (signal) => {
    if (!venueId) return;
    const sigOpt = signal instanceof AbortSignal ? { signal } : {};

    let tablesArr = [];
    try {
      const tablesRes = await commanderFetch(`/api/commander/tables?venue_id=${venueId}`, sigOpt);
      const tablesData = await tablesRes.json().catch(() => ({}));
      if (!tablesRes.ok || tablesData.success === false) {
        throw new Error(extractApiError(tablesData, `Tables Fetch Failed (${tablesRes.status})`));
      }
      tablesArr = Array.isArray(tablesData.data)
        ? tablesData.data
        : Array.isArray(tablesData.data?.tables) ? apiData(tablesData).tables : [];
      setTables(tablesArr);
      setLoadError(null);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('Failed to fetch tables:', err);
        setLoadError('Failed To Load Tables. Tap To Retry.');
      }
    }

    try {
      const gamesRes = await commanderFetch(`/api/commander/games/venue/${venueId}`, sigOpt);
      const gamesData = await gamesRes.json().catch(() => ({}));
      if (gamesRes.ok && gamesData.success !== false) {
        const gamesArr = Array.isArray(gamesData.data?.games)
          ? apiData(gamesData).games
          : Array.isArray(gamesData.data) ? gamesData.data : [];
        setGames(gamesArr);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') console.warn('Failed to fetch games:', err);
    }

    // Batched sessions fetch (eliminates N+1 HTTP storm)
    try {
      const activeNums = tablesArr
        .filter((t) => t.status === 'in_use')
        .map((t) => t.table_number ?? t.number)
        .filter((n) => n !== undefined && n !== null);
      if (activeNums.length > 0) {
        const batchJson = await commanderFetchJSON(
          `/api/commander/dealer/sessions-batch?tables=${activeNums.join(',')}&venue_id=${venueId}`,
          sigOpt
        );
        if (batchJson?.success && batchJson.data && typeof batchJson.data === 'object') {
          fetchedAtRef.current = Date.now();
          setSessions(batchJson.data);
        }
      } else {
        setSessions({});
      }
    } catch (e) {
      if (e?.name !== 'AbortError') console.warn('[tables.js] sessions-batch:', e);
    }

    setLoading(false);

    // Active dealer rotations + active floor calls in parallel
    try {
      const [rotRes, fcRes] = await Promise.all([
        commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}`, sigOpt)
          .then((r) => r.json().catch(() => ({})))
          .catch(() => ({})),
        commanderFetch(`/api/commander/floor-calls?venue_id=${venueId}`, sigOpt)
          .then((r) => r.json().catch(() => ({})))
          .catch(() => ({})),
      ]);

      if (rotRes?.success) {
        const rots = rotRes.data?.rotations || rotRes.data || [];
        const map = {};
        (Array.isArray(rots) ? rots : []).forEach((r) => {
          if (r.table_number && !r.ended_at) {
            map[r.table_number] = r.dealer_name || r.commander_dealers?.name || 'Dealer';
          }
        });
        setDealerMap(map);
      }

      if (fcRes?.success) {
        const fcList = asArray(fcRes?.data);
        const fcMap = {};
        fcList.forEach((c) => {
          if (c.table_number && ['pending', 'acknowledged', 'en_route'].includes(c.status)) {
            fcMap[c.table_number] = (fcMap[c.table_number] || 0) + 1;
          }
        });
        setFloorCallMap(fcMap);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') console.warn('Failed to fetch rotations/floor calls:', err);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchTables(controller.signal);
    return () => controller.abort();
  }, [venueId, fetchTables]);

  // Fallback polling (pass no arguments so AbortSignal guard stays clean)
  useEffect(() => {
    if (!venueId) return;
    const interval = setInterval(() => fetchTables(), 30000);
    return () => clearInterval(interval);
  }, [venueId, fetchTables]);

  // Cross-tab + cross-device real-time sync (wrapped so entity string never becomes AbortSignal)
  useCommanderSync(venueId, () => fetchTables(), { entities: ['tables', 'games', 'dealers', 'floor_calls'] });

  const getGameForTable = useCallback((table) => {
    if (Array.isArray(table.commander_games) && table.commander_games.length > 0) {
      return table.commander_games.find((g) => g.status !== 'closed') || null;
    }
    return games.find((g) => g.table_id === table.id && g.status !== 'closed') || null;
  }, [games]);

  const gameTypeOptions = useMemo(() => {
    if (venueGameTypes.length === 0) return DEFAULT_GAME_TYPES;
    const codes = [...new Set(venueGameTypes.map((gt) => String(gt.short_code || gt.name || '').toUpperCase()).filter(Boolean))];
    return codes.length > 0 ? codes : DEFAULT_GAME_TYPES;
  }, [venueGameTypes]);

  const stakesOptions = useMemo(() => {
    if (venueGameTypes.length === 0) return DEFAULT_STAKES;
    const stakes = [...new Set(venueGameTypes.map((gt) => gt.stakes).filter(Boolean))];
    return stakes.length > 0 ? stakes : DEFAULT_STAKES;
  }, [venueGameTypes]);

  const selectedTable = tables.find((t) => t.id === selectedTableId) || null;
  const selectedGame = selectedTable ? getGameForTable(selectedTable) : null;

  const nextTableNumber = useMemo(() => {
    if (!tables.length) return 1;
    return Math.max(0, ...tables.map((t) => Number(t.table_number) || 0)) + 1;
  }, [tables]);

  // ── ACTIONS ──
  const handleStartGame = async () => {
    if (!selectedTable) return;
    setActionLoading(true);
    try {
      const res = await commanderFetch('/api/commander/games', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          table_id: selectedTable.id,
          game_type: newGameType,
          stakes: newStakes,
          max_players: newMaxPlayers,
          status: 'waiting',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        setToast({ type: 'error', text: extractApiError(data, 'Failed To Start Game') });
        return;
      }

      const patchRes = await commanderFetch(`/api/commander/tables/${selectedTable.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'in_use',
          game_type: newGameType,
          stakes: newStakes,
          mode: 'cash',
          table_purpose: 'cash_game',
        }),
      });
      const patchData = await patchRes.json().catch(() => ({}));
      if (!patchRes.ok || patchData.success === false) {
        setToast({ type: 'error', text: extractApiError(patchData, 'Game Started But Failed To Update Table') });
        await fetchTables();
        return;
      }

      setShowStartGame(false);
      setToast({ type: 'success', text: `Started ${newGameType} ${newStakes} On Table ${selectedTable.table_number}` });
      await fetchTables();
      broadcastChange('games');
      broadcastChange('tables');
      busEmit.celebration('confetti');
    } catch (err) {
      console.warn('Start game error:', err);
      setToast({ type: 'error', text: 'Action Failed: Start Game. Please Try Again.' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleCloseGame = async (gameId) => {
    requestConfirm('Close This Game? Players Will Be Unseated.', async () => {
      setActionLoading(true);
      try {
        const res1 = await commanderFetch(`/api/commander/games/${gameId}`, { method: 'DELETE' });
        const json1 = await res1.json().catch(() => ({}));
        if (!res1.ok || json1.success === false) {
          setToast({ type: 'error', text: extractApiError(json1, 'Failed To Close Game') });
          return;
        }
        if (selectedTable) {
          const res2 = await commanderFetch(`/api/commander/tables/${selectedTable.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'available', game_type: null, stakes: null, mode: 'inactive' }),
          });
          const json2 = await res2.json().catch(() => ({}));
          if (!res2.ok || json2.success === false) {
            setToast({ type: 'error', text: extractApiError(json2, 'Failed To Update Table Status') });
            await fetchTables();
            return;
          }
        }
        setToast({ type: 'success', text: 'Game Closed Successfully' });
        await fetchTables();
        broadcastChange('games');
        broadcastChange('tables');
      } catch (err) {
        console.warn('Close game error:', err);
        setToast({ type: 'error', text: 'Action Failed: Close Game. Please Try Again.' });
      } finally {
        setActionLoading(false);
      }
    }, { confirmLabel: 'Close Game', variant: 'danger' });
  };

  const handleSetStatus = async (status) => {
    if (!selectedTable) return;
    setActionLoading(true);
    try {
      const updates = { status };
      if (status === 'available') {
        updates.game_type = null;
        updates.stakes = null;
      }
      const res = await commanderFetch(`/api/commander/tables/${selectedTable.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        setToast({ type: 'error', text: extractApiError(json, 'Failed To Update Table Status') });
        return;
      }
      setToast({ type: 'success', text: `Table ${selectedTable.table_number} Updated` });
      await fetchTables();
      broadcastChange('tables');
    } catch (err) {
      console.warn('Set status error:', err);
      setToast({ type: 'error', text: 'Action Failed: Set Status. Please Try Again.' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleDeleteTable = async () => {
    if (!selectedTable) return;
    requestConfirm(`Delete Table ${selectedTable.table_number}? This Cannot Be Undone.`, async () => {
      setActionLoading(true);
      try {
        const res = await commanderFetch(`/api/commander/tables/${selectedTable.id}`, { method: 'DELETE' });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json.success === false) {
          setToast({ type: 'error', text: extractApiError(json, 'Failed To Delete Table') });
          return;
        }
        setSelectedTableId(null);
        setToast({ type: 'success', text: `Deleted Table ${selectedTable.table_number}` });
        await fetchTables();
        broadcastChange('tables');
      } catch (err) {
        console.warn('Delete table error:', err);
        setToast({ type: 'error', text: 'Action Failed: Delete Table. Please Try Again.' });
      } finally {
        setActionLoading(false);
      }
    }, { confirmLabel: 'Delete Table', variant: 'danger' });
  };

  // Single or bulk table creation in one request
  const handleAddTables = async (payload) => {
    setActionLoading(true);
    try {
      const body = Array.isArray(payload)
        ? { venue_id: venueId, tables: payload }
        : { ...payload, venue_id: venueId };
      const res = await commanderFetch('/api/commander/tables', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        setToast({ type: 'error', text: extractApiError(data, 'Failed To Add Table') });
        return false;
      }
      setShowAddModal(false);
      const count = Array.isArray(payload) ? (data.data?.created ?? payload.length) : 1;
      setToast({ type: 'success', text: count > 1 ? `Added ${count} Tables` : `Added Table ${payload.table_number}` });
      await fetchTables();
      broadcastChange('tables');
      return true;
    } catch (err) {
      console.warn('Add table error:', err);
      setToast({ type: 'error', text: 'Action Failed: Add Table. Please Try Again.' });
      return false;
    } finally {
      setActionLoading(false);
    }
  };

  const handleSetPurpose = async (purpose) => {
    if (!selectedTable) return;
    setActionLoading(true);
    try {
      const mode = purpose === 'tournament' ? 'tournament' : 'cash';
      const res = await commanderFetch(`/api/commander/tables/${selectedTable.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table_purpose: purpose, mode }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        setToast({ type: 'error', text: extractApiError(json, 'Failed To Switch Table Mode') });
        return;
      }
      setToast({ type: 'success', text: `Table ${selectedTable.table_number} Set To ${purpose === 'tournament' ? 'Tournament' : 'Cash Game'}` });
      await fetchTables();
      broadcastChange('tables');
    } catch (err) {
      console.warn('Set purpose error:', err);
      setToast({ type: 'error', text: 'Action Failed: Set Purpose. Please Try Again.' });
    } finally {
      setActionLoading(false);
    }
  };

  useEffect(() => {
    if (selectedTableId) {
      const updated = tables.find((t) => t.id === selectedTableId);
      if (!updated) setSelectedTableId(null);
    }
  }, [tables, selectedTableId]);

  const allActiveCount = useMemo(() => tables.filter((t) => Boolean(getGameForTable(t))).length, [tables, getGameForTable]);

  // Filter & search tables before pagination
  const filteredTables = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tables.filter((t) => {
      const g = getGameForTable(t);
      const mode = t.mode || t.table_purpose || 'cash';
      if (filterMode === 'live' && !g) return false;
      if (filterMode === 'idle' && g) return false;
      if (filterMode === 'tournament' && mode !== 'tournament') return false;
      if (filterMode === 'maintenance' && t.status !== 'maintenance') return false;
      if (!q) return true;
      const tNum = String(t.table_number ?? '');
      const tName = String(t.table_name || '').toLowerCase();
      const gLabel = `${g?.game_type || t.game_type || ''} ${g?.stakes || t.stakes || ''}`.toLowerCase();
      const seatNames = (sessions[t.table_number] || []).map((s) => String(s.player_name || '').toLowerCase()).join(' ');
      return tNum.includes(q) || `table ${tNum}`.includes(q) || tName.includes(q) || gLabel.includes(q) || seatNames.includes(q);
    });
  }, [tables, filterMode, searchQuery, getGameForTable, sessions]);

  const ITEMS_PER_PAGE = 24;
  useEffect(() => {
    const totalPages = Math.ceil(filteredTables.length / ITEMS_PER_PAGE);
    if (page > totalPages && totalPages > 0) setPage(totalPages);
  }, [filteredTables.length, page]);

  if (!staff || loading) {
    if (loadError) {
      return (
        <div style={{ minHeight: '100vh', background: '#040D18', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, color: '#fff' }}>
          <span style={{ fontSize: 16 }}>{loadError}</span>
          <button onClick={() => { setLoadError(null); fetchTables(); }} style={{ padding: '8px 20px', minHeight: 44, background: '#1981EC', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' }}>Retry</button>
        </div>
      );
    }
    return (
      <div className="cmd-page flex items-center justify-center" style={{ minHeight: '100vh', background: '#040D18' }}>
        <Loader2 className="w-8 h-8 animate-spin text-[#86DAFF]" />
      </div>
    );
  }

  const paginatedTables = filteredTables.slice((page - 1) * ITEMS_PER_PAGE, page * ITEMS_PER_PAGE);
  const activeTables = paginatedTables.filter((t) => getGameForTable(t));
  const idleTables = paginatedTables.filter((t) => !getGameForTable(t));

  // Resolve active drawer props
  const drawerTable = seatDrawer ? tables.find((t) => t.id === seatDrawer.tableId) || null : null;
  const drawerGame = drawerTable ? getGameForTable(drawerTable) : null;
  const drawerSessions = drawerTable ? (sessions[drawerTable.table_number] || []) : [];
  const drawerHeldMap = (drawerTable?.features && typeof drawerTable.features.held_seats === 'object' && drawerTable.features.held_seats) || {};
  const drawerSeatSession = seatDrawer && drawerTable
    ? (drawerSessions.find((s) => Number(s.seat_number) === Number(seatDrawer.seatNumber))
      || (drawerTable.seats || []).find((s) => Number(s.seat_number) === Number(seatDrawer.seatNumber) && s.status === 'occupied')
      || null)
    : null;
  const drawerOccupiedNums = drawerTable
    ? [...new Set([
      ...drawerSessions.map((s) => Number(s.seat_number)),
      ...(drawerTable.seats || []).filter((s) => s.status === 'occupied').map((s) => Number(s.seat_number)),
    ].filter(Boolean))]
    : [];

  return (
    <CommanderLayout title={`Table Management | ${venue?.name || 'Commander'}`} backHref="/commander/dashboard?card=floor">
      <>
        <SEOHead title="Commander - Tables & Floor" description="Club Commander Poker Room Management Tool." noindex={true} />
        <div className="cmd-page" style={{ minHeight: '100vh', background: '#040D18', fontFamily: 'Inter, sans-serif' }}>

          {/* Header */}
          <PageBar
            title="Tables And Floor"
            summary="Every Table In The Room With Its Game, Seats And Status. Tap Any Seat On An Oval To Seat From Waitlist, Move, Pause, Add Time, Hold Or Unseat. Add Table Creates One Or Many Tables."
            status={`${venue?.name ? `${venue.name} - ` : ''}${tables.length} Tables (${allActiveCount} Active)`}
            style={{ position: 'sticky', top: 0, zIndex: 50, padding: '6px 16px', borderBottom: '1px solid #2A4560', background: '#0A1829' }}
          >
            <button
              onClick={() => setShowAddModal(true)}
              style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '0 16px', minHeight: 44, background: '#1981EC', color: '#fff', fontWeight: 600, fontSize: '14px', borderRadius: '8px', border: 'none', cursor: 'pointer' }}
            >
              <Plus size={16} /> Add Table
            </button>
          </PageBar>

          <main style={{ maxWidth: '1400px', margin: '0 auto', padding: '16px' }}>

            {/* Filter & Search Bar */}
            {tables.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {[
                    { key: 'all', label: 'All' },
                    { key: 'live', label: `Live (${allActiveCount})` },
                    { key: 'idle', label: `Idle (${tables.length - allActiveCount})` },
                    { key: 'tournament', label: 'Tournament' },
                    { key: 'maintenance', label: 'Maintenance' },
                  ].map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => { setFilterMode(f.key); setPage(1); }}
                      style={{
                        minHeight: 40, padding: '0 14px', borderRadius: 8,
                        background: filterMode === f.key ? '#0C55C0' : '#0A1829',
                        color: filterMode === f.key ? '#fff' : '#BDD0E2',
                        border: `1px solid ${filterMode === f.key ? '#1981EC' : '#2A4560'}`,
                        fontSize: 12, fontWeight: 700, cursor: 'pointer',
                      }}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <div style={{ position: 'relative', minWidth: 220, flex: '0 1 280px' }}>
                  <Search size={15} color="#9FB3C8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => { setSearchQuery(e.target.value); setPage(1); }}
                    placeholder="Search Table, Game, Or Player"
                    aria-label="Search Table, Game, Or Player"
                    style={{
                      width: '100%', minHeight: 40, padding: '0 12px 0 36px',
                      background: '#0A1829', border: '1px solid #2A4560', borderRadius: 8,
                      color: '#F2F7FF', fontSize: 13, outline: 'none',
                    }}
                  />
                </div>
              </div>
            )}

            {tables.length === 0 ? (
              <div style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: '12px', padding: '48px', textAlign: 'center' }}>
                <Table2 size={48} color="#2A4560" style={{ margin: '0 auto 16px' }} />
                <h2 style={{ fontSize: '18px', fontWeight: 600, color: '#fff', marginBottom: '8px' }}>No Tables Yet</h2>
                <p style={{ color: '#BDD0E2', marginBottom: '16px' }}>Add Tables To Start Managing Your Poker Room</p>
                <button
                  onClick={() => setShowAddModal(true)}
                  style={{ padding: '10px 24px', minHeight: 44, background: '#1981EC', color: '#fff', fontWeight: 600, borderRadius: '8px', border: 'none', cursor: 'pointer' }}
                >
                  Add First Table
                </button>
              </div>
            ) : filteredTables.length === 0 ? (
              <div style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: 12, padding: 32, textAlign: 'center', color: '#BDD0E2' }}>
                No Tables Match This Filter
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>

                {/* ═══ ACTIVE TABLES - Oval Visualization ═══ */}
                {activeTables.length > 0 && (
                  <div>
                    <h2 style={{ color: '#86DAFF', fontSize: 14, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
                      Live Tables ({activeTables.length})
                    </h2>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                      {activeTables.map((table) => {
                        const game = getGameForTable(table);
                        if (!game) return null;
                        const maxSeats = table.max_seats || game.max_players || 9;
                        const tNum = table.table_number;
                        const tableSessions = sessions[tNum] || [];
                        const heldSeats = (table.features && typeof table.features.held_seats === 'object' && table.features.held_seats) || {};
                        const activeCallCount = floorCallMap[tNum] || 0;
                        const isSelected = selectedTableId === table.id;
                        const isTournamentTable = (table.mode || table.table_purpose) === 'tournament';

                        // Build seat array - merge sessions, table_seats, then fill with anonymous badges
                        const seatArr = Array.from({ length: maxSeats }, (_, i) => {
                          const seatNum = i + 1;
                          const session = tableSessions.find((s) => Number(s.seat_number) === seatNum);
                          if (session) return { number: seatNum, taken: session, held: null };
                          const tableSeat = (table.seats || []).find((s) => Number(s.seat_number) === seatNum && s.status === 'occupied');
                          if (tableSeat) return { number: seatNum, taken: { player_name: tableSeat.player_name, seat_number: seatNum, started_at: tableSeat.seated_at }, held: null };
                          return { number: seatNum, taken: null, held: heldSeats[String(seatNum)] || null };
                        });

                        const gamePlayers = game?.current_players || 0;
                        const actuallySeated = seatArr.filter((s) => s.taken).length;
                        if (gamePlayers > actuallySeated) {
                          let toFill = gamePlayers - actuallySeated;
                          let pNum = 1;
                          for (let i = 0; i < seatArr.length && toFill > 0; i++) {
                            if (!seatArr[i].taken) {
                              seatArr[i].taken = { player_name: `P${pNum}`, seat_number: seatArr[i].number, _anonymous: true };
                              pNum++;
                              toFill--;
                            }
                          }
                        }
                        const occupiedCount = seatArr.filter((s) => s.taken).length;
                        const { dealerPos, seatPositions } = computeSeatPositions(maxSeats);
                        const deltaSec = nowMs && fetchedAtRef.current ? Math.max(0, Math.floor((nowMs - fetchedAtRef.current) / 1000)) : 0;

                        return (
                          <div key={table.id}>
                            <div
                              style={{
                                background: '#0A1829', borderRadius: 16,
                                border: `2px solid ${activeCallCount > 0 ? '#EF4444' : isSelected ? '#1981EC' : '#2A4560'}`,
                                overflow: 'hidden', cursor: 'pointer',
                                transition: 'border-color 0.2s',
                              }}
                              onClick={() => { setSelectedTableId(isSelected ? null : table.id); setShowStartGame(false); }}
                            >
                              <div style={{
                                padding: '12px 16px',
                                background: game.status === 'running'
                                  ? 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)'
                                  : 'linear-gradient(135deg, #1981EC 0%, #0C55C0 100%)',
                                color: '#fff',
                              }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                  <div>
                                    <div style={{ fontSize: 16, fontWeight: 800 }}>
                                      {(game.game_type || table.game_type || 'NLH').toUpperCase()} {game.stakes || table.stakes || ''}
                                    </div>
                                    <div style={{ fontSize: 13, opacity: 0.92 }}>
                                      Table {tNum}{table.table_name ? ` · ${table.table_name}` : ''} · {maxSeats}-Max
                                    </div>
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    {activeCallCount > 0 && (
                                      <span style={{
                                        padding: '4px 10px', borderRadius: 20, fontSize: 11, fontWeight: 800,
                                        background: '#EF4444', color: '#fff',
                                        display: 'flex', alignItems: 'center', gap: 4,
                                      }}>
                                        <Bell size={12} /> Floor Call ({activeCallCount})
                                      </span>
                                    )}
                                    <span style={{
                                      padding: '4px 10px', borderRadius: 20, fontSize: 11, fontWeight: 700,
                                      background: 'rgba(255,255,255,0.2)', textTransform: 'uppercase',
                                      display: 'flex', alignItems: 'center', gap: 4,
                                    }}>
                                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#fff' }} />
                                      {game.status === 'running' ? 'RUNNING' : game.status?.toUpperCase() || 'ACTIVE'}
                                    </span>
                                    <span style={{ fontSize: 13, fontWeight: 600 }}>{occupiedCount}/{maxSeats} Seated</span>
                                  </div>
                                </div>
                              </div>

                              {/* ── Oval Table Visualization (cropped viewport) ── */}
                              <div style={clubArenaRoomStyle({ position: 'relative', width: '100%', paddingBottom: '64%', overflow: 'hidden' })}>
                                <div className={SEAT_BOX_CLASS} style={{ ...SEAT_BOX_STYLE, position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: '1 / 1', marginTop: '-18%' }}>
                                  <ClubArenaTableFelt />

                                  {/* Game info in center */}
                                  <div className="ca-seat-center" style={{
                                    position: 'absolute', top: '48%', left: '50%',
                                    transform: 'translate(-50%, -50%)', zIndex: 5, textAlign: 'center',
                                  }}>
                                    <div style={{ fontSize: sp(13, 9), fontWeight: 600, color: 'rgba(255,255,255,0.55)', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 4 }}>
                                      {venue?.name || 'Table'} #{tNum}
                                    </div>
                                    <div style={{ fontSize: sp(20, 12), fontWeight: 800, color: 'rgba(255,255,255,0.88)', textTransform: 'uppercase', letterSpacing: 1 }}>
                                      {(game.game_type || table.game_type || '').toUpperCase()}
                                    </div>
                                    <div style={{ fontSize: sp(16, 10), color: 'rgba(255,255,255,0.65)', marginTop: 2, fontWeight: 700 }}>
                                      {game.stakes || table.stakes || ''}
                                    </div>
                                  </div>

                                  {/* Dealer */}
                                  <div className={seatClass(50, 'ca-seat--dealer')} style={{
                                    position: 'absolute', top: dealerPos.top, left: dealerPos.left,
                                    transform: 'translate(-50%, -50%)', textAlign: 'center', width: sp(80, 40), zIndex: 3,
                                    display: 'flex', flexDirection: 'column', alignItems: 'center',
                                  }}>
                                    <div className="ca-seat__avatar" style={clubArenaDealerPuckStyle(sp(56, 22), { margin: '0 auto 4px' })}>D</div>
                                    <div className="ca-seat__name" style={{ fontSize: sp(11, 8), fontWeight: 700, color: '#86DAFF', maxWidth: sp(100, 40), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {dealerMap[tNum] || game.dealer_name || 'No Dealer'}
                                    </div>
                                  </div>

                                  {/* Seat badges (tappable to open SeatActionDrawer) */}
                                  {seatArr.slice(0, seatPositions.length).map((seat, idx) => {
                                    const pos = seatPositions[idx];
                                    const isOccupied = !!seat.taken;
                                    const held = !isOccupied ? seat.held : null;
                                    const firstName = seat.taken?.player_name?.split(' ')[0] || '';
                                    const fullName = seat.taken?.player_name || '';
                                    const sessStatus = seat.taken?.session_status || seat.taken?.status || 'active';
                                    const isPausedOrBreak = isOccupied && (sessStatus === 'paused' || sessStatus === 'meal_break');
                                    const missedCount = seat.taken?.missed_blinds || 0;

                                    const leftPct = parseFloat(pos.left);
                                    const isLeftSide = leftPct < 25;
                                    const isRightSide = leftPct > 75;
                                    const badgeTransform = isLeftSide
                                      ? `translate(calc(-1 * ${sp(17)}), -50%)`
                                      : isRightSide
                                        ? `translate(calc(-100% + ${sp(17)}), -50%)`
                                        : 'translate(-50%, -50%)';
                                    const badgeDirection = isRightSide ? 'row-reverse' : 'row';

                                    // Fixed P0-11 Timer computation (works for both time-billing and rake venues)
                                    let timerText = null;
                                    let timerColor = '#86DAFF';
                                    if (isOccupied && seat.taken) {
                                      if (sessStatus === 'meal_break') {
                                        timerText = 'MEAL';
                                        timerColor = '#22D3EE';
                                      } else if (sessStatus === 'paused') {
                                        timerText = 'PAUSED';
                                        timerColor = '#22D3EE';
                                      } else if (seat.taken.time_remaining != null && !seat.taken.is_tournament && !isTournamentTable) {
                                        const rem = Math.max(0, (seat.taken.time_remaining || 0) - deltaSec);
                                        const mins = Math.floor(rem / 60);
                                        const secs = rem % 60;
                                        timerText = rem <= 0 ? 'EXPIRED' : `${mins}:${String(secs).padStart(2, '0')}`;
                                        timerColor = rem <= 0 ? '#EF4444' : rem <= 300 ? '#EF4444' : rem <= 900 ? '#22D3EE' : '#31A24C';
                                      } else if (seat.taken.started_at && nowMs) {
                                        const elapsed = Math.max(0, Math.floor((nowMs - new Date(seat.taken.started_at).getTime()) / 1000));
                                        const hrs = Math.floor(elapsed / 3600);
                                        const mins = Math.floor((elapsed % 3600) / 60);
                                        timerText = `${hrs}:${String(mins).padStart(2, '0')}`;
                                        timerColor = '#86DAFF';
                                      }
                                      if (missedCount > 0) {
                                        timerText = timerText ? `${timerText} · MB${missedCount}` : `MB${missedCount}`;
                                      }
                                    } else if (held) {
                                      timerText = 'HELD';
                                      timerColor = '#22D3EE';
                                    }

                                    const seatBorder = isOccupied
                                      ? (isPausedOrBreak ? '#22D3EE' : timerColor === '#EF4444' ? '#EF4444' : 'rgba(25, 129, 236, 0.65)')
                                      : held ? '#22D3EE' : 'rgba(68, 94, 119, 0.45)';

                                    return (
                                      <div
                                        key={seat.number}
                                        role="button"
                                        tabIndex={0}
                                        aria-label={isOccupied ? `Table ${tNum} Seat ${seat.number} ${fullName}` : `Table ${tNum} Seat ${seat.number} Open`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setSeatDrawer({ tableId: table.id, seatNumber: seat.number });
                                        }}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setSeatDrawer({ tableId: table.id, seatNumber: seat.number });
                                          }
                                        }}
                                        className={seatClass(leftPct)}
                                        style={{
                                          position: 'absolute', top: pos.top, left: pos.left,
                                          transform: badgeTransform, zIndex: 4,
                                          display: 'flex', flexDirection: badgeDirection, alignItems: 'center', gap: sp(8, 3),
                                          background: 'rgba(10, 24, 41, 0.92)',
                                          borderRadius: sp(12, 6),
                                          padding: `${sp(5, 2)} ${sp(10, 4)} ${sp(5, 2)} ${sp(5, 2)}`,
                                          border: `2px solid ${seatBorder}`,
                                          backdropFilter: 'blur(6px)',
                                          minWidth: sp(70, 30),
                                          cursor: 'pointer',
                                        }}
                                      >
                                        <div className="ca-seat__avatar" style={{
                                          width: sp(52, 20), height: sp(52, 20), borderRadius: '50%', flexShrink: 0,
                                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                                          background: isOccupied
                                            ? (isPausedOrBreak ? '#0E7490' : 'linear-gradient(135deg, #1981EC 0%, #0C55C0 100%)')
                                            : held
                                              ? 'rgba(34, 211, 238, 0.2)'
                                              : 'rgba(19, 42, 66, 0.85)',
                                          border: `2px solid ${isOccupied ? (isPausedOrBreak ? '#22D3EE' : '#1981EC') : held ? '#22D3EE' : '#445E77'}`,
                                          overflow: 'hidden',
                                        }}>
                                          {isOccupied ? (
                                            <span style={{ fontSize: sp(20, 9), fontWeight: 800, color: '#fff' }}>{(firstName.charAt(0) || 'P').toUpperCase()}</span>
                                          ) : (
                                            <span style={{ fontSize: sp(16, 8), fontWeight: 600, color: held ? '#22D3EE' : '#BDD0E2' }}>{seat.number}</span>
                                          )}
                                        </div>
                                        <div className="ca-seat__text" style={{ overflow: 'hidden', textAlign: isRightSide ? 'right' : 'left' }}>
                                          <div className="ca-seat__name" style={{
                                            fontSize: sp(13, 9), fontWeight: 600, lineHeight: 1.2,
                                            color: isOccupied ? '#F2F7FF' : held ? '#22D3EE' : '#BDD0E2',
                                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                            maxWidth: sp(110, 40),
                                          }}>
                                            {isOccupied ? fullName : held ? (held.player_name || 'Held') : 'Open'}
                                          </div>
                                          {timerText && (
                                            <div className="ca-seat__meta" style={{
                                              fontSize: sp(12, 8), fontWeight: 700, color: timerColor,
                                              fontFamily: 'monospace', lineHeight: 1.2,
                                            }}>
                                              {timerText}
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            </div>

                            {/* ── Action Panel (if selected) ── */}
                            {isSelected && (
                              <div style={{
                                background: '#0A1829', border: '2px solid #1981EC', borderTop: 'none',
                                borderRadius: '0 0 12px 12px', padding: '16px',
                                animation: 'fadeIn 0.2s',
                              }}>
                                <div style={{
                                  background: 'rgba(25, 129, 236,0.1)', border: '1px solid #1981EC40',
                                  borderRadius: '8px', padding: '12px', marginBottom: '12px',
                                  display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10,
                                }}>
                                  <div>
                                    <div style={{ color: '#86DAFF', fontWeight: 700, fontSize: '15px' }}>
                                      {(game.game_type || table.game_type || '').toUpperCase()} {game.stakes || table.stakes || ''}
                                    </div>
                                    <div style={{ color: '#BDD0E2', fontSize: '13px', marginTop: '2px' }}>
                                      <Users size={13} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '4px' }} />
                                      {occupiedCount} / {maxSeats} Players
                                      {game.started_at && nowMs ? ` - Running ${formatDuration(game.started_at, nowMs)}` : ''}
                                    </div>
                                  </div>
                                  <button
                                    onClick={(e) => { e.stopPropagation(); handleCloseGame(game.id); }}
                                    disabled={actionLoading}
                                    style={{
                                      display: 'flex', alignItems: 'center', gap: '6px', minHeight: 40,
                                      padding: '8px 16px', background: 'rgba(239,68,68,0.15)', color: '#EF4444',
                                      fontWeight: 600, fontSize: '13px', borderRadius: '8px', border: '1px solid #EF444440',
                                      cursor: 'pointer', opacity: actionLoading ? 0.5 : 1,
                                    }}
                                  >
                                    <Square size={14} /> Close Game
                                  </button>
                                </div>

                                {/* Quick Navigation & Valid Active-Table Actions */}
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                                  <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); router.push(`/commander/table/${table.id}`); }}
                                    style={{
                                      minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 700,
                                      borderRadius: '8px', cursor: 'pointer',
                                      background: '#0C55C0', color: '#fff', border: '1px solid #1981EC',
                                      display: 'flex', alignItems: 'center', gap: 6,
                                    }}
                                  >
                                    <ExternalLink size={14} /> Table Detail
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); router.push(`/commander/dealer/${tNum}`); }}
                                    style={{
                                      minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 700,
                                      borderRadius: '8px', cursor: 'pointer',
                                      background: '#132A42', color: '#86DAFF', border: '1px solid #2A4560',
                                      display: 'flex', alignItems: 'center', gap: 6,
                                    }}
                                  >
                                    <ExternalLink size={14} /> Dealer Tablet
                                  </button>
                                  {table.status !== 'reserved' && (
                                    <button
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); handleSetStatus('reserved'); }}
                                      disabled={actionLoading}
                                      style={{
                                        minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 600,
                                        borderRadius: '8px', cursor: 'pointer',
                                        background: STATUS_COLORS.reserved.bg, color: STATUS_COLORS.reserved.text,
                                        border: `1px solid ${STATUS_COLORS.reserved.border}40`,
                                        opacity: actionLoading ? 0.4 : 1,
                                      }}
                                    >
                                      Set Reserved
                                    </button>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* ═══ IDLE TABLES - Compact Grid ═══ */}
                {idleTables.length > 0 && (
                  <div>
                    <h2 style={{ color: '#BDD0E2', fontSize: 14, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
                      Idle Tables ({idleTables.length})
                    </h2>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '12px' }}>
                      {idleTables.map((table) => {
                        const sc = STATUS_COLORS[table.status] || STATUS_COLORS.available;
                        const isSelected = selectedTableId === table.id;
                        return (
                          <button
                            key={table.id}
                            onClick={() => { setSelectedTableId(isSelected ? null : table.id); setShowStartGame(false); }}
                            style={{
                              width: '100%', textAlign: 'left', padding: '14px',
                              background: isSelected ? 'rgba(25, 129, 236,0.12)' : '#0A1829',
                              border: `2px solid ${isSelected ? '#1981EC' : '#2A4560'}`,
                              borderRadius: '10px', cursor: 'pointer',
                              transition: 'all 0.2s',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '6px' }}>
                              <div>
                                <div style={{ color: '#fff', fontWeight: 700, fontSize: '15px' }}>
                                  Table {table.table_number}
                                </div>
                                {table.table_name && (
                                  <div style={{ color: '#BDD0E2', fontSize: '12px', marginTop: '2px' }}>{table.table_name}</div>
                                )}
                              </div>
                              <span style={{
                                padding: '3px 8px', fontSize: '11px', fontWeight: 600, borderRadius: '6px',
                                background: sc.bg, color: sc.text, border: `1px solid ${sc.border}40`,
                              }}>
                                {sc.label}
                              </span>
                            </div>
                            <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                              <span style={{ color: '#BDD0E2', fontSize: '12px' }}>{table.max_seats || 9} Seats</span>
                              {(() => {
                                const tableMode = table.mode || table.table_purpose || 'cash';
                                const isTournament = tableMode === 'tournament';
                                const isInactive = tableMode === 'inactive';
                                const pc = isTournament ? PURPOSE_COLORS.tournament : PURPOSE_COLORS.cash_game;
                                const label = isInactive ? 'INACTIVE' : isTournament ? 'TOURNAMENT' : 'CASH GAME';
                                return (
                                  <span style={{
                                    fontSize: '10px', fontWeight: 700, padding: '2px 8px', borderRadius: '4px',
                                    background: isInactive ? '#132A42' : pc.bg,
                                    color: isInactive ? '#BDD0E2' : pc.text,
                                    border: `1px solid ${isInactive ? '#2A4560' : pc.border + '40'}`,
                                    textTransform: 'uppercase',
                                  }}>{label}</span>
                                );
                              })()}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {/* Action Panel for Idle Tables */}
                    {selectedTable && !selectedGame && (
                      <div style={{
                        background: '#0A1829', border: '2px solid #1981EC', borderRadius: '12px',
                        padding: '20px', marginTop: '16px', animation: 'fadeIn 0.2s',
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                          <h3 style={{ fontSize: '18px', fontWeight: 700, color: '#fff' }}>
                            Table {selectedTable.table_number}
                            {selectedTable.table_name && <span style={{ color: '#BDD0E2', fontWeight: 400, marginLeft: '8px', fontSize: '14px' }}>({selectedTable.table_name})</span>}
                          </h3>
                          <button onClick={() => { setSelectedTableId(null); setShowStartGame(false); }} aria-label="Close Table Panel" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}>
                            <X size={20} color="#BDD0E2" />
                          </button>
                        </div>

                        {/* Start Game */}
                        {selectedTable.status !== 'in_use' && (
                          <>
                            {!showStartGame ? (
                              <button
                                onClick={() => setShowStartGame(true)}
                                style={{
                                  width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                                  minHeight: 44, padding: '12px', background: 'rgba(49,162,76,0.15)', color: '#31A24C',
                                  fontWeight: 600, fontSize: '14px', borderRadius: '8px', border: '1px solid #31A24C40',
                                  cursor: 'pointer', marginBottom: '16px',
                                }}
                              >
                                <Play size={16} /> Start Game On Table {selectedTable.table_number}
                              </button>
                            ) : (
                              <div style={{
                                background: '#040D18', borderRadius: '10px', padding: '16px',
                                marginBottom: '16px', border: '1px solid #2A4560',
                              }}>
                                <h4 style={{ color: '#fff', fontWeight: 600, fontSize: '15px', marginBottom: '12px' }}>Start New Game</h4>

                                <div style={{ marginBottom: '12px' }}>
                                  <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>Game Type</label>
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                    {gameTypeOptions.map((gt) => (
                                      <button key={gt} onClick={() => setNewGameType(gt)}
                                        style={{
                                          minHeight: 38, padding: '6px 14px', fontSize: '13px', fontWeight: 600, borderRadius: '6px', border: 'none', cursor: 'pointer',
                                          background: newGameType === gt ? '#1981EC' : '#132A42', color: newGameType === gt ? '#fff' : '#BDD0E2',
                                        }}
                                      >{gt}</button>
                                    ))}
                                  </div>
                                </div>

                                <div style={{ marginBottom: '12px' }}>
                                  <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>Stakes</label>
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                    {stakesOptions.map((s) => (
                                      <button key={s} onClick={() => setNewStakes(s)}
                                        style={{
                                          minHeight: 38, padding: '6px 14px', fontSize: '13px', fontWeight: 600, borderRadius: '6px', border: 'none', cursor: 'pointer',
                                          background: newStakes === s ? '#1981EC' : '#132A42', color: newStakes === s ? '#fff' : '#BDD0E2',
                                        }}
                                      >{s}</button>
                                    ))}
                                  </div>
                                </div>

                                <div style={{ marginBottom: '16px' }}>
                                  <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>Max Players</label>
                                  <div style={{ display: 'flex', gap: '6px' }}>
                                    {[6, 8, 9, 10].map((n) => (
                                      <button key={n} onClick={() => setNewMaxPlayers(n)}
                                        style={{
                                          minHeight: 38, padding: '6px 16px', fontSize: '13px', fontWeight: 600, borderRadius: '6px', border: 'none', cursor: 'pointer',
                                          background: newMaxPlayers === n ? '#1981EC' : '#132A42', color: newMaxPlayers === n ? '#fff' : '#BDD0E2',
                                        }}
                                      >{n}</button>
                                    ))}
                                  </div>
                                </div>

                                <div style={{ display: 'flex', gap: '10px' }}>
                                  <button onClick={() => setShowStartGame(false)}
                                    style={{ flex: 1, minHeight: 44, padding: '10px', background: '#132A42', color: '#BDD0E2', fontWeight: 600, fontSize: '14px', borderRadius: '8px', border: '1px solid #2A4560', cursor: 'pointer' }}
                                  >Cancel</button>
                                  <button onClick={handleStartGame} disabled={actionLoading}
                                    style={{
                                      flex: 2, minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                                      padding: '10px', background: '#31A24C', color: '#fff', fontWeight: 700, fontSize: '14px', borderRadius: '8px', border: 'none', cursor: 'pointer',
                                      opacity: actionLoading ? 0.5 : 1,
                                    }}
                                  ><Play size={16} /> Start {newGameType} {newStakes}</button>
                                </div>
                              </div>
                            )}
                          </>
                        )}

                        {/* Table Purpose Toggle */}
                        <div style={{ marginBottom: 12, display: 'flex', gap: 8 }}>
                          {Object.entries(PURPOSE_COLORS).map(([key, pc]) => {
                            const tableMode = selectedTable.mode || selectedTable.table_purpose || 'cash';
                            const mappedPurpose = tableMode === 'tournament' ? 'tournament' : 'cash_game';
                            const isActive = mappedPurpose === key;
                            return (
                              <button key={key} onClick={() => handleSetPurpose(key)} disabled={actionLoading}
                                style={{
                                  flex: 1, minHeight: 44, padding: '10px 14px', fontSize: '14px', fontWeight: 700,
                                  borderRadius: '8px', cursor: 'pointer',
                                  background: isActive ? pc.bg : '#132A42',
                                  color: isActive ? pc.text : '#BDD0E2',
                                  border: `2px solid ${isActive ? pc.border : '#2A4560'}`,
                                  opacity: actionLoading ? 0.5 : 1,
                                }}
                              >{pc.label}</button>
                            );
                          })}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                          <button
                            type="button"
                            onClick={() => router.push(`/commander/table/${selectedTable.id}`)}
                            style={{
                              minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 700,
                              borderRadius: '8px', cursor: 'pointer',
                              background: '#0C55C0', color: '#fff', border: '1px solid #1981EC',
                              display: 'flex', alignItems: 'center', gap: 6,
                            }}
                          >
                            <ExternalLink size={14} /> Table Detail
                          </button>
                          {['available', 'reserved', 'maintenance'].filter((s) => s !== selectedTable.status).map((status) => {
                            const sc = STATUS_COLORS[status];
                            return (
                              <button key={status} onClick={() => handleSetStatus(status)} disabled={actionLoading}
                                style={{
                                  minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 600, borderRadius: '8px', cursor: 'pointer',
                                  background: sc.bg, color: sc.text, border: `1px solid ${sc.border}40`,
                                  opacity: actionLoading ? 0.4 : 1,
                                }}
                              >Set {sc.label}</button>
                            );
                          })}
                          <button onClick={handleDeleteTable} disabled={actionLoading || selectedTable.status === 'in_use'}
                            style={{
                              minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 600, borderRadius: '8px', cursor: 'pointer', marginLeft: 'auto',
                              background: 'rgba(239,68,68,0.1)', color: '#EF4444', border: '1px solid #EF444430',
                              opacity: (actionLoading || selectedTable.status === 'in_use') ? 0.4 : 1,
                            }}
                          >
                            <Trash2 size={14} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '4px' }} /> Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {filteredTables.length > ITEMS_PER_PAGE && (
              <Pagination
                className="mt-8"
                currentPage={page}
                totalPages={Math.ceil(filteredTables.length / ITEMS_PER_PAGE)}
                onPageChange={setPage}
              />
            )}
          </main>
        </div>

        {/* Add Table Modal */}
        {showAddModal && (
          <AddTableModal
            defaultStartNumber={nextTableNumber}
            onClose={() => setShowAddModal(false)}
            onSubmit={handleAddTables}
          />
        )}

        {/* Lazy-Loaded Interactive Seat Action Drawer */}
        <SeatActionDrawer
          open={Boolean(seatDrawer && drawerTable)}
          onClose={() => setSeatDrawer(null)}
          table={drawerTable}
          game={drawerGame}
          seatNumber={seatDrawer?.seatNumber}
          session={drawerSeatSession}
          heldInfo={seatDrawer ? drawerHeldMap[String(seatDrawer.seatNumber)] || null : null}
          occupiedSeatNumbers={drawerOccupiedNums}
          venueId={venueId}
          requestConfirm={requestConfirm}
          onActionComplete={(msg) => {
            setToast({ type: 'success', text: msg });
            fetchTables();
          }}
          onError={(msg) => setToast({ type: 'error', text: msg })}
        />

        <InlineStyle css={`
          @keyframes fadeIn { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: translateY(0); } }
        `} />
      </>

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#31A24C' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} aria-label="Dismiss Notification" style={{
            background: 'none', border: 'none', color: '#fff',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
          }}>x</button>
        </div>
      )}

      <ConfirmDialog />
    </CommanderLayout>
  );
}

function AddTableModal({ defaultStartNumber, onClose, onSubmit }) {
  const [tableNumber, setTableNumber] = useState(defaultStartNumber || 1);
  const [tableName, setTableName] = useState('');
  const [maxSeats, setMaxSeats] = useState(9);
  const [bulkCount, setBulkCount] = useState(1);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    const startNum = parseInt(tableNumber, 10) || 1;
    if (bulkCount > 1) {
      const batch = Array.from({ length: bulkCount }, (_, i) => ({
        table_number: startNum + i,
        table_name: null,
        max_seats: maxSeats,
      }));
      await onSubmit(batch);
    } else {
      await onSubmit({
        table_number: startNum,
        table_name: tableName.trim() || null,
        max_seats: maxSeats,
      });
    }
    setSubmitting(false);
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(4,13,24,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100, padding: '16px' }}>
      <div style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: '12px', width: '100%', maxWidth: '420px' }}>
        <div style={{ padding: '16px', borderBottom: '1px solid #2A4560', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ color: '#fff', fontWeight: 700, fontSize: '16px' }}>Add Table</h2>
          <button type="button" onClick={onClose} aria-label="Close Add Table Modal" style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={20} color="#BDD0E2" /></button>
        </div>
        <form onSubmit={handleSubmit} style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div>
            <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>Add Multiple Tables</label>
            <div style={{ display: 'flex', gap: '6px' }}>
              {[1, 5, 10, 20].map((n) => (
                <button key={n} type="button" onClick={() => setBulkCount(n)}
                  style={{ flex: 1, minHeight: 40, padding: '8px', fontSize: '14px', fontWeight: 600, borderRadius: '6px', border: 'none', cursor: 'pointer', background: bulkCount === n ? '#1981EC' : '#132A42', color: bulkCount === n ? '#fff' : '#BDD0E2' }}
                >{n}</button>
              ))}
            </div>
          </div>
          <div>
            <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>
              {bulkCount > 1 ? `Starting Table Number (${bulkCount} Tables: ${tableNumber} - ${tableNumber + bulkCount - 1})` : 'Table Number'}
            </label>
            <input type="number" value={tableNumber} onChange={(e) => setTableNumber(parseInt(e.target.value, 10) || 1)} min="1" required
              style={{ width: '100%', height: '44px', padding: '0 12px', background: '#040D18', border: '1px solid #2A4560', borderRadius: '8px', color: '#F2F7FF', fontSize: '14px', outline: 'none' }} />
          </div>
          {bulkCount <= 1 && (
            <div>
              <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>Table Name (Optional)</label>
              <input type="text" value={tableName} onChange={(e) => setTableName(e.target.value)} placeholder="Feature Table, VIP Table"
                style={{ width: '100%', height: '44px', padding: '0 12px', background: '#040D18', border: '1px solid #2A4560', borderRadius: '8px', color: '#F2F7FF', fontSize: '14px', outline: 'none' }} />
            </div>
          )}
          <div>
            <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>Max Seats Per Table</label>
            <div style={{ display: 'flex', gap: '6px' }}>
              {[6, 8, 9, 10].map((n) => (
                <button key={n} type="button" onClick={() => setMaxSeats(n)}
                  style={{ flex: 1, minHeight: 40, padding: '8px', fontSize: '14px', fontWeight: 600, borderRadius: '6px', border: 'none', cursor: 'pointer', background: maxSeats === n ? '#1981EC' : '#132A42', color: maxSeats === n ? '#fff' : '#BDD0E2' }}
                >{n}</button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '10px', marginTop: '4px' }}>
            <button type="button" onClick={onClose}
              style={{ flex: 1, minHeight: 44, padding: '12px', background: '#132A42', color: '#BDD0E2', fontWeight: 600, borderRadius: '8px', border: '1px solid #2A4560', cursor: 'pointer', fontSize: '14px' }}>Cancel</button>
            <button type="submit" disabled={submitting}
              style={{ flex: 2, minHeight: 44, padding: '12px', background: '#1981EC', color: '#fff', fontWeight: 700, borderRadius: '8px', border: 'none', cursor: 'pointer', fontSize: '14px', opacity: submitting ? 0.5 : 1 }}>
              {submitting ? 'Adding...' : bulkCount > 1 ? `Add ${bulkCount} Tables` : 'Add Table'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function formatDuration(startTime, nowMs) {
  const start = new Date(startTime).getTime();
  const minutes = Math.max(0, Math.floor((nowMs - start) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hours}h ${mins}m`;
}
