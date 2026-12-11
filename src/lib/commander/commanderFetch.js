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
 * page as before. See src/lib/commander/secondFactor.js.
 */
import {
  commanderFetch as sharedCommanderFetch,
} from '@smarter-poker/commander-shared/lib/commander/commanderFetch';
import { onePromptAtATime, retryAfterSecondFactor } from './secondFactor';

export * from '@smarter-poker/commander-shared/lib/commander/commanderFetch';

const defaultAsk = async (refusal) => {
  const { askForSecondFactor } = await import('./secondFactorHost');
  return askForSecondFactor(refusal);
};

let ask = onePromptAtATime(defaultAsk);

/** Test seam only. */
export function _setSecondFactorAskForTests(next) {
  ask = onePromptAtATime(next || defaultAsk);
}

export async function commanderFetch(url, opts = {}) {
  const response = await sharedCommanderFetch(url, opts);
  if (response.status !== 403 || typeof window === 'undefined') return response;
  return retryAfterSecondFactor(url, opts, response, {
    ask: (refusal) => ask(refusal),
    send: (u, o) => sharedCommanderFetch(u, o),
  });
}

/** commanderFetch + parsed JSON, throwing on !ok (same contract as the shared helper). */
export async function commanderFetchJSON(url, opts = {}) {
  const res = await commanderFetch(url, opts);
  if (!res.ok) {
    let errorMsg = `Request Failed (${res.status})`;
    try {
      const body = await res.json();
      const extracted =
        (typeof body?.error === 'string' && body.error.trim()) ||
        (typeof body?.error?.message === 'string' && body.error.message.trim()) ||
        (typeof body?.message === 'string' && body.message.trim()) ||
        '';
      if (extracted) errorMsg = extracted;
    } catch (e) { console.warn('[App] Handled exception:', e); }
    throw new Error(errorMsg);
  }
  return res.json();
}
