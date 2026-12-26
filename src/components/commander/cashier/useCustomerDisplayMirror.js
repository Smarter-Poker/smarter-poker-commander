/**
 * The customer-facing display: same browser and across paired devices, plus the buy-in and receipt previews.
 * Security (C-07): replaces the retired unauthenticated `supabase.channel(`commander-cashier-mirror-${venueId}`)`
 * broadcast with an HMAC-SHA256 channel topic derived from the per-terminal 6-digit pairingCode, signs each
 * broadcast envelope with HMAC-SHA256, and strips digitalPassUrl, raw member qr_code, and bearer tokens.
 */
import { useState, useRef, useEffect, useCallback } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { cashierSnapshotKey } from '../../../lib/commander/cashierMirror';
import { cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { practiceOn, loadCashierUtils } from './cashierPageBasics';

export const CASHIER_TERMINAL_PAIR_CODE_PREFIX = 'commander_cashier_terminal_pair_code:';
const PAIR_CODE_RE = /^\d{6}$/;
const ENVELOPE_MAX_SKEW_MS = 5 * 60 * 1000;
const ALLOWED_FIRST_PARTY_QR_HOSTS = new Set(['commander.smarter.poker', 'smarter.poker']);
const STRIPPED_MIRROR_KEYS = new Set([
  'digitalPassUrl',
  'digital_pass_url',
  'qr_code',
  'qrCode',
  'member_qr',
  'token',
  'access_token',
  'bearer',
  'bearer_token',
  'bearerToken',
  'authorization',
  'Authorization',
  'staffSession',
  'x-staff-session',
]);

export function sanitizeDisplayQrUrl(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || s.length > 600 || /[\x00-\x1F\x7F\\]/.test(s)) return '';
  if (s.startsWith('/') && !s.startsWith('//')) {
    return s;
  }
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' && ALLOWED_FIRST_PARTY_QR_HOSTS.has(u.hostname.toLowerCase())) {
      return u.toString();
    }
  } catch { /* ignore */ }
  return '';
}

function constantTimeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function normalizeCashierPairingCode(raw) {
  const digits = String(raw ?? '').replace(/\D+/g, '').trim();
  return PAIR_CODE_RE.test(digits) ? digits : '';
}

export function generateCashierPairingCode() {
  const buf = new Uint32Array(1);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(buf);
    return String(100000 + (buf[0] % 900000));
  }
  throw new Error('[useCustomerDisplayMirror] CSPRNG unavailable');
}

export function readOrCreateCashierPairingCode(venueId) {
  if (typeof window === 'undefined' || !venueId) return '';
  const key = `${CASHIER_TERMINAL_PAIR_CODE_PREFIX}${String(venueId).trim()}`;
  try {
    const saved = normalizeCashierPairingCode(window.localStorage.getItem(key));
    if (saved) return saved;
    const fresh = generateCashierPairingCode();
    window.localStorage.setItem(key, fresh);
    return fresh;
  } catch {
    return '';
  }
}

async function hmacSha256Hex(secret, message) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Web Crypto subtle unavailable');
  const enc = new TextEncoder();
  const cryptoKey = await subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(await subtle.sign('HMAC', cryptoKey, enc.encode(message)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function derivePairedCashierMirrorTopic(venueId, pairingCode) {
  const vid = String(venueId ?? '').trim();
  const code = normalizeCashierPairingCode(pairingCode);
  if (!vid || !code) return '';
  const digest = await hmacSha256Hex(code, `commander-cashier-mirror-v2:${vid}`);
  return `commander-cashier-mirror-${vid}-${digest.slice(0, 32)}`;
}

export async function signCashierMirrorEnvelope(venueId, pairingCode, payload, ts = Date.now()) {
  const vid = String(venueId ?? '').trim();
  const code = normalizeCashierPairingCode(pairingCode);
  if (!vid || !code) return null;
  const serialized = JSON.stringify(payload);
  const sig = await hmacSha256Hex(code, `commander-cashier-msg-v2:${vid}:${ts}:${serialized}`);
  return { v: 2, venueId: vid, ts, sig, payload };
}

export async function verifyCashierMirrorEnvelope(envelope, venueId, pairingCode, now = Date.now()) {
  if (!envelope || typeof envelope !== 'object' || envelope.v !== 2) return null;
  const vid = String(venueId ?? '').trim();
  const code = normalizeCashierPairingCode(pairingCode);
  if (!vid || !code || String(envelope.venueId ?? '') !== vid) return null;
  const ts = Number(envelope.ts);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > ENVELOPE_MAX_SKEW_MS) return null;
  if (!envelope.payload || typeof envelope.payload !== 'object') return null;
  const serialized = JSON.stringify(envelope.payload);
  const expected = await hmacSha256Hex(code, `commander-cashier-msg-v2:${vid}:${ts}:${serialized}`);
  if (!constantTimeHexEqual(String(envelope.sig || ''), expected)) return null;
  return envelope.payload;
}

export function stripSensitiveCashierMirrorPayload(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    if (STRIPPED_MIRROR_KEYS.has(k)) continue;
    clean[k] = v;
  }
  return clean;
}

