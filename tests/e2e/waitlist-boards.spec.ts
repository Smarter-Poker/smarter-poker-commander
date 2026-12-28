import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ retries: 0 });

const wasm = resolve(__dirname, '../../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');
prepareZXingModule({ overrides: { locateFile: () => wasm, wasmBinary: Uint8Array.from(readFileSync(wasm)).buffer as ArrayBuffer } });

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

// Game name and stakes are drop-downs; a name or stakes on neither list goes in through its custom entry.
async function nameGame(scope: Page | Locator, name: string, stakes: string) {
  for (const [list, own, value] of [['Game Name', 'Custom Game Name', name], ['Stakes', 'Custom Stakes', stakes]]) {
    const select = scope.getByLabel(list, { exact: true });
    await expect(select).toBeVisible();
    const offered = await select.locator('option').evaluateAll(all => all.map(option => (option as HTMLOptionElement).value));
    if (offered.includes(value)) await select.selectOption(value);
    else {
      await select.selectOption('::custom');
      await scope.getByLabel(own, { exact: true }).fill(value);
    }
  }
}

function entry(id: string, player_name: string, game: string, position: number, status = 'waiting') {
  const [game_type, stakes] = game.split(' ');
  const now = new Date().toISOString();
  return { id, player_name, game_type, stakes, position, status, signup_method: 'walk_in', created_at: now, called_at: status === 'called' ? now : null, last_called_at: status === 'called' ? now : null, called_table_number: null as number | null };
}

type WaitlistEntry = ReturnType<typeof entry> & { place_in_line?: number | null; live_wait_minutes?: number; notes?: string };

async function room(page: Page, context: BrowserContext, baseURL: string | undefined, entries: WaitlistEntry[] = [], announcement = '', publicWaitlistAvailable = true, mode: 'join' | 'view' = 'join') {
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
        if (path === '/waitlist/venue/' + venueId) data = { venue_id: venueId, waitlists: [], mobile_waitlist_mode: mode };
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
          const added = { ...entry('added', body.player_name, '', entries.length + 1), game_type: body.game_type, stakes: body.stakes };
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
      return route.abort('blockedbyclient');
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

test('desk shows per-game online access and preserves exact identifiers behind readable signup choices', async ({ page, context, baseURL }) => {
  const queued = { ...entry('queue-only', 'Casey Lane', games[0], 1), game_type: 'BIG O', stakes: '10/20' };
  const state = await room(page, context, baseURL, [queued]);
  await page.route('**/waitlist/venue/*', route => route.fulfill({ json: { success: true, data: {
    venue_id: venueId, mobile_waitlist_mode: 'join', mobile_waitlist_reason: 'open',
    mobile_games: [{ game_type: 'nlh', stakes: '$1/$2', kind: 'running' }, { game_type: 'BIG O', stakes: '10/20', kind: 'interest' }],
  } } }));
  await page.route('**/game-types*', route => route.fulfill({ json: { success: true, data: [
    { short_code: 'PLO_X', name: 'Five Card Omaha', stakes: '5/10' },
    { short_code: 'PLO_Y', name: 'Five Card Omaha', stakes: '5/10' },
  ] } }));
  await page.goto('/commander/waitlist/desk');
  await expect(page.getByRole('region', { name: games[0], exact: true })).toContainText('Running · Join Online');
  await expect(page.getByRole('region', { name: 'BIG O 10/20', exact: true })).toContainText('Interest List · Join Online');
  await expect(page.getByRole('region', { name: games[1], exact: true })).toContainText('Join At Desk');
  await page.getByRole('button', { name: 'Add Player To BIG O 10/20' }).click();
  const form = page.getByRole('dialog', { name: 'Add Player To Waitlist' });
  await expect(form.getByRole('button', { name: 'BIG O 10/20', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await form.getByRole('button', { name: 'Five Card Omaha 5/10 (PLO_Y)', exact: true }).click();
  await expect(form.getByRole('button', { name: 'Five Card Omaha 5/10 (PLO_X)', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await form.getByPlaceholder('Enter Player Name').fill('Morgan Fern');
  await form.getByRole('button', { name: 'Add To 2 Waitlists' }).click();
  await expect.poll(() => state.writes.map(write => [write.body.game_type, write.body.stakes]).sort()).toEqual([['BIG O', '10/20'], ['PLO_Y', '5/10']]);
});

test('desk and TV public availability reads retain the same-origin browser session', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await page.addInitScript(() => {
    const nativeFetch = window.fetch;
    window.fetch = (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname.includes('/waitlist/venue/')) {
        if (request.credentials !== 'same-origin' || request.headers.has('x-staff-session') || request.headers.has('x-device-credential')) {
          return Promise.resolve(new Response(null, { status: 403 }));
        }
      }
      return nativeFetch(input, init);
    };
  });
  await page.goto('/commander/waitlist/desk');
  await expect(page.getByText(/Players Can Join Online/)).toBeVisible();
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId + '&preview=1');
  await expect(page.getByRole('link', { name: 'Scan To Join', exact: true })).toBeVisible();
});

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

test('desk search finds namesakes across all games and sources on a phone', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const first = { ...entry('first', 'Jordan Lake', games[0], 2), player_phone: '555-010-1122' };
  const called = { ...entry('called', 'Jordan Lake', games[4], 1, 'called'), player_phone: '(555) 010-3344' };
  await room(page, context, baseURL, [entry('ahead', 'Alex', games[0], 1), first, called]);
  await page.goto('/commander/waitlist/desk');
  const controls = page.getByRole('group', { name: 'Waitlist Controls' });
  await expect(controls.getByRole('button')).toHaveText(['Add Game', 'Add Player', 'Table Change', 'More']);
  const filter = page.getByRole('combobox', { name: 'Source filter' });
  await expect(filter).toHaveCount(0);
  await page.getByRole('button', { name: 'Add Player', exact: true }).click();
  await filter.selectOption('table_change');
  await page.getByRole('button', { name: 'Close Modal' }).click();
  const search = page.getByRole('searchbox', { name: 'Search Waitlist Players' });
  await search.fill('Jordan');
  const firstGame = page.getByRole('region', { name: games[0], exact: true });
  const secondGame = page.getByRole('region', { name: games[4], exact: true });
  await expect(firstGame.getByText('2. Jordan Lake')).toBeVisible();
  await expect(firstGame.getByText('Phone Ending 1122')).toBeVisible();
  await expect(secondGame.getByText('Called · Jordan Lake')).toBeVisible();
  await expect(secondGame.getByText('Phone Ending 3344')).toBeVisible();
  await search.fill('0103344');
  await expect(secondGame).toBeVisible();
  await expect(firstGame).toHaveCount(0);
  await search.fill('');
  await page.getByRole('button', { name: 'Add Player', exact: true }).click();
  await expect(filter).toHaveValue('table_change');
  await page.getByRole('button', { name: 'Close Modal' }).click();
  await expect(page.getByText('No Players Match This Filter')).toBeVisible();
});

test('seat preferences follow the origin and target table capacities', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await page.route(/\/api\/commander\/tables(?:\?|$)/, route => route.fulfill({ json: {
    success: true, data: { tables: [2, 6, 12].map((max_seats, i) => ({ ...tables[i], max_seats })) },
  } }));
  await page.goto('/commander/waitlist/desk');
  await page.getByRole('button', { name: 'Table Change', exact: true }).click();
  await page.getByRole('button', { name: 'Add Seat Preference' }).click();
  const origin = page.getByLabel('Origin Seat');
  const preference = page.getByLabel('Seat Preference', { exact: true });
  await page.getByLabel('Origin Table').selectOption('3');
  await origin.selectOption('12');
  await page.getByLabel('Target Table').selectOption('3');
  await preference.selectOption('12');
  await page.getByLabel('Origin Table').selectOption('2');
  await page.getByLabel('Target Table').selectOption('2');
  await expect(origin).toHaveValue('');
  await expect(preference).toHaveValue('any');
  await expect(origin.getByRole('option', { name: 'Seat 7' })).toHaveCount(0);
  await expect(preference.getByRole('option', { name: 'Seat 7' })).toHaveCount(0);
  await expect(preference.getByRole('option', { name: 'End Seats', exact: true })).toHaveCount(1);
  await preference.selectOption('middle');
  await page.getByLabel('Target Table').selectOption('1');
  await expect(preference).toHaveValue('any');
  await expect(preference.getByRole('option', { name: 'Middle Seats', exact: true })).toHaveCount(0);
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
  await page.getByRole('button', { name: 'Add Player', exact: true }).click();
  await page.getByRole('combobox', { name: 'Source filter' }).selectOption('table_change');
  await page.getByRole('button', { name: 'Close Modal' }).click();
  await expect(selector.locator('option')).toHaveCount(1);
  await page.getByRole('button', { name: 'Add Player', exact: true }).click();
  await page.getByRole('combobox', { name: 'Source filter' }).selectOption('all');
  await page.getByRole('button', { name: 'Close Modal' }).click();
  await page.getByRole('button', { name: 'Table Change', exact: true }).click();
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
    await expect(page.locator('[data-artwork="approved-global-header"]')).toHaveCount(0);
    await expect(page.locator('[data-public-commander-header]')).toHaveCount(0);
    const call = page.getByRole('status', { name: 'Seat calls' });
    await expect(call).toContainText('Alex J.');
    await expect(call).toContainText(games[5]);
    await expect(call).toContainText(/Table 6/i);
    const firstCard = page.getByRole('article', { name: games[0], exact: true });
    await expect(firstCard).toContainText('1 waiting', { ignoreCase: true });
    await expect(firstCard).toContainText('Morgan C.');
    await expect(firstCard.getByText(/^next up$/i)).toBeVisible();
    await expect(page.getByText(/Cassidy|Johnson/)).toHaveCount(0);
    const footer = page.getByLabel('Player display footer');
    const qr = footer.getByRole('group', { name: 'Mobile Waiting List' }).getByRole('link', { name: 'Scan To Join', exact: true });
    const message = footer.getByLabel('Room Announcement', { exact: true });
    await expect(message).toContainText(notice);
    const q = await bounds(qr);
    const lane = await bounds(footer.getByLabel('Room Announcements', { exact: true }));
    expect(lane.x + lane.width, 'Announcements stay beside the QR').toBeLessThanOrEqual(q.x + 1);
    expect(lane.y + lane.height).toBeGreaterThan(q.y);
    expect(lane.y).toBeLessThan(q.y + q.height);
    expect(q.x + q.width).toBeLessThanOrEqual(width + 1);
    expect(q.y + q.height).toBeLessThanOrEqual(height + 1);
    const board = await bounds(page.getByRole('main'));
    expect(board.y).toBeLessThanOrEqual(1);
    expect(board.y + board.height).toBeLessThanOrEqual(height + 1);
    const joinURL = 'https://smarter.poker/hub/commander/waitlist/' + venueId;
    await expect(qr).toHaveAttribute('href', joinURL);
    const scan = await readBarcodes(await qr.locator('svg').screenshot(), { formats: ['QRCode'] });
    expect(state.qrRequests).toEqual([]);
    expect(scan.map(result => result.text)).toEqual([joinURL]);
    for (const card of await page.getByRole('article').all()) {
      const box = await bounds(card);
      expect(box.y + box.height).toBeLessThanOrEqual(Math.min(q.y, lane.y) + 1);
    }
    await page.getByRole('button', { name: /^Next (waitlist )?page$/i }).click();
    await expect(firstCard).toBeHidden();
    await expect(call).toContainText('Alex J.');
    // Other pages wait behind the one on show, out of sight and out of the reading order.
    await expect(page.locator('[data-queue-page="shown"]').getByText(/^next up$/i)).toHaveCount(0);
    expect((await bounds(qr)).y).toBeCloseTo(q.y, 0);
    expect(state.writes).toEqual([]);
    expect(state.errors).toEqual([]);
  });
}

test('the announcements enter from the right and travel left without moving dealer rotation', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await room(page, context, baseURL, [entry('waiting', 'Morgan Cassidy', games[0], 1)], notice);
  await page.route('**/displays/room-board?*', route => route.fulfill({ json: { success: true, data: {
    dealer_rotation_tables: [1, 2, 3], table_breaks: [],
    must_move_chains: [{ feeder_table_number: 2, main_table_number: 1, game_type: 'NLH', stakes: '1/2' }],
  } } }));
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  const footer = page.getByLabel('Player Display Footer');
  const rotation = footer.getByLabel('Dealer Rotation And Table Breaks');
  const ticker = footer.getByLabel('Room Announcements', { exact: true });
  await expect(rotation).toContainText('Dealer Rotation · T1, T2, T3');
  await expect(ticker.getByText('MUST-MOVE:', { exact: false })).toBeAttached();
  const rotationBefore = await bounds(rotation);
  await expect.poll(() => ticker.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(1);
  const positions = await ticker.evaluate(el => {
    const animation = el.getAnimations({ subtree: true })[0];
    const duration = Number(animation.effect!.getTiming().duration);
    const message = el.querySelector('[aria-label="Room Announcement"]')!;
    animation.pause();
    animation.currentTime = 0;
    const start = message.getBoundingClientRect();
    animation.currentTime = duration * .5;
    const middle = message.getBoundingClientRect();
    animation.currentTime = duration * .999;
    const end = message.getBoundingClientRect();
    return { startX: start.left, middleX: middle.left, endX: end.right, lane: el.getBoundingClientRect().toJSON() };
  });
  expect(positions.startX).toBeGreaterThanOrEqual(positions.lane.right - 1);
  expect(positions.middleX).toBeLessThan(positions.startX - 20);
  expect(positions.endX).toBeLessThan(positions.lane.left + 2);
  expect(await bounds(rotation)).toEqual(rotationBefore);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => ticker.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(ticker.getByLabel('Room Announcement', { exact: true })).toContainText(notice);
});

test('turning the page of queues draws nothing new and never disturbs the announcements', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 960, height: 540 });
  const labels = [...games, 'NLH 10/20', 'PLO 5/10', 'STUD 5/10'];
  await room(page, context, baseURL, labels.flatMap((label, game) => Array.from({ length: 10 }, (_, i) => entry(`turn-${game}-${i}`, `Guest${i + 1} Surname`, label, i + 1))), notice);
  await page.route('**/api/commander/settings*', route => route.fulfill({ json: { success: true, data: {
    venue_profile: { id: venueId, name: 'Fixture Poker Room', public_waitlist_available: true },
    show_player_names_on_display: false, desk_customization: { gameTypes: labels, tickerMessage: notice },
  } } }));
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  const queues = page.getByRole('region', { name: 'Game Queues' });
  await expect(page.getByText(/^Page 1\/\d+$/)).toBeVisible();
  await expect(queues.getByRole('article', { name: labels[0], exact: true })).toBeVisible();
  // Let the first measurement and the fonts settle, so only page turns are watched.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1500);
  const count = await queues.locator('[data-queue-page]').count();
  expect(count).toBeGreaterThan(2);
  const turned = await page.evaluate(async () => {
    const board = document.querySelector('[aria-label="Game Queues"]')!;
    const lane = document.querySelector('[aria-label="Room Announcements"]')!;
    const motion = lane.getAnimations({ subtree: true })[0];
    let rebuilt = 0;
    const watch = new MutationObserver(list => { rebuilt += list.filter(m => m.type !== 'attributes').length; });
    watch.observe(board, { childList: true, characterData: true, attributes: true, subtree: true });
    const shown = () => board.querySelector('[data-queue-page="shown"] article')!.getAttribute('aria-label');
    const seen = [shown()];
    const times = [Number(motion.currentTime)];
    for (let i = 0; i < 3; i += 1) {
      window.dispatchEvent(new CustomEvent('commander-tv-remote-nav', { detail: { direction: 'next' } }));
      await new Promise(resolve => setTimeout(resolve, 300));
      seen.push(shown());
      times.push(Number(motion.currentTime));
    }
    watch.disconnect();
    const now = lane.getAnimations({ subtree: true });
    return { seen, times, rebuilt, same: now.length === 1 && now[0] === motion, state: motion.playState,
      layers: [...board.querySelectorAll('[data-queue-page]')].map(sheet => getComputedStyle(sheet).transform) };
  });
  expect(new Set(turned.seen).size).toBeGreaterThan(1);
  expect(turned.rebuilt).toBe(0);
  expect(turned.same).toBe(true);
  expect(turned.state).toBe('running');
  for (let i = 1; i < turned.times.length; i += 1) expect(turned.times[i] - turned.times[i - 1]).toBeGreaterThan(200);
  // Each sheet keeps its own layer; without one, every turn repaints the board.
  expect(turned.layers.every(value => value !== 'none')).toBe(true);
  // Only the sheet on show can be read or reached.
  await expect(queues.locator('[data-queue-page="shown"]')).toHaveCount(1);
  await expect(queues.locator('[data-queue-page="waiting"]:not([inert])')).toHaveCount(0);
});

