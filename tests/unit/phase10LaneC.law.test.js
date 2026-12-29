/**
 * PERMANENT REGRESSION & FORENSIC ROOT-CAUSE LAW SUITE - Phase 10 Lane C (2026-12-29)
 *
 * Covers P10-07 through P10-10:
 *  - LAW-RC87 (P10-07): All 10 interactive staff screens import and invoke
 *    `useVisibilityPolling` for their background data polls while preserving
 *    1-second local wall clocks and tournament countdown timers.
 *  - LAW-RC88 (P10-08 / P10-09 / P10-10):
 *    * All 10 financial, tax & compliance modules are sealed in `tsconfig.strict.json`.
 *    * `pages/api/internal/cage-reconciliation.js` enforces `applyRateLimit(req, res, LIMITS.read)`
 *      before database work.
 *    * `tests/e2e/phase10-dialogs-and-visibility-polling.spec.ts` is registered in
 *      `scripts/ci/browser-specs.txt`.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const PHASE10_POLLING_SCREENS = [
  'pages/commander/dashboard.js',
  'pages/commander/floor.js',
  'pages/commander/tables.js',
  'pages/commander/table/[id].js',
  'pages/commander/poker-room.js',
  'pages/commander/waitlist/desk.js',
  'pages/commander/lobby.js',
  'pages/commander/system-info.js',
  'pages/commander/exports.js',
  'pages/commander/td/[tournamentId]/clock.js',
];

const PHASE10_STRICT_MODULES = [
  'src/lib/commander/dealerTokeFairness.js',
  'src/lib/commander/masterCageBalanceSheet.js',
  'src/lib/commander/complianceDeadlineEvaluator.js',
  'src/lib/commander/tournamentLateRegGuard.js',
  'src/lib/commander/useIdlePrivacyClear.js',
  'src/lib/commander/accountingJournalBuilder.js',
  'src/lib/commander/chopDealW2gEngine.js',
  'src/lib/commander/csvSafe.js',
  'src/lib/commander/counterfeitSerialAlert.js',
  'src/lib/commander/expiredIdStop.js',
];

describe('LAW-RC87: Phase 10 Visibility-Aware Polling across 10 Interactive Staff Screens', () => {
  for (const relPath of PHASE10_POLLING_SCREENS) {
    it(`${relPath} imports and calls useVisibilityPolling for background data polling`, () => {
      const src = read(relPath);
      expect(src).toMatch(/import\s+useVisibilityPolling\s+from\s+['"][^'"]*hooks\/useVisibilityPolling['"]/);
      expect(src).toMatch(/\buseVisibilityPolling\s*\(/);
    });
  }

  it('preserves 1-second local wall clocks and tournament countdown timers untouched', () => {
    const desk = read('pages/commander/waitlist/desk.js');
    expect(desk).toMatch(/setInterval\(\s*\(\)\s*=>\s*setNow\(Date\.now\(\)\)\s*,\s*1000\s*\)/);

    const lobby = read('pages/commander/lobby.js');
    expect(lobby).toMatch(/setInterval\(\s*\(\)\s*=>\s*setNow\(new Date\(\)\)\s*,\s*1000\s*\)/);

    const tdClock = read('pages/commander/td/[tournamentId]/clock.js');
    expect(tdClock).toMatch(/timerRef\.current\s*=\s*setInterval\(/);
    expect(tdClock).toMatch(/shotTimerRef\.current\s*=\s*setInterval\(/);
  });
});

describe('LAW-RC88: Strict Financial/Compliance TS Seal, Cage Reconciliation Rate Limit & E2E Registration', () => {
  it('seals all 10 financial, tax & compliance modules in tsconfig.strict.json', () => {
    const tsconfig = JSON.parse(read('tsconfig.strict.json'));
    const includeList = Array.isArray(tsconfig.include) ? tsconfig.include : [];
    for (const mod of PHASE10_STRICT_MODULES) {
      expect(includeList).toContain(mod);
      expect(fs.existsSync(path.join(ROOT, mod))).toBe(true);
    }
  });

  it('enforces applyRateLimit(req, res, LIMITS.read) in pages/api/internal/cage-reconciliation.js before DB work', () => {
    const src = read('pages/api/internal/cage-reconciliation.js');
    expect(src).toMatch(/import\s*\{[^}]*\bapplyRateLimit\b[^}]*\bLIMITS\b[^}]*\}\s*from\s*['"]\.\.\/\.\.\/\.\.\/src\/lib\/apiRateLimit['"]/);
    expect(src).toMatch(/if\s*\(\s*!applyRateLimit\s*\(\s*req\s*,\s*res\s*,\s*LIMITS\.read\s*\)\s*\)\s*return\s*;/);

    const rateLimitIdx = src.indexOf('applyRateLimit(req, res, LIMITS.read)');
    const dbIdx = src.indexOf('const db = admin()');
    expect(rateLimitIdx).toBeGreaterThan(-1);
    expect(dbIdx).toBeGreaterThan(rateLimitIdx);
  });

  it('registers tests/e2e/phase10-dialogs-and-visibility-polling.spec.ts in scripts/ci/browser-specs.txt', () => {
    const specRel = 'tests/e2e/phase10-dialogs-and-visibility-polling.spec.ts';
    expect(fs.existsSync(path.join(ROOT, specRel))).toBe(true);
    const list = read('scripts/ci/browser-specs.txt')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    expect(list).toContain(specRel);
  });
});
