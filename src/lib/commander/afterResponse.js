/**
 * Keep a promise alive after the response is sent.
 *
 * Vercel may freeze a function the moment it answers. A tablet sync or a push
 * started just before that was sometimes never sent. This hands the promise to
 * the platform's waitUntil; anywhere else it is a plain promise.
 */
const CONTEXT = Symbol.for('@vercel/request-context');

/**
 * @template T
 * @param {Promise<T> | T} promise
 * @returns {Promise<T>}
 */
export function afterResponse(promise) {
  const settled = Promise.resolve(promise);
  try {
    /** @type {any} */ (globalThis)[CONTEXT]?.get?.()?.waitUntil?.(settled.catch(() => {}));
  } catch { /* the work still runs; only the keep-alive is missing */ }
  return settled;
}
