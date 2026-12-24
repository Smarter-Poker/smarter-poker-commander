/** The customer-facing display: same browser and across devices, plus the buy-in and receipt previews. */
import { useRef, useEffect, useCallback } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { cashierSnapshotKey } from '../../../lib/commander/cashierMirror';
import { cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { practiceOn, loadCashierUtils } from './cashierPageBasics';

export function useCustomerDisplayMirror({
  venueId, venueName, showClubFeatures, selectedPlayer, showBuyIn, receiptPreviewTx, buyInAmount,
  splitTender = null, showAddTime = false, selectedTime = null, timeOptions = [],
  showMembership = false, selectedTier = null, membershipTiers = [], membershipQuote = null,
  cageOpMode = null, seatOrTournMode = null, showTournamentCashOut = false,
}) {
  const mirrorRtRef = useRef(null);
  const mirrorBcRef = useRef(null);

  // Dual-layer customer display mirror: same-browser BroadcastChannel/localStorage + cross-device Supabase Realtime
  useEffect(() => {
    if (typeof window === 'undefined' || practiceOn()) return undefined;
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
      import('../../../lib/supabase')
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

  const emitCustomerDisplay = useCallback((snapshot) => {
    if (typeof window === 'undefined' || !venueId || practiceOn()) return;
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
    const validSplit = Array.isArray(splitTender) && splitTender.length === 2
      && splitTender.every((leg) => leg && Number.isFinite(Number(leg.amount)) && Number(leg.amount) > 0)
      ? splitTender
      : null;
    const items = Number.isFinite(amt) && amt > 0
      ? (validSplit
        ? validSplit.map((leg) => ({
            label: `Chip Buy-In (${cashTxPaymentMethodLabel(leg.method)})`,
            amount: Number(leg.amount),
          }))
        : [{ label: 'Chip Buy-In', amount: amt }])
      : [];
    emitCustomerDisplay({
      title: 'Buy-In Preview',
      playerName: selectedPlayer?.player_name || 'Walk-Up',
      compBalance: selectedPlayer?.comp_balance,
      timeRemainingMinutes: showClubFeatures ? selectedPlayer?.time_balance_minutes ?? null : null,
      items,
      total: Number.isFinite(amt) && amt > 0 ? amt : '',
      status: 'pending',
    });
    return () => {
      emitCustomerDisplay({ clear: true });
    };
  }, [showBuyIn, buyInAmount, splitTender, selectedPlayer, emitCustomerDisplay, showClubFeatures]);

  useEffect(() => {
    if (!showClubFeatures || !showAddTime) return undefined;
    const opt = selectedTime
      ? (timeOptions.find((o) => o.key === selectedTime) || timeOptions.find((o) => o.minutes === selectedTime) || null)
      : null;
    const price = Number(opt?.price) || 0;
    emitCustomerDisplay({
      title: 'Table Time Preview',
      playerName: selectedPlayer?.player_name || 'Select Member Card',
      compBalance: selectedPlayer?.comp_balance,
      timeRemainingMinutes: selectedPlayer?.time_balance_minutes ?? null,
      items: opt && price > 0 ? [{ label: `Table Time (${opt.label})`, amount: price }] : [],
      total: opt && price > 0 ? price : '',
      status: 'pending',
    });
    return () => {
      emitCustomerDisplay({ clear: true });
    };
  }, [showClubFeatures, showAddTime, selectedTime, timeOptions, selectedPlayer, emitCustomerDisplay]);

  useEffect(() => {
    if (!showClubFeatures || !showMembership) return undefined;
    const tier = selectedTier ? membershipTiers.find((t) => t.planId === selectedTier) : null;
    const quote = membershipQuote && tier && membershipQuote.plan_id === tier.planId ? membershipQuote : null;
    const due = quote ? Number(quote.final_price) : Number(tier?.price || 0);
    const items = [];
    if (tier) {
      const listPrice = Number(quote?.list_price ?? tier.price ?? 0);
      items.push({ label: `${tier.label} Membership`, amount: listPrice });
      if (Number(quote?.upgrade_credit) > 0) {
        items.push({ label: 'Unused Time Credit', amount: -Number(quote.upgrade_credit) });
      }
      if (Number(quote?.promo_discount) > 0) {
        items.push({ label: quote?.promo_label || 'Promo Discount', amount: -Number(quote.promo_discount) });
      }
    }
    emitCustomerDisplay({
      title: 'Membership Preview',
      playerName: selectedPlayer?.player_name || 'Select Member Card',
      compBalance: selectedPlayer?.comp_balance,
      timeRemainingMinutes: selectedPlayer?.time_balance_minutes ?? null,
      items,
      total: tier && Number.isFinite(due) ? due : '',
      status: 'pending',
    });
    return () => {
      emitCustomerDisplay({ clear: true });
    };
  }, [showClubFeatures, showMembership, selectedTier, membershipTiers, membershipQuote, selectedPlayer, emitCustomerDisplay]);

  useEffect(() => {
    if (cageOpMode !== 'cash_out') return undefined;
    emitCustomerDisplay({
      title: 'Chip Cash-Out Preview',
      playerName: selectedPlayer?.player_name || 'Walk-Up',
      compBalance: selectedPlayer?.comp_balance,
      timeRemainingMinutes: showClubFeatures ? selectedPlayer?.time_balance_minutes ?? null : null,
      items: [{ label: 'Counting Chips At Window' }],
      total: '',
      status: 'pending',
    });
    return () => {
      emitCustomerDisplay({ clear: true });
    };
  }, [cageOpMode, selectedPlayer, showClubFeatures, emitCustomerDisplay]);

  useEffect(() => {
    if (seatOrTournMode !== 'register_tournament') return undefined;
    emitCustomerDisplay({
      title: 'Tournament Registration',
      playerName: selectedPlayer?.player_name || 'Scan Or Enter Player',
      compBalance: selectedPlayer?.comp_balance,
      timeRemainingMinutes: showClubFeatures ? selectedPlayer?.time_balance_minutes ?? null : null,
      items: [{ label: 'Selecting Open Tournament Event' }],
      total: '',
      status: 'pending',
    });
    return () => {
      emitCustomerDisplay({ clear: true });
    };
  }, [seatOrTournMode, selectedPlayer, showClubFeatures, emitCustomerDisplay]);

  useEffect(() => {
    if (!showTournamentCashOut) return undefined;
    emitCustomerDisplay({
      title: 'Tournament Payout Review',
      playerName: selectedPlayer?.player_name || 'Tournament Finisher',
      compBalance: selectedPlayer?.comp_balance,
      timeRemainingMinutes: showClubFeatures ? selectedPlayer?.time_balance_minutes ?? null : null,
      items: [{ label: 'Verifying Recorded Tournament Winnings' }],
      total: '',
      status: 'pending',
    });
    return () => {
      emitCustomerDisplay({ clear: true });
    };
  }, [showTournamentCashOut, selectedPlayer, showClubFeatures, emitCustomerDisplay]);

  useEffect(() => {
    if (!receiptPreviewTx) return undefined;
    let cancelled = false;
    loadCashierUtils().then(async ({ getTxDisplayMeta, signCashierReceiptUrl }) => {
      if (cancelled) return;
      const meta = getTxDisplayMeta(receiptPreviewTx);
      const receiptVerificationUrl = !receiptPreviewTx.voided_at && receiptPreviewTx.id
        ? await signCashierReceiptUrl(commanderFetch, receiptPreviewTx.id, venueId)
        : null;
      if (cancelled) return;
      emitCustomerDisplay({
        title: 'Receipt Preview',
        playerName: receiptPreviewTx.player_name || 'Player',
        items: [{ label: meta.label, amount: receiptPreviewTx.amount }],
        total: receiptPreviewTx.amount,
        status: receiptPreviewTx.voided_at ? 'voided' : 'completed',
        ...(receiptVerificationUrl ? { receiptVerificationUrl } : {}),
      });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [receiptPreviewTx, venueId, emitCustomerDisplay]);

  return { emitCustomerDisplay };
}
