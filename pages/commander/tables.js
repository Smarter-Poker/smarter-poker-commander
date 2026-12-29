/**
 * Commander Table Management Page
 * Oval poker table visualization with real-time seat data
 * Staff actions: start/close game, set status, add/delete tables, direct seat actions
 * UI: #SMARTERDESIGN navy + Club Arena Ocean Suite felt, Inter font
 */
import tableHeading from '../../src/components/commander/tables/TableSessionHeading.module.css';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import { Plus, Table2, Loader2, Bell, ChevronDown } from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useDealerRotationSignal from '../../src/lib/commander/useDealerRotationSignal';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { createFloorRefresh } from '../../src/lib/commander/floorRefresh';
import PageBar from '../../src/components/commander/shared/PageBar';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../src/hooks/useClientNow';
import ClubArenaTableFelt, { clubArenaRoomStyle, clubArenaDealerPuckStyle, seatScale, seatClass, SEAT_BOX_CLASS, SEAT_BOX_STYLE } from '../../src/components/commander/shared/ClubArenaTable';
import { apiData, asArray } from '../../src/lib/commander/apiShape';
import { tableDisplayName } from '../../src/lib/commander/tableLabel';
import { SatinButton } from '../../src/components/commander/shared/Satin';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { fallbackPlayerAvatar, resolvePlayerAvatar } from '../../src/lib/commander/playerAvatar';

const SeatActionDrawer = dynamic(() => import('../../src/components/commander/tables/SeatActionDrawer'), { ssr: false });
const AddTableModal = dynamic(() => import('../../src/components/commander/tables/AddTableModal'), { ssr: false });
const BatchProvisionTablesModal = dynamic(() => import('../../src/components/commander/tables/BatchProvisionTablesModal'), { ssr: false });
const PrivateTableBookingModal = dynamic(() => import('../../src/components/commander/tables/PrivateTableBookingModal'), { ssr: false });
const BulkTimeCreditModal = dynamic(() => import('../../src/components/commander/tables/BulkTimeCreditModal'), { ssr: false });
const TablesSecondaryModals = dynamic(() => import('../../src/components/commander/tables/TablesSecondaryModals'), { ssr: false });
// Hosts TableMaintenanceModal, TableHistoryPanel, TableRuleTagsDrawer, LoadError, filters, idle grid & online reconcile banner.
const TablesSecondaryDrawers = dynamic(() => import('../../src/components/commander/tables/TablesSecondaryDrawers'), { ssr: false });
const TableDemandAdvisorPanel = dynamic(() => import('../../src/components/commander/floor/TableDemandAdvisorPanel'), { ssr: false });
const TableBalanceAdvisorDrawer = dynamic(() => import('../../src/components/commander/tables/TableBalanceAdvisorDrawer'), { ssr: false });
// Suggestions and Needs Attention deep links, after first paint (one loader for both).
const TablesAddons = dynamic(() => import('../../src/components/commander/tables/TablesAddons'), { ssr: false });
// Single lazy host for SeatWaitlistBridgeModal, CashTableBalanceStrip, FloorAuditPanel, FloorQuickJumpBar,
// Pit Zone filters, offline Pit Sheet, and useFloorWriteRecovery (preserves /commander/tables First-Load budget).
const TablesWave3OpsDeck = dynamic(
  () => import('../../src/components/commander/tables/SeatWaitlistBridgeModal').then((m) => m.TablesWave3OpsDeck),
  { ssr: false }
);

// Seat badges scale with the seat box; 1050px is its width on a 1280px desktop.
const sp = seatScale(1050);

const STATUS_COLORS = {
  available: { bg: 'rgba(16, 84, 174,0.15)', border: '#1054AE', text: '#1054AE', label: 'Available' },
  in_use: { bg: 'rgba(16, 84, 174,0.15)', border: '#1054AE', text: '#1054AE', label: 'In Use' },
  reserved: { bg: 'rgba(16, 84, 174,0.15)', border: '#1054AE', text: '#1054AE', label: 'Reserved' },
  maintenance: { bg: 'rgba(239,68,68,0.15)', border: '#EF4444', text: '#EF4444', label: 'Maintenance' },
};

