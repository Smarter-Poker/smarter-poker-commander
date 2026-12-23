/**
 * One key per money operation, kept until its outcome is KNOWN.
 *
 * The server records an operation once per idempotency key. A key made per
 * press protects nothing: when the answer is lost after the server recorded the
 * cash-out, the cashier is told to try again, the second press carries a new
 * key and the cage pays twice on paper (2026-12-18). So the same operation
 * keeps its key until an answer settles it:
 *  - a confirmed success, or a refusal (4xx): settled, the next press is new;
 *  - no answer, an unreadable answer, a timeout (408), a rate limit (429) or a
 *    server failure (5xx): unknown, the next press repeats it.
 * An unknown attempt is dropped after ATTEMPT_TTL_MS, so the same amount for
 * the same player later in the shift is never mistaken for a retry.
 */
export const ATTEMPT_TTL_MS = 10 * 60 * 1000;
export const ATTEMPT_UNKNOWN_TEXT = 'No Answer From The Server. Confirm The Same Entry Again To Finish It. It Will Not Be Recorded Twice';
export const ATTEMPT_RECORDED_TEXT = 'The Transaction Is Recorded. Check The Transaction Log And Print Station Before Reprinting';

export function createMoneyAttempts(makeKey, now = Date.now) {
  // Every operation whose answer is still owed, by what it is. One slot was not
  // enough (2026-12-23): an unrelated sale pushed out the key of the operation
  // still owed an answer, and pressing that one again recorded it twice.
  const open = new Map();
  let last = null;
  const byKey = (key) => [...open.values()].find((attempt) => attempt.key === key) || null;
  const drop = (attempt) => { if (attempt) open.delete(attempt.id); };
  return {
    /** The key for this operation: the open one when it is the same operation. */
    key(parts) {
      const id = JSON.stringify(parts);
      for (const attempt of [...open.values()]) if (now() - attempt.at > ATTEMPT_TTL_MS) drop(attempt);
      if (!open.has(id)) open.set(id, { id, at: now(), key: makeKey() });
      last = open.get(id).key;
      return last;
    },
    /** Goes on with a key kept somewhere else (the offline queue) for this operation. */
    adopt(parts, key) {
      const id = JSON.stringify(parts);
      open.set(id, { id, at: now(), key, unanswered: true });
    },
    /** The key of the latest operation, while its outcome is not known. */
    openKey() { return byKey(last)?.key || null; },
    /** Is this key still owed an answer? */
    isOpen(key) { return Boolean(byKey(key)); },
    /** The server was asked and has this operation. */
    confirm(key) { drop(byKey(key)); },
    /**
     * Records the answer to `key` (the latest operation). True when this
     * request's own outcome is known. A refusal ends the operation only when no
     * earlier send of the same key went unanswered: refusing the retry says
     * nothing about the first one, so its key is kept (2026-12-23).
     */
    settle(status, confirmed, key = last) {
      const attempt = byKey(key);
      const refused = status >= 400 && status < 500 && status !== 408 && status !== 429;
      if (confirmed || (refused && !attempt?.unanswered)) drop(attempt);
      else if (!refused && attempt) attempt.unanswered = true;
      return Boolean(confirmed) || refused;
    },
    /** The request for `key` ended with no answer at all. */
    unanswered(key = last) { const attempt = byKey(key); if (attempt) attempt.unanswered = true; },
  };
}

/**
 * One press of one money operation: takes its key, sends it, and records what
 * is known. `send(key)` returns `{ res, json }`. No answer, or one that cannot
 * be read, is never "failed": the same press repeats the same key.
 */
export async function sendMoneyAttempt(attempts, parts, send) {
  const key = attempts.key(parts);
  let res = null;
  let json = null;
  try {
    ({ res, json } = await send(key));
  } catch (error) {
    attempts.unanswered(key);
    return { key, ok: false, known: false, status: 0, json: null, error };
  }
  const ok = Boolean(res?.ok && json?.success);
  return { key, ok, known: attempts.settle(res?.status ?? 0, ok, key), status: res?.status ?? 0, json, error: null };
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
