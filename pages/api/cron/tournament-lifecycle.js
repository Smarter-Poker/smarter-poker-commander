/**
 * Tournament Lifecycle Cadence Cron API
 * GET / POST /api/cron/tournament-lifecycle
 *
 * Scheduled every 15 minutes via Vercel Cron.
 * Finds upcoming, Day-2 restart, and recently completed tournaments and hands
 * each due stage to dispatchLifecycleStage (src/lib/commander/tournamentLifecycle.js),
 * the one send routine it shares with the director's button.
 */
// Auth: CRON_SECRET - Vercel scheduled 15-minute tournament lifecycle automation
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { SANDBOX_SOURCES } from '../../../src/lib/commander/tournamentWatch';
import { fetchTournamentToolSwitches, isToolOn } from '../../../src/lib/commander/tournamentToolSwitches';
import { dispatchLifecycleStage, lifecycleStageSent } from '../../../src/lib/commander/tournamentLifecycle';
import { JAQK_VENUE_ID, runClubJaqk24x7FloorHeartbeat } from '../../../src/lib/commander/clubJaqkDemo24x7';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cron/tournament-lifecycle');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

function verifyCronSecret(req) {
  const secret = process.env.CRON_SECRET || '';
  if (!secret) return { ok: false, status: 503, code: 'CRON_NOT_CONFIGURED', message: 'Cron Secret Not Configured' };
  const authHeader = String(req.headers?.authorization || '');
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'Cron Authorization Required' };
  }
  const provided = authHeader.slice(7);
  const expectedBuf = Buffer.from(secret, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'Invalid Cron Credentials' };
  }
  return { ok: true };
}

