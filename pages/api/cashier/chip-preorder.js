// @ts-check
/**
 * Pre-Order Chips / Digital Rebuy Queue API
 * GET   /api/commander/cashier/chip-preorder  - List active/recent chip pre-orders
 *       ?member_id=<uuid> lists one member's orders by id; add
 *       include_name_matches=1 for orders recorded with NO member that carry
 *       the member record's own name (no name is needed in the address;
 *       each order then carries matched_by: 'member' | 'name')
 * POST  /api/commander/cashier/chip-preorder  - Create a new chip pre-order / digital rebuy
 * PATCH /api/commander/cashier/chip-preorder  - Transition stage: requested -> racked -> delivered -> cancelled
 *
 * Persisted in REAL `commander_floor_calls` table (`reason: 'chip_fill'`,
 * structured JSON metadata prefixed by `[CHIP_PREORDER]` in `description`,
 * real status mapping: requested->pending, racked->acknowledged, delivered->resolved, cancelled->cancelled).
 *
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardCageSecondFactor, guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { checkCashierMemberInflowEligibility } from '../../../src/lib/commander/cashier/cashierInflowGuards';
import {
  CHIP_PREORDER_STAGES, MAX_PREORDER_TOTAL, computeDenominationTotal, normalizeDenominations, normalizePreorderMemberId,
  summarizePreorders, validateChipPreorderTransition,
} from '../../../src/lib/commander/chipPreorderRules';
import { ledgerNameKey, memberNamesToMatch, readOptionalPlayerName } from './title31';
import * as commanderAudit from '../../../src/lib/commander/audit';

/** @param {Record<string, any>} payload */
async function logAudit(payload) {
  try {
    if (typeof commanderAudit.logAudit === 'function') {
      return await commanderAudit.logAudit(/** @type {any} */ (payload));
    }
  } catch { /* legacy unit test mock without logAudit */ }
  try {
    if (typeof commanderAudit.logAction === 'function') {
      return await commanderAudit.logAction(
        { action: payload.action, category: payload.actionCategory },
        payload,
      );
    }
  } catch { /* non-blocking */ }
  return null;
}

const PREORDER_PREFIX = '[CHIP_PREORDER] ';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export { CHIP_PREORDER_STAGES, computeDenominationTotal, normalizeDenominations, normalizePreorderMemberId, validateChipPreorderTransition };

/** @type {Readonly<Record<string, string>>} */
const STAGE_TO_DB_STATUS = Object.freeze({
  requested: 'pending',
  racked: 'acknowledged',
  delivered: 'resolved',
  cancelled: 'cancelled',
});

/** @type {Readonly<Record<string, string>>} */
const DB_STATUS_TO_STAGE = Object.freeze({
  pending: 'requested',
  acknowledged: 'racked',
  en_route: 'racked',
  resolved: 'delivered',
  cancelled: 'cancelled',
});

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/chip-preorder');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function serializeChipPreorderDescription(meta) {
  return `${PREORDER_PREFIX}${JSON.stringify({
    call_type: 'chip_runner',
    stage: meta.stage || 'requested',
    player_name: String(meta.player_name || 'Player').trim().slice(0, 80),
    // 2026-12-17: who the order is for, by id. A name is not an identity.
    member_id: normalizePreorderMemberId(meta.member_id),
    seat_number: meta.seat_number != null ? Number(meta.seat_number) : null,
    waitlist_id: meta.waitlist_id ? String(meta.waitlist_id).trim().slice(0, 64) : null,
    denominations: normalizeDenominations(meta.denominations),
    total_amount: Number(meta.total_amount) || computeDenominationTotal(meta.denominations),
    notes: String(meta.notes || '').trim().slice(0, 180),
  })}`;
}

