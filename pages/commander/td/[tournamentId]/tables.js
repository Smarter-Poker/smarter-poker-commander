import { useDirectorTables } from '../../../../src/hooks/useDirectorTables';
import useTournamentToolSwitches from '../../../../src/hooks/useTournamentToolSwitches';
import styles from '../../../../styles/Director.module.css';
import { DirectorNav, PhotoKey } from '../../../../src/components/commander/td/DirectorUI';
/**
 * Tournament Director - Tables Map
 * /commander/td/[tournamentId]/tables
 * Visual floor map showing all tournament tables as ovals
 * Seat dots: filled (occupied) / empty, color-coded by balance status
 * Tap table -> detail modal with player list, chip counts, break button
 */
import { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { returnToPreviousPage } from '../../../../src/lib/commander/returnToPreviousPage';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
const MysteryChestOverlay = dynamic(() => import('../../../../src/components/commander/MysteryChestOverlay'), { ssr: false });
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import ConnectionPill from '../../../../src/components/commander/shared/ConnectionPill';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import { Trophy, LayoutGrid, Users, Monitor, Loader2, RefreshCw, X, ArrowRightLeft, AlertTriangle, Printer, UserX, DollarSign, FileText, Shuffle, Coins, Scale, CheckCircle2, Wrench, Star, ListOrdered, GitMerge, Radar, UserPlus, Shield, Plus } from 'lucide-react';
import { busEmit } from '../../../../src/engine/EventBus';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { buildThermalReceiptsForJob, printSeatChangeCards } from '../../../../src/lib/commander/receiptTemplates';
import { getStaffData, getVenueId } from '../../../../src/lib/commander/clientAuth';
import {
  HARDWARE_SCAN_EVENT,
  isMemberCardScan,
  isStaffBadgeScan,
} from '../../../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../../src/lib/commander/scanFeedback';
import { useConfirmAction } from "../../../../src/components/commander/shared/ConfirmModal";
import PageBar from '../../../../src/components/commander/shared/PageBar';
import { useDirectorFloorSafety } from '../../../../src/hooks/useDirectorFloorSafety';
import DirectorSeatingRecovery from '../../../../src/components/commander/tournaments/DirectorSeatingRecovery';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../../src/lib/commander/apiShape';
import { calculateOverlayRadar, pickNextAlternateToSeat } from '../../../../src/lib/commander/tournamentMath';
import { computeTableBreakingOrder } from '../../../../src/lib/commander/tournamentAnalytics';
import { buildKeepApartAvoidancePlan } from '../../../../src/lib/commander/tournamentOperationsWave3';
import { floorOperationKey, finishFloorOperation } from '../../../../src/lib/commander/floorOperationKey';
import { SatinPanel, SatinButton, SatinDialog } from '../../../../src/components/commander/shared/Satin';
const FloorDesk = dynamic(() => import('../../../../src/components/commander/td/FloorDesk'), { ssr: false });

const FlightMergeModal = dynamic(
  () => import('../../../../src/components/commander/td/FlightMergeModal'),
  { ssr: false }
);
const Wave5TdOperationsPanels = dynamic(
  () => import('../../../../src/components/commander/td/Wave5TdOperationsPanels'),
  { ssr: false }
);

const extractErrorMessage = (err, fallback = 'Action Failed. Please Try Again.') =>
  typeof err === 'string' ? err : err?.message || fallback;

function formatBreakOrdinal(position) {
  if (position === 1) return 'Break 1st';
  if (position === 2) return 'Break 2nd';
  if (position === 3) return 'Break 3rd';
  return `Break #${position}`;
}


const COLOR_MAP = {
  green: { bg: 'bg-[#1054AE]/15', border: 'border-[#1054AE]/40', dot: 'bg-[#0C55C0]', text: 'text-[#F2F7FF]' },
  yellow: { bg: 'bg-[#1054AE]/15', border: 'border-[#1054AE]/40', dot: 'bg-[#1054AE]', text: 'text-[#F2F7FF]' },
  red: { bg: 'bg-[#EF4444]/15', border: 'border-[#EF4444]/40', dot: 'bg-[#EF4444]', text: 'text-[#EF4444]' },
  blue: { bg: 'bg-[#0C55C0]/15', border: 'border-[#1054AE]/40', dot: 'bg-[#0C55C0]', text: 'text-[#F2F7FF]' },
  grey: { bg: 'bg-[#132A42]/30', border: 'border-[#445E77]', dot: 'bg-[#132A42]', text: 'text-[#BDD0E2]' } };

function formatChips(n) {
  if (!n) return '0';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'K';
  return n.toLocaleString();
}

function isPlayerPendingVerify(player) {
  if (!player) return false;
  if (typeof player.pending_verification === 'boolean') return player.pending_verification;
  if (typeof player.verified === 'boolean') return !player.verified && player.status !== 'eliminated';
  return (player.status === 'seated' || (player.status === 'registered' && player.table_number != null))
    && !player.verified_at
    && !player.metadata?.verified_at;
}

function isPlayerIncomingMove(player) {
  if (!player) return false;
  return Boolean(player.incoming_move || player.metadata?.incoming_move);
}

function isPlayerBlindedOff(player) {
  if (!player) return false;
  return Boolean(player.absent_marked || player.is_absent || player.blinded_off || player.metadata?.absent_marked);
}

function getSeatPositions(maxSeats) {
  const positions = [];
  for (let i = 0; i < maxSeats; i++) {
    const angle = (i / maxSeats) * 2 * Math.PI - Math.PI / 2;
    const rx = 44;
    const ry = 41;
    positions.push({
      x: 50 + Math.cos(angle) * rx,
      y: 50 + Math.sin(angle) * ry,
      seat: i + 1
    });
  }
  return positions;
}

export default function TDTablesMap() {

  // ── Toast auto-dismiss ──
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-tables'); }, []);
  const router = useRouter();
  const [task, setTask] = useState(null);
  const { tournamentId, table: queryTable } = router.query;
  const deepLinkedTableRef = useRef(null);
  const safety = useDirectorFloorSafety(tournamentId);
  const { confirmFloor, forgetFloor } = safety;
  const [floor, setFloor] = useState(null);
  const room = useDirectorTables(tournamentId, floor);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [selectedTable, setSelectedTable] = useState(null);
  const [actionLoading, setActionLoading] = useState(null);
  const [breakPlan, setBreakPlan] = useState(null);
  const autoBreak = breakPlan?.tournamentId === tournamentId ? breakPlan?.data : null;
  const [breakExecuting, setBreakExecuting] = useState(false);
  const [confirmAction, setConfirmAction] = useState(null);
  const [seatDrawResults, setSeatDrawResults] = useState(null);
  // ── Balance Tables (balance-suggest -> review sheet -> balance-execute) ──
  const [balanceSuggestion, setBalanceSuggestion] = useState(null);
  const [balanceMeta, setBalanceMeta] = useState(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [balanceExecuting, setBalanceExecuting] = useState(false);
  const [balanceFailures, setBalanceFailures] = useState([]);
  // Wave 3: Keep-Apart Anti-Collusion Pair Manager & Final Table Media Sheet
  const [keepApartOpen, setKeepApartOpen] = useState(false);
  const toolSwitches = useTournamentToolSwitches();
  const [keepApartPlayerA, setKeepApartPlayerA] = useState('');
  const [keepApartPlayerB, setKeepApartPlayerB] = useState('');
  const [savingKeepApart, setSavingKeepApart] = useState(false);
  const [printingMediaSheet, setPrintingMediaSheet] = useState(false);
  // ── Seat Conflict Repair (seat-conflicts GET -> plan sheet -> POST) ──
  const [conflictPlan, setConflictPlan] = useState(null);
  const [conflictLoading, setConflictLoading] = useState(null);
  const [conflictExecuting, setConflictExecuting] = useState(false);
  const [conflictResult, setConflictResult] = useState(null);
  // ── Break Order Queue + Post-Break Reprint Summary ──
  const [breakOrderBusy, setBreakOrderBusy] = useState(false);
  const [lastBreakReceipts, setLastBreakReceipts] = useState(null);
  const [flightModalOpen, setFlightModalOpen] = useState(false);
  const [floorFetchedAtMs, setFloorFetchedAtMs] = useState(0);
  const [seatingAlternate, setSeatingAlternate] = useState(false);
  const [verifyingTableNum, setVerifyingTableNum] = useState(null);

  // ── Toast notification state ──
  const [toast, setToast] = useState(null);

  // ── Toast auto-dismiss ──
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Direct Hardware QR / Dealer Badge Scanner on TD Tables Map
  useEffect(() => {
    if (!tournamentId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed) return;
      const vid = floor?.tournament?.venue_id || getVenueId();
      const code = parsed.code || parsed.raw;
      if (!code) return;

      if (isStaffBadgeScan(parsed)) {
        if (!selectedTable?.table_number) return;
        event.preventDefault();
        try {
          const res = await commanderFetch('/api/commander/tables/dealer-scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              qr_code: code,
              table_number: Number(selectedTable.table_number),
              ...(vid ? { venue_id: vid } : {}),
            }),
          });
          const json = await readJson(res);
          if (!res.ok || !json?.success) {
            playScanTone('error');
            setToast({ type: 'error', text: apiError(json, 'Could Not Scan Dealer Into Table') });
            return;
          }
          const d = apiData(json);
          const dName = d.dealer_name || d.dealer?.name || 'Dealer';
          playScanTone('success');
          broadcastChange('dealers');
          broadcastChange('tables');
          setToast({ type: 'success', text: `Dealer ${dName} Scanned Into Table ${selectedTable.table_number}` });
        } catch {
          playScanTone('error');
          setToast({ type: 'error', text: 'Network Error Scanning Dealer Badge' });
        }
        return;
      }

      if (!isMemberCardScan(parsed) || !vid) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          setToast({ type: 'error', text: apiError(json, 'Member Card Not Found') });
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
        const normName = fullName.toLowerCase();
        const targetIds = new Set([member.id, member.user_id].filter(Boolean).map(String));
        let matchedTable = null;
        let matchedSeat = null;
        for (const t of asArray(floor?.tables)) {
          const found = asArray(t?.players).find((p) => {
            const pUid = p.user_id || p.player_id;
            if (pUid && targetIds.has(String(pUid))) return true;
            if (p.member_id && targetIds.has(String(p.member_id))) return true;
            return normName && String(p.player_name || '').trim().toLowerCase() === normName;
          });
          if (found) {
            matchedTable = t;
            matchedSeat = found.seat_number || null;
            break;
          }
        }
        if (matchedTable) {
          playScanTone('success');
          setSelectedTable(matchedTable);
          recordScanTelemetry({
            venueId: vid,
            eventType: 'td_qr_scan',
            message: `TD Tables QR Jump: ${fullName} -> Table ${matchedTable.table_number}`,
            memberId: member.id,
            tableNumber: Number(matchedTable.table_number),
          });
          setToast({
            type: 'success',
            text: `${fullName} Seated At Table ${matchedTable.table_number}${matchedSeat ? ` Seat ${matchedSeat}` : ''}`,
          });
        } else {
          playScanTone('alert');
          setToast({ type: 'error', text: `${fullName} Does Not Hold An Active Table Seat In This Tournament` });
        }
      } catch {
        playScanTone('error');
        setToast({ type: 'error', text: 'Could Not Look Up Tournament Seat' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [tournamentId, floor, selectedTable]);

  const floorRead = useRef(0);
  const fetchFloor = useCallback(async (signal) => {
    const sequence = ++floorRead.current;
    const current = () => sequence === floorRead.current && !signal?.aborted;
    if (!router.isReady) return null;
    if (!tournamentId) return;
    try {
      const headers = { };
      const fetchOpts = signal ? { headers, signal } : { headers };
      const [floorRes, breakRes, balanceSuggestRes] = await Promise.all([
        commanderFetch(
          `/api/commander/tournaments/${tournamentId}/floor-view?include=tournament,stats,alerts,tables,entries`,
          fetchOpts
        ),
        commanderFetch(`/api/commander/tournaments/${tournamentId}/auto-break`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/tournaments/${tournamentId}/balance-suggest`, fetchOpts).catch(() => null)
      ]);
      const json = await readJson(floorRes);
      if (!current()) return false;
      if (apiFailed(floorRes, json) || !json?.success || !confirmFloor(apiData(json))) {
        if ([401, 403, 404].includes(floorRes.status)) { forgetFloor(); setFloor(null); }
        setBreakPlan(null);
        setBalanceMeta(null);
        setLoadError(apiError(floorRes, json, 'Table Map'));
        return false;
      } else {
        setFloor(apiData(json));
        setFloorFetchedAtMs(Date.now());
        setLoadError(null);
      }
      const breakJson = breakRes?.ok ? await readJson(breakRes) : null;
      const balanceSuggestJson = balanceSuggestRes?.ok ? await readJson(balanceSuggestRes) : null;
      if (!current()) return false;
      setBreakPlan(breakJson?.success ? { tournamentId, data: apiData(breakJson) } : null);
      setBalanceMeta(balanceSuggestJson?.success ? apiData(balanceSuggestJson) : null);
      return true;
    } catch (err) {
      if (current() && err?.name !== 'AbortError') {
        console.warn(err);
        setBreakPlan(null);
        setLoadError('Could Not Load Table Map. Please Try Again.');
      }
    }
    finally { if (current()) setLoading(false); }
  }, [router.isReady, tournamentId, confirmFloor, forgetFloor]);

  // Realtime first. The 30s fallback poll is unchanged while the channel is
  // unproven or broken, and stretches to 5 minutes only once the channel has
  // actually delivered an event to this screen.
  const conn = useTournamentRealtime(tournamentId, () => fetchFloor(), { poll: true });
  useEffect(() => {
    const controller = new AbortController();
    fetchFloor(controller.signal);
    return () => { controller.abort(); };
  }, [fetchFloor]);

  // Keep open Table Detail Modal synchronized with refreshed floor data
  useEffect(() => {
    if (!selectedTable || !floor?.tables) return;
    const fresh = floor.tables.find((t) => Number(t.table_number) === Number(selectedTable.table_number));
    if (!fresh) setSelectedTable(null);
    if (fresh && fresh !== selectedTable) {
      setSelectedTable(fresh);
    }
  }, [floor, selectedTable]);

  // Honor ?table= deep-link once when floor tables load
  useEffect(() => {
    if (!queryTable || !floor?.tables?.length) return;
    const key = String(queryTable).trim();
    if (!key || deepLinkedTableRef.current === key) return;
    const matched = floor.tables.find((t) => String(t.table_number) === key);
    if (matched) {
      deepLinkedTableRef.current = key;
      setSelectedTable(matched);
    }
  }, [queryTable, floor]);

  const handleVerifyTableBatch = async (table) => {
    if (!table || !tournamentId || verifyingTableNum !== null) return;
    const tableNumber = Number(table.table_number);
    const pendingEntryIds = (table.players || [])
      .filter(isPlayerPendingVerify)
      .map((p) => p.entry_id)
      .filter(Boolean);
    if (pendingEntryIds.length === 0) {
      setToast({ type: 'success', text: `All Players At Table ${tableNumber} Are Already Verified.` });
      return;
    }
    setVerifyingTableNum(tableNumber);
    const venueScope = floor?.tournament?.venue_id || tournamentId;
    const opName = `td-verify-table-${tournamentId}-${tableNumber}`;
    const opKey = floorOperationKey(venueScope, opName, pendingEntryIds);
    try {
      const res = await safety.write(
        `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/tables/${encodeURIComponent(tableNumber)}/verify-batch`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': opKey,
          },
          body: JSON.stringify({
            verify_entry_ids: pendingEntryIds,
            absent_entry_ids: [],
          }),
        }
      );
      const json = await readJson(res);
      if (res.ok && json?.success) {
        finishFloorOperation(venueScope, opName);
        const d = apiData(json);
        const count = Number(d.verified_count ?? asArray(d.verified).length ?? pendingEntryIds.length);
        setToast({
          type: 'success',
          text: `Verified ${count} Player${count === 1 ? '' : 's'} At Table ${tableNumber}.`,
        });
        await fetchFloor();
        broadcastChange('tournaments');
        broadcastChange('tables');
      } else {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, `Could Not Verify Table ${tableNumber}.`),
        });
      }
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: `Could Not Verify Table ${tableNumber}.` });
    } finally {
      setVerifyingTableNum(null);
    }
  };

  // ── Seat Change Cards ──
  // Rendered by the shared template module so all four TD screens and the floor
  // print station produce identical paper (dealer copy + player copy, with the
  // from-seat and chip count that this screen used to discard).
  // A blocked popup no longer loses the cards silently: the server already
  // queued them for /commander/print-station, and the floor is told so.
  const printAutoBreakReceipts = async (autoBreakResult) => {
    const receipts = autoBreakResult?.receipts || [];
    if (receipts.length === 0) return false;
    const printed = await printSeatChangeCards(receipts);
    if (!printed) {
      setToast({ type: 'error', text: 'Popup Blocked. Seat Change Cards Are Waiting At The Print Station.' });
    }
    return printed;
  };

  const handleExecuteAutoBreakAndPrint = async () => {
    if (!autoBreak?.break_table) return;
    setBreakExecuting(true);
    try {
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}/auto-break`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          break_table: autoBreak.break_table,
          assignments: autoBreak.assignments
        })
      });
      const json = await res.json().catch(() => null);
      const d = apiData(json);
      if (res.ok && json?.success) {
        const returnedReceipts = asArray(d.receipts);
        const venue = readVenueIdentity();
        const timestamp = new Date().toISOString();
        const receipts = returnedReceipts.length > 0
          ? returnedReceipts
          : asArray(autoBreak.assignments).map((a) => ({
              ...venue,
              tournament_name: floor?.tournament?.name || 'Tournament',
              buyin_amount: floor?.tournament?.buyin_amount ?? null,
              player_name: a.player_name || 'Player',
              from_table: a.from_table ?? autoBreak.break_table,
              from_seat: a.from_seat ?? null,
              to_table: a.to_table,
              to_seat: a.to_seat,
              chips: a.chips ?? chipsForEntry(a.entry_id),
              timestamp
            }));
        if (receipts.length > 0) {
          printAutoBreakReceipts({ receipts });
          setLastBreakReceipts({
            title: `Table ${autoBreak.break_table} Break Seat-Change Cards`,
            receipts
          });
        }
        setToast({ type: 'success', text: `Table ${autoBreak.break_table} Broken And Seat Cards Opened.` });
        setBreakPlan(null);
        setBalanceSuggestion(null);
        await fetchFloor();
        broadcastChange('tournaments');
      } else {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Break Failed. Please Try Again.') });
      }
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Break Failed. Check Console.' });
    } finally {
      setBreakExecuting(false);
    }
  };

  // ── Balance Tables ──────────────────────────────────────────────────────
  // GET  /api/commander/tournaments/[id]/balance-suggest
  //      -> { success, data: { type, table_to_break?, moves[], table_counts, message } }
  // POST /api/commander/tournaments/[id]/balance-execute  { moves:[{entry_id,to_table,to_seat,reason}] }
  //      -> { success, data: { executed, failed, moves[], errors? } }
  // Both endpoints existed and were guarded but had no caller anywhere in the
  // app, so the floor had to break a whole table to fix a two-seat imbalance.

  // Venue identity for printed cards. The staff session carries it on an owner
  // login; PIN terminals only have the commander_venue blob.
  const readVenueIdentity = () => {
    let staff = {};
    try { staff = getStaffData() || {}; } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    let venue = {};
    try { venue = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {}; }
    catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    return {
      venue_name: staff.venue_name || venue.name || '',
      venue_city: staff.venue_city || venue.city || '',
      venue_state: staff.venue_state || venue.state || '',
      venue_logo_url: venue.club_logo_url || venue.logo_url || null
    };
  };

  // Chip counts live on floor.entries, keyed by entry_id.
  const chipsForEntry = (entryId) => {
    const entry = (floor?.entries || []).find(e => e.entry_id === entryId);
    return entry?.current_chips ?? null;
  };

  // Queue the seat-change cards on the floor print station, exactly like a
  // table break does. A TD tablet usually has no printer and blocks popups, so
  // the queue is the reliable place for the paper to come out.
  const queueSeatChangeCards = async (moves, title) => {
    if (!Array.isArray(moves) || moves.length === 0) return false;
    const venue = readVenueIdentity();
    const timestamp = new Date().toISOString();
    const receipts = moves.map(m => ({
      ...venue,
      tournament_name: floor?.tournament?.name || 'Tournament',
      buyin_amount: floor?.tournament?.buyin_amount ?? null,
      player_name: m.player_name || 'Player',
      from_table: m.from_table ?? null,
      from_seat: m.from_seat ?? null,
      to_table: m.to_table,
      to_seat: m.to_seat,
      chips: chipsForEntry(m.entry_id),
      timestamp
    }));

    // Try silent direct thermal printing first (Star TSP100III / ESC-POS) when
    // paired on this terminal; otherwise fall through to the Print Station queue
    // (which auto-prints with zero clicks) without popping up a dialog on floor tablets.
    try {
      const escposMod = await import('../../../../src/lib/commander/escposPrinter');
      if (escposMod.isSilentAutoPrintEnabled()) {
        const thermalReceipts = buildThermalReceiptsForJob(
          { job_type: 'seat_change', payload: { receipts } },
          { title }
        );
        const direct = await escposMod.printReceiptsDirect(thermalReceipts, { role: 'floor' });
        if (direct?.printed) {
          if (Object.prototype.hasOwnProperty.call(escposMod, 'recordPrintAudit') && typeof escposMod.recordPrintAudit === 'function') {
            escposMod.recordPrintAudit({
              kind: 'seat_change',
              title: title || 'Seat Change Cards',
              playerName: receipts.length === 1 ? (receipts[0]?.player_name || '') : `${receipts.length} Moves`,
              printerName: direct.printer?.name || 'Star TSP100III',
              host: direct.printer?.host || '',
              transport: direct.transport || 'lan',
              ok: true,
              receiptPayload: thermalReceipts[0] || null,
            });
          }
          return true;
        }
      }
    } catch { /* fall through to Print Station queue */ }

    try {
      const res = await safety.write('/api/commander/print-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job_type: 'seat_change',
          tournament_id: tournamentId,
          table_number: null,
          title,
          receipts,
          source: 'td_balance'
        })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        console.warn('[td/tables] balance print job failed:', json?.error?.message);
        return false;
      }
      return true;
    } catch (err) {
      console.warn('[td/tables] balance print job failed:', err?.message || err);
      return false;
    }
  };

  // B-07 (2026-12-07): Balance Tables could be pressed while a table break was
  // still moving players, so the suggestion was built from half-moved seats.
  // While a break runs (this screen's Break Table or the auto-break sheet)
  // balancing is refused and its buttons are disabled; a suggestion read
  // before a break is thrown away when the break finishes.
  const tableBreakInProgress = actionLoading === 'break' || breakExecuting;

  const handleBalanceSuggest = async () => {
    if (tableBreakInProgress) {
      setToast({ type: 'error', text: 'A Table Break Is In Progress. Balance After It Finishes.' });
      return;
    }
    setBalanceLoading(true);
    setBalanceFailures([]);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/balance-suggest`, {});
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Could Not Read Table Balance.') });
        return;
      }
      const data = apiData(json);
      setBalanceMeta(data);
      const moves = asArray(data.moves);
      if (moves.length === 0) {
        setToast({ type: 'success', text: data.message || 'Tables Are Balanced.' });
        return;
      }
      setBalanceSuggestion(data);
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Could Not Read Table Balance. Check Console.' });
    } finally {
      setBalanceLoading(false);
    }
  };

  const handleBalanceExecute = async () => {
    const suggestion = balanceSuggestion;
    const proposed = suggestion?.moves || [];
    if (proposed.length === 0) return;
    if (tableBreakInProgress) {
      setToast({ type: 'error', text: 'A Table Break Is In Progress. Balance After It Finishes.' });
      return;
    }
    setBalanceExecuting(true);
    setBalanceFailures([]);
    try {
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}/balance-execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          moves: proposed.map(m => ({
            entry_id: m.entry_id,
            to_table: m.to_table,
            to_seat: m.to_seat,
            reason: m.reason || (suggestion.type === 'break' ? 'table_break' : 'balance')
          })),
          // Ask for the emptied table to be freed. Without this the players
          // moved off it but the commander_tables row kept tournament_id and
          // status 'in_use', so the table stayed in the seat pool and the next
          // alternate was seated straight back onto the table just broken.
          // The route only honours it when every move landed and nobody is
          // still sitting there. Only a COMPLETE break sets table_to_break.
          release_table: suggestion.type === 'break' && suggestion.table_to_break != null
            ? suggestion.table_to_break
            : undefined
        })
      });
      const json = await res.json().catch(() => null);

      // 409 SEAT_OCCUPIED / 400 DUPLICATE_SEAT abort the whole batch server-side.
      if (!res.ok) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, `Balance Failed (${res.status}).`) });
        return;
      }

      const data = apiData(json);
      const executed = asArray(data.moves);
      const errors = asArray(data.errors);

      // Name the failures so the floor knows exactly who did not move, and
      // narrow the sheet to just those moves so pressing the button again
      // retries only what failed instead of re-sending the whole batch.
      if (errors.length > 0) {
        const failedIds = new Set(errors.map(e => e.entry_id));
        setBalanceFailures(errors.map(e => {
          const src = proposed.find(m => m.entry_id === e.entry_id);
          return {
            entry_id: e.entry_id,
            player_name: src?.player_name || 'Unknown Player',
            error: e.error || 'Move Failed'
          };
        }));
        setBalanceSuggestion(prev => prev ? {
          ...prev,
          moves: (prev.moves || []).filter(m => failedIds.has(m.entry_id))
        } : prev);
      }

      let queued = false;
      if (executed.length > 0) {
        queued = await queueSeatChangeCards(
          executed,
          suggestion.type === 'break' && suggestion.table_to_break != null
            ? `Table ${suggestion.table_to_break} Break, ${executed.length} Seat Change Card(s)`
            : `Table Balance, ${executed.length} Seat Change Card(s)`
        );
        // Only print locally when the print-station queue failed so a single
        // balance never prints duplicate slips (2 at station + 2 locally).
        if (!queued) {
          await printSeatChangeCards(executed.map(m => ({
            ...readVenueIdentity(),
            tournament_name: floor?.tournament?.name || 'Tournament',
            buyin_amount: floor?.tournament?.buyin_amount ?? null,
            player_name: m.player_name,
            from_table: m.from_table,
            from_seat: m.from_seat,
            to_table: m.to_table,
            to_seat: m.to_seat,
            chips: chipsForEntry(m.entry_id),
            timestamp: new Date().toISOString()
          })));
        }
      }

      if (errors.length === 0) {
        setBalanceSuggestion(null);
        setToast({
          type: 'success',
          text: `${executed.length} Player${executed.length === 1 ? '' : 's'} Moved.${queued ? ' Seat Change Cards Queued At The Print Station.' : ''}`
        });
      } else {
        setToast({
          type: 'error',
          text: `${executed.length} Moved, ${errors.length} Failed. Review The List Below.`
        });
      }

      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Balance Failed. Check Console.' });
    } finally {
      setBalanceExecuting(false);
    }
  };

  // ── Seat Conflict Repair ────────────────────────────────────────────────
  // GET  /api/commander/tournaments/[id]/seat-conflicts
  //      -> { success, data: { conflicts: [{ table_number, seat_number,
  //           keeps_seat: { entry_id, player_name, current_chips },
  //           must_move: [{ entry_id, player_name, current_chips }] }],
  //           conflict_count, players_to_move } }
  // POST same path, { action: 'resolve_all' } or { action: 'resolve', entry_id }
  //      -> { success, data: { resolved: [{ entry_id, player_name, from_table,
  //           from_seat, to_table, to_seat, chips }], failed?, print_job_id, message } }
  // The floor-view alert only says a chair is double-booked. The GET is the one
  // thing that tells the floor WHICH player keeps the seat (earliest
  // registration wins) and who has to get up, so the plan is always shown
  // before anything moves. A partial failure still returns HTTP 200 with
  // success:false, so failures are read from the body, not the status.

  const postSeatConflict = async (body) => {
    const res = await safety.write(`/api/commander/tournaments/${tournamentId}/seat-conflicts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json };
  };

  // scope 'all' repairs every contested seat, scope 'one' repairs a single
  // table + seat picked from the conflict list.
  const loadConflictPlan = async (scope, target) => {
    setConflictLoading(scope === 'one' ? `${target.table_number}:${target.seat_number}` : 'all');
    setConflictResult(null);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/seat-conflicts`, {});
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Could Not Read Seat Conflicts.') });
        return;
      }
      const all = asArray(apiData(json).conflicts);
      const conflicts = scope === 'one'
        ? all.filter(c => c.table_number === target.table_number && c.seat_number === target.seat_number)
        : all;
      if (conflicts.length === 0) {
        setToast({ type: 'success', text: 'No Seat Conflicts Left. Refreshing The Floor.' });
        await fetchFloor();
        return;
      }
      setConflictPlan({
        scope,
        conflicts,
        players_to_move: conflicts.reduce((n, c) => n + (c.must_move?.length || 0), 0)
      });
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Could Not Read Seat Conflicts. Check Console.' });
    } finally {
      setConflictLoading(null);
    }
  };

  const executeConflictPlan = async () => {
    const plan = conflictPlan;
    if (!plan || (plan.conflicts || []).length === 0) return;
    setConflictExecuting(true);
    try {
      const resolved = [];
      const failed = [];
      let printJobId = null;

      if (plan.scope === 'one') {
        // must_move holds more than one player when three entries share a
        // chair. Each single resolve moves the next one off, so run them in
        // order and merge the results.
        const movers = plan.conflicts[0].must_move || [];
        for (const m of movers) {
          const { ok, json } = await postSeatConflict({ action: 'resolve', entry_id: m.entry_id });
          const d = apiData(json);
          const hasPayload = Object.keys(d).length > 0;
          if (!ok && !hasPayload) {
            failed.push({
              entry_id: m.entry_id,
              player_name: m.player_name,
              error: extractErrorMessage(json?.error, 'Move Failed')
            });
            continue;
          }
          asArray(d.resolved).forEach(r => resolved.push(r));
          asArray(d.failed).forEach(f => failed.push(f));
          if (d.print_job_id) printJobId = d.print_job_id;
        }
      } else {
        const { ok, status, json } = await postSeatConflict({ action: 'resolve_all' });
        const d = apiData(json);
        const hasPayload = Object.keys(d).length > 0;
        if (!ok && !hasPayload) {
          setToast({ type: 'error', text: extractErrorMessage(json?.error, `Seat Conflict Repair Failed (${status}).`) });
          return;
        }
        asArray(d.resolved).forEach(r => resolved.push(r));
        asArray(d.failed).forEach(f => failed.push(f));
        if (d.print_job_id) printJobId = d.print_job_id;
      }

      // The server already queued the cards for /commander/print-station.
      // Print here as well so a TD with a paired printer gets them without
      // walking over; a blocked popup loses nothing.
      if (resolved.length > 0) {
        printSeatChangeCards(resolved.map(r => ({
          ...readVenueIdentity(),
          tournament_name: floor?.tournament?.name || 'Tournament',
          buyin_amount: floor?.tournament?.buyin_amount ?? null,
          player_name: r.player_name,
          from_table: r.from_table,
          from_seat: r.from_seat,
          to_table: r.to_table,
          to_seat: r.to_seat,
          chips: r.chips ?? chipsForEntry(r.entry_id),
          timestamp: new Date().toISOString()
        })));
      }

      setConflictResult({ resolved, failed, print_job_id: printJobId });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Seat Conflict Repair Failed. Check Console.' });
    } finally {
      setConflictExecuting(false);
    }
  };

  const closeConflictSheet = () => {
    if (conflictExecuting) return;
    setConflictPlan(null);
    setConflictResult(null);
  };

  const updateBreakOrder = async (tableNumber, mode) => {
    setBreakOrderBusy(true);
    try {
      const current = Array.isArray(floor?.tournament?.settings?.break_order)
        ? floor.tournament.settings.break_order.map(Number).filter(Number.isFinite)
        : [];
      let next;
      if (mode === 'first') {
        next = [tableNumber, ...current.filter(n => n !== tableNumber)];
      } else if (mode === 'add') {
        next = current.includes(tableNumber) ? current : [...current, tableNumber];
      } else {
        next = current.filter(n => n !== tableNumber);
      }
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: {
            ...(floor?.tournament?.settings || {}),
            break_order: next
          }
        })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Could Not Update Break Order.') });
        return;
      }
      setToast({
        type: 'success',
        text: mode === 'remove'
          ? `Removed Table ${tableNumber} From Break Order.`
          : `Table ${tableNumber} Updated In Break Order.`
      });
      await fetchFloor();
      broadcastChange('tournaments');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Could Not Update Break Order.' });
    } finally {
      setBreakOrderBusy(false);
    }
  };

  const handleFinalTableRedraw = () => {
    requestConfirm(
      'Redraw Final Table? Combines All Remaining Players Onto Table 1 In Seat Order And Activates Final Table Mode.',
      async () => {
        setActionLoading('final_table');
        try {
          const res = await safety.write(`/api/commander/tournaments/${tournamentId}/final-table`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ final_table_number: 1 })
          });
          const json = await res.json().catch(() => null);
          if (!res.ok || !json?.success) {
            setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Final Table Redraw Failed.') });
            return;
          }
          const d = apiData(json);
          const moves = asArray(d.moves);
          if (moves.length > 0) {
            setLastBreakReceipts({
              title: 'Final Table Seat Assignments',
              receipts: moves.map(m => ({
                ...readVenueIdentity(),
                tournament_name: floor?.tournament?.name || 'Tournament',
                buyin_amount: floor?.tournament?.buyin_amount ?? null,
                player_name: m.player_name || 'Player',
                from_table: m.from_table,
                from_seat: m.from_seat,
                to_table: m.to_table,
                to_seat: m.to_seat,
                chips: m.chips ?? chipsForEntry(m.entry_id),
                timestamp: new Date().toISOString()
              }))
            });
          }
          setToast({ type: 'success', text: 'Final Table Redraw Complete.' });
          await fetchFloor();
          broadcastChange('tournaments');
        } catch (err) {
          console.warn(err);
          setToast({ type: 'error', text: 'Final Table Redraw Failed.' });
        } finally {
          setActionLoading(null);
        }
      },
      { confirmLabel: 'Redraw Final Table', variant: 'info' }
    );
  };

  const handleEliminate = async (entryId, playerName) => {
    // The Players screen has the complete, verified roster for a chest pick.
    if (floor?.tournament?.tournament_type === 'mystery_bounty') {
      return router.push(`/commander/td/${encodeURIComponent(tournamentId)}/players?knockout=${encodeURIComponent(entryId)}`);
    }
    setConfirmAction({
      type: 'eliminate',
      message: `Eliminate ${playerName || 'This Player'}?`,
      detail: `Position #${floor?.stats?.players_remaining || '?'}. Cannot Be Undone.`,
      color: '#EF4444',
      onConfirm: async () => {
        setActionLoading(entryId);
        try {
          const elimRes = await safety.write(`/api/commander/tournaments/${tournamentId}/eliminate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ entry_id: entryId, finish_position: floor?.stats?.players_remaining || 0 })
          });
          const elimJson = await elimRes.json().catch(() => null);
          if (elimRes.ok && elimJson?.success) {
            const elimData = apiData(elimJson);
            if (elimData.auto_break?.executed) {
              printAutoBreakReceipts(elimData.auto_break);
            }
            if (elimData.promoted_alternate) {
              const pa = elimData.promoted_alternate;
              setToast({ type: 'success', text: `Alternate ${pa.player_name || 'Player'} Seated At Table ${pa.table_number}, Seat ${pa.seat_number}` });
            }
          } else {
            setToast({ type: 'error', text: extractErrorMessage(elimJson?.error, 'Elimination Failed.') });
          }
          await fetchFloor();
          broadcastChange('tournaments');
          setSelectedTable(null);
        } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Elimination Failed. Check Console.' }); }
        finally { setActionLoading(null); }
      }
    });
  };

  // Full Redraw at scheduled redraw thresholds (e.g. 27 / 18 / 9 players)
  const handleFullRedraw = (playersCount = null) => {
    const remaining = playersCount || floor?.stats?.players_remaining || 0;
    setConfirmAction({
      type: 'seat_draw',
      message: `Execute Full Seat Redraw (${remaining} Players Remaining)?`,
      detail: 'Reassigns All Active Players Across Open Tables Using Cryptographic Shuffle.',
      color: '#1054AE',
      onConfirm: async () => {
        setActionLoading('seat_draw');
        try {
          const res = await safety.write(`/api/commander/tournaments/${tournamentId}/seat-draw`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ redraw_all: true })
          });
          const json = await res.json().catch(() => null);
          if (res.ok && json?.success) {
            setSeatDrawResults(apiData(json));
            setToast({ type: 'success', text: 'Full Seat Redraw Complete.' });
            await fetchFloor();
            broadcastChange('tournaments');
          } else {
            setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Full Redraw Failed.') });
          }
        } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Full Redraw Failed. Check Console.' }); }
        finally { setActionLoading(null); }
      }
    });
  };

  // Random seat draw for all unseated registered players
  const handleSeatDraw = () => {
    const count = floor?.stats?.players_registered || 0;
    setConfirmAction({
      type: 'seat_draw',
      message: `Randomly Seat ${count} Registered Player${count === 1 ? '' : 's'}?`,
      detail: 'Every Unseated Registered Player Will Be Assigned A Random Seat.',
      color: '#1054AE',
      onConfirm: async () => {
        setActionLoading('seat_draw');
        try {
          const res = await safety.write(`/api/commander/tournaments/${tournamentId}/seat-draw`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
          });
          const json = await res.json().catch(() => null);
          if (res.ok && json?.success) {
            setSeatDrawResults(apiData(json));
            await fetchFloor();
            broadcastChange('tournaments');
          } else {
            setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Seat Draw Failed.') });
          }
        } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Seat Draw Failed. Check Console.' }); }
        finally { setActionLoading(null); }
      }
    });
  };

  const navigateTo = (path) => {
    const base = `/commander/td/${tournamentId}`;
    router.push(path ? `${base}${path}` : base);
  };

  const overlayRadar = useMemo(() => {
    const t = floor?.tournament;
    const stats = floor?.stats;
    if (!t) return calculateOverlayRadar();
    const startedRaw = t.started_at || t.actual_start;
    const startedMs = startedRaw ? new Date(startedRaw).getTime() : NaN;
    const elapsedMinutes =
      Number.isFinite(startedMs) && floorFetchedAtMs > startedMs
        ? Math.floor((floorFetchedAtMs - startedMs) / 60000)
        : 0;
    const levelsLeft = Math.max(0, Number(stats?.levels_until_late_reg_closes) || 0);
    const structure = Array.isArray(t.blind_structure) ? t.blind_structure : [];
    const playingDurations = structure
      .filter((lvl) => lvl && !lvl.is_break)
      .map((lvl) => Number(lvl.duration ?? lvl.duration_minutes) || 20);
    const avgDuration =
      playingDurations.length > 0
        ? playingDurations.reduce((a, b) => a + b, 0) / playingDurations.length
        : 20;
    const lateRegRemainingMinutes = Math.round(levelsLeft * avgDuration);

    return calculateOverlayRadar({
      guaranteedPool: Number(t.guaranteed_pool) || 0,
      buyinAmount: Number(t.buyin_amount) || 0,
      entriesCount: Number(stats?.total_entries) || 0,
      reentriesCount: Number(stats?.total_rebuys) || 0,
      addonAmount: Number(t.addon_cost) || 0,
      addonsCount: Number(stats?.total_addons) || 0,
      lateRegRemainingMinutes,
      elapsedMinutes,
    });
  }, [floor, floorFetchedAtMs]);

  const nextAlternate = useMemo(
    () => pickNextAlternateToSeat(floor?.entries || []),
    [floor?.entries]
  );

  const waitingAlternatesCount = useMemo(() => {
    const statCount = Number(floor?.stats?.players_alternate) || 0;
    if (statCount > 0) return statCount;
    return (floor?.entries || []).filter(
      (e) => e?.status === 'alternate' || e?.status === 'waitlist'
    ).length;
  }, [floor?.stats?.players_alternate, floor?.entries]);

  const handleQuickSeatNextAlternate = async () => {
    if (!nextAlternate?.id || seatingAlternate) return;
    setSeatingAlternate(true);
    try {
      const isCashWaitlist = nextAlternate.status === 'waitlist';
      const url = isCashWaitlist
        ? `/api/commander/tournaments/${tournamentId}/convert-waitlist`
        : `/api/commander/tournaments/${tournamentId}/entries/${nextAlternate.id}/promote`;
      const body = isCashWaitlist
        ? { waitlist_ids: [nextAlternate.id] }
        : {};
      const res = await safety.write(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const d = apiData(json);
        const seatedEntry = d.entry || asArray(d.converted)[0] || null;
        const seatText = seatedEntry?.table_number && seatedEntry?.seat_number
          ? ` At Table ${seatedEntry.table_number}, Seat ${seatedEntry.seat_number}`
          : '';
        setToast({
          type: 'success',
          text: d.message || `${nextAlternate.player_name} Seated${seatText}.`,
        });
        await fetchFloor();
        broadcastChange('tournaments');
      } else {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Seat Next Alternate.'),
        });
      }
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Failed To Seat Next Alternate. Check Console.' });
    } finally {
      setSeatingAlternate(false);
    }
  };

  if (safety.offline || safety.uncertain || (loadError && safety.snapshot)) {
    return (
      <CommanderLayout title="Commander - Seating Review" backHref={`/commander/td/${tournamentId}`}>
        <DirectorSeatingRecovery snapshot={safety.snapshot} uncertain={safety.uncertain}
          offline={safety.offline || Boolean(loadError)} refresh={fetchFloor}
          acknowledge={() => { safety.acknowledge(); router.reload(); }} />
      </CommanderLayout>
    );
  }
  if (loading) {
    return (
      <CommanderLayout title="Commander - Tables" backHref={`/commander/td/${tournamentId}`}>
        <div className="min-h-[50vh] bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  if (loadError && !floor) {
    return (
      <CommanderLayout title="Commander - Tables" backHref={`/commander/td/${tournamentId}`}>
        <div className="min-h-[50vh] bg-[#040D18] p-4">
          <LoadError
            message={loadError}
            onRetry={() => { setLoading(true); setLoadError(null); fetchFloor(); }}
          >
            <SatinButton variant="secondary"
              onClick={() => returnToPreviousPage(router, `/commander/td/${tournamentId}`)}
              className="min-h-[44px] px-6 py-3 text-[#F2F7FF] rounded-lg text-base font-medium"
            >
              Back
            </SatinButton>
          </LoadError>
        </div>
      </CommanderLayout>
    );
  }

  const tables = floor?.tables || [];
  const breakOrder = Array.isArray(floor?.tournament?.settings?.break_order)
    ? floor.tournament.settings.break_order.map(Number).filter(Number.isFinite)
    : [];
  const rawRedrawAlert = balanceSuggestion?.redraw_alert || balanceMeta?.redraw_alert || null;
  // Plain value, not a hook: this runs after the loading/error early returns above.
  const keepApartGroups = toolSwitches.isOn('keep_apart') && Array.isArray(floor?.tournament?.settings?.keep_apart_groups)
    ? floor.tournament.settings.keep_apart_groups
    : [];

  const persistKeepApartGroups = async (nextGroups) => {
    if (!tournamentId || savingKeepApart) return;
    setSavingKeepApart(true);
    try {
      // Only the keep-apart list is sent, so no other setting can be overwritten.
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings_patch: { keep_apart_groups: nextGroups } }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Failed To Save Keep-Apart Pairs.') });
      } else {
        setToast({ type: 'success', text: 'Updated Keep-Apart Seating Pairs.' });
        fetchFloor();
      }
    } catch {
      setToast({ type: 'error', text: 'Failed To Save Keep-Apart Pairs.' });
    } finally {
      setSavingKeepApart(false);
    }
  };

  const handleAddKeepApartPair = async (e) => {
    e.preventDefault();
    const a = keepApartPlayerA.trim();
    const b = keepApartPlayerB.trim();
    if (!a || !b || a.toLowerCase() === b.toLowerCase()) {
      setToast({ type: 'error', text: 'Enter Two Distinct Player Names Or IDs.' });
      return;
    }
    await persistKeepApartGroups([...keepApartGroups, [a, b]]);
    setKeepApartPlayerA('');
    setKeepApartPlayerB('');
  };

  const handleRemoveKeepApartPair = async (index) => {
    const next = keepApartGroups.filter((_, i) => i !== index);
    await persistKeepApartGroups(next);
  };

  const handlePrintFinalTableMediaSheet = async () => {
    if (printingMediaSheet) return;
    setPrintingMediaSheet(true);
    try {
      const ftTable = tables.find((t) => Number(t.table_number) === 1) || tables[0] || null;
      const ftPlayers = asArray(ftTable?.players).length > 0
        ? asArray(ftTable.players)
        : tables.flatMap((t) => asArray(t.players)).slice(0, 10);
      const printMod = await import('../../../../src/lib/commander/printStructureSheet').catch(() => null);
      if (typeof printMod?.printFinalTableMediaSheet === 'function') {
        const ok = printMod.printFinalTableMediaSheet(floor?.tournament || {}, ftPlayers, {
          venueName: getStaffData()?.venue_name || 'Club Commander',
          stats: floor?.stats || {},
        });
        if (!ok) {
          setToast({ type: 'error', text: 'Popup Blocked. Allow Popups To Print Media Sheet.' });
        }
        return;
      }
      // Clean fallback print view if printFinalTableMediaSheet is still loading
      if (typeof window !== 'undefined') {
        const win = window.open('about:blank', '_blank', 'width=920,height=1050');
        if (!win) {
          setToast({ type: 'error', text: 'Popup Blocked. Allow Popups To Print Media Sheet.' });
          return;
        }
        win.opener = null;
        const rowsHtml = [...ftPlayers]
          .sort((a, b) => (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0))
          .map((p) => `<tr><td>Seat ${p.seat_number ?? '-'}</td><td><strong>${String(p.player_name || 'Player').replace(/[<>&"]/g, '')}</strong></td><td style="text-align:right">${Number(p.current_chips || 0).toLocaleString()}</td></tr>`)
          .join('');
        win.document.open();
        win.document.write(`<!doctype html><html><head><meta charset="utf-8"/><title>Final Table Media Sheet</title><style>body{font-family:sans-serif;margin:24px;color:#0A1829}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border-bottom:1px solid #A9BDD1;padding:8px;text-align:left}th{background:#0A1829;color:#F2F7FF}</style></head><body><h1>${String(floor?.tournament?.name || 'Tournament').replace(/[<>&"]/g, '')}: Final Table Media &amp; Commentator Sheet</h1><table><thead><tr><th>Seat</th><th>Player</th><th style="text-align:right">Chip Stack</th></tr></thead><tbody>${rowsHtml || '<tr><td colspan="3">No Seated Players</td></tr>'}</tbody></table></body></html>`);
        win.document.close();
        setTimeout(() => { try { win.print(); } catch { /* noop */ } }, 250);
      }
    } finally {
      setPrintingMediaSheet(false);
    }
  };
  const activeRedrawAlert = rawRedrawAlert && (rawRedrawAlert.triggered !== false) ? rawRedrawAlert : null;
  const deterministicBreakQueue = (() => {
    const apiOrder = asArray(
      balanceSuggestion?.breaking_order
      || balanceSuggestion?.table_breaking_order
      || balanceMeta?.breaking_order
      || balanceMeta?.table_breaking_order
    );
    if (apiOrder.length > 0) {
      return apiOrder.map((item) => (typeof item === 'object' ? Number(item.table_number ?? item.number) : Number(item))).filter((n) => Number.isFinite(n) && n > 0);
    }
    const computed = computeTableBreakingOrder(tables).map((t) => t.table_number);
    if (breakOrder.length > 0) {
      const validSet = new Set(computed);
      const manualActive = breakOrder.filter((tn) => validSet.has(tn));
      const rest = computed.filter((tn) => !manualActive.includes(tn));
      return [...manualActive, ...rest];
    }
    return computed;
  })();
  const canRedrawFinalTable = tables.length >= 2 &&
    (floor?.stats?.players_remaining || 0) > 0 &&
    (floor?.stats?.players_remaining || 0) <= 10 &&
    floor?.tournament?.status !== 'final_table';

  // Seat conflicts come from floor-view alerts: two live players holding the
  // same table + seat. Mark the table tile and the exact seat dot so the floor
  // can see which chair is double-booked without opening every table.
  // floor-view emits one alert row per EXTRA occupant, so a chair shared by
  // three players arrives as two rows for the same table + seat. Merge them so
  // the list shows one line per contested chair carrying every name, which is
  // also how the seat-conflicts endpoint counts them.
  const seatConflicts = Object.values(
    (floor?.alerts?.seat_conflicts || []).reduce((acc, c) => {
      const key = `${c.table_number}:${c.seat_number}`;
      if (!acc[key]) acc[key] = { table_number: c.table_number, seat_number: c.seat_number, players: [] };
      (c.players || []).forEach(p => { if (p && !acc[key].players.includes(p)) acc[key].players.push(p); });
      return acc;
    }, {})
  );
  const conflictSeatKeys = new Set(seatConflicts.map(c => `${c.table_number}:${c.seat_number}`));
  const conflictTableNumbers = new Set(seatConflicts.map(c => c.table_number));

  return (
    <CommanderLayout title="Commander - Tables" backHref={`/commander/td/${tournamentId}`}>
      {floor?.tournament?.tournament_type === 'mystery_bounty' && <MysteryChestOverlay tournamentId={tournamentId} role="director" request={commanderFetch} />}
      <SEOHead
        title="Commander - Tables"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className={styles.root}>
        <DirectorNav active="tables" id={tournamentId} />

        {/* Header */}
        <PageBar
          title="Table Map"
          summary="Every Table In Play With Its Seated Players. Run The Seat Draw, Get A Balance Suggestion And Apply It, And Tap A Table To See Its Players. An Alert Appears When A Table Should Break. The Pill Shows Whether The Map Is Live."
          status={`${floor?.tournament?.name || 'Tournament'} · ${tables.length} Tables Active, ${floor?.stats?.players_remaining || 0} Players`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          {/* Realtime health, so the floor knows whether this map is live
              or riding the fallback poll. */}
          <ConnectionPill conn={conn} />
          <div className="flex items-center gap-2 ml-auto">
            <SatinButton variant="primary"
              type="button"
              onClick={() => setFlightModalOpen(true)}
              className="min-h-[44px] px-3 rounded-xl border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 active:bg-[#0C55C0]/40"
            >
              <GitMerge className="w-4 h-4 text-[#F2F7FF]" /> Flights &amp; Satellites
            </SatinButton>
            <button onClick={() => fetchFloor()} className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]" aria-label="Refresh">
              <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
            </button>
          </div>
        </PageBar>

        {task && floor.tournament && <FloorDesk key={tournamentId} tournament={floor.tournament} task={task}
          onClose={() => setTask(null)} onChange={fetchFloor} />}
        <div className={styles.quick}>
          <PhotoKey art="commander-tables" title="Assign Tables" detail="Choose Open Tables" onClick={() => setTask({mode:'assign'})} />
          <PhotoKey art="players" title="Move Player" detail="Assign A Seat" onClick={() => setTask({mode:'move'})} />
          <PhotoKey art="training-final-table-sim" title="Break Table" detail="Review Seat Moves" onClick={() => setTask({mode:'break'})} />
          <PhotoKey art="commander-floor-calls" title="Release Tables" detail="Empty Tables Only" onClick={() => setTask({mode:'release'})} />
        </div>
        {room.failed && <p role="status">Room List Unavailable. Showing Active Tables Only.</p>}
        {/* Live Guarantee Overlay Radar & Alternates Waiting Summary Bar */}
        {(overlayRadar.status !== 'no_guarantee' || waitingAlternatesCount > 0) && (
          <div className="mx-4 mt-3 flex flex-wrap items-center gap-2.5">
            {overlayRadar.status !== 'no_guarantee' && (() => {
              const pillTheme =
                overlayRadar.status === 'covered'
                  ? {
                      wrap: 'bg-[#1054AE]/15 border-[#1054AE]/45 text-[#F2F7FF]',
                      label: 'Guarantee Covered',
                    }
                  : overlayRadar.status === 'on_track'
                    ? {
                        wrap: 'bg-[#0C55C0]/20 border-[#1054AE]/50 text-[#F2F7FF]',
                        label: 'On Track',
                      }
                    : overlayRadar.status === 'at_risk'
                      ? {
                          wrap: 'bg-[#1054AE]/15 border-[#1054AE]/50 text-[#F2F7FF]',
                          label: 'At Risk',
                        }
                      : {
                          wrap: 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#EF4444]',
                          label: 'Overlay Alert',
                        };
              return (
                <div
                  className={`flex-1 min-w-[240px] px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3 ${pillTheme.wrap}`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Radar className="w-4 h-4 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold uppercase tracking-wider truncate">
                        {pillTheme.label} · {overlayRadar.coveragePercent}%
                      </p>
                      <p className="text-xs text-[#F2F7FF] truncate">
                        ${overlayRadar.currentPrizePool.toLocaleString()} / ${overlayRadar.guaranteedPool.toLocaleString()} GTD
                        {overlayRadar.overlayAmount > 0
                          ? ` · $${overlayRadar.overlayAmount.toLocaleString()} Overlay (${overlayRadar.entriesNeededToCover} Needed)`
                          : ''}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })()}

            {waitingAlternatesCount > 0 && nextAlternate && (
              <div className="flex-1 min-w-[240px] px-3.5 py-2 rounded-xl bg-[#0A1829] border border-[#1054AE]/50 flex items-center justify-between gap-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider truncate">
                    {waitingAlternatesCount} Alternate{waitingAlternatesCount === 1 ? '' : 's'} Waiting
                  </p>
                  <p className="text-xs text-[#F2F7FF] truncate">
                    #{nextAlternate.position} Next: {nextAlternate.player_name}
                  </p>
                </div>
                <SatinButton variant="primary"
                  type="button"
                  onClick={handleQuickSeatNextAlternate}
                  disabled={seatingAlternate}
                  className="min-h-[44px] sm:min-h-[40px] px-3 rounded-lg text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5 active:opacity-90 disabled:opacity-50 flex-shrink-0"
                >
                  {seatingAlternate
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    : <UserPlus className="w-3.5 h-3.5" />}
                  Seat Next Alternate
                </SatinButton>
              </div>
            )}
          </div>
        )}

        {/* Scheduled Redraw Alert Banner + 1-Click Full Redraw CTA */}
        {activeRedrawAlert && (
          <div className="mx-4 mt-3 p-4 bg-[#1054AE]/20 border-2 border-[#1054AE] rounded-2xl flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-start gap-3 min-w-0">
              <Shuffle className="w-6 h-6 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3 className="text-base font-bold text-white">
                  {activeRedrawAlert.message || `Scheduled Redraw Triggered (${activeRedrawAlert.players_remaining || floor?.stats?.players_remaining || 0} Players Remaining)`}
                </h3>
                <p className="text-xs text-[#A9BDD1] mt-0.5">
                  TDA 2024 Redraw Threshold Reached. Execute A Full Random Seat Redraw Across Active Tables.
                </p>
              </div>
            </div>
            <SatinButton
              variant="primary"
              type="button"
              onClick={() => handleFullRedraw(activeRedrawAlert.players_remaining)}
              disabled={actionLoading === 'seat_draw'}
              className="min-h-[44px] px-4 rounded-xl text-white text-sm font-bold flex items-center gap-2 flex-shrink-0 disabled:opacity-50"
            >
              {actionLoading === 'seat_draw'
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Redrawing…</>
                : <><Shuffle className="w-4 h-4" /> Full Redraw</>}
            </SatinButton>
          </div>
        )}

        {/* Auto-Break Alert */}
        {autoBreak?.should_break && (
          <div className="mx-4 mt-3 p-4 bg-[#1054AE]/10 border-2 border-[#1054AE]/40 rounded-2xl">
            <div className="flex items-start gap-3 mb-3">
              <AlertTriangle className="w-6 h-6 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <h3 className="text-base font-bold text-[#F2F7FF]">Break Table {autoBreak.break_table}</h3>
                <p className="text-xs text-[#BDD0E2] mt-0.5">{autoBreak.reason}</p>
              </div>
            </div>
            {/* Assignment preview */}
            <div className="space-y-1 mb-3">
              {(autoBreak.assignments || []).map((a, i) => (
                <div key={i} className="flex items-center gap-2 px-3 py-1.5 bg-[#040D18]/60 rounded-lg text-xs">
                  <span className="text-white flex-1 truncate">{a.player_name}</span>
                  <span className="text-[#BDD0E2] font-mono">T{a.from_table}-S{a.from_seat}</span>
                  <span className="text-[#F2F7FF]">→</span>
                  <span className="text-[#F2F7FF] font-bold font-mono">T{a.to_table}-S{a.to_seat}</span>
                </div>
              ))}
            </div>
            <SatinButton variant="primary"
              type="button"
              onClick={handleExecuteAutoBreakAndPrint}
              disabled={breakExecuting}
              className="w-full py-3.5 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:bg-[#1054AE] disabled:opacity-50"
            >
              {breakExecuting
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Executing Break...</>
                : <><Printer className="w-4 h-4" /> Execute Break &amp; Print Cards ({(autoBreak.assignments || []).length})</>
              }
            </SatinButton>
          </div>
        )}

        {/* Balance Tables. Prominent alert card while floor-view reports an
            imbalance, otherwise a quiet button in the action stack below. */}
        {floor?.alerts?.imbalanced && (
          <div className="mx-4 mt-3 p-4 bg-[#0C55C0]/10 border-2 border-[#1054AE]/40 rounded-2xl">
            <div className="flex items-start gap-3 mb-3">
              <Scale className="w-6 h-6 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <h3 className="text-base font-bold text-[#F2F7FF]">Tables Are Out Of Balance</h3>
                <p className="text-xs text-[#BDD0E2] mt-0.5">
                  Two Or More Seats Between The Fullest And Emptiest Table.
                </p>
              </div>
            </div>
            <SatinButton variant="primary"
              onClick={handleBalanceSuggest}
              disabled={balanceLoading || balanceExecuting || tableBreakInProgress}
              className="w-full py-3.5 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-50"
            >
              {balanceLoading
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Checking Balance...</>
                : <><Scale className="w-4 h-4" /> Balance Tables</>
              }
            </SatinButton>
          </div>
        )}

        {/* Run Seat Draw */}
        {(floor?.stats?.players_registered || 0) > 0 && (
          <div className="mx-4 mt-3">
            <SatinButton variant="primary"
              onClick={handleSeatDraw}
              disabled={actionLoading === 'seat_draw'}
              className="w-full py-3.5 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-50"
            >
              {actionLoading === 'seat_draw'
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Drawing Seats...</>
                : <><Shuffle className="w-4 h-4" /> Run Seat Draw ({floor.stats.players_registered} Registered)</>
              }
            </SatinButton>
          </div>
        )}

        {/* Chip Counts (break-time stack entry). A bottom-nav entry would make
            seven targets and drop each below 44px at 375px, so it lives here. */}
        <div className="mx-4 mt-3 grid grid-cols-2 gap-3">
          <SatinButton variant="secondary"
            onClick={() => navigateTo('/chips')}
            className="w-full py-3.5 rounded-xl border border-[#445E77] text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 active:bg-[#132A42] transition-colors"
          >
            <Coins className="w-4 h-4 text-[#F2F7FF]" /> Chip Counts
          </SatinButton>
          {!floor?.alerts?.imbalanced && (
            <SatinButton variant="secondary"
              onClick={handleBalanceSuggest}
              disabled={balanceLoading || balanceExecuting || tableBreakInProgress || tables.length < 2}
              className="w-full py-3.5 rounded-xl border border-[#445E77] text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 active:bg-[#132A42] transition-colors disabled:opacity-40"
            >
              {balanceLoading
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Checking...</>
                : <><Scale className="w-4 h-4 text-[#F2F7FF]" /> Balance Tables</>
              }
            </SatinButton>
          )}
        </div>

        {/* Final Table Redraw (when <= 10 players across 2+ tables) */}
        {canRedrawFinalTable && (
          <div className="mx-4 mt-3">
            <SatinButton variant="primary"
              onClick={handleFinalTableRedraw}
              disabled={actionLoading === 'final_table'}
              className="w-full py-3.5 rounded-xl border border-[#1054AE]/40 text-white text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-50"
            >
              {actionLoading === 'final_table'
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Redrawing Final Table...</>
                : <><Star className="w-4 h-4 text-[#F2F7FF]" /> Final Table Redraw ({floor?.stats?.players_remaining} Remaining)</>
              }
            </SatinButton>
          </div>
        )}

        {/* Wave 3: Quick Keep-Apart Pair Manager + Final Table Media / Commentator Sheet */}
        <div className="mx-4 mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
          {toolSwitches.isOn('keep_apart') && (
          <SatinButton
            variant="secondary"
            onClick={() => setKeepApartOpen((v) => !v)}
            className="w-full py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2"
          >
            <Shield className="w-4 h-4 text-[#F2F7FF]" />
            Keep-Apart Seating Pairs ({keepApartGroups.length})
          </SatinButton>
          )}
          <SatinButton
            variant="secondary"
            disabled={printingMediaSheet || tables.length === 0}
            onClick={handlePrintFinalTableMediaSheet}
            className="w-full py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {printingMediaSheet
              ? <><Loader2 className="w-4 h-4 animate-spin" /> Preparing Sheet...</>
              : <><Printer className="w-4 h-4 text-[#F2F7FF]" /> Print Final Table Media / Commentator Sheet</>}
          </SatinButton>
        </div>

        {toolSwitches.isOn('keep_apart') && keepApartOpen && (
          <div className="mx-4 mt-3 p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-[#F2F7FF]" />
                <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                  Keep-Apart Anti-Collusion Pair Manager
                </span>
              </div>
              <SatinButton size="sm" variant="ghost" onClick={() => setKeepApartOpen(false)} aria-label="Close Keep-Apart Manager">
                <X className="w-4 h-4" />
              </SatinButton>
            </div>
            <form onSubmit={handleAddKeepApartPair} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={keepApartPlayerA}
                onChange={(e) => setKeepApartPlayerA(e.target.value)}
                placeholder="Player A Name Or ID"
                className="px-3 py-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <input
                type="text"
                value={keepApartPlayerB}
                onChange={(e) => setKeepApartPlayerB(e.target.value)}
                placeholder="Player B Name Or ID"
                className="px-3 py-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <SatinButton type="submit" variant="primary" size="sm" disabled={savingKeepApart}>
                <Plus className="w-3.5 h-3.5" /> {savingKeepApart ? 'Saving...' : 'Add Keep-Apart Pair'}
              </SatinButton>
            </form>
            {keepApartGroups.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {keepApartGroups.map((group, idx) => {
                  const members = Array.isArray(group) ? group : asArray(group?.members);
                  return (
                    <div key={idx} className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]">
                      <span>{members.join(' ≠ ')}</span>
                      <SatinButton
                        size="sm"
                        variant="ghost"
                        disabled={savingKeepApart}
                        onClick={() => handleRemoveKeepApartPair(idx)}
                        aria-label={`Remove Keep-Apart Pair ${idx + 1}`}
                        className="p-0.5"
                      >
                        <X className="w-3 h-3" />
                      </SatinButton>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-[#A9BDD1]">No Keep-Apart Pairs Configured. Add Spouses, Teammates, Or Staked Pairs To Separate Them On Balance Moves.</p>
            )}
          </div>
        )}

        {/* Deterministic Table-Breaking Order Queue Strip */}
        {deterministicBreakQueue.length > 0 && (
          <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl bg-[#0A1829] border border-[#1E3A5F] flex items-center gap-2 flex-wrap">
            <ListOrdered className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
            <span className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Next To Break:</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {deterministicBreakQueue.map((tn, idx) => (
                <span key={tn} className="inline-flex items-center gap-1.5">
                  <span className={`px-2 py-0.5 rounded-md text-xs font-bold font-mono ${
                    idx === 0
                      ? 'bg-[#1054AE] text-white'
                      : 'bg-[#0D192E] border border-[#1E3A5F] text-[#F2F7FF]'
                  }`}>
                    Table {tn}
                  </span>
                  {idx < deterministicBreakQueue.length - 1 && (
                    <span className="text-xs text-[#9FB3C8]">→</span>
                  )}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Tables Grid */}
        <div className="min-w-0">
          <div className={styles.map}>
            {tables.map(table => {
              const colors = COLOR_MAP[table.color] || COLOR_MAP.green;
              const maxSeats = table.max_seats || 9;
              const seatPositions = getSeatPositions(maxSeats);
              const occupiedSeats = table.players.map(p => p.seat_number);
              const pendingPlayers = (table.players || []).filter(isPlayerPendingVerify);
              const pendingVerifyCount = pendingPlayers.length;
              const incomingMoveCount = (table.players || []).filter(isPlayerIncomingMove).length;
              const blindedOffCount = (table.players || []).filter(isPlayerBlindedOff).length;
              const pendingSeatNumbers = new Set(pendingPlayers.map(p => p.seat_number));
              const hasConflict = conflictTableNumbers.has(table.table_number);
              const breakRank = breakOrder.indexOf(table.table_number) + 1;

              return (
                <SatinButton variant="card"
                  key={table.table_number}
                  onClick={() => setSelectedTable(table)}
                  className={styles.table}
                >
                  {breakRank > 0 && (
                    <span className="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-md bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold z-10">
                      {formatBreakOrdinal(breakRank)}
                    </span>
                  )}
                  {hasConflict && (
                    <span className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-[#EF4444] flex items-center justify-center z-10"
                      title="Seat Conflict On This Table">
                      <AlertTriangle className="w-3.5 h-3.5 text-white" />
                    </span>
                  )}
                  {/* Oval table shape with seat dots */}
                  <div className={styles.felt}>
                    {/* Center table info */}
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                      <span className="text-xs text-[#BDD0E2] uppercase tracking-wider">Table</span>
                      <span className="text-3xl font-bold text-white">{table.table_number}</span>
                      <span className={`text-sm font-semibold ${colors.text}`}>
                        {table.player_count}/{maxSeats}
                      </span>
                      {(pendingVerifyCount > 0 || incomingMoveCount > 0 || blindedOffCount > 0) && (
                        <div className="mt-1 flex flex-wrap items-center justify-center gap-1 max-w-[85%]">
                          {pendingVerifyCount > 0 && (
                            <span
                              className="px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5] text-[10px] font-bold whitespace-nowrap"
                              title={`${pendingVerifyCount} Awaiting Dealer Verification`}
                            >
                              {pendingVerifyCount} Pending Verify
                            </span>
                          )}
                          {incomingMoveCount > 0 && (
                            <span
                              className="px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF] text-[10px] font-bold whitespace-nowrap"
                              title={`${incomingMoveCount} Incoming Move`}
                            >
                              {incomingMoveCount} Incoming Move
                            </span>
                          )}
                          {blindedOffCount > 0 && (
                            <span
                              className="px-2 py-0.5 rounded-full bg-[#EF4444]/20 border border-[#EF4444]/60 text-[#FCA5A5] text-[10px] font-bold whitespace-nowrap"
                              title={`${blindedOffCount} Blinded Off`}
                            >
                              {blindedOffCount} Blinded Off
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Seat dots positioned around oval */}
                    {seatPositions.map(pos => {
                      const isOccupied = occupiedSeats.includes(pos.seat);
                      const isConflicted = conflictSeatKeys.has(`${table.table_number}:${pos.seat}`);
                      const isPendingSeat = pendingSeatNumbers.has(pos.seat);
                      return (
                        <div
                          key={pos.seat}
                          data-seat={pos.seat}
                          data-occupied={isOccupied}
                          data-pending={isPendingSeat}
                          data-conflict={isConflicted}
                          className={`absolute flex items-center justify-center text-xs font-bold w-6 h-6 rounded-full border-2 ${isConflicted
                            ? 'bg-[#EF4444] border-white animate-pulse'
                            : isPendingSeat
                              ? 'bg-[#040D18] border-[#FCA5A5]'
                              : isOccupied
                                ? `${colors.dot} border-white/30`
                                : 'bg-transparent border-[#445E77]'
                            }`}
                          style={{
                            left: `${pos.x}%`,
                            top: `${pos.y}%`,
                            transform: 'translate(-50%, -50%)'
                          }}
                        >{pos.seat}</div>
                      );
                    })}
                  </div>
                </SatinButton>
              );
            })}
            {room.empty.map(t => <SatinButton variant="card" key={t.table_number} className={styles.table}
              onClick={() => setTask({mode:'move', destination:t.table_number})}>
              <div className={styles.felt}><b>Table {t.table_number}</b><small>{t.max_seats} Open Seats</small>Assign A Player</div>
            </SatinButton>)}
          </div>

          {tables.length === 0 && !room.empty.length && (
            <div className="text-center py-16">
              <LayoutGrid className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
              <p className="text-[#BDD0E2]">No Active Tables</p>
            </div>
          )}

          {/* ===== SEAT CONFLICTS ===== */}
          {seatConflicts.length > 0 && (
            <div className="mt-4">
              <div className="flex items-center gap-2 mb-2">
                <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
                <h2 className="text-sm font-semibold text-[#EF4444] uppercase tracking-wider">
                  Seat Conflicts ({seatConflicts.length})
                </h2>
              </div>
              <div className="bg-[#EF4444]/10 border-2 border-[#EF4444]/40 rounded-2xl overflow-hidden">
                <div className="divide-y divide-[#EF4444]/20">
                  {seatConflicts.map((c, i) => {
                    const rowKey = `${c.table_number}:${c.seat_number}`;
                    return (
                      <div
                        key={`${c.table_number}-${c.seat_number}-${i}`}
                        className="w-full px-4 py-3 flex items-center gap-3"
                      >
                        <button
                          onClick={() => {
                            const t = tables.find(tt => tt.table_number === c.table_number);
                            if (t) setSelectedTable(t);
                          }}
                          className="flex-1 min-w-0 flex items-center gap-3 text-left py-1 active:opacity-70"
                        >
                          <span className="px-2 py-1 rounded-lg bg-[#EF4444] text-white text-xs font-bold font-mono flex-shrink-0">
                            T{c.table_number}-S{c.seat_number}
                          </span>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-bold text-[#EF4444]">
                              Table {c.table_number} Seat {c.seat_number} Has {c.players?.length || 2} Players
                            </p>
                            <p className="text-xs text-[#F2F7FF] truncate">
                              {(c.players || []).filter(Boolean).join(' And ') || 'Unknown Players'}
                            </p>
                          </div>
                        </button>
                        <SatinButton variant="danger"
                          onClick={() => loadConflictPlan('one', c)}
                          disabled={conflictLoading !== null || conflictExecuting}
                          className="w-11 h-11 rounded-xl border border-[#EF4444]/40 flex items-center justify-center flex-shrink-0 active:bg-[#EF4444]/30 disabled:opacity-50"
                          title="Resolve This Seat"
                        >
                          {conflictLoading === rowKey
                            ? <Loader2 className="w-4 h-4 text-[#EF4444] animate-spin" />
                            : <Wrench className="w-4 h-4 text-[#EF4444]" />
                          }
                        </SatinButton>
                      </div>
                    );
                  })}
                </div>
                <div className="px-4 py-3 border-t border-[#EF4444]/20">
                  <SatinButton variant="danger"
                    onClick={() => loadConflictPlan('all')}
                    disabled={conflictLoading !== null || conflictExecuting}
                    className="w-full py-3.5 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-50"
                  >
                    {conflictLoading === 'all'
                      ? <><Loader2 className="w-4 h-4 animate-spin" /> Reading Conflicts...</>
                      : <><Wrench className="w-4 h-4" /> Resolve Conflicts Automatically</>
                    }
                  </SatinButton>
                  <p className="mt-2 text-xs text-[#BDD0E2]">
                    The Earliest Registered Player Keeps The Seat. Everyone After Them Moves To A Real Open Seat And Gets A Seat Change Card.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Wave 5: Multi-Room Zone Break Planner, Alternate Seat-Hold Queue, Conflict Guard & Find My Seat */}
          <Wave5TdOperationsPanels
            mode="tables"
            tournamentId={tournamentId}
            tournament={floor?.tournament || {}}
            tables={tables}
            alternates={floor?.alternates || []}
            wave5TablesData={floor}
            onToast={setToast}
          />
        </div>

        {/* ===== TABLE DETAIL MODAL ===== */}
        {selectedTable && (
          <SatinDialog
            id="td-table-detail"
            open
            onDismiss={() => setSelectedTable(null)}
            labelledBy="td-table-detail-title"
            className="items-end sm:items-center justify-center p-0 sm:p-4"
            sheetClassName="w-full max-w-lg max-h-[80vh] overflow-hidden flex flex-col p-0 rounded-t-2xl sm:rounded-2xl"
          >

              {/* Modal header */}
              <div className="flex items-center justify-between px-5 py-4 border-b border-[#445E77]">
                <div>
                  <h3 id="td-table-detail-title" className="text-lg font-bold text-white">Table {selectedTable.table_number}</h3>
                  {(() => {
                    const pendingOnTable = (selectedTable.players || []).filter(isPlayerPendingVerify).length;
                    const incomingOnTable = (selectedTable.players || []).filter(isPlayerIncomingMove).length;
                    const blindedOnTable = (selectedTable.players || []).filter(isPlayerBlindedOff).length;
                    return (
                      <div className="flex items-center gap-2 flex-wrap mt-0.5">
                        <p className="text-xs text-[#BDD0E2]">
                          {selectedTable.player_count} Players, {selectedTable.available_seats} Seats Open
                        </p>
                        {pendingOnTable > 0 && (
                          <span className="px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5] text-[10px] font-bold whitespace-nowrap">
                            {pendingOnTable} Pending Verify
                          </span>
                        )}
                        {incomingOnTable > 0 && (
                          <span className="px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF] text-[10px] font-bold whitespace-nowrap">
                            {incomingOnTable} Incoming Move
                          </span>
                        )}
                        {blindedOnTable > 0 && (
                          <span className="px-2 py-0.5 rounded-full bg-[#EF4444]/20 border border-[#EF4444]/60 text-[#FCA5A5] text-[10px] font-bold whitespace-nowrap">
                            {blindedOnTable} Blinded Off
                          </span>
                        )}
                      </div>
                    );
                  })()}
                </div>
                <SatinButton variant="secondary" onClick={() => setSelectedTable(null)} aria-label="Close Table Details"
                  className="w-10 h-10 rounded-full flex items-center justify-center active:bg-[#1B3753]">
                  <X className="w-5 h-5 text-[#F2F7FF]" />
                </SatinButton>
              </div>

              {/* Seat layout visual */}
              <div className="px-5 py-4">
                <div className="relative w-full aspect-[2/1] bg-[#1054AE]/10 rounded-[50%] border-2 border-[#1054AE]/30 mx-auto max-w-xs">
                  {getSeatPositions(selectedTable.max_seats || 9).map(pos => {
                    const player = selectedTable.players.find(p => p.seat_number === pos.seat);
                    const posConflicted = conflictSeatKeys.has(`${selectedTable.table_number}:${pos.seat}`);
                    const posPending = isPlayerPendingVerify(player);
                    return (
                      <div key={pos.seat} className="absolute flex flex-col items-center"
                        style={{ left: `${pos.x}%`, top: `${pos.y}%`, transform: 'translate(-50%, -50%)' }}>
                        {player?.avatar_url ? (
                          <img src={player.avatar_url} alt="" width={28} height={28} loading="lazy" decoding="async" className={`w-7 h-7 rounded-full object-cover border-2 ${posConflicted ? 'border-[#EF4444]' : posPending ? 'border-[#FCA5A5]' : 'border-white/30'}`} />
                        ) : (
                          <div className={`w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold ${posConflicted ? 'bg-[#EF4444] text-white' : posPending ? 'bg-[#EF4444]/25 border border-[#FCA5A5] text-[#FCA5A5]' : player ? 'bg-[#1054AE] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
                            }`}>
                            {player ? (player.player_name?.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) || pos.seat) : pos.seat}
                          </div>
                        )}
                        {player && (
                          <span className={`text-[8px] mt-0.5 max-w-[50px] truncate text-center ${posPending ? 'text-[#FCA5A5] font-bold' : 'text-[#BDD0E2]'}`}>
                            {player.player_name?.split(' ')[0]}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Player list */}
              <div className="flex-1 overflow-y-auto px-5 pb-5">
                {/* One-Tap Verify Table (Batch Verification) */}
                {(() => {
                  const pendingOnTable = (selectedTable.players || []).filter(isPlayerPendingVerify).length;
                  if (pendingOnTable === 0) return null;
                  const isVerifying = verifyingTableNum === Number(selectedTable.table_number);
                  return (
                    <div className="mb-3">
                      <SatinButton
                        variant="primary"
                        onClick={() => handleVerifyTableBatch(selectedTable)}
                        disabled={isVerifying}
                        data-testid="td-verify-table-btn"
                        className="w-full min-h-[44px] px-3 py-2.5 rounded-xl border border-[#1054AE] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        {isVerifying
                          ? <Loader2 className="w-4 h-4 animate-spin" />
                          : <CheckCircle2 className="w-4 h-4" />}
                        {isVerifying ? 'Verifying Table...' : `Verify Table (${pendingOnTable} Pending)`}
                      </SatinButton>
                    </div>
                  );
                })()}

                {/* Break Order Controls */}
                <div className="flex gap-2 mb-3">
                  <SatinButton variant="primary"
                    onClick={() => updateBreakOrder(selectedTable.table_number, 'first')}
                    disabled={breakOrderBusy}
                    className="flex-1 min-h-[44px] sm:min-h-[40px] px-3 py-2 rounded-xl border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-1.5 active:bg-[#1054AE]/25 disabled:opacity-50"
                  >
                    <ListOrdered className="w-3.5 h-3.5" />
                    Set Break 1st
                  </SatinButton>
                  {breakOrder.includes(selectedTable.table_number) ? (
                    <SatinButton variant="secondary"
                      onClick={() => updateBreakOrder(selectedTable.table_number, 'remove')}
                      disabled={breakOrderBusy}
                      className="min-h-[44px] sm:min-h-[40px] px-3 py-2 rounded-xl border border-[#445E77] text-[#BDD0E2] text-xs font-bold active:bg-[#1B3753] disabled:opacity-50"
                    >
                      Remove Order
                    </SatinButton>
                  ) : (
                    <SatinButton variant="secondary"
                      onClick={() => updateBreakOrder(selectedTable.table_number, 'add')}
                      disabled={breakOrderBusy}
                      className="min-h-[44px] sm:min-h-[40px] px-3 py-2 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold active:bg-[#1B3753] disabled:opacity-50"
                    >
                      Queue Next
                    </SatinButton>
                  )}
                </div>

                <div className="space-y-1">
                  {[...selectedTable.players]
                    .sort((a, b) => a.seat_number - b.seat_number)
                    .map(player => {
                      const seatConflicted = conflictSeatKeys.has(`${selectedTable.table_number}:${player.seat_number}`);
                      const pendingVerify = isPlayerPendingVerify(player);
                      const incomingMove = isPlayerIncomingMove(player);
                      const blindedOff = isPlayerBlindedOff(player);
                      return (
                      <div key={player.entry_id}
                        className={`flex items-center gap-3 px-3 py-3 rounded-xl ${seatConflicted ? 'bg-[#EF4444]/15 ring-1 ring-[#EF4444]/50' : pendingVerify ? 'bg-[#EF4444]/10 ring-1 ring-[#EF4444]/40' : 'bg-[#132A42]/50'}`}>
                        {player.avatar_url ? (
                          <img src={player.avatar_url} alt="" width={28} height={28} loading="lazy" decoding="async" className={`w-7 h-7 rounded-full object-cover border-2 flex-shrink-0 ${pendingVerify ? 'border-[#FCA5A5]' : 'border-[#1054AE]/40'}`} />
                        ) : (
                          <span className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${pendingVerify ? 'bg-[#EF4444]/15 text-[#FCA5A5]' : 'bg-[#1054AE]/20 text-[#F2F7FF]'}`}>
                            {player.seat_number}
                          </span>
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                            <p className="text-sm font-medium text-[#F2F7FF] truncate">{player.player_name}</p>
                            {incomingMove && (
                              <span className="flex-shrink-0 px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF] text-[10px] font-bold whitespace-nowrap">
                                Incoming Move
                              </span>
                            )}
                            {blindedOff && (
                              <span className="flex-shrink-0 px-2 py-0.5 rounded-full bg-[#EF4444]/20 border border-[#EF4444]/60 text-[#FCA5A5] text-[10px] font-bold whitespace-nowrap">
                                Blinded Off
                              </span>
                            )}
                            {pendingVerify && (
                              <span className="flex-shrink-0 px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5] text-[10px] font-bold whitespace-nowrap">
                                Pending Verify
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#BDD0E2]">
                            {formatChips(player.current_chips)} Chips
                            {player.rebuy_count > 0 && ` - ${player.rebuy_count}R`}
                            {player.addon_taken && ' - A'}
                          </p>
                          {seatConflicted && (
                            <p className="text-xs font-bold text-[#EF4444] mt-0.5">
                              Seat Conflict, Move One Player
                            </p>
                          )}
                        </div>
                        <div className="flex gap-1">
                          <SatinButton variant="secondary"
                            onClick={() => router.push(`/commander/td/${tournamentId}/players?move=${player.entry_id}`)}
                            className="w-10 h-10 rounded-lg flex items-center justify-center active:bg-[#1B3753]"
                            title="Move Player"
                          >
                            <ArrowRightLeft className="w-4 h-4 text-[#BDD0E2]" />
                          </SatinButton>
                          <SatinButton variant="danger"
                            onClick={() => handleEliminate(player.entry_id, player.player_name)}
                            disabled={actionLoading === player.entry_id}
                            className="w-10 h-10 rounded-lg flex items-center justify-center active:bg-[#EF4444]/20 disabled:opacity-50"
                            title="Eliminate"
                          >
                            {actionLoading === player.entry_id
                              ? <Loader2 className="w-4 h-4 text-[#EF4444] animate-spin" />
                              : <UserX className="w-4 h-4 text-[#EF4444]" />
                            }
                          </SatinButton>
                        </div>
                      </div>
                      );
                    })}
                </div>

                {selectedTable.players.length > 0 && (
                  <SatinButton variant="danger" className="mt-4 w-full" disabled={tableBreakInProgress || balanceExecuting}
                    onClick={() => {
                      setTask({mode:'break', table:selectedTable.table_number});
                      setSelectedTable(null);
                      setBalanceSuggestion(null);
                    }}>Review Break For Table {selectedTable.table_number}</SatinButton>
                )}
              </div>
          </SatinDialog>
        )}

        {/* ===== BALANCE MOVES SHEET ===== */}
        {balanceSuggestion && (
          <SatinDialog
            id="td-balance-moves"
            open
            onDismiss={() => { if (!balanceExecuting) { setBalanceSuggestion(null); setBalanceFailures([]); } }}
            disableEscape={balanceExecuting}
            labelledBy="td-balance-moves-title"
            className="items-end sm:items-center justify-center p-0 sm:p-4"
            sheetClassName="w-full max-w-lg max-h-[85vh] overflow-hidden flex flex-col p-0 rounded-t-2xl sm:rounded-2xl"
          >
              <div className="px-5 py-4 border-b border-[#445E77] flex items-start gap-3">
                <div className="w-10 h-10 rounded-full bg-[#0C55C0]/20 flex items-center justify-center flex-shrink-0">
                  <Scale className="w-5 h-5 text-[#F2F7FF]" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 id="td-balance-moves-title" className="text-lg font-bold text-white">
                    {balanceSuggestion.type === 'break' ? 'Break And Rebalance' : 'Balance Tables'}
                  </h3>
                  <p className="text-xs text-[#BDD0E2]">{balanceSuggestion.message || 'Review The Proposed Moves'}</p>
                  {/* Players the plan could not seat anywhere. The route used to
                      drop these silently while still reporting the full
                      headcount, so the floor could approve a break that leaves
                      people at a table it believes is being emptied. */}
                  {(balanceSuggestion.unplaced || []).length > 0 && (
                    <p className="mt-1 text-xs font-bold text-[#EF4444]">
                      {balanceSuggestion.unplaced.length} Player(s) Have Nowhere To Go:{' '}
                      {balanceSuggestion.unplaced.map(u => u.player_name || 'Unknown').join(', ')}
                    </p>
                  )}
                </div>
                <SatinButton variant="secondary" onClick={() => { setBalanceSuggestion(null); setBalanceFailures([]); }}
                  disabled={balanceExecuting}
                  aria-label="Close Balance Sheet"
                  className="w-10 h-10 rounded-full flex items-center justify-center active:bg-[#1B3753] disabled:opacity-50 flex-shrink-0">
                  <X className="w-5 h-5 text-[#F2F7FF]" />
                </SatinButton>
              </div>

              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
                {/* Per-table before -> after player count delta preview */}
                {(() => {
                  const baseCounts = balanceSuggestion.table_counts || {};
                  const deltas = {};
                  const tableSet = new Set(Object.keys(baseCounts).map(Number).filter(Number.isFinite));
                  (balanceSuggestion.moves || []).forEach(m => {
                    const fromT = Number(m.from_table);
                    const toT = Number(m.to_table);
                    if (Number.isFinite(fromT)) {
                      tableSet.add(fromT);
                      deltas[fromT] = (deltas[fromT] || 0) - 1;
                    }
                    if (Number.isFinite(toT)) {
                      tableSet.add(toT);
                      deltas[toT] = (deltas[toT] || 0) + 1;
                    }
                  });
                  const sortedTables = [...tableSet].sort((a, b) => a - b);
                  if (sortedTables.length === 0) return null;
                  return (
                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold text-[#9FB3C8] uppercase tracking-wider">
                        Table Player Count Delta (Before To After)
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {sortedTables.map(tn => {
                          const before = Number(baseCounts[tn] ?? (tables.find(t => t.table_number === tn)?.player_count || 0));
                          const delta = deltas[tn] || 0;
                          const after = Math.max(0, before + delta);
                          const isBreak = tn === balanceSuggestion.table_to_break;
                          const badgeClass = isBreak || delta < 0
                            ? 'bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444]'
                            : delta > 0
                              ? 'bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF]'
                              : 'bg-[#132240] border border-[#1E3A5F] text-[#9FB3C8]';
                          return (
                            <span key={tn} className={`px-2.5 py-1 rounded-lg text-xs font-bold font-mono ${badgeClass}`}>
                              T{tn}: {before} -&gt; {after}
                              {delta !== 0 ? ` (${delta > 0 ? '+' : ''}${delta})` : ''}
                              {isBreak ? ' Break' : ''}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-[#9FB3C8] uppercase tracking-wider">
                    Proposed Moves ({(balanceSuggestion.moves || []).length})
                  </p>
                  {(balanceSuggestion.moves || []).map(m => {
                    const keepApartPlan = buildKeepApartAvoidancePlan(
                      m.player_id || m.player_name || '',
                      tables,
                      keepApartGroups
                    );
                    const justification = m.tda_reason || m.justification || keepApartPlan.tdaReason;
                    const isKeepApartApplied = Boolean(m.keep_apart_applied || keepApartPlan.avoidedConflicts);
                    return (
                      <div key={m.entry_id} className="flex items-center gap-2 px-3 py-2.5 bg-[#132240] border border-[#1E3A5F] rounded-xl">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-[#F2F7FF] truncate">
                            {m.player_name || 'Player'}
                          </p>
                          <p className="text-xs text-[#9FB3C8]">
                            Table {m.from_table} Seat {m.from_seat ?? '-'} To Table {m.to_table} Seat {m.to_seat}
                          </p>
                          <span
                            className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold"
                            style={{
                              background: isKeepApartApplied ? '#1054AE' : '#0A1829',
                              color: '#F2F7FF',
                              border: '1px solid #1E3A5F',
                            }}
                          >
                            <Shield className="w-3 h-3" /> {justification}
                          </span>
                        </div>
                        <span className="px-2 py-0.5 rounded bg-[#EF4444]/15 text-[#EF4444] text-xs font-bold font-mono flex-shrink-0">
                          T{m.from_table}-S{m.from_seat ?? '-'} (-1)
                        </span>
                        <ArrowRightLeft className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0" />
                        <span className="px-2 py-0.5 rounded bg-[#1054AE]/15 text-[#F2F7FF] text-xs font-bold font-mono flex-shrink-0">
                          T{m.to_table}-S{m.to_seat} (+1)
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* Per-move failures returned by balance-execute */}
                {balanceFailures.length > 0 && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl overflow-hidden">
                    <p className="px-3 py-2 text-xs font-bold text-[#EF4444] uppercase tracking-wider border-b border-[#EF4444]/20">
                      {balanceFailures.length} Move{balanceFailures.length === 1 ? '' : 's'} Failed
                    </p>
                    <div className="divide-y divide-[#EF4444]/15">
                      {balanceFailures.map(f => (
                        <div key={f.entry_id || f.player_name} className="px-3 py-2">
                          <p className="text-sm font-medium text-[#F2F7FF]">{f.player_name}</p>
                          <p className="text-xs text-[#EF4444]">{f.error}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="px-5 pb-5 pt-2 border-t border-[#445E77] flex gap-3">
                <SatinButton variant="secondary" onClick={() => { setBalanceSuggestion(null); setBalanceFailures([]); }}
                  disabled={balanceExecuting}
                  className="flex-1 py-3.5 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753] disabled:opacity-50">
                  Cancel
                </SatinButton>
                <SatinButton variant="primary" onClick={handleBalanceExecute}
                  disabled={balanceExecuting || tableBreakInProgress || (balanceSuggestion.moves || []).length === 0}
                  className="flex-1 py-3.5 rounded-xl text-white font-bold flex items-center justify-center gap-2 active:opacity-80 disabled:opacity-50">
                  {balanceExecuting
                    ? <><Loader2 className="w-4 h-4 animate-spin" /> Moving...</>
                    : <><Printer className="w-4 h-4" /> Move {(balanceSuggestion.moves || []).length} &amp; Print</>
                  }
                </SatinButton>
              </div>
          </SatinDialog>
        )}

        {/* ===== SEAT CONFLICT REPAIR SHEET ===== */}
        {conflictPlan && (
          <SatinDialog
            id="td-seat-conflict-repair"
            open
            onDismiss={closeConflictSheet}
            disableEscape={conflictExecuting}
            labelledBy="td-seat-conflict-title"
            className="items-end sm:items-center justify-center p-0 sm:p-4"
            sheetClassName="w-full max-w-lg max-h-[85vh] overflow-hidden flex flex-col p-0 rounded-t-2xl sm:rounded-2xl"
          >
              <div className="px-5 py-4 border-b border-[#445E77] flex items-start gap-3">
                <div className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${conflictResult ? 'bg-[#1054AE]/20' : 'bg-[#EF4444]/20'}`}>
                  {conflictResult
                    ? <CheckCircle2 className="w-5 h-5 text-[#F2F7FF]" />
                    : <Wrench className="w-5 h-5 text-[#EF4444]" />
                  }
                </div>
                <div className="flex-1 min-w-0">
                  <h3 id="td-seat-conflict-title" className="text-lg font-bold text-white">
                    {conflictResult ? 'Seat Conflicts Repaired' : 'Resolve Seat Conflicts'}
                  </h3>
                  <p className="text-xs text-[#BDD0E2]">
                    {conflictResult
                      ? `${conflictResult.resolved.length} Player${conflictResult.resolved.length === 1 ? '' : 's'} Moved${conflictResult.failed.length > 0 ? `, ${conflictResult.failed.length} Failed` : ''}`
                      : `${conflictPlan.conflicts.length} Contested Seat${conflictPlan.conflicts.length === 1 ? '' : 's'}, ${conflictPlan.players_to_move} Player${conflictPlan.players_to_move === 1 ? '' : 's'} To Move`
                    }
                  </p>
                </div>
                <SatinButton variant="secondary" onClick={closeConflictSheet}
                  disabled={conflictExecuting}
                  aria-label="Close Conflict Repair"
                  className="w-10 h-10 rounded-full flex items-center justify-center active:bg-[#1B3753] disabled:opacity-50 flex-shrink-0">
                  <X className="w-5 h-5 text-[#F2F7FF]" />
                </SatinButton>
              </div>

              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
                {/* Plan: who keeps the chair, who gets up. This is the part the
                    floor-view alert never says. */}
                {!conflictResult && conflictPlan.conflicts.map(c => (
                  <div key={`${c.table_number}-${c.seat_number}`}
                    className="bg-[#132A42]/40 rounded-xl overflow-hidden border border-[#445E77]">
                    <div className="px-3 py-2 flex items-center gap-2 border-b border-[#445E77]">
                      <span className="px-2 py-1 rounded-lg bg-[#EF4444] text-white text-xs font-bold font-mono">
                        T{c.table_number}-S{c.seat_number}
                      </span>
                      <span className="text-xs text-[#BDD0E2]">
                        Table {c.table_number}, Seat {c.seat_number}
                      </span>
                    </div>
                    <div className="px-3 py-2 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                      <span className="flex-1 min-w-0 text-sm font-medium text-[#F2F7FF] truncate">
                        {c.keeps_seat?.player_name || 'Player'}
                      </span>
                      <span className="text-xs text-[#F2F7FF] font-bold flex-shrink-0">Keeps The Seat</span>
                    </div>
                    {(c.must_move || []).map(m => (
                      <div key={m.entry_id} className="px-3 py-2 flex items-center gap-2 border-t border-[#445E77]/60">
                        <ArrowRightLeft className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                        <span className="flex-1 min-w-0 text-sm font-medium text-[#F2F7FF] truncate">
                          {m.player_name || 'Player'}
                        </span>
                        <span className="text-xs text-[#BDD0E2] font-mono flex-shrink-0">
                          {formatChips(m.current_chips)}
                        </span>
                        <span className="text-xs text-[#F2F7FF] font-bold flex-shrink-0">Moves</span>
                      </div>
                    ))}
                  </div>
                ))}

                {/* Result: exactly where each player went */}
                {conflictResult && conflictResult.resolved.length > 0 && (
                  <div className="space-y-1">
                    {conflictResult.resolved.map(r => (
                      <div key={r.entry_id} className="flex items-center gap-2 px-3 py-2.5 bg-[#132A42]/50 rounded-xl">
                        <span className="flex-1 min-w-0 text-sm font-medium text-[#F2F7FF] truncate">
                          {r.player_name || 'Player'}
                        </span>
                        <span className="text-xs text-[#BDD0E2] font-mono flex-shrink-0">
                          T{r.from_table}-S{r.from_seat ?? '-'}
                        </span>
                        <ArrowRightLeft className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0" />
                        <span className="text-xs font-bold text-[#F2F7FF] font-mono flex-shrink-0">
                          T{r.to_table}-S{r.to_seat}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {conflictResult && conflictResult.resolved.length === 0 && (
                  <p className="text-sm text-[#BDD0E2] text-center py-6">No Players Were Moved.</p>
                )}

                {conflictResult && conflictResult.failed.length > 0 && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl overflow-hidden">
                    <p className="px-3 py-2 text-xs font-bold text-[#EF4444] uppercase tracking-wider border-b border-[#EF4444]/20">
                      {conflictResult.failed.length} Player{conflictResult.failed.length === 1 ? '' : 's'} Could Not Be Moved
                    </p>
                    <div className="divide-y divide-[#EF4444]/15">
                      {conflictResult.failed.map(f => (
                        <div key={f.entry_id || f.player_name} className="px-3 py-2">
                          <p className="text-sm font-medium text-[#F2F7FF]">{f.player_name || 'Player'}</p>
                          <p className="text-xs text-[#EF4444]">{f.error || 'Move Failed'}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {conflictResult?.print_job_id && (
                  <div className="flex items-center gap-2 px-3 py-2.5 bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-xl">
                    <Printer className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                    <p className="text-xs text-[#F2F7FF]">
                      Seat Change Cards Queued At The Print Station.
                    </p>
                  </div>
                )}
              </div>

              <div className="px-5 pb-5 pt-2 border-t border-[#445E77] flex gap-3">
                {conflictResult ? (
                  <SatinButton variant="primary" onClick={closeConflictSheet}
                    className="w-full py-3.5 rounded-xl text-white text-base font-bold active:scale-[0.98] transition-transform">
                    Done
                  </SatinButton>
                ) : (
                  <>
                    <SatinButton variant="secondary" onClick={closeConflictSheet}
                      disabled={conflictExecuting}
                      className="flex-1 py-3.5 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753] disabled:opacity-50">
                      Cancel
                    </SatinButton>
                    <SatinButton variant="danger" onClick={executeConflictPlan}
                      disabled={conflictExecuting || conflictPlan.players_to_move === 0}
                      className="flex-1 py-3.5 rounded-xl text-white font-bold flex items-center justify-center gap-2 active:opacity-80 disabled:opacity-50">
                      {conflictExecuting
                        ? <><Loader2 className="w-4 h-4 animate-spin" /> Moving...</>
                        : <><Printer className="w-4 h-4" /> Move {conflictPlan.players_to_move} &amp; Print</>
                      }
                    </SatinButton>
                  </>
                )}
              </div>
          </SatinDialog>
        )}

        {/* ===== SEAT DRAW RESULTS SHEET ===== */}
        {seatDrawResults && (
          <SatinDialog
            id="td-seat-draw-results"
            open
            onDismiss={() => setSeatDrawResults(null)}
            labelledBy="td-seat-draw-title"
            className="items-end sm:items-center justify-center p-0 sm:p-4"
            sheetClassName="w-full max-w-lg max-h-[85vh] overflow-hidden flex flex-col p-0 rounded-t-2xl sm:rounded-2xl"
          >
              <div className="px-5 py-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-[#1054AE]/20 flex items-center justify-center flex-shrink-0">
                    <Shuffle className="w-5 h-5 text-[#F2F7FF]" />
                  </div>
                  <div>
                    <h3 id="td-seat-draw-title" className="text-lg font-bold text-white">Seat Draw Complete</h3>
                    <p className="text-xs text-[#BDD0E2]">
                      {seatDrawResults.message || `${seatDrawResults.players_drawn || 0} Players Seated`}
                    </p>
                  </div>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                {(() => {
                  const groups = {};
                  (seatDrawResults.assignments || []).forEach(a => {
                    const key = a.table_number ?? 0;
                    if (!groups[key]) groups[key] = [];
                    groups[key].push(a);
                  });
                  const tableNums = Object.keys(groups).map(Number).sort((a, b) => a - b);
                  if (tableNums.length === 0) {
                    return <p className="text-sm text-[#BDD0E2] text-center py-6">No Assignments Returned</p>;
                  }
                  return tableNums.map(tn => (
                    <div key={tn}>
                      <p className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider mb-2">Table {tn}</p>
                      <div className="space-y-1">
                        {groups[tn].sort((a, b) => (a.seat_number || 0) - (b.seat_number || 0)).map(a => (
                          <div key={a.entry_id} className="flex items-center gap-3 px-3 py-2.5 bg-[#132A42]/50 rounded-xl">
                            <span className="w-7 h-7 rounded-full bg-[#0C55C0]/20 text-[#F2F7FF] flex items-center justify-center text-xs font-bold flex-shrink-0">
                              {a.seat_number}
                            </span>
                            <span className="flex-1 text-sm font-medium text-[#F2F7FF] truncate">{a.player_name || 'Player'}</span>
                            <span className="text-xs text-[#BDD0E2] font-mono">T{a.table_number}-S{a.seat_number}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ));
                })()}
              </div>
              <div className="px-5 pb-5 pt-2 border-t border-[#445E77]">
                <SatinButton variant="primary" onClick={() => setSeatDrawResults(null)}
                  className="w-full py-3.5 rounded-xl text-white text-base font-bold active:scale-[0.98] transition-transform">
                  Done
                </SatinButton>
              </div>
          </SatinDialog>
        )}

        {/* ===== POST-BREAK SEAT-CHANGE CARDS SUMMARY ===== */}
        {lastBreakReceipts && (
          <SatinDialog
            id="td-break-receipts-summary"
            open
            onDismiss={() => setLastBreakReceipts(null)}
            labelledBy="td-break-receipts-title"
            className="items-end sm:items-center justify-center p-0 sm:p-4"
            sheetClassName="w-full max-w-lg max-h-[80vh] overflow-hidden flex flex-col p-0 rounded-t-2xl sm:rounded-2xl"
          >
              <div className="px-5 py-4 border-b border-[#445E77] flex items-center justify-between">
                <div>
                  <h3 id="td-break-receipts-title" className="text-lg font-bold text-white">{lastBreakReceipts.title}</h3>
                  <p className="text-xs text-[#BDD0E2]">
                    {lastBreakReceipts.receipts.length} Seat-Change Card{lastBreakReceipts.receipts.length === 1 ? '' : 's'} Ready
                  </p>
                </div>
                <SatinButton variant="secondary" onClick={() => setLastBreakReceipts(null)} aria-label="Close Seat-Change Cards"
                  className="w-10 h-10 rounded-full flex items-center justify-center active:bg-[#1B3753]">
                  <X className="w-5 h-5 text-[#F2F7FF]" />
                </SatinButton>
              </div>
              <div className="flex-1 overflow-y-auto px-5 py-3 space-y-1">
                {lastBreakReceipts.receipts.map((r, i) => (
                  <div key={i} className="flex items-center gap-2 px-3 py-2.5 bg-[#132A42]/50 rounded-xl">
                    <span className="flex-1 min-w-0 text-sm font-medium text-[#F2F7FF] truncate">{r.player_name || 'Player'}</span>
                    <span className="text-xs text-[#BDD0E2] font-mono">T{r.from_table ?? '-'}-S{r.from_seat ?? '-'}</span>
                    <ArrowRightLeft className="w-3.5 h-3.5 text-[#F2F7FF]" />
                    <span className="text-xs font-bold text-[#F2F7FF] font-mono">T{r.to_table}-S{r.to_seat}</span>
                  </div>
                ))}
              </div>
              <div className="px-5 pb-5 pt-3 border-t border-[#445E77] flex gap-3">
                <SatinButton variant="secondary" onClick={() => setLastBreakReceipts(null)}
                  className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-medium">
                  Done
                </SatinButton>
                <SatinButton variant="primary" onClick={() => printAutoBreakReceipts({ receipts: lastBreakReceipts.receipts })}
                  className="flex-1 py-3 rounded-xl text-white font-bold flex items-center justify-center gap-2">
                  <Printer className="w-4 h-4" /> Reprint All Cards
                </SatinButton>
              </div>
          </SatinDialog>
        )}

        {/* ===== CONFIRMATION MODAL ===== */}
        {confirmAction && (
          <SatinDialog
            id="td-table-confirm-action"
            open
            onDismiss={() => setConfirmAction(null)}
            labelledBy="td-table-confirm-title"
            tone={confirmAction.type === 'eliminate' ? 'danger' : 'info'}
            sheetClassName="w-full max-w-sm p-6"
          >
              <div className="text-center mb-4">
                <div className="w-14 h-14 rounded-full mx-auto mb-3 flex items-center justify-center" style={{ backgroundColor: `${confirmAction.color}20` }}>
                  {confirmAction.type === 'seat_draw'
                    ? <Shuffle className="w-7 h-7" style={{ color: confirmAction.color }} />
                    : <UserX className="w-7 h-7" style={{ color: confirmAction.color }} />
                  }
                </div>
                <h3 id="td-table-confirm-title" className="text-lg font-bold text-white">{confirmAction.message}</h3>
                <p className="text-sm text-[#BDD0E2] mt-1">{confirmAction.detail}</p>
              </div>
              <div className="flex gap-3">
                <SatinButton variant="secondary" onClick={() => setConfirmAction(null)}
                  className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753]">Cancel</SatinButton>
                <SatinButton
                  variant={confirmAction.type === 'eliminate' || confirmAction.color === '#EF4444' ? 'danger' : 'primary'}
                  onClick={async () => { setConfirmAction(null); await confirmAction.onConfirm(); }}
                  className="flex-1 py-3 rounded-xl font-bold active:opacity-80"
                >
                  Confirm
                </SatinButton>
              </div>
          </SatinDialog>
        )}

      </div>

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', top: 18, right: 16, left: 'auto', width: 'calc(100% - 32px)', zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,

          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} style={{
            background: 'none', border: 'none', color: '#fff',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
          }}>×</button>
        </div>
      )}

      {flightModalOpen && (
        <FlightMergeModal
          isOpen={flightModalOpen}
          write={safety.write}
          onClose={() => setFlightModalOpen(false)}
          tournamentId={tournamentId}
          tournament={floor?.tournament}
          entries={floor?.entries || []}
          venueId={floor?.tournament?.venue_id}
          onMerged={async () => {
            await fetchFloor();
            broadcastChange('tournaments');
          }}
          onToast={setToast}
        />
      )}

      <ConfirmDialog />
    </CommanderLayout>
  );
}
