/**
 * Undo Last Dealer Push String API
 * GET  /api/commander/dealers/undo-push?venue_id=X - Preview whether the most recent push
 *      within the last 5 minutes is eligible to undo and show the exact restored mapping.
 * POST /api/commander/dealers/undo-push - Revert the most recent push within 5 minutes
 *      (300,000 ms), failing closed (409) if any involved table or dealer was manually
 *      reassigned since the push.
 *
 * Security & Invariants:
 *  - Authenticated staff (`guardStaff`) + supervisor role (`SUPERVISOR_ROLES`) + venue scope.
 *  - Rate-limited, `Cache-Control: private, no-store`.
 *  - Strictly bounded to pushes completed within the last 5 minutes (`300_000 ms`).
 *  - Optional `operation_key` / `request_id` idempotency via floor receipts.
 *  - Logs `action: 'dealer_push_undo'` in `commander_audit_logs`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  claimFloorReceipt,
  settleFloorReceipt,
  receiptConflict,
  isFloorRequestId,
  invalidRequestId,
} from '../../../src/lib/commander/floorOperationServer';

export const UNDO_WINDOW_MS = 300_000; // 5 minutes strict bound
const BATCH_CLUSTER_MS = 5_000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/undo-push');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function tableKeyOf(row) {
  if (row?.table_id) return `id:${String(row.table_id)}`;
  if (row?.table_number != null) return `num:${String(row.table_number)}`;
  return null;
}

/**
 * Pure analyzer: identifies the most recent push batch within 5 minutes from active
 * and recently ended rotation rows and verifies zero drift since the push.
 */
