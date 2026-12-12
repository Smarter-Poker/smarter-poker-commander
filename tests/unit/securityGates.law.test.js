/**
 * THE 2026-12-10 SECURITY SWEEPS ARE PERMANENT GATES (law).
 *
 * That night's secret sweep (gitleaks 8.30.1 over the tree and history) was
 * run by hand. The `verify` job (which the required `build` check waits on,
 * see the JOB LAYOUT note in ci.yml) now runs scripts/ci/gitleaks-pr-scan.sh
 * over every commit a pull request adds, with a pinned, checksum-verified
 * gitleaks and .gitleaks.toml (both byte-identical in World Hub and Club
 * Arena). The script proves at run time that it refuses a generated key
 * before it scans. This pins the wiring, the pin, and the RFC 9116
 * security.txt this origin (commander.smarter.poker) serves.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('pull request secret gate', () => {
  it('runs inside the verify job the required build check waits on, on pull requests', () => {
    const ci = read('.github/workflows/ci.yml');
    const verify = ci.slice(ci.indexOf('\n  verify:'), ci.indexOf('\n  postgres:'));
    expect(verify).toContain('bash scripts/ci/gitleaks-pr-scan.sh "$PR_BASE_SHA" "$PR_HEAD_SHA"');
    expect(verify).toContain('fetch-depth: 0');
    const gate = ci.slice(ci.indexOf('\n  build:'), ci.indexOf('\n  notify-failure:'));
    // The gate needs verify (the job holding the secret scan); ciShards.law pins the full list.
    expect(gate).toMatch(/needs: \[verify, postgres, browser[^\]]*\]/);
  });

  it('pins and checksum-verifies gitleaks, proves it can fail, never prints a value', () => {
    const script = read('scripts/ci/gitleaks-pr-scan.sh');
    expect(script).toMatch(/^GITLEAKS_VERSION="8\.\d+\.\d+"$/m);
    expect(script).toMatch(/^GITLEAKS_SHA256="[0-9a-f]{64}"$/m);
    expect(script).toContain('sha256sum -c --status');
    expect(script).toContain('SELF-TEST FAILED');
    expect(script).toContain('--redact');
  });

  it('keeps the full default rule set; allowances narrow, never disable', () => {
    const config = read('.gitleaks.toml');
    expect(config).toMatch(/\[extend\]\s*\nuseDefault = true/);
    expect(config).not.toMatch(/disabledRules|^\s*\[\[rules\]\]/m);
  });
});

describe('security.txt (RFC 9116)', () => {
  it('is served from public/.well-known with the required fields', () => {
    const file = join(ROOT, 'public', '.well-known', 'security.txt');
    expect(existsSync(file)).toBe(true);
    const txt = readFileSync(file, 'utf8');
    const field = (name) => (txt.match(new RegExp(`^${name}: (.+)$`, 'm')) || [])[1];
    expect(field('Contact')).toBe('mailto:security@smarter.poker');
    expect(field('Canonical')).toBe('https://commander.smarter.poker/.well-known/security.txt');
    expect(field('Preferred-Languages')).toMatch(/\ben\b/);
    const expires = Date.parse(field('Expires'));
    expect(Number.isFinite(expires)).toBe(true);
    expect(expires).toBeGreaterThan(Date.now());
    expect(expires - Date.now()).toBeLessThanOrEqual(366 * 24 * 3600 * 1000);
  });

  it('is not swallowed by middleware, a redirect or a rewrite', () => {
    const middleware = read('middleware.ts');
    const matcher = middleware.slice(middleware.indexOf('matcher:'));
    const entries = [...matcher.slice(0, matcher.indexOf(']')).matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(entry).toMatch(/^\/(?:commander\/admin|api)\//);
    const config = read('next.config.js');
    expect(config).not.toMatch(/source:\s*'\/\.well-known|source:\s*'\/:path\*'/);
  });
});
