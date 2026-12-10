import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import bwipjs from 'bwip-js';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ retries: 0 });

const wasm = resolve(__dirname, '../../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');
prepareZXingModule({ overrides: { locateFile: () => wasm, wasmBinary: readFileSync(wasm) } });

const venueId = 990001;
const games = ['NLH 1/2', 'NLH 2/5', 'NLH 5/10', 'PLO 1/2', 'PLO 2/5', 'MIXED 5/10'];
const notice = 'Please check in at the floor desk before the evening tournament begins.';
const tables = games.map((label, i) => {
  const [game_type, stakes] = label.split(' ');
  return { id: 'table-' + i, table_number: i + 1, game_type, stakes, mode: 'cash', status: 'in_use', current_game_id: 'game-' + i, max_seats: 9, seats: [] };
});

const mainTable = { ...tables[5], id: 'table-main', current_game_id: 'game-main', table_number: 7 };
const unlinkedTable = { ...tables[5], id: 'table-independent', current_game_id: 'game-independent', table_number: 8 };
const chainMain = { id: mainTable.current_game_id, table_number: 7 };
const chainFeeder = { id: tables[5].current_game_id, table_number: 6, is_must_move: true, parent_game_id: chainMain.id, move_target_game_id: chainMain.id };

function entry(id: string, player_name: string, game: string, position: number, status = 'waiting') {
  const [game_type, stakes] = game.split(' ');
  const now = new Date().toISOString();
  return { id, player_name, game_type, stakes, position, status, signup_method: 'walk_in', created_at: now, called_at: status === 'called' ? now : null, last_called_at: status === 'called' ? now : null, called_table_number: null as number | null };
}

