// Waitlist desk: one game under two names (2026-12-22, Club JAQK).
// T4 ran "PLO2510 2/5" while its three waiting players sat on a hand-typed "PL 2/5/10" column. The running
// column could not be closed and nothing could bring the two together. This drives the repair in a real
// browser against the desk with every /api route answered locally: Close offers the merge, Merge Game makes
// one list in join order, Edit Game no longer renames a game in play, Main Game names the feeders and the
// Feeder List follows time seated. The same windows are measured on a phone and in the light theme.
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
type Scenario = 'incident' | 'feeders' | 'tableview';

function table(number: number, game_type: string, stakes: string) {
  return { id: 'table-' + number, table_number: number, game_type, stakes, mode: 'cash', status: 'in_use', current_game_id: 'game-' + number, max_seats: 9, seats: [] as unknown[] };
}
function waiting(id: string, player_name: string, game_type: string, stakes: string, position: number, minutes: number) {
  return { id, player_name, game_type, stakes, position, status: 'waiting', signup_method: 'walk_in', created_at: ago(minutes), live_wait_minutes: 5, called_table_number: null as number | null };
}
const seated = (id: string, seat_number: number, player_name: string, minutes: number) => ({ id, seat_number, player_name, player_id: null, status: 'occupied', seated_at: ago(minutes) });

// The room's game list: the code a table is stored under, and the name the room gave the game.
const catalog = [['NLH12', "NL Hold'em 1/2", '1/2'], ['NLH25', "NL Hold'em 2/5", '2/5'], ['PLO125', 'PLO 1/2/5', '1/2'], ['PLO2510', 'PLO 2/5/10', '2/5'], ['BIGO24', 'Big O 2/4', '2/4']]
  .map(([short_code, name, stakes]) => ({ short_code, name, stakes, is_active: true }));

type Seat = ReturnType<typeof seated> & { movable?: boolean };
type LiveGame = { id: string; table_number: number; game_type: string; stakes: string; open_seats: number[]; max_seats?: number; player_count?: number;
  seats: Seat[]; all_seats: Seat[]; dealer: { name: string; since: string } | null; is_must_move?: boolean; parent_game_id?: string; move_target_game_id?: string };

// One running game as GET /games/must-move-status reports it: who sits where, the open seats and who deals.
function liveGame(number: number, game_type: string, stakes: string, names: string[], open: number[], dealer: LiveGame['dealer']): LiveGame {
  const taken = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(seat => !open.includes(seat));
  const all_seats = names.map((name, index) => ({ ...seated(`g${number}s${index}`, taken[index], name, 180 - index * 7), movable: true }));
  return { id: 'game-' + number, table_number: number, game_type, stakes, open_seats: open, max_seats: 9, player_count: names.length, seats: [], all_seats, dealer };
}
const mainNames = ['Harper Cole', 'Elias Moore', 'Ruby Kent', 'Jonah Price', 'Mila Stone', 'Caleb Ross', 'Ivy Lane', 'Theo Grant'];

// Six players across two feeder tables. Time seated, longest first, alternates between the tables.
const feederOrder = ['Marcus Bell', 'Priya Shah', 'Nora Quinn', 'Diego Luna', 'Owen Hart', 'Tessa Reed'];
/** T4 is the main game with seat 3 open; T6 and T7 feed it. T6 also holds a player who is away. T7 has no dealer. */
function feederGroup() {
  const main: LiveGame = liveGame(4, 'plo2510', '2/5', mainNames, [3], { name: 'ana ruiz', since: ago(24) });
  const feeder = (number: number, seats: Seat[], open: number[], dealer: LiveGame['dealer'], extra: Seat[] = []): LiveGame => ({
    id: 'game-' + number, table_number: number, game_type: 'plo2510', stakes: '2/5', is_must_move: true, parent_game_id: 'game-4', move_target_game_id: 'game-4',
    open_seats: open, seats, all_seats: [...seats.map(seat => ({ ...seat, movable: true })), ...extra], dealer });
  const six = feeder(6, [seated('s61', 2, 'Marcus Bell', 95), seated('s62', 5, 'Nora Quinn', 61), seated('s63', 7, 'Owen Hart', 22)], [1, 3, 4, 6, 8],
    { name: 'marco diaz', since: ago(11) }, [{ ...seated('s64', 9, 'Wes Doyle', 30), status: 'away', movable: false }]);
  const seven = feeder(7, [seated('s71', 1, 'Priya Shah', 78), seated('s72', 4, 'Diego Luna', 44), seated('s73', 8, 'Tessa Reed', 9)], [2, 3, 5, 6, 7, 9], null);
  return [{ game_type: 'plo2510', stakes: '2/5', main, chain: [main, six, seven] }];
}

const MERGE_ID = '5f0c2f0e-6a1d-4c57-9d0b-2b6f1f1c9a11';
type Options = { splits?: { from: { label: string }; into: { label: string } }[]; deskCustomization?: Record<string, unknown> };

/**
 * The desk of the incident, served locally.
 *  incident: T1 to T4 each run one catalog game and two hand-typed interest lists hold three players each.
 *  feeders: the 2/5/10 game also runs on T6 and T7 with no main game yet.
 *  tableview: the same three tables with T4 already the main game and T6, T7 its feeders.
 * Answers follow the shapes of pages/api/waitlist/*.js and pages/api/games/must-move-status.js.
 */
