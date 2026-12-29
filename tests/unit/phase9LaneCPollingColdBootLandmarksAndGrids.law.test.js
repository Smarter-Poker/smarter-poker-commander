// @vitest-environment jsdom
/**
 * PERMANENT REGRESSION & FORENSIC ROOT-CAUSE LAW SUITE - Phase 9 Lane C (2026-12-29)
 *
 * Covers P9-10 through P9-13 end-to-end:
 *  - P9-10: Cold-Boot Print/Scanner & Diagnostic Panel Code Splitting across
 *           `pages/commander/members.js` (dynamic `import('../../src/lib/commander/memberCardPrint')`),
 *           `pages/commander/table-tablets.js`, `pages/commander/time-billing.js`, and
 *           `pages/commander/comps.js` (dynamic `import('../../src/lib/commander/receiptTemplates')`),
 *           and `pages/commander/notifications.js` (`TestPushPanel` & `DeliverabilityHealthPanel`
 *           loaded via `next/dynamic` with `{ ssr: false }`).
 *  - P9-11: Visibility-Aware Background Polling (`useVisibilityPolling`) across the 5 busiest
 *           staff consoles (`dashboard.js`, `floor.js`, `waitlist/desk.js`, `exports.js`,
 *           `time-billing.js`), eliminating hidden-tab network polling while preserving
 *           immediate debounced foreground catch-up.
 *  - P9-12: 100% WCAG `<main>` Landmark Seal across all 9 standalone wallboard/TV display
 *           and tournament screen pages (`displays/announcements.js`, `displays/combined.js`,
 *           `displays/dealers.js`, `displays/l-bar.js`, `displays/leaderboard.js`,
 *           `displays/promotions.js`, `displays/tables.js`, `tournaments/[id]/seating-display.js`,
 *           `tournaments/[id]/structure-display.js`) plus `displays/service-queue.js`,
 *           `tournaments/index.js`, and `dealer-rotation.js`, with zero nested `<main>` inside
 *           `CobaltWorkspace` / `CobaltFrame` or `TvDisplayShell`.
 *  - P9-13: `320px` Responsive CSS Grid Clamping (`minmax(min(100%, <N>px), ...)`) across all
 *           8 target surfaces (`PromoCodesTab.jsx`, `PromotionsTab.jsx`, `TabletFleetPanels.jsx`,
 *           `TabletKioskEnhancementsModal.jsx`, `pages/commander/tournaments/index.js`,
 *           `pages/commander/dealer-rotation.js`, `pages/commander/streaming/[tableId]/commentator.js`,
 *           `pages/commander/displays/service-queue.js`) and Playwright E2E spec registration
 *           (`tests/e2e/phase9-landmarks-and-responsive.spec.ts` in `scripts/ci/browser-specs.txt`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ts from 'typescript';

import useVisibilityPolling from '../../src/hooks/useVisibilityPolling.js';
import { scan as scanTitleCase } from '../../scripts/title-case-scan.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function stripComments(src) {
  return src
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

const P9_10_RECEIPT_SPLIT_PAGES = [
  'pages/commander/table-tablets.js',
  'pages/commander/time-billing.js',
  'pages/commander/comps.js',
];

const P9_11_POLLING_PAGES = [
  'pages/commander/dashboard.js',
  'pages/commander/floor.js',
  'pages/commander/waitlist/desk.js',
  'pages/commander/exports.js',
  'pages/commander/time-billing.js',
];

const P9_12_DISPLAY_AND_TOURNAMENT_PAGES = [
  'pages/commander/displays/announcements.js',
  'pages/commander/displays/combined.js',
  'pages/commander/displays/dealers.js',
  'pages/commander/displays/l-bar.js',
  'pages/commander/displays/leaderboard.js',
  'pages/commander/displays/promotions.js',
  'pages/commander/displays/tables.js',
  'pages/commander/tournaments/[id]/seating-display.js',
  'pages/commander/tournaments/[id]/structure-display.js',
];

const P9_13_RESPONSIVE_GRID_SURFACES = [
  'src/components/commander/promotions/tabs/PromoCodesTab.jsx',
  'src/components/commander/promotions/tabs/PromotionsTab.jsx',
  'src/components/commander/tablets/TabletFleetPanels.jsx',
  'src/components/commander/tablets/TabletKioskEnhancementsModal.jsx',
  'pages/commander/tournaments/index.js',
  'pages/commander/dealer-rotation.js',
  'pages/commander/streaming/[tableId]/commentator.js',
  'pages/commander/displays/service-queue.js',
];

const ALL_LANE_C_TOUCHED_UI_FILES = Array.from(
  new Set([
    'pages/commander/members.js',
    'pages/commander/notifications.js',
    ...P9_10_RECEIPT_SPLIT_PAGES,
    ...P9_11_POLLING_PAGES,
    ...P9_12_DISPLAY_AND_TOURNAMENT_PAGES,
    ...P9_13_RESPONSIVE_GRID_SURFACES,
  ]),
);

describe('P9-10: Cold-Boot Print/Scanner & Diagnostic Panel Code Splitting', () => {
  it('eliminates static top-level memberCardPrint import in members.js and defers to on-demand import()', () => {
    const src = stripComments(read('pages/commander/members.js'));
    expect(src).not.toMatch(/\bfrom\s+['"][^'"]*memberCardPrint(?:\.js)?['"]/);
    const dynamicMatches = [
      ...src.matchAll(/\bimport\(\s*['"]\.\.\/\.\.\/src\/lib\/commander\/memberCardPrint['"]\s*\)/g),
    ];
    expect(dynamicMatches.length).toBeGreaterThanOrEqual(3);
  });

  it('eliminates static top-level receiptTemplates imports in table-tablets.js, time-billing.js, and comps.js', () => {
    for (const rel of P9_10_RECEIPT_SPLIT_PAGES) {
      const src = stripComments(read(rel));
      expect(src, `${rel} must not statically import receiptTemplates`).not.toMatch(
        /\bfrom\s+['"][^'"]*receiptTemplates(?:\.js)?['"]/,
      );
      expect(src, `${rel} must load receiptTemplates via on-demand import()`).toMatch(
        /\bawait\s+import\(\s*['"]\.\.\/\.\.\/src\/lib\/commander\/receiptTemplates['"]\s*\)/,
      );
    }
  });

  it('loads TestPushPanel and DeliverabilityHealthPanel via next/dynamic ({ ssr: false }) in notifications.js', () => {
    const src = stripComments(read('pages/commander/notifications.js'));
    expect(src).toMatch(/import\s+dynamic\s+from\s+['"]next\/dynamic['"]/);
    expect(src).not.toMatch(/\bimport\s+TestPushPanel\s+from\b/);
    expect(src).not.toMatch(/\bimport\s+DeliverabilityHealthPanel\s+from\b/);
    expect(src).toMatch(
      /const\s+TestPushPanel\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/notifications\/TestPushPanel['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/,
    );
    expect(src).toMatch(
      /const\s+DeliverabilityHealthPanel\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/notifications\/DeliverabilityHealthPanel['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/,
    );
  });
});

describe('P9-11: Visibility-Aware Background Polling Across 5 Busiest Staff Consoles', () => {
  let container;
  let root;

  function setVisibility(state) {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    });
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => state === 'hidden',
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T10:00:00.000Z'));
    setVisibility('visible');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    setVisibility('visible');
    vi.useRealTimers();
  });

  it('wires useVisibilityPolling across dashboard.js, floor.js, waitlist/desk.js, exports.js, and time-billing.js with zero raw network setInterval loops', () => {
    expect(P9_11_POLLING_PAGES).toHaveLength(5);
    for (const rel of P9_11_POLLING_PAGES) {
      const src = stripComments(read(rel));
      expect(src, `${rel} must import useVisibilityPolling`).toMatch(
        /import\s+useVisibilityPolling\s+from\s+['"][./]+src\/hooks\/useVisibilityPolling['"]/,
      );
      expect(src, `${rel} must invoke useVisibilityPolling(...)`).toMatch(/\buseVisibilityPolling\s*\(/);
    }

    // Confirm raw network-refresh setInterval loops were removed on each console
    expect(stripComments(read('pages/commander/dashboard.js'))).not.toMatch(/setInterval\([^)]*fetchHardStop/);
    expect(stripComments(read('pages/commander/floor.js'))).not.toMatch(/setInterval\([^)]*fetchAll/);
    expect(stripComments(read('pages/commander/waitlist/desk.js'))).not.toMatch(/setInterval\([^)]*fetchData/);
    expect(stripComments(read('pages/commander/exports.js'))).not.toMatch(/setInterval\([^)]*poll/);
    expect(stripComments(read('pages/commander/time-billing.js'))).not.toMatch(/setInterval\([^)]*fetchData/);
  });

  it('suppresses background ticks while hidden and triggers an immediate catch-up tick when foregrounded', () => {
    const pollFn = vi.fn();
    function Harness({ enabled }) {
      useVisibilityPolling(pollFn, 30000, { enabled });
      return null;
    }

    act(() => {
      root.render(React.createElement(Harness, { enabled: true }));
    });
    act(() => {
      vi.advanceTimersByTime(30000);
    });
    expect(pollFn).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(120000);
    });
    expect(pollFn).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(pollFn).toHaveBeenCalledTimes(2);
  });
});

describe('P9-12: 100% WCAG <main> Landmark Seal Across Standalone Display & Tournament Screen Pages', () => {
  it('renders balanced semantic <main> landmarks across all 9 standalone display/tournament pages + service-queue.js + tournaments/index.js + dealer-rotation.js with zero nested <main>', () => {
    expect(P9_12_DISPLAY_AND_TOURNAMENT_PAGES).toHaveLength(9);

    // TvDisplayShell and TvOrientationFrame must not render <main> (preventing nested <main><main>)
    expect(stripComments(read('src/components/commander/displays/TvDisplayShell.jsx'))).not.toMatch(/<main\b/);
    expect(stripComments(read('src/components/commander/displays/TvOrientationFrame.jsx'))).not.toMatch(/<main\b/);

    const expectedBranches = new Map([
      ['pages/commander/displays/tables.js', 3], // overlay + locked kiosk + wallboard
      ['pages/commander/tournaments/index.js', 2], // loading + main manager
      ['pages/commander/dealer-rotation.js', 2], // loading + main rotation board
    ]);

    for (const rel of [
      ...P9_12_DISPLAY_AND_TOURNAMENT_PAGES,
      'pages/commander/displays/service-queue.js',
      'pages/commander/tournaments/index.js',
      'pages/commander/dealer-rotation.js',
    ]) {
      const clean = stripComments(read(rel));
      // None of these standalone/CommanderLayout routes may wrap inside CobaltWorkspace/CobaltFrame
      // (which renders its own <main>), guaranteeing zero nested <main> landmarks.
      expect(clean, `${rel} must not nest <main> inside CobaltWorkspace/CobaltFrame`).not.toMatch(
        /\bCobalt(?:Workspace|Frame)\b/,
      );

      const openCount = [...clean.matchAll(/<main\b/g)].length;
      const closeCount = [...clean.matchAll(/<\/main>/g)].length;
      const expectedCount = expectedBranches.get(rel) ?? 1;

      expect(openCount, `${rel} expected ${expectedCount} <main> opening tag(s)`).toBe(expectedCount);
      expect(closeCount, `${rel} expected ${expectedCount} </main> closing tag(s)`).toBe(expectedCount);

      // W3C HTML-AAM §4.3 Law: <footer> loses its implicit role="contentinfo" if nested inside <main>.
      for (const mainBlock of clean.match(/<main\b[\s\S]*?<\/main>/g) || []) {
        expect(mainBlock, `${rel} must keep <footer> as a sibling of <main> so role="contentinfo" is preserved`).not.toMatch(/<footer\b/);
      }
    }

    // Also verify SplitClockDisplay (early return branch of displays/combined.js?layout=split) renders <main>
    const splitClockClean = stripComments(read('src/components/commander/displays/SplitClockDisplay.jsx'));
    expect([...splitClockClean.matchAll(/<main\b/g)]).toHaveLength(1);
    expect([...splitClockClean.matchAll(/<\/main>/g)]).toHaveLength(1);
  });
});

describe('P9-13: 320px Responsive CSS Grid Clamping & Playwright E2E Spec Registration', () => {
  const UNCLAMPED_WIDE_MINMAX_RE = /minmax\(\s*(?:2[4-9]\d|[3-9]\d\d)px\b/g;

  it('clamps every >= 240px CSS grid track to minmax(min(100%, <N>px), ...) across all 8 target surfaces', () => {
    expect(P9_13_RESPONSIVE_GRID_SURFACES).toHaveLength(8);

    for (const rel of P9_13_RESPONSIVE_GRID_SURFACES) {
      const clean = stripComments(read(rel));
      const unclamped = [...clean.matchAll(UNCLAMPED_WIDE_MINMAX_RE)].map((m) => m[0]);
      expect(unclamped, `${rel} contains unclamped >=240px minmax tracks: ${unclamped.join(', ')}`).toEqual([]);
      expect(clean, `${rel} must use minmax(min(100%, <N>px), ...)`).toContain('minmax(min(100%,');
    }
  });

  it('registers tests/e2e/phase9-landmarks-and-responsive.spec.ts in scripts/ci/browser-specs.txt with CI-hardened Playwright conventions', () => {
    const specRel = 'tests/e2e/phase9-landmarks-and-responsive.spec.ts';
    const specPath = path.join(ROOT, specRel);
    expect(fs.existsSync(specPath)).toBe(true);

    const specList = read('scripts/ci/browser-specs.txt')
      .split('\n')
      .map((l) => l.replace(/#.*/, '').trim())
      .filter(Boolean);
    expect(specList).toContain(specRel);

    const specSrc = read(specRel);
    expect(specSrc).toContain("serviceWorkers: 'block'");
    expect(specSrc).toContain("video: 'off'");
    expect(specSrc).toContain("timezoneId: 'America/Chicago'");
    expect(specSrc).not.toContain('networkidle');
    expect(specSrc).not.toContain('route.abort');
    expect(specSrc).not.toMatch(/[\u2013\u2014]/);

    for (const expectedRoute of [
      '/commander/displays/announcements',
      '/commander/displays/tables',
      '/commander/displays/leaderboard',
      '00000000-0000-4000-8000-000000000001/structure-display',
      '/commander/tournaments',
      '/commander/dealer-rotation',
    ]) {
      expect(specSrc).toContain(expectedRoute);
    }
    expect(specSrc).toContain('width: 320, height: 568');
    expect(specSrc).toContain('toBeLessThanOrEqual(321)');
  });

  it('maintains zero TypeScript/JSX parse errors, house Title Case compliance, and zero banned palette tokens across all touched Lane C files', () => {
    const BANNED_HEX_RE = /#(?:1981EC|00D4FF|38BDF8|60A5FA|3B82F6|F59E0B|EAB308|FACC15)\b/i;

    for (const rel of ALL_LANE_C_TOUCHED_UI_FILES) {
      const raw = read(rel);
      const kind = rel.endsWith('.jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.JSX;
      const sf = ts.createSourceFile(rel, raw, ts.ScriptTarget.Latest, true, kind);
      expect(sf.parseDiagnostics || [], `${rel} has JS/JSX syntax diagnostics`).toHaveLength(0);
      expect(raw, `${rel} must not contain banned baby-blue or yellow hexes`).not.toMatch(BANNED_HEX_RE);
    }

    const { findings } = scanTitleCase(ALL_LANE_C_TOUCHED_UI_FILES);
    expect(findings.filter((f) => !f.allowed)).toEqual([]);
  });
});
