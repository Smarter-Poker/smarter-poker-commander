/**
 * League alerts to players (2026-12-13, leagues phase 4).
 *
 * After a finished tournament changes a league, players with an app account
 * hear about the moments that matter: clinched a Final seat, moved inside the
 * cut, dropped out of it, within one good week of it, and season dues still
 * owed. Each alert is an in-app notification (and a push where the player
 * allows push); each is sent once per player per event (once per season for
 * clinched and dues). A failure here never fails the tournament.
 */
import { leagueHomeVenue } from './leagueOps';
import { loadLeagueBoard, maxPointsPerEvent } from './leagueBoard';
import { readAllPages } from './pagedRead';
import { sendPushNotification } from './pushNotifications';
import { loadEffectivePlayerNotificationPrefs, isPushNotificationAllowed, isChannelNotificationOptedOut } from './playerNotificationPrefs';
import { getExcludedPlayerIdsForVenue } from './selfExclusionGuard';
import { isInQuietHours, normalizeExcludedIdsSet } from './leaguePhase7';
import { fetchVenueBusinessContext } from './venueTimeZone';

async function loadLeagueNotificationPrefsMap(supabase, leagueId, venueId, now) {
  const prefMap = new Map();
  let venueNowMinutes = 12 * 60;
  try {
    const [{ rows }, { timeZone }] = await Promise.all([
      readAllPages(
        () => supabase
          .from('commander_league_notification_prefs')
          .select('user_id, reminders_enabled, cutline_alerts_enabled, dispute_updates_enabled, quiet_hours_start, quiet_hours_end')
          .eq('league_id', leagueId),
        { maxRows: 5000 }
      ),
      venueId ? fetchVenueBusinessContext(supabase, venueId) : Promise.resolve({ timeZone: 'America/Chicago' }),
    ]);
    for (const r of rows || []) {
      if (r?.user_id) prefMap.set(String(r.user_id), r);
    }
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'America/Chicago',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now || new Date());
    const hh = Number(parts.find((p) => p.type === 'hour')?.value || 12);
    const mm = Number(parts.find((p) => p.type === 'minute')?.value || 0);
    venueNowMinutes = (hh % 24) * 60 + mm;
  } catch (err) {
    console.warn('[leagueAlerts] league notification prefs lookup warning:', err?.message || err);
  }
  return { prefMap, venueNowMinutes };
}

/** Which alerts a ranked row earns after this event. Pure. */
export function leagueAlertsFor(row, { cutN, maxPerEvent, eventsRemaining, seasonDues, duesPaid, leagueName, playedThisEvent = false, eventPoints = null }) {
  const out = [];
  if (!row) return out;
  const prev = Number(row.previous_rank) > 0 ? Number(row.previous_rank) : null;
  if (row.clinched) out.push({ type: 'clinched', once: 'season', title: 'Seat Clinched', message: `You Clinched Your Seat In The ${leagueName} Final` });
  else if (cutN && row.rank <= cutN && prev && prev > cutN) out.push({ type: 'entered_cut', once: 'event', title: 'Inside The Cut', message: `You Moved Inside The Top ${cutN} In ${leagueName}` });
  if (cutN && row.rank > cutN && prev && prev <= cutN) out.push({ type: 'dropped_out', once: 'event', title: 'Outside The Cut', message: `You Slipped To #${row.rank} In ${leagueName}. ${row.points_from_cut ?? ''} Pts Back`.trim() });
  else if (cutN && row.rank > cutN && eventsRemaining > 0 && row.points_from_cut !== null && row.points_from_cut !== undefined && row.points_from_cut <= maxPerEvent) {
    out.push({ type: 'near_cut', once: 'event', title: 'One Good Week Away', message: `You Are ${row.points_from_cut} Pts From The Top ${cutN} In ${leagueName}` });
  }
  if (playedThisEvent && !out.some(a => a.type === 'clinched' || a.type === 'entered_cut' || a.type === 'dropped_out')) {
    const earnedLabel = Number(eventPoints) > 0 ? `+${Number(eventPoints)} Pts · ` : '';
    out.push({
      type: 'event_recap',
      once: 'event',
      title: `${leagueName} Standings Updated`,
      message: `${earnedLabel}Now Ranked #${row.rank} (${row.points} Pts)${cutN && row.points_from_cut ? ` · ${row.points_from_cut} Pts From Top ${cutN}` : ''}`,
    });
  }
  if (seasonDues > 0 && duesPaid === false) out.push({ type: 'dues_due', once: 'season', title: 'League Dues', message: `Season Dues Of $${seasonDues} For ${leagueName} Are Due At The Cage` });
  return out;
}

