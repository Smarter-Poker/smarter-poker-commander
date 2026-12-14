/**
 * Desk Keeps Working When The Internet Drops (2026-12-13).
 *
 * The front-desk actions that may wait for the internet: member check-in,
 * cash-only member enrollment and cash-only membership renewal (waitlist adds
 * already queue through resilientWrite). Each one is saved in the existing
 * IndexedDB queue (offlineQueue.js, scoped to venue + staff session) under a
 * client-made operation UUID that the server dedupes on, so a replay can
 * never charge or enroll twice.
 *
 * What never reaches device storage:
 *  - government ID numbers, issuing state, expiry and ID images (an offline
 *    enrollment saves without them and its notes ask staff to re-scan the ID);
 *  - employee PINs and signed PIN overrides (kept in this tab's memory only;
 *    if the tab was reloaded the item asks for the PIN again before syncing).
 * Enrollment contact details are sealed with AES-GCM; the key is a
 * non-extractable CryptoKey in its own IndexedDB database, deleted at sign-out
 * with the queue (commanderLogout.js).
 *
 * Card payments, refunds, voids and cash-outs are never queued: card
 * terminals and money leaving the cage must not be faked offline.
 *
 * This module is loaded on demand only (the first offline desk action, or a
 * replay of one), never on a page's first load.
 */
import { offlineWriteContext } from './offlineContext';
import {
  enqueueIdbMutation,
  rememberQueueSecret as rememberSecret,
  readQueueSecret as readSecret,
  forgetQueueSecret as forgetSecret,
  clearQueueSecrets as clearDeskSecrets,
} from './offlineQueue';

export const DESK_ROUTES = Object.freeze({
  member_checkin: '/api/commander/members/checkin',
  member_enroll: '/api/commander/members/enroll',
  membership_renew: '/api/commander/cashier/membership',
});

export const OFFLINE_BLOCKED_TEXT = 'Offline: Card Payments, Refunds, Voids And Cash-Outs Need The Internet. Nothing Was Charged.';
export const OFFLINE_CARD_TEXT = 'Offline: Card Payments Need The Internet. Take Cash Or Wait For The Connection.';
export const OFFLINE_ID_REQUIRED_TEXT = 'Offline: This Club Requires ID Images, So Enrollment Needs The Internet.';
export const OFFLINE_SIGN_IN_TEXT = 'Sign In Again, Then Changes Will Sync';
export const RESCAN_ID_NOTE = 'Re-Scan ID On Next Visit (Enrolled While Offline)';
export const DESK_NOTICE_EVENT = 'commander-offline-desk-notice';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Keys that must never be written to device storage, at any depth.
const FORBIDDEN_KEY_RE = /(pin|override|^id_(number|state|expiry|type|front|back|image|images|scan|barcode)|^front$|^back$|aamva|barcode|document|signature)/i;

export function isDeviceOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function newOperationId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** First name and last initial: enough for staff to recognise the row. */
export function shortName(first, last) {
  const f = String(first || '').trim();
  const l = String(last || '').trim();
  return [f, l ? `${l[0].toUpperCase()}.` : ''].filter(Boolean).join(' ') || 'Member';
}

/** Copy of a request body with every ID, PIN and override field removed. */
export function scrubForStorage(value) {
  if (Array.isArray(value)) return value.map(scrubForStorage);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_KEY_RE.test(k)) continue;
    if (k === 'photo_url' && typeof v === 'string' && !/^https:\/\//i.test(v)) continue;
    out[k] = scrubForStorage(v);
  }
  return out;
}

export function containsForbidden(value) {
  if (Array.isArray(value)) return value.some(containsForbidden);
  if (!value || typeof value !== 'object') return typeof value === 'string' && /^data:image\//i.test(value);
  return Object.entries(value).some(([k, v]) => FORBIDDEN_KEY_RE.test(k) || containsForbidden(v));
}

// Memory-only credentials live in offlineQueue.js (bound to the staff session).
export { rememberSecret, forgetSecret, clearDeskSecrets };
/** Staff re-enter their PIN for an item that lost it (tab reloaded). */
export function provideDeskPin(id, pin) {
  const clean = String(pin || '').replace(/\D/g, '');
  if (!/^\d{4,6}$/.test(clean)) return false;
  rememberSecret(id, { pin: clean });
  return true;
}

