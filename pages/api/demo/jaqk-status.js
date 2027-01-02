/**
 * GET /api/commander/demo/jaqk-status
 *
 * Public rate-limited live floor telemetry & sample credential snapshot for the
 * 24/7 Club JAQK interactive sample poker room (`venue_id = 1996`).
 * Lazily runs `runClubJaqk24x7FloorHeartbeat` when the live tournament clock
 * `updated_at` is older than 10 minutes or fewer than 4 cash games are running.
 * Zero real owner PII is ever queried or returned.
 */
// Auth: PUBLIC - rate-limited 24/7 Club JAQK sample status snapshot (zero PII)
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { withChipsIssued } from '../../../src/lib/commander/chipsIssued';
import {
  JAQK_VENUE_ID,
  JAQK_DEMO_EMAIL,
  JAQK_DEMO_PASSWORD,
  JAQK_DEMO_PIN,
  formatClubJaqkResetEpochToken,
  getClubJaqkCentralDateKey,
  computeLiveTournamentClockState,
  runClubJaqk24x7FloorHeartbeat,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('demo/jaqk-status');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const STALE_HEARTBEAT_MS = 10 * 60 * 1000;

export default async function handler(req, res) {
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      res.setHeader('Cache-Control', 'private, no-store');
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const ip = trustedClientAddress(req);
    const rl = checkMemoryRateLimit(`jaqk-status:${ip}`, 60, 60000);
    if (!rl.allowed) {
      res.setHeader('Cache-Control', 'private, no-store');
      return res.status(429).json({ error: 'Too Many Requests' });
    }

    res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');

    const db = getSupabase();
    const nowMs = Date.now();

    const [
      { data: venueSettings, error: settingsErr },
      { data: cashGames, error: cashErr },
      { data: waitlistRows, error: wlErr },
      { data: tourneys, error: tourneyErr },
      { data: occupiedSeats, error: seatsErr },
      { data: highHands, error: hhErr },
      { data: openClocks, error: clockErr },
    ] = await Promise.all([
      db
        .from('commander_venue_settings')
        .select('venue_id, desk_customization')
        .eq('venue_id', JAQK_VENUE_ID)
        .maybeSingle(),
      db
        .from('commander_games')
        .select('id, game_type, stakes, current_players, max_players, status')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('status', 'running'),
      db
        .from('commander_waitlist')
        .select('id, game_type, stakes, status')
        .eq('venue_id', JAQK_VENUE_ID)
        .in('status', ['waiting', 'called']),
      db
        .from('commander_tournaments')
        .select('id, name, variant, status, current_level, level_time_remaining, current_entries, players_remaining, guaranteed_pool, actual_prizepool, starting_chips, total_chips_in_play, late_registration_levels, scheduled_start, actual_start, updated_at')
        .eq('venue_id', JAQK_VENUE_ID)
        .in('status', ['running', 'registration', 'completed'])
        .order('scheduled_start', { ascending: false })
        .limit(25),
      db
        .from('commander_table_seats')
        .select('table_number, seat_number')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('status', 'occupied')
        .limit(120),
      db
        .from('commander_high_hands')
        .select('id, created_at')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('status', 'verified')
        .order('created_at', { ascending: false })
        .limit(3),
      db
        .from('commander_time_clock')
        .select('id, clock_in')
        .eq('venue_id', JAQK_VENUE_ID)
        .is('clock_out', null)
        .limit(20),
    ]);

    if (settingsErr) console.warn('[demo/jaqk-status] venue_settings lookup warning:', settingsErr.message || settingsErr);
    if (cashErr) console.warn('[demo/jaqk-status] games lookup warning:', cashErr.message || cashErr);
    if (wlErr) console.warn('[demo/jaqk-status] waitlist lookup warning:', wlErr.message || wlErr);
    if (tourneyErr) console.warn('[demo/jaqk-status] tournaments lookup warning:', tourneyErr.message || tourneyErr);
    if (seatsErr) console.warn('[demo/jaqk-status] seats lookup warning:', seatsErr.message || seatsErr);
    if (hhErr) console.warn('[demo/jaqk-status] high_hands lookup warning:', hhErr.message || hhErr);
    if (clockErr) console.warn('[demo/jaqk-status] time_clock lookup warning:', clockErr.message || clockErr);

    const runningCashList = Array.isArray(cashGames) ? cashGames : [];
    const activeWaitlistList = Array.isArray(waitlistRows) ? waitlistRows : [];
    const occupiedCashSeatsCount = Array.isArray(occupiedSeats) ? occupiedSeats.length : 0;
    const hhList = Array.isArray(highHands) ? highHands : [];
    const openClockList = Array.isArray(openClocks) ? openClocks : [];
    const latestHhMs = hhList[0]?.created_at ? Date.parse(hhList[0].created_at) : NaN;
    const secondaryStale =
      hhList.length === 0
      || !Number.isFinite(latestHhMs)
      || nowMs - latestHhMs > 30 * 60 * 1000
      || openClockList.length < 4
      || openClockList.some((c) => {
        const ms = Date.parse(c?.clock_in || '');
        return !Number.isFinite(ms) || nowMs - ms > 12 * 3600 * 1000;
      });
    const tourneyList = await withChipsIssued(db, Array.isArray(tourneys) ? tourneys : []);
    const runningTourneys = tourneyList.filter((t) => t.status === 'running');
    const runningTourney =
      runningTourneys.find((t) => String(t.variant || '').toLowerCase() !== 'plo' && !/plo/i.test(String(t.name || '')))
      || runningTourneys[0]
      || null;
    const secondaryTourney =
      runningTourneys.find((t) => t.id !== runningTourney?.id) || null;
    const todayCt = getClubJaqkCentralDateKey(new Date(nowMs));
    const desk =
      venueSettings?.desk_customization
      && typeof venueSettings.desk_customization === 'object'
      && !Array.isArray(venueSettings.desk_customization)
        ? venueSettings.desk_customization
        : {};
    const lastDailyResetCtDate =
      typeof desk.last_daily_factory_reset_ct_date === 'string'
        ? desk.last_daily_factory_reset_ct_date.trim()
        : null;
    const parsedEpoch = Number(desk.jaqk_reset_epoch);
    const currentResetEpoch =
      Number.isInteger(parsedEpoch) && parsedEpoch >= 1 ? parsedEpoch : 1;
    const dailyResetDue = Boolean(lastDailyResetCtDate && lastDailyResetCtDate !== todayCt);

    const updatedMs = runningTourney ? Date.parse(runningTourney.updated_at || runningTourney.actual_start) : NaN;
    const heartbeatStale =
      dailyResetDue
      || !runningTourney
      || runningTourneys.length < 2
      || occupiedCashSeatsCount < 30
      || secondaryStale
      || !Number.isFinite(updatedMs)
      || nowMs - updatedMs > STALE_HEARTBEAT_MS;

    let floor;
    if (runningCashList.length < 5 || runningCashList.length > 6 || heartbeatStale) {
      floor = await runClubJaqk24x7FloorHeartbeat(db, { now: new Date(nowMs) });
    } else {
      const liveClock = computeLiveTournamentClockState(runningTourney, nowMs);
      const secClock = secondaryTourney ? computeLiveTournamentClockState(secondaryTourney, nowMs, { maxPhysicalTables: 2, minActivePerTable: 5, maxSeatsPerTable: 8 }) : null;
      const regTourney = tourneyList.find((t) => t.status === 'registration') || null;
      const compTourney = tourneyList.find((t) => t.status === 'completed') || null;
      const seatedTournamentPlayersCount =
        (Number(runningTourney.players_remaining) || liveClock.playersRemaining)
        + (secondaryTourney ? (Number(secondaryTourney.players_remaining) || secClock.playersRemaining) : 0);
      const resetEpochToken = formatClubJaqkResetEpochToken(lastDailyResetCtDate, currentResetEpoch);
      floor = {
        ok: true,
        venueId: JAQK_VENUE_ID,
        venueName: 'Club JAQK',
        heartbeatAt: runningTourney.updated_at || new Date(nowMs).toISOString(),
        lastDailyResetCtDate,
        resetEpoch: currentResetEpoch,
        resetEpochToken,
        runningCashGamesCount: runningCashList.length,
        seatedCashPlayersCount: occupiedCashSeatsCount,
        runningTournamentsCount: runningTourneys.length,
        seatedTournamentPlayersCount,
        playersInRoomCount: occupiedCashSeatsCount + seatedTournamentPlayersCount,
        activeWaitlistCount: activeWaitlistList.length,
        liveTournament: {
          id: runningTourney.id,
          name: runningTourney.name,
          currentLevel: liveClock.computedLevel,
          levelTimeRemaining: liveClock.levelTimeRemaining,
          entries: Number(runningTourney.current_entries) || liveClock.entries,
          playersRemaining: Number(runningTourney.players_remaining) || liveClock.playersRemaining,
          totalChipsInPlay: Number(runningTourney.total_chips_in_play) || 0,
          averageStack: Number(runningTourney.average_stack) || 0,
          prizePool: Number(runningTourney.actual_prizepool || runningTourney.guaranteed_pool) || 10000,
        },
        secondaryLiveTournament: secondaryTourney && secClock
          ? {
              id: secondaryTourney.id,
              name: secondaryTourney.name,
              currentLevel: secClock.computedLevel,
              levelTimeRemaining: secClock.levelTimeRemaining,
              entries: Number(secondaryTourney.current_entries) || secClock.entries,
              playersRemaining: Number(secondaryTourney.players_remaining) || secClock.playersRemaining,
              totalChipsInPlay: Number(secondaryTourney.total_chips_in_play) || 0,
              averageStack: Number(secondaryTourney.average_stack) || 0,
              prizePool: Number(secondaryTourney.actual_prizepool || secondaryTourney.guaranteed_pool) || 4000,
            }
          : null,
        registeringTournament: regTourney
          ? {
              id: regTourney.id,
              name: regTourney.name,
              scheduledStart: regTourney.scheduled_start,
              entries: Number(regTourney.current_entries) || 22,
              guaranteedPool: Number(regTourney.guaranteed_pool) || 5000,
            }
          : null,
        completedTournament: compTourney
          ? {
              id: compTourney.id,
              name: compTourney.name,
            }
          : null,
      };
    }

    return res.status(200).json({
      ok: true,
      venueId: JAQK_VENUE_ID,
      venueName: 'Club JAQK',
      resetEpoch: floor?.resetEpochToken || floor?.resetEpoch || currentResetEpoch,
      lastDailyResetCtDate: floor?.lastDailyResetCtDate || lastDailyResetCtDate || todayCt,
      floor,
      credentials: {
        email: JAQK_DEMO_EMAIL,
        password: JAQK_DEMO_PASSWORD,
        pin: JAQK_DEMO_PIN,
        launchUrl: 'https://smarter.poker/commander/demo',
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch {
      /* ignore reporting error */
    }
    console.warn('[demo/jaqk-status] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ error: 'Internal Server Error' });
    }
  }
}
