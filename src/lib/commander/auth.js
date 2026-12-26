/**
 * Commander auth - local implementation (2026-07-25 security audit).
 *
 * History:
 *  - 2026-05-12: getUser/guardUser overridden locally to accept Bearer tokens
 *    (smarter.poker -> commander.smarter.poker rewrites carry localStorage
 *    sessions as Authorization headers, not cookies).
 *  - 2026-07-25: the remaining guards are now ALSO implemented locally, fixing
 *    two P0s found in the Club Commander audit:
 *      1. verifyStaffSession trusted the raw client-supplied x-staff-session
 *         JSON with no signature - any caller could forge a staff/owner
 *         identity. Sessions are now HMAC-signed server-side (see
 *         sessionSecret() below) and verified on every request.
 *      2. Staff lookups matched only linked_user_id while registration wrote
 *         user_id, locking newly registered owners/staff out. All lookups now
 *         match either column.
 *  - 2026-09-01: the signing secret was decoupled from SUPABASE_JWT_SECRET.
 *    See the comment block on sessionSecret().
 *
 * Signed session shape (issued by /api/staff/verify-pin and
 * /api/check-subscription, stored client-side as `commander_staff`):
 *   { id?, user_id?, venue_id, role, session_ts, sig }
 * sig = HMAC-SHA256(`${id}|${user_id}|${venue_id}|${role}|${session_ts}`).
 */
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import { OVERRIDE_TTL_MS } from '@smarter-poker/commander-shared/lib/commander/staffOverride';
import { requireServiceRoleKey } from './serviceRoleKey';
import { trustedClientAddress } from '../trustedClientAddress';

// Constants + pure helpers come from the shared package's client-safe module.
export {
  COMP_ROLES,
  DEFAULT_PERMISSIONS,
  SENSITIVE_ROUTES,
  isSensitiveRoute,
  ROLE_ROUTE_ACCESS,
  canRoleAccessRoute,
  getEffectivePermissions,
} from '@smarter-poker/commander-shared/lib/commander/roleAccess';

let _admin;
function getAdminClient() {
  if (!_admin) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = requireServiceRoleKey('commander-auth');
    _admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _admin;
}

// ─────────────────────────────────────────────────────────────────────────────
// PIN verification (bcrypt-hashed - local override)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Verify a staff PIN for a venue and return the staff row (or null).
 *
 * 2026-08-07: this was re-exported from the shared package, where it compared
 * `commander_staff.pin_code` with a PLAINTEXT equality filter. PINs are now
 * bcrypt-hashed into `pin_hash` (with a BEFORE INSERT/UPDATE trigger keeping
 * future writes hashed). fn_verify_staff_pin checks the hash and falls back to
 * the legacy plaintext column for any row not yet hashed, so a staff member can
 * never be locked out mid-migration.
 */
export async function verifyPin(venueId, pinCode) {
  if (venueId === undefined || venueId === null || !pinCode) return null;

  const { data: staffId, error: rpcError } = await getAdminClient()
    .rpc('fn_verify_staff_pin', { p_venue_id: String(venueId), p_pin: String(pinCode) });

  if (rpcError) {
    console.warn('[commander-auth] fn_verify_staff_pin failed:', rpcError.message || rpcError);
    return null;
  }
  if (!staffId) return null;

  const { data: staff, error } = await getAdminClient()
    .from('commander_staff')
    .select(`
      *,
      profiles (
        id,
        display_name,
        avatar_url
      )
    `)
    .eq('id', staffId)
    .maybeSingle();

  if (error || !staff) return null;
  return staff;
}

// ─────────────────────────────────────────────────────────────────────────────
// Staff-session signing
// ─────────────────────────────────────────────────────────────────────────────

const PIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;      // PIN terminals: 12h
// Owner logins: 24h (was 7d until 2026-09-04). Re-minting is silent now
// (commanderFetch self-heal + /api/staff-session/renew), so a long TTL buys
// nothing for the user and a leaked token is worth a day instead of a week.
const OWNER_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
// A session past its TTL may still be RENEWED (re-signed with a fresh
// session_ts) for this long after issuance, provided the caller presents a
// valid Supabase JWT for the same user. Beyond it the subscription must be
// re-checked in the database (check-subscription). Bounds how long a
// cancelled subscription can keep renewing: <= 48h.
const OWNER_SESSION_RENEW_WINDOW_MS = 48 * 60 * 60 * 1000;
export const STAFF_SESSION_TTLS = Object.freeze({
  PIN_SESSION_TTL_MS,
  OWNER_SESSION_TTL_MS,
  OWNER_SESSION_RENEW_WINDOW_MS,
});

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * STAFF-SESSION SIGNING SECRET - read this before touching any of these vars.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHAT THIS SIGNS
 *   The HMAC-SHA256 `sig` on the `x-staff-session` token, whose canonical form
 *   is `${id}|${user_id}|${venue_id}|${role}|${session_ts}`. Tokens are issued
 *   by /api/staff/verify-pin and /api/check-subscription and held client-side
 *   in localStorage as `commander_staff`. Every guard in this file
 *   (guardStaff / guardManager / guardOwnerStaff / verifyManagerSession)
 *   ultimately depends on this signature.
 *
 * TTLs
 *   - 12h  (PIN_SESSION_TTL_MS)   venue PIN terminals on the floor
 *   - 24h  (OWNER_SESSION_TTL_MS) owner logins (renewable to 48h, see renewOwnerSession)
 *   The TTL is enforced against `session_ts`, which is INSIDE the signed
 *   payload, so it cannot be extended by the client.
 *
 * CHANGING THE VALUE LOGS EVERYONE OUT
 *   Every previously issued signature stops verifying the instant the value
 *   changes. verifyStaffSession then returns SESSION_EXPIRED. That is every
 *   active staff member at once - including unattended PIN terminals on venue
 *   floors, which will need a PIN re-entry by someone physically present. It
 *   is recoverable, but it is a floor-operations event, not a config tweak.
 *
 * WHY A DEDICATED VARIABLE (2026-09-01)
 *   This used to be `SUPABASE_JWT_SECRET || SUPABASE_SERVICE_ROLE_KEY`.
 *   Two problems:
 *     1. SUPABASE_JWT_SECRET is dead config for JWT verification since the
 *        move to ES256/JWKS, so it is exactly the sort of variable someone
 *        deletes as cleanup. Deleting it did NOT fail loudly - the chain
 *        silently advanced to SUPABASE_SERVICE_ROLE_KEY, which is set in
 *        every environment, invalidating every live session with no error
 *        and no log line anywhere.
 *     2. SUPABASE_SERVICE_ROLE_KEY is a full-database-bypass credential.
 *        Using it as HMAC key material is a smell in its own right, and it
 *        couples two rotations that must stay independent: rotating the
 *        service-role key would silently log out every staff member.
 *
 * MIGRATION ORDER - do not skip a step
 *   1. Set COMMANDER_STAFF_SESSION_SECRET to the CURRENT value of
 *      SUPABASE_JWT_SECRET, in every environment. Same value means the same
 *      signatures, which means ZERO invalidation.
 *   2. Deploy. Confirm staff and owner logins still work and that no
 *      `[commander-auth] falling back to SUPABASE_SERVICE_ROLE_KEY` line
 *      appears in the logs.
 *   3. Soak past the longest renew window - 48h (owner sessions) - so that every
 *      session still in circulation was issued under the new variable.
 *   4. ONLY THEN remove the SUPABASE_JWT_SECRET and SUPABASE_SERVICE_ROLE_KEY
 *      fallbacks from the chain below, and only then delete
 *      SUPABASE_JWT_SECRET from the environment.
 *   Removing either fallback before step 3 causes the exact mass invalidation
 *   this whole change exists to prevent.
 *
 * Once COMMANDER_STAFF_SESSION_SECRET is set, rotating it is a deliberate
 * "log every staff member out" action. Treat it as such.
 */

// Warn-once latch: this runs on a hot path (every guarded request), so the
// fallback warning must be process-scoped, not per-call.
let _warnedServiceRoleFallback = false;

function sessionSecret() {
  const dedicated = process.env.COMMANDER_STAFF_SESSION_SECRET;
  if (dedicated) return dedicated;

  // Vercel Production holds dedicated COMMANDER_STAFF_SESSION_SECRET (soaked 113+ days);
  // refuse falling back to SUPABASE_JWT_SECRET or SUPABASE_SERVICE_ROLE_KEY in production.
  if (process.env.VERCEL_ENV === 'production') {
    throw new Error('[commander-auth] COMMANDER_STAFF_SESSION_SECRET is required in production');
  }

  const jwtSecret = process.env.SUPABASE_JWT_SECRET;
  if (jwtSecret) return jwtSecret;

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (serviceRoleKey) {
    if (!_warnedServiceRoleFallback) {
      _warnedServiceRoleFallback = true;
      console.warn(
        '[commander-auth] falling back to SUPABASE_SERVICE_ROLE_KEY for staff session signing — ' +
        'set COMMANDER_STAFF_SESSION_SECRET. If SUPABASE_JWT_SECRET was just removed, every ' +
        'staff session (12h PIN terminals, 24h owner logins) has been invalidated.'
      );
    }
    return serviceRoleKey;
  }

  throw new Error('[commander-auth] no signing secret configured');
}

