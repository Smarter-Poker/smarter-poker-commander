/**
 * Texas Time Billing
 * /commander/time-billing
 * Session-based time charges for cash games (Texas cardroom model)
 * - Live Table/Seat picker + searchable Member picker with prepaid time balance
 * - Start, Pause, Resume, Meal Break, Add Time, and Stop session controls
 * - Low-balance & expiring-soon prepaid time alerts
 * - PIN-gated Stop & idempotent Payment recording with Cash/Card/Time Balance/Comp tender
 * - Clean HTML-escaped 80mm thermal receipts
 */
import useClubBranding from '../../src/lib/commander/useClubBranding';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  DollarSign,
  Clock,
  Loader2,
  Package,
  Trash2,
  Save,
  RefreshCw,
  Play,
  Pause,
  Coffee,
  StopCircle,
  CreditCard,
  X,
  Search,
  UserCheck,
  AlertTriangle,
  Printer,
  PlusCircle,
  Lock,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { CASH_TX_PAYMENT_METHOD_OPTIONS } from '../../src/lib/commander/paymentMethods';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffData, getStaffSession, getVenueId } from '../../src/lib/commander/clientAuth';
import { hasRole, CASHIER_ROLES, MANAGER_ROLES } from '../../src/lib/commander/roleGuard';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { SatinButton, SatinChip, SatinDialog } from '../../src/components/commander/shared/Satin';
import { buildTimeBillingThermalPayload } from '../../src/lib/commander/timeBillingReceipt';
import { autoPrintReceipt, receiptLogoHtml } from '../../src/lib/commander/receiptTemplates';
import useClientNow from '../../src/hooks/useClientNow';
import useDebounce from '../../src/hooks/useDebounce';
import { apiData, asArray, asNumber, readJson } from '../../src/lib/commander/apiShape';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../src/lib/commander/hardwareWedge';
import dynamic from 'next/dynamic';
const TimeScanActionBar = dynamic(() => import('../../src/components/commander/time/TimeScanActionBar'), { ssr: false });

const ACTIVE_STATUSES = ['active', 'paused', 'meal_break'];

const PAYMENT_METHODS = CASH_TX_PAYMENT_METHOD_OPTIONS
  .filter((opt) => opt.value === 'cash' || opt.value === 'card' || opt.value === 'comp')
  .map((opt) => ({ key: opt.value, label: opt.label }))
  .concat({ key: 'time_balance', label: 'Time Balance' });

