/**
 * Counter Screen (2026-12-13): a customer-facing iPad paired to one staff
 * desk. Two pages share one browser context: the iPad on
 * /commander/desk-display and a stand-in staff desk that speaks the same
 * BroadcastChannel wire the real desk uses (Supabase Realtime is closed in
 * this test, so nothing leaves the loopback). The pairing API is a loopback
 * fixture that can be told the desk unpaired the iPad.
 */
import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

const VENUE_ID = 101;
const CHANNEL_KEY = 'TestChannelKey_0123456789abcdef';
const CHANNEL = `commander-desk-display-${VENUE_ID}-${CHANNEL_KEY}`;
const NONCE = 'nonce0123456789abcdef';
const PLAYER = {
  first_name: 'Jordan',
  last_name: 'Lee',
  email: 'jordan@example.com',
  phone: '(312) 555-0100',
  plan_name: 'Gold Membership',
  plan_price: 200,
  total_due: 200,
};
// Back-office fields a buggy desk might pass along. None may ever render.
const SECRETS = {
  id_number: 'D123-4567-8901',
  date_of_birth: '1984-03-09',
  address: '742 Evergreen Terrace',
  id_front_path: 'private-ids/101/front-abc.jpg',
  staff_name: 'Casey Cashier',
  drawer_total: 18450.25,
  other_members: [{ first_name: 'Other', last_name: 'Member' }],
};

