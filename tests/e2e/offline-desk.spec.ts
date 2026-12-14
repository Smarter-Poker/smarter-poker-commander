/**
 * Desk Keeps Working When The Internet Drops (2026-12-13).
 * With the browser offline, the staff banner says changes will sync, a
 * waitlist add and an arrival check-in are queued and counted on the banner,
 * and on reconnect they replay once, in order, with their operation IDs, and
 * the banner confirms "Synced".
 */
import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120000 });

const venueId = 990031;
const games = ['NLH 1/2', 'MIXED 5/10'];

async function room(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error('Offline desk tests require a local application');
  const now = new Date().toISOString();
  const entries = [{ id: 'casey-1', player_name: 'Casey Lane', game_type: 'NLH', stakes: '1/2', position: 1, status: 'waiting', signup_method: 'walk_in', created_at: now, called_at: null, last_called_at: null, called_table_number: null }];
  const writes: Array<{ method: string; path: string; body: Record<string, unknown>; key: string | undefined }> = [];
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(({ origin, venueId }) => {
    if (location.origin !== origin) return;
    const t = Date.now();
    localStorage.setItem('commander_venue', JSON.stringify({ id: venueId, name: 'Fixture Poker Room', timezone: 'America/Chicago' }));
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'desk-fixture', user_id: 'desk-user', venue_id: venueId, venue_name: 'Fixture Poker Room', display_name: 'Desk Host', role: 'owner', auth_type: 'pin', pin_verified: true, sig: 'synthetic-local-credential', session_ts: t, expires_at: new Date(t + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, tier: 'enterprise', status: 'active', created_at: new Date(t).toISOString() }));
  }, { origin, venueId });
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS', 'access-control-allow-headers': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      let data: unknown = {};
      if (req.method() === 'GET') {
        if (path === '/waitlist/venue/' + venueId) data = { venue_id: venueId, waitlists: [], mobile_waitlist_mode: 'join' };
        if (path === '/settings') data = { venue_profile: { id: venueId, name: 'Fixture Poker Room' }, desk_customization: { gameTypes: games } };
        if (path === '/waitlist') data = entries;
        if (path === '/tables' ) data = { tables: [] };
        if (path === '/social/pages' || path === '/game-types') data = [];
      } else if (path.startsWith('/waitlist')) {
        const body = req.postDataJSON() || {};
        const key = Object.entries(req.headers()).find(([k]) => k === 'x-idempotency-key')?.[1];
        writes.push({ method: req.method(), path, body, key });
        data = req.method() === 'POST' ? { ...body, id: body.client_entry_id, position: 2, status: 'waiting' } : { ...entries[0], ...body };
      }
      return route.fulfill({ headers, json: { success: true, ok: true, data } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({ headers, json: { user: null, session: null } });
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    return route.continue();
  });
  return writes;
}

test('offline desk queues a waitlist add and an arrival, shows the banner and count, then syncs once on reconnect', async ({ page, context, baseURL }) => {
  const writes = await room(context, baseURL);
  await page.goto('/commander/waitlist/desk');
  const card = page.getByRole('region', { name: 'MIXED 5/10', exact: true });
  await expect(card).toBeVisible();
  // The desk loads its add-player and player-action screens while online.
  await page.waitForTimeout(4000);

  await context.setOffline(true);
  const banner = page.getByTestId('offline-desk-banner');
  await expect(banner).toContainText('Offline: Changes Will Sync When Reconnected');

  // 1. Waitlist add while offline.
  await card.getByRole('button', { name: 'Add player to MIXED 5/10' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add Player To Waitlist' });
  await dialog.getByPlaceholder('Enter Player Name').fill('Jordan River');
  await dialog.getByRole('button', { name: 'Add To Waitlist', exact: true }).click();
  await expect(page.getByTestId('offline-queued-count')).toContainText('1 Queued');
  await page.keyboard.press('Escape');

  // 2. Arrival check-in while offline (the desk's check-in for a listed player).
  await page.getByRole('button', { name: 'More Actions For Casey Lane' }).click();
  await page.getByRole('button', { name: 'Mark Arrived' }).click();
  await expect(page.getByTestId('offline-queued-count')).toContainText('2 Queued');
  expect(writes).toHaveLength(0);

  // Nothing on the device carries ID numbers, PINs or staff credentials.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify(Object.keys(localStorage)));
  expect(stored).not.toMatch(/id_number|staff_pin|x-staff-override|override_staff_session/);

  await context.setOffline(false);
  await expect(page.getByTestId('offline-synced-toast')).toContainText('Synced: 2 Queued Changes Saved');
  await expect(page.getByTestId('offline-desk-banner')).toHaveCount(0);
  expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual(['POST /waitlist', 'PATCH /waitlist/casey-1']);
  expect(writes[0].body).toMatchObject({ venue_id: venueId, game_type: 'MIXED', stakes: '5/10', player_name: 'Jordan River' });
  expect(writes[0].key).toBe(writes[0].body.client_entry_id);
  expect(String(writes[1].body.checked_in_at)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(writes[1].key).toBeTruthy();
});
