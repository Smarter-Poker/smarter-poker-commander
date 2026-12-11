/**
 * When an urgent floor call's phone alert stages fall due. No imports, so the
 * Floor Calls screen and the server sweep (floorCallAlerts.js) share it.
 * Stage 1: 60 seconds unclaimed. Stage 2: 3 minutes unclaimed. A call older
 * than 30 minutes is never alerted.
 */
export const FIRST_ALERT_MS = 60 * 1000;
export const ESCALATION_MS = 3 * 60 * 1000;
export const STALE_AFTER_MS = 30 * 60 * 1000;
export const STAGE_AFTER_MS = Object.freeze({ 1: FIRST_ALERT_MS, 2: ESCALATION_MS });

function createdMs(call) {
  const t = Date.parse(call?.created_at || '');
  return Number.isFinite(t) ? t : null;
}

export function alertStageOf(call) {
  const n = Number(call?.urgent_alert_stage);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

function waiting(call, now) {
  if (!call || call.priority !== 'urgent' || call.status !== 'pending') return null;
  const created = createdMs(call);
  if (created === null || now - created > STALE_AFTER_MS || alertStageOf(call) >= 2) return null;
  return created;
}

/** Stages (1, 2) this call is due for and has not had, oldest first. */
export function dueStages(call, now = Date.now()) {
  const created = waiting(call, now);
  if (created === null) return [];
  const had = alertStageOf(call);
  return [1, 2].filter((s) => s > had && now - created >= STAGE_AFTER_MS[s]);
}

/** The next stage this call has not had and when it falls due, or null. */
export function nextStage(call, now = Date.now()) {
  const created = waiting(call, now);
  if (created === null) return null;
  const stage = alertStageOf(call) + 1;
  return { stage, at: created + STAGE_AFTER_MS[stage] };
}

/** Milliseconds until the next stage of any of these calls falls due, or null. */
export function nextDueMs(calls, now = Date.now()) {
  let best = null;
  for (const call of calls || []) {
    const next = nextStage(call, now);
    if (!next || next.at - now <= 0) continue;
    if (best === null || next.at - now < best) best = next.at - now;
  }
  return best;
}
