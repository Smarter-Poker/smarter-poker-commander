/**
 * Commander Settings Page - Venue and staff settings
 * Wave 5E: P0 security/resilience fixes + Table Captain 1:1+ parity sections
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Bell, Clock, Users, Save, Loader2, ChevronRight, DollarSign, Package, Image as ImageIcon,
  Upload, X as XIcon, Shield, Building2, Globe, Send, KeyRound, Plus, RefreshCw, RotateCcw,
} from 'lucide-react';
import { getEffectivePermissions } from '@smarter-poker/commander-shared/lib/commander/roleAccess';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import LoadError from '../../src/components/commander/shared/LoadError';
import { broadcastChange, useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import PlanBillingPanel from '../../src/components/commander/settings/PlanBillingPanel';
import { apiData, apiFailed, apiError, asArray, isPlainObject } from '../../src/lib/commander/apiShape';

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

const DEFAULT_FLOOR_CALL_TYPES = ['Floor', 'Brush', 'Chip Runner', 'Security', 'Food & Drink', 'Cage'];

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

  // Test SMS state
  const [testSmsPhone, setTestSmsPhone] = useState('');
  const [sendingTestSms, setSendingTestSms] = useState(false);
  const [newCallType, setNewCallType] = useState('');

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
    };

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
      const json = await res.json().catch(() => null);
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

  async function handleSave() {
    if (!settingsLoaded || !canManageSettings || saving || toggleInFlight.current) return;
    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      if (settings.kiosk_exit_pin && !/^\d{4,8}$/.test(settings.kiosk_exit_pin)) {
        setError('Kiosk Exit PIN Must Be 4-8 Digits');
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
        game_rate_overrides: settings.game_rate_overrides,
        dual_approval_thresholds: hydrateDualApprovalThresholds(settings.dual_approval_thresholds),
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
      setSavedSnapshot({ settings, profile: venueProfile });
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
          <Loader2 className="w-8 h-8 animate-spin text-[#86DAFF]" />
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
          <main className="max-w-3xl mx-auto px-4 py-6 space-y-6">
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
              <div className="p-4 rounded-xl bg-[#0C55C0]/15 border border-[#38BDF8]/40 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm text-[#86DAFF]">
                  <RefreshCw className="w-4 h-4 shrink-0" />
                  <span>Settings Were Updated On Another Device.</span>
                </div>
                <button
                  type="button"
                  onClick={() => fetchSettings()}
                  className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-xs font-semibold transition-colors"
                >
                  Reload Latest
                </button>
              </div>
            )}

            {/* Floating Save Bar - only shows when dirty */}
            {canManageSettings && settingsLoaded && isDirty && (
              <div className="sticky top-14 z-40 rounded-xl p-3.5 px-5 bg-gradient-to-r from-[#0C55C0] to-[#1981EC] shadow-lg shadow-[#1981EC]/30 flex flex-wrap items-center justify-between gap-3">
                <p className="text-white text-sm font-semibold">You Have Unsaved Changes</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDiscardChanges}
                    disabled={saving || toggleSaving}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white border border-white/20 text-xs font-semibold transition-colors disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Discard Changes
                  </button>
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving || toggleSaving}
                    className="flex items-center gap-1.5 px-5 py-2 rounded-lg bg-white text-[#040D18] hover:bg-[#E0F2FE] text-xs font-bold transition-colors disabled:opacity-60"
                  >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {saving ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </div>
            )}

            {/* Alerts */}
            {success && (
              <div className="p-4 bg-[#5AA9FF]/10 border border-[#5AA9FF]/30 rounded-xl">
                <p className="text-sm text-[#5AA9FF] font-medium">{success}</p>
              </div>
            )}
            {error && (
              <div className="p-4 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl">
                <p className="text-sm text-[#FCA5A5]">{error}</p>
              </div>
            )}

            {!canManageSettings && (
              <div className="p-4 bg-[#22D3EE]/10 border border-[#22D3EE]/30 rounded-xl">
                <p className="text-sm text-[#22D3EE]">
                  You Do Not Have Permission To Modify Settings. Contact A Manager.
                </p>
              </div>
            )}

            <nav aria-label="Settings Sections" className="cmd-panel p-4">
              <h2 className="mb-2 font-semibold text-white">Jump To A Setting</h2>
              <div className="flex flex-wrap gap-2">
                <a className="inline-flex min-h-[44px] items-center rounded-lg border border-[#445E77] px-3 text-sm text-[#F2F7FF] hover:border-[#86DAFF]" href="#branding">Branding</a>
                <a className="inline-flex min-h-[44px] items-center rounded-lg border border-[#445E77] px-3 text-sm text-[#F2F7FF] hover:border-[#86DAFF]" href="#room-profile">Room Profile</a>
                <a className="inline-flex min-h-[44px] items-center rounded-lg border border-[#445E77] px-3 text-sm text-[#F2F7FF] hover:border-[#86DAFF]" href="#business-day">Business Day</a>
                <a className="inline-flex min-h-[44px] items-center rounded-lg border border-[#445E77] px-3 text-sm text-[#F2F7FF] hover:border-[#86DAFF]" href="#notifications">Notifications</a>
                <a className="inline-flex min-h-[44px] items-center rounded-lg border border-[#445E77] px-3 text-sm text-[#F2F7FF] hover:border-[#86DAFF]" href="#waitlist">Waitlist</a>
                <a className="inline-flex min-h-[44px] items-center rounded-lg border border-[#445E77] px-3 text-sm text-[#F2F7FF] hover:border-[#86DAFF]" href="#display">Display</a>
                <a className="inline-flex min-h-[44px] items-center rounded-lg border border-[#445E77] px-3 text-sm text-[#F2F7FF] hover:border-[#86DAFF]" href="#kiosk-floor">Kiosk &amp; Floor Calls</a>
                <a className="inline-flex min-h-[44px] items-center rounded-lg border border-[#445E77] px-3 text-sm text-[#F2F7FF] hover:border-[#86DAFF]" href="#time-billing">Time Billing</a>
                <a className="inline-flex min-h-[44px] items-center rounded-lg border border-[#445E77] px-3 text-sm text-[#F2F7FF] hover:border-[#86DAFF]" href="#time-packages">Time Packages</a>
              </div>
            </nav>

            {/* Security Gate Toggle (OWNER ONLY) */}
            {staff.role === 'owner' && (
              <section className="cmd-panel">
                <div className="p-4 border-b border-[#445E77]">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-[#EF4444]/10 rounded-lg flex items-center justify-center">
                      <Shield className="w-5 h-5 text-[#EF4444]" />
                    </div>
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
                    <div className="px-4 py-3 bg-[#22D3EE]/5">
                      <p className="text-xs text-[#22D3EE]">
                        Security Gate Is Off - Restricted Pages Are Accessible Without PIN Verification
                      </p>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Club Branding (Logo Upload) */}
            <section id="branding" className="cmd-panel scroll-mt-36">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-[#5AA9FF]/10 rounded-lg flex items-center justify-center">
                    <ImageIcon className="w-5 h-5 text-[#5AA9FF]" />
                  </div>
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
            <section id="room-profile" className="cmd-panel scroll-mt-36">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-lg flex items-center justify-center">
                    <Building2 className="w-5 h-5 text-[#86DAFF]" />
                  </div>
                  <div>
                    <h2 className="font-semibold text-white">Room Profile &amp; Operating Hours</h2>
                    <p className="text-xs text-[#BDD0E2]">Venue Details, Table Capacity, Game Defaults, And House Rules</p>
                  </div>
                </div>
              </div>
              <div className="p-4 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Room Name</label>
                    <input
                      type="text"
                      value={venueProfile.name}
                      onChange={(e) => handleProfileChange('name', e.target.value)}
                      disabled={controlsDisabled}
                      placeholder="Poker Room Name"
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Room Phone</label>
                    <input
                      type="tel"
                      value={venueProfile.phone}
                      onChange={(e) => handleProfileChange('phone', e.target.value)}
                      disabled={controlsDisabled}
                      placeholder="(555) 555-5555"
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Street Address</label>
                    <input
                      type="text"
                      value={venueProfile.address}
                      onChange={(e) => handleProfileChange('address', e.target.value)}
                      disabled={controlsDisabled}
                      placeholder="123 Main Street"
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Website</label>
                    <input
                      type="url"
                      value={venueProfile.website}
                      onChange={(e) => handleProfileChange('website', e.target.value)}
                      disabled={controlsDisabled}
                      placeholder="https://yourpokerroom.com"
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-[#BDD0E2] mb-1">Operating Hours</label>
                  <input
                    type="text"
                    value={venueProfile.hours}
                    onChange={(e) => handleProfileChange('hours', e.target.value)}
                    disabled={controlsDisabled}
                    placeholder="Daily 10:00 AM - 4:00 AM"
                    className="cmd-input w-full text-sm disabled:opacity-50"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#445E77]">
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Default Game Type</label>
                    <input
                      type="text"
                      value={settings.default_game_type ?? ''}
                      onChange={(e) => handleChange('default_game_type', e.target.value)}
                      disabled={controlsDisabled}
                      placeholder="NLH"
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Default Stakes</label>
                    <input
                      type="text"
                      value={settings.default_stakes ?? ''}
                      onChange={(e) => handleChange('default_stakes', e.target.value)}
                      disabled={controlsDisabled}
                      placeholder="1/3"
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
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
                  <label className="block text-xs text-[#BDD0E2] mb-1">House Rules Summary</label>
                  <textarea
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

            {/* P1 #2 & #3: Timezone, Business-Day Rollover & Hard-Stop Controls */}
            <section id="business-day" className="cmd-panel scroll-mt-36">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-[#22D3EE]/10 rounded-lg flex items-center justify-center">
                    <Globe className="w-5 h-5 text-[#22D3EE]" />
                  </div>
                  <div>
                    <h2 className="font-semibold text-white">Timezone, Business Day &amp; Hard-Stop</h2>
                    <p className="text-xs text-[#BDD0E2]">Control Overnight Reporting Cutoffs And Automated Room Hard-Stop</p>
                  </div>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="font-medium text-white">IANA Venue Timezone</p>
                    <p className="text-sm text-[#BDD0E2]">Used For Business Dates, Reports, And Close-Day Cutoffs</p>
                  </div>
                  <select
                    value={venueProfile.timezone}
                    onChange={(e) => handleProfileChange('timezone', e.target.value)}
                    disabled={controlsDisabled}
                    className="cmd-input text-sm sm:w-60 disabled:opacity-50"
                  >
                    {IANA_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>{tz}</option>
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
                    <p className="font-medium text-white">Hard-Stop Time</p>
                    <p className="text-sm text-[#BDD0E2]">Local Time When Overnight Hard-Stop Triggers</p>
                  </div>
                  <input
                    type="time"
                    value={settings.hard_stop_time}
                    onChange={(e) => handleChange('hard_stop_time', e.target.value)}
                    disabled={controlsDisabled || !settings.hard_stop_enabled}
                    className="cmd-input w-36 text-center text-sm disabled:opacity-50"
                  />
                </div>
              </div>
            </section>

            {/* Notifications & P1 #4: Twilio Diagnostics, Cooldown, Templates & Test SMS */}
            <section id="notifications" className="cmd-panel scroll-mt-36">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-lg flex items-center justify-center">
                      <Bell className="w-5 h-5 text-[#86DAFF]" />
                    </div>
                    <div>
                      <h2 className="font-semibold text-white">Notifications &amp; Twilio SMS</h2>
                      <p className="text-xs text-[#BDD0E2]">Seat Calls, Push Alerts, Cooldowns, And Message Templates</p>
                    </div>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${
                      settings.twilio_configured
                        ? 'bg-[#5AA9FF]/15 text-[#5AA9FF] border-[#5AA9FF]/30'
                        : 'bg-[#22D3EE]/10 text-[#22D3EE] border-[#22D3EE]/30'
                    }`}
                  >
                    {settings.twilio_configured ? 'Twilio Connected' : 'Twilio Unconfigured'}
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
                    className="cmd-input w-full text-sm disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={sendWeeklyReportNow}
                    disabled={controlsDisabled || weeklySending || !settings.email_configured}
                    className="cmd-btn cmd-btn-secondary mt-3 px-4 py-2 text-sm disabled:opacity-50"
                  >
                    {weeklySending ? 'Sending...' : "Send Last Week's Report Now"}
                  </button>
                  {weeklyResult && (
                    <p role="status" className={`mt-2 text-xs ${weeklyResult.ok ? 'text-[#86DAFF]' : 'text-[#F87171]'}`}>{weeklyResult.text}</p>
                  )}
                </div>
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
                    <label className="block text-xs text-[#BDD0E2] mb-1">Seat Call SMS Template</label>
                    <textarea
                      rows={2}
                      value={settings.sms_seat_call_template}
                      onChange={(e) => handleChange('sms_seat_call_template', e.target.value)}
                      disabled={controlsDisabled}
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Call Timeout SMS Template</label>
                    <textarea
                      rows={2}
                      value={settings.sms_timeout_template}
                      onChange={(e) => handleChange('sms_timeout_template', e.target.value)}
                      disabled={controlsDisabled}
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  {canManageSettings && (
                    <div className="pt-2 border-t border-[#445E77]">
                      <label className="block text-xs text-[#BDD0E2] mb-1.5">Send Test SMS</label>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="tel"
                          value={testSmsPhone}
                          onChange={(e) => setTestSmsPhone(e.target.value)}
                          placeholder="+1 (555) 555-5555"
                          className="cmd-input flex-1 text-sm"
                        />
                        <button
                          type="button"
                          onClick={handleSendTestSms}
                          disabled={sendingTestSms || !testSmsPhone.trim()}
                          className="px-4 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50 transition-colors"
                        >
                          {sendingTestSms ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                          Send Test SMS
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Waitlist */}
            <section id="waitlist" className="cmd-panel scroll-mt-36">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-[#22D3EE]/10 rounded-lg flex items-center justify-center">
                    <Clock className="w-5 h-5 text-[#22D3EE]" />
                  </div>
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
            <section id="display" className="cmd-panel scroll-mt-36">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-[#5AA9FF]/10 rounded-lg flex items-center justify-center">
                    <Users className="w-5 h-5 text-[#5AA9FF]" />
                  </div>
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
              </div>
            </section>

            {/* P1 #5: Kiosk Exit PIN, Floor Call Types & Per-Game Comp/Time Rate Overrides */}
            <section id="kiosk-floor" className="cmd-panel scroll-mt-36">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-lg flex items-center justify-center">
                    <KeyRound className="w-5 h-5 text-[#86DAFF]" />
                  </div>
                  <div>
                    <h2 className="font-semibold text-white">Kiosk Lock &amp; Floor Call Types</h2>
                    <p className="text-xs text-[#BDD0E2]">Configure Kiosk Exit PIN And Custom Floor Call Categories</p>
                  </div>
                </div>
              </div>
              <div className="p-4 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="font-medium text-white">Kiosk Exit PIN (4-8 Digits)</p>
                    <p className="text-sm text-[#BDD0E2]">Required To Unlock Self-Service Check-In Kiosks</p>
                  </div>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    value={settings.kiosk_exit_pin}
                    onChange={(e) => handleChange('kiosk_exit_pin', e.target.value.replace(/\D/g, '').slice(0, 8))}
                    disabled={controlsDisabled}
                    placeholder="4-8 Digits"
                    className="cmd-input w-40 text-center text-sm disabled:opacity-50"
                  />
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
                      <button
                        type="button"
                        onClick={addFloorCallType}
                        className="px-4 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Plus className="w-4 h-4" />
                        Add Category
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Time Billing & Per-Game Overrides */}
            <section id="time-billing" className="cmd-panel scroll-mt-36">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-lg flex items-center justify-center">
                    <DollarSign className="w-5 h-5 text-[#86DAFF]" />
                  </div>
                  <h2 className="font-semibold text-white">Time Billing &amp; Comps</h2>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <div className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <p className="font-medium text-white">Venue Type</p>
                    <p className="text-sm text-[#BDD0E2]">Texas = Prepaid Time, Charity = No Time Billing</p>
                  </div>
                  <div className="flex rounded-lg overflow-hidden border border-[#445E77]">
                    {['texas', 'charity'].map((t) => (
                      <button
                        type="button"
                        key={t}
                        onClick={() => handleChange('venue_type', t)}
                        disabled={controlsDisabled}
                        className={`px-4 py-2 text-sm font-medium capitalize ${
                          settings.venue_type === t ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
                        } disabled:opacity-50`}
                      >
                        {t}
                      </button>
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
                      <button
                        type="button"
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
                        className="px-3 py-1.5 rounded-lg bg-[#0C55C0] text-white text-xs font-semibold flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Override
                      </button>
                    )}
                  </div>
                  {settings.game_rate_overrides.length === 0 ? (
                    <p className="text-xs text-[#9FB3C8]">No Per-Game Overrides Configured. All Games Use Default Rates.</p>
                  ) : (
                    <div className="space-y-2">
                      {settings.game_rate_overrides.map((ovr, idx) => (
                        <div key={ovr.id} className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end bg-[#040D18] p-3 rounded-lg border border-[#445E77]">
                          <div>
                            <label className="text-xs text-[#BDD0E2] block mb-1">Game</label>
                            <input
                              type="text"
                              value={ovr.game}
                              disabled={controlsDisabled}
                              onChange={(e) => {
                                const next = [...settings.game_rate_overrides];
                                next[idx] = { ...next[idx], game: e.target.value };
                                handleChange('game_rate_overrides', next);
                              }}
                              className="cmd-input w-full text-xs py-1.5"
                            />
                          </div>
                          <div>
                            <label className="text-xs text-[#BDD0E2] block mb-1">Stakes</label>
                            <input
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
                            <label className="text-xs text-[#BDD0E2] block mb-1">Time $/Hr</label>
                            <input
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
                            <label className="text-xs text-[#BDD0E2] block mb-1">Comp $/Hr</label>
                            <input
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
            <section id="time-packages" className="cmd-panel scroll-mt-36">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-[#22D3EE]/10 rounded-lg flex items-center justify-center">
                    <Package className="w-5 h-5 text-[#22D3EE]" />
                  </div>
                  <div className="flex-1">
                    <h2 className="font-semibold text-white">Bulk Time Packages</h2>
                    <p className="text-xs text-[#BDD0E2]">Deals For Players Who Buy Time In Bulk</p>
                  </div>
                  {canManageSettings && (
                    <button
                      type="button"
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
                      className="px-3 py-1.5 rounded-lg bg-[#0C55C0] text-white text-xs font-medium disabled:opacity-50"
                    >
                      + Add Package
                    </button>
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
                          onChange={(e) => {
                            const pkgs = [...settings.bulk_time_packages];
                            pkgs[idx] = { ...pkgs[idx], name: e.target.value };
                            handleChange('bulk_time_packages', pkgs);
                          }}
                          disabled={controlsDisabled}
                          className="flex-1 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1981EC] disabled:opacity-50"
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
                          <label className="text-xs text-[#BDD0E2] block mb-1">Hours</label>
                          <input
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
                            className="w-full px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm text-center focus:outline-none focus:border-[#1981EC] disabled:opacity-50"
                          />
                        </div>
                        <div>
                          <label className="text-xs text-[#BDD0E2] block mb-1">Price ($)</label>
                          <input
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
                            className="w-full px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm text-center focus:outline-none focus:border-[#1981EC] disabled:opacity-50"
                          />
                        </div>
                        <div>
                          <label className="text-xs text-[#BDD0E2] block mb-1">Per Hour</label>
                          <div className="px-2 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg text-sm text-center font-mono">
                            <span
                              className={
                                pkg.hours > 0 && pkg.price / pkg.hours < settings.time_billing_rate
                                  ? 'text-[#5AA9FF]'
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

            {/* Dual-Approval Thresholds & Tamper-Evident Audit Chain */}
            <section className="cmd-panel">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-[#0C55C0]/20 rounded-lg flex items-center justify-center">
                      <Shield className="w-5 h-5 text-[#86DAFF]" aria-hidden="true" />
                    </div>
                    <div>
                      <h2 className="font-semibold text-white">Dual-Approval Thresholds &amp; Tamper-Evident Audit Chain</h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Configure Dollar Thresholds Requiring Dual Staff Sign-Off And Export SHA-256 Regulatory Audit Packs
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={downloadingAuditPack || !venueId}
                    onClick={handleDownloadRegulatoryAuditPack}
                    className="min-h-[38px] px-3.5 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#1981EC] text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
                  >
                    {downloadingAuditPack ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#86DAFF]" aria-hidden="true" />
                    ) : (
                      <Shield className="w-3.5 h-3.5 text-[#86DAFF]" aria-hidden="true" />
                    )}
                    Download Regulatory Audit Pack
                  </button>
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
                    className="text-xs font-bold text-[#86DAFF] hover:text-white inline-flex items-center gap-1"
                  >
                    Open Tax &amp; Compliance Console <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </section>

            {staff?.role === 'owner' && <PlanBillingPanel />}

            {/* Quick Navigation Links */}
            <section className="cmd-panel divide-y divide-[#445E77]">
              {[
                { label: 'Membership Plans', sub: 'Set Daily, Weekly, Monthly, And Yearly Pricing Per Tier', href: '/commander/membership-plans' },
                { label: 'Game Types', sub: 'Configure Games, Stakes, Buy-Ins, And Rake', href: '/commander/game-types' },
                { label: 'Room Presets', sub: 'Saved Room Configurations For Quick Setup', href: '/commander/room-presets' },
                { label: 'Manage Tables', href: '/commander/tables' },
                { label: 'Manage Staff', href: '/commander/staff' },
                { label: 'Manage Dealers', href: '/commander/dealers' },
                { label: 'Members', href: '/commander/members' },
                { label: 'Promotions', href: '/commander/promotions' },
                { label: 'TV Displays', href: '/commander/displays' },
                { label: 'Reports', href: '/commander/reports' },
                { label: 'Time Billing', href: '/commander/time-billing' },
                { label: 'System Information', sub: 'Version, Diagnostics, And Health Checks', href: '/commander/system-info' },
              ].map((item) => (
                <button
                  type="button"
                  key={item.href}
                  onClick={() => router.push(item.href)}
                  className="w-full p-4 flex items-center justify-between hover:bg-[#040D18] transition-colors text-left"
                >
                  <div>
                    <span className="font-medium text-white">{item.label}</span>
                    {item.sub && <p className="text-xs text-[#BDD0E2]">{item.sub}</p>}
                  </div>
                  <ChevronRight className="w-5 h-5 text-[#7F97B0]" />
                </button>
              ))}
            </section>
          </main>
        </div>
      </>
    </CommanderLayout>
  );
}

function SettingToggle({ label, description, enabled, onChange, disabled }) {
  return (
    <div className="p-4 flex items-center justify-between gap-4">
      <div>
        <p className="font-medium text-white">{label}</p>
        <p className="text-sm text-[#BDD0E2]">{description}</p>
      </div>
      <button
        type="button"
        onClick={onChange}
        disabled={disabled}
        role="switch"
        aria-checked={Boolean(enabled)}
        aria-label={label}
        className="min-h-[44px] shrink-0 px-1.5 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#86DAFF]"
      >
        <span
          aria-hidden="true"
          className={`relative flex h-7 w-12 items-center rounded-full border p-1 transition-colors ${enabled ? 'justify-end bg-[#0C55C0] border-[#86DAFF]/60' : 'justify-start bg-[#2A4560] border-[#5A7590]'}`}
        >
          <span className="h-5 w-5 rounded-full bg-white shadow" />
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

  return (
    <div className="p-4 flex items-center justify-between gap-4">
      <div>
        <p className="font-medium text-white">{label}</p>
        <p className="text-sm text-[#BDD0E2]">{description}</p>
      </div>
      <input
        type="number"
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
        className="w-24 h-10 px-3 cmd-input text-center disabled:opacity-50 disabled:cursor-not-allowed"
      />
    </div>
  );
}