function determineDueStages(tournament, nowMs) {
  const stages = [];
  const status = String(tournament.status || '').toLowerCase();
  const startMs = tournament.scheduled_start ? Date.parse(tournament.scheduled_start) : NaN;
  const resumeMs = tournament.resume_time ? Date.parse(tournament.resume_time) : NaN;
  const endedMs = tournament.ended_at ? Date.parse(tournament.ended_at) : NaN;

  // 24-hour pre-event reminder window (between 24h and 2h before scheduled start)
  if (['scheduled', 'registration', 'registering'].includes(status) && Number.isFinite(startMs)) {
    const hoursUntil = (startMs - nowMs) / 3600000;
    if (hoursUntil > 0 && hoursUntil <= 24) {
      stages.push('pre_event_24h');
    }
  }

  // 90-minute Day 2 bag restart reminder window
  if (tournament.is_multi_day && Number.isFinite(resumeMs)) {
    const minsUntilResume = (resumeMs - nowMs) / 60000;
    if (minsUntilResume > 0 && minsUntilResume <= 90) {
      stages.push('day2_bag_90m');
    }
  }

  // 48-hour post-event retention nudge window (between 48h and 72h after completion)
  if (status === 'completed' && Number.isFinite(endedMs)) {
    const hoursSinceEnd = (nowMs - endedMs) / 3600000;
    if (hoursSinceEnd >= 48 && hoursSinceEnd <= 72) {
      stages.push('post_event_48h');
    }
  }

  return stages;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET And POST Allowed');
    }

    const authCheck = verifyCronSecret(req);
    if (!authCheck.ok) {
      return sendError(res, authCheck.status, authCheck.code, authCheck.message);
    }

    const supabase = getSupabase();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // Keep the Club JAQK 24/7 live sample room (`venue_id = 1996`) continuously
    // populated every 15 minutes (seated cash & tournament players, active sessions,
    // dual live tournament clocks, waitlist, and open business day).
    let jaqkDemoHeartbeat = null;
    try {
      const { data: jaqkVenue, error: jaqkVenueErr } = await supabase
        .from('poker_venues')
        .select('id')
        .eq('id', JAQK_VENUE_ID)
        .maybeSingle();
      if (jaqkVenueErr) {
        console.warn('[cron/tournament-lifecycle] Club JAQK venue probe warning:', jaqkVenueErr.message || jaqkVenueErr);
      } else if (Number(jaqkVenue?.id) === JAQK_VENUE_ID) {
        const hb = await runClubJaqk24x7FloorHeartbeat(supabase, { now: new Date(nowMs) });
        jaqkDemoHeartbeat = {
          ok: Boolean(hb?.ok),
          daily_factory_reset: Boolean(hb?.dailyFactoryResetPerformed),
          last_daily_reset_ct_date: hb?.lastDailyResetCtDate ?? null,
          reset_epoch: hb?.resetEpoch ?? 1,
          running_cash_games: hb?.runningCashGamesCount ?? 0,
          seated_cash_players: hb?.seatedCashPlayersCount ?? 0,
          running_tournaments: hb?.runningTournamentsCount ?? 0,
          seated_tournament_players: hb?.seatedTournamentPlayersCount ?? 0,
          players_in_room: hb?.playersInRoomCount ?? 0,
        };
      }
    } catch (jaqkErr) {
      console.warn('[cron/tournament-lifecycle] Club JAQK 24/7 heartbeat warning:', jaqkErr?.message || jaqkErr);
    }
    const next26hIso = new Date(nowMs + 26 * 3600 * 1000).toISOString();
    const next2hIso = new Date(nowMs + 2 * 3600 * 1000).toISOString();
    const lookback74hIso = new Date(nowMs - 74 * 3600 * 1000).toISOString();
    const lookback46hIso = new Date(nowMs - 46 * 3600 * 1000).toISOString();
    const windowOrFilter = [
      `and(status.in.(scheduled,registration,registering),scheduled_start.gte.${nowIso},scheduled_start.lte.${next26hIso})`,
      `and(is_multi_day.eq.true,resume_time.gte.${nowIso},resume_time.lte.${next2hIso})`,
      `and(status.eq.completed,ended_at.gte.${lookback74hIso},ended_at.lte.${lookback46hIso})`,
    ].join(',');

    const tournaments = [];
    const pageSize = 200;
    for (let from = 0; from < 2000; from += pageSize) {
      const { data: page, error } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, status, scheduled_start, resume_time, ended_at, is_multi_day, settings, poker_venues(id, source)')
        .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table', 'completed'])
        .or(windowOrFilter)
        .range(from, from + pageSize - 1);
      if (error) throw error;
      const list = page || [];
      tournaments.push(...list);
      if (list.length < pageSize) break;
    }

    let processed = 0;
    let dispatched = 0;
    let skippedQuietHours = 0;
    let skippedAlreadySent = 0;
    let undelivered = 0;
    const plans = [];

    // Messages go out by themselves only where a manager turned them on.
    const optedIn = new Map();
    const roomOptedIn = async (venueId) => {
      if (!optedIn.has(venueId)) optedIn.set(venueId, isToolOn(await fetchTournamentToolSwitches(supabase, venueId), 'player_reminders'));
      return optedIn.get(venueId);
    };

    for (const tournament of tournaments) {
      const settings = (tournament.settings && typeof tournament.settings === 'object' && !Array.isArray(tournament.settings))
        ? tournament.settings
        : {};
      if (settings.is_test_data || settings.test_batch) continue;
      if (SANDBOX_SOURCES.includes(tournament.poker_venues?.source)) continue;

      const dueStages = determineDueStages(tournament, nowMs);
      if (dueStages.length === 0) continue;
      if (!(await roomOptedIn(tournament.venue_id))) continue;

      processed += 1;
      for (const stageId of dueStages) {
        if (lifecycleStageSent(settings, stageId)) {
          skippedAlreadySent += 1;
          continue;
        }
        const outcome = await dispatchLifecycleStage(supabase, {
          tournamentId: tournament.id,
          venueId: tournament.venue_id,
          stageId,
          source: 'cron',
          nowMs,
        });
        if (outcome.ok) {
          dispatched += 1;
          plans.push({ tournament_id: tournament.id, ...outcome.record });
        } else if (outcome.code === 'QUIET_HOURS') {
          skippedQuietHours += 1;
        } else if (outcome.code === 'ALREADY_SENT') {
          skippedAlreadySent += 1;
        } else {
          undelivered += 1;
          plans.push({ tournament_id: tournament.id, stage_id: stageId, reason: outcome.code, ...(outcome.counts || {}) });
        }
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        processed,
        dispatched,
        undelivered,
        skipped_quiet_hours: skippedQuietHours,
        skipped_already_sent: skippedAlreadySent,
        plans,
        ...(jaqkDemoHeartbeat ? { jaqk_demo_heartbeat: jaqkDemoHeartbeat } : {}),
        executed_at: nowIso,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[cron/tournament-lifecycle] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
