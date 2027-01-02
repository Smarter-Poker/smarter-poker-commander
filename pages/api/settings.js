/**
 * Venue Settings API
 * GET  /api/commander/settings - Get venue settings + room profile + Twilio status
 * PUT  /api/commander/settings - Update venue settings (security_gate_enabled is OWNER ONLY)
 * POST /api/commander/settings - Execute manager actions (e.g. action: 'test_sms')
 */
import { tabletBackground } from '../../src/lib/commander/tabletBackground';
import { validateVenueSettingsForJurisdiction } from '@smarter-poker/commander-shared/lib/commander/jurisdictionRules';
import { isTabletTheme, tabletTheme } from '../../src/lib/commander/tabletTheme';
import crypto from 'node:crypto';
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../src/lib/commander/auth';
import { mergeRolesError } from '../../src/lib/commander/waitlistMergeRoles';
import { guardStaffOrTvRead, invalidateDeviceRevocationCache } from '../../src/lib/commander/deviceCredential';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { normalizeSdColors, normalizeSdDeep, DESK_COLOR_KEYS } from '../../src/lib/commander/sdPalette';
import { isValidTimeZone } from '../../src/lib/commander/businessDate';
import { clearVenueTimeZoneCache, clearVenueRolloverCache } from '../../src/lib/commander/venueTimeZone';
import { normalizeDualApprovalThresholds } from '../../src/lib/commander/auditChain';
import { emailConfigured } from '../../src/lib/commander/emailSender';
import { isTwilioConfigured, sendSMS } from '../../src/lib/commander/twilio';
import { checkSmsDestination } from '../../src/lib/commander/smsSendGuard';
import { normalizeScheduledReports } from '../../src/lib/commander/scheduledReportsConfig';
import { logAction, AuditActions } from '../../src/lib/commander/audit';
import { hasRole, MANAGER_ROLES, WAITLIST_ROLES } from '../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../src/lib/commander/staffAudit';
import { normalizeGameRateOverrides, clearVenueSettingsCache } from '../../src/lib/commander/venueSettings';
import { markNoVenueChange } from '../../src/lib/commander/venuePush';
import {
  VENUE_PROFILE_SELECT as EDITABLE_PROFILE_SELECT,
  ALLOWED_VENUE_PROFILE_FIELDS,
  validateVenueProfileHours,
  normalizeVenueProfilePatch,
  formatVenueProfile,
} from '@smarter-poker/commander-shared/lib/commander/pokerVenuesSchema';
import { validateDeskStations, normalizeDeskStations } from '../../src/lib/commander/deskStationProfiles';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { DESK_CONFLICT_BODY, setDeskKey, patchDeskKeyIfUnchanged } from '../../src/lib/commander/deskCustomizationWrite';
import { mirrorVenueProfileToSocialPage } from '../../src/lib/commander/clubAccountLink';
import { hasPublicWaitlist } from '../../src/lib/commander/publicWaitlistAccess';
import { restrictSettingsRoomOpening } from '../../src/lib/commander/roomOpening';
import {
  HARD_STOP_CHARITY_ONLY_ERROR,
  maskHardStopFields,
  resolveVenueHardStopEligibility,
} from '../../src/lib/commander/hardStopAccess';
import {
  FLOOR_PERMISSION_KEYS as CANONICAL_FLOOR_PERMISSION_KEYS,
  DEFAULT_FLOOR_PERMISSIONS,
  sanitizeFloorRoleOverrides,
} from '../../src/lib/commander/floorPermissions';
import { normalizeVenueThemeConfig } from '@smarter-poker/commander-shared/lib/commander/themeMode';
import {
  validateIdSecurityConfig,
  normalizeIdSecurityConfig,
} from '../../src/lib/commander/idSecurityConfig';
import {
  normalizeVenuePosPrintSettings,
  validateVenuePosPrintSettings,
} from '../../src/lib/commander/posSettingsSchema';
import { sanitizePaSchedule } from '../../src/lib/commander/paScheduler';
import { isFeederOrder } from '../../src/lib/commander/feederOrder';
import {
  sanitizeClubCode,
  sanitizeTwilioPhoneNumber,
  sanitizeRequiredWaiverVersion,
  sanitizeClubBylawsText,
} from '../../src/lib/commander/waiverVersionGate';
import { isClubJaqkDemoStaff, isClubJaqkProtectedDemoMutation } from '../../src/lib/commander/clubJaqkDemo24x7';

export { ALLOWED_VENUE_PROFILE_FIELDS };
// The canonical venue type is read-only here. It controls the cashier's club
// capabilities; commander_venue_settings.venue_type is the legacy billing mode.
export const VENUE_PROFILE_SELECT = EDITABLE_PROFILE_SELECT + ', about, tagline, games_offered, stakes_cash, poker_tables, venue_type, is_active, is_suppressed, canonical_venue_id, commander_tier';

export function buildExtendedVenueProfilePatch(venueProfile) {
  const patch = normalizeVenueProfilePatch(venueProfile);
  if (!venueProfile || typeof venueProfile !== 'object') return patch;
  if (venueProfile.tagline !== undefined) {
    patch.tagline = typeof venueProfile.tagline === 'string' ? (venueProfile.tagline.trim().slice(0, 160) || null) : null;
  }
  if (venueProfile.about !== undefined) {
    patch.about = typeof venueProfile.about === 'string' ? (venueProfile.about.trim().slice(0, 2000) || null) : null;
  }
  if (venueProfile.poker_tables !== undefined) {
    const raw = venueProfile.poker_tables;
    if (raw === null || raw === '') {
      patch.poker_tables = null;
    } else {
      const parsed = parseInt(String(raw), 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 500) {
        patch.poker_tables = parsed;
      }
    }
  }
  for (const listField of ['games_offered', 'stakes_cash']) {
    if (venueProfile[listField] === undefined) continue;
    const raw = venueProfile[listField];
    if (Array.isArray(raw)) {
      patch[listField] = raw.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 30);
    } else if (typeof raw === 'string') {
      patch[listField] = raw.split(',').map((item) => item.trim()).filter(Boolean).slice(0, 30);
    } else if (raw === null) {
      patch[listField] = [];
    }
  }
  return patch;
}

function venueProfileForDesk(row, venueId) {
  const { is_active, is_suppressed, canonical_venue_id, commander_tier: _commanderTier, ...profile } = row || {};
  return {
    ...formatVenueProfile(row ? profile : null, venueId),
    // Only the listed room owns this public waiting list. A retired alias
    // must never direct a player to join using the old venue ID.
    public_waitlist_available: hasPublicWaitlist(row),
  };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('settings');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const ALLOWED_FIELDS = [
  'room_open',
  'default_game_type',
  'default_stakes',
  'max_tables',
  'default_seats_per_table',
  'time_billing_rate',
  'auto_comp_rate',
  'venue_type',
  'bulk_time_packages',
  'club_logo_url',
  'late_reg_levels',
  'default_starting_chips',
  'house_rules',
  'hard_stop_enabled',
  'hard_stop_time',
  'last_hard_stop_date',
  'auto_refresh_interval',
  'show_player_names_on_display',
  'sms_notifications_enabled',
  'push_notifications_enabled',
  'max_waitlist_size',
  'call_timeout_minutes',
  'default_wait_time_per_player',
  'desk_customization',
  'security_gate_enabled',
  'manual_time_manager_threshold_minutes',
  'club_code',
  'twilio_phone_number',
  'required_waiver_version',
  'club_bylaws_text',
  'jurisdiction_preset',
  'texas_compliance_mode',
  'charity_max_buyin',
  'rathole_hours',
  'rathole_lock_minutes',
  'third_man_walking_meal_minutes',
  'third_man_walking_limit_minutes',
  'audit_anchor_email',
  'nvr_camera_map',
];

const NUMERIC_BOUNDS = {
  max_tables: { min: 1, max: 250, integer: true },
  default_seats_per_table: { min: 2, max: 12, integer: true },
  time_billing_rate: { min: 0, max: 500, integer: false },
  auto_comp_rate: { min: 0, max: 100, integer: false },
  late_reg_levels: { min: 0, max: 30, integer: true },
  default_starting_chips: { min: 100, max: 10000000, integer: true },
  auto_refresh_interval: { min: 5, max: 300, integer: true },
  max_waitlist_size: { min: 5, max: 500, integer: true },
  call_timeout_minutes: { min: 1, max: 60, integer: true },
  default_wait_time_per_player: { min: 1, max: 120, integer: true },
  rathole_lock_minutes: { min: 0, max: 1440, integer: true },
  third_man_walking_meal_minutes: { min: 3, max: 180, integer: true },
  third_man_walking_limit_minutes: { min: 3, max: 180, integer: true },
};

const EXTENDED_CONFIG_KEYS = [
  'business_day_rollover_hour',
  'sms_cooldown_minutes',
  'sms_seat_call_template',
  'sms_timeout_template',
  'kiosk_exit_pin',
  'floor_call_types',
  'game_rate_overrides',
  'show_vibe_badges',
  'dual_custody_threshold',
  'dual_approval_thresholds',
  'player_boxes',
  'jackpot_pools',
  'eod_digest_recipients',
  'tv_takeover',
  'sponsor_slides',
  'owner_email_reports_enabled',
  'owner_report_emails',
  'scheduled_reports',
  // Needs Attention alert switches; a switch never saved is ON.
  'floor_alert_push_due',
  'floor_alert_tablets',
  'floor_alert_clocks',
  // Overdue seat-hold / meal-break & chip runner SLA alert switches + thresholds.
  'floor_alert_overdue_holds_enabled',
  'seat_hold_alert_minutes',
  'meal_break_alert_minutes',
  'floor_alert_runner_sla_enabled',
  'runner_sla_alert_minutes',
  // Urgent floor call phone alerts (src/lib/commander/floorCallAlerts.js); ON unless saved off.
  'urgent_call_phone_alerts',
  // Floor role permissions matrix (brush, floor, dualrate, manager)
  'floor_role_permissions',
  // Room appearance & Light/Dark/Auto theme defaults (desk_customization.tc_config.theme_config)
  'theme_config',
  // Member card printed sticker configuration (desk_customization.tc_config)
  'member_card_theme',
  'member_card_density',
  'member_card_default_copies',
  'member_card_auto_print_on_enroll',
  // Paid Membership Plans toggle (allows Home Game / Charity rooms to opt in or out)
  'paid_memberships_enabled',
  // Opt-in public Poker Near Me / Club Page listing for membership plans
  'publish_membership_plans',
  // Venue-level Casino POS & thermal printer profile defaults (desk_customization.tc_config)
  'pos_print_settings',
  // Venue-wide pre-recorded announcer voice & tournament auto-pause guardrails
  'default_announcer_voice',
  'auto_pause_rules',
  'custom_pa_clips',
  'voice_by_tournament_type',
  'voice_by_zone',
  'pa_chime_preset',
  'pa_eq_preset',
  'pa_schedule',
  'shot_clock_couple_pause',
  // Text a feeder player when a main seat opens for them (desk move alert); OFF unless saved on.
  'feeder_move_text_enabled',
  // High-value manual card-time addition threshold requiring Manager PIN
  'manual_time_manager_threshold_minutes',
];

const VALID_PA_CHIME_PRESETS = Object.freeze(['none', 'classic_chime', 'wsop_bell', 'soft_gong']);
const VALID_PA_EQ_PRESETS = Object.freeze(['standard', 'crowded_room', 'large_hall']);

const VALID_ANNOUNCER_VOICES = Object.freeze(['gideon', 'helena', 'fraser', 'mateo']);
const VALID_VOICE_TOURNAMENT_TYPES = Object.freeze([
  'main_event',
  'turbo',
  'bounty',
  'freeroll',
  'satellite',
  'high_roller',
]);
const CUSTOM_PA_CLIP_URL_RE = /^(?:https:\/\/[^\s"'<>]+|\/audio\/[A-Za-z0-9/_.-]+)\.(?:mp3|wav|ogg|m4a)$/i;

export function isValidCustomPaClipUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500 || trimmed.includes('..')) return false;
  return CUSTOM_PA_CLIP_URL_RE.test(trimmed);
}

export function normalizeAutoPauseRules(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const redrawList = [];
  if (Array.isArray(r.redraw_at_players)) {
    const seen = new Set();
    for (const item of r.redraw_at_players) {
      if (typeof item === 'boolean') continue;
      const n = Number(item);
      if (Number.isInteger(n) && n >= 2 && n <= 99 && !seen.has(n)) {
        seen.add(n);
        redrawList.push(n);
      }
      if (redrawList.length >= 6) break;
    }
  }
  redrawList.sort((a, b) => b - a);

  const rawPct = r.stop_at_players_pct;
  const pctNum = (rawPct !== undefined && rawPct !== null && rawPct !== '' && typeof rawPct !== 'boolean')
    ? Number(rawPct)
    : 0;
  const stopAtPlayersPct = (Number.isFinite(pctNum) && pctNum >= 1 && pctNum <= 50)
    ? Math.round(pctNum * 100) / 100
    : 0;

  const rawLvl = r.stop_at_level;
  const lvlNum = (rawLvl !== undefined && rawLvl !== null && rawLvl !== '' && typeof rawLvl !== 'boolean')
    ? Number(rawLvl)
    : 0;
  const stopAtLevel = (Number.isInteger(lvlNum) && lvlNum >= 1 && lvlNum <= 100)
    ? lvlNum
    : 0;

  return {
    on_final_table: r.on_final_table === true,
    on_final_level_end: r.on_final_level_end === true,
    on_emergency: r.on_emergency === true,
    on_late_reg_close: r.on_late_reg_close === true,
    on_bubble: r.on_bubble === true,
    redraw_at_players: redrawList,
    stop_at_players_pct: stopAtPlayersPct,
    stop_at_level: stopAtLevel,
  };
}

export function normalizeCustomPaClips(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seenIds = new Set();
  for (const clip of raw) {
    if (!clip || typeof clip !== 'object' || Array.isArray(clip)) continue;
    const id = String(clip.id || '').trim().slice(0, 64);
    const label = String(clip.label || '').trim().slice(0, 80);
    const url = String(clip.url || '').trim();
    if (!id || !label || !isValidCustomPaClipUrl(url) || seenIds.has(id)) continue;
    seenIds.add(id);
    out.push({ id, label, url });
    if (out.length >= 8) break;
  }
  return out;
}

export function normalizeVoiceByTournamentType(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, val] of Object.entries(raw)) {
    const cleanKey = String(k || '').trim().toLowerCase();
    if (!VALID_VOICE_TOURNAMENT_TYPES.includes(cleanKey)) continue;
    if (val === null || val === undefined || val === '') continue;
    const cleanVoice = String(val).trim().toLowerCase();
    if (VALID_ANNOUNCER_VOICES.includes(cleanVoice)) {
      out[cleanKey] = cleanVoice;
    }
  }
  return out;
}

