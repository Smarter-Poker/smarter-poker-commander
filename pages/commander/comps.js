/**
 * Comp System - Table Captain 1:1+ Parity
 * Tabs (lazy-loaded via next/dynamic): Dashboard | Issue Comp | Redeem | Comp Log | Rates
 * Owns top-level state, auth/role, hardware wedge scan listener, header, tab bar,
 * PrintQueueAlertDrawer, PendingSyncBanner, and AutomationPauseBanner.
 */
import useClubBranding from '../../src/lib/commander/useClubBranding';
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import { Gift, TrendingUp, RefreshCw, FileText, BarChart3, Receipt, Loader2 } from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import PageBar from '../../src/components/commander/shared/PageBar';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import useDebounce from '../../src/hooks/useDebounce';
import { useBusinessDate } from '../../src/hooks/useVenueTimeZone';
import { getStaffSession, getVenueId } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import { apiData, asArray, asNumber, readJson } from '../../src/lib/commander/apiShape';
import { autoPrintReceipt } from '../../src/lib/commander/receiptTemplates';
import { escapeCsvCell } from '../../src/lib/commander/reportExport';
import { playSuccess } from '../../src/lib/commander/soundEngine';
import { HARDWARE_SCAN_EVENT, isMemberCardScan, isStaffBadgeScan } from '../../src/lib/commander/hardwareWedge';
import { canDo } from '../../src/lib/commander/promotionRoles';
import { enqueuePendingAction, isNetworkWriteError, retryPendingAction } from '../../src/lib/commander/offlineActionQueue';
import { isConcurrentModificationResponse, concurrentModificationMessage } from '../../src/lib/commander/optimisticConcurrencyClient';
import {
  COMP_CATEGORIES,
  COMP_ROLES,
  COMPS_HELP_STEPS,
  EMPTY_RATE_FORM,
  LOG_PAGE_SIZE,
  MEMBERSHIP_DURATIONS,
  REDEMPTION_CATEGORIES,
  buildOverrideHeaders,
  extractError,
  formatDurationMinutes,
} from '../../src/components/commander/comps/tabs/compsShared';
import {
  buildCompReceiptPayload,
  buildRedemptionVoucherPayload,
} from '../../src/components/commander/comps/tabs/compsPrint';

const TabLoadingFallback = () => (
  <div className="py-12 flex justify-center">
    <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" aria-hidden="true" />
  </div>
);

const CompsDashboardTab = dynamic(
  () => import('../../src/components/commander/comps/tabs/CompsDashboardTab'),
  { ssr: false, loading: TabLoadingFallback }
);
const CompsIssueTab = dynamic(
  () => import('../../src/components/commander/comps/tabs/CompsIssueTab'),
  { ssr: false, loading: TabLoadingFallback }
);
const CompsRedeemTab = dynamic(
  () => import('../../src/components/commander/comps/tabs/CompsRedeemTab'),
  { ssr: false, loading: TabLoadingFallback }
);
const CompsLogTab = dynamic(
  () => import('../../src/components/commander/comps/tabs/CompsLogTab'),
  { ssr: false, loading: TabLoadingFallback }
);
const CompsRatesTab = dynamic(
  () => import('../../src/components/commander/comps/tabs/CompsRatesTab'),
  { ssr: false, loading: TabLoadingFallback }
);
const CompsModals = dynamic(
  () => import('../../src/components/commander/comps/tabs/CompsModals'),
  { ssr: false }
);
const PrintQueueAlertDrawer = dynamic(
  () => import('../../src/components/commander/shared/PrintQueueAlertDrawer'),
  { ssr: false }
);
const PendingSyncBanner = dynamic(
  () => import('../../src/components/commander/shared/PendingSyncBanner'),
  { ssr: false }
);
const AutomationPauseBanner = dynamic(
  () => import('../../src/components/commander/shared/AutomationPauseBanner'),
  { ssr: false }
);

const TABS = [
  { key: 'dashboard', label: 'Dashboard', icon: BarChart3 },
  { key: 'issue', label: 'Issue Comp', icon: Gift },
  { key: 'redeem', label: 'Redeem', icon: Receipt },
  { key: 'log', label: 'Comp Log', icon: FileText },
  { key: 'rates', label: 'Rates', icon: TrendingUp },
];