async function desk(page: Page, context: BrowserContext, baseURL: string | undefined, scenario: Scenario = 'incident', options: Options = {}) {
  const origin = new URL(baseURL || '').origin;
  if (!/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(origin)) throw new Error('Waitlist fixtures require a local server.');
  let tables: Table[] = [table(1, 'nlh12', '1/2'), table(2, 'nlh25', '2/5'), table(3, 'plo125', '1/2'), table(4, 'plo2510', '2/5')];
  let entries: Entry[] = [
    waiting('a1', 'Gianna Snyder', 'plo', '1/2/5', 1, 40), waiting('a2', 'Liam Ortega', 'plo', '1/2/5', 2, 39), waiting('a3', 'Evelyn Ward', 'plo', '1/2/5', 3, 38),
    waiting('b1', 'Sebastian Diaz', 'pl', '2/5/10', 1, 37), waiting('b2', 'Camila James', 'pl', '2/5/10', 2, 36), waiting('b3', 'Penelope Brooks', 'pl', '2/5/10', 3, 35),
  ];
  // T1 is full; the others have a seat or two open.
  let singles: LiveGame[] = [
    liveGame(1, 'nlh12', '1/2', ['Ada Voss', 'Ben Hale', 'Cora Finn', 'Dex Marsh', 'Eve Lund', 'Finn Oake', 'Gus Bray', 'Hal Stern', 'Ina Roth'], [], { name: 'lena park', since: ago(8) }),
    liveGame(2, 'nlh25', '2/5', ['Jude Kerr', 'Kit Mora', 'Lou Vance'], [4, 5, 6, 7, 8, 9], null),
    liveGame(3, 'plo125', '1/2', ['Moe Banks', 'Nia Cross'], [3, 4, 5, 6, 7, 8, 9], null),
    liveGame(4, 'plo2510', '2/5', mainNames, [3], { name: 'ana ruiz', since: ago(24) }),
  ];
  let groups: ReturnType<typeof feederGroup> = [];
  if (scenario !== 'incident') {
    tables = [...tables, table(6, 'plo2510', '2/5'), table(7, 'plo2510', '2/5')];
    entries = entries.map(row => (row.game_type === 'pl' ? { ...row, game_type: 'plo2510', stakes: '2/5' } : row));
    const [group] = feederGroup();
    // Before a main game is named the three tables are three unlinked games.
    singles = [...singles, ...group.chain.slice(1).map(row => ({ ...row, is_must_move: false, parent_game_id: undefined, move_target_game_id: undefined }))];
  }
  if (scenario === 'tableview') { groups = feederGroup(); singles = singles.filter(row => row.game_type !== 'plo2510'); }
  let beforeMerge: Entry[] | null = null;
  const writes: { path: string; method: string; body: Record<string, unknown> }[] = [];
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
        if (path === '/games/must-move-status') data = { must_move_groups: groups, single_games: singles };
        if (path === '/waitlist/table-changes') data = { requests: [] };
        if (path === '/waitlist/split-lists') data = { venue_id: venueId, splits: options.splits || [] };
        if (path === '/settings') data = { venue_profile: { id: venueId, name: 'Fixture Poker Room', public_waitlist_available: true }, show_player_names_on_display: false,
          desk_customization: { gameTypes: [], ...(options.deskCustomization || {}) } };
        if (path === '/waitlist') data = entries;
        if (path === '/social/pages') data = [];
        if (path === '/game-types') data = catalog;
      } else {
        const body = req.postDataJSON();
        writes.push({ path, method: req.method(), body });
        if (path === '/waitlist/close-game') {
          return route.fulfill({ status: 409, headers, json: { success: false, error: { code: 'GAME_IN_PLAY', message: 'End The Running Game On The Dealer Tablet Before Closing This Waitlist.' } } });
        }
        if (path === '/waitlist/merge-game') {
          // The database keeps the name of the game in play, whichever side of the request it was on.
          const named = (row: Entry, type: unknown, stakes: unknown) => row.game_type.toUpperCase() === type && row.stakes === stakes;
          const gone = [body.from_game_type, body.into_game_type].find(type => type !== 'PLO2510');
          const goneStakes = body.from_game_type === gone ? body.from_stakes : body.into_stakes;
          beforeMerge = entries;
          entries = entries.map(row => (named(row, body.from_game_type, body.from_stakes) || named(row, body.into_game_type, body.into_stakes)
            ? { ...row, game_type: 'plo2510', stakes: '2/5' } : row));
          data = { game_types: [], label: 'PLO2510 2/5', merged_label: `${gone} ${goneStakes}`, moved_waiting: 3, main_table: null, feeder_tables: [],
            request_id: MERGE_ID, undo_until: new Date(Date.now() + 10 * 60000).toISOString() };
        } else if (path === '/waitlist/undo-merge') {
          if (beforeMerge) entries = beforeMerge;
          data = { game_types: [], undone: true };
        } else if (path === '/waitlist/main-game') {
          groups = body.main_table === 4 ? feederGroup() : [];
          if (body.main_table === 4) singles = singles.filter(row => row.game_type !== 'plo2510');
          data = { main_table: body.main_table, feeder_tables: body.main_table === 4 ? [6, 7] : [] };
        } else if (path === '/waitlist/move-seat') {
          data = { from_table: 7, from_seat: body.source_seat_number, to_table: 4, to_seat: body.target_seat_number };
        } else if (path === '/waitlist/rename-game') {
          data = { game_types: [], label: `${body.new_game_type} ${body.new_stakes}` };
        } else if (path === '/waitlist/split-table') {
          data = { game_types: [], table_number: body.table_number, label: `${body.new_game_type} ${body.new_stakes}` };
        } else if (/^\/games\/[^/]+\/break$/.test(path)) {
          const at = (minutes: number) => ago(minutes);
          data = body.dry_run ? { preview: 'reviewed-plan-1',
            moves: [{ player_name: 'Marcus Bell', from_seat: 2, to_table: 4, to_seat: 3, seated_at: at(95) }],
            waitlist: [{ player_name: 'Nora Quinn', from_seat: 5, seated_at: at(61) }, { player_name: 'Owen Hart', from_seat: 7, seated_at: at(22) }] }
            : { moved: 1, listed: 2 };
        } else if (path === '/waitlist/open-game') {
          data = { game_types: [], already_open: false };
        } else if (path === '/settings') {
          data = { desk_customization: (body as { desk_customization?: unknown }).desk_customization || {} };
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
const lastWrite = (state: { writes: { path: string; method: string; body: Record<string, unknown> }[] }, path: string) => state.writes.filter(write => write.path === path).at(-1)?.body;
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

// Tapping the title of a game that has a table opens its table view.
async function openTableView(page: Page, title = 'PLO 2/5/10') {
  await page.getByRole('button', { name: 'Edit ' + title, exact: true }).click();
  const view = page.getByRole('dialog', { name: title, exact: true });
  await expect(view).toBeVisible();
  return view;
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
  await expect(page.getByText('Merged Into PLO 2/5/10', { exact: true })).toBeVisible();
  await expect(game(page, 'PL 2/5/10')).toHaveCount(0);
  const merged = game(page, 'PLO 2/5/10');
  await expect(merged).toContainText('3 Waiting');
  await expect(merged.locator('[id^="wl-entry-"]')).toHaveCount(3);
  for (const [index, name] of ['Sebastian Diaz', 'Camila James', 'Penelope Brooks'].entries()) {
    await expect(merged.locator('[id^="wl-entry-"]').nth(index)).toContainText(name);
  }
  expect(state.errors).toEqual([]);
});

const editType = (page: Page) => page.getByPlaceholder('NLH, PLO, Etc.');
const editStakes = (page: Page) => page.getByPlaceholder('$1/$3, $2/$5, Etc.');
const editSheet = (page: Page) => sheetOf(page, 'Edit Game');

test('Edit Game renames an interest list everywhere with one signed request', async ({ page, context, baseURL }) => {
  const state = await desk(page, context, baseURL);
  await openDesk(page);
  // A list with no table still opens the edit form from its title.
  await page.getByRole('button', { name: 'Edit PL 2/5/10', exact: true }).click();
  const sheet = editSheet(page);
  await expect(sheet).toBeVisible();
  await expect(editType(page)).toHaveValue('PL');
  await expect(editStakes(page)).toHaveValue('2/5/10');
  await expect(editType(page)).toHaveJSProperty('readOnly', false);
  await expect(sheet.getByText('This Game Is Running.')).toHaveCount(0);
  const save = sheet.getByRole('button', { name: 'Save', exact: true });
  await editType(page).fill('plo');
  await editStakes(page).fill('2/5/20');
  // Save waits for a Staff PIN.
  await expect(save).toBeDisabled();
  await sheet.getByLabel('Staff PIN').fill(PIN);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('Renamed PL 2/5/10 To PLO 2/5/20', { exact: true })).toBeVisible();
  // One request renames the game; no waiting entry is patched on its own.
  expect(state.writes.filter(write => write.path === '/waitlist/rename-game')).toHaveLength(1);
  expect(lastWrite(state, '/waitlist/rename-game')).toEqual({ venue_id: venueId, game_type: 'PL', stakes: '2/5/10', new_game_type: 'PLO', new_stakes: '2/5/20',
    staff_pin: PIN, request_id: expect.stringMatching(REQUEST_ID) });
  expect(state.writes.filter(write => write.method === 'PATCH')).toEqual([]);
  expect(state.errors).toEqual([]);
});

