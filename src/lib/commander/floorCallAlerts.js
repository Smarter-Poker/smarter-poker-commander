/**
 * Phone alerts for an urgent floor call nobody has claimed (2026-12-11).
 *
 * An urgent call still `pending` 60 seconds after it was made sends a web push
 * to the room's floor staff who are clocked in (open commander_time_clock row)
 * and registered for phone alerts on Floor Calls. Still unclaimed at 3
 * minutes, it escalates once to the room's managers and owners (on shift or
 * not). Tapping the alert opens /commander/floor-calls?callId=<id>.
 *
 * Never twice: each stage is claimed in the database before anything is sent,
 * with one conditional UPDATE (`urgent_alert_stage < stage`, still pending,
 * still urgent) that returns the row only to the one run that moved it. Two
 * runs at the same moment cannot both send a stage. A claimed stage is not
 * retried when the push service fails (at most once, never a repeat).
 *
 * Quiet when the room is closed (room_open = false) or when the room has
 * switched Urgent Call Phone Alerts off (tc_config.urgent_call_phone_alerts =
 * false; on by default). A call older than 30 minutes is never alerted, so a
 * call left pending for days does not page anyone when this ships.
 *
 * The sweep runs from two places (pages/api/internal/floor-call-alerts.js):
 * the World Hub dispatcher (Open Claw) with a relay ticket, every room; and an
 * open Floor Calls screen in the room, with its staff session, at the moment
 * one of the room's urgent calls becomes due.
 */
import { sendWebPushNotification, isWebPushConfigured, pruneExpiredVenueSettingsSubs } from './webPushSender';
import { FIRST_ALERT_MS, ESCALATION_MS, STALE_AFTER_MS, STAGE_AFTER_MS, dueStages, nextDueMs } from './floorCallAlertTiming';
import { canRoleAccessRoute } from './roleAccess';

export { FIRST_ALERT_MS, ESCALATION_MS, STALE_AFTER_MS, dueStages, nextDueMs };

export const ALERTS_SETTING = 'urgent_call_phone_alerts';
export const RELAY_PURPOSE_FLOOR_CALL_ALERTS = 'commander-floor-call-alerts';
export const ESCALATION_ROLES = Object.freeze(['owner', 'manager', 'admin']);
export const ALERT_TTL_SECONDS = 300;
const MAX_CALLS = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CALL_COLUMNS = 'id, venue_id, table_number, reason, priority, status, created_at, urgent_alert_stage';

export function floorCallUrl(callId) {
  return `/commander/floor-calls?callId=${encodeURIComponent(String(callId))}`;
}

