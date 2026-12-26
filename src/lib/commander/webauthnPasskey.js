/**
 * FIDO2 / WebAuthn Hardware Passkeys (TouchID / FaceID / YubiKey) (#18)
 *
 * Pure Node `node:crypto` implementation (zero third-party WebAuthn dependencies):
 *  - Mints single-use 120s base64url challenges in `commander_webauthn_challenges`
 *  - Registers staff SPKI public keys (`ES256` P-256 / `RS256`) into `commander_staff_webauthn_credentials`
 *  - Verifies WebAuthn `authenticatorData` (32-byte RP ID SHA-256 hash, User Present `UP` bit 0x01,
 *    optional User Verified `UV` bit 0x04, strictly monotonic `signCount` clone detection when `> 0`)
 *    + `clientDataJSON` (`type === 'webauthn.get'`, exact single-use challenge, expected origin)
 *    + cryptographic ECDSA P-256 (ASN.1 DER & IEEE P1363) / RSASSA-PKCS1-v1_5 SHA-256 signature!
 */
import crypto from 'node:crypto';

export const WEBAUTHN_PURPOSES = Object.freeze([
  'register',
  'override',
  'cage_second_factor',
  'shift_handoff',
]);
export const WEBAUTHN_ALGORITHMS = Object.freeze(['ES256', 'RS256']);
export const WEBAUTHN_CHALLENGE_TTL_MS = 120 * 1000;

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;

export function decodeBase64Flexible(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input);
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  // Normalize standard base64 or base64url into a Buffer
  const b64url = trimmed.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (!/^[A-Za-z0-9_-]+$/.test(b64url)) return null;
  return Buffer.from(b64url, 'base64url');
}

export function toBase64Url(bufOrStr) {
  const buf = Buffer.isBuffer(bufOrStr)
    ? bufOrStr
    : bufOrStr instanceof Uint8Array
      ? Buffer.from(bufOrStr)
      : Buffer.from(String(bufOrStr || ''), 'utf8');
  return buf.toString('base64url');
}

/**
 * Parse and validate an SPKI public key (PEM or base64/base64url DER) and verify
 * it matches the declared WebAuthn algorithm (`ES256` -> EC P-256, `RS256` -> RSA).
 */
export function parseAndValidateSpkiPublicKey(publicKeySpki, algorithm = 'ES256') {
  const alg = String(algorithm || 'ES256').trim().toUpperCase();
  if (!WEBAUTHN_ALGORITHMS.includes(alg)) {
    return { ok: false, code: 'UNSUPPORTED_ALGORITHM', message: `Unsupported WebAuthn Algorithm: ${alg}` };
  }
  if (typeof publicKeySpki !== 'string' || !publicKeySpki.trim()) {
    return { ok: false, code: 'INVALID_PUBLIC_KEY', message: 'SPKI Public Key Is Required' };
  }
  const raw = publicKeySpki.trim();
  let keyObj;
  try {
    if (raw.includes('-----BEGIN PUBLIC KEY-----')) {
      keyObj = crypto.createPublicKey({ key: raw, format: 'pem', type: 'spki' });
    } else {
      const der = decodeBase64Flexible(raw);
      if (!der || der.length < 32) {
        return { ok: false, code: 'INVALID_PUBLIC_KEY', message: 'Invalid Base64 SPKI Public Key' };
      }
      keyObj = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    }
  } catch {
    return { ok: false, code: 'INVALID_PUBLIC_KEY', message: 'Could Not Parse SPKI Public Key' };
  }

  if (alg === 'ES256') {
    const curve = keyObj.asymmetricKeyDetails?.namedCurve;
    if (keyObj.asymmetricKeyType !== 'ec' || (curve && !['prime256v1', 'P-256', 'secp256r1'].includes(curve))) {
      return { ok: false, code: 'KEY_ALGORITHM_MISMATCH', message: 'ES256 Requires An ECDSA P-256 Public Key' };
    }
  } else if (alg === 'RS256') {
    if (keyObj.asymmetricKeyType !== 'rsa') {
      return { ok: false, code: 'KEY_ALGORITHM_MISMATCH', message: 'RS256 Requires An RSA Public Key' };
    }
  }

  const normalizedPem = keyObj.export({ format: 'pem', type: 'spki' }).toString().trim();
  return { ok: true, keyObject: keyObj, normalizedSpkiPem: normalizedPem, algorithm: alg };
}

