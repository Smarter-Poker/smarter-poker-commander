/**
 * Moved players arrive unverified and the tablets hear about it (2026-12-23).
 *
 * The real handlers over the in-memory database. Each case seats a player the
 * dealer has already checked, moves them through one route and reads the row
 * the new table's tablet will show, and the broadcasts that were sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', async (actual) => ({ ...await actual(), applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => undefined) }));

const route = async (path) => (path.startsWith('entries/')
  ? await import(`../../pages/api/tournaments/[id]/entries/[entryId]/${path.split('/').pop()}.js`)
  : await import(`../../pages/api/tournaments/[id]/${path}.js`)).default;
const { extractEntryVerificationFields } = await import('../../src/lib/commander/tableTabletAuth');

const V = 71;
const T = '11111111-1111-4111-8111-111111111171';
const E = (n) => `eeeeeeee-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const TD = staffRow('a0000000-0000-4000-8000-000000000071', V, 'manager');
const checked = { verified_at: '2026-12-23T01:00:00.000Z', verified_by: 'Table 1 Tablet', verified_by_staff_id: null, verified_method: 'dealer_tap', absent_marked_at: 'x' };
const player = (n, table, seat, extra = {}) => ({
  id: E(n), tournament_id: T, player_id: null, player_name: `Player ${n}`, status: 'active', table_number: table, seat_number: seat,
  current_chips: 1000 * n, rebuy_count: 0, metadata: { ...checked }, registered_at: `2026-12-23T00:00:${String(n).padStart(2, '0')}Z`, ...extra,
});
const table = (n, extra = {}) => ({ id: `table-${n}`, venue_id: V, tournament_id: T, table_number: n, max_seats: 9, mode: 'tournament', table_purpose: 'tournament', status: 'in_use', ...extra });

let sent;
function seed({ entries, tables = [table(1), table(2)], event = {} }) {
  const db = harness.reset({
    commander_staff: [TD],
    commander_tournaments: [{
      id: T, venue_id: V, name: 'Nightly', status: 'running', buyin_amount: 100, buyin_fee: 20, starting_chips: 20000, current_level: 5,
      rebuy_end_level: 2, late_registration_levels: 2, tournament_type: 'freezeout', updated_at: '2026-12-23T00:00:00.000Z',
      blind_structure: Array.from({ length: 12 }, (_, i) => ({ level: i + 1, small_blind: 100, big_blind: 200, duration: 20 })),
      settings: { clock_state: { isRunning: true, levelStartedAt: '2026-12-23T00:00:00.000Z' } }, ...event,
    }],
    commander_tables: tables,
    commander_tournament_entries: entries,
    commander_venue_settings: [{ venue_id: V, desk_customization: {}, updated_at: '2026-12-23T00:00:00.000Z' }],
    poker_venues: [{ id: V, name: 'Room' }],
    commander_print_jobs: [], commander_table_seats: [],
  });
  db.liveSeatIndex = true;
  const clockWrite = (a) => {
    const row = db.tables.commander_tournaments.find((t) => t.id === a.p_tournament_id);
    row.settings = { ...row.settings, clock_state: a.p_clock_state };
    Object.assign(row, a.p_updates || {});
    return { data: { ...row }, error: null };
  };
  db.rpcHandlers.commander_clock_write = clockWrite;
  db.rpcHandlers.commander_record_clock_correction = clockWrite;
  // First open chair on the least occupied table, as the database function picks it.
  db.rpcHandlers.commander_claim_open_seat = (a) => {
    const rows = db.tables.commander_tournament_entries;
    const me = rows.find((e) => e.id === a.p_entry_id);
    if (!me || (a.p_expected_status && me.status !== a.p_expected_status)) return { data: [], error: null };
    const at = (t) => rows.filter((e) => e.id !== me.id && e.table_number === t && ['registered', 'seated', 'active'].includes(e.status));
    const open = db.tables.commander_tables.filter((t) => t.tournament_id === T).sort((x, y) => at(x.table_number).length - at(y.table_number).length || x.table_number - y.table_number);
    for (const t of open) {
      const taken = new Set(at(t.table_number).map((e) => e.seat_number));
      for (let s = 1; s <= t.max_seats; s += 1) {
        if (taken.has(s)) continue;
        Object.assign(me, { table_number: t.table_number, seat_number: s, status: me.status === 'active' ? 'active' : 'seated', current_chips: me.current_chips || 20000 });
        return { data: [{ table_number: t.table_number, seat_number: s }], error: null };
      }
    }
    return { data: [], error: null };
  };
  return db;
}
const row = (n) => harness.db.tables.commander_tournament_entries.find((e) => e.id === E(n));
const post = async (path, body, { method = 'POST', query = {} } = {}) => call(await route(path), { method, query: { id: T, ...query }, headers: await staffHeader(TD), body });
const toldTables = () => [...new Set(sent.map((p) => p.table_number))].sort((a, b) => a - b);

function expectArrival(n, { from, to }) {
  const r = row(n);
  expect(extractEntryVerificationFields(r), `player ${n}`).toMatchObject({ verified: false, pending_verification: true, status: 'seated' });
  for (const key of ['verified_by', 'verified_method', 'absent_marked_at']) expect(r.metadata[key], key).toBeUndefined();
  expect(r.metadata.incoming_move).toMatchObject({ from_table: from[0], from_seat: from[1], to_table: r.table_number, to_seat: r.seat_number, verified_at: null });
  if (to) expect([r.table_number, r.seat_number]).toEqual(to);
}

beforeEach(() => {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (String(url).includes('/realtime/v1/api/broadcast')) sent.push(...JSON.parse(init.body).messages.map((m) => m.payload));
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('a player sent to another table waits for that dealer', () => {
  it('Move Player', async () => {
    seed({ entries: [player(1, 1, 3), player(2, 2, 1)] });
    expect((await post('move-player', { entry_id: E(1), to_table: 2, to_seat: 5 })).statusCode).toBe(200);
    expectArrival(1, { from: [1, 3], to: [2, 5] });
    expect(toldTables()).toEqual([1, 2]);
  });

  it('Seat Change, and a change of seat at the same table keeps the check', async () => {
    seed({ entries: [player(1, 1, 3), player(2, 1, 4)] });
    expect((await post('entries/[entryId]/seat', { table_number: 2, seat_number: 6 }, { method: 'PUT', query: { entryId: E(1) } })).statusCode).toBe(200);
    expectArrival(1, { from: [1, 3], to: [2, 6] });
    expect((await post('entries/[entryId]/seat', { table_number: 1, seat_number: 9 }, { method: 'PUT', query: { entryId: E(2) } })).statusCode).toBe(200);
    expect(extractEntryVerificationFields(row(2))).toMatchObject({ verified: true, status: 'active' });
    expect(row(2).metadata.incoming_move).toBeUndefined();
  });

  it('Balance', async () => {
    seed({ entries: [player(1, 1, 3), player(2, 1, 4), player(3, 2, 1)] });
    const res = await post('balance-execute', { moves: [{ entry_id: E(1), to_table: 2, to_seat: 2 }] });
    expect(res.body).toMatchObject({ success: true, data: { executed: 1 } });
    expectArrival(1, { from: [1, 3], to: [2, 2] });
    expect(toldTables()).toEqual([1, 2]);
  });

  it('Break Table', async () => {
    seed({ entries: [player(1, 1, 3), player(2, 2, 1)] });
    const res = await post('break-table', { table_number: 1, assignments: [{ entry_id: E(1), to_table: 2, to_seat: 7 }], send_slips: false });
    expect(res.body.success).toBe(true);
    expectArrival(1, { from: [1, 3], to: [2, 7] });
    expect(toldTables()).toEqual([1, 2]);
  });

  it('Auto-Break, run by the Director', async () => {
    seed({ entries: [player(1, 1, 3), player(2, 2, 1)] });
    const res = await post('auto-break', { break_table: 1, assignments: [{ entry_id: E(1), to_table: 2, to_seat: 7 }] });
    expect(res.body.success).toBe(true);
    expectArrival(1, { from: [1, 3], to: [2, 7] });
    expect(toldTables()).toEqual([1, 2]);
  });

  it('Auto-Break, run by the clock when the level changes', async () => {
    seed({ entries: [player(1, 1, 3), player(2, 2, 1), player(3, 2, 2)] });
    const res = await post('clock', { action: 'next_level' });
    expect(res.statusCode).toBe(200);
    expect(row(1).table_number).toBe(2);
    expectArrival(1, { from: [1, 3] });
    expect(sent.filter((p) => p.reason === 'auto_table_break').map((p) => p.table_number).sort()).toEqual([1, 2]);
  });

  it('an automatic break does not undo a dealer who checked the player first', async () => {
    const db = seed({ entries: [player(1, 1, 3), player(2, 2, 1), player(3, 2, 2)] });
    // The new dealer taps Verify the moment the shared module has moved them.
    const from = db.client.from;
    db.client.from = (name) => {
      const b = from(name);
      const update = b.update;
      b.update = (payload) => {
        if (name === 'commander_tables') Object.assign(row(1), { status: 'active', metadata: { ...row(1).metadata, verified_at: '2099-01-01T00:00:00.000Z', verified_by: 'Table 2 Tablet' } });
        return update(payload);
      };
      return b;
    };
    const { checkAndExecuteAutoBreak } = await import('../../src/lib/commander/tournamentAutoBreak');
    const result = await checkAndExecuteAutoBreak(T, { ...db.tables.commander_tournaments[0] });
    expect(result.moves).toHaveLength(1);
    expect(extractEntryVerificationFields(row(1))).toMatchObject({ verified: true, verified_by: 'Table 2 Tablet' });
  });

  it('Final Table: arrivals wait, players who only change seat stay checked, and no chair is lost', async () => {
    // By chips: 4 (seat 1), 3 (seat 2), 2, 1. Players 2 and 4 swap over on table 1.
    seed({ entries: [player(1, 2, 1), player(2, 1, 1), player(3, 2, 2), player(4, 1, 3)] });
    const res = await post('final-table', { final_table_number: 1 });
    expect(res.body.success).toBe(true);
    expect([4, 3, 2, 1].map((n) => [row(n).table_number, row(n).seat_number])).toEqual([[1, 1], [1, 2], [1, 3], [1, 4]]);
    expectArrival(1, { from: [2, 1] });
    expectArrival(3, { from: [2, 2] });
    expect(extractEntryVerificationFields(row(2)).verified).toBe(true);
    expect(extractEntryVerificationFields(row(4)).verified).toBe(true);
    expect(toldTables()).toEqual([1, 2]);
  });

  it('Resume Day: yesterday\'s check does not count today', async () => {
    seed({
      entries: [player(1, null, null, { status: 'bagged' }), player(2, null, null, { status: 'bagged' })],
      event: { status: 'paused', is_multi_day: true, total_days: 2, current_day: 1 },
    });
    const res = await post('resume-day', {});
    expect(res.body.success).toBe(true);
    for (const n of [1, 2]) expect(extractEntryVerificationFields(row(n))).toMatchObject({ verified: false, status: 'seated' });
    expect(toldTables()).toEqual([1, 2]);
  });

  it('Seat Conflicts: the player who has to move is checked again', async () => {
    const db = seed({ entries: [player(1, 1, 3), player(2, 1, 3)] });
    db.liveSeatIndex = false;
    const res = await post('seat-conflicts', { action: 'resolve_all' });
    expect(res.body.success).toBe(true);
    expectArrival(2, { from: [1, 3] });
    expect(extractEntryVerificationFields(row(1)).verified).toBe(true);
    expect(toldTables()).toEqual([1, 2]);
  });

  it('Seat Draw: a drawn chair is not a checked one', async () => {
    seed({ entries: [player(1, null, null), player(2, 1, 1)] });
    expect((await post('seat-draw', {})).statusCode).toBe(200);
    expect(extractEntryVerificationFields(row(1))).toMatchObject({ verified: false, status: 'seated' });
  });

  it('Undo Bust: back in their own chair they stay checked, in another one they are an arrival', async () => {
    const busted = (n, extra) => player(n, null, null, { status: 'eliminated', finish_position: 5, current_chips: 0, metadata: { ...checked, chips_at_bust: 500, seat_at_bust: { table: 1, seat: 3 } }, ...extra });
    seed({ entries: [busted(1), player(2, 2, 1)] });
    expect((await post('entries/[entryId]/restore', {}, { query: { entryId: E(1) } })).statusCode).toBe(200);
    expect([row(1).table_number, row(1).seat_number]).toEqual([1, 3]);
    expect(extractEntryVerificationFields(row(1)).verified).toBe(true);
    expect(toldTables()).toEqual([1]);

    sent = [];
    seed({ entries: [busted(1), player(2, 1, 3)] });
    expect((await post('entries/[entryId]/restore', {}, { query: { entryId: E(1) } })).statusCode).toBe(200);
    expectArrival(1, { from: [1, 3] });
    expect(toldTables()).toEqual([row(1).table_number]);
  });
});

describe('the tablets hear about tables too', () => {
  it('assigning and releasing', async () => {
    seed({ entries: [], tables: [table(1), table(4, { tournament_id: null, mode: 'inactive', table_purpose: null, status: 'available' })] });
    expect((await post('tables', { table_numbers: [4] })).body.success).toBe(true);
    expect(toldTables()).toEqual([4]);
    sent = [];
    expect((await post('tables', { table_numbers: [1] }, { method: 'DELETE' })).body.success).toBe(true);
    expect(toldTables()).toEqual([1]);
  });

  it('bagging the day', async () => {
    seed({ entries: [player(1, 1, 1), player(2, 2, 2)], event: { is_multi_day: true, total_days: 2, current_day: 1 } });
    expect((await post('bag-and-tag', {})).body.success).toBe(true);
    expect(toldTables()).toEqual([1, 2]);
  });
});

describe('two presses, one result', () => {
  /** Another request finishes between this one's read and its writes. */
  const beforeFirst = (status, change) => {
    const db = harness.db;
    const from = db.client.from;
    let done = false;
    db.client.from = (name) => {
      const b = from(name);
      const update = b.update;
      b.update = (payload) => {
        if (!done && name === 'commander_tournament_entries' && payload.status === status) { done = true; change(); }
        return update(payload);
      };
      return b;
    };
  };

  it('Resume Day prints a card only for the chair this request gave', async () => {
    const db = seed({ entries: [player(1, null, null, { status: 'bagged' }), player(2, null, null, { status: 'bagged' })], event: { status: 'paused', is_multi_day: true, total_days: 2, current_day: 1 } });
    // Table 3 is not in this draw: a random draw of the same chair for Player 2 failed 1 run in 18.
    beforeFirst('seated', () => Object.assign(row(1), { status: 'seated', table_number: 3, seat_number: 9 }));
    const res = await post('resume-day', {});
    expect(res.body.success).toBe(false);
    expect(res.body.data).toMatchObject({ players_returned: 1, players_failed: 1 });
    expect(db.tables.commander_print_jobs.flatMap((j) => j.payload.receipts).map((r) => r.player_name)).toEqual(['Player 2']);
    expect([row(1).table_number, row(1).seat_number]).toEqual([3, 9]);
  });

  it('a second Resume that seats nobody prints nothing and says so', async () => {
    const db = seed({ entries: [player(1, null, null, { status: 'bagged' })], event: { status: 'paused', is_multi_day: true, total_days: 2, current_day: 1 } });
    beforeFirst('seated', () => Object.assign(row(1), { status: 'seated', table_number: 2, seat_number: 9 }));
    const res = await post('resume-day', {});
    expect([res.statusCode, res.body.error.code]).toEqual([409, 'DAY_ALREADY_RESUMED']);
    expect(db.tables.commander_print_jobs).toEqual([]);
    expect(db.tables.commander_tournaments[0].current_day).toBe(1);
  });

  it('Bag And Tag leaves a player another request bagged first out of its tags and counts', async () => {
    const db = seed({ entries: [player(1, 1, 1), player(2, 2, 2)], event: { is_multi_day: true, total_days: 2, current_day: 1 } });
    beforeFirst('bagged', () => Object.assign(row(1), { status: 'eliminated', table_number: null, seat_number: null }));
    const res = await post('bag-and-tag', {});
    expect(res.body.data).toMatchObject({ players_bagged: 1, players_failed: 1 });
    expect(Object.keys(db.tables.commander_tournaments[0].day_end_chip_counts)).toEqual([E(2)]);
    expect(db.tables.commander_print_jobs.flatMap((j) => j.payload.receipts)).toHaveLength(1);
  });
});

