/**
 * Tournament Leaderboard Detail API
 * GET /api/commander/tournaments/leaderboards/[id] - Get full leaderboard with standings
 * PUT /api/commander/tournaments/leaderboards/[id] - Update leaderboard
 * DELETE /api/commander/tournaments/leaderboards/[id] - Deactivate leaderboard
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { readAllPages, sortRows } from '../../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/leaderboards/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: any active staff session for THIS venue (guardStaff + denyCrossVenue).
// NOT role-gated. This header used to claim "requires manager or owner
// role"; neither guardStaff nor guardWriteStaff performs any role check,
// so every role in commander_staff - including dealer and brush - passes.
// Stated accurately rather than aspirationally: a comment that overstates
// the guard is worse than none, because the next reader trusts it.
// Whether the cash-taking routes SHOULD be manager-only is a product
// decision, not a bug fix - see .agent/audits/.
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) return;

      // 2026-08-20 fix: this was guardWriteStaff, which returns `true` on GET
      // without verifying anything, so a season's full standings (every player
      // name and point total) were readable by anyone holding the uuid.
      const staff = await guardStaff(req, res); if (!staff) return;
      // 2026-12-10 (lane CMD-C): directing an event is for the Tournament Director roles the screens allow
      // (owner, manager, dual rate, floor). This route answered any staff session.
      if (req.method !== 'GET' && denyNonDirector(res, staff)) return;
      res.setHeader('Cache-Control', 'private, no-store');
      const { id } = req.query;

      if (req.method === 'GET') return getLeaderboard(req, res, id, staff);
      if (req.method === 'PUT') return updateLeaderboard(req, res, id, staff);
      if (req.method === 'DELETE') return deactivateLeaderboard(req, res, id, staff);

      res.setHeader('Allow', ['GET', 'PUT', 'DELETE']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

/**
 * A staff session may only touch its own venue's seasons.
 *
 * Delegates to the shared guard. The local version required BOTH venue ids to
 * be non-null before it would compare them, so a null on either side waved the
 * request through - the same fail-open shape found in six other routes.
 */
function wrongVenue(res, staff, lb) {
    return denyCrossVenue(res, staff, lb, 'Leaderboard');
}

async function loadBoard(id) {
    const { data, error } = await getSupabase()
        .from('commander_tournament_leaderboards')
        .select('*')
        .eq('id', id)
        .maybeSingle();
    if (error) throw error;
    return data;
}