test('a public room without an open mobile option has a first-party room-view QR', async ({ page, context, baseURL }) => {
  const state = await room(page, context, baseURL, [], '', true, 'view');
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  const link = page.getByRole('link', { name: 'Scan To View', exact: true });
  const target = 'https://smarter.poker/hub/venues/' + venueId;
  await expect(link).toHaveAttribute('href', target);
  const scan = await readBarcodes(await link.locator('svg').screenshot(), { formats: ['QRCode'] });
  expect(scan.map(result => result.text)).toEqual([target]);
  expect(state.qrRequests).toEqual([]);
});

test('the TV keeps its queue without a freshness popup during a disconnection and recovers', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL, [entry('saved', 'Alex Green', games[0], 1)]);
  await page.clock.install();
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  const player = page.getByText('Alex G.', { exact: true });
  await expect(player).toBeVisible();
  const read = '**/api/commander/waitlist?*';
  await context.route(read, route => route.fulfill({ status: 503, json: { success: false } }));
  await page.clock.fastForward(30001);
  // Keep the loaded queue without a freshness popup; authorization failures remain separately visible.
  await expect(page.getByRole('alert').filter({ hasText: /Reconnecting|Unavailable|Connection/ })).toHaveCount(0);
  await expect(page.getByText('Now Calling')).toHaveCount(0);
  if (!(await player.isVisible())) await page.getByRole('button', { name: 'Previous Page' }).click();
  await expect(player).toBeVisible();
  const note = page.getByRole('status', { name: 'Board Freshness' });
  await page.clock.fastForward(70000);
  await expect(note).toHaveCount(0);
  await expect(page.getByText(/^Updated \d+ (Min|Hours?) Ago$/)).toHaveCount(0);
  await context.unroute(read);
  await page.clock.fastForward(30001);
  await expect(note).toHaveCount(0);
});

test('an open display removes its QR when the eligibility refresh fails', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await page.clock.install();
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  const mobile = page.getByRole('group', { name: 'Mobile Waiting List' });
  const qr = mobile.getByRole('link', { name: 'Scan To Join', exact: true });
  await expect(qr).toBeVisible();
  await context.route('**/api/commander/settings*', route => route.fulfill({ status: 503, json: { success: false } }));
  await page.clock.fastForward(30001);
  await expect(mobile.getByText('Join At The Desk', { exact: true })).toBeVisible();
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
    const mobile = page.getByRole('group', { name: 'Mobile Waiting List' });
    await expect(mobile.getByText('Join At The Desk', { exact: true })).toBeVisible();
    await expect(mobile.getByRole('link')).toHaveCount(0);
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
  // Large-type pagination is measured after the first board render. Wait for
  // its readable row size before capturing the page count, not a fixed delay.
  await expect.poll(() => page.getByRole('article', { name: games[0] }).locator('li').first().evaluate(row => (row as HTMLElement).offsetHeight)).toBeGreaterThanOrEqual(56);
  const found = new Set<string>();
  const counter = page.getByText(/^Page \d+\/\d+$/i);
  const count = Number((await counter.innerText()).split('/')[1]);
  expect(count).toBeGreaterThan(2);
  for (let index = 0; index < count; index++) {
    if (index > 0) await page.getByRole('button', { name: /^Next (waitlist )?page$/i }).click();
    await expect(counter).toHaveText('Page ' + (index + 1) + '/' + count);
    const footer = await bounds(page.getByLabel('Player display footer'));
    const names = page.getByText(/^Guest\d+ S\.$/);
    await expect(page.getByText(/^next up$/i)).toHaveCount(await page.getByText('Guest1 S.', { exact: true }).count());
    for (const name of await names.all()) {
      const box = await bounds(name);
      expect(box.y + box.height, 'entire player row clears the footer').toBeLessThanOrEqual(footer.y + 1);
      found.add((await name.textContent())!.trim());
    }
    await expect(page.getByText(/Surname/)).toHaveCount(0);
  }
  expect(found.size).toBe(entries.length);
  const mobile = page.getByRole('group', { name: 'Mobile Waiting List' });
  await expect(mobile.getByText('Join At The Desk', { exact: true })).toBeVisible();
  await expect(mobile.getByRole('link')).toHaveCount(0);
  expect(state.qrRequests).toEqual([]);
  await expect(page.getByLabel('Room Announcement', { exact: true })).toHaveCount(0);
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});

test('tablet seat timers advance without regrouping sixty desk entries every second', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  const now = new Date();
  await page.clock.install({ time: now });
  const rows = Array.from({ length: 60 }, (_, i) => ({
    ...entry('load-' + i, 'Guest ' + i, games[i % games.length], Math.floor(i / games.length) + 1, i === 0 ? 'called' : 'waiting'),
    call_expires_at: i === 0 ? new Date(now.getTime() + 10 * 60000).toISOString() : null,
  }));
  await room(page, context, baseURL, rows);
  await page.goto('/commander/waitlist/desk');
  await expect(page.getByRole('button', { name: /^More Actions For Guest /i })).toHaveCount(60);
  await page.clock.runFor(2000);
  // Count actual game-queue sorts independently of render implementation.
  await page.evaluate(() => {
    let sorts = 0;
    const originalSort = Array.prototype.sort;
    Array.prototype.sort = function(compare) {
      if (this.length && String(this[0]?.id || '').startsWith('load-')) sorts++;
      return originalSort.call(this, compare);
    };
    Object.defineProperty(window, 'deskQueueSorts', { get: () => sorts });
  });
  const before = await page.getByRole('region', { name: games[0], exact: true }).innerText();
  await page.clock.runFor(5000);
  const after = await page.getByRole('region', { name: games[0], exact: true }).innerText();
  const sorts = await page.evaluate(() => Reflect.get(window, 'deskQueueSorts'));
  console.log('768x1024 desk, 60 entries, 5 clock seconds: ' + sorts + ' game-queue sorts');
  expect(after).not.toBe(before);
  expect(sorts).toBe(0);
});

test('same-game suggestions open the existing row, distinguish namesakes and preserve other games', async ({ page, context, baseURL }) => {
  const guest = { ...entry('known', 'Alex Lake', games[0], 1), player_phone: '3125550187' };
  const state = await room(page, context, baseURL, [guest]);
  await page.goto('/commander/waitlist/desk');
  const add = page.getByRole('dialog', { name: 'Add Player To Waitlist' });
  const first = page.getByRole('region', { name: games[0], exact: true });
  await first.getByRole('button', { name: 'Add Player To ' + games[0] }).click();
  await add.getByPlaceholder('Enter Player Name').fill('Alex Lake');
  await expect(add.getByText('Possible Same-Game Match')).toBeVisible();
  await add.getByRole('button', { name: /Open Alex Lake/ }).click();
  await expect(first.getByRole('button', { name: 'More Actions For Alex Lake' })).toHaveAttribute('aria-expanded', 'true');
  expect(state.writes).toHaveLength(0);

  await first.getByRole('button', { name: 'Add Player To ' + games[0] }).click();
  await add.getByPlaceholder('Enter Player Name').fill('Alex Lake');
  await add.getByRole('button', { name: games[1], exact: true }).click();
  await add.getByRole('button', { name: 'Add To Other Selected Lists' }).click();
  await expect(add.getByRole('status')).toContainText(games[0] + ' · Already Listed');
  await expect(add.getByRole('status')).toContainText(games[1] + ' · Added');
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].body.stakes).toBe('2/5');
  await add.getByRole('button', { name: 'Done' }).click();

  await first.getByRole('button', { name: 'Add Player To ' + games[0] }).click();
  await add.getByPlaceholder('Enter Player Name').fill('Alex Lake');
  await add.getByRole('button', { name: 'Add As Different Player' }).click();
  await expect(add).toBeHidden();
  expect(state.writes).toHaveLength(2);
  expect(state.writes[1].body.stakes).toBe('1/2');
});

test('signup only offers real cash games and labels the transfer details', async ({ page, context, baseURL }) => {
  const state = await room(page, context, baseURL);
  const tournament = { ...tables[0], mode: 'tournament', tournament_id: 'fixture-event' };
  const data = (value: unknown) => ({ json: { success: true, data: value } });
  await page.route('**/api/commander/tables?*', route => route.fulfill(data({ tables: [tournament] })));
  await page.route('**/api/commander/settings', route => route.fulfill(data({ desk_customization: { gameTypes: [games[0]] } })));
  await page.route('**/api/commander/game-types', route => route.fulfill(data([{ short_code: 'NLH', stakes: '1/2', is_active: true }])));
  await page.goto('/commander/waitlist/desk');
  await expect(page.getByText('No Games Yet', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add Player', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Add Player To Waitlist' });
  await expect(form.getByText('No Games Yet', { exact: true })).toBeVisible();
  await form.getByLabel('Player Name *', { exact: true }).fill('Fixture Transfer');
  await expect(form.getByLabel(/Phone Number/)).toBeVisible();
  await expect(form.getByLabel(/Floor Notes/)).toBeVisible();
  await form.getByRole('button', { name: 'Table Change', exact: true }).click();
  await expect(form.getByLabel('Current Table', { exact: true })).toBeVisible();
  await expect(form.getByLabel('Current Seat', { exact: true })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Add To Waitlist', exact: true })).toBeDisabled();
  expect(state.writes).toEqual([]);
});

test('partial signup names each result and retries only the failed game with its original identifier', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  const posts: Record<string, string>[] = [];
  let release!: () => void;
  const holdResponse = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/api\/(?:commander\/)?waitlist(?:\?|$)/, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    posts.push(body);
    await holdResponse;
    const fail = body.stakes === '2/5' && posts.filter(p => p.stakes === '2/5').length === 1;
    return route.fulfill({
      status: fail ? 422 : 200,
      json: fail ? { success: false, error: 'Room Limit' } : { success: true, data: { id: body.client_entry_id } },
    });
  });
  await page.goto('/commander/waitlist/desk');
  await page.getByRole('button', { name: 'Add Player To ' + games[0], exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Add Player To Waitlist' });
  await form.getByLabel('Player Name *', { exact: true }).fill('Taylor Hart');
  await form.getByRole('button', { name: games[1], exact: true }).click();
  await form.getByRole('button', { name: 'Add To 2 Waitlists' }).click();
  try {
    await expect.poll(() => posts.length).toBe(2);
    await page.keyboard.press('Escape');
    await expect(form.getByRole('button', { name: 'Close Modal' })).toBeDisabled();
  } finally { release(); }
  await expect(form.getByRole('status')).toContainText(games[0] + ' · Added');
  await expect(form.getByRole('status')).toContainText(games[1] + ' · Failed · Room Limit');
  await form.getByRole('button', { name: 'Retry Failed Lists' }).click();
  await expect(form.getByRole('status')).toContainText(games[1] + ' · Added');
  expect(posts.filter(p => p.stakes === '1/2')).toHaveLength(1);
  const repeated = posts.filter(p => p.stakes === '2/5');
  expect(repeated).toHaveLength(2);
  expect(repeated[0].client_entry_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(repeated[1].client_entry_id).toBe(repeated[0].client_entry_id);
});

test('the desk reads text outcomes across reloads, retries a failed text once, and reports other lists after seating', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  const called = {
    ...entry('call-receipt', 'Blair Snow', games[0], 1, 'called'),
    player_phone: '3125550191',
    call_expires_at: new Date(Date.now() + 20 * 60000).toISOString(),
    call_delivery: { sms_status: 'failed', notification_id: 'n-1', retry_key: 'a-1', retryable: true },
  };
  let seated = false;
  const writes: string[] = [];
  await page.route(/\/api\/(?:commander\/)?waitlist(?:\?|$|\/call-receipt\/|\/seat$)/, async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'GET') {
      if (new URL(route.request().url()).searchParams.get('include_call_delivery') !== '1') return route.fallback();
      return route.fulfill({ json: { success: true, data: seated ? [] : [called], hold_minutes: 45 } });
    }
    writes.push(path.split('/').pop()!);
    if (path.endsWith('/retry-text')) {
      expect(route.request().postDataJSON()).toEqual({ retry_key: 'a-1', notification_id: 'n-1' });
      called.call_delivery = { ...called.call_delivery, sms_status: 'delivered', retryable: false };
      return route.fulfill({ json: { success: true } });
    }
    if (path.endsWith('/seat')) {
      seated = true;
      return route.fulfill({ json: { success: true, data: { other_lists: {
        confirmed: true,
        removed: [{ id: 'other-1', game_type: 'NLH', stakes: '5/10' }],
        remaining: [{ id: 'other-2', game_type: 'PLO', stakes: '1/2' }],
      } } } });
    }
    return route.fulfill({ status: 405 });
  });
  await page.goto('/commander/waitlist/desk');
  const card = page.getByRole('region', { name: games[0], exact: true });
  await expect(card.getByText('Text Failed')).toBeVisible();
  await page.reload();
  await card.getByRole('button', { name: 'Retry Text' }).click();
  await expect(card.getByText('Text Delivered')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Retry Text' })).toHaveCount(0);
  await card.getByRole('button', { name: 'Seat Blair Snow' }).click();
  await page.getByRole('group', { name: 'Table 1', exact: true }).getByRole('button', { name: /^1\s*Open$/i }).click();
  await expect(page.getByText(/Blair Snow Seated At Table 1 Seat 1/)).toContainText('Removed From NLH 5/10 · Still On PLO 1/2');
  expect(writes).toEqual(['retry-text', 'seat']);
});

