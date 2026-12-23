/** The everyday TV Displays view: live TVs, Change Channel, Add A TV, and Settings for the rest. */
import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

const EVENTS = ['a', 'b'].map((c, i) => ({ id: `${c}0000000-0000-4000-8000-00000000000${i + 1}`, name: ['Noon Turbo', 'Night Flight'][i], status: 'running', venue_id: 990001 }));

async function room(context: BrowserContext, baseURL: string | undefined, events = EVENTS.slice(0, 1)) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic TV fixtures require a local server.');
  const now = () => new Date().toISOString();
  const tv = (id: string, name: string, mode: string, online: boolean) => ({
    id: `row-${id}`, device_id: id, device_name: name, device_type: 'tv', venue_id: 990001, display_mode: mode, rotation_screens: [], rotation_interval: 30,
    is_online: online, last_heartbeat: online ? now() : '2026-12-16T18:00:00.000Z', reported_screen: mode, reported_at: online ? now() : null,
    config: { telemetry: {} }, assignment_locked: false, assignment_version: 1, updated_at: now(),
  });
  const tvs = [tv('tv-old', 'Bar TV', 'high_hand', false), tv('tv-wait', 'Waiting List TV', 'waitlist', true)];
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = [];
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript((o) => {
    if (location.origin !== o) return;
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'tv-fixture', role: 'owner', venue_id: 990001, venue_name: 'TV Test Room', auth_type: 'pin', pin_verified: true, sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now() + 864e5).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'TV Test Room', timezone: 'America/Chicago' }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, status: 'active', tier: 'enterprise' }));
  }, origin);
  await context.route('**/*', async (route) => {
    const req = route.request(); const url = new URL(req.url());
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace('/api/commander', '');
    const ok = (data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) });
    if (req.method() !== 'GET') {
      const body = req.postDataJSON?.() || {};
      writes.push({ method: req.method(), path, body });
      if (path === '/displays/pair') {
        const old = tvs.find((d) => d.device_id === body.replace_device_id);
        if (old) Object.assign(old, { device_id: body.device_id, is_online: true, last_heartbeat: now() });
        else tvs.push(tv(body.device_id, body.device_name, body.display_mode, true));
        return ok({ device_id: body.device_id });
      }
      const target = tvs.find((d) => path === `/displays/${d.device_id}/config`);
      if (target) Object.assign(target, { display_mode: body.display_mode, clock_tournament_id: body.clock_tournament_id ?? null, ...(body.rotation_screens ? { rotation_screens: body.rotation_screens } : {}) });
      return ok({});
    }
    if (path === '/displays') return ok({ displays: tvs });
    if (path === '/tournaments') return ok({ tournaments: events });
    return ok({});
  });
  return { tvs, writes };
}

test('the page opens on the live TVs, and two taps change a channel', async ({ page, context, baseURL }) => {
  const { writes } = await room(context, baseURL);
  await page.goto('/commander/displays');
  const list = page.getByRole('list', { name: 'Live TVs' });
  await expect(list.getByRole('heading')).toHaveText(['Waiting List TV', 'Bar TV']);
  await expect(page.getByTestId('tv-advanced')).toHaveCount(0);
  await expect(page.getByRole('button')).not.toContainText(['Commission TV']);
  await list.getByRole('button', { name: 'Change Channel On Waiting List TV' }).click();
  await list.getByRole('group', { name: 'Channels' }).getByRole('button', { name: 'Tournament Clock' }).click();
  await expect(page.getByText('Channel Changed')).toBeVisible();
  const change = writes.find((w) => w.path === '/displays/tv-wait/config');
  expect(change?.body).toMatchObject({ display_mode: 'live_clock', clock_tournament_id: null });
  await expect(page.getByTestId('live-tv-tv-wait')).toContainText('Tournament Clock');
});

test('a disconnected TV comes back with its code and keeps its record', async ({ page, context, baseURL }) => {
  const { writes } = await room(context, baseURL);
  await page.goto('/commander/displays');
  const card = page.getByTestId('live-tv-tv-old');
  await expect(card).toContainText('Not Connected');
  await card.getByLabel('Code From Bar TV').fill('k7p-4mx');
  await card.getByRole('button', { name: 'Reconnect' }).click();
  await expect(page.getByText('TV Reconnected')).toBeVisible();
  const body = writes.find((w) => w.path === '/displays/pair')?.body;
  expect(body).toMatchObject({ code: 'K7P4MX', replace_device_id: 'tv-old', device_name: 'Bar TV', inherit_replaced_settings: true });
});

