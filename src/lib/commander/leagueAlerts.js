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

/** Which alerts a ranked row earns after this event. Pure. */
export function leagueAlertsFor(row, { cutN, maxPerEvent, eventsRemaining, seasonDues, duesPaid, leagueName }) {
  const out = [];
  if (!row) return out;
  const prev = Number(row.previous_rank) > 0 ? Number(row.previous_rank) : null;
  if (row.clinched) out.push({ type: 'clinched', once: 'season', title: 'Seat Clinched', message: `You Clinched Your Seat In The ${leagueName} Final` });
  else if (cutN && row.rank <= cutN && prev && prev > cutN) out.push({ type: 'entered_cut', once: 'event', title: 'Inside The Cut', message: `You Moved Inside The Top ${cutN} In ${leagueName}` });
  if (cutN && row.rank > cutN && prev && prev <= cutN) out.push({ type: 'dropped_out', once: 'event', title: 'Outside The Cut', message: `You Slipped To #${row.rank} In ${leagueName}. ${row.points_from_cut ?? ''} Pts Back`.trim() });
  else if (cutN && row.rank > cutN && eventsRemaining > 0 && row.points_from_cut !== null && row.points_from_cut !== undefined && row.points_from_cut <= maxPerEvent) {
    out.push({ type: 'near_cut', once: 'event', title: 'One Good Week Away', message: `You Are ${row.points_from_cut} Pts From The Top ${cutN} In ${leagueName}` });
  }
  if (seasonDues > 0 && duesPaid === false) out.push({ type: 'dues_due', once: 'season', title: 'League Dues', message: `Season Dues Of $${seasonDues} For ${leagueName} Are Due At The Cage` });
  return out;
}

export function alertKey(leagueId, playerId, alert, tournamentId) {
  return alert.once === 'season' ? `league:${leagueId}:${alert.type}:${playerId}` : `league:${leagueId}:${alert.type}:${playerId}:${tournamentId}`;
}

export async function sendLeagueAlerts(supabase, league, tournamentId, { push = sendPushNotification, now = new Date() } = {}) {
  const board = await loadLeagueBoard(supabase, league.id, { sync: false, includeIntegrity: false, now });
  if (!board || !board.standings.length || board.config.practice) return { sent: 0 };
  const cfg = board.config;
  const cutN = board.summary.cut_line_rank || null;
  const maxPer = maxPointsPerEvent(cfg, { fieldSize: Math.max(2, ...board.events.map(e => e.players || 0)) });
  const memberByKey = new Map(board.memberships.map(m => [m.player_key, m]));
  const candidates = [];
  for (const row of board.standings) {
    if (!row.player_id) continue;
    const m = memberByKey.get(row.player_key);
    for (const a of leagueAlertsFor(row, {
      cutN, maxPerEvent: maxPer, eventsRemaining: board.summary.events_remaining,
      seasonDues: cfg.season_dues, duesPaid: m ? Boolean(m.dues_paid) : null, leagueName: board.league.name,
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
  let sent = 0;
  for (const c of fresh) {
    const prefs = prefsByPlayer.get(String(c.row.player_id)) || null;
    if (prefs && isChannelNotificationOptedOut(prefs, 'in_app', 'custom')) continue;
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
