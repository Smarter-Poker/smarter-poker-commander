/**
 * Server-Side Print & Reprint Audit Trail API
 *
 * POST /api/commander/print-jobs/audit
 *   Records a thermal print, reprint, void slip, cash-drawer no-sale kick, or
 *   Cage Z-Tape into the hash-chained `commander_audit_logs` ledger and returns
 *   the authoritative monotonic `reprint_number` for any `receipt_key`.
 *
 * GET  /api/commander/print-jobs/audit?receipt_key=&member_id=&limit=
 *   Returns authoritative reprint count for a receipt key and recent print audit
 *   history scoped strictly to the authenticated staff venue.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { CASHIER_ROLES, CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';

const PRINT_AUDIT_DESK_ROLES = Object.freeze([...CASHIER_VIEW_ROLES, 'brush']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('print-jobs/audit');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_ACTIONS = Object.freeze({
  print: 'receipt_print',
  reprint: 'receipt_reprint',
  void_slip: 'receipt_void_print',
  drawer_kick: 'cash_drawer_no_sale_kick',
  z_tape: 'cage_z_tape_print',
  calibration: 'printer_calibration_print',
  test_slip: 'printer_test_slip_print',
});
const ALL_PRINT_AUDIT_ACTIONS = Object.freeze(Object.values(VALID_ACTIONS));
const PRINT_AUDIT_DB_CATEGORY = normalizeAuditCategory('print');

function sanitizeShort(value, maxLen = 120) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, PRINT_AUDIT_DESK_ROLES, 'Print Audit Trail')) return;

    const venueId = Number(staff.venue_id);
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue Could Not Be Resolved For This Session' },
      });
    }

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const receiptKey = sanitizeShort(req.query.receipt_key, 120);
      const memberId = sanitizeShort(req.query.member_id, 80);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 25));

      if (receiptKey) {
        const { count, error } = await supabase
          .from('commander_audit_logs')
          .select('id', { count: 'exact', head: true })
          .eq('venue_id', venueId)
          .eq('action_category', PRINT_AUDIT_DB_CATEGORY)
          .eq('action', 'receipt_reprint')
          .eq('target_id', receiptKey);

        if (error) {
          return res.status(500).json({
            success: false,
            error: { code: 'DB_ERROR', message: 'Failed To Query Reprint Counter' },
          });
        }
        return res.status(200).json({
          success: true,
          data: {
            receipt_key: receiptKey,
            reprint_count: Number(count) || 0,
            next_reprint_number: (Number(count) || 0) + 1,
          },
        });
      }

      let query = supabase
        .from('commander_audit_logs')
        .select('id, action, action_category, staff_id, user_id, target_type, target_id, metadata, created_at')
        .eq('venue_id', venueId)
        .eq('action_category', PRINT_AUDIT_DB_CATEGORY)
        .in('action', ALL_PRINT_AUDIT_ACTIONS)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (memberId) {
        query = query.contains('metadata', { member_id: memberId });
      }

      const { data, error } = await query;
      if (error) {
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Load Print Audit History' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { entries: data || [] },
      });
    }

    // POST
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const actionType = String(body.action_type || 'print').trim().toLowerCase();
    const auditAction = VALID_ACTIONS[actionType];
    if (!auditAction) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Print Audit Action Type' },
      });
    }
    if (actionType === 'drawer_kick' || actionType === 'z_tape') {
      if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Cage Drawer Kick Or Z-Tape Print Audit')) return;
    }

    const receiptKey = sanitizeShort(body.receipt_key || body.dedupe_key || '', 120)
      || `${actionType}:${Date.now()}`;
    const title = sanitizeShort(body.title || 'Thermal Receipt', 140);

    let reprintNumber = 0;
    if (actionType === 'reprint') {
      const { count, error: countErr } = await supabase
        .from('commander_audit_logs')
        .select('id', { count: 'exact', head: true })
        .eq('venue_id', venueId)
        .eq('action_category', PRINT_AUDIT_DB_CATEGORY)
        .eq('action', 'receipt_reprint')
        .eq('target_id', receiptKey);
      if (countErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Query Reprint Counter' },
        });
      }
      reprintNumber = (Number(count) || 0) + 1;
    }

    const actorName = sanitizeShort(staff.display_name || staff.name || 'Staff', 80);
    const metadata = {
      category_detail: 'print',
      actor_name: actorName,
      title,
      receipt_key: receiptKey,
      action_type: actionType,
      reprint_number: reprintNumber,
      player_name: sanitizeShort(body.player_name, 100) || null,
      member_id: sanitizeShort(body.member_id, 80) || null,
      amount: sanitizeShort(body.amount, 40) || null,
      printer_name: sanitizeShort(body.printer_name, 100) || null,
      transport: sanitizeShort(body.transport, 40) || null,
      failover_used: Boolean(body.failover_used),
      reason: sanitizeShort(body.reason, 200) || null,
      offline_queued_at: sanitizeShort(body.offline_queued_at, 40) || null,
      staff_role: sanitizeShort(staff.role || 'staff', 40),
    };

    const { error: insertErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staff.id || null,
      user_id: staff.user_id || null,
      actor_type: 'staff',
      action: auditAction,
      action_category: PRINT_AUDIT_DB_CATEGORY,
      target_type: 'receipt',
      target_id: receiptKey,
      metadata,
    });

    if (insertErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Record Print Audit Entry' },
      });
    }

    return res.status(201).json({
      success: true,
      data: {
        logged: true,
        receipt_key: receiptKey,
        action: auditAction,
        reprint_number: reprintNumber,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_e) { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
