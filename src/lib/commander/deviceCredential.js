/**
 * Floor device credential (2026-12-08; Wave 2 per-tablet & per-table revocation 2026-12-12).
 *
 * WHY THIS FILE EXISTS
 * Table tablets and kiosks sit on the floor with no staff signed in, so the
 * feeds they poll (`/api/dealer/tablet-data`, `/api/dealer/current`) were
 * written with "No auth required". Both took the room from the query string,
 * so anyone on the internet could read who was seated at any table of any
 * room, with member ids, member numbers and dealer employee ids, and could
 * register "online tablet" rows in another room's device list.
 *
 * A device credential is the tablet's own proof that a staff member of the
 * room paired it:
 *
 *   payload = { v, k: kind, vn: venue_id, t: table_number|null, r: version, i: issued_at, d?: tablet_pairing_id }
 *   token   = base64url(JSON(payload)) + "." + base64url(HMAC-SHA256(key, payload part))
 *
 *   - minted only by POST/PATCH /api/dealer/device-token, which requires a verified
 *     staff session and takes the room from that session, never the request;
 *   - bound to one room, and for a table tablet to one table number;
 *   - carries a unique pairing id `d` (legacy tokens without `d` remain valid
 *     and derive a stable pairing id from their SHA-256 prefix);
 *   - signed with a key derived from the one staff-session secret
 *     (auth.js deriveSessionSubkey), so there is no second secret to store;
 *   - revocable at three granularities inside
 *     commander_venue_settings.desk_customization.tc_config:
 *       1) room-wide: `device_credential_version` (DELETE without target)
 *       2) per-table: `revoked_table_versions` (`{ [table_number]: cutoffMs }`)
 *       3) per-device: `revoked_device_ids` (`{ [pairing_id]: isoTimestamp }`,
 *          pruned to the active 180-day TTL window)
 *   - expires 180 days after issue.
 *
 * FAIL CLOSED
 * A token that cannot be parsed, verified or revocation-checked is never treated
 * as valid, and a settings read that errors is "could not tell", which refuses.
 */
import crypto from 'crypto';
import { deriveSessionSubkey, verifyStaffSession, guardStaff } from './auth';
import { patchDeskKeyIfUnchanged } from './deskCustomizationWrite';

export const DEVICE_CREDENTIAL_HEADER = 'x-device-credential';
export const DEVICE_CREDENTIAL_TTL_MS = 180 * 24 * 60 * 60 * 1000;
export const DEVICE_CREDENTIAL_RENEWAL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const DEVICE_REVOCATION_CACHE_TTL_MS = 15_000;
export const DEVICE_REVOCATION_CACHE_MAX_ENTRIES = 512;
export const DEVICE_KINDS = Object.freeze(['tablet', 'kiosk', 'tv']);
export const PAIRING_CODE_TTL_SECONDS = 900;
export const PAIRING_CODE_TTL_MS = PAIRING_CODE_TTL_SECONDS * 1000;
export const PAIRING_CODE_PREFIX = 'pair1.';

const TOKEN_VERSION = 1;
const SUBKEY_LABEL = 'floor-device-credential-v1';
const PAIRING_CODE_TYPE = 'pairing-v1';
const PAIRING_CODE_HMAC_DOMAIN = 'pairing-v1:';
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_TOKEN_LENGTH = 700;
const MAX_REVOKED_DEVICE_IDS = 2000;

const PAIRING_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const TV_DEVICE_ID_RE = /^[a-zA-Z0-9._:-]{2,128}$/;
const HEARTBEAT_DEVICE_ID_RE = /^paired-[^-]+-table-(\d+)-v(\d+)-([a-zA-Z0-9_-]{4,64})-(\d+)$/;
const UNSAFE_REVOKED_KEYS = new Set(['.', '..', '__proto__', 'constructor', 'prototype']);

function isSafeRevocableDeviceId(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || UNSAFE_REVOKED_KEYS.has(trimmed)) return false;
  if (!PAIRING_ID_RE.test(trimmed) && !TV_DEVICE_ID_RE.test(trimmed)) return false;
  return /[a-zA-Z0-9]/.test(trimmed);
}

function sign(payloadPart) {
  return crypto.createHmac('sha256', deriveSessionSubkey(SUBKEY_LABEL))
    .update(payloadPart)
    .digest('base64url');
}

function signPairing(payloadPart) {
  return crypto.createHmac('sha256', deriveSessionSubkey(SUBKEY_LABEL))
    .update(`${PAIRING_CODE_HMAC_DOMAIN}${payloadPart}`)
    .digest('base64url');
}

function normalizeTable(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 9999 ? n : NaN;
}

/**
 * Extract the canonical pairing/device id (`d` or TV `device_id`) from either a
 * raw pairing id, a TV device_id (which may contain `.` or `:`), or a
 * commander_table_displays heartbeat device_id (`paired-<v>-table-<n>-v<r>-<d>-<i>`).
 * Returns null if the input is not a safe revocable identifier.
 */
export function extractPairingId(rawDeviceId) {
  if (typeof rawDeviceId !== 'string') return null;
  const trimmed = rawDeviceId.trim();
  if (!trimmed || trimmed.length > 160) return null;
  const hb = HEARTBEAT_DEVICE_ID_RE.exec(trimmed);
  if (hb) return hb[3];
  return isSafeRevocableDeviceId(trimmed) ? trimmed : null;
}

/**
 * Parse a `commander_table_displays.device_id` generated for a paired tablet.
 */
