/**
 * Reports Summary API
 * GET /api/commander/reports/summary?range=today|week|month|quarter|custom&date=&start=&end=&venue_id=
 * Returns aggregate stats + period-over-period deltas for the Reports Hub & Daily Summary.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { businessDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { presetPeriodKeys, previousEqualPeriod, periodInstants } from '../../../src/lib/commander/periodComparison';
import { computePeriodMetrics, pctDelta, mergeIntervalsMs } from '../../../src/lib/commander/periodMetrics';

export { mergeIntervalsMs };
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readVenueAdjustmentsDelta } from '../../../src/lib/commander/accountingPeriodLock';
import { roundMoney } from '../../../src/lib/commander/cageReport';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';
import { isTvDevice } from '../../../src/lib/commander/tvSchedule';
import { classifyTvHealth } from '../../../src/lib/commander/displayPrefs';

const TV_HEARTBEAT_STALE_MS = 2 * 60 * 1000;

async function buildTvFleetDigest(supabase, venueId) {
  try {
    const [dispRes, setRes] = await Promise.all([
      supabase
        .from('commander_table_displays')
        .select('device_id, device_name, device_type, is_online, last_heartbeat, config')
        .eq('venue_id', venueId)
        .limit(200),
      supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);
    if (dispRes?.error) {
      console.warn('[reports/summary] tv fleet digest read warning:', dispRes.error.message || dispRes.error);
      return null;
    }
    if (setRes?.error) {
      console.warn('[reports/summary] tv slides digest read warning:', setRes.error.message || setRes.error);
    }
    const rows = Array.isArray(dispRes?.data) ? dispRes.data : [];
    const tvs = rows.filter((d) => !isInternalPairingRow(d) && isTvDevice(d));
    const nowMs = Date.now();
    let onlineTvs = 0;
    let offlineTvs = 0;
    let degradedTvs = 0;
    let hdmiOffTvs = 0;
    let uptimeSum = 0;
    let uptimeSamples = 0;
    let totalDrops7d = 0;
    const impressionsBySlide = {};
    let totalSponsorImpressions = 0;

    for (const dev of tvs) {
      const hbMs = dev.last_heartbeat ? Date.parse(dev.last_heartbeat) : NaN;
      const freshOnline = dev.is_online === true && Number.isFinite(hbMs) && (nowMs - hbMs) <= TV_HEARTBEAT_STALE_MS;
      const health = classifyTvHealth({ ...dev, is_online: freshOnline });
      const tele = dev.config?.telemetry && typeof dev.config.telemetry === 'object' ? dev.config.telemetry : {};
      if (freshOnline) {
        onlineTvs += 1;
        if (health.status === 'degraded') degradedTvs += 1;
        if (tele.hdmi_connected === false) hdmiOffTvs += 1;
      } else {
        offlineTvs += 1;
      }
      if (Number.isFinite(Number(tele.uptime_pct))) {
        uptimeSum += Number(tele.uptime_pct);
        uptimeSamples += 1;
      }
      if (Number.isFinite(Number(tele.disconnect_count_7d))) {
        totalDrops7d += Math.max(0, Math.round(Number(tele.disconnect_count_7d)));
      }
      const counts = dev.config?.slide_impressions;
      if (counts && typeof counts === 'object') {
        for (const [sid, val] of Object.entries(counts)) {
          const n = Number(val);
          if (Number.isFinite(n) && n > 0) {
            const add = Math.round(n);
            impressionsBySlide[sid] = (impressionsBySlide[sid] || 0) + add;
            totalSponsorImpressions += add;
          }
        }
      }
    }

    const desk = setRes?.data?.desk_customization && typeof setRes.data.desk_customization === 'object'
      ? setRes.data.desk_customization
      : {};
    const slides = Array.isArray(desk.display_slides)
      ? desk.display_slides
      : (Array.isArray(desk.tc_config?.sponsor_slides) ? desk.tc_config.sponsor_slides : []);
    let topSlideTitle = '';
    let topSlideCount = 0;
    for (const s of slides) {
      const sid = String(s?.id || '');
      const cnt = Math.max(Number(impressionsBySlide[sid]) || 0, Number(s?.impressions) || 0);
      if (cnt > topSlideCount) {
        topSlideCount = cnt;
        topSlideTitle = String(s?.title || sid);
      }
    }

    return {
      total_tvs: tvs.length,
      online_tvs: onlineTvs,
      offline_tvs: offlineTvs,
      degraded_tvs: degradedTvs,
      hdmi_off_tvs: hdmiOffTvs,
      avg_uptime_pct: uptimeSamples > 0 ? Math.round((uptimeSum / uptimeSamples) * 10) / 10 : null,
      total_drops_7d: totalDrops7d,
      total_sponsor_impressions: totalSponsorImpressions,
      top_slide_title: topSlideTitle || null,
      top_slide_impressions: topSlideCount,
    };
  } catch (err) {
    console.warn('[reports/summary] tv fleet digest non-fatal warning:', err?.message || err);
    return null;
  }
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/summary');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const RANGES = ['today', 'week', 'month', 'quarter', 'custom'];

/**
 * The report period as venue business-day keys, or null when the request does
 * not describe one.
 *
 * Every period is whole business days and ends at the close of a business
 * day, never at "now". A window that ended at the request instant left out a
 * tournament scheduled for later today even though its entries were already
 * sold, so the Reports Hub "Today" disagreed with the Daily Summary for the
 * same day. Table hours are still clipped to the present inside
 * computePeriodMetrics. The presets are the last 1, 7, 30 and 90 business
 * days, today included (2026-12-11; REPORT_WINDOW_DAYS).
 *
 * A custom range with a missing, malformed or reversed date is refused. It
 * used to fall through to "today" and answer 200 with the wrong period.
 */
