/**
 * Structured In-Seat F&B Service Menu API (#23)
 *
 * GET    /api/commander/services/menu?venue_id=<id>(&include_unavailable=1)
 *        Public, player Bearer, paired TV/tablet, or staff read of menu items
 *        ordered by category, sort_order, name. Unavailable items are visible
 *        ONLY to authenticated same-venue staff requesting include_unavailable=1.
 *
 * POST   /api/commander/services/menu
 * PATCH  /api/commander/services/menu
 * DELETE /api/commander/services/menu
 *        Supervisor/Manager/Floor CRUD for commander_service_menu_items.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { DEVICE_CREDENTIAL_HEADER, checkDeviceCredential } from '../../../src/lib/commander/deviceCredential';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isClubJaqkProtectedDemoMutation } from '../../../src/lib/commander/clubJaqkDemo24x7';

export const MENU_CATEGORIES = Object.freeze([
  'Beverages',
  'Food',
  'Snacks',
  'Bar',
  'Merchandise',
  'Table Supplies',
]);

export const MENU_WRITE_ROLES = Object.freeze([...SUPERVISOR_ROLES]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('services/menu');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parsePositiveInt(val) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const str = String(val).trim();
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function parseNonNegativeInt(val, maxVal = 10_000_000) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const num = typeof val === 'number' ? val : Number(String(val).trim());
  if (!Number.isInteger(num) || num < 0 || num > maxVal) return null;
  return num;
}

function parseSignedInt(val, minVal = -10000, maxVal = 10000) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const num = typeof val === 'number' ? val : Number(String(val).trim());
  if (!Number.isInteger(num) || num < minVal || num > maxVal) return null;
  return num;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      return await handleGet(req, res);
    }

    if (['POST', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      const staff = await guardStaff(req, res);
      if (!staff) return;
      if (denyUnlessRole(res, staff, MENU_WRITE_ROLES, 'Managing Service Menu')) return;

      if (req.method === 'POST') return await handlePost(req, res, staff);
      if (req.method === 'PATCH') return await handlePatch(req, res, staff);
      if (req.method === 'DELETE') return await handleDelete(req, res, staff);
    }

    res.setHeader('Allow', ['GET', 'POST', 'PATCH', 'DELETE']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* non-fatal */ }
    console.warn('[services/menu] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

async function handleGet(req, res) {
  let staff = null;
  let device = null;

  if (req.headers?.['x-staff-session']) {
    try {
      const staffRes = await verifyStaffSession(req);
      if (!staffRes.error && staffRes.staff) staff = staffRes.staff;
    } catch { /* optional staff session */ }
  }

  const rawCred = req.headers?.[DEVICE_CREDENTIAL_HEADER];
  const credToken = Array.isArray(rawCred) ? (rawCred[0] || '') : (typeof rawCred === 'string' ? rawCred.trim() : '');
  if (!staff && credToken) {
    const checked = await checkDeviceCredential(credToken, () => getSupabase());
    if (checked.error) {
      return res.status(checked.error.status).json({
        success: false,
        error: { code: checked.error.code, message: checked.error.message },
      });
    }
    device = checked.device;
  }

  if (!staff && !device && req.headers?.authorization) {
    try {
      await getUser(req, res);
    } catch { /* public fallback allowed for reading active venue menu */ }
  }

  const rawVenue = req.query?.venue_id ?? staff?.venue_id ?? device?.venue_id;
  const venueId = parsePositiveInt(rawVenue);
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Is Required' },
    });
  }

  if (staff && denyCrossVenue(res, staff, { venue_id: venueId }, 'Service Menu')) return;
  if (device && String(device.venue_id) !== String(venueId)) {
    return res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'This Device Is Paired To Another Room' },
    });
  }

  const wantsUnavailable = req.query?.include_unavailable === '1' || req.query?.include_unavailable === 'true';
  const includeUnavailable = Boolean(staff && wantsUnavailable);

  let query = getSupabase()
    .from('commander_service_menu_items')
    .select('id, venue_id, category, name, description, price_cents, comp_eligible, is_available, prep_minutes, sort_order, metadata, updated_at, created_at')
    .eq('venue_id', venueId);

  if (!includeUnavailable) {
    query = query.eq('is_available', true);
  }

  if (req.query?.category && MENU_CATEGORIES.includes(String(req.query.category))) {
    query = query.eq('category', String(req.query.category));
  }

  const { data, error } = await query
    .order('category', { ascending: true })
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true })
    .limit(500);

  if (error) {
    console.warn('[services/menu] GET query failed:', error.message || error);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Load Service Menu' },
    });
  }

  const items = Array.isArray(data) ? data : [];
  return res.status(200).json({
    success: true,
    data: {
      items,
      categories: MENU_CATEGORIES,
      include_unavailable: includeUnavailable,
    },
  });
}

