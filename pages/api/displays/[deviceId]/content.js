/**
 * Display Content API
 * GET /api/commander/displays/:deviceId/content
 * Returns content for table display based on current mode
 */
import { withChipsIssued } from '../../../../src/lib/commander/chipsIssued';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { parseBlindStructure } from '../../../../src/lib/parseBlindStructure';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { businessDayStartISO } from '../../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { comparableHandScore, stripPaidTag } from '../../../../src/lib/commander/handScore';
import { resolveFloorCaller } from '../../../../src/lib/commander/deviceCredential';
import { isSameVenue } from '../../../../src/lib/commander/venueScope';
import { readVenueListing } from '../../../../src/lib/commander/listedVenue';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { evaluateTvSchedule } from '../../../../src/lib/commander/tvSchedule';
import { isInternalPairingRow } from '../../../../src/lib/commander/tvPairing';
import { getExcludedPlayerIdsForVenue } from '../../../../src/lib/commander/selfExclusionGuard';
import { isLawfullyErasedMember } from '../../../../src/lib/commander/erasedMember';

// What a caller with no staff session and no paired-device credential never
// receives (2026-12-08): database row ids, account ids and member photos.
const PUBLIC_VIEW_DROPPED_KEYS = new Set([
  'id',
  'display_id',
  'player_id',
  'member_id',
  'avatar',
  'avatar_url',
  'photo_url',
  'reload_requested_at',
  'telemetry',
]);

/** Deep copy of `value` without the keys a public lobby screen has no use for. */
export function publicDisplayView(value) {
  if (Array.isArray(value)) return value.map(publicDisplayView);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (PUBLIC_VIEW_DROPPED_KEYS.has(k)) continue;
      out[k] = publicDisplayView(v);
    }
    return out;
  }
  return value;
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('displays/[deviceId]/content');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const MAX_DISPLAY_SECTION_INFLIGHT = 256;
const _displaySectionInFlight = new Map();

function cloneDisplayPayload(val) {
  if (!val || typeof val !== 'object') return val;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(val); } catch { /* fall through */ }
  }
  return JSON.parse(JSON.stringify(val));
}

