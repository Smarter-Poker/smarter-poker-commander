/** The customer-facing display: same browser and across devices, plus the buy-in and receipt previews. */
import { useRef, useEffect, useCallback } from 'react';
import { cashierSnapshotKey } from '../../../lib/commander/cashierMirror';
import { practiceOn, loadCashierUtils } from './cashierPageBasics';

export function useCustomerDisplayMirror({
  venueId, venueName, showClubFeatures, selectedPlayer, showBuyIn, receiptPreviewTx, buyInAmount,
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

  return { emitCustomerDisplay };
}
