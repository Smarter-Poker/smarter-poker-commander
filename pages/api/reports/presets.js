/**
 * Saved Report Filter Presets API
 * GET    /api/commander/reports/presets?venue_id=X&report_key=revenue
 * POST   /api/commander/reports/presets       { venue_id, name, report_key, filters }
 * DELETE /api/commander/reports/presets?venue_id=X&id=<presetId>
 *
 * Persists named report filter presets inside
 * `commander_venue_settings.desk_customization.report_presets` using the atomic
 * row-locked `fn_commander_desk_patch` helper (`patchDeskKeyIfUnchanged`),
 * capped cleanly at 25 presets per venue.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardStaff, guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { SUPERVISOR_ROLES, hasRole, hasPermission } from '../../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DESK_VERSION_COLUMNS,
  DESK_CONFLICT_BODY,
  patchDeskKeyIfUnchanged,
} from '../../../src/lib/commander/deskCustomizationWrite';

export const MAX_REPORT_PRESETS = 25;

export const VALID_REPORT_KEYS = Object.freeze([
  'reports_hub',
  'revenue',
  'table_utilization',
  'waitlist_metrics',
  'player_activity',
  'churn_prediction',
  'group_summary',
  'analytics_daily',
  'daily_summary',
  'staff_activity',
  'tournament_results',
  'analytics',
]);

const MAX_FILTER_KEYS = 20;
const MAX_FILTERS_JSON_BYTES = 2048;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/presets');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Safely extract & normalize stored report presets from `desk_customization`.
 */
export function normalizeReportPresets(deskCustomization) {
  const raw = deskCustomization && typeof deskCustomization === 'object'
    ? deskCustomization.report_presets
    : null;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim())
    .slice(0, MAX_REPORT_PRESETS)
    .map((item) => ({
      id: String(item.id).trim(),
      name: String(item.name || 'Saved Preset').trim().slice(0, 80),
      report_key: VALID_REPORT_KEYS.includes(item.report_key) ? item.report_key : 'reports_hub',
      filters: item.filters && typeof item.filters === 'object' && !Array.isArray(item.filters)
        ? item.filters
        : {},
      created_by: String(item.created_by || 'Manager').trim().slice(0, 80),
      created_at: String(item.created_at || ''),
    }));
}

/**
 * Sanitize filter map to bounded primitive/array values so presets cannot bloat JSONB.
 */
function sanitizeFilters(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = Object.entries(raw);
  if (entries.length > MAX_FILTER_KEYS) return null;

  const clean = {};
  for (const [key, val] of entries) {
    const k = String(key || '').trim();
    if (!k || k.length > 48 || !/^[a-zA-Z0-9_.-]+$/.test(k)) continue;
    if (val === null || val === undefined) continue;
    if (typeof val === 'string') {
      clean[k] = val.slice(0, 120);
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      clean[k] = val;
    } else if (typeof val === 'boolean') {
      clean[k] = val;
    } else if (Array.isArray(val)) {
      clean[k] = val
        .slice(0, 25)
        .filter((item) => typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item)))
        .map((item) => (typeof item === 'string' ? item.slice(0, 60) : item));
    }
  }

  const encoded = JSON.stringify(clean);
  if (encoded.length > MAX_FILTERS_JSON_BYTES) return null;
  return clean;
}

/**
 * Validate a POST payload for creating a named report preset.
 */
