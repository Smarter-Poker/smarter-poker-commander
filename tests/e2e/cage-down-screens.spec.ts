// Renders the two cage-down screens (printable slip, entry screen) on a
// fixture room at phone and desk widths: neither page may scroll sideways and
// each must show its own heading. SHOTS_DIR, when set, keeps a screenshot of
// each for review; CI leaves it unset.
import { test, expect } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated } from './staffDeviceFixtures';

test.use({ video: 'off', serviceWorkers: 'block', deviceScaleFactor: 1 });

const SHOTS = process.env.SHOTS_DIR || '';
const PAGES = [
  { path: '/commander/cashier/cage-down-slip', name: 'slip' },
  { path: '/commander/cashier/cage-down', name: 'entry' },
];
const WIDTHS = [{ w: 390, h: 844, tag: 'phone' }, { w: 1280, h: 900, tag: 'desk' }];

for (const pg of PAGES) {
  for (const vp of WIDTHS) {
    test(`cage-down ${pg.name} renders at ${vp.tag} width`, async ({ browser, baseURL }) => {
      test.setTimeout(60_000);
      const context = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, serviceWorkers: 'block' });
      await fakeRoom(context, baseURL, (path) => {
        if (path.startsWith('/cashier/cage-down')) return { success: true, data: { rows: [], serial: null } };
        if (path.startsWith('/members/search')) return { success: true, data: [] };
        return undefined;
      });
      const page = await context.newPage();
      await page.goto(pg.path);
      await settle(page);
      await unlockIfGated(page);
      await expect(page.locator('h1, [data-cobalt-page-header] h1, .cmd-sd-header').first()).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'page scrolls sideways').toBeLessThanOrEqual(1);
      if (pg.name === 'slip') {
        // Paper is ink on white: the workspace table finish must not reach it.
        const ink = await page.locator('[data-paper-sheet] table').first().evaluate((table) => {
          const th = getComputedStyle(table.querySelector('thead th') as Element);
          const tr = getComputedStyle(table.querySelector('tbody tr') as Element);
          return { th: th.color, trBg: tr.backgroundColor, trImg: tr.backgroundImage, trShadow: tr.boxShadow };
        });
        expect(ink.th, 'slip headings are not black').toBe('rgb(0, 0, 0)');
        expect(ink.trBg, 'slip rows are not white').toBe('rgb(255, 255, 255)');
        expect(ink.trImg, 'slip rows carry the workspace texture').toBe('none');
        expect(ink.trShadow, 'slip rows carry the workspace shadow').toBe('none');
        // The form keeps its paper column widths: no heading runs into the next.
        const squeezed = await page.locator('[data-paper-sheet] thead th').evaluateAll((ths) => ths.filter((th) => th.scrollWidth > th.clientWidth + 1).length);
        expect(squeezed, 'slip headings overflow their columns').toBe(0);
      }
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/cage-down-${pg.name}-${vp.tag}.png`, fullPage: true });
      await context.close();
    });
  }
}
