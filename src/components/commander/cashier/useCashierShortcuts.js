/** Escape closes the window on top; one key opens Buy-In, Cash-Out, Registration, Add Time, Membership, Prizes, Lock PIN or Find Player. */
import { useEffect } from 'react';
import { isHardwareWedgeBurstActive } from '../../../lib/commander/hardwareWedgeState';

export function useCashierShortcuts({
  showClubFeatures, voidDraft, scanning, showPlayerSearch, showBuyIn, setShowBuyIn, cageOpMode, setCageOpMode,
  showAddTime, setShowAddTime, showMembership, setShowMembership, seatOrTournMode, setSeatOrTournMode,
  showTournamentCashOut, setShowTournamentCashOut, showCancelRegistration, showDrawers, showPlayerHistory, setShowPlayerHistory,
  showPrintCard, setShowPrintCard, showComplianceDrawer, setShowComplianceDrawer, showChipFillsDrawer,
  showVaultMarkersDrawer, setDualCustodyRequired, receiptPreviewTx, setReceiptPreviewTx, setBuyInAmount,
  setPayMethod, setSelectedTime, setSelectedTier, pinStep, setPinStep, pinVerifying, pinCached, onLockPin,
  openPlayerSearchRef, closePlayerSearchRef, cancelScanRef,
}) {
  // Keyboard-first cage shortcuts: Esc closes modals; B=Buy-In, O=Cash-Out, R=Tournament Registration, T=Add Time, M=Membership, P=Tournament Cash Out, L=Lock PIN, /=Find Player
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
        // These satin dialogs own Escape, including the sheet or PIN pad nested in them.
        if (showTournamentCashOut || showCancelRegistration || showDrawers) return;
        return;
      }
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      const anyOpen = pinStep || showComplianceDrawer || receiptPreviewTx || showPrintCard || showPlayerHistory || showPlayerSearch || cageOpMode || showBuyIn || showAddTime || showMembership || seatOrTournMode || showTournamentCashOut || showCancelRegistration || showDrawers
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
      } else if (k === 'r') {
        e.preventDefault();
        setSeatOrTournMode('register_tournament');
      } else if (k === 't' && showClubFeatures) {
        e.preventDefault();
        setSelectedTime(null);
        setShowAddTime(true);
      } else if (k === 'm' && showClubFeatures) {
        e.preventDefault();
        setSelectedTier?.(null);
        setShowMembership(true);
      } else if (k === 'p') {
        e.preventDefault();
        setShowTournamentCashOut?.(true);
      } else if (k === 'l' && pinCached) {
        e.preventDefault();
        onLockPin?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinStep, pinVerifying, pinCached, onLockPin, showComplianceDrawer, receiptPreviewTx, showPrintCard, showPlayerHistory, showPlayerSearch, cageOpMode, showBuyIn, showAddTime, showMembership, seatOrTournMode, showTournamentCashOut, setShowTournamentCashOut, showCancelRegistration, showDrawers, showClubFeatures, scanning, voidDraft, showChipFillsDrawer, showVaultMarkersDrawer, setBuyInAmount, setCageOpMode, setDualCustodyRequired, setPayMethod, setPinStep, setReceiptPreviewTx, setSeatOrTournMode, setSelectedTier, setSelectedTime, setShowAddTime, setShowBuyIn, setShowComplianceDrawer, setShowMembership, setShowPlayerHistory, setShowPrintCard, openPlayerSearchRef, closePlayerSearchRef, cancelScanRef]);
}