function isAllowedOrigin(originStr, expectedOrigins) {
  if (typeof originStr !== 'string' || !originStr.trim()) return false;
  let parsed;
  try {
    parsed = new URL(originStr.trim());
  } catch {
    return false;
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !isLocal) return false;

  if (!expectedOrigins) return true;
  const list = (Array.isArray(expectedOrigins) ? expectedOrigins : [expectedOrigins])
    .map((o) => String(o || '').trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (list.length === 0) return true;
  return list.includes(parsed.origin);
}

export function resolveExpectedWebAuthnContext(req = null, overrides = {}) {
  const hostHeader = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim();
  const hostname = hostHeader.split(':')[0].trim();
  const rpId = overrides.expectedRpId
    || process.env.COMMANDER_WEBAUTHN_RP_ID
    || (hostname || 'commander.smarter.poker');

  const allowedOrigins = [];
  if (overrides.expectedOrigin) {
    if (Array.isArray(overrides.expectedOrigin)) allowedOrigins.push(...overrides.expectedOrigin);
    else allowedOrigins.push(overrides.expectedOrigin);
  } else {
    if (process.env.COMMANDER_PUBLIC_ORIGIN) allowedOrigins.push(process.env.COMMANDER_PUBLIC_ORIGIN);
    allowedOrigins.push('https://commander.smarter.poker', 'https://smarter.poker');
    if (hostHeader) {
      const proto = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(hostHeader) ? 'http' : 'https';
      allowedOrigins.push(`${proto}://${hostHeader}`);
    }
  }
  return { rpId, allowedOrigins };
}

/**
 * Pure cryptographic WebAuthn assertion verifier (`webauthn.get`).
 */
export function verifyWebAuthnAssertionCrypto({
  publicKeySpki,
  algorithm = 'ES256',
  prevSignCount = 0,
  authenticatorData,
  clientDataJSON,
  signature,
  expectedChallenge,
  expectedRpId = 'commander.smarter.poker',
  expectedOrigin = null,
  requireUserVerification = false,
} = {}) {
  const keyParsed = parseAndValidateSpkiPublicKey(publicKeySpki, algorithm);
  if (!keyParsed.ok) {
    return { valid: false, code: keyParsed.code, message: keyParsed.message };
  }

  const authDataBuf = decodeBase64Flexible(authenticatorData);
  const clientDataBuf = typeof clientDataJSON === 'string' && clientDataJSON.trim().startsWith('{')
    ? Buffer.from(clientDataJSON, 'utf8')
    : decodeBase64Flexible(clientDataJSON);
  const sigBuf = decodeBase64Flexible(signature);

  if (!authDataBuf || authDataBuf.length < 37) {
    return { valid: false, code: 'INVALID_AUTHENTICATOR_DATA', message: 'Authenticator Data Must Be At Least 37 Bytes' };
  }
  if (!clientDataBuf || clientDataBuf.length === 0) {
    return { valid: false, code: 'INVALID_CLIENT_DATA', message: 'ClientDataJSON Is Missing Or Unreadable' };
  }
  if (!sigBuf || sigBuf.length === 0) {
    return { valid: false, code: 'INVALID_SIGNATURE', message: 'Assertion Signature Is Missing' };
  }

  let clientData;
  try {
    clientData = JSON.parse(clientDataBuf.toString('utf8'));
  } catch {
    return { valid: false, code: 'INVALID_CLIENT_DATA_JSON', message: 'ClientDataJSON Is Not Valid JSON' };
  }

  if (!clientData || clientData.type !== 'webauthn.get') {
    return { valid: false, code: 'INVALID_CLIENT_DATA_TYPE', message: 'WebAuthn ClientData Type Must Be Webauthn.get' };
  }

  const givenChallengeBuf = decodeBase64Flexible(String(clientData.challenge || ''));
  const expectedChallengeBuf = decodeBase64Flexible(String(expectedChallenge || ''));
  if (
    !givenChallengeBuf
    || !expectedChallengeBuf
    || givenChallengeBuf.length !== expectedChallengeBuf.length
    || !crypto.timingSafeEqual(givenChallengeBuf, expectedChallengeBuf)
  ) {
    return { valid: false, code: 'CHALLENGE_MISMATCH', message: 'WebAuthn Challenge Does Not Match Issued Single-Use Challenge' };
  }

  if (!isAllowedOrigin(clientData.origin, expectedOrigin)) {
    return { valid: false, code: 'ORIGIN_MISMATCH', message: 'WebAuthn Origin Is Not Authorized For This Relying Party' };
  }

  const rpIdHash = authDataBuf.subarray(0, 32);
  const expectedRpIdHash = crypto.createHash('sha256').update(String(expectedRpId), 'utf8').digest();
  if (!crypto.timingSafeEqual(rpIdHash, expectedRpIdHash)) {
    return { valid: false, code: 'RP_ID_HASH_MISMATCH', message: 'WebAuthn RP ID SHA-256 Hash Mismatch' };
  }

  const flags = authDataBuf[32];
  const userPresent = (flags & FLAG_USER_PRESENT) !== 0;
  const userVerified = (flags & FLAG_USER_VERIFIED) !== 0;
  if (!userPresent) {
    return { valid: false, code: 'USER_NOT_PRESENT', message: 'Hardware Authenticator User Presence (UP) Flag Not Set' };
  }
  if (requireUserVerification && !userVerified) {
    return { valid: false, code: 'USER_VERIFICATION_REQUIRED', message: 'Biometric Or PIN User Verification (UV) Flag Required' };
  }

  const incomingSignCount = authDataBuf.readUInt32BE(33);
  const priorCount = Math.max(0, Number(prevSignCount) || 0);
  if ((priorCount > 0 || incomingSignCount > 0) && priorCount > 0 && incomingSignCount <= priorCount) {
    return {
      valid: false,
      code: 'CLONED_AUTHENTICATOR_DETECTED',
      message: `WebAuthn Authenticator Clone Alert: Incoming SignCount (${incomingSignCount}) Must Strictly Exceed Stored SignCount (${priorCount})`,
    };
  }

  const clientDataHash = crypto.createHash('sha256').update(clientDataBuf).digest();
  const signedBytes = Buffer.concat([authDataBuf, clientDataHash]);

  let sigOk = false;
  try {
    if (keyParsed.algorithm === 'ES256') {
      // Standard WebAuthn ECDSA signatures are ASN.1 DER; fallback to IEEE P1363 if exact 64-byte raw signature
      sigOk = crypto.verify('sha256', signedBytes, { key: keyParsed.keyObject, dsaEncoding: 'der' }, sigBuf);
      if (!sigOk && sigBuf.length === 64 && sigBuf[0] !== 0x30) {
        sigOk = crypto.verify('sha256', signedBytes, { key: keyParsed.keyObject, dsaEncoding: 'ieee-p1363' }, sigBuf);
      }
    } else {
      sigOk = crypto.verify('sha256', signedBytes, keyParsed.keyObject, sigBuf);
    }
  } catch {
    sigOk = false;
  }

  if (!sigOk) {
    return { valid: false, code: 'SIGNATURE_VERIFICATION_FAILED', message: 'Cryptographic Passkey Signature Verification Failed' };
  }

  const nextSignCount = incomingSignCount > priorCount ? incomingSignCount : priorCount;
  return {
    valid: true,
    sign_count: nextSignCount,
    user_present: userPresent,
    user_verified: userVerified,
    origin: clientData.origin,
  };
}

/**
 * Mint a single-use 120-second WebAuthn challenge row in `commander_webauthn_challenges`.
 */
export async function mintWebAuthnChallenge(
  supabase,
  { venueId, staffId = null, purpose = 'override', actionScope = null, nowMs = Date.now() } = {},
) {
  const vId = Number(venueId);
  if (!Number.isInteger(vId) || vId <= 0) {
    throw new Error('Valid Venue ID Required To Mint WebAuthn Challenge');
  }
  const cleanPurpose = String(purpose || 'override').trim().toLowerCase();
  if (!WEBAUTHN_PURPOSES.includes(cleanPurpose)) {
    throw new Error(`Invalid WebAuthn Purpose: ${cleanPurpose}`);
  }

  const challenge = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(nowMs + WEBAUTHN_CHALLENGE_TTL_MS).toISOString();

  const { data, error } = await supabase
    .from('commander_webauthn_challenges')
    .insert({
      challenge,
      venue_id: vId,
      staff_id: staffId || null,
      purpose: cleanPurpose,
      action_scope: actionScope ? String(actionScope).trim().slice(0, 120) : null,
      expires_at: expiresAt,
    })
    .select()
    .maybeSingle();

  if (error) throw error;
  return {
    id: data?.id || null,
    challenge,
    venue_id: vId,
    staff_id: staffId || null,
    purpose: cleanPurpose,
    action_scope: actionScope || null,
    expires_at: expiresAt,
    ttl_seconds: Math.round(WEBAUTHN_CHALLENGE_TTL_MS / 1000),
  };
}

/**
 * Atomically consume a single-use challenge from `commander_webauthn_challenges`.
 */
export async function consumeWebAuthnChallenge(
  supabase,
  { venueId, challenge, expectedPurpose = null, staffId = null, nowMs = Date.now() } = {},
) {
  const cleanChallenge = String(challenge || '').trim();
  if (!cleanChallenge) {
    return { ok: false, code: 'MISSING_CHALLENGE', message: 'WebAuthn Challenge Is Required' };
  }
  const { data: row, error } = await supabase
    .from('commander_webauthn_challenges')
    .select('*')
    .eq('challenge', cleanChallenge)
    .eq('venue_id', Number(venueId))
    .maybeSingle();

  if (error) throw error;
  if (!row) {
    return { ok: false, code: 'CHALLENGE_NOT_FOUND', message: 'WebAuthn Challenge Not Found For This Venue' };
  }
  if (row.consumed_at) {
    return { ok: false, code: 'CHALLENGE_ALREADY_CONSUMED', message: 'WebAuthn Challenge Was Already Used (Replay Blocked)' };
  }
  const expMs = Date.parse(row.expires_at);
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    return { ok: false, code: 'CHALLENGE_EXPIRED', message: 'WebAuthn Challenge Expired (>120s). Request A Fresh Challenge.' };
  }
  if (expectedPurpose && row.purpose !== expectedPurpose) {
    return { ok: false, code: 'CHALLENGE_PURPOSE_MISMATCH', message: `Challenge Issued For '${row.purpose}', Cannot Be Used For '${expectedPurpose}'` };
  }
  if (row.staff_id && staffId && String(row.staff_id) !== String(staffId)) {
    return { ok: false, code: 'CHALLENGE_STAFF_MISMATCH', message: 'WebAuthn Challenge Was Issued To A Different Staff Member' };
  }

  const nowIso = new Date(nowMs).toISOString();
  const { data: consumed, error: consumeErr } = await supabase
    .from('commander_webauthn_challenges')
    .update({ consumed_at: nowIso })
    .eq('id', row.id)
    .is('consumed_at', null)
    .select()
    .maybeSingle();

  if (consumeErr) throw consumeErr;
  if (!consumed) {
    return { ok: false, code: 'CHALLENGE_ALREADY_CONSUMED', message: 'WebAuthn Challenge Was Consumed Concurrently' };
  }
  return { ok: true, challengeRow: consumed };
}