async function room(page: Page, context: BrowserContext, baseURL: string | undefined, entries: ReturnType<typeof entry>[] = [], announcement = '', publicWaitlistAvailable = true) {
  const origin = new URL(baseURL || '').origin;
  if (!/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(origin)) throw new Error('Waitlist fixtures require a local server.');
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const errors: string[] = [];
  const qrRequests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(({ origin, venueId }) => {
    if (location.origin !== origin) return;
    const now = Date.now();
    const venue = { id: venueId, name: 'Fixture Poker Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'fixture-staff', venue_id: venueId, venue_name: venue.name, display_name: 'Floor Host', role: 'owner', auth_type: 'pin', pin_verified: true, sig: 'synthetic-local-credential', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
  }, { origin, venueId });
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS', 'access-control-allow-headers': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      let data: unknown = {};
      if (req.method() === 'GET') {
        if (path === '/tables') data = { tables: [...tables, mainTable, unlinkedTable] };
        if (path === '/games/must-move-status') data = { must_move_groups: [{ game_type: 'MIXED', stakes: '5/10', main: chainMain, chain: [chainMain, chainFeeder] }] };
        if (path === '/waitlist/table-changes') data = { requests: [{ id: 'pref-1', player_name: 'Riley North', from_table: 6, from_seat: 1, target_table: 'any' }] };
        if (path === '/settings') data = { venue_profile: { id: venueId, name: 'Fixture Poker Room', public_waitlist_available: publicWaitlistAvailable }, show_player_names_on_display: false, desk_customization: { gameTypes: games, tickerMessage: announcement } };
        if (path === '/waitlist') data = entries;
        if (path === '/social/pages' || path === '/game-types') data = [];
      } else if (path.startsWith('/waitlist')) {
        const body = req.postDataJSON();
        writes.push({ path, body });
        if (req.method() === 'POST' && path === '/waitlist') {
          const added = entry('added', body.player_name, body.game_type + ' ' + body.stakes, entries.length + 1);
          entries.push(added);
          data = added;
        } else if (req.method() === 'POST' && path === '/waitlist/added/call') {
          const called = entries.find(row => row.id === 'added')!;
          called.status = 'called';
          called.last_called_at = called.called_at = new Date().toISOString();
          data = { call_count: 1, notifications_sent: 0 };
        } else if (req.method() === 'POST' && path === '/waitlist/seat') {
          entries = entries.filter(row => row.id !== body.waitlist_id);
        } else return route.fulfill({ status: 405, headers, json: { success: false } });
      }
      return route.fulfill({ headers, json: { success: true, ok: true, data } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: url.pathname.endsWith('/poker_venues') ? { timezone: 'America/Chicago' } : [] });
    if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({ headers, json: { user: null, session: null } });
    if (url.origin === 'https://api.qrserver.com' && url.pathname === '/v1/create-qr-code/') {
      qrRequests.push(url.toString());
      // Model only the image service. The actual card must size, preserve and display a scannable code.
      const body = await bwipjs.toBuffer({ bcid: 'qrcode', text: url.searchParams.get('data') || 'missing', scale: 3, padding: 8, backgroundcolor: 'FFFFFF' });
      return route.fulfill({ contentType: 'image/png', body });
    }
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return { writes, errors, qrRequests };
}

async function bounds(locator: Locator) {
  await expect(locator).toBeVisible();
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('Visible element has no layout box');
  return rect;
}

test('a host adds, calls, and seats from the selected game and the desk reads back the result', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await room(page, context, baseURL);
  await page.goto('/commander/waitlist/desk');
  for (const game of games) await expect(page.getByRole('region', { name: game, exact: true })).toBeVisible();
  const card = page.getByRole('region', { name: 'MIXED 5/10', exact: true });
  await expect(card).toContainText(/T6\s+Feeder/i);
  await expect(card).toContainText(/T7\s+Main/i);
  await expect(card).not.toContainText(/T8\s+(?:Main|Feeder)/i);
  await card.getByRole('button', { name: 'Add player to MIXED 5/10' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add Player To Waitlist' });
  await dialog.getByPlaceholder('Enter Player Name').fill('Jordan River');
  await dialog.getByRole('button', { name: 'Add To Waitlist', exact: true }).click();
  await card.getByRole('button', { name: 'Call Jordan River' }).click();
  await card.getByRole('button', { name: 'Seat Jordan River' }).click();
  const feeder = page.getByRole('group', { name: 'Table 6', exact: true });
  await expect(feeder).toContainText(/Feeder/i);
  await expect(page.getByRole('group', { name: 'Table 7', exact: true })).toContainText(/Main/i);
  await expect(page.getByRole('group', { name: 'Table 8', exact: true })).not.toContainText(/Main|Feeder/i);
  await feeder.getByRole('button', { name: /^1\s*Open$/i }).click();
  await expect(card.getByText('Jordan River', { exact: true })).toHaveCount(0);
  expect(state.writes.map(write => write.path)).toEqual(['/waitlist', '/waitlist/added/call', '/waitlist/seat']);
  expect(state.writes[0].body).toMatchObject({ venue_id: venueId, game_type: 'MIXED', stakes: '5/10', player_name: 'Jordan River' });
  expect(state.writes[2].body).toMatchObject({ waitlist_id: 'added', table_id: 'table-5', table_number: 6, seat_number: 1 });
  await page.reload();
  await expect(card).toBeVisible();
  await expect(card.getByText('Jordan River')).toHaveCount(0);
  expect(state.errors).toEqual([]);
});

test('a narrow desk holds its selected game through a rotation interval', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requester = { ...entry('transfer', 'Taylor Birch', games[4], 1), signup_method: 'table_change' };
  const state = await room(page, context, baseURL, [requester]);
  await page.goto('/commander/waitlist/desk');
  const selector = page.getByRole('combobox', { name: 'Game', exact: true });
  await selector.selectOption({ label: 'PLO 2/5' });
  await page.clock.install();
  await page.clock.fastForward(11000);
  await expect(page.getByRole('region', { name: 'PLO 2/5', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: games[0], exact: true })).toBeHidden();
  const search = page.getByRole('searchbox', { name: 'Search waitlist players' });
  await search.fill('Birch');
  await expect(page.getByRole('region', { name: 'PLO 2/5', exact: true })).toContainText('Taylor Birch');
  await search.fill('');
  await page.getByRole('combobox', { name: 'Source filter' }).selectOption('table_change');
  await expect(selector.locator('option')).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Source filter' }).selectOption('all');
  await page.getByRole('button', { name: 'Table changes (2)' }).click();
  const drawer = page.getByRole('dialog', { name: 'Table Change Queue' });
  await expect(drawer).toContainText('Taylor Birch');
  await expect(drawer).toContainText('Riley North');
  await drawer.getByRole('button', { name: 'Add Seat Preference' }).click();
  await expect(drawer.getByLabel('Table Change Player Name')).toBeVisible();
  await drawer.getByRole('button', { name: 'Close Table Change Queue' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.getByRole('button', { name: /history/i }).first()).toBeVisible();
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});

for (const [width, height] of [[1920, 1080], [768, 1024], [390, 844]]) {
  test('public QR and announcement have dedicated space at ' + width + 'x' + height, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height });
    const state = await room(page, context, baseURL, [
      entry('waiting', 'Morgan Cassidy', games[0], 1),
      { ...entry('called', 'Alex Johnson', games[5], 1, 'called'), called_table_number: 6 },
    ], notice);
    await page.goto('/commander/displays/waitlist?venue_id=' + venueId + '&preview=1');
    const call = page.getByRole('status', { name: 'Seat calls' });
    await expect(call).toContainText('Alex J.');
    await expect(call).toContainText(games[5]);
    await expect(call).toContainText(/Table 6/i);
    const firstCard = page.getByRole('article', { name: games[0], exact: true });
    await expect(firstCard).toContainText('1 waiting', { ignoreCase: true });
    await expect(firstCard).toContainText('Morgan C.');
    await expect(page.getByText(/Cassidy|Johnson/)).toHaveCount(0);
    const footer = page.getByLabel('Player display footer');
    const qr = footer.getByRole('link', { name: 'Scan To Join', exact: true });
    const message = footer.getByLabel('Room announcement');
    await expect(message).toContainText(notice);
    const q = await bounds(qr);
    const m = await bounds(message);
    expect(m.x + m.width <= q.x + 1 || m.y + m.height <= q.y + 1, 'Announcement and QR have disjoint layout boxes').toBe(true);
    expect(q.x + q.width).toBeLessThanOrEqual(width + 1);
    expect(q.y + q.height).toBeLessThanOrEqual(height + 1);
    const joinURL = 'https://smarter.poker/hub/commander/waitlist/' + venueId;
    await expect(qr).toHaveAttribute('href', joinURL);
    const qrSource = new URL((await qr.locator('img').getAttribute('src'))!);
    expect(qrSource.searchParams.get('data')).toBe(joinURL);
    const scan = await readBarcodes(await qr.locator('img').screenshot(), { formats: ['QRCode'] });
    expect(scan.map(result => result.text)).toEqual([joinURL]);
    for (const card of await page.getByRole('article').all()) {
      const box = await bounds(card);
      expect(box.y + box.height).toBeLessThanOrEqual(q.y + 1);
    }
    await page.getByRole('button', { name: /^Next (waitlist )?page$/i }).click();
    await expect(firstCard).toBeHidden();
    await expect(call).toContainText('Alex J.');
    expect((await bounds(qr)).y).toBeCloseTo(q.y, 0);
    expect(state.writes).toEqual([]);
    expect(state.errors).toEqual([]);
  });
}

