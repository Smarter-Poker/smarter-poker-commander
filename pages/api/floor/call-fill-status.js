/**
 * Floor-To-Cage Chip Fill Handoff Status API
 * GET   /api/commander/floor/call-fill-status[?call_id=<uuid>]
 * POST  /api/commander/floor/call-fill-status  { call_id, stage, amount?, fill_id?, runner_name?, note? }
 * PATCH /api/commander/floor/call-fill-status  { call_id, stage, amount?, fill_id?, runner_name?, note? }
 *
 * Tracks live 4-stage chip-fill handoff progress for a floor call:
 *   requested -> cage_counting -> runner_en_route -> delivered
 *
 * Persisted atomically in `commander_venue_settings.desk_customization.floor_call_fills`
 * via `patchDeskKeyIfUnchanged`, pruned for delivered calls older than 48 hours,
 * and logged to `commander_audit_logs`.
 *
 * Auth: STAFF (`guardStaff` + strict session venue scoping).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { canRoleAccessRoute } from '../../../src/lib/commander/roleAccess';
import { hasRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { isForgottenShift } from '../../../src/lib/commander/staffShift';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { floorAlertThresholds } from '../../../src/lib/commander/floorAttention';
import {
  DESK_VERSION_COLUMNS,
  DESK_CONFLICT_BODY,
  patchDeskKeyIfUnchanged,
} from '../../../src/lib/commander/deskCustomizationWrite';

export const CALL_FILL_STAGES = Object.freeze([
  'requested',
  'cage_counting',
  'runner_en_route',
  'delivered',
]);

export const CALL_FILL_STAGE_LABELS = Object.freeze({
  requested: 'Requested',
  cage_counting: 'Cage Counting',
  runner_en_route: 'Runner En Route',
  delivered: 'Delivered',
});

export const CALL_FILL_PRUNE_AFTER_MS = 48 * 60 * 60 * 1000; // 48 hours
const MAX_STORED_FILLS = 250;
const MAX_AMOUNT = 500000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE_FILL_STAGE_SET = new Set(['requested', 'cage_counting', 'runner_en_route']);
const RUNNER_STAFF_ROLES = ['brush', 'floor', 'dualrate', 'manager', 'owner', 'cashier'];
const RUNNER_ROLE_PRIORITY = { brush: 0, floor: 1, dualrate: 2, cashier: 3, manager: 4, owner: 5 };

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/call-fill-status');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Map a cashier fill ticket status to the matching floor handoff stage. */
export function mapCashierTicketStatusToCallFillStage(cashierStatus) {
  const s = String(cashierStatus || '').trim().toLowerCase();
  if (s === 'verified_signed') return 'delivered';
  if (s === 'in_transit') return 'runner_en_route';
  if (s === 'dispatched') return 'cage_counting';
  return 'requested';
}

/**
 * Prune delivered chip-fill handoff records older than 48 hours and cap the
 * map to prevent unbounded JSONB growth.
 */
export function pruneCallFillMap(rawMap, nowMs = Date.now()) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const kept = [];
  for (const [callId, entry] of Object.entries(rawMap)) {
    if (!callId || !entry || typeof entry !== 'object') continue;
    const stage = CALL_FILL_STAGES.includes(entry.stage) ? entry.stage : 'requested';
    const ts = Date.parse(entry.delivered_at || entry.updated_at || entry.created_at || '');
    if (stage === 'delivered' && Number.isFinite(ts) && (nowMs - ts) > CALL_FILL_PRUNE_AFTER_MS) {
      continue;
    }
    kept.push([String(callId), { ...entry, call_id: String(callId), stage }, Number.isFinite(ts) ? ts : 0]);
  }
  kept.sort((a, b) => b[2] - a[2]);
  const out = {};
  for (const [id, entry] of kept.slice(0, MAX_STORED_FILLS)) {
    out[id] = entry;
  }
  return out;
}

/**
 * Pure linear stage transition helper for Floor-to-Cage Chip Fill Handoffs.
 * Enforces: requested -> cage_counting -> runner_en_route -> delivered.
 */
