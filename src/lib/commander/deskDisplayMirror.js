/**
 * Customer-Facing Counter Screen mirror (client-safe, no node:crypto).
 *
 * WHY THIS FILE EXISTS
 * Staff used to turn the back-office screen around so a player could check
 * the spelling of their name or sign the waiver, which showed them every
 * other member's data. A counter iPad is now paired to one staff desk
 * (pages/commander/desk-display.js) and this module is the only wire between
 * the two screens.
 *
 * PRIVACY: two strict allowlists, applied on BOTH send and receive.
 *  - sanitizeDeskSnapshot (desk -> counter): only the player's own name,
 *    email and phone, the plan they are buying and its price, the waiver
 *    text, and the finished member card link. Every other key is dropped,
 *    so ID numbers, dates of birth, addresses, ID image paths, staff names,
 *    other members and drawer totals can never cross, whatever the caller
 *    passes in.
 *  - sanitizeCustomerResponse (counter -> desk): a confirmation, a flagged
 *    correction, a PNG signature or a JPEG selfie. Nothing else.
 *
 * WHO CAN LISTEN
 * The realtime topic is NOT derived from the 6-character pair code. The
 * server (pages/api/desk-display/*) issues a channel key, an HMAC of the
 * venue and a random pairing id, only to a staff session of that venue and
 * to the iPad holding a signed desk-display token. Guessing a pair code
 * gives nothing: a code is single-use, lives 10 minutes, and only the device
 * that redeems it gets the key. Every new pairing gets a new pairing id, so
 * a new key, and an unpaired iPad's old key is never sent to again.
 *
 * TRANSPORTS
 *  1. BroadcastChannel (same browser, e.g. a second monitor on the desk PC)
 *  2. Supabase Realtime broadcast (`self: false`) for the iPad.
 * There is deliberately NO localStorage transport: it would leave the
 * player's contact details on the staff PC after the enrollment.
 */

const PAIR_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const DESK_PAIR_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
export const DESK_CHANNEL_KEY_RE = /^[A-Za-z0-9_-]{22,64}$/;

export const DESK_DISPLAY_MODES = Object.freeze(['idle', 'details', 'waiver', 'selfie', 'review', 'complete', 'checkin']);
export const DESK_RESPONSE_TYPES = Object.freeze([
  'hello',
  'details_confirmed',
  'details_flagged',
  'waiver_signed',
  'selfie_captured',
  'selfie_skipped',
]);
export const DESK_FLAG_FIELDS = Object.freeze(['first_name', 'last_name', 'email', 'phone']);

/** Exactly the keys that may leave the staff desk. */
export const DESK_SNAPSHOT_KEYS = Object.freeze([
  'mode',
  'venue_name',
  'club_logo_url',
  'session_nonce',
  'updated_at',
  'first_name',
  'last_name',
  'email',
  'phone',
  'plan_name',
  'plan_price',
  'total_due',
  'require_waiver',
  'waiver_version',
  'waiver_text',
  'waiver_signed',
  'selfie_photo_saved',
  'member_number',
  'digital_pass_url',
]);

/** Exactly the keys that may come back from the counter screen. */
export const DESK_RESPONSE_KEYS = Object.freeze([
  'type',
  'session_nonce',
  'flagged_fields',
  'correction_note',
  'waiver_accepted',
  'waiver_version',
  'waiver_signature',
  'selfie_photo',
  'sent_at',
]);

// Realtime broadcast messages stay well under the Supabase payload limit.
export const MAX_SIGNATURE_DATA_URL = 150000;
export const MAX_SELFIE_DATA_URL = 160000;

