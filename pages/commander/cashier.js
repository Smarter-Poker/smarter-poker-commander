import { CLUB_CHANGED, useConfirmationClub } from '../../src/lib/commander/clubConfirmation';
/**
 * Cashier Cage & Reconciliation - Table Captain 1:1+
 * /commander/cashier
 *
 * Operations:
 * - Scan / Search Player Card (QR wedge + camera) with persistent Selected Player strip
 * - Live Daily Cage Drawer Reconciliation summary bar (lazy-loaded)
 * - Cash Game Buy-In, Cash-Out, Table Chip Fill, Table Chip Credit
 * - Add Time (with rate-unavailable guard & fresh balance read)
 * - Update Membership (with pricing-unavailable guard)
 * - Tournament Registration shortcut
 * - Type-aware 80mm Thermal Receipt preview & print
 * - Print New Member Card (strictly encodes qr_code || member_number, never UUID)
 * - Atomic PIN-gated Void / Refund via ConfirmDialog
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { Loader2, Printer, History, X } from 'lucide-react';
import { PageHeaderSlotContext } from '@smarter-poker/commander-shared/components/commander/shared/PageHeaderSlot';
import { HARDWARE_SCAN_EVENT } from '../../src/lib/commander/hardwareWedgeState';
import { busEmit } from '../../src/engine/EventBus';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
const LoadError = dynamic(() => import('../../src/components/commander/shared/LoadError'), { ssr: false });
import { SatinButton, SatinPanel } from '../../src/components/commander/shared/Satin';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import useDebounce from '../../src/hooks/useDebounce';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { hasRole, CASHIER_ROLES, MANAGER_ROLES } from '../../src/lib/commander/roleGuard';
import CobaltCashierActions, { CashierMoreTools } from '../../src/components/commander/cashier/CobaltCashierActions';
import CashierStationShell from '../../src/components/commander/cashier/CashierStationShell';
import cashierStyles from '../../src/components/commander/cashier/CobaltCashier.module.css';
const noImageHeader = () => null;
import { extractErrorMessage, practiceOn, staysInPractice, formatCurrency } from '../../src/components/commander/cashier/cashierPageBasics';
import { useCashierPricing } from '../../src/components/commander/cashier/useCashierPricing';
import { usePlayerHistory } from '../../src/components/commander/cashier/usePlayerHistory';
import { useCustomerDisplayMirror } from '../../src/components/commander/cashier/useCustomerDisplayMirror';
import { useCashierShortcuts } from '../../src/components/commander/cashier/useCashierShortcuts';
import { useCashierMoneyAttempts } from '../../src/components/commander/cashier/useCashierMoneyAttempts';
import { useMembershipQuote } from '../../src/components/commander/cashier/useMembershipQuote';
import { useThermalPrinterLink } from '../../src/components/commander/cashier/useThermalPrinterLink';
const loadChipActions = () => import('../../src/components/commander/cashier/cashierChipActions');
const loadMemberSales = () => import('../../src/components/commander/cashier/cashierMemberSales');
const CashierMessages = dynamic(() => import('../../src/components/commander/cashier/CashierMessages'), { ssr: false });
const CashierCameraView = dynamic(() => import('../../src/components/commander/cashier/CashierCameraView'), { ssr: false });
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { usePinPadKeys } from '../../src/lib/commander/usePinPadKeys';
import { apiData, asArray, asObject, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import { IDLE_LOOKUP, canOpenFlow, dismissCashierMessage, expireCashierMessages, flowSurface, nextCashierMessageExpiry, normalizeScanMode, parseCashierDeepLink, pushCashierMessage, settleLookup, startLookup, unpromptedScanFlow, withoutClubOnlyTarget, mergeLedgerPages } from '../../src/lib/commander/cashierFlow';

import { expectedDrawerCashFromSummary } from '../../src/lib/commander/expectedDrawerCash';
import { isMemberIdExpired } from '../../src/lib/commander/memberIdExpired';
const loadVoidAction = () => import('../../src/components/commander/cashier/cashierVoidAction');
const loadCashierDeviceActions = () => import('../../src/components/commander/cashier/cashierDeviceActions');
const playCommanderSuccess = () => {
  import('../../src/lib/commander/soundEngine')
    .then((m) => m.playSuccess?.())
    .catch(() => {});
};

// Heavy P1 modals & reconciliation bar lazy-loaded to keep /commander/cashier well under 203.7 kB
const CageReconciliationBar = dynamic(
  () => import('../../src/components/commander/cashier/CageReconciliationBar'),
  { ssr: false }
);
const CageOperationModal = dynamic(
  () => import('../../src/components/commander/cashier/CageOperationModal'),
  { ssr: false }
);
const ThermalReceiptModal = dynamic(
  () => import('../../src/components/commander/cashier/ThermalReceiptModal'),
  { ssr: false }
);
const PrintMemberCardModal = dynamic(
  () => import('../../src/components/commander/cashier/PrintMemberCardModal'),
  { ssr: false }
);
const CashierSeatAndTournamentModal = dynamic(
  () => import('../../src/components/commander/cashier/CashierSeatAndTournamentModal'),
  { ssr: false }
);
const CashierTournamentCashOutModal = dynamic(
  () => import('../../src/components/commander/cashier/CashierTournamentCashOutModal'),
  { ssr: false }
);
const CashierDrawersModal = dynamic(
  () => import('../../src/components/commander/cashier/CashierDrawersModal'),
  { ssr: false, loading: () => null }
);
const CashierToolsPanel = dynamic(
  () => import('../../src/components/commander/cashier/CashierToolsPanel'),
  { ssr: false, loading: () => null }
);
const CashierPlayerEntries = dynamic(
  () => import('../../src/components/commander/cashier/CashierPlayerEntries'),
  { ssr: false, loading: () => null }
);
const CashierUnconfirmed = dynamic(
  () => import('../../src/components/commander/cashier/CashierUnconfirmed'),
  { ssr: false, loading: () => null }
);
const CashierVoidReasonDialog = dynamic(
  () => import('../../src/components/commander/cashier/CashierVoidReasonDialog'),
  { ssr: false }
);
const CashierCancelRegistrationModal = dynamic(
  () => import('../../src/components/commander/cashier/CashierCancelRegistrationModal'),
  { ssr: false }
);
const PlayerHistoryModal = dynamic(
  () => import('../../src/components/commander/cashier/PlayerHistoryModal'),
  { ssr: false }
);
const CashierSecondaryModals = dynamic(
  () => import('../../src/components/commander/cashier/CashierSecondaryModals'),
  { ssr: false }
);
const CageComplianceDrawer = dynamic(
  () => import('../../src/components/commander/cashier/CageComplianceDrawer'),
  { ssr: false }
);
const ChipFillRunnerDrawer = dynamic(
  () => import('../../src/components/commander/cashier/ChipFillRunnerDrawer'),
  { ssr: false }
);
const CageVaultMarkersDrawer = dynamic(
  () => import('../../src/components/commander/cashier/CageVaultMarkersDrawer'),
  { ssr: false }
);
const CashierPreorderPickupBanner = dynamic(
  () => import('../../src/components/commander/cashier/CashierPreorderPickupBanner'),
  { ssr: false }
);
const PrinterHealthBanner = dynamic(
  () => import('../../src/components/commander/print/PrinterHealthBanner'),
  { ssr: false }
);

const QUICK_AMOUNTS = [50, 100, 200, 300, 500, 1000];
export default function Cashier() {
  const club = useConfirmationClub();
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-cashier'); }, []);

  const [transactions, setTransactions] = useState([]);
  const [transactionTotal, setTransactionTotal] = useState(0);
  const [loadingMoreTransactions, setLoadingMoreTransactions] = useState(false);
  // True once Load More has added older rows; a refresh then merges instead of replacing.
  const olderPagesLoadedRef = useRef({ date: '', loaded: false });
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const {
    venueConfiguration, venueMode, showClubFeatures, receiptOptions, dualCustodyThreshold,
    timePricingUnavailable, membershipPricingUnavailable, pricingLoading, loadPricing, TIME_OPTIONS,
    MEMBERSHIP_TIERS,
  } = useCashierPricing({ venueId, venueName });
  const [businessDate, setBusinessDate] = useState('');
  // Cashier messages, newest first. An error or warning stays until dismissed;
  // a success clears itself and never removes an unread error.
  const [messages, setMessages] = useState([]);
  const messageSeqRef = useRef(0);
  const setMessage = useCallback((next) => {
    if (!next) return;
    messageSeqRef.current += 1;
    const id = `m${messageSeqRef.current}`;
    setMessages((stack) => pushCashierMessage(stack, next, { id, now: Date.now() }));
  }, []);
  const dismissMessage = (id) => setMessages((stack) => dismissCashierMessage(stack, id));
  const [actionLoading, setActionLoading] = useState(false);
  const [voidDraft, setVoidDraft] = useState(null);
  const [voidReason, setVoidReason] = useState('');
  const [showLog, setShowLog] = useState(false);
  const [showMoreTools, setShowMoreTools] = useState(false);
  const [successOverlay, setSuccessOverlay] = useState(null);
  const [showRecentTime, setShowRecentTime] = useState(false);
  const [showRecentMembership, setShowRecentMembership] = useState(false);

  // Scanner
  const [scanning, setScanning] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const successTimerRef = useRef(null);
  // Selected player (persistent strip)
  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const selectedPlayerIdRef = useRef(null);
  useEffect(() => {
    selectedPlayerIdRef.current = selectedPlayer?.id || null;
  }, [selectedPlayer?.id]);

  // Player Search
  const [showPlayerSearch, setShowPlayerSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchError, setSearchError] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadedOnce, setSearchLoadedOnce] = useState(false);
  const debouncedSearchQuery = useDebounce(searchQuery, 300);
  // The flow a player lookup returns to. Owned by src/lib/commander/cashierFlow.js.
  const pendingModalRef = useRef(IDLE_LOOKUP);

  // Modals
  const [showBuyIn, setShowBuyIn] = useState(false);
  const [cageOpMode, setCageOpMode] = useState(null); // 'cash_out' | 'chip_fill' | 'table_credit' | null
  const [showAddTime, setShowAddTime] = useState(false);
  const [showMembership, setShowMembership] = useState(false);
  const [seatOrTournMode, setSeatOrTournMode] = useState(null); // null | 'seat_cash' | 'register_tournament'
  // True while Tournament Registration is open because of a card read nobody asked for.
  const [scanOpenedDialog, setScanOpenedDialog] = useState(false);
  useEffect(() => { if (!seatOrTournMode) setScanOpenedDialog(false); }, [seatOrTournMode]);
  const [showTournamentCashOut, setShowTournamentCashOut] = useState(false);
  const [showCancelRegistration, setShowCancelRegistration] = useState(false);
  const [showDrawers, setShowDrawers] = useState(false);
  // Set when the dialog is opened from the player card: { tournamentId, entryId }.
  const [cancelTarget, setCancelTarget] = useState(null);
  const openCancelRegistration = (target) => { setCancelTarget(target); setShowCancelRegistration(true); };
  // The tools load on first use and then stay mounted, so a half-typed pre-order survives closing them.
  const [toolsOpened, setToolsOpened] = useState(false);
  const {
    showPlayerHistory, setShowPlayerHistory, playerHistory, playerHistoryLoading, loadPlayerHistory,
  } = usePlayerHistory({ venueId, setMessage, selectedPlayer });
  const [showPrintCard, setShowPrintCard] = useState(false);
  const [showComplianceDrawer, setShowComplianceDrawer] = useState(false);
  const [showChipFillsDrawer, setShowChipFillsDrawer] = useState(false);
  const [showVaultMarkersDrawer, setShowVaultMarkersDrawer] = useState(false);
  const [showLeagueEscrowPanel, setShowLeagueEscrowPanel] = useState(false);
  const [nfcListening, setNfcListening] = useState(false);
  const stopNfcRef = useRef(null);

  const { thermalConnected, setThermalConnected } = useThermalPrinterLink();
  const [title31AlertCount, setTitle31AlertCount] = useState(0);
  const [dualCustodyRequired, setDualCustodyRequired] = useState(false);
  const [printCardInitialPlayer, setPrintCardInitialPlayer] = useState(null);
  const [receiptPreviewTx, setReceiptPreviewTx] = useState(null);
  // Buy-In form
  const [buyInAmount, setBuyInAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');

  // Add Time form
  const [selectedTime, setSelectedTime] = useState(null);
  const [timePayMethod, setTimePayMethod] = useState('cash');

  // Membership form
  const [selectedTier, setSelectedTier] = useState(null);
  const [memberPayMethod, setMemberPayMethod] = useState('cash');
  // PIN verification
  const [pinStep, setPinStep] = useState(false);
  const [pinDigits, setPinDigits] = useState('');
  const pinDigitsRef = useRef('');
  pinDigitsRef.current = pinDigits;
  const [pinError, setPinError] = useState('');
  const [pinVerifying, setPinVerifying] = useState(false);
  const [verifiedStaff, setVerifiedStaff] = useState(null);
  const [pinCacheExpiry, setPinCacheExpiry] = useState(0);
  const [pendingAction, setPendingAction] = useState(null);

  const isPinCached = () => Boolean(verifiedStaff && Date.now() < pinCacheExpiry);
  const lockPin = () => { setVerifiedStaff(null); setPinCacheExpiry(0); };

  const { emitCustomerDisplay } = useCustomerDisplayMirror({
    venueId, venueName, showClubFeatures, selectedPlayer, showBuyIn, receiptPreviewTx, buyInAmount,
  });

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
      } else if (!session) {
        setLoading(false);
        router.replace('/commander/login?redirect=/commander/cashier');
      } else {
        setLoading(false);
        setLoadError('Venue Session Missing, Please Sign In Again');
      }
    } catch (e) {
      console.warn('[Cashier] Auth read error:', e?.message || e);
      setLoading(false);
      router.replace('/commander/login?redirect=/commander/cashier');
    }
  }, [router]);

  // Assigned on every render below, beside the functions they hold.
  const openPlayerSearchRef = useRef(null);
  const closePlayerSearchRef = useRef(null);
  const cancelScanRef = useRef(null);
  useCashierShortcuts({
    showClubFeatures, voidDraft, scanning, showPlayerSearch, showBuyIn, setShowBuyIn, cageOpMode, setCageOpMode,
    showAddTime, setShowAddTime, showMembership, setShowMembership, seatOrTournMode, setSeatOrTournMode,
    showTournamentCashOut, showCancelRegistration, showDrawers, showPlayerHistory, setShowPlayerHistory,
    showPrintCard, setShowPrintCard, showComplianceDrawer, setShowComplianceDrawer, showChipFillsDrawer,
    showVaultMarkersDrawer, setDualCustodyRequired, receiptPreviewTx, setReceiptPreviewTx, setBuyInAmount,
    setPayMethod, setSelectedTime, pinStep, setPinStep, pinVerifying, openPlayerSearchRef, closePlayerSearchRef,
    cancelScanRef,
  });

  const fetchData = useCallback(async () => {
    if (!venueId) return;
    setRefreshing(true);
    try {
      const txRes = await commanderFetch(
        `/api/commander/cashier?venue_id=${venueId}&date=today&limit=200`,
        {}
      );
      const txJson = await readJson(txRes);
      if (apiFailed(txRes, txJson)) {
        setLoadError(apiError(txRes, txJson, 'Cashier'));
        return;
      }

      const today = txJson.business_date;
      setBusinessDate(today || '');
      setLoadError(null);
      const firstPage = asArray(txJson?.data);
      const older = olderPagesLoadedRef.current;
      if (older.loaded && older.date === (today || '')) {
        // Older pages are on screen: keep them, one row per id, newest first.
        setTransactions(prev => mergeLedgerPages(prev, firstPage));
      } else {
        olderPagesLoadedRef.current = { date: today || '', loaded: false };
        setTransactions(firstPage);
      }
      setTransactionTotal(Number(txJson?.total_count) || 0);
      setSummary(asObject(txJson?.summary));

      // Non-blocking Title 31 active alert badge count
      try {
        const t31Res = await commanderFetch(
          `/api/commander/cashier/title31?venue_id=${venueId}&date=${today}`,
          {}
        );
        const t31Json = await readJson(t31Res);
        if (t31Res.ok && t31Json?.success) {
          const t31Data = apiData(t31Json);
          setTitle31AlertCount((Number(t31Data.ctr_count) || 0) + (Number(t31Data.mtl_count) || 0));
        }
      } catch {
        /* ignore background Title 31 badge refresh failure */
      }

      // Refresh selectedPlayer with latest server balances (outside React state updater)
      const activePlayerId = selectedPlayerIdRef.current;
      if (activePlayerId && !String(activePlayerId).startsWith('wl-')) {
        try {
          const mRes = await commanderFetch(
            `/api/commander/members/${encodeURIComponent(activePlayerId)}?venue_id=${venueId}`,
            {}
          );
          const mJson = await readJson(mRes);
          if (mRes.ok && mJson?.success) {
            const payload = apiData(mJson);
            const m = payload.member || payload;
            if (m?.id) {
              setSelectedPlayer(p => p?.id === m.id ? {
                ...p,
                qr_code: m.qr_code || p.qr_code || null,
                member_number: m.member_number || p.member_number || null,
                time_balance_minutes: m.time_balance_minutes || 0,
                comp_balance: m.comp_balance || 0,
                comp_lifetime_earned: m.comp_lifetime_earned || 0,
                membership_tier: m.membership_tier,
                membership_status: m.membership_status,
                membership_expires: m.membership_expires,
                id_expiry: m.id_expiry ?? p.id_expiry ?? null,
                ...(typeof m.id_expired === 'boolean' ? { id_expired: m.id_expired } : {}),
              } : p);
            }
          }
        } catch {
          /* ignore background refresh failure */
        }
      }
    } catch (err) {
      console.warn('[Cashier] Fetch error:', err);
      setLoadError('Could Not Load Cashier Transactions');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [venueId]);

  // Transaction Log paging: the next page of the same business day, after the
  // rows already on screen (GET /cashier `offset`). Rows are merged by id.
  const loadMoreTransactions = async () => {
    if (!venueId || !businessDate || loadingMoreTransactions) return;
    setLoadingMoreTransactions(true);
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId), date: businessDate, limit: '200', offset: String(transactions.length),
      });
      const res = await commanderFetch(`/api/commander/cashier?${qs.toString()}`, {});
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setMessage({ type: 'error', text: apiError(res, json, 'Cashier') });
        return;
      }
      if (json.business_date && json.business_date !== businessDate) {
        // The business day rolled over while this screen was open.
        olderPagesLoadedRef.current = { date: '', loaded: false };
        fetchData();
        return;
      }
      olderPagesLoadedRef.current = { date: businessDate, loaded: true };
      setTransactions(prev => mergeLedgerPages(prev, asArray(json?.data)));
      const total = Number(json?.page?.total ?? json?.total_count);
      if (Number.isFinite(total)) setTransactionTotal(total);
    } catch {
      setMessage({ type: 'error', text: 'Could Not Load More Transactions' });
    } finally {
      setLoadingMoreTransactions(false);
    }
  };

  useEffect(() => {
    if (showClubFeatures) return;
    setShowAddTime(false);
    setShowMembership(false);
    setSelectedTime(null);
    setSelectedTier(null);
    pendingModalRef.current = withoutClubOnlyTarget(pendingModalRef.current);
    if (['addtime', 'membership'].includes(pendingAction)) {
      setPendingAction(null);
      setPinStep(false);
    }
  }, [showClubFeatures, pendingAction]);

  useEffect(() => { fetchData(); }, [fetchData]);
  useEffect(() => { loadPricing(); }, [loadPricing]);

  // Commander Data Bus - C-P0-8: wrapped callback + includes 'settings' for live price sync
  useCommanderSync(
    practiceOn() ? null : venueId,
    () => {
      fetchData();
      loadPricing();
    },
    { entities: ['members', 'tables', 'games', 'settings'] }
  );

  // URL param handler (?action=addtime|buy_time|membership|cashout|register_tournament&member_id=UUID).
  // The link carries the member id only, never a name (browser history, server logs).
  useEffect(() => {
    if (!router.isReady || !venueId) return;
    // A link that names only the member (global search "Cashier") selects that player and opens nothing.
    const intent = parseCashierDeepLink(router.query);
    if (!intent) return;
    const resolvedMemberId = intent.memberId;
    const needsClub = intent.needsClubFeatures;
    if (needsClub && (!venueConfiguration || venueConfiguration.venueId !== venueId || pricingLoading)) return;
    if (needsClub && !showClubFeatures) {
      router.replace('/commander/cashier', undefined, { shallow: true });
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await commanderFetch(
          `/api/commander/members/${encodeURIComponent(resolvedMemberId)}?venue_id=${venueId}`,
          {}
        );
        const json = await readJson(res);
        if (!cancelled && !apiFailed(res, json)) {
          const payload = apiData(json);
          const m = payload.member || payload;
          if (m?.id) {
            const name = `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member';
            setSelectedPlayer({
              id: m.id,
              member_id: m.id,
              player_name: name,
              user_id: m.user_id || null,
              qr_code: m.qr_code || null,
              membership_tier: m.membership_tier,
              membership_status: m.membership_status,
              membership_expires: m.membership_expires,
              time_balance_minutes: m.time_balance_minutes || 0,
              comp_balance: m.comp_balance || 0,
              comp_lifetime_earned: m.comp_lifetime_earned || 0,
              member_number: m.member_number,
              phone: m.phone,
              id_expiry: m.id_expiry || null,
              ...(typeof m.id_expired === 'boolean' ? { id_expired: m.id_expired } : {}),
            });
            if (intent.flow === 'addtime') setSelectedTime(null);
            if (intent.flow) openCashierFlow(intent.flow);
          } else {
            setMessage({ type: 'error', text: 'Could Not Load That Member. Find The Player Here.' });
          }
        } else if (!cancelled) {
          setMessage({ type: 'error', text: extractErrorMessage(json, 'Could Not Load That Member. Find The Player Here.') });
        }
      } catch (err) {
        console.warn('[Cashier] Auto-load member error:', err);
        if (!cancelled) setMessage({ type: 'error', text: 'Could Not Load That Member. Find The Player Here.' });
      }
      if (!cancelled) {
        router.replace('/commander/cashier', undefined, { shallow: true });
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [router.isReady, venueId, router.query.action, router.query.member_id, router.query.memberId, venueConfiguration, pricingLoading, showClubFeatures]); // eslint-disable-line react-hooks/exhaustive-deps

  // QR Scanner
  const startScan = async () => {
    setScanning(true);
    try {
      const { startCardCamera } = await loadCashierDeviceActions();
      await startCardCamera({
        streamRef,
        videoRef,
        handleScanResult: (val) => handleScanResultRef.current?.(val),
      });
    } catch (err) {
      console.warn('Camera Error:', err);
      setMessage({ type: 'error', text: 'Camera Access Denied Or Unavailable' });
      cancelScan();
    }
  };

  const stopScan = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setScanning(false);
  };

  /**
   * The flow a player lookup was started from (Find Player inside Buy In, Add
   * Time, Tournament Registration and so on) is held in pendingModalRef until
   * the lookup ends. Every way a lookup can end goes through one of these two
   * helpers, so a finished or abandoned lookup always returns to the flow it
   * came from and can never leave a stale target behind to hijack a later,
   * unrelated scan.
   */
  const openCashierFlow = (flow) => {
    if (!canOpenFlow(flow, { showClubFeatures })) return false;
    const target = flowSurface(flow);
    if (target.surface === 'buyin') setShowBuyIn(true);
    else if (target.surface === 'cage_op') setCageOpMode(target.value);
    else if (target.surface === 'addtime') setShowAddTime(true);
    else if (target.surface === 'membership') {
      setSelectedTier(null);
      setShowMembership(true);
    } else setSeatOrTournMode(target.value);
    return true;
  };

  // The one place a lookup is settled: the module decides the next state and
  // what (if anything) to reopen; the target is cleared on every real exit.
  const settlePendingLookup = (outcome) => {
    const settled = settleLookup(pendingModalRef.current, outcome, { showClubFeatures });
    pendingModalRef.current = settled.state;
    return settled.resume;
  };

  const resumePendingFlow = (outcome = 'cancelled') => {
    const flow = settlePendingLookup(outcome);
    return flow ? openCashierFlow(flow) : false;
  };

  const openPlayerSearch = (returnTo = null) => {
    pendingModalRef.current = startLookup(returnTo);
    setShowPlayerSearch(true);
  };
  openPlayerSearchRef.current = openPlayerSearch;

  const closePlayerSearch = () => {
    setShowPlayerSearch(false);
    setSearchQuery('');
    setSearchResults([]);
    setSearchError(false);
    resumePendingFlow();
  };
  closePlayerSearchRef.current = closePlayerSearch;

  const cancelScan = () => {
    stopScan();
    resumePendingFlow();
  };
  cancelScanRef.current = cancelScan;

  const handleScanResult = async (qrData) => {
    stopScan();
    // Tone and vibration for the outcome (scanFeedbackTone.js). The module is
    // the one this read already loads, so it adds nothing to the first load.
    let devices = null;
    const signal = (outcome) => { try { devices?.signalCashierScan?.(outcome); } catch { /* feedback only */ } };
    try {
      devices = await loadCashierDeviceActions();
      const code = devices.extractQrCodeValue(qrData);
      if (!code) {
        resumePendingFlow();
        return;
      }
      if (/^SAT1\./i.test(code) || /^SAT-[A-Z0-9-]{4,}$/i.test(code)) {
        signal('success');
        setShowPlayerSearch(false);
        setPendingVoucherToken(code);
        openCashierFlow(settlePendingLookup('voucher'));
        return;
      }
      const scanRes = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
      });
      const scanJson = await readJson(scanRes);
      if (scanRes.status === 403) {
        // Terminal compliance refusal (banned / suspended / self-excluded) — NEVER fall through to search!
        signal('failure');
        setMessage({
          type: 'error',
          text: extractErrorMessage(scanJson, 'Member Is Banned, Suspended, Or Self-Excluded'),
        });
        setShowPlayerSearch(false);
        resumePendingFlow('failed');
        return;
      }
      if (scanRes.ok) {
        const scannedMember = apiData(scanJson).member;
        if (scanJson?.success && scannedMember) {
          signal('success');
          selectMember(scannedMember, { fromQrScan: true });
          return;
        }
      }
      signal('failure');
      if (scanRes.status !== 404) {
        setMessage({
          type: 'error',
          text: extractErrorMessage(scanJson, 'Unable To Verify Member Card'),
        });
        setShowPlayerSearch(false);
        resumePendingFlow('failed');
        return;
      }
      // Not found: keep the originating flow pending and let staff pick the member by hand.
      settlePendingLookup('card_not_found');
      setMessage({ type: 'error', text: 'Card Not Found At This Club. Select The Member By Card Number.' });
      setShowPlayerSearch(true);
    } catch {
      signal('failure');
      setMessage({ type: 'error', text: 'Error Looking Up Player' });
      setShowPlayerSearch(false);
      resumePendingFlow('failed');
    }
  };

  const handleScanResultRef = useRef(null);
  handleScanResultRef.current = handleScanResult;
  const [pendingVoucherToken, setPendingVoucherToken] = useState('');

  // Auto-open Satellite Voucher redemption when routed via ?voucher=<token>
  useEffect(() => {
    if (!router.isReady || !venueId) return;
    const qVoucher = typeof router.query?.voucher === 'string' ? router.query.voucher.trim() : '';
    if (!qVoucher) return;
    setPendingVoucherToken(qVoucher);
    setSeatOrTournMode('register_tournament');
    router.replace('/commander/cashier', undefined, { shallow: true }).catch(() => {});
  }, [router.isReady, router.query?.voucher, venueId, router]);

  // Scan-anywhere hardware wedge listener on Cashier Cage
  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      if (seatOrTournModeRef.current) return;
      const parsed = event?.detail;
      if (!parsed) return;
      const rawVoucher = String(parsed.token || parsed.code || parsed.raw || '').trim();
      if (parsed.kind === 'satellite_voucher' || /^SAT1\./i.test(rawVoucher) || /^SAT-[A-Z0-9-]{4,}$/i.test(rawVoucher)) {
        event.preventDefault();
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
  }, [venueId]);

  // Select a member from search results or scan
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
    // A scan that was not started from inside an action follows the per-station
    // default scan action (Tournament Registration unless the station chose another).
    const scanFlow = unpromptedScanFlow({
      fromQrScan,
      resumed,
      anyFlowOpen: Boolean(showBuyIn || showAddTime || showMembership || cageOpMode || seatOrTournMode || showTournamentCashOut || showCancelRegistration || showDrawers),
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

  // Manual player search. A refused or failed search is an error state with a
  // retry, never an empty result list ("No Players Found" would be a lie).
  const searchSeqRef = useRef(0);
  const executeSearch = useCallback(async (query) => {
    if (!venueId) return;
    const seq = searchSeqRef.current + 1;
    searchSeqRef.current = seq;
    setSearchLoading(true);
    try {
      const params = query ? `q=${encodeURIComponent(query)}&` : '';
      const res = await commanderFetch(`/api/commander/members/search?${params}venue_id=${venueId}&limit=15`, {});
      const json = await readJson(res);
      if (seq !== searchSeqRef.current) return;
      if (apiFailed(res, json)) {
        setSearchResults([]);
        setSearchError(true);
        return;
      }
      setSearchResults(asArray(json?.data));
      setSearchError(false);
    } catch {
      if (seq !== searchSeqRef.current) return;
      setSearchResults([]);
      setSearchError(true);
    } finally {
      if (seq === searchSeqRef.current) {
        setSearchLoading(false);
        setSearchLoadedOnce(true);
      }
    }
  }, [venueId]);

  useEffect(() => {
    if (showPlayerSearch && venueId) {
      executeSearch(debouncedSearchQuery);
    }
  }, [debouncedSearchQuery, showPlayerSearch, venueId, executeSearch]);

  // === Dual-Custody Manager Co-Sign Guard ===
  const isManagerOrOwner = (staff) => hasRole(staff, MANAGER_ROLES);

  const requiresManagerDualCustody = (action) => {
    const threshold = Number.isFinite(Number(dualCustodyThreshold)) ? Number(dualCustodyThreshold) : 500;
    if (action?.type === 'void') {
      return (Number(action.details?.amount) || 0) > threshold;
    }
    if (action?.type === 'cage_op') {
      const opType = action.payload?.type;
      if (opType === 'chip_fill' || opType === 'table_credit') {
        return (Number(action.payload?.amount) || 0) > threshold;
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
    setPinError(needsManager ? `Manager Or Owner PIN Required Over ${formatCurrency(dualCustodyThreshold)}` : '');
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
  const executeAction = async (action, staff) => {
    if (!club.current()) return setMessage({ type: 'error', text: CLUB_CHANGED });
    if (['addtime', 'membership'].includes(action) && !showClubFeatures) return;
    if (action === 'buyin') await doBuyIn(staff);
    else if (action === 'addtime') await doAddTime(staff);
    else if (action === 'membership') await doUpdateMembership(staff);
    else if (action?.type === 'cage_op') await doCageOperation(action.payload, staff);
    else if (action?.type === 'void') {
      await executeVoid(action.txId, action.voidType, action.details, action.actionLabel, staff, action.reason);
    } else if (action?.type === 'open_drawer_no_sale') {
      await doOpenDrawerNoSale(staff);
    }
  };

  const doOpenDrawerNoSale = async (staff) => (await loadChipActions()).openDrawerNoSale(staff, { setMessage, actionLoading, setActionLoading });

  const { unconfirmed, moneyAttemptsRef, rememberUnconfirmed, trackAttempt, attemptRecorded } = useCashierMoneyAttempts({ venueId, setMessage, setShowBuyIn, setCageOpMode, fetchData });

  const doBuyIn = async (staff) => (await loadChipActions()).recordBuyIn(staff, {
    venueId, showClubFeatures, receiptOptions, setMessage, actionLoading, setActionLoading, selectedPlayer,
    setShowBuyIn, buyInAmount, setBuyInAmount, payMethod, emitCustomerDisplay, fetchData, moneyAttemptsRef,
    trackAttempt, playSuccessSound, showSuccessPopup,
  });

  const doCageOperation = async (payload, staff) => (await loadChipActions()).recordCageOperation(payload, staff, {
    venueId, receiptOptions, setMessage, actionLoading, setActionLoading, setCageOpMode, emitCustomerDisplay,
    fetchData, moneyAttemptsRef, trackAttempt, playSuccessSound, showSuccessPopup,
  });

  // Resolve selected time option by unique key (prevents duplicate-duration collisions)
  const getSelectedTimeOption = () => {
    if (!selectedTime) return null;
    return TIME_OPTIONS.find(o => o.key === selectedTime)
      || TIME_OPTIONS.find(o => o.minutes === selectedTime)
      || null;
  };

  const doAddTime = async (staff) => (await loadMemberSales()).sellTime(staff, {
    venueId, receiptOptions, timePricingUnavailable, setMessage, actionLoading, setActionLoading,
    selectedPlayer, setSelectedPlayer, setShowAddTime, setSelectedTime, timePayMethod, emitCustomerDisplay,
    fetchData, getSelectedTimeOption, playSuccessSound, showSuccessPopup,
  });

  // Update Membership (C-P0-2 & C-P0-3)

  const {
    membershipPromoInput, setMembershipPromoInput, membershipPromo, setMembershipPromo, membershipQuote,
    membershipQuoteError, membershipQuoteLoading, setMembershipQuoteAttempt,
  } = useMembershipQuote({ venueId, selectedPlayer, showMembership, selectedTier });

  const doUpdateMembership = async (staff) => (await loadMemberSales()).sellMembership(staff, {
    club, venueId, receiptOptions, membershipPricingUnavailable, MEMBERSHIP_TIERS, setMessage, actionLoading,
    setActionLoading, selectedPlayer, setSelectedPlayer, setShowMembership, selectedTier, memberPayMethod,
    emitCustomerDisplay, fetchData, membershipPromo, membershipQuote, membershipQuoteError, playSuccessSound,
    showSuccessPopup,
  });

  // Void or Refund a transaction
  const voidTransaction = (txId, type, details) => {
    loadVoidAction().catch(() => {}); // in hand before the reason is typed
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
      // Nothing was sent: the code for it never arrived.
      setMessage({ type: 'error', text: 'Transaction Failed, Please Try Again' });
      return;
    }
    await reverseTransaction(txId, type, details, actionLabel, staff, reason, {
      club, requestConfirm, venueId, venueName, receiptOptions, setMessage, actionLoading, setActionLoading,
      selectedPlayer, setSelectedPlayer, emitCustomerDisplay, fetchData, playSuccessSound, showSuccessPopup,
    });
  };

  // Cash register sound via shared leak-free soundEngine
  const playSuccessSound = () => {
    playCommanderSuccess();
  };

  const showSuccessPopup = ({ title, amount, detail, balance }) => {
    setSuccessOverlay({ title, amount, detail, balance });
    if (successTimerRef.current) clearTimeout(successTimerRef.current);
    successTimerRef.current = setTimeout(() => {
      setSuccessOverlay(null);
    }, 3200);
  };

  // One timer for the next success due to clear. Errors and warnings have no expiry.
  useEffect(() => {
    const due = nextCashierMessageExpiry(messages);
    if (due === null) return undefined;
    const t = setTimeout(() => setMessages((stack) => expireCashierMessages(stack, Date.now())), Math.max(0, due - Date.now()));
    return () => clearTimeout(t);
  }, [messages]);

  // 1-Tap Hardware Toolbar: Web NFC / RFID Tap & Direct ESC/POS Thermal Print
  // NFC and thermal-printer actions load on first use (device hardware most
  // cages never touch), keeping them out of the page's first load.
  const handleNfcTap = () => loadCashierDeviceActions()
    .then((m) => m.toggleNfcTap({ nfcListening, stopNfcRef, setNfcListening, setMessage, setShowPlayerSearch, handleScanResult: (value) => handleScanResultRef.current?.(value) }))
    .catch(() => setMessage({ type: 'error', text: 'Unable To Start NFC Reader' }));

  const handleThermalToolbarPrint = () => loadCashierDeviceActions()
    .then((m) => m.runThermalToolbarPrint({ transactions, selectedPlayer, ...receiptOptions, setThermalConnected, setMessage }))
    .catch(() => setMessage({ type: 'error', text: 'Thermal Printer Error' }));

  useEffect(() => () => {
    if (streamRef.current) streamRef.current.getTracks().forEach(t => t.stop());
    if (successTimerRef.current) clearTimeout(successTimerRef.current);
    if (stopNfcRef.current) {
      stopNfcRef.current();
      stopNfcRef.current = null;
    }
  }, []);

  const openPrintCardFor = (playerObj = null) => {
    setPrintCardInitialPlayer(playerObj);
    setShowPrintCard(true);
  };

  // Compute selected player membership status badge
  const selectedMembershipInfo = (() => {
    if (!selectedPlayer || !showClubFeatures) return null;
    const tier = selectedPlayer.membership_tier
      ? selectedPlayer.membership_tier.charAt(0).toUpperCase() + selectedPlayer.membership_tier.slice(1)
      : 'None';
    const expDate = selectedPlayer.membership_expires ? new Date(selectedPlayer.membership_expires) : null;
    const isExpired = selectedPlayer.membership_status === 'expired' || (expDate && expDate.getTime() < Date.now());
    const isSuspended = selectedPlayer.membership_status === 'suspended' || selectedPlayer.membership_status === 'banned';
    return { tier, expDate, isExpired, isSuspended };
  })();

  const openPriorityAction = (action) => {
    if (action === 'addtime' && showClubFeatures) { setSelectedTime(null); setShowAddTime(true); }
    else if (action === 'register_tournament') setSeatOrTournMode('register_tournament');
    else if (action === 'membership' && showClubFeatures) {
      setSelectedTier(MEMBERSHIP_TIERS.find(plan => plan.tier === selectedPlayer?.membership_tier)?.planId || null);
      setShowMembership(true);
    } else if (action === 'buyin') { setBuyInAmount(''); setPayMethod('cash'); setShowBuyIn(true); }
    else if (action === 'cash_out') setCageOpMode('cash_out');
    else if (action === 'tournament_cash_out') setShowTournamentCashOut(true);
  };

  return (
    <PageHeaderSlotContext.Provider value={noImageHeader}>
    <CommanderLayout title="Cashier" backHref="/commander/dashboard">
      <SEOHead title="Commander - Cashier" description="Club Commander Poker Room Management Tool." noindex={true} />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">

        <InlineStyle css={`
          @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
          @keyframes scaleIn { from { transform: scale(0.8); opacity: 0; } to { transform: scale(1); opacity: 1; } }
        `} />

        {/* Message Toasts (C-P0-2: guaranteed string). The stack never blocks the page: only Dismiss takes the pointer. */}
        {messages.length > 0 && (
          <CashierMessages messages={messages} dismissMessage={dismissMessage} />
        )}

        <CashierStationShell practice={practiceOn()} onClose={() => { if (!staysInPractice()) router.push('/commander/dashboard?card=staff'); }}>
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
                onDismiss={() => rememberUnconfirmed(null)} onOpenLog={() => { setToolsOpened(true); setShowMoreTools(true); setShowLog(true); }} />
            )}
            <CobaltCashierActions
              showClubFeatures={showClubFeatures}
              scanning={scanning}
              onScan={() => { if (scanning) cancelScan(); else openPlayerSearch(); }}
              onAction={openPriorityAction}
              preorderBanner={selectedPlayer && venueId && (
                <CashierPreorderPickupBanner venueId={venueId} venueName={venueName} selectedPlayer={selectedPlayer} onNotify={setMessage} />
              )}
              scanCamera={scanning && <CashierCameraView videoRef={videoRef} cancelScan={cancelScan} />}
            >
              <SatinPanel as="section" depth="inset" className={cashierStyles.player} aria-label="Selected Player Status">
                {selectedPlayer ? (
                  <div className={cashierStyles.playerRow}>
                    <div className={cashierStyles.playerIdentity}>
                      <span className={cashierStyles.playerAvatar} aria-hidden="true">{(selectedPlayer.player_name?.[0] || '?').toUpperCase()}</span>
                      <div>
                        <p className={cashierStyles.playerName}>{selectedPlayer.player_name}</p>
                        <div className={cashierStyles.playerDetails}>
                          {selectedPlayer.member_number && <span>Card #{selectedPlayer.member_number}</span>}
                          {isMemberIdExpired(selectedPlayer) && <span className={cashierStyles.idExpired} data-testid="cashier-id-expired" role="status">ID Expired · Capture An Updated ID</span>}
                          {selectedMembershipInfo && <span>
                            {selectedMembershipInfo.isSuspended ? 'Restricted'
                              : selectedMembershipInfo.isExpired ? `${selectedMembershipInfo.tier} Expired` : selectedMembershipInfo.tier}
                          </span>}
                          {showClubFeatures && <span>Time: <strong>{Math.floor((selectedPlayer.time_balance_minutes || 0) / 60)}h {(selectedPlayer.time_balance_minutes || 0) % 60}m</strong></span>}
                          <span>Comps: <strong>{formatCurrency(selectedPlayer.comp_balance || 0)}</strong></span>
                        </div>
                      </div>
                    </div>
                    <div className={cashierStyles.playerActions}>
                      <SatinButton className="px-3 py-1.5" size="sm" onClick={loadPlayerHistory}><History size={15} /> History</SatinButton>
                      <SatinButton className="px-3 py-1.5" size="sm" onClick={() => openPrintCardFor(selectedPlayer)}><Printer size={15} /> Print Card</SatinButton>
                      <SatinButton className="px-3 py-1.5" size="sm" onClick={() => openPlayerSearch()}>Switch Player</SatinButton>
                      <SatinButton className="px-2.5 py-1.5" variant="ghost" size="sm" aria-label="Clear Selected Player"
                        onClick={() => { setSelectedPlayer(null); emitCustomerDisplay({ clear: true }); }}><X size={17} /></SatinButton>
                    </div>
                    <CashierPlayerEntries venueId={venueId} player={selectedPlayer}
                      refreshKey={`${transactionTotal}:${transactions.filter(tx => tx.voided_at).length}:${showCancelRegistration}:${seatOrTournMode || ''}`}
                      onCancel={openCancelRegistration} />
                  </div>
                ) : (
                  <div className={cashierStyles.playerEmpty}><span className={cashierStyles.walkupDot} aria-hidden="true" /><span><strong className={cashierStyles.walkupMode}>Walk-Up Mode</strong> · No Player Selected</span></div>
                )}
              </SatinPanel>
            </CobaltCashierActions>

            {!venueMode.known && <div className={cashierStyles.configurationNotice} role="status">
              <span>{pricingLoading ? 'Loading Venue Preferences...' : 'Venue Preferences Are Unavailable.'}</span>
              {!pricingLoading && <SatinButton className="px-3 py-1.5" size="sm" onClick={loadPricing}>Retry Venue Preferences</SatinButton>}
            </div>}

            <div className={cashierStyles.drawer}>
              <CageReconciliationBar transactions={transactions} summary={summary} venueId={venueId} businessDate={businessDate}
                showClubFeatures={showClubFeatures} onRefresh={fetchData} refreshing={refreshing}
                onNavigateCloseDay={() => { if (!staysInPractice()) router.push('/commander/close-day'); }} />
            </div>
            <PrinterHealthBanner className="mt-3" />

            <CashierMoreTools expanded={showMoreTools} onToggle={() => { setToolsOpened(true); setShowMoreTools(value => !value); }} alertCount={title31AlertCount}>
              {toolsOpened && (
                <CashierToolsPanel
                  venueId={venueId} venueName={venueName} emitCustomerDisplay={emitCustomerDisplay}
                  selectedPlayer={selectedPlayer}
                  nfcListening={nfcListening}
                  onNfcTap={handleNfcTap}
                  thermalConnected={thermalConnected}
                  onThermalPrint={handleThermalToolbarPrint}
                  onOpenDrawer={() => requestPinFor({ type: 'open_drawer_no_sale' })}
                  actionLoading={actionLoading}
                  scanMode={defaultScanMode}
                  onScanMode={handleChangeScanMode}
                  alertCount={title31AlertCount}
                  open={{ log: showLog, drawers: showDrawers, fills: showChipFillsDrawer, vault: showVaultMarkersDrawer, compliance: showComplianceDrawer, leagues: showLeagueEscrowPanel }}
                  on={{
                    chipFill: () => setCageOpMode('chip_fill'),
                    tableCredit: () => setCageOpMode('table_credit'),
                    fills: () => setShowChipFillsDrawer(true),
                    cancelRegistration: () => openCancelRegistration(null),
                    leagues: () => setShowLeagueEscrowPanel((prev) => !prev),
                    log: () => setShowLog((prev) => !prev),
                    drawers: () => setShowDrawers(true),
                    vault: () => setShowVaultMarkersDrawer(true),
                    compliance: () => setShowComplianceDrawer(true),
                    printCard: () => openPrintCardFor(selectedPlayer),
                    seatCash: () => setSeatOrTournMode('seat_cash'),
                  }}
                />
              )}
              {showLog && (
                <CashierSecondaryModals
                  section="log"
                  transactions={transactions}
                  totalCount={transactionTotal}
                  onLoadMore={loadMoreTransactions}
                  loadingMore={loadingMoreTransactions}
                  formatCurrency={formatCurrency}
                  onPreviewReceipt={setReceiptPreviewTx}
                  onVoidTransaction={voidTransaction}
                />
              )}
            </CashierMoreTools>
          </div>
        )}
        </CashierStationShell>

        {/* === CASH-OUT / CHIP FILL / TABLE CREDIT MODAL (Lazy-Loaded) === */}
        {cageOpMode && (
          // Stays mounted while a player is looked up so the entered amount, table and notes survive.
          <div hidden={scanning || undefined}>
          <CageOperationModal
            mode={cageOpMode}
            venueId={venueId}
            selectedPlayer={selectedPlayer}
            onFindPlayer={() => openPlayerSearch(cageOpMode)}
            onClose={() => setCageOpMode(null)}
            onSubmit={payload => requestPinFor({ type: 'cage_op', payload })}
            actionLoading={actionLoading}
            isPinCached={isPinCached()}
            verifiedStaff={verifiedStaff}
            onLockPin={lockPin}
          />
          </div>
        )}

        {/* === LAZY-LOADED SECONDARY MODALS (Success, Search, Buy-In, Add Time, Membership & PIN Keypad) === */}
        {(successOverlay || showPlayerSearch || showBuyIn || showAddTime || showMembership || pinStep) && (
          <CashierSecondaryModals
            showClubFeatures={showClubFeatures}
            successOverlay={successOverlay}
            transactions={transactions}
            showPlayerSearch={showPlayerSearch}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            searchResults={searchResults}
            searchLoading={searchLoading}
            searchLoadedOnce={searchLoadedOnce}
            searchError={searchError}
            onRetrySearch={() => executeSearch(debouncedSearchQuery)}
            onClosePlayerSearch={closePlayerSearch}
            onStartScan={() => { setShowPlayerSearch(false); startScan(); }}
            onScanResult={handleScanResult}
            onSelectMember={selectMember}
            showBuyIn={showBuyIn}
            selectedPlayer={selectedPlayer}
            quickAmounts={QUICK_AMOUNTS}
            buyInAmount={buyInAmount}
            setBuyInAmount={setBuyInAmount}
            payMethod={payMethod}
            setPayMethod={setPayMethod}
            formatCurrency={formatCurrency}
            onCloseBuyIn={() => setShowBuyIn(false)}
            onFindPlayerForBuyIn={() => { setShowBuyIn(false); openPlayerSearch('buyin'); }}
            showAddTime={showClubFeatures && showAddTime}
            timeOptions={TIME_OPTIONS}
            selectedTime={selectedTime}
            setSelectedTime={setSelectedTime}
            timePayMethod={timePayMethod}
            setTimePayMethod={setTimePayMethod}
            timePricingUnavailable={timePricingUnavailable}
            showRecentTime={showRecentTime}
            setShowRecentTime={setShowRecentTime}
            onCloseAddTime={() => setShowAddTime(false)}
            onFindPlayerForAddTime={() => { setShowAddTime(false); openPlayerSearch('addtime'); }}
            timeRateUnavailableLabel="Time Rate Unavailable"
            retryPricingLabel="Retry Pricing"
            showMembership={showClubFeatures && showMembership}
            membershipTiers={MEMBERSHIP_TIERS}
            selectedTier={selectedTier}
            setSelectedTier={setSelectedTier}
            memberPayMethod={memberPayMethod}
            setMemberPayMethod={setMemberPayMethod}
            membershipQuote={membershipQuote}
            membershipQuoteError={membershipQuoteError}
            membershipQuoteLoading={membershipQuoteLoading}
            onRetryMembershipQuote={() => setMembershipQuoteAttempt((n) => n + 1)}
            membershipPromoInput={membershipPromoInput}
            setMembershipPromoInput={setMembershipPromoInput}
            membershipPromo={membershipPromo}
            onApplyMembershipPromo={() => setMembershipPromo(membershipPromoInput.trim().toUpperCase())}
            onClearMembershipPromo={() => { setMembershipPromo(''); setMembershipPromoInput(''); }}
            membershipPricingUnavailable={membershipPricingUnavailable}
            pricingLoading={pricingLoading}
            showRecentMembership={showRecentMembership}
            setShowRecentMembership={setShowRecentMembership}
            onCloseMembership={() => setShowMembership(false)}
            onFindPlayerForMembership={() => { setShowMembership(false); openPlayerSearch('membership'); }}
            onLoadHistory={loadPlayerHistory}
            onRetryPricing={loadPricing}
            onVoidTransaction={voidTransaction}
            onPrintNewCardFromMembership={() => { setShowMembership(false); openPrintCardFor(selectedPlayer); }}
            pinCached={isPinCached()}
            verifiedStaff={verifiedStaff}
            actionLoading={actionLoading}
            onLockPin={lockPin}
            onRequestPin={requestPinFor}
            pinStep={pinStep}
            pinDigits={pinDigits}
            pinError={pinError}
            pinVerifying={pinVerifying}
            onPinDigit={handlePinDigit}
            onPinDelete={() => { setPinDigits(pinDigits.slice(0, -1)); setPinError(''); }}
            onPinSubmit={() => verifyPinAndExecute(pinDigits)}
            onClosePin={() => { if (!pinVerifying) { setPinStep(false); setDualCustodyRequired(false); } }}
          />
        )}

        {/* === CHIP FILL / CREDIT & CHIP RUNNER DISPATCH DRAWER (Lazy-Loaded) === */}
        {showChipFillsDrawer && (
          <ChipFillRunnerDrawer
            venueId={venueId}
            venueName={venueName}
            selectedPlayer={selectedPlayer}
            onClose={() => setShowChipFillsDrawer(false)}
            onNotify={setMessage}
          />
        )}

        {/* === CAGE VAULT, DROP RECONCILIATION & VIP PLAYER MARKERS DRAWER (Lazy-Loaded) === */}
        {showVaultMarkersDrawer && (
          <CageVaultMarkersDrawer
            venueId={venueId}
            venueName={venueName}
            selectedPlayer={selectedPlayer}
            onClose={() => setShowVaultMarkersDrawer(false)}
            onNotify={setMessage}
          />
        )}

        {/* === CAGE COMPLIANCE, DENOMINATION COUNTER & PLAYER CHIP VAULT DRAWER (Lazy-Loaded) === */}
        {showComplianceDrawer && (
          <CageComplianceDrawer
            venueId={venueId}
            venueName={venueName}
            businessDate={businessDate}
            expectedBank={expectedDrawerCashFromSummary(summary)}
            selectedPlayer={selectedPlayer}
            onClose={() => setShowComplianceDrawer(false)}
            onTitle31Summary={({ ctrCount = 0, mtlCount = 0 }) => {
              setTitle31AlertCount(ctrCount + mtlCount);
            }}
          />
        )}

        {/* === PLAYER TRANSACTION HISTORY MODAL (Lazy-Loaded) === */}
        {showPlayerHistory && (
          <PlayerHistoryModal
            player={selectedPlayer}
            transactions={playerHistory}
            loading={playerHistoryLoading}
            onClose={() => setShowPlayerHistory(false)}
            onPreviewReceipt={tx => setReceiptPreviewTx(tx)}
          />
        )}

        {/* === THERMAL RECEIPT PREVIEW MODAL (Lazy-Loaded) === */}
        {receiptPreviewTx && (
          <ThermalReceiptModal
            transaction={receiptPreviewTx}
            venueLogoUrl={receiptOptions.venueLogoUrl}
            onClose={() => setReceiptPreviewTx(null)}
            onPrintBlocked={() => setMessage({ type: 'error', text: 'Check Print Station Before Reprinting' })}
          />
        )}

        {/* === PRINT CARD MODAL (Lazy-Loaded, C-P0-1 Fixed) === */}
        {showPrintCard && (
          <PrintMemberCardModal
            showClubFeatures={showClubFeatures}
            venueId={venueId}
            venueName={venueName}
            initialPlayer={printCardInitialPlayer}
            onClose={() => setShowPrintCard(false)}
            onNotify={setMessage}
          />
        )}

        {/* === SEAT IN CASH GAME / TOURNAMENT QR REGISTRATION MODAL (Lazy-Loaded) === */}
        {seatOrTournMode && (
          <CashierSeatAndTournamentModal
            showClubFeatures={showClubFeatures}
            mode={seatOrTournMode}
            onChangeMode={setSeatOrTournMode}
            venueId={venueId}
            businessDate={businessDate}
            selectedPlayer={selectedPlayer}
            initialVoucherToken={pendingVoucherToken}
            onClearVoucher={() => setPendingVoucherToken('')}
            onSelectPlayer={selectMember}
            onClearPlayer={() => setSelectedPlayer(null)}
            onMirrorDisplay={emitCustomerDisplay}
            onNotify={setMessage}
            openedByUnpromptedScan={scanOpenedDialog && seatOrTournMode === 'register_tournament'}
            onNoOpenTournaments={() => {
              setSeatOrTournMode(null);
              setMessage({ type: 'success', text: 'No Open Tournaments - Player Pulled Up' });
            }}
            onClose={() => {
              setPendingVoucherToken('');
              setSeatOrTournMode(null);
            }}
          />
        )}

        {showTournamentCashOut && (
          <CashierTournamentCashOutModal key={venueId} venueId={venueId} selectedPlayer={selectedPlayer}
            onClose={() => setShowTournamentCashOut(false)} onNotify={setMessage} onPaid={fetchData} />
        )}

        {showCancelRegistration && (
          <CashierCancelRegistrationModal key={venueId} venueId={venueId} selectedPlayer={selectedPlayer} initial={cancelTarget}
            onClose={() => setShowCancelRegistration(false)} onNotify={setMessage} onCancelled={fetchData} />
        )}

        {showDrawers && (
          <CashierDrawersModal key={`drawers-${venueId}`} venueId={venueId} onClose={() => setShowDrawers(false)} onNotify={setMessage} onChanged={fetchData} />
        )}

        {voidDraft && (
          <CashierVoidReasonDialog
            setVoidDraft={setVoidDraft} voidReason={voidReason} setVoidReason={setVoidReason}
            authorizeVoid={authorizeVoid}
          />
        )}
        <ConfirmDialog />
      </div>
    </CommanderLayout>
    </PageHeaderSlotContext.Provider>
  );
}
