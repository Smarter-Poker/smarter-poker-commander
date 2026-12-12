/**
 * Marketplace Dealers API
 * GET   /api/commander/marketplace/dealers               - List available freelance dealers
 * GET   /api/commander/marketplace/dealers?my_bookings=1 - List venue's dealer booking requests
 * POST  /api/commander/marketplace/dealers               - Register as freelance dealer (PIN & owner compatible)
 * PATCH /api/commander/marketplace/dealers               - Cancel a venue's dealer booking request
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { SEED_DEALER_LISTING_IDS, notInList } from '../../../src/lib/commander/marketplaceSeed';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';

const MARKETPLACE_DEALER_WRITE_ROLES = ['owner', 'manager', 'floor', 'gm', 'admin', 'dualrate'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('marketplace/dealers');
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
      if (req.query?.my_bookings === '1' || req.query?.my_bookings === 'true') {
        return listVenueBookings(req, res, staff);
      }
      return listDealers(req, res);
    }

    if (req.method === 'POST') {
      if (denyUnlessRole(res, staff, MARKETPLACE_DEALER_WRITE_ROLES, 'Registering A Marketplace Dealer')) return;
      return registerDealer(req, res, staff);
    }

    if (req.method === 'PATCH') {
      if (denyUnlessRole(res, staff, MARKETPLACE_DEALER_WRITE_ROLES, 'Updating A Dealer Booking')) return;
      return updateVenueBooking(req, res, staff);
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

async function listVenueBookings(req, res, staff) {
  try {
    const requestedVenueId = req.query?.venue_id ?? staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Dealer Bookings')) return;

    const { data, error } = await getSupabase()
      .from('commander_dealer_bookings')
      .select('*')
      .eq('venue_id', staff.venue_id)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      if (error.code === '42P01' || /relation .* does not exist/i.test(error.message || '')) {
        return res.status(200).json({
          success: true,
          data: { bookings: [] },
          feature_disabled: true,
          reason: 'Dealer Bookings Table Not Provisioned'
        });
      }
      throw error;
    }

    return res.status(200).json({
      success: true,
      data: { bookings: data || [] }
    });
  } catch (error) {
    console.warn('List venue bookings error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Load Dealer Bookings' }
    });
  }
}

async function updateVenueBooking(req, res, staff) {
  try {
    const { booking_id, status } = req.body || {};
    if (!booking_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Booking ID Required' }
      });
    }
    if (status !== 'cancelled') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Only Cancellation Is Supported Here' }
      });
    }

    const { data: existing, error: loadErr } = await getSupabase()
      .from('commander_dealer_bookings')
      .select('id, venue_id, status')
      .eq('id', booking_id)
      .maybeSingle();

    if (loadErr) throw loadErr;
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Booking Not Found' }
      });
    }

    if (denyCrossVenue(res, staff, existing, 'Dealer Booking')) return;

    if (existing.status === 'cancelled' || existing.status === 'completed') {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: 'Booking Can No Longer Be Cancelled' }
      });
    }

    const { data: updated, error: updateErr } = await getSupabase()
      .from('commander_dealer_bookings')
      .update({ status: 'cancelled' })
      .eq('id', booking_id)
      .eq('venue_id', staff.venue_id)
      .select()
      .maybeSingle();

    if (updateErr) throw updateErr;

    return res.status(200).json({
      success: true,
      data: { booking: updated }
    });
  } catch (error) {
    console.warn('Update venue booking error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Update Booking' }
    });
  }
}

async function listDealers(req, res) {
  try {
    const {
      area,
      game,
      min_rating,
      verified_only,
      limit = 50,
      offset = 0
    } = req.query || {};

    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
    const parsedOffset = Math.max(parseInt(offset, 10) || 0, 0);

    let query = getSupabase()
      .from('commander_dealer_marketplace')
      .select('*', { count: 'exact' })
      .eq('status', 'active')
      .not('id', 'in', notInList(SEED_DEALER_LISTING_IDS))
      .order('rating', { ascending: false, nullsFirst: false })
      .range(parsedOffset, parsedOffset + parsedLimit - 1);

    if (area) {
      query = query.contains('service_area', [area]);
    }

    if (game) {
      query = query.contains('games_offered', [game]);
    }

    if (min_rating) {
      query = query.gte('rating', parseFloat(min_rating));
    }

    if (verified_only === 'true') {
      query = query.eq('verified', true);
    }

    const { data, error, count } = await query;

    if (error) {
      if (error.code === '42P01' || /relation .* does not exist/i.test(error.message || '')) {
        console.warn('[marketplace/dealers] commander_dealer_marketplace table not provisioned; returning empty list');
        return res.status(200).json({
          success: true,
          data: { dealers: [], total: 0, limit: parsedLimit, offset: parsedOffset },
          feature_disabled: true,
          reason: 'Dealer Marketplace Is Not Yet Provisioned For This Project'
        });
      }
      throw error;
    }

    return res.status(200).json({
      success: true,
      data: {
        dealers: data || [],
        total: count || 0,
        limit: parsedLimit,
        offset: parsedOffset
      }
    });
  } catch (error) {
    console.warn('List dealers error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To List Dealers' }
    });
  }
}

async function registerDealer(req, res, staff) {
  try {
    // MK-P0-7: Use verified staff session from guardStaff (works for PIN staff & owners)
    const dealerIdentityId = staff.user_id || staff.linked_user_id || staff.id;
    if (!dealerIdentityId) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Staff Identity Required' }
      });
    }

    const {
      name,
      service_area,
      hourly_rate,
      games_offered,
      experience_years,
      bio,
      available_days,
      contact_email,
      contact_phone
    } = req.body || {};

    if (!name || !service_area || !games_offered) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Name, Service Area, And Games Offered Are Required' }
      });
    }

    // Check if already registered
    const { data: existing, error: existingErr } = await getSupabase()
      .from('commander_dealer_marketplace')
      .select('id')
      .eq('dealer_id', dealerIdentityId)
      .maybeSingle();

    if (existingErr) {
      console.error('[marketplace/dealers] existing dealer check error:', existingErr.message || existingErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Verify Dealer Registration' }
      });
    }

    if (existing) {
      return res.status(400).json({
        success: false,
        error: { code: 'ALREADY_REGISTERED', message: 'You Are Already Registered As A Dealer' }
      });
    }

    const bioParts = [bio ? String(bio).trim() : ''];
    if (experience_years != null && Number.isFinite(Number(experience_years))) {
      bioParts.push(`Experience: ${Number(experience_years)} yrs`);
    }
    if (available_days) {
      bioParts.push(`Availability: ${Array.isArray(available_days) ? available_days.join(', ') : String(available_days)}`);
    }
    const mergedBio = bioParts.filter(Boolean).join(' | ') || null;

    const { data: dealer, error } = await getSupabase()
      .from('commander_dealer_marketplace')
      .insert({
        dealer_id: dealerIdentityId,
        name: String(name).trim(),
        service_area: Array.isArray(service_area) ? service_area : [String(service_area)],
        hourly_rate: hourly_rate != null ? Number(hourly_rate) : null,
        games_offered: Array.isArray(games_offered) ? games_offered : [String(games_offered)],
        bio: mergedBio,
        status: 'active',
        verified: false
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    return res.status(201).json({
      success: true,
      data: { dealer }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Register dealer error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Register Dealer' }
    });
  }
}