export function normalizeVoiceByZone(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [zoneName, val] of Object.entries(raw).slice(0, 32)) {
    const cleanZone = String(zoneName || '').trim().slice(0, 60);
    if (!cleanZone || val === null || val === undefined || val === '') continue;
    const cleanVoice = String(val).trim().toLowerCase();
    if (VALID_ANNOUNCER_VOICES.includes(cleanVoice)) {
      out[cleanZone] = cleanVoice;
    }
  }
  return out;
}

const FLOOR_ALERT_KEYS = new Set([
  'floor_alert_push_due',
  'floor_alert_tablets',
  'floor_alert_clocks',
  'floor_alert_overdue_holds_enabled',
  'floor_alert_runner_sla_enabled',
  'urgent_call_phone_alerts',
]);

const FLOOR_ALERT_MINUTE_BOUNDS = {
  seat_hold_alert_minutes: { min: 5, max: 120, fallback: 15, label: 'Seat Hold Alert Minutes' },
  meal_break_alert_minutes: { min: 10, max: 180, fallback: 45, label: 'Meal Break Alert Minutes' },
  runner_sla_alert_minutes: { min: 1, max: 30, fallback: 5, label: 'Runner SLA Alert Minutes' },
};

export const FLOOR_PERMISSION_ROLES = Object.freeze(['brush', 'floor', 'dualrate', 'manager']);
export const FLOOR_PERMISSION_KEYS = CANONICAL_FLOOR_PERMISSION_KEYS;

export const DEFAULT_FLOOR_ROLE_PERMISSIONS = Object.freeze({
  brush: DEFAULT_FLOOR_PERMISSIONS.brush,
  floor: DEFAULT_FLOOR_PERMISSIONS.floor,
  dualrate: DEFAULT_FLOOR_PERMISSIONS.dualrate,
  manager: DEFAULT_FLOOR_PERMISSIONS.manager,
});

const HH_MM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const STAFF_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function validateTabletOps(raw) {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'Tablet Operations Settings Must Be An Object';
  }
  const boolFields = [
    ['auto_print_seat_ticket', 'Auto-Print Seat Ticket'],
    ['floor_alert_unverified_seats', 'Unverified Tournament Seat Alerts'],
  ];
  for (const [field, label] of boolFields) {
    if (raw[field] !== undefined && typeof raw[field] !== 'boolean') {
      return `${label} Must Be True Or False`;
    }
  }
  const intBounds = [
    ['unverified_alert_minutes', 3, 60, 'Unverified Alert Minutes'],
    ['idle_tablet_dim_minutes', 5, 120, 'Idle Tablet Dim Minutes'],
  ];
  for (const [field, min, max, label] of intBounds) {
    if (raw[field] !== undefined) {
      const val = raw[field];
      const n = Number(val);
      if (!['number', 'string'].includes(typeof val) || !Number.isInteger(n) || n < min || n > max) {
        return `${label} Must Be An Integer Between ${min} And ${max}`;
      }
    }
  }
  if (raw.table_background !== undefined && tabletBackground(raw.table_background) !== raw.table_background) {
    return 'Invalid Table Background';
  }
  if (raw.table_theme !== undefined && !isTabletTheme(raw.table_theme)) {
    return 'Invalid Table Theme';
  }
  if (raw.default_tablet_language !== undefined) {
    if (typeof raw.default_tablet_language !== 'string') {
      return 'Default Tablet Language Must Be En Or Es';
    }
    const lang = raw.default_tablet_language.trim().toLowerCase();
    if (lang !== 'en' && lang !== 'es') {
      return 'Default Tablet Language Must Be En Or Es';
    }
  }
  return null;
}

export function validateThemeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'Theme Config Must Be An Object';
  }
  if (raw.default_theme !== undefined && (typeof raw.default_theme !== 'string' || !['dark', 'light'].includes(raw.default_theme.toLowerCase()))) {
    return 'Default Theme Must Be Dark Or Light';
  }
  if (raw.kiosk_theme !== undefined && (typeof raw.kiosk_theme !== 'string' || !['follow', 'dark', 'light'].includes(raw.kiosk_theme.toLowerCase()))) {
    return 'Kiosk Theme Must Be Follow, Dark, Or Light';
  }
  if (raw.display_theme !== undefined && (typeof raw.display_theme !== 'string' || !['follow', 'dark', 'light'].includes(raw.display_theme.toLowerCase()))) {
    return 'Display Theme Must Be Follow, Dark, Or Light';
  }
  if (raw.auto_schedule !== undefined) {
    const sched = raw.auto_schedule;
    if (!sched || typeof sched !== 'object' || Array.isArray(sched)) {
      return 'Auto Schedule Must Be An Object';
    }
    if (sched.enabled !== undefined && typeof sched.enabled !== 'boolean') {
      return 'Auto Schedule Enabled Must Be True Or False';
    }
    if (sched.light_start !== undefined && sched.light_start !== '' && (typeof sched.light_start !== 'string' || !HH_MM_RE.test(sched.light_start))) {
      return 'Light Mode Start Time Must Be In HH:MM Format';
    }
    if (sched.dark_start !== undefined && sched.dark_start !== '' && (typeof sched.dark_start !== 'string' || !HH_MM_RE.test(sched.dark_start))) {
      return 'Dark Mode Start Time Must Be In HH:MM Format';
    }
  }
  if (raw.night_dim !== undefined && typeof raw.night_dim !== 'boolean') {
    return 'Night Shift Dimming Must Be True Or False';
  }
  return null;
}

export function validateMyThemePreference(raw) {
  if (raw === null) return null;
  if (typeof raw !== 'string') return 'Theme Preference Must Be Dark, Light, Auto, Or Null';
  const v = raw.trim().toLowerCase();
  if (v === 'dark' || v === 'light' || v === 'auto') return null;
  return 'Theme Preference Must Be Dark, Light, Auto, Or Null';
}

export function themePrefSelfOnlyUpdate(updates) {
  const keys = Object.keys(updates || {}).filter((k) => updates[k] !== undefined);
  if (keys.length === 1 && keys[0] === 'my_theme_preference') {
    return { preference: updates.my_theme_preference };
  }
  return null;
}

export function validateFloorRolePermissions(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'Floor Role Permissions Must Be An Object';
  }
  for (const [role, perms] of Object.entries(raw)) {
    if (!FLOOR_PERMISSION_ROLES.includes(role)) {
      return `Unknown Floor Role: ${role}`;
    }
    if (!perms || typeof perms !== 'object' || Array.isArray(perms)) {
      return `Permissions For ${settingLabel(role)} Must Be An Object`;
    }
    for (const [permKey, val] of Object.entries(perms)) {
      if (!FLOOR_PERMISSION_KEYS.includes(permKey)) {
        return `Unknown Floor Permission Key: ${permKey}`;
      }
      if (typeof val !== 'boolean') {
        return `${settingLabel(permKey)} Must Be True Or False`;
      }
      if (role === 'manager' && val === false) {
        return 'Manager Permissions Cannot Be Disabled';
      }
    }
  }
  return null;
}

export function normalizeFloorRolePermissions(raw) {
  const sanitized = sanitizeFloorRoleOverrides(raw);
  const out = {};
  for (const role of FLOOR_PERMISSION_ROLES) {
    const incoming = role === 'manager' ? {} : (sanitized[role] || {});
    out[role] = {};
    for (const key of FLOOR_PERMISSION_KEYS) {
      out[role][key] = role === 'manager'
        ? true
        : (typeof incoming[key] === 'boolean' ? incoming[key] : DEFAULT_FLOOR_ROLE_PERMISSIONS[role][key]);
    }
  }
  return out;
}

export function validateQuietHoursRule(rule) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    return 'Quiet Hours Rule Must Be An Object';
  }
  if (rule.enabled !== undefined && typeof rule.enabled !== 'boolean') {
    return 'Quiet Hours Enabled Must Be True Or False';
  }
  if (rule.muted_venue !== undefined && typeof rule.muted_venue !== 'boolean') {
    return 'Venue Mute Must Be True Or False';
  }
  if (rule.start !== undefined && rule.start !== '' && !HH_MM_RE.test(String(rule.start))) {
    return 'Quiet Hours Start Must Be In HH:MM Format';
  }
  if (rule.end !== undefined && rule.end !== '' && !HH_MM_RE.test(String(rule.end))) {
    return 'Quiet Hours End Must Be In HH:MM Format';
  }
  return null;
}

export function normalizeQuietHoursRule(rule) {
  const r = rule && typeof rule === 'object' ? rule : {};
  return {
    enabled: r.enabled === true,
    start: HH_MM_RE.test(String(r.start || '')) ? String(r.start) : '22:00',
    end: HH_MM_RE.test(String(r.end || '')) ? String(r.end) : '08:00',
    muted_venue: r.muted_venue === true,
  };
}

export function validateStaffQuietHours(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'Staff Quiet Hours Must Be An Object';
  }
  const entries = Object.entries(raw);
  if (entries.length > 200) {
    return 'Staff Quiet Hours Exceeds Maximum Entries';
  }
  for (const [staffId, rule] of entries) {
    if (!STAFF_KEY_RE.test(String(staffId))) {
      return 'Invalid Staff ID For Quiet Hours';
    }
    if (rule === null) continue;
    const err = validateQuietHoursRule(rule);
    if (err) return err;
  }
  return null;
}

export function normalizeStaffQuietHours(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [staffId, rule] of Object.entries(raw).slice(0, 200)) {
    if (!STAFF_KEY_RE.test(String(staffId)) || !rule || typeof rule !== 'object' || Array.isArray(rule)) continue;
    out[String(staffId)] = normalizeQuietHoursRule(rule);
  }
  return out;
}

/**
 * Any staff member of a venue may update their own quiet-hours / venue-mute
 * entry without being a manager. Returns descriptors when the PUT body only
 * asks to update quiet hours, or null otherwise.
 */
export function quietHoursSelfOnlyUpdate(updates) {
  const keys = Object.keys(updates || {}).filter((k) => updates[k] !== undefined);
  if (keys.length !== 1) return null;
  if (keys[0] === 'my_quiet_hours') {
    return { mode: 'self', rule: updates.my_quiet_hours };
  }
  if (keys[0] === 'staff_quiet_hours' && updates.staff_quiet_hours && typeof updates.staff_quiet_hours === 'object' && !Array.isArray(updates.staff_quiet_hours)) {
    return { mode: 'map', keys: Object.keys(updates.staff_quiet_hours), map: updates.staff_quiet_hours };
  }
  return null;
}

function settingLabel(key) {
  return String(key).split('_').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}

