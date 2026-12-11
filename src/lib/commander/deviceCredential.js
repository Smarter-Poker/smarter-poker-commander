/**
 * Floor device credential (2026-12-08).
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
 *   - minted only by POST /api/dealer/device-token, which requires a verified
 *     staff session and takes the room from that session, never the request;
 *   - bound to one room, and for a table tablet to one table number;
 *   - signed with a key derived from the one staff-session secret
 *     (auth.js deriveSessionSubkey), so there is no second secret to store;
 *   - revocable by the room: every token carries the room's credential
 *     version at issue, kept in
 *     commander_venue_settings.desk_customization.tc_config.device_credential_version
 *     (the same store as the device registry). A manager raising the version
 *     (DELETE /api/dealer/device-token) refuses every older token at once;
 *   - expires 180 days after issue.
 *
 * FAIL CLOSED
 * A token that cannot be parsed, verified or version-checked is never treated
 * as valid, and a version read that errors is "could not tell", which refuses.
 */
import crypto from 'crypto';
import { deriveSessionSubkey, verifyStaffSession } from './auth';
import { patchDeskKeyIfUnchanged } from './deskCustomizationWrite';

export const DEVICE_CREDENTIAL_HEADER = 'x-device-credential';
export const DEVICE_CREDENTIAL_TTL_MS = 180 * 24 * 60 * 60 * 1000;
export const DEVICE_KINDS = Object.freeze(['tablet', 'kiosk']);

const TOKEN_VERSION = 1;
const SUBKEY_LABEL = 'floor-device-credential-v1';
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_TOKEN_LENGTH = 600;

function sign(payloadPart) {
  return crypto.createHmac('sha256', deriveSessionSubkey(SUBKEY_LABEL))
    .update(payloadPart)
    .digest('base64url');
}

function normalizeTable(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 9999 ? n : NaN;
}

/**
 * Mint a credential. Call ONLY after the caller's staff session has been
 * verified, and pass that session's venue. Throws when the input is not a
 * credential this module would accept back, or when no secret is configured.
 */
