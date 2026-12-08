/**
 * Floor Dispatch Requests API (Chip Runner / Food & Drink / Seat Change / Table Transfer)
 * GET   /api/commander/floor/requests - List active/recent floor dispatch requests
 * POST  /api/commander/floor/requests - Create a new typed floor dispatch request
 * PATCH /api/commander/floor/requests - Update request status (acknowledged / en_route / resolved / cancelled)
 *
 * Persisted in real `commander_floor_calls` table with structured type mapping so
 * unified floor queues and runner alerts stay 100% synchronized.
 *
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/requests');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export const FLOOR_REQUEST_TYPES = Object.freeze({
  chip_runner: { reason: 'chip_fill', label: 'Chip Runner', defaultPriority: 'high', tag: '[CHIP_RUNNER]' },
  food_drink: { reason: 'food_beverage', label: 'Food & Drink', defaultPriority: 'normal', tag: '[FOOD_DRINK]' },
  seat_change: { reason: 'table_change', label: 'Seat Change', defaultPriority: 'normal', tag: '[SEAT_CHANGE]' },
  table_transfer: { reason: 'table_change', label: 'Table Transfer', defaultPriority: 'high', tag: '[TABLE_TRANSFER]' },
});

const VALID_PRIORITIES = new Set(['urgent', 'high', 'normal', 'low']);
const VALID_STATUSES = new Set(['pending', 'acknowledged', 'en_route', 'resolved', 'cancelled']);

export function mapFloorCallToRequest(row) {
  if (!row) return null;
  const desc = String(row.description || '');
  let requestType = 'chip_runner';
  if (desc.includes('[TABLE_TRANSFER]')) requestType = 'table_transfer';
  else if (desc.includes('[SEAT_CHANGE]')) requestType = 'seat_change';
  else if (desc.includes('[FOOD_DRINK]') || row.reason === 'food_beverage') requestType = 'food_drink';
  else if (desc.includes('[CHIP_RUNNER]') || row.reason === 'chip_fill') requestType = 'chip_runner';
  else if (row.reason === 'table_change') requestType = 'seat_change';

  const cleanDetails = desc
    .replace(/\[(CHIP_RUNNER|FOOD_DRINK|SEAT_CHANGE|TABLE_TRANSFER)\]\s*/g, '')
    .trim();

  return {
    id: row.id,
    venue_id: row.venue_id,
    table_number: row.table_number,
    request_type: requestType,
    request_label: FLOOR_REQUEST_TYPES[requestType]?.label || 'Floor Request',
    reason: row.reason,
    details: cleanDetails,
    priority: row.priority || 'normal',
    status: row.status || 'pending',
    called_by: row.called_by || null,
    responded_by: row.responded_by || null,
    responded_at: row.responded_at || null,
    resolution: row.resolution || null,
    created_at: row.created_at,
  };
}

