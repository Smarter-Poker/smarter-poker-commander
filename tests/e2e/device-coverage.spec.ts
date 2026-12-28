/**
 * DEVICE COVERAGE: STAFF PAGES ON A TABLET, ROOM TVS AT 1920x1080
 * (Lane H, 2026-12-11; docs/changelog/2026-12-11-lane-h-device-a11y-weight.md)
 *
 * The staff census (staff-headers.spec.ts) proves every staff page at 390px
 * and 1440px. Floors run Commander on iPads held both ways up and on room
 * TVs, and nothing checked those sizes. This spec opens, in the fake owner
 * session against a local build (staffDeviceFixtures.ts):
 *
 *  - every staff route in the masthead registry (pageHeaders.js, the census
 *    list minus [param] routes and redirects) at 768x1024 (iPad portrait) and
 *    1024x768 (iPad landscape), with touch and the iPad Safari user agent, in
 *    Chromium AND WebKit. WebKit is Safari's engine; it is the closest stand-in
 *    for iPad Safari that runs headless here. It is not a real iPad: real
 *    device quirks (the toolbar's moving viewport, the software keyboard)
 *    are not covered;
 *  - every room TV output (pages/commander/displays/* except the staff
 *    Displays hub, the tournament clock and seating screens) at 1920x1080 in
 *    Chromium, the engine of the Android and Fire TV sticks rooms use.
 *
 * A staff page passes when:
 *  - the document does not scroll sideways (scrollWidth <= viewport);
 *  - its masthead is inside the viewport with the whole scene drawn and
 *    inside the bezel (or the page shows its PIN/admin gate instead);
 *  - every control on the first screen is inside the viewport, is not cut
 *    off by a clipping parent, and is the topmost thing at its own centre
 *    (nothing overlaps it). Controls inside a sideways-scrolling strip are
 *    exempt from the viewport rule: the strip scrolls on purpose.
 * A TV output passes when it does not scroll either way, its screen covers
 * the whole 1920x1080 and it shows no navigation: no menu, no masthead, no
 * staff controls in its header.
 */
import { test, expect, type Page } from '@playwright/test';
import { fakeRoom, settle, staffRoutes, expectCobaltLanding, expectCashierStation, TOURNAMENT_ID, VENUE_ID } from './staffDeviceFixtures';

test.use({ serviceWorkers: 'block', video: 'off' });

const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ROUTE_GROUPS = 4;
const TABLETS = [
  { name: 'iPad portrait', viewport: { width: 768, height: 1024 } },
  { name: 'iPad landscape', viewport: { width: 1024, height: 768 } },
];

// Re-run a few routes by hand: DEVICE_ROUTES='floor-calls|displays'.
const ONLY = process.env.DEVICE_ROUTES ? new RegExp(process.env.DEVICE_ROUTES) : null;

// WebKit reports a request the next navigation cancelled as an uncaught
// "... due to access control checks" error. That is the test moving on, not
// the page failing.
const ABORTED_ON_NAVIGATION = /due to access control checks\.?$/;

type Problem = { kind: string; name: string; box: string; detail?: string };

