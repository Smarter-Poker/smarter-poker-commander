/**
 * The staff second-factor retry (2026-12-11), loaded by commanderFetch only
 * when a request comes back 403, so no staff screen's first load pays for it
 * (scripts/check-first-load-budget.mjs).
 *
 * On a 403 SECOND_FACTOR_REQUIRED from auth.js guardCageSecondFactor /
 * guardStaffSecondFactor: ask once (one prompt for refusals that arrive
 * together), and only after a code verifies send the same request again
 * exactly once with the aal2 token in its Authorization header. That header is
 * how aal2 reaches the gate: the staff session (x-staff-session) is never
 * re-signed for it (CLAUDE.md 3.3). Factor steps: ./secondFactor.js.
 */

export const SECOND_FACTOR_CODE = 'SECOND_FACTOR_REQUIRED';

/** A Commander refusal body from the second-factor gate. */
export function isSecondFactorRefusalBody(body) {
  return Boolean(body && typeof body === 'object' && body.error && body.error.code === SECOND_FACTOR_CODE);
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

const defaultAsk = async (refusal) => {
  const { askForSecondFactor } = await import('./secondFactorHost');
  return askForSecondFactor(refusal);
};

let ask = onePromptAtATime(defaultAsk);

/** Test seam only. */
export function _setSecondFactorAskForTests(next) {
  ask = onePromptAtATime(next || defaultAsk);
}

/** What commanderFetch calls on a 403; `send` is the transport without this step. */
export function stepUpAfterRefusal(url, opts, refused, send) {
  return retryAfterSecondFactor(url, opts, refused, { ask: (body) => ask(body), send });
}

/** Re-exported from this already-lazy chunk so TV routes avoid adding a second chunk entry to webpack runtime. */
export { fetchWithTvCredential } from './deviceCredentialClient';
