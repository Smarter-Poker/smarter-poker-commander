/**
 * Privacy-Safe League Sponsor Impression & Click Tracker
 * POST /api/commander/public/league-sponsor-track
 * Stores aggregate counts only (zero PII, zero IP/user-agent persistence).
 */
// Auth: PUBLIC (rate-limited privacy-safe aggregate sponsor impression/click counter)
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseLeagueConfig, sanitizeScoringSystemInput } from '../../../src/lib/commander/leagueConfig';
import { PUBLIC_LEAGUE_STATUSES } from '../leagues/active';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/league-sponsor-track');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_EVENTS = new Set(['impression', 'click']);
const VALID_SURFACES = new Set(['hub', 'embed', 'tv', 'pass', 'og']);

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const leagueId = String(body.league_id || '').trim();
    const eventType = String(body.event_type || '').trim().toLowerCase();
    const surface = VALID_SURFACES.has(String(body.surface || '').trim().toLowerCase())
      ? String(body.surface).trim().toLowerCase()
      : 'hub';

    if (!UUID_RE.test(leagueId) || !VALID_EVENTS.has(eventType)) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Valid league_id And event_type Required' } });
    }

    const sb = getSupabase();
    const { data: league, error: lErr } = await sb
      .from('commander_leagues')
      .select('id, status, scoring_system')
      .eq('id', leagueId)
      .maybeSingle();
    if (lErr) throw lErr;
    const cfg = parseLeagueConfig(league?.scoring_system);
    if (!league || cfg.practice || !PUBLIC_LEAGUE_STATUSES.includes(String(league.status || '').toLowerCase())) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
    }
    if (!cfg.sponsor?.name) {
      return res.status(200).json({ success: true, data: { tracked: false } });
    }

    const rawSystem = typeof league.scoring_system === 'object' && league.scoring_system
      ? league.scoring_system
      : sanitizeScoringSystemInput(league.scoring_system);
    const prevMetrics = rawSystem.sponsor_metrics && typeof rawSystem.sponsor_metrics === 'object'
      ? rawSystem.sponsor_metrics
      : {};
    const prevSurfaces = prevMetrics.surfaces && typeof prevMetrics.surfaces === 'object'
      ? { ...prevMetrics.surfaces }
      : {};
    const cur = prevSurfaces[surface] && typeof prevSurfaces[surface] === 'object'
      ? { impressions: Number(prevSurfaces[surface].impressions) || 0, clicks: Number(prevSurfaces[surface].clicks) || 0 }
      : { impressions: 0, clicks: 0 };

    if (eventType === 'impression') cur.impressions += 1;
    else cur.clicks += 1;
    prevSurfaces[surface] = cur;

    const nextScoring = sanitizeScoringSystemInput({
      ...rawSystem,
      sponsor_metrics: {
        surfaces: prevSurfaces,
        updated_at: new Date().toISOString(),
      },
    });

    const { error: uErr } = await sb
      .from('commander_leagues')
      .update({ scoring_system: nextScoring })
      .eq('id', league.id);
    if (uErr) throw uErr;

    return res.status(200).json({ success: true, data: { tracked: true, surface, event_type: eventType } });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[public/league-sponsor-track]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Tracking Failed' } });
  }
}
