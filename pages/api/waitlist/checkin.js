/**
 * Waitlist Anti-Ghosting: GPS / Floor QR Check-In & +15m Extension API
 * POST /api/commander/waitlist/checkin
 *
 * Actions:
 *  - `checkin`: Validates either GPS Haversine distance against venue lat/lng
 *    (default radius 400m) OR a valid venue floor QR token, promoting
 *    `signup_method: 'web'` -> `'checked_in'` and stamping `checked_in_at`.
 *  - `extend`: One-tap "On My Way (+15m)" extension, strictly capped at 1
 *    extension per waitlist entry (`[Extended +15m]` marker in `notes`).
 *  - Returns player arrival reliability metrics from historical waitlist rows.
 *
 * Auth: PUBLIC (player self-service scoped strictly by unguessable waitlist UUID + venue_id)
 */
import { waitlistDeadline, deadlineElapsed, matchWaitlistVersion, waitlistChanged } from '../../../src/lib/commander/waitlistDeadline';
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { verifyWaitlistSelfToken } from '../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_GEOFENCE_METERS = 400;
const EXTENSION_MINUTES = 15;
const EXTENDED_MARKER = '[Extended +15m]';
const TERMINAL_STATUSES = new Set(['seated', 'passed', 'cancelled', 'removed', 'no_show', 'expired']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/checkin');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Great-circle Haversine distance in meters between two WGS84 coordinates.
 */
export function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const a1 = Number(lat1);
  const o1 = Number(lng1);
  const a2 = Number(lat2);
  const o2 = Number(lng2);
  if (![a1, o1, a2, o2].every((v) => Number.isFinite(v))) return Number.POSITIVE_INFINITY;
  if (Math.abs(a1) > 90 || Math.abs(a2) > 90 || Math.abs(o1) > 180 || Math.abs(o2) > 180) {
    return Number.POSITIVE_INFINITY;
  }

  const R = 6371000; // Earth radius in meters
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(a2 - a1);
  const dLng = toRad(o2 - o1);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(toRad(a1)) * Math.cos(toRad(a2)) * sinDLng * sinDLng;
  return Math.round(2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h))));
}

/**
 * Builds an HMAC-signed daily/venue floor QR token for venues without a custom static token.
 */
export function generateVenueFloorQrToken(venueId, secret = process.env.SUPABASE_JWT_SECRET) {
  // 2026-12-10 route audit (CMD-F): this fell back to a constant written in
  // this file when the environment value was missing, so the "signed" code of
  // every room could be worked out by anyone. With no secret nothing is
  // signed; the route answers 503 for a signed code it cannot check.
  if (!secret) return null;
  const sig = crypto
    .createHmac('sha256', String(secret))
    .update(`floor-qr:${venueId}`)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
  return `CMD-FLOOR-${venueId}-${sig}`;
}

/** True when a scanned code is the signed form and there is no secret to check it with. */
export function floorQrTokenUncheckable(qrToken, secret = process.env.SUPABASE_JWT_SECRET) {
  return !secret && /^CMD-FLOOR-/i.test(String(qrToken || '').trim());
}

/**
 * Validates a scanned floor QR token against the venue's configured token,
 * deterministic venue HMAC token, or venue-scoped kiosk prefix.
 */
export function verifyFloorQrToken(qrToken, venueId, settings = {}) {
  const token = String(qrToken || '').trim();
  if (!token || !venueId) return false;

  const tcConfig = settings?.desk_customization?.tc_config || {};
  const configuredToken = typeof tcConfig.floor_qr_token === 'string' ? tcConfig.floor_qr_token.trim() : '';
  if (configuredToken && token.length === configuredToken.length) {
    try {
      if (crypto.timingSafeEqual(Buffer.from(token), Buffer.from(configuredToken))) {
        return true;
      }
    } catch { /* length mismatch */ }
  }

  const expectedHmac = generateVenueFloorQrToken(venueId);
  if (expectedHmac && token.toUpperCase() === expectedHmac) {
    return true;
  }

  // Also accept standard venue check-in QR payload `SMARTER-CHECKIN-<venueId>`
  if (token.toUpperCase() === `SMARTER-CHECKIN-${venueId}`) {
    return true;
  }

  return false;
}