test('desk uses venue deadlines, warns through an outage and refreshes on return', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  const now = new Date();
  await page.clock.install({ time: now });
  const deadline = new Date(now.getTime() + 5000).toISOString();
  const called = { ...entry('held-call', 'Call Hold', games[0], 1, 'called'), call_expires_at: deadline };
  const remote = { ...entry('arrival', 'Phone Guest', games[1], 1), signup_method: 'phone', hold_expires_at: deadline };
  let available = true;
  let expired = false;
  const mutations: string[] = [];
  await page.route(/\/api\/(?:commander\/)?waitlist(?:\?|$|\/held-call(?:\?|$))/, async route => {
    if (route.request().method() !== 'GET') {
      mutations.push(route.request().method());
      return route.fulfill({ status: 405 });
    }
    return route.fulfill(available ? { json: { success: true, data: expired ? [] : [called, remote], hold_minutes: 45 } }
      : { status: 503, json: { success: false } });
  });
  await page.goto('/commander/waitlist/desk');
  const last = page.getByRole('status').filter({ hasText: 'Last Update' }).locator('time');
  await expect(last).toHaveCount(0);
  await expect(page.getByText('Check In By', { exact: false })).toHaveAttribute('datetime', deadline);
  await page.getByRole('button', { name: 'Add Player', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Add Player To Waitlist' });
  await form.getByRole('button', { name: 'Call-In', exact: true }).click();
  await expect(form.getByText('Arrival Hold · 45 Min From Signup')).toBeVisible();
  await form.getByRole('button', { name: 'Close Modal' }).click();
  available = false;
  await page.clock.runFor(6000);
  await expect(page.getByRole('button', { name: 'Seat Call Hold' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Call Phone Guest' })).toHaveCount(0);
  await expect(page.getByText(/Updates Paused/)).toBeVisible();
  await expect(last).toHaveCount(0);
  available = true;
  expired = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText(/Updates Paused/)).toHaveCount(0);
  await expect(page.getByText('Check In By', { exact: false })).toHaveCount(0);
  expect(mutations).toEqual([]);
});

test('the phone uses its saved seat deadline after extension and reload', async ({ page, context, baseURL }) => {
  const { errors } = await room(page, context, baseURL);
  const now = new Date('2026-12-10T21:00:00Z');
  await page.clock.install({ time: now });
  let deadline: string | null = '2026-12-10T21:04:00Z';
  let extended = false;
  let writes = 0;
  await context.route('**/api/commander/waitlist/test-call', route => route.fulfill({ json: {
    success: true, data: { id: 'test-call', venue_id: venueId, status: 'called', player_name: 'Alex', game_type: 'NLH', stakes: '1/2',
      last_called_at: '2026-12-10T20:00:00Z', call_timeout: 2, call_expires_at: deadline, called_table_number: deadline ? 8 : null, venue_time_zone: 'America/Los_Angeles', arrival_extension_used: extended },
  } }));
  await context.route('**/api/commander/waitlist/checkin', route => {
    expect(route.request().postDataJSON()).toMatchObject({ action: 'extend', waitlist_id: 'test-call', k: 'fixture' });
    writes++;
    extended = true;
    deadline = '2026-12-10T21:19:00Z';
    return route.fulfill({ json: { success: true, data: { call_expires_at: deadline } } });
  });
  await page.goto('/commander/waitlist/status/test-call?k=fixture');
  await expect(page.getByText(/^(4:00|3:5\d)$/)).toBeVisible();
  await expect(page.getByText('Go To Table 8')).toBeVisible();
  const callPanel = page.getByRole('region', { name: 'Your Seat Is Ready!' });
  await expect(callPanel).toHaveCSS('background-image', /gradient/);
  await expect(callPanel).toHaveCSS('box-shadow', /inset/);
  await expect(page.locator('time[datetime="2026-12-10T21:04:00Z"]')).toContainText('1:04 PM PST');
  await page.getByRole('button', { name: 'On My Way (+15m)' }).click();
  await expect(page.getByRole('button', { name: 'Extension Used' })).toBeDisabled();
  await expect(page.getByText(/^(19:00|18:5\d)$/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Extension Used' })).toBeDisabled();
  await expect(page.getByText(/^(19:00|18:5\d)$/)).toBeVisible();
  expect(writes).toBe(1);
  deadline = null;
  await page.reload();
  await expect(page.getByText('--:--', { exact: true })).toBeVisible();
  await expect(page.getByText('Please Report To The Front Desk Immediately')).toBeVisible();
  expect(errors).toEqual([]);
});

test('phone arrival instructions use room time without an ETA and clear when seated', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await page.clock.install({ time: new Date('2026-12-10T21:00:00Z') });
  let status = 'waiting';
  await context.route('**/api/commander/waitlist/personal', route => route.fulfill({ json: {
    success: true, queue_position: status === 'waiting' ? 2 : null,
    data: { id: 'personal', venue_id: venueId, player_name: 'Alex', game_type: 'PLO', stakes: '2/5',
      status, hold_expires_at: '2026-12-10T21:45:00Z', venue_time_zone: 'America/New_York', estimated_wait_minutes: null },
  } }));
  await page.goto('/commander/waitlist/status/personal?k=fixture');
  await expect(page.getByText('$2/$5 PLO', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Your Position', { exact: true })).toBeVisible();
  await expect(page.getByText(/Check In At The Desk By/)).toContainText('4:45 PM EST');
  await page.clock.setSystemTime(new Date('2026-12-10T21:46:00Z'));
  await page.clock.runFor(1100);
  await expect(page.getByText('Your Deadline Has Passed. Check With The Desk.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'On My Way (+15m)' })).toHaveCount(0);
  status = 'seated';
  await page.reload();
  await expect(page.getByText('Seated', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Check In At The Desk By/)).toHaveCount(0);
});

for (const [status, label] of [['failed', 'Text Failed'], ['suppressed', 'Text Suppressed'], ['unknown', 'Text Status Unknown']]) {
  test('desk retains ' + status + ' text receipt when the readback is offline and clears private data on denial', async ({ page, context, baseURL }) => {
    await room(page, context, baseURL);
    let readStatus = 200;
    const row = { ...entry('retry-call', 'Casey Reed', games[0], 1, 'called'),
      call_expires_at: new Date(Date.now() + 600_000).toISOString(),
      call_delivery: { sms_status: 'failed', notification_id: 'notification', retry_key: 'attempt', retryable: true } };
    await page.route(/\/api\/(?:commander\/)?waitlist(?:\?|$|\/retry-call\/retry-text)/, async route => {
      if (route.request().method() === 'POST') {
        readStatus = 503;
        return route.fulfill({ json: { success: true, data: { sms_status: status } } });
      }
      return route.fulfill({ status: readStatus, json: readStatus === 200 ? { success: true, data: [row] } : { success: false } });
    });
    await page.goto('/commander/waitlist/desk');
    const card = page.getByRole('region', { name: games[0], exact: true });
    await card.getByRole('button', { name: 'Retry Text' }).click();
    await expect(card.getByText(label)).toBeVisible();
    await expect(page.getByText(/Updates Paused/)).toBeVisible();
    await expect(card.getByRole('button', { name: 'Retry Text' })).toHaveCount(0);
    readStatus = 403;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByText('Staff Waitlist Access Required')).toBeVisible();
    await expect(page.getByText('Casey Reed')).toHaveCount(0);
  });
}

test('two hosts choose the same seat and the second keeps individual other spots and queue position', async ({ browser, page, context, baseURL }) => {
  const secondContext = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const second = await secondContext.newPage();
  try {
    const front = entry('first', 'First Guest', games[0], 1, 'called');
    const next = { ...entry('next', 'Second Guest', games[0], 4), place_in_line: 4 };
    const keep = { ...entry('keep', next.player_name, games[1], 3), place_in_line: 3 };
    const clear = entry('clear', next.player_name, games[2], 2);
    const queue = [front, next, keep, clear];
    const occupied = new Map<number, string>();
    const requests: { id: string; seat: number; remove: string[] }[] = [];
    for (const [host, session] of [[page, context], [second, secondContext]] as const) {
      await room(host, session, baseURL);
      await host.route(/\/api\/(?:commander\/)?(?:waitlist(?:\?|$|\/seat$)|tables\?)/, async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path.endsWith('/tables')) {
          const seats = Array.from(occupied, ([seat_number, player_name]) => ({ seat_number, player_name, status: 'occupied' }));
          return route.fulfill({ json: { success: true, data: { tables: [{ ...tables[0], seats }, ...tables.slice(1)] } } });
        }
        if (request.method() === 'GET') {
          return route.fulfill({ json: { success: true, data: queue.filter(row => ['waiting', 'called'].includes(row.status)) } });
        }
        const body = request.postDataJSON();
        expect(body.clear_other_lists).toBe(false);
        requests.push({ id: body.waitlist_id, seat: body.seat_number, remove: body.remove_other_ids });
        if (occupied.has(body.seat_number)) return route.fulfill({ status: 409, json: {
          success: false, error: { code: 'SEAT_TAKEN', table_number: 1, seat_number: body.seat_number },
        } });
        const row = queue.find(r => r.id === body.waitlist_id)!;
        row.status = 'seated';
        occupied.set(body.seat_number, row.player_name);
        const removed = queue.filter(r => body.remove_other_ids.includes(r.id));
        removed.forEach(r => { r.status = 'removed'; });
        const remaining = queue.filter(r => r.player_name === row.player_name && r.status === 'waiting');
        return route.fulfill({ json: { success: true, data: { other_lists: { confirmed: true, removed, remaining } } } });
      });
    }
    await page.goto('/commander/waitlist/desk');
    await second.goto('/commander/waitlist/desk');
    await page.getByRole('button', { name: 'Seat First Guest' }).click();
    const card = second.getByRole('region', { name: games[0], exact: true });
    await expect(card.getByText('4. Second Guest')).toBeVisible();
    await card.getByRole('button', { name: 'More Actions For Second Guest' }).click();
    await card.getByRole('button', { name: 'Seat Player', exact: true }).click();
    const picker = second.getByRole('dialog', { name: 'Seat Player' });
    await picker.getByRole('checkbox', { name: 'Keep ' + games[1] }).check();
    const firstTable = page.getByRole('group', { name: 'Table 1', exact: true });
    const secondTable = picker.getByRole('group', { name: 'Table 1', exact: true });
    const openSeat = (table: Locator, number: number) => table.getByRole('button', { name: new RegExp('^' + number + '\\s*Open$', 'i') });
    await openSeat(firstTable, 1).click();
    await expect(page.getByRole('dialog', { name: 'Seat Player' })).toHaveCount(0);
    await openSeat(secondTable, 1).click();
    await expect(picker.getByRole('alert')).toHaveText('Table 1 Seat 1 Is Taken. Choose Another Open Seat.');
    await expect(openSeat(secondTable, 1)).toHaveCount(0);
    await expect(secondTable.getByText('First', { exact: true })).toBeVisible();
    await expect(picker.getByRole('checkbox', { name: 'Keep ' + games[1] })).toBeChecked();
    await expect(card.getByText('4. Second Guest')).toBeAttached();
    expect(next.status).toBe('waiting');
    await openSeat(secondTable, 2).click();
    await expect(picker).toHaveCount(0);
    await expect(second.getByText(/Second Guest Seated At Table 1 Seat 2/)).toContainText('Removed From NLH 5/10 · Still On NLH 2/5');
    expect(requests).toEqual([{id:'first',seat:1,remove:[]},{id:'next',seat:1,remove:['clear']},{id:'next',seat:2,remove:['clear']}]);
    await second.reload();
    await expect(second.getByRole('region', { name: games[1], exact: true }).getByText('3. Second Guest')).toBeVisible();
    await expect(second.getByRole('region', { name: games[2], exact: true })).not.toContainText('Second Guest');
  } finally {
    await secondContext.close();
  }
});

test('a seat confirmation keeps the original club and stops a stale submit before writing', async ({ page, context, baseURL }) => {
  const state = await room(page, context, baseURL, [entry('called-seat', 'Jordan River', games[0], 1, 'called')]);
  await page.goto('/commander/waitlist/desk');
  await page.getByRole('button', { name: 'Seat Jordan River' }).click();
  const title = page.getByRole('heading', { name: 'Seat Player' });
  await expect(title.locator('..')).toContainText('Fixture Poker Room');
  // The storage value changes before the browser delivers the cross-tab storage event.
  await page.evaluate(() => {
    const staff = JSON.parse(localStorage.getItem('commander_staff')!);
    localStorage.setItem('commander_staff', JSON.stringify({ ...staff, venue_id: 100, venue_name: 'Another Club' }));
  });
  await page.getByRole('group', { name: 'Table 1', exact: true }).getByRole('button', { name: /^1\s*Open$/i }).click();
  await expect(page.getByText('Your Active Club Or Staff Account Changed. Reload Before Confirming.')).toBeVisible();
  expect(state.writes).toEqual([]);
});

test('a delayed phone refresh cannot overwrite the confirmed extension', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await page.clock.install({ time: new Date('2026-12-10T21:00:00Z') });
  const oldDeadline = '2026-12-10T21:04:00Z';
  const extendedDeadline = '2026-12-10T21:19:00Z';
  let extended = false;
  let delayNextRead = false;
  let delayedReadStarted = false;
  let releaseDelayed!: () => void;
  const delayed = new Promise<void>(resolve => { releaseDelayed = resolve; });
  await page.route('**/api/commander/waitlist/refresh-race', async route => {
    const data = { id: 'refresh-race', venue_id: venueId, status: 'called', player_name: 'Alex', game_type: 'NLH', stakes: '1/2',
      call_expires_at: extended ? extendedDeadline : oldDeadline, arrival_extension_used: extended, venue_time_zone: 'America/Chicago' };
    if (delayNextRead) {
      delayNextRead = false;
      delayedReadStarted = true;
      await delayed;
    }
    await route.fulfill({ json: { success: true, data } });
  });
  await page.route('**/api/commander/waitlist/checkin', route => {
    extended = true;
    return route.fulfill({ json: { success: true, data: { call_expires_at: extendedDeadline } } });
  });
  await page.goto('/commander/waitlist/status/refresh-race?k=fixture');
  await expect(page.locator('time[datetime="' + oldDeadline + '"]')).toBeVisible();
  const staleResponse = page.waitForResponse(response => response.url().endsWith('/waitlist/refresh-race'));
  delayNextRead = true;
  try {
    await page.clock.fastForward(15_000);
    await expect.poll(() => delayedReadStarted).toBe(true);
    await page.getByRole('button', { name: 'On My Way (+15m)' }).click();
    await expect(page.getByRole('button', { name: 'Extension Used' })).toBeDisabled();
  } finally {
    releaseDelayed();
  }
  await staleResponse;
  await page.clock.runFor(150);
  await expect(page.locator('time[datetime="' + extendedDeadline + '"]')).toBeVisible();
  await expect(page.locator('time[datetime="' + oldDeadline + '"]')).toHaveCount(0);
});

test('TV waits for a complete current read and requests every active entry', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await page.clock.install({ time: new Date('2026-12-10T21:00:00Z') });
  let reads = 0;
  let releaseDelayed!: () => void;
  const delayed = new Promise<void>(resolve => { releaseDelayed = resolve; });
  await page.route('**/api/commander/waitlist?**', async route => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get('include_all_active')).toBe('1');
    expect(url.searchParams.get('include_call_tables')).toBe('1');
    const read = ++reads;
    if (read === 2) await delayed;
    const count = read === 1 ? 1 : read === 2 ? 2 : 3;
    await route.fulfill({ json: { success: true, data: Array.from({ length: count }, (_, index) =>
      entry('row-' + index, 'Player ' + index, games[0], index + 1)) } });
  });
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  const header = page.getByRole('status', { name: 'Seat Calls' });
  await expect(header).toContainText(/1\s+Waiting/);
  await page.clock.fastForward(30_000);
  await expect.poll(() => reads).toBe(2);
  await page.clock.fastForward(30_000);
  await expect(header).toContainText(/3\s+Waiting/);
  const staleResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/waitlist'));
  releaseDelayed();
  await staleResponse;
  await page.clock.runFor(150);
  await expect(header).toContainText(/3\s+Waiting/);
});

test('metrics only exports a successfully loaded report for the selected date range', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  let failMonth = true;
  let releaseMonth!: () => void;
  const pending = new Promise<void>(resolve => { releaseMonth = resolve; });
  await page.route('**/api/commander/reports/waitlist-metrics?**', async route => {
    const month = new URL(route.request().url()).searchParams.get('range') === 'month';
    if (month && failMonth) {
      await pending;
      return route.abort('failed');
    }
    return route.fulfill({ json: { success: true, data: { summary: { total_entries: month ? 7 : 2 } } } });
  });
  await page.route('**/api/commander/staff/verify-pin', route => route.fulfill({
    json: { success: true, data: { staff: { role: 'owner' } } },
  }));
  await page.goto('/commander/reports/waitlist-metrics');
  await page.getByPlaceholder('• • • •').fill('1234');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  const csv = page.getByRole('button', { name: 'CSV', exact: true });
  const print = page.getByRole('button', { name: 'Print', exact: true });
  await expect(csv).toBeVisible();
  const monthRead = page.waitForRequest(request => new URL(request.url()).searchParams.get('range') === 'month');
  await page.getByRole('button', { name: '30 Days', exact: true }).click();
  await monthRead;
  try {
    await expect.soft(csv).toHaveCount(0);
    await expect.soft(print).toHaveCount(0);
  } finally {
    releaseMonth();
  }
  await expect(page.getByText('Could Not Load Waitlist Metrics')).toBeVisible();
  await expect.soft(csv).toHaveCount(0);
  await expect.soft(print).toHaveCount(0);
  failMonth = false;
  await page.getByRole('button', { name: 'Refresh Waitlist Metrics' }).click();
  await expect(csv).toBeVisible();
  await page.evaluate(() => {
    document.addEventListener('click', event => {
      if (!(event.target instanceof HTMLAnchorElement) || !event.target.download) return;
      event.preventDefault();
      const filename = event.target.download;
      fetch(event.target.href).then(res => res.text()).then(csv => {
        document.body.dataset.generatedReport = JSON.stringify({ filename, csv });
      });
    }, { capture: true });
  });
  await csv.click();
  await expect(page.locator('body')).toHaveAttribute('data-generated-report', /waitlist-metrics-month-/);
  const { csv: csvText } = JSON.parse((await page.locator('body').getAttribute('data-generated-report'))!);
  expect(csvText).toMatch(/Total Entries,7(?:\n|$)/);
});

