/**
 * League Detail API
 * GET /api/commander/leagues/[id] - Get league details
 * PUT / PATCH /api/commander/leagues/[id] - Update or close league (staff-only, venue-scoped)
 * Per API_REFERENCE.md
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { leagueBelongsToVenue } from '../index';
import { PUBLIC_LEAGUE_COLUMNS, isPublicLeague, publicLeague } from '../active';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { sanitizeScoringSystemInput, parseLeagueConfig, rulesWithSeasonState, resolvePlayerAlias } from '../../../../src/lib/commander/leagueConfig';
import { approveLockedChange, writeLeagueAudit, VALID_LEAGUE_STATUSES } from '../../../../src/lib/commander/leagueOps';
import { verifySharedVenueOperator } from '../../../../src/lib/commander/crossVenueVouchers';
import { invalidateLeagueBoardCache } from '../../../../src/lib/commander/leaguePhase6';
import { invalidateDbBoardSnapshot } from '../../../../src/lib/commander/leaguePhase7';
import { syncLeagueWithFinishedEvents, upcomingLeagueEvents } from '../../../../src/lib/commander/leagueStandings';
import { isClubJaqkProtectedDemoMutation } from '../../../../src/lib/commander/clubJaqkDemo24x7';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('leagues/[id]/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}


export default async function handler(req, res) {
  try {
    if (['PUT', 'PATCH'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      const staff = await guardStaff(req, res);
      if (!staff) return;
      // 2026-12-10 route audit (CMD-D): changing a league (prize pool, season,
      // status) answered any staff session. Only the Leagues page sends this:
      // owner, manager, dual rate and floor.
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Changing A League')) return;
      res.setHeader('Cache-Control', 'private, no-store');
      return updateLeague(req, res, staff);
    }

    if (req.method === 'DELETE') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      const staff = await guardStaff(req, res);
      if (!staff) return;
      if (isClubJaqkProtectedDemoMutation(req, staff, staff.venue_id)) {
        res.setHeader('Cache-Control', 'private, no-store');
        return res.status(403).json({
          success: false,
          code: 'DEMO_PROTECTED',
          demo_protected: true,
          error: {
            code: 'DEMO_PROTECTED',
            message: 'Canonical Club JAQK Sample League Cannot Be Deleted In Shared 24/7 Demo Mode.',
          },
        });
      }
      res.setHeader('Allow', ['GET', 'PUT', 'PATCH']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'GET, PUT, Or PATCH Allowed' }
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET', 'PUT', 'PATCH']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'GET, PUT, Or PATCH Allowed' }
      });
    }

    const { id } = req.query;

    try {
      // Get league details
      const { data: league, error: leagueError } = await getSupabase()
        .from('commander_leagues')
        // Route audit 2026-12-10 (CMD-G): this read needs no sign-in, so it
        // sends the public columns the league list already sends, not every
        // column (the organizer's account id was among them).
        .select(PUBLIC_LEAGUE_COLUMNS)
        .eq('id', id)
        .maybeSingle();

      // Same rule as the public list: a draft or cancelled league is not shown.
      if (leagueError || !league || !isPublicLeague(league)) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'League Not Found' }
        });
      }

      // Get exact player count
      const { count: playerCount, error: countErr } = await getSupabase()
        .from('commander_league_standings')
        .select('id', { count: 'exact', head: true }).neq('commander_unlisted', true)
        .eq('league_id', id);
      if (countErr) {
        console.error('[leagues/[id]] player count error:', countErr.message || countErr);
      }

      let upcoming = [];
      try {
        upcoming = await upcomingLeagueEvents(getSupabase(), league);
      } catch (upErr) {
        console.error('[leagues/[id]] upcoming events error:', upErr?.message || upErr);
      }

      // Check if current user is joined (if authenticated)
      let isJoined = false;
      const authHeader = req.headers.authorization;
      if (authHeader) {
        const token = authHeader.replace('Bearer ', '');
        const { data: authData, error: authErr } = await getSupabase().auth.getUser(token);
        if (authErr) {
          console.error('[leagues/[id]] optional auth check error:', authErr.message || authErr);
        }
        const user = authData?.user;
        if (user) {
          // Joined = on the roster OR already on the board. A player who just
          // joined has a roster row but no standings yet.
          const myKey = resolvePlayerAlias(`p:${user.id}`, parseLeagueConfig(league.scoring_system).player_aliases);
          const [{ data: standing, error: standingErr }, { data: membership, error: membershipErr }] = await Promise.all([
            getSupabase().from('commander_league_standings').select('id').neq('commander_unlisted', true).eq('league_id', id).eq('player_key', myKey).maybeSingle(),
            getSupabase().from('commander_league_memberships').select('id, enrolled').neq('commander_unlisted', true).eq('league_id', id).eq('player_key', myKey).maybeSingle(),
          ]);
          if (standingErr) console.error('[leagues/[id]] standing lookup error:', standingErr.message || standingErr);
          if (membershipErr) console.error('[leagues/[id]] membership lookup error:', membershipErr.message || membershipErr);
          isJoined = Boolean(standing) || Boolean(membership?.enrolled);
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          league: {
            ...publicLeague(league),
            player_count: playerCount || 0
          },
          events: upcoming,
          is_joined: isJoined
        }
      });

    } catch (error) {
      console.warn('League detail error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch League' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function updateLeague(req, res, staff) {
  const { id } = req.query;
  if (!id) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'League ID Required' }
    });
  }

  try {
    const { data: existing, error: fetchErr } = await getSupabase()
      .from('commander_leagues')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'League Not Found' }
      });
    }

    const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : null;

    if (!leagueBelongsToVenue(existing, staffVenueId)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    const body = req.body || {};
    if (
      body.status !== undefined
      && ['cancelled', 'archived', 'completed', 'closed', 'inactive'].includes(
        String(body.status || '').trim().toLowerCase(),
      )
      && isClubJaqkProtectedDemoMutation(req, staff, existing.venue_id ?? staffVenueId)
    ) {
      return res.status(403).json({
        success: false,
        code: 'DEMO_PROTECTED',
        demo_protected: true,
        error: {
          code: 'DEMO_PROTECTED',
          message: 'Canonical Club JAQK Sample League Cannot Be Cancelled Or Archived In Shared 24/7 Demo Mode.',
        },
      });
    }
    const updates = {};
    const allowed = ['name', 'description', 'season', 'scoring_system', 'season_start', 'season_end', 'prize_pool', 'status'];
    for (const k of allowed) {
      if (body[k] !== undefined) updates[k] = body[k];
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Editable Fields Were Provided' }
      });
    }

    if (updates.name !== undefined) {
      const trimmed = String(updates.name).trim();
      if (!trimmed) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'League Name Required' }
        });
      }
      updates.name = trimmed;
    }

    if (updates.status !== undefined && !VALID_LEAGUE_STATUSES.includes(updates.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid League Status' }
      });
    }

    const effectiveStart = updates.season_start ?? existing.season_start;
    const effectiveEnd = updates.season_end ?? existing.season_end;
    if (effectiveStart && effectiveEnd && new Date(effectiveEnd) < new Date(effectiveStart)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Season End Must Not Be Before Season Start' }
      });
    }

    if (updates.season !== undefined) {
      updates.season = updates.season === null || String(updates.season).trim() === ''
        ? null
        : String(updates.season).trim().slice(0, 80);
    }

    let lockApprover = null;
    if (updates.scoring_system !== undefined) {
      const prevCfg = parseLeagueConfig(existing.scoring_system);
      const incoming = sanitizeScoringSystemInput(updates.scoring_system);
      // Merges and the lock live in the same JSON; an edit from the builder
      // must never drop them.
      // Season state (merges, moves, cancelled weeks, the lock) is never taken
      // from the editor's copy, which may be stale; it is carried from the DB.
      updates.scoring_system = typeof incoming === 'object' && incoming
        ? rulesWithSeasonState(incoming, existing.scoring_system)
        : incoming;
      const nextCfg = parseLeagueConfig(updates.scoring_system);
      if (nextCfg.parent_league_id && String(nextCfg.parent_league_id) !== String(prevCfg.parent_league_id || '')) {
        if (String(nextCfg.parent_league_id) === String(id)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'A League Cannot Be Its Own Parent Circuit League' }
          });
        }
        const { data: parentLeague, error: pErr } = await getSupabase()
          .from('commander_leagues')
          .select('id, venue_id, venues, status')
          .eq('id', nextCfg.parent_league_id)
          .maybeSingle();
        if (pErr) throw pErr;
        if (!parentLeague || parentLeague.status === 'cancelled') {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Parent Circuit League Not Found' }
          });
        }
        const feederVenues = [existing.venue_id, ...(Array.isArray(existing.venues) ? existing.venues : [])]
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0);
        const parentVenues = [parentLeague.venue_id, ...(Array.isArray(parentLeague.venues) ? parentLeague.venues : [])]
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0);
        if (feederVenues.length === 0 || parentVenues.length === 0) {
          return res.status(403).json({
            success: false,
            error: { code: 'CROSS_VENUE_UNAUTHORIZED', message: 'Cannot Verify Shared Venue Ownership For Parent League' }
          });
        }
        for (const fVid of feederVenues) {
          for (const pVid of parentVenues) {
            if (fVid !== pVid) {
              const sharedCheck = await verifySharedVenueOperator(getSupabase(), fVid, pVid);
              if (!sharedCheck.ok) {
                return res.status(sharedCheck.error.status).json({
                  success: false,
                  error: { code: sharedCheck.error.code, message: sharedCheck.error.message }
                });
              }
            }
          }
        }
      }
      // Rules lock: changing a locked formula needs a manager (or a manager PIN).
      if (prevCfg.rules_locked && JSON.stringify(sanitizeScoringSystemInput(existing.scoring_system)) !== JSON.stringify(updates.scoring_system)) {
        lockApprover = await approveLockedChange(res, existing, staff, body.manager_pin);
        if (!lockApprover) return;
      }
    }

    if (updates.prize_pool !== undefined) {
      if (updates.prize_pool === '' || updates.prize_pool === null) {
        updates.prize_pool = null;
      } else {
        const num = Number(updates.prize_pool);
        if (!Number.isFinite(num) || num < 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Prize Pool Must Be Zero Or Greater' }
          });
        }
        updates.prize_pool = num;
      }
    }

    const { data: updated, error: updErr } = await getSupabase()
      .from('commander_leagues')
      .update(updates)
      .eq('id', id)
      .select()
      .maybeSingle();

    if (updErr) throw updErr;

    if (updated) {
      // The public board serves a stored copy; it must not outlive this edit.
      invalidateLeagueBoardCache(id);
      await invalidateDbBoardSnapshot(getSupabase(), id);
      const changed = Object.keys(updates);
      const before = Object.fromEntries(changed.map(k => [k, existing[k] ?? null]));
      await writeLeagueAudit(getSupabase(), updated, staff, updates.scoring_system !== undefined ? 'rules_edited' : 'league_edited',
        `${updates.scoring_system !== undefined ? 'Scoring rules edited' : 'League details edited'}: ${changed.join(', ')}${lockApprover && lockApprover !== staff ? ` (approved by ${lockApprover.display_name || lockApprover.name || 'manager'} PIN)` : ''}`,
        { before, after: updates });
    }

    // If scoring rules or season window changed, recompute standings from finished events.
    if (updated && (updates.scoring_system !== undefined || updates.season_start !== undefined || updates.season_end !== undefined)) {
      try {
        await syncLeagueWithFinishedEvents(getSupabase(), updated, { forceRecompute: true });
      } catch (recalcErr) {
        console.warn('[leagues/[id]] recalculation after rule edit failed:', recalcErr?.message || recalcErr);
      }
    }

    return res.status(200).json({ success: true, data: { league: updated } });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[leagues/[id]] Update league error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Update League' }
    });
  }
}
