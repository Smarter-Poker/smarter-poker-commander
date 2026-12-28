import { useRoomReceiptCopies } from '../../../../src/hooks/useRoomReceiptCopies';
import styles from '../../../../styles/Director.module.css';
import useTournamentToolSwitches from '../../../../src/hooks/useTournamentToolSwitches';
import { useToolShown } from '../../../../src/hooks/useToolShown';
import { DirectorNav, Scene, money } from '../../../../src/components/commander/td/DirectorUI';
import { CLUB_CHANGED, useConfirmationClub } from '../../../../src/lib/commander/clubConfirmation';
/**
 * Tournament Director - Add Player / Re-Entry
 * /commander/td/[tournamentId]/register
 * Lets the TD register a new entrant or process a re-entry for the
 * tournament directly from the floor. Posts to the shared register
 * endpoint used by the cashier flow.
 */
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import { Trophy, Search, Users, Loader2, CheckCircle2, AlertTriangle, DollarSign, UserPlus, RotateCcw, X, Printer, ListChecks, Clock, QrCode, Camera, Copy, Check } from 'lucide-react';
import {
    HARDWARE_SCAN_EVENT,
    classifyHardwareScan,
    extractExpressPayToken,
    extractSatelliteVoucherToken,
    isExpressPayScan,
    isHardwareWedgeBurstActive,
    isSatelliteVoucherScan,
} from '../../../../src/lib/commander/hardwareWedge';
import { recordScanTelemetry } from '../../../../src/lib/commander/scanFeedback';
import { SatinPanel, SatinButton } from '../../../../src/components/commander/shared/Satin';
import { busEmit } from '../../../../src/engine/EventBus';
import useDebounce from '../../../../src/hooks/useDebounce';
import { getStaffData, getStaffSession } from '../../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
// Ported from the retired cashier screen (tournament-registration.js, 2026-08-20).
// A cage workstation has a wired printer and wants the paper NOW, not in a queue
// somebody has to walk to. Same template as the queued job, so the two are
// byte-identical.
import {
    buildBuyinReceiptsHtml,
    buildThermalReceiptsForJob,
    autoPrintReceipt,
    formatSeatAssignmentSlip,
    resolveReceiptVerificationUrl,
} from '../../../../src/lib/commander/receiptTemplates';

const PrinterHealthBanner = dynamic(
    () => import('../../../../src/components/commander/print/PrinterHealthBanner'),
    { ssr: false }
);
import { resolveConfiguredReceiptCopies } from '../../../../src/lib/commander/receiptCopyPolicy';
import { extractTabletOps } from '../../../../src/lib/commander/floorAttention';
import PageBar from '../../../../src/components/commander/shared/PageBar';
import InlineStyle from '../../../../src/components/commander/shared/InlineStyle';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import { apiData, asArray, apiError, apiFailed, readJson } from '../../../../src/lib/commander/apiShape';
import { ticketIsLive, ticketSummary } from '../../../../src/lib/commander/ticketScan';
import { BUY_IN_PAYMENT_METHOD_OPTIONS, DEFAULT_PAYMENT_METHOD } from '../../../../src/lib/commander/paymentMethods';

import { ticketNumber, registrationAttempt } from '../../../../src/lib/commander/tournamentTicket';
import {
    estimateAlternateWaitMinutes,
    formatTournamentCurrency,
    evaluateFreerollQualification,
    reconcileSplitTenderSettlement,
    verifyCrossVenueSatelliteVoucher,
} from '../../../../src/lib/commander/tournamentAnalytics';
import { computeLiveLateRegMetrics } from '../../../../src/lib/commander/tournamentOperationsWave3';
import { settlementReceiptFields } from '../../../../src/lib/commander/tournamentBuyInSettlement';
const FloorDesk = dynamic(() => import('../../../../src/components/commander/td/FloorDesk'), { ssr: false });
const TdLeagueContextStrip = dynamic(
    () => import('../../../../src/components/commander/leagues/TdLeagueContextStrip'),
    { ssr: false }
);
const Wave4TdOperationsPanels = dynamic(
    () => import('../../../../src/components/commander/td/Wave4TdOperationsPanels'),
    { ssr: false }
);
const TournamentStakingPanel = dynamic(
    () => import('../../../../src/components/commander/td/TournamentStakingPanel'),
    { ssr: false }
);
const ArenaSatelliteBridgePanel = dynamic(
    () => import('../../../../src/components/commander/td/ArenaSatelliteBridgePanel'),
    { ssr: false }
);
const KioskTournamentPanel = dynamic(
    () => import('../../../../src/components/commander/kiosk/KioskTournamentPanel'),
    { ssr: false }
);

const AUTO_PRINT_STORAGE_KEY = 'commander_td_auto_print_ticket';

const extractErrorMessage = (err, fallback = 'Action Failed. Please Try Again.') =>
    typeof err === 'string' ? err : err?.message || fallback;

function computeLateRegMinutes(blindStructure, currentLevelIdx, remainingSeconds, lateRegLevels) {
    if (!Array.isArray(blindStructure) || blindStructure.length === 0) return null;
    const targetPlayLevels = Math.max(0, Number(lateRegLevels) || 0);
    if (targetPlayLevels <= 0) return 0;
    let playCount = 0;
    let cutoff = blindStructure.length - 1;
    for (let i = 0; i < blindStructure.length; i++) {
        if (!blindStructure[i]?.is_break) {
            playCount += 1;
            if (playCount === targetPlayLevels) {
                cutoff = i;
                break;
            }
        }
    }
    const idx = Number(currentLevelIdx) || 0;
    if (idx > cutoff) return 0;
    let secs = Math.max(0, Number(remainingSeconds) || 0);
    for (let i = idx + 1; i <= cutoff; i++) {
        const row = blindStructure[i];
        secs += ((row?.duration ?? row?.duration_minutes ?? 0) * 60);
    }
    return Math.max(1, Math.ceil(secs / 60));
}

