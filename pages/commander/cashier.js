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
import { cashierSnapshotKey } from '../../src/lib/commander/cashierMirror';
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import {
  QrCode, Loader2, CheckCircle2, AlertTriangle,
  Users, Printer,
  ListOrdered, ArrowDownLeft, Layers, History, X,
  ShieldAlert, Coins, Nfc, Vault, Armchair, Trophy,
} from 'lucide-react';
import { HARDWARE_SCAN_EVENT, isHardwareWedgeBurstActive } from '../../src/lib/commander/hardwareWedgeState';
import { busEmit } from '../../src/engine/EventBus';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
const LoadError = dynamic(() => import('../../src/components/commander/shared/LoadError'), { ssr: false });
import { SatinButton, SatinDialog, SatinPanel } from '../../src/components/commander/shared/Satin';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useDebounce from '../../src/hooks/useDebounce';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { hasRole, CASHIER_ROLES, MANAGER_ROLES } from '../../src/lib/commander/roleGuard';
import CobaltCashierActions, { CashierMoreTools } from '../../src/components/commander/cashier/CobaltCashierActions';
import cashierStyles from '../../src/components/commander/cashier/CobaltCashier.module.css';
import { resolveCashierVenueMode } from '../../src/lib/commander/cashierVenueMode';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { extractErrorMessage as apiMessage, apiData, asArray, asObject, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import { IDLE_LOOKUP, canOpenFlow, dismissCashierMessage, expireCashierMessages, flowSurface, nextCashierMessageExpiry, normalizeScanMode, parseCashierDeepLink, pushCashierMessage, settleLookup, startLookup, unpromptedScanFlow, withoutClubOnlyTarget, matchChipPreorder, mergeLedgerPages, realMemberId } from '../../src/lib/commander/cashierFlow';

const loadResilientWrite = () => import('../../src/lib/commander/resilientWrite');

import { expectedDrawerCashFromSummary } from '../../src/lib/commander/expectedDrawerCash';
const loadCashierUtils = () => import('../../src/components/commander/cashier/cashierUtils');
const loadCashierDeviceActions = () => import('../../src/components/commander/cashier/cashierDeviceActions');
const playCommanderSuccess = () => {
  import('../../src/lib/commander/soundEngine')
    .then((m) => m.playSuccess?.())
    .catch(() => {});
};

function extractErrorMessage(payload, fallback = 'Transaction Failed') {
  return typeof payload === 'string' ? payload.trim() || fallback : apiMessage(payload, fallback);
}

function generateCashierUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return '00000000-0000-4000-8000-000000000000'.replace(/[0]/g, () => Math.floor(Math.random() * 16).toString(16));
}

