/**
 * Sending one money attempt and looking up a lost one. Apart from
 * moneyAttempt.js because the Cashier page needs only the keys at first load
 * (2026-12-24); dialogs and other pages load this with themselves.
 */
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