export function getPeriodKeys(range, timeZone, date, customStart, customEnd, rolloverHour = 0, now = new Date()) {
  if (!RANGES.includes(range)) return null;
  const todayKey = businessDateKey(now, timeZone, rolloverHour);
  if (!isDateKey(todayKey)) return null;
  if (range === 'custom') {
    if (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd) return null;
    return { startKey: customStart, endKey: customEnd };
  }
  if (range === 'today') {
    if (date !== undefined && date !== '' && date !== 'today' && !isDateKey(date)) return null;
    const key = isDateKey(date) ? date : todayKey;
    return { startKey: key, endKey: key };
  }
  const preset = presetPeriodKeys(range, todayKey);
  return preset ? { startKey: preset.startKey, endKey: preset.endKey } : null;
}

/** The report window as instants: start of the first business day to the last instant of the last. */
export function getDateRange(range, timeZone, date, customStart, customEnd, rolloverHour = 0, now = new Date()) {
  const keys = getPeriodKeys(range, timeZone, date, customStart, customEnd, rolloverHour, now);
  if (!keys) return null;
  const w = periodInstants(keys.startKey, keys.endKey, timeZone, rolloverHour);
  return w ? { start: w.start, end: w.endInclusive } : null;
}

/** The previous equal period: the same number of business days immediately before. */
export function getPreviousDateRange(keys, timeZone, rolloverHour = 0) {
  const prev = keys ? previousEqualPeriod(keys.startKey, keys.endKey) : null;
  if (!prev) return null;
  const w = periodInstants(prev.startKey, prev.endKey, timeZone, rolloverHour);
  return w ? { start: w.start, end: w.endInclusive, start_key: prev.startKey, end_key: prev.endKey, days: prev.days } : null;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const { date, start: customStart, end: customEnd } = req.query;
    const range = typeof req.query.range === 'string' && req.query.range ? req.query.range : 'today';
    const venueId = req.query.venue_id || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Report')) return;

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
    const keys = getPeriodKeys(range, timeZone, date, customStart, customEnd, rolloverHour);
    const currentWindow = keys ? getDateRange(range, timeZone, date, customStart, customEnd, rolloverHour) : null;
    const prevWindow = getPreviousDateRange(keys, timeZone, rolloverHour);
    if (!currentWindow || !prevWindow) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const [current, prev, currentAdjustments, prevAdjustments, tvFleetDigest] = await Promise.all([
      computePeriodMetrics(getSupabase(), venueId, currentWindow.start, currentWindow.end),
      computePeriodMetrics(getSupabase(), venueId, prevWindow.start, prevWindow.end),
      readVenueAdjustmentsDelta(getSupabase(), venueId, keys.startKey, keys.endKey),
      readVenueAdjustmentsDelta(getSupabase(), venueId, prevWindow.start_key, prevWindow.end_key),
      buildTvFleetDigest(getSupabase(), venueId),
    ]);

    const currentAdjDelta = currentAdjustments?.adjustments_net_delta || 0;
    const prevAdjDelta = prevAdjustments?.adjustments_net_delta || 0;
    const adjustedRevenue = roundMoney((Number(current.revenue) || 0) + currentAdjDelta);
    const prevAdjustedRevenue = roundMoney((Number(prev.revenue) || 0) + prevAdjDelta);

    return res.status(200).json({
      success: true,
      data: {
        ...current,
        adjustments_net_delta: currentAdjDelta,
        adjusted_revenue: adjustedRevenue,
        manager_adjustments: currentAdjustments,
        revenue_breakdown: {
          ...(current.revenue_breakdown || {}),
          adjustments_net_delta: currentAdjDelta,
          adjusted_total_revenue: adjustedRevenue,
        },
        // The whole previous equal period (same number of business days just
        // before), so the Shift Packet CSV and Print compare every figure.
        prev_period: {
          total_players: prev.total_players,
          cash_players: prev.cash_players,
          tournament_entries: prev.tournament_entries,
          table_hours: prev.table_hours,
          seat_hours: prev.seat_hours,
          tournaments_run: prev.tournaments_run,
          revenue: prev.revenue,
          adjustments_net_delta: prevAdjDelta,
          adjusted_revenue: prevAdjustedRevenue,
          revenue_breakdown: {
            ...(prev.revenue_breakdown || {}),
            adjustments_net_delta: prevAdjDelta,
            adjusted_total_revenue: prevAdjustedRevenue,
          },
          date_range: { start: prevWindow.start, end: prevWindow.end, start_key: prevWindow.start_key, end_key: prevWindow.end_key },
        },
        period_days: prevWindow.days,
        deltas: {
          players_pct: pctDelta(current.total_players, prev.total_players),
          table_hours_pct: pctDelta(current.table_hours, prev.table_hours),
          tournaments_pct: pctDelta(current.tournaments_run, prev.tournaments_run),
          revenue_pct: pctDelta(current.revenue, prev.revenue),
          adjusted_revenue_pct: pctDelta(adjustedRevenue, prevAdjustedRevenue),
        },
        date_range: {
          start: currentWindow.start,
          end: currentWindow.end,
          start_key: keys.startKey,
          end_key: keys.endKey,
          label: range,
          timezone: timeZone,
        },
        ...(tvFleetDigest ? { tv_fleet_digest: tvFleetDigest } : {}),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/summary:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
