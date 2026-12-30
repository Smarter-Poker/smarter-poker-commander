/**
 * League Standings API
 * GET /api/commander/leagues/[id]/standings
 * Per API_REFERENCE.md
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { loadLeagueBoard } from '../../../../src/lib/commander/leagueBoard';
import { writeLeagueAudit } from '../../../../src/lib/commander/leagueOps';
import { guardStaffOrTvRead } from '../../../../src/lib/commander/deviceCredential';
import { tvLeagueBoard } from '../../../../src/lib/commander/tvLeaderboardRead';
import { SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { attachPlayerPhotos } from '../../../../src/lib/commander/playerPhotos';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('leagues/[id]/standings');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF, or a paired TV of a room in the league (trimmed, never re-scores: tvLeaderboardRead.js).
// 2026-08-20 audit fix: this route is GET-only and used guardWriteStaff, which
// returns `true` for GET without verifying anything - league standings (player
// names, avatars and lifetime earnings) were public for any league id.
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const _authResult = await guardStaffOrTvRead(req, res, getSupabase);
    if (!_authResult) return;
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    const { id, recalculate } = req.query;
    const { limit = 500 } = req.query;
    const canRecalculate = Boolean(
      recalculate === '1'
      && _authResult
      && typeof _authResult === 'object'
      && SUPERVISOR_ROLES.includes(String(_authResult.role || '').toLowerCase())
    );

    try {
      // 2026-08-20 audit fix: any league id resolved for any staff member.
      // Leagues are cross-venue by design, so scope is membership-based: the
      // caller's venue must be the league's home venue or appear in its
      // `venues` array.
      const staffVenueId = (_authResult && _authResult.venue_id !== undefined && _authResult.venue_id !== null)
        ? _authResult.venue_id
        : null;

      if (staffVenueId !== null) {
        const { data: league, error: leagueErr } = await getSupabase()
          .from('commander_leagues')
          .select('id, venue_id, venues')
          .eq('id', id)
          .maybeSingle();

        if (leagueErr) {
          console.error('[leagues/standings] league lookup error:', leagueErr.message || leagueErr);
          return res.status(500).json({
            success: false,
            error: { code: 'SERVER_ERROR', message: 'Failed To Verify League Scope' }
          });
        }

        if (!league) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'League Not Found' }
          });
        }

        const want = String(staffVenueId);
        const inScope = (league.venue_id !== null && league.venue_id !== undefined
            && String(league.venue_id) === want)
          || (Array.isArray(league.venues) && league.venues.some(v => String(v) === want));

        if (!inScope) {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
          });
        }
      }

      // B-28 (2026-12-07) + leagues phase 2 (2026-12-13): loadLeagueBoard runs
      // syncLeagueWithFinishedEvents first, bringing the league up to date with
      // every finished event, then ranks it with
      // movement, cut line, CLINCHED, awards, teams and the funded pool.
      // sync=0: read the stored board without re-scoring (the TV polls every
      // 30 seconds; the completion hooks already score finished events).
      const board = await loadLeagueBoard(getSupabase(), id, {
        sync: !_authResult.isTvDevice && (String(req.query.sync ?? '1') !== '0' || canRecalculate),
        forceRecompute: canRecalculate,
        limit: Math.min(parseInt(limit) || 500, 5000),
      });
      if (!board) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
      }
      if (canRecalculate) {
        try {
          await writeLeagueAudit(getSupabase(), board.league, _authResult, 'recalculate', 'Standings recalculated from every finished event in the season');
        } catch (auditErr) {
          console.error('[leagues/standings] audit write failed', auditErr?.message || auditErr);
        }
      }

      const { event_rows: _rows, memberships: _m, ...rest } = board;
      // Signed-off payment snapshots belong on the cage endpoint only.
      if (rest.finalization) {
        const { snapshot, frozen_payouts, ...review } = rest.finalization;
        rest.finalization = review;
      }
      // Player pictures for the rows a board shows (leaderboard TV, 2026-12-23).
      rest.standings = await attachPlayerPhotos(getSupabase(), rest.standings);
      const payload = { success: true, data: _authResult.isTvDevice ? tvLeagueBoard(rest) : rest };
      return res.status(200).json(payload);

    } catch (error) {
      console.warn('Standings error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Standings' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
