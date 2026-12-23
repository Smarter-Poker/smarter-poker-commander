// Waitlist desk: one game under two names (2026-12-22, Club JAQK).
// T4 ran "PLO2510 2/5" while its three waiting players sat on a hand-typed "PL 2/5/10" column. The running
// column could not be closed and nothing could bring the two together. This drives the repair in a real
// browser against the desk with every /api route answered locally: Close offers the merge, Merge Game makes
// one list in join order, Edit Game no longer renames a game in play, Main Game names the feeders and the
// Feeder List follows time seated. The same windows are measured on a phone and in the light theme.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { contrastRatio, mixColor } from '../../src/lib/commander/clockAccessibility';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ retries: 0 });

const venueId = 990002;
const PIN = '1234';
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();

type Table = ReturnType<typeof table>;
type Entry = ReturnType<typeof waiting>;
type Scenario = 'incident' | 'feeders';

function table(number: number, game_type: string, stakes: string) {
  return { id: 'table-' + number, table_number: number, game_type, stakes, mode: 'cash', status: 'in_use', current_game_id: 'game-' + number, max_seats: 9, seats: [] as unknown[] };
}
function waiting(id: string, player_name: string, game_type: string, stakes: string, position: number, minutes: number) {
  return { id, player_name, game_type, stakes, position, status: 'waiting', signup_method: 'walk_in', created_at: ago(minutes), live_wait_minutes: 5, called_table_number: null as number | null };
}
const seated = (id: string, seat_number: number, player_name: string, minutes: number) => ({ id, seat_number, player_name, player_id: null, status: 'occupied', seated_at: ago(minutes) });

// The room's game list: the code a table is stored under, and the name the room gave the game.
const catalog = [['NLH12', "NL Hold'em 1/2", '1/2'], ['NLH25', "NL Hold'em 2/5", '2/5'], ['PLO125', 'PLO 1/2/5', '1/2'], ['PLO2510', 'PLO 2/5/10', '2/5']]
  .map(([short_code, name, stakes]) => ({ short_code, name, stakes, is_active: true }));

// Six players across two feeder tables. Time seated, longest first, alternates between the tables.
const feederOrder = ['Marcus Bell', 'Priya Shah', 'Nora Quinn', 'Diego Luna', 'Owen Hart', 'Tessa Reed'];
function feederGroup() {
  const main = { id: 'game-4', table_number: 4, game_type: 'plo2510', stakes: '2/5', open_seats: [3], max_seats: 9, player_count: 8, seats: [] };
  const feeder = (number: number, seats: ReturnType<typeof seated>[]) => ({ id: 'game-' + number, table_number: number, game_type: 'plo2510', stakes: '2/5',
    is_must_move: true, parent_game_id: 'game-4', move_target_game_id: 'game-4', open_seats: [], seats });
  const six = feeder(6, [seated('s61', 2, 'Marcus Bell', 95), seated('s62', 5, 'Nora Quinn', 61), seated('s63', 7, 'Owen Hart', 22)]);
  const seven = feeder(7, [seated('s71', 1, 'Priya Shah', 78), seated('s72', 4, 'Diego Luna', 44), seated('s73', 8, 'Tessa Reed', 9)]);
  return [{ game_type: 'plo2510', stakes: '2/5', main, chain: [main, six, seven] }];
}

/**
 * The desk of the incident, served locally. `incident`: T1 to T4 each run one catalog game and two hand-typed
 * interest lists hold three players each. `feeders`: the 2/5/10 game also runs on T6 and T7 with no main game yet.
 * The merge, main game and close answers follow the shapes of pages/api/waitlist/{merge,main,close}-game.js.
 */
