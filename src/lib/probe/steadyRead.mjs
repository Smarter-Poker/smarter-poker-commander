/**
 * One more try for a probe's READ (2026-12-24).
 *
 * The half-hourly GitHub probe asked each URL once. Of its last five failures,
 * one was a single dropped connection and one was the edge firewall refusing
 * that runner's address on every hub URL while the site was serving normally.
 * Each filed a "sign-in may be broken" incident. An alarm that is wrong that
 * often is an alarm people stop reading.
 *
 * A GET or HEAD that is dropped, or answered by the firewall instead of the
 * app (Vercel marks those `x-vercel-mitigated`), is asked once more after a
 * pause. Anything the app itself answers, any second failure and every write
 * is passed through untouched, so a real outage still fails on the same run.
 * Used by the command-line probes only; the hourly route has a time budget.
 */
export const RETRY_AFTER_MS = 30_000;

export function steadyRead(fetchImpl = globalThis.fetch, { waitMs = RETRY_AFTER_MS, log = console.warn } = {}) {
  const pause = () => new Promise((resolve) => { setTimeout(resolve, waitMs); });
  // One second chance per run: when that fails too, the outage is real and
  // waiting again on every other URL would only delay the alarm.
  let spent = false;
  return async function fetchSteadily(url, init = {}) {
    const method = String(init.method || 'GET').toUpperCase();
    if (spent || (method !== 'GET' && method !== 'HEAD')) return fetchImpl(url, init);
    const { signal, ...rest } = init;
    let why;
    try {
      const res = await fetchImpl(url, init);
      const mitigated = res.headers?.get?.('x-vercel-mitigated');
      if (!mitigated) return res;
      why = `refused by the edge firewall (${mitigated}, ${res.status})`;
    } catch (error) {
      // The caller's own time limit ran out: that is its answer.
      if (signal?.aborted) throw error;
      why = 'connection failed';
    }
    log(`[probe] ${new URL(url).host}${new URL(url).pathname}: ${why}; asking once more in ${Math.round(waitMs / 1000)}s`);
    await pause();
    try {
      const again = await fetchImpl(url, { ...rest, signal: AbortSignal.timeout(20_000) });
      if (again.headers?.get?.('x-vercel-mitigated')) spent = true;
      return again;
    } catch (error) {
      spent = true;
      throw error;
    }
  };
}
