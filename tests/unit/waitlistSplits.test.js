/**
 * Split lists: entries tied to a game in play under another name
 * (GET /api/commander/waitlist/split-lists).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { splitLists } from '../../src/lib/commander/waitlistSplits';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, rateLimit: () => ({ ok: true }), provenCallerKey: () => null, LIMITS: { read: {}, write: {} } }));

const { default: handler } = await import('../../pages/api/waitlist/split-lists.js');

// The four lists found split at one room on 2026-12-22, in miniature.
const tables = [
  { id: 't1', venue_id: 12, table_number: 1, mode: 'cash', table_purpose: 'cash', tournament_id: null },
  { id: 't4', venue_id: 12, table_number: 4, mode: 'cash', table_purpose: 'cash', tournament_id: null },
  { id: 't6', venue_id: 12, table_number: 6, mode: 'cash', table_purpose: 'cash', tournament_id: null },
  { id: 't9', venue_id: 12, table_number: 9, mode: 'tournament', table_purpose: 'tournament', tournament_id: 'event' },
];
const games = [
  { id: 'g1', venue_id: 12, table_id: 't1', game_type: 'nlh12', stakes: '1/2', status: 'running' },
  { id: 'g4', venue_id: 12, table_id: 't4', game_type: 'plo2510', stakes: '2/5', status: 'running' },
  { id: 'g6', venue_id: 12, table_id: 't6', game_type: 'plo2510', stakes: '$2/$5', status: 'breaking' },
  { id: 'g-closed', venue_id: 12, table_id: 't6', game_type: 'stud', stakes: '5/10', status: 'closed' },
  { id: 'g-event', venue_id: 12, table_id: 't9', game_type: 'nlh', stakes: '1/2', status: 'running' },
];
const entry = (id, game_type, stakes, game_id, status = 'waiting') => ({ id, venue_id: 12, game_type, stakes, game_id, status });
const waitlist = [
  entry('a', 'pl', '2/5/10', 'g4'), entry('b', 'pl', '2/5/10', 'g4', 'called'), entry('c', 'PL', '$2/$5/$10', 'g6'),
  entry('d', 'nlh', '1/2', 'g1'),
  entry('ok', 'plo2510', '$2/$5', 'g4'),           // same game, another spelling
  entry('free', 'pl', '2/5/10', null),              // an interest list is not a split
  entry('seated', 'pl', '2/5/10', 'g4', 'seated'),  // no longer waiting
  entry('old', 'razz', '4/8', 'g-closed'),          // its game is over
  entry('event', 'plo', '1/2', 'g-event'),          // tournament tables are not desk lists
];

describe('splitLists', () => {
  it('groups live entries by the name they carry and the running game they are tied to', () => {
    expect(splitLists({ waitlist, games, tables })).toEqual([
      { from: { game_type: 'pl', stakes: '2/5/10', label: 'PL 2/5/10', waiting: 3 },
        into: { game_type: 'plo2510', stakes: '2/5', label: 'PLO2510 2/5', game_id: 'g4', table_numbers: [4, 6] } },
      { from: { game_type: 'nlh', stakes: '1/2', label: 'NLH 1/2', waiting: 1 },
        into: { game_type: 'nlh12', stakes: '1/2', label: 'NLH12 1/2', game_id: 'g1', table_numbers: [1] } },
    ]);
  });

  it('finds nothing in a room whose lists match their games, or with no rows at all', () => {
    expect(splitLists({ waitlist: waitlist.filter(w => ['ok', 'free', 'seated', 'old', 'event'].includes(w.id)), games, tables })).toEqual([]);
    expect(splitLists()).toEqual([]);
    expect(splitLists({ waitlist: [null, {}], games: [null], tables: [] })).toEqual([]);
  });
});

describe('GET /api/commander/waitlist/split-lists', () => {
  const FLOOR = staffRow('floor-a', 12, 'floor');
  const DEALER = staffRow('dealer-a', 12, 'dealer');
  const OTHER = staffRow('floor-b', 34, 'floor');
  beforeEach(() => {
    harness.reset({
      commander_staff: [FLOOR, DEALER, OTHER],
      commander_tables: tables.map(t => ({ ...t })),
      commander_games: games.map(g => ({ ...g })),
      commander_waitlist: waitlist.map(w => ({ ...w })),
    });
  });

  it('answers the desk roles of the room with its splits and writes nothing', async () => {
    const res = await call(handler, { query: { venue_id: '12' }, headers: await staffHeader(FLOOR) });
    expect(res.statusCode).toBe(200);
    expect(res.body.splits).toHaveLength(2);
    expect(res.body.data).toEqual({ venue_id: 12, splits: res.body.splits });
    expect(res.body.splits[0].from).toMatchObject({ label: 'PL 2/5/10', waiting: 3 });
    expect(harness.db.writes).toEqual([]);
  });

  it('refuses no session, a role that does not work the desk, another room and anything but GET', async () => {
    expect((await call(handler, { query: { venue_id: '12' } })).statusCode).toBe(401);
    expect((await call(handler, { query: { venue_id: '12' }, headers: await staffHeader(DEALER) })).statusCode).toBe(403);
    expect((await call(handler, { query: { venue_id: '12' }, headers: await staffHeader(OTHER) })).statusCode).toBe(403);
    expect((await call(handler, { query: { venue_id: 'x' }, headers: await staffHeader(FLOOR) })).statusCode).toBe(400);
    expect((await call(handler, { method: 'POST', headers: await staffHeader(FLOOR) })).statusCode).toBe(405);
  });
});
