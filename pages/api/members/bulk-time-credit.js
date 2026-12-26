/**
 * Bulk Seated-Player Outage / Promo Card-Time Credit API
 * POST /api/members/bulk-time-credit
 * (Also reachable via /api/commander/members/bulk-time-credit)
 *
 * Credits prepaid card minutes to every seated member across all active tables
 * or a specific table in the caller's venue. Manager-only RBAC with optional
 * signed Manager PIN override (`x-staff-override` / `override_staff_session`).
 *
 * Deterministic per-member UUIDv5 operation IDs derived from
 * `sha256(`${batch_operation_id}:${memberId}`)` guarantee 100% per-member
 * idempotency on retry of the same `batch_operation_id`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { hasRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { broadcastTableSync } from '../../../src/lib/commander/tableTabletAuth';
import { logAction } from '../../../src/lib/commander/audit';
import { formatHoursMinutes } from '../../../src/lib/commander/cardTimeSlip';
import { isLawfullyErasedMember } from '../../../src/lib/commander/publicMemberPassLookup';
import {
  getExcludedPlayerIdsForVenue,
  evaluateMemberExclusionRecord,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_REASON = 'Bulk seated player time credit';
const MIN_MINUTES = 1;
const MAX_MINUTES = 1440;
const BATCH_CONCURRENCY = 5;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/bulk-time-credit');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Derive a deterministic RFC 4122 UUIDv5-formatted operation_id for a given
 * (batch_operation_id, member_id) pair so retrying a batch is 100% idempotent
 * per member inside `commander_adjust_card_minutes`.
 */