test('a blank or inverted metrics range clears earlier results', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  let requests = 0;
  let holdRefresh = false;
  let releaseRefresh!: () => void;
  const pending = new Promise<void>(resolve => { releaseRefresh = resolve; });
  await page.route('**/api/commander/reports/waitlist-metrics?**', async route => {
    requests++;
    if (holdRefresh) await pending;
    return route.fulfill({ json: { success: true, data: { summary: { total_entries: 0 } } } });
  });
  await page.route('**/api/commander/staff/verify-pin', route => route.fulfill({
    json: { success: true, data: { staff: { role: 'owner' } } },
  }));
  await page.goto('/commander/reports/waitlist-metrics?start=2026-12-04&end=2026-12-10');
  await page.getByPlaceholder('• • • •').fill('1234');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByText('No Waitlist Entries For This Period')).toBeVisible();
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  await expect(page.getByText('No Waitlist Entries For This Period')).toBeVisible();
  holdRefresh = true;
  const refresh = page.waitForRequest(request => request.url().includes('/reports/waitlist-metrics?'));
  await page.getByRole('button', { name: 'Refresh Waitlist Metrics' }).click();
  await refresh;
  const count = requests;
  await page.getByLabel('End Date').fill('');
  await expect(page.getByText('Enter A Valid Start And End Date')).toBeVisible();
  await expect(page.getByText('No Waitlist Entries For This Period')).toHaveCount(0);
  await page.getByLabel('End Date').fill('2000-01-01');
  await expect(page.getByText('Enter A Valid Start And End Date')).toBeVisible();
  const lateResponse = page.waitForResponse(response => response.url().includes('/reports/waitlist-metrics?'));
  holdRefresh = false;
  releaseRefresh();
  await (await lateResponse).finished();
  await expect(page.getByText('Enter A Valid Start And End Date')).toBeVisible();
  await expect(page.getByText('No Waitlist Entries For This Period')).toHaveCount(0);
  expect(requests).toBe(count);
  await page.getByLabel('End Date').fill(await page.getByLabel('Start Date').inputValue());
  await expect(page.getByText('No Waitlist Entries For This Period')).toBeVisible();
  expect(requests).toBeGreaterThan(count);
});

test('the TV masks cached names after a settings failure and clears them on access loss', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL, [entry('guest', 'Alex Example', games[0], 1)]);
  await page.clock.install();
  let blocked = false;
  await page.route('**/api/commander/settings', route => route.fulfill(blocked
    ? { status: 503, json: { success: false } }
    : { json: { success: true, data: { venue_profile: { id: venueId }, show_player_names_on_display: true } } }));
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  await expect(page.getByText('Alex Example', { exact: true })).toBeVisible();
  blocked = true;
  await page.clock.fastForward(30_000);
  await page.getByRole('button', { name: 'Previous Page' }).click();
  await expect(page.getByText('Alex E.', { exact: true })).toBeVisible();
  await expect(page.getByText('Alex Example', { exact: true })).toHaveCount(0);
  await page.route('**/api/commander/waitlist?**', route => route.fulfill({ status: 403, json: { success: false } }));
  await page.clock.fastForward(30_000);
  await expect(page.getByRole('alert').filter({ hasText: 'Waitlist Access Unavailable' })).toBeVisible();
  await expect(page.getByText('Alex E.', { exact: true })).toHaveCount(0);
});

test('full-page kiosk signup keeps the approved form reachable at phone keyboard height', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/commander/kiosk');
  await page.getByRole('button', { name: 'New Member' }).click();
  const form = page.locator('.kiosk-signup');
  await expect(form).toBeVisible();
  await expect(form.getByRole('heading', { name: 'New Member', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 420 });
  expect(await form.evaluate(el => el.scrollHeight > window.innerHeight)).toBe(true);
  await form.getByLabel('Email (Optional)').scrollIntoViewIfNeeded();
  await expect(form.getByLabel('Email (Optional)')).toBeInViewport();
  const submit = form.getByRole('button', { name: 'Create Account', exact: true });
  await submit.scrollIntoViewIfNeeded();
  await expect(submit).toBeInViewport();
  await expect(submit).not.toHaveCSS('box-shadow', 'none');
  expect((await bounds(submit)).height).toBeGreaterThanOrEqual(44);
  const back = page.getByRole('button', { name: 'Back', exact: true });
  await back.scrollIntoViewIfNeeded();
  expect((await bounds(back)).width).toBeGreaterThanOrEqual(44);
  expect((await bounds(back)).height).toBeGreaterThanOrEqual(44);
  await back.click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New Member' })).toBeVisible();
});

test('player check-in keeps each metric centered with equally sized labels and values', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await context.route('**/api/commander/checkin/self', route => route.fulfill({ json: {
    success: true, data: {
      member: { first_name: 'Alex', total_visits: 12, last_visit: '2026-12-01' },
      membership_active: true, time_balance_minutes: 120, comp_balance: 60, venue: { id: venueId, name: 'Fixture Poker Room' }
    }
  } }));
  await page.goto('/commander/check-in/fixture-card');
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    const cards = page.locator('.cmd-metric-card');
    await expect(cards).toHaveCount(4);
    for (const card of await cards.all()) {
      const value = card.locator('.cmd-metric-value'), label = card.locator('.cmd-metric-label');
      const valueSize = await value.evaluate(el => getComputedStyle(el).fontSize);
      await expect(label).toHaveCSS('font-size', valueSize);
      await expect(label).toHaveCSS('text-align', 'center');
      await expect(card).toHaveCSS('justify-content', 'center');
    }
  }
});

test('TV settings notifications mask a name while the replacement policy is pending', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL, [entry('private', 'River Baker', games[0], 1, 'called')]);
  let hide = false;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/commander/settings', async route => {
    if (hide) await pending;
    await route.fulfill({ json: { success: true, data: {
      venue_profile: { id: venueId }, show_player_names_on_display: !hide,
    } } });
  });
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  const call = page.getByRole('status', { name: 'Seat Calls' });
  await expect(call).toContainText('River Baker');
  hide = true;
  await page.evaluate(() => {
    const channel = new BroadcastChannel('commander-sync');
    channel.postMessage({ type: 'data-changed', entity: 'settings', ts: Date.now(), tabId: 'other-tab' });
    channel.close();
  });
  try {
    await expect(call).toContainText('River B.', { timeout: 5000 });
    await expect(page.getByText('River Baker', { exact: true })).toHaveCount(0);
  } finally { release(); }
  await expect(call).toContainText('River B.');
});

test('TV room navigation clears prior names, calls, and notices while the new room loads', async ({ page, context, baseURL }) => {
  const nextRoom = venueId + 1;
  await room(page, context, baseURL, [entry('old-call', 'Riley Baxter', games[0], 1, 'called')]);
  let switched = false;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/commander/settings', async route => {
    if (switched) await pending;
    await route.fulfill({ json: { success: true, data: {
      venue_profile: { id: switched ? nextRoom : venueId, name: switched ? 'Second Room' : 'First Room' },
      show_player_names_on_display: !switched, desk_customization: switched ? {} : { tickerMessage: 'First Room Notice' },
    } } });
  });
  await page.route('**/api/commander/waitlist?**', async route => {
    if (new URL(route.request().url()).searchParams.get('venue_id') !== String(nextRoom)) return route.fallback();
    await pending;
    await route.fulfill({ json: { success: true, data: [entry('new-call', 'Jamie Orchard', games[0], 1, 'called')] } });
  });
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  await expect(page.getByRole('status', { name: 'Seat Calls' })).toContainText('Riley Baxter');
  await expect(page.getByText('First Room Notice')).toBeVisible();
  switched = true;
  await page.evaluate(async id => {
    const router = (window as unknown as { next: { router: { push: (path: string, as?: string, opts?: object) => Promise<boolean> } } }).next.router;
    await router.push('/commander/displays/waitlist?venue_id=' + id, undefined, { shallow: true });
  }, nextRoom);
  try {
    await expect(page.getByText(/Riley (Baxter|B\.)/)).toHaveCount(0);
    await expect(page.getByText('First Room Notice')).toHaveCount(0);
  } finally { release(); }
  await expect(page.getByRole('status', { name: 'Seat Calls' })).toContainText('Jamie O.');
  await expect(page.getByText('Second Room', { exact: true })).toBeVisible();
  await expect(page.getByText('First Room Notice')).toHaveCount(0);
});

test('personal actions use the current entry, confirm writes, and require location for GPS check-in', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
      getCurrentPosition: (_success: unknown, denied: () => void) => denied(),
    } });
  });
  let writes = 0;
  let checkedIn = false;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const rows: Record<string, { status: string; player_name: string; member_number?: string }> = {
    'personal-first': { status: 'called', player_name: 'First Player', member_number: 'MEM-00124' },
    'personal-next': { status: 'waiting', player_name: 'Next Player' },
  };
  await page.route('**/api/commander/waitlist/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const id = path.split('/').pop()!;
    if (route.request().method() === 'GET' && rows[id]) {
      return route.fulfill({ json: { success: true, data: { id, venue_id: venueId, game_type: 'NLH', stakes: '2/5',
        last_called_at: '2026-12-10T12:34:00Z', checked_in_at: checkedIn ? '2026-12-10T12:35:00Z' : null, ...rows[id] } } });
    }
    if (route.request().method() !== 'GET') {
      writes++;
      if (id === 'checkin') {
        expect(route.request().postDataJSON()).toEqual({ venue_id: venueId, waitlist_id: 'personal-next',
          action: 'checkin', latitude: 41.2, longitude: -87.2, k: 'fixture' });
        checkedIn = true;
        return route.fulfill({ json: { success: true, data: { checked_in: true, method: 'gps' } } });
      }
      if (id === 'self-action') {
        expect(route.request().postDataJSON()).toMatchObject({ action: 'pass', k: 'fixture', last_called_at: '2026-12-10T12:34:00Z' });
        await waiting;
        return route.fulfill({ json: { success: true, data: { action: 'pass', status: 'waiting' } } });
      }
      return route.fulfill({ json: { success: true, data: {} } });
    }
    return route.fallback();
  });
  await page.goto('/commander/waitlist/status/personal-first?k=fixture');
  const memberCard = page.getByRole('button', { name: /Digital Membership Pass/ });
  await memberCard.click();
  const qr = page.locator('section').filter({ has: memberCard }).locator('svg[shape-rendering="crispEdges"]');
  const scans = await readBarcodes(await qr.screenshot(), { formats: ['QRCode'] });
  expect(scans.map(result => result.text)).toEqual(['MEM-00124']);
  const pass = page.getByRole('button', { name: 'Pass / Stay On List' });
  await expect(pass).toBeVisible();
  await pass.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect.poll(() => writes).toBe(1);
  await page.evaluate(async () => {
    const router = (window as unknown as { next: { router: { push: (path: string) => Promise<boolean> } } }).next.router;
    await router.push('/commander/waitlist/status/personal-next?k=fixture');
  });
  await expect(page.getByRole('heading', { name: 'Next Player' })).toBeVisible();
  release();
  await expect(pass).toHaveCount(0);
  await expect(page.getByText('Digital Membership Pass')).toHaveCount(0);
  await page.getByRole('button', { name: /I'm Here/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Allow Location Access Or Check In With The Front Desk.' })).toBeVisible();
  expect(writes).toBe(1);
  await page.getByRole('button', { name: 'Leave Waitlist' }).click();
  await page.getByRole('button', { name: 'Confirm Leave' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Removal Could Not Be Confirmed. Please Check With The Desk.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Next Player' })).toBeVisible();
  expect(writes).toBe(2);
  await page.evaluate(() => {
    localStorage.setItem('commander_token', 'fixture-only');
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
      getCurrentPosition: (success: (pos: { coords: { latitude: number; longitude: number } }) => void) =>
        success({ coords: { latitude: 41.2, longitude: -87.2 } }),
    } });
  });
  await page.getByRole('button', { name: /I'm Here/ }).click();
  await expect(page.getByText('Checked In At Room')).toBeVisible();
  expect(writes).toBe(3);
});