// Keys whose values are never written to the audit trail (only that they changed).
const AUDIT_REDACTED_KEYS = new Set(['kiosk_exit_pin']);

/**
 * The settings keys a PUT actually asked to change, for the audit trail.
 * Secret values are recorded as changed without their value.
 */
export function settingsAuditChanges(updates) {
  const out = {};
  for (const [key, value] of Object.entries(updates || {})) {
    if (value === undefined) continue;
    out[key] = AUDIT_REDACTED_KEYS.has(key) ? '[changed]' : value;
  }
  return out;
}

/**
 * Coerce a bounded numeric setting for storage. A cleared field (null or '')
 * stays null: Number(null) is 0, and a stored 0 then fails the minimum bound on
 * every later save, which locked the whole Settings page for that room.
 */
export function coerceBoundedNumber(key, value) {
  if (value === null || value === '') return null;
  const n = Number(value);
  return NUMERIC_BOUNDS[key]?.integer ? Math.round(n) : n;
}

function validateSettingsPayload(updates) {
  for (const [key, bounds] of Object.entries(NUMERIC_BOUNDS)) {
    if (updates[key] === undefined || updates[key] === null || updates[key] === '') continue;
    const n = Number(updates[key]);
    if (!Number.isFinite(n)) {
      return `Invalid Numeric Value For ${settingLabel(key)}`;
    }
    if (n < bounds.min || n > bounds.max) {
      return `${settingLabel(key)} Must Be Between ${bounds.min} And ${bounds.max}`;
    }
  }

  if (updates.bulk_time_packages !== undefined) {
    if (!Array.isArray(updates.bulk_time_packages)) {
      return 'Bulk Time Packages Must Be A List';
    }
    for (const pkg of updates.bulk_time_packages) {
      if (!pkg || typeof pkg !== 'object') return 'Invalid Bulk Time Package Entry';
      const hours = Number(pkg.hours);
      const price = Number(pkg.price);
      if (!Number.isFinite(hours) || hours < 1 || hours > 500) {
        return 'Bulk Package Hours Must Be Between 1 And 500';
      }
      if (!Number.isFinite(price) || price < 0 || price > 50000) {
        return 'Bulk Package Price Must Be Between 0 And 50000';
      }
    }
  }

  if (updates.business_day_rollover_hour !== undefined) {
    const h = Number(updates.business_day_rollover_hour);
    if (!Number.isInteger(h) || h < 0 || h > 12) {
      return 'Business-Day Rollover Hour Must Be Between 0 And 12';
    }
  }

  if (updates.sms_cooldown_minutes !== undefined) {
    const m = Number(updates.sms_cooldown_minutes);
    if (!Number.isInteger(m) || m < 1 || m > 60) {
      return 'SMS Cooldown Must Be Between 1 And 60 Minutes';
    }
  }

  if (updates.kiosk_exit_pin !== undefined && updates.kiosk_exit_pin !== '') {
    if (typeof updates.kiosk_exit_pin !== 'string' || !/^\d{4,8}$/.test(updates.kiosk_exit_pin)) {
      return 'Kiosk Exit PIN Must Be 4-8 Digits';
    }
  }

  if (updates.game_rate_overrides !== undefined && updates.game_rate_overrides !== null
    && typeof updates.game_rate_overrides !== 'object') {
    return 'Per-Game Rate Overrides Must Be A List';
  }

  if (updates.floor_call_types !== undefined && !Array.isArray(updates.floor_call_types)) {
    return 'Floor Call Categories Must Be A List';
  }

  if (updates.dual_custody_threshold !== undefined && updates.dual_custody_threshold !== null) {
    const threshold = Number(updates.dual_custody_threshold);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100000) {
      return 'Dual Custody Threshold Must Be Between 0 And 100000';
    }
  }

  if (
    updates.manual_time_manager_threshold_minutes !== undefined
    && updates.manual_time_manager_threshold_minutes !== null
    && updates.manual_time_manager_threshold_minutes !== ''
  ) {
    const rawThreshold = updates.manual_time_manager_threshold_minutes;
    const thresholdMins = Number(rawThreshold);
    if (
      typeof rawThreshold === 'boolean'
      || !Number.isInteger(thresholdMins)
      || thresholdMins < 15
      || thresholdMins > 14400
    ) {
      return 'Manager PIN Threshold For Card Time Must Be An Integer Between 15 And 14400 Minutes';
    }
  }

  if (updates.dual_approval_thresholds !== undefined && updates.dual_approval_thresholds !== null) {
    if (typeof updates.dual_approval_thresholds !== 'object' || Array.isArray(updates.dual_approval_thresholds)) {
      return 'Dual Approval Thresholds Must Be An Object';
    }
    const allowedThresholdKeys = [
      'cage_fill_usd',
      'payout_usd',
      'comp_award_usd',
      'void_adjustment_usd',
      'variance_tolerance_usd',
    ];
    for (const tk of allowedThresholdKeys) {
      const rawVal = updates.dual_approval_thresholds[tk];
      if (rawVal === undefined || rawVal === null || rawVal === '') continue;
      const numVal = Number(rawVal);
      if (!Number.isFinite(numVal) || numVal < 0 || numVal > 1000000) {
        return 'Dual Approval Threshold Values Must Be Between 0 And 1000000';
      }
    }
  }

  if (updates.urgent_call_sms_fallback !== undefined && typeof updates.urgent_call_sms_fallback !== 'boolean') {
    return 'Urgent Call SMS Fallback Must Be True Or False';
  }

  if (updates.urgent_call_owner_delegation !== undefined && typeof updates.urgent_call_owner_delegation !== 'boolean') {
    return 'Urgent Call Owner Delegation Must Be True Or False';
  }

  if (updates.floor_alert_overdue_holds_enabled !== undefined && typeof updates.floor_alert_overdue_holds_enabled !== 'boolean') {
    return 'Overdue Seat Hold Alerts Must Be True Or False';
  }

  if (updates.floor_alert_runner_sla_enabled !== undefined && typeof updates.floor_alert_runner_sla_enabled !== 'boolean') {
    return 'Runner SLA Alerts Must Be True Or False';
  }

  for (const [mKey, bounds] of Object.entries(FLOOR_ALERT_MINUTE_BOUNDS)) {
    if (updates[mKey] === undefined || updates[mKey] === null || updates[mKey] === '') continue;
    const val = Number(updates[mKey]);
    if (!Number.isInteger(val) || val < bounds.min || val > bounds.max) {
      return `${bounds.label} Must Be Between ${bounds.min} And ${bounds.max}`;
    }
  }

  if (updates.floor_role_permissions !== undefined) {
    const permErr = validateFloorRolePermissions(updates.floor_role_permissions);
    if (permErr) return permErr;
  }

  if (updates.theme_config !== undefined && updates.theme_config !== null) {
    const themeErr = validateThemeConfig(updates.theme_config);
    if (themeErr) return themeErr;
  }

  if (updates.member_card_theme !== undefined && updates.member_card_theme !== null) {
    const rawCardTheme = typeof updates.member_card_theme === 'string'
      ? updates.member_card_theme.trim().toLowerCase()
      : '';
    if (rawCardTheme !== 'light' && rawCardTheme !== 'dark' && rawCardTheme !== 'by_tier') {
      return 'Member Card Sticker Style Must Be "light", "dark", Or "by_tier"';
    }
  }

  if (updates.member_card_density !== undefined && updates.member_card_density !== null) {
    const rawDensity = typeof updates.member_card_density === 'string'
      ? updates.member_card_density.trim().toLowerCase()
      : '';
    if (rawDensity !== 'normal' && rawDensity !== 'crisp' && rawDensity !== 'bold') {
      return 'Member Card Print Darkness Must Be "normal", "crisp", Or "bold"';
    }
  }

  if (updates.member_card_default_copies !== undefined && updates.member_card_default_copies !== null) {
    if (typeof updates.member_card_default_copies === 'boolean' || updates.member_card_default_copies === '') {
      return 'Member Card Default Copies Must Be 1 Or 2';
    }
    const n = Number(updates.member_card_default_copies);
    if (!Number.isInteger(n) || (n !== 1 && n !== 2)) {
      return 'Member Card Default Copies Must Be 1 Or 2';
    }
  }

  if (updates.default_announcer_voice !== undefined && updates.default_announcer_voice !== null) {
    const v = String(updates.default_announcer_voice).trim().toLowerCase();
    if (!VALID_ANNOUNCER_VOICES.includes(v)) {
      return 'Default Announcer Voice Must Be Gideon, Helena, Fraser, Or Mateo';
    }
  }

  if (updates.auto_pause_rules !== undefined && updates.auto_pause_rules !== null) {
    if (typeof updates.auto_pause_rules !== 'object' || Array.isArray(updates.auto_pause_rules)) {
      return 'Auto-Pause Rules Must Be An Object';
    }
    const r = updates.auto_pause_rules;
    for (const k of ['on_final_table', 'on_final_level_end', 'on_emergency', 'on_late_reg_close', 'on_bubble']) {
      if (r[k] !== undefined && typeof r[k] !== 'boolean') {
        return 'Auto-Pause Rule Flags Must Be True Or False';
      }
    }
    if (r.redraw_at_players !== undefined) {
      if (!Array.isArray(r.redraw_at_players) || r.redraw_at_players.length > 6) {
        return 'Redraw Player Counts Must Be An Array Of Up To 6 Values';
      }
      for (const item of r.redraw_at_players) {
        const n = Number(item);
        if (typeof item === 'boolean' || item === '' || item === null || !Number.isInteger(n) || n < 2 || n > 99) {
          return 'Redraw Player Counts Must Be Integers Between 2 And 99';
        }
      }
    }
    if (r.stop_at_players_pct !== undefined && r.stop_at_players_pct !== null && r.stop_at_players_pct !== '') {
      const pct = Number(r.stop_at_players_pct);
      if (typeof r.stop_at_players_pct === 'boolean' || !Number.isFinite(pct) || (pct !== 0 && (pct < 1 || pct > 50))) {
        return 'Day 1 Stop Player Percentage Must Be 0 Or Between 1 And 50';
      }
    }
    if (r.stop_at_level !== undefined && r.stop_at_level !== null && r.stop_at_level !== '') {
      const lvl = Number(r.stop_at_level);
      if (typeof r.stop_at_level === 'boolean' || !Number.isInteger(lvl) || (lvl !== 0 && (lvl < 1 || lvl > 100))) {
        return 'Day 1 Stop Level Must Be 0 Or An Integer Between 1 And 100';
      }
    }
  }

  if (updates.custom_pa_clips !== undefined && updates.custom_pa_clips !== null) {
    if (!Array.isArray(updates.custom_pa_clips) || updates.custom_pa_clips.length > 8) {
      return 'Custom PA Clips Must Be A List Of Up To 8 Audio Clips';
    }
    const seenClipIds = new Set();
    for (const clip of updates.custom_pa_clips) {
      if (!clip || typeof clip !== 'object' || Array.isArray(clip)) {
        return 'Each Custom PA Clip Must Be An Object';
      }
      const cid = typeof clip.id === 'string' ? clip.id.trim() : '';
      const clabel = typeof clip.label === 'string' ? clip.label.trim() : '';
      if (!cid || cid.length > 64) {
        return 'Each Custom PA Clip Requires An ID Up To 64 Characters';
      }
      if (seenClipIds.has(cid)) {
        return 'Duplicate Custom PA Clip IDs Are Not Allowed';
      }
      seenClipIds.add(cid);
      if (!clabel || clabel.length > 80) {
        return 'Each Custom PA Clip Requires A Label Up To 80 Characters';
      }
      if (!isValidCustomPaClipUrl(clip.url)) {
        return 'Custom PA Clip URL Must Start With https:// Or /audio/ And End In .mp3, .wav, .ogg, Or .m4a';
      }
    }
  }

  if (updates.voice_by_tournament_type !== undefined && updates.voice_by_tournament_type !== null) {
    if (typeof updates.voice_by_tournament_type !== 'object' || Array.isArray(updates.voice_by_tournament_type)) {
      return 'Voice Routing By Tournament Type Must Be An Object';
    }
    for (const [k, val] of Object.entries(updates.voice_by_tournament_type)) {
      const cleanKey = String(k || '').trim().toLowerCase();
      if (!VALID_VOICE_TOURNAMENT_TYPES.includes(cleanKey)) {
        return `Unsupported Tournament Type For Voice Routing: ${k}`;
      }
      if (val === null || val === '') continue;
      const cleanVoice = typeof val === 'string' ? val.trim().toLowerCase() : '';
      if (!VALID_ANNOUNCER_VOICES.includes(cleanVoice)) {
        return 'Mapped Tournament Announcer Voice Must Be Gideon, Helena, Fraser, Or Mateo';
      }
    }
  }

  if (updates.voice_by_zone !== undefined && updates.voice_by_zone !== null) {
    if (typeof updates.voice_by_zone !== 'object' || Array.isArray(updates.voice_by_zone)) {
      return 'Voice Routing By Zone Must Be An Object';
    }
    const zoneEntries = Object.entries(updates.voice_by_zone);
    if (zoneEntries.length > 32) {
      return 'Voice Routing Supports Up To 32 TV Zones';
    }
    for (const [zoneName, val] of zoneEntries) {
      const cleanZone = String(zoneName || '').trim();
      if (!cleanZone || cleanZone.length > 60) {
        return 'Zone Name For Voice Routing Must Be 1 To 60 Characters';
      }
      if (val === null || val === '') continue;
      const cleanVoice = typeof val === 'string' ? val.trim().toLowerCase() : '';
      if (!VALID_ANNOUNCER_VOICES.includes(cleanVoice)) {
        return 'Mapped Zone Announcer Voice Must Be Gideon, Helena, Fraser, Or Mateo';
      }
    }
  }

  if (updates.pa_chime_preset !== undefined && updates.pa_chime_preset !== null) {
    const chime = typeof updates.pa_chime_preset === 'string' ? updates.pa_chime_preset.trim().toLowerCase() : '';
    if (!VALID_PA_CHIME_PRESETS.includes(chime)) {
      return 'PA Chime Preset Must Be None, Classic Chime, WSOP Bell, Or Soft Gong';
    }
  }

  if (updates.pa_eq_preset !== undefined && updates.pa_eq_preset !== null) {
    const eq = typeof updates.pa_eq_preset === 'string' ? updates.pa_eq_preset.trim().toLowerCase() : '';
    if (!VALID_PA_EQ_PRESETS.includes(eq)) {
      return 'PA EQ Preset Must Be Standard, Crowded Room, Or Large Hall';
    }
  }

  if (updates.pa_schedule !== undefined && updates.pa_schedule !== null) {
    if (!Array.isArray(updates.pa_schedule)) {
      return 'PA Schedule Must Be A List';
    }
  }

  if (updates.feeder_move_text_enabled !== undefined && typeof updates.feeder_move_text_enabled !== 'boolean') {
    return 'Feeder Move Texts Must Be On Or Off';
  }
  if (updates.shot_clock_couple_pause !== undefined && typeof updates.shot_clock_couple_pause !== 'boolean') {
    return 'Shot Clock Couple Pause Must Be True Or False';
  }

  if (updates.member_card_auto_print_on_enroll !== undefined && typeof updates.member_card_auto_print_on_enroll !== 'boolean') {
    return 'Auto-Print On New Sign-Up Must Be True Or False';
  }

  if (updates.paid_memberships_enabled !== undefined && typeof updates.paid_memberships_enabled !== 'boolean') {
    return 'Paid Memberships Enabled Must Be True Or False';
  }

  if (updates.publish_membership_plans !== undefined && typeof updates.publish_membership_plans !== 'boolean') {
    return 'Publish Membership Plans Must Be True Or False';
  }

  if (updates.pos_print_settings !== undefined && updates.pos_print_settings !== null) {
    const posErr = validateVenuePosPrintSettings(updates.pos_print_settings);
    if (posErr) return posErr;
  }

  if (updates.staff_quiet_hours !== undefined) {
    const qhErr = validateStaffQuietHours(updates.staff_quiet_hours);
    if (qhErr) return qhErr;
  }

  if (updates.my_quiet_hours !== undefined && updates.my_quiet_hours !== null) {
    const myQhErr = validateQuietHoursRule(updates.my_quiet_hours);
    if (myQhErr) return myQhErr;
  }

  if (updates.club_code !== undefined) {
    const cc = sanitizeClubCode(updates.club_code);
    if (!cc.ok) return cc.error;
  }

  if (updates.twilio_phone_number !== undefined) {
    const tp = sanitizeTwilioPhoneNumber(updates.twilio_phone_number);
    if (!tp.ok) return tp.error;
  }

  if (updates.required_waiver_version !== undefined) {
    const wv = sanitizeRequiredWaiverVersion(updates.required_waiver_version);
    if (!wv.ok) return wv.error;
  }

  if (updates.club_bylaws_text !== undefined) {
    const cb = sanitizeClubBylawsText(updates.club_bylaws_text);
    if (!cb.ok) return cb.error;
  }

  if (updates.venue_profile?.timezone) {
    if (!isValidTimeZone(updates.venue_profile.timezone)) {
      return 'Invalid IANA Timezone Identifier';
    }
  }

  const hoursErr = validateVenueProfileHours(updates.venue_profile);
  if (hoursErr) return hoursErr;

  if (updates.desk_customization !== undefined) {
    if (
      updates.desk_customization !== null
      && (typeof updates.desk_customization !== 'object' || Array.isArray(updates.desk_customization))
    ) {
      return 'Desk Customization Must Be An Object';
    }
    if (updates.desk_customization && updates.desk_customization.tablet_ops !== undefined) {
      const tabletOpsErr = validateTabletOps(updates.desk_customization.tablet_ops);
      if (tabletOpsErr) return tabletOpsErr;
    }
    if (updates.desk_customization && updates.desk_customization.id_security !== undefined) {
      const idSecurityErr = validateIdSecurityConfig(updates.desk_customization.id_security);
      if (idSecurityErr) return idSecurityErr;
    }
    if (updates.desk_customization && updates.desk_customization.desk_stations !== undefined) {
      const stationsErr = validateDeskStations(updates.desk_customization.desk_stations);
      if (stationsErr) return stationsErr;
    }
    // Who may merge waitlist games: only role names the role guard knows.
    if (updates.desk_customization && updates.desk_customization.mergeRoles !== undefined) {
      const mergeRolesErr = mergeRolesError(updates.desk_customization.mergeRoles);
      if (mergeRolesErr) return mergeRolesErr;
    }
    // Feeder list order: the database reads this value on every seat move (commander_seat_time_after_move).
    if (updates.desk_customization && !isFeederOrder(updates.desk_customization.feederOrder)) {
      return 'Feeder Order Must Be Original Or Reseat';
    }
  }

  return null;
}

