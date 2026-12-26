/**
 * Comp Rates API - Full CRUD
 * GET    /api/commander/comps/rates - List comp rates for venue
 * POST   /api/commander/comps/rates - Create comp rate (owner/manager/dualrate, supports PIN override)
 * PUT    /api/commander/comps/rates - Update comp rate (owner/manager/dualrate, supports PIN override)
 * PATCH  /api/commander/comps/rates - Toggle/update comp rate
 * DELETE /api/commander/comps/rates - Delete comp rate
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyStaffSession, getUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { canDo } from '../../../src/lib/commander/promotionRoles';
import {
  normalizeHappyHourWindows,
  validateHappyHourWindows,
} from '../../../src/lib/commander/compRateRules';
import { unitLabelForRateType } from '../../../src/lib/commander/compRules';
import {
  readExpectedUpdatedAt,
  timestampsMatch,
  nextUpdatedAt,
  sendConcurrentModification,
} from '../../../src/lib/commander/optimisticConcurrency';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('comps/rates');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_RATE_TYPES = ['hourly', 'buyin', 'session', 'tournament', 'manual'];

async function resolveManagerStaff(req, terminalStaff) {
  const rawOverride = req.headers['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) {
    return { staff: terminalStaff };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Manager Override Session' } };
  }
  if (terminalStaff && terminalStaff.venue_id !== undefined && terminalStaff.venue_id !== null
      && String(verified.staff.venue_id) !== String(terminalStaff.venue_id)) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff };
}

function assertManagerWrite(staff, res) {
  if (!staff || !staff.role || !canDo(staff, 'comp.rates')) {
    res.status(403).json({
      success: false,
      error: 'Manager, Owner, Or Dual Rate Role Required To Manage Comp Rates',
    });
    return false;
  }
  return true;
}

// Auth: STAFF (GET) / MANAGER+ (POST/PUT/PATCH/DELETE) - supports PIN terminals & owner JWT
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'GET') {
      if (req.headers['x-staff-session'] || req.headers['x-commander-api-key']) {
        const staff = await guardStaff(req, res);
        if (!staff) return;
        return listRates(req, res, staff);
      }
      const user = await getUser(req, res);
      if (!user) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' },
        });
      }
      req.query = { ...(req.query || {}), active_only: 'true' };
      return listRates(req, res, null);
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const resolved = await resolveManagerStaff(req, staff);
    if (resolved.error) {
      return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
    }
    const effectiveStaff = resolved.staff;
    if (!assertManagerWrite(effectiveStaff, res)) return;

    if (req.method === 'POST') return createRate(req, res, effectiveStaff);
    if (req.method === 'PUT' || req.method === 'PATCH') return updateRate(req, res, effectiveStaff);
    if (req.method === 'DELETE') return deleteRate(req, res, effectiveStaff);

    res.setHeader('Allow', ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listRates(req, res, staff) {
  try {
    const { active_only = 'true' } = req.query;

    if (req.query.venue_id && staff && staff !== true
        && staff.venue_id !== undefined && staff.venue_id !== null
        && String(staff.venue_id) !== String(req.query.venue_id)) {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' } });
    }
    const venue_id = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : req.query.venue_id;

    if (!venue_id) {
      const { data: defaultRates, error: defaultRatesErr } = await getSupabase()
        .from('commander_comp_rates')
        .select('comp_value')
        .eq('is_default', true)
        .eq('is_active', true)
        .eq('rate_type', 'hourly')
        .limit(1);
      if (defaultRatesErr) throw defaultRatesErr;

      const ratePerHour = defaultRates?.[0]?.comp_value || 1;
      return res.status(200).json({
        success: true,
        data: { rates: [], rate_per_hour: ratePerHour },
      });
    }

    let query = getSupabase()
      .from('commander_comp_rates')
      .select('*')
      .eq('venue_id', venue_id)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(100);

    if (active_only === 'true') {
      query = query.eq('is_active', true);
    }

    const { data, error } = await query;
    if (error) throw error;

    const rows = Array.isArray(data) ? data : [];
    const defaultRate = rows.find(r => r.is_default && r.rate_type === 'hourly' && r.is_active !== false);
    const ratePerHour = defaultRate?.comp_value || 1;

    return res.status(200).json({
      success: true,
      data: {
        rates: rows,
        rate_per_hour: ratePerHour,
      },
    });
  } catch (error) {
    console.warn('List comp rates error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
    });
  }
}

function normalizeGameTypes(raw) {
  if (Array.isArray(raw)) {
    return raw.map(s => String(s).trim().slice(0, 40)).filter(Boolean).slice(0, 30);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(',').map(s => s.trim().slice(0, 40)).filter(Boolean).slice(0, 30);
  }
  return [];
}

// Bounds on what a comp rate may hold (CMD-H, 2026-12-10). A rate's value and
// multipliers drive comp accrual; any number, negative multipliers included,
// was stored. The bounds are far past any room's real rate.
export const COMP_RATE_LIMITS = Object.freeze({
  comp_value: 10000,
  multiplier: 100,
  per_unit: 1000,
  min_session_hours: 48,
  name: 120,
  description: 1000,
  unit_label: 20,
  min_stakes: 40,
});

/** Returns an error message, or null when every supplied field is in bounds. Pure. */
export function compRateFieldError(b) {
  const L = COMP_RATE_LIMITS;
  const num = (v) => (typeof v === 'number' || typeof v === 'string') ? Number(v) : NaN;
  if (b.comp_value !== undefined) {
    const v = num(b.comp_value);
    if (!Number.isFinite(v) || v < 0 || v > L.comp_value) return `Comp Value Must Be Between 0 And ${L.comp_value}`;
  }
  for (const key of ['weekday_multiplier', 'weekend_multiplier', 'happy_hour_multiplier', 'vip_multiplier']) {
    if (b[key] === undefined || b[key] === null || b[key] === '') continue;
    const v = num(b[key]);
    if (!Number.isFinite(v) || v <= 0 || v > L.multiplier) return `Multipliers Must Be Greater Than 0 And At Most ${L.multiplier}`;
  }
  if (b.per_unit !== undefined && b.per_unit !== null && b.per_unit !== '') {
    const v = num(b.per_unit);
    if (!Number.isFinite(v) || v <= 0 || v > L.per_unit) return `Per Unit Must Be Greater Than 0 And At Most ${L.per_unit}`;
  }
  if (b.min_session_hours !== undefined && b.min_session_hours !== null && b.min_session_hours !== '') {
    const v = num(b.min_session_hours);
    if (!Number.isFinite(v) || v < 0 || v > L.min_session_hours) return `Minimum Session Hours Must Be Between 0 And ${L.min_session_hours}`;
  }
  for (const key of ['name', 'description', 'unit_label', 'min_stakes']) {
    if (b[key] === undefined || b[key] === null) continue;
    if (String(b[key]).trim().length > L[key]) return `${key === 'min_stakes' ? 'Minimum Stakes' : key === 'unit_label' ? 'Unit Label' : key === 'name' ? 'Rate Name' : 'Description'} Is Too Long`;
  }
  if (b.settings !== undefined && b.settings !== null && (typeof b.settings !== 'object' || Array.isArray(b.settings))) {
    return 'Rate Settings Must Be An Object';
  }
  const hhWindows = b.settings?.happy_hour_windows !== undefined
    ? b.settings.happy_hour_windows
    : b.happy_hour_windows;
  const hhErr = validateHappyHourWindows(hhWindows);
  if (hhErr) return hhErr;
  return null;
}

