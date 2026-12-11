import { test, expect, type BrowserContext, type Locator } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

async function directoryFixture(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error('Members tests require a local application');
  const rows = Array.from({ length: 50 }, (_, index) => ({
    id: String(index + 1), first_name: 'Alexandria', last_name: 'MontgomeryWorthington' + index,
    membership_status: 'active', membership_tier: 'yearly', member_number: 'QA-' + index,
    time_balance_minutes: 326041, comp_balance: 1234567.89,
  }));
  const queries: string[] = [];
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'local-member-fixture', venue_id: 990001, role: 'owner', display_name: 'Fixture',
      venue_name: 'Fixture Room', auth_type: 'pin', pin_verified: true, sig: 'invalid-local-only',
      session_ts: now, expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Fixture Room', timezone: 'America/Chicago' }));
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      let data: unknown = {};
      if (path === '/members') {
        queries.push(url.search);
        data = { members: rows, total: 100 };
      } else if (path.startsWith('/members/')) {
        data = { member: rows.find(row => path === '/members/' + row.id) };
      }
      return route.fulfill({ headers, json: { success: true, data } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return queries;
}

// A sticky toolbar can make Playwright scroll a control further before the
// actual tap. Compare the returned list with the position at that tap.
async function clickAndReadScroll(target: Locator) {
  const [offset] = await Promise.all([
    target.evaluate(el => new Promise<number>(resolve =>
      el.addEventListener('click', () => resolve(window.scrollY), { capture: true, once: true }))),
    target.click(),
  ]);
  return offset;
}

for (const width of [320, 390, 1440]) {
  test('Members preserves search, selected filters, page and scroll at ' + width + 'px', async ({ page, context, baseURL }) => {
    const queries = await directoryFixture(context, baseURL);
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/commander/members');
    const search = page.getByPlaceholder(/^Search By Name/i);
    if (width === 320) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await search.fill('Alexandria');
    const active = page.getByRole('button', { name: 'Active', exact: true });
    await active.click();
    await expect(active).toHaveAttribute('aria-pressed', 'true');
    await expect(active.locator('svg')).toBeVisible();
    await expect.poll(() => new URLSearchParams(queries.at(-1)).get('search')).toBe('Alexandria');
    await page.getByLabel('Filter Test Data').selectOption('hide');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.poll(() => new URLSearchParams(queries.at(-1)).get('page')).toBe('2');
    const profile = width < 768
      ? page.getByRole('button', { name: 'Full Profile For Alexandria MontgomeryWorthington12', exact: true })
      : page.getByRole('row').filter({ hasText: 'MontgomeryWorthington12' }).getByRole('button', { name: 'Full Profile' });
    await profile.scrollIntoViewIfNeeded();
    if (width < 768) {
      const identity = profile.locator('..');
      await expect(identity.getByText('Active', { exact: true })).toBeVisible();
      expect(await identity.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await identity.locator('..').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await identity.locator('button').first().evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    const offset = await page.evaluate(() => window.scrollY);
    expect(offset).toBeGreaterThan(100);
    await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
    const drawer = page.locator('.cmd-menu-panel');
    await expect(drawer.getByRole('button', { name: 'Members', exact: true })).toBeVisible();
    await drawer.locator('.cmd-menu-close').click();
    await expect(drawer).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(offset, -1);
    if (width < 768) {
      const detailButton = profile.locator('..').getByRole('button').first();
      await detailButton.scrollIntoViewIfNeeded();
      const detailOffset = await clickAndReadScroll(detailButton);
      const details = page.getByRole('heading', { name: 'Member Profile', exact: true });
      await expect(details).toBeVisible();
      await details.locator('..').getByRole('button').last().click();
      await expect(details).toHaveCount(0);
      expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(detailOffset, -1);
    }
    await profile.scrollIntoViewIfNeeded();
    const profileOffset = await clickAndReadScroll(profile);
    await expect(page).toHaveURL(/\/commander\/members\/13$/);
    if (width === 320) {
      await page.goBack();
    } else {
      const header = page.locator('[data-cobalt-global-header]');
      if (width < 768) await header.locator('summary[aria-label="Account Tools"]').click();
      await header.getByRole('button', { name: 'Go Back', exact: true }).click();
    }
    await expect(search).toHaveValue('Alexandria');
    await expect(active).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('Filter Test Data')).toHaveValue('hide');
    await expect(page.getByText('Page 2 Of 2', { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(profileOffset, -1);
  });
}
