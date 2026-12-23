/**
 * Tournament lifecycle messages: the 24-hour reminder, the Day 2 restart
 * reminder and the thank-you after the event (2026-12-23).
 *
 * ONE send routine for the scheduled job (pages/api/cron/tournament-lifecycle.js)
 * and the director's button (dispatch_lifecycle_cadence). Both used to record a
 * stage as sent without reaching anybody, and the record then stopped the other
 * one from ever trying.
 *
 * Who is reached: players with a linked account, by app push, unless the room
 * barred them, they turned push off, or they turned this event's messages off.
 * A phone number typed at the desk is not a verified number, and texts go only
 * to verified numbers (tournamentAlerts.js), so those entries are counted as
 * suppressed instead of being called sent.
 *
 * A stage is recorded in settings.wave7_lifecycle_cadence only after at least
 * one delivery. Tries are counted in settings.wave7_lifecycle_attempts, which
 * is claimed BEFORE sending so two callers cannot send the same stage at once.
 */
import { applyTournamentSettingsPatch } from './tournamentSettingsPatch';
import { buildTournamentLifecycleCadencePlan, LIFECYCLE_CADENCE_TEMPLATES } from './tournamentOperationsWave7';
import { getExcludedPlayerIdsForVenue } from './selfExclusionGuard';
import { isChannelNotificationOptedOut, mergeEffectivePlayerPrefs } from './playerNotificationPrefs';
import { sendPushNotification } from './pushNotifications';
import { readAllPages } from './pagedRead';
import { runInBatches } from './batchAsync';

export const LIFECYCLE_MAX_ATTEMPTS = 3;
const CLAIM_MS = 10 * 60 * 1000;
const PREFS_CHUNK = 200;

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

const MESSAGES = {
  pre_event_24h: (name) => ({ title: 'Tournament Reminder', message: `${name} Starts Within 24 Hours. See You At The Table.` }),
  day2_bag_90m: (name) => ({ title: 'Your Tournament Resumes Soon', message: `${name} Resumes Within 90 Minutes. Your Bagged Chips Will Be At Your Seat.` }),
  post_event_48h: (name) => ({ title: 'Thank You For Playing', message: `Thank You For Playing ${name}. See What Is Coming Up Next.` }),
};

/** The hour on the wall in the room, 0-23. */
export function venueLocalHour(nowDate, timeZone) {
  try {
    const tz = typeof timeZone === 'string' && timeZone.trim() ? timeZone.trim() : 'America/Chicago';
    const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(nowDate).find((p) => p.type === 'hour');
    const hour = Number(part?.value);
    if (Number.isFinite(hour) && hour >= 0 && hour <= 23) return hour;
  } catch {
    // An unknown time zone falls back to UTC.
  }
  return nowDate.getUTCHours();
}

/** Has this stage really reached a player? Old records that reached nobody do not count. */
export function lifecycleStageSent(settings, stageId) {
  const history = obj(settings).wave7_lifecycle_cadence;
  return Array.isArray(history)
    && history.some((r) => String(r?.stage_id || '') === stageId && Number(r?.delivered_count) > 0);
}

function stageApplies(tournament, stageId) {
  const status = String(tournament.status || '').toLowerCase();
  if (stageId === 'pre_event_24h') return ['scheduled', 'registration', 'registering'].includes(status);
  if (stageId === 'post_event_48h') return status === 'completed';
  return status !== 'completed' && status !== 'cancelled';
}

async function readPreferences(supabase, venueId, playerIds) {
  const venue = new Map();
  const global = new Map();
  for (let i = 0; i < playerIds.length; i += PREFS_CHUNK) {
    const { data, error } = await supabase
      .from('commander_player_preferences')
      .select('player_id, venue_id, notification_preferences')
      .in('player_id', playerIds.slice(i, i + PREFS_CHUNK))
      .or(`venue_id.eq.${venueId},venue_id.is.null`);
    // Without preferences nobody's choice can be honoured, so nothing is sent.
    if (error) throw error;
    for (const row of data || []) {
      (row.venue_id == null ? global : venue).set(String(row.player_id), row.notification_preferences);
    }
  }
  return new Map(playerIds.map((id) => [id, mergeEffectivePlayerPrefs(global.get(id), venue.get(id))]));
}