export function parseHeartbeatDeviceId(rawDeviceId) {
  if (typeof rawDeviceId !== 'string') return null;
  const m = HEARTBEAT_DEVICE_ID_RE.exec(rawDeviceId.trim());
  if (!m) return null;
  return {
    table_number: Number(m[1]),
    version: Number(m[2]),
    pairing_id: m[3],
    issued_at: Number(m[4]),
  };
}

/**
 * Prune `revoked_device_ids` to entries within the active 180-day token TTL
 * window (expired tokens are already rejected by parseDeviceCredential).
 * Preserves both tablet pairing IDs and TV device IDs containing `.` or `:`.
 */
export function pruneRevokedDeviceIds(rawMap, now = Date.now()) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const kept = [];
  for (const [key, value] of Object.entries(rawMap)) {
    const cleanKey = extractPairingId(key) || (isSafeRevocableDeviceId(key) ? key.trim() : null);
    if (!cleanKey) continue;
    const ts = typeof value === 'number' ? value : Date.parse(String(value || ''));
    if (!Number.isFinite(ts)) continue;
    if (now - ts > DEVICE_CREDENTIAL_TTL_MS) continue;
    kept.push([cleanKey, ts, new Date(ts).toISOString()]);
  }
  kept.sort((a, b) => b[1] - a[1]);
  const out = {};
  for (const [k, , iso] of kept.slice(0, MAX_REVOKED_DEVICE_IDS)) {
    if (!Object.prototype.hasOwnProperty.call(out, k)) out[k] = iso;
  }
  return out;
}

function normalizeRevokedTableVersions(rawMap) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const out = {};
  for (const [rawKey, rawVal] of Object.entries(rawMap)) {
    const t = normalizeTable(rawKey);
    const cutoff = Number(rawVal);
    if (t !== null && !Number.isNaN(t) && Number.isFinite(cutoff) && cutoff > 0) {
      out[String(t)] = cutoff;
    }
  }
  return out;
}

/**
 * Mint a credential. Call ONLY after the caller's staff session has been
 * verified, and pass that session's venue. Throws when the input is not a
 * credential this module would accept back, or when no secret is configured.
 */
export function signDeviceCredential({
  kind,
  venue_id,
  table_number = null,
  device_id = null,
  version = 0,
  issued_at = Date.now(),
  pairing_id = null,
}) {
  if (!DEVICE_KINDS.includes(kind)) throw new Error('[device-credential] unknown kind');
  if (venue_id === undefined || venue_id === null || venue_id === '') throw new Error('[device-credential] venue required');
  const table = normalizeTable(table_number);
  if (Number.isNaN(table)) throw new Error('[device-credential] invalid table');
  if (kind === 'tablet' && table === null) throw new Error('[device-credential] a tablet is bound to a table');
  const cleanDeviceId = typeof device_id === 'string' && TV_DEVICE_ID_RE.test(device_id.trim())
    ? device_id.trim()
    : null;
  if (kind === 'tv' && !cleanDeviceId) throw new Error('[device-credential] a tv credential is bound to a device_id');
  const explicitId = typeof pairing_id === 'string' && PAIRING_ID_RE.test(pairing_id.trim())
    ? pairing_id.trim()
    : null;
  const resolvedPairingId = explicitId || crypto.randomBytes(8).toString('hex');
  const payload = {
    v: TOKEN_VERSION,
    k: kind,
    vn: String(venue_id),
    t: kind === 'tablet' ? table : null,
    r: Number.isInteger(Number(version)) ? Number(version) : 0,
    i: Number(issued_at),
    d: resolvedPairingId,
    ...(kind === 'tv' ? { did: cleanDeviceId } : {}),
  };
  const payloadPart = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${payloadPart}.${sign(payloadPart)}`;
}

/**
 * Mint a short-lived, domain-separated pairing code (default/max 15 minutes).
 * Signed with HMAC-SHA256 over `'pairing-v1:' + payloadB64` and prefixed with
 * `pair1.` so `parseDeviceCredential` strictly rejects it as an API bearer token.
 * Must be redeemed via POST /api/commander/dealer/device-token { action: 'redeem_pairing_code' }.
 */
export function signPairingCode({
  deviceId = null,
  device_id = null,
  venueId,
  venue_id,
  tableNumber,
  table_number,
  version = 0,
  ttlSeconds,
  ttlMs,
  nonce = null,
  now = Date.now(),
  issued_at,
} = {}) {
  const resolvedVenueId = venueId !== undefined ? venueId : venue_id;
  if (resolvedVenueId === undefined || resolvedVenueId === null || String(resolvedVenueId).trim() === '') {
    throw new Error('[device-credential] venue required');
  }
  const table = normalizeTable(tableNumber !== undefined ? tableNumber : table_number);
  if (table === null || Number.isNaN(table)) {
    throw new Error('[device-credential] valid table required');
  }
  const rawDeviceId = deviceId !== undefined && deviceId !== null ? deviceId : device_id;
  const resolvedDeviceId = typeof rawDeviceId === 'string' ? rawDeviceId.trim() : '';
  if (!resolvedDeviceId || resolvedDeviceId.length > 160) {
    throw new Error('[device-credential] device_id required');
  }
  const parsedVersion = Number(version);
  const resolvedVersion = Number.isInteger(parsedVersion) && parsedVersion >= 0 ? parsedVersion : 0;

  let effectiveTtlMs = PAIRING_CODE_TTL_MS;
  if (ttlMs !== undefined && ttlMs !== null) {
    const parsedMs = Number(ttlMs);
    if (!Number.isFinite(parsedMs)) throw new Error('[device-credential] invalid ttlMs');
    effectiveTtlMs = Math.min(parsedMs, PAIRING_CODE_TTL_MS);
  } else if (ttlSeconds !== undefined && ttlSeconds !== null) {
    const parsedSec = Number(ttlSeconds);
    if (!Number.isFinite(parsedSec)) throw new Error('[device-credential] invalid ttlSeconds');
    effectiveTtlMs = Math.min(parsedSec * 1000, PAIRING_CODE_TTL_MS);
  }

  const iat = Number.isFinite(Number(issued_at !== undefined ? issued_at : now))
    ? Number(issued_at !== undefined ? issued_at : now)
    : Date.now();
  const exp = iat + effectiveTtlMs;

  const explicitNonce = typeof nonce === 'string' && PAIRING_ID_RE.test(nonce.trim())
    ? nonce.trim()
    : null;
  const resolvedNonce = explicitNonce || crypto.randomBytes(8).toString('hex');

  const payload = {
    typ: PAIRING_CODE_TYPE,
    purpose: PAIRING_CODE_TYPE,
    venue_id: String(resolvedVenueId),
    table_number: table,
    version: resolvedVersion,
    device_id: resolvedDeviceId,
    iat,
    exp,
    nonce: resolvedNonce,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${PAIRING_CODE_PREFIX}${payloadB64}.${signPairing(payloadB64)}`;
}