export function validatePresetInput(body) {
  const src = body && typeof body === 'object' ? body : {};
  const name = String(src.name || '').trim();
  const reportKey = String(src.report_key || '').trim().toLowerCase();

  if (!name || name.length > 80) {
    return { ok: false, error: 'Preset Name Must Be Between 1 And 80 Characters' };
  }
  if (!VALID_REPORT_KEYS.includes(reportKey)) {
    return { ok: false, error: 'Invalid Report Key' };
  }
  const cleanFilters = sanitizeFilters(src.filters ?? {});
  if (cleanFilters === null) {
    return { ok: false, error: 'Preset Filters Must Be A Valid Filter Object' };
  }

  return {
    ok: true,
    value: {
      name,
      report_key: reportKey,
      filters: cleanFilters,
    },
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = req.method === 'GET'
      ? await guardStaff(req, res)
      : await guardManager(req, res);
    if (!staff) return;
    if (req.method === 'GET' && !hasRole(staff, SUPERVISOR_ROLES) && !hasPermission(staff, 'view_analytics')) {
      return res.status(403).json({ success: false, error: 'Report Presets Require Supervisor Or Analytics Access' });
    }

    const rawVenueId = req.query?.venue_id ?? req.body?.venue_id ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Report Presets')) return;

    const supabase = getSupabase();
    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      console.warn('[reports/presets] Settings read failed:', settingsErr.message);
      return res.status(500).json({ success: false, error: 'Failed To Load Report Presets' });
    }

    const existing = normalizeReportPresets(settingsRow?.desk_customization);

    if (req.method === 'GET') {
      const filterKey = typeof req.query?.report_key === 'string' && req.query.report_key.trim()
        ? req.query.report_key.trim().toLowerCase()
        : '';
      if (filterKey && !VALID_REPORT_KEYS.includes(filterKey)) {
        return res.status(400).json({ success: false, error: 'Invalid Report Key' });
      }
      const presets = filterKey ? existing.filter((p) => p.report_key === filterKey) : existing;
      return res.status(200).json({
        success: true,
        data: {
          presets,
          total_venue_presets: existing.length,
          max_presets: MAX_REPORT_PRESETS,
        },
      });
    }

    if (req.method === 'POST') {
      const check = validatePresetInput(req.body);
      if (!check.ok) {
        return res.status(400).json({ success: false, error: check.error });
      }
      if (existing.length >= MAX_REPORT_PRESETS) {
        return res.status(400).json({
          success: false,
          error: 'Maximum Of 25 Saved Presets Reached For This Venue',
        });
      }

      const preset = {
        id: crypto.randomUUID(),
        name: check.value.name,
        report_key: check.value.report_key,
        filters: check.value.filters,
        created_by: String(staff.display_name || staff.name || staff.role || 'Manager').trim().slice(0, 80),
        created_at: new Date().toISOString(),
      };

      const nextPresets = [preset, ...existing];
      const patchRes = await patchDeskKeyIfUnchanged(supabase, {
        venueId,
        readRow: settingsRow,
        path: ['report_presets'],
        value: nextPresets,
        updatedBy: staff.user_id || staff.id || null,
      });

      if (patchRes.conflict) {
        return res.status(409).json(DESK_CONFLICT_BODY);
      }
      if (patchRes.error) {
        console.warn('[reports/presets] Save failed:', patchRes.error.message);
        return res.status(500).json({ success: false, error: 'Failed To Save Report Preset' });
      }

      return res.status(201).json({
        success: true,
        data: {
          preset,
          presets: nextPresets.filter((p) => p.report_key === preset.report_key),
          total_venue_presets: nextPresets.length,
          max_presets: MAX_REPORT_PRESETS,
        },
      });
    }

    // DELETE
    const presetId = String(req.query?.id || req.body?.id || '').trim();
    if (!presetId) {
      return res.status(400).json({ success: false, error: 'Preset ID Required' });
    }
    const target = existing.find((p) => p.id === presetId);
    if (!target) {
      return res.status(404).json({ success: false, error: 'Report Preset Not Found' });
    }

    const nextPresets = existing.filter((p) => p.id !== presetId);
    const patchRes = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: settingsRow,
      path: ['report_presets'],
      value: nextPresets,
      updatedBy: staff.user_id || staff.id || null,
    });

    if (patchRes.conflict) {
      return res.status(409).json(DESK_CONFLICT_BODY);
    }
    if (patchRes.error) {
      console.warn('[reports/presets] Delete failed:', patchRes.error.message);
      return res.status(500).json({ success: false, error: 'Failed To Delete Report Preset' });
    }

    return res.status(200).json({
      success: true,
      data: {
        deleted_id: presetId,
        presets: nextPresets.filter((p) => p.report_key === target.report_key),
        total_venue_presets: nextPresets.length,
        max_presets: MAX_REPORT_PRESETS,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[reports/presets] Error report failed:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/presets:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