/**
 * PLATFORM-SESSION BINDING (2026-12-08, F2.8)
 *
 * A staff session derived from a Smarter.Poker sign-in (check-subscription,
 * my-commander-accounts, staff-session/renew) used to prove only "this account
 * was signed in when the token was minted". Signing out, changing the password
 * or an admin force-logout left a copied `commander_staff` value working for
 * the rest of its 12 or 24 hours.
 *
 * Those issuers now put the Supabase `session_id` of the sign-in that minted
 * the token inside the signed payload as `sid`, and verifyStaffSession asks
 * the database whether that platform session is still live
 * (public.fn_ca_player_session_live, the same function the World Hub API asks
 * on every request). Not live is 401, which is the case CLAUDE.md 3.4 reserves
 * for a real sign-in: commanderFetch still re-mints silently while the
 * platform session lives, and the re-minted token carries the new `sid`.
 * "Could not tell" is 503, never "allowed".
 *
 * The canonical string is VERSIONED BY PRESENCE: a session with no `sid` signs
 * and verifies exactly as before, so every session in circulation at deploy
 * stays valid until its own TTL, and PIN sessions (no parent platform
 * session) are untouched. A `sid` can be neither added to nor stripped from a
 * signed session without breaking its signature.
 */
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanSessionId(value) {
  return typeof value === 'string' && SESSION_ID_RE.test(value) ? value.toLowerCase() : null;
}

/**
 * The `session_id` claim of a Supabase access token, or null.
 * Reads claims WITHOUT verifying: call it only on a token the caller has
 * already verified (getUser / verifySupabaseJwt succeeded for it).
 */
export function tokenSessionId(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return cleanSessionId(claims && claims.session_id);
  } catch {
    return null;
  }
}

function receiptAuthorizationClaim(session) {
  return session?.receipt_auth === 'pin_override' || session?.receipt_auth === 'badge_override'
    ? session.receipt_auth
    : null;
}

function canonicalSessionString(s) {
  const base = [s.id || '', s.user_id || '', s.venue_id ?? '', s.role || '', s.session_ts ?? ''].join('|');
  const platformClaim = s.sid ? `|sid:${s.sid}` : '';
  const receiptClaim = receiptAuthorizationClaim(s);
  const overrideClaim = s.override === true ? '|ovr:1' : '';
  return `${base}${platformClaim}${receiptClaim ? `|receipt-auth:${receiptClaim}` : ''}${overrideClaim}`;
}

/**
 * Sign a staff-session payload server-side. Returns the payload plus `sig`.
 * Only ever call this AFTER the caller's identity has been verified
 * (PIN checked, or Supabase JWT validated against the subscription/staff row).
 */
/**
 * The room name a staff session carries for display (2026-12-08).
 *
 * About forty screens, printed receipts, the W-2G payer name and every report
 * header read `staff.venue_name`, but no session ever carried it, so they all
 * fell back to "Poker Room", "Venue" or a blank. Every place that mints a
 * session passes the subscription or venue row it already loaded through this.
 * The name is display-only: it is not part of the signed claims
 * (canonicalSessionString), so it cannot widen access.
 */
export function sessionVenueName(subscriptionOrVenue) {
  const v = subscriptionOrVenue && (subscriptionOrVenue.venue || subscriptionOrVenue);
  const name = v && typeof v.name === 'string' ? v.name.trim() : '';
  return name || null;
}

export function signStaffSession(payload) {
  const session_ts = payload.session_ts || Date.now();
  const body = { ...payload, session_ts };
  // `sid` is either a real platform session id or absent, never an empty value.
  const sid = cleanSessionId(body.sid);
  if (sid) body.sid = sid; else delete body.sid;
  const sig = crypto.createHmac('sha256', sessionSecret())
    .update(canonicalSessionString(body))
    .digest('hex');
  return { ...body, sig };
}

/**
 * Waitlist self-service capability (2026-12-06).
 *
 * /waitlist/[id]/self-action and /waitlist/checkin are used by walk-in players
 * who have no account, so they cannot require a login. Until now knowing the
 * entry id was the whole authorization, and public waitlist feeds publish
 * entry ids, so anyone could pass or check in another player's spot. The
 * status link now carries this HMAC of the entry id (`?k=`), minted only into
 * responses and messages addressed to the entry's own holder. It is derived
 * from the one staff-session secret; it is not a second secret.
 */
export function signWaitlistSelfToken(entryId) {
  let secret;
  try {
    secret = sessionSecret();
  } catch {
    // No signing secret (a build with no environment): mint nothing. The link
    // then carries no capability and the self-service actions refuse it, which
    // is the safe failure. Never fail the request that was only adding a link.
    return '';
  }
  return crypto.createHmac('sha256', secret)
    .update(`waitlist-self|${String(entryId)}`)
    .digest('base64url')
    .slice(0, 32);
}

export function verifyWaitlistSelfToken(entryId, token) {
  if (!entryId || typeof token !== 'string' || token.length !== 32) return false;
  try {
    const minted = signWaitlistSelfToken(entryId);
    if (!minted) return false;
    const expected = Buffer.from(minted);
    const given = Buffer.from(token);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  } catch {
    return false;
  }
}

/**
 * Key material for another signed credential, derived from the one
 * staff-session secret (2026-12-08, floor device credential in
 * deviceCredential.js). A labelled HMAC of the secret, so a signature made
 * for one purpose can never be replayed as another, and there is still exactly
 * one secret to configure and rotate. Throws when no secret is configured;
 * callers must treat that as "cannot sign, cannot verify".
 */
export function deriveSessionSubkey(label) {
  if (typeof label !== 'string' || !label) throw new Error('[commander-auth] subkey label required');
  return crypto.createHmac('sha256', sessionSecret()).update(`subkey|${label}`).digest();
}

/**
 * PIN-device token (2026-12-08).
 *
 * Quick-PIN login, the table tablets and the PIN unlock send no session, so a
 * terminal the room uses every day and a stranger on the internet looked the
 * same to /api/staff/verify-pin. A terminal that has signed a staff member in
 * with a correct PIN is now handed this token in an HttpOnly cookie. It proves
 * one thing: a correct PIN for this venue was entered on this browser before.
 * verify-pin uses it only to choose which failure budget an attempt draws on;
 * it is never a credential and never replaces the PIN. Derived from the one
 * staff-session secret, like the waitlist capability above.
 */
const PIN_DEVICE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export function signPinDeviceToken(venueId, deviceId = crypto.randomBytes(12).toString('base64url'), issuedAt = Date.now()) {
  let secret;
  try {
    secret = sessionSecret();
  } catch {
    return '';
  }
  const body = `${String(venueId)}.${deviceId}.${issuedAt}`;
  const mac = crypto.createHmac('sha256', secret).update(`pin-device|${body}`).digest('base64url');
  return `${deviceId}.${issuedAt}.${mac}`;
}

/** Returns the device id when `token` is a live token for `venueId`, else null. */
export function verifyPinDeviceToken(venueId, token, now = Date.now()) {
  if (venueId === undefined || venueId === null || typeof token !== 'string' || token.length > 200) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [deviceId, issuedRaw, mac] = parts;
  const issuedAt = Number(issuedRaw);
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(deviceId) || !Number.isFinite(issuedAt)) return null;
  if (issuedAt > now + 60_000 || now - issuedAt > PIN_DEVICE_TTL_MS) return null;
  try {
    const expected = Buffer.from(
      crypto.createHmac('sha256', sessionSecret()).update(`pin-device|${String(venueId)}.${deviceId}.${issuedAt}`).digest('base64url')
    );
    const given = Buffer.from(mac);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
    return deviceId;
  } catch {
    return null;
  }
}

export const PIN_DEVICE_TTL_SECONDS = PIN_DEVICE_TTL_MS / 1000;

/**
 * Re-sign an OWNER session without touching the database.
 *
 * The full path (check-subscription) verifies the JWT with GoTrue and reads
 * commander_subscriptions on every re-mint. With a 24h TTL and a self-heal
 * that runs from many browser tabs, that is a lot of identical DB work for
 * sessions that were fine yesterday. This path is the cheap one:
 *
 *   - the existing session must carry a VALID signature (so it was issued by
 *     us, never edited) - an expired-but-authentic session is exactly what
 *     we want to renew;
 *   - it must be an owner session (user_id + venue_id + role owner);
 *   - it must be younger than OWNER_SESSION_RENEW_WINDOW_MS - after that the
 *     subscription has to be re-checked in the database;
 *   - `userId` (from a JWT the CALLER verified) must equal session.user_id.
 *
 * Returns the re-signed session, or { error: { status, code, message } }.
 */