/** Entries -> one recipient per player, with the ones who may not be messaged marked. */
async function loadRecipients(supabase, { tournamentId, venueId, stageId }) {
  const { rows } = await readAllPages(
    () => supabase
      .from('commander_tournament_entries')
      .select('id, player_id, player_name, player_phone, status, metadata')
      .eq('tournament_id', tournamentId)
      .neq('status', 'cancelled'),
    { maxRows: 50000 }
  );
  const wanted = rows.filter((e) => stageId !== 'day2_bag_90m' || String(e.status).toLowerCase() === 'bagged');
  const excluded = new Set((await getExcludedPlayerIdsForVenue(supabase, venueId)).map(String));

  const byPlayer = new Map();
  let phoneOnly = 0;
  for (const e of wanted) {
    const meta = obj(e.metadata);
    const token = meta.push_token ? String(meta.push_token) : '';
    if (!e.player_id && !token) {
      if (e.player_phone || meta.player_phone) phoneOnly += 1;
      byPlayer.set(`entry:${e.id}`, { player_id: `entry:${e.id}`, player_name: e.player_name || 'Player' });
      continue;
    }
    const key = e.player_id ? String(e.player_id) : `entry:${e.id}`;
    const prior = byPlayer.get(key);
    byPlayer.set(key, {
      player_id: key,
      player_name: e.player_name || 'Player',
      // The planner calls a recipient push-eligible when push_token is set; a
      // linked account is one, addressed by its account id.
      push_token: token || prior?.push_token || key,
      token: token || prior?.token || '',
      account_id: e.player_id ? key : '',
      opted_out: Boolean(prior?.opted_out || meta.opted_out || meta.unsubscribed || meta.alerts_off === true || excluded.has(key)),
    });
  }
  const accounts = [...byPlayer.values()].map((r) => r.account_id).filter(Boolean);
  if (accounts.length > 0) {
    const prefs = await readPreferences(supabase, venueId, accounts);
    const type = stageId === 'post_event_48h' ? 'promotion' : 'tournament_starting';
    for (const id of accounts) {
      if (isChannelNotificationOptedOut(prefs.get(id), 'push', type)) byPlayer.get(id).opted_out = true;
    }
  }
  return { recipients: [...byPlayer.values()], phoneOnly };
}

const refuse = (httpStatus, code, message, counts) => ({ ok: false, httpStatus, code, message, counts });

/**
 * Send one stage of one event, once.
 * @returns {Promise<{ ok: true, record } | { ok: false, httpStatus, code, message, counts? }>}
 */
