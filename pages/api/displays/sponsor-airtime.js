/**
 * Sponsor Screen Time API (Tournament Clock Builder, Phase 5, 2026-12-13)
 * POST /api/commander/displays/sponsor-airtime   paired room TV only: record measured screen time
 * GET  /api/commander/displays/sponsor-airtime?venue_id=N&from=YYYY-MM-DD&to=YYYY-MM-DD
 *      owner or manager: the Sponsor Report (screen time, appearances, screens)
 *
 * Only a paired, registered room TV records. A staff session, a screen with no
 * credential, a table tablet or a TV of another room is refused, so previews,
 * rehearsals and staff screens never count. Each report becomes one
 * commander_system_log row (action `sponsor_airtime`); names come from the
 * room's own sponsor records, never from the TV. No player data.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { resolveFloorCaller } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import {
  SPONSOR_AIRTIME_ACTION,
  SPONSOR_AIRTIME_ROW_MAX_SECONDS,
  boundTvDeviceId,
  cleanAirtimeReport,
  cleanReportRange,
  summarizeSponsorAirtime,
  utcDayStartMs,
} from '../../../src/lib/commander/sponsorAirtime';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co', requireServiceRoleKey('displays/sponsor-airtime'));
  }
  return _supabase;
}

function roomSlides(desk) {
  if (Array.isArray(desk?.display_slides)) return desk.display_slides;
  return Array.isArray(desk?.tc_config?.sponsor_slides) ? desk.tc_config.sponsor_slides : [];
}

const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

async function recordAirtime(req, res) {
  if (req.headers['x-staff-session']) return refuse(res, 403, 'TV_ONLY', 'Only Paired Room TVs Record Screen Time');
  const caller = await resolveFloorCaller(req, getSupabase);
  if (caller.kind === 'error') return res.status(caller.error.status).json({ success: false, error: caller.error });
  if (caller.kind !== 'device') return refuse(res, 401, 'AUTH_REQUIRED', 'A Paired Room TV Is Required');
  const deviceId = boundTvDeviceId(caller.device);
  if (!deviceId) return refuse(res, 403, 'TV_ONLY', 'Only Paired Room TVs Record Screen Time');
  const venueId = caller.venue_id;
  const sb = getSupabase();

  const { data: display, error: displayErr } = await sb.from('commander_table_displays')
    .select('device_id, device_name').eq('device_id', deviceId).eq('venue_id', venueId).maybeSingle();
  if (displayErr) throw displayErr;
  if (!display) return refuse(res, 404, 'NOT_FOUND', 'Display Not Registered');

  const { data: settings, error: settingsErr } = await sb.from('commander_venue_settings')
    .select('desk_customization').eq('venue_id', venueId).maybeSingle();
  if (settingsErr) throw settingsErr;

  // A TV cannot claim more time than has passed since its last row on this surface.
  const surface = typeof req.body?.surface === 'string' ? req.body.surface : '';
  const nowMs = Date.now();
  let allowedSeconds = SPONSOR_AIRTIME_ROW_MAX_SECONDS;
  const { data: last, error: lastErr } = await sb.from('commander_system_log')
    .select('created_at').eq('venue_id', venueId).eq('action', SPONSOR_AIRTIME_ACTION)
    .eq('details->>device_id', deviceId).eq('details->>surface', surface)
    .order('created_at', { ascending: false }).limit(1);
  if (lastErr) throw lastErr;
  const lastMs = Date.parse(last?.[0]?.created_at || '');
  if (Number.isFinite(lastMs)) allowedSeconds = Math.min(allowedSeconds, Math.max(0, Math.floor((nowMs - lastMs) / 1000) + 5));

  const clean = cleanAirtimeReport(req.body, { slides: roomSlides(settings?.desk_customization), allowedSeconds });
  if (!clean.ok) return refuse(res, 400, 'VALIDATION_ERROR', clean.error);

  const { error: insertErr } = await sb.from('commander_system_log').insert({
    venue_id: Number(venueId),
    action: SPONSOR_AIRTIME_ACTION,
    details: { device_id: deviceId, screen: String(display.device_name || deviceId).slice(0, 80), surface: clean.surface, sponsors: clean.sponsors },
    performed_by_name: 'tv',
    created_at: new Date(nowMs).toISOString(),
  });
  if (insertErr) throw insertErr;
  return res.status(201).json({ success: true, data: { recorded: clean.sponsors.length } });
}

async function sponsorReport(req, res) {
  const staff = await guardManager(req, res);
  if (!staff) return undefined;
  const venueId = parseInt(req.query.venue_id ?? staff.venue_id, 10);
  if (!Number.isInteger(venueId)) return refuse(res, 400, 'MISSING_FIELDS', 'Venue ID Required');
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return undefined;
  const range = cleanReportRange(req.query.from, req.query.to);
  if (!range.ok) return refuse(res, 400, 'VALIDATION_ERROR', range.error);
  const sb = getSupabase();
  let timeZone = null, rolloverHour = 0;
  try { ({ timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId)); } catch { timeZone = null; rolloverHour = 0; }
  // Read a day either side in UTC; the summary keeps only the room's own dates.
  // Padded a day either side (time zones run from UTC-12 to UTC+14), then cut to business dates below.
  const since = new Date(utcDayStartMs(range.from) - 86400000).toISOString();
  const until = new Date(utcDayStartMs(range.to) + 2 * 86400000).toISOString();
  const { rows } = await readAllPages(() => sb.from('commander_system_log')
    .select('id, details, created_at').eq('venue_id', venueId).eq('action', SPONSOR_AIRTIME_ACTION)
    .gte('created_at', since).lt('created_at', until), { maxRows: 200000 });
  const summary = summarizeSponsorAirtime(rows || [], { from: range.from, to: range.to, timeZone, rolloverHour });
  return res.status(200).json({ success: true, data: { ...summary, time_zone: timeZone || null } });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return undefined;
      return await recordAirtime(req, res);
    }
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return undefined;
      return await sponsorReport(req, res);
    }
    res.setHeader('Allow', ['GET', 'POST']);
    return refuse(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[sponsor-airtime] report failed:', _e?.message || _e); }
    console.warn('[sponsor-airtime] error:', err?.message || err);
    if (!res.headersSent) return refuse(res, 500, 'SERVER_ERROR', 'Sponsor Screen Time Is Unavailable');
    return undefined;
  }
}
