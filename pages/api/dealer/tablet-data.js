/**
 * Tablet Data API - Unified endpoint for table tablet displays
 * GET /api/commander/dealer/tablet-data?table=N&venue_id=Y
 * 
 * Returns all data the tablet needs in a single call:
 * - Table details (game type, stakes, max seats)
 * - Active player sessions with time remaining
 * - Current dealer assignment
 * 
 * WHO MAY READ WHAT (2026-12-08). This feed used to say "No auth required"
 * and answered anyone, for any room named in the query string, with full
 * player names, member ids, member numbers and dealer employee ids, and it
 * registered a display row for that room on the way.
 *   - paired table tablet (x-device-credential, src/lib/commander/deviceCredential.js)
 *     or signed-in staff (x-staff-session): the room and table come from the
 *     credential; full table view; the tablet's heartbeat row is written.
 *   - public, lobby kiosk or TV: the minimized view only ("First L." names, no ids, no tier),
 *     and NOTHING is written. An unpaired tablet keeps running on that view
 *     until a staff member pairs it.
 * No response carries member_number, dealer employee id or skill rating;
 * member_id goes to staff sessions only.
 */
import { dealerStrings } from '../../../src/lib/commander/dealerStrings';
import { normalizeDownMinutes } from '../../../src/lib/commander/dealerDownAlerts';
import { normalizeToolSwitches } from '../../../src/lib/commander/tournamentToolSwitches';
import { tabletBackground } from '../../../src/lib/commander/tabletBackground';
import { tabletTheme } from '../../../src/lib/commander/tabletTheme';
import { tableVenuePolicy, tableMemberColumns, tableMembershipFields, cashTableClockFields, tableTournamentDetails } from '../../../src/lib/commander/tableVenuePolicy';
import { tableProfileAvatars } from '../../../src/lib/commander/tableProfileAvatars';
import { dealerPortraitUrl } from '../../../src/lib/commander/dealerPortrait';
import { DEALER_REQUESTS, OPEN_REQUESTS } from '../../../src/lib/commander/dealerRequests';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
import { comparableHandScore, stripPaidTag } from '../../../src/lib/commander/handScore';
import { fetchSeatOnlyPlayers } from '../../../src/lib/commander/tableSeatMirror';
import {
    DEVICE_CREDENTIAL_HEADER,
    parseDeviceCredential,
    resolveFloorCaller,
    shortDisplayName,
} from '../../../src/lib/commander/deviceCredential';
import { createSeatSlipReference } from '../../../src/lib/commander/seatSlipReference';
import { resolveEarnedTierBadges } from '../../../src/lib/commander/earnedTierBadges';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readTabletFeederStatus } from '../../../src/lib/commander/tabletFeederRead';
import { cachedRoomGameCatalog, roomGameTitle } from '../../../src/lib/commander/roomGameNames';
import { filterActiveDirectivesForTable } from '../floor/directives';
import { LIVE_SEAT_STATUSES } from '../../../src/lib/commander/tournamentSeating';
import { isTableSeatPaid } from '../../../src/lib/commander/tournamentEntryPaid';
import {
    isTournamentTableRow,
    extractEntryVerificationFields,
    hydrateTableHouseRules,
} from '../../../src/lib/commander/tableTabletAuth';
import {
    DEFAULT_MEAL_ABSENCE_MINUTES,
    DEFAULT_THIRD_MAN_LIMIT_MINUTES,
    annotateAbsentTimers,
    clampAbsenceMinutes,
} from '../../../src/lib/commander/thirdManWalkingEngine';
import { normalizeBombPotConfig } from '../../../src/lib/commander/bombPotCadence';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/tablet-data');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const VIEW_STAFF = 'staff';
const VIEW_DEVICE = 'device';
const VIEW_PUBLIC = 'public';

/**
 * One seat, shaped for who is asking. The tablet pages render the name, tier,
 * seat, status and clock; nothing renders member_id or member_number.
 */
export function shapePlayerForView(player, view) {
    if (view === VIEW_STAFF) {
        const { member_number: _mn, ...staffView } = player;
        return staffView;
    }
    const { member_id: _mid, member_number: _mn, membership_expires: _mexp, ...deviceView } = player;
    if (view === VIEW_DEVICE) return deviceView;
    const {
        membership_expired: _expired, membership_required: _required,
        membership_valid: _valid, membership_status: _status,
        membership_check_status: _check, membership_expires: _expires,
        occupancy_id: _occupancy,
        avatar_url: _avatar, verified_by: _vb, entry_id: _eid,
        current_chips: _chips, last_chip_count_at: _chipAt,
        time_allocated_minutes: _timeAlloc, time_added_minutes: _timeAdd,
        has_time_clock: _hasClock, paused_at: _pausedAt, total_paused_minutes: _pausedMin,
        rebuy_count: _rebuys, addon_taken: _addon, bounties_collected: _bounties,
        amount_usd: _amtUsd, note: _note, notes: _notes,
        member_time_balance_minutes: _mtb, earned_tier: _tier, ...publicView
    } = deviceView;
    return {
        ...publicView,
        // No row id for a stranger: a stable per-seat key keeps list rendering steady.
        session_id: `seat-${player.table_number}-${player.seat_number}`,
        player_name: shortDisplayName(player.player_name),
        membership_tier: null,
    };
}

function wrongScope(res, code, message) {
    return res.status(403).json({ success: false, error: { code, message } });
}

// Only the columns the tablet actually renders, plus the pause/status columns the
// billing maths & seat badges need. `select('*')` also dragged rate_per_hour,
// total_charge, amount_paid and ended_by to an unauthenticated kiosk on every poll.
const SESSION_COLUMNS = [
    'id', 'member_id', 'player_name', 'table_number', 'seat_number',
    'status', 'missed_blinds',
    'membership_tier', 'member_number', 'time_allocated_minutes',
    'time_added_minutes', 'started_at', 'paused_at', 'total_paused_minutes',
    'current_chips', 'last_chip_count_at'
].join(', ');

const TABLET_VENUE_SETTINGS_SELECT = [
    'venue_type',
    'time_billing_rate',
    'auto_comp_rate',
    'call_timeout_minutes',
    'club_logo_url',
    'tablet_ops:desk_customization->tablet_ops',
    'table_house_rules:desk_customization->tc_config->table_house_rules',
    'tc_tablet_pings:desk_customization->tc_config->tablet_pings',
    'legacy_tablet_pings:desk_customization->tablet_pings',
    'floor_directives:desk_customization->floor_directives',
    'tournament_tools:desk_customization->tournament_tools',
    // The room's saved dealer down length, so the tablet's dealer timer turns
    // red at the same minute Dealer Rotation calls the push late.
    'dealer_rotation:desk_customization->dealer_rotation',
].join(', ');

function extractTabletDeskProjection(venueSettings) {
    if (!venueSettings || typeof venueSettings !== 'object') return null;
    const legacyDesk =
        venueSettings.desk_customization &&
        typeof venueSettings.desk_customization === 'object' &&
        !Array.isArray(venueSettings.desk_customization)
            ? venueSettings.desk_customization
            : null;
    const legacyTc =
        legacyDesk?.tc_config &&
        typeof legacyDesk.tc_config === 'object' &&
        !Array.isArray(legacyDesk.tc_config)
            ? legacyDesk.tc_config
            : null;
    return {
        tablet_ops: venueSettings.tablet_ops ?? legacyDesk?.tablet_ops ?? null,
        tablet_pings: venueSettings.legacy_tablet_pings ?? legacyDesk?.tablet_pings ?? null,
        floor_directives: venueSettings.floor_directives ?? legacyDesk?.floor_directives ?? null,
        tournament_tools: venueSettings.tournament_tools ?? legacyDesk?.tournament_tools ?? null,
        tc_config: {
            table_house_rules: venueSettings.table_house_rules ?? legacyTc?.table_house_rules ?? null,
            tablet_pings: venueSettings.tc_tablet_pings ?? legacyTc?.tablet_pings ?? null,
        },
    };
}

const ANNOUNCEMENT_PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
const OUTGOING_MOVE_WINDOW_MS = 15 * 60 * 1000;
const RUNNER_REQUEST_TYPES = new Set(['rebuy_runner', 'addon_runner']);
const SEAT_HOLD_TAG_RE = /\[SEAT_HOLD:T(\d+)(?::S(\d+))?\]/i;
const MUST_MOVE_TAG_RE = /\[MUST_MOVE(?::|\])|must[\s_-]?move/i;
const VALID_CAMERA_PERMISSIONS = new Set(['granted', 'denied', 'prompt', 'unavailable', 'unknown']);
const VALID_SYNC_MODES = new Set(['live', 'polling', 'offline']);
const APP_VERSION_RE = /^[a-zA-Z0-9._+-]{1,32}$/;

export const DEFAULT_TABLET_OPS = Object.freeze({
    default_tablet_language: 'en',
    idle_tablet_dim_minutes: 15,
    auto_print_seat_ticket: false,
    unverified_alert_minutes: 10,
});

function clampBoundedInt(raw, min, max, fallback) {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    const rounded = Math.round(n);
    if (rounded < min || rounded > max) return fallback;
    return rounded;
}

/**
 * Extract the display-safe `tablet_ops` subset from `desk_customization.tablet_ops`.
 */
