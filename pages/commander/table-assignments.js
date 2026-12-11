import { floorOperationKey, finishFloorOperation } from '../../src/lib/commander/floorOperationKey';
/**
 * Table Assignments - Floor Manager Control Center
 * /commander/table-assignments
 *
 * Each physical table gets assigned to:
 *   - Inactive (table not in use)
 *   - Cash Game (dynamic Game Type + Stakes from /api/commander/game-types)
 *   - Tournament (linked to active tournament, with bulk table allocation)
 */
import FloorTableNumber from '../../src/components/commander/tables/FloorTableNumber';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Loader2, RefreshCw, Table2, Trophy, DollarSign,
  Power, X, Check, AlertTriangle, Users, ExternalLink, Layers, CheckSquare, Square,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession, getStaffData } from '../../src/lib/commander/clientAuth';
import { createFloorRefresh } from '../../src/lib/commander/floorRefresh';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { apiData, asArray, apiError } from '../../src/lib/commander/apiShape';

const MODE_COLORS = {
  inactive: { bg: '#2A4560', border: '#3A5873', text: '#BDD0E2', label: 'Inactive', icon: Power },
  cash: { bg: '#31A24C', border: '#28883F', text: '#fff', label: 'Cash Game', icon: DollarSign },
  tournament: { bg: '#22D3EE', border: '#0EA5C6', text: '#fff', label: 'Tournament', icon: Trophy },
};

const FALLBACK_GAME_TYPES = [
  { id: 'fb-nlh-13', name: "No Limit Hold'em", short_code: 'NLH', stakes: '$1/$3', color: '#1981EC' },
  { id: 'fb-nlh-25', name: "No Limit Hold'em", short_code: 'NLH', stakes: '$2/$5', color: '#1981EC' },
  { id: 'fb-plo-12', name: 'Pot Limit Omaha', short_code: 'PLO', stakes: '$1/$2', color: '#31A24C' },
  { id: 'fb-plo8-24', name: 'Omaha Hi-Lo', short_code: 'PLO8', stakes: '$2/$4', color: '#EF4444' },
  { id: 'fb-mixed-48', name: 'Mixed Game', short_code: 'MIXED', stakes: '$4/$8', color: '#22D3EE' },
];

const QUICK_GAME_CODES = ['NLH', 'PLO', 'PLO8', 'PLO5', 'LHE', 'MIXED', 'STUD', 'BIGO'];

const ASSIGN_STEPS = [
  {
    title: 'Mode Summary',
    body: 'See How Many Tables Run Cash, Tournaments Or Sit Idle. Tap A Count To Filter The Grid, Tap Again To Clear.',
    target: '[data-tour="ta-summary"]',
  },
  {
    title: 'Your Tables',
    body: 'Each Card Shows The Table Mode, Game And Seated Players.',
    target: '[data-tour="ta-grid"]',
  },
  {
    title: 'Assign A Table',
    body: 'Tap Assign On A Table To Switch It To A Cash Game With Game Type And Stakes Or Tie It To A Tournament. You Are Warned First If Players Are Seated.',
  },
];

function parseApiError(json, fallback) {
  if (!json) return { code: null, message: fallback, tournamentId: null };
  const errObj = json.error;
  const code = typeof errObj === 'object' && errObj ? errObj.code : null;
  const message = typeof errObj === 'string' && errObj.trim()
    ? errObj.trim()
    : (typeof errObj === 'object' && errObj?.message ? errObj.message : fallback);
  const tournamentId = apiData(json).tournament_id || null;
  return { code, message, tournamentId };
}

