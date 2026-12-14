/**
 * Saved League Templates (2026-12-13, leagues phase 5)
 * GET    /api/commander/leagues/templates            - this room's saved templates
 * POST   /api/commander/leagues/templates            - { league_id, name?, description? } save a league's rules
 * DELETE /api/commander/leagues/templates?id=<uuid>  - remove one
 *
 * A room keeps its own one-click league formats next to the built-in three.
 * Uses commander_league_templates (installed with the leagues full suite).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { sanitizeScoringSystemInput } from '../../../src/lib/commander/leagueConfig';
import {
  loadLeagueForStaff, requireRole, sendError, cleanText, staffUuid, LEAGUE_SUPERVISOR_ROLES,
} from '../../../src/lib/commander/leagueOps';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leagues/templates');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Strip what belongs to one season, never to a reusable format. */
export function templateRules(scoring) {
  const s = sanitizeScoringSystemInput(scoring);
  if (!s || typeof s !== 'object') return s;
  const { player_aliases: _a, moved_out: _m, cancelled_weeks: _c, rules_locked: _l, ...rest } = s;
  return rest;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET, POST Or DELETE Allowed');
    }
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    const venueId = Number(staff.venue_id);
    if (!Number.isFinite(venueId)) return sendError(res, 400, 'VENUE_REQUIRED', 'Select A Venue');
    const sb = getSupabase();

    if (req.method === 'GET') {
      const { data, error } = await sb.from('commander_league_templates')
        .select('id, name, description, season, prize_pool, scoring_system, created_at')
        .eq('venue_id', venueId).order('created_at', { ascending: false }).limit(100);
      if (error) throw error;
      return res.status(200).json({ success: true, data: { templates: data || [] } });
    }

    if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Saving League Templates')) return;

    if (req.method === 'DELETE') {
      const id = String(req.query.id || '');
      if (!UUID_RE.test(id)) return sendError(res, 400, 'VALIDATION_ERROR', 'Template Required');
      const { error } = await sb.from('commander_league_templates').delete().eq('id', id).eq('venue_id', venueId);
      if (error) throw error;
      return res.status(200).json({ success: true, data: { deleted: id } });
    }

    const league = await loadLeagueForStaff(sb, res, req.body?.league_id, staff);
    if (!league) return;
    const name = cleanText(req.body?.name, 120) || `${league.name} Format`;
    const { data, error } = await sb.from('commander_league_templates').insert({
      venue_id: venueId,
      name,
      description: cleanText(req.body?.description, 500) || league.description || null,
      season: null,
      prize_pool: league.prize_pool ?? null,
      scoring_system: templateRules(league.scoring_system),
      created_by: staffUuid(staff),
    }).select('id, name').maybeSingle();
    if (error) throw error;
    return res.status(201).json({ success: true, data: { template: data } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'League Template Request Failed');
  }
}
