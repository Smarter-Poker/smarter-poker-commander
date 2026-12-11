/**
 * Post the day's journal to QuickBooks Online / Xero: the Exports page cards
 * (2026-12-11, round 3 lane 8). Changelog: docs/changelog/2026-12-11-r3-accounting.md
 *
 * Local app only, every API answer is a fixture (nothing reaches Intuit or Xero):
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3208 npx playwright test tests/e2e/accounting-connections.spec.ts --project=chromium
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { createHmac } from 'node:crypto';

test.use({ serviceWorkers: 'block', video: 'off' });

const VENUE = 990001;
const MISSING = (p: string) => [p === 'quickbooks' ? 'QBO_CLIENT_ID' : 'XERO_CLIENT_ID', p === 'quickbooks' ? 'QBO_CLIENT_SECRET' : 'XERO_CLIENT_SECRET', 'ACCOUNTING_TOKEN_KEY', 'COMMANDER_PUBLIC_ORIGIN'];
const ACCOUNTS = [
  { key: 'cashClearing', code: '1000', name: 'Cash & Merchant Clearing' },
  { key: 'timeBillingRevenue', code: '4000', name: 'Time Billing Revenue' },
];

const notConfigured = () => ({
  venue_id: VENUE, post_date: '2026-12-10', can_manage: true, can_disconnect: true, commander_accounts: ACCOUNTS,
  providers: ['quickbooks', 'xero'].map((p) => ({
    provider: p, label: p === 'quickbooks' ? 'QuickBooks Online' : 'Xero', configured: false, missing_env: MISSING(p),
    connected: false, org_name: null, connected_at: null, mapped_keys: [], post_date_posted: false, last_post: null,
  })),
});

const connected = () => ({
  ...notConfigured(),
  providers: [
    { provider: 'quickbooks', label: 'QuickBooks Online', configured: true, missing_env: [], connected: true, org_name: 'Club JAQK Books LLC',
      connected_at: '2026-12-10T20:00:00Z', mapped_keys: ['cashClearing'], post_date_posted: false,
      last_post: { business_date: '2026-12-09', status: 'failed', provider_ref: null, line_count: 8, total_debits: 1450.5, created_at: '2026-12-10T05:00:00Z', posted_at: null, error: 'Invalid Reference Id' } },
    { provider: 'xero', label: 'Xero', configured: true, missing_env: [], connected: false, org_name: null, connected_at: null, mapped_keys: [], post_date_posted: false, last_post: null },
  ],
});

type Fx = { status: () => unknown; puts: unknown[]; posts: unknown[]; connects: string[] };

async function fixture(page: Page, baseURL: string | undefined, status: () => unknown): Promise<Fx> {
  const origin = new URL(baseURL || 'http://127.0.0.1:3208').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Fixtures require loopback');
  const payload = Buffer.from(JSON.stringify({ userId: 'local-lane-8-qa', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  const signature = createHmac('sha256', 'local-commander-metrics-test-only').update(payload).digest('base64url');
  await page.context().addCookies([{ name: 'commander_admin_session', value: payload + '.' + signature, url: origin, httpOnly: true }]);
  await page.context().routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role: 'owner', venue_id: 990001, venue_name: 'Club JAQK QA', display_name: 'QA Owner',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Club JAQK QA', timezone: 'America/Chicago' }));
  });
  const fx: Fx = { status, puts: [], posts: [], connects: [] };
  await page.route('**/*', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, PUT, POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/staff/verify-pin') return route.fulfill({ headers, json: { success: true, data: { staff: { role: 'owner' } } } });
      if (path === '/accounting/status') return route.fulfill({ headers, json: { success: true, data: fx.status() } });
      if (path === '/accounting/accounts' && req.method() === 'PUT') {
        fx.puts.push(req.postDataJSON());
        return route.fulfill({ headers, json: { success: true, data: { provider: 'quickbooks', account_map: {} } } });
      }
      if (path === '/accounting/accounts') {
        return route.fulfill({ headers, json: { success: true, data: {
          provider: 'quickbooks', post_date: '2026-12-10', needed_keys: ['cashClearing', 'timeBillingRevenue'], commander_accounts: ACCOUNTS,
          provider_accounts: [{ id: '35', code: '1000', name: 'Undeposited Funds', type: 'Other Current Asset' }, { id: '79', code: '', name: 'Table Time Sales', type: 'Income' }],
          account_map: { cashClearing: { id: '35', code: '1000', name: 'Undeposited Funds' } },
        } } });
      }
      if (path === '/accounting/post') {
        fx.posts.push(req.postDataJSON());
        return route.fulfill({ headers, json: { success: true, data: { status: 'posted', provider_ref: '148', business_date: '2026-12-10' } } });
      }
      if (path === '/accounting/connect') {
        fx.connects.push(url.searchParams.get('provider') || '');
        return route.fulfill({ status: 503, headers, json: { success: false, error: { code: 'NOT_CONFIGURED', message: 'Xero Needs App Keys' } } });
      }
      if (path === '/exports') return route.fulfill({ headers, json: { success: true, data: { exports: [] }, exports: [] } });
      if (path === '/tournaments') return route.fulfill({ headers, json: { success: true, data: { tournaments: [] } } });
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return fx;
}

