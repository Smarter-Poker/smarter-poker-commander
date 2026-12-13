/**
 * Single Freeroll Management API
 * GET    /api/commander/freerolls/[id] - Fetch freeroll details (venue-scoped)
 * PUT    /api/commander/freerolls/[id] - Full edit of freeroll config & settings
 * PATCH  /api/commander/freerolls/[id] - Partial update (status lifecycle, settings, etc.)
 * DELETE /api/commander/freerolls/[id] - Delete freeroll (venue-scoped supervisor only)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import {
  FREEROLL_QUALIFICATION_TYPE_VALUES,
  FREEROLL_QUALIFICATION_PERIOD_VALUES,
  FREEROLL_STATUS_VALUES,
  normalizeFreerollSettings,
  deepMergeSettings,
} from '../../../../src/lib/commander/freerollTemplates';
import { freerollFieldError } from '../index';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;

    const freerollId = req.query.id;
    if (!freerollId) {
      return res.status(400).json({ success: false, error: { code: 'MISSING_ID', message: 'Freeroll ID Required' } });
    }

    const { data: existing, error: fetchErr } = await getSupabase()
      .from('commander_freerolls')
      .select('*')
      .eq('id', freerollId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Freeroll Not Found' } });
    }
    if (denyCrossVenue(res, guard, existing, 'Freeroll')) return;

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: { freeroll: { ...existing, settings: normalizeFreerollSettings(existing.settings) } },
      });
    }

    if (req.method === 'PUT' || req.method === 'PATCH') {
      if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Updating A Freeroll')) return;
      return updateFreeroll(req, res, existing);
    }

    if (req.method === 'DELETE') {
      if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Deleting A Freeroll')) return;
      return deleteFreeroll(req, res, existing);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'GET, PUT, PATCH, DELETE allowed' },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function deleteFreeroll(req, res, existing) {
  const { error: delErr } = await getSupabase()
    .from('commander_freerolls')
    .delete()
    .eq('id', existing.id)
    .eq('venue_id', existing.venue_id);
  if (delErr) throw delErr;
  return res.status(200).json({ success: true, data: { deleted_id: existing.id } });
}

async function updateFreeroll(req, res, existing) {
  const body = req.body || {};
  if (body.qualification_type && !FREEROLL_QUALIFICATION_TYPE_VALUES.includes(body.qualification_type)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_QUALIFICATION_TYPE', message: 'Invalid Qualification Type' },
    });
  }
  if (body.qualification_period && !FREEROLL_QUALIFICATION_PERIOD_VALUES.includes(body.qualification_period)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_QUALIFICATION_PERIOD', message: 'Invalid Qualification Period' },
    });
  }
  if (body.status && !FREEROLL_STATUS_VALUES.includes(body.status)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_STATUS', message: 'Invalid Freeroll Status' },
    });
  }
  if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Freeroll Name Required' },
    });
  }
  const fieldError = freerollFieldError(body);
  if (fieldError) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: fieldError } });
  }

  const patch = { updated_at: new Date().toISOString() };
  if (body.name !== undefined) patch.name = body.name.trim();
  if (body.description !== undefined) patch.description = body.description ? String(body.description).trim() : null;
  if (body.template_id !== undefined) patch.template_id = body.template_id || null;
  if (body.qualification_type !== undefined) patch.qualification_type = body.qualification_type;
  if (body.qualification_threshold !== undefined) {
    patch.qualification_threshold = body.qualification_threshold === '' || body.qualification_threshold === null
      ? 0
      : parseFloat(body.qualification_threshold);
  }
  if (body.qualification_period !== undefined) patch.qualification_period = body.qualification_period;
  if (body.qualification_game_types !== undefined) patch.qualification_game_types = body.qualification_game_types;
  if (body.qualification_min_stakes !== undefined) patch.qualification_min_stakes = body.qualification_min_stakes || null;
  if (body.qualification_rules_text !== undefined) patch.qualification_rules_text = body.qualification_rules_text || null;
  if (body.qualification_start !== undefined) patch.qualification_start = body.qualification_start || null;
  if (body.qualification_end !== undefined) patch.qualification_end = body.qualification_end || null;
  if (body.scheduled_date !== undefined) patch.scheduled_date = body.scheduled_date || null;
  if (body.prize_pool !== undefined) {
    patch.prize_pool = body.prize_pool === '' || body.prize_pool === null ? 0 : parseFloat(body.prize_pool);
  }
  if (body.prize_description !== undefined) patch.prize_description = body.prize_description || null;
  if (body.max_qualifiers !== undefined) {
    patch.max_qualifiers = body.max_qualifiers === '' || body.max_qualifiers === null
      ? null
      : parseInt(body.max_qualifiers, 10);
  }
  if (body.status !== undefined) patch.status = body.status;
  if (body.settings !== undefined) {
    const merged = req.method === 'PATCH'
      ? deepMergeSettings(normalizeFreerollSettings(existing.settings), body.settings)
      : normalizeFreerollSettings(body.settings);
    patch.settings = merged;
  }

  const { data: updated, error } = await getSupabase()
    .from('commander_freerolls')
    .update(patch)
    .eq('id', existing.id)
    .eq('venue_id', existing.venue_id)
    .select()
    .maybeSingle();

  if (error) throw error;

  return res.status(200).json({
    success: true,
    data: {
      freeroll: updated ? { ...updated, settings: normalizeFreerollSettings(updated.settings) } : null,
    },
  });
}
