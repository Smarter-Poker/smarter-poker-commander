/**
 * Freerolls API
 * GET  /api/commander/freerolls - List freerolls for a venue (with full counts & normalized settings)
 * POST /api/commander/freerolls - Create a new freeroll (from scratch or 1-click template)
 */
import {
  FREEROLL_QUALIFICATION_TYPE_VALUES,
  FREEROLL_QUALIFICATION_PERIOD_VALUES,
  FREEROLL_STATUS_VALUES,
  normalizeFreerollSettings,
} from '../../../src/lib/commander/freerollTemplates';
import {
  isSafeLogoUrl,
  verifySameOperatorSisterVenues,
  verifyVenueOwnedFreerollRefs,
} from '../../../src/lib/commander/freerollSecurity';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { voucherConfigNeedsCompRole, VOUCHER_CONFIG_ROLES } from '../../../src/lib/commander/freerollSecurity';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getVenueIdFromStaff(staff) {
  if (!staff || staff === true) return null;
  return staff.venue_id === undefined || staff.venue_id === null ? null : parseInt(staff.venue_id, 10);
}

// Auth: STAFF_WRITE - requires supervisor role (owner, manager, admin, dual rate, floor)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;

    if (req.method === 'POST') {
      if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Creating A Freeroll')) return;
      return createFreeroll(req, res, guard);
    }
    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'GET and POST allowed' },
      });
    }

    return listFreerolls(req, res, guard);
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

async function listFreerolls(req, res, staff) {
  try {
    const venueId = getVenueIdFromStaff(staff);
    const { status, limit = 50 } = req.query;

    let query = getSupabase()
      .from('commander_freerolls')
      .select('*')
      .order('scheduled_date', { ascending: false, nullsFirst: false })
      .limit(Math.min(parseInt(limit, 10) || 50, 500));

    if (!venueId) return res.status(403).json({ success: false, error: 'Venue Required' });
    query = query.eq('venue_id', venueId);

    if (status) {
      query = query.eq('status', status);
    }

    const { data: freerolls, error } = await query;

    if (error) {
      if (error.code === '42P01' || /relation .* does not exist/i.test(error.message || '')) {
        console.warn('[freerolls] commander_freerolls table not provisioned; returning empty list');
        return res.status(200).json({
          success: true,
          data: { freerolls: [] },
          feature_disabled: true,
          reason: 'commander_freerolls table not provisioned in this Supabase project',
        });
      }
      console.warn('Freerolls fetch error:', error);
      throw error;
    }

    const freerollIds = (freerolls || []).map((f) => f.id);
    const qualCounts = {};
    if (freerollIds.length) {
      const pageSize = 1000;
      for (let from = 0; ; from += pageSize) {
        const { data: quals, error: qualErr } = await getSupabase()
          .from('commander_freeroll_qualifications')
          .select('freeroll_id, is_qualified, is_alternate, rsvp_status, seeded_entry_id, audit_flag, dealer_addon_paid, dealer_addon_amount, attendance:commander_freeroll_attendance(registered_at,checked_in_at)')
          .in('freeroll_id', freerollIds)
          .range(from, from + pageSize - 1);
        if (qualErr) throw qualErr;
        for (const row of quals || []) {
          const counts = (qualCounts[row.freeroll_id] ||= {
            total: 0,
            qualified: 0,
            registered: 0,
            checked_in: 0,
            alternates: 0,
            rsvp_confirmed: 0,
            seeded: 0,
            flagged: 0,
            addon_collected: 0,
          });
          counts.total += 1;
          if (row.is_qualified) counts.qualified += 1;
          if (row.is_alternate) counts.alternates += 1;
          if (row.rsvp_status === 'confirmed') counts.rsvp_confirmed += 1;
          if (row.seeded_entry_id) counts.seeded += 1;
          if (row.audit_flag) counts.flagged += 1;
          if (row.dealer_addon_paid) {
            counts.addon_collected += Number(row.dealer_addon_amount) || 0;
          }
          const att = Array.isArray(row.attendance) ? row.attendance[0] : row.attendance;
          if (att?.registered_at) counts.registered += 1;
          if (att?.checked_in_at) counts.checked_in += 1;
        }
        if ((quals || []).length < pageSize) break;
      }
    }

    const enriched = (freerolls || []).map((fr) => ({
      ...fr,
      settings: normalizeFreerollSettings(fr.settings),
      total_tracked: qualCounts[fr.id]?.total || 0,
      qualified_count: qualCounts[fr.id]?.qualified || 0,
      registered_count: qualCounts[fr.id]?.registered || 0,
      checked_in_count: qualCounts[fr.id]?.checked_in || 0,
      alternate_count: qualCounts[fr.id]?.alternates || 0,
      rsvp_confirmed_count: qualCounts[fr.id]?.rsvp_confirmed || 0,
      seeded_count: qualCounts[fr.id]?.seeded || 0,
      flagged_count: qualCounts[fr.id]?.flagged || 0,
      addon_collected: Math.round((qualCounts[fr.id]?.addon_collected || 0) * 100) / 100,
    }));

    return res.status(200).json({
      success: true,
      data: { freerolls: enriched },
    });
  } catch (error) {
    console.warn('Freerolls error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Freerolls' },
    });
  }
}