export default function CompSystem() {
  const { clubName: receiptClubName, logoUrl: receiptClubLogo } = useClubBranding();
  const router = useRouter();
  const { timeZone: venueTimeZone } = useBusinessDate();

  useEffect(() => { busEmit.sessionStart('commander-comps'); }, []);

  const [tab, setTab] = useState('dashboard');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [syncVenueId] = useState(() => getVenueId());

  const [stats, setStats] = useState({ today: 0, week: 0, allTime: 0, totalRedeemed: 0, count: 0 });
  const [topEarners, setTopEarners] = useState([]);
  const [voidedIds, setVoidedIds] = useState([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [selectedMember, setSelectedMember] = useState(null);
  const debouncedSearchQuery = useDebounce(searchQuery, 250);
  const [searchedQuery, setSearchedQuery] = useState('');

  const [selectedCategory, setSelectedCategory] = useState(null);
  const [compAmount, setCompAmount] = useState('');
  const [membershipCost, setMembershipCost] = useState('');
  const [compLocation, setCompLocation] = useState('');
  const [compNotes, setCompNotes] = useState('');
  const [timeMinutes, setTimeMinutes] = useState('');
  const [awarding, setAwarding] = useState(false);
  const [awarded, setAwarded] = useState(false);
  const [awardError, setAwardError] = useState('');
  const [lastAwardData, setLastAwardData] = useState(null);
  const [successOverlay, setSuccessOverlay] = useState(null);

  const [redeemCategory, setRedeemCategory] = useState(null);
  const [redeemAmount, setRedeemAmount] = useState('');
  const [redeemLocation, setRedeemLocation] = useState('');
  const [redeemNotes, setRedeemNotes] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemedVoucher, setRedeemedVoucher] = useState(null);
  const [redeemError, setRedeemError] = useState('');

  const [pinContext, setPinContext] = useState(null);
  const [pinCode, setPinCode] = useState('');
  const [pinError, setPinError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const verifyingRef = useRef(false);

  const [compLog, setCompLog] = useState([]);
  const [logTotal, setLogTotal] = useState(0);
  const [logFilter, setLogFilter] = useState('all');
  const [logSearch, setLogSearch] = useState('');
  const [logDateFrom, setLogDateFrom] = useState('');
  const [logDateTo, setLogDateTo] = useState('');
  const [logLimit, setLogLimit] = useState(LOG_PAGE_SIZE);
  const debouncedLogSearch = useDebounce(logSearch, 300);
  const fetchSeqRef = useRef(0);
  const [voidingId, setVoidingId] = useState(null);

  const [autoCompRate, setAutoCompRate] = useState(0);
  const [timeBillingRate, setTimeBillingRate] = useState(0);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [membershipPlans, setMembershipPlans] = useState([]);
  const [compRates, setCompRates] = useState([]);
  const [ratesLoading, setRatesLoading] = useState(false);
  const [rateModalOpen, setRateModalOpen] = useState(false);
  const [rateForm, setRateForm] = useState(EMPTY_RATE_FORM);
  const [rateSaving, setRateSaving] = useState(false);

  const [staffRole, setStaffRole] = useState('');
  const [expiryReport, setExpiryReport] = useState(null);
  const [expiryLoading, setExpiryLoading] = useState(false);
  const [expiryError, setExpiryError] = useState('');
  const [expiryPolicyDays, setExpiryPolicyDays] = useState('0');
  const [expiryWarningDays, setExpiryWarningDays] = useState('14');
  const [expiryBusy, setExpiryBusy] = useState('');
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const canManageExpiry = canDo(staffRole, 'comp.expiry');
  const [toast, setToast] = useState(null);

  useIsomorphicLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    const rawSession = getStaffSession();
    if (!rawSession) { router.replace('/commander/login'); return; }
    try {
      const parsed = JSON.parse(rawSession);
      if (parsed?.role) setStaffRole(String(parsed.role));
    } catch { /* ignore malformed local session */ }
  }, [router]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // Deep-link support: /commander/comps?member_id=<uuid>&member=<name>&tab=issue|redeem
  useEffect(() => {
    if (!router.isReady) return undefined;
    const targetMemberId = router.query.member_id || router.query.member;
    const requestedTab = router.query.tab;
    if (requestedTab && ['dashboard', 'issue', 'redeem', 'log', 'rates'].includes(String(requestedTab))) {
      setTab(String(requestedTab));
    }
    if (!targetMemberId || String(targetMemberId).startsWith('wl-') || !getStaffSession()) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/members/${encodeURIComponent(String(targetMemberId))}`);
        const json = await readJson(res);
        if (!cancelled && res.ok && json?.success) {
          const d = apiData(json);
          const m = d.member && typeof d.member === 'object' ? d.member : d;
          if (m && m.id) { setSelectedMember(m); setTab(requestedTab === 'redeem' ? 'redeem' : 'issue'); }
        }
      } catch (err) { console.warn('Deep-link member load failed:', err); }
    })();
    return () => { cancelled = true; };
  }, [router.isReady, router.query.member, router.query.member_id, router.query.tab]);

  // Hardware Bluetooth / USB QR wedge listener on Issue & Redeem tabs
  useEffect(() => {
    if (tab !== 'issue' && tab !== 'redeem') return undefined;
    const onHardwareScan = async (event) => {
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      const vid = getVenueId();
      if (!code || !vid) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false }),
        });
        const json = await readJson(res);
        const scanned = apiData(json).member;
        if (res.ok && json?.success && scanned?.id) {
          setSelectedMember(scanned); setSearchQuery(''); setSearchResults([]); playSuccess();
          const name = `${scanned.first_name || ''} ${scanned.last_name || ''}`.trim() || 'Member';
          setToast({ type: 'success', text: `Loaded ${name} For Comps` });
        } else {
          setToast({ type: 'error', text: extractError(json, 'Member Card Not Found') });
        }
      } catch {
        setToast({ type: 'error', text: 'Could Not Verify Member Card' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [tab]);

  const loadCompRates = useCallback(async () => {
    const venueId = getVenueId();
    if (!venueId) return;
    setRatesLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/comps/rates?venue_id=${venueId}&active_only=false`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setCompRates(asArray(apiData(json).rates));
      } else {
        setToast({ type: 'error', text: extractError(json, `Failed To Load Comp Rates (${res.status})`) });
      }
    } catch (err) {
      console.warn('Load comp rates error:', err);
      setToast({ type: 'error', text: 'Could Not Load Comp Rates. Check Your Connection.' });
    } finally { setRatesLoading(false); }
  }, []);

  useEffect(() => {
    if (!getStaffSession()) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await commanderFetch('/api/commander/settings');
        const json = await readJson(res);
        if (!cancelled && res.ok && json?.success) {
          const sd = apiData(json);
          setAutoCompRate(asNumber(sd.auto_comp_rate, 0));
          setTimeBillingRate(asNumber(sd.time_billing_rate, 0));
          setSettingsLoaded(true);
        }
      } catch (err) { console.warn('Settings load failed:', err); }
      const venueId = getVenueId();
      if (!venueId) return;
      try {
        const res = await commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}`);
        const json = await readJson(res);
        if (!cancelled && res.ok && json?.success) setMembershipPlans(asArray(apiData(json).plans));
      } catch (err) { console.warn('Membership plans load failed:', err); }
      if (!cancelled) await loadCompRates();
    })();
    return () => { cancelled = true; };
  }, [loadCompRates]);

  const loadExpiryReport = useCallback(async () => {
    const venueId = getVenueId();
    if (!venueId) return;
    let roleForCheck = staffRole;
    if (!roleForCheck && typeof window !== 'undefined') {
      try { roleForCheck = String(JSON.parse(getStaffSession() || '{}')?.role || ''); } catch { roleForCheck = ''; }
    }
    if (!canDo(roleForCheck, 'comp.expiry')) {
      setExpiryReport(null); setExpiryError(''); setExpiryLoading(false); return;
    }
    setExpiryLoading(true);
    setExpiryError('');
    try {
      const res = await commanderFetch(`/api/commander/comps/expiry?venue_id=${venueId}`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const d = apiData(json);
        setExpiryReport(d);
        if (d?.policy) {
          setExpiryPolicyDays(String(d.policy.comp_expiry_days ?? 0));
          setExpiryWarningDays(String(d.policy.comp_expiry_warning_days ?? 14));
        }
      } else {
        setExpiryReport(null);
        setExpiryError(extractError(json, `Comp Liability Report Unavailable (${res.status})`));
      }
    } catch (err) {
      console.warn('Load comp expiry aging error:', err);
      setExpiryReport(null);
      setExpiryError('Unable To Load Comp Liability Report. Check Your Connection.');
    } finally { setExpiryLoading(false); }
  }, [staffRole]);

  const fetchData = useCallback(async () => {
    const venueId = getVenueId();
    if (!venueId) { setLoading(false); return; }
    if (tab === 'rates') { setLoading(false); await loadCompRates(); return; }
    if (tab === 'dashboard') loadExpiryReport();
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        venue_id: String(venueId),
        history: 'true',
        limit: String(tab === 'log' ? logLimit : LOG_PAGE_SIZE),
      });
      if (tab === 'log') {
        if (logFilter && logFilter !== 'all') params.set('comp_category', logFilter);
        if (logDateFrom) params.set('date_from', logDateFrom);
        if (logDateTo) params.set('date_to', logDateTo);
        if (debouncedLogSearch.trim()) params.set('search', debouncedLogSearch.trim());
      }
      const res = await commanderFetch(`/api/commander/comps/balances?${params.toString()}`);
      const json = await readJson(res);
      if (seq !== fetchSeqRef.current) return;
      if (!res.ok || json?.success !== true) {
        setLoadError(extractError(json, `Failed To Load Comp Data (${res.status})`));
        return;
      }
      setLoadError('');
      const d = apiData(json);
      const txns = asArray(d.transactions);
      setCompLog(txns);
      setLogTotal(asNumber(d.total, txns.length));
      setVoidedIds(asArray(d.voided_ids));
      setTopEarners(asArray(d.top_earners));
      if (d.summary && typeof d.summary === 'object') {
        setStats({
          today: asNumber(d.summary.today, 0),
          week: asNumber(d.summary.week, 0),
          allTime: asNumber(d.summary.all_time, 0),
          totalRedeemed: asNumber(d.summary.total_redeemed, 0),
          count: asNumber(d.summary.total_count, 0),
        });
      }
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      console.warn('Comps fetch error:', err);
      setLoadError('Unable To Load Comp Data. Check Your Connection.');
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
  }, [tab, logFilter, logDateFrom, logDateTo, debouncedLogSearch, logLimit, loadCompRates, loadExpiryReport]);

  useEffect(() => { setLogLimit(LOG_PAGE_SIZE); }, [logFilter, logDateFrom, logDateTo, debouncedLogSearch]);
  useEffect(() => { if (tab === 'dashboard' || tab === 'log' || tab === 'rates') fetchData(); }, [fetchData, tab]);
  useCommanderSync(syncVenueId, () => fetchData(), { entities: ['members'] });

  const searchMembers = useCallback(async (query) => {
    const q = (query || '').trim();
    if (q.length < 2) { setSearchResults([]); setSearchedQuery(''); return; }
    setSearching(true);
    try {
      const venueId = getVenueId();
      const res = await commanderFetch(`/api/commander/members/search?q=${encodeURIComponent(q)}&limit=10${venueId ? `&venue_id=${venueId}` : ''}`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setSearchResults(asArray(json.data).filter(m => m && !String(m.id || '').startsWith('wl-')));
        setSearchedQuery(q);
      } else {
        setSearchResults([]); setSearchedQuery('');
        setToast({ type: 'error', text: extractError(json, `Member Search Failed (${res.status})`) });
      }
    } catch (err) {
      console.warn('Member search error:', err);
      setSearchResults([]); setSearchedQuery('');
      setToast({ type: 'error', text: 'Member Search Failed. Check Your Connection.' });
    } finally { setSearching(false); }
  }, []);

  useEffect(() => {
    if (!debouncedSearchQuery || debouncedSearchQuery.trim().length < 2) {
      setSearchResults([]); setSearchedQuery(''); return undefined;
    }
    searchMembers(debouncedSearchQuery);
    return undefined;
  }, [debouncedSearchQuery, searchMembers]);

  // Audio feedback via shared soundEngine singleton (supersedes per-cue ctx.close() teardown)
  const playSuccessSound = () => { playSuccess(); };
  const showSuccessPopup = (payload) => { setSuccessOverlay(payload); setTimeout(() => { setSuccessOverlay(null); }, 3200); };

  const printCompReceipt = async (data) => {
    try {
      const res = await autoPrintReceipt(buildCompReceiptPayload({ ...data, venueName: receiptClubName, venueLogoUrl: receiptClubLogo }));
      if (!res.printed) setToast({ type: 'error', text: 'Could Not Auto-Print Receipt. Check Printer Settings.' });
    } catch (e) { console.warn('Receipt print failed:', e); }
  };

  const printRedemptionVoucher = async (v) => {
    try {
      const res = await autoPrintReceipt(buildRedemptionVoucherPayload({ ...v, venueName: receiptClubName, venueLogoUrl: receiptClubLogo }));
      if (!res.printed) setToast({ type: 'error', text: 'Could Not Auto-Print Voucher. Check Printer Settings.' });
    } catch (e) { console.warn('Voucher print failed:', e); }
  };

  const openPinModal = (mode, payload = null) => {
    setPinCode(''); setPinError('');
    const targetKey = selectedMember?.id || payload?.logEntry?.id || payload?.id || 'op';
    setPinContext({ mode, payload, idempotencyKey: `${mode}_${targetKey}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` });
  };

  const executeAwardComp = async (authorizer, authorizerName, stableIdempotencyKey) => {
    if (!selectedMember || !selectedCategory) return;
    if (String(selectedMember.id || '').startsWith('wl-')) {
      const msg = 'Waitlist Guest Must Be Registered As A Member Before Receiving Comps';
      setAwardError(msg); setToast({ type: 'error', text: msg }); return;
    }
    setAwarding(true); setAwardError('');
    const catLabel = COMP_CATEGORIES.find(c => c.key === selectedCategory)?.label || selectedCategory;
    const isMembership = selectedCategory === 'free_membership';
    const isFreeTime = selectedCategory === 'free_time';
    const durationLabel = isMembership ? (MEMBERSHIP_DURATIONS.find(d => d.key === compAmount)?.label || `${compAmount} Days`) : null;
    const numericAmount = isMembership ? (parseFloat(membershipCost) || 0) : isFreeTime ? (parseFloat(compAmount) || 0) : parseFloat(compAmount);
    const idempotencyKey = stableIdempotencyKey || `award_${selectedMember.id}_${Date.now()}`;
    const body = {
      member_id: selectedMember.id,
      amount: numericAmount,
      reason: isMembership
        ? `Free Membership - ${durationLabel}${compNotes ? ' - ' + compNotes : ''}`
        : selectedCategory === 'free_food' && compLocation
          ? `${catLabel} @ ${compLocation}${compNotes ? ' - ' + compNotes : ''}`
          : `${catLabel}${compNotes ? ' - ' + compNotes : ''}`,
      type: 'award',
      comp_category: selectedCategory,
      notes: selectedCategory === 'free_food' && compLocation ? `Location: ${compLocation}${compNotes ? ' - ' + compNotes : ''}` : (compNotes || ''),
      authorized_by: authorizerName,
      authorized_pin: true,
      override_staff_session: authorizer,
      idempotency_key: idempotencyKey,
    };
    if (isMembership) body.membership_days = parseInt(compAmount, 10);
    if (isFreeTime && timeMinutes) body.time_minutes = parseInt(timeMinutes, 10);
    const reqHeaders = { ...buildOverrideHeaders(authorizer), 'Idempotency-Key': idempotencyKey };
    try {
      const res = await commanderFetch('/api/commander/comps/balances', { method: 'POST', headers: reqHeaders, body: JSON.stringify(body) });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractError(json, `Failed To Issue Comp (${res.status})`);
        setAwardError(msg); setToast({ type: 'error', text: msg }); return;
      }
      const d = apiData(json);
      broadcastChange('members'); busEmit.celebration('confetti');
      const receiptData = {
        memberName: `${selectedMember.first_name} ${selectedMember.last_name}`,
        amount: d.amount ?? numericAmount, category: catLabel, durationLabel, isMembership,
        notes: d.replayed ? null : compNotes, reason: d.reason, authorizedBy: d.authorized_by,
        authorizedPin: d.authorized_pin === true, compLogId: d.comp_log_id,
        newBalance: d.new_balance === null || d.new_balance === undefined
          ? asNumber(selectedMember.comp_balance, 0) + (isMembership || isFreeTime ? 0 : numericAmount)
          : asNumber(d.new_balance, asNumber(selectedMember.comp_balance, 0)),
        newExpires: d.membership_expires || null,
        verification_token: d.verification_token || null,
        verification_url: d.verification_url || null,
        verification_qr_data_url: d.verification_qr_data_url || null,
        timestamp: d.created_at || new Date().toLocaleString(),
        receiptBalance: d.receipt_balance_after,
      };
      setLastAwardData(receiptData); setAwarded(true); playSuccessSound();
      showSuccessPopup({
        title: 'Comp Issued',
        amount: isMembership ? receiptData.durationLabel : isFreeTime ? `${formatDurationMinutes(timeMinutes)} ($${receiptData.amount.toFixed(2)})` : `$${receiptData.amount.toFixed(2)}`,
        detail: `${catLabel} - ${receiptData.memberName}`,
        balance: isMembership && receiptData.newExpires ? `Active Through ${new Date(receiptData.newExpires).toLocaleDateString()}` : `Comp Balance: $${receiptData.newBalance.toFixed(2)}`,
      });
      printCompReceipt(receiptData);
      setSelectedMember(prev => prev ? { ...prev, comp_balance: receiptData.newBalance, time_balance_minutes: d.new_time_balance ?? prev.time_balance_minutes } : prev);
    } catch (err) {
      console.warn('Award comp error:', err);
      const vid = getVenueId();
      if (vid && isNetworkWriteError(err)) {
        enqueuePendingAction(vid, {
          url: '/api/commander/comps/balances',
          method: 'POST',
          headers: reqHeaders,
          body,
          idempotencyKey,
          label: `Issue $${numericAmount.toFixed(2)} ${catLabel} To ${selectedMember.first_name || ''} ${selectedMember.last_name || ''}`.trim(),
        });
        const msg = 'Connection Failed. Saved Offline. Tap Retry Now Or Try Again.';
        setAwardError(msg); setToast({ type: 'error', text: msg });
      } else {
        const msg = 'Network Error. Please Try Again.';
        setAwardError(msg); setToast({ type: 'error', text: msg });
      }
    } finally { setAwarding(false); }
  };

  const executeRedeemComp = async (authorizer, authorizerName, stableIdempotencyKey) => {
    if (!selectedMember || !redeemCategory) return;
    if (String(selectedMember.id || '').startsWith('wl-')) {
      const msg = 'Waitlist Guest Must Be Registered As A Member Before Redeeming Comps';
      setRedeemError(msg); setToast({ type: 'error', text: msg }); return;
    }
    setRedeeming(true); setRedeemError('');
    const parsedAmount = parseFloat(redeemAmount);
    const venueId = getVenueId();
    const idempotencyKey = stableIdempotencyKey || `redeem_${selectedMember.id}_${Date.now()}`;
    // Omit client-computed time_minutes on cash_time so /api/comps/redeem authoritatively computes earned minutes.
    const body = {
      venue_id: venueId,
      member_id: selectedMember.id,
      amount: parsedAmount,
      redemption_type: redeemCategory,
      location: redeemLocation.trim() || undefined,
      notes: redeemNotes.trim() || undefined,
      authorized_by: authorizerName,
      authorized_pin: true,
      override_staff_session: authorizer,
      idempotency_key: idempotencyKey,
    };
    const reqHeaders = { ...buildOverrideHeaders(authorizer), 'Idempotency-Key': idempotencyKey };
    try {
      const res = await commanderFetch('/api/commander/comps/redeem', { method: 'POST', headers: reqHeaders, body: JSON.stringify(body) });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractError(json, `Redemption Failed (${res.status})`);
        setRedeemError(msg); setToast({ type: 'error', text: msg }); return;
      }
      const voucher = apiData(json);
      setRedeemedVoucher(voucher);
      setSelectedMember(prev => prev ? { ...prev, comp_balance: asNumber(voucher.new_balance, prev.comp_balance), time_balance_minutes: voucher.new_time_balance ?? prev.time_balance_minutes } : prev);
      playSuccessSound();
      showSuccessPopup({
        title: 'Comp Redeemed',
        amount: `$${parsedAmount.toFixed(2)}`,
        detail: `${voucher.redemption_label || redeemCategory} - ${voucher.member_name || selectedMember.first_name}`,
        balance: `Remaining Balance: $${asNumber(voucher.new_balance, 0).toFixed(2)}`,
      });
      printRedemptionVoucher(voucher);
      broadcastChange('members');
    } catch (err) {
      console.warn('Redeem comp error:', err);
      if (venueId && isNetworkWriteError(err)) {
        enqueuePendingAction(venueId, {
          url: '/api/commander/comps/redeem',
          method: 'POST',
          headers: reqHeaders,
          body,
          idempotencyKey,
          label: `Redeem $${Number.isFinite(parsedAmount) ? parsedAmount.toFixed(2) : '0.00'} For ${selectedMember.first_name || ''} ${selectedMember.last_name || ''}`.trim(),
        });
        const msg = 'Connection Failed. Saved Offline. Tap Retry Now Or Try Again.';
        setRedeemError(msg); setToast({ type: 'error', text: msg });
      } else {
        const msg = 'Network Error. Please Try Again.';
        setRedeemError(msg); setToast({ type: 'error', text: msg });
      }
    } finally { setRedeeming(false); }
  };

  const executeVoidComp = async (payload, authorizer, authorizerName) => {
    const { logEntry, actionLabel } = payload || {};
    if (!logEntry?.id) return;
    setVoidingId(logEntry.id);
    try {
      const res = await commanderFetch('/api/commander/comps/balances', {
        method: 'PATCH',
        headers: buildOverrideHeaders(authorizer),
        body: JSON.stringify({ comp_log_id: logEntry.id, authorized_by: authorizerName, authorized_pin: true, override_staff_session: authorizer, void_reason: actionLabel }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) { setToast({ type: 'error', text: extractError(json, `Void Failed (${res.status})`) }); return; }
      const d = apiData(json);
      playSuccessSound();
      showSuccessPopup({
        title: `${actionLabel} Processed`,
        amount: `$${Math.abs(asNumber(logEntry.amount, 0)).toFixed(2)}`,
        detail: `${logEntry.member_name || 'Member'} - ${logEntry.type === 'redeem' ? 'Redemption Returned' : 'Comp Reversed'}`,
        balance: `New Balance: $${asNumber(d.new_balance, 0).toFixed(2)}`,
      });
      printCompReceipt({
        title: 'Comp Void Receipt',
        memberName: logEntry.member_name || 'Member',
        amount: d.reversed_amount,
        category: d.comp_category || logEntry.comp_category || 'Comp',
        reason: d.reason,
        authorizedBy: d.authorized_by,
        authorizedPin: d.authorized_pin === true,
        compLogId: d.comp_log_id,
        originalCompLogId: d.voided_comp_id,
        newBalance: d.new_balance,
        timestamp: d.created_at,
      });
      broadcastChange('members');
      await fetchData();
    } catch (err) {
      console.warn('Void comp error:', err);
      setToast({ type: 'error', text: 'Void Failed. Check Your Connection.' });
    } finally { setVoidingId(null); }
  };

  const executeSaveRate = async (formPayload, authorizer) => {
    setRateSaving(true);
    try {
      const isEdit = Boolean(formPayload.id);
      const nextSettings = { ...(formPayload.extra_settings && typeof formPayload.extra_settings === 'object' ? formPayload.extra_settings : {}) };
      const preservedTail = Array.isArray(formPayload.extra_happy_hour_windows) ? formPayload.extra_happy_hour_windows : [];
      const primaryWindow = formPayload.happy_hour_enabled && Array.isArray(formPayload.happy_hour_days) && formPayload.happy_hour_days.length > 0 && formPayload.happy_hour_start && formPayload.happy_hour_end
        ? [{ days: formPayload.happy_hour_days, start_time: formPayload.happy_hour_start, end_time: formPayload.happy_hour_end }]
        : [];
      nextSettings.happy_hour_windows = [...primaryWindow, ...preservedTail];
      const { happy_hour_enabled: _e, happy_hour_days: _d, happy_hour_start: _s, happy_hour_end: _n, extra_happy_hour_windows: _x, extra_settings: _es, ...cleanForm } = formPayload;
      const res = await commanderFetch('/api/commander/comps/rates', {
        method: isEdit ? 'PUT' : 'POST',
        headers: buildOverrideHeaders(authorizer),
        body: JSON.stringify({
          ...cleanForm,
          ...(isEdit && formPayload.expected_updated_at ? { expected_updated_at: formPayload.expected_updated_at } : {}),
          min_stakes: formPayload.rate_type === 'tournament' ? null : cleanForm.min_stakes,
          comp_value: parseFloat(formPayload.comp_value),
          weekday_multiplier: parseFloat(formPayload.weekday_multiplier) || 1,
          weekend_multiplier: parseFloat(formPayload.weekend_multiplier) || 1,
          happy_hour_multiplier: parseFloat(formPayload.happy_hour_multiplier) || 1,
          vip_multiplier: parseFloat(formPayload.vip_multiplier) || 1,
          settings: nextSettings,
          override_staff_session: authorizer,
        }),
      });
      const json = await readJson(res);
      if (isConcurrentModificationResponse(res, json)) {
        setToast({ type: 'error', text: concurrentModificationMessage(json, 'Comp Rate') });
        setRateModalOpen(false); setRateForm(EMPTY_RATE_FORM);
        await loadCompRates();
        return;
      }
      if (!res.ok || !json?.success) { setToast({ type: 'error', text: extractError(json, `Failed To Save Rate (${res.status})`) }); return; }
      setRateModalOpen(false); setRateForm(EMPTY_RATE_FORM);
      setToast({ type: 'success', text: isEdit ? 'Comp Rate Updated' : 'Comp Rate Created' });
      await loadCompRates(); broadcastChange('settings');
    } catch (err) {
      console.warn('Save comp rate error:', err);
      setToast({ type: 'error', text: 'Failed To Save Comp Rate. Check Your Connection.' });
    } finally { setRateSaving(false); }
  };

  const executeToggleRate = async (rate, authorizer) => {
    try {
      const res = await commanderFetch('/api/commander/comps/rates', {
        method: 'PATCH', headers: buildOverrideHeaders(authorizer),
        body: JSON.stringify({
          id: rate.id,
          is_active: !rate.is_active,
          ...(rate.updated_at ? { expected_updated_at: rate.updated_at } : {}),
          override_staff_session: authorizer,
        }),
      });
      const json = await readJson(res);
      if (isConcurrentModificationResponse(res, json)) {
        setToast({ type: 'error', text: concurrentModificationMessage(json, 'Comp Rate') });
        await loadCompRates();
        return;
      }
      if (!res.ok || !json?.success) { setToast({ type: 'error', text: extractError(json, `Failed To Update Rate (${res.status})`) }); return; }
      setToast({ type: 'success', text: `${rate.name}: ${!rate.is_active ? 'Enabled' : 'Disabled'}` });
      await loadCompRates();
    } catch { setToast({ type: 'error', text: 'Failed To Update Rate. Check Your Connection.' }); }
  };

  const executeDeleteRate = async (rate, authorizer) => {
    try {
      const res = await commanderFetch(`/api/commander/comps/rates?id=${encodeURIComponent(rate.id)}`, {
        method: 'DELETE', headers: buildOverrideHeaders(authorizer),
        body: JSON.stringify({ id: rate.id, override_staff_session: authorizer }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) { setToast({ type: 'error', text: extractError(json, `Failed To Delete Rate (${res.status})`) }); return; }
      setToast({ type: 'success', text: `Deleted Comp Rate: ${rate.name}` });
      await loadCompRates();
    } catch { setToast({ type: 'error', text: 'Failed To Delete Rate. Check Your Connection.' }); }
  };

  const handlePinAuthorize = async (badgeQrCode = null) => {
    const cleanBadge = typeof badgeQrCode === 'string' ? badgeQrCode.trim() : '';
    if (!pinContext || verifyingRef.current) return;
    if (!cleanBadge && (!pinCode || pinCode.length !== 4)) { setPinError('Enter Your 4-Digit Staff PIN Or Scan Supervisor Badge QR'); return; }
    verifyingRef.current = true; setVerifying(true); setPinError('');
    try {
      const pinRes = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          cleanBadge
            ? { venue_id: getVenueId(), qr_code: cleanBadge, purpose: 'override' }
            : { venue_id: getVenueId(), pin_code: pinCode, purpose: 'override' }
        ),
      });
      const pinJson = await readJson(pinRes);
      const pinData = apiData(pinJson);
      if (!pinRes.ok || !pinJson?.success || !pinData.valid) { setPinError(extractError(pinJson, cleanBadge ? 'Invalid Supervisor Badge QR. Please Try Again.' : 'Invalid PIN. Please Try Again.')); return; }
      const authorizer = pinData.staff;
      const authorizerName = authorizer?.display_name || 'Staff';
      const needsCompRole = ['award', 'void', 'rate_save', 'rate_toggle', 'rate_delete'].includes(pinContext.mode)
        || (pinContext.mode === 'pending_retry' && String(pinContext.payload?.url || '').includes('/comps/balances'));
      if (needsCompRole) {
        if (!authorizer?.role || !COMP_ROLES.includes(authorizer.role)) {
          setPinError(`Insufficient Permissions. ${authorizer?.role ? authorizer.role.charAt(0).toUpperCase() + authorizer.role.slice(1) : 'Staff'} Role Cannot Perform This Action. Requires Owner, Manager, Or Dual Rate.`);
          return;
        }
      }
      const ctx = pinContext; setPinContext(null); setPinCode('');
      if (ctx.mode === 'award') await executeAwardComp(authorizer, authorizerName, ctx.idempotencyKey);
      else if (ctx.mode === 'redeem') await executeRedeemComp(authorizer, authorizerName, ctx.idempotencyKey);
      else if (ctx.mode === 'void') await executeVoidComp(ctx.payload, authorizer, authorizerName);
      else if (ctx.mode === 'rate_save') await executeSaveRate(ctx.payload, authorizer);
      else if (ctx.mode === 'rate_toggle') await executeToggleRate(ctx.payload, authorizer);
      else if (ctx.mode === 'rate_delete') await executeDeleteRate(ctx.payload, authorizer);
      else if (ctx.mode === 'pending_retry' && ctx.payload?.id) {
        const vid = getVenueId();
        const retryRes = await retryPendingAction(vid, ctx.payload.id, {
          extraHeaders: buildOverrideHeaders(authorizer),
          extraBody: { authorized_by: authorizerName, authorized_pin: true, override_staff_session: authorizer },
        });
        if (retryRes.ok) {
          setToast({ type: 'success', text: retryRes.resolvedReplay ? `Already Synced: ${ctx.payload.label}` : `Synced: ${ctx.payload.label}` });
          await handlePendingActionSynced(retryRes);
        } else {
          setToast({ type: 'error', text: retryRes.error || 'Retry Failed' });
        }
      }
    } catch (err) {
      console.warn('PIN authorization error:', err);
      setPinError('Network Error. Please Try Again.');
    } finally { verifyingRef.current = false; setVerifying(false); }
  };

  // Supervisor Badge QR scan approves open Comp PIN modal directly
  const handlePinAuthorizeRef = useRef(handlePinAuthorize);
  handlePinAuthorizeRef.current = handlePinAuthorize;
  useEffect(() => {
    if (!pinContext) return undefined;
    const onBadgeScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isStaffBadgeScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      handlePinAuthorizeRef.current?.(code);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onBadgeScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onBadgeScan);
  }, [pinContext]);

  const handleSaveExpiryPolicy = async () => {
    const venueId = getVenueId();
    if (!venueId || !canManageExpiry) return;
    setExpiryBusy('policy');
    try {
      const res = await commanderFetch('/api/commander/comps/expiry', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, comp_expiry_days: parseInt(expiryPolicyDays, 10) || 0, comp_expiry_warning_days: parseInt(expiryWarningDays, 10) || 14 }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) { setToast({ type: 'error', text: extractError(json, `Failed To Save Policy (${res.status})`) }); return; }
      const d = apiData(json);
      if (d?.report_truncated) {
        setExpiryReport(null); setExpiryError(d.warning || 'Policy Saved, But Aging Report Exceeded Row Limit');
        setToast({ type: 'success', text: json.message || 'Policy Saved, But Aging Report Exceeded Row Limit' });
      } else {
        setExpiryError(''); setExpiryReport(d); setToast({ type: 'success', text: json.message || 'Comp Expiry Policy Saved' });
      }
    } catch { setToast({ type: 'error', text: 'Failed To Save Comp Expiry Policy. Check Your Connection.' }); }
    finally { setExpiryBusy(''); }
  };

  const handleSendExpiryWarnings = async () => {
    const venueId = getVenueId();
    if (!venueId || !canManageExpiry || !expiryReport) return;
    const count = asNumber(expiryReport.expiring_soon_count, 0);
    const amt = asNumber(expiryReport.expiring_soon_amount, 0);
    const ok = await requestConfirm({
      title: 'Send Expiry Warnings',
      message: `Send Comp Expiry Warning Notifications To ${count} Member${count === 1 ? '' : 's'} Holding $${amt.toFixed(2)} Expiring Soon? Members Already Warned In This Window Will Be Skipped.`,
      confirmLabel: 'Send Warnings', cancelLabel: 'Cancel', variant: 'warning',
    });
    if (!ok) return;
    setExpiryBusy('warnings');
    try {
      const res = await commanderFetch('/api/commander/comps/expiry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, action: 'send_warnings' }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) { setToast({ type: 'error', text: extractError(json, `Failed To Send Warnings (${res.status})`) }); return; }
      setToast({ type: 'success', text: json.message || 'Expiry Warnings Sent' });
      await loadExpiryReport();
    } catch { setToast({ type: 'error', text: 'Failed To Send Expiry Warnings. Check Your Connection.' }); }
    finally { setExpiryBusy(''); }
  };

  const handleExpireInactiveComps = async () => {
    const venueId = getVenueId();
    if (!venueId || !canManageExpiry || !expiryReport) return;
    const count = asNumber(expiryReport.eligible_expiry_count, 0);
    const amt = asNumber(expiryReport.eligible_expiry_amount, 0);
    const ok = await requestConfirm({
      title: 'Expire Inactive Comps',
      message: `Zero Out $${amt.toFixed(2)} Across ${count} Inactive Member${count === 1 ? '' : 's'} Under The ${expiryReport.policy?.comp_expiry_days || 0}-Day Policy? Every Expiration Is Recorded In The Comp Log And Audit Trail.`,
      confirmLabel: 'Expire Inactive Comps', cancelLabel: 'Cancel', variant: 'danger',
    });
    if (!ok) return;
    setExpiryBusy('expire');
    try {
      const res = await commanderFetch('/api/commander/comps/expiry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, action: 'expire_inactive' }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) { setToast({ type: 'error', text: extractError(json, `Failed To Expire Comps (${res.status})`) }); return; }
      setToast({ type: 'success', text: json.message || 'Inactive Comps Expired' });
      broadcastChange('members'); await fetchData();
    } catch { setToast({ type: 'error', text: 'Failed To Expire Inactive Comps. Check Your Connection.' }); }
    finally { setExpiryBusy(''); }
  };

  const resetIssueFlow = () => { setSelectedCategory(null); setCompAmount(''); setMembershipCost(''); setCompNotes(''); setCompLocation(''); setTimeMinutes(''); setAwarded(false); setAwardError(''); setLastAwardData(null); };
  const resetRedeemFlow = () => { setRedeemCategory(null); setRedeemAmount(''); setRedeemLocation(''); setRedeemNotes(''); setRedeemedVoucher(null); setRedeemError(''); };
  const clearSelectedMember = () => { setSelectedMember(null); setSearchQuery(''); setSearchResults([]); setSearchedQuery(''); resetIssueFlow(); resetRedeemFlow(); };

  const voidedIdsSet = useMemo(() => new Set(voidedIds.map(String)), [voidedIds]);
  const exportLogCsv = () => {
    if (compLog.length === 0) return;
    const headers = ['Date', 'Member', 'Type', 'Category', 'Amount', 'Reason', 'Authorized By', 'Status'];
    const csvRows = [headers.map(escapeCsvCell).join(',')];
    compLog.forEach(t => {
      const isVoided = t.is_voided || t.type === 'void' || voidedIdsSet.has(String(t.id));
      csvRows.push([
        t.created_at ? new Date(t.created_at).toISOString() : '', t.member_name || 'Member', t.type || 'award',
        t.comp_category || 'cash_bonus', Number(t.amount || 0).toFixed(2), t.reason || '', t.authorized_by || '',
        t.type === 'void' ? 'Void Entry' : isVoided ? 'Voided' : 'Active',
      ].map(escapeCsvCell).join(','));
    });
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `comp-log-${businessDateKey()}.csv`; a.click(); URL.revokeObjectURL(url);
  };

  const issueDisabled = (() => {
    if (awarding || !selectedMember || !selectedCategory) return true;
    if (selectedCategory === 'free_membership') return !compAmount || !membershipCost || parseFloat(membershipCost) < 0;
    if (selectedCategory === 'free_time') return !timeMinutes || parseInt(timeMinutes, 10) <= 0;
    if (selectedCategory === 'free_food') return !compLocation.trim() || !compAmount || parseFloat(compAmount) <= 0;
    return !compAmount || parseFloat(compAmount) <= 0;
  })();

  const memberCompBalance = asNumber(selectedMember?.comp_balance, 0);
  const parsedRedeemAmt = parseFloat(redeemAmount);
  const redeemExceedsBalance = Number.isFinite(parsedRedeemAmt) && parsedRedeemAmt > memberCompBalance;
  const cashTimeUnavailable = redeemCategory === 'cash_time' && settingsLoaded && timeBillingRate <= 0;
  const redeemDisabled = redeeming || !selectedMember || !redeemCategory || !Number.isFinite(parsedRedeemAmt) || parsedRedeemAmt <= 0 || redeemExceedsBalance || cashTimeUnavailable;

  const pinModalMeta = (() => {
    if (!pinContext) return null;
    if (pinContext.mode === 'award') return { title: 'Manager PIN Required', subtitle: `Authorize ${COMP_CATEGORIES.find(c => c.key === selectedCategory)?.label || 'Comp'} For ${selectedMember?.first_name || ''} ${selectedMember?.last_name || ''}`, accent: '#1054AE', cta: 'Authorize' };
    if (pinContext.mode === 'redeem') return { title: 'Staff PIN Required', subtitle: `Redeem $${Number(parsedRedeemAmt || 0).toFixed(2)} ${REDEMPTION_CATEGORIES.find(c => c.key === redeemCategory)?.label || 'Comp'} For ${selectedMember?.first_name || ''} ${selectedMember?.last_name || ''}`, accent: '#0C55C0', cta: 'Confirm Redemption' };
    if (pinContext.mode === 'void') {
      const { logEntry, actionLabel } = pinContext.payload || {};
      return { title: `${actionLabel || 'Void'} Comp`, subtitle: logEntry?.type === 'redeem' ? `Return $${Math.abs(asNumber(logEntry?.amount, 0)).toFixed(2)} To ${logEntry?.member_name || 'Member'} (Reverses This Redemption)` : `Reverse $${Math.abs(asNumber(logEntry?.amount, 0)).toFixed(2)} From ${logEntry?.member_name || 'Member'}`, accent: '#EF4444', cta: actionLabel || 'Void' };
    }
    if (pinContext.mode === 'rate_delete') return { title: 'Manager PIN Required', subtitle: `Delete Comp Rate "${pinContext.payload?.name || ''}"`, accent: '#EF4444', cta: 'Delete Rate' };
    if (pinContext.mode === 'rate_toggle') return { title: 'Manager PIN Required', subtitle: `${pinContext.payload?.is_active === false ? 'Enable' : 'Disable'} Comp Rate "${pinContext.payload?.name || ''}"`, accent: '#0C55C0', cta: pinContext.payload?.is_active === false ? 'Enable Rate' : 'Disable Rate' };
    if (pinContext.mode === 'pending_retry') return { title: 'Manager PIN Required', subtitle: `Re-Authorize Queued Action: ${pinContext.payload?.label || 'Pending Action'}`, accent: '#1054AE', cta: 'Authorize & Retry' };
    return { title: 'Manager PIN Required', subtitle: 'Authorize Comp Rate Configuration Change', accent: '#0C55C0', cta: 'Authorize' };
  })();

  const handlePendingActionSynced = async (result) => {
    const syncedData = apiData(result?.json);
    if (selectedMember?.id) {
      if (syncedData && String(syncedData.member_id || '') === String(selectedMember.id) && syncedData.new_balance !== undefined && syncedData.new_balance !== null) {
        setSelectedMember((prev) => prev ? { ...prev, comp_balance: asNumber(syncedData.new_balance, prev.comp_balance), time_balance_minutes: syncedData.new_time_balance ?? prev.time_balance_minutes } : prev);
      } else {
        try {
          const mRes = await commanderFetch(`/api/commander/members/${encodeURIComponent(selectedMember.id)}`);
          const mJson = await readJson(mRes);
          const refreshed = apiData(mJson).member || mJson?.member;
          if (mRes.ok && refreshed?.id) setSelectedMember((prev) => (prev && String(prev.id) === String(refreshed.id) ? { ...prev, ...refreshed } : prev));
        } catch { /* non-fatal member refresh */ }
      }
    }
    await fetchData();
  };

  const tabCtx = {
    stats, timeBillingRate, autoCompRate, expiryReport, expiryLoading, canManageExpiry, expiryError, loadExpiryReport,
    expiryPolicyDays, setExpiryPolicyDays, expiryWarningDays, setExpiryWarningDays, expiryBusy, handleSaveExpiryPolicy,
    handleSendExpiryWarnings, handleExpireInactiveComps, loading, topEarners, setSelectedMember, setTab, resetRedeemFlow,
    awardError, setAwardError, awarded, lastAwardData, printCompReceipt, resetIssueFlow, selectedMember, searchQuery,
    setSearchQuery, searching, searchResults, searchedQuery, setSearchResults, clearSelectedMember, selectedCategory,
    setSelectedCategory, compAmount, setCompAmount, membershipCost, setMembershipCost, timeMinutes, setTimeMinutes,
    membershipPlans, compLocation, setCompLocation, compNotes, setCompNotes, openPinModal, issueDisabled, awarding,
    redeemError, setRedeemError, redeemedVoucher, setRedeemedVoucher, printRedemptionVoucher, memberCompBalance, redeemCategory, setRedeemCategory,
    redeemAmount, setRedeemAmount, parsedRedeemAmt, redeemExceedsBalance, cashTimeUnavailable, redeemLocation, setRedeemLocation,
    redeemNotes, setRedeemNotes, redeemDisabled, redeeming, logSearch, setLogSearch, logDateFrom, setLogDateFrom, logDateTo,
    setLogDateTo, exportLogCsv, compLog, logFilter, setLogFilter, logTotal, voidedIdsSet, voidingId, logLimit, setLogLimit,
    router, setRateForm, setRateModalOpen, ratesLoading, compRates, venueTimeZone, successOverlay, pinContext, pinModalMeta,
    pinCode, setPinCode, pinError, setPinError, verifying, setPinContext, handlePinAuthorize, rateModalOpen, rateForm, rateSaving,
    syncVenueId, fetchData, setToast,
  };

  return (
    <CommanderLayout title="Comp System" backHref="/commander/dashboard?card=displays">
      <>
        <SEOHead title="Commander - Comps & Rewards" description="Club Commander Poker Room Management Tool." noindex={true} />
        <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
          {(successOverlay || pinContext || rateModalOpen) && <CompsModals ctx={tabCtx} />}

          <PageBar
            title="Comp System"
            summary="Manage Player Comps And Rewards. Dashboard Shows Venue Totals And Top Balances, Issue Comp Awards Comps With Manager PIN, Redeem Spends Comp Balances For Vouchers Or Table Time, Comp Log Audits Every Entry, And Rates Configures Earn Rules."
            steps={COMPS_HELP_STEPS}
            className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
          >
            <span className="text-xs px-2 py-0.5 rounded-full bg-[#1054AE]/20 text-[#F2F7FF] font-medium">
              ${autoCompRate.toFixed(2)}/hr Rake-Back
            </span>
            {syncVenueId && <AutomationPauseBanner venueId={syncVenueId} staff={staffRole} onNotify={setToast} />}
            {syncVenueId && <PrintQueueAlertDrawer venueId={syncVenueId} onNotify={setToast} />}
            <button onClick={fetchData} className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42] ml-auto" aria-label="Refresh Comps">
              <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
            </button>
          </PageBar>

          <div className="bg-[#0A1829] border-b border-[#445E77] px-4 flex gap-1 overflow-x-auto">
            {TABS.map(t => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={`px-3 py-3 text-sm font-medium flex items-center gap-1.5 border-b-2 -mb-px whitespace-nowrap ${
                  tab === t.key ? 'text-[#F2F7FF] border-[#1054AE]' : 'text-[#BDD0E2] border-transparent'
                }`}
              >
                <t.icon className="w-4 h-4" /> {t.label}
              </button>
            ))}
          </div>

          <div className="p-4 max-w-3xl mx-auto">
            {syncVenueId && (
              <PendingSyncBanner
                venueId={syncVenueId}
                onSynced={handlePendingActionSynced}
                onReauthorizeRetry={(item) => openPinModal('pending_retry', item)}
                onNotify={setToast}
              />
            )}
            {loadError && <div className="mb-4"><LoadError message={loadError} onRetry={() => fetchData()} /></div>}

            {tab === 'dashboard' && <CompsDashboardTab ctx={tabCtx} />}
            {tab === 'issue' && <CompsIssueTab ctx={tabCtx} />}
            {tab === 'redeem' && <CompsRedeemTab ctx={tabCtx} />}
            {tab === 'log' && <CompsLogTab ctx={tabCtx} />}
            {tab === 'rates' && <CompsRatesTab ctx={tabCtx} />}
          </div>
        </div>
      </>

      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999, padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444', color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', gap: 8, maxWidth: 380,
        }}>
          <span>{toast.text}</span>
          <button
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8 }}
          >
            ×
          </button>
        </div>
      )}
      <ConfirmDialog />
    </CommanderLayout>
  );
}