test('counter iPad pairs by code, shows only the player, returns the signature, and forgets itself when unpaired', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  test.skip(!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin), 'loopback fixtures only');

  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.routeWebSocket('**/*', (ws) => ws.close());
  let revoked = false;
  const claims: string[] = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    if (url.pathname === '/api/commander/desk-display/device') {
      const body = route.request().postDataJSON() || {};
      if (body.action === 'claim') {
        claims.push(body.code);
        if (body.code !== 'ABC234') {
          return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'CODE_NOT_FOUND' } }) });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { token: 'dd1.fixture.sig', venue_id: VENUE_ID, venue_name: 'Test Poker Club', desk_label: 'Front Desk', channel_key: CHANNEL_KEY } }),
        });
      }
      if (body.action === 'status') {
        if (revoked || route.request().headers()['x-desk-display-token'] !== 'dd1.fixture.sig') {
          return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'DESK_DISPLAY_UNPAIRED' } }) });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { paired: true, venue_id: VENUE_ID, venue_name: 'Test Poker Club', desk_label: 'Front Desk', channel_key: CHANNEL_KEY } }),
        });
      }
    }
    if (url.pathname.startsWith('/api/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
    }
    return route.continue();
  });

  const pad = await context.newPage();
  await pad.goto('/commander/desk-display');
  await expect(pad.getByTestId('desk-pair-form')).toBeVisible();
  // No staff header on the counter screen.
  await expect(pad.locator('[data-public-commander-header]')).toHaveCount(0);

  await pad.getByTestId('desk-pair-code').fill('zzzzzz');
  await pad.getByTestId('desk-pair-submit').click();
  // Exclude Next's empty route announcer. The pairing form must show the invalid-code refusal.
  const refusal = pad.getByTestId('desk-pair-form').getByRole('alert').filter({ hasText: /Not Valid/i });
  await expect(refusal).toBeVisible();
  await expect(refusal).toHaveText('That Code Is Not Valid Or Has Expired');

  await pad.getByTestId('desk-pair-code').fill('abc234');
  await pad.getByTestId('desk-pair-submit').click();
  await expect(pad.getByTestId('desk-idle')).toContainText('Test Poker Club');
  expect(claims).toEqual(['ZZZZZZ', 'ABC234']);

  // The stand-in staff desk.
  const desk = await context.newPage();
  await desk.goto('/robots.txt');
  await desk.evaluate((name) => {
    const w = window as any;
    w.__inbox = [];
    w.__bc = new BroadcastChannel(name);
    w.__bc.onmessage = (e: MessageEvent) => w.__inbox.push(e.data);
    let n = 0;
    w.__send = (payload: unknown) => w.__bc.postMessage({ msgId: `desk-${n += 1}`, event: 'desk_snapshot', payload });
  }, CHANNEL);
  const send = (payload: Record<string, unknown>) => desk.evaluate((p) => (window as any).__send(p), payload);
  const inbox = () => desk.evaluate(() => (window as any).__inbox.map((m: any) => m.payload));

  // (a) name and contact confirmation, with back-office fields stripped.
  await send({ mode: 'details', venue_name: 'Test Poker Club', session_nonce: NONCE, ...PLAYER, ...SECRETS });
  await expect(pad.getByTestId('desk-detail-name')).toHaveText('Jordan Lee');
  await expect(pad.getByTestId('desk-detail-email')).toHaveText('jordan@example.com');
  const detailsHtml = await pad.content();
  for (const v of ['D123-4567-8901', '1984-03-09', 'Evergreen', 'private-ids', 'Casey', '18450', 'Other Member']) {
    expect(detailsHtml).not.toContain(v);
  }
  await pad.getByTestId('desk-looks-right').click();
  await expect.poll(async () => (await inbox()).map((r: any) => r.type)).toContain('details_confirmed');
  expect((await inbox()).find((r: any) => r.type === 'details_confirmed').session_nonce).toBe(NONCE);

  // (b) waiver and signature pad: the signature flows back to the desk.
  await send({ mode: 'waiver', venue_name: 'Test Poker Club', session_nonce: NONCE, ...PLAYER, ...SECRETS, require_waiver: true, waiver_version: 'v2', waiver_text: 'Follow All Posted House Rules.' });
  await expect(pad.getByTestId('desk-waiver-text')).toHaveText('Follow All Posted House Rules.');
  await expect(pad.getByTestId('desk-submit-signature')).toBeDisabled();
  await pad.getByTestId('desk-waiver-agree').check();
  const box = await pad.getByTestId('desk-signature-canvas').boundingBox();
  if (!box) throw new Error('signature canvas missing');
  await pad.mouse.move(box.x + 30, box.y + box.height / 2);
  await pad.mouse.down();
  for (let i = 1; i <= 12; i += 1) await pad.mouse.move(box.x + 30 + i * 20, box.y + box.height / 2 + (i % 2 ? 15 : -15));
  await pad.mouse.up();
  await pad.getByTestId('desk-submit-signature').click();
  await expect(pad.getByTestId('desk-signed')).toBeVisible();
  await expect.poll(async () => (await inbox()).map((r: any) => r.type)).toContain('waiver_signed');
  const signed = (await inbox()).find((r: any) => r.type === 'waiver_signed');
  expect(signed.waiver_accepted).toBe(true);
  expect(signed.waiver_version).toBe('v2');
  expect(signed.waiver_signature).toMatch(/^data:image\/png;base64,/);

  // (d) the finished Digital Member Card QR.
  await send({ mode: 'complete', venue_name: 'Test Poker Club', session_nonce: NONCE, ...PLAYER, ...SECRETS, member_number: 'TPC-00042', digital_pass_url: 'https://commander.smarter.poker/commander/pass/fixture-token' });
  await expect(pad.getByTestId('desk-card-qr')).toBeVisible();
  await expect(pad.getByTestId('desk-member-number')).toHaveText('TPC-00042');
  expect(await pad.content()).not.toContain('1984-03-09');

  // Back to the club welcome screen when the desk is done.
  await send({ mode: 'idle', venue_name: 'Test Poker Club', session_nonce: NONCE, ...PLAYER });
  await expect(pad.getByTestId('desk-idle')).toBeVisible();
  await expect(pad.getByText('Jordan')).toHaveCount(0);

  // Player data is never written to the iPad's storage: only the pairing token.
  const stored = await pad.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).not.toContain('jordan@example.com');
  expect(stored).not.toContain('Jordan');

  // Staff unpair: the next pairing check refuses the token and the iPad forgets it.
  revoked = true;
  await pad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(pad.getByTestId('desk-pair-form')).toBeVisible();
  expect(await pad.evaluate(() => localStorage.getItem('commander_desk_display_token'))).toBeNull();

  await context.close();
});