export function alertKey(leagueId, playerId, alert, tournamentId) {
  return alert.once === 'season' ? `league:${leagueId}:${alert.type}:${playerId}` : `league:${leagueId}:${alert.type}:${playerId}:${tournamentId}`;
}

export async function sendLeagueAlerts(supabase, league, tournamentId, { push = sendPushNotification, now = new Date() } = {}) {
  const board = await loadLeagueBoard(supabase, league.id, { sync: false, includeIntegrity: false, now });
  // Fail closed when self-exclusion check failed: never send alerts if RG exclusion status is unknown.
  if (!board || !board.standings.length || board.config.practice || board.summary.exclusion_check_failed) return { sent: 0 };
  const cfg = board.config;
  const cutN = board.summary.cut_line_rank || null;
  const maxPer = maxPointsPerEvent(cfg, { fieldSize: Math.max(2, ...board.events.map(e => e.players || 0)) });
  const memberByKey = new Map(board.memberships.map(m => [m.player_key, m]));
  const eventPtsByKey = new Map(
    (board.event_rows || [])
      .filter(r => String(r.tournament_id) === String(tournamentId))
      .map(r => [r.player_key, Number(r.points) || 0])
  );
  const candidates = [];
  for (const row of board.standings) {
    if (!row.player_id) continue;
    const m = memberByKey.get(row.player_key);
    const playedThisEvent = eventPtsByKey.has(row.player_key);
    for (const a of leagueAlertsFor(row, {
      cutN, maxPerEvent: maxPer, eventsRemaining: board.summary.events_remaining,
      seasonDues: cfg.season_dues, duesPaid: m ? Boolean(m.dues_paid) : null, leagueName: board.league.name,
      playedThisEvent, eventPoints: eventPtsByKey.get(row.player_key) ?? null,
    })) candidates.push({ row, a, key: alertKey(league.id, row.player_id, a, tournamentId) });
  }
  if (!candidates.length) return { sent: 0 };
  // Already-sent alerts are looked up for THIS league and THESE players only,
  // with no time window and no row cap that a busy room could outgrow: a
  // season-once alert (clinched, dues) must stay once.
  const seen = new Set();
  const playerIds = [...new Set(candidates.map(c => c.row.player_id))];
  for (let i = 0; i < playerIds.length; i += 200) {
    const { rows: prior } = await readAllPages(() => supabase.from('commander_notifications')
      .select('id, metadata')
      .in('player_id', playerIds.slice(i, i + 200))
      .eq('notification_type', 'custom')
      .eq('metadata->>league_id', String(league.id)), { maxRows: 200000 });
    for (const p of prior) if (p.metadata?.alert_key) seen.add(p.metadata.alert_key);
  }
  const fresh = candidates.filter(c => !seen.has(c.key));
  const venueId = leagueHomeVenue(board.league);
  let prefsByPlayer = new Map();
  try {
    prefsByPlayer = await loadEffectivePlayerNotificationPrefs(supabase, venueId, [...new Set(fresh.map(c => c.row.player_id))]);
  } catch (err) {
    console.warn('[leagueAlerts] notification preferences unavailable, sending in-app only', err?.message || err);
  }
  const { prefMap: leaguePrefMap, venueNowMinutes } = await loadLeagueNotificationPrefsMap(supabase, league.id, venueId, now);
  let sent = 0;
  for (const c of fresh) {
    const prefs = prefsByPlayer.get(String(c.row.player_id)) || null;
    if (prefs && isChannelNotificationOptedOut(prefs, 'in_app', 'custom')) continue;
    const lgPref = leaguePrefMap.get(String(c.row.player_id)) || null;
    if (lgPref) {
      const isCutline = c.a.type === 'clinched' || c.a.type === 'entered_cut' || c.a.type === 'dropped_out' || c.a.type === 'near_cut';
      if (isCutline && lgPref.cutline_alerts_enabled === false) continue;
      if (!isCutline && lgPref.reminders_enabled === false) continue;
      if (isInQuietHours(venueNowMinutes, lgPref.quiet_hours_start, lgPref.quiet_hours_end)) continue;
    }
    const { error } = await supabase.from('commander_notifications').insert({
      venue_id: venueId,
      player_id: c.row.player_id,
      notification_type: 'custom',
      channel: 'in_app',
      status: 'sent',
      title: c.a.title,
      message: c.a.message,
      sent_at: now.toISOString(),
      metadata: { alert_key: c.key, league_id: league.id, tournament_id: tournamentId, alert_type: c.a.type, url: `/hub/commander/leagues/${league.id}` },
    });
    if (error) throw error;
    sent += 1;
    if (prefsByPlayer.size && (!prefs || isPushNotificationAllowed(prefs))) {
      try {
        await push({ externalUserIds: [c.row.player_id], title: c.a.title, message: c.a.message, url: `https://smarter.poker/hub/commander/leagues/${league.id}`, data: { league_id: league.id, type: c.a.type } });
      } catch (err) {
        console.warn('[leagueAlerts] push failed', err?.message || err);
      }
    }
  }
  return { sent };
}