export default function TableAssignments() {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-table-assignments'); }, []);
  const router = useRouter();
  const assignmentRefresh = useRef(null);
  const [venueId, setVenueId] = useState('');
  const [tables, setTables] = useState([]);
  const [tournaments, setTournaments] = useState([]);
  const [gameTypesCatalog, setGameTypesCatalog] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [errorInfo, setErrorInfo] = useState(null); // { message, code, tournamentId }
  const [success, setSuccess] = useState(null);

  // Assignment modal state
  const [selectedTable, setSelectedTable] = useState(null);
  const [assignMode, setAssignMode] = useState('inactive');
  const [selectedTournament, setSelectedTournament] = useState(null);
  const [cashGameType, setCashGameType] = useState('NLH');
  const [cashStakes, setCashStakes] = useState('$1/$3');
  const [saving, setSaving] = useState(false);
  const [closing, setClosing] = useState(null);

  // Bulk tournament / release selection state
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkSelectedIds, setBulkSelectedIds] = useState([]);
  const [bulkTournamentId, setBulkTournamentId] = useState('');
  const [bulkWorking, setBulkWorking] = useState(false);

  // Filter
  const [tableQuery, setTableQuery] = useState('');
  const [filterMode, setFilterMode] = useState('all');

  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(null), 3500);
    return () => clearTimeout(t);
  }, [success]);

  const readAssignments = useCallback(async signal => {
    try {
      const fetchOpts = { signal };
      const [assignRes, catalogRes] = await Promise.all([
        commanderFetch('/api/commander/table-assignments', fetchOpts),
        commanderFetch('/api/commander/game-types', fetchOpts).catch(() => null),
      ]);

      const assignJson = await assignRes.json().catch(() => ({}));
      if (signal.aborted) return;
      if (!assignRes.ok || !assignJson.success) {
        setLoadError(apiError(assignRes, assignJson, 'Table Assignments'));
        setErrorInfo(parseApiError(assignJson, `Failed To Load Tables (${assignRes.status})`));
      } else {
        setLoadError(null);
        const payload = apiData(assignJson);
        const nextTables = asArray(payload.tables);
        setTables(nextTables);
        const tList = asArray(payload.tournaments);
        setTournaments(tList);
        setBulkTournamentId(prev => tList.some(t => t.id === prev) ? prev : '');
        setBulkSelectedIds(prev => prev.filter(id => nextTables.some(table => table.id === id)));
      }

      if (catalogRes && catalogRes.ok) {
        const catJson = await catalogRes.json().catch(() => ({}));
        if (!signal.aborted && catJson.success) {
          setGameTypesCatalog(asArray(catJson.data));
        }
      }
    } catch (err) {
      if (!signal.aborted && err?.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Could Not Load Table Assignments');
        setErrorInfo({ code: null, message: 'Failed To Load Table Data', tournamentId: null });
      }
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const staff = getStaffSession() ? getStaffData() : null;
    if (!staff?.venue_id) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    setVenueId(staff.venue_id);
  }, [router]);

  const fetchData = useCallback(() => assignmentRefresh.current?.refresh(), []);
  useEffect(() => {
    if (!venueId) return;
    const reader = createFloorRefresh(readAssignments);
    assignmentRefresh.current = reader;
    fetchData();
    return () => {
      assignmentRefresh.current = null;
      reader.stop();
    };
  }, [venueId, readAssignments, fetchData]);
  useCommanderSync(venueId, fetchData, { entities: ['tables', 'games', 'tournaments'], poll: true });

  const effectiveCatalog = gameTypesCatalog.length > 0 ? gameTypesCatalog : FALLBACK_GAME_TYPES;

  const openAssign = (table) => {
    const defaultEntry = effectiveCatalog[0] || FALLBACK_GAME_TYPES[0];
    setSelectedTable(table);
    setAssignMode(table.mode || 'inactive');
    setSelectedTournament(table.tournament_id || (tournaments[0]?.id || null));
    setCashGameType(table.game_type ? String(table.game_type).toUpperCase() : defaultEntry.short_code);
    setCashStakes(table.stakes || defaultEntry.stakes);
    setErrorInfo(null);
  };

  const saveAssignment = async () => {
    if (!selectedTable) return;

    if (assignMode === 'cash') {
      if (!String(cashGameType || '').trim() || !String(cashStakes || '').trim()) {
        setErrorInfo({ code: 'VALIDATION_ERROR', message: 'Game Type And Stakes Are Required For Cash Mode', tournamentId: null });
        return;
      }
    }

    setSaving(true);
    setErrorInfo(null);
    try {
      const body = { table_id: selectedTable.id, mode: assignMode, expected: selectedTable.assignment_snapshot };
      if (assignMode === 'cash') {
        body.game_type = String(cashGameType).trim().toLowerCase();
        body.stakes = String(cashStakes).trim();

      }
      if (assignMode === 'tournament' && selectedTournament) {
        body.tournament_id = selectedTournament;
      }

      body.request_id = floorOperationKey(venueId, 'assign', body);
      const res = await commanderFetch('/api/commander/table-assignments', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        const parsed = parseApiError(json, `Failed To Save Assignment (${res.status})`);
        setErrorInfo({
          ...parsed,
          tournamentId: parsed.tournamentId || selectedTable.tournament_id || null,
        });
        return;
      }

      broadcastChange('tables');
      broadcastChange('games');
      finishFloorOperation(venueId, 'assign');
      const modeText = assignMode === 'inactive'
        ? 'Inactive'
        : assignMode === 'cash'
          ? `${String(cashGameType).toUpperCase()} ${cashStakes}`
          : 'Tournament';
      setSuccess(`Table ${selectedTable.table_number} Assigned To ${modeText}`);
      setSelectedTable(null);
      await fetchData();
    } catch (err) {
      console.warn(err);
      setErrorInfo({ code: null, message: 'Failed To Save Assignment', tournamentId: null });
    } finally {
      setSaving(false);
    }
  };

  const executeCloseTable = async (table) => {
    setClosing(table.id);
    setErrorInfo(null);
    try {
      const res = await commanderFetch('/api/commander/table-assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table_id: table.id, expected: table.assignment_snapshot,
          request_id: floorOperationKey(venueId, 'release', [table.id, table.assignment_snapshot]) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        const parsed = parseApiError(json, `Failed To Close Table (${res.status})`);
        setErrorInfo({
          ...parsed,
          tournamentId: parsed.tournamentId || table.tournament_id || null,
        });
        return;
      }

      broadcastChange('tables');
      broadcastChange('games');
      finishFloorOperation(venueId, 'release');
      setSuccess(`Table ${table.table_number} Closed`);
      await fetchData();
    } catch (err) {
      console.warn(err);
      setErrorInfo({ code: null, message: 'Action Failed. Please Check Your Connection And Try Again.', tournamentId: null });
    } finally {
      setClosing(null);
    }
  };

  const closeTable = (table) => {
    if ((table.active_players || 0) > 0) {
      setErrorInfo({ code: 'TABLE_OCCUPIED', tournamentId: table.tournament_id || null,
        message: `Table ${table.table_number} Has ${table.active_players} Active Players. Move Or Check Them Out Before Closing It.` });
      return;
    }
    executeCloseTable(table);
  };

  const toggleBulkSelect = (tableId) => {
    setBulkSelectedIds(prev => (prev.includes(tableId) ? prev.filter(id => id !== tableId) : [...prev, tableId]));
  };

  const runBulkAction = async (mode, body) => {
    if (bulkSelectedIds.length === 0) return;
    setBulkWorking(true);
    setErrorInfo(null);
    try {
      const res = await commanderFetch('/api/commander/table-assignments', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        await fetchData();
        setErrorInfo(parseApiError(json, `Bulk Update Failed (${res.status})`));
        return;
      }
      const payload = apiData(json);
      finishFloorOperation(venueId, 'allocate');
      const updatedCount = asArray(payload.updated).length;
      const conflictList = asArray(payload.conflicts);
      broadcastChange('tables');
      broadcastChange('games');
      setBulkSelectedIds([]);
      setBulkMode(false);

      if (conflictList.length > 0) {
        const firstConflict = conflictList[0];
        const msg = firstConflict?.error?.message || `${conflictList.length} Table(s) Could Not Be Updated`;
        setErrorInfo({
          code: firstConflict?.error?.code || 'TABLE_OCCUPIED',
          message: `Updated ${updatedCount} Table(s). Skipped ${conflictList.length}: ${msg}`,
          tournamentId: firstConflict?.data?.tournament_id || null,
        });
      } else {
        setSuccess(
          mode === 'tournament'
            ? `Assigned ${updatedCount} Table${updatedCount !== 1 ? 's' : ''} To Tournament`
            : `Released ${updatedCount} Table${updatedCount !== 1 ? 's' : ''} To Inactive`
        );
      }
      await fetchData();
    } catch (err) {
      console.warn(err);
      setErrorInfo({ code: null, message: 'Bulk Action Failed. Please Try Again.', tournamentId: null });
    } finally {
      setBulkWorking(false);
    }
  };

  const reviewBulk = (mode) => {
    const selected = tables.filter(t => bulkSelectedIds.includes(t.id));
    if (!selected.length || bulkWorking) return;
    const tournament = tournaments.find(t => t.id === bulkTournamentId);
    const target = mode === 'tournament' ? tournament?.name : 'inactive';
    if (!target) return;
    const body = { table_ids: selected.map(t => t.id), mode, tournament_id: mode === 'tournament' ? tournament.id : null,
      expected: Object.fromEntries(selected.map(t => [t.id, t.assignment_snapshot])) };
    body.request_id = floorOperationKey(venueId, 'allocate', body);
    const changes = selected.map(t => `Table ${t.table_number} (${t.mode} → ${target})`).join(', ');
    requestConfirm(changes, () => runBulkAction(mode, body), { confirmLabel: 'Apply Assignments', cancelLabel: 'Cancel' });
  };

  const openedFromLink = useRef(null);
  const requestedTable = tables.find(t => String(t.id) === router.query?.tableId);
  useEffect(() => {
    if (!requestedTable || !venueId) return;
    const key = venueId + '/' + requestedTable.id;
    if (openedFromLink.current === key) return;
    openedFromLink.current = key;
    openAssign(requestedTable);
  }, [venueId, requestedTable]); // The table comes only from the current room response.

  // Stats
  const activeCash = tables.filter(t => t.mode === 'cash').length;
  const activeTournament = tables.filter(t => t.mode === 'tournament').length;
  const inactive = tables.filter(t => t.mode === 'inactive' || !t.mode).length;
  const totalPlayers = tables.reduce((s, t) => s + (t.active_players || 0), 0);

  const query = tableQuery.trim().toLowerCase();
  const filteredTables = tables.filter(t => (filterMode === 'all' || (t.mode || 'inactive') === filterMode) &&
    `table ${t.table_number} ${t.table_name || ''}`.toLowerCase().includes(query));

  if (loading) {
    return (
      <div className="min-h-screen bg-[#040D18] flex items-center justify-center">
        <Loader2 className="w-8 h-8 text-[#86DAFF] animate-spin" />
      </div>
    );
  }

  if (loadError) {
    return <CommanderLayout title="Table Assignments" backHref="/commander/dashboard?card=floor">
      <LoadError message={loadError} onRetry={() => fetchData()} />
    </CommanderLayout>;
  }

  return (
    <CommanderLayout title="Table Assignments" backHref="/commander/dashboard?card=floor">
      <SEOHead
        title="Commander - Table Assignments"
        description="Manage Table Mode Assignments For Cash And Tournament Play."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter']">
        <PageBar
          title="Table Assignments"
          summary="Assign Tables To Cash Games Or Tournaments."
          steps={ASSIGN_STEPS}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => { setBulkMode(v => !v); setBulkSelectedIds([]); }}
              className={`px-3 min-h-[44px] rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition-colors ${
                bulkMode
                  ? 'bg-[#22D3EE]/15 border-[#22D3EE] text-[#22D3EE]'
                  : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2] hover:bg-[#1B3753]'
              }`}
            >
              <Layers className="w-4 h-4" />
              {bulkMode ? 'Done Bulk' : 'Bulk Assign'}
            </button>
            <button
              type="button"
              onClick={() => fetchData()}
              className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]"
              aria-label="Refresh Tables"
            >
              <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
            </button>
          </div>
        </PageBar>

        {/* Success Banner */}
        {success && (
          <div className="mx-4 mt-3 p-3 bg-[#31A24C]/10 border border-[#31A24C]/30 rounded-xl flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Check className="w-4 h-4 text-[#31A24C] flex-shrink-0" />
              <span className="text-xs text-[#31A24C] font-medium">{success}</span>
            </div>
            <button type="button" onClick={() => setSuccess(null)} aria-label="Dismiss Message" className="p-1 text-[#31A24C]">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Actionable Error Banner (including 409 TABLE_OCCUPIED with TD Console link) */}
        {errorInfo && !selectedTable && (
          <div className="mx-4 mt-3 p-3.5 bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
              <span className="text-xs text-[#F2F7FF] font-medium">{errorInfo.message}</span>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              {errorInfo.code === 'TABLE_OCCUPIED' && errorInfo.tournamentId && (
                <button
                  type="button"
                  onClick={() => router.push(`/commander/td/${errorInfo.tournamentId}/tables`)}
                  className="px-3 py-2 rounded-lg bg-[#22D3EE]/15 border border-[#22D3EE]/40 text-[#22D3EE] text-xs font-semibold flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> Open TD Console
                </button>
              )}
              <button
                type="button"
                onClick={() => setErrorInfo(null)}
                aria-label="Dismiss Error"
                className="p-1.5 rounded-lg hover:bg-[#EF4444]/20 text-[#EF4444]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Bulk Tournament Allocation Toolbar */}
        {bulkMode && (
          <div className="mx-4 mt-3 p-4 bg-[#0A1829] border border-[#22D3EE]/40 rounded-2xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-[#22D3EE]">Bulk Table Allocation</p>
                <p className="text-xs text-[#BDD0E2]">
                  {bulkSelectedIds.length ? `${bulkSelectedIds.length} Tables Selected` : 'Select Tables To Assign Or Release.'}{!tournaments.length && ' Open A Tournament To Enable Tournament Assignment.'}
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setBulkSelectedIds(tables.filter(t => t.mode === 'inactive' || !t.mode).map(t => t.id))}
                  className="px-3 py-2 rounded-lg bg-[#132A42] text-xs font-semibold text-[#86DAFF]"
                >
                  Select All Idle
                </button>
                <button
                  type="button"
                  onClick={() => setBulkSelectedIds([])}
                  className="px-3 py-2 rounded-lg bg-[#132A42] text-xs font-semibold text-[#BDD0E2]"
                >
                  Clear
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {tournaments.length > 0 && (
                <select
                  value={bulkTournamentId}
                  onChange={e => setBulkTournamentId(e.target.value)}
                  aria-label="Select Tournament For Bulk Assignment"
                  className="flex-1 min-w-[180px] px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-xs text-white"
                >
                  <option value="" disabled>Choose A Tournament</option>
                  {tournaments.map(t => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              )}
              <button
                type="button"
                disabled={bulkSelectedIds.length === 0 || !bulkTournamentId || bulkWorking}
                onClick={() => reviewBulk('tournament')}
                className="px-4 py-2.5 min-h-[44px] rounded-xl bg-[#0C55C0] text-white text-xs font-semibold disabled:opacity-40 flex items-center gap-1.5"
              >
                {bulkWorking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trophy className="w-3.5 h-3.5" />}
                Assign To Tournament ({bulkSelectedIds.length})
              </button>
              <button
                type="button"
                disabled={bulkSelectedIds.length === 0 || bulkWorking}
                onClick={() => reviewBulk('inactive')}
                className="px-4 py-2.5 min-h-[44px] rounded-xl bg-[#132A42] border border-[#445E77] text-[#BDD0E2] text-xs font-semibold disabled:opacity-40 flex items-center gap-1.5"
              >
                <Power className="w-3.5 h-3.5" /> Release To Inactive
              </button>
            </div>
          </div>
        )}

        {/* Summary Bar */}
        <div className="px-4 py-3 flex gap-2" data-tour="ta-summary">
          <button
            type="button"
            className="flex-1 bg-[#31A24C]/10 border border-[#31A24C]/30 rounded-xl px-3 py-2 text-center"
            onClick={() => setFilterMode(filterMode === 'cash' ? 'all' : 'cash')}
          >
            <p className="text-lg font-bold text-[#31A24C]">{activeCash}</p>
            <p className="text-xs text-[#31A24C]/80">Cash</p>
          </button>
          <button
            type="button"
            className="flex-1 bg-[#22D3EE]/10 border border-[#22D3EE]/30 rounded-xl px-3 py-2 text-center"
            onClick={() => setFilterMode(filterMode === 'tournament' ? 'all' : 'tournament')}
          >
            <p className="text-lg font-bold text-[#22D3EE]">{activeTournament}</p>
            <p className="text-xs text-[#22D3EE]/80">Tournament</p>
          </button>
          <button
            type="button"
            className="flex-1 bg-[#132A42]/50 border border-[#445E77] rounded-xl px-3 py-2 text-center"
            onClick={() => setFilterMode(filterMode === 'inactive' ? 'all' : 'inactive')}
          >
            <p className="text-lg font-bold text-[#BDD0E2]">{inactive}</p>
            <p className="text-xs text-[#BDD0E2]/80">Inactive</p>
          </button>
          <button
            type="button"
            className="flex-1 bg-[#0C55C0]/10 border border-[#1981EC]/30 rounded-xl px-3 py-2 text-center"
            onClick={() => setFilterMode('all')}
          >
            <p className="text-lg font-bold text-[#86DAFF]">{totalPlayers}</p>
            <p className="text-xs text-[#86DAFF]/80">Players</p>
          </button>
        </div>

        {/* Filter Indicator */}
        {filterMode !== 'all' && (
          <div className="mx-4 mb-2 flex items-center justify-between">
            <span className="text-xs text-[#BDD0E2]">
              Showing: <strong className="text-white capitalize">{filterMode}</strong> ({filteredTables.length} Tables)
            </span>
            <button type="button" onClick={() => setFilterMode('all')} className="text-xs text-[#86DAFF] font-semibold">
              Show All
            </button>
          </div>
        )}

        {/* Table Grid */}
        <div className="px-4 pb-3"><input aria-label="Find A Table" placeholder="Find Table By Number Or Name" type="search" value={tableQuery} onChange={event => setTableQuery(event.target.value)} className="w-full max-w-md rounded-lg border border-[#445E77] bg-[#091a2a] px-3 py-2 text-white" /></div>
        {filteredTables.length === 0 && <p role="status" className="px-4 pb-4">No Matching Tables.</p>}
        <div data-tour="ta-grid" className="px-4 pb-6 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {filteredTables.map(table => {
            const mode = table.mode || 'inactive';
            const mc = MODE_COLORS[mode] || MODE_COLORS.inactive;
            const Icon = mc.icon;
            const isClosing = closing === table.id;
            const isBulkChecked = bulkSelectedIds.includes(table.id);

            return (
              <div
                key={table.id}
                onClick={bulkMode ? () => toggleBulkSelect(table.id) : undefined}
                className={`rounded-2xl border-2 overflow-hidden transition-all hover:shadow-lg ${bulkMode ? 'cursor-pointer' : ''}`}
                style={{
                  borderColor: isBulkChecked ? '#22D3EE' : mc.border,
                  background: '#0A1829',
                  fontFamily: 'var(--font-inter), sans-serif',
                }}
              >
                {/* Mode Badge Bar */}
                <div
                  className="px-3 py-1.5 flex items-center justify-between gap-1.5"
                  style={{ background: mode === 'inactive' ? '#2A4560' : `${mc.bg}20` }}
                >
                  <div className="flex items-center gap-1.5">
                    <Icon className="w-3.5 h-3.5" style={{ color: mode === 'inactive' ? '#BDD0E2' : mc.bg }} />
                    <span
                      className="text-xs font-bold uppercase tracking-wider"
                      style={{ color: mode === 'inactive' ? '#BDD0E2' : mc.bg }}
                    >
                      {mc.label}
                    </span>
                  </div>
                  {bulkMode && (
                    isBulkChecked
                      ? <CheckSquare className="w-4 h-4 text-[#22D3EE]" />
                      : <Square className="w-4 h-4 text-[#93A9C0]" />
                  )}
                </div>

                {/* Table Info */}
                <div className="px-3 py-3">
                  <div className="flex items-center justify-between mb-1">
                    <FloorTableNumber number={table.table_number} />
                    {table.table_name && table.table_name !== `Table ${table.table_number}` && (
                      <span className="text-xs text-[#BDD0E2] truncate ml-1">{table.table_name}</span>
                    )}
                  </div>

                  <div className="mb-3">
                    {mode === 'cash' && (
                      <>
                        <p className="text-sm font-semibold text-[#31A24C]">
                          {(table.game_type || 'NLH').toUpperCase()} {table.stakes || ''}
                        </p>
                        <p className="text-xs text-[#BDD0E2]">
                          <Users className="w-3 h-3 inline mr-1" />
                          {table.active_players || 0}/{table.max_seats} Seated
                        </p>
                      </>
                    )}

                    {mode === 'tournament' && (
                      <>
                        <p className="text-xs font-semibold text-[#22D3EE] truncate">
                          {tournaments.find(t => t.id === table.tournament_id)?.name || 'Tournament'}
                        </p>
                        <p className="text-xs text-[#BDD0E2]">
                          {table.active_players || 0}/{table.max_seats} Seated
                        </p>
                      </>
                    )}

                    {mode === 'inactive' && (
                      <p className="text-xs text-[#93A9C0]">{table.max_seats} Seats - Not Assigned</p>
                    )}
                  </div>

                  {/* Quick-Link to Seats or TD Console */}
                  {!bulkMode && mode === 'cash' && (
                    <button
                      type="button"
                      onClick={() => router.push(`/commander/table/${table.id}`)}
                      className="w-full mb-2 py-2 rounded-lg bg-[#132A42] text-[#86DAFF] text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-[#1B3753]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" /> Manage Seats
                    </button>
                  )}
                  {!bulkMode && mode === 'tournament' && table.tournament_id && (
                    <button
                      type="button"
                      onClick={() => router.push(`/commander/td/${table.tournament_id}/tables`)}
                      className="w-full mb-2 py-2 rounded-lg bg-[#22D3EE]/10 border border-[#22D3EE]/30 text-[#22D3EE] text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-[#22D3EE]/20"
                    >
                      <ExternalLink className="w-3.5 h-3.5" /> Open TD Console
                    </button>
                  )}

                  {/* Action Buttons */}
                  {!bulkMode && (
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => openAssign(table)}
                        className="flex-1 min-h-[40px] py-2 rounded-lg bg-[#0C55C0] text-white text-xs font-semibold flex items-center justify-center gap-1.5 active:bg-[#0A4AA8]"
                      >
                        <Table2 className="w-3.5 h-3.5" /> Assign
                      </button>
                      {mode !== 'inactive' && (
                        <button
                          type="button"
                          onClick={() => closeTable(table)}
                          disabled={isClosing}
                          className="min-h-[40px] py-2 px-3 rounded-lg bg-[#EF4444]/10 text-[#EF4444] text-xs font-semibold flex items-center gap-1 active:bg-[#EF4444]/20 disabled:opacity-50"
                        >
                          {isClosing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Power className="w-3.5 h-3.5" />}
                          Close
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {tables.length === 0 && (
            <div className="col-span-full text-center py-16">
              <Table2 className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
              <p className="text-[#BDD0E2]">No Tables Configured</p>
              <p className="text-xs text-[#93A9C0] mt-1">Add Tables In The Tables Section First</p>
            </div>
          )}
        </div>

        {/* Assignment Modal */}
        {selectedTable && (
          <div className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setSelectedTable(null)}>
            <div
              role="dialog"
              aria-modal="true"
              className="bg-[#0A1829] rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[88vh] overflow-y-auto border border-[#445E77]"
              onClick={e => e.stopPropagation()}
            >
              <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] px-5 py-4 flex items-center justify-between z-10">
                <div>
                  <h3 className="text-lg font-bold text-white">Assign Table {selectedTable.table_number}</h3>
                  <p className="text-xs text-[#BDD0E2]">{selectedTable.table_name} · {selectedTable.max_seats} Seats</p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedTable(null)}
                  aria-label="Close Modal"
                  className="p-2 rounded-lg active:bg-[#132A42]"
                >
                  <X className="w-5 h-5 text-[#BDD0E2]" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                {(selectedTable.active_players || 0) > 0 && selectedTable.mode !== 'inactive' && assignMode !== selectedTable.mode && (
                  <div className="p-3 bg-[#22D3EE]/10 border border-[#22D3EE]/30 rounded-xl flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-[#22D3EE] mt-0.5 flex-shrink-0" />
                    <p className="text-xs text-[#22D3EE]">
                      {selectedTable.active_players} Player{selectedTable.active_players !== 1 ? 's Are' : ' Is'} Currently Seated At This Table. Changing Mode Will Affect Active Sessions.
                    </p>
                  </div>
                )}

                {errorInfo && (
                  <div className="p-3.5 bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl space-y-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
                      <span className="text-xs text-[#F2F7FF] font-medium">{errorInfo.message}</span>
                    </div>
                    {errorInfo.code === 'TABLE_OCCUPIED' && errorInfo.tournamentId && (
                      <button
                        type="button"
                        onClick={() => router.push(`/commander/td/${errorInfo.tournamentId}/tables`)}
                        className="w-full py-2.5 rounded-lg bg-[#22D3EE]/15 border border-[#22D3EE]/40 text-[#22D3EE] text-xs font-semibold flex items-center justify-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" /> Break Table In TD Console
                      </button>
                    )}
                  </div>
                )}

                {/* Mode Selection */}
                <div>
                  <p className="text-xs text-[#BDD0E2] mb-2 font-medium uppercase tracking-wider">Table Mode</p>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { mode: 'inactive', label: 'Inactive', icon: Power, color: '#BDD0E2' },
                      { mode: 'cash', label: 'Cash Game', icon: DollarSign, color: '#31A24C' },
                      { mode: 'tournament', label: 'Tournament', icon: Trophy, color: '#22D3EE' },
                    ].map(opt => (
                      <button
                        key={opt.mode}
                        type="button"
                        onClick={() => { setAssignMode(opt.mode); setErrorInfo(null); }}
                        className="py-4 rounded-xl border-2 flex flex-col items-center gap-2 transition-all"
                        style={assignMode === opt.mode
                          ? { borderColor: opt.color, background: `${opt.color}15` }
                          : { borderColor: '#2A4560', background: '#2A456030' }}
                      >
                        <opt.icon className="w-6 h-6" style={{ color: assignMode === opt.mode ? opt.color : '#BDD0E2' }} />
                        <span className="text-xs font-semibold" style={{ color: assignMode === opt.mode ? opt.color : '#BDD0E2' }}>
                          {opt.label}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Cash Game Type & Stakes Picker (Dynamic from /api/commander/game-types) */}
                {assignMode === 'cash' && (
                  <div className="space-y-3 p-4 bg-[#132A42]/50 border border-[#445E77] rounded-xl">
                    <p className="text-xs text-[#31A24C] font-semibold uppercase tracking-wider">
                      Select Cash Game & Stakes
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {effectiveCatalog.map(gt => {
                        const code = String(gt.short_code || 'NLH').toUpperCase();
                        const isPicked = String(cashGameType).toUpperCase() === code && String(cashStakes).trim() === String(gt.stakes || '').trim();
                        return (
                          <button
                            key={gt.id || `${code}-${gt.stakes}`}
                            type="button"
                            onClick={() => {
                              setCashGameType(code);
                              setCashStakes(gt.stakes || '$1/$3');
                            }}
                            className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                              isPicked
                                ? 'bg-[#31A24C]/20 border-[#31A24C] text-[#31A24C]'
                                : 'bg-[#0A1829] border-[#445E77] text-[#F2F7FF] hover:border-[#86DAFF]'
                            }`}
                          >
                            {code} {gt.stakes}
                          </button>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <div>
                        <label className="text-xs text-[#BDD0E2] block mb-1">Game Type *</label>
                        <select
                          value={QUICK_GAME_CODES.includes(String(cashGameType).toUpperCase()) ? String(cashGameType).toUpperCase() : cashGameType}
                          onChange={e => setCashGameType(e.target.value)}
                          className="w-full px-3 py-2.5 bg-[#0A1829] border border-[#5A7590] rounded-xl text-sm text-white focus:outline-none focus:border-[#1981EC]"
                        >
                          {Array.from(new Set([
                            ...QUICK_GAME_CODES,
                            ...effectiveCatalog.map(g => String(g.short_code || '').toUpperCase()).filter(Boolean),
                            String(cashGameType || '').toUpperCase(),
                          ].filter(Boolean))).map(code => (
                            <option key={code} value={code}>{code}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="text-xs text-[#BDD0E2] block mb-1">Stakes *</label>
                        <input
                          type="text"
                          value={cashStakes}
                          onChange={e => setCashStakes(e.target.value)}
                          placeholder="$1/$3"
                          className="w-full px-3 py-2.5 bg-[#0A1829] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1981EC]"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Tournament Selection */}
                {assignMode === 'tournament' && (
                  <div>
                    <p className="text-xs text-[#BDD0E2] mb-2 font-medium">Link Tournament (Optional)</p>
                    {tournaments.length === 0 ? (
                      <div className="p-4 bg-[#132A42]/30 rounded-xl text-center">
                        <Trophy className="w-8 h-8 text-[#7F97B0] mx-auto mb-2" />
                        <p className="text-sm text-[#BDD0E2]">No Active Tournaments</p>
                        <p className="text-xs text-[#93A9C0] mt-1">Table Will Be Marked As Tournament-Ready</p>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {tournaments.map(t => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setSelectedTournament(t.id)}
                            className="w-full text-left px-4 py-3 rounded-xl border-2 transition-all"
                            style={selectedTournament === t.id
                              ? { borderColor: '#22D3EE', background: '#22D3EE15' }
                              : { borderColor: '#2A4560', background: '#2A456030' }}
                          >
                            <p className={`text-sm font-semibold ${selectedTournament === t.id ? 'text-[#22D3EE]' : 'text-white'}`}>
                              {t.name}
                            </p>
                            <p className="text-xs text-[#BDD0E2]">
                              {t.game_type || 'NLH'} · {t.status} · ${t.buyin_amount || 0} Buy-In
                            </p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Save Button */}
                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => { setSelectedTable(null); setErrorInfo(null); }}
                    className="flex-1 py-3.5 min-h-[44px] rounded-xl bg-[#132A42] text-[#F2F7FF] font-semibold active:bg-[#1B3753]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={saveAssignment}
                    disabled={saving || (assignMode === 'cash' && (!String(cashGameType || '').trim() || !String(cashStakes || '').trim()))}
                    className="flex-1 py-3.5 min-h-[44px] rounded-xl bg-[#0C55C0] text-white font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    {saving ? 'Saving...' : 'Save Assignment'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog />
    </CommanderLayout>
  );
}