export function advanceCallFillRecord(existing, requestedStage, {
  callId,
  tableNumber = null,
  amount,
  fillId,
  runnerId,
  runnerName,
  note,
  actorName = 'Staff',
  nowIso = new Date().toISOString(),
} = {}) {
  const targetStage = String(requestedStage || '').trim().toLowerCase();
  if (!CALL_FILL_STAGES.includes(targetStage)) {
    return { ok: false, error: 'Invalid Chip Fill Handoff Stage' };
  }

  const currentStage = existing && CALL_FILL_STAGES.includes(existing.stage)
    ? existing.stage
    : 'requested';
  const curIdx = CALL_FILL_STAGES.indexOf(currentStage);
  const nextIdx = CALL_FILL_STAGES.indexOf(targetStage);

  if (existing) {
    if (nextIdx !== curIdx && nextIdx !== curIdx + 1) {
      return {
        ok: false,
        error: `Cannot Transition Chip Fill From ${CALL_FILL_STAGE_LABELS[currentStage]} To ${CALL_FILL_STAGE_LABELS[targetStage]}`,
      };
    }
  } else if (nextIdx > 1) {
    // A brand-new fill handoff begins at Requested or moves directly into Cage Counting
    return {
      ok: false,
      error: `Cannot Transition Chip Fill From Requested To ${CALL_FILL_STAGE_LABELS[targetStage]}`,
    };
  }

  const cleanActor = String(actorName || 'Staff').trim().slice(0, 120) || 'Staff';
  const cleanRunnerId = runnerId !== undefined
    ? (runnerId ? String(runnerId).trim().slice(0, 80) : null)
    : (existing?.runner_id || null);
  const cleanRunner = runnerName !== undefined
    ? (String(runnerName || '').trim().slice(0, 120) || null)
    : (existing?.runner_name || null);
  const runnerAssignedAt = runnerId !== undefined && cleanRunnerId
    ? (existing?.runner_id === cleanRunnerId && existing?.runner_assigned_at ? existing.runner_assigned_at : nowIso)
    : (existing?.runner_assigned_at || null);
  const cleanFillId = fillId !== undefined
    ? (String(fillId || '').trim().slice(0, 80) || null)
    : (existing?.fill_id || null);
  const cleanNote = note !== undefined
    ? String(note || '').trim().slice(0, 300)
    : (existing?.note || '');
  const cleanAmount = amount !== undefined
    ? amount
    : (existing?.amount ?? null);

  const prevHistory = Array.isArray(existing?.history) ? existing.history : [];
  const shouldAppendHistory = !existing || currentStage !== targetStage || Boolean(note);
  const nextHistory = shouldAppendHistory
    ? [
        ...prevHistory,
        {
          at: nowIso,
          from: existing ? currentStage : null,
          to: targetStage,
          actor: cleanActor,
          ...(cleanNote ? { note: cleanNote } : {}),
        },
      ].slice(-20)
    : prevHistory;

  const record = {
    call_id: String(callId || existing?.call_id || ''),
    table_number: tableNumber ?? existing?.table_number ?? null,
    stage: targetStage,
    amount: cleanAmount,
    fill_id: cleanFillId,
    runner_id: cleanRunnerId,
    runner_name: cleanRunner,
    ...(runnerAssignedAt ? { runner_assigned_at: runnerAssignedAt } : {}),
    note: cleanNote,
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
    updated_by: cleanActor,
    ...(targetStage === 'cage_counting' ? { cage_counting_at: existing?.cage_counting_at || nowIso } : (existing?.cage_counting_at ? { cage_counting_at: existing.cage_counting_at } : {})),
    ...(targetStage === 'runner_en_route' ? { runner_en_route_at: existing?.runner_en_route_at || nowIso } : (existing?.runner_en_route_at ? { runner_en_route_at: existing.runner_en_route_at } : {})),
    ...(targetStage === 'delivered' ? { delivered_at: existing?.delivered_at || nowIso } : (existing?.delivered_at ? { delivered_at: existing.delivered_at } : {})),
    history: nextHistory,
  };

  return { ok: true, record, previousStage: existing ? currentStage : null };
}

