/**
 * Customer-Facing Poker Cage Display Monitor
 * /commander/displays/cashier-customer
 *
 * Full-screen #SMARTERDESIGN dark monitor (#040D18) designed for a second
 * customer-facing screen at the Cashier Cage. Listens on
 * BroadcastChannel('commander_cashier_customer_display') with a localStorage
 * `storage` event fallback for live itemized cage snapshots.
 */
import { cashierSnapshotKey } from '../../../src/lib/commander/cashierMirror';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import { Receipt, CreditCard, Clock, CheckCircle2, Maximize2, Wifi } from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import useClubBranding from '../../../src/lib/commander/useClubBranding';
import useClientNow, { formatClientTime, formatClientDate } from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import { busEmit } from '../../../src/engine/EventBus';
import { asArray } from '../../../src/lib/commander/apiShape';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { supabase } from '../../../src/lib/supabase';
import { requestElementFullscreen } from '../../../src/lib/commander/tvViewportFit';
import { SatinButton, SatinPanel } from '../../../src/components/commander/shared/Satin';
import { qrImageUrl } from '../../../src/lib/commander/qrSymbol';
import {
  sanitizeDisplayQrUrl,
  normalizeCashierPairingCode as normalizeCashierDisplayPairCode,
  derivePairedCashierMirrorTopic as deriveCashierMirrorChannelName,
  verifyCashierMirrorEnvelope,
} from '../../../src/components/commander/cashier/useCustomerDisplayMirror';

export {
  sanitizeDisplayQrUrl,
  normalizeCashierDisplayPairCode,
  deriveCashierMirrorChannelName,
  verifyCashierMirrorEnvelope,
};

const PAPERLESS_QR_CLEAR_MS = 15000;
const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const STATION_ART_ROOT = `${ASSET_PREFIX}/images/commander/cashier-station`;
const IDLE_HERO_BANNER = `${ASSET_PREFIX}/images/commander/cashier-station/hero-cage-desk-640.webp`;

export const CASHIER_DISPLAY_PAIR_KEY_PREFIX = 'commander_cashier_display_pair_code:';

export const CASHIER_DISPLAY_CHANNEL = 'commander_cashier_customer_display';
export const CASHIER_DISPLAY_LANG_KEY = 'commander_cashier_display_lang';

export const CASHIER_MIRROR_EVENT = 'cashier_snapshot';
export function getCashierMirrorChannelName(venueId, topicDigest = '') {
  const vid = String(venueId ?? '').trim();
  const cleanDigest = String(topicDigest ?? '').trim();
  if (!vid || !/^[0-9a-f]{32,64}$/i.test(cleanDigest)) return '';
  return `commander-cashier-mirror-${vid}-${cleanDigest}`;
}

const DISPLAY_COPY = {
  en: {
    cageMonitor: 'Poker Cage Monitor',
    liveStatus: 'Cross-Device Live',
    localStatus: 'Local Mirror',
    welcomeHeading: 'Welcome To The Poker Cage',
    welcomeBody: 'Your Live Buy-In, Chip Cash-Out, Time Purchase, And Comp Balance Summary Will Appear Here Automatically.',
    displayReady: 'Cashier Display Ready',
    missingVenueAlert: 'Open With ?venue_id=<ID> Or Sign In On This Cashier Terminal',
    compBalance: 'Comp Balance',
    tableTimeRemaining: 'Table Time Remaining',
    inProgress: 'Transaction In Progress At The Cashier Counter',
    receiptQrAlt: 'Digital Receipt QR',
    receiptQrHeading: 'Paperless Receipt QR',
    receiptQrHint: 'Scan With Phone Camera To Save Verified Receipt',
    passQrAlt: 'Digital Member Pass QR',
    passQrHeading: 'Digital Member Pass',
    passQrHint: 'Scan To Open Your Mobile Poker Room Card',
    totalAmount: 'Total Amount',
    footerVerify: 'Please Verify Your Receipt Before Leaving The Cage',
    poweredBy: 'Powered By Smarter.Poker',
    defaultTxTitle: 'Cage Transaction',
    statuses: {
      completed: 'Transaction Complete',
      paid: 'Paid',
      processing: 'Processing',
      pending: 'Pending Confirmation',
      voided: 'Voided',
      cancelled: 'Cancelled',
      active: 'Live Cage Summary',
    },
  },
  es: {
    cageMonitor: 'Monitor De Caja De Poker',
    liveStatus: 'En Vivo Multi-Pantalla',
    localStatus: 'Espejo Local',
    welcomeHeading: 'Bienvenido A La Caja De Poker',
    welcomeBody: 'Su Resumen En Vivo De Compra De Fichas, Cobro, Tiempo De Mesa Y Saldo De Comps Aparecerá Aquí Automáticamente.',
    displayReady: 'Pantalla De Caja Lista',
    missingVenueAlert: 'Abra Con ?venue_id=<ID> O Inicie Sesión En Esta Terminal De Caja',
    compBalance: 'Saldo De Comps',
    tableTimeRemaining: 'Tiempo De Mesa Restante',
    inProgress: 'Transacción En Curso En La Ventanilla De Caja',
    receiptQrAlt: 'Código QR De Recibo Digital',
    receiptQrHeading: 'Recibo Digital Sin Papel',
    receiptQrHint: 'Escanee Para Recibo Digital Verificado',
    passQrAlt: 'Código QR De Pase Digital',
    passQrHeading: 'Pase Digital De Miembro',
    passQrHint: 'Escanee Para Guardar Tarjeta Digital',
    totalAmount: 'Monto Total',
    footerVerify: 'Verifique Su Recibo Antes De Retirarse De La Caja',
    poweredBy: 'Impulsado Por Smarter.Poker',
    defaultTxTitle: 'Transacción De Caja',
    statuses: {
      completed: 'Transacción Completada',
      paid: 'Pagado',
      processing: 'Procesando',
      pending: 'Confirmación Pendiente',
      voided: 'Anulado',
      cancelled: 'Cancelado',
      active: 'Resumen De Caja En Vivo',
    },
  },
};