export function normalizeTabletOps(deskCustomization) {
    const raw = deskCustomization && typeof deskCustomization === 'object' && !Array.isArray(deskCustomization)
        ? (deskCustomization.tablet_ops && typeof deskCustomization.tablet_ops === 'object' && !Array.isArray(deskCustomization.tablet_ops)
            ? deskCustomization.tablet_ops
            : {})
        : {};
    const lang = String(raw.default_tablet_language || '').trim().toLowerCase();
    return {
        table_background: tabletBackground(raw.table_background),
        table_theme: tabletTheme(raw.table_theme),
        default_tablet_language: lang === 'es' ? 'es' : 'en',
        idle_tablet_dim_minutes: clampBoundedInt(raw.idle_tablet_dim_minutes, 5, 120, DEFAULT_TABLET_OPS.idle_tablet_dim_minutes),
        auto_print_seat_ticket: raw.auto_print_seat_ticket === true,
        unverified_alert_minutes: clampBoundedInt(raw.unverified_alert_minutes, 3, 60, DEFAULT_TABLET_OPS.unverified_alert_minutes),
    };
}

function normalizeStakesKey(stakes) {
    return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

// Display heartbeat throttle. Every tablet in the room polls this route every
// 10 seconds and each poll used to fire an unconditional upsert into
// commander_table_displays: 20 tablets is 120 row writes a minute, plus WAL and
// index churn and the autovacuum that follows, purely to record "still here".
//
// The freshness consumers (pages/api/displays/status.js line 53 and
// pages/commander/table-tablets.js line 1430) both call a device online when
// last_heartbeat is inside 120 seconds, so a 30 second write cadence keeps the
// status accurate to well inside a minute.
//
// Two layers, because an in-process map alone is not enough: requests from one
// tablet can land on several Lambda instances, and each of those would think it
// was the first to write.
//   Layer 1 (this map): if THIS instance wrote for the device inside 30
//     seconds, skip the query entirely - no round trip at all.
//   Layer 2 (HEARTBEAT_MODE_REFRESH below): otherwise send an UPDATE carrying
//     `last_heartbeat < now - 30s`, so an instance that did not write still
//     cannot re-write a heartbeat another instance just refreshed. A no-op
//     UPDATE is an index probe and no row version, which is the cost we are
//     actually trying to remove.
// A device this process has never seen gets the full upsert, which is what
// registers the row in the first place.
const HEARTBEAT_MIN_INTERVAL_MS = 30 * 1000;
const HEARTBEAT_MODE_SKIP = 'skip';
const HEARTBEAT_MODE_REGISTER = 'register';
const HEARTBEAT_MODE_REFRESH = 'refresh';
const _heartbeatAt = new Map();
const _lastTelemetryByDevice = new Map();

function claimHeartbeat(deviceId) {
    const now = Date.now();
    const last = _heartbeatAt.get(deviceId);
    if (last && now - last < HEARTBEAT_MIN_INTERVAL_MS) return HEARTBEAT_MODE_SKIP;
    if (_heartbeatAt.size > 500) _heartbeatAt.clear();
    _heartbeatAt.set(deviceId, now);
    return last ? HEARTBEAT_MODE_REFRESH : HEARTBEAT_MODE_REGISTER;
}

function readHeaderCaseInsensitive(headers, name) {
    if (!headers || typeof headers !== 'object') return undefined;
    if (headers[name] !== undefined) return headers[name];
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === lower) return v;
    }
    return undefined;
}

function parseBoolParam(raw) {
    if (raw === true || raw === 1) return true;
    if (raw === false || raw === 0) return false;
    if (typeof raw !== 'string') return null;
    const s = raw.trim().toLowerCase();
    if (s === '1' || s === 'true' || s === 'yes') return true;
    if (s === '0' || s === 'false' || s === 'no') return false;
    return null;
}

/**
 * Extract optional battery telemetry from query params or request headers.
 * Clamps valid numeric battery_pct to integer 0..100; ignores missing/non-numeric inputs.
 */
export function parseBatteryTelemetry(req) {
    const q = req?.query || {};
    const h = req?.headers || {};
    const rawPct = q.battery_pct !== undefined && q.battery_pct !== ''
        ? q.battery_pct
        : readHeaderCaseInsensitive(h, 'x-tablet-battery-pct');
    const rawCharging = q.battery_charging !== undefined && q.battery_charging !== ''
        ? q.battery_charging
        : q.is_charging !== undefined && q.is_charging !== ''
            ? q.is_charging
            : (readHeaderCaseInsensitive(h, 'x-tablet-charging') ?? readHeaderCaseInsensitive(h, 'x-tablet-battery-charging'));

    let battery_pct = null;
    if (rawPct !== undefined && rawPct !== null && String(rawPct).trim() !== '') {
        const parsed = Number(rawPct);
        if (Number.isFinite(parsed)) {
            battery_pct = Math.max(0, Math.min(100, Math.round(parsed)));
        }
    }
    const is_charging = parseBoolParam(rawCharging);
    return {
        hasBattery: battery_pct !== null || is_charging !== null,
        battery_pct,
        is_charging,
    };
}

/**
 * Extract all 6 live tablet telemetry fields from query params or `x-tablet-*` headers:
 * `battery_pct`, `battery_charging`, `wake_lock`, `camera_permission`, `sync_mode`, `app_version`.
 */
export function parseTabletTelemetry(req) {
    const battery = parseBatteryTelemetry(req);
    const q = req?.query || {};
    const h = req?.headers || {};

    const rawWakeLock = q.wake_lock !== undefined && q.wake_lock !== ''
        ? q.wake_lock
        : readHeaderCaseInsensitive(h, 'x-tablet-wake-lock');
    const wake_lock = parseBoolParam(rawWakeLock);

    const rawCam = q.camera_permission !== undefined && q.camera_permission !== ''
        ? q.camera_permission
        : readHeaderCaseInsensitive(h, 'x-tablet-camera-permission');
    const normCam = typeof rawCam === 'string' ? rawCam.trim().toLowerCase() : '';
    const camera_permission = VALID_CAMERA_PERMISSIONS.has(normCam) ? normCam : null;

    const rawSync = q.sync_mode !== undefined && q.sync_mode !== ''
        ? q.sync_mode
        : readHeaderCaseInsensitive(h, 'x-tablet-sync-mode');
    const normSync = typeof rawSync === 'string' ? rawSync.trim().toLowerCase() : '';
    const sync_mode = VALID_SYNC_MODES.has(normSync) ? normSync : null;

    const rawAppVer = q.app_version !== undefined && q.app_version !== ''
        ? q.app_version
        : readHeaderCaseInsensitive(h, 'x-tablet-app-version');
    const trimVer = typeof rawAppVer === 'string' ? rawAppVer.trim() : '';
    const app_version = trimVer && APP_VERSION_RE.test(trimVer) ? trimVer : null;

    const rawCamMetrics = q.camera_metrics !== undefined && q.camera_metrics !== ''
        ? q.camera_metrics
        : readHeaderCaseInsensitive(h, 'x-tablet-camera-metrics');
    let camera_metrics = null;
    if (typeof rawCamMetrics === 'string' && rawCamMetrics.trim()) {
        const parts = rawCamMetrics.trim().split(',');
        if (parts.length === 5) {
            const nums = parts.map((p) => Number(p));
            if (nums.every((n) => Number.isFinite(n) && n >= 0)) {
                const nd = Math.min(100000, Math.round(nums[0]));
                const wd = Math.min(100000, Math.round(nums[1]));
                const avg = Math.min(60000, Math.round(nums[2]));
                const last = Math.min(60000, Math.round(nums[3]));
                const err = Math.min(10000, Math.round(nums[4]));
                if (nd > 0 || wd > 0 || err > 0) {
                    camera_metrics = {
                        native_decodes: nd,
                        wasm_decodes: wd,
                        avg_decode_ms: avg,
                        last_decode_ms: last,
                        error_count: err,
                    };
                }
            }
        }
    }

    const hasTelemetry = battery.hasBattery
        || wake_lock !== null
        || camera_permission !== null
        || camera_metrics !== null
        || sync_mode !== null
        || app_version !== null;

    return {
        hasTelemetry,
        hasBattery: battery.hasBattery,
        battery_pct: battery.battery_pct,
        battery_charging: battery.is_charging,
        is_charging: battery.is_charging,
        wake_lock,
        camera_permission,
        camera_metrics,
        sync_mode,
        app_version,
    };
}

function didTelemetryChangeSignificantly(deviceId, telemetry) {
    if (!deviceId || !telemetry?.hasTelemetry) return false;
    const prev = _lastTelemetryByDevice.get(deviceId);
    if (!prev) return true;
    if (telemetry.battery_charging !== null && telemetry.battery_charging !== prev.battery_charging) return true;
    if (telemetry.battery_pct !== null) {
        if (prev.battery_pct === null) return true;
        if ((prev.battery_pct <= 15) !== (telemetry.battery_pct <= 15)) return true;
        if (Math.abs(telemetry.battery_pct - prev.battery_pct) >= 2) return true;
    }
    if (telemetry.wake_lock !== null && telemetry.wake_lock !== prev.wake_lock) return true;
    if (telemetry.camera_permission !== null && telemetry.camera_permission !== prev.camera_permission) return true;
    if (telemetry.camera_metrics) {
        const pcm = prev.camera_metrics;
        if (!pcm || pcm.error_count !== telemetry.camera_metrics.error_count
            || pcm.native_decodes !== telemetry.camera_metrics.native_decodes
            || pcm.wasm_decodes !== telemetry.camera_metrics.wasm_decodes) {
            return true;
        }
    }
    if (telemetry.sync_mode !== null && telemetry.sync_mode !== prev.sync_mode) return true;
    if (telemetry.app_version !== null && telemetry.app_version !== prev.app_version) return true;
    return false;
}

