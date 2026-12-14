/**
 * Counter Screen pairing (server only, 2026-12-13).
 *
 * A counter iPad (pages/commander/desk-display.js) is paired to ONE staff
 * desk of ONE room. Nobody signs in on the iPad. Instead:
 *
 *   1. Staff in Add Member press "Pair Counter Screen". A staff session of
 *      the room asks POST /api/commander/desk-display/pair for a code. The
 *      code is 6 characters, single-use, and expires after 10 minutes.
 *   2. The iPad types the code into /commander/desk-display, which calls
 *      POST /api/commander/desk-display/device { action: 'claim' }. The code
 *      is burned and the iPad receives a signed desk-display token bound to
 *      the room, the desk and a fresh random pairing id.
 *   3. Both sides derive the realtime topic from a channel key, an HMAC of
 *      the room and that pairing id. The server hands it only to a staff
 *      session of the room and to the token holder, so knowing (or
 *      guessing) a pair code never lets anyone listen in.
 *   4. Unpair removes the pairing record. The iPad's token is then refused by
 *      the status check it runs every 30 seconds, it forgets the token, and
 *      the desk never sends to that pairing's topic again.
 *
 * State lives in commander_venue_settings.desk_customization.desk_display:
 *   { pending: { CODE: { desk_id, desk_label, expires_at } },
 *     devices: { pairing_id: { desk_id, desk_label, paired_at } } }
 * and is only written through patchDeskKeyIfUnchanged (one key, compared on
 * the version that was read), the same way the floor device credential is.
 *
 * Token: 'dd1.' + base64url(JSON payload) + '.' + base64url(HMAC-SHA256),
 * signed with a subkey of the staff-session secret (auth.js
 * deriveSessionSubkey), so there is no second secret to store. It fails
 * closed: anything that does not parse or verify is refused.
 */
import crypto from 'crypto';
import { deriveSessionSubkey } from './auth';

export const DESK_DISPLAY_STATE_KEY = 'desk_display';
export const DESK_DISPLAY_TOKEN_HEADER = 'x-desk-display-token';
export const DESK_PAIR_CODE_TTL_MS = 10 * 60 * 1000;
export const DESK_DISPLAY_TOKEN_TTL_MS = 180 * 24 * 60 * 60 * 1000;
export const DESK_PAIR_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const DESK_PAIR_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
export const DESK_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const PAIRING_ID_RE = /^[a-f0-9]{32}$/;
const TOKEN_PREFIX = 'dd1.';
const TOKEN_SUBKEY = 'desk-display-token-v1';
const CHANNEL_SUBKEY = 'desk-display-channel-v1';
const MAX_TOKEN_LENGTH = 600;
const MAX_PENDING = 50;
const MAX_DEVICES = 100;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function normalizePairCode(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.toUpperCase().replace(/[\s-]+/g, '').trim();
  return DESK_PAIR_CODE_RE.test(clean) ? clean : null;
}

export function cleanDeskId(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return DESK_ID_RE.test(s) ? s : null;
}

export function cleanDeskLabel(raw) {
  const s = typeof raw === 'string' ? raw.replace(/[\x00-\x1f\x7f<>]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return s.slice(0, 40) || 'Front Desk';
}

export function generatePairCode() {
  // An all-digit code would be read as an array index in the claim lookup
  // (desk_customization->desk_display->pending->123456), so never issue one.
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i += 1) code += DESK_PAIR_CODE_ALPHABET[crypto.randomInt(DESK_PAIR_CODE_ALPHABET.length)];
    if (/[A-Z]/.test(code)) return code;
  }
}

export function generatePairingId() {
  return crypto.randomBytes(16).toString('hex');
}

