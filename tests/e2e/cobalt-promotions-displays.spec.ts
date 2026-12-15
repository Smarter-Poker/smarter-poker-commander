import { test, expect } from '@playwright/test';
import { installTvRoom, screenUrl } from './tvFixtures';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120_000 });

const STAFF_ROUTES = [
  ['TV Displays', '/commander/displays'],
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
  await page.goto('/commander/displays');
  const url = screenUrl('/commander/displays/promotions?preview=1');
  await page.evaluate((src) => {
    const iframe = document.createElement('iframe');
    iframe.id = 'cobalt-embedded-preview';
    iframe.src = src;
    document.body.appendChild(iframe);
  }, url);
  const frame = page.frameLocator('#cobalt-embedded-preview');
  await expect(frame.locator('[data-tv-stage-canvas]')).toBeVisible({ timeout: 45_000 });
  await expect(frame.locator('[data-cobalt-display-preview]')).toHaveCount(0);
  await expect(frame.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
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
