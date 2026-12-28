/**
 * STAFF ACCESSIBILITY: AXE ON EVERY STAFF ROUTE, 390px AND 1440px
 * (Lane H, 2026-12-11; docs/changelog/2026-12-11-lane-h-device-a11y-weight.md)
 *
 * Opens every staff route in the masthead registry (the census list minus
 * [param] routes and redirects) in the fake owner session against a local
 * build (staffDeviceFixtures.ts) and runs axe-core (devDependency, injected
 * from node_modules/axe-core/axe.min.js) with the WCAG 2.x A and AA rules.
 * A serious or critical violation fails the route: colour contrast of text
 * on the satin faces, controls with no accessible name (icon-only buttons),
 * form fields with no label, and the rest of the A/AA set.
 *
 * Two checks axe does not make are made here:
 *  - focus is visible: each of the first controls on the page, focused from
 *    the keyboard, must change its outline, ring or shadow;
 *  - touch targets: at 390px every primary staff control (the masthead's
 *    help key, page bar and toolbar keys) is at least 44x44 CSS px.
 *
 * Two checks read the satin keys: none has its words against its edge, and none
 * shows words at a size, weight, line height or colour that neither the standard
 * nor its own caller chose. The room is a busy one (populatedRoom.ts), so the
 * keys inside rows are drawn and checked too.
 *
 * There is no allow-list. Every serious or critical violation found when this
 * spec was written (2026-12-11) was fixed in the same change (see the
 * changelog), so anything it reports is new and fails the build (CLAUDE.md
 * 3.1: an advisory check is not a check). If a violation ever has to be
 * accepted, add an explicit, reasoned, shrink-only list; never soften the
 * impact filter.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { DYNAMIC_STAFF_ROUTES, TOURNAMENT_ID, fakeRoom, flushSatinKeys, settle, staffRoutes, unlockIfGated, unstandardKeyWords } from './staffDeviceFixtures';
import { measurePageScroll } from './staffScroll';
import { populatedRoom } from './populatedRoom';

test.use({ serviceWorkers: 'block', video: 'off' });

const AXE_SOURCE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const ONLY = process.env.A11Y_ROUTES ? new RegExp(process.env.A11Y_ROUTES) : null;
const ROUTE_GROUPS = 4;
const WIDTHS = [
  { width: 390, height: 844 },
  { width: 1440, height: 1000 },
];

type Finding = { rule: string; impact: string; target: string; summary: string };

async function axe(page: Page): Promise<Finding[]> {
  await page.evaluate(AXE_SOURCE);
  return page.evaluate(async () => {
    // @ts-expect-error axe is injected above
    const result = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      resultTypes: ['violations'],
    });
    const out: { rule: string; impact: string; target: string; summary: string }[] = [];
    for (const v of result.violations) {
      if (v.impact !== 'serious' && v.impact !== 'critical') continue;
      for (const node of v.nodes) {
        out.push({ rule: v.id, impact: v.impact, target: node.target.join(' '), summary: (node.failureSummary || '').split('\n').slice(0, 2).join(' ').slice(0, 200) });
      }
    }
    return out;
  });
}

/** The first keyboard stops must show where focus is. */
async function invisibleFocus(page: Page, stops = 6): Promise<string[]> {
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
  const missing: string[] = [];
  for (let i = 0; i < stops; i += 1) {
    await page.keyboard.press('Tab');
    const r = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const name = (el.getAttribute('aria-label') || el.innerText || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
      const one = (s: CSSStyleDeclaration) => [s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` : 'none', s.boxShadow, s.borderColor, s.backgroundColor, s.textDecorationLine, s.opacity].join('|');
      // A ring may be painted by the control or by its ::before/::after (the masthead "?" does that).
      const look = () => [one(getComputedStyle(el)), one(getComputedStyle(el, '::before')), one(getComputedStyle(el, '::after'))].join('/');
      const focused = look();
      // Compare with the same control unfocused.
      el.blur();
      const resting = look();
      el.focus({ preventScroll: true });
      return { name, visible: focused !== resting };
    });
    if (r && !r.visible) missing.push(r.name);
  }
  return missing;
}

/** Primary staff controls at 390px: the masthead's help key and page bar keys. */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const sel = '.cmd-sd-header [data-page-help], [data-cobalt-page-header] [data-page-help], .cmd-page-bar button, .cmd-page-bar a[href], [data-page-bar] button, [data-page-bar] a[href]';
    return Array.from(document.querySelectorAll(sel)).filter((el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0 && (r.width < 43.5 || r.height < 43.5);
    }).map((el) => {
      const r = el.getBoundingClientRect();
      return `${(el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.tagName).trim().slice(0, 40)} ${Math.round(r.width)}x${Math.round(r.height)}`;
    });
  });
}

test.describe('staff accessibility', () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'chromium', 'one engine is enough for the rule checks');
  });
  test.describe.configure({ retries: 0 });

  for (const size of WIDTHS) {
    for (let group = 0; group < ROUTE_GROUPS; group += 1) {
      test(`axe, focus and touch targets at ${size.width}px (group ${group + 1}/${ROUTE_GROUPS})`, async ({ page, context, baseURL }, info) => {
        test.setTimeout(8 * 60_000);
        await page.setViewportSize(size);
        await fakeRoom(context, baseURL, populatedRoom);
        const allRoutes = [...(await staffRoutes()), ...DYNAMIC_STAFF_ROUTES];
        const routes = allRoutes.filter((_, i) => i % ROUTE_GROUPS === group);
        // Everything found, kept with the test output for triage.
        const report: Record<string, unknown>[] = [];
        for (const { route } of routes) {
          if (ONLY && !ONLY.test(route)) continue;
          await test.step(route, async () => {
            await page.goto(route, { waitUntil: 'domcontentloaded' });
            await settle(page);
            await unlockIfGated(page);
            const where = `${route} at ${size.width}px`;
            const findings = await axe(page);
            const focus = size.width === 1440 ? await invisibleFocus(page) : [];
            const small = size.width === 390 ? await smallTargets(page) : [];
            const flush = size.width === 1440 ? await flushSatinKeys(page) : [];
            const words = await unstandardKeyWords(page);
            report.push({ route, width: size.width, findings, focus, small, flush, words });
            expect.soft(findings, `${where}: serious or critical axe violations`).toEqual([]);
            expect.soft(focus, `${where}: keyboard focus is visible`).toEqual([]);
            expect.soft(small, `${where}: primary controls are at least 44x44`).toEqual([]);
            expect.soft(flush, `${where}: satin keys whose words touch their own edge`).toEqual([]);
            expect.soft(words, `${where}: satin keys whose words are not the standard size, weight, leading or colour`).toEqual([]);
          });
        }
        writeFileSync(info.outputPath('accessibility-report.json'), JSON.stringify(report, null, 2));
      });
    }
  }
});

// Exercise the document scroller used by staff and enrollment. A second
// viewport below in-flow chrome makes even a short page scroll by its header.
test('scroll reversal leaves no duplicate viewport or payout clearance', async ({ page, context, baseURL }) => {
  test.setTimeout(90_000);
  await fakeRoom(context, baseURL);
  for (const [path, width, height] of [
    ['/commander/register', 1440, 2600],
    ['/commander/table-vibes', 390, 844],
    ['/commander/waitlist/desk', 320, 640],
    ['/commander/exports', 390, 844],
    ['/commander/membership-plans', 390, 844],
    [`/commander/tournaments/${TOURNAMENT_ID}/phone`, 390, 844],
    [`/commander/td/${TOURNAMENT_ID}/payouts`, 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    if (path === '/commander/register') {
      await expect(page.locator('[data-commander-route="/commander/register"] > .min-h-screen')).toBeVisible();
    } else if (path.endsWith('/phone')) {
      await expect(page.locator('[data-clock-phone]')).toBeVisible();
    } else {
      await settle(page);
      await unlockIfGated(page);
    }
    const app = page.locator('[data-commander-sd]');
    await expect(app.locator('.approved-global-header')).toBeVisible();
    const payout = path.endsWith('/payouts');
    if (payout) await expect(app.locator('nav.fixed.bottom-0')).toBeVisible();
    if (path.endsWith('/membership-plans')) {
      await expect(app.locator('.mp-page')).toHaveCSS('padding-bottom', '16px');
    }
    const result = await app.evaluate(measurePageScroll);
    expect.soft(result.extraScreens, path).toBe(0);
    if (path === '/commander/register' || path === '/commander/table-vibes') {
      expect.soft(result.range, path).toBeLessThanOrEqual(1);
    }
    if (payout) {
      const gap = await app.locator('nav.fixed.bottom-0').evaluate(bar => {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
        // Mystery Bounty is the final in-flow section before the director nav.
        const panel = bar.previousElementSibling!;
        return bar.getBoundingClientRect().top - panel.getBoundingClientRect().bottom
          + parseFloat(getComputedStyle(panel).paddingBottom);
      });
      expect.soft(gap, path).toBeGreaterThanOrEqual(0);
      expect.soft(gap, path).toBeLessThanOrEqual(40);
    }
  }
});
