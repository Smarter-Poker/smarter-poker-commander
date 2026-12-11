/**
 * Staff two-factor (authenticator app) for Club Commander - 2026-12-11.
 *
 * The cage and staff routes call `guardCageSecondFactor` / `guardStaffSecondFactor`
 * (src/lib/commander/auth.js). When the role's row in
 * public.staff_second_factor_policy is ON (commander_owner, commander_manager,
 * commander_cashier; all installed OFF), a request is refused 403
 * SECOND_FACTOR_REQUIRED unless its Authorization bearer is the staff row's
 * linked Smarter.Poker account AND that JWT says aal = 'aal2'. Supabase puts
 * aal2 in the JWT only after an authenticator (TOTP) code verifies, and no
 * Commander screen could enrol one or confirm a code, so no row could be
 * turned on without locking every one of those staff out.
 *
 * This file is the whole client-side factor logic, with no React in it:
 *   - the factor steps (find a verified TOTP factor, enrol, challenge, verify),
 *     the same shape Club Arena uses (src/lib/secondFactor/totp.ts there);
 *   - `retryAfterSecondFactor`, which commanderFetch runs on a refusal: ask
 *     once, and only after a code verifies send the same request again exactly
 *     once with the aal2 token in its Authorization header. That header is how
 *     aal2 reaches the gate: the staff session (x-staff-session) is never
 *     re-signed for it (CLAUDE.md 3.3).
 *
 * Secrets: the authenticator secret lives in Supabase Auth. `enroll` returns it
 * once so the person can scan or type it; it is shown in the dialog and never
 * stored, logged or sent anywhere else. supabase-js saves the aal2 session
 * itself inside `mfa.verify` (storage key smarter-poker-auth, which
 * clientAuth.getToken reads first).
 */

export const SECOND_FACTOR_CODE = 'SECOND_FACTOR_REQUIRED';
export const CODE_LENGTH = 6;

/** A Commander refusal body from the second-factor gate. */
export function isSecondFactorRefusalBody(body) {
  return Boolean(body && typeof body === 'object' && body.error && body.error.code === SECOND_FACTOR_CODE);
}

export function normalizeCode(input) {
  return String(input || '').replace(/\D+/g, '').slice(0, CODE_LENGTH);
}

export function groupSecret(secret) {
  return (String(secret || '').match(/.{1,4}/g) || []).join(' ');
}

/**
 * supabase-js hands the QR back as `data:image/svg+xml;utf-8,<svg ...>` with
 * the SVG unescaped; a `#` colour inside it would end the URL at a fragment
 * and the image would not draw. Re-encode it so it always draws.
 */
export function qrImageSrc(qr) {
  const s = String(qr || '');
  const m = s.match(/^data:image\/svg\+xml;utf-8,([\s\S]*)$/);
  const raw = m ? m[1] : s;
  if (raw.trimStart().startsWith('<')) return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}`;
  return s;
}

export async function findVerifiedTotpFactor(mfa) {
  const { data, error } = await mfa.listFactors();
  if (error) throw new Error(error.message || 'Could Not Read Your Two-Factor Status');
  const all = (data && data.all) || [];
  return all.find((f) => f.factor_type === 'totp' && f.status === 'verified') || null;
}

/** A half-finished earlier attempt is removed first (an unverified factor needs no aal2 to remove). */
export async function startTotpEnrolment(mfa, now = Date.now) {
  const { data: listed } = await mfa.listFactors();
  for (const f of (listed && listed.all) || []) {
    if (f.factor_type === 'totp' && f.status !== 'verified') await mfa.unenroll({ factorId: f.id });
  }
  const { data, error } = await mfa.enroll({
    factorType: 'totp',
    friendlyName: `Club Commander ${new Date(now()).toISOString()}`,
    issuer: 'Smarter.Poker',
  });
  if (error || !data || !data.id || !data.totp || !data.totp.secret) {
    throw new Error((error && error.message) || 'Two-Factor Setup Could Not Start');
  }
  return { factorId: data.id, qrCode: data.totp.qr_code || '', secret: data.totp.secret };
}

/** ok:true carries the aal2 access token; a wrong code is ok:false and nothing else happens. */
export async function verifyTotpCode(mfa, factorId, rawCode) {
  const code = normalizeCode(rawCode);
  if (code.length !== CODE_LENGTH) {
    return { ok: false, message: 'Enter The 6 Digit Code From Your Authenticator App' };
  }
  const { data: challenge, error: challengeError } = await mfa.challenge({ factorId });
  if (challengeError || !challenge || !challenge.id) {
    return { ok: false, message: 'Could Not Start The Check. Try Again.' };
  }
  const { data, error } = await mfa.verify({ factorId, challengeId: challenge.id, code });
  if (error || !data || !data.access_token) {
    return { ok: false, message: 'That Code Did Not Match. Check Your App And Try Again.' };
  }
  return { ok: true, accessToken: data.access_token };
}

function headersToObject(headers) {
  const out = {};
  if (!headers) return out;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    headers.forEach((v, k) => { out[k] = v; });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) out[k] = v;
    return out;
  }
  return { ...headers };
}

/**
 * Called with a response the gate may have refused. Returns that response
 * untouched unless it is SECOND_FACTOR_REQUIRED and `ask` hands back an aal2
 * token; then sends the same request once more through `send` (the transport
 * WITHOUT this step, so a second refusal never opens a second prompt).
 */
export async function retryAfterSecondFactor(url, opts, refused, { ask, send }) {
  if (!refused || refused.status !== 403) return refused;
  let body = null;
  try {
    body = await refused.clone().json();
  } catch {
    return refused;
  }
  if (!isSecondFactorRefusalBody(body)) return refused;
  const token = await ask(body);
  if (!token) return refused;
  const headers = headersToObject(opts && opts.headers);
  for (const k of Object.keys(headers)) if (k.toLowerCase() === 'authorization') delete headers[k];
  headers.Authorization = `Bearer ${token}`;
  return send(url, { ...(opts || {}), headers });
}

/** One prompt at a time: refusals that arrive together share it. */
export function onePromptAtATime(askImpl) {
  let inFlight = null;
  return (body) => {
    if (!inFlight) {
      inFlight = Promise.resolve()
        .then(() => askImpl(body))
        .catch(() => null)
        .finally(() => { inFlight = null; });
    }
    return inFlight;
  };
}
