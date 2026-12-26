/**
 * Marketplace Equipment API
 * GET   /api/commander/marketplace/equipment              - List available equipment rentals
 * GET   /api/commander/marketplace/equipment?my_rentals=1 - List venue's equipment rental orders
 * POST  /api/commander/marketplace/equipment              - List equipment for rent (PIN & owner compatible)
 * PATCH /api/commander/marketplace/equipment              - Cancel a venue's equipment rental order
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { SEED_EQUIPMENT_LISTING_IDS, notInList } from '../../../src/lib/commander/marketplaceSeed';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('marketplace/equipment');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session (PIN or owner)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method === 'GET') {
      if (req.query?.my_rentals === '1' || req.query?.my_rentals === 'true') {
        return listVenueRentals(req, res, staff);
      }
      return listEquipment(req, res);
    }

    // CMD-H 2026-12-10: the Marketplace page is reachable only by owner and
    // manager (ROLE_ROUTE_ACCESS). Any staff session could publish a listing
    // every room sees and cancel the room's rental orders.
    if (req.method === 'POST') {
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Listing Equipment')) return;
      return listForRent(req, res, staff);
    }

    if (req.method === 'PATCH') {
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Changing A Rental Order')) return;
      return updateVenueRental(req, res, staff);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listVenueRentals(req, res, staff) {
  try {
    const requestedVenueId = req.query?.venue_id ?? staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Equipment Rentals')) return;

    const { data, error } = await getSupabase()
      .from('commander_equipment_rental_orders')
      .select('*')
      .eq('venue_id', staff.venue_id)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      if (error.code === '42P01' || /relation .* does not exist/i.test(error.message || '')) {
        return res.status(200).json({
          success: true,
          data: { rentals: [] },
          feature_disabled: true,
          reason: 'Equipment Rental Orders Table Not Provisioned'
        });
      }
      throw error;
    }

    return res.status(200).json({
      success: true,
      data: { rentals: data || [] }
    });
  } catch (error) {
    console.warn('List venue rentals error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Load Rental Orders' }
    });
  }
}

async function updateVenueRental(req, res, staff) {
  try {
    const { order_id, status } = req.body || {};
    if (!order_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Order ID Required' }
      });
    }
    if (status !== 'cancelled') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Only Cancellation Is Supported Here' }
      });
    }

    const { data: existing, error: loadErr } = await getSupabase()
      .from('commander_equipment_rental_orders')
      .select('id, venue_id, status')
      .eq('id', order_id)
      .maybeSingle();

    if (loadErr) throw loadErr;
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Rental Order Not Found' }
      });
    }

    if (denyCrossVenue(res, staff, existing, 'Rental Order')) return;

    if (existing.status === 'cancelled' || existing.status === 'completed') {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: 'Rental Order Can No Longer Be Cancelled' }
      });
    }

    const { data: updated, error: updateErr } = await getSupabase()
      .from('commander_equipment_rental_orders')
      .update({ status: 'cancelled' })
      .eq('id', order_id)
      .eq('venue_id', staff.venue_id)
      .select()
      .maybeSingle();

    if (updateErr) throw updateErr;

    return res.status(200).json({
      success: true,
      data: { order: updated }
    });
  } catch (error) {
    console.warn('Update venue rental error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Update Rental Order' }
    });
  }
}

async function listEquipment(req, res) {
  try {
    const {
      category,
      area,
      search,
      max_daily_rate,
      limit = 50,
      offset = 0
    } = req.query || {};

    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
    const parsedOffset = Math.max(parseInt(offset, 10) || 0, 0);

    let query = getSupabase()
      .from('commander_equipment_rentals')
      .select('*', { count: 'exact' })
      .eq('available', true)
      .not('id', 'in', notInList(SEED_EQUIPMENT_LISTING_IDS))
      .order('daily_rate', { ascending: true })
      .range(parsedOffset, parsedOffset + parsedLimit - 1);

    if (category) {
      query = query.eq('category', category);
    }

    if (area) {
      query = query.contains('service_area', [area]);
    }

    if (max_daily_rate) {
      query = query.lte('daily_rate', parseFloat(max_daily_rate));
    }

    if (typeof search === 'string' && search.trim()) {
      const cleanQ = search.trim().slice(0, 80).replace(/[%_\\,()]/g, '');
      if (cleanQ) {
        query = query.or(`name.ilike.%${cleanQ}%,category.ilike.%${cleanQ}%,description.ilike.%${cleanQ}%`);
      }
    }

    const { data, error, count } = await query;

    if (error) {
      if (error.code === '42P01' || /relation .* does not exist/i.test(error.message || '')) {
        console.warn('[marketplace/equipment] commander_equipment_rentals table not provisioned; returning empty list');
        return res.status(200).json({
          success: true,
          data: { equipment: [], categories: [], total: 0, limit: parsedLimit, offset: parsedOffset },
          feature_disabled: true,
          reason: 'Equipment Marketplace Is Not Yet Provisioned For This Project'
        });
      }
      throw error;
    }

    const { data: categories, error: categoriesErr } = await getSupabase()
      .from('commander_equipment_rentals')
      .select('category')
      .eq('available', true)
      .not('id', 'in', notInList(SEED_EQUIPMENT_LISTING_IDS))
      .limit(100);
    if (categoriesErr) {
      console.error('[marketplace/equipment] categories lookup error:', categoriesErr.message || categoriesErr);
    }

    const uniqueCategories = [...new Set(categories?.map(c => c.category).filter(Boolean))].slice(0, 100);

    return res.status(200).json({
      success: true,
      data: {
        equipment: data || [],
        categories: uniqueCategories,
        total: count || 0,
        limit: parsedLimit,
        offset: parsedOffset
      }
    });
  } catch (error) {
    console.warn('List equipment error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To List Equipment' }
    });
  }
}

async function listForRent(req, res, staff) {
  try {
    // MK-P0-7: Use verified staff session from guardStaff (works for PIN staff & owners)
    const vendorId = staff.user_id || staff.linked_user_id || staff.id;
    if (!vendorId) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Staff Identity Required' }
      });
    }

    const {
      name,
      description,
      category,
      daily_rate,
      weekly_rate,
      service_area,
      images,
      deposit_required
    } = req.body || {};

    if (!name || !category || daily_rate === undefined || daily_rate === null || daily_rate === '') {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Name, Category, And Daily Rate Are Required' }
      });
    }

    const fieldError = equipmentFieldError(req.body || {});
    if (fieldError) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: fieldError } });
    }

    const parsedDaily = Number(daily_rate);
    if (!Number.isFinite(parsedDaily) || parsedDaily <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Daily Rate Must Be Greater Than Zero' }
      });
    }

    const parsedWeekly = weekly_rate !== undefined && weekly_rate !== null && weekly_rate !== ''
      ? Number(weekly_rate)
      : null;
    const parsedDeposit = deposit_required !== undefined && deposit_required !== null && deposit_required !== ''
      ? Number(deposit_required)
      : 0;

    const cleanArea = Array.isArray(service_area)
      ? service_area.filter(Boolean)
      : (typeof service_area === 'string' && service_area.trim()
          ? service_area.split(',').map(s => s.trim()).filter(Boolean)
          : []);

    const { data: equipment, error } = await getSupabase()
      .from('commander_equipment_rentals')
      .insert({
        vendor_id: vendorId,
        name: String(name).trim(),
        description: description ? String(description).trim() : null,
        category: String(category).trim(),
        daily_rate: parsedDaily,
        weekly_rate: Number.isFinite(parsedWeekly) && parsedWeekly > 0 ? parsedWeekly : null,
        service_area: cleanArea,
        images: Array.isArray(images) ? images : [],
        deposit_required: Number.isFinite(parsedDeposit) && parsedDeposit >= 0 ? parsedDeposit : 0,
        available: true
      })
      .select('*')
      .maybeSingle();

    if (error) throw error;

    return res.status(201).json({
      success: true,
      data: { equipment }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('List equipment for rent error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To List Equipment' }
    });
  }
}

// Bounds on a public equipment listing (CMD-H, 2026-12-10). Pure.
export function equipmentFieldError(b) {
  const text = { name: 120, description: 2000, category: 60 };
  for (const [key, max] of Object.entries(text)) {
    const v = b[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' && typeof v !== 'number') return 'A Listing Field Is Not Text';
    if (String(v).length > max) return 'A Listing Field Is Too Long';
  }
  for (const key of ['daily_rate', 'weekly_rate', 'deposit_required']) {
    const v = b[key];
    if (v === undefined || v === null || v === '') continue;
    if (!Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > 1000000) return 'Rates And Deposit Must Be Between 0 And 1,000,000';
  }
  if (b.images !== undefined && b.images !== null) {
    if (!Array.isArray(b.images) || b.images.length > 10) return 'Up To 10 Images';
    for (const u of b.images) {
      if (typeof u !== 'string' || u.length > 2000) return 'Each Image Must Be An HTTPS Address';
      let parsed;
      try { parsed = new URL(u); } catch { return 'Each Image Must Be An HTTPS Address'; }
      if (parsed.protocol !== 'https:') return 'Each Image Must Be An HTTPS Address';
    }
  }
  if (b.service_area !== undefined && b.service_area !== null) {
    const list = Array.isArray(b.service_area) ? b.service_area : String(b.service_area).split(',');
    if (list.length > 30 || list.some((a) => String(a).length > 60)) return 'Service Area Must Be A Short List';
  }
  return null;
}
