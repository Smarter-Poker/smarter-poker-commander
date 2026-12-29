// @ts-check
/**
 * Cash-Game Chip-Runner Custody Pipeline API (P5-11)
 * GET   /api/commander/cashier/chip-runner
 * POST  /api/commander/cashier/chip-runner   (create requested ticket with idempotency key)
 * PATCH /api/commander/cashier/chip-runner   (advance 4-state custody machine)
 *
 * State Machine (`commander_chip_runner_tickets`):
 *   requested   -> picked_up   (Runner PIN verified)
 *   picked_up   -> cage_filled (Cage clerk records fill & links cash_transaction_id)
 *   cage_filled -> delivered   (Dealer / Floor confirms chips landed at seat)
 *   requested | picked_up -> cancelled (Audited cancel reason)
 *
 * Illegal transitions fail closed with HTTP 409 `INVALID_TRANSITION`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { CASHIER_ROLES, denyUnlessRole, hasRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import {
  ALLOWED_CHIP_RUNNER_TRANSITIONS,
  isValidChipRunnerTransition,
} from '../../../src/lib/commander/chipRunnerRules';

export { ALLOWED_CHIP_RUNNER_TRANSITIONS, isValidChipRunnerTransition };

const CHIP_RUNNER_ACCESS_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier', 'dealer', 'brush'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/chip-runner');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function timingSafePinMatch(expectedPin, providedPin) {
  const a = Buffer.from(String(expectedPin || '').trim());
  const b = Buffer.from(String(providedPin || '').trim());
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'PATCH') {
      res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CHIP_RUNNER_ACCESS_ROLES, 'Chip Runner Custody')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const venueId = Number(req.query?.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Chip Runner Custody')) return;

      let query = supabase
        .from('commander_chip_runner_tickets')
        .select('id, venue_id, table_number, seat_number, member_id, player_name, amount_dollars, currency, status, idempotency_key, requested_by, runner_staff_id, picked_up_at, cage_staff_id, cash_transaction_id, cage_filled_at, delivered_confirmed_by, delivered_at, cancelled_by, cancel_reason, cancelled_at, created_at, updated_at')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(100);

      const statusFilter = String(req.query?.status || '').trim().toLowerCase();
      if (statusFilter && Object.prototype.hasOwnProperty.call(ALLOWED_CHIP_RUNNER_TRANSITIONS, statusFilter)) {
        query = query.eq('status', statusFilter);
      }

      const { data, error } = await query;
      if (error) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Load Chip Runner Tickets' },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          tickets: Array.isArray(data) ? data : [],
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};

    if (req.method === 'POST') {
      const venueId = Number(body.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Chip Runner Custody')) return;

      const tableNumber = Number(body.table_number);
      const seatNumber = Number(body.seat_number);
      const amount = Math.round(Number(body.amount_dollars ?? body.amount) * 100) / 100;
      const memberId = body.member_id ? String(body.member_id).trim() : null;
      const playerName = String(body.player_name || '').trim().slice(0, 120) || 'Table Player';
      const idempotencyKey = String(req.headers['x-idempotency-key'] || body.idempotency_key || '').trim();

      if (!Number.isInteger(tableNumber) || tableNumber <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid table_number Is Required' },
        });
      }
      if (!Number.isInteger(seatNumber) || seatNumber <= 0 || seatNumber > 10) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid seat_number (1-10) Is Required' },
        });
      }
      if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Positive Amount Is Required' },
        });
      }
      if (!idempotencyKey || idempotencyKey.length < 8) {
        return res.status(400).json({
          success: false,
          error: { code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Idempotency Key (X-Idempotency-Key Or idempotency_key) Is Required' },
        });
      }

      // Replay check on idempotency key
      const { data: existing, error: existingErr } = await supabase
        .from('commander_chip_runner_tickets')
        .select('*')
        .eq('venue_id', venueId)
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();

      if (existingErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Verify Chip Runner Ticket Idempotency' },
        });
      }

      if (existing) {
        return res.status(200).json({
          success: true,
          idempotent_replay: true,
          data: existing,
        });
      }

      const nowIso = new Date().toISOString();
      const { data: created, error: insErr } = await supabase
        .from('commander_chip_runner_tickets')
        .insert({
          venue_id: venueId,
          table_number: tableNumber,
          seat_number: seatNumber,
          member_id: memberId,
          player_name: playerName,
          amount_dollars: amount,
          status: 'requested',
          idempotency_key: idempotencyKey,
          requested_by: staff.id ? String(staff.id) : null,
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('*')
        .maybeSingle();

      if (insErr || !created) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Create Chip Runner Ticket' },
        });
      }

      try {
        await logAction(
          { action: 'chip_runner_requested', category: 'cashier' },
          {
            venueId,
            staffId: staff.id || null,
            actorType: 'staff',
            targetType: 'chip_runner_ticket',
            targetId: String(created.id),
            metadata: { table_number: tableNumber, seat_number: seatNumber, amount_dollars: amount, member_id: memberId },
          },
        );
      } catch {
        // non-fatal
      }

      return res.status(201).json({ success: true, data: created });
    }

    // PATCH: State transitions
    const ticketId = String(body.ticket_id || body.id || '').trim();
    const nextStatus = String(body.next_status || body.status || '').trim().toLowerCase();
    if (!ticketId || !nextStatus) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'ticket_id And next_status Are Required' },
      });
    }

    const { data: ticket, error: readErr } = await supabase
      .from('commander_chip_runner_tickets')
      .select('*')
      .eq('id', ticketId)
      .maybeSingle();

    if (readErr || !ticket) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Chip Runner Ticket Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, ticket, 'Chip Runner Custody')) return;

    if (!isValidChipRunnerTransition(ticket.status, nextStatus)) {
      return res.status(409).json({
        success: false,
        code: 'INVALID_TRANSITION',
        error: {
          code: 'INVALID_TRANSITION',
          message: `Cannot Transition Chip Runner Ticket From '${ticket.status}' To '${nextStatus}'`,
        },
        details: {
          current_status: ticket.status,
          requested_status: nextStatus,
          allowed_next: ALLOWED_CHIP_RUNNER_TRANSITIONS[ticket.status] || [],
        },
      });
    }

    const nowIso = new Date().toISOString();
    const patch = { status: nextStatus, updated_at: nowIso };

    if (nextStatus === 'picked_up') {
      const runnerPin = String(body.runner_pin || '').trim();
      const runnerStaffId = String(body.runner_staff_id || staff.id || '').trim();
      if (!runnerPin || !runnerStaffId) {
        return res.status(400).json({
          success: false,
          code: 'RUNNER_PIN_REQUIRED',
          error: { code: 'RUNNER_PIN_REQUIRED', message: 'Runner Staff ID And Verified PIN Are Required For Pickup' },
        });
      }
      const { data: runnerRow, error: pinErr } = await supabase
        .from('commander_staff')
        .select('id, venue_id, pin_code, is_active')
        .eq('id', runnerStaffId)
        .eq('venue_id', ticket.venue_id)
        .maybeSingle();

      if (pinErr || !runnerRow || runnerRow.is_active === false || !timingSafePinMatch(runnerRow.pin_code, runnerPin)) {
        return res.status(403).json({
          success: false,
          code: 'INVALID_RUNNER_PIN',
          error: { code: 'INVALID_RUNNER_PIN', message: 'Runner PIN Verification Failed' },
        });
      }
      patch.runner_staff_id = String(runnerRow.id);
      patch.picked_up_at = nowIso;
    } else if (nextStatus === 'cage_filled') {
      if (!hasRole(staff, CASHIER_ROLES)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Cage Clerk Role Required To Record Chip Runner Fill' },
        });
      }
      const cashTxId = String(body.cash_transaction_id || '').trim();
      if (!cashTxId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'cash_transaction_id Is Required For Cage Fill' },
        });
      }
      patch.cage_staff_id = staff.id ? String(staff.id) : null;
      patch.cash_transaction_id = cashTxId;
      patch.cage_filled_at = nowIso;
    } else if (nextStatus === 'delivered') {
      patch.delivered_confirmed_by = staff.id ? String(staff.id) : null;
      patch.delivered_at = nowIso;
    } else if (nextStatus === 'cancelled') {
      const cancelReason = String(body.cancel_reason || '').trim();
      if (cancelReason.length < 3) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'A Cancellation Reason Is Required' },
        });
      }
      patch.cancelled_by = staff.id ? String(staff.id) : null;
      patch.cancel_reason = cancelReason.slice(0, 300);
      patch.cancelled_at = nowIso;
    }

    const { data: updated, error: updErr } = await supabase
      .from('commander_chip_runner_tickets')
      .update(patch)
      .eq('id', ticketId)
      .eq('status', ticket.status)
      .select('*')
      .maybeSingle();

    if (updErr || !updated) {
      return res.status(409).json({
        success: false,
        code: 'CONCURRENT_MODIFICATION',
        error: { code: 'CONCURRENT_MODIFICATION', message: 'Ticket Status Changed Concurrently; Refresh And Retry' },
      });
    }

    try {
      await logAction(
        { action: `chip_runner_${nextStatus}`, category: 'cashier' },
        {
          venueId: ticket.venue_id,
          staffId: staff.id || null,
          actorType: 'staff',
          targetType: 'chip_runner_ticket',
          targetId: String(ticketId),
          metadata: {
            from_status: ticket.status,
            to_status: nextStatus,
            cash_transaction_id: patch.cash_transaction_id || null,
            cancel_reason: patch.cancel_reason || null,
          },
        },
      );
    } catch {
      // non-fatal
    }

    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Chip Runner Custody Request Failed' },
    });
  }
}