function extractError(json, fallback = 'Request Failed. Please Try Again.') {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getBillableElapsedMs(session, nowMs) {
  if (!session?.started_at) return 0;
  const startedMs = new Date(session.started_at).getTime();
  if (!Number.isFinite(startedMs)) return 0;
  const refMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const priorPausedMs = (Number(session.total_paused_minutes) || 0) * 60000;
  const openPausedMs = session.paused_at
    ? Math.max(0, refMs - new Date(session.paused_at).getTime())
    : 0;
  return Math.max(0, refMs - startedMs - priorPausedMs - openPausedMs);
}

function formatMinutesLabel(totalMins) {
  const mins = Math.max(0, Math.floor(Number(totalMins) || 0));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatDuration(session, nowMs) {
  if (!session?.started_at) return '0m';
  const elapsedMins = Math.floor(getBillableElapsedMs(session, nowMs) / 60000);
  return formatMinutesLabel(elapsedMins);
}

function formatMoney(n) {
  const num = Number(n);
  return '$' + (Number.isFinite(num) ? num : 0).toFixed(2);
}

function calculateCharge(session, fallbackRate, nowMs) {
  const rate = Number(session?.rate_per_hour) || Number(fallbackRate) || 0;
  if (!session?.started_at || rate <= 0) return 0;
  const hours = getBillableElapsedMs(session, nowMs) / 3600000;
  if (hours <= 0) return 0;
  const halfHours = Math.ceil(hours * 2);
  return Math.round(((halfHours / 2) * rate) * 100) / 100;
}

function getPrepaidRemainingMinutes(session, nowMs) {
  const allocated = (Number(session?.time_allocated_minutes) || 0) + (Number(session?.time_added_minutes) || 0);
  if (allocated <= 0) return null;
  const elapsedMins = Math.floor(getBillableElapsedMs(session, nowMs) / 60000);
  return Math.max(0, allocated - elapsedMins);
}

function makeIdempotencyKey(prefix, sessionId) {
  return `${prefix}_${sessionId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export default function TimeBilling() {
  const { clubName: receiptClubName, logoUrl: receiptClubLogo } = useClubBranding();
  useEffect(() => { busEmit.sessionStart('commander-time-billing'); }, []);
  const router = useRouter();

  const [sessions, setSessions] = useState([]);
  const [tables, setTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [stopping, setStopping] = useState(null);
  const [actionBusyId, setActionBusyId] = useState(null);

  // Payment modal state
  const [payModal, setPayModal] = useState(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');
  const [payIdemKey, setPayIdemKey] = useState('');
  const [paying, setPaying] = useState(false);

  // Start session + searchable member picker state
  const [startForm, setStartForm] = useState({
    player_name: '',
    member_id: null,
    member_time_balance: 0,
    table_number: '',
    seat_number: '',
    allocate_minutes: '',
  });
  const [memberResults, setMemberResults] = useState([]);
  const [memberSearching, setMemberSearching] = useState(false);
  const [showMemberDropdown, setShowMemberDropdown] = useState(false);
  const [starting, setStarting] = useState(false);
  const [scannedTimeMember, setScannedTimeMember] = useState(null);
  const debouncedPlayerQuery = useDebounce(startForm.player_name, 250);

  const [now, setNow] = useClientNow({ asNumber: true });
  const [filter, setFilter] = useState('active');
  const [pricingSaving, setPricingSaving] = useState(false);
  const [pricingDirty, setPricingDirty] = useState(false);
  const [pricing, setPricing] = useState({
    time_billing_rate: 0,
    auto_comp_rate: 0,
    bulk_time_packages: [],
  });
  const [rateInput, setRateInput] = useState('0');
  const [autoCompInput, setAutoCompInput] = useState('0');

  // Membership plans state
  const [memberPlans, setMemberPlans] = useState([]);
  const [memberSaving, setMemberSaving] = useState(null);
  const [memberDirty, setMemberDirty] = useState({});

  // PIN verification state
  const [pinStep, setPinStep] = useState(false);
  const [pinDigits, setPinDigits] = useState('');
  const [pinError, setPinError] = useState('');
  const [pinVerifying, setPinVerifying] = useState(false);
  const [verifiedStaff, setVerifiedStaff] = useState(null);
  const [pendingAction, setPendingAction] = useState(null);
  const [pinCacheExpiry, setPinCacheExpiry] = useState(0);

  // Toast notification state
  const [toast, setToast] = useState(null);

  // Memoized venueId for Supabase sync
  const [syncVenueId] = useState(() => getVenueId());
  const fetchSeqRef = useRef(0);
  const pricingSavingRef = useRef(false);
  const pinVerifyingRef = useRef(false);
  const pinDigitsRef = useRef('');
  const actionBusyRef = useRef(null);
  const stoppingRef = useRef(null);
  const startingRef = useRef(false);
  const payingRef = useRef(false);
  const memberSavingRef = useRef(null);

  // Auth guard on mount (never return router.replace from useEffect)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!getStaffSession()) {
      router.replace('/commander/login');
    }
  }, [router]);

  // Toast auto-dismiss
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // Hardware Bluetooth / USB QR wedge listener: fills member into Start Session form
  // Ignored when a modal (PIN / Payment) is open or another handler already prevented default.
  useEffect(() => {
    if (!syncVenueId || pinStep || payModal) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: syncVenueId, record_visit: false }),
        });
        const json = await readJson(res);
        const scanned = apiData(json).member;
        if (res.ok && json?.success && scanned?.id) {
          const fullName = `${scanned.first_name || ''} ${scanned.last_name || ''}`.trim() || 'Member';
          setScannedTimeMember(scanned);
          setStartForm((prev) => ({
            ...prev,
            player_name: fullName,
            member_id: scanned.id,
            member_time_balance: Number(scanned.time_balance_minutes) || 0,
          }));
          setShowMemberDropdown(false);
          setMemberResults([]);
          setToast({ type: 'success', text: `Loaded ${fullName} For Time Session` });
        } else {
          setToast({ type: 'error', text: extractError(json, 'Member Card Not Found') });
        }
      } catch {
        setToast({ type: 'error', text: 'Could Not Verify Member Card' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [syncVenueId, pinStep, payModal]);

  const isPinCached = () => verifiedStaff && Date.now() < pinCacheExpiry;
  const lockPin = () => { setVerifiedStaff(null); setPinCacheExpiry(0); };

  const fetchData = useCallback(async (signal = undefined) => {
    const venueId = getVenueId();
    if (!venueId) {
      setLoading(false);
      return;
    }
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const seq = ++fetchSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === fetchSeqRef.current;
    const fetchOpts = validSignal ? { signal: validSignal } : {};
    try {
      // Fetch tables for the live Table/Seat picker (non-fatal)
      try {
        const tabRes = await commanderFetch(`/api/commander/tables?venue_id=${venueId}`, fetchOpts);
        if (tabRes.ok) {
          const tabJson = await readJson(tabRes);
          if (!isCurrent()) return;
          if (tabJson?.success) {
            const tabObj = apiData(tabJson);
            const tablesArr = Array.isArray(tabJson.data) ? tabJson.data : asArray(tabObj.tables);
            setTables(tablesArr);
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
        /* non-fatal */
      }

      const sRes = await commanderFetch(`/api/commander/time-billing/sessions?venue_id=${venueId}`, fetchOpts);
      const sJson = await readJson(sRes);
      if (!isCurrent()) return;
      if (!sRes.ok || sJson?.success === false) {
        setLoadError(extractError(sJson, `Failed To Load Time Billing Sessions (${sRes.status})`));
        return;
      }
      setLoadError('');
      setSessions(asArray(sJson?.data));
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
      console.warn('Time billing load error:', err);
      setLoadError('Unable To Load Time Billing Sessions. Check Your Connection.');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchData(controller.signal);
    const i = setInterval(() => { fetchData(controller.signal); }, 30000);
    return () => {
      controller.abort();
      clearInterval(i);
    };
  }, [fetchData]);

  // Cross-tab + cross-device real-time sync (wrapped so AbortSignal is never passed as arg)
  useCommanderSync(syncVenueId, () => fetchData(), { entities: ['tables', 'settings', 'members'] });

  // Live clock tick every 5 seconds so session durations and charges update smoothly
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(i);
  }, [setNow]);

  // Load pricing settings & membership plans
  useEffect(() => {
    if (!getStaffSession()) return undefined;
    const controller = new AbortController();
    const { signal } = controller;

    const loadPricing = async () => {
      try {
        const res = await commanderFetch('/api/commander/settings', { signal });
        const json = await readJson(res);
        if (!signal.aborted && res.ok && json?.success) {
          const d = apiData(json);
          const rate = asNumber(d.time_billing_rate, 0);
          const comp = asNumber(d.auto_comp_rate, 0);
          setPricing(prev => ({
            time_billing_rate: rate,
            auto_comp_rate: comp,
            bulk_time_packages: Array.isArray(d.bulk_time_packages) ? d.bulk_time_packages : prev.bulk_time_packages,
          }));
          setRateInput(String(rate));
          setAutoCompInput(String(comp));
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
        /* non-fatal */
      }
    };

    const loadMemberPlans = async () => {
      try {
        const venueId = getVenueId();
        if (!venueId) return;
        const res = await commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}&include_inactive=true`, { signal });
        const json = await readJson(res);
        if (!signal.aborted && res.ok && json?.success) {
          setMemberPlans(asArray(apiData(json).plans));
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
        /* non-fatal */
      }
    };

    loadPricing();
    loadMemberPlans();
    return () => { controller.abort(); };
  }, []);

  // Debounced member search for Start Session picker
  useEffect(() => {
    if (startForm.member_id) {
      setMemberResults([]);
      return undefined;
    }
    const q = (debouncedPlayerQuery || '').trim();
    if (q.length < 2) {
      setMemberResults([]);
      return undefined;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const runSearch = async () => {
      setMemberSearching(true);
      try {
        const venueId = getVenueId();
        const res = await commanderFetch(
          `/api/commander/members/search?q=${encodeURIComponent(q)}&limit=6${venueId ? `&venue_id=${venueId}` : ''}`,
          { signal }
        );
        const json = await readJson(res);
        if (!signal.aborted && res.ok && json?.success) {
          setMemberResults(asArray(json.data));
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
        if (!signal.aborted) setMemberResults([]);
      } finally {
        if (!signal.aborted) setMemberSearching(false);
      }
    };
    runSearch();
    return () => { controller.abort(); };
  }, [debouncedPlayerQuery, startForm.member_id]);

  // Save pricing settings
  const savePricing = async () => {
    if (pricingSaving || pricingSavingRef.current) return;
    const parsedRate = parseFloat(rateInput);
    const parsedComp = parseFloat(autoCompInput);
    if (!Number.isFinite(parsedRate) || parsedRate < 0 || parsedRate > 500) {
      setToast({ type: 'error', text: 'Enter A Valid Hourly Time Rate Between $0 And $500.' });
      return;
    }
    if (!Number.isFinite(parsedComp) || parsedComp < 0 || parsedComp > 100) {
      setToast({ type: 'error', text: 'Enter A Valid Auto-Comp Rate.' });
      return;
    }
    pricingSavingRef.current = true;
    setPricingSaving(true);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          time_billing_rate: parsedRate,
          auto_comp_rate: parsedComp,
          bulk_time_packages: pricing.bulk_time_packages,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Failed To Save Pricing (${res.status})`) });
        return;
      }
      setPricing(p => ({ ...p, time_billing_rate: parsedRate, auto_comp_rate: parsedComp }));
      setPricingDirty(false);
      setToast({ type: 'success', text: 'Time Billing Pricing Saved' });
      broadcastChange('settings');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Failed To Save Pricing. Check Your Connection.' });
    } finally {
      pricingSavingRef.current = false;
      setPricingSaving(false);
    }
  };

  // PIN gate: request PIN before a financial action
  const requestPinFor = (type, session = null) => {
    if (type === 'payment') {
      if (paying || payingRef.current) return;
      if (!payAmount || parseFloat(payAmount) <= 0) {
        setToast({ type: 'error', text: 'Enter A Valid Payment Amount' });
        return;
      }
    }
    if (isPinCached()) {
      setPendingAction({ type, session });
      if (type === 'payment') {
        doRecordPayment(verifiedStaff);
      } else if (type === 'stop') {
        doStopSession(session?.id, verifiedStaff);
      }
      return;
    }
    pinDigitsRef.current = '';
    setPinDigits('');
    setPinError('');
    setPendingAction({ type, session });
    setPinStep(true);
  };

  // PIN gate: verify then execute pending action (always reads JSON before checking res.ok)
  const verifyPinAndExecute = async (digits) => {
    const clean = String(digits ?? pinDigitsRef.current).replace(/\D/g, '');
    if (clean.length < 4 || clean.length > 6 || pinVerifying || pinVerifyingRef.current) return;
    pinVerifyingRef.current = true;
    setPinVerifying(true);
    setPinError('');
    try {
      const venueId = getVenueId();
      const pinRes = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, pin_code: clean, purpose: 'override' }),
      });
      const pinJson = await readJson(pinRes);
      const pinData = apiData(pinJson);

      if (pinRes.status >= 500) {
        setPinError(extractError(pinJson, 'Unable To Reach Verification Service. Please Try Again.'));
        return;
      }

      if (pinRes.status === 429) {
        setPinError(extractError(pinJson, 'Too Many Attempts, Try Again Later'));
        pinDigitsRef.current = '';
        setPinDigits('');
        return;
      }

      if (!pinRes.ok || !pinJson?.success || !pinData.valid) {
        setPinError(extractError(pinJson, 'Invalid PIN'));
        pinDigitsRef.current = '';
        setPinDigits('');
        return;
      }

      const staffObj = pinData.staff;
      if (!hasRole(staffObj, CASHIER_ROLES)) {
        setPinError('Insufficient Role Permissions');
        pinDigitsRef.current = '';
        setPinDigits('');
        return;
      }

      const terminalStaff = getStaffData();
      const canCacheStaff = !hasRole(staffObj, MANAGER_ROLES) || hasRole(terminalStaff, MANAGER_ROLES);
      if (canCacheStaff) {
        setVerifiedStaff(staffObj);
        setPinCacheExpiry(Date.now() + 5 * 60 * 1000);
      } else {
        setVerifiedStaff(null);
        setPinCacheExpiry(0);
      }
      pinDigitsRef.current = '';
      setPinDigits('');
      setPinStep(false);

      const action = pendingAction;
      setPendingAction(null);
      if (action?.type === 'payment') {
        await doRecordPayment(staffObj);
      } else if (action?.type === 'stop') {
        await doStopSession(action.session?.id, staffObj);
      }
    } catch (err) {
      console.warn('PIN verify error:', err);
      setPinError('Network Error. Please Try Again.');
    } finally {
      pinVerifyingRef.current = false;
      setPinVerifying(false);
    }
  };

  const handlePinDigit = (d) => {
    if (pinVerifying || pinVerifyingRef.current || pinDigitsRef.current.length >= 6) return;
    const next = pinDigitsRef.current + d;
    pinDigitsRef.current = next;
    setPinDigits(next);
    setPinError('');
  };

  useEffect(() => {
    if (!pinStep) return undefined;
    const onKeyDown = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        if (!pinVerifyingRef.current) {
          e.preventDefault();
          pinDigitsRef.current = '';
          setPinStep(false);
          setPinDigits('');
          setPinError('');
          setPendingAction(null);
        }
        return;
      }
      if (pinVerifyingRef.current) return;
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        if (pinDigitsRef.current.length < 6) {
          const next = pinDigitsRef.current + e.key;
          pinDigitsRef.current = next;
          setPinDigits(next);
          setPinError('');
        }
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        const next = pinDigitsRef.current.slice(0, -1);
        pinDigitsRef.current = next;
        setPinDigits(next);
        setPinError('');
      } else if (e.key === 'Delete') {
        e.preventDefault();
        pinDigitsRef.current = '';
        setPinDigits('');
        setPinError('');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (pinDigitsRef.current.length >= 4 && pinDigitsRef.current.length <= 6) {
          verifyPinAndExecute(pinDigitsRef.current);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinStep, pendingAction]);

  // Pause / Resume / Meal Break / Add Time action handler
  const handleSessionAction = async (session, action, extraBody = {}) => {
    if (!session?.id || actionBusyId === session.id || actionBusyRef.current) return;
    actionBusyRef.current = session.id;
    setActionBusyId(session.id);
    try {
      const res = await commanderFetch(`/api/commander/time-billing/sessions/${session.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extraBody }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Session Action Failed (${res.status})`) });
        return;
      }
      const actionLabels = {
        pause: 'Session Paused',
        resume: 'Session Resumed',
        meal_break: 'Meal Break Started',
        add_time: `Added ${extraBody.minutes || 60} Minutes`,
      };
      setToast({ type: 'success', text: `${session.player_name}: ${actionLabels[action] || 'Updated'}` });
      await fetchData();
      broadcastChange('tables');
    } catch (err) {
      console.warn('Session action error:', err);
      setToast({ type: 'error', text: 'Session Action Failed. Check Your Connection.' });
    } finally {
      actionBusyRef.current = null;
      setActionBusyId(null);
    }
  };

  // Atomic stop session — closes clock and calculates charge; does NOT double-post to cashier
  const doStopSession = async (sessionId, staff) => {
    if (!sessionId || stopping || stoppingRef.current) return;
    stoppingRef.current = sessionId;
    setStopping(sessionId);
    try {
      const res = await commanderFetch(`/api/commander/time-billing/sessions/${sessionId}/stop`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(staff?.sig ? { 'x-staff-override': JSON.stringify(staff) } : {}),
        },
        body: JSON.stringify({
          override_staff_session: staff?.sig ? staff : undefined,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Failed To Stop Session (${res.status})`) });
        return;
      }

      const updated = apiData(json);
      const charge = asNumber(updated.total_charge, 0);
      const paid = asNumber(updated.amount_paid, 0);
      const outstanding = Math.max(0, Math.round((charge - paid) * 100) / 100);

      printTimeBillingReceipt({
        player_name: updated.player_name,
        table_number: updated.table_number,
        seat_number: updated.seat_number,
        rate_per_hour: updated.rate_per_hour,
        duration_minutes: updated.duration_minutes,
        total_charge: charge,
        amount_paid: paid,
        type: 'session_stop',
        employee_name: updated.receipt_attribution?.employee_name,
        authorized_by: updated.receipt_attribution?.authorized_by,
        transaction_id: updated.id || sessionId,
      });

      setToast({
        type: 'success',
        text: outstanding > 0
          ? `Session Stopped. Balance Due: ${formatMoney(outstanding)}`
          : 'Session Stopped And Settled',
      });

      await fetchData();
      broadcastChange('tables');

      // If balance remains due, open Payment Modal immediately so staff can collect once
      if (outstanding > 0) {
        openPayModal(updated);
      }
    } catch (err) {
      console.warn('Stop session error:', err);
      setToast({ type: 'error', text: 'Failed To Stop Session. Check Your Connection.' });
    } finally {
      stoppingRef.current = null;
      setStopping(null);
    }
  };

  // Start a new time-billing session
  const handleStartSession = async () => {
    if (starting || startingRef.current) return;
    if (!startForm.player_name.trim()) {
      setToast({ type: 'error', text: 'Player Name Required' });
      return;
    }
    if (!(parseInt(startForm.table_number, 10) > 0)) {
      setToast({ type: 'error', text: 'Select A Table' });
      return;
    }
    if (!(parseInt(startForm.seat_number, 10) > 0)) {
      setToast({ type: 'error', text: 'Select A Seat' });
      return;
    }
    startingRef.current = true;
    setStarting(true);
    try {
      const payload = {
        player_name: startForm.player_name.trim(),
        member_id: startForm.member_id && !String(startForm.member_id).startsWith('wl-') ? startForm.member_id : undefined,
        table_number: startForm.table_number ? parseInt(startForm.table_number, 10) : null,
        seat_number: startForm.seat_number ? parseInt(startForm.seat_number, 10) : null,
        rate_per_hour: pricing.time_billing_rate > 0 ? pricing.time_billing_rate : undefined,
        time_allocated_minutes: startForm.allocate_minutes ? parseInt(startForm.allocate_minutes, 10) : undefined,
        deduct_prepaid: Boolean(startForm.member_id && startForm.allocate_minutes),
      };
      const res = await commanderFetch('/api/commander/time-billing/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Failed To Start Session (${res.status})`) });
        return;
      }
      setStartForm({
        player_name: '',
        member_id: null,
        member_time_balance: 0,
        table_number: '',
        seat_number: '',
        allocate_minutes: '',
      });
      setMemberResults([]);
      setShowMemberDropdown(false);
      setToast({ type: 'success', text: `Session Started For ${payload.player_name}` });
      await fetchData();
      broadcastChange('tables');
    } catch (err) {
      console.warn('Start session error:', err);
      setToast({ type: 'error', text: 'Failed To Start Session. Check Your Connection.' });
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };

  // Clean, HTML-escaped 80mm thermal receipt auto-print (Star TSP100III direct -> hidden iframe)
  const printTimeBillingReceipt = async (receipt) => {
    const isPayment = receipt.type === 'time_payment';
    const mins = Number(receipt.duration_minutes) || 0;
    const durationText = mins > 0 ? formatMinutesLabel(mins) : '0m';
    const amountVal = Number(receipt.total_charge || 0);
    const rateVal = Number(receipt.rate_per_hour || pricing.time_billing_rate || 0);
    const methodLabel = PAYMENT_METHODS.find(m => m.key === receipt.payment_method)?.label || 'Cash';
    const safePlayer = escapeHtml(receipt.player_name || 'Guest');
    const safeTable = escapeHtml(receipt.table_number || '-');
    const safeSeat = escapeHtml(receipt.seat_number || '-');
    const safeStaff = escapeHtml(receipt.employee_name || receipt.staff_name || '');
    const safeAuthorization = escapeHtml(receipt.authorized_by || '');
    const safeTransaction = escapeHtml(receipt.transaction_id || '');
    const safeMethod = escapeHtml(methodLabel);

    const html = `<!DOCTYPE html><html><head><title>Time Billing Receipt</title>
<style>
  @page { margin: 0; size: 80mm auto; }
  body { font-family: 'Courier New', monospace; margin: 0; padding: 0; color: #000; }
  .receipt { width: 72mm; padding: 4mm; margin: 0 auto; }
  .center { text-align: center; }
  .bold { font-weight: bold; }
  .big { font-size: 24px; }
  .med { font-size: 14px; }
  .sm { font-size: 11px; }
  .divider { border-top: 1px dashed #000; margin: 3mm 0; }
  .row { display: flex; justify-content: space-between; margin: 1mm 0; }
</style></head><body>
<div class="receipt">
  ${receiptLogoHtml(receiptClubLogo)}
  <div class="center bold med">${escapeHtml(receiptClubName)}</div>
  <div class="center sm">${isPayment ? 'Time Billing Payment Receipt' : 'Time Billing Session Summary'}</div>
  <div class="divider"></div>
  <div class="row sm"><span>Player:</span><span class="bold">${safePlayer}</span></div>
  <div class="row sm"><span>Table / Seat:</span><span class="bold">T${safeTable} S${safeSeat}</span></div>
  <div class="divider"></div>
  <div class="row sm"><span>Duration:</span><span class="bold">${escapeHtml(durationText)}</span></div>
  <div class="row sm"><span>Rate:</span><span>$${rateVal.toFixed(2)}/hr</span></div>
  ${isPayment ? `<div class="row sm"><span>Method:</span><span class="bold">${safeMethod}</span></div>` : ''}
  <div class="divider"></div>
  <div class="center bold big">$${amountVal.toFixed(2)}</div>
  <div class="center sm bold">${isPayment ? 'AMOUNT PAID' : 'AMOUNT DUE'}</div>
  ${safeTransaction ? `<div class="row sm"><span>Transaction #:</span><span>${safeTransaction}</span></div>` : ''}
  ${safeStaff ? `<div class="row sm"><span>Employee:</span><span class="bold">${safeStaff}</span></div>` : ''}
  ${safeAuthorization ? `<div class="row sm"><span>Authorized By:</span><span class="bold">${safeAuthorization}</span></div>` : ''}
  <div class="divider"></div>
  <div class="sm center" style="opacity:0.7">${escapeHtml(new Date().toLocaleString())}</div>
  <div class="sm center" style="opacity:0.5;margin-top:1mm">Smarter.Poker Club Commander</div>
</div></body></html>`;

    const thermalReceipts = [buildTimeBillingThermalPayload({
      receipt, venueName: receiptClubName, venueLogoUrl: receiptClubLogo,
      durationText, rate: rateVal, amount: amountVal, methodLabel,
    })];

    const res = await autoPrintReceipt({
      html,
      thermalReceipts,
      title: 'Time Billing Receipt',
      role: 'cage',
      receiptKind: 'cashier',
      openDrawer: isPayment ? undefined : false,
      playerName: receipt.player_name || '',
      amount: `$${amountVal.toFixed(2)}`,
    });
    if (!res.printed) {
      setToast({ type: 'error', text: 'Could Not Auto-Print Receipt. Check Printer Settings.' });
    }
  };

  // Record payment with double-submit lock + server idempotency + cashier reconciliation
  const doRecordPayment = async (staff) => {
    if (!payModal || !payAmount || paying || payingRef.current) return;
    const numericAmount = parseFloat(payAmount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setToast({ type: 'error', text: 'Valid Payment Amount Required' });
      return;
    }

    payingRef.current = true;
    setPaying(true);
    try {
      const idemKey = payIdemKey || makeIdempotencyKey('tb_pay', payModal.id);
      const headers = { 'Content-Type': 'application/json' };
      if (staff && typeof staff === 'object' && staff.sig) {
        headers['x-staff-override'] = JSON.stringify(staff);
      }
      const res = await commanderFetch(`/api/commander/time-billing/sessions/${payModal.id}/payment`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          amount: numericAmount,
          payment_method: payMethod,
          idempotency_key: idemKey,
          override_staff_session: staff?.sig ? staff : undefined,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Payment Failed (${res.status})`) });
        return;
      }

      const updated = apiData(json);
      const billableMins = ['ended', 'completed'].includes(payModal.status)
        ? (Number(updated.duration_minutes ?? payModal.duration_minutes) || 0)
        : Math.floor(getBillableElapsedMs(payModal, now) / 60000);

      if (!json.replayed) await printTimeBillingReceipt({
        player_name: payModal.player_name,
        table_number: payModal.table_number,
        seat_number: payModal.seat_number,
        duration_minutes: billableMins,
        rate_per_hour: payModal.rate_per_hour || pricing.time_billing_rate,
        total_charge: numericAmount,
        payment_method: payMethod,
        type: 'time_payment',
        employee_name: json.receipt_attribution?.employee_name,
        authorized_by: json.receipt_attribution?.authorized_by,
        transaction_id: json.cashier_transaction_id,
      });

      setToast({
        type: 'success',
        text: json.replayed
          ? 'Payment Already Recorded'
          : `Payment Recorded: ${formatMoney(numericAmount)}`,
      });

      setPayModal(null);
      setPayAmount('');
      setPayMethod('cash');
      setPayIdemKey('');
      await fetchData();
      broadcastChange('tables');
    } catch (err) {
      console.warn('Record payment error:', err);
      setToast({ type: 'error', text: 'Payment Failed. Check Your Connection.' });
    } finally {
      payingRef.current = false;
      setPaying(false);
    }
  };

  // Open payment modal prefilled with outstanding balance + fresh idempotency key
  const openPayModal = (session) => {
    const due = ['ended', 'completed'].includes(session.status)
      ? asNumber(session.total_charge, 0)
      : calculateCharge(session, pricing.time_billing_rate, now);
    const outstanding = Math.max(0, due - asNumber(session.amount_paid, 0));
    setPayModal(session);
    setPayAmount(outstanding > 0 ? outstanding.toFixed(2) : '');
    setPayMethod('cash');
    setPayIdemKey(makeIdempotencyKey('tb_pay', session.id));
  };

  // Active filter includes active, paused, and meal_break sessions (TB-P0-4)
  const activeSessions = useMemo(
    () => sessions.filter(s => ACTIVE_STATUSES.includes(s.status)),
    [sessions]
  );
  const completedSessions = useMemo(
    () => sessions.filter(s => s.status === 'completed' || s.status === 'ended'),
    [sessions]
  );
  const displaySessions = filter === 'active' ? activeSessions : completedSessions;

  // Header KPI totals — matches row card calculation with fallback rate (TB-P0-5)
  const totalActive = useMemo(() => activeSessions.reduce((sum, s) => {
    const charge = calculateCharge(s, pricing.time_billing_rate, now);
    const paid = asNumber(s.amount_paid, 0);
    return sum + Math.max(0, charge - paid);
  }, 0), [activeSessions, pricing.time_billing_rate, now]);

  const totalCollected = useMemo(
    () => sessions.reduce((sum, s) => sum + asNumber(s.amount_paid, 0), 0),
    [sessions]
  );

  // Expiring / low-balance session count for top alert banner
  const alertCount = useMemo(() => activeSessions.filter(s => {
    const rem = getPrepaidRemainingMinutes(s, now);
    return rem !== null && rem <= 15;
  }).length, [activeSessions, now]);

  // Live occupied seats map for the Table/Seat picker
  const occupiedSeatsByTable = useMemo(() => {
    const map = {};
    activeSessions.forEach(s => {
      if (s.table_number && s.seat_number) {
        const key = String(s.table_number);
        if (!map[key]) map[key] = new Set();
        map[key].add(Number(s.seat_number));
      }
    });
    return map;
  }, [activeSessions]);

  const selectedTableObj = useMemo(() => {
    if (!startForm.table_number) return null;
    return tables.find(t => String(t.table_number) === String(startForm.table_number)) || null;
  }, [tables, startForm.table_number]);

  const seatChoices = useMemo(() => {
    const maxSeats = Math.max(2, Math.min(10, Number(selectedTableObj?.max_seats) || 9));
    return Array.from({ length: maxSeats }, (_, idx) => idx + 1);
  }, [selectedTableObj]);

  // Sorted copy of membership plans (never mutates React state in render)
  const sortedMemberPlans = useMemo(
    () => [...memberPlans].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
    [memberPlans]
  );

  // Save membership plan price (empty string saves null instead of $0)
  const saveMemberPrice = async (plan, field, value) => {
    if (!plan?.id || memberSaving || memberSavingRef.current) return;
    memberSavingRef.current = plan.id;
    setMemberSaving(plan.id);
    try {
      const venueId = getVenueId();
      const parsedVal = (value === null || value === undefined || value === '')
        ? null
        : (Number.isFinite(parseFloat(value)) ? parseFloat(value) : null);
      const res = await commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}&id=${plan.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: parsedVal }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Failed To Save Plan (${res.status})`) });
        return;
      }
      setMemberPlans(prev => prev.map(p => p.id === plan.id ? { ...p, [field]: parsedVal } : p));
      setMemberDirty(prev => ({ ...prev, [plan.id]: false }));
      setToast({ type: 'success', text: 'Membership Plan Updated' });
      broadcastChange('settings');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Failed To Save Plan. Check Your Connection.' });
    } finally {
      memberSavingRef.current = null;
      setMemberSaving(null);
    }
  };

  if (loading) {
    return (
      <CommanderLayout title="Time Billing" backHref="/commander/dashboard">
        <div className="min-h-screen bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Time Billing" backHref="/commander/dashboard">
      <SEOHead
        title="Commander - Time Billing"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">

        {/* Sub-header with KPI stats and actions */}
        <PageBar
          title="Time Billing"
          summary="Charge Players By The Hour. Start A Session With Table And Seat Assignment, Pause For Meal Breaks, Track Prepaid Balances, And Collect Payments With Receipts."
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex-1" role="status">
            <p className="text-lg font-bold text-white leading-none">
              {formatMoney(totalActive)} <span className="text-xs text-[#BDD0E2] font-normal">Due</span>
            </p>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              {activeSessions.length} Active · {formatMoney(totalCollected)} Collected
            </p>
          </div>
          {isPinCached() && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={lockPin}
              className="px-2.5 py-1.5 text-xs text-[#F2F7FF] flex items-center gap-1"
              title="Lock Cached Staff PIN"
            >
              <Lock className="w-3.5 h-3.5" />
              Lock PIN
            </SatinButton>
          )}
          <button
            onClick={fetchData}
            className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]"
            aria-label="Refresh Sessions"
          >
            <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </PageBar>

        {loadError && (
          <div className="px-4 pt-3">
            <LoadError message={loadError} onRetry={() => fetchData()} />
          </div>
        )}

        {alertCount > 0 && (
          <div className="px-4 pt-3">
            <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl px-4 py-2.5 flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
              <p className="text-xs font-semibold text-[#F2F7FF]">
                {alertCount} Session{alertCount !== 1 ? 's' : ''} Low Or Expired On Prepaid Time
              </p>
            </div>
          </div>
        )}

        {/* Session management: start, filter, active/completed list */}
        <div className="px-4 py-3 space-y-3 max-w-4xl mx-auto">
          {/* Start a new session with Live Table/Seat Picker + Searchable Member Picker */}
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
            <div className="flex items-center gap-2 mb-3">
              <Play className="w-5 h-5 text-[#F2F7FF]" />
              <h3 className="text-sm font-bold text-white">Start Session</h3>
              <div className="flex-1" />
              <span className="text-xs text-[#F2F7FF] font-mono">{formatMoney(pricing.time_billing_rate)}/hr</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              {/* Searchable Member / Walk-In Input */}
              <div className="sm:col-span-5 relative">
                <Search className="w-4 h-4 text-[#93A9C0] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={startForm.player_name}
                  placeholder="Search Member Or Walk-In Name"
                  onFocus={() => setShowMemberDropdown(true)}
                  onChange={e => setStartForm(f => ({
                    ...f,
                    player_name: e.target.value,
                    member_id: null,
                    member_time_balance: 0,
                  }))}
                  onKeyDown={e => { if (e.key === 'Enter') handleStartSession(); }}
                  className="w-full pl-9 pr-8 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm placeholder:text-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                />
                {memberSearching && (
                  <Loader2 className="w-4 h-4 text-[#F2F7FF] animate-spin absolute right-2.5 top-1/2 -translate-y-1/2" />
                )}
                {startForm.member_id && (
                  <button
                    type="button"
                    aria-label="Clear Selected Member"
                    onClick={() => setStartForm(f => ({ ...f, player_name: '', member_id: null, member_time_balance: 0, allocate_minutes: '' }))}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[#93A9C0] hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}

                {showMemberDropdown && !startForm.member_id && memberResults.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-30 bg-[#0A1829] border border-[#5A7590] rounded-xl shadow-2xl overflow-hidden max-h-60 overflow-y-auto">
                    {memberResults.map(m => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          const fullName = `${m.first_name || ''} ${m.last_name || ''}`.trim() || m.display_name || 'Member';
                          const isSyntheticWaitlist = String(m.id || '').startsWith('wl-');
                          setStartForm(f => ({
                            ...f,
                            player_name: fullName,
                            member_id: isSyntheticWaitlist ? null : m.id,
                            member_time_balance: isSyntheticWaitlist ? 0 : asNumber(m.time_balance_minutes, 0),
                          }));
                          setShowMemberDropdown(false);
                          setMemberResults([]);
                        }}
                        className="w-full px-3 py-2 text-left hover:bg-[#132A42] flex items-center justify-between gap-2 border-b border-[#445E77]/40 last:border-b-0"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">
                            {m.first_name} {m.last_name}
                          </p>
                          <p className="text-[11px] text-[#9FB3C8] truncate">
                            {m.member_number || m.phone || 'Registered Member'}
                          </p>
                        </div>
                        <span className="text-[11px] font-mono text-[#F2F7FF] shrink-0">
                          {formatMinutesLabel(m.time_balance_minutes || 0)} Prepaid
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Live Table Picker */}
              {tables.length > 0 ? (
                <select
                  aria-label="Select Table"
                  value={startForm.table_number}
                  onChange={e => setStartForm(f => ({ ...f, table_number: e.target.value, seat_number: '' }))}
                  className="sm:col-span-3 px-2.5 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE]"
                >
                  <option value="">Select Table</option>
                  {tables.map(t => (
                    <option key={t.id || t.table_number} value={t.table_number}>
                      Table {t.table_number}{t.game_type ? ` (${t.game_type})` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="number"
                  value={startForm.table_number}
                  placeholder="Table"
                  min={1}
                  onChange={e => setStartForm(f => ({ ...f, table_number: e.target.value }))}
                  className="sm:col-span-3 px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm text-center focus:outline-none focus:border-[#1054AE]"
                />
              )}

              {/* Live Seat Picker */}
              {tables.length > 0 && startForm.table_number ? (
                <select
                  aria-label="Select Seat"
                  value={startForm.seat_number}
                  onChange={e => setStartForm(f => ({ ...f, seat_number: e.target.value }))}
                  className="sm:col-span-2 px-2.5 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE]"
                >
                  <option value="">Seat</option>
                  {seatChoices.map(seatNum => {
                    const occupied = occupiedSeatsByTable[String(startForm.table_number)]?.has(seatNum);
                    return (
                      <option key={seatNum} value={seatNum}>
                        Seat {seatNum}{occupied ? ' (Busy)' : ''}
                      </option>
                    );
                  })}
                </select>
              ) : (
                <input
                  type="number"
                  value={startForm.seat_number}
                  placeholder="Seat"
                  min={1}
                  max={10}
                  onChange={e => setStartForm(f => ({ ...f, seat_number: e.target.value }))}
                  className="sm:col-span-2 px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm text-center focus:outline-none focus:border-[#1054AE]"
                />
              )}

              <SatinButton
                variant="primary"
                onClick={handleStartSession}
                disabled={starting || !startForm.player_name.trim()}
                className="sm:col-span-2 flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-bold"
              >
                {starting ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Start'}
              </SatinButton>
            </div>

            {/* Selected Member Prepaid Indicator & Optional Time Allocation */}
            {startForm.member_id && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 pt-2 border-t border-[#445E77]/50">
                <span className="inline-flex items-center gap-1 text-xs text-[#F2F7FF] font-semibold">
                  <UserCheck className="w-3.5 h-3.5" />
                  Linked Member
                </span>
                <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#F2F7FF] font-mono">
                  Prepaid Balance: {formatMinutesLabel(startForm.member_time_balance)}
                </span>
                <div className="flex items-center gap-1.5 ml-auto">
                  <label className="text-xs text-[#BDD0E2]">Prepaid Timer:</label>
                  <select
                    aria-label="Prepaid Timer Minutes"
                    value={startForm.allocate_minutes}
                    onChange={e => setStartForm(f => ({ ...f, allocate_minutes: e.target.value }))}
                    className="px-2 py-1 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white"
                  >
                    <option value="">Open Clock</option>
                    <option value="60">1 Hour</option>
                    <option value="120">2 Hours</option>
                    <option value="180">3 Hours</option>
                    <option value="240">4 Hours</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* 2-Second Exit Checkout & Quick Top-Up Bar on QR Scan */}
          {scannedTimeMember && (
            <TimeScanActionBar
              scannedMember={scannedTimeMember}
              activeSession={activeSessions.find((s) =>
                (s.member_id && String(s.member_id) === String(scannedTimeMember.id)) ||
                (String(s.player_name || '').trim().toLowerCase() === `${scannedTimeMember.first_name || ''} ${scannedTimeMember.last_name || ''}`.trim().toLowerCase())
              ) || null}
              busy={Boolean(actionBusyId || stopping)}
              onStopSession={(s) => requestPinFor('stop', s)}
              onPauseOrResume={(s, act) => handleSessionAction(s, act)}
              onAddSixtyMinutes={(s) => handleSessionAction(s, 'add_time', {
                minutes: 60,
                deduct_prepaid: Boolean(s.member_id && (Number(s.time_allocated_minutes) > 0 || Number(s.member_time_balance_minutes) > 0)),
              })}
              onDismiss={() => setScannedTimeMember(null)}
            />
          )}

          {/* Active / Completed filter */}
          <div className="flex gap-2">
            <SatinChip
              selected={filter === 'active'}
              onClick={() => setFilter('active')}
              className="px-3 py-1.5 text-xs font-medium"
            >
              Active ({activeSessions.length})
            </SatinChip>
            <SatinChip
              selected={filter === 'completed'}
              onClick={() => setFilter('completed')}
              className="px-3 py-1.5 text-xs font-medium"
            >
              Completed ({completedSessions.length})
            </SatinChip>
          </div>

          {/* Session list */}
          {displaySessions.length === 0 ? (
            <p className="text-xs text-[#9FB3C8] text-center py-6">
              {filter === 'active' ? 'No Active Sessions' : 'No Completed Sessions'}
            </p>
          ) : (
            <div className="space-y-2">
              {displaySessions.map(s => {
                const isActiveGroup = ACTIVE_STATUSES.includes(s.status);
                const charge = isActiveGroup
                  ? calculateCharge(s, pricing.time_billing_rate, now)
                  : asNumber(s.total_charge, 0);
                const paid = asNumber(s.amount_paid, 0);
                const balanceDue = Math.max(0, Math.round((charge - paid) * 100) / 100);
                const prepaidRemaining = isActiveGroup ? getPrepaidRemainingMinutes(s, now) : null;
                const isExpiredPrepaid = prepaidRemaining !== null && prepaidRemaining <= 0;
                const isLowPrepaid = prepaidRemaining !== null && prepaidRemaining > 0 && prepaidRemaining <= 15;
                const isPaused = s.status === 'paused';
                const isMealBreak = s.status === 'meal_break';
                const isBusy = actionBusyId === s.id || stopping === s.id;

                const statusBadge = isMealBreak
                  ? { label: 'Meal Break', cls: 'bg-[#0C55C0]/20 text-[#F2F7FF] border-[#1054AE]/40' }
                  : isPaused
                    ? { label: 'Paused', cls: 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40' }
                    : isActiveGroup
                      ? { label: 'Active', cls: 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40' }
                      : { label: 'Completed', cls: 'bg-[#132A42] text-[#BDD0E2] border-[#445E77]' };

                const cardBorder = isExpiredPrepaid
                  ? 'border-[#EF4444]'
                  : isLowPrepaid
                    ? 'border-[#1054AE]'
                    : 'border-[#445E77]';

                return (
                  <div key={s.id} className={`bg-[#0A1829] rounded-xl border ${cardBorder} p-3`}>
                    <div className="flex items-start gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-sm font-bold text-white truncate">{s.player_name}</p>
                          <span className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold ${statusBadge.cls}`}>
                            {statusBadge.label}
                          </span>
                          {isExpiredPrepaid && (
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#EF4444]/20 text-[#EF4444] font-bold flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3" /> Time Expired
                            </span>
                          )}
                          {isLowPrepaid && (
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#1054AE]/20 text-[#F2F7FF] font-bold flex items-center gap-1">
                              <Clock className="w-3 h-3" /> {prepaidRemaining}m Left
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                          T{s.table_number || '-'} S{s.seat_number || '-'} ·{' '}
                          {isActiveGroup ? formatDuration(s, now) : formatMinutesLabel(s.duration_minutes || 0)}
                          {' · '}
                          {formatMoney(s.rate_per_hour || pricing.time_billing_rate || 0)}/hr
                          {Number(s.total_paused_minutes) > 0 ? ` · ${s.total_paused_minutes}m Paused` : ''}
                        </p>
                        {(prepaidRemaining !== null || Number(s.member_time_balance_minutes) > 0) && (
                          <div className="flex items-center gap-2 mt-1 flex-wrap">
                            {prepaidRemaining !== null && (
                              <span className="text-[10px] px-2 py-0.5 rounded bg-[#132A42] text-[#F2F7FF] font-mono">
                                Clock Remaining: {formatMinutesLabel(prepaidRemaining)}
                              </span>
                            )}
                            {Number(s.member_time_balance_minutes) > 0 && (
                              <span className="text-[10px] px-2 py-0.5 rounded bg-[#132A42] text-[#F2F7FF] font-mono">
                                Prepaid Bank: {formatMinutesLabel(s.member_time_balance_minutes)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-sm font-mono font-bold text-white">{formatMoney(charge)}</p>
                        {paid > 0 && (
                          <p className="text-[10px] text-[#F2F7FF] font-medium">Paid {formatMoney(paid)}</p>
                        )}
                        {balanceDue > 0 && paid > 0 && (
                          <p className="text-[10px] text-[#F2F7FF] font-mono">Due {formatMoney(balanceDue)}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 mt-3">
                      {isActiveGroup && (
                        <>
                          {s.status === 'active' ? (
                            <>
                              <SatinButton
                                variant="secondary"
                                size="sm"
                                onClick={() => handleSessionAction(s, 'pause')}
                                disabled={isBusy}
                                className="flex items-center justify-center gap-1 px-2.5 py-2 text-[#F2F7FF] text-xs font-medium"
                              >
                                <Pause className="w-3.5 h-3.5" />
                                Pause
                              </SatinButton>
                              <SatinButton
                                variant="secondary"
                                size="sm"
                                onClick={() => handleSessionAction(s, 'meal_break')}
                                disabled={isBusy}
                                className="flex items-center justify-center gap-1 px-2.5 py-2 text-xs font-medium"
                              >
                                <Coffee className="w-3.5 h-3.5" />
                                Meal Break
                              </SatinButton>
                            </>
                          ) : (
                            <SatinButton
                              variant="primary"
                              size="sm"
                              onClick={() => handleSessionAction(s, 'resume')}
                              disabled={isBusy}
                              className="flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium"
                            >
                              <Play className="w-3.5 h-3.5" />
                              Resume
                            </SatinButton>
                          )}

                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => handleSessionAction(s, 'add_time', {
                              minutes: 60,
                              deduct_prepaid: Boolean(s.member_id && (Number(s.time_allocated_minutes) > 0 || Number(s.member_time_balance_minutes) > 0)),
                            })}
                            disabled={isBusy}
                            className="flex items-center justify-center gap-1 px-2.5 py-2 text-[#F2F7FF] text-xs font-medium"
                          >
                            <PlusCircle className="w-3.5 h-3.5" />
                            +1 Hr
                          </SatinButton>

                          <button
                            onClick={() => requestPinFor('stop', s)}
                            disabled={isBusy}
                            data-tone="danger"
                            className="cmd-device-key flex-1 min-w-[84px] flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium disabled:opacity-50"
                          >
                            {stopping === s.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <StopCircle className="w-3.5 h-3.5" />}
                            Stop
                          </button>
                        </>
                      )}

                      <SatinButton
                        variant="primary"
                        size="sm"
                        onClick={() => openPayModal(s)}
                        className="flex-1 min-w-[84px] flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        {balanceDue > 0 ? 'Collect Payment' : 'Pay'}
                      </SatinButton>

                      {!isActiveGroup && (
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={() => printTimeBillingReceipt({
                            player_name: s.player_name,
                            table_number: s.table_number,
                            seat_number: s.seat_number,
                            duration_minutes: s.duration_minutes,
                            rate_per_hour: s.rate_per_hour || pricing.time_billing_rate,
                            total_charge: paid > 0 ? paid : charge,
                            type: paid >= charge && paid > 0 ? 'time_payment' : 'session_stop',
                            staff_name: verifiedStaff?.display_name || 'Staff',
                          })}
                          className="flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium"
                          aria-label="Print Receipt"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          Receipt
                        </SatinButton>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Pricing & Packages */}
        <div className="px-4 py-3 space-y-3 max-w-4xl mx-auto">
          {/* Hourly Rate + Auto-Comp */}
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
            <div className="flex items-center gap-2 mb-4">
              <DollarSign className="w-5 h-5 text-[#F2F7FF]" />
              <h3 className="text-sm font-bold text-white">Pricing</h3>
              <div className="flex-1" />
              {pricingDirty && (
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={savePricing}
                  disabled={pricingSaving}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
                >
                  {pricingSaving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                  Save
                </SatinButton>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="time-billing-rate" className="text-[10px] text-[#BDD0E2] block mb-1">Time Rate ($/Hour)</label>
                <input
                  id="time-billing-rate"
                  type="number"
                  value={rateInput}
                  min={0}
                  max={500}
                  step="0.50"
                  onChange={e => {
                    const val = e.target.value;
                    setRateInput(val);
                    const parsed = parseFloat(val);
                    if (Number.isFinite(parsed) && parsed >= 0) {
                      setPricing(p => ({ ...p, time_billing_rate: parsed }));
                    }
                    setPricingDirty(true);
                  }}
                  className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-lg font-mono text-center focus:outline-none focus:border-[#1054AE]"
                />
              </div>
              <div>
                <label htmlFor="time-billing-auto-comp" className="text-[10px] text-[#BDD0E2] block mb-1">Auto-Comp ($/Hour Played)</label>
                <input
                  id="time-billing-auto-comp"
                  type="number"
                  value={autoCompInput}
                  min={0}
                  max={100}
                  step="0.25"
                  onChange={e => {
                    const val = e.target.value;
                    setAutoCompInput(val);
                    const parsed = parseFloat(val);
                    if (Number.isFinite(parsed) && parsed >= 0) {
                      setPricing(p => ({ ...p, auto_comp_rate: parsed }));
                    }
                    setPricingDirty(true);
                  }}
                  className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-lg font-mono text-center focus:outline-none focus:border-[#1054AE]"
                />
              </div>
            </div>
          </div>

          {/* Bulk Time Packages */}
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
            <div className="flex items-center gap-2 mb-3">
              <Package className="w-5 h-5 text-[#F2F7FF]" />
              <h3 className="text-sm font-bold text-white">Bulk Time Packages</h3>
              <p className="text-[10px] text-[#BDD0E2]">(Deals For Bulk Purchases)</p>
              <div className="flex-1" />
              {pricingDirty && (
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={savePricing}
                  disabled={pricingSaving}
                  className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium mr-1"
                >
                  {pricingSaving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                  Save
                </SatinButton>
              )}
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => {
                  setPricing(p => ({
                    ...p,
                    bulk_time_packages: [...(p.bulk_time_packages || []), { name: '', hours: 5, price: 50 }],
                  }));
                  setPricingDirty(true);
                }}
                className="px-2.5 py-1 text-[#F2F7FF] text-xs font-medium"
              >
                + Add
              </SatinButton>
            </div>

            {(!pricing.bulk_time_packages || pricing.bulk_time_packages.length === 0) ? (
              <p className="text-xs text-[#9FB3C8] text-center py-3">No Bulk Packages - Click + Add To Create A Deal</p>
            ) : (
              <div className="space-y-3">
                {pricing.bulk_time_packages.map((pkg, idx) => {
                  const perHr = pkg.hours > 0 ? (pkg.price / pkg.hours) : 0;
                  const isDiscount = perHr > 0 && perHr < pricing.time_billing_rate;
                  return (
                    <div key={idx} className="bg-[#040D18] rounded-lg p-3">
                      <div className="flex items-center gap-2 mb-2">
                        <input
                          type="text"
                          value={pkg.name}
                          placeholder={`E.g., ${pkg.hours || 5}-Hour Deal`}
                          onChange={e => {
                            const pkgs = [...pricing.bulk_time_packages];
                            pkgs[idx] = { ...pkgs[idx], name: e.target.value };
                            setPricing(p => ({ ...p, bulk_time_packages: pkgs }));
                            setPricingDirty(true);
                          }}
                          className="flex-1 px-2 py-1.5 bg-[#132A42] border border-[#5A7590] rounded text-white text-sm focus:outline-none focus:border-[#1054AE]"
                        />
                        <button
                          onClick={() => {
                            setPricing(p => ({
                              ...p,
                              bulk_time_packages: p.bulk_time_packages.filter((_, i) => i !== idx),
                            }));
                            setPricingDirty(true);
                          }}
                          aria-label="Delete Package"
                          className="p-1.5 text-[#EF4444] hover:bg-[#EF4444]/10 rounded"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="text-[9px] text-[#9FB3C8] block mb-0.5">Hours</label>
                          <input
                            type="number"
                            value={pkg.hours}
                            min={1}
                            max={100}
                            onChange={e => {
                              const pkgs = [...pricing.bulk_time_packages];
                              pkgs[idx] = { ...pkgs[idx], hours: parseInt(e.target.value, 10) || 1 };
                              setPricing(p => ({ ...p, bulk_time_packages: pkgs }));
                              setPricingDirty(true);
                            }}
                            className="w-full px-2 py-1.5 bg-[#132A42] border border-[#5A7590] rounded text-white text-sm text-center focus:outline-none focus:border-[#1054AE]"
                          />
                        </div>
                        <div>
                          <label className="text-[9px] text-[#9FB3C8] block mb-0.5">Price ($)</label>
                          <input
                            type="number"
                            value={pkg.price}
                            min={0}
                            step={0.01}
                            onChange={e => {
                              const pkgs = [...pricing.bulk_time_packages];
                              pkgs[idx] = { ...pkgs[idx], price: parseFloat(e.target.value) || 0 };
                              setPricing(p => ({ ...p, bulk_time_packages: pkgs }));
                              setPricingDirty(true);
                            }}
                            className="w-full px-2 py-1.5 bg-[#132A42] border border-[#5A7590] rounded text-white text-sm text-center focus:outline-none focus:border-[#1054AE]"
                          />
                        </div>
                        <div>
                          <label className="text-[9px] text-[#9FB3C8] block mb-0.5">Eff. Rate</label>
                          <div className={`cmd-status-chip px-2 py-1.5 rounded text-sm text-center font-mono ${isDiscount ? 'bg-[#1054AE]/10 text-[#F2F7FF] font-bold' : 'bg-[#132A42] text-[#BDD0E2]'}`}>
                            ${perHr.toFixed(2)}/hr
                          </div>
                        </div>
                      </div>
                      {isDiscount && (
                        <p className="text-[10px] text-[#F2F7FF] mt-1.5">
                          Save ${((pricing.time_billing_rate - perHr) * pkg.hours).toFixed(2)} Vs Standard Rate
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Membership Pricing Section */}
        <div className="px-4 py-3 max-w-4xl mx-auto">
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
            <div className="flex items-center gap-2 mb-4">
              <Clock className="w-5 h-5 text-[#F2F7FF]" />
              <h3 className="text-sm font-bold text-white">Membership Pricing</h3>
              <p className="text-[10px] text-[#BDD0E2]">(Saved To Venue Settings)</p>
            </div>
            {sortedMemberPlans.length === 0 ? (
              <p className="text-xs text-[#9FB3C8] text-center py-3">No Membership Plans Configured</p>
            ) : (
              <div className="space-y-3">
                {sortedMemberPlans.map(plan => {
                  const tierLabels = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };
                  const tierColors = { daily: '#1054AE', weekly: '#1054AE', monthly: '#1054AE', yearly: '#1054AE' };
                  const priceField = plan.tier === 'daily'
                    ? 'price_daily'
                    : plan.tier === 'weekly'
                      ? 'price_weekly'
                      : plan.tier === 'monthly'
                        ? 'price_monthly'
                        : plan.tier === 'yearly'
                          ? 'price_yearly'
                          : (plan.price_monthly != null
                            ? 'price_monthly'
                            : plan.price_yearly != null
                              ? 'price_yearly'
                              : plan.price_weekly != null
                                ? 'price_weekly'
                                : plan.price_daily != null
                                  ? 'price_daily'
                                  : 'price_monthly');
                  const price = plan[priceField];
                  const isDirty = memberDirty[plan.id];
                  return (
                    <div key={plan.id} className="bg-[#040D18] rounded-lg p-3">
                      <div className="flex items-center gap-3">
                        <div className="w-3 h-3 rounded-full" style={{ background: tierColors[plan.tier] || '#1054AE' }} />
                        <span className="text-sm font-bold text-white flex-1">{tierLabels[plan.tier] || plan.name}</span>
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-[#BDD0E2]">$</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={price != null ? price : ''}
                            onChange={e => {
                              const v = e.target.value;
                              setMemberPlans(prev => prev.map(p => p.id === plan.id ? { ...p, [priceField]: v === '' ? null : parseFloat(v) } : p));
                              setMemberDirty(prev => ({ ...prev, [plan.id]: true }));
                            }}
                            className="w-24 px-2 py-1.5 bg-[#132A42] border border-[#5A7590] rounded text-white text-lg font-mono text-center focus:outline-none focus:border-[#1054AE]"
                          />
                          {isDirty && (
                            <SatinButton
                              variant="primary"
                              size="sm"
                              onClick={() => saveMemberPrice(plan, priceField, plan[priceField])}
                              disabled={memberSaving === plan.id}
                              className="px-3 py-1.5 text-xs font-medium flex items-center gap-1"
                            >
                              {memberSaving === plan.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                              Save
                            </SatinButton>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <InlineStyle css={``} />

      {/* PAYMENT MODAL */}
      {payModal && (
        <div
          className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 p-4"
          onClick={() => { if (!paying) { setPayModal(null); setPayAmount(''); } }}
        >
          <div role="dialog" aria-modal="true" aria-labelledby="time-payment-title" className="bg-[#0A1829] rounded-2xl border border-[#445E77] p-5 w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2 mb-4">
              <CreditCard className="w-5 h-5 text-[#F2F7FF]" />
              <h3 id="time-payment-title" className="text-base font-bold text-white flex-1">Record Payment</h3>
              <button
                onClick={() => { if (!paying) { setPayModal(null); setPayAmount(''); } }}
                className="p-1 text-[#BDD0E2]"
                aria-label="Close Payment Modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-[#BDD0E2] mb-3">
              {payModal.player_name} - T{payModal.table_number || '-'} S{payModal.seat_number || '-'}
            </p>

            {/* Payment Method Selector */}
            <label className="text-[10px] text-[#BDD0E2] block mb-1.5">Payment Method</label>
            <div className="grid grid-cols-2 gap-2 mb-4">
              {PAYMENT_METHODS.map(m => {
                const requiresMember = (m.key === 'time_balance' || m.key === 'comp') && !payModal.member_id;
                return (
                  <SatinChip
                    key={m.key}
                    selected={payMethod === m.key}
                    disabled={requiresMember}
                    onClick={() => setPayMethod(m.key)}
                    className="py-2 px-3 text-xs font-semibold justify-center"
                  >
                    {m.label}
                  </SatinChip>
                );
              })}
            </div>

            <label className="text-[10px] text-[#BDD0E2] block mb-1">Amount ($)</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={payAmount}
              autoFocus
              onChange={e => setPayAmount(e.target.value)}
              className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-2xl font-mono text-center focus:outline-none focus:border-[#1054AE] mb-4"
            />
            <SatinButton
              variant="primary"
              onClick={() => requestPinFor('payment')}
              disabled={paying || !payAmount || parseFloat(payAmount) <= 0}
              className="w-full py-3 text-sm font-bold flex items-center justify-center gap-2"
            >
              {paying && <Loader2 className="w-4 h-4 animate-spin" />}
              {paying ? 'Processing...' : 'Confirm Payment'}
            </SatinButton>
          </div>
        </div>
      )}

      {/* PIN KEYPAD MODAL */}
      {pinStep && (
        <SatinDialog
          id="time-billing-pin-authorize"
          open
          onDismiss={() => {
            if (pinVerifyingRef.current) return;
            pinDigitsRef.current = '';
            setPinStep(false);
            setPinDigits('');
            setPinError('');
            setPendingAction(null);
          }}
          disableEscape={pinVerifying}
          labelledBy="time-billing-pin-title"
          sheetClassName="w-full max-w-xs p-5"
        >
          <div className="flex items-center justify-between mb-1">
            <h3 id="time-billing-pin-title" className="text-base font-bold text-white">Enter Staff PIN</h3>
            <button
              type="button"
              onClick={() => {
                if (pinVerifyingRef.current) return;
                pinDigitsRef.current = '';
                setPinStep(false);
                setPinDigits('');
                setPinError('');
                setPendingAction(null);
              }}
              className="p-1 text-[#BDD0E2]"
              aria-label="Close PIN Modal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <p className="text-[11px] text-[#BDD0E2] mb-4">
            {pendingAction?.type === 'stop' ? 'Authorize Stopping This Session' : 'Authorize This Payment'}
          </p>
          <div className="flex justify-center gap-2.5 mb-4">
            {[0, 1, 2, 3, 4, 5].map(i => (
              <div
                key={i}
                className={`w-4 h-4 rounded-full border ${
                  i < pinDigits.length
                    ? 'bg-[#0C55C0] border-[#1054AE]'
                    : i < 4
                      ? 'bg-[#132A42] border-[#5A7590]'
                      : 'bg-[#040D18] border-[#445E77]/60'
                }`}
              />
            ))}
          </div>
          {pinError && <p role="alert" className="text-center text-xs text-[#EF4444] mb-3">{pinError}</p>}
          <div className="grid grid-cols-3 gap-2">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => (
              <SatinButton
                key={n}
                variant="secondary"
                onClick={() => handlePinDigit(String(n))}
                disabled={pinVerifying}
                className="py-3 text-lg font-bold justify-center"
              >
                {n}
              </SatinButton>
            ))}
            <SatinButton
              variant="ghost"
              onClick={() => { pinDigitsRef.current = ''; setPinDigits(''); setPinError(''); }}
              disabled={pinVerifying}
              className="py-3 text-xs font-medium justify-center"
            >
              Clear
            </SatinButton>
            <SatinButton
              variant="secondary"
              onClick={() => handlePinDigit('0')}
              disabled={pinVerifying}
              className="py-3 text-lg font-bold justify-center"
            >
              0
            </SatinButton>
            <SatinButton
              variant="ghost"
              onClick={() => { const next = pinDigitsRef.current.slice(0, -1); pinDigitsRef.current = next; setPinDigits(next); setPinError(''); }}
              disabled={pinVerifying}
              className="py-3 text-xs font-medium justify-center"
            >
              Del
            </SatinButton>
          </div>
          <SatinButton
            variant="primary"
            onClick={() => verifyPinAndExecute(pinDigits)}
            disabled={pinVerifying || pinDigits.length < 4 || pinDigits.length > 6}
            className="w-full mt-3 py-2.5 text-sm font-bold justify-center disabled:opacity-50"
          >
            Confirm PIN
          </SatinButton>
          {pinVerifying && <div className="flex justify-center mt-3"><Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" /></div>}
        </SatinDialog>
      )}

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{
              background: 'none', border: 'none', color: '#fff',
              cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
            }}
          >
            ×
          </button>
        </div>
      )}
    </CommanderLayout>
  );
}
