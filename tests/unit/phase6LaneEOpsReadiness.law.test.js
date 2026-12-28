/**
 * PERMANENT REGRESSION LAW - Phase 6 Lane E Operational & Production Readiness (2026-12-28)
 *
 * Enforces P6-19 through P6-23 invariants:
 *  1. All 5 Phase 6 Lane E operational/legal/CI documents exist on disk, are substantive,
 *     and contain zero U+2013 (en-dash) or U+2014 (em-dash) characters:
 *       - `docs/runbooks/venue-snapshot-restore-drill.md`
 *       - `docs/runbooks/busy-night-load-test.md`
 *       - `docs/runbooks/hardware-certification-checklist.md`
 *       - `docs/legal/2026-12-28-privacy-disclosure-draft.md`
 *       - `docs/ci/2026-12-28-ci-timing-analysis.md`
 *  2. Every concrete repository file path (`pages/...`, `src/...`, `scripts/...`,
 *     `public/...`, `vendor/...`, `tests/...`, `docs/...`) cited in backticks inside
 *     `hardware-certification-checklist.md`, `venue-snapshot-restore-drill.md`, and
 *     `busy-night-load-test.md` exists on disk.
 *  3. `docs/legal/2026-12-28-privacy-disclosure-draft.md` carries the mandatory
 *     `STATUS: DRAFT FOR OWNER AND LEGAL COUNSEL REVIEW - NOT PUBLISHED TO LIVE SITE`
 *     banner, documents all 7 statutory/operational disclosures, and zero live
 *     `/legal/*`, `/terms`, or `/privacy` Next.js pages exist in `pages/`.
 *  4. `docs/phase6-es-lane-e.json` is valid JSON with `v !== k`, zero `<` or `>`,
 *     zero U+2013/U+2014 dashes, matching `{{...}}` placeholders, and merging it onto
 *     `src/lib/commander/i18n/staff-es.json` yields 0 missing Spanish strings on
 *     `src/components/commander/system/VenueSnapshotsPanel.jsx`.
 *  5. `tests/e2e/device-coverage.spec.ts` locks the P6-23 `320px` zero horizontal
 *     overflow & landmark/heading accessibility guard across public, kiosk, and TV surfaces.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { missingSpanish } from '../../scripts/staff-spanish-coverage.mjs';
import { scan as scanTitleCase } from '../../scripts/title-case-scan.mjs';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const LANE_E_DOCS = [
  'docs/runbooks/venue-snapshot-restore-drill.md',
  'docs/runbooks/busy-night-load-test.md',
  'docs/runbooks/hardware-certification-checklist.md',
  'docs/legal/2026-12-28-privacy-disclosure-draft.md',
  'docs/ci/2026-12-28-ci-timing-analysis.md',
];

const CITATION_CHECKED_RUNBOOKS = [
  'docs/runbooks/hardware-certification-checklist.md',
  'docs/runbooks/venue-snapshot-restore-drill.md',
  'docs/runbooks/busy-night-load-test.md',
];

function extractCitedRepoPaths(markdown) {
  const matches = [
    ...markdown.matchAll(
      /`((?:pages|src|scripts|public|vendor|tests|docs|\.github)\/[A-Za-z0-9_./[\]-]+\.(?:js|jsx|mjs|ts|tsx|json|md|yml|sql|txt|wasm|mp4|webm|woff2))`/g
    ),
  ];
  return [...new Set(matches.map((m) => m[1]))].filter((p) => !p.includes('<') && !p.includes('*'));
}

describe('Phase 6 Lane E Operational & Production Readiness Laws (P6-19..P6-23)', () => {
  it('all 5 operational, legal, and CI documents exist and contain zero U+2013 / U+2014 dashes', () => {
    for (const rel of LANE_E_DOCS) {
      const abs = path.join(ROOT, rel);
      expect(fs.existsSync(abs), `Missing required document: ${rel}`).toBe(true);
      const text = read(rel);
      expect(text.trim().length, `${rel} must be substantive`).toBeGreaterThan(1500);
      expect(text, `${rel} must not contain U+2013 en-dash`).not.toContain('\u2013');
      expect(text, `${rel} must not contain U+2014 em-dash`).not.toContain('\u2014');
    }
  });

  it('every cited repository file path in hardware-certification-checklist.md, venue-snapshot-restore-drill.md, and busy-night-load-test.md exists on disk', () => {
    for (const rel of CITATION_CHECKED_RUNBOOKS) {
      const cited = extractCitedRepoPaths(read(rel));
      expect(cited.length, `${rel} must cite concrete repository paths`).toBeGreaterThanOrEqual(4);
      const missing = cited.filter((p) => !fs.existsSync(path.join(ROOT, p)));
      expect(missing, `Missing cited file(s) in ${rel}: ${missing.join(', ')}`).toEqual([]);
    }

    const hwCited = extractCitedRepoPaths(read('docs/runbooks/hardware-certification-checklist.md'));
    expect(hwCited).toEqual(
      expect.arrayContaining([
        'src/lib/commander/escposPrinter.js',
        'src/lib/commander/lanPrintClient.js',
        'src/lib/commander/receiptTemplates.js',
        'pages/commander/print-station.js',
        'src/lib/commander/hardwareWedge.js',
        'src/components/commander/members/ScanMemberModal.jsx',
        'src/lib/commander/flatbedIdScan.js',
        'scripts/copy-tesseract-assets.mjs',
        'pages/tv.js',
        'pages/commander/tournaments/[id]/clock-display.js',
        'pages/commander/tournaments/[id]/seating-display.js',
        'src/lib/commander/tvKeepAwake.js',
        'src/lib/commander/tvBurnInShield.js',
        'pages/commander/dealer/[tableNumber].js',
        'pages/commander/kiosk.js',
        'public/sw.js',
        'src/lib/commander/surveillanceBookmark.js',
      ])
    );
  });

  it('2026-12-28-privacy-disclosure-draft.md carries the mandatory DRAFT banner, covers all 7 statutory areas, and touches zero live legal pages', () => {
    const legalDraft = read('docs/legal/2026-12-28-privacy-disclosure-draft.md');
    expect(legalDraft).toContain(
      'STATUS: DRAFT FOR OWNER AND LEGAL COUNSEL REVIEW - NOT PUBLISHED TO LIVE SITE'
    );
    expect(legalDraft).toContain('DRAFT FOR OWNER AND LEGAL COUNSEL REVIEW');

    // Verify all 7 required disclosure pillars are grounded in actual code contracts
    expect(legalDraft).toMatch(/AES-256-GCM/);
    expect(legalDraft).toMatch(/v1:<iv>\.<ciphertext>\.<tag>/);
    expect(legalDraft).toMatch(/W-2G/);
    expect(legalDraft).toMatch(/1099-MISC/);
    expect(legalDraft).toMatch(/seven \(7\) years/i);
    expect(legalDraft).toMatch(/selfExclusionGuard\.js/);
    expect(legalDraft).toMatch(/Tesseract/);
    expect(legalDraft).toMatch(/T - 30s/);
    expect(legalDraft).toMatch(/embargo_until/);
    expect(legalDraft).toMatch(/webpush_first_failover_seconds/);
    expect(legalDraft).toMatch(/STOP/);
    expect(legalDraft).toMatch(/Title 31/);
    expect(legalDraft).toMatch(/lawful-erasure\.js/);

    // Confirm zero live /legal/*, /terms, or /privacy pages were created in pages/
    for (const liveLegalPath of [
      'pages/legal',
      'pages/legal.js',
      'pages/terms.js',
      'pages/privacy.js',
      'pages/commander/legal',
      'pages/commander/terms.js',
      'pages/commander/privacy.js',
    ]) {
      expect(
        fs.existsSync(path.join(ROOT, liveLegalPath)),
        `Must not publish or touch live legal route: ${liveLegalPath}`
      ).toBe(false);
    }
  });

  it('docs/phase6-es-lane-e.json obeys all dictionary invariants and achieves 100% Spanish coverage on VenueSnapshotsPanel.jsx', () => {
    const raw = read('docs/phase6-es-lane-e.json');
    expect(raw).not.toContain('\u2013');
    expect(raw).not.toContain('\u2014');

    const laneEs = JSON.parse(raw);
    const entries = Object.entries(laneEs);
    expect(entries.length).toBeGreaterThanOrEqual(7);

    const placeholderTokens = (s) => [...String(s).matchAll(/\{\{[^}]+\}\}/g)].map((m) => m[0]).sort();

    for (const [k, v] of entries) {
      expect(typeof v, `Value for "${k}" must be string`).toBe('string');
      expect(v.trim().length, `Value for "${k}" must be non-empty`).toBeGreaterThan(0);
      expect(v, `Translation for "${k}" must satisfy v !== k`).not.toBe(k);
      expect(k, `Key "${k}" must have zero < or >`).not.toMatch(/[<>]/);
      expect(v, `Value for "${k}" must have zero < or >`).not.toMatch(/[<>]/);
      expect(placeholderTokens(v), `Placeholders must match for "${k}"`).toEqual(placeholderTokens(k));
    }

    const baseDict = JSON.parse(read('src/lib/commander/i18n/staff-es.json'));
    const mergedDict = { ...baseDict, ...laneEs };
    const missing = missingSpanish(mergedDict, [
      'src/components/commander/system/VenueSnapshotsPanel.jsx',
    ]);
    expect(missing).toEqual([]);

    // Also confirm VenueSnapshotsPanel.jsx passes House Title Case
    expect(scanTitleCase(['src/components/commander/system/VenueSnapshotsPanel.jsx']).findings).toEqual([]);
  });

  it('registers the P6-23 320px zero-overflow and landmark/heading E2E guard in tests/e2e/device-coverage.spec.ts', () => {
    const spec = read('tests/e2e/device-coverage.spec.ts');
    expect(spec).toContain('P6-23: 320px public, self-service kiosk, and wall TV surfaces');
    expect(spec).toContain("setViewportSize({ width: 320, height: 740 })");
    expect(spec).toContain("url: '/commander/kiosk'");
    expect(spec).toContain("url: '/tv?reset=1&orientation=portrait'");
    expect(spec).toContain('document.documentElement.scrollWidth');
    expect(spec).toContain("serviceWorkers: 'block'");
    expect(spec).toContain("video: 'off'");
    expect(spec).not.toContain('\u2013');
    expect(spec).not.toContain('\u2014');
  });
});
