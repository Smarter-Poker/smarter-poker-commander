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

const loadLazy = async () => await import('./secondFactorRetry');

export async function commanderFetch(url, opts = {}) {
  const w = typeof window !== 'undefined';
  // The practice cashier answers from its own imaginary room; nothing below runs (practiceWall.js).
  if (w && window.__cashierPractice) return window.__cashierPractice(url, opts);
  const p = w ? (window.location?.pathname || '') : '';
  if (p && (p.includes('/displays/') || p.includes('-display'))) {
    // Reuses the existing lazy chunk so staff First-Load JS pays zero extra chunk overhead.
    return (await loadLazy()).fetchWithTvCredential(url, opts, sharedCommanderFetch);
  }
  const response = await sharedCommanderFetch(url, opts);
  if (response.status !== 403 || !w) return response;
  // Loaded only on a 403: the retry is not part of any screen's first load.
  return (await loadLazy()).stepUpAfterRefusal(url, opts, response, sharedCommanderFetch);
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
