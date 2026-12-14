/**
 * Player tournament reminders (2026-12-14, Phase 6).
 *
 * Players who registered online (or at the cage with a linked account) are told:
 *  - start_soon        about 30 minutes before the scheduled start (everyone registered);
 *  - late_reg_closing  about 15 minutes before late registration closes, using the same
 *                      countdown the TV clock shows (only players who registered online
 *                      and have not paid at the cage yet - everyone else is already in).
 *
 * Delivery goes only to the player's own account: app push, a text to their
 * VERIFIED phone, an email to their VERIFIED address, as their notification
 * preferences for the room allow (commander_player_preferences: push and text on
 * unless turned off, email off unless turned on). A player can switch reminders
 * off for one event (entry metadata.alerts_off). Texts go through sendSMS, which
 * refuses numbers that replied STOP.
 *
 * Each reminder is recorded in commander_notifications BEFORE it is sent, so a
 * repeated run never sends it twice. Run every 5 minutes by the World Hub's Open
 * Claw dispatcher through pages/api/internal/tournament-alerts.js.
 */
import { createHash } from 'node:crypto';
import { lateRegistrationFeed } from './clockExtras';
import { parseBlindStructure } from '../parseBlindStructure';
import { isEntryPaid, isUnpaidSelfRegistration } from './checkinCode';
import { SANDBOX_SOURCES } from './tournamentWatch';

export const RELAY_PURPOSE_TOURNAMENT_ALERTS = 'commander-tournament-alerts';
export const START_SOON_MINUTES = 35;
export const LATE_REG_MINUTES = 20;
const LIVE = ['registered', 'alternate', 'seated', 'active'];
const MAX_EVENTS = 100;

export function alertChannelsFromPreferences(prefs) {
  return { push: prefs?.push !== false, sms: prefs?.sms !== false, email: prefs?.email === true };
}