/**
 * Assign a verified runner to a chip fill record without regressing its stage.
 */
export function assignRunnerToCallFillRecord(existing, {
  callId,
  tableNumber = null,
  runnerId,
  runnerName,
  actorName = 'Staff',
  nowIso = new Date().toISOString(),
} = {}) {
  if (existing && existing.stage === 'delivered') {
    return { ok: false, error: 'Cannot Assign Runner To A Delivered Chip Fill' };
  }
  const cleanRunnerId = String(runnerId || '').trim();
  if (!UUID_RE.test(cleanRunnerId)) {
    return { ok: false, error: 'Valid Runner Staff ID Is Required' };
  }
  const cleanRunnerName = String(runnerName || '').trim().slice(0, 120) || 'Runner';
  const cleanActor = String(actorName || 'Staff').trim().slice(0, 120) || 'Staff';
  const stage = existing && CALL_FILL_STAGES.includes(existing.stage) ? existing.stage : 'requested';
  const prevHistory = Array.isArray(existing?.history) ? existing.history : [];
  const nextHistory = [
    ...prevHistory,
    {
      at: nowIso,
      from: existing ? stage : null,
      to: stage,
      actor: cleanActor,
      note: `Assigned Runner: ${cleanRunnerName}`,
    },
  ].slice(-20);

  const record = {
    call_id: String(callId || existing?.call_id || ''),
    table_number: tableNumber ?? existing?.table_number ?? null,
    stage,
    amount: existing?.amount ?? null,
    fill_id: existing?.fill_id || null,
    runner_id: cleanRunnerId,
    runner_name: cleanRunnerName,
    runner_assigned_at: nowIso,
    note: existing?.note || '',
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
    updated_by: cleanActor,
    ...(existing?.cage_counting_at ? { cage_counting_at: existing.cage_counting_at } : {}),
    ...(existing?.runner_en_route_at ? { runner_en_route_at: existing.runner_en_route_at } : {}),
    history: nextHistory,
  };

  return { ok: true, record, previousStage: existing ? stage : null };
}

/**
 * Pure per-runner workload and overdue SLA aggregator scoped to the venue's
 * current business day (determined via `fetchVenueBusinessContext`).
 */