export async function dispatchLifecycleStage(supabase, {
  tournamentId, venueId, stageId, source, actorId = null, nowMs = Date.now(), send = sendPushNotification,
}) {
  if (!LIFECYCLE_CADENCE_TEMPLATES.some((t) => t.id === stageId)) {
    return refuse(400, 'VALIDATION_ERROR', 'Choose A Message To Send');
  }
  const { data: tournament, error } = await supabase
    .from('commander_tournaments')
    .select('id, venue_id, name, status, settings, poker_venues(id, timezone)')
    .eq('id', tournamentId)
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) return refuse(500, 'DB_ERROR', 'Failed To Load The Tournament');
  if (!tournament) return refuse(404, 'NOT_FOUND', 'Tournament Not Found');
  const settings = obj(tournament.settings);
  if (!stageApplies(tournament, stageId)) return refuse(409, 'STAGE_NOT_DUE', 'This Message Does Not Fit The Tournament Right Now');
  if (lifecycleStageSent(settings, stageId)) return refuse(409, 'ALREADY_SENT', 'This Message Was Already Sent');

  let recipients;
  let phoneOnly;
  try {
    ({ recipients, phoneOnly } = await loadRecipients(supabase, { tournamentId, venueId, stageId }));
  } catch (err) {
    console.warn('[tournamentLifecycle] recipients could not be read:', tournamentId, err?.message || err);
    return refuse(500, 'DB_ERROR', 'Failed To Read The Players. Nothing Was Sent');
  }

  const plan = buildTournamentLifecycleCadencePlan({
    tournamentName: tournament.name || 'Tournament',
    stageId,
    localHour: venueLocalHour(new Date(nowMs), tournament.poker_venues?.timezone || settings.timezone),
    quietHoursStart: Number(settings.lifecycle_quiet_hours_start ?? 21),
    quietHoursEnd: Number(settings.lifecycle_quiet_hours_end ?? 8),
    recipients,
  });
  const counts = {
    eligible_count: plan.eligible_count,
    suppressed_count: plan.suppressed_count,
    phone_only_count: phoneOnly,
  };
  if (plan.quiet_hours_active) return refuse(409, 'QUIET_HOURS', 'It Is Quiet Hours In This Room. Nothing Was Sent', counts);
  if (plan.eligible_count === 0) return refuse(409, 'NOBODY_REACHABLE', 'No Player In This Event Can Be Reached In The App', counts);

  // Claim the stage: count the try and hold it, on the row as it is now.
  let refusal = null;
  const claimed = await applyTournamentSettingsPatch(supabase, {
    tournamentId,
    venueId,
    computePatch: (fresh) => {
      refusal = null;
      const attempts = obj(fresh.wave7_lifecycle_attempts);
      const mine = obj(attempts[stageId]);
      if (lifecycleStageSent(fresh, stageId)) refusal = refuse(409, 'ALREADY_SENT', 'This Message Was Already Sent', counts);
      else if (Number(mine.held_until_ms) > nowMs) refusal = refuse(409, 'SEND_IN_PROGRESS', 'This Message Is Being Sent Right Now', counts);
      else if (Number(mine.count) >= LIFECYCLE_MAX_ATTEMPTS) refusal = refuse(409, 'ATTEMPTS_SPENT', `This Message Reached Nobody In ${LIFECYCLE_MAX_ATTEMPTS} Tries And Will Not Be Tried Again`, counts);
      if (refusal) throw new Error(refusal.code);
      return {
        wave7_lifecycle_attempts: {
          ...attempts,
          [stageId]: { count: (Number(mine.count) || 0) + 1, last_attempt_at: new Date(nowMs).toISOString(), held_until_ms: nowMs + CLAIM_MS },
        },
      };
    },
  });
  if (refusal) return refusal;
  if (!claimed.ok) return refuse(claimed.conflict ? 409 : 500, claimed.conflict ? 'TOURNAMENT_CHANGED' : 'DB_ERROR', 'The Tournament Could Not Be Updated. Nothing Was Sent', counts);

  const copy = MESSAGES[stageId](tournament.name || 'Your Tournament');
  const byId = new Map(recipients.map((r) => [r.player_id, r]));
  const results = await runInBatches(plan.recipients, 10, async (planned) => {
    const r = byId.get(planned.player_id);
    try {
      const sent = await send({
        ...(r.token ? { playerIds: [r.token] } : { externalUserIds: [r.account_id] }),
        ...copy,
        url: `/hub/commander/tournament/${tournamentId}/my-status`,
        data: { type: 'tournament_lifecycle_cadence', stage_id: stageId, tournament_id: tournamentId },
      });
      // The push service accepts a message for a player with no device and answers 0 recipients.
      return Boolean(sent?.success) && sent.recipients !== 0;
    } catch (err) {
      console.warn('[tournamentLifecycle] push failed:', tournamentId, stageId, err?.message || err);
      return false;
    }
  });
  const delivered = results.filter(Boolean).length;
  const record = {
    id: `${source}_${stageId}_${nowMs}`,
    source,
    stage_id: stageId,
    stage_label: plan.stage_label,
    recorded_at: new Date(nowMs).toISOString(),
    recorded_by: actorId,
    ...counts,
    delivered_count: delivered,
    failed_count: results.length - delivered,
  };

  const saved = await applyTournamentSettingsPatch(supabase, {
    tournamentId,
    venueId,
    computePatch: (fresh) => {
      const attempts = obj(fresh.wave7_lifecycle_attempts);
      const history = Array.isArray(fresh.wave7_lifecycle_cadence) ? fresh.wave7_lifecycle_cadence : [];
      return {
        wave7_lifecycle_attempts: { ...attempts, [stageId]: { ...obj(attempts[stageId]), held_until_ms: null } },
        ...(delivered > 0 ? { wave7_lifecycle_cadence: [...history, record].slice(-100) } : {}),
      };
    },
  });
  if (delivered === 0) return refuse(502, 'NOBODY_REACHED', 'The Message Did Not Reach Any Player', record);
  if (!saved.ok) {
    console.error('[tournamentLifecycle] a sent stage could not be recorded', { tournamentId, stageId });
    return refuse(500, 'SENT_NOT_RECORDED', `Sent To ${delivered} Player${delivered === 1 ? '' : 's'}, But The Send Could Not Be Recorded`, record);
  }
  return { ok: true, record };
}