export function renewOwnerSession(sessionData, userId, platformSessionId = null) {
  if (!sessionData || typeof sessionData !== 'object') {
    return { error: { status: 400, code: 'INVALID_SESSION', message: 'Invalid Session Format' } };
  }
  if (!verifySessionSignature(sessionData)) {
    return { error: { status: 401, code: 'SESSION_EXPIRED', message: 'Session Expired - Please Sign In Again' } };
  }
  if (sessionData.id || !sessionData.user_id || sessionData.venue_id === undefined || sessionData.venue_id === null || sessionData.role !== 'owner') {
    return { error: { status: 400, code: 'NOT_RENEWABLE', message: 'Only Owner Sessions Can Be Renewed' } };
  }
  if (!userId || String(userId) !== String(sessionData.user_id)) {
    return { error: { status: 403, code: 'FORBIDDEN', message: 'Session Identity Mismatch' } };
  }
  const age = Date.now() - Number(sessionData.session_ts);
  if (!(age >= 0) || age > OWNER_SESSION_RENEW_WINDOW_MS) {
    return { error: { status: 401, code: 'RENEW_WINDOW_PASSED', message: 'Session Too Old To Renew - Subscription Must Be Re-Checked' } };
  }
  const { sig: _oldSig, session_ts: _oldTs, sid: oldSid, ...claims } = sessionData;
  // Bind the renewed session to the platform session that is renewing it (the
  // caller verified that token). A session issued before binding existed is
  // bound here on its first renewal; one already bound stays bound.
  const sid = cleanSessionId(platformSessionId) || cleanSessionId(oldSid);
  return signStaffSession({ ...claims, ...(sid ? { sid } : {}), session_ts: Date.now() });
}

// Live verdicts are remembered briefly per platform session so a screen that
// polls does not ask the database on every request. Only "alive" is ever
// remembered; "revoked" and "could not tell" are asked again every time.
const PLATFORM_SESSION_ALIVE_TTL_MS = 30 * 1000;
export const PLATFORM_SESSION_CACHE_MAX_ENTRIES = 2048;
const _platformSessionAlive = new Map();
const _platformSessionInFlight = new Map();
let _platformSessionSeq = 0;

function clearPlatformSessionCaches(userId = null) {
  _platformSessionSeq += 1;
  const uid = normalizeSelector(userId);
  if (!uid) {
    _platformSessionAlive.clear();
    for (const entry of _platformSessionInFlight.values()) {
      entry.invalidated = true;
    }
    _platformSessionInFlight.clear();
    return;
  }
  const prefix = `${uid.toLowerCase()}|`;
  for (const key of _platformSessionAlive.keys()) {
    if (key.toLowerCase().startsWith(prefix)) {
      _platformSessionAlive.delete(key);
    }
  }
  for (const [key, entry] of _platformSessionInFlight) {
    if (key.toLowerCase().startsWith(prefix)) {
      entry.invalidated = true;
      _platformSessionInFlight.delete(key);
    }
  }
}

/** 'alive' | 'revoked' | 'unknown' for the platform session a staff session is bound to. */
export async function platformSessionVerdict(userId, sid, now = Date.now()) {
  ensureCacheMatchesAdminClient();
  const sessionId = cleanSessionId(sid);
  const cleanUid = normalizeSelector(userId);
  if (!cleanUid || !sessionId) return 'unknown';
  const key = `${cleanUid.toLowerCase()}|${sessionId.toLowerCase()}`;
  const remembered = _platformSessionAlive.get(key);
  if (remembered && remembered > now) {
    _platformSessionAlive.delete(key);
    _platformSessionAlive.set(key, remembered);
    return 'alive';
  }
  if (remembered) _platformSessionAlive.delete(key);

  const pending = _platformSessionInFlight.get(key);
  if (pending && !pending.invalidated) return pending.promise;

  const flight = { invalidated: false, promise: null };
  flight.promise = (async () => {
    try {
      const { data, error } = await getAdminClient().rpc('fn_ca_player_session_live', {
        p_user_id: cleanUid,
        p_session_id: sessionId,
      });
      if (error || typeof data !== 'boolean') {
        console.error('[commander-auth] platform session check unavailable:', error?.message || error || 'no answer');
        return 'unknown';
      }
      if (!data) {
        _platformSessionAlive.delete(key);
        return 'revoked';
      }
      if (!flight.invalidated && _platformSessionInFlight.get(key) === flight) {
        const writeNow = Date.now();
        if (_platformSessionAlive.size >= PLATFORM_SESSION_CACHE_MAX_ENTRIES) {
          for (const [k, exp] of _platformSessionAlive) {
            if (writeNow >= exp) _platformSessionAlive.delete(k);
            if (_platformSessionAlive.size < PLATFORM_SESSION_CACHE_MAX_ENTRIES) break;
          }
        }
        while (_platformSessionAlive.size >= PLATFORM_SESSION_CACHE_MAX_ENTRIES) {
          const oldestKey = _platformSessionAlive.keys().next().value;
          if (oldestKey === undefined) break;
          _platformSessionAlive.delete(oldestKey);
        }
        _platformSessionAlive.set(key, writeNow + PLATFORM_SESSION_ALIVE_TTL_MS);
      }
      return 'alive';
    } catch (e) {
      console.error('[commander-auth] platform session check unavailable:', e?.message || e);
      return 'unknown';
    } finally {
      if (_platformSessionInFlight.get(key) === flight) {
        _platformSessionInFlight.delete(key);
      }
    }
  })();

  _platformSessionInFlight.set(key, flight);
  return flight.promise;
}

// ─────────────────────────────────────────────────────────────────────────────
// Bounded short-TTL positive staff verification cache + in-flight coalescer
// ─────────────────────────────────────────────────────────────────────────────

const MAX_CACHE_ENTRIES = 512;
export const STAFF_VERIFY_CACHE_MAX_ENTRIES = MAX_CACHE_ENTRIES;
export const STAFF_VERIFY_CACHE_TTL_MS = 15_000;
export const BEARER_USER_CACHE_MAX_ENTRIES = MAX_CACHE_ENTRIES;
export const BEARER_USER_CACHE_TTL_MS = 15_000;
const MAX_INVALIDATION_LOG = 64;

// Map preserves insertion order; hits delete+reinsert at MRU tail, evictions pop head.
const _staffVerifyCache = new Map();
const _staffVerifyInFlight = new Map();
const _bearerUserCache = new Map();
const _bearerUserInFlight = new Map();
const _invalidationLog = [];
let _staffCacheSeq = 0;
let _lastAdminClientFrom = null;
let _lastAdminClientAuthGetUser = null;
let _authHelpersModPromise = null;

function normalizeSelector(val) {
  if (val === undefined || val === null) return null;
  const str = String(val).trim();
  return str ? str : null;
}

function clearBearerUserCaches() {
  _bearerUserCache.clear();
  for (const entry of _bearerUserInFlight.values()) {
    entry.invalidated = true;
  }
  _bearerUserInFlight.clear();
}

function ensureCacheMatchesAdminClient() {
  try {
    const admin = getAdminClient();
    const currentFrom = admin && admin.from;
    const currentAuthGetUser = admin && admin.auth && admin.auth.getUser;
    const fromChanged = Boolean(_lastAdminClientFrom && currentFrom !== _lastAdminClientFrom);
    const authChanged = Boolean(
      _lastAdminClientAuthGetUser && currentAuthGetUser !== _lastAdminClientAuthGetUser
    );
    if (fromChanged || authChanged) {
      _staffVerifyCache.clear();
      for (const entry of _staffVerifyInFlight.values()) {
        entry.invalidated = true;
      }
      _staffVerifyInFlight.clear();
      clearBearerUserCaches();
      clearPlatformSessionCaches();
      _invalidationLog.length = 0;
      _staffCacheSeq += 1;
    }
    _lastAdminClientFrom = currentFrom;
    _lastAdminClientAuthGetUser = currentAuthGetUser;
  } catch {
    // Missing service-role key is surfaced by the actual DB call path.
  }
}

function cloneStaffRecord(staff) {
  if (!staff || typeof staff !== 'object') return staff;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(staff);
    } catch {
      // Fall through to explicit clone if an unexpected non-cloneable value appears.
    }
  }
  const copy = { ...staff };
  if (copy.permissions && typeof copy.permissions === 'object') {
    copy.permissions = Array.isArray(copy.permissions)
      ? [...copy.permissions]
      : { ...copy.permissions };
  }
  if (copy.profiles && typeof copy.profiles === 'object') {
    copy.profiles = Array.isArray(copy.profiles)
      ? copy.profiles.map((p) => (p && typeof p === 'object' ? { ...p } : p))
      : { ...copy.profiles };
  }
  return copy;
}

function buildEntryMetadata({ staff = null, staffId = null, userId = null, venueId = null } = {}) {
  const staffIds = new Set();
  const userIds = new Set();
  const addId = (set, v) => {
    const norm = normalizeSelector(v);
    if (norm) set.add(norm);
  };
  addId(staffIds, staffId);
  addId(staffIds, staff?.id);
  addId(userIds, userId);
  addId(userIds, staff?.user_id);
  addId(userIds, staff?.linked_user_id);
  const resolvedVenueId = normalizeSelector(venueId ?? staff?.venue_id);
  return { staffIds, userIds, venueId: resolvedVenueId };
}

