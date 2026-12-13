import { readActiveReceiptVenueBrand } from '../../src/lib/commander/receiptVenueBrand';
/**
 * End of Day Close
 * /commander/close-day
 *
 * Shift closing procedures for floor managers (lazy-loaded step panels via next/dynamic):
 * 1. Review room readiness checklist (tables, sessions, waitlist, tournaments, staff, floor calls, handoffs)
 * 2. Z-Report, Promotions & Jackpot Tie-Out, Blind Count & Cage cash variance reconciliation
 * 3. Manager / Owner 4-digit PIN sign-off
 * 4. Confirmed daily lock, printable Z-Report, GL 2300/5150 exports, and 14-day close history
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import { AlertTriangle, Clock, Loader2, RefreshCw, Vault } from 'lucide-react';
import { busEmit } from '../../src/engine/EventBus';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinDialog } from '../../src/components/commander/shared/Satin';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import useClientNow, { formatClientDate } from '../../src/hooks/useClientNow';
import { apiData, asArray, asObject, asNumber, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import { MANAGER_ROLES, hasRole } from '../../src/lib/commander/roleGuard';
import { formatDateKey } from '../../src/lib/commander/businessDate';
import {
  DEFAULT_VARIANCE_THRESHOLD_USD,
  computeCageReconciliation,
} from '../../src/lib/commander/accountingPeriodLock';
import {
  buildCloseDayAccountingSummary,
  buildQuickBooksJournalCsv,
  buildXeroJournalCsv,
  triggerTextDownload,
} from '../../src/lib/commander/accountingExport';
import {
  CLOSE_DAY_STEPS,
  CLOSE_STEP_NAMES,
  buildZReportHtml,
  calculateDenominationTotal,
  evaluateBlindCageCount,
  extractErrorMessage,
  formatMoney,
} from '../../src/components/commander/close-day/closeDayShared';

export { evaluateBlindCageCount };

function formatSignedMinutes(value) {
  const n = Math.round(Number(value) || 0);
  if (n > 0) return `+${n}m`;
  if (n < 0) return `${n}m`;
  return '0m';
}

function formatSignedMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '$0.00';
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n > 0) return `+$${abs}`;
  if (n < 0) return `-$${abs}`;
  return '$0.00';
}

const StepLoadingFallback = () => (
  <div className="py-12 flex justify-center">
    <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" aria-hidden="true" />
  </div>
);

const CloseDayTokePoolCard = dynamic(
  () => import('../../src/components/commander/reports/CloseDayTokePoolCard'),
  { ssr: false }
);
const CurrencyReportsPanel = dynamic(
  () => import('../../src/components/commander/reports/CurrencyReportsPanel'),
  { ssr: false }
);
const AnomalyRadarPanel = dynamic(
  () => import('../../src/components/commander/reports/AnomalyRadarPanel'),
  { ssr: false }
);
const CloseoutChecklist = dynamic(
  () => import('../../src/components/commander/ops/CloseoutChecklist'),
  { ssr: false }
);
const CageVaultMarkersDrawer = dynamic(
  () => import('../../src/components/commander/cashier/CageVaultMarkersDrawer'),
  { ssr: false }
);
const CloseDayStep1Tables = dynamic(
  () => import('../../src/components/commander/close-day/CloseDayStep1Tables'),
  { ssr: false, loading: StepLoadingFallback }
);
const CloseDayStep2ZReport = dynamic(
  () => import('../../src/components/commander/close-day/CloseDayStep2ZReport'),
  { ssr: false, loading: StepLoadingFallback }
);
const CloseDayStep3BlindCount = dynamic(
  () => import('../../src/components/commander/close-day/CloseDayStep3BlindCount'),
  { ssr: false, loading: StepLoadingFallback }
);
const CloseDayHistoryModal = dynamic(
  () => import('../../src/components/commander/close-day/CloseDayHistoryModal'),
  { ssr: false }
);
const CloseDayLockAndAdjustments = dynamic(
  () => import('../../src/components/commander/close-day/CloseDayHistoryModal').then((m) => m.CloseDayLockAndAdjustments),
  { ssr: false }
);

export default function CloseDay() {
  const [now] = useClientNow();
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-close-day'); }, []);

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const hasLoadedOnce = useRef(false);
  const forceClosingRef = useRef(false);
  const clockingOutStaffRef = useRef(false);
  const reopeningRef = useRef(false);
  const restoringRef = useRef(false);
  const [loadError, setLoadError] = useState('');

  const [tables, setTables] = useState([]);
  const [activeSessions, setActiveSessions] = useState([]);
  const [waitlistEntries, setWaitlistEntries] = useState([]);
  const [activeTournaments, setActiveTournaments] = useState([]);
  const [clockedInStaff, setClockedInStaff] = useState([]);
  const [openFloorCalls, setOpenFloorCalls] = useState([]);
  const [pendingHandoffs, setPendingHandoffs] = useState([]);
  const [roomOpen, setRoomOpen] = useState(false);
  const [checklistBlocking, setChecklistBlocking] = useState(null);
  const [statusVersion, setStatusVersion] = useState(0);

  const [dayStats, setDayStats] = useState({});
  const [cageStats, setCageStats] = useState({ promo_payout_cash: 0 });
  const [promotionsTieOut, setPromotionsTieOut] = useState(null);
  const [cardTimeAdjustments, setCardTimeAdjustments] = useState(null);
  const [adjustmentsNetDelta, setAdjustmentsNetDelta] = useState(0);
  const [startingBankInput, setStartingBankInput] = useState('');
  const [actualCashCount, setActualCashCount] = useState('');
  const [varianceThreshold, setVarianceThreshold] = useState(DEFAULT_VARIANCE_THRESHOLD_USD);
  const [varianceReason, setVarianceReason] = useState('');
  const [notes, setNotes] = useState('');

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
    if (targetDate) setAdjCloseDate(targetDate);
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

  const [blindMode, setBlindMode] = useState(false);
  const [blindDenomCounts, setBlindDenomCounts] = useState({});
  const [blindSubmitted, setBlindSubmitted] = useState(false);
  const [blindResult, setBlindResult] = useState(null);
  const [blindManagerPin, setBlindManagerPin] = useState('');
  const [blindManagerError, setBlindManagerError] = useState('');
  const [blindManagerBusy, setBlindManagerBusy] = useState(false);
  const [blindManagerCoSign, setBlindManagerCoSign] = useState(null);

  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [closing, setClosing] = useState(false);
  const [clockingOutStaff, setClockingOutStaff] = useState(false);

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

  const [digestPhone, setDigestPhone] = useState('');
  const [sendingDigest, setSendingDigest] = useState(false);
  const [digestPreview, setDigestPreview] = useState('');
  const [toast, setToast] = useState(null);
  const [currencyRefresh, setCurrencyRefresh] = useState(0);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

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
        readJson(tablesRes), readJson(waitlistRes), readJson(sessionsRes),
        reportRes ? readJson(reportRes) : Promise.resolve(null), readJson(closeSummaryRes),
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
      if (unavailable) { setLoadError(apiError(...unavailable)); return; }
      setLoadError('');
      setCurrencyRefresh((n) => n + 1);

      const tablesPayload = apiData(tablesJson);
      setTables(Array.isArray(tablesJson?.data) ? asArray(tablesJson.data) : asArray(tablesPayload.tables));

      const wlPayload = apiData(waitlistJson);
      const wlArr = Array.isArray(waitlistJson?.data) ? asArray(waitlistJson.data) : asArray(wlPayload.entries || wlPayload.waitlist);
      setWaitlistEntries(wlArr.filter((w) => ['waiting', 'called'].includes(w.status)));

      const sessArr = Array.isArray(sessionsJson?.data) ? asArray(sessionsJson.data) : asArray(apiData(sessionsJson).sessions);
      setActiveSessions(sessArr.filter((s) => ['active', 'paused', 'meal_break'].includes(s.status)));

      const closePayload = apiData(closeJson);
      const closes = asArray(closePayload.closes);
      setCloseHistory(closes);
      setLastClose(closes[0] || null);
      if (closePayload.today_key) setTodayKey(String(closePayload.today_key));
      if (closes.length > 0) setAdjCloseDate((prev) => prev || closes[0].close_date || '');

      const liveSummary = asObject(closePayload.summary);
      const cage = asObject(liveSummary.cage);
      const revenue = asObject(liveSummary.revenue);
      const readiness = asObject(liveSummary.readiness);
      const serverThreshold = Number(closePayload.variance_threshold ?? closePayload.reconciliation_preview?.variance_threshold);
      if (Number.isFinite(serverThreshold) && serverThreshold >= 0) setVarianceThreshold(serverThreshold);
      if (cage.opening_bank !== undefined && cage.opening_bank !== null) {
        setStartingBankInput((prev) => (prev === '' ? String(asNumber(cage.opening_bank, 0)) : prev));
      }

      const nextRoomOpen = Boolean(liveSummary.room_open);
      setRoomOpen(nextRoomOpen);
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
      setPromotionsTieOut(liveSummary.promotions && typeof liveSummary.promotions === 'object' ? liveSummary.promotions : null);
      const rawCardTime = liveSummary.card_time_adjustments || closePayload.card_time_adjustments || null;
      setCardTimeAdjustments(rawCardTime && typeof rawCardTime === 'object' ? rawCardTime : null);
      setAdjustmentsNetDelta(asNumber(liveSummary.adjustments_net_delta ?? revenue.adjustments_net_delta, 0));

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

  useCommanderSync(venueId || '', () => fetchStatus(), { entities: ['tables', 'games', 'waitlist', 'settings'] });

  const openTables = tables.filter((t) => ['in_use', 'reserved'].includes(t.status) && t.mode !== 'inactive');
  const waitlistCount = waitlistEntries.length;
  const allClear = openTables.length === 0 && activeSessions.length === 0 && waitlistCount === 0;
  const todayClose = todayKey ? closeHistory.find((c) => c.close_date === todayKey) : null;
  const isDayLocked = Boolean(todayClose && !roomOpen);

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
  const blindBlocked = blindMode && (!blindSubmitted || (Boolean(blindResult?.requiresManagerSignoff) && !blindManagerCoSign));

  const clearBlindReveal = () => {
    if (!blindSubmitted) return;
    setBlindSubmitted(false); setBlindResult(null); setBlindManagerCoSign(null); setBlindManagerPin(''); setBlindManagerError('');
  };
  const adjustBlindDenom = (key, delta) => { setBlindDenomCounts((prev) => ({ ...prev, [key]: Math.max(0, (Number(prev[key]) || 0) + delta) })); clearBlindReveal(); };
  const setBlindDenomExact = (key, raw) => { const p = parseInt(raw, 10); setBlindDenomCounts((prev) => ({ ...prev, [key]: Number.isFinite(p) && p > 0 ? p : 0 })); clearBlindReveal(); };
  const handleToggleBlindMode = () => { setBlindMode((prev) => !prev); setBlindSubmitted(false); setBlindResult(null); setBlindManagerPin(''); setBlindManagerError(''); setBlindManagerCoSign(null); };
  const handleResetBlindCount = () => { setBlindDenomCounts({}); setBlindSubmitted(false); setBlindResult(null); setBlindManagerPin(''); setBlindManagerError(''); setBlindManagerCoSign(null); setActualCashCount(''); };

  const handleSubmitBlindCount = () => {
    const totalPhysical = blindPhysicalTotal > 0 ? blindPhysicalTotal : (hasActualCash ? parsedActualCash : 0);
    const evaluated = evaluateBlindCageCount({ physicalTotal: totalPhysical, expectedTotal: expectedDrawer, toleranceDollars: 0 });
    setActualCashCount(String(evaluated.physicalTotal)); setBlindResult(evaluated); setBlindSubmitted(true);
    setBlindManagerPin(''); setBlindManagerError(''); setBlindManagerCoSign(null);
    if (evaluated.status === 'balanced') setToast({ type: 'success', text: 'Blind Count Submitted: Drawer Balanced' });
    else setToast({ type: 'error', text: `Blind Count Variance (${evaluated.variance > 0 ? '+' : ''}${formatMoney(evaluated.variance)}). Manager PIN Co-Sign Required.` });
  };

  const handleVerifyBlindManagerPin = async (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (blindManagerBusy) return;
    const cleanPin = blindManagerPin.replace(/\D/g, '');
    if (cleanPin.length !== 4) { setBlindManagerError('Enter A 4-Digit Manager Or Owner PIN'); return; }
    setBlindManagerBusy(true); setBlindManagerError('');
    try {
      const res = await commanderFetch('/api/commander/staff/verify-pin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin_code: cleanPin, venue_id: venueId }) });
      const json = await readJson(res);
      if (!res.ok) { setBlindManagerError(extractErrorMessage(json, `Manager PIN Verification Failed (${res.status})`)); setBlindManagerPin(''); return; }
      const verifyPayload = apiData(json);
      const pinStaff = asObject(verifyPayload.staff);
      if (!json?.success || !verifyPayload.valid || !pinStaff.id) { setBlindManagerError(extractErrorMessage(json, 'Invalid PIN. Please Try Again.')); setBlindManagerPin(''); return; }
      const pinRole = String(pinStaff.role || '').toLowerCase();
      if (!hasRole(pinStaff, MANAGER_ROLES)) { setBlindManagerError('Owner Or Manager PIN Required For Variance Co-Sign'); setBlindManagerPin(''); return; }
      const signerName = pinStaff.display_name || pinStaff.name || 'Manager';
      setBlindManagerCoSign({ name: signerName, role: pinRole }); setBlindManagerPin('');
      setToast({ type: 'success', text: `Variance Co-Signed By ${signerName}` });
    } catch { setBlindManagerError('Connection Error. Please Try Again.'); }
    finally { setBlindManagerBusy(false); }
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
      confirmLabel: 'Force Close All', variant: 'danger',
    });
    if (!confirmed || forceClosingRef.current) return;
    forceClosingRef.current = true; setClosing(true);
    try {
      const res = await commanderFetch('/api/commander/close-day', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ venue_id: venueId, action: 'force_close' }) });
      const json = await readJson(res);
      if (apiFailed(res, json)) { setToast({ type: 'error', text: extractErrorMessage(json, 'Force Close Failed. Manager Access Required.') }); return; }
      const result = apiData(json);
      const summaryParts = [];
      if (asNumber(result.tables_released) > 0) summaryParts.push(`${result.tables_released} Tables Released`);
      if (asNumber(result.games_closed) > 0) summaryParts.push(`${result.games_closed} Games Closed`);
      if (asNumber(result.sessions_ended) > 0) summaryParts.push(`${result.sessions_ended} Sessions Ended`);
      if (asNumber(result.waitlist_cleared) > 0) summaryParts.push(`${result.waitlist_cleared} Waitlist Cleared`);
      setToast({ type: 'success', text: summaryParts.length > 0 ? `Room Force Closed: ${summaryParts.join(', ')}` : 'Room Force Closed Successfully' });
      broadcastChange('tables'); broadcastChange('games'); broadcastChange('waitlist'); broadcastChange('settings');
      await fetchStatus();
    } catch (err) { console.warn('[CloseDay] Force close error:', err); setToast({ type: 'error', text: 'Force Close Failed. Please Check Your Connection And Try Again.' }); }
    finally { forceClosingRef.current = false; setClosing(false); }
  };

  const handleClockOutRemainingStaff = async () => {
    if (clockingOutStaff || clockingOutStaffRef.current) return;
    const confirmed = await requestConfirm({ title: 'Clock Out Remaining Staff?', message: `This Will Clock Out All ${clockedInStaff.length} Staff Member(s) Currently On Shift.`, confirmLabel: 'Clock Out All', variant: 'danger' });
    if (!confirmed || clockingOutStaffRef.current) return;
    clockingOutStaffRef.current = true; setClockingOutStaff(true);
    try {
      const res = await commanderFetch('/api/commander/close-day', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ venue_id: venueId, action: 'clock_out_staff' }) });
      const json = await readJson(res);
      if (apiFailed(res, json)) { setToast({ type: 'error', text: extractErrorMessage(json, 'Failed To Clock Out Remaining Staff') }); return; }
      setToast({ type: 'success', text: `Clocked Out ${asNumber(apiData(json).staff_clocked_out, 0)} Staff Member(s)` });
      broadcastChange('staff'); await fetchStatus();
    } catch { setToast({ type: 'error', text: 'Could Not Clock Out Staff. Please Try Again.' }); }
    finally { clockingOutStaffRef.current = false; setClockingOutStaff(false); }
  };

  const handleReopenRoom = async () => {
    if (reopening || reopeningRef.current) return;
    if (reopenPin.length !== 4) { setReopenError('Enter A 4-Digit Owner PIN'); return; }
    reopeningRef.current = true; setReopening(true); setReopenError('');
    try {
      const res = await commanderFetch('/api/commander/close-day', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ venue_id: venueId, action: 'reopen_day', owner_pin: reopenPin }) });
      const json = await readJson(res);
      if (apiFailed(res, json)) { setReopenError(extractErrorMessage(json, 'Valid Owner PIN Required To Reopen Room')); setReopenPin(''); return; }
      setShowReopenModal(false); setReopenPin(''); setRoomOpen(true); setPeriodLock(null);
      setToast({ type: 'success', text: 'Business Day Unlocked And Room Reopened' });
      setRestoreOffer(apiData(json)?.restore_available || null);
      broadcastChange('settings'); await fetchStatus();
    } catch { setReopenError('Connection Error. Please Try Again.'); }
    finally { reopeningRef.current = false; setReopening(false); }
  };

  const handleRestoreRoom = async () => {
    if (restoring || restoringRef.current) return;
    restoringRef.current = true; setRestoring(true);
    try {
      const res = await commanderFetch('/api/commander/close-day', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ venue_id: venueId, action: 'restore_room' }) });
      const json = await readJson(res);
      if (apiFailed(res, json)) { setToast({ type: 'error', text: extractErrorMessage(json, 'Failed To Restore The Room') }); return; }
      const c = apiData(json) || {};
      setRestoreOffer(null);
      setToast({ type: 'success', text: `Room Restored: ${c.games_reopened || 0} Games, ${c.seats_restored || 0} Players, ${c.waitlist_restored || 0} On The Waitlist` });
      broadcastChange('tables'); broadcastChange('waitlist'); await fetchStatus();
    } catch { setToast({ type: 'error', text: 'Connection Error. Please Try Again.' }); }
    finally { restoringRef.current = false; setRestoring(false); }
  };

  const submitClose = useCallback(async () => {
    if (loadError || loading) return;
    if (checklistBlocking > 0) return;
    if (pin.length !== 4 || verifying) return;
    setVerifying(true); setPinError('');
    try {
      const res = await commanderFetch('/api/commander/staff/verify-pin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin_code: pin, venue_id: venueId }) });
      const json = await readJson(res);
      if (!res.ok) {
        const msg = extractErrorMessage(json, res.status === 429 ? 'Too Many Attempts. Please Wait And Try Again.' : `PIN Verification Failed (${res.status})`);
        setPinError(msg); setToast({ type: 'error', text: msg }); setPin(''); return;
      }
      const verifyPayload = apiData(json);
      const pinStaff = asObject(verifyPayload.staff);
      if (!json?.success || !verifyPayload.valid || !pinStaff.id) {
        const msg = extractErrorMessage(json, 'Invalid PIN. Please Try Again.');
        setPinError(msg); setToast({ type: 'error', text: msg }); setPin(''); return;
      }
      const pinRole = String(pinStaff.role || '').toLowerCase();
      if (!hasRole(pinStaff, MANAGER_ROLES)) {
        const msg = 'Owner Or Manager PIN Required To Close The Day';
        setPinError(msg); setToast({ type: 'error', text: msg }); setPin(''); return;
      }
      if (todayClose && pinRole !== 'owner') {
        const msg = 'Business Day Already Closed. Owner PIN Required To Amend.';
        setPinError(msg); setToast({ type: 'error', text: msg }); setPin(''); return;
      }
      const mergedTotals = {
        ...dayStats, total_buy_ins: cageStats.total_buy_ins || 0, total_cash_outs: cageStats.total_cash_outs || 0,
        net_drop: cageStats.net_drop || 0, void_count: cageStats.void_count || 0, void_total: cageStats.void_total || 0,
        expected_cash_drawer: expectedDrawer,
        ...(hasActualCash ? { actual_cash_count: parsedActualCash, cash_variance: cashVariance } : {}),
      };
      const saveRes = await commanderFetch('/api/commander/close-day', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId, closed_by_name: pinStaff.display_name || pinStaff.name || null,
          override_staff_session: pinStaff && pinStaff.sig ? pinStaff : undefined, closed_by_role: pinRole,
          override_owner_pin: todayClose ? pin : undefined, shift_notes: notes.trim() || null,
          starting_bank: parsedStartingBank, counted_cash: hasActualCash ? parsedActualCash : null,
          variance_reason: varianceReason.trim() || null, actual_cash_count: hasActualCash ? parsedActualCash : null,
          cash_variance: cashVariance,
          report_snapshot: {
            day_stats: dayStats, cage: cageStats, open_tables: openTables.length, active_sessions: activeSessions.length,
            waitlist: waitlistCount, active_tournaments: activeTournaments.length, clocked_in_staff: clockedInStaff.length,
            open_floor_calls: openFloorCalls.length, pending_handoffs: pendingHandoffs.length,
            blind_count_mode: blindMode, blind_cosign_by: blindManagerCoSign?.name || null,
            ...(cardTimeAdjustments ? { card_time_adjustments: cardTimeAdjustments } : {}),
          },
          totals: mergedTotals,
        }),
      });
      const saveJson = await readJson(saveRes);
      if (apiFailed(saveRes, saveJson)) {
        const msg = extractErrorMessage(saveJson, `Could Not Save Day Close (${saveRes.status})`);
        setPinError(msg); setToast({ type: 'error', text: msg }); setPin('');
        if (saveJson?.error?.code === 'ROOM_NOT_CLEAR') fetchStatus();
        return;
      }
      const savedClose = asObject(apiData(saveJson).close);
      if (savedClose.id || savedClose.close_date) setLastClose(savedClose);
      setRoomOpen(false); setPin(''); setStep(4);
      broadcastChange('settings'); broadcastChange('tables'); broadcastChange('games'); broadcastChange('waitlist');
      busEmit.sessionEnd('commander-close-day'); busEmit.celebration('confetti');
      fetchStatus();
    } catch (err) {
      console.warn('[CloseDay] Submit close error:', err);
      setToast({ type: 'error', text: 'Could Not Save The Day Close. Please Check Your Connection And Try Again.' });
    } finally { setVerifying(false); }
  }, [
    loadError, loading, checklistBlocking, pin, verifying, venueId, todayClose, dayStats, cageStats, expectedDrawer,
    parsedStartingBank, varianceReason, hasActualCash, parsedActualCash, cashVariance, notes, openTables.length,
    activeSessions.length, waitlistCount, activeTournaments.length, clockedInStaff.length, openFloorCalls.length,
    pendingHandoffs.length, blindMode, blindManagerCoSign, cardTimeAdjustments, fetchStatus,
  ]);

  const handleSubmitAdjustment = async (e) => {
    e.preventDefault();
    if (!venueId || savingAdjustment) return;
    setAdjustmentError('');
    const trimmedReason = adjReason.trim();
    const delta = Number(adjDelta);
    if (!adjCloseDate) { setAdjustmentError('Select A Closed Business Date'); return; }
    if (!Number.isFinite(delta) || delta === 0) { setAdjustmentError('Enter A Non-Zero Dollar Delta'); return; }
    if (trimmedReason.length < 10) { setAdjustmentError('Adjusting Entry Reason Must Be At Least 10 Characters'); return; }
    setSavingAdjustment(true);
    try {
      const res = await commanderFetch('/api/commander/close-day', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, action: 'record_adjustment', close_date: adjCloseDate, category: adjCategory, amount_delta: delta, reason: trimmedReason }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) { setAdjustmentError(extractErrorMessage(json, 'Could Not Record Adjusting Entry')); return; }
      setAdjDelta(''); setAdjReason(''); setShowAdjustmentPanel(false);
      setToast({ type: 'success', text: `Manager Adjusting Entry Recorded For ${adjCloseDate}` });
      await fetchStatus();
    } catch { setAdjustmentError('Connection Error. Please Try Again.'); }
    finally { setSavingAdjustment(false); }
  };

  useEffect(() => {
    if ((step === 2 || step === 3) && !loading && !loadError && !allClear) {
      setStep(1); setPin('');
      setToast({ type: 'error', text: 'Room Activity Changed. Recheck Readiness Before Closing.' });
    }
  }, [step, loading, loadError, allClear]);

  useEffect(() => {
    if (step !== 3) return undefined;
    const onKeyDown = (e) => {
      if (showReopenModal || showVaultMarkersDrawer || showAdjustmentPanel || showHistory) return;
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      const targetEl = e?.target || activeEl;
      if (
        (activeEl && (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName) || activeEl.isContentEditable))
        || (targetEl && (['INPUT', 'TEXTAREA', 'SELECT'].includes(targetEl.tagName) || targetEl.isContentEditable))
      ) {
        return;
      }
      if (e.key >= '0' && e.key <= '9') { e.preventDefault(); setPinError(''); setPin((prev) => (prev.length < 4 ? prev + e.key : prev)); }
      else if (e.key === 'Backspace') { e.preventDefault(); setPinError(''); setPin((prev) => prev.slice(0, -1)); }
      else if (e.key === 'Enter' && pin.length === 4 && !verifying && !(checklistBlocking > 0)) { e.preventDefault(); submitClose(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [step, pin, verifying, checklistBlocking, showReopenModal, showVaultMarkersDrawer, showAdjustmentPanel, showHistory, submitClose]);

  const printZReport = async (record = null) => {
    const win = window.open('', '_blank', 'width=820,height=900');
    if (!win) { setToast({ type: 'error', text: 'Pop-Up Blocked. Allow Pop-Ups To Print Z-Report.' }); return; }
    const [brand, { receiptLogoHtml }] = await Promise.all([
      readActiveReceiptVenueBrand(venueId),
      import('../../src/lib/commander/receiptTemplates'),
    ]);
    const html = buildZReportHtml({
      record, dayStats, cageStats, promotionsTieOut, hasActualCash, parsedActualCash,
      cashVariance, todayKey, now, lastClose, staff, notes,
      venueName: brand.venueName, logoHtml: receiptLogoHtml(brand.venueLogoUrl),
    });
    win.document.write(html); win.document.close(); win.focus();
    const logo = win.document.querySelector('.logo-wrap img');
    if (logo?.decode) await logo.decode().catch(() => {});
    if (!win.closed) win.print();
  };

  const printThermalZTape = async (record = null) => {
    try {
      const { buildCageZReportHtml, buildCageZReportThermalPayload, autoPrintReceipt } = await import('../../src/lib/commander/receiptTemplates');
      const t = asObject(record?.totals);
      const brand = await readActiveReceiptVenueBrand(venueId);
      const summary = {
        venueName: brand.venueName || staff?.venue_name || 'Poker Room',
        venueLogoUrl: brand.venueLogoUrl,
        shiftLabel: record?.close_date || todayKey || formatDateKey(new Date()),
        staffName: record?.closed_by_name || staff?.display_name || staff?.name || 'Manager',
        chipBuyIns: t.total_buy_ins ?? cageStats.total_buy_ins ?? 0,
        chipCashOuts: t.total_cash_outs ?? cageStats.total_cash_outs ?? 0,
        tournamentFees: t.tournament_revenue ?? dayStats.tournament_revenue ?? 0,
        timeSales: t.time_revenue ?? dayStats.time_revenue ?? 0,
        membershipSales: t.membership_revenue ?? dayStats.membership_revenue ?? 0,
        voidsTotal: t.void_total ?? cageStats.void_total ?? 0,
        expectedDrawer: t.expected_cash_drawer ?? expectedDrawer,
        actualDrawer: t.actual_cash_count ?? (hasActualCash ? parsedActualCash : expectedDrawer),
        variance: t.cash_variance ?? (hasActualCash ? cashVariance : 0),
        notes: record?.shift_notes || notes || '',
      };
      const res = await autoPrintReceipt({
        html: buildCageZReportHtml(summary), thermalReceipts: [buildCageZReportThermalPayload(summary)],
        title: `Cage Z-Tape ${summary.shiftLabel}`, role: 'cage', receiptKind: 'z_tape', auditActionType: 'z_tape', openDrawer: false,
      });
      setToast({ type: res?.printed ? 'success' : 'error', text: res?.printed ? '80mm Cage Z-Tape Sent To Thermal Printer' : 'Could Not Print Cage Z-Tape' });
    } catch { setToast({ type: 'error', text: 'Could Not Print Cage Z-Tape' }); }
  };

  const buildCurrentAccountingSummary = (record = null) => buildCloseDayAccountingSummary({
    record, todayKey, venueName: staff?.venue_name || 'Poker Room', dayStats,
    cageStats: { ...cageStats, buy_ins_only: cageStats.buy_ins_only },
    promotionsTieOut, adjustmentsNetDelta, hasActualCash, cashVariance, openTablesCount: openTables.length,
  });

  const handleDownloadQuickBooks = (record = null) => {
    const summary = buildCurrentAccountingSummary(record);
    triggerTextDownload(`quickbooks-journal-${summary.date}.csv`, buildQuickBooksJournalCsv(summary, { venueName: summary.venue_name }), 'text/csv;charset=utf-8;');
    setToast({ type: 'success', text: 'QuickBooks CSV Downloaded' });
  };
  const handleDownloadXero = (record = null) => {
    const summary = buildCurrentAccountingSummary(record);
    triggerTextDownload(`xero-journal-${summary.date}.csv`, buildXeroJournalCsv(summary, { venueName: summary.venue_name }), 'text/csv;charset=utf-8;');
    setToast({ type: 'success', text: 'Xero CSV Downloaded' });
  };
  const handleSendOwnerDigest = async (record = null) => {
    if (!venueId || sendingDigest) return;
    setSendingDigest(true);
    try {
      const summary = buildCurrentAccountingSummary(record);
      const recipients = digestPhone.trim() ? digestPhone.split(/[,;]+/).map((p) => p.trim()).filter(Boolean) : [];
      const res = await commanderFetch('/api/commander/notifications/eod-digest', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, date: summary.date, recipients, summary }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) { setToast({ type: 'error', text: extractErrorMessage(json, 'Could Not Send Owner EOD Digest') }); return; }
      const payload = apiData(json);
      if (typeof payload.digest_text === 'string' && payload.digest_text.trim()) setDigestPreview(payload.digest_text.trim());
      const sentCount = asNumber(payload.sent_count, 0);
      const emailCount = asNumber(payload.email_count, 0);
      setToast({
        type: 'success',
        text: emailCount > 0 && sentCount > 0 ? `Owner EOD Digest Sent By Text (${sentCount}) And Email (${emailCount})`
          : emailCount > 0 ? `Owner EOD Digest Emailed To ${emailCount} Owner${emailCount === 1 ? '' : 's'}`
            : payload.channel === 'sms' && sentCount > 0 ? `Owner EOD Digest Sent Via SMS (${sentCount})`
              : 'Owner EOD Digest Logged And Ready',
      });
    } catch { setToast({ type: 'error', text: 'Failed To Send Owner EOD Digest. Please Try Again.' }); }
    finally { setSendingDigest(false); }
  };

  if (!staff || loading) {
    return (
      <CommanderLayout title="Close Day" backHref="/commander/dashboard">
        <SEOHead title="Commander - Close Day" description="Club Commander Poker Room Management Tool." noindex={true} />
        <div className="min-h-screen bg-[#040D18] flex items-center justify-center"><Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" /></div>
      </CommanderLayout>
    );
  }

  const stepCtx = {
    step, setStep, roomOpen, openTables, activeSessions, waitlistCount, allClear, forceCloseAll, closing,
    activeTournaments, clockedInStaff, clockingOutStaff, handleClockOutRemainingStaff, openFloorCalls, pendingHandoffs,
    router, venueId, currencyRefresh, CurrencyReportsPanel, printZReport, printThermalZTape, lastClose, todayClose, blindMode,
    handleToggleBlindMode, blindSubmitted, cageStats, expectedDrawer, startingBankInput, setStartingBankInput,
    actualCashCount, setActualCashCount, hasActualCash, parsedActualCash, cashVariance, cageReconciliation,
    varianceReason, setVarianceReason, dayStats, promotionsTieOut, cardTimeAdjustments, digestPhone, setDigestPhone, sendingDigest,
    digestPreview, handleDownloadQuickBooks, handleDownloadXero, handleSendOwnerDigest, notes, setNotes, setPin,
    setPinError, blindBlocked, varianceReasonMissing, blindPhysicalTotal, handleResetBlindCount, blindDenomCounts,
    adjustBlindDenom, setBlindDenomExact, handleSubmitBlindCount, blindResult, blindManagerCoSign,
    handleVerifyBlindManagerPin, blindManagerPin, setBlindManagerError, setBlindManagerPin, blindManagerBusy,
    blindManagerError, statusVersion, setChecklistBlocking, CloseoutChecklist, showPreCloseRadar, setShowPreCloseRadar,
    AnomalyRadarPanel, pinError, pin, submitClose, verifying, checklistBlocking, todayKey, now, loadError, isDayLocked,
    periodLock, showAdjustmentPanel, setShowAdjustmentPanel, openAdjustmentForm, adjCloseDate, setAdjCloseDate,
    setReopenPin, setReopenError, setShowReopenModal, closeHistory, adjustmentFormRef, handleSubmitAdjustment,
    adjCategory, setAdjCategory, adjDeltaInputRef, adjDelta, setAdjDelta, adjReason, setAdjReason, adjustmentError,
    savingAdjustment, restoreOffer, setRestoreOffer, restoring, handleRestoreRoom, showHistory, setShowHistory,
  };

  return (
    <CommanderLayout title="Close Day" backHref="/commander/dashboard">
      <SEOHead title="Commander - Close Day" description="Club Commander Poker Room Management Tool." noindex={true} />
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
            <SatinButton variant="secondary" size="sm" onClick={() => setShowVaultMarkersDrawer(true)} className="min-h-[44px] px-3 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5">
              <Vault className="w-3.5 h-3.5" aria-hidden="true" /> Vault &amp; Markers
            </SatinButton>
            <SatinButton variant="secondary" size="sm" onClick={() => fetchStatus()} disabled={refreshing} aria-label="Refresh Room Status" className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center">
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </SatinButton>
            <div className="flex items-center gap-2" role="group" aria-label={`Step ${step} Of 4: ${CLOSE_STEP_NAMES[step - 1]}`} data-close-day-progress>
              <span className="text-xs font-semibold text-[#F2F7FF] whitespace-nowrap">
                Step {step} Of 4<span className="hidden sm:inline text-[#BDD0E2]"> · {CLOSE_STEP_NAMES[step - 1]}</span>
              </span>
              <span className="flex gap-1" aria-hidden="true">
                {[1, 2, 3, 4].map((n) => (
                  <span key={n} className={`h-2 w-5 rounded-full border ${n <= step ? 'bg-[#1054AE] border-[#1054AE]' : 'bg-[#040D18] border-[#5A7590]'}`} />
                ))}
              </span>
            </div>
          </div>
        </PageBar>

        <main className="p-4 max-w-2xl mx-auto space-y-4">
          {loadError && <LoadError message={loadError} onRetry={() => fetchStatus()} />}
          <CloseDayLockAndAdjustments ctx={stepCtx} />

          {!loadError && step === 1 && <CloseDayStep1Tables ctx={stepCtx} />}
          {!loadError && step === 2 && <CloseDayStep2ZReport ctx={stepCtx} />}
          {!loadError && (step === 3 || step === 4) && <CloseDayStep3BlindCount ctx={stepCtx} />}

          {!loadError && cardTimeAdjustments && (
            <section
              aria-label="Manual Card Time Reconciliation"
              data-testid="close-day-card-time-reconciliation"
              className={`rounded-xl border bg-[#0A1829] p-4 space-y-3 ${
                asNumber(cardTimeAdjustments.high_value_count, 0) > 0 || asNumber(cardTimeAdjustments.reversal_count, 0) > 0
                  ? 'border-[#EF4444]/60'
                  : 'border-[#445E77]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Clock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                  <h3 className="text-sm font-bold text-[#F2F7FF] uppercase tracking-wider">
                    Manual Card Time Reconciliation
                  </h3>
                  <span className="text-xs px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[#F2F7FF] font-semibold">
                    {asNumber(cardTimeAdjustments.count, 0)}
                  </span>
                  {asNumber(cardTimeAdjustments.high_value_count, 0) > 0 && (
                    <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5] font-semibold">
                      <AlertTriangle className="w-3 h-3 text-[#EF4444]" aria-hidden="true" />
                      {asNumber(cardTimeAdjustments.high_value_count, 0)} High Value
                    </span>
                  )}
                  {asNumber(cardTimeAdjustments.reversal_count, 0) > 0 && (
                    <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] font-semibold">
                      {asNumber(cardTimeAdjustments.reversal_count, 0)} {asNumber(cardTimeAdjustments.reversal_count, 0) === 1 ? 'Reversal' : 'Reversals'}
                    </span>
                  )}
                </div>
                <Link
                  href="/commander/reports/daily-summary?section=card-time"
                  className="text-xs font-semibold text-[#F2F7FF] underline decoration-[#445E77] hover:decoration-[#F2F7FF]"
                >
                  Inspect Full Report
                </Link>
              </div>

              {asNumber(cardTimeAdjustments.count, 0) === 0 ? (
                <p className="text-xs text-[#BDD0E2]">
                  0 Manual Card Time Adjustments Recorded For This Business Day.
                </p>
              ) : (
                <>
                  {(asNumber(cardTimeAdjustments.high_value_count, 0) > 0 || asNumber(cardTimeAdjustments.reversal_count, 0) > 0) && (
                    <div
                      role="alert"
                      className="px-3 py-2 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 text-xs text-[#F2F7FF] flex items-center gap-2"
                    >
                      <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                      <span>
                        Review {asNumber(cardTimeAdjustments.reversal_count, 0)} {asNumber(cardTimeAdjustments.reversal_count, 0) === 1 ? 'Reversal' : 'Reversals'} And {asNumber(cardTimeAdjustments.high_value_count, 0)} High-Value {asNumber(cardTimeAdjustments.high_value_count, 0) === 1 ? 'Adjustment' : 'Adjustments'} Before Final Close-Day Sign-Off.
                      </span>
                    </div>
                  )}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5 text-center">
                      <div className="text-xs text-[#9FB3C8]">Added</div>
                      <div className="text-sm font-bold text-[#F2F7FF]">
                        {asNumber(cardTimeAdjustments.added_minutes, 0) > 0 ? `+${asNumber(cardTimeAdjustments.added_minutes, 0)}m` : '0m'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5 text-center">
                      <div className="text-xs text-[#9FB3C8]">Deducted</div>
                      <div className={`text-sm font-bold ${asNumber(cardTimeAdjustments.deducted_minutes, 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                        {asNumber(cardTimeAdjustments.deducted_minutes, 0) > 0 ? `-${asNumber(cardTimeAdjustments.deducted_minutes, 0)}m` : '0m'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5 text-center">
                      <div className="text-xs text-[#9FB3C8]">Reversals</div>
                      <div className={`text-sm font-bold ${asNumber(cardTimeAdjustments.reversal_count, 0) > 0 ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}>
                        {asNumber(cardTimeAdjustments.reversal_count, 0)} ({asNumber(cardTimeAdjustments.reversed_minutes, 0)}m)
                      </div>
                    </div>
                    <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5 text-center">
                      <div className="text-xs text-[#9FB3C8]">Net Time</div>
                      <div className={`text-sm font-bold ${asNumber(cardTimeAdjustments.net_minutes, 0) < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                        {formatSignedMinutes(cardTimeAdjustments.net_minutes)}
                      </div>
                      {Number(cardTimeAdjustments.hourly_rate) > 0 && cardTimeAdjustments.estimated_value_net !== null && cardTimeAdjustments.estimated_value_net !== undefined && (
                        <div className="text-xs text-[#9FB3C8]">
                          {formatSignedMoney(cardTimeAdjustments.estimated_value_net)} (@ ${Number(cardTimeAdjustments.hourly_rate).toFixed(2)}/Hr)
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </section>
          )}

          <CloseDayHistoryModal ctx={stepCtx} />
          {venueId && <CloseDayTokePoolCard venueId={venueId} />}
        </main>
      </div>

      <SatinDialog
        id="close-day-reopen-pin"
        open={Boolean(!loadError && showReopenModal)}
        onDismiss={() => { if (!reopening) setShowReopenModal(false); }}
        disableEscape={reopening}
        labelledBy="close-day-reopen-title"
        sheetClassName="w-full max-w-sm p-5 space-y-4"
      >
        <h3 id="close-day-reopen-title" className="text-lg font-bold text-white">Reopen Locked Business Day</h3>
        <p className="text-sm text-[#BDD0E2]">Enter A 4-Digit Owner PIN To Reopen The Room For Live Play.</p>
        {reopenError && <div className="p-2.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">{reopenError}</div>}
        <input
          type="password" inputMode="numeric" maxLength={4} value={reopenPin}
          onChange={(e) => setReopenPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
          placeholder="4-Digit Owner PIN" aria-label="4-Digit Owner PIN"
          className="w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-center text-lg tracking-widest focus:outline-none focus:border-[#1054AE]"
        />
        <div className="flex gap-2">
          <SatinButton variant="secondary" disabled={reopening} onClick={() => setShowReopenModal(false)} className="flex-1 min-h-[44px] py-2.5 text-sm font-semibold">Cancel</SatinButton>
          <SatinButton variant="primary" disabled={reopening || reopenPin.length !== 4} onClick={handleReopenRoom} className="flex-1 min-h-[44px] py-2.5 text-sm font-semibold">
            {reopening ? 'Unlocking...' : 'Unlock Room'}
          </SatinButton>
        </div>
      </SatinDialog>

      {showVaultMarkersDrawer && (
        <CageVaultMarkersDrawer venueId={venueId} venueName={staff?.venue_name || ''} initialTab="drop" onClose={() => setShowVaultMarkersDrawer(false)} onNotify={setToast} />
      )}
      <ConfirmDialog />

      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999, padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444', color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', gap: 8, maxWidth: 380,
        }}>
          <span>{toast.text}</span>
          <SatinButton variant="ghost" size="sm" onClick={() => setToast(null)} aria-label="Dismiss Notification" className="ml-2 min-h-[32px] min-w-[32px] p-1 text-white text-sm leading-none">
            x
          </SatinButton>
        </div>
      )}
    </CommanderLayout>
  );
}
