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
import { CLUB_ARENA_FELT_SRC, clubArenaRoomStyle } from '../../src/components/commander/shared/ClubArenaTable';
import styles from '../../styles/TableAssignments.module.css';
import FloorTableNumber from '../../src/components/commander/tables/FloorTableNumber';
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Loader2, RefreshCw, Table2, Trophy, DollarSign,
  Power, X, Check, AlertTriangle, ExternalLink, Layers, CheckSquare, Square, Search,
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
import FloorDataStatus from '../../src/components/commander/shared/FloorDataStatus';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import { apiData, asArray, apiError } from '../../src/lib/commander/apiShape';
import { TABLE_MODE_LABELS, planBulkAssignment, describeBulkPlan, parseChangedTables, changedTablesNotice } from '../../src/lib/commander/floorLabels';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import {
  useFloorWriteRecovery,
  FloorWriteRecoveryBanner,
  isNetworkInterruptionError,
} from '../../src/lib/commander/floorReconnectRecovery';
import {
  HARDWARE_SCAN_EVENT,
  isMemberCardScan,
  isStaffBadgeScan,
} from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';

const FloorQuickJumpBar = dynamic(
  () => import('../../src/components/commander/floor/FloorQuickJumpBar'),
  { ssr: false }
);

const MODE_COLORS = {
  inactive: { bg: '#2A4560', border: '#3A5873', text: '#BDD0E2', label: TABLE_MODE_LABELS.inactive, icon: Power },
  cash: { bg: '#1054AE', border: '#22558D', text: '#fff', label: TABLE_MODE_LABELS.cash, icon: DollarSign },
  tournament: { bg: '#1054AE', border: '#1054AE', text: '#fff', label: TABLE_MODE_LABELS.tournament, icon: Trophy },
};

