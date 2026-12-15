/**
 * Player Reputation and Marketplace (Reports & Systems, lane F).
 * Local only: CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3199 npx playwright test
 *   tests/e2e/reports-systems-lane-f.spec.ts --project=chromium
 */
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

test.use({ serviceWorkers: 'block', video: 'off' });

const SHOTS = process.env.LANE_F_SHOTS || '';
const MEMBER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';

const scores = [
  { player_id: MEMBER, member_id: MEMBER, player_name: 'Derek Fields', member_number: '1042', overall_score: 4.63, reliability_avg: 5, sportsmanship_avg: 4.5, etiquette_avg: 4.5, communication_avg: 4.5, total_reviews: 4, venue_review_count: 4, contexts: ['cash_game', 'tournament'], latest_review_at: '2026-12-09T20:00:00Z' },
  { player_id: OTHER, member_id: OTHER, player_name: 'Violet Stevens', member_number: '1077', overall_score: 3.25, reliability_avg: 3, sportsmanship_avg: 3.5, etiquette_avg: 0, communication_avg: 0, total_reviews: 2, venue_review_count: 2, contexts: ['cash_game'], latest_review_at: '2026-12-01T20:00:00Z' },
  { player_id: THIRD, member_id: null, player_name: 'Carter Hicks', member_number: null, overall_score: 1.5, reliability_avg: 1, sportsmanship_avg: 2, etiquette_avg: 1, communication_avg: 2, total_reviews: 1, venue_review_count: 1, contexts: ['tournament'], latest_review_at: '2026-11-20T20:00:00Z' },
];
const history = [
  { id: 'r1', reviewer_type: 'staff', context: 'cash_game', reliability: 5, sportsmanship: 5, etiquette: 4, communication: 5, comment: 'Covered A Short Table Until Close.', created_at: '2026-12-09T20:00:00Z' },
  { id: 'r2', reviewer_type: 'staff', context: 'tournament', reliability: 5, sportsmanship: 4, etiquette: null, communication: null, comment: null, created_at: '2026-12-02T20:00:00Z' },
  { id: 'r3', reviewer_type: 'staff', context: 'cash_game', reliability: 5, sportsmanship: 4, etiquette: 5, communication: 4, comment: 'Tipped Every Dealer.', created_at: '2026-11-22T20:00:00Z' },
  { id: 'r4', reviewer_type: 'staff', context: 'cash_game', reliability: 5, sportsmanship: 5, etiquette: 5, communication: 4, comment: 'Oldest Entry.', created_at: '2026-11-02T20:00:00Z' },
];
const searchRows = [
  { id: 'staff-9', _is_staff: true, _staff_id: 'staff-9', name: 'Maria Santos', _staff_role: 'manager' },
  { id: MEMBER, first_name: 'Derek', last_name: 'Fields', member_number: '1042', phone: '(502) 555-0101' },
  { id: 'wl-77', _from_waitlist: true, name: 'Walk In Guest' },
];

type State = { list: 'populated' | 'empty' | 'failed'; search: 'ok' | 'failed'; post: 'ok' | 'failed'; posts: any[]; market: 'empty' | 'populated' };

async function fixture(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Fixtures require loopback');
  await page.context().routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role: 'owner', venue_id: 990001, venue_name: 'Club JAQK QA', display_name: 'QA Staff',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Club JAQK QA', timezone: 'America/Chicago' }));
  });
  const state: State = { list: 'populated', search: 'ok', post: 'ok', posts: [], market: 'empty' };
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/reputation' && req.method() === 'POST') {
        state.posts.push(req.postDataJSON());
        if (state.post === 'failed') return route.fulfill({ status: 500, headers, json: { success: false, error: { message: 'Failed To Submit Review' } } });
        return route.fulfill({ status: 201, headers, json: { success: true, data: { review: { id: 'new' }, score: {} } } });
      }
      if (path === '/reputation') {
        if (url.searchParams.get('player_id')) return route.fulfill({ headers, json: { success: true, data: { score: scores[0], player_name: 'Derek Fields', recent_reviews: history } } });
        if (state.list === 'failed') return route.fulfill({ status: 500, headers, json: { success: false, error: { message: 'Failed To Load Reputation Data' } } });
        return route.fulfill({ headers, json: { success: true, data: { scores: state.list === 'empty' ? [] : scores, truncated: false } } });
      }
      if (path === '/members/search') {
        if (state.search === 'failed') return route.fulfill({ status: 500, headers, json: { success: false, error: 'Search Failed' } });
        return route.fulfill({ headers, json: { success: true, data: searchRows } });
      }
      if (path === '/marketplace/dealers' || path === '/marketplace/equipment') {
        const mine = url.searchParams.has('my_bookings') || url.searchParams.has('my_rentals');
        const dealers = state.market === 'populated' && !mine ? [{ id: 'd1', name: 'Jordan Blake', service_area: ['Louisville'], games_offered: ['NLH', 'PLO'], hourly_rate: 35, rating: 4.8, verified: true, status: 'active', bio: 'Ten Years Dealing Cash And Tournaments.' }] : [];
        const equipment = state.market === 'populated' && !mine ? [{ id: 'e1', name: 'Tournament Table Set', category: 'tables', daily_rate: 120, quantity_available: 4, description: 'Eight Ten-Seat Tables With Rails.', is_available: true }] : [];
        return route.fulfill({ headers, json: { success: true, data: { dealers, equipment, bookings: [], rentals: [], orders: [], total: dealers.length + equipment.length } } });
      }
      if (path === '/staff/verify-pin') return route.fulfill({ headers, json: { success: true, data: { staff: { role: 'owner' } } } });
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return state;
}

