import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import mergeHandler from '../../pages/api/waitlist/merge-game';
import mainHandler from '../../pages/api/waitlist/main-game';
import { promiseLike } from './helpers/memoryDb';
import { feederList, feederLists, mergeChoices, mergePreview, readMainTable } from '../../src/lib/commander/waitlistMerge';
import { planMustMoveChain } from '../../src/lib/commander/mustMoveChain';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), guard: vi.fn(), signer: vi.fn(), settings: vi.fn() }));
// The room's own choice of who may merge (desk_customization.mergeRoles) is read from its settings row.
const settingsTable = () => ({ select: () => ({ eq: () => ({ maybeSingle: () => mocks.settings() }) }) });
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ rpc: mocks.rpc, from: settingsTable }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { write: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/auth', () => ({ guardWriteStaff: mocks.guard }));
vi.mock('../../src/lib/commander/deskGameSigner', () => ({ requireDeskGameSigner: mocks.signer }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'fixture' }));

const key = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const merge = { from_game_type: ' plo2510 ', from_stakes: ' 2/5 ', into_game_type: 'PL', into_stakes: '2/5/10' };
async function call(handler, body, method = 'POST') {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler({ method, body: { request_id: key, ...body } }, res);
  return res;
}

describe('merging two desk columns that are one game', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.guard.mockResolvedValue({ id: 'terminal', venue_id: 1996, role: 'owner' });
    mocks.signer.mockResolvedValue({ id: 'verified-signer', role: 'floor' });
    mocks.settings.mockResolvedValue({ data: null, error: null });
    mocks.rpc.mockImplementation(() => promiseLike({ data: { label: 'PLO2510 2/5', moved_waiting: 3 } }));
  });

  it('binds the merge to the signed supervisor, the room and one stable request', async () => {
    const res = await call(mergeHandler, { ...merge, main_table: 4, staff_id: 'untrusted' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mocks.rpc).toHaveBeenCalledWith('commander_waitlist_merge_games', {
      p_venue: 1996, p_key: key, p_signer: 'verified-signer',
      p_from_type: 'PLO2510', p_from_stakes: '2/5', p_from_label: 'PLO2510 2/5',
      p_into_type: 'PL', p_into_stakes: '2/5/10', p_into_label: 'PL 2/5/10', p_main_table: 4,
    });
  });

  it('leaves the main game alone when none is chosen', async () => {
    await call(mergeHandler, merge);
    expect(mocks.rpc.mock.calls[0][1].p_main_table).toBeNull();
  });

  it('refuses another room, a game merged into itself and a bad request before any PIN is checked', async () => {
    expect((await call(mergeHandler, { ...merge, venue_id: 7 })).status).toHaveBeenCalledWith(403);
    expect((await call(mergeHandler, { ...merge, request_id: '' })).status).toHaveBeenCalledWith(400);
    expect((await call(mergeHandler, { ...merge, into_game_type: 'plo2510', into_stakes: '$2/$5' })).status).toHaveBeenCalledWith(400);
    expect((await call(mergeHandler, { ...merge, into_stakes: undefined })).status).toHaveBeenCalledWith(400);
    expect((await call(mergeHandler, { ...merge, main_table: '4' })).status).toHaveBeenCalledWith(400);
    expect((await call(mergeHandler, merge, 'GET')).status).toHaveBeenCalledWith(405);
    expect(mocks.signer).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('needs a supervisor PIN: a brush can run the list but cannot rename a game in play', async () => {
    mocks.signer.mockResolvedValue({ id: 'brush', role: 'brush' });
    expect((await call(mergeHandler, merge)).status).toHaveBeenCalledWith(403);
    expect((await call(mainHandler, { game_type: 'NLH', stakes: '1/2', main_table: 1 })).status).toHaveBeenCalledWith(403);
    mocks.signer.mockResolvedValue(null);
    await call(mergeHandler, merge);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('answers a database refusal in staff wording', async () => {
    mocks.rpc.mockImplementation(() => promiseLike({ error: { code: 'P0404', message: 'That game is no longer on the board. Refresh and try again.' } }));
    const res = await call(mergeHandler, merge);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json.mock.calls[0][0].error.message).toBe('That Game Is No Longer On The Board. Refresh And Try Again.');
  });

  it('names or clears the main game of one game', async () => {
    await call(mainHandler, { game_type: ' nlh ', stakes: ' 1/2 ', main_table: 3 });
    expect(mocks.rpc).toHaveBeenCalledWith('commander_waitlist_assign_main_game', {
      p_venue: 1996, p_key: key, p_signer: 'verified-signer', p_type: 'NLH', p_stakes: '1/2', p_main_table: 3,
    });
    await call(mainHandler, { game_type: 'NLH', stakes: '1/2', main_table: null });
    expect(mocks.rpc.mock.calls[1][1].p_main_table).toBeNull();
    expect((await call(mainHandler, { game_type: '', stakes: '1/2' })).status).toHaveBeenCalledWith(400);
    expect((await call(mainHandler, { game_type: 'NLH', stakes: '1/2', main_table: 0 })).status).toHaveBeenCalledWith(400);
  });
});

describe('what a merge leaves on the board', () => {
  const running = { label: 'PLO2510 2/5', tables: [4], waiting: 0 };
  const interest = { label: 'PL 2/5/10', tables: [], waiting: 3 };

  it('offers every other game, never the game itself under another spelling', () => {
    const columns = [running, interest, { label: 'PLO2510 $2/$5', tables: [], waiting: 0 }, { label: 'NLH12 1/2', tables: [1], waiting: 0 }];
    expect(mergeChoices(running.label, columns).map(choice => choice.label)).toEqual(['PL 2/5/10', 'NLH12 1/2']);
  });

  it('keeps the name of the game in play, whichever column the merge was started from', () => {
    for (const [from, into] of [[running, interest], [interest, running]]) {
      expect(mergePreview(from, into)).toMatchObject({ keepLabel: 'PLO2510 2/5', goneTitle: 'PL 2/5/10', tables: [4], waiting: 3, needsMain: false });
    }
  });

  it('asks for a main game once the merged game runs on two tables', () => {
    const preview = mergePreview({ label: 'PLO 2/5/10', tables: [7], waiting: 1 }, { label: 'PLO2510 2/5', tables: [4], waiting: 2 });
    expect(preview).toMatchObject({ keepLabel: 'PLO2510 2/5', tables: [4, 7], waiting: 3, needsMain: true });
  });

  it('reads a main table only as a positive whole number or none', () => {
    expect(readMainTable(undefined)).toEqual({ ok: true, value: null });
    expect(readMainTable(null)).toEqual({ ok: true, value: null });
    expect(readMainTable(6)).toEqual({ ok: true, value: 6 });
    for (const bad of [0, -1, 1.5, '6', true]) expect(readMainTable(bad).ok).toBe(false);
  });
});

describe('the feeder list builds itself from the time each player sat down', () => {
  const at = minutes => new Date(Date.UTC(2026, 11, 22, 18, minutes)).toISOString();
  const seat = (id, number, minutes, name) => ({ id, seat_number: number, seated_at: at(minutes), player_name: name, player_id: null });
  const main = { id: 'main', table_number: 1, open_seats: [3, 8] };
  const feederA = { id: 'a', table_number: 4, is_must_move: true, parent_game_id: 'main', move_target_game_id: 'main', open_seats: [],
    seats: [seat('a1', 2, 10, 'Ann'), seat('a2', 5, 40, 'Cal')] };
  const feederB = { id: 'b', table_number: 6, is_must_move: true, parent_game_id: 'main', move_target_game_id: 'main', open_seats: [],
    seats: [seat('b1', 1, 20, 'Bea'), seat('b2', 9, 50, 'Dee')] };
  const chain = [main, feederA, feederB];

  it('is one line across every feeder of the main game, longest seated first', () => {
    expect(feederList(chain, 'main').map(row => `${row.seat.player_name} T${row.table_number}`))
      .toEqual(['Ann T4', 'Bea T6', 'Cal T4', 'Dee T6']);
    expect(feederLists(chain).map(list => list.target.id)).toEqual(['main']);
  });

  it('keeps a feeder of a feeder on its own list', () => {
    const deeper = { id: 'c', table_number: 9, is_must_move: true, parent_game_id: 'a', move_target_game_id: 'a', seats: [seat('c1', 4, 5, 'Eve')] };
    const lists = feederLists([...chain, deeper]);
    expect(lists.map(list => [list.target.id, list.rows.map(row => row.seat.player_name)]))
      .toEqual([['main', ['Ann', 'Bea', 'Cal', 'Dee']], ['a', ['Eve']]]);
  });

  it('fills the open main seats from that one line, not one feeder at a time', () => {
    expect(planMustMoveChain({ chain }).map(step => `${step.player_name} T${step.from_table}>T${step.to_table} Seat ${step.to_seat}`))
      .toEqual(['Ann T4>T1 Seat 3', 'Bea T6>T1 Seat 8']);
  });
});

describe('the desk offers the merge where the dead end was', () => {
  const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  it('a running game that cannot be closed can be merged, from the close dialog and from Edit Game', () => {
    expect(read('src/components/commander/waitlist/CloseGameDialog.jsx')).toContain('Merge With Another Game');
    const edit = read('src/components/commander/waitlist/WaitlistSecondaryModals.jsx');
    expect(edit).toContain('Merge Game');
    expect(edit).toContain('Main Game');
    const desk = read('pages/commander/waitlist/desk.js');
    expect(desk).toMatch(/const\s+MergeGameDialog\s*=\s*dynamic\(/);
    expect(desk).toContain('/api/commander/waitlist/${merging ? \'merge-game\' : \'main-game\'}');
  });
  it('a rename is one transaction for the whole game, never a per-player edit, which is how the two lists were made', () => {
    const desk = read('pages/commander/waitlist/desk.js');
    const rename = desk.slice(desk.indexOf('const handleRenameGame'), desk.indexOf('ADD GAME'));
    expect(rename).toContain("'/api/commander/waitlist/rename-game'");
    expect(rename).not.toContain('/api/commander/waitlist/${entry.id}');
    expect(rename).not.toContain("method: 'PATCH'");
    expect(rename).toContain("if (plan.action === 'merge') return openMergeGame(editGame.oldLabel, 'merge', plan.label);");
    const edit = read('src/components/commander/waitlist/WaitlistSecondaryModals.jsx');
    expect(edit).toContain("disabled={busy || !editGame.gameType.trim() || !editGame.stakes.trim() || !isEnterableStaffPin(editGame.pin || '')}");
    expect(edit).not.toContain('readOnly={editGame.running}');
  });
  it('shows a game by the name the room gave it, in the dialog as on the card', () => {
    expect(mergePreview({ label: 'PLO2510 2/5', title: 'PLO 2/5/10', tables: [4], waiting: 0 }, { label: 'PL 2/5/10', tables: [], waiting: 3 }))
      .toMatchObject({ keepLabel: 'PLO2510 2/5', keepTitle: 'PLO 2/5/10', goneTitle: 'PL 2/5/10' });
    expect(read('pages/commander/waitlist/desk.js')).toContain('gameChoiceTitles(allGames.map(([label]) => label), venueGameTypes)');
  });
  it('carries no dash characters or emoji in the new files', () => {
    for (const file of ['src/components/commander/waitlist/MergeGameDialog.jsx', 'src/lib/commander/waitlistMerge.js',
      'pages/api/waitlist/merge-game.js', 'pages/api/waitlist/main-game.js',
      'supabase/migrations/20261223023747_commander_waitlist_merge_games.sql', 'tests/fixtures/waitlist-game-merge-proof.sql']) {
      expect(read(file)).not.toMatch(/[\u2012-\u2015]|\p{Extended_Pictographic}/u);
    }
  });
});