async function handlePost(req, res, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawVenue = body.venue_id ?? staff.venue_id;
  const venueId = parsePositiveInt(rawVenue);
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Is Required' },
    });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Service Menu')) return;

  const category = body.category !== undefined ? String(body.category).trim() : 'Beverages';
  if (!MENU_CATEGORIES.includes(category)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_CATEGORY', message: `Category Must Be One Of: ${MENU_CATEGORIES.join(', ')}` },
    });
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 120) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_NAME', message: 'Item Name (1-120 Characters) Is Required' },
    });
  }

  const description = body.description === null || body.description === undefined
    ? null
    : String(body.description).trim().slice(0, 500) || null;

  const priceCents = body.price_cents === undefined ? 0 : parseNonNegativeInt(body.price_cents);
  if (priceCents === null) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_PRICE', message: 'price_cents Must Be A Non-Negative Integer' },
    });
  }

  const prepMinutes = body.prep_minutes === undefined ? 5 : parseNonNegativeInt(body.prep_minutes, 240);
  if (prepMinutes === null) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_PREP_MINUTES', message: 'prep_minutes Must Be An Integer Between 0 And 240' },
    });
  }

  const sortOrder = body.sort_order === undefined ? 0 : parseSignedInt(body.sort_order);
  if (sortOrder === null) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_SORT_ORDER', message: 'sort_order Must Be A Valid Integer' },
    });
  }

  const compEligible = body.comp_eligible === undefined ? true : Boolean(body.comp_eligible);
  const isAvailable = body.is_available === undefined ? true : Boolean(body.is_available);

  const nowIso = new Date().toISOString();
  const { data: item, error } = await getSupabase()
    .from('commander_service_menu_items')
    .insert({
      venue_id: venueId,
      category,
      name,
      description,
      price_cents: priceCents,
      comp_eligible: compEligible,
      is_available: isAvailable,
      prep_minutes: prepMinutes,
      sort_order: sortOrder,
      updated_at: nowIso,
    })
    .select()
    .maybeSingle();

  if (error || !item) {
    console.warn('[services/menu] POST insert failed:', error?.message || error);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Create Menu Item' },
    });
  }

  return res.status(201).json({
    success: true,
    data: { item },
  });
}