function recordTelemetrySnapshot(deviceId, telemetry) {
    if (!deviceId || !telemetry?.hasTelemetry) return;
    if (_lastTelemetryByDevice.size > 500) _lastTelemetryByDevice.clear();
    const prev = _lastTelemetryByDevice.get(deviceId) || {};
    _lastTelemetryByDevice.set(deviceId, {
        battery_pct: telemetry.battery_pct !== null ? telemetry.battery_pct : (prev.battery_pct ?? null),
        battery_charging: telemetry.battery_charging !== null ? telemetry.battery_charging : (prev.battery_charging ?? null),
        wake_lock: telemetry.wake_lock !== null ? telemetry.wake_lock : (prev.wake_lock ?? null),
        camera_permission: telemetry.camera_permission !== null ? telemetry.camera_permission : (prev.camera_permission ?? null),
        camera_metrics: telemetry.camera_metrics || prev.camera_metrics || null,
        sync_mode: telemetry.sync_mode !== null ? telemetry.sync_mode : (prev.sync_mode ?? null),
        app_version: telemetry.app_version !== null ? telemetry.app_version : (prev.app_version ?? null),
    });
}

/**
 * Resolve the latest table ping timestamp recorded by `PATCH /api/dealer/device-token`.
 * Matches `desk_customization.tc_config.tablet_pings[String(tableNum)]` (with fallback
 * to `desk_customization.tablet_pings[String(tableNum)]`).
 */
export function resolveTablePing(deskCustomization, tableNum, pairingId = null) {
    if (!deskCustomization || typeof deskCustomization !== 'object') return null;
    const tcPings = deskCustomization.tc_config && typeof deskCustomization.tc_config === 'object'
        ? deskCustomization.tc_config.tablet_pings
        : null;
    const rawMap = (tcPings && typeof tcPings === 'object' && !Array.isArray(tcPings))
        ? tcPings
        : (deskCustomization.tablet_pings && typeof deskCustomization.tablet_pings === 'object' && !Array.isArray(deskCustomization.tablet_pings)
            ? deskCustomization.tablet_pings
            : null);
    if (!rawMap) return null;
    const entry = rawMap[String(tableNum)];
    if (!entry || typeof entry !== 'object') return null;
    if (pairingId && entry.device_id && String(entry.device_id) !== String(pairingId)) {
        return null;
    }
    const ts = typeof entry.ping_requested_at === 'string' ? entry.ping_requested_at.trim() : '';
    return ts || null;
}

async function lookupReassignedTableBestEffort(supabase, rawToken, reason) {
    if (reason !== 'device' && reason !== 'table') return null;
    if (!rawToken || typeof rawToken !== 'string') return null;
    const parsed = parseDeviceCredential(rawToken);
    if (parsed?.credential?.kind !== 'tablet') return null;
    const { venue_id: credVenueId, pairing_id: pairingId, table_number: credTable } = parsed.credential;
    try {
        const { data, error } = await supabase
            .from('commander_audit_logs')
            .select('metadata, created_at')
            .eq('venue_id', credVenueId)
            .eq('action', 'reassign_table_tablet')
            .eq('target_type', 'commander_device')
            .order('created_at', { ascending: false })
            .limit(5);
        if (error || !Array.isArray(data)) return null;
        const match = data.find((row) => {
            const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : null;
            if (!meta) return false;
            // A table can have several independent pairings. Only table-wide
            // reassignments may fall back to matching the source table.
            if (reason === 'device') return meta.revoked_device_id === pairingId;
            return !meta.revoked_device_id && Number(meta.from_table) === Number(credTable)
                && Date.parse(row.created_at) >= parsed.credential.issued_at;
        });
        const dest = Number(match?.metadata?.to_table);
        return Number.isInteger(dest) && dest > 0 ? dest : null;
    } catch {
        return null;
    }
}

