// @ts-check
/**
 * Promotion Results (2026-12-11, lane 3)
 * GET /api/commander/promotions/results?venue_id=...&weeks=4
 *
 * For each promotion with hours or weekdays: hours played and the average
 * waitlist length during its windows, against the same weekday and hours
 * without it, over the last few weeks (src/lib/commander/promotionResults.js).
 * Sources: commander_table_sessions (seat time), commander_waitlist_history
 * (one row per player leaving the list, with the minutes waited) and the live
 * commander_waitlist. Read only.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
import { canDo, reasonFor } from '../../../src/lib/commander/promotionRoles';
import { hasTimeWindow, WINDOW_EXEMPT_TYPES } from '../../../src/lib/commander/promotionSchedule';
import { promotionResult, sessionIntervals, waitIntervals } from '../../../src/lib/commander/promotionResults';

const ROW_CAP = 20000;
const PAGE = 1000;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/results');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Reads up to ROW_CAP rows a page at a time. { rows, capped, missing }
 * @param {() => any} build
 */
async function readPaged(build) {
  /** @type {Record<string, any>[]} */
  const rows = [];
  for (let from = 0; from < ROW_CAP; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) {
      if (['42P01', 'PGRST205', '42703'].includes(String(error.code))) return { rows, capped: false, missing: true };
      throw error;
    }
    rows.push(...(data || []));
    if (!data || data.length < PAGE) return { rows, capped: false, missing: false };
  }
  return { rows, capped: true, missing: false };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return undefined;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    if (!canDo(staff, 'promotions.results')) {
      return res.status(403).json({ success: false, code: 'FORBIDDEN', error: reasonFor('promotions.results') });
    }
    const venueId = req.query.venue_id || staff.venue_id || null;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Promotion Results')) return undefined;

    const weeks = Math.min(Math.max(parseInt(String(req.query.weeks || ''), 10) || 4, 1), 8);
    const sb = getSupabase();
    const now = new Date();
    const timeZone = await fetchVenueTimeZone(sb, venueId);
    const sinceIso = new Date(now.getTime() - (weeks * 7 + 2) * 86400000).toISOString();

    const { data: promoRows, error: promoErr } = await sb.from('commander_promotions')
      .select('id, name, promotion_type, status, start_date, end_date, start_time, end_time, days_of_week, days_active, created_at')
      .eq('venue_id', venueId)
      .limit(500);
    if (promoErr) throw promoErr;
    const windowed = (promoRows || []).filter((/** @type {any} */ p) => !WINDOW_EXEMPT_TYPES.includes(p.promotion_type) && hasTimeWindow(p) && p.status !== 'draft');
    if (windowed.length === 0) {
      return res.status(200).json({ success: true, data: { weeks, results: [], sources: {}, note: 'No Promotion Has Hours Or Weekdays To Compare' } });
    }

    const [sessions, history, live] = await Promise.all([
      readPaged(() => sb.from('commander_table_sessions').select('started_at, ended_at, total_paused_minutes')
        .eq('venue_id', venueId).gte('started_at', sinceIso).order('started_at', { ascending: true })),
      readPaged(() => sb.from('commander_waitlist_history').select('created_at, wait_time_minutes')
        .eq('venue_id', venueId).gte('created_at', sinceIso).order('created_at', { ascending: true })),
      readPaged(() => sb.from('commander_waitlist').select('created_at, status')
        .eq('venue_id', venueId).in('status', ['waiting', 'called'])),
    ]);

    const nowMs = now.getTime();
    const sessionIv = sessionIntervals(sessions.rows, nowMs);
    const waitIv = waitIntervals(history.rows, live.rows, nowMs);
    const results = windowed.map((/** @type {any} */ p) => promotionResult(p, { sessions: sessionIv, waits: waitIv, now, timeZone, weeks }));

    return res.status(200).json({
      success: true,
      data: {
        weeks,
        time_zone: timeZone,
        results,
        sources: {
          seat_sessions: { rows: sessions.rows.length, capped: sessions.capped, missing: sessions.missing },
          waitlist_history: { rows: history.rows.length, capped: history.capped, missing: history.missing },
          waitlist_live: { rows: live.rows.length, missing: live.missing },
        },
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[promotions/results] report failed'); }
    console.warn('[promotions/results] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Could Not Load Promotion Results' });
    return undefined;
  }
}
