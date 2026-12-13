/**
 * End of Day Close
 * /commander/close-day
 *
 * Shift closing procedures for floor managers:
 * 1. Review room readiness checklist (tables, sessions, waitlist, tournaments, staff, floor calls, handoffs)
 * 2. Z-Report & Cage cash variance reconciliation
 * 3. Manager / Owner 4-digit PIN sign-off
 * 4. Confirmed daily lock, printable Z-Report, and 14-day close history
 */
import CommanderMetricCard from '../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';

const CloseDayTokePoolCard = dynamic(
  () => import('../../src/components/commander/reports/CloseDayTokePoolCard'),
  { ssr: false }
);
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  CheckCircle2, XCircle, AlertTriangle, Loader2, Lock, Unlock,
  FileText, ChevronRight, ChevronLeft, Printer, History, ChevronDown,
  ChevronUp, Users, Trophy, Bell, ArrowRightLeft, DollarSign, RefreshCw,
  FileSpreadsheet, Send, Eye, EyeOff, ShieldCheck, Plus, Minus, RotateCcw, Vault
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinDialog } from '../../src/components/commander/shared/Satin';
const CurrencyReportsPanel = dynamic(
  () => import('../../src/components/commander/reports/CurrencyReportsPanel'),
  { ssr: false }
);
import {
  DEFAULT_VARIANCE_THRESHOLD_USD,
  ADJUSTMENT_CATEGORIES,
  computeCageReconciliation,
} from '../../src/lib/commander/accountingPeriodLock';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import useClientNow, { formatClientDate } from '../../src/hooks/useClientNow';
import { apiData, asArray, asObject, asNumber, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import { businessDateKey, formatDateKey } from '../../src/lib/commander/businessDate';
import {
  buildCloseDayAccountingSummary,
  buildQuickBooksJournalCsv,
  buildXeroJournalCsv,
  triggerTextDownload,
} from '../../src/lib/commander/accountingExport';
const CHIP_DENOMINATIONS = [
  { key: 'chip_1', value: 1, label: '$1 Chip' },
  { key: 'chip_5', value: 5, label: '$5 Chip' },
  { key: 'chip_25', value: 25, label: '$25 Chip' },
  { key: 'chip_100', value: 100, label: '$100 Chip' },
  { key: 'chip_500', value: 500, label: '$500 Chip' },
  { key: 'chip_1000', value: 1000, label: '$1,000 Chip' },
  { key: 'chip_5000', value: 5000, label: '$5,000 Chip' },
];

const BILL_DENOMINATIONS = [
  { key: 'bill_1', value: 1, label: '$1 Bill' },
  { key: 'bill_5', value: 5, label: '$5 Bill' },
  { key: 'bill_10', value: 10, label: '$10 Bill' },
  { key: 'bill_20', value: 20, label: '$20 Bill' },
  { key: 'bill_50', value: 50, label: '$50 Bill' },
  { key: 'bill_100', value: 100, label: '$100 Bill' },
];

function calculateDenominationTotal(counts = {}) {
  if (!counts || typeof counts !== 'object') return 0;
  let total = 0;
  for (const [rawKey, rawQty] of Object.entries(counts)) {
    const qty = Number(rawQty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const cleanedKey = String(rawKey)
      .replace(/^(?:chip_|bill_)/i, '')
      .replace(/[$,\s]/g, '');
    const denom = Number(cleanedKey);
    if (!Number.isFinite(denom) || denom <= 0) continue;
    total += denom * qty;
  }
  return Math.round((total + Number.EPSILON) * 100) / 100;
}

export function evaluateBlindCageCount({
  physicalTotal = 0,
  expectedTotal = 0,
  toleranceDollars = 0,
} = {}) {
  const physical = Number.isFinite(Number(physicalTotal))
    ? Math.round((Number(physicalTotal) + Number.EPSILON) * 100) / 100
    : 0;
  const expected = Number.isFinite(Number(expectedTotal))
    ? Math.round((Number(expectedTotal) + Number.EPSILON) * 100) / 100
    : 0;
  const tolerance = Number.isFinite(Number(toleranceDollars))
    ? Math.max(0, Math.round((Number(toleranceDollars) + Number.EPSILON) * 100) / 100)
    : 0;
  const rawVariance = Math.round((physical - expected + Number.EPSILON) * 100) / 100;
  const variance = Object.is(rawVariance, -0) ? 0 : rawVariance;
  const absVariance = Math.abs(variance);
  let status = 'balanced';
  if (absVariance > tolerance) {
    status = variance > 0 ? 'over' : 'short';
  }
  return {
    physicalTotal: physical,
    expectedTotal: expected,
    variance,
    status,
    requiresManagerSignoff: absVariance > tolerance,
  };
}

const AnomalyRadarPanel = dynamic(
  () => import('../../src/components/commander/reports/AnomalyRadarPanel'),
  { ssr: false }
);
// One list of everything still open, shown before the final confirm (2026-12-11).
const CloseoutChecklist = dynamic(
  () => import('../../src/components/commander/ops/CloseoutChecklist'),
  { ssr: false }
);
const CageVaultMarkersDrawer = dynamic(
  () => import('../../src/components/commander/cashier/CageVaultMarkersDrawer'),
  { ssr: false }
);

const TOURNAMENT_STATE = { registration: 'Registration', running: 'Running', paused: 'Paused', final_table: 'Final Table' };
const CLOSE_STEP_NAMES = ['Readiness', 'Z-Report', 'Sign-Off', 'Closed'];

const CLOSE_DAY_STEPS = [
  {
    title: 'Room Readiness Checklist',
    body: 'Confirm All Tables, Sessions, And Waitlist Entries Are Cleared, Or Use Force Close All.',
    target: '[data-tour="cd-checklist"]',
  },
  {
    title: 'Z-Report And Cash Reconciliation',
    body: 'Review Cage Buy-Ins, Cash-Outs, Net Drop, Revenue, And Enter Actual Cash Count To Track Variance.',
  },
  {
    title: 'Manager PIN Sign-Off',
    body: 'Enter An Owner Or Manager 4-Digit PIN To Lock The Business Day And Mark The Room Closed.',
  },
  {
    title: 'Closed By Mistake',
    body: 'After An Owner Reopens The Room, Restore The Room Puts Games, Seats And The Waitlist Back As They Were. Available For Twelve Hours.',
  },
  {
    title: 'History And Print',
    body: 'Print Formatted Z-Reports And Review The Last 14 Days Of Completed Closes.',
    target: '[data-tour="cd-history"]',
  },
];

function extractErrorMessage(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0.00';
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function CloseDay() {
  // Today's date is read in the browser only (SSR and first render must match).
  const [now] = useClientNow();
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-close-day'); }, []);

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [step, setStep] = useState(1); // 1: checklist, 2: Z-report, 3: PIN sign-off, 4: done
  const [loading, setLoading] = useState(true);
  // Only the first read blanks the page. A later read (Refresh, a change on
  // another device) keeps the step, the drawer and the PIN pad on screen.
  const [refreshing, setRefreshing] = useState(false);
  const hasLoadedOnce = useRef(false);
  const forceClosingRef = useRef(false);
  const clockingOutStaffRef = useRef(false);
  const reopeningRef = useRef(false);
  const restoringRef = useRef(false);
  const [loadError, setLoadError] = useState('');

  // Room readiness state
  const [tables, setTables] = useState([]);
  const [activeSessions, setActiveSessions] = useState([]);
  const [waitlistEntries, setWaitlistEntries] = useState([]);
  const [activeTournaments, setActiveTournaments] = useState([]);
  const [clockedInStaff, setClockedInStaff] = useState([]);
  const [openFloorCalls, setOpenFloorCalls] = useState([]);
  const [pendingHandoffs, setPendingHandoffs] = useState([]);
  const [roomOpen, setRoomOpen] = useState(false);
  // Blocking items on the Close Day checklist (null until it has loaded), and
  // a counter that makes it recheck whenever the room status is reloaded.
  const [checklistBlocking, setChecklistBlocking] = useState(null);
  const [statusVersion, setStatusVersion] = useState(0);

  // Z-Report & revenue state
  const [dayStats, setDayStats] = useState({});
  const [cageStats, setCageStats] = useState({ promo_payout_cash: 0 });
  const [promotionsTieOut, setPromotionsTieOut] = useState(null);
  const [adjustmentsNetDelta, setAdjustmentsNetDelta] = useState(0);
  const [startingBankInput, setStartingBankInput] = useState('');
  const [actualCashCount, setActualCashCount] = useState('');
  const [varianceThreshold, setVarianceThreshold] = useState(DEFAULT_VARIANCE_THRESHOLD_USD);
  const [varianceReason, setVarianceReason] = useState('');
  const [notes, setNotes] = useState('');

  // Immutable Accounting Period Lock & Manager Adjusting Entries (Items #7 & #8)
  const [periodLock, setPeriodLock] = useState(null);
  const [showAdjustmentPanel, setShowAdjustmentPanel] = useState(false);
  const [adjCloseDate, setAdjCloseDate] = useState('');
  const [adjCategory, setAdjCategory] = useState('cash_count_correction');
  const [adjDelta, setAdjDelta] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [savingAdjustment, setSavingAdjustment] = useState(false);
  const [adjustmentError, setAdjustmentError] = useState('');
  const adjustmentFormRef = useRef(null);
  const adjDeltaInputRef = useRef(null);

  const openAdjustmentForm = useCallback((targetDate = '') => {
    setAdjustmentError('');
    if (targetDate) {
      setAdjCloseDate(targetDate);
    }
    setShowAdjustmentPanel(true);
    setTimeout(() => {
      if (adjustmentFormRef.current && typeof adjustmentFormRef.current.scrollIntoView === 'function') {
        adjustmentFormRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      if (adjDeltaInputRef.current && typeof adjDeltaInputRef.current.focus === 'function') {
        adjDeltaInputRef.current.focus();
      }
    }, 50);
  }, []);

  // Casino Blind Cage Count Mode state (Step 2 Cashier Closeout)
  const [blindMode, setBlindMode] = useState(false);
  const [blindDenomCounts, setBlindDenomCounts] = useState({});
  const [blindSubmitted, setBlindSubmitted] = useState(false);
  const [blindResult, setBlindResult] = useState(null);
  const [blindManagerPin, setBlindManagerPin] = useState('');
  const [blindManagerError, setBlindManagerError] = useState('');
  const [blindManagerBusy, setBlindManagerBusy] = useState(false);
  const [blindManagerCoSign, setBlindManagerCoSign] = useState(null);

  // PIN sign-off & action state
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [closing, setClosing] = useState(false);
  const [clockingOutStaff, setClockingOutStaff] = useState(false);

  // Daily Lock & History
  const [todayKey, setTodayKey] = useState('');
  const [closeHistory, setCloseHistory] = useState([]);
  const [lastClose, setLastClose] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showPreCloseRadar, setShowPreCloseRadar] = useState(false);
  const [showVaultMarkersDrawer, setShowVaultMarkersDrawer] = useState(false);
  const [showReopenModal, setShowReopenModal] = useState(false);
  const [reopenPin, setReopenPin] = useState('');
  const [reopenError, setReopenError] = useState('');
  const [reopening, setReopening] = useState(false);
  const [restoreOffer, setRestoreOffer] = useState(null);
  const [restoring, setRestoring] = useState(false);

  // Accounting & Owner Digest state
  const [digestPhone, setDigestPhone] = useState('');
  const [sendingDigest, setSendingDigest] = useState(false);
  const [digestPreview, setDigestPreview] = useState('');

  // Toast notification state
  const [toast, setToast] = useState(null);
  const [currencyRefresh, setCurrencyRefresh] = useState(0);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // Mount auth redirect guard (CD-P0-8)
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch((e) => console.warn('[CloseDay] Redirect failed:', e?.message || e));
      return undefined;
    }
    try {
      const parsed = JSON.parse(stored);
      if (!parsed || !parsed.venue_id) {
        router.push('/commander/login').catch((e) => console.warn('[CloseDay] Redirect failed:', e?.message || e));
        return undefined;
      }
      setStaff(parsed);
      setVenueId(parsed.venue_id);
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[CloseDay] Redirect failed:', e?.message || e));
    }
    return undefined;
  }, [router]);

  const fetchStatus = useCallback(async (signal) => {
    if (!venueId) return;
    if (hasLoadedOnce.current) setRefreshing(true);
    else setLoading(true);
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const [tablesRes, waitlistRes, sessionsRes, reportRes, closeSummaryRes] = await Promise.all([
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, fetchOpts),
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, fetchOpts),
        commanderFetch(`/api/commander/time-billing/sessions?status=active,paused,meal_break&venue_id=${venueId}`, fetchOpts),
        commanderFetch(`/api/commander/reports/daily?venue_id=${venueId}`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/close-day?venue_id=${venueId}&limit=14&include_summary=1`, fetchOpts),
      ]);

      const [tablesJson, waitlistJson, sessionsJson, reportJson, closeJson] = await Promise.all([
        readJson(tablesRes),
        readJson(waitlistRes),
        readJson(sessionsRes),
        reportRes ? readJson(reportRes) : Promise.resolve(null),
        readJson(closeSummaryRes),
      ]);

      if (signal?.aborted) return;
      const requiredSources = [
        [tablesRes, tablesJson, 'Tables'],
        [waitlistRes, waitlistJson, 'Waitlist'],
        [sessionsRes, sessionsJson, 'Active Sessions'],
        [reportRes, reportJson, 'Daily Report'],
        [closeSummaryRes, closeJson, 'Close Day Status'],
      ];
      const unavailable = requiredSources.find(([res, json]) => !res || apiFailed(res, json));
      if (unavailable) {
        setLoadError(apiError(...unavailable));
        return;
      }
      setLoadError('');
      setCurrencyRefresh((n) => n + 1);

      // Tables
      const tablesPayload = apiData(tablesJson);
      const tablesArr = Array.isArray(tablesJson?.data)
        ? asArray(tablesJson.data)
        : asArray(tablesPayload.tables);
      setTables(tablesArr);

      // Waitlist (both waiting AND called!)
      const wlPayload = apiData(waitlistJson);
      const wlArr = Array.isArray(waitlistJson?.data)
        ? asArray(waitlistJson.data)
        : asArray(wlPayload.entries || wlPayload.waitlist);
      setWaitlistEntries(wlArr.filter((w) => ['waiting', 'called'].includes(w.status)));

      // Active sessions
      const sessArr = Array.isArray(sessionsJson?.data)
        ? asArray(sessionsJson.data)
        : asArray(apiData(sessionsJson).sessions);
      setActiveSessions(sessArr.filter((s) => ['active', 'paused', 'meal_break'].includes(s.status)));

      // Close history + PIN-safe Z-report + readiness summary
      const closePayload = apiData(closeJson);
      const closes = asArray(closePayload.closes);
      setCloseHistory(closes);
      setLastClose(closes[0] || null);
      if (closePayload.today_key) setTodayKey(String(closePayload.today_key));
      if (closes.length > 0) {
        setAdjCloseDate((prev) => prev || closes[0].close_date || '');
      }

      const liveSummary = asObject(closePayload.summary);
      const cage = asObject(liveSummary.cage);
      const revenue = asObject(liveSummary.revenue);
      const readiness = asObject(liveSummary.readiness);
      const serverThreshold = Number(
        closePayload.variance_threshold ?? closePayload.reconciliation_preview?.variance_threshold
      );
      if (Number.isFinite(serverThreshold) && serverThreshold >= 0) {
        setVarianceThreshold(serverThreshold);
      }
      if (cage.opening_bank !== undefined && cage.opening_bank !== null) {
        setStartingBankInput((prev) => (prev === '' ? String(asNumber(cage.opening_bank, 0)) : prev));
      }

      const nextRoomOpen = Boolean(liveSummary.room_open);
      setRoomOpen(nextRoomOpen);
      // Clear active periodLock banner state when the room has been reopened for live play.
      const rawLock = closePayload.period_lock || null;
      setPeriodLock(rawLock ? { ...rawLock, locked: Boolean(rawLock.locked && !nextRoomOpen) } : null);
      setCageStats({
        total_buy_ins: asNumber(cage.total_buy_ins, 0),
        buy_ins_only: asNumber(cage.buy_ins_only, 0),
        total_cash_outs: asNumber(cage.total_cash_outs, 0),
        buy_in_count: asNumber(cage.buy_in_count, 0),
        cash_out_count: asNumber(cage.cash_out_count, 0),
        total_time_sales: asNumber(cage.total_time_sales, 0),
        total_memberships: asNumber(cage.total_memberships, 0),
        net_drop: asNumber(cage.net_drop, 0),
        void_count: asNumber(cage.void_count, 0),
        void_total: asNumber(cage.void_total, 0),
        expected_cash_drawer: asNumber(cage.expected_cash_drawer, 0),
        cash_in: asNumber(cage.cash_in, 0),
        card_in: asNumber(cage.card_in, 0),
        cash_out_cash: asNumber(cage.cash_out_cash, 0),
        opening_bank: asNumber(cage.opening_bank, 0),
        opening_bank_recorded: Boolean(cage.opening_bank_recorded),
        total_promo_payouts: asNumber(cage.total_promo_payouts, 0),
        promo_payout_count: asNumber(cage.promo_payout_count, 0),
        promo_payout_cash: asNumber(cage.promo_payout_cash, 0),
      });
      setPromotionsTieOut(
        liveSummary.promotions && typeof liveSummary.promotions === 'object'
          ? liveSummary.promotions
          : null
      );
      setAdjustmentsNetDelta(
        asNumber(liveSummary.adjustments_net_delta ?? revenue.adjustments_net_delta, 0)
      );

      setActiveTournaments(asArray(readiness.active_tournaments));
      setClockedInStaff(asArray(readiness.clocked_in_staff));
      setOpenFloorCalls(asArray(readiness.open_floor_calls));
      setPendingHandoffs(asArray(readiness.pending_handoffs));

      const dailyReport = asObject(asObject(apiData(reportJson).report).summary);
      setDayStats({
        total_sessions: asNumber(dailyReport.total_sessions, 0),
        unique_players: asNumber(dailyReport.total_players, 0),
        total_hours: asNumber(dailyReport.total_hours, 0),
        peak_tables: asNumber(dailyReport.peak_tables, 0),
        tournaments_run: asNumber(revenue.tournaments_run ?? dailyReport.tournaments_run, 0),
        time_revenue: asNumber(revenue.time_revenue, 0),
        membership_revenue: asNumber(revenue.membership_revenue ?? cage.total_memberships, 0),
        tournament_revenue: asNumber(revenue.tournament_fees, 0),
        comps_awarded: asNumber(revenue.comps_awarded, 0),
        total_revenue: asNumber(revenue.total_revenue, 0),
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('[CloseDay] Fetch error:', err);
      setLoadError('Could Not Load Close Day Status');
    } finally {
      if (!(signal instanceof AbortSignal && signal.aborted)) hasLoadedOnce.current = true;
      setLoading(false);
      setStatusVersion((v) => v + 1);
      setRefreshing(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchStatus(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, fetchStatus]);

  // Commander Data Bus - wrap callback so no SyntheticEvent/entity string passes as AbortSignal
  useCommanderSync(venueId || '', () => fetchStatus(), {
    entities: ['tables', 'games', 'waitlist', 'settings'],
  });

  const openTables = tables.filter(
    (t) => ['in_use', 'reserved'].includes(t.status) && t.mode !== 'inactive'
  );
  const waitlistCount = waitlistEntries.length;
  const allClear = openTables.length === 0 && activeSessions.length === 0 && waitlistCount === 0;
  const todayClose = todayKey ? closeHistory.find((c) => c.close_date === todayKey) : null;
  const isDayLocked = Boolean(todayClose && !roomOpen);

  // Cash variance & server-parity cage reconciliation calculation (Item #7)
  const parsedStartingBank = startingBankInput.trim() === ''
    ? asNumber(cageStats.opening_bank, 0)
    : (Number.isFinite(Number(startingBankInput)) ? Number(startingBankInput) : asNumber(cageStats.opening_bank, 0));
  const parsedActualCash = actualCashCount.trim() === '' ? null : Number(actualCashCount);
  const hasActualCash = parsedActualCash !== null && Number.isFinite(parsedActualCash);
  const cageReconciliation = computeCageReconciliation({
    startingBank: parsedStartingBank,
    cashIn: asNumber(cageStats.cash_in, 0),
    cashOut: asNumber(cageStats.cash_out_cash, 0),
    payouts: asNumber(cageStats.promo_payout_cash, 0),
    countedCash: hasActualCash ? parsedActualCash : null,
    varianceThreshold,
  });
  const expectedDrawer = cageReconciliation.expected_closing_cash;
  const cashVariance = cageReconciliation.variance;
  const varianceReasonMissing = Boolean(cageReconciliation.requires_reason && !varianceReason.trim());
  const blindPhysicalTotal = calculateDenominationTotal(blindDenomCounts);
  const blindBlocked = blindMode && (
    !blindSubmitted || (Boolean(blindResult?.requiresManagerSignoff) && !blindManagerCoSign)
  );

  const adjustBlindDenom = (key, delta) => {
    setBlindDenomCounts((prev) => ({
      ...prev,
      [key]: Math.max(0, (Number(prev[key]) || 0) + delta),
    }));
    if (blindSubmitted) {
      setBlindSubmitted(false);
      setBlindResult(null);
      setBlindManagerCoSign(null);
      setBlindManagerPin('');
      setBlindManagerError('');
    }
  };

  const setBlindDenomExact = (key, raw) => {
    const parsed = parseInt(raw, 10);
    setBlindDenomCounts((prev) => ({
      ...prev,
      [key]: Number.isFinite(parsed) && parsed > 0 ? parsed : 0,
    }));
    if (blindSubmitted) {
      setBlindSubmitted(false);
      setBlindResult(null);
      setBlindManagerCoSign(null);
      setBlindManagerPin('');
      setBlindManagerError('');
    }
  };

  const handleToggleBlindMode = () => {
    setBlindMode((prev) => !prev);
    setBlindSubmitted(false);
    setBlindResult(null);
    setBlindManagerPin('');
    setBlindManagerError('');
    setBlindManagerCoSign(null);
  };

  const handleResetBlindCount = () => {
    setBlindDenomCounts({});
    setBlindSubmitted(false);
    setBlindResult(null);
    setBlindManagerPin('');
    setBlindManagerError('');
    setBlindManagerCoSign(null);
    setActualCashCount('');
  };

  const handleSubmitBlindCount = () => {
    const totalPhysical = blindPhysicalTotal > 0
      ? blindPhysicalTotal
      : (hasActualCash ? parsedActualCash : 0);
    const evaluated = evaluateBlindCageCount({
      physicalTotal: totalPhysical,
      expectedTotal: expectedDrawer,
      toleranceDollars: 0,
    });
    setActualCashCount(String(evaluated.physicalTotal));
    setBlindResult(evaluated);
    setBlindSubmitted(true);
    setBlindManagerPin('');
    setBlindManagerError('');
    setBlindManagerCoSign(null);
    if (evaluated.status === 'balanced') {
      setToast({ type: 'success', text: 'Blind Count Submitted: Drawer Balanced' });
    } else {
      setToast({
        type: 'error',
        text: `Blind Count Variance (${evaluated.variance > 0 ? '+' : ''}${formatMoney(evaluated.variance)}). Manager PIN Co-Sign Required.`,
      });
    }
  };

  const handleVerifyBlindManagerPin = async (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (blindManagerBusy) return;
    const cleanPin = blindManagerPin.replace(/\D/g, '');
    if (cleanPin.length !== 4) {
      setBlindManagerError('Enter A 4-Digit Manager Or Owner PIN');
      return;
    }
    setBlindManagerBusy(true);
    setBlindManagerError('');
    try {
      const res = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin_code: cleanPin, venue_id: venueId }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setBlindManagerError(extractErrorMessage(json, `Manager PIN Verification Failed (${res.status})`));
        setBlindManagerPin('');
        return;
      }
      const verifyPayload = apiData(json);
      const pinStaff = asObject(verifyPayload.staff);
      if (!json?.success || !verifyPayload.valid || !pinStaff.id) {
        setBlindManagerError(extractErrorMessage(json, 'Invalid PIN. Please Try Again.'));
        setBlindManagerPin('');
        return;
      }
      const pinRole = String(pinStaff.role || '').toLowerCase();
      if (!['owner', 'manager'].includes(pinRole)) {
        setBlindManagerError('Owner Or Manager PIN Required For Variance Co-Sign');
        setBlindManagerPin('');
        return;
      }
      const signerName = pinStaff.display_name || pinStaff.name || 'Manager';
      setBlindManagerCoSign({ name: signerName, role: pinRole });
      setBlindManagerPin('');
      setToast({ type: 'success', text: `Variance Co-Signed By ${signerName}` });
    } catch {
      setBlindManagerError('Connection Error. Please Try Again.');
    } finally {
      setBlindManagerBusy(false);
    }
  };

  const forceCloseAll = async () => {
    if (closing || forceClosingRef.current) return;
    const parts = [];
    if (openTables.length > 0) parts.push(`${openTables.length} Open Table(s)`);
    if (activeSessions.length > 0) parts.push(`${activeSessions.length} Active Session(s)`);
    if (waitlistCount > 0) parts.push(`${waitlistCount} Waitlist Entry(s)`);

    const confirmed = await requestConfirm({
      title: 'Force Close Entire Room?',
      message: `This Will Atomically Close ${parts.join(', ') || 'All Open Room Activity'}, Release Tables To Available, Clear Active Waitlist Entries, And Mark The Room Closed.`,
      confirmLabel: 'Force Close All',
      variant: 'danger',
    });
    if (!confirmed || forceClosingRef.current) return;

    forceClosingRef.current = true;
    setClosing(true);
    try {
      const res = await commanderFetch('/api/commander/close-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'force_close',
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorMessage(json, 'Force Close Failed. Manager Access Required.') });
        return;
      }
      const result = apiData(json);
      const summaryParts = [];
      if (asNumber(result.tables_released) > 0) summaryParts.push(`${result.tables_released} Tables Released`);
      if (asNumber(result.games_closed) > 0) summaryParts.push(`${result.games_closed} Games Closed`);
      if (asNumber(result.sessions_ended) > 0) summaryParts.push(`${result.sessions_ended} Sessions Ended`);
      if (asNumber(result.waitlist_cleared) > 0) summaryParts.push(`${result.waitlist_cleared} Waitlist Cleared`);

      setToast({
        type: 'success',
        text: summaryParts.length > 0 ? `Room Force Closed: ${summaryParts.join(', ')}` : 'Room Force Closed Successfully',
      });
      broadcastChange('tables');
      broadcastChange('games');
      broadcastChange('waitlist');
      broadcastChange('settings');
      await fetchStatus();
    } catch (err) {
      console.warn('[CloseDay] Force close error:', err);
      setToast({ type: 'error', text: 'Force Close Failed. Please Check Your Connection And Try Again.' });
    } finally {
      forceClosingRef.current = false;
      setClosing(false);
    }
  };

  const handleClockOutRemainingStaff = async () => {
    if (clockingOutStaff || clockingOutStaffRef.current) return;
    const confirmed = await requestConfirm({
      title: 'Clock Out Remaining Staff?',
      message: `This Will Clock Out All ${clockedInStaff.length} Staff Member(s) Currently On Shift.`,
      confirmLabel: 'Clock Out All',
      variant: 'danger',
    });
    if (!confirmed || clockingOutStaffRef.current) return;

    clockingOutStaffRef.current = true;
    setClockingOutStaff(true);
    try {
      const res = await commanderFetch('/api/commander/close-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'clock_out_staff',
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorMessage(json, 'Failed To Clock Out Remaining Staff') });
        return;
      }
      const count = asNumber(apiData(json).staff_clocked_out, 0);
      setToast({ type: 'success', text: `Clocked Out ${count} Staff Member(s)` });
      broadcastChange('staff');
      await fetchStatus();
    } catch (err) {
      console.warn('[CloseDay] Clock out staff error:', err);
      setToast({ type: 'error', text: 'Could Not Clock Out Staff. Please Try Again.' });
    } finally {
      clockingOutStaffRef.current = false;
      setClockingOutStaff(false);
    }
  };

  const handleReopenRoom = async () => {
    if (reopening || reopeningRef.current) return;
    if (reopenPin.length !== 4) {
      setReopenError('Enter A 4-Digit Owner PIN');
      return;
    }
    reopeningRef.current = true;
    setReopening(true);
    setReopenError('');
    try {
      const res = await commanderFetch('/api/commander/close-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'reopen_day',
          owner_pin: reopenPin,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setReopenError(extractErrorMessage(json, 'Valid Owner PIN Required To Reopen Room'));
        setReopenPin('');
        return;
      }
      setShowReopenModal(false);
      setReopenPin('');
      setRoomOpen(true);
      setPeriodLock(null);
      setToast({ type: 'success', text: 'Business Day Unlocked And Room Reopened' });
      setRestoreOffer(apiData(json)?.restore_available || null);
      broadcastChange('settings');
      await fetchStatus();
    } catch (err) {
      console.warn('[CloseDay] Reopen error:', err);
      setReopenError('Connection Error. Please Try Again.');
    } finally {
      reopeningRef.current = false;
      setReopening(false);
    }
  };

  // Put the room back as it stood before the close (offered after a reopen).
  const handleRestoreRoom = async () => {
    if (restoring || restoringRef.current) return;
    restoringRef.current = true;
    setRestoring(true);
    try {
      const res = await commanderFetch('/api/commander/close-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, action: 'restore_room' }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorMessage(json, 'Failed To Restore The Room') });
        return;
      }
      const c = apiData(json) || {};
      setRestoreOffer(null);
      setToast({ type: 'success', text: `Room Restored: ${c.games_reopened || 0} Games, ${c.seats_restored || 0} Players, ${c.waitlist_restored || 0} On The Waitlist` });
      broadcastChange('tables');
      broadcastChange('waitlist');
      await fetchStatus();
    } catch (err) {
      console.warn('[CloseDay] Restore error:', err);
      setToast({ type: 'error', text: 'Connection Error. Please Try Again.' });
    } finally {
      restoringRef.current = false;
      setRestoring(false);
    }
  };

  const submitClose = useCallback(async () => {
    if (loadError || loading) return;
    if (checklistBlocking > 0) return;
    if (pin.length !== 4 || verifying) return;
    setVerifying(true);
    setPinError('');
    try {
      const res = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin_code: pin, venue_id: venueId }),
      });
      // Parse JSON BEFORE checking !res.ok so 429 rate-limit / 401 errors show verbatim
      const json = await readJson(res);
      if (!res.ok) {
        const msg = extractErrorMessage(json, res.status === 429 ? 'Too Many Attempts. Please Wait And Try Again.' : `PIN Verification Failed (${res.status})`);
        setPinError(msg);
        setToast({ type: 'error', text: msg });
        setPin('');
        return;
      }

      const verifyPayload = apiData(json);
      const pinStaff = asObject(verifyPayload.staff);
      if (!json?.success || !verifyPayload.valid || !pinStaff.id) {
        const msg = extractErrorMessage(json, 'Invalid PIN. Please Try Again.');
        setPinError(msg);
        setToast({ type: 'error', text: msg });
        setPin('');
        return;
      }

      // CD-P0-5: Reject Dealer, Brush, Cashier, Floor, Security, Dualrate PINs!
      const pinRole = String(pinStaff.role || '').toLowerCase();
      if (!['owner', 'manager'].includes(pinRole)) {
        const msg = 'Owner Or Manager PIN Required To Close The Day';
        setPinError(msg);
        setToast({ type: 'error', text: msg });
        setPin('');
        return;
      }

      // Daily Lock: Amending an already-closed day requires an Owner PIN
      if (todayClose && pinRole !== 'owner') {
        const msg = 'Business Day Already Closed. Owner PIN Required To Amend.';
        setPinError(msg);
        setToast({ type: 'error', text: msg });
        setPin('');
        return;
      }

      const mergedTotals = {
        ...dayStats,
        total_buy_ins: cageStats.total_buy_ins || 0,
        total_cash_outs: cageStats.total_cash_outs || 0,
        net_drop: cageStats.net_drop || 0,
        void_count: cageStats.void_count || 0,
        void_total: cageStats.void_total || 0,
        expected_cash_drawer: expectedDrawer,
        ...(hasActualCash ? { actual_cash_count: parsedActualCash, cash_variance: cashVariance } : {}),
      };

      const saveRes = await commanderFetch('/api/commander/close-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          closed_by_name: pinStaff.display_name || pinStaff.name || null,
          // The signed session the PIN check returned, so the route records the
          // person who was verified instead of a name typed into the request.
          override_staff_session: pinStaff && pinStaff.sig ? pinStaff : undefined,
          closed_by_role: pinRole,
          override_owner_pin: todayClose ? pin : undefined,
          shift_notes: notes.trim() || null,
          starting_bank: parsedStartingBank,
          counted_cash: hasActualCash ? parsedActualCash : null,
          variance_reason: varianceReason.trim() || null,
          actual_cash_count: hasActualCash ? parsedActualCash : null,
          cash_variance: cashVariance,
          report_snapshot: {
            day_stats: dayStats,
            cage: cageStats,
            open_tables: openTables.length,
            active_sessions: activeSessions.length,
            waitlist: waitlistCount,
            active_tournaments: activeTournaments.length,
            clocked_in_staff: clockedInStaff.length,
            open_floor_calls: openFloorCalls.length,
            pending_handoffs: pendingHandoffs.length,
            blind_count_mode: blindMode,
            blind_cosign_by: blindManagerCoSign?.name || null,
          },
          totals: mergedTotals,
        }),
      });
      const saveJson = await readJson(saveRes);
      if (apiFailed(saveRes, saveJson)) {
        const msg = extractErrorMessage(saveJson, `Could Not Save Day Close (${saveRes.status})`);
        setPinError(msg);
        setToast({ type: 'error', text: msg });
        setPin('');
        // The server found live room activity this screen had not seen yet:
        // reload it, and the checklist takes over from there.
        if (saveJson?.error?.code === 'ROOM_NOT_CLEAR') fetchStatus();
        return;
      }

      const savedClose = asObject(apiData(saveJson).close);
      if (savedClose.id || savedClose.close_date) {
        setLastClose(savedClose);
      }
      setRoomOpen(false);
      setPin('');
      setStep(4);
      broadcastChange('settings');
      broadcastChange('tables');
      broadcastChange('games');
      broadcastChange('waitlist');
      busEmit.sessionEnd('commander-close-day');
      busEmit.celebration('confetti');
      fetchStatus();
    } catch (err) {
      console.warn('[CloseDay] Submit close error:', err);
      setToast({ type: 'error', text: 'Could Not Save The Day Close. Please Check Your Connection And Try Again.' });
    } finally {
      setVerifying(false);
    }
  }, [
    loadError, loading, pin, verifying, venueId, todayClose, dayStats, cageStats, expectedDrawer,
    parsedStartingBank, varianceThreshold, varianceReason,
    hasActualCash, parsedActualCash, cashVariance, notes, openTables.length,
    activeSessions.length, waitlistCount, activeTournaments.length,
    clockedInStaff.length, openFloorCalls.length, pendingHandoffs.length,
    blindMode, blindManagerCoSign, fetchStatus
  ]);

  const handleSubmitAdjustment = async (e) => {
    e.preventDefault();
    if (!venueId || savingAdjustment) return;
    setAdjustmentError('');
    const trimmedReason = adjReason.trim();
    const delta = Number(adjDelta);
    if (!adjCloseDate) {
      setAdjustmentError('Select A Closed Business Date');
      return;
    }
    if (!Number.isFinite(delta) || delta === 0) {
      setAdjustmentError('Enter A Non-Zero Dollar Delta');
      return;
    }
    if (trimmedReason.length < 10) {
      setAdjustmentError('Adjusting Entry Reason Must Be At Least 10 Characters');
      return;
    }
    setSavingAdjustment(true);
    try {
      const res = await commanderFetch('/api/commander/close-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'record_adjustment',
          close_date: adjCloseDate,
          category: adjCategory,
          amount_delta: delta,
          reason: trimmedReason,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setAdjustmentError(extractErrorMessage(json, 'Could Not Record Adjusting Entry'));
        return;
      }
      setAdjDelta('');
      setAdjReason('');
      setShowAdjustmentPanel(false);
      setToast({ type: 'success', text: `Manager Adjusting Entry Recorded For ${adjCloseDate}` });
      await fetchStatus();
    } catch {
      setAdjustmentError('Connection Error. Please Try Again.');
    } finally {
      setSavingAdjustment(false);
    }
  };

  // A table opened, a player checked in or a name joined the list after the
  // checklist passed: sign-off returns to the checklist instead of closing over it.
  useEffect(() => {
    if ((step === 2 || step === 3) && !loading && !loadError && !allClear) {
      setStep(1);
      setPin('');
      setToast({ type: 'error', text: 'Room Activity Changed. Recheck Readiness Before Closing.' });
    }
  }, [step, loading, loadError, allClear]);

  // Physical keyboard support for Step 3 PIN Entry
  useEffect(() => {
    if (step !== 3) return undefined;
    const onKeyDown = (e) => {
      if (showReopenModal) return;
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        setPinError('');
        setPin((prev) => (prev.length < 4 ? prev + e.key : prev));
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setPinError('');
        setPin((prev) => prev.slice(0, -1));
      } else if (e.key === 'Enter' && pin.length === 4 && !verifying && !(checklistBlocking > 0)) {
        e.preventDefault();
        submitClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [step, pin, verifying, checklistBlocking, showReopenModal, submitClose]);

  const printZReport = (record = null) => {
    const srcTotals = record ? asObject(record.totals) : {
      ...dayStats,
      ...cageStats,
      actual_cash_count: hasActualCash ? parsedActualCash : null,
      cash_variance: cashVariance,
    };
    const srcPromo = record
      ? asObject(srcTotals.promotions_tie_out ?? asObject(record.report_snapshot).promotions_tie_out)
      : asObject(promotionsTieOut);
    const hasPromoTieOut = Object.keys(srcPromo).length > 0;
    const promoDropsPrint = asNumber(srcPromo.jackpot_drops_total, 0);
    const promoPayoutsPrint = asNumber(srcPromo.total_promo_payouts ?? srcTotals.total_promo_payouts, 0);
    const promoCageTieOutVar = asNumber(srcPromo.cage_tie_out_variance, 0);
    const reportDate = record?.close_date
      ? formatDateKey(record.close_date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
      : (todayKey ? formatDateKey(todayKey, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : formatClientDate(now, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }));
    const closedBy = record?.closed_by_name || lastClose?.closed_by_name || staff?.display_name || staff?.name || 'Manager';
    const shiftNotes = record ? (record.shift_notes || '') : notes;
    const venueTitle = staff?.venue_name || 'Club Commander Poker Room';
    const varianceVal = srcTotals.cash_variance !== undefined && srcTotals.cash_variance !== null
      ? Number(srcTotals.cash_variance)
      : null;

    const html = `<!DOCTYPE html>
<html>
<head>
  <title>End Of Day Z-Report - ${escapeHtml(reportDate)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #111; max-width: 720px; margin: 24px auto; padding: 0 16px; }
    h1 { font-size: 22px; margin: 0 0 4px; }
    .meta { color: #444; font-size: 13px; margin-bottom: 18px; border-bottom: 2px solid #111; padding-bottom: 10px; }
    h2 { font-size: 14px; text-transform: uppercase; letter-spacing: 0.06em; border-bottom: 1px solid #ccc; padding-bottom: 4px; margin: 18px 0 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    td { padding: 6px 4px; border-bottom: 1px solid #eee; }
    td.val { text-align: right; font-weight: 600; }
    .total td { border-top: 2px solid #111; border-bottom: 2px solid #111; font-weight: 700; font-size: 14px; }
    .notes { background: #f5f5f5; padding: 10px; border-radius: 6px; font-size: 13px; white-space: pre-wrap; }
    .sig { margin-top: 32px; display: flex; justify-content: space-between; font-size: 13px; }
    .sig-line { border-top: 1px solid #111; width: 44%; padding-top: 6px; }
    @media print { body { margin: 0; } }
  </style>
</head>
<body>
  <h1>End Of Day Z-Report</h1>
  <div class="meta">
    <div><strong>Venue:</strong> ${escapeHtml(venueTitle)}</div>
    <div><strong>Business Date:</strong> ${escapeHtml(reportDate)}</div>
    <div><strong>Signed By:</strong> ${escapeHtml(closedBy)}</div>
    <div><strong>Printed:</strong> ${escapeHtml(new Date().toLocaleString())}</div>
  </div>
  <h2>Cage &amp; Cash Reconciliation</h2>
  <table>
    <tr><td>Total Buy-Ins &amp; Sales (${escapeHtml(srcTotals.buy_in_count ?? 0)})</td><td class="val">${escapeHtml(formatMoney(srcTotals.total_buy_ins ?? 0))}</td></tr>
    <tr><td>Total Cash-Outs (${escapeHtml(srcTotals.cash_out_count ?? 0)})</td><td class="val">${escapeHtml(formatMoney(srcTotals.total_cash_outs ?? 0))}</td></tr>
    <tr><td>Net Cage Drop</td><td class="val">${escapeHtml(formatMoney(srcTotals.net_drop ?? 0))}</td></tr>
    <tr><td>Voided Transactions (${escapeHtml(srcTotals.void_count ?? 0)})</td><td class="val">${escapeHtml(formatMoney(srcTotals.void_total ?? 0))}</td></tr>
    <tr><td>Expected Cash Drawer</td><td class="val">${escapeHtml(formatMoney(srcTotals.expected_cash_drawer ?? 0))}</td></tr>
    <tr><td>Actual Cash Count</td><td class="val">${srcTotals.actual_cash_count != null ? escapeHtml(formatMoney(srcTotals.actual_cash_count)) : 'Not Entered'}</td></tr>
    <tr class="total"><td>Cash Over / Short Variance</td><td class="val">${varianceVal !== null ? escapeHtml(`${varianceVal > 0 ? '+' : ''}${formatMoney(varianceVal)}`) : 'Not Entered'}</td></tr>
  </table>
  <h2>Revenue &amp; Room Activity</h2>
  <table>
    <tr><td>Time Billing Revenue</td><td class="val">${escapeHtml(formatMoney(srcTotals.time_revenue ?? 0))}</td></tr>
    <tr><td>Tournament Fees</td><td class="val">${escapeHtml(formatMoney(srcTotals.tournament_revenue ?? 0))}</td></tr>
    <tr><td>Comps Awarded</td><td class="val">${escapeHtml(formatMoney(srcTotals.comps_awarded ?? 0))}</td></tr>
    <tr><td>Total Sessions</td><td class="val">${escapeHtml(srcTotals.total_sessions ?? 0)}</td></tr>
    <tr><td>Unique Players</td><td class="val">${escapeHtml(srcTotals.unique_players ?? 0)}</td></tr>
    <tr><td>Player Hours</td><td class="val">${escapeHtml(srcTotals.total_hours ?? 0)}h</td></tr>
    <tr><td>Peak Tables</td><td class="val">${escapeHtml(srcTotals.peak_tables ?? 0)}</td></tr>
  </table>
  ${hasPromoTieOut ? `<h2>Promotions &amp; Jackpot Tie-Out</h2>
  <table>
    <tr><td>Jackpot Drops</td><td class="val">${escapeHtml(formatMoney(promoDropsPrint))}</td></tr>
    <tr><td>Total Promotion Payouts</td><td class="val">${escapeHtml(formatMoney(promoPayoutsPrint))}</td></tr>
    <tr><td>Cage Promo Payouts</td><td class="val">${escapeHtml(formatMoney(asNumber(srcPromo.cage_promo_payouts_total, 0)))}</td></tr>
    <tr class="total"><td>Cage Tie-Out Variance</td><td class="val">${escapeHtml(`${promoCageTieOutVar > 0 ? '+' : ''}${formatMoney(promoCageTieOutVar)}`)}</td></tr>
  </table>` : ''}
  ${shiftNotes ? `<h2>Shift Notes</h2><div class="notes">${escapeHtml(shiftNotes)}</div>` : ''}
  <div class="sig">
    <div class="sig-line">Manager Signature: ${escapeHtml(closedBy)}</div>
    <div class="sig-line">Date / Time</div>
  </div>
</body>
</html>`;

    const win = window.open('', '_blank', 'width=820,height=900');
    if (!win) {
      setToast({ type: 'error', text: 'Pop-Up Blocked. Allow Pop-Ups To Print Z-Report.' });
      return;
    }
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  };

  const buildCurrentAccountingSummary = (record = null) => buildCloseDayAccountingSummary({
    record,
    todayKey,
    venueName: staff?.venue_name || 'Poker Room',
    dayStats,
    cageStats: { ...cageStats, buy_ins_only: cageStats.buy_ins_only },
    promotionsTieOut,
    adjustmentsNetDelta,
    hasActualCash,
    cashVariance,
    openTablesCount: openTables.length,
  });

  const handleDownloadQuickBooks = (record = null) => {
    const summary = buildCurrentAccountingSummary(record);
    const csv = buildQuickBooksJournalCsv(summary, { venueName: summary.venue_name });
    triggerTextDownload(`quickbooks-journal-${summary.date}.csv`, csv, 'text/csv;charset=utf-8;');
    setToast({ type: 'success', text: 'QuickBooks CSV Downloaded' });
  };

  const handleDownloadXero = (record = null) => {
    const summary = buildCurrentAccountingSummary(record);
    const csv = buildXeroJournalCsv(summary, { venueName: summary.venue_name });
    triggerTextDownload(`xero-journal-${summary.date}.csv`, csv, 'text/csv;charset=utf-8;');
    setToast({ type: 'success', text: 'Xero CSV Downloaded' });
  };

  const handleSendOwnerDigest = async (record = null) => {
    if (!venueId || sendingDigest) return;
    setSendingDigest(true);
    try {
      const summary = buildCurrentAccountingSummary(record);
      const recipients = digestPhone.trim()
        ? digestPhone.split(/[,;]+/).map((p) => p.trim()).filter(Boolean)
        : [];
      const res = await commanderFetch('/api/commander/notifications/eod-digest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          date: summary.date,
          recipients,
          summary,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorMessage(json, 'Could Not Send Owner EOD Digest') });
        return;
      }
      const payload = apiData(json);
      if (typeof payload.digest_text === 'string' && payload.digest_text.trim()) {
        setDigestPreview(payload.digest_text.trim());
      }
      const sentCount = asNumber(payload.sent_count, 0);
      const emailCount = asNumber(payload.email_count, 0);
      setToast({
        type: 'success',
        text: emailCount > 0 && sentCount > 0
          ? `Owner EOD Digest Sent By Text (${sentCount}) And Email (${emailCount})`
          : emailCount > 0
            ? `Owner EOD Digest Emailed To ${emailCount} Owner${emailCount === 1 ? '' : 's'}`
            : payload.channel === 'sms' && sentCount > 0
              ? `Owner EOD Digest Sent Via SMS (${sentCount})`
              : 'Owner EOD Digest Logged And Ready',
      });
    } catch (err) {
      console.warn('[CloseDay] Owner EOD digest error:', err);
      setToast({ type: 'error', text: 'Failed To Send Owner EOD Digest. Please Try Again.' });
    } finally {
      setSendingDigest(false);
    }
  };

  if (!staff || loading) {
    return (
      <CommanderLayout title="Close Day" backHref="/commander/dashboard">
        <SEOHead
          title="Commander - Close Day"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />
        <div className="min-h-screen bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Close Day" backHref="/commander/dashboard">
      <SEOHead
        title="Commander - Close Day"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Close Day"
          summary="Complete End-Of-Day Readiness Checks, Reconcile Cage Z-Report Cash Variance, And Lock The Business Day With A Manager PIN."
          steps={CLOSE_DAY_STEPS}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-2"
        >
          <div className="flex items-center gap-3">
            <span className="text-xs text-[#BDD0E2] font-medium hidden sm:inline">
              {todayKey ? formatDateKey(todayKey, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : formatClientDate(now, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
            </span>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => setShowVaultMarkersDrawer(true)}
              className="min-h-[44px] px-3 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5"
            >
              <Vault className="w-3.5 h-3.5" aria-hidden="true" /> Vault &amp; Markers
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => fetchStatus()}
              disabled={refreshing}
              aria-label="Refresh Room Status"
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </SatinButton>
            {/* The progress marker used to be four bare dots, three of them the
                colour of the bar: it read as one stray blue dot. */}
            <div className="flex items-center gap-2" role="group" aria-label={`Step ${step} Of 4: ${CLOSE_STEP_NAMES[step - 1]}`} data-close-day-progress>
              <span className="text-xs font-semibold text-[#F2F7FF] whitespace-nowrap">
                Step {step} Of 4<span className="hidden sm:inline text-[#BDD0E2]"> · {CLOSE_STEP_NAMES[step - 1]}</span>
              </span>
              <span className="flex gap-1" aria-hidden="true">
                {[1, 2, 3, 4].map((n) => (
                  <span
                    key={n}
                    className={`h-2 w-5 rounded-full border ${n <= step ? 'bg-[#1054AE] border-[#1054AE]' : 'bg-[#040D18] border-[#5A7590]'}`}
                  />
                ))}
              </span>
            </div>
          </div>
        </PageBar>

        <main className="p-4 max-w-2xl mx-auto space-y-4">
          {loadError && (
            <LoadError message={loadError} onRetry={() => fetchStatus()} />
          )}

          {/* Daily Lock Banner (CD-P1-4 + Item #8 Immutable Period Lock & Adjusting Entries) */}
          {!loadError && !roomOpen && (isDayLocked || periodLock?.locked) && step !== 4 && (
            <div className="bg-[#0A1829] border-2 border-[#1054AE]/50 rounded-xl p-4 space-y-3" data-period-locked="true">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-[#1054AE]/15 flex items-center justify-center flex-shrink-0">
                    <Lock className="w-5 h-5 text-[#F2F7FF]" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-[#F2F7FF]">Business Day Locked</p>
                    <p className="text-xs text-[#BDD0E2] mt-0.5">
                      Closed By {todayClose?.closed_by_name || periodLock?.closed_by_name || 'Manager'} • Immutable Accounting Period Lock Active
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (showAdjustmentPanel) {
                        setShowAdjustmentPanel(false);
                      } else {
                        openAdjustmentForm(adjCloseDate || todayClose?.close_date || periodLock?.close_date || '');
                      }
                    }}
                    className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <FileText className="w-3.5 h-3.5" /> Record Adjusting Entry
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => printZReport(todayClose)}
                    className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print Z-Report
                  </SatinButton>
                  <SatinButton
                    variant="primary"
                    size="sm"
                    onClick={() => { setReopenPin(''); setReopenError(''); setShowReopenModal(true); }}
                    className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Unlock className="w-3.5 h-3.5" /> Reopen Room
                  </SatinButton>
                </div>
              </div>
              {Array.isArray(todayClose?.totals?.adjustments) && todayClose.totals.adjustments.length > 0 && (
                <div className="border-t border-[#445E77]/60 pt-2.5 space-y-1.5">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                    Recorded Adjusting Entries ({todayClose.totals.adjustments.length})
                  </p>
                  {todayClose.totals.adjustments.map((adj) => (
                    <div key={adj.id} className="flex items-center justify-between gap-2 text-xs bg-[#040D18] border border-[#2A4560] rounded-lg px-3 py-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-white capitalize">{String(adj.category || 'other').replace(/_/g, ' ')}</p>
                        <p className="text-[#BDD0E2] truncate">{adj.reason}</p>
                        <p className="text-[#93A9C0]">By {adj.recorded_by_name || 'Manager'}</p>
                      </div>
                      <span className={`font-bold shrink-0 ${Number(adj.amount_delta) >= 0 ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                        {Number(adj.amount_delta) > 0 ? '+' : ''}{formatMoney(adj.amount_delta)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Inline Manager Adjusting Entry Form (Item #8 — Append-Only Over Locked Close) */}
          {!loadError && showAdjustmentPanel && closeHistory.length > 0 && (
            <form
              ref={adjustmentFormRef}
              onSubmit={handleSubmitAdjustment}
              className="bg-[#0A1829] border border-[#1054AE]/50 rounded-xl p-4 space-y-3"
              data-adjusting-entry-form="true"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white uppercase tracking-wider">Manager Adjusting Entry</h3>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowAdjustmentPanel(false)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Cancel
                </SatinButton>
              </div>
              <p className="text-xs text-[#BDD0E2]">
                Closed Accounting Periods Are Immutable. Adjustments Are Appended To The Audit Trail Without Altering Historical Transactions.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="text-xs text-[#BDD0E2] space-y-1">
                  <span className="font-semibold">Closed Business Date</span>
                  <select
                    value={adjCloseDate}
                    onChange={(e) => setAdjCloseDate(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white"
                  >
                    {closeHistory.map((c) => (
                      <option key={c.id || c.close_date} value={c.close_date}>{c.close_date}</option>
                    ))}
                  </select>
                </label>
                <label className="text-xs text-[#BDD0E2] space-y-1">
                  <span className="font-semibold">Category</span>
                  <select
                    value={adjCategory}
                    onChange={(e) => setAdjCategory(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white"
                  >
                    {ADJUSTMENT_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs text-[#BDD0E2] space-y-1">
                  <span className="font-semibold">Dollar Delta (+/-)</span>
                  <input
                    ref={adjDeltaInputRef}
                    type="number"
                    step="0.01"
                    value={adjDelta}
                    onChange={(e) => setAdjDelta(e.target.value)}
                    placeholder="-25.00 Or 50.00"
                    className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0]"
                  />
                </label>
              </div>
              <label className="block text-xs text-[#BDD0E2] space-y-1">
                <span className="font-semibold">Audit Reason (Minimum 10 Characters)</span>
                <textarea
                  rows={2}
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder="Describe Why This Locked Accounting Period Requires An Adjustment..."
                  className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0]"
                />
              </label>
              {adjustmentError && (
                <p role="alert" className="text-xs font-semibold text-[#EF4444]">{adjustmentError}</p>
              )}
              <div className="flex justify-end gap-2">
                <SatinButton
                  type="submit"
                  variant="primary"
                  disabled={savingAdjustment}
                  className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  {savingAdjustment && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Post Adjusting Entry
                </SatinButton>
              </div>
            </form>
          )}

          {restoreOffer && (
            <div className="cmd-panel p-4 flex flex-col sm:flex-row sm:items-center gap-3 border border-[#1054AE]/50" role="alert">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-white">Closed By Mistake? Put The Room Back</p>
                <p className="text-xs text-[#BDD0E2]">
                  {`${restoreOffer.games} Games, ${restoreOffer.players} Players And ${restoreOffer.waitlist} On The Waitlist Were Cleared. Time-Billing Sessions Are Not Restored And Are Started Again At The Table.`}
                </p>
              </div>
              <div className="flex gap-2 shrink-0">
                <SatinButton variant="secondary" onClick={() => setRestoreOffer(null)} disabled={restoring} className="min-h-[44px] px-4 text-sm font-bold">Not Now</SatinButton>
                <SatinButton variant="primary" onClick={handleRestoreRoom} disabled={restoring} className="min-h-[44px] px-4 text-sm font-bold">
                  {restoring ? 'Restoring...' : 'Restore The Room'}
                </SatinButton>
              </div>
            </div>
          )}

          {/* STEP 1: Expanded Room Readiness Checklist */}
          {!loadError && step === 1 && (
            <div className="space-y-4" data-tour="cd-checklist">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-bold text-white">Room Readiness Check</h2>
                <span className={`text-xs font-bold px-2.5 py-1 rounded-full border ${roomOpen ? 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40' : 'bg-[#132A42] text-[#BDD0E2] border-[#445E77]'}`}>
                  {roomOpen ? 'Room Open' : 'Room Closed'}
                </span>
              </div>

              {/* Hard Blockers */}
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">Required Before Close</p>
                <CheckItem
                  label="All Tables Closed"
                  detail={openTables.length === 0 ? 'All Tables Are Available Or Inactive' : `${openTables.length} Table(s) Still Open (${openTables.slice(0, 5).map((t) => `T${t.table_number}`).join(', ')})`}
                  ok={openTables.length === 0}
                />
                <CheckItem
                  label="All Players Checked Out"
                  detail={activeSessions.length === 0 ? 'No Active Or Paused Sessions' : `${activeSessions.length} Active Time Session(s) Remaining`}
                  ok={activeSessions.length === 0}
                />
                <CheckItem
                  label="Waitlist Cleared"
                  detail={waitlistCount === 0 ? 'No Waiting Or Called Players' : `${waitlistCount} Player(s) Waiting Or Called`}
                  ok={waitlistCount === 0}
                />
              </div>

              {!allClear && (
                <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-4">
                  <div className="flex items-center gap-2 mb-2">
                    <AlertTriangle className="w-5 h-5 text-[#F2F7FF]" />
                    <p className="text-sm font-semibold text-[#F2F7FF]">Items Need Attention</p>
                  </div>
                  <p className="text-xs text-[#BDD0E2] mb-3">
                    Force Close All Atomically Ends Active Games, Releases Tables To Available, Stops Time Sessions, Clears Waiting &amp; Called Waitlist Entries, And Marks The Room Closed.
                  </p>
                  <SatinButton
                    variant="primary"
                    onClick={forceCloseAll}
                    disabled={closing}
                    className="w-full min-h-[48px] py-3 text-sm font-semibold flex items-center justify-center gap-2"
                  >
                    {closing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
                    Force Close All
                  </SatinButton>
                </div>
              )}

              {/* Operational Readiness Checks (CD-P1-2) */}
              <div className="space-y-2 pt-2">
                <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">Operational Readiness</p>

                <AdvisoryItem
                  icon={Trophy}
                  label="Active Tournaments"
                  detail={activeTournaments.length === 0
                    ? 'No Open Or Running Tournaments'
                    : `${activeTournaments.length} Not Finished: ${activeTournaments.slice(0, 3).map((t) => `${t.name} (${TOURNAMENT_STATE[t.status] || 'Open'})`).join(', ')}`}
                  ok={activeTournaments.length === 0}
                  actionLabel={activeTournaments.length > 0 ? 'Manage' : null}
                  onAction={() => router.push('/commander/tournament-controls')}
                />

                <AdvisoryItem
                  icon={Users}
                  label="Staff Clocked In"
                  detail={clockedInStaff.length === 0
                    ? 'All Staff Clocked Out'
                    : `${clockedInStaff.length} On Shift: ${clockedInStaff.slice(0, 3).map((s) => s.staff_name).join(', ')}`}
                  ok={clockedInStaff.length === 0}
                  actionLabel={clockedInStaff.length > 0 ? (clockingOutStaff ? 'Clocking Out...' : 'Clock Out All') : null}
                  actionDisabled={clockingOutStaff}
                  onAction={handleClockOutRemainingStaff}
                />

                <AdvisoryItem
                  icon={Bell}
                  label="Open Floor Calls"
                  detail={openFloorCalls.length === 0
                    ? 'No Pending Floor Calls'
                    : `${openFloorCalls.length} Active Floor Call(s)`}
                  ok={openFloorCalls.length === 0}
                  actionLabel={openFloorCalls.length > 0 ? 'View Calls' : null}
                  onAction={() => router.push('/commander/floor-calls')}
                />

                <AdvisoryItem
                  icon={ArrowRightLeft}
                  label="Pending Shift Handoffs"
                  detail={pendingHandoffs.length === 0
                    ? 'All Shift Handoffs Acknowledged'
                    : `${pendingHandoffs.length} Unacknowledged Handoff(s)`}
                  ok={pendingHandoffs.length === 0}
                  actionLabel={pendingHandoffs.length > 0 ? 'Review' : null}
                  onAction={() => router.push('/commander/shift-handoff')}
                />

                {/* Title 31: a CTR due blocks nothing, but it is listed here. */}
                {venueId && currencyRefresh > 0 && (
                  <CurrencyReportsPanel venueId={venueId} variant="checklist" refreshKey={currencyRefresh} />
                )}
              </div>

              <SatinButton
                variant="primary"
                size="lg"
                onClick={() => setStep(2)}
                disabled={!allClear}
                className="w-full min-h-[52px] py-4 text-base font-semibold flex items-center justify-center gap-2"
              >
                Next: Z-Report &amp; Reconciliation <ChevronRight className="w-5 h-5" />
              </SatinButton>
            </div>
          )}

          {/* STEP 2: Full Z-Report & Cage Variance Reconciliation (CD-P1-1) */}
          {!loadError && step === 2 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setStep(1)}
                  className="min-h-[44px] flex items-center gap-1.5 text-sm font-medium"
                >
                  <ChevronLeft className="w-4 h-4" /> Back To Checklist
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => printZReport()}
                  className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" /> Print Draft Z-Report
                </SatinButton>
              </div>

              <h2 className="text-xl font-bold text-white">End-Of-Day Z-Report</h2>

              {lastClose && (
                <p className="text-xs text-[#BDD0E2]">
                  Last Closed {lastClose.close_date ? formatDateKey(lastClose.close_date) : ''}
                  {lastClose.closed_by_name ? ` By ${lastClose.closed_by_name}` : ''}.
                  {todayClose ? ' Owner PIN Required To Amend Today.' : ''}
                </p>
              )}

              {/* Cage Reconciliation Card */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <DollarSign className="w-5 h-5 text-[#F2F7FF]" />
                    <h3 className="text-sm font-bold text-white uppercase tracking-wider">Cage Summary &amp; Cash Drop</h3>
                  </div>
                  <SatinChip
                    selected={blindMode}
                    onClick={handleToggleBlindMode}
                    aria-pressed={blindMode}
                    className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    {blindMode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    Blind Count Mode
                  </SatinChip>
                </div>

                {(!blindMode || blindSubmitted) ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <StatCard label={`Buy-Ins & Sales (${cageStats.buy_in_count || 0})`} value={formatMoney(cageStats.total_buy_ins)} color="#1054AE" />
                    <StatCard label={`Cash-Outs (${cageStats.cash_out_count || 0})`} value={formatMoney(cageStats.total_cash_outs)} color="#EF4444" />
                    <StatCard label="Net Cage Drop" value={formatMoney(cageStats.net_drop)} color="#1054AE" />
                    <StatCard label={`Voids (${cageStats.void_count || 0})`} value={formatMoney(cageStats.void_total)} color="#9FB3C8" />
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-[#040D18] border border-[#1054AE]/40 flex items-center gap-2.5">
                    <EyeOff className="w-4 h-4 text-[#F2F7FF] shrink-0" />
                    <p className="text-xs text-[#BDD0E2]">
                      Blind Count Mode Active: System Expected Cage Balance Is Hidden Until Physical Count Is Submitted.
                    </p>
                  </div>
                )}

                {!blindMode ? (
                  <div className="bg-[#040D18] border border-[#2A4560] rounded-xl p-3.5 space-y-3">
                    <div className="space-y-1 text-xs text-[#BDD0E2]">
                      <div className="flex items-center justify-between">
                        <span>Opening Bank{cageStats.opening_bank_recorded ? '' : ' (Not Recorded At Open Day)'}</span>
                        <span className="text-[#F2F7FF]">{formatMoney(cageStats.opening_bank)}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>Cash In</span>
                        <span className="text-[#F2F7FF]">{formatMoney(cageStats.cash_in)}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>Cash Paid Out</span>
                        <span className="text-[#F2F7FF]">{formatMoney(-(cageStats.cash_out_cash || 0))}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>{`Promotion Payouts (${cageStats.promo_payout_count || 0})`}</span>
                        <span className="text-[#F2F7FF]">{formatMoney(-(cageStats.total_promo_payouts || 0))}</span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-[#BDD0E2] font-medium">Expected Cash Drawer (Bank + Cash In - Cash Out - Payouts)</span>
                      <span className="text-white font-bold">{formatMoney(expectedDrawer)}</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="starting-bank-input" className="block text-xs text-[#BDD0E2] font-semibold uppercase tracking-wider mb-1.5">
                          Starting Cage Bank ($)
                        </label>
                        <input
                          id="starting-bank-input"
                          type="number"
                          step="0.01"
                          min="0"
                          value={startingBankInput}
                          onChange={(e) => setStartingBankInput(e.target.value)}
                          placeholder="0.00"
                          className="w-full min-h-[44px] px-3.5 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                      <div>
                        <label htmlFor="actual-cash-count" className="block text-xs text-[#BDD0E2] font-semibold uppercase tracking-wider mb-1.5">
                          Actual Cash Drawer Count ($)
                        </label>
                        <input
                          id="actual-cash-count"
                          type="number"
                          step="0.01"
                          min="0"
                          value={actualCashCount}
                          onChange={(e) => setActualCashCount(e.target.value)}
                          placeholder="Enter Physical Cash Count..."
                          className="w-full min-h-[44px] px-3.5 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                    </div>

                    {hasActualCash && (
                      <div className="space-y-2.5">
                        <div className={`flex items-center justify-between px-3 py-2 rounded-lg border text-sm font-bold ${
                          cashVariance === 0
                            ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                            : cashVariance > 0
                              ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                              : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                        }`}>
                          <span>
                            {cashVariance === 0 ? 'Drawer Balanced' : cashVariance > 0 ? 'Cash Over' : 'Cash Short'}
                          </span>
                          <span>
                            {cashVariance > 0 ? '+' : ''}{formatMoney(cashVariance)}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                ) : !blindSubmitted ? (
                  <div className="bg-[#040D18] border border-[#1054AE]/40 rounded-xl p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                          Physical Bill &amp; Chip Denomination Count
                        </p>
                        <p className="text-lg font-black text-white mt-0.5">
                          {formatMoney(blindPhysicalTotal > 0 ? blindPhysicalTotal : (hasActualCash ? parsedActualCash : 0))}
                        </p>
                      </div>
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={handleResetBlindCount}
                        className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Reset Count
                      </SatinButton>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="p-2.5 rounded-xl bg-[#0A1829] border border-[#2A4560] space-y-1.5">
                        <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">Cash Bills</p>
                        {BILL_DENOMINATIONS.map((d) => {
                          const qty = Number(blindDenomCounts[d.key]) || 0;
                          return (
                            <div key={d.key} className="flex items-center justify-between gap-1.5">
                              <span className="text-xs font-semibold text-[#F2F7FF] w-16">{d.label}</span>
                              <div className="flex items-center gap-1">
                                <SatinButton
                                  variant="secondary"
                                  size="sm"
                                  aria-label={`Decrease ${d.label}`}
                                  onClick={() => adjustBlindDenom(d.key, -1)}
                                  className="min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] p-0 flex items-center justify-center"
                                >
                                  <Minus className="w-3 h-3" />
                                </SatinButton>
                                <input
                                  type="number"
                                  min="0"
                                  aria-label={`${d.label} Count`}
                                  value={qty === 0 ? '' : qty}
                                  placeholder="0"
                                  onChange={(e) => setBlindDenomExact(d.key, e.target.value)}
                                  className="w-16 bg-[#132A42] border border-[#445E77] rounded px-1.5 py-1 text-center text-xs font-bold text-white outline-none focus:border-[#1054AE]"
                                />
                                <SatinButton
                                  variant="secondary"
                                  size="sm"
                                  aria-label={`Increase ${d.label}`}
                                  onClick={() => adjustBlindDenom(d.key, 1)}
                                  className="min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] p-0 flex items-center justify-center"
                                >
                                  <Plus className="w-3 h-3" />
                                </SatinButton>
                              </div>
                              <span className="text-xs font-bold text-[#F2F7FF] w-16 text-right">
                                {formatMoney(qty * d.value)}
                              </span>
                            </div>
                          );
                        })}
                      </div>

                      <div className="p-2.5 rounded-xl bg-[#0A1829] border border-[#2A4560] space-y-1.5">
                        <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">Poker Chips</p>
                        {CHIP_DENOMINATIONS.map((d) => {
                          const qty = Number(blindDenomCounts[d.key]) || 0;
                          return (
                            <div key={d.key} className="flex items-center justify-between gap-1.5">
                              <span className="text-xs font-semibold text-[#F2F7FF] w-20">{d.label}</span>
                              <div className="flex items-center gap-1">
                                <SatinButton
                                  variant="secondary"
                                  size="sm"
                                  aria-label={`Decrease ${d.label}`}
                                  onClick={() => adjustBlindDenom(d.key, -1)}
                                  className="min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] p-0 flex items-center justify-center"
                                >
                                  <Minus className="w-3 h-3" />
                                </SatinButton>
                                <input
                                  type="number"
                                  min="0"
                                  aria-label={`${d.label} Count`}
                                  value={qty === 0 ? '' : qty}
                                  placeholder="0"
                                  onChange={(e) => setBlindDenomExact(d.key, e.target.value)}
                                  className="w-16 bg-[#132A42] border border-[#445E77] rounded px-1.5 py-1 text-center text-xs font-bold text-white outline-none focus:border-[#1054AE]"
                                />
                                <SatinButton
                                  variant="secondary"
                                  size="sm"
                                  aria-label={`Increase ${d.label}`}
                                  onClick={() => adjustBlindDenom(d.key, 1)}
                                  className="min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] p-0 flex items-center justify-center"
                                >
                                  <Plus className="w-3 h-3" />
                                </SatinButton>
                              </div>
                              <span className="text-xs font-bold text-[#F2F7FF] w-16 text-right">
                                {formatMoney(qty * d.value)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <SatinButton
                      variant="primary"
                      onClick={handleSubmitBlindCount}
                      className="w-full min-h-[48px] py-3 text-sm font-bold flex items-center justify-center gap-2"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      Submit Blind Count
                    </SatinButton>
                  </div>
                ) : (
                  <div className="bg-[#040D18] border border-[#1054AE]/50 rounded-xl p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                        Blind Count Reveal: Expected Vs Physical
                      </span>
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={handleResetBlindCount}
                        className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" /> Recount
                      </SatinButton>
                    </div>

                    <div className="grid grid-cols-3 gap-2.5">
                      <StatCard label="Expected Balance" value={formatMoney(blindResult?.expectedTotal ?? 0)} color="#F2F7FF" />
                      <StatCard label="Physical Count" value={formatMoney(blindResult?.physicalTotal ?? 0)} color="#1054AE" />
                      <StatCard
                        label={blindResult?.status === 'balanced' ? 'Balanced' : blindResult?.status === 'over' ? 'Cash Over' : 'Cash Short'}
                        value={`${(blindResult?.variance || 0) > 0 ? '+' : ''}${formatMoney(blindResult?.variance ?? 0)}`}
                        color={blindResult?.status === 'balanced' ? '#1054AE' : blindResult?.status === 'over' ? '#1054AE' : '#EF4444'}
                      />
                    </div>

                    {blindResult?.requiresManagerSignoff && (
                      <div className="p-3 rounded-xl bg-[#0A1829] border border-[#EF4444]/45 space-y-2.5">
                        {blindManagerCoSign ? (
                          <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#F2F7FF]">
                            <span className="inline-flex items-center gap-1.5">
                              <ShieldCheck className="w-4 h-4 shrink-0" />
                              Manager PIN Co-Sign Verified: {blindManagerCoSign.name}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[#1054AE]/15 border border-[#1054AE]/40 uppercase">
                              {blindManagerCoSign.role}
                            </span>
                          </div>
                        ) : (
                          <form onSubmit={handleVerifyBlindManagerPin} className="space-y-2">
                            <div className="flex items-center gap-2 text-xs font-bold text-[#EF4444]">
                              <Lock className="w-4 h-4 shrink-0" />
                              <span>Manager PIN Co-Sign Required For Non-Zero Variance</span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="password"
                                inputMode="numeric"
                                maxLength={4}
                                value={blindManagerPin}
                                onChange={(e) => {
                                  setBlindManagerError('');
                                  setBlindManagerPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                                }}
                                placeholder="4-Digit Manager PIN"
                                aria-label="Manager Co-Sign PIN"
                                autoComplete="off"
                                className="flex-1 min-w-[160px] bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-xs font-bold tracking-widest text-center text-white focus:outline-none focus:border-[#1054AE]"
                              />
                              <SatinButton
                                type="submit"
                                variant="primary"
                                size="sm"
                                disabled={blindManagerBusy || blindManagerPin.length !== 4}
                                className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
                              >
                                {blindManagerBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                                Co-Sign Variance
                              </SatinButton>
                            </div>
                            {blindManagerError && (
                              <p className="text-xs font-semibold text-[#EF4444]">{blindManagerError}</p>
                            )}
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Mandatory Variance Reason (rendered in BOTH Standard Mode AND revealed Blind Mode) */}
                {hasActualCash && cageReconciliation.requires_reason && (!blindMode || blindSubmitted) && (
                  <div className="p-3 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/40 space-y-1.5" data-variance-reason-required="true">
                    <label htmlFor="variance-reason-input" className="block text-xs font-bold uppercase tracking-wider text-[#EF4444]">
                      Variance Reason Required (Exceeds {formatMoney(cageReconciliation.variance_threshold)} Threshold)
                    </label>
                    <textarea
                      id="variance-reason-input"
                      rows={2}
                      value={varianceReason}
                      onChange={(e) => setVarianceReason(e.target.value)}
                      placeholder="Explain Over/Short Cash Variance Before Manager Sign-Off..."
                      className="w-full px-3 py-2 bg-[#132A42] border border-[#EF4444]/50 rounded-lg text-xs text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#EF4444]"
                    />
                  </div>
                )}
              </div>

              {/* Revenue Breakdown (PIN-safe) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <StatCard label="Time Revenue" value={formatMoney(dayStats.time_revenue)} color="#1054AE" />
                <StatCard label="Membership Revenue" value={formatMoney(dayStats.membership_revenue)} color="#1054AE" />
                <StatCard label="Tournament Fees" value={formatMoney(dayStats.tournament_revenue)} color="#1054AE" />
                <StatCard label="Comps Awarded" value={formatMoney(dayStats.comps_awarded)} color="#EF4444" />
              </div>

              {/* Promotions Tie-Out Summary (Drops, Payouts, Cage Tie-Out Variance) */}
              {promotionsTieOut && (
                <div
                  className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-2.5"
                  data-testid="close-day-promotions-tie-out"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                      Promotions &amp; Jackpot Tie-Out
                    </h3>
                    <span className="text-xs text-[#BDD0E2]">
                      {asNumber(promotionsTieOut.cage_tie_out_variance, 0) === 0
                        ? 'Cage Tied Out'
                        : 'Cage Variance Detected'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <StatCard
                      label="Jackpot Drops"
                      value={formatMoney(asNumber(promotionsTieOut.jackpot_drops_total, 0))}
                      color="#1054AE"
                    />
                    <StatCard
                      label="Promo Payouts"
                      value={formatMoney(asNumber(promotionsTieOut.total_promo_payouts, 0))}
                      color="#1054AE"
                    />
                    <StatCard
                      label="Cage Tie-Out Variance"
                      value={`${asNumber(promotionsTieOut.cage_tie_out_variance, 0) > 0 ? '+' : ''}${formatMoney(asNumber(promotionsTieOut.cage_tie_out_variance, 0))}`}
                      color={asNumber(promotionsTieOut.cage_tie_out_variance, 0) === 0 ? '#1054AE' : '#EF4444'}
                    />
                  </div>
                </div>
              )}

              {/* Room Activity */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <StatCard label="Sessions Today" value={dayStats.total_sessions || 0} color="#1054AE" />
                <StatCard label="Unique Players" value={dayStats.unique_players || 0} color="#1054AE" />
                <StatCard label="Player Hours" value={`${dayStats.total_hours || 0}h`} color="#1054AE" />
                <StatCard label="Peak Tables" value={dayStats.peak_tables || openTables.length || 0} color="#1054AE" />
              </div>

              {/* Accounting & Owner Digest Bar */}
              <AccountingDigestBar
                digestPhone={digestPhone}
                onDigestPhoneChange={setDigestPhone}
                sendingDigest={sendingDigest}
                digestPreview={digestPreview}
                onQuickBooks={() => handleDownloadQuickBooks()}
                onXero={() => handleDownloadXero()}
                onSendDigest={() => handleSendOwnerDigest()}
              />

              {/* Notes */}
              <div>
                <label htmlFor="close-shift-notes" className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1.5 font-semibold">
                  Shift Notes &amp; Variance Explanation (Optional)
                </label>
                <textarea
                  id="close-shift-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={3}
                  placeholder="Any Notes About The Shift Or Cash Variance..."
                  className="w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] text-sm placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE] resize-none"
                />
              </div>

              <SatinButton
                variant="primary"
                size="lg"
                onClick={() => { setPin(''); setPinError(''); setStep(3); }}
                disabled={blindBlocked || varianceReasonMissing}
                className="w-full min-h-[52px] py-4 text-base font-semibold flex items-center justify-center gap-2"
              >
                {blindBlocked
                  ? (!blindSubmitted ? 'Submit Blind Count To Continue' : 'Manager PIN Co-Sign Required To Continue')
                  : varianceReasonMissing
                    ? 'Enter Variance Reason To Continue'
                    : <>Next: Manager Sign-Off <ChevronRight className="w-5 h-5" /></>}
              </SatinButton>
            </div>
          )}

          {/* STEP 3: Manager / Owner PIN Sign-off (CD-P0-5, CD-P0-6) */}
          {!loadError && step === 3 && (
            <div className="space-y-4">
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setStep(2)}
                className="min-h-[44px] flex items-center gap-1.5 text-sm font-medium"
              >
                <ChevronLeft className="w-4 h-4" /> Back To Z-Report
              </SatinButton>

              {venueId && (
                <CloseoutChecklist
                  venueId={venueId}
                  refreshKey={statusVersion}
                  onBlockingChange={setChecklistBlocking}
                />
              )}

              {/* Collapsible Pre-Close Anomaly Check (Lazy) */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden">
                <SatinButton
                  variant="ghost"
                  onClick={() => setShowPreCloseRadar((v) => !v)}
                  aria-expanded={showPreCloseRadar}
                  className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                    <span className="text-sm font-bold text-white">Pre-Close Anomaly Check</span>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#F2F7FF] font-semibold">
                      Floor &amp; Cage Radar
                    </span>
                  </div>
                  {showPreCloseRadar ? (
                    <ChevronUp className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
                  )}
                </SatinButton>
                {showPreCloseRadar && venueId && (
                  <div className="p-3 border-t border-[#445E77]">
                    <AnomalyRadarPanel
                      venueId={venueId}
                      range="today"
                      compact
                      title="Pre-Close Anomaly Check"
                    />
                  </div>
                )}
              </div>

              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-6 text-center space-y-4">
                <h2 className="text-xl font-bold text-white">
                  {todayClose ? 'Owner Override Sign-Off' : 'Manager Sign-Off'}
                </h2>
                <p className="text-sm text-[#BDD0E2]">
                  {todayClose
                    ? 'Enter An Owner 4-Digit PIN To Amend Today And Lock The Room'
                    : 'Enter An Owner Or Manager 4-Digit PIN To Confirm Close (Keyboard Supported)'}
                </p>

                {pinError && (
                  <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-sm text-[#EF4444] font-semibold">
                    {pinError}
                  </div>
                )}

                <div className="flex justify-center gap-3 my-4">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className={`w-14 h-14 rounded-xl border-2 flex items-center justify-center text-2xl font-bold ${
                        pin.length > i
                          ? 'border-[#1054AE] bg-[#0C55C0]/15 text-white'
                          : 'border-[#445E77] bg-[#040D18] text-[#7F97B0]'
                      }`}
                    >
                      {pin[i] ? '*' : ''}
                    </div>
                  ))}
                </div>

                {/* PIN pad */}
                <div className="grid grid-cols-3 gap-3 max-w-xs mx-auto">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, null, 0, 'del'].map((key, i) => {
                    if (key === null) return <div key={i} />;
                    return (
                      <SatinButton
                        key={i}
                        variant="secondary"
                        onClick={() => {
                          setPinError('');
                          if (key === 'del') setPin((prev) => prev.slice(0, -1));
                          else if (pin.length < 4) setPin((prev) => prev + key);
                        }}
                        className="py-4 min-h-[56px] text-xl font-semibold"
                      >
                        {key === 'del' ? 'Del' : key}
                      </SatinButton>
                    );
                  })}
                </div>

                <SatinButton
                  variant="primary"
                  size="lg"
                  onClick={submitClose}
                  disabled={pin.length !== 4 || verifying || checklistBlocking > 0}
                  className="w-full mt-4 min-h-[52px] py-4 text-base font-semibold flex items-center justify-center gap-2"
                >
                  {verifying ? <Loader2 className="w-5 h-5 animate-spin" /> : <Lock className="w-5 h-5" />}
                  Confirm Close &amp; Lock Room
                </SatinButton>
              </div>
            </div>
          )}

          {/* STEP 4: Confirmed Close + Print Z-Report */}
          {step === 4 && (
            <div className="py-8 text-center space-y-6">
              <div className="w-20 h-20 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-10 h-10 text-[#F2F7FF]" />
              </div>
              <div>
                <h2 className="text-2xl font-bold text-white mb-1">Business Day Closed</h2>
                <p className="text-sm text-[#BDD0E2]">
                  {todayKey ? formatDateKey(todayKey, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : formatClientDate(now, { weekday: 'long', month: 'long', day: 'numeric' })} Has Been Locked And The Room Is Set To Closed.
                </p>
              </div>

              <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 grid grid-cols-2 sm:grid-cols-3 gap-3 text-center">
                <StatCard label="Net Cage Drop" value={formatMoney(cageStats.net_drop)} color="#1054AE" />
                <StatCard label="Time + Tourney Rev" value={formatMoney(dayStats.total_revenue)} color="#1054AE" />
                <StatCard
                  label="Cash Variance"
                  value={hasActualCash ? `${cashVariance > 0 ? '+' : ''}${formatMoney(cashVariance)}` : 'Not Entered'}
                  color={cashVariance === 0 ? '#1054AE' : cashVariance != null && cashVariance < 0 ? '#EF4444' : '#1054AE'}
                />
              </div>

              {/* Accounting & Owner Digest Bar */}
              <div className="text-left">
                <AccountingDigestBar
                  digestPhone={digestPhone}
                  onDigestPhoneChange={setDigestPhone}
                  sendingDigest={sendingDigest}
                  digestPreview={digestPreview}
                  onQuickBooks={() => handleDownloadQuickBooks(lastClose)}
                  onXero={() => handleDownloadXero(lastClose)}
                  onSendDigest={() => handleSendOwnerDigest(lastClose)}
                />
              </div>

              <div className="space-y-3 max-w-md mx-auto">
                <SatinButton
                  variant="primary"
                  size="lg"
                  onClick={() => printZReport(lastClose)}
                  className="w-full min-h-[48px] py-3.5 text-base font-semibold flex items-center justify-center gap-2"
                >
                  <Printer className="w-5 h-5" /> Print Z-Report
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="lg"
                  onClick={() => router.push('/commander/reports/daily-summary')}
                  className="w-full min-h-[48px] py-3.5 text-base font-semibold flex items-center justify-center gap-2"
                >
                  <FileText className="w-5 h-5" /> View Daily Report
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="lg"
                  onClick={() => router.push('/commander/dashboard')}
                  className="w-full min-h-[48px] py-3.5 text-base font-semibold"
                >
                  Return To Dashboard
                </SatinButton>
              </div>
            </div>
          )}

          {/* 14-Day Close Day History Drawer (CD-P1-3) */}
          <div className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden" data-tour="cd-history">
            <SatinButton
              variant="ghost"
              onClick={() => setShowHistory((v) => !v)}
              aria-expanded={showHistory}
              className="w-full min-h-[48px] px-4 py-3.5 flex items-center justify-between text-left"
            >
              <div className="flex items-center gap-2.5">
                <History className="w-4 h-4 text-[#F2F7FF]" />
                <span className="text-sm font-bold text-white">Recent Closes (14 Days)</span>
                <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2] font-semibold">
                  {closeHistory.length}
                </span>
              </div>
              {showHistory ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" /> : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />}
            </SatinButton>

            {showHistory && (
              <div className="border-t border-[#445E77] divide-y divide-[#2A4560]">
                {closeHistory.length === 0 ? (
                  <p className="p-4 text-sm text-[#9FB3C8] text-center">No Past Day Closes Recorded Yet</p>
                ) : closeHistory.map((item) => {
                  const t = asObject(item.totals);
                  const hasVar = t.cash_variance !== undefined && t.cash_variance !== null;
                  const varNum = hasVar ? Number(t.cash_variance) : null;
                  return (
                    <div key={item.id || item.close_date} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-white">
                            {formatDateKey(item.close_date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
                          </span>
                          <span className="text-xs text-[#BDD0E2]">
                            By {item.closed_by_name || 'Manager'}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 mt-1 text-xs text-[#9FB3C8] flex-wrap">
                          <span>Net Drop: <strong className="text-[#F2F7FF]">{formatMoney(t.net_drop ?? 0)}</strong></span>
                          <span>Time Rev: <strong className="text-[#F2F7FF]">{formatMoney(t.time_revenue ?? 0)}</strong></span>
                          {hasVar && (
                            <span className={varNum === 0 ? 'text-[#F2F7FF]' : varNum < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}>
                              Variance: <strong>{varNum > 0 ? '+' : ''}{formatMoney(varNum)}</strong>
                            </span>
                          )}
                        </div>
                        {Array.isArray(t.adjustments) && t.adjustments.length > 0 && (
                          <p className="text-xs text-[#F2F7FF] mt-1 font-semibold">
                            {t.adjustments.length} Adjusting {t.adjustments.length === 1 ? 'Entry' : 'Entries'} (Net {Number(t.adjustments_net_delta || 0) > 0 ? '+' : ''}{formatMoney(t.adjustments_net_delta || 0)})
                          </p>
                        )}
                        {item.shift_notes && (
                          <p className="text-xs text-[#BDD0E2] mt-1 line-clamp-2">{item.shift_notes}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 self-start sm:self-center">
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={() => openAdjustmentForm(item.close_date)}
                          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                        >
                          Adjust
                        </SatinButton>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={() => printZReport(item)}
                          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                        >
                          <Printer className="w-3.5 h-3.5" /> Print
                        </SatinButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {venueId && <CloseDayTokePoolCard venueId={venueId} />}
        </main>
      </div>

      {/* Owner PIN Unlock / Reopen Modal */}
      <SatinDialog
        id="close-day-reopen-pin"
        open={Boolean(!loadError && showReopenModal)}
        onDismiss={() => { if (!reopening) setShowReopenModal(false); }}
        disableEscape={reopening}
        labelledBy="close-day-reopen-title"
        sheetClassName="w-full max-w-sm p-5 space-y-4"
      >
        <h3 id="close-day-reopen-title" className="text-lg font-bold text-white">Reopen Locked Business Day</h3>
        <p className="text-sm text-[#BDD0E2]">
          Enter A 4-Digit Owner PIN To Reopen The Room For Live Play.
        </p>
        {reopenError && (
          <div className="p-2.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">
            {reopenError}
          </div>
        )}
        <input
          type="password"
          inputMode="numeric"
          maxLength={4}
          value={reopenPin}
          onChange={(e) => setReopenPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
          placeholder="4-Digit Owner PIN"
          aria-label="4-Digit Owner PIN"
          className="w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-center text-lg tracking-widest focus:outline-none focus:border-[#1054AE]"
        />
        <div className="flex gap-2">
          <SatinButton
            variant="secondary"
            disabled={reopening}
            onClick={() => setShowReopenModal(false)}
            className="flex-1 min-h-[44px] py-2.5 text-sm font-semibold"
          >
            Cancel
          </SatinButton>
          <SatinButton
            variant="primary"
            disabled={reopening || reopenPin.length !== 4}
            onClick={handleReopenRoom}
            className="flex-1 min-h-[44px] py-2.5 text-sm font-semibold"
          >
            {reopening ? 'Unlocking...' : 'Unlock Room'}
          </SatinButton>
        </div>
      </SatinDialog>

      {showVaultMarkersDrawer && (
        <CageVaultMarkersDrawer
          venueId={venueId}
          venueName={staff?.venue_name || ''}
          initialTab="drop"
          onClose={() => setShowVaultMarkersDrawer(false)}
          onNotify={setToast}
        />
      )}

      <ConfirmDialog />

      {/* TOAST */}
      {toast && (
        <div
          style={{
            position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
            padding: '12px 20px', borderRadius: 12,
            background: toast.type === 'success' ? '#1054AE' : '#EF4444',
            color: '#fff', fontSize: 13, fontWeight: 600,
            boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
            display: 'flex', alignItems: 'center', gap: 8,
            maxWidth: 380,
          }}
        >
          <span>{toast.text}</span>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            className="ml-2 min-h-[32px] min-w-[32px] p-1 text-white text-sm leading-none"
          >
            x
          </SatinButton>
        </div>
      )}
    </CommanderLayout>
  );
}

function CheckItem({ label, detail, ok }) {
  return (
    <div
      className={`flex items-center gap-3 px-4 py-3 rounded-xl border ${
        ok ? 'bg-[#1054AE]/10 border-[#1054AE]/30' : 'bg-[#EF4444]/10 border-[#EF4444]/30'
      }`}
    >
      {ok
        ? <CheckCircle2 className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
        : <XCircle className="w-5 h-5 text-[#EF4444] flex-shrink-0" />}
      <div>
        <p className={`text-sm font-semibold ${ok ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>{label}</p>
        <p className="text-xs text-[#BDD0E2]">{detail}</p>
      </div>
    </div>
  );
}

function AdvisoryItem({ icon: Icon, label, detail, ok, actionLabel, actionDisabled, onAction }) {
  return (
    <div
      className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border ${
        ok ? 'bg-[#0A1829] border-[#445E77]' : 'bg-[#1054AE]/10 border-[#1054AE]/35'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <Icon className={`w-5 h-5 flex-shrink-0 ${ok ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`} />
        <div className="min-w-0">
          <p className={`text-sm font-semibold ${ok ? 'text-white' : 'text-[#F2F7FF]'}`}>{label}</p>
          <p className="text-xs text-[#BDD0E2] truncate">{detail}</p>
        </div>
      </div>
      {actionLabel && onAction && (
        <SatinButton
          variant="primary"
          size="sm"
          disabled={actionDisabled}
          onClick={onAction}
          className="min-h-[44px] px-3 text-xs font-semibold flex-shrink-0"
        >
          {actionLabel}
        </SatinButton>
      )}
    </div>
  );
}

function StatCard({ label, value, color }) {
  return (
    <CommanderMetricCard
      label={label} value={value} color={color}
      className="p-3 text-lg"
    />
  );
}

function AccountingDigestBar({
  digestPhone,
  onDigestPhoneChange,
  sendingDigest,
  digestPreview,
  onQuickBooks,
  onXero,
  onSendDigest,
}) {
  return (
    <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="w-4 h-4 text-[#F2F7FF]" />
          <h3 className="text-sm font-bold text-white uppercase tracking-wider">Accounting &amp; Owner Digest</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={onQuickBooks}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#F2F7FF]" /> QuickBooks CSV
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={onXero}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#F2F7FF]" /> Xero CSV
          </SatinButton>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="tel"
          value={digestPhone}
          onChange={(e) => onDigestPhoneChange(e.target.value)}
          placeholder="Owner SMS Phone (Optional)"
          aria-label="Owner Phone For SMS Digest"
          className="flex-1 px-3 py-2 bg-[#132A42] border border-[#445E77] rounded-lg text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
        />
        <SatinButton
          variant="primary"
          size="sm"
          onClick={onSendDigest}
          disabled={sendingDigest}
          className="min-h-[44px] px-4 text-xs font-semibold flex items-center justify-center gap-1.5"
        >
          {sendingDigest ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          {sendingDigest ? 'Sending Digest...' : 'Send Owner EOD Digest'}
        </SatinButton>
      </div>

      {digestPreview && (
        <div className="bg-[#040D18] border border-[#2A4560] rounded-lg p-3 text-xs text-[#BDD0E2] whitespace-pre-wrap">
          {digestPreview}
        </div>
      )}
    </div>
  );
}