function formatCurrency(val) {
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'string' && val.trim().startsWith('$')) return val.trim();
  const num = Number(val);
  if (!Number.isFinite(num)) return String(val);
  return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatDurationMinutes(minutes) {
  const mins = Number(minutes);
  if (!Number.isFinite(mins) || mins < 0) return '';
  const rounded = Math.round(mins);
  if (rounded < 60) return `${rounded} Min`;
  const hrs = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return rem > 0 ? `${hrs} Hr ${rem} Min` : `${hrs} Hr`;
}

export function resolveSnapshotIllustration(snapshot) {
  const rawType = String(snapshot?.type || snapshot?.transactionType || '').trim().toLowerCase();
  if (rawType === 'chip_fill' || rawType === 'table_credit' || rawType === 'fill' || rawType === 'credit' || rawType === 'drawer') {
    return 'daily-cage-drawer.webp';
  }
  if (rawType === 'tournament_payout' || rawType === 'payout') {
    return 'tool-tournament-cash-out.webp';
  }
  if (rawType === 'tournament_reg' || rawType === 'register' || rawType === 'tournament_registration') {
    return 'tool-tournament-registration.webp';
  }
  if (rawType === 'cash_out' || rawType === 'cash-out') {
    return 'tool-cash-out-chips.webp';
  }
  if (rawType === 'add_time' || rawType === 'time' || rawType === 'time_purchase') {
    return 'tool-add-time.webp';
  }
  if (rawType === 'membership' || rawType === 'membership_fee' || rawType === 'update_membership') {
    return 'tool-update-membership.webp';
  }
  if (rawType === 'buy_in' || rawType === 'buy-in' || rawType === 'buyin') {
    return 'tool-cash-buyin.webp';
  }

  const signal = [
    rawType,
    snapshot?.title,
    ...asArray(snapshot?.items).map((item) => (typeof item === 'string' ? item : item?.label)),
  ].filter(Boolean).join(' ').toLowerCase();

  if (signal.includes('chip_fill') || signal.includes('chip fill') || signal.includes('table_credit') || signal.includes('table credit') || signal.includes('cage drawer')) {
    return 'daily-cage-drawer.webp';
  }
  if (signal.includes('tournament_payout') || signal.includes('payout') || (signal.includes('tournament') && (signal.includes('cash') || signal.includes('winning')))) {
    return 'tool-tournament-cash-out.webp';
  }
  if (signal.includes('tournament') || signal.includes('tournament_reg') || signal.includes('register') || signal.includes('rebuy') || signal.includes('re-entry') || signal.includes('registration')) {
    return 'tool-tournament-registration.webp';
  }
  if (signal.includes('cash_out') || signal.includes('cash-out') || signal.includes('cash out') || signal.includes('redeem')) {
    return 'tool-cash-out-chips.webp';
  }
  if (signal.includes('add_time') || signal.includes('time') || signal.includes('seat hour')) {
    return 'tool-add-time.webp';
  }
  if (signal.includes('membership') || signal.includes('tier') || signal.includes('member card') || signal.includes('renewal')) {
    return 'tool-update-membership.webp';
  }
  if (signal.includes('buy_in') || signal.includes('buy-in') || signal.includes('buyin') || signal.includes('buy in') || signal.includes('chip')) {
    return 'tool-cash-buyin.webp';
  }
  return 'scan-player-card.webp';
}