export default function TDRegisterPlayer() {
  const club = useConfirmationClub();
    const router = useRouter();
    useRoomReceiptCopies();
  const [task, setTask] = useState(null);
  const toolSwitches = useTournamentToolSwitches();
  // Tool usage for Tournament Settings (once per device per day while the tool is on).
  useToolShown('late_reg_stack', toolSwitches.isOn('late_reg_stack'));
    const { tournamentId, reentry, member_id: queryMemberId } = router.query;
    useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-register'); }, []);

    const [venueId, setVenueId] = useState(null);
    const [tournament, setTournament] = useState(null);
    const [floorStats, setFloorStats] = useState(null);
    const [floorClock, setFloorClock] = useState(null);
    const [entries, setEntries] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [registering, setRegistering] = useState(false);
    const registrationLock = useRef(false);
    const [printingTicket, setPrintingTicket] = useState(false);
    const [printingSeatTicket, setPrintingSeatTicket] = useState(false);
    const [venueAutoPrintSeatTicket, setVenueAutoPrintSeatTicket] = useState(false);
    const [venueProfileName, setVenueProfileName] = useState('');
    const [venueReceiptLogo, setVenueReceiptLogo] = useState('');
    const [paymentMethod, setPaymentMethod] = useState(DEFAULT_PAYMENT_METHOD);
    const [autoPrintTicket, setAutoPrintTicket] = useState(true);
    const [rushCheckInMode, setRushCheckInMode] = useState(false);
    const [rushQueueCount, setRushQueueCount] = useState(0);
    const rushPendingAutoRegRef = useRef(false);
    const [message, setMessage] = useState(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [searchResults, setSearchResults] = useState([]);
    const [searchLoading, setSearchLoading] = useState(false);
    const [scanningCode, setScanningCode] = useState(false);
    const [cameraScanOpen, setCameraScanOpen] = useState(false);
    const qrVideoRef = useRef(null);
    const qrStreamRef = useRef(null);
    const qrScanTimerRef = useRef(null);
    const hydratedMemberParamRef = useRef(null);
    const [highlightedIndex, setHighlightedIndex] = useState(-1);
    const [selectedPlayer, setSelectedPlayer] = useState(null);
    const [showWalkUpKiosk, setShowWalkUpKiosk] = useState(false);
    const searchInputRef = useRef(null);
    const [reentryName, setReentryName] = useState(null);
    const [reentryNumber, setReentryNumber] = useState(2);
    // The busted entry this re-entry replaces. Sent to the register API as
    // reentry_of so the NEW entry row is linked to it. Without this the API
    // cannot tell a re-entry from a first-time registration, and the two rows
    // for the same player were never connected.
    const [reentryOf, setReentryOf] = useState(null);
    // The register endpoint returns seat_assignment / is_alternate and this
    // screen threw both away, so the TD registered a player and was never told
    // where they were sitting. The cashier screen has always shown it.
    const [lastResult, setLastResult] = useState(null);
    const [crossEventWarning, setCrossEventWarning] = useState(null);
    const [includeDealerBonus, setIncludeDealerBonus] = useState(false);
    const [includeEarlyBirdBonus, setIncludeEarlyBirdBonus] = useState(false);
    const [copiedReceiptLink, setCopiedReceiptLink] = useState(false);
    const [wave4Checkout, setWave4Checkout] = useState(null);
    const debouncedSearchQuery = useDebounce(searchQuery, 300);

    // ── Cash waitlist conversion ──
    // "The 2/5 is not going to run, put them all in the 7 o'clock" used to mean
    // typing every name into the search above. These are the room's waiting
    // cash players; ticking them registers them into this tournament through
    // the same registration path (buy-in, cash drawer, seat draw, receipts).
    const [waitlist, setWaitlist] = useState([]);
    const [waitlistLoading, setWaitlistLoading] = useState(false);
    const [waitlistOpen, setWaitlistOpen] = useState(false);
    const [selectedWaitlist, setSelectedWaitlist] = useState([]);
    const [converting, setConverting] = useState(false);
    const [convertResult, setConvertResult] = useState(null);

    useEffect(() => {
        try {
            const s = getStaffData();
            if (s?.venue_id) setVenueId(s.venue_id);
            const savedAutoPrint = localStorage.getItem(AUTO_PRINT_STORAGE_KEY);
            if (savedAutoPrint === 'false') setAutoPrintTicket(false);
        } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    }, []);

    const toggleAutoPrint = () => {
        setAutoPrintTicket(prev => {
            const next = !prev;
            try { localStorage.setItem(AUTO_PRINT_STORAGE_KEY, String(next)); } catch (_e) { /* storage unavailable */ }
            return next;
        });
    };

    // Load tournament header, late-reg clock/stats, and entries for automatic re-entry detection
    const fetchTournament = useCallback(async (signal) => {
        if (!router.isReady || !tournamentId) return;
        try {
            const res = await commanderFetch(
                `/api/commander/tournaments/${tournamentId}/floor-view?include=tournament,clock,stats,entries`,
                { ...(signal ? { signal } : {}) }
            );
            const json = await readJson(res);
            if (!res.ok || !json?.success) {
                setLoadError(apiError(res, json, 'Tournament Registration'));
                return;
            }
            setLoadError(null);
            if (json.success) {
                const d = apiData(json);
                const loadedEntries = asArray(d.entries);
                setTournament(d.tournament || null);
                setFloorStats(d.stats || null);
                setFloorClock(d.clock || null);
                setEntries(loadedEntries);
                if (reentry && loadedEntries.length > 0) {
                    const prior = loadedEntries.find(e => e.entry_id === reentry);
                    if (prior) {
                        const priorCount = loadedEntries.filter(e =>
                            (prior.user_id && e.user_id === prior.user_id) ||
                            (prior.member_id && e.member_id === prior.member_id) || e.entry_id === prior.entry_id
                        ).length;
                        setReentryName(prior.player_name);
                        setReentryOf(prior.entry_id);
                        setReentryNumber(Math.max(2, priorCount + 1));
                        setSelectedPlayer({
                            id: prior.user_id || null, member_id: prior.member_id || null,
                            player_name: prior.player_name,
                            phone: ''
                        });
                        setSearchQuery('');
                    }
                }
            }
        } catch (err) {
            if (err?.name !== 'AbortError') {
                console.warn(err);
                setLoadError('Could Not Load Tournament Registration');
            }
        }
        finally { if (!signal?.aborted) setLoading(false); }
    }, [router.isReady, tournamentId, reentry]);

    useEffect(() => { const _c = new AbortController(); fetchTournament(_c.signal); return () => _c.abort(); }, [fetchTournament]);

    // Sync default 1-tap Dealer Add-On & Early-Bird checkboxes when tournament settings load
    useEffect(() => {
        if (!tournament?.settings) return;
        const db = tournament.settings.dealer_bonus;
        const eb = tournament.settings.early_bird_bonus;
        setIncludeDealerBonus(Boolean(db?.enabled));
        const curPlayLvl = Math.max(1, Number(floorClock?.display_level ?? floorClock?.current_level ?? 1));
        const ebCutoff = Math.max(1, Number(eb?.cutoff_level) || 1);
        setIncludeEarlyBirdBonus(Boolean(eb?.enabled && curPlayLvl <= ebCutoff));
    }, [tournament?.id, tournament?.settings, floorClock?.display_level, floorClock?.current_level]);

    const alternateWaitEta = useMemo(() => {
        const alternatesCount = Number(floorStats?.players_alternate)
            || entries.filter((e) => e.status === 'alternate').length;
        const eliminatedCount = Number(floorStats?.players_eliminated)
            || entries.filter((e) => e.status === 'eliminated').length;
        const activePlayers = Number(floorStats?.players_remaining)
            || entries.filter((e) => ['seated', 'active'].includes(e.status)).length;
        const startIso = tournament?.actual_start || tournament?.started_at;
        const elapsedMinutes = startIso
            ? Math.max(0, Math.round((Date.now() - Date.parse(startIso)) / 60000))
            : 0;
        return estimateAlternateWaitMinutes({
            alternatesCount,
            eliminatedCount,
            elapsedMinutes,
            activePlayers,
        });
    }, [floorStats, entries, tournament?.actual_start, tournament?.started_at]);

    // Read venue tablet ops auto-print preference (non-blocking)
    useEffect(() => {
        const vid = venueId || tournament?.venue_id;
        if (!vid) return undefined;
        const controller = new AbortController();
        commanderFetch('/api/commander/settings', { signal: controller.signal })
            .then((r) => (r.ok ? readJson(r) : null))
            .then((j) => {
                if (controller.signal.aborted || !j?.success) return;
                const payload = apiData(j);
                setVenueAutoPrintSeatTicket(extractTabletOps(payload)?.auto_print_seat_ticket === true);
                const vName = payload?.venue_profile?.name || payload?.venue_name || '';
                if (vName) setVenueProfileName(vName);
                setVenueReceiptLogo(payload?.club_logo_url || '');
            })
            .catch(() => {});
        return () => controller.abort();
    }, [venueId, tournament?.venue_id]);

    // Player search - mirrors the cashier registration flow
    const executeSearch = useCallback(async (query) => {
        const vid = venueId || tournament?.venue_id;
        if (!query || query.length < 2 || !vid) { setSearchResults([]); return []; }
        setSearchLoading(true);
        try {
            const res = await commanderFetch(`/api/commander/members/search?q=${encodeURIComponent(query)}&venue_id=${vid}&limit=8`);
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setSearchResults([]);
                return [];
            }
            const list = Array.isArray(json?.data) ? json.data : asArray(apiData(json).members);
            setSearchResults(list);
            setHighlightedIndex(-1);
            return list;
        } catch {
            setSearchResults([]);
            return [];
        }
        finally { setSearchLoading(false); }
    }, [venueId, tournament]);

    useEffect(() => {
        if (debouncedSearchQuery && debouncedSearchQuery.length >= 2) {
            executeSearch(debouncedSearchQuery);
        } else {
            setSearchResults([]);
            setHighlightedIndex(-1);
        }
    }, [debouncedSearchQuery, executeSearch]);

    const selectPlayer = useCallback((m) => {
        if (!m) return;
        if (m.is_banned || m.is_suspended || m.is_excluded) {
            const reason = m.is_banned
                ? 'Member Is Banned From This Venue.'
                : m.is_suspended
                    ? 'Member Account Is Suspended.'
                    : 'Member Is Currently Self-Excluded.';
            setMessage({ type: 'error', text: reason });
            return;
        }
        const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim();
        // Always use real Supabase auth user_id (or null for unlinked walk-ins).
        // Never send commander_members.id or synthetic 'wl-...' waitlist IDs as player_id.
        const linkedUserId = m.user_id ?? null;
        const memberId = m._from_waitlist || (m._is_staff && m.id === m._staff_id && !m.member_number) ? null : m.id || null;
        setSelectedPlayer({ id: linkedUserId, member_id: memberId, member_number: m.member_number || null, qr_code: m.qr_code || null, player_name: name, phone: m.phone || '' });
        setSearchQuery('');
        setSearchResults([]);
        setHighlightedIndex(-1);

        // Automatic eliminated-player re-entry detection: if this player already
        // busted out of this event and has no active entry, link reentry_of
        // automatically so the CTA switches to "Process Re-Entry #N".
        const matchingEntries = entries.filter(e =>
            e.status !== 'cancelled' && (
                (linkedUserId && e.user_id && String(e.user_id) === String(linkedUserId)) ||
                (memberId && e.member_id === memberId)
            )
        );
        const hasLiveEntry = matchingEntries.some(e =>
            ['registered', 'seated', 'active', 'bagged', 'alternate'].includes(e.status)
        );
        const eliminatedMatches = matchingEntries.filter(e => e.status === 'eliminated');
        if (!hasLiveEntry && eliminatedMatches.length > 0) {
            const latestBusted = [...eliminatedMatches].sort((a, b) =>
                new Date(b.eliminated_at || b.registered_at || 0) - new Date(a.eliminated_at || a.registered_at || 0)
            )[0];
            setReentryOf(latestBusted.entry_id);
            setReentryName(name);
            setReentryNumber(matchingEntries.length + 1);
        } else if (!reentry) {
            setReentryOf(null);
            setReentryName(null);
            setReentryNumber(2);
        }
    }, [entries, reentry]);

    const clearSelectedPlayer = useCallback(() => {
        setSelectedPlayer(null);
        setReentryName(null);
        setReentryOf(null);
        setReentryNumber(2);
        setTimeout(() => { searchInputRef.current?.focus(); }, 0);
    }, []);

    const qrCameraSessionRef = useRef(0);
    const regMountedRef = useRef(true);
    useEffect(() => {
        regMountedRef.current = true;
        return () => {
            regMountedRef.current = false;
            qrCameraSessionRef.current += 1;
        };
    }, []);

    const stopCameraQrScan = useCallback(() => {
        qrCameraSessionRef.current += 1;
        if (qrScanTimerRef.current) {
            clearTimeout(qrScanTimerRef.current);
            qrScanTimerRef.current = null;
        }
        if (qrStreamRef.current) {
            qrStreamRef.current.getTracks().forEach((t) => t.stop());
            qrStreamRef.current = null;
        }
        if (qrVideoRef.current) {
            qrVideoRef.current.srcObject = null;
        }
        setCameraScanOpen(false);
    }, []);

    useEffect(() => () => stopCameraQrScan(), [stopCameraQrScan]);

    const scanMemberByQr = useCallback(async (rawCode) => {
        const trimmed = String(rawCode || '').trim();
        const vid = venueId || tournament?.venue_id;
        if (trimmed.length < 2 || !vid || scanningCode) return { matched: false, terminal: false };

        setScanningCode(true);
        const expressToken = extractExpressPayToken(trimmed);
        if (expressToken && tournamentId) {
            try {
                const expressMethod = paymentMethod === 'chips' ? 'chips' : 'cash';
                const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/express-redeem`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        venue_id: vid,
                        express_qr_token: expressToken,
                        payment_method: expressMethod,
                    }),
                });
                const json = await readJson(res);
                if (!res.ok || !json?.success) {
                    setMessage({
                        type: 'error',
                        text: extractErrorMessage(json?.error, 'Could Not Redeem Express Pay QR'),
                    });
                    return { matched: false, terminal: true };
                }
                const d = apiData(json);
                const holder = d?.entry?.player_name || d?.reservation?.player_name || 'Player';
                const paidUsd = Number(d?.total_paid_usd ?? 0).toFixed(2);
                setSearchQuery('');
                setSearchResults([]);
                setHighlightedIndex(-1);
                setMessage({
                    type: 'success',
                    text: `Express Pay QR Redeemed - ${holder} Registered ($${paidUsd}).`,
                });
                broadcastChange('tournaments');
                broadcastChange('cashier');
                broadcastChange('tables');
                fetchTournament();
                return { matched: true, terminal: true };
            } catch {
                setMessage({ type: 'error', text: 'Network Error Redeeming Express Pay QR' });
                return { matched: false, terminal: true };
            } finally {
                setScanningCode(false);
            }
        }
        const satToken = extractSatelliteVoucherToken(trimmed);
        if (satToken && tournamentId) {
            try {
                const res = await commanderFetch('/api/commander/tournaments/satellite-voucher', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        token: satToken,
                        venue_id: vid,
                        target_tournament_id: String(tournamentId),
                        ...(selectedPlayer?.id ? { player_id: selectedPlayer.id } : {}),
                        ...(selectedPlayer?.member_id ? { member_id: selectedPlayer.member_id } : {}),
                        ...(selectedPlayer?.player_name ? { player_name: selectedPlayer.player_name } : {}),
                    }),
                });
                const json = await readJson(res);
                if (!res.ok || !json?.success) {
                    setMessage({
                        type: 'error',
                        text: extractErrorMessage(json?.error, 'Could Not Redeem Satellite Voucher'),
                    });
                    return { matched: false, terminal: true };
                }
                const d = apiData(json);
                const holder = d?.entry?.player_name || d?.ticket?.player_name || 'Player';
                const vCode = d?.ticket?.voucher_code || satToken.slice(0, 12);
                setSearchQuery('');
                setSearchResults([]);
                setHighlightedIndex(-1);
                setMessage({
                    type: 'success',
                    text: `Satellite Voucher ${vCode} Redeemed - ${holder} Registered.`,
                });
                broadcastChange('tournaments');
                broadcastChange('tables');
                fetchTournament();
                return { matched: true, terminal: true };
            } catch {
                setMessage({ type: 'error', text: 'Network Error Redeeming Satellite Voucher' });
                return { matched: false, terminal: true };
            } finally {
                setScanningCode(false);
            }
        }
        // A player's online pre-registration check-in code (src/lib/commander/checkinCode.js).
        if (/^pc1\./i.test(trimmed)) {
            try {
                const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/checkin-lookup`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ code: trimmed }),
                });
                const json = await readJson(res);
                if (!res.ok || !json?.success) {
                    setMessage({ type: 'error', text: extractErrorMessage(json?.error, 'Could Not Look Up That Check-In Code') });
                    return { matched: false, terminal: true };
                }
                const found = apiData(json) || {};
                const name = found.player_name || 'Player';
                if (found.paid) {
                    const seat = found.table_number != null && found.seat_number != null ? ` Table ${found.table_number}, Seat ${found.seat_number}.` : '';
                    setMessage({ type: 'success', text: `${name} Has Already Paid.${seat}` });
                    return { matched: true, terminal: true };
                }
                setSelectedPlayer({ id: found.player_id || null, member_id: null, member_number: null, qr_code: null, player_name: name, phone: found.player_phone || '', checkin_entry_id: found.entry_id });
                setSearchQuery('');
                setSearchResults([]);
                setHighlightedIndex(-1);
                setMessage({ type: 'success', text: `Online Pre-Registration Found For ${name}. Take The Buy-In To Confirm Their Seat.` });
                return { matched: true, terminal: true };
            } catch {
                setMessage({ type: 'error', text: 'Could Not Look Up That Check-In Code' });
                return { matched: false, terminal: true };
            } finally {
                setScanningCode(false);
            }
        }
        try {
            const scanRes = await commanderFetch('/api/commander/members/scan', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ qr_code: trimmed, venue_id: vid, record_visit: false, accept_ticket: true })
            });
            const scanJson = await readJson(scanRes);
            if (scanRes.ok && scanJson?.success) {
                const { member, ticket } = apiData(scanJson);
                // A receipt for this event never starts a second buy-in for someone still in.
                const sameEvent = ticket && String(ticket.tournament_id) === String(tournamentId);
                if (ticket && ((sameEvent && ticketIsLive(ticket)) || !member)) {
                    const live = sameEvent && ticketIsLive(ticket);
                    setMessage({ type: live ? 'success' : 'error', text: live
                        ? `${ticketSummary(ticket)}. Already Registered.`
                        : `${ticket.player_name} Has No Player Card On File. Search By Name To Register Them.` });
                    return { matched: live, terminal: true };
                }
                if (member) {
                    selectPlayer(member);
                    return { matched: true, terminal: true };
                }
            } else if (scanRes.status !== 404) {
                setMessage({
                    type: 'error',
                    text: extractErrorMessage(scanJson?.error, 'Member Is Restricted From Registration.')
                });
                return { matched: false, terminal: true };
            }
            return { matched: false, terminal: false };
        } catch {
            setMessage({ type: 'error', text: 'Could Not Verify Member Card' });
            return { matched: false, terminal: true };
        } finally {
            setScanningCode(false);
        }
    }, [venueId, tournament?.venue_id, scanningCode, selectPlayer, tournamentId]);

    const startCameraQrScan = async () => {
        if (cameraScanOpen) {
            stopCameraQrScan();
            return;
        }
        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
            setMessage({ type: 'error', text: 'Camera Access Unavailable On This Device.' });
            return;
        }
        const sessionId = ++qrCameraSessionRef.current;
        setCameraScanOpen(true);
        try {
            let stream;
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } },
                });
            } catch {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
                });
            }
            if (!regMountedRef.current || qrCameraSessionRef.current !== sessionId) {
                stream.getTracks().forEach((t) => t.stop());
                return;
            }
            const [{ ensureQrFallbackInstalled }, { decodeQrFromSource }] = await Promise.all([
                import('../../../../src/lib/commander/registerQrFallback'),
                import('../../../../src/lib/commander/qrDecode'),
            ]);
            if (!regMountedRef.current || qrCameraSessionRef.current !== sessionId) {
                stream.getTracks().forEach((t) => t.stop());
                return;
            }
            qrStreamRef.current = stream;
            if (qrVideoRef.current) {
                qrVideoRef.current.srcObject = stream;
                await qrVideoRef.current.play().catch(() => {});
            }
            ensureQrFallbackInstalled();
            const tick = async () => {
                if (!qrStreamRef.current || !regMountedRef.current || qrCameraSessionRef.current !== sessionId) return;
                if (qrVideoRef.current && qrVideoRef.current.srcObject !== qrStreamRef.current) {
                    qrVideoRef.current.srcObject = qrStreamRef.current;
                    qrVideoRef.current.play().catch(() => {});
                }
                if (qrVideoRef.current && qrVideoRef.current.readyState >= 2) {
                    try {
                        const decoded = await decodeQrFromSource(qrVideoRef.current);
                        if (!qrStreamRef.current || !regMountedRef.current || qrCameraSessionRef.current !== sessionId) return;
                        if (decoded?.ok && decoded.value) {
                            stopCameraQrScan();
                            const outcome = await scanMemberByQr(decoded.value);
                            if (!outcome.matched && !outcome.terminal) {
                                setMessage({ type: 'error', text: 'Member Card Not Found At This Club.' });
                            }
                            return;
                        }
                    } catch { /* keep scanning */ }
                }
                if (qrStreamRef.current && regMountedRef.current && qrCameraSessionRef.current === sessionId) {
                    qrScanTimerRef.current = setTimeout(tick, 180);
                }
            };
            qrScanTimerRef.current = setTimeout(tick, 180);
        } catch {
            if (qrCameraSessionRef.current === sessionId) {
                stopCameraQrScan();
                setMessage({ type: 'error', text: 'Camera Access Denied. Use USB Scanner Or Search Below.' });
            }
        }
    };

    // Hydrate pre-selected ?member_id= from Cashier / Members handoff
    useEffect(() => {
        const vid = venueId || tournament?.venue_id;
        if (!queryMemberId || !vid || hydratedMemberParamRef.current === String(queryMemberId)) return;
        hydratedMemberParamRef.current = String(queryMemberId);
        commanderFetch(`/api/commander/members/${encodeURIComponent(queryMemberId)}?venue_id=${encodeURIComponent(vid)}`)
            .then((r) => readJson(r).then((j) => ({ ok: r.ok, j })))
            .then(({ ok, j }) => {
                if (!ok || !j?.success) return;
                const d = apiData(j);
                const m = d.member || d;
                if (m && m.id) selectPlayer(m);
            })
            .catch(() => {});
    }, [queryMemberId, venueId, tournament?.venue_id, selectPlayer]);

    // Hydrate pre-selected ?voucher= from Scan HUD / Promotion / Satellite handoff
    const hydratedVoucherRef = useRef('');
    useEffect(() => {
        const vid = venueId || tournament?.venue_id;
        const qVoucher = typeof router.query?.voucher === 'string' ? router.query.voucher.trim() : '';
        if (!qVoucher || !vid || !tournamentId || hydratedVoucherRef.current === qVoucher) return;
        hydratedVoucherRef.current = qVoucher;
        scanMemberByQr(qVoucher);
    }, [router.query?.voucher, venueId, tournament?.venue_id, tournamentId, scanMemberByQr]);

    // Global scan-anywhere hardware wedge listener on Tournament Registration
    const lastAutoSearchQrRef = useRef('');
    useEffect(() => {
        const vid = venueId || tournament?.venue_id;
        if (!vid || scanningCode) return undefined;
        const trimmed = searchQuery.trim();
        if (!trimmed) {
            lastAutoSearchQrRef.current = '';
            return undefined;
        }
        if (trimmed === lastAutoSearchQrRef.current) return undefined;
        const parsed = classifyHardwareScan(trimmed);
        const isPreRegToken = /^pc1\./i.test(trimmed);
        if (
            !isPreRegToken
            && ((parsed.kind !== 'member_card' && parsed.kind !== 'satellite_voucher' && parsed.kind !== 'express_pay_qr') || !parsed.code)
        ) return undefined;
        const scanTarget = isPreRegToken ? trimmed : (parsed.token || parsed.code);
        const t = setTimeout(() => {
            lastAutoSearchQrRef.current = trimmed;
            scanMemberByQr(scanTarget).then((outcome) => {
                if (!outcome.matched && !outcome.terminal) {
                    setMessage({ type: 'error', text: 'Member Card Not Found At This Club.' });
                }
            });
        }, 260);
        return () => clearTimeout(t);
    }, [searchQuery, venueId, tournament?.venue_id, scanningCode, scanMemberByQr]);

    useEffect(() => {
        const vid = venueId || tournament?.venue_id;
        if (!vid) return undefined;
        const onHardwareScan = (event) => {
            if (event?.defaultPrevented) return;
            const parsed = event?.detail;
            if (!parsed) return;
            if (isExpressPayScan(parsed)) {
                const exprTok = parsed.token || parsed.code || parsed.raw;
                if (!exprTok) return;
                event.preventDefault();
                scanMemberByQr(exprTok);
                return;
            }
            if (isSatelliteVoucherScan(parsed)) {
                const vTok = parsed.token || parsed.code || parsed.raw;
                if (!vTok) return;
                event.preventDefault();
                scanMemberByQr(vTok);
                return;
            }
            const rawCode = String(parsed.code || parsed.raw || '').trim();
            const isPreRegToken = /^pc1\./i.test(rawCode);
            if (!isPreRegToken && parsed.kind !== 'member_card' && parsed.kind !== 'barcode_id') return;
            const code = rawCode;
            if (!code || /^STAFF-/i.test(code)) return;
            event.preventDefault();
            if (rushCheckInMode) {
                rushPendingAutoRegRef.current = true;
            }
            scanMemberByQr(code).then((outcome) => {
                if (!outcome.matched && !outcome.terminal) {
                    rushPendingAutoRegRef.current = false;
                    setMessage({ type: 'error', text: 'Member Card Not Found At This Club.' });
                }
            });
        };
        window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
        return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    }, [venueId, tournament?.venue_id, scanMemberByQr, rushCheckInMode]);

    // Rapid-Fire Tournament Rush Check-In auto-submit when a hardware scan selects an eligible player
    useEffect(() => {
        if (!rushCheckInMode || !rushPendingAutoRegRef.current || !selectedPlayer || registering) return;
        rushPendingAutoRegRef.current = false;
        setRushQueueCount((c) => c + 1);
        recordScanTelemetry({
            venueId: venueId || tournament?.venue_id,
            eventType: 'td_rush_checkin',
            message: `Rush Check-In Auto-Registered ${selectedPlayer.player_name || 'Player'}`,
            memberId: selectedPlayer.member_id || null,
        });
        registerPlayerRef.current?.();
    }, [rushCheckInMode, selectedPlayer, registering]);

    // Rapid keyboard & USB barcode/QR scanner lookup on Enter
    const handleSearchKeyDown = async (e) => {
        if (e.key === 'ArrowDown' && searchResults.length > 0) {
            e.preventDefault();
            setHighlightedIndex(prev => (prev + 1) % searchResults.length);
            return;
        }
        if (e.key === 'ArrowUp' && searchResults.length > 0) {
            e.preventDefault();
            setHighlightedIndex(prev => prev < 0 ? searchResults.length - 1 : (prev - 1 + searchResults.length) % searchResults.length);
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            setSearchQuery('');
            setSearchResults([]);
            setHighlightedIndex(-1);
            return;
        }
        if (e.key !== 'Enter') return;
        e.preventDefault();

        if (searchResults.length > 0 && highlightedIndex >= 0) {
            const target = searchResults[highlightedIndex];
            if (target) selectPlayer(target);
            return;
        }

        const trimmed = (e.currentTarget?.value ?? searchQuery).trim();
        const vid = venueId || tournament?.venue_id;
        if (trimmed.length < 2 || !vid || scanningCode) return;

        // Attempt direct member card / QR / barcode scan lookup first
        const outcome = await scanMemberByQr(trimmed);
        if (outcome.terminal) return;

        // Fall back to immediate name/phone search if Enter was pressed before debounce settled
        await executeSearch(trimmed);
    };

    const buildBuyinReceiptList = ({
        playerName,
        playerId,
        memberNumber,
        tableNumber,
        seatNumber,
        entryId,
        isAlternate = false,
        alternateNumber = '',
        buyinMethod = '',
        registeredAt,
        seatTicket = '',
        settlement = null,
    }) => {
        const copies = resolveConfiguredReceiptCopies('tournament');

        let staff = {};
        try { staff = getStaffData() || {}; } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
        let venue = {};
        try { venue = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {}; }
        catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
        const receiptNum = ticketNumber(entryId);
        const timestamp = registeredAt || new Date().toISOString();

        return copies.map(copyLabel => ({
            copyLabel,
            venue_name: venueProfileName || staff.venue_name || venue.name || '',
            venue_logo_url: venueReceiptLogo || venue.logo_url || staff.venue_logo_url || '',
            venue_city: staff.venue_city || venue.city || '',
            venue_state: staff.venue_state || venue.state || '',
            tournament_name: tournament?.name || 'Tournament',
            flight_name: tournament?.flight_label || tournament?.flight_name || '',
            scheduled_start: tournament?.scheduled_start || null,
            player_name: playerName,
            player_id: memberNumber || playerId || '',
            member_number: memberNumber || '',
            buyin_amount: tournament?.buyin_amount || 0,
            buyin_fee: tournament?.buyin_fee || 0,
            dealer_addon: tournament?.dealer_addon || tournament?.staff_bonus || 0,
            buyin_method: String(buyinMethod || paymentMethod || '').toUpperCase(),
            // A discount, a voucher, a split payment or a dealer bonus: what the server filed.
            ...(settlement ? settlementReceiptFields(settlement) : {}),
            starting_chips: tournament?.starting_chips,
            table_number: tableNumber || '',
            seat_number: seatNumber || '',
            is_alternate: Boolean(isAlternate),
            alternate_number: alternateNumber || '',
            entry_number: receiptNum,
            staff_name: staff.name || staff.display_name || '',
            receipt_num: receiptNum,
            seat_ticket: seatTicket || '',
            timestamp
        }));
    };

    const queueBuyinReceipt = async ({ playerName, receipts }) => {
        if (receipts.length === 0) return false;

        try {
            const res = await commanderFetch('/api/commander/print-jobs', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    job_type: 'buyin',
                    tournament_id: tournamentId,
                    receipts,
                    title: `Buy-In Receipt, ${playerName}`,
                    source: 'td_register'
                })
            });
            const json = await readJson(res);
            if (!res.ok || !json?.success) {
                console.warn('[td/register] print job failed:', extractErrorMessage(json?.error, 'Unknown Error'));
                return false;
            }
            return true;
        } catch (err) {
            console.warn('[td/register] print job failed:', err?.message || err);
            return false;
        }
    };

    /**
     * Auto-print all enabled buy-in receipt copies immediately.
     * Routes to paired Star TSP100III / USB / Serial thermal printer first
     * (zero clicks, zero dialog), then falls back to a single combined 80mm
     * hidden-iframe auto-print document (never popup-blocked after async fetch).
     */
    const printBuyinReceiptsHere = async (result, { fallbackToQueue = false, isReprint = false } = {}) => {
        if (!result) return { printed: false, method: 'none' };
        const receipts = isReprint
            ? result.receipts.map((receipt) => ({ ...receipt, isReprint: true }))
            : result.receipts;
        if (receipts.length === 0) {
            setMessage({ type: 'error', text: 'No Receipt Copies Are Enabled For This Tournament.' });
            return { printed: false, method: 'none' };
        }

        const html = buildBuyinReceiptsHtml(receipts, {
            title: `Buy-In Receipt, ${result.playerName || 'Player'}`,
            copies: ['PLAYER COPY'],
        });
        const thermalReceipts = buildThermalReceiptsForJob({
            job_type: 'buyin',
            payload: { receipts },
        });
        const res = await autoPrintReceipt({
            html,
            thermalReceipts,
            title: `Buy-In Receipt, ${result.playerName || 'Player'}`,
            role: 'tournament',
            receiptKind: 'buyin',
            disableDualCopy: true,
            isReprint,
            playerName: result.playerName || '',
            dedupeKey: result.entryId ? `buyin:${result.entryId}` : '',
        });
        if (res.method === 'review') {
            setMessage({ type: 'error', text: res.error });
            return res;
        }
        if (!res.printed && fallbackToQueue) {
            const queued = await queueBuyinReceipt({ playerName: result.playerName, receipts });
            return { printed: queued, method: queued ? 'queued' : 'none' };
        }
        if (!res.printed) {
            setMessage({ type: 'error', text: 'Could Not Auto-Print Receipt. Check Printer Connection Or Use Print Station.' });
        }
        return res;
    };

    const printSeatTicketHere = async (result, { silent = false } = {}) => {
        if (!result || !result.tableNumber || !result.seatNumber) return { printed: false, method: 'none' };
        setPrintingSeatTicket(true);
        try {
            let staff = {};
            try { staff = getStaffData() || {}; } catch { /* ignore */ }
            let venue = {};
            try { venue = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {}; } catch { /* ignore */ }
            const slip = formatSeatAssignmentSlip({
                venueName: venueProfileName || staff.venue_name || venue.name || 'Poker Room',
                venueLogoUrl: venueReceiptLogo || venue.logo_url || staff.venue_logo_url,
                tournamentName: tournament?.name || 'Tournament',
                playerName: result.playerName || 'Player',
                tableNumber: result.tableNumber,
                seatNumber: result.seatNumber,
                startingChips: result.startingChips ?? tournament?.starting_chips ?? null,
                buyinAmount: result.buyinAmount ?? ((Number(tournament?.buyin_amount) || 0) + (Number(tournament?.buyin_fee) || 0)),
                qrCode: result.qrCode || result.memberNumber || '',
                seatTicket: result.seatTicket || '',
                registeredAt: result.registeredAt || new Date().toISOString(),
            });
            const printRes = await autoPrintReceipt({
                ...slip,
                role: 'tournament',
                receiptKind: 'seat_ticket',
                playerName: result.playerName || '',
            });
            if (printRes?.printed) {
                setLastResult(prev => (prev ? { ...prev, seatTicketPrinted: true } : prev));
                if (!silent) {
                    setMessage({ type: 'success', text: `Seat Ticket Printed For Table ${result.tableNumber}, Seat ${result.seatNumber}.` });
                }
            } else if (!silent) {
                setMessage({ type: 'error', text: 'Could Not Print Seat Ticket. Check Printer Connection.' });
            }
            return printRes;
        } catch {
            if (!silent) {
                setMessage({ type: 'error', text: 'Could Not Print Seat Ticket. Check Printer Connection.' });
            }
            return { printed: false, method: 'none' };
        } finally {
            setPrintingSeatTicket(false);
        }
    };

    const registerPlayer = async () => {
        if (!club.current()) return setMessage({ type: 'error', text: CLUB_CHANGED });
        if (!selectedPlayer) { setMessage({ type: 'error', text: 'Select A Player First' }); return; }
        if (wave4Checkout?.qualification && wave4Checkout.qualification.qualified === false && tournament?.settings?.freeroll_qualification?.strict_qualification_only) {
            setMessage({
                type: 'error',
                text: wave4Checkout.qualification.reason || 'Player Does Not Meet Freeroll Cash-Hours Qualification.',
            });
            return;
        }
        if (wave4Checkout?.splitEnabled && !wave4Checkout.splitBalanced) {
            setMessage({
                type: 'error',
                text: 'Split-Tender Breakdown Must Equal The Exact Buy-In Total Before Registering.',
            });
            return;
        }
        if (wave4Checkout?.voucherCode && !wave4Checkout.voucherValid) {
            setMessage({
                type: 'error',
                text: 'Cross-Venue Satellite Voucher Code Failed Signature Verification.',
            });
            return;
        }
        if (registrationLock.current) return;
        registrationLock.current = true;
        setRegistering(true);
        try {
            const identity = selectedPlayer.member_id || selectedPlayer.id || selectedPlayer.player_name.trim().toLowerCase();
            const attempt = await registrationAttempt(tournamentId, identity, reentryOf);
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    registration_id: attempt.id,
                    player_id: selectedPlayer.id || null,
                    player_name: selectedPlayer.player_name,
                    // 2026-12-07 QA sweep: without these the server-side member
                    // and phone self-exclusion check never ran for a TD
                    // registration, and the entry lost the member's phone.
                    ...(selectedPlayer.member_id ? { member_id: selectedPlayer.member_id } : {}),
                    ...(selectedPlayer.phone ? { player_phone: selectedPlayer.phone } : {}),
                    payment_method: paymentMethod,
                    ...(tournament?.settings?.dealer_bonus?.enabled ? { dealer_bonus_paid: Boolean(includeDealerBonus) } : {}),
                    ...(tournament?.settings?.early_bird_bonus?.enabled ? { early_bird_applied: Boolean(includeEarlyBirdBonus) } : {}),
                    // Only sent on a real re-entry. The API validates that the
                    // original entry belongs to this player and is eliminated,
                    // then creates a NEW entry and leaves the busted one (and
                    // its finish position and payout) untouched.
                    ...(reentryOf ? { is_reentry: true, reentry_of: reentryOf } : {}),
                    ...(wave4Checkout?.splitEnabled && Array.isArray(wave4Checkout.splitTenders)
                        ? { split_tenders: wave4Checkout.splitTenders }
                        : {}),
                    ...(wave4Checkout?.voucherCode
                        ? { voucher_code: wave4Checkout.voucherCode }
                        : {}),
                    ...(wave4Checkout?.crossVenueVoucher
                        ? { cross_venue_voucher: wave4Checkout.crossVenueVoucher }
                        : {}),
                })
            });
            const json = await readJson(res);
            if (!res.ok || !json?.success) {
                const errMsg = extractErrorMessage(json?.error, 'Registration Failed');
                setMessage({ type: 'error', text: errMsg });
                if (selectedPlayer.checkin_entry_id) await fetchTournament();
                return;
            }

            attempt.acknowledge();
            const playerName = selectedPlayer.player_name;
            const playerId = selectedPlayer.id;
            const resData = apiData(json);
            const crossWarn = resData.cross_event_warning || json?.cross_event_warning || null;
            setCrossEventWarning(crossWarn);
            const entry = resData.entry || {};
            const seat = resData.seat_assignment || null;
            const isAlternate = !!resData.is_alternate;
            const tableNumber = seat?.table_number ?? entry.table_number ?? '';
            const seatNumber = seat?.seat_number ?? entry.seat_number ?? '';
            const buyin = tournament?.buyin_amount || 0;

            const isPendingVerify = Boolean(tableNumber && seatNumber && entry.status !== 'active' && !entry.metadata?.verified_at);
            const alternateNumber = entry.queue_position ?? resData.alternate_number ?? '';
            const memberNumber = selectedPlayer.member_number || '';
            const nextResult = {
                playerName,
                playerId,
                memberNumber: memberNumber || null,
                qrCode: selectedPlayer.qr_code || selectedPlayer.member_number || '',
                seatTicket: resData.seat_ticket || '',
                startingChips: entry.current_chips ?? tournament?.starting_chips ?? null,
                buyinAmount: resData.buyin_settlement?.due ?? ((Number(tournament?.buyin_amount) || 0) + (Number(tournament?.buyin_fee) || 0)),
                settlement: resData.buyin_settlement || null,
                buyinMethod: paymentMethod,
                registeredAt: entry.registered_at || new Date().toISOString(),
                isAlternate,
                alternateNumber,
                tableNumber,
                seatNumber,
                entryId: entry.id,
                reentry: !!reentryOf,
                pendingVerification: isPendingVerify,
                printed: false,
                seatTicketPrinted: false,
            };

            nextResult.receipts = buildBuyinReceiptList(nextResult);
            setLastResult(nextResult);
            setMessage({
                type: 'success',
                text: isAlternate
                    ? `${playerName} Added To The Alternates List. Field Is Full.`
                    : tableNumber && seatNumber
                        ? `${playerName} ${reentryOf ? 'Re-Entered' : 'Registered'} - Auto-Added To Table ${tableNumber}, Seat ${seatNumber} - Awaiting Dealer Verification`
                        : `${playerName} ${reentryOf ? 'Re-Entered' : 'Registered'}${buyin > 0 ? `, $${buyin.toLocaleString()} Buy-In` : ''}`
            });

            let buyinPrintRes = null;
            if (autoPrintTicket) {
                buyinPrintRes = await printBuyinReceiptsHere(nextResult, { fallbackToQueue: true });
                setLastResult(prev => (prev ? { ...prev, printed: !!buyinPrintRes?.printed, printMethod: buyinPrintRes?.method || 'none' } : prev));
            }

            const shouldAutoPrintSeatSlip = Boolean(
                autoPrintTicket && tableNumber && seatNumber && (
                    venueAutoPrintSeatTicket
                    || resData?.auto_print_seat_ticket === true
                    || extractTabletOps(resData)?.auto_print_seat_ticket === true
                )
            );
            // Only dispatch a sequential seat slip when Auto-Print is ON and the
            // buy-in receipt did not already trigger a browser iframe window.print()
            // dialog (avoids concurrent dual window.print() race conditions).
            if (shouldAutoPrintSeatSlip && buyinPrintRes?.method !== 'browser') {
                await printSeatTicketHere(nextResult, { silent: true }).catch(() => {});
            }

            await fetchTournament();
            broadcastChange('tournaments');
            broadcastChange('tables');
            try { busEmit.celebration('confetti'); } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
            setSelectedPlayer(null);
            setReentryName(null);
            setReentryOf(null);
            setReentryNumber(2);
            setTimeout(() => { searchInputRef.current?.focus(); }, 0);
        } catch (err) {
            console.warn('Registration error:', err);
            setMessage({ type: 'error', text: 'Response Unavailable. Retry The Same Registration Or Verify The Ticket And Cage Payment.' });
            if (selectedPlayer?.checkin_entry_id) await fetchTournament();
        } finally {
            registrationLock.current = false;
            setRegistering(false);
        }
    };

    const handleQueueTicketAgain = async () => {
        if (!lastResult || printingTicket || lastResult.printMethod === 'review') return;
        setPrintingTicket(true);
        try {
            const receipts = lastResult.receipts.map((receipt) => ({
                ...receipt,
                isReprint: lastResult.printed,
            }));
            const ok = await queueBuyinReceipt({ playerName: lastResult.playerName, receipts });
            setLastResult(prev => (prev ? { ...prev, printed: !!ok } : prev));
            setMessage({
                type: ok ? 'success' : 'error',
                text: ok ? 'Thermal Buy-In And Seat Ticket Queued.' : 'Could Not Queue Thermal Ticket.'
            });
        } finally {
            setPrintingTicket(false);
        }
    };

    const handlePrintReceiptsHere = async () => {
        if (!lastResult || printingTicket || lastResult.printMethod === 'review') return;
        setPrintingTicket(true);
        try {
            const result = await printBuyinReceiptsHere(lastResult, { isReprint: lastResult.printed });
            if (result.printed || result.method === 'review') {
                setLastResult((prev) => prev?.entryId === lastResult.entryId
                    ? { ...prev, printed: result.printed, printMethod: result.method }
                    : prev);
            }
        } finally {
            setPrintingTicket(false);
        }
    };

    // ── Waitlist: load, select, convert ──
    const fetchWaitlist = useCallback(async () => {
        const vid = venueId || tournament?.venue_id;
        if (!vid) return;
        setWaitlistLoading(true);
        try {
            const res = await commanderFetch(`/api/commander/waitlist?venue_id=${vid}`);
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setWaitlist([]);
                return;
            }
            const list = Array.isArray(json?.data) ? json.data : asArray(apiData(json).waitlist);
            setWaitlist(list);
        } catch (err) {
            console.warn('[td/register] waitlist load failed:', err?.message || err);
            setWaitlist([]);
        } finally { setWaitlistLoading(false); }
    }, [venueId, tournament]);

    const toggleWaitlistOpen = () => {
        const next = !waitlistOpen;
        setWaitlistOpen(next);
        if (next && waitlist.length === 0) fetchWaitlist();
    };

    const toggleWaitlistRow = (id) => {
        setSelectedWaitlist(prev => (prev.includes(id) ? prev.filter(v => v !== id) : [...prev, id]));
    };

    const convertWaitlist = async () => {
        if (!club.current()) return setMessage({ type: 'error', text: CLUB_CHANGED });
        if (selectedWaitlist.length === 0) return;
        setConverting(true);
        setConvertResult(null);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/convert-waitlist`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    waitlist_ids: selectedWaitlist,
                    payment_method: paymentMethod
                })
            });
            const json = await readJson(res);
            if (!res.ok || !json?.success) {
                setMessage({ type: 'error', text: extractErrorMessage(json?.error, 'Waitlist Conversion Failed') });
                return;
            }
            const resData = apiData(json);
            setConvertResult(resData);
            setMessage({ type: 'success', text: resData.message || 'Waitlist Converted.' });
            if (autoPrintTicket && Array.isArray(resData.converted) && resData.converted.length > 0) {
                const allReceipts = resData.converted.flatMap((c) => buildBuyinReceiptList({
                    playerName: c.player_name || 'Player',
                    playerId: c.player_id || '',
                    tableNumber: c.table_number || '',
                    seatNumber: c.seat_number || '',
                    entryId: c.entry_id || c.id || '',
                    seatTicket: c.seat_ticket || '',
                }));
                if (allReceipts.length > 0) {
                    const html = buildBuyinReceiptsHtml(allReceipts, {
                        title: `Buy-In Receipts (${resData.converted.length})`,
                        copies: ['PLAYER COPY'],
                    });
                    const thermalReceipts = buildThermalReceiptsForJob({
                        job_type: 'buyin',
                        payload: { receipts: allReceipts },
                    });
                    await autoPrintReceipt({
                        html,
                        thermalReceipts,
                        title: `Buy-In Receipts (${resData.converted.length})`,
                        role: 'tournament',
                        receiptKind: 'buyin',
                        disableDualCopy: true,
                    });
                }
            }
            setSelectedWaitlist([]);
            await fetchTournament();
            broadcastChange('tournaments');
            broadcastChange('tables');
            await fetchWaitlist();
        } catch (err) {
            console.warn('[td/register] conversion failed:', err?.message || err);
            setMessage({ type: 'error', text: 'Network Error. Try Again.' });
        } finally { setConverting(false); }
    };

    useEffect(() => {
        if (message) { const t = setTimeout(() => setMessage(null), 5000); return () => clearTimeout(t); }
    }, [message]);

    // Rapid keyboard registration: when a player is selected, Enter submits and Escape clears
    const registerPlayerRef = useRef(null);
    registerPlayerRef.current = registerPlayer;
    useEffect(() => {
        if (!selectedPlayer) return undefined;
        const onKeyDown = (e) => {
            if (registering || converting || isHardwareWedgeBurstActive()) return;
            const tag = (e.target?.tagName || '').toLowerCase();
            if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
            if (e.key === 'Escape') {
                e.preventDefault();
                clearSelectedPlayer();
            } else if (e.key === 'Enter' && !['completed', 'cancelled'].includes(tournament?.status)) {
                e.preventDefault();
                registerPlayerRef.current?.();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [selectedPlayer, registering, converting, clearSelectedPlayer, tournament?.status]);

    if (loading) {
        return (
            <CommanderLayout title="Commander - Register Player" backHref={`/commander/td/${tournamentId}`}>
                <div style={{ minHeight: '50vh', background: '#040D18', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Loader2 size={32} color="#F2F7FF" style={{ animation: 'spin 1s linear infinite' }} />
                </div>
            </CommanderLayout>
        );
    }

    if (loadError && !tournament) {
        return (
            <CommanderLayout title="Commander - Register Player" backHref={`/commander/td/${tournamentId}`}>
                <SEOHead title="Commander - Register Player" description="Club Commander Poker Room Management Tool." noindex={true} />
                <div style={{ minHeight: '50vh', background: '#040D18', padding: '16px' }}>
                    <PageBar
                        title="Add Player"
                        summary="Register A Player Into This Tournament."
                        status="Tournament"
                        style={{ marginBottom: 12 }}
                    />
                    <LoadError message={loadError} onRetry={() => { setLoading(true); fetchTournament(); }} />
                </div>
            </CommanderLayout>
        );
    }

    const lateRegMins = floorStats?.late_reg_open
        ? computeLateRegMinutes(
            tournament?.blind_structure,
            floorClock?.current_level ?? 0,
            floorClock?.clock_state?.remaining_seconds ?? 0,
            tournament?.late_registration_levels
        )
        : null;
    const lateRegCloseAt = lateRegMins != null && lateRegMins > 0
        ? new Date(Date.now() + lateRegMins * 60 * 1000)
        : null;
    const liveLateReg = computeLiveLateRegMetrics({
        startingChips: Number(tournament?.starting_chips) || 0,
        currentBigBlind: Number(floorClock?.current_blinds?.big_blind ?? floorClock?.big_blind) || 0,
        blindStructure: Array.isArray(tournament?.blind_structure) ? tournament.blind_structure : [],
        currentLevelIndex: Number(floorClock?.current_level) || 0,
        secondsRemainingInLevel: Number(floorClock?.clock_state?.remaining_seconds) || 0,
        lateRegLevels: Number(tournament?.late_registration_levels) || 0,
        lowStackBbThreshold: Number(tournament?.settings?.low_stack_bb_warning) || 10,
    });
    const exactLateRegCutoffClock = liveLateReg.estimatedLateRegCloseIso
        ? new Date(liveLateReg.estimatedLateRegCloseIso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
        : (lateRegCloseAt ? lateRegCloseAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null);
    const isTournamentEnded = ['completed', 'cancelled'].includes(tournament?.status);
    const isLateRegClosed = !isTournamentEnded &&
        ['running', 'paused', 'final_table', 'hand_for_hand'].includes(tournament?.status) &&
        tournament?.late_registration_levels != null &&
        Number(tournament.late_registration_levels) > 0 &&
        !floorStats?.late_reg_open;

    const registrationClosed = isTournamentEnded || isLateRegClosed || !!loadError || !tournament ||
        !['scheduled','registration','registering','running','paused'].includes(tournament?.status) ||
        (['running','paused'].includes(tournament?.status) && Number(tournament.late_registration_levels) === 0 && tournament.late_registration_levels != null);
    return (
        <CommanderLayout title="Commander - Register Player"  backHref={`/commander/td/${tournamentId}`}>
            <SEOHead title="Commander - Register Player" description="Club Commander Poker Room Management Tool." noindex={true} />
            <div className={styles.root}>
                <DirectorNav id={tournamentId} active="register" />
                {/* Header */}
                <PageBar
                    title={reentryName ? 'Re-Entry' : 'Add Player'}
                    summary="Register A Player Into This Tournament. Search For The Player, Scan A Member Card, Take The Buy In, And The Seat Draw Gives Them A Table And Seat. A Re-Entry Starts From The Player's Earlier Entry."
                    status={tournament?.name || 'Tournament'}
                >
                    <SatinButton className="ml-auto" disabled={!tournament || registering} onClick={() => setTask({mode:'print'})}>
                        <Printer size={16}/>Print Receipt
                    </SatinButton>
                </PageBar>
        {task && tournament && <FloorDesk key={tournamentId} tournament={tournament} task={task}
          onClose={() => setTask(null)} onChange={fetchTournament} />}


                <PrinterHealthBanner className="mb-3" />

                {tournament && (
                    <TdLeagueContextStrip
                        tournament={tournament}
                        mode="register"
                        fieldSize={floorStats?.total_entries ?? entries.length}
                        className="mb-3"
                    />
                )}

                {loadError && (
                    <LoadError message={loadError} onRetry={() => fetchTournament()} />
                )}

                {/* Late-Reg Cutoff / Closed Banner */}
                {(floorStats?.late_reg_open || isLateRegClosed || isTournamentEnded) && (
                    <div style={{
                        padding: '10px 14px', borderRadius: 12, marginBottom: 12,
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8,
                        background: floorStats?.late_reg_open && !isTournamentEnded ? 'rgba(16, 84, 174,0.12)' : 'rgba(239,68,68,0.15)',
                        border: `1px solid ${floorStats?.late_reg_open && !isTournamentEnded ? 'rgba(16, 84, 174,0.4)' : 'rgba(239,68,68,0.4)'}` }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Clock size={16} color={floorStats?.late_reg_open && !isTournamentEnded ? '#1054AE' : '#EF4444'} />
                            <span style={{ fontSize: 13, fontWeight: 700, color: floorStats?.late_reg_open && !isTournamentEnded ? '#F2F7FF' : '#EF4444' }}>
                                {isTournamentEnded
                                    ? `Registration Closed • Tournament ${tournament?.status === 'completed' ? 'Completed' : 'Cancelled'}`
                                    : floorStats?.late_reg_open
                                        ? `Late-Reg Open • Through Level ${tournament?.late_registration_levels || '--'} (${floorStats.levels_until_late_reg_closes} Level${floorStats.levels_until_late_reg_closes === 1 ? '' : 's'} Left${lateRegMins != null ? `, ~${lateRegMins} Min` : ''}${lateRegCloseAt ? ` • Cutoff ~${lateRegCloseAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : ''})`
                                        : `Late-Reg Closed • Cutoff Passed After Level ${tournament?.late_registration_levels}`}
                            </span>
                        </div>
                        {floorStats?.total_entries != null && (
                            <span style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600 }}>
                                {floorStats.total_entries} Entries
                            </span>
                        )}
                    </div>
                )}

                {/* Live Starting Stack in BBs + Exact Wall-Clock Late-Reg Cutoff */}
                {toolSwitches.isOn('late_reg_stack') && !isTournamentEnded && liveLateReg.startingStackBb > 0 && (
                    <div style={{
                        padding: '10px 14px',
                        borderRadius: 12,
                        marginBottom: 12,
                        background: '#0D192E',
                        border: `1px solid ${liveLateReg.isLowStackWarning ? '#EF4444' : '#1E3A5F'}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 10,
                    }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1', textTransform: 'uppercase' }}>
                                Live Starting Stack:
                            </span>
                            <span style={{
                                fontSize: 14,
                                fontWeight: 800,
                                color: liveLateReg.isLowStackWarning ? '#EF4444' : '#F2F7FF',
                                background: '#0A1829',
                                border: `1px solid ${liveLateReg.isLowStackWarning ? '#EF4444' : '#1E3A5F'}`,
                                borderRadius: 8,
                                padding: '2px 8px',
                            }}>
                                {liveLateReg.startingStackBb} BB
                            </span>
                            <span style={{ fontSize: 12, color: '#A9BDD1' }}>
                                ({Number(tournament?.starting_chips || 0).toLocaleString()} Chips @ BB {liveLateReg.currentBigBlind.toLocaleString()})
                            </span>
                        </div>
                        {liveLateReg.isLateRegOpen && exactLateRegCutoffClock && (
                            <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>
                                Exact Late-Reg Cutoff: {exactLateRegCutoffClock}
                            </span>
                        )}
                    </div>
                )}

                {/* Low-Stack Late-Reg Warning Banner */}
                {toolSwitches.isOn('late_reg_stack') && !isTournamentEnded && liveLateReg.isLowStackWarning && (
                    <div
                        role="alert"
                        style={{
                            padding: '10px 14px',
                            borderRadius: 12,
                            marginBottom: 12,
                            background: '#0D192E',
                            border: '2px solid #EF4444',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                        }}
                    >
                        <AlertTriangle size={18} color="#EF4444" style={{ flexShrink: 0 }} />
                        <span style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
                            Low-Stack Late-Reg Alert: New Entries Receive Only {liveLateReg.startingStackBb} BB (Below {Number(tournament?.settings?.low_stack_bb_warning) || 10} BB Threshold). Inform Player Before Collecting Buy-In.
                        </span>
                    </div>
                )}

                {/* Re-Entry banner */}
                {reentryName && (
                    <div style={{ padding: '10px 14px', borderRadius: 12, background: 'rgba(16, 84, 174,0.15)', border: '1px solid rgba(16, 84, 174,0.4)', color: '#F2F7FF', fontSize: 13, fontWeight: 600, marginBottom: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <RotateCcw size={16} />
                            Re-Entry #{reentryNumber} Detected For {reentryName}. Confirm Below.
                        </span>
                        <button
                            onClick={() => { setReentryName(null); setReentryOf(null); setReentryNumber(2); }}
                            style={{ background: 'none', border: 'none', color: '#9FB3C8', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
                            Clear
                        </button>
                    </div>
                )}

                {/* Cross-Event Conflict Warning Banner */}
                {crossEventWarning && (
                    <div style={{
                        padding: '12px 14px', borderRadius: 12, marginBottom: 12,
                        background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.5)',
                        display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10
                    }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                            <AlertTriangle size={16} color="#EF4444" style={{ marginTop: 2, flexShrink: 0 }} />
                            <div>
                                <p style={{ fontSize: 12, fontWeight: 700, color: '#EF4444', margin: 0, textTransform: 'uppercase' }}>
                                    Cross-Event Registration Warning
                                </p>
                                <p style={{ fontSize: 12, color: '#F2F7FF', margin: '3px 0 0' }}>
                                    {typeof crossEventWarning === 'string'
                                        ? crossEventWarning
                                        : (crossEventWarning.message || `Player Also Has An Active Entry In ${crossEventWarning.tournament_name || 'Another Event'}.`)}
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setCrossEventWarning(null)}
                            aria-label="Dismiss Cross-Event Warning"
                            style={{ background: 'none', border: 'none', color: '#9FB3C8', cursor: 'pointer', fontSize: 16, lineHeight: 1 }}
                        >
                            ×
                        </button>
                    </div>
                )}

                {/* Alternates Queue Live ETA Strip */}
                {alternateWaitEta.alternatesCount > 0 && (
                    <div style={{
                        padding: '10px 14px', borderRadius: 12, marginBottom: 12,
                        background: '#0D192E', border: '1px solid #1E3A5F',
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8
                    }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Clock size={16} color="#F2F7FF" />
                            <div>
                                <p style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', margin: 0 }}>
                                    Alternates List Live ETA · {alternateWaitEta.alternatesCount} Waiting
                                </p>
                                <p style={{ fontSize: 11, color: '#9FB3C8', margin: '2px 0 0' }}>
                                    ~{alternateWaitEta.estimatedMinutesPerSeat} Min Per Seat · Full Queue Clears In ~{alternateWaitEta.estimatedQueueClearMinutes} Min ({alternateWaitEta.bustoutsPerHour} Busts/Hr)
                                </p>
                            </div>
                        </div>
                    </div>
                )}

                {/* Message Toast */}
                {message && (
                    <div style={{
                        padding: '12px 16px', borderRadius: 12, display: 'flex', alignItems: 'center', gap: 8,
                        fontSize: 13, fontWeight: 600, marginBottom: 12,
                        background: message.type === 'success' ? 'rgba(16, 84, 174,0.15)' : 'rgba(239,68,68,0.15)',
                        color: message.type === 'success' ? '#F2F7FF' : '#EF4444' }}>
                        {message.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                        {message.text}
                    </div>
                )}

                {/* Seat assignment receipt - what the register endpoint actually returned */}
                {lastResult && (
                    <div style={{
                        background: '#0A1829', borderRadius: 12, padding: 16, marginBottom: 12,
                        border: `1px solid ${lastResult.isAlternate ? 'rgba(16, 84, 174,0.4)' : 'rgba(16, 84, 174,0.4)'}` }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                            <p style={{ fontSize: 13, fontWeight: 700, color: '#fff', margin: 0 }}>
                                {lastResult.playerName} · Ticket {ticketNumber(lastResult.entryId)}
                            </p>
                            <SatinButton variant="secondary"
                                onClick={() => setLastResult(null)}
                                aria-label="Dismiss"
                                className="w-11 h-11 sm:w-8 sm:h-8 flex-shrink-0"
                                style={{ padding: 0, borderRadius: 8, border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                <X size={14} color="#BDD0E2" />
                            </SatinButton>
                        </div>

                        {lastResult.isAlternate ? (
                            <div style={{ padding: '10px 14px', borderRadius: 10, background: 'rgba(16, 84, 174,0.12)' }}>
                                <p style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF', margin: 0 }}>
                                    On The Alternates List{lastResult.alternateNumber ? ` (#${lastResult.alternateNumber})` : ''}
                                </p>
                                <p style={{ fontSize: 11, color: '#A9BDD1', margin: '4px 0 0' }}>
                                    The Field Is Full. Estimated Wait: ~{Math.max(1, (Number(lastResult.alternateNumber) || alternateWaitEta.alternatesCount || 1) * (alternateWaitEta.estimatedMinutesPerSeat || 10))} Min ({alternateWaitEta.estimatedMinutesPerSeat || 10} Min/Seat).
                                </p>
                            </div>
                        ) : lastResult.tableNumber && lastResult.seatNumber ? (
                            <div>
                                <div style={{ display: 'flex', gap: 12, justifyContent: 'center', padding: '4px 0 2px' }}>
                                    {[{ label: 'Table', value: lastResult.tableNumber }, { label: 'Seat', value: lastResult.seatNumber }].map(b => (
                                        <div key={b.label} style={{ textAlign: 'center' }}>
                                            <p style={{ fontSize: 11, fontWeight: 700, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 4px' }}>{b.label}</p>
                                            <div style={{
                                                minWidth: 72, minHeight: 60, border: '2px solid #1054AE', borderRadius: 10,
                                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                fontSize: 30, fontWeight: 800, color: '#fff' }}>
                                                {b.value}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                {lastResult.pendingVerification !== false && (
                                    <div style={{ display: 'flex', justifyContent: 'center', marginTop: 10 }}>
                                        <span style={{
                                            display: 'inline-flex', alignItems: 'center', gap: 6,
                                            padding: '5px 12px', borderRadius: 999,
                                            background: 'rgba(16, 84, 174, 0.22)',
                                            border: '1px solid rgba(242, 247, 255, 0.45)',
                                            color: '#F2F7FF', fontSize: 12, fontWeight: 700, textAlign: 'center',
                                        }}>
                                            Auto-Added To Table {lastResult.tableNumber}, Seat {lastResult.seatNumber} - Awaiting Dealer Verification
                                        </span>
                                    </div>
                                )}
                            </div>
                        ) : (
                            <p style={{ fontSize: 12, color: '#BDD0E2', margin: 0 }}>
                                Registered. Seat Is Assigned By The Seat Draw.
                            </p>
                        )}

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 12 }}>
                            <Printer size={13} color={lastResult.printed ? '#1054AE' : '#1054AE'} />
                            <span style={{ fontSize: 12, color: lastResult.printed ? '#F2F7FF' : '#F2F7FF' }}>
                                {lastResult.printMethod === 'review'
                                    ? 'Check The Printer Before Reprinting Any Missing Copy.'
                                    : lastResult.printed
                                    ? (lastResult.printMethod === 'queued'
                                        ? 'Buy-In And Seat Ticket Queued At The Print Station'
                                        : 'Buy-In And Seat Ticket Auto-Printed')
                                    : 'Tap Below To Reprint Or Queue Thermal Buy-In And Seat Ticket.'}
                            </span>
                        </div>

                        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                            {lastResult.tableNumber && lastResult.seatNumber && (
                                <SatinButton variant="primary"
                                    onClick={() => printSeatTicketHere(lastResult)}
                                    disabled={printingSeatTicket}
                                    data-testid="td-print-seat-ticket-btn"
                                    style={{ flex: 1, minWidth: 150, minHeight: 44, borderRadius: 10, border: '1px solid #1054AE', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                                    {printingSeatTicket
                                        ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
                                        : <Printer size={15} color="#fff" />}
                                    {printingSeatTicket ? 'Printing Ticket...' : 'Print Seat Ticket'}
                                </SatinButton>
                            )}
                            <SatinButton variant="primary"
                                onClick={handleQueueTicketAgain}
                                disabled={printingTicket || lastResult.printMethod === 'review'}
                                style={{ flex: 1, minWidth: 150, minHeight: 44, borderRadius: 10, border: '1px solid #1054AE', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                                {printingTicket
                                    ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
                                    : <Printer size={15} color="#fff" />}
                                {lastResult.printed ? 'Reprint Thermal Ticket' : 'Queue Thermal Ticket'}
                            </SatinButton>
                            <SatinButton variant="secondary"
                                onClick={handlePrintReceiptsHere}
                                disabled={printingTicket || lastResult.printMethod === 'review'}
                                style={{ flex: 1, minWidth: 150, minHeight: 44, borderRadius: 10, border: '1px solid #3A5873', color: '#F2F7FF', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                                <Printer size={15} color="#F2F7FF" />
                                Print Receipts Here
                            </SatinButton>
                            <SatinButton variant="secondary"
                                data-testid="td-copy-receipt-link-btn"
                                onClick={async () => {
                                    const firstR = Array.isArray(lastResult.receipts) ? lastResult.receipts[0] : null;
                                    const verifyUrl = resolveReceiptVerificationUrl(firstR || lastResult);
                                    const text = verifyUrl || [
                                        venueProfileName || 'Club Commander',
                                        tournament?.name || 'Tournament',
                                        `Player: ${lastResult.playerName}`,
                                        `Ticket: ${ticketNumber(lastResult.entryId)}`,
                                        lastResult.tableNumber && lastResult.seatNumber ? `Table ${lastResult.tableNumber} Seat ${lastResult.seatNumber}` : (lastResult.isAlternate ? 'Alternate List' : ''),
                                        lastResult.buyinAmount ? `Buy-In: $${Number(lastResult.buyinAmount).toLocaleString()}` : '',
                                    ].filter(Boolean).join(' | ');
                                    try {
                                        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                                            await navigator.clipboard.writeText(text);
                                            setCopiedReceiptLink(true);
                                            setMessage({ type: 'success', text: verifyUrl ? 'Verification Link Copied.' : 'Digital Receipt Summary Copied.' });
                                            setTimeout(() => setCopiedReceiptLink(false), 2500);
                                        }
                                    } catch {
                                        setMessage({ type: 'error', text: 'Could Not Copy Receipt Link.' });
                                    }
                                }}
                                style={{ flex: 1, minWidth: 150, minHeight: 44, borderRadius: 10, border: '1px solid #3A5873', color: '#F2F7FF', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                                {copiedReceiptLink ? <Check size={15} color="#F2F7FF" /> : <Copy size={15} color="#F2F7FF" />}
                                {copiedReceiptLink ? 'Copied' : (resolveReceiptVerificationUrl((Array.isArray(lastResult.receipts) ? lastResult.receipts[0] : null) || lastResult) ? 'Copy Verification Link' : 'Copy Digital Receipt')}
                            </SatinButton>
                        </div>
                    </div>
                )}

                <div className={styles.checkout}>
                  <div>
                {/* Step 1: Select Player */}
                <div style={{ background: '#0A1829', borderRadius: 12, padding: 16, marginBottom: 12, border: '1px solid #1E3A5F' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                        <p style={{ fontSize: 11, fontWeight: 700, color: '#9FB3C8', textTransform: 'uppercase', letterSpacing: '0.05em', margin: 0 }}>
                            Select Player
                        </p>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: '#F2F7FF', fontWeight: 600 }}>
                                <QrCode size={13} color="#F2F7FF" />
                                Barcode Or Keyboard Ready
                            </span>
                            <SatinButton
                                variant={cameraScanOpen ? 'danger' : 'secondary'}
                                size="sm"
                                onClick={startCameraQrScan}
                                className="inline-flex items-center gap-1.5 text-xs"
                            >
                                <Camera className="w-3.5 h-3.5" />
                                {cameraScanOpen ? 'Stop Camera' : 'Scan QR Camera'}
                            </SatinButton>
                        </div>
                    </div>
                    {cameraScanOpen && (
                        <div style={{ marginBottom: 10, borderRadius: 10, overflow: 'hidden', border: '1px solid #445E77', background: '#040D18', position: 'relative' }}>
                            <video
                                ref={qrVideoRef}
                                playsInline
                                muted
                                style={{ width: '100%', maxHeight: 220, objectFit: 'cover', display: 'block' }}
                            />
                            <p style={{ fontSize: 11, color: '#BDD0E2', textAlign: 'center', padding: '6px 8px', margin: 0 }}>
                                Point Camera At Player Member QR Card
                            </p>
                        </div>
                    )}
                    {selectedPlayer ? (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#1054AE', borderRadius: 10, padding: '10px 14px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <Users size={18} color="#fff" />
                                <div>
                                    <span style={{ fontSize: 14, fontWeight: 700, color: '#fff', display: 'block' }}>{selectedPlayer.player_name}{selectedPlayer.member_number && ` · #${selectedPlayer.member_number}`}</span>
                                    <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.85)' }}>Press Enter To Register Or Esc To Clear</span>
                                </div>
                            </div>
                            <SatinButton variant="secondary" onClick={clearSelectedPlayer} style={{ fontSize: 12, fontWeight: 700, color: '#fff', border: 'none', borderRadius: 8, padding: '6px 10px', cursor: 'pointer' }}>
                                Change
                            </SatinButton>
                        </div>
                    ) : (
                        <>
                            <div style={{ position: 'relative', marginBottom: 8 }}>
                                <Search size={18} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: '#9FB3C8' }} />
                                <input
                                    ref={searchInputRef}
                                    type="text"
                                    autoFocus
                                    value={searchQuery}
                                    onChange={e => setSearchQuery(e.target.value)}
                                    onKeyDown={handleSearchKeyDown}
                                    aria-label="Scan Member Card Or Search By Name, Phone Or Member Number"
                                    placeholder="Scan Member Card Or Search"
                                    style={{
                                        width: '100%', background: '#132240', border: '1px solid #445E77', borderRadius: 10,
                                        padding: searchQuery ? '10px 38px' : '10px 12px 10px 38px', color: '#F2F7FF', fontSize: 14, fontWeight: 500,
                                        outline: 'none', boxSizing: 'border-box' }}
                                />
                                {searchQuery && (
                                    <button onClick={() => { setSearchQuery(''); setSearchResults([]); setHighlightedIndex(-1); searchInputRef.current?.focus(); }} aria-label="Clear Search" style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>
                                        <X size={16} color="#9FB3C8" />
                                    </button>
                                )}
                                {(searchLoading || scanningCode) && <Loader2 size={16} style={{ position: 'absolute', right: 36, top: '50%', transform: 'translateY(-50%)', color: '#F2F7FF', animation: 'spin 1s linear infinite' }} />}
                            </div>
                            <p style={{ fontSize: 11, color: '#9FB3C8', margin: '0 0 8px' }}>
                                Tip: Scan A Member Barcode And Press Enter, Or Use Arrow Keys And Enter To Select.
                            </p>
                            {searchResults.length > 0 && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                    {searchResults.map((m, idx) => {
                                        const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim();
                                        const isRestricted = Boolean(m.is_banned || m.is_suspended || m.is_excluded);
                                        const isHighlighted = idx === highlightedIndex;
                                        return (
                                            <SatinButton variant="secondary" key={m.id} onClick={() => selectPlayer(m)}
                                                onMouseEnter={() => setHighlightedIndex(idx)}
                                                style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 10, border: `1px solid ${isRestricted ? '#EF4444' : isHighlighted ? '#1054AE' : '#445E77'}`, cursor: isRestricted ? 'not-allowed' : 'pointer', opacity: isRestricted ? 0.75 : 1, textAlign: 'left', color: '#F2F7FF' }}>
                                                <div style={{ width: 32, height: 32, borderRadius: '50%', background: isRestricted ? 'rgba(239,68,68,0.2)' : 'rgba(16, 84, 174,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                                    <span style={{ fontSize: 12, fontWeight: 700, color: isRestricted ? '#EF4444' : '#F2F7FF' }}>{(name[0] || '?').toUpperCase()}</span>
                                                </div>
                                                <div style={{ flex: 1, minWidth: 0 }}>
                                                    <p style={{ fontSize: 13, fontWeight: 700, margin: 0 }}>{name}</p>
                                                    <p style={{ fontSize: 10, color: '#9FB3C8', margin: 0 }}>{m.member_number && `Card #${m.member_number} • `}{m.phone || 'No Phone'}</p>
                                                </div>
                                                {isRestricted && (
                                                    <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: 'rgba(239,68,68,0.2)', color: '#EF4444', flexShrink: 0 }}>
                                                        {m.is_banned ? 'Banned' : m.is_suspended ? 'Suspended' : 'Self-Excluded'}
                                                    </span>
                                                )}
                                            </SatinButton>
                                        );
                                    })}
                                </div>
                            )}
                            {searchQuery.length >= 2 && searchResults.length === 0 && !searchLoading && !scanningCode && (
                                <div style={{ textAlign: 'center', padding: '12px 0' }}>
                                    <p style={{ fontSize: 13, color: '#9FB3C8', marginBottom: 8 }}>No Players Found</p>
                                    {/* 2026-12-07 QA sweep: a walk-in who is not a member had no
                                        way in from this screen; the API has always accepted a name. */}
                                    <SatinButton variant="primary"
                                        type="button"
                                        data-walk-in-register=""
                                        onClick={() => {
                                            const walkInName = searchQuery.trim().replace(/\s+/g, ' ').slice(0, 80);
                                            if (!walkInName) return;
                                            setSelectedPlayer({ id: null, member_id: null, player_name: walkInName, phone: '' });
                                            setSearchQuery('');
                                            setSearchResults([]);
                                        }}
                                        style={{ minHeight: 44, padding: '0 16px', borderRadius: 10, border: 'none', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
                                        Register &quot;{searchQuery.trim().slice(0, 40)}&quot; As A Walk-In
                                    </SatinButton>
                                </div>
                            )}
                        </>
                    )}
                </div>

                {/* ===== CASH WAITLIST CONVERSION ===== */}
                <div style={{ background: '#0A1829', borderRadius: 12, padding: 16, marginBottom: 12, border: '1px solid #2A4560' }}>
                    <button
                        onClick={toggleWaitlistOpen}
                        style={{
                            width: '100%', minHeight: 44, background: 'none', border: 'none', cursor: 'pointer',
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 12px', color: '#F2F7FF' }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <ListChecks size={16} color="#F2F7FF" />
                            <span style={{ fontSize: 13, fontWeight: 700 }}>Convert From Cash Waitlist</span>
                        </span>
                        <span style={{ fontSize: 11, color: '#BDD0E2' }}>
                            {waitlistOpen ? 'Hide' : (waitlist.length > 0 ? `${waitlist.length.toLocaleString()} Waiting` : 'Show')}
                        </span>
                    </button>

                    {waitlistOpen && (
                        <div style={{ marginTop: 12 }}>
                            {waitlistLoading ? (
                                <p style={{ fontSize: 12, color: '#BDD0E2', margin: 0 }}>Loading Waitlist...</p>
                            ) : waitlist.length === 0 ? (
                                <p style={{ fontSize: 12, color: '#BDD0E2', margin: 0 }}>Nobody Is On The Cash Waitlist Right Now.</p>
                            ) : (
                                <>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
                                        {waitlist.map(w => {
                                            const checked = selectedWaitlist.includes(w.id);
                                            const linked = !!w.player_id;
                                            const canConvert = linked || !!(typeof w.player_name === 'string' && w.player_name.trim());
                                            return (
                                                <SatinButton variant={checked ? 'primary' : 'secondary'}
                                                    key={w.id}
                                                    onClick={() => canConvert && toggleWaitlistRow(w.id)}
                                                    disabled={!canConvert}
                                                    style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, padding: '8px 12px', borderRadius: 10, textAlign: 'left', border: `1px solid ${checked ? '#1054AE' : '#445E77'}`, cursor: canConvert ? 'pointer' : 'not-allowed', opacity: canConvert ? 1 : 0.5, color: '#F2F7FF' }}>
                                                    <div style={{
                                                        width: 20, height: 20, borderRadius: 6, flexShrink: 0,
                                                        border: `1px solid ${checked ? '#1054AE' : '#93A9C0'}`,
                                                        background: checked ? '#1054AE' : 'transparent',
                                                        display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                                        {checked && <CheckCircle2 size={14} color="#fff" />}
                                                    </div>
                                                    <div style={{ flex: 1, minWidth: 0 }}>
                                                        <p style={{ fontSize: 13, fontWeight: 700, margin: 0 }}>
                                                            {w.player_name || 'Walk-In'}
                                                        </p>
                                                        <p style={{ fontSize: 12, color: '#BDD0E2', margin: 0 }}>
                                                            {[w.game_type, w.stakes].filter(Boolean).join(' ')}
                                                            {w.position != null ? `, Position ${Number(w.position).toLocaleString()}` : ''}
                                                            {linked ? '' : ', Walk-In'}
                                                        </p>
                                                    </div>
                                                </SatinButton>
                                            );
                                        })}
                                    </div>

                                    <p className="normal-case">{club.name}</p>
                                    <SatinButton variant={selectedWaitlist.length > 0 ? 'primary' : 'secondary'}
                                        onClick={convertWaitlist}
                                        disabled={selectedWaitlist.length === 0 || converting}
                                        style={{ width: '100%', minHeight: 44, marginTop: 10, borderRadius: 10, border: 'none', color: selectedWaitlist.length > 0 ? '#FFFFFF' : '#BDD0E2', fontSize: 14, fontWeight: 700, cursor: selectedWaitlist.length > 0 && !converting ? 'pointer' : 'not-allowed', opacity: selectedWaitlist.length > 0 && !converting ? 1 : 0.6, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                                        {converting
                                            ? <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} />
                                            : <ListChecks size={16} />}
                                        {converting
                                            ? 'Converting...'
                                            : `Register ${selectedWaitlist.length.toLocaleString()} Selected Into This Tournament`}
                                    </SatinButton>
                                    <p style={{ fontSize: 10, color: '#BDD0E2', margin: '6px 0 0' }}>
                                        Each Conversion Charges The Buy-In And Runs The Normal Registration, Including The Seat Draw.
                                    </p>
                                </>
                            )}

                            {convertResult && (
                                <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #2A4560' }}>
                                    {convertResult.converted?.map(c => (
                                        <p key={c.waitlist_id} style={{ fontSize: 11, color: '#F2F7FF', margin: '0 0 2px' }}>
                                            {c.player_name} Registered
                                            {c.is_alternate
                                                ? ', On The Alternates List'
                                                : (c.table_number && c.seat_number ? `, Table ${c.table_number} Seat ${c.seat_number}` : '')}
                                        </p>
                                    ))}
                                    {convertResult.skipped?.map(s => (
                                        <p key={s.waitlist_id} style={{ fontSize: 11, color: '#F2F7FF', margin: '0 0 2px' }}>
                                            {s.player_name} Skipped: {s.message}
                                        </p>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                  </div>
                  <div>
                    <SatinPanel className={styles.detail}>
                      <div className={styles.banner}>
                        <Scene art="commander-chip-counts" />
                        <small>{reentryOf ? 'Re-Entry' : 'Buy-In + Fee'}</small>
                        <h2>{money(Number(tournament?.buyin_amount || 0) + Number(tournament?.buyin_fee || 0))}</h2>
                        <b>{Number(tournament?.starting_chips || 0).toLocaleString()} Starting Chips</b>
                      </div>
                      <dl className={styles.facts}>
                        <div><dt>Buy-In</dt><dd>{money(tournament?.buyin_amount)}</dd></div>
                        <div><dt>Fee</dt><dd>{money(tournament?.buyin_fee)}</dd></div>
                      </dl>
                    </SatinPanel>
                {/* Payment Method & Thermal Auto-Print Settings */}
                <div style={{ background: '#0A1829', borderRadius: 12, padding: 16, marginBottom: 12, border: '1px solid #2A4560' }}>
                    <p style={{ fontSize: 12, fontWeight: 700, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 8px' }}>
                        Payment Method
                    </p>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                        {BUY_IN_PAYMENT_METHOD_OPTIONS.map(opt => {
                            const active = paymentMethod === opt.value;
                            return (
                                <SatinButton variant={active ? 'primary' : 'secondary'}
                                    key={opt.value}
                                    type="button"
                                    onClick={() => setPaymentMethod(opt.value)}
                                    style={{ minHeight: 44, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 12, fontWeight: 700, border: `1px solid ${active ? '#1054AE' : '#3A5873'}`, color: active ? '#fff' : '#BDD0E2' }}>
                                    {opt.label}
                                </SatinButton>
                            );
                        })}
                    </div>
                    {/* 1-Tap Dealer Add-On & Early-Bird Bonus Checkboxes */}
                    {(tournament?.settings?.dealer_bonus?.enabled || tournament?.settings?.early_bird_bonus?.enabled) && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                            {tournament?.settings?.dealer_bonus?.enabled && (
                                <label style={{
                                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                                    padding: '10px 12px', borderRadius: 10, cursor: 'pointer',
                                    background: includeDealerBonus ? 'rgba(16, 84, 174, 0.2)' : '#0D192E',
                                    border: `1px solid ${includeDealerBonus ? '#1054AE' : '#1E3A5F'}`
                                }}>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <input
                                            type="checkbox"
                                            checked={includeDealerBonus}
                                            onChange={(e) => setIncludeDealerBonus(e.target.checked)}
                                            style={{ width: 18, height: 18, accentColor: '#1054AE' }}
                                        />
                                        <span style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
                                            Dealer Add-On ({formatTournamentCurrency(tournament.settings.dealer_bonus.cost || 0, tournament.settings.currency || 'USD')})
                                        </span>
                                    </span>
                                    <span style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
                                        +{Number(tournament.settings.dealer_bonus.chips || 0).toLocaleString()} Chips
                                    </span>
                                </label>
                            )}
                            {tournament?.settings?.early_bird_bonus?.enabled && (
                                <label style={{
                                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                                    padding: '10px 12px', borderRadius: 10, cursor: 'pointer',
                                    background: includeEarlyBirdBonus ? 'rgba(16, 84, 174, 0.2)' : '#0D192E',
                                    border: `1px solid ${includeEarlyBirdBonus ? '#1054AE' : '#1E3A5F'}`
                                }}>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <input
                                            type="checkbox"
                                            checked={includeEarlyBirdBonus}
                                            onChange={(e) => setIncludeEarlyBirdBonus(e.target.checked)}
                                            style={{ width: 18, height: 18, accentColor: '#1054AE' }}
                                        />
                                        <span style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
                                            Early-Bird Bonus (Thru L{tournament.settings.early_bird_bonus.cutoff_level || 1})
                                        </span>
                                    </span>
                                    <span style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
                                        +{Number(tournament.settings.early_bird_bonus.chips || 0).toLocaleString()} Chips
                                    </span>
                                </label>
                            )}
                        </div>
                    )}

                    <SatinButton variant={autoPrintTicket ? 'primary' : 'secondary'}
                        type="button"
                        onClick={toggleAutoPrint}
                        style={{ width: '100%', minHeight: 44, padding: '8px 12px', borderRadius: 10, cursor: 'pointer', border: `1px solid ${autoPrintTicket ? 'rgba(16, 84, 174,0.4)' : '#445E77'}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: '#F2F7FF' }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
                            <Printer size={15} color={autoPrintTicket ? '#1054AE' : '#9FB3C8'} />
                            Auto-Print Tournament Receipt On Register
                        </span>
                        <span style={{ fontSize: 12, fontWeight: 700, color: autoPrintTicket ? '#F2F7FF' : '#9FB3C8' }}>
                            {autoPrintTicket ? 'On' : 'Off'}
                        </span>
                    </SatinButton>

                    <SatinButton variant={rushCheckInMode ? 'primary' : 'secondary'}
                        type="button"
                        data-testid="td-rush-checkin-toggle"
                        onClick={() => setRushCheckInMode((prev) => !prev)}
                        style={{ width: '100%', minHeight: 44, marginTop: 8, padding: '8px 12px', borderRadius: 10, cursor: 'pointer', border: `1px solid ${rushCheckInMode ? '#1054AE' : '#445E77'}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: '#F2F7FF' }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
                            <QrCode size={15} color={rushCheckInMode ? '#F2F7FF' : '#9FB3C8'} />
                            Rapid-Fire Rush Check-In Mode (1-Scan Auto-Register){rushQueueCount > 0 ? ` · ${rushQueueCount} Checked In` : ''}
                        </span>
                        <span style={{ fontSize: 12, fontWeight: 700, color: rushCheckInMode ? '#F2F7FF' : '#9FB3C8' }}>
                            {rushCheckInMode ? 'Armed' : 'Off'}
                        </span>
                    </SatinButton>
                </div>

                {/* Wave 4: Freeroll Cash-Hours Qualification, Split-Tender Buy-In & Cross-Venue Satellite Voucher */}
                <div style={{ marginTop: 12, marginBottom: 12 }}>
                    <Wave4TdOperationsPanels
                        mode="register"
                        tournament={tournament}
                        selectedPlayer={selectedPlayer}
                        venueId={venueId || tournament?.venue_id}
                        dealerBonusCost={tournament?.settings?.dealer_bonus?.enabled && includeDealerBonus ? Number(tournament.settings.dealer_bonus.cost || 0) : 0}
                        onChangeWave4Checkout={setWave4Checkout}
                    />
                </div>

                {/* Phase 4: Online-To-Live Club Arena Satellite Bridge Desk (SAT-ARENA-*) */}
                <div style={{ marginTop: 12, marginBottom: 12 }}>
                    <ArenaSatelliteBridgePanel
                        venueId={venueId || tournament?.venue_id}
                        tournamentId={tournamentId}
                        tournament={tournament}
                        selectedPlayer={selectedPlayer}
                        onRedeemed={() => {
                            broadcastChange('tournaments');
                            broadcastChange('tables');
                            fetchTournament();
                        }}
                        onNotify={setMessage}
                    />
                </div>

                {/* Phase 7: Staff-Supervised Walk-Up Kiosk Tournament Registration */}
                <div style={{ marginTop: 16, marginBottom: 12 }}>
                    <SatinButton
                        variant="secondary"
                        type="button"
                        data-testid="toggle-walkup-kiosk-registration"
                        onClick={() => setShowWalkUpKiosk((prev) => !prev)}
                        style={{ minHeight: 44, padding: '8px 14px', fontSize: 13, fontWeight: 600 }}
                    >
                        {showWalkUpKiosk ? 'Hide Walk-Up Kiosk' : 'Walk-Up Kiosk Registration'}
                    </SatinButton>
                    {showWalkUpKiosk && (
                        <div style={{ marginTop: 10 }}>
                            <KioskTournamentPanel
                                venueId={venueId || tournament?.venue_id}
                                initialTournamentId={tournamentId}
                                staffHeader={getStaffSession()}
                                onBack={() => {
                                    setShowWalkUpKiosk(false);
                                    broadcastChange('tournaments');
                                    fetchTournament();
                                }}
                            />
                        </div>
                    )}
                </div>

                {/* Phase 4: Pre-Lock Tournament Staking & Form 5754 Desk */}
                <div style={{ marginTop: 12, marginBottom: 12 }}>
                    <TournamentStakingPanel
                        tournamentId={tournamentId}
                        entries={entries}
                        onNotify={setMessage}
                    />
                </div>

                <p className="normal-case">{club.name}</p>
                {/* Register button */}
                <SatinButton variant={selectedPlayer && !registrationClosed ? 'primary' : 'secondary'}
                    onClick={registerPlayer}
                    disabled={!selectedPlayer || registering || registrationClosed}
                    style={{ width: '100%', padding: '14px 0', borderRadius: 12, border: 'none', cursor: selectedPlayer && !registering && !registrationClosed ? 'pointer' : 'not-allowed', color: '#fff', fontSize: 15, fontWeight: 700, opacity: selectedPlayer && !registering && !registrationClosed ? 1 : 0.5, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                >
                    {registering ? <Loader2 size={18} style={{ animation: 'spin 1s linear infinite' }} /> : (reentryOf ? <RotateCcw size={18} /> : <UserPlus size={18} />)}
                    {registering ? 'Processing...' : registrationClosed ? 'Registration Closed' : (reentryOf ? `Process Re-Entry #${reentryNumber}` : 'Register Player')}
                </SatinButton>
                  </div>
                </div>
            </div>

            <InlineStyle css={`
        @keyframes spin { to { transform: rotate(360deg); } }
        input::placeholder { color: #9FB3C8; }
        input:focus { border-color: #1054AE !important; }
      `} />
        </CommanderLayout>
    );
}