test('desk history restores a removed player and keeps rejected restores visible', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  const removed = entry('history-row', 'Casey Stone', 'NLH 1/2', 1, 'removed');
  const attempts: unknown[] = [];
  await page.route(/\/waitlist(?:\?|\/history-row$)/, async route => {
    const request = route.request();
    if (new URL(request.url()).searchParams.get('history') === '1') {
      return route.fulfill({ json: { success: true, data: [removed] } });
    }
    if (!request.url().endsWith('/history-row')) return route.fallback();
    attempts.push(request.postDataJSON());
    if (attempts.length === 1) return route.fulfill({ status: 409, json: { success: false, error: { message: 'Restore Rejected' } } });
    return route.fulfill({ json: { success: true, data: { ...removed, status: 'waiting' } } });
  });
  await page.goto('/commander/waitlist/desk');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const history = page.getByRole('dialog', { name: 'Waitlist History' });
  await expect(history).toContainText('Casey Stone');
  await history.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(history).toContainText('Restore Rejected');
  await history.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(history).not.toContainText('Casey Stone');
  expect(attempts).toEqual(Array(2).fill({ status: 'waiting', expected_status: 'removed' }));
});

test('desk settings keep rejected edits open and block a changed club', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  let writes = 0;
  let checkedIn = false;
  await page.route(/\/settings(?:\?|$)/, async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    writes++;
    return route.fulfill({ status: 409, json: { success: false, error: { message: 'Desk Settings Changed' } } });
  });
  await page.goto('/commander/waitlist/desk');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Desk Settings', exact: true }).click();
  const save = page.getByRole('button', { name: 'Save Settings', exact: true });
  await save.click();
  await expect(page.getByText('Desk Settings Changed', { exact: true })).toBeVisible();
  await expect(save).toBeVisible();
  await page.evaluate(() => {
    const staff = JSON.parse(localStorage.getItem('commander_staff') || '{}');
    localStorage.setItem('commander_staff', JSON.stringify({ ...staff, venue_id: 'another-room' }));
  });
  await save.click();
  await expect(page.getByText(/active club or staff account changed/i)).toBeVisible();
  expect(writes).toBe(1);
});

for (const width of [390, 1440]) {
  test(`desk color swatches keep relief on their circular face at ${width}px`, async ({ page, context, baseURL }) => {
    await room(page, context, baseURL);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.goto('/commander/waitlist/desk');
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: 'Desk Settings', exact: true }).click();
    const colors = page.getByRole('group', { name: 'Column Header Color', exact: true });
    const cobalt = colors.getByRole('button', { name: 'Column Header: Cobalt', exact: true });
    await cobalt.click();
    await expect(cobalt).toHaveAttribute('aria-pressed', 'true');

    for (const [label, color] of [['Royal Blue', 'rgb(16, 84, 174)'], ['Cobalt', 'rgb(12, 85, 192)'], ['White', 'rgb(255, 255, 255)']]) {
      const target = colors.getByRole('button', { name: `Column Header: ${label}`, exact: true });
      await expect(target).toHaveCSS('width', '44px');
      await expect(target).toHaveCSS('height', '44px');
      await expect(target).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(target).toHaveCSS('background-image', 'none');
      await expect(target).toHaveCSS('box-shadow', 'none');
      const face = target.locator('> span');
      await expect(face).toHaveCSS('background-color', color);
      await expect(face).toHaveCSS('border-radius', '50%');
      await expect(face).toHaveCSS('box-shadow', /inset/);
      await expect(face).toHaveCSS('box-shadow', /rgba?\([^)]+\) 0px [1-9][\d.]*px [\d.]+px [\d.]+px(?:,|$)/);
    }
    await colors.getByRole('button', { name: 'Column Header: White', exact: true }).click();
    await expect(cobalt).toHaveAttribute('aria-pressed', 'false');
    await expect(colors.getByRole('button', { name: 'Column Header: White', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });
}

test('interest lists retain free-form stakes on reload, signup and rename and avoid equivalent duplicates', async ({ page, context, baseURL }) => {
  const entries: ReturnType<typeof entry>[] = [];
  const state = await room(page, context, baseURL, entries);
  let gameTypes = [...games];
  const saves: string[][] = [];
  await page.route(/\/api\/commander\/settings(?:\?|$)/, async route => {
    const request = route.request();
    if (request.method() === 'PUT') {
      const desk = request.postDataJSON().desk_customization;
      expect(Object.keys(desk)).toEqual(['gameTypes']);
      gameTypes = desk.gameTypes;
      saves.push([...gameTypes]);
    }
    return route.fulfill({ json: { success: true, data: {
      venue_profile: { id: venueId, name: 'Fixture Poker Room', public_waitlist_available: true },
      desk_customization: { gameTypes },
    } } });
  });
  await page.route('**/waitlist/open-game', route => {
    const body = route.request().postDataJSON();
    expect(body.staff_pin).toBe('4091');
    expect(body.request_id).toMatch(/^[a-f0-9-]{36}$/);
    const label = body.game_type + '::' + body.stakes;
    const exists = gameTypes.some(game => game.toLowerCase() === label.toLowerCase());
    if (!exists) { gameTypes = [...gameTypes, label]; saves.push([...gameTypes]); }
    return route.fulfill({ json: { success: true, data: { game_types: gameTypes, already_open: exists } } });
  });
  // A rename is one signed request for the list and everyone on it.
  await page.route('**/waitlist/rename-game', route => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ game_type: 'BIG O', stakes: 'Spread Limit', staff_pin: '4091' });
    const label = body.new_game_type + '::' + body.new_stakes;
    gameTypes = gameTypes.map(game => (game === 'BIG O::Spread Limit' ? label : game));
    saves.push([...gameTypes]);
    Object.assign(entries[0], { game_type: body.new_game_type, stakes: body.new_stakes });
    return route.fulfill({ json: { success: true, data: { game_types: gameTypes, label, stakes: body.new_stakes, renamed_waiting: 1, renamed_tables: 0 } } });
  });
  await page.goto('/commander/waitlist/desk');
  const addInterest = async (game: string, stakes: string) => {
    await page.getByRole('button', { name: 'Add Game', exact: true }).click();
    await nameGame(page.locator('.wl-game-sheet'), game, stakes);
    await expect(page.locator('.wl-dialogs').getByRole('button', { name: 'Add Game', exact: true })).toBeDisabled();
    await page.getByLabel('Staff PIN', { exact: true }).fill('4091');
    await page.locator('.wl-dialogs').getByRole('button', { name: 'Add Game', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Close Add Game Modal' })).toHaveCount(0);
  };
  await addInterest('big o', 'Spread Limit');
  expect(gameTypes).toContain('BIG O::Spread Limit');
  await page.reload();
  await page.getByRole('button', { name: 'Add Player To BIG O Spread Limit', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Add Player To Waitlist' });
  await expect(form.getByRole('button', { name: 'BIG O Spread Limit', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await form.getByPlaceholder('Enter Player Name').fill('Quinn Moss');
  await form.getByRole('button', { name: 'Add To Waitlist', exact: true }).click();
  await expect.poll(() => state.writes[0]?.body).toMatchObject({ game_type: 'BIG O', stakes: 'Spread Limit' });
  await page.getByRole('button', { name: 'Edit BIG O Spread Limit', exact: true }).click();
  await expect(page.locator('.wl-game-sheet').getByLabel('Stakes', { exact: true })).toHaveValue('Spread Limit');
  await nameGame(page.locator('.wl-game-sheet'), 'Mixed', 'Pot Limit');
  await page.locator('.wl-game-sheet').getByLabel('Staff PIN', { exact: true }).fill('4091');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Close Edit Game Modal' })).toHaveCount(0);
  expect(gameTypes).toEqual([...games, 'MIXED::Pot Limit']);
  expect(entries[0]).toMatchObject({ game_type: 'MIXED', stakes: 'Pot Limit' });
  await addInterest('mixed', 'pot limit');
  expect(saves).toHaveLength(2);
  await page.reload();
  await expect(page.getByRole('region', { name: 'MIXED Pot Limit', exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test('desk includes concurrent interest games returned by the signed add operation', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  const current = [...games, 'HORSE 5/10'];
  let writes = 0;
  await page.route('**/waitlist/open-game', route => {
    writes++;
    expect(route.request().postDataJSON()).toMatchObject({ game_type: 'OMAHA', stakes: '3/6', staff_pin: '4091' });
    return route.fulfill({ json: { success: true, data: { game_types: [...current, 'OMAHA 3/6'] } } });
  });
  await page.goto('/commander/waitlist/desk');
  await page.getByRole('button', { name: 'Add Game', exact: true }).click();
  await nameGame(page.locator('.wl-game-sheet'), 'Omaha', '3/6');
  await page.getByLabel('Staff PIN', { exact: true }).fill('4091');
  const add = page.locator('.wl-dialogs').getByRole('button', { name: 'Add Game', exact: true });
  await add.click();
  await expect(add).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'HORSE 5/10', exact: true })).toBeAttached();
  expect(writes).toBe(1);
});

test('desk validates a table start and retains its signed operation through an uncertain result', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  const ids: string[] = [];
  let release!: () => void;
  const holdResponse = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/waitlist/open-game', async route => {
    const body = route.request().postDataJSON();
    ids.push(body.request_id);
    expect(body).toMatchObject({ game_type: 'OMAHA', stakes: '3/6', table_number: 1, staff_pin: '4091' });
    await holdResponse;
    if (ids.length === 1) return route.abort();
    return route.fulfill({ json: { success: true, data: { game_types: [...games, 'OMAHA 3/6'], replayed: true } } });
  });
  await page.goto('/commander/waitlist/desk');
  await page.getByRole('button', { name: 'Add Game', exact: true }).click();
  await nameGame(page.locator('.wl-game-sheet'), 'Omaha', '3/6');
  const table = page.getByPlaceholder('Table Number', { exact: true });
  await table.fill('1.5');
  const add = page.locator('.wl-dialogs').getByRole('button', { name: 'Add Game', exact: true });
  await expect(add).toHaveCSS('box-shadow', /inset/);
  await expect(add).toHaveCSS('box-shadow', /rgba?\([^)]+\) 0px [1-9][\d.]*px [\d.]+px [\d.]+px(?:,|$)/);
  await expect(add).toBeDisabled();
  await page.getByLabel('Staff PIN', { exact: true }).fill('4091');
  await add.click();
  await expect(page.getByText('Enter A Positive Whole Table Number')).toBeVisible();
  expect(ids).toHaveLength(0);
  await table.fill('1');
  await add.evaluate(button => { (button as HTMLElement).click(); (button as HTMLElement).click(); });
  try {
    await expect.poll(() => ids.length).toBe(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Close Add Game Modal' })).toBeDisabled();
    await expect(table).toBeDisabled();
  } finally { release(); }
  await expect(page.getByText('Could Not Confirm Opening The Waitlist Game')).toBeVisible();
  await add.click();
  await expect(table).toHaveCount(0);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
});

for (const width of [390, 1440]) {
  test('occupied dealer and tablet seat actions have sculpted material at ' + width, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await room(page, context, baseURL);
    const table = { ...tables[0], venue_id: venueId, mode: 'tournament', tournament_id: 'fixture-event' };
    const players = [{ seat_number: 1, player_name: 'Rowan Fixture', entry_id: 'entry-a', current_chips: 24000, status: 'active', is_tournament_player: true }];
    const respond = (suffix: string, data: unknown) => page.route('**/api/commander/**' + suffix + '*', route =>
      route.request().method() === 'GET' ? route.fulfill({ json: { success: true, data } }) : route.abort());
    await respond('/tables/by-number', table);
    await respond('/tablet-data', { table, players, access: 'public', venue_id: venueId });
    await respond('/dealer/sessions', players);
    await respond('/floor-view', { tournament: { name: 'Fixture Championship', status: 'running' }, tables: [{ ...table, players }] });
    await page.goto('/commander/dealer/1?venue_id=' + venueId);
    await page.getByRole('button', { name: /^Seat 1 - Rowan Fixture/ }).click();
    const action = (name: string) => page.getByRole('dialog').getByRole('button', { name, exact: true });
    for (const label of ['Move Player', 'Bust Out', 'Add-On']) {
      await expect(action(label)).toHaveCSS('background-image', /linear-gradient/);
      await expect(action(label)).toHaveCSS('box-shadow', /inset/);
    }
    expect(await action('Move Player').evaluate(el => getComputedStyle(el).backgroundImage)).not.toBe(
      await action('Bust Out').evaluate(el => getComputedStyle(el).backgroundImage));
    await page.goto('/commander/tablet/1?venue_id=' + venueId);
    await page.locator('.ca-seat').filter({ hasText: 'Rowan' }).click();
    const timer = page.locator('.cmd-device-form-sheet button[aria-pressed]').first();
    await expect(timer).toHaveCSS('background-image', /linear-gradient/);
    await expect(timer).toHaveCSS('box-shadow', /inset/);
  });
}

for (const width of [390, 1440]) {
  test(`standalone marketing, tablet and display controls have raised edges at ${width}px`, async ({ page, context, baseURL }) => {
    await room(page, context, baseURL);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    async function expectRelief(surface: Locator) {
      await expect(surface).toBeVisible();
      await expect(surface).toHaveCSS('box-shadow', /inset/);
      await expect(surface).toHaveCSS('box-shadow', /rgba?\([^)]+\) 0px [1-9][\d.]*px [\d.]+px [\d.]+px(?:,|$)/);
    }

    await page.goto('/commander');
    await expectRelief(page.locator('#pricing .cmd-device-sheet').first());
    await page.getByRole('button', { name: 'Interactive Walkthrough' }).click();
    const walkthrough = page.getByRole('dialog', { name: 'Club Commander Interactive Walkthrough' });
    await expectRelief(walkthrough);
    await expectRelief(walkthrough.getByRole('button', { pressed: true }).first());
    await walkthrough.getByRole('button', { name: 'Close Demo' }).click();

    await page.goto('/commander/tablet/1');
    await expectRelief(page.getByRole('button', { name: 'QR Table Concierge' }));
    const rules = await bounds(page.locator('.cmd-tablet-rule-tools'));
    const actions = await bounds(page.locator('.cmd-tablet-action-tools'));
    expect(rules.x + rules.width <= actions.x || rules.y + rules.height <= actions.y).toBe(true);
    await page.goto('/commander/displays/announcements?manage=1');
    const templates = page.locator('.mgmt-panel').getByRole('button', { name: 'Tournament Starting' });
    await expectRelief(templates);
    await expect.poll(async () => {
      const box = await bounds(templates);
      return box.x + box.width;
    }).toBeLessThanOrEqual(width);
    await templates.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.goto('/commander/displays/leaderboard?preview=1');
    const poy = page.getByRole('button', { name: 'POY Standings' });
    await expectRelief(poy);
    await poy.click();
    await expect(poy).toHaveAttribute('aria-pressed', 'true');
    await page.goto('/commander/displays/stream-overlay');
    await expect(page.locator('[data-commander-sd]')).toBeVisible();
    await expect(page.locator('[data-standalone-material]')).toHaveCount(0);
  });
}

for (const width of [390, 1440]) {
  test('venue and membership QR images decode offline at ' + width, async ({ page, context, baseURL }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    const state = await room(page, context, baseURL);
    const decode = async (image: Locator) => {
      await image.evaluate((el: HTMLImageElement) => el.decode());
      const codes = await readBarcodes(await image.screenshot(), { formats: ['QRCode'] });
      return codes.map(code => code.text);
    };
    await page.goto('/commander/qr-code');
    for (const [label, path] of [['Venue Check-In', 'check-in'], ['Join Waitlist', 'waitlist'], ['Live Lobby', 'venues']]) {
      const tab = page.getByRole('button', { name: label, exact: true });
      await tab.click();
      expect(await tab.locator('span').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const qr = page.getByRole('img', { name: label + ' QR Code', exact: true });
      expect(await decode(qr)).toEqual(['https://smarter.poker/hub/commander/' + path + '/' + venueId + '?ref=qr_' + venueId]);
      if (path === 'check-in') await page.screenshot({ path: info.outputPath('venue-qr-' + width + '.jpg') });
    }
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: /Download PNG/i }).click();
    const png = await download;
    expect(png.suggestedFilename()).toMatch(/\.png$/);
    const codes = await readBarcodes(readFileSync((await png.path())!), { formats: ['QRCode'] });
    expect(codes.map(code => code.text)).toEqual(['https://smarter.poker/hub/commander/venues/' + venueId + '?ref=qr_' + venueId]);
    let token: string | null = 'local-test-member-token';
    let memberNumber: string | null = 'FIXTURE-17';
    await page.route('**/api/commander/members/fixture-member?*', route => route.fulfill({
      json: {
        success: true,
        data: {
          member: {
            id: 'fixture-member', venue_id: venueId, first_name: 'Test', last_name: 'Member',
            member_number: memberNumber, qr_code: token,
          },
        },
      },
    }));
    for (const expected of ['local-test-member-token', 'FIXTURE-17']) {
      await page.goto('/commander/members/fixture-member');
      await page.getByRole('button', { name: 'Print Member Card', exact: true }).click();
      expect(await decode(page.getByRole('img', { name: 'QR Code', exact: true }))).toEqual([expected]);
      await expect(page.getByRole('dialog', { name: 'Member Card' }).filter({ has: page.getByLabel('Close Card Preview') }).getByText('No Plan', { exact: true })).toBeVisible();
      if (token) await page.screenshot({ path: info.outputPath('membership-card-qr-' + width + '.jpg') });
      token = null;
    }
    memberNumber = null;
    await page.goto('/commander/members/fixture-member');
    await page.getByRole('button', { name: 'Print Member Card', exact: true }).click();
    await expect(page.getByText('Member Card Requires A Valid QR Code Or Member Number.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Print Card', exact: true })).toHaveCount(0);
    expect(state.qrRequests).toEqual([]);
  });
}