function entryMatchesSelector(meta, selector) {
  if (!meta) return false;
  if (selector.all) return true;
  if (selector.staffId && meta.staffIds && meta.staffIds.has(selector.staffId)) return true;
  if (selector.userId && meta.userIds && meta.userIds.has(selector.userId)) return true;
  if (selector.venueId && meta.venueId && meta.venueId === selector.venueId) return true;
  return false;
}

function wasInvalidatedSince(startSeq, meta) {
  if (_staffCacheSeq === startSeq) return false;
  if (_invalidationLog.length === 0 || _invalidationLog[0].seq > startSeq + 1) {
    return true;
  }
  for (let i = _invalidationLog.length - 1; i >= 0; i -= 1) {
    const inv = _invalidationLog[i];
    if (inv.seq <= startSeq) break;
    if (entryMatchesSelector(meta, inv)) return true;
  }
  return false;
}

function readStaffVerifyCache(key, now = Date.now()) {
  ensureCacheMatchesAdminClient();
  const entry = _staffVerifyCache.get(key);
  if (!entry) return null;
  if (now >= entry.expiresAt) {
    _staffVerifyCache.delete(key);
    return null;
  }
  // Refresh LRU order
  _staffVerifyCache.delete(key);
  _staffVerifyCache.set(key, entry);
  return entry;
}

function writeStaffVerifyCache(key, value, meta, now = Date.now()) {
  if (_staffVerifyCache.has(key)) {
    _staffVerifyCache.delete(key);
  }
  if (_staffVerifyCache.size >= MAX_CACHE_ENTRIES) {
    for (const [k, existing] of _staffVerifyCache) {
      if (now >= existing.expiresAt) _staffVerifyCache.delete(k);
      if (_staffVerifyCache.size < MAX_CACHE_ENTRIES) break;
    }
  }
  while (_staffVerifyCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = _staffVerifyCache.keys().next().value;
    if (oldestKey === undefined) break;
    _staffVerifyCache.delete(oldestKey);
  }
  _staffVerifyCache.set(key, {
    value,
    meta,
    expiresAt: now + STAFF_VERIFY_CACHE_TTL_MS,
  });
}

function coalesceStaffVerifyLookup(key, seedMeta, loader) {
  ensureCacheMatchesAdminClient();
  const existing = _staffVerifyInFlight.get(key);
  if (existing && !existing.invalidated) {
    return existing.promise;
  }

  const startSeq = _staffCacheSeq;
  const inFlightEntry = {
    meta: seedMeta,
    invalidated: false,
    promise: null,
  };

  inFlightEntry.promise = (async () => {
    try {
      const outcome = await loader();
      if (
        outcome &&
        outcome.cacheable === true &&
        !inFlightEntry.invalidated &&
        _staffVerifyInFlight.get(key) === inFlightEntry &&
        !wasInvalidatedSince(startSeq, outcome.meta)
      ) {
        writeStaffVerifyCache(key, outcome.cacheValue, outcome.meta);
      }
      return outcome;
    } finally {
      if (_staffVerifyInFlight.get(key) === inFlightEntry) {
        _staffVerifyInFlight.delete(key);
      }
    }
  })();

  _staffVerifyInFlight.set(key, inFlightEntry);
  return inFlightEntry.promise;
}

/**
 * Immediately evict cached staff/subscription verification entries matching any
 * supplied selector (`staffId`, `userId`, or `venueId`), or clear all entries
 * when called with no non-empty selector. Also detaches matching in-flight
 * lookups so concurrent pre-mutation reads can never repopulate stale data.
 */
export function invalidateCommanderStaffCache({ staffId, userId, venueId } = {}) {
  const sid = normalizeSelector(staffId);
  const uid = normalizeSelector(userId);
  const vid = normalizeSelector(venueId);
  const all = !sid && !uid && !vid;

  _staffCacheSeq += 1;
  const selector = { seq: _staffCacheSeq, all, staffId: sid, userId: uid, venueId: vid };
  _invalidationLog.push(selector);
  if (_invalidationLog.length > MAX_INVALIDATION_LOG) {
    _invalidationLog.splice(0, _invalidationLog.length - MAX_INVALIDATION_LOG);
  }

  if (all) {
    _staffVerifyCache.clear();
    for (const entry of _staffVerifyInFlight.values()) {
      entry.invalidated = true;
    }
    _staffVerifyInFlight.clear();
    clearBearerUserCaches();
    clearPlatformSessionCaches();
    return;
  }

  for (const [key, entry] of _staffVerifyCache) {
    if (entryMatchesSelector(entry.meta, selector)) {
      _staffVerifyCache.delete(key);
    }
  }
  for (const [key, entry] of _staffVerifyInFlight) {
    // A `pin:<staffId>` query in flight has `entry.meta.userIds.size === 0`
    // until its DB row returns, so any userId invalidation must detach it to
    // prevent a post-invalidation caller from sharing a pre-invalidation PIN promise.
    const unknownUserDuringUserInvalidation =
      Boolean(uid) && (!entry.meta?.userIds || entry.meta.userIds.size === 0);
    if (entryMatchesSelector(entry.meta, selector) || unknownUserDuringUserInvalidation) {
      entry.invalidated = true;
      _staffVerifyInFlight.delete(key);
    }
  }

  if (uid) {
    for (const [tokenHash, entry] of _bearerUserCache) {
      if (entry.userId === uid) {
        _bearerUserCache.delete(tokenHash);
      }
    }
    for (const [tokenHash, entry] of _bearerUserInFlight) {
      if (!entry.seedUserId || entry.seedUserId === uid) {
        entry.invalidated = true;
        _bearerUserInFlight.delete(tokenHash);
      }
    }
    clearPlatformSessionCaches(uid);
  } else {
    // When invalidating by staffId or venueId without an explicit userId, clear
    // platform-session liveness so deactivated staff sessions re-verify immediately.
    clearPlatformSessionCaches();
  }
}

/** Test seam: unconditionally clear staff verification cache and in-flight state. */
export function clearCommanderStaffCacheForTests() {
  _staffVerifyCache.clear();
  for (const entry of _staffVerifyInFlight.values()) {
    entry.invalidated = true;
  }
  _staffVerifyInFlight.clear();
  clearBearerUserCaches();
  clearPlatformSessionCaches();
  _authHelpersModPromise = null;
  _invalidationLog.length = 0;
  _staffCacheSeq += 1;
}

function verifySessionSignature(sessionData) {
  if (!sessionData.sig || !sessionData.session_ts) return false;
  try {
    const expected = crypto.createHmac('sha256', sessionSecret())
      .update(canonicalSessionString(sessionData))
      .digest('hex');
    const a = Buffer.from(String(sessionData.sig), 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// User resolution (Bearer-first with bounded 15s single-flight cache, cookie fallback)
// ─────────────────────────────────────────────────────────────────────────────

function cloneUserRecord(user) {
  if (!user || typeof user !== 'object') return user;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(user);
    } catch {
      // Fallback to shallow copy if mock user contains non-cloneable fields.
    }
  }
  const copy = { ...user };
  if (copy.user_metadata && typeof copy.user_metadata === 'object') {
    copy.user_metadata = { ...copy.user_metadata };
  }
  if (copy.app_metadata && typeof copy.app_metadata === 'object') {
    copy.app_metadata = { ...copy.app_metadata };
  }
  return copy;
}

function decodeUnverifiedJwtHints(token) {
  if (typeof token !== 'string') return { expMs: null, sub: null };
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return { expMs: null, sub: null };
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!claims || typeof claims !== 'object') return { expMs: null, sub: null };
    const rawExp = claims.exp !== undefined && claims.exp !== null ? Number(claims.exp) : NaN;
    const expMs = Number.isFinite(rawExp) ? Math.floor(rawExp * 1000) : null;
    const sub = normalizeSelector(claims.sub);
    return { expMs, sub };
  } catch {
    return { expMs: null, sub: null };
  }
}

function readBearerUserCache(tokenHash, now = Date.now()) {
  ensureCacheMatchesAdminClient();
  const entry = _bearerUserCache.get(tokenHash);
  if (!entry) return null;
  if (now >= entry.expiresAt || now < entry.storedAt) {
    _bearerUserCache.delete(tokenHash);
    return null;
  }
  _bearerUserCache.delete(tokenHash);
  _bearerUserCache.set(tokenHash, entry);
  return cloneUserRecord(entry.user);
}

function writeBearerUserCache(tokenHash, user, expMs, now = Date.now()) {
  const ttlExpiry = now + BEARER_USER_CACHE_TTL_MS;
  const expiresAt = expMs !== null ? Math.min(ttlExpiry, expMs) : ttlExpiry;
  // Never store a token that is already at or past its JWT `exp` boundary.
  if (expiresAt <= now) return;

  if (_bearerUserCache.has(tokenHash)) {
    _bearerUserCache.delete(tokenHash);
  }
  if (_bearerUserCache.size >= BEARER_USER_CACHE_MAX_ENTRIES) {
    for (const [k, existing] of _bearerUserCache) {
      if (now >= existing.expiresAt) _bearerUserCache.delete(k);
      if (_bearerUserCache.size < BEARER_USER_CACHE_MAX_ENTRIES) break;
    }
  }
  while (_bearerUserCache.size >= BEARER_USER_CACHE_MAX_ENTRIES) {
    const oldestKey = _bearerUserCache.keys().next().value;
    if (oldestKey === undefined) break;
    _bearerUserCache.delete(oldestKey);
  }
  _bearerUserCache.set(tokenHash, {
    user: cloneUserRecord(user),
    userId: normalizeSelector(user.id),
    storedAt: now,
    expiresAt,
  });
}

