/**
 * A recording fetch double for the accounting provider tests (2026-12-11).
 * `routes` is a list of [matcher, responder]; matcher is a string prefix of
 * `METHOD url` or a function, responder returns { status, json } or throws
 * (a network failure). Nothing reaches the network.
 */
export function fetchDouble(routes = []) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const key = `${method} ${url}`;
    calls.push({ url: String(url), method, headers: { ...(init.headers || {}) }, body: init.body ?? null });
    const hit = routes.find(([m]) => (typeof m === 'function' ? m(key, init) : key.startsWith(m)));
    if (!hit) return { ok: false, status: 404, text: async () => JSON.stringify({ error: 'no route in double' }) };
    const out = await hit[1](key, init, calls.length);
    const status = out?.status ?? 200;
    return { ok: status >= 200 && status < 300, status, text: async () => (out?.json === undefined ? '' : JSON.stringify(out.json)) };
  };
  fn.calls = calls;
  return fn;
}

/** A Xero-style access token (JWT shape; the signature is not checked). */
export function fakeJwt(claims) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'RS256' })}.${enc(claims)}.sig`;
}