const PURPOSE_COLORS = {
  cash_game: { bg: 'rgba(16, 84, 174,0.15)', border: '#1054AE', text: '#1054AE', label: 'Cash Game' },
  tournament: { bg: 'rgba(16, 84, 174,0.15)', border: '#1054AE', text: '#1054AE', label: 'Tournament' },
};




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
  const confirmRef = useRef(null);
  const requestConfirm = useCallback((...args) => {
    if (typeof confirmRef.current === 'function') return confirmRef.current(...args);
    return Promise.resolve(false);
  }, []);

  useEffect(() => {
    import('../../src/engine/EventBus')
      .then(({ busEmit }) => busEmit.sessionStart('commander-tables'))
      .catch(() => {});
  }, []);
  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venue, setVenue] = useState(null);
  const [venueLogoUrl, setVenueLogoUrl] = useState(null);
  const [pitToolsOpen, setPitToolsOpen] = useState(false);
  const pitToolsMenuRef = useRef(null);
  const opsToolsRef = useRef(null);
  const [tables, setTables] = useState([]);
  const [games, setGames] = useState([]);
  const [sessions, setSessions] = useState({}); // keyed by table_number
  const [dealerMap, setDealerMap] = useState({}); // table_number -> dealer_name
  const [floorCallMap, setFloorCallMap] = useState({}); // table_number -> active calls count
  const [loading, setLoading] = useState(true);
  const [missingFeeds, setMissingFeeds] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [selectedTableId, setSelectedTableId] = useState(null);
  const [seatDrawer, setSeatDrawer] = useState(null); // { tableId, seatNumber }
  const [showAddModal, setShowAddModal] = useState(false);
  const [showBatchProvisionModal, setShowBatchProvisionModal] = useState(false);
  const [showPrivateBookingModal, setShowPrivateBookingModal] = useState(false);
  const [showBulkCreditModal, setShowBulkCreditModal] = useState(false);
  const [showDemandAdvisor, setShowDemandAdvisor] = useState(false);
  const [showBalanceAdvisor, setShowBalanceAdvisor] = useState(false);
  const [balanceAdvisorTab, setBalanceAdvisorTab] = useState('advisor');
  const [maintenanceTable, setMaintenanceTable] = useState(null);
  const [historyTable, setHistoryTable] = useState(null);
  const [waitlistBridge, setWaitlistBridge] = useState(null); // { table, game, seatNumber, openSeatNumbers }
  const [pitZones, setPitZones] = useState([]);
  const [activeZoneId, setActiveZoneId] = useState('all');
  const recoveryRef = useRef(null);
  const pitSheetRef = useRef(null);
  // Games with a pending must-move (from FloorSuggestions), for the per-table Must-Move action.
  const [moveGames, setMoveGames] = useState([]);
  const [actionLoading, setActionLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [testData, setTestData] = useState('all');
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'live' | 'idle' | 'tournament' | 'maintenance'
  const [searchQuery, setSearchQuery] = useState('');
  const [toast, setToast] = useState(null);

  const tableRefresh = useRef(null);
  const lastGood = useLastGoodData();
  const { succeed: markLoaded, fail: keepLastGood } = lastGood;
  const fetchedAtRef = useRef(0);
  const searchInputRef = useRef(null);
  const [nowMs] = useClientNow({ asNumber: true, intervalMs: 10000 });

  // Keyboard-first floor shortcuts: N = Add Table, / = Focus Search, Esc = Close Modal/Drawer
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        if (pitToolsOpen) { setPitToolsOpen(false); return; }
        if (showPrivateBookingModal) { setShowPrivateBookingModal(false); return; }
        if (maintenanceTable) { setMaintenanceTable(null); return; }
        if (historyTable) { setHistoryTable(null); return; }
        if (showBulkCreditModal) { setShowBulkCreditModal(false); return; }
        if (showAddModal) { setShowAddModal(false); return; }
        if (seatDrawer) { setSeatDrawer(null); return; }
        return;
      }
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      if (showAddModal || showPrivateBookingModal || showBulkCreditModal || seatDrawer || maintenanceTable || historyTable) return;
      if (typeof window !== 'undefined' && Date.now() <= Number(window.__commanderWedgeBurstUntil || 0)) return;
      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.shiftKey || (e.key.length === 1 && e.key !== e.key.toLowerCase())) {
        return;
      } else if (String(e.key || '').toLowerCase() === 'n') {
        e.preventDefault();
        setShowAddModal(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pitToolsOpen, showAddModal, showPrivateBookingModal, showBulkCreditModal, seatDrawer, maintenanceTable, historyTable]);

  useEffect(() => {
    if (!pitToolsOpen) return undefined;
    const onOutsideClick = (e) => {
      if (pitToolsMenuRef.current && !pitToolsMenuRef.current.contains(e.target)) {
        setPitToolsOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutsideClick);
    return () => document.removeEventListener('mousedown', onOutsideClick);
  }, [pitToolsOpen]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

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
      try {
        const cachedVenue = JSON.parse(localStorage.getItem('commander_venue') || 'null');
        if (cachedVenue && String(cachedVenue.id) === String(staffData.venue_id) && cachedVenue.logo_url) {
          setVenueLogoUrl(cachedVenue.logo_url);
        }
      } catch { /* ignore storage errors */ }
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  // Fetch tables + games + batched sessions + rotations + floor calls
  const readTables = useCallback(async (signal) => {
    if (!venueId) return;
    const sigOpt = { signal };
    const outdated = () => signal.aborted;
    let tablesArr;
    try {
      const [tablesRes, gamesRes] = await Promise.all([
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, sigOpt),
        commanderFetch(`/api/commander/games/venue/${venueId}`, sigOpt),
      ]);
      const [tableFeed, gameFeed] = await Promise.all([tablesRes.json(), gamesRes.json()]);
      if (outdated()) return;
      if (!tablesRes.ok || !tableFeed.success || !gamesRes.ok || !gameFeed.success) {
        throw new Error('Could Not Refresh Tables And Games.');
      }
      const tableData = apiData(tableFeed);
      tablesArr = Array.isArray(tableFeed.data) ? tableFeed.data : asArray(tableData.tables);
      if (tableData.venue_logo_url) setVenueLogoUrl(tableData.venue_logo_url);
      if (tableData.venue_name) {
        setVenue((prev) => ({ ...(prev || {}), id: venueId, name: tableData.venue_name }));
      }
      const gamesArr = Array.isArray(gameFeed.data) ? gameFeed.data : asArray(apiData(gameFeed).games);
      setTables(tablesArr);
      setGames(gamesArr);
      setLoadError(null);
      markLoaded();
    } catch (err) {
      if (!outdated()) {
        // After the first load a failed refresh keeps the last tables on screen.
        if (!keepLastGood()) setLoadError('Could Not Refresh Tables And Games. Tap To Retry.');
        setLoading(false);
      }
      return;
    }

    const unavailable = [];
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
        if (outdated()) return;
        if (batchJson?.success && batchJson.data && typeof batchJson.data === 'object') {
          fetchedAtRef.current = Date.now();
          setSessions(batchJson.data);
        } else unavailable.push('Seat Sessions');
      } else {
        setSessions({});
      }
    } catch (e) {
      if (!outdated()) unavailable.push('Seat Sessions');
    }

    if (outdated()) return;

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

      if (outdated()) return;
      if (rotRes?.success) {
        const rots = rotRes.data?.rotations || rotRes.data || [];
        const map = {};
        (Array.isArray(rots) ? rots : []).forEach((r) => {
          if (r.table_number && !r.ended_at) {
            map[r.table_number] = r.dealer_name || r.commander_dealers?.name || 'Dealer';
          }
        });
        setDealerMap(map);
      } else unavailable.push('Dealer Assignments');

      if (fcRes?.success) {
        const fcList = asArray(fcRes?.data);
        const fcMap = {};
        fcList.forEach((c) => {
          if (c.table_number && ['pending', 'acknowledged', 'en_route'].includes(c.status)) {
            fcMap[c.table_number] = (fcMap[c.table_number] || 0) + 1;
          }
        });
        setFloorCallMap(fcMap);
      } else unavailable.push('Floor Calls');
    } catch (err) {
      if (!outdated()) unavailable.push('Dealer Assignments', 'Floor Calls');
    }
    if (!outdated()) {
      setMissingFeeds(unavailable);
      setLoading(false);
    }
  }, [venueId, markLoaded, keepLastGood]);

  const fetchTables = useCallback(() => tableRefresh.current?.refresh(), []);
  useEffect(() => {
    if (!venueId) return;
    const reader = createFloorRefresh(readTables);
    tableRefresh.current = reader;
    fetchTables();
    return () => {
      tableRefresh.current = null;
      reader.stop();
    };
  }, [venueId, readTables, fetchTables]);

  useVisibilityPolling(fetchTables, 30000, { enabled: Boolean(venueId) });

  useCommanderSync(venueId, fetchTables, { entities: ['tables', 'games', 'dealers', 'floor_calls'] });
  useDealerRotationSignal(venueId, fetchTables);

  const handlePrintOfflinePitSheet = useCallback(async () => {
    if (typeof pitSheetRef.current === 'function') {
      pitSheetRef.current();
      return;
    }
    try {
      const mod = await import('../../src/lib/commander/pitSheetSnapshot');
      const snap = mod.loadPitSheetSnapshot(venueId);
      if (!snap) {
        setToast({ type: 'error', text: 'No Cached Pit Sheet Snapshot Available Yet' });
        return;
      }
      mod.openPrintablePitSheet(snap, { venueName: venue?.name || '', offline: true });
    } catch {
      setToast({ type: 'error', text: 'Could Not Open Printable Pit Sheet' });
    }
  }, [venueId, venue]);

  const gamesByTable = useMemo(() => new Map(
    games.filter(game => game.status !== 'closed').map(game => [game.table_id, game])
  ), [games]);

  const getGameForTable = useCallback((table) => {
    return gamesByTable.get(table.id)
      || table.commander_games?.find(g => g.status !== 'closed') || null;
  }, [gamesByTable]);

  const selectedTable = tables.find((t) => t.id === selectedTableId) || null;
  const selectedGame = selectedTable ? getGameForTable(selectedTable) : null;

  const nextTableNumber = useMemo(() => {
    if (!tables.length) return 1;
    return Math.max(0, ...tables.map((t) => Number(t.table_number) || 0)) + 1;
  }, [tables]);

  // ── ACTIONS ──
  const handleCloseGame = async (gameId) => {
    try {
      const { breakTableThenClose } = await import('../../src/lib/commander/breakTable');
      await breakTableThenClose({
        fetcher: commanderFetch, venueId, gameId, tableNumber: selectedTable?.table_number ?? '',
        confirm: requestConfirm,
        onClosed: async () => {
          setToast({ type: 'success', text: 'Game Closed Successfully' });
          broadcastChange('games');
          broadcastChange('tables');
          broadcastChange('waitlist');
          await fetchTables();
        },
        onError: (text) => setToast({ type: 'error', text }),
        closeConfirmMessage: 'Close This Game?',
      });
    } catch {
      setToast({ type: 'error', text: 'Could Not Open The Table Close Workflow. Please Try Again.' });
    }
  };

  // The table writes (status, delete, add, purpose) load on the first tap, not
  // in this page's first-load bundle (2026-12-11, first-load budget headroom):
  // src/lib/commander/tableActions.js, same requests, toasts and refreshes.
  const runTableAction = async (name, ...args) => {
    const reportInterruption = (err) => recoveryRef.current?.recordIfNetworkError?.(err, {
      actionLabel: 'Table Action',
      operationKey: `table-action:${name}:${selectedTable?.id || 'venue'}`,
      meta: { name, args },
    });
    let actions;
    try {
      actions = await import('../../src/lib/commander/tableActions');
    } catch (err) {
      if (!reportInterruption(err)) setToast({ type: 'error', text: 'Action Failed. Please Try Again.' });
      return false;
    }
    try {
      return await actions[name]({
        selectedTable, venueId, commanderFetch, requestConfirm, fetchTables, broadcastChange,
        setToast, setActionLoading, setSelectedTableId, setShowAddModal,
      }, ...args);
    } catch (err) {
      if (!reportInterruption(err)) setToast({ type: 'error', text: 'Action Failed. Please Try Again.' });
      return false;
    }
  };
  const handleSetStatus = (status) => runTableAction('setTableStatus', status);
  const handleDeleteTable = () => runTableAction('deleteTable');
  // Single or bulk table creation in one request
  const handleAddTables = (payload) => runTableAction('addTables', payload);
  const handleSetPurpose = (purpose) => runTableAction('setTablePurpose', purpose);

  useEffect(() => {
    if (selectedTableId) {
      const updated = tables.find((t) => t.id === selectedTableId);
      if (!updated) setSelectedTableId(null);
    }
  }, [tables, selectedTableId]);

  const hasMatchingGames = useMemo(() => {
    const seen = new Set();
    return tables.some(table => {
      const game = getGameForTable(table);
      if (!game || !['running', 'waiting'].includes(game.status)) return false;
      const key = `${(game.game_type || '').toLowerCase()}|${String(game.stakes || '').replace(/[$\s]/g, '').toLowerCase()}`;
      if (seen.has(key)) return true;
      seen.add(key);
      return false;
    });
  }, [tables, getGameForTable]);

  const allActiveCount = useMemo(() => tables.filter((t) => Boolean(getGameForTable(t))).length, [tables, getGameForTable]);
  const maintenanceCount = useMemo(
    () => tables.filter((t) => t.status === 'maintenance' || Boolean(t.features?.maintenance_issue && !t.features.maintenance_issue.resolved_at)).length,
    [tables]
  );

  // Filter & search tables before pagination (including Pit Zone filter)
  const filteredTables = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const activeZone = activeZoneId && activeZoneId !== 'all'
      ? pitZones.find((z) => String(z.id) === String(activeZoneId)) || null
      : null;
    const zoneSet = activeZone ? new Set(asArray(activeZone.table_numbers).map(Number)) : null;
    return tables.filter((t) => {
      if (zoneSet && !zoneSet.has(Number(t.table_number ?? t.number))) return false;
      const g = getGameForTable(t);
      if (testData !== 'all') {
        const tagged = (g?.test_batch ?? g?.settings?.test_batch ?? t.tournament?.test_batch) != null;
        if (testData === 'only' ? !tagged : tagged) return false;
      }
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
  }, [tables, filterMode, testData, searchQuery, getGameForTable, sessions, activeZoneId, pitZones]);

  const ITEMS_PER_PAGE = 24;
  useEffect(() => {
    const totalPages = Math.ceil(filteredTables.length / ITEMS_PER_PAGE);
    if (page > totalPages && totalPages > 0) setPage(totalPages);
  }, [filteredTables.length, page]);


  if (!staff || loading || loadError) {
    return (
      <CommanderLayout title="Tables" backHref="/commander/dashboard?card=floor">
        {loadError ? (
          <div style={{ maxWidth: 880, margin: '0 auto', padding: '16px' }}>
            <TablesSecondaryDrawers section="loadError" message={loadError} onRetry={() => { setLoading(true); setLoadError(null); fetchTables(); }} />
            <div style={{ marginTop: 12, display: 'flex', justifyContent: 'center' }}>
              <SatinButton
                variant="secondary"
                onClick={handlePrintOfflinePitSheet}
                style={{ minHeight: 44, padding: '0 16px', fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}
              >
                Print Pit Sheet
              </SatinButton>
            </div>
          </div>
        ) : (
          <div role="status" aria-label="Loading Tables" className="cmd-page flex items-center justify-center py-12">
            <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
          </div>
        )}
      </CommanderLayout>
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
            style={{ position: 'sticky', top: 'var(--app-header-height, 0px)', zIndex: 30, padding: '6px 16px', borderBottom: '1px solid #2A4560', background: '#0A1829' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              {hasMatchingGames && (
                <a
                  href="/commander/must-move"
                  onClick={(event) => {
                    // Client-side jump without pulling next/link into this page's first load
                    // (the Tables first-load budget has no room for it). Modified clicks still
                    // open a new tab through the ordinary href.
                    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    router.push('/commander/must-move').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
                  }}
                  className="inline-flex min-h-11 items-center rounded-lg border border-[#445E77] px-3 text-sm font-semibold text-[#F2F7FF]"
                >
                  Manage Must-Move
                </a>
              )}
              <SatinButton
                variant={showDemandAdvisor ? 'primary' : 'secondary'}
                aria-expanded={showDemandAdvisor}
                onClick={() => setShowDemandAdvisor((v) => !v)}
                style={{ gap: '6px', padding: '0 14px', minHeight: 44, color: showDemandAdvisor ? '#FFFFFF' : '#F2F7FF', fontWeight: 600, fontSize: '13px' }}
              >
                <Table2 size={15} aria-hidden="true" /> Table Advisor
              </SatinButton>
              {['owner', 'manager', 'admin'].includes(String(staff?.role || '').toLowerCase()) && (
                <SatinButton
                  variant="secondary"
                  onClick={() => setShowBulkCreditModal(true)}
                  style={{ gap: '6px', padding: '0 14px', minHeight: 44, color: '#F2F7FF', fontWeight: 600, fontSize: '13px' }}
                >
                  Bulk Time Credit
                </SatinButton>
              )}
              <div ref={pitToolsMenuRef} style={{ position: 'relative' }}>
                <SatinButton
                  variant="secondary"
                  pressed={pitToolsOpen}
                  aria-expanded={pitToolsOpen}
                  aria-haspopup="menu"
                  onClick={() => setPitToolsOpen((v) => !v)}
                  style={{ gap: '6px', padding: '0 14px', minHeight: 44, color: '#F2F7FF', fontWeight: 600, fontSize: '13px' }}
                >
                  Pit Tools <ChevronDown size={15} aria-hidden="true" />
                </SatinButton>
                {pitToolsOpen && (
                  <div
                    role="menu"
                    aria-label="Pit Tools"
                    style={{
                      position: 'absolute',
                      right: 0,
                      top: 'calc(100% + 6px)',
                      minWidth: 220,
                      padding: 6,
                      borderRadius: 12,
                      background: '#0A1829',
                      border: '1px solid #445E77',
                      boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)',
                      zIndex: 60,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <SatinButton
                      variant="ghost"
                      role="menuitem"
                      onClick={() => { setPitToolsOpen(false); opsToolsRef.current?.openQuickJump?.(); }}
                      style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
                    >
                      Quick Jump (Cmd+K)
                    </SatinButton>
                    <SatinButton
                      variant="ghost"
                      role="menuitem"
                      onClick={() => { setPitToolsOpen(false); opsToolsRef.current?.openAuditLog?.(); }}
                      style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
                    >
                      Floor Audit Log
                    </SatinButton>
                    <SatinButton
                      variant="ghost"
                      role="menuitem"
                      onClick={() => { setPitToolsOpen(false); opsToolsRef.current?.printPitSheet?.(); }}
                      style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
                    >
                      Print Pit Sheet
                    </SatinButton>
                    <SatinButton
                      variant="ghost"
                      role="menuitem"
                      onClick={() => { setPitToolsOpen(false); opsToolsRef.current?.openWallboard?.(); }}
                      style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
                    >
                      Pit Boss Wallboard
                    </SatinButton>
                    <SatinButton
                      variant="ghost"
                      role="menuitem"
                      data-testid="floor-tv-remote-btn"
                      onClick={() => { setPitToolsOpen(false); opsToolsRef.current?.openTvRemote?.(); }}
                      style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
                    >
                      TV Remote
                    </SatinButton>
                    <SatinButton
                      variant="ghost"
                      role="menuitem"
                      data-testid="tables-open-ai-balance-menu-btn"
                      onClick={() => { setPitToolsOpen(false); setBalanceAdvisorTab('advisor'); setShowBalanceAdvisor(true); }}
                      style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
                    >
                      AI Table Balance
                    </SatinButton>
                    <SatinButton
                      variant="ghost"
                      role="menuitem"
                      data-testid="tables-open-break-solver-menu-btn"
                      onClick={() => { setPitToolsOpen(false); setBalanceAdvisorTab('break_solver'); setShowBalanceAdvisor(true); }}
                      style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
                    >
                      BB-Fair Table-Break Solver
                    </SatinButton>
                  </div>
                )}
              </div>
              <SatinButton
                variant="secondary"
                data-testid="open-ai-table-balance-btn"
                onClick={() => { setBalanceAdvisorTab('advisor'); setShowBalanceAdvisor(true); }}
                className="min-h-[44px] px-3.5 text-xs font-semibold"
              >
                AI Table Balance
              </SatinButton>
              <SatinButton
                variant="secondary"
                data-testid="open-bb-fair-break-solver-btn"
                onClick={() => { setBalanceAdvisorTab('break_solver'); setShowBalanceAdvisor(true); }}
                className="min-h-[44px] px-3.5 text-xs font-semibold"
              >
                BB-Fair Table-Break Solver
              </SatinButton>
              <SatinButton
                variant="secondary"
                data-testid="open-private-table-booking-btn"
                onClick={() => setShowPrivateBookingModal(true)}
                className="min-h-[44px] px-3.5 text-xs font-semibold"
              >
                Private Bookings
              </SatinButton>
              <SatinButton
                variant="secondary"
                data-testid="open-batch-provision-tables-btn"
                onClick={() => setShowBatchProvisionModal(true)}
                style={{ gap: '6px', padding: '0 14px', minHeight: 44, color: '#F2F7FF', fontWeight: 600, fontSize: '13px' }}
              >
                Batch Provision Tables
              </SatinButton>
              <SatinButton
                variant="primary"
                onClick={() => setShowAddModal(true)}
                style={{ gap: '6px', padding: '0 16px', minHeight: 44, fontWeight: 600, fontSize: '14px' }}
              >
                <Plus size={16} /> Add Table
              </SatinButton>
            </div>
          </PageBar>

          <main style={{ maxWidth: '1400px', margin: '0 auto', padding: '16px' }}>
            {/* FloorDataStatus's words and Retry in this page's own status-line
                style: importing the component here splits the shared floor
                modules into a chunk the Tables first-load budget has no room for. */}
            {lastGood.stale && <p role="status" data-stale-banner="" className="mb-3 text-sm text-white">
              Not Updated Since {formatClientTime(lastGood.loadedAt, { hour: 'numeric', minute: '2-digit' })}. <button type="button" className="min-h-11 px-2 underline" onClick={() => fetchTables()}>Retry</button>
            </p>}
            {missingFeeds.length > 0 && <p role="status" className="mb-3 text-sm text-white">
              Could Not Refresh {missingFeeds.join(', ')}. <button type="button" className="min-h-11 px-2 underline" onClick={() => fetchTables()}>Retry</button>
            </p>}

            <TablesWave3OpsDeck
              venueId={venueId}
              venueName={venue?.name || ''}
              tables={tables}
              games={games}
              sessions={sessions}
              dealerMap={dealerMap}
              floorCallMap={floorCallMap}
              activeZoneId={activeZoneId}
              selectedTableId={selectedTableId}
              seatDrawerOpen={Boolean(seatDrawer)}
              onSelectTable={setSelectedTableId}
              onZoneChange={(zId) => { setActiveZoneId(zId); setPage(1); }}
              onZonesLoaded={setPitZones}
              onRefreshTables={fetchTables}
              onRetryAction={(st) => {
                if (st?.meta?.name) runTableAction(st.meta.name, ...(st.meta.args || []));
                else fetchTables();
              }}
              recoveryRef={recoveryRef}
              pitSheetRef={pitSheetRef}
              opsToolsRef={opsToolsRef}
              waitlistBridge={waitlistBridge}
              onCloseWaitlistBridge={() => setWaitlistBridge(null)}
              onActionSuccess={(msg) => {
                setToast({ type: 'success', text: msg });
                fetchTables();
              }}
              onActionError={(msg) => setToast({ type: 'error', text: msg })}
              onToast={setToast}
            />

            <TablesSecondaryDrawers
              section="banners"
              tables={tables}
              onReconnect={fetchTables}
              onOpenMaintenance={(t) => setMaintenanceTable(t)}
              onFilterMaintenance={() => { setFilterMode('all'); setPage(1); }}
            />
            <TablesAddons venueId={venueId} games={games} onMoveGames={setMoveGames} selectTable={setSelectedTableId} tables={tables} openSeat={setSeatDrawer} />
            {/* Lazy-Loaded Smart Table-Starter Table Advisor */}
            {showDemandAdvisor && venueId && (
              <div style={{ marginBottom: 16 }}>
                <TableDemandAdvisorPanel
                  venueId={venueId}
                  compact
                  onClose={() => setShowDemandAdvisor(false)}
                />
              </div>
            )}

            {/* Lazy-Loaded Filter & Search Bar */}
            <TablesSecondaryDrawers
              section="filters"
              tablesCount={tables.length}
              allActiveCount={allActiveCount}
              maintenanceCount={maintenanceCount}
              filterMode={filterMode}
              onFilterMode={(mode) => { setFilterMode(mode); setPage(1); }}
              testData={testData}
              onTestData={(value) => { setTestData(value); setPage(1); }}
              searchQuery={searchQuery}
              onSearchQuery={(value) => { setSearchQuery(value); setPage(1); }}
              searchInputRef={searchInputRef}
            />

            {tables.length === 0 || filteredTables.length === 0 ? (
              <TablesSecondaryDrawers section="empty" tablesCount={tables.length} onAddFirstTable={() => setShowAddModal(true)} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>

                {/* ═══ ACTIVE TABLES - Oval Visualization ═══ */}
                {activeTables.length > 0 && (
                  <div>
                    <h2 style={{ color: '#F2F7FF', fontSize: 14, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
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

                        // Only actual sessions and assigned seats identify the occupied chair.
                        const seatArr = Array.from({ length: maxSeats }, (_, i) => {
                          const seatNum = i + 1;
                          const session = tableSessions.find((s) => Number(s.seat_number) === seatNum);
                          if (session) return { number: seatNum, taken: session, held: null };
                          const tableSeat = (table.seats || []).find((s) => Number(s.seat_number) === seatNum && s.status === 'occupied');
                          if (tableSeat) return { number: seatNum, taken: { player_name: tableSeat.player_name, seat_number: seatNum, started_at: tableSeat.seated_at }, held: null };
                          return { number: seatNum, taken: null, held: heldSeats[String(seatNum)] || null };
                        });

                        const confirmedSeats = seatArr.filter(seat => seat.taken).length;
                        const occupiedCount = Math.max(confirmedSeats, game.current_players || 0, table.seated_count || 0);
                        const unknownSeats = occupiedCount > confirmedSeats || missingFeeds.some((f) => String(f).toLowerCase() === 'seat sessions');
                        const { dealerPos, seatPositions } = computeSeatPositions(maxSeats);
                        const deltaSec = nowMs && fetchedAtRef.current ? Math.max(0, Math.floor((nowMs - fetchedAtRef.current) / 1000)) : 0;

                        return (
                          <div key={table.id}>
                            <div
                              style={{
                                background: '#0A1829', borderRadius: 16,
                                border: `2px solid ${activeCallCount > 0 ? '#EF4444' : isSelected ? '#1054AE' : '#2A4560'}`,
                                overflow: 'hidden', cursor: 'pointer',
                                transition: 'border-color 0.2s',
                              }}
                              onClick={() => { setSelectedTableId(isSelected ? null : table.id); }}
                            >
                              <div className={tableHeading.heading} style={{ padding: '12px 16px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                  <button type="button" aria-label={`Tools For Table ${tNum}`} aria-expanded={isSelected}
                                    style={{ minHeight: 44, padding: '6px 12px', textAlign: 'left' }}>
                                    <div style={{ fontSize: 16, fontWeight: 800 }}>
                                      {(game.game_type || table.game_type || 'NLH').toUpperCase()} {game.stakes || table.stakes || ''}
                                    </div>
                                    <div style={{ fontSize: 13, opacity: 0.92 }}>
                                      {tableDisplayName(tNum, table.table_name)} · {maxSeats}-Max
                                    </div>
                                  </button>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    {!isTournamentTable && occupiedCount < maxSeats && (
                                      <SatinButton
                                        variant="primary"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const openNums = seatArr.filter((s) => !s.taken && !s.held).map((s) => s.number);
                                          const fallbackSeat = openNums[0] || 1;
                                          setWaitlistBridge({
                                            table,
                                            game,
                                            seatNumber: fallbackSeat,
                                            openSeatNumbers: openNums.length > 0 ? openNums : [fallbackSeat],
                                          });
                                        }}
                                        style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700, color: '#fff' }}
                                      >
                                        Fill Open Seat
                                      </SatinButton>
                                    )}
                                    {/* A feeder or main game with a pending move or active must-move link opens Must-Move on that game. */}
                                    {(moveGames.includes(game.id) || game.is_must_move || games.some((g) => g.parent_game_id === game.id)) && (
                                      <SatinButton
                                        variant="secondary"
                                        onClick={(e) => { e.stopPropagation(); router.push(`/commander/must-move?gameId=${game.id}`); }}
                                        style={{ minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#fff' }}
                                      >
                                        Manage Must-Move
                                      </SatinButton>
                                    )}
                                    {activeCallCount > 0 && (
                                      <span style={{
                                        padding: '4px 10px', borderRadius: 20, fontSize: 11, fontWeight: 800,
                                        background: '#DC2626', color: '#fff',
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
                              <div data-dark-surface="" style={clubArenaRoomStyle({ position: 'relative', width: '100%', paddingBottom: '64%', overflow: 'hidden' })}>
                                <div className={SEAT_BOX_CLASS} style={{ ...SEAT_BOX_STYLE, position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: '1 / 1', marginTop: '-18%' }}>
                                  <ClubArenaTableFelt />

                                  {/* Club Logo on top, Club Name under it, Game & Stakes under it */}
                                  <div className="ca-seat-center" style={{
                                    position: 'absolute', top: '48%', left: '50%',
                                    transform: 'translate(-50%, -50%)', zIndex: 5, textAlign: 'center',
                                    display: 'flex', flexDirection: 'column', alignItems: 'center',
                                  }}>
                                    {venueLogoUrl && (
                                      <img
                                        src={venueLogoUrl}
                                        alt=""
                                        style={{
                                          width: sp(48, 22),
                                          height: sp(48, 22),
                                          borderRadius: '50%',
                                          objectFit: 'cover',
                                          marginBottom: sp(6, 3),
                                          border: '1.5px solid rgba(255,255,255,0.28)',
                                          boxShadow: '0 4px 14px rgba(0,0,0,0.45)',
                                        }}
                                        onError={(e) => { e.currentTarget.style.display = 'none'; }}
                                      />
                                    )}
                                    <div style={{ fontSize: sp(13, 9), fontWeight: 700, color: 'rgba(255,255,255,0.78)', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 3 }}>
                                      {venue?.name || 'Poker Club'} · Table {tNum}
                                    </div>
                                    <div style={{ fontSize: sp(20, 12), fontWeight: 800, color: 'rgba(255,255,255,0.92)', textTransform: 'uppercase', letterSpacing: 1 }}>
                                      {(game.game_type || table.game_type || '').toUpperCase()} {game.stakes || table.stakes || ''}
                                    </div>
                                  </div>

                                  {/* Dealer */}
                                  <div className={seatClass(50, 'ca-seat--dealer')} style={{
                                    position: 'absolute', top: dealerPos.top, left: dealerPos.left,
                                    transform: 'translate(-50%, -50%)', textAlign: 'center', width: sp(80, 40), zIndex: 3,
                                    display: 'flex', flexDirection: 'column', alignItems: 'center',
                                  }}>
                                    <div className="ca-seat__avatar" style={clubArenaDealerPuckStyle(sp(56, 22), { margin: '0 auto 4px' })}>D</div>
                                    <div className="ca-seat__name" style={{ fontSize: sp(11, 8), fontWeight: 700, color: '#F2F7FF', maxWidth: sp(100, 40), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {missingFeeds.some((f) => String(f).toLowerCase() === 'dealer assignments') ? 'Dealer Status Unavailable' : dealerMap[tNum] || game.dealer_name || 'No Dealer'}
                                    </div>
                                  </div>

                                  {/* Seat badges (tappable to open SeatActionDrawer) */}
                                  {seatArr.slice(0, seatPositions.length).map((seat, idx) => {
                                    const pos = seatPositions[idx];
                                    const isOccupied = !!seat.taken;
                                    const held = !isOccupied ? seat.held : null;
                                    const unconfirmed = unknownSeats && !isOccupied && !held;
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
                                    let timerColor = '#F2F7FF';
                                    if (isOccupied && seat.taken) {
                                      if (sessStatus === 'meal_break') {
                                        timerText = 'MEAL';
                                        timerColor = '#E2EDF8';
                                      } else if (sessStatus === 'paused') {
                                        timerText = 'PAUSED';
                                        timerColor = '#E2EDF8';
                                      } else if (seat.taken.time_remaining != null && !seat.taken.is_tournament && !isTournamentTable) {
                                        const rem = Math.max(0, (seat.taken.time_remaining || 0) - deltaSec);
                                        const mins = Math.floor(rem / 60);
                                        const secs = rem % 60;
                                        timerText = rem <= 0 ? 'EXPIRED' : `${mins}:${String(secs).padStart(2, '0')}`;
                                        timerColor = rem <= 0 ? '#EF4444' : rem <= 300 ? '#EF4444' : rem <= 900 ? '#E2EDF8' : '#F2F7FF';
                                      } else if (seat.taken.started_at && nowMs) {
                                        const elapsed = Math.max(0, Math.floor((nowMs - new Date(seat.taken.started_at).getTime()) / 1000));
                                        const hrs = Math.floor(elapsed / 3600);
                                        const mins = Math.floor((elapsed % 3600) / 60);
                                        timerText = `${hrs}:${String(mins).padStart(2, '0')}`;
                                        timerColor = '#F2F7FF';
                                      }
                                      if (missedCount > 0) {
                                        timerText = timerText ? `${timerText} · MB${missedCount}` : `MB${missedCount}`;
                                      }
                                    } else if (held) {
                                      timerText = 'HELD';
                                      timerColor = '#E2EDF8';
                                    }

                                    const seatBorder = isOccupied
                                      ? (isPausedOrBreak ? '#1054AE' : timerColor === '#EF4444' ? '#EF4444' : 'rgba(16, 84, 174, 0.65)')
                                      : held ? '#1054AE' : 'rgba(68, 94, 119, 0.45)';

                                    return (
                                      <div
                                        key={seat.number}
                                        role="button"
                                        tabIndex={0}
                                        aria-disabled={unconfirmed}
                                        title={unconfirmed ? 'Seat Assignment Unavailable. Refresh The Room To Verify.' : undefined}
                                        aria-label={`Table ${tNum} Seat ${seat.number} ${isOccupied ? fullName : held ? 'Held' : unconfirmed ? 'Unconfirmed' : 'Open'}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (unconfirmed) return;
                                          setSeatDrawer({ tableId: table.id, seatNumber: seat.number });
                                        }}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            if (unconfirmed) return;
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
                                            ? (isPausedOrBreak ? '#0E7490' : 'var(--sd-cobalt, #1054AE)')
                                            : held
                                              ? 'rgba(16, 84, 174, 0.2)'
                                              : 'rgba(19, 42, 66, 0.85)',
                                          border: `2px solid ${isOccupied ? (isPausedOrBreak ? '#1054AE' : '#1054AE') : held ? '#1054AE' : '#445E77'}`,
                                          overflow: 'hidden',
                                        }}>
                                          {isOccupied ? (
                                            <img
                                              src={resolvePlayerAvatar(seat.taken?.avatar_url, fullName || `seat-${tNum}-${seat.number}`)}
                                              alt=""
                                              draggable={false}
                                              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                              onError={(e) => {
                                                const fb = fallbackPlayerAvatar(fullName || `seat-${tNum}-${seat.number}`);
                                                if (e.currentTarget.src !== fb) e.currentTarget.src = fb;
                                              }}
                                            />
                                          ) : (
                                            <span style={{ fontSize: sp(16, 8), fontWeight: 600, color: held ? '#F2F7FF' : '#BDD0E2' }}>{seat.number}</span>
                                          )}
                                        </div>
                                        <div className="ca-seat__text" style={{ overflow: 'hidden', textAlign: isRightSide ? 'right' : 'left' }}>
                                          <div className="ca-seat__name" style={{
                                            fontSize: sp(13, 9), fontWeight: 600, lineHeight: 1.2,
                                            color: isOccupied ? '#F2F7FF' : held ? '#F2F7FF' : '#BDD0E2',
                                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                            maxWidth: sp(110, 40),
                                          }}>
                                            {isOccupied ? fullName : held ? (held.player_name || 'Held') : unconfirmed ? 'Unconfirmed' : 'Open'}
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

                            {/* ── Action Panel (if selected, Lazy-Loaded) ── */}
                            {isSelected && (
                              <TablesSecondaryModals
                                section="activePanel"
                                table={table}
                                game={game}
                                tNum={tNum}
                                occupiedCount={occupiedCount}
                                maxSeats={maxSeats}
                                nowMs={nowMs}
                                actionLoading={actionLoading}
                                statusColors={STATUS_COLORS}
                                onCloseGame={handleCloseGame}
                                onNavigateTableDetail={(id) => router.push(`/commander/table/${id}`)}
                                onNavigateDealerTablet={(num) => router.push(`/commander/dealer/${num}`)}
                                onSetStatus={handleSetStatus}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* ═══ IDLE TABLES - Compact Grid (Lazy-Loaded) ═══ */}
                <TablesSecondaryDrawers
                  section="idleGrid"
                  idleTables={idleTables}
                  selectedTableId={selectedTableId}
                  statusColors={STATUS_COLORS}
                  purposeColors={PURPOSE_COLORS}
                  onSelectTable={setSelectedTableId}
                  onOpenMaintenance={(t) => setMaintenanceTable(t)}
                  onOpenHistory={(t) => setHistoryTable(t)}
                >
                  {selectedTable && !selectedGame && (
                    <TablesSecondaryModals
                      section="idlePanel"
                      selectedTable={selectedTable}
                      purposeColors={PURPOSE_COLORS}
                      statusColors={STATUS_COLORS}
                      actionLoading={actionLoading}
                      onClose={() => { setSelectedTableId(null); }}
                      onStartGame={() => router.push({ pathname: '/commander/open-game', query: { tableId: selectedTable.id } })}
                      onSetPurpose={handleSetPurpose}
                      onNavigateTableDetail={(id) => router.push(`/commander/table/${id}`)}
                      onSetStatus={handleSetStatus}
                      onDeleteTable={handleDeleteTable}
                    />
                  )}
                </TablesSecondaryDrawers>
              </div>
            )}

            <TablesSecondaryDrawers
              section="pagination"
              totalItems={filteredTables.length}
              itemsPerPage={ITEMS_PER_PAGE}
              currentPage={page}
              onPageChange={setPage}
            />
          </main>
        </div>

        {/* Add Table Modal (includes Rule Tags + Private Table inside) */}
        {showAddModal && (
          <AddTableModal
            defaultStartNumber={nextTableNumber}
            venueId={venueId}
            tables={tables}
            selectedTable={selectedTable}
            requestConfirm={requestConfirm}
            onClose={() => setShowAddModal(false)}
            onSubmit={handleAddTables}
            onToast={(t) => setToast(t)}
            onBookingChange={() => {
              fetchTables();
              broadcastChange('tables');
            }}
          />
        )}

        {showPrivateBookingModal && (
          <PrivateTableBookingModal
            venueId={venueId}
            tables={tables}
            selectedTable={selectedTable}
            requestConfirm={requestConfirm}
            onClose={() => setShowPrivateBookingModal(false)}
            onToast={(t) => setToast(t)}
            onBookingChange={() => {
              fetchTables();
              broadcastChange('tables');
            }}
          />
        )}

        {/* Lazy-Loaded 1-Click Batch Table Provisioning Modal */}
        {showBatchProvisionModal && (
          <BatchProvisionTablesModal
            open={showBatchProvisionModal}
            venueId={venueId}
            existingTables={tables}
            onClose={() => setShowBatchProvisionModal(false)}
            onProvisioned={async () => {
              broadcastChange('tables');
              await fetchTables();
            }}
            onToast={(t) => setToast(t)}
          />
        )}

        {showBalanceAdvisor && (
          <TableBalanceAdvisorDrawer
            open={showBalanceAdvisor}
            initialTab={balanceAdvisorTab}
            onClose={() => setShowBalanceAdvisor(false)}
            venueId={venueId}
            venueName={venue?.name || 'Club Commander'}
            tables={tables}
            games={games}
            sessions={sessions}
            onSolveTableBreak={(payload) =>
              commanderFetch('/api/commander/floor/table-break-solver', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  venue_id: venueId,
                  venue_name: venue?.name || 'Club Commander',
                  ...payload,
                }),
              })
            }
            onBreakExecuted={async () => {
              broadcastChange('tables');
              broadcastChange('games');
              broadcastChange('services');
              await fetchTables();
            }}
            onJumpToTable={(sug) => {
              if (sug?.fromTable?.id) setSelectedTableId(sug.fromTable.id);
            }}
            onOpenSeatMove={(sug) => {
              if (sug?.fromTable?.id && sug?.player?.seat) {
                setSelectedTableId(sug.fromTable.id);
                setSeatDrawer({
                  tableId: sug.fromTable.id,
                  seatNumber: Number(sug.player.seat),
                });
              }
            }}
          />
        )}

        {/* Lazy-Loaded Manager Bulk Seated-Player Time Credit Modal */}
        {showBulkCreditModal && (
          <BulkTimeCreditModal
            open={showBulkCreditModal}
            venueId={venueId}
            tables={tables}
            sessions={sessions}
            onClose={() => setShowBulkCreditModal(false)}
            onComplete={(result) => {
              const credited = Number(result?.credited_count || 0);
              const mins = Number(result?.minutes || 0);
              setToast({
                type: 'success',
                text: credited > 0
                  ? `Credited +${mins}m To ${credited} Seated Member${credited === 1 ? '' : 's'}`
                  : 'Bulk Time Credit Processed',
              });
              fetchTables();
            }}
          />
        )}

        {/* Lazy-Loaded Interactive Seat Action Drawer */}
        {Boolean(seatDrawer && drawerTable) && (
          <SeatActionDrawer
            open={true}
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
        )}

        <InlineStyle css={`
          @keyframes fadeIn { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: translateY(0); } }
        `} />
      </>

      <TablesSecondaryDrawers
        section="host"
        confirmRef={confirmRef}
        venueId={venueId}
        venueName={venue?.name || ''}
        maintenanceTable={maintenanceTable}
        onCloseMaintenance={() => setMaintenanceTable(null)}
        historyTable={historyTable}
        onCloseHistory={() => setHistoryTable(null)}
        onSuccess={(msg) => {
          setToast({ type: 'success', text: msg });
          fetchTables();
        }}
        onError={(msg) => setToast({ type: 'error', text: msg })}
        toast={toast}
        onDismissToast={() => setToast(null)}
      />
    </CommanderLayout>
  );
}
