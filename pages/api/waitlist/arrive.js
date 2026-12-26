/**
 * Player Arrival API - POST /api/commander/waitlist/arrive
 * Allows authenticated players to signal arrival at the venue.
 * Updates checked_in_at on ALL their active waitlist entries for the venue.
 *
 * Auth: Bearer token (player JWT) - only updates entries belonging to the caller.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveAnonKey, SUPABASE_URL_FALLBACK } from '../../../src/lib/supabaseKeys';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { venueCoordinates } from '../../../src/lib/commander/waitlistArrival';
import { haversineDistanceMeters, verifyFloorQrToken, floorQrTokenUncheckable } from './checkin';

const DEFAULT_GEOFENCE_METERS = 400;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/arrive');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const supabaseAnon = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || SUPABASE_URL_FALLBACK,
  resolveAnonKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).key
);

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Please Sign In To Signal Arrival' }
      });
    }

    const token = authHeader.replace('Bearer ', '').trim();
    let accessToken = token;
    try {
      const parsed = JSON.parse(token);
      if (parsed.access_token) accessToken = parsed.access_token;
    } catch { /* raw JWT */ }

    const { data: authData, error: authError } = await supabaseAnon.auth.getUser(accessToken);
    const user = authData?.user;
    if (authError || !user) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_INVALID', message: 'Invalid Or Expired Session' }
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { venue_id } = body;
    if (!venue_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' }
      });
    }

    const supabase = getSupabase();

    // Responsible Gaming Guardrail: block arrival check-in for self-excluded players
    const exclusionCheck = await checkPlayerSelfExclusion(supabase, {
      venueId: venue_id,
      playerId: user.id,
      playerPhone: user.phone || null,
      playerEmail: user.email || null,
    });
    if (exclusionCheck.excluded) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'SELF_EXCLUDED',
          message: 'Player Has An Active Self-Exclusion And Cannot Check In At This Time.',
          exclusion_type: exclusionCheck.exclusion_type,
          expires_at: exclusionCheck.expires_at,
        },
      });
    }
    if (exclusionCheck.unavailable) {
      return res.status(503).json({
        success: false,
        error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
      });
    }

    // Verify physical arrival via venue GPS geofence (when venue coordinates exist)
    // OR a valid signed floor check-in QR token.
    const [venueRes, settingsRes] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, lat, latitude, lng, longitude')
        .eq('id', venue_id)
        .maybeSingle(),
      supabase
        .from('commander_venue_settings')
        .select('venue_id, desk_customization')
        .eq('venue_id', venue_id)
        .maybeSingle(),
    ]);

    if (venueRes.error || settingsRes.error) {
      console.warn('[arrive] Venue/settings lookup error:', venueRes.error || settingsRes.error);
      return res.status(503).json({
        success: false,
        error: { code: 'VERIFICATION_UNAVAILABLE', message: 'Failed To Verify Venue Location' },
      });
    }

    const venue = venueRes.data || null;
    const settings = settingsRes.data || {};
    const room = venue ? venueCoordinates(venue) : null;
    const maxRadiusMeters = Math.max(
      50,
      Math.min(5000, Number(settings?.desk_customization?.tc_config?.geofence_radius_meters) || DEFAULT_GEOFENCE_METERS)
    );
    const hasGpsInput = body.latitude !== undefined && body.longitude !== undefined && body.latitude !== null && body.longitude !== null;
    const qrToken = typeof body.qr_token === 'string' ? body.qr_token.trim() : '';
    const configuredQr = typeof settings?.desk_customization?.tc_config?.floor_qr_token === 'string'
      && settings.desk_customization.tc_config.floor_qr_token.trim().length >= 16;

    if (qrToken) {
      if (!verifyFloorQrToken(qrToken, venue_id, settings, Date.now(), { allowPrintedVenuePrefix: false })) {
        if (floorQrTokenUncheckable(qrToken)) {
          return res.status(503).json({
            success: false,
            error: { code: 'FLOOR_CODE_UNAVAILABLE', message: 'Floor Check-In Codes Cannot Be Verified Right Now' },
          });
        }
        return res.status(403).json({
          success: false,
          error: { code: 'INVALID_QR_TOKEN', message: 'Invalid Floor Check-In QR Token' },
        });
      }
    } else if (hasGpsInput) {
      if (!room) {
        return res.status(400).json({
          success: false,
          error: { code: 'VENUE_COORDS_UNAVAILABLE', message: 'This Room Has No Location On File - Scan The Floor QR Code Or Check In At The Front Desk' },
        });
      }
      const distanceMeters = haversineDistanceMeters(body.latitude, body.longitude, room.latitude, room.longitude);
      if (!Number.isFinite(distanceMeters) || distanceMeters > maxRadiusMeters) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'OUTSIDE_GEOFENCE',
            message: `You Must Be Within ${maxRadiusMeters}m Of The Poker Room To Signal Arrival`,
          },
          data: {
            distance_meters: Number.isFinite(distanceMeters) ? distanceMeters : null,
            max_radius_meters: maxRadiusMeters,
          },
        });
      }
    } else if (room || configuredQr) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VERIFICATION_REQUIRED',
          message: 'Verified GPS Coordinates Or Signed Floor QR Token Required To Signal Arrival',
        },
      });
    }

    const now = new Date().toISOString();
    const activeForPlayer = query => query
      .eq('player_id', user.id)
      .eq('venue_id', venue_id)
      .or(`and(status.eq.waiting,or(hold_expires_at.is.null,hold_expires_at.gt."${now}")),and(status.eq.called,or(call_expires_at.is.null,call_expires_at.gt."${now}"))`);
    const noActiveEntry = () => res.status(409).json({
      success: false,
      error: { code: 'NO_ACTIVE_ENTRY', message: 'No Active Waitlist Entry At This Room' }
    });
    const readFailed = () => res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Arrival Status' }
    });
    const { data: updated, error: updateError } = await activeForPlayer(getSupabase()
      .from('commander_waitlist')
      .update({ checked_in_at: now }))
      .is('checked_in_at', null)
      .select('id');

    // The database also checks its own clock after acquiring the row lock.
    if (updateError?.message === 'WAITLIST_DEADLINE_ELAPSED') return noActiveEntry();
    if (updateError) {
      console.warn('[arrive] Update error:', updateError);
      return readFailed();
    }

    let checkedInAt = now;
    if (!updated?.length) {
      // A retry can match no rows if arrival was already recorded. Confirm
      // an existing active entry and return its original timestamp.
      const { data: existing, error } = await activeForPlayer(getSupabase()
        .from('commander_waitlist')
        .select('checked_in_at'))
        .not('checked_in_at', 'is', null)
        .order('checked_in_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) {
        console.warn('[arrive] Check-in readback error:', error);
        return readFailed();
      }
      if (!existing?.checked_in_at) return noActiveEntry();
      checkedInAt = existing.checked_in_at;
    }

    return res.status(200).json({
      success: true,
      data: { arrived: true, entries_updated: updated?.length || 0, checked_in_at: checkedInAt }
    });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[arrive] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }
  }
}