async function handlePatch(req, res, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawId = String(body.id ?? req.query?.id ?? '').trim();
  if (!rawId || (!UUID_RE.test(rawId) && !/^[A-Za-z0-9_-]{2,64}$/.test(rawId))) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Valid Menu Item ID Is Required' },
    });
  }

  const { data: existing, error: fetchErr } = await getSupabase()
    .from('commander_service_menu_items')
    .select('*')
    .eq('id', rawId)
    .maybeSingle();

  if (fetchErr) {
    console.warn('[services/menu] PATCH lookup failed:', fetchErr.message || fetchErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Load Menu Item' },
    });
  }
  if (!existing) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Menu Item Not Found' },
    });
  }

  if (denyCrossVenue(res, staff, existing, 'Service Menu Item')) return;
  if (
    body.is_available === false
    && isClubJaqkProtectedDemoMutation(req, staff, existing.venue_id)
  ) {
    return res.status(403).json({
      success: false,
      code: 'DEMO_PROTECTED',
      demo_protected: true,
      error: {
        code: 'DEMO_PROTECTED',
        message: 'Sample Tableside Menu Items Cannot Be Marked Unavailable In Shared 24/7 Demo Mode.',
      },
    });
  }

  const updates = {};

  if (body.category !== undefined) {
    const category = String(body.category).trim();
    if (!MENU_CATEGORIES.includes(category)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_CATEGORY', message: `Category Must Be One Of: ${MENU_CATEGORIES.join(', ')}` },
      });
    }
    updates.category = category;
  }

  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 120) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_NAME', message: 'Item Name (1-120 Characters) Is Required' },
      });
    }
    updates.name = name;
  }

  if (body.description !== undefined) {
    updates.description = body.description === null
      ? null
      : String(body.description).trim().slice(0, 500) || null;
  }

  if (body.price_cents !== undefined) {
    const priceCents = parseNonNegativeInt(body.price_cents);
    if (priceCents === null) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_PRICE', message: 'price_cents Must Be A Non-Negative Integer' },
      });
    }
    updates.price_cents = priceCents;
  }

  if (body.prep_minutes !== undefined) {
    const prepMinutes = parseNonNegativeInt(body.prep_minutes, 240);
    if (prepMinutes === null) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_PREP_MINUTES', message: 'prep_minutes Must Be An Integer Between 0 And 240' },
      });
    }
    updates.prep_minutes = prepMinutes;
  }

  if (body.sort_order !== undefined) {
    const sortOrder = parseSignedInt(body.sort_order);
    if (sortOrder === null) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_SORT_ORDER', message: 'sort_order Must Be A Valid Integer' },
      });
    }
    updates.sort_order = sortOrder;
  }

  if (body.comp_eligible !== undefined) updates.comp_eligible = Boolean(body.comp_eligible);
  if (body.is_available !== undefined) updates.is_available = Boolean(body.is_available);

  if (Object.keys(updates).length === 0) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'No Valid Fields Provided To Update' },
    });
  }

  updates.updated_at = new Date().toISOString();

  const { data: updated, error: updateErr } = await getSupabase()
    .from('commander_service_menu_items')
    .update(updates)
    .eq('id', rawId)
    .eq('venue_id', existing.venue_id)
    .select()
    .maybeSingle();

  if (updateErr || !updated) {
    console.warn('[services/menu] PATCH update failed:', updateErr?.message || updateErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Update Menu Item' },
    });
  }

  return res.status(200).json({
    success: true,
    data: { item: updated },
  });
}

async function handleDelete(req, res, staff) {
  const rawId = String(req.body?.id ?? req.query?.id ?? '').trim();
  if (!rawId || (!UUID_RE.test(rawId) && !/^[A-Za-z0-9_-]{2,64}$/.test(rawId))) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Valid Menu Item ID Is Required' },
    });
  }

  const { data: existing, error: fetchErr } = await getSupabase()
    .from('commander_service_menu_items')
    .select('id, venue_id, name')
    .eq('id', rawId)
    .maybeSingle();

  if (fetchErr) {
    console.warn('[services/menu] DELETE lookup failed:', fetchErr.message || fetchErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Load Menu Item' },
    });
  }
  if (!existing) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Menu Item Not Found' },
    });
  }

  if (denyCrossVenue(res, staff, existing, 'Service Menu Item')) return;
  if (isClubJaqkProtectedDemoMutation(req, staff, existing.venue_id)) {
    return res.status(403).json({
      success: false,
      code: 'DEMO_PROTECTED',
      demo_protected: true,
      error: {
        code: 'DEMO_PROTECTED',
        message: 'Sample Tableside Menu Items Cannot Be Deleted In Shared 24/7 Demo Mode.',
      },
    });
  }

  const { error: delErr } = await getSupabase()
    .from('commander_service_menu_items')
    .delete()
    .eq('id', rawId)
    .eq('venue_id', existing.venue_id);

  if (delErr) {
    console.warn('[services/menu] DELETE failed:', delErr.message || delErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Delete Menu Item' },
    });
  }

  return res.status(200).json({
    success: true,
    data: { deleted_id: rawId },
  });
}
