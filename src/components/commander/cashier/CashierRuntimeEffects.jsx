/**
 * Post-First-Paint Runtime Controller for /commander/cashier
 *
 * Loaded via next/dynamic({ ssr: false }) so non-first-paint side effects
 * (deep-link hydration, keyboard shortcuts, BroadcastChannel/Supabase customer
 * counter mirror, membership quote watcher, direct thermal printer reconnect,
 * and browser online/offline telemetry) stay out of /commander/cashier's
 * critical First-Load JS bundle while preserving 100% runtime parity.
 */
import { useEffect } from 'react';
import { useConfirmAction } from '../shared/ConfirmModal';
import { pairedStationName } from '../../../lib/commander/cashier/stationName';
import { expireCashierMessages, nextCashierMessageExpiry } from '../../../lib/commander/cashierFlowDeferred';
import { useCashierDeepLinks } from './useCashierDeepLinks';
import { useCashierShortcuts } from './useCashierShortcuts';
import { useCustomerDisplayMirror } from './useCustomerDisplayMirror';
import { useMembershipQuote } from './useMembershipQuote';
import { useThermalPrinterLink } from './useThermalPrinterLink';

const PIN_WALKAWAY_IDLE_MS = 3 * 60 * 1000;

export default function CashierRuntimeEffects({
  messages,
  setMessages,
  verifiedStaff,
  pinCacheExpiry,
  onStationNameChange,
  confirmRef,
  // Deep links
  router,
  venueId,
  venueName,
  venueConfiguration,
  pricingLoading,
  showClubFeatures,
  pendingAction,
  setPendingAction,
  setPinStep,
  setShowAddTime,
  setShowMembership,
  setSelectedTime,
  setSelectedTier,
  pendingModalRef,
  setSelectedPlayer,
  openCashierFlow,
  setMessage,
  setPendingVoucherToken,
  setSeatOrTournMode,
  // Shortcuts
  voidDraft,
  showPlayerSearch,
  showBuyIn,
  setShowBuyIn,
  cageOpMode,
  setCageOpMode,
  showAddTime,
  showMembership,
  seatOrTournMode,
  showTournamentCashOut,
  setShowTournamentCashOut,
  showCancelRegistration,
  showDrawers,
  showPlayerHistory,
  setShowPlayerHistory,
  showPrintCard,
  setShowPrintCard,
  showComplianceDrawer,
  setShowComplianceDrawer,
  showChipFillsDrawer,
  showVaultMarkersDrawer,
  setDualCustodyRequired,
  receiptPreviewTx,
  setReceiptPreviewTx,
  buyInAmount,
  setBuyInAmount,
  splitTender,
  setPayMethod,
  selectedTime,
  timeOptions,
  selectedTier,
  membershipTiers,
  pinStep,
  pinVerifying,
  pinCached,
  onLockPin,
  openPlayerSearchRef,
  closePlayerSearchRef,
  // Selected player & bridges
  selectedPlayer,
  mirrorEmitRef,
  onThermalConnectedChange,
  onMembershipQuoteState,
  membershipQuoteRetrySeq = 0,
  membershipPromoOverride = null,
  onOfflineChange,
}) {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  useEffect(() => {
    if (confirmRef) confirmRef.current = requestConfirm;
    return () => {
      if (confirmRef) confirmRef.current = null;
    };
  }, [confirmRef, requestConfirm]);

  const { thermalConnected, setThermalConnected } = useThermalPrinterLink();

  useEffect(() => {
    onThermalConnectedChange?.(thermalConnected, setThermalConnected);
  }, [thermalConnected, setThermalConnected, onThermalConnectedChange]);

  const quoteState = useMembershipQuote({ venueId, selectedPlayer, showMembership, selectedTier });

  useEffect(() => {
    if (membershipQuoteRetrySeq > 0) {
      quoteState.setMembershipQuoteAttempt((n) => n + 1);
    }
  }, [membershipQuoteRetrySeq]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (membershipPromoOverride !== null) {
      quoteState.setMembershipPromo(membershipPromoOverride.applied);
      quoteState.setMembershipPromoInput(membershipPromoOverride.input);
    }
  }, [membershipPromoOverride]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    onMembershipQuoteState?.(quoteState);
  }, [
    quoteState.membershipPromoInput,
    quoteState.membershipPromo,
    quoteState.membershipQuote,
    quoteState.membershipQuoteError,
    quoteState.membershipQuoteLoading,
    onMembershipQuoteState,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  const { emitCustomerDisplay } = useCustomerDisplayMirror({
    venueId,
    venueName,
    showClubFeatures,
    selectedPlayer,
    showBuyIn,
    receiptPreviewTx,
    buyInAmount,
    splitTender,
    showAddTime,
    selectedTime,
    timeOptions,
    showMembership,
    selectedTier,
    membershipTiers,
    membershipQuote: quoteState.membershipQuote,
    cageOpMode,
    seatOrTournMode,
    showTournamentCashOut,
  });

  useEffect(() => {
    if (mirrorEmitRef) mirrorEmitRef.current = emitCustomerDisplay;
    return () => {
      if (mirrorEmitRef) mirrorEmitRef.current = null;
    };
  }, [emitCustomerDisplay, mirrorEmitRef]);

  useCashierDeepLinks({
    router,
    venueId,
    venueConfiguration,
    pricingLoading,
    showClubFeatures,
    pendingAction,
    setPendingAction,
    setPinStep,
    setShowAddTime,
    setShowMembership,
    setSelectedTime,
    setSelectedTier,
    pendingModalRef,
    setSelectedPlayer,
    openCashierFlow,
    setMessage,
    setPendingVoucherToken,
    setSeatOrTournMode,
  });

  useCashierShortcuts({
    showClubFeatures,
    voidDraft,
    showPlayerSearch,
    showBuyIn,
    setShowBuyIn,
    cageOpMode,
    setCageOpMode,
    showAddTime,
    setShowAddTime,
    showMembership,
    setShowMembership,
    seatOrTournMode,
    setSeatOrTournMode,
    showTournamentCashOut,
    setShowTournamentCashOut,
    showCancelRegistration,
    showDrawers,
    showPlayerHistory,
    setShowPlayerHistory,
    showPrintCard,
    setShowPrintCard,
    showComplianceDrawer,
    setShowComplianceDrawer,
    showChipFillsDrawer,
    showVaultMarkersDrawer,
    setDualCustodyRequired,
    receiptPreviewTx,
    setReceiptPreviewTx,
    setBuyInAmount,
    setPayMethod,
    setSelectedTime,
    setSelectedTier,
    pinStep,
    setPinStep,
    pinVerifying,
    pinCached,
    onLockPin,
    openPlayerSearchRef,
    closePlayerSearchRef,
  });

  useEffect(() => {
    if (!verifiedStaff || pinCacheExpiry <= Date.now()) {
      if (verifiedStaff) onLockPin?.();
      return undefined;
    }
    const ttlTimer = setTimeout(() => onLockPin?.(), Math.max(0, pinCacheExpiry - Date.now()));
    let idleTimer = setTimeout(() => onLockPin?.(), PIN_WALKAWAY_IDLE_MS);
    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => onLockPin?.(), PIN_WALKAWAY_IDLE_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onLockPin?.();
    };
    window.addEventListener('pointerdown', resetIdle, { passive: true });
    window.addEventListener('keydown', resetIdle);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(ttlTimer);
      clearTimeout(idleTimer);
      window.removeEventListener('pointerdown', resetIdle);
      window.removeEventListener('keydown', resetIdle);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [verifiedStaff, pinCacheExpiry, onLockPin]);

  useEffect(() => {
    if (!onStationNameChange) return undefined;
    const syncStation = () => onStationNameChange(pairedStationName());
    syncStation();
    window.addEventListener('focus', syncStation);
    window.addEventListener('storage', syncStation);
    return () => {
      window.removeEventListener('focus', syncStation);
      window.removeEventListener('storage', syncStation);
    };
  }, [onStationNameChange]);

  useEffect(() => {
    const due = nextCashierMessageExpiry(messages);
    if (due === null || !setMessages) return undefined;
    const t = setTimeout(() => setMessages((stack) => expireCashierMessages(stack, Date.now())), Math.max(0, due - Date.now()));
    return () => clearTimeout(t);
  }, [messages, setMessages]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncOnline = () => onOfflineChange?.(navigator.onLine === false);
    syncOnline();
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    return () => {
      window.removeEventListener('online', syncOnline);
      window.removeEventListener('offline', syncOnline);
    };
  }, [onOfflineChange]);

  return <ConfirmDialog />;
}
