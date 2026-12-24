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
import { isForgottenShift } from './staffShift';
import { sendWebPushNotification, isWebPushConfigured, pruneExpiredVenueSettingsSubs } from './webPushSender';
import { FIRST_ALERT_MS, ESCALATION_MS, STALE_AFTER_MS, STAGE_AFTER_MS, dueStages, nextDueMs } from './floorCallAlertTiming';
import { canRoleAccessRoute } from './roleAccess';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { zonedParts } from './businessDate';
import { sendSMS, isTwilioConfigured } from './twilio';
import { checkSmsDestination, globalSendAllowed } from './smsSendGuard';
import { isSmsNumberSuppressed, smsStatusCallbackUrl } from './smsSafety';

export { FIRST_ALERT_MS, ESCALATION_MS, STALE_AFTER_MS, dueStages, nextDueMs };

export const ALERTS_SETTING = 'urgent_call_phone_alerts';
export const RELAY_PURPOSE_FLOOR_CALL_ALERTS = 'commander-floor-call-alerts';
export const ESCALATION_ROLES = Object.freeze(['owner', 'manager', 'admin']);
export const MANAGER_DELEGATION_ROLES = Object.freeze(['manager', 'admin']);
export const ALERT_TTL_SECONDS = 300;
const MAX_CALLS = 200;
const MAX_STAFF = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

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

/** Concise Title Case SMS body for a Stage-2 escalation fallback. */
export function buildSmsAlertMessage(call) {
  const table = call?.table_number ?? '?';
  const label = reasonLabel(call?.reason);
  return `Urgent Floor Call: Table ${table} Unclaimed For 3 Min (${label})`;
}

function tcConfigOf(settingsRow) {
  const desk = settingsRow?.desk_customization;
  return desk && typeof desk === 'object' && desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
}

/**
 * Per-venue floor alert routing config from
 * `commander_venue_settings.desk_customization.floor_alerts` (with tc_config fallback).
 */
export function floorAlertsConfig(settingsRow) {
  const desk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
    ? settingsRow.desk_customization
    : {};
  const fa = desk.floor_alerts && typeof desk.floor_alerts === 'object' && !Array.isArray(desk.floor_alerts)
    ? desk.floor_alerts
    : {};
  const tc = tcConfigOf(settingsRow);
  const rawQuiet = fa.staff_quiet_hours && typeof fa.staff_quiet_hours === 'object' && !Array.isArray(fa.staff_quiet_hours)
    ? fa.staff_quiet_hours
    : (tc.staff_quiet_hours && typeof tc.staff_quiet_hours === 'object' && !Array.isArray(tc.staff_quiet_hours) ? tc.staff_quiet_hours : {});
  return {
    sms_fallback_enabled: fa.sms_fallback_enabled === true
      || (fa.sms_fallback_enabled === undefined && tc.urgent_call_sms_fallback === true),
    owner_delegation_enabled: fa.owner_delegation_enabled !== undefined
      ? fa.owner_delegation_enabled !== false
      : tc.urgent_call_owner_delegation !== false,
    staff_quiet_hours: rawQuiet,
  };
}

export function alertsEnabled(settingsRow) {
  return tcConfigOf(settingsRow)[ALERTS_SETTING] !== false;
}

export function roomClosed(settingsRow) {
  return settingsRow?.room_open === false;
}

/** True when a staff member has muted this venue or is inside their local quiet window. */
export function isWithinQuietHours(rule, now = Date.now(), timeZone = 'America/Chicago') {
  if (!rule || typeof rule !== 'object') return false;
  if (rule.muted_venue === true) return true;
  if (rule.enabled !== true) return false;
  const sm = HH_MM_RE.exec(String(rule.start || '').trim());
  const em = HH_MM_RE.exec(String(rule.end || '').trim());
  if (!sm || !em) return false;
  const startMin = Number(sm[1]) * 60 + Number(sm[2]);
  const endMin = Number(em[1]) * 60 + Number(em[2]);
  if (startMin === endMin) return false;
  const parts = zonedParts(now, timeZone);
  if (!parts) return false;
  const nowMin = parts.hour * 60 + parts.minute;
  return startMin < endMin
    ? (nowMin >= startMin && nowMin < endMin)
    : (nowMin >= startMin || nowMin < endMin);
}

