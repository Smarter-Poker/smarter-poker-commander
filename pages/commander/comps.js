/**
 * Comp System - Table Captain 1:1+ Parity
 * /commander/comps
 *
 * Tabs: Dashboard | Issue Comp | Redeem | Comp Log | Rates
 * - Manager PIN override passed via signed override header/body (works on floor/cashier terminals)
 * - Real server validation/403/429 error surfacing (never masked as Network Error)
 * - Free Time comps valued using venue time_billing_rate
 * - Dedicated Comp Redemption Desk with printable 80mm thermal vouchers
 * - Full CRUD UI for per-game/tier Comp Rates
 * - Server-aggregated KPI totals, Top Earners, and full-venue void tracking
 */
import CommanderMetricCard from '../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Gift,
  DollarSign,
  Users,
  Clock,
  Search,
  TrendingUp,
  Loader2,
  RefreshCw,
  Check,
  Shield,
  X,
  UtensilsCrossed,
  Ticket,
  Coins,
  Timer,
  CreditCard,
  ShoppingBag,
  FileText,
  Award,
  BarChart3,
  Plus,
  Pencil,
  Trash2,
  Printer,
  Download,
  Receipt,
  Bell,
  AlertTriangle,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import useDebounce from '../../src/hooks/useDebounce';
import { getStaffSession, getVenueId } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import { SatinButton, SatinChip, SatinPanel } from '../../src/components/commander/shared/Satin';
import { apiData, asArray, asNumber, readJson } from '../../src/lib/commander/apiShape';
import { autoPrintReceipt } from '../../src/lib/commander/receiptTemplates';
import { escapeCsvCell } from '../../src/lib/commander/reportExport';
import { playSuccess } from '../../src/lib/commander/soundEngine';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../src/lib/commander/hardwareWedge';
import dynamic from 'next/dynamic';
const CompQuickRedeemBar = dynamic(() => import('../../src/components/commander/comps/CompQuickRedeemBar'), { ssr: false });
import { cashTimeMinutes, compLogSign, unitLabelForRateType } from '../../src/lib/commander/compRules';
import {
  describeRate,
  formatHappyHourWindows,
  gameLabel,
  normalizeHappyHourWindows,
} from '../../src/lib/commander/compRateRules';
import { canDo } from '../../src/lib/commander/promotionRoles';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';

const COMP_ROLES = ['owner', 'manager', 'dualrate'];

// ─── Comp Award Categories ─────────────────────────────────────────
const COMP_CATEGORIES = [
  { key: 'free_time', label: 'Free Time', icon: Timer, color: '#F2F7FF', desc: 'Comp Table Time' },
  { key: 'free_membership', label: 'Free Membership', icon: CreditCard, color: '#F2F7FF', desc: 'Comp Membership Period' },
  { key: 'free_chips', label: 'Free Chips', icon: Coins, color: '#F2F7FF', desc: 'Bonus Chips' },
  { key: 'free_food', label: 'Food & Beverage', icon: UtensilsCrossed, color: '#EF4444', desc: 'Meals, Drinks, Snacks' },
  { key: 'cash_bonus', label: 'Cash Bonus', icon: DollarSign, color: '#F2F7FF', desc: 'Straight Cash Comp' },
  { key: 'tournament_entry', label: 'Tournament Entry', icon: Ticket, color: '#F2F7FF', desc: 'Free Tournament Seat' },
  { key: 'merchandise', label: 'Merchandise', icon: ShoppingBag, color: '#F2F7FF', desc: 'Club Store Items' },
  { key: 'other', label: 'Other', icon: FileText, color: '#9FB3C8', desc: 'Custom Comp' },
];

// ─── Comp Redemption Desk Categories ───────────────────────────────
const REDEMPTION_CATEGORIES = [
  { key: 'food_beverage', label: 'Food & Beverage', icon: UtensilsCrossed, color: '#EF4444', desc: 'Bistro, Bar, Kitchen Voucher' },
  { key: 'merchandise', label: 'Merchandise', icon: ShoppingBag, color: '#F2F7FF', desc: 'Pro Shop & Club Gear' },
  { key: 'tournament_credit', label: 'Tournament Credit', icon: Ticket, color: '#F2F7FF', desc: 'Apply Toward Tournament Entry' },
  { key: 'cash_time', label: 'Cash Time', icon: Timer, color: '#F2F7FF', desc: 'Convert Comps To Table Time' },
];

const QUICK_AMOUNTS = [5, 10, 15, 20, 25, 50, 75, 100];
// The comp log loads this many rows at a time, up to the most one request returns.
const LOG_PAGE_SIZE = 100;
const LOG_MAX_ROWS = 500;
const MEMBERSHIP_DURATIONS = [
  { key: '1', label: '1 Day', days: 1, priceField: 'price_daily', multiplier: 1 },
  { key: '7', label: '1 Week', days: 7, priceField: 'price_weekly', multiplier: 1 },
  { key: '30', label: '1 Month', days: 30, priceField: 'price_monthly', multiplier: 1 },
  { key: '90', label: '3 Months', days: 90, priceField: 'price_monthly', multiplier: 3 },
  { key: '180', label: '6 Months', days: 180, priceField: 'price_monthly', multiplier: 6 },
  { key: '365', label: '1 Year', days: 365, priceField: 'price_yearly', multiplier: 1 },
];
const TIME_QUICKPICKS = [
  { key: '30', label: '30 Min', minutes: 30 },
  { key: '60', label: '1 Hour', minutes: 60 },
  { key: '120', label: '2 Hours', minutes: 120 },
  { key: '180', label: '3 Hours', minutes: 180 },
  { key: '240', label: '4 Hours', minutes: 240 },
  { key: '300', label: '5 Hours', minutes: 300 },
];

const RATE_TYPE_OPTIONS = [
  { key: 'hourly', label: 'Hourly' },
  { key: 'session', label: 'Per Session' },
  { key: 'tournament', label: 'Tournament' },
];
// 'tier' and 'bonus' were offered here but the database only accepts hourly,
// buyin, session, tournament and manual, so saving them always failed
// (found 2026-12-11). A saved rate of another type still shows its stored label.

const HAPPY_HOUR_DAY_OPTIONS = [
  { day: 0, label: 'Sun' },
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
];

const EXPIRY_DAY_PRESETS = [
  { days: 0, label: 'Never Expire' },
  { days: 90, label: '90 Days' },
  { days: 180, label: '180 Days' },
  { days: 365, label: '365 Days' },
];

const EMPTY_RATE_FORM = {
  id: null,
  name: '',
  description: '',
  rate_type: 'hourly',
  comp_value: '2',
  unit_label: 'hr',
  game_types: 'NLH, PLO',
  min_stakes: '',
  weekday_multiplier: '1',
  weekend_multiplier: '1',
  happy_hour_multiplier: '1',
  vip_multiplier: '1',
  happy_hour_enabled: false,
  happy_hour_days: [1, 2, 3, 4, 5],
  happy_hour_start: '14:00',
  happy_hour_end: '18:00',
  extra_happy_hour_windows: [],
  extra_settings: {},
  is_active: true,
  is_default: false,
};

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

function buildOverrideHeaders(authorizer) {
  const headers = { 'Content-Type': 'application/json' };
  if (authorizer && typeof authorizer === 'object' && authorizer.sig) {
    const serialized = JSON.stringify(authorizer);
    headers['x-staff-session'] = serialized;
    headers['x-staff-override'] = serialized;
  }
  return headers;
}

function formatDurationMinutes(totalMins) {
  const m = Math.max(0, parseInt(totalMins, 10) || 0);
  const h = Math.floor(m / 60);
  const mins = m % 60;
  return h > 0 ? `${h}h${mins > 0 ? ` ${mins}m` : ''}` : `${mins}m`;
}

// In-page "?" help (2026-12-11). Says what each tab does today. The earning
// rule is src/lib/commander/compRateRules.js
// (docs/changelog/2026-12-11-comp-rates-applied.md).
const COMPS_HELP_STEPS = [
  {
    title: 'Dashboard',
    body: 'Awarded Today, This Week, All-Time Awarded And Total Redeemed Count Every Comp Log Entry, Not Just The Latest Few Thousand. Top Comp Balances Lists Who Holds The Most.',
  },
  {
    title: 'Issue Comp And Redeem',
    body: 'Issue Comp Adds To A Member Balance With A Manager PIN. Redeem Spends A Balance On A Voucher Or Table Time. Every Award And Redemption Lands In The Comp Log.',
  },
  {
    title: 'Hourly Rates',
    body: 'When A Seat Timer Or Dealer Session Ends, The Member Earns Under The One Active Hourly Rate That Fits The Table: Its Game Is In The Rate\'s Game Types (Or The Rate Has None), Its Stakes Are At Or Above Min Stakes, And The Session Is Long Enough. When Several Fit, The Highest Min Stakes Wins, Then A Rate Naming Games, Then The Default For Type, Then The Oldest. Earned = Hours × Comp Value × Multiplier.',
  },
  {
    title: 'Auto Rake-Back',
    body: 'The Room Auto Rake-Back Rate Is The Floor: A Session Earns Whichever Is Higher, The Matching Hourly Rate Or The Auto Rake-Back Rate, So A Rate Can Raise What A Player Earns But Never Lower It. With No Matching Rate, Rake-Back Pays Exactly As Before. A Session Is Paid Once, Never Both.',
  },
  {
    title: 'Per Session Rates',
    body: 'A Per Session Rate That Fits The Table Pays Its Comp Value Once For Each Finished Session, On Top Of The Hourly Award.',
  },
  {
    title: 'Multipliers',
    body: 'One Multiplier Applies, Never Several: The Largest Of The Weekday Or Weekend Multiplier (By The Room\'s Local Day The Session Started; Saturday And Sunday Are The Weekend), The VIP Multiplier (For Legacy VIP Or Earned VIP Members), And The Happy Hour Multiplier When The Session Overlaps A Configured Happy Hour Schedule Window In The Venue Timezone.',
  },
  {
    title: 'Tournament Rates',
    body: 'Active Tournament Comp Rates Pay Automatically Once Per Entry When A Club Member Registers For A Tournament, Using A Deterministic Idempotency Key So Re-Calls Never Double-Award.',
  },
  {
    title: 'Comp Liability And Inactivity Expiry',
    body: 'Dashboard Shows Total Unredeemed Comp Liability, Balances Expiring Within The Warning Window, And Balances Eligible For Expiry. Owners And Managers Can Set Inactivity Expiry Days, Send Deduplicated Expiry Warnings, Or Expire Inactive Balances Explicitly With Confirmation.',
  },
  {
    title: 'Why A Comp Was Paid',
    body: 'Every Automatic Award Names The Rate, Hours Or Entry, Value And Multiplier In The Comp Log And On The Member\'s Comp History, For Example: Hourly Rate: NLH 1/2 · 2 Hr × $1.50 × 2 Happy Hour.',
  },
];

