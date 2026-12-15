/**
 * Tournament Lifecycle Cadence Cron API
 * GET / POST /api/cron/tournament-lifecycle
 *
 * Scheduled every 15 minutes via Vercel Cron.
 * Evaluates upcoming, Day-2 restart, and recently completed tournaments using
 * `buildTournamentLifecycleCadencePlan` (Wave 7), honors venue quiet hours and
 * fail-closed self-exclusion, and records dispatched cadence stages atomically
 * in `tournament.settings.wave7_lifecycle_cadence`.
 */
// Auth: CRON_SECRET - Vercel scheduled 15-minute tournament lifecycle automation
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { getExcludedPlayerIdsForVenue } from '../../../src/lib/commander/selfExclusionGuard';
import { applyTournamentSettingsPatch } from '../../../src/lib/commander/tournamentSettingsPatch';
import { buildTournamentLifecycleCadencePlan } from '../../../src/lib/commander/tournamentOperationsWave7';
import { sendPushNotification } from '../../../src/lib/commander/pushNotifications';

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

function resolveVenueLocalHour(nowDate, timeZone) {
  try {
    const tz = typeof timeZone === 'string' && timeZone.trim() ? timeZone.trim() : 'America/Chicago';
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(nowDate);
    const hrPart = parts.find((p) => p.type === 'hour');
    const hr = Number(hrPart?.value);
    if (Number.isFinite(hr) && hr >= 0 && hr <= 23) return hr;
  } catch (_tzErr) {
    // Fallback to UTC hour if timezone string is unrecognized
  }
  return nowDate.getUTCHours();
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
    const nowDate = new Date(nowMs);
    const nowIso = nowDate.toISOString();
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
        .select('id, venue_id, name, status, scheduled_start, resume_time, ended_at, is_multi_day, settings, poker_venues(id, timezone)')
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
    const plans = [];
    const excludedCache = new Map();

    for (const tournament of tournaments) {
      const settings = (tournament.settings && typeof tournament.settings === 'object' && !Array.isArray(tournament.settings))
        ? tournament.settings
        : {};
      if (settings.is_test_data || settings.test_batch) continue;

      const dueStages = determineDueStages(tournament, nowMs);
      if (dueStages.length === 0) continue;

      processed += 1;
      const existingHistory = Array.isArray(settings.wave7_lifecycle_cadence) ? settings.wave7_lifecycle_cadence : [];
      const sentStageIds = new Set(existingHistory.map((h) => String(h?.stage_id || '')));

      const venueTz = tournament.poker_venues?.timezone || settings.timezone || 'America/Chicago';
      const localHour = resolveVenueLocalHour(nowDate, venueTz);
      const quietHoursStart = Number(settings.lifecycle_quiet_hours_start ?? 21);
      const quietHoursEnd = Number(settings.lifecycle_quiet_hours_end ?? 8);

      let excludedSet = excludedCache.get(String(tournament.venue_id));
      if (!excludedSet) {
        try {
          const excludedIds = await getExcludedPlayerIdsForVenue(supabase, tournament.venue_id);
          excludedSet = new Set((excludedIds || []).map((id) => String(id)));
          excludedCache.set(String(tournament.venue_id), excludedSet);
        } catch (exErr) {
          console.warn('[cron/tournament-lifecycle] Self-exclusion lookup unavailable for venue', tournament.venue_id, exErr?.message || exErr);
          continue;
        }
      }

      const { data: entryRows, error: entriesErr } = await supabase
        .from('commander_tournament_entries')
        .select('id, player_id, player_name, status, metadata')
        .eq('tournament_id', tournament.id)
        .neq('status', 'cancelled')
        .limit(1000);
      if (entriesErr) {
        console.warn('[cron/tournament-lifecycle] Entries lookup failed for tournament', tournament.id, entriesErr.message || entriesErr);
        continue;
      }

      for (const stageId of dueStages) {
        if (sentStageIds.has(stageId)) {
          skippedAlreadySent += 1;
          continue;
        }

        const eligibleEntries = (entryRows || []).filter((e) => {
          if (!e) return false;
          if (e.player_id && excludedSet.has(String(e.player_id))) return false;
          const st = String(e.status || '').toLowerCase();
          if (stageId === 'day2_bag_90m') return st === 'bagged';
          return true;
        });

        const recipients = eligibleEntries.map((e) => ({
          id: e.id,
          player_id: e.player_id || '',
          player_name: e.player_name || 'Player',
          phone: e?.metadata?.player_phone || '',
          push_token: e?.metadata?.push_token || '',
          sms_suppressed: Boolean(e?.metadata?.sms_suppressed),
          opted_out: Boolean(e?.metadata?.opted_out),
          unsubscribed: Boolean(e?.metadata?.unsubscribed),
        }));

        const plan = buildTournamentLifecycleCadencePlan({
          tournamentName: tournament.name || 'Tournament',
          stageId,
          localHour,
          quietHoursStart,
          quietHoursEnd,
          recipients,
        });

        if (plan.quiet_hours_active) {
          skippedQuietHours += 1;
          continue;
        }
        if (!plan.can_dispatch_now) {
          continue;
        }

        // Best-effort push delivery per push-eligible recipient before marking stage sent
        let deliveredCount = 0;
        let failedCount = 0;
        const recipientMetaById = new Map(recipients.map((r) => [String(r.player_id || r.id || ''), r]));
        for (const recip of plan.recipients || []) {
          if (!recip || recip.channel !== 'push') continue;
          const rawRecip = recipientMetaById.get(String(recip.player_id || ''));
          const pushToken = rawRecip?.push_token ? String(rawRecip.push_token) : '';
          const extUserId = recip.player_id ? String(recip.player_id) : '';
          if (!pushToken && !extUserId) continue;
          try {
            const pushRes = await sendPushNotification({
              ...(pushToken ? { playerIds: [pushToken] } : { externalUserIds: [extUserId] }),
              title: plan.stage_label || 'Tournament Update',
              message: recip.message || `${plan.stage_label}: ${tournament.name || 'Tournament'}`,
              url: `/hub/commander/tournament/${tournament.id}/my-status`,
              data: {
                type: 'tournament_lifecycle_cadence',
                stage_id: stageId,
                tournament_id: tournament.id,
              },
            });
            if (pushRes?.success) deliveredCount += 1;
            else failedCount += 1;
          } catch (pushErr) {
            failedCount += 1;
            console.warn('[cron/tournament-lifecycle] Push delivery failed:', tournament.id, stageId, pushErr?.message || pushErr);
          }
        }

        const cadenceRecord = {
          id: `cron_${stageId}_${nowMs}`,
          source: 'vercel_cron_tournament_lifecycle',
          recorded_at: nowIso,
          delivered_count: deliveredCount,
          failed_count: failedCount,
          ...plan,
        };

        const patched = await applyTournamentSettingsPatch(supabase, {
          tournamentId: tournament.id,
          venueId: tournament.venue_id,
          computePatch: (fresh) => {
            const prev = Array.isArray(fresh.wave7_lifecycle_cadence) ? fresh.wave7_lifecycle_cadence : [];
            if (prev.some((r) => String(r?.stage_id || '') === stageId)) {
              return { wave7_lifecycle_cadence: prev };
            }
            return {
              wave7_lifecycle_cadence: [...prev, cadenceRecord].slice(-100),
            };
          },
        });

        if (!patched.error && !patched.notFound && !patched.conflict) {
          sentStageIds.add(stageId);
          dispatched += 1;
          plans.push({
            tournament_id: tournament.id,
            stage_id: stageId,
            eligible_count: plan.eligible_count,
            suppressed_count: plan.suppressed_count,
            delivered_count: deliveredCount,
            failed_count: failedCount,
          });
        }
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        processed,
        dispatched,
        skipped_quiet_hours: skippedQuietHours,
        skipped_already_sent: skippedAlreadySent,
        plans,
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
