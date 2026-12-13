/**
 * Floor Calls API
 * POST /api/commander/floor-calls - Create a new floor call
 * GET  /api/commander/floor-calls - List floor calls (with filters)
 * PUT  /api/commander/floor-calls - Acknowledge/en_route/resolve/release/cancel a floor call
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DEFAULT_UNDO_TTL_MS } from '../../src/lib/commander/undoBus';
import { deriveSessionSubkey, guardStaff } from '../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../src/lib/commander/deviceCredential';
import { canRoleAccessRoute } from '../../src/lib/commander/roleAccess';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { loadVenueSettings } from '../../src/lib/commander/venueSettings';
import { resolveFloorCallReason } from '../../src/lib/commander/floorCallCategories';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { pruneCallFillMap } from './floor/call-fill-status';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor-calls');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_PRIORITIES = ['urgent', 'high', 'normal', 'low'];
const VALID_STATUSES = ['pending', 'acknowledged', 'en_route', 'resolved', 'cancelled'];
const DUPLICATE_WINDOW_MS = 30 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only the operator who just resolved this exact call may use its Undo action.
function undoSignature(call, expiresAt) {
  return createHmac('sha256', deriveSessionSubkey('floor-call-undo'))
    .update(JSON.stringify([call.id, call.venue_id, call.responded_by, call.responded_at, call.resolution, expiresAt]))
    .digest('hex');
}

function validUndo(token, call, actorId) {
  if (call.status !== 'resolved' || String(call.responded_by) !== String(actorId) || typeof token !== 'string') return false;
  const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(token);
  if (!match || Number(match[1]) <= Date.now()) return false;
  return timingSafeEqual(Buffer.from(match[2], 'hex'), Buffer.from(undoSignature(call, Number(match[1])), 'hex'));
}

// Auth: STAFF - requires valid staff session
export const MAX_CALLED_BY = 80;
export const MAX_CALL_DESCRIPTION = 1000;

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      // 2026-12-10 (CMD-J): reads had no rate limit.
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const staffResult = req.method === 'GET'
      ? await guardStaffOrTvRead(req, res, getSupabase, { allowKinds: ['tv', 'kiosk', 'tablet'] })
      : await guardStaff(req, res);
    if (!staffResult) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const scopedVenueId = (staffResult.venue_id !== undefined && staffResult.venue_id !== null && staffResult.venue_id !== '')
      ? staffResult.venue_id
      : null;

    if (scopedVenueId === null) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    if (!['GET', 'POST', 'PUT'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST, PUT');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    try {
      // GET - List floor calls with filters
      if (req.method === 'GET') {
        const { venue_id, status, reason, priority, responded_by, limit = '50' } = req.query;

        if (venue_id && String(venue_id) !== String(scopedVenueId)) {
          return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
        }

        const effectiveVenueId = scopedVenueId;

        let query = getSupabase()
          .from('commander_floor_calls')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(Math.min(parseInt(limit, 10) || 50, 500));

        query = query.eq('venue_id', effectiveVenueId);

        if (staffResult.isTvDevice) {
          query = query.in('status', ['pending', 'acknowledged', 'en_route']);
        } else if (status) {
          const statuses = String(status).split(',').map(s => s.trim()).filter(Boolean);
          if (statuses.length === 1) {
            query = query.eq('status', statuses[0]);
          } else if (statuses.length > 1) {
            query = query.in('status', statuses);
          }
        } else {
          query = query.in('status', ['pending', 'acknowledged', 'en_route']);
        }

        if (req.query.id) query = query.eq('id', req.query.id);
        if (reason) query = query.eq('reason', reason);
        if (priority) query = query.eq('priority', priority);
        if (responded_by) query = query.eq('responded_by', responded_by);

        const { data, error } = await query;
        if (error) throw error;

        const rows = Array.isArray(data) ? data : [];

        // Paired TVs, kiosks, and table tablets receive strictly redacted active call metadata (zero PII)
        if (staffResult.isTvDevice) {
          const redacted = rows.map((row) => ({
            id: row.id,
            table_number: row.table_number ?? null,
            status: row.status || 'pending',
            priority: row.priority || 'normal',
            reason: row.reason || 'floor_assistance',
            created_at: row.created_at || null,
          }));
          return res.status(200).json({ success: true, data: redacted });
        }

        // Resolve staff display names for responded_by UUIDs so UI never prints raw UUIDs
        const staffIds = [...new Set(
          rows
            .map(r => r.responded_by)
            .filter(id => typeof id === 'string' && UUID_RE.test(id))
        )];

        const staffNameMap = {};
        if (staffIds.length > 0) {
          try {
            const { data: staffRows, error: staffLookupErr } = await getSupabase()
              .from('commander_staff')
              .select('id, display_name, role')
              .eq('venue_id', effectiveVenueId)
              .in('id', staffIds);
            if (staffLookupErr) {
              console.warn('Floor calls staff lookup warning (non-critical):', staffLookupErr?.message || staffLookupErr);
            } else if (Array.isArray(staffRows)) {
              for (const s of staffRows) {
                staffNameMap[s.id] = s.display_name || s.role || 'Floor Staff';
              }
            }
            if (staffResult.id && !staffNameMap[staffResult.id]) {
              staffNameMap[staffResult.id] = staffResult.display_name || staffResult.name || staffResult.role || 'Floor Staff';
            }
          } catch (lookupErr) {
            console.warn('Floor calls staff lookup warning (non-critical):', lookupErr?.message || lookupErr);
          }
        }

        // Attach floor-to-cage chip fill handoff metadata on chip-fill / buy-in calls
        let floorCallFillsMap = {};
        let cashierTickets = [];
        const hasFillCalls = rows.some((r) => r && (r.reason === 'chip_fill' || r.reason === 'buyin'));
        if (hasFillCalls) {
          try {
            const { data: fillSettingsRow, error: fillSettingsErr } = await getSupabase()
              .from('commander_venue_settings')
              .select('desk_customization')
              .eq('venue_id', effectiveVenueId)
              .maybeSingle();
            if (fillSettingsErr) {
              console.warn('Floor calls fill status lookup warning (non-critical):', fillSettingsErr?.message || fillSettingsErr);
            } else if (fillSettingsRow?.desk_customization && typeof fillSettingsRow.desk_customization === 'object') {
              floorCallFillsMap = pruneCallFillMap(fillSettingsRow.desk_customization.floor_call_fills);
              if (Array.isArray(fillSettingsRow.desk_customization.tc_config?.chip_fills)) {
                cashierTickets = fillSettingsRow.desk_customization.tc_config.chip_fills;
              }
            }
          } catch (fillLookupErr) {
            console.warn('Floor calls fill status lookup warning (non-critical):', fillLookupErr?.message || fillLookupErr);
          }
        }

        const resolveFillStatus = (row) => {
          const linked = floorCallFillsMap[String(row.id)] || null;
          if (linked) {
            const ticket = linked.fill_id
              ? cashierTickets.find((t) => t && String(t.id) === String(linked.fill_id))
              : null;
            return {
              ...linked,
              ...(ticket ? {
                ticket_number: ticket.ticket_number || null,
                cashier_status: ticket.status || null,
                amount: linked.amount ?? ticket.amount ?? null,
                runner_name: linked.runner_name || ticket.runner_name || null,
              } : {}),
            };
          }
          if (row.reason === 'chip_fill') {
            return {
              call_id: String(row.id),
              table_number: row.table_number ?? null,
              stage: 'requested',
              amount: null,
              fill_id: null,
              runner_name: null,
              note: '',
              updated_at: row.created_at || null,
            };
          }
          return null;
        };

        const enriched = rows.map(row => {
          const fillStatus = hasFillCalls ? resolveFillStatus(row) : null;
          return {
            ...row,
            claimed_by_me: Boolean(row.responded_by && String(row.responded_by) === String(staffResult.id || staffResult.user_id || staffResult.linked_user_id)),
            responded_by_name: row.responded_by
              ? (staffNameMap[row.responded_by] || (UUID_RE.test(String(row.responded_by)) ? 'Floor Staff' : String(row.responded_by)))
              : null,
            ...(fillStatus ? { fill_status: fillStatus } : {}),
          };
        });

        return res.status(200).json({ success: true, data: enriched });
      }

      // POST - Create floor call
      if (req.method === 'POST') {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const { venue_id, table_number, reason, description, priority, called_by, allow_duplicate } = body;
        const parsedTable = parseInt(table_number, 10);

        if (!Number.isFinite(parsedTable) || parsedTable <= 0 || !reason) {
          return res.status(400).json({ success: false, error: 'Table Number And Reason Are Required' });
        }

        // The reason is a built-in code or one of the room's Floor Call
        // Categories (Settings); anything else is refused rather than silently
        // filed as "other" (wave-2 QA D-8).
        const roomSettings = await loadVenueSettings(scopedVenueId, getSupabase());
        const safeReason = resolveFloorCallReason(reason, roomSettings.floor_call_types);
        if (!safeReason) {
          return res.status(400).json({ success: false, error: 'Unknown Floor Call Category' });
        }
        const safePriority = VALID_PRIORITIES.includes(priority) ? priority : 'normal';

        if (venue_id && String(venue_id) !== String(scopedVenueId)) {
          return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
        }
        const callVenueId = scopedVenueId;

        // Prevent duplicate active calls on rapid double-tap / retry within 30s
        if (!allow_duplicate) {
          try {
            const { data: recentCalls, error: recentErr } = await getSupabase()
              .from('commander_floor_calls')
              .select('*')
              .eq('venue_id', callVenueId)
              .eq('table_number', parsedTable)
              .eq('reason', safeReason)
              .in('status', ['pending', 'acknowledged', 'en_route'])
              .order('created_at', { ascending: false })
              .limit(1);

            if (recentErr) {
              console.warn('Duplicate floor call check warning (non-critical):', recentErr?.message || recentErr);
            } else {
              const dup = Array.isArray(recentCalls) ? recentCalls[0] : null;
              if (dup && dup.created_at) {
                const ageMs = Date.now() - new Date(dup.created_at).getTime();
                if (ageMs >= 0 && ageMs < DUPLICATE_WINDOW_MS) {
                  return res.status(200).json({
                    success: true,
                    duplicate: true,
                    message: 'Floor Call Already Active For This Table',
                    data: dup,
                  });
                }
              }
            }
          } catch (dupErr) {
            console.warn('Duplicate floor call check warning (non-critical):', dupErr?.message || dupErr);
          }
        }

        // 2026-12-10 (CMD-J): the label and description were stored at any length.
        if ((called_by !== undefined && called_by !== null && String(called_by).length > MAX_CALLED_BY)
            || (description !== undefined && description !== null && String(description).length > MAX_CALL_DESCRIPTION)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: `Caller Must Be At Most ${MAX_CALLED_BY} Characters And Description At Most ${MAX_CALL_DESCRIPTION}` },
          });
        }
        const callerName = (called_by ? String(called_by) : '') || staffResult.display_name || staffResult.name || 'Staff';

        const { data, error } = await getSupabase()
          .from('commander_floor_calls')
          .insert({
            venue_id: callVenueId,
            table_number: parsedTable,
            reason: safeReason,
            description: description ? String(description) : '',
            priority: safePriority,
            called_by: callerName,
            status: 'pending',
          })
          .select()
          .maybeSingle();

        if (error) throw error;
        if (!data) throw new Error('Failed To Create Floor Call');

        // Log to activity feed (non-blocking — never chain .catch() on Supabase v2 query builder)
        try {
          const { error: logErr } = await getSupabase()
            .from('commander_activity_log')
            .insert({
              venue_id: callVenueId,
              event_type: safePriority === 'urgent' ? 'incident' : 'floor_call',
              message: `Floor Call At Table ${parsedTable}: ${safeReason.replace(/_/g, ' ')}`,
              detail: description || '',
              table_number: parsedTable,
            });
          if (logErr) {
            console.warn('Activity log insert warning (non-critical):', logErr?.message || logErr);
          }
        } catch (logErr) {
          console.warn('Activity log insert warning (non-critical):', logErr?.message || logErr);
        }

        return res.status(201).json({ success: true, data });
      }

      // PUT - Acknowledge, en_route, resolve, release (pending), or cancel
      if (req.method === 'PUT') {
        if (!canRoleAccessRoute(staffResult.role, '/commander/floor-calls')) {
          return res.status(403).json({ success: false, error: 'Floor Dispatch Access Required' });
        }
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const { id, status, resolution } = body;
        if (!id || !status) {
          return res.status(400).json({ success: false, error: 'Call ID And Status Are Required' });
        }
        if (!VALID_STATUSES.includes(status)) {
          return res.status(400).json({ success: false, error: 'Invalid Floor Call Status' });
        }

        const { data: existing, error: fetchErr } = await getSupabase()
          .from('commander_floor_calls')
          .select('id, status, created_at, responded_at, responded_by, venue_id, resolution')
          .eq('id', id)
          .maybeSingle();

        if (fetchErr) {
          console.warn('Floor call lookup error:', fetchErr);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }

        if (!existing) {
          return res.status(404).json({ success: false, error: 'Floor Call Not Found' });
        }

        if (denyCrossVenue(res, staffResult, existing, 'Floor Call')) return;

        const now = new Date().toISOString();
        const updates = { status };
        // Always derive responder identity from authenticated staff session (never trust client-supplied responded_by)
        const actorId = staffResult.id || staffResult.user_id || staffResult.linked_user_id || null;

        if (!actorId) return res.status(403).json({ success: false, error: 'Staff Identity Required' });
        const managerRelease = status === 'pending' && ['owner', 'manager', 'admin'].includes(staffResult.role);
        if (!managerRelease && existing.responded_by && String(existing.responded_by) !== String(actorId)) {
          return res.status(409).json({ success: false, error: 'Another Operator Has Claimed This Call' });
        }
        const undoRequested = body.undo_token !== undefined;
        const undo = undoRequested && status === 'pending' && validUndo(body.undo_token, existing, actorId);
        if (undoRequested && !undo) {
          return res.status(409).json({ success: false, error: 'This Undo Is No Longer Available. Refresh The Queue.' });
        }
        if (status === existing.status) {
          return res.status(200).json({ success: true, data: existing });
        }
        const allowed = {
          pending: ['acknowledged', 'en_route', 'resolved', 'cancelled'],
          acknowledged: ['en_route', 'pending', 'resolved', 'cancelled'],
          en_route: ['pending', 'resolved', 'cancelled'],
        };
        if (!undo && !allowed[existing.status]?.includes(status)) {
          return res.status(409).json({ success: false, error: 'This Call Has Already Changed. Refresh The Queue.' });
        }

        if (status === 'pending') {
          // Release / unclaim back to open floor queue
          if (undo) updates.resolution = null;
          updates.responded_by = null;
          updates.responded_at = null;
        }

        if (status === 'acknowledged' || status === 'en_route') {
          if (actorId) updates.responded_by = actorId;
          if (!existing.responded_at) {
            updates.responded_at = now;
          }
        }

        if (status === 'resolved') {
          updates.resolution = resolution || 'Resolved';
          if (actorId && !existing.responded_by) updates.responded_by = actorId;
          if (!existing.responded_at) {
            updates.responded_at = now;
          }
        }

        if (status === 'cancelled') {
          updates.resolution = resolution || 'Cancelled';
        }

        let update = getSupabase()
          .from('commander_floor_calls')
          .update(updates)
          .eq('id', id)
          .eq('venue_id', existing.venue_id)
          .eq('status', existing.status);
        update = existing.responded_by ? update.eq('responded_by', existing.responded_by) : update.is('responded_by', null);
        if (undo) update = update.eq('resolution', existing.resolution).eq('responded_at', existing.responded_at);
        const { data, error } = await update.select().maybeSingle();

        if (error) throw error;
        if (!data) return res.status(409).json({ success: false, error: 'Another Operator Updated This Call' });

        const responderName = data.responded_by
          ? (actorId && String(data.responded_by) === String(actorId)
            ? (staffResult.display_name || staffResult.name || staffResult.role || 'Floor Staff')
            : (UUID_RE.test(String(data.responded_by)) ? 'Floor Staff' : String(data.responded_by)))
          : null;

        const expiresAt = Date.now() + DEFAULT_UNDO_TTL_MS;
        return res.status(200).json({
          success: true,
          ...(status === 'resolved' ? { undo_token: `${expiresAt}.${undoSignature(data, expiresAt)}` } : {}),
          data: { ...data, responded_by_name: responderName },
        });
      }
    } catch (err) {
      console.warn('Floor calls error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
