/**
 * Custom Club Freeroll Preset Library API
 * GET    /api/commander/freerolls/club-templates - List venue's custom presets (+ same-operator presets)
 * POST   /api/commander/freerolls/club-templates - Save a reusable custom club freeroll preset
 * DELETE /api/commander/freerolls/club-templates - Delete a venue-owned custom club preset
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import {
  FREEROLL_QUALIFICATION_TYPE_VALUES,
  normalizeFreerollSettings,
} from '../../../src/lib/commander/freerollTemplates';
import { isSafeLogoUrl } from '../../../src/lib/commander/freerollSecurity';
import { isMissingTableError } from '../../../src/lib/commander/dedicatedLedgerAdapter';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/club-templates');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

function getVenueIdFromStaff(staff) {
  if (!staff || staff === true) return null;
  const n = parseInt(staff.venue_id, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Derives a verified operator_group_key from the venue's active owner / subscription
 * so sister venues under the same verified owner share presets without trusting client keys.
 */
async function resolveVerifiedOperatorGroupKey(supabase, venueId) {
  try {
    const [staffRes, subRes] = await Promise.all([
      supabase
        .from('commander_staff')
        .select('user_id, linked_user_id')
        .eq('venue_id', venueId)
        .eq('role', 'owner')
        .eq('is_active', true)
        .limit(20),
      supabase
        .from('commander_subscriptions')
        .select('owner_id')
        .eq('venue_id', venueId)
        .in('status', ['active', 'trialing'])
        .limit(20),
    ]);

    const ownerIds = new Set();
    for (const r of staffRes?.data || []) {
      if (r?.user_id) ownerIds.add(String(r.user_id));
      if (r?.linked_user_id) ownerIds.add(String(r.linked_user_id));
    }
    for (const r of subRes?.data || []) {
      if (r?.owner_id) ownerIds.add(String(r.owner_id));
    }
    if (ownerIds.size === 0) return null;
    const primaryOwner = Array.from(ownerIds).sort()[0];
    return `operator:${primaryOwner}`;
  } catch {
    return null;
  }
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
      return sendError(res, 403, 'NO_VENUE', 'Venue Required');
    }

    if (req.method === 'GET') {
      return handleListTemplates(req, res, venueId);
    }
    if (req.method === 'POST') {
      if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Saving A Custom Club Freeroll Template')) return;
      return handleCreateTemplate(req, res, guard, venueId);
    }
    if (req.method === 'DELETE') {
      if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Deleting A Custom Club Freeroll Template')) return;
      return handleDeleteTemplate(req, res, guard, venueId);
    }

    res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET, POST, and DELETE allowed');
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/club-templates] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}

async function handleListTemplates(req, res, venueId) {
  const supabase = getSupabase();
  const { data: venueTemplates, error: vErr } = await supabase
    .from('commander_freeroll_club_templates')
    .select('*')
    .eq('venue_id', venueId)
    .order('created_at', { ascending: false })
    .limit(100);

  if (vErr) {
    if (isMissingTableError(vErr)) {
      return res.status(200).json({ success: true, data: { templates: [] } });
    }
    throw vErr;
  }

  const ownRows = Array.isArray(venueTemplates) ? venueTemplates : [];
  let operatorGroupKey = await resolveVerifiedOperatorGroupKey(supabase, venueId);
  if (!operatorGroupKey) {
    const rowWithKey = ownRows.find((r) => typeof r?.operator_group_key === 'string' && r.operator_group_key.trim());
    if (rowWithKey) operatorGroupKey = rowWithKey.operator_group_key.trim();
  }

  const mergedById = new Map();
  for (const row of ownRows) {
    if (row?.id) mergedById.set(String(row.id), row);
  }

  if (operatorGroupKey) {
    const { data: operatorTemplates, error: opErr } = await supabase
      .from('commander_freeroll_club_templates')
      .select('*')
      .eq('operator_group_key', operatorGroupKey)
      .order('created_at', { ascending: false })
      .limit(100);
    if (opErr && !isMissingTableError(opErr)) throw opErr;
    for (const row of operatorTemplates || []) {
      if (row?.id && !mergedById.has(String(row.id))) {
        mergedById.set(String(row.id), row);
      }
    }
  }

  return res.status(200).json({
    success: true,
    data: {
      templates: Array.from(mergedById.values()),
      operator_group_key: operatorGroupKey || null,
    },
  });
}

