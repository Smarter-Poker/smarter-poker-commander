/**
 * One key per money operation, kept until its outcome is KNOWN.
 *
 * The server records an operation once per idempotency key. A key made per
 * press protects nothing: when the answer is lost after the server recorded the
 * cash-out, the cashier is told to try again, the second press carries a new
 * key and the cage pays twice on paper (2026-12-18). So the same operation
 * keeps its key until an answer settles it:
 *  - a confirmed success, or a refusal (4xx): settled, the next press is new;
 *  - no answer, an unreadable answer, a timeout (408) or a server failure
 *    (5xx): unknown, the next press repeats it.
 * An unknown attempt is dropped after ATTEMPT_TTL_MS, so the same amount for
 * the same player later in the shift is never mistaken for a retry.
 */
export const ATTEMPT_TTL_MS = 10 * 60 * 1000;
export const ATTEMPT_UNKNOWN_TEXT = 'No Answer From The Server. Confirm The Same Entry Again To Finish It. It Will Not Be Recorded Twice';
export const ATTEMPT_RECORDED_TEXT = 'The Transaction Is Recorded. Check The Transaction Log And Print Station Before Reprinting';

export function createMoneyAttempts(makeKey, now = Date.now) {
  let open = null;
  return {
    /** The key for this operation: the open one when it is the same operation. */
    key(parts) {
      const id = JSON.stringify(parts);
      if (!open || open.id !== id || now() - open.at > ATTEMPT_TTL_MS) open = { id, at: now(), key: makeKey() };
      return open.key;
    },
    /** The key of the operation whose outcome is not known, or null. */
    openKey() { return open ? open.key : null; },
    /** The server was asked and has this operation. */
    confirm(key) { if (open?.key === key) open = null; },
    /** Records the answer. Returns true when the outcome is known. */
    settle(status, confirmed) {
      const known = Boolean(confirmed) || (status >= 400 && status < 500 && status !== 408);
      if (known) open = null;
      return known;
    },
  };
}

/**
 * Asks the server whether an operation was recorded: 'recorded', 'not_recorded'
 * or 'unknown' (no answer). A "no" is only believed on the last look, because
 * the first request may still be running.
 */
export async function checkMoneyAttempt({ lookup, waits = [1500, 4000, 8000], sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }), cancelled = () => false }) {
  let result = 'unknown';
  for (const ms of waits) {
    await sleep(ms);
    if (cancelled()) return 'cancelled';
    let recorded;
    try { recorded = await lookup(); } catch { recorded = undefined; }
    if (cancelled()) return 'cancelled';
    if (recorded === true) return 'recorded';
    result = recorded === false ? 'not_recorded' : 'unknown';
  }
  return result;
}