async function desk(page: Page, context: BrowserContext, baseURL: string | undefined, scenario: Scenario = 'incident') {
  const origin = new URL(baseURL || '').origin;
  if (!/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(origin)) throw new Error('Waitlist fixtures require a local server.');
  let tables: Table[] = [table(1, 'nlh12', '1/2'), table(2, 'nlh25', '2/5'), table(3, 'plo125', '1/2'), table(4, 'plo2510', '2/5')];
  let entries: Entry[] = [
    waiting('a1', 'Gianna Snyder', 'plo', '1/2/5', 1, 40), waiting('a2', 'Liam Ortega', 'plo', '1/2/5', 2, 39), waiting('a3', 'Evelyn Ward', 'plo', '1/2/5', 3, 38),
    waiting('b1', 'Sebastian Diaz', 'pl', '2/5/10', 1, 37), waiting('b2', 'Camila James', 'pl', '2/5/10', 2, 36), waiting('b3', 'Penelope Brooks', 'pl', '2/5/10', 3, 35),
  ];
  let groups: ReturnType<typeof feederGroup> = [];
  if (scenario === 'feeders') {
    tables = [...tables, table(6, 'plo2510', '2/5'), table(7, 'plo2510', '2/5')];
    entries = entries.map(row => (row.game_type === 'pl' ? { ...row, game_type: 'plo2510', stakes: '2/5' } : row));
  }
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const errors: string[] = [];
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
        if (path === '/waitlist/venue/' + venueId) data = { venue_id: venueId, waitlists: [], mobile_waitlist_mode: 'join', mobile_waitlist_reason: 'open',
          mobile_games: [...tables.map(row => ({ game_type: row.game_type, stakes: row.stakes, kind: 'running' })),
            { game_type: 'plo', stakes: '1/2/5', kind: 'interest' }, { game_type: 'pl', stakes: '2/5/10', kind: 'interest' }] };
        if (path === '/tables') data = { tables };
        if (path === '/games/must-move-status') data = { must_move_groups: groups };
        if (path === '/waitlist/table-changes') data = { requests: [] };
        if (path === '/settings') data = { venue_profile: { id: venueId, name: 'Fixture Poker Room', public_waitlist_available: true }, show_player_names_on_display: false, desk_customization: { gameTypes: [] } };
        if (path === '/waitlist') data = entries;
        if (path === '/social/pages') data = [];
        if (path === '/game-types') data = catalog;
      } else {
        const body = req.postDataJSON();
        writes.push({ path, body });
        if (path === '/waitlist/close-game') {
          return route.fulfill({ status: 409, headers, json: { success: false, error: { code: 'GAME_IN_PLAY', message: 'End The Running Game On The Dealer Tablet Before Closing This Waitlist.' } } });
        }
        if (path === '/waitlist/merge-game') {
          // The database keeps the name of the game in play, whichever side of the request it was on.
          const named = (row: Entry, type: unknown, stakes: unknown) => row.game_type.toUpperCase() === type && row.stakes === stakes;
          entries = entries.map(row => (named(row, body.from_game_type, body.from_stakes) || named(row, body.into_game_type, body.into_stakes)
            ? { ...row, game_type: 'plo2510', stakes: '2/5' } : row));
          data = { game_types: [], label: 'PLO2510 2/5', merged_label: 'PL 2/5/10', moved_waiting: 3, main_table: null, feeder_tables: [] };
        } else if (path === '/waitlist/main-game') {
          groups = body.main_table === 4 ? feederGroup() : [];
          data = { main_table: body.main_table, feeder_tables: body.main_table === 4 ? [6, 7] : [] };
        } else if (path === '/waitlist/open-game') {
          data = { game_types: [], already_open: false };
        } else return route.fulfill({ status: 405, headers, json: { success: false } });
      }
      return route.fulfill({ headers, json: { success: true, ok: true, data } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: url.pathname.endsWith('/poker_venues') ? { timezone: 'America/Chicago' } : [] });
    if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({ headers, json: { user: null, session: null } });
    if (url.origin !== origin) return route.fulfill({ status: 204, headers, body: '' });
    return route.continue();
  });
  return { writes, errors };
}

const game = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const lastWrite = (state: { writes: { path: string; body: Record<string, unknown> }[] }, path: string) => state.writes.filter(write => write.path === path).at(-1)?.body;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// A phone shows one game at a time, chosen in the Game list; wider screens show every column.
async function openDesk(page: Page, theme?: 'light') {
  await page.goto('/commander/waitlist/desk' + (theme ? '?theme=' + theme : ''));
  await expect(page.locator('.wl-game:visible').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('section.wl-game[aria-label="PLO 2/5/10"]')).toBeAttached({ timeout: 30_000 });
  if (theme) await expect(page.locator('html')).toHaveAttribute('data-sd-theme', theme);
}

// Close on the running game: Yes, a PIN, and the server's refusal. The dialog then offers the merge.
async function closeRunningGame(page: Page) {
  await page.getByRole('button', { name: 'Close PLO 2/5/10', exact: true }).click();
  const closing = page.getByRole('dialog', { name: 'Close Game' });
  await closing.getByRole('button', { name: 'Yes', exact: true }).click();
  await closing.locator('input[type="password"]').fill(PIN);
  await closing.getByRole('button', { name: 'Close Game', exact: true }).click();
  await expect(closing.getByRole('button', { name: 'Merge With Another Game', exact: true })).toBeVisible();
  return closing;
}

async function openMerge(page: Page) {
  const closing = await closeRunningGame(page);
  await closing.getByRole('button', { name: 'Merge With Another Game', exact: true }).click();
  const merge = page.getByRole('dialog', { name: 'Merge Game' });
  await expect(merge).toBeVisible();
  return merge;
}

async function openMainGame(page: Page) {
  await game(page, 'PLO 2/5/10').getByRole('button', { name: 'Set Main Game', exact: true }).click();
  const main = page.getByRole('dialog', { name: 'Main Game' });
  await expect(main).toBeVisible();
  return main;
}