/**
 * Register a new FIDO2 / WebAuthn credential SPKI public key for a staff member.
 */
export async function registerStaffWebAuthnCredential(
  supabase,
  {
    venueId,
    staffId,
    credentialId,
    publicKeySpki,
    algorithm = 'ES256',
    signCount = 0,
    transports = [],
    deviceLabel = 'Supervisor Passkey',
    challenge = null,
    clientDataJSON = null,
    expectedOrigin = null,
    nowMs = Date.now(),
  } = {},
) {
  const vId = Number(venueId);
  const cleanCredId = String(credentialId || '').trim();
  if (!Number.isInteger(vId) || vId <= 0 || !staffId) {
    return { ok: false, status: 400, code: 'MISSING_FIELDS', message: 'Venue ID And Staff ID Are Required' };
  }
  if (!cleanCredId || cleanCredId.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cleanCredId)) {
    return { ok: false, status: 400, code: 'INVALID_CREDENTIAL_ID', message: 'Credential ID Must Be Base64url-Encoded' };
  }

  const keyCheck = parseAndValidateSpkiPublicKey(publicKeySpki, algorithm);
  if (!keyCheck.ok) {
    return { ok: false, status: 400, code: keyCheck.code, message: keyCheck.message };
  }

  let resolvedChallenge = challenge ? String(challenge).trim() : '';
  if (clientDataJSON) {
    const cdBuf = typeof clientDataJSON === 'string' && clientDataJSON.trim().startsWith('{')
      ? Buffer.from(clientDataJSON, 'utf8')
      : decodeBase64Flexible(clientDataJSON);
    if (!cdBuf) {
      return { ok: false, status: 400, code: 'INVALID_CLIENT_DATA', message: 'Invalid Registration ClientDataJSON' };
    }
    let cd;
    try {
      cd = JSON.parse(cdBuf.toString('utf8'));
    } catch {
      return { ok: false, status: 400, code: 'INVALID_CLIENT_DATA_JSON', message: 'Malformed Registration ClientDataJSON' };
    }
    if (cd?.type !== 'webauthn.create') {
      return { ok: false, status: 400, code: 'INVALID_CLIENT_DATA_TYPE', message: 'Registration ClientData Type Must Be Webauthn.create' };
    }
    if (!isAllowedOrigin(cd.origin, expectedOrigin)) {
      return { ok: false, status: 400, code: 'ORIGIN_MISMATCH', message: 'WebAuthn Registration Origin Mismatch' };
    }
    if (resolvedChallenge && cd.challenge !== resolvedChallenge) {
      return { ok: false, status: 400, code: 'CHALLENGE_MISMATCH', message: 'Registration ClientData Challenge Mismatch' };
    }
    resolvedChallenge = String(cd.challenge || '');
  }

  if (!resolvedChallenge) {
    return { ok: false, status: 400, code: 'MISSING_CHALLENGE', message: 'Single-Use Registration Challenge Is Required' };
  }

  const consumed = await consumeWebAuthnChallenge(supabase, {
    venueId: vId,
    challenge: resolvedChallenge,
    expectedPurpose: 'register',
    staffId,
    nowMs,
  });
  if (!consumed.ok) {
    return { ok: false, status: 401, code: consumed.code, message: consumed.message };
  }

  const safeTransports = Array.isArray(transports)
    ? transports.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean).slice(0, 8)
    : [];
  const safeLabel = String(deviceLabel || 'Supervisor Passkey').trim().slice(0, 80) || 'Supervisor Passkey';
  const initialCount = Math.max(0, Math.floor(Number(signCount) || 0));

  const { data: inserted, error } = await supabase
    .from('commander_staff_webauthn_credentials')
    .insert({
      venue_id: vId,
      staff_id: staffId,
      credential_id: cleanCredId,
      public_key_spki: keyCheck.normalizedSpkiPem,
      algorithm: keyCheck.algorithm,
      sign_count: initialCount,
      transports: safeTransports,
      device_label: safeLabel,
      is_active: true,
    })
    .select('id, venue_id, staff_id, credential_id, algorithm, sign_count, transports, device_label, is_active, created_at')
    .maybeSingle();

  if (error) {
    if (String(error.code) === '23505') {
      return { ok: false, status: 409, code: 'CREDENTIAL_ALREADY_REGISTERED', message: 'This Passkey Credential Is Already Registered' };
    }
    throw error;
  }

  return { ok: true, credential: inserted };
}