test('an open display removes its QR when the eligibility refresh fails', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await page.clock.install();
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  const footer = page.getByLabel('Player Display Footer');
  const qr = footer.getByRole('link', { name: 'Scan To Join', exact: true });
  await expect(qr).toBeVisible();
  await context.route('**/api/commander/settings*', route => route.fulfill({ status: 503, json: { success: false } }));
  await page.clock.fastForward(30001);
  await expect(footer.getByText('Join At The Desk', { exact: true })).toBeVisible();
  await expect(qr).toHaveCount(0);
});

for (const scenario of [
  { description: 'disabled venue', requestedVenue: venueId, eligible: false },
  { description: 'different venue in settings', requestedVenue: venueId + 1, eligible: true },
]) {
  test('a ' + scenario.description + ' directs players to the desk', async ({ page, context, baseURL }) => {
    const state = await room(page, context, baseURL, [], '', scenario.eligible);
    await page.goto('/commander/displays/waitlist?venue_id=' + scenario.requestedVenue);
    await expect(page.getByRole('article', { name: games[0], exact: true })).toBeVisible();
    const footer = page.getByLabel('Player Display Footer');
    await expect(footer.getByText('Join At The Desk', { exact: true })).toBeVisible();
    await expect(footer.getByRole('link')).toHaveCount(0);
    expect(state.qrRequests).toEqual([]);
    expect(state.errors).toEqual([]);
  });
}

test('a long queue reaches its final player and missing settings keep player names private', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const entries = Array.from({ length: 18 }, (_, i) => entry('entry-' + i, 'Guest' + (i + 1) + ' Surname', games[0], i + 1));
  const state = await room(page, context, baseURL, entries);
  await context.route('**/api/commander/settings*', route => route.fulfill({ status: 503, json: { success: false } }));
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId + '&preview=1&scale=large');
  await expect(page.getByRole('article', { name: games[0] })).toContainText('Guest1 S.');
  const found = new Set<string>();
  const counter = page.getByText(/^Page \d+\/\d+$/i);
  const count = Number((await counter.innerText()).split('/')[1]);
  expect(count).toBeGreaterThan(2);
  for (let index = 0; index < count; index++) {
    if (index > 0) await page.getByRole('button', { name: /^Next (waitlist )?page$/i }).click();
    await expect(counter).toHaveText('Page ' + (index + 1) + '/' + count);
    const footer = await bounds(page.getByLabel('Player display footer'));
    const names = page.getByText(/^Guest\d+ S\.$/);
    for (const name of await names.all()) {
      const box = await bounds(name);
      expect(box.y + box.height, 'entire player row clears the footer').toBeLessThanOrEqual(footer.y + 1);
      found.add((await name.textContent())!.trim());
    }
    await expect(page.getByText(/Surname/)).toHaveCount(0);
  }
  expect(found.size).toBe(entries.length);
  const footer = page.getByLabel('Player Display Footer');
  await expect(footer.getByText('Join At The Desk', { exact: true })).toBeVisible();
  await expect(footer.getByRole('link')).toHaveCount(0);
  expect(state.qrRequests).toEqual([]);
  await expect(page.getByLabel('Room announcement')).toHaveCount(0);
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});
