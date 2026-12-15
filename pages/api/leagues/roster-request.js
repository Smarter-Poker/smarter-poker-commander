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
import { parseLeagueConfig, sanitizeScoringSystemInput } from '../../../src/lib/commander/leagueConfig';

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
      .select('id, venue_id, scoring_system')
      .eq('id', leagueId)
      .maybeSingle();
    if (lErr) throw lErr;
    if (!league) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });

    const cfg = parseLeagueConfig(league.scoring_system);
    if (!cfg.teams_enabled) {
      return res.status(400).json({ success: false, error: { code: 'TEAMS_DISABLED', message: 'Teams Are Not Enabled For This League' } });
    }

    const captainName = user.user_metadata?.display_name || user.user_metadata?.username || user.email?.split('@')[0] || 'Captain';
    const newReq = {
      id: crypto.randomUUID(),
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

    const rawSystem = typeof league.scoring_system === 'object' && league.scoring_system
      ? league.scoring_system
      : sanitizeScoringSystemInput(league.scoring_system);
    const existing = Array.isArray(rawSystem.roster_requests) ? rawSystem.roster_requests : [];
    const nextList = [newReq, ...existing].slice(0, 100);

    const { error: uErr } = await sb
      .from('commander_leagues')
      .update({ scoring_system: sanitizeScoringSystemInput({ ...rawSystem, roster_requests: nextList }) })
      .eq('id', league.id);
    if (uErr) throw uErr;

    return res.status(201).json({ success: true, data: newReq });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[leagues/roster-request]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Submit Roster Request' } });
  }
}