for (const size of [{width:1920,height:1080},{width:1280,height:720}]) {
  test('premium waiting list keeps ten names, a lower-right join QR and one floor footer at '+size.width,async ({page,context,baseURL})=>{
    await page.setViewportSize(size);
    const entries=games.slice(0,4).flatMap((game,g)=>Array.from({length:10},(_,i)=>entry('dense-'+g+'-'+i,'Guest'+(i+1)+' Surname',game,i+1)));
    await room(page,context,baseURL,entries);
    await page.goto('/commander/displays/waitlist?venue_id='+venueId);
    await expect(page.getByRole('heading',{name:'Waiting List',exact:true})).toBeVisible();
    const card=page.getByRole('article',{name:games[0],exact:true});
    await expect(card.locator('li')).toHaveCount(10);
    const last=await bounds(card.locator('li').last());
    const footer=await bounds(page.getByLabel('Player Display Footer'));
    expect(last.y+last.height).toBeLessThanOrEqual(footer.y+1);
    await expect(page.locator('[data-tv-bottom-bar]')).toHaveCount(1);
    const bar=await bounds(page.locator('[data-tv-bottom-bar]'));
    const qr=await bounds(page.getByRole('link',{name:'Scan To Join',exact:true}));
    expect(qr.x+qr.width).toBeGreaterThan(size.width*.94);
    expect(qr.y).toBeGreaterThanOrEqual(footer.y-1);
    expect(qr.y+qr.height).toBeLessThanOrEqual(bar.y+1);
    const club=await bounds(page.locator('header').getByText('Fixture Poker Room',{exact:true}));
    const title=await bounds(page.getByRole('heading',{name:'Waiting List',exact:true}));
    expect(title.x).toBeGreaterThanOrEqual(club.x+club.width);
    expect(Math.abs(title.x+title.width/2-size.width/2)).toBeLessThan(4);
    await expect(page.getByLabel('Room Announcement', { exact: true })).toHaveCount(0);
    await expect(page.getByText(/Please wait for your name to be called before taking a seat/i)).toBeVisible();
    await page.screenshot({path:'test-results/premium-waitlist-'+size.width+'.png'});
  });
}


test.describe('low-DPR premium waiting list QR', () => {
test.use({ deviceScaleFactor: 1 });
test('ten waiting names use the approved readable type and keep hold and call metadata inside their rows', async ({ page, context, baseURL }) => {
  await page.evaluate(() => (document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : null));
  await page.setViewportSize({ width: 960, height: 540 });
  const labels = ['NLH 1/2', 'NLH 2/5', 'PLO 1/2'];
  const entries = Array.from({ length: 10 }, (_, index) => ({
    ...entry('readable-' + index, `Guest${index + 1} Surname`, labels[0], index + 1, index === 0 ? 'called' : 'waiting'),
    place_in_line: index === 0 ? null : index,
    ...(index === 0 ? { call_expires_at: new Date(Date.now() + 120000).toISOString() } : {}),
    ...(index === 9 ? { signup_method: 'web', hold_expires_at: new Date(Date.now() + 600000).toISOString() } : {}),
  }));
  await room(page, context, baseURL, entries, 'Room Announcement');
  await page.route('**/api/commander/settings*', route => route.fulfill({ json: { success: true, data: {
    venue_profile: { id: venueId, name: 'Fixture Poker Room', public_waitlist_available: true },
    show_player_names_on_display: false, desk_customization: { gameTypes: labels },
  } } }));
  await page.route('**/api/commander/tables?*', route => route.fulfill({ json: { success: true, data: { tables: [tables[0], tables[1], tables[3]] } } }));
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId);
  const card = page.getByRole('article', { name: labels[0], exact: true });
  await expect(card.locator('li')).toHaveCount(10);
  const called = card.locator('li').first();
  await expect(called.getByText(/^Called/)).toBeVisible();
  await expect(called.getByText(/^next up$/i)).toHaveCount(0);
  const next = card.locator('li').nth(1);
  await expect(next.getByText(/^next up$/i)).toBeVisible();
  await expect(next.getByText('1', { exact: true })).toBeVisible();
  await expect(next.getByText('Guest2 S.', { exact: true })).toBeVisible();
  await expect(card.locator('li').nth(2).getByText('2', { exact: true })).toBeVisible();
  await expect(card.getByText(/^next up$/i)).toHaveCount(1);
  await expect(page.getByText(/Surname/)).toHaveCount(0);
  await expect(page.locator('[data-qr-grid-ready]')).toHaveAttribute('data-qr-grid-ready', 'true');
  const metrics = await card.evaluate(el => {
    const rows = el.querySelectorAll('li');
    const plain = rows[2].querySelector('div > span') as HTMLElement;
    const nextName = rows[1].querySelector('div > span') as HTMLElement;
    const held = rows[9], heldName = held.querySelector('div > span')!, metadata = held.querySelector('small')!;
    const scale = rows[2].getBoundingClientRect().height / (rows[2] as HTMLElement).offsetHeight;
    return { physicalFont: parseFloat(getComputedStyle(plain).fontSize) * scale,
      nextFont: parseFloat(getComputedStyle(nextName).fontSize) * scale,
      plainFont: getComputedStyle(plain).fontSize, heldFont: getComputedStyle(heldName).fontSize,
      row: held.getBoundingClientRect().toJSON(), rank: held.firstElementChild!.getBoundingClientRect().toJSON(), name: heldName.getBoundingClientRect().toJSON(),
      metadata: metadata.getBoundingClientRect().toJSON(), card: el.getBoundingClientRect().toJSON() };
  });
  expect.soft(metrics.physicalFont, 'Names match the approved mockup normalized to 960px').toBeGreaterThanOrEqual(19.5);
  expect.soft(metrics.nextFont).toBeGreaterThanOrEqual(metrics.physicalFont);
  expect.soft(metrics.heldFont).toBe(metrics.plainFont);
  for (const box of [metrics.rank, metrics.name, metrics.metadata]) {
    expect.soft(box.y).toBeGreaterThanOrEqual(metrics.row.y - 0.5);
    expect.soft(box.y + box.height).toBeLessThanOrEqual(metrics.row.y + metrics.row.height + 0.5);
  }
  expect(metrics.row.y + metrics.row.height).toBeLessThanOrEqual(metrics.card.y + metrics.card.height + 1);
  await expect(card.locator('li').last().locator('small')).toContainText('Web');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
for (const palette of ['saved-black','standard-navy']) {
test('Silver Split fills the board with three cash queues and a silver Next Up per game '+palette,async ({page,context,baseURL})=>{
  await page.setViewportSize({width:960,height:540});
  const labels=['NLH 1/2','NLH 2/5','PLO 1/2'];
  const names=[['Sophia Z.','Ethan B.','Isabella F.'],['Liam O.'],['Ava S.','Noah P.']];
  const fullNames = [['Sophia Zane','Ethan Banks','Isabella Frost'],['Liam Olsen'],['Ava Stone','Noah Pratt']];
  const entries = labels.flatMap((label, g) => fullNames[g].map((name, i) => ({
    ...entry('cash-material-'+g+'-'+i, name, label, (i + 1) * 10),
    place_in_line: i + 1, live_wait_minutes: (i + 1) * 15,
  })));
  await room(page,context,baseURL,entries,'Live Waitlist - Test Message');
  await page.route('**/api/commander/settings',route=>route.fulfill({json:{success:true,data:{
    venue_profile:{id:venueId,name:'Club JAQK',logo_url:'/fixture-jaqk-logo.png',public_waitlist_available:true},show_player_names_on_display:false,
    desk_customization:{gameTypes:labels,...(palette==='saved-black'?{bgColor:'#000000',cardBgColor:'#050505',textColor:'#E0E0E0',borderColor:'#666666',headerColor:'#B8860B',accentColor:'#D4AF37'}:{bgColor:'#040D18',cardBgColor:'#0A1829',textColor:'#F2F7FF',borderColor:'#445E77',headerColor:'#1054AE',accentColor:'#BDD0E2'}),tickerMessage:'Live Waitlist - Test Message'}
  }}}));
  await page.route('**/api/commander/tables?*',route=>route.fulfill({json:{success:true,data:{tables:[tables[0],tables[1],tables[3]].map((t,i)=>({...t,table_number:i+1}))}}}));
  await page.route('**/displays/room-board?*',route=>route.fulfill({json:{success:true,data:{dealer_rotation_tables:[1,2,3,4,5],table_breaks:[]}}}));
  await page.route('**/fixture-jaqk-logo.png',route=>route.fulfill(process.env.CLOCK_MATERIAL_LOGO ? {path:process.env.CLOCK_MATERIAL_LOGO,contentType:'image/png'} : {body:'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><path d="M20 2L4 22Q0 34 16 32L12 39H28L24 32Q40 34 36 22Z" fill="silver"/></svg>',contentType:'image/svg+xml'}));
  await page.goto('/commander/displays/waitlist?venue_id='+venueId);
  const grid=page.getByRole('region',{name:'Game Queues'}),cards=grid.getByRole('article');
  await expect(cards).toHaveCount(3);
  await expect(page.getByLabel('Room Announcement', { exact: true })).toContainText('Live Waitlist - Test Message');
  const totals = page.getByRole('status', { name: 'Seat Calls' });
  await expect(totals.getByText('6 Waiting', { exact: true })).toBeVisible();
  await expect(totals.getByText('3 Games', { exact: true })).toBeVisible();
  for (let g = 0; g < labels.length; g++) {
    const card = cards.nth(g), rows = card.locator('li');
    await expect(card.getByRole('heading')).toHaveText(labels[g]);
    await expect(card.getByText('Table ' + (g + 1), { exact: true })).toBeVisible();
    await expect(card.getByText(names[g].length + ' Waiting', { exact: true })).toBeVisible();
    await expect(card.getByText([45, 15, 30][g] + ' min Est. Wait', { exact: true })).toBeVisible();
    await expect(rows).toHaveCount(names[g].length);
    await expect(card.getByText(/^next up$/i)).toHaveCount(1);
    const next = rows.first().getByText(/^next up$/i);
    await expect(next).toBeVisible();
    await expect(next).toHaveCSS('color', 'rgb(220, 232, 245)');
    // Owner's ruling: no yellow or gold anywhere. Every colour on the row stays neutral or cool.
    const warm = await rows.first().evaluate((row) => [row, ...row.querySelectorAll('*')]
      .flatMap((el) => [getComputedStyle(el), getComputedStyle(el, '::before')])
      .flatMap((s) => [s.color, s.backgroundColor, s.backgroundImage, s.boxShadow, s.borderTopColor, s.borderBottomColor].join(' ').match(/rgba?\([^)]+\)/g) || [])
      .filter((c) => { const [r, , b] = c.match(/[\d.]+/g)!.map(Number); return r > b + 12; }));
    expect([...new Set(warm)]).toEqual([]);
    for (let i = 0; i < names[g].length; i++) {
      await expect(rows.nth(i).getByText(String(i + 1), { exact: true })).toBeVisible();
      await expect(rows.nth(i).getByText(names[g][i], { exact: true })).toBeVisible();
      await expect(page.getByText(fullNames[g][i])).toHaveCount(0);
    }
  }
  await page.keyboard.press('Enter');
  await expect(grid.locator(':scope > [aria-hidden="true"]')).toHaveCount(0);
  const area = await bounds(grid);
  const [first, middle, last] = await Promise.all((await cards.all()).map(bounds));
  expect(first.width / area.width).toBeGreaterThan(.30);
  const leftInset = first.x - area.x, rightInset = area.x + area.width - last.x - last.width;
  expect(Math.abs(leftInset - rightInset)).toBeLessThan(2);
  expect(Math.abs(leftInset)).toBeLessThan(area.width * .03);
  for (const card of [middle, last]) {
    expect(Math.abs(card.width - first.width)).toBeLessThan(2);
    expect(Math.abs(card.y - first.y)).toBeLessThan(1);
  }
  expect(middle.x).toBeGreaterThan(first.x + first.width);
  expect(last.x).toBeGreaterThan(middle.x + middle.width);
  const heading=await bounds(cards.first().getByRole('heading'));
  const count=await bounds(cards.first().getByText('3 Waiting',{exact:true}));
  const estimate=await bounds(cards.first().getByText('45 min Est. Wait',{exact:true}));
  expect(count.y).toBeGreaterThanOrEqual(heading.y+heading.height-1);
  expect(count.x + count.width).toBeLessThanOrEqual(estimate.x + 1);
  expect(Math.abs(count.y - estimate.y)).toBeLessThan(1);
  expect(Math.abs(count.width - estimate.width)).toBeLessThan(2);
  expect(Math.abs((heading.x+heading.width/2)-(first.x+first.width/2))).toBeLessThan(5);
  const bar=page.locator('[data-tv-bottom-bar]');
  await expect(bar.getByText('Dealer Rotation · T1, T2, T3, T4, T5')).toBeVisible();
  await expect(page.locator('[data-tv-powered-by]')).toHaveCount(1);
  const powered=await bounds(bar.locator('[data-tv-powered-by]'));
  const join=await bounds(page.getByRole('link',{name:'Scan To Join',exact:true}));
  expect(join.y).toBeGreaterThanOrEqual(area.y + area.height - 1);
  expect(join.y + join.height).toBeLessThanOrEqual(powered.y + 1);
  expect(join.x + join.width).toBeGreaterThan(last.x + last.width * .85);
  const qr=page.getByRole('link',{name:'Scan To Join',exact:true}).locator('svg');
  await expect(qr).toHaveAttribute('data-qr-grid-ready', 'true');
  await test.info().attach('waitlist-qr-geometry', { contentType: 'application/json', body: Buffer.from(JSON.stringify(await qr.evaluate(el => ({
    viewBox: el.getAttribute('viewBox'), bounds: el.getBoundingClientRect().toJSON(),
    clientWidth: el.clientWidth, clientHeight: el.clientHeight, dpr: devicePixelRatio,
    quietZone: el.querySelector('rect')?.outerHTML,
  })))) });
  const pixelsPerModule = () => qr.evaluate((el: SVGSVGElement) => el.getBoundingClientRect().width * devicePixelRatio / el.viewBox.baseVal.width);
  await expect.poll(pixelsPerModule, {
    message: 'Low-DPR TV QR retains at least two real physical pixels per module',
  }).toBeGreaterThanOrEqual(1.999);
  await expect(qr.locator('path')).toHaveAttribute('d',/M/);
  const codes=await readBarcodes(await qr.screenshot(),{formats:['QRCode']});
  expect(codes.map(code=>code.text)).toContain('https://smarter.poker/hub/commander/waitlist/'+venueId);
  // Chromium can acknowledge exitFullscreen before the OS window returns to
  // normal. Retry only the resize, then audit the actual QR at both sizes.
  const resizeTv = (width: number, height: number) => expect(async () => {
    await page.evaluate(async () => {
      if (document.fullscreenElement) await document.exitFullscreen();
    });
    await page.setViewportSize({ width, height });
  }).toPass({ timeout: 5000 });
  await resizeTv(1280, 720);
  await expect.poll(pixelsPerModule).toBeGreaterThanOrEqual(1.999);
  expect((await readBarcodes(await qr.screenshot(), { formats: ['QRCode'] })).map(code => code.text)).toContain('https://smarter.poker/hub/commander/waitlist/'+venueId);
  await resizeTv(960, 540);
  await expect.poll(pixelsPerModule).toBeGreaterThanOrEqual(1.999);
  expect((await readBarcodes(await qr.screenshot(), { formats: ['QRCode'] })).map(code => code.text)).toContain('https://smarter.poker/hub/commander/waitlist/'+venueId);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:(process.env.CLOCK_MATERIAL_SHOTS || 'test-results')+'/waitlist-material-'+palette+'-960.png'});
});

}
});

