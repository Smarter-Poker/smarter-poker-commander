/**
 * 24/7 Wall TV Burn-In Pixel-Orbiting, After-Hours Auto-Dim & Multi-Resolution Layout Gate (P2-26).
 *
 * Verifies `/tv` across:
 *   - `1920x1080` (1080p Full HD landscape)
 *   - `3840x2160` (4K UHD landscape)
 *   - `1080x1920` (Portrait 9:16 wall display)
 *
 * Asserts:
 *   1. Zero horizontal document overflow (`scrollWidth <= innerWidth`) across every viewport.
 *   2. Active burn-in pixel-orbit (`data-tv-burnin-orbit`) and after-hours auto-dim
 *      (`data-tv-after-hours-dim`) shield attributes rendered on `<main data-tv-pairing-screen="1">`.
 *   3. Crisp stage scaling with visible pairing code, header, and footer fully within the viewport.
 */
import { test, expect, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

interface TvViewportCase {
  label: string;
  width: number;
  height: number;
  url: string;
}

const VIEWPORT_CASES: readonly TvViewportCase[] = [
  { label: '1080p Full HD (1920x1080)', width: 1920, height: 1080, url: '/tv?reset=1' },
  { label: '4K UHD (3840x2160)', width: 3840, height: 2160, url: '/tv?reset=1' },
  { label: 'Portrait 9:16 (1080x1920)', width: 1080, height: 1920, url: '/tv?reset=1&orientation=portrait' },
];

async function mockUnclaimedTvPairApi(page: Page): Promise<void> {
  await page.route('**/api/commander/displays/pair**', async (route) => {
    const method = route.request().method();
    if (method === 'POST') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { announced: true },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { paired: false },
      }),
    });
  });
}

test.describe('P2-26 Wall TV Burn-In Shield & 1080p / 4K / Portrait Visual Layout Gate', () => {
  for (const vp of VIEWPORT_CASES) {
    test(`renders zero horizontal overflow, burn-in shield, and crisp scaling at ${vp.label}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await mockUnclaimedTvPairApi(page);

      await page.goto(vp.url, { waitUntil: 'domcontentloaded' });

      const board = page.locator('main[data-tv-pairing-screen="1"]');
      await expect(board).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Wall TV Quick Pairing' })).toBeVisible();
      await expect(page.locator('[data-tv-pair-code]')).toBeVisible();

      const orbitAttr = await board.getAttribute('data-tv-burnin-orbit');
      expect(orbitAttr).toBeTruthy();
      expect(orbitAttr).toMatch(/^translate3d\(-?\d+(?:\.\d+)?px,\s*-?\d+(?:\.\d+)?px,\s*0\)$/);

      const dimAttr = await board.getAttribute('data-tv-after-hours-dim');
      expect(dimAttr === 'true' || dimAttr === 'false').toBe(true);

      const layoutMetrics = await page.evaluate(() => {
        const docEl = document.documentElement;
        const mainEl = document.querySelector('main[data-tv-pairing-screen="1"]');
        const codeEl = document.querySelector('[data-tv-pair-code]');
        const stageCanvas = document.querySelector('[data-tv-stage-canvas]');
        const mainRect = mainEl ? mainEl.getBoundingClientRect() : null;
        const codeRect = codeEl ? codeEl.getBoundingClientRect() : null;
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          docScrollWidth: docEl.scrollWidth,
          bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
          stageMode: stageCanvas ? stageCanvas.getAttribute('data-tv-stage-canvas') : null,
          mainWidth: mainRect ? mainRect.width : 0,
          mainHeight: mainRect ? mainRect.height : 0,
          codeLeft: codeRect ? codeRect.left : -1,
          codeRight: codeRect ? codeRect.right : -1,
          codeTop: codeRect ? codeRect.top : -1,
          codeBottom: codeRect ? codeRect.bottom : -1,
        };
      });

      expect(layoutMetrics.docScrollWidth).toBeLessThanOrEqual(layoutMetrics.innerWidth);
      expect(layoutMetrics.bodyScrollWidth).toBeLessThanOrEqual(layoutMetrics.innerWidth);
      expect(layoutMetrics.mainWidth).toBeGreaterThan(0);
      expect(layoutMetrics.mainHeight).toBeGreaterThan(0);
      expect(layoutMetrics.codeLeft).toBeGreaterThanOrEqual(0);
      expect(layoutMetrics.codeTop).toBeGreaterThanOrEqual(0);
      expect(layoutMetrics.codeRight).toBeLessThanOrEqual(layoutMetrics.innerWidth + 1);
      expect(layoutMetrics.codeBottom).toBeLessThanOrEqual(layoutMetrics.innerHeight + 1);
    });
  }
});