async function open(page: Page, path: string) {
  await page.goto(path);
  const pin = page.getByPlaceholder('• • • •');
  // Hydration can show the PIN after navigation. Wait for either legitimate state.
  const content = page.locator('[data-page-bar]').first();
  await expect(pin.or(content).first()).toBeVisible({ timeout: 15000 });
  if (await pin.isVisible()) {
    await pin.fill('0000');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  }
}

async function shot(page: Page, name: string, fullPage = true) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled', fullPage });
}

test('reputation: a failed load is not an empty room, and the first-use panel leads to a review', async ({ page, baseURL }) => {
  const state = await fixture(page, baseURL);
  state.list = 'failed';
  await open(page, '/commander/reputation');
  await expect(page.getByRole('alert').filter({ hasText: 'Could Not Load Player Reputation' })).toBeVisible();
  await expect(page.getByText('Reputation Unavailable')).toBeVisible();
  await expect(page.getByText('0 Reviewed Players')).toHaveCount(0);
  await expect(page.getByText('No Player Reviews Yet')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New Review' })).toBeDisabled();

  state.list = 'empty';
  await page.getByRole('button', { name: 'Try Again' }).click();
  await expect(page.getByRole('heading', { name: 'No Player Reviews Yet' })).toBeVisible();
  await expect(page.getByLabel('Search Reviewed Players')).toHaveCount(0);
  await expect(page.locator('.cmd-metric-card')).toHaveCount(0);
  await page.getByRole('button', { name: 'Log First Player Review' }).click();
  await expect(page.getByRole('dialog', { name: 'New Player Review' })).toBeVisible();
});

test('reputation: only roster members can be picked and the review is saved once with what was rated', async ({ page, baseURL }) => {
  const state = await fixture(page, baseURL);
  await open(page, '/commander/reputation');
  await page.getByRole('button', { name: 'New Review' }).click();
  const dialog = page.getByRole('dialog', { name: 'New Player Review' });
  const search = dialog.getByRole('textbox', { name: /Choose A Member/ });
  await expect(search).toBeFocused();
  await expect(dialog.getByRole('button', { name: /Derek Fields/ })).toBeVisible();
  await expect(dialog.getByText('Maria Santos')).toHaveCount(0);
  await expect(dialog.getByText('Walk In Guest')).toHaveCount(0);

  const save = dialog.getByRole('button', { name: 'Save Review' });
  await dialog.getByRole('button', { name: /Derek Fields/ }).click();
  await expect(save).toBeDisabled();

  // Keyboard: arrows move the rating, a number sets it, Delete clears it.
  const reliability = dialog.getByRole('radiogroup', { name: 'Reliability' });
  await reliability.getByRole('radio', { name: 'Reliability 1 Of 5' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(reliability.getByRole('radio', { name: 'Reliability 2 Of 5' })).toBeChecked();
  await page.keyboard.press('5');
  await expect(reliability.getByRole('radio', { name: 'Reliability 5 Of 5' })).toBeChecked();
  await expect(reliability.getByRole('radio', { name: 'Reliability 5 Of 5' })).toBeFocused();
  await dialog.getByRole('radio', { name: 'Etiquette 3 Of 5' }).click();
  await dialog.getByRole('radio', { name: 'Etiquette 3 Of 5' }).click();
  await expect(dialog.getByRole('radio', { name: 'Etiquette 3 Of 5' })).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Tournament', exact: true }).click();
  await dialog.getByLabel('Notes (Optional)').fill('  Helped Rack Chips At Close.  ');

  state.post = 'failed';
  await save.click();
  await expect(dialog.getByRole('alert').filter({ hasText: 'Failed To Submit Review' })).toBeVisible();
  await expect(dialog).toBeVisible();
  state.post = 'ok';
  await save.dblclick();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Review Saved For Derek Fields' })).toBeVisible();
  expect(state.posts).toHaveLength(2);
  expect(state.posts[1]).toEqual({
    member_id: MEMBER, player_id: MEMBER, venue_id: 990001, context: 'tournament', reliability: 5,
    comment: 'Helped Rack Chips At Close.',
  });
});

test('reputation: the member search failing is said, and Escape closes the dialog', async ({ page, baseURL }) => {
  const state = await fixture(page, baseURL);
  state.search = 'failed';
  await open(page, '/commander/reputation');
  const opener = page.getByRole('button', { name: 'New Review' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'New Player Review' });
  await expect(dialog.getByRole('alert')).toContainText(/Members|Search/);
  await expect(dialog.getByText(/No Members/)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

for (const width of [1440, 390]) {
  test('reputation: summary, history and repeat review at ' + width, async ({ page, baseURL }) => {
    const state = await fixture(page, baseURL);
    await page.setViewportSize({ width, height: width > 400 ? 1100 : 844 });
    state.list = 'empty';
    await open(page, '/commander/reputation');
    await expect(page.getByRole('heading', { name: 'No Player Reviews Yet' })).toBeVisible();
    await shot(page, `reputation-empty-${width}`);

    state.list = 'populated';
    await page.getByRole('button', { name: 'Refresh Reputation' }).click();
    const cards = page.locator('.cmd-metric-card');
    await expect(cards.locator('.cmd-metric-value')).toHaveText(['3', '3.13', '7', '1']);
    await expect(cards.locator('svg')).toHaveCount(0);
    const rows = page.locator('[data-reputation-row]');
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('Derek Fields');
    // Only cash game and tournament have reviews, so Home Game and General are not offered.
    await expect(page.getByLabel('Filter By Game Context').locator('option')).toHaveText(['All Contexts', 'Cash Game', 'Tournament']);
    await page.getByLabel('Sort Players').selectOption('lowest');
    await expect(rows.first()).toContainText('Carter Hicks');
    await page.getByLabel('Sort Players').selectOption('highest');

    await rows.first().getByRole('button', { expanded: false }).click();
    await expect(rows.first().getByText('Covered A Short Table Until Close.')).toBeVisible();
    await expect(rows.first().getByText('Oldest Entry.')).toHaveCount(0);
    await rows.first().getByRole('button', { name: 'Show All 4 Reviews' }).click();
    await expect(rows.first().getByText('Oldest Entry.')).toBeVisible();
    await expect(page.getByText(/Verified/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const card of await cards.all()) {
      expect(await card.evaluate(el => getComputedStyle(el.querySelector('.cmd-metric-label')!).fontSize === getComputedStyle(el.querySelector('.cmd-metric-value')!).fontSize)).toBe(true);
    }
    await shot(page, `reputation-populated-${width}`);

    await rows.first().getByRole('button', { name: 'Add Review' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Review For Derek Fields' });
    await expect(dialog.getByRole('textbox', { name: /Choose A Member/ })).toHaveCount(0);
    await dialog.getByRole('radio', { name: 'Sportsmanship 4 Of 5' }).click();
    await expect(dialog.getByRole('button', { name: 'Cash Game', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(await dialog.evaluate(el => { const b = el.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1; })).toBe(true);
    await shot(page, `reputation-dialog-${width}`, false);
    await dialog.getByRole('button', { name: 'Save Review' }).click();
    await expect(dialog).toHaveCount(0);
    expect(state.posts.at(-1)).toEqual({ member_id: MEMBER, player_id: MEMBER, venue_id: 990001, context: 'cash_game', sportsmanship: 4 });

    // A player who left the roster cannot be reviewed again, and the page says so.
    await page.getByLabel('Search Reviewed Players').fill('carter');
    await expect(rows).toHaveCount(1);
    await rows.first().getByRole('button', { expanded: false }).click();
    await expect(rows.first().getByRole('button', { name: 'Add Review' })).toHaveCount(0);
    await expect(rows.first().getByText(/No Longer On Your Member Roster/)).toBeVisible();
    await page.getByLabel('Search Reviewed Players').fill('nobody');
    await expect(page.getByText('No Matching Players')).toBeVisible();
    await page.getByRole('button', { name: 'Clear Search And Filters' }).click();
    await expect(rows).toHaveCount(3);
  });
}

for (const width of [1440, 390]) {
  test('marketplace: the toolbar sits inside its frame and an empty network says why at ' + width, async ({ page, baseURL }) => {
    const state = await fixture(page, baseURL);
    await page.setViewportSize({ width, height: width > 400 ? 1000 : 844 });
    await open(page, '/commander/marketplace');
    const bar = page.locator('[data-page-bar]');
    const status = bar.getByRole('status');
    await expect(status).toContainText('0 Dealers | 0 Listings | 0 Active Requests');
    // Dan's screenshot: the counts touched the left edge of the frame.
    const inset = await status.evaluate((el) => el.getBoundingClientRect().left - el.closest('[data-page-bar]')!.getBoundingClientRect().left);
    expect(inset).toBeGreaterThanOrEqual(12);
    await expect(page.getByText('No Freelance Dealers Listed Yet')).toBeVisible();
    await expect(page.getByText(/Dealer Listings Are Not Open Yet/)).toBeVisible();
    await shot(page, `marketplace-empty-${width}`);
    await page.getByRole('group', { name: 'Marketplace Views' }).getByRole('button', { name: 'Equipment' }).click();
    await expect(page.getByText('No Equipment Listed Yet')).toBeVisible();

    state.market = 'populated';
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.getByText('Tournament Table Set')).toBeVisible();
    await page.getByRole('group', { name: 'Marketplace Views' }).getByRole('button', { name: 'Dealers' }).click();
    await expect(page.getByText('Jordan Blake')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot(page, `marketplace-populated-${width}`);
  });
}
