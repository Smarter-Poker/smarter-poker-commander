/**
 * The network address the platform saw a request come from.
 *
 * x-real-ip (Vercel's edge overwrites it on every request), else the RIGHTMOST
 * X-Forwarded-For value (appended by the nearest proxy), else the socket.
 * Never the leftmost X-Forwarded-For value: the client writes that one, so a
 * counter or a match keyed on it is keyed on whatever the caller typed.
 *
 * ONE RULE, ONE PLACE (2026-12-20). This is the function src/lib/apiRateLimit.js
 * has used since RATELIMIT-ONE-COUNTER-PER-CAP-1, moved here unchanged so the
 * routes that count or match by address import it instead of keeping their own
 * copy. Sixteen routes had a private `x-forwarded-for.split(',')[0]`, among
 * them the staff PIN sign-in, so a different header on each request was a new
 * per-address counter on each request. It is its own file, not an export of
 * the limiter, because several hundred route tests replace the limiter module
 * with a two-key fake; a route must get the real rule under those tests too.
 *
 * Do not copy this into a route. Pinned by
 * tests/unit/staffPinGuessesAreCountedByRealAddress.law.test.js.
 */
export function trustedClientAddress(req) {
  const realIp = req?.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  const forwarded = req?.headers?.['x-forwarded-for'];
  const list = Array.isArray(forwarded) ? forwarded.join(',') : forwarded;
  if (typeof list === 'string' && list.trim()) {
    const hops = list.split(',').map((hop) => hop.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  return req?.socket?.remoteAddress || 'unknown';
}