export function analyzeRecentPushForUndo({
  activeRotations = [],
  recentEndedRotations = [],
  recentUndoLogs = [],
  recentPushActivities = [],
  dealers = [],
  nowMs = Date.now(),
} = {}) {
  const active = Array.isArray(activeRotations) ? activeRotations : [];
  const ended = Array.isArray(recentEndedRotations) ? recentEndedRotations : [];
  const undoLogs = Array.isArray(recentUndoLogs) ? recentUndoLogs : [];
  const pushActs = Array.isArray(recentPushActivities) ? recentPushActivities : [];
  const dealerMap = new Map((Array.isArray(dealers) ? dealers : []).map((d) => [String(d.id), d]));

  const latestUndoTs = undoLogs.reduce((max, log) => {
    const ts = Date.parse(log?.created_at || '');
    return Number.isFinite(ts) && ts > max ? ts : max;
  }, 0);

  // Determine the candidate push timestamp:
  // 1) Prefer the newest dealer_push_string activity log timestamp within 5 minutes if present
  // 2) Otherwise derive from the most recent ended rotation cluster paired with active push rows
  let pushTs = null;
  let pushActivity = null;

  for (const act of pushActs) {
    const ts = Date.parse(act?.metadata?.pushed_at || act?.created_at || '');
    if (!Number.isFinite(ts)) continue;
    if (nowMs - ts > UNDO_WINDOW_MS) continue;
    if (latestUndoTs && ts <= latestUndoTs) continue;
    pushTs = ts;
    pushActivity = act;
    break;
  }

  if (pushTs === null) {
    // Derive push timestamp directly from rotations: newest ended_at within 5 min that wasn't already undone
    const validEnded = ended
      .map((r) => ({ row: r, endTs: Date.parse(r?.ended_at || '') }))
      .filter((x) => Number.isFinite(x.endTs) && nowMs - x.endTs <= UNDO_WINDOW_MS && x.endTs <= nowMs + 60_000)
      .filter((x) => !latestUndoTs || x.endTs > latestUndoTs)
      .sort((a, b) => b.endTs - a.endTs);

    if (validEnded.length > 0) {
      const candidateTs = validEnded[0].endTs;
      const clusterEnded = validEnded
        .filter((x) => Math.abs(x.endTs - candidateTs) <= BATCH_CLUSTER_MS)
        .map((x) => x.row);
      const clusterActive = active.filter((r) => {
        const startTs = Date.parse(r?.started_at || '');
        return Number.isFinite(startTs) && Math.abs(startTs - candidateTs) <= BATCH_CLUSTER_MS;
      });
      // A push batch either has >= 1 ended + >= 1 active started at the same tick,
      // OR a single-table push where the sole dealer moved to break (ended within window).
      if (clusterEnded.length > 0 && (clusterActive.length > 0 || clusterEnded.length >= 1)) {
        pushTs = candidateTs;
      }
    }
  }

  if (pushTs === null) {
    return {
      eligible: false,
      code: 'NO_RECENT_PUSH',
      reason: 'No Dealer Push Within The Last 5 Minutes Is Available To Undo',
      pushed_at: null,
      expires_at: null,
      seconds_remaining: 0,
      prior_rotations: [],
      push_active_rotations: [],
      changed_tables: [],
      changed_dealers: [],
      preview_moves: [],
    };
  }

  const ageMs = nowMs - pushTs;
  if (ageMs > UNDO_WINDOW_MS) {
    return {
      eligible: false,
      code: 'UNDO_WINDOW_EXPIRED',
      reason: 'Undo Window Expired. Only Pushes Within The Last 5 Minutes Can Be Undone.',
      pushed_at: new Date(pushTs).toISOString(),
      expires_at: new Date(pushTs + UNDO_WINDOW_MS).toISOString(),
      seconds_remaining: 0,
      prior_rotations: [],
      push_active_rotations: [],
      changed_tables: [],
      changed_dealers: [],
      preview_moves: [],
    };
  }

  // Gather rotations ended by the push and rotations created by the push
  const priorRotations = ended.filter((r) => {
    const endTs = Date.parse(r?.ended_at || '');
    return Number.isFinite(endTs) && Math.abs(endTs - pushTs) <= BATCH_CLUSTER_MS;
  });

  const pushActiveRotations = active.filter((r) => {
    const startTs = Date.parse(r?.started_at || '');
    return Number.isFinite(startTs) && Math.abs(startTs - pushTs) <= BATCH_CLUSTER_MS;
  });

  // Rotations that were CREATED by the push (started_at ~= pushTs) but ALREADY ended afterward!
  const pushEndedAfterward = ended.filter((r) => {
    const startTs = Date.parse(r?.started_at || '');
    const endTs = Date.parse(r?.ended_at || '');
    return (
      Number.isFinite(startTs)
      && Math.abs(startTs - pushTs) <= BATCH_CLUSTER_MS
      && Number.isFinite(endTs)
      && endTs > pushTs + BATCH_CLUSTER_MS
    );
  });

  if (priorRotations.length === 0 && pushActiveRotations.length === 0) {
    return {
      eligible: false,
      code: 'NO_RECENT_PUSH',
      reason: 'No Active Push Batch Found To Undo',
      pushed_at: new Date(pushTs).toISOString(),
      expires_at: new Date(pushTs + UNDO_WINDOW_MS).toISOString(),
      seconds_remaining: Math.max(0, Math.floor((UNDO_WINDOW_MS - ageMs) / 1000)),
      prior_rotations: [],
      push_active_rotations: [],
      changed_tables: [],
      changed_dealers: [],
      preview_moves: [],
    };
  }

  // Build set of involved tables & dealers across prior + pushed rows
  const involvedTableKeys = new Set();
  const involvedTableNumbersByKey = new Map();
  const involvedDealerIds = new Set();
  const dealerNameById = new Map();

  for (const r of [...priorRotations, ...pushActiveRotations, ...pushEndedAfterward]) {
    const tk = tableKeyOf(r);
    if (tk) {
      involvedTableKeys.add(tk);
      if (r.table_number != null) involvedTableNumbersByKey.set(tk, Number(r.table_number));
    }
    if (r.dealer_id) {
      involvedDealerIds.add(String(r.dealer_id));
      const d = dealerMap.get(String(r.dealer_id));
      dealerNameById.set(String(r.dealer_id), d?.name || r.dealer_name || 'Dealer');
    }
  }

  const changedTablesSet = new Set();
  const changedDealersSet = new Set();

  // Check 1: Any rotation created by the push was manually ended afterward
  for (const r of pushEndedAfterward) {
    if (r.table_number != null) changedTablesSet.add(Number(r.table_number));
    if (r.dealer_id) changedDealersSet.add(dealerNameById.get(String(r.dealer_id)) || r.dealer_name || 'Dealer');
  }

  // Check 2: Any currently active rotation started AFTER the push touches an involved table or dealer
  for (const r of active) {
    const startTs = Date.parse(r?.started_at || '');
    if (!Number.isFinite(startTs) || startTs <= pushTs + BATCH_CLUSTER_MS) continue;
    const tk = tableKeyOf(r);
    if (tk && involvedTableKeys.has(tk)) {
      changedTablesSet.add(Number(r.table_number ?? involvedTableNumbersByKey.get(tk) ?? 0));
    }
    if (r.dealer_id && involvedDealerIds.has(String(r.dealer_id))) {
      changedDealersSet.add(dealerNameById.get(String(r.dealer_id)) || r.dealer_name || 'Dealer');
      if (r.table_number != null) changedTablesSet.add(Number(r.table_number));
    }
  }

  // Check 3: If push activity recorded expected rotated_count, make sure none went missing
  const expectedRotatedCount = Number(pushActivity?.metadata?.rotated_count);
  if (Number.isFinite(expectedRotatedCount) && expectedRotatedCount > pushActiveRotations.length) {
    for (const r of priorRotations) {
      if (r.table_number != null) changedTablesSet.add(Number(r.table_number));
    }
  }

  // Check 4: Any involved dealer clocked off after the push
  for (const did of involvedDealerIds) {
    const d = dealerMap.get(did);
    if (d && (d.is_active === false || d.current_status === 'off_duty')) {
      changedDealersSet.add(d.name || dealerNameById.get(did) || 'Dealer');
      const priorForDealer = priorRotations.find((r) => String(r.dealer_id) === did);
      if (priorForDealer?.table_number != null) changedTablesSet.add(Number(priorForDealer.table_number));
    }
  }

  const changedTables = [...changedTablesSet].filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  const changedDealers = [...changedDealersSet];

  // Build exact preview of what undo will restore
  const priorDealerIds = new Set(priorRotations.map((r) => String(r.dealer_id)));
  const returnedToAvailable = pushActiveRotations
    .filter((r) => r.dealer_id && !priorDealerIds.has(String(r.dealer_id)))
    .map((r) => ({
      dealer_id: r.dealer_id,
      dealer_name: dealerMap.get(String(r.dealer_id))?.name || r.dealer_name || 'Dealer',
      from_table_number: r.table_number ?? null,
    }));

  const previewMoves = [
    ...priorRotations
      .slice()
      .sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0))
      .map((r) => ({
        dealer_id: r.dealer_id,
        dealer_name: dealerMap.get(String(r.dealer_id))?.name || r.dealer_name || 'Dealer',
        table_id: r.table_id || null,
        table_number: r.table_number,
        action: 'restore_to_table',
        label: `${dealerMap.get(String(r.dealer_id))?.name || r.dealer_name || 'Dealer'} Returns To Table ${r.table_number}`,
      })),
    ...returnedToAvailable.map((d) => ({
      dealer_id: d.dealer_id,
      dealer_name: d.dealer_name,
      table_id: null,
      table_number: d.from_table_number,
      action: 'return_to_available',
      label: `${d.dealer_name} Returns To Available (Off Table ${d.from_table_number ?? '?'})`,
    })),
  ];

  const pushedAtIso = new Date(pushTs).toISOString();
  const expiresAtIso = new Date(pushTs + UNDO_WINDOW_MS).toISOString();
  const secondsRemaining = Math.max(0, Math.floor((UNDO_WINDOW_MS - ageMs) / 1000));

  if (changedTables.length > 0 || changedDealers.length > 0) {
    const tableListText = changedTables.length > 0
      ? `Table${changedTables.length > 1 ? 's' : ''} ${changedTables.join(', ')}`
      : changedDealers.join(', ');
    return {
      eligible: false,
      code: 'ASSIGNMENTS_CHANGED_SINCE_PUSH',
      reason: `Cannot Undo Push Because Assignments Changed On ${tableListText}`,
      pushed_at: pushedAtIso,
      expires_at: expiresAtIso,
      seconds_remaining: secondsRemaining,
      prior_rotations: priorRotations,
      push_active_rotations: pushActiveRotations,
      changed_tables: changedTables,
      changed_dealers: changedDealers,
      preview_moves: previewMoves,
    };
  }

  return {
    eligible: true,
    code: null,
    reason: null,
    pushed_at: pushedAtIso,
    expires_at: expiresAtIso,
    seconds_remaining: secondsRemaining,
    prior_rotations: priorRotations,
    push_active_rotations: pushActiveRotations,
    returned_to_available: returnedToAvailable,
    changed_tables: [],
    changed_dealers: [],
    preview_moves: previewMoves,
  };
}

