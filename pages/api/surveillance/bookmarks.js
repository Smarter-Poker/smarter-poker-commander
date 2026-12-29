/**
 * Surveillance DVR / NVR NTP Timecode Bookmarking & VMS Clip Pull-Sheet API (#20)
 * GET  /api/commander/surveillance/bookmarks?venue_id=...[&format=csv]
 * POST /api/commander/surveillance/bookmarks
 *
 * Resolves `camera_channel` from `commander_venue_settings.nvr_camera_map`,
 * calibrates UTC timestamp with client NTP offset, and builds deterministic VMS
 * deep-link jump URLs for `unifi_protect`, `verkada`, `milestone`, `hikvision`, and `generic`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { CASHIER_ROLES, INCIDENT_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { csvSafeCell as escapeCsvCell } from '../../../src/lib/commander/csvSafe';

const SURVEILLANCE_ROLES = [...new Set([...INCIDENT_ROLES, ...CASHIER_ROLES])];

export const SURVEILLANCE_EVENT_TYPES = Object.freeze([
  'hand_dispute',
  'large_cash_count',
  'security_incident',
  'payout_verification',
  'chip_fill_custody',
  'manual_tag',
]);

export const SURVEILLANCE_SEVERITIES = Object.freeze(['low', 'medium', 'high', 'critical']);
export const VMS_PROVIDERS = Object.freeze([
  'unifi_protect',
  'verkada',
  'milestone',
  'hikvision',
  'generic',
]);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('surveillance/bookmarks');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Resolve `camera_channel` and VMS settings from `commander_venue_settings.nvr_camera_map`.
 */
export function resolveCameraChannelFromMap(
  nvrCameraMap = {},
  { tableNumber = null, cageWindow = null, explicitChannel = null } = {},
) {
  const map = nvrCameraMap && typeof nvrCameraMap === 'object' && !Array.isArray(nvrCameraMap)
    ? nvrCameraMap
    : {};

  const providerRaw = String(map.vms_provider || map.provider || 'generic').trim().toLowerCase();
  const vmsProvider = VMS_PROVIDERS.includes(providerRaw) ? providerRaw : 'generic';
  const baseUrl = typeof map.base_url === 'string' && map.base_url.trim()
    ? map.base_url.trim().replace(/\/+$/, '')
    : 'https://nvr.local';

  if (explicitChannel && String(explicitChannel).trim()) {
    return { cameraChannel: String(explicitChannel).trim().slice(0, 80), vmsProvider, baseUrl };
  }

  if (tableNumber !== null && tableNumber !== undefined && tableNumber !== '') {
    const tn = String(tableNumber).trim();
    const tablesObj = map.tables && typeof map.tables === 'object' ? map.tables : {};
    const candidate =
      tablesObj[tn]
      || map[`table_${tn}`]
      || map[`table:${tn}`]
      || map[`T${tn}`]
      || map[tn];
    if (candidate && String(candidate).trim()) {
      return { cameraChannel: String(candidate).trim().slice(0, 80), vmsProvider, baseUrl };
    }
    return {
      cameraChannel: `CAM-TBL-${tn.padStart(2, '0')}`,
      vmsProvider,
      baseUrl,
    };
  }

  if (cageWindow && String(cageWindow).trim()) {
    const cw = String(cageWindow).trim();
    const cagesObj = map.cages && typeof map.cages === 'object'
      ? map.cages
      : (map.cage_windows && typeof map.cage_windows === 'object' ? map.cage_windows : {});
    const candidate =
      cagesObj[cw]
      || map[`cage_${cw}`]
      || map[`cage:${cw}`]
      || map[cw];
    if (candidate && String(candidate).trim()) {
      return { cameraChannel: String(candidate).trim().slice(0, 80), vmsProvider, baseUrl };
    }
    return {
      cameraChannel: `CAM-CAGE-${cw.toUpperCase().replace(/[^A-Z0-9_-]/g, '') || '1'}`,
      vmsProvider,
      baseUrl,
    };
  }

  const fallback = map.default_channel || map.overview_channel || 'CAM-MAIN-FLOOR';
  return {
    cameraChannel: String(fallback).trim().slice(0, 80),
    vmsProvider,
    baseUrl,
  };
}

/**
 * Calibrate client event timestamp against NTP offset (bounded to +/- 1 hour to block spoofed history).
 */
export function calibrateNtpEventUtc({
  eventUtc = null,
  clientNtpOffsetMs = 0,
  serverNowMs = Date.now(),
} = {}) {
  const rawOffset = Math.round(Number(clientNtpOffsetMs) || 0);
  const boundedOffsetMs = Math.max(-3_600_000, Math.min(3_600_000, rawOffset));
  let baseMs = serverNowMs;
  if (eventUtc) {
    const parsed = Date.parse(String(eventUtc));
    if (Number.isFinite(parsed)) {
      baseMs = parsed + boundedOffsetMs;
    }
  }
  return {
    event_utc: new Date(baseMs).toISOString(),
    event_ms: baseMs,
    client_ntp_offset_ms: boundedOffsetMs,
  };
}