/**
 * Verify a short-lived domain-separated pairing code.
 * Returns { ok: true, payload } or { ok: false, code: 'PAIRING_CODE_EXPIRED' | 'INVALID_PAIRING_CODE' }.
 */
export function verifyPairingCode(rawCode, now = Date.now()) {
  if (typeof rawCode !== 'string') return { ok: false, code: 'INVALID_PAIRING_CODE' };
  const trimmed = rawCode.trim();
  if (!trimmed || trimmed.length > MAX_TOKEN_LENGTH || !trimmed.startsWith(PAIRING_CODE_PREFIX)) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  const body = trimmed.slice(PAIRING_CODE_PREFIX.length);
  const parts = body.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  const [payloadB64, sigPart] = parts;

  let expected;
  try {
    expected = signPairing(payloadB64);
  } catch {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  const a = Buffer.from(sigPart, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  if (payload.typ !== PAIRING_CODE_TYPE || payload.purpose !== PAIRING_CODE_TYPE) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  if (typeof payload.venue_id !== 'string' || !payload.venue_id.trim()) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  const table = normalizeTable(payload.table_number);
  if (table === null || Number.isNaN(table)) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  if (!Number.isInteger(payload.version) || payload.version < 0) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  if (!Number.isFinite(payload.iat) || !Number.isFinite(payload.exp)) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  if (payload.exp - payload.iat > PAIRING_CODE_TTL_MS) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  if (payload.iat > now + MAX_CLOCK_SKEW_MS) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  if (typeof payload.nonce !== 'string' || !PAIRING_ID_RE.test(payload.nonce)) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  if (
    typeof payload.device_id !== 'string' ||
    !payload.device_id.trim() ||
    payload.device_id.length > 160
  ) {
    return { ok: false, code: 'INVALID_PAIRING_CODE' };
  }
  if (now > payload.exp) {
    return { ok: false, code: 'PAIRING_CODE_EXPIRED' };
  }

  return {
    ok: true,
    payload: {
      typ: payload.typ,
      purpose: payload.purpose,
      device_id: payload.device_id.trim(),
      venue_id: payload.venue_id.trim(),
      table_number: table,
      version: payload.version,
      iat: payload.iat,
      exp: payload.exp,
      nonce: payload.nonce,
    },
  };
}

/**
 * Check a token's shape, signature and age. Does NOT check revocation (that
 * needs the room's current revocation state; see checkDeviceCredential).
 * Returns { credential } or { error: <code> }.
 */
export function parseDeviceCredential(token, now = Date.now()) {
  if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) return { error: 'MALFORMED' };
  if (token.startsWith(PAIRING_CODE_PREFIX)) return { error: 'MALFORMED' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { error: 'MALFORMED' };
  const [payloadPart, sigPart] = parts;

  let expected;
  try {
    expected = sign(payloadPart);
  } catch {
    // No signing secret configured: nothing can be verified, so nothing is valid.
    return { error: 'UNVERIFIABLE' };
  }
  const a = Buffer.from(sigPart, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { error: 'BAD_SIGNATURE' };

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  } catch {
    return { error: 'MALFORMED' };
  }
  if (!payload || typeof payload !== 'object' || payload.v !== TOKEN_VERSION) return { error: 'MALFORMED' };
  if (payload.typ === PAIRING_CODE_TYPE || payload.purpose === PAIRING_CODE_TYPE) return { error: 'MALFORMED' };
  if (!DEVICE_KINDS.includes(payload.k)) return { error: 'MALFORMED' };
  if (typeof payload.vn !== 'string' || !payload.vn) return { error: 'MALFORMED' };
  if (!Number.isInteger(payload.r) || payload.r < 0) return { error: 'MALFORMED' };
  if (!Number.isFinite(payload.i)) return { error: 'MALFORMED' };
  if (payload.d !== undefined && (typeof payload.d !== 'string' || !PAIRING_ID_RE.test(payload.d))) {
    return { error: 'MALFORMED' };
  }
  const table = normalizeTable(payload.t);
  if (Number.isNaN(table)) return { error: 'MALFORMED' };
  if (payload.k === 'tablet' && table === null) return { error: 'MALFORMED' };
  const tvDeviceId = payload.did !== undefined ? String(payload.did).trim() : null;
  if (payload.k === 'tv' && (!tvDeviceId || !TV_DEVICE_ID_RE.test(tvDeviceId))) return { error: 'MALFORMED' };
  if (payload.did !== undefined && payload.k !== 'tv') return { error: 'MALFORMED' };

  const age = now - payload.i;
  if (age < -MAX_CLOCK_SKEW_MS || age > DEVICE_CREDENTIAL_TTL_MS) return { error: 'EXPIRED' };

  return {
    credential: {
      kind: payload.k,
      venue_id: payload.vn,
      table_number: table,
      ...(payload.k === 'tv' ? { device_id: tvDeviceId } : {}),
      version: payload.r,
      issued_at: payload.i,
      // Legacy tokens without `d` derive a deterministic pairing id from the token hash.
      pairing_id: payload.d || crypto.createHash('sha256').update(token).digest('hex').slice(0, 16),
      expires_at: payload.i + DEVICE_CREDENTIAL_TTL_MS,
    },
  };
}

/** The room's credential version out of a commander_venue_settings row (0 when never raised). */
export function deviceCredentialVersionOf(settingsRow) {
  const raw = settingsRow?.desk_customization?.tc_config?.device_credential_version;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * Extract the full revocation state (room-wide version, per-table cutoffs, and
 * active per-device pairing ID revocations) from a commander_venue_settings row.
 */
export function deviceRevocationStateOf(settingsRow, now = Date.now()) {
  const tc = settingsRow?.desk_customization?.tc_config;
  return {
    version: deviceCredentialVersionOf(settingsRow),
    revoked_table_versions: normalizeRevokedTableVersions(tc?.revoked_table_versions),
    revoked_device_ids: pruneRevokedDeviceIds(tc?.revoked_device_ids, now),
  };
}

/**
 * Evaluate whether a parsed credential is revoked under a room's revocation state.
 * Fails closed when either input is missing.
 * Returns { revoked: boolean, reason: 'version' | 'table' | 'device' | 'unavailable' | null }.
 */
export function isDeviceCredentialRevoked(credential, revocationState, now = Date.now()) {
  if (!credential || typeof credential !== 'object' || !revocationState || typeof revocationState !== 'object') {
    return { revoked: true, reason: 'unavailable' };
  }
  if (!Number.isInteger(revocationState.version) || revocationState.version < 0) {
    return { revoked: true, reason: 'unavailable' };
  }
  if (credential.version !== revocationState.version) {
    return { revoked: true, reason: 'version' };
  }
  if (credential.table_number !== null && credential.table_number !== undefined) {
    const tableCutoff = Number(revocationState.revoked_table_versions?.[String(credential.table_number)]);
    if (Number.isFinite(tableCutoff) && tableCutoff > 0 && Number(credential.issued_at) <= tableCutoff) {
      return { revoked: true, reason: 'table' };
    }
  }
  const revokedDevices = revocationState.revoked_device_ids;
  if (revokedDevices && typeof revokedDevices === 'object') {
    const pid = credential.pairing_id;
    const fullHeartbeatId = credential.table_number !== null && credential.table_number !== undefined
      ? `paired-${credential.venue_id}-table-${credential.table_number}-v${credential.version}-${pid}-${credential.issued_at}`
      : null;
    const tvDid = credential.kind === 'tv' && credential.device_id ? credential.device_id : null;
    // Reusable TV device_id keys (e.g. `tv-lobby-1` or `/tv` kiosk tokens where
    // pairing_id === device_id) act as an issued_at cutoff so deleting a TV
    // revokes every credential issued up to deletion without permanently
    // locking out a brand-new re-pairing of the same device_id for 180 days.
    const isReusableTvPid = Boolean(
      pid && (
        (credential.kind === 'kiosk' && pid.startsWith('tv-'))
        || (tvDid && pid === tvDid)
      )
    );
    const ownRevoked = (k) => (k && Object.prototype.hasOwnProperty.call(revokedDevices, k) ? revokedDevices[k] : null);
    const sessionRevoked = (!isReusableTvPid && ownRevoked(pid))
      || ownRevoked(fullHeartbeatId)
      || null;
    if (sessionRevoked) {
      const revokedTs = typeof sessionRevoked === 'number' ? sessionRevoked : Date.parse(String(sessionRevoked));
      if (!Number.isFinite(revokedTs) || now - revokedTs <= DEVICE_CREDENTIAL_TTL_MS) {
        return { revoked: true, reason: 'device' };
      }
    }
    const reusableRevoked = ownRevoked(tvDid)
      || (isReusableTvPid && ownRevoked(pid))
      || null;
    if (reusableRevoked) {
      const revokedTs = typeof reusableRevoked === 'number' ? reusableRevoked : Date.parse(String(reusableRevoked));
      const issuedAtMs = Number(credential.issued_at);
      if (
        !Number.isFinite(revokedTs)
        || (now - revokedTs <= DEVICE_CREDENTIAL_TTL_MS && (!Number.isFinite(issuedAtMs) || issuedAtMs <= revokedTs))
      ) {
        return { revoked: true, reason: 'device' };
      }
    }
  }
  return { revoked: false, reason: null };
}

/**
 * Read a room's full device revocation state (100% live; never cached so
 * optimistic CAS callers always see fresh `row.updated_at`).
 * Returns { version, revoked_table_versions, revoked_device_ids, row } or { error }.
 * An unreadable settings row fails closed (never treated as "not revoked").
 */
export async function readDeviceRevocationState(supabase, venueId, now = Date.now()) {
  if (venueId === undefined || venueId === null || venueId === '') return { error: new Error('venue required') };
  try {
    const { data, error } = await supabase
      .from('commander_venue_settings')
      .select('venue_id, desk_customization, updated_at')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) return { error };
    return { ...deviceRevocationStateOf(data, now), row: data || null };
  } catch (error) {
    return { error };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Bounded 15s single-flight device revocation cache (Wave 4)
// ─────────────────────────────────────────────────────────────────────────────
// Keyed by (supabaseClientIdentity, venueId) via WeakMap on `supabase.from` /
// `supabase` so mock clients in unit tests never leak state across tests and
// no strong reference to any Supabase client or `desk_customization` JSONB row
// is ever retained in memory.
const _revocationClientIds = new WeakMap();
let _nextRevocationClientId = 1;
const _deviceRevocationCache = new Map();
const _deviceRevocationInFlight = new Map();
const _venueInvalidationSeq = new Map();
let _revocationSeq = 0;
let _revocationClearSeq = 0;
const MAX_VENUE_SEQ_TRACKED = 2048;

function normalizeVenueKey(venueId) {
  if (venueId === undefined || venueId === null) return '';
  return String(venueId).trim();
}

function resolveSupabaseClientId(supabase) {
  const token =
    supabase && (typeof supabase.from === 'function' || (supabase.from && typeof supabase.from === 'object'))
      ? supabase.from
      : supabase;
  if (!token || (typeof token !== 'object' && typeof token !== 'function')) {
    return 0;
  }
  let id = _revocationClientIds.get(token);
  if (!id) {
    id = _nextRevocationClientId;
    _nextRevocationClientId += 1;
    _revocationClientIds.set(token, id);
  }
  return id;
}

function cloneRevocationSnapshot(state) {
  return {
    version: state.version,
    revoked_table_versions: { ...(state.revoked_table_versions || {}) },
    revoked_device_ids: { ...(state.revoked_device_ids || {}) },
  };
}

function readRevocationCacheEntry(cacheKey, now) {
  const entry = _deviceRevocationCache.get(cacheKey);
  if (!entry) return null;
  if (now >= entry.expiresAt || now < entry.storedAt) {
    _deviceRevocationCache.delete(cacheKey);
    return null;
  }
  _deviceRevocationCache.delete(cacheKey);
  _deviceRevocationCache.set(cacheKey, entry);
  return cloneRevocationSnapshot(entry.snapshot);
}

function writeRevocationCacheEntry(cacheKey, normVenueId, snapshot, now) {
  if (_deviceRevocationCache.has(cacheKey)) {
    _deviceRevocationCache.delete(cacheKey);
  }
  if (_deviceRevocationCache.size >= DEVICE_REVOCATION_CACHE_MAX_ENTRIES) {
    for (const [k, existing] of _deviceRevocationCache) {
      if (now >= existing.expiresAt) _deviceRevocationCache.delete(k);
      if (_deviceRevocationCache.size < DEVICE_REVOCATION_CACHE_MAX_ENTRIES) break;
    }
  }
  while (_deviceRevocationCache.size >= DEVICE_REVOCATION_CACHE_MAX_ENTRIES) {
    const oldestKey = _deviceRevocationCache.keys().next().value;
    if (oldestKey === undefined) break;
    _deviceRevocationCache.delete(oldestKey);
  }
  _deviceRevocationCache.set(cacheKey, {
    venueId: normVenueId,
    snapshot: cloneRevocationSnapshot(snapshot),
    storedAt: now,
    expiresAt: now + DEVICE_REVOCATION_CACHE_TTL_MS,
  });
}

/**
 * Immediately evict cached device revocation state for `venueId` across all
 * Supabase client singletons (or clear all venues when `venueId` is omitted),
 * and detach any in-flight reads so pre-mutation snapshots can never repopulate
 * stale state.
 */
export function invalidateDeviceRevocationCache(venueId) {
  const normVenueId = normalizeVenueKey(venueId);
  if (!normVenueId) {
    _deviceRevocationCache.clear();
    for (const entry of _deviceRevocationInFlight.values()) {
      entry.invalidated = true;
    }
    _deviceRevocationInFlight.clear();
    _venueInvalidationSeq.clear();
    _revocationClearSeq += 1;
    _revocationSeq += 1;
    return;
  }

  _revocationSeq += 1;
  if (_venueInvalidationSeq.size >= MAX_VENUE_SEQ_TRACKED && !_venueInvalidationSeq.has(normVenueId)) {
    _venueInvalidationSeq.clear();
    _revocationClearSeq += 1;
  }
  _venueInvalidationSeq.set(normVenueId, _revocationSeq);

  for (const [key, entry] of _deviceRevocationCache) {
    if (entry.venueId === normVenueId) {
      _deviceRevocationCache.delete(key);
    }
  }
  for (const [key, entry] of _deviceRevocationInFlight) {
    if (entry.venueId === normVenueId) {
      entry.invalidated = true;
      _deviceRevocationInFlight.delete(key);
    }
  }
}

/** Test seam: unconditionally clear device revocation cache and in-flight state. */
export function clearDeviceRevocationCacheForTests() {
  invalidateDeviceRevocationCache();
}

/**
 * Single-flight coalesced + bounded 15s cached revocation snapshot for hot-path
 * floor device credential verification (`checkDeviceCredential`).
 * Stores ONLY `{ version, revoked_table_versions, revoked_device_ids }` — never
 * `row` or `desk_customization` — and never caches errors.
 */
export async function readDeviceRevocationStateCached(supabase, venueId, now = Date.now()) {
  const normVenueId = normalizeVenueKey(venueId);
  if (!normVenueId) return { error: new Error('venue required') };
  if (!supabase || typeof supabase.from !== 'function') {
    return readDeviceRevocationState(supabase, venueId, now);
  }

  const clientId = resolveSupabaseClientId(supabase);
  const cacheKey = `${clientId}:${normVenueId}`;
  const cached = readRevocationCacheEntry(cacheKey, now);
  if (cached) return cached;

  const existing = _deviceRevocationInFlight.get(cacheKey);
  if (existing && !existing.invalidated) {
    const shared = await existing.promise;
    return shared.error ? shared : cloneRevocationSnapshot(shared);
  }

  const startClearSeq = _revocationClearSeq;
  const startVenueSeq = _venueInvalidationSeq.get(normVenueId) || 0;
  const inFlightEntry = {
    venueId: normVenueId,
    invalidated: false,
    promise: null,
  };

  inFlightEntry.promise = (async () => {
    try {
      const live = await readDeviceRevocationState(supabase, venueId, now);
      if (live.error) return { error: live.error };
      const compact = cloneRevocationSnapshot(live);
      if (
        !inFlightEntry.invalidated &&
        _deviceRevocationInFlight.get(cacheKey) === inFlightEntry &&
        _revocationClearSeq === startClearSeq &&
        (_venueInvalidationSeq.get(normVenueId) || 0) === startVenueSeq
      ) {
        writeRevocationCacheEntry(cacheKey, normVenueId, compact, now);
      }
      return compact;
    } finally {
      if (_deviceRevocationInFlight.get(cacheKey) === inFlightEntry) {
        _deviceRevocationInFlight.delete(cacheKey);
      }
    }
  })();

  _deviceRevocationInFlight.set(cacheKey, inFlightEntry);
  const outcome = await inFlightEntry.promise;
  return outcome.error ? outcome : cloneRevocationSnapshot(outcome);
}

/**
 * Read a room's current credential version (and revocation state).
 * Returns { version, revoked_table_versions, revoked_device_ids, row } or { error }.
 */
export async function readDeviceCredentialVersion(supabase, venueId) {
  return readDeviceRevocationState(supabase, venueId);
}

/**
 * Raise a room's credential version by one, refusing every credential issued
 * before. Read, patch the one key onto the version read, then read back: the
 * value is reported as raised only when the store shows it.
 * Returns { version } or { error }.
 */
export async function raiseDeviceCredentialVersion(supabase, venueId) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await readDeviceCredentialVersion(supabase, venueId);
    if (current.error) return { error: current.error };
    const next = current.version + 1;
    // 2026-12-10 (lane CMD-RPC): only this key, under the row lock, and only
    // onto the version read (the new number is the old one plus one). An
    // unrelated save of desk_customization can no longer lower it again, and
    // a save that landed in between is retried from a fresh read.
    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: current.row,
      path: ['tc_config', 'device_credential_version'],
      value: next,
    });
    if (saved.conflict) continue;
    if (saved.error) return { error: saved.error };
    invalidateDeviceRevocationCache(venueId);
    const after = await readDeviceCredentialVersion(supabase, venueId);
    if (after.error) return { error: after.error };
    if (after.version >= next) {
      invalidateDeviceRevocationCache(venueId);
      return { version: after.version };
    }
  }
  return { error: new Error('device credential version did not persist') };
}