export default function CompSystem() {
  const router = useRouter();

  useEffect(() => { busEmit.sessionStart('commander-comps'); }, []);

  const [tab, setTab] = useState('dashboard');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [syncVenueId] = useState(() => getVenueId());

  // ─── Dashboard state (server-aggregated) ───
  const [stats, setStats] = useState({ today: 0, week: 0, allTime: 0, totalRedeemed: 0, count: 0 });
  const [topEarners, setTopEarners] = useState([]);
  const [voidedIds, setVoidedIds] = useState([]);

  // ─── Shared Member Search state ───
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [selectedMember, setSelectedMember] = useState(null);
  const debouncedSearchQuery = useDebounce(searchQuery, 250);
  // The query the results on screen belong to, so "No Members Found" only
  // shows for a search that has actually come back empty.
  const [searchedQuery, setSearchedQuery] = useState('');

  // ─── Issue Comp state ───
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

  // ─── Redemption Desk state ───
  const [redeemCategory, setRedeemCategory] = useState(null);
  const [redeemAmount, setRedeemAmount] = useState('');
  const [redeemLocation, setRedeemLocation] = useState('');
  const [redeemNotes, setRedeemNotes] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemedVoucher, setRedeemedVoucher] = useState(null);
  const [redeemError, setRedeemError] = useState('');

  // ─── Unified PIN Authorization Modal state ───
  // pinContext: { mode: 'award' | 'redeem' | 'void' | 'rate_save' | 'rate_toggle' | 'rate_delete', payload }
  const [pinContext, setPinContext] = useState(null);
  const [pinCode, setPinCode] = useState('');
  const [pinError, setPinError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const verifyingRef = useRef(false);

  // ─── Comp Log state ───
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

  // ─── Settings & Rates CRUD state ───
  const [autoCompRate, setAutoCompRate] = useState(0);
  const [timeBillingRate, setTimeBillingRate] = useState(0);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [membershipPlans, setMembershipPlans] = useState([]);
  const [compRates, setCompRates] = useState([]);
  const [ratesLoading, setRatesLoading] = useState(false);
  const [rateModalOpen, setRateModalOpen] = useState(false);
  const [rateForm, setRateForm] = useState(EMPTY_RATE_FORM);
  const [rateSaving, setRateSaving] = useState(false);

  // ─── Comp Liability Aging & Expiry Policy state ───
  const [staffRole, setStaffRole] = useState('');
  const [expiryReport, setExpiryReport] = useState(null);
  const [expiryLoading, setExpiryLoading] = useState(false);
  const [expiryError, setExpiryError] = useState('');
  const [expiryPolicyDays, setExpiryPolicyDays] = useState('0');
  const [expiryWarningDays, setExpiryWarningDays] = useState('14');
  const [expiryBusy, setExpiryBusy] = useState('');
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const canManageExpiry = canDo(staffRole, 'comp.expiry');

  // ─── Toast notification state ───
  const [toast, setToast] = useState(null);

  // Auth redirect guard on mount (never return router.replace from useEffect)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const rawSession = getStaffSession();
    if (!rawSession) {
      router.replace('/commander/login');
      return;
    }
    try {
      const parsed = JSON.parse(rawSession);
      if (parsed?.role) setStaffRole(String(parsed.role));
    } catch { /* ignore malformed local session */ }
  }, [router]);

  // Toast auto-dismiss
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // ─── Deep-link support: /commander/comps?member_id=<uuid>&member=<name>&tab=issue|redeem (CP-P0-4) ───
  useEffect(() => {
    if (!router.isReady) return undefined;
    const targetMemberId = router.query.member_id || router.query.member;
    const requestedTab = router.query.tab;

    if (requestedTab && ['dashboard', 'issue', 'redeem', 'log', 'rates'].includes(String(requestedTab))) {
      setTab(String(requestedTab));
    }
    if (!targetMemberId || String(targetMemberId).startsWith('wl-') || !getStaffSession()) return undefined;

    let cancelled = false;
    const loadLinkedMember = async () => {
      try {
        const res = await commanderFetch(`/api/commander/members/${encodeURIComponent(String(targetMemberId))}`);
        const json = await readJson(res);
        if (!cancelled && res.ok && json?.success) {
          const d = apiData(json);
          const m = d.member && typeof d.member === 'object' ? d.member : d;
          if (m && m.id) {
            setSelectedMember(m);
            setTab(requestedTab === 'redeem' ? 'redeem' : 'issue');
          }
        }
      } catch (err) {
        console.warn('Deep-link member load failed:', err);
      }
    };
    loadLinkedMember();
    return () => { cancelled = true; };
  }, [router.isReady, router.query.member, router.query.member_id, router.query.tab]);

  // ─── Hardware Bluetooth / USB QR wedge listener on Issue & Redeem tabs ───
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
          setSelectedMember(scanned);
          setSearchQuery('');
          setSearchResults([]);
          playSuccess();
          const name = `${scanned.first_name || ''} ${scanned.last_name || ''}`.trim() || 'Member';
          setToast({ type: 'success', text: `Loaded ${name} For Comps` });
        } else {
          const err = (typeof json?.error === 'string' && json.error) || json?.error?.message || 'Member Card Not Found';
          setToast({ type: 'error', text: err });
        }
      } catch {
        setToast({ type: 'error', text: 'Could Not Verify Member Card' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [tab]);

  // ─── Load venue settings, membership plans, and comp rates ───
  const loadCompRates = useCallback(async () => {
    const venueId = getVenueId();
    if (!venueId) return;
    setRatesLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/comps/rates?venue_id=${venueId}&active_only=false`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setCompRates(asArray(apiData(json).rates));
      }
    } catch (err) {
      console.warn('Load comp rates error:', err);
    } finally {
      setRatesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!getStaffSession()) return undefined;
    let cancelled = false;

    const loadStaticConfig = async () => {
      try {
        const settingsRes = await commanderFetch('/api/commander/settings');
        const settingsJson = await readJson(settingsRes);
        if (!cancelled && settingsRes.ok && settingsJson?.success) {
          const sd = apiData(settingsJson);
          setAutoCompRate(asNumber(sd.auto_comp_rate, 0));
          setTimeBillingRate(asNumber(sd.time_billing_rate, 0));
          setSettingsLoaded(true);
        }
      } catch (err) {
        console.warn('Settings load failed:', err);
      }

      const venueId = getVenueId();
      if (!venueId) return;

      try {
        const plansRes = await commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}`);
        const plansJson = await readJson(plansRes);
        if (!cancelled && plansRes.ok && plansJson?.success) {
          setMembershipPlans(asArray(apiData(plansJson).plans));
        }
      } catch (err) {
        console.warn('Membership plans load failed:', err);
      }

      if (!cancelled) {
        await loadCompRates();
      }
    };

    loadStaticConfig();
    return () => { cancelled = true; };
  }, [loadCompRates]);

  const loadExpiryReport = useCallback(async () => {
    const venueId = getVenueId();
    if (!venueId) return;
    let roleForCheck = staffRole;
    if (!roleForCheck && typeof window !== 'undefined') {
      try {
        roleForCheck = String(JSON.parse(getStaffSession() || '{}')?.role || '');
      } catch { roleForCheck = ''; }
    }
    if (!canDo(roleForCheck, 'comp.expiry')) {
      setExpiryReport(null);
      setExpiryError('');
      setExpiryLoading(false);
      return;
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
    } finally {
      setExpiryLoading(false);
    }
  }, [staffRole]);

  // ─── Fetch Dashboard & Comp Log data (server-aggregated KPIs + Top Earners) ───
  const fetchData = useCallback(async () => {
    const venueId = getVenueId();
    if (!venueId) return;

    if (tab === 'rates') {
      await loadCompRates();
      return;
    }

    if (tab === 'dashboard') {
      loadExpiryReport();
    }

    // Only the newest request may write to the page: a slow answer to an
    // earlier search or filter must not replace the one on screen.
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

      const top = asArray(d.top_earners);
      setTopEarners(top);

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

  // A new filter starts again from the first page of the log.
  useEffect(() => {
    setLogLimit(LOG_PAGE_SIZE);
  }, [logFilter, logDateFrom, logDateTo, debouncedLogSearch]);

  useEffect(() => {
    if (tab === 'dashboard' || tab === 'log' || tab === 'rates') {
      fetchData();
    }
  }, [fetchData, tab]);

  useCommanderSync(syncVenueId, () => fetchData(), { entities: ['members'] });

  // ─── Member search ───
  const searchMembers = useCallback(async (query) => {
    const q = (query || '').trim();
    if (q.length < 2) {
      setSearchResults([]);
      setSearchedQuery('');
      return;
    }
    setSearching(true);
    try {
      const venueId = getVenueId();
      const res = await commanderFetch(
        `/api/commander/members/search?q=${encodeURIComponent(q)}&limit=10${venueId ? `&venue_id=${venueId}` : ''}`
      );
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setSearchResults(asArray(json.data).filter(m => m && !String(m.id || '').startsWith('wl-')));
        setSearchedQuery(q);
      } else {
        setSearchResults([]);
        setSearchedQuery('');
        setToast({ type: 'error', text: extractError(json, `Member Search Failed (${res.status})`) });
      }
    } catch (err) {
      console.warn('Member search error:', err);
      setSearchResults([]);
      setSearchedQuery('');
      setToast({ type: 'error', text: 'Member Search Failed. Check Your Connection.' });
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    if (!debouncedSearchQuery || debouncedSearchQuery.trim().length < 2) {
      setSearchResults([]);
      setSearchedQuery('');
      return undefined;
    }
    searchMembers(debouncedSearchQuery);
    return undefined;
  }, [debouncedSearchQuery, searchMembers]);

  // ─── Audio feedback via shared soundEngine singleton (supersedes per-cue ctx.close() teardown) ───
  const playSuccessSound = () => {
    playSuccess();
  };

  const showSuccessPopup = ({ title, amount, detail, balance }) => {
    setSuccessOverlay({ title, amount, detail, balance });
    setTimeout(() => { setSuccessOverlay(null); }, 3200);
  };

  // ─── HTML-escaped Thermal Receipt & Redemption Voucher Auto-Printing ───
  const printCompReceipt = async (data) => {
    try {
      const safeMember = escapeHtml(data.memberName);
      const safeCategory = escapeHtml(data.category);
      const safeNotes = escapeHtml(data.notes || '');
      const safeAuth = escapeHtml(data.authorizedBy || 'Staff');
      const safeTime = escapeHtml(data.timestamp || new Date().toLocaleString());
      const safeDuration = escapeHtml(data.durationLabel || '');

      const amountLine = data.isMembership
        ? `<div class="amount">${safeDuration}</div>
           <div class="center bold" style="font-size:16px;margin:-8px 0 4px">$${Number(data.amount || 0).toFixed(2)} Club Expense</div>`
        : `<div class="amount">$${Number(data.amount || 0).toFixed(2)}</div>`;

      const balanceLine = data.isMembership && data.newExpires
        ? `<div class="row"><span>Active Through:</span><span class="bold">${escapeHtml(new Date(data.newExpires).toLocaleDateString())}</span></div>`
        : `<div class="row"><span>New Comp Balance:</span><span class="bold">$${Number(data.newBalance || 0).toFixed(2)}</span></div>`;

      const html = `<!DOCTYPE html>
        <html>
        <head><title>Comp Receipt</title>
        <style>
          @page { margin: 0; size: 80mm auto; }
          body { font-family: 'Courier New', monospace; width: 280px; margin: 0 auto; padding: 16px 0; color: #000; }
          .center { text-align: center; }
          .divider { border-top: 1px dashed #000; margin: 8px 0; }
          .bold { font-weight: bold; }
          .row { display: flex; justify-content: space-between; margin: 4px 0; font-size: 12px; gap: 8px; }
          h2 { margin: 0 0 4px; font-size: 16px; }
          .amount { font-size: 26px; font-weight: bold; text-align: center; margin: 10px 0; }
          .footer { font-size: 10px; text-align: center; margin-top: 14px; color: #444; }
          .stamp { border: 2px solid #000; padding: 4px 12px; display: inline-block; font-weight: bold; font-size: 11px; margin-top: 8px; letter-spacing: 1px; }
        </style>
        </head>
        <body>
          <div class="center">
            <h2>COMP AWARD RECEIPT</h2>
            <p style="font-size:11px;margin:0;">Smarter.Poker Club Commander</p>
          </div>
          <div class="divider"></div>
          <div class="row"><span>Date:</span><span>${safeTime}</span></div>
          <div class="row"><span>Member:</span><span class="bold">${safeMember}</span></div>
          <div class="row"><span>Category:</span><span>${safeCategory}</span></div>
          ${safeNotes ? `<div class="row"><span>Notes:</span><span>${safeNotes}</span></div>` : ''}
          <div class="divider"></div>
          ${amountLine}
          <div class="divider"></div>
          ${balanceLine}
          <div class="row"><span>Authorized By:</span><span>${safeAuth}</span></div>
          <div class="center" style="margin-top:12px;"><span class="stamp">STAFF PIN VERIFIED</span></div>
          <div class="footer">
            <p>This Comp Has Been Logged And Documented.</p>
          </div>
        </body>
        </html>`;

      const thermalReceipts = [{
        venueName: 'Club Commander',
        title: 'COMP AWARD RECEIPT',
        lines: [
          { label: 'Date', value: data.timestamp || new Date().toLocaleString() },
          { label: 'Member', value: data.memberName || 'Member' },
          { label: 'Category', value: data.category || 'Comp' },
          ...(data.isMembership && data.durationLabel ? [{ label: 'Plan', value: data.durationLabel }] : []),
          ...(data.notes ? [{ label: 'Notes', value: data.notes }] : []),
          data.isMembership && data.newExpires
            ? { label: 'Active Through', value: new Date(data.newExpires).toLocaleDateString() }
            : { label: 'New Balance', value: `$${Number(data.newBalance || 0).toFixed(2)}` },
          { label: 'Authorized By', value: data.authorizedBy || 'Staff' },
        ],
        total: `$${Number(data.amount || 0).toFixed(2)}`,
        footer: ['STAFF PIN VERIFIED', 'Club Commander'],
      }];

      const res = await autoPrintReceipt({ html, thermalReceipts, title: 'Comp Receipt' });
      if (!res.printed) {
        setToast({ type: 'error', text: 'Could Not Auto-Print Receipt. Check Printer Settings.' });
      }
    } catch (e) {
      console.warn('Receipt print failed:', e);
    }
  };

  const printRedemptionVoucher = async (v) => {
    try {
      const safeCode = escapeHtml(v.voucher_code || 'VOUCHER');
      const safeMember = escapeHtml(v.member_name || 'Member');
      const safeLabel = escapeHtml(v.redemption_label || v.redemption_type || 'Comp Redemption');
      const safeLocation = escapeHtml(v.location || '');
      const safeNotes = escapeHtml(v.notes || '');
      const safeAuth = escapeHtml(v.authorized_by || 'Staff');
      const safeDate = escapeHtml(v.created_at ? new Date(v.created_at).toLocaleString() : new Date().toLocaleString());

      const html = `<!DOCTYPE html>
        <html>
        <head><title>Comp Redemption Voucher</title>
        <style>
          @page { margin: 0; size: 80mm auto; }
          body { font-family: 'Courier New', monospace; width: 280px; margin: 0 auto; padding: 16px 0; color: #000; }
          .center { text-align: center; }
          .divider { border-top: 1px dashed #000; margin: 8px 0; }
          .bold { font-weight: bold; }
          .row { display: flex; justify-content: space-between; margin: 4px 0; font-size: 12px; gap: 8px; }
          .code { font-size: 14px; font-weight: bold; letter-spacing: 2px; border: 1px solid #000; padding: 4px 8px; display: inline-block; margin-top: 6px; }
          .amount { font-size: 28px; font-weight: bold; text-align: center; margin: 10px 0; }
          .footer { font-size: 10px; text-align: center; margin-top: 14px; color: #444; }
        </style>
        </head>
        <body>
          <div class="center">
            <h2 style="margin:0;font-size:16px;">COMP REDEMPTION VOUCHER</h2>
            <p style="font-size:11px;margin:2px 0 0;">Smarter.Poker Club Commander</p>
            <div class="code">${safeCode}</div>
          </div>
          <div class="divider"></div>
          <div class="row"><span>Date:</span><span>${safeDate}</span></div>
          <div class="row"><span>Member:</span><span class="bold">${safeMember}</span></div>
          <div class="row"><span>Redeem For:</span><span class="bold">${safeLabel}</span></div>
          ${safeLocation ? `<div class="row"><span>Location:</span><span>${safeLocation}</span></div>` : ''}
          ${Number(v.time_minutes_added) > 0 ? `<div class="row"><span>Table Time Added:</span><span class="bold">${escapeHtml(formatDurationMinutes(v.time_minutes_added))}</span></div>` : ''}
          ${safeNotes ? `<div class="row"><span>Notes:</span><span>${safeNotes}</span></div>` : ''}
          <div class="divider"></div>
          <div class="amount">$${Number(v.amount || 0).toFixed(2)}</div>
          <div class="center" style="font-size:11px;font-weight:bold;">REDEEMED VALUE</div>
          <div class="divider"></div>
          <div class="row"><span>Remaining Balance:</span><span class="bold">$${Number(v.new_balance || 0).toFixed(2)}</span></div>
          <div class="row"><span>Processed By:</span><span>${safeAuth}</span></div>
          <div class="footer">
            <p>Present This Voucher At Point Of Service.</p>
          </div>
        </body>
        </html>`;

      const thermalReceipts = [{
        venueName: 'Club Commander',
        title: 'COMP REDEMPTION VOUCHER',
        lines: [
          { label: 'Voucher Code', value: v.voucher_code || 'VOUCHER' },
          { label: 'Date', value: v.created_at ? new Date(v.created_at).toLocaleString() : new Date().toLocaleString() },
          { label: 'Member', value: v.member_name || 'Member' },
          { label: 'Redeem For', value: v.redemption_label || v.redemption_type || 'Comp Redemption' },
          ...(v.location ? [{ label: 'Location', value: v.location }] : []),
          ...(Number(v.time_minutes_added) > 0 ? [{ label: 'Table Time', value: formatDurationMinutes(v.time_minutes_added) }] : []),
          ...(v.notes ? [{ label: 'Notes', value: v.notes }] : []),
          { label: 'Remaining', value: `$${Number(v.new_balance || 0).toFixed(2)}` },
          { label: 'Processed By', value: v.authorized_by || 'Staff' },
        ],
        total: `$${Number(v.amount || 0).toFixed(2)}`,
        footer: ['Present This Voucher At Point Of Service.', 'Club Commander'],
      }];

      const res = await autoPrintReceipt({ html, thermalReceipts, title: 'Comp Redemption Voucher' });
      if (!res.printed) {
        setToast({ type: 'error', text: 'Could Not Auto-Print Voucher. Check Printer Settings.' });
      }
    } catch (e) {
      console.warn('Voucher print failed:', e);
    }
  };

  // ─── Open Unified PIN Modal (generates stable per-submission idempotency key once) ───
  const openPinModal = (mode, payload = null) => {
    setPinCode('');
    setPinError('');
    const targetKey = selectedMember?.id || payload?.logEntry?.id || payload?.id || 'op';
    const idempotencyKey = `${mode}_${targetKey}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setPinContext({ mode, payload, idempotencyKey });
  };

  // ─── Unified PIN Verification & Execution (double-Enter locked + stable idempotency key) ───
  const handlePinAuthorize = async () => {
    if (!pinContext || verifyingRef.current) return;
    if (!pinCode || pinCode.length !== 4) {
      setPinError('Enter Your 4-Digit Staff PIN');
      return;
    }

    verifyingRef.current = true;
    setVerifying(true);
    setPinError('');
    try {
      const venueId = getVenueId();
      const pinRes = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, pin_code: pinCode }),
      });
      const pinJson = await readJson(pinRes);
      const pinData = apiData(pinJson);

      if (!pinRes.ok || !pinJson?.success || !pinData.valid) {
        setPinError(extractError(pinJson, 'Invalid PIN. Please Try Again.'));
        return;
      }

      const authorizer = pinData.staff;
      const authorizerName = authorizer?.display_name || 'Staff';

      // Manager/Owner/Dualrate gate for Award, Void, and Rate CRUD
      if (['award', 'void', 'rate_save', 'rate_toggle', 'rate_delete'].includes(pinContext.mode)) {
        if (!authorizer?.role || !COMP_ROLES.includes(authorizer.role)) {
          setPinError(`Insufficient Permissions. ${authorizer?.role ? authorizer.role.charAt(0).toUpperCase() + authorizer.role.slice(1) : 'Staff'} Role Cannot Perform This Action. Requires Owner, Manager, Or Dual Rate.`);
          return;
        }
      }

      const ctx = pinContext;
      setPinContext(null);
      setPinCode('');

      if (ctx.mode === 'award') {
        await executeAwardComp(authorizer, authorizerName, ctx.idempotencyKey);
      } else if (ctx.mode === 'redeem') {
        await executeRedeemComp(authorizer, authorizerName, ctx.idempotencyKey);
      } else if (ctx.mode === 'void') {
        await executeVoidComp(ctx.payload, authorizer, authorizerName);
      } else if (ctx.mode === 'rate_save') {
        await executeSaveRate(ctx.payload, authorizer);
      } else if (ctx.mode === 'rate_toggle') {
        await executeToggleRate(ctx.payload, authorizer);
      } else if (ctx.mode === 'rate_delete') {
        await executeDeleteRate(ctx.payload, authorizer);
      }
    } catch (err) {
      console.warn('PIN authorization error:', err);
      setPinError('Network Error. Please Try Again.');
    } finally {
      verifyingRef.current = false;
      setVerifying(false);
    }
  };

  // ─── Execute Award Comp with Signed Manager Override ───
  const executeAwardComp = async (authorizer, authorizerName, stableIdempotencyKey) => {
    if (!selectedMember || !selectedCategory) return;
    if (String(selectedMember.id || '').startsWith('wl-')) {
      const msg = 'Waitlist Guest Must Be Registered As A Member Before Receiving Comps';
      setAwardError(msg);
      setToast({ type: 'error', text: msg });
      return;
    }
    setAwarding(true);
    setAwardError('');
    try {
      const catLabel = COMP_CATEGORIES.find(c => c.key === selectedCategory)?.label || selectedCategory;
      const isMembership = selectedCategory === 'free_membership';
      const isFreeTime = selectedCategory === 'free_time';
      const durationLabel = isMembership
        ? (MEMBERSHIP_DURATIONS.find(d => d.key === compAmount)?.label || `${compAmount} Days`)
        : null;

      const numericAmount = isMembership
        ? (parseFloat(membershipCost) || 0)
        : isFreeTime
          ? (parseFloat(compAmount) || 0)
          : parseFloat(compAmount);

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
        notes: selectedCategory === 'free_food' && compLocation
          ? `Location: ${compLocation}${compNotes ? ' - ' + compNotes : ''}`
          : (compNotes || ''),
        authorized_by: authorizerName,
        authorized_pin: true,
        override_staff_session: authorizer,
        idempotency_key: stableIdempotencyKey || `award_${selectedMember.id}_${Date.now()}`,
      };
      if (isMembership) body.membership_days = parseInt(compAmount, 10);
      if (isFreeTime && timeMinutes) body.time_minutes = parseInt(timeMinutes, 10);

      const res = await commanderFetch('/api/commander/comps/balances', {
        method: 'POST',
        headers: buildOverrideHeaders(authorizer),
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractError(json, `Failed To Issue Comp (${res.status})`);
        setAwardError(msg);
        setToast({ type: 'error', text: msg });
        return;
      }

      const d = apiData(json);
      broadcastChange('members');
      busEmit.celebration('confetti');

      const receiptData = {
        memberName: `${selectedMember.first_name} ${selectedMember.last_name}`,
        amount: numericAmount,
        category: catLabel,
        durationLabel,
        isMembership,
        notes: compNotes,
        authorizedBy: authorizerName,
        // asNumber(null) is 0: an answer with no balance must not print a
        // receipt that says the member has nothing.
        newBalance: d.new_balance === null || d.new_balance === undefined
          ? asNumber(selectedMember.comp_balance, 0) + (isMembership || isFreeTime ? 0 : numericAmount)
          : asNumber(d.new_balance, asNumber(selectedMember.comp_balance, 0)),
        newExpires: d.membership_expires || null,
        timestamp: new Date().toLocaleString(),
      };
      setLastAwardData(receiptData);
      setAwarded(true);

      playSuccessSound();
      showSuccessPopup({
        title: 'Comp Issued',
        amount: isMembership
          ? receiptData.durationLabel
          : isFreeTime
            ? `${formatDurationMinutes(timeMinutes)} ($${receiptData.amount.toFixed(2)})`
            : `$${receiptData.amount.toFixed(2)}`,
        detail: `${catLabel} - ${receiptData.memberName}`,
        balance: isMembership && receiptData.newExpires
          ? `Active Through ${new Date(receiptData.newExpires).toLocaleDateString()}`
          : `Comp Balance: $${receiptData.newBalance.toFixed(2)}`,
      });

      printCompReceipt(receiptData);
      setSelectedMember(prev => prev ? {
        ...prev,
        comp_balance: receiptData.newBalance,
        time_balance_minutes: d.new_time_balance ?? prev.time_balance_minutes,
      } : prev);
    } catch (err) {
      console.warn('Award comp error:', err);
      const msg = 'Network Error. Please Try Again.';
      setAwardError(msg);
      setToast({ type: 'error', text: msg });
    } finally {
      setAwarding(false);
    }
  };

  // ─── Execute Comp Redemption Desk (CP-P1-1) ───
  const executeRedeemComp = async (authorizer, authorizerName, stableIdempotencyKey) => {
    if (!selectedMember || !redeemCategory) return;
    if (String(selectedMember.id || '').startsWith('wl-')) {
      const msg = 'Waitlist Guest Must Be Registered As A Member Before Redeeming Comps';
      setRedeemError(msg);
      setToast({ type: 'error', text: msg });
      return;
    }
    setRedeeming(true);
    setRedeemError('');
    try {
      const parsedAmount = parseFloat(redeemAmount);
      const venueId = getVenueId();

      // Omit client-computed time_minutes on cash_time so /api/comps/redeem
      // authoritatively computes earned minutes from live DB time_billing_rate.
      const res = await commanderFetch('/api/commander/comps/redeem', {
        method: 'POST',
        headers: buildOverrideHeaders(authorizer),
        body: JSON.stringify({
          venue_id: venueId,
          member_id: selectedMember.id,
          amount: parsedAmount,
          redemption_type: redeemCategory,
          location: redeemLocation.trim() || undefined,
          notes: redeemNotes.trim() || undefined,
          authorized_by: authorizerName,
          authorized_pin: true,
          override_staff_session: authorizer,
          idempotency_key: stableIdempotencyKey || `redeem_${selectedMember.id}_${Date.now()}`,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractError(json, `Redemption Failed (${res.status})`);
        setRedeemError(msg);
        setToast({ type: 'error', text: msg });
        return;
      }

      const voucher = apiData(json);
      setRedeemedVoucher(voucher);
      setSelectedMember(prev => prev ? {
        ...prev,
        comp_balance: asNumber(voucher.new_balance, prev.comp_balance),
        time_balance_minutes: voucher.new_time_balance ?? prev.time_balance_minutes,
      } : prev);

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
      const msg = 'Network Error. Please Try Again.';
      setRedeemError(msg);
      setToast({ type: 'error', text: msg });
    } finally {
      setRedeeming(false);
    }
  };

  // ─── Execute Void/Revoke Comp with Signed Manager Override (refactored to async/await) ───
  const executeVoidComp = async (payload, authorizer, authorizerName) => {
    const { logEntry, actionLabel } = payload || {};
    if (!logEntry?.id) return;
    setVoidingId(logEntry.id);
    try {
      const res = await commanderFetch('/api/commander/comps/balances', {
        method: 'PATCH',
        headers: buildOverrideHeaders(authorizer),
        body: JSON.stringify({
          comp_log_id: logEntry.id,
          authorized_by: authorizerName,
          authorized_pin: true,
          override_staff_session: authorizer,
          void_reason: `${actionLabel} By ${authorizerName}`,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Void Failed (${res.status})`) });
        return;
      }
      const d = apiData(json);
      playSuccessSound();
      showSuccessPopup({
        title: `${actionLabel} Processed`,
        amount: `$${Math.abs(asNumber(logEntry.amount, 0)).toFixed(2)}`,
        detail: `${logEntry.member_name || 'Member'} - ${logEntry.type === 'redeem' ? 'Redemption Returned' : 'Comp Reversed'}`,
        balance: `New Balance: $${asNumber(d.new_balance, 0).toFixed(2)}`,
      });
      broadcastChange('members');
      await fetchData();
    } catch (err) {
      console.warn('Void comp error:', err);
      setToast({ type: 'error', text: 'Void Failed. Check Your Connection.' });
    } finally {
      setVoidingId(null);
    }
  };

  // ─── Comp Rates CRUD Executions (CP-P1-1) ───
  const executeSaveRate = async (formPayload, authorizer) => {
    setRateSaving(true);
    try {
      const isEdit = Boolean(formPayload.id);
      const nextSettings = {
        ...(formPayload.extra_settings && typeof formPayload.extra_settings === 'object' ? formPayload.extra_settings : {}),
      };
      const preservedTail = Array.isArray(formPayload.extra_happy_hour_windows)
        ? formPayload.extra_happy_hour_windows
        : [];
      const primaryWindow = formPayload.happy_hour_enabled
        && Array.isArray(formPayload.happy_hour_days)
        && formPayload.happy_hour_days.length > 0
        && formPayload.happy_hour_start
        && formPayload.happy_hour_end
        ? [{
            days: formPayload.happy_hour_days,
            start_time: formPayload.happy_hour_start,
            end_time: formPayload.happy_hour_end,
          }]
        : [];
      nextSettings.happy_hour_windows = [...primaryWindow, ...preservedTail];

      const {
        happy_hour_enabled: _omitEnabled,
        happy_hour_days: _omitDays,
        happy_hour_start: _omitStart,
        happy_hour_end: _omitEnd,
        extra_happy_hour_windows: _omitExtraWindows,
        extra_settings: _omitExtra,
        ...cleanForm
      } = formPayload;

      const res = await commanderFetch('/api/commander/comps/rates', {
        method: isEdit ? 'PUT' : 'POST',
        headers: buildOverrideHeaders(authorizer),
        body: JSON.stringify({
          ...cleanForm,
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
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Failed To Save Rate (${res.status})`) });
        return;
      }
      setRateModalOpen(false);
      setRateForm(EMPTY_RATE_FORM);
      setToast({ type: 'success', text: isEdit ? 'Comp Rate Updated' : 'Comp Rate Created' });
      await loadCompRates();
      broadcastChange('settings');
    } catch (err) {
      console.warn('Save comp rate error:', err);
      setToast({ type: 'error', text: 'Failed To Save Comp Rate. Check Your Connection.' });
    } finally {
      setRateSaving(false);
    }
  };

  // ─── Inactivity Comp Expiry Actions (Owner / Manager Only) ───
  const handleSaveExpiryPolicy = async () => {
    const venueId = getVenueId();
    if (!venueId || !canManageExpiry) return;
    setExpiryBusy('policy');
    try {
      const res = await commanderFetch('/api/commander/comps/expiry', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          comp_expiry_days: parseInt(expiryPolicyDays, 10) || 0,
          comp_expiry_warning_days: parseInt(expiryWarningDays, 10) || 14,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Failed To Save Policy (${res.status})`) });
        return;
      }
      const d = apiData(json);
      if (d?.report_truncated) {
        setExpiryReport(null);
        setExpiryError(d.warning || 'Policy Saved, But Aging Report Exceeded Row Limit');
        setToast({ type: 'success', text: json.message || 'Policy Saved, But Aging Report Exceeded Row Limit' });
      } else {
        setExpiryError('');
        setExpiryReport(d);
        setToast({ type: 'success', text: json.message || 'Comp Expiry Policy Saved' });
      }
    } catch (err) {
      console.warn('Save comp expiry policy error:', err);
      setToast({ type: 'error', text: 'Failed To Save Comp Expiry Policy. Check Your Connection.' });
    } finally {
      setExpiryBusy('');
    }
  };

  const handleSendExpiryWarnings = async () => {
    const venueId = getVenueId();
    if (!venueId || !canManageExpiry || !expiryReport) return;
    const count = asNumber(expiryReport.expiring_soon_count, 0);
    const amt = asNumber(expiryReport.expiring_soon_amount, 0);
    const ok = await requestConfirm({
      title: 'Send Expiry Warnings',
      message: `Send Comp Expiry Warning Notifications To ${count} Member${count === 1 ? '' : 's'} Holding $${amt.toFixed(2)} Expiring Soon? Members Already Warned In This Window Will Be Skipped.`,
      confirmLabel: 'Send Warnings',
      cancelLabel: 'Cancel',
      variant: 'warning',
    });
    if (!ok) return;
    setExpiryBusy('warnings');
    try {
      const res = await commanderFetch('/api/commander/comps/expiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, action: 'send_warnings' }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Failed To Send Warnings (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: json.message || 'Expiry Warnings Sent' });
      await loadExpiryReport();
    } catch (err) {
      console.warn('Send expiry warnings error:', err);
      setToast({ type: 'error', text: 'Failed To Send Expiry Warnings. Check Your Connection.' });
    } finally {
      setExpiryBusy('');
    }
  };

  const handleExpireInactiveComps = async () => {
    const venueId = getVenueId();
    if (!venueId || !canManageExpiry || !expiryReport) return;
    const count = asNumber(expiryReport.eligible_expiry_count, 0);
    const amt = asNumber(expiryReport.eligible_expiry_amount, 0);
    const ok = await requestConfirm({
      title: 'Expire Inactive Comps',
      message: `Zero Out $${amt.toFixed(2)} Across ${count} Inactive Member${count === 1 ? '' : 's'} Under The ${expiryReport.policy?.comp_expiry_days || 0}-Day Policy? Every Expiration Is Recorded In The Comp Log And Audit Trail.`,
      confirmLabel: 'Expire Inactive Comps',
      cancelLabel: 'Cancel',
      variant: 'danger',
    });
    if (!ok) return;
    setExpiryBusy('expire');
    try {
      const res = await commanderFetch('/api/commander/comps/expiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, action: 'expire_inactive' }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Failed To Expire Comps (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: json.message || 'Inactive Comps Expired' });
      broadcastChange('members');
      await fetchData();
    } catch (err) {
      console.warn('Expire inactive comps error:', err);
      setToast({ type: 'error', text: 'Failed To Expire Inactive Comps. Check Your Connection.' });
    } finally {
      setExpiryBusy('');
    }
  };

  const executeToggleRate = async (rate, authorizer) => {
    try {
      const res = await commanderFetch('/api/commander/comps/rates', {
        method: 'PATCH',
        headers: buildOverrideHeaders(authorizer),
        body: JSON.stringify({
          id: rate.id,
          is_active: !rate.is_active,
          override_staff_session: authorizer,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Failed To Update Rate (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: `${rate.name}: ${!rate.is_active ? 'Enabled' : 'Disabled'}` });
      await loadCompRates();
    } catch (err) {
      console.warn('Toggle rate error:', err);
      setToast({ type: 'error', text: 'Failed To Update Rate. Check Your Connection.' });
    }
  };

  const executeDeleteRate = async (rate, authorizer) => {
    try {
      const res = await commanderFetch(`/api/commander/comps/rates?id=${encodeURIComponent(rate.id)}`, {
        method: 'DELETE',
        headers: buildOverrideHeaders(authorizer),
        body: JSON.stringify({ id: rate.id, override_staff_session: authorizer }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, `Failed To Delete Rate (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: `Deleted Comp Rate: ${rate.name}` });
      await loadCompRates();
    } catch (err) {
      console.warn('Delete rate error:', err);
      setToast({ type: 'error', text: 'Failed To Delete Rate. Check Your Connection.' });
    }
  };

  const resetIssueFlow = () => {
    setSelectedCategory(null);
    setCompAmount('');
    setMembershipCost('');
    setCompNotes('');
    setCompLocation('');
    setTimeMinutes('');
    setAwarded(false);
    setAwardError('');
    setLastAwardData(null);
  };

  const resetRedeemFlow = () => {
    setRedeemCategory(null);
    setRedeemAmount('');
    setRedeemLocation('');
    setRedeemNotes('');
    setRedeemedVoucher(null);
    setRedeemError('');
  };

  const clearSelectedMember = () => {
    setSelectedMember(null);
    setSearchQuery('');
    setSearchResults([]);
    setSearchedQuery('');
    resetIssueFlow();
    resetRedeemFlow();
  };

  // Export current Comp Log rows to CSV (formula-injection protected)
  const exportLogCsv = () => {
    if (compLog.length === 0) return;
    const headers = ['Date', 'Member', 'Type', 'Category', 'Amount', 'Reason', 'Authorized By', 'Status'];
    const csvRows = [headers.map(escapeCsvCell).join(',')];
    compLog.forEach(t => {
      const isVoided = t.is_voided || t.type === 'void' || voidedIdsSet.has(String(t.id));
      const row = [
        t.created_at ? new Date(t.created_at).toISOString() : '',
        t.member_name || 'Member',
        t.type || 'award',
        t.comp_category || 'cash_bonus',
        Number(t.amount || 0).toFixed(2),
        t.reason || '',
        t.authorized_by || '',
        t.type === 'void' ? 'Void Entry' : isVoided ? 'Voided' : 'Active',
      ].map(escapeCsvCell);
      csvRows.push(row.join(','));
    });
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `comp-log-${businessDateKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const voidedIdsSet = useMemo(() => new Set(voidedIds.map(String)), [voidedIds]);

  const TABS = [
    { key: 'dashboard', label: 'Dashboard', icon: BarChart3 },
    { key: 'issue', label: 'Issue Comp', icon: Gift },
    { key: 'redeem', label: 'Redeem', icon: Receipt },
    { key: 'log', label: 'Comp Log', icon: FileText },
    { key: 'rates', label: 'Rates', icon: TrendingUp },
  ];

  // Issue Comp button disabled validation (CP-P0-6: free_food checks BOTH location AND amount > 0)
  const issueDisabled = (() => {
    if (awarding || !selectedMember || !selectedCategory) return true;
    if (selectedCategory === 'free_membership') {
      return !compAmount || !membershipCost || parseFloat(membershipCost) < 0;
    }
    if (selectedCategory === 'free_time') {
      return !timeMinutes || parseInt(timeMinutes, 10) <= 0;
    }
    if (selectedCategory === 'free_food') {
      return !compLocation.trim() || !compAmount || parseFloat(compAmount) <= 0;
    }
    return !compAmount || parseFloat(compAmount) <= 0;
  })();

  // Redeem Comp button disabled validation
  const memberCompBalance = asNumber(selectedMember?.comp_balance, 0);
  const parsedRedeemAmt = parseFloat(redeemAmount);
  const redeemExceedsBalance = Number.isFinite(parsedRedeemAmt) && parsedRedeemAmt > memberCompBalance;
  // Cash Time is priced by the room's time billing rate. With no rate there is
  // nothing to buy, and the server refuses it.
  const cashTimeUnavailable = redeemCategory === 'cash_time' && settingsLoaded && timeBillingRate <= 0;
  const redeemDisabled = redeeming
    || !selectedMember
    || !redeemCategory
    || !Number.isFinite(parsedRedeemAmt)
    || parsedRedeemAmt <= 0
    || redeemExceedsBalance
    || cashTimeUnavailable;

  const pinModalMeta = (() => {
    if (!pinContext) return null;
    if (pinContext.mode === 'award') {
      return {
        title: 'Manager PIN Required',
        subtitle: `Authorize ${COMP_CATEGORIES.find(c => c.key === selectedCategory)?.label || 'Comp'} For ${selectedMember?.first_name || ''} ${selectedMember?.last_name || ''}`,
        accent: '#1054AE',
        cta: 'Authorize',
      };
    }
    if (pinContext.mode === 'redeem') {
      return {
        title: 'Staff PIN Required',
        subtitle: `Redeem $${Number(parsedRedeemAmt || 0).toFixed(2)} ${REDEMPTION_CATEGORIES.find(c => c.key === redeemCategory)?.label || 'Comp'} For ${selectedMember?.first_name || ''} ${selectedMember?.last_name || ''}`,
        accent: '#0C55C0',
        cta: 'Confirm Redemption',
      };
    }
    if (pinContext.mode === 'void') {
      const { logEntry, actionLabel } = pinContext.payload || {};
      return {
        title: `${actionLabel || 'Void'} Comp`,
        subtitle: logEntry?.type === 'redeem'
          ? `Return $${Math.abs(asNumber(logEntry?.amount, 0)).toFixed(2)} To ${logEntry?.member_name || 'Member'} (Reverses This Redemption)`
          : `Reverse $${Math.abs(asNumber(logEntry?.amount, 0)).toFixed(2)} From ${logEntry?.member_name || 'Member'}`,
        accent: '#EF4444',
        cta: actionLabel || 'Void',
      };
    }
    if (pinContext.mode === 'rate_delete') {
      return {
        title: 'Manager PIN Required',
        subtitle: `Delete Comp Rate "${pinContext.payload?.name || ''}"`,
        accent: '#EF4444',
        cta: 'Delete Rate',
      };
    }
    if (pinContext.mode === 'rate_toggle') {
      return {
        title: 'Manager PIN Required',
        subtitle: `${pinContext.payload?.is_active === false ? 'Enable' : 'Disable'} Comp Rate "${pinContext.payload?.name || ''}"`,
        accent: '#0C55C0',
        cta: pinContext.payload?.is_active === false ? 'Enable Rate' : 'Disable Rate',
      };
    }
    return {
      title: 'Manager PIN Required',
      subtitle: 'Authorize Comp Rate Configuration Change',
      accent: '#0C55C0',
      cta: 'Authorize',
    };
  })();

  return (
    <CommanderLayout title="Comp System" backHref="/commander/dashboard?card=displays">
      <>
        <SEOHead
          title="Commander - Comps & Rewards"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />
        <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">

          {successOverlay && (
            <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80">
              <div className="text-center px-6">
                <div className="w-24 h-24 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto mb-5">
                  <Check className="w-14 h-14 text-[#F2F7FF]" />
                </div>
                <h2 className="text-2xl font-bold text-white mb-2">{successOverlay.title}</h2>
                <p className="text-4xl font-black text-[#F2F7FF] mb-3">{successOverlay.amount}</p>
                <p className="text-base text-[#BDD0E2] mb-1">{successOverlay.detail}</p>
                {successOverlay.balance && (
                  <p className="text-sm font-semibold text-[#F2F7FF] mt-2 bg-[#0C55C0]/10 px-4 py-2 rounded-xl inline-block">
                    {successOverlay.balance}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* ═══ Unified Staff/Manager PIN Modal ═══ */}
          {pinContext && pinModalMeta && (
            <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center px-4">
              <div className="bg-[#0A1829] rounded-2xl w-full max-w-sm border border-[#445E77] shadow-2xl">
                <div className="p-5 text-center border-b border-[#445E77]">
                  <div className="w-14 h-14 rounded-full bg-[#1054AE]/10 flex items-center justify-center mx-auto mb-3">
                    <Shield className="w-7 h-7 text-[#F2F7FF]" />
                  </div>
                  <h3 className="text-lg font-bold text-white">{pinModalMeta.title}</h3>
                  <p className="text-sm text-[#BDD0E2] mt-1">{pinModalMeta.subtitle}</p>
                </div>
                <div className="p-5 space-y-4">
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={pinCode}
                    onChange={e => { setPinCode(e.target.value.replace(/\D/g, '')); setPinError(''); }}
                    onKeyDown={e => { if (e.key === 'Enter' && !verifying) handlePinAuthorize(); }}
                    placeholder="Enter 4-Digit PIN"
                    autoFocus
                    className="w-full px-4 py-4 bg-[#040D18] border border-[#5A7590] rounded-xl text-white text-center text-2xl tracking-[0.5em] placeholder:text-[#93A9C0] placeholder:tracking-normal placeholder:text-base focus:outline-none focus:border-[#1054AE]"
                  />
                  {pinError && (
                    <p className="text-sm text-[#EF4444] text-center">{pinError}</p>
                  )}
                  <div className="flex gap-3">
                    <SatinButton
                      variant="secondary"
                      onClick={() => { setPinContext(null); setPinCode(''); setPinError(''); }}
                      className="flex-1 py-3 font-medium justify-center"
                    >
                      Cancel
                    </SatinButton>
                    <SatinButton
                      variant={pinModalMeta.accent === '#EF4444' ? 'danger' : 'primary'}
                      onClick={handlePinAuthorize}
                      disabled={verifying || pinCode.length !== 4}
                      className="flex-1 py-3 font-medium flex items-center justify-center gap-2"
                    >
                      {verifying ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />}
                      {verifying ? 'Verifying...' : pinModalMeta.cta}
                    </SatinButton>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ═══ Rate Create/Edit Modal (CP-P1-1) ═══ */}
          {rateModalOpen && (
            <div className="fixed inset-0 bg-black/70 z-40 flex items-center justify-center px-4">
              <div className="bg-[#0A1829] rounded-2xl w-full max-w-md border border-[#445E77] shadow-2xl max-h-[90vh] overflow-y-auto">
                <div className="p-4 border-b border-[#445E77] flex items-center justify-between">
                  <h3 className="text-base font-bold text-white">
                    {rateForm.id ? 'Edit Comp Rate' : 'New Comp Rate'}
                  </h3>
                  <button
                    onClick={() => { setRateModalOpen(false); setRateForm(EMPTY_RATE_FORM); }}
                    aria-label="Close Rate Modal"
                    className="p-1 text-[#BDD0E2]"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-4 space-y-3">
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Rate Name</label>
                    <input
                      type="text"
                      value={rateForm.name}
                      onChange={e => setRateForm(f => ({ ...f, name: e.target.value }))}
                      placeholder="E.g., High-Stakes PLO Hourly"
                      className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs text-[#BDD0E2] block mb-1">Rate Type</label>
                      <select
                        value={rateForm.rate_type}
                        onChange={e => setRateForm(f => ({
                          ...f,
                          rate_type: e.target.value,
                          unit_label: unitLabelForRateType(e.target.value),
                          ...(e.target.value === 'tournament' ? { min_stakes: '', game_types: '' } : {}),
                        }))}
                        className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm"
                      >
                        {RATE_TYPE_OPTIONS.map(opt => (
                          <option key={opt.key} value={opt.key}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2] block mb-1">Comp Value ($)</label>
                      <input
                        type="number"
                        step="0.25"
                        min="0"
                        value={rateForm.comp_value}
                        onChange={e => setRateForm(f => ({ ...f, comp_value: e.target.value }))}
                        className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                      />
                    </div>
                  </div>
                  <div className={`grid ${rateForm.rate_type === 'tournament' ? 'grid-cols-1' : 'grid-cols-2'} gap-3`}>
                    <div>
                      <label className="text-xs text-[#BDD0E2] block mb-1">Game Types</label>
                      <input
                        type="text"
                        value={rateForm.game_types}
                        onChange={e => setRateForm(f => ({ ...f, game_types: e.target.value }))}
                        placeholder={rateForm.rate_type === 'tournament' ? 'All Games (Or E.g. NLH, PLO)' : 'NLH, PLO, Mixed'}
                        className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm"
                      />
                    </div>
                    {rateForm.rate_type !== 'tournament' && (
                      <div>
                        <label className="text-xs text-[#BDD0E2] block mb-1">Min Stakes</label>
                        <input
                          type="text"
                          value={rateForm.min_stakes}
                          onChange={e => setRateForm(f => ({ ...f, min_stakes: e.target.value }))}
                          placeholder="E.g., 2/5"
                          className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm"
                        />
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="comp-rate-weekday-multiplier" className="text-xs text-[#BDD0E2] block mb-1">Weekday Multiplier</label>
                      <input
                        id="comp-rate-weekday-multiplier"
                        type="number"
                        step="0.1"
                        min="0.5"
                        value={rateForm.weekday_multiplier}
                        onChange={e => setRateForm(f => ({ ...f, weekday_multiplier: e.target.value }))}
                        className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label htmlFor="comp-rate-happy-hour-multiplier" className="text-xs text-[#BDD0E2] block mb-1">Happy Hour Multiplier</label>
                      <input
                        id="comp-rate-happy-hour-multiplier"
                        type="number"
                        step="0.1"
                        min="0.5"
                        value={rateForm.happy_hour_multiplier}
                        onChange={e => setRateForm(f => ({ ...f, happy_hour_multiplier: e.target.value }))}
                        className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2] block mb-1">Weekend Multiplier</label>
                      <input
                        type="number"
                        step="0.1"
                        min="0.5"
                        value={rateForm.weekend_multiplier}
                        onChange={e => setRateForm(f => ({ ...f, weekend_multiplier: e.target.value }))}
                        className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2] block mb-1">VIP Multiplier</label>
                      <input
                        type="number"
                        step="0.1"
                        min="0.5"
                        value={rateForm.vip_multiplier}
                        onChange={e => setRateForm(f => ({ ...f, vip_multiplier: e.target.value }))}
                        className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                      />
                    </div>
                  </div>
                  <SatinPanel depth="inset" className="rounded-xl p-3 space-y-2.5">
                    <label className="flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(rateForm.happy_hour_enabled)}
                        onChange={e => setRateForm(f => ({ ...f, happy_hour_enabled: e.target.checked }))}
                      />
                      Enable Happy Hour Schedule Window
                    </label>
                    {rateForm.happy_hour_enabled && (
                      <div className="space-y-2.5 pt-1" data-testid="happy-hour-schedule-editor">
                        <div>
                          <p className="text-xs text-[#BDD0E2] mb-1.5">Happy Hour Days</p>
                          <div className="flex flex-wrap gap-1.5">
                            {HAPPY_HOUR_DAY_OPTIONS.map(opt => {
                              const selected = Array.isArray(rateForm.happy_hour_days) && rateForm.happy_hour_days.includes(opt.day);
                              return (
                                <SatinChip
                                  key={opt.day}
                                  selected={selected}
                                  onClick={() => setRateForm(f => {
                                    const prev = Array.isArray(f.happy_hour_days) ? f.happy_hour_days : [];
                                    const next = prev.includes(opt.day)
                                      ? prev.filter(d => d !== opt.day)
                                      : [...prev, opt.day].sort((a, b) => a - b);
                                    return { ...f, happy_hour_days: next };
                                  })}
                                  className="min-h-[44px] min-w-[44px] justify-center text-xs font-semibold"
                                >
                                  {opt.label}
                                </SatinChip>
                              );
                            })}
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label htmlFor="comp-rate-happy-hour-start" className="text-xs text-[#BDD0E2] block mb-1">Start Time</label>
                            <input
                              id="comp-rate-happy-hour-start"
                              type="time"
                              value={rateForm.happy_hour_start || '14:00'}
                              onChange={e => setRateForm(f => ({ ...f, happy_hour_start: e.target.value }))}
                              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                            />
                          </div>
                          <div>
                            <label htmlFor="comp-rate-happy-hour-end" className="text-xs text-[#BDD0E2] block mb-1">End Time</label>
                            <input
                              id="comp-rate-happy-hour-end"
                              type="time"
                              value={rateForm.happy_hour_end || '18:00'}
                              onChange={e => setRateForm(f => ({ ...f, happy_hour_end: e.target.value }))}
                              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                    {Array.isArray(rateForm.extra_happy_hour_windows) && rateForm.extra_happy_hour_windows.length > 0 && (
                      <p className="text-xs text-[#BDD0E2]" data-testid="extra-happy-hour-windows-badge">
                        +{rateForm.extra_happy_hour_windows.length} Additional Schedule Window{rateForm.extra_happy_hour_windows.length === 1 ? '' : 's'} Preserved On Save
                      </p>
                    )}
                  </SatinPanel>
                  <div className="flex items-center gap-4 pt-1">
                    <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
                      <input
                        type="checkbox"
                        checked={rateForm.is_active}
                        onChange={e => setRateForm(f => ({ ...f, is_active: e.target.checked }))}
                      />
                      Active Rate
                    </label>
                    <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
                      <input
                        type="checkbox"
                        checked={rateForm.is_default}
                        onChange={e => setRateForm(f => ({ ...f, is_default: e.target.checked }))}
                      />
                      Default For Type
                    </label>
                  </div>
                  <div className="flex gap-2 pt-2">
                    <SatinButton
                      variant="secondary"
                      onClick={() => { setRateModalOpen(false); setRateForm(EMPTY_RATE_FORM); }}
                      className="flex-1 py-2.5 text-sm font-medium justify-center"
                    >
                      Cancel
                    </SatinButton>
                    <SatinButton
                      variant="primary"
                      onClick={() => openPinModal('rate_save', { ...rateForm })}
                      disabled={rateSaving || !rateForm.name.trim() || rateForm.comp_value === '' || Number(rateForm.comp_value) < 0}
                      className="flex-1 py-2.5 text-sm font-semibold flex items-center justify-center gap-1.5"
                    >
                      <Shield className="w-4 h-4" />
                      Save With PIN
                    </SatinButton>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ═══ Header ═══ */}
          <PageBar
            title="Comp System"
            summary="Manage Player Comps And Rewards. Dashboard Shows Venue Totals And Top Balances, Issue Comp Awards Comps With Manager PIN, Redeem Spends Comp Balances For Vouchers Or Table Time, Comp Log Audits Every Entry, And Rates Configures Earn Rules."
            steps={COMPS_HELP_STEPS}
            className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
          >
            <span className="text-xs px-2 py-0.5 rounded-full bg-[#1054AE]/20 text-[#F2F7FF] font-medium">
              ${autoCompRate.toFixed(2)}/hr Rake-Back
            </span>
            <button
              onClick={fetchData}
              className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42] ml-auto"
              aria-label="Refresh Comps"
            >
              <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
            </button>
          </PageBar>

          {/* ═══ Tabs ═══ */}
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

            {loadError && (
              <div className="mb-4">
                <LoadError message={loadError} onRetry={() => fetchData()} />
              </div>
            )}

            {/* ═══════════ DASHBOARD TAB ═══════════ */}
            {tab === 'dashboard' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <StatCard label="Awarded Today" value={`$${stats.today.toFixed(2)}`} icon={Clock} color="#1054AE" />
                  <StatCard label="This Week" value={`$${stats.week.toFixed(2)}`} icon={TrendingUp} color="#1054AE" />
                  <StatCard label="All-Time Awarded" value={`$${stats.allTime.toFixed(2)}`} icon={Award} color="#1054AE" />
                  <StatCard label="Total Redeemed" value={`$${stats.totalRedeemed.toFixed(2)}`} icon={Receipt} color="#1054AE" />
                </div>

                <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-lg bg-[#1054AE]/10 flex items-center justify-center shrink-0">
                      <DollarSign className="w-5 h-5 text-[#F2F7FF]" />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-white">Auto Rake-Back Rate</p>
                      <p className="text-xs text-[#BDD0E2]">
                        {stats.count} Active Awards Logged · Time Billing Rate: ${timeBillingRate.toFixed(2)}/hr
                      </p>
                    </div>
                  </div>
                  <div className="text-2xl font-bold text-[#F2F7FF] font-mono">
                    ${autoCompRate.toFixed(2)}<span className="text-sm text-[#BDD0E2] font-normal">/hr</span>
                  </div>
                </div>

                {/* ── Comp Liability & Aging Card ── */}
                <SatinPanel className="rounded-xl p-4 space-y-4" data-testid="comp-liability-aging-card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-lg bg-[#1054AE]/10 flex items-center justify-center shrink-0">
                        <AlertTriangle className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-white">Comp Liability &amp; Aging</h3>
                        <p className="text-xs text-[#BDD0E2]">
                          {expiryReport?.policy?.comp_expiry_days > 0
                            ? `Inactivity Expiry: ${expiryReport.policy.comp_expiry_days} Days · Warning Window: ${expiryReport.policy.comp_expiry_warning_days || 14} Days`
                            : 'Inactivity Expiry Disabled (Comp Balances Never Expire)'}
                        </p>
                      </div>
                    </div>
                    {expiryLoading && <Loader2 className="w-4 h-4 text-[#F2F7FF] animate-spin" aria-hidden="true" />}
                  </div>

                  {!canManageExpiry ? (
                    <div
                      data-testid="comp-liability-restricted"
                      className="rounded-lg bg-[#132A42]/60 border border-[#445E77] p-3 text-xs text-[#BDD0E2]"
                    >
                      Manager Access Required For Comp Liability &amp; Aging Report
                    </div>
                  ) : expiryError ? (
                    <div
                      role="alert"
                      data-testid="comp-liability-error"
                      className="rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 p-3 flex flex-wrap items-center justify-between gap-2"
                    >
                      <p className="text-xs text-[#FCA5A5] font-medium flex-1">{expiryError}</p>
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={loadExpiryReport}
                        className="min-h-[44px] px-3 text-xs font-semibold"
                      >
                        Retry
                      </SatinButton>
                    </div>
                  ) : !expiryReport && expiryLoading ? (
                    <div className="py-4 text-center text-xs text-[#BDD0E2]">
                      Loading Comp Liability Aging Report...
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <SatinPanel depth="inset" className="rounded-lg p-3">
                        <p className="text-xs text-[#BDD0E2]">Total Unredeemed Liability</p>
                        <p className="text-xl font-bold text-[#F2F7FF] font-mono mt-0.5" data-testid="liability-total-amount">
                          ${asNumber(expiryReport?.total_liability, 0).toFixed(2)}
                        </p>
                        <p className="text-xs text-[#93A9C0]">
                          {asNumber(expiryReport?.active_member_count, 0)} Active Balance{asNumber(expiryReport?.active_member_count, 0) === 1 ? '' : 's'}
                        </p>
                      </SatinPanel>
                      <SatinPanel depth="inset" className="rounded-lg p-3">
                        <p className="text-xs text-[#BDD0E2]">
                          Expiring Within {asNumber(expiryReport?.policy?.comp_expiry_warning_days, 14)} Days
                        </p>
                        <p className="text-xl font-bold text-[#F2F7FF] font-mono mt-0.5" data-testid="liability-expiring-soon">
                          ${asNumber(expiryReport?.expiring_soon_amount, 0).toFixed(2)}
                        </p>
                        <p className="text-xs text-[#93A9C0]">
                          {asNumber(expiryReport?.expiring_soon_count, 0)} Member{asNumber(expiryReport?.expiring_soon_count, 0) === 1 ? '' : 's'}
                        </p>
                      </SatinPanel>
                      <SatinPanel depth="inset" className="rounded-lg p-3">
                        <p className="text-xs text-[#BDD0E2]">Eligible For Expiry</p>
                        <p className="text-xl font-bold text-[#EF4444] font-mono mt-0.5" data-testid="liability-eligible-expiry">
                          ${asNumber(expiryReport?.eligible_expiry_amount, 0).toFixed(2)}
                        </p>
                        <p className="text-xs text-[#93A9C0]">
                          {asNumber(expiryReport?.eligible_expiry_count, 0)} Member{asNumber(expiryReport?.eligible_expiry_count, 0) === 1 ? '' : 's'}
                        </p>
                      </SatinPanel>
                    </div>
                  )}

                  {canManageExpiry && (
                    <div className="pt-2 border-t border-[#445E77]/60 space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-[#BDD0E2] font-semibold">Expiry Policy:</span>
                        {EXPIRY_DAY_PRESETS.map(p => (
                          <SatinChip
                            key={p.days}
                            selected={String(expiryPolicyDays) === String(p.days)}
                            onClick={() => setExpiryPolicyDays(String(p.days))}
                            className="min-h-[44px] px-3 text-xs font-semibold"
                          >
                            {p.label}
                          </SatinChip>
                        ))}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                        <div>
                          <label htmlFor="comp-expiry-days-input" className="text-xs text-[#BDD0E2] block mb-1">
                            Inactivity Expiry Days (0 = Never)
                          </label>
                          <input
                            id="comp-expiry-days-input"
                            type="number"
                            min="0"
                            max="3650"
                            value={expiryPolicyDays}
                            onChange={e => setExpiryPolicyDays(e.target.value)}
                            className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                          />
                        </div>
                        <div>
                          <label htmlFor="comp-expiry-warning-input" className="text-xs text-[#BDD0E2] block mb-1">
                            Warning Window Days
                          </label>
                          <input
                            id="comp-expiry-warning-input"
                            type="number"
                            min="1"
                            max="90"
                            value={expiryWarningDays}
                            onChange={e => setExpiryWarningDays(e.target.value)}
                            className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                          />
                        </div>
                        <SatinButton
                          variant="secondary"
                          size="md"
                          disabled={expiryBusy !== ''}
                          onClick={handleSaveExpiryPolicy}
                          className="min-h-[44px] w-full justify-center"
                        >
                          {expiryBusy === 'policy' ? 'Saving...' : 'Save Expiry Policy'}
                        </SatinButton>
                      </div>

                      <div className="flex flex-wrap gap-2.5 pt-1">
                        <SatinButton
                          variant="secondary"
                          size="md"
                          disabled={
                            expiryBusy !== ''
                            || !(asNumber(expiryReport?.policy?.comp_expiry_days, 0) > 0)
                            || asNumber(expiryReport?.expiring_soon_count, 0) === 0
                          }
                          onClick={handleSendExpiryWarnings}
                          className="min-h-[44px] flex-1 justify-center gap-1.5"
                        >
                          <Bell className="w-4 h-4" aria-hidden="true" />
                          {expiryBusy === 'warnings' ? 'Sending...' : 'Send Expiry Warnings'}
                        </SatinButton>
                        <SatinButton
                          variant="danger"
                          size="md"
                          disabled={
                            expiryBusy !== ''
                            || !(asNumber(expiryReport?.policy?.comp_expiry_days, 0) > 0)
                            || asNumber(expiryReport?.eligible_expiry_count, 0) === 0
                          }
                          onClick={handleExpireInactiveComps}
                          className="min-h-[44px] flex-1 justify-center gap-1.5"
                        >
                          <Clock className="w-4 h-4" aria-hidden="true" />
                          {expiryBusy === 'expire' ? 'Expiring...' : 'Expire Inactive Comps'}
                        </SatinButton>
                      </div>
                    </div>
                  )}
                </SatinPanel>

                <div>
                  <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-2">Top Comp Balances</p>
                  {loading ? (
                    <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" /></div>
                  ) : topEarners.length === 0 ? (
                    <p className="py-6 text-center text-sm text-[#BDD0E2]">No Comp Balances Yet</p>
                  ) : (
                    <div className="space-y-1.5">
                      {topEarners.map((m, i) => (
                        <div key={m.id} className="flex items-center gap-3 px-4 py-2.5 bg-[#0A1829] border border-[#445E77] rounded-xl">
                          <span className="text-xs text-[#93A9C0] w-6 font-bold">#{i + 1}</span>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-white truncate">{m.first_name} {m.last_name}</p>
                            {m.member_number && <p className="text-xs text-[#93A9C0]">{m.member_number}</p>}
                          </div>
                          <span className="text-base font-bold text-[#F2F7FF] font-mono">${asNumber(m.comp_balance, 0).toFixed(2)}</span>
                          <SatinButton
                            variant="primary"
                            size="sm"
                            onClick={() => { setSelectedMember(m); setTab('redeem'); resetRedeemFlow(); }}
                            className="px-2.5 py-1 text-xs font-medium"
                          >
                            Redeem
                          </SatinButton>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ═══════════ ISSUE COMP TAB ═══════════ */}
            {tab === 'issue' && (
              <div className="space-y-4">
                {awardError && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl p-3 flex items-center gap-2">
                    <X className="w-5 h-5 text-[#EF4444] shrink-0" />
                    <p className="text-sm text-[#EF4444] flex-1">{awardError}</p>
                    <button onClick={() => setAwardError('')} className="text-[#EF4444] text-xs underline">Dismiss</button>
                  </div>
                )}

                {awarded && lastAwardData ? (
                  <div className="py-10 text-center bg-[#0A1829] border border-[#445E77] rounded-2xl p-6">
                    <div className="w-16 h-16 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto mb-4">
                      <Check className="w-9 h-9 text-[#F2F7FF]" />
                    </div>
                    <h2 className="text-2xl font-bold text-white">Comp Issued</h2>
                    <p className="text-[#BDD0E2] mt-2">
                      {lastAwardData.isMembership
                        ? `${lastAwardData.durationLabel} Free Membership ($${lastAwardData.amount.toFixed(2)}) To ${lastAwardData.memberName}`
                        : `$${lastAwardData.amount.toFixed(2)} ${lastAwardData.category} To ${lastAwardData.memberName}`}
                    </p>
                    {lastAwardData.newExpires && (
                      <p className="text-xs text-[#F2F7FF] mt-1">
                        Membership Active Through {new Date(lastAwardData.newExpires).toLocaleDateString()}
                      </p>
                    )}
                    <p className="text-xs text-[#F2F7FF] mt-1">PIN Verified And Documented · Authorized By: {lastAwardData.authorizedBy}</p>
                    <div className="flex justify-center gap-3 mt-5">
                      <SatinButton
                        variant="secondary"
                        onClick={() => printCompReceipt(lastAwardData)}
                        className="px-4 py-2.5 text-sm font-medium flex items-center gap-1.5"
                      >
                        <Printer className="w-4 h-4" />
                        Print Receipt Again
                      </SatinButton>
                      <SatinButton
                        variant="primary"
                        onClick={() => resetIssueFlow()}
                        className="px-4 py-2.5 text-sm font-medium"
                      >
                        Issue Another Comp
                      </SatinButton>
                    </div>
                  </div>
                ) : !selectedMember ? (
                  <MemberSearchPanel
                    searchQuery={searchQuery}
                    setSearchQuery={setSearchQuery}
                    searching={searching}
                    searchResults={searchResults}
                    noMatches={!searching && searchResults.length === 0 && searchedQuery !== '' && searchedQuery === searchQuery.trim()}
                    onSelect={m => { setSelectedMember(m); setSearchResults([]); }}
                  />
                ) : (
                  <>
                    <SelectedMemberBanner member={selectedMember} onClear={clearSelectedMember} />

                    <CompQuickRedeemBar
                      venueId={getVenueId()}
                      member={selectedMember}
                      onPrintVoucher={(voucher) => printRedemptionVoucher(voucher)}
                      onRedeemed={(voucher) => {
                        setRedeemedVoucher(voucher);
                        setSelectedMember((prev) => prev ? { ...prev, comp_balance: voucher.new_balance ?? prev.comp_balance } : prev);
                        fetchData?.();
                      }}
                      onNotify={setToast}
                    />

                    {!selectedCategory ? (
                      <>
                        <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Step 2: Comp Type</p>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {COMP_CATEGORIES.map(cat => {
                            const Icon = cat.icon;
                            return (
                              <SatinButton
                                key={cat.key}
                                variant="card"
                                onClick={() => setSelectedCategory(cat.key)}
                                className="p-4 text-left flex flex-col gap-2 items-start"
                              >
                                <div className="w-10 h-10 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '20' }}>
                                  <Icon className="w-5 h-5" style={{ color: cat.color }} />
                                </div>
                                <div>
                                  <p className="text-sm font-medium text-white">{cat.label}</p>
                                  <p className="text-[13px] text-[#93A9C0]">{cat.desc}</p>
                                </div>
                              </SatinButton>
                            );
                          })}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="flex items-center gap-2">
                          <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">
                            {selectedCategory === 'free_membership'
                              ? 'Step 3: Duration'
                              : selectedCategory === 'free_time'
                                ? 'Step 3: Free Time'
                                : 'Step 3: Amount'}
                          </p>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => { setSelectedCategory(null); setCompAmount(''); setMembershipCost(''); setTimeMinutes(''); }}
                            className="ml-auto text-xs px-2 py-1 flex items-center gap-1"
                            style={{ color: COMP_CATEGORIES.find(c => c.key === selectedCategory)?.color }}
                          >
                            {COMP_CATEGORIES.find(c => c.key === selectedCategory)?.label}
                            <X className="w-3 h-3 ml-1 text-[#93A9C0]" />
                          </SatinButton>
                        </div>

                        {selectedCategory === 'free_membership' ? (
                          <>
                            <div className="grid grid-cols-3 gap-2">
                              {MEMBERSHIP_DURATIONS.map(dur => (
                                <SatinChip
                                  key={dur.key}
                                  selected={compAmount === dur.key}
                                  onClick={() => {
                                    setCompAmount(dur.key);
                                    let cost = 0;
                                    for (const plan of membershipPlans) {
                                      const basePrice = parseFloat(plan[dur.priceField]) || 0;
                                      if (basePrice > 0) {
                                        cost = basePrice * dur.multiplier;
                                        break;
                                      }
                                    }
                                    setMembershipCost(cost > 0 ? cost.toFixed(2) : '0.00');
                                  }}
                                  className="py-3 text-sm font-semibold justify-center"
                                >
                                  {dur.label}
                                </SatinChip>
                              ))}
                            </div>
                            {compAmount && (
                              <div className="w-full px-4 py-3 bg-[#0A1829] border border-[#5A7590] rounded-xl text-center">
                                <p className="text-xs text-[#BDD0E2] mb-1">Membership Value (Club Expense)</p>
                                <span className="text-2xl font-bold text-[#F2F7FF]">${membershipCost || '0.00'}</span>
                              </div>
                            )}
                          </>
                        ) : selectedCategory === 'free_time' ? (
                          /* ── Free Time Picker: uses venue time_billing_rate (CP-P0-3) ── */
                          <>
                            <div className="grid grid-cols-3 gap-2">
                              {TIME_QUICKPICKS.map(tp => (
                                <SatinChip
                                  key={tp.key}
                                  selected={timeMinutes === String(tp.minutes)}
                                  onClick={() => {
                                    setTimeMinutes(String(tp.minutes));
                                    const dollarVal = (tp.minutes / 60) * timeBillingRate;
                                    setCompAmount(dollarVal.toFixed(2));
                                  }}
                                  className="py-3 text-sm font-semibold justify-center"
                                >
                                  {tp.label}
                                </SatinChip>
                              ))}
                            </div>
                            {timeMinutes && (
                              <div className="w-full px-4 py-3 bg-[#0A1829] border border-[#5A7590] rounded-xl text-center">
                                <p className="text-xs text-[#BDD0E2] mb-1">Comp Value (Based On Time Billing Rate)</p>
                                <span className="text-2xl font-bold text-[#F2F7FF]">${compAmount || '0.00'}</span>
                                <span className="text-sm text-[#93A9C0] ml-2">
                                  ({formatDurationMinutes(timeMinutes)} × ${timeBillingRate.toFixed(2)}/hr)
                                </span>
                              </div>
                            )}
                          </>
                        ) : (
                          <>
                            <div className="grid grid-cols-4 gap-2">
                              {QUICK_AMOUNTS.map(amt => (
                                <SatinChip
                                  key={amt}
                                  selected={compAmount === String(amt)}
                                  onClick={() => setCompAmount(String(amt))}
                                  className="py-2.5 text-sm font-semibold justify-center"
                                >
                                  ${amt}
                                </SatinChip>
                              ))}
                            </div>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={compAmount}
                              onChange={e => setCompAmount(e.target.value)}
                              placeholder="Custom Amount"
                              className="w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE] text-center text-lg"
                            />
                          </>
                        )}

                        {selectedCategory === 'free_food' && (
                          <div>
                            <p className="text-xs text-[#EF4444] mb-1 font-semibold">Location (Required)</p>
                            <input
                              type="text"
                              value={compLocation}
                              onChange={e => setCompLocation(e.target.value)}
                              placeholder="E.g., The Bistro, Main Bar, VIP Lounge..."
                              className="w-full px-4 py-2.5 bg-[#132A42] border border-[#EF4444] rounded-xl text-[#F2F7FF] placeholder-[#93A9C0] text-sm focus:outline-none focus:border-[#1054AE]"
                            />
                          </div>
                        )}

                        <div>
                          <p className="text-xs text-[#BDD0E2] mb-1">Notes (Optional)</p>
                          <input
                            type="text"
                            value={compNotes}
                            onChange={e => setCompNotes(e.target.value)}
                            placeholder="E.g., Birthday Bonus, Table Promotion..."
                            className="w-full px-4 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] placeholder-[#93A9C0] text-sm focus:outline-none focus:border-[#1054AE]"
                          />
                        </div>

                        <SatinButton
                          variant="primary"
                          size="lg"
                          onClick={() => openPinModal('award')}
                          disabled={issueDisabled}
                          className="w-full py-4 text-base font-semibold flex items-center justify-center gap-2"
                        >
                          {awarding ? <Loader2 className="w-5 h-5 animate-spin" /> : <Shield className="w-5 h-5" />}
                          {selectedCategory === 'free_membership'
                            ? `Issue ${MEMBERSHIP_DURATIONS.find(d => d.key === compAmount)?.label || 'Membership'} ($${membershipCost || '0'}) - Requires PIN`
                            : selectedCategory === 'free_time'
                              ? `Issue ${formatDurationMinutes(timeMinutes)} ($${compAmount || '0.00'}) - Requires PIN`
                              : `Issue $${compAmount || '0'} - Requires PIN`}
                        </SatinButton>
                      </>
                    )}
                  </>
                )}
              </div>
            )}

            {/* ═══════════ COMP REDEMPTION DESK TAB (CP-P1-1) ═══════════ */}
            {tab === 'redeem' && (
              <div className="space-y-4">
                {redeemError && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl p-3 flex items-center gap-2">
                    <X className="w-5 h-5 text-[#EF4444] shrink-0" />
                    <p className="text-sm text-[#EF4444] flex-1">{redeemError}</p>
                    <button onClick={() => setRedeemError('')} className="text-[#EF4444] text-xs underline">Dismiss</button>
                  </div>
                )}

                {redeemedVoucher ? (
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-6 text-center space-y-3">
                    <div className="w-16 h-16 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto">
                      <Check className="w-9 h-9 text-[#F2F7FF]" />
                    </div>
                    <h2 className="text-xl font-bold text-white">Voucher Issued</h2>
                    <p className="text-sm font-mono px-3 py-1 rounded-lg bg-[#132A42] text-[#F2F7FF] inline-block">
                      {redeemedVoucher.voucher_code}
                    </p>
                    <p className="text-3xl font-black text-[#F2F7FF]">
                      ${asNumber(redeemedVoucher.amount, 0).toFixed(2)}
                    </p>
                    <p className="text-sm text-[#BDD0E2]">
                      {redeemedVoucher.redemption_label} · {redeemedVoucher.member_name}
                    </p>
                    {asNumber(redeemedVoucher.time_minutes_added, 0) > 0 && (
                      <p className="text-xs text-[#F2F7FF]">
                        Added {formatDurationMinutes(redeemedVoucher.time_minutes_added)} To Prepaid Time Balance
                      </p>
                    )}
                    <p className="text-xs text-[#93A9C0]">
                      Remaining Comp Balance: ${asNumber(redeemedVoucher.new_balance, 0).toFixed(2)}
                    </p>
                    <div className="flex justify-center gap-3 pt-2">
                      <SatinButton
                        variant="secondary"
                        onClick={() => printRedemptionVoucher(redeemedVoucher)}
                        className="px-4 py-2.5 text-sm font-medium flex items-center gap-1.5"
                      >
                        <Printer className="w-4 h-4" />
                        Print Voucher Again
                      </SatinButton>
                      <SatinButton
                        variant="primary"
                        onClick={() => resetRedeemFlow()}
                        className="px-4 py-2.5 text-sm font-medium"
                      >
                        New Redemption
                      </SatinButton>
                    </div>
                  </div>
                ) : !selectedMember ? (
                  <MemberSearchPanel
                    searchQuery={searchQuery}
                    setSearchQuery={setSearchQuery}
                    searching={searching}
                    searchResults={searchResults}
                    noMatches={!searching && searchResults.length === 0 && searchedQuery !== '' && searchedQuery === searchQuery.trim()}
                    onSelect={m => { setSelectedMember(m); setSearchResults([]); }}
                  />
                ) : (
                  <>
                    <SelectedMemberBanner member={selectedMember} onClear={clearSelectedMember} />

                    <CompQuickRedeemBar
                      venueId={getVenueId()}
                      member={selectedMember}
                      onPrintVoucher={(voucher) => printRedemptionVoucher(voucher)}
                      onRedeemed={(voucher) => {
                        setRedeemedVoucher(voucher);
                        setSelectedMember((prev) => prev ? { ...prev, comp_balance: voucher.new_balance ?? prev.comp_balance } : prev);
                        fetchData?.();
                      }}
                      onNotify={setToast}
                    />

                    {memberCompBalance <= 0 && (
                      <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-3 text-xs text-[#EF4444] font-medium">
                        This Member Has $0.00 Available Comp Balance To Redeem.
                      </div>
                    )}

                    <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Select Redemption Category</p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {REDEMPTION_CATEGORIES.map(cat => {
                        const Icon = cat.icon;
                        const selected = redeemCategory === cat.key;
                        return (
                          <SatinButton
                            key={cat.key}
                            variant="card"
                            pressed={selected}
                            onClick={() => setRedeemCategory(cat.key)}
                            className="p-3.5 text-left flex flex-col items-start"
                          >
                            <div className="w-9 h-9 rounded-lg flex items-center justify-center mb-2" style={{ backgroundColor: cat.color + '20' }}>
                              <Icon className="w-5 h-5" style={{ color: cat.color }} />
                            </div>
                            <p className="text-sm font-medium text-white">{cat.label}</p>
                            <p className="text-xs text-[#93A9C0] mt-0.5">{cat.desc}</p>
                          </SatinButton>
                        );
                      })}
                    </div>

                    {redeemCategory && (
                      <div className="space-y-3 bg-[#0A1829] border border-[#445E77] rounded-xl p-4">
                        <div className="flex items-center justify-between">
                          <label className="text-xs text-[#BDD0E2] uppercase tracking-wider">Redemption Amount</label>
                          <button
                            type="button"
                            disabled={memberCompBalance <= 0}
                            onClick={() => setRedeemAmount(memberCompBalance.toFixed(2))}
                            className="text-xs text-[#F2F7FF] hover:underline disabled:opacity-40"
                          >
                            Use Full Balance (${memberCompBalance.toFixed(2)})
                          </button>
                        </div>

                        <div className="grid grid-cols-4 gap-2">
                          {QUICK_AMOUNTS.map(amt => (
                            <SatinChip
                              key={amt}
                              selected={redeemAmount === String(amt)}
                              disabled={amt > memberCompBalance}
                              onClick={() => setRedeemAmount(String(amt))}
                              className="py-2 text-sm font-semibold justify-center"
                            >
                              ${amt}
                            </SatinChip>
                          ))}
                        </div>

                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={redeemAmount}
                          onChange={e => setRedeemAmount(e.target.value)}
                          placeholder="Custom Redemption Amount ($)"
                          className="w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-center text-lg font-mono"
                        />

                        {redeemExceedsBalance && (
                          <p className="text-xs text-[#EF4444] text-center">
                            Exceeds Available Comp Balance (${memberCompBalance.toFixed(2)})
                          </p>
                        )}

                        {redeemCategory === 'cash_time' && Number.isFinite(parsedRedeemAmt) && parsedRedeemAmt > 0 && timeBillingRate > 0 && (
                          <p className="text-xs text-[#F2F7FF] text-center">
                            Credits {formatDurationMinutes(cashTimeMinutes(parsedRedeemAmt, timeBillingRate))} To Prepaid Time At ${timeBillingRate.toFixed(2)}/hr
                          </p>
                        )}

                        {cashTimeUnavailable && (
                          <p className="text-xs text-[#EF4444] text-center">
                            Cash Time Needs A Time Billing Rate. Set One In Venue Settings First.
                          </p>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={redeemLocation}
                            onChange={e => setRedeemLocation(e.target.value)}
                            placeholder="Location / Counter (Optional)"
                            className="px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm placeholder-[#93A9C0]"
                          />
                          <input
                            type="text"
                            value={redeemNotes}
                            onChange={e => setRedeemNotes(e.target.value)}
                            placeholder="Voucher Notes (Optional)"
                            className="px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm placeholder-[#93A9C0]"
                          />
                        </div>

                        <SatinButton
                          variant="primary"
                          size="lg"
                          onClick={() => openPinModal('redeem')}
                          disabled={redeemDisabled}
                          className="w-full py-3.5 text-base font-semibold flex items-center justify-center gap-2"
                        >
                          {redeeming ? <Loader2 className="w-5 h-5 animate-spin" /> : <Receipt className="w-5 h-5" />}
                          Redeem ${Number.isFinite(parsedRedeemAmt) && parsedRedeemAmt > 0 ? parsedRedeemAmt.toFixed(2) : '0.00'} & Print Voucher
                        </SatinButton>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* ═══════════ COMP LOG TAB ═══════════ */}
            {tab === 'log' && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <div className="sm:col-span-2 relative">
                    <Search className="w-4 h-4 text-[#93A9C0] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={logSearch}
                      onChange={e => setLogSearch(e.target.value)}
                      placeholder="Filter By Member, Reason, Or Staff..."
                      className="w-full pl-9 pr-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-xs"
                    />
                  </div>
                  <input
                    type="date"
                    aria-label="From Date"
                    value={logDateFrom}
                    onChange={e => setLogDateFrom(e.target.value)}
                    className="px-2.5 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-xs"
                  />
                  <div className="flex gap-2">
                    <input
                      type="date"
                      aria-label="To Date"
                      value={logDateTo}
                      onChange={e => setLogDateTo(e.target.value)}
                      className="flex-1 px-2.5 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-xs"
                    />
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={exportLogCsv}
                      disabled={compLog.length === 0}
                      className="px-2.5 py-2 text-[#F2F7FF] text-xs font-medium flex items-center gap-1"
                      title="Export CSV"
                    >
                      <Download className="w-3.5 h-3.5" />
                      CSV
                    </SatinButton>
                  </div>
                </div>

                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  <SatinChip
                    selected={logFilter === 'all'}
                    onClick={() => setLogFilter('all')}
                    className="px-3 py-1.5 text-xs font-medium whitespace-nowrap"
                  >
                    All
                  </SatinChip>
                  {COMP_CATEGORIES.map(cat => (
                    <SatinChip
                      key={cat.key}
                      selected={logFilter === cat.key}
                      onClick={() => setLogFilter(cat.key)}
                      className="px-3 py-1.5 text-xs font-medium whitespace-nowrap"
                    >
                      {cat.label}
                    </SatinChip>
                  ))}
                </div>

                <p className="text-xs text-[#93A9C0]">
                  Showing {compLog.length} Of {logTotal} Comp Transaction{logTotal !== 1 ? 's' : ''}
                </p>

                {loading ? (
                  <div className="py-10 flex justify-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" /></div>
                ) : compLog.length === 0 ? (
                  <p className="py-10 text-center text-[#BDD0E2]">No Comp Transactions Found</p>
                ) : (
                  <div className="space-y-1.5">
                    {compLog.map((t, i) => {
                      const cat = COMP_CATEGORIES.find(c => c.key === (t.comp_category || 'cash_bonus'))
                        || REDEMPTION_CATEGORIES.find(c => c.key === t.comp_category)
                        || COMP_CATEGORIES[4];
                      const CatIcon = cat.icon;
                      const isVoidEntry = t.type === 'void';
                      const isRedeemEntry = t.type === 'redeem';
                      const isVoided = isVoidEntry || t.is_voided || voidedIdsSet.has(String(t.id));
                      const txTime = t.created_at ? new Date(t.created_at) : new Date();
                      const minutesAgo = (Date.now() - txTime.getTime()) / 60000;
                      const voidLabel = minutesAgo <= 15 ? 'Void' : 'Revoke';
                      const amtVal = Math.abs(asNumber(t.amount, 0));

                      return (
                        <div
                          key={t.id || i}
                          className={`flex items-center gap-3 px-4 py-3 bg-[#0A1829] border rounded-xl ${
                            isVoided ? 'border-[#EF4444]/30 opacity-60' : 'border-[#445E77]'
                          }`}
                        >
                          <div
                            className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0"
                            style={{ backgroundColor: (isVoidEntry ? '#EF4444' : cat.color) + '20' }}
                          >
                            {isVoidEntry ? <X className="w-4 h-4 text-[#EF4444]" /> : <CatIcon className="w-4 h-4" style={{ color: cat.color }} />}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className={`text-sm font-medium truncate ${isVoided ? 'text-[#93A9C0] line-through' : 'text-white'}`}>
                              {t.member_name || 'Member'}
                            </p>
                            <p className="text-xs text-[#93A9C0] truncate">
                              {isVoidEntry ? <span className="text-[#EF4444] font-semibold">VOID - </span> : null}
                              {isRedeemEntry ? <span className="text-[#F2F7FF] font-semibold">REDEEM - </span> : null}
                              {t.type === 'expired' ? <span className="text-[#EF4444] font-semibold">EXPIRED - </span> : null}
                              {t.reason || cat.label}
                              {t.authorized_pin && <span className="text-[#F2F7FF] ml-1">[PIN]</span>}
                            </p>
                            {t.authorized_by && (
                              <p className="text-xs text-[#8FA6BE]">By: {t.authorized_by}</p>
                            )}
                            {isVoided && !isVoidEntry && (
                              <p className="text-xs text-[#EF4444] font-semibold">VOIDED</p>
                            )}
                          </div>
                          <div className="text-right flex-shrink-0">
                            <p className={`text-sm font-bold font-mono ${
                              compLogSign(t) === '-'
                                ? 'text-[#EF4444]'
                                : isVoided
                                  ? 'text-[#93A9C0] line-through'
                                  : 'text-[#F2F7FF]'
                            }`}>
                              {compLogSign(t)}${amtVal.toFixed(2)}
                            </p>
                            <p className="text-xs text-[#93A9C0]">
                              {t.created_at
                                ? new Date(t.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
                                : ''}
                            </p>
                            {!isVoided && !isVoidEntry && (
                              <SatinButton
                                variant={minutesAgo <= 15 ? 'danger' : 'secondary'}
                                size="sm"
                                onClick={() => openPinModal('void', { logEntry: t, actionLabel: voidLabel })}
                                disabled={voidingId !== null}
                                className={`mt-1 text-xs px-2 py-0.5 font-medium ${minutesAgo <= 15 ? '' : 'text-[#F2F7FF]'}`}
                              >
                                {voidingId === t.id ? 'Working...' : voidLabel}
                              </SatinButton>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {!loading && compLog.length > 0 && compLog.length < logTotal && (
                  logLimit < LOG_MAX_ROWS ? (
                    <SatinButton
                      variant="secondary"
                      onClick={() => setLogLimit(n => Math.min(n + LOG_PAGE_SIZE, LOG_MAX_ROWS))}
                      className="w-full py-2.5 text-[#F2F7FF] text-sm font-medium justify-center"
                    >
                      Show More ({logTotal - compLog.length} Not Shown)
                    </SatinButton>
                  ) : (
                    <p className="text-xs text-center text-[#93A9C0]">
                      Showing The Newest {LOG_MAX_ROWS}. Narrow The Dates Or Search To See Older Entries.
                    </p>
                  )
                )}
              </div>
            )}

            {/* ═══════════ RATES TAB (Full CRUD UI - CP-P1-1) ═══════════ */}
            {tab === 'rates' && (
              <div className="space-y-4">
                <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-lg bg-[#1054AE]/10 flex items-center justify-center">
                      <TrendingUp className="w-5 h-5 text-[#F2F7FF]" />
                    </div>
                    <div>
                      <p className="text-base font-bold text-white">Default Auto Rake-Back</p>
                      <p className="text-[13px] text-[#BDD0E2]">Paid Per Hour Of Play When No Active Hourly Rate Below Fits The Table</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-2xl font-bold text-[#F2F7FF] font-mono">
                      ${autoCompRate.toFixed(2)}/hr
                    </span>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => router.push('/commander/settings')}
                      className="px-3 py-2 text-xs font-medium"
                    >
                      Venue Settings
                    </SatinButton>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Per-Game & Tier Comp Rates</p>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      onClick={() => { setRateForm(EMPTY_RATE_FORM); setRateModalOpen(true); }}
                      className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      New Comp Rate
                    </SatinButton>
                  </div>

                  {ratesLoading ? (
                    <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" /></div>
                  ) : compRates.length > 0 ? (
                    <div className="space-y-2">
                      {compRates.map(r => (
                        <div
                          key={r.id}
                          className={`p-4 bg-[#0A1829] border rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                            r.is_active === false ? 'border-[#445E77]/50 opacity-60' : 'border-[#445E77]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-sm font-bold text-white truncate">{r.name}</p>
                              {r.is_default && (
                                <span className="text-xs px-2 py-0.5 rounded-full bg-[#0C55C0]/25 text-[#F2F7FF] font-semibold">
                                  Default
                                </span>
                              )}
                              <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${
                                r.is_active === false ? 'bg-[#EF4444]/15 text-[#EF4444]' : 'bg-[#1054AE]/15 text-[#F2F7FF]'
                              }`}>
                                {r.is_active === false ? 'Inactive' : 'Active'}
                              </span>
                            </div>
                            <p className="text-xs text-[#93A9C0] mt-1">
                              {(RATE_TYPE_OPTIONS.find(o => o.key === r.rate_type)?.label) || (r.rate_type ? String(r.rate_type).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Hourly')}
                              {Array.isArray(r.game_types) && r.game_types.length > 0 ? ` · ${r.game_types.map(gameLabel).join(', ')}` : ''}
                              {r.min_stakes ? ` · Min ${r.min_stakes}` : ''}
                              {Number(r.weekend_multiplier) > 1 ? ` · Weekend ${r.weekend_multiplier}x` : ''}
                              {Number(r.vip_multiplier) > 1 ? ` · VIP ${r.vip_multiplier}x` : ''}
                              {normalizeHappyHourWindows(r).length > 0 && Number(r.happy_hour_multiplier) > 1
                                ? ` · Happy Hour ${r.happy_hour_multiplier}x (${formatHappyHourWindows(r)})`
                                : ''}
                            </p>
                            {(() => {
                              const use = describeRate(r, compRates, { autoCompRate });
                              return (
                                <div className="mt-1.5 space-y-0.5" data-testid="comp-rate-usage">
                                  <p className="text-xs text-[#BDD0E2]">
                                    <span className={`font-semibold ${use.applied ? 'text-[#F2F7FF]' : 'text-[#93A9C0]'}`}>
                                      {use.applied ? 'In Use For: ' : 'Not In Use: '}
                                    </span>
                                    {use.usedFor}
                                    {use.shadowedBy ? ` · Same Tables Earn Under ${use.shadowedBy.name || 'Another Rate'}` : ''}
                                  </p>
                                  <p className="text-xs text-[#93A9C0]">{use.example}</p>
                                </div>
                              );
                            })()}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-base font-bold text-[#F2F7FF] font-mono mr-2">
                              ${asNumber(r.comp_value, 0).toFixed(2)}/{r.unit_label || 'hr'}
                            </span>
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={() => openPinModal('rate_toggle', r)}
                              className="px-2.5 py-1.5 text-xs font-medium"
                            >
                              {r.is_active === false ? 'Enable' : 'Disable'}
                            </SatinButton>
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                const existingWindows = normalizeHappyHourWindows(r);
                                const firstWin = existingWindows[0] || null;
                                const remainingWins = existingWindows.slice(1);
                                const { happy_hour_windows: _omitHh, ...restSettings } = (r.settings && typeof r.settings === 'object' ? r.settings : {});
                                setRateForm({
                                  id: r.id,
                                  name: r.name || '',
                                  description: r.description || '',
                                  rate_type: r.rate_type || 'hourly',
                                  comp_value: String(r.comp_value ?? 0),
                                  unit_label: r.unit_label || unitLabelForRateType(r.rate_type || 'hourly'),
                                  game_types: Array.isArray(r.game_types) ? r.game_types.join(', ') : '',
                                  min_stakes: r.rate_type === 'tournament' ? '' : (r.min_stakes || ''),
                                  weekday_multiplier: String(r.weekday_multiplier ?? 1),
                                  weekend_multiplier: String(r.weekend_multiplier ?? 1),
                                  happy_hour_multiplier: String(r.happy_hour_multiplier ?? 1),
                                  vip_multiplier: String(r.vip_multiplier ?? 1),
                                  happy_hour_enabled: Boolean(firstWin),
                                  happy_hour_days: firstWin ? firstWin.days : [1, 2, 3, 4, 5],
                                  happy_hour_start: firstWin ? firstWin.start_time : '14:00',
                                  happy_hour_end: firstWin ? firstWin.end_time : '18:00',
                                  extra_happy_hour_windows: remainingWins,
                                  extra_settings: restSettings,
                                  is_active: r.is_active !== false,
                                  is_default: Boolean(r.is_default),
                                });
                                setRateModalOpen(true);
                              }}
                              aria-label="Edit Comp Rate"
                              className="p-2 text-[#F2F7FF]"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </SatinButton>
                            <SatinButton
                              variant="danger"
                              size="sm"
                              onClick={() => openPinModal('rate_delete', r)}
                              aria-label="Delete Comp Rate"
                              className="p-2"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </SatinButton>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="px-4 py-6 bg-[#0A1829] border border-[#445E77] rounded-xl text-center">
                      <p className="text-xs text-[#93A9C0]">
                        No Custom Comp Rates Configured Yet. Click New Comp Rate To Add Per-Game Or Tier Rules.
                      </p>
                    </div>
                  )}
                </div>

                <div>
                  <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-2">Manual Comp Categories</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {COMP_CATEGORIES.map(cat => {
                      const Icon = cat.icon;
                      return (
                        <div key={cat.key} className="flex items-center gap-3 px-4 py-2.5 bg-[#0A1829] border border-[#445E77] rounded-xl">
                          <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '20' }}>
                            <Icon className="w-4 h-4" style={{ color: cat.color }} />
                          </div>
                          <div className="flex-1">
                            <p className="text-sm font-medium text-white">{cat.label}</p>
                            <p className="text-xs text-[#93A9C0]">{cat.desc}</p>
                          </div>
                          <Shield className="w-3.5 h-3.5 text-[#F2F7FF]" />
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </>

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 380,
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
      <ConfirmDialog />
    </CommanderLayout>
  );
}

function MemberSearchPanel({ searchQuery, setSearchQuery, searching, searchResults, noMatches, onSelect }) {
  return (
    <>
      <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Step 1: Select Member</p>
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#BDD0E2]" />
        <input
          type="text"
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder="Search By Name Or Phone..."
          autoFocus
          className="w-full pl-10 pr-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
        />
        {searching && <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#F2F7FF] animate-spin" />}
      </div>

      {noMatches && (
        <p className="py-4 text-center text-sm text-[#BDD0E2]">No Members Found. Check The Spelling Or Try A Phone Number.</p>
      )}

      {searchResults.length > 0 && (
        <div className="space-y-1.5">
          {searchResults.map(m => (
            <SatinButton
              key={m.id}
              variant="card"
              onClick={() => onSelect(m)}
              className="w-full px-4 py-3 text-left flex items-center gap-3"
            >
              <div className={`w-10 h-10 rounded-full flex items-center justify-center ${m._is_staff ? 'bg-[#1054AE]/20' : 'bg-[#0C55C0]/20'}`}>
                <Users className={`w-5 h-5 ${m._is_staff ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-white truncate">
                  {m._is_staff && <span className="text-[#F2F7FF] font-semibold">{(m._staff_role || 'STAFF').toUpperCase()} · </span>}
                  {m.first_name} {m.last_name}
                </p>
                <p className="text-xs text-[#BDD0E2] truncate">{m.phone || m.email || m.member_number || ''}</p>
              </div>
              <span className="text-sm font-bold text-[#F2F7FF] font-mono">${asNumber(m.comp_balance, 0).toFixed(2)}</span>
            </SatinButton>
          ))}
        </div>
      )}
    </>
  );
}

function SelectedMemberBanner({ member, onClear }) {
  return (
    <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex items-center gap-3">
      <div className={`w-12 h-12 rounded-full flex items-center justify-center shrink-0 ${member._is_staff ? 'bg-[#1054AE]/20' : 'bg-[#0C55C0]/20'}`}>
        <Users className={`w-6 h-6 ${member._is_staff ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-lg font-bold text-white truncate">
          {member.first_name} {member.last_name}
          {member._is_staff && (
            <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-[#1054AE]/20 text-[#F2F7FF] font-semibold align-middle">
              {(member._staff_role || 'STAFF').toUpperCase()}
            </span>
          )}
        </p>
        <p className="text-xs text-[#BDD0E2]">
          Comp Balance: <span className="text-[#F2F7FF] font-bold font-mono">${asNumber(member.comp_balance, 0).toFixed(2)}</span>
          {asNumber(member.time_balance_minutes, 0) > 0 && (
            <span className="ml-2 text-[#F2F7FF]">· Time: {formatDurationMinutes(member.time_balance_minutes)}</span>
          )}
        </p>
      </div>
      <SatinButton variant="secondary" size="sm" onClick={onClear} className="text-xs px-2.5 py-1.5">
        Change
      </SatinButton>
    </div>
  );
}

function StatCard({ label, value, icon: Icon, color }) {
  return (
    <CommanderMetricCard
      label={label} value={value} labelFirst
      className="p-4 text-xl"
      header={<Icon className="w-4 h-4 mx-auto mb-1" style={{ color }} />}
    />
  );
}