async function resolveBearerUserCoalesced(token) {
  ensureCacheMatchesAdminClient();
  const tokenHash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
  const now = Date.now();
  const cachedUser = readBearerUserCache(tokenHash, now);
  if (cachedUser) return cachedUser;

  const existing = _bearerUserInFlight.get(tokenHash);
  if (existing && !existing.invalidated) {
    const sharedUser = await existing.promise;
    return sharedUser ? cloneUserRecord(sharedUser) : null;
  }

  const { expMs, sub: seedUserId } = decodeUnverifiedJwtHints(token);
  const startSeq = _staffCacheSeq;
  const inFlightEntry = {
    seedUserId,
    invalidated: false,
    promise: null,
  };

  inFlightEntry.promise = (async () => {
    try {
      const { data, error } = await getAdminClient().auth.getUser(token);
      if (!error && data && data.user) {
        const cloned = cloneUserRecord(data.user);
        const resolvedUid = normalizeSelector(cloned.id);
        const bearerMeta = {
          staffIds: new Set(),
          userIds: resolvedUid ? new Set([resolvedUid]) : new Set(),
          venueId: null,
        };
        const writeNow = Date.now();
        if (
          !inFlightEntry.invalidated &&
          _bearerUserInFlight.get(tokenHash) === inFlightEntry &&
          !wasInvalidatedSince(startSeq, bearerMeta)
        ) {
          writeBearerUserCache(tokenHash, cloned, expMs, writeNow);
        }
        return cloned;
      }
      if (error) console.warn('[commander-auth] Bearer token rejected:', error.message || error);
      return null;
    } finally {
      if (_bearerUserInFlight.get(tokenHash) === inFlightEntry) {
        _bearerUserInFlight.delete(tokenHash);
      }
    }
  })();

  _bearerUserInFlight.set(tokenHash, inFlightEntry);
  const resolved = await inFlightEntry.promise;
  return resolved ? cloneUserRecord(resolved) : null;
}

export async function getUser(req, res) {
  // Path 1: Authorization: Bearer <token>
  try {
    const headerVal = (req && req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
    const m = typeof headerVal === 'string' ? headerVal.match(/^Bearer\s+(.+)$/i) : null;
    const token = m ? m[1].trim() : '';
    // Do not send cmd_live_* external venue API keys to Supabase GoTrue
    if (token && !token.startsWith('cmd_live_')) {
      const user = await resolveBearerUserCoalesced(token);
      if (user) return user;
    }
  } catch (e) {
    console.warn('[commander-auth] Bearer path failed:', e && e.message ? e.message : e);
  }

  // Path 2: cookie-based session (same-origin fallback)
  try {
    if (!_authHelpersModPromise) {
      _authHelpersModPromise = import('@supabase/auth-helpers-nextjs').catch((err) => {
        _authHelpersModPromise = null;
        throw err;
      });
    }
    const { createPagesServerClient } = await _authHelpersModPromise;
    if (typeof createPagesServerClient === 'function') {
      const sb = createPagesServerClient({ req, res });
      const { data } = await sb.auth.getUser();
      if (data && data.user) return data.user;
    }
  } catch (e) {
    if (e && e.message && !/cookie/i.test(e.message)) {
      console.warn('[commander-auth] cookie path failed:', e.message);
    }
  }

  return null;
}

export async function guardUser(req, res) {
  if (res && typeof res.setHeader === 'function' && !res.headersSent) {
    res.setHeader('Cache-Control', 'private, no-store');
  }
  const user = await getUser(req, res);
  if (!user) {
    res.status(401).json({
      success: false,
      error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' },
    });
    return null;
  }
  return user;
}

export async function requireAuth(req, res) {
  return guardUser(req, res);
}

// ─────────────────────────────────────────────────────────────────────────────
// JWT-based staff checks (match user_id OR linked_user_id)
// ─────────────────────────────────────────────────────────────────────────────

function userMatchFilter(userId) {
  return `linked_user_id.eq.${userId},user_id.eq.${userId}`;
}

export async function requireStaff(req, res, venueId, allowedRoles = null) {
  const user = await requireAuth(req, res);
  if (!user) return null;

  const cacheKey = `reqstaff:${String(user.id)}|venue:${String(venueId ?? '')}`;
  const cached = readStaffVerifyCache(cacheKey);
  let staff = cached ? cloneStaffRecord(cached.value.staff) : null;

  if (!staff) {
    const seedMeta = buildEntryMetadata({ userId: user.id, venueId });
    const outcome = await coalesceStaffVerifyLookup(cacheKey, seedMeta, async () => {
      const { data: row, error } = await getAdminClient()
        .from('commander_staff')
        .select('*')
        .eq('venue_id', venueId)
        .or(userMatchFilter(user.id))
        .eq('is_active', true)
        .limit(1)
        .maybeSingle();

      if (error || !row) {
        return { cacheable: false, staff: null, error };
      }
      const cloned = cloneStaffRecord(row);
      const meta = buildEntryMetadata({ staff: cloned, userId: user.id, venueId });
      return {
        cacheable: true,
        cacheValue: { staff: cloned },
        meta,
        staff: cloned,
        error: null,
      };
    });

    if (!outcome || outcome.error || !outcome.staff) {
      res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Staff Access Required' },
      });
      return null;
    }
    staff = cloneStaffRecord(outcome.staff);
  }

  if (allowedRoles && !allowedRoles.includes(staff.role)) {
    res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: `Requires Role: ${allowedRoles.join(' or ')}` },
    });
    return null;
  }

  return staff;
}

export async function requireManager(req, res, venueId) {
  return requireStaff(req, res, venueId, ['owner', 'manager', 'admin']);
}

export async function requireFloor(req, res, venueId) {
  return requireStaff(req, res, venueId, ['owner', 'manager', 'admin', 'dualrate', 'floor']);
}

export async function isStaffAnywhere(userId) {
  const { data, count, error } = await getAdminClient()
    .from('commander_staff')
    .select('id')
    .or(userMatchFilter(userId))
    .eq('is_active', true)
    .limit(1);
  if (error) return false;
  if (Array.isArray(data)) return data.length > 0;
  return typeof count === 'number' && count > 0;
}

export async function getStaffVenues(userId) {
  const { data, error } = await getAdminClient()
    .from('commander_staff')
    .select('*, poker_venues ( id, name, city, state )')
    .or(userMatchFilter(userId))
    .eq('is_active', true);
  if (error) {
    console.warn('getStaffVenues error:', error);
    return [];
  }
  return data || [];
}

// ─────────────────────────────────────────────────────────────────────────────
// Staff-session verification (x-staff-session header, HMAC-verified)
// ─────────────────────────────────────────────────────────────────────────────

function evaluatePinStaffClaims(staffRow, sessionData) {
  const staff = cloneStaffRecord(staffRow);

  // 2026-08-20 audit fix: every venue-ownership check added across the API
  // is written as "if the session has a venue_id, it must match", so a staff
  // row with a NULL venue_id would silently skip ALL of them. Such a row can
  // never legitimately reach this point anyway - fn_verify_staff_pin filters
  // on `s.venue_id::text = p_venue_id`, so a venueless row cannot produce a
  // PIN session - but failing closed here means the downstream checks can
  // never be defeated by a row that lost its venue.
  if (staff.venue_id === undefined || staff.venue_id === null) {
    return { error: { status: 403, code: 'NO_VENUE', message: 'This Staff Account Is Not Assigned To A Venue' } };
  }

  // Phase 4: Immediately revoke PIN and override tokens minted before the
  // staff member's latest PIN reset/rotation. Override sessions backdate
  // session_ts by (PIN_SESSION_TTL_MS - OVERRIDE_TTL_MS) so TTL expires in
  // OVERRIDE_TTL_MS; reconstruct the actual issuance timestamp for override
  // tokens (signed via `|ovr:1` in canonicalSessionString).
  if (staff.pin_updated_at) {
    const pinUpdatedMs = new Date(staff.pin_updated_at).getTime();
    const rawSessionTs = Number(sessionData.session_ts);
    if (Number.isFinite(pinUpdatedMs) && Number.isFinite(rawSessionTs)) {
      const effectiveIssuedAt = sessionData.override === true
        ? rawSessionTs + PIN_SESSION_TTL_MS - OVERRIDE_TTL_MS
        : rawSessionTs;
      if (effectiveIssuedAt < pinUpdatedMs) {
        return {
          error: {
            status: 401,
            code: 'SESSION_EXPIRED',
            message: 'Staff PIN Was Changed - Please Re-Enter Your PIN',
          },
        };
      }
    }
  }

  if (sessionData.override === true) {
    staff.override = true;
  }
  const receiptAuthorization = receiptAuthorizationClaim(sessionData);
  if (receiptAuthorization) {
    staff.receipt_auth = receiptAuthorization;
  }
  return receiptAuthorization ? { staff, receiptAuthorization } : { staff };
}

