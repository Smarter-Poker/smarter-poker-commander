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
import useDebounce from '../../../hooks/useDebounce';
import {
  X, QrCode, Loader2, Armchair, Trophy, CheckCircle2, AlertTriangle, ExternalLink,
  Printer, ShieldAlert, RefreshCw, PlusCircle, Ticket, Search,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { getMemberCardQrPayload } from '../../../lib/commander/memberCardQr';
import {
  HARDWARE_SCAN_EVENT,
  classifyHardwareScan,
  extractSatelliteVoucherToken,
  isSatelliteVoucherScan,
} from '../../../lib/commander/hardwareWedge';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { CASH_TX_PAYMENT_METHOD_OPTIONS } from '../../../lib/commander/paymentMethods';
import { resolveConfiguredReceiptCopies } from '../../../lib/commander/receiptCopyPolicy';
import { formatSeatAssignmentSlip, autoPrintReceipt } from '../../../lib/commander/receiptTemplates';
import {
  evaluateMemberScanAlerts,
  playScanTone,
  recordScanTelemetry,
} from '../../../lib/commander/scanFeedback';
import { tabletHapticsEnabled } from '../../../lib/commander/tabletFeedback';
import { browserVibrator, signalScanOutcome } from '../../../lib/commander/scanFeedbackTone';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput, SatinSelect } from '../shared/SatinForms';
import dlg from './CashierDialogs.module.css';
import { extractErrorMessage } from './cashierUtils';
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { registrationRefusal, splitTournamentsByStaleness, title31ForMember, title31NeedsAlert, playerEntryIdBatches } from '../../../lib/commander/cashierDialogRules';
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

const OPEN_REG_STATUSES = new Set(['scheduled', 'registration', 'registering', 'running']);
// Ask the API for open tournaments only. Unfiltered, it returns the venue's 50
// OLDEST tournaments, so a room with a long history never saw today's event.
const OPEN_REG_QUERY = 'status=scheduled,registration,running&limit=500';
const STATUS_RANK = { running: 0, registration: 1, registering: 1, scheduled: 2 };

/** Events taking entries now come first; scheduled ones follow, nearest start first. */
function sortOpenTournaments(list, now = Date.now()) {
  const startGap = (t) => {
    const ts = Date.parse(t?.scheduled_start || '');
    return Number.isFinite(ts) ? Math.abs(ts - now) : Number.MAX_SAFE_INTEGER;
  };
  return [...list].sort((a, b) => {
    const rank = (STATUS_RANK[String(a.status || '').toLowerCase()] ?? 3) - (STATUS_RANK[String(b.status || '').toLowerCase()] ?? 3);
    return rank !== 0 ? rank : startGap(a) - startGap(b);
  });
}

const WALK_UP_NAME_MIN_CHARS = 2;
const NAME_SEARCH_DEBOUNCE_MS = 300;
const NAME_SEARCH_MIN_CHARS = 2;
const NAME_SEARCH_LIMIT = 8;

/**
 * Why a search result cannot be picked, or '' when it can. The scan endpoint
 * refuses these members with a 403; the name search must not be a way round it.
 */
export function memberSearchRefusal(member) {
  if (!member) return '';
  const status = String(member.membership_status || '').toLowerCase();
  if (member.is_banned || status === 'banned') return 'Banned';
  if (member.is_excluded || member.self_excluded || member.is_self_excluded) return 'Self-Excluded';
  if (member.is_suspended || status === 'suspended') return 'Suspended';
  return '';
}