function hydrateExtendedSettings(row) {
  const base = row && typeof row === 'object' ? { ...row } : {};
  const custom =
    base.desk_customization && typeof base.desk_customization === 'object'
      ? { ...base.desk_customization }
      : {};
  const ext = custom.tc_config && typeof custom.tc_config === 'object' ? { ...custom.tc_config } : {};
  const floorAlerts = custom.floor_alerts && typeof custom.floor_alerts === 'object' && !Array.isArray(custom.floor_alerts)
    ? { ...custom.floor_alerts }
    : {};
  const hasKioskExitPin = Boolean(ext.kiosk_exit_pin);
  const hasCloudPrntToken = Boolean(ext.cloudprnt_token_hash);
  const hasStreamDeckToken = Boolean(ext.stream_deck_token_hash);

  // Never expose plaintext kiosk_exit_pin, cloudprnt_token_hash, or stream_deck_token_hash on GET/PUT responses
  if (Object.prototype.hasOwnProperty.call(ext, 'kiosk_exit_pin')) {
    delete ext.kiosk_exit_pin;
  }
  if (Object.prototype.hasOwnProperty.call(ext, 'cloudprnt_token_hash')) {
    delete ext.cloudprnt_token_hash;
  }
  if (Object.prototype.hasOwnProperty.call(ext, 'stream_deck_token_hash')) {
    delete ext.stream_deck_token_hash;
  }
  if (Object.prototype.hasOwnProperty.call(ext, 'stream_deck_token')) {
    delete ext.stream_deck_token;
  }
  if (base.desk_customization && typeof base.desk_customization === 'object') {
    const { report_presets: _omitReportPresets, ...cleanCustom } = custom;
    base.desk_customization = { ...cleanCustom, tc_config: ext };
  }

  const rawManualTimeThreshold = base.manual_time_manager_threshold_minutes ?? ext.manual_time_manager_threshold_minutes;
  const parsedManualTimeThreshold = Number(rawManualTimeThreshold);
  const manualTimeManagerThresholdMinutes = (
    rawManualTimeThreshold !== undefined
    && rawManualTimeThreshold !== null
    && rawManualTimeThreshold !== ''
    && Number.isInteger(parsedManualTimeThreshold)
    && parsedManualTimeThreshold >= 15
    && parsedManualTimeThreshold <= 14400
  )
    ? parsedManualTimeThreshold
    : 240;

  return {
    ...base,
    manual_time_manager_threshold_minutes: manualTimeManagerThresholdMinutes,
    business_day_rollover_hour: ext.business_day_rollover_hour ?? 4,
    sms_cooldown_minutes: ext.sms_cooldown_minutes ?? 5,
    sms_seat_call_template:
      ext.sms_seat_call_template ||
      'Your seat is ready at {{venue}}. Please check in at the brush desk within {{timeout}} minutes.',
    sms_timeout_template:
      ext.sms_timeout_template ||
      'Your seat call at {{venue}} has timed out. Visit the front desk to rejoin the waitlist.',
    has_kiosk_exit_pin: hasKioskExitPin,
    floor_call_types: Array.isArray(ext.floor_call_types) && ext.floor_call_types.length > 0
      ? ext.floor_call_types
      : ['Floor', 'Brush', 'Chip Runner', 'Security', 'Food & Drink', 'Cage'],
    game_rate_overrides: Array.isArray(ext.game_rate_overrides) ? ext.game_rate_overrides : [],
    dual_custody_threshold: Number.isFinite(Number(ext.dual_custody_threshold))
      ? Number(ext.dual_custody_threshold)
      : 500,
    dual_approval_thresholds: normalizeDualApprovalThresholds(ext.dual_approval_thresholds),
    player_boxes: Array.isArray(ext.player_boxes) ? ext.player_boxes : [],
    jackpot_pools: ext.jackpot_pools && typeof ext.jackpot_pools === 'object' ? ext.jackpot_pools : null,
    eod_digest_recipients: Array.isArray(ext.eod_digest_recipients) ? ext.eod_digest_recipients : [],
    tv_takeover: ext.tv_takeover && typeof ext.tv_takeover === 'object' ? ext.tv_takeover : null,
    sponsor_slides: Array.isArray(ext.sponsor_slides) ? ext.sponsor_slides : [],
    owner_email_reports_enabled: ext.owner_email_reports_enabled !== false,
    floor_alert_push_due: ext.floor_alert_push_due !== false,
    floor_alert_tablets: ext.floor_alert_tablets !== false,
    floor_alert_clocks: ext.floor_alert_clocks !== false,
    floor_alert_overdue_holds_enabled: ext.floor_alert_overdue_holds_enabled !== false,
    seat_hold_alert_minutes: Number.isInteger(Number(ext.seat_hold_alert_minutes))
      && Number(ext.seat_hold_alert_minutes) >= 5 && Number(ext.seat_hold_alert_minutes) <= 120
      ? Number(ext.seat_hold_alert_minutes)
      : 15,
    meal_break_alert_minutes: Number.isInteger(Number(ext.meal_break_alert_minutes))
      && Number(ext.meal_break_alert_minutes) >= 10 && Number(ext.meal_break_alert_minutes) <= 180
      ? Number(ext.meal_break_alert_minutes)
      : 45,
    floor_alert_runner_sla_enabled: ext.floor_alert_runner_sla_enabled !== false,
    runner_sla_alert_minutes: Number.isInteger(Number(ext.runner_sla_alert_minutes))
      && Number(ext.runner_sla_alert_minutes) >= 1 && Number(ext.runner_sla_alert_minutes) <= 30
      ? Number(ext.runner_sla_alert_minutes)
      : 5,
    urgent_call_phone_alerts: ext.urgent_call_phone_alerts !== false,
    urgent_call_sms_fallback: floorAlerts.sms_fallback_enabled === true,
    urgent_call_owner_delegation: floorAlerts.owner_delegation_enabled !== false,
    floor_role_permissions: normalizeFloorRolePermissions(ext.floor_role_permissions),
    theme_config: normalizeVenueThemeConfig(ext.theme_config),
    member_card_theme: ['dark', 'by_tier'].includes(String(ext.member_card_theme || '').trim().toLowerCase())
      ? String(ext.member_card_theme).trim().toLowerCase()
      : 'light',
    member_card_density: ['normal', 'bold'].includes(String(ext.member_card_density || '').trim().toLowerCase())
      ? String(ext.member_card_density).trim().toLowerCase()
      : 'crisp',
    member_card_default_copies: Number(ext.member_card_default_copies) === 2 ? 2 : 1,
    member_card_auto_print_on_enroll: ext.member_card_auto_print_on_enroll !== false,
    paid_memberships_enabled: ext.paid_memberships_enabled !== false,
    publish_membership_plans: ext.publish_membership_plans === true,
    pos_print_settings: ext.pos_print_settings ? normalizeVenuePosPrintSettings(ext.pos_print_settings) : null,
    has_cloudprnt_token: hasCloudPrntToken,
    has_stream_deck_token: hasStreamDeckToken,
    default_announcer_voice: VALID_ANNOUNCER_VOICES.includes(String(ext.default_announcer_voice || '').trim().toLowerCase())
      ? String(ext.default_announcer_voice).trim().toLowerCase()
      : 'gideon',
    auto_pause_rules: normalizeAutoPauseRules(ext.auto_pause_rules),
    custom_pa_clips: normalizeCustomPaClips(ext.custom_pa_clips),
    voice_by_tournament_type: normalizeVoiceByTournamentType(ext.voice_by_tournament_type),
    voice_by_zone: normalizeVoiceByZone(ext.voice_by_zone),
    pa_chime_preset: VALID_PA_CHIME_PRESETS.includes(String(ext.pa_chime_preset ?? custom.pa_chime_preset ?? '').trim().toLowerCase())
      ? String(ext.pa_chime_preset ?? custom.pa_chime_preset).trim().toLowerCase()
      : 'classic_chime',
    pa_eq_preset: VALID_PA_EQ_PRESETS.includes(String(ext.pa_eq_preset ?? custom.pa_eq_preset ?? '').trim().toLowerCase())
      ? String(ext.pa_eq_preset ?? custom.pa_eq_preset).trim().toLowerCase()
      : 'standard',
    pa_schedule: sanitizePaSchedule(ext.pa_schedule ?? custom.pa_schedule),
    shot_clock_couple_pause: Boolean(ext.shot_clock_couple_pause ?? custom.shot_clock_couple_pause ?? false),
    feeder_move_text_enabled: ext.feeder_move_text_enabled === true,
    staff_theme_prefs: (custom.staff_theme_prefs && typeof custom.staff_theme_prefs === 'object' && !Array.isArray(custom.staff_theme_prefs))
      ? custom.staff_theme_prefs
      : {},
    staff_quiet_hours: normalizeStaffQuietHours(floorAlerts.staff_quiet_hours),
    owner_report_emails: Array.isArray(ext.owner_report_emails) ? ext.owner_report_emails : [],
    scheduled_reports: normalizeScheduledReports(ext.scheduled_reports),
    email_configured: emailConfigured(),
    twilio_configured: isTwilioConfigured(),
    club_code: base.club_code ?? null,
    twilio_phone_number: base.twilio_phone_number ?? null,
    required_waiver_version: base.required_waiver_version ?? null,
    club_bylaws_text: base.club_bylaws_text ?? null,
  };
}

