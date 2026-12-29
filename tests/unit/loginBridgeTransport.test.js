import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:net';
import { runLoginBridgeProbe } from '../../src/lib/probe/loginBridgeProbe.mjs';

const CMD = 'https://commander.example';
const HUB = 'https://hub.example';
const realFetch = globalThis.fetch;
const options = { commander: CMD, hub: HUB, log: () => {} };

function publicResponse(value) {
  const url = new URL(value);
  if (url.pathname.endsWith('/commander/login')) {
    return new Response(`<html><script src="${CMD}/_next/static/chunks/pages/commander/login-123.js"></script></html>`, { status: 200 });
  }
  if (url.pathname.includes('/_next/')) {
    return new Response('bridge=1 check-subscription', { status: 200, headers: { 'content-type': 'application/javascript' } });
  }
  if (url.pathname === '/auth/sso') return new Response('<html>Signing In</html>', { status: 200 });
  if (url.pathname === '/api/health') {
    return Response.json({
      version: 'abc12345',
      auth: {
        staff_session_secret: true, supabase_service_role: true,
        supabase_jwt_secret: true, supabase_url: true,
        supabase_service_role_valid: true, dedicated_staff_session_secret: true,
      },
    }, { headers: { 'x-commander-version': 'abc12345' } });
  }
  if (url.pathname === '/api/commander/staff/verify-pin') {
    return Response.json({ success: true, data: { valid: false, staff: null, permissions: null } });
  }
  return Response.json({ error: 'Unauthorized' }, {
    status: 401,
    headers: { 'cache-control': 'private, no-store' },
  });
}

function fetchError(code) {
  return new TypeError('fetch failed', { cause: Object.assign(new Error('network request failed'), { code }) });
}

afterEach(() => vi.unstubAllGlobals());