/**
 * Revoke every existing tablet credential bound to ONE table without bumping
 * the room-wide `device_credential_version` or disconnecting other tables.
 * Stores a monotonic issued_at cutoff in `tc_config.revoked_table_versions`.
 * Returns { table_number, revoked_before_ms, version, row } or { error }.
 */
export async function revokeTableDeviceCredentials(supabase, venueId, tableNumber, { now = Date.now(), updatedBy = null } = {}) {
  const table = normalizeTable(tableNumber);
  if (table === null || Number.isNaN(table)) return { error: new Error('valid table number required') };
  const tableKey = String(table);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await readDeviceRevocationState(supabase, venueId, now);
    if (current.error) return { error: current.error };
    const prevCutoff = Number(current.revoked_table_versions[tableKey]) || 0;
    const cutoff = prevCutoff >= now ? prevCutoff + 1 : now;
    const nextMap = { ...current.revoked_table_versions, [tableKey]: cutoff };
    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: current.row,
      path: ['tc_config', 'revoked_table_versions'],
      value: nextMap,
      updatedBy,
    });
    if (saved.conflict) continue;
    if (saved.error) return { error: saved.error };
    invalidateDeviceRevocationCache(venueId);
    const after = await readDeviceRevocationState(supabase, venueId, now);
    if (after.error) return { error: after.error };
    if (Number(after.revoked_table_versions[tableKey]) >= cutoff) {
      invalidateDeviceRevocationCache(venueId);
      return {
        table_number: table,
        revoked_before_ms: after.revoked_table_versions[tableKey],
        version: after.version,
        row: after.row,
      };
    }
  }
  return { error: new Error('table device revocation did not persist') };
}