function materializeOwnerSessionStaff(entryValue, sessionData) {
  const staff = cloneStaffRecord(entryValue.staff);
  if (entryValue.source === 'subscription') {
    staff.display_name = (typeof sessionData.display_name === 'string' && sessionData.display_name.trim())
      ? sessionData.display_name.trim()
      : 'Owner';
  }
  return { staff };
}

// ─────────────────────────────────────────────────────────────────────────────
// Scoped External API Keys (`cmd_live_*`, C-03)
// ─────────────────────────────────────────────────────────────────────────────

const API_KEY_RATE_WINDOW_MS = 60_000;
const API_KEY_MAX_BUCKETS = 2048;
const _apiKeyRateBuckets = new Map();

export function _resetCommanderApiKeyBucketsForTests() {
  _apiKeyRateBuckets.clear();
}

export function extractCommanderApiKey(req) {
  const direct = req?.headers?.['x-commander-api-key'];
  const rawDirect = Array.isArray(direct) ? direct[0] : direct;
  if (typeof rawDirect === 'string' && rawDirect.trim()) {
    return rawDirect.trim();
  }
  const authHeader = req?.headers?.authorization || req?.headers?.Authorization || '';
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(cmd_live_[A-Za-z0-9]+)$/i);
    if (match) return match[1].trim();
  }
  return '';
}

/**
 * Maps an incoming API request URL + HTTP method to its required `commander_api_keys`
 * permission scope, failing closed (`null`) for cashier/money, staff/PIN, admin,
 * custody, responsible-gaming, accounting, close-day, and unmapped routes.
 */
export function inferApiKeyScopeFromRequest(req) {
  const rawUrl = String(req?.url || '').split('?')[0].toLowerCase();
  const path = rawUrl
    .replace(/^\/api\/commander(?=\/|$)/, '')
    .replace(/^\/api(?=\/|$)/, '');
  const method = String(req?.method || 'GET').toUpperCase();
  const isRead = method === 'GET' || method === 'HEAD';

  // Hard-blocked financial, staff, compliance, and administration domains
  if (
    /^\/(admin|staff|staff-session|cashier|comps|memberships|accounting|custody|close-day|responsible-gaming|webhooks|cron|auth|check-subscription|system-info|enterprise)(\/|$)/.test(
      path
    )
  ) {
    return null;
  }

  if (/^\/(waitlist)(\/|$)/.test(path)) {
    return isRead ? 'waitlist:read' : 'waitlist:write';
  }
  if (/^\/(games|tables|seats|floor)(\/|$)/.test(path)) {
    return isRead ? 'games:read' : 'games:write';
  }
  if (/^\/(tournaments|freerolls|leagues)(\/|$)/.test(path)) {
    return isRead ? 'tournaments:read' : 'tournaments:write';
  }
  if (/^\/(members)(\/|$)/.test(path)) {
    return isRead ? 'members:read' : null;
  }
  if (/^\/(displays|promotions|leaderboards|announcements)(\/|$)/.test(path)) {
    return isRead ? 'displays:read' : null;
  }
  if (/^\/(reports|analytics)(\/|$)/.test(path)) {
    // Exclude loss-prevention / tax / FinCEN routes from generic external reporting keys
    if (/loss-prevention|tax|w2g|ctr/i.test(path)) return null;
    return isRead ? 'reports:read' : null;
  }

  return null;
}

function checkApiKeyRateLimit(keyId, limitPerMinute, now = Date.now()) {
  const maxPerMin = Math.max(10, Math.min(10_000, Number(limitPerMinute) || 60));
  const bucketKey = String(keyId);
  let entry = _apiKeyRateBuckets.get(bucketKey);
  if (!entry || now - entry.windowStart >= API_KEY_RATE_WINDOW_MS) {
    if (_apiKeyRateBuckets.size >= API_KEY_MAX_BUCKETS) {
      for (const [k, b] of _apiKeyRateBuckets) {
        if (now - b.windowStart >= API_KEY_RATE_WINDOW_MS) _apiKeyRateBuckets.delete(k);
        if (_apiKeyRateBuckets.size < API_KEY_MAX_BUCKETS) break;
      }
      if (_apiKeyRateBuckets.size >= API_KEY_MAX_BUCKETS) {
        const oldest = _apiKeyRateBuckets.keys().next().value;
        if (oldest !== undefined) _apiKeyRateBuckets.delete(oldest);
      }
    }
    entry = { windowStart: now, count: 0 };
    _apiKeyRateBuckets.set(bucketKey, entry);
  }
  entry.count += 1;
  return entry.count <= maxPerMin;
}

export async function verifyCommanderApiKey(req, explicitScope = null, deps = {}) {
  const rawKey = extractCommanderApiKey(req);
  if (!rawKey) {
    return { error: { status: 401, code: 'AUTH_REQUIRED', message: 'API Key Required' } };
  }
  if (!/^cmd_live_[0-9a-f]{64}$/i.test(rawKey)) {
    return { error: { status: 401, code: 'INVALID_API_KEY', message: 'Invalid Commander API Key Format' } };
  }

  const requiredScope = explicitScope || inferApiKeyScopeFromRequest(req);
  if (!requiredScope) {
    return {
      error: {
        status: 403,
        code: 'API_KEY_SCOPE_FORBIDDEN',
        message: 'External API Keys Are Not Permitted On This Endpoint',
      },
    };
  }

  const db = deps.db || getAdminClient();
  const now = deps.now ? deps.now() : Date.now();
  const keyHash = crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');

  const { data: keyRow, error: keyErr } = await db
    .from('commander_api_keys')
    .select('id, venue_id, name, key_prefix, permissions, rate_limit, allowed_ips, is_active, expires_at, use_count')
    .eq('key_hash', keyHash)
    .maybeSingle();

  if (keyErr) {
    console.error('[commander-auth] API key lookup failed:', keyErr.message || keyErr);
    return {
      error: {
        status: 503,
        code: 'SESSION_CHECK_UNAVAILABLE',
        message: 'Could Not Verify API Key Right Now',
      },
    };
  }

  if (!keyRow || keyRow.is_active !== true) {
    return { error: { status: 401, code: 'INVALID_API_KEY', message: 'Invalid Or Revoked Commander API Key' } };
  }

  if (keyRow.venue_id === undefined || keyRow.venue_id === null) {
    return { error: { status: 403, code: 'NO_VENUE', message: 'API Key Is Not Scoped To A Venue' } };
  }

  if (keyRow.expires_at) {
    const expMs = new Date(keyRow.expires_at).getTime();
    if (!Number.isFinite(expMs) || expMs <= now) {
      return { error: { status: 401, code: 'API_KEY_EXPIRED', message: 'Commander API Key Has Expired' } };
    }
  }

  if (Array.isArray(keyRow.allowed_ips) && keyRow.allowed_ips.length > 0) {
    const addr = trustedClientAddress(req);
    const clientIp = addr === 'unknown' ? '' : addr;
    const allowedSet = new Set(keyRow.allowed_ips.map((ip) => String(ip || '').trim()).filter(Boolean));
    if (allowedSet.size > 0 && !allowedSet.has(clientIp)) {
      return {
        error: {
          status: 403,
          code: 'API_KEY_IP_RESTRICTED',
          message: 'Client IP Is Not Authorized For This API Key',
        },
      };
    }
  }

  const perms = Array.isArray(keyRow.permissions) ? keyRow.permissions : [];
  const satisfiesScope =
    perms.includes(requiredScope) ||
    (requiredScope.endsWith(':read') && perms.includes(requiredScope.replace(/:read$/, ':write')));
  if (!satisfiesScope) {
    return {
      error: {
        status: 403,
        code: 'API_KEY_SCOPE_FORBIDDEN',
        message: `API Key Lacks Required Scope: ${requiredScope}`,
      },
    };
  }

  if (!checkApiKeyRateLimit(keyRow.id, keyRow.rate_limit, now)) {
    return {
      error: {
        status: 429,
        code: 'API_KEY_RATE_LIMITED',
        message: 'API Key Per-Minute Rate Limit Exceeded',
      },
    };
  }

  // Best-effort non-blocking usage telemetry update
  Promise.resolve(
    db
      .from('commander_api_keys')
      .update({
        last_used_at: new Date(now).toISOString(),
        use_count: (Number(keyRow.use_count) || 0) + 1,
      })
      .eq('id', keyRow.id)
  ).catch(() => {});

  // Scoped role mapping: tournaments:write endpoints may check manager/TD authority;
  // inferApiKeyScopeFromRequest already rejects every non-tournament manager endpoint.
  const syntheticRole =
    requiredScope === 'tournaments:write'
      ? 'manager'
      : requiredScope.endsWith(':write')
        ? 'floor'
        : 'brush';

  return {
    staff: {
      id: `apikey:${keyRow.id}`,
      api_key_id: keyRow.id,
      venue_id: keyRow.venue_id,
      role: syntheticRole,
      display_name: `API Key: ${keyRow.name || keyRow.key_prefix || 'External'}`,
      is_active: true,
      is_api_key: true,
      api_key_scope: requiredScope,
      permissions: perms,
    },
  };
}

