/**
 * Silent Cage & Front-Desk Duress / Panic PIN (P2-08).
 *
 * Hashing & verification:
 *   - `scrypt$v1$<16-byte-salt-hex>$<32-byte-hash-hex>` using `crypto.scryptSync`
 *     and constant-time `crypto.timingSafeEqual`.
 *   - Strictly forbids setting a duress PIN identical to the staff member's
 *     primary `pin_code` / `pin_hash` (or any existing primary PIN at the venue).
 *
 * Silent dispatch:
 *   - `dispatchSilentDuressAlert(...)` writes a `commander_duress_alerts` row,
 *     an automatic `severity: 'critical'` bookmark in `commander_surveillance_bookmarks`
 *     (with `T - 30s` NVR clip URL when `nvr_camera_map` is configured), and an
 *     owner-restricted notification/audit record.
 *   - Swallows all internal dispatch errors so an intruder watching the terminal
 *     screen NEVER sees an error, warning banner, or abnormal delay.
 */
import crypto from 'node:crypto';
import { buildNvrClipJumpUrl, resolveNvrCameraTarget } from './nvrDeepLink';
import { isEnterableStaffPin, isWeakStaffPin, STAFF_PIN_WEAK_MESSAGE } from './staffPinRules';

export const DURESS_HASH_PREFIX = 'scrypt$v1$';
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const SCRYPT_PARAMS = Object.freeze({ N: 16384, r: 8, p: 1 });
const PIN_RE = /^\d{4,6}$/;

/**
 * Hash a 4-6 digit duress PIN using `crypto.scryptSync`.
 */
export function hashDuressPin(rawPin, saltHexOverride = null) {
  const clean = String(rawPin ?? '').trim();
  if (!PIN_RE.test(clean)) {
    const err = new Error('Duress PIN Must Be 4 To 6 Digits');
    err.code = 'INVALID_DURESS_PIN';
    throw err;
  }
  const saltBuf = saltHexOverride && /^[0-9a-f]{32}$/i.test(saltHexOverride)
    ? Buffer.from(saltHexOverride, 'hex')
    : crypto.randomBytes(SALT_BYTES);
  const derived = crypto.scryptSync(clean, saltBuf, KEY_BYTES, SCRYPT_PARAMS);
  return `${DURESS_HASH_PREFIX}${saltBuf.toString('hex')}$${derived.toString('hex')}`;
}

/**
 * Verify a candidate PIN against a stored `scrypt$v1$<saltHex>$<hashHex>` hash
 * in constant time. Never throws on malformed input.
 */
