/**
 * Team Captain Roster Request API
 * POST /api/commander/leagues/roster-request
 * Allows a signed-in team captain to propose a roster add/sub/remove for 1-tap TD approval.
 */
// Auth: USER - signed-in player submits team roster request (guardUser)
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { finalizationState } from '../../../src/lib/commander/leagueIntegrity';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leagues/roster-request');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_TYPES = new Set(['add_player', 'substitute_player', 'remove_player']);

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const user = await guardUser(req, res);
    if (!user) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const leagueId = String(body.league_id || '').trim();
    const teamName = String(body.team_name || '').trim().slice(0, 60);
    const requestType = String(body.request_type || 'add_player').trim();
    const targetPlayer = String(body.target_player_name || '').trim().slice(0, 80);
    const replacingPlayer = String(body.replacing_player_name || '').trim().slice(0, 80) || null;
    const notes = String(body.notes || '').trim().slice(0, 240) || null;

    if (!UUID_RE.test(leagueId) || !teamName || !targetPlayer || !VALID_TYPES.has(requestType)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'league_id, team_name, request_type And target_player_name Are Required' },
      });
    }

    const sb = getSupabase();
    const { data: league, error: lErr } = await sb
      .from('commander_leagues')
      .select('id, status, venue_id, venues, scoring_system')
      .eq('id', leagueId)
      .maybeSingle();
    if (lErr) throw lErr;
    if (!league) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });

    if (['completed', 'closed', 'cancelled'].includes(String(league.status || '').toLowerCase())) {
      return res.status(409).json({
        success: false,
        error: { code: 'SEASON_FINALIZED', message: 'Cannot Modify Team Rosters On A Finalized Or Closed League Season' },
      });
    }

    const { data: finAuditRows, error: finErr } = await sb
      .from('commander_league_audit_log')
      .select('id, action, payload, created_at')
      .eq('league_id', league.id)
      .in('action', ['standings_finalized', 'standings_reopened'])
      .order('created_at', { ascending: false })
      .limit(50);
    if (finErr) throw finErr;
    if (finalizationState(finAuditRows || []).finalized) {
      return res.status(409).json({
        success: false,
        error: { code: 'SEASON_FINALIZED', message: 'Final Standings Are Finalized. Reopen Standings Before Modifying Team Rosters' },
      });
    }

    const cfg = parseLeagueConfig(league.scoring_system);
    if (!cfg.teams_enabled) {
      return res.status(400).json({ success: false, error: { code: 'TEAMS_DISABLED', message: 'Teams Are Not Enabled For This League' } });
    }

    // Verify the signed-in user is enrolled on this team AND is the actual captain of the target team
    const [{ data: memRow, error: memErr }, { data: stRow, error: stErr }, { data: teamMembers, error: tmErr }, { data: priorReqs, error: prErr }] = await Promise.all([
      sb.from('commander_league_memberships')
        .select('*')
        .eq('league_id', league.id)
        .eq('player_id', user.id)
        .limit(1)
        .maybeSingle(),
      sb.from('commander_league_standings')
        .select('id, team_name, player_key')
        .eq('league_id', league.id)
        .eq('player_id', user.id)
        .limit(1)
        .maybeSingle(),
      sb.from('commander_league_memberships')
        .select('player_id, player_key, team_name, enrolled')
        .eq('league_id', league.id)
        .eq('team_name', teamName)
        .eq('enrolled', true)
        .limit(100),
      sb.from('commander_league_roster_requests')
        .select('captain_user_id, status')
        .eq('league_id', league.id)
        .eq('team_name', teamName)
        .in('status', ['approved', 'pending'])
        .order('created_at', { ascending: true })
        .limit(10),
    ]);
    if (memErr) throw memErr;
    if (stErr) throw stErr;
    if (tmErr) throw tmErr;
    if (prErr) throw prErr;
    if ((!memRow || memRow.enrolled === false) && !stRow) {
      return res.status(403).json({
        success: false,
        error: { code: 'ENROLLMENT_REQUIRED', message: 'You Must Be Enrolled In This League To Submit A Roster Request' },
      });
    }

    const callerTeam = String(memRow?.team_name || stRow?.team_name || '').trim();
    if (!callerTeam || callerTeam.toLowerCase() !== teamName.toLowerCase()) {
      return res.status(403).json({
        success: false,
        error: { code: 'NOT_TEAM_CAPTAIN', message: 'You Must Be The Designated Captain Of The Target Team To Submit Roster Requests' },
      });
    }

    const rawSystem = league.scoring_system && typeof league.scoring_system === 'object' ? league.scoring_system : {};
    const teamCaptainsMap = rawSystem.team_captains && typeof rawSystem.team_captains === 'object' ? rawSystem.team_captains : {};
    const configuredTeams = Array.isArray(rawSystem.teams) ? rawSystem.teams : [];
    const matchedTeamObj = configuredTeams.find(
      (t) => t && typeof t === 'object' && String(t.name || t.team_name || '').trim().toLowerCase() === teamName.toLowerCase()
    );
    const mapCaptainKey = Object.keys(teamCaptainsMap).find((k) => k.trim().toLowerCase() === teamName.toLowerCase());
    const explicitCaptainId =
      (mapCaptainKey ? teamCaptainsMap[mapCaptainKey] : null)
      || matchedTeamObj?.captain_user_id
      || matchedTeamObj?.captain_id
      || matchedTeamObj?.captain_player_id
      || null;

    if (explicitCaptainId) {
      const cleanExplicit = String(explicitCaptainId).startsWith('p:')
        ? String(explicitCaptainId).slice(2)
        : String(explicitCaptainId);
      if (cleanExplicit !== String(user.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'NOT_TEAM_CAPTAIN', message: 'Only The Designated Team Captain Can Submit Roster Requests For This Team' },
        });
      }
    } else if (memRow?.is_captain === false || (memRow?.role && String(memRow.role).toLowerCase() !== 'captain')) {
      return res.status(403).json({
        success: false,
        error: { code: 'NOT_TEAM_CAPTAIN', message: 'Only The Team Captain Can Submit Roster Requests' },
      });
    } else if (memRow?.is_captain !== true && String(memRow?.role || '').toLowerCase() !== 'captain') {
      const establishedCaptain = (priorReqs || []).find((r) => r?.captain_user_id)?.captain_user_id || null;
      if (establishedCaptain && String(establishedCaptain) !== String(user.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'NOT_TEAM_CAPTAIN', message: 'Another Player Is Already Registered As Captain Of This Team' },
        });
      }
    }

    const maxTeamSize = Number(cfg.team_max_size) || 0;
    if (requestType === 'add_player' && maxTeamSize > 0 && (teamMembers || []).length >= maxTeamSize) {
      return res.status(409).json({
        success: false,
        error: { code: 'TEAM_FULL', message: `${teamName} Already Has The Maximum ${maxTeamSize} Players` },
      });
    }

    const captainName = user.user_metadata?.display_name || user.user_metadata?.username || user.email?.split('@')[0] || 'Captain';
    const newReq = {
      id: crypto.randomUUID(),
      league_id: league.id,
      venue_id: league.venue_id ?? (Array.isArray(league.venues) && league.venues.length ? Number(league.venues[0]) : null),
      team_name: teamName,
      captain_user_id: user.id,
      captain_name: String(captainName).slice(0, 80),
      request_type: requestType,
      target_player_name: targetPlayer,
      replacing_player_name: replacingPlayer,
      notes,
      status: 'pending',
      created_at: new Date().toISOString(),
    };

    const { error: insErr } = await sb
      .from('commander_league_roster_requests')
      .insert(newReq);
    if (insErr) throw insErr;

    return res.status(201).json({ success: true, data: newReq });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[leagues/roster-request]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Submit Roster Request' } });
  }
}
