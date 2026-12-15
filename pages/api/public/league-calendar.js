/**
 * Subscribable League Calendar Feed (.ics / webcal://)
 * GET /api/commander/public/league-calendar?league_id=<uuid>
 */
// Auth: PUBLIC (read-only RFC 5545 .ics calendar feed; excludes practice leagues)
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { buildLeagueCalendarIcs } from '../../../src/lib/commander/leaguePhase6';
import { PUBLIC_LEAGUE_STATUSES } from '../leagues/active';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/league-calendar');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', ['GET', 'HEAD']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Or HEAD Allowed' } });
    }
    const leagueId = String(req.query.league_id || '').trim();
    if (!UUID_RE.test(leagueId)) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Valid league_id Required' } });
    }

    const sb = getSupabase();
    const { data: league, error: lErr } = await sb
      .from('commander_leagues')
      .select('id, name, season, status, venue_id, venues, scoring_system, season_start, season_end')
      .eq('id', leagueId)
      .maybeSingle();
    if (lErr) throw lErr;
    const cfg = parseLeagueConfig(league?.scoring_system);
    if (!league || cfg.practice || !cfg.public_standings || !PUBLIC_LEAGUE_STATUSES.includes(String(league.status || '').toLowerCase())) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
    }

    const venueIds = [...new Set([league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])]
      .filter((v) => v !== null && v !== undefined)
      .map(Number)
      .filter(Number.isFinite))];
    const primaryVenueId = venueIds[0] || null;

    let venueName = 'Smarter.Poker Venue';
    if (primaryVenueId) {
      const { data: venue, error: vErr } = await sb.from('poker_venues').select('name').eq('id', primaryVenueId).maybeSingle();
      if (vErr) console.warn('[public/league-calendar] venue lookup warning:', vErr.message || vErr);
      if (venue?.name) venueName = venue.name;
    }

    let tournaments = [];
    if (venueIds.length > 0) {
      const { data: tRows, error: tErr } = await sb
        .from('commander_tournaments')
        .select('id, name, scheduled_start, status, settings')
        .in('venue_id', venueIds.slice(0, 25))
        .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table'])
        .order('scheduled_start', { ascending: true })
        .limit(100);
      if (tErr) throw tErr;
      tournaments = tRows || [];
    }

    const linked = (tournaments || []).filter(
      (t) => Array.isArray(t.settings?.league_ids) && t.settings.league_ids.map(String).includes(String(league.id))
    );
    const list = linked.length ? linked : (tournaments || []).slice(0, 20);

    const ics = buildLeagueCalendarIcs(league, list, venueName);
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="league-${league.id.slice(0, 8)}.ics"`);
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=900');
    if (req.method === 'HEAD') return res.status(200).end();
    return res.status(200).send(ics);
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[public/league-calendar]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Calendar Feed Unavailable' } });
  }
}
