// @vitest-environment jsdom
/**
 * PERMANENT REGRESSION & FORENSIC ROOT-CAUSE LAW SUITE - Phase 8 Lane C (2026-12-28)
 *
 * Covers P8-10 through P8-14 end-to-end:
 *  - P8-10: Global #SMARTERDESIGN Cobalt React `CommanderErrorBoundary` in `pages/_app.js`
 *           (catches render/lifecycle errors, logs structured first-party diagnostics to
 *           `console.error` with zero external telemetry SDKs, auto-resets on `resetKey`
 *           route transitions, renders `#040D18` / `#0A1628` Cobalt `#1054AE` recovery
 *           actions, and localizes to Spanish when `commander_staff_lang === 'es'`).
 *  - P8-11: Visibility-Aware Background-Tab Polling Suppression (`src/hooks/useVisibilityPolling.js`)
 *           (`// @ts-check` clean, skips 100% of interval ticks while `document.visibilityState === 'hidden'`,
 *           fires debounced catch-up tick when returning to `'visible'` without `< 1000ms` double-fires,
 *           wired across all 14 assigned non-TV staff consoles while keeping `high-hands.js` < 755 lines).
 *  - P8-12: Cold-Boot Dynamic Splits on `tournaments/[id]/public.js` (`ChipPlaybackChart`, `TournamentStory`),
 *           `member-import.js` (`memberImportReaders` on-demand `await import(...)` + 7 `next/dynamic` panels),
 *           and `tournaments/[id]/settings.js` (`BlindStructureEditor`, `MysteryChestThemePicker`).
 *  - P8-13: PWA `public/manifest.json` Standard PNG Icons (`192x192`, `512x512`, `640x640`) with binary PNG
 *           magic + IHDR pixel dimension verification, Cashier Cage & KDS shortcuts, and ASCII dash hygiene.
 *  - P8-14: Dedicated Playwright Chromium E2E Spec (`tests/e2e/phase8-operational-consoles.spec.ts`)
 *           registered in `scripts/ci/browser-specs.txt` with `serviceWorkers: 'block'`, `video: 'off'`,
 *           `timezoneId: 'America/Chicago'`, zero `networkidle` waits, and zero external `route.abort()`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import CommanderErrorBoundary, {
  ERROR_BOUNDARY_COPY,
  resolveBoundaryLang,
} from '../../src/components/commander/shared/CommanderRootErrorBoundary.jsx';
import useVisibilityPolling, {
  DEFAULT_VISIBILITY_CATCHUP_GAP_MS,
} from '../../src/hooks/useVisibilityPolling.js';
import { STAFF_LANG_KEY, STAFF_LANG_EVENT } from '../../src/lib/commander/staffTranslate.js';
import { PAGE_HEADERS } from '../../src/components/commander/shared/pageHeaders.js';
import { PAGE_HEADER_ROUTES } from '../../src/components/commander/shared/pageHeaderRoutes.js';
import { scan as scanTitleCase } from '../../scripts/title-case-scan.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readBuf = (rel) => fs.readFileSync(path.join(ROOT, rel));

const LANE_C_POLLING_PAGES = [
  'pages/commander/dealer-rotation.js',
  'pages/commander/dealers.js',
  'pages/commander/floor-calls.js',
  'pages/commander/members.js',
  'pages/commander/must-move.js',
  'pages/commander/arena-ledger.js',
  'pages/commander/notifications.js',
  'pages/commander/incidents.js',
  'pages/commander/promotions.js',
  'pages/commander/high-hands.js',
  'pages/commander/time-clock.js',
  'pages/commander/shift-handoff.js',
  'pages/commander/reports/loss-prevention.js',
  'pages/commander/streaming.js',
];

function setDocumentVisibility(state) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => state === 'hidden',
  });
}

describe('P8-10: Global #SMARTERDESIGN Cobalt CommanderErrorBoundary & pages/_app.js Wiring', () => {
  let container;
  let root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.localStorage.removeItem(STAFF_LANG_KEY);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    window.localStorage.removeItem(STAFF_LANG_KEY);
    vi.restoreAllMocks();
  });

  it('renders healthy children with zero extra wrapper DOM nodes', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        CommanderErrorBoundary,
        { resetKey: '/commander/dashboard' },
        React.createElement('section', { 'data-testid': 'healthy-screen' }, 'Healthy Floor Console')
      )
    );
    expect(html).toBe('<section data-testid="healthy-screen">Healthy Floor Console</section>');
  });

  it('catches child render errors, logs first-party console.error diagnostics, resets on resetKey change, and handles Reload Screen', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onReload = vi.fn();
    let shouldCrash = true;

    function CrashableChild({ label }) {
      if (shouldCrash) {
        throw new Error('Simulated Tablet Render Crash');
      }
      return React.createElement('div', { 'data-testid': 'recovered-child' }, label);
    }

    act(() => {
      root.render(
        React.createElement(
          CommanderErrorBoundary,
          { resetKey: '/commander/kds', onReload },
          React.createElement(CrashableChild, { label: 'KDS Active' })
        )
      );
    });

    const alertMain = container.querySelector('main[data-testid="commander-error-boundary"]');
    expect(alertMain).toBeTruthy();
    expect(alertMain.getAttribute('role')).toBe('alert');
    expect(alertMain.textContent).toContain('Screen Interrupted');
    expect(alertMain.textContent).toContain('Reload Screen');
    expect(alertMain.textContent).toContain('Return To Dashboard');

    const dashboardLink = container.querySelector('[data-testid="commander-error-dashboard-link"]');
    expect(dashboardLink?.getAttribute('href')).toBe('/commander/dashboard');

    const structuredCall = errSpy.mock.calls.find((args) => args[0] === '[CommanderErrorBoundary]');
    expect(structuredCall).toBeTruthy();
    expect(structuredCall[1]).toMatchObject({
      event: 'commander_render_error',
      message: 'Simulated Tablet Render Crash',
      resetKey: '/commander/kds',
    });

    // Automatic recovery when router.asPath (resetKey) changes
    shouldCrash = false;
    act(() => {
      root.render(
        React.createElement(
          CommanderErrorBoundary,
          { resetKey: '/commander/dashboard', onReload },
          React.createElement(CrashableChild, { label: 'Dashboard Recovered' })
        )
      );
    });

    expect(container.querySelector('[data-testid="commander-error-boundary"]')).toBeNull();
    expect(container.querySelector('[data-testid="recovered-child"]')?.textContent).toBe('Dashboard Recovered');

    // Crash again and recover via Reload Screen CTA
    shouldCrash = true;
    act(() => {
      root.render(
        React.createElement(
          CommanderErrorBoundary,
          { resetKey: '/commander/floor-calls', onReload },
          React.createElement(CrashableChild, { label: 'Floor Calls' })
        )
      );
    });
    expect(container.querySelector('[data-testid="commander-error-boundary"]')).toBeTruthy();

    shouldCrash = false;
    const reloadBtn = container.querySelector('[data-testid="commander-error-reload-btn"]');
    act(() => {
      reloadBtn.click();
    });
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="recovered-child"]')?.textContent).toBe('Floor Calls');
  });

  it('localizes recovery UI to Spanish when commander_staff_lang === "es" and syncs on commander:staff-lang event', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.localStorage.setItem(STAFF_LANG_KEY, 'es');
    expect(resolveBoundaryLang()).toBe('es');

    function AlwaysThrows() {
      throw new Error('Spanish Tablet Fault');
    }

    act(() => {
      root.render(
        React.createElement(
          CommanderErrorBoundary,
          { resetKey: '/commander/dealers' },
          React.createElement(AlwaysThrows)
        )
      );
    });

    const alertMain = container.querySelector('main[data-testid="commander-error-boundary"]');
    expect(alertMain?.getAttribute('data-lang')).toBe('es');
    expect(alertMain?.textContent).toContain(ERROR_BOUNDARY_COPY.es.heading);
    expect(alertMain?.textContent).toContain(ERROR_BOUNDARY_COPY.es.reload);
    expect(alertMain?.textContent).toContain(ERROR_BOUNDARY_COPY.es.dashboard);

    // Switching back to English updates live error boundary copy
    window.localStorage.setItem(STAFF_LANG_KEY, 'en');
    act(() => {
      window.dispatchEvent(new Event(STAFF_LANG_EVENT));
    });
    expect(alertMain?.getAttribute('data-lang')).toBe('en');
    expect(alertMain?.textContent).toContain(ERROR_BOUNDARY_COPY.en.reload);
  });

  it('wraps pages/_app.js render tree with <CommanderErrorBoundary resetKey={router.asPath}> and zero external telemetry SDKs', () => {
    const appSrc = read('pages/_app.js');
    expect(appSrc).toContain("import CommanderErrorBoundary from '../src/components/commander/shared/CommanderRootErrorBoundary';");
    expect(appSrc).toContain('<CommanderErrorBoundary resetKey={router.asPath}>');

    const boundarySrc = read('src/components/commander/shared/CommanderRootErrorBoundary.jsx');
    expect([...PAGE_HEADER_ROUTES].sort()).toEqual(Object.keys(PAGE_HEADERS).sort());
    expect(boundarySrc).not.toMatch(/sentry|bugsnag|datadog|logrocket|errorMonitoring/i);
    expect(boundarySrc).toContain('#040D18');
    expect(boundarySrc).toContain('#0A1628');
    expect(boundarySrc).toContain('#1054AE');

    const esDict = JSON.parse(read('src/lib/commander/i18n/staff-es.json'));
    for (const enPhrase of Object.values(ERROR_BOUNDARY_COPY.en)) {
      const esPhrase = esDict[enPhrase];
      expect(typeof esPhrase, `Missing Spanish entry for: ${enPhrase}`).toBe('string');
      expect(esPhrase.trim().length).toBeGreaterThan(0);
      expect(esPhrase).not.toBe(enPhrase);
      expect(/[<>]/.test(esPhrase)).toBe(false);
      expect(/[\u2013\u2014]/.test(esPhrase)).toBe(false);
    }
  });
});

describe('P8-11: useVisibilityPolling Background-Tab Suppression & 14-Page Adoption', () => {
  let container;
  let root;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T20:00:00.000Z'));
    setDocumentVisibility('visible');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    setDocumentVisibility('visible');
    vi.useRealTimers();
  });

  function PollingHarness({ callback, intervalMs, options }) {
    useVisibilityPolling(callback, intervalMs, options);
    return null;
  }

  it('polls on interval while visible, suppresses 100% of ticks while hidden, and fires a debounced catch-up tick on visible', () => {
    expect(DEFAULT_VISIBILITY_CATCHUP_GAP_MS).toBe(1000);
    const spy = vi.fn();

    act(() => {
      root.render(React.createElement(PollingHarness, { callback: spy, intervalMs: 15000 }));
    });
    expect(spy).toHaveBeenCalledTimes(0);

    // 1. Two visible intervals -> 2 calls
    act(() => {
      vi.advanceTimersByTime(30000);
    });
    expect(spy).toHaveBeenCalledTimes(2);

    // 2. Hide tab and advance 5 full intervals (75s) -> 0 additional calls!
    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(75000);
    });
    expect(spy).toHaveBeenCalledTimes(2);

    // 3. Return to visible -> immediate catch-up tick (3rd call)
    setDocumentVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(spy).toHaveBeenCalledTimes(3);

    // 4. Rapid focus flicker 300ms later (< 1000ms) -> suppressed, zero double-fire!
    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(300);
    });
    setDocumentVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(spy).toHaveBeenCalledTimes(3);

    // 5. Focus toggle >= 1200ms later -> allowed catch-up tick (4th call)
    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(1200);
    });
    setDocumentVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(spy).toHaveBeenCalledTimes(4);
  });

  it('respects enabled: false, refreshOnVisible: false, latest callback ref, and unmount cleanup', () => {
    const firstCb = vi.fn();
    const secondCb = vi.fn();

    act(() => {
      root.render(
        React.createElement(PollingHarness, {
          callback: firstCb,
          intervalMs: 10000,
          options: { enabled: false },
        })
      );
    });
    act(() => {
      vi.advanceTimersByTime(30000);
    });
    expect(firstCb).toHaveBeenCalledTimes(0);

    // Enable with refreshOnVisible: false, then swap callback without resetting interval
    act(() => {
      root.render(
        React.createElement(PollingHarness, {
          callback: firstCb,
          intervalMs: 10000,
          options: { enabled: true, refreshOnVisible: false },
        })
      );
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    act(() => {
      root.render(
        React.createElement(PollingHarness, {
          callback: secondCb,
          intervalMs: 10000,
          options: { enabled: true, refreshOnVisible: false },
        })
      );
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(firstCb).toHaveBeenCalledTimes(0);
    expect(secondCb).toHaveBeenCalledTimes(1);

    setDocumentVisibility('hidden');
    act(() => {
      vi.advanceTimersByTime(20000);
    });
    setDocumentVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    // refreshOnVisible: false -> no immediate catch-up tick on visibilitychange
    expect(secondCb).toHaveBeenCalledTimes(1);

    // Unmount cleans up interval
    act(() => {
      root.unmount();
      vi.advanceTimersByTime(30000);
    });
    expect(secondCb).toHaveBeenCalledTimes(1);
    // Re-create root so afterEach unmount succeeds cleanly
    root = createRoot(container);
  });

  it('wires useVisibilityPolling across all 14 assigned non-TV staff pages and keeps high-hands.js < 755 lines', () => {
    const hookSrc = read('src/hooks/useVisibilityPolling.js');
    expect(hookSrc.startsWith('// @ts-check')).toBe(true);
    const sf = ts.createSourceFile('useVisibilityPolling.js', hookSrc, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    expect(sf.parseDiagnostics || []).toHaveLength(0);

    expect(LANE_C_POLLING_PAGES).toHaveLength(14);
    for (const rel of LANE_C_POLLING_PAGES) {
      const src = read(rel);
      expect(src, `${rel} must import useVisibilityPolling`).toMatch(/import\s+useVisibilityPolling\s+from\s+['"][./]+src\/hooks\/useVisibilityPolling['"]/);
      expect(src, `${rel} must invoke useVisibilityPolling(...)`).toMatch(/\buseVisibilityPolling\s*\(/);
      // None of the 14 pages may leave an unguarded useClientNow({ intervalMs: ... }) background timer
      expect(src, `${rel} must not run hidden-tab useClientNow intervalMs`).not.toMatch(/useClientNow\(\{[^}]*intervalMs:/);
    }

    const highHandsLines = read('pages/commander/high-hands.js').split('\n').length;
    expect(highHandsLines).toBeLessThan(755);

    const streamingLines = read('pages/commander/streaming.js').split('\n').length;
    expect(streamingLines).toBeLessThan(700);
  });
});

describe('P8-12: Cold-Boot Dynamic Splits on tournaments/[id]/public.js, member-import.js & tournaments/[id]/settings.js', () => {
  it('defers heavy sub-panels and file readers via next/dynamic({ ssr: false }) and on-demand import()', () => {
    const publicSrc = read('pages/commander/tournaments/[id]/public.js');
    expect(publicSrc).not.toMatch(/^\s*import\s+ChipPlaybackChart\s+from/m);
    expect(publicSrc).not.toMatch(/^\s*import\s+TournamentStory\s+from/m);
    expect(publicSrc).toMatch(/const\s+ChipPlaybackChart\s*=\s*dynamic\(/);
    expect(publicSrc).toMatch(/const\s+TournamentStory\s*=\s*dynamic\(/);
    expect(publicSrc).toContain('id="public-digital-seat-pass"');

    const memberImportSrc = read('pages/commander/member-import.js');
    expect(memberImportSrc).not.toMatch(/^\s*import\s+\{[\s\S]*?\}\s+from\s+['"][^'"]*memberImportReaders['"]/m);
    expect(memberImportSrc).toContain("import('../../src/lib/commander/memberImportReaders')");
    for (const panelName of [
      'TierRemapPanel',
      'NearDuplicatePanel',
      'ScreeningPanel',
      'FixRowsPanel',
      'ImportHistoryPanel',
      'ImportSafetyPanel',
      'ImportLaunchpad',
    ]) {
      expect(memberImportSrc, `${panelName} must use next/dynamic`).toMatch(
        new RegExp(`const\\s+${panelName}\\s*=\\s*dynamic\\(`)
      );
    }

    const settingsSrc = read('pages/commander/tournaments/[id]/settings.js');
    expect(settingsSrc).not.toMatch(/^\s*import\s+BlindStructureEditor\s+from/m);
    expect(settingsSrc).not.toMatch(/^\s*import\s+MysteryChestThemePicker\s+from/m);
    expect(settingsSrc).toMatch(/const\s+BlindStructureEditor\s*=\s*dynamic\(/);
    expect(settingsSrc).toMatch(/const\s+MysteryChestThemePicker\s*=\s*dynamic\(/);
  });
});

describe('P8-13 & P8-14: PWA Standard PNG Icons, Shortcuts, ASCII Dash Hygiene & Playwright E2E Spec Registration', () => {
  it('validates public/manifest.json icons, PNG magic bytes + exact IHDR pixel dimensions, Cashier/KDS shortcuts, and ASCII dash', () => {
    const rawManifest = read('public/manifest.json');
    expect(rawManifest).not.toMatch(/[\u2013\u2014]/);

    const manifest = JSON.parse(rawManifest);
    expect(manifest.description).toBe(
      'Club Commander Poker Room Operations Suite - Digital Waitlist, Floor Map, Tournament Clock, Cashier & TV Displays.'
    );

    for (const [size, relFile, expectedPx] of [
      ['192x192', 'public/images/commander/icons/icon-192.png', 192],
      ['512x512', 'public/images/commander/icons/icon-512.png', 512],
      ['640x640', 'public/images/commander/icons/mg-floor-map.png', 640],
    ]) {
      const matching = (manifest.icons || []).filter((i) => i.sizes === size && i.type === 'image/png');
      expect(matching.map((i) => i.purpose).sort()).toEqual(['any', 'maskable']);

      const buf = readBuf(relFile);
      // PNG signature: 89 50 4E 47 0D 0A 1A 0A, followed by IHDR length (4 bytes) + "IHDR" (4 bytes) + width (uint32be @ 16) + height (uint32be @ 20)
      expect(Array.from(buf.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
      expect(buf.readUInt32BE(16)).toBe(expectedPx);
      expect(buf.readUInt32BE(20)).toBe(expectedPx);
    }

    const shortcutsByUrl = new Map((manifest.shortcuts || []).map((s) => [s.url, s.name]));
    expect(shortcutsByUrl.get('/commander/cashier')).toBe('Cashier Cage');
    expect(shortcutsByUrl.get('/commander/kds')).toBe('KDS & Runners');
  });

  it('registers tests/e2e/phase8-operational-consoles.spec.ts in scripts/ci/browser-specs.txt with flake-free E2E guards and house Title Case compliance', () => {
    const specRel = 'tests/e2e/phase8-operational-consoles.spec.ts';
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
    expect(specSrc).toContain("request.get('/manifest.json')");
    expect(specSrc).toContain("page.goto('/commander/training-simulator')");
    expect(specSrc).toContain("page.goto('/commander/kds')");
    expect(specSrc).toContain("page.goto('/commander/choose-club')");

    const simViewSrc = read('src/components/commander/TrainingSimulatorView.jsx');
    expect(simViewSrc).toContain('minmax(min(100%,');
    expect(simViewSrc).not.toContain('minmax(320px,');
    expect(read('pages/commander/kds.js')).toMatch(/<main[\s\S]*data-testid="commander-kds-screen"/);

    // House Title Case & ASCII dash check across new/modified Lane C files
    const touchedUiFiles = [
      'src/components/commander/shared/CommanderRootErrorBoundary.jsx',
      'src/hooks/useVisibilityPolling.js',
      'pages/_app.js',
      'pages/commander/tournaments/[id]/public.js',
      'pages/commander/member-import.js',
      'pages/commander/tournaments/[id]/settings.js',
      ...LANE_C_POLLING_PAGES,
    ];
    for (const rel of ['src/components/commander/shared/CommanderRootErrorBoundary.jsx', 'src/hooks/useVisibilityPolling.js']) {
      expect(read(rel)).not.toMatch(/[\u2013\u2014]/);
      expect(read(rel)).not.toContain('window.open(');
    }
    const { findings } = scanTitleCase(touchedUiFiles);
    expect(findings.filter((f) => !f.allowed)).toEqual([]);
  });
});
