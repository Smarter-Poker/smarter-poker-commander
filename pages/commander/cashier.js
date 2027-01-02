import { CLUB_CHANGED, useConfirmationClub } from '../../src/lib/commander/clubConfirmation';
/**
 * Cashier Cage & Reconciliation - Table Captain 1:1+
 * /commander/cashier
 *
 * Operations:
 * - Scan / Search Player Card (handheld reader; the cashier is a computer, so no camera) with persistent Selected Player strip
 * - Live Daily Cage Drawer Reconciliation summary bar (zero-CLS shell + manager Opening Bank save)
 * - Cash Game Buy-In, Cash-Out, Table Chip Fill, Table Chip Credit
 * - Add Time (with rate-unavailable guard & fresh balance read)
 * - Update Membership (with pricing-unavailable guard)
 * - Live Tournaments board: register, rebuy or cash out today's events in one press
 * - Type-aware 80mm Thermal Receipt preview & print
 * - Print New Member Card (strictly encodes qr_code || member_number, never UUID)
 * - Atomic PIN-gated Void / Refund via ConfirmDialog & walk-away PIN auto-lock
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { Loader2 } from 'lucide-react';
import { PageHeaderSlotContext } from '@smarter-poker/commander-shared/components/commander/shared/PageHeaderSlot';
import { HARDWARE_SCAN_EVENT } from '../../src/lib/commander/hardwareWedgeState';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
const LoadError = dynamic(() => import('../../src/components/commander/shared/LoadError'), { ssr: false });
import { SatinButton, SatinPanel } from '../../src/components/commander/shared/Satin';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { hasRole, CASHIER_ROLES, MANAGER_ROLES } from '../../src/lib/commander/roleGuard';
import CobaltCashierActions, { CashierMoreTools } from '../../src/components/commander/cashier/CobaltCashierActions';
import CashierStationShell from '../../src/components/commander/cashier/CashierStationShell';
import CageDrawerLoadingShell from '../../src/components/commander/cashier/CageDrawerLoadingShell';
import cashierStyles from '../../src/components/commander/cashier/CobaltCashier.module.css';
const noImageHeader = () => null;
import { extractErrorMessage, practiceOn, formatCurrency } from '../../src/components/commander/cashier/cashierPageBasics';
import { useCashierPricing } from '../../src/components/commander/cashier/useCashierPricing';
import { useCashierLedger } from '../../src/components/commander/cashier/useCashierLedger';
import { useCashierPlayerSearch } from '../../src/components/commander/cashier/useCashierPlayerSearch';
import { useTournamentWindows } from '../../src/components/commander/cashier/useTournamentWindows';
import { useCashierMoneyAttempts } from '../../src/components/commander/cashier/useCashierMoneyAttempts';
import { cashierSnapshotKey } from '../../src/lib/commander/cashierMirror';
const loadChipActions = () => import('../../src/components/commander/cashier/cashierChipActions');
const loadMemberSales = () => import('../../src/components/commander/cashier/cashierMemberSales');
const CashierMessages = dynamic(() => import('../../src/components/commander/cashier/CashierMessages'), { ssr: false });
const CashierRuntimeEffects = dynamic(() => import('../../src/components/commander/cashier/CashierRuntimeEffects'), { ssr: false, loading: () => null });
const CashierTransactionLogPanel = dynamic(() => import('../../src/components/commander/cashier/CashierTransactionLogPanel'), { ssr: false });
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { usePinPadKeys } from '../../src/lib/commander/usePinPadKeys';
import useCashierIdExpiredStop from '../../src/components/commander/cashier/useCashierIdExpiredStop';
import { apiData, readJson } from '../../src/lib/commander/apiShape';
import { dismissCashierMessage, normalizeScanMode, pushCashierMessage, unpromptedScanFlow } from '../../src/lib/commander/cashierFlow';
import { expectedDrawerCashFromSummary } from '../../src/lib/commander/expectedDrawerCash';

const loadPayoutScan = () => import('../../src/lib/commander/payoutScan');
const loadStationName = () => import('../../src/lib/commander/cashier/stationName');
const loadPlayerHistoryModule = () => import('../../src/components/commander/cashier/usePlayerHistory');

const loadVoidAction = () => import('../../src/components/commander/cashier/cashierVoidAction');
const loadCashierDeviceActions = () => import('../../src/components/commander/cashier/cashierDeviceActions');
const playCommanderSuccess = () => { import('../../src/lib/commander/soundEngine').then((m) => m.playSuccess?.()).catch(() => {}); };

// Heavy P1 modals & reconciliation bar lazy-loaded to keep /commander/cashier well under 164.85 kB
const CageReconciliationBar = dynamic(() => import('../../src/components/commander/cashier/CageReconciliationBar'), { ssr: false, loading: () => <CageDrawerLoadingShell /> });
const CageOperationModal = dynamic(() => import('../../src/components/commander/cashier/CageOperationModal'), { ssr: false });
const ThermalReceiptModal = dynamic(() => import('../../src/components/commander/cashier/ThermalReceiptModal'), { ssr: false });
const PrintMemberCardModal = dynamic(() => import('../../src/components/commander/cashier/PrintMemberCardModal'), { ssr: false });
const CashierSeatAndTournamentModal = dynamic(() => import('../../src/components/commander/cashier/CashierSeatAndTournamentModal'), { ssr: false });
const CashierTournamentCashOutModal = dynamic(() => import('../../src/components/commander/cashier/CashierTournamentCashOutModal'), { ssr: false });
const CashierDrawersModal = dynamic(() => import('../../src/components/commander/cashier/CashierDrawersModal'), { ssr: false, loading: () => null });
const CashierToolsPanel = dynamic(() => import('../../src/components/commander/cashier/CashierToolsPanel'), { ssr: false, loading: () => null });
const CashierLiveTournaments = dynamic(() => import('../../src/components/commander/cashier/CashierLiveTournaments'), { ssr: false, loading: () => null });
const CashierPlayerEntries = dynamic(() => import('../../src/components/commander/cashier/CashierPlayerEntries'), { ssr: false, loading: () => null });
const CashierUnconfirmed = dynamic(() => import('../../src/components/commander/cashier/CashierUnconfirmed'), { ssr: false, loading: () => null });
const CashierVoidReasonDialog = dynamic(() => import('../../src/components/commander/cashier/CashierVoidReasonDialog'), { ssr: false });
const CashierCancelRegistrationModal = dynamic(() => import('../../src/components/commander/cashier/CashierCancelRegistrationModal'), { ssr: false });
const PlayerHistoryModal = dynamic(() => import('../../src/components/commander/cashier/PlayerHistoryModal'), { ssr: false });
const CashierSecondaryModals = dynamic(() => import('../../src/components/commander/cashier/CashierSecondaryModals'), { ssr: false });
const CageComplianceDrawer = dynamic(() => import('../../src/components/commander/cashier/CageComplianceDrawer'), { ssr: false });
const ChipFillRunnerDrawer = dynamic(() => import('../../src/components/commander/cashier/ChipFillRunnerDrawer'), { ssr: false });
const CageVaultMarkersDrawer = dynamic(() => import('../../src/components/commander/cashier/CageVaultMarkersDrawer'), { ssr: false });
const CashierPreorderPickupBanner = dynamic(() => import('../../src/components/commander/cashier/CashierPreorderPickupBanner'), { ssr: false });
const CashierSelectedPlayerCard = dynamic(() => import('../../src/components/commander/cashier/CashierSelectedPlayerCard'), { ssr: false });
const CashierOperationalAlerts = dynamic(() => import('../../src/components/commander/cashier/CashierOperationalAlerts'), { ssr: false, loading: () => null });
const CashierTitle31RadarBanner = dynamic(() => import('../../src/components/commander/cashier/CashierTitle31RadarBanner'), { ssr: false, loading: () => null });
const CounterfeitSerialRadarBanner = dynamic(() => import('../../src/components/commander/cashier/CounterfeitSerialRadarBanner'), { ssr: false, loading: () => null });
const PrinterHealthBanner = dynamic(() => import('../../src/components/commander/print/PrinterHealthBanner'), { ssr: false });
const MarkerCashoutInterceptBanner = dynamic(() => import('../../src/components/commander/cashier/MarkerCashoutInterceptBanner'), { ssr: false, loading: () => null });
const BlindShiftCountModal = dynamic(() => import('../../src/components/commander/cashier/BlindShiftCountModal'), { ssr: false, loading: () => null });
const OfflineDeskOutboxBanner = dynamic(() => import('../../src/components/commander/shared/OfflineDeskOutboxBanner'), { ssr: false, loading: () => null });
const DisputeEvidenceExportButton = dynamic(() => import('../../src/components/commander/cashier/DisputeEvidenceExportButton'), { ssr: false });
const DisputeEvidencePacketModal = dynamic(() => import('../../src/components/commander/cashier/DisputeEvidencePacketModal'), { ssr: false });
const ChipRunnerPanel = dynamic(() => import('../../src/components/commander/cashier/ChipRunnerPanel'), { ssr: false });
const FrontMoneyPanel = dynamic(() => import('../../src/components/commander/cashier/FrontMoneyPanel'), { ssr: false });
const MasterCageBalanceSheetModal = dynamic(() => import('../../src/components/commander/cashier/MasterCageBalanceSheetModal'), { ssr: false });
const EmergencyPaperSheet = dynamic(() => import('../../src/components/commander/EmergencyPaperSheet'), { ssr: false, loading: () => null });
const UnclaimedEscrowPanel = dynamic(() => import('../../src/components/commander/tournaments/UnclaimedEscrowPanel'), { ssr: false, loading: () => null });

const QUICK_AMOUNTS = [50, 100, 200, 300, 500, 1000];

export default function Cashier() {
  const club = useConfirmationClub();
  const router = useRouter();
  const confirmRef = useRef(null);
  const requestConfirm = useCallback((...args) => (
    typeof confirmRef.current === 'function' ? confirmRef.current(...args) : Promise.resolve(false)
  ), []);

  useEffect(() => {
    import('../../src/engine/EventBus')
      .then(({ busEmit }) => busEmit.sessionStart('commander-cashier'))
      .catch(() => {});
  }, []);

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [stationName, setStationName] = useState('Station 01');
  const {
    venueConfiguration, venueMode, showClubFeatures, receiptOptions, dualCustodyThreshold, payoutDualCustodyThreshold,
    timePricingUnavailable, membershipPricingUnavailable, pricingLoading, loadPricing, TIME_OPTIONS,
    MEMBERSHIP_TIERS,
  } = useCashierPricing({ venueId, venueName });

  // Cashier messages, newest first. Errors and warnings stay until dismissed.
  const [messages, setMessages] = useState([]);
  const messageSeqRef = useRef(0);
  const setMessage = useCallback((next) => {
    if (!next) return;
    messageSeqRef.current += 1;
    const id = `m${messageSeqRef.current}`;
    setMessages((stack) => pushCashierMessage(stack, next, { id, now: Date.now() }));
  }, []);
  const dismissMessage = (id) => setMessages((stack) => dismissCashierMessage(stack, id));

  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const selectedPlayerIdRef = useRef(null);
  useEffect(() => {
    selectedPlayerIdRef.current = selectedPlayer?.id || null;
  }, [selectedPlayer?.id]);

  const {
    transactions, transactionTotal, loadingMoreTransactions, summary, businessDate, dayClosed, roomOpen,
    loading, setLoading, refreshing, loadError, setLoadError, title31AlertCount, setTitle31AlertCount,
    preorderCount, runnerFillCount, drawerOverview, activePlayerSession, fetchData, loadMoreTransactions,
  } = useCashierLedger({ venueId, loadPricing, selectedPlayer, selectedPlayerIdRef, setSelectedPlayer, setMessage });

  const [actionLoading, setActionLoading] = useState(false);
  const [savingOpeningBank, setSavingOpeningBank] = useState(false);
  const pendingBankClearRef = useRef(null);
  const [voidDraft, setVoidDraft] = useState(null);
  const [voidReason, setVoidReason] = useState('');
  const [showLog, setShowLog] = useState(false);
  const [showMoreTools, setShowMoreTools] = useState(false);
  const [successOverlay, setSuccessOverlay] = useState(null);
  const [showRecentTime, setShowRecentTime] = useState(false);
  const [showRecentMembership, setShowRecentMembership] = useState(false);

  // Scanner & live USB/HID wedge feedback
  const [scanFeedback, setScanFeedback] = useState(null);
  const scanFeedbackTimerRef = useRef(null);
  const announceScanFeedback = useCallback((tone, text) => {
    setScanFeedback(text ? { tone, text } : null);
    if (scanFeedbackTimerRef.current) clearTimeout(scanFeedbackTimerRef.current);
    if (text && tone !== 'scanning') {
      scanFeedbackTimerRef.current = setTimeout(() => setScanFeedback(null), 4200);
    }
  }, []);
  const successTimerRef = useRef(null);

  // Modals & Drawers
  const [showBuyIn, setShowBuyIn] = useState(false);
  const [cageOpMode, setCageOpMode] = useState(null);
  const [showAddTime, setShowAddTime] = useState(false);
  const [showMembership, setShowMembership] = useState(false);
  const [seatOrTournMode, setSeatOrTournMode] = useState(null);
  const [scanOpenedDialog, setScanOpenedDialog] = useState(false);
  useEffect(() => { if (!seatOrTournMode) setScanOpenedDialog(false); }, [seatOrTournMode]);
  const [showTournamentCashOut, setShowTournamentCashOut] = useState(false);
  const [payoutScan, setPayoutScan] = useState(null);
  const busyAtScan = useRef(false);
  useEffect(() => { if (!showTournamentCashOut) setPayoutScan(null); }, [showTournamentCashOut]);
  const [showCancelRegistration, setShowCancelRegistration] = useState(false);
  const [showDrawers, setShowDrawers] = useState(false);
  const [cancelTarget, setCancelTarget] = useState(null);
  const openCancelRegistration = (target) => { setCancelTarget(target); setShowCancelRegistration(true); };
  const [toolsOpened, setToolsOpened] = useState(false);
  const tournamentWindows = useTournamentWindows({ seatOrTournMode, setSeatOrTournMode, showTournamentCashOut, setShowTournamentCashOut });
  const [showPlayerHistory, setShowPlayerHistory] = useState(false);
  const [playerHistory, setPlayerHistory] = useState([]);
  const [playerHistoryLoading, setPlayerHistoryLoading] = useState(false);
  const loadPlayerHistory = async () => {
    if (!selectedPlayer?.player_name) return;
    setPlayerHistoryLoading(true);
    setShowPlayerHistory(true);
    try {
      const { fetchPlayerHistoryRows } = await loadPlayerHistoryModule();
      const out = await fetchPlayerHistoryRows({ venueId, selectedPlayer });
      if (out.ok) setPlayerHistory(out.rows);
      else { setPlayerHistory([]); setShowPlayerHistory(false); setMessage({ type: 'error', text: out.error }); }
    } catch {
      setPlayerHistory([]); setShowPlayerHistory(false); setMessage({ type: 'error', text: 'Could Not Load Player History' });
    } finally {
      setPlayerHistoryLoading(false);
    }
  };
  const [showPrintCard, setShowPrintCard] = useState(false);
  const [showComplianceDrawer, setShowComplianceDrawer] = useState(false);
  const [showChipFillsDrawer, setShowChipFillsDrawer] = useState(false);
  const [showVaultMarkersDrawer, setShowVaultMarkersDrawer] = useState(false);
  const [showLeagueEscrowPanel, setShowLeagueEscrowPanel] = useState(false);
  const [showBlindShiftCount, setShowBlindShiftCount] = useState(false);
  const [showBalanceSheet, setShowBalanceSheet] = useState(false);
  const [extraTools, setExtraTools] = useState({ chipRunner: false, frontMoney: false, emergencySheet: false, unclaimedEscrow: false });
  const toggleExtraTool = (key) => setExtraTools((p) => ({ ...p, [key]: !p[key] }));
  const [activeCageSubPanel, setActiveCageSubPanel] = useState(null); // null | 'chip_runner' | 'front_money'
  const [nfcListening, setNfcListening] = useState(false);
  const stopNfcRef = useRef(null);

  const [thermalConnected, setThermalConnectedState] = useState(false);
  const thermalSetterRef = useRef(null);
  const handleThermalConnectedChange = useCallback((connected, setter) => {
    setThermalConnectedState(Boolean(connected));
    thermalSetterRef.current = setter || null;
  }, []);
  const setThermalConnected = useCallback((next) => {
    setThermalConnectedState(Boolean(next));
    thermalSetterRef.current?.(Boolean(next));
  }, []);
  const [isOffline, setIsOffline] = useState(false);
  const [failedPrintTx, setFailedPrintTx] = useState(null);
  const [reprintingLastReceipt, setReprintingLastReceipt] = useState(false);
  const [dualCustodyRequired, setDualCustodyRequired] = useState(false);
  const [printCardInitialPlayer, setPrintCardInitialPlayer] = useState(null);
  const [receiptPreviewTx, setReceiptPreviewTx] = useState(null);
  const [disputePacketTx, setDisputePacketTx] = useState(null);
  const [buyInAmount, setBuyInAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');
  const [splitTender, setSplitTender] = useState(null);
  const [selectedTime, setSelectedTime] = useState(null);
  const [timePayMethod, setTimePayMethod] = useState('cash');
  const [selectedTier, setSelectedTier] = useState(null);
  const [memberPayMethod, setMemberPayMethod] = useState('cash');
  const [pendingVoucherToken, setPendingVoucherToken] = useState('');
  const [quoteSnapshot, setQuoteSnapshot] = useState({
    membershipPromoInput: '', membershipPromo: '', membershipQuote: null, membershipQuoteError: '', membershipQuoteLoading: false,
  });
  const quoteControllersRef = useRef({});
  const handleMembershipQuoteState = useCallback((st) => {
    quoteControllersRef.current = st;
    setQuoteSnapshot({
      membershipPromoInput: st.membershipPromoInput, membershipPromo: st.membershipPromo,
      membershipQuote: st.membershipQuote, membershipQuoteError: st.membershipQuoteError, membershipQuoteLoading: st.membershipQuoteLoading,
    });
  }, []);

  const {
    showPlayerSearch, setShowPlayerSearch, searchQuery, setSearchQuery, searchResults, setSearchResults,
    searchError, setSearchError, searchLoading, searchLoadedOnce, debouncedSearchQuery, pendingModalRef,
    openCashierFlow, settlePendingLookup, lookupPending, resumePendingFlow, openPlayerSearch, closePlayerSearch, executeSearch,
  } = useCashierPlayerSearch({
    venueId, showClubFeatures, setShowBuyIn, setCageOpMode, setShowAddTime, setSelectedTier, setShowMembership,
    setSeatOrTournMode,
  });

  // PIN verification & walk-away auto-lock custody
  const [pinStep, setPinStep] = useState(false);
  const [pinDigits, setPinDigits] = useState('');
  const pinDigitsRef = useRef('');
  pinDigitsRef.current = pinDigits;
  const [pinError, setPinError] = useState('');
  const [pinVerifying, setPinVerifying] = useState(false);
  const [verifiedStaff, setVerifiedStaff] = useState(null);
  const [pinCacheExpiry, setPinCacheExpiry] = useState(0);
  const [pendingAction, setPendingAction] = useState(null);

  const lockPin = useCallback(() => { setVerifiedStaff(null); setPinCacheExpiry(0); }, []);
  const idStop = useCashierIdExpiredStop({ requestPinFor: (a) => requestPinFor(a), setPinError, setSelectedPlayer, pinStep });
  const isPinCached = () => Boolean(verifiedStaff && Date.now() < pinCacheExpiry);
  const pinCachedNow = isPinCached();
  const refreshStationName = useCallback(() => {
    loadStationName().then((m) => setStationName(m.pairedStationName())).catch(() => {});
  }, []);

  const mirrorEmitRef = useRef(null);
  const emitCustomerDisplay = useCallback((snapshot) => {
    if (mirrorEmitRef.current) { mirrorEmitRef.current(snapshot); return; }
    if (typeof window === 'undefined' || !venueId || practiceOn()) return;
    try {
      const storageKey = cashierSnapshotKey(String(venueId));
      if (snapshot?.clear) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, JSON.stringify({ venueName, ...snapshot, venueId: String(venueId) }));
    } catch { /* ignore fallback storage errors */ }
  }, [venueId, venueName]);

  const seatOrTournModeRef = useRef(null);
  seatOrTournModeRef.current = seatOrTournMode;

  // Auth & venue bootstrap (C-P0-6: never spin forever when unauthenticated)
  useEffect(() => {
    try {
      const session = getStaffSession();
      // The practice cashier never works under this station's real venue id.
      const s = practiceOn() ? { venue_id: 'practice', venue_name: 'Practice Room' } : getStaffData();
      if (s?.venue_id) {
        setVenueId(s.venue_id);
        setVenueName(s.venue_name || '');
      } else if (
        typeof window !== 'undefined'
        && (/[?&]demo=jaqk(?:&|$)/i.test(window.location.search) || Boolean(window.sessionStorage?.getItem('jaqk_dl')))
      ) {
        // Universal `?demo=jaqk` auto-sign-in is completing in place via ClubJaqkDemoSandboxBar
        return;
      } else if (!session) {
        setLoading(false);
        router.replace('/commander/login?redirect=/commander/cashier');
      } else {
        setLoading(false);
        setLoadError('Venue Session Missing, Please Sign In Again');
      }
    } catch (e) {
      console.warn('[Cashier] Auth read error:', e?.message || e);
      if (
        typeof window !== 'undefined'
        && (/[?&]demo=jaqk(?:&|$)/i.test(window.location.search) || Boolean(window.sessionStorage?.getItem('jaqk_dl')))
      ) {
        return;
      }
      setLoading(false);
      router.replace('/commander/login?redirect=/commander/cashier');
    }
  }, [router, setLoading, setLoadError]);

  const openPlayerSearchRef = useRef(null);
  openPlayerSearchRef.current = openPlayerSearch;
  const closePlayerSearchRef = useRef(null);
  closePlayerSearchRef.current = closePlayerSearch;

  const openPayoutScan = useCallback(async (code) => {
    const { readPayoutCode } = await loadPayoutScan().catch(() => ({ readPayoutCode: () => null }));
    const ref = readPayoutCode(code);
    if (!ref || busyAtScan.current) {
      announceScanFeedback('error', ref ? 'Close The Open Transaction Before Scanning A Payout' : 'Invalid Payout Code');
      return;
    }
    busyAtScan.current = true;
    setShowPlayerSearch(false);
    setPayoutScan({ ...ref, nonce: Date.now() });
    setShowTournamentCashOut(true);
    announceScanFeedback(null, '');
  }, [announceScanFeedback, setShowPlayerSearch]);

  const handleScanResult = async (qrData) => {
    announceScanFeedback('scanning', 'Reading Card...');
    let devices = null;
    const signal = (outcome) => { try { devices?.signalCashierScan?.(outcome); } catch { /* feedback only */ } };
    try {
      devices = await loadCashierDeviceActions();
      const { looksLikeTicket, ticketSummary } = devices;
      const code = devices.extractQrCodeValue(qrData);
      if (!code) {
        announceScanFeedback(null, '');
        resumePendingFlow();
        return;
      }
      if (/^CAGE1-/i.test(code)) { openPayoutScan(code); return; }
      if (/^SAT1\./i.test(code) || /^SAT-[A-Z0-9-]{4,}$/i.test(code)) {
        signal('success');
        announceScanFeedback('success', 'Voucher Verified');
        setShowPlayerSearch(false);
        setPendingVoucherToken(code);
        openCashierFlow(settlePendingLookup('voucher'));
        return;
      }
      const scanRes = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false, accept_ticket: (looksLikeTicket(code) && !anyFlowOpen && !lookupPending()) || undefined }),
      });
      const scanJson = await readJson(scanRes);
      if (scanRes.status === 403) {
        // Terminal compliance refusal (banned / suspended / self-excluded) - NEVER fall through to search!
        signal('failure');
        announceScanFeedback('error', 'Card Refused');
        setMessage({
          type: 'error',
          text: extractErrorMessage(scanJson, 'Member Is Banned, Suspended, Or Self-Excluded'),
        });
        setShowPlayerSearch(false);
        resumePendingFlow('failed');
        return;
      }
      if (scanRes.ok) {
        const { member: scannedMember, ticket } = apiData(scanJson);
        if (scanJson?.success && (scannedMember || ticket)) {
          signal('success');
          announceScanFeedback('success', 'Card Verified');
          if (!ticket) { selectMember(scannedMember, { fromQrScan: true }); return; }
          if (scannedMember) { selectMember(scannedMember); openCashierFlow('register_tournament'); }
          setMessage({ type: 'success', text: ticketSummary(ticket) });
          return;
        }
      }
      signal('failure');
      if (scanRes.status !== 404) {
        announceScanFeedback('error', 'Verification Error');
        setMessage({
          type: 'error',
          text: extractErrorMessage(scanJson, 'Unable To Verify Member Card'),
        });
        setShowPlayerSearch(false);
        resumePendingFlow('failed');
        return;
      }
      announceScanFeedback('error', 'Card Not Found');
      settlePendingLookup('card_not_found');
      setMessage({ type: 'error', text: 'Card Not Found At This Club. Select The Member By Card Number.' });
      setShowPlayerSearch(true);
    } catch {
      signal('failure');
      announceScanFeedback('error', 'Scanner Lookup Failed');
      setMessage({ type: 'error', text: 'Error Looking Up Player' });
      setShowPlayerSearch(false);
      resumePendingFlow('failed');
    }
  };

  const handleScanResultRef = useRef(null);
  handleScanResultRef.current = handleScanResult;

  // Scan-anywhere hardware wedge listener on Cashier Cage
  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      if (seatOrTournModeRef.current) return;
      const parsed = event?.detail;
      if (!parsed) return;
      if (parsed.kind === 'payout_lookup') {
        event.preventDefault();
        openPayoutScan(parsed.raw || parsed.code);
        return;
      }
      const rawVoucher = String(parsed.token || parsed.code || parsed.raw || '').trim();
      if (parsed.kind === 'satellite_voucher' || /^SAT1\./i.test(rawVoucher) || /^SAT-[A-Z0-9-]{4,}$/i.test(rawVoucher)) {
        event.preventDefault();
        announceScanFeedback('success', 'Voucher Scanned');
        setPendingVoucherToken(rawVoucher);
        setSeatOrTournMode('register_tournament');
        return;
      }
      if (parsed.kind !== 'member_card' && parsed.kind !== 'barcode_id') return;
      const code = parsed.code || parsed.raw;
      if (!code || /^STAFF-/i.test(code)) return;
      event.preventDefault();
      handleScanResultRef.current?.(code);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, announceScanFeedback, openPayoutScan]);

  // Select a member from search results or scan
  const anyFlowOpen = Boolean(showBuyIn || showAddTime || showMembership || cageOpMode || seatOrTournMode || showTournamentCashOut || showCancelRegistration || showDrawers);
  busyAtScan.current = anyFlowOpen || Boolean(voidDraft);
  const selectMember = (member, { fromQrScan = false } = {}) => {
    if (!member) {
      setSelectedPlayer(null);
      return;
    }
    if (member._is_staff && member._staff_id === member.id && !member.member_number) {
      setMessage({ type: 'error', text: 'This Staff Record Has No Linked Member Card' });
      return;
    }
    const name = member.name || `${member.first_name || ''} ${member.last_name || ''}`.trim();
    setMessage({ type: 'success', text: `Selected: ${name}` });
    setSelectedPlayer({
      id: member.id,
      member_id: member.id,
      player_name: name,
      user_id: member.user_id || null,
      qr_code: member.qr_code || null,
      membership_tier: member.membership_tier,
      membership_status: member.membership_status,
      membership_expires: member.membership_expires,
      time_balance_minutes: member.time_balance_minutes || 0,
      comp_balance: member.comp_balance || 0,
      comp_lifetime_earned: member.comp_lifetime_earned || 0,
      member_number: member.member_number,
      phone: member.phone,
      photo_url: member.photo_url || null,
      avatar_url: member.avatar_url || null,
      digital_pass_url: member.digital_pass_url || null,
      id_expiry: member.id_expiry || null,
      ...(typeof member.id_expired === 'boolean' ? { id_expired: member.id_expired } : {}),
      is_banned: Boolean(member.is_banned),
      self_excluded: Boolean(member.self_excluded || member.is_self_excluded),
    });
    emitCustomerDisplay({
      title: 'Player Account Ready',
      playerName: name,
      compBalance: member.comp_balance || 0,
      timeRemainingMinutes: showClubFeatures ? member.time_balance_minutes || 0 : null,
      ...(member.digital_pass_url ? { digitalPassUrl: member.digital_pass_url } : {}),
      items: [],
      status: 'active',
    });
    setShowPlayerSearch(false);
    setSearchQuery('');
    setSearchResults([]);
    setSearchError(false);

    const resumed = resumePendingFlow('selected');
    const scanFlow = unpromptedScanFlow({
      fromQrScan,
      resumed,
      anyFlowOpen,
      defaultScanMode,
    });
    if (scanFlow) {
      setScanOpenedDialog(scanFlow === 'register_tournament');
      openCashierFlow(scanFlow);
    }
  };

  const [defaultScanMode, setDefaultScanMode] = useState(() => {
    if (typeof window === 'undefined') return normalizeScanMode(null);
    try {
      return normalizeScanMode(window.localStorage.getItem('commander_cashier_scan_mode_v1'));
    } catch { /* ignore */ }
    return normalizeScanMode(null);
  });

  const handleChangeScanMode = (nextMode) => {
    setDefaultScanMode(nextMode);
    try { window.localStorage.setItem('commander_cashier_scan_mode_v1', nextMode); } catch { /* ignore */ }
  };

  // === Dual-Custody Manager Co-Sign Guard ===
  const isManagerOrOwner = (staff) => hasRole(staff, MANAGER_ROLES);

  const requiresManagerDualCustody = (action) => {
    if (action?.type === 'set_opening_bank' || action?.type === 'id_override') return true;
    const threshold = Number.isFinite(Number(dualCustodyThreshold)) ? Number(dualCustodyThreshold) : 500;
    const payoutThreshold = Number.isFinite(Number(payoutDualCustodyThreshold)) ? Number(payoutDualCustodyThreshold) : 5000;
    if (action?.type === 'void') {
      return (Number(action.details?.amount) || 0) > threshold;
    }
    if (action?.type === 'cage_op') {
      const opType = action.payload?.type;
      if (opType === 'chip_fill' || opType === 'table_credit') {
        return (Number(action.payload?.amount) || 0) > threshold;
      }
      if (opType === 'cash_out') {
        return (Number(action.payload?.amount) || 0) >= payoutThreshold;
      }
    }
    return false;
  };

  // === PIN Logic (C-P0-7: parse server 429/error message BEFORE throwing) ===
  const requestPinFor = async (action) => {
    if (!club.current()) return setMessage({ type: 'error', text: CLUB_CHANGED });
    const needsManager = requiresManagerDualCustody(action);
    if (isPinCached() && (!needsManager || isManagerOrOwner(verifiedStaff))) {
      try {
        await executeAction(action, verifiedStaff);
      } catch (actionErr) {
        console.warn('Action execution error:', actionErr);
        setMessage({ type: 'error', text: 'Transaction Failed, Please Try Again' });
      }
      return;
    }
    if (needsManager && isPinCached() && !isManagerOrOwner(verifiedStaff)) {
      lockPin();
    }
    setDualCustodyRequired(needsManager);
    setPendingAction(action);
    setPinDigits('');
    setPinError(
      action?.type === 'set_opening_bank'
        ? 'Manager Or Owner PIN Required To Save Opening Bank'
        : needsManager && action?.type === 'cage_op' && action.payload?.type === 'cash_out'
          ? `Manager Or Owner PIN Required For Cash-Out From ${formatCurrency(payoutDualCustodyThreshold)}`
          : needsManager
            ? `Manager Or Owner PIN Required Over ${formatCurrency(dualCustodyThreshold)}`
            : ''
    );
    setPinStep(true);
  };

  const handlePinDigit = (d) => {
    if (pinVerifying || pinDigitsRef.current.length >= 4 || !/^\d$/.test(String(d))) return;
    const next = pinDigitsRef.current + String(d);
    pinDigitsRef.current = next;
    setPinDigits(next);
    setPinError('');
  };

  const verifyPinAndExecute = async (digits) => {
    if (!club.current()) return setPinError(CLUB_CHANGED);
    if (pinVerifying) return;
    const clean = String(digits ?? pinDigits).replace(/\D/g, '');
    if (!/^\d{4}$/.test(clean) || clean.length !== 4) {
      setPinError('Enter 4-Digit PIN');
      return;
    }
    setPinVerifying(true);
    setPinError('');
    try {
      const pinRes = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, pin_code: clean, purpose: 'override' }),
      });
      const pinJson = await readJson(pinRes);
      const pinData = apiData(pinJson);
      if (pinRes.status >= 500) {
        setPinError(extractErrorMessage(pinJson, 'Unable To Reach Verification Service. Please Try Again.'));
        setPinVerifying(false);
        return;
      }
      if (!pinRes.ok || !pinJson?.success || !pinData.valid) {
        const errMsg = extractErrorMessage(
          pinJson,
          pinRes.status === 429 ? 'Too Many Attempts, Try Again Later' : 'Invalid PIN'
        );
        setPinError(errMsg);
        setPinDigits('');
        setPinVerifying(false);
        return;
      }

      const staff = pinData.staff;
      if (dualCustodyRequired && !isManagerOrOwner(staff)) {
        lockPin();
        setPinError('Dual-Custody Co-Sign Requires Manager Or Owner PIN');
        setPinDigits('');
        setPinVerifying(false);
        return;
      }
      if (!dualCustodyRequired && !hasRole(staff, CASHIER_ROLES)) {
        lockPin();
        setPinError('Insufficient Role Permissions');
        setPinDigits('');
        setPinVerifying(false);
        return;
      }

      const terminalStaff = getStaffData();
      const shouldCachePin = !(
        (dualCustodyRequired || hasRole(staff, MANAGER_ROLES))
        && !hasRole(terminalStaff, MANAGER_ROLES)
      );
      if (shouldCachePin) {
        setVerifiedStaff(staff);
        setPinCacheExpiry(Date.now() + 5 * 60 * 1000);
      } else {
        lockPin();
      }
      setPinDigits('');
      setPinStep(false);
      setDualCustodyRequired(false);

      try {
        await executeAction(pendingAction, staff);
      } catch (actionErr) {
        console.warn('Action execution error:', actionErr);
        setMessage({ type: 'error', text: 'Transaction Failed, Please Try Again' });
      }
      setPendingAction(null);
    } catch (err) {
      console.warn('PIN verification error:', err);
      setPinError('Network Error, Check Connection');
    }
    setPinVerifying(false);
  };

  usePinPadKeys({
    active: pinStep,
    busy: pinVerifying,
    digits: pinDigits,
    onDigits: (next) => { pinDigitsRef.current = next; setPinDigits(next); setPinError(''); },
    onSubmit: verifyPinAndExecute,
  });

  // === Execute Actions ===
  const executeAction = async (action, staff, idOverride = null) => {
    if (!club.current()) return setMessage({ type: 'error', text: CLUB_CHANGED });
    if (action?.type === 'id_override') return idStop.runOverride(action, staff, executeAction);
    if (['addtime', 'membership'].includes(action) && !showClubFeatures) return;
    if (action === 'buyin') await doBuyIn(staff, idOverride);
    else if (action === 'addtime') await doAddTime(staff, idOverride);
    else if (action === 'membership') await doUpdateMembership(staff, idOverride);
    else if (action?.type === 'cage_op') await doCageOperation(action.payload, staff, idOverride);
    else if (action?.type === 'void') {
      await executeVoid(action.txId, action.voidType, action.details, action.actionLabel, staff, action.reason);
    } else if (action?.type === 'open_drawer_no_sale') {
      await doOpenDrawerNoSale(staff);
    } else if (action?.type === 'set_opening_bank') {
      await doSetOpeningBank(action.amount, staff);
    }
  };

  const doOpenDrawerNoSale = async (staff) => (await loadChipActions()).openDrawerNoSale(staff, { setMessage, actionLoading, setActionLoading });

  const doSetOpeningBank = async (amount, staff) => (await loadChipActions()).saveOpeningBank(amount, staff, {
    venueId, savingOpeningBank, setSavingOpeningBank, pendingBankClearRef, setMessage, fetchData,
  });

  const handleRequestSaveOpeningBank = async (amount, clearDraft) => {
    pendingBankClearRef.current = clearDraft || null;
    await requestPinFor({ type: 'set_opening_bank', amount });
  };

  const {
    unconfirmed, moneyAttemptsRef, clearAttempt, trackAttempt, attemptRecorded,
    networkRetryAttempt, retryingNetworkAttempt, offerNetworkRetry, dismissNetworkRetry, retryNetworkAttempt,
  } = useCashierMoneyAttempts({
    venueId, setMessage, setShowBuyIn, setCageOpMode, setShowAddTime, setShowMembership, setSelectedPlayer,
    receiptOptions, onPrintFailed: setFailedPrintTx, fetchData,
  });

  const doBuyIn = async (staff, idOverride = null) => (await loadChipActions()).recordBuyIn(staff, {
    ...idStop.opts('buyin', idOverride), venueId, showClubFeatures, receiptOptions, setMessage, actionLoading, setActionLoading, selectedPlayer,
    setShowBuyIn, buyInAmount, setBuyInAmount, payMethod, splitTender, setSplitTender,
    activeSession: activePlayerSession, emitCustomerDisplay, fetchData, moneyAttemptsRef,
    trackAttempt, playSuccessSound, showSuccessPopup, onPrintFailed: setFailedPrintTx,
    onNetworkRetryAvailable: offerNetworkRetry,
  });

  const doCageOperation = async (payload, staff, idOverride = null) => (await loadChipActions()).recordCageOperation(payload, staff, {
    ...idStop.opts({ type: 'cage_op', payload }, idOverride), venueId, receiptOptions, setMessage, actionLoading, setActionLoading, setCageOpMode, emitCustomerDisplay,
    fetchData, moneyAttemptsRef, trackAttempt, playSuccessSound, showSuccessPopup,
    onPrintFailed: setFailedPrintTx, onNetworkRetryAvailable: offerNetworkRetry,
  });

  const getSelectedTimeOption = () => {
    if (!selectedTime) return null;
    return TIME_OPTIONS.find(o => o.key === selectedTime)
      || TIME_OPTIONS.find(o => o.minutes === selectedTime)
      || null;
  };

  const doAddTime = async (staff, idOverride = null) => (await loadMemberSales()).sellTime(staff, {
    ...idStop.opts('addtime', idOverride), venueId, receiptOptions, timePricingUnavailable, setMessage, actionLoading, setActionLoading,
    selectedPlayer, setSelectedPlayer, setShowAddTime, setSelectedTime, timePayMethod, emitCustomerDisplay,
    fetchData, getSelectedTimeOption, playSuccessSound, showSuccessPopup,
    onPrintFailed: setFailedPrintTx, onNetworkRetryAvailable: offerNetworkRetry,
  });

  const {
    membershipPromoInput, membershipPromo, membershipQuote, membershipQuoteError, membershipQuoteLoading,
  } = quoteSnapshot;
  const setMembershipQuoteAttempt = (fn) => quoteControllersRef.current.setMembershipQuoteAttempt?.(fn);
  const setMembershipPromoInput = (val) => quoteControllersRef.current.setMembershipPromoInput?.(val);
  const setMembershipPromo = (val) => quoteControllersRef.current.setMembershipPromo?.(val);

  const doUpdateMembership = async (staff, idOverride = null) => (await loadMemberSales()).sellMembership(staff, {
    ...idStop.opts('membership', idOverride), club, venueId, receiptOptions, membershipPricingUnavailable, MEMBERSHIP_TIERS, setMessage, actionLoading,
    setActionLoading, selectedPlayer, setSelectedPlayer, setShowMembership, selectedTier, memberPayMethod,
    emitCustomerDisplay, fetchData, membershipPromo, membershipQuote, membershipQuoteError, playSuccessSound,
    showSuccessPopup, onPrintFailed: setFailedPrintTx, onNetworkRetryAvailable: offerNetworkRetry,
  });

  const handleReprintFailedReceipt = async () => {
    if (!failedPrintTx || reprintingLastReceipt) return;
    setReprintingLastReceipt(true);
    try { await (await loadCashierDeviceActions()).reprintFailedReceipt(failedPrintTx, { receiptOptions, setFailedPrintTx, setMessage }); }
    catch { setMessage({ type: 'error', text: 'Receipt Reprint Failed' }); }
    finally { setReprintingLastReceipt(false); }
  };

  const handleRetryNetworkAttempt = () => { if (!isOffline && club.current()) retryNetworkAttempt(); };

  const voidTransaction = (txId, type, details) => {
    loadVoidAction().catch(() => {});
    setVoidDraft({ txId, type, details });
    setVoidReason('');
  };

  const authorizeVoid = async (event) => {
    event.preventDefault();
    const reason = voidReason.trim();
    if (!voidDraft || !reason || !club.current()) return;
    const { txId, type, details } = voidDraft;
    setVoidDraft(null);
    const txTime = details.created_at ? new Date(details.created_at) : new Date();
    const minutesAgo = (Date.now() - txTime.getTime()) / 60000;
    const isVoid = minutesAgo <= 15;
    const actionLabel = isVoid ? 'Void' : 'Refund';
    const voidAction = { type: 'void', txId, voidType: type, details, actionLabel, reason };
    const needsManager = requiresManagerDualCustody(voidAction);

    if (!isPinCached() || (needsManager && !isManagerOrOwner(verifiedStaff))) {
      if (needsManager && isPinCached() && !isManagerOrOwner(verifiedStaff)) {
        lockPin();
      }
      setDualCustodyRequired(needsManager);
      setPendingAction(voidAction);
      setPinStep(true);
      setPinDigits('');
      setPinError(needsManager ? `Manager Or Owner PIN Required Over ${formatCurrency(dualCustodyThreshold)}` : '');
      return;
    }
    await executeVoid(txId, type, details, actionLabel, verifiedStaff, reason);
  };

  const executeVoid = async (txId, type, details, actionLabel, staff, reason) => {
    let reverseTransaction;
    try {
      ({ reverseTransaction } = await loadVoidAction());
    } catch {
      setMessage({ type: 'error', text: 'Transaction Failed, Please Try Again' });
      return;
    }
    await reverseTransaction(txId, type, details, actionLabel, staff, reason, {
      club, requestConfirm, venueId, venueName, receiptOptions, setMessage, actionLoading, setActionLoading,
      selectedPlayer, setSelectedPlayer, emitCustomerDisplay, fetchData, playSuccessSound, showSuccessPopup,
    });
  };

  const playSuccessSound = () => { playCommanderSuccess(); };

  const showSuccessPopup = ({ title, amount, detail, balance }) => {
    setSuccessOverlay({ title, amount, detail, balance });
    if (successTimerRef.current) clearTimeout(successTimerRef.current);
    successTimerRef.current = setTimeout(() => { setSuccessOverlay(null); }, 3200);
  };

  const handleNfcTap = () => loadCashierDeviceActions()
    .then((m) => m.toggleNfcTap({ nfcListening, stopNfcRef, setNfcListening, setMessage, setShowPlayerSearch, handleScanResult: (value) => handleScanResultRef.current?.(value) }))
    .catch(() => setMessage({ type: 'error', text: 'Unable To Start NFC Reader' }));

  const handleThermalToolbarPrint = () => loadCashierDeviceActions()
    .then((m) => m.runThermalToolbarPrint({ transactions, selectedPlayer, ...receiptOptions, setThermalConnected, setMessage }))
    .catch(() => setMessage({ type: 'error', text: 'Thermal Printer Error' }));

  useEffect(() => () => {
    if (successTimerRef.current) clearTimeout(successTimerRef.current);
    if (scanFeedbackTimerRef.current) clearTimeout(scanFeedbackTimerRef.current);
    if (stopNfcRef.current) {
      stopNfcRef.current();
      stopNfcRef.current = null;
    }
  }, []);

  const openPrintCardFor = (playerObj = null) => {
    setPrintCardInitialPlayer(playerObj);
    setShowPrintCard(true);
  };

  const openPriorityAction = (action) => {
    if (action === 'addtime' && showClubFeatures) { setSelectedTime(null); setShowAddTime(true); }
    else if (action === 'register_tournament') setSeatOrTournMode('register_tournament');
    else if (action === 'membership' && showClubFeatures) {
      setSelectedTier(MEMBERSHIP_TIERS.find(plan => plan.tier === selectedPlayer?.membership_tier)?.planId || null);
      setShowMembership(true);
    } else if (action === 'buyin') { setBuyInAmount(''); setPayMethod('cash'); setSplitTender(null); setShowBuyIn(true); }
    else if (action === 'cash_out') setCageOpMode('cash_out');
    else if (action === 'tournament_cash_out') setShowTournamentCashOut(true);
  };

  const activeStaffId = verifiedStaff?.id || getStaffData()?.id || null;
  const openDrawers = Array.isArray(drawerOverview?.drawers) ? drawerOverview.drawers : [];
  const myOpenDrawer = openDrawers.find(
    (d) => d.mine || (activeStaffId && String(d.staff_id) === String(activeStaffId))
  ) || null;
  const practiceMode = practiceOn();
  const shiftLabel = practiceMode
    ? 'Practice Shift'
    : dayClosed
      ? 'Day Closed'
      : !roomOpen
        ? 'Room Closed'
        : 'Shift Active';
  const shiftTone = practiceMode ? 'practice' : (dayClosed || !roomOpen) ? 'closed' : 'active';
  const heroDrawerLabel = myOpenDrawer
    ? 'My Drawer'
    : openDrawers.length > 0
      ? `${openDrawers.length} ${openDrawers.length === 1 ? 'Drawer Open' : 'Drawers Open'}`
      : '';

  return (
    <PageHeaderSlotContext.Provider value={noImageHeader}>
    <CommanderLayout title="Cashier" backHref="/commander/dashboard">
      <SEOHead title="Commander - Cashier" description="Club Commander Poker Room Management Tool." noindex={true} />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <CashierRuntimeEffects
          messages={messages} setMessages={setMessages} verifiedStaff={verifiedStaff} pinCacheExpiry={pinCacheExpiry}
          onStationNameChange={setStationName} confirmRef={confirmRef} router={router} venueId={venueId} venueName={venueName}
          venueConfiguration={venueConfiguration} pricingLoading={pricingLoading} showClubFeatures={showClubFeatures}
          pendingAction={pendingAction} setPendingAction={setPendingAction} setPinStep={setPinStep}
          setShowAddTime={setShowAddTime} setShowMembership={setShowMembership} setSelectedTime={setSelectedTime}
          setSelectedTier={setSelectedTier} pendingModalRef={pendingModalRef} setSelectedPlayer={setSelectedPlayer}
          openCashierFlow={openCashierFlow} setMessage={setMessage} setPendingVoucherToken={setPendingVoucherToken}
          setSeatOrTournMode={setSeatOrTournMode} voidDraft={voidDraft}
          showPlayerSearch={showPlayerSearch} showBuyIn={showBuyIn} setShowBuyIn={setShowBuyIn}
          cageOpMode={cageOpMode} setCageOpMode={setCageOpMode} showAddTime={showAddTime} showMembership={showMembership}
          seatOrTournMode={seatOrTournMode} showTournamentCashOut={showTournamentCashOut}
          setShowTournamentCashOut={setShowTournamentCashOut} showCancelRegistration={showCancelRegistration}
          showDrawers={showDrawers} showPlayerHistory={showPlayerHistory} setShowPlayerHistory={setShowPlayerHistory}
          showPrintCard={showPrintCard} setShowPrintCard={setShowPrintCard} showComplianceDrawer={showComplianceDrawer}
          setShowComplianceDrawer={setShowComplianceDrawer} showChipFillsDrawer={showChipFillsDrawer}
          showVaultMarkersDrawer={showVaultMarkersDrawer} setDualCustodyRequired={setDualCustodyRequired}
          receiptPreviewTx={receiptPreviewTx} setReceiptPreviewTx={setReceiptPreviewTx} buyInAmount={buyInAmount}
          setBuyInAmount={setBuyInAmount} splitTender={splitTender} setPayMethod={setPayMethod}
          selectedTime={selectedTime} timeOptions={TIME_OPTIONS} selectedTier={selectedTier}
          membershipTiers={MEMBERSHIP_TIERS} pinStep={pinStep} pinVerifying={pinVerifying} pinCached={pinCachedNow}
          onLockPin={lockPin} openPlayerSearchRef={openPlayerSearchRef} closePlayerSearchRef={closePlayerSearchRef}
          selectedPlayer={selectedPlayer} mirrorEmitRef={mirrorEmitRef}
          onThermalConnectedChange={handleThermalConnectedChange} onMembershipQuoteState={handleMembershipQuoteState}
          onOfflineChange={setIsOffline}
        />

        {messages.length > 0 && <CashierMessages messages={messages} dismissMessage={dismissMessage} />}

        <CashierStationShell
          practice={practiceMode} stationName={stationName} shiftLabel={shiftLabel} shiftTone={shiftTone}
          drawerLabel={heroDrawerLabel} pinCached={pinCachedNow} verifiedStaff={verifiedStaff} onLockPin={lockPin}
          thermalConnected={thermalConnected} isOffline={isOffline} failedPrintTx={failedPrintTx}
          reprintingLastReceipt={reprintingLastReceipt} onReprintLastReceipt={handleReprintFailedReceipt}
          onDismissFailedPrint={() => setFailedPrintTx(null)} networkRetryAttempt={networkRetryAttempt}
          retryingNetworkAttempt={retryingNetworkAttempt} onRetryNetworkAttempt={handleRetryNetworkAttempt}
          onDismissNetworkRetry={dismissNetworkRetry}
          onClose={() => { if (!window.__cashierPractice?.outside()) router.push('/commander/dashboard?card=staff'); }}
        >
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" aria-hidden="true" />
          </div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={fetchData} />
        ) : (
          <div className={cashierStyles.workspace}>
            {unconfirmed && (
              <CashierUnconfirmed key={unconfirmed.key} venueId={venueId} attempt={unconfirmed} onRecorded={attemptRecorded}
                onDismiss={() => clearAttempt(unconfirmed.key)} onOpenLog={() => { setToolsOpened(true); setShowMoreTools(true); setShowLog(true); }} />
            )}
            <CashierLiveTournaments venueId={venueId} refreshKey={`${seatOrTournMode || ''}:${showTournamentCashOut}:${showCancelRegistration}`}
              {...tournamentWindows.board} {...tournamentWindows.tournamentKeys} />
            <CobaltCashierActions
              showClubFeatures={showClubFeatures} hasPlayer={Boolean(selectedPlayer)}
              onFindPlayer={() => openPlayerSearch()}
              onAction={openPriorityAction}
              preorderBanner={selectedPlayer && venueId && (
                <CashierPreorderPickupBanner venueId={venueId} venueName={venueName} selectedPlayer={selectedPlayer} onNotify={setMessage} />
              )}
            >
              {selectedPlayer ? (
                <CashierSelectedPlayerCard
                  selectedPlayer={selectedPlayer} activeSession={activePlayerSession}
                  showClubFeatures={showClubFeatures} scanFeedback={scanFeedback}
                  onLoadHistory={loadPlayerHistory}
                  onClearPlayer={() => { setSelectedPlayer(null); emitCustomerDisplay({ clear: true }); }}
                  entriesSlot={(
                    <CashierPlayerEntries venueId={venueId} player={selectedPlayer}
                      refreshKey={`${transactionTotal}:${transactions.filter(tx => tx.voided_at).length}:${showCancelRegistration}:${seatOrTournMode || ''}`}
                      onCancel={openCancelRegistration} liveTournaments={tournamentWindows.liveTournaments}
                      {...tournamentWindows.tournamentKeys} />
                  )}
                />
              ) : (
                <SatinPanel as="section" depth="inset" className={cashierStyles.player} aria-label="Selected Player Status">
                  <div className={cashierStyles.playerEmpty}>
                    <span className={cashierStyles.walkupDot} data-scan-tone={scanFeedback?.tone || undefined} aria-hidden="true" />
                    <span>
                      <strong className={cashierStyles.walkupMode}>Walk-Up Mode</strong>
                      {' · '}
                      {scanFeedback?.text ? <span data-testid="cashier-scan-feedback">{scanFeedback.text}</span> : 'No Player Selected'}
                    </span>
                  </div>
                </SatinPanel>
              )}
            </CobaltCashierActions>

            {!venueMode.known && <div className={cashierStyles.configurationNotice} role="status">
              <span>{pricingLoading ? 'Loading Venue Preferences...' : 'Venue Preferences Are Unavailable.'}</span>
              {!pricingLoading && <SatinButton className="px-3 py-1.5" size="sm" onClick={loadPricing}>Retry Venue Preferences</SatinButton>}
            </div>}

            <div className={cashierStyles.drawer}>
              <CageReconciliationBar
                transactions={transactions} summary={summary} venueId={venueId} businessDate={businessDate}
                showClubFeatures={showClubFeatures} onRefresh={fetchData} refreshing={refreshing}
                drawerOverview={drawerOverview} activeStaffId={activeStaffId} onOpenDrawers={() => setShowDrawers(true)}
                onSaveOpeningBank={handleRequestSaveOpeningBank} savingOpeningBank={savingOpeningBank}
                onNavigateShiftHandoff={() => { if (!window.__cashierPractice?.outside()) router.push('/commander/shift-handoff'); }}
                onNavigateCloseDay={() => { if (!window.__cashierPractice?.outside()) router.push('/commander/close-day'); }}
              />
            </div>
            <PrinterHealthBanner className="mt-3" />
            {venueId && !practiceMode && <OfflineDeskOutboxBanner venueId={venueId} surface="cashier" onSelectCachedMember={selectMember} onNotify={setMessage} onReplayed={fetchData} />}
            {selectedPlayer && venueId && !practiceMode && <MarkerCashoutInterceptBanner venueId={venueId} selectedPlayer={selectedPlayer} onOpenVaultMarkers={() => setShowVaultMarkersDrawer(true)} />}
            {venueId && !practiceMode && <CashierTitle31RadarBanner venueId={venueId} fallbackAlertCount={title31AlertCount} />}
            {venueId && !practiceMode && <CounterfeitSerialRadarBanner venueId={venueId} />}

            {!showMoreTools && (preorderCount > 0 || runnerFillCount > 0 || title31AlertCount > 0) && (
              <CashierOperationalAlerts visible={!showMoreTools} preorderCount={preorderCount} runnerFillCount={runnerFillCount} title31AlertCount={title31AlertCount}
                onOpenPreorders={() => { setToolsOpened(true); setShowMoreTools(true); }} onOpenRunnerFills={() => setShowChipFillsDrawer(true)} onOpenTitle31={() => setShowComplianceDrawer(true)} />
            )}

            <CashierMoreTools expanded={showMoreTools} onToggle={() => { setToolsOpened(true); setShowMoreTools(value => !value); }} alertCount={title31AlertCount}>
              {toolsOpened && (
                <>
                <CashierToolsPanel
                  venueId={venueId} venueName={venueName} emitCustomerDisplay={emitCustomerDisplay}
                  selectedPlayer={selectedPlayer} nfcListening={nfcListening} onNfcTap={handleNfcTap}
                  thermalConnected={thermalConnected} onThermalPrint={handleThermalToolbarPrint}
                  onOpenDrawer={() => requestPinFor({ type: 'open_drawer_no_sale' })} actionLoading={actionLoading}
                  scanMode={defaultScanMode} onScanMode={handleChangeScanMode} alertCount={title31AlertCount}
                  open={{
                    log: showLog, fills: showChipFillsDrawer, vault: showVaultMarkersDrawer, compliance: showComplianceDrawer,
                    leagues: showLeagueEscrowPanel, blindShiftCount: showBlindShiftCount, ...extraTools,
                  }}
                  on={{
                    chipFill: () => setCageOpMode('chip_fill'), tableCredit: () => setCageOpMode('table_credit'),
                    fills: () => setShowChipFillsDrawer(true), cancelRegistration: () => openCancelRegistration(null),
                    leagues: () => setShowLeagueEscrowPanel((prev) => !prev), log: () => setShowLog((prev) => !prev),
                    vault: () => setShowVaultMarkersDrawer(true), blindShiftCount: () => setShowBlindShiftCount((prev) => !prev),
                    compliance: () => setShowComplianceDrawer(true), printCard: () => openPrintCardFor(selectedPlayer),
                    chipRunner: () => toggleExtraTool('chipRunner'), frontMoney: () => toggleExtraTool('frontMoney'),
                    emergencySheet: () => toggleExtraTool('emergencySheet'), unclaimedEscrow: () => toggleExtraTool('unclaimedEscrow'),
                  }}
                />
                {venueId && !practiceMode && (
                  <div className="mt-3 space-y-3" data-testid="cashier-phase6-subpanels">
                    <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Cage Sub-Ledgers">
                      <SatinButton variant={activeCageSubPanel === 'chip_runner' ? 'primary' : 'secondary'} size="sm" role="tab" aria-selected={activeCageSubPanel === 'chip_runner'} data-testid="cashier-tab-chip-runner" onClick={() => setActiveCageSubPanel((cur) => (cur === 'chip_runner' ? null : 'chip_runner'))} className="min-h-[44px] px-3.5 text-xs font-semibold">Chip-Runner Custody</SatinButton>
                      <SatinButton variant={activeCageSubPanel === 'front_money' ? 'primary' : 'secondary'} size="sm" role="tab" aria-selected={activeCageSubPanel === 'front_money'} data-testid="cashier-tab-front-money" onClick={() => setActiveCageSubPanel((cur) => (cur === 'front_money' ? null : 'front_money'))} className="min-h-[44px] px-3.5 text-xs font-semibold">Front-Money &amp; FX</SatinButton>
                      <SatinButton variant="secondary" size="sm" data-testid="cashier-tab-balance-sheet" onClick={() => setShowBalanceSheet(true)} className="min-h-[44px] px-3.5 py-2 text-xs font-semibold">Master Balance Sheet</SatinButton>
                    </div>
                    {activeCageSubPanel === 'chip_runner' && <ChipRunnerPanel venueId={venueId} />}
                    {activeCageSubPanel === 'front_money' && <FrontMoneyPanel venueId={venueId} selectedMemberId={selectedPlayer?.id || ''} />}
                  </div>
                )}
                </>
              )}
              {extraTools.chipRunner && <div className="mt-3"><ChipRunnerPanel venueId={venueId} /></div>}
              {extraTools.frontMoney && <div className="mt-3"><FrontMoneyPanel venueId={venueId} selectedMemberId={selectedPlayer?.id || ''} /></div>}
              {!practiceMode && extraTools.unclaimedEscrow && <div className="mt-3"><UnclaimedEscrowPanel venueId={venueId} onClose={() => toggleExtraTool('unclaimedEscrow')} onRefresh={fetchData} onToast={setMessage} /></div>}
              {!practiceMode && extraTools.emergencySheet && <div className="mt-3"><EmergencyPaperSheet venueId={venueId} /></div>}
              {showBlindShiftCount && <BlindShiftCountModal venueId={venueId} drawerOverview={drawerOverview} onClose={() => setShowBlindShiftCount(false)} onNotify={setMessage} onSubmitted={fetchData} />}
              {showLog && (
                <>
                  {venueId && !practiceMode && <div className="mx-2 mt-2 flex justify-end"><DisputeEvidenceExportButton venueId={venueId} transactionId={transactions[0]?.id || ''} /></div>}
                  <CashierTransactionLogPanel venueId={venueId} businessDate={businessDate} transactions={transactions} totalCount={transactionTotal}
                    onLoadMore={loadMoreTransactions} loadingMore={loadingMoreTransactions} formatCurrency={formatCurrency}
                    onPreviewReceipt={setReceiptPreviewTx} onVoidTransaction={voidTransaction} onExportDisputePacket={!practiceMode ? (tx) => setDisputePacketTx(tx) : undefined} />
                </>
              )}
            </CashierMoreTools>
          </div>
        )}
        </CashierStationShell>

        {cageOpMode && (
          <CageOperationModal
            mode={cageOpMode} venueId={venueId} businessDate={businessDate}
            selectedPlayer={selectedPlayer} activeSession={activePlayerSession}
            payoutDualCustodyThreshold={payoutDualCustodyThreshold}
            onFindPlayer={() => openPlayerSearch(cageOpMode)} onClose={() => setCageOpMode(null)}
            onSubmit={payload => requestPinFor({ type: 'cage_op', payload })} actionLoading={actionLoading}
            isPinCached={pinCachedNow} verifiedStaff={verifiedStaff} onLockPin={lockPin}
          />
        )}

        {(successOverlay || showPlayerSearch || showBuyIn || showAddTime || showMembership || pinStep) && (
          <CashierSecondaryModals
            venueId={venueId} businessDate={businessDate}
            showClubFeatures={showClubFeatures} successOverlay={successOverlay} transactions={transactions}
            showPlayerSearch={showPlayerSearch} searchQuery={searchQuery} setSearchQuery={setSearchQuery}
            searchResults={searchResults} searchLoading={searchLoading} searchLoadedOnce={searchLoadedOnce}
            searchError={searchError} onRetrySearch={() => executeSearch(debouncedSearchQuery)}
            onClosePlayerSearch={closePlayerSearch}
            onScanResult={handleScanResult} onSelectMember={selectMember}
            showBuyIn={showBuyIn} selectedPlayer={selectedPlayer} activeSession={activePlayerSession}
            quickAmounts={QUICK_AMOUNTS}
            buyInAmount={buyInAmount} setBuyInAmount={setBuyInAmount} payMethod={payMethod} setPayMethod={setPayMethod}
            onSplitTenderChange={setSplitTender}
            formatCurrency={formatCurrency} onCloseBuyIn={() => { setShowBuyIn(false); setSplitTender(null); }}
            onFindPlayerForBuyIn={() => { setShowBuyIn(false); openPlayerSearch('buyin'); }}
            showAddTime={showClubFeatures && showAddTime} timeOptions={TIME_OPTIONS}
            selectedTime={selectedTime} setSelectedTime={setSelectedTime}
            timePayMethod={timePayMethod} setTimePayMethod={setTimePayMethod}
            timePricingUnavailable={timePricingUnavailable} showRecentTime={showRecentTime} setShowRecentTime={setShowRecentTime}
            onCloseAddTime={() => setShowAddTime(false)}
            onFindPlayerForAddTime={() => { setShowAddTime(false); openPlayerSearch('addtime'); }}
            timeRateUnavailableLabel="Time Rate Unavailable" retryPricingLabel="Retry Pricing"
            showMembership={showClubFeatures && showMembership} membershipTiers={MEMBERSHIP_TIERS}
            selectedTier={selectedTier} setSelectedTier={setSelectedTier}
            memberPayMethod={memberPayMethod} setMemberPayMethod={setMemberPayMethod}
            membershipQuote={membershipQuote} membershipQuoteError={membershipQuoteError}
            membershipQuoteLoading={membershipQuoteLoading}
            onRetryMembershipQuote={() => setMembershipQuoteAttempt((n) => n + 1)}
            membershipPromoInput={membershipPromoInput} setMembershipPromoInput={setMembershipPromoInput}
            membershipPromo={membershipPromo}
            onApplyMembershipPromo={() => setMembershipPromo(membershipPromoInput.trim().toUpperCase())}
            onClearMembershipPromo={() => { setMembershipPromo(''); setMembershipPromoInput(''); }}
            membershipPricingUnavailable={membershipPricingUnavailable} pricingLoading={pricingLoading}
            showRecentMembership={showRecentMembership} setShowRecentMembership={setShowRecentMembership}
            onCloseMembership={() => setShowMembership(false)}
            onFindPlayerForMembership={() => { setShowMembership(false); openPlayerSearch('membership'); }}
            onLoadHistory={loadPlayerHistory} onRetryPricing={loadPricing} onVoidTransaction={voidTransaction}
            onPrintNewCardFromMembership={() => { setShowMembership(false); openPrintCardFor(selectedPlayer); }}
            pinCached={pinCachedNow} verifiedStaff={verifiedStaff} actionLoading={actionLoading}
            onLockPin={lockPin} onRequestPin={requestPinFor}
            pinStep={pinStep} pinDigits={pinDigits} pinError={pinError} pinVerifying={pinVerifying}
            onPinDigit={handlePinDigit} onPinDelete={() => { setPinDigits(pinDigits.slice(0, -1)); setPinError(''); }}
            onPinSubmit={() => verifyPinAndExecute(pinDigits)}
            onClosePin={() => { if (!pinVerifying) { setPinStep(false); setDualCustodyRequired(false); } }}
          />
        )}

        {showChipFillsDrawer && <ChipFillRunnerDrawer venueId={venueId} venueName={venueName} selectedPlayer={selectedPlayer} onClose={() => setShowChipFillsDrawer(false)} onNotify={setMessage} />}
        {showVaultMarkersDrawer && <CageVaultMarkersDrawer venueId={venueId} venueName={venueName} selectedPlayer={selectedPlayer} onClose={() => setShowVaultMarkersDrawer(false)} onNotify={setMessage} />}
        {showComplianceDrawer && <CageComplianceDrawer venueId={venueId} venueName={venueName} businessDate={businessDate} expectedBank={expectedDrawerCashFromSummary(summary)} selectedPlayer={selectedPlayer} onClose={() => setShowComplianceDrawer(false)} onTitle31Summary={({ ctrCount = 0, mtlCount = 0 }) => { setTitle31AlertCount(ctrCount + mtlCount); }} />}
        {showPlayerHistory && <PlayerHistoryModal player={selectedPlayer} transactions={playerHistory} loading={playerHistoryLoading} onClose={() => setShowPlayerHistory(false)} onPreviewReceipt={tx => setReceiptPreviewTx(tx)} />}
        {receiptPreviewTx && <ThermalReceiptModal transaction={receiptPreviewTx} venueLogoUrl={receiptOptions.venueLogoUrl} onClose={() => setReceiptPreviewTx(null)} onPrintBlocked={() => setMessage({ type: 'error', text: 'Check Print Station Before Reprinting' })} />}
        {disputePacketTx && <DisputeEvidencePacketModal open={Boolean(disputePacketTx)} onClose={() => setDisputePacketTx(null)} venueId={venueId} initialTransactionId={disputePacketTx.id || ''} />}
        {showPrintCard && <PrintMemberCardModal showClubFeatures={showClubFeatures} venueId={venueId} venueName={venueName} initialPlayer={printCardInitialPlayer} onClose={() => setShowPrintCard(false)} onNotify={setMessage} />}
        {seatOrTournMode && <CashierSeatAndTournamentModal showClubFeatures={showClubFeatures} focusTournamentId={tournamentWindows.focus?.id} intent={tournamentWindows.focus?.intent} focusEntry={tournamentWindows.focus?.entry} venueId={venueId} businessDate={businessDate} selectedPlayer={selectedPlayer} initialVoucherToken={pendingVoucherToken} onClearVoucher={() => setPendingVoucherToken('')} onSelectPlayer={selectMember} onClearPlayer={() => setSelectedPlayer(null)} onMirrorDisplay={emitCustomerDisplay} onNotify={setMessage} openedByUnpromptedScan={scanOpenedDialog && seatOrTournMode === 'register_tournament'} onNoOpenTournaments={() => { setSeatOrTournMode(null); setMessage({ type: 'success', text: 'No Open Tournaments - Player Pulled Up' }); }} onClose={() => { setPendingVoucherToken(''); setSeatOrTournMode(null); }} {...idStop.seatProps} />}
        {idStop.dialog}
        {showTournamentCashOut && <CashierTournamentCashOutModal key={venueId} venueId={venueId} selectedPlayer={payoutScan ? null : selectedPlayer} initialEventId={payoutScan?.tournamentId || tournamentWindows.cashOutEventId} payoutScan={payoutScan} onClose={() => setShowTournamentCashOut(false)} onNotify={setMessage} onPaid={fetchData} onMirrorDisplay={emitCustomerDisplay} onOpenTaxConsole={() => { if (!window.__cashierPractice?.outside()) router.push('/commander/reports/tax-compliance'); }} />}
        {showCancelRegistration && <CashierCancelRegistrationModal key={venueId} venueId={venueId} selectedPlayer={selectedPlayer} initial={cancelTarget} onClose={() => setShowCancelRegistration(false)} onNotify={setMessage} onCancelled={fetchData} />}
        {showDrawers && <CashierDrawersModal key={`drawers-${venueId}`} venueId={venueId} onClose={() => { setShowDrawers(false); refreshStationName(); }} onNotify={setMessage} onChanged={fetchData} />}
        {showBalanceSheet && venueId && <MasterCageBalanceSheetModal venueId={venueId} businessDate={businessDate} onClose={() => setShowBalanceSheet(false)} />}
        {voidDraft && <CashierVoidReasonDialog setVoidDraft={setVoidDraft} voidReason={voidReason} setVoidReason={setVoidReason} authorizeVoid={authorizeVoid} />}
      </div>
    </CommanderLayout>
    </PageHeaderSlotContext.Provider>
  );
}