// ── Sealing contact details (AES-GCM, non-extractable key) ──
export const KEY_DB_NAME = 'commander_offline_keys_v1';
const KEY_STORE = 'keys';
const memoryKeys = new Map();

function subtle() {
  return typeof crypto !== 'undefined' && crypto.subtle ? crypto.subtle : null;
}
function idb() {
  return typeof indexedDB !== 'undefined' && indexedDB && typeof indexedDB.open === 'function' ? indexedDB : null;
}
function keyDbRequest(mode, fn) {
  const db = idb();
  if (!db) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    try {
      const open = db.open(KEY_DB_NAME, 1);
      open.onupgradeneeded = () => { try { open.result.createObjectStore(KEY_STORE); } catch { /* exists */ } };
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        const conn = open.result;
        try {
          const tx = conn.transaction(KEY_STORE, mode);
          const req = fn(tx.objectStore(KEY_STORE));
          tx.oncomplete = () => { conn.close(); resolve(req?.result); };
          tx.onerror = () => { conn.close(); resolve(undefined); };
        } catch { conn.close(); resolve(undefined); }
      };
    } catch { resolve(undefined); }
  });
}

async function sealingKey(create) {
  const context = offlineWriteContext();
  const s = subtle();
  if (!context || !s) return null;
  if (memoryKeys.has(context)) return memoryKeys.get(context);
  let key = await keyDbRequest('readonly', (store) => store.get(context));
  if (!key && create) {
    key = await s.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await keyDbRequest('readwrite', (store) => store.put(key, context));
  }
  if (key) memoryKeys.set(context, key);
  return key || null;
}

const toB64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
};
const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export async function sealDetails(obj) {
  const key = await sealingKey(true);
  if (!key) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return { v: 1, iv: toB64(iv), ct: toB64(ct) };
}

