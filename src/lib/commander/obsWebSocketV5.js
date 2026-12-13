/**
 * OBS Studio WebSocket v5 Protocol Helpers (Browser & Node Safe)
 *
 * Implements the official OBS WebSocket v5.x JSON protocol handshake:
 *   Server Hello (op 0) -> Client Identify (op 1) -> Server Identified (op 2)
 *   Client Request (op 6: GetStreamStatus) -> Server RequestResponse (op 7)
 *
 * Also builds exact transparent OBS Browser Source URLs for Club Commander
 * feature tables (/commander/displays/stream-overlay?venue_id=...&table=...&bg=transparent).
 */

export const OBS_WS_DEFAULT_URL = 'ws://127.0.0.1:4455';
export const OBS_WS_RPC_VERSION = 1;

export const OBS_OPCODE = Object.freeze({
  HELLO: 0,
  IDENTIFY: 1,
  IDENTIFIED: 2,
  REIDENTIFY: 3,
  EVENT: 5,
  REQUEST: 6,
  REQUEST_RESPONSE: 7,
});

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function sha256Base64(input) {
  const subtle = globalThis?.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new Error('Web Crypto API Is Unavailable For OBS Authentication');
  }
  const encoded = new TextEncoder().encode(String(input));
  const digest = await subtle.digest('SHA-256', encoded);
  return bytesToBase64(new Uint8Array(digest));
}

/**
 * Compute OBS WebSocket v5 authentication string:
 *   secret = base64(sha256(password + salt))
 *   auth   = base64(sha256(secret + challenge))
 */
export async function computeObsV5Auth(password, salt, challenge) {
  const pwd = String(password || '');
  const s = String(salt || '');
  const ch = String(challenge || '');
  if (!s || !ch) return '';
  const secret = await sha256Base64(pwd + s);
  return sha256Base64(secret + ch);
}

/** Build op 1 Identify payload for OBS WebSocket v5. */
export function buildObsIdentifyPayload({ rpcVersion = OBS_WS_RPC_VERSION, authentication = '' } = {}) {
  const d = {
    rpcVersion: Number.isFinite(Number(rpcVersion)) ? Number(rpcVersion) : OBS_WS_RPC_VERSION,
    // Minimal event subscription (Outputs = 64) to keep traffic tiny on venue LAN
    eventSubscriptions: 64,
  };
  if (authentication && typeof authentication === 'string') {
    d.authentication = authentication;
  }
  return { op: OBS_OPCODE.IDENTIFY, d };
}

/** Build op 6 GetStreamStatus request payload for OBS WebSocket v5. */
export function buildObsGetStreamStatusRequest(requestId = 'cmd-stream-status') {
  return {
    op: OBS_OPCODE.REQUEST,
    d: {
      requestType: 'GetStreamStatus',
      requestId: String(requestId || 'cmd-stream-status'),
    },
  };
}

/** Format milliseconds as HH:MM:SS. */
export function formatObsDurationMs(ms) {
  const safeMs = Number(ms);
  if (!Number.isFinite(safeMs) || safeMs <= 0) return '00:00:00';
  const totalSec = Math.floor(safeMs / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return [hrs, mins, secs].map((v) => String(v).padStart(2, '0')).join(':');
}

/**
 * Normalize OBS WebSocket v5 GetStreamStatus responseData into a safe UI snapshot.
 */
export function parseObsStreamStatus(responseData) {
  const d = responseData && typeof responseData === 'object' ? responseData : {};
  const durationMs = Number(d.outputDuration) || 0;
  const skippedFrames = Math.max(0, Math.round(Number(d.outputSkippedFrames) || 0));
  const totalFrames = Math.max(0, Math.round(Number(d.outputTotalFrames) || 0));
  const rawCongestion = Number(d.outputCongestion);
  const congestion = Number.isFinite(rawCongestion) ? Math.max(0, Math.min(1, rawCongestion)) : 0;
  const droppedPct = totalFrames > 0
    ? Number(((skippedFrames / totalFrames) * 100).toFixed(2))
    : 0;
  const rawTimecode = typeof d.outputTimecode === 'string' && d.outputTimecode.trim()
    ? d.outputTimecode.trim().split('.')[0]
    : formatObsDurationMs(durationMs);

  return {
    active: Boolean(d.outputActive),
    reconnecting: Boolean(d.outputReconnecting),
    timecode: rawTimecode,
    durationMs,
    bytes: Math.max(0, Number(d.outputBytes) || 0),
    skippedFrames,
    totalFrames,
    droppedPct,
    congestion,
  };
}

/**
 * Build the exact transparent OBS Browser Source URL for a feature table:
 *   /commander/displays/stream-overlay?venue_id=...&table=...&bg=transparent
 */
export function buildTransparentObsSourceUrl(
  origin,
  { venueId = '', tableNumber = '', tournamentId = '', bg = 'transparent', position = 'bottom' } = {}
) {
  const base = String(origin || 'https://commander.smarter.poker').replace(/\/+$/, '');
  const params = new URLSearchParams();
  if (venueId !== undefined && venueId !== null && String(venueId).trim() !== '') {
    params.set('venue_id', String(venueId).trim());
  }
  if (tableNumber !== undefined && tableNumber !== null && String(tableNumber).trim() !== '') {
    params.set('table', String(tableNumber).trim());
  }
  if (tournamentId && String(tournamentId).trim()) {
    params.set('tournamentId', String(tournamentId).trim());
  }
  params.set('bg', bg === 'chroma' ? 'chroma' : 'transparent');
  if (position === 'top') {
    params.set('position', 'top');
  }
  return `${base}/commander/displays/stream-overlay?${params.toString()}`;
}

export default {
  OBS_WS_DEFAULT_URL,
  OBS_WS_RPC_VERSION,
  OBS_OPCODE,
  computeObsV5Auth,
  buildObsIdentifyPayload,
  buildObsGetStreamStatusRequest,
  formatObsDurationMs,
  parseObsStreamStatus,
  buildTransparentObsSourceUrl,
};