export default async function handler(req, res) {
  try {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!applyRateLimit(req, res, LIMITS.read)) return;

      if (req.method !== 'GET') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      const { table } = req.query;
      let { venue_id } = req.query;

      if (!table) {
          return res.status(400).json({ success: false, error: 'table parameter is required' });
      }

      const tableNum = parseInt(table, 10);
      if (!Number.isInteger(tableNum) || tableNum < 1) {
          return res.status(400).json({ success: false, error: 'Valid Table Number Is Required' });
      }

      // Who is asking. A refused device credential is told so (it must be
      // paired again); it is never quietly served as a stranger.
      const caller = await resolveFloorCaller(req, getSupabase());
      if (caller.kind === 'error') {
          const isRevoked = caller.error?.code === 'DEVICE_CREDENTIAL_REVOKED';
          if (isRevoked) {
              const rawHeader = req.headers?.[DEVICE_CREDENTIAL_HEADER];
              const rawToken = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
              const reassignedToTable = await lookupReassignedTableBestEffort(getSupabase(), rawToken, caller.revokeReason);
              return res.status(caller.error.status).json({
                  success: false,
                  code: 'device_revoked',
                  revoked: true,
                  reassigned_to_table: reassignedToTable,
                  error: {
                      ...caller.error,
                      ...(reassignedToTable !== null ? { reassigned_to_table: reassignedToTable } : {}),
                  },
              });
          }
          return res.status(caller.error.status).json({ success: false, error: caller.error });
      }
      // Venue-bound lobby and TV credentials may only read the minimized
      // roster. They never become table credentials by supplying a table number.
      const view = caller.kind === 'staff' ? VIEW_STAFF
          : caller.kind === 'device' && caller.device.kind === 'tablet' ? VIEW_DEVICE : VIEW_PUBLIC;
      const trusted = view !== VIEW_PUBLIC;
      if (caller.kind === 'staff' || caller.kind === 'device') {
          // The room is the credential's room. A request naming another room
          // is refused, never answered from the query string.
          if (venue_id !== undefined && venue_id !== null && venue_id !== ''
              && String(venue_id) !== String(caller.venue_id)) {
              return wrongScope(res, 'WRONG_VENUE', 'Table Belongs To A Different Venue');
          }
          venue_id = caller.venue_id;
          if (caller.kind === 'device' && caller.device.kind === 'tablet'
              && caller.device.table_number !== tableNum) {
              return wrongScope(res, 'WRONG_TABLE', 'This Tablet Is Paired With A Different Table');
          }
      }

      try {
          // 1. Get table details
          let tableQuery = getSupabase()
              .from('commander_tables')
              .select('id, venue_id, table_number, table_name, max_seats, status, mode, table_purpose, game_type, stakes, tournament_id')
              .eq('table_number', tableNum);

          if (venue_id) {
              tableQuery = tableQuery.eq('venue_id', venue_id);
          }

          // No venue named: this used to answer with whichever room's table
          // came first, so a tablet opened without its venue could show
          // another card room's players (found 2026-12-07). It is answered
          // only when exactly one room has a table with this number.
          const { data: tableRows, error: tableError } = await tableQuery.limit(venue_id ? 1 : 2);
          if (tableError) throw tableError;
          if (!venue_id && (tableRows || []).length > 1) {
              return res.status(400).json({
                  success: false,
                  error: { code: 'VENUE_REQUIRED', message: 'Open This Tablet From Its Room Link So It Knows Which Room It Is In' },
              });
          }
          const tableData = (tableRows || [])[0] || null;

          // Resolve venue_id from table if not provided
          const resolvedVenueId = venue_id || tableData?.venue_id || null;

          // Everything below depends only on the table row we just read, so it
          // all goes out in ONE batch. This route used to await ten queries
          // back to back (venue settings, sessions, rotation, dealer, venue
          // name, promotions, announcements, heartbeat, tournament entries),
          // which meant every kiosk paid ten Supabase round trips per poll even
          // though nine of them could have run at the same time.
          const noRows = { data: null, error: null };

          const isTournamentTable = isTournamentTableRow(tableData);
          const hasLinkedTournament = isTournamentTable && Boolean(tableData?.tournament_id);
          const isPreviewRequest = String(req.query?.preview || '') === '1';
          // Only a tablet presenting its own credential (non-preview) is a paired device.
          // Each issuance has a separate display row, including two tablets at one table.
          const pairedDevice = caller.kind === 'device' && caller.device.kind === 'tablet' && tableData && !isPreviewRequest;
          const heartbeatDeviceId = pairedDevice
              ? `paired-${resolvedVenueId}-table-${tableNum}-v${caller.device.version}-${caller.device.pairing_id}-${caller.device.issued_at}`
              : null;
          const telemetry = pairedDevice
              ? parseTabletTelemetry(req)
              : {
                  hasTelemetry: false,
                  hasBattery: false,
                  battery_pct: null,
                  battery_charging: null,
                  is_charging: null,
                  wake_lock: null,
                  camera_permission: null,
                  camera_metrics: null,
                  sync_mode: null,
                  app_version: null,
              };
          const telemetryChanged = heartbeatDeviceId ? didTelemetryChangeSignificantly(heartbeatDeviceId, telemetry) : false;
          let heartbeatMode = heartbeatDeviceId
              ? claimHeartbeat(heartbeatDeviceId)
              : HEARTBEAT_MODE_SKIP;
          if (heartbeatDeviceId && telemetryChanged && heartbeatMode === HEARTBEAT_MODE_SKIP) {
              heartbeatMode = HEARTBEAT_MODE_REFRESH;
          }
          const heartbeatNow = new Date().toISOString();
          const heartbeatStaleBefore = new Date(Date.now() - HEARTBEAT_MIN_INTERVAL_MS).toISOString();

          const runHeartbeatWrite = async () => {
              if (!heartbeatDeviceId || heartbeatMode === HEARTBEAT_MODE_SKIP) return noRows;
              let mergedConfig = null;
              if (telemetry.hasTelemetry) {
                  const { data: existingDisplay, error: cfgReadErr } = await getSupabase()
                      .from('commander_table_displays')
                      .select('config')
                      .eq('device_id', heartbeatDeviceId)
                      .eq('venue_id', resolvedVenueId)
                      .maybeSingle();
                  if (cfgReadErr) {
                      // Never overwrite existing config with {} when a transient read fails.
                      console.warn('[tablet-data] Existing display config read warning (skipping config write):', cfgReadErr.message || cfgReadErr);
                  } else {
                      const baseConfig = existingDisplay?.config && typeof existingDisplay.config === 'object' && !Array.isArray(existingDisplay.config)
                          ? existingDisplay.config
                          : {};
                      const prevTelemetry = baseConfig.telemetry && typeof baseConfig.telemetry === 'object' && !Array.isArray(baseConfig.telemetry)
                          ? baseConfig.telemetry
                          : {};
                      const telemetryPatch = {
                          ...prevTelemetry,
                          ...(telemetry.battery_pct !== null ? { battery_pct: telemetry.battery_pct } : {}),
                          ...(telemetry.battery_charging !== null ? { battery_charging: telemetry.battery_charging } : {}),
                          ...(telemetry.wake_lock !== null ? { wake_lock: telemetry.wake_lock } : {}),
                          ...(telemetry.camera_permission !== null ? { camera_permission: telemetry.camera_permission } : {}),
                          ...(telemetry.camera_metrics ? { camera_metrics: telemetry.camera_metrics } : {}),
                          ...(telemetry.sync_mode !== null ? { sync_mode: telemetry.sync_mode } : {}),
                          ...(telemetry.app_version !== null ? { app_version: telemetry.app_version } : {}),
                          telemetry_at: heartbeatNow,
                      };
                      mergedConfig = {
                          ...baseConfig,
                          telemetry: telemetryPatch,
                          ...(telemetry.battery_pct !== null ? { battery_pct: telemetry.battery_pct, battery_level: telemetry.battery_pct } : {}),
                          ...(telemetry.battery_charging !== null ? { is_charging: telemetry.battery_charging, battery_charging: telemetry.battery_charging } : {}),
                          ...(telemetry.wake_lock !== null ? { wake_lock: telemetry.wake_lock } : {}),
                          ...(telemetry.camera_permission !== null ? { camera_permission: telemetry.camera_permission } : {}),
                          ...(telemetry.camera_metrics ? { camera_metrics: telemetry.camera_metrics } : {}),
                          ...(telemetry.sync_mode !== null ? { sync_mode: telemetry.sync_mode } : {}),
                          ...(telemetry.app_version !== null ? { app_version: telemetry.app_version } : {}),
                          ...(telemetry.hasBattery ? { battery_reported_at: heartbeatNow } : {}),
                          telemetry_at: heartbeatNow,
                      };
                  }
              }

              if (heartbeatMode === HEARTBEAT_MODE_REGISTER) {
                  return getSupabase()
                      .from('commander_table_displays')
                      .upsert({
                          device_id: heartbeatDeviceId,
                          venue_id: resolvedVenueId,
                          device_name: `Table ${tableNum} Tablet`,
                          device_type: 'tablet',
                          is_online: true,
                          last_heartbeat: heartbeatNow,
                          ...(mergedConfig ? { config: mergedConfig } : {}),
                      }, {
                          onConflict: 'device_id',
                          ignoreDuplicates: false,
                      });
              }

              let updateQuery = getSupabase()
                  .from('commander_table_displays')
                  .update({
                      is_online: true,
                      last_heartbeat: heartbeatNow,
                      ...(mergedConfig ? { config: mergedConfig } : {}),
                  })
                  .eq('device_id', heartbeatDeviceId)
                  .eq('venue_id', resolvedVenueId);
              if (!telemetryChanged) {
                  updateQuery = updateQuery.lt('last_heartbeat', heartbeatStaleBefore);
              }
              return updateQuery;
          };

          // No room resolved means no room's rows: an unscoped read here would
          // answer with every room's players at this table number.
          const withVenue = (q) => (resolvedVenueId ? q.eq('venue_id', resolvedVenueId) : Promise.resolve(noRows));
          const venueTimeZone = resolvedVenueId
              ? await fetchVenueTimeZone(getSupabase(), resolvedVenueId)
              : undefined;
          const todayStartIso = businessDayStartISO(new Date(), venueTimeZone);

          let [ // eslint-disable-line prefer-const
              venueSettingsRes,
              sessionsRes,
              rotationRes,
              venueRes,
              tournamentRes,
              stringTablesRes,
              promoRes,
              announcementRes,
              tournamentEntriesRes,
              outgoingMovesRes,
              highHandsRes,
              waitlistRes,
              calledWaitlistRes,
              heldTableSeatsRes,
              tableGamesRes,
              runnerRequestsRes,
              dealerRequestsRes,
              floorCallRes,
              serviceRes,
              heartbeatRes,
              absentTimersRes,
              pitSettingsRes
          ] = await Promise.all([
              resolvedVenueId
                  ? getSupabase()
                      .from('commander_venue_settings')
                      .select(TABLET_VENUE_SETTINGS_SELECT)
                      .eq('venue_id', resolvedVenueId)
                      .maybeSingle()
                  : Promise.resolve(noRows),
              isTournamentTable ? Promise.resolve(noRows) : withVenue(
                  getSupabase()
                      .from('commander_table_sessions')
                      .select(SESSION_COLUMNS)
                      .eq('table_number', tableNum)
                      .in('status', ['active', 'paused', 'meal_break'])
                      .order('seat_number', { ascending: true })
              ),
              withVenue(
                  getSupabase()
                      .from('commander_dealer_rotations')
                      .select('id, dealer_id, dealer_name, table_number, started_at')
                      .eq('table_number', tableNum)
                      .is('ended_at', null)
                      .order('started_at', { ascending: false })
                      .limit(1)
              ),
              resolvedVenueId
                  ? getSupabase()
                      .from('poker_venues')
                      .select('name, logo_url, venue_type')
                      .eq('id', resolvedVenueId)
                      .maybeSingle()
                  : Promise.resolve(noRows),
              hasLinkedTournament
                  ? getSupabase()
                      .from('commander_tournaments')
                      .select('id, name, buyin_amount, buyin_fee, bounty_amount, settings, tournament_type')
                      .eq('id', tableData.tournament_id)
                      .eq('venue_id', resolvedVenueId)
                      .maybeSingle()
                  : Promise.resolve(noRows),
              hasLinkedTournament
                  ? getSupabase().from('commander_tables')
                      .select('table_number, features')
                      .eq('venue_id', resolvedVenueId)
                      .eq('tournament_id', tableData.tournament_id)
                      .eq('mode', 'tournament')
                  : Promise.resolve(noRows),
              resolvedVenueId
                  ? getSupabase()
                      .from('commander_promotions')
                      .select('id, title:name, name, description, type:promotion_type, status')
                      .eq('venue_id', resolvedVenueId)
                      .eq('status', 'active')
                      .order('created_at', { ascending: false })
                      .limit(10)
                  : Promise.resolve(noRows),
              resolvedVenueId
                  ? getSupabase()
                      .from('commander_club_announcements')
                      .select('id, title, message, type, priority, starts_at, expires_at, created_at')
                      .eq('venue_id', resolvedVenueId)
                      .order('created_at', { ascending: false })
                      .limit(15)
                  : Promise.resolve(noRows),
              hasLinkedTournament
                  ? getSupabase()
                      .from('commander_tournament_entries')
                      .select('id, player_name, player_id, table_number, seat_number, current_chips, status, metadata, rebuy_count, addon_taken, bounties_collected, payment_method, cashier_staff_id')
                      .eq('tournament_id', tableData.tournament_id)
                      .eq('table_number', tableNum)
                      // SEAT OCCUPANCY: LIVE_SEAT_STATUSES ('registered', 'seated', 'active')
                      // shows every player holding a chair, including pre-verified cage-seated players.
                      // 'bagged' excluded on purpose - they hold no chair.
                      .in('status', LIVE_SEAT_STATUSES)
                      .order('seat_number', { ascending: true })
                  : Promise.resolve(noRows),
              hasLinkedTournament
                  ? (() => {
                      const q = getSupabase()
                          .from('commander_tournament_entries')
                          .select('id, player_name, table_number, seat_number, status, metadata, payment_method, cashier_staff_id')
                          .eq('tournament_id', tableData.tournament_id)
                          .in('status', LIVE_SEAT_STATUSES);
                      const filtered = typeof q?.not === 'function'
                          ? q.not('metadata->>incoming_move', 'is', null)
                          : q;
                      return filtered.limit(200);
                  })()
                  : Promise.resolve(noRows),
              resolvedVenueId
                  ? getSupabase()
                      .from('commander_high_hands')
                      .select('id, player_name, notes, cards, hand_rank, prize_amount, table_number, verified_at, created_at')
                      .eq('venue_id', resolvedVenueId)
                      .not('verified_at', 'is', null)
                      .not('status', 'in', '("rejected","voided")')
                      .gte('created_at', todayStartIso)
                      .order('created_at', { ascending: false })
                      .limit(25)
                  : Promise.resolve(noRows),
              resolvedVenueId && !isTournamentTable
                  ? getSupabase()
                      .from('commander_waitlist')
                      .select('id, game_type, stakes')
                      .eq('venue_id', resolvedVenueId)
                      .eq('status', 'waiting')
                      .limit(200)
                  : Promise.resolve(noRows),
              resolvedVenueId && !isTournamentTable
                  ? getSupabase()
                      .from('commander_waitlist')
                      .select('id, player_name, game_id, game_type, stakes, status, notes, call_expires_at, hold_expires_at, last_called_at')
                      .eq('venue_id', resolvedVenueId)
                      .eq('status', 'called')
                      .limit(100)
                  : Promise.resolve(noRows),
              resolvedVenueId && !isTournamentTable
                  ? getSupabase()
                      .from('commander_table_seats')
                      .select('table_number, seat_number, status, player_name, away_status, away_since, seated_at')
                      .eq('venue_id', resolvedVenueId)
                      .eq('table_number', tableNum)
                      .eq('status', 'reserved')
                      .limit(20)
                  : Promise.resolve(noRows),
              resolvedVenueId && !isTournamentTable && tableData?.id
                  ? getSupabase()
                      .from('commander_games')
                      // This table's games, and every feeder game of the room: enough to tell, with no
                      // further read, whether this table is a feeder or a table that feeders move to.
                      .select('id, table_id, is_must_move, parent_game_id')
                      .eq('venue_id', resolvedVenueId)
                      .or(`table_id.eq.${tableData.id},parent_game_id.not.is.null`)
                      .in('status', ['waiting', 'running'])
                      .limit(80)
                  : Promise.resolve(noRows),
              resolvedVenueId && hasLinkedTournament
                  ? getSupabase()
                      .from('commander_service_requests')
                      .select('id, request_type, status, details, created_at')
                      .eq('venue_id', resolvedVenueId)
                      .eq('request_type', 'chips')
                      .in('status', ['pending', 'acknowledged', 'in_progress'])
                      .eq('details->>table_number', String(tableNum))
                      .eq('details->>tournament_id', String(tableData.tournament_id))
                      .order('created_at', { ascending: false })
                      .limit(50)
                  : Promise.resolve(noRows),
              (pairedDevice || caller.kind === 'staff') && tableData && !isPreviewRequest
                  ? getSupabase().from('commander_floor_calls')
                      .select('id,reason,status,created_at')
                      .eq('venue_id', resolvedVenueId).eq('table_number', tableNum)
                      .in('reason', Object.keys(DEALER_REQUESTS)).in('status', Object.keys(OPEN_REQUESTS))
                      .order('created_at', { ascending: false }).limit(30)
                  : Promise.resolve(noRows),
              pairedDevice
                  ? getSupabase().from('commander_floor_calls')
                      .select('id,status,created_at')
                      .eq('venue_id', resolvedVenueId).eq('table_number', tableNum)
                      .eq('reason', 'floor_request').order('created_at', { ascending: false }).limit(1)
                  : Promise.resolve(noRows),
              pairedDevice
                  ? getSupabase().from('commander_service_requests')
                      .select('id,request_type,status,created_at')
                      .eq('venue_id', resolvedVenueId)
                      .eq('details->>source', 'table_tablet')
                      .eq('details->>table_number', String(tableNum))
                      .order('created_at', { ascending: false }).limit(3)
                  : Promise.resolve(noRows),
              runHeartbeatWrite(),
              resolvedVenueId && !isTournamentTable
                  ? getSupabase()
                      .from('commander_table_absent_timers')
                      .select('id, venue_id, table_number, seat_number, member_id, player_id, player_name, absence_rank, is_third_man_walking, allowed_minutes, started_at, due_at, status, seal_bag_id, created_at')
                      .eq('venue_id', resolvedVenueId)
                      .eq('table_number', tableNum)
                      .eq('status', 'away')
                      .order('due_at', { ascending: true })
                      .limit(20)
                  : Promise.resolve(noRows),
              resolvedVenueId
                  ? getSupabase()
                      .from('commander_venue_settings')
                      .select('bomb_pot_config, third_man_walking_meal_minutes, third_man_walking_limit_minutes')
                      .eq('venue_id', resolvedVenueId)
                      .maybeSingle()
                  : Promise.resolve(noRows)
          ].map(p => Promise.resolve(p).catch(e => {
              // One failing side query must never take the whole tablet down.
              console.warn('[tablet-data] Sub-query failed:', e?.message || e);
              return { data: null, error: e };
          })));

          if (heartbeatRes?.error) {
              _heartbeatAt.delete(heartbeatDeviceId);
              console.warn('[tablet-data] Heartbeat write failed:', heartbeatRes.error.message || heartbeatRes.error);
          } else if (heartbeatDeviceId && telemetry.hasTelemetry) {
              recordTelemetrySnapshot(heartbeatDeviceId, telemetry);
          }

          // 1b. Venue settings for mode detection
          const venueSettings = venueSettingsRes.data || null;
          if (venueRes.error || venueSettingsRes.error) {
              return res.status(503).json({ success: false, error: {
                  code: 'TABLE_POLICY_UNAVAILABLE', message: 'Unable To Check Venue Membership And Time Policy',
              } });
          }
          const policy = tableVenuePolicy(venueRes.data, venueSettings);
          const venueType = policy.venue_type;

          // 2. Active player sessions + live prepaid card balances for seated members
          // Seat occupancy is authoritative. A failed read must not look like
          // an empty table to tablets replacing their last confirmed roster.
          const unavailable = (err) => {
              console.warn('[tablet-data] Roster lookup failed:', err?.message || 'Invalid roster');
              return res.status(503).json({
                  success: false,
                  error: { code: 'TABLE_ROSTER_UNAVAILABLE', message: 'Failed To Load Table Data' },
              });
          };
          const roster = isTournamentTable ? tournamentEntriesRes : sessionsRes;
          const requestedRoster = isTournamentTable ? hasLinkedTournament : Boolean(resolvedVenueId);
          if (roster.error || (requestedRoster && !Array.isArray(roster.data))) {
              return unavailable(roster.error);
          }
          // Only a paid player holds a seat on the tablet. If the event itself could not
          // be read, nobody is judged unpaid on a guess.
          if (hasLinkedTournament && tournamentRes.data) {
              const paid = (entry) => isTableSeatPaid(entry, tournamentRes.data);
              tournamentEntriesRes = { ...tournamentEntriesRes, data: (tournamentEntriesRes.data || []).filter(paid) };
              outgoingMovesRes = { ...outgoingMovesRes, data: (outgoingMovesRes.data || []).filter(paid) };
          }

          const sessions = sessionsRes.data || [];
          let seatOnlyPlayers = [];
          if (!isTournamentTable && resolvedVenueId) {
              const held = await fetchSeatOnlyPlayers(getSupabase(), {
                  venueId: resolvedVenueId,
                  tableNumber: tableNum,
                  sessionPlayers: sessions,
              });
              if (held.error) return unavailable(held.error);
              seatOnlyPlayers = held.players;
          }
          const sessionMemberIds = [...new Set(
              [...sessions, ...seatOnlyPlayers].map((s) => s?.member_id).filter(Boolean)
          )];
          const memberBalanceMap = new Map();
          const memberMap = new Map();
          let membershipCheckAvailable = true;
          const linkedProfiles = new Map();
          if (trusted && resolvedVenueId && sessionMemberIds.length > 0) {
              try {
                  const { data: memberRows, error: memberBalErr } = await getSupabase()
                      .from('commander_members')
                      .select(tableMemberColumns(policy))
                      .eq('venue_id', resolvedVenueId)
                      .in('id', sessionMemberIds);
                  if (memberBalErr) {
                      membershipCheckAvailable = false;
                      console.warn('[tablet-data] Member time balance lookup failed:', memberBalErr.message || memberBalErr);
                  } else if (Array.isArray(memberRows)) {
                      for (const row of memberRows) {
                          memberMap.set(row.id, row);
                          if (row?.user_id) linkedProfiles.set(row.id, row.user_id);
                          if (row?.id != null && typeof row.time_balance_minutes === 'number' && Number.isFinite(row.time_balance_minutes)) {
                              memberBalanceMap.set(String(row.id), row.time_balance_minutes);
                          }
                      }
                  } else membershipCheckAvailable = false;
              } catch (memberBalEx) {
                  membershipCheckAvailable = false;
                  console.warn('[tablet-data] Member time balance lookup exception:', memberBalEx?.message || memberBalEx);
              }
          }

          const isTableScopedCaller = trusted;
          const avatars = isTableScopedCaller ? await tableProfileAvatars(getSupabase(), isTournamentTable
              ? (tournamentEntriesRes.data || []).map(entry => entry.player_id)
              : [...linkedProfiles.values()]) : new Map();

          // Calculate time remaining for each session
          const now = new Date();
          const playersWithTime = (sessions || []).map(s => {
              const sessionStatus = s.status || 'active';

              return {
                  session_id: s.id,
                  current_chips: s.current_chips ?? null,
                  last_chip_count_at: s.last_chip_count_at || null,
                  member_id: s.member_id,
                  player_name: s.player_name,
                  avatar_url: avatars.get(linkedProfiles.get(s.member_id)),
                  table_number: s.table_number,
                  seat_number: s.seat_number,
                  status: sessionStatus,
                  session_status: sessionStatus,
                  paused_at: s.paused_at || null,
                  total_paused_minutes: s.total_paused_minutes || 0,
                  missed_blinds: s.missed_blinds || 0,
                  membership_tier: policy.membership_required ? (memberMap.get(s.member_id)?.membership_tier || s.membership_tier) : null,
                  ...(isTableScopedCaller ? tableMembershipFields(memberMap.get(s.member_id), policy, { available: membershipCheckAvailable, now }) : {}),
                  member_number: s.member_number,
                  member_time_balance_minutes: policy.cash_time_billing_required && s.member_id && memberBalanceMap.has(String(s.member_id))
                      ? memberBalanceMap.get(String(s.member_id))
                      : null,
                  time_allocated_minutes: policy.cash_time_billing_required ? s.time_allocated_minutes : null,
                  time_added_minutes: policy.cash_time_billing_required ? s.time_added_minutes : null,
                  started_at: s.started_at,
                  ...cashTableClockFields(s, policy, now),
              };
          });

          // 3. Get current dealer - handle both old and new schema
          let dealer = null;
          try {
              let rotationData = rotationRes.data;
              const rotationError = rotationRes.error;

              // A rotation read that failed shows "No Dealer". The old fallback
              // re-read the newest open rotation with no room or table filter,
              // which could put another room's dealer on this tablet.
              if (rotationError) {
                  console.warn('[dealer/tablet-data] rotation lookup failed:', rotationError.message || rotationError);
                  rotationData = null;
              }

              const rotation = rotationData?.[0] || null;

              if (rotation) {
                  // Fetch dealer details from the correct table
                  let dealerDetails = null;
                  if (rotation.dealer_id && !rotation.dealer_name) {
                      const { data: dealerRow, error: dealerRowErr } = await getSupabase()
                          .from('commander_dealers')
                          .select('id, name')
                          .eq('id', rotation.dealer_id)
                          .eq('venue_id', resolvedVenueId)
                          .maybeSingle();
                      if (dealerRowErr) console.error('[dealer/tablet-data] dealer details lookup failed:', dealerRowErr.message || dealerRowErr);
                      dealerDetails = dealerRow;
                  }

                  const dealerName = rotation.dealer_name || dealerDetails?.name || null;

                  // The signed-in dealer's picture travels with every tablet read,
                  // so a refresh never puts the placeholder portrait back.
                  // A signed-in staff screen or a paired table tablet gets it; the
                  // anonymous public view never does.
                  const dealerPhotoUrl = trusted && rotation.dealer_id
                      ? await dealerPortraitUrl(getSupabase(), { venueId: resolvedVenueId, dealerId: rotation.dealer_id })
                      : null;

                  // Never the employee id or skill rating: no tablet shows them.
                  dealer = trusted
                      ? {
                          id: rotation.dealer_id,
                          name: dealerName,
                          photo_url: dealerPhotoUrl,
                          started_at: rotation.started_at,
                          rotation_id: rotation.id,
                          down_minutes: normalizeDownMinutes(venueSettingsRes.data?.dealer_rotation?.down_minutes)
                      }
                      : {
                          name: dealerName ? shortDisplayName(dealerName, 'Dealer') : null,
                          started_at: rotation.started_at,
                          down_minutes: normalizeDownMinutes(venueSettingsRes.data?.dealer_rotation?.down_minutes)
                      };
              }
          } catch (e) {
              console.warn('Dealer rotation query failed:', e.message);
          }

          // 4. Venue name
          const venue_name = venueRes.data?.name || '';

          // 5. Active promotions for ticker
          const promotions = promoRes.data || [];

          // 6. Active announcements for ticker (filtered by starts_at/expires_at window, sorted by priority)
          const nowMs = now.getTime();
          const announcements = (announcementRes.data || [])
              .filter(a => {
                  if (a.starts_at && new Date(a.starts_at).getTime() > nowMs) return false;
                  if (a.expires_at && new Date(a.expires_at).getTime() < nowMs) return false;
                  return true;
              })
              .sort((a, b) => {
                  const pa = ANNOUNCEMENT_PRIORITY_RANK[(a.priority || 'normal').toLowerCase()] ?? 2;
                  const pb = ANNOUNCEMENT_PRIORITY_RANK[(b.priority || 'normal').toLowerCase()] ?? 2;
                  return pa - pb;
              })
              .slice(0, 8);

          const formatName = (name) => (trusted ? (name || 'Player') : shortDisplayName(name));

          // 6b. Current highest verified high hand today (single-source comparableHandScore)
          const rawHighHand = (highHandsRes.data || []).reduce(
              (best, h) => (comparableHandScore(h.hand_rank) > comparableHandScore(best?.hand_rank) ? h : best),
              null
          );
          const highHand = rawHighHand
              ? {
                  ...rawHighHand,
                  player_name: formatName(rawHighHand.player_name),
                  notes: stripPaidTag(rawHighHand.notes || ''),
                  hand_description: stripPaidTag(rawHighHand.notes || '') || rawHighHand.hand_rank || '',
              }
              : null;
          const highHandTicker = rawHighHand
              ? {
                  player_name: formatName(rawHighHand.player_name),
                  hand_rank: rawHighHand.hand_rank || stripPaidTag(rawHighHand.notes || '') || null,
                  prize_amount: rawHighHand.prize_amount != null ? Number(rawHighHand.prize_amount) : null,
                  ends_at: rawHighHand.ends_at || null,
                  created_at: rawHighHand.created_at || null,
              }
              : null;

          // 6c. Waiting list count for this table's game_type + normalized stakes
          let waitlistCount = 0;
          if (!isTournamentTable && Array.isArray(waitlistRes.data)) {
              const targetGame = String(tableData?.game_type || '').trim().toLowerCase();
              const targetStakes = normalizeStakesKey(tableData?.stakes);
              waitlistCount = waitlistRes.data.filter(w => {
                  const gMatch = !targetGame || String(w.game_type || '').trim().toLowerCase() === targetGame;
                  const sMatch = !targetStakes || normalizeStakesKey(w.stakes) === targetStakes;
                  return gMatch && sMatch;
              }).length;
          }

          // 7. Tablet heartbeat: issued in the batch above, throttled by
          //    claimHeartbeat so a polling kiosk writes at most every 30s.

          // 2b. If table is in tournament mode, use tournament player seats ONLY
          // (never fall back to stale cash sessions when a tournament table is empty).
          let tournamentPlayers = [];
          if (hasLinkedTournament) {
              tournamentPlayers = (tournamentEntriesRes.data || []).map(e => {
                  const meta = e?.metadata && typeof e.metadata === 'object' ? e.metadata : {};
                  const incoming = meta.incoming_move && typeof meta.incoming_move === 'object' ? meta.incoming_move : null;
                  const fromTableRaw = incoming?.from_table;
                  const fromTableVal = fromTableRaw !== undefined && fromTableRaw !== null && fromTableRaw !== ''
                      ? (Number.isFinite(Number(fromTableRaw)) ? Number(fromTableRaw) : fromTableRaw)
                      : null;
                  return {
                      session_id: `tournament-${e.id}`,
                      member_id: e.player_id,
                      player_name: e.player_name,
                      avatar_url: avatars.get(e.player_id),
                      table_number: e.table_number,
                      seat_number: e.seat_number,
                      membership_tier: null,
                      member_number: null,
                      current_chips: e.current_chips,
                      tournament_id: tableData.tournament_id,
                      rebuy_count: e.rebuy_count || 0,
                      addon_taken: Boolean(e.addon_taken),
                      bounties_collected: Number(e.bounties_collected || 0),
                      incoming_move: Boolean(incoming && !incoming.verified_at),
                      incoming_move_from: fromTableVal,
                      absent_marked: Boolean(meta.absent_marked_at && e.status !== 'active'),
                      time_remaining: null,
                      has_time_clock: false,
                      is_low: false,
                      is_critical: false,
                      is_expired: false,
                      is_tournament_player: true,
                      ...extractEntryVerificationFields(e),
                  };
              });
          }

          // 2b-ii. Outgoing tournament table move orders (players recently moved FROM this table)
          const outgoingMoveOrders = [];
          if (hasLinkedTournament && Array.isArray(outgoingMovesRes.data)) {
              for (const entry of outgoingMovesRes.data) {
                  const meta = entry?.metadata && typeof entry.metadata === 'object' ? entry.metadata : null;
                  const incoming = meta?.incoming_move && typeof meta.incoming_move === 'object' ? meta.incoming_move : null;
                  if (!incoming || incoming.verified_at) continue;
                  if (String(incoming.from_table ?? '') !== String(tableNum)) continue;
                  const movedAt = incoming.moved_at || incoming.created_at || meta?.moved_at || null;
                  if (movedAt) {
                      const movedMs = Date.parse(movedAt);
                      if (Number.isFinite(movedMs) && nowMs - movedMs > OUTGOING_MOVE_WINDOW_MS) continue;
                  }
                  const toTable = incoming.to_table != null ? Number(incoming.to_table) : (entry.table_number != null ? Number(entry.table_number) : null);
                  const toSeat = incoming.to_seat != null ? Number(incoming.to_seat) : (entry.seat_number != null ? Number(entry.seat_number) : null);
                  const fromSeat = incoming.from_seat != null ? Number(incoming.from_seat) : null;
                  const reference = trusted && createSeatSlipReference({
                      venueId: resolvedVenueId,
                      tournamentId: tableData.tournament_id,
                      entryId: entry.id,
                      toTable,
                      toSeat,
                      movedAt,
                  });
                  outgoingMoveOrders.push({
                      ...(trusted ? { entry_id: entry.id } : {}),
                      ...(reference ? { seat_slip_reference: reference } : {}),
                      player_name: formatName(entry.player_name),
                      from_seat: Number.isFinite(fromSeat) ? fromSeat : null,
                      to_table: Number.isFinite(toTable) ? toTable : null,
                      to_seat: Number.isFinite(toSeat) ? toSeat : null,
                      moved_at: movedAt,
                  });
              }
          }

          // 2b-iii. Open tournament rebuy/addon runner requests for this table & tournament (sanitized for VIEW_PUBLIC)
          const runnerRequests = hasLinkedTournament
              ? (Array.isArray(runnerRequestsRes.data) ? runnerRequestsRes.data : [])
                  .filter((r) => {
                      if (!r || typeof r !== 'object') return false;
                      const d = r.details && typeof r.details === 'object' ? r.details : {};
                      const rawType = String(r.request_type || '').toLowerCase();
                      const subType = String(d.runner_type || d.sub_type || d.request_subtype || d.kind || '').toLowerCase();
                      if (!RUNNER_REQUEST_TYPES.has(rawType) && !RUNNER_REQUEST_TYPES.has(subType)) return false;
                      if (d.tournament_id == null || String(d.tournament_id) !== String(tableData.tournament_id)) return false;
                      const reqTable = d.table_number ?? d.tableNumber ?? null;
                      return reqTable !== null && reqTable !== '' && Number(reqTable) === tableNum;
                  })
                  .map((r) => {
                      const d = r.details && typeof r.details === 'object' ? r.details : {};
                      const rawType = String(r.request_type || '').toLowerCase();
                      const subType = String(d.runner_type || d.sub_type || d.request_subtype || d.kind || '').toLowerCase();
                      const runnerType = RUNNER_REQUEST_TYPES.has(subType) ? subType : rawType;
                      const seatNum = d.seat_number != null ? Number(d.seat_number) : null;
                      const safePlayerName = d.player_name ? formatName(d.player_name) : null;
                      const safeDetails = {
                          runner_type: runnerType,
                          table_number: tableNum,
                          seat_number: Number.isInteger(seatNum) ? seatNum : null,
                          ...(safePlayerName ? { player_name: safePlayerName } : {}),
                          ...(d.amount != null && Number.isFinite(Number(d.amount)) ? { amount: Number(d.amount) } : {}),
                          ...(d.chips != null && Number.isFinite(Number(d.chips)) ? { chips: Number(d.chips) } : {}),
                          ...(trusted && d.entry_id ? { entry_id: d.entry_id } : {}),
                          ...(trusted && d.tournament_id ? { tournament_id: d.tournament_id } : {}),
                      };
                      return {
                          ...(trusted ? { id: r.id } : {}),
                          runner_type: runnerType,
                          request_type: runnerType,
                          status: r.status,
                          seat_number: Number.isInteger(seatNum) ? seatNum : null,
                          ...(safePlayerName ? { player_name: safePlayerName } : {}),
                          ...(d.amount != null && Number.isFinite(Number(d.amount)) ? { amount: Number(d.amount) } : {}),
                          ...(d.chips != null && Number.isFinite(Number(d.chips)) ? { chips: Number(d.chips) } : {}),
                          details: safeDetails,
                          created_at: r.created_at || null,
                      };
                  })
              : [];

          // 2b-iv. Incoming waitlist / must-move seat holds for this cash table
          const incomingHolds = [];
          if (!isTournamentTable) {
              const callTimeoutMin = Number(venueSettings?.call_timeout_minutes) > 0
                  ? Number(venueSettings.call_timeout_minutes)
                  : 5;
              const tableGamesList = (Array.isArray(tableGamesRes.data) ? tableGamesRes.data : [])
                  .filter((g) => g && String(g.table_id) === String(tableData?.id));
              const tableGameIds = new Set(tableGamesList.map((g) => String(g.id)));
              const seenHoldKeys = new Set();

              for (const row of Array.isArray(calledWaitlistRes.data) ? calledWaitlistRes.data : []) {
                  if (!row || row.status !== 'called') continue;
                  const notesStr = typeof row.notes === 'string' ? row.notes : '';
                  const tagMatch = SEAT_HOLD_TAG_RE.exec(notesStr);
                  const taggedTable = tagMatch ? Number(tagMatch[1]) : null;
                  const taggedSeat = tagMatch && tagMatch[2] ? Number(tagMatch[2]) : null;
                  const matchesGame = row.game_id && tableGameIds.has(String(row.game_id));
                  if (taggedTable !== null) {
                      if (taggedTable !== tableNum) continue;
                  } else if (!matchesGame) {
                      continue;
                  }
                  const expiresAt = row.hold_expires_at
                      || row.call_expires_at
                      || (row.last_called_at && Number.isFinite(Date.parse(row.last_called_at))
                          ? new Date(Date.parse(row.last_called_at) + callTimeoutMin * 60000).toISOString()
                          : null);
                  const expiresMs = expiresAt ? Date.parse(expiresAt) : NaN;
                  const expired = Number.isFinite(expiresMs) && expiresMs <= nowMs;
                  const isMustMove = MUST_MOVE_TAG_RE.test(notesStr);
                  const dedupeKey = taggedSeat != null
                      ? `seat:${taggedSeat}`
                      : `wl:${row.id}`;
                  seenHoldKeys.add(dedupeKey);
                  incomingHolds.push({
                      ...(trusted && row.id ? { id: row.id } : {}),
                      seat_number: Number.isInteger(taggedSeat) ? taggedSeat : null,
                      player_name: formatName(row.player_name),
                      source: isMustMove ? 'must_move' : 'waitlist',
                      hold_expires_at: expiresAt,
                      expired,
                  });
              }

              for (const ts of Array.isArray(heldTableSeatsRes.data) ? heldTableSeatsRes.data : []) {
                  if (!ts || String(ts.status || '').toLowerCase() !== 'reserved') continue;
                  const seatNum = Number(ts.seat_number);
                  if (!Number.isInteger(seatNum) || seatNum < 1) continue;
                  if (seenHoldKeys.has(`seat:${seatNum}`)) continue;
                  seenHoldKeys.add(`seat:${seatNum}`);
                  const sinceMs = Date.parse(ts.away_since || ts.seated_at || '');
                  const expiresAt = Number.isFinite(sinceMs)
                      ? new Date(sinceMs + callTimeoutMin * 60000).toISOString()
                      : null;
                  const expiresMs = expiresAt ? Date.parse(expiresAt) : NaN;
                  const expired = Number.isFinite(expiresMs) && expiresMs <= nowMs;
                  incomingHolds.push({
                      seat_number: seatNum,
                      player_name: formatName(ts.player_name),
                      source: 'waitlist',
                      hold_expires_at: expiresAt,
                      expired,
                  });
              }
          }

          // Include waitlist and floor seats in the same portrait lookup as
          // timed sessions, without giving these seats a billing clock.
          const untimed = seatOnlyPlayers.map((seat) => ({
              ...seat,
              avatar_url: avatars.get(linkedProfiles.get(seat.member_id)),
              ...cashTableClockFields(seat, policy, now),
              ...(isTableScopedCaller ? tableMembershipFields(memberMap.get(seat.member_id), policy, { available: membershipCheckAvailable, now }) : {}),
          }));

          // Tournament tables NEVER fall back to cash sessions (prevents stale cash
          // sessions from leaking onto an empty tournament table).
          const seatedPlayers = isTournamentTable
              ? tournamentPlayers
              : [...playersWithTime, ...untimed].sort((a, b) => (a.seat_number || 0) - (b.seat_number || 0));

          // Earned-tier badge per seat (Phase 4): one batched lookup per poll, only
          // for staff and paired devices, nothing when the room's rewards are off.
          let allPlayers = seatedPlayers;
          if (trusted && resolvedVenueId && seatedPlayers.length > 0) {
              try {
                  const ids = seatedPlayers.map((p) => p?.member_id || p?.player_id).filter(Boolean);
                  const badges = await resolveEarnedTierBadges(getSupabase(), resolvedVenueId, { memberIds: ids, userIds: ids });
                  if (badges.enabled) {
                      allPlayers = seatedPlayers.map((p) => {
                          const key = String(p?.member_id || p?.player_id || '').toLowerCase();
                          const badge = key ? (badges.by_member[key] || badges.by_user[key] || null) : null;
                          return badge ? { ...p, earned_tier: badge } : p;
                      });
                  }
              } catch (badgeErr) {
                  console.warn('[tablet-data] earned tier badges unavailable:', badgeErr?.message || badgeErr);
              }
          }

          // 2d. Next upcoming tournament ONLY when this table is available (idle, 0 players)
          let nextTournament = null;
          if (resolvedVenueId && tableData?.status === 'available' && allPlayers.length === 0) {
              try {
                  const { data: upcomingRows, error: upcomingErr } = await getSupabase()
                      .from('commander_tournaments')
                      .select('id, name, scheduled_start, buyin_amount, buyin_fee, variant, tournament_type')
                      .eq('venue_id', resolvedVenueId)
                      .in('status', ['scheduled', 'registration'])
                      .order('scheduled_start', { ascending: true })
                      .limit(1);
                  if (upcomingErr) {
                      console.warn('[tablet-data] Next tournament lookup warning:', upcomingErr.message || upcomingErr);
                  } else if (Array.isArray(upcomingRows) && upcomingRows[0]) {
                      const t = upcomingRows[0];
                      nextTournament = {
                          name: t.name || 'Upcoming Tournament',
                          scheduled_start: t.scheduled_start || null,
                          buyin_amount: t.buyin_amount != null ? Number(t.buyin_amount) : 0,
                          buyin_fee: t.buyin_fee != null ? Number(t.buyin_fee) : 0,
                          variant: t.variant || t.tournament_type || 'NLH',
                      };
                  }
              } catch (upcomingEx) {
                  console.warn('[tablet-data] Next tournament lookup exception:', upcomingEx?.message || upcomingEx);
              }
          }

          // 8. Ping request & active floor-to-table directives (staff or table-bound tablet only; never lobby kiosks)
          const deskCustomization = extractTabletDeskProjection(venueSettings);
          const tabletOps = normalizeTabletOps(deskCustomization);
          const hydratedHouseRules = await hydrateTableHouseRules(
              getSupabase(),
              resolvedVenueId,
              tableNum,
              tableData?.house_rules,
              deskCustomization
          );
          const pingRequestedAt = isTableScopedCaller
              ? resolveTablePing(
                  deskCustomization,
                  tableNum,
                  caller.kind === 'device' ? caller.device.pairing_id : null
              )
              : null;
          const activeDirectives = isTableScopedCaller
              ? filterActiveDirectivesForTable(deskCustomization?.floor_directives, tableNum, { nowMs }).map((d) => ({
                  id: d.id,
                  target_tables: d.target_tables,
                  message: d.message,
                  priority: d.priority || 'normal',
                  preset_key: d.preset_key || null,
                  created_at: d.created_at,
                  expires_at: d.expires_at,
                  sent_by_name: d.sent_by_name || 'Floor Staff',
              }))
              : [];

          // The feeder line, for staff and this table's own paired tablet only (never the public view).
          const feederStatus = isTableScopedCaller && resolvedVenueId && !isTournamentTable && tableData?.id
              ? await readTabletFeederStatus(getSupabase(), resolvedVenueId, tableNum, {
                  roomGames: Array.isArray(tableGamesRes.data) ? tableGamesRes.data : [],
                  tableId: tableData.id,
              })
              : null;

          const gameTitle = tableData?.game_type && !isTournamentTable && resolvedVenueId
              ? roomGameTitle(await cachedRoomGameCatalog(getSupabase(), resolvedVenueId), tableData.game_type, tableData.stakes)
              : '';

          const baseTable = tableData || {
              table_number: tableNum,
              max_seats: 9,
              game_type: 'NLH',
              stakes: '',
              venue_id: resolvedVenueId
          };

          // 8b. Server-backed Absent-Seat Timers & Live Bomb-Pot / Splash-Pot Pit Alerts (Phase 4 - P4-09 & P4-10)
          if (absentTimersRes?.error) {
              console.warn('[tablet-data] Absent timers lookup warning:', absentTimersRes.error.message || absentTimersRes.error);
          }
          if (pitSettingsRes?.error) {
              console.warn('[tablet-data] Pit settings lookup warning:', pitSettingsRes.error.message || pitSettingsRes.error);
          }
          const rawAbsentList = !absentTimersRes?.error && Array.isArray(absentTimersRes?.data)
              ? absentTimersRes.data
              : [];
          const annotatedAbsent = annotateAbsentTimers(rawAbsentList, { nowMs });
          const shapedAbsentTimers = annotatedAbsent.timers.map((tm) => ({
              id: tm.id,
              table_number: tm.table_number,
              seat_number: tm.seat_number,
              player_name: formatName(tm.player_name),
              ...(view === VIEW_STAFF ? { member_id: tm.member_id || null, player_id: tm.player_id || null } : {}),
              absence_rank: tm.absence_rank,
              is_third_man_walking: Boolean(tm.is_third_man_walking),
              allowed_minutes: tm.allowed_minutes,
              started_at: tm.started_at,
              due_at: tm.due_at,
              status: tm.status,
              remaining_seconds: tm.remaining_seconds,
              overdue_seconds: tm.overdue_seconds,
              is_overdue: Boolean(tm.is_overdue),
              pickup_flagged: Boolean(tm.pickup_flagged),
          }));

          const pitSettingsRow = (!pitSettingsRes?.error && pitSettingsRes?.data && typeof pitSettingsRes.data === 'object')
              ? pitSettingsRes.data
              : null;
          const rawBombPotObj = (pitSettingsRow?.bomb_pot_config && typeof pitSettingsRow.bomb_pot_config === 'object')
              ? pitSettingsRow.bomb_pot_config
              : (venueSettings?.bomb_pot_config && typeof venueSettings.bomb_pot_config === 'object'
                  ? venueSettings.bomb_pot_config
                  : {});
          const normalizedBombPot = normalizeBombPotConfig(rawBombPotObj);
          const isBombExcludedTable = normalizedBombPot.excluded_tables.includes(tableNum);
          const rawBombTrigger = rawBombPotObj?.last_bomb_pot_trigger && typeof rawBombPotObj.last_bomb_pot_trigger === 'object'
              ? rawBombPotObj.last_bomb_pot_trigger
              : null;
          const bombTriggeredAtMs = rawBombTrigger?.triggered_at ? Date.parse(String(rawBombTrigger.triggered_at)) : NaN;
          const activeBombTrigger = (
              !isTournamentTable
              && !isBombExcludedTable
              && rawBombTrigger?.triggered === true
              && (!Number.isFinite(bombTriggeredAtMs) || nowMs - bombTriggeredAtMs <= 20 * 60 * 1000)
          )
              ? rawBombTrigger
              : null;

          const rawSplashDraw = rawBombPotObj?.last_splash_pot_draw && typeof rawBombPotObj.last_splash_pot_draw === 'object'
              ? rawBombPotObj.last_splash_pot_draw
              : null;
          const splashTriggeredAtMs = rawSplashDraw?.triggered_at ? Date.parse(String(rawSplashDraw.triggered_at)) : NaN;
          const activeSplashDraw = (
              !isTournamentTable
              && rawSplashDraw?.selected
              && (!Number.isFinite(splashTriggeredAtMs) || nowMs - splashTriggeredAtMs <= 20 * 60 * 1000)
          )
              ? {
                  ...rawSplashDraw,
                  is_winner_table: Number(rawSplashDraw.selected?.table_number) === tableNum,
                  selected: {
                      ...rawSplashDraw.selected,
                      player_name: rawSplashDraw.selected?.player_name
                          ? formatName(rawSplashDraw.selected.player_name)
                          : null,
                  },
              }
              : null;

          const livePitAlerts = {
              has_active_alert: Boolean(activeBombTrigger || activeSplashDraw || shapedAbsentTimers.length > 0),
              bomb_pot_config: {
                  enabled: normalizedBombPot.enabled,
                  cadence_mode: normalizedBombPot.cadence_mode,
                  nth_push: normalizedBombPot.nth_push,
                  board_count: normalizedBombPot.board_count,
                  ante_dollars: normalizedBombPot.ante_dollars,
                  game_variant: normalizedBombPot.game_variant,
              },
              last_bomb_pot_trigger: activeBombTrigger,
              last_splash_pot_draw: activeSplashDraw,
              absent_summary: {
                  ...annotatedAbsent.summary,
                  meal_minutes: clampAbsenceMinutes(
                      pitSettingsRow?.third_man_walking_meal_minutes ?? venueSettings?.third_man_walking_meal_minutes,
                      DEFAULT_MEAL_ABSENCE_MINUTES,
                  ),
                  third_man_limit_minutes: clampAbsenceMinutes(
                      pitSettingsRow?.third_man_walking_limit_minutes ?? venueSettings?.third_man_walking_limit_minutes,
                      DEFAULT_THIRD_MAN_LIMIT_MINUTES,
                  ),
              },
          };

          return res.status(200).json({

              success: true,
              data: {
                  absent_timers: shapedAbsentTimers,
                  live_pit_alerts: livePitAlerts,
                  ...(isTableScopedCaller && !isPreviewRequest && tableData && !dealerRequestsRes.error ? { dealer_requests: dealerRequestsRes.data || [] } : {}),
                  ...(pairedDevice ? { pairing_label: caller.device.pairing_id.slice(-8).toUpperCase(), floor_call: floorCallRes.error ? undefined : floorCallRes.data?.[0] || null, recent_service_requests: serviceRes.error ? null : serviceRes.data || [] } : {}),
                  table: {
                      ...baseTable,
                      ...(tournamentRes.data?.tournament_type === 'mystery_bounty' ? { tournament_type: 'mystery_bounty' } : {}),
                      house_rules: hydratedHouseRules,
                      // The room's own name for a cash game ("PLO 2/5/10"), as the desk and the board show it.
                      ...(gameTitle ? { game_title: gameTitle } : {}),
                  },
                  players: allPlayers.map((p) => shapePlayerForView(p, view)),
                  dealer: dealer,
                  // 'public' tells the tablet it is unpaired and on the minimized view.
                  access: view,
                  venue_type: venueType,
                  table_policy: {
                      membership_required: !isTournamentTable && policy.membership_required,
                      cash_time_billing_required: !isTournamentTable && policy.cash_time_billing_required,
                  },
                  dealer_strings: hasLinkedTournament && !stringTablesRes.error
                      ? dealerStrings(stringTablesRes.data, tournamentRes.data?.settings?.dealer_string_ends) : [],
                  tournament: tournamentRes.error ? null : tableTournamentDetails(tournamentRes.data),
                  venue_name,
                  venue_logo_url: venueSettings?.club_logo_url || venueRes.data?.logo_url || null,
                  promotions,
                  announcements,
                  high_hand: highHand,
                  high_hand_ticker: highHandTicker,
                  waitlist_count: waitlistCount,
                  outgoing_move_orders: outgoingMoveOrders,
                  // { feeder, main } when this table is in a must-move chain (src/lib/commander/feederDisplay.js).
                  ...(feederStatus ? { feeder_status: feederStatus } : {}),
                  runner_requests: runnerRequests,
                  incoming_holds: incomingHolds,
                  next_tournament: nextTournament,
                  tablet_ops: tabletOps,
                  // Wave 3 per-room tool switches (only OFF tools listed).
                  tournament_tools: normalizeToolSwitches(deskCustomization?.tournament_tools),
                  ping_requested_at: pingRequestedAt,
                  active_directives: activeDirectives,
              }

          });
      } catch (err) {
          console.warn('Tablet data error:', err);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
