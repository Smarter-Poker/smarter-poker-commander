/**
 * CI RUNS IN PARALLEL JOBS BEHIND ONE REQUIRED CHECK (2026-12-11, r3 ci-speed).
 *
 * Branch protection on main requires one check, `build`. The browser suites
 * (Playwright specs and the API resilience pass) took 13 of the old single
 * job's 16-19 minutes, one after the other. They now run as six shards beside
 * `verify` and `postgres`, and `build` is a gate job that needs all of them.
 * These laws keep the gate honest: it must need every other job, always run,
 * fail on anything but success, and the shards must cover every spec and
 * every route exactly once.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { shardRoutes } from '../../scripts/check-api-resilience.mjs';

const ROOT = join(__dirname, '..', '..');
const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const jobsText = ci.slice(ci.indexOf('\njobs:\n'));
const jobIds = [...jobsText.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)].map((m) => m[1]);
const job = (id) => {
  const start = jobsText.search(new RegExp(`^  ${id}:\\s*$`, 'm'));
  const rest = jobsText.slice(start + 1);
  const next = rest.search(/^ {2}[A-Za-z0-9_-]+:\s*$/m);
  return next === -1 ? rest : rest.slice(0, next);
};

describe('the required build check', () => {
  const gate = job('build');
  const needs = /^ {4}needs: \[([^\]]*)\]$/m.exec(gate)[1].split(',').map((s) => s.trim());

  it('needs every other job in the workflow', () => {
    const others = jobIds.filter((id) => id !== 'build' && id !== 'notify-failure');
    expect(others.sort()).toEqual([...needs].sort());
    expect(needs).toEqual(expect.arrayContaining(['verify', 'postgres', 'browser']));
  });

  it('always runs, reports as build, and is red unless every needed job succeeded', () => {
    expect(gate).toMatch(/^ {4}if: \$\{\{ always\(\) \}\}$/m);
    expect(gate).not.toMatch(/^ {4}name:/m);
    expect(gate).toContain('NEEDS: ${{ toJSON(needs) }}');
    expect(gate).toContain('select(.value.result != "success")');
    expect(gate).toContain(`if [ "$count" != "${needs.length}" ]`);
    expect(gate).not.toMatch(/continue-on-error/);
  });
});

describe('the browser shards', () => {
  const browser = job('browser');
  const shards = JSON.parse(/^ {8}shard: (\[[\d, ]+\])$/m.exec(browser)[1]);

  it('number 1..N and both suites split by the same N', () => {
    expect(shards).toEqual(Array.from({ length: shards.length }, (_, i) => i + 1));
    expect(browser).toContain(`--shard="\${{ matrix.shard }}" --total=${shards.length}`);
    expect(browser).toContain(`RESILIENCE_SHARD: \${{ matrix.shard }}/${shards.length}`);
    expect(browser).toContain(`name: browser (\${{ matrix.shard }}/${shards.length})`);
    expect(browser).toMatch(/fail-fast: false/);
    expect(browser).toMatch(/- name: Every staff page survives a bad API answer\n\s+# [^\n]*\n\s+if: \$\{\{ !cancelled\(\) \}\}/);
  });

  it('still run every spec the single job ran', () => {
    const step = browser.slice(browser.indexOf('- name: Dashboard, room opening and waitlist browser checks'));
    // The list moved to scripts/ci/browser-specs.txt (2026-12-11); the step reads it.
    expect(step).toContain('scripts/ci/browser-specs.txt');
    expect(step).toContain('npx playwright test "${SPECS[@]}"');
    const listed = readFileSync(new URL('../../scripts/ci/browser-specs.txt', import.meta.url), 'utf8');
    for (const spec of [
      'cobalt-dashboard', 'venue-desk-renderer', 'room-opening-authority', 'waitlist-boards',
      'tournament-director-operations', 'tournament-operations-review', 'tournament-setup',
      'tournament-clock-screen', 'tournament-schedule', 'member-directory', 'commander-forms',
      'commander-metrics', 'reports-systems-lane-a', 'reports-systems-lane-b', 'reports-systems-lane-c',
      'reports-systems-lane-d', 'reports-systems-lane-e', 'reports-systems-lane-f',
    ]) {
      expect(listed).toContain(`tests/e2e/${spec}.spec.ts`);
    }
  });

  it('split the resilience routes so every route runs in exactly one shard', () => {
    const routes = Array.from({ length: 87 }, (_, i) => `/commander/r${i}`);
    const seen = shards.flatMap((i) => shardRoutes(routes, `${i}/${shards.length}`));
    expect(seen.sort()).toEqual([...routes].sort());
    expect(shardRoutes(routes, '')).toEqual(routes);
    for (const bad of ['0/4', '5/4', '1/0', 'x', '1-4']) expect(() => shardRoutes(routes, bad)).toThrow(/RESILIENCE_SHARD/);
  });
});

describe('the PostgreSQL invariants', () => {
  it('run in the postgres job the gate needs', () => {
    const pg = job('postgres');
    expect(pg).toMatch(/- name: Install PostgreSQL 17 for the isolated opening proof/);
    expect(pg).toMatch(/- name: Recorded room opening PostgreSQL invariants\n[\s\S]*node scripts\/ci\/test-room-opening-invariants\.mjs/);
    expect(job('verify')).not.toMatch(/Recorded room opening PostgreSQL invariants/);
  });
});

describe('single shared Next.js build artifact across CI shards', () => {
  it('builds Next.js exactly once (inside verify) and shares it with browser and device shards', () => {
    const buildSteps = ci.match(/^\s+run:\s*npm run build\s*$/gm) || [];
    expect(buildSteps.length, 'ci.yml should compile Next.js once and reuse the artifact across shards').toBe(1);
    const verify = job('verify');
    const browser = job('browser');
    const device = job('device');
    expect(verify).toMatch(/^\s+run:\s*npm run build\s*$/m);
    expect(verify).toContain('Upload shared Next.js production build');
    expect(verify).toContain('public/zxing/');
    expect(verify).toContain('public/tesseract/');
    expect(browser).toMatch(/^ {4}needs: \[verify\]$/m);
    expect(browser).toContain('Download shared Next.js production build');
    expect(browser).not.toMatch(/^\s+run:\s*npm run build\s*$/m);
    expect(device).toMatch(/^ {4}needs: \[verify\]$/m);
    expect(device).toContain('Download shared Next.js production build');
    expect(device).not.toMatch(/^\s+run:\s*npm run build\s*$/m);
  });
});
