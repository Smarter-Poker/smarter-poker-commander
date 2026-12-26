/**
 * Geofenced Call-Ahead Waitlist Arrival Check-In API (#25)
 * POST /api/commander/waitlist/arrive
 *
 * Allows authenticated players (Bearer token) to convert active call-ahead /
 * remote waitlist entries to verified `in_room` (`checked_in_at`,
 * `arrival_verified_at = now()`, `arrival_method = 'geofence' | 'lobby_qr'`).
 *
 * Safeguards:
 *  - Exact WGS84 Haversine distance in meters between `{ lat, lng }` and
 *    `commander_venue_settings.{geofence_lat, geofence_lng}` (falling back to
 *    `poker_venues.{latitude, longitude}` when venue settings coordinates are
 *    null), within `geofence_radius_meters || 250` meters; OR verified venue
 *    lobby QR token (`LOBBYQR1.<venueId>.<hmac>`, `CMD-FLOOR-<venueId>-<sig>`,
 *    or configured `floor_qr_token` / `lobby_qr_token`).
 *  - Rejects spoofed/invalid coordinates (`NaN`, non-numeric, out-of-range
 *    lat/lng, or distance > radius with `403 OUTSIDE_VENUE_GEOFENCE` and
 *    `distance_meters` diagnostics).
 *  - Enforces Responsible Gaming self-exclusion (`checkPlayerSelfExclusion`)
 *    and member `payment_hold` before converting arrival status.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { deriveSessionSubkey } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveAnonKey, SUPABASE_URL_FALLBACK } from '../../../src/lib/supabaseKeys';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { venueCoordinates } from '../../../src/lib/commander/waitlistArrival';
import { verifyFloorQrToken, floorQrTokenUncheckable } from './checkin';

export const DEFAULT_ARRIVAL_GEOFENCE_METERS = 250;
export const LOBBY_QR_PREFIX = 'LOBBYQR1';
export const LOBBY_QR_SUBKEY_LABEL = 'venue-lobby-qr';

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

function parseStrictCoord(raw, maxAbs) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean' || Array.isArray(raw)) {
    return null;
  }
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || Math.abs(n) > maxAbs) return null;
  return n;
}

/**
 * Exact great-circle WGS84 Haversine distance in meters (rounded to 0.01m).
 */
export function computeGeofenceDistanceMeters(lat1, lng1, lat2, lng2) {
  const a1 = parseStrictCoord(lat1, 90);
  const o1 = parseStrictCoord(lng1, 180);
  const a2 = parseStrictCoord(lat2, 90);
  const o2 = parseStrictCoord(lng2, 180);
  if (a1 === null || o1 === null || a2 === null || o2 === null) {
    return Number.POSITIVE_INFINITY;
  }
  const R = 6371000; // mean Earth radius in meters
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(a2 - a1);
  const dLng = toRad(o2 - o1);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(toRad(a1)) * Math.cos(toRad(a2)) * sinDLng * sinDLng;
  const meters = 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Math.round(meters * 100) / 100;
}

export function signVenueLobbyQrToken(venueId) {
  const cleanVenue = String(venueId ?? '').trim();
  if (!cleanVenue) throw new Error('venueId Required To Mint Lobby QR Token');
  const subkey = deriveSessionSubkey(LOBBY_QR_SUBKEY_LABEL);
  const mac = crypto
    .createHmac('sha256', subkey)
    .update(`${LOBBY_QR_PREFIX}|${cleanVenue}`, 'utf8')
    .digest('base64url')
    .slice(0, 24);
  return `${LOBBY_QR_PREFIX}.${cleanVenue}.${mac}`;
}