function normalizeSnapshot(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (payload.clear === true || String(payload.status || '').toLowerCase() === 'idle') {
    return null;
  }
  const items = asArray(payload.items).map((item, idx) => {
    if (typeof item === 'string') {
      return { id: String(idx), label: item, amount: '' };
    }
    const label = item?.label || item?.description || item?.name || `Item ${idx + 1}`;
    const qty = Number(item?.qty ?? item?.quantity);
    const rawAmount = item?.amount ?? item?.total ?? item?.price ?? '';
    return {
      id: String(item?.id || idx),
      label: String(label),
      qty: Number.isFinite(qty) && qty > 1 ? qty : null,
      amount: rawAmount !== '' ? formatCurrency(rawAmount) : '',
    };
  });

  const rawTotal = payload.total ?? payload.amount;
  const hasTotal = rawTotal !== undefined && rawTotal !== null && rawTotal !== '';

  const hasContent =
    Boolean(payload.playerName) ||
    Boolean(payload.title) ||
    items.length > 0 ||
    hasTotal ||
    (payload.compBalance !== undefined && payload.compBalance !== null && payload.compBalance !== '') ||
    (payload.timeRemainingMinutes !== undefined && payload.timeRemainingMinutes !== null && payload.timeRemainingMinutes !== '');

  if (!hasContent) return null;

  return {
    venueName: payload.venueName ? String(payload.venueName) : '',
    playerName: payload.playerName ? String(payload.playerName) : '',
    type: payload.type || payload.transactionType ? String(payload.type || payload.transactionType).toLowerCase() : '',
    defaultTitle: !payload.title,
    title: payload.title ? String(payload.title) : 'Cage Transaction',
    items,
    total: hasTotal ? formatCurrency(rawTotal) : '',
    compBalance: payload.compBalance !== undefined && payload.compBalance !== null && payload.compBalance !== ''
      ? formatCurrency(payload.compBalance)
      : '',
    timeRemainingMinutes:
      payload.timeRemainingMinutes !== undefined && payload.timeRemainingMinutes !== null && payload.timeRemainingMinutes !== ''
        ? Number(payload.timeRemainingMinutes)
        : null,
    status: payload.status ? String(payload.status).toLowerCase() : 'active',
    receiptVerificationUrl: sanitizeDisplayQrUrl(payload.receiptVerificationUrl || payload.receipt_verification_url),
    // C-07: Never mirror or display digitalPassUrl / raw member card QRs on the cage monitor.
    digitalPassUrl: '',
    autoClearMs: Number.isFinite(Number(payload.autoClearMs)) && Number(payload.autoClearMs) >= 3000
      ? Number(payload.autoClearMs)
      : PAPERLESS_QR_CLEAR_MS,
  };
}

const STATUS_STYLES = {
  completed: { label: 'Transaction Complete', color: '#F2F7FF', bg: 'rgba(16, 84, 174, 0.14)', border: 'rgba(16, 84, 174, 0.4)' },
  paid: { label: 'Paid', color: '#F2F7FF', bg: 'rgba(16, 84, 174, 0.14)', border: 'rgba(16, 84, 174, 0.4)' },
  processing: { label: 'Processing', color: '#F2F7FF', bg: 'rgba(16, 84, 174, 0.14)', border: 'rgba(16, 84, 174, 0.4)' },
  pending: { label: 'Pending Confirmation', color: '#F2F7FF', bg: 'rgba(16, 84, 174, 0.14)', border: 'rgba(16, 84, 174, 0.4)' },
  voided: { label: 'Voided', color: '#EF4444', bg: 'rgba(239, 68, 68, 0.14)', border: 'rgba(239, 68, 68, 0.4)' },
  cancelled: { label: 'Cancelled', color: '#EF4444', bg: 'rgba(239, 68, 68, 0.14)', border: 'rgba(239, 68, 68, 0.4)' },
  active: { label: 'Live Cage Summary', color: '#F2F7FF', bg: 'rgba(16, 84, 174, 0.16)', border: 'rgba(16, 84, 174, 0.35)' },
};

