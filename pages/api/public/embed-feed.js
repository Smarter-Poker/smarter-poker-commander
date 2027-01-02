/**
 * Public Live Room Embed Feed API
 * GET /api/public/embed-feed?venue_id=<id>
 * (Also reachable via /api/commander/public/embed-feed?venue_id=<id>)
 *
 * Read-only public feed powering the <iframe> website embed widget.
 * Strictly zero PII — only aggregated counts, stakes, open seats,
 * tournament schedules/buy-ins, and active promotions.
 */
// Auth: PUBLIC — read-only live poker room widget feed (strictly zero PII).
import { lateRegistrationIsOpen } from '../../../src/lib/commander/registrationWindow';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, provenCallerKey } from '../../../src/lib/apiRateLimit';
import { countedCaller } from '../../../src/lib/requestPace/sharedAddressRoom.mjs';
import { EMBED_FEED_LIMIT, EMBED_FEED_ROOM_LIMIT } from '../../../src/lib/requestPace/publicRoomBudget.mjs';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { lookupOutcome, sendLookupFailure } from '../../../src/lib/commander/publicLookup';
import { mergeLiveTablesWithGames } from '../../../src/lib/commander/liveFloorSource';
import { readRoomGameCatalog, roomGameKey, roomGameTitles } from '../../../src/lib/commander/roomGameNames';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { comparableHandScore, stripPaidTag } from '../../../src/lib/commander/handScore';
import { businessDateKey, venueTimeZone } from '../../../src/lib/commander/businessDate';
import { isPublicVenueRow, isPublicTournamentRow, stripTournamentInternalFields, liveFreshCutoffIso } from '../../../src/lib/commander/publicVisibility';

const RANK_CODE_NAMES = {
  10: 'Royal Flush',
  9: 'Straight Flush',
  8: 'Four Of A Kind',
  7: 'Full House',
  6: 'Flush',
  5: 'Straight',
  4: 'Three Of A Kind',
  3: 'Two Pair',
  2: 'One Pair',
  1: 'High Card',
};

function publicHighHandLabel(hand) {
  const described = stripPaidTag(hand?.notes || '');
  if (described) return described;
  const raw = hand?.hand_rank;
  const code = Number(raw);
  if (Number.isFinite(code) && code > 0) {
    const category = code <= 10 ? code : Math.floor(code / 1000000);
    return RANK_CODE_NAMES[category] || 'High Hand';
  }
  return raw ? String(raw) : 'High Hand';
}

function nextPeriodBoundaryIso(nowMs, intervalMinutes = 60) {
  const mins = Math.max(15, Math.min(240, Math.round(Number(intervalMinutes) || 60)));
  const stepMs = mins * 60 * 1000;
  return new Date(Math.ceil((nowMs + 1000) / stepMs) * stepMs).toISOString();
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/embed-feed');
    _supabase = createClient(url, key);
  }
  return _supabase;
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

function safeNullableNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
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

const PUBLIC_HOUSE_RULE_LABELS = {
  // The dealer and table tablet chips (QA wave 2, 2026-12-07: every chip
  // tap answered 400 because these keys were not accepted).
  straddle: 'Straddle',
  bomb_pots: 'Bomb Pots',
  run_it_twice: 'Run It Twice',
  kill_pot: 'Kill Pot',
  no_chop: 'No Chop',
  mississippi_straddle: 'Mississippi Straddle',
  double_board_bomb_pot: 'Double-Board Bomb Pot',
  seven_two_game: '7-2 Bounty Game',
  ante_rock: 'Button Ante Or Rock',
};