test('closing a running game is refused by the server and the dialog offers the merge', async ({ page, context, baseURL }) => {
  const state = await desk(page, context, baseURL);
  await openDesk(page);
  // The incident as the host saw it: the game on T4 with nobody waiting, and its three players on a second column.
  await expect(game(page, 'PLO 2/5/10')).toContainText('0 Waiting');
  await expect(game(page, 'PL 2/5/10')).toContainText('3 Waiting');
  const closing = await closeRunningGame(page);
  expect(lastWrite(state, '/waitlist/close-game')).toMatchObject({ venue_id: venueId, game_type: 'PLO2510', stakes: '2/5', staff_pin: PIN });
  await expect(closing).toContainText('This Game Is Running. The Dealer Must End It At The Table Tablet Before It Can Leave The Board.');
  await expect(closing).toContainText('If Another List On The Board Is This Same Game, Merge Them Into One List Instead.');
  await expect(closing.locator('input[type="password"]')).toHaveCount(0);
  await expect(game(page, 'PLO 2/5/10')).toBeVisible();
  expect(state.errors).toEqual([]);
});

test('Merge Game joins the hand-typed list to the running game in join order with one signed request', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await desk(page, context, baseURL);
  await openDesk(page);
  const merge = await openMerge(page);
  const submit = merge.getByRole('button', { name: 'Merge Games', exact: true });
  await expect(submit).toBeDisabled();
  await expect(merge.locator('.wl-merge-result')).toHaveCount(0);
  // Every other column is offered under the name on its card; the running game itself is not.
  await expect(merge.locator('.wl-merge-choice strong')).toHaveText(["NL Hold'em 1/2", "NL Hold'em 2/5", 'PLO 1/2/5 (PLO125)', 'PLO 1/2/5 (PLO)', 'PL 2/5/10']);
  const other = merge.locator('.wl-merge-choice', { hasText: 'PL 2/5/10' });
  await expect(other).toContainText('Interest List · 3 Waiting');
  await other.click();
  await expect(other).toHaveAttribute('aria-pressed', 'true');
  // The preview names the game that survives and the combined line.
  const preview = merge.locator('.wl-merge-result');
  await expect(preview.locator('strong')).toHaveText('PLO 2/5/10');
  await expect(preview).toContainText('T4 · 3 Waiting');
  await expect(preview).toContainText('PL 2/5/10 Leaves The Board. Players Keep Their Place By The Time They Joined.');
  await expect(submit).toBeDisabled();
  await merge.locator('.wl-merge-pin input').fill(PIN);
  await submit.click();
  await expect(merge).toHaveCount(0);
  const sent = lastWrite(state, '/waitlist/merge-game');
  expect(sent).toEqual({ venue_id: venueId, from_game_type: 'PLO2510', from_stakes: '2/5', into_game_type: 'PL', into_stakes: '2/5/10',
    main_table: null, staff_pin: PIN, request_id: expect.stringMatching(REQUEST_ID) });
  expect(state.writes.filter(write => write.path === '/waitlist/merge-game')).toHaveLength(1);
  // One column is left for the game, holding the three players in the order they joined.
  await expect(page.getByText('Merged Into PLO2510 2/5')).toBeVisible();
  await expect(game(page, 'PL 2/5/10')).toHaveCount(0);
  const merged = game(page, 'PLO 2/5/10');
  await expect(merged).toContainText('3 Waiting');
  await expect(merged.locator('[id^="wl-entry-"]')).toHaveCount(3);
  for (const [index, name] of ['Sebastian Diaz', 'Camila James', 'Penelope Brooks'].entries()) {
    await expect(merged.locator('[id^="wl-entry-"]').nth(index)).toContainText(name);
  }
  expect(state.errors).toEqual([]);
});