export function verifyVenueLobbyQrToken(rawToken, venueId, settingsRow = null) {
  if (typeof rawToken !== 'string' || !rawToken.trim() || !venueId) return false;
  const token = rawToken.trim();
  const cleanVenue = String(venueId).trim();

  // 1. Cryptographic LOBBYQR1.<venueId>.<hmac>
  if (token.startsWith(`${LOBBY_QR_PREFIX}.`)) {
    const parts = token.split('.');
    if (parts.length !== 3 || parts[1] !== cleanVenue || !parts[2]) return false;
    try {
      const expected = signVenueLobbyQrToken(cleanVenue);
      const a = Buffer.from(token, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch {
      return false;
    }
  }

  // 2. Configured venue floor/lobby QR token in commander_venue_settings
  const tcConfig = settingsRow?.desk_customization?.tc_config || {};
  for (const candidate of [tcConfig.lobby_qr_token, tcConfig.floor_qr_token]) {
    const cfg = typeof candidate === 'string' ? candidate.trim() : '';
    if (cfg && cfg.length === token.length) {
      try {
        if (crypto.timingSafeEqual(Buffer.from(token, 'utf8'), Buffer.from(cfg, 'utf8'))) {
          return true;
        }
      } catch { /* length mismatch */ }
    }
  }

  // 3. Signed CMD-FLOOR-<venueId>-<sig> when SUPABASE_JWT_SECRET is present
  if (process.env.SUPABASE_JWT_SECRET && /^CMD-FLOOR-/i.test(token)) {
    const sig = crypto
      .createHmac('sha256', String(process.env.SUPABASE_JWT_SECRET))
      .update(`floor-qr:${cleanVenue}`)
      .digest('hex')
      .slice(0, 12)
      .toUpperCase();
    const expectedCmd = `CMD-FLOOR-${cleanVenue}-${sig}`;
    const upper = token.toUpperCase();
    const a = Buffer.from(upper, 'utf8');
    const b = Buffer.from(expectedCmd, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }

  return false;
}

function resolveVenueGeofenceTarget(settingsRow, venueRow) {
  const sLat = parseStrictCoord(settingsRow?.geofence_lat, 90);
  const sLng = parseStrictCoord(settingsRow?.geofence_lng, 180);
  const room = venueRow ? venueCoordinates(venueRow) : null;
  const vLat = parseStrictCoord(venueRow?.latitude ?? room?.latitude, 90);
  const vLng = parseStrictCoord(venueRow?.longitude ?? room?.longitude, 180);

  const radiusRaw = Number(
    settingsRow?.geofence_radius_meters ?? settingsRow?.desk_customization?.tc_config?.geofence_radius_meters
  );
  const radiusMeters = Number.isFinite(radiusRaw) && radiusRaw > 0
    ? Math.min(5000, Math.max(25, Math.round(radiusRaw)))
    : DEFAULT_ARRIVAL_GEOFENCE_METERS;

  if (sLat !== null && sLng !== null) {
    return { lat: sLat, lng: sLng, source: 'commander_venue_settings', radiusMeters };
  }
  if (vLat !== null && vLng !== null) {
    return { lat: vLat, lng: vLng, source: 'poker_venues', radiusMeters };
  }
  return { lat: null, lng: null, source: null, radiusMeters };
}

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

    const authHeader = req.headers?.authorization;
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

    const hasCoordFields = (
      body.lat !== undefined
      || body.lng !== undefined
      || body.latitude !== undefined
      || body.longitude !== undefined
    );
    const rawQrToken = body.lobby_qr_token ?? body.qr_token ?? null;

    let playerLat = null;
    let playerLng = null;
    if (hasCoordFields) {
      const rawLat = body.lat !== undefined ? body.lat : body.latitude;
      const rawLng = body.lng !== undefined ? body.lng : body.longitude;
      playerLat = parseStrictCoord(rawLat, 90);
      playerLng = parseStrictCoord(rawLng, 180);
      if (playerLat === null || playerLng === null || (playerLat === 0 && playerLng === 0)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_COORDINATES',
            message: 'Valid GPS Latitude (-90..90) And Longitude (-180..180) Are Required',
          },
        });
      }
    }

    const supabase = getSupabase();
    const [
      { data: settingsRow, error: settingsErr },
      { data: venueRow, error: venueErr },
      { data: memberRow, error: memberErr },
    ] = await Promise.all([
      supabase
        .from('commander_venue_settings')
        .select('venue_id, geofence_lat, geofence_lng, geofence_radius_meters, desk_customization')
        .eq('venue_id', venue_id)
        .maybeSingle(),
      supabase
        .from('poker_venues')
        .select('id, name, lat, latitude, lng, longitude')
        .eq('id', venue_id)
        .maybeSingle(),
      supabase
        .from('commander_members')
        .select('id, user_id, venue_id, phone, email, membership_status, payment_hold, payment_hold_reason, notes')
        .eq('venue_id', venue_id)
        .eq('user_id', user.id)
        .maybeSingle(),
    ]);
    if (settingsErr || venueErr) {
      console.warn('[waitlist/arrive] venue/settings lookup error:', settingsErr || venueErr);
      return res.status(503).json({
        success: false,
        error: { code: 'VERIFICATION_UNAVAILABLE', message: 'Failed To Verify Venue Location' },
      });
    }
    if (memberErr) console.warn('[waitlist/arrive] member lookup warning:', memberErr.message);

    // Responsible Gaming self-exclusion & Stripe payment_hold checks
    if (memberRow?.payment_hold === true) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'PAYMENT_HOLD',
          message: memberRow.payment_hold_reason || 'Account Has An Active Payment Hold — Please Check In At The Cage',
        },
      });
    }

    const excl = await checkPlayerSelfExclusion(supabase, {
      venueId: venue_id,
      playerId: user.id,
      memberId: memberRow?.id || null,
      playerPhone: memberRow?.phone || user.phone || null,
      playerEmail: memberRow?.email || user.email || null,
    });
    if (!excl || excl.unavailable) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        },
      });
    }
    if (excl.excluded) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'SELF_EXCLUDED',
          message: excl.reason || 'Player Is Currently Self-Excluded',
          exclusion_type: excl.exclusion_type,
          expires_at: excl.expires_at,
        },
      });
    }

    const target = resolveVenueGeofenceTarget(settingsRow, venueRow);
    const hasVenueGeofence = target.lat !== null && target.lng !== null;
    const configuredQr = Boolean(
      (typeof settingsRow?.desk_customization?.tc_config?.floor_qr_token === 'string'
        && settingsRow.desk_customization.tc_config.floor_qr_token.trim().length >= 16)
      || (typeof settingsRow?.desk_customization?.tc_config?.lobby_qr_token === 'string'
        && settingsRow.desk_customization.tc_config.lobby_qr_token.trim().length >= 8)
    );

    let arrivalMethod = null;
    let distanceMeters = null;

    if (rawQrToken !== null && rawQrToken !== undefined && String(rawQrToken).trim() !== '') {
      const tokenStr = String(rawQrToken).trim();
      const qrValid = verifyVenueLobbyQrToken(tokenStr, venue_id, settingsRow)
        || verifyFloorQrToken(tokenStr, venue_id, settingsRow || {}, Date.now(), { allowPrintedVenuePrefix: false });
      if (!qrValid) {
        if (!tokenStr.startsWith(`${LOBBY_QR_PREFIX}.`) && floorQrTokenUncheckable(tokenStr)) {
          return res.status(503).json({
            success: false,
            error: { code: 'FLOOR_CODE_UNAVAILABLE', message: 'Floor Check-In Codes Cannot Be Verified Right Now' },
          });
        }
        return res.status(403).json({
          success: false,
          error: {
            code: 'INVALID_LOBBY_QR',
            message: 'Invalid Or Forged Venue Lobby QR Code',
          },
        });
      }
      arrivalMethod = 'lobby_qr';
    } else if (hasCoordFields || hasVenueGeofence || configuredQr) {
      if (playerLat === null || playerLng === null) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'LOCATION_REQUIRED',
            message: 'GPS Coordinates Or Venue Lobby QR Token Required To Verify Arrival',
          },
        });
      }
      if (!hasVenueGeofence) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'GEOFENCE_UNCONFIGURED',
            message: 'Venue Geofence Coordinates Are Not Configured — Scan The Lobby QR Code At The Desk',
          },
        });
      }
      distanceMeters = computeGeofenceDistanceMeters(playerLat, playerLng, target.lat, target.lng);
      if (!Number.isFinite(distanceMeters) || distanceMeters > target.radiusMeters) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'OUTSIDE_VENUE_GEOFENCE',
            message: `Outside Venue Arrival Zone (${Math.round(distanceMeters)}m > ${target.radiusMeters}m Radius)`,
            distance_meters: distanceMeters,
            radius_meters: target.radiusMeters,
          },
          data: {
            distance_meters: distanceMeters,
            radius_meters: target.radiusMeters,
          },
        });
      }
      arrivalMethod = 'geofence';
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

    const arrivalPatch = {
      checked_in_at: now,
      ...(arrivalMethod ? {
        arrival_verified_at: now,
        arrival_method: arrivalMethod,
      } : {}),
    };

    const { data: updated, error: updateError } = await activeForPlayer(supabase
      .from('commander_waitlist')
      .update(arrivalPatch))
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
      const { data: existing, error } = await activeForPlayer(supabase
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
      data: {
        arrived: true,
        in_room: true,
        entries_updated: updated?.length || 0,
        checked_in_at: checkedInAt,
        ...(arrivalMethod ? {
          arrival_verified_at: checkedInAt,
          arrival_method: arrivalMethod,
        } : {}),
        ...(distanceMeters !== null ? {
          distance_meters: distanceMeters,
          radius_meters: target.radiusMeters,
          coordinate_source: target.source,
        } : {}),
      }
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
