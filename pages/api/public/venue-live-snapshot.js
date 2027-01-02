/**
 * Public Venue Live Telemetry Snapshot API
 * GET /api/public/venue-live-snapshot?venue_id=<id>
 * (Also reachable via /api/commander/public/venue-live-snapshot?venue_id=<id>)
 *
 * Compact real-time room telemetry for World Hub Poker Near Me live directory cards.
 * Strictly zero PII — counts, stakes, open seats, and next tournament only.
 */
// Auth: PUBLIC — World Hub Poker Near Me live room telemetry snapshot (zero PII).
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { lookupOutcome, sendLookupFailure } from '../../../src/lib/commander/publicLookup';
import { isPublicVenueRow, isPublicTournamentRow, stripTournamentInternalFields, liveFreshCutoffIso } from '../../../src/lib/commander/publicVisibility';
import { mergeLiveTablesWithGames } from '../../../src/lib/commander/liveFloorSource';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/venue-live-snapshot');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeStakesKey(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

function normalizeGameType(gameType) {
  const raw = String(gameType || 'NLH').trim();
  return raw ? raw.toUpperCase() : 'NLH';
}

function safeNonNegativeInt(val, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function hasAuthenticatedCallerHeaders(req) {
  const h = req?.headers || {};
  return Boolean(
    h['x-staff-session']
    || h['x-device-credential']
    || h.authorization
    || h.Authorization
  );
}

/**
 * Pure telemetry builder for World Hub Poker Near Me live directory cards.
 * Guaranteed zero PII — returns only compact room counts, game summaries,
 * and the next upcoming/running tournament.
 */
export function buildVenueLiveSnapshot({
  venue = null,
  games = [],
  waitlist = [],
  tournaments = [],
  updatedAt = null,
} = {}) {
  const rawGames = Array.isArray(games) ? games : [];
  const rawWaitlist = Array.isArray(waitlist) ? waitlist : [];
  const rawTournaments = Array.isArray(tournaments) ? tournaments : [];

  const runningGames = rawGames.filter(
    (g) => g && typeof g === 'object' && String(g.status || '').toLowerCase() === 'running'
  );
  const waitingRows = rawWaitlist.filter(
    (w) => w && typeof w === 'object' && (!w.status || w.status === 'waiting')
  );

  const summaryMap = new Map();
  let totalSeatsOpen = 0;

  for (const g of runningGames) {
    const gameType = normalizeGameType(g.game_type);
    const stakes = String(g.stakes || '').trim();
    const maxPlayers = Math.max(2, safeNonNegativeInt(g.max_players, 9));
    const currentPlayers = Math.min(maxPlayers, safeNonNegativeInt(g.current_players, 0));
    const openSeats = Math.max(0, maxPlayers - currentPlayers);
    totalSeatsOpen += openSeats;

    const key = `${gameType}::${normalizeStakesKey(stakes)}`;
    const entry = summaryMap.get(key) || {
      game_type: gameType,
      stakes,
      label: stakes ? `${stakes} ${gameType}` : gameType,
      tables_running: 0,
      seats_open: 0,
      waiting_count: 0,
    };
    entry.tables_running += 1;
    entry.seats_open += openSeats;
    summaryMap.set(key, entry);
  }

  for (const w of waitingRows) {
    const gameType = normalizeGameType(w.game_type);
    const stakes = String(w.stakes || '').trim();
    const key = `${gameType}::${normalizeStakesKey(stakes)}`;
    const entry = summaryMap.get(key) || {
      game_type: gameType,
      stakes,
      label: stakes ? `${stakes} ${gameType}` : gameType,
      tables_running: 0,
      seats_open: 0,
      waiting_count: 0,
    };
    entry.waiting_count += 1;
    summaryMap.set(key, entry);
  }

  const gamesSummary = Array.from(summaryMap.values()).sort((a, b) => {
    if (b.tables_running !== a.tables_running) return b.tables_running - a.tables_running;
    if (b.waiting_count !== a.waiting_count) return b.waiting_count - a.waiting_count;
    return a.label.localeCompare(b.label);
  });

  const activeStatuses = new Set(['running', 'final_table', 'paused', 'registration', 'scheduled']);
  const eligibleTournaments = rawTournaments
    .filter((t) => t && typeof t === 'object' && activeStatuses.has(String(t.status || 'scheduled').toLowerCase()))
    .sort((a, b) => {
      const aLive = ['running', 'final_table', 'paused'].includes(String(a.status || '').toLowerCase()) ? 0 : 1;
      const bLive = ['running', 'final_table', 'paused'].includes(String(b.status || '').toLowerCase()) ? 0 : 1;
      if (aLive !== bLive) return aLive - bLive;
      const aTime = a.scheduled_start ? Date.parse(a.scheduled_start) : Number.MAX_SAFE_INTEGER;
      const bTime = b.scheduled_start ? Date.parse(b.scheduled_start) : Number.MAX_SAFE_INTEGER;
      return aTime - bTime;
    });

  const firstTournament = eligibleTournaments[0] || null;
  const nextTournament = firstTournament
    ? {
        id: firstTournament.id ?? null,
        name: String(firstTournament.name || 'Tournament'),
        status: String(firstTournament.status || 'scheduled').toLowerCase(),
        buyin_amount: safeNonNegativeInt(firstTournament.buyin_amount, 0),
        buyin_fee: safeNonNegativeInt(firstTournament.buyin_fee, 0),
        guaranteed_pool: safeNonNegativeInt(firstTournament.guaranteed_pool, 0),
        scheduled_start: firstTournament.scheduled_start ? String(firstTournament.scheduled_start) : null,
        current_entries: safeNonNegativeInt(firstTournament.current_entries, 0),
        players_remaining: safeNonNegativeInt(firstTournament.players_remaining, 0),
      }
    : null;

  return {
    venue_id: venue?.id ?? null,
    venue_name: venue?.name ? String(venue.name) : null,
    tables_running: runningGames.length,
    seats_open: totalSeatsOpen,
    total_waiting: waitingRows.length,
    games_summary: gamesSummary,
    next_tournament: nextTournament,
    updated_at: updatedAt || new Date().toISOString(),
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    res.setHeader('X-RateLimit-Policy', `${LIMITS.read.max};w=${Math.round((LIMITS.read.windowMs || 60000) / 1000)}`);

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const rawVenueId = Array.isArray(req.query.venue_id) ? req.query.venue_id[0] : req.query.venue_id;
    const venueId = String(rawVenueId || '').trim();

    if (!venueId || !/^[0-9a-zA-Z_-]{1,64}$/.test(venueId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }

    const supabase = getSupabase();
    const lookbackIso = liveFreshCutoffIso();

    const [venueRes, gamesRes, waitlistRes, tournamentsRes, tablesRes, sessionsRes] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, city, state, timezone, is_active, is_suppressed, canonical_venue_id')
        .eq('id', venueId)
        .maybeSingle(),
      supabase
        .from('commander_games')
        .select('id, table_id, game_type, stakes, status, current_players, max_players')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'running'])
        .gte('created_at', lookbackIso)
        .limit(100),
      supabase
        .from('commander_waitlist')
        .select('id, game_type, stakes, status')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'called'])
        .gte('created_at', lookbackIso)
        .limit(500),
      (() => {
        let tq = supabase
          .from('commander_tournaments')
          .select('id, name, status, buyin_amount, buyin_fee, guaranteed_pool, scheduled_start, current_entries, players_remaining, broadcast_to_smarter, settings')
          .eq('venue_id', venueId);
        if (venueId !== 1996) {
          tq = tq.or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true');
        }
        return tq
          .is('settings->>test_batch', null)
          .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table'])
          .gte('scheduled_start', lookbackIso)
          .order('scheduled_start', { ascending: true })
          .limit(10);
      })(),
      supabase
        .from('commander_tables')
        .select('id, table_number, status, game_type, stakes, max_seats, mode')
        .eq('venue_id', venueId)
        .eq('status', 'in_use')
        .limit(150),
      supabase
        .from('commander_table_sessions')
        .select('id, table_number, status')
        .eq('venue_id', venueId)
        .in('status', ['active', 'paused', 'meal_break'])
        .limit(500),
    ]);

    const { data: venue, error: venueError } = venueRes;
    const { data: games, error: gamesError } = gamesRes;
    const { data: waitlist, error: waitlistError } = waitlistRes;
    const { data: tournaments, error: tournamentsError } = tournamentsRes;
    const { data: activeTables, error: tablesError } = tablesRes;
    const { data: activeSessions, error: sessionsError } = sessionsRes;

    const outcome = lookupOutcome({ error: venueError, record: venue, noun: 'Venue' });
    if (sendLookupFailure(res, outcome)) return;
    if (!isPublicVenueRow(venue) && !(Number(venue?.id) === 1996 && venue?.canonical_venue_id == null)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Venue Not Found' },
      });
    }

    if (gamesError) {
      console.warn('[public/venue-live-snapshot] Games query warning:', gamesError?.message || gamesError);
    }
    if (waitlistError) {
      console.warn('[public/venue-live-snapshot] Waitlist query warning:', waitlistError?.message || waitlistError);
    }
    if (tournamentsError) {
      console.warn('[public/venue-live-snapshot] Tournaments query warning:', tournamentsError?.message || tournamentsError);
    }
    if (tablesError) {
      console.warn('[public/venue-live-snapshot] Tables query warning:', tablesError?.message || tablesError);
    }
    if (sessionsError) {
      console.warn('[public/venue-live-snapshot] Sessions query warning:', sessionsError?.message || sessionsError);
    }

    const publicTournaments = (tournaments || [])
      .filter((t) => isPublicTournamentRow(t, { allowClubJaqkSampleVenue: venueId === 1996 }))
      .map(({ broadcast_to_smarter: _broadcast, ...tRest }) => stripTournamentInternalFields(tRest));
    const liveGames = mergeLiveTablesWithGames(activeTables || [], activeSessions || [], games || []);
    const snapshot = buildVenueLiveSnapshot({
      venue,
      games: liveGames,
      waitlist: waitlist || [],
      tournaments: publicTournaments,
    });

    if (hasAuthenticatedCallerHeaders(req)) {
      res.setHeader('Cache-Control', 'private, no-store');
    } else {
      res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
    }
    return res.status(200).json({
      success: true,
      data: snapshot,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[public/venue-live-snapshot] API error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