export function isStaffQuiet(staffId, config, { now = Date.now(), timeZone = 'America/Chicago' } = {}) {
  const map = config?.staff_quiet_hours;
  if (!map || typeof map !== 'object') return false;
  const rule = map[String(staffId)];
  return isWithinQuietHours(rule, now, timeZone);
}

function hasScheduledQuietWindow(config) {
  const map = config?.staff_quiet_hours;
  if (!map || typeof map !== 'object') return false;
  return Object.values(map).some((r) => r && typeof r === 'object' && r.enabled === true && r.muted_venue !== true);
}

/** Normalize a staff phone number to E.164 (returns null if unusable). */
export function normalizeStaffPhoneE164(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length >= 10 && digits.length <= 15) return `+${digits}`;
  return null;
}

export function isTwilioSmsConfigured(env = process.env) {
  return isTwilioConfigured(env);
}

/** Floor staff phone registrations that name the staff member (since 2026-12-11). */
export function staffSubscriptions(settingsRow) {
  const subs = tcConfigOf(settingsRow).push_subscriptions;
  return (Array.isArray(subs) ? subs : []).filter(
    (s) => s && s.scope === 'floor_staff' && s.staff_id && typeof s.endpoint === 'string' && s.endpoint,
  );
}

function roleForSub(sub, staffById, activeOwnerIds) {
  const id = String(sub.staff_id);
  const row = staffById.get(id) || null;
  if (row) {
    return row.is_active ? String(row.role || '').toLowerCase() : null;
  }
  if (sub.actor_role === 'owner' && activeOwnerIds.has(id)) return 'owner';
  return null;
}

/**
 * Who gets a stage. Stage 1: an active staff member with Floor Calls access
 * and an open clock-in. Stage 2: an active manager, owner or admin (or an
 * active/trialing subscription owner who signed in without a staff row).
 * Respects per-staff quiet hours / venue mute when `options.config` is supplied.
 */
export function recipientsFor(stage, subs, { staffById, onShift, activeOwnerIds = new Set() }, options = {}) {
  const { config = null, now = Date.now(), timeZone = 'America/Chicago', excludeOffShiftOwners = false } = options || {};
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
    if (config && isStaffQuiet(id, config, { now, timeZone })) continue;
    if (stage === 2 && excludeOffShiftOwners) {
      const role = roleForSub(s, staffById, activeOwnerIds);
      if (role === 'owner' && !onShift.has(id)) continue;
    }
    seen.add(s.endpoint);
    out.push(s);
  }
  return out;
}

function partitionStage2PushTargets(subs, people, { config, now, timeZone }) {
  const allEligible = recipientsFor(2, subs, people);
  const quietIds = new Set();
  const managerTargets = [];
  const onShiftManagerTargets = [];
  const onShiftOwnerTargets = [];
  const offShiftOwnerTargets = [];
  for (const s of allEligible) {
    const id = String(s.staff_id);
    if (isStaffQuiet(id, config, { now, timeZone })) {
      quietIds.add(id);
      continue;
    }
    const role = roleForSub(s, people.staffById, people.activeOwnerIds);
    const clockedIn = people.onShift.has(id);
    if (role === 'owner') {
      if (clockedIn) onShiftOwnerTargets.push(s);
      else offShiftOwnerTargets.push(s);
    } else {
      managerTargets.push(s);
      if (clockedIn) onShiftManagerTargets.push(s);
    }
  }
  return { managerTargets, onShiftManagerTargets, onShiftOwnerTargets, offShiftOwnerTargets, quietIds };
}

function partitionStage2SmsTargets(people, { config, now, timeZone }) {
  const quietIds = new Set();
  const seenPhones = new Set();
  const onShiftManagers = [];
  const offShiftManagers = [];
  const onShiftOwners = [];
  const offShiftOwners = [];

  for (const row of people.escalationStaff || []) {
    if (!row || !row.is_active) continue;
    const role = String(row.role || '').toLowerCase();
    if (!ESCALATION_ROLES.includes(role)) continue;
    const id = String(row.id);
    const e164 = normalizeStaffPhoneE164(row.phone);
    if (!e164) continue;
    if (isStaffQuiet(id, config, { now, timeZone })) {
      quietIds.add(id);
      continue;
    }
    if (seenPhones.has(e164)) continue;
    seenPhones.add(e164);
    const item = { staff_id: id, role, phone: e164, display_name: row.display_name || role };
    const clockedIn = people.onShift.has(id);
    if (MANAGER_DELEGATION_ROLES.includes(role)) {
      if (clockedIn) onShiftManagers.push(item);
      else offShiftManagers.push(item);
    } else if (role === 'owner') {
      if (clockedIn) onShiftOwners.push(item);
      else offShiftOwners.push(item);
    }
  }
  return { onShiftManagers, offShiftManagers, onShiftOwners, offShiftOwners, quietIds };
}

