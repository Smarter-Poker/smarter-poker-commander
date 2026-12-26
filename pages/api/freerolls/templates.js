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
  buildDefaultFreerollSettings,
  normalizeFreerollSettings,
} from '../../../src/lib/commander/freerollTemplates';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_SETTINGS_SHAPE = buildDefaultFreerollSettings();
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EXTRA_ALLOWED_TOP_KEYS = new Set([
  'qualification_game_types',
  'qualification_min_stakes',
  'qualification_rules_text',
  'prize_description',
  'is_public',
  'settings',
]);
const ALLOWED_TOP_DEFAULT_KEYS = new Set([
  ...Object.keys(DEFAULT_SETTINGS_SHAPE),
  ...EXTRA_ALLOWED_TOP_KEYS,
]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

const NUMERIC_BOUNDS = {
  prize_seats_count: [0, 1000],
  prize_seat_value: [0, 1000000],
  points_threshold: [0, 10000000],
  top_n_cutoff: [0, 10000],
  min_sessions: [0, 10000],
  new_player_window_days: [0, 3650],
  off_peak_multiplier: [0.5, 10],
  points_redemption_cost: [0, 10000000],
  double_qualifier_bonus_chips: [0, 10000000],
  double_qualifier_voucher_value: [0, 100000],
  'points_config.attendance_points': [0, 100000],
  'points_config.on_time_bonus_points': [0, 100000],
  'points_config.itm_bonus_points': [0, 100000],
  'points_config.final_table_bonus_points': [0, 100000],
  'points_config.final_table_size': [2, 10],
  'points_config.knockout_points': [0, 100000],
  'points_config.sqrt_scale': [1, 10000],
  'points_config.points_per_cash_hour': [0, 100000],
  'stack_config.base_chips': [0, 10000000],
  'stack_config.unit_bonus_chips': [0, 10000000],
  'stack_config.unit_step': [0.1, 100000],
  'stack_config.max_chips_cap': [0, 100000000],
  'bonus_chips.early_bird_chips': [0, 10000000],
  'bonus_chips.early_bird_minutes_before': [0, 1440],
  'bonus_chips.dealer_addon_fee': [0, 100000],
  'bonus_chips.dealer_addon_chips': [0, 10000000],
  'bonus_chips.vip_bonus_chips': [0, 10000000],
  'tournament_config.blind_level_minutes': [1, 240],
  'tournament_config.rebuy_cost': [0, 100000],
  'tournament_config.rebuy_chips': [0, 10000000],
  'tournament_config.rebuy_until_level': [0, 100],
  'tournament_config.max_rebuys': [0, 100],
  'tournament_config.addon_cost': [0, 100000],
  'tournament_config.addon_chips': [0, 10000000],
  'tournament_config.bounty_amount': [0, 100000],
  'registration_rules.checkin_opens_minutes': [0, 10080],
  'registration_rules.checkin_closes_minutes': [0, 1440],
  'registration_rules.late_reg_levels': [0, 100],
  'registration_rules.alternate_cutoff_level': [0, 100],
  'registration_rules.min_age': [18, 99],
  'sponsor.contribution_amount': [0, 10000000],
  'tax_reporting.flag_1099_threshold': [0, 1000000],
  'tax_reporting.flag_w2g_threshold': [0, 1000000],
  'progressive_pool.rate_per_hour': [0, 100000],
  'progressive_pool.cap': [0, 10000000],
  'security_controls.pin_chip_threshold': [0, 10000000],
};

export function validateAndSanitizeTemplateDefaults(rawDefaults) {
  if (rawDefaults === undefined || rawDefaults === null) {
    return { ok: true, defaults: {} };
  }
  if (!isPlainObject(rawDefaults)) {
    return { ok: false, error: 'Template Defaults Must Be A JSON Object' };
  }
  try {
    if (JSON.stringify(rawDefaults).length > 24000) {
      return { ok: false, error: 'Template Defaults Payload Exceeds 24KB Limit' };
    }
  } catch {
    return { ok: false, error: 'Template Defaults Must Be Serializable JSON' };
  }

  for (const key of Object.keys(rawDefaults)) {
    if (FORBIDDEN_KEYS.has(key) || !ALLOWED_TOP_DEFAULT_KEYS.has(key)) {
      return { ok: false, error: `Unsupported Template Defaults Key: ${String(key).slice(0, 40)}` };
    }
  }

  const checkSection = (sectionObj, shapeObj, prefix = '') => {
    for (const [k, v] of Object.entries(sectionObj)) {
      if (FORBIDDEN_KEYS.has(k)) {
        return `Forbidden Key In Template Defaults: ${k}`;
      }
      if (shapeObj && !Object.prototype.hasOwnProperty.call(shapeObj, k)) {
        return `Unsupported Template Defaults Key: ${prefix ? `${prefix}.${k}` : k}`;
      }
      const pathKey = prefix ? `${prefix}.${k}` : k;
      if (NUMERIC_BOUNDS[pathKey] && v !== undefined && v !== null && v !== '') {
        const num = Number(v);
        const [min, max] = NUMERIC_BOUNDS[pathKey];
        if (!Number.isFinite(num) || num < min || num > max) {
          return `Template Default "${pathKey}" Must Be Between ${min} And ${max}`;
        }
      }
      const shapeVal = shapeObj ? shapeObj[k] : undefined;
      if (isPlainObject(shapeVal)) {
        if (!isPlainObject(v)) {
          return `Template Default "${pathKey}" Must Be An Object`;
        }
        const nestedErr = checkSection(v, shapeVal, pathKey);
        if (nestedErr) return nestedErr;
      }
    }
    return null;
  };

  const settingsCandidate = isPlainObject(rawDefaults.settings)
    ? { ...rawDefaults, ...rawDefaults.settings }
    : rawDefaults;
  delete settingsCandidate.settings;

  const settingsOnly = {};
  for (const [k, v] of Object.entries(settingsCandidate)) {
    if (EXTRA_ALLOWED_TOP_KEYS.has(k)) continue;
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS_SHAPE, k)) {
      return { ok: false, error: `Unsupported Template Defaults Key: ${String(k).slice(0, 40)}` };
    }
    settingsOnly[k] = v;
  }

  const sectionErr = checkSection(settingsOnly, DEFAULT_SETTINGS_SHAPE, '');
  if (sectionErr) return { ok: false, error: sectionErr };

  if (Array.isArray(settingsOnly.stack_config?.tiers)) {
    if (settingsOnly.stack_config.tiers.length > 25) {
      return { ok: false, error: 'stack_config.tiers Cannot Exceed 25 Tiers' };
    }
    for (const tier of settingsOnly.stack_config.tiers) {
      if (!isPlainObject(tier)) return { ok: false, error: 'Each Stack Tier Must Be An Object' };
      const chips = Number(tier.chips ?? 0);
      const minVal = Number(tier.min_value ?? 0);
      if (!Number.isFinite(chips) || chips < 0 || chips > 10000000 || !Number.isFinite(minVal) || minVal < 0 || minVal > 1000000) {
        return { ok: false, error: 'Stack Tier Values Out Of Range' };
      }
    }
  }

  if (rawDefaults.qualification_rules_text !== undefined && rawDefaults.qualification_rules_text !== null) {
    if (typeof rawDefaults.qualification_rules_text !== 'string' || rawDefaults.qualification_rules_text.length > 2000) {
      return { ok: false, error: 'qualification_rules_text Must Be A String Of 2,000 Characters Or Fewer' };
    }
  }
  if (rawDefaults.prize_description !== undefined && rawDefaults.prize_description !== null) {
    if (typeof rawDefaults.prize_description !== 'string' || rawDefaults.prize_description.length > 500) {
      return { ok: false, error: 'prize_description Must Be A String Of 500 Characters Or Fewer' };
    }
  }
  if (rawDefaults.qualification_min_stakes !== undefined && rawDefaults.qualification_min_stakes !== null) {
    if (typeof rawDefaults.qualification_min_stakes !== 'string' || rawDefaults.qualification_min_stakes.length > 60) {
      return { ok: false, error: 'qualification_min_stakes Must Be A String Of 60 Characters Or Fewer' };
    }
  }
  if (rawDefaults.qualification_game_types !== undefined && rawDefaults.qualification_game_types !== null) {
    if (
      !Array.isArray(rawDefaults.qualification_game_types)
      || rawDefaults.qualification_game_types.length > 20
      || rawDefaults.qualification_game_types.some((g) => typeof g !== 'string' || g.length > 40)
    ) {
      return { ok: false, error: 'qualification_game_types Must Be An Array Of Short Strings' };
    }
  }

  const normalizedSettings = Object.keys(settingsOnly).length > 0
    ? normalizeFreerollSettings(settingsOnly)
    : {};
  const sanitized = {};
  for (const k of Object.keys(settingsOnly)) {
    if (Object.prototype.hasOwnProperty.call(normalizedSettings, k)) {
      sanitized[k] = normalizedSettings[k];
    }
  }
  if (rawDefaults.qualification_game_types !== undefined) sanitized.qualification_game_types = rawDefaults.qualification_game_types;
  if (rawDefaults.qualification_min_stakes !== undefined) sanitized.qualification_min_stakes = rawDefaults.qualification_min_stakes;
  if (rawDefaults.qualification_rules_text !== undefined) sanitized.qualification_rules_text = rawDefaults.qualification_rules_text;
  if (rawDefaults.prize_description !== undefined) sanitized.prize_description = rawDefaults.prize_description;
  if (rawDefaults.is_public !== undefined) sanitized.is_public = Boolean(rawDefaults.is_public);
  if (isPlainObject(rawDefaults.settings)) sanitized.settings = normalizeFreerollSettings(rawDefaults.settings);

  return { ok: true, defaults: sanitized };
}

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
    const defaultsVerdict = validateAndSanitizeTemplateDefaults(defaults);
    if (!defaultsVerdict.ok) {
      return defaultsVerdict.error;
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
      const defaultsVerdict = validateAndSanitizeTemplateDefaults(b.defaults);
      if (!defaultsVerdict.ok) return sendError(res, 400, 'VALIDATION_ERROR', defaultsVerdict.error);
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
          defaults: defaultsVerdict.defaults,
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
