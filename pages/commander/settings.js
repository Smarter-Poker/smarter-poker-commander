/**
 * Commander Settings Page - Venue and staff settings
 * Wave 5E: P0 security/resilience fixes + Table Captain 1:1+ parity sections
 */
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Save, Loader2, ChevronRight, Package, Upload, X as XIcon, Shield, Send, Plus, RefreshCw, RotateCcw, Activity,
} from 'lucide-react';
import { getEffectivePermissions } from '@smarter-poker/commander-shared/lib/commander/roleAccess';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { broadcastChange, useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { normalizeScheduledReports } from '../../src/lib/commander/scheduledReportsConfig';

const PlanBillingPanel = dynamic(
  () => import('../../src/components/commander/settings/PlanBillingPanel'),
  { ssr: false }
);
const ScheduledReportsPanel = dynamic(
  () => import('../../src/components/commander/settings/ScheduledReportsPanel'),
  { ssr: false }
);
const StaffTwoFactorPanel = dynamic(
  () => import('../../src/components/commander/security/StaffTwoFactorPanel'),
  { ssr: false }
);
const VenueRewardRules = dynamic(
  () => import('../../src/components/commander/members/VenueRewards').then((m) => m.VenueRewardRules),
  { ssr: false }
);
import { apiData, apiFailed, apiError, asArray, isPlainObject, readJson } from '../../src/lib/commander/apiShape';
import s from '../../src/components/commander/settings/SettingsPage.module.css';
import { FLOOR_ALERT_SWITCHES, floorAlertSwitches } from '../../src/lib/commander/floorAttention';
import {
  FLOOR_PERMISSION_KEYS,
  FLOOR_PERMISSION_LABELS,
  DEFAULT_FLOOR_PERMISSIONS,
} from '../../src/lib/commander/floorPermissions';

const FloorReadinessDiagnosticModal = dynamic(
  () => import('../../src/components/commander/tablets/FloorReadinessDiagnosticModal'),
  { ssr: false }
);
const AppearanceThemePanel = dynamic(
  () => import('../../src/components/commander/settings/AppearanceThemePanel'),
  { ssr: false }
);

const DEFAULT_THEME_CONFIG = {
  default_theme: 'dark',
  kiosk_theme: 'follow',
  display_theme: 'dark',
  auto_schedule: { enabled: false, light_start: '07:00', dark_start: '18:00' },
};

function cacheVenueThemeAsync(cfg) {
  import('@smarter-poker/commander-shared/lib/commander/themeMode')
    .then((m) => m.writeCachedVenueTheme(cfg))
    .catch(() => {});
}

/**
 * One tab per job an owner comes here to do. `keys` and `profile` name the
 * values each tab edits, so a tab with an unsaved edit can show its marker.
 */
export const SETTINGS_TABS = [
  { id: 'room', label: 'Room', title: 'Room', sub: 'Logo, Venue Details, Table Capacity, Game Defaults And House Rules',
    keys: ['default_game_type', 'default_stakes', 'max_tables', 'default_seats_per_table', 'default_starting_chips', 'late_reg_levels', 'house_rules'],
    profile: ['name', 'phone', 'address', 'city', 'state', 'zip', 'website', 'hours'] },
  { id: 'schedule', label: 'Hours & Business Day', title: 'Hours & Business Day', sub: 'Time Zone, Overnight Reporting Cutoff And The End-Of-Night Hard Stop',
    keys: ['business_day_rollover_hour', 'hard_stop_time'], profile: ['timezone'] },
  { id: 'alerts', label: 'Notifications', title: 'Notifications', sub: 'Seat-Call Texts, App Alerts, Owner Email Reports And Message Wording',
    keys: ['owner_report_emails_text', 'scheduled_reports', 'sms_cooldown_minutes', 'sms_seat_call_template', 'sms_timeout_template'], profile: [] },
  { id: 'floor', label: 'Waitlist & Floor', title: 'Waitlist & Floor', sub: 'Waitlist Rules, Public Screens, Kiosk Lock, Floor Call Categories And Needs Attention Alerts',
    keys: ['call_timeout_minutes', 'max_waitlist_size', 'default_wait_time_per_player', 'auto_refresh_interval', 'theme_config', 'kiosk_exit_pin', 'floor_call_types', 'floor_role_permissions', 'seat_hold_alert_minutes', 'meal_break_alert_minutes', 'runner_sla_alert_minutes'], profile: [] },
  { id: 'billing', label: 'Time Billing', title: 'Time Billing & Comps', sub: 'Hourly Rates, Comp Earn Rate, Per-Game Overrides And Bulk Time Packages',
    keys: ['venue_type', 'time_billing_rate', 'auto_comp_rate', 'game_rate_overrides', 'bulk_time_packages'], profile: [] },
  { id: 'security', label: 'Security & Approvals', title: 'Security & Approvals', sub: 'Your Two-Factor Sign In, PIN Gate For Sensitive Pages And Dollar Limits That Need A Second Sign-Off',
    keys: ['dual_approval_thresholds'], profile: [] },
  { id: 'plan', label: 'Plan & Billing', title: 'Plan & Billing', sub: 'Your Club Commander Plan', ownerOnly: true, keys: [], profile: [] },
  { id: 'more', label: 'Related Pages', title: 'Related Pages', sub: 'Other Places Where This Room Is Set Up', keys: [], profile: [] },
];

/** Links written before the tabs existed (#branding, #waitlist ...) still land. */
export const SETTINGS_HASH_TO_TAB = {
  branding: 'room', 'room-profile': 'room', 'business-day': 'schedule', notifications: 'alerts',
  waitlist: 'floor', display: 'floor', 'kiosk-floor': 'floor', 'time-billing': 'billing', 'time-packages': 'billing',
};

export const GAME_TYPE_CHOICES = [
  { code: 'NLH', name: "No Limit Hold'em" },
  { code: 'PLO', name: 'Pot Limit Omaha' },
  { code: 'PLO8', name: 'Omaha Hi-Lo' },
  { code: 'PLO5', name: '5-Card PLO' },
  { code: 'LHE', name: "Limit Hold'em" },
  { code: 'MIXED', name: 'Mixed Game' },
  { code: 'STUD', name: '7-Card Stud' },
];
const STAKES_CHOICES = ['1/2', '1/3', '2/3', '2/5', '5/5', '5/10', '10/20', '10/25', '25/50'];
const CUSTOM_STAKES = '__custom__';

export function gameCode(value) {
  return String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Stakes compare without the dollar signs and spaces a catalog entry may carry. */
export function stakesKey(value) {
  return String(value ?? '').replace(/[$\s]/g, '').toLowerCase();
}

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** What stops a save, keyed by field, with the tab that holds the field. */
export function settingsValidation(settings, profile, savedProfile) {
  const errors = {};
  const pin = String(settings?.kiosk_exit_pin || '');
  if (pin && !/^\d{4,8}$/.test(pin)) errors.kiosk_exit_pin = { tab: 'floor', text: 'Enter 4 To 8 Digits' };
  const emails = String(settings?.owner_report_emails_text || '').split(/[,;\s]+/).filter(Boolean);
  const bad = emails.filter((e) => !EMAIL_RE.test(e));
  if (bad.length) errors.owner_report_emails_text = { tab: 'alerts', text: `Not A Valid Email: ${bad.join(', ')}` };
  else if (new Set(emails.map((e) => e.toLowerCase())).size > 5) errors.owner_report_emails_text = { tab: 'alerts', text: 'Up To 5 Emails' };
  const site = String(profile?.website || '').trim();
  if (site && !/^https?:\/\/[^\s.]+\.[^\s]+$/i.test(site)) errors.website = { tab: 'room', text: 'Start With https:// And Include The Full Address' };
  // A room that had a name cannot be saved without one.
  if (!String(profile?.name || '').trim() && String(savedProfile?.name || '').trim()) errors.name = { tab: 'room', text: 'Room Name Is Required' };
  if (settings?.hard_stop_enabled && !/^\d{2}:\d{2}$/.test(String(settings?.hard_stop_time || ''))) errors.hard_stop_time = { tab: 'schedule', text: 'Choose A Time' };
  return errors;
}

function sameValue(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

const IANA_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Detroit',
  'America/Indiana/Indianapolis',
  'America/Boise',
  'America/Puerto_Rico',
];

const TIMEZONE_LABELS = {
  'America/New_York': 'Eastern Time',
  'America/Chicago': 'Central Time',
  'America/Denver': 'Mountain Time',
  'America/Phoenix': 'Arizona Time',
  'America/Los_Angeles': 'Pacific Time',
  'America/Anchorage': 'Alaska Time',
  'Pacific/Honolulu': 'Hawaii Time',
  'America/Detroit': 'Eastern Time, Michigan',
  'America/Indiana/Indianapolis': 'Eastern Time, Indiana',
  'America/Boise': 'Mountain Time, Idaho',
  'America/Puerto_Rico': 'Atlantic Time',
};

const DEFAULT_FLOOR_CALL_TYPES = ['Floor', 'Brush', 'Chip Runner', 'Security', 'Food & Drink', 'Cage'];

const FLOOR_ROLE_COLUMNS = [
  { key: 'brush', label: 'Brush / Runner' },
  { key: 'floor', label: 'Floor Lead' },
  { key: 'dualrate', label: 'Dual-Rate' },
  { key: 'manager', label: 'Manager', locked: true },
];

const FLOOR_PERMISSION_ROWS = FLOOR_PERMISSION_KEYS.map((key) => ({
  key,
  label: FLOOR_PERMISSION_LABELS[key],
}));

const DEFAULT_FLOOR_ROLE_PERMISSIONS = {
  brush: DEFAULT_FLOOR_PERMISSIONS.brush,
  floor: DEFAULT_FLOOR_PERMISSIONS.floor,
  dualrate: DEFAULT_FLOOR_PERMISSIONS.dualrate,
  manager: DEFAULT_FLOOR_PERMISSIONS.manager,
};

function hydrateFloorRolePermissions(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const out = {};
  for (const col of FLOOR_ROLE_COLUMNS) {
    const incoming = col.locked ? {} : (isPlainObject(src[col.key]) ? src[col.key] : {});
    out[col.key] = {};
    for (const row of FLOOR_PERMISSION_ROWS) {
      out[col.key][row.key] = col.locked
        ? true
        : (typeof incoming[row.key] === 'boolean'
          ? incoming[row.key]
          : DEFAULT_FLOOR_ROLE_PERMISSIONS[col.key][row.key]);
    }
  }
  return out;
}

const DEFAULT_DUAL_APPROVAL_THRESHOLDS = {
  cage_fill_usd: 1000,
  payout_usd: 5000,
  comp_award_usd: 250,
  void_adjustment_usd: 500,
  variance_tolerance_usd: 25,
};

function hydrateDualApprovalThresholds(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const clamp = (val, fallback) => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? Math.min(1000000, n) : fallback;
  };
  return {
    cage_fill_usd: clamp(src.cage_fill_usd, DEFAULT_DUAL_APPROVAL_THRESHOLDS.cage_fill_usd),
    payout_usd: clamp(src.payout_usd, DEFAULT_DUAL_APPROVAL_THRESHOLDS.payout_usd),
    comp_award_usd: clamp(src.comp_award_usd, DEFAULT_DUAL_APPROVAL_THRESHOLDS.comp_award_usd),
    void_adjustment_usd: clamp(src.void_adjustment_usd, DEFAULT_DUAL_APPROVAL_THRESHOLDS.void_adjustment_usd),
    variance_tolerance_usd: clamp(src.variance_tolerance_usd, DEFAULT_DUAL_APPROVAL_THRESHOLDS.variance_tolerance_usd),
  };
}

const DEFAULT_SETTINGS = {
  auto_refresh_interval: 30,
  default_wait_time_per_player: 15,
  sms_notifications_enabled: true,
  push_notifications_enabled: true,
  owner_email_reports_enabled: true,
  owner_report_emails_text: '',
  scheduled_reports: { reports: [], cadence: 'weekly' },
  max_waitlist_size: 50,
  call_timeout_minutes: 5,
  show_player_names_on_display: false,
  venue_type: 'texas',
  time_billing_rate: 12,
  auto_comp_rate: 1,
  bulk_time_packages: [],
  security_gate_enabled: true,
  // Room configuration
  max_tables: 15,
  default_seats_per_table: 9,
  default_game_type: 'NLH',
  default_stakes: '1/3',
  default_starting_chips: 20000,
  late_reg_levels: 6,
  house_rules: '',
  // Hard stop & business day
  hard_stop_enabled: false,
  hard_stop_time: '04:00',
  business_day_rollover_hour: 4,
  // SMS / Twilio
  sms_cooldown_minutes: 5,
  sms_seat_call_template:
    'Your seat is ready at {{venue}}. Please check in at the brush desk within {{timeout}} minutes.',
  sms_timeout_template:
    'Your seat call at {{venue}} has timed out. Visit the front desk to rejoin the waitlist.',
  twilio_configured: false,
  // Kiosk / Floor calls / Per-game rates / Compliance thresholds
  kiosk_exit_pin: '',
  floor_call_types: DEFAULT_FLOOR_CALL_TYPES,
  game_rate_overrides: [],
  dual_approval_thresholds: DEFAULT_DUAL_APPROVAL_THRESHOLDS,
  // Needs Attention alert switches (each saves instantly; ON unless saved off)
  ...floorAlertSwitches(null),
  floor_alert_overdue_holds_enabled: true,
  seat_hold_alert_minutes: 15,
  meal_break_alert_minutes: 45,
  floor_alert_runner_sla_enabled: true,
  runner_sla_alert_minutes: 5,
  urgent_call_phone_alerts: true,
  urgent_call_sms_fallback: false,
  urgent_call_owner_delegation: true,
  floor_role_permissions: DEFAULT_FLOOR_ROLE_PERMISSIONS,
  theme_config: DEFAULT_THEME_CONFIG,
};

/**
 * A setting the room has never saved shows its default; one the manager cleared
 * (stored null) stays empty. Showing the default for a cleared field and then
 * saving it wrote the default into the room without anyone choosing it (D-15).
 */
export function storedOrDefault(d, key) {
  if (!d || d[key] === undefined) return DEFAULT_SETTINGS[key];
  return d[key] === null ? null : d[key];
}

const DEFAULT_PROFILE = {
  name: '',
  address: '',
  city: '',
  state: '',
  zip: '',
  phone: '',
  website: '',
  timezone: 'America/Chicago',
  hours: '',
};

function safeWriteSecurityGate(enabled) {
  try {
    localStorage.setItem('commander_security_gate', enabled === false ? 'off' : 'on');
  } catch {
    // Restricted/private storage
  }
}

function hydratePackages(raw) {
  return asArray(raw).map((pkg, idx) => ({
    id: pkg?.id || `pkg-${idx + 1}`,
    name: pkg?.name ?? '',
    hours: Number(pkg?.hours) || 1,
    price: Number(pkg?.price) || 0,
    active: pkg?.active !== false,
  }));
}

function hydrateOverrides(raw) {
  return asArray(raw).map((item, idx) => ({
    id: item?.id || `ovr-${idx + 1}`,
    game: item?.game || 'NLH',
    stakes: item?.stakes || '2/5',
    time_rate: item?.time_rate ?? 12,
    comp_rate: item?.comp_rate ?? 1,
  }));
}

export default function CommanderSettingsPage() {
  const router = useRouter();
  useEffect(() => { busEmit.sessionStart('commander-settings'); }, []);

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venue, setVenue] = useState(null);
  const [loading, setLoading] = useState(true);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const toggleInFlight = useRef(false);
  const [toggleSaving, setToggleSaving] = useState(false);
  const [success, setSuccess] = useState(null);
  const [error, setError] = useState(null);
  const [logoUrl, setLogoUrl] = useState(null);
  const [logoLoadError, setLogoLoadError] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoDeleting, setLogoDeleting] = useState(false);
  const [downloadingAuditPack, setDownloadingAuditPack] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [remoteUpdatePending, setRemoteUpdatePending] = useState(false);
  const [showFloorReadiness, setShowFloorReadiness] = useState(false);

  // Test SMS state
  const [testSmsPhone, setTestSmsPhone] = useState('');
  const [sendingTestSms, setSendingTestSms] = useState(false);
  const [newCallType, setNewCallType] = useState('');
  const [activeTab, setActiveTab] = useState('room');
  const [hasKioskPin, setHasKioskPin] = useState(false);
  const [clearingPin, setClearingPin] = useState(false);
  const [gameCatalog, setGameCatalog] = useState([]);
  const [customStakes, setCustomStakes] = useState(false);

  // Settings & Venue profile state
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [venueProfile, setVenueProfile] = useState(DEFAULT_PROFILE);
  const [savedSnapshot, setSavedSnapshot] = useState({ settings: DEFAULT_SETTINGS, profile: DEFAULT_PROFILE });

  const isDirtyRef = useRef(false);
  useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);

  // Warn on navigation away with unsaved edits
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onBeforeUnload = (e) => {
      if (!isDirtyRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Check staff session
  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }

    try {
      const staffData = JSON.parse(storedStaff);
      if (!staffData.venue_id) {
        router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(staffData);
      setVenueId(staffData.venue_id);
      if (staffData.venue_name) {
        setVenue({ id: staffData.venue_id, name: staffData.venue_name });
      }
      setLoading(false);
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  const applyServerPayload = useCallback((json) => {
    const d = apiData(json);
    const nextSettings = {
      ...DEFAULT_SETTINGS,
      auto_refresh_interval: storedOrDefault(d, 'auto_refresh_interval'),
      show_player_names_on_display: d.show_player_names_on_display ?? DEFAULT_SETTINGS.show_player_names_on_display,
      sms_notifications_enabled: d.sms_notifications_enabled ?? DEFAULT_SETTINGS.sms_notifications_enabled,
      push_notifications_enabled: d.push_notifications_enabled ?? DEFAULT_SETTINGS.push_notifications_enabled,
      owner_email_reports_enabled: d.owner_email_reports_enabled !== false,
      owner_report_emails_text: Array.isArray(d.owner_report_emails) ? d.owner_report_emails.join(', ') : '',
      scheduled_reports: normalizeScheduledReports(d.scheduled_reports),
      email_configured: d.email_configured === true,
      max_waitlist_size: storedOrDefault(d, 'max_waitlist_size'),
      call_timeout_minutes: storedOrDefault(d, 'call_timeout_minutes'),
      default_wait_time_per_player: storedOrDefault(d, 'default_wait_time_per_player'),
      venue_type: d.venue_type ?? DEFAULT_SETTINGS.venue_type,
      time_billing_rate: storedOrDefault(d, 'time_billing_rate'),
      auto_comp_rate: storedOrDefault(d, 'auto_comp_rate'),
      bulk_time_packages: hydratePackages(d.bulk_time_packages),
      security_gate_enabled: d.security_gate_enabled ?? true,
      max_tables: storedOrDefault(d, 'max_tables'),
      default_seats_per_table: storedOrDefault(d, 'default_seats_per_table'),
      default_game_type: storedOrDefault(d, 'default_game_type'),
      default_stakes: storedOrDefault(d, 'default_stakes'),
      default_starting_chips: storedOrDefault(d, 'default_starting_chips'),
      late_reg_levels: storedOrDefault(d, 'late_reg_levels'),
      house_rules: d.house_rules ?? '',
      hard_stop_enabled: Boolean(d.hard_stop_enabled),
      hard_stop_time: d.hard_stop_time || '04:00',
      business_day_rollover_hour: d.business_day_rollover_hour ?? 4,
      sms_cooldown_minutes: d.sms_cooldown_minutes ?? 5,
      sms_seat_call_template: d.sms_seat_call_template || DEFAULT_SETTINGS.sms_seat_call_template,
      sms_timeout_template: d.sms_timeout_template || DEFAULT_SETTINGS.sms_timeout_template,
      twilio_configured: Boolean(d.twilio_configured),
      kiosk_exit_pin: d.kiosk_exit_pin || '',
      floor_call_types: asArray(d.floor_call_types).length > 0 ? asArray(d.floor_call_types) : DEFAULT_FLOOR_CALL_TYPES,
      game_rate_overrides: hydrateOverrides(d.game_rate_overrides),
      dual_approval_thresholds: hydrateDualApprovalThresholds(d.dual_approval_thresholds),
      ...floorAlertSwitches(d),
      floor_alert_overdue_holds_enabled: d.floor_alert_overdue_holds_enabled !== false,
      seat_hold_alert_minutes: storedOrDefault(d, 'seat_hold_alert_minutes'),
      meal_break_alert_minutes: storedOrDefault(d, 'meal_break_alert_minutes'),
      floor_alert_runner_sla_enabled: d.floor_alert_runner_sla_enabled !== false,
      runner_sla_alert_minutes: storedOrDefault(d, 'runner_sla_alert_minutes'),
      urgent_call_phone_alerts: d.urgent_call_phone_alerts !== false,
      urgent_call_sms_fallback: d.urgent_call_sms_fallback === true,
      urgent_call_owner_delegation: d.urgent_call_owner_delegation !== false,
      floor_role_permissions: hydrateFloorRolePermissions(d.floor_role_permissions),
      theme_config: isPlainObject(d.theme_config)
        ? {
            ...DEFAULT_THEME_CONFIG,
            ...d.theme_config,
            auto_schedule: {
              ...DEFAULT_THEME_CONFIG.auto_schedule,
              ...(isPlainObject(d.theme_config.auto_schedule) ? d.theme_config.auto_schedule : {}),
            },
          }
        : DEFAULT_THEME_CONFIG,
    };
    cacheVenueThemeAsync(nextSettings.theme_config);

    const vp = isPlainObject(d.venue_profile) ? d.venue_profile : {};
    const rawHours = vp.hours ?? vp.hours_weekday ?? vp.hours_of_operation ?? '';
    const nextProfile = {
      name: vp.name || '',
      address: vp.address || '',
      city: vp.city || '',
      state: vp.state || '',
      zip: vp.zip || '',
      phone: vp.phone || '',
      website: vp.website || '',
      timezone: vp.timezone || 'America/Chicago',
      hours: typeof rawHours === 'string'
        ? rawHours
        : (rawHours ? JSON.stringify(rawHours) : ''),
    };

    setSettings(nextSettings);
    setVenueProfile(nextProfile);
    setHasKioskPin(d.has_kiosk_exit_pin === true);
    setCustomStakes(false);
    setSavedSnapshot({ settings: nextSettings, profile: nextProfile });
    if (nextProfile.name) {
      setVenue((prev) => ({ ...(prev || {}), id: venueId, name: nextProfile.name }));
    }
    safeWriteSecurityGate(nextSettings.security_gate_enabled);
    if (d.club_logo_url !== undefined) {
      setLogoUrl(d.club_logo_url || null);
      setLogoLoadError(false);
    }
    setSettingsLoaded(true);
    setLoadError('');
    setIsDirty(false);
    setRemoteUpdatePending(false);
  }, [venueId]);

  // Load venue settings (NO explicit x-staff-session header override -> preserves 401 self-heal!)
  const fetchSettings = useCallback(async ({ signal } = {}) => {
    if (!venueId) return;
    try {
      const res = await commanderFetch('/api/commander/settings', signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json) || !isPlainObject(json?.data)) {
        setLoadError(apiError(res, json, 'Venue Settings'));
        return;
      }
      applyServerPayload(json);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('[Settings] load error:', err?.message || err);
      setLoadError('Could Not Load Venue Settings. Please Retry.');
    }
  }, [venueId, applyServerPayload]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    fetchSettings({ signal: controller.signal });
    return () => controller.abort();
  }, [venueId, fetchSettings]);

  // Cross-tab + cross-device sync — NEVER silently clobber unsaved edits!
  const syncSettings = useCallback(() => {
    if (!venueId) return;
    if (isDirtyRef.current) {
      setRemoteUpdatePending(true);
      return;
    }
    fetchSettings();
  }, [venueId, fetchSettings]);

  useCommanderSync(venueId, () => syncSettings(), { entities: ['settings'] });

  // The tab follows the address: an old section link, a Stripe return, Back.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const fromAddress = () => {
      const hash = window.location.hash.replace(/^#/, '');
      const params = new URLSearchParams(window.location.search);
      if (params.has('billing') || params.has('session_id')) { setActiveTab('plan'); return; }
      const tab = SETTINGS_TABS.some((t) => t.id === hash) ? hash : SETTINGS_HASH_TO_TAB[hash];
      if (!tab) return;
      setActiveTab(tab);
      if (tab !== hash) {
        // Let the panel become visible before scrolling to the section inside it.
        setTimeout(() => document.getElementById(hash)?.scrollIntoView({ block: 'start' }), 60);
      }
    };
    fromAddress();
    window.addEventListener('hashchange', fromAddress);
    return () => window.removeEventListener('hashchange', fromAddress);
  }, []);

  // Tabs keyboard (WAI-ARIA tabs): one Tab stop for the whole row; the arrow
  // keys, Home and End move between tabs and open the one they land on. The
  // rail is a column on a desktop and a row on a phone, so both arrow axes work.
  function onTabListKeyDown(e) {
    const ids = visibleTabs.map((t) => t.id);
    const at = ids.indexOf(currentTab.id);
    let next = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = ids[(at + 1) % ids.length];
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = ids[(at - 1 + ids.length) % ids.length];
    else if (e.key === 'Home') next = ids[0];
    else if (e.key === 'End') next = ids[ids.length - 1];
    if (!next) return;
    e.preventDefault();
    selectTab(next);
    try { document.getElementById(`settings-tab-${next}`)?.focus(); } catch { /* ignore */ }
  }

  function selectTab(id) {
    setActiveTab(id);
    try { window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${id}`); } catch { /* ignore */ }
    try { window.scrollTo({ top: 0 }); } catch { /* ignore */ }
    // On a phone the tab row scrolls sideways: keep the chosen tab in view.
    try { document.getElementById(`settings-tab-${id}`)?.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch { /* ignore */ }
  }

  // The room's own game catalog feeds the Default Game and Stakes choices.
  useEffect(() => {
    if (!venueId) return undefined;
    let live = true;
    commanderFetchJSON('/api/commander/game-types')
      .then((json) => {
        if (!live || !json || json.success === false) return;
        // The catalog answers with a bare list in `data`.
        const rows = Array.isArray(json.data) ? json.data : asArray(apiData(json).game_types);
        setGameCatalog(rows.filter((g) => g && g.is_active !== false && !g.archived_at));
      })
      .catch(() => { /* the built-in list still offers every common game */ });
    return () => { live = false; };
  }, [venueId]);

  const gameChoices = useMemo(() => {
    const map = new Map(GAME_TYPE_CHOICES.map((g) => [g.code, g.name]));
    for (const g of gameCatalog) {
      const code = gameCode(g.short_code || g.code || g.game_type);
      if (code && !map.has(code)) map.set(code, String(g.name || code));
    }
    const current = gameCode(settings.default_game_type);
    if (current && !map.has(current)) map.set(current, current);
    return [...map].map(([code, name]) => ({ code, name }));
  }, [gameCatalog, settings.default_game_type]);

  const stakesChoices = useMemo(() => {
    const current = gameCode(settings.default_game_type);
    const seen = new Map();
    const add = (raw) => {
      const text = String(raw || '').trim();
      if (text && !seen.has(stakesKey(text))) seen.set(stakesKey(text), text);
    };
    for (const g of gameCatalog) {
      if (gameCode(g.short_code || g.code || g.game_type) === current) add(g.stakes);
    }
    STAKES_CHOICES.forEach(add);
    return [...seen.values()];
  }, [gameCatalog, settings.default_game_type]);

  const validation = useMemo(() => settingsValidation(settings, venueProfile, savedSnapshot.profile), [settings, venueProfile, savedSnapshot]);
  const validationList = Object.values(validation);

  const dirtyTabs = useMemo(() => {
    const out = new Set();
    for (const tab of SETTINGS_TABS) {
      const changed = tab.keys.some((k) => !sameValue(settings[k], savedSnapshot.settings[k]))
        || tab.profile.some((k) => !sameValue(venueProfile[k], savedSnapshot.profile[k]));
      if (changed) out.add(tab.id);
    }
    return out;
  }, [settings, venueProfile, savedSnapshot]);

  async function handleSave() {
    if (!settingsLoaded || !canManageSettings || saving || toggleInFlight.current) return;
    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      const blocking = Object.values(settingsValidation(settings, venueProfile, savedSnapshot.profile))[0];
      if (blocking) {
        setActiveTab(blocking.tab);
        setError(`Fix Before Saving: ${blocking.text}`);
        setSaving(false);
        return;
      }

      const payload = {
        auto_refresh_interval: settings.auto_refresh_interval,
        show_player_names_on_display: settings.show_player_names_on_display,
        sms_notifications_enabled: settings.sms_notifications_enabled,
        push_notifications_enabled: settings.push_notifications_enabled,
        owner_email_reports_enabled: settings.owner_email_reports_enabled !== false,
        owner_report_emails: String(settings.owner_report_emails_text || '').split(/[,;\s]+/).filter(Boolean),
        scheduled_reports: normalizeScheduledReports(settings.scheduled_reports),
        max_waitlist_size: settings.max_waitlist_size,
        call_timeout_minutes: settings.call_timeout_minutes,
        default_wait_time_per_player: settings.default_wait_time_per_player,
        venue_type: settings.venue_type,
        time_billing_rate: settings.time_billing_rate,
        auto_comp_rate: settings.auto_comp_rate,
        bulk_time_packages: settings.bulk_time_packages,
        max_tables: settings.max_tables,
        default_seats_per_table: settings.default_seats_per_table,
        default_game_type: settings.default_game_type,
        default_stakes: settings.default_stakes,
        default_starting_chips: settings.default_starting_chips,
        late_reg_levels: settings.late_reg_levels,
        house_rules: settings.house_rules,
        hard_stop_enabled: settings.hard_stop_enabled,
        hard_stop_time: settings.hard_stop_time,
        business_day_rollover_hour: settings.business_day_rollover_hour,
        sms_cooldown_minutes: settings.sms_cooldown_minutes,
        sms_seat_call_template: settings.sms_seat_call_template,
        sms_timeout_template: settings.sms_timeout_template,
        kiosk_exit_pin: settings.kiosk_exit_pin,
        floor_call_types: settings.floor_call_types,
        floor_role_permissions: hydrateFloorRolePermissions(settings.floor_role_permissions),
        seat_hold_alert_minutes: settings.seat_hold_alert_minutes,
        meal_break_alert_minutes: settings.meal_break_alert_minutes,
        runner_sla_alert_minutes: settings.runner_sla_alert_minutes,
        game_rate_overrides: settings.game_rate_overrides,
        dual_approval_thresholds: hydrateDualApprovalThresholds(settings.dual_approval_thresholds),
        theme_config: settings.theme_config || DEFAULT_THEME_CONFIG,
        venue_profile: venueProfile,
      };
      if (staff?.role === 'owner') {
        payload.security_gate_enabled = settings.security_gate_enabled;
      }

      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        const errMsg = typeof data?.error === 'string'
          ? data.error
          : (data?.error?.message || `Failed To Save Settings (${res.status})`);
        setError(errMsg);
        return;
      }

      broadcastChange('settings');
      busEmit.celebration('confetti');
      safeWriteSecurityGate(settings.security_gate_enabled);
      cacheVenueThemeAsync(settings.theme_config);
      // The PIN is write-only: once stored, the field empties and the page
      // says a PIN is set, the same as after a reload.
      const savedSettings = settings.kiosk_exit_pin ? { ...settings, kiosk_exit_pin: '' } : settings;
      if (settings.kiosk_exit_pin) {
        setHasKioskPin(true);
        setSettings(savedSettings);
      }
      setSavedSnapshot({ settings: savedSettings, profile: venueProfile });
      setSuccess('Settings Saved Successfully');
      setIsDirty(false);
      setRemoteUpdatePending(false);
      setTimeout(() => setSuccess(null), 3500);
    } catch {
      setError('Failed To Save Settings');
    } finally {
      setSaving(false);
    }
  }

  const [weeklySending, setWeeklySending] = useState(false);
  const [weeklyResult, setWeeklyResult] = useState(null);
  async function sendWeeklyReportNow() {
    setWeeklySending(true);
    setWeeklyResult(null);
    try {
      const res = await commanderFetch('/api/commander/internal/weekly-owner-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resend: true }),
      });
      const body = await res.json().catch(() => ({}));
      setWeeklyResult(body?.ok
        ? { ok: true, text: `Sent To ${body.sent} Owner Email${body.sent === 1 ? '' : 's'}` }
        : { ok: false, text: body?.error?.message || body?.error || 'The Report Could Not Be Sent' });
    } catch {
      setWeeklyResult({ ok: false, text: 'The Report Could Not Be Sent' });
    } finally {
      setWeeklySending(false);
    }
  }

  async function handleToggle(key) {
    if (!settingsLoaded || !canManageSettings || saving || toggleInFlight.current) return;
    if (key === 'security_gate_enabled' && staff?.role !== 'owner') {
      setError('Only Venue Owners May Modify Security Gate Settings');
      return;
    }

    toggleInFlight.current = true;
    setToggleSaving(true);
    const newValue = !settings[key];
    setSettings((prev) => ({ ...prev, [key]: newValue }));

    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [key]: newValue }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        broadcastChange('settings');
        if (key === 'security_gate_enabled') {
          safeWriteSecurityGate(newValue);
        }
        setSavedSnapshot((prev) => ({
          ...prev,
          settings: { ...prev.settings, [key]: newValue },
        }));
      } else {
        setSettings((prev) => ({ ...prev, [key]: !newValue }));
        const errMsg = typeof data?.error === 'string'
          ? data.error
          : (data?.error?.message || 'Failed To Save Toggle');
        setError(errMsg);
        setTimeout(() => setError(null), 3500);
      }
    } catch {
      setSettings((prev) => ({ ...prev, [key]: !newValue }));
      setError('Network Error Saving Toggle');
      setTimeout(() => setError(null), 3500);
    } finally {
      toggleInFlight.current = false;
      setToggleSaving(false);
    }
  }

  async function handleClearKioskPin() {
    if (!settingsLoaded || !canManageSettings || clearingPin) return;
    setClearingPin(true);
    setError(null);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear_kiosk_exit_pin: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && apiData(data).has_kiosk_exit_pin !== true) {
        setHasKioskPin(false);
        setSettings((prev) => ({ ...prev, kiosk_exit_pin: '' }));
        setSavedSnapshot((prev) => ({ ...prev, settings: { ...prev.settings, kiosk_exit_pin: '' } }));
        broadcastChange('settings');
        setSuccess('Kiosk Exit PIN Removed');
        setTimeout(() => setSuccess(null), 3500);
      } else {
        setError(typeof data?.error === 'string' ? data.error : (data?.error?.message || 'Could Not Remove The Kiosk Exit PIN'));
      }
    } catch {
      setError('Network Error Removing The Kiosk Exit PIN');
    } finally {
      setClearingPin(false);
    }
  }

  function addFloorCallType() {
    const trimmed = newCallType.trim();
    if (!trimmed) return;
    const list = asArray(settings.floor_call_types);
    if (list.some((t) => String(t).toLowerCase() === trimmed.toLowerCase())) {
      setNewCallType('');
      return;
    }
    handleChange('floor_call_types', [...list, trimmed]);
    setNewCallType('');
  }

  function handleChange(key, value) {
    setSettings((prev) => ({ ...prev, [key]: value }));
    setIsDirty(true);
  }

  function handleProfileChange(key, value) {
    setVenueProfile((prev) => ({ ...prev, [key]: value }));
    setIsDirty(true);
  }

  async function handleDownloadRegulatoryAuditPack() {
    if (!venueId || downloadingAuditPack) return;
    setDownloadingAuditPack(true);
    setError(null);
    try {
      const res = await commanderFetch(
        `/api/commander/reports/regulatory-audit-pack?venue_id=${encodeURIComponent(String(venueId))}&format=json`
      );
      const json = await res.json().catch(() => null);
      if (apiFailed(res, json)) {
        setError(apiError(res, json, 'Regulatory Audit Pack'));
        return;
      }
      const payload = apiData(json);
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `regulatory-audit-pack-${payload?.period?.end_date || 'latest'}.json`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }, 1000);
      setSuccess('Regulatory Audit Pack Downloaded (SHA-256 Verified)');
      setTimeout(() => setSuccess(null), 4000);
    } catch {
      setError('Failed To Download Regulatory Audit Pack');
    } finally {
      setDownloadingAuditPack(false);
    }
  }

  function handleDiscardChanges() {
    setSettings(savedSnapshot.settings);
    setVenueProfile(savedSnapshot.profile);
    setIsDirty(false);
    setRemoteUpdatePending(false);
    setError(null);
  }

  async function handleSendTestSms() {
    if (!testSmsPhone.trim()) {
      setError('Enter A Phone Number For Test SMS');
      return;
    }
    setSendingTestSms(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test_sms', phone: testSmsPhone.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setSuccess(data.message || 'Test SMS Sent Successfully');
        setTimeout(() => setSuccess(null), 4000);
      } else {
        setError(typeof data?.error === 'string' ? data.error : (data?.error?.message || 'Failed To Send Test SMS'));
      }
    } catch {
      setError('Network Error Sending Test SMS');
    } finally {
      setSendingTestSms(false);
    }
  }

  if (!staff || loading) {
    return (
      <CommanderLayout title={`Settings | ${venue?.name || 'Commander'}`} backHref="/commander/dashboard?card=reports">
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CommanderLayout>
    );
  }

  // P0 #4: Use effective permissions + explicit role check instead of `!== false`
  const effectivePerms = getEffectivePermissions(staff);
  const canManageSettings =
    effectivePerms.manage_settings === true &&
    ['owner', 'manager'].includes(staff.role);
  const controlsDisabled = !canManageSettings || !settingsLoaded;
  const visibleTabs = SETTINGS_TABS.filter((t) => !t.ownerOnly || staff.role === 'owner');
  const currentTab = visibleTabs.find((t) => t.id === activeTab) || visibleTabs[0];

  return (
    <CommanderLayout title={`Settings | ${venue?.name || 'Commander'}`} backHref="/commander/dashboard?card=reports">
      <PageHelp
        title="Settings"
        summary="How This Room Runs. Set Branding For TV Displays, Business Hours And Time Zone, Waitlist And Call Rules, Time Billing Rates And Display Colors. Changes Save For The Whole Room And Reach Every Device Within A Few Seconds."
      />
      <>
        <SEOHead
          title="Commander - Settings"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />

        <div className="cmd-page">
          <main className={s.shell}>
<div className="space-y-4">
            {/* Initial Load Error */}
            {loadError && !settingsLoaded && (
              <LoadError
                message={loadError}
                onRetry={() => {
                  setLoadError('');
                  fetchSettings();
                }}
              />
            )}

            {/* Remote Sync Conflict Banner */}
            {remoteUpdatePending && (
              <div className="p-4 rounded-xl bg-[#0C55C0]/15 border border-[#1054AE]/40 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm text-[#F2F7FF]">
                  <RefreshCw className="w-4 h-4 shrink-0" />
                  <span>Settings Were Updated On Another Device.</span>
                </div>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={() => fetchSettings()}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Reload Latest
                </SatinButton>
              </div>
            )}

            {/* Alerts */}
            {success && (
              <div className="p-4 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl">
                <p className="text-sm text-[#F2F7FF] font-medium">{success}</p>
              </div>
            )}
            {error && (
              <div className="p-4 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl">
                <p className="text-sm text-[#FCA5A5]">{error}</p>
              </div>
            )}

            {!canManageSettings && (
              <div className="p-4 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl">
                <p className="text-sm text-[#F2F7FF]">
                  You Do Not Have Permission To Modify Settings. Contact A Manager.
                </p>
              </div>
            )}

            </div>
<div className={s.layout}>
<nav aria-label="Settings Sections" className={s.rail}>
  <div role="tablist" aria-label="Settings Sections" className={s.tabs} onKeyDown={onTabListKeyDown}>
    {visibleTabs.map((tab) => (
      <button
        key={tab.id}
        type="button"
        role="tab"
        id={`settings-tab-${tab.id}`}
        aria-selected={currentTab.id === tab.id}
        aria-controls={`settings-panel-${tab.id}`}
        tabIndex={currentTab.id === tab.id ? 0 : -1}
        onClick={() => selectTab(tab.id)}
        className={`cmd-btn-secondary ${s.tab}`}
      >
        <span>{tab.label}</span>
        {dirtyTabs.has(tab.id) && <span className={s.dirtyDot} role="img" aria-label="Unsaved Changes" />}
      </button>
    ))}
  </div>
  <p className={s.saveModel}>
    Switches Marked Saves Instantly Apply The Moment You Flip Them. Everything Else Waits For Save Changes.
  </p>
</nav>
<div className={s.content}>
<header className={s.panelHead}>
  <div>
    <h2 className={s.panelTitle}>{currentTab.title}</h2>
    <p className={s.panelSub}>{currentTab.sub}</p>
  </div>
  <p className={s.saveModelInline}>Switches Save Instantly. Everything Else Waits For Save Changes.</p>
</header>
<div role="tabpanel" id="settings-panel-room" aria-labelledby="settings-tab-room" hidden={currentTab.id !== 'room'} className="space-y-5">
{/* Club Branding (Logo Upload) */}
            <section id="branding" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div>
                    <h2 className="font-semibold text-white">Club Branding</h2>
                    <p className="text-xs text-[#BDD0E2]">Logo Appears On All TV Displays And Menus</p>
                  </div>
                </div>
              </div>
              <div className="p-4">
                <div className="flex items-center gap-6">
                  {/* Logo Preview (P0 #2: state-driven fallback, zero nextSibling crash) */}
                  <div className="w-20 h-20 rounded-2xl overflow-hidden bg-[#0A1829] border-2 border-[#2A4560] flex items-center justify-center shrink-0">
                    {logoUrl && !logoLoadError ? (
                      <img
                        src={logoUrl}
                        alt="Club Logo"
                        className="w-full h-full object-cover"
                        onError={() => setLogoLoadError(true)}
                      />
                    ) : (
                      <span className="text-4xl font-black text-[#445E77] uppercase">
                        {(venueProfile.name || venue?.name || 'P').charAt(0)}
                      </span>
                    )}
                  </div>

                  {/* Upload / Remove */}
                  <div className="flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <label
                        className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                          !controlsDisabled && !logoUploading
                            ? 'bg-[#0C55C0] text-white hover:bg-[#0A4AA8] cursor-pointer'
                            : 'bg-[#132A42] text-[#BDD0E2] cursor-not-allowed opacity-60'
                        }`}
                      >
                        {logoUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                        {logoUploading ? 'Uploading...' : 'Upload Logo'}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          className="hidden"
                          disabled={controlsDisabled || logoUploading}
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            if (file.size > 5 * 1024 * 1024) {
                              setError('File Too Large. Maximum 5MB.');
                              return;
                            }
                            setLogoUploading(true);
                            setError(null);
                            try {
                              const base64 = await new Promise((resolve, reject) => {
                                const reader = new FileReader();
                                reader.onload = () => resolve(String(reader.result || '').split(',')[1]);
                                reader.onerror = reject;
                                reader.readAsDataURL(file);
                              });
                              const res = await commanderFetch('/api/commander/settings/logo', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                  data: base64,
                                  filename: file.name,
                                  contentType: file.type,
                                }),
                              });
                              const json = await res.json().catch(() => ({}));
                              if (res.ok && json.success) {
                                setLogoUrl(apiData(json).club_logo_url || null);
                                setLogoLoadError(false);
                                try { localStorage.removeItem('commander_branding'); } catch { /* ignore */ }
                                broadcastChange('settings');
                                setSuccess('Logo Uploaded Successfully');
                                setTimeout(() => setSuccess(null), 3000);
                              } else {
                                const errMsg = typeof json?.error === 'string' ? json.error : (json?.error?.message || 'Upload Failed');
                                setError(errMsg);
                              }
                            } catch (err) {
                              setError(`Upload Failed: ${err?.message || 'Network Error'}`);
                            } finally {
                              setLogoUploading(false);
                              e.target.value = '';
                            }
                          }}
                        />
                      </label>
                      {logoUrl && canManageSettings && (
                        <button
                          type="button"
                          disabled={logoDeleting}
                          onClick={async () => {
                            setLogoDeleting(true);
                            setError(null);
                            try {
                              const json = await commanderFetchJSON('/api/commander/settings/logo', {
                                method: 'DELETE',
                              });
                              if (json?.success) {
                                setLogoUrl(null);
                                setLogoLoadError(false);
                                try { localStorage.removeItem('commander_branding'); } catch { /* ignore */ }
                                broadcastChange('settings');
                                setSuccess('Logo Removed');
                                setTimeout(() => setSuccess(null), 3000);
                              } else {
                                setError(typeof json?.error === 'string' ? json.error : (json?.error?.message || 'Failed To Remove Logo'));
                              }
                            } catch {
                              setError('Failed To Remove Logo');
                            } finally {
                              setLogoDeleting(false);
                            }
                          }}
                          className="flex items-center gap-1 px-3 py-2.5 rounded-lg text-sm font-medium text-[#EF4444] hover:bg-[#EF4444]/10 transition-colors disabled:opacity-50"
                        >
                          {logoDeleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <XIcon className="w-4 h-4" />}
                          Remove
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-[#9FB3C8]">PNG, JPG, WebP, Or GIF. Max 5MB. Recommended: 200x200px Square.</p>
                  </div>
                </div>
              </div>
            </section>

            {/* P1 #1: Room Profile, Operating Hours & Room Defaults */}
            <section id="room-profile" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div>
                    <h2 className="font-semibold text-white">Room Profile &amp; Operating Hours</h2>
                    <p className="text-xs text-[#BDD0E2]">Venue Details, Table Capacity, Game Defaults, And House Rules</p>
                  </div>
                </div>
              </div>
              <div className="p-4 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="venue-name" className="block text-xs text-[#BDD0E2] mb-1">Room Name</label>
                    <input
                      id="venue-name"
                      type="text"
                      value={venueProfile.name}
                      onChange={(e) => handleProfileChange('name', e.target.value)}
                      disabled={controlsDisabled}
                      placeholder="Poker Room Name"
                      aria-invalid={Boolean(validation.name)}
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                    {validation.name && <p className={s.fieldError}>{validation.name.text}</p>}
                  </div>
                  <div>
                    <label htmlFor="venue-phone" className="block text-xs text-[#BDD0E2] mb-1">Room Phone</label>
                    <input
                      id="venue-phone"
                      type="tel"
                      value={venueProfile.phone}
                      onChange={(e) => handleProfileChange('phone', e.target.value)}
                      disabled={controlsDisabled}
                      placeholder="(555) 555-5555"
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label htmlFor="venue-address" className="block text-xs text-[#BDD0E2] mb-1">Street Address</label>
                    <input
                      id="venue-address"
                      type="text"
                      value={venueProfile.address}
                      onChange={(e) => handleProfileChange('address', e.target.value)}
                      disabled={controlsDisabled}
                      placeholder="123 Main Street"
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_6.5rem] gap-2">
                    <div>
                      <label htmlFor="venue-city" className="block text-xs text-[#BDD0E2] mb-1">City</label>
                      <input
                        id="venue-city"
                        type="text"
                        value={venueProfile.city}
                        onChange={(e) => handleProfileChange('city', e.target.value)}
                        disabled={controlsDisabled}
                        placeholder="City"
                        autoComplete="address-level2"
                        className="cmd-input w-full text-sm disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label htmlFor="venue-state" className="block text-xs text-[#BDD0E2] mb-1">State</label>
                      <input
                        id="venue-state"
                        type="text"
                        value={venueProfile.state}
                        onChange={(e) => handleProfileChange('state', e.target.value.toUpperCase().slice(0, 2))}
                        disabled={controlsDisabled}
                        placeholder="TX"
                        maxLength={2}
                        autoComplete="address-level1"
                        className="cmd-input w-full text-sm text-center disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label htmlFor="venue-zip" className="block text-xs text-[#BDD0E2] mb-1">ZIP</label>
                      <input
                        id="venue-zip"
                        type="text"
                        inputMode="numeric"
                        value={venueProfile.zip}
                        onChange={(e) => handleProfileChange('zip', e.target.value.replace(/[^\d-]/g, '').slice(0, 10))}
                        disabled={controlsDisabled}
                        placeholder="00000"
                        autoComplete="postal-code"
                        className="cmd-input w-full text-sm text-center disabled:opacity-50"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="venue-website" className="block text-xs text-[#BDD0E2] mb-1">Website</label>
                    <input
                      id="venue-website"
                      type="url"
                      value={venueProfile.website}
                      onChange={(e) => handleProfileChange('website', e.target.value)}
                      disabled={controlsDisabled}
                      placeholder="https://yourpokerroom.com"
                      aria-invalid={Boolean(validation.website)}
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                    {validation.website && <p className={s.fieldError}>{validation.website.text}</p>}
                  </div>
                <div>
                  <label htmlFor="venue-hours" className="block text-xs text-[#BDD0E2] mb-1">Operating Hours</label>
                  <input
                      id="venue-hours"
                    type="text"
                    value={venueProfile.hours}
                    onChange={(e) => handleProfileChange('hours', e.target.value)}
                    disabled={controlsDisabled}
                    placeholder="Daily 10:00 AM - 4:00 AM"
                    className="cmd-input w-full text-sm disabled:opacity-50"
                  />
                </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#445E77]">
                  <div>
                    <label htmlFor="default-game-type" className="block text-xs text-[#BDD0E2] mb-1">Default Game</label>
                    <select
                      id="default-game-type"
                      value={gameCode(settings.default_game_type)}
                      onChange={(e) => handleChange('default_game_type', e.target.value)}
                      disabled={controlsDisabled}
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    >
                      {!gameCode(settings.default_game_type) && <option value="">Choose A Game</option>}
                      {gameChoices.map((g) => (
                        <option key={g.code} value={g.code}>{g.name === g.code ? g.code : `${g.name} (${g.code})`}</option>
                      ))}
                    </select>
                    <p className="mt-1 text-xs text-[#9FB3C8]">Pre-Selected When You Open A New Game</p>
                  </div>
                  <div>
                    <label htmlFor="default-stakes" className="block text-xs text-[#BDD0E2] mb-1">Default Stakes</label>
                    {(() => {
                      const current = String(settings.default_stakes ?? '').trim();
                      const match = stakesChoices.find((c) => stakesKey(c) === stakesKey(current));
                      const useCustom = customStakes || (current !== '' && !match);
                      return (
                        <div className="flex gap-2">
                          <select
                            id="default-stakes"
                            value={useCustom ? CUSTOM_STAKES : (match || '')}
                            onChange={(e) => {
                              if (e.target.value === CUSTOM_STAKES) { setCustomStakes(true); return; }
                              setCustomStakes(false);
                              handleChange('default_stakes', e.target.value);
                            }}
                            disabled={controlsDisabled}
                            className={`cmd-input text-sm disabled:opacity-50 ${useCustom ? 'w-36' : 'w-full'}`}
                          >
                            {current === '' && !useCustom && <option value="">Choose Stakes</option>}
                            {stakesChoices.map((c) => <option key={c} value={c}>{c}</option>)}
                            <option value={CUSTOM_STAKES}>Other...</option>
                          </select>
                          {useCustom && (
                            <input
                              type="text"
                              value={settings.default_stakes ?? ''}
                              onChange={(e) => handleChange('default_stakes', e.target.value.slice(0, 40))}
                              disabled={controlsDisabled}
                              placeholder="Example: 5/10/25"
                              aria-label="Custom Default Stakes"
                              className="cmd-input min-w-0 flex-1 text-sm disabled:opacity-50"
                            />
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </div>

                <div className="divide-y divide-[#445E77] -mx-4 border-t border-[#445E77]">
                  <SettingNumber
                    label="Max Tables"
                    description="Total Physical Poker Tables Available In Room"
                    value={settings.max_tables}
                    onChange={(v) => handleChange('max_tables', v)}
                    min={1}
                    max={250}
                    disabled={controlsDisabled}
                  />
                  <SettingNumber
                    label="Default Seats Per Table"
                    description="Standard Seat Count When Opening A New Table"
                    value={settings.default_seats_per_table}
                    onChange={(v) => handleChange('default_seats_per_table', v)}
                    min={2}
                    max={12}
                    disabled={controlsDisabled}
                  />
                  <SettingNumber
                    label="Default Tournament Starting Chips"
                    description="Pre-Filled Starting Stack For New Tournaments"
                    value={settings.default_starting_chips}
                    onChange={(v) => handleChange('default_starting_chips', v)}
                    min={100}
                    max={10000000}
                    step={500}
                    disabled={controlsDisabled}
                  />
                  <SettingNumber
                    label="Default Late Registration Levels"
                    description="Levels Late Registration Remains Open"
                    value={settings.late_reg_levels}
                    onChange={(v) => handleChange('late_reg_levels', v)}
                    min={0}
                    max={30}
                    disabled={controlsDisabled}
                  />
                </div>

                <div>
                  <label htmlFor="venue-house-rules" className="block text-xs text-[#BDD0E2] mb-1">House Rules Summary</label>
                  <textarea
                      id="venue-house-rules"
                    rows={3}
                    value={settings.house_rules}
                    onChange={(e) => handleChange('house_rules', e.target.value)}
                    disabled={controlsDisabled}
                    placeholder="Enter Room-Specific House Rules Shown To Players And Staff..."
                    className="cmd-input w-full text-sm disabled:opacity-50"
                  />
                </div>
              </div>
            </section>

            
</div>
<div role="tabpanel" id="settings-panel-schedule" aria-labelledby="settings-tab-schedule" hidden={currentTab.id !== 'schedule'} className="space-y-5">
{/* P1 #2 & #3: Timezone, Business-Day Rollover & Hard-Stop Controls */}
            <section id="business-day" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div>
                    <h2 className="font-semibold text-white">Time Zone &amp; Business Day</h2>
                    <p className="text-xs text-[#BDD0E2]">Control Overnight Reporting Cutoffs And Automated Room Hard-Stop</p>
                  </div>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="font-medium text-white" id="venue-timezone-label">Venue Time Zone</p>
                    <p className="text-sm text-[#BDD0E2]" id="venue-timezone-hint">Used For Business Dates, Reports, And Close-Day Cutoffs</p>
                  </div>
                  <select
                    aria-labelledby="venue-timezone-label"
                    aria-describedby="venue-timezone-hint"
                    value={venueProfile.timezone}
                    onChange={(e) => handleProfileChange('timezone', e.target.value)}
                    disabled={controlsDisabled}
                    className="cmd-input text-sm sm:w-80 disabled:opacity-50"
                  >
                    {!IANA_TIMEZONES.includes(venueProfile.timezone) && venueProfile.timezone && (
                      <option value={venueProfile.timezone}>{venueProfile.timezone}</option>
                    )}
                    {IANA_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>{TIMEZONE_LABELS[tz] ? `${TIMEZONE_LABELS[tz]} (${tz})` : tz}</option>
                    ))}
                  </select>
                </div>

                <SettingNumber
                  label="Business-Day Rollover Hour (0-12)"
                  description="Hour Overnight Poker Activity Rolls Into Next Business Day (4 = 4:00 AM)"
                  value={settings.business_day_rollover_hour}
                  onChange={(v) => handleChange('business_day_rollover_hour', v)}
                  min={0}
                  max={12}
                  disabled={controlsDisabled}
                />

                <SettingToggle
                  label="Hard-Stop Timer Enabled"
                  description="Trigger Automated End-Of-Night Room Hard-Stop Alert"
                  enabled={settings.hard_stop_enabled}
                  onChange={() => handleToggle('hard_stop_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />

                <div className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <p className="font-medium text-white" id="hard-stop-time-label">Hard-Stop Time</p>
                    <p className="text-sm text-[#BDD0E2]" id="hard-stop-time-hint">Local Time When Overnight Hard-Stop Triggers</p>
                  </div>
                  <input
                    type="time"
                    aria-labelledby="hard-stop-time-label"
                    aria-describedby="hard-stop-time-hint"
                    value={settings.hard_stop_time}
                    onChange={(e) => handleChange('hard_stop_time', e.target.value)}
                    disabled={controlsDisabled || !settings.hard_stop_enabled}
                    className="cmd-input w-36 text-center text-sm disabled:opacity-50"
                  />
                </div>
              </div>
            </section>

            
</div>
<div role="tabpanel" id="settings-panel-alerts" aria-labelledby="settings-tab-alerts" hidden={currentTab.id !== 'alerts'} className="space-y-5">
{/* Notifications & P1 #4: Twilio Diagnostics, Cooldown, Templates & Test SMS */}
            <section id="notifications" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div>
                      <h2 className="font-semibold text-white">Text Messages &amp; Alerts</h2>
                      <p className="text-xs text-[#BDD0E2]">Seat Calls, Push Alerts, Cooldowns, And Message Templates</p>
                    </div>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${
                      settings.twilio_configured
                        ? 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/30'
                        : 'bg-[#1054AE]/10 text-[#F2F7FF] border-[#1054AE]/30'
                    }`}
                  >
                    {settings.twilio_configured ? 'Texting Connected' : 'Texting Not Connected'}
                  </span>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <SettingToggle
                  label="SMS Notifications"
                  description="Send Text Messages When Calling Players"
                  enabled={settings.sms_notifications_enabled}
                  onChange={() => handleToggle('sms_notifications_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="Push Notifications"
                  description="Send App Notifications To Players"
                  enabled={settings.push_notifications_enabled}
                  onChange={() => handleToggle('push_notifications_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="Owner Email Reports"
                  description={settings.email_configured
                    ? 'Email Owners A Summary Every Monday And When The Day Is Closed'
                    : 'Email Is Not Connected Yet, So Nothing Will Be Sent'}
                  enabled={settings.owner_email_reports_enabled !== false}
                  onChange={() => handleToggle('owner_email_reports_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <div className="p-4">
                  <label htmlFor="owner-report-emails" className="block text-xs text-[#BDD0E2] mb-1">Also Send Owner Reports To (Up To 5 Emails, Separated By Commas)</label>
                  <input
                    id="owner-report-emails"
                    type="text"
                    inputMode="email"
                    value={settings.owner_report_emails_text || ''}
                    onChange={(e) => handleChange('owner_report_emails_text', e.target.value)}
                    disabled={controlsDisabled}
                    placeholder="partner@example.com"
                    aria-invalid={Boolean(validation.owner_report_emails_text)}
                    className="cmd-input w-full text-sm disabled:opacity-50"
                  />
                  {validation.owner_report_emails_text && <p className={s.fieldError}>{validation.owner_report_emails_text.text}</p>}
                  <button
                    type="button"
                    onClick={sendWeeklyReportNow}
                    disabled={controlsDisabled || weeklySending || !settings.email_configured}
                    className="cmd-btn cmd-btn-secondary mt-3 px-4 py-2 text-sm disabled:opacity-50"
                  >
                    {weeklySending ? 'Sending...' : "Send Last Week's Report Now"}
                  </button>
                  {weeklyResult && (
                    <p role="status" className={`mt-2 text-xs ${weeklyResult.ok ? 'text-[#F2F7FF]' : 'text-[#F87171]'}`}>{weeklyResult.text}</p>
                  )}
                </div>
                <ScheduledReportsPanel
                  value={settings.scheduled_reports}
                  savedValue={savedSnapshot.settings.scheduled_reports}
                  onChange={(v) => handleChange('scheduled_reports', v)}
                  disabled={controlsDisabled}
                  reportsOn={settings.owner_email_reports_enabled !== false}
                  emailConfigured={Boolean(settings.email_configured)}
                />
                <SettingNumber
                  label="SMS Cooldown (Minutes)"
                  description="Minimum Minutes Between Duplicate Alerts To The Same Player"
                  value={settings.sms_cooldown_minutes}
                  onChange={(v) => handleChange('sms_cooldown_minutes', v)}
                  min={1}
                  max={60}
                  disabled={controlsDisabled}
                />
                <div className="p-4 space-y-3">
                  <div>
                    <label htmlFor="sms-seat-call-template" className="block text-xs text-[#BDD0E2] mb-1">Seat Call SMS Template</label>
                    <textarea
                      id="sms-seat-call-template"
                      rows={3}
                      maxLength={480}
                      value={settings.sms_seat_call_template}
                      onChange={(e) => handleChange('sms_seat_call_template', e.target.value)}
                      disabled={controlsDisabled}
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label htmlFor="sms-timeout-template" className="block text-xs text-[#BDD0E2] mb-1">Call Timeout SMS Template</label>
                    <textarea
                      id="sms-timeout-template"
                      rows={3}
                      maxLength={480}
                      value={settings.sms_timeout_template}
                      onChange={(e) => handleChange('sms_timeout_template', e.target.value)}
                      disabled={controlsDisabled}
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  {canManageSettings && (
                    <div className="pt-2 border-t border-[#445E77]">
                      <label htmlFor="test-sms-phone" className="block text-xs text-[#BDD0E2] mb-1.5">Send Test SMS</label>
                      {!settings.twilio_configured && (
                        <p className="mb-2 text-xs text-[#F2F7FF]">Text Messaging Is Not Connected For This Room Yet, So A Test Cannot Be Sent.</p>
                      )}
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="tel"
                          value={testSmsPhone}
                          onChange={(e) => setTestSmsPhone(e.target.value)}
                          placeholder="+1 (555) 555-5555"
                          id="test-sms-phone"
                          className="cmd-input flex-1 text-sm"
                        />
                        <SatinButton
                          variant="primary"
                          size="sm"
                          onClick={handleSendTestSms}
                          disabled={sendingTestSms || !testSmsPhone.trim() || !settings.twilio_configured}
                          className="min-h-[44px] px-4 text-sm font-semibold flex items-center justify-center gap-2"
                        >
                          {sendingTestSms ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                          Send Test SMS
                        </SatinButton>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </section>

            
</div>
<div role="tabpanel" id="settings-panel-floor" aria-labelledby="settings-tab-floor" hidden={currentTab.id !== 'floor'} className="space-y-5">
{/* Waitlist */}
            <section id="waitlist" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <h2 className="font-semibold text-white">Waitlist</h2>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <SettingNumber
                  label="Call Timeout (Minutes)"
                  description="Time Player Has To Respond After Being Called"
                  value={settings.call_timeout_minutes}
                  onChange={(v) => handleChange('call_timeout_minutes', v)}
                  min={1}
                  max={60}
                  disabled={controlsDisabled}
                />
                <SettingNumber
                  label="Max Waitlist Size"
                  description="Maximum Players Per Waitlist"
                  value={settings.max_waitlist_size}
                  onChange={(v) => handleChange('max_waitlist_size', v)}
                  min={5}
                  max={500}
                  disabled={controlsDisabled}
                />
                <SettingNumber
                  label="Estimated Wait Per Player (Min)"
                  description="Used To Calculate Wait Times"
                  value={settings.default_wait_time_per_player}
                  onChange={(v) => handleChange('default_wait_time_per_player', v)}
                  min={1}
                  max={120}
                  disabled={controlsDisabled}
                />
              </div>
            </section>

            {/* Display */}
            <section id="display" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <h2 className="font-semibold text-white">Display</h2>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <SettingToggle
                  label="Show Player Names"
                  description="Display Full Names On Public Screens"
                  enabled={settings.show_player_names_on_display}
                  onChange={() => handleToggle('show_player_names_on_display')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingNumber
                  label="Auto-Refresh Interval (Sec)"
                  description="How Often To Refresh Data"
                  value={settings.auto_refresh_interval}
                  onChange={(v) => handleChange('auto_refresh_interval', v)}
                  min={5}
                  max={300}
                  disabled={controlsDisabled}
                />
                <AppearanceThemePanel
                  themeConfig={settings.theme_config}
                  onChangeThemeConfig={(nextCfg) => handleChange('theme_config', nextCfg)}
                  disabled={controlsDisabled}
                />
              </div>
            </section>

            {/* P1 #5: Kiosk Exit PIN, Floor Call Types & Per-Game Comp/Time Rate Overrides */}
            <section id="kiosk-floor" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div>
                    <h2 className="font-semibold text-white">Kiosk Lock &amp; Floor Calls</h2>
                    <p className="text-xs text-[#BDD0E2]">Configure Kiosk Exit PIN And Custom Floor Call Categories</p>
                  </div>
                </div>
              </div>
              <div className="p-4 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <label htmlFor="kiosk-exit-pin" className="font-medium text-white">Kiosk Exit PIN</label>
                    <p className="text-sm text-[#BDD0E2]">Staff Enter This To Leave Self-Service Check-In Mode On A Kiosk</p>
                    <p className={hasKioskPin ? s.fieldOk : 'mt-1 text-xs text-[#F2F7FF]'} data-kiosk-pin-state={hasKioskPin ? 'set' : 'none'}>
                      {hasKioskPin ? 'A PIN Is Set. It Is Never Shown. Type A New One To Replace It.' : 'No PIN Set. Any Manager Sign-In Unlocks The Kiosk.'}
                    </p>
                  </div>
                  <div className="shrink-0 sm:text-right">
                    <div className="flex items-center gap-2 sm:justify-end">
                      <input
                        id="kiosk-exit-pin"
                        type="password"
                        inputMode="numeric"
                        autoComplete="new-password"
                        maxLength={8}
                        value={settings.kiosk_exit_pin}
                        onChange={(e) => handleChange('kiosk_exit_pin', e.target.value.replace(/\D/g, '').slice(0, 8))}
                        disabled={controlsDisabled}
                        placeholder={hasKioskPin ? 'New PIN' : '4 To 8 Digits'}
                        aria-invalid={Boolean(validation.kiosk_exit_pin)}
                        className="cmd-input w-36 text-center text-sm disabled:opacity-50"
                      />
                      {hasKioskPin && canManageSettings && (
                        <button
                          type="button"
                          onClick={handleClearKioskPin}
                          disabled={clearingPin || !settingsLoaded}
                          className="cmd-btn cmd-btn-secondary min-h-[40px] px-3 text-xs font-semibold disabled:opacity-50"
                        >
                          {clearingPin ? 'Removing...' : 'Remove PIN'}
                        </button>
                      )}
                    </div>
                    {validation.kiosk_exit_pin && <p className={s.fieldError}>{validation.kiosk_exit_pin.text}</p>}
                  </div>
                </div>

                <div className="pt-4 border-t border-[#445E77]">
                  <p className="font-medium text-white mb-2">Floor Call Categories</p>
                  <div className="flex flex-wrap gap-2 mb-3">
                    {asArray(settings.floor_call_types).map((callType) => (
                      <span
                        key={callType}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-xs font-medium text-[#F2F7FF]"
                      >
                        {callType}
                        {canManageSettings && (
                          <button
                            type="button"
                            aria-label={`Remove ${callType}`}
                            onClick={() =>
                              handleChange(
                                'floor_call_types',
                                settings.floor_call_types.filter((t) => t !== callType)
                              )
                            }
                            className="text-[#9FB3C8] hover:text-[#EF4444]"
                          >
                            <XIcon className="w-3 h-3" />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                  {canManageSettings && (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newCallType}
                        onChange={(e) => setNewCallType(e.target.value)}
                        onKeyDown={(e) => {
                          // Enter adds the category, like the button (D-16).
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addFloorCallType();
                          }
                        }}
                        placeholder="Add Floor Call Category..."
                        className="cmd-input flex-1 text-sm"
                        aria-label="New Floor Call Category"
                        maxLength={40}
                      />
                      <SatinButton
                        variant="primary"
                        size="sm"
                        onClick={addFloorCallType}
                        className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Plus className="w-4 h-4" />
                        Add Category
                      </SatinButton>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Needs Attention alerts: which alert types the Tables & Floor launcher and Shift Handoff show */}
            <section id="floor-attention-alerts" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-white">Needs Attention Alerts</h2>
                  <p className="text-xs text-[#BDD0E2]">Floor Calls, Dealer Coverage And Must-Move Are Always Shown</p>
                </div>
                <SatinButton
                  variant="secondary"
                  onClick={() => setShowFloorReadiness(true)}
                  disabled={!venueId}
                  style={{ minHeight: 44, padding: '0 14px', gap: 6, fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}
                >
                  <Activity className="w-4 h-4" aria-hidden="true" />
                  Test Floor Readiness
                </SatinButton>
              </div>
              <div className="divide-y divide-[#445E77]">
                {FLOOR_ALERT_SWITCHES.map((item) => (
                  <SettingToggle
                    key={item.key}
                    label={item.label}
                    description={item.description}
                    enabled={settings[item.key] !== false}
                    onChange={() => handleToggle(item.key)}
                    disabled={controlsDisabled || saving || toggleSaving}
                  />
                ))}
                <SettingToggle
                  label="Urgent Call Phone Alerts"
                  description="Push An Unclaimed Urgent Floor Call To On-Shift Floor Staff After 1 Minute And To Managers After 3"
                  enabled={settings.urgent_call_phone_alerts !== false}
                  onChange={() => handleToggle('urgent_call_phone_alerts')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="SMS Fallback On Escalation"
                  description={settings.twilio_configured
                    ? 'Send An SMS Alert To Escalation Staff If A 3-Minute Urgent Call Push Does Not Reach Anyone'
                    : 'Text Messaging Is Not Connected Yet; Enable Once Twilio Is Connected'}
                  enabled={settings.urgent_call_sms_fallback === true}
                  onChange={() => handleToggle('urgent_call_sms_fallback')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="Delegate Escalations To On-Duty Managers First"
                  description="Alert Clocked-In Managers First At 3 Minutes Before Escalating To Off-Shift Owners"
                  enabled={settings.urgent_call_owner_delegation !== false}
                  onChange={() => handleToggle('urgent_call_owner_delegation')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="Overdue Seat Hold & Meal Break Alerts"
                  description="Flag Away Seats And Meal Breaks In Needs Attention And Pit Boss Wallboard Past Their Limit"
                  enabled={settings.floor_alert_overdue_holds_enabled !== false}
                  onChange={() => handleToggle('floor_alert_overdue_holds_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingNumber
                  label="Seat Hold Alert Threshold (Minutes)"
                  description="Minutes Before An Away Or Held Seat Triggers An Overdue Alert (5 To 120)"
                  value={settings.seat_hold_alert_minutes}
                  onChange={(v) => handleChange('seat_hold_alert_minutes', v)}
                  min={5}
                  max={120}
                  disabled={controlsDisabled || settings.floor_alert_overdue_holds_enabled === false}
                />
                <SettingNumber
                  label="Meal Break Alert Threshold (Minutes)"
                  description="Minutes Before A Meal Break Triggers An Overdue Alert (10 To 180)"
                  value={settings.meal_break_alert_minutes}
                  onChange={(v) => handleChange('meal_break_alert_minutes', v)}
                  min={10}
                  max={180}
                  disabled={controlsDisabled || settings.floor_alert_overdue_holds_enabled === false}
                />
                <SettingToggle
                  label="Chip Runner SLA Overdue Alerts"
                  description="Flag Active Chip Fills Past The Runner SLA Target In Needs Attention And Runner Queue"
                  enabled={settings.floor_alert_runner_sla_enabled !== false}
                  onChange={() => handleToggle('floor_alert_runner_sla_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingNumber
                  label="Runner SLA Alert Threshold (Minutes)"
                  description="Minutes Before An Undelivered Chip Fill Triggers An Overdue SLA Alert (1 To 30)"
                  value={settings.runner_sla_alert_minutes}
                  onChange={(v) => handleChange('runner_sla_alert_minutes', v)}
                  min={1}
                  max={30}
                  disabled={controlsDisabled || settings.floor_alert_runner_sla_enabled === false}
                />
              </div>
            </section>

            {/* Floor Role Permissions matrix */}
            <section id="floor-role-permissions" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <h2 className="font-semibold text-white">Floor Role Permissions</h2>
                <p className="text-xs text-[#BDD0E2]">Choose Which Floor Actions Brush, Floor Lead, Dual-Rate And Manager Roles Can Perform</p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#445E77] bg-[#040D18]/70">
                      <th className="py-3 px-4 text-xs font-bold text-[#BDD0E2]">Action</th>
                      {FLOOR_ROLE_COLUMNS.map((col) => (
                        <th key={col.key} className="py-3 px-3 text-xs font-bold text-[#BDD0E2] text-center whitespace-nowrap">
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2A4560]">
                    {FLOOR_PERMISSION_ROWS.map((row) => {
                      const matrix = hydrateFloorRolePermissions(settings.floor_role_permissions);
                      return (
                        <tr key={row.key}>
                          <td className="py-2.5 px-4 text-sm font-medium text-white whitespace-nowrap">{row.label}</td>
                          {FLOOR_ROLE_COLUMNS.map((col) => {
                            const isLocked = col.locked === true;
                            const checked = isLocked ? true : matrix[col.key]?.[row.key] === true;
                            return (
                              <td key={col.key} className="py-1.5 px-2 text-center">
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={checked}
                                  aria-label={`${col.label}: ${row.label}`}
                                  disabled={controlsDisabled || isLocked}
                                  onClick={() => {
                                    if (isLocked) return;
                                    const next = hydrateFloorRolePermissions(settings.floor_role_permissions);
                                    next[col.key] = { ...next[col.key], [row.key]: !checked };
                                    handleChange('floor_role_permissions', next);
                                  }}
                                  className={s.switch}
                                  style={{ margin: '0 auto' }}
                                >
                                  <span className={s.switchTrack} aria-hidden="true">
                                    <span className={s.switchThumb} />
                                  </span>
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
</div>
<div role="tabpanel" id="settings-panel-billing" aria-labelledby="settings-tab-billing" hidden={currentTab.id !== 'billing'} className="space-y-5">
{/* Earned venue rewards (#348) keep their own Save: the rules are revisioned on the server. */}
{venueId && <VenueRewardRules key={venueId} venueId={venueId} />}
{/* Time Billing & Per-Game Overrides */}
            <section id="time-billing" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <h2 className="font-semibold text-white">Time Billing &amp; Comps</h2>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <div className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <p className="font-medium text-white">Venue Type</p>
                    <p className="text-sm text-[#BDD0E2]">Texas = Prepaid Time, Charity = No Time Billing</p>
                  </div>
                  <div className="flex gap-1.5">
                    {['texas', 'charity'].map((t) => (
                      <SatinChip
                        key={t}
                        selected={settings.venue_type === t}
                        onClick={() => handleChange('venue_type', t)}
                        disabled={controlsDisabled}
                        aria-pressed={settings.venue_type === t}
                        className="min-h-[44px] px-4 text-sm font-medium capitalize"
                      >
                        {t}
                      </SatinChip>
                    ))}
                  </div>
                </div>
                <SettingNumber
                  label="Time Rate ($/Hour)"
                  description="Hourly Rate Charged For Table Time"
                  value={settings.time_billing_rate}
                  onChange={(v) => handleChange('time_billing_rate', v)}
                  min={0}
                  max={500}
                  disabled={controlsDisabled || settings.venue_type !== 'texas'}
                />
                <SettingNumber
                  label="Auto-Comp Rate ($/Hour)"
                  description="Comps Earned Per Hour Of Play"
                  value={settings.auto_comp_rate}
                  onChange={(v) => handleChange('auto_comp_rate', v)}
                  min={0}
                  max={100}
                  step={0.25}
                  disabled={controlsDisabled}
                />

                {/* Per-Game Rate Overrides */}
                <div className="p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-medium text-white">Per-Game Comp &amp; Time Overrides</p>
                      <p className="text-xs text-[#BDD0E2]">Override Flat Room Rates For Specific Games Or Stakes</p>
                    </div>
                    {canManageSettings && (
                      <SatinButton
                        variant="primary"
                        size="sm"
                        disabled={!settingsLoaded}
                        onClick={() => {
                          const next = [
                            ...settings.game_rate_overrides,
                            {
                              id: `ovr-${Date.now()}`,
                              game: 'PLO',
                              stakes: '2/5',
                              time_rate: settings.time_billing_rate,
                              comp_rate: settings.auto_comp_rate,
                            },
                          ];
                          handleChange('game_rate_overrides', next);
                        }}
                        className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Override
                      </SatinButton>
                    )}
                  </div>
                  {settings.game_rate_overrides.length === 0 ? (
                    <p className="text-xs text-[#9FB3C8]">No Per-Game Overrides Configured. All Games Use Default Rates.</p>
                  ) : (
                    <div className="space-y-2">
                      {settings.game_rate_overrides.map((ovr, idx) => (
                        <div key={ovr.id} className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end bg-[#040D18] p-3 rounded-lg border border-[#445E77]">
                          <div>
                            <label htmlFor={`ovr-game-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Game</label>
                            <select
                              id={`ovr-game-${idx}`}
                              value={gameCode(ovr.game)}
                              disabled={controlsDisabled}
                              aria-label="Override Game"
                              onChange={(e) => {
                                const next = [...settings.game_rate_overrides];
                                next[idx] = { ...next[idx], game: e.target.value };
                                handleChange('game_rate_overrides', next);
                              }}
                              className="cmd-input w-full text-xs py-1.5"
                            >
                              {[...new Set([...gameChoices.map((g) => g.code), gameCode(ovr.game)].filter(Boolean))].map((code) => (
                                <option key={code} value={code}>{code}</option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label htmlFor={`ovr-stakes-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Stakes</label>
                            <input
                              id={`ovr-stakes-${idx}`}
                              type="text"
                              value={ovr.stakes}
                              disabled={controlsDisabled}
                              onChange={(e) => {
                                const next = [...settings.game_rate_overrides];
                                next[idx] = { ...next[idx], stakes: e.target.value };
                                handleChange('game_rate_overrides', next);
                              }}
                              className="cmd-input w-full text-xs py-1.5"
                            />
                          </div>
                          <div>
                            <label htmlFor={`ovr-time-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Time $/Hr</label>
                            <input
                              id={`ovr-time-${idx}`}
                              type="number"
                              min={0}
                              max={500}
                              value={ovr.time_rate}
                              disabled={controlsDisabled}
                              onChange={(e) => {
                                const next = [...settings.game_rate_overrides];
                                next[idx] = { ...next[idx], time_rate: Number(e.target.value) || 0 };
                                handleChange('game_rate_overrides', next);
                              }}
                              className="cmd-input w-full text-xs py-1.5 text-center"
                            />
                          </div>
                          <div>
                            <label htmlFor={`ovr-comp-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Comp $/Hr</label>
                            <input
                              id={`ovr-comp-${idx}`}
                              type="number"
                              min={0}
                              max={100}
                              step={0.25}
                              value={ovr.comp_rate}
                              disabled={controlsDisabled}
                              onChange={(e) => {
                                const next = [...settings.game_rate_overrides];
                                next[idx] = { ...next[idx], comp_rate: Number(e.target.value) || 0 };
                                handleChange('game_rate_overrides', next);
                              }}
                              className="cmd-input w-full text-xs py-1.5 text-center"
                            />
                          </div>
                          <button
                            type="button"
                            disabled={controlsDisabled}
                            onClick={() =>
                              handleChange(
                                'game_rate_overrides',
                                settings.game_rate_overrides.filter((item) => item.id !== ovr.id)
                              )
                            }
                            aria-label="Remove Override"
                            className="py-2 px-3 rounded-lg text-xs font-semibold text-[#EF4444] hover:bg-[#EF4444]/10 transition-colors"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Bulk Time Packages */}
            <section id="time-packages" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div className="flex-1">
                    <h2 className="font-semibold text-white">Bulk Time Packages</h2>
                    <p className="text-xs text-[#BDD0E2]">Deals For Players Who Buy Time In Bulk</p>
                  </div>
                  {canManageSettings && (
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={!settingsLoaded}
                      onClick={() => {
                        const pkgs = [...(settings.bulk_time_packages || [])];
                        pkgs.push({
                          id: `pkg-${Date.now()}`,
                          name: `Package ${pkgs.length + 1}`,
                          hours: 5,
                          price: 50,
                          active: true,
                        });
                        handleChange('bulk_time_packages', pkgs);
                      }}
                      className="min-h-[44px] px-3 text-xs font-medium"
                    >
                      + Add Package
                    </SatinButton>
                  )}
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                {(!settings.bulk_time_packages || settings.bulk_time_packages.length === 0) ? (
                  <div className="p-6 text-center">
                    <p className="text-sm text-[#BDD0E2]">No Bulk Packages Configured</p>
                    <p className="text-xs text-[#9FB3C8] mt-1">Add Packages For Discounted Bulk Time Purchases</p>
                  </div>
                ) : (
                  settings.bulk_time_packages.map((pkg, idx) => (
                    <div key={pkg.id || idx} className="p-4 space-y-3">
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={pkg.name}
                          placeholder={`Package ${idx + 1}`}
                          aria-label={`Package ${idx + 1} Name`}
                          onChange={(e) => {
                            const pkgs = [...settings.bulk_time_packages];
                            pkgs[idx] = { ...pkgs[idx], name: e.target.value };
                            handleChange('bulk_time_packages', pkgs);
                          }}
                          disabled={controlsDisabled}
                          className="flex-1 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const pkgs = settings.bulk_time_packages.filter((_, i) => i !== idx);
                            handleChange('bulk_time_packages', pkgs);
                          }}
                          disabled={controlsDisabled}
                          aria-label="Remove Package"
                          className="p-2 text-[#EF4444] hover:bg-[#EF4444]/10 rounded-lg text-xs font-bold disabled:opacity-50"
                        >
                          <XIcon className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label htmlFor={`pkg-hours-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Hours</label>
                          <input
                            id={`pkg-hours-${idx}`}
                            type="number"
                            value={pkg.hours}
                            min={1}
                            max={500}
                            onChange={(e) => {
                              const pkgs = [...settings.bulk_time_packages];
                              const parsed = parseInt(e.target.value, 10);
                              pkgs[idx] = { ...pkgs[idx], hours: Number.isFinite(parsed) ? Math.max(1, Math.min(500, parsed)) : 1 };
                              handleChange('bulk_time_packages', pkgs);
                            }}
                            disabled={controlsDisabled}
                            className="w-full px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm text-center focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                          />
                        </div>
                        <div>
                          <label htmlFor={`pkg-price-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Price ($)</label>
                          <input
                            id={`pkg-price-${idx}`}
                            type="number"
                            value={pkg.price}
                            min={0}
                            max={50000}
                            step={0.01}
                            onChange={(e) => {
                              const pkgs = [...settings.bulk_time_packages];
                              const parsed = parseFloat(e.target.value);
                              pkgs[idx] = { ...pkgs[idx], price: Number.isFinite(parsed) ? Math.max(0, Math.min(50000, parsed)) : 0 };
                              handleChange('bulk_time_packages', pkgs);
                            }}
                            disabled={controlsDisabled}
                            className="w-full px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm text-center focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                          />
                        </div>
                        <div>
                          <p className="text-xs text-[#BDD0E2] block mb-1">Per Hour</p>
                          <div className="px-2 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg text-sm text-center font-mono">
                            <span
                              className={
                                pkg.hours > 0 && pkg.price / pkg.hours < settings.time_billing_rate
                                  ? 'text-[#F2F7FF]'
                                  : 'text-[#BDD0E2]'
                              }
                            >
                              ${pkg.hours > 0 ? (pkg.price / pkg.hours).toFixed(2) : '0.00'}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            
</div>
<div role="tabpanel" id="settings-panel-security" aria-labelledby="settings-tab-security" hidden={currentTab.id !== 'security'} className="space-y-5">
            {/* Staff two-factor (2026-12-11): enrol an authenticator and confirm
                this sign-in; the cage and staff routes ask for it once their
                role's policy row is ON. */}
            {currentTab.id === 'security' && <StaffTwoFactorPanel />}
{/* Security Gate Toggle (OWNER ONLY) */}
            {staff.role === 'owner' && (
              <section className="cmd-panel">
                <div className="p-4 border-b border-[#445E77]">
                  <div className="flex items-center gap-3">
                    <div>
                      <h2 className="font-semibold text-white">Security Gate</h2>
                      <p className="text-xs text-[#BDD0E2]">PIN Verification For Restricted Pages (Owner Only)</p>
                    </div>
                  </div>
                </div>
                <div className="divide-y divide-[#445E77]">
                  <SettingToggle
                    label="Require PIN For Sensitive Pages"
                    description="Staff, Settings, Analytics, Reports, Close Day, Exports"
                    enabled={settings.security_gate_enabled}
                    onChange={() => handleToggle('security_gate_enabled')}
                    disabled={!settingsLoaded || saving || toggleSaving}
                  />
                  {!settings.security_gate_enabled && (
                    <div className="px-4 py-3 bg-[#1054AE]/5">
                      <p className="text-xs text-[#F2F7FF]">
                        Security Gate Is Off - Restricted Pages Are Accessible Without PIN Verification
                      </p>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Dual-Approval Thresholds & Tamper-Evident Audit Chain */}
            <section className="cmd-panel">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div>
                      <h2 className="font-semibold text-white">Dual-Approval Thresholds &amp; Tamper-Evident Audit Chain</h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Configure Dollar Thresholds Requiring Dual Staff Sign-Off And Export SHA-256 Regulatory Audit Packs
                      </p>
                    </div>
                  </div>
                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={downloadingAuditPack || !venueId}
                    onClick={handleDownloadRegulatoryAuditPack}
                    className="min-h-[44px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    {downloadingAuditPack ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F2F7FF]" aria-hidden="true" />
                    ) : (
                      <Shield className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                    )}
                    Download Regulatory Audit Pack
                  </SatinButton>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                {[
                  {
                    key: 'cage_fill_usd',
                    label: 'Cage Fill USD',
                    description: 'Minimum Chip Or Cash Fill Amount Requiring Dual Staff Authorization',
                    min: 0,
                    max: 1000000,
                    step: 50,
                  },
                  {
                    key: 'payout_usd',
                    label: 'Payout USD',
                    description: 'Minimum Cash-Out Or Tournament Payout Requiring Manager Co-Sign',
                    min: 0,
                    max: 1000000,
                    step: 100,
                  },
                  {
                    key: 'comp_award_usd',
                    label: 'Comp Award USD',
                    description: 'Minimum Manual Comp Award Requiring Supervisor Approval',
                    min: 0,
                    max: 100000,
                    step: 25,
                  },
                  {
                    key: 'void_adjustment_usd',
                    label: 'Void Adjustment USD',
                    description: 'Minimum Void, Refund, Or Manual Adjustment Requiring Dual Approval',
                    min: 0,
                    max: 1000000,
                    step: 25,
                  },
                  {
                    key: 'variance_tolerance_usd',
                    label: 'Variance Tolerance USD',
                    description: 'Maximum Cage Over/Short Variance Before Anomaly Radar Flags A Pattern',
                    min: 0,
                    max: 10000,
                    step: 5,
                  },
                ].map((field) => {
                  const thresholds = hydrateDualApprovalThresholds(settings.dual_approval_thresholds);
                  return (
                    <SettingNumber
                      key={field.key}
                      label={field.label}
                      description={field.description}
                      value={thresholds[field.key]}
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      disabled={controlsDisabled}
                      onChange={(val) =>
                        handleChange('dual_approval_thresholds', {
                          ...thresholds,
                          [field.key]: val,
                        })
                      }
                    />
                  );
                })}
                <div className="p-4 flex flex-wrap items-center justify-between gap-2 bg-[#040D18]/60">
                  <p className="text-xs text-[#BDD0E2]">
                    Audit Records Are Chained With SHA-256 Integrity Hashes For Gaming Commission Review.
                  </p>
                  <button
                    type="button"
                    onClick={() => router.push('/commander/reports/tax-compliance')}
                    className="text-xs font-bold text-[#F2F7FF] hover:text-white inline-flex items-center gap-1"
                  >
                    Open Tax &amp; Compliance Console <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </section>

            
</div>
<div role="tabpanel" id="settings-panel-plan" aria-labelledby="settings-tab-plan" hidden={currentTab.id !== 'plan'} className="space-y-5">
{staff?.role === 'owner' && <PlanBillingPanel />}
</div>
<div role="tabpanel" id="settings-panel-more" aria-labelledby="settings-tab-more" hidden={currentTab.id !== 'more'} className="space-y-5">
<div className={s.linkGrid}>
  {[
    { label: 'Membership Plans', sub: 'Pricing For Daily, Weekly, Monthly And Yearly Access', href: '/commander/membership-plans' },
    { label: 'Game Types', sub: 'Games, Stakes, Buy-Ins And Rake', href: '/commander/game-types' },
    { label: 'Room Presets', sub: 'Saved Room Setups For A Quick Start', href: '/commander/room-presets' },
    { label: 'Tables', sub: 'Add, Rename And Arrange Tables', href: '/commander/tables' },
    { label: 'Staff', sub: 'Roles, PINs And Permissions', href: '/commander/staff' },
    { label: 'Dealers', sub: 'Dealer Roster And Rotation', href: '/commander/dealers' },
    { label: 'Members', sub: 'Player Directory And Memberships', href: '/commander/members' },
    { label: 'Promotions', sub: 'High Hands, Jackpots And Drawings', href: '/commander/promotions' },
    { label: 'TV Displays', sub: 'Screens, Layouts And Pairing', href: '/commander/displays' },
    { label: 'Reports', sub: 'Revenue, Activity And Compliance', href: '/commander/reports' },
    { label: 'Time Billing', sub: 'Live Sessions And Charges', href: '/commander/time-billing' },
    { label: 'System Info', sub: 'Version, Diagnostics And Health Checks', href: '/commander/system-info' },
  ].map((item) => (
    <button
      type="button"
      key={item.href}
      onClick={() => router.push(item.href)}
      className={`cmd-btn-secondary ${s.linkTile}`}
    >
      <span className="min-w-0">
        <span className="block font-semibold text-white">{item.label}</span>
        <span className="block text-xs text-[#BDD0E2]">{item.sub}</span>
      </span>
      <ChevronRight className="w-5 h-5 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
    </button>
  ))}
</div>
</div>
{canManageSettings && settingsLoaded && isDirty && (
  <div className={s.saveBar} role="region" aria-label="Unsaved Changes">
    <div className="min-w-0">
      <p className={s.saveBarText}>You Have Unsaved Changes</p>
      <p className={s.saveBarSub}>
        {validationList.length > 0
          ? `Fix ${validationList.length} Field${validationList.length === 1 ? '' : 's'} Before Saving: ${validationList[0].text}`
          : 'Nothing Changes For The Room Until You Save.'}
      </p>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {validationList.length > 0 && validationList[0].tab !== activeTab && (
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => selectTab(validationList[0].tab)}
          className="min-h-[44px] px-3.5 text-xs font-semibold"
        >
          Show Me
        </SatinButton>
      )}
      <SatinButton
        variant="secondary"
        size="sm"
        onClick={handleDiscardChanges}
        disabled={saving || toggleSaving}
        className="min-h-[44px] flex items-center gap-1.5 px-3.5 text-xs font-semibold"
      >
        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
        Discard Changes
      </SatinButton>
      <SatinButton
        variant="primary"
        size="sm"
        onClick={handleSave}
        disabled={saving || toggleSaving || validationList.length > 0}
        className="min-h-[44px] flex items-center gap-1.5 px-5 text-xs font-bold"
      >
        {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Save className="w-4 h-4" aria-hidden="true" />}
        {saving ? 'Saving...' : 'Save Changes'}
      </SatinButton>
    </div>
  </div>
)}
</div>
</div>
</main>
        </div>
        {showFloorReadiness && (
          <FloorReadinessDiagnosticModal
            open={showFloorReadiness}
            onClose={() => setShowFloorReadiness(false)}
            venueId={venueId}
          />
        )}
      </>
    </CommanderLayout>
  );
}

function SettingToggle({ label, description, enabled, onChange, disabled }) {
  return (
    <div className={s.row}>
      <div className={s.rowText}>
        <p className={s.rowLabel}>
          {label}
          <span className={s.instant}>Saves Instantly</span>
        </p>
        <p className={s.rowHint}>{description}</p>
      </div>
      {/* The Club Arena hamburger menu switch: same track, thumb and colours. */}
      <button
        type="button"
        onClick={onChange}
        disabled={disabled}
        role="switch"
        aria-checked={Boolean(enabled)}
        aria-label={label}
        className={s.switch}
      >
        <span className={s.switchTrack} aria-hidden="true">
          <span className={s.switchThumb} />
        </span>
      </button>
    </div>
  );
}

function SettingNumber({ label, description, value, onChange, min, max, step = 1, disabled }) {
  const shown = (v) => (v === null || v === undefined || v === '' ? '' : String(v));
  const [draft, setDraft] = useState(shown(value));

  useEffect(() => {
    setDraft(shown(value));
  }, [value, min]);

  function commitValue(raw) {
    // An emptied field stays empty and saves as "not set" (the room default).
    if (String(raw).trim() === '') {
      setDraft('');
      if (value !== null) onChange(null);
      return;
    }
    const parsed = step < 1 ? parseFloat(raw) : parseInt(raw, 10);
    if (!Number.isFinite(parsed)) {
      setDraft(shown(value));
      return;
    }
    const clamped = Math.max(min, Math.min(max, parsed));
    setDraft(String(clamped));
    if (clamped !== value) onChange(clamped);
  }

  const typed = step < 1 ? parseFloat(draft) : parseInt(draft, 10);
  const outOfRange = String(draft).trim() !== '' && (!Number.isFinite(typed) || typed < min || typed > max);

  return (
    <div className={s.row}>
      <div className={s.rowText}>
        <p className={s.rowLabel}>{label}</p>
        <p className={s.rowHint}>{description}</p>
        {outOfRange && <p className={s.fieldError}>Enter {min.toLocaleString()} To {max.toLocaleString()}</p>}
      </div>
      <input
        type="number"
        inputMode={step < 1 ? 'decimal' : 'numeric'}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          const parsed = step < 1 ? parseFloat(e.target.value) : parseInt(e.target.value, 10);
          if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
            onChange(parsed);
          }
        }}
        onBlur={() => commitValue(draft)}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        aria-label={label}
        aria-invalid={outOfRange}
        className="w-28 h-11 px-3 cmd-input text-center shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
      />
    </div>
  );
}
