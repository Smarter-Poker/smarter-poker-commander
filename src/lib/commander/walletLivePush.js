// @ts-check
/**
 * Apple PassKit Web Service Protocol & Google Wallet Live Sync Helpers (Phase 3 - Item #2)
 *
 * Implements:
 *  - Constant-time `Authorization: ApplePass <token>` SHA-256 verification against
 *    `commander_wallet_pass_registrations.auth_token_hash` or deterministic member secret.
 *  - Pass serialNumber parsing (`<venueId>-<memberUuid>-v<cardVersion>`).
 *  - Apple PassKit route matching for catch-all `/api/wallet/v1/[...passkit]`.
 *  - Sanitized PassKit device log scrubber (strips tokens/PII, bounds length).
 *  - APNs / Google Wallet live push dispatcher (webhook or HTTP/2 APNs relay when configured,
 *    recording `last_pushed_at` audit state cleanly).
 */
import crypto from 'node:crypto';
import { deriveWalletPassAuthToken, hashWalletPassAuthToken } from './nativeWalletPass';

const SERIAL_RE = /^(\d+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-v(\d+)$/i;
const HEX_64_RE = /^[0-9a-f]{64}$/i;

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | null}
 */
export function resolveWalletPassAuthSecret(env = process.env) {
  const candidates = [
    env?.APPLE_WALLET_AUTH_SECRET,
    env?.COMMANDER_WALLET_PASS_SECRET,
    env?.COMMANDER_MEMBER_PASS_SECRET,
    env?.COMMANDER_STAFF_SESSION_SECRET,
  ];
  for (const c of candidates) {
    const trimmed = typeof c === 'string' ? c.trim() : '';
    if (trimmed.length >= 16) return trimmed;
  }
  return null;
}

/**
 * Extract `<token>` from `Authorization: ApplePass <token>` header.
 * @param {unknown} authHeader
 * @returns {string | null}
 */
export function parseApplePassAuthorizationHeader(authHeader) {
  if (typeof authHeader !== 'string') return null;
  const trimmed = authHeader.trim();
  const match = /^ApplePass\s+(\S+)$/i.exec(trimmed);
  if (!match) return null;
  const token = match[1].trim();
  return token.length >= 16 && token.length <= 256 ? token : null;
}

/**
 * Constant-time SHA-256 comparison between a presented `ApplePass <token>` and an
 * expected 64-char hex `auth_token_hash`. Never leaks timing or prefix length.
 * @param {unknown} presentedToken
 * @param {unknown} expectedHashHex
 * @returns {boolean}
 */