export function verifyDuressPinHash(candidatePin, storedHash) {
  try {
    const clean = String(candidatePin ?? '').trim();
    if (!PIN_RE.test(clean) || typeof storedHash !== 'string' || !storedHash.startsWith(DURESS_HASH_PREFIX)) {
      return false;
    }
    const parts = storedHash.split('$');
    if (parts.length !== 4 || parts[0] !== 'scrypt' || parts[1] !== 'v1') return false;
    const [, , saltHex, expectedHex] = parts;
    if (!/^[0-9a-f]{32}$/i.test(saltHex) || !/^[0-9a-f]{64}$/i.test(expectedHex)) return false;

    const saltBuf = Buffer.from(saltHex, 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const actualBuf = crypto.scryptSync(clean, saltBuf, KEY_BYTES, SCRYPT_PARAMS);
    if (expectedBuf.length !== actualBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}

/**
 * Verify that a proposed duress PIN does NOT collide with the staff member's
 * primary PIN (`pin_code` / `fn_verify_staff_pin` / `fn_staff_pin_taken`) or
 * another staff member's duress PIN at the same venue.
 */
export async function validateDistinctDuressPin({
  supabase = null,
  venueId = null,
  staffId = null,
  duressPin,
  primaryPinCode = null,
} = {}) {
  const cleanDuress = String(duressPin ?? '').trim();
  if (!PIN_RE.test(cleanDuress) || (cleanDuress.length === 4 && !isEnterableStaffPin(cleanDuress))) {
    return {
      ok: false,
      code: 'INVALID_DURESS_PIN',
      message: 'Duress PIN Must Be 4 To 6 Digits',
    };
  }
  if (isWeakStaffPin(cleanDuress) || /^(\d)\1+$/.test(cleanDuress)) {
    return {
      ok: false,
      code: 'WEAK_DURESS_PIN',
      message: STAFF_PIN_WEAK_MESSAGE,
    };
  }

  if (primaryPinCode !== null && primaryPinCode !== undefined && String(primaryPinCode).trim() !== '') {
    const cleanPrimary = String(primaryPinCode).trim();
    const a = Buffer.from(cleanDuress.padEnd(8, '\0'), 'utf8');
    const b = Buffer.from(cleanPrimary.padEnd(8, '\0'), 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return {
        ok: false,
        code: 'DURESS_EQUALS_PRIMARY_PIN',
        message: 'Duress PIN Cannot Be Identical To The Primary Staff PIN',
      };
    }
  }

  if (supabase && venueId !== null && venueId !== undefined) {
    if (typeof supabase.rpc === 'function') {
      const { data: matchedPrimaryStaffId, error: rpcErr } = await supabase.rpc('fn_verify_staff_pin', {
        p_venue_id: String(venueId),
        p_pin: cleanDuress,
      });
      if (rpcErr) {
        return {
          ok: false,
          status: 503,
          code: 'DATABASE_ERROR',
          message: 'Could Not Verify Staff PIN Uniqueness',
        };
      }
      if (matchedPrimaryStaffId) {
        const samePerson = staffId && String(matchedPrimaryStaffId) === String(staffId);
        return {
          ok: false,
          code: samePerson ? 'DURESS_EQUALS_PRIMARY_PIN' : 'DUPLICATE_PIN',
          message: samePerson
            ? 'Duress PIN Cannot Be Identical To The Primary Staff PIN'
            : 'This PIN Is Already In Use At This Venue',
        };
      }
    }

    if (typeof supabase.from === 'function') {
      const { data: rows, error: listErr } = await supabase
        .from('commander_staff')
        .select('id, pin_code, duress_pin_hash')
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .limit(250);
      if (!listErr && Array.isArray(rows)) {
        for (const row of rows) {
          if (!row) continue;
          if (row.pin_code && String(row.pin_code).trim() === cleanDuress) {
            const samePerson = staffId && String(row.id) === String(staffId);
            return {
              ok: false,
              code: samePerson ? 'DURESS_EQUALS_PRIMARY_PIN' : 'DUPLICATE_PIN',
              message: samePerson
                ? 'Duress PIN Cannot Be Identical To The Primary Staff PIN'
                : 'This PIN Is Already In Use At This Venue',
            };
          }
          if (
            row.duress_pin_hash
            && (!staffId || String(row.id) !== String(staffId))
            && verifyDuressPinHash(cleanDuress, row.duress_pin_hash)
          ) {
            return {
              ok: false,
              code: 'DUPLICATE_PIN',
              message: 'This PIN Is Already In Use At This Venue',
            };
          }
        }
      }
    }
  }

  return { ok: true };
}

/**
 * Look up an active staff member at `venueId` whose `duress_pin_hash` matches `candidatePin`.
 * Evaluates every active duress hash in constant-time loop so timing does not leak index position.
 */
export async function findStaffByDuressPin(supabase, { venueId, candidatePin } = {}) {
  const clean = String(candidatePin ?? '').trim();
  if (!supabase || typeof supabase.from !== 'function' || !venueId || !PIN_RE.test(clean)) {
    return { staff: null, error: null };
  }

  let q = supabase
    .from('commander_staff')
    .select('id, venue_id, role, is_active, display_name, permissions, duress_pin_hash, profiles ( id, display_name, avatar_url )')
    .eq('venue_id', String(venueId))
    .eq('is_active', true)
    .not('duress_pin_hash', 'is', null);
  if (typeof q?.limit === 'function') q = q.limit(250);
  const { data: rows, error } = await q;

  if (error) return { staff: null, error };
  if (!Array.isArray(rows) || rows.length === 0) return { staff: null, error: null };

  let matched = null;
  for (const row of rows) {
    if (!row?.duress_pin_hash) continue;
    const ok = verifyDuressPinHash(clean, row.duress_pin_hash);
    if (ok && !matched) {
      const { duress_pin_hash: _stripped, ...safeStaff } = row;
      matched = safeStaff;
    }
  }
  return { staff: matched, error: null };
}

/**
 * Silently record a critical duress alert, NVR `T - 30s` surveillance bookmark,
 * and owner-restricted notification. Never throws or surfaces errors to caller.
 */
export async function dispatchSilentDuressAlert({
  supabase,
  venueId,
  staff,
  surface = 'cashier',
  stationId = null,
  ipAddress = null,
  nvrCameraMap = null,
  cageWindow = 'main',
  tableNumber = null,
} = {}) {
  try {
    if (!supabase || typeof supabase.from !== 'function' || !venueId) {
      return { dispatched: false };
    }

    const numericVenueId = Number(venueId);
    const safeVenueId = Number.isInteger(numericVenueId) && numericVenueId > 0 ? numericVenueId : venueId;
    const nowIso = new Date().toISOString();
    const staffId = staff?.id || null;
    const staffName = staff?.profiles?.display_name || staff?.display_name || 'Staff Member';
    const cleanSurface = String(surface || 'cashier').trim().slice(0, 64) || 'cashier';
    const cleanStation = stationId ? String(stationId).trim().slice(0, 80) : null;
    const cleanIp = ipAddress ? String(ipAddress).trim().slice(0, 80) : null;

    let resolvedNvrMap = nvrCameraMap;
    if (!resolvedNvrMap || typeof resolvedNvrMap !== 'object') {
      try {
        const settingsRes = await supabase
          .from('commander_venue_settings')
          .select('nvr_camera_map')
          .eq('venue_id', safeVenueId)
          .maybeSingle();
        if (!settingsRes?.error && settingsRes?.data?.nvr_camera_map) {
          resolvedNvrMap = settingsRes.data.nvr_camera_map;
        }
      } catch {
        resolvedNvrMap = {};
      }
    }

    const camTarget = resolveNvrCameraTarget(resolvedNvrMap || {}, {
      tableNumber,
      cageWindow: tableNumber ? null : cageWindow,
    });
    const clipJumpUrl = buildNvrClipJumpUrl(resolvedNvrMap || {}, {
      tableNumber,
      cageWindow: tableNumber ? null : cageWindow,
      eventUtc: nowIso,
      preRollSeconds: 30,
    });

    let bookmarkId = null;
    try {
      const bmRes = await supabase
        .from('commander_surveillance_bookmarks')
        .insert({
          venue_id: safeVenueId,
          table_number: tableNumber !== null && tableNumber !== undefined ? Number(tableNumber) : null,
          cage_window: tableNumber ? null : (cageWindow || 'main'),
          camera_channel: camTarget.cameraChannel || 'CAM-CAGE-MAIN',
          event_type: 'security_incident',
          severity: 'critical',
          reference_id: 'duress_pin_triggered',
          event_utc: nowIso,
          vms_provider: camTarget.provider || 'generic',
          clip_jump_url: clipJumpUrl,
          notes: `[duress_pin_triggered] Silent Duress PIN Activated On ${cleanSurface}${cleanStation ? ` (${cleanStation})` : ''}`,
          created_by_staff_id: staffId,
          created_by_name: staffName,
        })
        .select('id')
        .maybeSingle();
      if (!bmRes?.error && bmRes?.data?.id) {
        bookmarkId = bmRes.data.id;
      }
    } catch {
      // Never block or reveal failure on terminal
    }

    let alertId = null;
    try {
      const alertRes = await supabase
        .from('commander_duress_alerts')
        .insert({
          venue_id: safeVenueId,
          staff_id: staffId,
          staff_name: staffName,
          surface: cleanSurface,
          station_id: cleanStation,
          ip_address: cleanIp,
          surveillance_bookmark_id: bookmarkId,
        })
        .select('id')
        .maybeSingle();
      if (!alertRes?.error && alertRes?.data?.id) {
        alertId = alertRes.data.id;
      }
    } catch {
      // Swallow so terminal sees normal HTTP 200
    }

    try {
      const { error: notifErr } = await supabase
        .from('commander_notifications')
        .insert({
          venue_id: safeVenueId,
          channel: 'in_app',
          notification_type: 'custom',
          title: 'Critical Silent Duress Alert',
          message: `Silent Duress PIN Entered By ${staffName} At ${cleanSurface}${cleanStation ? ` (${cleanStation})` : ''}.`,
          status: 'pending',
          metadata: {
            alert_kind: 'silent_duress_alert',
            restricted_to_roles: ['owner', 'manager'],
            severity: 'critical',
            event_type: 'duress_pin_triggered',
            duress_alert_id: alertId,
            surveillance_bookmark_id: bookmarkId,
            clip_jump_url: clipJumpUrl,
            surface: cleanSurface,
            station_id: cleanStation,
          },
        });
      if (notifErr) { /* silent on terminal */ }
    } catch {
      // Swallow notification failure
    }

    return {
      dispatched: Boolean(alertId || bookmarkId),
      alertId,
      bookmarkId,
      clipJumpUrl,
    };
  } catch {
    return { dispatched: false };
  }
}

export default {
  DURESS_HASH_PREFIX,
  hashDuressPin,
  verifyDuressPinHash,
  validateDistinctDuressPin,
  findStaffByDuressPin,
  dispatchSilentDuressAlert,
};