test('Edit Game locks the name of a game in play and still renames an interest list', async ({ page, context, baseURL }) => {
  await desk(page, context, baseURL);
  await openDesk(page);
  await page.getByRole('button', { name: 'Edit PLO 2/5/10', exact: true }).click();
  const heading = page.getByRole('heading', { name: 'Edit Game', exact: true });
  await expect(heading).toBeVisible();
  const type = page.getByPlaceholder('NLH, PLO, Etc.');
  const stakes = page.getByPlaceholder('$1/$3, $2/$5, Etc.');
  await expect(type).toHaveValue('PLO2510');
  await expect(stakes).toHaveValue('2/5');
  await expect(type).toHaveJSProperty('readOnly', true);
  await expect(stakes).toHaveJSProperty('readOnly', true);
  await type.pressSequentially('X');
  await expect(type).toHaveValue('PLO2510');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expect(page.getByText('This Game Is Running, So Its Name Is Locked. To Join It With Another List, Use Merge Game.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Merge Game', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close Edit Game Modal' }).click();
  await expect(heading).toHaveCount(0);

  await page.getByRole('button', { name: 'Edit PL 2/5/10', exact: true }).click();
  await expect(type).toHaveValue('PL');
  await expect(type).toHaveJSProperty('readOnly', false);
  await expect(stakes).toHaveJSProperty('readOnly', false);
  await type.fill('PLO');
  await stakes.fill('2/5/10');
  await expect(type).toHaveValue('PLO');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await expect(page.getByText('This Game Is Running, So Its Name Is Locked.')).toHaveCount(0);
});

test('Main Game on a three-table game names the feeders and builds one Feeder List by time seated', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await desk(page, context, baseURL, 'feeders');
  await openDesk(page);
  const card = game(page, 'PLO 2/5/10');
  await expect(card).not.toContainText(/T\d\s+(?:Main|Feeder)/);
  await expect(card.getByText('Feeder List')).toHaveCount(0);
  const main = await openMainGame(page);
  const save = main.getByRole('button', { name: 'Save Main Game', exact: true });
  await expect(main.locator('.wl-merge-table b')).toHaveText(['T4', 'T6', 'T7', 'None']);
  await expect(save).toBeDisabled();
  await main.locator('.wl-merge-table', { hasText: 'T4' }).click();
  await expect(main.locator('.wl-merge-table small')).toHaveText(['Main', 'Feeder', 'Feeder', 'No Feeders']);
  await main.locator('.wl-merge-pin input').fill(PIN);
  await save.click();
  await expect(main).toHaveCount(0);
  expect(lastWrite(state, '/waitlist/main-game')).toEqual({ venue_id: venueId, game_type: 'PLO2510', stakes: '2/5', main_table: 4,
    staff_pin: PIN, request_id: expect.stringMatching(REQUEST_ID) });
  await expect(page.getByText('T4 Is The Main Game')).toBeVisible();
  await expect(card).toContainText(/T4\s+Main/);
  await expect(card).toContainText(/T6\s+Feeder/);
  await expect(card).toContainText(/T7\s+Feeder/);
  await expect(card.getByRole('button', { name: 'Set Main Game' })).toHaveCount(0);
  // One list for both feeder tables: longest seated first, whichever table they sit at.
  const list = card.locator('[data-feeder-list="4"]');
  await expect(list).toContainText('Feeder List');
  await expect(list).toContainText('By Time Seated');
  const order = await list.evaluate((node, names) => names.map(name => ({ name, at: (node.textContent || '').indexOf(name) })), feederOrder);
  expect(order.every(row => row.at >= 0), JSON.stringify(order)).toBe(true);
  expect(order.map(row => row.at)).toEqual([...order.map(row => row.at)].sort((a, b) => a - b));
  await expect(list).toContainText('T6 Seat 2');
  await expect(list).toContainText('T7 Seat 1');
  const move = list.getByRole('button', { name: /^Move /i });
  await expect(move).toHaveCount(1);
  await expect(move).toContainText(/Move Marcus Bell\s.*T4/i);
  expect(state.errors).toEqual([]);
});

// ---- Phone: 390 x 844 ---------------------------------------------------------------------------------------

/**
 * A window on a phone: the page does not scroll sideways, the sheet is inside the screen, every key is at least
 * 44px tall and nothing in it is cut off (every key, field and line of text lies inside the sheet, and no key's
 * label is wider than the key).
 */
async function expectPhoneWindow(page: Page, sheet: Locator, label: string) {
  await expect(sheet, label).toBeVisible();
  const report = await sheet.evaluate(node => {
    const view = { width: document.documentElement.clientWidth, height: window.innerHeight };
    const box = node.getBoundingClientRect();
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const name = (el: Element) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.tagName).trim().slice(0, 40);
    // An element inside a scrolling list may sit below its fold; it is clipped only when it leaves the sheet sideways.
    const scrolls = (el: Element) => { for (let p = el.parentElement; p && p !== node.parentElement; p = p.parentElement) { if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return true; } return false; };
    const keys = [...node.querySelectorAll('button')].filter(shown);
    const parts = [...node.querySelectorAll('button, input, select, h2, h3, p, legend, label, strong')].filter(shown);
    return {
      sideways: document.documentElement.scrollWidth - view.width,
      sheet: { left: box.left, right: box.right, top: box.top, bottom: box.bottom, overflowX: node.scrollWidth - node.clientWidth },
      view,
      short: keys.filter(el => el.getBoundingClientRect().height < 43.5).map(el => name(el) + ' ' + Math.round(el.getBoundingClientRect().height) + 'px'),
      outside: parts.filter(el => { const r = el.getBoundingClientRect(); return r.left < box.left - 0.5 || r.right > box.right + 0.5 || (!scrolls(el) && (r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5)); }).map(name),
      cut: keys.filter(el => el.scrollWidth > el.clientWidth + 1).map(name),
      keys: keys.length,
    };
  });
  expect(report.sideways, label + ': page scrolls sideways').toBeLessThanOrEqual(0);
  expect(report.sheet.left, label + ': sheet left edge').toBeGreaterThanOrEqual(0);
  expect(report.sheet.right, label + ': sheet right edge').toBeLessThanOrEqual(report.view.width + 0.5);
  expect(report.sheet.top, label + ': sheet top edge').toBeGreaterThanOrEqual(0);
  expect(report.sheet.bottom, label + ': sheet bottom edge').toBeLessThanOrEqual(report.view.height + 0.5);
  expect(report.sheet.overflowX, label + ': sheet scrolls sideways').toBeLessThanOrEqual(0);
  expect(report.keys, label + ': keys found').toBeGreaterThan(0);
  expect(report.short, label + ': keys under 44px').toEqual([]);
  expect(report.outside, label + ': outside the sheet').toEqual([]);
  expect(report.cut, label + ': key labels cut off').toEqual([]);
}