/**
 * Computes player arrival reliability metrics from historical waitlist records.
 */
export function computeArrivalReliability(rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  let seated = 0;
  let noShows = 0;
  let cancelled = 0;
  let totalResolved = 0;

  for (const r of list) {
    const st = String(r?.status || '').toLowerCase();
    if (st === 'seated' || r?.was_seated === true) {
      seated += 1;
      totalResolved += 1;
    } else if (st === 'no_show' || st === 'expired' || r?.was_seated === false) {
      noShows += 1;
      totalResolved += 1;
    } else if (st === 'cancelled' || st === 'removed') {
      cancelled += 1;
    }
  }

  const showRatePct = totalResolved > 0 ? Math.round((seated / totalResolved) * 100) : 100;
  let badge = 'new_player';
  let label = 'New Player';
  if (totalResolved >= 3) {
    if (showRatePct >= 85) {
      badge = 'reliable';
      label = 'Verified Reliable';
    } else if (showRatePct >= 60) {
      badge = 'standard';
      label = 'Standard Arrival';
    } else {
      badge = 'caution';
      label = 'Frequent No-Show';
    }
  } else if (totalResolved > 0) {
    badge = 'standard';
    label = 'Standard Arrival';
  }

  return {
    badge,
    label,
    show_rate_pct: showRatePct,
    total_resolved: totalResolved,
    seated_count: seated,
    no_show_count: noShows,
    cancelled_count: cancelled,
  };
}