function sanitizePublicHouseRuleKeys(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = String(item || '').trim().toLowerCase();
    if (PUBLIC_HOUSE_RULE_LABELS[key] && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

function sanitizeTableHouseRulesMap(rawMap) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const out = {};
  for (const [rawTable, rawRules] of Object.entries(rawMap)) {
    const tableNum = Number(rawTable);
    if (!Number.isInteger(tableNum) || tableNum < 1 || tableNum > 500) continue;
    const keys = sanitizePublicHouseRuleKeys(rawRules);
    if (keys.length > 0) {
      out[String(tableNum)] = keys.map((key) => ({
        key,
        label: PUBLIC_HOUSE_RULE_LABELS[key],
      }));
    }
  }
  return out;
}

function deriveHighHandIntervalMinutes(promotions, explicitIntervalMinutes) {
  if (explicitIntervalMinutes !== undefined && explicitIntervalMinutes !== null) {
    const explicit = Number(explicitIntervalMinutes);
    return Number.isFinite(explicit) && explicit > 0 ? explicit : null;
  }
  const list = Array.isArray(promotions) ? promotions : [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    if (p.status && String(p.status).toLowerCase() !== 'active') continue;
    if (String(p.promotion_type || '').toLowerCase() !== 'high_hand') continue;
    const settings = p.settings && typeof p.settings === 'object' ? p.settings : {};
    const candidate = Number(settings.interval_minutes ?? settings.period_minutes ?? settings.reset_minutes);
    if (Number.isFinite(candidate) && candidate > 0) return candidate;
  }
  return null;
}

/**
 * Pure serializer that strips every non-allowlisted field so zero PII can ever
 * leak to public embed widgets (never exposes phone, email, player_name,
 * member_number, dob, address, staff IDs, or private notes).
 */
export function sanitizePublicEmbedPayload({
  venue = null,
  games = [],
  waitlist = [],
  tournaments = [],
  promotions = [],
  tables = [],
  tableHouseRules = {},
  jackpots = [],
  highHands = [],
  highHandIntervalMinutes = undefined,
  updatedAt = null,
  gameCatalog = [],
} = {}) {
  // One list per game, keyed the way the desk keys its columns, and named the way the desk names them.
  const gameKey = (gameType, stakes) => roomGameKey({ game_type: gameType, stakes });
  const safeVenue = venue && typeof venue === 'object'
    ? {
        id: venue.id ?? null,
        name: String(venue.name || 'Poker Room'),
        city: venue.city ? String(venue.city) : null,
        state: venue.state ? String(venue.state) : null,
        logo_url: venue.logo_url ? String(venue.logo_url) : null,
        timezone: venue.timezone ? String(venue.timezone) : null,
      }
    : null;

  const rawWaitlist = Array.isArray(waitlist) ? waitlist : [];
  const waitingRows = rawWaitlist.filter(
    (w) => w && typeof w === 'object' && (!w.status || w.status === 'waiting')
  );

  // Aggregate waitlist counts by normalized (game_type, stakes) — zero player fields kept.
  const waitlistByKey = new Map();
  for (const w of waitingRows) {
    const gameType = normalizeGameType(w.game_type);
    const stakes = String(w.stakes || '').trim();
    const key = gameKey(gameType, stakes);
    const existing = waitlistByKey.get(key) || {
      game_type: gameType,
      stakes,
      waiting_count: 0,
      estimated_wait_minutes: null,
    };
    existing.waiting_count += 1;
    const est = safeNullableNumber(w.estimated_wait_minutes);
    if (est !== null && est >= 0) {
      existing.estimated_wait_minutes =
        existing.estimated_wait_minutes === null
          ? est
          : Math.min(existing.estimated_wait_minutes, est);
    }
    waitlistByKey.set(key, existing);
  }

  const safeTableHouseRules = sanitizeTableHouseRulesMap(tableHouseRules);
  const tableNumberById = new Map();
  for (const t of Array.isArray(tables) ? tables : []) {
    if (t && t.id != null && t.table_number != null) {
      tableNumberById.set(String(t.id), Number(t.table_number));
    }
  }

  const rawGames = Array.isArray(games) ? games : [];
  const activeGames = rawGames.filter(
    (g) => g && typeof g === 'object' && ['running', 'waiting'].includes(String(g.status || 'running').toLowerCase())
  );

  const sanitizedGames = activeGames.map((g) => {
    const gameType = normalizeGameType(g.game_type);
    const stakes = String(g.stakes || '').trim();
    const maxPlayers = Math.max(2, safeNonNegativeInt(g.max_players, 9));
    const currentPlayers = Math.min(maxPlayers, safeNonNegativeInt(g.current_players, 0));
    const openSeats = Math.max(0, maxPlayers - currentPlayers);
    const key = gameKey(gameType, stakes);
    const wl = waitlistByKey.get(key);
    const resolvedTableNumber = g.table_number != null
      ? safeNullableNumber(g.table_number)
      : (g.table_id != null ? (tableNumberById.get(String(g.table_id)) ?? null) : null);
    const tableRuleObjects = resolvedTableNumber != null
      ? (safeTableHouseRules[String(resolvedTableNumber)] || [])
      : [];
    const houseRuleKeys = tableRuleObjects.map((r) => r.key);
    const houseRuleLabels = tableRuleObjects.map((r) => r.label);

    return {
      id: g.id ?? null,
      table_number: resolvedTableNumber,
      game_type: gameType,
      stakes,
      status: String(g.status || 'running').toLowerCase(),
      current_players: currentPlayers,
      max_players: maxPlayers,
      open_seats: openSeats,
      min_buyin: safeNullableNumber(g.min_buyin),
      max_buyin: safeNullableNumber(g.max_buyin),
      is_must_move: Boolean(g.is_must_move),
      waitlist_count: wl ? wl.waiting_count : 0,
      house_rules: houseRuleKeys,
      house_rule_labels: houseRuleLabels,
    };
  });

  // Group cash games by (game_type, stakes) including interest-only waitlists.
  const groupedMap = new Map();
  for (const g of sanitizedGames) {
    const key = gameKey(g.game_type, g.stakes);
    const group = groupedMap.get(key) || {
      game_type: g.game_type,
      stakes: g.stakes,
      tables_running: 0,
      tables_forming: 0,
      open_seats: 0,
      current_players: 0,
      max_players: 0,
      min_buyin: g.min_buyin,
      max_buyin: g.max_buyin,
      waitlist_count: g.waitlist_count,
      house_rules: [],
      house_rule_labels: [],
    };
    if (g.status === 'running') {
      group.tables_running += 1;
      group.open_seats += g.open_seats;
      group.current_players += g.current_players;
      group.max_players += g.max_players;
    } else {
      group.tables_forming += 1;
    }
    for (const ruleKey of g.house_rules) {
      if (!group.house_rules.includes(ruleKey)) {
        group.house_rules.push(ruleKey);
        group.house_rule_labels.push(PUBLIC_HOUSE_RULE_LABELS[ruleKey]);
      }
    }
    groupedMap.set(key, group);
  }

  for (const [key, wl] of waitlistByKey.entries()) {
    if (!groupedMap.has(key)) {
      groupedMap.set(key, {
        game_type: wl.game_type,
        stakes: wl.stakes,
        tables_running: 0,
        tables_forming: 0,
        open_seats: 0,
        current_players: 0,
        max_players: 0,
        min_buyin: null,
        max_buyin: null,
        waitlist_count: wl.waiting_count,
        house_rules: [],
        house_rule_labels: [],
      });
    }
  }

  const cashGames = Array.from(groupedMap.values()).sort((a, b) => {
    if (b.tables_running !== a.tables_running) return b.tables_running - a.tables_running;
    if (b.waitlist_count !== a.waitlist_count) return b.waitlist_count - a.waitlist_count;
    return `${a.stakes} ${a.game_type}`.localeCompare(`${b.stakes} ${b.game_type}`);
  });

  const waitlistSummary = Array.from(waitlistByKey.values()).sort(
    (a, b) => b.waiting_count - a.waiting_count
  );
  // `title` is the room's name for the game ("PLO 2/5/10"); game_type and stakes stay as stored for older embeds.
  const titles = roomGameTitles([...sanitizedGames, ...cashGames, ...waitlistSummary], gameCatalog);
  for (const row of [...sanitizedGames, ...cashGames, ...waitlistSummary]) row.title = titles.get(gameKey(row.game_type, row.stakes)) || '';

  const rawTournaments = Array.isArray(tournaments) ? tournaments : [];
  const sanitizedTournaments = rawTournaments
    .filter((t) => t && typeof t === 'object')
    .map((t) => ({
      id: t.id ?? null,
      name: String(t.name || 'Tournament'),
      tournament_type: t.tournament_type ? String(t.tournament_type) : null,
      variant: t.variant ? String(t.variant) : null,
      status: String(t.status || 'scheduled').toLowerCase(),
      buyin_amount: safeNonNegativeInt(t.buyin_amount, 0),
      buyin_fee: safeNonNegativeInt(t.buyin_fee, 0),
      guaranteed_pool: safeNonNegativeInt(t.guaranteed_pool, 0),
      starting_chips: safeNonNegativeInt(t.starting_chips, 0),
      scheduled_start: t.scheduled_start ? String(t.scheduled_start) : null,
      current_entries: safeNonNegativeInt(t.current_entries, 0),
      players_remaining: safeNonNegativeInt(t.players_remaining, 0),
      late_reg_open: lateRegistrationIsOpen(t),
    }));

  const rawPromotions = Array.isArray(promotions) ? promotions : [];
  const sanitizedPromotions = rawPromotions
    .filter((p) => p && typeof p === 'object' && (!p.status || p.status === 'active'))
    .map((p) => ({
      id: p.id ?? null,
      name: String(p.name || 'Room Promotion'),
      description: p.description ? String(p.description) : null,
      promotion_type: p.promotion_type ? String(p.promotion_type) : 'promotion',
      prize_type: p.prize_type ? String(p.prize_type) : null,
      prize_value: safeNullableNumber(p.prize_value),
      prize_description: p.prize_description ? String(p.prize_description) : null,
      start_time: p.start_time ? String(p.start_time) : null,
      end_time: p.end_time ? String(p.end_time) : null,
      days_of_week: Array.isArray(p.days_of_week) ? p.days_of_week.map(String) : null,
      is_featured: Boolean(p.is_featured),
      status: 'active',
    }));

  const runningGames = sanitizedGames.filter((g) => g.status === 'running');
  const tablesRunning = runningGames.length;
  const openSeatsTotal = runningGames.reduce((sum, g) => sum + g.open_seats, 0);
  const totalWaiting = waitingRows.length;

  const sanitizedJackpots = (Array.isArray(jackpots) ? jackpots : [])
    .filter((j) => j && typeof j === 'object' && (!j.status || String(j.status).toLowerCase() === 'active'))
    .map((j) => ({
      id: j.id ?? null,
      name: String(j.name || 'Bad Beat Jackpot').slice(0, 80),
      current_amount: safeNonNegativeInt(j.current_amount ?? j.seed_amount, 0),
    }))
    .sort((a, b) => b.current_amount - a.current_amount);

  const topHand = (Array.isArray(highHands) ? highHands : [])
    .filter((h) => h && typeof h === 'object' && !(typeof h.notes === 'string' && h.notes.includes('[PAID')))
    .reduce((best, h) => (!best || comparableHandScore(h.hand_rank) > comparableHandScore(best.hand_rank) ? h : best), null);

  const resolvedUpdatedAt = updatedAt || new Date().toISOString();
  const baseNowMs = Date.parse(resolvedUpdatedAt) || Date.now();
  const resolvedIntervalMinutes = deriveHighHandIntervalMinutes(rawPromotions, highHandIntervalMinutes);
  const safeHighHand = topHand
    ? {
        id: topHand.id ?? null,
        hand_label: publicHighHandLabel(topHand),
        prize_amount: safeNonNegativeInt(topHand.prize_amount, 0),
        table_number: safeNullableNumber(topHand.table_number),
        cards: Array.isArray(topHand.cards) ? topHand.cards.map((c) => String(c).slice(0, 4)).slice(0, 7) : [],
        created_at: topHand.created_at ? String(topHand.created_at) : null,
        ...(resolvedIntervalMinutes ? { next_reset_at: nextPeriodBoundaryIso(baseNowMs, resolvedIntervalMinutes) } : {}),
      }
    : null;

  return {
    venue: safeVenue,
    summary: {
      tables_running: tablesRunning,
      open_seats: openSeatsTotal,
      total_waiting: totalWaiting,
      active_tournaments: sanitizedTournaments.length,
      active_promotions: sanitizedPromotions.length,
    },
    games: sanitizedGames,
    cash_games: cashGames,
    table_house_rules: safeTableHouseRules,
    waitlist_summary: waitlistSummary,
    tournaments: sanitizedTournaments,
    promotions: sanitizedPromotions,
    jackpots: sanitizedJackpots,
    high_hand: safeHighHand,
    updated_at: resolvedUpdatedAt,
  };
}

const MAX_EMBED_FEED_INFLIGHT = 256;
const _embedFeedInFlight = new Map();

function cloneEmbedOutcome(val) {
  if (!val || typeof val !== 'object') return val;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(val);
    } catch {
      // Fall through to JSON clone
    }
  }
  return JSON.parse(JSON.stringify(val));
}

