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
const MAX_DEALER_PAYLOAD_BYTES = 8000;
const MAX_AVATAR_URL_LEN = 500;
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isBlockedAvatarHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost'
    || host === '0.0.0.0'
    || host === '::1'
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.localhost')
  ) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  if (host.includes(':')) return true;
  return !host.includes('.');
}

export function isSafeHttpsAvatarUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_AVATAR_URL_LEN) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (isBlockedAvatarHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function validateDealerMarketplacePayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, code: 'VALIDATION_ERROR', message: 'Invalid Request Payload' };
  }
  let serializedLen = 0;
  try {
    serializedLen = JSON.stringify(body).length;
  } catch {
    return { ok: false, code: 'VALIDATION_ERROR', message: 'Invalid Request Payload' };
  }
  if (serializedLen > MAX_DEALER_PAYLOAD_BYTES) {
    return { ok: false, code: 'PAYLOAD_TOO_LARGE', message: 'Dealer Profile Payload Exceeds Maximum Size' };
  }

  for (const avatarKey of ['avatar_url', 'photo_url']) {
    const rawAvatar = body[avatarKey];
    if (rawAvatar !== undefined && rawAvatar !== null && rawAvatar !== '') {
      if (!isSafeHttpsAvatarUrl(rawAvatar)) {
        return {
          ok: false,
          code: 'INVALID_AVATAR_URL',
          message: 'Avatar URL Must Be A Valid Public HTTPS URL (Max 500 Characters)',
        };
      }
    }
  }

  const rawName = typeof body.name === 'string' ? body.name.trim() : '';
  if (!rawName || body.service_area == null || body.games_offered == null) {
    return {
      ok: false,
      code: 'MISSING_FIELDS',
      message: 'Name, Service Area, And Games Offered Are Required',
    };
  }
  if (rawName.length > 80) {
    return { ok: false, code: 'VALIDATION_ERROR', message: 'Dealer Name Must Be At Most 80 Characters' };
  }

  const rawAreas = Array.isArray(body.service_area) ? body.service_area : [body.service_area];
  if (rawAreas.length === 0 || rawAreas.length > 20) {
    return { ok: false, code: 'VALIDATION_ERROR', message: 'Service Area Must Contain 1 To 20 Entries' };
  }
  const cleanAreas = [];
  for (const item of rawAreas) {
    if (typeof item !== 'string' || !item.trim() || item.trim().length > 60) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Each Service Area Must Be 1 To 60 Characters' };
    }
    cleanAreas.push(item.trim());
  }

  const rawGames = Array.isArray(body.games_offered) ? body.games_offered : [body.games_offered];
  if (rawGames.length === 0 || rawGames.length > 20) {
    return { ok: false, code: 'VALIDATION_ERROR', message: 'Games Offered Must Contain 1 To 20 Entries' };
  }
  const cleanGames = [];
  for (const item of rawGames) {
    if (typeof item !== 'string' || !item.trim() || item.trim().length > 40) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Each Game Offered Must Be 1 To 40 Characters' };
    }
    cleanGames.push(item.trim());
  }

  let cleanHourlyRate = null;
  if (body.hourly_rate !== undefined && body.hourly_rate !== null && body.hourly_rate !== '') {
    const rate = Number(body.hourly_rate);
    if (typeof body.hourly_rate === 'boolean' || !Number.isFinite(rate) || rate < 0 || rate > 10000) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Hourly Rate Must Be Between 0 And 10000' };
    }
    cleanHourlyRate = Math.round(rate * 100) / 100;
  }

  let cleanExperience = null;
  if (body.experience_years !== undefined && body.experience_years !== null && body.experience_years !== '') {
    const yrs = Number(body.experience_years);
    if (typeof body.experience_years === 'boolean' || !Number.isFinite(yrs) || yrs < 0 || yrs > 80) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Experience Years Must Be Between 0 And 80' };
    }
    cleanExperience = Math.round(yrs * 10) / 10;
  }

  let cleanBio = '';
  if (body.bio !== undefined && body.bio !== null) {
    if (typeof body.bio !== 'string' || body.bio.length > 1000) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Bio Must Be At Most 1000 Characters' };
    }
    cleanBio = body.bio.trim();
  }

  let cleanDaysLabel = '';
  if (body.available_days !== undefined && body.available_days !== null && body.available_days !== '') {
    if (Array.isArray(body.available_days)) {
      if (body.available_days.length > 7 || body.available_days.some((d) => typeof d !== 'string' || d.trim().length > 20)) {
        return { ok: false, code: 'VALIDATION_ERROR', message: 'Available Days Must Contain At Most 7 Valid Entries' };
      }
      cleanDaysLabel = body.available_days.map((d) => d.trim()).filter(Boolean).join(', ');
    } else if (typeof body.available_days === 'string' && body.available_days.length <= 120) {
      cleanDaysLabel = body.available_days.trim();
    } else {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Available Days Exceeds Maximum Length' };
    }
  }

  if (body.contact_email !== undefined && body.contact_email !== null && body.contact_email !== '') {
    if (typeof body.contact_email !== 'string' || body.contact_email.length > 254 || !BASIC_EMAIL_RE.test(body.contact_email.trim())) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Invalid Contact Email' };
    }
  }

  if (body.contact_phone !== undefined && body.contact_phone !== null && body.contact_phone !== '') {
    if (typeof body.contact_phone !== 'string' || body.contact_phone.length > 32) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Contact Phone Must Be At Most 32 Characters' };
    }
  }

  const bioParts = [cleanBio];
  if (cleanExperience !== null) bioParts.push(`Experience: ${cleanExperience} yrs`);
  if (cleanDaysLabel) bioParts.push(`Availability: ${cleanDaysLabel}`);
  const mergedBio = bioParts.filter(Boolean).join(' | ').slice(0, 1200) || null;

  return {
    ok: true,
    cleaned: {
      name: rawName,
      service_area: cleanAreas,
      hourly_rate: cleanHourlyRate,
      games_offered: cleanGames,
      bio: mergedBio,
    },
  };
}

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
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    if (JSON.stringify(body).length > MAX_DEALER_PAYLOAD_BYTES) {
      return res.status(400).json({
        success: false,
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request Payload Exceeds Maximum Size' }
      });
    }
    const { booking_id, status } = body;
    if (!booking_id || typeof booking_id !== 'string' || booking_id.trim().length > 64) {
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
      const safeArea = String(area).trim().slice(0, 60);
      if (safeArea) query = query.contains('service_area', [safeArea]);
    }

    if (game) {
      const safeGame = String(game).trim().slice(0, 40);
      if (safeGame) query = query.contains('games_offered', [safeGame]);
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

    const validated = validateDealerMarketplacePayload(req.body);
    if (!validated.ok) {
      return res.status(400).json({
        success: false,
        error: { code: validated.code, message: validated.message }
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

    const { data: dealer, error } = await getSupabase()
      .from('commander_dealer_marketplace')
      .insert({
        dealer_id: dealerIdentityId,
        name: validated.cleaned.name,
        service_area: validated.cleaned.service_area,
        hourly_rate: validated.cleaned.hourly_rate,
        games_offered: validated.cleaned.games_offered,
        bio: validated.cleaned.bio,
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