for (const rotation of [0, 90]) {
  test(`Fire TV ten-name queues refit wrapped headers after a page change at rotation ${rotation}`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 960, height: 484 });
    const labels = [...games.slice(0, 4), ...['NLH', 'PLO', 'BIG-O', 'MIXED'].map(type => type + ' 200/400(400)/800(800)/1600(1600)/3200(3200)/6400(6400)')];
    const entries = labels.flatMap((label, game) => Array.from({ length: 10 }, (_, index) => entry(`wrapped-${game}-${index}`, `Guest${index + 1} Surname`, label, index + 1)));
    const state = await room(page, context, baseURL, entries);
    await page.route('**/api/commander/settings*', route => route.fulfill({ json: { success: true, data: {
      venue_profile: { id: venueId, name: 'Fixture Poker Room', public_waitlist_available: true },
      show_player_names_on_display: false, desk_customization: { gameTypes: labels },
    } } }));
    await page.route('**/api/commander/tables?*', route => route.fulfill({ json: { success: true, data: { tables: [] } } }));
    await page.goto('/commander/displays/waitlist?venue_id=' + venueId + (rotation ? '&rotation=90&orientation=portrait' : ''));
    await expect(page.getByRole('heading', { name: 'Waiting List', exact: true })).toBeVisible();
    const wrapped = page.getByRole('article', { name: labels[4], exact: true });
    for (let pageIndex = 0; pageIndex < 4 && !await wrapped.count(); pageIndex++) {
      await page.getByRole('button', { name: 'Next Page', exact: true }).click();
    }
    await expect(wrapped).toBeVisible();
    await expect.poll(() => wrapped.locator('li').count()).toBeGreaterThan(0);
    expect(await wrapped.locator('li').count()).toBeLessThanOrEqual(10);
    await expect.poll(() => wrapped.evaluate(card => {
      const list = card.querySelector('ol')!;
      let headerHeight = 0;
      for (let header = list.previousElementSibling; header; header = header.previousElementSibling) {
        // Keep fractional header heights until the final comparison.
        headerHeight += parseFloat(getComputedStyle(header).height);
      }
      return headerHeight + list.scrollHeight - card.clientHeight;
    })).toBeLessThanOrEqual(1);
    const header = await wrapped.locator('h2').evaluate(heading => ({
      height: (heading as HTMLElement).offsetHeight,
      lineHeight: parseFloat(getComputedStyle(heading).lineHeight),
    }));
    expect(header.height, 'fixture has a genuinely wrapped game header').toBeGreaterThan(header.lineHeight + 20);
    const cardBox = await bounds(wrapped);
    const last = await bounds(wrapped.locator('li').last());
    expect(last.x).toBeGreaterThanOrEqual(cardBox.x - 1);
    expect(last.y).toBeGreaterThanOrEqual(cardBox.y - 1);
    expect(last.x + last.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
    expect(last.y + last.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);
    expect(await wrapped.locator('li div > span').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(18);
    const seen = new Set<string>();
    for (let index = 0; index < 12 && seen.size < 10; index++) {
      if (await wrapped.count()) {
        for (const text of await wrapped.locator('li').allTextContents()) {
          const name = text.match(/Guest\d+ S\./)?.[0];
          if (name) seen.add(name);
        }
      }
      if (seen.size < 10) await page.getByRole('button', { name: 'Next Page', exact: true }).click();
    }
    expect([...seen].sort()).toEqual(Array.from({ length: 10 }, (_, index) => `Guest${index + 1} S.`).sort());
    const lastRange = await wrapped.locator('li').allTextContents();
    for (const direction of ['prev', 'next']) {
      await page.evaluate(direction => window.dispatchEvent(new CustomEvent('commander-tv-remote-nav', { detail: { direction } })), direction);
    }
    await expect(wrapped.locator('li')).toHaveText(lastRange);
    const removedLabel = labels[4];
    labels.splice(4, 1);
    for (let index = entries.length - 1; index >= 0; index--) {
      if (entries[index].game_type + ' ' + entries[index].stakes === removedLabel) entries.splice(index, 1);
    }
    await page.evaluate(() => {
      const channel = new BroadcastChannel('commander-sync');
      for (const entity of ['settings', 'waitlist']) channel.postMessage({ type: 'data-changed', entity, ts: Date.now(), tabId: 'other-tab' });
      channel.close();
    });
    await expect(wrapped).toHaveCount(0);
    await expect.poll(() => page.getByRole('region', { name: 'Game Queues' }).getByRole('article').count()).toBeGreaterThan(0);
    expect(state.errors).toEqual([]);
  });
}


test('paired native waitlist reads its scoped display feed without staff APIs and clears a revoked device', async ({ page, context, baseURL }) => {
  await page.evaluate(() => (document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : null));
  await page.setViewportSize({ width: 960, height: 540 });
  await room(page, context, baseURL);
  await context.addInitScript(({ venueId }) => {
    localStorage.removeItem('commander_staff');
    localStorage.setItem('commander_device_credentials_v1', JSON.stringify({ [venueId + ':room']: { token: 'synthetic-local-device', expires_at: new Date(Date.now() + 864e5).toISOString() } }));
    (window as unknown as Record<string, unknown>).__COMMANDER_NATIVE_TV_KIOSK__ = true;
  }, { venueId });
  await page.clock.install();
  let revoked = false;
  const staffReads: string[] = [];
  const settings = { venue_profile: { id: venueId, name: 'Fixture Poker Room', public_waitlist_available: true }, show_player_names_on_display: false, desk_customization: { gameTypes: [games[0]] } };
  await page.route('**/api/commander/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/commander', '');
    if (['/settings', '/tables', '/waitlist', '/high-hands', '/promotions', '/announcements'].includes(path)) {
      staffReads.push(path);
      return route.fulfill({ status: 401, json: { success: false } });
    }
    if (path === '/displays/room-board') {
      expect(route.request().headers()['x-device-credential']).toBe('synthetic-local-device');
      if (revoked) return route.fulfill({ status: 401, json: { success: false, error: { code: 'DEVICE_CREDENTIAL_REVOKED' } } });
      const section = url.searchParams.get('section');
      const data = section === 'waitlist-settings' ? settings : section === 'floor' ? { dealer_rotation_tables: [1, 3], table_breaks: [] } : section === 'supplement' ? {} : {
        settings, tables: [tables[0]], waitlist: Array.from({ length: 10 }, (_, index) => entry('native-' + index, 'Sophia Z.', games[0], index + 1)), promotions: [], announcements: [],
      };
      return route.fulfill({ json: { success: true, data } });
    }
    return route.fallback();
  });
  await page.goto('/commander/displays/waitlist?venue_id=' + venueId + '&device_id=native-wall-tv');
  await expect(page.getByRole('heading', { name: 'Waiting List', exact: true })).toBeVisible();
  await expect(page.getByRole('article', { name: games[0], exact: true }).locator('li')).toHaveCount(10);
  await expect(page.getByText('Dealer Rotation · T1, T3', { exact: true })).toBeVisible();
  expect(staffReads).toEqual([]);
  await expect(page.getByText('Sophia Zebra', { exact: true })).toHaveCount(0);
  revoked = true;
  await page.clock.fastForward(31_000);
  await expect(page.getByRole('alert').filter({hasText:'Waitlist Access Unavailable'})).toBeVisible();
  await expect(page.getByText('Sophia Z.', { exact: true })).toHaveCount(0);
});

test('desk clears revoked table and must-move data while retaining authorized waitlist entries', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL, [entry('guest', 'Desk Guest', games[5], 1, 'called')]);
  await page.clock.install();
  await page.goto('/commander/waitlist/desk');
  const card = page.getByRole('region', { name: games[5], exact: true });
  await expect(card).toContainText('T6 Feeder');
  await card.getByRole('button', { name: 'Seat Desk Guest' }).click();
  await expect(page.getByRole('group', { name: 'Table 6', exact: true })).toBeVisible();

  await page.route('**/api/commander/tables?**', route => route.fulfill({ status: 403, json: { success: false } }));
  await page.route('**/api/commander/games/must-move-status?**', route => route.fulfill({ status: 403, json: { success: false } }));
  await page.clock.fastForward(30_000);
  await expect(page.getByRole('group', { name: 'Table 6', exact: true })).toHaveCount(0);
  await expect(card).not.toContainText('T6 Feeder');
  await expect(card).toContainText('Desk Guest');

  await page.unroute('**/api/commander/tables?**');
  await page.unroute('**/api/commander/games/must-move-status?**');
  await page.clock.fastForward(30_000);
  await expect(card).toContainText('T6 Feeder');
});