/**
 * Revoke ONE specific tablet pairing ID without affecting other tablets at the
 * same table or other tables in the room. Prunes expired (>180d) entries on
 * write so `tc_config.revoked_device_ids` stays bounded.
 * Returns { device_id, revoked_at, version, row } or { error }.
 */
export async function revokeSingleDeviceCredential(supabase, venueId, rawDeviceId, { now = Date.now(), updatedBy = null } = {}) {
  const pairingId = extractPairingId(rawDeviceId);
  if (!pairingId) return { error: new Error('valid device_id required') };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await readDeviceRevocationState(supabase, venueId, now);
    if (current.error) return { error: current.error };
    const revokedAt = new Date(now).toISOString();
    const nextMap = pruneRevokedDeviceIds({ ...current.revoked_device_ids, [pairingId]: revokedAt }, now);
    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: current.row,
      path: ['tc_config', 'revoked_device_ids'],
      value: nextMap,
      updatedBy,
    });
    if (saved.conflict) continue;
    if (saved.error) return { error: saved.error };
    invalidateDeviceRevocationCache(venueId);
    const after = await readDeviceRevocationState(supabase, venueId, now);
    if (after.error) return { error: after.error };
    if (after.revoked_device_ids[pairingId]) {
      invalidateDeviceRevocationCache(venueId);
      return {
        device_id: pairingId,
        revoked_at: after.revoked_device_ids[pairingId],
        version: after.version,
        row: after.row,
      };
    }
  }
  return { error: new Error('single device revocation did not persist') };
}