// The Edit Game and Add Game windows draw their own sheet: the panel around their heading.
const sheetOf = (page: Page, heading: string) => page.getByRole('heading', { name: heading, exact: true }).locator('xpath=../..');

async function showGameOnPhone(page: Page, title: string) {
  await page.getByRole('combobox', { name: 'Game', exact: true }).selectOption({ label: title });
  await expect(game(page, title)).toBeVisible();
}

test('on a 390 x 844 phone the close, merge and edit windows fit with full-size keys', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await desk(page, context, baseURL);
  await openDesk(page);
  await showGameOnPhone(page, 'PLO 2/5/10');

  await page.getByRole('button', { name: 'Close PLO 2/5/10', exact: true }).click();
  const closing = page.getByRole('dialog', { name: 'Close Game' });
  await expectPhoneWindow(page, closing, 'Close Game, Are You Sure');
  await closing.getByRole('button', { name: 'Yes', exact: true }).click();
  await closing.locator('input[type="password"]').fill(PIN);
  await expectPhoneWindow(page, closing, 'Close Game, Staff PIN');
  await closing.getByRole('button', { name: 'Close Game', exact: true }).click();
  await expect(closing.getByRole('button', { name: 'Merge With Another Game', exact: true })).toBeVisible();
  await expectPhoneWindow(page, closing, 'Close Game, Running');

  await closing.getByRole('button', { name: 'Merge With Another Game', exact: true }).click();
  const merge = page.getByRole('dialog', { name: 'Merge Game' });
  await expectPhoneWindow(page, merge, 'Merge Game, Choosing');
  await merge.locator('.wl-merge-choice', { hasText: 'PL 2/5/10' }).click();
  await merge.locator('.wl-merge-pin input').fill(PIN);
  await expectPhoneWindow(page, merge, 'Merge Game, Ready');
  await merge.getByRole('button', { name: 'Merge Games', exact: true }).click();
  await expect(merge).toHaveCount(0);
  expect(lastWrite(state, '/waitlist/merge-game')).toMatchObject({ from_game_type: 'PLO2510', into_game_type: 'PL', main_table: null });
  await expect(game(page, 'PLO 2/5/10')).toContainText('3 Waiting');

  await page.getByRole('button', { name: 'Edit PLO 2/5/10', exact: true }).click();
  await expectPhoneWindow(page, sheetOf(page, 'Edit Game'), 'Edit Game, Running');
  await page.getByRole('button', { name: 'Close Edit Game Modal' }).click();
  await showGameOnPhone(page, 'PLO 1/2/5 (PLO)');
  await page.getByRole('button', { name: 'Edit PLO 1/2/5 (PLO)', exact: true }).click();
  await expectPhoneWindow(page, sheetOf(page, 'Edit Game'), 'Edit Game, Interest List');
  expect(state.errors).toEqual([]);
});

test('on a 390 x 844 phone the main game window and the feeder list fit with full-size keys', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await desk(page, context, baseURL, 'feeders');
  await openDesk(page);
  await showGameOnPhone(page, 'PLO 2/5/10');
  const main = await openMainGame(page);
  await expectPhoneWindow(page, main, 'Main Game, Choosing');
  await main.locator('.wl-merge-table', { hasText: 'T4' }).click();
  await main.locator('.wl-merge-pin input').fill(PIN);
  await expectPhoneWindow(page, main, 'Main Game, Ready');
  await main.getByRole('button', { name: 'Save Main Game', exact: true }).click();
  await expect(main).toHaveCount(0);
  expect(lastWrite(state, '/waitlist/main-game')).toMatchObject({ game_type: 'PLO2510', stakes: '2/5', main_table: 4 });
  const list = game(page, 'PLO 2/5/10').locator('[data-feeder-list="4"]');
  await list.scrollIntoViewIfNeeded();
  for (const name of feederOrder) await expect(list.getByText(name, { exact: true })).toBeVisible();
  const report = await list.evaluate(node => {
    const box = node.getBoundingClientRect();
    const move = node.querySelector('button')!.getBoundingClientRect();
    const rows = [...node.querySelectorAll('span')].map(el => el.getBoundingClientRect()).filter(r => r.width > 0);
    return { sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, left: box.left, right: box.right,
      width: document.documentElement.clientWidth, moveHeight: move.height, moveInside: move.left >= box.left && move.right <= box.right,
      outside: rows.filter(r => r.left < box.left - 0.5 || r.right > box.right + 0.5).length };
  });
  expect(report.sideways).toBeLessThanOrEqual(0);
  expect(report.left).toBeGreaterThanOrEqual(0);
  expect(report.right).toBeLessThanOrEqual(report.width + 0.5);
  expect(report.moveHeight, 'Move key height').toBeGreaterThanOrEqual(43.5);
  expect(report.moveInside).toBe(true);
  expect(report.outside).toBe(0);
  expect(state.errors).toEqual([]);
});

