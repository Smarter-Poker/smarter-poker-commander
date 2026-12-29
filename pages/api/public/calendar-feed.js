/**
 * Unified Public RFC 5545 Calendar Feed (.ics / webcal://) (P6-15)
 * GET /api/public/calendar-feed?venue_id=<int> | ?tournament_id=<uuid> | ?league_id=<uuid>
 * (Also reachable via /api/commander/public/calendar-feed through World Hub's proxy)
 *
 * Emits strict RFC 5545 iCalendar output with CRLF (\r\n) line endings,
 * escaped commas/semicolons/newlines/backslashes, UTC timestamps, and
 * Cache-Control: public, max-age=300.
 */
// Auth: PUBLIC - read-only RFC 5545 .ics calendar feed for active venues, tournaments, and public leagues.
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { PUBLIC_LEAGUE_STATUSES } from '../leagues/active';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/calendar-feed');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_EVENT_DURATION_MS = 4 * 3600 * 1000;

/**
 * RFC 5545 Section 3.3.11 TEXT value escaping.
 */
export function escapeIcsText(value) {
  return String(value ?? '')
    .replace(/[\u2012\u2013\u2014\u2015]/g, '-')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

/**
 * Format an ISO timestamp or Date as RFC 5545 UTC `YYYYMMDDTHHMMSSZ`.
 */
export function formatIcsUtcTimestamp(input) {
  if (!input) return null;
  const dt = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(dt.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}T${pad(dt.getUTCHours())}${pad(dt.getUTCMinutes())}${pad(dt.getUTCSeconds())}Z`;
}

/**
 * Build a complete RFC 5545 VCALENDAR payload using strict CRLF (\r\n).
 */
export function buildPublicCalendarIcs({
  calendarName = 'Smarter.Poker Live Schedule',
  events = [],
  now = new Date(),
} = {}) {
  const dtStamp = formatIcsUtcTimestamp(now) || formatIcsUtcTimestamp(new Date());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Smarter.Poker//Club Commander Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];

  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || typeof ev !== 'object') continue;
    const startUtc = formatIcsUtcTimestamp(ev.start);
    if (!startUtc) continue;
    const startMs = new Date(ev.start).getTime();
    const endInput = ev.end || new Date(startMs + (Number(ev.durationMs) > 0 ? Number(ev.durationMs) : DEFAULT_EVENT_DURATION_MS));
    const endUtc = formatIcsUtcTimestamp(endInput);
    const uid = String(ev.uid || `cmdr-event-${startUtc}@commander.smarter.poker`).replace(/[\r\n]+/g, '');

    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${startUtc}`
    );
    if (endUtc) {
      lines.push(`DTEND:${endUtc}`);
    }
    lines.push(
      `SUMMARY:${escapeIcsText(ev.summary || 'Live Poker Event')}`,
      `LOCATION:${escapeIcsText(ev.location || 'Smarter.Poker Venue')}`,
      `DESCRIPTION:${escapeIcsText(ev.description || 'Smarter.Poker Club Commander Schedule')}`
    );
    if (typeof ev.url === 'string' && /^https?:\/\//i.test(ev.url.trim())) {
      lines.push(`URL:${ev.url.trim().replace(/[\r\n]+/g, '')}`);
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}

function buildVenueLocationString(venue) {
  if (!venue || typeof venue !== 'object') return 'Smarter.Poker Venue';
  const parts = [venue.name, venue.address, venue.city, venue.state].filter(
    (p) => typeof p === 'string' && p.trim()
  );
  return parts.length > 0 ? parts.join(', ') : 'Smarter.Poker Venue';
}

function formatTournamentDescription(tournament, venueName) {
  const lines = [];
  if (venueName) lines.push(`Venue: ${venueName}`);
  const buyin = Number(tournament?.buyin_amount) || 0;
  const fee = Number(tournament?.buyin_fee) || 0;
  if (buyin > 0) {
    lines.push(`Buy-In: $${buyin.toLocaleString('en-US')}${fee > 0 ? ` + $${fee.toLocaleString('en-US')}` : ''}`);
  }
  const gtd = Number(tournament?.guaranteed_pool) || 0;
  if (gtd > 0) {
    lines.push(`Guaranteed Pool: $${gtd.toLocaleString('en-US')}`);
  }
  if (tournament?.variant || tournament?.tournament_type) {
    lines.push(`Format: ${[tournament.variant, tournament.tournament_type].filter(Boolean).join(' ').toUpperCase()}`);
  }
  if (tournament?.description) {
    lines.push(String(tournament.description).trim());
  }
  if (tournament?.id) {
    lines.push(`Live Clock & Registration: https://smarter.poker/hub/commander/tournament-hub?id=${tournament.id}`);
  }
  return lines.join('\n');
}

function parsePositiveInt(raw) {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const s = String(val ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', ['GET', 'HEAD']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Or HEAD Allowed' },
      });
    }

    const tournamentId = String((Array.isArray(req.query?.tournament_id) ? req.query.tournament_id[0] : req.query?.tournament_id) || '').trim();
    const leagueId = String((Array.isArray(req.query?.league_id) ? req.query.league_id[0] : req.query?.league_id) || '').trim();
    const venueId = parsePositiveInt(req.query?.venue_id ?? req.query?.venue);
    const isSubscribe = String(req.query?.subscribe || '') === '1';

    if (!tournamentId && !leagueId && !venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Provide A Valid venue_id, tournament_id, Or league_id' },
      });
    }
    if (tournamentId && !UUID_RE.test(tournamentId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid UUID tournament_id Required' },
      });
    }
    if (leagueId && !UUID_RE.test(leagueId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid UUID league_id Required' },
      });
    }

    const sb = getSupabase();
    let calendarName = 'Smarter.Poker Live Schedule';
    let filename = 'smarter-poker-schedule.ics';
    const events = [];

    if (tournamentId) {
      const { data: tournament, error: tErr } = await sb
        .from('commander_tournaments')
        .select('id, venue_id, name, description, scheduled_start, buyin_amount, buyin_fee, guaranteed_pool, tournament_type, variant, status')
        .eq('id', tournamentId)
        .maybeSingle();
      if (tErr) throw tErr;
      if (!tournament || String(tournament.status || '').toLowerCase() === 'cancelled') {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
        });
      }

      let venue = null;
      if (tournament.venue_id) {
        const { data: vRow, error: vErr } = await sb
          .from('poker_venues')
          .select('id, name, address, city, state, is_active, is_suppressed')
          .eq('id', tournament.venue_id)
          .maybeSingle();
        if (vErr) console.warn('[public/calendar-feed] tournament venue warning:', vErr.message || vErr);
        if (vRow && (vRow.is_active === false || vRow.is_suppressed === true)) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Tournament Venue Not Available' },
          });
        }
        venue = vRow;
      }

      const venueName = venue?.name || 'Smarter.Poker Venue';
      calendarName = `${tournament.name || 'Poker Tournament'} - ${venueName}`;
      filename = `tournament-${tournament.id.slice(0, 8)}.ics`;
      events.push({
        uid: `tournament-${tournament.id}@commander.smarter.poker`,
        start: tournament.scheduled_start,
        summary: tournament.name || 'Live Poker Tournament',
        location: buildVenueLocationString(venue),
        description: formatTournamentDescription(tournament, venueName),
        url: `https://smarter.poker/hub/commander/tournament-hub?id=${encodeURIComponent(tournament.id)}`,
      });
    } else if (leagueId) {
      const { data: league, error: lErr } = await sb
        .from('commander_leagues')
        .select('id, name, season, status, venue_id, venues, scoring_system, season_start, season_end')
        .eq('id', leagueId)
        .maybeSingle();
      if (lErr) throw lErr;
      const cfg = parseLeagueConfig(league?.scoring_system);
      if (
        !league
        || cfg.practice
        || !cfg.public_standings
        || !PUBLIC_LEAGUE_STATUSES.includes(String(league.status || '').toLowerCase())
      ) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'League Not Found' },
        });
      }

      const venueIds = [...new Set([league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])]
        .filter((v) => v !== null && v !== undefined)
        .map(Number)
        .filter(Number.isFinite))];
      const primaryVenueId = venueIds[0] || null;
      let venue = null;
      if (primaryVenueId) {
        const { data: vRow, error: vErr } = await sb
          .from('poker_venues')
          .select('id, name, address, city, state')
          .eq('id', primaryVenueId)
          .maybeSingle();
        if (vErr) console.warn('[public/calendar-feed] league venue warning:', vErr.message || vErr);
        venue = vRow;
      }

      let tournaments = [];
      if (venueIds.length > 0) {
        const cutoffIso = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
        const { data: tRows, error: tErr } = await sb
          .from('commander_tournaments')
          .select('id, name, description, scheduled_start, buyin_amount, buyin_fee, guaranteed_pool, tournament_type, variant, status, settings')
          .in('venue_id', venueIds.slice(0, 25))
          .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table'])
          .gte('scheduled_start', cutoffIso)
          .order('scheduled_start', { ascending: true })
          .limit(100);
        if (tErr) throw tErr;
        tournaments = tRows || [];
      }

      const linked = tournaments.filter(
        (t) => Array.isArray(t.settings?.league_ids) && t.settings.league_ids.map(String).includes(String(league.id))
      );
      const list = linked;
      const locationStr = buildVenueLocationString(venue);

      calendarName = `${league.name || 'Poker League'}${league.season ? ` (${league.season})` : ''}`;
      filename = `league-${league.id.slice(0, 8)}.ics`;
      for (const t of list) {
        events.push({
          uid: `league-${league.id}-event-${t.id}@commander.smarter.poker`,
          start: t.scheduled_start,
          summary: t.name || league.name,
          location: locationStr,
          description: `${league.name}${league.season ? ` (${league.season})` : ''}\nLive Standings: https://smarter.poker/hub/commander/leagues/${league.id}`,
          url: `https://smarter.poker/hub/commander/leagues/${encodeURIComponent(league.id)}`,
        });
      }
    } else if (venueId) {
      const { data: venue, error: vErr } = await sb
        .from('poker_venues')
        .select('id, name, address, city, state, is_active, is_suppressed')
        .eq('id', venueId)
        .maybeSingle();
      if (vErr) throw vErr;
      if (!venue || venue.is_active === false || venue.is_suppressed === true) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Venue Not Found' },
        });
      }

      const cutoffIso = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
      const { data: tRows, error: tErr } = await sb
        .from('commander_tournaments')
        .select('id, venue_id, name, description, scheduled_start, buyin_amount, buyin_fee, guaranteed_pool, tournament_type, variant, status')
        .eq('venue_id', venueId)
        .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table'])
        .gte('scheduled_start', cutoffIso)
        .order('scheduled_start', { ascending: true })
        .limit(100);
      if (tErr) throw tErr;

      const locationStr = buildVenueLocationString(venue);
      calendarName = `${venue.name || 'Poker Room'} Live Tournament Schedule`;
      filename = `venue-${venueId}-schedule.ics`;

      for (const t of tRows || []) {
        events.push({
          uid: `venue-${venueId}-tournament-${t.id}@commander.smarter.poker`,
          start: t.scheduled_start,
          summary: t.name || `${venue.name} Tournament`,
          location: locationStr,
          description: formatTournamentDescription(t, venue.name),
          url: `https://smarter.poker/hub/commander/tournament-hub?id=${encodeURIComponent(t.id)}`,
        });
      }
    }

    const ics = buildPublicCalendarIcs({ calendarName, events });
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `${isSubscribe ? 'inline' : 'attachment'}; filename="${filename}"`
    );
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'HEAD') {
      return res.status(200).end();
    }
    return res.status(200).send(ics);
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[public/calendar-feed]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Calendar Feed Unavailable' },
      });
    }
  }
}