async function handleCreateTemplate(req, res, guard, venueId) {
  const { name, subtitle, category, qualification_type, template_payload } = req.body || {};

  if (!name || typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Template Name Required (1-120 Characters)');
  }
  if (subtitle !== undefined && subtitle !== null && (typeof subtitle !== 'string' || subtitle.length > 240)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Subtitle Must Be 240 Characters Or Fewer');
  }
  if (category !== undefined && category !== null && (typeof category !== 'string' || category.length > 80)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Category Must Be 80 Characters Or Fewer');
  }

  const resolvedQualType = qualification_type || template_payload?.qualification_type || 'cash_hours';
  if (!FREEROLL_QUALIFICATION_TYPE_VALUES.includes(resolvedQualType)) {
    return sendError(res, 400, 'INVALID_QUALIFICATION_TYPE', 'Invalid Qualification Type');
  }

  if (
    template_payload !== undefined &&
    template_payload !== null &&
    (typeof template_payload !== 'object' || Array.isArray(template_payload))
  ) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'template_payload Must Be A JSON Object');
  }

  const rawPayload = template_payload && typeof template_payload === 'object' ? { ...template_payload } : {};
  try {
    if (JSON.stringify(rawPayload).length > 32000) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'template_payload Is Too Large');
    }
  } catch {
    return sendError(res, 400, 'VALIDATION_ERROR', 'template_payload Must Be Serializable');
  }

  if (rawPayload.settings?.sponsor?.logo_url !== undefined && !isSafeLogoUrl(rawPayload.settings.sponsor.logo_url)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Sponsor Logo URL Must Use HTTPS Or A Relative Path');
  }

  const sanitizedPayload = {
    ...rawPayload,
    ...(rawPayload.settings ? { settings: normalizeFreerollSettings(rawPayload.settings) } : {}),
  };

  const supabase = getSupabase();
  const operatorGroupKey = await resolveVerifiedOperatorGroupKey(supabase, venueId);
  const createdByUuid =
    guard?.id && UUID_RE.test(String(guard.id))
      ? guard.id
      : guard?.user_id && UUID_RE.test(String(guard.user_id))
        ? guard.user_id
        : null;

  const insertRow = {
    venue_id: venueId,
    operator_group_key: operatorGroupKey,
    name: name.trim(),
    subtitle: subtitle ? subtitle.trim() : null,
    category: category && category.trim() ? category.trim() : 'Custom Club Preset',
    qualification_type: resolvedQualType,
    template_payload: sanitizedPayload,
    created_by: createdByUuid,
  };

  const { data: created, error: insErr } = await supabase
    .from('commander_freeroll_club_templates')
    .insert(insertRow)
    .select('*')
    .maybeSingle();

  if (insErr) throw insErr;

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: 'freeroll_club_template_created',
      targetType: 'commander_freeroll_club_templates',
      targetId: created?.id || null,
      targetName: insertRow.name,
      message: `Saved Custom Freeroll Preset "${insertRow.name}"`,
      metadata: {
        template_id: created?.id || null,
        qualification_type: resolvedQualType,
        category: insertRow.category,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(201).json({
    success: true,
    data: { template: created || insertRow },
  });
}

async function handleDeleteTemplate(req, res, guard, venueId) {
  const rawId = req.query?.id || req.query?.template_id || req.body?.id || req.body?.template_id;
  if (!rawId || typeof rawId !== 'string' || !UUID_RE.test(rawId)) {
    return sendError(res, 400, 'INVALID_ID', 'Valid Template UUID Required');
  }

  const supabase = getSupabase();
  const { data: existing, error: fetchErr } = await supabase
    .from('commander_freeroll_club_templates')
    .select('id, venue_id, name')
    .eq('id', rawId)
    .maybeSingle();

  if (fetchErr) throw fetchErr;
  if (!existing) {
    return sendError(res, 404, 'NOT_FOUND', 'Club Template Not Found');
  }
  if (denyCrossVenue(res, guard, existing, 'Club Template')) return;

  const { error: delErr } = await supabase
    .from('commander_freeroll_club_templates')
    .delete()
    .eq('id', rawId)
    .eq('venue_id', venueId);

  if (delErr) throw delErr;

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: 'freeroll_club_template_deleted',
      targetType: 'commander_freeroll_club_templates',
      targetId: rawId,
      targetName: existing.name || 'Custom Preset',
      message: `Deleted Custom Freeroll Preset "${existing.name || rawId}"`,
      metadata: { template_id: rawId },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(200).json({
    success: true,
    data: { deleted_id: rawId },
  });
}