export async function loadPeople(sb, venueId, subs, { loadEscalationRoster = false, loadSmsQuota = false } = {}) {
  // Filter to valid UUIDs so a malformed staff_id in JSON can never throw 22P02
  // and abort alerts for the entire venue.
  const subIds = [...new Set(subs.map((s) => String(s.staff_id)).filter((id) => UUID_RE.test(id)))];
  const staffById = new Map();
  const onShift = new Set();
  const activeOwnerIds = new Set();
  const escalationStaff = [];
  let smsQuota = null;

  const ownerCandidateIds = [...new Set(subs.filter((s) => s.actor_role === 'owner').map((s) => String(s.staff_id)).filter((id) => UUID_RE.test(id)))];
  const needSubQuery = ownerCandidateIds.length > 0 || loadSmsQuota;

  const [staffRes, escRes, subRes] = await Promise.all([
    subIds.length
      // Include inactive rows so a deactivated owner/staff row is recognized as
      // inactive rather than falling through to the no-staff-row owner fallback.
      ? sb.from('commander_staff').select('id, role, is_active, phone, display_name').eq('venue_id', venueId).in('id', subIds).limit(MAX_STAFF)
      : Promise.resolve({ data: [], error: null }),
    loadEscalationRoster
      ? sb.from('commander_staff').select('id, role, is_active, phone, display_name').eq('venue_id', venueId).in('role', ESCALATION_ROLES).limit(MAX_STAFF)
      : Promise.resolve({ data: [], error: null }),
    needSubQuery
      ? sb.from('commander_subscriptions').select('id, owner_id, status, max_sms_per_month, sms_used_this_month').eq('venue_id', venueId).limit(50)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (staffRes.error) throw staffRes.error;
  if (escRes.error) throw escRes.error;
  if (subRes.error) throw subRes.error;

  for (const r of staffRes.data || []) staffById.set(String(r.id), r);
  for (const r of escRes.data || []) {
    const id = String(r.id);
    if (!staffById.has(id)) staffById.set(id, r);
    if (r.is_active && ESCALATION_ROLES.includes(String(r.role || '').toLowerCase())) {
      escalationStaff.push(r);
    }
  }
  // If escalation roster wasn't loaded separately, seed escalationStaff from staffById
  if (!loadEscalationRoster) {
    for (const r of staffById.values()) {
      if (r.is_active && ESCALATION_ROLES.includes(String(r.role || '').toLowerCase())) {
        escalationStaff.push(r);
      }
    }
  }

  for (const r of subRes.data || []) {
    if (r?.owner_id && ['active', 'trialing'].includes(r.status)) {
      activeOwnerIds.add(String(r.owner_id));
    }
    if (loadSmsQuota && ['active', 'trialing'].includes(r?.status) && Number(r.max_sms_per_month) > 0) {
      smsQuota = {
        subId: r.id || null,
        venueId,
        limit: Number(r.max_sms_per_month),
        used: Number(r.sms_used_this_month) || 0,
      };
    }
  }

  const allStaffIds = [...new Set([...subIds, ...escalationStaff.map((r) => String(r.id)).filter((id) => UUID_RE.test(id))])];
  if (allStaffIds.length) {
    const { data: clockData, error: clockErr } = await sb
      .from('commander_time_clock')
      .select('staff_id, clock_in')
      .eq('venue_id', venueId)
      .is('clock_out', null)
      .in('staff_id', allStaffIds)
      .limit(MAX_STAFF);
    if (clockErr) throw clockErr;
    // Someone who forgot to clock out days ago is not here to answer.
    for (const r of clockData || []) if (!isForgottenShift(r)) onShift.add(String(r.staff_id));
  }

  return { staffById, onShift, activeOwnerIds, escalationStaff, smsQuota };
}

/**
 * Send Stage-2 SMS fallback to eligible escalation staff while preserving every
 * SMS pumping, carrier-suppression, and quota safeguard.
 */
async function deliverStage2SmsFallback(sb, call, candidates, {
  env,
  sendSms,
  customSmsSender,
  smsQuota,
  alreadySentPhones = new Set(),
}) {
  const outcome = { sent: 0, failed: 0, skipped_reason: null };
  const remaining = candidates.filter((c) => c && c.phone && !alreadySentPhones.has(c.phone));
  if (!remaining.length) {
    outcome.skipped_reason = 'no_phone_numbers';
    return outcome;
  }

  if (!customSmsSender && !isTwilioSmsConfigured(env)) {
    outcome.skipped_reason = 'twilio_unconfigured';
    return outcome;
  }

  const body = buildSmsAlertMessage(call);
  const statusCallback = smsStatusCallbackUrl(env);

  for (const target of remaining) {
    if (smsQuota && smsQuota.limit > 0 && smsQuota.used >= smsQuota.limit) {
      outcome.skipped_reason = 'quota_exceeded';
      break;
    }

    const destCheck = checkSmsDestination(target.phone);
    if (!destCheck.ok) {
      outcome.failed += 1;
      outcome.skipped_reason = outcome.skipped_reason || `invalid_destination_${destCheck.reason}`;
      continue;
    }

    const suppressed = await isSmsNumberSuppressed(sb, target.phone);
    if (suppressed) {
      outcome.failed += 1;
      outcome.skipped_reason = outcome.skipped_reason || 'suppressed';
      continue;
    }

    const globalGuard = await globalSendAllowed(sb);
    if (globalGuard !== 'ok') {
      outcome.skipped_reason = globalGuard === 'limited' ? 'rate_limited' : 'guard_unavailable';
      break;
    }

    alreadySentPhones.add(target.phone);
    try {
      const result = await sendSms(target.phone, body, {
        sb,
        env,
        statusCallback,
      });
      if (result?.success || result?.ok) {
        outcome.sent += 1;
        if (smsQuota) {
          smsQuota.used += 1;
          if (smsQuota.subId && sb && typeof sb.from === 'function') {
            try {
              const { error: quotaErr } = await sb
                .from('commander_subscriptions')
                .update({ sms_used_this_month: smsQuota.used })
                .eq('id', smsQuota.subId)
                .eq('venue_id', smsQuota.venueId ?? call.venue_id);
              if (quotaErr) {
                console.warn('[floor-call-alerts] SMS quota persist warning:', quotaErr.message || quotaErr);
              }
            } catch (quotaEx) {
              console.warn('[floor-call-alerts] SMS quota persist warning:', quotaEx?.message || quotaEx);
            }
          }
        }
      } else {
        outcome.failed += 1;
        if (result?.reason && !outcome.skipped_reason) {
          outcome.skipped_reason = String(result.reason).slice(0, 80);
        }
      }
    } catch (err) {
      outcome.failed += 1;
      outcome.skipped_reason = outcome.skipped_reason || String(err?.message || 'sms_error').slice(0, 80);
    }
  }

  return outcome;
}

export async function deliverPushBatch(targets, payload, { send, env, expired }) {
  if (!targets.length) return { sent: 0, failed: 0, sentStaffIds: new Set() };
  const results = await Promise.allSettled(
    targets.map((t) => send({ endpoint: t.endpoint, keys: t.keys || {} }, payload, { env, ttl: ALERT_TTL_SECONDS, urgency: 'high' })),
  );
  let sent = 0;
  let failed = 0;
  const sentStaffIds = new Set();
  results.forEach((r, i) => {
    if (r.status === 'fulfilled' && r.value?.ok) {
      sent += 1;
      sentStaffIds.add(String(targets[i].staff_id));
    } else {
      failed += 1;
      if (r.status === 'fulfilled' && r.value?.expired) expired.add(targets[i].endpoint_hash || targets[i].endpoint);
    }
  });
  return { sent, failed, sentStaffIds };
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
  sendSms = null,
  timeZone = null,
} = {}) {
  const summary = {
    checked: 0,
    sent: 0,
    failed: 0,
    sms_sent: 0,
    sms_failed: 0,
    skipped_quiet: 0,
    alerts: [],
    skipped_rooms: {},
    next_due_ms: null,
  };
  const webPushReady = isWebPushConfigured(env);
  const customSmsSender = typeof sendSms === 'function';
  const smsImpl = customSmsSender ? sendSms : sendSMS;
  const smsReady = customSmsSender || isTwilioSmsConfigured(env);

  if (!webPushReady && !smsReady) return { ...summary, skipped: 'vapid_unconfigured' };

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

      const config = floorAlertsConfig(settings);
      if (!webPushReady && !config.sms_fallback_enabled) {
        summary.skipped_rooms[vKey] = 'vapid_unconfigured';
        continue;
      }

      const due = venueCalls.map((c) => ({ call: c, stages: dueStages(c, now) }));
      if (!due.some((d) => d.stages.length)) { stillWaiting.push(...venueCalls); continue; }

      const hasStage2Due = due.some((d) => d.stages.includes(2));
      const venueTz = timeZone || (hasScheduledQuietWindow(config) ? (await fetchVenueBusinessContext(sb, vid)).timeZone : 'America/Chicago');
      const subs = staffSubscriptions(settings);
      const people = await loadPeople(sb, vid, subs, {
        loadEscalationRoster: hasStage2Due,
        loadSmsQuota: hasStage2Due && config.sms_fallback_enabled,
      });
      const expired = new Set();

      for (const { call, stages } of due) {
        let current = call;
        for (const stage of stages) {
          if (stage === 1 && !webPushReady) {
            summary.alerts.push({
              call_id: call.id, venue_id: vid, table_number: call.table_number, stage,
              recipients: 0, sent: 0, failed: 0, sms_sent: 0, sms_failed: 0, skipped_quiet: 0,
              skipped: 'vapid_unconfigured',
            });
            continue;
          }

          if (stage === 1) {
            const allStage1 = recipientsFor(1, subs, people);
            const targets = [];
            const quietIds = new Set();
            for (const s of allStage1) {
              if (isStaffQuiet(s.staff_id, config, { now, timeZone: venueTz })) quietIds.add(String(s.staff_id));
              else targets.push(s);
            }
            const entry = {
              call_id: call.id, venue_id: vid, table_number: call.table_number, stage,
              recipients: targets.length, sent: 0, failed: 0, sms_sent: 0, sms_failed: 0,
              skipped_quiet: quietIds.size,
            };
            summary.skipped_quiet += quietIds.size;
            if (dry) { entry.skipped = 'dry_run'; summary.alerts.push(entry); continue; }
            const claimed = await claimStage(sb, call, stage, now);
            if (!claimed) { entry.skipped = 'already_alerted_or_claimed'; summary.alerts.push(entry); break; }
            current = claimed;
            const payload = buildAlertPayload(call, stage);
            const pushRes = await deliverPushBatch(targets, payload, { send, env, expired });
            entry.sent = pushRes.sent;
            entry.failed = pushRes.failed;
            if (!targets.length) entry.skipped = quietIds.size > 0 ? 'quiet_hours' : 'no_recipients';
            summary.sent += entry.sent;
            summary.failed += entry.failed;
            summary.alerts.push(entry);
            continue;
          }

          // Stage 2 (3-min escalation): owner delegation + quiet hours + SMS fallback
          const pushParts = partitionStage2PushTargets(subs, people, { config, now, timeZone: venueTz });
          const smsParts = partitionStage2SmsTargets(people, { config, now, timeZone: venueTz });
          const quietIds = new Set([...pushParts.quietIds, ...smsParts.quietIds]);

          const hasReachableClockedInManager = config.owner_delegation_enabled && (
            (webPushReady && pushParts.onShiftManagerTargets.length > 0)
            || (config.sms_fallback_enabled && smsParts.onShiftManagers.length > 0)
          );

          const initialPushTargets = hasReachableClockedInManager
            ? [...pushParts.managerTargets, ...pushParts.onShiftOwnerTargets]
            : [...pushParts.managerTargets, ...pushParts.onShiftOwnerTargets, ...pushParts.offShiftOwnerTargets];

          const entry = {
            call_id: call.id, venue_id: vid, table_number: call.table_number, stage,
            recipients: webPushReady ? initialPushTargets.length : 0,
            sent: 0, failed: 0, sms_sent: 0, sms_failed: 0,
            skipped_quiet: quietIds.size,
          };
          summary.skipped_quiet += quietIds.size;

          if (dry) {
            entry.skipped = 'dry_run';
            if (hasReachableClockedInManager && pushParts.offShiftOwnerTargets.length > 0) {
              entry.owner_delegated = true;
            }
            summary.alerts.push(entry);
            continue;
          }

          const claimed = await claimStage(sb, call, stage, now);
          if (!claimed) { entry.skipped = 'already_alerted_or_claimed'; summary.alerts.push(entry); break; }
          current = claimed;

          const payload = buildAlertPayload(call, stage);
          const alreadySentPhones = new Set();

          if (hasReachableClockedInManager) {
            const wave1 = webPushReady
              ? await deliverPushBatch(initialPushTargets, payload, { send, env, expired })
              : { sent: 0, failed: 0, sentStaffIds: new Set() };
            entry.sent += wave1.sent;
            entry.failed += wave1.failed;

            let clockedInManagerReached = [...wave1.sentStaffIds].some((id) => {
              const row = people.staffById.get(id);
              return row && MANAGER_DELEGATION_ROLES.includes(String(row.role || '').toLowerCase()) && people.onShift.has(id);
            });

            if (!clockedInManagerReached && entry.sent === 0 && config.sms_fallback_enabled && smsParts.onShiftManagers.length > 0) {
              const mgrSms = await deliverStage2SmsFallback(sb, call, smsParts.onShiftManagers, {
                env, sendSms: smsImpl, customSmsSender, smsQuota: people.smsQuota, alreadySentPhones,
              });
              entry.sms_sent += mgrSms.sent;
              entry.sms_failed += mgrSms.failed;
              if (mgrSms.skipped_reason) entry.sms_skipped_reason = mgrSms.skipped_reason;
              if (mgrSms.sent > 0) clockedInManagerReached = true;
            }

            if (clockedInManagerReached) {
              entry.owner_delegated = true;
              if (pushParts.offShiftOwnerTargets.length > 0 || smsParts.offShiftOwners.length > 0) {
                entry.delegated_owners_skipped = new Set([
                  ...pushParts.offShiftOwnerTargets.map((s) => String(s.staff_id)),
                  ...smsParts.offShiftOwners.map((s) => String(s.staff_id)),
                ]).size;
              }
            } else {
              // Clocked-in manager/admin was unreachable — escalate to off-shift owners.
              if (webPushReady && pushParts.offShiftOwnerTargets.length > 0) {
                entry.recipients += pushParts.offShiftOwnerTargets.length;
                const wave2 = await deliverPushBatch(pushParts.offShiftOwnerTargets, payload, { send, env, expired });
                entry.sent += wave2.sent;
                entry.failed += wave2.failed;
              }
              if (entry.sent === 0 && config.sms_fallback_enabled) {
                const fallbackTargets = [
                  ...smsParts.offShiftManagers,
                  ...smsParts.onShiftOwners,
                  ...smsParts.offShiftOwners,
                ];
                if (fallbackTargets.length > 0) {
                  const ownerSms = await deliverStage2SmsFallback(sb, call, fallbackTargets, {
                    env, sendSms: smsImpl, customSmsSender, smsQuota: people.smsQuota, alreadySentPhones,
                  });
                  entry.sms_sent += ownerSms.sent;
                  entry.sms_failed += ownerSms.failed;
                  if (ownerSms.skipped_reason && !entry.sms_skipped_reason) entry.sms_skipped_reason = ownerSms.skipped_reason;
                }
              }
            }
          } else {
            // Standard Stage-2 escalation (delegation off, or no clocked-in reachable manager/admin)
            const pushRes = webPushReady
              ? await deliverPushBatch(initialPushTargets, payload, { send, env, expired })
              : { sent: 0, failed: 0, sentStaffIds: new Set() };
            entry.sent += pushRes.sent;
            entry.failed += pushRes.failed;

            if (entry.sent === 0 && config.sms_fallback_enabled) {
              const allSmsTargets = [
                ...smsParts.onShiftManagers,
                ...smsParts.offShiftManagers,
                ...smsParts.onShiftOwners,
                ...smsParts.offShiftOwners,
              ];
              const smsRes = await deliverStage2SmsFallback(sb, call, allSmsTargets, {
                env, sendSms: smsImpl, customSmsSender, smsQuota: people.smsQuota, alreadySentPhones,
              });
              entry.sms_sent += smsRes.sent;
              entry.sms_failed += smsRes.failed;
              if (smsRes.skipped_reason) entry.sms_skipped_reason = smsRes.skipped_reason;
            }
          }

          if (!entry.recipients && !entry.sms_sent) {
            entry.skipped = quietIds.size > 0 ? 'quiet_hours' : 'no_recipients';
          }
          summary.sent += entry.sent;
          summary.failed += entry.failed;
          summary.sms_sent += entry.sms_sent;
          summary.sms_failed += entry.sms_failed;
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