test('Add A TV takes a code and one tap, and a scanned code is already typed', async ({ page, context, baseURL }) => {
  const { writes } = await room(context, baseURL, EVENTS);
  await page.goto('/commander/displays?claim_tv=QWE234&device_id=tv-qwe234');
  const add = page.getByTestId('add-tv');
  await expect(add.getByLabel('Code From The TV')).toHaveValue('QWE234');
  await add.getByRole('button', { name: 'Waiting List' }).click();
  await expect(add).toHaveCount(0);
  expect(writes.find((w) => w.path === '/displays/pair')?.body).toMatchObject({ code: 'QWE234', display_mode: 'waitlist', device_name: 'Waiting List TV 2' });
  await page.getByRole('button', { name: 'Add A TV' }).click();
  await expect(add.getByRole('button', { name: 'High Hand' })).toBeDisabled();
  await add.getByLabel('Code From The TV').fill('ABC234');
  await add.getByRole('button', { name: 'Night Flight' }).click();
  await expect.poll(() => writes.filter((w) => w.path === '/displays/pair').at(-1)?.body).toMatchObject({ code: 'ABC234', display_mode: 'clock', clock_tournament_id: EVENTS[1].id });
});

test('Settings holds everything else, returns in one tap, and nothing overflows a phone', async ({ page, context, baseURL }) => {
  await room(context, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/commander/displays');
  await expect(page.getByRole('list', { name: 'Live TVs' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByTestId('tv-advanced')).toBeVisible();
  await page.getByRole('button', { name: 'Back To Live TVs' }).click();
  await expect(page.getByTestId('tv-advanced')).toHaveCount(0);
  await expect(page.getByTestId('live-tv-home')).toBeVisible();
});

test('a live TV that is not full screen says to press OK, and stops saying it once it is', async ({ page, context, baseURL }) => {
  const { tvs } = await room(context, baseURL);
  const telemetry = { is_fire_tv: true, is_fullscreen: false } as Record<string, unknown>;
  (tvs[1].config as { telemetry: Record<string, unknown> }).telemetry = telemetry;
  await page.goto('/commander/displays');
  const card = page.getByTestId('live-tv-tv-wait');
  await expect(card).toContainText("Not Full Screen. Press OK On This TV's Remote.");
  await expect(page.getByTestId('live-tv-tv-old')).not.toContainText('Not Full Screen');
  telemetry.is_fullscreen = true;
  await page.reload();
  await expect(card).toContainText('Live');
  await expect(card).not.toContainText('Not Full Screen');
});

const ALL_SCREENS = ['waitlist', 'live_clock', 'high_hand', 'promotions', 'leaderboard', 'tables', 'freerolls', 'announcements'];

test('a tap anywhere in a live TV frame opens its channels, and the current one is lit', async ({ page, context, baseURL }) => {
  const { tvs, writes } = await room(context, baseURL, EVENTS);
  Object.assign(tvs[1], { display_mode: 'clock' }); // follows the room, no event pinned
  await page.goto('/commander/displays');
  const card = page.getByTestId('live-tv-tv-wait');
  const channels = card.getByRole('group', { name: 'Channels' });
  for (const spot of ['heading', 'status', 'corner'] as const) {
    if (spot === 'heading') await card.getByRole('heading', { name: 'Waiting List TV' }).click();
    if (spot === 'status') await card.getByText('Live', { exact: true }).click();
    if (spot === 'corner') await card.click({ position: { x: 6, y: 6 } });
    await expect(channels).toBeVisible();
    await expect(channels.getByRole('button', { name: 'Tournament Clock' })).toHaveAttribute('aria-pressed', 'true');
    await card.getByRole('button', { name: 'Back' }).click();
    await expect(channels).toHaveCount(0);
  }
  // The button still works from a keyboard, a disconnected TV keeps its code box, and looking changes nothing.
  await card.getByRole('button', { name: 'Change Channel On Waiting List TV' }).press('Enter');
  await expect(channels).toBeVisible();
  await page.getByTestId('live-tv-tv-old').getByRole('heading').click();
  await expect(page.getByTestId('live-tv-tv-old').getByRole('group', { name: 'Channels' })).toHaveCount(0);
  expect(writes.filter((w) => w.path.endsWith('/config'))).toEqual([]);
});

test('a locked TV does not open', async ({ page, context, baseURL }) => {
  const { tvs } = await room(context, baseURL);
  Object.assign(tvs[1], { assignment_locked: true });
  await page.goto('/commander/displays');
  const card = page.getByTestId('live-tv-tv-wait');
  await expect(card).toContainText('Channel Locked');
  await card.getByRole('heading').click();
  await expect(card.getByRole('group', { name: 'Channels' })).toHaveCount(0);
});

test('Rotate Some sends the picked displays in tap order, and Rotate All really sends all of them', async ({ page, context, baseURL }) => {
  const { tvs, writes } = await room(context, baseURL);
  Object.assign(tvs[1], { rotation_screens: ['waitlist', 'high_hand', 'promotions'] }); // the short list Rotate All used to replay
  await page.goto('/commander/displays');
  const card = page.getByTestId('live-tv-tv-wait');
  const last = () => writes.filter((w) => w.path === '/displays/tv-wait/config').at(-1)?.body;
  await card.click({ position: { x: 6, y: 6 } });
  await card.getByRole('button', { name: 'Rotate All' }).click();
  await expect(card).toContainText('Rotating All');
  expect(last()).toMatchObject({ display_mode: 'rotation', rotation_screens: ALL_SCREENS });

  await card.click({ position: { x: 6, y: 6 } });
  await card.getByRole('button', { name: 'Rotate Some' }).click();
  const displays = card.getByRole('group', { name: 'Displays To Rotate' });
  await expect(card.getByRole('button', { name: 'Pick At Least 2' })).toBeDisabled();
  await displays.getByRole('button', { name: 'High Hand' }).click();
  await expect(card.getByRole('button', { name: 'Pick At Least 2' })).toBeDisabled();
  for (const name of ['Waiting List', 'Leaderboard', 'Tournament Clock']) await displays.getByRole('button', { name }).click();
  await displays.getByRole('button', { name: 'Leaderboard' }).click(); // a second tap takes it off
  await card.getByRole('button', { name: 'Start Rotating' }).click();
  await expect(card).toContainText('Rotating Some');
  expect(last()).toMatchObject({ display_mode: 'rotation', clock_tournament_id: null, rotation_screens: ['high_hand', 'waitlist', 'live_clock'] });

  // Opening it again shows what the TV rotates now.
  await card.click({ position: { x: 6, y: 6 } });
  await expect(card.getByRole('button', { name: 'Rotate Some' })).toHaveAttribute('aria-pressed', 'true');
  await expect(card.getByRole('button', { name: 'Rotate All' })).toHaveAttribute('aria-pressed', 'false');
  await card.getByRole('button', { name: 'Rotate Some' }).click();
  await expect(displays.getByRole('button', { name: 'High Hand' })).toHaveAttribute('aria-pressed', 'true');
  await expect(displays.getByRole('button', { name: 'Leaderboard' })).toHaveAttribute('aria-pressed', 'false');
});

test('a screen Settings put in the rotation stays listed, and a new TV can rotate some', async ({ page, context, baseURL }) => {
  const { tvs, writes } = await room(context, baseURL);
  Object.assign(tvs[1], { display_mode: 'rotation', rotation_screens: ['waitlist', 'dealers'] });
  await page.goto('/commander/displays');
  const card = page.getByTestId('live-tv-tv-wait');
  await card.click({ position: { x: 6, y: 6 } });
  await card.getByRole('button', { name: 'Rotate Some' }).click();
  await expect(card.getByRole('group', { name: 'Displays To Rotate' }).getByRole('button', { name: /Dealer/ })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Add A TV' }).click();
  const add = page.getByTestId('add-tv');
  await add.getByLabel('Code From The TV').fill('ABC234');
  await add.getByRole('button', { name: 'Rotate Some' }).click();
  await add.getByRole('button', { name: 'Promotions' }).click();
  await add.getByRole('button', { name: 'Free Rolls' }).click();
  await add.getByRole('button', { name: 'Start Rotating' }).click();
  await expect(add).toHaveCount(0);
  expect(writes.find((w) => w.path === '/displays/pair')?.body).toMatchObject({ display_mode: 'rotation', device_name: 'Rotating TV', rotation_screens: ['promotions', 'freerolls'] });
});