/** The stored state, cleaned, with expired codes and malformed entries dropped. */
export function normalizeDeskDisplayState(raw, now = Date.now()) {
  const src = isPlainObject(raw) ? raw : {};
  const pending = {};
  const pendingEntries = isPlainObject(src.pending) ? Object.entries(src.pending) : [];
  for (const [code, rec] of pendingEntries) {
    if (!DESK_PAIR_CODE_RE.test(code) || !isPlainObject(rec)) continue;
    const deskId = cleanDeskId(rec.desk_id);
    const exp = Number(rec.expires_at);
    if (!deskId || !Number.isFinite(exp) || exp <= now) continue;
    pending[code] = { desk_id: deskId, desk_label: cleanDeskLabel(rec.desk_label), expires_at: exp };
  }
  const devices = {};
  const deviceEntries = isPlainObject(src.devices) ? Object.entries(src.devices) : [];
  for (const [pairingId, rec] of deviceEntries) {
    if (!PAIRING_ID_RE.test(pairingId) || !isPlainObject(rec)) continue;
    const deskId = cleanDeskId(rec.desk_id);
    const pairedAt = Number(rec.paired_at);
    if (!deskId || !Number.isFinite(pairedAt)) continue;
    if (now - pairedAt > DESK_DISPLAY_TOKEN_TTL_MS) continue;
    devices[pairingId] = { desk_id: deskId, desk_label: cleanDeskLabel(rec.desk_label), paired_at: pairedAt };
  }
  return { pending, devices };
}

/** Staff: issue a fresh code for one desk (any earlier unused code for that desk is dropped). */
export function createPendingCode(rawState, { deskId, deskLabel, now = Date.now(), code = generatePairCode() } = {}) {
  const desk = cleanDeskId(deskId);
  if (!desk) return { error: 'INVALID_DESK' };
  if (!DESK_PAIR_CODE_RE.test(code) || !/[A-Z]/.test(code)) return { error: 'INVALID_CODE' };
  const state = normalizeDeskDisplayState(rawState, now);
  for (const [c, rec] of Object.entries(state.pending)) {
    if (rec.desk_id === desk) delete state.pending[c];
  }
  if (state.pending[code]) return { error: 'CODE_COLLISION' };
  if (Object.keys(state.pending).length >= MAX_PENDING) return { error: 'TOO_MANY_CODES' };
  const expiresAt = now + DESK_PAIR_CODE_TTL_MS;
  state.pending[code] = { desk_id: desk, desk_label: cleanDeskLabel(deskLabel), expires_at: expiresAt };
  return { state, code, expires_at: expiresAt };
}

/**
 * iPad: redeem a code. Burns it, replaces any iPad already paired to the
 * same desk, and records the new pairing.
 */
export function claimPendingCode(rawState, rawCode, { now = Date.now(), pairingId = generatePairingId() } = {}) {
  const code = normalizePairCode(rawCode);
  if (!code) return { error: 'INVALID_CODE' };
  const state = normalizeDeskDisplayState(rawState, now);
  const rec = state.pending[code];
  if (!rec) return { error: 'CODE_NOT_FOUND' };
  if (!PAIRING_ID_RE.test(pairingId)) return { error: 'INVALID_PAIRING' };
  delete state.pending[code];
  for (const [pid, dev] of Object.entries(state.devices)) {
    if (dev.desk_id === rec.desk_id) delete state.devices[pid];
  }
  if (Object.keys(state.devices).length >= MAX_DEVICES) {
    const oldest = Object.entries(state.devices).sort((a, b) => a[1].paired_at - b[1].paired_at)[0];
    if (oldest) delete state.devices[oldest[0]];
  }
  const device = { desk_id: rec.desk_id, desk_label: rec.desk_label, paired_at: now };
  state.devices[pairingId] = device;
  return { state, pairing_id: pairingId, device };
}

/** Staff: unpair (revoke) every iPad and unused code of one desk. */
export function unpairDesk(rawState, deskId, now = Date.now()) {
  const desk = cleanDeskId(deskId);
  if (!desk) return { error: 'INVALID_DESK' };
  const state = normalizeDeskDisplayState(rawState, now);
  let removed = 0;
  for (const [pid, dev] of Object.entries(state.devices)) {
    if (dev.desk_id === desk) { delete state.devices[pid]; removed += 1; }
  }
  for (const [c, rec] of Object.entries(state.pending)) {
    if (rec.desk_id === desk) delete state.pending[c];
  }
  return { state, removed };
}