const DEVICE_ERRORS = {
  invalid: { status: 401, code: 'DEVICE_CREDENTIAL_INVALID', message: 'This Device Is No Longer Paired - A Staff Member Must Pair It Again' },
  revoked: { status: 401, code: 'DEVICE_CREDENTIAL_REVOKED', message: 'This Device Was Unpaired By The Room - A Staff Member Must Pair It Again' },
  unavailable: { status: 503, code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify This Device - Try Again' },
};

/**
 * Fully verify a presented token, room-wide + per-table + per-device revocation
 * included. `revocationState` (or `knownVersion` when no supabase client is
 * passed) lets a route that already read settings skip an extra DB read.
 * Pass `{ live: true }` right before minting/renewing a long-lived credential
 * so cross-instance revocations committed mid-request are always observed.
 * Returns { device } or { error: { status, code, message } }.
 */
export async function checkDeviceCredential(
  token,
  supabaseOrGetter,
  { knownVersion, revocationState, now = Date.now(), live = false } = {}
) {
  const parsed = parseDeviceCredential(token, now);
  if (parsed.error) return { error: DEVICE_ERRORS.invalid };
  const credential = parsed.credential;

  let state = revocationState && typeof revocationState === 'object' ? revocationState : null;
  if (!state) {
    if (Number.isInteger(knownVersion) && !supabaseOrGetter) {
      state = { version: knownVersion, revoked_table_versions: {}, revoked_device_ids: {} };
    } else {
      let supabase = supabaseOrGetter;
      if (typeof supabaseOrGetter === 'function') {
        try {
          supabase = supabaseOrGetter();
        } catch (err) {
          console.warn('[device-credential] supabase client unavailable:', err?.message || err);
          return { error: DEVICE_ERRORS.unavailable };
        }
      }
      const read = live
        ? await readDeviceRevocationState(supabase, credential.venue_id, now)
        : await readDeviceRevocationStateCached(supabase, credential.venue_id, now);
      if (read.error) {
        console.warn('[device-credential] revocation read failed:', read.error?.message || read.error);
        return { error: DEVICE_ERRORS.unavailable };
      }
      state = read;
    }
  }
  const verdict = isDeviceCredentialRevoked(credential, state, now);
  if (verdict.revoked) {
    return {
      error: DEVICE_ERRORS.revoked,
      revoked: true,
      revokeReason: verdict.reason || 'revoked',
    };
  }
  return { device: credential };
}

/** Alias of checkDeviceCredential for callers using verifyDeviceCredential naming. */
export const verifyDeviceCredential = checkDeviceCredential;

// Only called after the heartbeat matched and updated the existing registered TV.
// Revalidate the original token against current revocation state at issuance.
export async function renewTvHeartbeatCredential(req, caller, deviceId, supabase, now = Date.now()) {
  if (caller?.kind !== 'device') return null;
  const device = caller.device;
  const bound = device?.kind === 'tv' ? device.device_id
    : device?.kind === 'kiosk' && device.pairing_id?.startsWith('tv-') ? device.pairing_id : null;
  if (bound !== deviceId || device.table_number !== null || device.expires_at - now > DEVICE_CREDENTIAL_RENEWAL_WINDOW_MS) return null;
  const checked = await checkDeviceCredential(headerValue(req, DEVICE_CREDENTIAL_HEADER), supabase, { now, live: true });
  if (checked.error) return null;
  const verified = checked.device;
  const token = signDeviceCredential({ ...verified, issued_at: now });
  return { token, device_id: deviceId, venue_id: verified.venue_id, expires_at: new Date(now + DEVICE_CREDENTIAL_TTL_MS).toISOString() };
}

function headerValue(req, name) {
  const headers = req?.headers;
  if (!headers || typeof headers !== 'object') return '';
  let raw = headers[name];
  if (raw === undefined) {
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) {
        raw = v;
        break;
      }
    }
  }
  if (Array.isArray(raw)) return typeof raw[0] === 'string' ? raw[0].trim() : '';
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Who is calling a floor route: a signed-in staff member, a paired device, or
 * nobody. A verified staff session wins; if a stale/expired staff session is
 * paired with a valid device credential, the valid device credential wins
 * rather than failing 401 on the stale staff header.
 *
 * Returns exactly one of:
 *   { kind: 'staff',  staff,  venue_id }
 *   { kind: 'device', device, venue_id }
 *   { kind: 'none',   staffError? }        nothing usable was presented
 *   { kind: 'error',  error, revoked? }    a device credential was presented and refused
 *
 * A presented-but-refused device credential is an error, not "none": the
 * device must learn it is no longer paired rather than be served as a stranger.
 */
