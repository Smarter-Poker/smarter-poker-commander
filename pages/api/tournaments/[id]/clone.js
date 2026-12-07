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

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Configuration columns copied verbatim from the source tournament.
const CONFIG_COLUMNS = [
  'venue_id', 'description', 'tournament_type', 'variant',
  'buyin_amount', 'buyin_fee', 'starting_chips',
  'late_registration_levels', 'min_entries', 'max_entries', 'guaranteed_pool',
  'blind_structure', 'break_schedule', 'payout_structure',
  // 2026-08-20 audit fix: paying_places was omitted, so every clone silently
  // reverted to the column default of 3 paid places no matter how the source
  // event was configured. is_multi_day/total_days were lost the same way and
  // turned a Day 1/Day 2 event into a one-day freezeout.
  'paying_places', 'is_multi_day', 'total_days',
  // 2026-08-22: the same class again. is_multi_day IS copied, so a clone is a
  // Day 1/Day 2 event - but resume_time was not, and bag-and-tag prints it on
  // every bag tag (`resume_time || null`). Every clone therefore sent the field
  // home with a BLANK RETURN TIME on paper. registration_opens was lost too, so
  // the registration window never opened on schedule, and flight_label meant
  // Flight A and Flight B were indistinguishable.
  'registration_opens', 'resume_time', 'flight_label',
  'allows_rebuys', 'rebuy_amount', 'rebuy_chips', 'max_rebuys', 'rebuy_end_level',
  'allows_addon', 'addon_amount', 'addon_chips', 'addon_at_break',
  'bounty_amount', 'broadcast_to_smarter', 'series_id', 'leaderboard_id'
];

// 2026-12-07 QA sweep: copying a Day 1A flight to make Day 1B/1C produced
// orphans - parent_tournament_id and current_day were not copied, so the new
// flights were not linked to their Day 2 and merge-flights could not see them,
// and every copy kept the label "Day 1A". A copy keeps the source's Day 2 link
// only when that Day 2 still starts after the copy (a weekly repeat of a whole
// multi-day event must not hang off last week's Day 2), and the caller may
// give the copy its own flight label.
export function flightLinkForClone(source, parent, startAt, flightLabel) {
  const out = {};
  if (source && source.is_multi_day) {
    if (source.current_day != null) out.current_day = source.current_day;
    const parentStart = parent && parent.scheduled_start ? new Date(parent.scheduled_start).getTime() : NaN;
    out.parent_tournament_id = (source.parent_tournament_id && Number.isFinite(parentStart) && parentStart > startAt.getTime())
      ? source.parent_tournament_id
      : null;
    const label = typeof flightLabel === 'string' ? flightLabel.trim() : '';
    if (label) out.flight_label = label.slice(0, 40);
  }
  return out;
}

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
      const count = Math.min(12, Math.max(1, Number(req.body?.count) || 1));
      const intervalDays = Math.min(31, Math.max(1, Number(req.body?.interval_days) || 7));
      for (let i = 0; i < count; i++) {
        targetDates.push(new Date(start.getTime() + i * intervalDays * 24 * 60 * 60 * 1000));
      }
    }
    const count = targetDates.length;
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

    const config = {};
    for (const col of CONFIG_COLUMNS) {
      if (source[col] !== undefined) config[col] = source[col];
    }
    // Carry display settings (clock color, theme) but never live clock state.
    const sourceSettings = source.settings && typeof source.settings === 'object' ? source.settings : {};
    const { clock_state: _dropped, ...carriedSettings } = sourceSettings;

    // Preserve relative time offsets for registration_opens and resume_time instead
    // of stamping stale past dates from the source tournament onto future clones.
    const sourceStartMs = source.scheduled_start ? new Date(source.scheduled_start).getTime() : NaN;
    const shiftRelativeTimestamp = (rawTs, targetStartAt) => {
      if (!rawTs) return null;
      const origMs = new Date(rawTs).getTime();
      if (!Number.isFinite(origMs) || !Number.isFinite(sourceStartMs)) return null;
      const offsetMs = origMs - sourceStartMs;
      return new Date(targetStartAt.getTime() + offsetMs).toISOString();
    };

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

    const rows = targetDates.map((startAt) => ({
      ...config,
      name: name || source.name,
      status: 'scheduled',
      scheduled_start: startAt.toISOString(),
      registration_opens: shiftRelativeTimestamp(source.registration_opens, startAt),
      resume_time: shiftRelativeTimestamp(source.resume_time, startAt),
      current_level: 0,
      ...flightLinkForClone(source, parentEvent, startAt, cloneFlightLabel),
      settings: carriedSettings,
      created_by: staff.role === 'owner' ? null : staff.id
    }));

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
