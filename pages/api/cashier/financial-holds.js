/**
 * Delinquent Marker, NSF / Returned-ACH & Chargeback Cage Holds API (P2-10)
 * GET   /api/commander/cashier/financial-holds - List venue financial holds
 * POST  /api/commander/cashier/financial-holds - Create active hold + flag commander_members.payment_hold
 * PATCH /api/commander/cashier/financial-holds - Settle, offset, or dual-custody waive hold
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { CASHIER_ROLES, SUPERVISOR_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { refuseWithoutDualCustody, resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';
import {
  VALID_FINANCIAL_HOLD_TYPES,
  VALID_FINANCIAL_HOLD_RESOLUTIONS,
} from '../../../src/lib/commander/financialHolds';
import { logAudit } from '../../../src/lib/commander/audit';

const HOLD_ROLES = [...new Set([...SUPERVISOR_ROLES, ...CASHIER_ROLES])];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/financial-holds');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST' || req.method === 'PATCH') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, HOLD_ROLES, 'Financial Holds')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const venueId = Number(req.query?.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Financial Holds')) return;

      const status = req.query?.status ? String(req.query.status).trim().toLowerCase() : null;
      const memberId = req.query?.member_id ? String(req.query.member_id).trim() : null;
      const playerId = req.query?.player_id ? String(req.query.player_id).trim() : null;
      const limit = Math.min(Math.max(parseInt(req.query?.limit, 10) || 100, 1), 300);

      let q = supabase
        .from('commander_financial_holds')
        .select('*')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (status && status !== 'all') q = q.eq('status', status);
      if (memberId && UUID_RE.test(memberId)) q = q.eq('member_id', memberId);
      if (playerId && UUID_RE.test(playerId)) q = q.eq('player_id', playerId);

      const { data: rows, error } = await q;
      if (error) throw error;

      const holds = [...(Array.isArray(rows) ? rows : [])].sort((a, b) => {
        const aAct = a?.status === 'active' ? 0 : 1;
        const bAct = b?.status === 'active' ? 0 : 1;
        if (aAct !== bAct) return aAct - bAct;
        return String(b?.created_at || '').localeCompare(String(a?.created_at || ''));
      });

      return res.status(200).json({
        success: true,
        data: {
          holds,
          active_count: holds.filter((h) => h?.status === 'active').length,
        },
      });
    }

    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const venueId = Number(body.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Financial Hold')) return;

      const holdType = String(body.hold_type || '').trim().toLowerCase();
      if (!VALID_FINANCIAL_HOLD_TYPES.includes(holdType)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `Hold Type Must Be One Of: ${VALID_FINANCIAL_HOLD_TYPES.join(', ')}`,
          },
        });
      }

      const memberId = body.member_id && UUID_RE.test(String(body.member_id).trim())
        ? String(body.member_id).trim()
        : null;
      let playerId = body.player_id && UUID_RE.test(String(body.player_id).trim())
        ? String(body.player_id).trim()
        : null;

      if (!memberId && !playerId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Member ID Or Player ID Is Required To Place A Financial Hold' },
        });
      }

      const rawAmountCents = body.amount_cents !== undefined
        ? Math.round(Number(body.amount_cents))
        : Math.round((Number(body.amount) || 0) * 100);
      if (!Number.isInteger(rawAmountCents) || rawAmountCents < 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Amount Must Be A Non-Negative Value' },
        });
      }

      const reason = String(body.reason || '').trim().slice(0, 500);
      if (!reason) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Hold Reason Is Required' },
        });
      }

      let resolvedMemberId = memberId;
      if (resolvedMemberId) {
        const { data: memRow, error: memErr } = await supabase
          .from('commander_members')
          .select('id, venue_id, user_id')
          .eq('id', resolvedMemberId)
          .maybeSingle();
        if (memErr) throw memErr;
        if (!memRow || Number(memRow.venue_id) !== venueId) {
          return res.status(404).json({
            success: false,
            error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found At This Venue' },
          });
        }
        if (!playerId && memRow.user_id) playerId = String(memRow.user_id);
      } else if (playerId) {
        const { data: memByUser, error: memUserErr } = await supabase
          .from('commander_members')
          .select('id, venue_id')
          .eq('venue_id', venueId)
          .eq('user_id', playerId)
          .limit(1)
          .maybeSingle();
        if (memUserErr) throw memUserErr;
        if (memByUser?.id) resolvedMemberId = memByUser.id;
      }

      const staffUuid = staff.id && UUID_RE.test(String(staff.id)) ? String(staff.id) : null;
      const { data: created, error: insErr } = await supabase
        .from('commander_financial_holds')
        .insert({
          venue_id: venueId,
          member_id: resolvedMemberId,
          player_id: playerId,
          hold_type: holdType,
          amount_cents: rawAmountCents,
          status: 'active',
          source_ref: body.source_ref ? String(body.source_ref).trim().slice(0, 120) : null,
          reason,
          created_by_staff_id: staffUuid,
        })
        .select('*')
        .maybeSingle();

      if (insErr) throw insErr;

      if (resolvedMemberId) {
        const { error: flagErr } = await supabase
          .from('commander_members')
          .update({
            payment_hold: true,
            payment_hold_reason: reason,
          })
          .eq('id', resolvedMemberId)
          .eq('venue_id', venueId);
        if (flagErr) throw flagErr;
      }

      await logAudit({
        venueId,
        staffId: staffUuid,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'financial_hold_created',
        actionCategory: 'cashier',
        targetType: 'commander_financial_holds',
        targetId: created?.id || resolvedMemberId || playerId,
        changes: {
          hold_type: holdType,
          amount_cents: rawAmountCents,
          reason,
          member_id: resolvedMemberId,
        },
        req,
      });

      return res.status(201).json({
        success: true,
        data: {
          hold: created,
          member_payment_hold: Boolean(resolvedMemberId),
        },
      });
    }

    // PATCH: Settle, offset_at_cage, or waived_dual_custody
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const holdId = String(body.hold_id || body.id || '').trim();
    const nextStatus = String(body.status || '').trim().toLowerCase();
    const resolutionNotes = body.resolution_notes ? String(body.resolution_notes).trim().slice(0, 1000) : null;

    if (!UUID_RE.test(holdId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Financial Hold ID Required' },
      });
    }
    if (!VALID_FINANCIAL_HOLD_RESOLUTIONS.includes(nextStatus)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `Resolution Status Must Be One Of: ${VALID_FINANCIAL_HOLD_RESOLUTIONS.join(', ')}`,
        },
      });
    }

    const { data: existing, error: fetchErr } = await supabase
      .from('commander_financial_holds')
      .select('*')
      .eq('id', holdId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Financial Hold Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, existing, 'Financial Hold')) return;

    const resolvedActor = await resolveApprovingStaff(req, staff);
    if (resolvedActor.error) {
      return res.status(resolvedActor.error.status).json({
        success: false,
        error: { code: 'INVALID_OVERRIDE', message: resolvedActor.error.message },
      });
    }
    const actorStaff = resolvedActor.staff || staff;
    const approvalMeta = {};

    if (nextStatus === 'waived_dual_custody') {
      const refused = await refuseWithoutDualCustody(supabase, res, {
        venueId: existing.venue_id,
        amount: Math.round(Number(existing.amount_cents || 0)) / 100,
        actorStaff,
        terminalStaff: staff,
        req,
        forceDualCustody: true,
        what: 'Waiving A Cashier Financial Hold',
        approvalOut: approvalMeta,
      });
      if (refused) return;
    }

    const nowIso = new Date().toISOString();
    const resolverUuid = actorStaff?.id && UUID_RE.test(String(actorStaff.id)) ? String(actorStaff.id) : null;
    const dualUuid = approvalMeta.approver_id && UUID_RE.test(String(approvalMeta.approver_id))
      ? String(approvalMeta.approver_id)
      : null;

    const { data: updated, error: updErr } = await supabase
      .from('commander_financial_holds')
      .update({
        status: nextStatus,
        resolved_by_staff_id: resolverUuid,
        dual_custody_staff_id: dualUuid,
        resolution_notes: resolutionNotes,
        resolved_at: nowIso,
      })
      .eq('id', holdId)
      .eq('venue_id', existing.venue_id)
      .select('*')
      .maybeSingle();

    if (updErr) throw updErr;

    let remainingActiveCount = 0;
    if (existing.member_id) {
      const { data: remainingRows, error: remErr } = await supabase
        .from('commander_financial_holds')
        .select('id')
        .eq('venue_id', existing.venue_id)
        .eq('member_id', existing.member_id)
        .eq('status', 'active')
        .limit(10);
      if (remErr) throw remErr;
      remainingActiveCount = Array.isArray(remainingRows) ? remainingRows.length : 0;

      if (remainingActiveCount === 0) {
        const { error: clearErr } = await supabase
          .from('commander_members')
          .update({
            payment_hold: false,
            payment_hold_reason: null,
          })
          .eq('id', existing.member_id)
          .eq('venue_id', existing.venue_id);
        if (clearErr) throw clearErr;
      }
    }

    await logAudit({
      venueId: existing.venue_id,
      staffId: resolverUuid,
      userId: actorStaff?.user_id || actorStaff?.linked_user_id || null,
      actorType: 'staff',
      action: `financial_hold_${nextStatus}`,
      actionCategory: 'cashier',
      targetType: 'commander_financial_holds',
      targetId: holdId,
      changes: {
        status: nextStatus,
        resolution_notes: resolutionNotes,
        dual_custody_approver_id: dualUuid,
        member_payment_hold_cleared: existing.member_id ? remainingActiveCount === 0 : false,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      data: {
        hold: updated,
        remaining_active_holds: remainingActiveCount,
        member_payment_hold_cleared: existing.member_id ? remainingActiveCount === 0 : false,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.warn('[cashier/financial-holds] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Process Financial Hold Request' },
      });
    }
  }
}