export default function CashierCustomerDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-displays-cashier-customer'); }, []);

  const router = useRouter();
  const { clubName } = useClubBranding();
  const [now] = useClientNow({ intervalMs: 1000 });
  const [receivedSnapshot, setReceivedSnapshot] = useState(null);
  const [resolvedVenueId, setResolvedVenueId] = useState('');
  const [pairingCode, setPairingCode] = useState('');
  const [pairDraft, setPairDraft] = useState('');
  const [pairEditorOpen, setPairEditorOpen] = useState(false);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [lang, setLang] = useState('en');
  const wakeLockRef = useRef(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (window.localStorage.getItem(CASHIER_DISPLAY_LANG_KEY) === 'es') {
        setLang('es');
      }
    } catch {
      /* ignore */
    }
  }, []);

  const toggleLang = () => {
    setLang((prev) => {
      const next = prev === 'es' ? 'en' : 'es';
      try {
        window.localStorage.setItem(CASHIER_DISPLAY_LANG_KEY, next);
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const snapshot = receivedSnapshot?.venueId === resolvedVenueId ? receivedSnapshot.data : null;

  // Auto-clear completed paperless receipt / digital pass QRs after 15s for privacy
  useEffect(() => {
    if (!snapshot || !resolvedVenueId) return undefined;
    if (snapshot.status !== 'completed' || (!snapshot.receiptVerificationUrl && !snapshot.digitalPassUrl)) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setReceivedSnapshot({ venueId: resolvedVenueId, data: null });
    }, snapshot.autoClearMs || PAPERLESS_QR_CLEAR_MS);
    return () => clearTimeout(timer);
  }, [snapshot, resolvedVenueId]);

  const applyRawSnapshot = useCallback((raw) => {
    if (!resolvedVenueId) return;
    if (raw === null) {
      setReceivedSnapshot({ venueId: resolvedVenueId, data: null });
      return;
    }
    let payload = raw;
    if (typeof raw === 'string') {
      try {
        payload = JSON.parse(raw);
      } catch {
        return;
      }
    }
    if (String(payload?.venueId || '') !== resolvedVenueId) return;
    setReceivedSnapshot({ venueId: resolvedVenueId, data: normalizeSnapshot(payload) });
  }, [resolvedVenueId]);

  // Resolve venue_id from query string (?venue_id=...) or local staff session
  useEffect(() => {
    if (!router.isReady) return;
    const rawQueryVenue = router.query?.venue_id;
    const queryVenue = Array.isArray(rawQueryVenue) ? rawQueryVenue[0] : rawQueryVenue;
    if (queryVenue && String(queryVenue).trim()) {
      setResolvedVenueId(String(queryVenue).trim());
      return;
    }
    try {
      const staff = getStaffData();
      setResolvedVenueId(staff?.venue_id ? String(staff.venue_id) : '');
    } catch {
      /* ignore */
    }
  }, [router.isReady, router.query?.venue_id]);

  // Hydrate initial snapshot + listen on BroadcastChannel and storage fallback
  useEffect(() => {
    if (typeof window === 'undefined' || !resolvedVenueId) return undefined;
    const storageKey = cashierSnapshotKey(resolvedVenueId);

    // Hydrate from localStorage if a snapshot is already stored
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved) applyRawSnapshot(saved);
    } catch {
      /* ignore storage errors */
    }

    let channel = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(CASHIER_DISPLAY_CHANNEL);
        channel.onmessage = (event) => {
          applyRawSnapshot(event?.data);
        };
      } catch {
        channel = null;
      }
    }

    const handleStorage = (event) => {
      if (event.key === storageKey) {
        applyRawSnapshot(event.newValue);
      }
    };
    window.addEventListener('storage', handleStorage);

    return () => {
      window.removeEventListener('storage', handleStorage);
      if (channel) {
        try { channel.close(); } catch { /* ignore */ }
      }
    };
  }, [applyRawSnapshot, resolvedVenueId]);

  // Load saved 6-digit cage pairing code (or same-origin cashier terminal pairing code)
  useEffect(() => {
    if (typeof window === 'undefined' || !resolvedVenueId) {
      setPairingCode('');
      return;
    }
    try {
      const savedDisplayCode = normalizeCashierDisplayPairCode(
        window.localStorage.getItem(`${CASHIER_DISPLAY_PAIR_KEY_PREFIX}${resolvedVenueId}`)
      );
      const sameBrowserTerminalCode = normalizeCashierDisplayPairCode(
        window.localStorage.getItem(`commander_cashier_terminal_pair_code:${resolvedVenueId}`)
      );
      const effective = savedDisplayCode || sameBrowserTerminalCode || '';
      setPairingCode(effective);
      setPairDraft(effective);
    } catch {
      setPairingCode('');
    }
  }, [resolvedVenueId]);

  const handleSavePairingCode = (e) => {
    e?.preventDefault?.();
    const normalized = normalizeCashierDisplayPairCode(pairDraft);
    if (!normalized || !resolvedVenueId) return;
    try {
      window.localStorage.setItem(`${CASHIER_DISPLAY_PAIR_KEY_PREFIX}${resolvedVenueId}`, normalized);
    } catch { /* ignore */ }
    setPairingCode(normalized);
    setPairEditorOpen(false);
  };

  // Cross-device Supabase Realtime Broadcast listener (paired HMAC channel only - never predictable venueId channel)
  useEffect(() => {
    const cleanCode = normalizeCashierDisplayPairCode(pairingCode);
    if (typeof window === 'undefined' || !resolvedVenueId || !cleanCode) {
      setRealtimeConnected(false);
      return undefined;
    }

    let active = true;
    let rtChannel = null;

    deriveCashierMirrorChannelName(resolvedVenueId, cleanCode)
      .then((channelName) => {
        if (!active || !channelName) return;
        try {
          rtChannel = supabase
            .channel(channelName, { config: { broadcast: { self: false } } })
            .on('broadcast', { event: CASHIER_MIRROR_EVENT }, (message) => {
              if (!active) return;
              const rawEnvelope = message?.payload ?? message;
              verifyCashierMirrorEnvelope(rawEnvelope, resolvedVenueId, cleanCode)
                .then((verifiedPayload) => {
                  if (active && verifiedPayload) applyRawSnapshot(verifiedPayload);
                })
                .catch(() => {});
            })
            .subscribe((status) => {
              if (!active) return;
              setRealtimeConnected(status === 'SUBSCRIBED');
            });
        } catch {
          setRealtimeConnected(false);
        }
      })
      .catch(() => {
        if (active) setRealtimeConnected(false);
      });

    return () => {
      active = false;
      setRealtimeConnected(false);
      if (rtChannel) {
        try {
          supabase.removeChannel(rtChannel);
        } catch {
          /* ignore */
        }
      }
    };
  }, [resolvedVenueId, pairingCode, applyRawSnapshot]);

  // Screen wake lock for dedicated cage monitor
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return undefined;
    const requestWake = async () => {
      try {
        wakeLockRef.current = await navigator.wakeLock.request('screen');
      } catch {
        /* ignore */
      }
    };
    requestWake();
    const onVisible = () => {
      if (document.visibilityState === 'visible') requestWake();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      wakeLockRef.current?.release?.().catch?.(() => {});
    };
  }, []);

  const isPreview = router.query.preview === '1';
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId: resolvedVenueId, currentScreen: 'cashier-customer' });
  const { staleLabel } = useTvScreen();

  const toggleFullscreen = () => {
    try {
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch?.(() => {});
      } else {
        requestElementFullscreen(document.documentElement);
      }
    } catch {
      /* ignore */
    }
  };

  const copy = DISPLAY_COPY[lang] || DISPLAY_COPY.en;
  const displayVenue = snapshot?.venueName || clubName || 'Club Commander Poker Room';
  const baseStatusMeta = STATUS_STYLES[snapshot?.status] || STATUS_STYLES.active;
  const statusKey = STATUS_STYLES[snapshot?.status] ? snapshot.status : 'active';
  const statusMeta = { ...baseStatusMeta, label: copy.statuses[statusKey] || baseStatusMeta.label };
  const activeIllustration = snapshot ? resolveSnapshotIllustration(snapshot) : 'scan-player-card.webp';

  return (
    <>
      <SEOHead
        title="Commander - Cashier Customer Display"
        description="Customer-Facing Poker Cage Transaction Display."
        noindex={true}
      />

      <TvDisplayShell
        screenName="Cashier"
        venueId={resolvedVenueId}
        venueName={displayVenue}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        staleLabel={staleLabel}
        isPreview={isPreview}
      >
      <div
        className="h-screen max-h-screen bg-[#040D18] text-[#F2F7FF] font-sans flex flex-col overflow-hidden select-none"
      >
        {/* Top Header Bar */}
        <header
          className="cmd-device-band cmd-tv-desktop-row cmd-tv-desktop-px-8 border-b border-[#2F4A64] px-3.5 py-2.5 sm:px-8 sm:py-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4 shrink-0"
          style={{ backgroundImage: 'var(--sd-navy)', boxShadow: 'var(--sd-panel-depth)' }}
        >
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            {isPreview && <DisplayPreviewBackButton />}
            <div
              className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl border border-[#46627D] flex items-center justify-center shrink-0"
              style={{ backgroundImage: 'var(--sd-cobalt)', boxShadow: 'var(--sd-key-depth)' }}
            >
              <Receipt className="w-5 h-5 sm:w-6 sm:h-6 text-[#FFFFFF]" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] sm:text-xs font-bold uppercase tracking-widest text-[#BDD0E2]">
                {copy.cageMonitor}
              </p>
              <h1 className="text-xl sm:text-2xl font-extrabold text-[#F2F7FF] truncate">
                {displayVenue}
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-4 sm:shrink-0">
            <div
              role="status"
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-full text-xs font-bold border border-[#46627D] text-[#F2F7FF]"
              style={{
                backgroundImage: realtimeConnected ? 'var(--sd-cobalt)' : 'var(--sd-control)',
                boxShadow: 'var(--sd-row-depth)',
              }}
            >
              <Wifi className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{realtimeConnected ? copy.liveStatus : copy.localStatus}</span>
            </div>
            <div className="flex items-center gap-2 sm:gap-3 ml-auto">
              <div className="text-right">
                <p className="text-xs sm:text-2xl font-mono font-bold tabular-nums text-[#F2F7FF]">
                  {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
                </p>
                <p className="text-[11px] sm:text-xs text-[#9FB3C8]">
                  {formatClientDate(now, { weekday: 'short', month: 'short', day: 'numeric' })}
                </p>
              </div>
              <SatinButton
                variant="secondary"
                type="button"
                pressed={lang === 'es'}
                onClick={toggleLang}
                data-testid="cashier-display-lang-toggle"
                aria-label="Switch Display Language"
                title="Switch Display Language"
                style={{ minWidth: 48, minHeight: 48 }}
                className="w-12 h-12 sm:w-16 sm:h-16 p-0 rounded-xl font-extrabold text-xs sm:text-sm flex items-center justify-center shrink-0"
              >
                {lang === 'es' ? 'EN' : 'ES'}
              </SatinButton>
              <SatinButton
                variant="secondary"
                type="button"
                onClick={toggleFullscreen}
                aria-label="Toggle Fullscreen"
                title="Toggle Fullscreen"
                style={{ minWidth: 48, minHeight: 48 }}
                className="w-12 h-12 sm:w-16 sm:h-16 p-0 rounded-xl flex items-center justify-center shrink-0"
              >
                <Maximize2 className="w-5 h-5" aria-hidden="true" />
              </SatinButton>
            </div>
          </div>
        </header>

        {/* Main Display Surface */}
        <main className="flex-1 min-h-0 flex flex-col p-3 sm:p-8 overflow-y-auto">
          {!snapshot ? (
            /* Idle Welcome State with 3D Cobalt Cashier Station Ambient Banner */
            <SatinPanel
              depth="raised"
              className="w-full max-w-3xl m-auto shrink-0 rounded-3xl overflow-hidden text-center"
            >
              <div className="relative h-24 sm:h-40 overflow-hidden border-b border-[#2F4A64] bg-[#040D18]">
                <img
                  src={IDLE_HERO_BANNER}
                  alt=""
                  aria-hidden="true"
                  width="640"
                  height="278"
                  decoding="async"
                  className="w-full h-full object-cover object-center opacity-55"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0"
                  style={{
                    background: 'linear-gradient(180deg, rgba(4, 13, 24, 0.28) 0%, rgba(10, 24, 41, 0.88) 100%)',
                  }}
                />
                <div className="absolute inset-0 flex items-center justify-center">
                  <img
                    src={`${STATION_ART_ROOT}/scan-player-card.webp`}
                    alt=""
                    aria-hidden="true"
                    width="84"
                    height="78"
                    decoding="async"
                    className="w-16 h-16 sm:w-24 sm:h-24 object-contain"
                    style={{ mixBlendMode: 'screen' }}
                  />
                </div>
              </div>

              <div className="p-5 sm:p-10">
                <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#BDD0E2] mb-2 sm:mb-3">
                  {displayVenue}
                </p>
                <h2 className="text-2xl sm:text-5xl cmd-tv-desktop-text-5xl font-extrabold text-[#F2F7FF] tracking-tight mb-3 sm:mb-4">
                  {copy.welcomeHeading}
                </h2>
                <p className="text-sm sm:text-lg text-[#BDD0E2] max-w-xl mx-auto mb-5 sm:mb-8">
                  {copy.welcomeBody}
                </p>
                {resolvedVenueId ? (
                  <div className="space-y-4">
                    <div
                      className="inline-flex items-center gap-2.5 px-5 py-2.5 rounded-full border border-[#46627D] text-xs sm:text-sm font-semibold text-[#FFFFFF]"
                      style={{ backgroundImage: 'var(--sd-cobalt)', boxShadow: 'var(--sd-key-depth)' }}
                    >
                      <CheckCircle2 className="w-4 h-4 text-[#FFFFFF]" aria-hidden="true" />
                      {copy.displayReady}
                    </div>
                    {(!pairingCode || pairEditorOpen) ? (
                      <form
                        onSubmit={handleSavePairingCode}
                        data-testid="cashier-display-pair-form"
                        className="max-w-sm mx-auto pt-2 space-y-3"
                      >
                        <label
                          htmlFor="cashier-pair-code-input"
                          className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2]"
                        >
                          {lang === 'es' ? 'Código De Vinculación De Caja (6 Dígitos)' : '6-Digit Cage Terminal Pairing Code'}
                        </label>
                        <input
                          id="cashier-pair-code-input"
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          maxLength={6}
                          value={pairDraft}
                          onChange={(e) => setPairDraft(e.target.value.replace(/\D+/g, '').slice(0, 6))}
                          placeholder="000000"
                          className="w-full px-4 py-3 rounded-xl bg-[#040D18] border border-[#46627D] text-center text-2xl font-mono tracking-[0.35em] text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                        />
                        <div className="flex items-center justify-center gap-2">
                          <SatinButton
                            variant="primary"
                            type="submit"
                            disabled={pairDraft.length !== 6}
                            className="px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold"
                          >
                            {lang === 'es' ? 'Vincular Monitor' : 'Pair Cage Monitor'}
                          </SatinButton>
                          {pairingCode && (
                            <SatinButton
                              variant="secondary"
                              type="button"
                              onClick={() => { setPairDraft(pairingCode); setPairEditorOpen(false); }}
                              className="px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold"
                            >
                              {lang === 'es' ? 'Cancelar' : 'Cancel'}
                            </SatinButton>
                          )}
                        </div>
                      </form>
                    ) : (
                      <div>
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          type="button"
                          onClick={() => { setPairDraft(pairingCode); setPairEditorOpen(true); }}
                          className="px-3 py-1.5 rounded-xl text-xs font-semibold text-[#9FB3C8] underline"
                        >
                          {lang === 'es' ? 'Cambiar Código De Vinculación' : 'Change Cage Pairing Code'}
                        </SatinButton>
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    role="alert"
                    className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/45 text-xs sm:text-sm font-semibold text-[#F2F7FF]"
                  >
                    {copy.missingVenueAlert}
                  </div>
                )}
              </div>
            </SatinPanel>
          ) : (
            /* Live Itemized Cage Snapshot */
            <SatinPanel
              depth="raised"
              className="w-full max-w-4xl m-auto shrink-0 rounded-3xl overflow-hidden flex flex-col"
            >
              {/* Transaction Header with Contextual 3D Cobalt Illustration */}
              <div
                className="cmd-device-band px-5 py-4 sm:px-8 sm:py-6 border-b border-[#2F4A64] flex flex-wrap items-center justify-between gap-4"
                style={{ backgroundImage: 'var(--sd-navy)', boxShadow: 'var(--sd-row-depth)' }}
              >
                <div className="flex items-center gap-4 min-w-0">
                  <img
                    src={`${STATION_ART_ROOT}/${activeIllustration}`}
                    alt=""
                    aria-hidden="true"
                    width="64"
                    height="64"
                    decoding="async"
                    className="w-14 h-14 sm:w-16 sm:h-16 object-contain shrink-0"
                    style={{ mixBlendMode: 'screen' }}
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-bold uppercase tracking-widest text-[#BDD0E2] mb-1">
                      {snapshot.defaultTitle ? copy.defaultTxTitle : snapshot.title}
                    </p>
                    {snapshot.playerName && (
                      <h2 className="text-2xl sm:text-3xl font-extrabold text-[#F2F7FF] truncate">
                        {snapshot.playerName}
                      </h2>
                    )}
                  </div>
                </div>
                <span
                  className="px-4 py-2 rounded-full text-xs sm:text-sm font-bold tracking-wide"
                  style={{
                    color: statusMeta.color,
                    background: statusMeta.bg,
                    border: `1px solid ${statusMeta.border}`,
                    boxShadow: 'var(--sd-row-depth)',
                  }}
                >
                  {statusMeta.label}
                </span>
              </div>

              {/* Member Balances Strip */}
              {(snapshot.compBalance || snapshot.timeRemainingMinutes !== null) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 cmd-tv-desktop-cols-2 gap-4 px-5 sm:px-8 pt-5 sm:pt-6">
                  {snapshot.compBalance && (
                    <SatinPanel depth="inset" className="rounded-2xl p-4 flex items-center gap-4">
                      <div
                        className="w-12 h-12 rounded-xl border border-[#46627D] flex items-center justify-center shrink-0"
                        style={{ backgroundImage: 'var(--sd-cobalt)', boxShadow: 'var(--sd-row-depth)' }}
                      >
                        <CreditCard className="w-6 h-6 text-[#FFFFFF]" aria-hidden="true" />
                      </div>
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">
                          {copy.compBalance}
                        </p>
                        <p className="text-2xl font-mono font-extrabold text-[#F2F7FF] tabular-nums">
                          {snapshot.compBalance}
                        </p>
                      </div>
                    </SatinPanel>
                  )}
                  {snapshot.timeRemainingMinutes !== null && (
                    <SatinPanel depth="inset" className="rounded-2xl p-4 flex items-center gap-4">
                      <div
                        className="w-12 h-12 rounded-xl border border-[#46627D] flex items-center justify-center shrink-0"
                        style={{ backgroundImage: 'var(--sd-cobalt)', boxShadow: 'var(--sd-row-depth)' }}
                      >
                        <Clock className="w-6 h-6 text-[#FFFFFF]" aria-hidden="true" />
                      </div>
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">
                          {copy.tableTimeRemaining}
                        </p>
                        <p className="text-2xl font-mono font-extrabold text-[#F2F7FF] tabular-nums">
                          {formatDurationMinutes(snapshot.timeRemainingMinutes)}
                        </p>
                      </div>
                    </SatinPanel>
                  )}
                </div>
              )}

              {/* Itemized Receipt Lines */}
              <div className="px-5 sm:px-8 py-5 sm:py-6 space-y-3">
                {snapshot.items.length > 0 ? (
                  <SatinPanel depth="inset" className="rounded-2xl divide-y divide-[#2F4A64] overflow-hidden">
                    {snapshot.items.map((item) => (
                      <div key={item.id} className="px-5 sm:px-6 py-4 flex items-center justify-between gap-4">
                        <div className="min-w-0 flex items-center gap-3">
                          <span className="text-base sm:text-lg font-semibold text-[#F2F7FF] truncate">
                            {item.label}
                          </span>
                          {item.qty && (
                            <span
                              className="px-2.5 py-0.5 rounded-lg border border-[#46627D] text-xs font-bold text-[#F2F7FF]"
                              style={{ backgroundImage: 'var(--sd-control)', boxShadow: 'var(--sd-row-depth)' }}
                            >
                              ×{item.qty}
                            </span>
                          )}
                        </div>
                        {item.amount && (
                          <span className="text-lg sm:text-xl font-mono font-bold text-[#BDD0E2] tabular-nums shrink-0">
                            {item.amount}
                          </span>
                        )}
                      </div>
                    ))}
                  </SatinPanel>
                ) : (
                  <SatinPanel depth="inset" className="rounded-2xl px-6 py-8 text-center">
                    <p className="text-base font-semibold text-[#BDD0E2]">
                      {copy.inProgress}
                    </p>
                  </SatinPanel>
                )}
              </div>

              {/* Paperless Digital Receipt QR & Digital Pass QR (15s auto-clear) */}
              {(snapshot.receiptVerificationUrl || snapshot.digitalPassUrl) && (
                <div
                  data-testid="cashier-customer-qr-panel"
                  className="px-5 sm:px-8 pb-5 sm:pb-6 grid grid-cols-1 sm:grid-cols-2 gap-4"
                >
                  {snapshot.receiptVerificationUrl && (
                    <SatinPanel depth="inset" className="rounded-2xl p-4 flex items-center gap-4">
                      <img
                        src={qrImageUrl(snapshot.receiptVerificationUrl, { quietZone: 2 })}
                        alt={copy.receiptQrAlt}
                        data-testid="cashier-customer-receipt-qr"
                        className="w-24 h-24 rounded-xl bg-white p-1.5 shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                          {copy.receiptQrHeading}
                        </p>
                        <p className="text-xs text-[#BDD0E2] mt-1">
                          {copy.receiptQrHint}
                        </p>
                      </div>
                    </SatinPanel>
                  )}
                  {snapshot.digitalPassUrl && (
                    <SatinPanel depth="inset" className="rounded-2xl p-4 flex items-center gap-4">
                      <img
                        src={qrImageUrl(snapshot.digitalPassUrl, { quietZone: 2 })}
                        alt={copy.passQrAlt}
                        data-testid="cashier-customer-pass-qr"
                        className="w-24 h-24 rounded-xl bg-white p-1.5 shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                          {copy.passQrHeading}
                        </p>
                        <p className="text-xs text-[#BDD0E2] mt-1">
                          {copy.passQrHint}
                        </p>
                      </div>
                    </SatinPanel>
                  )}
                </div>
              )}

              {/* Total Bar */}
              {snapshot.total && (
                <div
                  className="cmd-device-band px-5 sm:px-8 py-5 sm:py-6 border-t border-[#46627D] flex items-center justify-between gap-4"
                  style={{ backgroundImage: 'var(--sd-cobalt)', boxShadow: 'var(--sd-key-depth)' }}
                >
                  <span className="text-lg sm:text-xl font-bold uppercase tracking-wider text-[#F2F7FF]">
                    {copy.totalAmount}
                  </span>
                  <span className="text-3xl sm:text-4xl font-mono font-extrabold text-[#FFFFFF] tabular-nums">
                    {snapshot.total}
                  </span>
                </div>
              )}
            </SatinPanel>
          )}
        </main>

        {/* Footer Bar */}
        <footer
          className="cmd-device-band border-t border-[#2F4A64] px-4 sm:px-8 py-2.5 sm:py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 shrink-0"
          style={{ backgroundImage: 'var(--sd-navy)', boxShadow: 'var(--sd-panel-depth)' }}
        >
          <p className="text-xs sm:text-sm text-[#BDD0E2]">
            {copy.footerVerify}
          </p>
          <p className="text-xs font-semibold tracking-wider text-[#A9BDD1]">
            {copy.poweredBy}
          </p>
        </footer>
      </div>
      </TvDisplayShell>
    </>
  );
}