async function createFreeroll(req, res, guard) {
  const venueId = guard.venue_id || getVenueIdFromStaff(guard);
  const {
    name,
    description,
    template_id,
    qualification_type,
    qualification_threshold,
    qualification_period,
    qualification_game_types,
    qualification_min_stakes,
    qualification_rules_text,
    qualification_start,
    qualification_end,
    scheduled_date,
    prize_pool,
    prize_description,
    max_qualifiers,
    status,
    is_public,
    parent_series_id,
    feeder_target_freeroll_id,
    recurrence_rule,
    settings,
  } = req.body || {};

  if (qualification_type && !FREEROLL_QUALIFICATION_TYPE_VALUES.includes(qualification_type)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_QUALIFICATION_TYPE', message: 'Invalid Qualification Type' },
    });
  }

  if (qualification_period && !FREEROLL_QUALIFICATION_PERIOD_VALUES.includes(qualification_period)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_QUALIFICATION_PERIOD', message: 'Invalid Qualification Period' },
    });
  }

  if (status && !FREEROLL_STATUS_VALUES.includes(status)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_STATUS', message: 'Invalid Freeroll Status' },
    });
  }

  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Freeroll Name Required' },
    });
  }
  const fieldError = freerollFieldError(req.body || {});
  if (fieldError) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: fieldError } });
  }

  const normalizedSettings = normalizeFreerollSettings(settings);
  if (
    voucherConfigNeedsCompRole(null, normalizedSettings) &&
    denyUnlessRole(res, guard, VOUCHER_CONFIG_ROLES, 'Setting A Club Voucher Value')
  ) {
    return;
  }

  try {
    const supabase = getSupabase();

    if (normalizedSettings.sister_venues?.enabled && Array.isArray(normalizedSettings.sister_venues.venue_ids) && normalizedSettings.sister_venues.venue_ids.length > 0) {
      let sisterCheck;
      try {
        sisterCheck = await verifySameOperatorSisterVenues(
          supabase,
          venueId,
          normalizedSettings.sister_venues.venue_ids
        );
      } catch (sisErr) {
        console.warn('[freerolls/create] sister venue verification unavailable:', sisErr?.message || sisErr);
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

    const refError = await verifyVenueOwnedFreerollRefs(supabase, venueId, {
      linkedTournamentId: normalizedSettings.linked_tournament_id,
      parentSeriesId: parent_series_id,
    });
    if (refError) {
      return res.status(refError.status).json({
        success: false,
        error: { code: refError.code, message: refError.message },
      });
    }

    const resolvedFeederTargetId = feeder_target_freeroll_id || null;
    if (resolvedFeederTargetId) {
      const feederErr = await verifyFeederTargetFreeroll(supabase, venueId, resolvedFeederTargetId);
      if (feederErr) {
        return res.status(feederErr.status).json({
          success: false,
          error: { code: feederErr.code, message: feederErr.message },
        });
      }
    }

    const resolvedRecurrenceRule = buildRecurrenceRuleFromSettings(recurrence_rule, normalizedSettings, req.body);
    const baseInsertRow = {
      venue_id: venueId,
      name: name.trim(),
      description: description?.trim() || null,
      template_id: template_id || null,
      qualification_type: qualification_type || 'cash_hours',
      qualification_threshold: qualification_threshold ? parseFloat(qualification_threshold) : 0,
      qualification_period: qualification_period || 'weekly',
      qualification_game_types: qualification_game_types || ['nlhe'],
      qualification_min_stakes: qualification_min_stakes || null,
      qualification_rules_text: qualification_rules_text || null,
      qualification_start: qualification_start || null,
      qualification_end: qualification_end || null,
      scheduled_date: scheduled_date || null,
      prize_pool: prize_pool ? parseFloat(prize_pool) : 0,
      prize_description: prize_description || null,
      max_qualifiers: max_qualifiers ? parseInt(max_qualifiers, 10) : null,
      status: status || 'upcoming',
      is_public: Boolean(is_public),
      parent_series_id: parent_series_id || null,
      ...(resolvedFeederTargetId !== null ? { feeder_target_freeroll_id: resolvedFeederTargetId } : {}),
      settings: normalizedSettings,
      created_by: guard.id || null,
    };

    let { data: freeroll, error } = await supabase
      .from('commander_freerolls')
      .insert(
        resolvedRecurrenceRule !== undefined
          ? { ...baseInsertRow, recurrence_rule: resolvedRecurrenceRule }
          : baseInsertRow
      )
      .select()
      .maybeSingle();

    if (error && (resolvedRecurrenceRule !== undefined || resolvedFeederTargetId !== null) && (String(error.code || '') === '42703' || String(error.code || '') === 'PGRST204')) {
      const { feeder_target_freeroll_id: _ft, ...fallbackRow } = baseInsertRow;
      const retry = await supabase
        .from('commander_freerolls')
        .insert(fallbackRow)
        .select()
        .maybeSingle();
      freeroll = retry.data;
      error = retry.error;
    }

    if (error) throw error;

    try {
      await recordStaffAction({
        staff: guard,
        req,
        category: 'promotion',
        action: 'freeroll_created',
        targetType: 'commander_freerolls',
        targetId: freeroll?.id || null,
        targetName: freeroll?.name || name.trim(),
        message: `Created Freeroll "${freeroll?.name || name.trim()}"`,
        metadata: {
          freeroll_id: freeroll?.id || null,
          template_id: template_id || null,
          qualification_type: baseInsertRow.qualification_type,
          qualification_threshold: baseInsertRow.qualification_threshold,
          prize_pool: baseInsertRow.prize_pool,
          scheduled_date: baseInsertRow.scheduled_date,
        },
      });
    } catch {
      /* best-effort staff audit */
    }

    return res.status(201).json({
      success: true,
      data: {
        freeroll: freeroll ? { ...freeroll, settings: normalizeFreerollSettings(freeroll.settings) } : null,
      },
    });
  } catch (error) {
    try {
      reportApiError(error, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('Create freeroll error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
    });
  }
}

// Bounds on a freeroll create/update payload. Pure.
export function freerollFieldError(b) {
  const text = {
    name: 120,
    description: 1000,
    template_id: 80,
    qualification_rules_text: 2500,
    prize_description: 500,
    qualification_min_stakes: 80,
    qualification_period: 40,
    status: 40,
  };
  for (const [key, max] of Object.entries(text)) {
    const v = b[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' || v.length > max) return 'A Freeroll Field Is Too Long';
  }
  if (b.qualification_game_types !== undefined && b.qualification_game_types !== null) {
    const g = b.qualification_game_types;
    if (!Array.isArray(g) || g.length > 30 || g.some((x) => typeof x !== 'string' || x.length > 40)) {
      return 'Game Types Must Be A Short List';
    }
  }
  if (b.settings?.sponsor?.logo_url !== undefined && !isSafeLogoUrl(b.settings.sponsor.logo_url)) {
    return 'Sponsor Logo URL Must Use HTTPS Or A Relative Path';
  }
  if (b.settings !== undefined && b.settings !== null) {
    if (typeof b.settings !== 'object' || Array.isArray(b.settings)) {
      return 'Freeroll Settings Must Be An Object';
    }
    try {
      if (JSON.stringify(b.settings).length > 24000) return 'Freeroll Settings Payload Is Too Large';
    } catch {
      return 'Freeroll Settings Must Be Serializable';
    }
  }
  if (b.parent_series_id !== undefined && b.parent_series_id !== null && b.parent_series_id !== '') {
    if (typeof b.parent_series_id !== 'string' || !UUID_RE.test(b.parent_series_id)) {
      return 'Parent Series ID Must Be A Valid UUID';
    }
  }
  if (b.feeder_target_freeroll_id !== undefined && b.feeder_target_freeroll_id !== null && b.feeder_target_freeroll_id !== '') {
    if (typeof b.feeder_target_freeroll_id !== 'string' || !UUID_RE.test(b.feeder_target_freeroll_id)) {
      return 'Feeder Target Freeroll ID Must Be A Valid UUID';
    }
  }
  if (b.recurrence_rule !== undefined && b.recurrence_rule !== null) {
    if (typeof b.recurrence_rule !== 'object' || Array.isArray(b.recurrence_rule)) {
      return 'Recurrence Rule Must Be An Object';
    }
    try {
      if (JSON.stringify(b.recurrence_rule).length > 4000) return 'Recurrence Rule Payload Is Too Large';
    } catch {
      return 'Recurrence Rule Must Be Serializable';
    }
  }
  const bounded = (v, max) =>
    v === undefined || v === null || v === '' || (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= max);
  if (!bounded(b.prize_pool, 1000000)) return 'Prize Pool Must Be Between 0 And 1,000,000';
  if (!bounded(b.qualification_threshold, 100000)) return 'Qualification Threshold Is Out Of Range';
  if (!bounded(b.max_qualifiers, 10000)) return 'Max Qualifiers Is Out Of Range';
  return null;
}

export function buildRecurrenceRuleFromSettings(explicitRule, normalizedSettings, rawBody = {}) {
  if (explicitRule !== undefined) {
    return explicitRule === null ? null : { ...explicitRule };
  }
  const hasRecurringUpdate =
    rawBody?.settings?.recurring !== undefined || Boolean(normalizedSettings?.recurring?.auto_rollover);
  if (!hasRecurringUpdate || !normalizedSettings?.recurring) return undefined;
  return {
    auto_rollover: Boolean(normalizedSettings.recurring.auto_rollover),
    cadence: String(normalizedSettings.recurring.cadence || 'weekly'),
    carry_progressive_pool: normalizedSettings.recurring.carry_progressive_pool !== false,
    next_spawned_freeroll_id: normalizedSettings.recurring.next_spawned_freeroll_id || null,
  };
}

export async function verifyFeederTargetFreeroll(supabase, venueId, feederTargetId, selfFreerollId = null) {
  if (feederTargetId === undefined || feederTargetId === null || feederTargetId === '') return null;
  if (typeof feederTargetId !== 'string' || !UUID_RE.test(feederTargetId)) {
    return { status: 400, code: 'VALIDATION_ERROR', message: 'Valid feeder_target_freeroll_id UUID Required' };
  }
  if (selfFreerollId && String(feederTargetId) === String(selfFreerollId)) {
    return {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Feeder Target Freeroll Cannot Reference Itself',
    };
  }
  const { data: targetFr, error: tErr } = await supabase
    .from('commander_freerolls')
    .select('id, venue_id')
    .eq('id', feederTargetId)
    .maybeSingle();
  if (tErr) throw tErr;
  if (!targetFr) {
    return { status: 404, code: 'NOT_FOUND', message: 'Feeder Target Freeroll Not Found' };
  }
  if (parseInt(targetFr.venue_id, 10) !== parseInt(venueId, 10)) {
    return {
      status: 403,
      code: 'FORBIDDEN',
      message: 'Feeder Target Freeroll Does Not Belong To This Venue',
    };
  }
  return null;
}
