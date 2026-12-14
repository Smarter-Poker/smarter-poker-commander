/**
 * Desk Keeps Working When The Internet Drops (2026-12-13).
 * With the browser offline, the staff banner says changes will sync, a member
 * check-in is queued (with its operation ID) and counted on the banner, and on
 * reconnect it replays once and the banner confirms "Synced".
 */
import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120000 });

const VENUE = 990031;
const MEMBER = {
  id: '22222222-2222-4222-8222-222222222222', first_name: 'Jordan', last_name: 'Rivers',
  membership_status: 'active', membership_tier: 'monthly', membership_expires: '2099-01-01T00:00:00Z',
  member_number: 'QA-77', qr_code: 'CMD-1996-QA000077',
};

async function fixture(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error('Offline desk tests require a local application');
  const checkins: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript((venueId) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'desk-fixture', user_id: 'desk-user', venue_id: venueId, role: 'manager', display_name: 'Desk Fixture',
      venue_name: 'Fixture Room', auth_type: 'pin', pin_verified: true, sig: 'invalid-local-only',
      session_ts: now, expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: venueId, name: 'Fixture Room', timezone: 'America/Chicago' }));
  }, VENUE);
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) {
      if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ json: [] });
      return route.fulfill({ status: 204, body: '' });
    }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    if (path === '/members') return route.fulfill({ json: { success: true, data: { members: [MEMBER], total: 1 } } });
    if (path === '/members/scan') return route.fulfill({ json: { success: true, member: MEMBER, data: { member: MEMBER } } });
    if (path === '/members/checkin') {
      const body = req.postDataJSON();
      checkins.push(body);
      const op = String(body?.operation_id || '');
      const replayed = seen.has(op);
      seen.add(op);
      return route.fulfill({ json: { success: true, data: { member_id: MEMBER.id, member_name: 'Jordan Rivers', total_visits: 4, replayed } } });
    }
    return route.fulfill({ json: { success: true, data: {} } });
  });
  return checkins;
}

test('offline check-in queues, shows the banner and count, then syncs once on reconnect', async ({ page, context, baseURL }) => {
  const checkins = await fixture(context, baseURL);
  await page.goto('/commander/members');
  await page.getByRole('button', { name: 'Scan', exact: true }).click();
  await page.getByPlaceholder('CMD-1996-ABC12345 Or Member #').fill(MEMBER.qr_code);
  await page.getByRole('button', { name: 'Look Up' }).click();
  const checkInButton = page.getByRole('button', { name: 'Check In', exact: true });
  await expect(checkInButton).toBeVisible();

  await context.setOffline(true);
  const banner = page.getByTestId('offline-desk-banner');
  await expect(banner).toContainText('Offline: Changes Will Sync When Reconnected');

  await checkInButton.click();
  await expect(page.getByText(/Check-In Saved Offline: Jordan R\./).first()).toBeVisible();
  await expect(page.getByTestId('offline-queued-count')).toContainText('1 Queued');
  expect(checkins).toHaveLength(0);

  // Nothing on the device carries ID numbers or PINs.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).not.toMatch(/id_number|staff_pin/);

  await context.setOffline(false);
  await expect(page.getByTestId('offline-synced-toast')).toContainText('Synced: 1 Queued Change Saved');
  await expect(page.getByTestId('offline-desk-banner')).toHaveCount(0);
  expect(checkins).toHaveLength(1);
  expect(checkins[0]).toMatchObject({ member_id: MEMBER.id });
  expect(String(checkins[0].operation_id)).toMatch(/^[0-9a-f-]{36}$/);
});
