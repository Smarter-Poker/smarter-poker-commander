/**
 * Must-Move and floor close-out (2026-12-11, claude/floor2-mustmove):
 *  - whole-chain must-move preview executed step by step through
 *    commander_floor_move with reviewed snapshots and derived request IDs;
 *  - must-move decline retry protection through the floor receipts table;
 *  - bulk table assignment names every changed table before the transaction;
 *  - Title Case staff wording for every floor transaction message;
 *  - waitlist-driven open-table suggestions.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { floorErrorMessage, FLOOR_ERROR_FALLBACK, FLOOR_ERROR_MESSAGES } from '../../src/lib/commander/floorErrorMessage';
import { floorTransaction, floorStepKey, isFloorRequestId } from '../../src/lib/commander/floorOperationServer';
import { planMustMoveChain, diffChainPlans, chainRequestSteps, describeChainStep, nextFeederLine } from '../../src/lib/commander/mustMoveChain';
import { openTableSuggestions, OPEN_TABLE_WAITLIST_MIN, openTableLabel } from '../../src/lib/commander/waitlistSuggestions';
import { DEFAULT_DEMAND_THRESHOLDS } from '../../src/lib/commander/tableDemandEngine';
import { parseChangedTables } from '../../src/lib/commander/floorLabels';
import { promiseLike } from './helpers/memoryDb';

const ROOT = join(__dirname, '..', '..');
const db = { tables: {}, ops: [], rpc: vi.fn() };

function builder(table) {
  const ctx = { table, op: 'select', filters: [], payload: null };
  const run = () => {
    db.ops.push({ ...ctx, filters: [...ctx.filters] });
    const fn = db.tables[table];
    return typeof fn === 'function' ? fn(ctx) : { data: null, error: null };
  };
  const b = {
    select() { return b; },
    insert(p) { ctx.op = 'insert'; ctx.payload = p; return b; },
    update(p) { ctx.op = 'update'; ctx.payload = p; return b; },
    eq(c, v) { ctx.filters.push(['eq', c, v]); return b; },
    neq(c, v) { ctx.filters.push(['neq', c, v]); return b; },
    in(c, v) { ctx.filters.push(['in', c, v]); return b; },
    is(c, v) { ctx.filters.push(['is', c, v]); return b; },
    order() { return b; },
    limit() { return b; },
    maybeSingle() { return promiseLike(run()); },
    single() { return promiseLike(run()); },
    then(ok, bad) { return Promise.resolve(run()).then(ok, bad); },
  };
  return b;
}
const client = { from: t => builder(t), rpc: (...a) => db.rpc(...a) };
const staff = { id: 'staff-1', venue_id: 100, role: 'manager', display_name: 'Floor Boss' };

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => client }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: vi.fn(async () => staff) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

function mockRes() {
  return {
    statusCode: null, body: null, headers: {}, headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
}
const val = (ctx, col) => ctx.filters.find(([, c]) => c === col)?.[2];
const KEY = '10000000-0000-4000-8000-000000000001';

beforeEach(() => {
  db.tables = {};
  db.ops = [];
  db.rpc = vi.fn(() => promiseLike({ data: null, error: null }));
  process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role';
});

describe('Title Case floor transaction messages', () => {
  const EXPECTED = {
    'Request changed. Review the operation again.': 'Request Changed. Review The Operation Again.',
    'Choose a game from this room’s catalog.': "Choose A Game From This Room's Catalog.",
    'Commander is unavailable at this venue.': 'Commander Is Unavailable At This Venue.',
    'Table not found in this room.': 'Table Not Found In This Room.',
    'This table is assigned to a tournament.': 'This Table Is Assigned To A Tournament.',
    'This table is already in use. Refresh and choose another table.': 'This Table Is Already In Use. Refresh And Choose Another Table.',
    'The feeder needs a live parent with matching game and stakes.': 'The Feeder Needs A Live Parent With Matching Game And Stakes.',
    'Open a table before advancing the string.': 'Open A Table Before Advancing The String.',
    'Each table must appear once in the rotation.': 'Each Table Must Appear Once In The Rotation.',
    'The active tables changed. Review the rotation again.': 'The Active Tables Changed. Review The Rotation Again.',
    'The incoming dealer changed. Review the rotation again.': 'The Incoming Dealer Changed. Review The Rotation Again.',
    'A table changed. Review the rotation again.': 'A Table Changed. Review The Rotation Again.',
    'A dealer assignment changed. Review the rotation again.': 'A Dealer Assignment Changed. Review The Rotation Again.',
    'An available or seated dealer is required.': 'An Available Or Seated Dealer Is Required.',
    'Game is outside this room.': 'Game Is Outside This Room.',
    'The feeder chain changed. Review the tables again.': 'The Feeder Chain Changed. Review The Tables Again.',
    'A New Name For A Running Game Needs A Manager PIN.': 'A New Name For A Running Game Needs A Manager PIN.',
    'Keep A New Name For A Running Game To 12 Characters.': 'Keep A New Name For A Running Game To 12 Characters.',
    'Breaking A Feeder Into Its Main Game Is Not Ready Yet. Move The Players One At A Time.': 'Breaking A Feeder Into Its Main Game Is Not Ready Yet. Move The Players One At A Time.',
    'The selected player changed. Refresh and review the move.': 'The Selected Player Changed. Refresh And Review The Move.',
    'The source seat is held. Review the physical table.': 'The Source Seat Is Held. Review The Physical Table.',
    'The physical seat occupant changed.': 'The Physical Seat Occupant Changed.',
    'Multiple sessions are assigned to the source seat.': 'Multiple Sessions Are Assigned To The Source Seat.',
    'The source session belongs to a different or unverified player.': 'The Source Session Belongs To A Different Or Unverified Player.',
    'Choose an open target seat.': 'Choose An Open Target Seat.',
    'The target seat is no longer open.': 'The Target Seat Is No Longer Open.',
    'The physical target seat is no longer open.': 'The Physical Target Seat Is No Longer Open.',
    'The target seat already has a live session.': 'The Target Seat Already Has A Live Session.',
    'The player count does not match the seat records. Review the tables before moving.': 'The Player Count Does Not Match The Seat Records. Review The Tables Before Moving.',
    'Unknown assignment.': 'Unknown Assignment.',
    'The tournament is no longer available in this room.': 'The Tournament Is No Longer Available In This Room.',
    'Unknown dealer action.': 'Unknown Dealer Action.',
    'Choose a table for the assignment.': 'Choose A Table For The Assignment.',
    'Dealer not found in this room.': 'Dealer Not Found In This Room.',
    'The dealer assignment changed. Refresh the roster.': 'The Dealer Assignment Changed. Refresh The Roster.',
    'The dealer is at a table. Refresh the roster.': 'The Dealer Is At A Table. Refresh The Roster.',
    'The destination dealer changed. Review the table.': 'The Destination Dealer Changed. Review The Table.',
    'The feeder chain changed. Refresh before promoting.': 'The Feeder Chain Changed. Refresh Before Promoting.',
    'Choose a feeder from this chain.': 'Choose A Feeder From This Chain.',
    'Game Not Found': 'Game Not Found',
    'The Table Assignment Changed. Refresh Before Closing The Game.': 'The Table Assignment Changed. Refresh Before Closing The Game.',
    'The Game Still Has Players Or Live Sessions. Review The Table Break Before Closing.': 'The Game Still Has Players Or Live Sessions. Review The Table Break Before Closing.',
    'Review the table break before confirming.': 'Review The Table Break Before Confirming.',
    'Game not found in this room.': 'Game Not Found In This Room.',
    'The source table changed. Refresh before breaking it.': 'The Source Table Changed. Refresh Before Breaking It.',
    'The source count exceeds its seat records. Review the table.': 'The Source Count Exceeds Its Seat Records. Review The Table.',
    'The reviewed players or open seats changed. Review the break again.': 'The Reviewed Players Or Open Seats Changed. Review The Break Again.',
    'A destination has a live session. Review the break again.': 'A Destination Has A Live Session. Review The Break Again.',
    'A target game seat changed.': 'A Target Game Seat Changed.',
    'A target physical seat changed.': 'A Target Physical Seat Changed.',
    'The timed player changed. Review the break again.': 'The Timed Player Changed. Review The Break Again.',
    'Settle unused time on the tablet first.': 'Settle Unused Time On The Tablet First.',
    'Two valid table IDs are required.': 'Two Valid Table IDs Are Required.',
    'Choose two different tables to swap.': 'Choose Two Different Tables To Swap.',
    'One or both tables were not found in this room.': 'One Or Both Tables Were Not Found In This Room.',
    'Both tables must have an active dealer assigned before swapping.': 'Both Tables Must Have An Active Dealer Assigned Before Swapping.',
    'Active dealer assignments changed. Refresh and review the swap.': 'Active Dealer Assignments Changed. Refresh And Review The Swap.',
    'Both tables must have valid assigned dealers.': 'Both Tables Must Have Valid Assigned Dealers.',
    'Both tables already have the same dealer assigned.': 'Both Tables Already Have The Same Dealer Assigned.',
    'One or both assigned dealers are no longer active in this room.': 'One Or Both Assigned Dealers Are No Longer Active In This Room.',
    'Push timestamp is required.': 'Push Timestamp Is Required.',
    'Push timestamp cannot be in the future.': 'Push Timestamp Cannot Be In The Future.',
    'Undo window expired. Only pushes within the last 5 minutes can be undone.': 'Undo Window Expired. Only Pushes Within The Last 5 Minutes Can Be Undone.',
    'At least one prior dealer assignment is required to undo.': 'At Least One Prior Dealer Assignment Is Required To Undo.',
    'Each restored assignment requires a table and dealer.': 'Each Restored Assignment Requires A Table And Dealer.',
    'Duplicate table in undo plan.': 'Duplicate Table In Undo Plan.',
    'Duplicate dealer in undo plan.': 'Duplicate Dealer In Undo Plan.',
    'Dealer assignments changed after the push. Refresh before undoing.': 'Dealer Assignments Changed After The Push. Refresh Before Undoing.',
    'A table or dealer was reassigned after the push. Refresh before undoing.': 'A Table Or Dealer Was Reassigned After The Push. Refresh Before Undoing.',
    'A dealer in the prior push is no longer active.': 'A Dealer In The Prior Push Is No Longer Active.',
    'Source and target games are required.': 'Source And Target Games Are Required.',
    'Choose a different destination table.': 'Choose A Different Destination Table.',
    'One or both games are no longer active.': 'One Or Both Games Are No Longer Active.',
    'One or both games are not assigned to an active table.': 'One Or Both Games Are Not Assigned To An Active Table.',
    'Table assignment changed. Refresh and review the transfer.': 'Table Assignment Changed. Refresh And Review The Transfer.',
    'One or both tables are unavailable for a table change.': 'One Or Both Tables Are Unavailable For A Table Change.',
    'The selected player changed. Refresh and review the transfer.': 'The Selected Player Changed. Refresh And Review The Transfer.',
    'Choose an open destination seat.': 'Choose An Open Destination Seat.',
    'The destination seat is no longer open.': 'The Destination Seat Is No Longer Open.',
    'The physical destination seat is no longer open.': 'The Physical Destination Seat Is No Longer Open.',
    'The destination seat already has a live session.': 'The Destination Seat Already Has A Live Session.',
    'End the running game on the dealer tablet before closing this waitlist.': 'End The Running Game On The Dealer Tablet Before Closing This Waitlist.',
    'This waitlist is already closed or unavailable.': 'This Waitlist Is Already Closed Or Unavailable.',
    'An active staff signer is required.': 'An Active Staff Signer Is Required.',
    'Game is being changed. Retry this operation.': 'Game Is Being Changed. Retry This Operation.',
    'The Interest List Supports Up To 60 Games': 'The Interest List Supports Up To 60 Games.',
    'This Room Has Reached Its Table Limit': 'This Room Has Reached Its Table Limit.',
    'Staff Access Required': 'Staff Access Required.',
    'Choose a waitlist game.': 'Choose A Waitlist Game.',
    'Choose two waitlist games.': 'Choose Two Waitlist Games.',
    'Choose a different game to merge into.': 'Choose A Different Game To Merge Into.',
    'That game is no longer on the board. Refresh and try again.': 'That Game Is No Longer On The Board. Refresh And Try Again.',
    'That table is no longer running this game. Refresh and choose the main game again.': 'That Table Is No Longer Running This Game. Refresh And Choose The Main Game Again.',
    'This game is running. Its name cannot change while it is in play.': 'This Game Is Running. Its Name Cannot Change While It Is In Play.',
    'This player is waiting for a running game with a different name. Refresh and try again.': 'This Player Is Waiting For A Running Game With A Different Name. Refresh And Try Again.',
    'Choose the merge to undo.': 'Choose The Merge To Undo.',
    'That merge was not found. Refresh and try again.': 'That Merge Was Not Found. Refresh And Try Again.',
    'This merge was already undone.': 'This Merge Was Already Undone.',
    'The time to undo this merge has passed.': 'The Time To Undo This Merge Has Passed.',
    'The lists changed after the merge. It can no longer be undone.': 'The Lists Changed After The Merge. It Can No Longer Be Undone.',
    'Enter a name for the game.': 'Enter A Name For The Game.',
    'That game is already on the board. Merge the two games instead.': 'That Game Is Already On The Board. Merge The Two Games Instead.',
    'Choose a table to split out.': 'Choose A Table To Split Out.',
    'That table is no longer running a game. Refresh and try again.': 'That Table Is No Longer Running A Game. Refresh And Try Again.',
    'Enter a different name for the split table.': 'Enter A Different Name For The Split Table.',
    'This game runs on one table. Rename the game instead.': 'This Game Runs On One Table. Rename The Game Instead.',
    'Seat or release the players called to this table before splitting it.': 'Seat Or Release The Players Called To This Table Before Splitting It.',
    'Invalid Operation ID.': 'Invalid Operation ID.',
    // Formatted messages: names and numbers are kept as written.
    'Table 7 changed. Review the assignment again.': 'Table 7 Changed. Review The Assignment Again.',
    'Table 7 still has tournament players. Break it from the tournament console.': 'Table 7 Still Has Tournament Players. Break It From The Tournament Console.',
    'Table 7 is unavailable for reassignment.': 'Table 7 Is Unavailable For Reassignment.',
    'Table 7 has players or live sessions. Close them before bulk allocation.': 'Table 7 Has Players Or Live Sessions. Close Them Before Bulk Allocation.',
    'Review the held seat or conflicting session at Table 4 seat 2.': 'Review The Held Seat Or Conflicting Session At Table 4 Seat 2.',
    'Confirm the occupant of Table 4 seat 2 before breaking.': 'Confirm The Occupant Of Table 4 Seat 2 Before Breaking.',
    'No open seat for timed player(s) Ann Lee, Bo Chan. Settle unused time on the tablet first.': 'No Open Seat For Timed Player(s) Ann Lee, Bo Chan. Settle Unused Time On The Tablet First.',
    'Ann Lee (seat 3) has a recorded buy-in and no destination. Open a nlh 1/2 table with available seats, then review this break again.':
      'Ann Lee (seat 3) Has A Recorded Buy-In And No Destination. Open A NLH 1/2 Table With Available Seats, Then Review This Break Again.',
    'Review the existing waitlist entry for Ann Lee before breaking.': 'Review The Existing Waitlist Entry For Ann Lee Before Breaking.',
  };

  it('maps every known message to Title Case staff wording', () => {
    for (const [raw, staffText] of Object.entries(EXPECTED)) expect(floorErrorMessage(raw)).toBe(staffText);
    // Every fixed message the mapper knows is covered above.
    for (const message of FLOOR_ERROR_MESSAGES) expect(Object.keys(EXPECTED)).toContain(message);
    for (const staffText of Object.values(EXPECTED)) {
      expect(staffText).not.toMatch(/—/);
      expect(staffText.replace(/\([^)]*\)/g, '').split(/\s+/).filter(w => /^[a-z]/.test(w))).toEqual([]);
    }
  });

  it('never passes raw database text through', () => {
    expect(floorErrorMessage('duplicate key value violates unique constraint "x"')).toBe(FLOOR_ERROR_FALLBACK);
    expect(floorErrorMessage('')).toBe(FLOOR_ERROR_FALLBACK);
    expect(floorErrorMessage(undefined)).toBe(FLOOR_ERROR_FALLBACK);
    expect(floorErrorMessage(floorErrorMessage('Open a table before advancing the string.'))).toBe('Open A Table Before Advancing The String.');
  });

  it('floorTransaction answers a rejection in staff wording', async () => {
    const res = mockRes();
    await floorTransaction(res, KEY, async () => ({ error: { code: 'P0409', message: 'Open a table before advancing the string.' } }));
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toEqual({ code: 'FLOOR_OPERATION_REJECTED', message: 'Open A Table Before Advancing The String.' });
    const unknown = mockRes();
    await floorTransaction(unknown, KEY, async () => ({ error: { code: 'P0400', message: 'relation "x" does not exist' } }));
    expect(unknown.body.error.message).toBe(FLOOR_ERROR_FALLBACK);
  });

  it('every floor route that returns transaction messages uses the mapper', () => {
    for (const file of ['src/lib/commander/floorOperationServer.js', 'pages/api/table-assignments.js', 'pages/api/games/launch-interest.js']) {
      expect(readFileSync(join(ROOT, file), 'utf8')).toMatch(/floorErrorMessage\(error\.message\)|floorRejection\(/);
    }
  });
});

// Main T1 (seats 2 and 5 open) <- T2 (Ann seat 3, Bo seat 6) <- T3 (Cy seat 1)
const group = {
  key: 'nlh|1/2',
  chain: [
    { id: 'g1', table_number: 1, open_seats: [5, 2], seats: [], chain_position: 0 },
    { id: 'g2', table_number: 2, is_must_move: true, parent_game_id: 'g1', open_seats: [],
      seats: [{ id: 's-ann', seat_number: 3, player_name: 'Ann', player_id: 'p1', seated_at: '2026-12-11T10:00:00Z' },
        { id: 's-bo', seat_number: 6, player_name: 'Bo', player_id: 'p2', seated_at: '2026-12-11T11:00:00Z' }] },
    { id: 'g3', table_number: 3, is_must_move: true, parent_game_id: 'g2', open_seats: [],
      seats: [{ id: 's-cy', seat_number: 1, player_name: 'Cy', player_id: 'p3', seated_at: '2026-12-11T09:00:00Z' }] },
  ],
};

describe('Whole must-move chain preview', () => {
  it('fills the main game first and cascades the vacated feeder seats down the chain', () => {
    const steps = planMustMoveChain(group);
    expect(steps.map(describeChainStep)).toEqual([
      'Ann: Table 2 Seat 3 To Table 1 Seat 2',
      'Bo: Table 2 Seat 6 To Table 1 Seat 5',
      'Cy: Table 3 Seat 1 To Table 2 Seat 3',
    ]);
    expect(steps[0].expected).toEqual({ seated_at: '2026-12-11T10:00:00Z', player_id: 'p1', player_name: 'Ann' });
    expect(chainRequestSteps(steps)[2]).toMatchObject({ source: 'g3', target: 'g2', seat_id: 's-cy', target_seat_number: 3 });
    expect(planMustMoveChain({ chain: [group.chain[0]] })).toEqual([]);
  });

  it('names every player and seat that changed between two previews', () => {
    const before = planMustMoveChain(group);
    const changedGroup = { ...group, chain: [
      { ...group.chain[0], open_seats: [2] },
      { ...group.chain[1], seats: [{ ...group.chain[1].seats[0], seated_at: '2026-12-11T12:00:00Z' }, group.chain[1].seats[1]] },
      group.chain[2],
    ] };
    const after = planMustMoveChain(changedGroup);
    expect(diffChainPlans(before, after)).toEqual([
      'Ann At Table 2 Seat 3 Changed',
      'Bo No Longer Moves From Table 2 Seat 6',
    ]);
    expect(diffChainPlans(before, planMustMoveChain(group))).toEqual([]);
    expect(nextFeederLine({ player_name: 'Ann', from_table: 2, from_seat: 3, to_table: 1 })).toBe('Next To Move: Ann, Table 2 Seat 3 To Table 1');
  });
});

describe('POST must-move-status { action: move_chain }', () => {
  const steps = chainRequestSteps(planMustMoveChain(group));
  const seedRoom = (overrides = {}) => {
    db.tables.commander_floor_operation_receipts = () => ({ data: overrides.receipts || [], error: null });
    db.tables.commander_games = () => ({ data: [
      { id: 'g1', table_id: 't1', status: 'running', is_must_move: false, parent_game_id: null },
      { id: 'g2', table_id: 't2', status: 'running', is_must_move: true, parent_game_id: 'g1' },
      { id: 'g3', table_id: 't3', status: 'running', is_must_move: true, parent_game_id: overrides.g3Parent || 'g2' },
    ], error: null });
    db.tables.commander_tables = () => ({ data: [{ id: 't1', table_number: 1 }, { id: 't2', table_number: 2 }, { id: 't3', table_number: 3 }], error: null });
    db.tables.commander_seats = ctx => {
      if (val(ctx, 'id')) {
        return { data: [
          { id: 's-ann', game_id: 'g2', seat_number: 3, player_id: 'p1', player_name: overrides.annName || 'Ann', status: 'occupied', seated_at: '2026-12-11T10:00:00+00:00' },
          { id: 's-bo', game_id: 'g2', seat_number: 6, player_id: 'p2', player_name: 'Bo', status: 'occupied', seated_at: '2026-12-11T11:00:00.000Z' },
          { id: 's-cy', game_id: 'g3', seat_number: 1, player_id: 'p3', player_name: 'Cy', status: 'occupied', seated_at: '2026-12-11T09:00:00Z' },
        ], error: null };
      }
      return { data: [
        { game_id: 'g2', seat_number: 3, status: 'occupied' }, { game_id: 'g2', seat_number: 6, status: 'occupied' },
        ...(overrides.mainTaken ? [{ game_id: 'g1', seat_number: 5, status: 'occupied' }] : []),
      ], error: null };
    };
  };
  const post = async body => {
    const { default: handler } = await import('../../pages/api/games/must-move-status.js');
    const res = mockRes();
    await handler({ method: 'POST', query: {}, headers: {}, body: { action: 'move_chain', request_id: KEY, steps, ...body } }, res);
    return res;
  };

  it('runs every reviewed step in order through the transactional move with its snapshot and derived request ID', async () => {
    seedRoom();
    db.rpc.mockImplementation((_name, args) => promiseLike({ data: { to_seat: args.p_move.target_seat_number }, error: null }));
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(res.body.data.message).toBe('3 Players Moved Up The Chain');
    expect(db.rpc).toHaveBeenCalledTimes(3);
    db.rpc.mock.calls.forEach(([name, args], i) => {
      expect(name).toBe('commander_floor_move');
      expect(args.p_key).toBe(floorStepKey(KEY, i));
      expect(isFloorRequestId(args.p_key)).toBe(true);
      expect(args.p_venue).toBe(100);
      expect(args.p_move).toMatchObject({ source: steps[i].source, target: steps[i].target, seat_id: steps[i].seat_id,
        target_seat_number: steps[i].target_seat_number, expected: steps[i].expected });
    });
  });

  it('names every changed player and seat at once and moves nobody', async () => {
    seedRoom({ annName: 'Someone Else', mainTaken: true, g3Parent: 'g1' });
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('CHAIN_CHANGED');
    expect(res.body.data.changes.map(c => c.message)).toEqual([
      'Table 2 Seat 3 Changed',
      'Table 1 Seat 5 Is No Longer Open',
      'Table 3 No Longer Feeds Table 2',
    ]);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('replays finished steps on a retry instead of flagging them as changed', async () => {
    seedRoom({ receipts: [{ request_id: floorStepKey(KEY, 0), result: { to_seat: 2 } }] });
    // Ann already moved: her source seat is empty now.
    const seats = db.tables.commander_seats;
    db.tables.commander_seats = ctx => {
      const out = seats(ctx);
      if (val(ctx, 'id')) out.data = out.data.map(s => (s.id === 's-ann' ? { ...s, status: 'empty', player_name: null } : s));
      else out.data = out.data.filter(s => !(s.game_id === 'g2' && s.seat_number === 3)).concat({ game_id: 'g1', seat_number: 2, status: 'occupied' });
      return out;
    };
    db.rpc.mockImplementation(() => promiseLike({ data: { ok: true }, error: null }));
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(db.rpc.mock.calls.map(([, a]) => a.p_key)).toEqual([0, 1, 2].map(i => floorStepKey(KEY, i)));
  });

  it('stops at a rejected step and reports it in staff wording', async () => {
    seedRoom();
    db.rpc.mockImplementationOnce(() => promiseLike({ data: { to_seat: 2 }, error: null }))
      .mockImplementationOnce(() => promiseLike({ data: null, error: { code: 'P0409', message: 'The target seat is no longer open.' } }));
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(res.body.error.message).toBe('1 Of 3 Moves Done. The Target Seat Is No Longer Open.');
    expect(res.body.data.failed_step).toBe(2);
    expect(db.rpc).toHaveBeenCalledTimes(2);
  });

  it('requires a request ID and valid steps', async () => {
    expect((await post({ request_id: 'nope' })).statusCode).toBe(400);
    seedRoom();
    expect((await post({ steps: [{ source: 'g2', target: 'g1' }] })).statusCode).toBe(400);
  });
});

describe('Must-move decline retry protection', () => {
  const receiptRows = new Map();
  const seedDecline = () => {
    receiptRows.clear();
    db.tables.commander_games = () => ({ data: { id: 'g2', venue_id: 100, table_id: 't2', is_must_move: true, parent_game_id: 'g1', status: 'running' }, error: null });
    db.tables.commander_seats = ctx => (ctx.op === 'select'
      ? { data: [{ id: 's-ann', game_id: 'g2', seat_number: 3, player_name: 'Ann', status: 'occupied', seated_at: '2026-12-11T10:00:00Z' },
        { id: 's-bo', game_id: 'g2', seat_number: 6, player_name: 'Bo', status: 'occupied', seated_at: '2026-12-11T11:00:00Z' }], error: null }
      : { data: null, error: null });
    db.tables.commander_audit_logs = () => ({ data: null, error: null });
    db.tables.commander_floor_operation_receipts = ctx => {
      const key = ctx.op === 'insert' ? ctx.payload.request_id : val(ctx, 'request_id');
      if (ctx.op === 'insert') {
        if (receiptRows.has(key)) return { data: null, error: { code: '23505', message: 'duplicate key' } };
        receiptRows.set(key, { ...ctx.payload, result: null, created_at: new Date().toISOString() });
        return { data: null, error: null };
      }
      if (ctx.op === 'update') {
        Object.assign(receiptRows.get(key), ctx.payload);
        return { data: { request_id: key }, error: null };
      }
      return { data: receiptRows.get(key) || null, error: null };
    };
  };
  const decline = async body => {
    const { default: handler } = await import('../../pages/api/games/[id]/must-move-decline.js');
    const res = mockRes();
    await handler({ method: 'POST', query: { id: 'g2' }, headers: {}, body: { seat_id: 's-ann', policy: 'lock_seat', request_id: KEY, ...body } }, res);
    return res;
  };
  const writes = () => db.ops.filter(op => op.op !== 'select' && op.table !== 'commander_floor_operation_receipts');

  it('records one decline for a retry of the same request and answers it from the receipt', async () => {
    seedDecline();
    const first = await decline();
    expect(first.statusCode).toBe(200);
    expect(first.body.data.next_candidate.player_name).toBe('Bo');
    expect(writes().map(op => op.table)).toEqual(['commander_seats', 'commander_audit_logs']);
    expect(receiptRows.get(KEY)).toMatchObject({ venue_id: 100, operation: 'must_move_decline',
      intent: { game_id: 'g2', seat_id: 's-ann', seat_number: null, policy: 'lock_seat' }, result: first.body.data });

    db.ops = [];
    const retry = await decline();
    expect(retry.statusCode).toBe(200);
    expect(retry.body.data).toEqual(first.body.data);
    expect(retry.headers['x-idempotent-replay']).toBe('true');
    expect(writes()).toEqual([]);
  });

  it('answers a double tap that is still running without writing twice', async () => {
    seedDecline();
    receiptRows.set(KEY, { operation: 'must_move_decline', intent: { game_id: 'g2', seat_id: 's-ann', seat_number: null, policy: 'lock_seat' },
      result: null, created_at: new Date().toISOString() });
    const res = await decline();
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('REQUEST_IN_PROGRESS');
    expect(writes()).toEqual([]);
  });

  it('refuses a reused ID for a different decline and runs again after a recorded failure', async () => {
    seedDecline();
    await decline();
    const changed = await decline({ policy: 'back_of_queue' });
    expect(changed.statusCode).toBe(409);
    expect(changed.body.error.code).toBe('REQUEST_CHANGED');

    receiptRows.get(KEY).result = { status: 'failed' };
    db.ops = [];
    const again = await decline();
    expect(again.statusCode).toBe(200);
    expect(writes().map(op => op.table)).toEqual(['commander_seats', 'commander_audit_logs']);
  });

  it('rejects a malformed request ID and still serves callers without one', async () => {
    seedDecline();
    expect((await decline({ request_id: 'x' })).statusCode).toBe(400);
    const legacy = await decline({ request_id: undefined });
    expect(legacy.statusCode).toBe(200);
    expect(receiptRows.size).toBe(0);
  });

  it('the Must-Move page sends a stable decline request ID', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/must-move.js'), 'utf8');
    expect(src).toContain("floorOperationKey(venueId, 'decline'");
    expect(src).toContain("finishFloorOperation(venueId, 'decline')");
    expect(src).toContain("action: 'move_chain'");
  });
});

describe('Bulk assignment names every changed table', () => {
  const snap = (over = {}) => ({ status: 'available', mode: 'inactive', game: null, tournament: null, game_type: null, stakes: null, ...over });
  const put = async body => {
    const { default: handler } = await import('../../pages/api/table-assignments.js');
    const res = mockRes();
    await handler({ method: 'PUT', query: {}, headers: {}, body }, res);
    return res;
  };

  it('returns 409 with every changed table in data.conflicts before the transaction runs', async () => {
    db.tables.commander_tables = () => ({ data: [
      { id: 't1', table_number: 1, status: 'available', mode: 'inactive', current_game_id: null, tournament_id: null, game_type: null, stakes: null },
      { id: 't5', table_number: 5, status: 'in_use', mode: 'cash', current_game_id: 'g5', tournament_id: null, game_type: 'nlh', stakes: '1/2' },
      { id: 't3', table_number: 3, status: 'available', mode: 'tournament', current_game_id: null, tournament_id: 'x', game_type: null, stakes: null },
    ], error: null });
    const res = await put({ table_ids: ['t1', 't5', 't3'], mode: 'inactive', request_id: KEY,
      expected: { t1: snap(), t5: snap(), t3: snap() } });
    expect(res.statusCode).toBe(409);
    expect(res.body.data.conflicts.map(c => c.table_number)).toEqual([3, 5]);
    expect(parseChangedTables(res.body)).toEqual(['3', '5']);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('leaves the transaction as the final authority when nothing changed', async () => {
    db.tables.commander_tables = () => ({ data: [
      { id: 't1', table_number: 1, status: 'available', mode: 'inactive', current_game_id: null, tournament_id: null, game_type: null, stakes: null },
    ], error: null });
    db.rpc.mockImplementationOnce(() => promiseLike({ data: null, error: { code: 'P0409', message: 'Table 1 changed. Review the assignment again.' } }));
    const res = await put({ table_ids: ['t1'], mode: 'inactive', request_id: KEY, expected: { t1: snap() } });
    expect(db.rpc).toHaveBeenCalledWith('commander_floor_allocate', expect.objectContaining({ p_key: KEY }));
    expect(res.statusCode).toBe(409);
    expect(res.body.error.message).toBe('Table 1 Changed. Review The Assignment Again.');
    expect(parseChangedTables(res.body)).toEqual(['1']);
  });
});

describe('Waitlist-driven suggestions', () => {
  const waiting = (n, game_type, stakes, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: `${stakes}-${i}`, game_type, stakes, status: 'waiting', ...extra }));

  it('suggests another table once a game and stakes reaches the room threshold', () => {
    // Same point as the Demand Advisor's Launch New Table card, so the screens agree.
    expect(OPEN_TABLE_WAITLIST_MIN).toBe(DEFAULT_DEMAND_THRESHOLDS.newTableWaitlistMin);
    const waitlist = [...waiting(9, 'nlh', '$1/$2'), ...waiting(OPEN_TABLE_WAITLIST_MIN - 1, 'plo', '2/5'),
      ...waiting(3, 'nlh', '1/2', { notes: '[TC:4] Table change' }), ...waiting(2, 'nlh', '1/2', { status: 'called' })];
    const games = [{ game_type: 'NLH', stakes: '1/2', status: 'running' }, { game_type: 'NLH', stakes: '1/2', status: 'closed' }];
    expect(openTableSuggestions({ waitlist, games }).map(s => s.label)).toEqual(['Open Another 1/2 NLH Table: 9 Waiting']);
    expect(openTableSuggestions({ waitlist, games, threshold: OPEN_TABLE_WAITLIST_MIN - 1 }).map(s => s.label)).toContain(`Open A 2/5 PLO Table: ${OPEN_TABLE_WAITLIST_MIN - 1} Waiting`);
    expect(openTableLabel({ game_type: 'nlh', stakes: '$1/$3', waiting: 8, running: 0 })).toBe('Open A 1/3 NLH Table: 8 Waiting');
  });

  it('Tables and Open Cash Game show the suggestions and the per-table must-move action without next/link', () => {
    const tables = readFileSync(join(ROOT, 'pages/commander/tables.js'), 'utf8');
    expect(tables).not.toMatch(/from 'next\/link'/);
    // Suggestions load after first paint through TablesAddons (one loader shared with the deep links).
    expect(tables).toContain("import('../../src/components/commander/tables/TablesAddons')");
    expect(readFileSync(join(ROOT, 'src/components/commander/tables/TablesAddons.jsx'), 'utf8')).toContain("import FloorSuggestions from '../floor/FloorSuggestions'");
    expect(tables).toContain("router.push(`/commander/must-move?gameId=${game.id}`)");
    expect(tables).toContain("moveGames.includes(game.id)");
    expect(tables).toContain("router.push('/commander/must-move')");
    expect(readFileSync(join(ROOT, 'pages/commander/open-game.js'), 'utf8')).toContain('openTableSuggestions(');
  });
});