function formatCurrency(amount) {
  const num = Number(amount);
  const n = Number.isFinite(num) ? Math.round((num + Number.EPSILON) * 100) / 100 : 0;
  const abs = Math.abs(n);
  const formatted = abs.toLocaleString(undefined, {
    minimumFractionDigits: Number.isInteger(abs) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return n < 0 ? `-$${formatted}` : `$${formatted}`;
}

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
const PlayerHistoryModal = dynamic(
  () => import('../../src/components/commander/cashier/PlayerHistoryModal'),
  { ssr: false }
);
const CashierSecondaryModals = dynamic(
  () => import('../../src/components/commander/cashier/CashierSecondaryModals'),
  { ssr: false }
);
const ChipPreorderQueuePanel = dynamic(
  () => import('../../src/components/commander/cashier/ChipPreorderQueuePanel'),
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
const CageLeagueEscrowPanel = dynamic(
  () => import('../../src/components/commander/cashier/CageLeagueEscrowPanel'),
  { ssr: false }
);
const PrinterHealthBanner = dynamic(
  () => import('../../src/components/commander/print/PrinterHealthBanner'),
  { ssr: false }
);

const QUICK_AMOUNTS = [50, 100, 200, 300, 500, 1000];
const MEMBERSHIP_QUOTE_FAILED = 'Could Not Load Membership Price';
const DEFAULT_TIME_DURATIONS = [
  { label: '1 Hour', minutes: 60 },
  { label: '2 Hours', minutes: 120 },
  { label: '3 Hours', minutes: 180 },
  { label: '4 Hours', minutes: 240 },
  { label: '5 Hr Pack', minutes: 300 },
  { label: '20 Hr Pack', minutes: 1200 },
];
function buildStaffOverrideHeaders(staff) {
  const headers = { 'Content-Type': 'application/json' };
  if (staff && typeof staff === 'object' && staff.sig) {
    headers['x-staff-override'] = JSON.stringify(staff);
  }
  return headers;
}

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
  const [receiptBrand, setReceiptBrand] = useState(null);
  const [venueConfiguration, setVenueConfiguration] = useState(null);
  const pricingRequestRef = useRef(0);
  const activeVenueRef = useRef(venueId);
  activeVenueRef.current = venueId;
  const venueMode = resolveCashierVenueMode(venueConfiguration?.venueId === venueId ? venueConfiguration.settings : null);
  const showClubFeatures = venueMode.showClubFeatures;
  const receiptOptions = receiptBrand?.venueId === venueId ? receiptBrand : { venueName };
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
  const mirrorRtRef = useRef(null);
  const mirrorBcRef = useRef(null);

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
  const [showPlayerHistory, setShowPlayerHistory] = useState(false);
  const [showPrintCard, setShowPrintCard] = useState(false);
  const [showComplianceDrawer, setShowComplianceDrawer] = useState(false);
  const [showChipFillsDrawer, setShowChipFillsDrawer] = useState(false);
  const [showVaultMarkersDrawer, setShowVaultMarkersDrawer] = useState(false);
  const [showLeagueEscrowPanel, setShowLeagueEscrowPanel] = useState(false);
  const [nfcListening, setNfcListening] = useState(false);
  const [thermalConnected, setThermalConnected] = useState(false);
  const stopNfcRef = useRef(null);

  useEffect(() => {
    let active = true;
    let unsub = null;
    import('../../src/lib/commander/escposPrinter').then((mod) => {
      if (!active) return;
      if (mod.isThermalPrinterConnected()) setThermalConnected(true);
      unsub = mod.subscribeThermalPrinter((info) => {
        if (active) setThermalConnected(Boolean(info?.connected));
      });
      mod.tryReconnectThermalPrinter().then((res) => {
        if (active && res?.connected) setThermalConnected(true);
      }).catch(() => {});
    }).catch(() => {});
    return () => {
      active = false;
      if (unsub) unsub();
    };
  }, []);
  const [title31AlertCount, setTitle31AlertCount] = useState(0);
  const [dualCustodyThreshold, setDualCustodyThreshold] = useState(500);
  const [dualCustodyRequired, setDualCustodyRequired] = useState(false);
  const [printCardInitialPlayer, setPrintCardInitialPlayer] = useState(null);
  const [receiptPreviewTx, setReceiptPreviewTx] = useState(null);
  const [playerHistory, setPlayerHistory] = useState([]);
  const [playerHistoryLoading, setPlayerHistoryLoading] = useState(false);

  // Buy-In form
  const [buyInAmount, setBuyInAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');

  // Add Time form
  const [selectedTime, setSelectedTime] = useState(null);
  const [timePayMethod, setTimePayMethod] = useState('cash');

  // Membership form
  const [selectedTier, setSelectedTier] = useState(null);
  const [memberPayMethod, setMemberPayMethod] = useState('cash');
  // Server quote for the selected plan: early renewal, unused-term credit, promo code.
  const [membershipPromoInput, setMembershipPromoInput] = useState('');
  const [membershipPromo, setMembershipPromo] = useState('');
  const [membershipQuote, setMembershipQuote] = useState(null);
  const [membershipQuoteError, setMembershipQuoteError] = useState('');
  const [membershipQuoteLoading, setMembershipQuoteLoading] = useState(false);
  const [membershipQuoteAttempt, setMembershipQuoteAttempt] = useState(0);

  // Dynamic pricing from Time Billing settings & Membership Plans
  const [timeBillingRate, setTimeBillingRate] = useState(0);
  const [bulkTimePackages, setBulkTimePackages] = useState([]);
  const [membershipPlans, setMembershipPlans] = useState([]);
  const [timePricingUnavailable, setTimePricingUnavailable] = useState(false);
  const [membershipPricingUnavailable, setMembershipPricingUnavailable] = useState(false);
  const [pricingLoading, setPricingLoading] = useState(false);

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

  // Dual-layer customer display mirror: same-browser BroadcastChannel/localStorage + cross-device Supabase Realtime
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    let bc = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try { bc = new BroadcastChannel('commander_cashier_customer_display'); } catch { bc = null; }
    }
    mirrorBcRef.current = bc;
    let rt = null;
    let supabase = null;
    let alive = true;
    // The Supabase client (~50 kB gzip) loads after first paint, not in the
    // cashier's first load (2026-12-14). Same-browser mirroring above works at once.
    if (venueId) {
      import('../../src/lib/supabase')
        .then((mod) => {
          if (!alive || !mod?.supabase) return;
          try {
            supabase = mod.supabase;
            rt = supabase.channel(`commander-cashier-mirror-${venueId}`);
            rt.subscribe();
            mirrorRtRef.current = rt;
          } catch { rt = null; }
        })
        .catch(() => { /* cross-device mirror is optional */ });
    }
    mirrorRtRef.current = null;
    return () => {
      alive = false;
      if (bc) { try { bc.close(); } catch { /* ignore */ } }
      mirrorBcRef.current = null;
      if (rt && supabase) { try { supabase.removeChannel(rt); } catch { /* ignore */ } }
      mirrorRtRef.current = null;
    };
  }, [venueId]);

  const selectedPlayerRef = useRef(null);
  selectedPlayerRef.current = selectedPlayer;
  const seatOrTournModeRef = useRef(null);
  seatOrTournModeRef.current = seatOrTournMode;

  const emitCustomerDisplay = useCallback((snapshot) => {
    if (typeof window === 'undefined' || !venueId) return;
    const venueKey = String(venueId);
    const activePass = selectedPlayerRef.current?.digital_pass_url || null;
    const payload = snapshot?.clear
      ? { clear: true, status: 'idle', venueId: venueKey }
      : {
          venueName,
          ...(activePass && !snapshot?.digitalPassUrl ? { digitalPassUrl: activePass } : {}),
          ...snapshot,
          venueId: venueKey,
        };
    try {
      const storageKey = cashierSnapshotKey(venueKey);
      if (payload.clear) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, JSON.stringify(payload));
    } catch { /* ignore storage errors */ }
    try { mirrorBcRef.current?.postMessage(payload); } catch { /* ignore */ }
    try {
      mirrorRtRef.current?.send({ type: 'broadcast', event: 'cashier_snapshot', payload });
    } catch { /* ignore */ }
  }, [venueName, venueId]);

  useEffect(() => {
    if (!showBuyIn) return undefined;
    const amt = parseFloat(buyInAmount);
    emitCustomerDisplay({
      title: 'Buy-In Preview',
      playerName: selectedPlayer?.player_name || 'Walk-Up',
      compBalance: selectedPlayer?.comp_balance,
      timeRemainingMinutes: showClubFeatures ? selectedPlayer?.time_balance_minutes ?? null : null,
      items: Number.isFinite(amt) && amt > 0 ? [{ label: 'Chip Buy-In', amount: amt }] : [],
      total: Number.isFinite(amt) && amt > 0 ? amt : '',
      status: 'pending',
    });
    return () => {
      emitCustomerDisplay({ clear: true });
    };
  }, [showBuyIn, buyInAmount, selectedPlayer, emitCustomerDisplay, showClubFeatures]);

  useEffect(() => {
    if (!receiptPreviewTx) return undefined;
    let cancelled = false;
    loadCashierUtils().then(({ getTxDisplayMeta }) => {
      if (cancelled) return;
      const meta = getTxDisplayMeta(receiptPreviewTx);
      emitCustomerDisplay({
        title: 'Receipt Preview',
        playerName: receiptPreviewTx.player_name || 'Player',
        items: [{ label: meta.label, amount: receiptPreviewTx.amount }],
        total: receiptPreviewTx.amount,
        status: receiptPreviewTx.voided_at ? 'voided' : 'completed',
      });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [receiptPreviewTx, emitCustomerDisplay]);

  // Auth & venue bootstrap (C-P0-6: never spin forever when unauthenticated)
  useEffect(() => {
    try {
      const session = getStaffSession();
      const s = getStaffData();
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

  // Keyboard-first cage shortcuts: Esc closes modals; B=Buy-In, O=Cash-Out, T=Add Time, /=Find Player
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        if (pinStep) {
          if (!pinVerifying) { setPinStep(false); setDualCustodyRequired(false); }
          return;
        }
        if (scanning) { cancelScanRef.current?.(); return; }
        if (showComplianceDrawer) { setShowComplianceDrawer(false); return; }
        if (receiptPreviewTx) { setReceiptPreviewTx(null); return; }
        if (showPrintCard) { setShowPrintCard(false); return; }
        if (showPlayerHistory) { setShowPlayerHistory(false); return; }
        if (showPlayerSearch) { closePlayerSearchRef.current?.(); return; }
        if (cageOpMode) { setCageOpMode(null); return; }
        if (showBuyIn) { setShowBuyIn(false); return; }
        if (showAddTime) { setShowAddTime(false); return; }
        if (showMembership) { setShowMembership(false); return; }
        if (seatOrTournMode) { setSeatOrTournMode(null); return; }
        // The Satin payout dialog owns Escape, including its nested payment sheet.
        if (showTournamentCashOut) return;
        return;
      }
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      const anyOpen = pinStep || showComplianceDrawer || receiptPreviewTx || showPrintCard || showPlayerHistory || showPlayerSearch || cageOpMode || showBuyIn || showAddTime || showMembership || seatOrTournMode || showTournamentCashOut
        || scanning || voidDraft || showChipFillsDrawer || showVaultMarkersDrawer
        // Any satin dialog (confirmations included) owns the keyboard while it is open.
        || Boolean(document.querySelector('[data-satin-scrim]'));
      if (anyOpen || isHardwareWedgeBurstActive()) return;
      const k = String(e.key || '').toLowerCase();
      if (k === '/') {
        e.preventDefault();
        openPlayerSearchRef.current?.();
      } else if (e.shiftKey || (e.key.length === 1 && e.key !== e.key.toLowerCase())) {
        return;
      } else if (k === 'b') {
        e.preventDefault();
        setBuyInAmount('');
        setPayMethod('cash');
        setShowBuyIn(true);
      } else if (k === 'o') {
        e.preventDefault();
        setCageOpMode('cash_out');
      } else if (k === 't' && showClubFeatures) {
        e.preventDefault();
        setSelectedTime(null);
        setShowAddTime(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinStep, pinVerifying, showComplianceDrawer, receiptPreviewTx, showPrintCard, showPlayerHistory, showPlayerSearch, cageOpMode, showBuyIn, showAddTime, showMembership, seatOrTournMode, showTournamentCashOut, showClubFeatures, scanning, voidDraft, showChipFillsDrawer, showVaultMarkersDrawer]);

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

  // Pricing and capability settings come from the active venue, never its subscription plan.
  const loadPricing = useCallback(async () => {
    if (!venueId) return;
    const request = ++pricingRequestRef.current;
    const current = () => request === pricingRequestRef.current && activeVenueRef.current === venueId;
    setPricingLoading(true);
    try {
      const [settingsOutcome, plansOutcome] = await Promise.allSettled([
        commanderFetch('/api/commander/settings', {}),
        commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}`, {}),
      ]);
      if (!current()) return;
      let settings = null;
      if (settingsOutcome.status === 'fulfilled') {
        const response = settingsOutcome.value;
        const json = await readJson(response);
        if (!current()) return;
        if (!apiFailed(response, json)) {
          const data = apiData(json);
          const responseVenueId = data.venue_profile?.id || data.venue_id;
          if (!responseVenueId || String(responseVenueId) === String(venueId)) settings = data;
        }
      }
      setVenueConfiguration({ venueId, settings });
      if (settings) {
        setReceiptBrand({ venueId, venueLogoUrl: settings.club_logo_url, venueName: settings.venue_profile?.name || venueName });
        const rate = Number(settings.time_billing_rate) || 0;
        const pkgs = asArray(settings.bulk_time_packages).filter(p => (Number(p?.hours) || 0) > 0 && (Number(p?.price) || 0) > 0);
        setTimeBillingRate(rate);
        setBulkTimePackages(pkgs);
        setTimePricingUnavailable(rate <= 0 && pkgs.length === 0);
        const dcThreshold = Number(settings.dual_custody_threshold);
        if (Number.isFinite(dcThreshold) && dcThreshold >= 0) setDualCustodyThreshold(dcThreshold);
      } else {
        setTimeBillingRate(0);
        setBulkTimePackages([]);
        setTimePricingUnavailable(true);
      }

      if (plansOutcome.status === 'fulfilled' && resolveCashierVenueMode(settings).showClubFeatures) {
        const response = plansOutcome.value;
        const json = await readJson(response);
        if (!current()) return;
        if (!apiFailed(response, json)) {
          const plans = asArray(apiData(json).plans).filter(p => p.is_active !== false);
          const { pricedMembershipTiers } = await loadCashierUtils();
          if (!current()) return;
          setMembershipPlans(pricedMembershipTiers(plans));
          setMembershipPricingUnavailable(plans.length === 0);
        } else {
          setMembershipPlans([]);
          setMembershipPricingUnavailable(true);
        }
      } else {
        setMembershipPlans([]);
        setMembershipPricingUnavailable(true);
      }
    } catch {
      if (current()) {
        setMembershipPlans([]);
        setMembershipPricingUnavailable(true);
      }
    } finally {
      if (current()) setPricingLoading(false);
    }
  }, [venueId, venueName]);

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
    venueId,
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

  // Build dynamic time options with unique keys — NEVER emit $0 / Free packages when rate is unavailable (C-P0-4)
  const TIME_OPTIONS = (() => {
    if (timePricingUnavailable) return [];
    const hourlyOpt = timeBillingRate > 0
      ? [{ key: 'hourly-60', label: '1 Hour', minutes: 60, price: Math.round(timeBillingRate * 100) / 100 }]
      : [];
    if (bulkTimePackages.length > 0) {
      const pkgOpts = bulkTimePackages.map((pkg, idx) => {
        const mins = Math.round((Number(pkg.hours) || 0) * 60);
        return {
          key: `pkg-${idx}-${mins}`,
          label: pkg.name || `${pkg.hours} Hr Pack`,
          minutes: mins,
          price: Number(pkg.price) || 0,
        };
      });
      return [...hourlyOpt, ...pkgOpts];
    }
    if (timeBillingRate > 0) {
      return [
        ...hourlyOpt,
        ...DEFAULT_TIME_DURATIONS.slice(1).map(opt => ({
          ...opt,
          key: `default-${opt.minutes}`,
          price: Math.round(timeBillingRate * (opt.minutes / 60) * 100) / 100,
        })),
      ];
    }
    return [];
  })();

  // Build dynamic membership tiers without mutating React state (C-P0-8) — supports custom tiers cleanly
  const MEMBERSHIP_TIERS = membershipPricingUnavailable ? [] : membershipPlans;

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
  const openPlayerSearchRef = useRef(null);
  openPlayerSearchRef.current = openPlayerSearch;

  const closePlayerSearch = () => {
    setShowPlayerSearch(false);
    setSearchQuery('');
    setSearchResults([]);
    setSearchError(false);
    resumePendingFlow();
  };
  const closePlayerSearchRef = useRef(null);
  closePlayerSearchRef.current = closePlayerSearch;

  const cancelScan = () => {
    stopScan();
    resumePendingFlow();
  };
  const cancelScanRef = useRef(null);
  cancelScanRef.current = cancelScan;

  const handleScanResult = async (qrData) => {
    stopScan();
    try {
      const { extractQrCodeValue } = await loadCashierDeviceActions();
      const code = extractQrCodeValue(qrData);
      if (!code) {
        resumePendingFlow();
        return;
      }
      if (/^SAT1\./i.test(code) || /^SAT-[A-Z0-9-]{4,}$/i.test(code)) {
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
          selectMember(scannedMember, { fromQrScan: true });
          return;
        }
      }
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
      anyFlowOpen: Boolean(showBuyIn || showAddTime || showMembership || cageOpMode || seatOrTournMode || showTournamentCashOut),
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
  const [matchedPreorder, setMatchedPreorder] = useState(null);
  const [dispensingPreorder, setDispensingPreorder] = useState(false);
  const [preorderIdentityConfirmed, setPreorderIdentityConfirmed] = useState(false);

  const handleChangeScanMode = (nextMode) => {
    setDefaultScanMode(nextMode);
    try { window.localStorage.setItem('commander_cashier_scan_mode_v1', nextMode); } catch { /* ignore */ }
  };

  // The pickup banner. An order recorded for this member card (by id) is the
  // member's. An order recorded with no member at all that carries the same
  // name is only a possibility: it is labelled and cannot be dispensed until
  // the cashier confirms who is at the window. No name is sent in a request:
  // for a member the server finds the same-name orders from the member record
  // (include_name_matches=1). A waitlist-only player has no member record, so
  // the room queue the panel already loads is matched here instead.
  const preorderMemberId = realMemberId(selectedPlayer);
  const preorderPlayerName = selectedPlayer?.player_name || '';
  useEffect(() => {
    setMatchedPreorder(null);
    setPreorderIdentityConfirmed(false);
    if (!venueId || (!preorderMemberId && !preorderPlayerName)) return undefined;
    let active = true;
    const base = `/api/commander/cashier/chip-preorder?venue_id=${encodeURIComponent(venueId)}`;
    const read = (url) => commanderFetch(url)
      .then((res) => readJson(res).then((json) => (res.ok && json?.success ? asArray(apiData(json).orders) : null)))
      .catch(() => null);
    const lookup = preorderMemberId
      ? read(`${base}&member_id=${encodeURIComponent(preorderMemberId)}&include_name_matches=1`)
        .then((orders) => ({ forMember: orders || [], venueOrders: [] }))
      : read(base).then((orders) => ({ forMember: [], venueOrders: orders || [] }));
    lookup.then(({ forMember, venueOrders }) => {
      if (!active) return;
      setMatchedPreorder(matchChipPreorder({
        memberId: preorderMemberId,
        playerName: preorderPlayerName,
        memberOrders: forMember.filter((order) => order?.matched_by !== 'name'),
        nameMatchedOrders: forMember.filter((order) => order?.matched_by === 'name'),
        venueOrders,
      }));
    });
    return () => { active = false; };
  }, [venueId, preorderMemberId, preorderPlayerName]);

  const handleDispensePreorder = async () => {
    if (!matchedPreorder?.order || dispensingPreorder || !venueId) return;
    // A same-name order tied to no member card needs the cashier's word first.
    if (!matchedPreorder.confirmed && !preorderIdentityConfirmed) return;
    const order = matchedPreorder.order;
    const identityNote = matchedPreorder.confirmed ? '' : ', Name Only, Identity Confirmed By Cashier';
    setDispensingPreorder(true);
    try {
      const res = await commanderFetch('/api/commander/cashier/chip-preorder', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          id: order.id,
          stage: 'delivered',
          resolution: `Dispensed Via Cashier QR Scan (${selectedPlayer?.player_name || order.player_name}${identityNote})`,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setMessage({ type: 'error', text: extractErrorMessage(json, 'Could Not Dispense Pre-Order') });
        return;
      }
      const orderAmt = Number(order.total_amount || 0);
      setMatchedPreorder(null);
      setMessage({ type: 'success', text: `Dispensed $${orderAmt.toLocaleString()} Chip Pre-Order For ${selectedPlayer?.player_name || order.player_name}` });
      broadcastChange('floor_calls');
      broadcastChange('cashier');
      import('../../src/lib/commander/scanFeedback').then(({ recordScanTelemetry }) => {
        recordScanTelemetry({
          venueId,
          eventType: 'cashier_preorder_qr_dispense',
          message: `Dispensed $${orderAmt} Chip Pre-Order: ${selectedPlayer?.player_name || order.player_name}`,
          memberId: selectedPlayer?.member_id || null,
        });
      }).catch(() => {});
      import('../../src/lib/commander/receiptTemplates').then(async ({ buildActionReceiptsHtml, buildThermalReceiptsForJob, autoPrintReceipt }) => {
        const receipt = {
          action_type: 'chip_preorder',
          venue_name: venueName || 'Club Commander',
          player_name: selectedPlayer?.player_name || order.player_name,
          amount: orderAmt,
          table_number: order.table_number || null,
          seat_number: order.seat_number || null,
          timestamp: new Date().toISOString(),
        };
        const thermal = buildThermalReceiptsForJob({ job_type: 'custom', payload: { receipts: [receipt] } });
        await autoPrintReceipt({
          html: buildActionReceiptsHtml([receipt]),
          thermalReceipts: thermal,
          title: `Chip Pre-Order - ${receipt.player_name}`,
        });
      }).catch(() => {});
    } catch {
      setMessage({ type: 'error', text: 'Could Not Dispense Pre-Order' });
    } finally {
      setDispensingPreorder(false);
    }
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
      await executeAction(action, verifiedStaff);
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

  useEffect(() => {
    if (!pinStep) return undefined;
    const onPinKeyDown = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isHardwareWedgeBurstActive()) return;
      if (pinVerifying) return;
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        if (pinDigitsRef.current.length < 4) {
          const next = pinDigitsRef.current + e.key;
          pinDigitsRef.current = next;
          setPinDigits(next);
          setPinError('');
        }
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        const next = pinDigitsRef.current.slice(0, -1);
        pinDigitsRef.current = next;
        setPinDigits(next);
        setPinError('');
      } else if (e.key === 'Delete') {
        e.preventDefault();
        pinDigitsRef.current = '';
        setPinDigits('');
        setPinError('');
      } else if (e.key === 'Enter' && pinDigitsRef.current.length === 4) {
        e.preventDefault();
        verifyPinAndExecute(pinDigitsRef.current);
      }
    };
    window.addEventListener('keydown', onPinKeyDown);
    return () => window.removeEventListener('keydown', onPinKeyDown);
  }, [pinStep, pinVerifying, pinDigits]);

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

  const doOpenDrawerNoSale = async (staff) => {
    if (actionLoading) return;
    setActionLoading(true);
    try {
      const { kickLanCashDrawer, recordServerPrintAudit } = await import('../../src/lib/commander/escposPrinter');
      const res = await kickLanCashDrawer();
      await recordServerPrintAudit({
        actionType: 'drawer_kick',
        kind: 'no_sale_drawer',
        title: 'No-Sale Cash Drawer Open',
        reason: 'PIN-Authorized No-Sale Cash Drawer Open',
        staffName: staff?.display_name || staff?.name || 'Staff',
        ok: Boolean(res?.kicked || res?.ok),
      }).catch(() => {});
      if (res?.kicked || res?.ok) {
        setMessage({ type: 'success', text: `Cash Drawer Opened (No Sale) By ${staff?.display_name || staff?.name || 'Staff'}` });
      } else {
        setMessage({ type: 'warning', text: res?.error || 'Could Not Pulse Cash Drawer - Check Star LAN Printer In Print Station' });
      }
    } catch {
      setMessage({ type: 'error', text: 'Cash Drawer Open Failed - Check Print Station Connection' });
    } finally {
      setActionLoading(false);
    }
  };

  // Buy-In Receipt (C-P0-2: safe error extraction & readJson)
  const doBuyIn = async (staff) => {
    if (actionLoading) return;
    const amt = parseFloat(buyInAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setMessage({ type: 'error', text: 'Enter A Valid Amount' });
      return;
    }
    setActionLoading(true);
    try {
      const playerName = selectedPlayer?.player_name || 'Walk-Up';
      const { resilientWrite } = await loadResilientWrite();
      const wr = await resilientWrite(
        '/api/commander/cashier',
        {
          method: 'POST',
          headers: buildStaffOverrideHeaders(staff),
          body: {
            venue_id: venueId,
            player_name: playerName,
            // The member card this buy-in is for, by id (the route verifies it
            // belongs to this room and ties the ledger row to it).
            ...(realMemberId(selectedPlayer) ? { member_id: realMemberId(selectedPlayer) } : {}),
            type: 'buy_in',
            amount: amt,
            payment_method: payMethod,
            override_staff_session: staff?.sig ? staff : undefined,
          },
        },
        {
          actionType: 'cashier_tx',
          label: `Buy-In ${formatCurrency(amt)} (${playerName})`,
        }
      );
      if (wr.queuedOffline) {
        setShowBuyIn(false);
        setMessage({ type: 'warning', text: `Offline - Buy-In (${formatCurrency(amt)}, ${playerName}) Queued For Auto-Sync` });
        return;
      }
      const res = wr.res;
      const json = wr.data;
      if (wr.ok && json?.success) {
        const saved = apiData(json);
        const { autoPrintThermalReceipt, signCashierReceiptUrl } = await loadCashierUtils();
        setMessage({ type: 'success', text: `Buy-In Recorded, ${formatCurrency(amt)}, ${playerName}` });
        setShowBuyIn(false);
        const printed = await autoPrintThermalReceipt({
          ...saved,
          type: 'buy_in',
        }, receiptOptions);
        if (!printed) {
          setMessage({ type: 'warning', text: 'Buy-In Recorded, Check Print Station Before Reprinting' });
        }
        playSuccessSound();
        busEmit.celebration('confetti');
        showSuccessPopup({ title: 'Buy-In Recorded', amount: formatCurrency(amt), detail: playerName });
        const receiptVerificationUrl = await signCashierReceiptUrl(commanderFetch, saved?.id || saved?.transaction?.id, venueId);
        emitCustomerDisplay({
          title: 'Buy-In Complete',
          playerName,
          compBalance: selectedPlayer?.comp_balance,
          timeRemainingMinutes: showClubFeatures ? selectedPlayer?.time_balance_minutes ?? null : null,
          items: [{ label: 'Chip Buy-In', amount: amt }],
          total: amt,
          status: 'completed',
          ...(receiptVerificationUrl ? { receiptVerificationUrl } : {}),
        });
        setBuyInAmount('');
        fetchData();
        broadcastChange('members');
      } else {
        setMessage({ type: 'error', text: extractErrorMessage(json, 'Transaction Failed') });
      }
    } catch (err) {
      console.warn('Buy-in error:', err);
      setMessage({ type: 'error', text: 'Buy-In Failed, Please Try Again' });
    } finally {
      setActionLoading(false);
    }
  };

  // Cash-Out, Table Chip Fill, Table Credit (P1 Cage Operations)
  const doCageOperation = async (payload, staff) => {
    if (actionLoading) return;
    const amt = parseFloat(payload?.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setMessage({ type: 'error', text: 'Enter A Valid Amount' });
      return;
    }
    setActionLoading(true);
    try {
      const { createIdempotencyKey } = await loadResilientWrite();
      const res = await commanderFetch('/api/commander/cashier', {
        method: 'POST',
        // One key per submitted operation: a retry of this request is one row.
        headers: { ...buildStaffOverrideHeaders(staff), 'X-Idempotency-Key': createIdempotencyKey('cashier_cage') },
        body: JSON.stringify({
          venue_id: venueId,
          player_name: payload.player_name,
          // Set by the dialog only for a player operation with a member card selected.
          ...(payload.member_id ? { member_id: payload.member_id } : {}),
          table_number: payload.table_number || null,
          type: payload.type,
          amount: amt,
          payment_method: payload.payment_method || 'cash',
          notes: payload.notes || null,
          override_staff_session: staff?.sig ? staff : undefined,
        }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const saved = apiData(json);
        const { getTxDisplayMeta, autoPrintThermalReceipt, signCashierReceiptUrl } = await loadCashierUtils();
        const meta = getTxDisplayMeta({ type: payload.type });
        setMessage({ type: 'success', text: `${meta.label} Recorded, ${formatCurrency(amt)}, ${payload.player_name}` });
        setCageOpMode(null);
        const printed = await autoPrintThermalReceipt({
          ...saved,
          type: payload.type,
        }, receiptOptions);
        if (!printed) {
          setMessage({ type: 'warning', text: `${meta.label} Recorded, Check Print Station Before Reprinting` });
        }
        playSuccessSound();
        showSuccessPopup({ title: `${meta.label} Recorded`, amount: formatCurrency(amt), detail: payload.player_name });
        const receiptVerificationUrl = await signCashierReceiptUrl(commanderFetch, saved?.id || saved?.transaction?.id, venueId);
        emitCustomerDisplay({
          title: `${meta.label} Complete`,
          playerName: payload.player_name,
          items: [{ label: meta.label, amount: amt }],
          total: amt,
          status: 'completed',
          ...(receiptVerificationUrl ? { receiptVerificationUrl } : {}),
        });
        fetchData();
        broadcastChange('members');
      } else {
        setMessage({ type: 'error', text: extractErrorMessage(json, 'Cage Operation Failed') });
      }
    } catch (err) {
      console.warn('Cage operation error:', err);
      setMessage({ type: 'error', text: 'Cage Operation Failed, Please Try Again' });
    } finally {
      setActionLoading(false);
    }
  };

  // Resolve selected time option by unique key (prevents duplicate-duration collisions)
  const getSelectedTimeOption = () => {
    if (!selectedTime) return null;
    return TIME_OPTIONS.find(o => o.key === selectedTime)
      || TIME_OPTIONS.find(o => o.minutes === selectedTime)
      || null;
  };

  // Add Time to Player (atomic time_balance_delta — no client-side RMW race; C-P0-4 rate guard)
  const doAddTime = async (staff) => {
    if (actionLoading) return;
    if (timePricingUnavailable) {
      setMessage({ type: 'error', text: 'Time Rate Unavailable, Retry Pricing Or Configure Time Billing' });
      return;
    }
    const timeOpt = getSelectedTimeOption();
    const mins = timeOpt?.minutes || 0;
    if (mins <= 0) { setMessage({ type: 'error', text: 'Select A Time Package' }); return; }
    if (!selectedPlayer?.id) { setMessage({ type: 'error', text: 'Select A Player First' }); return; }
    if (String(selectedPlayer.id).startsWith('wl-')) {
      setMessage({ type: 'error', text: 'Waitlist Player Only, Register Them As A Member First' });
      return;
    }
    const price = timeOpt?.price || 0;
    if (price <= 0) {
      setMessage({ type: 'error', text: 'Time Package Price Unavailable, Refresh Pricing First' });
      return;
    }
    const timeLabelPkg = timeOpt?.label || `${mins} Min`;

    // Keep a pending intent across a lost response or reload. Store only the
    // operation ID; a completed purchase releases this slot for a new sale.
    const purchaseSlot = `commander.prepaid.${JSON.stringify([venueId, selectedPlayer.id, mins, price, timePayMethod, staff?.id])}`;
    let operation;
    try {
      operation = sessionStorage.getItem(purchaseSlot) || generateCashierUuid();
      sessionStorage.setItem(purchaseSlot,operation);
    } catch {
      setMessage({ type: 'error', text: 'The Cashier Cannot Save A Purchase Receipt Key On This Device' });
      return;
    }
    setActionLoading(true);
    try {
      const headers = buildStaffOverrideHeaders(staff);

      const res = await commanderFetch('/api/commander/cashier/prepaid', {
        method: 'POST',
        headers: { ...headers, 'X-Idempotency-Key': `prepaid_${operation}` },
        body: JSON.stringify({
          venue_id: venueId, player_name: selectedPlayer.player_name, type: 'time_purchase',
          amount: price, payment_method: timePayMethod,
          prepaid_card: { member_id: selectedPlayer.id, minutes: mins, operation_id: operation },
          override_staff_session: staff?.sig ? staff : undefined,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.prepaid_settled) {
        setMessage({ type: 'error', text: extractErrorMessage(json, 'Prepaid Purchase Unconfirmed. Check The Cashier Receipt.') });
        return;
      }
      if (apiData(json).voided_at) {
        sessionStorage.removeItem(purchaseSlot);
        setMessage({ type: 'warning', text: 'This Purchase Was Already Voided. Review Its Cashier Receipt.' });
        fetchData();
        return;
      }
      const wasReplayed = Boolean(json?.replayed || apiData(json)?.replayed);
      const newBalance = json.prepaid_balance;
      const transaction = apiData(json);
      const hours = Math.floor(mins / 60);
      const remainMins = mins % 60;
      const timeLabel = hours > 0 ? `${hours}h ${remainMins > 0 ? `${remainMins}m` : ''}`.trim() : `${mins}m`;
      setSelectedPlayer(prev => prev ? { ...prev, time_balance_minutes: newBalance } : prev);
      setShowAddTime(false);
      setSelectedTime(null);
      sessionStorage.removeItem(purchaseSlot);
      if (wasReplayed) {
        setMessage({ type: 'success', text: 'Purchase Already Recorded - Balance Confirmed' });
        fetchData();
        broadcastChange('members');
        return;
      }
      playSuccessSound();
      busEmit.celebration('confetti');
      const newHrs = Math.floor(newBalance / 60);
      const newRm = newBalance % 60;
      showSuccessPopup({
        title: 'Time Added',
        amount: formatCurrency(price),
        detail: `${timeLabel} - ${selectedPlayer.player_name}`,
        balance: `New Balance: ${newHrs}h ${newRm > 0 ? `${newRm}m` : ''}`.trim(),
      });
      emitCustomerDisplay({
        title: 'Table Time Purchase',
        playerName: selectedPlayer.player_name,
        compBalance: selectedPlayer?.comp_balance,
        timeRemainingMinutes: newBalance,
        items: [{ label: `Table Time (${timeLabelPkg})`, amount: price }],
        total: price,
        status: 'completed',
      });
      setMessage({ type: 'success', text: `Added ${timeLabel}, ${formatCurrency(price)}, ${selectedPlayer.player_name}` });
      fetchData();
      broadcastChange('members');

      const { autoPrintThermalReceipt } = await loadCashierUtils();
      await autoPrintThermalReceipt({
        ...transaction,
        type: 'time_purchase',
        timeLabel,
        new_balance_minutes: newBalance,
      }, receiptOptions);
    } catch (err) {
      console.warn('Add time error:', err);
      setMessage({ type: 'error', text: 'Add Time Failed, Please Try Again' });
    } finally {
      setActionLoading(false);
    }
  };

  // Update Membership (C-P0-2 & C-P0-3)

  const quoteMemberId = selectedPlayer?.id && !String(selectedPlayer.id).startsWith('wl-') ? selectedPlayer.id : null;
  useEffect(() => {
    if (!showMembership || !selectedTier || !quoteMemberId || !venueId) {
      setMembershipQuote(null); setMembershipQuoteError(''); return undefined;
    }
    let alive = true;
    setMembershipQuoteLoading(true);
    const qs = new URLSearchParams({ venue_id: String(venueId), member_id: quoteMemberId, plan_id: selectedTier });
    if (membershipPromo) qs.set('promo_code', membershipPromo);
    // A quote that did not arrive is an error with a retry, never "no quote":
    // without it the desk would show (and try to collect) the list price with
    // the member's unused-time credit silently left out.
    const quoteFailed = (text) => {
      if (!alive) return;
      setMembershipQuote(null);
      setMembershipQuoteError(text || MEMBERSHIP_QUOTE_FAILED);
    };
    commanderFetch(`/api/commander/memberships/lifecycle?${qs}`, {})
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (!alive) return;
        if (apiFailed(res, json)) { quoteFailed(apiMessage(json, MEMBERSHIP_QUOTE_FAILED)); return; }
        const data = apiData(json);
        if (!data?.quote) { quoteFailed(data?.quote_error); return; }
        setMembershipQuote(data.quote);
        setMembershipQuoteError('');
      })
      .catch(() => quoteFailed(''))
      .finally(() => { if (alive) setMembershipQuoteLoading(false); });
    return () => { alive = false; };
  }, [showMembership, selectedTier, quoteMemberId, venueId, membershipPromo, membershipQuoteAttempt]);

  useEffect(() => {
    if (!showMembership) { setMembershipPromoInput(''); setMembershipPromo(''); }
  }, [showMembership]);

  const doUpdateMembership = async (staff) => {
    if (actionLoading) return;
    if (membershipPricingUnavailable) {
      setMessage({ type: 'error', text: 'Pricing Unavailable, Manager Sign-In Required' });
      return;
    }
    if (!selectedTier) { setMessage({ type: 'error', text: 'Select A Membership Tier' }); return; }
    if (!selectedPlayer?.id) { setMessage({ type: 'error', text: 'Select A Player First' }); return; }
    if (String(selectedPlayer.id).startsWith('wl-')) {
      setMessage({ type: 'error', text: 'Waitlist Player Only, Register Them As A Member First' });
      return;
    }
    const tierInfo = MEMBERSHIP_TIERS.find(t => t.planId === selectedTier);
    if (!tierInfo?.planId) {
      setMessage({ type: 'error', text: 'Select An Available Membership Plan' });
      return;
    }

    const memberId = selectedPlayer.id;
    const slot = `commander.membership.${JSON.stringify([venueId, memberId])}`;
    // The desk only collects a price the server quoted for this member, plan
    // and promo. No usable quote (failed, refused or still loading) is a stop,
    // never a fall back to the list price.
    const quoteUsable = Boolean(membershipQuote && membershipQuote.plan_id === tierInfo.planId
      && Number.isFinite(Number(membershipQuote.final_price)) && Number(membershipQuote.final_price) >= 0
      && (membershipQuote.promo_code || '') === (membershipPromo || ''));
    if (!quoteUsable) {
      setMessage({ type: 'error', text: membershipQuoteError || (membershipPromo ? 'Wait For The Promo Price Before Collecting' : MEMBERSHIP_QUOTE_FAILED) });
      return;
    }
    // Same shape as before this guard (a quoted sale), so an unconfirmed receipt key saved earlier still matches.
    const intent = JSON.stringify([tierInfo.planId, memberPayMethod, staff?.id, membershipPromo, true]);
    let operation;
    let priceAtConfirmation;
    try {
      const pending = JSON.parse(sessionStorage.getItem(slot));
      if (pending && pending.intent !== intent) {
        setMessage({ type: 'error', text: 'A Membership Receipt Is Unconfirmed. Retry With The Original Plan, Payment Method, Promo Code, And Staff PIN.' });
        return;
      }
      operation = pending?.operation || generateCashierUuid();
      priceAtConfirmation = pending?.price ?? Number(membershipQuote.final_price);
      sessionStorage.setItem(slot, JSON.stringify({ intent, operation, price: priceAtConfirmation }));
    } catch {
      setMessage({ type: 'error', text: 'The Cashier Cannot Save A Membership Receipt Key On This Device' });
      return;
    }

    setActionLoading(true);
    try {
      const headers = buildStaffOverrideHeaders(staff);
      const res = await commanderFetch('/api/commander/cashier/membership', {
        method: 'POST',
        headers: { ...headers, 'X-Idempotency-Key': `membership_${operation}` },
        body: JSON.stringify({
          venue_id: venueId, player_name: selectedPlayer.player_name, type: 'membership',
          member_id: memberId, plan_id: tierInfo.planId, operation_id: operation,
          amount: priceAtConfirmation, payment_method: memberPayMethod,
          // quoteUsable is always true past the guard above; the form is kept for membershipLifecycle.test.js.
          ...(quoteUsable ? { apply_credit: true, ...(membershipPromo ? { promo_code: membershipPromo } : {}) } : {}),
          override_staff_session: staff?.sig ? staff : undefined,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.membership_settled) {
        // Only an explicit database refusal proves this operation made no write.
        if (json?.code === 'MEMBERSHIP_NOT_POSTED') sessionStorage.removeItem(slot);
        setMessage({ type: 'error', text: extractErrorMessage(json, 'Membership Receipt Unconfirmed. Retry The Same Request.') });
        return;
      }
      const transaction = apiData(json);
      sessionStorage.removeItem(slot);
      if (!club.current()) return;
      const membership = json.membership;
      setSelectedPlayer(prev => prev?.id === memberId ? { ...prev, ...membership } : prev);
      fetchData();
      broadcastChange('members');
      if (transaction.voided_at) {
        setMessage({ type: 'warning', text: 'This Membership Receipt Was Already Voided.' });
        return;
      }

      const price = Number(transaction.amount);
      const name = transaction.player_name;
      const planName = json.membership_plan_name || tierInfo.label;
      const expires = new Date(json.membership_expires_at).toLocaleDateString();
      setShowMembership(false);
      playSuccessSound();
      busEmit.celebration('confetti');
      showSuccessPopup({
        title: 'Membership Updated', amount: formatCurrency(price),
        detail: `${planName} Membership - ${name}`, balance: `Expires: ${expires}`,
      });
      emitCustomerDisplay({
        title: 'Membership Updated', playerName: name,
        items: [{ label: `${planName} Membership`, amount: price }], total: price, status: 'completed',
      });
      setMessage({ type: 'success', text: `${planName} Membership, ${formatCurrency(price)}, ${name}` });
      const { autoPrintThermalReceipt } = await loadCashierUtils();
      await autoPrintThermalReceipt({
        ...transaction, tier: planName, expires,
      }, receiptOptions);
    } catch (err) {
      console.warn('Membership settlement error:', err);
      setMessage({ type: 'error', text: 'Check The Cashier Receipt. If Unconfirmed, Retry The Same Membership Request.' });
    } finally {
      setActionLoading(false);
    }
  };

  // Void or Refund a transaction
  const voidTransaction = (txId, type, details) => {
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

  // Prepaid and membership refunds post both receipts and the card change in one request.
  const executeVoid = async (txId, type, details, actionLabel, staff, reason) => {
    if (actionLoading) return;
    const taggedMember = String(details.notes || '').match(/\[MEMBER:([^\]]+)\]/);
    const memberId = details.member_id || taggedMember?.[1];
    const cardVoid = type === 'time' && !details.session_id && (details.prepaid_receipt_id || /^Time Purchase:/i.test(details.notes || ''));
    if (cardVoid && !details.prepaid_receipt_id && !memberId) {
      setMessage({ type: 'error', text: 'The Original Receipt Has No Member ID. Verify The Card Before Reversing This Transaction.' });
      return;
    }
    await requestConfirm(
      `${actionLabel} This Transaction At ${club.name} For ${formatCurrency(details.amount || 0)}?`,
      async () => {
        if (!club.current()) return setMessage({ type: 'error', text: CLUB_CHANGED });
        setActionLoading(true);
        let originalVoided = false;
        try {
          const headers = buildStaffOverrideHeaders(staff);
          const voidAmount = parseFloat(details.amount) || 0;

          // 1. Mark the ORIGINAL transaction as voided FIRST (atomic double-void guard on server)
          const voidPath = type === 'membership' ? '/api/commander/cashier/membership'
            : cardVoid ? '/api/commander/cashier/prepaid' : '/api/commander/cashier';
          const patchRes = await commanderFetch(voidPath, {
            method: 'PATCH',
            headers,
            body: JSON.stringify({
              transaction_id: txId, prepaid_void: Boolean(cardVoid),
              void_reason: reason,
              override_staff_session: staff?.sig ? staff : undefined,
            }),
          });
          const patchJson = await readJson(patchRes);
          if (!patchRes.ok || !patchJson?.success) {
            setMessage({
              type: 'error',
              text: extractErrorMessage(patchJson, 'Transaction Already Voided, Cannot Void Again'),
            });
            fetchData();
            return;
          }

          originalVoided = true;

          const original = apiData(patchJson);
          let reversalNumber = original.void_transaction_id;
          let auditConfirmed = true;
          if (patchJson.membership_settled) {
            setSelectedPlayer(prev => prev?.id === patchJson.membership_member_id ? { ...prev, ...patchJson.membership } : prev);
          } else if (patchJson.prepaid_settled) {
            if (selectedPlayer?.id === patchJson.prepaid_member_id) {
              setSelectedPlayer(prev => prev?.id === patchJson.prepaid_member_id ? { ...prev, time_balance_minutes: patchJson.prepaid_balance } : prev);
            }
          } else {
            // 2. ONLY AFTER PATCH succeeded: write the void audit record
            const voidRes = await commanderFetch('/api/commander/cashier', {
              method: 'POST',
              // One void audit row per voided transaction, however often this runs.
              headers: { ...headers, 'X-Idempotency-Key': `void_audit_${txId}` },
              body: JSON.stringify({
                venue_id: venueId,
                player_name: details.player_name || 'Unknown',
                type: 'void',
                amount: voidAmount,
                payment_method: details.payment_method || 'cash',
                notes: `${actionLabel.toUpperCase()} - TX #${txId}`,
                override_staff_session: staff?.sig ? staff : undefined,
              }),
            });
            const voidJson = await readJson(voidRes);
            auditConfirmed = voidRes.ok && voidJson?.success;
            reversalNumber = apiData(voidJson)?.id;
            if (!voidRes.ok || !voidJson?.success) {
              console.warn('Void audit record warning:', extractErrorMessage(voidJson, 'Audit Entry Warning'));
            }

          }

          if (!auditConfirmed || !reversalNumber) throw new Error('Void Audit Receipt Unconfirmed');
          // Auto-print paired *** VOIDED *** audit receipt (non-blocking; never rolls back committed void)
          try {
            const {
              buildVoidReceiptHtml,
              buildVoidThermalPayload,
              autoPrintReceipt,
            } = await import('../../src/lib/commander/receiptTemplates');
            const voidReceiptData = {
              venueName: receiptOptions.venueName || venueName || 'Club Commander',
              venueLogoUrl: receiptOptions.venueLogoUrl || '',
              originalReceiptNumber: txId,
              transactionNumber: reversalNumber,
              txId,
              amount: voidAmount,
              playerName: details.player_name || 'Player',
              transactionType: type || 'Transaction',
              reason: original.void_reason || reason,
              staffName: original.staff_name || original.authorized_by,
              authorizerName: original.authorized_by,
              supervisorName: original.authorized_by,
              timestamp: original.voided_at,
            };
            await autoPrintReceipt({
              html: buildVoidReceiptHtml(voidReceiptData),
              thermalReceipts: [buildVoidThermalPayload(voidReceiptData)],
              title: `${actionLabel} Receipt #${voidReceiptData.originalReceiptNumber}`,
              role: 'cage',
              receiptKind: 'void_slip',
              auditActionType: 'void_slip',
              openDrawer: false,
              playerName: voidReceiptData.playerName,
              dedupeKey: `void-slip:${txId}`,
            });
          } catch { /* non-blocking thermal void slip */ }
          setMessage({ type: 'success', text: `${actionLabel} Processed, ${formatCurrency(voidAmount)}` });
          playSuccessSound();
          showSuccessPopup({
            title: `${actionLabel} Processed`,
            amount: formatCurrency(voidAmount),
            detail: details.player_name || 'Unknown',
          });
          emitCustomerDisplay({
            title: `${actionLabel} Processed`,
            playerName: details.player_name || 'Player',
            items: [{ label: `${actionLabel} Adjustment`, amount: voidAmount }],
            total: voidAmount,
            status: 'voided',
          });
          fetchData();
          broadcastChange('members');
        } catch (err) {
          console.warn('Void error:', err);
          setMessage({ type: 'error', text: originalVoided
            ? `Original Transaction Voided. Check The Cashier And Member Receipts. ${err.message}`
            : `${actionLabel} Unconfirmed. Check The Original Transaction Before Retrying.` });
          fetchData();
        } finally {
          setActionLoading(false);
        }
      },
      {
        confirmLabel: `Confirm ${actionLabel}`,
        variant: 'danger',
      }
    );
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

  // Load player transaction history
  const loadPlayerHistory = async () => {
    if (!selectedPlayer?.player_name) return;
    setPlayerHistoryLoading(true);
    setShowPlayerHistory(true);
    try {
      // A member's history is read by member id and no name is sent: the
      // route finds same-name rows tied to no member from the member record
      // (include_name_matches=1) and marks them, and the dialog lists them in
      // their own unconfirmed section. A player with no member card (a
      // waitlist-only search result) has no record to read, so that one case
      // is still found by name; every such row is unconfirmed.
      const historyMemberId = realMemberId(selectedPlayer);
      const historyName = selectedPlayer.player_name;
      const qs = new URLSearchParams({ venue_id: String(venueId), limit: '100' });
      if (historyMemberId) {
        qs.set('member_id', historyMemberId);
        qs.set('include_name_matches', '1');
      } else qs.set('player_name', historyName);
      const res = await commanderFetch(`/api/commander/cashier?${qs.toString()}`, {});
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setPlayerHistory(asArray(json?.data).map(row => ({
          ...row,
          player_name: row.player_name || historyName,
          matched_by: row.matched_by || (historyMemberId ? 'member' : 'name'),
        })));
      } else {
        // A failed load is an error, never "No Transactions Found".
        setPlayerHistory([]);
        setShowPlayerHistory(false);
        setMessage({ type: 'error', text: extractErrorMessage(json, 'Could Not Load Player History') });
      }
    } catch {
      setPlayerHistory([]);
      setShowPlayerHistory(false);
      setMessage({ type: 'error', text: 'Could Not Load Player History' });
    } finally {
      setPlayerHistoryLoading(false);
    }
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

  const toastClassesFor = (type) => (type === 'error'
    ? 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/30'
    : 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30');

  return (
    <CommanderLayout title="Cashier" backHref="/commander/dashboard">
      <SEOHead title="Commander - Cashier" description="Club Commander Poker Room Management Tool." noindex={true} />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">

        <InlineStyle css={`
          @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
          @keyframes scaleIn { from { transform: scale(0.8); opacity: 0; } to { transform: scale(1); opacity: 1; } }
        `} />

        {/* Message Toasts (C-P0-2: guaranteed string). The stack never blocks the page: only Dismiss takes the pointer. */}
        {messages.length > 0 && (
          <div className="fixed top-3 inset-x-4 z-[100000] mx-auto max-w-xl flex flex-col gap-2 pointer-events-none" data-testid="cashier-toast">
            {messages.map((item) => (
              <div
                key={item.id}
                className={`px-4 py-3 rounded-xl flex items-center gap-2 text-sm font-medium shadow-2xl backdrop-blur ${toastClassesFor(item.type)}`}
                role={item.type === 'success' ? 'status' : 'alert'}
                data-testid="cashier-toast-message"
                data-message-type={item.type}
              >
                {item.type === 'success'
                  ? <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  : <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />}
                <span className="flex-1 min-w-0">{item.text}</span>
                {item.type !== 'success' && (
                  <SatinButton
                    variant="ghost"
                    size="sm"
                    onClick={() => dismissMessage(item.id)}
                    aria-label="Dismiss Message"
                    data-testid="cashier-toast-dismiss"
                    className="pointer-events-auto shrink-0 inline-flex items-center gap-1 text-xs font-bold"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" /> Dismiss
                  </SatinButton>
                )}
              </div>
            ))}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" aria-hidden="true" />
          </div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={fetchData} />
        ) : (
          <div className={cashierStyles.workspace}>
            <CobaltCashierActions
              showClubFeatures={showClubFeatures}
              scanning={scanning}
              onScan={() => { if (scanning) cancelScan(); else openPlayerSearch(); }}
              onAction={openPriorityAction}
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
                      <SatinButton size="sm" onClick={loadPlayerHistory}><History size={15} /> History</SatinButton>
                      <SatinButton size="sm" onClick={() => openPrintCardFor(selectedPlayer)}><Printer size={15} /> Print Card</SatinButton>
                      <SatinButton size="sm" onClick={() => openPlayerSearch()}>Switch Player</SatinButton>
                      <SatinButton variant="ghost" size="sm" aria-label="Clear Selected Player"
                        onClick={() => { setSelectedPlayer(null); emitCustomerDisplay({ clear: true }); }}><X size={17} /></SatinButton>
                    </div>
                  </div>
                ) : (
                  <div className={cashierStyles.playerEmpty}><Users size={20} aria-hidden="true" /><span>No Player Selected · Walk-Up Mode Available</span></div>
                )}
              </SatinPanel>
            {matchedPreorder?.order && (
              <div
                data-testid="cashier-preorder-pickup-banner"
                data-identity={matchedPreorder.confirmed ? 'member' : 'name'}
                role="status"
                className="mx-2 mb-2 p-3 rounded-xl bg-[#1054AE]/20 border border-[#1054AE] flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="text-xs font-extrabold text-[#F2F7FF]">
                    {matchedPreorder.confirmed ? 'Pending Chip Pre-Order' : 'Unconfirmed: Same Name, Not Linked To This Card'}: ${Number(matchedPreorder.order.total_amount || 0).toLocaleString()}
                  </p>
                  <p className="text-[11px] text-[#BDD0E2]">
                    {matchedPreorder.order.player_name}
                    {matchedPreorder.order.table_number ? ` · Table ${matchedPreorder.order.table_number}` : ''}
                    {matchedPreorder.order.seat_number ? ` Seat ${matchedPreorder.order.seat_number}` : ''}
                  </p>
                  {!matchedPreorder.confirmed && (
                    <label className="mt-1.5 flex items-start gap-2 text-[11px] font-semibold text-[#F2F7FF]">
                      <input
                        type="checkbox"
                        data-testid="cashier-preorder-confirm-identity"
                        checked={preorderIdentityConfirmed}
                        onChange={(e) => setPreorderIdentityConfirmed(e.target.checked)}
                        className="mt-0.5 w-4 h-4 accent-[#0C55C0]"
                      />
                      <span>This Order Was Placed By Name Only. I Confirmed It Belongs To This Player.</span>
                    </label>
                  )}
                </div>
                <SatinButton
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={dispensingPreorder || (!matchedPreorder.confirmed && !preorderIdentityConfirmed)}
                  onClick={handleDispensePreorder}
                  data-testid="cashier-preorder-dispense"
                  className="text-xs font-bold"
                >
                  {dispensingPreorder ? 'Dispensing...' : 'Dispense Pre-Order & Print Receipt'}
                </SatinButton>
              </div>
            )}

            {/* Camera view when scanning */}
            {scanning && (
              <div className="mx-2 mb-2 rounded-2xl overflow-hidden border-2 border-[#445E77] bg-black relative">
                <video ref={videoRef} className="w-full aspect-[4/3] object-cover" playsInline muted />
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-48 h-48 border-2 border-white/30 rounded-2xl" />
                </div>
                <SatinButton
                  variant="danger"
                  size="sm"
                  onClick={cancelScan}
                  className="absolute top-3 right-3 px-4 py-2 text-sm font-bold z-10"
                >
                  Stop Scanning
                </SatinButton>
              </div>
            )}

            </CobaltCashierActions>

            {!venueMode.known && <div className={cashierStyles.configurationNotice} role="status">
              <span>{pricingLoading ? 'Loading Venue Preferences...' : 'Venue Preferences Are Unavailable.'}</span>
              {!pricingLoading && <SatinButton size="sm" onClick={loadPricing}>Retry Venue Preferences</SatinButton>}
            </div>}

            <div className={cashierStyles.drawer}>
              <CageReconciliationBar transactions={transactions} summary={summary} venueId={venueId} businessDate={businessDate}
                showClubFeatures={showClubFeatures} onRefresh={fetchData} refreshing={refreshing}
                onNavigateCloseDay={() => router.push('/commander/close-day')} />
            </div>
            <PrinterHealthBanner className="mt-3" />

            <CashierMoreTools expanded={showMoreTools} onToggle={() => setShowMoreTools(value => !value)} alertCount={title31AlertCount}>
            <div className={cashierStyles.deviceToolbar}>
              <SatinButton
                variant="secondary"
                size="sm"
                pressed={nfcListening}
                onClick={handleNfcTap}
                className={`px-3 py-1.5 text-xs font-bold flex items-center gap-1.5 ${
                  nfcListening ? 'text-[#F2F7FF] animate-pulse' : 'text-[#F2F7FF]'
                }`}
              >
                <Nfc className="w-3.5 h-3.5" aria-hidden="true" />
                {nfcListening ? 'Listening NFC...' : 'NFC Tap'}
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                pressed={thermalConnected}
                onClick={handleThermalToolbarPrint}
                className={`px-3 py-1.5 text-xs font-bold flex items-center gap-1.5 ${
                  thermalConnected ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'
                }`}
              >
                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                {thermalConnected ? 'Thermal Print Ready' : 'Thermal Print'}
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                data-testid="cashier-open-drawer-no-sale-btn"
                disabled={actionLoading}
                onClick={() => requestPinFor({ type: 'open_drawer_no_sale' })}
                className="px-3 py-1.5 text-xs font-bold flex items-center gap-1.5 text-[#F2F7FF]"
              >
                <Vault className="w-3.5 h-3.5" aria-hidden="true" />
                Open Drawer (No Sale)
              </SatinButton>
            </div>

              <SatinPanel depth="inset" className={cashierStyles.scanPreference}>
                <label htmlFor="cashier-station-scan-mode">Station QR Scan Default</label>
                <select id="cashier-station-scan-mode" data-testid="cashier-station-scan-mode" value={defaultScanMode}
                  onChange={event => handleChangeScanMode(event.target.value)} className="px-3 py-2 text-sm">
                  <option value="register_tournament">Tournament Registration</option>
                  <option value="seat_cash">Cash Game Seating</option>
                  <option value="buy_in">Cash Game Buy-In</option>
                  <option value="cash_out">Chip Cash-Out</option>
                  <option value="profile_only">Pull Account Only</option>
                </select>
              </SatinPanel>
              <ChipPreorderQueuePanel member={selectedPlayer} />
              <div className={cashierStyles.secondaryGrid}>
                {[
                  { label: 'Table Chip Fill', Icon: Layers, onClick: () => setCageOpMode('chip_fill') },
                  { label: 'Table Chip Credit', Icon: ArrowDownLeft, onClick: () => setCageOpMode('table_credit') },
                  { label: 'Seat In Cash Game', Icon: Armchair, onClick: () => setSeatOrTournMode('seat_cash') },
                  { label: showLog ? 'Hide Transaction Log' : 'Transaction Log', Icon: ListOrdered, onClick: () => setShowLog(!showLog), pressed: showLog },
                  { label: 'Chip Fills', Icon: Coins, onClick: () => setShowChipFillsDrawer(true), pressed: showChipFillsDrawer },
                  { label: 'Vault & Markers', Icon: Vault, onClick: () => setShowVaultMarkersDrawer(true), pressed: showVaultMarkersDrawer },
                  { label: 'Cage Tools & Title 31', Icon: ShieldAlert, onClick: () => setShowComplianceDrawer(true), pressed: showComplianceDrawer, badge: title31AlertCount },
                  { label: 'Print New Card', Icon: Printer, onClick: () => openPrintCardFor(selectedPlayer) },
                  { label: 'League Escrow & Dues', Icon: Trophy, onClick: () => setShowLeagueEscrowPanel((prev) => !prev), pressed: showLeagueEscrowPanel },
                ].map(({ label, Icon, onClick, pressed, badge }) => (
                  <SatinButton key={label} variant="secondary" className={cashierStyles.secondaryAction} onClick={onClick} pressed={pressed}>
                    <Icon size={20} aria-hidden="true" /><span>{label}</span>{badge > 0 && <span className={cashierStyles.alertCount}>{badge}</span>}
                  </SatinButton>
                ))}
              </div>
              {/* === LEAGUE ESCROW & DUES QUICK-VIEW PANEL (Lazy-Loaded) === */}
              {showLeagueEscrowPanel && (
                <CageLeagueEscrowPanel
                  venueId={venueId}
                  onClose={() => setShowLeagueEscrowPanel(false)}
                />
              )}
            {/* === TRANSACTION LOG (Lazy-Loaded) === */}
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

        {voidDraft && (
          <SatinDialog id="cashier-void-reason" open onDismiss={() => setVoidDraft(null)} tone="danger"
            labelledBy="cashier-void-reason-title" sheetClassName="max-w-sm p-5"
          >
            <form className="space-y-3" onSubmit={authorizeVoid}>
              <h2 id="cashier-void-reason-title" className="text-lg font-bold">Reason For Void Or Refund</h2>
              <label className="block text-sm" htmlFor="cashier-void-reason-input">Reason</label>
              <textarea id="cashier-void-reason-input" value={voidReason} onChange={event => setVoidReason(event.target.value)}
                required maxLength={500} rows={3} className="w-full rounded-lg p-2"
              />
              <div className="flex gap-2">
                <SatinButton type="button" onClick={() => setVoidDraft(null)}>Cancel</SatinButton>
                <SatinButton type="submit" variant="danger" disabled={!voidReason.trim()}>Continue</SatinButton>
              </div>
            </form>
          </SatinDialog>
        )}
        <ConfirmDialog />
      </div>
    </CommanderLayout>
  );
}
