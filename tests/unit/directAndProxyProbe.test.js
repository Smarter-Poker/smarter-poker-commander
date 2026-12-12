/**
 * DIRECT + WORLD HUB PROXIED POST-DEPLOY SMOKE & SANDBOX PROBE CONTRACTS (2026-12-12, r4 Item #5)
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  GUARDED_API_PATHS,
  PAGE_SHELL_PATHS,
  toProxyApiPath,
  evaluateDirectAndProxyProbe,
  runDirectAndProxyProbe,
} from '../../scripts/probe-direct-and-proxy.mjs';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('direct and World Hub proxied post-deploy smoke probe', () => {
  it('rewrites Commander /api/* paths to /api/commander/*', () => {
    expect(toProxyApiPath('/api/usage')).toBe('/api/commander/usage');
    expect(toProxyApiPath('/api/reports/title31')).toBe('/api/commander/reports/title31');
  });

  it('passes when both direct and proxy origins serve the same healthy SHA, guard APIs with 401, and return 200 for page shells', async () => {
    const fakeFetch = async (url) => {
      if (url.endsWith('/health')) {
        return {
          status: 200,
          json: async () => ({ status: 'ok', version: 'dd372d06', auth: { ready: true } }),
        };
      }
      if (url.includes('/api/')) return { status: 401, json: async () => ({ error: 'unauthorized' }) };
      return { status: 200, json: async () => ({}) };
    };
    const res = await runDirectAndProxyProbe({ fetchImpl: fakeFetch });
    expect(res.ok).toBe(true);
    expect(res.version).toBe('dd372d06');
    expect(res.checkedApis).toBe(GUARDED_API_PATHS.length * 2);
    expect(res.checkedPages).toBe(PAGE_SHELL_PATHS.length * 2);
    expect(res.failures).toEqual([]);
  });

  it('fails on direct vs proxy version skew, unguarded 200/404 APIs, or 500 page shells', () => {
    const res = evaluateDirectAndProxyProbe({
      directHealth: { status: 200, body: { status: 'ok', version: 'aaaaaaaa', auth: { ready: true } } },
      proxyHealth: { status: 200, body: { status: 'ok', version: 'bbbbbbbb', auth: { ready: true } } },
      apiChecks: [
        { origin: 'direct', path: '/api/usage', status: 404 },
        { origin: 'proxy', path: '/api/commander/usage', status: 200 },
      ],
      pageChecks: [{ origin: 'proxy', path: '/commander/reports', status: 500 }],
    });
    expect(res.ok).toBe(false);
    expect(res.failures.length).toBe(4);
    expect(res.failures.join('\n')).toMatch(/version skew/);
    expect(res.failures.join('\n')).toMatch(/got 404/);
    expect(res.failures.join('\n')).toMatch(/got 200/);
    expect(res.failures.join('\n')).toMatch(/got 500/);
  });

  it('fails closed when version is omitted on either direct or proxied health response', () => {
    const res = evaluateDirectAndProxyProbe({
      directHealth: { status: 200, body: { status: 'ok', auth: { ready: true } } },
      proxyHealth: { status: 200, body: { status: 'ok', version: 'bbbbbbbb', auth: { ready: true } } },
    });
    expect(res.ok).toBe(false);
    expect(res.failures.join('\n')).toMatch(/missing version field/);
  });

  it('is wired into login-bridge-probe.yml without suppressing incident alerting, and sandbox spec passes assertSandbox safely', () => {
    const loginProbe = read('.github/workflows/login-bridge-probe.yml');
    expect(loginProbe).toContain('node scripts/probe-direct-and-proxy.mjs');
    expect(loginProbe).toMatch(/id: direct_proxy_smoke\n\s+continue-on-error: true/);
    expect(loginProbe).toContain("if: steps.probe.outcome == 'failure' || steps.direct_proxy_smoke.outcome == 'failure'");
    expect(loginProbe).toContain("if: steps.probe.outcome == 'success' && steps.direct_proxy_smoke.outcome == 'success'");
    const floorProbe = read('.github/workflows/floor-sandbox-probe.yml');
    expect(floorProbe).toContain('tests/e2e/reports-systems-sandbox-probe.spec.ts');
    expect(floorProbe).toContain('(floor-sandbox|reports-sandbox)');
    const sandboxSpec = read('tests/e2e/reports-systems-sandbox-probe.spec.ts');
    expect(sandboxSpec).toContain('assertSandbox(api, { configuredVenueId: CONFIGURED_VENUE, sessionVenueId })');
    expect(sandboxSpec).toContain("x-staff-session");
  });
});
