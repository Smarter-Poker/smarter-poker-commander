/**
 * Venue Settings API
 * GET  /api/commander/settings - Get venue settings + room profile + Twilio status
 * PUT  /api/commander/settings - Update venue settings (security_gate_enabled is OWNER ONLY)
 * POST /api/commander/settings - Execute manager actions (e.g. action: 'test_sms')
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { normalizeSdColors, DESK_COLOR_KEYS } from '../../src/lib/commander/sdPalette';
import { isValidTimeZone } from '../../src/lib/commander/businessDate';
import { clearVenueTimeZoneCache, clearVenueRolloverCache } from '../../src/lib/commander/venueTimeZone';
import { normalizeDualApprovalThresholds } from '../../src/lib/commander/auditChain';
import { emailConfigured } from '../../src/lib/commander/emailSender';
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
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { DESK_CONFLICT_BODY, setDeskKey, patchDeskKeyIfUnchanged } from '../../src/lib/commander/deskCustomizationWrite';
import { hasPublicWaitlist } from '../../src/lib/commander/publicWaitlistAccess';
import { restrictSettingsRoomOpening } from '../../src/lib/commander/roomOpening';

export { ALLOWED_VENUE_PROFILE_FIELDS };
export const VENUE_PROFILE_SELECT = EDITABLE_PROFILE_SELECT + ', is_active, is_suppressed, canonical_venue_id';

function venueProfileForDesk(row, venueId) {
  const { is_active, is_suppressed, canonical_venue_id, ...profile } = row || {};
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
  // Urgent floor call phone alerts (src/lib/commander/floorCallAlerts.js); ON unless saved off.
  'urgent_call_phone_alerts',
];

const FLOOR_ALERT_KEYS = new Set(['floor_alert_push_due', 'floor_alert_tablets', 'floor_alert_clocks', 'urgent_call_phone_alerts']);

function isTwilioConfigured() {
  return Boolean(
    process.env.TWILIO_ACCOUNT_SID &&
      process.env.TWILIO_AUTH_TOKEN &&
      (process.env.TWILIO_PHONE_NUMBER || process.env.TWILIO_MESSAGING_SERVICE_SID)
  );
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

  if (updates.venue_profile?.timezone) {
    if (!isValidTimeZone(updates.venue_profile.timezone)) {
      return 'Invalid IANA Timezone Identifier';
    }
  }

  const hoursErr = validateVenueProfileHours(updates.venue_profile);
  if (hoursErr) return hoursErr;

  return null;
}

function hydrateExtendedSettings(row) {
  const base = row && typeof row === 'object' ? { ...row } : {};
  const custom =
    base.desk_customization && typeof base.desk_customization === 'object'
      ? { ...base.desk_customization }
      : {};
  const ext = custom.tc_config && typeof custom.tc_config === 'object' ? { ...custom.tc_config } : {};
  const hasKioskExitPin = Boolean(ext.kiosk_exit_pin);

  // Never expose plaintext kiosk_exit_pin on GET/PUT responses
  if (Object.prototype.hasOwnProperty.call(ext, 'kiosk_exit_pin')) {
    delete ext.kiosk_exit_pin;
  }
  if (base.desk_customization && typeof base.desk_customization === 'object') {
    base.desk_customization = { ...custom, tc_config: ext };
  }

  return {
    ...base,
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
    urgent_call_phone_alerts: ext.urgent_call_phone_alerts !== false,
    owner_report_emails: Array.isArray(ext.owner_report_emails) ? ext.owner_report_emails : [],
    scheduled_reports: normalizeScheduledReports(ext.scheduled_reports),
    email_configured: emailConfigured(),
    twilio_configured: isTwilioConfigured(),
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
  if (hasRole(staff, MANAGER_ROLES)) return data;
  const out = { ...data };
  for (const k of MANAGER_ONLY_SETTINGS_KEYS) delete out[k];
  if (out.desk_customization && typeof out.desk_customization === 'object') {
    // tc_config holds the vault state, chip fills, drop reconciliations and
    // player markers. Desk colours and the interest list stay.
    const { tc_config: _tc, tax_payer: _tax, ...desk } = out.desk_customization;
    out.desk_customization = desk;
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
  const keys = Object.keys(updates || {}).filter((k) => updates[k] !== undefined);
  if (keys.length !== 1 || keys[0] !== 'desk_customization') return null;
  const desk = updates.desk_customization;
  if (!desk || typeof desk !== 'object' || !Array.isArray(desk.gameTypes)) return null;
  return [...new Set(desk.gameTypes
    .map((g) => String(g || '').trim().slice(0, 60))
    .filter(Boolean))].slice(0, 60);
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
    if (req.method === 'GET') {
      staff = await guardStaff(req, res);
    } else if (req.method === 'PUT') {
      interestListOnly = interestListOnlyUpdate(req.body && typeof req.body === 'object' ? req.body : {});
      staff = interestListOnly ? await guardStaff(req, res) : await guardManager(req, res);
      if (staff && interestListOnly && !hasRole(staff, WAITLIST_ROLES)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Changing The Interest List Is Not Available For Your Role' },
        });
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

        const hydrated = hydrateExtendedSettings(
          settings || { venue_id: staff.venue_id, room_open: false }
        );

        return res.status(200).json({
          success: true,
          data: settingsForRole({
            ...hydrated,
            venue_profile: venueProfileForDesk(venueRow, staff.venue_id),
          }, staff),
        });
      }

      if (req.method === 'POST') {
        const { action, phone } = req.body || {};
        if (action !== 'test_sms') {
          return res.status(400).json({ success: false, error: 'Unsupported Settings Action' });
        }
        const cleaned = String(phone || '').replace(/[^\d+]/g, '');
        if (cleaned.length < 10) {
          return res.status(400).json({ success: false, error: 'Enter A Valid Phone Number For Test SMS' });
        }
        if (!isTwilioConfigured()) {
          return res.status(400).json({
            success: false,
            error: 'Twilio SMS Is Not Configured On This Server',
          });
        }

        const to = cleaned.startsWith('+')
          ? cleaned
          : cleaned.length === 10
            ? `+1${cleaned}`
            : `+${cleaned}`;

        const twilioMod = await import('twilio');
        const twilioFactory = twilioMod.default || twilioMod;
        const client = twilioFactory(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
        const msgParams = {
          to,
          body: 'Club Commander Test SMS: Your room SMS notifications are configured and working.',
        };
        if (process.env.TWILIO_MESSAGING_SERVICE_SID) {
          msgParams.messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID;
        } else {
          msgParams.from = process.env.TWILIO_PHONE_NUMBER;
        }
        const sent = await client.messages.create(msgParams);
        return res.status(200).json({
          success: true,
          data: { sid: sent?.sid || null, to },
          message: 'Test SMS Sent Successfully',
        });
      }

      if (req.method === 'PUT') {
        let updates = req.body && typeof req.body === 'object' ? req.body : {};
        // Desk roles below manager change the interest list and nothing else;
        // desk colours and every other setting stay with owner/manager.
        if (interestListOnly && !hasRole(staff, MANAGER_ROLES)) {
          updates = { desk_customization: { gameTypes: interestListOnly } };
        }

        // SECURITY P0: ONLY venue owner may modify security_gate_enabled
        if (updates.security_gate_enabled !== undefined && staff.role !== 'owner') {
          return res.status(403).json({
            success: false,
            error: 'Only Venue Owners May Modify Security Gate Settings',
          });
        }

        const validationError = validateSettingsPayload(updates);
        if (validationError) {
          return res.status(400).json({ success: false, error: validationError });
        }

        const filtered = {};
        for (const key of ALLOWED_FIELDS) {
          if (updates[key] !== undefined) {
            if (NUMERIC_BOUNDS[key]) {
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

        const roomRefusal = restrictSettingsRoomOpening(filtered, existingRow);
        if (roomRefusal) return res.status(roomRefusal.status).json(roomRefusal.body);

        const hasExtended = EXTENDED_CONFIG_KEYS.some((k) => updates[k] !== undefined) || updates.clear_kiosk_exit_pin === true;
        let deskPatches = null;
        if (hasExtended || filtered.desk_customization !== undefined) {
          const currentDesk =
            existingRow?.desk_customization && typeof existingRow.desk_customization === 'object'
              ? { ...existingRow.desk_customization }
              : {};

          const incomingDeskRaw =
            filtered.desk_customization && typeof filtered.desk_customization === 'object'
              ? normalizeSdColors(filtered.desk_customization, DESK_COLOR_KEYS)
              : {};
          // Preserve nested tc_config and tax_payer unless explicitly merged
          const { tc_config: _omitTc, tax_payer: _omitTax, ...incomingDeskColors } = incomingDeskRaw;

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
            if (FLOOR_ALERT_KEYS.has(extKey)) {
              nextTcConfig[extKey] = updates[extKey] !== false;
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

          filtered.desk_customization = {
            ...currentDesk,
            ...incomingDeskColors,
            tc_config: nextTcConfig,
          };
          deskPatches = { currentDesk, incomingDeskColors, nextTcConfig };
        }

        const venueProfileRequested = Boolean(
          updates.venue_profile && typeof updates.venue_profile === 'object'
          && Object.keys(normalizeVenueProfilePatch(updates.venue_profile)).length > 0
        );
        if (existingRow && !venueProfileRequested && changedSettingsKeys(existingRow, filtered).length === 0) {
          markNoVenueChange(res);
          return res.status(200).json({
            success: true,
            unchanged: true,
            data: settingsForRole(hydrateExtendedSettings(existingRow), staff),
          });
        }

        // 2026-12-10 (lane CMD-RPC): desk_customization is never written as a
        // whole value. tc_config was merged from the copy read above, so it is
        // patched onto that version only (409 when another save landed in
        // between: chip fills, markers and the device credential version live
        // there too); each display colour is set outright, one key each. The
        // remaining columns are upserted without desk_customization.
        if (deskPatches) {
          const stableTc = (v) => stableJson(v && typeof v === 'object' ? v : {});
          if (stableTc(deskPatches.currentDesk.tc_config) !== stableTc(deskPatches.nextTcConfig)) {
            const saved = await patchDeskKeyIfUnchanged(supabase, {
              venueId: staff.venue_id,
              readRow: existingRow || null,
              path: ['tc_config'],
              value: deskPatches.nextTcConfig,
              updatedBy: staff.id,
            });
            if (saved.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
            if (saved.error) return res.status(500).json({ success: false, error: 'Failed To Upsert Settings' });
          }
          for (const [key, value] of Object.entries(deskPatches.incomingDeskColors)) {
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
        let updatedVenue = null;
        if (updates.venue_profile && typeof updates.venue_profile === 'object') {
          const venuePatch = normalizeVenueProfilePatch(updates.venue_profile);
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
            if (venuePatch.timezone) {
              clearVenueTimeZoneCache();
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

        return res.status(200).json({
          success: true,
          data: settingsForRole({
            ...hydrateExtendedSettings(data),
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
