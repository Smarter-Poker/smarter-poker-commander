/**
 * EVERY BROWSER SPEC RUNS SOMEWHERE (2026-12-11)
 *
 * Why this exists: on 2026-12-11 three new browser specs (owner reports,
 * accounting connections, Title 31 currency reports) were merged or nearly
 * merged without being added to CI, because the only place to add them was
 * one long shared Playwright line in ci.yml that every pull request edited
 * and that conflicted on almost every merge. The list now lives in
 * scripts/ci/browser-specs.txt (one spec per line); anything CI deliberately
 * skips is in scripts/ci/browser-specs-excluded.txt with the reason.
 *
 * This fails when a tests/e2e/*.spec.ts is in neither file, when a listed
 * spec does not exist, when a spec is listed twice or in both files, when an
 * exclusion has no reason, or when ci.yml stops reading the list.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const entries = (text) => text.split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);

const listed = entries(read('scripts/ci/browser-specs.txt'));
const excludedLines = entries(read('scripts/ci/browser-specs-excluded.txt'));
const excluded = excludedLines.map((l) => l.split('|')[0].trim());
const onDisk = readdirSync(join(ROOT, 'tests/e2e')).filter((f) => f.endsWith('.spec.ts')).map((f) => `tests/e2e/${f}`);

describe('browser spec list', () => {
  it('lists or excludes every spec on disk', () => {
    const missing = onDisk.filter((f) => !listed.includes(f) && !excluded.includes(f));
    expect(missing, 'add each to scripts/ci/browser-specs.txt, or to browser-specs-excluded.txt with a reason').toEqual([]);
  });

  it('names only specs that exist, each once, in one file', () => {
    expect([...listed, ...excluded].filter((f) => !existsSync(join(ROOT, f)))).toEqual([]);
    expect(listed.filter((f, i) => listed.indexOf(f) !== i)).toEqual([]);
    expect(listed.filter((f) => excluded.includes(f))).toEqual([]);
    for (const f of listed) expect(f).toMatch(/^tests\/e2e\/[\w.-]+\.spec\.ts$/);
  });

  it('gives every exclusion a reason', () => {
    for (const line of excludedLines) {
      const [, reason = ''] = line.split('|');
      expect(reason.trim().length, `${line} needs "| reason"`).toBeGreaterThan(20);
    }
  });

  it('is what the required browser shards run', () => {
    const ci = read('.github/workflows/ci.yml');
    const step = ci.slice(ci.indexOf('- name: Dashboard, room opening and waitlist browser checks'));
    expect(step).toMatch(/mapfile -t SPECS < <\(node scripts\/ci\/playwright-shard-files\.mjs --shard="\$\{\{ matrix\.shard \}\}" --total=8\)/);
    expect(step).toMatch(/npx playwright test "\$\{SPECS\[@\]\}" --project=chromium/);
    // No spec may come back onto the shared line.
    const runLine = step.split('\n').find((l) => l.includes('npx playwright test "${SPECS[@]}"'));
    expect(runLine).not.toMatch(/tests\/e2e\//);
  });

  it('disables Playwright video on every listed shard spec (no ffmpeg binary on CI system-Chrome shards)', () => {
    const missingVideoOff = listed.filter((f) => !/\bvideo:\s*'off'/.test(read(f)));
    expect(missingVideoOff, 'every spec in scripts/ci/browser-specs.txt must disable video so CI system-Chrome shards never require ffmpeg').toEqual([]);
  });
});

describe('excluded specs still run somewhere', () => {
  it('names a workflow that actually runs each excluded spec', () => {
    for (const line of excludedLines) {
      const [spec, reason] = line.split('|').map((x) => x.trim());
      const wf = (reason.match(/\.github\/workflows\/[\w.-]+\.yml/g) || []);
      expect(wf.length, `${spec}: say which workflow runs it`).toBeGreaterThan(0);
      expect(wf.some((w) => read(w).includes(spec)), `${spec} is not run by ${wf.join(', ')}`).toBe(true);
    }
  });
});