/** What the staff desk sees about its own counter screen. */
export function deskStatus(rawState, deskId, venueId, now = Date.now()) {
  const desk = cleanDeskId(deskId);
  const state = normalizeDeskDisplayState(rawState, now);
  if (!desk) return { paired: false, pending: null };
  const pairedEntry = Object.entries(state.devices)
    .filter(([, dev]) => dev.desk_id === desk)
    .sort((a, b) => b[1].paired_at - a[1].paired_at)[0] || null;
  const pendingEntry = Object.entries(state.pending).find(([, rec]) => rec.desk_id === desk) || null;
  return {
    paired: Boolean(pairedEntry),
    desk_label: pairedEntry ? pairedEntry[1].desk_label : (pendingEntry ? pendingEntry[1].desk_label : null),
    paired_at: pairedEntry ? new Date(pairedEntry[1].paired_at).toISOString() : null,
    channel_key: pairedEntry ? deskChannelKey(venueId, pairedEntry[0]) : null,
    pending: pendingEntry ? { code: pendingEntry[0], expires_at: new Date(pendingEntry[1].expires_at).toISOString() } : null,
  };
}

/** The realtime topic key for one pairing. Only the server can compute it. */
export function deskChannelKey(venueId, pairingId) {
  if (!PAIRING_ID_RE.test(String(pairingId || ''))) throw new Error('[desk-display] pairing id required');
  return crypto.createHmac('sha256', deriveSessionSubkey(CHANNEL_SUBKEY))
    .update(`${String(venueId)}|${pairingId}`)
    .digest('base64url')
    .slice(0, 32);
}

function signPart(payloadPart) {
  return crypto.createHmac('sha256', deriveSessionSubkey(TOKEN_SUBKEY)).update(payloadPart).digest('base64url');
}

export function signDeskDisplayToken({ venueId, deskId, pairingId, pairedAt, now = Date.now() }) {
  const desk = cleanDeskId(deskId);
  if (venueId === undefined || venueId === null || String(venueId).trim() === '') throw new Error('[desk-display] venue required');
  if (!desk) throw new Error('[desk-display] desk required');
  if (!PAIRING_ID_RE.test(String(pairingId || ''))) throw new Error('[desk-display] pairing id required');
  const payload = { v: 1, vn: String(venueId), k: desk, d: pairingId, p: Number(pairedAt), i: now, e: now + DESK_DISPLAY_TOKEN_TTL_MS };
  const part = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${TOKEN_PREFIX}${part}.${signPart(part)}`;
}

/** { ok: true, payload } or { ok: false, code } - never throws. */
export function verifyDeskDisplayToken(raw, now = Date.now()) {
  const bad = { ok: false, code: 'INVALID_DESK_DISPLAY_TOKEN' };
  if (typeof raw !== 'string') return bad;
  const token = raw.trim();
  if (!token || token.length > MAX_TOKEN_LENGTH || !token.startsWith(TOKEN_PREFIX)) return bad;
  const parts = token.slice(TOKEN_PREFIX.length).split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return bad;
  let expected;
  try {
    expected = signPart(parts[0]);
  } catch {
    return { ok: false, code: 'SIGNING_UNAVAILABLE' };
  }
  const a = Buffer.from(parts[1], 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return bad;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    return bad;
  }
  if (!isPlainObject(payload) || payload.v !== 1) return bad;
  if (typeof payload.vn !== 'string' || !payload.vn) return bad;
  if (!cleanDeskId(payload.k) || !PAIRING_ID_RE.test(String(payload.d || ''))) return bad;
  if (!Number.isFinite(payload.i) || !Number.isFinite(payload.e) || !Number.isFinite(payload.p)) return bad;
  if (payload.i > now + MAX_CLOCK_SKEW_MS) return bad;
  if (payload.e - payload.i > DESK_DISPLAY_TOKEN_TTL_MS) return bad;
  if (payload.e <= now) return { ok: false, code: 'DESK_DISPLAY_TOKEN_EXPIRED' };
  return { ok: true, payload };
}

/** The pairing a verified token names is still on record (not unpaired or replaced). */
export function isTokenPairingActive(rawState, payload, now = Date.now()) {
  if (!payload) return false;
  const state = normalizeDeskDisplayState(rawState, now);
  const dev = state.devices[payload.d];
  return Boolean(dev && dev.desk_id === payload.k && dev.paired_at === payload.p);
}