export async function verifyStaffSession(req) {
  const staffSession = req.headers['x-staff-session'];
  if (!staffSession) {
    if (extractCommanderApiKey(req)) {
      return verifyCommanderApiKey(req);
    }
    return { error: { status: 401, code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } };
  }

  let sessionData;
  try {
    sessionData = JSON.parse(staffSession);
  } catch {
    return { error: { status: 401, code: 'INVALID_SESSION', message: 'Invalid Session Format' } };
  }
  if (!sessionData || typeof sessionData !== 'object') {
    return { error: { status: 401, code: 'INVALID_SESSION', message: 'Invalid Session Format' } };
  }

  // Signature gate - unsigned/forged sessions are rejected synchronously
  // BEFORE any cache read or database/RPC call. Sessions issued before the
  // 2026-07-25 deploy lack `sig`; those users must log in again.
  if (!verifySessionSignature(sessionData)) {
    return { error: { status: 401, code: 'SESSION_EXPIRED', message: 'Session Expired - Please Sign In Again' } };
  }

  // Synchronous TTL gate - expired tokens fail immediately BEFORE any
  // platform-session RPC, cache lookup, or commander_staff query.
  const now = Date.now();
  if (sessionData.id) {
    if (now - sessionData.session_ts > PIN_SESSION_TTL_MS) {
      return { error: { status: 401, code: 'SESSION_EXPIRED', message: 'PIN Session Expired - Please Re-Enter Your PIN' } };
    }
  } else if (sessionData.user_id && sessionData.venue_id) {
    if (now - sessionData.session_ts > OWNER_SESSION_TTL_MS) {
      return { error: { status: 401, code: 'SESSION_EXPIRED', message: 'Session Expired - Please Sign In Again' } };
    }
  }

  // 2026-12-08 (F2.8): a session minted from a platform sign-in carries that
  // sign-in's session id inside the signature. It ends when the sign-in ends.
  if (sessionData.sid) {
    const verdict = await platformSessionVerdict(sessionData.user_id, sessionData.sid, now);
    if (verdict === 'revoked') {
      return { error: { status: 401, code: 'SESSION_EXPIRED', message: 'Session Expired - Please Sign In Again' } };
    }
    if (verdict !== 'alive') {
      return { error: { status: 503, code: 'SESSION_CHECK_UNAVAILABLE', message: 'Could Not Verify Your Session - Try Again' } };
    }
  }

  // Path 1: PIN-based staff terminal - session contains staff row `id`
  if (sessionData.id) {
    const cacheKey = `pin:${String(sessionData.id)}`;
    const cached = readStaffVerifyCache(cacheKey);
    if (cached) {
      return evaluatePinStaffClaims(cached.value.staff, sessionData);
    }

    const seedMeta = buildEntryMetadata({ staffId: sessionData.id, venueId: sessionData.venue_id });
    const outcome = await coalesceStaffVerifyLookup(cacheKey, seedMeta, async () => {
      const { data: staff, error: staffError } = await getAdminClient()
        .from('commander_staff')
        .select('id, venue_id, role, is_active, linked_user_id, user_id, display_name, permissions, pin_updated_at')
        .eq('id', sessionData.id)
        .eq('is_active', true)
        .maybeSingle();

      if (staffError || !staff) {
        return {
          cacheable: false,
          error: { status: 401, code: 'INVALID_STAFF', message: 'Staff Member Not Found Or Inactive' },
        };
      }
      if (staff.venue_id === undefined || staff.venue_id === null) {
        return {
          cacheable: false,
          error: { status: 403, code: 'NO_VENUE', message: 'This Staff Account Is Not Assigned To A Venue' },
        };
      }

      const cloned = cloneStaffRecord(staff);
      const meta = buildEntryMetadata({ staff: cloned, staffId: sessionData.id, venueId: cloned.venue_id });
      return {
        cacheable: true,
        cacheValue: { staff: cloned },
        meta,
        staff: cloned,
      };
    });

    if (outcome.error) return { error: outcome.error };
    return evaluatePinStaffClaims(outcome.staff, sessionData);
  }

  // Path 2: Owner/user login - session contains `user_id` + `venue_id`
  if (sessionData.user_id && sessionData.venue_id) {
    const cacheKey = `owner:${String(sessionData.user_id)}|venue:${String(sessionData.venue_id)}|role:${String(sessionData.role || '')}`;
    const cached = readStaffVerifyCache(cacheKey);
    if (cached) {
      return materializeOwnerSessionStaff(cached.value, sessionData);
    }

    const seedMeta = buildEntryMetadata({ userId: sessionData.user_id, venueId: sessionData.venue_id });
    const outcome = await coalesceStaffVerifyLookup(cacheKey, seedMeta, async () => {
      // 2026-08-20 fix: a user can have MULTIPLE staff rows at one venue
      // (e.g. an owner row plus a linked floor/brush test row). The old
      // .limit(1).maybeSingle() picked whichever row Postgres returned first,
      // silently DOWNGRADING owner sessions to a lesser role (surfaced as
      // random 'Manager Role Required' 403s). The session role is HMAC-signed,
      // so prefer the row matching it; a session claiming a role the user has
      // no row for still falls back to their real row (no escalation: a
      // forged role cannot be signed, and an unmatched signed role only
      // matters for owners, which the subscription check below verifies).
      const { data: staffRows, error: staffRowsError } = await getAdminClient()
        .from('commander_staff')
        .select('id, venue_id, role, is_active, linked_user_id, user_id, display_name, permissions')
        .or(userMatchFilter(sessionData.user_id))
        .eq('venue_id', sessionData.venue_id)
        .eq('is_active', true)
        .limit(10);

      if (staffRowsError) {
        console.error('[commander/auth] Staff lookup error:', staffRowsError.message || staffRowsError);
        return {
          cacheable: false,
          error: { status: 503, code: 'SESSION_CHECK_UNAVAILABLE', message: 'Could Not Verify Your Session - Try Again' },
        };
      }

      const staff = (staffRows || []).find((s) => s.role === sessionData.role)
        || (staffRows || [])[0]
        || null;

      if (staff) {
        const cloned = cloneStaffRecord(staff);
        const meta = buildEntryMetadata({
          staff: cloned,
          userId: sessionData.user_id,
          venueId: sessionData.venue_id,
        });
        return {
          cacheable: true,
          cacheValue: { source: 'staff', staff: cloned },
          meta,
        };
      }

      if (sessionData.role === 'owner') {
        const { data: sub, error: subError } = await getAdminClient()
          .from('commander_subscriptions')
          .select('id, venue_id, owner_id, status')
          .eq('owner_id', sessionData.user_id)
          .eq('venue_id', sessionData.venue_id)
          .in('status', ['active', 'trialing'])
          .maybeSingle();

        if (subError) {
          console.error('[commander/auth] Owner subscription lookup error:', subError.message || subError);
          return {
            cacheable: false,
            error: { status: 503, code: 'SESSION_CHECK_UNAVAILABLE', message: 'Could Not Verify Your Session - Try Again' },
          };
        }

        if (sub) {
          const syntheticStaff = {
            id: sessionData.user_id,
            user_id: sessionData.user_id,
            linked_user_id: sessionData.user_id,
            venue_id: sub.venue_id,
            role: 'owner',
            display_name: 'Owner',
            is_active: true,
          };
          const meta = buildEntryMetadata({
            staff: syntheticStaff,
            userId: sessionData.user_id,
            venueId: sub.venue_id ?? sessionData.venue_id,
          });
          return {
            cacheable: true,
            cacheValue: { source: 'subscription', staff: syntheticStaff },
            meta,
          };
        }
      }

      return {
        cacheable: false,
        error: { status: 401, code: 'INVALID_STAFF', message: 'Staff Member Not Found Or Inactive' },
      };
    });

    if (outcome.error) return { error: outcome.error };
    return materializeOwnerSessionStaff(outcome.cacheValue, sessionData);
  }

  return { error: { status: 401, code: 'INVALID_STAFF', message: 'Staff Member Not Found Or Inactive' } };
}