// ---- Light theme: measured contrast ---------------------------------------------------------------------------

// The words of an element against the field they are drawn on. The colour of the words is the computed one. The
// field is read from a screenshot of the element's box taken with its words hidden, so a gradient, a grain or a
// lit rim is measured as painted; the darkest-against-the-words 2% of pixels are set aside as edge lines and the
// next one is the field the words are judged against. `firstLine` keeps to the line of text of a label that also
// wraps a field.
async function wordsContrast(page: Page, locator: Locator, firstLine = false) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error('No layout box to measure');
  // The words as painted: their colour, thinned by its own alpha and by every opacity between them and the page.
  const ink = await locator.evaluate(node => {
    let opacity = 1;
    for (let el: Element | null = node; el; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity) || 1;
    return { color: getComputedStyle(node).color, opacity };
  });
  const [r, g, b, alpha = 1] = (ink.color.match(/[\d.]+/g) || []).map(Number);
  const hex = (values: number[]) => '#' + values.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  const hide = (node: HTMLElement | SVGElement, on: boolean) => new Promise<void>(done => {
    for (const name of ['color', '-webkit-text-fill-color', 'transition']) {
      if (on) node.style.setProperty(name, name === 'transition' ? 'none' : 'transparent', 'important'); else node.style.removeProperty(name);
    }
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  });
  // Two pixels in from the box, so the rim of a bordered note is not read as its field.
  const inset = Math.min(2, Math.floor(box.height / 4));
  const clip = { x: box.x + inset, y: box.y + inset, width: Math.max(1, box.width - inset * 2), height: Math.max(1, (firstLine ? Math.min(box.height, 18) : box.height) - inset * 2) };
  await locator.evaluate(hide, true);
  let png: PNG;
  try {
    png = PNG.sync.read(await page.screenshot({ clip }));
  } finally {
    await locator.evaluate(hide, false);
  }
  const pixels: { words: string; field: string; ratio: number }[] = [];
  for (let i = 0; i < png.data.length; i += 4) {
    const field = hex([png.data[i], png.data[i + 1], png.data[i + 2]]);
    const words = mixColor(field, hex([r, g, b]), alpha * ink.opacity);
    pixels.push({ words, field, ratio: contrastRatio(field, words) });
  }
  pixels.sort((x, y) => x.ratio - y.ratio);
  return pixels[Math.floor(pixels.length * 0.02)];
}

async function expectReadable(page: Page, locator: Locator, label: string, firstLine = false) {
  await expect(locator, label).toBeVisible();
  const measured = await wordsContrast(page, locator, firstLine);
  expect(measured.ratio, `${label}: ${measured.words} on ${measured.field}`).toBeGreaterThanOrEqual(4.5);
}

test('in the light theme the merge and main game windows keep 4.5:1 on their title, choices and notes', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await desk(page, context, baseURL, 'feeders');
  await openDesk(page, 'light');
  // The merge window: title, the line under it, each kind of choice text, the preview and its note, the PIN label.
  await page.getByRole('button', { name: 'Edit PLO 2/5/10', exact: true }).click();
  await page.getByRole('button', { name: 'Merge Game', exact: true }).click();
  const merge = page.getByRole('dialog', { name: 'Merge Game' });
  await expect(merge).toBeVisible();
  // The sheet itself is a light surface in this theme, not a dark one carried over.
  const sheet = await wordsContrast(page, merge.locator('.wl-merge-sub'));
  expect(contrastRatio(sheet.field, '#ffffff'), 'light sheet, measured ' + sheet.field).toBeLessThan(1.5);
  await expectReadable(page, merge.getByRole('heading', { name: 'Merge Game' }), 'Title');
  await expectReadable(page, merge.locator('.wl-merge-sub'), 'Line Under The Title');
  await expectReadable(page, merge.locator('.wl-merge-group legend').first(), 'Merge With Legend');
  const idle = merge.locator('.wl-merge-choice', { hasText: "NL Hold'em 1/2" });
  await expectReadable(page, idle.locator('strong'), 'Choice Name');
  await expectReadable(page, idle.locator('span'), 'Choice Detail');
  const chosen = merge.locator('.wl-merge-choice', { hasText: 'PLO 1/2/5 (PLO)' });
  await chosen.click();
  await page.mouse.move(2, 2);
  await expect(chosen).toHaveAttribute('aria-pressed', 'true');
  await expectReadable(page, chosen.locator('strong'), 'Chosen Choice Name');
  await expectReadable(page, chosen.locator('span'), 'Chosen Choice Detail');
  const preview = merge.locator('.wl-merge-result');
  await expectReadable(page, preview.locator('.wl-merge-label'), 'One List Label');
  await expectReadable(page, preview.locator('strong'), 'Surviving Game');
  await expectReadable(page, preview.locator('span:not(.wl-merge-label)'), 'Combined Line');
  await expectReadable(page, preview.locator('p'), 'Preview Note');
  // The merged game runs on three tables, so the main game step and its note are in this window too.
  await expectReadable(page, merge.locator('.wl-merge-group').nth(1).locator('.wl-merge-note'), 'Feeder Note');
  const tableKey = merge.locator('.wl-merge-table', { hasText: 'T6' });
  await expectReadable(page, tableKey.locator('b'), 'Table Key');
  await expectReadable(page, tableKey.locator('small'), 'Table Key Role');
  await merge.locator('.wl-merge-table', { hasText: 'T4' }).click();
  await page.mouse.move(2, 2);
  await expectReadable(page, merge.locator('.wl-merge-table', { hasText: 'T4' }).locator('b'), 'Chosen Table Key');
  await expectReadable(page, merge.locator('.wl-merge-pin'), 'Staff PIN Label', true);
  await merge.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(merge).toHaveCount(0);

  // The main game window on its own.
  const main = await openMainGame(page);
  await expectReadable(page, main.getByRole('heading', { name: 'Main Game' }), 'Main Game Title');
  await expectReadable(page, main.locator('.wl-merge-sub'), 'Main Game Line Under The Title');
  await expectReadable(page, main.locator('.wl-merge-note'), 'Main Game Note');
  expect(state.errors).toEqual([]);
});

