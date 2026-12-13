/**
 * Critical API 5xx Canary Probe unit tests.
 *
 * Verifies runCriticalApiCanaryChecks and its integration inside
 * runLoginBridgeProbe so HTTP 5xx or malformed-JSON regressions on
 * staff/verify-pin, cashier/prepaid, and members/[id] immediately record
 * failing probe rows (ok: false) for Open Claw alerting without mutating
 * production data or spending any venue PIN lockout budget.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  runCriticalApiCanaryChecks,
  runLoginBridgeProbe,
} from '../../src/lib/probe/loginBridgeProbe.mjs';

const CMD = 'https://commander.example';
const HUB = 'https://hub.example';

function healthyCanaryFetch(overrides = {}) {
  return vi.fn(async (url, init) => {
    const u = new URL(url);
    if (overrides[u.pathname]) {
      return overrides[u.pathname](url, init);
    }
    if (u.pathname === '/api/commander/staff/verify-pin') {
      return Response.json(
        { success: true, data: { valid: false, staff: null, permissions: null } },
        { status: 200 },
      );
    }
    if (u.pathname === '/api/commander/cashier/prepaid') {
      return Response.json(
        { success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } },
        { status: 401 },
      );
    }
    if (u.pathname === '/api/commander/members/00000000-0000-0000-0000-000000000000') {
      return Response.json(
        { success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } },
        { status: 401 },
      );
    }
    return Response.json({ error: 'Not Found' }, { status: 404 });
  });
}

function healthyStructuralFetch(canaryOverrides = {}) {
  const canaryFetch = healthyCanaryFetch(canaryOverrides);
  return vi.fn(async (url, init) => {
    const u = new URL(url);
    if (
      u.pathname === '/api/commander/staff/verify-pin' ||
      u.pathname === '/api/commander/cashier/prepaid' ||
      u.pathname === '/api/commander/members/00000000-0000-0000-0000-000000000000'
    ) {
      return canaryFetch(url, init);
    }
    if (u.pathname.endsWith('/commander/login')) {
      return new Response(
        `<html><script src="${CMD}/_next/static/chunks/pages/commander/login-123.js"></script></html>`,
        { status: 200 },
      );
    }
    if (u.pathname.includes('/_next/')) {
      return new Response('bridge=1 check-subscription', {
        status: 200,
        headers: { 'content-type': 'application/javascript' },
      });
    }
    if (u.pathname === '/auth/sso') {
      return new Response('<html>Signing In</html>', { status: 200 });
    }
    if (u.pathname === '/api/health') {
      return Response.json(
        {
          version: 'abc12345',
          auth: {
            staff_session_secret: true,
            supabase_service_role: true,
            supabase_jwt_secret: true,
            supabase_url: true,
            supabase_service_role_valid: true,
            dedicated_staff_session_secret: true,
          },
        },
        { headers: { 'x-commander-version': 'abc12345' } },
      );
    }
    if (u.pathname === '/api/auth/sso-exchange') {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const status = body.token === 'not-a-token' ? 400 : 401;
      return Response.json({ error: 'Invalid Token' }, { status });
    }
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('runCriticalApiCanaryChecks', () => {
  it('passes all 3 checks when verify-pin returns 200 valid=false and guarded routes return 401', async () => {
    const fetchImpl = healthyCanaryFetch();
    const report = await runCriticalApiCanaryChecks({
      commander: `${CMD}/`,
      fetchImpl,
      timeoutMs: 5000,
    });

    expect(report.ok).toBe(true);
    expect(report.failures).toEqual([]);
    expect(report.results).toHaveLength(3);
    expect(report.results.every((row) => row.ok && row.warnOnly === false)).toBe(true);

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const [pinCall, prepaidCall, memberCall] = fetchImpl.mock.calls;

    expect(pinCall[0]).toBe(`${CMD}/api/commander/staff/verify-pin`);
    expect(pinCall[1].method).toBe('POST');
    expect(JSON.parse(pinCall[1].body)).toEqual({
      venue_id: 'canary invalid!@#',
      pin_code: '0000',
    });
    expect(pinCall[1].headers['x-staff-session']).toBeUndefined();

    expect(prepaidCall[0]).toBe(`${CMD}/api/commander/cashier/prepaid`);
    expect(prepaidCall[1].method).toBe('POST');
    expect(prepaidCall[1].body).toBe('{}');
    expect(prepaidCall[1].headers['x-staff-session']).toBeUndefined();

    expect(memberCall[0]).toBe(`${CMD}/api/commander/members/00000000-0000-0000-0000-000000000000`);
    expect(memberCall[1].method).toBe('PUT');
    expect(memberCall[1].body).toBe('{}');
    expect(memberCall[1].headers['x-staff-session']).toBeUndefined();
  });

  it('accepts HTTP 403 JSON responses on cashier/prepaid and members/[id]', async () => {
    const fetchImpl = healthyCanaryFetch({
      '/api/commander/cashier/prepaid': () => Response.json({ success: false, error: 'Forbidden' }, { status: 403 }),
      '/api/commander/members/00000000-0000-0000-0000-000000000000': () =>
        Response.json({ success: false, error: 'Forbidden' }, { status: 403 }),
    });
    const report = await runCriticalApiCanaryChecks({ commander: CMD, fetchImpl, timeoutMs: 5000 });
    expect(report.ok).toBe(true);
    expect(report.results.every((row) => row.ok)).toBe(true);
  });

  it('fails the verify-pin canary check when staff/verify-pin returns HTTP 500', async () => {
    const fetchImpl = healthyCanaryFetch({
      '/api/commander/staff/verify-pin': () =>
        Response.json(
          { success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } },
          { status: 500 },
        ),
    });
    const report = await runCriticalApiCanaryChecks({ commander: CMD, fetchImpl, timeoutMs: 5000 });

    expect(report.ok).toBe(false);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]).toMatchObject({
      code: 'commander_canary_verify_pin',
      ok: false,
      warnOnly: false,
      detail: expect.stringContaining('HTTP 500'),
    });
    const passing = report.results.filter((row) => row.ok);
    expect(passing).toHaveLength(2);
  });

  it('fails verify-pin canary on malformed JSON, unexpected valid=true, or non-200 status', async () => {
    const malformed = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl: healthyCanaryFetch({
        '/api/commander/staff/verify-pin': () => new Response('<html>502</html>', { status: 200 }),
      }),
      timeoutMs: 5000,
    });
    expect(malformed.ok).toBe(false);
    expect(malformed.failures[0].code).toBe('commander_canary_verify_pin');
    expect(malformed.failures[0].detail).toContain('malformed');

    const unexpectedValid = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl: healthyCanaryFetch({
        '/api/commander/staff/verify-pin': () => Response.json({ success: true, data: { valid: true } }, { status: 200 }),
      }),
      timeoutMs: 5000,
    });
    expect(unexpectedValid.ok).toBe(false);
    expect(unexpectedValid.failures[0].code).toBe('commander_canary_verify_pin');

    const status401 = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl: healthyCanaryFetch({
        '/api/commander/staff/verify-pin': () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
      }),
      timeoutMs: 5000,
    });
    expect(status401.ok).toBe(false);
    expect(status401.failures[0].detail).toContain('status=401');
  });

  it('fails the cashier/prepaid canary check when it returns HTTP 500 or non-JSON', async () => {
    const serverErr = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl: healthyCanaryFetch({
        '/api/commander/cashier/prepaid': () =>
          Response.json({ success: false, error: 'Prepaid Card Operation Unconfirmed' }, { status: 500 }),
      }),
      timeoutMs: 5000,
    });
    expect(serverErr.ok).toBe(false);
    expect(serverErr.failures).toHaveLength(1);
    expect(serverErr.failures[0]).toMatchObject({
      code: 'commander_canary_cashier_prepaid',
      ok: false,
      detail: expect.stringContaining('HTTP 500'),
    });

    const badBody = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl: healthyCanaryFetch({
        '/api/commander/cashier/prepaid': () => new Response('plain-text-error', { status: 401 }),
      }),
      timeoutMs: 5000,
    });
    expect(badBody.ok).toBe(false);
    expect(badBody.failures[0]).toMatchObject({
      code: 'commander_canary_cashier_prepaid',
      ok: false,
      detail: expect.stringContaining('malformed'),
    });
  });

  it('fails the members/[id] PUT canary check when it returns HTTP 500', async () => {
    const report = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl: healthyCanaryFetch({
        '/api/commander/members/00000000-0000-0000-0000-000000000000': () =>
          Response.json({ success: false, error: 'Internal Server Error' }, { status: 500 }),
      }),
      timeoutMs: 5000,
    });
    expect(report.ok).toBe(false);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]).toMatchObject({
      code: 'commander_canary_member_update',
      ok: false,
      detail: expect.stringContaining('HTTP 500'),
    });
  });

  it('catches network and timeout failures cleanly without throwing unhandled exceptions', async () => {
    const secret = 'canary-never-leak-token';
    const resetErr = new TypeError(`fetch failed ${secret}`, {
      cause: Object.assign(new Error(`socket error ${secret}`), { code: 'ECONNRESET' }),
    });
    const fetchImpl = healthyCanaryFetch({
      '/api/commander/staff/verify-pin': async () => {
        throw resetErr;
      },
      '/api/commander/cashier/prepaid': (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true },
          );
        }),
    });

    const report = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl,
      timeoutMs: 15,
    });

    expect(report.ok).toBe(false);
    expect(report.results).toHaveLength(3);
    expect(report.failures).toHaveLength(2);
    expect(report.failures[0]).toMatchObject({
      code: 'commander_canary_verify_pin',
      ok: false,
      detail: expect.stringContaining('ECONNRESET'),
    });
    expect(report.failures[1]).toMatchObject({
      code: 'commander_canary_cashier_prepaid',
      ok: false,
      detail: expect.stringContaining('REQUEST_TIMEOUT'),
    });
    expect(report.results[2]).toMatchObject({
      code: 'commander_canary_member_update',
      ok: true,
    });
    expect(JSON.stringify(report)).not.toContain(secret);
  });

  it('runs inside runLoginBridgeProbe in both remote and local modes and alerts on 500', async () => {
    vi.stubGlobal('fetch', healthyStructuralFetch({
      '/api/commander/staff/verify-pin': () =>
        Response.json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } }, { status: 500 }),
    }));
    const failedRemote = await runLoginBridgeProbe({ commander: CMD, hub: HUB, log: () => {} });
    expect(failedRemote.ok).toBe(false);
    expect(failedRemote.failures).toContainEqual(
      expect.objectContaining({
        code: 'commander_canary_verify_pin',
        ok: false,
        detail: expect.stringContaining('HTTP 500'),
      }),
    );

    vi.stubGlobal('fetch', healthyStructuralFetch());
    const localReport = await runLoginBridgeProbe({
      commander: 'http://127.0.0.1:3199',
      hub: HUB,
      local: true,
      log: () => {},
    });
    expect(localReport.results.some((r) => r.code === 'commander_canary_verify_pin' && r.ok)).toBe(true);
    expect(localReport.results.some((r) => r.code === 'commander_canary_cashier_prepaid' && r.ok)).toBe(true);
    expect(localReport.results.some((r) => r.code === 'commander_canary_member_update' && r.ok)).toBe(true);
  });
});
