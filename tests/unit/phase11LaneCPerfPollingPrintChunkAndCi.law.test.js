/**
 * Phase 11 Lane C Anti-Regression Law Suite (`P11-09` .. `P11-12`)
 *
 * Permanently enforces:
 *  - P11-09: First-Load JS headroom & cold-boot code splits across `NEAR LIMIT` and monolith
 *            routes (`pages/tv.js`, `pages/commander/waitlist/status/[id].js`,
 *            `pages/commander/cashier.js` <= 1,140 lines, `pages/commander/tables.js`,
 *            `pages/commander/dealer/[tableNumber].js`, `pages/commander/table-tablets.js`,
 *            `pages/commander/displays/index.js`, `pages/commander/print-station.js`).
 *  - P11-10: `useVisibilityPolling` across all 10 interactive/patron screens, REPO-WIDE `0`
 *            unclamped `minmax(240px..999px)` CSS grids across all `pages/commander/**` &
 *            `src/components/commander/**`, and `commanderFetch` device-header upgrades on
 *            `displays/{service-queue,pair}.js` & `dealer/[tableNumber].js`.
 *  - P11-11: Ink-safe `@layer commander-print` unclip/break-inside/no-print rules in
 *            `styles/commander-print.css`, `"Print Report"` (`print:hidden`, `data-no-print`,
 *            `minHeight: 44`) + `data-print-unclip` on `daily-summary.js`, `tax-compliance.js`,
 *            and `tournament-results.js`, and `Router.events` `installVersionSkewRecovery`
 *            wiring in `src/components/commander/shared/ThemeSyncBridge.jsx` (`+0.00 kB` `_app.js`).
 *  - P11-12: `wave-q` memoized startup cache, `.github/workflows/ci.yml` step-scoped shard
 *            timeouts (`35m` job, `12m` Install, `22m` Playwright), `phase11-dialogs-print-and-outbox.spec.ts`
 *            registration in `scripts/ci/browser-specs.txt`, zero `U+2013`/`U+2014` dashes,
 *            and zero banned `#SMARTERDESIGN` palette hexes.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  installVersionSkewRecovery,
  RELOAD_STORAGE_KEY,
} from '../../src/lib/commander/versionSkew.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function walkFiles(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(src) {
  return src
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

const BANNED_PALETTE_HEX_RE = /#(?:1981EC|00D4FF|38BDF8|60A5FA|3B82F6|22D3EE|F59E0B|EAB308|FACC15)\b/gi;
const EN_OR_EM_DASH_RE = /[\u2013\u2014]/g;

describe('P11-09: First-Load JS Headroom & Cold-Boot Code Splits', () => {
  it('pages/tv.js has zero static useDisplayHeartbeat or lucide-react imports and lazy-loads buildScreenUrl on paired resume', () => {
    const tv = read('pages/tv.js');
    expect(tv).not.toMatch(/^import[^;]*from\s+['"]\.\.\/src\/hooks\/useDisplayHeartbeat['"]/m);
    expect(tv).not.toMatch(/^import[^;]*from\s+['"]lucide-react['"]/m);
    expect(tv).toMatch(/import\(\s*['"]\.\.\/src\/hooks\/useDisplayHeartbeat['"]\s*\)/);
  });

  it('pages/commander/waitlist/status/[id].js code-splits WaitlistStatusSecondaryPanels via next/dynamic({ ssr: false }) and drops static clientAuth', () => {
    const statusSrc = read('pages/commander/waitlist/status/[id].js');
    expect(statusSrc).not.toMatch(/^import[^;]*from\s+['"][^'"]*clientAuth['"]/m);
    expect(statusSrc).not.toMatch(/^import\s+WaitlistQr\b/m);
    expect(statusSrc).toMatch(/WaitlistStatusSecondaryPanels\s*=\s*dynamic\(/);
    expect(statusSrc).toContain("ssr: false");
    expect(existsSync(join(ROOT, 'src/components/commander/waitlist/WaitlistStatusSecondaryPanels.jsx'))).toBe(true);
  });

  it('pages/commander/cashier.js stays <= 1,140 lines and defers ConfirmDialog, payoutScan, stationName, and playerHistory', () => {
    const cashierSrc = read('pages/commander/cashier.js');
    const lineCount = cashierSrc.split('\n').length;
    expect(lineCount).toBeLessThanOrEqual(1140);
    expect(cashierSrc).not.toMatch(/^import[^;]*useConfirmAction/m);
    expect(cashierSrc).not.toMatch(/^import[^;]*payoutScan/m);
    expect(cashierSrc).not.toMatch(/^import[^;]*stationName/m);
    expect(cashierSrc).toMatch(/import\(\s*['"]\.\.\/\.\.\/src\/lib\/commander\/payoutScan['"]\s*\)/);
    expect(cashierSrc).toMatch(/import\(\s*['"]\.\.\/\.\.\/src\/lib\/commander\/cashier\/stationName['"]\s*\)/);

    const runtimeSrc = read('src/components/commander/cashier/CashierRuntimeEffects.jsx');
    expect(runtimeSrc).toContain('useConfirmAction');
    expect(runtimeSrc).toContain('pairedStationName');

    expect(cashierSrc).not.toMatch(/^import[^;]*usePlayerHistory/m);
    expect(cashierSrc).toMatch(/import\(\s*['"]\.\.\/\.\.\/src\/components\/commander\/cashier\/usePlayerHistory['"]\s*\)/);

    const historySrc = read('src/components/commander/cashier/usePlayerHistory.js');
    expect(historySrc).toContain('export async function fetchPlayerHistoryRows');
  });

  it('pages/commander/tables.js lazy-loads TablesPitToolsMenu via next/dynamic({ ssr: false })', () => {
    const tablesSrc = read('pages/commander/tables.js');
    expect(tablesSrc).toMatch(/TablesPitToolsMenu\s*=\s*dynamic\(/);
    expect(tablesSrc).toContain('<TablesPitToolsMenu');
    const menuSrc = read('src/components/commander/tables/TablesPitToolsMenu.jsx');
    expect(menuSrc).toContain('SatinButton');
    expect(menuSrc).toContain('minHeight: 44');
  });

  it('monoliths dealer/[tableNumber].js, table-tablets.js, displays/index.js, and print-station.js defer secondary chunks', () => {
    const dealerSrc = read('pages/commander/dealer/[tableNumber].js');
    expect(dealerSrc).not.toMatch(/^import[^;]*deviceCredentialClient/m);
    expect(dealerSrc).toContain('tabletCredentialClient');
    expect(dealerSrc).not.toMatch(/^import[^;]*saveCashChipCount/m);
    expect(dealerSrc).toMatch(/import\(\s*['"]\.\.\/\.\.\/\.\.\/src\/lib\/commander\/saveCashChipCount['"]\s*\)/);

    const tabletsSrc = read('pages/commander/table-tablets.js');
    expect(tabletsSrc).toMatch(/TabletFeltIdentity\s*=\s*dynamic\(/);
    expect(tabletsSrc).toMatch(/FloorWriteRecoveryBanner\s*=\s*dynamic\(/);
    expect(tabletsSrc).not.toMatch(/^import[^;]*nfcBadgeReader/m);
    expect(tabletsSrc).toMatch(/import\(\s*['"]\.\.\/\.\.\/src\/lib\/commander\/nfcBadgeReader['"]\s*\)/);

    const displaysSrc = read('pages/commander/displays/index.js');
    expect(displaysSrc).toMatch(/TvReadinessBanner\s*=\s*dynamic\(/);
    expect(displaysSrc).toMatch(/SendToTvControl\s*=\s*dynamic\(/);

    const printStationSrc = read('pages/commander/print-station.js');
    expect(printStationSrc).not.toMatch(/^import[^;]*generateQrSvg/m);
    expect(printStationSrc).not.toMatch(/^import[^;]*printStructureSheet/m);
    expect(printStationSrc).not.toMatch(/^import[^;]*tournamentAnalytics/m);
    expect(printStationSrc).toMatch(/import\(\s*['"]\.\.\/\.\.\/src\/lib\/commander\/printStructureSheet['"]\s*\)/);
    expect(printStationSrc).toMatch(/import\(\s*['"]\.\.\/\.\.\/src\/lib\/commander\/tournamentAnalytics['"]\s*\)/);
  });
});

describe('P11-10: Visibility Polling (10 Pages), Repo-Wide 0 Unclamped 320px Grids & commanderFetch Upgrades', () => {
  const VISIBILITY_POLLING_PAGES = [
    'pages/commander/table-tablets.js',
    'pages/commander/print-station.js',
    'pages/commander/displays/index.js',
    'pages/commander/td/[tournamentId]/index.js',
    'pages/commander/tournaments/[id]/public.js',
    'pages/commander/tournaments/[id]/phone.js',
    'pages/commander/waitlist/status/[id].js',
    'pages/commander/freerolls/public/[id].js',
    'pages/commander/check-in/[code].js',
    'pages/commander/prefill.js',
  ];

  it('wires useVisibilityPolling across all 10 interactive and patron pages', () => {
    for (const rel of VISIBILITY_POLLING_PAGES) {
      const src = read(rel);
      expect(src, `${rel} must import useVisibilityPolling`).toMatch(/import\s+useVisibilityPolling\s+from\s+['"][^'"]*useVisibilityPolling['"]/);
      expect(src, `${rel} must call useVisibilityPolling(...)`).toMatch(/\buseVisibilityPolling\s*\(/);
    }
  });

  it('clamps RunningGameSheet.jsx and obs-gfx.js and enforces ZERO unclamped minmax(>=240px) CSS grids across ALL pages/commander/** & src/components/commander/**', () => {
    expect(read('src/components/commander/waitlist/RunningGameSheet.jsx')).toContain(
      'minmax(min(100%, 270px), 1fr)'
    );
    expect(read('pages/commander/streaming/[tableId]/obs-gfx.js')).toContain(
      'minmax(min(100%, 260px), 1fr)'
    );

    const commanderFiles = [
      ...walkFiles(join(ROOT, 'pages', 'commander'), ['.js', '.jsx', '.ts', '.tsx']),
      ...walkFiles(join(ROOT, 'src', 'components', 'commander'), ['.js', '.jsx', '.ts', '.tsx']),
    ].sort();

    expect(commanderFiles.length).toBeGreaterThan(200);

    // Match `minmax(240px..999px, ...)` that is NOT already wrapped in `minmax(min(...), ...)`.
    const UNCLAMPED_MINMAX_RE = /minmax\(\s*(\d{3,4})px\s*,/g;
    const offenders = [];

    for (const fullPath of commanderFiles) {
      const clean = stripComments(readFileSync(fullPath, 'utf8'));
      for (const m of clean.matchAll(UNCLAMPED_MINMAX_RE)) {
        const px = Number(m[1]);
        if (px >= 240) {
          offenders.push(`${relative(ROOT, fullPath)}: ${m[0]}`);
        }
      }
    }

    expect(
      offenders,
      `Found unclamped >=240px minmax() CSS grid tracks in Club Commander:\n${offenders.join('\n')}`
    ).toEqual([]);
  });

  it('upgrades bare fetch("/api/commander/...") to commanderFetch with paired device headers on displays/service-queue.js, displays/pair.js, and dealer/[tableNumber].js', () => {
    for (const rel of [
      'pages/commander/displays/service-queue.js',
      'pages/commander/displays/pair.js',
      'pages/commander/dealer/[tableNumber].js',
    ]) {
      const raw = read(rel);
      const clean = stripComments(raw);
      expect(raw, `${rel} must import commanderFetch`).toContain('commanderFetch');
      expect(
        clean,
        `${rel} must have zero bare fetch('/api/commander/...') calls`
      ).not.toMatch(/(?<![a-zA-Z0-9_$.])fetch\s*\(\s*[`'"]\/api\/commander\//);
    }

    expect(read('pages/commander/displays/service-queue.js')).toContain('tvCredentialHeaders');
    expect(read('pages/commander/displays/pair.js')).toContain('getTvCredentialHeaders');
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('deviceCredentialHeaders');
  });
});

describe('P11-11: Ink-Safe @media print Ledgers & Next.js routeChangeError Chunk Skew Auto-Recovery', () => {
  it('enhances @layer commander-print in styles/commander-print.css with print:hidden/data-no-print, data-print-unclip, thead repeat, and tr break-inside avoid', () => {
    const css = read('styles/commander-print.css');
    expect(css).toMatch(/@layer commander-print \{\s*@media print \{/);
    expect(css).toContain('.print\\:hidden');
    expect(css).toContain('[data-no-print]');
    expect(css).toContain('.cmd-sd [data-print-unclip]');
    expect(css).toContain('.cmd-sd main [class*="max-h-"]');
    expect(css).toContain('.cmd-sd main [class*="overflow-y-auto"]');
    expect(css).toContain('.cmd-sd main [class*="overflow-x-auto"]');
    expect(css).toMatch(/thead\s*\{\s*display:\s*table-header-group\s*!important;/);
    expect(css).toMatch(/tr,\s*\[data-print-avoid-break\]\s*\{[\s\S]*?break-inside:\s*avoid\s*!important;[\s\S]*?page-break-inside:\s*avoid\s*!important;/);
  });

  it('adds print:hidden data-no-print SatinButton (minHeight: 44) "Print Report" and data-print-unclip ledger tags across daily-summary, tax-compliance, and tournament-results', () => {
    for (const rel of [
      'pages/commander/reports/daily-summary.js',
      'pages/commander/reports/tax-compliance.js',
      'pages/commander/reports/tournament-results.js',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must render "Print Report"`).toContain('Print Report');
      expect(src, `${rel} must invoke window.print()`).toContain('window.print()');
      expect(src, `${rel} must include print:hidden`).toContain('print:hidden');
      expect(src, `${rel} must include data-no-print`).toContain('data-no-print=""');
      expect(src, `${rel} must enforce minHeight: 44 on Print Report`).toContain('minHeight: 44');
      expect(src, `${rel} must tag ledger containers with data-print-unclip`).toContain('data-print-unclip=""');
    }
  });

  it('wires Router.events into installVersionSkewRecovery inside ThemeSyncBridge.jsx and recovers cleanly on stale-deploy routeChangeError chunk 404s', async () => {
    const bridge = read('src/components/commander/shared/ThemeSyncBridge.jsx');
    expect(bridge).toMatch(/import\s+Router\s+from\s+['"]next\/router['"]/);
    expect(bridge).toContain('routerEvents: Router.events');
    expect(bridge).toContain('disablePolling: isDisplayRoute');

    // Behavioral proof of routeChangeError chunk recovery + sessionStorage cooldown + cancelled ignore
    const listeners = new Map();
    const fakeRouterEvents = {
      on: vi.fn((evt, cb) => listeners.set(evt, cb)),
      off: vi.fn((evt, cb) => {
        if (listeners.get(evt) === cb) listeners.delete(evt);
      }),
    };

    const store = new Map();
    const fakeSessionStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    };
    const assignedUrls = [];

    const origWindow = globalThis.window;
    const origDocument = globalThis.document;
    const origFetch = globalThis.fetch;

    try {
      globalThis.document = {
        visibilityState: 'visible',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        querySelector: () => null,
      };
      globalThis.window = {
        navigator: { onLine: true, userAgent: 'Mozilla/5.0' },
        sessionStorage: fakeSessionStorage,
        location: {
          assign: (u) => assignedUrls.push(u),
          reload: () => assignedUrls.push('__RELOAD__'),
        },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        setInterval: vi.fn(() => 1),
        clearInterval: vi.fn(),
      };
      globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200 }));

      const cleanup = installVersionSkewRecovery({
        currentVersion: 'sha-old',
        disablePolling: true,
        routerEvents: fakeRouterEvents,
      });

      expect(fakeRouterEvents.on).toHaveBeenCalledWith('routeChangeError', expect.any(Function));
      const handler = listeners.get('routeChangeError');

      // 1. Cancelled navigation is ignored
      const cancelledErr = Object.assign(new Error('Loading chunk 42 failed'), { cancelled: true });
      await handler(cancelledErr, '/commander/reports/daily-summary');
      expect(assignedUrls).toEqual([]);

      // 2. Real chunk 404 navigates directly to target route and records cooldown timestamp
      const chunkErr = new Error('Failed to load script /_next/static/chunks/pages/commander/reports.js');
      await handler(chunkErr, '/commander/reports/tax-compliance');
      expect(assignedUrls).toEqual(['/commander/reports/tax-compliance']);
      expect(store.has(RELOAD_STORAGE_KEY)).toBe(true);

      // 3. Immediate duplicate chunk error within 60s cooldown does NOT loop
      await handler(chunkErr, '/commander/reports/tax-compliance');
      expect(assignedUrls).toEqual(['/commander/reports/tax-compliance']);

      cleanup();
      expect(fakeRouterEvents.off).toHaveBeenCalledWith('routeChangeError', handler);
    } finally {
      globalThis.window = origWindow;
      globalThis.document = origDocument;
      globalThis.fetch = origFetch;
    }
  });
});

describe('P11-12: wave-q Startup Memoization, Step-Scoped CI Timeouts, Playwright Registration & Style Hygiene', () => {
  it('memoizes repo file reads once in beforeAll inside tests/unit/wave-q-forensic-hardening.law.test.js', () => {
    const waveQ = read('tests/unit/wave-q-forensic-hardening.law.test.js');
    expect(waveQ).toContain('beforeAll(async () => {');
    expect(waveQ).toContain('FILE_CACHE');
    expect(waveQ).toContain('ALL_API_ROUTE_REL_SET');
    expect(waveQ).toContain('RESOLVED_API_URL_CACHE');
  });

  it('sets browser and device job timeout-minutes to 35 and step-scoped Install (12m) & Playwright (22m) timeouts in .github/workflows/ci.yml', () => {
    const ci = read('.github/workflows/ci.yml');
    const browserBlock = ci.slice(ci.indexOf('\n  browser:\n'), ci.indexOf('\n  device:\n'));
    const deviceBlock = ci.slice(ci.indexOf('\n  device:\n'), ci.indexOf('\n  build:\n'));

    expect(browserBlock).toMatch(/^ {4}timeout-minutes: 35$/m);
    expect(browserBlock).toMatch(/- name: Install\n {8}timeout-minutes: 12\n {8}run: npm install --legacy-peer-deps/);
    expect(browserBlock).toMatch(/- name: Dashboard, room opening and waitlist browser checks\n {8}timeout-minutes: 22/);

    expect(deviceBlock).toMatch(/^ {4}timeout-minutes: 35$/m);
    expect(deviceBlock).toMatch(/- name: Install\n {8}timeout-minutes: 12\n {8}run: npm install --legacy-peer-deps/);
    expect(deviceBlock).toMatch(/- name: Tablets, room TVs, accessibility and tablet scroll\n {8}timeout-minutes: 22/);
    expect(deviceBlock).toMatch(/- name: Cashier, Close Day and Shift Handoff in Safari's engine\n {8}timeout-minutes: 22/);
  });

  it('registers CI-hardened tests/e2e/phase11-dialogs-print-and-outbox.spec.ts in scripts/ci/browser-specs.txt', () => {
    const specList = read('scripts/ci/browser-specs.txt');
    expect(specList).toContain('tests/e2e/phase11-dialogs-print-and-outbox.spec.ts');

    const e2e = read('tests/e2e/phase11-dialogs-print-and-outbox.spec.ts');
    const e2eClean = stripComments(e2e);
    expect(e2e).toContain("serviceWorkers: 'block'");
    expect(e2e).toContain("video: 'off'");
    expect(e2e).toContain("timezoneId: 'America/Chicago'");
    expect(e2e).toContain("emulateMedia({ media: 'print' })");
    expect(e2e).toContain('width: 320, height: 568');
    expect(e2eClean).not.toContain('networkidle');
    expect(e2eClean).not.toContain('route.abort');
  });

  it('enforces zero U+2013/U+2014 dashes and zero banned palette hexes across new Phase 11 Lane C files', () => {
    const newFiles = [
      'src/components/commander/waitlist/WaitlistStatusSecondaryPanels.jsx',
      'src/components/commander/tables/TablesPitToolsMenu.jsx',
      'tests/e2e/phase11-dialogs-print-and-outbox.spec.ts',
      'tests/unit/phase11LaneCPerfPollingPrintChunkAndCi.law.test.js',
    ];
    for (const rel of newFiles) {
      const src = read(rel);
      expect([...src.matchAll(EN_OR_EM_DASH_RE)], `${rel} must contain zero en/em dashes`).toEqual([]);
      expect([...src.matchAll(BANNED_PALETTE_HEX_RE)], `${rel} must contain zero banned hexes`).toEqual([]);
    }
  });
});