async function getLeaderboard(req, res, id, staff) {
    try {
        const lb = await loadBoard(id);
        if (!lb) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Leaderboard Not Found' } });
        if (wrongVenue(res, staff, lb)) return;

        // Get all points for this leaderboard. commander_tournament_points has no
        // FK to commander_tournaments, so tournament name/date are fetched separately
        // (a PostgREST embed here errors PGRST200).
        const { rows: rawPoints } = await readAllPages(
            () => getSupabase()
                .from('commander_tournament_points')
                .select('*').neq('commander_unlisted', true)
                .eq('leaderboard_id', id),
            { maxRows: 100000 }
        );
        const points = sortRows(rawPoints, [['created_at', 'desc']]);

        // Build tournament_id -> { name, scheduled_start } map for enrichment
        const tournamentIds = [...new Set(points.map(p => p.tournament_id).filter(Boolean))];
        const tournamentMap = {};
        for (let i = 0; i < tournamentIds.length; i += 100) {
            const chunk = tournamentIds.slice(i, i + 100);
            const { rows: tournaments } = await readAllPages(
                () => getSupabase()
                    .from('commander_tournaments')
                    .select('id, name, scheduled_start')
                    .in('id', chunk),
                { maxRows: 50000 }
            );
            tournaments.forEach(t => { tournamentMap[t.id] = t; });
        }

        // Aggregate standings
        const playerMap = {};
        (points || []).forEach(p => {
            const key = p.player_id || p.player_name;
            if (!playerMap[key]) {
                playerMap[key] = {
                    player_id: p.player_id,
                    player_name: p.player_name,
                    total_points: 0,
                    events_played: 0,
                    best_finish: null,
                    results: []
                };
            }
            const totalPts = (p.points || 0) + (p.entry_points || 0);
            playerMap[key].total_points += totalPts;
            playerMap[key].events_played += 1;
            if (p.finish_position && (!playerMap[key].best_finish || p.finish_position < playerMap[key].best_finish)) {
                playerMap[key].best_finish = p.finish_position;
            }
            playerMap[key].results.push({
                tournament_name: tournamentMap[p.tournament_id]?.name,
                tournament_date: tournamentMap[p.tournament_id]?.scheduled_start,
                finish_position: p.finish_position,
                points: totalPts
            });
        });

        const standings = Object.values(playerMap || {})
            .sort((a, b) =>
                b.total_points - a.total_points ||
                (a.best_finish || 9999) - (b.best_finish || 9999) ||
                b.events_played - a.events_played
            )
            .map((player, index) => ({ ...player, rank: index + 1 }));

        return res.status(200).json({ success: true, data: { leaderboard: lb, standings } });
    } catch (error) {
        console.warn('Get leaderboard error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}

async function updateLeaderboard(req, res, id, staff) {
    try {
        const existing = await loadBoard(id);
        if (!existing) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Leaderboard Not Found' } });
        if (wrongVenue(res, staff, existing)) return;

        const updates = {};
        const allowed = ['name', 'season_start', 'season_end', 'point_for_entry', 'point_structure', 'is_active'];
        allowed.forEach(key => {
            if (req.body && req.body[key] !== undefined) updates[key] = req.body[key];
        });

        if (updates.name !== undefined) {
            const trimmed = String(updates.name).trim();
            if (!trimmed) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Season Name Is Required' } });
            }
            updates.name = trimmed.slice(0, 120);
        }

        const effectiveStart = updates.season_start ?? existing.season_start;
        const effectiveEnd = updates.season_end ?? existing.season_end;
        if (effectiveStart && effectiveEnd && new Date(effectiveEnd) < new Date(effectiveStart)) {
            return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Season End Must Not Be Before Season Start' } });
        }

        if (updates.point_for_entry !== undefined) {
            const entryPts = Number(updates.point_for_entry);
            if (!Number.isFinite(entryPts) || entryPts < 0) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Points Per Entry Must Be Zero Or Greater' } });
            }
            updates.point_for_entry = Math.trunc(entryPts);
        }

        if (Array.isArray(updates.point_structure)) {
            updates.point_structure = updates.point_structure
                .map(slot => ({
                    position: Math.trunc(Number(slot?.position ?? slot?.place)),
                    points: Number(slot?.points ?? 0)
                }))
                .filter(slot => Number.isFinite(slot.position) && slot.position > 0 && Number.isFinite(slot.points) && slot.points >= 0)
                .sort((a, b) => a.position - b.position);
        }

        // Activating a season deactivates the venue's other active seasons, so
        // the awardTournamentPoints venue fallback stays unambiguous.
        if (updates.is_active === true) {
            noteWrite(await getSupabase()
                .from('commander_tournament_leaderboards')
                .update({ is_active: false })
                .eq('venue_id', existing.venue_id)
                .eq('is_active', true)
                .neq('id', id), 'tournaments/leaderboards/[id]:commander_tournament_leaderboards.update');
        }

        const { data, error } = await getSupabase()
            .from('commander_tournament_leaderboards')
            .update(updates)
            .eq('id', id)
            .eq('venue_id', existing.venue_id)
            .select()
            .maybeSingle();

        if (error) throw error;

        return res.status(200).json({ success: true, data: { leaderboard: data } });
    } catch (error) {
        console.warn('Update leaderboard error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}

async function deactivateLeaderboard(req, res, id, staff) {
    try {
        const existing = await loadBoard(id);
        if (!existing) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Leaderboard Not Found' } });
        if (wrongVenue(res, staff, existing)) return;

        const { data, error } = await getSupabase()
            .from('commander_tournament_leaderboards')
            .update({ is_active: false })
            .eq('id', id)
            .eq('venue_id', existing.venue_id)
            .select()
            .maybeSingle();

        if (error) throw error;

        return res.status(200).json({ success: true, data: { leaderboard: data } });
    } catch (error) {
        try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.warn('Deactivate leaderboard error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}