test('Edit Game opens Merge Game when the typed name is already another column', async ({ page, context, baseURL }) => {
  const state = await desk(page, context, baseURL);
  await openDesk(page);
  await page.getByRole('button', { name: 'Edit PL 2/5/10', exact: true }).click();
  const sheet = editSheet(page);
  await editType(page).fill('plo2510');
  await editStakes(page).fill('2/5');
  await sheet.getByLabel('Staff PIN').fill(PIN);
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  // Joining two lists is a merge: the window opens with the running game already chosen and nothing is renamed.
  const merge = page.getByRole('dialog', { name: 'Merge Game' });
  await expect(merge).toBeVisible();
  await expect(sheet).toHaveCount(0);
  await expect(merge.locator('.wl-merge-sub')).toContainText('PL 2/5/10');
  await expect(merge.locator('.wl-merge-choice[aria-pressed="true"] strong')).toHaveText('PLO 2/5/10');
  await expect(merge.locator('.wl-merge-result strong')).toHaveText('PLO 2/5/10');
  expect(state.writes.filter(write => write.path === '/waitlist/rename-game' || write.method === 'PATCH')).toEqual([]);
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
async function expectPhoneWindow(page: Page, sheet: Locator, label: string, strip = false) {
  await expect(sheet, label).toBeVisible();
  const report = await sheet.evaluate(node => {
    const view = { width: document.documentElement.clientWidth, height: window.innerHeight };
    const box = node.getBoundingClientRect();
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const name = (el: Element) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.tagName).trim().slice(0, 40);
    // An element inside a scrolling list may sit below its fold; it is clipped only when it leaves the sheet sideways.
    const scrolls = (el: Element) => { for (let p = el.parentElement; p && p !== node.parentElement; p = p.parentElement) { if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return true; } return false; };
    const keys = [...node.querySelectorAll('button')].filter(shown);
    const parts = [...node.querySelectorAll('button, input, select, h2, h3, p, legend, label, strong, small, li')].filter(shown);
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
  // A strip on the page (not a window) may sit below the fold; only its sides are held to the screen.
  if (!strip) {
    expect(report.sheet.top, label + ': sheet top edge').toBeGreaterThanOrEqual(0);
    expect(report.sheet.bottom, label + ': sheet bottom edge').toBeLessThanOrEqual(report.view.height + 0.5);
  }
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

  // Edit Game with its Staff PIN field, for an interest list and (from the table view) for a game in play.
  await showGameOnPhone(page, 'PLO 1/2/5 (PLO)');
  await page.getByRole('button', { name: 'Edit PLO 1/2/5 (PLO)', exact: true }).click();
  await editSheet(page).getByLabel('Staff PIN').fill(PIN);
  await expectPhoneWindow(page, editSheet(page), 'Edit Game, Interest List');
  await page.getByRole('button', { name: 'Close Edit Game Modal' }).click();
  await showGameOnPhone(page, 'PLO 2/5/10');
  const view = await openTableView(page);
  await view.getByRole('button', { name: 'Rename Game', exact: true }).click();
  await expect(editSheet(page)).toContainText('This Game Is Running. The New Name Goes To Its Tables, Its Tablets And Everyone Waiting, Together.');
  await expectPhoneWindow(page, editSheet(page), 'Edit Game, Running');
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
// field is read from a screenshot of the box of the words taken with the words hidden, so a gradient, a grain or a
// lit rim is measured as painted; the darkest-against-the-words 2% of pixels are set aside as edge lines and the
// next one is the field the words are judged against. `firstLine` keeps to the line of text of a label that also
// wraps a field.
async function wordsContrast(page: Page, locator: Locator, firstLine = false) {
  await locator.scrollIntoViewIfNeeded();
  // The box of the words themselves, not of the whole key: the lit rim and round corners of a small key are not
  // what its label is read against.
  const box = await locator.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const words = range.getBoundingClientRect();
    const own = node.getBoundingClientRect();
    const rect = words.width > 0 && words.height > 0 ? words : own;
    const left = Math.max(rect.left, own.left), top = Math.max(rect.top, own.top);
    return { x: left, y: top, width: Math.min(rect.right, own.right) - left, height: Math.min(rect.bottom, own.bottom) - top };
  });
  if (!(box.width > 0 && box.height > 0)) throw new Error('No layout box to measure');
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

test('Add Game offers the room games first and names a hand-typed game that is already on the board', async ({ page, context, baseURL }) => {
  const state = await desk(page, context, baseURL);
  await openDesk(page);
  await page.getByRole('button', { name: 'Add Game', exact: true }).click();
  const sheet = sheetOf(page, 'Add Game / Interest List');
  const add = sheet.getByRole('button', { name: 'Add Game', exact: true });
  await expect(sheet.locator('.wl-addgame-choice strong')).toHaveText(["NL Hold'em 1/2", "NL Hold'em 2/5", 'PLO 1/2/5', 'PLO 2/5/10', 'Big O 2/4', 'Other Game']);
  await expect(sheet.locator('.wl-addgame-choice', { hasText: 'PLO 2/5/10' })).toContainText('Running At T4');
  await expect(sheet.locator('.wl-addgame-choice', { hasText: 'Big O 2/4' })).toContainText('Not On The Board');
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

// ---- The card: open seats, the Same Game prompt, Undo after a merge ---------------------------------------------

test('each card shows the open seats of its tables and offers the merge on a list that is a running game', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The server knows the PLO 1/2/5 players are waiting for T3; the PL 2/5/10 list is matched by its name alone.
  const state = await desk(page, context, baseURL, 'incident', { splits: [{ from: { label: 'PLO 1/2/5' }, into: { label: 'PLO125 1/2' } }] });
  await openDesk(page);
  await expect(game(page, "NL Hold'em 1/2")).toContainText('T1 (Full)');
  await expect(game(page, "NL Hold'em 2/5")).toContainText('T2 (6 Open)');
  await expect(game(page, 'PLO 2/5/10')).toContainText('T4 (1 Open)');
  // A running game carries no prompt.
  await expect(game(page, 'PLO 2/5/10').locator('[data-merge-prompt]')).toHaveCount(0);
  const tied = game(page, 'PLO 1/2/5 (PLO)').locator('[data-merge-prompt]');
  await expect(tied.getByRole('button')).toHaveText('Same Game As T3? Merge');
  await expect(tied).toContainText('These Players Are Waiting For That Table');
  const likely = game(page, 'PL 2/5/10').locator('[data-merge-prompt]');
  await expect(likely.getByRole('button')).toHaveText('Same Game As T4? Merge');
  await expect(likely).toContainText('This Looks Like PLO 2/5/10');
  // One tap opens Merge Game for the list with the running game already chosen.
  await likely.getByRole('button').click();
  const merge = page.getByRole('dialog', { name: 'Merge Game' });
  await expect(merge.locator('.wl-merge-sub')).toContainText('PL 2/5/10 · Interest List · 3 Waiting');
  await expect(merge.locator('.wl-merge-choice[aria-pressed="true"] strong')).toHaveText('PLO 2/5/10');
  await expect(merge.locator('.wl-merge-result strong')).toHaveText('PLO 2/5/10');
  await merge.locator('.wl-merge-pin input').fill(PIN);
  await merge.getByRole('button', { name: 'Merge Games', exact: true }).click();
  await expect(merge).toHaveCount(0);
  expect(lastWrite(state, '/waitlist/merge-game')).toMatchObject({ from_game_type: 'PL', from_stakes: '2/5/10', into_game_type: 'PLO2510', into_stakes: '2/5', main_table: null });
  await expect(game(page, 'PL 2/5/10')).toHaveCount(0);
  await expect(game(page, 'PLO 2/5/10')).toContainText('3 Waiting');
  expect(state.errors).toEqual([]);
});

async function mergeFromPrompt(page: Page) {
  await game(page, 'PL 2/5/10').locator('[data-merge-prompt]').getByRole('button').click();
  const merge = page.getByRole('dialog', { name: 'Merge Game' });
  await merge.locator('.wl-merge-pin input').fill(PIN);
  await merge.getByRole('button', { name: 'Merge Games', exact: true }).click();
  await expect(merge).toHaveCount(0);
  const bar = page.locator('[data-undo-merge]');
  await expect(bar).toBeVisible();
  return bar;
}

test('Undo Merge stays open after a merge and puts both lists back with one signed request', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await desk(page, context, baseURL);
  await openDesk(page);
  const bar = await mergeFromPrompt(page);
  await expect(bar.locator('strong')).toHaveText('PL 2/5/10 Merged Into PLO 2/5/10');
  await expect(bar).toContainText(/Undo Open For (?:10:00|9:[0-5]\d)/);
  await expect(bar.locator('input')).toHaveCount(0);
  await bar.getByRole('button', { name: 'Undo Merge', exact: true }).click();
  const confirm = bar.getByRole('button', { name: 'Confirm Undo', exact: true });
  await expect(confirm).toBeDisabled();
  await bar.locator('input[type="password"]').fill(PIN);
  await confirm.click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByText('Merge Undone', { exact: true })).toBeVisible();
  expect(lastWrite(state, '/waitlist/undo-merge')).toEqual({ venue_id: venueId, merge_request_id: MERGE_ID, staff_pin: PIN, request_id: expect.stringMatching(REQUEST_ID) });
  expect(state.writes.filter(write => write.path === '/waitlist/undo-merge')).toHaveLength(1);
  await expect(game(page, 'PL 2/5/10')).toContainText('3 Waiting');
  await expect(game(page, 'PLO 2/5/10')).toContainText('0 Waiting');
  expect(state.errors).toEqual([]);
});

test('a refused Undo Merge shows the server reason in the bar and the merge stands', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await desk(page, context, baseURL);
  await page.route('**/waitlist/undo-merge', route => route.fulfill({ status: 409, json: { success: false, error: { code: 'MERGE_CHANGED', message: 'A Player Was Seated From This List. The Merge Can No Longer Be Undone.' } } }));
  await openDesk(page);
  const bar = await mergeFromPrompt(page);
  await bar.getByRole('button', { name: 'Undo Merge', exact: true }).click();
  await bar.locator('input[type="password"]').fill(PIN);
  await bar.getByRole('button', { name: 'Confirm Undo', exact: true }).click();
  await expect(bar.getByRole('alert')).toHaveText('A Player Was Seated From This List. The Merge Can No Longer Be Undone.');
  await expect(bar.locator('strong')).toHaveText('PL 2/5/10 Merged Into PLO 2/5/10');
  await expect(game(page, 'PLO 2/5/10')).toContainText('3 Waiting');
  await bar.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(bar).toHaveCount(0);
});

// ---- The table view of a running game ----------------------------------------------------------------------------

test('the table view shows every table, its dealer and each player, and marks who cannot be moved', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await desk(page, context, baseURL, 'tableview');
  await openDesk(page);
  await expect(game(page, 'PLO 2/5/10')).toContainText('T4 Main (1 Open)');
  await expect(game(page, 'PLO 2/5/10')).toContainText('T6 Feeder (5 Open)');
  const view = await openTableView(page);
  // The title opened the tables, not an edit form.
  await expect(page.getByRole('heading', { name: 'Edit Game', exact: true })).toHaveCount(0);
  await expect(view.locator('.wl-tv-head p')).toHaveText('T4 · T6 · T7 · 3 Waiting');
  const [four, six, seven] = [4, 6, 7].map(number => view.getByRole('region', { name: 'Table ' + number, exact: true }));
  await expect(view.locator('.wl-tv-table-name b')).toHaveText(['T4', 'T6', 'T7']);
  await expect(four.locator('.wl-tv-role')).toHaveText('Main Game');
  await expect(six.locator('.wl-tv-role')).toHaveText('Feeder To T4');
  await expect(seven.locator('.wl-tv-role')).toHaveText('Feeder To T4');
  await expect(four.locator('.wl-tv-count')).toHaveText('8 Seated · 1 Open');
  await expect(six.locator('.wl-tv-count')).toHaveText('4 Seated · 5 Open');
  await expect(four.locator('.wl-tv-dealer')).toHaveText(/Dealer · Ana Ruiz · 2[45]m In The Box/);
  await expect(six.locator('.wl-tv-dealer')).toHaveText(/Dealer · Marco Diaz · 1[12]m In The Box/);
  await expect(seven.locator('.wl-tv-dealer')).toHaveText('No Dealer Assigned');
  // Every player with seat and time seated.
  await expect(four.locator('li')).toHaveCount(8);
  await expect(four.locator('li').first()).toContainText(/1\s*Harper Cole\s*Seated 3h 0[01]m/);
  await expect(four.locator('.wl-tv-seatno')).toHaveText(['1', '2', '4', '5', '6', '7', '8', '9']);
  await expect(seven.locator('li')).toContainText([/1\s*Priya Shah\s*Seated 1h 1[89]m/, /4\s*Diego Luna\s*Seated 4[45]m/, /8\s*Tessa Reed\s*Seated (?:9|10)m/]);
  await expect(four.locator('footer')).toContainText('Open Seats · 3');
  // A player who is away has no Move key.
  const away = six.locator('li', { hasText: 'Wes Doyle' });
  await expect(away).toContainText(/Seated 3[01]m · Away/);
  await expect(away.getByRole('button')).toHaveCount(0);
  await expect(away.locator('.wl-tv-held')).toHaveText('Away');
  await expect(view.getByRole('button', { name: 'Move Wes Doyle' })).toHaveCount(0);
  await expect(six.getByRole('button', { name: /^Move /i })).toHaveCount(3);
  await expect(view.getByRole('button', { name: 'Move Harper Cole' })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test('the table view moves a player to an open seat at another table with one signed request', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await desk(page, context, baseURL, 'tableview');
  await openDesk(page);
  const view = await openTableView(page);
  await view.getByRole('button', { name: 'Move Priya Shah', exact: true }).click();
  const form = view.getByRole('form', { name: 'Move Player' });
  await expect(form.locator('.wl-tv-move-who')).toContainText('Move Priya Shah');
  await expect(form.locator('.wl-tv-move-who')).toContainText('From T7 Seat 1');
  // Any other table of the game with an open seat is a destination; her own table is not.
  await expect(form.locator('fieldset').first().locator('.wl-tv-pick b')).toHaveText(['T4', 'T6']);
  const submit = form.locator('button[type="submit"]');
  await expect(submit).toBeDisabled();
  await form.locator('.wl-tv-pick', { hasText: 'T4' }).click();
  await expect(form.locator('fieldset').nth(1).locator('.wl-tv-pick b')).toHaveText(['3']);
  await expect(form.locator('input[type="password"]')).toHaveCount(0);
  await form.locator('fieldset').nth(1).locator('.wl-tv-pick').click();
  await expect(submit).toHaveText('Move To T4 Seat 3');
  await expect(submit).toBeDisabled();
  await form.locator('.wl-tv-pin input').fill(PIN);
  await submit.click();
  await expect(form).toHaveCount(0);
  await expect(page.getByText('Priya Shah Moved To T4 Seat 3', { exact: true })).toBeVisible();
  const sent = lastWrite(state, '/waitlist/move-seat');
  expect(sent).toEqual({ venue_id: venueId, source_game_id: 'game-7', target_game_id: 'game-4', seat_id: 's71', source_seat_number: 1, target_seat_number: 3,
    expected: { player_name: 'Priya Shah', player_id: null, seated_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) }, staff_pin: PIN, request_id: expect.stringMatching(REQUEST_ID) });
  expect(state.writes.filter(write => write.path === '/waitlist/move-seat')).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

test('a refused move shows the server reason inside the table view', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await desk(page, context, baseURL, 'tableview');
  await page.route('**/waitlist/move-seat', route => route.fulfill({ status: 409, json: { success: false, error: { code: 'SEAT_TAKEN', message: 'That Seat Was Just Taken. Choose Another Seat.' } } }));
  await openDesk(page);
  const view = await openTableView(page);
  await view.getByRole('button', { name: 'Move Marcus Bell', exact: true }).click();
  const form = view.getByRole('form', { name: 'Move Player' });
  await form.locator('.wl-tv-pick', { hasText: 'T7' }).click();
  await form.locator('fieldset').nth(1).locator('.wl-tv-pick', { hasText: '5' }).click();
  await form.locator('.wl-tv-pin input').fill(PIN);
  await form.locator('button[type="submit"]').click();
  await expect(form.getByRole('alert')).toHaveText('That Seat Was Just Taken. Choose Another Seat.');
  // The view stays open on the same move, with the PIN cleared.
  await expect(view).toBeVisible();
  await expect(form.locator('.wl-tv-move-who')).toContainText('Move Marcus Bell');
  await expect(form.locator('.wl-tv-pin input')).toHaveValue('');
  await form.getByRole('button', { name: 'Cancel Move', exact: true }).click();
  await expect(form).toHaveCount(0);
});

test('the table view seats the next waiting player through the seat picker', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await desk(page, context, baseURL, 'tableview');
  await openDesk(page);
  const view = await openTableView(page);
  // Sebastian Diaz is first in line; each table with an open seat offers to seat him.
  await expect(view.getByRole('button', { name: 'Seat Sebastian Diaz', exact: true })).toHaveCount(3);
  await view.getByRole('region', { name: 'Table 4', exact: true }).getByRole('button', { name: 'Seat Sebastian Diaz', exact: true }).click();
  await expect(view).toHaveCount(0);
  const picker = page.getByRole('dialog', { name: 'Seat Player', exact: true });
  await expect(picker).toBeVisible();
  await expect(picker).toContainText('Sebastian Diaz');
});

test('the keys of the table view open merge, main game, rename, split, remove and break feeder', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await desk(page, context, baseURL, 'tableview');
  await openDesk(page);
  let view = await openTableView(page);
  await expect(view.locator('.wl-tv-keys button')).toHaveText(['Merge Game', 'Main Game', 'Rename Game', 'Split A Table Out', 'Remove This Game']);

  await view.getByRole('button', { name: 'Merge Game', exact: true }).click();
  const merge = page.getByRole('dialog', { name: 'Merge Game' });
  await expect(merge.locator('.wl-merge-sub')).toContainText('PLO 2/5/10 · T4 · T6 · T7 · 3 Waiting');
  await expect(view).toHaveCount(0);
  await merge.getByRole('button', { name: 'Cancel', exact: true }).click();

  view = await openTableView(page);
  await view.getByRole('button', { name: 'Main Game', exact: true }).click();
  const main = page.getByRole('dialog', { name: 'Main Game' });
  await expect(main.locator('.wl-merge-table[aria-pressed="true"] b')).toHaveText('T4');
  await main.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Rename Game: the edit form for a game in play, signed, one request.
  view = await openTableView(page);
  await view.getByRole('button', { name: 'Rename Game', exact: true }).click();
  const edit = editSheet(page);
  await expect(edit).toContainText('This Game Is Running. The New Name Goes To Its Tables, Its Tablets And Everyone Waiting, Together.');
  await expect(editType(page)).toHaveValue('PLO2510');
  await editType(page).fill('plo');
  await editStakes(page).fill('2/5/10');
  await edit.getByLabel('Staff PIN').fill(PIN);
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(edit).toHaveCount(0);
  expect(lastWrite(state, '/waitlist/rename-game')).toEqual({ venue_id: venueId, game_type: 'PLO2510', stakes: '2/5', new_game_type: 'PLO', new_stakes: '2/5/10',
    staff_pin: PIN, request_id: expect.stringMatching(REQUEST_ID) });
  expect(state.writes.filter(write => write.method === 'PATCH')).toEqual([]);

  view = await openTableView(page);
  await view.getByRole('button', { name: 'Remove This Game', exact: true }).click();
  const closing = page.getByRole('dialog', { name: 'Close Game' });
  await expect(closing).toContainText('PLO2510 2/5');
  await closing.getByRole('button', { name: /^(?:Cancel|Back)$/ }).click();
  expect(state.errors).toEqual([]);
});