/** Runs in the page. Returns everything that does not fit. */
async function layoutProblems(page: Page): Promise<{ overflow: number; masthead: Record<string, unknown> | null; gate: boolean; problems: Problem[] }> {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const overflow = document.documentElement.scrollWidth - vw;
    const header = document.querySelector('.cmd-sd-header') as HTMLElement | null;
    let masthead: Record<string, unknown> | null = null;
    if (header) {
      const hr = header.getBoundingClientRect();
      const scene = header.querySelector('.cmd-sd-header__scene') as HTMLImageElement | null;
      const sr = scene?.getBoundingClientRect();
      const ss = scene ? getComputedStyle(scene) : null;
      masthead = {
        inViewport: hr.left >= -0.5 && hr.right <= vw + 0.5,
        sceneDrawn: !!scene && scene.complete && scene.naturalWidth > 0 && !!sr && sr.width > 8 && sr.height > 8
          && ss!.display !== 'none' && ss!.visibility !== 'hidden' && Number(ss!.opacity) > 0,
        sceneInsideBezel: !!sr && sr.left >= hr.left - 0.5 && sr.right <= hr.right + 0.5 && sr.top >= hr.top - 0.5 && sr.bottom <= hr.bottom + 0.5,
        fit: ss?.objectFit,
        headerScrolls: header.scrollWidth > header.clientWidth + 1,
      };
    }
    const gate = !!document.querySelector('.cmd-pin-gate-overlay, main[data-admin-pin-gate]');
    const SEL = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], summary';
    const visible = (el: Element) => {
      // Closed <details> content keeps layout boxes in current engines.
      if (el.closest('details:not([open])') && !el.matches('summary')) return false;
      const check = (el as HTMLElement & { checkVisibility?: (o: object) => boolean }).checkVisibility;
      if (check && !check.call(el, { contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })) return false;
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const name = (el: Element) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('title')
      || el.getAttribute('placeholder') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 48);
    const box = (r: DOMRect) => `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
    const problems: Problem[] = [];
    for (const el of Array.from(document.querySelectorAll(SEL))) {
      if (el.parentElement?.closest(SEL)) continue; // a control inside a control is judged by its outer one
      if (el.closest('[aria-hidden="true"], [inert], .sr-only, [data-device-check-skip]')) continue;
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.top >= vh || r.bottom <= 0) continue; // only the first screen
      let inStrip = false;
      let clippedBy: Element | null = null;
      for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1) { inStrip = true; break; }
        if (!clippedBy && (s.overflowX !== 'visible' || s.overflowY !== 'visible')) {
          const pr = p.getBoundingClientRect();
          if (r.left < pr.left - 1 || r.right > pr.right + 1 || (s.overflowY !== 'visible' && !/(auto|scroll)/.test(s.overflowY) && (r.top < pr.top - 1 || r.bottom > pr.bottom + 1))) clippedBy = p;
        }
      }
      if (inStrip) continue;
      if (r.left < -1 || r.right > vw + 1) { problems.push({ kind: 'outside the viewport', name: name(el), box: box(r) }); continue; }
      if (clippedBy) { problems.push({ kind: 'cut off by a clipping parent', name: name(el), box: box(r), detail: (clippedBy as HTMLElement).className?.toString().slice(0, 60) || clippedBy.tagName }); continue; }
      const cx = (Math.max(r.left, 0) + Math.min(r.right, vw)) / 2;
      const cy = (Math.max(r.top, 0) + Math.min(r.bottom, vh)) / 2;
      const hit = document.elementFromPoint(cx, cy);
      // A fixed or sticky layer (the Quick Jump dock, a sticky toolbar) covers
      // different content as the page scrolls; this check is about the page's
      // own layout, so only an in-flow cover counts.
      const pinned = (n: Element | null) => {
        for (let p = n; p && p !== document.body; p = p.parentElement) {
          if (/^(fixed|sticky)$/.test(getComputedStyle(p).position)) return true;
        }
        return false;
      };
      if (hit && hit !== el && !el.contains(hit) && !hit.contains(el) && !pinned(hit)) {
        const cover = hit.closest(SEL) || hit;
        problems.push({ kind: 'covered by another element', name: name(el), box: box(r), detail: `${cover.tagName.toLowerCase()} "${name(cover)}"` });
      }
    }
    return { overflow, masthead, gate, problems };
  });
}

test.describe('staff pages on a tablet', () => {
  test.beforeEach(({}, info) => {
    test.skip(!['chromium', 'webkit'].includes(info.project.name), 'tablet sizes run in the chromium and webkit projects');
  });
  test.describe.configure({ retries: 0 });

  test('the registry still lists the staff routes', async () => {
    expect((await staffRoutes()).length).toBeGreaterThan(70);
  });

  for (const tablet of TABLETS) {
    test.describe(tablet.name, () => {
      test.use({ viewport: tablet.viewport, hasTouch: true, userAgent: IPAD_UA, deviceScaleFactor: 2 });

      // Four groups per size, so CI shards can share the routes.
      for (let group = 0; group < ROUTE_GROUPS; group += 1) {
        test(`staff routes fit ${tablet.viewport.width}x${tablet.viewport.height} (group ${group + 1}/${ROUTE_GROUPS})`, async ({ page, context, baseURL }, info) => {
          test.setTimeout(6 * 60_000);
          await fakeRoom(context, baseURL);
          const errors: string[] = [];
          page.on('pageerror', (e) => { if (!ABORTED_ON_NAVIGATION.test(e.message)) errors.push(e.message); });
          const routes = (await staffRoutes()).filter((_, i) => i % ROUTE_GROUPS === group);
          for (const { route, gated } of routes) {
            if (ONLY && !ONLY.test(route)) continue;
            await test.step(route, async () => {
              errors.length = 0;
              await page.goto(route, { waitUntil: 'domcontentloaded' });
              await settle(page);
              const report = await layoutProblems(page);
              const where = `${route} at ${tablet.viewport.width}x${tablet.viewport.height} (${info.project.name})`;
              expect.soft(report.overflow, `${where}: the page scrolls sideways by ${report.overflow}px`).toBeLessThanOrEqual(0);
              if (route === '/commander/dashboard') {
                await expectCobaltLanding(page);
              } else if (route === '/commander/cashier' && !report.gate) {
                await expectCashierStation(page);
              } else if (report.masthead) {
                expect.soft(report.masthead, `${where}: masthead and its whole scene are on screen`).toMatchObject({
                  inViewport: true, sceneDrawn: true, sceneInsideBezel: true, fit: 'cover', headerScrolls: false,
                });
              } else {
                expect.soft(report.gate || gated, `${where}: neither a masthead nor a PIN/admin gate`).toBe(true);
              }
              expect.soft(report.problems, `${where}: controls not clipped or overlapped`).toEqual([]);
              expect.soft(errors, `${where}: uncaught page errors`).toEqual([]);
              if (report.problems.length || report.overflow > 0) {
                await page.screenshot({ path: info.outputPath(`${route.replace(/\W+/g, '_')}-${tablet.viewport.width}.png`) });
              }
            });
          }
        });
      }
    });
  }
});

/** Room TV outputs: what a room TV loads, without ?preview=1. */
const TV_OUTPUTS = [
  `/commander/displays/waitlist?venue_id=${VENUE_ID}`,
  `/commander/displays/tables?venue_id=${VENUE_ID}`,
  `/commander/displays/combined?venue_id=${VENUE_ID}`,
  `/commander/displays/dealers?venue_id=${VENUE_ID}`,
  `/commander/displays/leaderboard?venue_id=${VENUE_ID}`,
  `/commander/displays/promotions?venue_id=${VENUE_ID}`,
  `/commander/displays/announcements?venue_id=${VENUE_ID}&tv=1`,
  `/commander/displays/cashier-customer?venue_id=${VENUE_ID}`,
  `/commander/displays/embed?venue_id=${VENUE_ID}`,
  `/commander/tournaments/${TOURNAMENT_ID}/clock-display`,
  `/commander/tournaments/${TOURNAMENT_ID}/seating-display`,
];

test.describe('room TV outputs at 1920x1080', () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'chromium', 'TV sticks run Chromium');
  });
  test.use({ viewport: { width: 1920, height: 1080 } });

  for (const path of TV_OUTPUTS) {
    test(`${path.split('?')[0]} fills the screen with no navigation`, async ({ page, context, baseURL }) => {
      await fakeRoom(context, baseURL);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('load');
      await page.waitForTimeout(1500);
      const tv = await page.evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        // The largest painted box: the screen itself.
        let screen = { w: 0, h: 0 };
        for (const el of Array.from(document.body.querySelectorAll('*'))) {
          const r = el.getBoundingClientRect();
          const w = Math.min(r.right, vw) - Math.max(r.left, 0);
          const h = Math.min(r.bottom, vh) - Math.max(r.top, 0);
          if (w > 0 && h > 0 && w * h > screen.w * screen.h) screen = { w, h };
        }
        const shown = (sel: string) => Array.from(document.querySelectorAll(sel)).filter((el) => {
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none';
        });
        const globalHeaders = shown('[data-artwork="approved-global-header"], [data-public-commander-header]').length;
        const headerControls = shown('[data-artwork="approved-global-header"] button, [data-artwork="approved-global-header"] a[href], [data-artwork="approved-global-header"] summary')
          .map((el) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.tagName).trim().slice(0, 40));
        return {
          scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          scrollY: document.documentElement.scrollHeight - document.documentElement.clientHeight,
          screen,
          globalHeaders,
          headerControls,
          menu: shown('.cmd-menu-panel, .standalone-approved-menu, [aria-label="Open Menu"]').length,
          masthead: shown('.cmd-sd-header, [data-page-image-header]').length,
          bottomCovered: !['HTML', 'BODY'].includes(document.elementFromPoint(vw / 2, vh - 2)?.tagName || 'HTML'),
        };
      });
      expect.soft(tv.scrollX, `${path}: scrolls sideways`).toBeLessThanOrEqual(0);
      expect.soft(tv.scrollY, `${path}: scrolls down (the room cannot scroll a TV)`).toBeLessThanOrEqual(0);
      expect.soft(tv.screen.w, `${path}: screen width`).toBeGreaterThanOrEqual(1920 - 2);
      expect.soft(tv.screen.h, `${path}: screen height`).toBeGreaterThanOrEqual(1080 - 72);
      expect.soft(tv.bottomCovered, `${path}: the screen reaches the bottom edge`).toBe(true);
      expect.soft(tv.globalHeaders, `${path}: no global header on TV displays`).toBe(0);
      expect.soft(tv.headerControls, `${path}: no navigation controls in the TV header`).toEqual([]);
      expect.soft(tv.menu, `${path}: no menu`).toBe(0);
      expect.soft(tv.masthead, `${path}: no staff masthead`).toBe(0);
      expect.soft(errors, `${path}: uncaught page errors`).toEqual([]);
    });
  }
});

test('narrow phone keeps room actions, player service and the lobby board reachable', async ({ context, page, baseURL }) => {
  test.setTimeout(90_000);
  await fakeRoom(context, baseURL);
  await page.setViewportSize({ width: 320, height: 740 });
  for (const path of ['membership-plans', 'tournament-leaderboards', 'print-station', `td/${TOURNAMENT_ID}/chips`, `td/${TOURNAMENT_ID}/clock`]) {
    await page.goto('/commander/' + path);
    await settle(page);
    const brand = page.getByRole('link', { name: 'Club Commander Dashboard' });
    await expect(brand).toBeVisible();
    expect(await brand.evaluate(e => e.scrollWidth <= e.clientWidth + 1), path).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(320);
    const actions = page.locator('[data-page-bar] button:visible, [data-page-bar] a:visible');
    await expect(actions.first()).toBeVisible();
    expect(await actions.evaluateAll(els => els.every(el => {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.height >= 44;
    })), path).toBe(true);
  }
  await page.goto('/commander/player/1');
  const runner = page.getByRole('button', { name: 'Chip Runner', exact: true }).first();
  await expect(runner).toBeInViewport();
  await runner.click();
  const order = page.getByRole('dialog', { name: 'Table-Side Service And Runner Order' });
  await expect(order).toBeVisible();
  await order.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(order).toHaveCount(0);
  await page.goto('/commander/tablet/1');
  const dealer = page.locator('.tt-felt-area .ca-seat--dealer');
  await expect(dealer).toBeVisible();
  // Scrolling the dealer alone can programmatically move a clipped felt.
  // The entire rail must be usable before the user interacts with it.
  await expect(page.locator('.tt-felt-area .tt-landscape')).toHaveCSS('overflow', 'visible');
  await page.locator('.tt-felt-area').scrollIntoViewIfNeeded();
  await expect.poll(() => dealer.evaluate(el => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return el.scrollWidth <= el.clientWidth + 1 && el.contains(hit);
  })).toBe(true);
  await page.goto('/commander/lobby?preview=1&venue=' + VENUE_ID);
  const board = page.getByRole('region', { name: 'Lobby Board' });
  await expect(board).toBeVisible();
  expect((await board.boundingBox())!.width).toBeGreaterThanOrEqual(280);
});

test('narrow dealer view separates seats from each other and the scan control', async ({ context, page, baseURL }) => {
  await fakeRoom(context, baseURL);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/commander/dealer/1');
  const seats = page.locator('.tt-dealer-board [data-seat]');
  await expect(seats.first()).toBeVisible();
  expect(await seats.count()).toBeGreaterThan(1);
  const tiles = page.locator('.tt-dealer-seat, .tt-dealer-center, .tt-dealer-person');
  await expect.poll(() => tiles.evaluateAll(els => {
    const boxes = els.map(el => el.getBoundingClientRect());
    return boxes.every((r, i) => r.left >= 0 && r.right <= innerWidth && boxes.slice(i+1).every(
      b => b.left >= r.right || b.right <= r.left || b.top >= r.bottom || b.bottom <= r.top
    ));
  })).toBe(true);
});

test('player headers stay between the public masthead and first panel', async ({ context, page, baseURL }) => {
  await fakeRoom(context, baseURL);
  await page.setViewportSize({ width: 320, height: 720 });
  for (const path of ['verify-receipt', 'my-promos']) {
    await page.goto('/commander/' + path);
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('[data-public-commander-header]')).toBeVisible();
    await expect.poll(() => page.evaluate(() => {
      const masthead = document.querySelector('[data-public-commander-header]')!.getBoundingClientRect();
      const bar = document.querySelector('header.sticky')!.getBoundingClientRect();
      const main = document.querySelector('main')!.getBoundingClientRect();
      return masthead.bottom <= bar.top + 1 && bar.bottom <= main.top + 1;
    }), { message: path }).toBe(true);
  }
});

test('phone inputs leave room for the full prompt in both receipt modes and dense tools', async ({ context, page, baseURL }) => {
  await fakeRoom(context, baseURL);
  await page.setViewportSize({ width: 320, height: 740 });
  for (const [route, selector] of [
    ['verify-receipt', '#receipt-token-input'],
    ['docs/staff-guide', 'input.cmd-input'],
    [`td/${TOURNAMENT_ID}/payouts`, 'input[aria-label="Payout Tender Reference 1"]'],
    ['members', 'input[placeholder^="Search By Name"]'],
    [`td/${TOURNAMENT_ID}/register`, 'input[placeholder^="Scan Member Card"]'],
  ]) {
    await page.goto('/commander/' + route);
    const field = page.locator(selector);
    await expect(field).toBeVisible();
    const expectPromptToFit = async () => {
      // An input can fit on screen while its placeholder is cut off internally.
      await expect(field).toHaveAttribute('placeholder', /\S/);
      const space = await field.evaluate(async (el: HTMLInputElement) => {
        await document.fonts.ready;
        const style = getComputedStyle(el);
        const hint = getComputedStyle(el, '::placeholder');
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.font = hint.fontWeight + ' ' + hint.fontSize + ' ' + hint.fontFamily;
        return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
          - ctx.measureText(el.placeholder).width;
      });
      expect.soft(space, route).toBeGreaterThanOrEqual(0);
    };
    await expectPromptToFit();
    if (route === 'verify-receipt') {
      await page.getByRole('button', { name: 'Card Time Receipt ID', exact: true }).click();
      await expect(field).toHaveAccessibleName(/Card Time Receipt ID/);
      await expectPromptToFit();
    }
  }
});

test('registration steps stay aligned with space between their labels on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/commander/register');
  const steps = page.getByRole('list', { name: 'Registration Progress' }).getByRole('listitem');
  await expect(steps.first()).toHaveAttribute('aria-current', 'step');
  expect(await steps.evaluateAll(async items => {
    await document.fonts.ready;
    const labels = items.map(item => item.querySelector('span')!.getBoundingClientRect());
    return labels.length >= 3 && labels.every((label, i) =>
      label.left >= 0 && label.right <= innerWidth && label.top === labels[0].top &&
      (i === 0 || label.left - labels[i - 1].right >= 6)
    );
  })).toBe(true);
});

test('P6-23: 320px public, self-service kiosk, and wall TV surfaces have zero horizontal overflow and accessible landmarks/headings', async ({ context, page, baseURL }) => {
  test.setTimeout(90_000);
  await fakeRoom(context, baseURL);
  await page.route('**/api/commander/displays/pair**', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { announced: true } }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { paired: false } }) });
  });

  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!ABORTED_ON_NAVIGATION.test(e.message)) errors.push(e.message); });

  await page.setViewportSize({ width: 320, height: 740 });

  const surfaces = [
    { label: 'public receipt verifier', url: '/commander/verify-receipt' },
    { label: 'public player promos', url: '/commander/my-promos' },
    { label: 'public club registration', url: '/commander/register' },
    { label: 'public lobby display preview', url: `/commander/lobby?preview=1&venue=${VENUE_ID}` },
    { label: 'self-service player kiosk', url: '/commander/kiosk' },
    { label: 'wall TV quick pairing screen', url: '/tv?reset=1&orientation=portrait' },
  ];

  for (const surface of surfaces) {
    await test.step(surface.label, async () => {
      errors.length = 0;
      await page.goto(surface.url, { waitUntil: 'domcontentloaded' });
      await page.locator('main, [role="main"], [role="region"], h1, h2').first().waitFor({ state: 'visible', timeout: 15_000 });
      await page.evaluate(async () => { await document.fonts?.ready; });
      await page.waitForTimeout(250);

      const metrics = await page.evaluate(() => {
        const vw = window.innerWidth;
        const docScrollWidth = document.documentElement.scrollWidth;
        const isVisible = (el: Element) => {
          const s = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0 && r.width > 0 && r.height > 0;
        };
        const landmarks = Array.from(document.querySelectorAll('main, [role="main"], [role="region"]')).filter(isVisible);
        const headings = Array.from(document.querySelectorAll('h1, h2, [role="heading"]'))
          .filter(isVisible)
          .map((el) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.textContent || '').trim())
          .filter(Boolean);
        return {
          vw,
          docScrollWidth,
          landmarkCount: landmarks.length,
          headings,
        };
      });

      expect.soft(metrics.docScrollWidth, `${surface.url} horizontal overflow at 320px`).toBeLessThanOrEqual(metrics.vw);
      expect.soft(metrics.landmarkCount, `${surface.url} visible main/region landmark count`).toBeGreaterThan(0);
      expect.soft(metrics.headings.length, `${surface.url} visible accessible heading count`).toBeGreaterThan(0);
      expect.soft(errors, `${surface.url} uncaught page errors`).toEqual([]);
    });
  }
});
