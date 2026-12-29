// @ts-check
/**
 * Close-Day Dealer Toke Pool & Downs Reconciliation API
 * GET /api/commander/reports/close-day-toke-summary?venue_id=...(&date=YYYY-MM-DD)
 *
 * Aggregates `commander_dealer_rotations` (`tips_reported`, downs dealt, minutes,
 * per-down toke rate, and per-dealer share) so Close-Day Z-Report reconciles
 * dealer tokes alongside cash, time billing, and vault.
 *
 * Auth: STAFF (`guardManager` + `denyCrossVenue`)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/close-day-toke-summary');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pure aggregator for dealer toke pool & downs reconciliation.
 * @param {Array<Record<string, any>>} [rotations]
 */
export function computeCloseDayTokeSummary(rotations = []) {
  const rows = Array.isArray(rotations) ? rotations : [];
  let totalTokes = 0;
  let totalDowns = 0;
  let totalMinutes = 0;
  let totalHands = 0;

  const byDealer = new Map();

  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const tips = Math.max(0, Number(r.tips_reported) || 0);
    const mins = Math.max(0, Number(r.duration_minutes) || 0);
    const hands = Math.max(0, Number(r.hands_dealt) || 0);

    totalTokes += tips;
    totalDowns += 1;
    totalMinutes += mins;
    totalHands += hands;

    const key = String(r.dealer_id || r.dealer_name || 'unassigned');
    const cur = byDealer.get(key) || {
      dealer_id: r.dealer_id || null,
      dealer_name: r.dealer_name || 'Unassigned Dealer',
      downs: 0,
      minutes: 0,
      hands_dealt: 0,
      tips_reported: 0,
    };
    cur.downs += 1;
    cur.minutes += mins;
    cur.hands_dealt += hands;
    cur.tips_reported = Number((cur.tips_reported + tips).toFixed(2));
    byDealer.set(key, cur);
  }

  const perDownRate = totalDowns > 0 ? Number((totalTokes / totalDowns).toFixed(2)) : 0;
  const dealers = Array.from(byDealer.values())
    .map((d) => ({
      ...d,
      pooled_payout: Number((d.downs * perDownRate).toFixed(2)),
    }))
    .sort((a, b) => b.downs - a.downs || a.dealer_name.localeCompare(b.dealer_name));

  return {
    total_tokes: Number(totalTokes.toFixed(2)),
    total_downs: totalDowns,
    total_minutes: totalMinutes,
    total_hands: totalHands,
    dealer_count: dealers.length,
    per_down_rate: perDownRate,
    dealers,
  };
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const venueId = req.query.venue_id || staff.venue_id || null;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Close-Day Toke Summary')) return;

    const supabase = getSupabase();
    const { timeZone: venueTz, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const rawDate = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : businessDateKey(new Date(), venueTz, rolloverHour);
    const { rows: rawRotations } = await readAllPages(
      () => supabase
        .from('commander_dealer_rotations')
        .select('id, dealer_id, dealer_name, table_number, duration_minutes, hands_dealt, tips_reported, rotation_date, started_at')
        .eq('venue_id', venueId)
        .eq('rotation_date', rawDate),
      { maxRows: 50000 }
    );
    const rotations = sortRows(rawRotations, [['started_at', 'asc']]);

    const summary = computeCloseDayTokeSummary(rotations);

    return res.status(200).json({
      success: true,
      data: {
        date: rawDate,
        ...summary,
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /reports/close-day-toke-summary]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Failed To Compute Close-Day Toke Summary' });
    }
  }
}