// The existing notification primary key is the atomic claim. A read before an
// insert is only an optimization: two overlapping invocations must contend on
// the same ID before either calls an external provider.
export function tournamentAlertId(tournamentId, playerId, kind) {
  const bytes = createHash('sha256').update(JSON.stringify(['commander-tournament-alert', tournamentId, playerId, kind])).digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Seconds left in the current level, worked out exactly as the clock route does. */
export function levelRemainingSeconds(tournament, nowMs = Date.now()) {
  const rows = parseBlindStructure(tournament?.blind_structure) || [];
  const blind = rows[Math.max(0, Number(tournament?.current_level) || 0)];
  const clock = tournament?.settings?.clock_state;
  if (!blind || !clock?.levelStartedAt) return null;
  const duration = (Number(blind.duration ?? blind.duration_minutes) || 0) * 60000;
  const started = new Date(clock.levelStartedAt).getTime();
  const elapsed = clock.isRunning
    ? nowMs - started - (clock.pausedDuration || 0)
    : clock.pausedAt ? new Date(clock.pausedAt).getTime() - started - (clock.pausedDuration || 0) : 0;
  return Math.max(0, Math.floor((duration - elapsed) / 1000));
}

/** Which reminders are due for an event right now: [{ kind, minutes }]. */
export function dueAlerts(tournament, nowMs = Date.now()) {
  const out = [];
  if (!tournament) return out;
  if (['scheduled', 'registration', 'registering'].includes(tournament.status) && tournament.scheduled_start) {
    const ms = new Date(tournament.scheduled_start).getTime() - nowMs;
    if (ms > 0 && ms <= START_SOON_MINUTES * 60000) out.push({ kind: 'start_soon', minutes: Math.max(1, Math.round(ms / 60000)) });
  }
  if (tournament.late_reg_open !== false && ['running', 'paused', 'final_table'].includes(tournament.status)) {
    const rows = parseBlindStructure(tournament.blind_structure) || [];
    const feed = lateRegistrationFeed({
      tournament, blindStructure: rows, currentLevelIndex: Number(tournament.current_level) || 0,
      remainingSeconds: levelRemainingSeconds(tournament, nowMs), clockState: tournament.settings?.clock_state || null, nowMs,
    });
    if (feed?.open && feed.counting && feed.seconds_left > 0 && feed.seconds_left <= LATE_REG_MINUTES * 60) {
      out.push({ kind: 'late_reg_closing', minutes: Math.max(1, Math.round(feed.seconds_left / 60)) });
    }
  }
  return out;
}

export function alertMessage(kind, { tournamentName, venueName, minutes, paid }) {
  const where = venueName ? ` At ${venueName}` : '';
  if (kind === 'start_soon') {
    return {
      title: 'Tournament Starting Soon',
      body: `${tournamentName}${where} Starts In About ${minutes} Minutes. ${paid ? 'See You At The Table.' : 'Show Your Check-In Code At The Cage To Pay And Get Seated.'}`,
    };
  }
  return {
    title: 'Late Registration Closing',
    body: `Late Registration For ${tournamentName}${where} Closes In About ${minutes} Minutes. Show Your Check-In Code At The Cage To Pay And Get Seated.`,
  };
}

/**
 * Send every due reminder once.
 * @param sb service-role client
 * @param senders { push(opts), sms(phone, body), email(msg) } - injected so tests send nothing
 */
export async function runTournamentAlerts(sb, { senders, nowMs = Date.now() } = {}) {
  const horizon = new Date(nowMs + START_SOON_MINUTES * 60000).toISOString();
  const { data: events, error } = await sb.from('commander_tournaments')
    .select('id, venue_id, name, status, scheduled_start, current_level, blind_structure, late_registration_levels, late_reg_open, settings')
    .is('settings->>test_batch', null)
    .or(`status.in.(running,paused,final_table),and(status.in.(scheduled,registration,registering),scheduled_start.lte.${horizon})`)
    .order('id')
    .limit(MAX_EVENTS);
  if (error) return { ok: false, error: `tournament read failed: ${error.message}`, checked: 0, sent: 0 };

  const summary = { ok: true, checked: 0, due: 0, sent: 0, push: 0, sms: 0, email: 0, failed: 0 };
  const venueIds = [...new Set((events || []).map((t) => t.venue_id).filter((v) => v != null))];
  const venues = new Map();
  if (venueIds.length) {
    const { data: vRows, error: vErr } = await sb.from('poker_venues').select('id, name, source').in('id', venueIds);
    if (vErr) return { ...summary, ok: false, error: `venue read failed: ${vErr.message}` };
    for (const v of vRows || []) venues.set(String(v.id), v);
  }

  // More events than one run reads: say so instead of skipping in silence.
  if ((events || []).length >= MAX_EVENTS) summary.truncated = true;
  for (const t of events || []) {
    const venue = venues.get(String(t.venue_id));
    if (!venue || SANDBOX_SOURCES.includes(venue.source)) continue;
    summary.checked += 1;
    const due = dueAlerts(t, nowMs);
    if (!due.length) continue;

    const { data: entries, error: eErr } = await sb.from('commander_tournament_entries')
      .select('id, player_id, status, payment_method, cashier_staff_id, metadata')
      .eq('tournament_id', t.id)
      .in('status', LIVE)
      .not('player_id', 'is', null);
    if (eErr) { summary.ok = false; summary.error = `entry read failed: ${eErr.message}`; continue; }

    for (const { kind, minutes } of due) {
      const wanted = (entries || []).filter((e) => e.metadata?.alerts_off !== true
        && (kind === 'start_soon' ? true : isUnpaidSelfRegistration(e)));
      if (!wanted.length) continue;
      const players = [...new Set(wanted.map((e) => e.player_id))];
      const { data: already, error: aErr } = await sb.from('commander_notifications')
        .select('player_id')
        .eq('metadata->>tournament_id', String(t.id))
        .eq('metadata->>sub_type', kind)
        .in('player_id', players);
      if (aErr) { summary.ok = false; summary.error = `notification read failed: ${aErr.message}`; continue; }
      const done = new Set((already || []).map((r) => r.player_id));
      const targets = wanted.filter((e) => !done.has(e.player_id));
      if (!targets.length) continue;
      
      const ids = [...new Set(targets.map((e) => e.player_id))];
      const [{ data: prefRows, error: prefErr }, { data: profiles, error: profErr }] = await Promise.all([
        sb.from('commander_player_preferences').select('player_id, notification_preferences').eq('venue_id', t.venue_id).in('player_id', ids),
        sb.from('profiles').select('id, phone, phone_verified, email, email_verified').in('id', ids),
      ]);
      // Without preferences or contact details nobody's choices can be honoured: send
      // nothing for this reminder now (nothing is claimed, so the next run retries).
      if (prefErr || profErr) {
        summary.ok = false;
        summary.error = `contact read failed: ${(prefErr || profErr).message}`;
        continue;
      }
      summary.due += targets.length;
      const prefs = new Map((prefRows || []).map((r) => [r.player_id, r.notification_preferences]));
      const profileOf = new Map((profiles || []).map((p) => [p.id, p]));

      for (const e of targets) {
        const channels = alertChannelsFromPreferences(prefs.get(e.player_id));
        const msg = alertMessage(kind, { tournamentName: t.name || 'Your Tournament', venueName: venue.name, minutes, paid: isEntryPaid(e) });
        // Claim first: the record that stops a second send.
        const { error: claimErr } = await sb.from('commander_notifications').insert({
          id: tournamentAlertId(t.id, e.player_id, kind),
          player_id: e.player_id,
          venue_id: t.venue_id,
          notification_type: kind === 'start_soon' ? 'tournament_starting' : 'custom',
          title: msg.title,
          message: msg.body,
          channel: channels.push ? 'push' : 'in_app',
          status: 'sent',
          sent_at: new Date(nowMs).toISOString(),
          metadata: { tournament_id: String(t.id), tournament_name: t.name || null, sub_type: kind, entry_id: e.id },
        });
        if (claimErr) {
          if (claimErr.code !== '23505') {
            summary.ok = false;
            summary.failed += 1;
            summary.error = `notification claim failed: ${claimErr.message}`;
          }
          continue;
        }
        summary.sent += 1;
        const profile = profileOf.get(e.player_id) || {};
        const url = `/hub/commander/tournament/${t.id}/my-status`;
        const tries = [];
        if (channels.push && senders?.push) tries.push(['push', Promise.resolve().then(() => senders.push({ externalUserIds: [e.player_id], title: msg.title, message: msg.body, url, data: { type: kind, tournament_id: t.id } }))]);
        if (channels.sms && senders?.sms && profile.phone && profile.phone_verified === true) tries.push(['sms', Promise.resolve().then(() => senders.sms(profile.phone, `${msg.body} Reply STOP To Opt Out.`))]);
        if (channels.email && senders?.email && profile.email && profile.email_verified === true) {
          tries.push(['email', Promise.resolve().then(() => senders.email({ to: profile.email, subject: msg.title, html: `<p>${escapeHtml(msg.body)}</p>`, text: msg.body, fromName: venue.name || 'Club Commander' }))]);
        }
        const results = await Promise.allSettled(tries.map(([, p]) => p));
        results.forEach((r, i) => {
          const ok = r.status === 'fulfilled' && r.value && (r.value.ok === true || r.value.success === true || r.value.id);
          if (ok) summary[tries[i][0]] += 1;
          else summary.failed += 1;
        });
      }
    }
  }
  return summary;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
