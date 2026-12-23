/**
 * Undo a merge, who may merge, and the record a merge keeps (2026-12-22 follow-up).
 * The SQL itself is proved on PostgreSQL in
 * tests/fixtures/waitlist-name-lock-and-merge-undo-proof.sql.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import undoHandler from '../../pages/api/waitlist/undo-merge';
import mergeHandler from '../../pages/api/waitlist/merge-game';
import mainHandler from '../../pages/api/waitlist/main-game';
import { promiseLike } from './helpers/memoryDb';
import {
  DEFAULT_MERGE_ROLE_CHOICES, KNOWN_STAFF_ROLES, MERGE_ALWAYS_ROLES, MERGE_ROLE_CHOICES,
  chosenMergeRoles, cleanMergeRoles, loadMergeRoles, mergeRoleTitle, mergeRoles, mergeRolesError,
} from '../../src/lib/commander/waitlistMergeRoles';
import { SUPERVISOR_ROLES } from '../../src/lib/commander/roleGuard';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), guard: vi.fn(), signer: vi.fn(), settings: vi.fn() }));
const settingsTable = () => ({ select: () => ({ eq: () => ({ maybeSingle: () => mocks.settings() }) }) });
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ rpc: mocks.rpc, from: settingsTable }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { write: {}, read: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/auth', () => ({ guardWriteStaff: mocks.guard, guardStaff: mocks.guard, guardManager: mocks.guard }));
vi.mock('../../src/lib/commander/deskGameSigner', () => ({ requireDeskGameSigner: mocks.signer }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'fixture' }));

const key = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const mergeKey = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const merge = { from_game_type: 'plo2510', from_stakes: '2/5', into_game_type: 'PL', into_stakes: '2/5/10' };
async function call(handler, body, method = 'POST') {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler({ method, body: { request_id: key, ...body } }, res);
  return res;
}
const room = desk => mocks.settings.mockResolvedValue({ data: desk === undefined ? null : { desk_customization: desk }, error: null });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({ id: 'terminal', venue_id: 1996, role: 'owner' });
  mocks.signer.mockResolvedValue({ id: 'verified-signer', role: 'floor' });
  mocks.rpc.mockImplementation(() => promiseLike({ data: { undone: true, restored_waiting: 3 } }));
  room(undefined);
});

describe('POST /api/commander/waitlist/undo-merge', () => {
  it('binds the undo to the signed supervisor, the room, the merge and one stable request', async () => {
    const res = await call(undoHandler, { merge_request_id: mergeKey, staff_pin: '1234', staff_id: 'untrusted' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { undone: true, restored_waiting: 3 } });
    expect(mocks.rpc).toHaveBeenCalledWith('commander_waitlist_undo_merge', {
      p_venue: 1996, p_key: key, p_signer: 'verified-signer', p_merge_request: mergeKey,
    });
    expect(mocks.signer.mock.calls[0][0]).toMatchObject({ venueId: 1996, pin: '1234' });
  });

  it('refuses another room, a missing request or merge id and other methods before any PIN is checked', async () => {
    expect((await call(undoHandler, { merge_request_id: mergeKey, venue_id: 7 })).status).toHaveBeenCalledWith(403);
    expect((await call(undoHandler, { merge_request_id: mergeKey, request_id: 'nope' })).status).toHaveBeenCalledWith(400);
    expect((await call(undoHandler, { merge_request_id: 'nope' })).status).toHaveBeenCalledWith(400);
    expect((await call(undoHandler, {})).status).toHaveBeenCalledWith(400);
    expect((await call(undoHandler, { merge_request_id: mergeKey }, 'GET')).status).toHaveBeenCalledWith(405);
    expect(mocks.signer).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('needs the same PIN authority as the merge', async () => {
    mocks.signer.mockResolvedValue({ id: 'brush', role: 'brush' });
    expect((await call(undoHandler, { merge_request_id: mergeKey })).status).toHaveBeenCalledWith(403);
    mocks.signer.mockResolvedValue(null);
    await call(undoHandler, { merge_request_id: mergeKey });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['The lists changed after the merge. It can no longer be undone.', 'MERGE_CHANGED', 'The Lists Changed After The Merge. It Can No Longer Be Undone.'],
    ['The time to undo this merge has passed.', 'MERGE_UNDO_EXPIRED', 'The Time To Undo This Merge Has Passed.'],
    ['This merge was already undone.', 'MERGE_ALREADY_UNDONE', 'This Merge Was Already Undone.'],
  ])('answers "%s" as a 409 in staff wording', async (message, details, shown) => {
    mocks.rpc.mockImplementation(() => promiseLike({ error: { code: 'P0409', details, message } }));
    const res = await call(undoHandler, { merge_request_id: mergeKey });
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json.mock.calls[0][0].error).toEqual({ code: details, message: shown });
  });

  it('answers an unknown merge as 404 and an unexpected failure as a retryable 500', async () => {
    mocks.rpc.mockImplementation(() => promiseLike({ error: { code: 'P0404', message: 'That merge was not found. Refresh and try again.' } }));
    expect((await call(undoHandler, { merge_request_id: mergeKey })).status).toHaveBeenCalledWith(404);
    mocks.rpc.mockImplementation(() => promiseLike({ error: { code: '57014', message: 'canceling statement' } }));
    const res = await call(undoHandler, { merge_request_id: mergeKey });
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json.mock.calls[0][0].error).toBe('The Undo Could Not Be Confirmed. Retry With The Same Request.');
  });
});

describe('who may merge (desk_customization.mergeRoles)', () => {
  it('knows only the roles the role guard knows', () => {
    expect(KNOWN_STAFF_ROLES).toEqual(expect.arrayContaining(['owner', 'manager', 'admin', 'dualrate', 'floor', 'brush', 'cashier', 'gm', 'security', 'dealer']));
    expect(MERGE_ROLE_CHOICES).not.toEqual(expect.arrayContaining(MERGE_ALWAYS_ROLES));
    expect(cleanMergeRoles(['Floor', ' brush ', 'floor', 'owner'])).toEqual(MERGE_ROLE_CHOICES.filter(r => r === 'floor' || r === 'brush'));
    expect(cleanMergeRoles(['floor', 'janitor'])).toBeNull();
    expect(cleanMergeRoles(['floor', 7])).toBeNull();
    expect(cleanMergeRoles('floor')).toBeNull();
    expect(cleanMergeRoles(undefined)).toBeNull();
    expect(mergeRoleTitle('dualrate')).toBe('Dual Rate');
    expect(mergeRoleTitle('floor')).toBe('Floor');
  });

  it('defaults to the supervisor roles and always keeps owner and manager', () => {
    expect([...mergeRoles(undefined)].sort()).toEqual([...SUPERVISOR_ROLES].sort());
    expect([...mergeRoles({ mergeRoles: 'broken' })].sort()).toEqual([...SUPERVISOR_ROLES].sort());
    expect(chosenMergeRoles({})).toEqual([...DEFAULT_MERGE_ROLE_CHOICES]);
    expect(mergeRoles({ mergeRoles: [] })).toEqual(['owner', 'manager', 'admin']);
    expect(mergeRoles({ mergeRoles: ['brush'] })).toEqual(['owner', 'manager', 'admin', 'brush']);
  });

  it('is validated when the settings are saved', () => {
    expect(mergeRolesError(undefined)).toBeNull();
    expect(mergeRolesError(['floor', 'brush'])).toBeNull();
    expect(mergeRolesError(['janitor'])).toBe('Merge Roles Must Be A List Of Staff Roles');
    const settings = readFileSync('pages/api/settings.js', 'utf8');
    expect(settings).toContain('const mergeRolesErr = mergeRolesError(updates.desk_customization.mergeRoles);');
    expect(settings).toContain('if (mergeRolesErr) return mergeRolesErr;');
  });

  it('is read from the room, and a failed read is not guessed', async () => {
    room({ mergeRoles: ['brush'] });
    const db = { from: settingsTable };
    expect(await loadMergeRoles(db, 12)).toEqual(['owner', 'manager', 'admin', 'brush']);
    mocks.settings.mockResolvedValue({ data: null, error: { message: 'down' } });
    await expect(loadMergeRoles(db, 12)).rejects.toBeTruthy();
  });

  it.each([
    ['merge', mergeHandler, merge, 'commander_waitlist_merge_games'],
    ['main game', mainHandler, { game_type: 'NLH', stakes: '1/2', main_table: 1 }, 'commander_waitlist_assign_main_game'],
    ['undo', undoHandler, { merge_request_id: mergeKey }, 'commander_waitlist_undo_merge'],
  ])('%s follows the room: a brush the room allows may sign, a floor it removed may not, a manager always may', async (_name, handler, body, rpc) => {
    room({ mergeRoles: ['brush'] });
    mocks.signer.mockResolvedValue({ id: 'brush', role: 'brush' });
    expect((await call(handler, body)).status).toHaveBeenCalledWith(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith(rpc, expect.objectContaining({ p_signer: 'brush' }));
    mocks.rpc.mockClear();
    mocks.signer.mockResolvedValue({ id: 'floor', role: 'floor' });
    expect((await call(handler, body)).status).toHaveBeenCalledWith(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
    room({ mergeRoles: [] });
    mocks.signer.mockResolvedValue({ id: 'boss', role: 'manager' });
    expect((await call(handler, body)).status).toHaveBeenCalledWith(200);
  });

  it('does not sign anything when the room setting cannot be read', async () => {
    mocks.settings.mockResolvedValue({ data: null, error: { message: 'down' } });
    for (const [handler, body] of [[mergeHandler, merge], [undoHandler, { merge_request_id: mergeKey }]]) {
      expect((await call(handler, body)).status).toHaveBeenCalledWith(500);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('is a control in the desk settings dialog that saves with the rest of the dialog', () => {
    const modal = readFileSync('src/components/commander/waitlist/WaitlistSecondaryModals.jsx', 'utf8');
    expect(modal).toContain("update('mergeRoles', MERGE_ROLE_CHOICES");
    expect(modal).toContain('data-testid="merge-roles-settings"');
    expect(modal).toContain('Who May Merge Games');
    expect(modal).toContain('onClick={() => onSave(draft)}');
  });
});

describe('the merge keeps a record the undo can use', () => {
  const sql = readFileSync('supabase/migrations/20261223033117_commander_waitlist_name_lock_and_merge_undo.sql', 'utf8');
  const first = readFileSync('supabase/migrations/20261223023747_commander_waitlist_merge_games.sql', 'utf8');

  it('keeps the signature of the installed merge and adds request_id and undo_until to its answer', () => {
    const signature = /create or replace function public\.commander_waitlist_merge_games\(([\s\S]*?)\) returns jsonb/;
    expect(sql.match(signature)[1].replace(/\s+/g, ' ')).toBe(first.match(signature)[1].replace(/\s+/g, ' '));
    expect(sql).toContain("'request_id',p_key,'undo_until',undo_until");
    expect(sql).toContain("interval '10 minutes'");
  });

  it('stores the undo record in a table only the server role reads', () => {
    expect(sql).toMatch(/create table if not exists public\.commander_waitlist_merge_undo \(\s*venue_id integer not null,\s*request_id uuid not null,\s*created_at timestamptz not null default clock_timestamp\(\),\s*undone_at timestamptz,\s*snapshot jsonb not null,\s*primary key \(venue_id, request_id\)/);
    expect(sql).toContain('alter table public.commander_waitlist_merge_undo enable row level security;');
    expect(sql).toContain('revoke all on public.commander_waitlist_merge_undo from public, anon, authenticated, service_role;');
    expect(sql).toContain('grant select, insert, update on public.commander_waitlist_merge_undo to service_role;');
  });

  it('records each kind of row a merge changes', () => {
    for (const part of ['waitlist_before', 'waitlist_after', 'games_before', 'tables_before', 'links_before', 'links_after', 'board_before', 'board_after', 'closed_before']) {
      expect(sql, part).toContain(`'${part}'`);
    }
  });

  it('runs in the floor proof script right after the merge proof', () => {
    const script = readFileSync('scripts/ci/test-floor-operations.sh', 'utf8');
    expect(script.indexOf('waitlist-name-lock-and-merge-undo-proof.sql')).toBeGreaterThan(script.indexOf('merge_migration='));
    expect(script).toContain('20261223033117_commander_waitlist_name_lock_and_merge_undo.sql');
  });
});
