/**
 * Paired TV reconnect key (2026-12-22).
 *
 * A wall TV kept its only proof of pairing in localStorage, as a credential
 * signed with a key derived from the staff-session secret. Anything that lost
 * that one entry (storage reset, a refusal that cleared it, a different origin,
 * a rotated signing secret) left the stick showing "Unpaired" until a person
 * paired it again, and every hub control went to a screen that was not there.
 *
 * Each paired TV now also holds a random reconnect key in a long-lived HttpOnly
 * cookie. Only its SHA-256 is stored, inside the display row's own telemetry,
 * which the heartbeat already writes atomically. A stick that has no usable
 * credential presents the key to POST /api/commander/displays/reconnect and is
 * handed a fresh credential for the same row. The key is not derived from any
 * signing secret, so it survives a rotation.
 *
 * It never outlives the pairing: removing the TV removes the row, and unpairing
 * or replacing the stick records a revocation later than the key, which is
 * refused here.
 */
import crypto from 'crypto';

export const TV_RECONNECT_COOKIE_PREFIX = 'cc_tvk_';
export const TV_RECONNECT_MAX_AGE_S = 400 * 24 * 60 * 60;
export const TV_RECONNECT_TELEMETRY_KEY = 'reconnect';
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const SAFE_DEVICE_ID_RE = /^[a-zA-Z0-9._:-]{2,128}$/;
const MAX_COOKIES_READ = 8;

export function hashReconnectSecret(secret) {
  return crypto.createHash('sha256').update(String(secret), 'utf8').digest('hex');
}

function cookieNameFor(deviceId) {
  return `${TV_RECONNECT_COOKIE_PREFIX}${Buffer.from(String(deviceId), 'utf8').toString('hex')}`;
}

function deviceIdFromCookieName(name) {
  if (typeof name !== 'string' || !name.startsWith(TV_RECONNECT_COOKIE_PREFIX)) return null;
  const hex = name.slice(TV_RECONNECT_COOKIE_PREFIX.length);
  if (!/^(?:[0-9a-f]{2}){2,128}$/.test(hex)) return null;
  const id = Buffer.from(hex, 'hex').toString('utf8');
  return SAFE_DEVICE_ID_RE.test(id) ? id : null;
}

function parseCookieValue(value) {
  if (typeof value !== 'string') return null;
  const at = value.indexOf('.');
  if (at <= 0) return null;
  const venueId = value.slice(0, at);
  const secret = value.slice(at + 1);
  if (!/^[0-9]{1,12}$/.test(venueId) || !SECRET_RE.test(secret)) return null;
  return { venue_id: venueId, secret };
}

/** Every reconnect key the request carries: [{ device_id, venue_id, secret }]. */
export function readReconnectKeys(req, onlyDeviceId = null) {
  const cookies = req?.cookies && typeof req.cookies === 'object' ? req.cookies : {};
  const out = [];
  for (const [name, value] of Object.entries(cookies)) {
    const deviceId = deviceIdFromCookieName(name);
    if (!deviceId || (onlyDeviceId && deviceId !== onlyDeviceId)) continue;
    const parsed = parseCookieValue(value);
    if (parsed) out.push({ device_id: deviceId, ...parsed });
    if (out.length >= MAX_COOKIES_READ) break;
  }
  return out;
}

/** The stored half of a display row's key: { h, at } or null. */
export function storedReconnectOf(telemetry) {
  const raw = telemetry && typeof telemetry === 'object' ? telemetry[TV_RECONNECT_TELEMETRY_KEY] : null;
  if (!raw || typeof raw !== 'object' || typeof raw.h !== 'string' || !/^[0-9a-f]{64}$/.test(raw.h)) return null;
  const at = Date.parse(String(raw.at || ''));
  return Number.isFinite(at) ? { h: raw.h, at } : null;
}

export function reconnectSecretMatches(secret, stored) {
  if (!stored || !SECRET_RE.test(String(secret || ''))) return false;
  const candidate = Buffer.from(hashReconnectSecret(secret), 'utf8');
  const expected = Buffer.from(stored.h, 'utf8');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function cookieDomainFor(req) {
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
  // One key for the direct origin and the World Hub proxy of the same pages.
  return host === 'smarter.poker' || host.endsWith('.smarter.poker') ? 'smarter.poker' : null;
}

function appendSetCookie(res, cookie) {
  const prev = res.getHeader('Set-Cookie');
  const list = Array.isArray(prev) ? prev : (prev ? [String(prev)] : []);
  res.setHeader('Set-Cookie', [...list, cookie]);
}

function buildCookie(req, deviceId, value, maxAge) {
  const domain = cookieDomainFor(req);
  const secure = domain || String(req?.headers?.['x-forwarded-proto'] || '').includes('https');
  return [
    `${cookieNameFor(deviceId)}=${value}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
    ...(domain ? [`Domain=${domain}`] : []),
  ].join('; ');
}

export function clearReconnectCookie(req, res, deviceId) {
  if (!deviceId || !SAFE_DEVICE_ID_RE.test(String(deviceId))) return;
  appendSetCookie(res, buildCookie(req, deviceId, '', 0));
}

/**
 * Called by the TV heartbeat with the telemetry it is about to write. When the
 * request already carries the key the row stores, nothing changes. Otherwise a
 * new key is minted: its hash goes into `telemetry` (written by the caller in
 * the same atomic heartbeat update) and the returned function sets the cookie
 * once that write has succeeded.
 */
export function ensureReconnectKey(req, { deviceId, venueId, telemetry, now = Date.now() }) {
  if (!deviceId || !SAFE_DEVICE_ID_RE.test(String(deviceId)) || !/^[0-9]{1,12}$/.test(String(venueId))) return null;
  const stored = storedReconnectOf(telemetry);
  const held = readReconnectKeys(req, deviceId).find((k) => String(k.venue_id) === String(venueId));
  if (held && reconnectSecretMatches(held.secret, stored)) return null;
  const secret = crypto.randomBytes(32).toString('base64url');
  telemetry[TV_RECONNECT_TELEMETRY_KEY] = { h: hashReconnectSecret(secret), at: new Date(now).toISOString() };
  return (res) => appendSetCookie(res, buildCookie(req, deviceId, `${venueId}.${secret}`, TV_RECONNECT_MAX_AGE_S));
}

/** Staff-facing copies of a display row never need the stored hash. */
export function withoutReconnect(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config;
  const tele = config.telemetry;
  if (!tele || typeof tele !== 'object' || !(TV_RECONNECT_TELEMETRY_KEY in tele)) return config;
  const { [TV_RECONNECT_TELEMETRY_KEY]: _omit, ...rest } = tele;
  return { ...config, telemetry: rest };
}

/** True when the room revoked this device at or after the key was issued. */
export function revokedSinceKey(revocationState, deviceId, keyIssuedAtMs) {
  const map = revocationState?.revoked_device_ids;
  if (!map || typeof map !== 'object' || !Object.prototype.hasOwnProperty.call(map, deviceId)) return false;
  const raw = map[deviceId];
  const ts = typeof raw === 'number' ? raw : Date.parse(String(raw));
  return !Number.isFinite(ts) || ts >= keyIssuedAtMs;
}
