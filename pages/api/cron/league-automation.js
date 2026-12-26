/**
 * Opt-In Poker League Automation Cron API
 * GET / POST /api/cron/league-automation
 *
 * Handles per-league opt-in automations configured in scoring_system.automation:
 * 1. Automated League-Night Reminders (auto_reminders_hours before next scheduled event),
 *    respecting player quiet hours and fail-closed RG self-exclusion.
 * 2. Automated Post-Event Social Recap (auto_social_recap after recent completed event,
 *    deduplicated per week).
 */
// Auth: CRON_SECRET - Vercel scheduled / authorized automation endpoint
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { loadLeagueBoard } from '../../../src/lib/commander/leagueBoard';
import { sendLeagueNightReminders } from '../../../src/lib/commander/leagueAlerts';
import { publishVenueSocialEvent } from '../../../src/lib/commander/socialAutoPost';
import { isInQuietHours } from '../../../src/lib/commander/leaguePhase7';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cron/league-automation');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function verifyCronSecret(req) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  const header = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!header || header.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'GET Or POST Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    if (!process.env.CRON_SECRET || !String(process.env.CRON_SECRET).trim()) {
      return res.status(503).json({
        success: false,
        error: { code: 'CRON_NOT_CONFIGURED', message: 'Cron Secret Not Configured' },
      });
    }
    if (!verifyCronSecret(req)) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid Cron Secret' } });
    }

    const sb = getSupabase();
    const now = new Date();
    const { data: leagues, error: lErr } = await sb
      .from('commander_leagues')
      .select('id, name, season, status, venue_id, venues, prize_pool, scoring_system, season_start, season_end')
      .eq('status', 'active')
      .limit(200);
    if (lErr) throw lErr;

    const results = { checked: 0, reminders_sent: 0, social_recaps_published: 0, skipped_quiet_hours: 0 };

    for (const league of leagues || []) {
      const cfg = parseLeagueConfig(league.scoring_system);
      if (cfg.practice) continue;
      const auto = cfg.automation || {};
      if (!auto.auto_reminders_hours && !auto.auto_social_recap) continue;
      results.checked += 1;

      const allVenueIds = [...new Set([league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])]
        .filter((v) => v !== null && v !== undefined)
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0))];
      const primaryVenueId = allVenueIds[0] || null;

      if (auto.auto_reminders_hours > 0 && primaryVenueId) {
        const { timeZone } = await fetchVenueBusinessContext(sb, primaryVenueId);
        let venueNowMinutes = 12 * 60;
        try {
          const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: timeZone || 'America/Chicago',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).formatToParts(now);
          const hh = Number(parts.find((p) => p.type === 'hour')?.value || 12);
          const mm = Number(parts.find((p) => p.type === 'minute')?.value || 0);
          venueNowMinutes = (hh % 24) * 60 + mm;
        } catch {
          venueNowMinutes = 12 * 60;
        }
        if (isInQuietHours(venueNowMinutes, '22:00', '08:00')) {
          results.skipped_quiet_hours += 1;
        } else {
          const horizonIso = new Date(now.getTime() + auto.auto_reminders_hours * 3600 * 1000).toISOString();
          const { data: upcoming, error: upErr } = await sb
            .from('commander_tournaments')
            .select('id, name, scheduled_start, status, settings, venue_id')
            .in('venue_id', allVenueIds.slice(0, 25))
            .in('status', ['scheduled', 'registration'])
            .gte('scheduled_start', now.toISOString())
            .lte('scheduled_start', horizonIso)
            .order('scheduled_start', { ascending: true })
            .limit(50);
          if (upErr) {
            console.warn('[cron/league-automation] upcoming tournament read warning:', upErr.message || upErr);
            continue;
          }
          const target = (upcoming || []).find(
            (t) => Array.isArray(t.settings?.league_ids) && t.settings.league_ids.map(String).includes(String(league.id))
          );
          if (target) {
            const out = await sendLeagueNightReminders(sb, league, target);
            results.reminders_sent += Number(out?.sent) || 0;
          }
        }
      }

      if (auto.auto_social_recap && primaryVenueId) {
        const board = await loadLeagueBoard(sb, league, { sync: false, limit: 25, includeIntegrity: false });
        if (board && (board.summary?.total_events || 0) > 0 && !board.summary?.exclusion_check_failed) {
          const pub = await publishVenueSocialEvent(sb, {
            venueId: primaryVenueId,
            eventType: 'league_recap',
            data: {
              league_id: league.id,
              league_name: league.name,
              season: league.season || '',
              week: board.summary.total_events,
              events_held: board.summary.total_events,
              planned_events: board.summary.planned_events,
              prize_pool: board.summary.prize_pool,
              cut_line_rank: board.summary.cut_line_rank,
              leaders: board.standings.slice(0, 5),
              standings: board.standings.slice(0, 5),
              sponsor_name: cfg.sponsor?.name || '',
            },
          });
          if (pub?.published && !pub?.deduplicated) results.social_recaps_published += 1;
        }
      }
    }

    return res.status(200).json({ success: true, data: results });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[cron/league-automation]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'League Automation Failed' } });
  }
}
