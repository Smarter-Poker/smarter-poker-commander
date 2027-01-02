/**
 * Floor Calls API
 * POST /api/commander/floor-calls - Create a new floor call
 * GET  /api/commander/floor-calls - List floor calls (with filters)
 * PUT  /api/commander/floor-calls - Acknowledge/en_route/resolve/release/cancel a floor call
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { transitionFloorCall } from '../../src/lib/commander/floorCallTransition';
import { guardStaff } from '../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../src/lib/commander/deviceCredential';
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
const DUPLICATE_WINDOW_MS = 30 * 1000;
// The Waiting List TV shows a call only once nobody has answered it for this long.
export const UNANSWERED_AFTER_MS = 3 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FLOOR_QUICK_ACTION_MAP = Object.freeze({
  claim_call: { status: 'acknowledged', defaultResolution: null, label: 'Claimed Ruling' },
  dispatch_runner: { status: 'en_route', defaultResolution: 'Runner Dispatched', label: 'Dispatched Runner' },
  approve_move: { status: 'resolved', defaultResolution: 'Move Approved By Floor', label: 'Approved Table Move' },
});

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

    if (!['GET', 'POST', 'PUT', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST, PUT, PATCH');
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

        // Every paired device gets this rule, so a screen still on an old build obeys it too.
        if (staffResult.isTvDevice || req.query.unanswered === '1') {
          query = query.eq('status', 'pending')
            .lte('created_at', new Date(Date.now() - UNANSWERED_AFTER_MS).toISOString());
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

      // PUT / PATCH - Acknowledge, en_route, resolve, release (pending), cancel, or wearable quick_action
      if (req.method === 'PUT' || req.method === 'PATCH') {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const quickActionKey = body.quick_action ? String(body.quick_action).trim().toLowerCase() : '';
        let targetStatus = body.status;
        let targetResolution = body.resolution;

        if (req.method === 'PATCH' || quickActionKey) {
          const mapped = FLOOR_QUICK_ACTION_MAP[quickActionKey];
          if (!mapped) {
            return res.status(400).json({
              success: false,
              error: 'Valid Quick Action (claim_call, dispatch_runner, Or approve_move) Is Required',
            });
          }
          targetStatus = mapped.status;
          if (!targetResolution && mapped.defaultResolution) {
            targetResolution = mapped.defaultResolution;
          }
        }

        const moved = await transitionFloorCall(getSupabase(), {
          staff: staffResult,
          id: body.id || body.call_id,
          status: targetStatus,
          resolution: targetResolution,
          undoToken: body.undo_token,
        });
        if (moved.foreign) return denyCrossVenue(res, staffResult, moved.foreign, 'Floor Call');
        if (moved.refusal) return res.status(moved.refusal.status).json({ success: false, error: moved.refusal.message });
        const data = moved.call;
        const actorId = staffResult.id || staffResult.user_id || staffResult.linked_user_id || null;
        const actorDisplayName = staffResult.display_name || staffResult.name || staffResult.role || 'Floor Staff';

        if (quickActionKey && FLOOR_QUICK_ACTION_MAP[quickActionKey]) {
          const actionMeta = FLOOR_QUICK_ACTION_MAP[quickActionKey];
          try {
            const { error: auditErr } = await getSupabase()
              .from('commander_audit_logs')
              .insert({
                venue_id: scopedVenueId,
                staff_id: UUID_RE.test(String(staffResult.id || '')) ? staffResult.id : null,
                user_id: UUID_RE.test(String(staffResult.user_id || '')) ? staffResult.user_id : null,
                actor_type: 'staff',
                actor_name: actorDisplayName,
                action: `floor_call_${quickActionKey}`,
                action_category: 'table',
                target_type: 'commander_floor_calls',
                target_id: String(data.id),
                target_name: data.table_number ? `Table ${data.table_number}` : 'Floor Call',
                status: 'success',
                metadata: {
                  quick_action: quickActionKey,
                  transitioned_to: targetStatus,
                  table_number: data.table_number ?? null,
                  resolution: data.resolution || null,
                },
              });
            if (auditErr) {
              console.warn('Floor call quick_action audit warning (non-critical):', auditErr.message || auditErr);
            }
          } catch (auditErr) {
            console.warn('Floor call quick_action audit warning (non-critical):', auditErr?.message || auditErr);
          }

          try {
            const { error: actErr } = await getSupabase()
              .from('commander_activity_log')
              .insert({
                venue_id: scopedVenueId,
                event_type: 'floor_call',
                actor_id: UUID_RE.test(String(actorId || '')) ? String(actorId) : null,
                actor_name: actorDisplayName,
                table_number: data.table_number ?? null,
                message: `${actionMeta.label} At Table ${data.table_number ?? '?'} By ${actorDisplayName}`,
                detail: targetResolution || '',
              });
            if (actErr) {
              console.warn('Floor call quick_action activity warning (non-critical):', actErr.message || actErr);
            }
          } catch (actErr) {
            console.warn('Floor call quick_action activity warning (non-critical):', actErr?.message || actErr);
          }
        }

        const responderName = data.responded_by
          ? (actorId && String(data.responded_by) === String(actorId)
            ? actorDisplayName
            : (UUID_RE.test(String(data.responded_by)) ? 'Floor Staff' : String(data.responded_by)))
          : null;

        return res.status(200).json({
          success: true,
          ...(quickActionKey ? { quick_action: quickActionKey } : {}),
          ...(moved.undoToken ? { undo_token: moved.undoToken } : {}),
          data: {
            ...data,
            ...(quickActionKey ? { quick_action: quickActionKey } : {}),
            responded_by_name: responderName,
          },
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