/** A v4 UUID for one registration attempt (the retry key the register route de-duplicates on). */
function newRegistrationKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Which attempt a registration belongs to: the tournament, who is entering
 * (member id, or the walk-up's name) and whether it is a re-entry. Payment
 * method is deliberately not part of it: changing the tender and pressing
 * again after a timeout is still the same entry.
 */
export function registrationEntrant({ memberId, userId, walkUpName } = {}) {
  return memberId
    ? `member:${memberId}`
    : userId
      ? `user:${userId}`
      : `walkup:${String(walkUpName || '').trim().replace(/\s+/g, ' ').toLowerCase()}`;
}

export function registrationAttemptSignature({ tournamentId, memberId, userId, walkUpName, reentryOf } = {}) {
  const who = registrationEntrant({ memberId, userId, walkUpName });
  return [String(tournamentId || ''), who, reentryOf ? `reentry:${reentryOf}` : 'entry'].join('|');
}

/**
 * Who is entering, as the register request and the attempt signature see it:
 * a member (card, QR or name search, never a waitlist-only wl- id as member_id)
 * or a walk-up typed into this dialog.
 */
function entrantFor(selectedPlayer, entrantName) {
  const isWalkUp = !selectedPlayer;
  const rawMemberId = isWalkUp ? null : (selectedPlayer.member_id || selectedPlayer.id || null);
  const memberId = rawMemberId && !String(rawMemberId).startsWith('wl-') ? rawMemberId : null;
  const linkedUserId =
    !isWalkUp && selectedPlayer.user_id && String(selectedPlayer.user_id) !== String(memberId || '')
      ? selectedPlayer.user_id
      : null;
  return { isWalkUp, rawMemberId, memberId, linkedUserId, walkUpName: entrantName || '' };
}

/**
 * Tone (playScanTone: global mute and scan sound preference) and vibration
 * (device haptics preference, where supported) for a card or voucher read.
 */
function scanSignal(outcome) {
  return signalScanOutcome(outcome, { playTone: playScanTone, vibrate: browserVibrator(), hapticsEnabled: tabletHapticsEnabled });
}

function makeIdemKey(prefix, id) {
  return `${prefix}_${id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function initialsFor(name) {
  const parts = String(name || 'M').trim().split(/\s+/);
  return `${parts[0]?.charAt(0) || ''}${parts[1]?.charAt(0) || ''}`.toUpperCase() || 'M';
}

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
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [autoPrintSeatCard, setAutoPrintSeatCard] = useState(false);
  const userToggledSeatCardRef = useRef(false);
  const [rapidReg, setRapidReg] = useState(false);
  const [rapidRegCount, setRapidRegCount] = useState(0);

  // Inline QR scan input fallback if no player is selected yet
  const [scanInput, setScanInput] = useState('');
  const [scanningCode, setScanningCode] = useState(false);
  const scanInputRef = useRef(null);
  const lastAutoScanRef = useRef('');
  const lookupInFlightRef = useRef(false);

  // Camera scanner rendered inside this dialog
  const [cameraOn, setCameraOn] = useState(false);
  // "Change Player" keeps the current player until another card replaces it
  const [changingPlayer, setChangingPlayer] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  // Find By Name: member search inside this dialog (same endpoint as the page search)
  const [nameQuery, setNameQuery] = useState('');
  const [nameResults, setNameResults] = useState([]);
  const [nameLoading, setNameLoading] = useState(false);
  const [nameError, setNameError] = useState('');
  const [nameSearchedFor, setNameSearchedFor] = useState('');
  const debouncedNameQuery = useDebounce(nameQuery, NAME_SEARCH_DEBOUNCE_MS);
  const nameSearchSeqRef = useRef(0);

  // Walk-up: a tournament entry for someone with no member card (name required, phone optional)
  const [walkUpName, setWalkUpName] = useState('');
  const [walkUpPhone, setWalkUpPhone] = useState('');

  // One retry key per registration attempt. It is REUSED when the cashier
  // presses again after a network error or a timeout (the first request may
  // have been recorded), and replaced only after a confirmed success or when
  // the tournament, the player or the re-entry changes.
  const registrationAttemptRef = useRef({ signature: '', key: '' });
  // Blocks a second press that lands before React has disabled the button.
  const registerInFlightRef = useRef(false);
  // Unanswered attempts persisted for this venue and staff member (see
  // pendingRegistration.js). Bumped whenever storage changes so the notice
  // below re-reads it.
  const [pendingVersion, setPendingVersion] = useState(0);
  // The staff member is read once per dialog, so one attempt keeps one scope.
  const [pendingStaffId] = useState(() => staffIdFromSession(getStaffData()) || 'terminal');
  const pendingScope = { venueId, staffId: pendingStaffId };

  // Cash seating state
  const [tables, setTables] = useState([]);
  const [selectedTableNum, setSelectedTableNum] = useState('');
  const [selectedSeatNum, setSelectedSeatNum] = useState('');

  // Tournament registration & existing entry state (re-entry / add-on / rebuy)
  const [tournaments, setTournaments] = useState([]);
  const [playerEntryByTournament, setPlayerEntryByTournament] = useState({});
  const [entryLookupFailed, setEntryLookupFailed] = useState(false);
  // Bumped after a registration, rebuy or add-on so the entry state is read again
  const [entryLookupVersion, setEntryLookupVersion] = useState(0);
  const [payMethod, setPayMethod] = useState('cash');
  const [autoPrintSeatTicket, setAutoPrintSeatTicket] = useState(false);
  const [venueDisplayName, setVenueDisplayName] = useState('');
  const [venueReceiptLogo, setVenueReceiptLogo] = useState('');
  const [lastSeatTicket, setLastSeatTicket] = useState(null);
  const [printingSeatTicket, setPrintingSeatTicket] = useState(false);

  // Title 31 cumulative player status for the scanned member
  const [title31Row, setTitle31Row] = useState(null);
  // Same-name cash tied to no member card: shown apart, never part of the alert.
  const [title31Unconfirmed, setTitle31Unconfirmed] = useState(null);
  const [title31UnlinkedTotal, setTitle31UnlinkedTotal] = useState(0);
  const [listTruncated, setListTruncated] = useState(false);
  const [showStaleTournaments, setShowStaleTournaments] = useState(false);
  const [voucherToken, setVoucherToken] = useState(initialVoucherToken || '');
  const [voucherInfo, setVoucherInfo] = useState(null);
  const [voucherLoading, setVoucherLoading] = useState(false);
  const [voucherTargetId, setVoucherTargetId] = useState('');

  const qrPayload = getMemberCardQrPayload(selectedPlayer);
  const playerDisplayName = selectedPlayer
    ? (selectedPlayer.player_name || `${selectedPlayer.first_name || ''} ${selectedPlayer.last_name || ''}`.trim() || 'Member')
    : '';
  const walkUp = mode === 'register_tournament' && !selectedPlayer && walkUpName.trim().length >= WALK_UP_NAME_MIN_CHARS
    ? { name: walkUpName.trim().replace(/\s+/g, ' '), phone: walkUpPhone.trim() }
    : null;
  // Unanswered registrations for this entrant (a reload or a dropped answer
  // since). Shown so the cashier knows the next press completes that attempt.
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

  // An unprompted scan on a day with no open tournament is a dead end: hand the
  // player back to the page instead of leaving an empty dialog open. Only after
  // a load that SUCCEEDED and found none; a failed load keeps its retry.
  const unpromptedExitRef = useRef({ armed: false, fired: false, notify: null });
  unpromptedExitRef.current.armed = Boolean(openedByUnpromptedScan) && !initialVoucherToken && !voucherToken;
  unpromptedExitRef.current.notify = onNoOpenTournaments;

  const loadData = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setLoadFailed(false);
    setErrorMsg('');
    try {
      if (mode === 'seat_cash') {
        const res = await commanderFetch(`/api/commander/tables?venue_id=${encodeURIComponent(venueId)}`);
        const json = await readJson(res);
        if (!res.ok || json?.success === false) {
          // A refused or failed load is an error, never "no tables".
          setLoadFailed(true);
          setErrorMsg(extractErrorMessage(json, 'Could Not Load Cash Tables'));
          return;
        }
        const list = asArray(apiData(json).tables).length > 0
          ? asArray(apiData(json).tables)
          : asArray(json?.data);
        const cashTables = list
          .filter((t) => t && t.status !== 'maintenance' && t.mode !== 'tournament' && t.table_purpose !== 'tournament' && !t.tournament_id)
          .sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0));
        setTables(cashTables);
        if (cashTables.length > 0 && !selectedTableNum) {
          setSelectedTableNum(String(cashTables[0].table_number));
        }
      } else {
        const res = await commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&${OPEN_REG_QUERY}`);
        const json = await readJson(res);
        if (!res.ok || json?.success === false) {
          setLoadFailed(true);
          setErrorMsg(extractErrorMessage(json, 'Could Not Load Tournaments'));
          return;
        }
        const list = asArray(apiData(json).tournaments).length > 0
          ? asArray(apiData(json).tournaments)
          : asArray(json?.data);
        const openList = list.filter((t) => t && OPEN_REG_STATUSES.has(String(t.status || '').toLowerCase()));
        // Rows the list marks is_stale_schedule (still "open" more than a day
        // after their start) go last and are never an open tournament.
        const split = splitTournamentsByStaleness(sortOpenTournaments(openList));
        setTournaments([...split.open, ...split.stale]);
        setListTruncated(apiData(json).truncated === true);
        const exit = unpromptedExitRef.current;
        if (split.open.length === 0 && exit.armed && !exit.fired && typeof exit.notify === 'function') {
          exit.fired = true;
          exit.notify();
        }
      }
    } catch {
      setLoadFailed(true);
      setErrorMsg(mode === 'seat_cash' ? 'Could Not Load Cash Tables' : 'Could Not Load Tournaments');
    } finally {
      setLoading(false);
    }
  }, [mode, venueId, selectedTableNum]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Clear previous seat ticket & alerts only when switching mode or scanning a NEW player
  // (preserve lastSeatTicket when Rapid Reg clears selectedPlayer to null so cashier can reprint)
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

  // Read venue tablet_ops.auto_print_seat_ticket preference (non-blocking)
  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    commanderFetch('/api/commander/settings', { signal: controller.signal })
      .then((res) => (res.ok ? readJson(res) : null))
      .then((json) => {
        if (controller.signal.aborted || !json?.success) return;
        const payload = apiData(json);
        const venueAutoPrint = payload?.desk_customization?.tablet_ops?.auto_print_seat_ticket === true;
        setAutoPrintSeatTicket(venueAutoPrint);
        if (!userToggledSeatCardRef.current && typeof payload?.desk_customization?.tablet_ops?.auto_print_seat_ticket === 'boolean') {
          setAutoPrintSeatCard(venueAutoPrint);
        }
        const vName = payload?.venue_profile?.name || payload?.venue_name || '';
        if (vName) setVenueDisplayName(vName);
        setVenueReceiptLogo(payload?.club_logo_url || '');
      })
      .catch(() => {});
    return () => controller.abort();
  }, [venueId]);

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

  // Fetch authoritative Title 31 cumulative totals for the selected member,
  // by member id. The alert is decided by the COMBINED total: rows linked to
  // this card plus same-name rows linked to no card (the server reads the name
  // from the member record, so none is sent here, and never includes a row
  // linked to another member). A by-id total alone can under-count, which is
  // the dangerous direction for a cash-reporting alert. A walk-up or a
  // waitlist-only row has no member id, so no alert is derived for it.
  const title31MemberId = realMemberId(selectedPlayer);
  useEffect(() => {
    setTitle31Row(null);
    setTitle31Unconfirmed(null);
    setTitle31UnlinkedTotal(0);
    if (!venueId || !title31MemberId) return undefined;
    let active = true;
    const qs = new URLSearchParams({ venue_id: String(venueId), member_id: title31MemberId, include_name_matches: '1' });
    if (businessDate) qs.set('date', businessDate);
    commanderFetch(`/api/commander/cashier/title31?${qs.toString()}`)
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (!active || !res.ok || !json?.success) return;
        const data = apiData(json);
        // The answer must be for the member asked about.
        if (String(data.member_id || '').toLowerCase() !== title31MemberId.toLowerCase()) return;
        const view = title31ForMember(data);
        setTitle31Row(view.alert);
        setTitle31Unconfirmed(view.unconfirmed);
        setTitle31UnlinkedTotal(view.includesUnlinked ? view.unlinkedTotal : 0);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [venueId, businessDate, title31MemberId]);

  // Existing tournament entries for Re-Entry / Add-On / Rebuy: ONE request for
  // this player across the open tournaments, matched by identity on the server
  // (platform account or member card id). Never by name.
  const entryLookupMemberId = selectedPlayer
    ? [selectedPlayer.member_id, selectedPlayer.id].map((v) => String(v || '')).find((v) => v && !v.startsWith('wl-')) || ''
    : '';
  const entryLookupUserId = selectedPlayer?.user_id && String(selectedPlayer.user_id) !== entryLookupMemberId
    ? String(selectedPlayer.user_id)
    : '';
  // Every open tournament the dialog lists (up to 500), in batches of 100 ids.
  const entryLookupTournamentIds = playerEntryIdBatches(tournaments).map((ids) => ids.join(',')).join(';');
  useEffect(() => {
    setEntryLookupFailed(false);
    if (mode !== 'register_tournament' || !venueId || !entryLookupTournamentIds || (!entryLookupMemberId && !entryLookupUserId)) {
      setPlayerEntryByTournament({});
      return undefined;
    }
    let active = true;
    // One request per batch; any batch that fails fails the lookup, because a
    // partial answer would offer a second registration to an entered player.
    Promise.all(entryLookupTournamentIds.split(';').map((batch) => {
      const qs = new URLSearchParams({ venue_id: String(venueId), tournament_ids: batch });
      if (entryLookupMemberId) qs.set('member_id', entryLookupMemberId);
      if (entryLookupUserId) qs.set('player_id', entryLookupUserId);
      return commanderFetch(`/api/commander/tournaments/player-entries?${qs.toString()}`)
        .then((res) => readJson(res).then((json) => {
          if (!res.ok || !json?.success) return null;
          const entries = apiData(json).entries;
          return entries && typeof entries === 'object' && !Array.isArray(entries) ? entries : {};
        }));
    }))
      .then((answers) => {
        if (!active) return;
        if (answers.some((entries) => entries === null)) {
          setPlayerEntryByTournament({});
          setEntryLookupFailed(true);
          return;
        }
        setPlayerEntryByTournament(Object.assign({}, ...answers));
      })
      .catch(() => {
        if (!active) return;
        setPlayerEntryByTournament({});
        setEntryLookupFailed(true);
      });
    return () => {
      active = false;
    };
  }, [mode, venueId, entryLookupMemberId, entryLookupUserId, entryLookupTournamentIds, entryLookupVersion]);

  const lookupSatelliteVoucher = useCallback(async (rawTok) => {
    const cleanTok = extractSatelliteVoucherToken(rawTok);
    if (!cleanTok || !venueId) return false;
    setVoucherLoading(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/satellite-voucher?token=${encodeURIComponent(cleanTok)}&venue_id=${encodeURIComponent(venueId)}`
      );
      const json = await readJson(res);
      const d = apiData(json);
      if (!res.ok || !json?.success || !d.ticket) {
        scanSignal('failure');
        setVoucherInfo(null);
        setErrorMsg(extractErrorMessage(json, 'Satellite Voucher Not Recognized'));
        return true;
      }
      setVoucherToken(cleanTok);
      setVoucherInfo({
        ticket: d.ticket,
        signatureVerified: Boolean(d.signature_verified),
        eligibleTournaments: asArray(d.eligible_tournaments),
      });
      const defaultTarget = d.ticket.target_tournament_id
        || asArray(d.eligible_tournaments)[0]?.id
        || '';
      setVoucherTargetId(defaultTarget ? String(defaultTarget) : '');
      scanSignal(String(d.ticket.status || '').toLowerCase() === 'redeemed' ? 'alert' : 'success');
      return true;
    } catch {
      scanSignal('failure');
      setErrorMsg('Network Error Looking Up Satellite Voucher');
      return true;
    } finally {
      setVoucherLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (initialVoucherToken) {
      lookupSatelliteVoucher(initialVoucherToken);
    }
  }, [initialVoucherToken, lookupSatelliteVoucher]);

  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isSatelliteVoucherScan(parsed)) return;
      const tok = parsed.token || parsed.code || parsed.raw;
      if (!tok) return;
      event.preventDefault();
      if (mode !== 'register_tournament' && typeof onChangeMode === 'function') {
        onChangeMode('register_tournament');
      }
      lookupSatelliteVoucher(tok);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, mode, onChangeMode, lookupSatelliteVoucher]);

  const handleRedeemSatelliteVoucher = async () => {
    if (!voucherInfo?.ticket || !voucherToken || submitting) return;
    const targetId = voucherTargetId || voucherInfo.ticket.target_tournament_id || tournaments[0]?.id || '';
    if (!targetId) {
      setErrorMsg('Select A Target Tournament To Redeem Voucher');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await commanderFetch('/api/commander/tournaments/satellite-voucher', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: voucherToken,
          venue_id: venueId,
          target_tournament_id: targetId,
          ...(selectedPlayer?.user_id ? { player_id: selectedPlayer.user_id } : {}),
          ...(selectedPlayer?.id && !String(selectedPlayer.id).startsWith('wl-') ? { member_id: selectedPlayer.id } : {}),
          player_name: playerDisplayName || voucherInfo.ticket.player_name,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        playScanTone('error');
        setErrorMsg(extractErrorMessage(json, 'Could Not Redeem Satellite Voucher'));
        return;
      }
      const d = apiData(json);
      const tName = d.target_tournament?.name || voucherInfo.ticket.target_tournament_name || 'Tournament';
      const holder = d.entry?.player_name || playerDisplayName || voucherInfo.ticket.player_name || 'Player';
      const text = `Redeemed ${voucherInfo.ticket.voucher_code} - Registered ${holder} In ${tName}`;
      playScanTone('success');
      recordScanTelemetry({
        venueId,
        eventType: 'satellite_voucher_qr_redeem',
        message: text,
        memberId: selectedPlayer?.id || null,
        metadata: { voucher_code: voucherInfo.ticket.voucher_code, target_tournament_id: targetId },
      });
      onMirrorDisplay?.({
        title: 'Satellite Seat Voucher Redeemed',
        playerName: holder,
        total: Number(voucherInfo.ticket.buyin_value) || undefined,
        items: [{ label: `${tName} (${voucherInfo.ticket.voucher_code})`, amount: Number(voucherInfo.ticket.buyin_value) || undefined }],
        status: 'completed',
      });
      setVoucherInfo((prev) => prev ? { ...prev, ticket: { ...prev.ticket, status: 'redeemed' } } : null);
      onClearVoucher?.();
      setSuccessMsg(text);
      onNotify?.({ type: 'success', text });
      broadcastChange('tournaments');
      broadcastChange('tables');
    } catch {
      playScanTone('error');
      setErrorMsg('Network Error Redeeming Satellite Voucher');
    } finally {
      setSubmitting(false);
    }
  };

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
        body: JSON.stringify({ qr_code: trimmed, venue_id: venueId, record_visit: false }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        scanSignal('failure');
        setErrorMsg(extractErrorMessage(json, 'Card Scan Failed'));
        return;
      }
      const member = apiData(json).member;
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

  const lookupByCodeRef = useRef(lookupByCode);
  lookupByCodeRef.current = lookupByCode;

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOn(false);
  }, []);

  const startCamera = useCallback(async () => {
    setErrorMsg('');
    setCameraOn(true);
    try {
      const { startCardCamera, extractQrCodeValue } = await import('./cashierDeviceActions');
      await startCardCamera({
        streamRef,
        videoRef,
        handleScanResult: (raw) => {
          stopCamera();
          lookupByCodeRef.current?.(extractQrCodeValue(raw));
        },
      });
    } catch {
      stopCamera();
      setErrorMsg('Camera Access Denied Or Unavailable');
    }
  }, [stopCamera]);

  // Release the camera when the dialog closes
  useEffect(() => () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  // A USB / Bluetooth scanner that fires while no text box has focus (for
  // example with a player already selected) is handled here, so the scan
  // replaces the player in place and the dialog stays open.
  useEffect(() => {
    if (!venueId) return undefined;
    const onMemberCardScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed || (parsed.kind !== 'member_card' && parsed.kind !== 'barcode_id')) return;
      const code = parsed.code || parsed.raw;
      if (!code || /^STAFF-/i.test(code)) return;
      event.preventDefault();
      stopCamera();
      lookupByCodeRef.current?.(code);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onMemberCardScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onMemberCardScan);
  }, [venueId, stopCamera]);

  // Name or phone search, debounced, newest request wins
  useEffect(() => {
    const term = debouncedNameQuery.trim();
    nameSearchSeqRef.current += 1;
    const seq = nameSearchSeqRef.current;
    if (!venueId || term.length < NAME_SEARCH_MIN_CHARS) {
      setNameResults([]);
      setNameError('');
      setNameLoading(false);
      setNameSearchedFor('');
      return undefined;
    }
    setNameLoading(true);
    setNameError('');
    commanderFetch(`/api/commander/members/search?q=${encodeURIComponent(term)}&venue_id=${encodeURIComponent(venueId)}&limit=${NAME_SEARCH_LIMIT}`, {})
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (seq !== nameSearchSeqRef.current) return;
        if (!res.ok || json?.success === false) {
          // A refused or failed search is an error, never "no players found".
          setNameResults([]);
          setNameError(extractErrorMessage(json, 'Could Not Search Members'));
          return;
        }
        setNameResults(asArray(json?.data).slice(0, NAME_SEARCH_LIMIT));
        setNameError(typeof json?.error_notice === 'string' ? json.error_notice : '');
      })
      .catch(() => {
        if (seq !== nameSearchSeqRef.current) return;
        setNameResults([]);
        setNameError('Could Not Search Members');
      })
      .finally(() => {
        if (seq !== nameSearchSeqRef.current) return;
        setNameLoading(false);
        setNameSearchedFor(term);
      });
    return undefined;
  }, [debouncedNameQuery, venueId]);

  const resetNameSearch = useCallback(() => {
    nameSearchSeqRef.current += 1;
    setNameQuery('');
    setNameResults([]);
    setNameError('');
    setNameLoading(false);
    setNameSearchedFor('');
  }, []);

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

  const handleQuickRegisterTournament = async (tournament, { reentryOf = null } = {}) => {
    // A member (card, QR or name search) or a walk-up (name typed here, no card).
    const entrantName = selectedPlayer ? playerDisplayName : (walkUp?.name || '');
    if (selectedPlayer ? (!qrPayload && !selectedPlayer.id && !playerDisplayName) : !walkUp) {
      setErrorMsg('Scan Or Select A Member Card, Or Enter A Walk-Up Name First');
      return;
    }
    const isWalkUp = !selectedPlayer;
    if (registerInFlightRef.current) return;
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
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
          qrCode: (!isWalkUp && qrPayload) || d?.entry?.id || '',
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

  const handleEntryRebuyOrAddon = async (tournament, entry, kind) => {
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idempotency_key: makeIdemKey(kind, entryId) }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        playScanTone('error');
        setErrorMsg(extractErrorMessage(json, kind === 'addon' ? 'Add-On Failed' : 'Rebuy Failed'));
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

  const currentTable = tables.find((t) => String(t.table_number) === String(selectedTableNum));
  const maxSeats = Number(currentTable?.max_seats) || 9;
  const photoUrl = selectedPlayer?.photo_url || selectedPlayer?.avatar_url || null;
  const showTitle31Alert = title31NeedsAlert(title31Row);

  const scanPanel = (
    <div className={dlg.panelStack}>
      <p className={dlg.labelPlain}>
        Scan A Member QR Card (Camera Or Bluetooth / USB Scanner) Or Enter Card Number
      </p>
      <form onSubmit={handleManualCodeScan} className={dlg.fieldRow}>
        <SatinInput
          ref={scanInputRef}
          type="text"
          value={scanInput}
          onChange={(e) => setScanInput(e.target.value)}
          placeholder="Scan QR Code Or Card Number..."
          className={dlg.field}
        />
        <SatinButton variant="primary" type="submit" disabled={scanningCode || !scanInput.trim()} className={dlg.touch}>
          {scanningCode ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Lookup'}
        </SatinButton>
      </form>
      {cameraOn && (
        <div
          data-testid="cashier-seat-tourn-camera"
          className={dlg.camera}
        >
          <video ref={videoRef} playsInline muted />
          <div className={dlg.cameraAim}>
            <div />
          </div>
        </div>
      )}
      <SatinButton
        variant={cameraOn ? 'danger' : 'secondary'}
        onClick={() => (cameraOn ? stopCamera() : startCamera())}
        data-testid="cashier-seat-tourn-camera-toggle"
        className={`${dlg.touch} ${dlg.block}`}
      >
        <QrCode className="w-4 h-4" aria-hidden="true" />
        {cameraOn ? 'Stop Camera' : 'Scan With Camera'}
      </SatinButton>
      <div className={dlg.group} data-testid="cashier-seat-tourn-find-by-name">
        <label htmlFor="cashier-seat-tourn-name-search" className={dlg.labelPlain}>
          Find By Name Or Phone
        </label>
        <div className={dlg.fieldIcon}>
          <Search className="w-4 h-4" aria-hidden="true" />
          <SatinInput
            id="cashier-seat-tourn-name-search"
            data-testid="cashier-seat-tourn-name-search"
            type="search"
            autoComplete="off"
            value={nameQuery}
            onChange={(e) => setNameQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              // A card read that lands in this box is still a card read.
              const typed = (e.currentTarget?.value ?? nameQuery).trim();
              const parsed = classifyHardwareScan(typed);
              if ((parsed.kind === 'member_card' || parsed.kind === 'satellite_voucher') && parsed.code) {
                resetNameSearch();
                lookupByCode(parsed.code);
              }
            }}
            placeholder="Search By Name Or Phone..."
            className={dlg.field}
          />
          {nameLoading && (
            <Loader2 className={`w-4 h-4 animate-spin ${dlg.fieldBusy}`} aria-hidden="true" />
          )}
        </div>
        {nameError && (
          <p role="alert" data-testid="cashier-seat-tourn-name-error" className={dlg.alertText}>{nameError}</p>
        )}
        {nameResults.length > 0 && (
          <ul className={dlg.list} aria-label="Matching Members">
            {nameResults.map((m) => {
              const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Unknown';
              const refusal = memberSearchRefusal(m);
              return (
                <li key={m.id}>
                  <SatinButton
                    variant="card"
                    disabled={Boolean(refusal)}
                    onClick={() => handlePickSearchResult(m)}
                    data-testid="cashier-seat-tourn-name-result"
                    className={`${dlg.result} ${refusal ? dlg.resultRefused : ''}`}
                  >
                    <span className={dlg.rowCopy}>
                      <span className={dlg.playerName}>{name}</span>
                      <span className={`${dlg.playerMeta} ${dlg.mono}`}>
                        {m.member_number ? `Card #${m.member_number}` : 'No Card Number'}
                      </span>
                    </span>
                    {refusal && (
                      <span className={`${dlg.badge} ${dlg.badgeDanger}`}>
                        {refusal}
                      </span>
                    )}
                  </SatinButton>
                </li>
              );
            })}
          </ul>
        )}
        {!nameLoading && !nameError && nameResults.length === 0 && nameSearchedFor && nameSearchedFor === nameQuery.trim() && (
          <p className={dlg.hint} data-testid="cashier-seat-tourn-name-empty">No Players Found</p>
        )}
      </div>
    </div>
  );

  const { open: openTournaments, stale: staleTournaments } = splitTournamentsByStaleness(tournaments);
  const renderTournamentCard = (t, stale) => {
    const totalBuyIn = (Number(t.buyin_amount) || 0) + (Number(t.buyin_fee) || 0);
    const regHref = selectedPlayer?.id
      ? `/commander/td/${encodeURIComponent(t.id)}/register?member_id=${encodeURIComponent(selectedPlayer.id)}`
      : `/commander/td/${encodeURIComponent(t.id)}/register`;
    const existingEntry = playerEntryByTournament[t.id] || null;
    const entryStatus = String(existingEntry?.status || '').toLowerCase();
    const isEliminated = entryStatus === 'eliminated';
    const isAlreadyActive = Boolean(existingEntry && !isEliminated && entryStatus !== 'cancelled');
    const isSingleQuick = !stale && openTournaments.length === 1 && !isAlreadyActive;

    return (
      <SatinPanel
        key={t.id}
        depth="inset"
        data-testid={stale ? 'cashier-seat-tourn-stale-card' : 'cashier-seat-tourn-card'}
        className={`${dlg.event} ${isSingleQuick ? dlg.eventLead : ''}`}
      >
        <div>
          <div>
            <p className={dlg.eventName}>{t.name || 'Tournament'}</p>
            <p className={dlg.eventMeta}>
              Buy-In ${totalBuyIn.toLocaleString()} · {String(t.status || 'open').replace(/_/g, ' ').toUpperCase()}
              {isSingleQuick ? ' · 1-Tap Ready' : ''}
              {stale ? ' · Past Start' : ''}
            </p>
            {isAlreadyActive && (
              <p className={dlg.eventNote}>
                Already Entered{existingEntry.table_number && existingEntry.seat_number
                  ? ` (Table ${existingEntry.table_number} Seat ${existingEntry.seat_number})`
                  : ''}
              </p>
            )}
            {isEliminated && (
              <p className={dlg.eventNote}>
                Prior Entry Eliminated - Eligible For Re-Entry
              </p>
            )}
          </div>
        </div>
        <div className={dlg.eventActions}>
          {isAlreadyActive ? (
            <>
              {t.allows_rebuys && (
                <SatinButton
                  variant="primary"
                  disabled={submitting}
                  onClick={() => handleEntryRebuyOrAddon(t, existingEntry, 'rebuy')}
                  className={dlg.eventPrimary}
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Record Rebuy
                </SatinButton>
              )}
              {t.allows_addon && !existingEntry.addon_taken && (
                <SatinButton
                  variant="primary"
                  disabled={submitting}
                  onClick={() => handleEntryRebuyOrAddon(t, existingEntry, 'addon')}
                  className={dlg.eventPrimary}
                >
                  <PlusCircle className="w-3.5 h-3.5" /> Record Add-On
                </SatinButton>
              )}
            </>
          ) : (
            <SatinButton
              variant="primary"
              disabled={submitting || (!selectedPlayer && !walkUp)}
              onClick={() => handleQuickRegisterTournament(t, { reentryOf: isEliminated ? (existingEntry?.entry_id || existingEntry?.id) : null })}
              data-testid="cashier-seat-tourn-register"
              className={dlg.eventPrimary}
            >
              {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trophy className="w-3.5 h-3.5" />}
              {isEliminated
                ? 'Confirm Re-Entry'
                : !selectedPlayer && walkUp
                  ? 'Register Walk-Up'
                  : isSingleQuick
                  ? 'Confirm & Register (1-Tap)'
                  : (qrPayload ? 'Register By QR' : 'Register Player')}
            </SatinButton>
          )}
          <SatinButton
            variant="secondary"
            onClick={() => {
              onClose?.();
              router.push(regHref);
            }}
            className={dlg.eventSecondary}
          >
            <ExternalLink className="w-3.5 h-3.5" /> Full Registration
          </SatinButton>
        </div>
      </SatinPanel>
    );
  };

  return (
    <SatinDialog
      id="cashier-seat-and-tournament"
      open={true}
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
      {/* Selected Player Banner with Face-Match Avatar, Compliance Alerts & Title 31 Badge */}
      <SatinPanel depth="inset" className={`${dlg.panel} ${dlg.panelStack} ${dlg.tLead}`}>
        {selectedPlayer ? (
          <>
            <div className={`${dlg.noticeRow} ${dlg.noticeBetween}`}>
              <div className={dlg.noticeRow}>
                <div className={dlg.avatar}>
                  {photoUrl ? (
                    <img src={photoUrl} alt={playerDisplayName} />
                  ) : (
                    <span>{initialsFor(playerDisplayName)}</span>
                  )}
                </div>
                <div className={dlg.playerCopy}>
                  <p className={dlg.playerName}>{playerDisplayName}</p>
                  <p className={`${dlg.playerMeta} ${dlg.mono}`}>
                    {selectedPlayer.member_number || qrPayload || 'No Card Code'}
                    {showClubFeatures && typeof selectedPlayer.time_balance_minutes === 'number'
                      ? ` · ${Math.floor(selectedPlayer.time_balance_minutes / 60)}h ${selectedPlayer.time_balance_minutes % 60}m Time`
                      : ''}
                    {typeof selectedPlayer.comp_balance === 'number'
                      ? ` · $${Number(selectedPlayer.comp_balance || 0).toFixed(2)} Comps`
                      : ''}
                  </p>
                </div>
              </div>
              <SatinButton
                variant="secondary"
                onClick={() => {
                  stopCamera();
                  setScanInput('');
                  setChangingPlayer((prev) => !prev);
                }}
                data-testid="cashier-seat-tourn-change-player"
                className={dlg.touch}
              >
                <QrCode className="w-4 h-4" aria-hidden="true" /> {changingPlayer ? 'Keep Player' : 'Change Player'}
              </SatinButton>
            </div>

            {memberAlerts.length > 0 && (
              <div className={dlg.badges}>
                {memberAlerts.map((al) => (
                  <span
                    key={al.code}
                    className={`${dlg.badge} ${al.severity === 'danger' ? dlg.badgeDanger : ''}`}
                  >
                    {al.label}
                  </span>
                ))}
              </div>
            )}

            {showTitle31Alert && (
              <div
                role="alert"
                data-testid="cashier-title31-scan-alert"
                className={`${dlg.notice} ${title31Row.tier === 'ctr' ? dlg.noticeDanger : ''}`}
              >
                <ShieldAlert className="w-4 h-4" />
                <div>
                  <p className={dlg.noticeTitle}>
                    {title31Row.tier === 'ctr'
                      ? 'Title 31 CTR Threshold Exceeded ($10,000+)'
                      : title31Row.tier === 'mtl'
                        ? 'Title 31 MTL Threshold Reached ($3,000+)'
                        : title31Row.structuring_review
                          ? 'Title 31 Structuring Review Flag'
                          : 'Title 31 Watch Level ($2,000+)'}
                  </p>
                  <p className={dlg.noticeCopy}>
                    Today Cash In: ${Number(title31Row.cash_in || 0).toLocaleString()} · Cash Out: ${Number(title31Row.cash_out || 0).toLocaleString()}
                  </p>
                  {title31UnlinkedTotal > 0 && (
                    <p className={`${dlg.noticeCopy} ${dlg.strong}`} data-testid="cashier-title31-includes-unlinked">
                      {`Includes $${title31UnlinkedTotal.toLocaleString()} Of Same-Name Activity Not Linked To A Card - Verify ID`}
                    </p>
                  )}
                </div>
              </div>
            )}
            {title31Unconfirmed && (
              <div
                role="note"
                data-testid="cashier-title31-unconfirmed"
                className={`${dlg.notice} ${dlg.noticeDashed} ${dlg.noticeColumn}`}
              >
                <p className={dlg.noticeTitle}>Unconfirmed: Same Name, Not Linked To This Card</p>
                <p className={dlg.noticeCopy}>
                  Today Cash In: ${Number(title31Unconfirmed.cash_in || 0).toLocaleString()} · Cash Out: ${Number(title31Unconfirmed.cash_out || 0).toLocaleString()}
                </p>
                <p className={dlg.noticeCopy}>
                  This May Be Another Person With The Same Name. It Is Not Counted In The Alert For This Member.
                </p>
              </div>
            )}
            {changingPlayer && scanPanel}
          </>
        ) : (
          <>
            {scanPanel}
            {mode === 'register_tournament' && (
              <div className={dlg.walkUp} data-testid="cashier-walk-up-panel">
                <p className={dlg.noticeTitle}>Walk-Up (No Member Card)</p>
                <p className={dlg.hint}>
                  Registers By Name Only. The Entry Is Not Linked To A Member Account.
                </p>
                <div className={dlg.fieldPair}>
                  <div className={dlg.fieldLabel}>
                    <label htmlFor="cashier-walk-up-name" className={dlg.labelPlain}>Walk-Up Name (Required)</label>
                    <SatinInput
                      id="cashier-walk-up-name"
                      data-testid="cashier-walk-up-name"
                      type="text"
                      autoComplete="off"
                      maxLength={80}
                      value={walkUpName}
                      onChange={(e) => setWalkUpName(e.target.value)}
                      placeholder="First And Last Name"
                      className={dlg.field}
                    />
                  </div>
                  <div className={dlg.fieldLabel}>
                    <label htmlFor="cashier-walk-up-phone" className={dlg.labelPlain}>Phone (Optional)</label>
                    <SatinInput
                      id="cashier-walk-up-phone"
                      data-testid="cashier-walk-up-phone"
                      type="tel"
                      autoComplete="off"
                      maxLength={32}
                      value={walkUpPhone}
                      onChange={(e) => setWalkUpPhone(e.target.value)}
                      placeholder="Phone Number"
                      className={dlg.field}
                    />
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </SatinPanel>

      {errorMsg && (
        <div role="alert" className={`${dlg.notice} ${dlg.noticeDanger} ${dlg.tErr}`}>
          <AlertTriangle className="w-4 h-4" />
          <span className={dlg.noticeDangerText}>{errorMsg}</span>
        </div>
      )}

      {(voucherLoading || voucherInfo?.ticket) && (
        <div
          data-testid="cashier-satellite-voucher-banner"
          className={`${dlg.notice} ${dlg.noticeColumn} ${dlg.tVoucher}`}
        >
          {voucherLoading ? (
            <div className={dlg.noticeRow}>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Verifying Satellite Seat Voucher...</span>
            </div>
          ) : (
            <>
              <div className={`${dlg.noticeRow} ${dlg.noticeBetween}`}>
                <div>
                  <p className={`${dlg.noticeTitle} ${dlg.noticeRow}`}>
                    <Ticket className="w-4 h-4 shrink-0" />
                    <span>{voucherInfo.ticket.voucher_code}</span>
                    {voucherInfo.signatureVerified && (
                      <span className={`${dlg.badge} ${dlg.badgeSolid}`}>
                        Signed QR
                      </span>
                    )}
                  </p>
                  <p className={dlg.noticeCopy}>
                    Holder: <strong className={dlg.strong}>{voucherInfo.ticket.player_name || 'Unassigned'}</strong>
                    {' · '}Seat Value: <strong className={dlg.strong}>${Number(voucherInfo.ticket.buyin_value || 0).toLocaleString()}</strong>
                    {' · '}Status: <strong className={`${dlg.strong} uppercase`}>{voucherInfo.ticket.status || 'issued'}</strong>
                  </p>
                </div>
                <SatinButton
                  variant="ghost"
                  size="lg"
                  onClick={() => {
                    setVoucherInfo(null);
                    setVoucherToken('');
                    onClearVoucher?.();
                  }}
                  aria-label="Clear Satellite Voucher"
                  className={dlg.iconKey}
                >
                  <X className="w-4 h-4" />
                </SatinButton>
              </div>
              {String(voucherInfo.ticket.status || '').toLowerCase() !== 'redeemed' && (
                <div className={dlg.group}>
                  {((voucherInfo.eligibleTournaments?.length > 0 ? voucherInfo.eligibleTournaments : tournaments).length > 1) && !voucherInfo.ticket.target_tournament_id && (
                    <SatinSelect
                      aria-label="Target Tournament For Satellite Voucher"
                      value={voucherTargetId}
                      onChange={(e) => setVoucherTargetId(e.target.value)}
                      className={dlg.field}
                    >
                      <option value="">Select Target Tournament...</option>
                      {(voucherInfo.eligibleTournaments?.length > 0 ? voucherInfo.eligibleTournaments : tournaments).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} (${Number(t.buyin_amount || 0).toLocaleString()})
                        </option>
                      ))}
                    </SatinSelect>
                  )}
                  <SatinButton
                    type="button"
                    variant="primary"
                    size="lg"
                    disabled={submitting}
                    onClick={handleRedeemSatelliteVoucher}
                    data-testid="cashier-redeem-satellite-voucher-btn"
                    className={dlg.block}
                  >
                    {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Redeem Satellite Voucher & Register'}
                  </SatinButton>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {successMsg && (
        <div role="status" className={`${dlg.notice} ${dlg.noticeColumn} ${dlg.tOk}`}>
          <div className={dlg.noticeRow}>
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className={dlg.strong}>{successMsg}</span>
          </div>
          {lastSeatTicket && (
            <div className={dlg.noticeActions}>
              <SatinButton
                variant="secondary"
                disabled={printingSeatTicket}
                onClick={() => handlePrintSeatTicket(lastSeatTicket)}
                data-testid="cashier-print-seat-ticket-btn"
                className={dlg.touch}
              >
                {printingSeatTicket
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  : <Printer className="w-3.5 h-3.5" aria-hidden="true" />}
                {printingSeatTicket ? 'Printing Ticket...' : 'Print Seat Ticket'}
              </SatinButton>
              <SatinButton
                variant="ghost"
                onClick={() => onClose?.()}
                className={dlg.touch}
              >
                Done
              </SatinButton>
            </div>
          )}
        </div>
      )}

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
        <div className={`${dlg.stack} ${dlg.tMain}`}>
          {tables.length === 0 ? (
            <p className={dlg.empty}>
              No Active Cash Tables Found At This Club.
            </p>
          ) : (
            <>
              <div className={dlg.group}>
                <label className={dlg.label}>Select Cash Table</label>
                <div className={`${dlg.tiles} ${dlg.tilesTwo}`}>
                  {tables.map((t) => {
                    const active = String(t.table_number) === String(selectedTableNum);
                    return (
                      <SatinChip
                        key={t.id || t.table_number}
                        selected={active}
                        onClick={() => {
                          setSelectedTableNum(String(t.table_number));
                          setSelectedSeatNum('');
                        }}
                        className={`${dlg.chip} ${dlg.block}`}
                      >
                        Table {t.table_number}
                        {t.stakes ? ` (${t.stakes})` : ''}
                      </SatinChip>
                    );
                  })}
                </div>
              </div>

              <div className={dlg.group}>
                <label className={dlg.label}>
                  Seat Number (Optional - Leave Auto For First Open Seat)
                </label>
                <div className={dlg.chipRow}>
                  <SatinChip selected={selectedSeatNum === ''} onClick={() => setSelectedSeatNum('')} className={dlg.chip}>
                    Auto Seat
                  </SatinChip>
                  {Array.from({ length: maxSeats }, (_, idx) => String(idx + 1)).map((seat) => (
                    <SatinChip
                      key={seat}
                      selected={selectedSeatNum === seat}
                      onClick={() => setSelectedSeatNum(seat)}
                      className={dlg.chip}
                    >
                      Seat {seat}
                    </SatinChip>
                  ))}
                </div>
              </div>

              <SatinButton
                variant="primary"
                size="lg"
                onClick={handleSeatInCashGame}
                disabled={submitting || !selectedPlayer || !qrPayload || !selectedTableNum}
                className={dlg.submit}
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Armchair className="w-4 h-4" />}
                {submitting ? 'Seating Player...' : 'Seat Player In Cash Game'}
              </SatinButton>
            </>
          )}
        </div>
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
