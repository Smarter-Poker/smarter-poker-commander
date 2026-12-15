/**
 * LAW (Wave 2 — Items #18 & #19, 2026-12-12):
 * 1. All 20 Reports & Systems pages + key R3/R4 components are permanently
 *    covered by `SPANISH_COVERED_FILES` with 0 untranslated visible strings.
 * 2. All 20 Reports & Systems pages have 0 entries in `flat-button-ratchet.json`
 *    and 0 raw flat `<button>` hits in `scan-flat-buttons.mjs`.
 * 3. `ReportEmptyState.jsx` uses Satin primitives with 0 raw `<button>` and 0 `<h1>`.
 * 4. `tests/e2e/reports-systems-full-a11y-and-empty.spec.ts` is registered in
 *    `scripts/ci/browser-specs.txt` with `video: 'off'` and `serviceWorkers: 'block'`.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SPANISH_COVERED_FILES } from '../../scripts/staff-spanish-coverage.mjs';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const ALL_20_REPORTS_SYSTEMS_PAGES = [
  'pages/commander/reports/index.js',
  'pages/commander/reports/tournament-results.js',
  'pages/commander/reports/daily-summary.js',
  'pages/commander/reports/revenue.js',
  'pages/commander/reports/staff-activity.js',
  'pages/commander/reports/player-activity.js',
  'pages/commander/analytics.js',
  'pages/commander/reports/table-utilization.js',
  'pages/commander/reports/waitlist-metrics.js',
  'pages/commander/reports/tax-compliance.js',
  'pages/commander/activity.js',
  'pages/commander/churn-prediction.js',
  'pages/commander/system-info.js',
  'pages/commander/close-day.js',
  'pages/commander/responsible-gaming.js',
  'pages/commander/marketplace.js',
  'pages/commander/settings.js',
  'pages/commander/exports.js',
  'pages/commander/downloads.js',
  'pages/commander/reputation.js',
];

const KEY_R3_R4_COMPONENTS = [
  'src/components/commander/system/SystemInfoDetails.jsx',
  'src/components/commander/analytics/AnalyticsVisuals.jsx',
  'src/components/commander/system/SystemHealthOpsPanel.jsx',
  'src/components/commander/reports/ReportFreshnessBar.jsx',
  'src/components/commander/reports/KpiDrillDownDialog.jsx',
  'src/components/commander/reports/ReportPresetsBar.jsx',
  'src/components/commander/reports/GroupComparisonPanel.jsx',
  'src/components/commander/reports/GroupScopeToggle.jsx',
  'src/components/commander/reports/AnomalyRadarPanel.jsx',
  'src/components/commander/reports/ReportEmptyState.jsx',
];

describe('Wave 2 R4 Spanish, Empty-State, A11y & Flat-Button Ratchets', () => {
  it('all 20 Reports & Systems pages and R3/R4 components are locked in SPANISH_COVERED_FILES', () => {
    for (const file of [...ALL_20_REPORTS_SYSTEMS_PAGES, ...KEY_R3_R4_COMPONENTS]) {
      expect(SPANISH_COVERED_FILES, `Missing from SPANISH_COVERED_FILES: ${file}`).toContain(file);
      expect(fs.existsSync(path.join(ROOT, file)), `Missing file on disk: ${file}`).toBe(true);
    }
  });

  it('all 20 Reports & Systems pages have 0 entries in flat-button-ratchet.json and 0 flat-button scanner hits', () => {
    const ratchet = JSON.parse(read('scripts/ci/flat-button-ratchet.json'));
    const byFile = ratchet.baselineByFile || {};
    for (const file of ALL_20_REPORTS_SYSTEMS_PAGES) {
      expect(byFile[file], `Ratchet must not list migrated file: ${file}`).toBeUndefined();
    }

    const scanJson = JSON.parse(
      execFileSync(process.execPath, [path.join(ROOT, 'scripts/scan-flat-buttons.mjs'), '--json'], {
        cwd: ROOT,
        encoding: 'utf8',
      }),
    );
    for (const file of ALL_20_REPORTS_SYSTEMS_PAGES) {
      expect(scanJson[file], `Flat button regression in ${file}`).toBeUndefined();
    }
  });

  it('ReportEmptyState uses SatinButton/SatinPanel with zero raw <button> and zero <h1>', () => {
    const raw = read('src/components/commander/reports/ReportEmptyState.jsx');
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).toContain('SatinButton');
    expect(code).toContain('SatinPanel');
    expect(code).not.toMatch(/<button\b/);
    expect(code).not.toMatch(/<h1\b/);
    expect(code).not.toMatch(/role=["']dialog["']/);
  });

  it('full 16-page accessibility & empty-venue spec is registered in browser-specs.txt', () => {
    const list = read('scripts/ci/browser-specs.txt')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    expect(list).toContain('tests/e2e/reports-systems-full-a11y-and-empty.spec.ts');

    const spec = read('tests/e2e/reports-systems-full-a11y-and-empty.spec.ts');
    expect(spec).toContain("serviceWorkers: 'block'");
    expect(spec).toContain("video: 'off'");
    expect(spec).toContain("require.resolve('axe-core/axe.min.js')");
  });
});