export async function resolveFloorCaller(req, supabaseOrGetter, { live = false } = {}) {
  let staffError = null;
  const staffHeader = headerValue(req, 'x-staff-session');
  if (staffHeader) {
    let result;
    try {
      const normalizedReq = req?.headers?.['x-staff-session'] !== undefined
        ? req
        : { ...req, headers: { ...(req?.headers || {}), 'x-staff-session': staffHeader } };
      result = await verifyStaffSession(normalizedReq);
    } catch (e) {
      result = { error: { status: 401, code: 'INVALID_SESSION', message: 'Invalid Session Format' } };
      console.warn('[device-credential] staff session check failed:', e?.message || e);
    }
    if (result && result.staff && !result.error) {
      return { kind: 'staff', staff: result.staff, venue_id: result.staff.venue_id };
    }
    staffError = (result && result.error) || { status: 401, code: 'INVALID_SESSION', message: 'Invalid Session Format' };
  }

  const token = headerValue(req, DEVICE_CREDENTIAL_HEADER);
  if (token) {
    const checked = await checkDeviceCredential(token, supabaseOrGetter, { live });
    if (checked.error) {
      const isRevoked = Boolean(checked.revoked || checked.error.code === 'DEVICE_CREDENTIAL_REVOKED');
      return {
        kind: 'error',
        error: checked.error,
        ...(isRevoked ? { revoked: true, revokeReason: checked.revokeReason || 'revoked' } : {}),
      };
    }
    return { kind: 'device', device: checked.device, venue_id: checked.device.venue_id };
  }

  return staffError ? { kind: 'none', staffError } : { kind: 'none' };
}

