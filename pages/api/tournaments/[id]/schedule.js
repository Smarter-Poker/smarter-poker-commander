import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { isDateKey, venueTimeZone } from '../../../../src/lib/commander/businessDate';
import { logAction } from '../../../../src/lib/commander/audit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { isStaleWrite } from '../../../../src/lib/commander/dbErrors';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { applyTournamentSettingsPatch } from '../../../../src/lib/commander/tournamentSettingsPatch';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const fail = (status, message) => res.status(status).json({ success: false, error: { message } });
  if (req.method !== 'POST') { res.setHeader('Allow','POST'); return fail(405, 'Method Not Allowed'); }
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff || denyNonDirector(res, staff)) return;
    const { venue_id, zone, local_start, scope, action, expected, settings_patch } = req.body || {};
    if (denyCrossVenue(res, staff, { venue_id })) return;
    const db = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co',
      requireServiceRoleKey('tournaments/[id]/schedule')
    );
    if (action === 'settings_patch') {
      if (!settings_patch || typeof settings_patch !== 'object' || Array.isArray(settings_patch)) {
        return fail(400, 'settings_patch object required');
      }
      const patched = await applyTournamentSettingsPatch(db, {
        tournamentId: req.query.id,
        venueId: staff.venue_id,
        patch: settings_patch,
      });
      if (patched.notFound) return fail(404, 'Tournament not found');
      if (patched.conflict) return fail(409, 'Tournament settings changed concurrently. Refresh and retry.');
      if (patched.error) throw patched.error;
      return res.status(200).json({ success: true, data: { settings: patched.settings } });
    }
    if (!['preview','apply'].includes(action) || !['one','future'].includes(scope)
      || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/.test(local_start) || !isDateKey(local_start.slice(0, 10))
      || (action === 'apply' && (!Array.isArray(expected) || !expected.length))) return fail(400, 'Invalid schedule request');
    const { data: venue, error: venueError } = await db.from('poker_venues').select('timezone, state').eq('id', staff.venue_id).maybeSingle();
    if (venueError || !venue) throw venueError || new Error('Venue unavailable');
    const venueZone = venueTimeZone(venue);
    if (zone !== venueZone) return fail(409, 'Venue time zone changed. Refresh the tournament list.');
    const { data, error } = await db.rpc('commander_reschedule_tournaments', {
      p_venue_id: staff.venue_id, p_id: req.query.id, p_zone: venueZone,
      p_scope: scope, p_local_start: local_start, p_expected: action === 'apply' ? expected : null,
    });
    if (error) {
      if (error.code === 'P0002') return fail(404, 'Tournament not found');
      if (isStaleWrite(error)) return fail(409, error.message);
      if (error.code?.startsWith('22')) return fail(400, error.message);
      throw error;
    }
    if (action === 'apply') {
      if (settings_patch && typeof settings_patch === 'object' && !Array.isArray(settings_patch)) {
        const patched = await applyTournamentSettingsPatch(db, {
          tournamentId: req.query.id,
          venueId: staff.venue_id,
          patch: settings_patch,
        });
        if (patched.conflict) return fail(409, 'Tournament settings changed concurrently. Refresh and retry.');
        if (patched.error) throw patched.error;
      }
      await logAction({ action: 'reschedule_tournament', category: 'tournament' }, {
        venueId: staff.venue_id, staffId: staff.id, targetId: req.query.id, targetType: 'commander_tournaments',
        metadata: { scope, changes: data }, req,
      });
    }
    return res.status(200).json({ success: true, data });
  } catch (error) {
    reportApiError(error, req);
    return fail(500, 'Tournament schedule unavailable');
  }
}