async function coalesceDisplaySection(key, loader) {
  const existing = _displaySectionInFlight.get(key);
  if (existing) {
    return cloneDisplayPayload(await existing);
  }
  if (_displaySectionInFlight.size >= MAX_DISPLAY_SECTION_INFLIGHT) {
    const oldestKey = _displaySectionInFlight.keys().next().value;
    if (oldestKey !== undefined) _displaySectionInFlight.delete(oldestKey);
  }
  const promise = (async () => {
    try {
      return await loader();
    } finally {
      if (_displaySectionInFlight.get(key) === promise) {
        _displaySectionInFlight.delete(key);
      }
    }
  })();
  _displaySectionInFlight.set(key, promise);
  return cloneDisplayPayload(await promise);
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    const { deviceId, screen } = req.query;
    if (!deviceId || typeof deviceId !== 'string' || deviceId.length > 128) {
      return res.status(400).json({
        success: false,
        error: { code: 'BAD_REQUEST', message: 'Device ID Is Required' }
      });
    }

    try {
      // 2026-12-08 (wave 2): a table tablet's device id is
      // `tablet-<room>-table-<n>`, so the id proves nothing. Who is asking is
      // decided by a staff session or a paired floor device credential:
      //   - same-room staff or device: the full screen payload, as before;
      //   - staff or device of another room: refused;
      //   - nobody: the public lobby view only (already "First L." names; no
      //     row ids, account ids or photos), and only for a listed room.
      const caller = await resolveFloorCaller(req, getSupabase);
      if (caller.kind === 'error') {
        return res.status(caller.error.status).json({ success: false, error: caller.error });
      }
      if (isInternalPairingRow({ device_id: deviceId })) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Display Not Registered' }
        });
      }
      const trusted = caller.kind === 'staff' || caller.kind === 'device';

      // Get display config
      const { data: display, error: displayError } = await getSupabase()
        .from('commander_table_displays')
        .select('*, commander_tables(id, table_number, table_name)')
        .eq('device_id', deviceId)
        .maybeSingle();

      if (displayError || !display || isInternalPairingRow(display)) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Display Not Registered' }
        });
      }

      if (trusted && !isSameVenue(caller, display)) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_VENUE', message: 'Display Belongs To A Different Venue' }
        });
      }

      if (!trusted) {
        // A hidden (unlisted) room has no public screens, exactly like its
        // public waiting list. A failed lookup is "could not tell": refuse.
        const listing = await readVenueListing(getSupabase(), display.venue_id);
        if (listing.error) {
          return res.status(503).json({
            success: false,
            error: { code: 'UPSTREAM_UNAVAILABLE', message: 'Display Lookup Is Temporarily Unavailable. Try Again Shortly.' }
          });
        }
        if (!listing.listed) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Display Not Registered' }
          });
        }
      }

      // 2026-07-25 audit fix: removed the per-request last_heartbeat write -
      // the heartbeat endpoint owns online-status tracking.

      // Determine which screen to show. 2026-12-11 (lane 2): the TV's
      // time-of-day schedule decides when no screen is named.
      const businessContext = await fetchVenueBusinessContext(getSupabase(), display.venue_id);
      const scheduled = evaluateTvSchedule(display, new Date(), businessContext.timeZone);
      const currentScreen = screen || scheduled.display_mode;
      let content = {};

      switch (currentScreen) {
        case 'waitlist':
          content = await coalesceDisplaySection(`waitlist:${display.venue_id}`, () =>
            getWaitlistContent(display.venue_id)
          );
          break;

        case 'clock':
          content = await coalesceDisplaySection(
            `clock:${display.venue_id}:${display.clock_tournament_id || ''}`,
            () => getClockContent(display.venue_id, display.clock_tournament_id)
          );
          break;

        case 'promotions':
          content = await coalesceDisplaySection(`promotions:${display.venue_id}`, () =>
            getPromotionsContent(display.venue_id)
          );
          break;

        case 'high_hand':
          content = await coalesceDisplaySection(
            `high_hand:${display.venue_id}:${businessContext.timeZone}:${businessContext.rolloverHour}`,
            () => getHighHandContent(display.venue_id, businessContext)
          );
          break;

        case 'leaderboard':
          content = await coalesceDisplaySection(`leaderboard:${display.venue_id}`, () =>
            getLeaderboardContent(display.venue_id)
          );
          break;

        case 'rotation':
        default: {
          // Load all four rotation screens concurrently and coalesce across sibling TVs
          const [waitlist, promotions, high_hand, leaderboard] = await Promise.all([
            coalesceDisplaySection(`waitlist:${display.venue_id}`, () =>
              getWaitlistContent(display.venue_id)
            ),
            coalesceDisplaySection(`promotions:${display.venue_id}`, () =>
              getPromotionsContent(display.venue_id)
            ),
            coalesceDisplaySection(
              `high_hand:${display.venue_id}:${businessContext.timeZone}:${businessContext.rolloverHour}`,
              () => getHighHandContent(display.venue_id, businessContext)
            ),
            coalesceDisplaySection(`leaderboard:${display.venue_id}`, () =>
              getLeaderboardContent(display.venue_id)
            ),
          ]);
          content = { waitlist, promotions, high_hand, leaderboard };
          break;
        }
      }

      const displayCfg = display.config && typeof display.config === 'object' && !Array.isArray(display.config)
        ? display.config
        : {};
      const reloadRequestedAt = typeof displayCfg.reload_requested_at === 'string' && displayCfg.reload_requested_at.trim()
        ? displayCfg.reload_requested_at.trim()
        : (Number.isFinite(Number(displayCfg.force_reload_nonce)) && Number(displayCfg.force_reload_nonce) > 0
            ? new Date(Number(displayCfg.force_reload_nonce)).toISOString()
            : null);

      const data = {
        display_id: display.id,
        screen: currentScreen,
        rotation_screens: scheduled.rotation_screens,
        rotation_interval: display.rotation_interval,
        dimmed: scheduled.dimmed,
        schedule_slot: scheduled.schedule_slot,
        reload_requested_at: reloadRequestedAt,
        telemetry: displayCfg.telemetry && typeof displayCfg.telemetry === 'object' ? displayCfg.telemetry : null,
        venue_id: display.venue_id,
        table: display.commander_tables,
        content,
        timestamp: new Date().toISOString()
      };

      return res.status(200).json({
        success: true,
        access: trusted ? caller.kind : 'public',
        data: trusted ? data : publicDisplayView(data)
      });
    } catch (error) {
      console.warn('Display content error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Content' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

// 2026-07-25 audit fix: this is a public TV endpoint - redact player names to
// "First L." so full names are never shown on shared displays.
function redactName(name) {
  if (!name || typeof name !== 'string' || !name.trim()) return 'Player';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
}

async function getWaitlistContent(venueId) {
  const [
    { data: games, error: gamesErr },
    { data: waitlist, error: waitlistErr },
  ] = await Promise.all([
    getSupabase()
      .from('commander_games')
      .select('id, game_type, stakes, current_players, max_players, status')
      .eq('venue_id', venueId)
      .in('status', ['waiting', 'running'])
      .order('game_type')
      .limit(100),
    getSupabase()
      .from('commander_waitlist')
      .select('id, game_type, stakes, player_name, position, status, estimated_wait_minutes, created_at')
      .eq('venue_id', venueId)
      .eq('status', 'waiting')
      .order('position'),
  ]);
  if (gamesErr) {
    console.error('[displays/content] games query error:', gamesErr.message || gamesErr);
    throw gamesErr;
  }
  if (waitlistErr) {
    console.error('[displays/content] waitlist query error:', waitlistErr.message || waitlistErr);
    throw waitlistErr;
  }

  // Group waitlist by game type + stakes
  const waitlistByGame = {};
  (waitlist || []).forEach(entry => {
    const key = `${entry.game_type}-${entry.stakes}`;
    if (!waitlistByGame[key]) {
      waitlistByGame[key] = [];
    }
    waitlistByGame[key].push({
      position: entry.position,
      // 2026-07-25 audit fix: redacted for public display
      name: redactName(entry.player_name),
      wait_minutes: entry.estimated_wait_minutes
    });
  });

  return {
    games: games || [],
    waitlist: waitlistByGame,
    total_waiting: (waitlist || []).length
  };
}

async function getClockContent(venueId, tournamentId) {
  // Get running tournament
  let tournamentQuery = getSupabase()
    .from('commander_tournaments')
    .select('*')
    .eq('venue_id', venueId);
  if (tournamentId) tournamentQuery = tournamentQuery.eq('id', tournamentId);
  else tournamentQuery = tournamentQuery.in('status', ['running', 'paused', 'final_table']);
  const { data: storedTournament, error: tournamentErr } = await tournamentQuery
    .order('actual_start', { ascending: false }).limit(1).maybeSingle();
  if (tournamentErr) {
    console.error('[displays/content] tournament query error:', tournamentErr.message || tournamentErr);
    throw tournamentErr;
  }

  const [tournament] = await withChipsIssued(getSupabase(), [storedTournament]);
  if (!tournament) {
    return { active: false };
  }

  const blindStructure = parseBlindStructure(tournament.blind_structure);
  const levelIndex = Number(tournament.current_level) || 0;
  const clockState = tournament.settings?.clock_state || null;
  const isOnBreak = tournament.status === 'break'
    || Boolean(clockState?.on_break || blindStructure[levelIndex]?.is_break);

  return {
    active: true,
    tournament_name: tournament.name,
    status: tournament.status,
    current_level: tournament.current_level,
    blind_structure: blindStructure,
    is_on_break: isOnBreak,
    hand_for_hand: Boolean(clockState?.hand_for_hand || tournament.status === 'hand_for_hand'),
    players_remaining: tournament.players_remaining,
    total_entries: tournament.current_entries || 0,
    prize_pool: tournament.actual_prizepool || tournament.guaranteed_pool || 0,
    average_stack: tournament.average_stack
  };
}

async function getPromotionsContent(venueId) {
  const now = new Date().toISOString();

  // Live schema (information_schema verified):
  // commander_progressive_jackpots has no min_qualifying_hand column.
  const [
    { data: promotions, error: promosErr },
    { data: jackpots, error: jackpotsErr },
  ] = await Promise.all([
    getSupabase()
      .from('commander_promotions')
      .select('id, name, description, promotion_type, prize_type, prize_amount:prize_value, starts_at:start_date, ends_at:end_date')
      .eq('venue_id', venueId)
      .eq('status', 'active')
      .or(`start_date.is.null,start_date.lte.${now}`)
      .or(`end_date.is.null,end_date.gte.${now}`)
      .limit(5),
    getSupabase()
      .from('commander_progressive_jackpots')
      .select('id, name, current_amount, seed_amount')
      .eq('venue_id', venueId)
      .eq('status', 'active'),
  ]);
  if (promosErr) {
    console.error('[displays/content] promotions query error:', promosErr.message || promosErr);
    throw promosErr;
  }
  if (jackpotsErr) {
    console.error('[displays/content] jackpots query error:', jackpotsErr.message || jackpotsErr);
    throw jackpotsErr;
  }

  return {
    promotions: promotions || [],
    jackpots: jackpots || []
  };
}

async function getHighHandContent(venueId, businessContext = null) {
  // Today is the venue's business day (honoring timezone + rollover hour).
  const { timeZone, rolloverHour } = businessContext || await fetchVenueBusinessContext(getSupabase(), venueId);
  const today = businessDayStartISO(new Date(), timeZone, rolloverHour);

  // Get today's high hands. Live schema (information_schema verified):
  // commander_high_hands has hand_rank, cards and board_cards - there is no
  // hand_description or hand_cards column. The old field names are preserved
  // for renderers via PostgREST aliases (hand_description:hand_rank,
  // hand_cards:cards).
  const { data: highHands, error: hhError } = await getSupabase()
    .from('commander_high_hands')
    .select('id, player_name, hand_rank, notes, cards, board_cards, table_number, prize_amount, verified_at, created_at').neq('commander_unlisted', true)
    .eq('venue_id', venueId)
    .gte('created_at', today)
    .not('verified_at', 'is', null)
    .order('created_at', { ascending: false })
    .limit(50);

  if (hhError) throw hhError;

  // Sort by single-source comparableHandScore so 7-digit Full Houses never beat Quads/Royal Flushes
  const sortedHands = [...(highHands || [])].sort(
    (a, b) => comparableHandScore(b.hand_rank) - comparableHandScore(a.hand_rank)
  );

  // 2026-07-25 audit fix: redact player names for public display and strip internal [PAID] tags
  const redactedHands = sortedHands.slice(0, 10).map(h => ({
    ...h,
    notes: stripPaidTag(h.notes || ''),
    hand_description: stripPaidTag(h.notes || '') || h.hand_rank || '',
    hand_cards: h.cards || null,
    player_name: redactName(h.player_name)
  }));

  // Get current high hand (best of day)
  const currentHigh = redactedHands[0] || null;

  return {
    current_high: currentHigh,
    todays_winners: redactedHands,
    last_updated: new Date().toISOString()
  };
}

function sumPrizePool(prizes) {
  if (!Array.isArray(prizes) || prizes.length === 0) return null;
  const total = prizes.reduce((acc, p) => {
    const val = typeof p === 'number' ? p : Number(p?.amount ?? p?.prize_amount ?? p?.value ?? 0);
    return acc + (Number.isFinite(val) ? val : 0);
  }, 0);
  return total > 0 ? total : null;
}

async function getLeaderboardContent(venueId) {
  // Get active leaderboard using real schema columns (status, prizes - NOT is_active, prize_pool)
  const { data: leaderboard, error: lbErr } = await getSupabase()
    .from('commander_leaderboards')
    .select('id, name, period_type, leaderboard_type, prizes, start_date, end_date, status')
    .eq('venue_id', venueId)
    .eq('status', 'active')
    .order('start_date', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lbErr) {
    console.error('[displays/content] leaderboard query error:', lbErr.message || lbErr);
    throw lbErr;
  }

  if (!leaderboard) {
    return { active: false };
  }

  // Get top entries using real schema columns (score, points_earned - NOT points)
  const { data: entries, error: entriesErr } = await getSupabase()
    .from('commander_leaderboard_entries')
    .select(`
      id,
      player_id,
      member_id,
      player_name,
      score,
      points_earned,
      hours_played,
      sessions_count,
      rank,
      profiles:player_id (
        id,
        display_name,
        avatar_url
      )
    `).neq('commander_unlisted', true)
    .eq('leaderboard_id', leaderboard.id)
    .order('score', { ascending: false })
    .limit(10);
  if (entriesErr) {
    console.error('[displays/content] leaderboard entries query error:', entriesErr.message || entriesErr);
    throw entriesErr;
  }

  const rawEntries = Array.isArray(entries) ? entries : [];
  const excludedSet = new Set((await getExcludedPlayerIdsForVenue(getSupabase(), venueId)).map(String));
  const lookupIds = [...new Set(rawEntries.flatMap(e => [e.member_id, e.player_id]).filter(Boolean))];
  const memberMap = {};
  if (lookupIds.length > 0) {
    const { data: members, error: membersErr } = await getSupabase()
      .from('commander_members')
      .select('id, first_name, last_name, photo_url, membership_status, notes')
      .eq('venue_id', venueId)
      .in('id', lookupIds)
      .limit(100);
    if (membersErr) {
      console.error('[displays/content] leaderboard members lookup error:', membersErr.message || membersErr);
    }
    (members || []).forEach(m => { memberMap[m.id] = m; });
  }

  const visibleEntries = rawEntries.filter((e) => {
    if (e.player_id && excludedSet.has(String(e.player_id))) return false;
    if (e.member_id && excludedSet.has(String(e.member_id))) return false;
    const member = (e.member_id && memberMap[e.member_id]) || (e.player_id && memberMap[e.player_id]) || null;
    if (member && isLawfullyErasedMember(member)) return false;
    return true;
  });

  return {
    active: true,
    leaderboard_name: leaderboard.name,
    leaderboard_type: leaderboard.leaderboard_type || 'points',
    period: leaderboard.period_type,
    prizes: Array.isArray(leaderboard.prizes) ? leaderboard.prizes : [],
    prize_pool: sumPrizePool(leaderboard.prizes),
    top_players: visibleEntries.map((e, i) => {
      const member = (e.member_id && memberMap[e.member_id]) || (e.player_id && memberMap[e.player_id]) || null;
      const memberName = member ? `${member.first_name || ''} ${member.last_name || ''}`.trim() : null;
      const numericScore = Number(e.score ?? e.points_earned ?? 0) || 0;
      return {
        rank: i + 1,
        // 2026-07-25 audit fix: redacted for public display
        name: redactName(memberName || e.profiles?.display_name || e.player_name),
        score: numericScore,
        points: Number(e.points_earned ?? numericScore) || 0,
        hours_played: Number(e.hours_played || 0) || 0,
        sessions_count: Number(e.sessions_count || 0) || 0,
        avatar: member?.photo_url || e.profiles?.avatar_url || null
      };
    })
  };
}