test('seat preferences retain last-known rows on outage and clear them on access denial', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await page.goto('/commander/waitlist/desk');
  await page.getByRole('button', { name: 'Table Change', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Table Change Queue' });
  const refresh = drawer.getByRole('button', { name: 'Refresh Table Change Board' });
  await expect(drawer).toContainText('Riley North');
  let status = 503;
  await page.route('**/waitlist/table-changes?**', route => route.fulfill({ status, json: { success: false } }));
  await refresh.click();
  await expect(drawer.getByRole('status')).toBeVisible();
  await expect(drawer).toContainText('Riley North');
  status = 403;
  await refresh.click();
  await expect(drawer).not.toContainText('Riley North');
  await page.unroute('**/waitlist/table-changes?**');
  await refresh.click();
  await expect(drawer).toContainText('Riley North');
});

test('a late seat-preference read cannot restore a completed request', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  await page.goto('/commander/waitlist/desk');
  await page.getByRole('button', { name: 'Table Change', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Table Change Queue' });
  await expect(drawer).toContainText('Riley North');

  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  let waiting = false;
  let completed = false;
  await page.route('**/waitlist/table-changes**', async route => {
    if (route.request().method() === 'POST') {
      completed = true;
      return route.fulfill({ json: { success: true, data: { requests: [] } } });
    }
    const stale = !completed;
    if (stale) { waiting = true; await paused; }
    return route.fulfill({ headers: { 'x-fixture-read': stale ? 'stale' : 'current' }, json: { success: true, data: { requests: stale ? [{ id: 'pref-1', player_name: 'Riley North' }] : [] } } });
  });
  await drawer.getByRole('button', { name: 'Refresh Table Change Board' }).click();
  await expect.poll(() => waiting).toBe(true);
  const staleResponse = page.waitForResponse(response => response.headers()['x-fixture-read'] === 'stale');
  try {
    await drawer.getByRole('button', { name: 'Complete', exact: true }).click();
    await expect(drawer).not.toContainText('Riley North');
  } finally {
    release();
  }
  await (await staleResponse).finished();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(drawer.getByRole('button', { name: 'Refresh Table Change Board' })).toBeEnabled();
  await expect(drawer).not.toContainText('Riley North');
});

test.describe('approved waiting-list reference geometry', () => {
  test.use({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 2 });
  test('four cash queues retain the approved forty-name layout without a Welcome row', async ({ page, context, baseURL }) => {
    await context.addInitScript(() => { (window as any).__COMMANDER_NATIVE_TV_KIOSK__ = true; });
    const labels = ['NLH 1/2', 'NLH 2/5', 'PLO 1/2', 'NLH 200/400(400)'];
    const names = [
      ['Sophia Z.','Ethan B.','Isabella F.','Oliver M.','Charlotte R.','James W.','Amelia K.','Lucas D.','Mia S.','Henry T.'],
      ['Liam O.','Emma C.','Noah G.','Ava L.','Mason H.','Evelyn J.','Logan P.','Harper N.','Jack F.','Ella B.'],
      ['Ava S.','Noah P.','Leo A.','Grace D.','Owen R.','Lily M.','Wyatt C.','Nora H.','Luke E.','Chloe V.'],
      ['Daniel K.','Zoe T.','Isaac B.','Hannah S.','Caleb W.','Aria F.','Nathan L.','Layla G.','Eli M.','Stella R.'],
    ];
    const entries = labels.flatMap((label, group) => names[group].map((name, index) => ({
      ...entry(`reference-${group}-${index}`, name, label, index + 1), live_wait_minutes: [45,15,30,0][group],
    })));
    await room(page, context, baseURL, entries);
    await page.route('**/api/commander/settings*', route => route.fulfill({json:{success:true,data:{
      venue_profile:{id:venueId,name:'Club JAQK',logo_url:'/reference-club-logo.png',public_waitlist_available:true},
      show_player_names_on_display:true,desk_customization:{gameTypes:[...labels,'BIG-O 2/5','MIXED 5/10','NLH 5/10'],
        bgColor:'#040D18',cardBgColor:'#0A1829',textColor:'#F2F7FF',borderColor:'#445E77',headerColor:'#1054AE',accentColor:'#BDD0E2'}
    }}}));
    const tableGroups=[[1,14],[2,6,7,15],[3,10,11],[4,5]];
    await page.route('**/api/commander/tables?*', route => route.fulfill({json:{success:true,data:{tables:labels.flatMap((label, group)=>tableGroups[group].map(number=>({
      id:`reference-table-${number}`,table_number:number,mode:'cash',table_purpose:'cash',tournament_id:null,status:'in_use',
      game_type:label.split(' ')[0],stakes:label.split(' ')[1],current_game_id:null,seats:[]
    })))}}}));
    await page.route('**/displays/room-board?*', route => route.fulfill({json:{success:true,data:{dealer_rotation_tables:[1,2,3,4,5],table_breaks:[]}}}));
    await page.route('**/reference-club-logo.png', route => route.fulfill(process.env.CLOCK_MATERIAL_LOGO ? {path:process.env.CLOCK_MATERIAL_LOGO,contentType:'image/png'} : {body:'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><path d="M20 2L4 22Q0 34 16 32L12 39H28L24 32Q40 34 36 22Z" fill="silver"/></svg>',contentType:'image/svg+xml'}));
    await page.goto('/commander/displays/waitlist?venue_id='+venueId);
    const cards=page.getByRole('region',{name:'Game Queues'}).getByRole('article');
    await expect(cards).toHaveCount(4);
    for(let index=0;index<4;index++) await expect(cards.nth(index).locator('li')).toHaveCount(10);
    await expect(page.getByText('Welcome To Club JAQK',{exact:true})).toHaveCount(0);
    await expect(page.locator('[data-qr-grid-ready]')).toHaveAttribute('data-qr-grid-ready','true');
    const geometry = await cards.evaluateAll(queues => queues.map(card => {
      const rows = Array.from(card.querySelectorAll('li'), row => row.getBoundingClientRect());
      const list = card.querySelector('ol')!.getBoundingClientRect();
      return {
        first: rows[0].top, firstHeight: rows[0].height, rowHeight: rows[1].height,
        last: rows[9].bottom, listBottom: list.bottom, cardBottom: card.getBoundingClientRect().bottom,
        aligned: rows.slice(1).every((row, i) =>
          Math.abs(row.height - rows[1].height) < 1 && Math.abs(row.top - rows[i].bottom) < 1),
      };
    }));
    const footer = await bounds(page.getByLabel('Player Display Footer'));
    for (const queue of geometry) {
      expect(Math.abs(queue.first - geometry[0].first)).toBeLessThan(1);
      expect(queue.firstHeight).toBeGreaterThanOrEqual(queue.rowHeight);
      expect(queue.aligned).toBe(true);
      expect(queue.last).toBeLessThanOrEqual(queue.listBottom + 1);
      expect(queue.listBottom).toBeLessThanOrEqual(queue.cardBottom + 1);
      expect(queue.cardBottom).toBeLessThanOrEqual(footer.y + 1);
    }
    expect((await bounds(page.locator('[data-tv-bottom-bar]'))).height / 540).toBeLessThan(.065);
    await expect(cards.first().locator('ol')).toHaveCSS('background-image', /repeating-linear-gradient/);
    const powered=await bounds(page.locator('[data-tv-powered-by]')), join=await bounds(page.getByRole('link',{name:'Scan To Join',exact:true}));
    expect(join.y + join.height).toBeLessThanOrEqual(powered.y + 1);
    await expect(cards.first().getByRole('heading').locator('..'))
      .toHaveCSS('background-image',/rgb\(1, 64, 181\).*rgb\(2, 33, 96\)/);
    await expect(cards.first().getByText('Player', { exact: true }).locator('..'))
      .toHaveCSS('background-image', /rgb\(193, 205, 224\).*rgb\(170, 186, 207\)/);
    await expect(cards.locator('li[data-next-up="1"]')).toHaveCount(4);
    await expect(cards.first().locator('li').first())
      .toHaveCSS('background-image', /rgb\(18, 40, 75\).*rgb\(11, 25, 50\)/);
    await page.screenshot({path:(process.env.CLOCK_MATERIAL_SHOTS||'test-results')+'/waiting-reference-4x10.png'});
  });
});

test('desk centers title and wait metrics between matching controls', async ({ page, context, baseURL }) => {
  const queue = [entry('first', 'Fixture One', games[0], 1), entry('second', 'Fixture Two', games[0], 2)];
  await room(page, context, baseURL, queue);
  await page.route('**/api/commander/waitlist?**', route => route.fulfill({
    json: { success: true, data: queue.map((row, index) => ({ ...row, live_wait_minutes: 30 + index * 30 })) },
  }));
  await page.goto('/commander/waitlist/desk');
  const header = page.getByRole('region', { name: games[0], exact: true }).locator('.wl-card-heading');
  for (const width of [1457, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(header.getByText('2 Waiting', { exact: true })).toBeVisible();
    await expect(header.getByText('45 Min Avg', { exact: true })).toBeVisible();
    await header.screenshot({ path: test.info().outputPath(`desk-heading-${width}.png`) });
    const sizes = await header.evaluate(el => {
      const count = el.querySelector('.wl-count')!;
      const title = el.querySelector('.wl-game-title')!;
      const left = el.querySelector('.wl-game-close')!;
      const right = el.querySelector('.wl-game-add')!;
      const control = (button: Element) => {
        const style = getComputedStyle(button);
        const icon = button.querySelector('svg')!.getBoundingClientRect();
        const { width, height } = button.getBoundingClientRect();
        return { width, height, background: style.background, color: style.color, icon: [icon.width, icon.height] };
      };
      const label = title.getBoundingClientRect();
      const metric = count.getBoundingClientRect();
      const start = left.getBoundingClientRect().right;
      const end = right.getBoundingClientRect().left;
      return { offset: Math.abs((label.left + metric.right - start - end) / 2),
        clear: label.left > start && label.right < metric.left && metric.right < end,
        left: control(left), right: control(right),
        ratio: parseFloat(getComputedStyle(count).fontSize) / parseFloat(getComputedStyle(title).fontSize) };
    });
    expect(sizes.offset).toBeLessThan(1);
    expect(sizes.clear).toBe(true);
    expect(sizes.left).toEqual(sizes.right);
    // Keys take the 44px touch height on a phone.
    expect(sizes.left).toMatchObject(width < 640 ? { width: 44, height: 44, icon: [18, 18] } : { width: 32, height: 36, icon: [18, 18] });
    expect(sizes.ratio).toBeCloseTo(0.75, 2);
  }
});

test('the desk protects a running game and verifies a PIN before closing an interest list', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  let closed = false;
  const attempts: { request_id: string; staff_pin: string }[] = [];
  await page.route('**/api/commander/waitlist?**', route => route.fulfill({ json: {
    success: true, data: [], game_types: closed ? [] : ['HORSE 4/8'],
    cash_games: [{ id: 'game-0', table_id: 'table-0', game_type: 'NLH', stakes: '1/2', status: 'running' }],
  } }));
  await page.route('**/api/commander/waitlist/close-game', route => {
    const body = route.request().postDataJSON();
    attempts.push(body);
    if (body.staff_pin !== '5678') return route.fulfill({ status: 403, json: {
      success: false, error: { code: 'INVALID_STAFF_PIN', message: 'An Authorized Staff PIN Is Required' },
    } });
    closed = true;
    return route.fulfill({ json: { success: true, data: { game_types: [], removed_count: 0 } } });
  });
  await page.goto('/commander/waitlist/desk');
  const popup = page.getByRole('dialog', { name: 'Close Game' });
  await page.getByRole('button', { name: 'Close NLH 1/2', exact: true }).click();
  await expect(popup).toContainText('This Game Is Running.');
  await expect(popup.getByRole('button', { name: 'Yes' })).toHaveCount(0);
  await popup.getByRole('button', { name: 'Back' }).click();
  const close = page.getByRole('button', { name: 'Close HORSE 4/8', exact: true });
  await close.click();
  await expect(popup).toContainText('Are You Sure You Want To Close This Game?');
  await popup.getByRole('button', { name: 'Cancel' }).click();
  expect(attempts).toHaveLength(0);
  await close.click();
  await popup.getByRole('button', { name: 'Yes' }).click();
  await popup.getByLabel('Staff PIN').fill('1234');
  await popup.getByRole('button', { name: 'Close Game', exact: true }).click();
  await expect(popup.getByRole('alert')).toContainText('An Authorized Staff PIN Is Required');
  await popup.getByLabel('Staff PIN').fill('5678');
  await popup.getByRole('button', { name: 'Close Game', exact: true }).click();
  await expect(close).toHaveCount(0);
  await expect(popup).toHaveCount(0);
  expect(attempts).toHaveLength(2);
  expect(attempts[0].request_id).toEqual(attempts[1].request_id);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Close NLH 1/2', exact: true })).toBeVisible();
  await expect(close).toHaveCount(0);
});

test('tablet confirms the reviewed cash game and retries the same request after a lost reply', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL);
  const gameId = 'face0000-0000-4000-8000-000000000006';
  const table = { ...tables[0], venue_id: venueId, mode: 'cash', current_game_id: gameId, game: { id: gameId, game_type: 'nlh', stakes: '1/2' } };
  const respond = (suffix: string, data: unknown) => page.route('**/api/commander/**' + suffix + '*', route => route.fulfill({ json: { success: true, data } }));
  await respond('/tables/by-number', table);
  await respond('/tablet-data', { table, players: [], access: 'staff', venue_id: venueId });
  await respond('/dealer/sessions', []);
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/commander/dealer/end-game', route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.abort();
    return route.fulfill({ json: { success: true, data: { closed: true, game_id: gameId, table_id: table.id } } });
  });
  await page.goto('/commander/dealer/1?venue_id=' + venueId);
  const open = page.getByRole('button', { name: 'End Game', exact: true }).first();
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'End Game', exact: true });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(requests).toHaveLength(0);
  await open.click();
  const confirm = dialog.getByRole('button', { name: 'End Game' });
  await confirm.click();
  await expect(page.getByText('Could Not Confirm Game Closure. Check Your Connection And Retry.')).toBeVisible();
  await confirm.click();
  await expect(page).toHaveURL(/\/commander\/poker-room/);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({ game_id: gameId, table_id: table.id, table_number: 1 });
  expect(requests[0].request_id).toBeTruthy();
  expect(requests[1]).toEqual(requests[0]);
});

test('a queue move requires a reason and confirms the reviewed order', async ({ page, context, baseURL }) => {
  const rows = [entry('one', 'Taylor West', games[0], 1), entry('two', 'Jamie West', games[0], 2)];
  await room(page, context, baseURL, rows);
  const writes: Record<string, unknown>[] = [];
  await page.route('**/api/commander/waitlist/reorder', route => {
    writes.push(route.request().postDataJSON());
    rows[0].position = 2;
    rows[1].position = 1;
    return route.fulfill({ json: { success: true, data: { reordered: true } } });
  });
  await page.goto('/commander/waitlist/desk');
  const game = page.getByRole('region', { name: games[0], exact: true });
  await game.getByRole('button', { name: 'More Actions For Jamie West' }).click();
  await page.getByRole('button', { name: 'Move Up', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Reorder Waitlist' });
  const confirm = dialog.getByRole('button', { name: 'Confirm Move' });
  await expect(confirm).toBeDisabled();
  await expect(dialog).toContainText('#2 → #1');
  await dialog.getByRole('combobox').selectOption('Correct Queue Position');
  await confirm.click();
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([{ entry_id: 'two', direction: 'up', reason: 'Correct Queue Position', expected_ids: ['one', 'two'],
    game_type: 'NLH', stakes: '1/2', request_id: expect.any(String) }]);
  await expect(game.getByRole('button', { name: /More Actions For/ }).first()).toHaveAccessibleName('More Actions For Jamie West');
});

test('desk excludes batch markers from player notes, hover text and search', async ({ page, context, baseURL }) => {
  await room(page, context, baseURL, [
    { ...entry('first', 'Fixture One', games[0], 1), notes: 'commander-test-week-20261210' },
    { ...entry('second', 'Fixture Two', games[0], 2), notes: '[SOURCE:walk_in] COMMANDER-TEST-WEEK-20310101 Ask for Alex' },
  ]);
  await page.goto('/commander/waitlist/desk');
  const board = page.locator('.wl-games');
  await expect(board).toContainText('Fixture One');
  await expect(board).toContainText('Fixture Two');
  await expect(board).not.toContainText(/commander-test-week/i);
  await expect(board.locator('[title*="commander-test-week" i]')).toHaveCount(0);
  await expect(board.getByTitle('Ask for Alex', { exact: true })).toBeVisible();
  await board.locator('.wl-card').first().screenshot({ path: test.info().outputPath('notes.png') });
  const search = page.getByLabel('Search Waitlist Players', { exact: true });
  await search.fill('Alex');
  await expect(board).toContainText('Fixture Two');
  await expect(page.getByText(/Fixture One/)).toHaveCount(0);
  await search.fill('commander-test-week');
  await expect(page.getByText(/Fixture Two/)).toHaveCount(0);
  await expect(page.getByText(/Fixture One/)).toHaveCount(0);
});
