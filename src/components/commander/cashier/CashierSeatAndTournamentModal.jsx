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
import { useState, useEffect, useCallback, useRef } from 'react';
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
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import { extractErrorMessage } from './cashierUtils';
import {
  realMemberId,
  registrationRefusal,
  splitTournamentsByStaleness,
  title31ForMember,
} from '../../../lib/commander/cashierFlow';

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

// The player-entries route accepts at most this many tournament ids per request.
const PLAYER_ENTRY_LOOKUP_MAX = 100;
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
export function registrationAttemptSignature({ tournamentId, memberId, userId, walkUpName, reentryOf } = {}) {
  const who = memberId
    ? `member:${memberId}`
    : userId
      ? `user:${userId}`
      : `walkup:${String(walkUpName || '').trim().replace(/\s+/g, ' ').toLowerCase()}`;
  return [String(tournamentId || ''), who, reentryOf ? `reentry:${reentryOf}` : 'entry'].join('|');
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
  const [title31WouldRaiseTo, setTitle31WouldRaiseTo] = useState('');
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
  // by member id. A walk-up or a waitlist-only row has no member id, so no
  // Title 31 alert is derived for it: a name is not an identity.
  const title31MemberId = realMemberId(selectedPlayer);
  useEffect(() => {
    setTitle31Row(null);
    setTitle31Unconfirmed(null);
    setTitle31WouldRaiseTo('');
    if (!venueId || !title31MemberId) return undefined;
    let active = true;
    const qs = new URLSearchParams({ venue_id: String(venueId), member_id: title31MemberId });
    if (businessDate) qs.set('date', businessDate);
    // Opt in to same-name cash tied to NO member card. The route reads the
    // name from the query string only; it is shown apart and labelled.
    const nameForMatches = playerDisplayName.trim();
    if (nameForMatches && nameForMatches !== 'Member' && nameForMatches.length <= 120) {
      qs.set('include_name_matches', '1');
      qs.set('player_name', nameForMatches);
    }
    commanderFetch(`/api/commander/cashier/title31?${qs.toString()}`)
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (!active || !res.ok || !json?.success) return;
        const data = apiData(json);
        // The answer must be for the member asked about.
        if (String(data.member_id || '').toLowerCase() !== title31MemberId.toLowerCase()) return;
        const view = title31ForMember(data);
        setTitle31Row(view.member);
        setTitle31Unconfirmed(view.unconfirmed);
        setTitle31WouldRaiseTo(view.wouldRaiseTo);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [venueId, businessDate, title31MemberId, playerDisplayName]);

  // Existing tournament entries for Re-Entry / Add-On / Rebuy: ONE request for
  // this player across the open tournaments, matched by identity on the server
  // (platform account or member card id). Never by name.
  const entryLookupMemberId = selectedPlayer
    ? [selectedPlayer.member_id, selectedPlayer.id].map((v) => String(v || '')).find((v) => v && !v.startsWith('wl-')) || ''
    : '';
  const entryLookupUserId = selectedPlayer?.user_id && String(selectedPlayer.user_id) !== entryLookupMemberId
    ? String(selectedPlayer.user_id)
    : '';
  const entryLookupTournamentIds = tournaments.slice(0, PLAYER_ENTRY_LOOKUP_MAX).map((t) => t.id).join(',');
  useEffect(() => {
    setEntryLookupFailed(false);
    if (mode !== 'register_tournament' || !venueId || !entryLookupTournamentIds || (!entryLookupMemberId && !entryLookupUserId)) {
      setPlayerEntryByTournament({});
      return undefined;
    }
    let active = true;
    const qs = new URLSearchParams({ venue_id: String(venueId), tournament_ids: entryLookupTournamentIds });
    if (entryLookupMemberId) qs.set('member_id', entryLookupMemberId);
    if (entryLookupUserId) qs.set('player_id', entryLookupUserId);
    commanderFetch(`/api/commander/tournaments/player-entries?${qs.toString()}`)
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (!active) return;
        if (!res.ok || !json?.success) {
          setPlayerEntryByTournament({});
          setEntryLookupFailed(true);
          return;
        }
        const entries = apiData(json).entries;
        setPlayerEntryByTournament(entries && typeof entries === 'object' && !Array.isArray(entries) ? entries : {});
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
        playScanTone('error');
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
      playScanTone(String(d.ticket.status || '').toLowerCase() === 'redeemed' ? 'alert' : 'success');
      return true;
    } catch {
      playScanTone('error');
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
        playScanTone('error');
        setErrorMsg(extractErrorMessage(json, 'Card Scan Failed'));
        return;
      }
      const member = apiData(json).member;
      if (member) {
        playScanTone('success');
        setChangingPlayer(false);
        onSelectPlayer?.(member);
        setScanInput('');
      } else {
        playScanTone('error');
        setErrorMsg('Card Not Found At This Club');
      }
    } catch {
      playScanTone('error');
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
      const rawMemberId = isWalkUp ? null : (selectedPlayer.member_id || selectedPlayer.id || null);
      const memberId = rawMemberId && !String(rawMemberId).startsWith('wl-') ? rawMemberId : null;
      const linkedUserId =
        !isWalkUp && selectedPlayer.user_id && String(selectedPlayer.user_id) !== String(memberId || '')
          ? selectedPlayer.user_id
          : null;
      const phone = isWalkUp ? walkUp.phone : selectedPlayer.phone;
      const signature = registrationAttemptSignature({
        tournamentId: tournament.id,
        memberId: rawMemberId,
        userId: linkedUserId,
        walkUpName: entrantName,
        reentryOf,
      });
      if (registrationAttemptRef.current.signature !== signature || !registrationAttemptRef.current.key) {
        registrationAttemptRef.current = { signature, key: newRegistrationKey() };
      }
      const idempotencyKey = registrationAttemptRef.current.key;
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
  const showTitle31Alert = Boolean(
    title31Row && (title31Row.tier === 'ctr' || title31Row.tier === 'mtl' || title31Row.tier === 'watch' || title31Row.structuring_review)
  );

  const scanPanel = (
    <div className="space-y-2.5">
      <p className="text-xs font-semibold text-[#BDD0E2]">
        Scan A Member QR Card (Camera Or Bluetooth / USB Scanner) Or Enter Card Number
      </p>
      <form onSubmit={handleManualCodeScan} className="flex gap-2">
        <input
          ref={scanInputRef}
          type="text"
          value={scanInput}
          onChange={(e) => setScanInput(e.target.value)}
          placeholder="Scan QR Code Or Card Number..."
          className="flex-1 bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
        />
        <SatinButton variant="primary" size="sm" type="submit" disabled={scanningCode || !scanInput.trim()}>
          {scanningCode ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Lookup'}
        </SatinButton>
      </form>
      {cameraOn && (
        <div
          data-testid="cashier-seat-tourn-camera"
          className="relative rounded-xl overflow-hidden border-2 border-[#445E77] bg-black"
        >
          <video ref={videoRef} className="w-full aspect-[4/3] object-cover" playsInline muted />
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="w-40 h-40 border-2 border-white/30 rounded-2xl" />
          </div>
        </div>
      )}
      <SatinButton
        variant={cameraOn ? 'danger' : 'secondary'}
        size="sm"
        onClick={() => (cameraOn ? stopCamera() : startCamera())}
        data-testid="cashier-seat-tourn-camera-toggle"
        className="w-full inline-flex items-center justify-center gap-1.5 text-xs"
      >
        <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
        {cameraOn ? 'Stop Camera' : 'Scan With Camera'}
      </SatinButton>
      <div className="pt-1 space-y-2" data-testid="cashier-seat-tourn-find-by-name">
        <label htmlFor="cashier-seat-tourn-name-search" className="block text-xs font-semibold text-[#BDD0E2]">
          Find By Name Or Phone
        </label>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
          <input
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
            className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg pl-9 pr-9 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
          />
          {nameLoading && (
            <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
          )}
        </div>
        {nameError && (
          <p role="alert" data-testid="cashier-seat-tourn-name-error" className="text-xs font-semibold text-[#EF4444]">{nameError}</p>
        )}
        {nameResults.length > 0 && (
          <ul className="space-y-1.5" aria-label="Matching Members">
            {nameResults.map((m) => {
              const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Unknown';
              const refusal = memberSearchRefusal(m);
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    disabled={Boolean(refusal)}
                    onClick={() => handlePickSearchResult(m)}
                    data-testid="cashier-seat-tourn-name-result"
                    className={`w-full rounded-lg border px-3 py-2 flex items-center justify-between gap-2 text-left ${
                      refusal
                        ? 'border-[#EF4444]/50 bg-[#EF4444]/10 cursor-not-allowed'
                        : 'border-[#5A7590] bg-[#132A42]/60 hover:bg-[#1B3753] active:bg-[#1B3753]'
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-bold text-[#F2F7FF] truncate">{name}</span>
                      <span className="block text-xs font-mono text-[#BDD0E2] truncate">
                        {m.member_number ? `Card #${m.member_number}` : 'No Card Number'}
                      </span>
                    </span>
                    {refusal && (
                      <span className="shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold border border-[#EF4444] text-[#F2F7FF] bg-[#EF4444]/20">
                        {refusal}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {!nameLoading && !nameError && nameResults.length === 0 && nameSearchedFor && nameSearchedFor === nameQuery.trim() && (
          <p className="text-xs text-[#BDD0E2]" data-testid="cashier-seat-tourn-name-empty">No Players Found</p>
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
      <div
        key={t.id}
        data-testid={stale ? 'cashier-seat-tourn-stale-card' : 'cashier-seat-tourn-card'}
        className="bg-[#040D18] border rounded-xl p-3.5 space-y-2.5"
        style={{ borderColor: isSingleQuick ? '#1054AE' : '#445E77' }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-bold text-[#F2F7FF] truncate">{t.name || 'Tournament'}</p>
            <p className="text-xs text-[#BDD0E2]">
              Buy-In ${totalBuyIn.toLocaleString()} · {String(t.status || 'open').replace(/_/g, ' ').toUpperCase()}
              {isSingleQuick ? ' · 1-Tap Ready' : ''}
              {stale ? ' · Past Start' : ''}
            </p>
            {isAlreadyActive && (
              <p className="text-xs font-semibold text-[#F2F7FF] mt-1">
                Already Entered{existingEntry.table_number && existingEntry.seat_number
                  ? ` (Table ${existingEntry.table_number} Seat ${existingEntry.seat_number})`
                  : ''}
              </p>
            )}
            {isEliminated && (
              <p className="text-xs font-semibold text-[#BDD0E2] mt-1">
                Prior Entry Eliminated - Eligible For Re-Entry
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {isAlreadyActive ? (
            <>
              {t.allows_rebuys && (
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={submitting}
                  onClick={() => handleEntryRebuyOrAddon(t, existingEntry, 'rebuy')}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Record Rebuy
                </SatinButton>
              )}
              {t.allows_addon && !existingEntry.addon_taken && (
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={submitting}
                  onClick={() => handleEntryRebuyOrAddon(t, existingEntry, 'addon')}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs"
                >
                  <PlusCircle className="w-3.5 h-3.5" /> Record Add-On
                </SatinButton>
              )}
            </>
          ) : (
            <SatinButton
              variant="primary"
              size="sm"
              disabled={submitting || (!selectedPlayer && !walkUp)}
              onClick={() => handleQuickRegisterTournament(t, { reentryOf: isEliminated ? (existingEntry?.entry_id || existingEntry?.id) : null })}
              data-testid="cashier-seat-tourn-register"
              className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs"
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
            size="sm"
            onClick={() => {
              onClose?.();
              router.push(regHref);
            }}
            className="inline-flex items-center justify-center gap-1.5 text-xs"
          >
            <ExternalLink className="w-3.5 h-3.5" /> Full Registration
          </SatinButton>
        </div>
      </div>
    );
  };

  return (
    <SatinDialog
      id="cashier-seat-and-tournament"
      open={true}
      onDismiss={onClose}
      label={mode === 'seat_cash' ? 'Seat In Cash Game' : 'Tournament Registration'}
      sheetClassName="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-lg max-h-[88vh] overflow-y-auto p-5 shadow-2xl text-[#F2F7FF]"
    >
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-lg font-bold flex items-center gap-2">
          {mode === 'seat_cash'
            ? <><Armchair className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" /> Seat In Cash Game</>
            : <><Trophy className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" /> Tournament Registration</>}
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Modal"
          className="p-1.5 rounded-lg text-[#BDD0E2] hover:bg-[#132A42]"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Selected Player Banner with Face-Match Avatar, Compliance Alerts & Title 31 Badge */}
      <div className="bg-[#040D18] border border-[#445E77] rounded-xl p-3.5 mb-4 space-y-2.5">
        {selectedPlayer ? (
          <>
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-11 h-11 rounded-xl border border-[#2A4560] bg-[#132A42] overflow-hidden shrink-0 flex items-center justify-center">
                  {photoUrl ? (
                    <img src={photoUrl} alt={playerDisplayName} className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-xs font-extrabold text-[#F2F7FF]">{initialsFor(playerDisplayName)}</span>
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[#F2F7FF] truncate">{playerDisplayName}</p>
                  <p className="text-xs font-mono text-[#BDD0E2] truncate">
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
                size="sm"
                onClick={() => {
                  stopCamera();
                  setScanInput('');
                  setChangingPlayer((prev) => !prev);
                }}
                data-testid="cashier-seat-tourn-change-player"
                className="inline-flex items-center gap-1.5 shrink-0 text-xs"
              >
                <QrCode className="w-3.5 h-3.5" aria-hidden="true" /> {changingPlayer ? 'Keep Player' : 'Change Player'}
              </SatinButton>
            </div>

            {memberAlerts.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {memberAlerts.map((al) => (
                  <span
                    key={al.code}
                    className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold border"
                    style={
                      al.severity === 'danger'
                        ? { backgroundColor: 'rgba(239, 68, 68, 0.18)', borderColor: '#EF4444', color: '#F2F7FF' }
                        : { backgroundColor: '#132A42', borderColor: '#1054AE', color: '#F2F7FF' }
                    }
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
                className="rounded-lg border px-3 py-2 flex items-start gap-2 text-xs"
                style={{
                  backgroundColor: title31Row.tier === 'ctr' ? 'rgba(239, 68, 68, 0.16)' : 'rgba(16, 84, 174, 0.2)',
                  borderColor: title31Row.tier === 'ctr' ? '#EF4444' : '#1054AE',
                }}
              >
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[#F2F7FF]" />
                <div className="min-w-0">
                  <p className="font-bold text-[#F2F7FF]">
                    {title31Row.tier === 'ctr'
                      ? 'Title 31 CTR Threshold Exceeded ($10,000+)'
                      : title31Row.tier === 'mtl'
                        ? 'Title 31 MTL Threshold Reached ($3,000+)'
                        : title31Row.structuring_review
                          ? 'Title 31 Structuring Review Flag'
                          : 'Title 31 Watch Level ($2,000+)'}
                  </p>
                  <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                    Today Cash In: ${Number(title31Row.cash_in || 0).toLocaleString()} · Cash Out: ${Number(title31Row.cash_out || 0).toLocaleString()}
                  </p>
                </div>
              </div>
            )}
            {title31Unconfirmed && (
              <div
                role="note"
                data-testid="cashier-title31-unconfirmed"
                className="rounded-lg border border-dashed border-[#5A7590] bg-[#132A42]/50 px-3 py-2 text-xs"
              >
                <p className="font-bold text-[#F2F7FF]">Unconfirmed: Same Name, Not Linked To This Card</p>
                <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                  Today Cash In: ${Number(title31Unconfirmed.cash_in || 0).toLocaleString()} · Cash Out: ${Number(title31Unconfirmed.cash_out || 0).toLocaleString()}
                </p>
                <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                  {title31WouldRaiseTo === 'ctr'
                    ? 'This May Be Another Person With The Same Name. It Is Not Counted In The Alert For This Member. If It Is The Same Person, Today Would Exceed The CTR Threshold. Verify Identity.'
                    : title31WouldRaiseTo === 'mtl'
                      ? 'This May Be Another Person With The Same Name. It Is Not Counted In The Alert For This Member. If It Is The Same Person, Today Would Reach The MTL Threshold. Verify Identity.'
                      : title31WouldRaiseTo === 'watch'
                        ? 'This May Be Another Person With The Same Name. It Is Not Counted In The Alert For This Member. If It Is The Same Person, Today Would Reach Watch Level. Verify Identity.'
                        : 'This May Be Another Person With The Same Name. It Is Not Counted In The Alert For This Member.'}
                </p>
              </div>
            )}
            {changingPlayer && scanPanel}
          </>
        ) : (
          <>
            {scanPanel}
            {mode === 'register_tournament' && (
              <div className="pt-3 mt-1 border-t border-[#445E77]/60 space-y-2" data-testid="cashier-walk-up-panel">
                <p className="text-xs font-bold text-[#F2F7FF]">Walk-Up (No Member Card)</p>
                <p className="text-[11px] text-[#BDD0E2]">
                  Registers By Name Only. The Entry Is Not Linked To A Member Account.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="cashier-walk-up-name" className="block text-[11px] font-semibold text-[#BDD0E2] mb-1">Walk-Up Name (Required)</label>
                    <input
                      id="cashier-walk-up-name"
                      data-testid="cashier-walk-up-name"
                      type="text"
                      autoComplete="off"
                      maxLength={80}
                      value={walkUpName}
                      onChange={(e) => setWalkUpName(e.target.value)}
                      placeholder="First And Last Name"
                      className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label htmlFor="cashier-walk-up-phone" className="block text-[11px] font-semibold text-[#BDD0E2] mb-1">Phone (Optional)</label>
                    <input
                      id="cashier-walk-up-phone"
                      data-testid="cashier-walk-up-phone"
                      type="tel"
                      autoComplete="off"
                      maxLength={32}
                      value={walkUpPhone}
                      onChange={(e) => setWalkUpPhone(e.target.value)}
                      placeholder="Phone Number"
                      className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                    />
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {errorMsg && (
        <div role="alert" className="mb-3 p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/50 text-xs font-semibold text-[#EF4444] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {(voucherLoading || voucherInfo?.ticket) && (
        <div
          data-testid="cashier-satellite-voucher-banner"
          className="mb-4 p-3.5 rounded-xl bg-[#132A42] border border-[#1054AE] space-y-2.5 text-xs"
        >
          {voucherLoading ? (
            <div className="flex items-center gap-2 text-[#BDD0E2]">
              <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" />
              <span>Verifying Satellite Seat Voucher...</span>
            </div>
          ) : (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-bold text-sm text-[#F2F7FF] flex items-center gap-1.5">
                    <Ticket className="w-4 h-4 shrink-0 text-[#F2F7FF]" />
                    <span>{voucherInfo.ticket.voucher_code}</span>
                    {voucherInfo.signatureVerified && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] bg-[#0C55C0] text-white">
                        Signed QR
                      </span>
                    )}
                  </p>
                  <p className="text-[#BDD0E2] mt-0.5">
                    Holder: <strong className="text-[#F2F7FF]">{voucherInfo.ticket.player_name || 'Unassigned'}</strong>
                    {' · '}Seat Value: <strong className="text-[#F2F7FF]">${Number(voucherInfo.ticket.buyin_value || 0).toLocaleString()}</strong>
                    {' · '}Status: <strong className="text-[#F2F7FF] uppercase">{voucherInfo.ticket.status || 'issued'}</strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setVoucherInfo(null);
                    setVoucherToken('');
                    onClearVoucher?.();
                  }}
                  aria-label="Clear Satellite Voucher"
                  className="p-1 rounded-lg text-[#BDD0E2] hover:bg-[#0A1829]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {String(voucherInfo.ticket.status || '').toLowerCase() !== 'redeemed' && (
                <div className="space-y-2 pt-1">
                  {((voucherInfo.eligibleTournaments?.length > 0 ? voucherInfo.eligibleTournaments : tournaments).length > 1) && !voucherInfo.ticket.target_tournament_id && (
                    <select
                      aria-label="Target Tournament For Satellite Voucher"
                      value={voucherTargetId}
                      onChange={(e) => setVoucherTargetId(e.target.value)}
                      className="w-full bg-[#040D18] border border-[#445E77] rounded-lg px-2.5 py-1.5 text-xs text-[#F2F7FF]"
                    >
                      <option value="">Select Target Tournament...</option>
                      {(voucherInfo.eligibleTournaments?.length > 0 ? voucherInfo.eligibleTournaments : tournaments).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} (${Number(t.buyin_amount || 0).toLocaleString()})
                        </option>
                      ))}
                    </select>
                  )}
                  <SatinButton
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={submitting}
                    onClick={handleRedeemSatelliteVoucher}
                    data-testid="cashier-redeem-satellite-voucher-btn"
                    className="w-full justify-center"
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
        <div role="status" className="mb-3 p-3 rounded-xl bg-[#1054AE]/25 border border-[#1054AE] text-xs font-semibold text-[#F2F7FF] space-y-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
          {lastSeatTicket && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={printingSeatTicket}
                onClick={() => handlePrintSeatTicket(lastSeatTicket)}
                data-testid="cashier-print-seat-ticket-btn"
                className="inline-flex items-center gap-1.5 text-xs"
              >
                {printingSeatTicket
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  : <Printer className="w-3.5 h-3.5" aria-hidden="true" />}
                {printingSeatTicket ? 'Printing Ticket...' : 'Print Seat Ticket'}
              </SatinButton>
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => onClose?.()}
                className="text-xs"
              >
                Done
              </SatinButton>
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div className="py-10 flex justify-center">
          <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
        </div>
      ) : loadFailed ? (
        <div className="text-center py-6">
          <SatinButton variant="secondary" onClick={loadData} data-testid="cashier-seat-tourn-retry">
            <RefreshCw className="w-4 h-4 mr-1.5 inline" aria-hidden="true" /> Try Again
          </SatinButton>
        </div>
      ) : mode === 'seat_cash' ? (
        <div className="space-y-4">
          {tables.length === 0 ? (
            <p className="text-sm text-[#BDD0E2] text-center py-6">
              No Active Cash Tables Found At This Club.
            </p>
          ) : (
            <>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">Select Cash Table</label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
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
                        className="w-full justify-center py-2 text-xs"
                      >
                        Table {t.table_number}
                        {t.stakes ? ` (${t.stakes})` : ''}
                      </SatinChip>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">
                  Seat Number (Optional - Leave Auto For First Open Seat)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  <SatinChip selected={selectedSeatNum === ''} onClick={() => setSelectedSeatNum('')}>
                    Auto Seat
                  </SatinChip>
                  {Array.from({ length: maxSeats }, (_, idx) => String(idx + 1)).map((seat) => (
                    <SatinChip
                      key={seat}
                      selected={selectedSeatNum === seat}
                      onClick={() => setSelectedSeatNum(seat)}
                    >
                      Seat {seat}
                    </SatinChip>
                  ))}
                </div>
              </div>

              <SatinButton
                variant="primary"
                onClick={handleSeatInCashGame}
                disabled={submitting || !selectedPlayer || !qrPayload || !selectedTableNum}
                className="w-full py-3 flex items-center justify-center gap-2 font-bold"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Armchair className="w-4 h-4" />}
                {submitting ? 'Seating Player...' : 'Seat Player In Cash Game'}
              </SatinButton>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="block text-xs font-semibold text-[#BDD0E2]">Payment Method</label>
            <div className="flex flex-wrap items-center gap-1.5">
              <SatinChip
                selected={rapidReg}
                onClick={() => setRapidReg((prev) => !prev)}
                data-testid="cashier-rapid-reg-toggle"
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
              >
                <Printer className="w-3 h-3 mr-1 inline" />
                {autoPrintSeatCard ? 'Auto-Print Seat Card: On' : 'Auto-Print Seat Card: Off'}
              </SatinChip>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {CASH_TX_PAYMENT_METHOD_OPTIONS.map((pm) => (
              <SatinChip
                key={pm.value}
                selected={payMethod === pm.value}
                onClick={() => setPayMethod(pm.value)}
              >
                {pm.label}
              </SatinChip>
            ))}
          </div>

          {tournaments.length === 0 ? (
            <div className="text-center py-6 space-y-3">
              <p className="text-sm text-[#BDD0E2]">No Open Tournaments Available For Registration.</p>
              <SatinButton
                variant="secondary"
                onClick={() => {
                  onClose?.();
                  router.push('/commander/tournament-controls');
                }}
              >
                Open Tournament Controls
              </SatinButton>
            </div>
          ) : (
            <div className="space-y-2.5">
              {entryLookupFailed && (
                <p role="status" data-testid="cashier-entry-lookup-failed" className="text-xs font-semibold text-[#BDD0E2]">
                  Could Not Check Existing Entries For This Player.
                </p>
              )}
              {openTournaments.length === 0 && (
                <p className="text-sm text-[#BDD0E2] text-center py-3" data-testid="cashier-seat-tourn-none-open">
                  No Open Tournaments Available For Registration.
                </p>
              )}
              {openTournaments.map((t) => renderTournamentCard(t, false))}
              {staleTournaments.length > 0 && (
                <div className="rounded-xl border border-[#445E77] bg-[#132A42]/40 p-3 space-y-2.5" data-testid="cashier-seat-tourn-stale-group">
                  <button
                    type="button"
                    aria-expanded={showStaleTournaments}
                    onClick={() => setShowStaleTournaments((prev) => !prev)}
                    data-testid="cashier-seat-tourn-stale-toggle"
                    className="w-full flex items-center justify-between gap-2 text-left text-xs font-bold text-[#F2F7FF]"
                  >
                    <span>Past Start, Still Open ({staleTournaments.length})</span>
                    <span className="text-[#BDD0E2] font-semibold">{showStaleTournaments ? 'Hide' : 'Show'}</span>
                  </button>
                  <p className="text-[11px] text-[#BDD0E2]">
                    These Events Are More Than A Day Past Their Scheduled Start And Were Never Run Or Closed. Confirm With The Tournament Director Before Registering Anyone.
                  </p>
                  {showStaleTournaments && staleTournaments.map((t) => renderTournamentCard(t, true))}
                </div>
              )}
              {listTruncated && (
                <p role="status" data-testid="cashier-seat-tourn-truncated" className="text-xs font-semibold text-[#BDD0E2]">
                  Not Every Tournament Is Listed Here. Open Tournament Controls To Find One That Is Missing.
                </p>
              )}
              <div className="pt-2 border-t border-[#445E77]/60 flex justify-end">
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    onClose?.();
                    router.push('/commander/tournament-controls');
                  }}
                  className="text-xs"
                >
                  Open Tournament Controls
                </SatinButton>
              </div>
            </div>
          )}
        </div>
      )}
    </SatinDialog>
  );
}