/**
 * Guard for read-only GET routes consumed by both staff consoles and paired
 * room TV displays.
 *
 * Accepts either a Supabase client or a lazy getter `() => getSupabase()` so
 * unauthenticated / forged requests reject with 401 before touching or
 * requiring SUPABASE_SERVICE_ROLE_KEY.
 *
 * - If no `x-device-credential` header is sent, delegates directly to
 *   `guardStaff(req, res)` so existing staff/anonymous auth behavior and error
 *   shapes stay byte-for-byte identical.
 * - If `x-device-credential` IS sent (and no valid `x-staff-session` is
 *   present), verifies the credential against the venue's revocation state and
 *   requires `device.kind` to be in `allowKinds` (default `['tv']`).
 *
 * Returns a caller object carrying `venue_id` (safe for `denyCrossVenue`),
 * `role`, and `isTvDevice: true` for TV callers, or `null` after sending 401/403.
 */
export async function guardStaffOrTvRead(req, res, supabaseOrGetter, { allowKinds = ['tv', 'kiosk'] } = {}) {
  const token = headerValue(req, DEVICE_CREDENTIAL_HEADER);
  if (!token) {
    const staff = await guardStaff(req, res);
    if (!staff) return null;
    return staff;
  }

  if (headerValue(req, 'x-staff-session') || headerValue(req, 'authorization')) {
    const caller = await resolveFloorCaller(req, supabaseOrGetter);
    if (caller.kind === 'staff') return caller.staff;
    if (caller.kind === 'error') {
      res.status(caller.error.status).json({ success: false, error: caller.error });
      return null;
    }
    if (caller.kind === 'device') {
      if (!allowKinds.includes(caller.device.kind)) {
        res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'A Paired TV Display Credential Is Required' },
        });
        return null;
      }
      return {
        id: `tv:${caller.device.device_id || caller.device.pairing_id}`,
        venue_id: caller.device.venue_id,
        role: 'tv_display',
        isTvDevice: true,
        device: caller.device,
      };
    }
  }

  const checked = await checkDeviceCredential(token, supabaseOrGetter);
  if (checked.error) {
    res.status(checked.error.status).json({ success: false, error: checked.error });
    return null;
  }
  if (!allowKinds.includes(checked.device.kind)) {
    res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'A Paired TV Display Credential Is Required' },
    });
    return null;
  }
  return {
    id: `tv:${checked.device.device_id || checked.device.pairing_id}`,
    venue_id: checked.device.venue_id,
    role: 'tv_display',
    isTvDevice: true,
    device: checked.device,
  };
}

/**
 * Privacy-safe display name: "First L." from a stored full name, a single
 * name as is, "Player" when there is none. The same rule the TV feed
 * (displays/[deviceId]/content.js) and the public waitlist already apply.
 */
export function shortDisplayName(name, fallback = 'Player') {
  if (!name || typeof name !== 'string' || !name.trim()) return fallback;
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
}

const deviceCredential = {
  DEVICE_CREDENTIAL_HEADER,
  DEVICE_CREDENTIAL_TTL_MS,
  DEVICE_REVOCATION_CACHE_TTL_MS,
  DEVICE_REVOCATION_CACHE_MAX_ENTRIES,
  DEVICE_KINDS,
  PAIRING_CODE_TTL_SECONDS,
  PAIRING_CODE_TTL_MS,
  PAIRING_CODE_PREFIX,
  extractPairingId,
  parseHeartbeatDeviceId,
  pruneRevokedDeviceIds,
  signDeviceCredential,
  signPairingCode,
  verifyPairingCode,
  parseDeviceCredential,
  checkDeviceCredential,
  verifyDeviceCredential,
  deviceCredentialVersionOf,
  deviceRevocationStateOf,
  isDeviceCredentialRevoked,
  readDeviceRevocationState,
  readDeviceRevocationStateCached,
  invalidateDeviceRevocationCache,
  clearDeviceRevocationCacheForTests,
  readDeviceCredentialVersion,
  raiseDeviceCredentialVersion,
  revokeTableDeviceCredentials,
  revokeSingleDeviceCredential,
  resolveFloorCaller,
  guardStaffOrTvRead,
  shortDisplayName,
};
export default deviceCredential;
