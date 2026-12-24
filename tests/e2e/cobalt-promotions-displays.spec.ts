import { test, expect, type Locator } from '@playwright/test';
import { installTvRoom, screenUrl } from './tvFixtures';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120_000 });

const STAFF_ROUTES = [
  ['TV Displays', '/commander/displays?advanced=1'],
  ['Comps', '/commander/comps'],
  ['Leaderboard Builder', '/commander/leaderboard-builder'],
  ['Streaming', '/commander/streaming'],
  ['Notifications', '/commander/notifications'],
  ['Promotions', '/commander/promotions'],
  ['High Hands', '/commander/high-hands'],
] as const;

const PREVIEW_ROUTES = [
  ['Announcements Display', '/commander/displays/announcements?manage=1', '/commander/notifications'],
  ['Promotions Display', '/commander/displays/promotions?preview=1', '/commander/promotions'],
  ['Leaderboard Display', '/commander/displays/leaderboard?preview=1', '/commander/leaderboard-builder'],
  ['Combined Display', '/commander/displays/combined?preview=1', '/commander/displays#display-combined'],
  ['Dealer Rotation Display', '/commander/displays/dealers?preview=1', '/commander/dealer-rotation'],
] as const;

async function expectReadableWithinViewport(locator: Locator, width: number) {
  await expect(locator).toBeVisible();
  await expect.poll(() => locator.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return {
      left: bounds.left,
      right: bounds.right,
      width: bounds.width,
      clipped: element.scrollWidth > element.clientWidth + 1,
    };
  })).toMatchObject({ clipped: false });
  const bounds = await locator.boundingBox();
  expect(bounds!.width).toBeGreaterThan(1);
  expect(bounds!.x).toBeGreaterThanOrEqual(-1);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
}

test('portrait Promotions preview keeps branding and each promotion readable', async ({ page, context, baseURL }, testInfo) => {
  await installTvRoom(context, baseURL);
  await page.goto(screenUrl('/commander/displays/promotions?preview=1'));
  const tools = page.locator('[data-cobalt-display-preview="Promotions Display"]');
  await expect(tools).toBeVisible({ timeout: 45_000 });
  for (const width of [320, 390, 640]) {
    await page.setViewportSize({ width, height: 1000 });
    await expectReadableWithinViewport(page.getByRole('heading', { level: 1 }), width);
    await expectReadableWithinViewport(page.getByText('PROMOTIONS & HIGH HANDS', { exact: true }), width);
    await page.getByRole('button', { name: 'Slide 1', exact: true }).click();
    const hand = page.getByRole('heading', { name: 'Quad Nines', exact: true });
    await hand.scrollIntoViewIfNeeded();
    await expectReadableWithinViewport(hand, width);
    await page.getByRole('button', { name: 'Slide 3', exact: true }).click();
    const promotion = page.getByRole('heading', { name: 'High Hand Every 30 Minutes', exact: true });
    await promotion.scrollIntoViewIfNeeded();
    await expectReadableWithinViewport(promotion, width);
    await expectReadableWithinViewport(page.getByText('Best Hand Each Half Hour Wins. Both Hole Cards Must Play.', { exact: true }), width);
    const footer = page.getByRole('contentinfo', { name: 'Promotions Display Footer' });
    await footer.scrollIntoViewIfNeeded();
    await expectReadableWithinViewport(footer, width);
    await tools.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`promotions-portrait-${width}.png`) });
  }
});