const MODE_SET = new Set(DESK_DISPLAY_MODES);
const RESPONSE_SET = new Set(DESK_RESPONSE_TYPES);
const FLAG_SET = new Set(DESK_FLAG_FIELDS);
const PNG_DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const JPEG_DATA_URL_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]+/g;
const NONCE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const EMAIL_SHAPE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MEMBER_NUMBER_RE = /^[A-Za-z0-9 _#.-]{1,40}$/;

function cleanString(raw, maxLen) {
  if (raw === null || raw === undefined) return '';
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  return String(raw).replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function cleanMoney(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1000000) return null;
  return Math.round(n * 100) / 100;
}

/**
 * Only https links on smarter.poker hosts, a public Supabase storage object
 * (club logos), or a same-origin Commander path. Never a private storage
 * path, a data: URL, or another site.
 */
function cleanSafeUrl(raw, maxLen = 500) {
  const s = cleanString(raw, maxLen);
  if (!s) return null;
  if (s.startsWith('/') && !s.startsWith('//')) {
    return /^\/(?:commander|images)\//.test(s) ? s : null;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (host === 'smarter.poker' || host.endsWith('.smarter.poker')) return u.toString();
    if (host.endsWith('.supabase.co') && u.pathname.startsWith('/storage/v1/object/public/')) {
      return u.toString();
    }
  } catch {
    // not a URL
  }
  return null;
}

function cleanPhone(raw) {
  const s = cleanString(raw, 32);
  return /^[0-9+().\s-]{0,32}$/.test(s) ? s : '';
}

function cleanEmail(raw) {
  const s = cleanString(raw, 254);
  if (!s) return '';
  return EMAIL_SHAPE_RE.test(s) ? s : '';
}

function cleanNonce(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return NONCE_RE.test(s) ? s : null;
}

function cleanIso(raw) {
  const s = cleanString(raw, 40);
  return s && Number.isFinite(Date.parse(s)) ? s : new Date().toISOString();
}

function randomBytesClient(length) {
  const out = new Uint8Array(length);
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  throw new Error('[deskDisplayMirror] secure random source unavailable');
}

function toHex(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

function makeMessageId() {
  return `${Date.now().toString(36)}-${toHex(randomBytesClient(8))}`;
}

/** A fresh per-enrollment nonce, so a late reply meant for an earlier player is ignored. */
export function makeDeskSessionNonce() {
  return toHex(randomBytesClient(12));
}

export function normalizeDeskPairCode(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const clean = String(raw).toUpperCase().replace(/[\s-]+/g, '').trim();
  return DESK_PAIR_CODE_RE.test(clean) ? clean : null;
}

/** Client-side code generator (tests and previews). The server mints real codes. */
export function generateDeskPairCode() {
  const bytes = randomBytesClient(6);
  let code = '';
  for (let i = 0; i < 6; i += 1) code += PAIR_CODE_ALPHABET[bytes[i] & 31];
  return code;
}

/**
 * Realtime topic for one pairing. Built from the server-issued channel key,
 * never from the pair code, so knowing a code does not let anyone listen.
 */
export function deskDisplayChannelName(venueId, channelKey) {
  const venueNum = Number(venueId);
  const key = typeof channelKey === 'string' ? channelKey.trim() : '';
  if (!Number.isInteger(venueNum) || venueNum <= 0 || !DESK_CHANNEL_KEY_RE.test(key)) return null;
  return `commander-desk-display-${venueNum}-${key}`;
}

const IDLE_PLAYER_FIELDS = Object.freeze({
  first_name: '',
  last_name: '',
  email: '',
  phone: '',
  plan_name: '',
  plan_price: null,
  total_due: null,
  require_waiver: false,
  waiver_version: '',
  waiver_text: '',
  waiver_signed: false,
  selfie_photo_saved: false,
  member_number: null,
  digital_pass_url: null,
});

/**
 * Desk -> counter allowlist. Builds a NEW object from named keys only.
 */
export function sanitizeDeskSnapshot(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawMode = cleanString(src.mode, 32).toLowerCase();
  const mode = MODE_SET.has(rawMode) ? rawMode : 'idle';
  const base = {
    mode,
    venue_name: cleanString(src.venue_name, 120),
    club_logo_url: cleanSafeUrl(src.club_logo_url),
    session_nonce: cleanNonce(src.session_nonce),
    updated_at: cleanIso(src.updated_at),
  };
  if (mode === 'idle') {
    // The welcome screen carries the club only. No player data at all.
    return { ...base, ...IDLE_PLAYER_FIELDS };
  }
  const memberNumber = cleanString(src.member_number, 40);
  return {
    ...base,
    first_name: cleanString(src.first_name, 100),
    last_name: cleanString(src.last_name, 100),
    email: cleanEmail(src.email),
    phone: cleanPhone(src.phone),
    plan_name: cleanString(src.plan_name, 80),
    plan_price: cleanMoney(src.plan_price),
    total_due: cleanMoney(src.total_due),
    require_waiver: src.require_waiver !== false,
    waiver_version: cleanString(src.waiver_version, 32) || 'v1',
    waiver_text: typeof src.waiver_text === 'string'
      ? src.waiver_text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, '').slice(0, 12000)
      : '',
    waiver_signed: src.waiver_signed === true,
    selfie_photo_saved: src.selfie_photo_saved === true,
    member_number: (mode === 'complete' || mode === 'checkin') && MEMBER_NUMBER_RE.test(memberNumber) ? memberNumber : null,
    digital_pass_url: (mode === 'complete' || mode === 'checkin') ? cleanSafeUrl(src.digital_pass_url) : null,
  };
}

/**
 * Counter -> desk allowlist. Unknown types and malformed images are dropped
 * (null), never coerced into something the desk would act on.
 */
export function sanitizeCustomerResponse(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const type = cleanString(src.type, 32).toLowerCase();
  if (!RESPONSE_SET.has(type)) return null;
  const out = {
    type,
    session_nonce: cleanNonce(src.session_nonce),
    flagged_fields: [],
    correction_note: '',
    waiver_accepted: false,
    waiver_version: null,
    waiver_signature: null,
    selfie_photo: null,
    sent_at: cleanIso(src.sent_at),
  };
  if (type === 'details_flagged') {
    const fields = Array.isArray(src.flagged_fields) ? src.flagged_fields : [];
    out.flagged_fields = [...new Set(fields.map((f) => cleanString(f, 20)).filter((f) => FLAG_SET.has(f)))];
    out.correction_note = cleanString(src.correction_note, 200);
    if (out.flagged_fields.length === 0 && !out.correction_note) return null;
  }
  if (type === 'waiver_signed') {
    const sig = typeof src.waiver_signature === 'string' ? src.waiver_signature.trim() : '';
    if (src.waiver_accepted !== true || !sig || sig.length > MAX_SIGNATURE_DATA_URL || !PNG_DATA_URL_RE.test(sig)) {
      return null;
    }
    out.waiver_accepted = true;
    out.waiver_version = cleanString(src.waiver_version, 32) || null;
    out.waiver_signature = sig;
  }
  if (type === 'selfie_captured') {
    const photo = typeof src.selfie_photo === 'string' ? src.selfie_photo.trim() : '';
    if (!photo || photo.length > MAX_SELFIE_DATA_URL || !JPEG_DATA_URL_RE.test(photo)) return null;
    out.selfie_photo = photo;
  }
  return out;
}

/**
 * A counter-screen signature as the waiver payload Add Member stores for its
 * own pad ({ data, contentType: 'image/png' }, see encodeWaiverSignatureCanvas),
 * or null when it is not a signed, accepted waiver of the version on the desk.
 */
export function counterSignatureToWaiverPayload(response, expectedVersion) {
  const r = sanitizeCustomerResponse(response);
  if (!r || r.type !== 'waiver_signed' || !r.waiver_accepted || !r.waiver_signature) return null;
  if ((r.waiver_version || 'v1') !== (expectedVersion || 'v1')) return null;
  return { data: r.waiver_signature, contentType: 'image/png' };
}

/** True when a reply belongs to the enrollment currently on the desk. */
export function responseMatchesSession(response, sessionNonce) {
  if (!response || !sessionNonce) return false;
  if (response.type === 'hello') return true;
  return response.session_nonce === sessionNonce;
}

export function createDeskDisplayChannel({ venueId, channelKey, supabase = null, onMessage, onStatus } = {}) {
  const channelName = deskDisplayChannelName(venueId, channelKey);
  if (!channelName) {
    throw new Error('Valid Venue And Channel Key Are Required');
  }

  const seenMsgIds = new Set();
  const rememberId = (id) => {
    if (!id) return true;
    if (seenMsgIds.has(id)) return false;
    seenMsgIds.add(id);
    if (seenMsgIds.size > 200) {
      const oldest = seenMsgIds.values().next().value;
      if (oldest !== undefined) seenMsgIds.delete(oldest);
    }
    return true;
  };

  let closed = false;
  const deliverIncoming = (envelope) => {
    if (closed || !envelope || typeof envelope !== 'object') return;
    if (envelope.msgId && !rememberId(String(envelope.msgId))) return;
    const event = String(envelope.event || '').trim();
    let payload = null;
    if (event === 'desk_snapshot') payload = sanitizeDeskSnapshot(envelope.payload);
    else if (event === 'customer_response') payload = sanitizeCustomerResponse(envelope.payload);
    if (!payload) return;
    if (typeof onMessage === 'function') {
      try {
        onMessage({ event, payload, channelName });
      } catch (err) {
        console.warn('[deskDisplayMirror] onMessage callback error:', err?.message || err);
      }
    }
  };

  let bc = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(channelName);
      bc.onmessage = (ev) => deliverIncoming(ev?.data);
    } catch {
      bc = null;
    }
  }

  let rtChannel = null;
  if (supabase && typeof supabase.channel === 'function') {
    try {
      rtChannel = supabase.channel(channelName, { config: { broadcast: { self: false } } });
      if (rtChannel && typeof rtChannel.on === 'function') {
        rtChannel
          .on('broadcast', { event: 'desk_snapshot' }, (msg) => deliverIncoming(msg?.payload))
          .on('broadcast', { event: 'customer_response' }, (msg) => deliverIncoming(msg?.payload));
      }
      if (rtChannel && typeof rtChannel.subscribe === 'function') {
        rtChannel.subscribe((status) => {
          if (typeof onStatus === 'function') {
            try { onStatus(String(status || '')); } catch { /* ignore */ }
          }
        });
      }
    } catch (err) {
      console.warn('[deskDisplayMirror] realtime channel setup warning:', err?.message || err);
      rtChannel = null;
    }
  }

  const send = (event, rawPayload) => {
    if (closed) return null;
    let sanitized = null;
    if (event === 'desk_snapshot') sanitized = sanitizeDeskSnapshot(rawPayload);
    else if (event === 'customer_response') sanitized = sanitizeCustomerResponse(rawPayload);
    if (!sanitized) return null;

    const msgId = makeMessageId();
    rememberId(msgId);
    const envelope = { msgId, event, payload: sanitized };

    if (bc) {
      try { bc.postMessage(envelope); } catch { /* closed */ }
    }
    if (rtChannel && typeof rtChannel.send === 'function') {
      try {
        const p = rtChannel.send({ type: 'broadcast', event, payload: envelope });
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch { /* disconnected */ }
    }
    return envelope;
  };

  const close = () => {
    if (closed) return;
    closed = true;
    if (bc) {
      try { bc.close(); } catch { /* ignore */ }
      bc = null;
    }
    if (rtChannel) {
      try {
        if (supabase && typeof supabase.removeChannel === 'function') supabase.removeChannel(rtChannel);
        else if (typeof rtChannel.unsubscribe === 'function') rtChannel.unsubscribe();
      } catch { /* ignore */ }
      rtChannel = null;
    }
  };

  return {
    channelName,
    send,
    sendSnapshot: (snapshot) => send('desk_snapshot', snapshot),
    sendCustomerResponse: (response) => send('customer_response', response),
    close,
  };
}