export function computeRunnerWorkloadAndSla(fillsInput, {
  businessDayStartMs = 0,
  nowMs = Date.now(),
  runnerSlaMinutes = 5,
} = {}) {
  const entries = Array.isArray(fillsInput)
    ? fillsInput
    : (fillsInput && typeof fillsInput === 'object' ? Object.values(fillsInput) : []);
  const slaMin = Number.isInteger(Number(runnerSlaMinutes)) && Number(runnerSlaMinutes) >= 1
    ? Number(runnerSlaMinutes)
    : 5;

  const byRunner = new Map();
  const overdueFills = [];

  const getRunnerBucket = (runnerId, runnerName) => {
    const key = runnerId ? `id:${runnerId}` : `name:${String(runnerName || '').trim().toLowerCase()}`;
    if (!byRunner.has(key)) {
      byRunner.set(key, {
        runner_id: runnerId || null,
        runner_name: runnerName || 'Runner',
        active_fills: 0,
        completed_today: 0,
        delivery_seconds_sum: 0,
        delivery_samples: 0,
        overdue_count: 0,
      });
    }
    const bucket = byRunner.get(key);
    if (!bucket.runner_id && runnerId) bucket.runner_id = runnerId;
    if ((!bucket.runner_name || bucket.runner_name === 'Runner') && runnerName) bucket.runner_name = runnerName;
    return bucket;
  };

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const stage = String(entry.stage || 'requested').trim().toLowerCase();
    const isActive = ACTIVE_FILL_STAGE_SET.has(stage);
    const createdMs = Date.parse(entry.created_at || entry.updated_at || '');
    const ageMinutes = Number.isFinite(createdMs) ? Math.max(0, Math.floor((nowMs - createdMs) / 60000)) : 0;
    const isOverdue = isActive && Number.isFinite(createdMs) && ageMinutes >= slaMin;

    if (isOverdue) {
      overdueFills.push({
        call_id: String(entry.call_id || ''),
        table_number: entry.table_number ?? null,
        stage,
        runner_id: entry.runner_id || null,
        runner_name: entry.runner_name || null,
        amount: entry.amount ?? null,
        age_minutes: ageMinutes,
        created_at: entry.created_at || null,
      });
    }

    const rId = entry.runner_id ? String(entry.runner_id).trim() : null;
    const rName = entry.runner_name ? String(entry.runner_name).trim() : null;
    if (!rId && !rName) continue;

    if (isActive) {
      const bucket = getRunnerBucket(rId, rName);
      bucket.active_fills += 1;
      if (isOverdue) bucket.overdue_count += 1;
    } else if (stage === 'delivered') {
      const deliveredMs = Date.parse(entry.delivered_at || entry.updated_at || '');
      if (Number.isFinite(deliveredMs) && deliveredMs >= businessDayStartMs) {
        const bucket = getRunnerBucket(rId, rName);
        bucket.completed_today += 1;
        const startMs = Date.parse(entry.runner_assigned_at || entry.created_at || '');
        if (Number.isFinite(startMs) && deliveredMs >= startMs) {
          bucket.delivery_seconds_sum += Math.round((deliveredMs - startMs) / 1000);
          bucket.delivery_samples += 1;
        }
      }
    }
  }

  overdueFills.sort((a, b) => (b.age_minutes - a.age_minutes));

  const runnerWorkload = [...byRunner.values()]
    .map((b) => ({
      runner_id: b.runner_id,
      runner_name: b.runner_name,
      active_fills: b.active_fills,
      completed_today: b.completed_today,
      avg_delivery_seconds: b.delivery_samples > 0 ? Math.round(b.delivery_seconds_sum / b.delivery_samples) : null,
      overdue_count: b.overdue_count,
    }))
    .sort((a, b) => (b.active_fills - a.active_fills) || (b.overdue_count - a.overdue_count) || a.runner_name.localeCompare(b.runner_name));

  return { runner_workload: runnerWorkload, overdue_fills: overdueFills };
}

function enrichWithCashierTickets(entry, cashierTickets) {
  if (!entry || !entry.fill_id || !Array.isArray(cashierTickets)) return entry;
  const ticket = cashierTickets.find((t) => t && String(t.id) === String(entry.fill_id));
  if (!ticket) return entry;
  return {
    ...entry,
    ticket_number: ticket.ticket_number || null,
    cashier_status: ticket.status || null,
    amount: entry.amount ?? ticket.amount ?? null,
    runner_name: entry.runner_name || ticket.runner_name || null,
  };
}

async function logCallFillAudit(supabase, { venueId, staff, record, previousStage, auditAction = null }) {
  try {
    let staffId = null;
    let userId = staff?.user_id || staff?.linked_user_id || null;
    if (staff?.id && UUID_RE.test(String(staff.id))) {
      const { data: staffRow, error: staffLookupErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffLookupErr) {
        console.warn('[Floor Call Fill] Staff audit lookup warning:', staffLookupErr.message || staffLookupErr);
      } else if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: 'staff',
      action: auditAction || `floor_call_fill_${record.stage}`,
      action_category: normalizeAuditCategory('floor'),
      target_type: 'floor_call_fill',
      target_id: String(record.call_id),
      metadata: {
        category_detail: 'floor_call_fill',
        call_id: record.call_id,
        table_number: record.table_number,
        previous_stage: previousStage,
        stage: record.stage,
        amount: record.amount,
        fill_id: record.fill_id,
        runner_id: record.runner_id || null,
        runner_name: record.runner_name,
        note: record.note || null,
        staff_role: staff?.role || 'staff',
      },
    });
    if (auditErr) {
      console.warn('[Floor Call Fill] Audit log insert warning:', auditErr.message || auditErr);
    }
  } catch (err) {
    console.warn('[Floor Call Fill] Audit log exception:', err?.message || err);
  }
}