// Money and owner-only values every room keeps in its settings row. The
// Settings screen (owner/manager) needs them; nobody else does, and a dealer's
// tablet session used to receive the cage vault, every player box balance and
// the jackpot ledger with the room's call timeout (wave-2 QA D-4).
export const MANAGER_ONLY_SETTINGS_KEYS = [
  'player_boxes',
  'jackpot_pools',
  'eod_digest_recipients',
  'owner_report_emails',
  'owner_email_reports_enabled',
  'scheduled_reports',
  'dual_approval_thresholds',
  'sponsor_slides',
  'tv_takeover',
  'sms_seat_call_template',
  'sms_timeout_template',
  'updated_by',
];

/** The settings a role may read. Managers get everything. */
export function settingsForRole(data, staff) {
  const myId = String(staff?.id || staff?.user_id || staff?.linked_user_id || '');
  const allQuiet = data?.staff_quiet_hours && typeof data.staff_quiet_hours === 'object' ? data.staff_quiet_hours : {};
  const myQuietHours = (myId && allQuiet[myId]) ? allQuiet[myId] : null;
  const allThemePrefs = data?.staff_theme_prefs && typeof data.staff_theme_prefs === 'object' ? data.staff_theme_prefs : {};
  const rawThemePref = (myId && typeof allThemePrefs[myId] === 'string') ? allThemePrefs[myId].trim().toLowerCase() : '';
  const myThemePreference = (rawThemePref === 'dark' || rawThemePref === 'light' || rawThemePref === 'auto') ? rawThemePref : null;
  if (hasRole(staff, MANAGER_ROLES)) {
    const out = { ...data, my_quiet_hours: myQuietHours, my_theme_preference: myThemePreference };
    delete out.staff_theme_prefs;
    if (out.desk_customization && typeof out.desk_customization === 'object') {
      const { report_presets: _rp, staff_theme_prefs: _stp, ...desk } = out.desk_customization;
      out.desk_customization = desk;
    }
    return out;
  }
  const out = { ...data, my_quiet_hours: myQuietHours, my_theme_preference: myThemePreference };
  delete out.staff_theme_prefs;
  for (const k of MANAGER_ONLY_SETTINGS_KEYS) delete out[k];
  out.staff_quiet_hours = myQuietHours ? { [myId]: myQuietHours } : {};
  if (out.desk_customization && typeof out.desk_customization === 'object') {
    // tc_config holds the vault state, chip fills, drop reconciliations and
    // player markers. report_presets is owned exclusively by /api/reports/presets.
    // Desk colours and the interest list stay.
    const { tc_config: _tc, tax_payer: _tax, floor_alerts: rawFa, report_presets: _rp, staff_theme_prefs: _stp, ...desk } = out.desk_customization;
    if (rawFa && typeof rawFa === 'object') {
      desk.floor_alerts = {
        sms_fallback_enabled: rawFa.sms_fallback_enabled === true,
        owner_delegation_enabled: rawFa.owner_delegation_enabled !== false,
        staff_quiet_hours: out.staff_quiet_hours,
      };
    }
    out.desk_customization = desk;
  }
  if (staff?.isTvDevice) {
    delete out.kiosk_pin;
    delete out.admin_pin;
    delete out.staff_quiet_hours;
    delete out.my_quiet_hours;
    delete out.my_theme_preference;
    delete out.floor_role_permissions;
    if (out.desk_customization && typeof out.desk_customization === 'object') {
      const { floor_alerts: _fa, staff_theme_prefs: _stp, id_security: _ids, desk_stations: _ds, ...tvDesk } = out.desk_customization;
      out.desk_customization = tvDesk;
    }
  }
  return out;
}

/**
 * The interest list on the waitlist desk (desk_customization.gameTypes) is the
 * one setting the desk roles write. Floor used to get 403 on Add Game because
 * every settings write was manager-only (wave-2 QA A9/A11).
 * Returns the cleaned list, or null when the body is not an interest-list-only
 * change.
 */
export function interestListOnlyUpdate(updates) {
  const keys = Object.keys(updates || {}).filter((k) => k !== 'expected_game_types' && updates[k] !== undefined);
  if (keys.length !== 1 || keys[0] !== 'desk_customization') return null;
  const desk = updates.desk_customization;
  if (!desk || typeof desk !== 'object' || !Array.isArray(desk.gameTypes)) return null;
  return [...new Set(desk.gameTypes
    .map((g) => String(g || '').trim())
    .filter(Boolean))];
}

function interestListConflict(res, row) {
  return res.status(409).json({
    ...DESK_CONFLICT_BODY,
    code: 'INTEREST_LIST_CHANGED',
    error: 'The Game List Changed. Review The Current List And Try Again',
    current_game_types: row?.desk_customization?.gameTypes || [],
  });
}