async function failClaimIfHeld(supabase, receipt) {
  if (!receipt) return;
  try {
    const settled = await settleFloorReceipt(supabase, receipt.venueId, receipt.key, { status: 'failed' });
    if (settled?.error) {
      console.warn('[dealers/undo-push] Receipt failure settle warning:', settled.error.message || settled.error);
    }
  } catch (err) {
    console.warn('[dealers/undo-push] Receipt failure cleanup exception:', err?.message || err);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  let receipt = null;

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method === 'POST' && denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Undoing A Dealer Push')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? staff.venue_id)
      : (body.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();
    if (req.method === 'POST' && !(await enforceVenueFloorPermission(supabase, res, staff, 'undo_push', 'Undoing A Dealer Push'))) return;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    // Read slightly wider (10 min) so expired pushes produce an explicit window-expired reason
    const lookbackIso = new Date(nowMs - UNDO_WINDOW_MS * 2).toISOString();

    const [activeRes, endedRes, dealersRes, undoAuditRes, pushActRes] = await Promise.all([
      supabase
        .from('commander_dealer_rotations')
        .select('id, venue_id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at, rotation_date')
        .eq('venue_id', venueId)
        .is('ended_at', null)
        .order('started_at', { ascending: false })
        .limit(200),
      supabase
        .from('commander_dealer_rotations')
        .select('id, venue_id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at, rotation_date')
        .eq('venue_id', venueId)
        .not('ended_at', 'is', null)
        .gte('ended_at', lookbackIso)
        .order('ended_at', { ascending: false })
        .limit(200),
      supabase
        .from('commander_dealers')
        .select('id, venue_id, name, current_status, break_started_at, is_active')
        .eq('venue_id', venueId)
        .limit(200),
      supabase
        .from('commander_audit_logs')
        .select('id, created_at, action')
        .eq('venue_id', venueId)
        .eq('action', 'dealer_push_undo')
        .gte('created_at', lookbackIso)
        .order('created_at', { ascending: false })
        .limit(10),
      supabase
        .from('commander_activity_log')
        .select('id, created_at, event_type, metadata')
        .eq('venue_id', venueId)
        .eq('event_type', 'dealer_push_string')
        .gte('created_at', lookbackIso)
        .order('created_at', { ascending: false })
        .limit(10),
    ]);

    if (activeRes.error || endedRes.error || dealersRes.error || undoAuditRes.error || pushActRes.error) {
      console.error(
        '[dealers/undo-push] Query error:',
        activeRes.error?.message,
        endedRes.error?.message,
        dealersRes.error?.message,
        undoAuditRes.error?.message,
        pushActRes.error?.message
      );
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Inspect Recent Dealer Push' },
      });
    }

    const analysis = analyzeRecentPushForUndo({
      activeRotations: activeRes.data || [],
      recentEndedRotations: endedRes.data || [],
      recentUndoLogs: undoAuditRes.data || [],
      recentPushActivities: pushActRes.data || [],
      dealers: dealersRes.data || [],
      nowMs,
    });

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: {
          eligible: analysis.eligible,
          code: analysis.code,
          reason: analysis.reason,
          pushed_at: analysis.pushed_at,
          expires_at: analysis.expires_at,
          seconds_remaining: analysis.seconds_remaining,
          changed_tables: analysis.changed_tables,
          changed_dealers: analysis.changed_dealers,
          preview_moves: analysis.preview_moves,
        },
      });
    }

    // POST — execute bounded undo
    const opKey = typeof body.operation_key === 'string' && body.operation_key.trim()
      ? body.operation_key.trim()
      : (typeof body.request_id === 'string' && body.request_id.trim() ? body.request_id.trim() : null);
    if (opKey && !isFloorRequestId(opKey)) {
      return invalidRequestId(res);
    }

    if (opKey) {
      const intent = { action: 'dealer_push_undo', venue_id: venueId, pushed_at: analysis.pushed_at || null };
      const claim = await claimFloorReceipt(supabase, venueId, opKey, 'dealer_push_undo', intent);
      if (claim.state === 'replay') {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(200).json({ success: true, data: claim.result });
      }
      if (claim.state !== 'claimed') {
        return receiptConflict(res, claim);
      }
      receipt = { venueId, key: opKey };
    }

    if (!analysis.eligible) {
      await failClaimIfHeld(supabase, receipt);
      receipt = null;
      return res.status(409).json({
        success: false,
        error: {
          code: analysis.code || 'UNDO_NOT_ELIGIBLE',
          message: analysis.reason || 'Last Dealer Push Cannot Be Undone',
        },
        data: {
          pushed_at: analysis.pushed_at,
          changed_tables: analysis.changed_tables,
          changed_dealers: analysis.changed_dealers,
        },
      });
    }

    const pushActiveIds = analysis.push_active_rotations.map((r) => r.id).filter(Boolean);

    // Step 1: Close accidental push rows first (CAS on ended_at IS NULL)
    if (pushActiveIds.length > 0) {
      const { data: closedPushRows, error: closeErr } = await supabase
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso, duration_minutes: 0 })
        .eq('venue_id', venueId)
        .in('id', pushActiveIds)
        .is('ended_at', null)
        .select('id');

      if (closeErr || !Array.isArray(closedPushRows) || closedPushRows.length !== pushActiveIds.length) {
        const actuallyClosed = Array.isArray(closedPushRows) ? closedPushRows.map((r) => r.id).filter(Boolean) : [];
        let rollbackFailed = false;
        if (actuallyClosed.length > 0) {
          const { error: rbErr } = await supabase
            .from('commander_dealer_rotations')
            .update({ ended_at: null, duration_minutes: null })
            .eq('venue_id', venueId)
            .in('id', actuallyClosed);
          if (rbErr) {
            rollbackFailed = true;
            console.error('[dealers/undo-push] Rollback reopen failed:', rbErr.message || rbErr);
          }
        }
        await failClaimIfHeld(supabase, receipt);
        receipt = null;
        if (closeErr || rollbackFailed) {
          return res.status(500).json({
            success: false,
            error: {
              code: rollbackFailed ? 'UNDO_PARTIAL_FAILURE' : 'DATABASE_ERROR',
              message: rollbackFailed
                ? 'Undo Push Failed With Partial State. Refresh Dealer Rotation Immediately.'
                : 'Failed To End Push Rotations During Undo',
            },
          });
        }
        return res.status(409).json({
          success: false,
          error: {
            code: 'ASSIGNMENTS_CHANGED_SINCE_PUSH',
            message: 'Dealer Assignments Changed While Undoing Push. Refresh And Review.',
          },
        });
      }
    }

    // Step 2: Restore prior dealer-to-table rotations preserving original started_at
    let restoredRows = [];
    if (analysis.prior_rotations.length > 0) {
      const restorePayload = analysis.prior_rotations.map((r) => ({
        venue_id: venueId,
        dealer_id: r.dealer_id,
        dealer_name: r.dealer_name || 'Dealer',
        table_id: r.table_id || null,
        table_number: r.table_number,
        started_at: r.started_at || nowIso,
        rotation_date: r.rotation_date || null,
      }));

      const { data: insRows, error: insErr } = await supabase
        .from('commander_dealer_rotations')
        .insert(restorePayload)
        .select('id, venue_id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at, rotation_date');

      if (insErr || !Array.isArray(insRows) || insRows.length !== restorePayload.length) {
        console.error('[dealers/undo-push] Restore insert failed:', insErr?.message || 'Incomplete restore');
        let rollbackFailed = false;
        const partialIds = Array.isArray(insRows) ? insRows.map((r) => r.id).filter(Boolean) : [];
        if (partialIds.length > 0) {
          const { error: delErr } = await supabase
            .from('commander_dealer_rotations')
            .delete()
            .eq('venue_id', venueId)
            .in('id', partialIds);
          if (delErr) {
            rollbackFailed = true;
            console.error('[dealers/undo-push] Rollback delete partial restored rows failed:', delErr.message || delErr);
          }
        }
        if (pushActiveIds.length > 0) {
          const { error: reopenErr } = await supabase
            .from('commander_dealer_rotations')
            .update({ ended_at: null, duration_minutes: null })
            .eq('venue_id', venueId)
            .in('id', pushActiveIds);
          if (reopenErr) {
            rollbackFailed = true;
            console.error('[dealers/undo-push] Rollback reopen push rows failed:', reopenErr.message || reopenErr);
          }
        }
        await failClaimIfHeld(supabase, receipt);
        receipt = null;
        return res.status(500).json({
          success: false,
          error: {
            code: rollbackFailed ? 'UNDO_PARTIAL_FAILURE' : 'UNDO_RESTORE_FAILED',
            message: rollbackFailed
              ? 'Undo Failed And Rollback Was Incomplete. Refresh Dealer Rotation Immediately.'
              : 'Could Not Restore Prior Assignments. Current Push Assignments Remain Active.',
          },
          data: { partial_failure: rollbackFailed },
        });
      }
      restoredRows = insRows;
    }

    // Step 3: Restore dealer statuses cleanly
    const dealingDealerIds = [...new Set(analysis.prior_rotations.map((r) => r.dealer_id).filter(Boolean))];
    const availableDealerIds = [...new Set((analysis.returned_to_available || []).map((d) => d.dealer_id).filter(Boolean))];

    if (dealingDealerIds.length > 0) {
      const { error: dDealErr } = await supabase
        .from('commander_dealers')
        .update({ current_status: 'dealing', break_started_at: null })
        .eq('venue_id', venueId)
        .in('id', dealingDealerIds);
      if (dDealErr) {
        console.warn('[dealers/undo-push] Restoring dealing status warning:', dDealErr.message || dDealErr);
      }
    }

    if (availableDealerIds.length > 0) {
      const { error: dAvailErr } = await supabase
        .from('commander_dealers')
        .update({ current_status: 'available', break_started_at: null })
        .eq('venue_id', venueId)
        .in('id', availableDealerIds);
      if (dAvailErr) {
        console.warn('[dealers/undo-push] Restoring available status warning:', dAvailErr.message || dAvailErr);
      }
    }

    // Step 4: Write immutable audit entry
    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staff.id || null,
      user_id: staff.user_id || staff.linked_user_id || null,
      actor_type: 'staff',
      actor_name: staff.display_name || staff.name || 'Floor Staff',
      action: 'dealer_push_undo',
      action_category: 'staff',
      target_type: 'commander_dealer_rotations',
      target_id: String(venueId),
      target_name: `Undo Push (${restoredRows.length} Tables Restored)`,
      status: 'success',
      metadata: {
        category_detail: 'dealer',
        pushed_at: analysis.pushed_at,
        undone_at: nowIso,
        undone_rotation_ids: pushActiveIds,
        restored_rotation_ids: restoredRows.map((r) => r.id),
        tables_restored: restoredRows.map((r) => r.table_number).sort((a, b) => Number(a) - Number(b)),
        returned_to_available: analysis.returned_to_available || [],
        operation_key: opKey || null,
      },
    });
    if (auditErr) {
      console.warn('[dealers/undo-push] Audit insert warning:', auditErr.message || auditErr);
    }

    const answer = {
      undone_at: nowIso,
      pushed_at: analysis.pushed_at,
      undone_count: pushActiveIds.length,
      restored_count: restoredRows.length,
      restored_assignments: restoredRows,
      returned_to_available: analysis.returned_to_available || [],
      message: `Last Push Undone. Restored ${restoredRows.length} Dealer Assignment${restoredRows.length === 1 ? '' : 's'}.`,
    };

    if (receipt) {
      const settled = await settleFloorReceipt(supabase, receipt.venueId, receipt.key, answer);
      if (settled?.error) {
        console.warn('[dealers/undo-push] Receipt settle warning:', settled.error.message || settled.error);
      }
      receipt = null;
    }

    return res.status(200).json({
      success: true,
      data: answer,
    });
  } catch (err) {
    if (receipt) {
      await failClaimIfHeld(getSupabase(), receipt);
    }
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[dealers/undo-push] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[dealers/undo-push] Error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