async function openSplit(page: Page) {
  const view = await openTableView(page);
  await view.getByRole('button', { name: 'Split A Table Out', exact: true }).click();
  const split = page.getByRole('dialog', { name: 'Split Table' });
  await expect(split).toBeVisible();
  return split;
}
async function openBreak(page: Page) {
  const view = await openTableView(page);
  await view.getByRole('region', { name: 'Table 6', exact: true }).getByRole('button', { name: 'Break Into T4', exact: true }).click();
  const breaking = page.getByRole('dialog', { name: 'Break Feeder' });
  await expect(breaking).toBeVisible();
  await expect(breaking.getByRole('button', { name: 'Break Table', exact: true })).toBeEnabled();
  return breaking;
}

test('Split A Table Out makes one table its own room game with one signed request', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await desk(page, context, baseURL, 'tableview');
  await openDesk(page);
  const split = await openSplit(page);
  await expect(split.locator('.wl-split-sub')).toHaveText('PLO 2/5/10 · T4 · T6 · T7');
  await expect(split.locator('.wl-split-table small')).toHaveText(['Main', 'Stays', 'Stays']);
  const submit = split.locator('button[type="submit"]');
  await expect(submit).toBeDisabled();
  await split.locator('.wl-split-table', { hasText: 'T7' }).click();
  // Only room games that are not already on the board are offered.
  await expect(split.locator('.wl-split-choice strong')).toHaveText(['Big O 2/4']);
  await split.locator('.wl-split-choice').click();
  await expect(split.locator('.wl-split-result strong')).toHaveText('T7 · Big O 2/4');
  await expect(split.locator('.wl-split-result')).toContainText('PLO 2/5/10 · T4 · T6');
  await split.locator('.wl-split-pin input').fill(PIN);
  await submit.click();
  await expect(split).toHaveCount(0);
  expect(lastWrite(state, '/waitlist/split-table')).toEqual({ venue_id: venueId, table_number: 7, new_game_type: 'BIGO24', new_stakes: '2/4',
    staff_pin: PIN, request_id: expect.stringMatching(REQUEST_ID) });
  await expect(page.getByText('T7 Is Now BIGO24 2/4', { exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test('Break Into T4 reviews the plan with the server and confirms exactly that plan', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await desk(page, context, baseURL, 'tableview');
  await openDesk(page);
  const breaking = await openBreak(page);
  await expect(breaking.locator('.wl-fbreak-sub')).toHaveText('T6 Into T4 · 3 Players');
  // Longest seated first: one open seat at T4, the two who sat down last head the waitlist.
  await expect(breaking.locator('.wl-fbreak-who strong')).toHaveText(['Marcus Bell', 'Nora Quinn', 'Owen Hart']);
  await expect(breaking.locator('.wl-fbreak-to')).toHaveText([/T4\s*Seat 3/, /Waitlist\s*Place 1/, /Waitlist\s*Place 2/]);
  await expect(breaking).toContainText('Reviewed With The Room As It Is Now. T6 Closes When You Confirm.');
  // Nothing but reviews so far (a development build runs the opening review twice).
  const reviews = state.writes.filter(write => write.path === '/games/game-6/break').map(write => write.body);
  expect(reviews.length).toBeGreaterThanOrEqual(1);
  for (const body of reviews) expect(body).toEqual({ dry_run: true, order: 'feeder' });
  await breaking.getByRole('button', { name: 'Break Table', exact: true }).click();
  await expect(breaking).toHaveCount(0);
  expect(lastWrite(state, '/games/game-6/break')).toEqual({ expected: 'reviewed-plan-1', request_id: expect.stringMatching(REQUEST_ID), order: 'feeder' });
  await expect(page.getByText('Table Broken: 1 Moved, 2 On The Waitlist', { exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});

// The desk settings window draws its own sheet three levels above its heading.
const settingsSheet = (page: Page) => page.getByRole('heading', { name: 'Desk Customization', exact: true }).locator('xpath=../../..');
async function openMergeSettings(page: Page) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Desk Settings', exact: true }).click();
  const sheet = settingsSheet(page);
  await sheet.getByRole('button', { name: 'Merge Games', exact: true }).click();
  await expect(sheet.getByTestId('merge-roles-settings')).toBeVisible();
  return sheet;
}

test('Desk Settings has a Merge Games tab with who may merge and the feeder list order', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await desk(page, context, baseURL);
  await openDesk(page);
  const sheet = await openMergeSettings(page);
  await expect(sheet).toContainText('Who May Merge Games');
  await expect(sheet.getByRole('button', { name: /Owner And Manager/ })).toBeDisabled();
  const order = sheet.getByRole('group', { name: 'Feeder List Order' });
  await expect(order.getByRole('button')).toHaveCount(2);
  await expect(order.locator('[aria-pressed="true"]')).toHaveCount(1);
  const other = order.locator('[aria-pressed="false"]');
  const otherName = await other.locator('strong').innerText();
  await other.click();
  await expect(order.locator('[aria-pressed="true"] strong')).toHaveText(otherName);
  await sheet.getByRole('button', { name: 'Save Settings', exact: true }).click();
  await expect(page.getByText('Desk Settings Saved', { exact: true })).toBeVisible();
  expect(JSON.stringify(state.writes.filter(write => write.path === '/settings').at(-1)?.body)).toContain('"feederOrder":"reseat"');
  expect(state.errors).toEqual([]);
});

// ---- The new surfaces on a 390 x 844 phone -----------------------------------------------------------------------

test('on a 390 x 844 phone the table view, its move form, split and break windows fit with full-size keys', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await desk(page, context, baseURL, 'tableview');
  await openDesk(page);
  await showGameOnPhone(page, 'PLO 2/5/10');
  let view = await openTableView(page);
  await expectPhoneWindow(page, view, 'Table View');
  await view.getByRole('button', { name: 'Move Priya Shah', exact: true }).click();
  const form = view.getByRole('form', { name: 'Move Player' });
  await form.locator('.wl-tv-pick', { hasText: 'T6' }).click();
  await form.locator('fieldset').nth(1).locator('.wl-tv-pick').first().click();
  await form.locator('.wl-tv-pin input').fill(PIN);
  await expectPhoneWindow(page, view, 'Table View, Move Form');
  await form.scrollIntoViewIfNeeded();
  await expectPhoneWindow(page, form, 'Move Form', true);
  await view.getByRole('button', { name: 'Close', exact: true }).click();

  const split = await openSplit(page);
  await expectPhoneWindow(page, split, 'Split Table, Choosing');
  await split.locator('.wl-split-table', { hasText: 'T7' }).click();
  await split.locator('.wl-split-choice').click();
  await split.locator('.wl-split-pin input').fill(PIN);
  await expectPhoneWindow(page, split, 'Split Table, Ready');
  await split.getByRole('button', { name: 'Cancel', exact: true }).click();

  const breaking = await openBreak(page);
  await expectPhoneWindow(page, breaking, 'Break Feeder');
  expect(state.errors).toEqual([]);
});

test('on a 390 x 844 phone the Same Game prompt, the Undo bar and the Merge Games settings fit with full-size keys', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await desk(page, context, baseURL);
  await openDesk(page);
  const sheet = await openMergeSettings(page);
  await expectPhoneWindow(page, sheet, 'Desk Settings, Merge Games');
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();

  await showGameOnPhone(page, 'PL 2/5/10');
  const prompt = game(page, 'PL 2/5/10').locator('[data-merge-prompt]');
  await expectPhoneWindow(page, prompt, 'Same Game Prompt', true);
  const bar = await mergeFromPrompt(page);
  await bar.scrollIntoViewIfNeeded();
  await expectPhoneWindow(page, bar, 'Undo Bar', true);
  await bar.getByRole('button', { name: 'Undo Merge', exact: true }).click();
  await bar.locator('input[type="password"]').fill(PIN);
  await expectPhoneWindow(page, bar, 'Undo Bar, Staff PIN', true);
  expect(state.errors).toEqual([]);
});

// ---- The new surfaces in the light theme ---------------------------------------------------------------------------

// Every listed part of a surface, first of each kind, at 4.5:1.
async function expectPartsReadable(page: Page, root: Locator, surface: string, parts: Record<string, string>) {
  for (const [label, selector] of Object.entries(parts)) await expectReadable(page, root.locator(selector).first(), surface + ': ' + label);
}

test('in the light theme the table view and its move form keep 4.5:1', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await desk(page, context, baseURL, 'tableview');
  await page.route('**/waitlist/move-seat', route => route.fulfill({ status: 409, json: { success: false, error: { code: 'SEAT_TAKEN', message: 'That Seat Was Just Taken. Choose Another Seat.' } } }));
  await openDesk(page, 'light');
  const view = await openTableView(page);
  const six = view.getByRole('region', { name: 'Table 6', exact: true });
  await expectPartsReadable(page, view, 'Table View', { 'Title': '.wl-tv-head h2', 'Line Under The Title': '.wl-tv-head p', 'Top Key': '.wl-tv-keys button',
    'Table Name': '.wl-tv-table-name b', 'Role': '.wl-tv-role', 'Seat Count': '.wl-tv-count', 'Dealer Line': '.wl-tv-dealer', 'Dealer Name': '.wl-tv-dealer strong',
    'Seat Number': '.wl-tv-seatno', 'Player': '.wl-tv-player strong', 'Time Seated': '.wl-tv-player small', 'Open Seats Line': '.wl-tv-table > footer span' });
  await expectReadable(page, six.locator('.wl-tv-held'), 'Table View: Away');
  await expectReadable(page, six.getByRole('button', { name: 'Move Marcus Bell', exact: true }), 'Table View: Move Key');
  await expectReadable(page, six.getByRole('button', { name: 'Break Into T4', exact: true }), 'Table View: Break Key');
  await six.getByRole('button', { name: 'Move Marcus Bell', exact: true }).click();
  const form = view.getByRole('form', { name: 'Move Player' });
  await form.locator('.wl-tv-pick', { hasText: 'T7' }).click();
  await form.locator('fieldset').nth(1).locator('.wl-tv-pick', { hasText: '5' }).click();
  await page.mouse.move(2, 2);
  await expectPartsReadable(page, form, 'Move Form', { 'Who': '.wl-tv-move-who strong', 'From': '.wl-tv-move-who span', 'Legend': 'legend',
    'Table Key': '.wl-tv-pick:not([aria-pressed="true"]) b', 'Table Key Detail': '.wl-tv-pick:not([aria-pressed="true"]) small',
    'Chosen Key': '.wl-tv-pick[aria-pressed="true"] b', 'Chosen Key Detail': '.wl-tv-pick[aria-pressed="true"] small' });
  await expectReadable(page, form.locator('.wl-tv-pin'), 'Move Form: Staff PIN Label', true);
  await expectReadable(page, six.locator('li[data-picked] button[aria-pressed="true"]'), 'Table View: Pressed Move Key');
  await form.locator('.wl-tv-pin input').fill(PIN);
  await form.locator('button[type="submit"]').click();
  await expectReadable(page, form.getByRole('alert'), 'Move Form: Refusal');
  // The picked player's row is tinted; its words still read.
  await expectReadable(page, six.locator('li[data-picked] .wl-tv-player strong'), 'Table View: Picked Player');
});

test('in the light theme the split and break feeder windows keep 4.5:1', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await desk(page, context, baseURL, 'tableview');
  await openDesk(page, 'light');
  const split = await openSplit(page);
  await split.locator('.wl-split-table', { hasText: 'T7' }).click();
  await page.mouse.move(2, 2);
  await expectPartsReadable(page, split, 'Split Table', { 'Title': '.wl-split-head h2', 'Line Under The Title': '.wl-split-sub', 'Legend': 'legend',
    'Table Key': '.wl-split-table:not([aria-pressed="true"]) b', 'Table Key Role': '.wl-split-table:not([aria-pressed="true"]) small',
    'Chosen Table Key': '.wl-split-table[aria-pressed="true"] b', 'Game Name': '.wl-split-choice strong', 'Game Detail': '.wl-split-choice span' });
  await expectReadable(page, split.locator('.wl-split-name label').first(), 'Split Table: Game Label', true);
  await split.locator('.wl-split-choice').click();
  await page.mouse.move(2, 2);
  await expectPartsReadable(page, split, 'Split Table', { 'Chosen Game Name': '.wl-split-choice[aria-pressed="true"] strong', 'Chosen Game Detail': '.wl-split-choice[aria-pressed="true"] span',
    'Two Games Label': '.wl-split-result .wl-split-label', 'New Game': '.wl-split-result strong', 'Remaining Game': '.wl-split-result span:not(.wl-split-label)', 'Result Note': '.wl-split-result p' });
  await expectReadable(page, split.locator('.wl-split-pin'), 'Split Table: Staff PIN Label', true);
  // A name already on the board is refused in the window.
  await split.locator('.wl-split-name input').first().fill('NLH12');
  await split.locator('.wl-split-name input').nth(1).fill('1/2');
  await expectReadable(page, split.getByRole('alert'), 'Split Table: Name In Use');
  await split.getByRole('button', { name: 'Cancel', exact: true }).click();

  const breaking = await openBreak(page);
  await expectPartsReadable(page, breaking, 'Break Feeder', { 'Title': '.wl-fbreak-head h2', 'Line Under The Title': '.wl-fbreak-sub', 'Order Label': '.wl-fbreak-label',
    'Rank': '.wl-fbreak-rank', 'Player': '.wl-fbreak-who strong', 'Seat Line': '.wl-fbreak-who small', 'Destination': '.wl-fbreak-to b', 'Destination Seat': '.wl-fbreak-to small',
    'Waitlist Rank': '.wl-fbreak-row--list .wl-fbreak-rank', 'Waitlist Player': '.wl-fbreak-row--list .wl-fbreak-who strong', 'Waitlist Destination': '.wl-fbreak-row--list .wl-fbreak-to b',
    'Note': '.wl-fbreak-note' });
});