function stableJson(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

/**
 * The settings columns this save would actually change against the stored row.
 * A save that changes nothing writes nothing, records no audit entry and tells
 * no screen to refetch (2026-12-08: the hourly sign-in probe's unchanged
 * room_open save was logged as an owner settings change on a real room three
 * times an hour). Unsure comparisons count as changed, so a real edit is never
 * skipped.
 */
export function changedSettingsKeys(existingRow, filtered) {
  if (!existingRow || typeof existingRow !== 'object') return Object.keys(filtered || {});
  return Object.keys(filtered || {}).filter((k) => stableJson(existingRow[k]) !== stableJson(filtered[k]));
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    let staff;
    let interestListOnly = null;
    let quietHoursOnly = null;
    let themePrefOnly = null;
    if (req.method === 'GET') {
      staff = await guardStaffOrTvRead(req, res, getSupabase, { allowKinds: ['tv', 'kiosk', 'tablet'] });
    } else if (req.method === 'PUT' || req.method === 'PATCH') {
      const bodyObj = req.body && typeof req.body === 'object' ? req.body : {};
      interestListOnly = interestListOnlyUpdate(bodyObj);
      quietHoursOnly = !interestListOnly ? quietHoursSelfOnlyUpdate(bodyObj) : null;
      themePrefOnly = (!interestListOnly && !quietHoursOnly) ? themePrefSelfOnlyUpdate(bodyObj) : null;
      staff = (interestListOnly || quietHoursOnly || themePrefOnly) ? await guardStaff(req, res) : await guardManager(req, res);
      if (staff && interestListOnly && !hasRole(staff, WAITLIST_ROLES)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Changing The Interest List Is Not Available For Your Role' },
        });
      }
      if (staff && quietHoursOnly && !hasRole(staff, MANAGER_ROLES)) {
        const myId = String(staff.id || staff.user_id || staff.linked_user_id || '');
        if (!myId) {
          return res.status(403).json({ success: false, error: 'Staff Identity Required' });
        }
        if (quietHoursOnly.mode === 'map' && (quietHoursOnly.keys.length !== 1 || quietHoursOnly.keys[0] !== myId)) {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'You May Only Update Your Own Quiet Hours' },
          });
        }
      }
    } else {
      staff = await guardManager(req, res);
    }
    if (!staff) return;

    const supabase = getSupabase();

    try {
      if (req.method === 'GET') {
        const [{ data: settings, error: settingsErr }, { data: venueRow, error: venueErr }] = await Promise.all([
          supabase
            .from('commander_venue_settings')
            .select('*')
            .eq('venue_id', staff.venue_id)
            .maybeSingle(),
          supabase
            .from('poker_venues')
            .select(VENUE_PROFILE_SELECT)
            .eq('id', staff.venue_id)
            .maybeSingle(),
        ]);

        if (settingsErr || venueErr) {
          console.warn('[settings] GET error:', {
            venue_id: staff.venue_id,
            settingsErr: settingsErr?.message || null,
            venueErr: venueErr?.message || null,
          });
          return res.status(500).json({ success: false, error: 'Failed To Load Settings' });
        }

        const hydratedBase = hydrateExtendedSettings(
          settings || { venue_id: staff.venue_id, room_open: false }
        );
        const { allowed: hardStopAllowed } = await resolveVenueHardStopEligibility(supabase, staff.venue_id, venueRow);
        const hydrated = hardStopAllowed ? hydratedBase : maskHardStopFields(hydratedBase);

        return res.status(200).json({
          success: true,
          data: settingsForRole({
            ...hydrated,
            hard_stop_available: hardStopAllowed,
            venue_profile: venueProfileForDesk(venueRow, staff.venue_id),
          }, staff),
        });
      }

      if (req.method === 'POST') {
        const { action, phone } = req.body || {};
        if (
          !action
          && req.body
          && typeof req.body === 'object'
          && ['club_code', 'twilio_phone_number', 'required_waiver_version', 'club_bylaws_text'].some(
            (k) => req.body[k] !== undefined,
          )
        ) {
          req.method = 'PUT';
        }
      }

      if (req.method === 'POST') {
        const { action, phone } = req.body || {};
        if (action === 'rotate_cloudprnt_token') {
          const token = crypto.randomBytes(24).toString('base64url');
          const tokenHash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
          const { data: existingRow, error: existingErr } = await supabase
            .from('commander_venue_settings')
            .select('desk_customization')
            .eq('venue_id', staff.venue_id)
            .maybeSingle();
          if (existingErr) {
            return res.status(500).json({ success: false, error: 'Failed To Load Venue Settings' });
          }
          const curDesk = existingRow?.desk_customization && typeof existingRow.desk_customization === 'object'
            ? existingRow.desk_customization
            : {};
          const curTc = curDesk.tc_config && typeof curDesk.tc_config === 'object' ? curDesk.tc_config : {};
          const nextPos = normalizeVenuePosPrintSettings({
            ...(curTc.pos_print_settings || {}),
            cloudPrntEnabled: true,
          });
          const posSave = await setDeskKey(supabase, {
            venueId: staff.venue_id,
            path: ['tc_config', 'pos_print_settings'],
            value: nextPos,
            updatedBy: staff.id,
          });
          if (posSave.error) {
            return res.status(500).json({ success: false, error: 'Failed To Rotate CloudPRNT Token' });
          }
          const hashSave = await setDeskKey(supabase, {
            venueId: staff.venue_id,
            path: ['tc_config', 'cloudprnt_token_hash'],
            value: tokenHash,
            updatedBy: staff.id,
          });
          if (hashSave.error) {
            return res.status(500).json({ success: false, error: 'Failed To Rotate CloudPRNT Token' });
          }
          clearVenueSettingsCache(staff.venue_id);
          invalidateDeviceRevocationCache(staff.venue_id);
          const origin = String(process.env.COMMANDER_PUBLIC_ORIGIN || 'https://commander.smarter.poker').replace(/\/+$/, '');
          return res.status(200).json({
            success: true,
            data: {
              token,
              cloudprnt_url: `${origin}/api/commander/print-jobs/cloudprnt?venue_id=${staff.venue_id}&token=${encodeURIComponent(token)}`,
              pos_print_settings: nextPos,
            },
          });
        }
        if (action === 'rotate_stream_deck_token') {
          const token = `sd_${crypto.randomBytes(24).toString('base64url')}`;
          const tokenHash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
          const hashSave = await setDeskKey(supabase, {
            venueId: staff.venue_id,
            path: ['tc_config', 'stream_deck_token_hash'],
            value: tokenHash,
            updatedBy: staff.id,
          });
          if (hashSave.error) {
            return res.status(500).json({ success: false, error: 'Failed To Rotate Stream Deck Token' });
          }
          const clearPlainSave = await setDeskKey(supabase, {
            venueId: staff.venue_id,
            path: ['tc_config', 'stream_deck_token'],
            value: null,
            updatedBy: staff.id,
          });
          if (clearPlainSave.error) {
            return res.status(500).json({ success: false, error: 'Failed To Rotate Stream Deck Token' });
          }
          clearVenueSettingsCache(staff.venue_id);
          invalidateDeviceRevocationCache(staff.venue_id);
          const origin = String(process.env.COMMANDER_PUBLIC_ORIGIN || 'https://commander.smarter.poker').replace(/\/+$/, '');
          return res.status(200).json({
            success: true,
            data: {
              token,
              has_stream_deck_token: true,
              stream_deck_url_template: `${origin}/api/commander/tournaments/{tournamentId}/stream-deck`,
            },
          });
        }
        if (action !== 'test_sms') {
          return res.status(400).json({ success: false, error: 'Unsupported Settings Action' });
        }
        const cleaned = String(phone || '').replace(/[^\d+]/g, '');
        if (cleaned.length < 10) {
          return res.status(400).json({ success: false, error: 'Enter A Valid Phone Number For Test SMS' });
        }
        const to = cleaned.startsWith('+')
          ? cleaned
          : cleaned.length === 10
            ? `+1${cleaned}`
            : `+${cleaned}`;

        const destination = checkSmsDestination(to);
        if (!destination.ok) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_SMS_DESTINATION',
            error: 'Enter A Valid Supported Mobile Or Phone Number In An Allowed Country For Test SMS',
          });
        }

        const { data: rlData, error: rlErr } = await supabase.rpc('fn_rate_limit_hit', {
          p_identifier: `venue:${staff.venue_id}`,
          p_endpoint: 'commander/settings:test_sms',
          p_max_requests: 5,
          p_window_minutes: 60,
          p_lockout_minutes: 60,
        });
        const rlRow = Array.isArray(rlData) ? rlData[0] : rlData;
        if (rlErr || !rlRow || typeof rlRow.allowed !== 'boolean') {
          return res.status(503).json({
            success: false,
            code: 'RATE_LIMIT_UNAVAILABLE',
            error: 'Test SMS Rate Limiter Is Temporarily Unavailable',
          });
        }
        if (!rlRow.allowed) {
          return res.status(429).json({
            success: false,
            code: 'RATE_LIMITED',
            error: 'Test SMS Limit Reached For This Venue. Please Try Again Later.',
          });
        }

        if (!isTwilioConfigured()) {
          return res.status(400).json({
            success: false,
            error: 'Twilio SMS Is Not Configured On This Server',
          });
        }

        const sent = await sendSMS(
          to,
          'Club Commander Test SMS: Your room SMS notifications are configured and working.',
        );
        if (!sent?.success) {
          return res.status(502).json({
            success: false,
            error: sent?.reason || 'Failed To Send Test SMS',
          });
        }
        return res.status(200).json({
          success: true,
          data: { sid: sent?.messageId || null, to },
          message: 'Test SMS Sent Successfully',
        });
      }

      if (req.method === 'PUT' || req.method === 'PATCH') {
        if (themePrefOnly) {
          const prefErr = validateMyThemePreference(themePrefOnly.preference);
          if (prefErr) {
            return res.status(400).json({ success: false, error: prefErr });
          }
          const myId = String(staff.id || staff.user_id || staff.linked_user_id || '').trim();
          if (!myId || !STAFF_KEY_RE.test(myId)) {
            return res.status(403).json({ success: false, error: 'Staff Identity Required' });
          }
          const nextPref = themePrefOnly.preference === null
            ? null
            : String(themePrefOnly.preference).trim().toLowerCase();
          const savedPref = await setDeskKey(supabase, {
            venueId: staff.venue_id,
            path: ['staff_theme_prefs', myId],
            value: nextPref,
            updatedBy: staff.id,
          });
          if (savedPref.error) {
            return res.status(500).json({ success: false, error: 'Failed To Save Theme Preference' });
          }
          // Personal per-staff appearance preference never forces a room-wide settings push.
          markNoVenueChange(res);
          return res.status(200).json({
            success: true,
            data: { my_theme_preference: nextPref },
          });
        }

        let updates = req.body && typeof req.body === 'object' ? req.body : {};
        const { expected_game_types: expectedGames, ...updateFields } = updates;
        if (expectedGames !== undefined) {
          if (!interestListOnly || !Array.isArray(expectedGames) || expectedGames.some(label => typeof label !== 'string')) {
            return res.status(400).json({ success: false, error: 'Invalid Expected Game List' });
          }
          updates = updateFields;
        }
        // Desk roles below manager change the interest list and nothing else;
        // desk colours and every other setting stay with owner/manager.
        if (interestListOnly && !hasRole(staff, MANAGER_ROLES)) {
          if (interestListOnly.length > 60 || interestListOnly.some(label => label.length > 60)) {
            return res.status(400).json({
              success: false,
              error: 'The Interest List Supports Up To 60 Games And 60 Characters Per Game',
            });
          }
          updates = { desk_customization: { gameTypes: interestListOnly } };
        }

        // SECURITY P0: ONLY venue owner may modify security_gate_enabled
        if (updates.security_gate_enabled !== undefined && staff.role !== 'owner') {
          return res.status(403).json({
            success: false,
            error: 'Only Venue Owners May Modify Security Gate Settings',
          });
        }

        // The staff session can change in another tab after the picker opens.
        if (updates.desk_customization?.tablet_ops !== undefined && req.query?.venue_id !== undefined
            && (typeof req.query.venue_id !== 'string' || req.query.venue_id !== String(staff.venue_id))) {
          return res.status(409).json({ success: false, error: 'Club Changed. Reload Before Saving' });
        }
        if (isClubJaqkDemoStaff(staff) || isClubJaqkProtectedDemoMutation(req, staff, staff.venue_id)) {
          if (updates.room_open === false || updates.hard_stop_enabled === true || updates.security_gate_enabled === true) {
            return res.status(403).json({
              success: false,
              code: 'DEMO_PROTECTED',
              demo_protected: true,
              error: 'Room Shutdown And Security Gate Lockout Are Disabled In 24/7 Sample Mode',
            });
          }
          if (
            updates.kiosk_exit_pin !== undefined
            || updates.club_code !== undefined
            || updates.twilio_phone_number !== undefined
            || updates.owner_report_emails !== undefined
            || updates.audit_anchor_email !== undefined
            || updates.scheduled_reports !== undefined
          ) {
            return res.status(403).json({
              success: false,
              code: 'DEMO_PROTECTED',
              demo_protected: true,
              error: 'Shared Sample PINs, Club Codes, And External Messaging Channels Are Locked In Sample Mode',
            });
          }
          const incomingProfileTz =
            updates.venue_profile && typeof updates.venue_profile === 'object'
              ? updates.venue_profile.timezone
              : undefined;
          const incomingWaiverRequired =
            updates.desk_customization?.id_security?.require_waiver_on_enroll === true
            || updates.id_security?.require_waiver_on_enroll === true
            || (updates.required_waiver_version !== undefined
              && updates.required_waiver_version !== null
              && String(updates.required_waiver_version).trim() !== '');
          if (
            updates.show_player_names_on_display === false
            || updates.venue_timezone !== undefined
            || updates.timezone !== undefined
            || (incomingProfileTz !== undefined && String(incomingProfileTz || '').trim() !== 'America/Chicago')
            || updates.day_rollover_hour !== undefined
            || updates.business_day_rollover_hour !== undefined
            || incomingWaiverRequired
          ) {
            return res.status(403).json({
              success: false,
              code: 'DEMO_PROTECTED',
              demo_protected: true,
              error: 'Display Name Visibility, Venue Timezone, Rollover Hour, And Mandatory Waiver Lockouts Are Protected In 24/7 Sample Mode',
            });
          }
        }
        const validationError = validateSettingsPayload(updates);
        if (validationError) {
          return res.status(400).json({ success: false, error: validationError });
        }

        const { allowed: hardStopAllowed } = await resolveVenueHardStopEligibility(supabase, staff.venue_id);
        if (!hardStopAllowed && updates.hard_stop_enabled === true) {
          return res.status(403).json({
            success: false,
            error: HARD_STOP_CHARITY_ONLY_ERROR,
          });
        }

        const filtered = {};
        for (const key of ALLOWED_FIELDS) {
          if (updates[key] !== undefined) {
            if (!hardStopAllowed && (key === 'hard_stop_enabled' || key === 'hard_stop_time' || key === 'last_hard_stop_date')) {
              continue;
            }
            if (key === 'manual_time_manager_threshold_minutes') {
              filtered[key] = (updates[key] === null || updates[key] === '')
                ? 240
                : Math.round(Number(updates[key]));
            } else if (key === 'club_code') {
              filtered[key] = sanitizeClubCode(updates[key]).value;
            } else if (key === 'twilio_phone_number') {
              filtered[key] = sanitizeTwilioPhoneNumber(updates[key]).value;
            } else if (key === 'required_waiver_version') {
              filtered[key] = sanitizeRequiredWaiverVersion(updates[key]).value;
            } else if (key === 'club_bylaws_text') {
              filtered[key] = sanitizeClubBylawsText(updates[key]).value;
            } else if (NUMERIC_BOUNDS[key]) {
              filtered[key] = coerceBoundedNumber(key, updates[key]);
            } else {
              filtered[key] = updates[key];
            }
          }
        }

        // Sanitize bulk packages
        if (Array.isArray(filtered.bulk_time_packages)) {
          filtered.bulk_time_packages = filtered.bulk_time_packages.map((pkg, idx) => ({
            id: pkg.id || `pkg-${idx + 1}`,
            name: String(pkg.name || `Package ${idx + 1}`).trim().slice(0, 80),
            hours: Math.max(1, Math.min(500, Math.round(Number(pkg.hours) || 1))),
            price: Math.max(0, Math.min(50000, Number(pkg.price) || 0)),
            active: pkg.active !== false,
          }));
        }

        // Persist Table Captain extended settings safely inside desk_customization.tc_config
        const { data: existingRow, error: existingErr } = await supabase
          .from('commander_venue_settings')
          .select('*')
          .eq('venue_id', staff.venue_id)
          .maybeSingle();
        if (existingErr) {
          return res.status(500).json({ success: false, error: 'Failed To Load Existing Settings' });
        }

        if (
          updates.jurisdiction_preset !== undefined
          || updates.texas_compliance_mode !== undefined
          || updates.charity_max_buyin !== undefined
          || updates.default_rake_percent !== undefined
          || updates.rake_percent !== undefined
          || updates.default_rake_cap !== undefined
          || updates.rake_cap !== undefined
        ) {
          const jurisdictionCheck = validateVenueSettingsForJurisdiction(updates, existingRow || {});
          if (!jurisdictionCheck.valid) {
            return res.status(422).json({
              success: false,
              code: 'JURISDICTION_RULE_VIOLATION',
              error: jurisdictionCheck.violations[0],
              violations: jurisdictionCheck.violations,
              preset: jurisdictionCheck.preset,
            });
          }
        }

        if (expectedGames !== undefined && stableJson(expectedGames) !== stableJson(existingRow?.desk_customization?.gameTypes || [])) {
          return interestListConflict(res, existingRow);
        }
        const roomRefusal = restrictSettingsRoomOpening(filtered, existingRow);
        if (roomRefusal) return res.status(roomRefusal.status).json(roomRefusal.body);

        const hasExtended = EXTENDED_CONFIG_KEYS.some((k) => updates[k] !== undefined) || updates.clear_kiosk_exit_pin === true;
        const hasFloorAlertsUpdate =
          updates.urgent_call_sms_fallback !== undefined
          || updates.urgent_call_owner_delegation !== undefined
          || updates.staff_quiet_hours !== undefined
          || updates.my_quiet_hours !== undefined;
        let deskPatches = null;
        if (hasExtended || hasFloorAlertsUpdate || filtered.desk_customization !== undefined) {
          const currentDesk =
            existingRow?.desk_customization && typeof existingRow.desk_customization === 'object'
              ? { ...existingRow.desk_customization }
              : {};

          const incomingDeskRaw =
            filtered.desk_customization && typeof filtered.desk_customization === 'object'
              ? normalizeSdDeep(normalizeSdColors(filtered.desk_customization, DESK_COLOR_KEYS))
              : {};
          // Preserve nested tc_config, tax_payer, floor_alerts, report_presets, staff_theme_prefs, and
          // CAS-managed operational keys so general PUT /api/settings can never blind-overwrite them.
          const {
            tc_config: _omitTc,
            tax_payer: _omitTax,
            floor_alerts: _omitFa,
            report_presets: _omitRp,
            staff_theme_prefs: _omitStp,
            floor_directives: _omitFloorDirectives,
            table_change_queue: _omitTableChangeQueue,
            open_game_presets: _omitOpenGamePresets,
            floor_layout_templates: _omitFloorLayoutTemplates,
            floor_map_annotations: _omitFloorMapAnnotations,
            floor_call_fills: _omitFloorCallFills,
            last_daily_factory_reset_ct_date: _omitJaqkResetDate,
            last_daily_factory_reset_at: _omitJaqkResetAt,
            jaqk_reset_epoch: _omitJaqkResetEpoch,
            tablet_ops: incomingTabletOps,
            id_security: incomingIdSecurity,
            ...incomingDeskColors
          } = incomingDeskRaw;
          // Desk station profiles (manager-only path): store the cleaned list,
          // never the raw body. null / [] clears every station.
          if (incomingDeskColors.desk_stations !== undefined) {
            incomingDeskColors.desk_stations = normalizeDeskStations(incomingDeskColors.desk_stations);
          }

          let tabletChanges = null;
          if (incomingTabletOps !== undefined && incomingTabletOps && typeof incomingTabletOps === 'object' && !Array.isArray(incomingTabletOps)) {
            const existingTabletOps =
              currentDesk.tablet_ops && typeof currentDesk.tablet_ops === 'object' && !Array.isArray(currentDesk.tablet_ops)
                ? currentDesk.tablet_ops
                : {};
            const normalizedIncomingTabletOps = {};
            if (incomingTabletOps.table_theme !== undefined) {
              normalizedIncomingTabletOps.table_theme = tabletTheme(incomingTabletOps.table_theme);
            }
            if (incomingTabletOps.table_background !== undefined) {
              normalizedIncomingTabletOps.table_background = tabletBackground(incomingTabletOps.table_background);
            }
            if (incomingTabletOps.auto_print_seat_ticket !== undefined) {
              normalizedIncomingTabletOps.auto_print_seat_ticket = Boolean(incomingTabletOps.auto_print_seat_ticket);
            }
            if (incomingTabletOps.floor_alert_unverified_seats !== undefined) {
              normalizedIncomingTabletOps.floor_alert_unverified_seats = Boolean(incomingTabletOps.floor_alert_unverified_seats);
            }
            if (incomingTabletOps.default_tablet_language !== undefined) {
              normalizedIncomingTabletOps.default_tablet_language = String(incomingTabletOps.default_tablet_language).trim().toLowerCase();
            }
            if (incomingTabletOps.unverified_alert_minutes !== undefined) {
              normalizedIncomingTabletOps.unverified_alert_minutes = Number(incomingTabletOps.unverified_alert_minutes);
            }
            if (incomingTabletOps.idle_tablet_dim_minutes !== undefined) {
              normalizedIncomingTabletOps.idle_tablet_dim_minutes = Number(incomingTabletOps.idle_tablet_dim_minutes);
            }
            tabletChanges = Object.entries(normalizedIncomingTabletOps)
              .filter(([key, value]) => existingTabletOps[key] !== value);
            incomingDeskColors.tablet_ops = {
              ...existingTabletOps,
              ...normalizedIncomingTabletOps,
            };
          }

          let hasIdSecurityUpdate = false;
          let nextIdSecurity = currentDesk.id_security;
          if (incomingIdSecurity !== undefined && incomingIdSecurity && typeof incomingIdSecurity === 'object' && !Array.isArray(incomingIdSecurity)) {
            const existingIdSecurity =
              currentDesk.id_security && typeof currentDesk.id_security === 'object' && !Array.isArray(currentDesk.id_security)
                ? currentDesk.id_security
                : {};
            const pickedIdSecurity = {};
            if (incomingIdSecurity.minimum_age !== undefined) {
              pickedIdSecurity.minimum_age = Number(incomingIdSecurity.minimum_age) === 18 ? 18 : 21;
            }
            if (incomingIdSecurity.require_front_and_back !== undefined) {
              pickedIdSecurity.require_front_and_back = Boolean(incomingIdSecurity.require_front_and_back);
            }
            if (incomingIdSecurity.require_waiver_on_enroll !== undefined) {
              pickedIdSecurity.require_waiver_on_enroll = Boolean(incomingIdSecurity.require_waiver_on_enroll);
            }
            if (incomingIdSecurity.waiver_method !== undefined) {
              pickedIdSecurity.waiver_method = incomingIdSecurity.waiver_method;
            }
            if (incomingIdSecurity.waiver_version !== undefined) {
              pickedIdSecurity.waiver_version = incomingIdSecurity.waiver_version === null
                ? 'v1'
                : (String(incomingIdSecurity.waiver_version).trim().slice(0, 32) || 'v1');
            }
            if (incomingIdSecurity.waiver_text !== undefined) {
              pickedIdSecurity.waiver_text = incomingIdSecurity.waiver_text === null
                ? ''
                : String(incomingIdSecurity.waiver_text);
            }
            if (incomingIdSecurity.id_retention_days !== undefined) {
              pickedIdSecurity.id_retention_days = (incomingIdSecurity.id_retention_days === null || incomingIdSecurity.id_retention_days === '')
                ? null
                : Math.round(Number(incomingIdSecurity.id_retention_days));
            }
            nextIdSecurity = normalizeIdSecurityConfig({
              ...existingIdSecurity,
              ...pickedIdSecurity,
            });
            hasIdSecurityUpdate = true;
          }

          const nextTcConfig = {
            ...(currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
              ? currentDesk.tc_config
              : {}),
          };

          for (const extKey of EXTENDED_CONFIG_KEYS) {
            if (updates[extKey] === undefined) continue;
            // Empty kiosk_exit_pin leaves existing PIN untouched unless clear_kiosk_exit_pin === true
            if (extKey === 'kiosk_exit_pin' && updates[extKey] === '') continue;
            if (extKey === 'dual_custody_threshold' && updates[extKey] !== null) {
              nextTcConfig[extKey] = Number(updates[extKey]);
              continue;
            }
            if (extKey === 'manual_time_manager_threshold_minutes') {
              nextTcConfig[extKey] = (updates[extKey] === null || updates[extKey] === '')
                ? 240
                : Math.round(Number(updates[extKey]));
              continue;
            }
            if (extKey === 'dual_approval_thresholds' && updates[extKey] !== null) {
              nextTcConfig[extKey] = normalizeDualApprovalThresholds(updates[extKey]);
              continue;
            }
            if (extKey === 'game_rate_overrides') {
              // A list or an object keyed by game both save (an object used to
              // save as an empty list, D-16).
              nextTcConfig[extKey] = normalizeGameRateOverrides(updates[extKey]);
              continue;
            }
            if (extKey === 'floor_call_types') {
              const list = Array.isArray(updates[extKey]) ? updates[extKey] : [];
              const seen = new Set();
              nextTcConfig[extKey] = list
                .map((t) => String(t || '').trim().slice(0, 40))
                .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
                .slice(0, 30);
              continue;
            }
            if (extKey === 'floor_role_permissions') {
              nextTcConfig[extKey] = sanitizeFloorRoleOverrides(updates[extKey]);
              continue;
            }
            if (extKey === 'theme_config') {
              nextTcConfig[extKey] = normalizeVenueThemeConfig(updates[extKey]);
              continue;
            }
            if (extKey === 'member_card_theme') {
              const t = String(updates[extKey] || '').trim().toLowerCase();
              nextTcConfig[extKey] = (t === 'dark' || t === 'by_tier') ? t : 'light';
              continue;
            }
            if (extKey === 'member_card_density') {
              const d = String(updates[extKey] || '').trim().toLowerCase();
              nextTcConfig[extKey] = (d === 'normal' || d === 'bold') ? d : 'crisp';
              continue;
            }
            if (extKey === 'member_card_default_copies') {
              nextTcConfig[extKey] = Number(updates[extKey]) === 2 ? 2 : 1;
              continue;
            }
            if (extKey === 'member_card_auto_print_on_enroll') {
              nextTcConfig[extKey] = updates[extKey] !== false;
              continue;
            }
            if (extKey === 'paid_memberships_enabled') {
              nextTcConfig[extKey] = updates[extKey] !== false;
              continue;
            }
            if (extKey === 'publish_membership_plans') {
              nextTcConfig[extKey] = updates[extKey] === true;
              continue;
            }
            if (extKey === 'pos_print_settings') {
              nextTcConfig[extKey] = normalizeVenuePosPrintSettings({
                ...(nextTcConfig.pos_print_settings && typeof nextTcConfig.pos_print_settings === 'object'
                  ? nextTcConfig.pos_print_settings
                  : {}),
                ...(updates[extKey] && typeof updates[extKey] === 'object' ? updates[extKey] : {}),
              });
              continue;
            }
            if (extKey === 'default_announcer_voice') {
              const v = String(updates[extKey] || '').trim().toLowerCase();
              nextTcConfig[extKey] = VALID_ANNOUNCER_VOICES.includes(v) ? v : 'gideon';
              continue;
            }
            if (extKey === 'auto_pause_rules') {
              nextTcConfig[extKey] = normalizeAutoPauseRules(updates[extKey]);
              continue;
            }
            if (extKey === 'custom_pa_clips') {
              nextTcConfig[extKey] = normalizeCustomPaClips(updates[extKey]);
              continue;
            }
            if (extKey === 'voice_by_tournament_type') {
              nextTcConfig[extKey] = normalizeVoiceByTournamentType(updates[extKey]);
              continue;
            }
            if (extKey === 'voice_by_zone') {
              nextTcConfig[extKey] = normalizeVoiceByZone(updates[extKey]);
              continue;
            }
            if (extKey === 'pa_chime_preset') {
              const chime = String(updates[extKey] || '').trim().toLowerCase();
              nextTcConfig[extKey] = VALID_PA_CHIME_PRESETS.includes(chime) ? chime : 'classic_chime';
              continue;
            }
            if (extKey === 'pa_eq_preset') {
              const eq = String(updates[extKey] || '').trim().toLowerCase();
              nextTcConfig[extKey] = VALID_PA_EQ_PRESETS.includes(eq) ? eq : 'standard';
              continue;
            }
            if (extKey === 'pa_schedule') {
              nextTcConfig[extKey] = sanitizePaSchedule(updates[extKey]);
              continue;
            }
            if (extKey === 'feeder_move_text_enabled') {
              nextTcConfig[extKey] = updates[extKey] === true;
              continue;
            }
            if (extKey === 'shot_clock_couple_pause') {
              nextTcConfig[extKey] = Boolean(updates[extKey]);
              continue;
            }
            if (FLOOR_ALERT_KEYS.has(extKey)) {
              nextTcConfig[extKey] = updates[extKey] !== false;
              continue;
            }
            if (FLOOR_ALERT_MINUTE_BOUNDS[extKey]) {
              nextTcConfig[extKey] = (updates[extKey] === null || updates[extKey] === '')
                ? null
                : Math.round(Number(updates[extKey]));
              continue;
            }
            if (extKey === 'owner_email_reports_enabled') {
              nextTcConfig[extKey] = updates[extKey] !== false;
              continue;
            }
            if (extKey === 'scheduled_reports') {
              // Only known reports and a known cadence are stored (src/lib/commander/scheduledReports.js).
              nextTcConfig[extKey] = normalizeScheduledReports(updates[extKey]);
              continue;
            }
            if (extKey === 'owner_report_emails') {
              const list = Array.isArray(updates[extKey]) ? updates[extKey] : String(updates[extKey] || '').split(/[,;\s]+/);
              nextTcConfig[extKey] = [...new Set(list
                .map((e) => String(e || '').trim().toLowerCase())
                .filter((e) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(e)))].slice(0, 5);
              continue;
            }
            nextTcConfig[extKey] = updates[extKey];
          }
          if (updates.clear_kiosk_exit_pin === true) {
            delete nextTcConfig.kiosk_exit_pin;
          }

          let nextFloorAlerts = currentDesk.floor_alerts;
          if (hasFloorAlertsUpdate) {
            const curFa = currentDesk.floor_alerts && typeof currentDesk.floor_alerts === 'object' && !Array.isArray(currentDesk.floor_alerts)
              ? { ...currentDesk.floor_alerts }
              : {};
            const mergedQuiet = normalizeStaffQuietHours(curFa.staff_quiet_hours);
            if (updates.staff_quiet_hours !== undefined) {
              for (const [sid, rule] of Object.entries(updates.staff_quiet_hours)) {
                if (rule === null) delete mergedQuiet[String(sid)];
                else mergedQuiet[String(sid)] = normalizeQuietHoursRule(rule);
              }
            }
            if (updates.my_quiet_hours !== undefined) {
              const myId = String(staff.id || staff.user_id || staff.linked_user_id || '');
              if (myId) {
                if (updates.my_quiet_hours === null) delete mergedQuiet[myId];
                else mergedQuiet[myId] = normalizeQuietHoursRule(updates.my_quiet_hours);
              }
            }
            nextFloorAlerts = {
              ...curFa,
              sms_fallback_enabled: updates.urgent_call_sms_fallback !== undefined
                ? updates.urgent_call_sms_fallback === true
                : curFa.sms_fallback_enabled === true,
              owner_delegation_enabled: updates.urgent_call_owner_delegation !== undefined
                ? updates.urgent_call_owner_delegation !== false
                : curFa.owner_delegation_enabled !== false,
              staff_quiet_hours: mergedQuiet,
            };
          }

          filtered.desk_customization = {
            ...currentDesk,
            ...incomingDeskColors,
            tc_config: nextTcConfig,
            ...(hasFloorAlertsUpdate ? { floor_alerts: nextFloorAlerts } : {}),
            ...(hasIdSecurityUpdate ? { id_security: nextIdSecurity } : {}),
          };
          deskPatches = {
            tabletChanges,
            currentDesk,
            incomingDeskColors,
            nextTcConfig,
            hasFloorAlertsUpdate,
            nextFloorAlerts,
            hasIdSecurityUpdate,
            nextIdSecurity,
          };
        }

        const venueProfileRequested = Boolean(
          updates.venue_profile && typeof updates.venue_profile === 'object'
          && Object.keys(buildExtendedVenueProfilePatch(updates.venue_profile)).length > 0
        );
        if (existingRow && !venueProfileRequested && changedSettingsKeys(existingRow, filtered).length === 0) {
          markNoVenueChange(res);
          const hydratedExisting = hydrateExtendedSettings(existingRow);
          return res.status(200).json({
            success: true,
            unchanged: true,
            data: settingsForRole({
              ...(hardStopAllowed ? hydratedExisting : maskHardStopFields(hydratedExisting)),
              hard_stop_available: hardStopAllowed,
            }, staff),
          });
        }

        // 2026-12-10 (lane CMD-RPC): desk_customization is never written as a
        // whole value. tc_config was merged from the copy read above, so it is
        // patched onto that version only (409 when another save landed in
        // between: chip fills, markers and the device credential version live
        // there too); each display colour is set outright, one key each. The
        // remaining columns are upserted without desk_customization.
        if (deskPatches) {
          const stableObj = (v) => stableJson(v && typeof v === 'object' ? v : {});
          let currentReadRow = existingRow || null;
          if (expectedGames !== undefined && stableJson(expectedGames) !== stableJson(deskPatches.incomingDeskColors.gameTypes)) {
            // Compare the client's snapshot above, then pin that server read through the row-locked RPC.
            if (currentReadRow && !currentReadRow.updated_at) {
              const initialized = await supabase.from('commander_venue_settings')
                .update({ updated_at: new Date().toISOString() }).eq('venue_id', staff.venue_id)
                .is('updated_at', null).select('desk_customization, updated_at').maybeSingle();
              if (initialized.error) return res.status(500).json({ success: false, error: 'Failed To Load Existing Settings' });
              currentReadRow = initialized.data;
            }
            const canPatch = !existingRow || (currentReadRow?.updated_at &&
              stableJson(expectedGames) === stableJson(currentReadRow.desk_customization?.gameTypes || []));
            const saved = canPatch ? await patchDeskKeyIfUnchanged(supabase, {
              venueId: staff.venue_id, readRow: currentReadRow, path: ['gameTypes'],
              value: deskPatches.incomingDeskColors.gameTypes, updatedBy: staff.id,
            }) : { conflict: true };
            if (saved.conflict) {
              const fresh = await supabase.from('commander_venue_settings')
                .select('desk_customization').eq('venue_id', staff.venue_id).maybeSingle();
              if (fresh.error) return res.status(500).json({ success: false, error: 'Failed To Load Existing Settings' });
              return interestListConflict(res, fresh.data);
            }
            if (saved.error) return res.status(500).json({ success: false, error: 'Failed To Upsert Settings' });
            currentReadRow = { updated_at: saved.updated_at };
          }
          if (stableObj(deskPatches.currentDesk.tc_config) !== stableObj(deskPatches.nextTcConfig)) {
            const saved = await patchDeskKeyIfUnchanged(supabase, {
              venueId: staff.venue_id,
              readRow: currentReadRow,
              path: ['tc_config'],
              value: deskPatches.nextTcConfig,
              updatedBy: staff.id,
            });
            if (saved.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
            if (saved.error) return res.status(500).json({ success: false, error: 'Failed To Upsert Settings' });
            if (saved.updated_at) {
              currentReadRow = currentReadRow
                ? { ...currentReadRow, updated_at: saved.updated_at }
                : { updated_at: saved.updated_at };
            }
          }
          if (deskPatches.hasFloorAlertsUpdate && stableObj(deskPatches.currentDesk.floor_alerts) !== stableObj(deskPatches.nextFloorAlerts)) {
            const saved = await patchDeskKeyIfUnchanged(supabase, {
              venueId: staff.venue_id,
              readRow: currentReadRow,
              path: ['floor_alerts'],
              value: deskPatches.nextFloorAlerts,
              updatedBy: staff.id,
            });
            if (saved.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
            if (saved.error) return res.status(500).json({ success: false, error: 'Failed To Upsert Settings' });
            if (saved.updated_at) {
              currentReadRow = currentReadRow
                ? { ...currentReadRow, updated_at: saved.updated_at }
                : { updated_at: saved.updated_at };
            }
          }
          if (deskPatches.hasIdSecurityUpdate && stableObj(deskPatches.currentDesk.id_security) !== stableObj(deskPatches.nextIdSecurity)) {
            const saved = await patchDeskKeyIfUnchanged(supabase, {
              venueId: staff.venue_id,
              readRow: currentReadRow,
              path: ['id_security'],
              value: deskPatches.nextIdSecurity,
              updatedBy: staff.id,
            });
            if (saved.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
            if (saved.error) return res.status(500).json({ success: false, error: 'Failed To Upsert Settings' });
            if (saved.updated_at) {
              currentReadRow = currentReadRow
                ? { ...currentReadRow, updated_at: saved.updated_at }
                : { updated_at: saved.updated_at };
            }
          }
          // One changed option belongs to its own JSON path. A multi-option edit
          // must commit as one value against the row version it was built from.
          const changes = deskPatches.tabletChanges;
          if (changes?.length) {
            const write = {venueId: staff.venue_id, updatedBy: staff.id};
            let saved;
            if (changes.length === 1) {
              const [[option, value]] = changes;
              saved = await setDeskKey(supabase, {...write, path: ['tablet_ops', option], value});
            } else {
              if (currentReadRow && !currentReadRow.updated_at) {
                const initialized = await supabase.from('commander_venue_settings')
                  .update({ updated_at: new Date().toISOString() }).eq('venue_id', staff.venue_id)
                  .is('updated_at', null).select('desk_customization, updated_at').maybeSingle();
                if (initialized.error) return res.status(500).json({ success: false, error: 'Failed To Load Existing Settings' });
                currentReadRow = initialized.data;
                if (!currentReadRow?.updated_at || stableObj(currentReadRow.desk_customization?.tablet_ops) !== stableObj(deskPatches.currentDesk.tablet_ops)) {
                  return res.status(409).json(DESK_CONFLICT_BODY);
                }
              }
              saved = await patchDeskKeyIfUnchanged(supabase, {
                ...write, readRow: currentReadRow, path: ['tablet_ops'], value: deskPatches.incomingDeskColors.tablet_ops,
              });
            }
            if (saved.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
            if (saved.error) return res.status(500).json({ success: false, error: 'Failed To Upsert Settings' });
          }
          for (const [key, value] of Object.entries(deskPatches.incomingDeskColors)) {
            if (key === 'tablet_ops') continue;
            if (expectedGames !== undefined && key === 'gameTypes') continue;
            if (!key || stableJson(deskPatches.currentDesk[key]) === stableJson(value)) continue;
            const saved = await setDeskKey(supabase, { venueId: staff.venue_id, path: [key], value, updatedBy: staff.id });
            if (saved.error) return res.status(500).json({ success: false, error: 'Failed To Upsert Settings' });
          }
        }
        const { desk_customization: _deskPatched, ...filteredColumns } = filtered;

        const { data, error } = await supabase
          .from('commander_venue_settings')
          .upsert(
            {
              ...filteredColumns,
              venue_id: staff.venue_id,
              updated_at: new Date().toISOString(),
              updated_by: staff.id,
            },
            { onConflict: 'venue_id' }
          )
          .select()
          .maybeSingle();

        if (error || !data) {
          return res.status(500).json({ success: false, error: 'Failed To Upsert Settings' });
        }
        clearVenueSettingsCache(staff.venue_id);
        clearVenueRolloverCache(staff.venue_id);

        // Optional venue profile update (scoped strictly to staff.venue_id)
        if (
          updates.venue_profile
          && typeof updates.venue_profile === 'object'
          && updates.venue_profile.name !== undefined
          && isClubJaqkDemoStaff(staff)
          && String(updates.venue_profile.name || '').trim() !== 'Club JAQK'
        ) {
          return res.status(403).json({
            success: false,
            demo_protected: true,
            error: 'Venue Name Cannot Be Changed Away From Club JAQK In Sample Mode',
          });
        }
        let updatedVenue = null;
        if (updates.venue_profile && typeof updates.venue_profile === 'object') {
          const venuePatch = buildExtendedVenueProfilePatch(updates.venue_profile);
          if (Object.keys(venuePatch).length > 0) {
            const { data: vData, error: vErr } = await supabase
              .from('poker_venues')
              .update(venuePatch)
              .eq('id', staff.venue_id)
              .select(VENUE_PROFILE_SELECT)
              .maybeSingle();
            if (vErr) {
              console.warn('[settings] venue profile update error:', vErr.message);
              return res.status(500).json({ success: false, error: 'Failed To Update Venue Profile' });
            }
            updatedVenue = venueProfileForDesk(vData, staff.venue_id);
            await mirrorVenueProfileToSocialPage(supabase, staff.venue_id, {
              ...venuePatch,
              ...(venuePatch.about !== undefined || venuePatch.tagline !== undefined
                ? { about: vData?.about ?? null, tagline: vData?.tagline ?? null }
                : {}),
            }).catch(() => {});
            if ('timezone' in venuePatch || 'state' in venuePatch) {
              clearVenueTimeZoneCache(staff.venue_id);
            }
          }
        }

        // Audit trail: who changed which room settings (non-fatal).
        try {
          await logAction(AuditActions.SETTINGS_UPDATE, {
            venueId: staff.venue_id,
            staffId: staff.id,
            targetType: 'commander_venue_settings',
            targetId: staff.venue_id,
            targetName: 'Room Settings',
            changes: settingsAuditChanges(updates),
            req,
          });
        } catch (auditErr) {
          console.warn('[settings] audit log warning:', auditErr?.message || auditErr);
        }

        const hydratedSaved = hydrateExtendedSettings(data);
        return res.status(200).json({
          success: true,
          data: settingsForRole({
            ...(hardStopAllowed ? hydratedSaved : maskHardStopFields(hydratedSaved)),
            hard_stop_available: hardStopAllowed,
            ...(updatedVenue ? { venue_profile: updatedVenue } : {}),
          }, staff),
        });
      }

      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    } catch (err) {
      console.warn('Settings error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