export function signDeviceCredential({ kind, venue_id, table_number = null, version = 0, issued_at = Date.now() }) {
  if (!DEVICE_KINDS.includes(kind)) throw new Error('[device-credential] unknown kind');
  if (venue_id === undefined || venue_id === null || venue_id === '') throw new Error('[device-credential] venue required');
  const table = normalizeTable(table_number);
  if (Number.isNaN(table)) throw new Error('[device-credential] invalid table');
  if (kind === 'tablet' && table === null) throw new Error('[device-credential] a tablet is bound to a table');
  const payload = {
    v: TOKEN_VERSION,
    k: kind,
    vn: String(venue_id),
    t: kind === 'tablet' ? table : null,
    r: Number.isInteger(Number(version)) ? Number(version) : 0,
    i: Number(issued_at),
    ...(kind === 'tablet' ? { d: crypto.randomBytes(8).toString('hex') } : {}),
  };
  const payloadPart = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${payloadPart}.${sign(payloadPart)}`;
}

/**
 * Check a token's shape, signature and age. Does NOT check revocation (that
 * needs the room's current version; see checkDeviceCredential).
 * Returns { credential } or { error: <code> }.
 */
export function parseDeviceCredential(token, now = Date.now()) {
  if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) return { error: 'MALFORMED' };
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
  if (!DEVICE_KINDS.includes(payload.k)) return { error: 'MALFORMED' };
  if (typeof payload.vn !== 'string' || !payload.vn) return { error: 'MALFORMED' };
  if (!Number.isInteger(payload.r) || payload.r < 0) return { error: 'MALFORMED' };
  if (!Number.isFinite(payload.i)) return { error: 'MALFORMED' };
  const table = normalizeTable(payload.t);
  if (Number.isNaN(table)) return { error: 'MALFORMED' };
  if (payload.k === 'tablet' && table === null) return { error: 'MALFORMED' };

  const age = now - payload.i;
  if (age < -MAX_CLOCK_SKEW_MS || age > DEVICE_CREDENTIAL_TTL_MS) return { error: 'EXPIRED' };

  return {
    credential: {
      kind: payload.k,
      venue_id: payload.vn,
      table_number: table,
      version: payload.r,
      issued_at: payload.i,
      // Older signed credentials acquire the same display identity on every poll.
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
 * Read a room's current credential version.
 * Returns { version } or { error } - an unreadable version is never "0".
 */
export async function readDeviceCredentialVersion(supabase, venueId) {
  if (venueId === undefined || venueId === null || venueId === '') return { error: new Error('venue required') };
  try {
    const { data, error } = await supabase
      .from('commander_venue_settings')
      .select('venue_id, desk_customization, updated_at')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) return { error };
    return { version: deviceCredentialVersionOf(data), row: data || null };
  } catch (error) {
    return { error };
  }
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
    const after = await readDeviceCredentialVersion(supabase, venueId);
    if (after.error) return { error: after.error };
    if (after.version >= next) return { version: after.version };
  }
  return { error: new Error('device credential version did not persist') };
}

const DEVICE_ERRORS = {
  invalid: { status: 401, code: 'DEVICE_CREDENTIAL_INVALID', message: 'This Device Is No Longer Paired - A Staff Member Must Pair It Again' },
  revoked: { status: 401, code: 'DEVICE_CREDENTIAL_REVOKED', message: 'This Device Was Unpaired By The Room - A Staff Member Must Pair It Again' },
  unavailable: { status: 503, code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify This Device - Try Again' },
};

/**
 * Fully verify a presented token, revocation included.
 * `knownVersion` lets a route that already read the room's settings skip the
 * extra read. Returns { device } or { error: { status, code, message } }.
 */
export async function checkDeviceCredential(token, supabase, { knownVersion } = {}) {
  const parsed = parseDeviceCredential(token);
  if (parsed.error) return { error: DEVICE_ERRORS.invalid };
  const credential = parsed.credential;

  let version = knownVersion;
  if (!Number.isInteger(version)) {
    const read = await readDeviceCredentialVersion(supabase, credential.venue_id);
    if (read.error) {
      console.warn('[device-credential] version read failed:', read.error?.message || read.error);
      return { error: DEVICE_ERRORS.unavailable };
    }
    version = read.version;
  }
  if (credential.version !== version) return { error: DEVICE_ERRORS.revoked };
  return { device: credential };
}

function headerValue(req, name) {
  const raw = req?.headers?.[name];
  if (Array.isArray(raw)) return raw[0] || '';
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Who is calling a floor route: a signed-in staff member, a paired device, or
 * nobody. A verified staff session wins; otherwise a presented device
 * credential must be valid.
 *
 * Returns exactly one of:
 *   { kind: 'staff',  staff,  venue_id }
 *   { kind: 'device', device, venue_id }
 *   { kind: 'none',   staffError? }        nothing usable was presented
 *   { kind: 'error',  error }              a device credential was presented and refused
 *
 * A presented-but-refused device credential is an error, not "none": the
 * device must learn it is no longer paired rather than be served as a stranger.
 */
export async function resolveFloorCaller(req, supabase) {
  let staffError = null;
  if (headerValue(req, 'x-staff-session')) {
    let result;
    try {
      result = await verifyStaffSession(req);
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
    const checked = await checkDeviceCredential(token, supabase);
    if (checked.error) return { kind: 'error', error: checked.error };
    return { kind: 'device', device: checked.device, venue_id: checked.device.venue_id };
  }

  return staffError ? { kind: 'none', staffError } : { kind: 'none' };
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
  DEVICE_KINDS,
  signDeviceCredential,
  parseDeviceCredential,
  checkDeviceCredential,
  readDeviceCredentialVersion,
  raiseDeviceCredentialVersion,
  deviceCredentialVersionOf,
  resolveFloorCaller,
  shortDisplayName,
};
export default deviceCredential;
