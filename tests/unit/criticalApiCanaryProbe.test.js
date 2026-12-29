/**
 * Critical API 5xx Canary Probe unit tests.
 *
 * Verifies runCriticalApiCanaryChecks and its integration inside
 * runLoginBridgeProbe so HTTP 5xx, auth-bypass 200, or malformed/array JSON
 * regressions on staff/verify-pin, cashier/prepaid, members/[id],
 * staff/pin-lockouts, and reports/card-time-adjustments immediately record
 * failing probe rows (ok: false) for Open Claw alerting without mutating
 * production data or spending any venue PIN lockout budget, while 429
 * rate-limit responses record warnOnly without cascading or blocking signedInLeg.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  runCriticalApiCanaryChecks,
  runLoginBridgeProbe,
} from '../../src/lib/probe/loginBridgeProbe.mjs';

const CMD = 'https://commander.example';
const HUB = 'https://hub.example';
const SUPA = 'https://supabase.example';

const PHASE56_CANARY_PATHS = new Set([
  '/api/commander/tournaments/00000000-0000-0000-0000-000000000000/icm-chop',
  '/api/commander/cashier/chip-runner',
  '/api/commander/cashier/front-money',
  '/api/commander/admin/probe-health',
  '/api/commander/system/hardware-fleet',
  '/api/commander/admin/webhooks',
]);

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
    if (PHASE56_CANARY_PATHS.has(u.pathname)) {
      return Response.json(
        { success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } },
        { status: 401, headers: { 'cache-control': 'private, no-store' } },
      );
    }
    if (
      u.pathname === '/api/commander/cashier/prepaid' ||
      u.pathname === '/api/commander/members/00000000-0000-0000-0000-000000000000' ||
      u.pathname === '/api/commander/staff/pin-lockouts' ||
      u.pathname === '/api/commander/reports/card-time-adjustments'
    ) {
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
      u.pathname === '/api/commander/members/00000000-0000-0000-0000-000000000000' ||
      u.pathname === '/api/commander/staff/pin-lockouts' ||
      u.pathname === '/api/commander/reports/card-time-adjustments' ||
      PHASE56_CANARY_PATHS.has(u.pathname)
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

function healthyFullSignedInFetch(overrides = {}) {
  const venueId = 1996;
  const userId = '11111111-1111-4111-8111-111111111111';
  const ssoToken = 'a'.repeat(64);
  let ssoExchanged = false;
  const validStaff = { user_id: userId, venue_id: venueId, role: 'owner', session_ts: 1700000000000, sig: 'sig-v1' };
  const renewedStaff = { ...validStaff, sig: 'sig-v2' };
  const structural = healthyStructuralFetch();

  return vi.fn(async (url, init = {}) => {
    const u = new URL(url);
    const headers = init.headers || {};
    const hasStaffHeader = Boolean(headers['x-staff-session']);
    const authHeader = headers.authorization || headers.Authorization || '';
    const overrideKey = hasStaffHeader ? `SIGNED:${u.pathname}` : u.pathname;
    if (overrides[overrideKey]) {
      return overrides[overrideKey](url, init);
    }
    if (overrides[u.pathname] && !hasStaffHeader) {
      return overrides[u.pathname](url, init);
    }

    // Supabase password grant + magic-link OTP redemption
    if (u.origin === SUPA && u.pathname === '/auth/v1/token') {
      return Response.json({ access_token: 'tok-live', user: { id: userId } }, { status: 200 });
    }
    if (u.origin === SUPA && u.pathname === '/auth/v1/verify') {
      return Response.json({ access_token: 'tok-redeemed', user: { id: userId } }, { status: 200 });
    }

    // Hub SSO mint
    if (u.origin === HUB && u.pathname === '/api/auth/commander-sso') {
      if (authHeader === 'Bearer tok-live') {
        return Response.json({ url: `${CMD}/auth/sso?token=${ssoToken}&uid=${userId}` }, { status: 200 });
      }
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Commander SSO exchange (first call succeeds, replay returns 401)
    if (u.pathname === '/api/auth/sso-exchange') {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      if (body.token === ssoToken && body.uid === userId && !ssoExchanged) {
        ssoExchanged = true;
        return Response.json({ token: 'magic-hash-1', email: 'owner@example.test', type: 'magiclink' }, { status: 200 });
      }
      const status = body.token === 'not-a-token' ? 400 : 401;
      return Response.json({ error: 'Invalid Token' }, { status });
    }

    // Subscription -> signed staff session
    if (u.pathname === '/api/commander/check-subscription') {
      if (authHeader === 'Bearer tok-live') {
        return Response.json({ subscription: { active: true }, staff_session: validStaff }, { status: 200 });
      }
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Staff session verify / renew
    if (u.pathname === '/api/commander/staff-session/verify') {
      const parsed = hasStaffHeader ? JSON.parse(headers['x-staff-session']) : null;
      const authentic = parsed && (parsed.sig === validStaff.sig || parsed.sig === renewedStaff.sig) && parsed.venue_id === venueId;
      return authentic
        ? Response.json({ success: true, data: { authenticated: true } }, { status: 200 })
        : Response.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (u.pathname === '/api/commander/staff-session/renew') {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      const authentic = authHeader === 'Bearer tok-live' && body.session?.sig === validStaff.sig && body.session?.venue_id === venueId;
      return authentic
        ? Response.json({ staff_session: renewedStaff }, { status: 200 })
        : Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Settings read + write-path canary
    if (u.pathname === '/api/commander/settings') {
      const parsed = hasStaffHeader ? JSON.parse(headers['x-staff-session']) : null;
      const authentic = parsed && (parsed.sig === validStaff.sig || parsed.sig === renewedStaff.sig) && parsed.venue_id === venueId;
      if (!authentic) return Response.json({ error: 'Unauthorized' }, { status: 401 });
      if (init.method === 'PUT') {
        const body = JSON.parse(String(init.body || '{}'));
        if (body.venue_profile?.hours && body.venue_profile.hours.length > 80) {
          return Response.json({ success: false, error: 'Hours Too Long' }, { status: 400 });
        }
        return Response.json({ success: true, data: { room_open: Boolean(body.room_open) } }, { status: 200 });
      }
      return Response.json({ success: true, data: { room_open: true } }, { status: 200 });
    }

    if (u.pathname === '/api/commander/system-info' && hasStaffHeader) {
      return Response.json({ success: true, data: { health: { database: { status: 'healthy' } } } }, { status: 200 });
    }
    if (u.pathname === '/api/commander/admin/pin-verify') {
      if (authHeader === 'Bearer tok-live') {
        return Response.json({ success: false, error: 'PIN Must Be 4 Digits' }, { status: 400 });
      }
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (u.pathname === `/api/commander/tables/venue/${venueId + 1}` && hasStaffHeader) {
      return Response.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    // Signed-in core room read-API heartbeat (10 routes)
    if (hasStaffHeader && (
      u.pathname === `/api/commander/tables/venue/${venueId}` ||
      u.pathname === `/api/commander/games/venue/${venueId}` ||
      u.pathname === '/api/commander/waitlist' ||
      u.pathname === '/api/commander/tournaments' ||
      u.pathname === '/api/commander/members' ||
      u.pathname === '/api/commander/dealers' ||
      u.pathname === '/api/commander/staff/pin-lockouts' ||
      u.pathname === '/api/commander/reports/card-time-adjustments' ||
      u.pathname === '/api/commander/time-billing/sessions' ||
      u.pathname === '/api/commander/cashier'
    )) {
      return Response.json({ success: true, data: [] }, { status: 200 });
    }

    return structural(url, init);
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('runCriticalApiCanaryChecks', () => {
  it('passes all 5 checks when verify-pin returns 200 valid=false and guarded routes return 401', async () => {
    const fetchImpl = healthyCanaryFetch();
    const report = await runCriticalApiCanaryChecks({
      commander: `${CMD}/`,
      fetchImpl,
      timeoutMs: 5000,
    });

    expect(report.ok).toBe(true);
    expect(report.failures).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.results).toHaveLength(11);
    expect(report.results.every((row) => row.ok && row.warnOnly === false)).toBe(true);

    expect(fetchImpl).toHaveBeenCalledTimes(11);
    const [pinCall, prepaidCall, memberCall, lockoutsCall, adjustmentsCall] = fetchImpl.mock.calls;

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

    expect(lockoutsCall[0]).toBe(`${CMD}/api/commander/staff/pin-lockouts`);
    expect(lockoutsCall[1].method).toBe('GET');
    expect(lockoutsCall[1].body).toBeUndefined();
    expect(lockoutsCall[1].headers['x-staff-session']).toBeUndefined();

    expect(adjustmentsCall[0]).toBe(`${CMD}/api/commander/reports/card-time-adjustments`);
    expect(adjustmentsCall[1].method).toBe('GET');
    expect(adjustmentsCall[1].body).toBeUndefined();
    expect(adjustmentsCall[1].headers['x-staff-session']).toBeUndefined();
  });

  it('accepts HTTP 403 JSON responses on all 4 guarded auth-refusal canaries', async () => {
    const fetchImpl = healthyCanaryFetch({
      '/api/commander/cashier/prepaid': () => Response.json({ success: false, error: 'Forbidden' }, { status: 403 }),
      '/api/commander/members/00000000-0000-0000-0000-000000000000': () =>
        Response.json({ success: false, error: 'Forbidden' }, { status: 403 }),
      '/api/commander/staff/pin-lockouts': () => Response.json({ success: false, error: 'Forbidden' }, { status: 403 }),
      '/api/commander/reports/card-time-adjustments': () =>
        Response.json({ success: false, error: 'Forbidden' }, { status: 403 }),
    });
    const report = await runCriticalApiCanaryChecks({ commander: CMD, fetchImpl, timeoutMs: 5000 });
    expect(report.ok).toBe(true);
    expect(report.results).toHaveLength(11);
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
    expect(passing).toHaveLength(10);
  });

  it('fails the new GET auth-refusal canaries on HTTP 500 or unauthenticated HTTP 200', async () => {
    const serverErr = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl: healthyCanaryFetch({
        '/api/commander/staff/pin-lockouts': () =>
          Response.json({ success: false, error: 'Internal Server Error' }, { status: 500 }),
        '/api/commander/reports/card-time-adjustments': () =>
          Response.json({ success: true, data: { receipts: [] } }, { status: 200 }),
      }),
      timeoutMs: 5000,
    });
    expect(serverErr.ok).toBe(false);
    expect(serverErr.failures).toHaveLength(2);
    expect(serverErr.failures[0]).toMatchObject({
      code: 'commander_canary_pin_lockouts',
      ok: false,
      warnOnly: false,
      detail: expect.stringContaining('HTTP 500'),
    });
    expect(serverErr.failures[1]).toMatchObject({
      code: 'commander_canary_card_time_adjustments',
      ok: false,
      warnOnly: false,
      detail: expect.stringContaining('status=200'),
    });
  });

  it('rejects JSON arrays as malformed response bodies across canary checks', async () => {
    const report = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl: healthyCanaryFetch({
        '/api/commander/staff/verify-pin': () => Response.json([], { status: 200 }),
        '/api/commander/cashier/prepaid': () => Response.json(['unauthorized'], { status: 401 }),
        '/api/commander/staff/pin-lockouts': () => Response.json([], { status: 401 }),
        '/api/commander/reports/card-time-adjustments': () => Response.json([], { status: 403 }),
      }),
      timeoutMs: 5000,
    });
    expect(report.ok).toBe(false);
    expect(report.failures.map((row) => row.code)).toEqual([
      'commander_canary_verify_pin',
      'commander_canary_cashier_prepaid',
      'commander_canary_pin_lockouts',
      'commander_canary_card_time_adjustments',
    ]);
    for (const row of report.failures) {
      expect(row.detail).toContain('malformed');
    }
  });

  it('records HTTP 429 on unauthenticated write canaries as warnOnly without failing or blocking signedInLeg', async () => {
    const canaryOnly = await runCriticalApiCanaryChecks({
      commander: CMD,
      fetchImpl: healthyCanaryFetch({
        '/api/commander/staff/verify-pin': () => Response.json({ error: 'Too Many Requests' }, { status: 429 }),
        '/api/commander/cashier/prepaid': () => Response.json({ error: 'Too Many Requests' }, { status: 429 }),
        '/api/commander/members/00000000-0000-0000-0000-000000000000': () =>
          Response.json({ error: 'Too Many Requests' }, { status: 429 }),
      }),
      timeoutMs: 5000,
    });
    expect(canaryOnly.ok).toBe(true);
    expect(canaryOnly.failures).toEqual([]);
    expect(canaryOnly.warnings).toHaveLength(3);
    expect(canaryOnly.warnings.every((row) => row.ok === false && row.warnOnly === true && row.detail.includes('429'))).toBe(true);

    // Full probe run: 429 on write canaries warns only and STILL runs signedInLeg + all 10 heartbeats.
    const fullFetch = healthyFullSignedInFetch({
      '/api/commander/cashier/prepaid': () => Response.json({ error: 'Too Many Requests' }, { status: 429 }),
    });
    const probeReport = await runLoginBridgeProbe({
      commander: CMD,
      hub: HUB,
      supabaseUrl: SUPA,
      email: 'owner@example.test',
      password: 'synthetic-password',
      fetchImpl: fullFetch,
      log: () => {},
    });
    expect(probeReport.ok).toBe(true);
    expect(probeReport.failures).toEqual([]);
    expect(probeReport.warnings).toContainEqual(
      expect.objectContaining({ code: 'commander_canary_cashier_prepaid', ok: false, warnOnly: true }),
    );
    expect(probeReport.results).toContainEqual(
      expect.objectContaining({ leg: 'signed-in', code: 'commander_room_heartbeat', ok: true, detail: '10/10 ok' }),
    );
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
    expect(report.results).toHaveLength(11);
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
    expect(report.results[3]).toMatchObject({
      code: 'commander_canary_pin_lockouts',
      ok: true,
    });
    expect(report.results[4]).toMatchObject({
      code: 'commander_canary_card_time_adjustments',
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
    expect(localReport.results.some((r) => r.code === 'commander_canary_pin_lockouts' && r.ok)).toBe(true);
    expect(localReport.results.some((r) => r.code === 'commander_canary_card_time_adjustments' && r.ok)).toBe(true);
  });

  it('honors opts.fetchImpl consistently across both http() and runCriticalApiCanaryChecks()', async () => {
    const poisonedGlobalFetch = vi.fn(() => {
      throw new Error('globalThis.fetch must not be called when opts.fetchImpl is supplied');
    });
    vi.stubGlobal('fetch', poisonedGlobalFetch);
    const customFetch = healthyStructuralFetch();

    const report = await runLoginBridgeProbe({
      commander: CMD,
      hub: HUB,
      fetchImpl: customFetch,
      log: () => {},
    });

    expect(report.ok).toBe(true);
    expect(poisonedGlobalFetch).not.toHaveBeenCalled();
    expect(customFetch).toHaveBeenCalled();
    expect(customFetch.mock.calls.some(([u]) => u === `${CMD}/api/health`)).toBe(true);
    expect(customFetch.mock.calls.some(([u]) => u === `${CMD}/api/commander/staff/pin-lockouts`)).toBe(true);
    expect(customFetch.mock.calls.some(([u]) => u === `${CMD}/api/commander/reports/card-time-adjustments`)).toBe(true);
  });

  it('exercises all 4 new signed-in DB heartbeat routes and fails heartbeat on 500 or array JSON', async () => {
    const happyFetch = healthyFullSignedInFetch();
    const happy = await runLoginBridgeProbe({
      commander: CMD,
      hub: HUB,
      supabaseUrl: SUPA,
      email: 'owner@example.test',
      password: 'synthetic-password',
      fetchImpl: happyFetch,
      log: () => {},
    });
    expect(happy.ok).toBe(true);
    expect(happy.results).toContainEqual(
      expect.objectContaining({
        leg: 'signed-in',
        code: 'commander_room_heartbeat',
        ok: true,
        detail: '10/10 ok',
      }),
    );

    const calledUrls = happyFetch.mock.calls.map(([u]) => u);
    expect(calledUrls).toContain(`${CMD}/api/commander/staff/pin-lockouts`);
    expect(calledUrls).toContain(`${CMD}/api/commander/reports/card-time-adjustments?venue_id=1996&date=today`);
    expect(calledUrls).toContain(`${CMD}/api/commander/time-billing/sessions?venue_id=1996&limit=1`);
    expect(calledUrls).toContain(`${CMD}/api/commander/cashier?venue_id=1996&date=today&report=daily`);

    // Regressing any of the 4 new DB heartbeat endpoints (500 or array JSON) fails commander_room_heartbeat.
    const brokenFetch = healthyFullSignedInFetch({
      'SIGNED:/api/commander/staff/pin-lockouts': () =>
        Response.json({ success: false, error: 'Database Error' }, { status: 500 }),
      'SIGNED:/api/commander/cashier': () => Response.json([], { status: 200 }),
    });
    const broken = await runLoginBridgeProbe({
      commander: CMD,
      hub: HUB,
      supabaseUrl: SUPA,
      email: 'owner@example.test',
      password: 'synthetic-password',
      fetchImpl: brokenFetch,
      log: () => {},
    });
    expect(broken.ok).toBe(false);
    expect(broken.failures).toContainEqual(
      expect.objectContaining({
        leg: 'signed-in',
        code: 'commander_room_heartbeat',
        ok: false,
        detail: expect.stringContaining('pin-lockouts=500'),
      }),
    );
    expect(broken.failures[0].detail).toContain('cashier-daily=200');
  });
});
