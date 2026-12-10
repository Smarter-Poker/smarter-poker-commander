/**
 * Clone Tournament API
 * POST /api/commander/tournaments/[id]/clone
 *
 * Recurring-event support: copies a tournament's full configuration (buy-in
 * breakdown, structure, breaks, payouts, rebuy/add-on rules, late reg,
 * guarantee, bounty, type) into a fresh 'scheduled' tournament.
 *
 * Body:
 *   scheduled_start (required, ISO timestamp)
 *   name            (optional, defaults to the source name)
 *   count           (optional, 1-12): create N weekly instances starting at
 *                   scheduled_start, one per week (daily/weekly recurrence in
 *                   one call).
 *   interval_days   (optional, default 7 when count > 1)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { logAction } from '../../../../src/lib/commander/audit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { addDaysToKey, businessDateKey } from '../../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../../src/lib/commander/venueTimeZone';
import { buildCloneRows, flightLinkForClone, shiftStartToDay } from '../../../../src/lib/commander/tournamentClone';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/clone');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// What a copy carries lives in src/lib/commander/tournamentClone.js, shared
// with "Copy A Day" (copy-day.js) so the two cannot drift apart.
export { flightLinkForClone };

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    // 2026-12-08: copying creates tournaments, so it is a director action like
    // create (index.js). A dealer or cashier session could copy events here.
    if (denyNonDirector(res, staff)) return;
    res.setHeader('Cache-Control', 'private, no-store');

    const { id: sourceId } = req.query;
    const { scheduled_start, name, dates, flight_label: cloneFlightLabel } = req.body || {};

    let targetDates = [];
    if (Array.isArray(dates) && dates.length > 0) {
      const parsed = dates
        .slice(0, 12)
        .map((d) => new Date(d))
        .filter((d) => !isNaN(d.getTime()));
      if (parsed.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'At Least One Valid Date Is Required' }
        });
      }
      targetDates = parsed;
    } else {
      const start = scheduled_start ? new Date(scheduled_start) : null;
      if (!start || isNaN(start.getTime())) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'A Valid Scheduled Start Is Required' }
        });
      }
      targetDates = [start];
    }
    const intervalDays = Math.min(31, Math.max(1, Number(req.body?.interval_days) || 7));
    const start = targetDates[0];

    const { data: source, error: sourceErr } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', sourceId)
      .maybeSingle();

    if (sourceErr) {
      console.error('[clone] Source tournament lookup error:', sourceErr.message || sourceErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Database Error' }
      });
    }

    if (!source) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Source Tournament Not Found' }
      });
    }

    // Venue scoping: staff sessions carry venue_id; a mismatch is a hard stop.
    // One shared check. This was one of three hand-written spellings, and
    // this one fell OPEN on a null or 0 venue_id.
    if (denyCrossVenue(res, staff, source)) return;

    if (!dates?.length && Number(req.body?.count) > 1) {
      const repeats = Math.min(12, Math.floor(Number(req.body.count)));
      const zone = await fetchVenueTimeZone(getSupabase(), source.venue_id);
      const firstDay = businessDateKey(start, zone);
      for (let i = 1; i < repeats; i++) {
        targetDates.push(shiftStartToDay(start, firstDay, addDaysToKey(firstDay, i * intervalDays), zone));
      }
    }
    const count = targetDates.length;
    let parentEvent = null;
    if (source.is_multi_day && source.parent_tournament_id) {
      const { data: parentRow, error: parentErr } = await getSupabase()
        .from('commander_tournaments')
        .select('id, venue_id, scheduled_start')
        .eq('id', source.parent_tournament_id)
        .maybeSingle();
      if (parentErr) console.error('[clone] Day 2 parent lookup error:', parentErr.message || parentErr);
      if (parentRow && String(parentRow.venue_id) === String(source.venue_id)) parentEvent = parentRow;
    }

    const rows = buildCloneRows(source, targetDates, {
      name,
      flightLabel: cloneFlightLabel,
      parentEvent,
      recurring: count > 1,
      staff,
    });

    const { data: created, error } = await getSupabase()
      .from('commander_tournaments')
      .insert(rows)
      .select('id, name, scheduled_start, status');

    if (error) throw error;

    await logAction({ action: 'clone_tournament', category: 'tournament' }, {
      venueId: source.venue_id,
      staffId: staff.id,
      targetId: sourceId,
      targetType: 'commander_tournaments',
      targetName: source.name,
      metadata: { instances: (created || []).length, first_start: start.toISOString(), interval_days: intervalDays },
      req
    });

    return res.status(201).json({
      success: true,
      data: {
        tournaments: created || [],
        message: count === 1
          ? 'Tournament Cloned.'
          : `${(created || []).length} Recurring Instances Created.`
      }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[clone.js] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Clone Tournament' }
      });
    }
  }
}