async function coalesceEmbedFeedBatch(cacheKey, loader) {
  const key = String(cacheKey);
  const existing = _embedFeedInFlight.get(key);
  if (existing) {
    return cloneEmbedOutcome(await existing);
  }
  if (_embedFeedInFlight.size >= MAX_EMBED_FEED_INFLIGHT) {
    const oldestKey = _embedFeedInFlight.keys().next().value;
    if (oldestKey !== undefined) _embedFeedInFlight.delete(oldestKey);
  }
  const promise = (async () => {
    try {
      return await loader();
    } finally {
      if (_embedFeedInFlight.get(key) === promise) {
        _embedFeedInFlight.delete(key);
      }
    }
  })();
  _embedFeedInFlight.set(key, promise);
  return cloneEmbedOutcome(await promise);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    // Every embed and desk display of a card room reads this feed from one
    // address (src/lib/requestPace/publicRoomBudget.mjs).
    const counted = countedCaller(req, { limit: EMBED_FEED_LIMIT, roomLimit: EMBED_FEED_ROOM_LIMIT }, provenCallerKey(req));
    if (!applyRateLimit(counted.request, res, counted.limit)) return;
    res.setHeader('X-RateLimit-Policy', `${counted.limit.max};w=${Math.round((counted.limit.windowMs || 60000) / 1000)}`);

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

    const rawFeedType = Array.isArray(req.query.type)
      ? req.query.type[0]
      : (req.query.type ?? (Array.isArray(req.query.feed) ? req.query.feed[0] : req.query.feed));
    const feedType = String(rawFeedType || 'all').trim().toLowerCase().slice(0, 32) || 'all';

    const supabase = getSupabase();

    const coalesced = await coalesceEmbedFeedBatch(`${venueId}:${feedType}`, async () => {
      const lookbackIso = liveFreshCutoffIso();
      const batchResults = await Promise.all([
        supabase
          .from('poker_venues')
          .select('id, name, city, state, logo_url, timezone, is_active, is_suppressed, canonical_venue_id')
          .eq('id', venueId)
          .maybeSingle(),
        supabase
          .from('commander_games')
          .select('id, table_id, game_type, stakes, status, current_players, max_players, min_buyin, max_buyin, is_must_move')
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'running'])
          .gte('created_at', lookbackIso)
          .order('created_at', { ascending: false })
          .limit(100),
        supabase
          .from('commander_waitlist')
          .select('id, game_type, stakes, status, estimated_wait_minutes')
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'called'])
          .gte('created_at', lookbackIso)
          .limit(500),
        // Active / in-flight tournaments (including multi-day Day-2 events started >24h ago)
        (() => {
          let tq = supabase
            .from('commander_tournaments')
            .select('id, name, tournament_type, variant, status, buyin_amount, buyin_fee, guaranteed_pool, starting_chips, scheduled_start, current_entries, players_remaining, late_reg_open, late_registration_levels, current_level, blind_structure, broadcast_to_smarter, settings')
            .eq('venue_id', venueId);
          if (venueId !== 1996) {
            tq = tq.or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true');
          }
          return tq
            .is('settings->>test_batch', null)
            .in('status', ['running', 'paused', 'final_table'])
            .order('scheduled_start', { ascending: true })
            .limit(25);
        })(),
        // Upcoming / registration tournaments within lookback window
        (() => {
          let tq = supabase
            .from('commander_tournaments')
            .select('id, name, tournament_type, variant, status, buyin_amount, buyin_fee, guaranteed_pool, starting_chips, scheduled_start, current_entries, players_remaining, late_reg_open, late_registration_levels, current_level, blind_structure, broadcast_to_smarter, settings')
            .eq('venue_id', venueId);
          if (venueId !== 1996) {
            tq = tq.or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true');
          }
          return tq
            .is('settings->>test_batch', null)
            .in('status', ['scheduled', 'registration'])
            .gte('scheduled_start', lookbackIso)
            .order('scheduled_start', { ascending: true })
            .limit(25);
        })(),
        supabase
          .from('commander_promotions')
          .select('id, name, description, promotion_type, prize_type, prize_value, prize_description, start_date, end_date, start_time, end_time, days_of_week, is_featured, is_active, status, settings')
          .eq('venue_id', venueId)
          .eq('status', 'active')
          .order('is_featured', { ascending: false })
          .limit(25),
        supabase
          .from('commander_tables')
          .select('id, table_number, status, game_type, stakes, max_seats, mode')
          .eq('venue_id', venueId)
          .limit(200),
        supabase
          .from('commander_venue_settings')
          .select('table_house_rules:desk_customization->tc_config->table_house_rules')
          .eq('venue_id', venueId)
          .maybeSingle(),
        supabase
          .from('commander_table_sessions')
          .select('id, table_number, status')
          .eq('venue_id', venueId)
          .in('status', ['active', 'paused', 'meal_break'])
          .limit(500),
        supabase
          .from('commander_progressive_jackpots')
          .select('id, name, current_amount, seed_amount, status')
          .eq('venue_id', venueId)
          .eq('status', 'active')
          .limit(10),
        supabase
          .from('commander_high_hands')
          .select('id, hand_rank, notes, cards, prize_amount, table_number, created_at, verified_at').neq('commander_unlisted', true)
          .eq('venue_id', venueId)
          .not('verified_at', 'is', null)
          .gte('created_at', lookbackIso)
          .order('created_at', { ascending: false })
          .limit(20),
        // The room's own game names (short_code, name, stakes only); a failed read answers [].
        readRoomGameCatalog(supabase, venueId),
      ]);

      const [
        venueRes,
        gamesRes,
        waitlistRes,
        liveTournamentsRes,
        upcomingTournamentsRes,
        promotionsRes,
        tablesRes,
        settingsRes,
        sessionsRes,
        jackpotsRes,
        highHandsRes,
        gameCatalog,
      ] = batchResults;

      const { data: venue, error: venueError } = venueRes;
      const { data: games, error: gamesError } = gamesRes;
      const { data: waitlist, error: waitlistError } = waitlistRes;
      const { data: liveTournaments, error: liveTournamentsError } = liveTournamentsRes;
      const { data: upcomingTournaments, error: upcomingTournamentsError } = upcomingTournamentsRes;
      const { data: promotions, error: promotionsError } = promotionsRes;
      const { data: tables, error: tablesError } = tablesRes;
      const { data: settingsRow, error: settingsError } = settingsRes;
      const { data: activeSessions, error: sessionsError } = sessionsRes;
      const { data: jackpots, error: jackpotsError } = jackpotsRes;
      const { data: highHands, error: highHandsError } = highHandsRes;

      const outcome = lookupOutcome({ error: venueError, record: venue, noun: 'Venue' });
      if (outcome.kind !== 'ok') {
        return { kind: 'lookup_failure', outcome };
      }
      if (!isPublicVenueRow(venue) && !(Number(venue?.id) === 1996 && venue?.canonical_venue_id == null)) {
        return {
          status: 404,
          publicCache: false,
          payload: {
            success: false,
            error: { code: 'NOT_FOUND', message: 'Venue Not Found' },
          },
        };
      }

      const coreErrors = [
        gamesError,
        waitlistError,
        liveTournamentsError,
        upcomingTournamentsError,
        promotionsError,
        tablesError,
        settingsError,
        sessionsError,
        jackpotsError,
        highHandsError,
      ].filter(Boolean);
      if (coreErrors.length > 0) {
        throw coreErrors[0];
      }

      const tournamentById = new Map();
      for (const t of [...(liveTournaments || []), ...(upcomingTournaments || [])]) {
        if (!isPublicTournamentRow(t, { allowClubJaqkSampleVenue: Number(venue?.id) === 1996 })) continue;
        const { broadcast_to_smarter: _broadcast, ...tRest } = t;
        const pubTournament = stripTournamentInternalFields(tRest);
        const key = pubTournament.id != null ? String(pubTournament.id) : `${pubTournament.name || ''}:${pubTournament.scheduled_start || ''}`;
        if (!tournamentById.has(key)) tournamentById.set(key, pubTournament);
      }
      const tournaments = Array.from(tournamentById.values())
        .sort((a, b) => {
          const aTime = a.scheduled_start ? Date.parse(a.scheduled_start) : 0;
          const bTime = b.scheduled_start ? Date.parse(b.scheduled_start) : 0;
          return (Number.isFinite(aTime) ? aTime : 0) - (Number.isFinite(bTime) ? bTime : 0);
        })
        .slice(0, 25);

      const liveGames = mergeLiveTablesWithGames(tables || [], activeSessions || [], games || []);

      const rawTableHouseRules =
        settingsRow?.table_house_rules ||
        settingsRow?.desk_customization?.tc_config?.table_house_rules ||
        {};

      const venueTodayKey = businessDateKey(new Date(), venueTimeZone(venue));
      const activePromotions = (promotions || []).filter((p) => {
        if (p.is_active === false) return false;
        if (p.start_date && String(p.start_date).slice(0, 10) > venueTodayKey) return false;
        if (p.end_date && String(p.end_date).slice(0, 10) < venueTodayKey) return false;
        return true;
      });

      const payload = sanitizePublicEmbedPayload({
        venue,
        games: liveGames,
        waitlist: waitlist || [],
        tournaments,
        promotions: activePromotions,
        tables: tables || [],
        tableHouseRules: rawTableHouseRules,
        jackpots: jackpots || [],
        highHands: highHands || [],
        gameCatalog,
      });

      return {
        status: 200,
        publicCache: true,
        payload: {
          success: true,
          data: payload,
        },
      };
    });

    if (coalesced.kind === 'lookup_failure') {
      sendLookupFailure(res, coalesced.outcome);
      return;
    }

    if (coalesced.publicCache && !hasAuthenticatedCallerHeaders(req)) {
      res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
    } else {
      res.setHeader('Cache-Control', 'private, no-store');
    }
    return res.status(coalesced.status).json(coalesced.payload);
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[public/embed-feed] API error:', err?.message || err);
    if (!res.headersSent) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