function reasonLabel(reason) {
  return String(reason || 'floor')
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/** The push message for one stage of one call (the service worker shows it). */
export function buildAlertPayload(call, stage) {
  const table = call.table_number;
  const minutes = stage === 2 ? 3 : 1;
  return {
    title: `Table ${table} Urgent Call Unclaimed ${minutes} Min`,
    body: stage === 2
      ? `${reasonLabel(call.reason)} At Table ${table} Is Still Unclaimed. Tap To Open Floor Calls.`
      : `${reasonLabel(call.reason)} At Table ${table}. Tap To Open Floor Calls.`,
    tag: `floor-call-${call.id}`,
    renotify: true,
    requireInteraction: true,
    data: { url: floorCallUrl(call.id), call_id: call.id, venue_id: call.venue_id, stage },
  };
}

function tcConfigOf(settingsRow) {
  const desk = settingsRow?.desk_customization;
  return desk && typeof desk === 'object' && desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
}

export function alertsEnabled(settingsRow) {
  return tcConfigOf(settingsRow)[ALERTS_SETTING] !== false;
}

export function roomClosed(settingsRow) {
  return settingsRow?.room_open === false;
}

/** Floor staff phone registrations that name the staff member (since 2026-12-11). */
export function staffSubscriptions(settingsRow) {
  const subs = tcConfigOf(settingsRow).push_subscriptions;
  return (Array.isArray(subs) ? subs : []).filter(
    (s) => s && s.scope === 'floor_staff' && s.staff_id && typeof s.endpoint === 'string' && s.endpoint,
  );
}

/**
 * Who gets a stage. Stage 1: an active staff member with Floor Calls access
 * and an open clock-in. Stage 2: an active manager, owner or admin (or an
 * active/trialing subscription owner who signed in without a staff row).
 */
export function recipientsFor(stage, subs, { staffById, onShift, activeOwnerIds = new Set() }) {
  const seen = new Set();
  const out = [];
  for (const s of subs) {
    const id = String(s.staff_id);
    const row = staffById.get(id) || null;
    let ok;
    if (stage === 1) {
      ok = Boolean(row?.is_active) && (canRoleAccessRoute(row.role, '/commander/floor-calls') || ESCALATION_ROLES.includes(row.role)) && onShift.has(id);
    } else if (row) {
      ok = Boolean(row.is_active) && ESCALATION_ROLES.includes(row.role);
    } else {
      ok = s.actor_role === 'owner' && activeOwnerIds.has(id);
    }
    if (!ok || seen.has(s.endpoint)) continue;
    seen.add(s.endpoint);
    out.push(s);
  }
  return out;
}

async function loadPeople(sb, venueId, subs) {
  // Filter to valid UUIDs so a malformed staff_id in JSON can never throw 22P02
  // and abort alerts for the entire venue.
  const ids = [...new Set(subs.map((s) => String(s.staff_id)).filter((id) => UUID_RE.test(id)))];
  const staffById = new Map();
  const onShift = new Set();
  const activeOwnerIds = new Set();
  if (!ids.length) return { staffById, onShift, activeOwnerIds };
  const ownerCandidateIds = [...new Set(subs.filter((s) => s.actor_role === 'owner').map((s) => String(s.staff_id)).filter((id) => UUID_RE.test(id)))];
  const [staffRes, clockRes, subRes] = await Promise.all([
    // Include inactive rows so a deactivated owner/staff row is recognized as
    // inactive rather than falling through to the no-staff-row owner fallback.
    sb.from('commander_staff').select('id, role, is_active').eq('venue_id', venueId).in('id', ids),
    sb.from('commander_time_clock').select('staff_id').eq('venue_id', venueId).is('clock_out', null).in('staff_id', ids),
    ownerCandidateIds.length
      ? sb.from('commander_subscriptions').select('owner_id, status').eq('venue_id', venueId).in('owner_id', ownerCandidateIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (staffRes.error) throw staffRes.error;
  if (clockRes.error) throw clockRes.error;
  if (subRes.error) throw subRes.error;
  for (const r of staffRes.data || []) staffById.set(String(r.id), r);
  for (const r of clockRes.data || []) onShift.add(String(r.staff_id));
  for (const r of subRes.data || []) {
    if (r?.owner_id && ['active', 'trialing'].includes(r.status)) activeOwnerIds.add(String(r.owner_id));
  }
  return { staffById, onShift, activeOwnerIds };
}

/** Move the call to `stage` if, and only if, this run is the one that does it. */
async function claimStage(sb, call, stage, now) {
  const cutoff = new Date(now - STAGE_AFTER_MS[stage]).toISOString();
  const { data, error } = await sb
    .from('commander_floor_calls')
    .update({ urgent_alert_stage: stage })
    .eq('id', call.id)
    .eq('venue_id', call.venue_id)
    .eq('status', 'pending')
    .eq('priority', 'urgent')
    .lt('urgent_alert_stage', stage)
    .lte('created_at', cutoff)
    .select(CALL_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * One sweep. `venueId` limits it to one room (a Floor Calls screen); without
 * it every room is checked (the dispatcher). `dry` reports what is due without
 * claiming or sending. Returns a summary; throws only on a failed call query.
 */
export async function runFloorCallAlerts(sb, {
  venueId = null,
  now = Date.now(),
  dry = false,
  env = process.env,
  send = sendWebPushNotification,
} = {}) {
  const summary = { checked: 0, sent: 0, failed: 0, alerts: [], skipped_rooms: {}, next_due_ms: null };
  if (!isWebPushConfigured(env)) return { ...summary, skipped: 'vapid_unconfigured' };

  let q = sb
    .from('commander_floor_calls')
    .select(CALL_COLUMNS)
    .eq('priority', 'urgent')
    .eq('status', 'pending')
    .lt('urgent_alert_stage', 2)
    .gte('created_at', new Date(now - STALE_AFTER_MS).toISOString())
    .order('created_at', { ascending: true })
    .limit(MAX_CALLS);
  if (venueId !== null && venueId !== undefined) q = q.eq('venue_id', venueId);
  const { data: rows, error } = await q;
  if (error) throw error;
  const calls = Array.isArray(rows) ? rows : [];
  summary.checked = calls.length;

  const byVenue = new Map();
  for (const c of calls) {
    const k = String(c.venue_id);
    if (!byVenue.has(k)) byVenue.set(k, []);
    byVenue.get(k).push(c);
  }

  const stillWaiting = [];
  for (const [vKey, venueCalls] of byVenue) {
    const vid = venueCalls[0].venue_id;
    try {
      const { data: settings, error: sErr } = await sb
        .from('commander_venue_settings')
        .select('venue_id, room_open, desk_customization')
        .eq('venue_id', vid)
        .maybeSingle();
      if (sErr) throw sErr;
      if (roomClosed(settings)) { summary.skipped_rooms[vKey] = 'room_closed'; continue; }
      if (!alertsEnabled(settings)) { summary.skipped_rooms[vKey] = 'switched_off'; continue; }

      const due = venueCalls.map((c) => ({ call: c, stages: dueStages(c, now) }));
      if (!due.some((d) => d.stages.length)) { stillWaiting.push(...venueCalls); continue; }

      const subs = staffSubscriptions(settings);
      const people = await loadPeople(sb, vid, subs);
      const expired = new Set();

      for (const { call, stages } of due) {
        let current = call;
        for (const stage of stages) {
          const targets = recipientsFor(stage, subs, people);
          const entry = { call_id: call.id, venue_id: vid, table_number: call.table_number, stage, recipients: targets.length, sent: 0, failed: 0 };
          if (dry) { entry.skipped = 'dry_run'; summary.alerts.push(entry); continue; }
          const claimed = await claimStage(sb, call, stage, now);
          if (!claimed) { entry.skipped = 'already_alerted_or_claimed'; summary.alerts.push(entry); break; }
          current = claimed;
          const payload = buildAlertPayload(call, stage);
          const results = await Promise.allSettled(
            targets.map((t) => send({ endpoint: t.endpoint, keys: t.keys || {} }, payload, { env, ttl: ALERT_TTL_SECONDS, urgency: 'high' })),
          );
          results.forEach((r, i) => {
            if (r.status === 'fulfilled' && r.value?.ok) entry.sent += 1;
            else {
              entry.failed += 1;
              if (r.status === 'fulfilled' && r.value?.expired) expired.add(targets[i].endpoint_hash || targets[i].endpoint);
            }
          });
          if (!targets.length) entry.skipped = 'no_recipients';
          summary.sent += entry.sent;
          summary.failed += entry.failed;
          summary.alerts.push(entry);
        }
        stillWaiting.push(current);
      }
      if (expired.size) await pruneExpiredVenueSettingsSubs(sb, vid, expired);
    } catch (err) {
      summary.skipped_rooms[vKey] = 'error';
      summary.error = String(err?.message || err).slice(0, 200);
    }
  }
  summary.next_due_ms = nextDueMs(stillWaiting, now);
  return summary;
}