/**
 * Send 24-hour pre-event "League Night Tomorrow" reminders to active league
 * players with app accounts. Strictly fails closed on self-exclusion errors and
 * excludes self-excluded/banned patrons.
 */
export async function sendLeagueNightReminders(supabase, league, upcomingTournament, { push = sendPushNotification, now = new Date() } = {}) {
  if (!league || !upcomingTournament?.id) return { sent: 0 };
  const board = await loadLeagueBoard(supabase, league.id, { sync: false, includeIntegrity: false, now });
  if (!board || !board.standings.length || board.config.practice || board.summary.exclusion_check_failed) return { sent: 0 };
  const venueId = leagueHomeVenue(board.league);
  let excludedSet = new Set();
  try {
    excludedSet = normalizeExcludedIdsSet(await getExcludedPlayerIdsForVenue(supabase, venueId));
  } catch {
    return { sent: 0 };
  }

  const players = board.standings.filter(r => r.player_id && !excludedSet.has(String(r.player_id)) && !excludedSet.has(`p:${r.player_id}`));
  if (!players.length) return { sent: 0 };

  const playerIds = [...new Set(players.map(p => p.player_id))];
  const seen = new Set();
  for (let i = 0; i < playerIds.length; i += 200) {
    const { rows: prior } = await readAllPages(() => supabase.from('commander_notifications')
      .select('id, metadata')
      .in('player_id', playerIds.slice(i, i + 200))
      .eq('notification_type', 'custom')
      .eq('metadata->>league_id', String(league.id)), { maxRows: 50000 });
    for (const p of prior) if (p.metadata?.alert_key) seen.add(p.metadata.alert_key);
  }

  let prefsByPlayer = new Map();
  try {
    prefsByPlayer = await loadEffectivePlayerNotificationPrefs(supabase, venueId, playerIds);
  } catch { /* fall back to in-app only */ }
  const { prefMap: leaguePrefMap, venueNowMinutes } = await loadLeagueNotificationPrefsMap(supabase, league.id, venueId, now);

  let sent = 0;
  for (const p of players) {
    const key = `league:${league.id}:reminder:${p.player_id}:${upcomingTournament.id}`;
    if (seen.has(key)) continue;
    const prefs = prefsByPlayer.get(String(p.player_id)) || null;
    if (prefs && isChannelNotificationOptedOut(prefs, 'in_app', 'custom')) continue;
    const lgPref = leaguePrefMap.get(String(p.player_id)) || null;
    if (lgPref) {
      if (lgPref.reminders_enabled === false) continue;
      if (isInQuietHours(venueNowMinutes, lgPref.quiet_hours_start, lgPref.quiet_hours_end)) continue;
    }
    const title = `League Night Reminder: ${board.league.name}`;
    const message = `${upcomingTournament.name || 'Next League Event'} Runs Soon. You Are Currently Ranked #${p.rank} (${p.points} Pts).`;
    const { error } = await supabase.from('commander_notifications').insert({
      venue_id: venueId,
      player_id: p.player_id,
      notification_type: 'custom',
      channel: 'in_app',
      status: 'sent',
      title,
      message,
      sent_at: now.toISOString(),
      metadata: { alert_key: key, league_id: league.id, tournament_id: upcomingTournament.id, alert_type: 'league_night_reminder', url: `/hub/commander/leagues/${league.id}` },
    });
    if (error) throw error;
    sent += 1;
    if (prefsByPlayer.size && (!prefs || isPushNotificationAllowed(prefs))) {
      try {
        await push({ externalUserIds: [p.player_id], title, message, url: `https://smarter.poker/hub/commander/leagues/${league.id}`, data: { league_id: league.id, type: 'league_night_reminder' } });
      } catch { /* non-blocking */ }
    }
  }
  return { sent };
}
