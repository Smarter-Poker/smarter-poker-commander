/**
 * Custom Venue Freeroll Templates API
 * GET    /api/commander/freerolls/templates          - List saved venue custom templates
 * POST   /api/commander/freerolls/templates          - Save a new custom template (supervisor only)
 * DELETE /api/commander/freerolls/templates?id=uuid  - Delete a saved custom template (supervisor only)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  FREEROLL_QUALIFICATION_TYPE_VALUES,
  FREEROLL_QUALIFICATION_PERIOD_VALUES,
} from '../../../src/lib/commander/freerollTemplates';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/templates');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function getVenueIdFromStaff(staff) {
  if (!staff || staff === true) return null;
  return staff.venue_id === undefined || staff.venue_id === null ? null : parseInt(staff.venue_id, 10);
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

function validateTemplateBody(body) {
  const {
    name,
    badge,
    tagline,
    qualification_type,
    qualification_period,
    qualification_threshold,
    prize_pool,
    max_qualifiers,
    defaults,
  } = body || {};

  if (!name || typeof name !== 'string' || !name.trim()) {
    return 'Template Name Is Required';
  }
  if (name.trim().length > 120) {
    return 'Template Name Must Be 120 Characters Or Fewer';
  }
  if (badge !== undefined && badge !== null && (typeof badge !== 'string' || badge.length > 40)) {
    return 'Template Badge Must Be 40 Characters Or Fewer';
  }
  if (tagline !== undefined && tagline !== null && (typeof tagline !== 'string' || tagline.length > 240)) {
    return 'Template Tagline Must Be 240 Characters Or Fewer';
  }
  if (qualification_type && !FREEROLL_QUALIFICATION_TYPE_VALUES.includes(qualification_type)) {
    return 'Invalid Qualification Type';
  }
  if (qualification_period && !FREEROLL_QUALIFICATION_PERIOD_VALUES.includes(qualification_period)) {
    return 'Invalid Qualification Period';
  }
  const bounded = (v, min, max) =>
    v === undefined || v === null || v === '' || (Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max);
  if (!bounded(qualification_threshold, 0, 100000)) {
    return 'Qualification Threshold Is Out Of Range';
  }
  if (!bounded(prize_pool, 0, 1000000)) {
    return 'Prize Pool Must Be Between 0 And 1,000,000';
  }
  if (!bounded(max_qualifiers, 1, 10000)) {
    return 'Max Qualifiers Must Be Between 1 And 10,000';
  }
  if (defaults !== undefined && defaults !== null) {
    if (typeof defaults !== 'object' || Array.isArray(defaults)) {
      return 'Template Defaults Must Be A JSON Object';
    }
    try {
      if (JSON.stringify(defaults).length > 24000) {
        return 'Template Defaults Payload Exceeds 24KB Limit';
      }
    } catch {
      return 'Template Defaults Must Be Serializable JSON';
    }
  }
  return null;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;

    const venueId = getVenueIdFromStaff(guard);
    if (!venueId) {
      return sendError(res, 403, 'VENUE_REQUIRED', 'Venue Required');
    }

    if (req.method === 'GET') {
      const { data: templates, error } = await getSupabase()
        .from('commander_freeroll_templates')
        .select('*')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      return res.status(200).json({
        success: true,
        data: { templates: templates || [] },
      });
    }

    if (req.method === 'POST') {
      if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Saving A Freeroll Template')) return;
      const errMsg = validateTemplateBody(req.body);
      if (errMsg) return sendError(res, 400, 'VALIDATION_ERROR', errMsg);

      const b = req.body || {};
      const { data: created, error } = await getSupabase()
        .from('commander_freeroll_templates')
        .insert({
          venue_id: venueId,
          name: b.name.trim(),
          badge: b.badge ? b.badge.trim() : null,
          tagline: b.tagline ? b.tagline.trim() : null,
          qualification_type: b.qualification_type || 'cash_hours',
          qualification_period: b.qualification_period || 'weekly',
          qualification_threshold:
            b.qualification_threshold !== undefined && b.qualification_threshold !== null && b.qualification_threshold !== ''
              ? Number(b.qualification_threshold)
              : 0,
          prize_pool:
            b.prize_pool !== undefined && b.prize_pool !== null && b.prize_pool !== ''
              ? Number(b.prize_pool)
              : 0,
          max_qualifiers:
            b.max_qualifiers !== undefined && b.max_qualifiers !== null && b.max_qualifiers !== ''
              ? parseInt(b.max_qualifiers, 10)
              : null,
          defaults: b.defaults && typeof b.defaults === 'object' ? b.defaults : {},
          created_by: guard.id || null,
        })
        .select('*')
        .maybeSingle();
      if (error) throw error;

      return res.status(201).json({
        success: true,
        data: { template: created },
      });
    }

    if (req.method === 'DELETE') {
      if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Deleting A Freeroll Template')) return;
      const templateId = req.query.id || req.body?.id;
      if (!templateId || typeof templateId !== 'string' || !UUID_RE.test(templateId)) {
        return sendError(res, 400, 'INVALID_ID', 'Valid Template UUID Required');
      }

      const { data: deleted, error } = await getSupabase()
        .from('commander_freeroll_templates')
        .delete()
        .eq('id', templateId)
        .eq('venue_id', venueId)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!deleted) {
        return sendError(res, 404, 'NOT_FOUND', 'Template Not Found');
      }

      return res.status(200).json({
        success: true,
        data: { deleted_id: deleted.id },
      });
    }

    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET, POST, DELETE allowed');
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/templates] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