// Auth: STAFF - requires valid staff session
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

    const venueId = Number(staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' },
      });
    }

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const requestedVenue = req.query?.venue_id;
      if (requestedVenue && String(requestedVenue) !== String(venueId)) {
        timer.flush();
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' },
        });
      }

      const statusParam = String(req.query?.status || '').trim();
      const typeFilter = String(req.query?.request_type || '').trim().toLowerCase();

      let query = supabase
        .from('commander_floor_calls')
        .select('id, venue_id, table_number, reason, description, priority, status, called_by, responded_by, responded_at, resolution, created_at')
        .eq('venue_id', venueId)
        .in('reason', ['chip_fill', 'food_beverage', 'table_change'])
        .order('created_at', { ascending: false })
        .limit(100);

      if (statusParam) {
        const statuses = statusParam.split(',').map((s) => s.trim()).filter((s) => VALID_STATUSES.has(s));
        if (statuses.length > 0) query = query.in('status', statuses);
      } else {
        query = query.in('status', ['pending', 'acknowledged', 'en_route']);
      }

      const { data: rows, error: listErr } = await query;
      if (listErr) {
        console.error('[floor/requests] List error:', listErr.message || listErr);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Floor Requests' },
        });
      }

      let mapped = (rows || []).map(mapFloorCallToRequest).filter(Boolean);
      if (typeFilter && FLOOR_REQUEST_TYPES[typeFilter]) {
        mapped = mapped.filter((r) => r.request_type === typeFilter);
      }

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          requests: mapped,
          counts: {
            total: mapped.length,
            chip_runner: mapped.filter((r) => r.request_type === 'chip_runner').length,
            food_drink: mapped.filter((r) => r.request_type === 'food_drink').length,
            seat_change: mapped.filter((r) => r.request_type === 'seat_change').length,
            table_transfer: mapped.filter((r) => r.request_type === 'table_transfer').length,
          },
        },
      });
    }

    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const requestType = String(body.request_type || '').trim().toLowerCase();
      const spec = FLOOR_REQUEST_TYPES[requestType];
      if (!spec) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request Type Must Be Chip Runner, Food Drink, Seat Change, Or Table Transfer',
          },
        });
      }

      const tableNumber = parseInt(body.table_number, 10);
      if (!Number.isInteger(tableNumber) || tableNumber <= 0 || tableNumber > 500) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required' },
        });
      }

      const seatPart = body.seat_number ? `Seat ${parseInt(body.seat_number, 10)}` : '';
      const targetTablePart = body.target_table ? `To Table ${parseInt(body.target_table, 10)}` : '';
      const amountPart = body.amount && Number(body.amount) > 0 ? `$${Number(body.amount).toLocaleString()}` : '';
      const noteText = typeof body.details === 'string' ? body.details.trim().slice(0, 240) : '';
      const detailParts = [seatPart, amountPart, targetTablePart, noteText].filter(Boolean);
      const description = `${spec.tag}${detailParts.length > 0 ? ` ${detailParts.join(' · ')}` : ''}`;
      const priority = VALID_PRIORITIES.has(String(body.priority || '').toLowerCase())
        ? String(body.priority).toLowerCase()
        : spec.defaultPriority;
      const callerName = staff.display_name || staff.name || 'Floor Staff';

      const { data: created, error: createErr } = await supabase
        .from('commander_floor_calls')
        .insert({
          venue_id: venueId,
          table_number: tableNumber,
          reason: spec.reason,
          description,
          priority,
          called_by: callerName,
          status: 'pending',
        })
        .select('id, venue_id, table_number, reason, description, priority, status, called_by, responded_by, responded_at, resolution, created_at')
        .maybeSingle();

      if (createErr || !created) {
        console.error('[floor/requests] Insert error:', createErr?.message || createErr);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Create Floor Request' },
        });
      }

      timer.flush();
      return res.status(201).json({
        success: true,
        data: {
          request: mapFloorCallToRequest(created),
        },
        message: `${spec.label} Request Dispatched`,
      });
    }

    // PATCH — update status
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const id = String(body.id || '').trim();
    const nextStatus = String(body.status || '').trim().toLowerCase();
    if (!id || !VALID_STATUSES.has(nextStatus)) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Request ID And Status Are Required' },
      });
    }

    const { data: existing, error: fetchErr } = await supabase
      .from('commander_floor_calls')
      .select('id, venue_id, responded_at, responded_by')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr) {
      console.error('[floor/requests] Lookup error:', fetchErr.message || fetchErr);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Floor Request' },
      });
    }
    if (!existing) {
      timer.flush();
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Floor Request Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, existing, 'Floor Request')) return;

    const nowIso = new Date().toISOString();
    const actorId = staff.id || staff.user_id || staff.linked_user_id || null;
    const updates = { status: nextStatus };

    if (nextStatus === 'acknowledged' || nextStatus === 'en_route') {
      if (actorId) updates.responded_by = actorId;
      if (!existing.responded_at) updates.responded_at = nowIso;
    } else if (nextStatus === 'resolved' || nextStatus === 'cancelled') {
      updates.resolution = typeof body.resolution === 'string' && body.resolution.trim()
        ? body.resolution.trim().slice(0, 200)
        : (nextStatus === 'resolved' ? 'Completed' : 'Cancelled');
      if (actorId && !existing.responded_by) updates.responded_by = actorId;
      if (!existing.responded_at) updates.responded_at = nowIso;
    }

    const { data: updated, error: updErr } = await supabase
      .from('commander_floor_calls')
      .update(updates)
      .eq('id', id)
      .eq('venue_id', existing.venue_id)
      .select('id, venue_id, table_number, reason, description, priority, status, called_by, responded_by, responded_at, resolution, created_at')
      .maybeSingle();

    if (updErr || !updated) {
      console.error('[floor/requests] Update error:', updErr?.message || updErr);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Floor Request' },
      });
    }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        request: mapFloorCallToRequest(updated),
      },
      message: 'Floor Request Updated',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[floor/requests] Error reporting failed:', _loggingErr?.message || _loggingErr); }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