test('in the light theme the Same Game prompt, the Undo bar, the Edit Game PIN and the Merge Games settings keep 4.5:1', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await desk(page, context, baseURL);
  await page.route('**/waitlist/undo-merge', route => route.fulfill({ status: 409, json: { success: false, error: { code: 'MERGE_CHANGED', message: 'A Player Was Seated From This List. The Merge Can No Longer Be Undone.' } } }));
  await openDesk(page, 'light');

  const sheet = await openMergeSettings(page);
  const roles = sheet.getByTestId('merge-roles-settings');
  await expectPartsReadable(page, roles, 'Merge Games Settings', { 'Heading': ':scope > div > div:first-child', 'Explanation': ':scope > div > div:last-child',
    'Always Key': 'button[disabled] span:first-child', 'Allowed Role': '[data-testid^="merge-role-"][aria-pressed="true"] span:first-child',
    'Allowed State': '[data-testid^="merge-role-"][aria-pressed="true"] span:last-child', 'Role Not Allowed': '[data-testid^="merge-role-"][aria-pressed="false"] span:first-child',
    'Not Allowed State': '[data-testid^="merge-role-"][aria-pressed="false"] span:last-child',
    'Feeder Order Legend': '.wl-forder legend', 'Chosen Order Name': '.wl-forder-key[aria-pressed="true"] strong', 'Chosen Order Detail': '.wl-forder-key[aria-pressed="true"] small',
    'Other Order Name': '.wl-forder-key[aria-pressed="false"] strong', 'Other Order Detail': '.wl-forder-key[aria-pressed="false"] small' });
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.getByRole('button', { name: 'Edit PL 2/5/10', exact: true }).click();
  const edit = editSheet(page);
  await expectReadable(page, edit.locator('label', { hasText: 'Staff PIN' }), 'Edit Game: Staff PIN Label');
  await edit.getByLabel('Staff PIN').fill(PIN);
  await expectReadable(page, edit.getByRole('button', { name: 'Save', exact: true }), 'Edit Game: Save Key');
  await page.getByRole('button', { name: 'Close Edit Game Modal' }).click();

  const prompt = game(page, 'PL 2/5/10').locator('[data-merge-prompt]');
  await expectReadable(page, prompt.getByRole('button'), 'Same Game Prompt: Key');
  await expectReadable(page, prompt.locator('span').last(), 'Same Game Prompt: Reason');
  const bar = await mergeFromPrompt(page);
  await page.mouse.move(2, 2);
  await expectReadable(page, bar.locator('strong'), 'Undo Bar: What Was Merged');
  await expectReadable(page, bar.locator('span').first(), 'Undo Bar: Time Left');
  await expectReadable(page, bar.getByRole('button', { name: 'Dismiss', exact: true }), 'Undo Bar: Dismiss Key');
  await bar.getByRole('button', { name: 'Undo Merge', exact: true }).click();
  await expectReadable(page, bar.locator('label'), 'Undo Bar: Staff PIN Label', true);
  await bar.locator('input[type="password"]').fill(PIN);
  await bar.getByRole('button', { name: 'Confirm Undo', exact: true }).click();
  await expectReadable(page, bar.getByRole('alert'), 'Undo Bar: Refusal');
});