export async function verifyManagerSession(req, venueId = null) {
  const result = await verifyStaffSession(req);
  if (result.error) return result;

  if (venueId && String(result.staff.venue_id) !== String(venueId)) {
    return { error: { status: 403, code: 'FORBIDDEN', message: 'Not Authorized For This Venue' } };
  }
  if (!['owner', 'manager', 'admin'].includes(result.staff.role)) {
    return { error: { status: 403, code: 'FORBIDDEN', message: 'Manager Role Required' } };
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Guards
// ─────────────────────────────────────────────────────────────────────────────

export async function guardStaff(req, res) {
  if (res && typeof res.setHeader === 'function' && !res.headersSent) {
    res.setHeader('Cache-Control', 'private, no-store');
  }
  const result = await verifyStaffSession(req);
  if (result.error) {
    res.status(result.error.status || 401).json({ success: false, error: result.error });
    return null;
  }
  return result.staff;
}

export async function guardManager(req, res, venueId = null) {
  if (res && typeof res.setHeader === 'function' && !res.headersSent) {
    res.setHeader('Cache-Control', 'private, no-store');
  }
  const result = await verifyManagerSession(req, venueId);
  if (result.error) {
    res.status(result.error.status || 401).json({ success: false, error: result.error });
    return null;
  }
  return result.staff;
}

/**
 * Require staff auth only for write methods; GET passes through.
 * NOTE: routes serving PII or venue-scoped data on GET must add their own
 * read-side guard - a bare `guardWriteStaff` means the GET is public.
 */
export async function guardWriteStaff(req, res) {
  if (req.method === 'GET') return true;
  return guardStaff(req, res);
}

/**
 * Require BOTH a signed staff session AND a valid Supabase JWT, owner/manager
 * role only. The JWT user must match the staff row it claims to be (fixes the
 * omitted cross-check flagged in the 2026-07-25 audit).
 */
export async function guardOwnerStaff(req, res) {
  const staff = await guardStaff(req, res);
  if (!staff) return null;

  const user = await getUser(req, res);
  if (!user) {
    res.status(401).json({
      success: false,
      error: { code: 'JWT_REQUIRED', message: 'Valid Session Token Required For This Operation' },
    });
    return null;
  }

  // Cross-check: the JWT identity must match the staff session identity.
  const staffUserIds = [staff.linked_user_id, staff.user_id, staff.id].filter(Boolean).map(String);
  if (!staffUserIds.includes(String(user.id))) {
    res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Session Identity Mismatch' },
    });
    return null;
  }

  if (!['owner', 'manager', 'admin'].includes(staff.role)) {
    res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Owner Or Manager Role Required' },
    });
    return null;
  }

  return { ...staff, user };
}

// ─────────────────────────────────────────────────────────────────────────────
// Staff second factor (2026-12-10, security lane W3-B)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Which policy row governs a staff role's money and staff/role actions. The
 * rows live in public.staff_second_factor_policy (Club Arena migration
 * 20261211030036); both Commander rows are installed OFF.
 */
export const STAFF_SECOND_FACTOR_SCOPES = Object.freeze({
  owner: 'commander_owner',
  manager: 'commander_manager',
  admin: 'commander_manager',
  // Cage staff (2026-12-11, lane X3): a cashier or dual-rate session moves
  // money at the cage (buy-ins, cash-outs, markers, fills, chip boxes). Their
  // row (Club Arena migration 20261211141644) is installed OFF.
  cashier: 'commander_cashier',
  dualrate: 'commander_cashier',
});

/** Every scope a Commander staff session can be governed by. */
const COMMANDER_POLICY_SCOPES = Object.freeze([...new Set(Object.values(STAFF_SECOND_FACTOR_SCOPES))]);

const POLICY_TTL_MS = 60 * 1000;
let _policyCache = { at: 0, rows: null };

/** Test seam only. */
export function _resetStaffSecondFactorPolicyCacheForTests() {
  _policyCache = { at: 0, rows: null };
}

function relationMissing(error) {
  const code = error && (error.code || '');
  return code === '42P01' || code === 'PGRST205' || /does not exist|could not find the table/i.test(error?.message || '');
}

async function loadStaffSecondFactorPolicy(db, now) {
  if (_policyCache.rows && now - _policyCache.at < POLICY_TTL_MS) return _policyCache.rows;
  const { data, error } = await db
    .from('staff_second_factor_policy')
    .select('scope, enforce')
    .in('scope', COMMANDER_POLICY_SCOPES);
  let rows;
  if (error) {
    // Before the table is installed there is no rule to apply: OFF, as the
    // installed rows are. Any other failure is "could not tell".
    if (!relationMissing(error)) throw new Error(error.message || 'policy lookup failed');
    rows = {};
  } else {
    rows = {};
    for (const r of data || []) rows[r.scope] = r.enforce === true;
  }
  _policyCache = { at: now, rows };
  return rows;
}

/** The `aal` claim of a JWT whose signature GoTrue has just verified. */
function bearerAal(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload?.aal === 'string' ? payload.aal : null;
  } catch {
    return null;
  }
}

/**
 * Does this staff member's money or staff/role action need a second factor,
 * and is one present?
 *
 *   { ok: true }                                  not required, or proven
 *   { ok: false, status, code, message, requiresEnrollment? }
 *
 * The factor Commander can see is the platform sign-in's own assurance level:
 * a Supabase session confirmed with an authenticator code carries aal = 'aal2'
 * in its signed JWT. The staff session itself is never re-signed for this
 * (law 3.3: it is minted in one place). A PIN-only staff session has no
 * platform sign-in, so when its role's row is ON it is refused and told to sign
 * in with its linked account. Fails closed when the policy cannot be read.
 */
export async function staffSecondFactorVerdict(req, staff, deps = {}) {
  const db = deps.db || getAdminClient();
  const now = deps.now ? deps.now() : Date.now();
  const scope = STAFF_SECOND_FACTOR_SCOPES[String(staff?.role || '').toLowerCase()];
  if (!scope) return { ok: true };
  let rows;
  try {
    rows = await (deps.loadPolicy ? deps.loadPolicy() : loadStaffSecondFactorPolicy(db, now));
  } catch (err) {
    console.warn('[commander-auth] second-factor policy unreadable - refusing:', err?.message || err);
    return { ok: false, status: 503, code: 'SECOND_FACTOR_UNAVAILABLE', message: 'Could Not Check The Second Factor - Try Again' };
  }
  if (rows[scope] !== true) return { ok: true };

  const expected = staff.linked_user_id || staff.user_id || null;
  const headerVal = (req?.headers?.authorization || req?.headers?.Authorization || '');
  const m = typeof headerVal === 'string' ? headerVal.match(/^Bearer\s+(.+)$/i) : null;
  const token = m ? m[1].trim() : '';
  if (!expected || !token) {
    return {
      ok: false,
      status: 403,
      code: 'SECOND_FACTOR_REQUIRED',
      message: 'Sign In With Your Account And Authenticator Code For This Action',
      requiresEnrollment: !expected,
    };
  }
  let verifiedUser = null;
  if (!deps.db) {
    verifiedUser = await resolveBearerUserCoalesced(token);
  } else {
    const { data, error } = await db.auth.getUser(token);
    if (!error && data?.user) verifiedUser = data.user;
  }
  if (!verifiedUser || String(verifiedUser.id) !== String(expected)) {
    return { ok: false, status: 401, code: 'AUTH_REQUIRED', message: 'Authentication Required' };
  }
  if (bearerAal(token) === 'aal2') return { ok: true };
  return {
    ok: false,
    status: 403,
    code: 'SECOND_FACTOR_REQUIRED',
    message: 'Confirm Your Authenticator Code For This Action',
  };
}

/** Writes the refusal and returns false, or returns true. */
export async function guardStaffSecondFactor(req, res, staff, deps) {
  const verdict = await staffSecondFactorVerdict(req, staff, deps);
  if (verdict.ok) return true;
  res.status(verdict.status).json({
    success: false,
    error: { code: verdict.code, message: verdict.message },
    requiresMfa: verdict.status === 403,
    ...(verdict.requiresEnrollment ? { requiresEnrollment: true } : {}),
  });
  return false;
}

/**
 * The cage money gate (2026-12-11, lane X3). Buy-ins, cash-outs, voids,
 * markers, chip fills, player chip boxes, prepaid time and chip pre-orders
 * call this after the staff session and role checks and before any write.
 * The rule is the same verdict as staff and role changes: the role's policy
 * row decides (owner, manager/admin, cashier/dual-rate), every Commander row
 * is installed OFF, and an unreadable policy refuses (503) rather than lets
 * money move unchecked once a row may be ON.
 *
 * A PIN-terminal session with no linked platform account is refused only when
 * its role's row is ON (it is then told to sign in with its account), so the
 * gate changes nothing until the owner turns a row on.
 */
export async function guardCageSecondFactor(req, res, staff, deps) {
  return guardStaffSecondFactor(req, res, staff, deps);
}

/**
 * What the staff member's own Settings panel shows (2026-12-11): which policy
 * row governs their role, whether it is ON, and whether their staff profile
 * is linked to a Smarter.Poker account (a factor can only live on an account).
 * It describes the caller only and moves nothing. `required` is null when the
 * policy could not be read.
 */
export async function staffSecondFactorStatus(staff, deps = {}) {
  const now = deps.now ? deps.now() : Date.now();
  const role = String(staff?.role || '').toLowerCase();
  const scope = STAFF_SECOND_FACTOR_SCOPES[role] || null;
  const linked = Boolean(staff?.linked_user_id || staff?.user_id);
  if (!scope) return { role, scope: null, required: false, linked };
  try {
    const rows = await (deps.loadPolicy
      ? deps.loadPolicy()
      : loadStaffSecondFactorPolicy(deps.db || getAdminClient(), now));
    return { role, scope, required: rows[scope] === true, linked };
  } catch {
    return { role, scope, required: null, linked };
  }
}