describe('a balance never leaves a live player standing', () => {
  const swap = [{ entry_id: E(1), to_table: 2, to_seat: 1 }, { entry_id: E(2), to_table: 1, to_seat: 3 }];

  it('swaps two players', async () => {
    seed({ entries: [player(1, 1, 3), player(2, 2, 1)] });
    expect((await post('balance-execute', { moves: swap })).body).toMatchObject({ success: true, data: { executed: 2 } });
    expect([row(1), row(2)].map((r) => [r.table_number, r.seat_number])).toEqual([[2, 1], [1, 3]]);
  });

  it('puts both back when the swap fails', async () => {
    seed({ entries: [player(1, 1, 3), player(2, 2, 1)] });
    const from = harness.db.client.from;
    harness.db.client.from = (name) => {
      const b = from(name);
      const update = b.update;
      b.update = (payload) => {
        // Every write into a new chair is lost, once each. Giving a chair back works.
        if (name === 'commander_tournament_entries' && payload.metadata?.last_moved_at) {
          const lost = { eq: () => lost, is: () => lost, select: () => lost, maybeSingle: async () => ({ data: null, error: { message: 'connection reset' } }), then: (ok) => Promise.resolve({ data: null, error: { message: 'connection reset' } }).then(ok) };
          return lost;
        }
        return update(payload);
      };
      return b;
    };
    const res = await post('balance-execute', { moves: swap });
    expect(res.body.success).toBe(false);
    expect(res.body.data.players_left_unseated).toBeUndefined();
    expect([row(1), row(2)].map((r) => [r.table_number, r.seat_number])).toEqual([[1, 3], [2, 1]]);
  });

  it('leaves a player who busted or moved meanwhile alone', async () => {
    seed({ entries: [player(1, 1, 3), player(2, 2, 1)] });
    const from = harness.db.client.from;
    let raced = false;
    harness.db.client.from = (name) => {
      const b = from(name);
      const update = b.update;
      b.update = (payload) => {
        if (!raced && name === 'commander_tournament_entries') { raced = true; Object.assign(row(1), { status: 'eliminated', table_number: null, seat_number: null }); }
        return update(payload);
      };
      return b;
    };
    const res = await post('balance-execute', { moves: [{ entry_id: E(1), to_table: 2, to_seat: 5 }] });
    expect(res.body.success).toBe(false);
    expect(row(1)).toMatchObject({ status: 'eliminated', table_number: null });
  });
});