export function deriveMemberOperationId(batchOperationId, memberId) {
  const digest = crypto
    .createHash('sha256')
    .update(`${String(batchOperationId)}:${String(memberId)}`, 'utf8')
    .digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  // Version 5 (0101) and RFC 4122 variant 1 (10xx)
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

async function resolveVerifiedActor(req, terminalStaff) {
  const rawOverride = req.headers?.['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) {
    return { staff: terminalStaff, overrideUsed: false };
  }
  if (typeof commanderAuth.verifyStaffSession !== 'function') {
    return { error: { status: 403, message: 'Staff Override Verification Unavailable' } };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await commanderAuth.verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Staff Override Session' } };
  }
  if (
    terminalStaff
    && terminalStaff !== true
    && terminalStaff.venue_id !== undefined
    && terminalStaff.venue_id !== null
    && String(verified.staff.venue_id) !== String(terminalStaff.venue_id)
  ) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff, overrideUsed: true };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const sessionAuth = await commanderAuth.verifyStaffSession(req);
    if (!sessionAuth?.staff) {
      return res.status(401).json({ success: false, error: 'Staff Authentication Required' });
    }
    const terminalStaff = sessionAuth.staff;

    const resolvedActor = await resolveVerifiedActor(req, terminalStaff);
    if (resolvedActor.error) {
      return res.status(resolvedActor.error.status).json({
        success: false,
        error: resolvedActor.error.message,
      });
    }
    const actorStaff = resolvedActor.staff;

    if (!hasRole(actorStaff, MANAGER_ROLES)) {
      return res.status(403).json({
        success: false,
        code: 'MANAGER_REQUIRED',
        error: 'Manager Role Required For Bulk Seated-Player Time Credit',
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = actorStaff.venue_id;

    if (
      body.venue_id !== undefined
      && body.venue_id !== null
      && String(body.venue_id).trim() !== ''
      && String(body.venue_id) !== String(venueId)
    ) {
      return res.status(403).json({
        success: false,
        code: 'CROSS_VENUE_FORBIDDEN',
        error: 'Venue Mismatch For Staff Session',
      });
    }

    const rawMinutes = body.minutes;
    const minutes = Number(rawMinutes);
    if (
      rawMinutes === undefined
      || rawMinutes === null
      || rawMinutes === ''
      || typeof rawMinutes === 'boolean'
      || !Number.isInteger(minutes)
      || minutes < MIN_MINUTES
      || minutes > MAX_MINUTES
    ) {
      return res.status(400).json({
        success: false,
        error: 'Minutes Must Be An Integer Between 1 And 1440',
      });
    }

    if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'Reason Must Be Text',
      });
    }
    const trimmedReason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (trimmedReason.length > 240) {
      return res.status(400).json({
        success: false,
        error: 'Reason Cannot Exceed 240 Characters',
      });
    }
    const effectiveReason = trimmedReason || DEFAULT_REASON;

    let tableNumber = null;
    if (body.table_number !== undefined && body.table_number !== null && body.table_number !== '') {
      const parsedTable = Number(body.table_number);
      if (
        typeof body.table_number === 'boolean'
        || !Number.isInteger(parsedTable)
        || parsedTable < 1
        || parsedTable > 999
      ) {
        return res.status(400).json({
          success: false,
          error: 'Table Number Must Be A Valid Positive Integer',
        });
      }
      tableNumber = parsedTable;
    }

    const batchOperationId = typeof body.batch_operation_id === 'string'
      ? body.batch_operation_id.trim()
      : '';
    if (!UUID_RE.test(batchOperationId)) {
      return res.status(400).json({
        success: false,
        error: 'Valid Batch Operation ID Is Required',
      });
    }

    const supabase = getSupabase();

    let sessionsQuery = supabase
      .from('commander_table_sessions')
      .select('id, member_id, player_name, table_number, seat_number, status')
      .eq('venue_id', venueId)
      .in('status', ['active', 'paused', 'meal_break'])
      .limit(500);
    if (tableNumber !== null) {
      sessionsQuery = sessionsQuery.eq('table_number', tableNumber);
    }

    const { data: sessionRows, error: sessionsErr } = await sessionsQuery;
    if (sessionsErr) {
      console.warn('[bulk-time-credit] table sessions query error:', sessionsErr.message || sessionsErr);
      return res.status(500).json({ success: false, error: 'Could Not Load Active Table Sessions' });
    }

    const dedupedByMember = new Map();
    let skippedWalkinCount = 0;

    for (const row of Array.isArray(sessionRows) ? sessionRows : []) {
      const memberId = row?.member_id ? String(row.member_id).trim() : '';
      if (!memberId) {
        skippedWalkinCount += 1;
        continue;
      }
      const rowTable = row?.table_number !== null && row?.table_number !== undefined
        ? Number(row.table_number)
        : null;
      if (!dedupedByMember.has(memberId)) {
        dedupedByMember.set(memberId, {
          member_id: memberId,
          player_name: row?.player_name || 'Member',
          table_number: rowTable,
          tables: new Set(rowTable !== null && Number.isFinite(rowTable) ? [rowTable] : []),
        });
      } else if (rowTable !== null && Number.isFinite(rowTable)) {
        dedupedByMember.get(memberId).tables.add(rowTable);
      }
    }

    const rawTargets = Array.from(dedupedByMember.values());
    let skippedIneligibleCount = 0;
    let targets = rawTargets;

    if (rawTargets.length > 0) {
      const targetIds = rawTargets.map((t) => t.member_id);
      const [memberRowsRes, excludedRes] = await Promise.all([
        supabase
          .from('commander_members')
          .select('id, user_id, first_name, last_name, membership_status, notes')
          .eq('venue_id', venueId)
          .in('id', targetIds),
        getExcludedPlayerIdsForVenue(supabase, venueId),
      ]);
      if (memberRowsRes.error) {
        console.warn('[bulk-time-credit] member lookup error:', memberRowsRes.error.message || memberRowsRes.error);
        return res.status(503).json({
          success: false,
          error: 'Could Not Verify Member Eligibility For Bulk Card-Time Credit',
        });
      }
      if (excludedRes.error) {
        console.warn('[bulk-time-credit] exclusion lookup error:', excludedRes.error.message || excludedRes.error);
        return res.status(503).json({
          success: false,
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        });
      }
      const excludedIds = excludedRes.excludedIds || new Set();
      const memberById = new Map((memberRowsRes.data || []).map((m) => [String(m.id), m]));
      const nowMs = Date.now();

      targets = [];
      for (const candidate of rawTargets) {
        const mRow = memberById.get(String(candidate.member_id)) || null;
        if (mRow) {
          const st = String(mRow.membership_status || '').trim().toLowerCase();
          const isExcluded = excludedIds.has(String(mRow.id))
            || (mRow.user_id && excludedIds.has(String(mRow.user_id)))
            || evaluateMemberExclusionRecord({ member: mRow, nowMs }).excluded;
          if (
            isLawfullyErasedMember(mRow)
            || st === 'banned'
            || st === 'suspended'
            || st === 'self_excluded'
            || isExcluded
          ) {
            skippedIneligibleCount += 1;
            continue;
          }
        } else if (excludedIds.has(String(candidate.member_id))) {
          skippedIneligibleCount += 1;
          continue;
        }
        targets.push(candidate);
      }
    }

    const actorStaffId = actorStaff?.id && UUID_RE.test(String(actorStaff.id))
      ? String(actorStaff.id)
      : null;
    const actorName = actorStaff?.display_name || actorStaff?.name || 'Manager';

    let creditedCount = 0;
    let replayedCount = 0;
    let failedCount = 0;
    let totalMinutesCredited = 0;
    const affectedTablesSet = new Set();
    const tablesToBroadcast = new Set();
    const results = [];
    const notificationsToInsert = [];
    const nowIso = new Date().toISOString();

    for (let i = 0; i < targets.length; i += BATCH_CONCURRENCY) {
      const slice = targets.slice(i, i + BATCH_CONCURRENCY);
      const batchOutcomes = await Promise.all(
        slice.map(async (target) => {
          const operationId = deriveMemberOperationId(batchOperationId, target.member_id);
          try {
            const { data, error } = await supabase.rpc('commander_adjust_card_minutes', {
              p_member: target.member_id,
              p_venue: venueId,
              p_delta: minutes,
              p_actor: actorStaffId,
              p_actor_name: actorName,
              p_kind: 'manual',
              p_reason: effectiveReason,
              p_operation: operationId,
              p_reverses: null,
              p_updates: {},
            });
            if (error) {
              return {
                target,
                operationId,
                ok: false,
                error: error.code === '23505' ? 'Card Operation Already Recorded' : 'Card Time Credit Failed',
              };
            }
            const adjustedMember = data?.member || null;
            const receipt = data?.receipt || null;
            const replayed = Boolean(data?.replayed);
            const beforeMinutes = typeof receipt?.before_minutes === 'number'
              ? receipt.before_minutes
              : null;
            const afterMinutes = typeof receipt?.after_minutes === 'number'
              ? receipt.after_minutes
              : (typeof adjustedMember?.time_balance_minutes === 'number'
                ? adjustedMember.time_balance_minutes
                : null);

            return {
              target,
              operationId,
              ok: true,
              replayed,
              adjustedMember,
              receipt,
              beforeMinutes,
              afterMinutes,
            };
          } catch (rpcErr) {
            console.warn('[bulk-time-credit] member RPC warning:', rpcErr?.message || rpcErr);
            return {
              target,
              operationId,
              ok: false,
              error: 'Card Time Credit Failed',
            };
          }
        }),
      );

      for (const outcome of batchOutcomes) {
        const { target, operationId } = outcome;
        if (!outcome.ok) {
          failedCount += 1;
          results.push({
            member_id: target.member_id,
            player_name: target.player_name,
            table_number: target.table_number,
            operation_id: operationId,
            status: 'failed',
            error: outcome.error,
          });
          continue;
        }

        for (const tNum of target.tables) {
          affectedTablesSet.add(tNum);
        }

        if (outcome.replayed) {
          replayedCount += 1;
        } else {
          creditedCount += 1;
          totalMinutesCredited += minutes;
          for (const tNum of target.tables) {
            tablesToBroadcast.add(tNum);
          }

          if (outcome.adjustedMember?.user_id) {
            const beforeMins = outcome.beforeMinutes ?? Math.max(0, (outcome.afterMinutes ?? minutes) - minutes);
            const afterMins = outcome.afterMinutes ?? (beforeMins + minutes);
            notificationsToInsert.push({
              venue_id: venueId,
              player_id: outcome.adjustedMember.user_id,
              notification_type: 'custom',
              channel: 'in_app',
              title: 'Card Time Credit Applied',
              message: `You Received +${minutes}m Card Time (${formatHoursMinutes(beforeMins)} -> ${formatHoursMinutes(afterMins)}).`,
              status: 'sent',
              sent_at: nowIso,
              metadata: {
                sub_type: 'card_time_adjusted',
                event_type: 'bulk_card_time_credit',
                batch_operation_id: batchOperationId,
                receipt_id: outcome.receipt?.id || null,
                member_id: target.member_id,
                delta_minutes: minutes,
                before_minutes: beforeMins,
                after_minutes: afterMins,
                kind: 'manual',
              },
            });
          }
        }

        results.push({
          member_id: target.member_id,
          player_name: target.player_name,
          table_number: target.table_number,
          operation_id: operationId,
          status: outcome.replayed ? 'replayed' : 'credited',
          receipt_id: outcome.receipt?.id || null,
          before_minutes: outcome.beforeMinutes,
          after_minutes: outcome.afterMinutes,
        });
      }
    }

    const affectedTables = Array.from(affectedTablesSet).sort((a, b) => a - b);

    // Bounded (800ms) real-time table tablet sync for every table with fresh credits
    if (tablesToBroadcast.size > 0) {
      try {
        const broadcastPromises = Array.from(tablesToBroadcast).map((tNum) =>
          Promise.resolve(
            broadcastTableSync({
              venueId,
              tableNumber: tNum,
              reason: 'member_card_time_updated',
            }),
          ),
        );
        let syncTimer;
        try {
          await Promise.race([
            Promise.allSettled(broadcastPromises),
            new Promise((resolve) => {
              syncTimer = setTimeout(resolve, 800);
              if (syncTimer && typeof syncTimer.unref === 'function') syncTimer.unref();
            }),
          ]);
        } finally {
          if (syncTimer) clearTimeout(syncTimer);
        }
      } catch (syncErr) {
        console.warn('[bulk-time-credit] table sync warning:', syncErr?.message || syncErr);
      }
    }

    // Best-effort linked-player notifications (never fails the bulk response)
    if (notificationsToInsert.length > 0) {
      try {
        const { error: notifErr } = await supabase
          .from('commander_notifications')
          .insert(notificationsToInsert)
          .then((r) => r, () => ({ error: null }));
        if (notifErr) {
          console.warn('[bulk-time-credit] linked player notification warning:', notifErr.message || notifErr);
        }
      } catch (notifEx) {
        console.warn('[bulk-time-credit] linked player notification error:', notifEx?.message || notifEx);
      }
    }

    // Immutable audit trail entry via logAction (handles email/password owners
    // without violating commander_audit_logs_staff_id_fkey; never fails committed credits)
    try {
      await logAction(
        { action: 'bulk_card_time_credit', category: 'cashier' },
        {
          venueId,
          staffId: actorStaffId,
          userId: actorStaff?.user_id || actorStaff?.linked_user_id || null,
          targetType: 'venue',
          targetId: String(venueId),
          targetName: tableNumber !== null ? `Table ${tableNumber}` : 'All Active Tables',
          status: failedCount > 0 && creditedCount === 0 && replayedCount === 0 ? 'failure' : 'success',
          metadata: {
            category_detail: 'cashier',
            batch_operation_id: batchOperationId,
            minutes,
            reason: effectiveReason,
            table_number: tableNumber,
            credited_count: creditedCount,
            replayed_count: replayedCount,
            failed_count: failedCount,
            skipped_walkin_count: skippedWalkinCount,
            skipped_ineligible_count: skippedIneligibleCount,
            total_minutes_credited: totalMinutesCredited,
            affected_tables: affectedTables,
          },
          req,
        },
      );
    } catch (auditEx) {
      console.warn('[bulk-time-credit] audit log error:', auditEx?.message || auditEx);
    }

    return res.status(200).json({
      success: true,
      data: {
        batch_operation_id: batchOperationId,
        minutes,
        reason: effectiveReason,
        table_number: tableNumber,
        credited_count: creditedCount,
        replayed_count: replayedCount,
        failed_count: failedCount,
        skipped_walkin_count: skippedWalkinCount,
        skipped_ineligible_count: skippedIneligibleCount,
        total_minutes_credited: totalMinutesCredited,
        affected_tables: affectedTables,
        results,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] members/bulk-time-credit:', err?.code || 'error');
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