export function verifyApplePassTokenAgainstHash(presentedToken, expectedHashHex) {
  if (typeof presentedToken !== 'string' || presentedToken.trim().length < 16) return false;
  if (typeof expectedHashHex !== 'string' || !HEX_64_RE.test(expectedHashHex.trim())) return false;

  const actualHashHex = hashWalletPassAuthToken(presentedToken.trim());
  const aBuf = Buffer.from(actualHashHex.toLowerCase(), 'hex');
  const bBuf = Buffer.from(expectedHashHex.trim().toLowerCase(), 'hex');
  if (aBuf.length !== 32 || bBuf.length !== 32) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

/**
 * Verify `Authorization: ApplePass <token>` against either:
 *   1. A stored registration row's `auth_token_hash`, OR
 *   2. The deterministic HMAC token derived for `memberId` using `secret`.
 *
 * @param {{
 *   authorizationHeader?: unknown,
 *   storedAuthTokenHash?: string | null,
 *   memberId?: string | null,
 *   secret?: string | null,
 * }} params
 */
export function verifyApplePassRequestAuth({
  authorizationHeader,
  storedAuthTokenHash = null,
  memberId = null,
  secret = null,
}) {
  const token = parseApplePassAuthorizationHeader(authorizationHeader);
  if (!token) return { ok: false, token: null, tokenHash: null };

  const tokenHash = hashWalletPassAuthToken(token);
  if (storedAuthTokenHash && verifyApplePassTokenAgainstHash(token, storedAuthTokenHash)) {
    return { ok: true, token, tokenHash };
  }

  if (memberId && secret) {
    const derived = deriveWalletPassAuthToken(memberId, secret);
    const expectedHash = hashWalletPassAuthToken(derived);
    if (verifyApplePassTokenAgainstHash(token, expectedHash)) {
      return { ok: true, token, tokenHash };
    }
  }

  return { ok: false, token: null, tokenHash: null };
}

/**
 * Parse Commander pass serialNumber (`<venueId>-<memberUuid>-v<cardVersion>`).
 * @param {unknown} serialNumber
 */
export function parseWalletPassSerialNumber(serialNumber) {
  const raw = String(serialNumber || '').trim();
  const match = SERIAL_RE.exec(raw);
  if (!match) return null;
  const venueId = Number(match[1]);
  const cardVersion = Number(match[3]);
  if (!Number.isInteger(venueId) || venueId <= 0) return null;
  if (!Number.isInteger(cardVersion) || cardVersion <= 0) return null;
  return {
    venueId,
    memberId: match[2].toLowerCase(),
    cardVersion,
    serialNumber: `${venueId}-${match[2].toLowerCase()}-v${cardVersion}`,
  };
}

/**
 * Match Apple PassKit Web Service catch-all segments under `/api/wallet/v1/[...passkit]`.
 *
 * Official Apple PassKit paths (after `/v1/`):
 *  - `devices/:deviceLibraryId/registrations/:passTypeId/:serialNumber` (POST, DELETE)
 *  - `devices/:deviceLibraryId/registrations/:passTypeId` (GET)
 *  - `passes/:passTypeId/:serialNumber` (GET)
 *  - `log` (POST)
 */
/**
 * @param {Array<string> | string} [segments]
 */
export function matchApplePassKitRoute(segments = []) {
  const parts = (Array.isArray(segments) ? segments : [segments])
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  if (parts.length === 1 && parts[0] === 'log') {
    return { kind: 'log' };
  }

  if (parts.length === 3 && parts[0] === 'passes') {
    return {
      kind: 'get_pass',
      passTypeIdentifier: parts[1],
      serialNumber: parts[2],
    };
  }

  if (parts.length === 4 && parts[0] === 'devices' && parts[2] === 'registrations') {
    return {
      kind: 'list_registrations',
      deviceLibraryIdentifier: parts[1],
      passTypeIdentifier: parts[3],
    };
  }

  if (parts.length === 5 && parts[0] === 'devices' && parts[2] === 'registrations') {
    return {
      kind: 'device_registration',
      deviceLibraryIdentifier: parts[1],
      passTypeIdentifier: parts[3],
      serialNumber: parts[4],
    };
  }

  return null;
}

/**
 * Sanitize diagnostic entries submitted by Apple PassKit (`POST /v1/log`) so
 * tokens, Authorization headers, or excessive payloads are never logged.
 * @param {unknown} logs
 * @returns {Array<string>}
 */
export function sanitizePassKitLogEntries(logs) {
  if (!Array.isArray(logs)) return [];
  return logs.slice(0, 25).map((entry) =>
    String(entry ?? '')
      .replace(/ApplePass\s+\S+/gi, 'ApplePass [REDACTED]')
      .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 300)
  ).filter(Boolean);
}

/**
 * Dispatch live pass update notifications to configured APNs / Google Wallet
 * webhook relays (or queue via `last_pushed_at` when direct webhook URLs are unset).
 *
 * @param {{
 *   registrations?: Array<Record<string, any>>,
 *   member?: Record<string, any> | null,
 *   venueId?: number | string | null,
 *   reason?: string,
 *   env?: Record<string, string | undefined>,
 *   fetchImpl?: typeof globalThis.fetch,
 * }} params
 */