test('in the light theme a refused merge shows its reason at 4.5:1', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await desk(page, context, baseURL);
  await page.route('**/waitlist/merge-game', route => route.fulfill({ status: 403, json: { success: false, error: 'Staff PIN Not Recognized' } }));
  await openDesk(page, 'light');
  const merge = await openMerge(page);
  await merge.locator('.wl-merge-choice', { hasText: 'PL 2/5/10' }).click();
  await merge.locator('.wl-merge-pin input').fill(PIN);
  await merge.getByRole('button', { name: 'Merge Games', exact: true }).click();
  const refusal = merge.getByRole('alert');
  await expect(refusal).toHaveText('Staff PIN Not Recognized');
  await expectReadable(page, refusal, 'Refusal');
  // Nothing moved: both columns are still on the board behind the window.
  await merge.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(game(page, 'PL 2/5/10')).toContainText('3 Waiting');
});

test('the dark merge window keeps its approved colours', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await desk(page, context, baseURL);
  await openDesk(page);
  const merge = await openMerge(page);
  const chosen = merge.locator('.wl-merge-choice', { hasText: 'PL 2/5/10' });
  await expect(merge.getByRole('heading', { name: 'Merge Game' })).toHaveCSS('color', 'rgb(242, 247, 255)');
  await expect(chosen.locator('strong')).toHaveCSS('color', 'rgb(242, 247, 255)');
  await chosen.click();
  await expect(chosen).toHaveCSS('background-image', /linear-gradient/);
  await expect(chosen).toHaveCSS('border-top-color', 'rgb(143, 192, 255)');
  await expect(chosen.locator('span')).toHaveCSS('color', 'rgb(230, 241, 255)');
  const preview = merge.locator('.wl-merge-result');
  await expect(preview).toHaveCSS('background-color', 'rgb(4, 13, 24)');
  await expect(preview).toHaveCSS('border-top-color', 'rgb(47, 73, 98)');
  await expect(preview.locator('strong')).toHaveCSS('color', 'rgb(242, 247, 255)');
  await expect(preview.locator('span:not(.wl-merge-label)')).toHaveCSS('color', 'rgb(215, 230, 243)');
});

// ---- Add Game: the room's games first -------------------------------------------------------------------------

