/**
 * Phase-11 Lane C Forensic Regression Laws:
 *  - LAW-RC93: All 15 converted screens & TV displays import and call `useVisibilityPolling`.
 *  - LAW-RC94: All 15 core financial, tax, offline & hardware modules are enrolled in `tsconfig.strict.json`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const P11_07_VISIBILITY_POLLING_FILES = [
  'pages/commander/time-billing.js',
  'pages/commander/td/[tournamentId]/index.js',
  'pages/commander/prefill.js',
  'pages/commander/streaming/[tableId]/commentator.js',
  'pages/commander/streaming/[tableId]/obs-gfx.js',
  'pages/commander/freerolls/public/[id].js',
  'pages/commander/displays/freerolls.js',
  'pages/commander/displays/index.js',
  'pages/commander/displays/l-bar.js',
  'pages/commander/displays/leaderboard.js',
  'pages/commander/displays/league-embed.js',
  'pages/commander/displays/pair.js',
  'pages/commander/displays/promotions.js',
  'pages/commander/displays/service-queue.js',
  'pages/commander/displays/waitlist.js',
];

const P11_08_STRICT_MODULES = [
  'src/lib/commander/cageReconciliationCheck.js',
  'src/lib/commander/ctrTracking.js',
  'src/lib/commander/dailyAnalyticsRollup.js',
  'src/lib/commander/irsEfileExport.js',
  'src/lib/commander/regulatoryEfilingExport.js',
  'src/lib/commander/financialHolds.js',
  'src/lib/commander/promoPayoutIdStop.js',
  'src/lib/commander/physicalSafeLockers.js',
  'src/lib/commander/offlineQueue.js',
  'src/lib/commander/printQueue.js',
  'src/lib/commander/staffAudit.js',
  'src/lib/commander/cageExceptionWatchRead.js',
  'src/lib/commander/cashierDrawersRead.js',
  'src/lib/commander/freerollPhase5Engine.js',
  'src/lib/commander/freerollSmsReplyProcessor.js',
];

describe('LAW-RC93 — Visibility-aware polling across remaining screens & TV displays', () => {
  it.each(P11_07_VISIBILITY_POLLING_FILES)(
    '%s imports and calls useVisibilityPolling',
    (relPath) => {
      const src = read(relPath);
      expect(src, `${relPath} must import useVisibilityPolling`).toMatch(
        /import\s+(?:useVisibilityPolling|\{[^}]*\buseVisibilityPolling\b[^}]*\})\s+from\s+['"][^'"]*useVisibilityPolling['"]/
      );
      expect(src, `${relPath} must invoke useVisibilityPolling(...)`).toMatch(
        /\buseVisibilityPolling\s*\(/
      );
    }
  );
});

describe('LAW-RC94 — Strict TypeScript enrollment of 15 core financial, tax, offline & hardware modules', () => {
  it('enrolls all 15 modules in tsconfig.strict.json include array', () => {
    const tsconfig = JSON.parse(read('tsconfig.strict.json'));
    const includeList = Array.isArray(tsconfig.include) ? tsconfig.include : [];
    for (const mod of P11_08_STRICT_MODULES) {
      expect(includeList, `tsconfig.strict.json missing ${mod}`).toContain(mod);
    }
  });
});