export async function unsealDetails(sealed) {
  try {
    const key = await sealingKey(false);
    if (!key || !sealed?.iv || !sealed?.ct) return null;
    const pt = await subtle().decrypt({ name: 'AES-GCM', iv: fromB64(sealed.iv) }, key, fromB64(sealed.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    return null;
  }
}

/** Forget sealing keys held in this tab (the IndexedDB copy is deleted at sign-out). */
export function clearSealingKeys() { memoryKeys.clear(); }

function notify(text, tone = 'queued') {
  if (typeof window === 'undefined') return;
  try { window.dispatchEvent(new CustomEvent(DESK_NOTICE_EVENT, { detail: { text, tone } })); } catch { /* ignore */ }
}

async function queue(kind, { operationId, body, label, secret, seal = false, idempotencyHeader }) {
  if (!offlineWriteContext()) return { ok: false, error: OFFLINE_SIGN_IN_TEXT };
  if (!UUID_RE.test(String(operationId || ''))) return { ok: false, error: 'Could Not Save This Offline' };
  const clean = scrubForStorage(body);
  let stored = clean;
  if (seal) {
    const sealed = await sealDetails(clean);
    if (!sealed) return { ok: false, error: 'This Device Cannot Save Member Details Offline Safely' };
    stored = { sealed };
  }
  if (containsForbidden(stored)) return { ok: false, error: 'Could Not Save This Offline' };
  const record = await enqueueIdbMutation({
    id: operationId,
    url: DESK_ROUTES[kind],
    method: 'POST',
    body: stored,
    headers: { 'Content-Type': 'application/json', [idempotencyHeader[0]]: idempotencyHeader[1] },
    idempotency_key: idempotencyHeader[1],
    action_type: kind,
    label,
    desk: { kind, sealed: Boolean(seal), secret: secret ? Object.keys(secret)[0] : null },
  });
  if (!record) return { ok: false, error: 'Could Not Save This Offline' };
  if (secret) rememberSecret(operationId, secret);
  notify(`Saved Offline: ${label}. Will Sync When Reconnected.`);
  return { ok: true, queued: true, id: operationId };
}

/** Member check-in / visit start. */
export function queueOfflineCheckin({ memberId, operationId = newOperationId(), name }) {
  return queue('member_checkin', {
    operationId,
    body: { member_id: memberId, operation_id: operationId },
    label: `Check In ${name || 'Member'}`,
    idempotencyHeader: ['X-Idempotency-Key', operationId],
  });
}

/**
 * Cash-only enrollment. `body` is the normal enroll request; ID fields and
 * PINs are removed before saving and the PIN is held in memory only.
 */
export async function queueOfflineEnrollment(body, { requireIdImages = false } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  if (String(b.payment_method || '').toLowerCase() !== 'cash') return { ok: false, error: OFFLINE_CARD_TEXT };
  if (requireIdImages) return { ok: false, error: OFFLINE_ID_REQUIRED_TEXT };
  const pin = String(b.staff_pin || '').trim();
  if (!/^\d{4,6}$/.test(pin)) return { ok: false, error: 'Enter Your Employee PIN To Confirm Payment' };
  const notes = [String(b.notes || '').trim(), RESCAN_ID_NOTE].filter(Boolean).join(' | ').slice(0, 2000);
  return queue('member_enroll', {
    operationId: b.operation_id,
    body: { ...b, notes },
    label: `Enroll ${shortName(b.first_name, b.last_name)}`,
    secret: { pin },
    seal: true,
    idempotencyHeader: ['Idempotency-Key', `membership_${b.operation_id}`],
  });
}

/** Cash-only membership renewal from the cashier. */
export function queueOfflineRenewal(body, { override = null, pin = null } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  if (String(b.payment_method || '').toLowerCase() !== 'cash') return Promise.resolve({ ok: false, error: OFFLINE_CARD_TEXT });
  const secret = override && override.sig ? { override } : (pin ? { pin: String(pin) } : null);
  if (!secret) return Promise.resolve({ ok: false, error: 'Enter Your Employee PIN To Confirm Payment' });
  return queue('membership_renew', {
    operationId: b.operation_id,
    body: b,
    label: `Renew ${String(b.player_name || 'Member').split(/\s+/).slice(0, 1).join('')}`,
    secret,
    idempotencyHeader: ['X-Idempotency-Key', `membership_${b.operation_id}`],
  });
}

async function readJsonSafe(res) {
  try { return await res.json(); } catch { return null; }
}

/**
 * Build the replay request for a queued desk item. Returns { init } to send,
 * or { hold, reason } to keep the item queued and show it as Needs Attention.
 */
export async function prepareDeskReplay(item, fetcher) {
  const desk = item?.desk || {};
  let body = item.body && typeof item.body === 'object' ? { ...item.body } : {};
  if (desk.sealed) {
    const opened = await unsealDetails(body.sealed);
    if (!opened) return { hold: 'unreadable', reason: 'Saved Details Could Not Be Opened On This Device. Re-Enter This At The Desk, Then Discard.' };
    body = opened;
  }
  const headers = { ...(item.headers || {}) };
  const secret = readSecret(item.id);
  if (desk.kind === 'member_enroll') {
    if (!secret?.pin) return { hold: 'needs_pin', reason: 'Enter The Employee PIN That Took The Cash To Sync This Enrollment.' };
    body.staff_pin = secret.pin;
  } else if (desk.secret || desk.kind === 'membership_renew') {
    let override = secret?.override || null;
    if (!override && secret?.pin) {
      const res = await fetcher('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: body.venue_id, pin_code: secret.pin, purpose: 'override' }),
      });
      const json = await readJsonSafe(res);
      const data = json?.data || json || {};
      if (!res?.ok || !data.valid || !data.staff?.sig) {
        forgetSecret(item.id);
        return { hold: 'needs_pin', reason: 'PIN Was Not Accepted. Enter It Again To Sync.' };
      }
      override = data.staff;
      rememberSecret(item.id, { override });
    }
    if (!override) return { hold: 'needs_pin', reason: 'Enter The Employee PIN That Took The Cash To Sync This Renewal.' };
    headers['x-staff-override'] = JSON.stringify(override);
    body.override_staff_session = override;
  }
  return { init: { method: item.method || 'POST', headers, body: JSON.stringify(body) } };
}
