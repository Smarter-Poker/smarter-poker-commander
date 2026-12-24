/**
 * Copy A Day (Table Captain "Copy Days")
 * POST /api/commander/tournaments/copy-day
 *
 * Copies every tournament scheduled on one business day of the venue to one
 * or more other days, each at the same wall-clock time at the venue.
 *
 * Body:
 *   source_date   'YYYY-MM-DD', the venue business day to copy
 *   target_dates  ['YYYY-MM-DD', ...], 1-14 days, none equal to source_date
 *
 * A copy whose name and start already exist at the venue is skipped, so a
 * double press or a repeat run never creates duplicates. Cancelled events are
 * not copied. What each copy carries is decided by tournamentClone.js, the
 * same code the single-event copy uses.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { logAction } from '../../../src/lib/commander/audit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { denyNonDirector } from '../../../src/lib/commander/tournamentRoles';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { buildCloneRows, shiftStartToDay } from '../../../src/lib/commander/tournamentClone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

export const MAX_TARGET_DAYS = 14;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/copy-day');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** Validated, de-duplicated target days, or an error message. */
export function parseCopyDayBody(body) {
  const sourceDate = body && body.source_date;
  if (!isDateKey(sourceDate)) return { error: 'Choose The Day To Copy' };
  const raw = Array.isArray(body.target_dates) ? body.target_dates : [];
  const targets = [...new Set(raw.filter((d) => isDateKey(d)))];
  if (targets.length === 0) return { error: 'Choose At Least One Day To Copy To' };
  if (targets.length > MAX_TARGET_DAYS) return { error: `Copy To At Most ${MAX_TARGET_DAYS} Days At Once` };
  if (targets.includes(sourceDate)) return { error: 'A Day Cannot Be Copied Onto Itself' };
  return { sourceDate, targets };
}

const copyKey = (name, startIso) => `${String(name || '').trim().toLowerCase()}|${new Date(startIso).getTime()}`;

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    res.setHeader('Cache-Control', 'private, no-store');
    if (denyNonDirector(res, staff)) return;

    const requestedVenueId = req.body && typeof req.body === 'object' ? req.body.venue_id : undefined;
    const venueId = requestedVenueId ?? staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Tournament')) return;
    const parsed = parseCopyDayBody(req.body || {});
    if (parsed.error) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: parsed.error } });
    }
    const { sourceDate, targets } = parsed;
    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);

    const sourceRange = businessDayRange(sourceDate, timeZone, rolloverHour);
    const { data: sources, error: sourceErr } = await supabase
      .from('commander_tournaments')
      .select('*')
      .eq('venue_id', venueId)
      .gte('scheduled_start', sourceRange.start)
      .lt('scheduled_start', sourceRange.end)
      .neq('status', 'cancelled')
      .order('scheduled_start', { ascending: true });
    if (sourceErr) {
      console.error('[copy-day] source lookup error:', sourceErr.message || sourceErr);
      return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Failed To Load That Day' } });
    }
    if (!sources || sources.length === 0) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'No Tournaments On That Day To Copy' } });
    }

    // Day 2 parents, for flights copied into the same multi-day event.
    const parentIds = [...new Set(sources.filter((s) => s.is_multi_day && s.parent_tournament_id).map((s) => s.parent_tournament_id))];
    const parents = new Map();
    if (parentIds.length > 0) {
      const { data: parentRows, error: parentErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, scheduled_start')
        .in('id', parentIds);
      if (parentErr) console.error('[copy-day] Day 2 parent lookup error:', parentErr.message || parentErr);
      for (const p of parentRows || []) {
        if (String(p.venue_id) === String(venueId)) parents.set(p.id, p);
      }
    }

    // What already exists on the target days, so a repeat never duplicates.
    const ranges = targets.map((d) => businessDayRange(d, timeZone, rolloverHour));
    const firstStart = ranges.map((r) => r.start).sort()[0];
    const lastEnd = ranges.map((r) => r.end).sort().slice(-1)[0];
    const { data: existing, error: existingErr } = await supabase
      .from('commander_tournaments')
      .select('name, scheduled_start')
      .eq('venue_id', venueId)
      .gte('scheduled_start', firstStart)
      .lt('scheduled_start', lastEnd)
      .neq('status', 'cancelled');
    if (existingErr) {
      console.error('[copy-day] existing lookup error:', existingErr.message || existingErr);
      return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Failed To Check The Target Days' } });
    }
    const taken = new Set((existing || []).map((e) => copyKey(e.name, e.scheduled_start)));

    const rows = [];
    let skipped = 0;
    for (const source of sources) {
      const starts = [];
      for (const target of targets) {
        const startAt = shiftStartToDay(source.scheduled_start, sourceDate, target, timeZone);
        if (!startAt) continue;
        const key = copyKey(source.name, startAt.toISOString());
        if (taken.has(key)) { skipped += 1; continue; }
        taken.add(key);
        starts.push(startAt);
      }
      if (starts.length === 0) continue;
      rows.push(...buildCloneRows(source, starts, {
        recurring: targets.length > 1,
        parentEvent: parents.get(source.parent_tournament_id) || null,
        staff,
      }));
    }

    let created = [];
    if (rows.length > 0) {
      const { data, error } = await supabase
        .from('commander_tournaments')
        .insert(rows)
        .select('id, name, scheduled_start, status');
      if (error) throw error;
      created = data || [];
      if (created.length > 0 && rows.some((r) => r.broadcast_to_smarter !== false)) {
        try {
          const { error: venueFlagErr } = await supabase
            .from('poker_venues')
            .update({ has_tournaments: true })
            .eq('id', venueId)
            .neq('has_tournaments', true);
          if (venueFlagErr) {
            console.warn('[tournaments/copy-day] has_tournaments sync warning:', venueFlagErr.message || venueFlagErr);
          }
        } catch (venueFlagErr) {
          console.warn('[tournaments/copy-day] has_tournaments sync warning:', venueFlagErr?.message || venueFlagErr);
        }
      }
    }

    await logAction({ action: 'copy_tournament_day', category: 'tournament' }, {
      venueId,
      staffId: staff.id,
      targetType: 'commander_tournaments',
      targetName: `Copy Of ${sourceDate}`,
      metadata: { source_date: sourceDate, target_dates: targets, created: created.length, skipped },
      req
    });

    const made = created.length;
    return res.status(made > 0 ? 201 : 200).json({
      success: true,
      data: {
        tournaments: created,
        created: made,
        skipped,
        message: made === 0
          ? 'Nothing To Copy: Those Days Already Have These Tournaments.'
          : `${made} Tournament${made === 1 ? '' : 's'} Created${skipped ? `, ${skipped} Already There` : ''}.`,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[copy-day] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Copy The Day' } });
    }
  }
}