// ---- Dark stays as approved ----------------------------------------------------------------------------------------

test('the new surfaces keep their approved dark colours', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await desk(page, context, baseURL, 'tableview');
  await openDesk(page);
  const view = await openTableView(page);
  await expect(view.locator('.wl-tv-seatno').first()).toHaveCSS('background-color', 'rgb(19, 42, 66)');
  await expect(view.locator('.wl-tv-seatno').first()).toHaveCSS('color', 'rgb(242, 247, 255)');
  await expect(view.locator('.wl-tv-table').first()).toHaveCSS('border-top-color', 'rgb(143, 192, 255)');
  await expect(view.locator('.wl-tv-table').nth(1)).toHaveCSS('border-top-color', 'rgb(70, 98, 125)');
  await expect(view.locator('.wl-tv-dealer').first()).toHaveCSS('border-bottom-color', 'rgb(47, 73, 98)');
  await expect(view.locator('.wl-tv-role').first()).toHaveCSS('background-color', 'rgba(4, 20, 42, 0.533)');
  await view.getByRole('button', { name: 'Move Priya Shah', exact: true }).click();
  const form = view.getByRole('form', { name: 'Move Player' });
  await expect(form).toHaveCSS('background-color', 'rgb(4, 13, 24)');
  await expect(form.locator('.wl-tv-move-who')).toHaveCSS('color', 'rgb(242, 247, 255)');
  await expect(form.locator('.wl-tv-move-who span')).toHaveCSS('color', 'rgb(189, 208, 226)');
  await view.getByRole('button', { name: 'Close', exact: true }).click();

  const split = await openSplit(page);
  await split.locator('.wl-split-table', { hasText: 'T7' }).click();
  await expect(split.locator('.wl-split-head h2')).toHaveCSS('color', 'rgb(242, 247, 255)');
  await expect(split.locator('.wl-split-choice strong')).toHaveCSS('color', 'rgb(242, 247, 255)');
  await split.locator('.wl-split-choice').click();
  await expect(split.locator('.wl-split-result')).toHaveCSS('background-color', 'rgb(4, 13, 24)');
  await expect(split.locator('.wl-split-result')).toHaveCSS('border-top-color', 'rgb(47, 73, 98)');
  await expect(split.locator('.wl-split-result span:not(.wl-split-label)')).toHaveCSS('color', 'rgb(215, 230, 243)');
  await split.getByRole('button', { name: 'Cancel', exact: true }).click();

  const breaking = await openBreak(page);
  const row = breaking.locator('.wl-fbreak-row').first();
  await expect(row).toHaveCSS('background-color', 'rgb(11, 28, 46)');
  await expect(row).toHaveCSS('background-image', 'linear-gradient(rgb(18, 40, 63), rgb(10, 23, 39))');
  await expect(row).toHaveCSS('border-top-color', 'rgb(47, 73, 98)');
  await expect(row).toHaveCSS('color', 'rgb(215, 230, 243)');
  await expect(breaking.locator('.wl-fbreak-row--list .wl-fbreak-rank').first()).toHaveCSS('background-color', 'rgb(14, 34, 54)');
  await expect(breaking.locator('.wl-fbreak-who strong').first()).toHaveCSS('color', 'rgb(242, 247, 255)');
});