/**
 * End-to-end stateful WebAuthn assertion verification against DB challenge + staff credential:
 *  1. Resolves active `commander_staff_webauthn_credentials` for `credential_id` & `venue_id`
 *  2. Extracts & atomically consumes single-use challenge in `commander_webauthn_challenges`
 *  3. Verifies active `commander_staff` row (and optional `requiredRoles`)
 *  4. Verifies RP ID hash, UP bit, monotonic `signCount`, origin, and ES256/RS256 signature
 *  5. Advances `sign_count` and stamps `last_used_at`
 */
export async function verifyStaffWebAuthnAssertion(
  supabase,
  {
    venueId,
    assertion,
    purpose = null,
    expectedRpId = 'commander.smarter.poker',
    expectedOrigin = null,
    requiredRoles = null,
    requireUserVerification = false,
    nowMs = Date.now(),
  } = {},
) {
  const vId = Number(venueId);
  if (!Number.isInteger(vId) || vId <= 0) {
    return { valid: false, status: 400, code: 'INVALID_VENUE_ID', message: 'Valid Venue ID Required' };
  }
  const payload = assertion && typeof assertion === 'object' ? assertion : null;
  if (!payload) {
    return { valid: false, status: 400, code: 'MISSING_ASSERTION', message: 'WebAuthn Assertion Payload Required' };
  }

  const credId = String(payload.credential_id || payload.credentialId || payload.id || '').trim();
  const authData = payload.authenticatorData || payload.authenticator_data || payload.response?.authenticatorData;
  const clientDataRaw = payload.clientDataJSON || payload.client_data_json || payload.response?.clientDataJSON;
  const signature = payload.signature || payload.response?.signature;

  if (!credId || !authData || !clientDataRaw || !signature) {
    return {
      valid: false,
      status: 400,
      code: 'INCOMPLETE_ASSERTION',
      message: 'WebAuthn Assertion Requires credential_id, authenticatorData, clientDataJSON, And Signature',
    };
  }

  const { data: cred, error: credErr } = await supabase
    .from('commander_staff_webauthn_credentials')
    .select('*')
    .eq('credential_id', credId)
    .eq('venue_id', vId)
    .eq('is_active', true)
    .maybeSingle();

  if (credErr) throw credErr;
  if (!cred) {
    return { valid: false, status: 401, code: 'CREDENTIAL_NOT_FOUND', message: 'Active Passkey Credential Not Found For This Venue' };
  }

  const cdBuf = typeof clientDataRaw === 'string' && clientDataRaw.trim().startsWith('{')
    ? Buffer.from(clientDataRaw, 'utf8')
    : decodeBase64Flexible(clientDataRaw);
  if (!cdBuf) {
    return { valid: false, status: 400, code: 'INVALID_CLIENT_DATA', message: 'Unreadable ClientDataJSON' };
  }
  let cdParsed;
  try {
    cdParsed = JSON.parse(cdBuf.toString('utf8'));
  } catch {
    return { valid: false, status: 400, code: 'INVALID_CLIENT_DATA_JSON', message: 'Malformed ClientDataJSON' };
  }

  const challengeStr = String(cdParsed?.challenge || '').trim();
  const consumed = await consumeWebAuthnChallenge(supabase, {
    venueId: vId,
    challenge: challengeStr,
    expectedPurpose: purpose,
    staffId: cred.staff_id,
    nowMs,
  });
  if (!consumed.ok) {
    return { valid: false, status: 401, code: consumed.code, message: consumed.message };
  }

  const { data: staffRow, error: staffErr } = await supabase
    .from('commander_staff')
    .select('id, venue_id, display_name, role, is_active, permissions')
    .eq('id', cred.staff_id)
    .eq('venue_id', vId)
    .maybeSingle();

  if (staffErr) throw staffErr;
  if (!staffRow || staffRow.is_active === false) {
    return { valid: false, status: 403, code: 'STAFF_INACTIVE', message: 'Passkey Owner Is No Longer Active Staff At This Venue' };
  }

  if (Array.isArray(requiredRoles) && requiredRoles.length > 0) {
    const roleLower = String(staffRow.role || '').toLowerCase();
    if (!requiredRoles.map((r) => String(r).toLowerCase()).includes(roleLower)) {
      return {
        valid: false,
        status: 403,
        code: 'INSUFFICIENT_ROLE',
        message: 'Passkey Holder Does Not Have Required Supervisor/Manager Role For This Action',
      };
    }
  }

  const cryptoCheck = verifyWebAuthnAssertionCrypto({
    publicKeySpki: cred.public_key_spki,
    algorithm: cred.algorithm || 'ES256',
    prevSignCount: Number(cred.sign_count) || 0,
    authenticatorData: authData,
    clientDataJSON: clientDataRaw,
    signature,
    expectedChallenge: challengeStr,
    expectedRpId,
    expectedOrigin,
    requireUserVerification,
  });

  if (!cryptoCheck.valid) {
    return {
      valid: false,
      status: cryptoCheck.code === 'CLONED_AUTHENTICATOR_DETECTED' ? 403 : 401,
      code: cryptoCheck.code,
      message: cryptoCheck.message,
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  const { error: updErr } = await supabase
    .from('commander_staff_webauthn_credentials')
    .update({
      sign_count: cryptoCheck.sign_count,
      last_used_at: nowIso,
    })
    .eq('id', cred.id)
    .eq('venue_id', vId);

  if (updErr) {
    console.warn('[webauthnPasskey] sign_count update warning:', updErr.message || updErr);
  }

  return {
    valid: true,
    staff: staffRow,
    credential_id: cred.credential_id,
    device_label: cred.device_label,
    sign_count: cryptoCheck.sign_count,
    purpose: consumed.challengeRow?.purpose || purpose || 'override',
    action_scope: consumed.challengeRow?.action_scope || null,
    verified_at: nowIso,
  };
}

export default {
  WEBAUTHN_PURPOSES,
  WEBAUTHN_ALGORITHMS,
  WEBAUTHN_CHALLENGE_TTL_MS,
  decodeBase64Flexible,
  toBase64Url,
  parseAndValidateSpkiPublicKey,
  resolveExpectedWebAuthnContext,
  verifyWebAuthnAssertionCrypto,
  mintWebAuthnChallenge,
  consumeWebAuthnChallenge,
  registerStaffWebAuthnCredential,
  verifyStaffWebAuthnAssertion,
};
