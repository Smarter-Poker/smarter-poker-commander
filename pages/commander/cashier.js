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
import {
  QrCode, CreditCard, Loader2, Search, CheckCircle2, AlertTriangle, ChevronDown,
  Receipt, Lock, Delete, DollarSign, Banknote, Users, Printer, Clock, Crown,
  Trophy, ListOrdered, RefreshCw, ArrowUpRight, ArrowDownLeft, Layers, History, X,
} from 'lucide-react';
import { busEmit } from '../../src/engine/EventBus';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useDebounce from '../../src/hooks/useDebounce';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { normalizeSdColor } from '../../src/lib/commander/sdPalette';
import { browserTimeZone, businessDateKey } from '../../src/lib/commander/businessDate';
import { apiData, asArray, asObject, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import { CASH_TX_PAYMENT_METHOD_OPTIONS, cashTxPaymentMethodLabel } from '../../src/lib/commander/paymentMethods';
import {
  extractErrorMessage,
  resolveTxType,
  getTxDisplayMeta,
  formatCurrency,
  printThermalReceipt,
} from '../../src/components/commander/cashier/cashierUtils';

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
const PlayerHistoryModal = dynamic(
  () => import('../../src/components/commander/cashier/PlayerHistoryModal'),
  { ssr: false }
);

const QUICK_AMOUNTS = [50, 100, 200, 300, 500, 1000];
const DEFAULT_TIME_DURATIONS = [
  { label: '1 Hour', minutes: 60 },
  { label: '2 Hours', minutes: 120 },
  { label: '3 Hours', minutes: 180 },
  { label: '4 Hours', minutes: 240 },
  { label: '5 Hr Pack', minutes: 300 },
  { label: '20 Hr Pack', minutes: 1200 },
];
const DEFAULT_MEMBERSHIP_TIERS = [
  { tier: 'daily', label: 'Daily', color: '#22D3EE', duration: 1 },
  { tier: 'weekly', label: 'Weekly', color: '#31A24C', duration: 7 },
  { tier: 'monthly', label: 'Monthly', color: '#22D3EE', duration: 30 },
  { tier: 'yearly', label: 'Yearly', color: '#5AA9FF', duration: 365 },
];

function buildStaffOverrideHeaders(staff) {
  const headers = { 'Content-Type': 'application/json' };
  if (staff && typeof staff === 'object' && staff.sig) {
    headers['x-staff-override'] = JSON.stringify(staff);
  }
  return headers;
}

function extractQrCodeValue(raw) {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/\/check-in\/([^/?#]+)/i);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]).trim();
    } catch {
      return match[1].trim();
    }
  }
  return trimmed;
}

// Module-level PIN Keypad (never nested inside Cashier render — preserves focus)
function PinKeypad({ pinDigits, pinError, pinVerifying, onDigit, onDelete, onClose }) {
  return (
    <div className="fixed inset-0 bg-black/70 z-[60] flex items-center justify-center" onClick={onClose}>
      <div className="bg-[#0A1829] border border-[#445E77] w-full max-w-xs rounded-2xl p-5" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2 justify-center mb-3">
          <Lock className="w-4 h-4 text-[#22D3EE]" aria-hidden="true" />
          <span className="text-sm font-bold text-[#F2F7FF]">Enter Employee PIN</span>
        </div>
        <div className="flex justify-center gap-3 mb-3">
          {[0, 1, 2, 3].map(i => (
            <div
              key={i}
              className={`w-4 h-4 rounded-full border-2 ${i < pinDigits.length ? 'bg-[#0C55C0] border-[#1981EC]' : 'border-[#5A7590]'}`}
            />
          ))}
        </div>
        {pinError && <p className="text-xs text-[#EF4444] text-center mb-2">{pinError}</p>}
        {pinVerifying ? (
          <div className="flex justify-center py-4">
            <Loader2 className="w-5 h-5 text-[#86DAFF] animate-spin" aria-hidden="true" />
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => (
              <button
                key={d}
                type="button"
                onClick={() => onDigit(String(d))}
                className="py-3 rounded-xl bg-[#132A42] text-[#F2F7FF] text-lg font-bold active:bg-[#1B3753]"
              >
                {d}
              </button>
            ))}
            <button
              type="button"
              onClick={onClose}
              className="py-3 rounded-xl bg-[#EF4444]/10 text-[#EF4444] text-xs font-bold"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onDigit('0')}
              className="py-3 rounded-xl bg-[#132A42] text-[#F2F7FF] text-lg font-bold active:bg-[#1B3753]"
            >
              0
            </button>
            <button
              type="button"
              aria-label="Delete Digit"
              onClick={onDelete}
              className="py-3 rounded-xl bg-[#132A42] text-[#BDD0E2] flex items-center justify-center active:bg-[#1B3753]"
            >
              <Delete className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// Module-level PIN-gated submit button (preserves button state & focus across renders)
function PinSubmitButton({
  action,
  label,
  color = '#31A24C',
  disabled = false,
  pinCached,
  verifiedStaff,
  actionLoading,
  onLockPin,
  onRequestPin,
}) {
  return (
    <>
      {pinCached && (
        <div className="flex items-center justify-between p-2 rounded-lg bg-[#31A24C]/10 mb-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#31A24C]" aria-hidden="true" />
            <span className="text-xs text-[#31A24C] font-medium">
              Verified As {verifiedStaff?.display_name || 'Staff'}
            </span>
          </div>
          <button type="button" onClick={onLockPin} className="text-xs text-[#BDD0E2] flex items-center gap-1">
            <Lock className="w-3 h-3" aria-hidden="true" /> Lock
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={() => onRequestPin(action)}
        disabled={actionLoading || disabled}
        className="w-full py-3.5 rounded-xl text-base font-bold flex items-center justify-center gap-2 text-white active:opacity-80 disabled:opacity-50"
        style={{ backgroundColor: color }}
      >
        {actionLoading ? (
          <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
        ) : (
          !pinCached && <Lock className="w-4 h-4 mr-1" aria-hidden="true" />
        )}
        {label}
      </button>
    </>
  );
}

export default function Cashier() {
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-cashier'); }, []);

  const [transactions, setTransactions] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [businessDate, setBusinessDate] = useState('');
  const [message, setMessage] = useState(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [showLog, setShowLog] = useState(false);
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
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadedOnce, setSearchLoadedOnce] = useState(false);
  const debouncedSearchQuery = useDebounce(searchQuery, 300);
  const pendingModalRef = useRef(null);

  // Modals
  const [showBuyIn, setShowBuyIn] = useState(false);
  const [cageOpMode, setCageOpMode] = useState(null); // 'cash_out' | 'chip_fill' | 'table_credit' | null
  const [showAddTime, setShowAddTime] = useState(false);
  const [showMembership, setShowMembership] = useState(false);
  const [showPlayerHistory, setShowPlayerHistory] = useState(false);
  const [showPrintCard, setShowPrintCard] = useState(false);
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
  const [pinError, setPinError] = useState('');
  const [pinVerifying, setPinVerifying] = useState(false);
  const [verifiedStaff, setVerifiedStaff] = useState(null);
  const [pinCacheExpiry, setPinCacheExpiry] = useState(0);
  const [pendingAction, setPendingAction] = useState(null);

  const isPinCached = () => Boolean(verifiedStaff && Date.now() < pinCacheExpiry);
  const lockPin = () => { setVerifiedStaff(null); setPinCacheExpiry(0); };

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

  // Escape key closes open modals cleanly
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      if (pinStep) { setPinStep(false); return; }
      if (receiptPreviewTx) { setReceiptPreviewTx(null); return; }
      if (showPrintCard) { setShowPrintCard(false); return; }
      if (showPlayerHistory) { setShowPlayerHistory(false); return; }
      if (showPlayerSearch) { setShowPlayerSearch(false); return; }
      if (cageOpMode) { setCageOpMode(null); return; }
      if (showBuyIn) { setShowBuyIn(false); return; }
      if (showAddTime) { setShowAddTime(false); return; }
      if (showMembership) { setShowMembership(false); return; }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinStep, receiptPreviewTx, showPrintCard, showPlayerHistory, showPlayerSearch, cageOpMode, showBuyIn, showAddTime, showMembership]);

  const fetchData = useCallback(async () => {
    if (!venueId) return;
    setRefreshing(true);
    try {
      const today = businessDateKey(new Date(), venueTimeZone || browserTimeZone());
      setBusinessDate(today);
      const txRes = await commanderFetch(
        `/api/commander/cashier?venue_id=${venueId}&date=${today}&limit=200`,
        {}
      );
      const txJson = await readJson(txRes);
      if (apiFailed(txRes, txJson)) {
        setLoadError(apiError(txRes, txJson, 'Cashier'));
        return;
      }

      setLoadError(null);
      setTransactions(asArray(txJson?.data));
      setSummary(asObject(txJson?.summary));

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
  }, [venueId, venueTimeZone]);

  // Independent pricing loader with retry (C-P0-4: never silently default time rate to $0 / Free)
  const loadPricing = useCallback(async () => {
    if (!venueId) return;
    setPricingLoading(true);
    try {
      const [settingsOutcome, plansOutcome] = await Promise.allSettled([
        commanderFetch('/api/commander/settings', {}),
        commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}`, {}),
      ]);

      // 1. Time billing settings
      if (settingsOutcome.status === 'fulfilled') {
        const sRes = settingsOutcome.value;
        const sJson = await readJson(sRes);
        if (!apiFailed(sRes, sJson)) {
          const sData = apiData(sJson);
          const rate = Number(sData.time_billing_rate) || 0;
          const pkgs = asArray(sData.bulk_time_packages).filter(p => (Number(p?.hours) || 0) > 0 && (Number(p?.price) || 0) > 0);
          setTimeBillingRate(rate);
          setBulkTimePackages(pkgs);
          setTimePricingUnavailable(rate <= 0 && pkgs.length === 0);
        } else {
          setTimeBillingRate(0);
          setBulkTimePackages([]);
          setTimePricingUnavailable(true);
        }
      } else {
        setTimeBillingRate(0);
        setBulkTimePackages([]);
        setTimePricingUnavailable(true);
      }

      // 2. Membership plans
      if (plansOutcome.status === 'fulfilled') {
        const pRes = plansOutcome.value;
        const pJson = await readJson(pRes);
        if (!apiFailed(pRes, pJson)) {
          const pData = apiData(pJson);
          const plans = asArray(pData.plans).filter(p => p.is_active !== false);
          setMembershipPlans(plans);
          setMembershipPricingUnavailable(plans.length === 0);
        } else {
          setMembershipPricingUnavailable(true);
        }
      } else {
        setMembershipPricingUnavailable(true);
      }
    } finally {
      setPricingLoading(false);
    }
  }, [venueId]);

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

  // URL param handler (?action=addtime|membership|cashout&member=...&member_id=UUID)
  useEffect(() => {
    if (!router.isReady || !venueId) return;
    const { action, member, member_id } = router.query;
    if (!action || !member_id) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await commanderFetch(
          `/api/commander/members/${encodeURIComponent(member_id)}?venue_id=${venueId}`,
          {}
        );
        const json = await readJson(res);
        if (!cancelled && !apiFailed(res, json)) {
          const payload = apiData(json);
          const m = payload.member || payload;
          if (m?.id) {
            const name = member || `${m.first_name || ''} ${m.last_name || ''}`.trim();
            setSelectedPlayer({
              id: m.id,
              player_name: name,
              user_id: m.user_id || m.id,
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
            if (action === 'addtime') {
              setShowAddTime(true);
            } else if (action === 'membership') {
              setSelectedTier(m.membership_tier || null);
              setShowMembership(true);
            } else if (action === 'cashout') {
              setCageOpMode('cash_out');
            }
          }
        }
      } catch (err) {
        console.warn('[Cashier] Auto-load member error:', err);
      }
      if (!cancelled) {
        router.replace('/commander/cashier', undefined, { shallow: true });
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [router.isReady, venueId]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const MEMBERSHIP_TIERS = membershipPlans.length > 0
    ? [...membershipPlans]
        .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
        .map(plan => {
          const priceField =
            plan.tier === 'daily' ? 'price_daily'
              : plan.tier === 'weekly' ? 'price_weekly'
                : plan.tier === 'monthly' ? 'price_monthly'
                  : plan.tier === 'yearly' ? 'price_yearly'
                    : (plan.price_monthly != null ? 'price_monthly'
                      : plan.price_yearly != null ? 'price_yearly'
                        : plan.price_weekly != null ? 'price_weekly'
                          : plan.price_daily != null ? 'price_daily'
                            : 'price_monthly');
          const durationMap = { daily: 1, weekly: 7, monthly: 30, yearly: 365 };
          const fallbackDuration = priceField === 'price_daily'
            ? 1
            : priceField === 'price_weekly'
              ? 7
              : priceField === 'price_yearly'
                ? 365
                : 30;
          return {
            tier: plan.tier,
            label: plan.name || (plan.tier ? plan.tier.charAt(0).toUpperCase() + plan.tier.slice(1) : 'Plan'),
            color: normalizeSdColor(plan.color, '#1981EC'),
            duration: durationMap[plan.tier] || fallbackDuration,
            price: Number(plan[priceField]) || 0,
            planId: plan.id,
          };
        })
    : DEFAULT_MEMBERSHIP_TIERS.map(t => ({ ...t, price: 0 }));

  // QR Scanner
  const startScan = async () => {
    setScanning(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play();
      }
      if ('BarcodeDetector' in window) {
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        const scanLoop = async () => {
          if (!streamRef.current || !videoRef.current) return;
          try {
            const barcodes = await detector.detect(videoRef.current);
            if (barcodes.length > 0) {
              handleScanResult(barcodes[0].rawValue);
              return;
            }
          } catch { /* keep scanning */ }
          if (streamRef.current) requestAnimationFrame(scanLoop);
        };
        setTimeout(scanLoop, 500);
      }
    } catch (err) {
      console.warn('Camera Error:', err);
      setMessage({ type: 'error', text: 'Camera Access Denied Or Unavailable' });
      setScanning(false);
    }
  };

  const stopScan = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setScanning(false);
  };

  const handleScanResult = async (qrData) => {
    stopScan();
    const code = extractQrCodeValue(qrData);
    if (!code) return;
    try {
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
        return;
      }
      if (scanRes.ok) {
        const scannedMember = apiData(scanJson).member;
        if (scanJson?.success && scannedMember) {
          selectMember(scannedMember);
          return;
        }
      }
      if (scanRes.status !== 404) {
        setMessage({
          type: 'error',
          text: extractErrorMessage(scanJson, 'Unable To Verify Member Card'),
        });
        return;
      }
      const res = await commanderFetch(
        `/api/commander/members?search=${encodeURIComponent(code)}&venue_id=${venueId}`,
        {}
      );
      if (!res.ok) throw new Error(`Search Failed (${res.status})`);
      const json = await readJson(res);
      const dataObj = apiData(json);
      const members = Array.isArray(json?.data) ? json.data : asArray(dataObj.members);
      if (json?.success && members.length > 0) {
        const matched = members[0];
        const statusLower = String(matched.membership_status || '').toLowerCase();
        if (statusLower === 'banned' || statusLower === 'suspended') {
          setMessage({ type: 'error', text: `Member Is ${statusLower === 'banned' ? 'Banned' : 'Suspended'}` });
          return;
        }
        selectMember(matched);
      } else {
        setMessage({ type: 'error', text: 'Player Not Found, Try Manual Search' });
        setShowPlayerSearch(true);
      }
    } catch {
      setMessage({ type: 'error', text: 'Error Looking Up Player' });
    }
  };

  // Select a member from search results or scan
  const selectMember = (member) => {
    const name = member.name || `${member.first_name || ''} ${member.last_name || ''}`.trim();
    setMessage({ type: 'success', text: `Selected: ${name}` });
    setSelectedPlayer({
      id: member.id,
      player_name: name,
      user_id: member.user_id || member.id,
      qr_code: member.qr_code || null,
      membership_tier: member.membership_tier,
      membership_status: member.membership_status,
      membership_expires: member.membership_expires,
      time_balance_minutes: member.time_balance_minutes || 0,
      comp_balance: member.comp_balance || 0,
      comp_lifetime_earned: member.comp_lifetime_earned || 0,
      member_number: member.member_number,
      phone: member.phone,
    });
    setShowPlayerSearch(false);
    setSearchQuery('');
    setSearchResults([]);

    if (pendingModalRef.current === 'buyin') setShowBuyIn(true);
    else if (pendingModalRef.current === 'cash_out') setCageOpMode('cash_out');
    else if (pendingModalRef.current === 'addtime') setShowAddTime(true);
    else if (pendingModalRef.current === 'membership') {
      setSelectedTier(member.membership_tier || null);
      setShowMembership(true);
    }
    pendingModalRef.current = null;
  };

  // Manual player search
  const executeSearch = useCallback(async (query) => {
    if (!venueId) return;
    setSearchLoading(true);
    try {
      const params = query ? `q=${encodeURIComponent(query)}&` : '';
      const res = await commanderFetch(`/api/commander/members/search?${params}venue_id=${venueId}&limit=15`, {});
      const json = await readJson(res);
      setSearchResults(asArray(json?.data));
    } catch {
      setSearchResults([]);
    } finally {
      setSearchLoading(false);
      setSearchLoadedOnce(true);
    }
  }, [venueId]);

  useEffect(() => {
    if (showPlayerSearch && venueId) {
      executeSearch(debouncedSearchQuery);
    }
  }, [debouncedSearchQuery, showPlayerSearch, venueId, executeSearch]);

  // === PIN Logic (C-P0-7: parse server 429/error message BEFORE throwing) ===
  const requestPinFor = async (action) => {
    if (isPinCached()) {
      await executeAction(action, verifiedStaff);
      return;
    }
    setPendingAction(action);
    setPinDigits('');
    setPinError('');
    setPinStep(true);
  };

  const handlePinDigit = (d) => {
    if (pinVerifying || pinDigits.length >= 4) return;
    const next = pinDigits + d;
    setPinDigits(next);
    setPinError('');
    if (next.length === 4) verifyPinAndExecute(next);
  };

  const verifyPinAndExecute = async (digits) => {
    setPinVerifying(true);
    setPinError('');
    try {
      const pinRes = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, pin_code: digits }),
      });
      const pinJson = await readJson(pinRes);
      const pinData = apiData(pinJson);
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
      setVerifiedStaff(staff);
      setPinCacheExpiry(Date.now() + 5 * 60 * 1000);
      setPinStep(false);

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
      setPinDigits('');
    }
    setPinVerifying(false);
  };

  // === Execute Actions ===
  const executeAction = async (action, staff) => {
    if (action === 'buyin') await doBuyIn(staff);
    else if (action === 'addtime') await doAddTime(staff);
    else if (action === 'membership') await doUpdateMembership(staff);
    else if (action?.type === 'cage_op') await doCageOperation(action.payload, staff);
    else if (action?.type === 'void') {
      await executeVoid(action.txId, action.voidType, action.details, action.actionLabel, staff);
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
      const res = await commanderFetch('/api/commander/cashier', {
        method: 'POST',
        headers: buildStaffOverrideHeaders(staff),
        body: JSON.stringify({
          venue_id: venueId,
          player_name: playerName,
          type: 'buy_in',
          amount: amt,
          payment_method: payMethod,
          override_staff_session: staff?.sig ? staff : undefined,
        }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const saved = apiData(json);
        setMessage({ type: 'success', text: `Buy-In Recorded, ${formatCurrency(amt)}, ${playerName}` });
        setShowBuyIn(false);
        const printed = printThermalReceipt({
          id: saved.id || null,
          type: 'buy_in',
          player_name: playerName,
          amount: amt,
          payment_method: payMethod,
          created_at: saved.created_at || new Date().toISOString(),
          staff_name: staff?.display_name || 'Staff',
        });
        if (!printed) {
          setMessage({ type: 'warning', text: 'Buy-In Recorded, Pop-Up Blocked For Receipt Print' });
        }
        playSuccessSound();
        busEmit.celebration('confetti');
        showSuccessPopup({ title: 'Buy-In Recorded', amount: formatCurrency(amt), detail: playerName });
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
      const res = await commanderFetch('/api/commander/cashier', {
        method: 'POST',
        headers: buildStaffOverrideHeaders(staff),
        body: JSON.stringify({
          venue_id: venueId,
          player_name: payload.player_name,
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
        const meta = getTxDisplayMeta({ type: payload.type });
        setMessage({ type: 'success', text: `${meta.label} Recorded, ${formatCurrency(amt)}, ${payload.player_name}` });
        setCageOpMode(null);
        const printed = printThermalReceipt({
          id: saved.id || null,
          type: payload.type,
          player_name: payload.player_name,
          table_number: payload.table_number || null,
          amount: amt,
          payment_method: payload.payment_method || 'cash',
          notes: saved.notes || payload.notes || null,
          created_at: saved.created_at || new Date().toISOString(),
          staff_name: staff?.display_name || 'Staff',
        });
        if (!printed) {
          setMessage({ type: 'warning', text: `${meta.label} Recorded, Pop-Up Blocked For Receipt Print` });
        }
        playSuccessSound();
        showSuccessPopup({ title: `${meta.label} Recorded`, amount: formatCurrency(amt), detail: payload.player_name });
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

  // Calculate time price
  const getTimePrice = () => {
    const opt = getSelectedTimeOption();
    return opt?.price || 0;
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

    setActionLoading(true);
    try {
      const headers = buildStaffOverrideHeaders(staff);

      // 1. Atomically add minutes via time_balance_delta (server RPC / atomic update)
      const res = await commanderFetch(`/api/commander/members/${encodeURIComponent(selectedPlayer.id)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          time_balance_delta: mins,
          override_staff_session: staff?.sig ? staff : undefined,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setMessage({ type: 'error', text: extractErrorMessage(json, 'Failed To Add Time') });
        return;
      }
      const updatedMember = apiData(json).member || apiData(json);
      const newBalance = typeof updatedMember?.time_balance_minutes === 'number'
        ? updatedMember.time_balance_minutes
        : (selectedPlayer.time_balance_minutes || 0) + mins;

      // 2. Record transaction (NEVER throw generic retry error if step 1 succeeded — prevents double-grant!)
      let txLogged = false;
      let txId = null;
      try {
        const txRes = await commanderFetch('/api/commander/cashier', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            venue_id: venueId,
            player_name: selectedPlayer.player_name,
            type: 'time_purchase',
            amount: price,
            payment_method: timePayMethod,
            notes: `Time Purchase: ${mins} minutes (${timeLabelPkg}) [MEMBER:${selectedPlayer.id}]`,
            override_staff_session: staff?.sig ? staff : undefined,
          }),
        });
        const txJson = await readJson(txRes);
        if (txRes.ok && txJson?.success) {
          txLogged = true;
          txId = apiData(txJson).id || null;
        }
      } catch (txErr) {
        console.warn('Time transaction log error:', txErr);
      }

      const hours = Math.floor(mins / 60);
      const remainMins = mins % 60;
      const timeLabel = hours > 0 ? `${hours}h ${remainMins > 0 ? `${remainMins}m` : ''}`.trim() : `${mins}m`;
      setSelectedPlayer(prev => prev ? { ...prev, time_balance_minutes: newBalance } : prev);
      setShowAddTime(false);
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
      setMessage({
        type: txLogged ? 'success' : 'warning',
        text: txLogged
          ? `Added ${timeLabel}, ${formatCurrency(price)}, ${selectedPlayer.player_name}`
          : `Time Added To Balance, Cashier Receipt Failed To Log — Check Log Before Retrying`,
      });
      fetchData();
      broadcastChange('members');

      printThermalReceipt({
        id: txId,
        type: 'time_purchase',
        player_name: selectedPlayer.player_name,
        timeLabel,
        new_balance_minutes: newBalance,
        amount: price,
        payment_method: timePayMethod,
        staff_name: staff?.display_name || 'Staff',
        created_at: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('Add time error:', err);
      setMessage({ type: 'error', text: 'Add Time Failed, Please Try Again' });
    } finally {
      setActionLoading(false);
    }
  };

  // Update Membership (C-P0-2 & C-P0-3)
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
    const tierInfo = MEMBERSHIP_TIERS.find(t => t.tier === selectedTier);
    const price = tierInfo?.price || 0;

    setActionLoading(true);
    try {
      const headers = buildStaffOverrideHeaders(staff);
      const expires = new Date();
      expires.setDate(expires.getDate() + (tierInfo?.duration || 1));

      // 1. Update member tier
      const res = await commanderFetch(`/api/commander/members/${encodeURIComponent(selectedPlayer.id)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          membership_tier: selectedTier,
          membership_status: 'active',
          membership_expires: expires.toISOString(),
          override_staff_session: staff?.sig ? staff : undefined,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setMessage({ type: 'error', text: extractErrorMessage(json, 'Failed To Update Membership') });
        return;
      }

      // 2. Record transaction without prompting double-submit if member update already succeeded
      let txLogged = false;
      let txId = null;
      try {
        const txRes = await commanderFetch('/api/commander/cashier', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            venue_id: venueId,
            player_name: selectedPlayer.player_name,
            type: 'membership',
            amount: price,
            payment_method: memberPayMethod,
            notes: `Membership: ${tierInfo?.label} (Expires ${expires.toLocaleDateString()}) [MEMBER:${selectedPlayer.id}]`,
            override_staff_session: staff?.sig ? staff : undefined,
          }),
        });
        const txJson = await readJson(txRes);
        if (txRes.ok && txJson?.success) {
          txLogged = true;
          txId = apiData(txJson).id || null;
        }
      } catch (txErr) {
        console.warn('Membership transaction log error:', txErr);
      }

      setSelectedPlayer(prev => prev ? {
        ...prev,
        membership_tier: selectedTier,
        membership_status: 'active',
        membership_expires: expires.toISOString(),
      } : prev);
      setShowMembership(false);
      playSuccessSound();
      busEmit.celebration('confetti');
      showSuccessPopup({
        title: 'Membership Updated',
        amount: formatCurrency(price),
        detail: `${tierInfo?.label || selectedTier} Membership - ${selectedPlayer.player_name}`,
        balance: `Expires: ${expires.toLocaleDateString()}`,
      });
      setMessage({
        type: txLogged ? 'success' : 'warning',
        text: txLogged
          ? `${tierInfo?.label || selectedTier} Membership, ${formatCurrency(price)}, ${selectedPlayer.player_name}`
          : `Membership Updated, Cashier Receipt Failed To Log — Check Log Before Retrying`,
      });
      fetchData();
      broadcastChange('members');

      printThermalReceipt({
        id: txId,
        type: 'membership',
        player_name: selectedPlayer.player_name,
        tier: tierInfo?.label || selectedTier,
        expires: expires.toLocaleDateString(),
        amount: price,
        payment_method: memberPayMethod,
        staff_name: staff?.display_name || 'Staff',
        created_at: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('Membership update error:', err);
      setMessage({ type: 'error', text: 'Membership Update Failed, Please Try Again' });
    } finally {
      setActionLoading(false);
    }
  };

  // Void or Refund a transaction
  const voidTransaction = async (txId, type, details) => {
    const txTime = details.created_at ? new Date(details.created_at) : new Date();
    const minutesAgo = (Date.now() - txTime.getTime()) / 60000;
    const isVoid = minutesAgo <= 15;
    const actionLabel = isVoid ? 'Void' : 'Refund';

    if (!isPinCached()) {
      setPendingAction({ type: 'void', txId, voidType: type, details, actionLabel });
      setPinStep(true);
      setPinDigits('');
      setPinError('');
      return;
    }
    await executeVoid(txId, type, details, actionLabel, verifiedStaff);
  };

  // C-P0-3 & S2-P0-01 FIX: Use ConfirmModal 3-arg callback API (string message, callback, options)
  // and PATCH original transaction FIRST before inserting void audit row and reversing balance atomically!
  const executeVoid = async (txId, type, details, actionLabel, staff) => {
    if (actionLoading) return;
    await requestConfirm(
      `${actionLabel} This Transaction For ${formatCurrency(details.amount || 0)}?`,
      async () => {
        setActionLoading(true);
        try {
          const headers = buildStaffOverrideHeaders(staff);
          const voidAmount = parseFloat(details.amount) || 0;

          // 1. Mark the ORIGINAL transaction as voided FIRST (atomic double-void guard on server)
          const patchRes = await commanderFetch('/api/commander/cashier', {
            method: 'PATCH',
            headers,
            body: JSON.stringify({
              transaction_id: txId,
              void_reason: `${actionLabel} By ${staff?.display_name || 'Staff'} - ${type}`,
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

          // 2. ONLY AFTER PATCH succeeded: write the void audit record
          const voidRes = await commanderFetch('/api/commander/cashier', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              venue_id: venueId,
              player_name: details.player_name || 'Unknown',
              type: 'void',
              amount: voidAmount,
              payment_method: details.payment_method || 'cash',
              notes: `${actionLabel.toUpperCase()} - TX #${txId}: ${details.notes || type} [By ${staff?.display_name || 'Staff'}]`,
              override_staff_session: staff?.sig ? staff : undefined,
            }),
          });
          const voidJson = await readJson(voidRes);
          if (!voidRes.ok || !voidJson?.success) {
            console.warn('Void audit record warning:', extractErrorMessage(voidJson, 'Audit Entry Warning'));
          }

          // 3. Resolve member_id deterministically (note tag first, then selected player, then exact unique search)
          const taggedMemberMatch = String(details.notes || '').match(/\[MEMBER:([^\]]+)\]/);
          let memberId = details.member_id || (taggedMemberMatch ? taggedMemberMatch[1] : null);
          if (!memberId && selectedPlayer?.id && selectedPlayer.player_name === details.player_name) {
            memberId = selectedPlayer.id;
          } else if (!memberId && details.player_name && details.player_name !== 'Unknown' && (type === 'time' || type === 'membership')) {
            try {
              const searchRes = await commanderFetch(
                `/api/commander/members/search?q=${encodeURIComponent(details.player_name)}&venue_id=${venueId}&limit=5`,
                {}
              );
              if (searchRes.ok) {
                const searchJson = await readJson(searchRes);
                const exactMatches = asArray(searchJson?.data).filter(m => {
                  if (!m?.id || String(m.id).startsWith('wl-')) return false;
                  const mName = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim();
                  return mName.toLowerCase() === details.player_name.toLowerCase();
                });
                if (exactMatches.length === 1) {
                  memberId = exactMatches[0].id;
                }
              }
            } catch { /* balance revert optional if search fails */ }
          }

          if (type === 'time' && memberId && details.minutes) {
            const tRes = await commanderFetch(`/api/commander/members/${encodeURIComponent(memberId)}`, {
              method: 'PUT',
              headers,
              body: JSON.stringify({
                time_balance_delta: -Math.abs(details.minutes),
                override_staff_session: staff?.sig ? staff : undefined,
              }),
            });
            const tJson = await readJson(tRes);
            if (tRes.ok && tJson?.success && selectedPlayer?.id === memberId) {
              const updatedM = apiData(tJson).member || apiData(tJson);
              if (typeof updatedM?.time_balance_minutes === 'number') {
                setSelectedPlayer(prev => prev ? { ...prev, time_balance_minutes: updatedM.time_balance_minutes } : prev);
              }
            }
          }

          if (type === 'membership' && memberId) {
            const mRes = await commanderFetch(`/api/commander/members/${encodeURIComponent(memberId)}`, {
              method: 'PUT',
              headers,
              body: JSON.stringify({
                membership_tier: null,
                membership_status: 'expired',
                membership_expires: new Date().toISOString(),
                override_staff_session: staff?.sig ? staff : undefined,
              }),
            });
            if (mRes.ok && selectedPlayer?.id === memberId) {
              setSelectedPlayer(prev => prev ? {
                ...prev,
                membership_tier: null,
                membership_status: 'expired',
                membership_expires: null,
              } : prev);
            }
          }

          setMessage({ type: 'success', text: `${actionLabel} Processed, ${formatCurrency(voidAmount)}` });
          playSuccessSound();
          showSuccessPopup({
            title: `${actionLabel} Processed`,
            amount: formatCurrency(voidAmount),
            detail: details.player_name || 'Unknown',
          });
          fetchData();
          broadcastChange('members');
        } catch (err) {
          console.warn('Void error:', err);
          setMessage({ type: 'error', text: `${actionLabel} Failed, Please Try Again` });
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

  // Cash register sound (closes AudioContext cleanly)
  const playSuccessSound = () => {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o1 = ctx.createOscillator();
      const g1 = ctx.createGain();
      o1.type = 'triangle';
      o1.connect(g1);
      g1.connect(ctx.destination);
      o1.frequency.setValueAtTime(1200, ctx.currentTime);
      o1.frequency.setValueAtTime(1600, ctx.currentTime + 0.08);
      g1.gain.setValueAtTime(0.6, ctx.currentTime);
      g1.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.15);
      o1.start(ctx.currentTime);
      o1.stop(ctx.currentTime + 0.15);

      const o2 = ctx.createOscillator();
      const g2 = ctx.createGain();
      o2.type = 'sine';
      o2.connect(g2);
      g2.connect(ctx.destination);
      o2.frequency.setValueAtTime(1800, ctx.currentTime + 0.12);
      g2.gain.setValueAtTime(0.5, ctx.currentTime + 0.12);
      g2.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.5);
      o2.start(ctx.currentTime + 0.12);
      o2.stop(ctx.currentTime + 0.5);

      const o3 = ctx.createOscillator();
      const g3 = ctx.createGain();
      o3.type = 'sine';
      o3.connect(g3);
      g3.connect(ctx.destination);
      o3.frequency.setValueAtTime(2400, ctx.currentTime + 0.25);
      g3.gain.setValueAtTime(0.4, ctx.currentTime + 0.25);
      g3.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.7);
      o3.start(ctx.currentTime + 0.25);
      o3.stop(ctx.currentTime + 0.7);

      setTimeout(() => { try { ctx.close(); } catch { /* ignore */ } }, 1000);
    } catch { /* audio unavailable */ }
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
      const res = await commanderFetch(
        `/api/commander/cashier?venue_id=${venueId}&player_name=${encodeURIComponent(selectedPlayer.player_name)}&limit=100`,
        {}
      );
      const json = await readJson(res);
      setPlayerHistory(res.ok && json?.success ? asArray(json?.data) : []);
    } catch {
      setPlayerHistory([]);
    } finally {
      setPlayerHistoryLoading(false);
    }
  };

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(t);
  }, [message]);

  useEffect(() => () => {
    if (streamRef.current) streamRef.current.getTracks().forEach(t => t.stop());
    if (successTimerRef.current) clearTimeout(successTimerRef.current);
  }, []);

  const openPrintCardFor = (playerObj = null) => {
    setPrintCardInitialPlayer(playerObj);
    setShowPrintCard(true);
  };

  // Compute selected player membership status badge
  const selectedMembershipInfo = (() => {
    if (!selectedPlayer) return null;
    const tier = selectedPlayer.membership_tier
      ? selectedPlayer.membership_tier.charAt(0).toUpperCase() + selectedPlayer.membership_tier.slice(1)
      : 'None';
    const expDate = selectedPlayer.membership_expires ? new Date(selectedPlayer.membership_expires) : null;
    const isExpired = selectedPlayer.membership_status === 'expired' || (expDate && expDate.getTime() < Date.now());
    const isSuspended = selectedPlayer.membership_status === 'suspended' || selectedPlayer.membership_status === 'banned';
    return { tier, expDate, isExpired, isSuspended };
  })();

  const toastClasses =
    message?.type === 'success'
      ? 'bg-[#31A24C]/15 text-[#31A24C] border border-[#31A24C]/30'
      : message?.type === 'warning'
        ? 'bg-[#22D3EE]/15 text-[#22D3EE] border border-[#22D3EE]/30'
        : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/30';

  const recentTimeTxs = transactions.filter(
    tx => (resolveTxType(tx) === 'time_purchase' || (tx.notes || '').includes('Time Purchase')) && !tx.voided_at && resolveTxType(tx) !== 'void'
  );
  const recentMembershipTxs = transactions.filter(
    tx => (resolveTxType(tx) === 'membership' || (tx.notes || '').includes('Membership')) && !tx.voided_at && resolveTxType(tx) !== 'void'
  );

  return (
    <CommanderLayout title="Cashier" backHref="/commander/dashboard">
      <SEOHead title="Commander - Cashier" description="Club Commander Poker Room Management Tool." noindex={true} />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter']">

        {/* === SUCCESS OVERLAY === */}
        {successOverlay && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90" style={{ animation: 'fadeIn 0.2s ease-out' }}>
            <div className="bg-[#0A1829] rounded-2xl px-10 py-8 text-center border border-[#445E77] shadow-2xl" style={{ animation: 'scaleIn 0.3s ease-out', minWidth: '320px' }}>
              <div className="w-24 h-24 rounded-full bg-[#31A24C]/20 flex items-center justify-center mx-auto mb-5">
                <CheckCircle2 className="w-14 h-14 text-[#31A24C]" aria-hidden="true" />
              </div>
              <h2 className="text-2xl font-bold text-[#F2F7FF] mb-2">{successOverlay.title}</h2>
              <p className="text-4xl font-black text-[#31A24C] mb-3">{successOverlay.amount}</p>
              <p className="text-base text-[#BDD0E2] mb-1">{successOverlay.detail}</p>
              {successOverlay.balance && (
                <p className="text-sm font-semibold text-[#86DAFF] mt-2 bg-[#0C55C0]/10 px-4 py-2 rounded-xl inline-block">
                  {successOverlay.balance}
                </p>
              )}
            </div>
          </div>
        )}
        <InlineStyle css={`
          @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
          @keyframes scaleIn { from { transform: scale(0.8); opacity: 0; } to { transform: scale(1); opacity: 1; } }
        `} />

        {/* Message Toast (C-P0-2: guaranteed string) */}
        {message && (
          <div className={`mx-4 mt-3 px-4 py-3 rounded-xl flex items-center gap-2 text-sm font-medium ${toastClasses}`} role="status">
            {message.type === 'success'
              ? <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              : <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />}
            <span>{typeof message.text === 'string' ? message.text : 'An Error Occurred'}</span>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#86DAFF] animate-spin" aria-hidden="true" />
          </div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={fetchData} />
        ) : (
          <div className="px-2 py-2">

            {/* === LIVE DAILY CAGE DRAWER RECONCILIATION BAR (Lazy-Loaded) === */}
            <CageReconciliationBar
              transactions={transactions}
              summary={summary}
              venueId={venueId}
              businessDate={businessDate}
              onRefresh={fetchData}
              refreshing={refreshing}
              onNavigateCloseDay={() => router.push('/commander/close-day')}
            />

            {/* === PERSISTENT SELECTED PLAYER STRIP === */}
            <section
              className="mx-2 mb-2 bg-[#0A1829] border border-[#445E77] rounded-xl px-3 py-2.5"
              aria-label="Selected Player Status"
            >
              {selectedPlayer ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-[#0C55C0]/25 border border-[#1981EC]/40 flex items-center justify-center shrink-0">
                      <span className="text-sm font-bold text-[#86DAFF]">
                        {(selectedPlayer.player_name?.[0] || '?').toUpperCase()}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-sm font-bold text-[#F2F7FF] truncate">{selectedPlayer.player_name}</p>
                        {selectedPlayer.member_number && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#132A42] text-[#86DAFF]">
                            #{selectedPlayer.member_number}
                          </span>
                        )}
                        {selectedMembershipInfo && (
                          <span
                            className={`text-[10px] font-bold px-1.5 py-0.5 rounded uppercase ${
                              selectedMembershipInfo.isSuspended || selectedMembershipInfo.isExpired
                                ? 'bg-[#EF4444]/15 text-[#EF4444]'
                                : 'bg-[#31A24C]/15 text-[#31A24C]'
                            }`}
                          >
                            {selectedMembershipInfo.isSuspended
                              ? 'Restricted'
                              : selectedMembershipInfo.isExpired
                                ? `${selectedMembershipInfo.tier} Expired`
                                : selectedMembershipInfo.tier}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#BDD0E2] mt-0.5">
                        <span>
                          Time: <strong className="text-[#22D3EE]">
                            {Math.floor((selectedPlayer.time_balance_minutes || 0) / 60)}h {(selectedPlayer.time_balance_minutes || 0) % 60}m
                          </strong>
                        </span>
                        <span>
                          Comps: <strong className="text-[#31A24C]">
                            {formatCurrency(selectedPlayer.comp_balance || 0)}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={loadPlayerHistory}
                      className="px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#86DAFF] flex items-center gap-1 active:bg-[#1B3753]"
                    >
                      <History className="w-3.5 h-3.5" aria-hidden="true" /> History
                    </button>
                    <button
                      type="button"
                      onClick={() => openPrintCardFor(selectedPlayer)}
                      className="px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#22D3EE] flex items-center gap-1 active:bg-[#1B3753]"
                    >
                      <Printer className="w-3.5 h-3.5" aria-hidden="true" /> Print Card
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowPlayerSearch(true)}
                      className="px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] active:bg-[#1B3753]"
                    >
                      Switch
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedPlayer(null)}
                      aria-label="Clear Selected Player"
                      className="p-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] active:bg-[#1B3753]"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-[#BDD0E2]">
                    <Users className="w-4 h-4 text-[#7F97B0]" aria-hidden="true" />
                    <span>No Player Selected — Walk-Up Mode Active</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowPlayerSearch(true)}
                    className="px-3 py-1.5 rounded-lg bg-[#0C55C0] text-white text-xs font-bold flex items-center gap-1.5 active:opacity-80"
                  >
                    <QrCode className="w-3.5 h-3.5" aria-hidden="true" /> Scan Or Find Player
                  </button>
                </div>
              )}
            </section>

            {/* Camera view when scanning */}
            {scanning && (
              <div className="mx-2 mb-2 rounded-2xl overflow-hidden border-2 border-[#445E77] bg-black relative">
                <video ref={videoRef} className="w-full aspect-[4/3] object-cover" playsInline muted />
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-48 h-48 border-2 border-white/30 rounded-2xl" />
                </div>
                <button
                  type="button"
                  onClick={stopScan}
                  className="absolute top-3 right-3 bg-[#EF4444] text-white px-4 py-2 rounded-xl text-sm font-bold z-10"
                >
                  Stop Scanning
                </button>
              </div>
            )}

            {/* === PLAYER SEARCH / SCAN MODAL === */}
            {showPlayerSearch && (
              <div
                className="fixed inset-0 bg-black/90 z-50 flex flex-col"
                onClick={() => { setShowPlayerSearch(false); setSearchQuery(''); setSearchResults([]); }}
              >
                <div className="bg-[#0A1829] w-full h-full overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-bold text-[#F2F7FF]">Find Player</h3>
                    <button
                      type="button"
                      aria-label="Close Find Player"
                      onClick={() => { setShowPlayerSearch(false); setSearchQuery(''); setSearchResults([]); }}
                      className="text-[#BDD0E2] text-2xl leading-none"
                    >
                      &times;
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => { setShowPlayerSearch(false); startScan(); }}
                    className="w-full bg-[#0C55C0] text-white py-3.5 rounded-xl text-sm font-bold flex items-center justify-center gap-2 mb-4"
                  >
                    <QrCode className="w-5 h-5" aria-hidden="true" /> Scan Player Card (QR Code)
                  </button>

                  <div className="flex items-center gap-3 mb-4">
                    <div className="flex-1 h-px bg-[#132A42]" />
                    <span className="text-xs text-[#BDD0E2] font-medium">OR SEARCH MANUALLY</span>
                    <div className="flex-1 h-px bg-[#132A42]" />
                  </div>

                  {/* Search Input with USB QR Wedge Support */}
                  <div className="relative mb-3">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={e => setSearchQuery(e.target.value)}
                      onKeyDown={e => {
                        const trimmed = searchQuery.trim();
                        if (e.key === 'Enter' && (trimmed.toUpperCase().startsWith('CMD-') || trimmed.includes('/check-in/'))) {
                          e.preventDefault();
                          handleScanResult(trimmed);
                        }
                      }}
                      placeholder="Search By Name, Phone, Or Scan QR..."
                      aria-label="Search By Name Or Phone"
                      autoFocus
                      className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl pl-10 pr-4 py-3 text-[#F2F7FF] text-base font-medium outline-none focus:border-[#1981EC] placeholder:text-[#7F97B0]"
                    />
                    {searchLoading && (
                      <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#86DAFF] animate-spin" aria-hidden="true" />
                    )}
                  </div>

                  {searchResults.length > 0 && (
                    <div className="space-y-2">
                      {searchResults.map(m => {
                        const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim();
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => selectMember(m)}
                            className="w-full bg-[#132A42]/50 border border-[#5A7590] rounded-xl p-3 flex items-center gap-3 text-left active:bg-[#1B3753]"
                          >
                            <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${m._is_staff ? 'bg-[#22D3EE]/20' : 'bg-[#0C55C0]/20'}`}>
                              <span className={`text-sm font-bold ${m._is_staff ? 'text-[#22D3EE]' : 'text-[#86DAFF]'}`}>
                                {(name[0] || '?').toUpperCase()}
                              </span>
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-bold text-[#F2F7FF] truncate">{name || 'Unknown'}</p>
                              <p className="text-[10px] text-[#BDD0E2]">
                                {m._is_staff && (
                                  <span className="text-[#22D3EE] font-semibold">
                                    {(m._staff_role || 'Staff').toUpperCase()} •{' '}
                                  </span>
                                )}
                                {m.phone || 'No Phone'}
                                {m.membership_tier && ` • ${m.membership_tier.charAt(0).toUpperCase() + m.membership_tier.slice(1)} Member`}
                              </p>
                            </div>
                            <ChevronDown className="w-4 h-4 text-[#BDD0E2] -rotate-90 shrink-0" aria-hidden="true" />
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {searchQuery.length >= 2 && searchResults.length === 0 && !searchLoading && (
                    <div className="text-center py-6">
                      <p className="text-sm text-[#BDD0E2]">No Players Found For &quot;{searchQuery}&quot;</p>
                    </div>
                  )}

                  {searchResults.length === 0 && !searchQuery && !searchLoading && searchLoadedOnce && (
                    <div className="text-center py-6">
                      <p className="text-sm text-[#BDD0E2]">No Recent Members Found</p>
                    </div>
                  )}

                  {searchResults.length === 0 && !searchQuery && (searchLoading || !searchLoadedOnce) && (
                    <div className="text-center py-6">
                      <Loader2 className="w-5 h-5 text-[#86DAFF] animate-spin mx-auto mb-2" aria-hidden="true" />
                      <p className="text-sm text-[#BDD0E2]">Loading Members...</p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* === CASHIER ACTIONS (#SMARTERDESIGN) === */}
            <section className="sd-panel cmd-cashier-actions" aria-label="Cashier Actions">
              {[
                {
                  label: scanning ? 'Stop Scanning' : 'Scan Player Card',
                  Icon: QrCode,
                  onClick: () => { if (scanning) stopScan(); else setShowPlayerSearch(true); },
                },
                {
                  label: 'Cash Game Buy-In Receipt',
                  Icon: Receipt,
                  onClick: () => { setBuyInAmount(''); setPayMethod('cash'); setShowBuyIn(true); },
                },
                {
                  label: 'Cash-Out Chips',
                  Icon: ArrowUpRight,
                  onClick: () => setCageOpMode('cash_out'),
                },
                {
                  label: 'Table Chip Fill',
                  Icon: Layers,
                  onClick: () => setCageOpMode('chip_fill'),
                },
                {
                  label: 'Table Chip Credit',
                  Icon: ArrowDownLeft,
                  onClick: () => setCageOpMode('table_credit'),
                },
                {
                  label: "Add Time To Player's Balance",
                  Icon: Clock,
                  onClick: () => { setSelectedTime(null); setShowAddTime(true); },
                },
                {
                  label: 'Update Membership',
                  Icon: Crown,
                  onClick: () => { setSelectedTier(selectedPlayer?.membership_tier || null); setShowMembership(true); },
                },
                {
                  label: 'Tournament Registration',
                  Icon: Trophy,
                  onClick: () => router.push('/commander/tournament-controls'),
                },
                {
                  label: showLog ? 'Hide Transaction Log' : 'Transaction Log',
                  Icon: ListOrdered,
                  onClick: () => setShowLog(!showLog),
                  pressed: showLog,
                },
              ].map(({ label, Icon, onClick, pressed }) => (
                <button
                  key={label}
                  type="button"
                  className="sd-button cmd-cashier-action"
                  onClick={onClick}
                  aria-pressed={pressed === undefined ? undefined : pressed}
                >
                  <span className="cmd-cashier-action__icon" aria-hidden="true"><Icon size={22} /></span>
                  <span className="cmd-cashier-action__label">{label}</span>
                </button>
              ))}
            </section>

            {/* === TRANSACTION LOG === */}
            {showLog && (
              <div className="mx-2 mt-2">
                {transactions.length > 0 && (
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs text-[#BDD0E2] font-semibold">
                      {transactions.length} Transactions Today
                    </p>
                    <button
                      type="button"
                      onClick={() => { if (transactions.length > 0) setReceiptPreviewTx(transactions[0]); }}
                      className="text-[10px] text-[#86DAFF] font-semibold px-2.5 py-1 rounded-lg bg-[#0C55C0]/15 flex items-center gap-1"
                    >
                      <Receipt className="w-3 h-3" aria-hidden="true" /> Preview Last Receipt
                    </button>
                  </div>
                )}

                {transactions.length > 0 ? (
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden max-h-80 overflow-y-auto divide-y divide-[#445E77]">
                    {transactions.map(tx => {
                      const txType = resolveTxType(tx);
                      const meta = getTxDisplayMeta(tx);
                      const txTime = new Date(tx.created_at);
                      const minsAgo = (Date.now() - txTime.getTime()) / 60000;
                      const isVoidable = minsAgo <= 15;
                      const isVoidTx = !!tx.voided_at || txType === 'void' || (tx.notes || '').includes('VOID') || (tx.notes || '').includes('REFUND');
                      const isOutflow = isVoidTx || txType === 'cash_out' || txType === 'chip_fill';

                      const amountColor = isVoidTx || txType === 'cash_out'
                        ? 'text-[#EF4444]'
                        : txType === 'chip_fill' || txType === 'time_purchase'
                          ? 'text-[#22D3EE]'
                          : 'text-[#31A24C]';

                      return (
                        <div key={tx.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${isVoidTx || txType === 'cash_out' ? 'bg-[#EF4444]/15' : 'bg-[#31A24C]/15'}`}>
                              <DollarSign className={`w-3.5 h-3.5 ${amountColor}`} aria-hidden="true" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <p className="text-xs font-medium text-[#F2F7FF] truncate">{tx.player_name}</p>
                                <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-[#132A42] text-[#86DAFF] shrink-0">
                                  {meta.label}
                                </span>
                              </div>
                              <p className="text-[10px] text-[#BDD0E2] truncate">
                                {tx.notes || meta.label} • {cashTxPaymentMethodLabel(tx.payment_method || 'cash')} • {txTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className={`text-sm font-bold ${amountColor}`}>
                              {isOutflow ? '-' : ''}{formatCurrency(parseFloat(tx.amount) || 0)}
                            </span>
                            <button
                              type="button"
                              aria-label="Preview Thermal Receipt"
                              onClick={() => setReceiptPreviewTx(tx)}
                              className="w-7 h-7 rounded-lg bg-[#132A42] flex items-center justify-center active:bg-[#1B3753]"
                            >
                              <Receipt className="w-3.5 h-3.5 text-[#86DAFF]" aria-hidden="true" />
                            </button>
                            {!isVoidTx && (
                              <button
                                type="button"
                                onClick={() => {
                                  const voidKind =
                                    txType === 'time_purchase' ? 'time'
                                      : txType === 'membership' ? 'membership'
                                        : txType;
                                  const minsMatch = (tx.notes || '').match(/Time Purchase:\s*(\d+)\s*minutes/);
                                  const mins = minsMatch ? parseInt(minsMatch[1], 10) : 0;
                                  voidTransaction(tx.id, voidKind, {
                                    player_name: tx.player_name,
                                    amount: parseFloat(tx.amount) || 0,
                                    payment_method: tx.payment_method,
                                    notes: tx.notes,
                                    minutes: mins,
                                    created_at: tx.created_at,
                                  });
                                }}
                                className={`px-1.5 py-1 rounded-lg text-[9px] font-bold ${
                                  isVoidable ? 'bg-[#EF4444]/15 text-[#EF4444]' : 'bg-[#22D3EE]/15 text-[#22D3EE]'
                                }`}
                              >
                                {isVoidable ? 'VOID' : 'REFUND'}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-6 text-center">
                    <p className="text-sm text-[#BDD0E2]">No Transactions Today</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* === BUY-IN RECEIPT MODAL === */}
        {showBuyIn && (
          <div className="fixed inset-0 bg-black/90 z-50 flex flex-col" onClick={() => setShowBuyIn(false)}>
            <div className="bg-[#0A1829] w-full h-full overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold text-[#F2F7FF]">Cash Game Buy-In</h3>
                <button type="button" aria-label="Close Buy-In Modal" onClick={() => setShowBuyIn(false)} className="text-[#BDD0E2] text-2xl leading-none">&times;</button>
              </div>
              <div className="bg-[#132A42]/30 rounded-xl p-3 mb-4 flex items-center gap-2">
                <Users className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
                <span className="text-sm text-[#F2F7FF] font-medium">{selectedPlayer?.player_name || 'Walk-Up Player'}</span>
                <button
                  type="button"
                  onClick={() => { setShowBuyIn(false); pendingModalRef.current = 'buyin'; setShowPlayerSearch(true); }}
                  className="text-xs text-[#86DAFF] ml-auto font-semibold"
                >
                  {selectedPlayer ? 'Change Player' : 'Find Player'}
                </button>
              </div>
              <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Select Amount</p>
              <div className="grid grid-cols-3 gap-2 mb-4">
                {QUICK_AMOUNTS.map(qa => (
                  <button
                    key={qa}
                    type="button"
                    onClick={() => setBuyInAmount(String(qa))}
                    className={`py-3 rounded-xl text-sm font-bold ${buyInAmount === String(qa) ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#F2F7FF] active:bg-[#1B3753]'}`}
                  >
                    ${qa}
                  </button>
                ))}
              </div>
              <div className="relative mb-4">
                <DollarSign className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={buyInAmount}
                  onChange={e => setBuyInAmount(e.target.value)}
                  placeholder="Custom Amount"
                  aria-label="Custom Amount"
                  className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl pl-10 pr-4 py-3 text-[#F2F7FF] text-lg font-bold outline-none focus:border-[#1981EC] placeholder:text-[#7F97B0]"
                />
              </div>
              <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Payment Method</p>
              <div className="grid grid-cols-4 gap-1.5 mb-4">
                {CASH_TX_PAYMENT_METHOD_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setPayMethod(opt.value)}
                    className={`py-2.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 ${
                      payMethod === opt.value ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
                    }`}
                  >
                    {opt.value === 'cash' && <Banknote className="w-3.5 h-3.5" aria-hidden="true" />}
                    {opt.value === 'card' && <CreditCard className="w-3.5 h-3.5" aria-hidden="true" />}
                    {opt.label}
                  </button>
                ))}
              </div>
              <PinSubmitButton
                action="buyin"
                label={`Print Buy-In Receipt${buyInAmount && parseFloat(buyInAmount) > 0 ? ` - ${formatCurrency(parseFloat(buyInAmount))}` : ''}`}
                disabled={!buyInAmount || parseFloat(buyInAmount) <= 0}
                pinCached={isPinCached()}
                verifiedStaff={verifiedStaff}
                actionLoading={actionLoading}
                onLockPin={lockPin}
                onRequestPin={requestPinFor}
              />
            </div>
          </div>
        )}

        {/* === CASH-OUT / CHIP FILL / TABLE CREDIT MODAL (Lazy-Loaded) === */}
        {cageOpMode && (
          <CageOperationModal
            mode={cageOpMode}
            venueId={venueId}
            selectedPlayer={selectedPlayer}
            onFindPlayer={() => {
              pendingModalRef.current = cageOpMode;
              setCageOpMode(null);
              setShowPlayerSearch(true);
            }}
            onClose={() => setCageOpMode(null)}
            onSubmit={payload => requestPinFor({ type: 'cage_op', payload })}
            actionLoading={actionLoading}
            isPinCached={isPinCached()}
            verifiedStaff={verifiedStaff}
            onLockPin={lockPin}
          />
        )}

        {/* === ADD TIME MODAL (C-P0-4: Rate-Unavailable Guard + Retry) === */}
        {showAddTime && (
          <div className="fixed inset-0 bg-black/90 z-50 flex flex-col" onClick={() => setShowAddTime(false)}>
            <div className="bg-[#0A1829] w-full h-full overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold text-[#F2F7FF]">Add Time</h3>
                <button type="button" aria-label="Close Add Time Modal" onClick={() => setShowAddTime(false)} className="text-[#BDD0E2] text-2xl leading-none">&times;</button>
              </div>
              {selectedPlayer ? (
                <div className="bg-[#0C55C0]/10 border border-[#1981EC]/30 rounded-xl p-3 mb-4 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#86DAFF]" aria-hidden="true" />
                    <span className="text-sm text-[#F2F7FF] font-medium">{selectedPlayer.player_name}</span>
                  </div>
                  <span className="text-xs text-[#86DAFF] font-medium">
                    Balance: {Math.floor((selectedPlayer.time_balance_minutes || 0) / 60)}h {(selectedPlayer.time_balance_minutes || 0) % 60}m
                  </span>
                </div>
              ) : (
                <div className="mb-4">
                  <p className="text-xs text-[#EF4444] font-semibold mb-2">Select A Player First</p>
                  <button
                    type="button"
                    onClick={() => { setShowAddTime(false); pendingModalRef.current = 'addtime'; setShowPlayerSearch(true); }}
                    className="w-full bg-[#0C55C0] text-white py-3.5 rounded-xl text-sm font-bold flex items-center justify-center gap-2"
                  >
                    <Search className="w-4 h-4" aria-hidden="true" /> Scan Or Search For Player
                  </button>
                </div>
              )}

              {timePricingUnavailable ? (
                <div className="mb-4 p-4 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/35">
                  <div className="flex items-center gap-2 mb-2">
                    <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                    <span className="text-sm text-[#EF4444] font-bold">Time Rate Unavailable</span>
                  </div>
                  <p className="text-xs text-[#BDD0E2] mb-3">
                    Unable To Load Hourly Time Rate Or Packages. Time Sales Are Blocked To Prevent Free Grants.
                  </p>
                  <button
                    type="button"
                    onClick={loadPricing}
                    disabled={pricingLoading}
                    className="px-3.5 py-2 rounded-lg bg-[#0C55C0] text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${pricingLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                    Retry Pricing
                  </button>
                </div>
              ) : (
                <>
                  <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Select Time Package</p>
                  <div className="grid grid-cols-2 gap-2 mb-4">
                    {TIME_OPTIONS.map(opt => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setSelectedTime(opt.key)}
                        className={`py-3 px-2 rounded-xl text-left ${selectedTime === opt.key ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#F2F7FF] active:bg-[#1B3753]'}`}
                      >
                        <span className="text-sm font-bold block">{opt.label}</span>
                        <span className={`text-xs font-semibold ${selectedTime === opt.key ? 'text-white/80' : 'text-[#31A24C]'}`}>
                          {formatCurrency(opt.price)}
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}

              {selectedTime && !timePricingUnavailable && (
                <div className="bg-[#0C55C0]/10 border border-[#1981EC]/30 rounded-xl p-4 mb-4 flex items-center justify-between">
                  <span className="text-sm font-semibold text-[#86DAFF]">Total Due</span>
                  <span className="text-2xl font-black text-[#F2F7FF]">{formatCurrency(getTimePrice())}</span>
                </div>
              )}

              <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Payment Method</p>
              <div className="grid grid-cols-4 gap-1.5 mb-4">
                {CASH_TX_PAYMENT_METHOD_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setTimePayMethod(opt.value)}
                    className={`py-2.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 ${
                      timePayMethod === opt.value ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <PinSubmitButton
                action="addtime"
                color="#1981EC"
                label={
                  timePricingUnavailable
                    ? 'Time Rate Unavailable'
                    : `Collect ${formatCurrency(getTimePrice())} - ${getSelectedTimeOption()?.label || 'Time'}`
                }
                disabled={timePricingUnavailable || !selectedTime || !selectedPlayer?.id || getTimePrice() <= 0}
                pinCached={isPinCached()}
                verifiedStaff={verifiedStaff}
                actionLoading={actionLoading}
                onLockPin={lockPin}
                onRequestPin={requestPinFor}
              />

              {(!selectedPlayer?.id || !selectedTime) && !timePricingUnavailable && (
                <p className="text-xs text-center text-[#BDD0E2] mt-2">
                  {!selectedPlayer?.id ? 'Select A Player Above To Continue' : 'Choose A Time Package Above'}
                </p>
              )}

              {recentTimeTxs.length > 0 && (
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => setShowRecentTime(!showRecentTime)}
                    className="w-full flex items-center justify-between py-2 px-3 rounded-lg bg-[#132A42]/30 text-[#BDD0E2] text-xs font-semibold uppercase tracking-wider"
                  >
                    <span>Recent Time Sales (Void If Mistake)</span>
                    <ChevronDown className={`w-4 h-4 transition-transform ${showRecentTime ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </button>
                  {showRecentTime && (
                    <div className="space-y-1 mt-2">
                      {recentTimeTxs.slice(0, 5).map(tx => {
                        const minsMatch = (tx.notes || '').match(/Time Purchase:\s*(\d+)\s*minutes/);
                        const mins = minsMatch ? parseInt(minsMatch[1], 10) : 0;
                        return (
                          <div key={tx.id} className="bg-[#040D18] rounded-lg p-2.5 flex items-center justify-between">
                            <div>
                              <p className="text-xs font-semibold text-[#F2F7FF]">{tx.player_name}</p>
                              <p className="text-[10px] text-[#BDD0E2]">
                                {tx.notes} • {formatCurrency(parseFloat(tx.amount) || 0)} • {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => voidTransaction(tx.id, 'time', {
                                player_name: tx.player_name,
                                amount: parseFloat(tx.amount) || 0,
                                payment_method: tx.payment_method,
                                notes: tx.notes,
                                minutes: mins,
                                created_at: tx.created_at,
                              })}
                              className="px-2 py-1 rounded-lg bg-[#EF4444]/15 text-[#EF4444] text-[10px] font-bold"
                            >
                              VOID
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* === UPDATE MEMBERSHIP MODAL === */}
        {showMembership && (
          <div className="fixed inset-0 bg-black/90 z-50 flex flex-col" onClick={() => setShowMembership(false)}>
            <div className="bg-[#040D18] w-full h-full overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-4 pb-3 border-b border-[#445E77]">
                <h3 className="text-lg font-bold text-[#F2F7FF]">Update Membership</h3>
                <button type="button" aria-label="Close Membership Modal" onClick={() => setShowMembership(false)} className="text-[#BDD0E2] text-2xl leading-none">&times;</button>
              </div>
              {selectedPlayer ? (
                <div className="bg-[#132A42]/30 rounded-xl p-3 mb-4 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
                    <span className="text-sm text-[#F2F7FF] font-medium">{selectedPlayer.player_name}</span>
                    <button type="button" onClick={loadPlayerHistory} className="text-xs text-[#86DAFF] font-semibold underline">
                      History
                    </button>
                  </div>
                  <span className="text-xs text-[#BDD0E2]">
                    Current: {selectedPlayer.membership_tier ? selectedPlayer.membership_tier.charAt(0).toUpperCase() + selectedPlayer.membership_tier.slice(1) : 'None'}
                  </span>
                </div>
              ) : (
                <div className="mb-4">
                  <p className="text-xs text-[#86DAFF] font-semibold mb-2">Select A Player First</p>
                  <button
                    type="button"
                    onClick={() => { setShowMembership(false); pendingModalRef.current = 'membership'; setShowPlayerSearch(true); }}
                    className="w-full bg-[#0C55C0]/15 border border-[#1981EC]/30 text-[#86DAFF] py-3 rounded-xl text-sm font-bold flex items-center justify-center gap-2"
                  >
                    <Search className="w-4 h-4" aria-hidden="true" /> Scan Or Search For Player
                  </button>
                </div>
              )}

              <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Select Membership Tier</p>
              <div className="space-y-2 mb-4">
                {MEMBERSHIP_TIERS.map(t => {
                  const expires = new Date();
                  expires.setDate(expires.getDate() + t.duration);
                  return (
                    <button
                      key={t.tier}
                      type="button"
                      onClick={() => setSelectedTier(t.tier)}
                      className={`w-full rounded-xl p-3 flex items-center gap-3 text-left border-2 ${
                        selectedTier === t.tier ? 'border-[#1981EC] bg-[#0C55C0]/10' : 'border-[#445E77] bg-[#132A42]/30'
                      }`}
                    >
                      <div className="w-3 h-3 rounded-full" style={{ backgroundColor: t.color }} />
                      <div className="flex-1">
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-bold text-[#F2F7FF]">{t.label}</p>
                          <span className={`text-sm font-bold ${selectedTier === t.tier ? 'text-[#86DAFF]' : 'text-[#BDD0E2]'}`}>
                            {membershipPricingUnavailable ? 'Unavailable' : (t.price > 0 ? formatCurrency(t.price) : 'Free')}
                          </span>
                        </div>
                        <p className="text-[10px] text-[#BDD0E2]">Expires {expires.toLocaleDateString()}</p>
                      </div>
                      {selectedTier === t.tier && <CheckCircle2 className="w-5 h-5 text-[#86DAFF]" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>

              {selectedTier && !membershipPricingUnavailable && (() => {
                const tierInfo = MEMBERSHIP_TIERS.find(t => t.tier === selectedTier);
                return tierInfo?.price > 0 ? (
                  <div className="rounded-xl p-4 mb-4 flex items-center justify-between bg-[#0C55C0]/10 border border-[#1981EC]/30">
                    <span className="text-sm font-semibold text-[#86DAFF]">Total Due</span>
                    <span className="text-2xl font-black text-[#86DAFF]">{formatCurrency(tierInfo.price)}</span>
                  </div>
                ) : null;
              })()}

              <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Payment Method</p>
              <div className="grid grid-cols-4 gap-1.5 mb-4">
                {CASH_TX_PAYMENT_METHOD_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setMemberPayMethod(opt.value)}
                    className={`py-2.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 ${
                      memberPayMethod === opt.value ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {membershipPricingUnavailable && (
                <div className="mb-3 px-4 py-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/30 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                    <span className="text-xs text-[#EF4444] font-semibold">Pricing Unavailable, Manager Sign-In Required</span>
                  </div>
                  <button
                    type="button"
                    onClick={loadPricing}
                    disabled={pricingLoading}
                    className="px-2.5 py-1 rounded-lg bg-[#0C55C0] text-white text-xs font-bold shrink-0"
                  >
                    Retry
                  </button>
                </div>
              )}

              <PinSubmitButton
                action="membership"
                color="#1981EC"
                label={
                  membershipPricingUnavailable
                    ? 'Pricing Unavailable'
                    : `Collect ${formatCurrency(selectedTier ? MEMBERSHIP_TIERS.find(t => t.tier === selectedTier)?.price || 0 : 0)} - ${selectedTier ? MEMBERSHIP_TIERS.find(t => t.tier === selectedTier)?.label : '...'}`
                }
                disabled={membershipPricingUnavailable || !selectedTier || !selectedPlayer?.id}
                pinCached={isPinCached()}
                verifiedStaff={verifiedStaff}
                actionLoading={actionLoading}
                onLockPin={lockPin}
                onRequestPin={requestPinFor}
              />

              {recentMembershipTxs.length > 0 && (
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => setShowRecentMembership(!showRecentMembership)}
                    className="w-full flex items-center justify-between py-2 px-3 rounded-lg bg-[#132A42]/30 text-[#BDD0E2] text-xs font-semibold uppercase tracking-wider"
                  >
                    <span>Recent Membership Sales (Void If Mistake)</span>
                    <ChevronDown className={`w-4 h-4 transition-transform ${showRecentMembership ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </button>
                  {showRecentMembership && (
                    <div className="space-y-1 mt-2">
                      {recentMembershipTxs.slice(0, 5).map(tx => (
                        <div key={tx.id} className="bg-[#0A1829] rounded-lg p-2.5 flex items-center justify-between">
                          <div>
                            <p className="text-xs font-semibold text-[#F2F7FF]">{tx.player_name}</p>
                            <p className="text-[10px] text-[#BDD0E2]">
                              {tx.notes} • {formatCurrency(parseFloat(tx.amount) || 0)} • {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => voidTransaction(tx.id, 'membership', {
                              player_name: tx.player_name,
                              amount: parseFloat(tx.amount) || 0,
                              payment_method: tx.payment_method,
                              notes: tx.notes,
                              created_at: tx.created_at,
                            })}
                            className="px-2 py-1 rounded-lg bg-[#EF4444]/15 text-[#EF4444] text-[10px] font-bold"
                          >
                            VOID
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="mt-6 pt-4 border-t border-[#445E77]">
                <button
                  onClick={() => {
                    setShowMembership(false);
                    openPrintCardFor(selectedPlayer);
                  }}
                  type="button"
                  className="sd-button cmd-print-card"
                >
                  <Printer size={20} aria-hidden="true" /> Print New Card
                </button>
              </div>
            </div>
          </div>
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
            onClose={() => setReceiptPreviewTx(null)}
            onPrintBlocked={() => setMessage({ type: 'error', text: 'Pop-Up Blocked, Allow Pop-Ups To Print' })}
          />
        )}

        {/* === PRINT NEW CARD BUTTON === */}
        <div className="cmd-print-card-row">
          <button
            type="button"
            className="sd-button cmd-print-card"
            onClick={() => openPrintCardFor(selectedPlayer)}
          >
            <Printer size={20} aria-hidden="true" /> Print New Card
          </button>
        </div>

        {/* === PRINT CARD MODAL (Lazy-Loaded, C-P0-1 Fixed) === */}
        {showPrintCard && (
          <PrintMemberCardModal
            venueId={venueId}
            venueName={venueName}
            initialPlayer={printCardInitialPlayer}
            onClose={() => setShowPrintCard(false)}
            onNotify={setMessage}
          />
        )}

        {/* PIN Keypad Overlay */}
        {pinStep && (
          <PinKeypad
            pinDigits={pinDigits}
            pinError={pinError}
            pinVerifying={pinVerifying}
            onDigit={handlePinDigit}
            onDelete={() => { setPinDigits(pinDigits.slice(0, -1)); setPinError(''); }}
            onClose={() => setPinStep(false)}
          />
        )}
        <ConfirmDialog />
      </div>
    </CommanderLayout>
  );
}
