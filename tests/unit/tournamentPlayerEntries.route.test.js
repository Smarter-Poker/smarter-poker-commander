/**
 * GET /api/commander/tournaments/player-entries (2026-12-17).
 * The real handler and the real auth.js over the in-memory database: staff
 * only, own venue only, matched by identity, never by name.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: handler, pickEntryPerTournament } = await import('../../pages/api/tournaments/player-entries.js');

const CASHIER = staffRow('cashier-a', 12, 'cashier');
const OTHER = staffRow('cashier-b', 99, 'cashier');
const M1 = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';
const M_OTHER_VENUE = '33333333-3333-4333-8333-333333333333';
const U1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const T1 = 'd1111111-1111-4111-8111-111111111111';
const T2 = 'd2222222-2222-4222-8222-222222222222';
const T3 = 'd3333333-3333-4333-8333-333333333333';
const T_OTHER = 'd9999999-9999-4999-8999-999999999999';

const entry = (id, tournament_id, over = {}) => ({
  id, tournament_id, status: 'registered', table_number: null, seat_number: null, addon_taken: false,
  player_id: null, player_name: 'John Smith', metadata: {}, registered_at: '2026-12-17T18:00:00Z', ...over,
});

function seed(entries) {
  harness.reset({
    commander_staff: [CASHIER, OTHER],
    commander_tournaments: [
      { id: T1, venue_id: 12 }, { id: T2, venue_id: 12 }, { id: T3, venue_id: 12 }, { id: T_OTHER, venue_id: 99 },
    ],
    commander_members: [
      { id: M1, venue_id: 12, user_id: U1 },
      { id: M2, venue_id: 12, user_id: null },
      { id: M_OTHER_VENUE, venue_id: 99, user_id: null },
    ],
    commander_tournament_entries: entries,
  });
}

const get = async (query, staff = CASHIER) => call(handler, { method: 'GET', query, headers: staff ? await staffHeader(staff) : {} });
const ALL = [T1, T2, T3, T_OTHER].join(',');

beforeEach(() => seed([]));

describe('tournaments/player-entries', () => {
  it('refuses a caller with no staff session, another venue, and anything but GET', async () => {
    expect((await get({ venue_id: 12, member_id: M1, tournament_ids: T1 }, null)).statusCode).toBe(401);
    const wrongVenue = await get({ venue_id: 99, member_id: M1, tournament_ids: T1 });
    expect(wrongVenue.statusCode).toBe(403);
    expect(wrongVenue.body.error.code).toBe('WRONG_VENUE');
    const post = await call(handler, { method: 'POST', query: { venue_id: 12 }, headers: await staffHeader(CASHIER) });
    expect(post.statusCode).toBe(405);
  });

  it('open=1 reads the open events of the room itself and names them (2026-12-18)', async () => {
    seed([entry('mine', T1, { metadata: { member_id: M1 } }), entry('done', T2, { metadata: { member_id: M1 } })]);
    const rows = harness.db.tables.commander_tournaments;
    Object.assign(rows.find((r) => r.id === T1), { name: 'Friday Open', status: 'registration' });
    Object.assign(rows.find((r) => r.id === T2), { name: 'Yesterday', status: 'completed' });
    Object.assign(rows.find((r) => r.id === T_OTHER), { name: 'Other Room', status: 'registration' });
    const res = await get({ venue_id: 12, member_id: M1, open: '1' });
    expect(res.body.data.tournaments).toEqual({ [T1]: { name: 'Friday Open', status: 'registration' } });
    expect(Object.keys(res.body.data.entries)).toEqual([T1]);
  });

  it('validates its parameters', async () => {
    expect((await get({ venue_id: 12, tournament_ids: T1 })).statusCode).toBe(400);
    expect((await get({ venue_id: 12, member_id: M1 })).statusCode).toBe(400);
    expect((await get({ venue_id: 12, member_id: 'x,metadata->>a.eq.b', tournament_ids: T1 })).statusCode).toBe(400);
    expect((await get({ venue_id: 12, member_id: M1, tournament_ids: `${T1},bad id)` })).statusCode).toBe(400);
    // 2026-12-17 (identity gaps): the cap was 100 while the dialog lists up
    // to 500 open tournaments, so the 101st onward was refused.
    const idList = (n) => Array.from({ length: n }, (_, i) => `t${i}`).join(',');
    expect((await get({ venue_id: 12, member_id: M1, tournament_ids: idList(101) })).statusCode).toBe(200);
    expect((await get({ venue_id: 12, member_id: M1, tournament_ids: idList(500) })).statusCode).toBe(200);
    expect((await get({ venue_id: 12, member_id: M1, tournament_ids: idList(501) })).statusCode).toBe(400);
  });

  it('250 tournaments: every one is checked, and no single read carries more than 100 ids', async () => {
    const hex = (i) => i.toString(16).padStart(12, '0');
    const ids = Array.from({ length: 250 }, (_, i) => `e0000000-0000-4000-8000-${hex(i + 1)}`);
    harness.reset({
      commander_staff: [CASHIER, OTHER],
      commander_tournaments: [
        ...ids.map((id) => ({ id, venue_id: 12 })),
        { id: T_OTHER, venue_id: 99 },
      ],
      commander_members: [{ id: M1, venue_id: 12, user_id: U1 }],
      commander_tournament_entries: [
        entry('first', ids[0], { metadata: { member_id: M1 }, status: 'active' }),
        entry('middle', ids[149], { player_id: U1 }),
        entry('last', ids[249], { metadata: { member_id: M1 }, status: 'eliminated' }),
        entry('other-venue', T_OTHER, { metadata: { member_id: M1 } }),
        entry('someone-else', ids[200], { metadata: { member_id: M2 } }),
      ],
    });
    // Record the size of every id list a read carries.
    const inLists = [];
    const from = harness.db.client.from;
    harness.db.client.from = (table) => {
      const query = from(table);
      const originalIn = query.in;
      query.in = (column, values) => {
        if (column === 'id' || column === 'tournament_id') inLists.push([table, column, values.length]);
        return originalIn(column, values);
      };
      return query;
    };
    const res = await get({ venue_id: 12, member_id: M1, tournament_ids: [...ids, T_OTHER].join(',') });
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.body.data.entries).sort()).toEqual([ids[0], ids[149], ids[249]].sort());
    expect(res.body.data.entries[ids[0]]).toMatchObject({ entry_id: 'first', status: 'active' });
    expect(res.body.data.entries[ids[149]].entry_id).toBe('middle');
    expect(res.body.data.entries[ids[249]]).toMatchObject({ entry_id: 'last', status: 'eliminated' });
    expect(Math.max(...inLists.map(([, , size]) => size))).toBeLessThanOrEqual(100);
    // 251 requested ids: three scope reads. 250 belong to this venue: three
    // chunks, each read once by account and once by member card.
    expect(inLists.filter(([table]) => table === 'commander_tournaments').map(([, , size]) => size)).toEqual([100, 100, 51]);
    expect(inLists.filter(([table]) => table === 'commander_tournament_entries').map(([, , size]) => size).sort((x, y) => y - x))
      .toEqual([100, 100, 100, 100, 50, 50]);
  });

  it('finds a member by the card id on the entry and by the linked account, keyed by tournament', async () => {
    seed([
      entry('e1', T1, { metadata: { member_id: M1 }, status: 'active', table_number: 4, seat_number: 7, addon_taken: true }),
      entry('e2', T2, { player_id: U1, status: 'registered' }),
      entry('e3', T3, { metadata: { member_id: M2 } }),
    ]);
    const res = await get({ venue_id: 12, member_id: M1, tournament_ids: ALL });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true, data: { entries: {
      [T1]: { entry_id: 'e1', status: 'active', table_number: 4, seat_number: 7, addon_taken: true, rebuy_count: 0 },
      [T2]: { entry_id: 'e2', status: 'registered', table_number: null, seat_number: null, addon_taken: false, rebuy_count: 0 },
    } } });
  });

  it('never matches by name: a same-named entry with another identity is not returned', async () => {
    seed([
      entry('stranger', T1, { player_name: 'Ada Lovelace', metadata: { member_id: M2 } }),
      entry('walkup', T2, { player_name: 'Ada Lovelace' }),
    ]);
    const res = await get({ venue_id: 12, member_id: M1, player_name: 'Ada Lovelace', tournament_ids: ALL });
    expect(res.body.data.entries).toEqual({});
  });

  it("ignores another venue's tournaments and another venue's member card", async () => {
    seed([
      entry('theirs', T_OTHER, { metadata: { member_id: M1 }, player_id: U1 }),
      entry('foreign-card', T1, { metadata: { member_id: M_OTHER_VENUE } }),
    ]);
    expect((await get({ venue_id: 12, member_id: M1, tournament_ids: ALL })).body.data.entries).toEqual({});
    expect((await get({ venue_id: 12, member_id: M_OTHER_VENUE, tournament_ids: ALL })).body.data.entries).toEqual({});
    expect((await get({ venue_id: 12, member_id: M1, tournament_ids: T_OTHER })).body.data.entries).toEqual({});
  });

  it('works from a platform account alone, and an id that is not an account matches nothing', async () => {
    seed([entry('e2', T2, { player_id: U1 })]);
    expect(Object.keys((await get({ venue_id: 12, player_id: U1, tournament_ids: ALL })).body.data.entries)).toEqual([T2]);
    expect((await get({ venue_id: 12, member_id: 'wl-77', tournament_ids: ALL })).body.data.entries).toEqual({});
  });

  it('prefers the live entry, falls back to the newest eliminated one, and drops cancelled and voided', async () => {
    seed([
      entry('bust-old', T1, { metadata: { member_id: M1 }, status: 'eliminated', registered_at: '2026-12-17T17:00:00Z' }),
      entry('live', T1, { metadata: { member_id: M1 }, status: 'seated', registered_at: '2026-12-17T19:00:00Z' }),
      entry('bust-1', T2, { metadata: { member_id: M1 }, status: 'eliminated', registered_at: '2026-12-17T17:00:00Z' }),
      entry('bust-2', T2, { metadata: { member_id: M1 }, status: 'eliminated', registered_at: '2026-12-17T20:00:00Z' }),
      entry('gone', T3, { metadata: { member_id: M1 }, status: 'cancelled' }),
      entry('void', T3, { player_id: U1, status: 'voided' }),
    ]);
    const { entries } = (await get({ venue_id: 12, member_id: M1, tournament_ids: ALL })).body.data;
    expect(entries[T1].entry_id).toBe('live');
    expect(entries[T2]).toMatchObject({ entry_id: 'bust-2', status: 'eliminated' });
    expect(entries).not.toHaveProperty(T3);
  });

  it('an entry found both ways is one entry', () => {
    const row = entry('e1', T1, { status: 'active' });
    expect(pickEntryPerTournament([row, { ...row }])).toEqual({ [T1]: { entry_id: 'e1', status: 'active', table_number: null, seat_number: null, addon_taken: false, rebuy_count: 0 } });
    expect(pickEntryPerTournament([])).toEqual({});
  });
});
