/**
 * Corporate Group Sister-Property BOLO Check & NVR Incident Window Bookmarking API (P4-24)
 * GET  /api/commander/incidents/bolo-check?venue_id=...&member_id=...
 * POST /api/commander/incidents/bolo-check
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, INCIDENT_ROLES } from '../../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { fireServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  buildBoloNvrWindow,
  checkCorporateGroupBolo,
} from '../../../src/lib/commander/corporateBoloGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('incidents/bolo-check');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method === 'GET') {
      return handleGet(req, res, staff);
    }

    if (denyUnlessRole(res, staff, INCIDENT_ROLES, 'Corporate Security BOLO')) return;
    return handlePost(req, res, staff);
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.error('[incidents/bolo-check] unexpected error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

async function handleGet(req, res, staff) {
  const venueId = req.query?.venue_id ?? staff.venue_id;
  const memberId = typeof req.query?.member_id === 'string' ? req.query.member_id.trim() : '';
  const queryPlayerId = typeof req.query?.player_id === 'string' ? req.query.player_id.trim() : '';
  const queryPlayerName = typeof req.query?.player_name === 'string' ? req.query.player_name.trim() : '';

  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'venue_id Is Required' },
    });
  }
  if (!memberId && !queryPlayerId && !queryPlayerName) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'member_id, player_id, Or player_name Is Required' },
    });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Corporate BOLO Lookup')) return;

  const sb = getSupabase();
  let resolvedUserId = queryPlayerId || null;
  let resolvedName = queryPlayerName || '';

  if (memberId) {
    try {
      const { data: memberRow, error: memberRowErr } = await sb
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name')
        .eq('id', memberId)
        .maybeSingle();
      if (memberRowErr) {
        console.warn('[incidents/bolo-check] member preload warning:', memberRowErr.message || memberRowErr);
      }
      if (memberRow) {
        resolvedUserId = resolvedUserId || memberRow.user_id || null;
        resolvedName = resolvedName || [memberRow.first_name, memberRow.last_name].filter(Boolean).join(' ').trim();
      }
    } catch {
      // Proceed with direct memberId lookup
    }
  }

  const boloResult = await checkCorporateGroupBolo(sb, {
    venueId,
    memberId: memberId || null,
    userId: resolvedUserId,
    playerName: resolvedName,
    staff,
  });

  return res.status(200).json({
    success: true,
    data: {
      matched: boloResult.matched,
      hits: boloResult.hits,
      primary_bolo: boloResult.primary_bolo,
      nvr_bookmark_url: boloResult.primary_bolo?.nvr_bookmark_url || null,
      venue_ids_checked: boloResult.venue_ids_checked,
    },
  });
}

async function handlePost(req, res, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const venueId = body.venue_id ?? staff.venue_id;
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'venue_id Is Required' },
    });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Corporate Security BOLO')) return;

  const sb = getSupabase();
  const nowMs = Date.now();
  const incidentTimeMs = body.incident_time
    ? (Date.parse(String(body.incident_time)) || nowMs)
    : nowMs;

  const existingIncidentId = typeof body.incident_id === 'string' ? body.incident_id.trim() : '';
  const nvr = buildBoloNvrWindow({
    venueId,
    incidentId: existingIncidentId || body.member_id || body.player_id || 'bolo',
    tableNumber: body.table_number ?? null,
    incidentTimestampMs: incidentTimeMs,
    nvrBaseUrl: body.nvr_base_url || '',
  });

  if (existingIncidentId) {
    const { data: existing, error: exErr } = await sb
      .from('commander_incidents')
      .select('*')
      .eq('id', existingIncidentId)
      .maybeSingle();
    if (exErr || !existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Incident Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, existing, 'Incident')) return;

    const patch = {
      is_group_bolo: true,
      bolo_expires_at: body.bolo_expires_at || null,
      nvr_window_start: nvr.nvr_window_start,
      nvr_window_end: nvr.nvr_window_end,
      nvr_bookmark_url: nvr.nvr_bookmark_url,
    };

    const { data: promoted, error: updErr } = await sb
      .from('commander_incidents')
      .update(patch)
      .eq('id', existing.id)
      .eq('venue_id', existing.venue_id)
      .select('*')
      .maybeSingle();

    if (updErr || !promoted) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Promote Incident To Corporate Group BOLO' },
      });
    }

    await recordStaffAction({
      staff,
      req,
      category: 'incident',
      action: 'promote_corporate_bolo',
      targetType: 'commander_incidents',
      targetId: existing.id,
      targetName: 'Corporate Group BOLO',
      message: 'Promoted Security Incident To Corporate Group BOLO',
      detail: String(promoted.description || '').slice(0, 180),
    });

    fireServerVenuePulse(venueId, ['incidents', 'security']);

    return res.status(200).json({
      success: true,
      data: {
        incident: promoted,
        nvr_window_start: nvr.nvr_window_start,
        nvr_window_end: nvr.nvr_window_end,
        nvr_bookmark_url: nvr.nvr_bookmark_url,
      },
    });
  }

  const description = String(body.description || '').trim();
  if (!description) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Incident Description Is Required' },
    });
  }

  const playersInvolved = Array.isArray(body.players_involved)
    ? body.players_involved.map((p) => String(p || '').trim()).filter(Boolean)
    : (body.player_name ? [String(body.player_name).trim()] : []);
  if (body.member_id && !playersInvolved.includes(String(body.member_id))) {
    playersInvolved.push(String(body.member_id));
  }

  const insertPayload = {
    venue_id: Number(venueId),
    player_id: body.player_id || body.member_id || null,
    players_involved: playersInvolved,
    incident_type: String(body.incident_type || 'security').trim().toLowerCase(),
    severity: String(body.severity || 'critical').trim().toLowerCase(),
    incident_status: 'open',
    description,
    action_taken: body.action_taken ? String(body.action_taken).trim() : 'Corporate Group BOLO / Trespass Issued',
    reported_by: staff.id || null,
    is_group_bolo: true,
    bolo_expires_at: body.bolo_expires_at || null,
    nvr_window_start: nvr.nvr_window_start,
    nvr_window_end: nvr.nvr_window_end,
    nvr_bookmark_url: nvr.nvr_bookmark_url,
  };

  const { data: created, error: insErr } = await sb
    .from('commander_incidents')
    .insert(insertPayload)
    .select('*')
    .maybeSingle();

  if (insErr || !created) {
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Create Corporate Group BOLO Incident' },
    });
  }

  const finalNvr = buildBoloNvrWindow({
    venueId,
    incidentId: created.id,
    tableNumber: body.table_number ?? null,
    incidentTimestampMs: incidentTimeMs,
    nvrBaseUrl: body.nvr_base_url || '',
  });

  await recordStaffAction({
    staff,
    req,
    category: 'incident',
    action: 'create_corporate_bolo',
    targetType: 'commander_incidents',
    targetId: created.id,
    targetName: 'Corporate Group BOLO',
    message: 'Created Corporate Group BOLO And NVR Bookmark',
    detail: description.slice(0, 180),
  });

  fireServerVenuePulse(venueId, ['incidents', 'security']);

  return res.status(201).json({
    success: true,
    data: {
      incident: { ...created, nvr_bookmark_url: created.nvr_bookmark_url || finalNvr.nvr_bookmark_url },
      nvr_window_start: created.nvr_window_start || finalNvr.nvr_window_start,
      nvr_window_end: created.nvr_window_end || finalNvr.nvr_window_end,
      nvr_bookmark_url: created.nvr_bookmark_url || finalNvr.nvr_bookmark_url,
    },
  });
}
