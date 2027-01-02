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
import { OWNER_MANAGER_ADMIN } from '../../../../src/lib/commander/promotionRoles';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import {
  FREEROLL_QUALIFICATION_TYPE_VALUES,
  FREEROLL_QUALIFICATION_PERIOD_VALUES,
  FREEROLL_STATUS_VALUES,
  normalizeFreerollSettings,
  deepMergeSettings,
} from '../../../../src/lib/commander/freerollTemplates';
import {
  isReservedJackpotPoolKey,
  verifySameOperatorSisterVenues,
  verifyVenueOwnedFreerollRefs,
  voucherConfigNeedsCompRole,
  VOUCHER_CONFIG_ROLES,
} from '../../../../src/lib/commander/freerollSecurity';
import { QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';
import { recordStaffAction } from '../../../../src/lib/commander/staffAudit';
import {
  freerollFieldError,
  buildRecurrenceRuleFromSettings,
  verifyFeederTargetFreeroll,
} from '../index';
import { UUID_RE, isValidRouteUuid } from '../../../../src/lib/commander/uuidGuard';
import { isClubJaqkProtectedDemoMutation } from '../../../../src/lib/commander/clubJaqkDemo24x7';

export { UUID_RE };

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

    const rawFreerollId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
    const freerollId = typeof rawFreerollId === 'string' ? rawFreerollId.trim() : '';
    if (!freerollId || !isValidRouteUuid(freerollId, { allowLegacyTestStub: true })) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Valid Freeroll UUID Required' } });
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
      return updateFreeroll(req, res, existing, guard);
    }

    if (req.method === 'DELETE') {
      if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Deleting A Freeroll')) return;
      return deleteFreeroll(req, res, existing, guard);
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

export function computeFreerollAuditDiff(beforeRow = {}, afterRow = {}) {
  const beforeSettings = normalizeFreerollSettings(beforeRow?.settings);
  const afterSettings = normalizeFreerollSettings(afterRow?.settings);

  const extractTracked = (row, settings) => ({
    name: row?.name ?? null,
    status: row?.status ?? null,
    prize_pool: Number(row?.prize_pool) || 0,
    qualification_type: row?.qualification_type ?? null,
    qualification_threshold: Number(row?.qualification_threshold) || 0,
    scheduled_date: row?.scheduled_date ?? null,
    double_qualifier_voucher_value: Number(settings?.double_qualifier_voucher_value) || 0,
    promo_fund_pool_key:
      row?.promo_fund_pool_key || settings?.progressive_pool?.promo_fund_pool_key || null,
  });

  const prev = extractTracked(beforeRow, beforeSettings);
  const next = extractTracked(afterRow, afterSettings);
  const diff = {};
  for (const key of Object.keys(prev)) {
    if (prev[key] !== next[key]) {
      diff[key] = { before: prev[key], after: next[key] };
    }
  }
  return diff;
}

async function deleteFreeroll(req, res, existing, guard) {
  if (isClubJaqkProtectedDemoMutation(req, guard, existing.venue_id)) {
    return res.status(403).json({
      success: false,
      code: 'DEMO_PROTECTED',
      demo_protected: true,
      error: {
        code: 'DEMO_PROTECTED',
        message: 'Sample Qualifying Freerolls Cannot Be Deleted In Shared 24/7 Demo Mode.',
      },
    });
  }
  const { error: delErr } = await getSupabase()
    .from('commander_freerolls')
    .delete()
    .eq('id', existing.id)
    .eq('venue_id', existing.venue_id);
  if (delErr) throw delErr;

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: 'freeroll_cancelled',
      targetType: 'commander_freerolls',
      targetId: existing.id,
      targetName: existing.name || 'Freeroll',
      message: `Deleted / Cancelled Freeroll "${existing.name || existing.id}"`,
      metadata: {
        freeroll_id: existing.id,
        previous_status: existing.status || null,
        prize_pool: Number(existing.prize_pool) || 0,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(200).json({ success: true, data: { deleted_id: existing.id } });
}

async function updateFreeroll(req, res, existing, guard) {
  const body = req.body || {};
  if (
    body.status !== undefined
    && ['cancelled', 'closed', 'completed', 'archived'].includes(
      String(body.status || '').trim().toLowerCase(),
    )
    && isClubJaqkProtectedDemoMutation(req, guard, existing.venue_id)
  ) {
    return res.status(403).json({
      success: false,
      code: 'DEMO_PROTECTED',
      demo_protected: true,
      error: {
        code: 'DEMO_PROTECTED',
        message: 'Sample Qualifying Freerolls Cannot Be Cancelled Or Closed In Shared 24/7 Demo Mode.',
      },
    });
  }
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
  if (body.is_public !== undefined) patch.is_public = Boolean(body.is_public);
  if (body.frozen_at !== undefined) patch.frozen_at = body.frozen_at || null;
  if (body.rsvp_sent_at !== undefined) patch.rsvp_sent_at = body.rsvp_sent_at || null;
  if (body.parent_series_id !== undefined) patch.parent_series_id = body.parent_series_id || null;
  if (body.feeder_target_freeroll_id !== undefined) {
    patch.feeder_target_freeroll_id = body.feeder_target_freeroll_id || null;
  }
  if (body.promo_fund_pool_key !== undefined) {
    patch.promo_fund_pool_key = body.promo_fund_pool_key ? String(body.promo_fund_pool_key).trim() : null;
  }
  if (body.settings !== undefined) {
    const merged = req.method === 'PATCH'
      ? deepMergeSettings(normalizeFreerollSettings(existing.settings), body.settings)
      : normalizeFreerollSettings(body.settings);
    patch.settings = merged;
    if (
      voucherConfigNeedsCompRole(normalizeFreerollSettings(existing.settings), merged) &&
      denyUnlessRole(res, guard, VOUCHER_CONFIG_ROLES, 'Setting A Club Voucher Value')
    ) {
      return;
    }
  }

  // Enforce OWNER_MANAGER_ADMIN & reserved-jackpot-pool guard on any promo_fund_pool_key update.
  const prevPoolKey = String(
    existing.promo_fund_pool_key ||
      normalizeFreerollSettings(existing.settings)?.progressive_pool?.promo_fund_pool_key ||
      ''
  ).trim();
  const topPoolKeyProvided = body.promo_fund_pool_key !== undefined;
  const settingsPoolKeyProvided = body.settings?.progressive_pool?.promo_fund_pool_key !== undefined;
  if (topPoolKeyProvided || settingsPoolKeyProvided) {
    const nextPoolKey = topPoolKeyProvided
      ? String(patch.promo_fund_pool_key || '').trim()
      : String(patch.settings?.progressive_pool?.promo_fund_pool_key || '').trim();
    if (nextPoolKey && nextPoolKey.length > 80) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Promo Fund Pool Key Must Be 80 Characters Or Fewer' },
      });
    }
    if (nextPoolKey && !/^[a-zA-Z0-9_:-]{1,80}$/.test(nextPoolKey)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Promo Fund Pool Key Contains Invalid Characters' },
      });
    }
    if (nextPoolKey && isReservedJackpotPoolKey(nextPoolKey)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Freeroll Promo Fund Cannot Be A Jackpot Pool' },
      });
    }
    if (nextPoolKey !== prevPoolKey || (topPoolKeyProvided && nextPoolKey !== '')) {
      if (denyUnlessRole(res, guard, OWNER_MANAGER_ADMIN, 'Updating Freeroll Promo Fund Pool Key')) return;
    }
  }
  if (
    body.recurrence_rule !== undefined ||
    (body.settings !== undefined && (req.method === 'PUT' || body.settings?.recurring !== undefined))
  ) {
    const nextRecurrence = buildRecurrenceRuleFromSettings(
      body.recurrence_rule,
      patch.settings || normalizeFreerollSettings(existing.settings),
      { settings: { recurring: body.settings?.recurring ?? (patch.settings || existing.settings)?.recurring } }
    );
    if (nextRecurrence !== undefined) {
      patch.recurrence_rule = nextRecurrence;
    }
  }

  const effectiveSettingsForValidation = patch.settings || normalizeFreerollSettings(existing.settings);
  if (
    body.settings !== undefined &&
    effectiveSettingsForValidation.sister_venues?.enabled &&
    Array.isArray(effectiveSettingsForValidation.sister_venues.venue_ids) &&
    effectiveSettingsForValidation.sister_venues.venue_ids.length > 0
  ) {
    let sisterCheck;
    try {
      sisterCheck = await verifySameOperatorSisterVenues(
        getSupabase(),
        existing.venue_id,
        effectiveSettingsForValidation.sister_venues.venue_ids
      );
    } catch (sisErr) {
      console.warn('[freerolls/update] sister venue verification unavailable:', sisErr?.message || sisErr);
      return res.status(503).json({
        success: false,
        error: { code: 'OPERATOR_CHECK_UNAVAILABLE', message: 'Sister Venue Ownership Verification Temporarily Unavailable' },
      });
    }
    if (sisterCheck.unauthorized.length > 0) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Sister Venue Pooling Requires Shared Venue Ownership' },
      });
    }
  }

  const refError = await verifyVenueOwnedFreerollRefs(getSupabase(), existing.venue_id, {
    linkedTournamentId:
      body.settings !== undefined ? effectiveSettingsForValidation.linked_tournament_id : null,
    parentSeriesId: body.parent_series_id !== undefined ? patch.parent_series_id : null,
  });
  if (refError) {
    return res.status(refError.status).json({
      success: false,
      error: { code: refError.code, message: refError.message },
    });
  }

  if (body.feeder_target_freeroll_id !== undefined && patch.feeder_target_freeroll_id) {
    const feederErr = await verifyFeederTargetFreeroll(
      getSupabase(),
      existing.venue_id,
      patch.feeder_target_freeroll_id,
      existing.id
    );
    if (feederErr) {
      return res.status(feederErr.status).json({
        success: false,
        error: { code: feederErr.code, message: feederErr.message },
      });
    }
  }

  // When transitioning to 'closed' without an existing freeze timestamp,
  // record an immutable snapshot in commander_freeroll_snapshots and set frozen_at.
  if (body.status === 'closed' && !existing.frozen_at) {
    const frozenAt = new Date().toISOString();
    patch.frozen_at = frozenAt;
    const roster = [];
    const pageSize = 500;
    for (let from = 0; ; from += pageSize) {
      const { data: page, error: rosterErr } = await getSupabase()
        .from('commander_freeroll_qualifications')
        .select(QUALIFICATION_COLUMNS)
        .eq('freeroll_id', existing.id)
        .range(from, from + pageSize - 1);
      if (rosterErr) throw rosterErr;
      const list = Array.isArray(page) ? page : [];
      roster.push(...list);
      if (list.length < pageSize) break;
    }

    const qualifiedCount = roster.filter((r) => r.is_qualified && !r.is_alternate).length;
    const alternateCount = roster.filter((r) => r.is_alternate).length;
    const effectiveSettings = patch.settings || normalizeFreerollSettings(existing.settings);
    const { error: snapErr } = await getSupabase()
      .from('commander_freeroll_snapshots')
      .insert({
        freeroll_id: existing.id,
        venue_id: existing.venue_id,
        frozen_by: guard?.id || null,
        frozen_by_name: guard?.display_name || guard?.role || 'Staff',
        reason: 'Qualification Window Closed',
        qualified_count: qualifiedCount,
        alternate_count: alternateCount,
        total_tracked: roster.length,
        roster_snapshot: roster,
        rules_snapshot: {
          qualification_type: patch.qualification_type ?? existing.qualification_type,
          qualification_threshold: patch.qualification_threshold ?? existing.qualification_threshold,
          qualification_period: patch.qualification_period ?? existing.qualification_period,
          qualification_start: patch.qualification_start ?? existing.qualification_start,
          qualification_end: patch.qualification_end ?? existing.qualification_end,
          prize_pool: patch.prize_pool ?? existing.prize_pool,
          max_qualifiers: patch.max_qualifiers ?? existing.max_qualifiers,
          settings: effectiveSettings,
        },
      });
    if (snapErr) throw snapErr;
  }

  const beforeSnapshot = {
    ...existing,
    settings:
      existing?.settings && typeof existing.settings === 'object'
        ? JSON.parse(JSON.stringify(existing.settings))
        : existing?.settings ?? null,
  };

  let { data: updated, error } = await getSupabase()
    .from('commander_freerolls')
    .update(patch)
    .eq('id', existing.id)
    .eq('venue_id', existing.venue_id)
    .select()
    .maybeSingle();

  if (
    error &&
    patch.recurrence_rule !== undefined &&
    (String(error.code || '') === '42703' || String(error.code || '') === 'PGRST204')
  ) {
    const { recurrence_rule: _omit, ...fallbackPatch } = patch;
    const retry = await getSupabase()
      .from('commander_freerolls')
      .update(fallbackPatch)
      .eq('id', existing.id)
      .eq('venue_id', existing.venue_id)
      .select()
      .maybeSingle();
    updated = retry.data;
    error = retry.error;
  }

  if (error) throw error;

  const afterRow = updated || { ...beforeSnapshot, ...patch };
  const diff = computeFreerollAuditDiff(beforeSnapshot, afterRow);
  const auditAction = patch.status === 'cancelled' && existing.status !== 'cancelled'
    ? 'freeroll_cancelled'
    : 'freeroll_updated';

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: auditAction,
      targetType: 'commander_freerolls',
      targetId: existing.id,
      targetName: afterRow.name || existing.name || 'Freeroll',
      changes: diff,
      message:
        auditAction === 'freeroll_cancelled'
          ? `Cancelled Freeroll "${afterRow.name || existing.name}"`
          : `Updated Freeroll "${afterRow.name || existing.name}"`,
      metadata: {
        freeroll_id: existing.id,
        changed_fields: Object.keys(diff),
        diff,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(200).json({
    success: true,
    data: {
      freeroll: updated ? { ...updated, settings: normalizeFreerollSettings(updated.settings) } : null,
    },
  });
}
