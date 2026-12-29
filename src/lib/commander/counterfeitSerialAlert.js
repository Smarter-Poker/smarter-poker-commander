/**
 * Cage Counterfeit Bill Serial-Prefix Alert & Same-Owner Sister-Club Flash Warning
 * (Phase 3 - Item #26)
 *
 * Enforces:
 *  - US Federal Reserve note serial normalization (strips spaces/hyphens, uppercases,
 *    supports 1996+ 10/11-char `[A-M][A-L]\d{8}[A-Z*]` and older 9/10-char `[A-L]\d{8}[A-Z*]`)
 *  - Deterministic 3-to-4 char serial prefix extraction (2 letters + 2 leading digits when 2-letter
 *    Federal Reserve series prefix, else 1 letter + 2 leading digits = 3 chars)
 *  - Strict multi-club ownership boundary: matches active alerts ONLY across current `venue_id`
 *    AND sibling venues sharing a non-null owner (`owner_id` / `claimed_by` / active subscription `owner_id`).
 *    Zero cross-owner leakage!
 */

export const VALID_USD_BILL_DENOMINATIONS = Object.freeze([1, 2, 5, 10, 20, 50, 100]);

export const VALID_COUNTERFEIT_DETECTION_METHODS = Object.freeze([
  'bill_counter_mg_uv',
  'cashier_pen_uv',
  'law_enforcement_bulletin',
  'sister_club_alert',
]);

/**
 * Normalize a US Federal Reserve bill serial number (e.g. `"MB 4829 1044 A"` -> `"MB48291044A"`).
 * @param {unknown} rawSerial
 */
export function normalizeFederalReserveSerial(rawSerial) {
  const cleaned = String(rawSerial || '')
    .toUpperCase()
    .replace(/[\s_-]+/g, '')
    .replace(/[^A-Z0-9*]/g, '');
  return cleaned;
}

/**
 * Extract the 3-to-4 character batch serial prefix from a normalized US Federal Reserve serial:
 *  - Modern 2-letter prefix notes (`MB48291044A`) -> 4-char prefix `"MB48"` (2 letters + first 2 digits)
 *  - Small-portrait / $1-$2 1-letter prefix notes (`B48291044A`) -> 3-char prefix `"B48"` (1 letter + first 2 digits)
 *  - Fallback alphanumeric bulletins -> first 4 chars (min 3 chars).
 * @param {unknown} rawSerial
 */
export function extractCounterfeitSerialPrefix(rawSerial) {
  const norm = normalizeFederalReserveSerial(rawSerial);
  if (norm.length < 3) return '';
  const modernMatch = /^([A-Z]{2}\d{2})/.exec(norm);
  if (modernMatch) return modernMatch[1];
  const singleLetterMatch = /^([A-Z]\d{2})/.exec(norm);
  if (singleLetterMatch) return singleLetterMatch[1];
  return norm.slice(0, Math.min(4, norm.length));
}

/**
 * @param {Record<string, any>} [opts]
 */
export function validateCounterfeitSerialReport({
  denominationDollars = null,
  serialNumber = '',
  detectionMethod = 'bill_counter_mg_uv',
} = {}) {
  const denom = Number(denominationDollars);
  if (!VALID_USD_BILL_DENOMINATIONS.includes(denom)) {
    return {
      ok: false,
      code: 'INVALID_BILL_DENOMINATION',
      error: 'Bill Denomination Must Be $1, $2, $5, $10, $20, $50, Or $100',
    };
  }
  const normalizedSerial = normalizeFederalReserveSerial(serialNumber);
  if (normalizedSerial.length < 6 || normalizedSerial.length > 16) {
    return {
      ok: false,
      code: 'INVALID_SERIAL_NUMBER',
      error: 'Bill Serial Number Must Be 6 To 16 Alphanumeric Characters',
    };
  }
  const prefix = extractCounterfeitSerialPrefix(normalizedSerial);
  if (prefix.length < 3 || prefix.length > 4) {
    return {
      ok: false,
      code: 'INVALID_SERIAL_PREFIX',
      error: 'Could Not Extract Valid 3-To-4 Character Federal Reserve Serial Prefix',
    };
  }
  const method = VALID_COUNTERFEIT_DETECTION_METHODS.includes(detectionMethod)
    ? detectionMethod
    : 'bill_counter_mg_uv';

  return {
    ok: true,
    denomination_dollars: denom,
    serial_number: normalizedSerial,
    serial_prefix: prefix,
    detection_method: method,
  };
}

/**
 * Resolve the exact allowed venue scope (`currentVenueId` + same-owner sister clubs).
 *
 * Strictly enforces:
 *  - Null / empty `owner_id` NEVER links two unowned venues together!
 *  - Another operator's venues (`owner_B !== owner_A`) are NEVER included!
 * @param {Record<string, any>} [opts]
 */