test('the card prompt and the merge role keys keep their approved dark colours', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await desk(page, context, baseURL);
  await openDesk(page);
  const prompt = game(page, 'PL 2/5/10').locator('[data-merge-prompt]');
  await expect(prompt).toHaveCSS('background-color', 'rgb(4, 13, 24)');
  await expect(prompt).toHaveCSS('border-bottom-color', 'rgb(47, 73, 98)');
  await expect(prompt.locator('.wl-mprompt-why')).toHaveCSS('color', 'rgb(189, 208, 226)');
  const sheet = await openMergeSettings(page);
  const on = sheet.locator('[data-testid^="merge-role-"][aria-pressed="true"]').first();
  const off = sheet.locator('[data-testid^="merge-role-"][aria-pressed="false"]').first();
  await expect(on).toHaveCSS('background-image', 'linear-gradient(rgb(42, 116, 214) 0%, rgb(16, 84, 174) 14%, rgb(16, 84, 174) 86%, rgb(10, 58, 124) 100%)');
  await expect(off).toHaveCSS('background-image', 'linear-gradient(rgb(27, 54, 83) 0%, rgb(15, 34, 54) 14%, rgb(15, 34, 54) 86%, rgb(6, 16, 28) 100%)');
  await expect(off).toHaveCSS('color', 'rgb(242, 247, 255)');
  await expect(off).toHaveCSS('border-top-color', 'rgb(42, 69, 96)');
  await expect(sheet.locator('.wl-forder-key[aria-pressed="false"] strong')).toHaveCSS('color', 'rgb(242, 247, 255)');
});