export async function dispatchWalletPassLiveNotifications({
  registrations = [],
  member = null,
  venueId = null,
  reason = 'pass_updated',
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  const safeReason = typeof reason === 'string' && reason.trim()
    ? reason.trim().slice(0, 80)
    : 'pass_updated';
  const apnsRelayUrl = typeof env?.APPLE_WALLET_APNS_WEBHOOK_URL === 'string'
    ? env.APPLE_WALLET_APNS_WEBHOOK_URL.trim()
    : '';
  const googlePatchUrl = typeof env?.GOOGLE_WALLET_PATCH_WEBHOOK_URL === 'string'
    ? env.GOOGLE_WALLET_PATCH_WEBHOOK_URL.trim()
    : '';
  const relaySecret = typeof env?.WALLET_PUSH_RELAY_SECRET === 'string'
    ? env.WALLET_PUSH_RELAY_SECRET.trim()
    : '';

  const regList = Array.isArray(registrations) ? registrations : [];
  const appleRegs = regList.filter((r) => r && r.platform === 'apple' && r.push_token);
  const googleRegs = regList.filter((r) => r && r.platform === 'google');

  let appleDispatched = 0;
  let googleDispatched = 0;
  let appleQueued = 0;
  let googleQueued = 0;

  if (appleRegs.length > 0) {
    if (apnsRelayUrl && typeof fetchImpl === 'function') {
      for (const reg of appleRegs) {
        try {
          const resp = await fetchImpl(apnsRelayUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(relaySecret ? { 'X-Wallet-Relay-Secret': relaySecret } : {}),
            },
            body: JSON.stringify({
              pushToken: reg.push_token,
              passTypeIdentifier: reg.pass_type_identifier,
              serialNumber: reg.serial_number,
              topic: reg.pass_type_identifier,
              reason: safeReason,
              payload: {},
            }),
          });
          if (resp && resp.ok) appleDispatched += 1;
          else appleQueued += 1;
        } catch {
          appleQueued += 1;
        }
      }
    } else {
      appleQueued = appleRegs.length;
    }
  }

  if (googleRegs.length > 0 || googlePatchUrl) {
    if (googlePatchUrl && typeof fetchImpl === 'function') {
      try {
        const resp = await fetchImpl(googlePatchUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(relaySecret ? { 'X-Wallet-Relay-Secret': relaySecret } : {}),
          },
          body: JSON.stringify({
            venue_id: venueId,
            member_id: member?.id || null,
            membership_tier: member?.membership_tier || 'standard',
            comp_balance: Number(member?.comp_balance) || 0,
            time_balance_minutes: Number(member?.time_balance_minutes) || 0,
            card_version: Number(member?.card_version) || 1,
            reason: safeReason,
          }),
        });
        if (resp && resp.ok) googleDispatched = Math.max(1, googleRegs.length);
        else googleQueued = googleRegs.length;
      } catch {
        googleQueued = googleRegs.length;
      }
    } else {
      googleQueued = googleRegs.length;
    }
  }

  return {
    reason: safeReason,
    apple_registered: appleRegs.length,
    apple_dispatched: appleDispatched,
    apple_queued: appleQueued,
    google_registered: googleRegs.length,
    google_dispatched: googleDispatched,
    google_queued: googleQueued,
    total_registrations: regList.length,
  };
}

/**
 * Load active Apple/Google Wallet registrations for a member (or user_id at venue),
 * record `last_pushed_at` only when registrations exist, and invoke
 * `dispatchWalletPassLiveNotifications` non-blockingly.
 *
 * @param {any} supabase
 * @param {{
 *   venueId?: number | string | null,
 *   member?: Record<string, any> | null,
 *   memberId?: string | null,
 *   playerId?: string | null,
 * }} params
 */
export async function loadWalletRegistrationsForPush(supabase, { venueId, member = null, memberId = null, playerId = null }) {
  if (!supabase || typeof supabase.from !== 'function' || !venueId) {
    return { member: null, registrations: [] };
  }
  let targetMember = member && member.id ? member : null;
  if (!targetMember && memberId) {
    const { data, error: memberByIdErr } = await supabase
      .from('commander_members')
      .select('id, venue_id, membership_tier, comp_balance, time_balance_minutes, card_version')
      .eq('venue_id', venueId)
      .eq('id', memberId)
      .maybeSingle();
    if (memberByIdErr) {
      console.warn('[walletLivePush] Member lookup by id failed:', memberByIdErr.message || memberByIdErr);
    } else if (data?.id) {
      targetMember = data;
    }
  }
  if (!targetMember && playerId) {
    const { data, error: memberByUserErr } = await supabase
      .from('commander_members')
      .select('id, venue_id, membership_tier, comp_balance, time_balance_minutes, card_version')
      .eq('venue_id', venueId)
      .eq('user_id', playerId)
      .limit(1)
      .maybeSingle();
    if (memberByUserErr) {
      console.warn('[walletLivePush] Member lookup by user_id failed:', memberByUserErr.message || memberByUserErr);
    } else if (data?.id) {
      targetMember = data;
    }
  }
  if (!targetMember?.id) {
    return { member: null, registrations: [] };
  }
  const { data: regs, error: regsErr } = await supabase
    .from('commander_wallet_pass_registrations')
    .select('id, venue_id, member_id, platform, pass_type_identifier, serial_number, push_token')
    .eq('venue_id', venueId)
    .eq('member_id', targetMember.id)
    .limit(50);
  if (regsErr) {
    console.warn('[walletLivePush] Wallet registrations lookup failed:', regsErr.message || regsErr);
    return { member: targetMember, registrations: [] };
  }
  const regRows = Array.isArray(regs) ? regs : [];
  if (regRows.length > 0) {
    const nowIso = new Date().toISOString();
    const { error: touchErr } = await supabase
      .from('commander_wallet_pass_registrations')
      .update({ last_pushed_at: nowIso, updated_at: nowIso })
      .eq('venue_id', venueId)
      .eq('member_id', targetMember.id);
    if (touchErr) {
      console.warn('[walletLivePush] Wallet last_pushed_at update failed:', touchErr.message || touchErr);
    }
  }
  return { member: targetMember, registrations: regRows };
}
