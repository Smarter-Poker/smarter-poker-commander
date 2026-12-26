/**
 * Single Incident API - GET/PATCH /api/commander/incidents/[id]
 * View, edit, resolve, or reopen an incident (PIN-terminal & owner-login compatible via guardStaff)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, INCIDENT_ROLES } from '../../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  enrichIncidents,
  suspendIncidentMemberCardAtomically,
  VALID_INCIDENT_TYPES,
  VALID_SEVERITIES,
} from '../incidents';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('incidents/[id]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export const INCIDENT_STATUSES = ['open', 'investigating', 'resolved', 'closed'];

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      // 2026-12-10 (CMD-J): reads had no rate limit.
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    // IN-P0-6: Use guardStaff so PIN-terminal staff & unlinked owners are NEVER locked out!
    const staff = await guardStaff(req, res);
    if (!staff) return;
    // Same roles as the Incidents screen (cashier and dealer sessions refused).
    if (denyUnlessRole(res, staff, INCIDENT_ROLES, 'Incident Reports')) return;

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Incident ID Required' },
      });
    }

    if (req.method === 'GET') {
      return handleGet(req, res, id, staff);
    } else if (req.method === 'PATCH') {
      return handlePatch(req, res, id, staff);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, id, staff) {
  try {
    const supabase = getSupabase();
    const { data: incident, error } = await supabase
      .from('commander_incidents')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error || !incident) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Incident Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, incident, 'Incident')) return;

    const [enriched] = await enrichIncidents(supabase, incident.venue_id, [incident]);
    return res.status(200).json({
      success: true,
      data: { incident: enriched || incident },
    });
  } catch (error) {
    console.warn('Get incident error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Incident' },
    });
  }
}

async function handlePatch(req, res, id, staff) {
  try {
    const supabase = getSupabase();
    const { data: existing, error: fetchError } = await supabase
      .from('commander_incidents')
      .select('id, venue_id, incident_status, description, table_id, player_id')
      .eq('id', id)
      .maybeSingle();

    if (fetchError || !existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Incident Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, existing, 'Incident')) return;

    const {
      incident_type,
      severity,
      description,
      action_taken,
      incident_status,
      resolution,
      follow_up_required,
      suspend_member_card,
      players_involved,
      player_id,
      table_id,
      table_number,
      witnesses,
    } = req.body || {};

    const updates = {};
    if (incident_type !== undefined) {
      const normalizedType = String(incident_type || '').trim().toLowerCase();
      if (!VALID_INCIDENT_TYPES.includes(normalizedType)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Incident Type' },
        });
      }
      updates.incident_type = normalizedType;
    }
    if (severity !== undefined) {
      const normalizedSeverity = String(severity || '').trim().toLowerCase();
      if (!VALID_SEVERITIES.includes(normalizedSeverity)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Severity Level' },
        });
      }
      updates.severity = normalizedSeverity;
    }
    if (action_taken !== undefined) updates.action_taken = action_taken ? String(action_taken).trim() : null;
    if (follow_up_required !== undefined) updates.follow_up_required = Boolean(follow_up_required);
    if (player_id !== undefined) updates.player_id = player_id || null;
    if (Array.isArray(players_involved)) {
      updates.players_involved = players_involved.map((p) => String(p || '').trim()).filter(Boolean);
    }

    let resolvedTableId = table_id !== undefined ? (table_id || null) : existing.table_id;
    let unmappedTableNum = null;
    if (table_id !== undefined) {
      if (resolvedTableId) {
        const { data: tableRow, error: tableErr } = await supabase
          .from('commander_tables')
          .select('id, venue_id')
          .eq('id', resolvedTableId)
          .maybeSingle();
        if (tableErr) {
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Table' },
          });
        }
        if (!tableRow) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Table Not Found' },
          });
        }
        if (denyCrossVenue(res, staff, tableRow, 'Table')) return;
      }
      updates.table_id = resolvedTableId;
    } else if (table_number !== undefined) {
      const trimmedNum = String(table_number || '').trim();
      if (!trimmedNum) {
        updates.table_id = null;
        resolvedTableId = null;
      } else {
        const parsed = parseInt(trimmedNum, 10);
        if (Number.isInteger(parsed)) {
          const { data: matchedTable, error: matchedTableErr } = await supabase
            .from('commander_tables')
            .select('id')
            .eq('venue_id', existing.venue_id)
            .eq('table_number', parsed)
            .maybeSingle();
          if (matchedTableErr) {
            console.error('[incidents/[id]] table lookup error:', matchedTableErr.message || matchedTableErr);
            return res.status(500).json({
              success: false,
              error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Table' },
            });
          }
          if (matchedTable?.id) {
            updates.table_id = matchedTable.id;
            resolvedTableId = matchedTable.id;
          } else {
            updates.table_id = null;
            resolvedTableId = null;
            unmappedTableNum = trimmedNum;
          }
        } else {
          unmappedTableNum = trimmedNum;
        }
      }
    }

    if (description !== undefined || witnesses !== undefined || unmappedTableNum !== null) {
      const existingDescStr = String(existing.description || '');
      const existingTableMatch = /^\[Table\s+([^\]]+)\]\s*/i.exec(existingDescStr);
      const existingWitnessMatch = /\n?\[Witnesses:\s*([^\]]+)\]\s*$/i.exec(existingDescStr);

      const baseDesc = description !== undefined
        ? String(description || '').trim()
        : existingDescStr
            .replace(/^\[Table\s+[^\]]+\]\s*/i, '')
            .replace(/\n?\[Witnesses:\s*[^\]]+\]\s*$/i, '')
            .trim();

      if (!baseDesc) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Description Cannot Be Empty' },
        });
      }

      let composed = baseDesc;
      const effectiveTableTag = unmappedTableNum
        || (table_id === undefined && table_number === undefined && existingTableMatch ? existingTableMatch[1].trim() : null);
      if (effectiveTableTag) {
        composed = `[Table ${effectiveTableTag.slice(0, 20)}] ${composed}`;
      }
      // Preserve existing [Witnesses: ...] tag whenever witnesses is omitted from PATCH
      const witVal = witnesses !== undefined
        ? String(witnesses || '').trim()
        : (existingWitnessMatch ? existingWitnessMatch[1].trim() : '');
      if (witVal) {
        composed = `${composed}\n[Witnesses: ${witVal.slice(0, 300)}]`;
      }
      updates.description = composed;
    }

    // 2026-12-10 (CMD-J): any string was stored as the status, and the
    // resolution text at any length.
    if (incident_status !== undefined && !INCIDENT_STATUSES.includes(incident_status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: `Status Must Be One Of: ${INCIDENT_STATUSES.join(', ')}` },
      });
    }
    if (resolution !== undefined && resolution !== null && String(resolution).length > 4000) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Resolution Must Be At Most 4000 Characters' },
      });
    }
    if (incident_status !== undefined) {
      updates.incident_status = incident_status;
      if (incident_status === 'resolved') {
        updates.resolved_by = staff.id;
        updates.resolved_at = new Date().toISOString();
      } else if (incident_status === 'open') {
        updates.resolved_by = null;
        updates.resolved_at = null;
      }
    }

    if (resolution !== undefined) {
      updates.resolution_notes = resolution ? String(resolution).trim() : null;
    }

    const wantCardSuspend = suspend_member_card === true;
    const effectivePlayerId = player_id !== undefined ? (player_id || null) : (existing.player_id || null);

    if (Object.keys(updates).length === 0 && !wantCardSuspend) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Valid Fields To Update' },
      });
    }

    let incident = existing;
    if (Object.keys(updates).length > 0) {
      const { data: updatedRow, error: updateError } = await supabase
        .from('commander_incidents')
        .update(updates)
        .eq('id', id)
        .eq('venue_id', existing.venue_id)
        .select('*')
        .maybeSingle();

      if (updateError) {
        console.warn('Update incident error:', updateError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Incident' },
        });
      }
      incident = updatedRow || existing;
    }

    const [enriched] = await enrichIncidents(supabase, existing.venue_id, incident ? [incident] : []);

    let cardSuspension = null;
    if (wantCardSuspend && effectivePlayerId) {
      cardSuspension = await suspendIncidentMemberCardAtomically(supabase, {
        venueId: existing.venue_id,
        memberOrPlayerId: effectivePlayerId,
        staff,
        tableNumber: table_number || enriched?.table_number || null,
        incidentId: id,
        reason: 'Card Suspended On Security Incident Update',
      });
      if (!cardSuspension.suspended) {
        return res.status(500).json({
          success: false,
          error: { code: 'CARD_SUSPEND_FAILED', message: cardSuspension.error || 'Failed To Suspend Member Card' },
          data: { incident: enriched || incident, card_suspended: false },
        });
      }
    }

    const statusWord = updates.incident_status === 'resolved' ? 'Resolved'
      : updates.incident_status === 'open' ? 'Reopened' : 'Updated';
    await recordStaffAction({
      staff,
      req,
      category: 'incident',
      action: statusWord.toLowerCase(),
      targetType: 'commander_incidents',
      targetId: id,
      targetName: 'Incident',
      changes: [...Object.keys(updates), ...(cardSuspension?.suspended ? ['card_suspended'] : [])],
      message: `Incident ${statusWord}`,
      detail: String(incident?.description || '').slice(0, 200),
    });
    return res.status(200).json({
      success: true,
      data: {
        incident: enriched || incident,
        card_suspended: Boolean(cardSuspension?.suspended),
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Patch incident error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Update Incident' },
    });
  }
}