function sanitizeRateSettings(existingSettings, incomingSettings, incomingHappyHourWindows) {
  const base = existingSettings && typeof existingSettings === 'object' && !Array.isArray(existingSettings)
    ? { ...existingSettings }
    : {};
  if (incomingSettings && typeof incomingSettings === 'object' && !Array.isArray(incomingSettings)) {
    for (const [k, v] of Object.entries(incomingSettings)) {
      if (k === 'happy_hour_windows') continue;
      if (v !== undefined) base[k] = v;
    }
  }
  const rawWindows = incomingSettings && Object.prototype.hasOwnProperty.call(incomingSettings, 'happy_hour_windows')
    ? incomingSettings.happy_hour_windows
    : incomingHappyHourWindows;
  if (rawWindows !== undefined) {
    const normalized = normalizeHappyHourWindows(rawWindows);
    if (normalized.length > 0) {
      base.happy_hour_windows = normalized;
    } else {
      delete base.happy_hour_windows;
    }
  }
  return base;
}

async function createRate(req, res, staff) {
  try {
    const venueId = staff.venue_id;
    if (req.body?.venue_id !== undefined && req.body?.venue_id !== null
        && String(req.body.venue_id) !== String(venueId)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    const fieldError = compRateFieldError(req.body || {});
    if (fieldError) return res.status(400).json({ success: false, error: fieldError });

    const {
      name,
      description,
      rate_type = 'hourly',
      comp_value,
      per_unit = 1,
      unit_label,
      min_stakes = null,
      game_types,
      min_session_hours = null,
      weekday_multiplier = 1.0,
      weekend_multiplier = 1.0,
      happy_hour_multiplier = 1.0,
      vip_multiplier = 1.0,
      settings,
      happy_hour_windows,
      is_active = true,
      is_default = false,
    } = req.body || {};

    const trimmedName = typeof name === 'string' ? name.trim() : '';
    const parsedValue = Number(comp_value);
    if (!trimmedName || !Number.isFinite(parsedValue) || parsedValue < 0) {
      return res.status(400).json({ success: false, error: 'Rate Name And Valid Comp Value Are Required' });
    }
    const cleanType = VALID_RATE_TYPES.includes(rate_type) ? rate_type : 'hourly';
    const resolvedUnitLabel = unit_label && String(unit_label).trim()
      ? String(unit_label).trim()
      : unitLabelForRateType(cleanType);
    const cleanSettings = sanitizeRateSettings({}, settings, happy_hour_windows);

    if (is_default) {
      noteWrite(await getSupabase()
        .from('commander_comp_rates')
        .update({ is_default: false })
        .eq('venue_id', venueId)
        .eq('rate_type', cleanType), 'comps/rates:commander_comp_rates.update');
    }

    const { data: rate, error } = await getSupabase()
      .from('commander_comp_rates')
      .insert({
        venue_id: venueId,
        name: trimmedName,
        description: description ? String(description).trim() : null,
        rate_type: cleanType,
        comp_value: Math.round(parsedValue * 100) / 100,
        per_unit: Number(per_unit) || 1,
        unit_label: resolvedUnitLabel,
        min_stakes: min_stakes ? String(min_stakes).trim() : null,
        game_types: normalizeGameTypes(game_types),
        min_session_hours: min_session_hours !== null && min_session_hours !== '' ? Number(min_session_hours) : null,
        weekday_multiplier: Number(weekday_multiplier) || 1.0,
        weekend_multiplier: Number(weekend_multiplier) || 1.0,
        happy_hour_multiplier: Number(happy_hour_multiplier) || 1.0,
        vip_multiplier: Number(vip_multiplier) || 1.0,
        settings: cleanSettings,
        is_active: Boolean(is_active),
        is_default: Boolean(is_default),
      })
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!rate) return res.status(500).json({ success: false, error: 'Failed To Create Comp Rate' });

    return res.status(201).json({ success: true, data: { rate }, rate });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create comp rate error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function updateRate(req, res, staff) {
  try {
    const venueId = staff.venue_id;
    const rateId = req.body?.id || req.query?.id;
    if (!rateId) {
      return res.status(400).json({ success: false, error: 'Comp Rate ID Required' });
    }

    const { data: existing, error: fetchErr } = await getSupabase()
      .from('commander_comp_rates')
      .select('*')
      .eq('id', rateId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) return res.status(404).json({ success: false, error: 'Comp Rate Not Found' });
    if (String(existing.venue_id) !== String(venueId)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    const b = req.body || {};
    const expectedUpdatedAt = readExpectedUpdatedAt(b, req.headers);
    if (expectedUpdatedAt && !timestampsMatch(existing.updated_at, expectedUpdatedAt)) {
      return sendConcurrentModification(res, existing.updated_at || null);
    }
    const fieldError = compRateFieldError(b);
    if (fieldError) return res.status(400).json({ success: false, error: fieldError });
    const updates = {};

    if (b.name !== undefined) {
      const n = String(b.name).trim();
      if (!n) return res.status(400).json({ success: false, error: 'Rate Name Cannot Be Empty' });
      updates.name = n;
    }
    if (b.description !== undefined) updates.description = b.description ? String(b.description).trim() : null;
    if (b.rate_type !== undefined) {
      updates.rate_type = VALID_RATE_TYPES.includes(b.rate_type) ? b.rate_type : existing.rate_type;
    }
    if (b.comp_value !== undefined) {
      const v = Number(b.comp_value);
      if (!Number.isFinite(v) || v < 0) return res.status(400).json({ success: false, error: 'Comp Value Must Be Non-Negative' });
      updates.comp_value = Math.round(v * 100) / 100;
    }
    if (b.per_unit !== undefined) updates.per_unit = Number(b.per_unit) || 1;
    if (b.unit_label !== undefined) {
      updates.unit_label = b.unit_label
        ? String(b.unit_label).trim()
        : unitLabelForRateType(updates.rate_type || existing.rate_type);
    } else if (updates.rate_type && updates.rate_type !== existing.rate_type
        && (!existing.unit_label || existing.unit_label === unitLabelForRateType(existing.rate_type))) {
      updates.unit_label = unitLabelForRateType(updates.rate_type);
    }
    if (b.min_stakes !== undefined) updates.min_stakes = b.min_stakes ? String(b.min_stakes).trim() : null;
    if (b.game_types !== undefined) updates.game_types = normalizeGameTypes(b.game_types);
    if (b.min_session_hours !== undefined) {
      updates.min_session_hours = b.min_session_hours !== null && b.min_session_hours !== '' ? Number(b.min_session_hours) : null;
    }
    if (b.weekday_multiplier !== undefined) updates.weekday_multiplier = Number(b.weekday_multiplier) || 1.0;
    if (b.weekend_multiplier !== undefined) updates.weekend_multiplier = Number(b.weekend_multiplier) || 1.0;
    if (b.happy_hour_multiplier !== undefined) updates.happy_hour_multiplier = Number(b.happy_hour_multiplier) || 1.0;
    if (b.vip_multiplier !== undefined) updates.vip_multiplier = Number(b.vip_multiplier) || 1.0;
    if (b.settings !== undefined || b.happy_hour_windows !== undefined) {
      updates.settings = sanitizeRateSettings(existing.settings, b.settings, b.happy_hour_windows);
    }
    if (b.is_active !== undefined) updates.is_active = Boolean(b.is_active);
    if (b.is_default !== undefined) updates.is_default = Boolean(b.is_default);

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, error: 'No Valid Fields Provided To Update' });
    }

    updates.updated_at = nextUpdatedAt(existing.updated_at);

    let updateQuery = getSupabase()
      .from('commander_comp_rates')
      .update(updates)
      .eq('id', rateId)
      .eq('venue_id', venueId);
    if (expectedUpdatedAt) {
      updateQuery = updateQuery.eq('updated_at', existing.updated_at);
    }
    const { data: updated, error } = await updateQuery
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!updated) {
      if (expectedUpdatedAt) {
        const { data: freshRow, error: freshErr } = await getSupabase()
          .from('commander_comp_rates')
          .select('updated_at')
          .eq('id', rateId)
          .eq('venue_id', venueId)
          .maybeSingle();
        if (freshErr) console.warn('[comps/rates] CAS readback failed:', freshErr.message || freshErr);
        return sendConcurrentModification(res, freshRow?.updated_at || null);
      }
      return res.status(404).json({ success: false, error: 'Comp Rate Not Found' });
    }

    // Clear sibling default rows strictly AFTER the CAS-guarded update commits
    // so a 409 CONCURRENT_MODIFICATION loser can never wipe existing defaults.
    if (updates.is_default === true) {
      noteWrite(await getSupabase()
        .from('commander_comp_rates')
        .update({ is_default: false })
        .eq('venue_id', venueId)
        .eq('rate_type', updated.rate_type || existing.rate_type)
        .neq('id', rateId), 'comps/rates:commander_comp_rates.update');
    }

    return res.status(200).json({ success: true, data: { rate: updated }, rate: updated });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Update comp rate error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function deleteRate(req, res, staff) {
  try {
    const venueId = staff.venue_id;
    const rateId = req.query?.id || req.body?.id;
    if (!rateId) {
      return res.status(400).json({ success: false, error: 'Comp Rate ID Required' });
    }

    const { data: existing, error: fetchErr } = await getSupabase()
      .from('commander_comp_rates')
      .select('id, venue_id')
      .eq('id', rateId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) return res.status(404).json({ success: false, error: 'Comp Rate Not Found' });
    if (String(existing.venue_id) !== String(venueId)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    const { error } = await getSupabase()
      .from('commander_comp_rates')
      .delete()
      .eq('id', rateId)
      .eq('venue_id', venueId);

    if (error) throw error;

    return res.status(200).json({ success: true, data: { deleted: true, id: rateId } });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Delete comp rate error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