test('portrait Leaderboard preview keeps rankings and prizes separately readable', async ({ page, context, baseURL }, testInfo) => {
  await installTvRoom(context, baseURL);
  await page.goto(screenUrl('/commander/displays/leaderboard?preview=1'));
  const tools = page.locator('[data-cobalt-display-preview="Leaderboard Display"]');
  await expect(tools).toBeVisible({ timeout: 45_000 });
  for (const width of [320, 390, 640]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.getByRole('button', { name: 'December Points Race', exact: true }).click();
    await expectReadableWithinViewport(page.getByRole('heading', { name: 'December Points Race', exact: true }), width);
    const firstRow = page.locator('.lb-row[data-rank="1"]');
    await firstRow.scrollIntoViewIfNeeded();
    await expectReadableWithinViewport(firstRow.getByText('Riley North', { exact: true }), width);
    await expectReadableWithinViewport(firstRow.getByText('1,840', { exact: true }), width);
    const ladder = page.locator('.cmd-tv-side-rail');
    const lastRow = page.locator('.lb-row').last();
    await ladder.scrollIntoViewIfNeeded();
    await expectReadableWithinViewport(ladder.getByRole('heading', { name: 'Prize Ladder', exact: true }), width);
    const rowBounds = await lastRow.boundingBox();
    const ladderBounds = await ladder.boundingBox();
    expect(ladderBounds!.y).toBeGreaterThanOrEqual(rowBounds!.y + rowBounds!.height);
    await expectReadableWithinViewport(ladder, width);
    await page.screenshot({ path: testInfo.outputPath(`leaderboard-prizes-portrait-${width}.png`) });
    await tools.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`leaderboard-portrait-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('.cmd-tv-split-row')).toHaveCSS('flex-direction', 'row');
  await expect(tools).toBeVisible();
});

for (const [name, route] of STAFF_ROUTES) {
  test(`${name} keeps its workflow and all twelve tools at desktop and phone widths`, async ({ page, context, baseURL }, testInfo) => {
    await installTvRoom(context, baseURL);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(route);
    const workspace = page.locator('[data-cobalt-workspace="displays"]');
    await expect(workspace).toBeVisible({ timeout: 45_000 });
    await expect(workspace.locator('[data-cobalt-metrics]').first()).toBeVisible({ timeout: 30_000 });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      const tools = workspace.getByRole('button', { name: 'Tools', exact: true });
      await tools.click();
      const palette = workspace.locator('[data-cobalt-tool-palette]');
      await expect(palette).toBeVisible();
      await expect(palette.locator('[data-cobalt-tool-link]')).toHaveCount(12);
      const search = palette.getByRole('searchbox');
      await search.fill('dealer');
      await expect(palette.getByRole('link', { name: /Dealer Rotation/ })).toHaveAttribute('href', '/commander/displays/dealers?preview=1');
      await expect(palette.locator('[data-cobalt-tool-link]')).toHaveCount(1);
      await search.fill('');
      await palette.getByRole('button', { name: 'Close Workspace Tools' }).click();
      await expect(palette).toBeHidden();
      const bounds = await workspace.boundingBox();
      expect(bounds?.x).toBeGreaterThanOrEqual(-1);
      expect((bounds?.x || 0) + (bounds?.width || 0)).toBeLessThanOrEqual(width + 1);
      await page.screenshot({ path: testInfo.outputPath(`${name.toLowerCase().replaceAll(' ', '-')}-${width}.png`), fullPage: false });
    }
    expect(errors).toEqual([]);
  });
}

for (const [name, route, editor] of PREVIEW_ROUTES) {
  test(`${name} has staff tools in preview and clean public TV output`, async ({ page, context, baseURL }, testInfo) => {
    await installTvRoom(context, baseURL);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(screenUrl(route));
    const tools = page.locator(`[data-cobalt-display-preview="${name}"]`);
    await expect(tools).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('[data-cobalt-workspace]')).toHaveCount(0);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await tools.locator('summary').click();
      const menu = tools.getByRole('navigation');
      await expect(menu).toBeVisible();
      await expect(menu.locator(`a[href="${editor}"]`)).toBeVisible();
      const bounds = await menu.boundingBox();
      expect(bounds?.x).toBeGreaterThanOrEqual(-1);
      expect((bounds?.x || 0) + (bounds?.width || 0)).toBeLessThanOrEqual(width + 1);
      await page.screenshot({ path: testInfo.outputPath(`${name.toLowerCase().replaceAll(' ', '-')}-${width}.png`), fullPage: false });
      await tools.locator('summary').click();
    }

    await page.goto(screenUrl(route.split('?')[0]));
    await expect(page.locator('[data-tv-stage-canvas]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-cobalt-display-preview]')).toHaveCount(0);
    await expect(page.locator('[data-cobalt-workspace]')).toHaveCount(0);
    if (name === 'Leaderboard Display') {
      await expect(page.locator('.cmd-tv-split-row')).toHaveCSS('flex-direction', 'row');
    }
    expect(errors).toEqual([]);
  });
}

test('promotion and notification action decks still select their real workflows', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);
  await page.goto('/commander/promotions');
  const promotions = page.getByRole('navigation', { name: 'Promotion Workflows' });
  await expect(promotions).toBeVisible({ timeout: 45_000 });
  await expect(promotions.getByRole('button')).toHaveCount(8);
  await promotions.getByRole('button', { name: 'High Hands', exact: true }).click();
  await expect(promotions.getByRole('button', { name: 'High Hands', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Record High Hand', exact: true })).toBeVisible();
  await promotions.getByRole('button', { name: 'Promotions', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New Promo', exact: true })).toBeVisible();

  await page.goto('/commander/notifications');
  const notifications = page.getByRole('navigation', { name: 'Notification Workflows' });
  await notifications.getByRole('button', { name: 'TV Announcements', exact: true }).click();
  await expect(notifications.getByRole('button', { name: 'TV Announcements', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'New Announcement', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Search TV Announcements' })).toBeVisible();
});

test('embedded wall previews contain no staff display tools', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);
  await page.goto('/commander/displays?advanced=1');
  for (const screen of ['promotions', 'leaderboard']) {
    const url = screenUrl(`/commander/displays/${screen}?preview=1`);
    await page.evaluate((src) => {
      document.getElementById('cobalt-embedded-preview')?.remove();
      const iframe = document.createElement('iframe');
      iframe.id = 'cobalt-embedded-preview';
      iframe.width = '390';
      iframe.height = '1000';
      iframe.src = src;
      document.body.appendChild(iframe);
    }, url);
    const frame = page.frameLocator('#cobalt-embedded-preview');
    await expect(frame.locator('[data-tv-stage-canvas]')).toBeVisible({ timeout: 45_000 });
    await expect(frame.locator('[data-cobalt-display-preview]')).toHaveCount(0);
    await expect(frame.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
    if (screen === 'leaderboard') {
      await expect(frame.locator('.cmd-tv-split-row')).toHaveCSS('flex-direction', 'row');
    }
  }
});

test('an empty promotions venue keeps its summary and creation workflow available', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);
  await page.route('**/api/commander/promotions?**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('resource')) return route.fallback();
    return route.fulfill({ json: { success: true, data: { promotions: [] }, promotions: [] } });
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/commander/promotions');
  const metrics = page.locator('[data-cobalt-metrics]');
  await expect(metrics).toBeVisible({ timeout: 45_000 });
  for (const index of [0, 1, 3]) await expect(metrics.locator('dd').nth(index)).toHaveText('0');
  await expect(page.getByText('No Promotions Yet', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New Promo', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the Announcements manager never lies over the board and posts a timed announcement', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);
  const sent: Array<{ method: string; body: Record<string, unknown> }> = [];
  await page.route('**/api/commander/announcements', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') return route.fallback();
    sent.push({ method: request.method(), body: request.postDataJSON() });
    return route.fulfill({ json: { success: true, data: {} } });
  });
  await page.goto(screenUrl('/commander/displays/announcements?manage=1'));
  const panel = page.locator('.mgmt-panel');
  await expect(panel).toBeVisible({ timeout: 45_000 });
  const area = page.locator('.announcements-area');
  // 606 is the width the overlap was reported at.
  for (const width of [320, 390, 606, 700, 860, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect.poll(async () => {
      const panelBox = (await panel.boundingBox())!;
      if (panelBox.x < -1 || panelBox.x + panelBox.width > width + 1) return 'panel outside the screen';
      const areaBox = await area.boundingBox();
      if (areaBox && areaBox.x + areaBox.width > panelBox.x + 1) return 'panel over the board';
      return 'clear';
    }, { message: `width ${width}` }).toBe('clear');
  }
  await page.getByRole('button', { name: 'New Announcement', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'New Announcement' });
  await sheet.getByLabel('Message').fill('Seats Open On The 2/5 PLO.');
  await sheet.getByRole('button', { name: '30 Min', exact: true }).click();
  const before = Date.now();
  await sheet.getByRole('button', { name: 'Put It On The Screens' }).click();
  await expect(sheet).toBeHidden();
  expect(sent[0].method).toBe('POST');
  expect(sent[0].body.starts_at).toBeNull();
  const minutes = (new Date(String(sent[0].body.expires_at)).getTime() - before) / 60000;
  expect(minutes).toBeGreaterThan(29);
  expect(minutes).toBeLessThan(31);
  await panel.getByRole('button', { name: 'End Now' }).first().click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1].method).toBe('PATCH');
  expect(new Date(String(sent[1].body.expires_at)).getTime()).toBeLessThanOrEqual(Date.now());
});
