/**
 * Bounded per-attempt HTTP timeout wrapper for server-side Supabase clients.
 *
 * Wraps the base `fetch` passed into `commander-shared`'s `withPgrstRetry`
 * (or `@supabase/supabase-js` / `@supabase/ssr`) so every attempt carries an
 * `AbortController` deadline (`DEFAULT_SUPABASE_FETCH_TIMEOUT_MS` = 25s,
 * overridable via `SUPABASE_FETCH_TIMEOUT_MS` or `{ timeoutMs }` up to 75s).
 * Hung PostgREST sockets can never pin a serverless function or pooled DB
 * backend indefinitely, and timeouts throw (`SUPABASE_FETCH_TIMEOUT`) rather
 * than re-running through `withPgrstRetry`.
 */
export const DEFAULT_SUPABASE_FETCH_TIMEOUT_MS = 25_000;
export const MIN_SUPABASE_FETCH_TIMEOUT_MS = 1_000;
export const MAX_SUPABASE_FETCH_TIMEOUT_MS = 75_000;

export function resolveSupabaseFetchTimeoutMs(explicitMs, env = process.env) {
  const raw =
    explicitMs !== undefined && explicitMs !== null
      ? Number(explicitMs)
      : Number(env?.SUPABASE_FETCH_TIMEOUT_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_SUPABASE_FETCH_TIMEOUT_MS;
  return Math.min(
    Math.max(Math.trunc(raw), MIN_SUPABASE_FETCH_TIMEOUT_MS),
    MAX_SUPABASE_FETCH_TIMEOUT_MS
  );
}

export function withSupabaseFetchTimeout(baseFetch, timeoutMs = DEFAULT_SUPABASE_FETCH_TIMEOUT_MS) {
  const doFetch = baseFetch || ((input, init) => fetch(input, init));
  const boundedMs = resolveSupabaseFetchTimeoutMs(timeoutMs);
  return async function timedSupabaseFetch(input, init) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), boundedMs);
    const callerSignal =
      init?.signal ??
      (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
    const signal =
      callerSignal && typeof AbortSignal?.any === 'function'
        ? AbortSignal.any([callerSignal, controller.signal])
        : controller.signal;
    try {
      return await doFetch(input, { ...(init || {}), signal });
    } catch (err) {
      if (controller.signal.aborted && !(callerSignal && callerSignal.aborted)) {
        const rawUrl =
          typeof input === 'string'
            ? input
            : input && typeof input === 'object' && 'url' in input
              ? String(input.url)
              : 'supabase';
        const timeoutErr = new Error(
          `Supabase Request Exceeded ${boundedMs}ms And Was Aborted: ${rawUrl.split('?')[0]}`
        );
        timeoutErr.name = 'TimeoutError';
        timeoutErr.code = 'SUPABASE_FETCH_TIMEOUT';
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
}