// The desk passes its game list and columns to the Add Game window once the lead wires the two props
// (venueGameTypes, boardColumns). Until then the window is the free-typed form and this flow is not reachable.
const deskSource = resolve(__dirname, '../../pages/commander/waitlist/desk.js');
const deskOffersRoomGames = existsSync(deskSource) && /boardColumns=\{/.test(readFileSync(deskSource, 'utf8'));

test('Add Game offers the room games first and names a hand-typed game that is already on the board', async ({ page, context, baseURL }) => {
  test.skip(!deskOffersRoomGames, 'The desk does not pass venueGameTypes and boardColumns to Add Game yet (see HANDOFF-e2e.md).');
  const state = await desk(page, context, baseURL);
  await openDesk(page);
  await page.getByRole('button', { name: 'Add Game', exact: true }).click();
  const sheet = sheetOf(page, 'Add Game / Interest List');
  const add = sheet.getByRole('button', { name: 'Add Game', exact: true });
  await expect(sheet.locator('.wl-addgame-choice strong')).toHaveText(["NL Hold'em 1/2", "NL Hold'em 2/5", 'PLO 1/2/5', 'PLO 2/5/10', 'Other Game']);
  await expect(sheet.locator('.wl-addgame-choice', { hasText: 'PLO 2/5/10' })).toContainText('Running At T4');
  await expect(sheet.getByPlaceholder('NLH, PLO, Etc.')).toHaveCount(0);

  // The hand-typed spelling of the incident is recognised and can be swapped for the game on T4.
  await sheet.locator('.wl-addgame-choice', { hasText: 'Other Game' }).click();
  await sheet.getByPlaceholder('NLH, PLO, Etc.').fill('pl');
  await sheet.getByPlaceholder('$1/$3, $2/$5, Etc.').fill('2/5/10');
  const same = sheet.getByRole('status');
  await expect(same).toContainText('This Looks Like PLO 2/5/10, Already On The Board At T4. Adding This Makes A Second List For The Same Game.');
  await same.getByRole('button', { name: 'Use PLO 2/5/10', exact: true }).click();
  await expect(sheet.locator('.wl-addgame-choice', { hasText: 'PLO 2/5/10' })).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet.getByPlaceholder('NLH, PLO, Etc.')).toHaveCount(0);

  // A different game is typed without a warning; a room game is sent by its code and catalog stakes.
  await sheet.locator('.wl-addgame-choice', { hasText: 'Other Game' }).click();
  await sheet.getByPlaceholder('NLH, PLO, Etc.').fill('nlh');
  await sheet.getByPlaceholder('$1/$3, $2/$5, Etc.').fill('5/10');
  await expect(sheet.getByRole('status')).toHaveCount(0);
  await sheet.locator('.wl-addgame-choice', { hasText: "NL Hold'em 2/5" }).click();
  await expect(add).toBeDisabled();
  await sheet.locator('input[type="password"]').fill(PIN);
  await add.click();
  await expect(sheet).toHaveCount(0);
  expect(lastWrite(state, '/waitlist/open-game')).toMatchObject({ venue_id: venueId, game_type: 'NLH25', stakes: '2/5', table_number: null, staff_pin: PIN });
  expect(state.errors).toEqual([]);
});

test('on a 390 x 844 phone the Add Game window fits with full-size keys', async ({ page, context, baseURL }) => {
  test.skip(!deskOffersRoomGames, 'The desk does not pass venueGameTypes and boardColumns to Add Game yet (see HANDOFF-e2e.md).');
  await page.setViewportSize({ width: 390, height: 844 });
  await desk(page, context, baseURL);
  await openDesk(page);
  await page.getByRole('button', { name: 'Add Game', exact: true }).click();
  const sheet = sheetOf(page, 'Add Game / Interest List');
  await expectPhoneWindow(page, sheet, 'Add Game, Room Games');
  await sheet.locator('.wl-addgame-choice', { hasText: 'Other Game' }).click();
  await sheet.getByPlaceholder('NLH, PLO, Etc.').fill('pl');
  await sheet.getByPlaceholder('$1/$3, $2/$5, Etc.').fill('2/5/10');
  await expect(sheet.getByRole('status')).toBeVisible();
  await expectPhoneWindow(page, sheet, 'Add Game, Same Game Warning');
});

test('in the light theme the Add Game window keeps 4.5:1 on its room games, chosen game and warning', async ({ page, context, baseURL }) => {
  test.skip(!deskOffersRoomGames, 'The desk does not pass venueGameTypes and boardColumns to Add Game yet (see HANDOFF-e2e.md).');
  await page.setViewportSize({ width: 1280, height: 900 });
  await desk(page, context, baseURL);
  await openDesk(page, 'light');
  await page.getByRole('button', { name: 'Add Game', exact: true }).click();
  const sheet = sheetOf(page, 'Add Game / Interest List');
  await expectReadable(page, sheet.locator('.wl-addgame-group legend'), 'Room Games Legend');
  const idle = sheet.locator('.wl-addgame-choice', { hasText: "NL Hold'em 1/2" });
  await expectReadable(page, idle.locator('strong'), 'Room Game Name');
  await expectReadable(page, idle.locator('span'), 'Room Game Detail');
  const chosen = sheet.locator('.wl-addgame-choice', { hasText: "NL Hold'em 2/5" });
  await chosen.click();
  await page.mouse.move(2, 2);
  await expect(chosen).toHaveAttribute('aria-pressed', 'true');
  await expectReadable(page, chosen.locator('strong'), 'Chosen Room Game Name');
  await expectReadable(page, chosen.locator('span'), 'Chosen Room Game Detail');
  await sheet.locator('.wl-addgame-choice', { hasText: 'Other Game' }).click();
  await sheet.getByPlaceholder('NLH, PLO, Etc.').fill('pl');
  await sheet.getByPlaceholder('$1/$3, $2/$5, Etc.').fill('2/5/10');
  await expectReadable(page, sheet.locator('.wl-addgame-same p'), 'Same Game Warning');
});