function formatHikvisionTime(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Generate deterministic VMS deep-link clip jump URLs for:
 * `unifi_protect`, `verkada`, `milestone`, `hikvision`, and `generic`.
 */
export function buildVmsClipJumpUrl({
  provider = 'generic',
  baseUrl = 'https://nvr.local',
  cameraChannel = 'CAM-MAIN-FLOOR',
  eventUtc,
  preRollSeconds = 30,
  postRollSeconds = 60,
} = {}) {
  const cleanProvider = VMS_PROVIDERS.includes(String(provider || '').toLowerCase())
    ? String(provider).toLowerCase()
    : 'generic';
  let origin = 'https://nvr.local';
  try {
    const u = new URL(String(baseUrl || 'https://nvr.local'));
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      origin = `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
    }
  } catch {
    origin = 'https://nvr.local';
  }

  const parsedMs = Date.parse(String(eventUtc || ''));
  const eventMs = Number.isFinite(parsedMs) ? parsedMs : Date.now();
  const preMs = Math.max(5, Number(preRollSeconds) || 30) * 1000;
  const postMs = Math.max(5, Number(postRollSeconds) || 60) * 1000;
  const startMs = eventMs - preMs;
  const endMs = eventMs + postMs;
  const ch = encodeURIComponent(String(cameraChannel || 'CAM-MAIN-FLOOR'));
  const isoEvent = new Date(eventMs).toISOString();

  switch (cleanProvider) {
    case 'unifi_protect':
      return `${origin}/protect/timelapse/${ch}?start=${startMs}&end=${endMs}`;
    case 'verkada':
      return `${origin}/command/cameras/${ch}/history?ts=${Math.floor(eventMs / 1000)}&duration=${Math.round((preMs + postMs) / 1000)}`;
    case 'milestone':
      return `${origin}/XProtectMobile/playback?camera=${ch}&time=${encodeURIComponent(isoEvent)}&pre=${Math.round(preMs / 1000)}&post=${Math.round(postMs / 1000)}`;
    case 'hikvision':
      return `${origin}/doc/page/playback.asp?channel=${ch}&starttime=${formatHikvisionTime(startMs)}&endtime=${formatHikvisionTime(endMs)}`;
    default:
      return `${origin}/vms/clip?channel=${ch}&utc=${encodeURIComponent(isoEvent)}&start=${encodeURIComponent(new Date(startMs).toISOString())}&end=${encodeURIComponent(new Date(endMs).toISOString())}`;
  }
}

export function buildSurveillancePullSheetCsv(bookmarks = []) {
  const headers = [
    'Bookmark ID',
    'Event UTC (NTP Calibrated)',
    'NTP Offset (ms)',
    'Camera Channel',
    'Table #',
    'Cage Window',
    'Event Type',
    'Severity',
    'Reference ID',
    'VMS Provider',
    'Clip Deep-Link URL',
    'Notes',
    'Tagged By',
  ];

  const rows = (Array.isArray(bookmarks) ? bookmarks : []).map((b) => [
    b.id || '',
    b.event_utc || '',
    b.client_ntp_offset_ms ?? 0,
    b.camera_channel || '',
    b.table_number ?? '',
    b.cage_window || '',
    b.event_type || '',
    b.severity || '',
    b.reference_id || '',
    b.vms_provider || 'generic',
    b.clip_jump_url || '',
    b.notes || '',
    b.created_by_name || '',
  ]);

  return `\uFEFF${[headers.map(escapeCsvCell).join(','), ...rows.map((r) => r.map(escapeCsvCell).join(','))].join('\n')}`;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, SURVEILLANCE_ROLES, 'Surveillance NVR Bookmarks')) return;

    const rawVenueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Surveillance Bookmarks')) return;

    const sb = getSupabase();

    if (req.method === 'GET') {
      const limit = Math.min(500, Math.max(1, parseInt(req.query?.limit, 10) || 100));
      let q = sb
        .from('commander_surveillance_bookmarks')
        .select('*')
        .eq('venue_id', venueId)
        .order('event_utc', { ascending: false })
        .limit(limit);

      if (req.query?.event_type && SURVEILLANCE_EVENT_TYPES.includes(String(req.query.event_type))) {
        q = q.eq('event_type', String(req.query.event_type));
      }
      if (req.query?.severity && SURVEILLANCE_SEVERITIES.includes(String(req.query.severity))) {
        q = q.eq('severity', String(req.query.severity));
      }
      if (req.query?.table_number !== undefined && req.query?.table_number !== '') {
        q = q.eq('table_number', Number(req.query.table_number));
      }

      const { data: rows, error } = await q;
      if (error) throw error;

      const bookmarks = rows || [];
      if (String(req.query?.format || '').trim().toLowerCase() === 'csv') {
        const csv = buildSurveillancePullSheetCsv(bookmarks);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="surveillance-vms-pull-sheet-${venueId}.csv"`,
        );
        return res.status(200).send(csv);
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          bookmarks,
        },
      });
    }

    // POST -> Create NTP-calibrated bookmark
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const eventType = String(body.event_type || 'manual_tag').trim().toLowerCase();
    if (!SURVEILLANCE_EVENT_TYPES.includes(eventType)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_EVENT_TYPE',
          message: `event_type Must Be One Of: ${SURVEILLANCE_EVENT_TYPES.join(', ')}`,
        },
      });
    }

    const severity = String(body.severity || 'medium').trim().toLowerCase();
    if (!SURVEILLANCE_SEVERITIES.includes(severity)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_SEVERITY',
          message: `severity Must Be One Of: ${SURVEILLANCE_SEVERITIES.join(', ')}`,
        },
      });
    }

    const tableNumber = body.table_number !== undefined && body.table_number !== null && body.table_number !== ''
      ? Number(body.table_number)
      : null;
    if (tableNumber !== null && (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 9999)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_TABLE_NUMBER', message: 'table_number Must Be A Positive Integer' },
      });
    }

    const cageWindow = body.cage_window ? String(body.cage_window).trim().slice(0, 40) : null;

    const { data: settingsRow, error: settingsErr } = await sb
      .from('commander_venue_settings')
      .select('nvr_camera_map')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (settingsErr) console.warn('[surveillance/bookmarks] venue settings warning:', settingsErr.message);

    const resolvedMap = resolveCameraChannelFromMap(settingsRow?.nvr_camera_map || {}, {
      tableNumber,
      cageWindow,
      explicitChannel: body.camera_channel || null,
    });

    const explicitProvider = body.vms_provider && VMS_PROVIDERS.includes(String(body.vms_provider).toLowerCase())
      ? String(body.vms_provider).toLowerCase()
      : resolvedMap.vmsProvider;
    const effectiveBaseUrl = body.vms_base_url ? String(body.vms_base_url).trim() : resolvedMap.baseUrl;

    const calibrated = calibrateNtpEventUtc({
      eventUtc: body.event_utc || null,
      clientNtpOffsetMs: body.client_ntp_offset_ms ?? 0,
    });

    const clipJumpUrl = buildVmsClipJumpUrl({
      provider: explicitProvider,
      baseUrl: effectiveBaseUrl,
      cameraChannel: resolvedMap.cameraChannel,
      eventUtc: calibrated.event_utc,
      preRollSeconds: body.pre_roll_seconds ?? 30,
      postRollSeconds: body.post_roll_seconds ?? 60,
    });

    const staffId = staff.id || staff.user_id || staff.linked_user_id || null;
    const staffName = String(staff.display_name || staff.name || 'Floor Staff').trim();

    const insertRow = {
      venue_id: venueId,
      table_number: tableNumber,
      cage_window: cageWindow,
      camera_channel: resolvedMap.cameraChannel,
      event_type: eventType,
      severity,
      reference_id: body.reference_id ? String(body.reference_id).trim().slice(0, 120) : null,
      event_utc: calibrated.event_utc,
      client_ntp_offset_ms: calibrated.client_ntp_offset_ms,
      vms_provider: explicitProvider,
      clip_jump_url: clipJumpUrl,
      notes: body.notes ? String(body.notes).trim().slice(0, 1000) : null,
      created_by_staff_id: staffId,
      created_by_name: staffName,
    };

    const { data: created, error: insErr } = await sb
      .from('commander_surveillance_bookmarks')
      .insert(insertRow)
      .select()
      .maybeSingle();

    if (insErr) throw insErr;

    await recordStaffAction({
      staff,
      req,
      category: 'surveillance',
      action: 'create_nvr_bookmark',
      targetType: 'commander_surveillance_bookmarks',
      targetId: created?.id,
      targetName: resolvedMap.cameraChannel,
      changes: {
        event_type: eventType,
        severity,
        camera_channel: resolvedMap.cameraChannel,
        vms_provider: explicitProvider,
        event_utc: calibrated.event_utc,
      },
      message: `Surveillance Bookmark Tagged (${resolvedMap.cameraChannel} · ${eventType})`,
    });

    return res.status(201).json({
      success: true,
      data: { bookmark: created },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[surveillance/bookmarks] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