export function useCustomerDisplayMirror({
  venueId, venueName, showClubFeatures, selectedPlayer, showBuyIn, receiptPreviewTx, buyInAmount,
  splitTender = null, showAddTime = false, selectedTime = null, timeOptions = [],
  showMembership = false, selectedTier = null, membershipTiers = [], membershipQuote = null,
  cageOpMode = null, seatOrTournMode = null, showTournamentCashOut = false,
}) {
  const mirrorRtRef = useRef(null);
  const mirrorBcRef = useRef(null);
  const [pairingCode, setPairingCode] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined' || !venueId || practiceOn()) {
      setPairingCode('');
      return;
    }
    setPairingCode(readOrCreateCashierPairingCode(venueId));
  }, [venueId]);

  const rotatePairingCode = useCallback(() => {
    if (typeof window === 'undefined' || !venueId) return '';
    const next = generateCashierPairingCode();
    try {
      window.localStorage.setItem(`${CASHIER_TERMINAL_PAIR_CODE_PREFIX}${String(venueId).trim()}`, next);
    } catch { /* ignore */ }
    setPairingCode(next);
    return next;
  }, [venueId]);

  // Dual-layer customer display mirror: same-browser BroadcastChannel/localStorage + paired cross-device Supabase Realtime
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
    const cleanPairCode = normalizeCashierPairingCode(pairingCode);
    // The Supabase client (~50 kB gzip) loads after first paint, not in the
    // cashier's first load (2026-12-14). Cross-device broadcast subscribes ONLY
    // on the HMAC-derived paired topic, never a predictable venueId topic.
    if (venueId && cleanPairCode) {
      Promise.all([
        import('../../../lib/supabase'),
        derivePairedCashierMirrorTopic(venueId, cleanPairCode),
      ])
        .then(([mod, topic]) => {
          if (!alive || !mod?.supabase || !topic) return;
          try {
            supabase = mod.supabase;
            rt = supabase.channel(topic);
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
  }, [venueId, pairingCode]);

  const pairingCodeRef = useRef('');
  pairingCodeRef.current = pairingCode;

  const emitCustomerDisplay = useCallback((snapshot) => {
    if (typeof window === 'undefined' || !venueId || practiceOn()) return;
    const venueKey = String(venueId);
    const rawPayload = snapshot?.clear
      ? { clear: true, status: 'idle', venueId: venueKey }
      : {
          venueName,
          ...snapshot,
          venueId: venueKey,
        };
    const payload = stripSensitiveCashierMirrorPayload(rawPayload);
    try {
      const storageKey = cashierSnapshotKey(venueKey);
      if (payload.clear) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, JSON.stringify(payload));
    } catch { /* ignore storage errors */ }
    try { mirrorBcRef.current?.postMessage(payload); } catch { /* ignore */ }
    const activeRt = mirrorRtRef.current;
    const activeCode = normalizeCashierPairingCode(pairingCodeRef.current);
    if (activeRt && activeCode) {
      signCashierMirrorEnvelope(venueKey, activeCode, payload)
        .then((envelope) => {
          if (!envelope || mirrorRtRef.current !== activeRt) return;
          try {
            activeRt.send({ type: 'broadcast', event: 'cashier_snapshot', payload: envelope });
          } catch { /* ignore */ }
        })
        .catch(() => {});
    }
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

  return { emitCustomerDisplay, pairingCode, rotatePairingCode };
}