export function parseChipPreorderRow(row) {
  if (!row || typeof row !== 'object') return null;
  const rawDesc = String(row.description || '');
  if (!rawDesc.startsWith(PREORDER_PREFIX)) return null;

  /** @type {Record<string, any>} */
  let payload = {};
  try {
    payload = JSON.parse(rawDesc.slice(PREORDER_PREFIX.length));
  } catch {
    return null;
  }

  const stage =
    CHIP_PREORDER_STAGES.includes(payload.stage)
      ? payload.stage
      : DB_STATUS_TO_STAGE[row.status] || 'requested';

  const denominations = normalizeDenominations(payload.denominations);
  const totalAmount = Number(payload.total_amount) || computeDenominationTotal(denominations);

  return {
    id: row.id,
    venue_id: row.venue_id,
    call_type: 'chip_runner',
    table_number: row.table_number ?? null,
    seat_number: payload.seat_number ?? null,
    waitlist_id: payload.waitlist_id || null,
    player_name: payload.player_name || 'Player',
    member_id: normalizePreorderMemberId(payload.member_id),
    denominations,
    total_amount: totalAmount,
    notes: payload.notes || '',
    stage,
    status: row.status || STAGE_TO_DB_STATUS[stage],
    priority: row.priority || 'high',
    called_by: row.called_by || null,
    responded_by: row.responded_by || null,
    responded_at: row.responded_at || null,
    resolution: row.resolution || null,
    created_at: row.created_at,
  };
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (!['GET', 'POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
      timer.flush();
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
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Chip Pre-Orders')) {
      timer.flush();
      return;
    }
    // Cage money asks for the second factor when the role's policy row is ON
    // (all Commander rows installed OFF; 2026-12-11, security lane X3).
    if (req.method !== 'GET' && !(await guardCageSecondFactor(req, res, staff))) return;

    const rawVenueId =
      req.method === 'GET' ? (req.query?.venue_id ?? staff.venue_id) : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const includeHistory = String(req.query?.include_history || '') === '1';

      // One member's orders by id (2026-12-17). The pickup banner used to load
      // the room's queue and match the selected player by name alone.
      const memberRequested = req.query?.member_id !== undefined;
      const memberId = memberRequested ? normalizePreorderMemberId(req.query.member_id) : null;
      if (memberRequested && !memberId) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Member ID Is Required' },
        });
      }
      const includeNameMatches = memberRequested && String(req.query?.include_name_matches || '') === '1';
      // The names come from the member RECORD, read by id, so the pickup
      // lookup needs no name in the request address. A `player_name` an older
      // client still sends is one more name to match, and is optional.
      let wantedNames = { names: [], keys: new Set() };
      if (includeNameMatches) {
        const supplied = readOptionalPlayerName(req.query?.player_name, 80);
        if (!supplied.ok) {
          timer.flush();
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Invalid Player Name' },
          });
        }
        const { data: memberRecord, error: memberErr } = await supabase
          .from('commander_members')
          .select('id, venue_id, first_name, last_name')
          .eq('id', memberId)
          .maybeSingle();
        if (memberErr) {
          console.error('[cashier/chip-preorder] Member lookup error:', memberErr.message);
          timer.flush();
          return res.status(503).json({
            success: false,
            error: { code: 'MEMBER_CHECK_UNAVAILABLE', message: 'Could Not Verify The Member, Try Again' },
          });
        }
        if (!memberRecord || String(memberRecord.venue_id) !== String(venueId)) {
          timer.flush();
          return res.status(404).json({
            success: false,
            error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found For This Room' },
          });
        }
        wantedNames = memberNamesToMatch(memberRecord, supplied.name);
      }

      const listOrders = (onlyMember) => {
        let query = supabase
          .from('commander_floor_calls')
          .select(
            'id, venue_id, table_number, reason, description, priority, status, called_by, responded_by, responded_at, resolution, created_at'
          )
          .eq('venue_id', venueId)
          .eq('reason', 'chip_fill')
          // The description is JSON.stringify output, so the member key appears
          // exactly like this; the id is a validated UUID.
          .like('description', onlyMember ? `${PREORDER_PREFIX}%"member_id":"${onlyMember}"%` : `${PREORDER_PREFIX}%`)
          .order('created_at', { ascending: false })
          .limit(100);
        if (!includeHistory) {
          query = query.in('status', ['pending', 'acknowledged', 'en_route']);
        }
        return query;
      };

      let rows;
      let listErr;
      if (memberRequested) {
        const own = await listOrders(memberId);
        listErr = own.error;
        rows = (own.data || []).map((row) => ({ row, matched_by: 'member' }));
        if (!listErr && includeNameMatches) {
          const all = await listOrders(null);
          listErr = all.error;
          rows = rows.concat((all.data || []).map((row) => ({ row, matched_by: 'name' })));
        }
      } else {
        const all = await listOrders(null);
        listErr = all.error;
        rows = (all.data || []).map((row) => ({ row, matched_by: null }));
      }
      if (listErr) {
        console.error('[cashier/chip-preorder] List error:', listErr.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Chip Pre-Order Queue' },
        });
      }

      const orders = rows
        .map(({ row, matched_by }) => {
          const order = parseChipPreorderRow(row);
          if (!order) return null;
          if (matched_by === 'member') return order.member_id === memberId ? { ...order, matched_by } : null;
          // An order recorded for a member by id is never a name match: it is
          // this member's (listed above) or another member's.
          if (matched_by === 'name') {
            return !order.member_id && wantedNames.keys.has(ledgerNameKey(order.player_name))
              ? { ...order, matched_by }
              : null;
          }
          return order;
        })
        .filter(Boolean);
      const summary = summarizePreorders(orders);

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          orders,
          summary,
        },
      });
    }

    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const playerName = String(body.player_name || '').trim();
      if (!playerName) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Player Name Is Required' },
        });
      }

      // Optional: the member the order is for. Stored only after the room's
      // member record confirms it; a failed lookup is a refusal, never a guess.
      let memberId = null;
      if (body.member_id !== undefined && body.member_id !== null && body.member_id !== '') {
        memberId = normalizePreorderMemberId(body.member_id);
        if (!memberId) {
          timer.flush();
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid Member ID Is Required' },
          });
        }
        const { data: memberRow, error: memberErr } = await supabase
          .from('commander_members')
          .select('id, venue_id')
          .eq('id', memberId)
          .maybeSingle();
        if (memberErr) {
          console.error('[cashier/chip-preorder] Member lookup error:', memberErr.message);
          timer.flush();
          return res.status(503).json({
            success: false,
            error: { code: 'MEMBER_CHECK_UNAVAILABLE', message: 'Could Not Verify The Member, Try Again' },
          });
        }
        if (!memberRow || String(memberRow.venue_id) !== String(venueId)) {
          timer.flush();
          return res.status(404).json({
            success: false,
            error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found For This Room' },
          });
        }
      }

      let userId = null;
      if (body.user_id !== undefined && body.user_id !== null && body.user_id !== '') {
        userId = normalizePreorderMemberId(body.user_id);
        if (!userId) {
          timer.flush();
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid User ID Is Required' },
          });
        }
      }

      const denominations = normalizeDenominations(body.denominations);
      const computedTotal = computeDenominationTotal(denominations);
      const explicitTotal = Number(body.total_amount) || 0;
      const totalAmount = computedTotal > 0 ? computedTotal : explicitTotal;

      if (!Number.isFinite(totalAmount) || totalAmount <= 0 || totalAmount > MAX_PREORDER_TOTAL) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Chip Denomination Breakdown Or Positive Amount Is Required' },
        });
      }

      if (memberId || userId) {
        const rgVerdict = await checkCashierMemberInflowEligibility(supabase, {
          venueId,
          memberId,
          userId,
          amount: totalAmount,
        });
        if (!rgVerdict.ok) {
          timer.flush();
          return res.status(rgVerdict.status).json(rgVerdict.body);
        }
      }

      const tableNumber = body.table_number != null && body.table_number !== '' ? parseInt(body.table_number, 10) : 0;
      const seatNumber = body.seat_number != null && body.seat_number !== '' ? parseInt(body.seat_number, 10) : null;

      const description = serializeChipPreorderDescription({
        stage: 'requested',
        player_name: playerName,
        member_id: memberId,
        seat_number: Number.isInteger(seatNumber) && seatNumber > 0 ? seatNumber : null,
        waitlist_id: body.waitlist_id || null,
        denominations,
        total_amount: totalAmount,
        notes: body.notes || '',
      });

      const { data: created, error: insErr } = await supabase
        .from('commander_floor_calls')
        .insert({
          venue_id: venueId,
          table_number: Number.isInteger(tableNumber) && tableNumber >= 0 ? tableNumber : 0,
          reason: 'chip_fill',
          description,
          priority: totalAmount >= 1000 ? 'urgent' : 'high',
          status: STAGE_TO_DB_STATUS.requested,
          called_by: staff.display_name || staff.name || 'Cage Staff',
        })
        .select(
          'id, venue_id, table_number, reason, description, priority, status, called_by, responded_by, responded_at, resolution, created_at'
        )
        .maybeSingle();

      if (insErr || !created) {
        console.error('[cashier/chip-preorder] Insert error:', insErr?.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Create Chip Pre-Order' },
        });
      }

      await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'create_chip_preorder',
        actionCategory: 'admin',
        targetType: 'commander_floor_calls',
        targetId: String(created.id),
        targetName: playerName,
        changes: {
          member_id: memberId,
          table_number: tableNumber,
          total_amount: totalAmount,
          stage: 'requested',
        },
        req,
      });

      timer.flush();
      return res.status(201).json({
        success: true,
        data: {
          order: parseChipPreorderRow(created),
        },
        message: 'Chip Pre-Order Queued For Cage Rack',
      });
    }

    // PATCH - stage transition
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const orderId = String(body.id || body.order_id || '').trim();
    const nextStage = String(body.stage || '').trim().toLowerCase();

    if (!orderId || !UUID_RE.test(orderId)) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Chip Pre-Order ID Is Required' },
      });
    }

    const { data: existing, error: fetchErr } = await supabase
      .from('commander_floor_calls')
      .select(
        'id, venue_id, table_number, reason, description, priority, status, called_by, responded_by, responded_at, resolution, created_at'
      )
      .eq('id', orderId)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (fetchErr) {
      console.error('[cashier/chip-preorder] Lookup error:', fetchErr.message);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Chip Pre-Order' },
      });
    }
    if (!existing) {
      timer.flush();
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Chip Pre-Order Not Found' },
      });
    }

    const currentOrder = parseChipPreorderRow(existing);
    if (!currentOrder) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_RECORD', message: 'Floor Call Is Not A Chip Pre-Order' },
      });
    }

    const check = validateChipPreorderTransition(currentOrder.stage, nextStage);
    if (!check.ok) {
      timer.flush();
      return res.status(409).json({
        success: false,
        error: { code: 'INVALID_TRANSITION', message: check.error },
      });
    }

    const nextDescription = serializeChipPreorderDescription({
      ...currentOrder,
      stage: nextStage,
    });

    /** @type {Record<string, any>} */
    const updates = {
      status: STAGE_TO_DB_STATUS[nextStage],
      description: nextDescription,
      // responded_by is a uuid column: a staff NAME here failed every stage
      // change with 22P02, so Mark Racked / Deliver / Cancel all answered 500
      // (QA 2026-12-07). The staff id goes in; the name is in the description.
      responded_by: UUID_RE.test(String(staff?.id || '')) ? staff.id : null,
      responded_at: new Date().toISOString(),
    };
    if (nextStage === 'delivered' || nextStage === 'cancelled') {
      updates.resolution =
        // 2026-12-10 (CMD-J): bounded (was any length).
        String(body.resolution || '').trim().slice(0, 500) ||
        (nextStage === 'delivered' ? 'Chips Delivered To Player' : 'Pre-Order Cancelled');
    }

    const { data: updated, error: updErr } = await supabase
      .from('commander_floor_calls')
      .update(updates)
      .eq('id', orderId)
      .eq('venue_id', venueId)
      .eq('status', existing.status)
      .select(
        'id, venue_id, table_number, reason, description, priority, status, called_by, responded_by, responded_at, resolution, created_at'
      )
      .maybeSingle();

    if (updErr) {
      console.error('[cashier/chip-preorder] Update error:', updErr.message);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Chip Pre-Order Stage' },
      });
    }

    if (!updated) {
      timer.flush();
      return res.status(409).json({
        success: false,
        error: {
          code: 'CONCURRENT_MODIFICATION',
          message: 'Chip Pre-Order Status Changed Concurrently. Please Refresh And Try Again',
        },
      });
    }

    await logAudit({
      venueId,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'transition_chip_preorder_stage',
      actionCategory: 'admin',
      targetType: 'commander_floor_calls',
      targetId: String(orderId),
      targetName: currentOrder.player_name,
      changes: {
        stage: { old: currentOrder.stage, new: nextStage },
        total_amount: currentOrder.total_amount,
      },
      req,
    });

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        order: parseChipPreorderRow(updated),
      },
      message: `Chip Pre-Order Marked As ${nextStage.charAt(0).toUpperCase() + nextStage.slice(1)}`,
    });
  } catch (/** @type {any} */ err) {
    try {
      reportApiError(err, req);
    } catch (/** @type {any} */ _loggingErr) {
      console.warn('[cashier/chip-preorder] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