const FALLBACK_GAME_TYPES = [
  { id: 'fb-nlh-13', name: "No Limit Hold'em", short_code: 'NLH', stakes: '$1/$3', color: '#F2F7FF' },
  { id: 'fb-nlh-25', name: "No Limit Hold'em", short_code: 'NLH', stakes: '$2/$5', color: '#F2F7FF' },
  { id: 'fb-plo-12', name: 'Pot Limit Omaha', short_code: 'PLO', stakes: '$1/$2', color: '#F2F7FF' },
  { id: 'fb-plo8-24', name: 'Omaha Hi-Lo', short_code: 'PLO8', stakes: '$2/$4', color: '#EF4444' },
  { id: 'fb-mixed-48', name: 'Mixed Game', short_code: 'MIXED', stakes: '$4/$8', color: '#F2F7FF' },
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
  const lastGood = useLastGoodData();
  const [errorInfo, setErrorInfo] = useState(null); // { message, code, tournamentId }
  const [success, setSuccess] = useState(null);

  // Assignment modal state
  const [selectedTable, setSelectedTable] = useState(null);
  const [assignMode, setAssignMode] = useState('inactive');

  // Direct Hardware QR / Dealer Badge Scanner on Table Assignments
  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;

      if (isStaffBadgeScan(parsed)) {
        if (!selectedTable) return;
        const tNum = Number(selectedTable.table_number || selectedTable.number || 0);
        if (!tNum) return;
        event.preventDefault();
        try {
          const res = await commanderFetch('/api/commander/tables/dealer-scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ qr_code: code, table_number: tNum, venue_id: venueId }),
          });
          const json = await res.json().catch(() => null);
          if (!res.ok || !json?.success) {
            playScanTone('error');
            setErrorInfo(parseApiError(json, 'Could Not Scan Dealer Into Table'));
            return;
          }
          const d = apiData(json);
          const dName = d.dealer_name || d.dealer?.name || 'Dealer';
          playScanTone('success');
          recordScanTelemetry({
            venueId,
            eventType: 'dealer_rotation_qr_scan',
            message: `Assigned Dealer ${dName} To Table ${tNum}`,
            tableNumber: tNum,
          });
          broadcastChange('dealers');
          broadcastChange('tables');
          setSuccess(`Dealer ${dName} Scanned Into Table ${tNum}`);
          assignmentRefresh.current?.refresh?.();
        } catch {
          playScanTone('error');
          setErrorInfo({ code: null, message: 'Network Error Scanning Dealer Badge', tournamentId: null });
        }
        return;
      }

      if (!isMemberCardScan(parsed)) return;
      event.preventDefault();
      try {
        if (selectedTable && selectedTable.status === 'in_use' && assignMode === 'cash') {
          const tNum = Number(selectedTable.table_number || selectedTable.number || 0);
          const seatRes = await commanderFetch('/api/commander/dealer/player-scan-in', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ qr_code: code, table_number: tNum, venue_id: venueId }),
          });
          const seatJson = await seatRes.json().catch(() => null);
          if (seatRes.ok && seatJson?.success) {
            const d = apiData(seatJson);
            playScanTone('success');
            broadcastChange('tables');
            setSuccess(`Seated ${d.player_name || 'Player'} At Table ${tNum} Seat ${d.seat_number || ''}`.trim());
            assignmentRefresh.current?.refresh?.();
            return;
          }
        }
        const scanRes = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
        });
        const scanJson = await scanRes.json().catch(() => null);
        const member = apiData(scanJson).member;
        if (!scanRes.ok || !scanJson?.success || !member?.id) {
          playScanTone('error');
          setErrorInfo(parseApiError(scanJson, 'Member Card Not Recognized'));
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
        if (member.active_table_number != null) {
          playScanTone('success');
          setTableQuery(String(member.active_table_number));
          setFilterMode('all');
          setSuccess(`${fullName} Is Seated At Table ${member.active_table_number}${member.active_seat_number ? ` Seat ${member.active_seat_number}` : ''}`);
        } else {
          playScanTone('alert');
          setSuccess(`${fullName} Is Not Currently Seated - Open A Cash Table Card To Seat By QR`);
        }
      } catch {
        playScanTone('error');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, selectedTable, assignMode]);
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
  const [pitZones, setPitZones] = useState([]);
  const [activeZoneId, setActiveZoneId] = useState('all');
  const [showQuickJump, setShowQuickJump] = useState(false);

  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(null), 3500);
    return () => clearTimeout(t);
  }, [success]);

  const { succeed: markGood, fail: markStale } = lastGood;

  const readAssignments = useCallback(async signal => {
    let snapshot = null;
    try {
      const fetchOpts = { signal };
      const [assignRes, catalogRes] = await Promise.all([
        commanderFetch('/api/commander/table-assignments', fetchOpts),
        commanderFetch('/api/commander/game-types', fetchOpts).catch(() => null),
      ]);

      const assignJson = await assignRes.json().catch(() => ({}));
      if (signal.aborted) return;
      if (!assignRes.ok || !assignJson.success) {
        if (!markStale()) setLoadError(apiError(assignRes, assignJson, 'Table Assignments'));
      } else {
        setLoadError(null);
        const payload = apiData(assignJson);
        const nextTables = asArray(payload.tables);
        setTables(nextTables);
        const tList = asArray(payload.tournaments);
        setTournaments(tList);
        setBulkTournamentId(prev => tList.some(t => t.id === prev) ? prev : '');
        setBulkSelectedIds(prev => prev.filter(id => nextTables.some(table => table.id === id)));
        markGood();
        snapshot = { tables: nextTables, tournaments: tList };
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
        if (!markStale()) setLoadError('Could Not Load Table Assignments');
      }
    } finally {
      if (!signal.aborted) setLoading(false);
    }
    return snapshot;
  }, [markGood, markStale]);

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

  const writeRecovery = useFloorWriteRecovery({
    onReconcile: async () => {
      await fetchData();
      return { confirmed: false, message: 'Assignments Refreshed - Confirm Table Status Or Tap Retry Action' };
    },
  });

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    commanderFetch(`/api/commander/floor/presets?kind=map_annotations&venue_id=${venueId}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((json) => {
        if (!ctrl.signal.aborted && json?.success) {
          setPitZones(asArray(apiData(json)?.floor_map_annotations?.zones));
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [venueId]);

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
      if (isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: `Assign Table ${selectedTable.table_number}`,
          operationKey: `assign:${selectedTable.id}:${assignMode}`,
          meta: { kind: 'assign' },
        });
      } else {
        setErrorInfo({ code: null, message: 'Failed To Save Assignment', tournamentId: null });
      }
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
      if (isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: `Close Table ${table.table_number}`,
          operationKey: `close:${table.id}`,
          meta: { kind: 'close', table },
        });
      } else {
        setErrorInfo({ code: null, message: 'Action Failed. Please Check Your Connection And Try Again.', tournamentId: null });
      }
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
        const fresh = await fetchData();
        const changed = parseChangedTables(json);
        if (changed.length && fresh?.tables) {
          // A table moved on since the preview: say which one inside the dialog
          // and show the preview again from the room as it is now.
          reviewBulk(mode, { tables: fresh.tables, tournaments: fresh.tournaments, notice: changedTablesNotice(changed) });
          return;
        }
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
        const details = conflictList
          .map((c) => {
            const prefix = c?.table_number != null ? `Table ${c.table_number}: ` : '';
            const m = c?.error?.message || 'Could Not Be Updated';
            return m.startsWith('Table ') ? m : `${prefix}${m}`;
          })
          .filter(Boolean);
        const summary = details.length > 0 ? details.join(' · ') : `${conflictList.length} Table(s) Could Not Be Updated`;
        setErrorInfo({
          code: firstConflict?.error?.code || 'TABLE_OCCUPIED',
          message: `Updated ${updatedCount} Table(s). Skipped ${conflictList.length}: ${summary}`,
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
      if (isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Bulk Table Assignment',
          operationKey: `bulk:${mode}:${bulkSelectedIds.length}`,
          meta: { kind: 'bulk', mode, body },
        });
      } else {
        setErrorInfo({ code: null, message: 'Bulk Action Failed. Please Try Again.', tournamentId: null });
      }
    } finally {
      setBulkWorking(false);
    }
  };

  const reviewBulk = (mode, retry = null) => {
    const roomTables = retry?.tables || tables;
    const roomTournaments = retry?.tournaments || tournaments;
    const selected = roomTables.filter(t => bulkSelectedIds.includes(t.id));
    if (!selected.length || (bulkWorking && !retry)) return;
    const tournament = roomTournaments.find(t => t.id === bulkTournamentId);
    if (mode === 'tournament' && !tournament) {
      if (retry) setErrorInfo({ code: null, message: `${retry.notice} The Tournament Is No Longer Available.`, tournamentId: null });
      return;
    }
    const plan = planBulkAssignment(selected, mode, tournament, roomTournaments);
    if (!plan.changes.length) {
      const message = `${describeBulkPlan(plan)} Nothing To Apply.`;
      setErrorInfo({ code: null, message: retry ? `${retry.notice} ${message}` : message, tournamentId: null });
      return;
    }
    const changing = plan.changes.map(c => c.table);
    const body = { table_ids: changing.map(t => t.id), mode, tournament_id: mode === 'tournament' ? tournament.id : null,
      expected: Object.fromEntries(changing.map(t => [t.id, t.assignment_snapshot])) };
    body.request_id = floorOperationKey(venueId, 'allocate', body);
    const preview = describeBulkPlan(plan);
    requestConfirm({
      title: retry ? 'Tables Changed' : 'Review Assignments',
      message: retry ? `${retry.notice} ${preview}` : preview,
      confirmLabel: 'Apply Assignments',
      cancelLabel: 'Cancel',
      onConfirm: () => runBulkAction(mode, body),
    });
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
  const activeZone = activeZoneId && activeZoneId !== 'all'
    ? pitZones.find((z) => String(z.id) === String(activeZoneId)) || null
    : null;
  const activeZoneSet = activeZone ? new Set(asArray(activeZone.table_numbers).map(Number)) : null;
  const assignedAllZonesSet = activeZoneId === 'unassigned'
    ? new Set(pitZones.flatMap((z) => asArray(z.table_numbers).map(Number)))
    : null;
  const filteredTables = tables.filter((t) => {
    const tNum = Number(t.table_number ?? t.number);
    if (activeZoneSet && !activeZoneSet.has(tNum)) return false;
    if (assignedAllZonesSet && assignedAllZonesSet.has(tNum)) return false;
    return (filterMode === 'all' || (t.mode || 'inactive') === filterMode)
      && `table ${t.table_number} ${t.table_name || ''}`.toLowerCase().includes(query);
  });

  if (loading) {
    return (
      <CommanderLayout title="Table Assignments" backHref="/commander/dashboard?card=floor">
        <div className="min-h-screen bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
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
      <div className={styles.page}>
        <PageBar
          title="Table Assignments"
          summary="Assign Tables To Cash Games Or Tournaments."
          steps={ASSIGN_STEPS}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-1.5">
            <SatinButton
              variant="secondary"
              onClick={() => setShowQuickJump(true)}
              aria-label="Quick Jump Bar"
              style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}
            >
              <Search className="w-4 h-4" aria-hidden="true" /> Quick Jump
            </SatinButton>
            <SatinButton variant={bulkMode ? 'primary' : 'secondary'}
              type="button"
              aria-pressed={bulkMode}
              onClick={() => { setBulkMode(v => !v); setBulkSelectedIds([]); }}
              className={`px-3 min-h-[44px] rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition-colors ${
                bulkMode
                  ? 'border-[#1054AE] text-[#F2F7FF]'
                  : 'border-[#445E77] text-[#BDD0E2] hover:bg-[#1B3753]'
              }`}
            >
              <Layers className="w-4 h-4" />
              {bulkMode ? 'Done Bulk' : 'Bulk Assign'}
            </SatinButton>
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

        <FloorDataStatus lastGood={lastGood} onRetry={() => fetchData()} />

        {writeRecovery.state && (
          <div className="mx-4 mt-3">
            <FloorWriteRecoveryBanner
              state={writeRecovery.state}
              onRetry={(st) => {
                writeRecovery.clear();
                if (st?.meta?.kind === 'assign') saveAssignment();
                else if (st?.meta?.kind === 'close' && st.meta.table) executeCloseTable(st.meta.table);
                else if (st?.meta?.kind === 'bulk' && st.meta.body) runBulkAction(st.meta.mode, st.meta.body);
                else fetchData();
              }}
              onDismiss={writeRecovery.dismiss}
            />
          </div>
        )}

        {/* Pit Zone Filter Pills (from /api/commander/floor/presets) */}
        {pitZones.length > 0 && (
          <div
            role="group"
            aria-label="Filter Assignments By Pit Zone"
            className="mx-4 mt-3 flex flex-wrap items-center gap-1.5"
          >
            <span className="text-xs font-bold uppercase text-[#F2F7FF] mr-1">Pit Zones:</span>
            <SatinChip
              selected={activeZoneId === 'all'}
              onClick={() => setActiveZoneId('all')}
              style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
            >
              All Zones
            </SatinChip>
            {pitZones.map((z) => (
              <SatinChip
                key={z.id}
                selected={activeZoneId === z.id}
                onClick={() => setActiveZoneId(z.id)}
                style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
              >
                {z.name}
              </SatinChip>
            ))}
            <SatinChip
              selected={activeZoneId === 'unassigned'}
              onClick={() => setActiveZoneId('unassigned')}
              style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
            >
              Unassigned
            </SatinChip>
          </div>
        )}

        {/* Success Banner */}
        {success && (
          <div className="mx-4 mt-3 p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Check className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
              <span className="text-xs text-[#F2F7FF] font-medium">{success}</span>
            </div>
            <button type="button" onClick={() => setSuccess(null)} aria-label="Dismiss Message" className="p-1 text-[#F2F7FF]">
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
                <SatinButton variant="primary"
                  type="button"
                  onClick={() => router.push(`/commander/td/${errorInfo.tournamentId}/tables`)}
                  className="px-3 py-2 rounded-lg border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> Open TD Console
                </SatinButton>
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
          <div className="mx-4 mt-3 p-4 bg-[#0A1829] border border-[#1054AE]/40 rounded-2xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-[#F2F7FF]">Bulk Table Allocation</p>
                <p className="text-xs text-[#BDD0E2]">
                  {bulkSelectedIds.length ? `${bulkSelectedIds.length} Tables Selected` : 'Select Tables To Assign Or Release.'}{!tournaments.length && ' Open A Tournament To Enable Tournament Assignment.'}
                </p>
              </div>
              <div className="flex gap-2">
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => setBulkSelectedIds(tables.filter(t => t.mode === 'inactive' || !t.mode).map(t => t.id))}
                  className="px-3 py-2 rounded-lg text-xs font-semibold text-[#F2F7FF]"
                >
                  Select All Idle
                </SatinButton>
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => setBulkSelectedIds([])}
                  className="px-3 py-2 rounded-lg text-xs font-semibold text-[#BDD0E2]"
                >
                  Clear
                </SatinButton>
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
              <SatinButton variant="primary"
                type="button"
                disabled={bulkSelectedIds.length === 0 || !bulkTournamentId || bulkWorking}
                onClick={() => reviewBulk('tournament')}
                className="px-4 py-2.5 min-h-[44px] rounded-xl text-white text-xs font-semibold disabled:opacity-40 flex items-center gap-1.5"
              >
                {bulkWorking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trophy className="w-3.5 h-3.5" />}
                Assign To Tournament ({bulkSelectedIds.length})
              </SatinButton>
              <SatinButton variant="secondary"
                type="button"
                disabled={bulkSelectedIds.length === 0 || bulkWorking}
                onClick={() => reviewBulk('inactive')}
                className="px-4 py-2.5 min-h-[44px] rounded-xl border border-[#445E77] text-[#BDD0E2] text-xs font-semibold disabled:opacity-40 flex items-center gap-1.5"
              >
                <Power className="w-3.5 h-3.5" /> Release To Inactive
              </SatinButton>
            </div>
          </div>
        )}

        <div className={styles.summary} data-tour="ta-summary" aria-label="Table Summary">
          {[
            ['cash', 'Cash', activeCash], ['tournament', 'Tournament', activeTournament],
            ['inactive', 'Inactive', inactive], ['all', 'Players', totalPlayers],
          ].map(([mode, label, count]) => (
            <button
              key={mode}
              type="button"
              className={styles.metric}
              data-mode={mode}
              aria-pressed={mode === 'all' ? undefined : filterMode === mode}
              onClick={() => setFilterMode(filterMode === mode ? 'all' : mode)}
            >
              <strong>{count}</strong><span>{label}</span>
            </button>
          ))}
        </div>

        {/* Filter Indicator */}
        {filterMode !== 'all' && (
          <div className="mx-4 mb-2 flex items-center justify-between">
            <span className="text-xs text-[#BDD0E2]">
              Showing: <strong className="text-white capitalize">{filterMode}</strong> ({filteredTables.length} Tables)
            </span>
            <button type="button" onClick={() => setFilterMode('all')} className="text-xs text-[#F2F7FF] font-semibold">
              Show All
            </button>
          </div>
        )}

        <div className={styles.search}>
          <Search size={19} aria-hidden="true" />
          <input aria-label="Find A Table" placeholder="Find Table By Number Or Name" type="search" value={tableQuery}
            onChange={event => setTableQuery(event.target.value)} />
        </div>
        {tables.length > 0 && filteredTables.length === 0 && <p role="status" className="px-4 pb-4">No Matching Tables.</p>}
        <div data-tour="ta-grid" className={styles.grid}>
          {filteredTables.map(table => {
            const mode = table.mode || 'inactive';
            const mc = MODE_COLORS[mode] || MODE_COLORS.inactive;
            const Icon = mc.icon;
            const isClosing = closing === table.id;
            const isBulkChecked = bulkSelectedIds.includes(table.id);
            const capacity = Number(table.max_seats) || 0;
            const occupied = Number(table.active_players) || 0;
            const game = mode === 'tournament'
              ? tournaments.find(t => t.id === table.tournament_id)?.name || 'Tournament'
              : mode === 'cash' ? [(table.game_type || 'NLH').toUpperCase(), table.stakes].filter(Boolean).join(' ') : 'Not Assigned';
            return (
              <div key={table.id} className={styles.card} data-mode={mode} data-selected={isBulkChecked || undefined}>
                <div className={styles.stage} style={clubArenaRoomStyle()}>
                  <div className={styles.stageTop}>
                    <span className={styles.mode}><Icon size={14} aria-hidden="true" />{mc.label}</span>
                    {bulkMode && (isBulkChecked ? <CheckSquare size={19} /> : <Square size={19} />)}
                  </div>
                  <div className={styles.table}>
                    <img src={CLUB_ARENA_FELT_SRC} alt="" width="999" height="580" decoding="async" />
                    <div className={styles.number}><FloorTableNumber number={table.table_number} /></div>
                  </div>
                </div>
                <div className={styles.contents}>
                  <div className={styles.game}>
                    <strong>{game}</strong>
                    {table.table_name && table.table_name !== `Table ${table.table_number}` &&
                      <span>{table.table_name}</span>}
                  </div>
                  <div className={styles.seats}>
                    <span><strong>{occupied}</strong> / {capacity} Seated</span>
                    <span>{mode === 'inactive' ? 'Off Floor' : `${Math.max(0, capacity - occupied)} Open`}</span>
                  </div>
                  <div className={styles.capacity} aria-hidden="true" style={{ '--segments': Math.max(1, capacity) }}>
                    <span style={{ width: `${capacity ? Math.min(100, occupied / capacity * 100) : 0}%` }} />
                  </div>
                  {!bulkMode && (
                    <div className={styles.actions}>
                      <button type="button" onClick={() => openAssign(table)} className="cmd-btn-primary">Assign</button>
                      {mode === 'cash' && (
                        <button type="button" onClick={() => router.push(`/commander/table/${table.id}`)}
                          className="cmd-btn-secondary">Manage Seats</button>
                      )}
                      {mode === 'tournament' && table.tournament_id && (
                        <button type="button" onClick={() => router.push(`/commander/td/${table.tournament_id}/tables`)}
                          className="cmd-btn-secondary">Open TD Console</button>
                      )}
                      {mode !== 'inactive' && (
                        <button type="button" onClick={() => closeTable(table)} disabled={isClosing} className={styles.close}>
                          {isClosing && <Loader2 aria-hidden="true" size={14} className="animate-spin" />}Close
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {bulkMode && <button type="button" aria-label={`Select Table ${table.table_number}`}
                  aria-pressed={isBulkChecked} className={styles.selectCard}
                  onClick={() => toggleBulkSelect(table.id)} />}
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
              aria-labelledby="table-assignment-title"
              className={styles.dialog}
              onClick={e => e.stopPropagation()}
            >
              <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] px-5 py-4 flex items-center justify-between z-10">
                <div>
                  <h3 id="table-assignment-title" className="text-lg font-bold text-white">Assign Table {selectedTable.table_number}</h3>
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
                  <div className="p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-[#F2F7FF] mt-0.5 flex-shrink-0" />
                    <p className="text-xs text-[#F2F7FF]">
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
                      <SatinButton variant="primary"
                        type="button"
                        onClick={() => router.push(`/commander/td/${errorInfo.tournamentId}/tables`)}
                        className="w-full py-2.5 rounded-lg border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" /> Break Table In TD Console
                      </SatinButton>
                    )}
                  </div>
                )}

                {/* Mode Selection */}
                <div>
                  <p className="text-xs text-[#BDD0E2] mb-2 font-medium uppercase tracking-wider">Table Mode</p>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { mode: 'inactive', label: 'Inactive', icon: Power, color: '#BDD0E2' },
                      { mode: 'cash', label: 'Cash Game', icon: DollarSign, color: '#F2F7FF' },
                      { mode: 'tournament', label: 'Tournament', icon: Trophy, color: '#F2F7FF' },
                    ].map(opt => (
                      <button
                        key={opt.mode}
                        type="button"
                        aria-pressed={assignMode === opt.mode}
                        onClick={() => { setAssignMode(opt.mode); setErrorInfo(null); }}
                        className={`cmd-btn-secondary ${styles.modeButton}`}
                        style={assignMode === opt.mode
                          ? { borderColor: opt.color }
                          : undefined}
                      >
                        <opt.icon className="w-6 h-6" style={{ color: assignMode === opt.mode ? '#F2F7FF' : '#BDD0E2' }} />
                        <span className="text-xs font-semibold" style={{ color: assignMode === opt.mode ? '#F2F7FF' : '#BDD0E2' }}>
                          {opt.label}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Cash Game Type & Stakes Picker (Dynamic from /api/commander/game-types) */}
                {assignMode === 'cash' && (
                  <div className="space-y-3 p-4 bg-[#132A42]/50 border border-[#445E77] rounded-xl">
                    <p className="text-xs text-[#F2F7FF] font-semibold uppercase tracking-wider">
                      Select Cash Game & Stakes
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {effectiveCatalog.map(gt => {
                        const code = String(gt.short_code || 'NLH').toUpperCase();
                        const isPicked = String(cashGameType).toUpperCase() === code && String(cashStakes).trim() === String(gt.stakes || '').trim();
                        return (
                          <SatinButton variant="primary"
                            key={gt.id || `${code}-${gt.stakes}`}
                            aria-pressed={isPicked}
                            type="button"
                            onClick={() => {
                              setCashGameType(code);
                              setCashStakes(gt.stakes || '$1/$3');
                            }}
                            className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                              isPicked
                                ? 'border-[#1054AE] text-[#F2F7FF]'
                                : 'border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE]'
                            }`}
                          >
                            {code} {gt.stakes}
                          </SatinButton>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <div>
                        <label htmlFor="assignment-game" className="text-xs text-[#BDD0E2] block mb-1">Game Type *</label>
                        <select id="assignment-game"
                          value={QUICK_GAME_CODES.includes(String(cashGameType).toUpperCase()) ? String(cashGameType).toUpperCase() : cashGameType}
                          onChange={e => setCashGameType(e.target.value)}
                          className="w-full px-3 py-2.5 bg-[#0A1829] border border-[#5A7590] rounded-xl text-sm text-white focus:outline-none focus:border-[#1054AE]"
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
                        <label htmlFor="assignment-stakes" className="text-xs text-[#BDD0E2] block mb-1">Stakes *</label>
                        <input
                          id="assignment-stakes" type="text"
                          value={cashStakes}
                          onChange={e => setCashStakes(e.target.value)}
                          placeholder="$1/$3"
                          className="w-full px-3 py-2.5 bg-[#0A1829] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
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
                            aria-pressed={selectedTournament === t.id}
                            onClick={() => setSelectedTournament(t.id)}
                            className="w-full text-left px-4 py-3 rounded-xl border-2 transition-all"
                            style={selectedTournament === t.id
                              ? { borderColor: '#1054AE', background: '#1054AE15' }
                              : { borderColor: '#2A4560', background: '#2A456030' }}
                          >
                            <p className={`text-sm font-semibold ${selectedTournament === t.id ? 'text-[#F2F7FF]' : 'text-white'}`}>
                              {t.name}
                            </p>
                            <p className="text-xs text-[#BDD0E2]">
                              {t.game_type || 'NLH'} · {String(t.status || '').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase())} · ${t.buyin_amount || 0} Buy-In
                            </p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Save Button */}
                <div className="flex gap-3 pt-2">
                  <SatinButton variant="secondary"
                    type="button"
                    onClick={() => { setSelectedTable(null); setErrorInfo(null); }}
                    className="flex-1 py-3.5 min-h-[44px] rounded-xl text-[#F2F7FF] font-semibold active:bg-[#1B3753]"
                  >
                    Cancel
                  </SatinButton>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={saveAssignment}
                    disabled={saving || (assignMode === 'cash' && (!String(cashGameType || '').trim() || !String(cashStakes || '').trim()))}
                    className="flex-1 py-3.5 min-h-[44px] rounded-xl text-white font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    {saving ? 'Saving...' : 'Save Assignment'}
                  </SatinButton>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      <FloorQuickJumpBar
        open={showQuickJump}
        onOpenChange={setShowQuickJump}
        tables={tables}
      />

      <ConfirmDialog />
    </CommanderLayout>
  );
}
