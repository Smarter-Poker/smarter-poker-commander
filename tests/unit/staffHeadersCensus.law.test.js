/**
 * SIGNED-IN STAFF HEADER CENSUS IS WIRED AND CANNOT PASS SILENTLY (2026-11-28)
 *
 * tests/e2e/staff-headers.spec.ts signs in as the probe account and opens
 * EVERY non-redirect Club Commander staff page in production (85/85: 66
 * unlocked header pages + 19 PIN/admin-gated pages). A spec nobody runs proves
 * nothing, so this pins the wiring: the existing login-bridge-probe workflow's
 * e2e job runs it (no new workflow, no new schedule), it is not advisory, a
 * missing secret is announced rather than reported green, the screenshots are
 * uploaded, and the spec asserts 85/85 coverage (headers on unlocked routes,
 * PIN/admin gate or unlocked header on gated routes, zero Application errors
 * and zero uncaught page errors everywhere).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('staff header census', () => {
  const wf = read('.github/workflows/login-bridge-probe.yml');
  const e2e = wf.slice(wf.indexOf('\n  e2e:'));
  const step = e2e.slice(e2e.indexOf('every staff page shows its #SmarterDesign header'), e2e.indexOf('Upload staff page screenshots'));

  it('runs in the existing e2e job of the existing workflow, with the probe secrets', () => {
    expect(step).toMatch(/npx playwright test tests\/e2e\/staff-headers\.spec\.ts --project=chromium/);
    expect(step).toMatch(/PLAYWRIGHT_TEST_EMAIL: \$\{\{ secrets\.PROBE_EMAIL \}\}/);
    expect(step).toMatch(/PLAYWRIGHT_TEST_PASSWORD: \$\{\{ secrets\.PROBE_PASSWORD \}\}/);
    expect(step).toMatch(/PLAYWRIGHT_BASE_URL: https:\/\/commander\.smarter\.poker/);
    const others = readdirSync(join(ROOT, '.github/workflows'))
      .filter((f) => f !== 'login-bridge-probe.yml')
      .filter((f) => read(`.github/workflows/${f}`).includes('staff-headers.spec'));
    expect(others, 'the census belongs to login-bridge-probe.yml only').toEqual([]);
  });

  it('adds no schedule and is never advisory', () => {
    expect(wf.match(/cron:/g)).toHaveLength(1);
    expect(wf).toMatch(/workflow_dispatch:/);
    expect(step).not.toMatch(/continue-on-error/);
  });

  it('says so when the secrets are missing instead of passing quietly', () => {
    expect(step).toMatch(/::notice title=Staff header census skipped::/);
    expect(step).toMatch(/GITHUB_STEP_SUMMARY/);
    const spec = read('tests/e2e/staff-headers.spec.ts');
    expect(spec).toMatch(/test\.skip\(!FAKE && \(!EMAIL \|\| !PASSWORD\),\s*'PROBE_EMAIL \/ PROBE_PASSWORD secrets are not set/);
  });

  it('uploads the screenshots', () => {
    const upload = e2e.slice(e2e.indexOf('Upload staff page screenshots'));
    // Pinned to a commit SHA with its release named (2026-12-11, check-actions-pinned.mjs).
    expect(upload).toMatch(/actions\/upload-artifact@[0-9a-f]{40} # v4\./);
    expect(upload).toMatch(/path: test-results\/staff-headers\//);
  });

  it('the spec verifies 85/85 staff routes (66 unlocked headers + 19 PIN/admin-gated) with zero page or Application errors', () => {
    const spec = read('tests/e2e/staff-headers.spec.ts');
    // The census iterates the route registry (2026-12-11), which is PAGE_HEADERS plus
    // the headless staff pages; staffRouteRegistry.law.test.js pins the rest.
    expect(spec).toMatch(/import \{ CENSUS_ROUTES, HEADLESS_STAFF_ROUTES \} from '\.\.\/\.\.\/src\/components\/commander\/shared\/staffRouteRegistry\.js'/);
    expect(spec).toMatch(/locator\('\[data-page-image-header\]'\)/);
    expect(spec).toMatch(/locator\('\[data-page-help\]'\)[^;]*toHaveCount\(1/);
    expect(spec).toMatch(/export const SENSITIVE_ROUTES = \\\[/);
    expect(spec).toMatch(/nextConfig\.redirects\(\)/);
    // All 19 PIN/admin-gated routes are visited live instead of skipped.
    expect(spec).toMatch(/gate:\s*'pin'/);
    expect(spec).toMatch(/gate:\s*'admin'/);
    expect(spec).toMatch(/\.cmd-pin-gate-overlay/);
    expect(spec).toMatch(/Access Restricted/);
    expect(spec).toMatch(/\/commander\/admin\/pin-entry/);
    expect(spec).toMatch(/Admin PIN/);
    expect(spec).toMatch(/page\.on\('pageerror'/);
    expect(spec).toMatch(/Application error/);
    // Minimum coverage pinned to all 85 staff routes.
    expect(spec).toMatch(/const MIN_VISITED = CENSUS_ROUTES\.length;/);
    expect(spec).toMatch(/toBeGreaterThanOrEqual\(Math\.max\(MIN_VISITED,\s*totalTarget\)\)/);
    expect(spec).toMatch(/\[staff-headers\] visited \$\{visited\} of \$\{totalTarget\} staff routes/);
    // SENSITIVE_ROUTES really is where the spec looks for it, and CommanderLayout still renders the PIN gate selector.
    expect(read('vendor/commander-shared/src/lib/commander/roleAccess.js')).toMatch(/export const SENSITIVE_ROUTES = \[/);
    expect(read('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx')).toMatch(/className="cmd-pin-gate-overlay"/);
    expect(read('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx')).toMatch(/className="cmd-pin-gate-title">Access Restricted</);

    // 2026-12-02 regression pin: pages/commander/admin/pin-entry.tsx changed its <h1>
    // to "Admin PIN Required", breaking tests/e2e/staff-headers.spec.ts on all 3 admin routes.
    // Pin both branches of the <h1> against the exact regex in staff-headers.spec.ts before merge.
    const pinEntrySrc = read('pages/commander/admin/pin-entry.tsx');
    const h1Match = pinEntrySrc.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
    expect(h1Match, 'pin-entry.tsx must render an <h1>').toBeTruthy();
    const headingRegexMatch = spec.match(/Admin PIN heading`\)\.toHaveText\((\/[^/]+\/[a-z]*)\)/);
    expect(headingRegexMatch, 'staff-headers.spec.ts must declare Admin PIN heading regex').toBeTruthy();
    const headingPattern = new RegExp(
      headingRegexMatch[1].slice(1, headingRegexMatch[1].lastIndexOf('/')),
      headingRegexMatch[1].slice(headingRegexMatch[1].lastIndexOf('/') + 1)
    );
    const ternaryMatch = h1Match[1].match(/\?\s*'([^']+)'\s*:\s*'([^']+)'/);
    expect(ternaryMatch, 'pin-entry.tsx <h1> must expose setup + verify heading strings').toBeTruthy();
    for (const heading of [ternaryMatch[1], ternaryMatch[2]]) {
      expect(heading, `pin-entry.tsx <h1> "${heading}" must match staff-headers.spec.ts ${headingRegexMatch[1]}`).toMatch(headingPattern);
    }
  });

  it('login-bridge.spec.ts and login-bridge-probe.yml push triggers stay pinned to the real login/SSO/probe files', () => {
    const loginSrc = read('pages/commander/login.js');
    const ssoSrc = read('pages/auth/sso.js');
    const bridgeSpec = read('tests/e2e/login-bridge.spec.ts');

    // Pin key user-facing copy contracts asserted by tests/e2e/login-bridge.spec.ts
    expect(bridgeSpec).toMatch(/continue as/i);
    expect(loginSrc).toMatch(/Continue As/i);
    expect(bridgeSpec).toMatch(/not signed in to smarter\\\.poker/i);
    expect(loginSrc).toMatch(/Not Signed In To Smarter\.Poker/i);
    expect(bridgeSpec).toMatch(/session has expired/i);
    expect(loginSrc).toMatch(/Session Has Expired/i);
    expect(bridgeSpec).toMatch(/sign-in failed/i);
    expect(ssoSrc).toMatch(/Sign-In Failed/i);
    expect(bridgeSpec).toMatch(/sign in manually/i);
    expect(ssoSrc).toMatch(/Sign In Manually/i);

    // Pin push path triggers in login-bridge-probe.yml so merges touching guarded probe endpoints
    // or admin PIN entry auto-verify production within minutes rather than waiting for cron.
    for (const requiredPath of [
      'pages/api/settings.js',
      'pages/api/system-info.js',
      'pages/api/staff-session/**',
      'pages/api/internal/login-bridge-probe.js',
      'pages/commander/admin/pin-entry.tsx',
      'src/lib/commander/auth.js',
      'src/lib/probe/**',
      'tests/e2e/login-bridge.spec.ts',
      'tests/e2e/staffMenuGeometry.ts',
    ]) {
      expect(wf, `login-bridge-probe.yml on.push.paths must include ${requiredPath}`).toContain(requiredPath);
    }
  });
});

describe('the probe job outlives its own bounded deploy wait', () => {
  it('caps checkout time and fetches history only for push parity, with required sparse inputs', () => {
    const wf = read('.github/workflows/login-bridge-probe.yml');
    const checkouts = wf.split('uses: actions/checkout@').slice(1).map(part => part.split('\n      - ')[0]);
    expect(checkouts).toHaveLength(4);
    for (const checkout of checkouts) expect(checkout).toContain('timeout-minutes: 5');
    for (const [index, checkout] of checkouts.slice(0, 3).entries()) {
      expect(checkout).toContain("fetch-depth: ${{ github.event_name == 'push' && 25 || 1 }}");
      expect(checkout).toContain('sparse-checkout-cone-mode: true');
      const paths = checkout.split('sparse-checkout: |')[1].trim().split(/\s+/);
      expect(paths).toEqual(expect.arrayContaining(['.github/scripts', 'scripts/ci', 'src/lib/probe']));
      if (index > 0) {
        expect(paths).toEqual(expect.arrayContaining(['tests/e2e', 'vendor/commander-shared']));
        if (index === 1) expect(paths).toContain('src/components/commander/shared');
      }
    }
    expect(checkouts[3]).toContain('fetch-depth: 1');
  });

  it('timeout-minutes covers 60 tries x (10 s sleep + 15 s curl) plus the probe', () => {
    const wf = read('.github/workflows/login-bridge-probe.yml');
    const probe = wf.slice(wf.indexOf('\n  probe:'), wf.indexOf('\n  e2e:'));
    const limit = Number(probe.match(/timeout-minutes: (\d+)/)[1]);
    const wait = read('.github/scripts/wait-for-commander-production.sh');
    expect(wf.match(/if: github.event_name == 'push'\s*(?:#[^\n]*\s*)*run: bash \.github\/scripts\/wait-for-commander-production\.sh/g)).toHaveLength(3);
    expect(wait).toMatch(/for i in \$\(seq 1 60\)/);
    expect(wait).toMatch(/curl -s --max-time 15/);
    expect(wait).toMatch(/sleep 10/);
    expect(limit * 60).toBeGreaterThan(60 * (10 + 15) + 120);
    const e2e = wf.slice(wf.indexOf('\n  e2e:'));
    expect(Number(e2e.match(/timeout-minutes: (\d+)/)[1]) * 60).toBeGreaterThan(60 * 25 + 20 * 60);
  });
});