export function resolveSameOwnerSisterVenueScope({
  venueId = null,
  venues = [],
  subscriptions = [],
} = {}) {
  const currentId = Number(venueId);
  if (!Number.isInteger(currentId) || currentId <= 0) {
    return { ownerIds: [], allowedVenueIds: [], sisterVenueIds: [], venueNameById: new Map() };
  }

  const venueNameById = new Map();
  const ownersByVenue = new Map();

  const addOwner = (/** @type {unknown} */ vid, /** @type {unknown} */ rawOwner) => {
    const cleanVid = Number(vid);
    const cleanOwner = rawOwner !== null && rawOwner !== undefined ? String(rawOwner).trim() : '';
    if (!Number.isInteger(cleanVid) || cleanVid <= 0 || !cleanOwner) return;
    if (!ownersByVenue.has(cleanVid)) ownersByVenue.set(cleanVid, new Set());
    ownersByVenue.get(cleanVid).add(cleanOwner);
  };

  for (const v of Array.isArray(venues) ? venues : []) {
    if (!v || typeof v !== 'object') continue;
    const vid = Number(v.id ?? v.venue_id);
    if (!Number.isInteger(vid) || vid <= 0) continue;
    if (v.name) venueNameById.set(vid, String(v.name));
    if (v.owner_id) addOwner(vid, v.owner_id);
    if (v.claimed_by) addOwner(vid, v.claimed_by);
  }

  for (const sub of Array.isArray(subscriptions) ? subscriptions : []) {
    if (!sub || typeof sub !== 'object') continue;
    if (sub.status && ['canceled', 'cancelled', 'expired'].includes(String(sub.status).toLowerCase())) {
      continue;
    }
    addOwner(sub.venue_id, sub.owner_id);
  }

  const myOwners = ownersByVenue.get(currentId) ? [...ownersByVenue.get(currentId)] : [];
  const allowedSet = new Set([currentId]);

  if (myOwners.length > 0) {
    for (const [vid, vOwners] of ownersByVenue.entries()) {
      for (const owner of myOwners) {
        if (vOwners.has(owner)) {
          allowedSet.add(vid);
          break;
        }
      }
    }
  }

  const allowedVenueIds = [...allowedSet].sort((a, b) => a - b);
  const sisterVenueIds = allowedVenueIds.filter((id) => id !== currentId);

  return {
    ownerIds: myOwners,
    allowedVenueIds,
    sisterVenueIds,
    venueNameById,
  };
}

/**
 * Filter & match active counterfeit alerts strictly within `venueId` + same-owner sister venues.
 * Optionally checks a presented bill `{ serialNumber, denominationDollars }` for exact serial or
 * 3-to-4 char batch prefix matches.
 * @param {Record<string, any>} [opts]
 */
export function evaluateCounterfeitSerialAlerts({
  alerts = [],
  venueId = null,
  venues = [],
  subscriptions = [],
  checkSerialNumber = null,
  checkDenominationDollars = null,
} = {}) {
  const currentId = Number(venueId);
  const scope = resolveSameOwnerSisterVenueScope({ venueId: currentId, venues, subscriptions });
  const allowedSet = new Set(scope.allowedVenueIds);

  const scopedActiveAlerts = (Array.isArray(alerts) ? alerts : [])
    .filter((a) => a && a.is_active !== false && allowedSet.has(Number(a.venue_id)))
    .map((a) => {
      const originVid = Number(a.venue_id);
      const isSisterClub = originVid !== currentId;
      return {
        ...a,
        is_sister_club: isSisterClub,
        origin_venue_name: scope.venueNameById.get(originVid) || (isSisterClub ? `Sister Venue #${originVid}` : 'This Cage'),
      };
    });

  let serialCheck = null;
  if (checkSerialNumber && String(checkSerialNumber).trim()) {
    const normSerial = normalizeFederalReserveSerial(checkSerialNumber);
    const prefix = extractCounterfeitSerialPrefix(normSerial);
    const denom = checkDenominationDollars ? Number(checkDenominationDollars) : null;

    const matches = scopedActiveAlerts.filter((a) => {
      if (denom && Number(a.denomination_dollars) !== denom) return false;
      const alertSerial = normalizeFederalReserveSerial(a.serial_number);
      const alertPrefix = String(a.serial_prefix || extractCounterfeitSerialPrefix(alertSerial)).toUpperCase();
      return alertSerial === normSerial || (prefix.length >= 3 && alertPrefix === prefix);
    });

    const exactHit = matches.some((m) => normalizeFederalReserveSerial(m.serial_number) === normSerial);
    serialCheck = {
      queried_serial: normSerial,
      queried_prefix: prefix,
      denomination_dollars: denom,
      flagged: matches.length > 0,
      match_kind: matches.length === 0 ? 'none' : exactHit ? 'exact_serial' : 'batch_prefix',
      matches,
    };
  }

  return {
    venue_id: currentId,
    sister_venue_ids: scope.sisterVenueIds,
    local_alerts_count: scopedActiveAlerts.filter((a) => !a.is_sister_club).length,
    sister_club_alerts_count: scopedActiveAlerts.filter((a) => a.is_sister_club).length,
    active_alerts: scopedActiveAlerts,
    serial_check: serialCheck,
  };
}