async function openExports(page: Page) {
  await page.goto('/commander/exports');
  const pin = page.getByPlaceholder('• • • •');
  await pin.fill('0000');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Accounting & Room Snapshot' })).toBeVisible();
}

test('without app keys each provider says Needs App Keys and what to add; the CSV downloads stay', async ({ page, baseURL }) => {
  await fixture(page, baseURL, notConfigured);
  await openExports(page);
  for (const [provider, label] of [['quickbooks', 'QuickBooks Online'], ['xero', 'Xero']]) {
    const card = page.locator(`[data-accounting-card="${provider}"]`);
    await expect(card).toHaveAttribute('data-accounting-state', 'needs-keys');
    await expect(card.getByText('Needs App Keys')).toBeVisible();
    await expect(card.getByText(MISSING(provider).join(', '), { exact: false })).toBeVisible();
    await expect(card.getByRole('button', { name: `Connect ${label} (Needs App Keys)` })).toBeDisabled();
  }
  await expect(page.getByRole('button', { name: /QuickBooks Online GL Journal/ })).toBeEnabled();
  await expect(page.getByRole('button', { name: /Xero Manual Journal/ })).toBeEnabled();
});

test('connected: map accounts in an accessible dialog, post the closed day by provider and date only', async ({ page, baseURL }) => {
  const fx = await fixture(page, baseURL, connected);
  await openExports(page);
  const qbo = page.locator('[data-accounting-card="quickbooks"]');
  await expect(qbo).toHaveAttribute('data-accounting-state', 'connected');
  await expect(qbo.getByText('Connected To Club JAQK Books LLC')).toBeVisible();
  await expect(qbo.locator('[data-accounting-last="failed"]')).toContainText('Failed - Invalid Reference Id. Post Again To Retry.');
  const xero = page.locator('[data-accounting-card="xero"]');
  await expect(xero.getByRole('button', { name: 'Connect Xero' })).toBeEnabled();

  // Map Accounts: labelled dialog, focus inside, Escape closes and focus returns.
  const mapButton = qbo.getByRole('button', { name: 'Map QuickBooks Online Accounts' });
  await mapButton.click();
  const dialog = page.getByRole('dialog', { name: 'Map QuickBooks Online Accounts' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel(/Cash & Merchant Clearing/)).toHaveValue('35');
  await expect(dialog.getByText('Commander 4000 • Needed')).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  for (let i = 0; i < 6; i += 1) await page.keyboard.press('Tab');
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(mapButton).toBeFocused();

  await mapButton.click();
  await dialog.getByLabel(/Time Billing Revenue/).selectOption('79');
  await dialog.getByRole('button', { name: 'Save Account Map' }).click();
  await expect(dialog).toBeHidden();
  expect(fx.puts).toEqual([{ provider: 'quickbooks', venue_id: VENUE, account_map: { cashClearing: '35', timeBillingRevenue: '79' } }]);

  // Post: confirm, then the request names provider, venue and date: no figures.
  await qbo.getByRole('button', { name: 'Post Dec 10 Journal To QuickBooks Online' }).click();
  await page.getByRole('button', { name: 'Post Journal', exact: true }).click();
  await expect(page.locator('[data-export-message="success"]')).toContainText('Journal Posted To QuickBooks Online (Ref 148)');
  expect(fx.posts).toEqual([{ provider: 'quickbooks', venue_id: VENUE, date: '2026-12-10' }]);
});

test('back from the provider sign-in the page says how it went', async ({ page, baseURL }) => {
  await fixture(page, baseURL, connected);
  await page.goto('/commander/exports?accounting=quickbooks-connected');
  const pin = page.getByPlaceholder('• • • •');
  await pin.fill('0000');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.locator('[data-export-message="success"]')).toContainText('QuickBooks Online Connected');
  await expect(page).toHaveURL(/\/commander\/exports$/);
});
