import { cashierPlayerAlerts } from '../../../lib/commander/cashierVenueMode';
/**
 * Cashier Seat In Cash Game & Tournament QR Registration Modal
 * Lazy-loaded via next/dynamic on /commander/cashier (zero First-Load JS impact).
 *
 * One dialog, one job: it opens as Tournament Registration OR as Seat In Cash
 * Game and stays that way. It never offers the other job as a tab and never
 * switches on its own (it used to flip to cash seating when no tournament was
 * open, so the Tournament Registration tile opened a cash game dialog). The
 * only mode change left is a scanned satellite voucher, which is a tournament
 * entry by definition.
 *
 * Scanning stays inside the dialog: the camera renders here and a USB or
 * Bluetooth scanner is handled here, so a scan never closes the dialog.
 * Finding a player by name or phone stays inside it too (it used to close the
 * dialog for the page search and reopen it, losing the payment method and
 * Rapid Reg). A banned, suspended or self-excluded member is listed but cannot
 * be picked, the same refusal a card read gets from the scan endpoint.
 *
 * Enhancements:
 *  - Member photo face-match avatar & compliance/time/comp alert chips
 *  - Live Title 31 / MTL ($3,000) / CTR ($10,000) / Structuring Review alert badge on scan
 *  - Highlights 1-tap Confirm when exactly 1 tournament is open
 *  - Re-Entry (reentry_of), Add-On, and Rebuy detection for already-entered players
 *  - Optional 1-tap Auto-Print Seat Receipt via Star TSP100III / browser fallback
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import { X, Loader2, Armchair, Trophy, Printer, RefreshCw } from 'lucide-react';
import { cageFetch as commanderFetch, cageOffline, OFFLINE_CAGE_TEXT } from '../../../lib/commander/cageFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { getMemberCardQrPayload } from '../../../lib/commander/memberCardQr';
import { classifyHardwareScan, extractSatelliteVoucherToken } from '../../../lib/commander/hardwareWedge';
import { ticketSummary } from '../../../lib/commander/ticketScan';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { CASH_TX_PAYMENT_METHOD_OPTIONS } from '../../../lib/commander/paymentMethods';
import { resolveConfiguredReceiptCopies } from '../../../lib/commander/receiptCopyPolicy';
import { formatSeatAssignmentSlip, autoPrintReceipt } from '../../../lib/commander/receiptTemplates';
import {
  evaluateMemberScanAlerts,
  playScanTone,
  recordScanTelemetry,
} from '../../../lib/commander/scanFeedback';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import dlg from './CashierDialogs.module.css';
import CashierPlayerLookup from './CashierPlayerLookup';
import CashierTournamentCard from './CashierTournamentCard';
import CashierCashSeatPicker from './CashierCashSeatPicker';
import CashierRegistrationSelectedBanner from './CashierRegistrationSelectedBanner';
import {
  WALK_UP_NAME_MIN_CHARS, memberSearchRefusal, newRegistrationKey, registrationEntrant, registrationAttemptSignature, entrantFor, makeIdemKey,
} from './cashierRegistrationRules';
import { extractErrorMessage } from './cashierUtils';
import { staysInPractice } from './staysInPractice';
import { isIdExpiredStop, idExpiredOverrideFields } from './expiredIdStopClient';
import { scanSignal } from './cashierScanSignal';
import { useTitle31Watch } from './useTitle31Watch';
import { useSatelliteVoucher } from './useSatelliteVoucher';
import { useRegistrationCatalogAndSearch } from './useRegistrationCatalogAndSearch';
import { registrationRefusal, splitTournamentsByStaleness } from '../../../lib/commander/cashierDialogRules';
import { getStaffData } from '../../../lib/commander/clientAuth';
import {
  browserStorage,
  clearPendingRegistration,
  findPendingRegistration,
  readPendingRegistrations,
  registrationAnswerSettles,
  resolveRegistrationKey,
  savePendingRegistration,
  staffIdFromSession,
} from '../../../lib/commander/pendingRegistration';

export default function CashierSeatAndTournamentModal({
  mode = 'seat_cash',
  showClubFeatures = true,
  onChangeMode,
  venueId,
  businessDate = '',
  selectedPlayer = null,
  initialVoucherToken = '',
  onClearVoucher,
  onSelectPlayer,
  onClearPlayer,
  onMirrorDisplay,
  onNotify,
  onClose,
  // True only when a card read nobody asked for opened this dialog (the station
  // scan default), never for the tile, a deep link or a voucher.
  openedByUnpromptedScan = false,
  onNoOpenTournaments,
  // Expired-ID stop (2026-12-22): the page shows its dialog and hides this one
  // (kept mounted, so the attempt and its key survive) until it is settled.
  onIdExpiredStop = null,
  suspended = false,
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [rapidReg, setRapidReg] = useState(false);
  const [rapidRegCount, setRapidRegCount] = useState(0);

  // Inline QR scan input fallback if no player is selected yet
  const [scanInput, setScanInput] = useState('');
  const [scanningCode, setScanningCode] = useState(false);
  const scanInputRef = useRef(null);
  const lastAutoScanRef = useRef('');
  const lookupInFlightRef = useRef(false);
  const lookupByCodeRef = useRef(null);

  // "Change Player" keeps the current player until another card replaces it
  const [changingPlayer, setChangingPlayer] = useState(false);

  // Walk-up: a tournament entry for someone with no member card (name required, phone optional)
  const [walkUpName, setWalkUpName] = useState('');
  const [walkUpPhone, setWalkUpPhone] = useState('');

  // One retry key per registration attempt.
  const registrationAttemptRef = useRef({ signature: '', key: '' });
  const registerInFlightRef = useRef(false);
  const [pendingVersion, setPendingVersion] = useState(0);
  const [pendingStaffId] = useState(() => staffIdFromSession(getStaffData()) || 'terminal');
  const pendingScope = { venueId, staffId: pendingStaffId };

  // Cash seating selection state
  const [selectedTableNum, setSelectedTableNum] = useState('');
  const [selectedSeatNum, setSelectedSeatNum] = useState('');

  const [payMethod, setPayMethod] = useState('cash');
  const [lastSeatTicket, setLastSeatTicket] = useState(null);
  const [printingSeatTicket, setPrintingSeatTicket] = useState(false);
  const [showStaleTournaments, setShowStaleTournaments] = useState(false);
  const [voucherToken, setVoucherToken] = useState(initialVoucherToken || '');

  const {
    loading,
    loadFailed,
    loadData,
    tables,
    tournaments,
    listTruncated,
    autoPrintSeatCard,
    setAutoPrintSeatCard,
    autoPrintSeatTicket,
    userToggledSeatCardRef,
    venueDisplayName,
    venueReceiptLogo,
    playerEntryByTournament,
    entryLookupFailed,
    setEntryLookupVersion,
    cameraOn,
    videoRef,
    startCamera,
    stopCamera,
    nameQuery,
    setNameQuery,
    nameResults,
    nameLoading,
    nameError,
    nameSearchedFor,
    resetNameSearch,
  } = useRegistrationCatalogAndSearch({
    mode,
    venueId,
    selectedPlayer,
    selectedTableNum,
    setSelectedTableNum,
    openedByUnpromptedScan,
    initialVoucherToken,
    voucherToken,
    onNoOpenTournaments,
    setErrorMsg,
    lookupByCodeRef,
  });

  const qrPayload = getMemberCardQrPayload(selectedPlayer);
  const playerDisplayName = selectedPlayer
    ? (selectedPlayer.player_name || `${selectedPlayer.first_name || ''} ${selectedPlayer.last_name || ''}`.trim() || 'Member')
    : '';
  const walkUp = mode === 'register_tournament' && !selectedPlayer && walkUpName.trim().length >= WALK_UP_NAME_MIN_CHARS
    ? { name: walkUpName.trim().replace(/\s+/g, ' '), phone: walkUpPhone.trim() }
    : null;
  const pendingEntrantName = selectedPlayer ? playerDisplayName : (walkUp?.name || '');
  const pendingIdentity = entrantFor(selectedPlayer, pendingEntrantName);
  const pendingEntrant = mode === 'register_tournament' && (selectedPlayer || walkUp)
    ? registrationEntrant({ memberId: pendingIdentity.rawMemberId, userId: pendingIdentity.linkedUserId, walkUpName: pendingEntrantName })
    : '';
  const pendingAttempts = useMemo(() => {
    if (!pendingEntrant || !venueId) return [];
    const listed = new Set(tournaments.map((t) => String(t?.id || '')));
    return readPendingRegistrations(browserStorage(), { venueId, staffId: pendingStaffId })
      .filter((attempt) => attempt.entrant === pendingEntrant && listed.has(attempt.tournamentId));
  }, [pendingEntrant, venueId, pendingStaffId, tournaments, pendingVersion]);
  const memberAlerts = cashierPlayerAlerts(selectedPlayer ? evaluateMemberScanAlerts(selectedPlayer) : [], showClubFeatures);

  // Clear previous seat ticket & alerts only when switching mode or scanning a NEW player
  useEffect(() => {
    if (selectedPlayer?.id) {
      setLastSeatTicket(null);
      setErrorMsg('');
      setSuccessMsg('');
    }
  }, [selectedPlayer?.id]);

  useEffect(() => {
    setLastSeatTicket(null);
  }, [mode]);

  const handlePrintSeatTicket = useCallback(async (ticketPayload, { silent = false } = {}) => {
    if (!ticketPayload) return false;
    setPrintingSeatTicket(true);
    try {
      const slip = formatSeatAssignmentSlip(ticketPayload);
      const printRes = await autoPrintReceipt(slip);
      if (printRes?.printed) {
        if (!silent) {
          onNotify?.({
            type: 'success',
            text: `Seat Ticket Printed For Table ${ticketPayload.tableNumber}, Seat ${ticketPayload.seatNumber}`,
          });
        }
        return true;
      }
      if (!silent) {
        setErrorMsg('Could Not Print Seat Ticket. Check Printer Connection.');
      }
      return false;
    } catch {
      if (!silent) {
        setErrorMsg('Could Not Print Seat Ticket. Check Printer Connection.');
      }
      return false;
    } finally {
      setPrintingSeatTicket(false);
    }
  }, [onNotify]);

  const { title31Row, title31Unconfirmed, title31UnlinkedTotal } = useTitle31Watch({ venueId, businessDate, selectedPlayer });

  const {
    voucherInfo, setVoucherInfo, voucherLoading, voucherTargetId, setVoucherTargetId, lookupSatelliteVoucher,
    handleRedeemSatelliteVoucher,
  } = useSatelliteVoucher({
    mode, onChangeMode, venueId, selectedPlayer, initialVoucherToken, onClearVoucher, onMirrorDisplay, onNotify,
    submitting, setSubmitting, setErrorMsg, setSuccessMsg, tournaments, voucherToken, setVoucherToken,
    playerDisplayName,
  });

  const lookupByCode = useCallback(async (rawCode) => {
    const trimmed = String(rawCode || '').trim();
    if (!trimmed || !venueId || lookupInFlightRef.current) return;
    if (extractSatelliteVoucherToken(trimmed)) {
      if (mode !== 'register_tournament' && typeof onChangeMode === 'function') {
        onChangeMode('register_tournament');
      }
      await lookupSatelliteVoucher(trimmed);
      setScanInput('');
      return;
    }
    lookupInFlightRef.current = true;
    setScanningCode(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qr_code: trimmed, venue_id: venueId, record_visit: false, accept_ticket: mode === 'register_tournament' }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        scanSignal('failure');
        setErrorMsg(extractErrorMessage(json, 'Card Scan Failed'));
        return;
      }
      const { member, ticket } = apiData(json);
      if (ticket && !member) {
        scanSignal('failure');
        setErrorMsg(`${ticketSummary(ticket)}. They Have No Player Card On File, So Search By Name.`);
        setScanInput('');
        return;
      }
      if (member) {
        scanSignal('success');
        setChangingPlayer(false);
        onSelectPlayer?.(member);
        setScanInput('');
      } else {
        scanSignal('failure');
        setErrorMsg('Card Not Found At This Club');
      }
    } catch {
      scanSignal('failure');
      setErrorMsg('Network Error Scanning Card');
    } finally {
      lookupInFlightRef.current = false;
      setScanningCode(false);
    }
  }, [venueId, mode, onChangeMode, onSelectPlayer, lookupSatelliteVoucher]);

  lookupByCodeRef.current = lookupByCode;

  const handlePickSearchResult = (member) => {
    if (!member || memberSearchRefusal(member)) return;
    stopCamera();
    setErrorMsg('');
    setChangingPlayer(false);
    resetNameSearch();
    onSelectPlayer?.(member);
  };

  const handleManualCodeScan = async (e) => {
    e.preventDefault();
    const liveVal = scanInputRef.current?.value ?? scanInput;
    await lookupByCode(liveVal);
  };

  // Auto-focus scan input when no player is selected yet
  useEffect(() => {
    if (selectedPlayer && !changingPlayer) return undefined;
    const t = setTimeout(() => {
      try { scanInputRef.current?.focus(); } catch { /* ignore */ }
    }, 40);
    return () => clearTimeout(t);
  }, [selectedPlayer, changingPlayer]);

  useEffect(() => {
    setChangingPlayer(false);
    resetNameSearch();
  }, [selectedPlayer?.id, resetNameSearch]);

  // Auto-lookup structured QR codes typed without Enter suffix
  useEffect(() => {
    if (scanningCode) return undefined;
    const trimmed = scanInput.trim();
    if (!trimmed) {
      lastAutoScanRef.current = '';
      return undefined;
    }
    if (trimmed === lastAutoScanRef.current) return undefined;
    const parsed = classifyHardwareScan(trimmed);
    if (parsed.kind === 'satellite_voucher' && parsed.code) {
      const t = setTimeout(() => {
        lastAutoScanRef.current = trimmed;
        lookupSatelliteVoucher(parsed.code);
        setScanInput('');
      }, 260);
      return () => clearTimeout(t);
    }
    if (parsed.kind !== 'member_card' || !parsed.code) return undefined;
    const t = setTimeout(() => {
      lastAutoScanRef.current = trimmed;
      lookupByCode(parsed.code);
    }, 260);
    return () => clearTimeout(t);
  }, [scanningCode, scanInput, lookupByCode, lookupSatelliteVoucher]);

  const maybePrintBuyinReceipt = async (tournament, entryData, actionLabel, entrantName = playerDisplayName) => {
    try {
      const {
        autoPrintReceipt: dispatchAutoPrint,
        buildBuyinReceiptsHtml,
        buildBuyinThermalPayload,
      } = await import('../../../lib/commander/receiptTemplates');
      let staffMeta = {};
      let venueMeta = {};
      try { staffMeta = JSON.parse(localStorage.getItem('commander_staff') || '{}') || {}; } catch { /* ignore */ }
      try { venueMeta = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {}; } catch { /* ignore */ }
      const seatAssign = entryData?.seat_assignment || entryData?.entry || entryData || {};
      const entryRow = entryData?.entry || {};
      const resolvedVenueName = venueDisplayName || staffMeta.venue_name || venueMeta.name || entryData?.venue_name || selectedPlayer?.venue_name || 'Poker Room';
      const copies = resolveConfiguredReceiptCopies('tournament', ['CUSTOMER COPY']);
      const receiptData = {
        venue_name: resolvedVenueName,
        venueName: resolvedVenueName,
        venueLogoUrl: venueReceiptLogo || venueMeta.logo_url || staffMeta.venue_logo_url || '',
        venueCity: staffMeta.venue_city || venueMeta.city || '',
        venueState: staffMeta.venue_state || venueMeta.state || '',
        tournament_name: tournament.name || 'Tournament',
        tournamentName: tournament.name || 'Tournament',
        flightName: tournament.flight_label || tournament.flight_name || '',
        scheduledStart: tournament.scheduled_start || null,
        startingChips: Number(tournament.starting_chips) || 0,
        player_name: entrantName,
        playerName: entrantName,
        player_id: selectedPlayer?.member_number || selectedPlayer?.id || '',
        playerId: selectedPlayer?.member_number || selectedPlayer?.id || '',
        table_number: seatAssign.table_number || entryData?.table_number || '',
        tableNumber: seatAssign.table_number || entryData?.table_number || '',
        seat_number: seatAssign.seat_number || entryData?.seat_number || '',
        seatNumber: seatAssign.seat_number || entryData?.seat_number || '',
        buyin_amount: Number(tournament.buyin_amount) || 0,
        isAlternate: Boolean(entryData?.is_alternate),
        alternateNumber: entryRow.queue_position ?? entryData?.alternate_number ?? '',
        entryNumber: entryRow.entry_number || (entryRow.id ? String(entryRow.id).slice(-5).toUpperCase() : ''),
        buyinAmount: Number(tournament.buyin_amount) || 0,
        buyin_fee: Number(tournament.buyin_fee) || 0,
        buyinFee: Number(tournament.buyin_fee) || 0,
        dealerAddon: Number(tournament.dealer_addon || tournament.staff_bonus) || 0,
        buyinMethod: String(payMethod || 'CASH').toUpperCase(),
        staffName: staffMeta.name || staffMeta.display_name || '',
        seatTicket: entryData?.seat_ticket || '',
        timestamp: new Date().toISOString(),
      };
      const receipts = copies.map((copyLabel) => ({ ...receiptData, copyLabel }));
      const html = buildBuyinReceiptsHtml(receipts, { title: actionLabel, disableDualCopy: true });
      const thermalReceipts = receipts.map((receipt) => buildBuyinThermalPayload(receipt, receipt.copyLabel));
      if (html) {
        return await dispatchAutoPrint({
          html,
          thermalReceipts,
          title: `${actionLabel} - ${entrantName}`,
          role: 'cage',
          receiptKind: 'buyin',
          disableDualCopy: true,
          playerName: entrantName,
          dedupeKey: entryRow.id ? `cage-buyin:${entryRow.id}` : '',
        });
      }
      return { printed: false, method: 'none' };
    } catch {
      // printing is best-effort
      return { printed: false, method: 'none' };
    }
  };

  const handleSeatInCashGame = async () => {
    if (!selectedPlayer || !qrPayload) {
      setErrorMsg('Scan Or Select A Member Card With A Valid QR Code First');
      return;
    }
    const tableNum = parseInt(selectedTableNum, 10);
    if (!Number.isInteger(tableNum) || tableNum < 1) {
      setErrorMsg('Select A Cash Table');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await commanderFetch('/api/commander/dealer/player-scan-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qr_code: qrPayload,
          table_number: tableNum,
          ...(selectedSeatNum ? { seat_number: parseInt(selectedSeatNum, 10) } : {}),
          venue_id: venueId,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        playScanTone('error');
        setErrorMsg(extractErrorMessage(json, 'Could Not Seat Player'));
        return;
      }
      const d = apiData(json);
      const seatLabel = d.seat_number ? ` Seat ${d.seat_number}` : '';
      const text = `Seated ${d.player_name || playerDisplayName} At Table ${d.table_number || tableNum}${seatLabel}`;
      playScanTone('success');
      recordScanTelemetry({
        venueId,
        eventType: 'cashier_qr_seat',
        message: text,
        memberId: selectedPlayer.id || null,
        tableNumber: d.table_number || tableNum,
      });
      onMirrorDisplay?.({
        title: 'Cash Table Seat Assigned',
        playerName: d.player_name || playerDisplayName,
        compBalance: selectedPlayer.comp_balance || 0,
        timeRemainingMinutes: showClubFeatures ? selectedPlayer.time_balance_minutes ?? null : null,
        items: [{ label: `Table ${d.table_number || tableNum}${seatLabel}` }],
        status: 'completed',
      });
      setSuccessMsg(text);
      onNotify?.({ type: 'success', text });
      broadcastChange('tables');
      broadcastChange('members');
      setTimeout(() => onClose?.(), 900);
    } catch {
      playScanTone('error');
      setErrorMsg('Network Error Seating Player');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickRegisterTournament = async (tournament, { reentryOf = null, idOverride = null } = {}) => {
    // A member (card, QR or name search) or a walk-up (name typed here, no card).
    const entrantName = selectedPlayer ? playerDisplayName : (walkUp?.name || '');
    if (selectedPlayer ? (!qrPayload && !selectedPlayer.id && !playerDisplayName) : !walkUp) {
      setErrorMsg('Scan Or Select A Member Card, Or Enter A Walk-Up Name First');
      return;
    }
    const isWalkUp = !selectedPlayer;
    if (registerInFlightRef.current) return;
    // Stopped before the attempt's stored key is touched: an earlier press may still be owed an answer.
    if (cageOffline()) { setErrorMsg(OFFLINE_CAGE_TEXT); return; }
    registerInFlightRef.current = true;
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    setLastSeatTicket(null);
    try {
      // Only send Supabase auth user_id as player_id (never commander_members.id for walk-ins).
      // A waitlist-only search result (wl-...) has no member card, so it registers by name and phone.
      const { rawMemberId, memberId, linkedUserId } = entrantFor(selectedPlayer, entrantName);
      const phone = isWalkUp ? walkUp.phone : selectedPlayer.phone;
      const signature = registrationAttemptSignature({
        tournamentId: tournament.id,
        memberId: rawMemberId,
        userId: linkedUserId,
        walkUpName: entrantName,
        reentryOf,
      });
      // The key survives a reload: an unanswered attempt for this tournament and
      // entrant (written below before its request went out) is completed with
      // its own key, so the server replays it instead of charging again.
      const resolved = resolveRegistrationKey({
        memoryAttempt: registrationAttemptRef.current,
        stored: findPendingRegistration(browserStorage(), pendingScope, signature),
        signature,
        makeKey: newRegistrationKey,
      });
      registrationAttemptRef.current = { signature, key: resolved.key };
      const idempotencyKey = resolved.key;
      savePendingRegistration(browserStorage(), pendingScope, {
        key: idempotencyKey,
        signature,
        tournamentId: tournament.id,
        tournamentName: tournament.name || 'Tournament',
        entrant: registrationEntrant({ memberId: rawMemberId, userId: linkedUserId, walkUpName: entrantName }),
        playerName: entrantName,
        amount: Number(tournament.buyin_amount || 0) + Number(tournament.buyin_fee || 0),
      });
      const settleStored = () => {
        clearPendingRegistration(browserStorage(), pendingScope, idempotencyKey);
        setPendingVersion((v) => v + 1);
      };
      const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournament.id)}/register`, {
        method: 'POST',
        // A manager override for an expired ID travels as the manager's PIN session.
        headers: { 'Content-Type': 'application/json', ...(idOverride?.staff?.sig ? { 'x-staff-override': JSON.stringify(idOverride.staff) } : {}) },
        body: JSON.stringify({
          ...idExpiredOverrideFields(idOverride),
          ...(!isWalkUp && qrPayload ? { qr_code: qrPayload } : {}),
          ...(linkedUserId ? { player_id: linkedUserId } : {}),
          ...(memberId ? { member_id: memberId } : {}),
          player_name: entrantName,
          ...(phone ? { player_phone: phone } : {}),
          ...(reentryOf ? { reentry_of: reentryOf, is_reentry: true } : {}),
          payment_method: payMethod,
          idempotency_key: idempotencyKey,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        // The key is kept: whether this was a refusal or an answer that never
        // arrived, pressing again must not be able to create a second entry.
        // A venue or event that refuses this entry says why; nothing is assumed registered.
        // The exceptions are keys the server will never accept again (used for
        // someone else, cancelled since, or malformed): those are dropped so
        // the next press is a new attempt instead of the same refusal forever.
        const refusal = registrationRefusal(json, isWalkUp ? 'Walk-Up Registration Failed' : 'Tournament Registration Failed');
        // A deliberate refusal recorded nothing, so the stored attempt goes; a
        // 5xx or a timeout status may have been recorded, so it stays.
        if (refusal.resetKey || registrationAnswerSettles({ ok: res.ok, status: res.status, success: json?.success })) settleStored();
        else setPendingVersion((v) => v + 1);
        if (refusal.resetKey && registrationAttemptRef.current.key === idempotencyKey) {
          registrationAttemptRef.current = { signature: '', key: '' };
        }
        if (refusal.refreshEntries) setEntryLookupVersion((v) => v + 1);
        playScanTone('error');
        setErrorMsg(refusal.message);
        if (isIdExpiredStop(json) && onIdExpiredStop) {
          onIdExpiredStop({
            memberId: memberId || null,
            memberName: entrantName,
            retry: (override) => handleQuickRegisterTournament(tournament, { reentryOf, idOverride: override }),
          });
        }
        return;
      }
      const d = apiData(json);
      // Confirmed. The next registration, even of the same player, is a new attempt.
      if (registrationAttemptRef.current.key === idempotencyKey) registrationAttemptRef.current = { signature: '', key: '' };
      settleStored();
      // The server answered from the first request: the entry already exists and
      // its receipt was already printed (or is reprinted by hand), so this is a
      // confirmation, not a second registration.
      const replayed = Boolean(json?.replayed || d?.replayed);
      const tName = tournament.name || 'Tournament';
      const assignedTable = d?.seat_assignment?.table_number ?? d?.entry?.table_number ?? d?.table_number;
      const assignedSeat = d?.seat_assignment?.seat_number ?? d?.entry?.seat_number ?? d?.seat_number;
      const hasAssignedSeat = Boolean(assignedTable && assignedSeat);
      const verb = reentryOf ? 'Re-Entered' : (isWalkUp ? 'Registered Walk-Up' : 'Registered');
      const text = replayed
        ? (hasAssignedSeat
          ? `Already Registered - Entry Confirmed: ${entrantName} In ${tName}, Table ${assignedTable}, Seat ${assignedSeat}`
          : `Already Registered - Entry Confirmed: ${entrantName} In ${tName}`)
        : hasAssignedSeat
        ? (isWalkUp
          ? `${verb} ${entrantName} For ${tName} - Table ${assignedTable}, Seat ${assignedSeat} (Sent To Table Tablet For Dealer Verification)`
          : `${verb} For ${tName} - Table ${assignedTable}, Seat ${assignedSeat} (Sent To Table Tablet For Dealer Verification)`)
        : d?.is_alternate
          ? `${verb} ${entrantName} For ${tName} (Added To Alternates List)`
          : `${verb} ${entrantName} For ${tName}`;
      playScanTone('success');
      if (!replayed) {
        recordScanTelemetry({
          venueId,
          eventType: reentryOf ? 'cashier_qr_reentry' : (isWalkUp ? 'cashier_walkup_register' : 'cashier_qr_register'),
          message: text,
          memberId: memberId || null,
          metadata: { tournament_id: tournament.id, payment_method: payMethod, ...(isWalkUp ? { walk_up: true } : {}) },
        });
      }
      const totalBuyin = Number(tournament.buyin_amount || 0) + Number(tournament.buyin_fee || 0);
      onMirrorDisplay?.({
        title: reentryOf ? 'Tournament Re-Entry Confirmed' : 'Tournament Registration Confirmed',
        playerName: entrantName,
        total: totalBuyin > 0 ? totalBuyin : undefined,
        compBalance: selectedPlayer?.comp_balance || 0,
        timeRemainingMinutes: showClubFeatures ? selectedPlayer?.time_balance_minutes ?? null : null,
        items: [
          {
            label: assignedTable && assignedSeat
              ? `${tName} (Table ${assignedTable} Seat ${assignedSeat})`
              : tName,
            amount: totalBuyin > 0 ? totalBuyin : undefined,
          },
        ],
        status: 'completed',
      });
      setSuccessMsg(text);
      onNotify?.({ type: 'success', text });
      broadcastChange('tournaments');
      broadcastChange('tables');
      broadcastChange('members');
      const actionLabel = reentryOf ? 'Tournament Re-Entry' : 'Tournament Registration';
      if (hasAssignedSeat) {
        const ticketPayload = {
          venueName: venueDisplayName || d?.venue_name || selectedPlayer?.venue_name || 'Poker Room',
          venueLogoUrl: venueReceiptLogo,
          tournamentName: tName,
          playerName: d?.entry?.player_name || entrantName,
          tableNumber: assignedTable,
          seatNumber: assignedSeat,
          startingChips: d?.entry?.current_chips ?? tournament.starting_chips ?? null,
          buyinAmount: (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0),
          qrCode: (!isWalkUp && qrPayload) || '',
          seatTicket: d?.seat_ticket || '',
          registeredAt: d?.entry?.registered_at || new Date().toISOString(),
        };
        // Kept for a manual reprint either way.
        setLastSeatTicket(ticketPayload);
        // A replay prints nothing by itself: no second buy-in receipt, no second seat card.
        // Buy-in receipt prints independently of the Seat Card toggle.
        const buyinPrintRes = replayed ? { printed: false, method: 'replay' } : await maybePrintBuyinReceipt(tournament, d, actionLabel, entrantName);
        // Seat ticket honors the cashier's Auto-Print Seat Card toggle (initialized from venue auto_print_seat_ticket).
        const venueAllowsSeatTicket = Boolean(
          autoPrintSeatTicket
          || d?.auto_print_seat_ticket === true
          || d?.tablet_ops?.auto_print_seat_ticket === true
          || d?.desk_customization?.tablet_ops?.auto_print_seat_ticket === true
        );
        const shouldAutoPrintSeatCard = userToggledSeatCardRef.current
          ? autoPrintSeatCard
          : Boolean(autoPrintSeatCard || venueAllowsSeatTicket);
        if (!replayed && shouldAutoPrintSeatCard && buyinPrintRes?.method !== 'browser') {
          await handlePrintSeatTicket(ticketPayload, { silent: true }).catch(() => {});
        }
      } else if (!replayed) {
        await maybePrintBuyinReceipt(tournament, d, actionLabel, entrantName);
      }
      setEntryLookupVersion((v) => v + 1);
      if (isWalkUp) {
        setWalkUpName('');
        setWalkUpPhone('');
      }
      if (rapidReg) {
        setRapidRegCount((c) => c + 1);
        if (!isWalkUp) {
          if (typeof onClearPlayer === 'function') onClearPlayer();
          else onSelectPlayer?.(null);
        }
      } else if (!hasAssignedSeat) {
        setTimeout(() => onClose?.(), 1000);
      }
    } catch {
      // No answer is not a failure: the entry may have been recorded. The key is
      // kept so pressing again confirms that entry instead of making another.
      playScanTone('error');
      setPendingVersion((v) => v + 1);
      setErrorMsg('No Answer From The Server. The Entry May Have Been Recorded. Press Register Again To Confirm.');
    } finally {
      registerInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleEntryRebuyOrAddon = async (tournament, entry, kind, idOverride = null) => {
    const entryId = entry?.entry_id || entry?.id;
    if (!entryId || submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const endpoint = kind === 'addon'
        ? `/api/commander/tournaments/${encodeURIComponent(tournament.id)}/entries/${encodeURIComponent(entryId)}/addon`
        : `/api/commander/tournaments/${encodeURIComponent(tournament.id)}/entries/${encodeURIComponent(entryId)}/rebuy`;
      const res = await commanderFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(idOverride?.staff?.sig ? { 'x-staff-override': JSON.stringify(idOverride.staff) } : {}) },
        body: JSON.stringify({ idempotency_key: makeIdemKey(kind, entryId), ...idExpiredOverrideFields(idOverride) }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        playScanTone('error');
        setErrorMsg(extractErrorMessage(json, kind === 'addon' ? 'Add-On Failed' : 'Rebuy Failed'));
        if (isIdExpiredStop(json) && onIdExpiredStop) {
          onIdExpiredStop({
            memberId: selectedPlayer?.id && !String(selectedPlayer.id).startsWith('wl-') ? selectedPlayer.id : null,
            memberName: playerDisplayName,
            retry: (override) => handleEntryRebuyOrAddon(tournament, entry, kind, override),
          });
        }
        return;
      }
      const label = kind === 'addon' ? 'Add-On Recorded' : 'Rebuy Recorded';
      const text = `${label} For ${playerDisplayName} In ${tournament.name || 'Tournament'}`;
      const amt = kind === 'addon' ? Number(tournament.addon_amount || 0) : Number(tournament.rebuy_amount || 0);
      playScanTone('success');
      recordScanTelemetry({
        venueId,
        eventType: `cashier_qr_${kind}`,
        message: text,
        memberId: selectedPlayer?.id || null,
        metadata: { tournament_id: tournament.id, entry_id: entryId },
      });
      onMirrorDisplay?.({
        title: kind === 'addon' ? 'Tournament Add-On Confirmed' : 'Tournament Rebuy Confirmed',
        playerName: playerDisplayName,
        total: amt > 0 ? amt : undefined,
        compBalance: selectedPlayer?.comp_balance || 0,
        timeRemainingMinutes: showClubFeatures ? selectedPlayer?.time_balance_minutes ?? null : null,
        items: [{ label: `${tournament.name || 'Tournament'} (${kind === 'addon' ? 'Add-On' : 'Rebuy'})`, amount: amt > 0 ? amt : undefined }],
        status: 'completed',
      });
      setSuccessMsg(text);
      onNotify?.({ type: 'success', text });
      broadcastChange('tournaments');
      setEntryLookupVersion((v) => v + 1);
      setTimeout(() => onClose?.(), 1000);
    } catch {
      playScanTone('error');
      setErrorMsg('Network Error Updating Tournament Entry');
    } finally {
      setSubmitting(false);
    }
  };

  const photoUrl = selectedPlayer?.photo_url || selectedPlayer?.avatar_url || null;

  const scanPanel = (
    <CashierPlayerLookup
      scanInputRef={scanInputRef} videoRef={videoRef} scanInput={scanInput} setScanInput={setScanInput}
      scanningCode={scanningCode} handleManualCodeScan={handleManualCodeScan} cameraOn={cameraOn}
      startCamera={startCamera} stopCamera={stopCamera} nameQuery={nameQuery} setNameQuery={setNameQuery}
      nameLoading={nameLoading} nameError={nameError} nameResults={nameResults}
      nameSearchedFor={nameSearchedFor} resetNameSearch={resetNameSearch} lookupByCode={lookupByCode}
      handlePickSearchResult={handlePickSearchResult}
    />
  );

  const { open: openTournaments, stale: staleTournaments } = splitTournamentsByStaleness(tournaments);
  const renderTournamentCard = (t, stale) => (
    <CashierTournamentCard key={t.id}
      t={t} stale={stale} onlyOne={openTournaments.length === 1} entry={playerEntryByTournament[t.id] || null} selectedPlayer={selectedPlayer} walkUp={walkUp}
      qrPayload={qrPayload} submitting={submitting}
      handleQuickRegisterTournament={handleQuickRegisterTournament}
      handleEntryRebuyOrAddon={handleEntryRebuyOrAddon} onClose={onClose} router={router}
    />
  );

  return (
    <SatinDialog
      id="cashier-seat-and-tournament"
      open={!suspended}
      onDismiss={onClose}
      label={mode === 'seat_cash' ? 'Seat In Cash Game' : 'Tournament Registration'}
      sheetClassName={`${dlg.sheet} ${dlg.sheetWide}`}
    >
      <div className={dlg.head}>
        <h3 className={dlg.title}>
          {mode === 'seat_cash'
            ? <><span className={dlg.headIcon}><Armchair className="w-5 h-5" aria-hidden="true" /></span> Seat In Cash Game</>
            : <><span className={dlg.headIcon}><Trophy className="w-5 h-5" aria-hidden="true" /></span> Tournament Registration</>}
        </h3>
        <SatinButton
          variant="secondary"
          size="lg"
          onClick={onClose}
          aria-label="Close Modal"
          className={dlg.close}
        >
          <X className="w-5 h-5" />
        </SatinButton>
      </div>

      <div className={`${dlg.body} ${dlg.tGrid}`}>
      <CashierRegistrationSelectedBanner
        mode={mode}
        showClubFeatures={showClubFeatures}
        selectedPlayer={selectedPlayer}
        playerDisplayName={playerDisplayName}
        qrPayload={qrPayload}
        photoUrl={photoUrl}
        changingPlayer={changingPlayer}
        onToggleChangePlayer={() => {
          stopCamera();
          setScanInput('');
          setChangingPlayer((prev) => !prev);
        }}
        memberAlerts={memberAlerts}
        title31Row={title31Row}
        title31Unconfirmed={title31Unconfirmed}
        title31UnlinkedTotal={title31UnlinkedTotal}
        scanPanel={scanPanel}
        walkUpName={walkUpName}
        setWalkUpName={setWalkUpName}
        walkUpPhone={walkUpPhone}
        setWalkUpPhone={setWalkUpPhone}
        errorMsg={errorMsg}
        voucherLoading={voucherLoading}
        voucherInfo={voucherInfo}
        setVoucherInfo={setVoucherInfo}
        setVoucherToken={setVoucherToken}
        onClearVoucher={onClearVoucher}
        voucherTargetId={voucherTargetId}
        setVoucherTargetId={setVoucherTargetId}
        tournaments={tournaments}
        submitting={submitting}
        handleRedeemSatelliteVoucher={handleRedeemSatelliteVoucher}
        successMsg={successMsg}
        lastSeatTicket={lastSeatTicket}
        printingSeatTicket={printingSeatTicket}
        handlePrintSeatTicket={handlePrintSeatTicket}
        onClose={onClose}
      />

      {loading ? (
        <div className={`${dlg.status} ${dlg.tMain}`}>
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : loadFailed ? (
        <div className={`${dlg.status} ${dlg.tMain}`}>
          <SatinButton className="px-5 py-2.5" variant="secondary" size="lg" onClick={loadData} data-testid="cashier-seat-tourn-retry">
            <RefreshCw className="w-4 h-4 mr-1.5 inline" aria-hidden="true" /> Try Again
          </SatinButton>
        </div>
      ) : mode === 'seat_cash' ? (
        <CashierCashSeatPicker
          tables={tables} selectedTableNum={selectedTableNum} setSelectedTableNum={setSelectedTableNum}
          selectedSeatNum={selectedSeatNum} setSelectedSeatNum={setSelectedSeatNum}
          selectedPlayer={selectedPlayer} qrPayload={qrPayload} submitting={submitting}
          handleSeatInCashGame={handleSeatInCashGame}
        />
      ) : (
        <div className={`${dlg.stack} ${dlg.tSpread}`}>
          <div className={dlg.tPay}>
            <label className={`${dlg.label} ${dlg.tLabel}`}>Payment Method</label>
            <div className={`${dlg.toggles} ${dlg.tToggles}`}>
              <SatinChip
                selected={rapidReg}
                onClick={() => setRapidReg((prev) => !prev)}
                data-testid="cashier-rapid-reg-toggle"
                className={dlg.toggle}
              >
                {rapidReg
                  ? `Rapid Reg: On${rapidRegCount > 0 ? ` (${rapidRegCount})` : ''}`
                  : 'Rapid Reg (Keep Open)'}
              </SatinChip>
              <SatinChip
                selected={autoPrintSeatCard}
                onClick={() => {
                  userToggledSeatCardRef.current = true;
                  setAutoPrintSeatCard((prev) => !prev);
                }}
                className={dlg.toggle}
              >
                <Printer className="w-3.5 h-3.5 shrink-0" />
                {autoPrintSeatCard ? 'Auto-Print Seat Card: On' : 'Auto-Print Seat Card: Off'}
              </SatinChip>
            </div>
          </div>
          <div className={`${dlg.methods} ${dlg.tMethods}`}>
            {CASH_TX_PAYMENT_METHOD_OPTIONS.map((pm) => (
              <SatinChip
                key={pm.value}
                selected={payMethod === pm.value}
                onClick={() => setPayMethod(pm.value)}
                className={dlg.method}
              >
                {pm.label}
              </SatinChip>
            ))}
          </div>

          {tournaments.length === 0 ? (
            <div className={`${dlg.status} ${dlg.statusColumn} ${dlg.tList}`}>
              <p>No Open Tournaments Available For Registration.</p>
              <SatinButton className="px-5 py-2.5"
                variant="secondary"
                size="lg"
                onClick={() => {
                  if (staysInPractice()) return;
                  onClose?.();
                  router.push('/commander/tournament-controls');
                }}
              >
                Open Tournament Controls
              </SatinButton>
            </div>
          ) : (
            <div className={`${dlg.panelStack} ${dlg.tList}`}>
              {pendingAttempts.map((attempt) => (
                <div
                  key={attempt.key}
                  role="status"
                  data-testid="cashier-pending-registration"
                  data-tournament-id={attempt.tournamentId}
                  className={`${dlg.notice} ${dlg.noticeColumn}`}
                >
                  <p className={dlg.noticeTitle}>A Previous Registration Is Being Completed</p>
                  <p className={dlg.noticeCopy}>
                    {`${attempt.playerName} In ${attempt.tournamentName} Was Sent But Not Confirmed. Press Register Once To Finish It. It Will Not Be Charged Twice.`}
                  </p>
                </div>
              ))}
              {entryLookupFailed && (
                <p role="status" data-testid="cashier-entry-lookup-failed" className={dlg.hint}>
                  Could Not Check Existing Entries For This Player.
                </p>
              )}
              {openTournaments.length === 0 && (
                <p className={dlg.empty} data-testid="cashier-seat-tourn-none-open">
                  No Open Tournaments Available For Registration.
                </p>
              )}
              {openTournaments.map((t) => renderTournamentCard(t, false))}
              {staleTournaments.length > 0 && (
                <div className={`${dlg.notice} ${dlg.noticeDashed} ${dlg.noticeColumn}`} data-testid="cashier-seat-tourn-stale-group">
                  <SatinButton
                    variant="ghost"
                    aria-expanded={showStaleTournaments}
                    onClick={() => setShowStaleTournaments((prev) => !prev)}
                    data-testid="cashier-seat-tourn-stale-toggle"
                    className={dlg.disclosure}
                  >
                    <span>Past Start, Still Open ({staleTournaments.length})</span>
                    <span>{showStaleTournaments ? 'Hide' : 'Show'}</span>
                  </SatinButton>
                  <p className={dlg.hint}>
                    These Events Are More Than A Day Past Their Scheduled Start And Were Never Run Or Closed. Confirm With The Tournament Director Before Registering Anyone.
                  </p>
                  {showStaleTournaments && staleTournaments.map((t) => renderTournamentCard(t, true))}
                </div>
              )}
              {listTruncated && (
                <p role="status" data-testid="cashier-seat-tourn-truncated" className={dlg.hint}>
                  Not Every Tournament Is Listed Here. Open Tournament Controls To Find One That Is Missing.
                </p>
              )}
              <div className={dlg.footRow}>
                <SatinButton
                  variant="secondary"
                  onClick={() => {
                    if (staysInPractice()) return;
                    onClose?.();
                    router.push('/commander/tournament-controls');
                  }}
                  className={dlg.touch}
                >
                  Open Tournament Controls
                </SatinButton>
              </div>
            </div>
          )}
        </div>
      )}
      </div>
    </SatinDialog>
  );
}
