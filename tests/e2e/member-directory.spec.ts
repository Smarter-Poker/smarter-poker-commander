import { test, expect, type BrowserContext, type Locator } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

async function directoryFixture(context: BrowserContext, baseURL: string | undefined, role = 'owner') {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error('Members tests require a local application');
  const rows = Array.from({ length: 50 }, (_, index) => ({
    id: String(index + 1), first_name: 'Alexandria', last_name: 'MontgomeryWorthington' + index,
    membership_status: 'active', membership_tier: index === 0 ? 'standard' : 'yearly',
    membership_expires: index === 0 ? null : '2099-01-01T00:00:00Z', member_number: 'QA-' + index,
    time_balance_minutes: 326041, comp_balance: 1234567.89,
  }));
  const queries: string[] = [];
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript((role) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'local-member-fixture', venue_id: 990001, role, display_name: 'Fixture',
      venue_name: 'Fixture Room', auth_type: 'pin', pin_verified: true, sig: 'invalid-local-only',
      session_ts: now, expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Fixture Room', timezone: 'America/Chicago' }));
  }, role);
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

test('a failed roster read shows Retry, recovers, and respects the staff role', async ({ page, context, baseURL }) => {
  await directoryFixture(context, baseURL, 'cashier');
  let mode = 'offline';
  await page.route('**/api/commander/members?**', route => {
    if (mode === 'offline') return route.abort('internetdisconnected');
    if (mode === 'malformed') return route.fulfill({ json: { success: true, data: {} } });
    return route.fallback();
  });
  await page.goto('/commander/members');
  const retry = page.getByRole('button', { name: 'Try Again' });
  await expect(retry).toBeVisible();
  await expect(page.getByText('No Members Yet')).toHaveCount(0);
  mode = 'malformed';
  await retry.click();
  await expect(page.getByText('Invalid Member Directory Response')).toBeVisible();
  mode = 'ok';
  await retry.click();
  await expect(page.getByText('100 Total Members')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Member', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'More Tools' }).click();
  await expect(page.getByRole('button', { name: 'Import CSV' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Counter Pre-Fill QR' })).toBeVisible();
});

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
    const searched = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/commander/members' && url.searchParams.get('search') === 'Alexandria';
    });
    const noPlan = page.locator(width < 768 ? '[data-member-card="1"]' : '[data-member-row="1"]');
    await expect(noPlan.getByText('No Plan', { exact: true })).toBeVisible();
    await expect(noPlan.getByText('Active', { exact: true })).toHaveCount(0);
    await search.fill('Alexandria');
    await searched;
    const active = page.getByLabel('Member View');
    await expect(active).toBeHidden();
    await expect(page.getByRole('button', { name: 'Import CSV' })).toBeHidden();
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    if (width >= 768) {
      const heading = page.getByRole('columnheader', { name: 'Member', exact: true });
      const sort = heading.getByRole('button');
      await expect(sort).toBeVisible();
      await expect.poll(async () => (await sort.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await sort.click();
      await expect(heading).toHaveAttribute('aria-sort', 'ascending');
      await sort.click();
      await expect(heading).toHaveAttribute('aria-sort', 'descending');
    }
    if (width < 768) {
      await page.getByLabel('Sort Order').selectOption('time:desc');
      await expect.poll(() => new URLSearchParams(queries.at(-1)).get('sort')).toBe('time');
    }
    await active.selectOption('active');
    await expect.poll(() => new URLSearchParams(queries.at(-1)).get('status')).toBe('active');
    expect(new URLSearchParams(queries.at(-1)).get('current_plan')).toBe('true');
    await expect.poll(() => new URLSearchParams(queries.at(-1)).get('search')).toBe('Alexandria');
    await page.getByLabel('Filter Test Data').selectOption('hide');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.poll(() => new URLSearchParams(queries.at(-1)).get('page')).toBe('2');
    const profile = width < 768
      ? page.getByRole('button', { name: 'Full Profile For Alexandria MontgomeryWorthington12', exact: true })
      : page.getByRole('row').filter({ hasText: 'MontgomeryWorthington12' }).getByRole('button', { name: 'Full Profile' });
    await profile.scrollIntoViewIfNeeded();
    if (width < 768) {
      const card = page.locator('[data-member-card="13"]');
      const identity = profile.locator('..');
      await expect(identity.getByText('Active', { exact: true })).toBeVisible();
      expect(await identity.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await identity.locator('> :first-child').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    const offset = await page.evaluate(() => window.scrollY);
    expect(offset).toBeGreaterThan(100);
    await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
    const drawer = page.locator('.cmd-menu-panel');
    await expect(drawer.getByRole('button', { name: 'Members', exact: true })).toBeVisible();
    await drawer.locator('.cmd-menu-close').click();
    await expect(drawer).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(offset, -1);

    // Clicking anywhere inside a player's framed box (not just the Full Profile button)
    // opens that player's data page (/commander/members/[id]) and restores directory state on back.
    if (width < 768) {
      const card = page.locator('[data-member-card="13"]');
      const balanceArea = card.locator('.cmd-member-balances');
      await balanceArea.scrollIntoViewIfNeeded();
      await balanceArea.click();
      await expect(page).toHaveURL(/\/commander\/members\/13$/);
      await page.goBack();
      await expect(search).toHaveValue('Alexandria');
    } else {
      const row = page.locator('tr[data-member-row="13"]');
      // Clicking player name cell opens player data page
      await row.locator('td').first().click();
      await expect(page).toHaveURL(/\/commander\/members\/13$/);
      await page.goBack();
      await expect(search).toHaveValue('Alexandria');
      // Clicking Time Balance pill inside the framed row also opens player data page
      const timeCell = page.locator('tr[data-member-row="13"] td').nth(3);
      await timeCell.scrollIntoViewIfNeeded();
      await timeCell.click();
      await expect(page).toHaveURL(/\/commander\/members\/13$/);
      await page.goBack();
      await expect(search).toHaveValue('Alexandria');
    }
    await profile.scrollIntoViewIfNeeded();
    const profileOffset = await clickAndReadScroll(profile);
    await expect(page).toHaveURL(/\/commander\/members\/13$/);
    if (width === 320) {
      await page.goBack();
    } else {
      const header = page.locator('[data-artwork="approved-global-header"]');
      await header.getByRole('button', { name: 'Go Back', exact: true }).click();
    }
    await expect(search).toHaveValue('Alexandria');
    await expect(active).toHaveValue('active');
    await expect(page.getByLabel('Filter Test Data')).toHaveValue('hide');
    await expect(page.getByText('Page 2 Of 2', { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(profileOffset, -1);
  });
}

test.describe('Member Profile Smarter.Poker Player Account Link/Unlink', () => {
  const MEMBER_ID = '11111111-1111-4111-8111-111111111111';
  const HORSE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const HORSE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  async function memberLinkFixture(context: BrowserContext, baseURL: string | undefined, role = 'manager') {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error('Members tests require a local application');
    const profiles = [
      { id: HORSE_A, username: 'lucky_ace', display_name: 'Lucky Ace', full_name: 'Alice Horse', display_full_name: 'Alice Horse', birth_month_year: 'Feb 1983', avatar_url: null },
      { id: HORSE_B, username: 'taken_pro', display_name: 'Taken Pro', full_name: 'Bob Taken', display_full_name: 'Bob Taken', birth_month_year: 'Aug 1979', avatar_url: null },
    ];
    let currentUserId: string | null = null;
    const putPayloads: Array<{ user_id: string | null }> = [];

    await context.routeWebSocket('**/*', socket => socket.close());
    await context.addInitScript((staffRole) => {
      const now = Date.now();
      localStorage.setItem('commander_staff', JSON.stringify({
        id: 'local-member-link-fixture', venue_id: 990001, role: staffRole, display_name: 'Fixture Staff',
        venue_name: 'Fixture Room', auth_type: 'pin', pin_verified: true, sig: 'invalid-local-only',
        session_ts: now, expires_at: new Date(now + 864e5).toISOString(),
      }));
      localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
      localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Fixture Room', timezone: 'America/Chicago' }));
    }, role);

    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (url.pathname.startsWith('/api/')) {
        const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
        if (path === '/members/profiles-search') {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                profiles: [
                  { ...profiles[0], linked_member: currentUserId === HORSE_A ? { id: MEMBER_ID, name: 'Pat Player', member_number: 'M-101' } : null },
                  { ...profiles[1], linked_member: { id: '22222222-2222-4222-8222-222222222222', name: 'Other Member', member_number: 'M-202' } },
                ],
              },
            },
          });
        }
        if (path === `/members/${MEMBER_ID}`) {
          if (route.request().method() === 'PUT') {
            const body = route.request().postDataJSON() || {};
            if ('user_id' in body) {
              putPayloads.push({ user_id: body.user_id });
              currentUserId = body.user_id || null;
            }
          }
          const linked = profiles.find(p => p.id === currentUserId) || null;
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                member: {
                  id: MEMBER_ID, venue_id: 990001, user_id: currentUserId,
                  first_name: 'Pat', last_name: 'Player', member_number: 'M-101',
                  membership_status: 'active', membership_tier: 'monthly',
                  time_balance_minutes: 60, comp_balance: 25, total_visits: 4,
                  qr_code: 'QR-M101',
                },
                linked_profile: linked,
                receipts: [],
              },
            },
          });
        }
        return route.fulfill({ headers, json: { success: true, data: {} } });
      }
      if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
      if (url.origin !== origin) return route.abort('blockedbyclient');
      return route.continue();
    });

    return { putPayloads };
  }

  test('a failed cashier history retries using the member ID and a roster refresh preserves unsaved notes', async ({ page, context, baseURL }) => {
    await memberLinkFixture(context, baseURL);
    const queries: URLSearchParams[] = [];
    let unavailable = true;
    await page.route('**/cashier?**', route => {
      queries.push(new URL(route.request().url()).searchParams);
      return unavailable
        ? route.fulfill({ status: 503, json: { success: false, error: 'History unavailable' } })
        : route.fulfill({ json: { success: true, data: [{ id: 'fixture-receipt', type: 'membership', amount: 35, notes: 'Verified Receipt' }] } });
    });
    await page.goto(`/commander/members/${MEMBER_ID}`);
    await page.getByRole('button', { name: 'Transactions', exact: true }).click();
    await expect(page.getByText('No Cashier Transactions Found')).toHaveCount(0);
    const retry = page.getByRole('button', { name: 'Try Again' });
    await expect(retry).toBeVisible();
    unavailable = false;
    await retry.click();
    await expect(page.getByText(/Verified Receipt/)).toBeVisible();
    expect(queries.length).toBeGreaterThanOrEqual(2);
    for (const query of queries) {
      expect(query.get('member_id')).toBe(MEMBER_ID);
      expect(query.has('player_name')).toBe(false);
    }

    await page.getByRole('button', { name: 'Notes', exact: true }).click();
    const notes = page.locator('#member-staff-notes');
    await notes.fill('Unsaved shift note');
    const refresh = page.waitForResponse(response => response.url().includes('/responsible-gaming/check/'));
    await page.evaluate(() => {
      const channel = new BroadcastChannel('commander-sync');
      channel.postMessage({ type: 'data-changed', entity: 'members', tabId: 'another-desk', ts: Date.now() });
      channel.close();
    });
    await refresh;
    await expect(notes).toHaveValue('Unsaved shift note');
  });

  test('a delayed link response cannot put the previous member back on screen after navigation', async ({ page, context, baseURL }) => {
    await memberLinkFixture(context, baseURL);
    const nextMember = '22222222-2222-4222-8222-222222222222';
    let finishPut!: () => void;
    const permitPut = new Promise<void>(resolve => { finishPut = resolve; });
    await page.route(`**/members/${MEMBER_ID}`, async route => {
      if (route.request().method() === 'PUT') await permitPut;
      return route.fallback();
    });
    await page.route(`**/members/${nextMember}?**`, route => route.fulfill({ json: {
      success: true, data: { member: { id: nextMember, venue_id: 990001, first_name: 'Riley', last_name: 'Second', notes: 'Only Riley' } },
    } }));
    await page.goto(`/commander/members/${MEMBER_ID}`);
    const card = page.getByTestId('linked-player-account-card');
    await card.getByRole('button', { name: 'Link Player Account' }).click();
    await card.getByLabel('Search Smarter.Poker Player Accounts').fill('lucky');
    const pending = page.waitForRequest(req => req.method() === 'PUT' && req.url().endsWith(MEMBER_ID));
    await card.getByRole('button', { name: 'Link Account' }).click();
    await pending;
    try {
      await page.evaluate(async path => {
        const nav = (window as unknown as { next: { router: { push: (path: string) => Promise<boolean> } } }).next.router;
        await nav.push(path);
      }, `/commander/members/${nextMember}`);
      await page.getByRole('button', { name: 'Notes', exact: true }).click();
      await expect(page.locator('#member-staff-notes')).toHaveValue('Only Riley');
      await page.evaluate(() => {
        const channel = new BroadcastChannel('commander-sync');
        channel.onmessage = event => {
          if (event.data?.entity === 'members' && event.data.type === 'data-changed') {
            document.documentElement.dataset.linkCallbackFinished = 'true';
            channel.close();
          }
        };
      });
      const oldReads: string[] = [];
      page.on('request', req => {
        if (req.method() === 'GET' && new URL(req.url()).pathname.endsWith('/members/' + MEMBER_ID)) oldReads.push(req.url());
      });
      finishPut();
      await expect(page.locator('html')).toHaveAttribute('data-link-callback-finished', 'true');
      expect(oldReads).toEqual([]);
      await expect(page.locator('#member-staff-notes')).toHaveValue('Only Riley');
      await expect(page.getByText('Pat Player', { exact: true })).toHaveCount(0);
    } finally {
      finishPut();
    }
  });

  test('manager searches, links, and unlinks a Smarter.Poker player account without horizontal overflow', async ({ page, context, baseURL }) => {
    const { putPayloads } = await memberLinkFixture(context, baseURL, 'manager');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/commander/members/${MEMBER_ID}`);

    const card = page.getByTestId('linked-player-account-card');
    await expect(card).toBeVisible();
    await expect(card.getByText('Not Linked', { exact: true })).toBeVisible();

    await card.getByRole('button', { name: 'Link Player Account' }).click();
    await card.getByLabel('Search Smarter.Poker Player Accounts').fill('lucky');

    await expect(card.getByText('Alice Horse')).toBeVisible();
    await expect(card.getByText('Born Feb 1983')).toBeVisible();
    await expect(card.getByText('Linked To Other Member')).toBeVisible();

    await card.getByRole('button', { name: 'Link Account' }).click();
    await expect.poll(() => putPayloads.length).toBe(1);
    expect(putPayloads[0]).toEqual({ user_id: HORSE_A });

    await expect(card.getByText('Linked', { exact: true })).toBeVisible();
    await expect(card.getByText('Born Feb 1983')).toBeVisible();
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

    await card.getByRole('button', { name: 'Unlink' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Unlink Account' }).click();
    await expect.poll(() => putPayloads.length).toBe(2);
    expect(putPayloads[1]).toEqual({ user_id: null });
    await expect(card.getByText('Not Linked', { exact: true })).toBeVisible();
  });

  test('dealer role is gated by Access Restricted on member profile', async ({ page, context, baseURL }) => {
    await memberLinkFixture(context, baseURL, 'dealer');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/commander/members/${MEMBER_ID}`);
    await expect(page.getByRole('heading', { name: 'Access Restricted' })).toBeVisible();
    await expect(page.getByTestId('linked-player-account-card')).toHaveCount(0);
  });

  test('cashier role sees link controls and 409 duplicate-link conflicts report honestly', async ({ page, context, baseURL }) => {
    await memberLinkFixture(context, baseURL, 'cashier');
    await context.route(`**/api/**/members/${MEMBER_ID}`, async route => {
      if (route.request().method() === 'PUT') {
        return route.fulfill({
          status: 409,
          json: { success: false, code: 'ALREADY_LINKED', error: 'That Player Account Is Already Linked To Another Member In This Room' },
        });
      }
      return route.fallback();
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/commander/members/${MEMBER_ID}`);
    const card = page.getByTestId('linked-player-account-card');
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Link Player Account' }).click();
    await card.getByLabel('Search Smarter.Poker Player Accounts').fill('lucky');
    await card.getByRole('button', { name: 'Link Account' }).click();
    await expect(card.getByRole('alert')).toContainText('Already Linked To Another Member');
    await expect(card.getByText('Not Linked', { exact: true })).toBeVisible();
  });
});
