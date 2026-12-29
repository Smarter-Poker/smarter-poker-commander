/**
 * LOGIN-BRIDGE PROBE - the core, importable from anywhere that can `fetch`.
 *
 * Two callers share this file:
 *   - scripts/probe-login-bridge.mjs (CLI: GitHub Actions, a laptop)
 *   - pages/api/internal/login-bridge-probe.js (Open Claw on Hetzner calls it
 *     hourly through the hub rewrite; the Claude scheduler is forbidden - hub
 *     CLAUDE.md 10.9 - and a GitHub cron is best-effort)
 *
 * It never reads process.env for credentials itself: the caller passes them,
 * so the API route can use PROBE_LOGIN_EMAIL/PASSWORD while the CLI keeps
 * PROBE_EMAIL/PASSWORD. No secret value is ever written into a result row.
 *
 * What the legs check is documented in scripts/probe-login-bridge.mjs.
 */

export const DEFAULTS = {
  hub: 'https://smarter.poker',
  commander: 'https://commander.smarter.poker',
  supabaseUrl: 'https://kuklfnapbkmacvwxktbh.supabase.co',
  // Publishable key - safe in a client bundle, safe here.
  supabaseAnon: 'sb_publishable__41LpJpzrfrb3hSUpEaYCA_tF53bBJx',
  timeoutMs: 20000,
};

// Fetch hides DNS/TLS/socket errors behind `TypeError: fetch failed`. Keep only
// known error codes, never a nested message/stack: those can contain request
// URLs, headers, passwords or the one-time SSO token.
const TRANSPORT_CODES = new Map([
  ...['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL'].map((code) => [code, 'dns']),
  ...[
    'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID',
    'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_SSL_WRONG_VERSION_NUMBER',
    'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR', 'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE',
  ].map((code) => [code, 'tls']),
  ...[
    'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_BODY_TIMEOUT', 'ERR_TLS_HANDSHAKE_TIMEOUT',
  ].map((code) => [code, 'timeout']),
  ...[
    'ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET',
  ].map((code) => [code, 'connection']),
]);

function transportFailure(error, timedOut) {
  const pending = [error];
  const visited = new Set();
  const codes = [];
  let aborted = timedOut;
  // Undici can nest AggregateError.errors under cause. Bound both traversal
  // and output, including cyclic causes from a custom fetch implementation.
  while (pending.length && visited.size < 16) {
    const current = pending.shift();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    if (TRANSPORT_CODES.has(current.code) && !codes.includes(current.code)) codes.push(current.code);
    if (current.name === 'AbortError' || current.name === 'TimeoutError') aborted = true;
    if (current.cause) pending.push(current.cause);
    if (Array.isArray(current.errors)) pending.push(...current.errors.slice(0, 16));
  }
  const phase = aborted ? 'timeout' : TRANSPORT_CODES.get(codes[0]) || 'network';
  return { phase, codes: codes.slice(0, 4).join(',') || (aborted ? 'REQUEST_TIMEOUT' : 'FETCH_FAILED') };
}

function safeRequestTarget(value) {
  try {
    const url = new URL(value);
    // origin excludes userinfo; search/hash may contain the SSO token.
    return `${url.origin}${url.pathname}`.slice(0, 240);
  } catch {
    return '[invalid request URL]';
  }
}

class ProbeRequestError extends Error {
  constructor(url, error, durationMs, timedOut) {
    const failure = transportFailure(error, timedOut);
    super(`${safeRequestTarget(url)} ${failure.phase} failure (${failure.codes}) after ${durationMs}ms`.slice(0, 480));
    this.phase = failure.phase;
    this.target = safeRequestTarget(url);
    this.durationMs = durationMs;
  }
}

export function formatLoginBridgeReport({ results, hub, commander, check_latencies_ms = {}, title }) {
  const failed = results.filter((row) => !row.ok && !row.warnOnly);
  const warned = results.filter((row) => !row.ok && row.warnOnly);
  const summary = title || `${failed.length ? `${failed.length} FAILED` : 'all passed'}${warned.length ? ` (${warned.length} config warning${warned.length > 1 ? 's' : ''})` : ''}`;
  const lines = [
    `## Login-bridge probe - ${summary}`,
    '',
    `Hub: ${hub}  Commander: ${commander}  At: ${new Date().toISOString()}`,
    '',
    '| Leg | Check | Result | Detail |',
    '|---|---|---|---|',
    ...results.map((row) => `| ${row.leg} | ${row.name} | ${row.ok ? 'PASS' : row.warnOnly ? 'WARN' : '**FAIL**'} | ${String(row.detail).replace(/\|/g, '\\|')} |`),
  ];
  const latencyEntries = Object.entries(check_latencies_ms).sort(([a], [b]) => a.localeCompare(b));
  if (latencyEntries.length > 0) {
    lines.push('', `Latencies (ms): ${latencyEntries.map(([key, value]) => `${key}=${value}ms`).join(', ')}`);
  }
  return lines.join('\n');
}

function isPlainJsonObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Critical API 5xx Canary Checks.
 *
 * Probes high-impact Commander auth, cage, and audit endpoints for HTTP 5xx or
 * malformed-JSON regressions without mutating production data or spending any
 * venue PIN lockout budget. Safe in both production and PROBE_LOCAL=1 builds:
 *   - POST /api/commander/staff/verify-pin returns HTTP 200 { success: true,
 *     data: { valid: false } } immediately for non-alphanumeric venue_id before
 *     touching Supabase or rate-limit counters.
 *   - POST /api/commander/cashier/prepaid, PUT /api/commander/members/<uuid>,
 *     GET /api/commander/staff/pin-lockouts, and
 *     GET /api/commander/reports/card-time-adjustments return HTTP 401/403 JSON
 *     in guardStaff before touching Supabase.
 *   - HTTP 429 Too Many Requests on unauthenticated rate-limited canary hits is
 *     recorded as warnOnly so rate-limit bursts never cascade into a false
 *     outage or block signedInLeg().
 *
 * Never throws on transport or timeout failures; returns { ok, results,
 * failures, warnings, check_latencies_ms }.
 */
export async function runCriticalApiCanaryChecks({
  commander = DEFAULTS.commander,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULTS.timeoutMs,
  requestId = '',
} = {}) {
  const baseUrl = String(commander || DEFAULTS.commander).replace(/\/+$/, '');
  const timeout = Number(timeoutMs || DEFAULTS.timeoutMs);
  const fetcher = typeof fetchImpl === 'function' ? fetchImpl : (...args) => globalThis.fetch(...args);
  const reqId = requestId ? String(requestId).slice(0, 128) : '';

  const evaluateAuthRefusal = ({ status, json }) => {
    if (status >= 500) {
      return { ok: false, warnOnly: false, detail: `HTTP ${status} server error` };
    }
    if (status === 429) {
      return { ok: false, warnOnly: true, detail: 'HTTP 429 Too Many Requests (rate limited, warning only)' };
    }
    if (status !== 401 && status !== 403) {
      return { ok: false, warnOnly: false, detail: `expected 401 or 403, got status=${status}` };
    }
    if (!isPlainJsonObject(json)) {
      return { ok: false, warnOnly: false, detail: `status=${status} malformed non-object JSON body` };
    }
    return { ok: true, warnOnly: false, detail: `status=${status}` };
  };

  const evaluateFailClosedNoStore = ({ status, json, cacheControl }) => {
    const base = evaluateAuthRefusal({ status, json });
    if (!base.ok) return base;
    const cc = String(cacheControl || '').toLowerCase();
    if (!cc.includes('no-store')) {
      return {
        ok: false,
        warnOnly: false,
        detail: `status=${status} missing Cache-Control no-store (got "${cacheControl || ''}")`,
      };
    }
    return { ok: true, warnOnly: false, detail: `status=${status} no-store` };
  };

  const checks = [
    {
      code: 'commander_canary_verify_pin',
      name: 'critical API canary: staff/verify-pin responds 200 valid=false (no 5xx)',
      url: `${baseUrl}/api/commander/staff/verify-pin`,
      method: 'POST',
      body: JSON.stringify({ venue_id: 'canary invalid!@#', pin_code: '0000' }),
      evaluate: ({ status, json }) => {
        if (status >= 500) {
          return { ok: false, warnOnly: false, detail: `HTTP ${status} server error` };
        }
        if (status === 429) {
          return { ok: false, warnOnly: true, detail: 'HTTP 429 Too Many Requests (rate limited, warning only)' };
        }
        if (status !== 200) {
          return { ok: false, warnOnly: false, detail: `expected 200, got status=${status}` };
        }
        if (!isPlainJsonObject(json) || json.success !== true || json.data?.valid !== false) {
          return {
            ok: false,
            warnOnly: false,
            detail: `status=200 malformed or unexpected JSON (success=${String(json?.success)} valid=${String(json?.data?.valid)})`,
          };
        }
        return { ok: true, warnOnly: false, detail: 'status=200 valid=false' };
      },
    },
    {
      code: 'commander_canary_cashier_prepaid',
      name: 'critical API canary: cashier/prepaid enforces auth (401/403 JSON, no 5xx)',
      url: `${baseUrl}/api/commander/cashier/prepaid`,
      method: 'POST',
      body: '{}',
      evaluate: evaluateAuthRefusal,
    },
    {
      code: 'commander_canary_member_update',
      name: 'critical API canary: members/[id] PUT enforces auth (401/403 JSON, no 5xx)',
      url: `${baseUrl}/api/commander/members/00000000-0000-0000-0000-000000000000`,
      method: 'PUT',
      body: '{}',
      evaluate: evaluateAuthRefusal,
    },
    {
      code: 'commander_canary_pin_lockouts',
      name: 'critical API canary: staff/pin-lockouts GET enforces auth (401/403 JSON, no 5xx)',
      url: `${baseUrl}/api/commander/staff/pin-lockouts`,
      method: 'GET',
      evaluate: evaluateAuthRefusal,
    },
    {
      code: 'commander_canary_card_time_adjustments',
      name: 'critical API canary: reports/card-time-adjustments GET enforces auth (401/403 JSON, no 5xx)',
      url: `${baseUrl}/api/commander/reports/card-time-adjustments`,
      method: 'GET',
      evaluate: evaluateAuthRefusal,
    },
    {
      code: 'commander_canary_icm_chop',
      name: 'critical API canary: tournaments/[id]/icm-chop POST enforces auth + no-store (401/403 JSON, no 5xx)',
      url: `${baseUrl}/api/commander/tournaments/00000000-0000-0000-0000-000000000000/icm-chop`,
      method: 'POST',
      body: '{}',
      evaluate: evaluateFailClosedNoStore,
    },
    {
      code: 'commander_canary_chip_runner',
      name: 'critical API canary: cashier/chip-runner GET enforces auth + no-store (401/403 JSON, no 5xx)',
      url: `${baseUrl}/api/commander/cashier/chip-runner`,
      method: 'GET',
      evaluate: evaluateFailClosedNoStore,
    },
    {
      code: 'commander_canary_front_money',
      name: 'critical API canary: cashier/front-money GET enforces auth + no-store (401/403 JSON, no 5xx)',
      url: `${baseUrl}/api/commander/cashier/front-money`,
      method: 'GET',
      evaluate: evaluateFailClosedNoStore,
    },
    {
      code: 'commander_canary_probe_health',
      name: 'critical API canary: admin/probe-health GET enforces auth + no-store (401/403 JSON, no 5xx)',
      url: `${baseUrl}/api/commander/admin/probe-health`,
      method: 'GET',
      evaluate: evaluateFailClosedNoStore,
    },
    {
      code: 'commander_canary_hardware_fleet',
      name: 'critical API canary: system/hardware-fleet GET enforces auth + no-store (401/403 JSON, no 5xx)',
      url: `${baseUrl}/api/commander/system/hardware-fleet`,
      method: 'GET',
      evaluate: evaluateFailClosedNoStore,
    },
    {
      code: 'commander_canary_admin_webhooks',
      name: 'critical API canary: admin/webhooks GET enforces auth + no-store (401/403 JSON, no 5xx)',
      url: `${baseUrl}/api/commander/admin/webhooks`,
      method: 'GET',
      evaluate: evaluateFailClosedNoStore,
    },
  ];

  const results = [];
  const checkLatenciesMs = {};

  for (const check of checks) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    const started = Date.now();
    const headers = {};
    if (check.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    if (reqId) headers['x-request-id'] = reqId;
    const init = {
      method: check.method,
      redirect: 'manual',
      headers,
      signal: ctl.signal,
    };
    if (check.body !== undefined) {
      init.body = check.body;
    }
    try {
      const res = await fetcher(check.url, init);
      let json = null;
      if (typeof res?.text === 'function') {
        const text = await res.text();
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      } else if (typeof res?.json === 'function') {
        try {
          json = await res.json();
        } catch {
          json = null;
        }
      }
      const durationMs = Date.now() - started;
      const status = Number(res?.status || 0);
      const cacheControl = typeof res?.headers?.get === 'function' ? (res.headers.get('cache-control') || '') : '';
      const verdict = check.evaluate({ status, json, cacheControl });
      checkLatenciesMs[check.code] = durationMs;
      results.push({
        leg: 'structural',
        name: check.name,
        ok: verdict.ok,
        detail: verdict.detail,
        warnOnly: Boolean(verdict.warnOnly),
        code: check.code,
        duration_ms: durationMs,
      });
    } catch (error) {
      const durationMs = Date.now() - started;
      const probeError = new ProbeRequestError(check.url, error, durationMs, ctl.signal.aborted);
      checkLatenciesMs[check.code] = durationMs;
      results.push({
        leg: 'structural',
        name: check.name,
        ok: false,
        detail: probeError.message,
        warnOnly: false,
        code: check.code,
        duration_ms: durationMs,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  const failed = results.filter((row) => !row.ok && !row.warnOnly);
  const warnings = results.filter((row) => !row.ok && row.warnOnly);
  return {
    ok: failed.length === 0,
    results,
    failures: failed,
    warnings,
    check_latencies_ms: checkLatenciesMs,
  };
}

/**
 * @param {object} [opts]
 * @param {string} [opts.hub]
 * @param {string} [opts.commander]
 * @param {string} [opts.supabaseUrl]
 * @param {string} [opts.supabaseAnon]
 * @param {number} [opts.timeoutMs]
 * @param {string} [opts.email]      signed-in leg runs only when both are set
 * @param {string} [opts.password]
 * @param {(line: string) => void} [opts.log]  defaults to console.log
 * @param {boolean} [opts.local]  the target is a `next start` of THIS commit on
 *   a CI runner with no production secrets (2026-09-04, pull-request gate).
 *   Skips what only production can answer - the hub-origin rows
 *   and the secrets-present health rows become warnings - and
 *   keeps every row that would have caught the 2026-09-03 outage: the login
 *   chunk's free `completeLogin(` call, the bridge, the SSO page, the API 401
 *   contracts. A preview URL cannot be used instead: Vercel SSO-protects
 *   preview deployments on this project.
 * @returns {Promise<{ ok: boolean, results: Array<{leg:string,name:string,ok:boolean,detail:string,warnOnly:boolean}>, failures: Array, warnings: Array, markdown: string, hub: string, commander: string }>}
 */
export async function runLoginBridgeProbe(opts = {}) {
  const HUB = opts.hub || DEFAULTS.hub;
  const CMD = opts.commander || DEFAULTS.commander;
  const SUPABASE_URL = opts.supabaseUrl || DEFAULTS.supabaseUrl;
  const SUPABASE_ANON = opts.supabaseAnon || DEFAULTS.supabaseAnon;
  const TIMEOUT_MS = Number(opts.timeoutMs || DEFAULTS.timeoutMs);
  const LOCAL = opts.local === true;
  // Credential the caller holds for the per-secret /api/health detail (the
  // probe route passes a fresh X-Probe-Ticket). Never logged or recorded.
  const HEALTH_HEADERS = opts.healthHeaders && typeof opts.healthHeaders === 'object' ? { ...opts.healthHeaders } : {};
  const REQUEST_ID = opts.requestId ? String(opts.requestId).slice(0, 128) : '';
  const log = typeof opts.log === 'function' ? opts.log : (line) => console.log(line);
  const fetcher = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : (...args) => globalThis.fetch(...args);

  const results = [];
  const checkLatenciesMs = {};
  function record(leg, name, ok, detail = '', { warnOnly = false, code = null, durationMs = null } = {}) {
    // warnOnly: reported in the table, never counted as a failure. Reserved for
    // optional configuration, or a skipped leg whose prerequisite already
    // failed. Neither warning can turn the failed prerequisite green.
    const row = {
      leg,
      name,
      ok,
      detail: String(detail ?? ''),
      warnOnly,
      ...(code ? { code } : {}),
      ...(typeof durationMs === 'number' ? { duration_ms: durationMs } : {}),
    };
    results.push(row);
    if (code && typeof durationMs === 'number') {
      checkLatenciesMs[code] = durationMs;
    }
    const mark = ok ? 'PASS' : warnOnly ? 'WARN' : 'FAIL';
    const msTag = typeof durationMs === 'number' ? ` (${durationMs}ms)` : '';
    log(`[${mark}] ${leg} :: ${name}${detail ? ` - ${detail}` : ''}${msTag}`);
    return ok;
  }
  const failures = () => results.filter((r) => !r.ok && !r.warnOnly);

  async function http(url, init = {}) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    const started = Date.now();
    const headers = { ...(init.headers || {}) };
    if (REQUEST_ID && !headers['x-request-id'] && url.startsWith(CMD)) {
      headers['x-request-id'] = REQUEST_ID;
    }
    try {
      const res = await fetcher(url, { redirect: 'manual', ...init, headers, signal: ctl.signal });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not json */ }
      return { status: res.status, headers: res.headers, text, json, url: res.url, durationMs: Date.now() - started };
    } catch (error) {
      throw new ProbeRequestError(url, error, Date.now() - started, ctl.signal.aborted);
    } finally {
      clearTimeout(t);
    }
  }

  function scriptSrcs(html) {
    const out = [];
    const re = /<script[^>]+src="([^"]+)"/g;
    let m;
    while ((m = re.exec(html)) !== null) out.push(m[1]);
    return out;
  }

  function absolutize(src, pageOrigin) {
    if (/^https?:\/\//.test(src)) return src;
    return pageOrigin + (src.startsWith('/') ? src : `/${src}`);
  }

  async function checkPageAndAssets(leg, pageUrl, pageOrigin, { mustPointAt } = {}) {
    const page = await http(pageUrl);
    if (!record(leg, `${pageUrl} responds 200 HTML`, page.status === 200 && /<html/i.test(page.text), `status=${page.status}`)) return null;

    const srcs = scriptSrcs(page.text);
    const chunks = srcs.filter((x) => x.includes('/_next/'));
    record(leg, `${pageUrl} references Next.js chunks`, chunks.length > 0, `${chunks.length} chunks`);

    if (mustPointAt) {
      const wrong = chunks.filter((s) => !s.startsWith(mustPointAt));
      record(leg, `every _next asset on ${pageUrl} points at ${mustPointAt}`, wrong.length === 0,
        wrong.length ? `first offender: ${safeRequestTarget(absolutize(wrong[0], pageOrigin))}` : 'assetPrefix in effect');
    }

    // Load every chunk. A 404 or a text/plain body is exactly the failure that
    // rendered a spinner forever on the hub origin.
    const bad = [];
    for (const s of chunks) {
      const r = await http(absolutize(s, pageOrigin));
      const ct = r.headers.get('content-type') || '';
      if (r.status !== 200 || !/javascript/.test(ct)) bad.push(`${safeRequestTarget(absolutize(s, pageOrigin))} -> ${r.status} ${ct}`);
    }
    record(leg, `all ${chunks.length} chunks on ${pageUrl} load as JavaScript`, bad.length === 0, bad[0] || '');
    return { page, srcs };
  }

  async function structuralLeg() {
    const leg = 'structural';

    // 1. Commander origin login page + chunks
    // Production pins assetPrefix to the commander origin (absolute URLs); a
    // local `next start` has no prefix, so its chunks are root-relative.
    const cmdLogin = await checkPageAndAssets(leg, `${CMD}/commander/login`, CMD, { mustPointAt: LOCAL ? '/_next/' : `${CMD}/_next/` });
    if (cmdLogin) {
      const loginChunk = cmdLogin.srcs.find((s) => /pages\/commander\/login-[a-z0-9]+\.js/.test(s));
      if (record(leg, 'login page chunk is present', !!loginChunk, loginChunk ? safeRequestTarget(absolutize(loginChunk, CMD)) : '')) {
        const js = (await http(absolutize(loginChunk, CMD))).text;
        // The 2026-09-03 outage, in one regex: a call to a bare global named
        // completeLogin. The fixed code binds it locally (minified to a short
        // name), so the literal identifier must not survive as a free call.
        const bareCalls = (js.match(/[^\w.$]completeLogin\(/g) || []).length;
        record(leg, 'login chunk has no free `completeLogin(` call (the ReferenceError outage)', bareCalls === 0, `${bareCalls} found`);
        record(leg, 'login chunk carries the cross-origin bridge', js.includes('bridge=1'));
        // The completion module (staffSession) is code-split into a shared
        // chunk, so look across every chunk the page loads.
        let all = js;
        for (const s of cmdLogin.srcs.filter((x) => x.includes('/_next/static/chunks/') && x !== loginChunk)) {
          all += (await http(absolutize(s, CMD))).text;
        }
        record(leg, 'login bundle talks to check-subscription (staff session issuer)', all.includes('check-subscription'));
      }
    }

    // 3. SSO landing page renders
    const sso = await http(`${CMD}/auth/sso`);
    record(leg, '/auth/sso responds 200', sso.status === 200, `status=${sso.status}`);

    // 4. API contracts
    if (LOCAL) {
      // No service-role key on a CI build, so the token lookup cannot run;
      // the format check before it can, and proves the route exists and
      // enforces its contract.
      const ex = await http(`${CMD}/api/auth/sso-exchange`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'not-a-token', uid: 'not-a-uuid' }),
      });
      record(leg, 'sso-exchange rejects a malformed token with 400 JSON', ex.status === 400 && !!ex.json?.error, `status=${ex.status} body=${ex.text.slice(0, 80)}`);
    } else {
      const ex = await http(`${CMD}/api/auth/sso-exchange`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: '0'.repeat(64), uid: '00000000-0000-0000-0000-000000000000' }),
      });
      record(leg, 'sso-exchange rejects an unknown token with 401 JSON', ex.status === 401 && !!ex.json?.error, `status=${ex.status} body=${ex.text.slice(0, 80)}`);
    }

    const cs = await http(`${CMD}/api/commander/check-subscription`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    record(leg, 'check-subscription requires auth (401 JSON)', cs.status === 401 && !!cs.json?.error, `status=${cs.status}`);

    const guarded = await http(`${CMD}/api/commander/settings`, { headers: { 'x-staff-session': JSON.stringify({ user_id: 'x', venue_id: 1, role: 'owner', session_ts: Date.now() }) } });
    record(leg, 'guarded API rejects an UNSIGNED staff session (401)', guarded.status === 401, `status=${guarded.status}`);

    const verifyUnsigned = await http(`${CMD}/api/commander/staff-session/verify`, { headers: { 'x-staff-session': JSON.stringify({ user_id: 'x', venue_id: 1, role: 'owner', session_ts: Date.now() }) } });
    record(leg, 'staff-session/verify rejects an UNSIGNED staff session (401)', verifyUnsigned.status === 401, `status=${verifyUnsigned.status}`, { code: 'commander_auth_verify', durationMs: verifyUnsigned.durationMs });

    const renewNoAuth = await http(`${CMD}/api/commander/staff-session/renew`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    record(leg, 'staff-session/renew requires a Bearer token (401)', renewNoAuth.status === 401, `status=${renewNoAuth.status}`, { code: 'commander_session_renew', durationMs: renewNoAuth.durationMs });

    const pinNoAuth = await http(`${CMD}/api/commander/admin/pin-verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: '1234' }) });
    record(leg, 'admin/pin-verify requires a Bearer token (401)', pinNoAuth.status === 401, `status=${pinNoAuth.status}`, { code: 'commander_pin_verify', durationMs: pinNoAuth.durationMs });

    // 5. Health: secrets present (booleans only) AND the service-role key
    //    actually accepted. "Present" stayed true for the whole 2026-09-18
    //    outage while every read failed with `Unregistered API key`, so the
    //    presence boolean alone is not a check. This probe is a CRITICAL_JOB
    //    in the Open Claw dispatcher, which is what turns the line below into
    //    a page rather than a log nobody reads.
    const health = await http(`${CMD}/api/health`, { headers: HEALTH_HEADERS });
    record(leg, '/api/health responds 200', health.status === 200, `status=${health.status}`, { code: 'commander_health', durationMs: health.durationMs });
    const healthHeaderVersion = health.headers.get('x-commander-version');
    record(
      leg,
      '/api/health exposes x-commander-version matching body.version',
      Boolean(healthHeaderVersion) && healthHeaderVersion === health.json?.version,
      `header=${healthHeaderVersion || 'missing'} body=${health.json?.version || 'missing'}`,
      { code: 'commander_health', durationMs: health.durationMs }
    );
    // Since 2026-12-10 (CMD-J) the per-secret rows are served only to a
    // caller holding the probe ticket or CRON_SECRET (the Open Claw route
    // does); anyone else gets `auth.ready` and `status`, which still fail
    // the run on a missing secret or a refused key.
    if (health.json?.auth && typeof health.json.auth.supabase_service_role !== 'boolean'
        && typeof health.json.auth.ready === 'boolean') {
      record(leg, 'auth configuration ready (every required secret present and the service-role key accepted)', health.json.auth.ready === true, LOCAL ? 'not expected on a local build' : 'per-secret detail needs the probe ticket', { warnOnly: LOCAL });
      record(leg, 'service-role key is accepted by Supabase', health.json.status !== 'degraded', health.json.status === 'degraded' ? 'status=degraded' : '', { warnOnly: LOCAL });
    } else if (health.json?.auth) {
      // A CI `next start` has no production secrets: these are warnings there.
      record(leg, 'signing secret configured', health.json.auth.staff_session_secret === true, LOCAL ? 'not expected on a local build' : '', { warnOnly: LOCAL });
      record(leg, 'service-role key configured', health.json.auth.supabase_service_role === true, LOCAL ? 'not expected on a local build' : '', { warnOnly: LOCAL });
      record(leg, 'supabase JWT secret configured', health.json.auth.supabase_jwt_secret === true, LOCAL ? 'not expected on a local build' : '', { warnOnly: LOCAL });
      record(leg, 'supabase URL configured', health.json.auth.supabase_url === true, LOCAL ? 'not expected on a local build' : '', { warnOnly: LOCAL });
      // null means no key is configured at all (a local build), already
      // covered by the line above; false means Supabase refused the key we do
      // have, which is an outage in progress.
      record(
        leg,
        'service-role key is accepted by Supabase',
        health.json.auth.supabase_service_role_valid !== false,
        health.json.auth.supabase_service_role_detail
          ? `supabase says: ${health.json.auth.supabase_service_role_detail}`
          : '',
        { warnOnly: LOCAL }
      );
      record(leg, 'dedicated staff-session secret configured', health.json.auth.dedicated_staff_session_secret === true, 'set COMMANDER_STAFF_SESSION_SECRET (see docs/runbooks/staff-session-secret-rotation.md, step "first-time setup")', { warnOnly: true });
    } else {
      record(leg, 'health exposes auth booleans', false, 'deploy predates this probe - redeploy');
    }

    // 6. Critical API 5xx Canary Checks (safe in both local and remote modes;
    //    no production data mutated and zero venue PIN lockout budget spent).
    const canaryReport = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl: fetcher,
      timeoutMs: TIMEOUT_MS,
      requestId: REQUEST_ID,
    });
    for (const row of canaryReport.results) {
      record(row.leg, row.name, row.ok, row.detail, {
        warnOnly: Boolean(row.warnOnly),
        code: row.code,
        durationMs: row.duration_ms,
      });
    }
  }

  async function hubStructuralLeg() {
    // Check the second origin even when the first one cannot connect. During
    // the 2026-12-09 parent-domain parking outage the old single catch hid
    // every check after Commander's first fetch behind one "fetch failed".
    const leg = 'structural';
    await checkPageAndAssets(leg, `${HUB}/commander/login`, HUB, { mustPointAt: `${CMD}/_next/` });
    const hubSso = await http(`${HUB}/api/auth/commander-sso`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    record(leg, 'hub commander-sso requires auth (401)', hubSso.status === 401, `status=${hubSso.status}`);
  }

  async function signedInLeg() {
    const leg = 'signed-in';
    const email = opts.email;
    const password = opts.password;
    if (!email || !password) {
      log('[SKIP] signed-in :: no probe credentials supplied - structural leg only');
      return;
    }

    // Password grant
    const grant = await http(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON },
      body: JSON.stringify({ email, password }),
    });
    const accessToken = grant.json?.access_token;
    const userId = grant.json?.user?.id;
    if (!record(leg, 'Supabase password grant succeeds', grant.status === 200 && !!accessToken, `status=${grant.status}`)) return;

    // Hub mints a one-time SSO token
    const sso = await http(`${HUB}/api/auth/commander-sso`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` }, body: '{}',
    });
    const ssoUrl = sso.json?.url;
    if (!record(leg, 'hub commander-sso issues a bridge URL', sso.status === 200 && typeof ssoUrl === 'string' && ssoUrl.startsWith(`${CMD}/auth/sso?`), `status=${sso.status}`)) return;
    const u = new URL(ssoUrl);
    const token = u.searchParams.get('token');
    const uid = u.searchParams.get('uid');
    record(leg, 'bridge URL carries token + uid for this user', /^[0-9a-f]{64}$/.test(token || '') && uid === userId);

    // Commander exchanges it (consumes the one-time token)
    const ex = await http(`${CMD}/api/auth/sso-exchange`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, uid }),
    });
    record(leg, 'sso-exchange returns a magic-link OTP payload', ex.status === 200 && !!ex.json?.token && !!ex.json?.email, `status=${ex.status}`);

    // Redeem it exactly as /auth/sso does (verifyOtp({ token_hash, type })).
    // Until 2026-10-19 this leg stopped at "a payload came back", so it stayed
    // green while every browser hop died on the redemption: the page sent the
    // hashed token as an email code and Supabase answered 403 otp_expired.
    if (ex.status === 200 && ex.json?.token) {
      const redeem = await http(`${SUPABASE_URL}/auth/v1/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON },
        body: JSON.stringify({ token_hash: ex.json.token, type: ex.json.type || 'magiclink' }),
      });
      record(
        leg,
        'the exchanged magic link redeems to a session for this user (what /auth/sso does)',
        redeem.status === 200 && !!redeem.json?.access_token && redeem.json?.user?.id === userId,
        `status=${redeem.status}${redeem.json?.error_code || redeem.json?.code ? ` code=${redeem.json.error_code || redeem.json.code}` : ''}`
      );
    }

    const replay = await http(`${CMD}/api/auth/sso-exchange`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, uid }),
    });
    record(leg, 'sso-exchange refuses a replayed token', replay.status === 401, `status=${replay.status}`);

    // Signed staff session from the live token
    const cs = await http(`${CMD}/api/commander/check-subscription`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` }, body: '{}',
    });
    const staff = cs.json?.staff_session;
    const okSub = cs.status === 200 && !!cs.json?.subscription && !!staff?.sig && !!staff?.session_ts;
    if (!record(leg, 'check-subscription issues a SIGNED owner staff session', okSub, `status=${cs.status}${cs.status === 404 ? ' (probe account has no Commander subscription)' : ''}`)) return;

    // Dedicated auth-only check (isolates HMAC/session validity from settings DB queries)
    const staffHeaders = { 'x-staff-session': JSON.stringify(staff), authorization: `Bearer ${accessToken}` };
    const verifyOk = await http(`${CMD}/api/commander/staff-session/verify`, { headers: staffHeaders });
    const verifyErrDetail = verifyOk.status !== 200 ? ` error=${String(verifyOk.json?.error?.message || verifyOk.json?.error || verifyOk.text || '').slice(0, 80)}` : '';
    record(leg, 'staff-session/verify accepts the signed session (200)', verifyOk.status === 200 && verifyOk.json?.success === true && verifyOk.json?.data?.authenticated === true, `status=${verifyOk.status}${verifyErrDetail}`, { code: 'commander_auth_verify', durationMs: verifyOk.durationMs });

    // Guarded API accepts it...
    const ok = await http(`${CMD}/api/commander/settings`, { headers: staffHeaders });
    const okErrDetail = ok.status !== 200 ? ` error=${String(ok.json?.error?.message || ok.json?.error || ok.text || '').slice(0, 80)}` : '';
    record(leg, 'guarded API accepts the signed session (200)', ok.status === 200 && ok.json?.success === true, `status=${ok.status}${okErrDetail}`, { code: 'commander_settings_db', durationMs: ok.durationMs });

    // Write-path canary on the probe account's own room. That is a REAL room
    // (the probe signs in as an owner of The Felt Society, venue 1996), not a
    // synthetic one. It sends back the unchanged `room_open` boolean and checks
    // 200 + readback, plus that oversized venue_profile.hours (>80 chars) is
    // rejected with 400. Since 2026-12-08 an unchanged settings save is a no-op
    // (no write, no audit entry, no screen push), so this canary no longer shows
    // up as owner activity on that room.
    if (ok.status === 200 && ok.json?.data) {
      const currentRoomOpen = Boolean(ok.json.data.room_open);
      const putOk = await http(`${CMD}/api/commander/settings`, {
        method: 'PUT',
        headers: { ...staffHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ room_open: currentRoomOpen }),
      });
      const putMatch = putOk.status === 200 && putOk.json?.success === true && Boolean(putOk.json?.data?.room_open) === currentRoomOpen;
      const putErrDetail = !putMatch ? ` error=${String(putOk.json?.error?.message || putOk.json?.error || putOk.text || '').slice(0, 80)}` : '';
      record(leg, 'settings write-path round-trip preserves state (200)', putMatch, `status=${putOk.status}${putErrDetail}`, { code: 'commander_settings_write', durationMs: putOk.durationMs });

      const putBadHours = await http(`${CMD}/api/commander/settings`, {
        method: 'PUT',
        headers: { ...staffHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ venue_profile: { hours: 'x'.repeat(81) } }),
      });
      record(leg, 'settings rejects oversized venue hours (>80 chars) with 400', putBadHours.status === 400, `status=${putBadHours.status}`, { code: 'commander_settings_write', durationMs: putBadHours.durationMs });
    }

    // Read-only system-info check (ensures venue + print queue DB health checks stay green)
    const sysInfo = await http(`${CMD}/api/commander/system-info`, { headers: staffHeaders });
    const sysDbStatus = sysInfo.json?.data?.health?.database?.status || 'unknown';
    const sysErrDetail = sysInfo.status !== 200 || sysDbStatus !== 'healthy'
      ? ` db=${sysDbStatus} error=${String(sysInfo.json?.data?.health?.database?.error || sysInfo.json?.error?.message || sysInfo.json?.error || '').slice(0, 80)}`
      : '';
    record(leg, 'system-info reports healthy database (200)', sysInfo.status === 200 && sysInfo.json?.success === true && sysDbStatus === 'healthy', `status=${sysInfo.status}${sysErrDetail}`, { code: 'commander_system_info', durationMs: sysInfo.durationMs });

    // Lockout-safe PIN-verify validation check (too-short PIN returns 400 before RPC counter)
    const pinInvalid = await http(`${CMD}/api/commander/admin/pin-verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ pin: '12' }),
    });
    record(leg, 'admin/pin-verify validates PIN format with 400 (no 500)', pinInvalid.status === 400, `status=${pinInvalid.status}`, { code: 'commander_pin_verify', durationMs: pinInvalid.durationMs });

    // Multi-tenant isolation check: valid session for staff.venue_id must get 403 on another venue
    const foreignVenueId = Number(staff.venue_id) + 1;
    const crossVenue = await http(`${CMD}/api/commander/tables/venue/${foreignVenueId}`, { headers: staffHeaders });
    record(leg, 'cross-venue tables read is blocked with 403', crossVenue.status === 403, `status=${crossVenue.status}`, { code: 'commander_tenant_isolation', durationMs: crossVenue.durationMs });

    // Core Poker-Room Read-API Heartbeat (parallel GET across 10 floor-ops, cage, and audit endpoints)
    const venueId = staff.venue_id;
    const heartbeatStarted = Date.now();
    const heartbeatTargets = [
      { label: 'tables', url: `${CMD}/api/commander/tables/venue/${venueId}` },
      { label: 'games', url: `${CMD}/api/commander/games/venue/${venueId}` },
      { label: 'waitlist', url: `${CMD}/api/commander/waitlist?venue_id=${venueId}` },
      { label: 'tournaments', url: `${CMD}/api/commander/tournaments?venue_id=${venueId}` },
      { label: 'members', url: `${CMD}/api/commander/members?venue_id=${venueId}&limit=1` },
      { label: 'dealers', url: `${CMD}/api/commander/dealers?venue_id=${venueId}` },
      { label: 'pin-lockouts', url: `${CMD}/api/commander/staff/pin-lockouts` },
      { label: 'card-time-adjustments', url: `${CMD}/api/commander/reports/card-time-adjustments?venue_id=${venueId}&date=today` },
      { label: 'time-billing-sessions', url: `${CMD}/api/commander/time-billing/sessions?venue_id=${venueId}&limit=1` },
      { label: 'cashier-daily', url: `${CMD}/api/commander/cashier?venue_id=${venueId}&date=today&report=daily` },
    ];
    const heartbeatResponses = await Promise.all(
      heartbeatTargets.map(async (t) => {
        const res = await http(t.url, { headers: staffHeaders });
        const pass = res.status === 200 && isPlainJsonObject(res.json) && res.json.success !== false;
        return { ...t, status: res.status, pass };
      })
    );
    const failedHeartbeat = heartbeatResponses.filter((r) => !r.pass);
    record(
      leg,
      `core room read-API heartbeat (${heartbeatTargets.length} floor-ops, cage, and audit routes return 200)`,
      failedHeartbeat.length === 0,
      failedHeartbeat.length
        ? `failed: ${failedHeartbeat.map((r) => `${r.label}=${r.status}`).join(', ')}`
        : `${heartbeatResponses.length}/${heartbeatResponses.length} ok`,
      { code: 'commander_room_heartbeat', durationMs: Date.now() - heartbeatStarted }
    );

    // ...and rejects the same session with venue_id edited (the club-switcher bug)
    const tampered = { ...staff, venue_id: Number(staff.venue_id) + 1 };
    const verifyBad = await http(`${CMD}/api/commander/staff-session/verify`, { headers: { 'x-staff-session': JSON.stringify(tampered), authorization: `Bearer ${accessToken}` } });
    record(leg, 'staff-session/verify rejects a hand-edited session (401)', verifyBad.status === 401, `status=${verifyBad.status}`, { code: 'commander_auth_verify', durationMs: verifyBad.durationMs });
    const bad = await http(`${CMD}/api/commander/settings`, { headers: { 'x-staff-session': JSON.stringify(tampered), authorization: `Bearer ${accessToken}` } });
    record(leg, 'guarded API rejects a hand-edited session (401)', bad.status === 401, `status=${bad.status}`, { code: 'commander_settings_db', durationMs: bad.durationMs });

    // The cheap renew path: same claims, fresh signature, no DB.
    const renew = await http(`${CMD}/api/commander/staff-session/renew`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ session: staff }),
    });
    const renewed = renew.json?.staff_session;
    record(leg, 'staff-session/renew re-signs an authentic session (200)', renew.status === 200 && !!renewed?.sig && renewed.sig !== staff.sig && renewed.user_id === staff.user_id, `status=${renew.status}`, { code: 'commander_session_renew', durationMs: renew.durationMs });
    const renewBad = await http(`${CMD}/api/commander/staff-session/renew`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ session: tampered }),
    });
    record(leg, 'staff-session/renew refuses a hand-edited session (401)', renewBad.status === 401, `status=${renewBad.status}`, { code: 'commander_session_renew', durationMs: renewBad.durationMs });
    if (renewed?.sig) {
      const verifyRenewed = await http(`${CMD}/api/commander/staff-session/verify`, { headers: { 'x-staff-session': JSON.stringify(renewed), authorization: `Bearer ${accessToken}` } });
      record(leg, 'staff-session/verify accepts the RENEWED session (200)', verifyRenewed.status === 200 && verifyRenewed.json?.success === true, `status=${verifyRenewed.status}`, { code: 'commander_auth_verify', durationMs: verifyRenewed.durationMs });
      const okRenewed = await http(`${CMD}/api/commander/settings`, { headers: { 'x-staff-session': JSON.stringify(renewed), authorization: `Bearer ${accessToken}` } });
      const okRenewedErrDetail = okRenewed.status !== 200 ? ` error=${String(okRenewed.json?.error?.message || okRenewed.json?.error || okRenewed.text || '').slice(0, 80)}` : '';
      record(leg, 'guarded API accepts the RENEWED session (200)', okRenewed.status === 200 && okRenewed.json?.success === true, `status=${okRenewed.status}${okRenewedErrDetail}`, { code: 'commander_settings_db', durationMs: okRenewed.durationMs });
    }
  }

  async function runLeg(name, run) {
    try {
      await run();
    } catch (error) {
      if (error instanceof ProbeRequestError) {
        record(name, 'request reached its intended endpoint', false, error.message, {
          code: `${name}_transport_${error.phase}`,
          durationMs: error.durationMs,
        });
      } else {
        // Unexpected exceptions must fail the probe without reflecting raw
        // fetch implementations, credentials or response bodies into alerts.
        record(name, 'probe checks completed', false, 'Unexpected probe error', { code: `${name}_probe_error` });
      }
    }
  }

  await runLeg('commander', structuralLeg);
  if (!LOCAL) await runLeg('hub', hubStructuralLeg);
  if (failures().length === 0) {
    await runLeg('signed-in', signedInLeg);
  } else if (opts.email && opts.password) {
    // Never send credentials/JWTs to origins that have just failed their
    // application checks (for example, an expired domain serving parking).
    record('prerequisite', 'signed-in leg was not attempted', false,
      'Structural checks failed; no sign-in credentials or bridge tokens were sent', { warnOnly: true });
  }
  const failed = failures();
  return {
    ok: failed.length === 0,
    results,
    failures: failed,
    warnings: results.filter((r) => !r.ok && r.warnOnly),
    check_latencies_ms: checkLatenciesMs,
    markdown: formatLoginBridgeReport({ results, hub: HUB, commander: CMD, check_latencies_ms: checkLatenciesMs }),
    hub: HUB,
    commander: CMD,
  };
}