// Auth: STAFF (guardStaff + venue scoping)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!['GET', 'POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST, PATCH');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const scopedVenueId = (staff.venue_id !== undefined && staff.venue_id !== null && staff.venue_id !== '')
      ? staff.venue_id
      : null;
    if (scopedVenueId === null) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    const requestedVenue = req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id;
    if (requestedVenue && String(requestedVenue) !== String(scopedVenueId)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    const canAccessFill = canRoleAccessRoute(staff.role, '/commander/floor-calls')
      || hasRole(staff, CASHIER_VIEW_ROLES);
    if (!canAccessFill) {
      return res.status(403).json({ success: false, error: 'Floor Or Cage Access Required' });
    }

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const callId = typeof req.query?.call_id === 'string' ? req.query.call_id.trim() : '';
      if (callId && !UUID_RE.test(callId)) {
        return res.status(400).json({ success: false, error: 'Valid Call ID Is Required' });
      }
      const { data: settingsRow, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', scopedVenueId)
        .maybeSingle();

      if (settingsErr) {
        console.warn('[Floor Call Fill] Read settings error:', settingsErr.message || settingsErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Chip Fill Status' });
      }

      const desk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? settingsRow.desk_customization
        : {};
      const cashierTickets = Array.isArray(desk.tc_config?.chip_fills) ? desk.tc_config.chip_fills : [];
      const pruned = pruneCallFillMap(desk.floor_call_fills);

      if (callId) {
        const entry = pruned[callId] ? enrichWithCashierTickets(pruned[callId], cashierTickets) : null;
        return res.status(200).json({
          success: true,
          data: {
            call_id: callId,
            fill_status: entry,
            stages: CALL_FILL_STAGES,
          },
        });
      }

      const enrichedMap = {};
      for (const [id, entry] of Object.entries(pruned)) {
        enrichedMap[id] = enrichWithCashierTickets(entry, cashierTickets);
      }

      // Compute venue-business-day runner workload, overdue SLA fills, and available runners.
      const thresholds = floorAlertThresholds(desk.tc_config || {});
      let businessDayStartMs = 0;
      try {
        const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, scopedVenueId);
        const startIso = businessDayStartISO(new Date(), timeZone, rolloverHour);
        const parsedStart = Date.parse(startIso || '');
        if (Number.isFinite(parsedStart)) businessDayStartMs = parsedStart;
      } catch (tzErr) {
        console.warn('[Floor Call Fill] Business context lookup warning:', tzErr?.message || tzErr);
      }

      const { runner_workload, overdue_fills } = computeRunnerWorkloadAndSla(enrichedMap, {
        businessDayStartMs,
        nowMs: Date.now(),
        runnerSlaMinutes: thresholds.runner_sla_alert_minutes,
      });

      let availableRunners = [];
      try {
        const [staffResp, clockResp] = await Promise.all([
          supabase
            .from('commander_staff')
            .select('id, display_name, role, is_active')
            .eq('venue_id', scopedVenueId)
            .in('role', RUNNER_STAFF_ROLES)
            .limit(200),
          supabase
            .from('commander_time_clock')
            .select('staff_id, clock_in, clock_out')
            .eq('venue_id', scopedVenueId)
            .is('clock_out', null)
            .limit(200),
        ]);
        if (staffResp.error) {
          console.warn('[Floor Call Fill] Staff list warning:', staffResp.error.message || staffResp.error);
        } else {
          if (clockResp.error) {
            console.warn('[Floor Call Fill] Time clock lookup warning:', clockResp.error.message || clockResp.error);
          }
          const clockedInSet = new Set(
            (Array.isArray(clockResp.data) ? clockResp.data : [])
              .filter((r) => r && r.staff_id && !r.clock_out && !isForgottenShift(r))
              .map((r) => String(r.staff_id))
          );
          availableRunners = (Array.isArray(staffResp.data) ? staffResp.data : [])
            .filter((s) => s && s.id && s.is_active !== false)
            .map((s) => ({
              id: String(s.id),
              display_name: s.display_name || s.role || 'Staff',
              role: s.role || 'floor',
              clocked_in: clockedInSet.has(String(s.id)),
            }))
            .sort((a, b) => {
              if (a.clocked_in !== b.clocked_in) return a.clocked_in ? -1 : 1;
              const pA = RUNNER_ROLE_PRIORITY[a.role] ?? 9;
              const pB = RUNNER_ROLE_PRIORITY[b.role] ?? 9;
              if (pA !== pB) return pA - pB;
              return a.display_name.localeCompare(b.display_name);
            });
        }
      } catch (runnerErr) {
        console.warn('[Floor Call Fill] Available runners exception:', runnerErr?.message || runnerErr);
      }

      return res.status(200).json({
        success: true,
        data: {
          fills: Object.values(enrichedMap),
          by_call_id: enrichedMap,
          stages: CALL_FILL_STAGES,
          runner_workload,
          overdue_fills,
          available_runners: availableRunners,
          runner_sla_alert_minutes: thresholds.runner_sla_alert_minutes,
        },
      });
    }

    // POST / PATCH - Assign runner OR advance chip-fill cage handoff status
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    const callId = typeof body.call_id === 'string' ? body.call_id.trim().slice(0, 80) : '';

    if (action === 'assign_runner') {
      const runnerId = typeof body.runner_id === 'string' ? body.runner_id.trim() : '';
      if (!callId || !UUID_RE.test(callId)) {
        return res.status(400).json({ success: false, error: 'Valid Call ID Is Required' });
      }
      if (!runnerId || !UUID_RE.test(runnerId)) {
        return res.status(400).json({ success: false, error: 'Valid Runner Staff ID Is Required' });
      }

      const [callResp, runnerResp] = await Promise.all([
        supabase
          .from('commander_floor_calls')
          .select('id, venue_id, table_number, reason, status')
          .eq('id', callId)
          .maybeSingle(),
        supabase
          .from('commander_staff')
          .select('id, venue_id, display_name, role, is_active')
          .eq('id', runnerId)
          .maybeSingle(),
      ]);

      if (callResp.error) {
        console.warn('[Floor Call Fill] Lookup call error:', callResp.error.message || callResp.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Floor Call' });
      }
      if (!callResp.data) {
        return res.status(404).json({ success: false, error: 'Floor Call Not Found' });
      }
      if (denyCrossVenue(res, staff, callResp.data, 'Floor Call')) return;

      if (runnerResp.error) {
        console.warn('[Floor Call Fill] Lookup runner error:', runnerResp.error.message || runnerResp.error);
        return res.status(500).json({ success: false, error: 'Failed To Verify Runner Staff' });
      }
      const runnerRow = runnerResp.data;
      if (!runnerRow || runnerRow.is_active === false) {
        return res.status(404).json({ success: false, error: 'Active Runner Staff Not Found' });
      }
      if (denyCrossVenue(res, staff, runnerRow, 'Runner Staff')) return;

      const { data: settingsRow, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', scopedVenueId)
        .maybeSingle();
      if (settingsErr) {
        console.warn('[Floor Call Fill] Load settings error:', settingsErr.message || settingsErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Chip Fill Status' });
      }

      const desk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? settingsRow.desk_customization
        : {};
      const pruned = pruneCallFillMap(desk.floor_call_fills);
      const existing = pruned[callId] || null;
      const actorName = staff.display_name || staff.name || staff.role || 'Staff';
      const resolvedRunnerName = String(
        runnerRow.display_name || body.runner_name || runnerRow.role || 'Runner'
      ).trim().slice(0, 120) || 'Runner';

      const assigned = assignRunnerToCallFillRecord(existing, {
        callId,
        tableNumber: callResp.data.table_number,
        runnerId,
        runnerName: resolvedRunnerName,
        actorName,
      });
      if (!assigned.ok) {
        return res.status(400).json({ success: false, error: assigned.error });
      }

      const nextMap = pruneCallFillMap({
        ...pruned,
        [callId]: assigned.record,
      });

      const saved = await patchDeskKeyIfUnchanged(supabase, {
        venueId: scopedVenueId,
        readRow: settingsRow || null,
        path: ['floor_call_fills'],
        value: nextMap,
        updatedBy: staff.id || null,
      });
      if (saved.conflict) {
        return res.status(409).json(DESK_CONFLICT_BODY);
      }
      if (saved.error) {
        console.warn('[Floor Call Fill] Save runner assignment error:', saved.error.message || saved.error);
        return res.status(500).json({ success: false, error: 'Failed To Assign Chip Runner' });
      }

      await logCallFillAudit(supabase, {
        venueId: scopedVenueId,
        staff,
        record: assigned.record,
        previousStage: assigned.previousStage,
        auditAction: 'chip_fill_runner_assigned',
      });

      const cashierTickets = Array.isArray(desk.tc_config?.chip_fills) ? desk.tc_config.chip_fills : [];
      const enrichedRecord = enrichWithCashierTickets(assigned.record, cashierTickets);
      return res.status(200).json({
        success: true,
        data: {
          fill_status: enrichedRecord,
          stages: CALL_FILL_STAGES,
        },
      });
    }

    const requestedStage = body.stage ?? body.status;

    if (!callId || !requestedStage) {
      return res.status(400).json({ success: false, error: 'Call ID And Stage Are Required' });
    }
    if (!UUID_RE.test(callId)) {
      return res.status(400).json({ success: false, error: 'Invalid Call ID' });
    }

    let parsedAmount;
    if (body.amount !== undefined && body.amount !== null && body.amount !== '') {
      const rounded = roundMoney(body.amount);
      if (rounded === null || rounded < 0 || rounded > MAX_AMOUNT) {
        return res.status(400).json({ success: false, error: 'Amount Must Be Between $0 And $500,000' });
      }
      parsedAmount = rounded;
    } else if (body.amount === null) {
      parsedAmount = null;
    }

    const { data: callRow, error: callErr } = await supabase
      .from('commander_floor_calls')
      .select('id, venue_id, table_number, reason, status')
      .eq('id', callId)
      .maybeSingle();

    if (callErr) {
      console.warn('[Floor Call Fill] Lookup call error:', callErr.message || callErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Floor Call' });
    }
    if (!callRow) {
      return res.status(404).json({ success: false, error: 'Floor Call Not Found' });
    }
    if (denyCrossVenue(res, staff, callRow, 'Floor Call')) return;

    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', scopedVenueId)
      .maybeSingle();

    if (settingsErr) {
      console.warn('[Floor Call Fill] Load settings error:', settingsErr.message || settingsErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Chip Fill Status' });
    }

    const desk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
      ? settingsRow.desk_customization
      : {};
    const pruned = pruneCallFillMap(desk.floor_call_fills);
    const existing = pruned[callId] || null;
    const actorName = staff.display_name || staff.name || staff.role || 'Staff';

    const advanced = advanceCallFillRecord(existing, requestedStage, {
      callId,
      tableNumber: callRow.table_number,
      amount: parsedAmount,
      fillId: body.fill_id,
      runnerName: body.runner_name,
      note: body.note,
      actorName,
    });

    if (!advanced.ok) {
      return res.status(400).json({ success: false, error: advanced.error });
    }

    const nextMap = pruneCallFillMap({
      ...pruned,
      [callId]: advanced.record,
    });

    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId: scopedVenueId,
      readRow: settingsRow || null,
      path: ['floor_call_fills'],
      value: nextMap,
      updatedBy: staff.id || null,
    });

    if (saved.conflict) {
      return res.status(409).json(DESK_CONFLICT_BODY);
    }
    if (saved.error) {
      console.warn('[Floor Call Fill] Save error:', saved.error.message || saved.error);
      return res.status(500).json({ success: false, error: 'Failed To Save Chip Fill Status' });
    }

    await logCallFillAudit(supabase, {
      venueId: scopedVenueId,
      staff,
      record: advanced.record,
      previousStage: advanced.previousStage,
    });

    const cashierTickets = Array.isArray(desk.tc_config?.chip_fills) ? desk.tc_config.chip_fills : [];
    const enrichedRecord = enrichWithCashierTickets(advanced.record, cashierTickets);

    return res.status(200).json({
      success: true,
      data: {
        fill_status: enrichedRecord,
        stages: CALL_FILL_STAGES,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] Floor Call Fill Status:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
