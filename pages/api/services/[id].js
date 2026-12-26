/**
 * Commander Service Request API - GET/PATCH /api/commander/services/:id
 * Get or update a service request
 * Reference: Phase 2 - Service Requests
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardUser, getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { DEVICE_CREDENTIAL_HEADER, guardStaffOrTvRead } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_KDS_STATUSES = ['queued', 'prepping', 'ready', 'delivered', 'cancelled'];
const KDS_ALLOWED_TRANSITIONS = Object.freeze({
  queued: new Set(['prepping', 'ready', 'delivered', 'cancelled']),
  prepping: new Set(['ready', 'delivered', 'cancelled']),
  ready: new Set(['delivered', 'cancelled']),
  delivered: new Set([]),
  cancelled: new Set([]),
});

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('services/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const VALID_STATUSES = ['pending', 'acknowledged', 'in_progress', 'completed', 'cancelled'];

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Request ID Required' }
      });
    }

    switch (req.method) {
      case 'GET':
        return handleGet(req, res, id);
      case 'PATCH': {
        // 2026-07-25 audit fix: use the staff object resolved by the guard -
        // the old handlePatch re-queried commander_staff by sessionData.id,
        // which is undefined for owner sessions.
        // 2026-12-26 (#23): paired KDS TV/kiosk displays may also execute
        // KDS prep transitions & comp-first settlement within their venue.
        const isKdsDeviceOp = Boolean(
          req.headers?.[DEVICE_CREDENTIAL_HEADER]
          && !req.headers?.['x-staff-session']
          && (req.body?.kds_status !== undefined || req.body?.action === 'settle_tab')
        );
        const staff = isKdsDeviceOp
          ? await guardStaffOrTvRead(req, res, () => getSupabase())
          : await guardStaff(req, res);
        if (!staff) return;
        return handlePatch(req, res, id, staff);
      }
      case 'DELETE':
        // 2026-07-25 audit fix: allow the requesting player to cancel their
        // own service request (Bearer user), as the player UI expects.
        return handleDelete(req, res, id);
      default:
        return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
        });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, requestId) {
  try {
    // Require either verified staff session (venue-scoped) or authenticated player (owner-only)
    let staff = null;
    let user = null;
    try {
      const staffRes = await verifyStaffSession(req);
      if (!staffRes.error && staffRes.staff) staff = staffRes.staff;
    } catch { /* fall through to player auth */ }

    if (!staff) {
      try {
        user = await getUser(req, res);
      } catch { /* unauthenticated */ }
    }

    if (!staff && !user) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
      });
    }

    const { data: request, error } = await getSupabase()
      .from('commander_service_requests')
      .select(`
        *,
        commander_games (
          id,
          game_type,
          stakes,
          commander_tables!commander_games_table_id_fkey (
            table_number,
            table_name
          )
        ),
        commander_seats (
          seat_number
        ),
        commander_staff (
          id,
          role,
          profiles (
            display_name
          )
        )
      `)
      .eq('id', requestId)
      .maybeSingle();

    if (error) {
      console.warn('Commander service GET query error:', error.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Service Request' }
      });
    }

    if (!request) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Service Request Not Found' }
      });
    }

    if (staff) {
      if (denyCrossVenue(res, staff, request, 'Service Request')) return;
    } else if (!request.player_id || String(request.player_id) !== String(user.id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Can Only View Your Own Service Requests' }
      });
    }

    const safeRequest = staff
      ? request
      : (() => {
          const { notes: _staffNotes, ...rest } = request;
          return rest;
        })();

    return res.status(200).json({
      success: true,
      data: { request: safeRequest }
    });
  } catch (error) {
    console.warn('Commander service GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePatch(req, res, requestId, staff) {
  try {
    // 2026-07-25 audit fix: staff is the verified object from guardStaff -
    // no re-query by sessionData.id (undefined for owner sessions).
    if (!staff) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' }
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { status, assigned_to, notes, kds_status, action } = body;

    // Get current request
    const { data: request, error: fetchError } = await getSupabase()
      .from('commander_service_requests')
      .select('*')
      .eq('id', requestId)
      .maybeSingle();

    if (fetchError) {
      console.warn('Commander service PATCH fetch error:', fetchError.message || fetchError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Service Request' }
      });
    }

    if (!request) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Service Request Not Found' }
      });
    }

    // Fail-closed cross-venue write protection
    if (denyCrossVenue(res, staff, request, 'Service Request')) return;

    const hasStaffRow = Boolean(
      staff.id
      && !staff.isTvDevice
      && !(staff.role === 'owner' && staff.id === staff.user_id)
    );
    const nowIso = new Date().toISOString();

    // Item #23: Atomic Comp-First In-Seat F&B Tab Settlement
    if (action === 'settle_tab') {
      let resolvedMemberId = typeof body.member_id === 'string' && UUID_RE.test(body.member_id.trim())
        ? body.member_id.trim()
        : null;

      if (!resolvedMemberId && request.player_id && UUID_RE.test(String(request.player_id).trim())) {
        const { data: linkedMember, error: linkedErr } = await getSupabase()
          .from('commander_members')
          .select('id')
          .eq('venue_id', request.venue_id)
          .eq('user_id', String(request.player_id).trim())
          .maybeSingle();
        if (linkedErr) console.warn('[services/[id]] member link warning:', linkedErr.message);
        if (linkedMember?.id && UUID_RE.test(String(linkedMember.id))) {
          resolvedMemberId = String(linkedMember.id);
        }
      }

      const defaultUseComps = request?.details?.pay_with_comps !== false
        && request?.details?.payment_preference !== 'cash';
      const useComps = body.use_comps !== undefined ? Boolean(body.use_comps) : defaultUseComps;
      const processedByUuid = hasStaffRow && UUID_RE.test(String(staff.id)) ? String(staff.id) : null;

      const { data: settlement, error: rpcErr } = await getSupabase().rpc(
        'commander_settle_service_tab_comp_first',
        {
          p_request_id: requestId,
          p_venue_id: Number(request.venue_id),
          p_member_id: resolvedMemberId,
          p_use_comps: useComps,
          p_processed_by: processedByUuid,
        }
      );

      if (rpcErr) {
        if (String(rpcErr.message || '').includes('SERVICE_REQUEST_NOT_FOUND')) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Service Request Not Found' },
          });
        }
        console.warn('[services/[id]] settle_tab RPC failed:', rpcErr.message || rpcErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SETTLEMENT_FAILED', message: 'Failed To Settle Service Tab' },
        });
      }

      let postSettleRequest = {
        ...request,
        subtotal_cents: Number(settlement?.subtotal_cents ?? request.subtotal_cents ?? 0),
        comp_deducted_cents: Number(settlement?.comp_deducted_cents ?? 0),
        cash_due_cents: Number(settlement?.cash_due_cents ?? 0),
        settled_at: settlement?.settled_at || nowIso,
        settled_by: processedByUuid,
      };

      if (body.mark_delivered === true) {
        const deliveryPatch = {
          kds_status: 'delivered',
          delivered_at: request.delivered_at || nowIso,
          status: 'completed',
          completed_at: request.completed_at || nowIso,
        };
        const { data: deliveredRow, error: delivErr } = await getSupabase()
          .from('commander_service_requests')
          .update(deliveryPatch)
          .eq('id', requestId)
          .eq('venue_id', request.venue_id)
          .select()
          .maybeSingle();
        if (delivErr) console.warn('[services/[id]] delivery update warning:', delivErr.message);
        if (deliveredRow) {
          postSettleRequest = deliveredRow;
        } else {
          postSettleRequest = { ...postSettleRequest, ...deliveryPatch };
        }
      } else {
        const { data: refreshedRow, error: refreshErr } = await getSupabase()
          .from('commander_service_requests')
          .select('*')
          .eq('id', requestId)
          .eq('venue_id', request.venue_id)
          .maybeSingle();
        if (refreshErr) console.warn('[services/[id]] refresh warning:', refreshErr.message);
        if (refreshedRow) postSettleRequest = refreshedRow;
      }

      return res.status(200).json({
        success: true,
        data: {
          settlement,
          already_settled: Boolean(settlement?.already_settled),
          subtotal_cents: Number(settlement?.subtotal_cents ?? postSettleRequest.subtotal_cents ?? 0),
          comp_deducted_cents: Number(settlement?.comp_deducted_cents ?? postSettleRequest.comp_deducted_cents ?? 0),
          cash_due_cents: Number(settlement?.cash_due_cents ?? postSettleRequest.cash_due_cents ?? 0),
          request: postSettleRequest,
        },
      });
    }

    const updates = {};

    if (kds_status !== undefined) {
      if (!VALID_KDS_STATUSES.includes(kds_status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: `Invalid kds_status. Must Be: ${VALID_KDS_STATUSES.join(', ')}` },
        });
      }
      const currentKds = request.kds_status || 'queued';
      if (currentKds === kds_status && status === undefined && assigned_to === undefined && notes === undefined) {
        return res.status(200).json({ success: true, data: { request } });
      }
      if (currentKds !== kds_status) {
        const allowedNext = KDS_ALLOWED_TRANSITIONS[currentKds] || new Set();
        if (!allowedNext.has(kds_status)) {
          return res.status(409).json({
            success: false,
            error: {
              code: 'INVALID_KDS_TRANSITION',
              message: `Cannot Transition KDS Order From ${currentKds} To ${kds_status}`,
            },
          });
        }
      }
      updates.kds_status = kds_status;
      if (kds_status === 'prepping') {
        if (!request.prep_started_at) updates.prep_started_at = nowIso;
        if (status === undefined && ['pending', 'acknowledged'].includes(request.status)) {
          updates.status = 'in_progress';
          if (!request.acknowledged_at) updates.acknowledged_at = nowIso;
          if (hasStaffRow && !request.assigned_to) updates.assigned_to = staff.id;
        }
      } else if (kds_status === 'ready') {
        if (!request.prep_started_at) updates.prep_started_at = nowIso;
        if (status === undefined && ['pending', 'acknowledged'].includes(request.status)) {
          updates.status = 'in_progress';
          if (!request.acknowledged_at) updates.acknowledged_at = nowIso;
        }
      } else if (kds_status === 'delivered') {
        if (!request.delivered_at) updates.delivered_at = nowIso;
        if (status === undefined && !['completed', 'cancelled'].includes(request.status)) {
          updates.status = 'completed';
          if (!request.completed_at) updates.completed_at = nowIso;
        }
      } else if (kds_status === 'cancelled') {
        if (status === undefined && !['completed', 'cancelled'].includes(request.status)) {
          updates.status = 'cancelled';
        }
      }
    }

    if (status !== undefined) {
      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: `Invalid Status. Must Be: ${VALID_STATUSES.join(', ')}` }
        });
      }
      const repeat = request.status === status && assigned_to === undefined && notes === undefined;
      if (!repeat && ['completed', 'cancelled'].includes(request.status)) {
        return res.status(409).json({ success: false, error: { message: 'This Request Is Already Closed' } });
      }
      if (repeat) {
        if (status === 'acknowledged' && request.assigned_to && String(request.assigned_to) !== String(staff.id)) {
          return res.status(409).json({ success: false, error: { message: 'Another Operator Claimed This Request' } });
        }
        return res.status(200).json({ success: true, data: { request } });
      }
      // Subscription owners without a staff row carry a profile ID, which cannot own the staff foreign key.
      const hasStaffRow = staff.id && !(staff.role === 'owner' && staff.id === staff.user_id);
      if (status === 'acknowledged' && hasStaffRow && !request.assigned_to) updates.assigned_to = staff.id;
      updates.status = status;

      // Set timestamps based on status
      if (status === 'acknowledged' && !request.acknowledged_at) {
        updates.acknowledged_at = new Date().toISOString();
      }
      if (status === 'completed' && !request.completed_at) {
        updates.completed_at = new Date().toISOString();
      }
    }

    if (assigned_to !== undefined) {
      if (assigned_to !== null) {
        const assignee = await getSupabase().from('commander_staff').select('id')
          .eq('venue_id', request.venue_id).eq('id', assigned_to).eq('is_active', true).maybeSingle();
        if (assignee.error) throw assignee.error;
        if (!assignee.data) return res.status(400).json({ success: false, error: { message: 'Choose Active Staff In This Room' } });
      }
      updates.assigned_to = assigned_to;
    }
    if (notes !== undefined) updates.notes = notes;

    if (Object.keys(updates || {}).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Valid Fields To Update' }
      });
    }

    const { data: updated, error: updateError } = await getSupabase()
      .from('commander_service_requests')
      .update(updates)
      .eq('id', requestId)
      .eq('venue_id', request.venue_id)
      .eq('status', request.status)
      .select()
      .maybeSingle();

    if (updateError) {
      console.warn('Commander service PATCH error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Service Request' }
      });
    }

    if (!updated) return res.status(409).json({ success: false, error: { message: 'Another Operator Updated This Request' } });
    return res.status(200).json({
      success: true,
      data: { request: updated }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander service PATCH error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

// 2026-07-25 audit fix: player cancels their own service request. Identity
// comes from the verified Bearer/cookie user, never the request body.
async function handleDelete(req, res, requestId) {
  try {
    const user = await guardUser(req, res);
    if (!user) return;

    const { data: request, error: fetchError } = await getSupabase()
      .from('commander_service_requests')
      .select('id, player_id, status')
      .eq('id', requestId)
      .maybeSingle();

    if (fetchError || !request) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Service Request Not Found' }
      });
    }

    if (String(request.player_id) !== String(user.id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Can Only Cancel Your Own Service Requests' }
      });
    }

    if (['completed', 'cancelled'].includes(request.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STATE', message: 'Request Is Already Closed' }
      });
    }

    const { data: updated, error: updateError } = await getSupabase()
      .from('commander_service_requests')
      .update({ status: 'cancelled' })
      .eq('id', requestId)
      .eq('player_id', user.id)
      .eq('status', request.status)
      .select()
      .maybeSingle();

    if (updateError) {
      console.warn('Commander service DELETE error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Cancel Service Request' }
      });
    }

    if (!updated) return res.status(409).json({ success: false, error: { message: 'Request Status Changed. Refresh To See Its Status.' } });
    const { notes: _staffNotes, ...safeUpdated } = updated;
    return res.status(200).json({
      success: true,
      data: { request: safeUpdated }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander service DELETE error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
