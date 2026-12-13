/**
 * Commander fetch, with the staff second-factor step-up (2026-12-11).
 *
 * Everything else (auth headers, the 401 self-heal) is the vendored
 * commander-shared wrapper, unchanged. This layer adds one thing: when a cage
 * or staff route answers 403 SECOND_FACTOR_REQUIRED (auth.js
 * guardCageSecondFactor / guardStaffSecondFactor, policy row ON), the staff
 * member is asked for their authenticator code (or offered setup), and only
 * after it verifies is the same request sent again, exactly once, with the
 * aal2 token as its bearer. Cancel or a wrong code returns the refusal to the
 * page as before. See src/lib/commander/secondFactorRetry.js.
 */
import {
  commanderFetch as sharedCommanderFetch,
} from '@smarter-poker/commander-shared/lib/commander/commanderFetch';

export * from '@smarter-poker/commander-shared/lib/commander/commanderFetch';

const loadDeferred = () => import('./secondFactorRetry');

export async function commanderFetch(url, opts = {}) {
  const isWin = typeof window !== 'undefined';
  if (isWin && (!opts.method || opts.method === 'GET' || opts.method === 'get')) {
    try {
      if (!localStorage.commander_staff && localStorage.commander_device_credentials_v1) {
        return (await loadDeferred()).fetchWithPairedTvCredential(url, opts, sharedCommanderFetch);
      }
    } catch { /* ignore storage restrictions */ }
  }
  const response = await sharedCommanderFetch(url, opts);
  if (response.status !== 403 || !isWin) return response;
  // Loaded only on a 403: the retry is not part of any screen's first load.
  return (await loadDeferred()).stepUpAfterRefusal(url, opts, response, sharedCommanderFetch);
}

/** commanderFetch + parsed JSON, throwing on !ok (the shared helper's contract, on this fetch). */
export async function commanderFetchJSON(url, opts = {}) {
  const res = await commanderFetch(url, opts);
  if (res.ok) return res.json();
  const body = await res.json().catch(() => null);
  const e = body?.error;
  const msg = typeof e === 'string' ? e : e?.message || body?.message;
  throw new Error((typeof msg === 'string' && msg.trim()) || `Request Failed (${res.status})`);
}