describe('login bridge transport failures retain the failing origin and phase', () => {
  it.each([
    ['ENOTFOUND', 'dns'],
    ['EAI_AGAIN', 'dns'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls'],
    ['CERT_HAS_EXPIRED', 'tls'],
    ['ECONNRESET', 'connection'],
    ['ECONNREFUSED', 'connection'],
    ['UND_ERR_SOCKET', 'connection'],
    ['UND_ERR_CONNECT_TIMEOUT', 'timeout'],
    ['UND_ERR_BODY_TIMEOUT', 'timeout'],
  ])('classifies %s while still checking the Hub origin', async (code, phase) => {
    const requested = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      requested.push(url);
      if (url === `${CMD}/commander/login`) throw fetchError(code);
      return publicResponse(url);
    }));

    const report = await runLoginBridgeProbe(options);
    expect(report.ok).toBe(false);
    expect(report.failures).toContainEqual(expect.objectContaining({
      leg: 'commander', code: `commander_transport_${phase}`,
      detail: expect.stringContaining(`${CMD}/commander/login ${phase} failure (${code})`),
      duration_ms: expect.any(Number),
    }));
    expect(requested).toContain(`${HUB}/commander/login`);
    expect(requested).toContain(`${HUB}/api/auth/commander-sso`);
    expect(report.markdown).toContain(code);
    expect(report.markdown).not.toContain('probe itself completed without throwing');
  });

  it('reports both unavailable origins independently', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      throw fetchError(new URL(url).origin === CMD ? 'ENOTFOUND' : 'CERT_HAS_EXPIRED');
    }));
    const report = await runLoginBridgeProbe(options);
    expect(report.failures.map((row) => row.code)).toEqual(['commander_transport_dns', 'hub_transport_tls']);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('extracts known nested AggregateError codes without leaking messages, query strings or userinfo', async () => {
    const secret = 'synthetic-secret-do-not-print';
    const nested = Object.assign(new Error(`Authorization: Bearer ${secret}`), { code: 'ECONNRESET' });
    const aggregate = new AggregateError([nested], `password=${secret}`);
    const error = new TypeError(`fetch failed https://example.test/?token=${secret}`, { cause: aggregate });
    nested.cause = error; // traversal must terminate even for cyclic causes
    const asset = `https://user:${secret}@commander.example/_next/static/chunks/pages/commander/login-123.js?token=${secret}#${secret}`;
    const logs = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (url === `${CMD}/commander/login`) {
        return new Response(`<html><script src="${asset}"></script></html>`);
      }
      if (url === asset) throw error;
      return publicResponse(url);
    }));

    const report = await runLoginBridgeProbe({ ...options, log: (line) => logs.push(line) });
    expect(report.failures).toContainEqual(expect.objectContaining({ code: 'commander_transport_connection' }));
    expect(JSON.stringify({ report, logs })).not.toContain(secret);
    expect(report.markdown).toContain('ECONNRESET');
    const transport = report.failures.find((row) => row.code === 'commander_transport_connection');
    expect(transport.detail.length).toBeLessThanOrEqual(480);
  });

  it('never reflects an unrecognized error code or a primitive thrown value', async () => {
    const secret = 'synthetic-private-token';
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (url.startsWith(CMD)) throw { code: secret, message: secret, cause: secret };
      throw secret;
    }));
    const report = await runLoginBridgeProbe(options);
    expect(report.failures.map((row) => row.code)).toEqual(['commander_transport_network', 'hub_transport_network']);
    expect(JSON.stringify(report)).not.toContain(secret);
  });

  it('reports an abort deadline as a timeout and clears the pending request', async () => {
    let aborted = false;
    vi.stubGlobal('fetch', vi.fn((url, init) => {
      if (url === `${CMD}/commander/login`) {
        return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('aborted', 'AbortError'));
        }, { once: true }));
      }
      return Promise.resolve(publicResponse(url));
    }));
    const report = await runLoginBridgeProbe({ ...options, timeoutMs: 10 });
    expect(aborted).toBe(true);
    expect(report.failures).toContainEqual(expect.objectContaining({ code: 'commander_transport_timeout' }));
    expect(report.markdown).toContain('REQUEST_TIMEOUT');
  });

  it('classifies an actual socket closed before HTTP responds, without relying on a fabricated fetch error', async () => {
    // Close only after the request bytes have arrived. A socket destroyed on accept races
    // undici's connect: on Node 20 (CI), a reset that lands before the request is written
    // can leave fetch pending forever, so the probe correctly reports its own deadline
    // instead of the closed connection (2026-12-11, ~1 in 3000 connections on Node 20.20).
    // Waiting for the request removes that window and still proves the probe classifies
    // a real server that accepted the request and hung up without an HTTP response.
    const received = [];
    const server = createServer((socket) => {
      socket.once('data', (chunk) => {
        received.push(chunk.toString('latin1').split('\r\n', 1)[0]);
        socket.destroy();
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    vi.stubGlobal('fetch', vi.fn((url, init) => (
      url.startsWith(origin) ? realFetch(url, init) : Promise.resolve(publicResponse(url))
    )));
    try {
      const report = await runLoginBridgeProbe({ ...options, commander: origin, timeoutMs: 20000 });
      expect(received).toEqual(['GET /commander/login HTTP/1.1']);
      expect(report.failures).toContainEqual(expect.objectContaining({
        leg: 'commander', code: 'commander_transport_connection', detail: expect.stringContaining(origin),
      }));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }, 30000);
});

describe('structural failures cannot trigger credential-bearing probe requests', () => {
  it('withholds credentials after a parking page responds 200', async () => {
    const email = 'synthetic-probe@example.test';
    const password = 'synthetic-password';
    const fetch = vi.fn(async () => new Response('<html>This Domain Is Parked</html>', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const report = await runLoginBridgeProbe({ ...options, email, password });
    expect(report.ok).toBe(false);
    expect(report.warnings).toContainEqual(expect.objectContaining({
      leg: 'prerequisite', name: 'signed-in leg was not attempted',
    }));
    for (const [url, init] of fetch.mock.calls) {
      expect(url).not.toContain('/auth/v1/token');
      expect(JSON.stringify(init)).not.toContain(email);
      expect(JSON.stringify(init)).not.toContain(password);
      expect(init.headers.authorization).toBeUndefined();
    }
  });

  it('still starts the authenticated leg after all structural checks pass', async () => {
    const fetch = vi.fn(async (url) => publicResponse(url));
    vi.stubGlobal('fetch', fetch);
    const report = await runLoginBridgeProbe({ ...options, email: 'synthetic-probe@example.test', password: 'synthetic-password' });
    expect(fetch.mock.calls.some(([url]) => url.endsWith('/auth/v1/token?grant_type=password'))).toBe(true);
    expect(report.failures).toEqual([expect.objectContaining({ leg: 'signed-in', name: 'Supabase password grant succeeds' })]);
  });

  it('retains the build-only local mode without reaching the Hub origin', async () => {
    const fetch = vi.fn(async () => { throw fetchError('ECONNREFUSED'); });
    vi.stubGlobal('fetch', fetch);
    const report = await runLoginBridgeProbe({ ...options, local: true });
    expect(report.ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(report.failures[0].code).toBe('commander_transport_connection');
  });

  it('continues into signed-in leg when an unauthenticated write canary answers 429', async () => {
    const customFetch = vi.fn(async (url) => {
      const u = new URL(url);
      if (u.pathname === '/api/commander/cashier/prepaid') {
        return Response.json({ error: 'Too Many Requests' }, { status: 429 });
      }
      return publicResponse(url);
    });
    const report = await runLoginBridgeProbe({
      ...options,
      fetchImpl: customFetch,
      email: 'synthetic-probe@example.test',
      password: 'synthetic-password',
    });
    expect(report.warnings).toContainEqual(expect.objectContaining({
      code: 'commander_canary_cashier_prepaid',
      ok: false,
      warnOnly: true,
    }));
    expect(customFetch.mock.calls.some(([url]) => url.endsWith('/auth/v1/token?grant_type=password'))).toBe(true);
    expect(report.failures).toEqual([
      expect.objectContaining({ leg: 'signed-in', name: 'Supabase password grant succeeds' }),
    ]);
  });

  it('rejects non-object JSON arrays on structural auth-refusal canaries and withholds credentials', async () => {
    const customFetch = vi.fn(async (url) => {
      const u = new URL(url);
      if (u.pathname === '/api/commander/staff/pin-lockouts') {
        return Response.json([], { status: 401 });
      }
      return publicResponse(url);
    });
    const report = await runLoginBridgeProbe({
      ...options,
      fetchImpl: customFetch,
      email: 'synthetic-probe@example.test',
      password: 'synthetic-password',
    });
    expect(report.ok).toBe(false);
    expect(report.failures).toContainEqual(expect.objectContaining({
      code: 'commander_canary_pin_lockouts',
      ok: false,
      warnOnly: false,
    }));
    expect(customFetch.mock.calls.some(([url]) => url.endsWith('/auth/v1/token?grant_type=password'))).toBe(false);
  });
});
