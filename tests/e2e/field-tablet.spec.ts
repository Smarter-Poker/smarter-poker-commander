import { test, expect, type Page, type BrowserContext } from '@playwright/test';

// Field conditions the floor actually works in: a tablet held in one hand,
// touch input, and a slow, unreliable connection ("camper internet").
// Every write the server receives is counted, so a double tap that reaches the
// server twice, or a dropped request that is silently treated as success,
// fails here. All data is synthetic and served by route mocks.

test.use({ serviceWorkers: 'block', video: 'off' });

const TABLETS = [
  { name: 'Android Tablet', viewport: { width: 800, height: 1280 }, userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36' },
  { name: 'iPad', viewport: { width: 820, height: 1180 }, userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
];

const VENUE = 990001;
const SLOW_MS = 2500;

type Hand = { id: string; player_name: string; hand_rank: string; hand_description: string; table_number: number; prize_amount: number; verified_at: string | null; verified: boolean; is_paid: boolean; status: string; created_at: string; notes: string };

async function room(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic field fixtures require a local server.');
  const now = new Date().toISOString();
  const hands: Hand[] = [
    { id: 'hh-1', player_name: 'Riley North', hand_rank: '8', hand_description: 'Quad Nines', table_number: 4, prize_amount: 300, verified_at: null, verified: false, is_paid: false, status: 'pending', created_at: now, notes: '' },
    { id: 'hh-2', player_name: 'Ava Stone', hand_rank: '7', hand_description: 'Aces Full Of Kings', table_number: 2, prize_amount: 300, verified_at: now, verified: true, is_paid: false, status: 'verified', created_at: now, notes: '' },
  ];
  const writes: string[] = [];
  const tvs = [
    { device_id: 'tv-rail', device_name: 'Rail TV', device_type: 'tv', venue_id: VENUE, display_mode: 'rotation', rotation_screens: ['waitlist'], rotation_interval: 30, is_online: true, last_heartbeat: now, config: {} },
    { device_id: 'tv-bar', device_name: 'Bar TV', device_type: 'tv', venue_id: VENUE, display_mode: 'waitlist', rotation_screens: [], rotation_interval: 30, is_online: true, last_heartbeat: now, config: {} },
  ];
  const net = { dropNextWrite: false };
  await context.routeWebSocket('**/*', s => s.close());
  await context.addInitScript(({ origin, venueId }) => {
    if (location.origin !== origin) return;
    const venue = { id: venueId, name: 'Field Test Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'field-manager', role: 'manager', venue_id: venueId, venue_name: venue.name, display_name: 'Floor Manager', auth_type: 'pin', pin_verified: true, sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now() + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, status: 'active', tier: 'enterprise' }));
  }, { origin, venueId: VENUE });
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.fulfill({ json: {} });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const method = req.method();
    const ok = (data: unknown, status = 200) => route.fulfill({ status, json: { success: true, data, ...(data && typeof data === 'object' && !Array.isArray(data) ? data : {}) } });
    if (method !== 'GET' && path !== '/usage') {
      await new Promise(r => setTimeout(r, SLOW_MS));
      if (net.dropNextWrite) { net.dropNextWrite = false; return route.abort('connectionreset'); }
      writes.push(`${method} ${path} ${req.postData() || ''}`);
      const hand = hands.find(h => path === `/high-hands/${h.id}`);
      if (hand) {
        const body = req.postDataJSON() || {};
        if (body.action === 'verify') Object.assign(hand, { verified_at: new Date().toISOString(), verified: true, status: 'verified' });
        if (body.action === 'pay') Object.assign(hand, { is_paid: true, status: 'paid' });
        return ok({ high_hand: hand });
      }
      if (path === '/notifications/send') return ok({ sent_count: 7, failed_count: 0, recipient_count: 7 });
      const cfg = path.match(/^\/displays\/([^/]+)\/config$/);
      if (cfg) {
        const dev = tvs.find(d => d.device_id === decodeURIComponent(cfg[1]));
        if (dev) Object.assign(dev, req.postDataJSON() || {});
        return ok({ display: dev });
      }
      if (path === '/displays/takeover') return ok({ active_takeover: null, reload_nonce: '9', failed: 0, devices: tvs.map(d => ({ device_id: d.device_id, device_name: d.device_name, ok: true, standard: 'rotation' })) });
      return ok({});
    }
    if (path === '/high-hands') {
      const list = hands.filter(h => h.status !== 'rejected');
      return ok({ high_hands: list, current_high: list.find(h => h.verified_at) || null, interval_start: now, period_awarded: false, total: list.length });
    }
    if (path === '/displays') return ok({ displays: tvs });
    if (path === '/displays/status') return route.fulfill({ json: { success: true, data: tvs } });
    if (path === '/displays/takeover') return ok({ active_takeover: null, reload_nonce: null, sponsor_slides: [] });
    if (path === '/notifications/send' && url.searchParams.get('preview') === '1') return ok({ recipient_count: 7 });
    if (path === '/settings') return ok({ venue_profile: { id: VENUE, name: 'Field Test Room' } });
    return ok({});
  });
  return { hands, writes, net };
}

async function openHighHands(page: Page) {
  await page.goto('/commander/high-hands');
  await expect(page.getByText('Riley North').first()).toBeVisible({ timeout: 30_000 });
}

for (const tablet of TABLETS) {
  test.describe(`${tablet.name} on a slow connection`, () => {
    test.use({ viewport: tablet.viewport, userAgent: tablet.userAgent, hasTouch: true });

    test('a double tap on Verify reaches the server once and shows progress until it lands', async ({ page, context, baseURL }) => {
      const { writes } = await room(context, baseURL);
      await openHighHands(page);
      const verify = page.getByRole('button', { name: 'Verify High Hand' }).first();
      await verify.tap();
      await verify.tap({ force: true }).catch(() => {});
      await expect(verify).toBeDisabled();
      await expect(page.getByText('High Hand Verified!')).toBeVisible({ timeout: SLOW_MS + 10_000 });
      expect(writes.filter(w => w.includes('"action":"verify"'))).toHaveLength(1);
    });

    test('a payout whose connection drops says so, stays unpaid, and succeeds once on retry', async ({ page, context, baseURL }) => {
      const { writes, net, hands } = await room(context, baseURL);
      await openHighHands(page);
      net.dropNextWrite = true;
      await page.getByRole('button', { name: 'Mark Paid' }).first().tap();
      await page.getByRole('dialog').getByRole('button', { name: 'Mark Paid' }).tap();
      await expect(page.getByText(/Failed|Connection|Try Again/i).first()).toBeVisible({ timeout: SLOW_MS + 10_000 });
      expect(hands.find(h => h.id === 'hh-2')!.is_paid).toBe(false);
      expect(writes.filter(w => w.includes('"action":"pay"'))).toHaveLength(0);
      const retry = page.getByRole('button', { name: 'Mark Paid' }).first();
      await expect(retry).toBeEnabled();
      await retry.tap();
      await page.getByRole('dialog').getByRole('button', { name: 'Mark Paid' }).tap();
      await expect(page.getByText('Payout Logged Successfully!')).toBeVisible({ timeout: SLOW_MS + 10_000 });
      expect(writes.filter(w => w.includes('"action":"pay"'))).toHaveLength(1);
    });

    test('a room-wide notification double-tapped on confirm goes out once', async ({ page, context, baseURL }) => {
      const { writes } = await room(context, baseURL);
      await page.goto('/commander/notifications');
      await page.getByRole('button', { name: 'Send Broadcast' }).first().tap();
      await page.getByPlaceholder('Type Your Notification Message...').fill('Tournament Registration Closes At 7:15 PM.');
      await page.getByRole('button', { name: 'Send Now' }).first().tap();
      await expect(page.getByText('Send To 7 Players?')).toBeVisible({ timeout: 15_000 });
      const confirm = page.getByRole('button', { name: 'Send Now' }).last();
      await confirm.tap();
      await confirm.tap({ force: true, timeout: 1000 }).catch(() => {});
      await expect(page.getByText(/^7 Sent\./).first()).toBeVisible({ timeout: SLOW_MS + 10_000 });
      expect(writes.filter(w => w.startsWith('POST /notifications/send'))).toHaveLength(1);
    });

    test('a room-wide notification whose connection drops is reported as unconfirmed, not sent', async ({ page, context, baseURL }) => {
      const { writes, net } = await room(context, baseURL);
      await page.goto('/commander/notifications');
      await page.getByRole('button', { name: 'Send Broadcast' }).first().tap();
      await page.getByPlaceholder('Type Your Notification Message...').fill('Kitchen Open Late Tonight.');
      await page.getByRole('button', { name: 'Send Now' }).first().tap();
      await expect(page.getByText('Send To 7 Players?')).toBeVisible({ timeout: 15_000 });
      net.dropNextWrite = true;
      await page.getByRole('button', { name: 'Send Now' }).last().tap();
      await expect(page.getByText(/Outcome Unconfirmed|Failed To Send|Check Delivery History/).first()).toBeVisible({ timeout: SLOW_MS + 10_000 });
      await expect(page.getByText(/^7 Sent\./)).toHaveCount(0);
      expect(writes.filter(w => w.startsWith('POST /notifications/send'))).toHaveLength(0);
    });

    test('Send To TV on a slow link shows it is sending, ignores a second pick, and lands once', async ({ page, context, baseURL }) => {
      const { writes } = await room(context, baseURL);
      await page.goto('/commander/displays?advanced=1');
      const send = page.getByLabel('Send Waitlist Board To TV');
      await expect(send).toBeEnabled({ timeout: 30_000 });
      await send.selectOption('tv-bar');
      await send.selectOption('tv-rail').catch(() => {});
      await expect(page.getByText(/Sent To (Bar|Rail) TV/).first()).toBeVisible({ timeout: SLOW_MS + 10_000 });
      expect(writes.filter(w => /\/displays\/tv-[a-z]+\/config/.test(w))).toHaveLength(1);
    });

    test('Send To TV whose connection drops says Not Sent, then works once on retry', async ({ page, context, baseURL }) => {
      const { writes, net } = await room(context, baseURL);
      await page.goto('/commander/displays?advanced=1');
      const send = page.getByLabel('Send Waitlist Board To TV');
      await expect(send).toBeEnabled({ timeout: 30_000 });
      net.dropNextWrite = true;
      await send.selectOption('tv-bar');
      await expect(page.getByText(/^Not Sent/).first()).toBeVisible({ timeout: SLOW_MS + 10_000 });
      expect(writes.filter(w => w.includes('/config'))).toHaveLength(0);
      await expect(send).toBeEnabled();
      await send.selectOption('tv-rail');
      await expect(page.getByText('Sent To Rail TV', { exact: true })).toBeVisible({ timeout: SLOW_MS + 10_000 });
      expect(writes.filter(w => w.includes('/config'))).toHaveLength(1);
    });

    test('Reset All TVs double-tapped on confirm resets once and lists each TV', async ({ page, context, baseURL }) => {
      const { writes } = await room(context, baseURL);
      await page.goto('/commander/displays?advanced=1');
      await page.locator('summary', { hasText: 'Room-Wide TV Controls' }).tap();
      const reset = page.getByRole('button', { name: 'Reset All TVs To Standard' });
      await expect(reset).toBeEnabled({ timeout: 30_000 });
      await reset.tap();
      const confirm = page.getByRole('button', { name: 'Reset All TVs', exact: true });
      await confirm.tap();
      await confirm.tap({ force: true, timeout: 1000 }).catch(() => {});
      await expect(page.getByRole('status', { name: 'TV Reset Results' })).toContainText('Rail TV', { timeout: SLOW_MS + 10_000 });
      expect(writes.filter(w => w.startsWith('POST /displays/takeover'))).toHaveLength(1);
    });
  });
}
