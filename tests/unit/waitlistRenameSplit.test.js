/**
 * Renaming a desk game everywhere at once, and splitting one table of a game
 * out as its own game (2026-12-22 waitlist desk follow-up).
 *
 * Before: Edit Game renamed only the waiting entries of a column, which split
 * a running game from its own table; the desk then locked a running game's
 * name. The rename now happens in one transaction
 * (commander_waitlist_rename_game) and the reverse of a merge exists
 * (commander_waitlist_split_table). The database behaviour is proved by
 * tests/fixtures/waitlist-game-rename-split-proof.sql; this pins the routes
 * and the pure rules the desk reads.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import renameHandler from '../../pages/api/waitlist/rename-game';
import splitHandler from '../../pages/api/waitlist/split-table';
import { promiseLike } from './helpers/memoryDb';
import { readGameName, readTableNumber, renamePlan, splitBody, splitChoices } from '../../src/lib/commander/waitlistRename';
import { floorErrorMessage, FLOOR_ERROR_FALLBACK } from '../../src/lib/commander/floorErrorMessage';
import { SATIN_DIALOG_IDS } from '../../src/components/commander/shared/staffRouteRegistry';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), guard: vi.fn(), signer: vi.fn() }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { write: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/auth', () => ({ guardWriteStaff: mocks.guard }));
vi.mock('../../src/lib/commander/deskGameSigner', () => ({ requireDeskGameSigner: mocks.signer }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'fixture' }));

const key = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const rename = { game_type: ' plo ', stakes: ' 2/5 ', new_game_type: 'plo2510', new_stakes: '2/5' };
const split = { table_number: 4, new_game_type: 'plo5', new_stakes: ' 5/10 ' };
async function call(handler, body, method = 'POST') {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler({ method, body: { request_id: key, ...body } }, res);
  return res;
}
const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({ id: 'terminal', venue_id: 1996, role: 'owner' });
  mocks.signer.mockResolvedValue({ id: 'verified-signer', role: 'floor' });
  mocks.rpc.mockImplementation(() => promiseLike({ data: { label: 'PLO2510 2/5', renamed_waiting: 3, renamed_tables: 1 } }));
});

describe('POST /waitlist/rename-game', () => {
  it('binds the rename to the signed supervisor, the room and one stable request', async () => {
    const res = await call(renameHandler, { ...rename, staff_id: 'untrusted' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mocks.rpc).toHaveBeenCalledWith('commander_waitlist_rename_game', {
      p_venue: 1996, p_key: key, p_signer: 'verified-signer',
      p_type: 'PLO', p_stakes: '2/5', p_new_type: 'PLO2510', p_new_stakes: '2/5', p_new_label: 'PLO2510 2/5',
    });
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { label: 'PLO2510 2/5', renamed_waiting: 3, renamed_tables: 1 } });
  });

  it('sends free-form stakes with the explicit separator the board parses back', async () => {
    await call(renameHandler, { ...rename, new_game_type: 'mixed game', new_stakes: 'Spread Limit' });
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_new_type: 'MIXED GAME', p_new_stakes: 'Spread Limit', p_new_label: 'MIXED GAME::Spread Limit' });
  });

  it('lets the same game be respelled, and refuses a name that did not change at all', async () => {
    expect((await call(renameHandler, { ...rename, new_game_type: 'PLO', new_stakes: '$2/$5' })).status).toHaveBeenCalledWith(200);
    mocks.rpc.mockClear();
    expect((await call(renameHandler, { ...rename, new_game_type: 'plo', new_stakes: '2/5' })).status).toHaveBeenCalledWith(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('refuses another room, a bad request and a missing name before any PIN is checked', async () => {
    expect((await call(renameHandler, { ...rename, venue_id: 7 })).status).toHaveBeenCalledWith(403);
    expect((await call(renameHandler, { ...rename, request_id: '' })).status).toHaveBeenCalledWith(400);
    expect((await call(renameHandler, { ...rename, stakes: undefined })).status).toHaveBeenCalledWith(400);
    expect((await call(renameHandler, { ...rename, new_game_type: '  ' })).status).toHaveBeenCalledWith(400);
    expect((await call(renameHandler, { ...rename, new_stakes: '' })).status).toHaveBeenCalledWith(400);
    expect((await call(renameHandler, { ...rename, new_game_type: 'A::B' })).status).toHaveBeenCalledWith(400);
    expect((await call(renameHandler, rename, 'GET')).status).toHaveBeenCalledWith(405);
    expect(mocks.signer).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('needs a supervisor PIN: a brush can run the list but cannot rename a game in play', async () => {
    mocks.signer.mockResolvedValue({ id: 'brush', role: 'brush' });
    expect((await call(renameHandler, rename)).status).toHaveBeenCalledWith(403);
    mocks.signer.mockResolvedValue(null);
    await call(renameHandler, rename);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('answers a refusal in staff wording: a name in use is a merge, a type outside the catalog is named', async () => {
    mocks.rpc.mockImplementation(() => promiseLike({ error: { code: 'P0409', details: 'GAME_NAME_IN_USE',
      message: 'That game is already on the board. Merge the two games instead.' } }));
    const taken = await call(renameHandler, rename);
    expect(taken.status).toHaveBeenCalledWith(409);
    expect(taken.json).toHaveBeenCalledWith({ success: false, error: { code: 'GAME_NAME_IN_USE',
      message: 'That Game Is Already On The Board. Merge The Two Games Instead.' } });
    mocks.rpc.mockImplementation(() => promiseLike({ error: { code: '23514', message: 'Choose a game from this room’s catalog.' } }));
    const outside = await call(renameHandler, rename);
    expect(outside.status).toHaveBeenCalledWith(403);
    expect(outside.json.mock.calls[0][0].error.message).toBe('A New Name For A Running Game Needs A Manager PIN.');
    mocks.rpc.mockImplementation(() => promiseLike({ error: { code: 'XX000', message: 'boom' } }));
    expect((await call(renameHandler, rename)).status).toHaveBeenCalledWith(500);
  });
});

describe('POST /waitlist/split-table', () => {
  it('binds the split to the signed supervisor, the table and one stable request', async () => {
    const res = await call(splitHandler, { ...split, staff_id: 'untrusted' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mocks.rpc).toHaveBeenCalledWith('commander_waitlist_split_table', {
      p_venue: 1996, p_key: key, p_signer: 'verified-signer', p_table: 4,
      p_new_type: 'PLO5', p_new_stakes: '5/10', p_new_label: 'PLO5 5/10',
    });
  });

  it('refuses another room, a bad table and a missing name before any PIN is checked', async () => {
    expect((await call(splitHandler, { ...split, venue_id: 7 })).status).toHaveBeenCalledWith(403);
    expect((await call(splitHandler, { ...split, request_id: 'nope' })).status).toHaveBeenCalledWith(400);
    for (const table of ['4', 0, -1, 4.5, null, undefined]) {
      expect((await call(splitHandler, { ...split, table_number: table })).status).toHaveBeenCalledWith(400);
    }
    expect((await call(splitHandler, { ...split, new_stakes: undefined })).status).toHaveBeenCalledWith(400);
    expect((await call(splitHandler, split, 'DELETE')).status).toHaveBeenCalledWith(405);
    expect(mocks.signer).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('needs a supervisor PIN, and answers the database refusals in staff wording', async () => {
    mocks.signer.mockResolvedValue({ id: 'brush', role: 'brush' });
    expect((await call(splitHandler, split)).status).toHaveBeenCalledWith(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.signer.mockResolvedValue({ id: 'verified-signer', role: 'manager' });
    mocks.rpc.mockImplementation(() => promiseLike({ error: { code: 'P0409', details: 'SPLIT_NEEDS_TWO_TABLES',
      message: 'This game runs on one table. Rename the game instead.' } }));
    const res = await call(splitHandler, split);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: { code: 'SPLIT_NEEDS_TWO_TABLES',
      message: 'This Game Runs On One Table. Rename The Game Instead.' } });
  });
});

describe('the rules the desk reads', () => {
  it('reads a game name from a body: trimmed, capitals, both parts required', () => {
    expect(readGameName(' big  o ', ' $1/$3 ')).toEqual({ type: 'BIG O', stakes: '$1/$3' });
    for (const bad of [[null, '1/3'], ['NLH', null], ['', '1/3'], ['NLH', ' '], ['NLH::X', '1/3'], ['N'.repeat(61), '1/3']]) {
      expect(readGameName(...bad)).toBeNull();
    }
    expect(readTableNumber(4)).toBe(4);
    for (const bad of ['4', 0, 1.5, NaN, null, undefined]) expect(readTableNumber(bad)).toBeNull();
  });

  it('Edit Game: nothing changed, a rename, or a name that is another game on the desk (a merge)', () => {
    const columns = [{ label: 'PLO 2/5' }, { label: 'PL 2/5/10' }, { label: 'NLH 1/3' }];
    expect(renamePlan('PLO 2/5', 'plo', '2/5', columns)).toEqual({ action: 'none' });
    expect(renamePlan('PLO 2/5', 'PLO2510', '2/5', columns)).toEqual({ action: 'rename', label: 'PLO2510 2/5',
      body: { game_type: 'PLO', stakes: '2/5', new_game_type: 'PLO2510', new_stakes: '2/5' } });
    expect(renamePlan('PLO 2/5', 'pl', '$2/$5/$10', columns)).toEqual({ action: 'merge', label: 'PL 2/5/10' });
    // The same game spelled another way is a rename of itself, never a merge with itself.
    expect(renamePlan('PLO 2/5', 'PLO', '$2/$5', columns).action).toBe('rename');
    expect(renamePlan('PLO 2/5', '', '2/5', columns)).toEqual({ action: 'invalid' });
  });

  it('Split Table offers the room game list, less the game itself and every game already on the desk', () => {
    const catalog = [
      { name: 'PLO 2/5/10', short_code: 'PLO2510', stakes: '2/5', is_active: true },
      { name: 'No Limit 1/3', short_code: 'NLH', stakes: '1/3' },
      { name: 'Big O', short_code: 'BIG O', stakes: '$5/$5' },
      { name: 'Retired', short_code: 'OLD', stakes: '1/2', is_active: false },
      { name: 'No Stakes', short_code: 'NS', stakes: '' },
      { name: 'Big O Again', short_code: 'big_o', stakes: '5/5' },
    ];
    expect(splitChoices({ label: 'NLH 1/3' }, catalog, ['PLO2510 $2/$5'])).toEqual([
      { label: 'BIG O $5/$5', title: 'Big O', gameType: 'BIG O', stakes: '$5/$5' },
    ]);
    expect(splitChoices({ label: 'NLH 1/3' }, null)).toEqual([]);
    expect(splitBody({ table: 4, gameType: 'plo5', stakes: ' 5/10 ' })).toEqual({ table_number: 4, new_game_type: 'PLO5', new_stakes: '5/10' });
    expect(splitBody({ table: '4', gameType: 'plo5', stakes: '5/10' })).toBeNull();
  });

  it('every refusal the two functions raise has staff wording', () => {
    const sql = read('supabase/migrations/20261223054312_commander_waitlist_rename_and_split.sql');
    const raised = [...sql.matchAll(/errcode='(P04\d\d)',message='([^']+)'/g)];
    expect(raised.length).toBeGreaterThan(12);
    for (const [, code, message] of raised) {
      expect(['P0400', 'P0403', 'P0404', 'P0409']).toContain(code);
      expect(floorErrorMessage(message), message).not.toBe(FLOOR_ERROR_FALLBACK);
    }
    expect(sql).not.toMatch(/40001/);
  });

  it('the migration follows the shared database laws and the dialog is registered', () => {
    const sql = read('supabase/migrations/20261223054312_commander_waitlist_rename_and_split.sql');
    expect(sql.split('\n')[0]).toMatch(/^-- @live-proof: \(/);
    expect(sql).toContain("set local lock_timeout = '2s';");
    expect(sql).toContain("set local statement_timeout = '10s';");
    for (const fn of ['commander_waitlist_rename_game', 'commander_waitlist_split_table', 'commander_waitlist_game_spelling']) {
      expect(sql).toMatch(new RegExp(`create or replace function public\\.${fn}\\(`));
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public,anon,authenticated;`));
      expect(sql).toMatch(new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role;`));
    }
    expect((sql.match(/set search_path = public,pg_temp/g) || []).length).toBe(3);
    expect(SATIN_DIALOG_IDS['waitlist-split-table']).toBe('src/components/commander/waitlist/SplitTableDialog.jsx');
    expect(read('src/components/commander/waitlist/SplitTableDialog.jsx')).toContain('id="waitlist-split-table"');
    expect(read('scripts/ci/test-floor-operations.sh')).toContain('tests/fixtures/waitlist-game-rename-split-proof.sql');
  });

  it('carries no dash characters, emoji or yellow in the new files', () => {
    for (const file of ['src/components/commander/waitlist/SplitTableDialog.jsx', 'src/lib/commander/waitlistRename.js',
      'pages/api/waitlist/rename-game.js', 'pages/api/waitlist/split-table.js',
      'supabase/migrations/20261223054312_commander_waitlist_rename_and_split.sql', 'tests/fixtures/waitlist-game-rename-split-proof.sql']) {
      expect(read(file), file).not.toMatch(/[\u2012-\u2015]|\p{Extended_Pictographic}/u);
      expect(read(file), file).not.toMatch(/yellow|gold|amber|#(?:ff[c-f][0-9a-f][0-7][0-9a-f]|fbbf24|f59e0b|facc15|eab308)\b/i);
    }
  });
});