// Auth: PUBLIC
export default async function handler(req, res, { writeLimitApplied = false } = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!writeLimitApplied && !applyRateLimit(req, res, LIMITS.write)) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const waitlistId = String(body.waitlist_id || body.entry_id || '').trim();
    const action = String(body.action || 'checkin').trim().toLowerCase();
    const rawVenueId = body.venue_id !== undefined ? Number(body.venue_id) : null;

    if (!waitlistId || !UUID_RE.test(waitlistId)) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Waitlist Entry ID Is Required' },
      });
    }

    if (action !== 'checkin' && action !== 'extend') {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Action Must Be Checkin Or Extend' },
      });
    }

    // The entry id alone is not authorization: public feeds publish it.
    if (!verifyWaitlistSelfToken(waitlistId, typeof body.k === 'string' ? body.k.trim() : '')) {
      timer.flush();
      return res.status(403).json({
        success: false,
        error: { code: 'LINK_REQUIRED', message: 'Open Your Waitlist Link From The Kiosk Or Text Message To Do This' },
      });
    }

    const supabase = getSupabase();

    const { data: entry, error: entryErr } = await supabase
      .from('commander_waitlist')
      .select('id, venue_id, player_id, player_name, player_phone, status, signup_method, checked_in_at, estimated_wait_minutes, notes, hold_expires_at, call_expires_at, arrival_extension_used, last_called_at, call_count')
      .eq('id', waitlistId)
      .maybeSingle();

    if (entryErr) {
      console.error('[waitlist/checkin] Waitlist lookup error:', entryErr.message || entryErr);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Waitlist Entry' },
      });
    }

    if (!entry) {
      timer.flush();
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' },
      });
    }

    const venueId = Number(entry.venue_id);
    if (rawVenueId !== null && Number.isFinite(rawVenueId) && rawVenueId !== venueId) {
      timer.flush();
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Venue Mismatch For Waitlist Entry' },
      });
    }

    const currentStatus = String(entry.status || '').toLowerCase();
    if (deadlineElapsed(entry)) return waitlistChanged(res);
    if (TERMINAL_STATUSES.has(currentStatus)) {
      timer.flush();
      return res.status(409).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: 'Waitlist Entry Is No Longer Active' },
      });
    }

    // Responsible Gaming Guardrail: block check-in / hold extension for self-excluded players
    const exclusionCheck = await checkPlayerSelfExclusion(supabase, {
      venueId,
      playerId: entry.player_id || null,
      playerPhone: entry.player_phone || null,
    });
    if (exclusionCheck.excluded) {
      timer.flush();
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
    // An exclusion record that cannot be read is a refusal, never a pass.
    if (exclusionCheck.unavailable) {
      timer.flush();
      return res.status(503).json({
        success: false,
        error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
      });
    }

    // Load historical reliability records for this player (non-blocking if absent)
    let reliability = computeArrivalReliability([]);
    try {
      let histQuery = supabase
        .from('commander_waitlist')
        .select('id, status')
        .eq('venue_id', venueId)
        .neq('id', entry.id)
        .limit(50);

      if (entry.player_id) {
        histQuery = histQuery.eq('player_id', entry.player_id);
      } else if (entry.player_phone) {
        histQuery = histQuery.eq('player_phone', entry.player_phone);
      } else {
        histQuery = null;
      }

      if (histQuery) {
        const { data: histRows, error: histErr } = await histQuery;
        if (histErr) {
          console.warn('[waitlist/checkin] History lookup warning:', histErr.message || histErr);
        } else {
          reliability = computeArrivalReliability(histRows || []);
        }
      }
    } catch (histEx) {
      console.warn('[waitlist/checkin] Reliability computation warning:', histEx?.message || histEx);
    }

    const existingNotes = typeof entry.notes === 'string' ? entry.notes.trim() : '';
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (action === 'extend') {
      if (entry.arrival_extension_used || existingNotes.includes(EXTENDED_MARKER)) {
        timer.flush();
        return res.status(409).json({
          success: false,
          error: {
            code: 'EXTENSION_LIMIT_REACHED',
            message: 'Arrival Extension Already Used Once For This Entry',
          },
          data: {
            already_extended: true,
            reliability,
          },
        });
      }

      const deadline = waitlistDeadline(entry);
      if (!deadline || entry.checked_in_at) return waitlistChanged(res);
      const deadlineColumn = entry.status === 'called' ? 'call_expires_at' : 'hold_expires_at';
      const holdExpiresAt = new Date(Date.parse(deadline) + EXTENSION_MINUTES * 60000).toISOString();
      const nextNotes = existingNotes
        ? `${existingNotes} [On My Way +15m] ${EXTENDED_MARKER}`
        : `[On My Way +15m] ${EXTENDED_MARKER}`;

      const { data: updated, error: extErr } = await matchWaitlistVersion(supabase
        .from('commander_waitlist')
        .update({
          notes: nextNotes,
          [deadlineColumn]: holdExpiresAt,
          arrival_extension_used: true,
        })
        .eq('id', entry.id)
        .eq('venue_id', venueId).eq('arrival_extension_used', false).is('checked_in_at', null), entry)
        .select('id, venue_id, status, signup_method, checked_in_at, estimated_wait_minutes, notes, hold_expires_at, call_expires_at, arrival_extension_used, last_called_at, call_count')
        .maybeSingle();

      if (extErr?.message === 'WAITLIST_DEADLINE_ELAPSED' || (!extErr && !updated)) return waitlistChanged(res);
      if (extErr) {
        console.error('[waitlist/checkin] Extend update error:', extErr.message || extErr);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Extend Arrival Window' },
        });
      }

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          action: 'extend',
          entry: updated || entry,
          extended_minutes: EXTENSION_MINUTES,
          hold_expires_at: updated.hold_expires_at || null,
          call_expires_at: updated.call_expires_at || null,
          arrival_extension_used: true,
          extensions_remaining: 0,
          reliability,
        },
        message: 'Arrival Window Extended By 15 Minutes',
      });
    }

    // action === 'checkin' — verify GPS proximity OR valid floor QR token
    const [venueRes, settingsRes] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, lat, latitude, lng, longitude')
        .eq('id', venueId)
        .maybeSingle(),
      supabase
        .from('commander_venue_settings')
        .select('venue_id, desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    if (venueRes.error) {
      console.error('[waitlist/checkin] Venue lookup error:', venueRes.error.message || venueRes.error);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Venue Location' },
      });
    }
    if (settingsRes.error) {
      console.warn('[waitlist/checkin] Settings lookup warning:', settingsRes.error.message || settingsRes.error);
    }

    const venue = venueRes.data || {};
    const settings = settingsRes.data || {};
    const maxRadiusMeters = Math.max(
      50,
      Math.min(5000, Number(settings?.desk_customization?.tc_config?.geofence_radius_meters) || DEFAULT_GEOFENCE_METERS)
    );

    const hasGpsInput = body.latitude !== undefined && body.longitude !== undefined && body.latitude !== null && body.longitude !== null;
    const qrToken = typeof body.qr_token === 'string' ? body.qr_token.trim() : '';

    let verifiedMethod = null;
    let distanceMeters = null;

    if (qrToken) {
      if (!verifyFloorQrToken(qrToken, venueId, settings)) {
        timer.flush();
        if (floorQrTokenUncheckable(qrToken)) {
          return res.status(503).json({
            success: false,
            error: { code: 'FLOOR_CODE_UNAVAILABLE', message: 'Floor Check-In Codes Cannot Be Verified Right Now - Ask The Desk To Check You In' },
          });
        }
        return res.status(403).json({
          success: false,
          error: { code: 'INVALID_QR_TOKEN', message: 'Invalid Floor Check-In QR Token' },
        });
      }
      verifiedMethod = 'qr';
    } else if (hasGpsInput) {
      const venueLat = venue.latitude ?? venue.lat;
      const venueLng = venue.longitude ?? venue.lng;
      if (venueLat == null || venueLng == null) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: {
            code: 'VENUE_COORDS_UNAVAILABLE',
            message: 'Venue GPS Coordinates Not Configured — Please Scan Floor QR Code',
          },
        });
      }
      distanceMeters = haversineDistanceMeters(body.latitude, body.longitude, venueLat, venueLng);
      if (!Number.isFinite(distanceMeters) || distanceMeters > maxRadiusMeters) {
        timer.flush();
        return res.status(403).json({
          success: false,
          error: {
            code: 'OUTSIDE_GEOFENCE',
            message: `You Must Be Within ${maxRadiusMeters}m Of The Poker Room To Check In`,
          },
          data: {
            distance_meters: Number.isFinite(distanceMeters) ? distanceMeters : null,
            max_radius_meters: maxRadiusMeters,
            reliability,
          },
        });
      }
      verifiedMethod = 'gps';
    } else {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: {
          code: 'VERIFICATION_REQUIRED',
          message: 'GPS Coordinates Or Floor QR Token Required To Check In',
        },
      });
    }

    const methodTag = verifiedMethod === 'qr' ? '[Checked In: QR]' : `[Checked In: GPS ${distanceMeters}m]`;
    const nextNotes = existingNotes.includes('[Checked In:')
      ? existingNotes
      : (existingNotes ? `${existingNotes} ${methodTag}` : methodTag);

    // Promote web/online/app signup_method -> checked_in
    const currentMethod = String(entry.signup_method || 'web').toLowerCase();
    const nextSignupMethod = ['web', 'online', 'app', 'remote', ''].includes(currentMethod)
      ? 'checked_in'
      : entry.signup_method;

    const { data: checkedInEntry, error: updErr } = await matchWaitlistVersion(supabase
      .from('commander_waitlist')
      .update({
        checked_in_at: entry.checked_in_at || nowIso,
        signup_method: nextSignupMethod,
        notes: nextNotes,
      })
      .eq('id', entry.id)
      .eq('venue_id', venueId), entry)
      .select('id, venue_id, status, signup_method, checked_in_at, notes')
      .maybeSingle();

    if (updErr?.message === 'WAITLIST_DEADLINE_ELAPSED' || (!updErr && !checkedInEntry)) return waitlistChanged(res);
    if (updErr) {
      console.error('[waitlist/checkin] Check-in update error:', updErr.message || updErr);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Record Check-In' },
      });
    }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        action: 'checkin',
        checked_in: true,
        method: verifiedMethod,
        distance_meters: distanceMeters,
        signup_method: checkedInEntry?.signup_method || nextSignupMethod,
        checked_in_at: checkedInEntry?.checked_in_at || nowIso,
        entry: checkedInEntry || entry,
        reliability,
      },
      message: 'Checked In At Poker Room!',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[waitlist/checkin] Error reporting failed:', _loggingErr?.message || _loggingErr); }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
