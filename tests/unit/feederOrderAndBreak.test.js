/**
 * Feeder order and breaking a feeder into its main game (2026-12-22 waitlist
 * desk follow-up).
 *
 * The feeder list orders players by commander_seats.seated_at. Before this
 * change every move restarted that time: a seat change on the tablet, a
 * must-move transfer up from a lower feeder, a table change, a seated player
 * seated from a waitlist entry, and the two moves
 * the API writes itself (a timed session moved from a tablet, a member who
 * scans in at a new seat). A player who changed seats dropped to the back of
 * the feeder list. The room now chooses (desk_customization.feederOrder), the
 * default keeps the time, and one rule decides it in the database
 * (commander_seat_time_after_move, proved by tests/fixtures/feeder-order-proof.sql)
 * and here for the API's own writes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  FEEDER_ORDER_CHOICES, FEEDER_ORDERS, isFeederOrder, readFeederOrder, seatTimeAfterMove,
} from '../../src/lib/commander/feederOrder';
import { movedSeatTime } from '../../src/lib/commander/feederOrderServer';
import { occupyGameSeatForTableSeat, releaseGameSeatForTableSeat } from '../../src/lib/commander/tableSeatMirror';
import {
  feederBreakConfirmBody, feederBreakOrder, feederBreakPath, feederBreakPreviewBody, feederBreakRows, planFeederBreak, seatedFor,
} from '../../src/lib/commander/feederBreak';
import { feederList } from '../../src/lib/commander/waitlistMerge';
import { SATIN_DIALOG_IDS } from '../../src/components/commander/shared/staffRouteRegistry';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const NOW = '2026-12-22T20:00:00.000Z';
const EARLIER = '2026-12-22T17:00:00.000Z';
const nlh = id => ({ id, game_type: 'nlh', stakes: '1/3' });

describe('the seat time a player keeps when they move', () => {
  const move = extra => seatTimeAfterMove({ feederOrder: 'original', fromGame: nlh('a'), toGame: nlh('b'), seatedAt: EARLIER, now: NOW, ...extra });

  it('original (the default): kept across a seat change and any move inside the same game', () => {
    expect(move()).toBe(EARLIER);
    expect(move({ toGame: nlh('a') })).toBe(EARLIER);
    expect(move({ toGame: { id: 'b', game_type: 'NLH', stakes: '$1/$3' } })).toBe(EARLIER);
    expect(move({ feederOrder: undefined })).toBe(EARLIER);
  });

  it('reseat: restarts on a table change, never on a seat change at the same table', () => {
    expect(move({ feederOrder: 'reseat' })).toBe(NOW);
    expect(move({ feederOrder: 'reseat', toGame: nlh('a') })).toBe(EARLIER);
  });

  it('always restarts for a different game, a seat with no game, or a time that cannot be trusted', () => {
    expect(move({ toGame: { id: 'b', game_type: 'plo', stakes: '1/3' } })).toBe(NOW);
    expect(move({ toGame: { id: 'b', game_type: 'nlh', stakes: '2/5' } })).toBe(NOW);
    expect(move({ toGame: null })).toBe(NOW);
    expect(move({ fromGame: null })).toBe(NOW);
    expect(move({ seatedAt: null })).toBe(NOW);
    expect(move({ seatedAt: 'not a time' })).toBe(NOW);
    expect(move({ seatedAt: '2026-12-22T21:00:00.000Z' })).toBe(NOW);
  });

  it('reads the room setting: anything unknown is the default, and settings accept only the two orders', () => {
    expect(FEEDER_ORDERS).toEqual(['original', 'reseat']);
    expect(readFeederOrder(null)).toBe('original');
    expect(readFeederOrder({})).toBe('original');
    expect(readFeederOrder({ feederOrder: 'reseat' })).toBe('reseat');
    expect(readFeederOrder({ feederOrder: 'RESEAT' })).toBe('original');
    expect(isFeederOrder(undefined) && isFeederOrder('original') && isFeederOrder('reseat')).toBe(true);
    expect(isFeederOrder('newest') || isFeederOrder(1) || isFeederOrder('')).toBe(false);
    expect(FEEDER_ORDER_CHOICES.map(choice => choice.value)).toEqual(['original', 'reseat']);
    const settings = read('pages/api/settings.js');
    expect(settings).toContain('!isFeederOrder(updates.desk_customization.feederOrder)');
  });
});

function room({ games, order, failSettings = false }) {
  const reads = [];
  return {
    reads,
    from(table) {
      const filters = {};
      const q = {
        select() { return q; },
        eq(k, v) { filters[k] = v; return q; },
        in(k, v) { filters[k] = v; return q; },
        limit() { return q; },
        maybeSingle() {
          reads.push(table);
          return Promise.resolve(failSettings ? { data: null, error: { message: 'down' } }
            : { data: order === undefined ? null : { desk_customization: { feederOrder: order } }, error: null });
        },
        then(resolve) {
          reads.push(table);
          if (table === 'commander_tables') return resolve({ data: [{ id: 'table-' + filters.table_number }], error: null });
          const game = games[String(filters.table_id).replace('table-', '')];
          return resolve({ data: game ? [game] : [], error: null });
        },
      };
      return q;
    },
  };
}

describe('the moves the API writes itself (timed session move, scan-in at a new seat)', () => {
  const games = { 2: nlh('g2'), 3: nlh('g3'), 4: { id: 'g4', game_type: 'plo', stakes: '2/5' } };
  const at = (db, from, to, seatedAt = EARLIER) => movedSeatTime(db, { venueId: 1996, fromTableNumber: from, toTableNumber: to, seatedAt, now: NOW });

  it('keeps the time for a seat change and for a move between tables of one game', async () => {
    expect(await at(room({ games }), 2, 2)).toBe(EARLIER);
    expect(await at(room({ games }), 2, 3)).toBe(EARLIER);
    expect(await at(room({ games, order: 'original' }), 2, 3)).toBe(EARLIER);
  });

  it('a seat change does not need the room setting at all', async () => {
    const db = room({ games, order: 'reseat' });
    expect(await at(db, 2, 2)).toBe(EARLIER);
    expect(db.reads).not.toContain('commander_venue_settings');
  });

  it('restarts for a reseat room, another game, a table with no game, and a player who had no game seat', async () => {
    expect(await at(room({ games, order: 'reseat' }), 2, 3)).toBe(NOW);
    expect(await at(room({ games }), 2, 4)).toBe(NOW);
    expect(await at(room({ games }), 2, 9)).toBe(NOW);
    expect(await at(room({ games }), 2, 3, null)).toBe(NOW);
  });

  it('never blocks a move: a room that cannot be read starts a new time', async () => {
    expect(await at(room({ games, failSettings: true }), 2, 3)).toBe(NOW);
    expect(await at({ from() { throw new Error('offline'); } }, 2, 3)).toBe(NOW);
    expect(await movedSeatTime(null, { venueId: 1996, fromTableNumber: 2, toTableNumber: 3, seatedAt: EARLIER, now: NOW })).toBe(NOW);
  });

  function seats(rows) {
    const calls = [];
    return {
      calls,
      from(table) {
        const call = { table, op: 'select', payload: null };
        calls.push(call);
        const q = {
          select() { return q; }, limit() { return q; }, eq() { return q; }, in() { return q; },
          update(payload) { call.op = 'update'; call.payload = payload; return q; },
          then(resolve) { resolve({ data: rows[table] || [], error: null }); },
        };
        return q;
      },
    };
  }

  it('the released seat reports its time and the new seat can carry it', async () => {
    const db = seats({ commander_tables: [{ id: 't1' }], commander_games: [{ id: 'g1' }],
      commander_seats: [{ id: 's1', game_id: 'g1', player_name: 'Ava Stone', seated_at: EARLIER }] });
    const out = await releaseGameSeatForTableSeat(db, { venueId: 1996, tableNumber: 1, seatNumber: 5 });
    expect(out.previous[0].seated_at).toBe(EARLIER);
    await occupyGameSeatForTableSeat(db, { venueId: 1996, tableNumber: 2, seatNumber: 3, player: out.previous[0], seatedAt: EARLIER });
    const occupied = db.calls.filter(call => call.op === 'update' && call.table === 'commander_seats').at(-1);
    expect(occupied.payload).toMatchObject({ status: 'occupied', player_name: 'Ava Stone', seated_at: EARLIER });
  });

  it('a player who has just sat down still starts a new time', async () => {
    const db = seats({ commander_tables: [{ id: 't1' }], commander_games: [{ id: 'g1' }], commander_seats: [{ id: 's1' }] });
    const before = Date.now();
    await occupyGameSeatForTableSeat(db, { venueId: 1996, tableNumber: 2, seatNumber: 3, player: { player_name: 'New Player', seated_at: EARLIER } });
    const occupied = db.calls.find(call => call.op === 'update' && call.table === 'commander_seats');
    expect(Date.parse(occupied.payload.seated_at)).toBeGreaterThanOrEqual(before);
  });

  it('both API moves ask the rule and write its answer to the game seat and the table seat', () => {
    const session = read('pages/api/dealer/session-action.js');
    const moved = session.slice(session.indexOf('const movedOut = await releaseGameSeatForTableSeat'), session.indexOf("reason: 'session_move'"));
    expect(moved).toContain('seatedAt: movedOut.previous?.[0]?.seated_at');
    expect(moved).toContain('seatedAt: movedSeatedAt,');
    expect(moved).toContain('seated_at: movedSeatedAt');
    expect(moved).not.toContain('seated_at: new Date().toISOString()');
    const scan = read('pages/api/dealer/player-scan-in.js');
    const scanMove = scan.slice(scan.indexOf('let moveIso = new Date().toISOString();'), scan.indexOf("'dealer/player-scan-in:move:commander_seats.occupy'"));
    expect(scanMove).toContain('moveIso = await movedSeatTime(supabase, {');
    expect(scanMove).toContain('seatedAt: movedOut?.previous?.[0]?.seated_at');
    expect(scanMove).toContain('seated_at: moveIso,');
    expect(scanMove).toContain('seatedAt: moveIso,');
  });
});

describe('the database rule (20261223051732)', () => {
  const sql = read('supabase/migrations/20261223051732_commander_feeder_order_and_feeder_break.sql');
  const body = name => {
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    return sql.slice(start, sql.indexOf('$function$;', start));
  };

  it('no move restarts the time on its own any more: each of the four asks the one rule', () => {
    const move = body('commander_floor_move');
    expect(move).toContain('seat_time := commander_seat_time_after_move(p_venue,src.id,dst.id,player.seated_at,tick);');
    expect(move).not.toMatch(/seated_at=tick|player\.player_name,tick,/);
    const change = body('commander_floor_table_change_seat');
    expect(change).toContain('seat_time := public.commander_seat_time_after_move(p_venue, src.id, dst.id, player.seated_at, tick);');
    expect(change).not.toMatch(/seated_at = tick|player\.player_name, tick,|player\.player_name,\s+tick,/);
    const tablet = body('commander_tablet_move_untimed_seat');
    expect(tablet).toContain('seat_time := CASE WHEN src_num=dst_num THEN coalesce(source_game_seat.seated_at,source_seat.seated_at,stamp)');
    expect(tablet).not.toMatch(/NULL,stamp,source_game_seat|player_name,stamp,source_seat/);
    const desk = body('commander_seat_waitlist_atomic');
    expect(desk).toContain('seat_time := public.commander_seat_time_after_move(p_venue::integer,old_game,p_game,old_time,stamp);');
    expect(desk).toContain('SELECT s.game_id,s.seated_at INTO old_game,old_time FROM public.commander_seats s');
    expect(desk).not.toMatch(/p_buyin,stamp\)|NULL,stamp\)/);
    expect(desk).toContain("'seated_at',stamp");
    for (const fn of [move, change, tablet, desk]) expect((fn.match(/seat_time/g) || []).length).toBeGreaterThanOrEqual(4);
  });

  it('the rule keeps a seat change, follows the room for a table change, and restarts for another game', () => {
    const rule = sql.slice(sql.indexOf('create or replace function public.commander_seat_time_after_move('), sql.indexOf('CREATE OR REPLACE FUNCTION public.commander_floor_move('));
    expect(rule.indexOf('when p_from_game = p_to_game then p_seated_at')).toBeGreaterThan(-1);
    expect(rule.indexOf('when p_from_game = p_to_game then p_seated_at')).toBeLessThan(rule.indexOf("'reseat' then p_now"));
    expect(rule).toContain("desk_customization->>'feederOrder'");
    expect(rule).toContain('commander_waitlist_game_key(b.game_type,b.stakes)=commander_waitlist_game_key(a.game_type,a.stakes)');
    expect(rule).toContain('set search_path = public,pg_temp');
  });

  it('follows the shared database laws, installs after the bodies it replaces and reruns their proofs', () => {
    expect(sql.split('\n')[0]).toMatch(/^-- @live-proof: \(/);
    expect(sql).toContain("set local lock_timeout = '2s';");
    expect(sql).toContain("set local statement_timeout = '10s';");
    expect(sql).not.toMatch(/40001/);
    expect(sql).not.toMatch(/SECURITY DEFINER/i);
    expect(sql).toMatch(/revoke all on function public\.commander_floor_move\(integer,uuid,jsonb\),[\s\S]*from public,anon,authenticated;/);
    const ci = read('scripts/ci/test-floor-operations.sh');
    const install = ci.indexOf('feeder_migration="supabase/migrations/20261223051732_commander_feeder_order_and_feeder_break.sql"');
    expect(install).toBeGreaterThan(ci.indexOf('-f supabase/migrations/20261214202500_commander_atomic_untimed_tablet_move.sql'));
    const after = ci.slice(install, ci.indexOf('createdb tabletchips'));
    for (const proof of ['feeder-order-proof', 'tablet-untimed-move-proof', 'tablet-cash-chip-moves-proof', 'floor-wave3-atomic-proof', 'floor-break-proof']) {
      expect(after).toContain(`tests/fixtures/${proof}.sql`);
    }
  });

  it('a plain break is untouched: the feeder order is opt in and marks its own preview hash', () => {
    const br = body('commander_floor_break');
    expect(br).toContain("feeder boolean := coalesce(p_plan->>'order','')='feeder'");
    expect(br).toContain('AND (NOT feeder OR g.id=ANY(chain))');
    expect(br).toContain('ORDER BY CASE WHEN feeder THEN array_position(chain,g.id) END,t.table_number LOOP');
    expect(br).toContain("inventory,moves,overflow)::text||CASE WHEN feeder THEN ':feeder:'||chain::text ELSE '' END);");
    expect(br).toContain('UPDATE commander_games SET parent_game_id=src.parent_game_id WHERE venue_id=p_venue AND parent_game_id=src.id');
  });
});

describe('planning a feeder break', () => {
  const seat = (id, number, name, seated_at) => ({ id, seat_number: number, player_name: name, seated_at, status: 'occupied' });
  const main = { id: 'g1', table_number: 1, is_must_move: false, parent_game_id: null, open_seats: [6, 2], seats: [] };
  const upper = { id: 'g2', table_number: 2, is_must_move: true, parent_game_id: 'g1', move_target_game_id: 'g1', open_seats: [1], seats: [] };
  const feeder = { id: 'g3', table_number: 3, is_must_move: true, parent_game_id: 'g2', move_target_game_id: 'g2', open_seats: [1, 3],
    seats: [seat('d', 2, 'Dee', '2026-12-22T19:59:00Z'), seat('c', 4, 'Cal', '2026-12-22T17:00:00Z'), seat('e', 7, 'Eli', '2026-12-22T18:30:00Z'),
      seat('b', 9, 'Ben', '2026-12-22T18:00:00Z'), seat('f', 5, 'Fay', null)] };
  const lower = { id: 'g5', table_number: 5, is_must_move: true, parent_game_id: 'g3', move_target_game_id: 'g3', open_seats: [1, 2, 3, 4, 5, 6, 7, 8, 9], seats: [] };
  const sibling = { id: 'g6', table_number: 6, is_must_move: true, parent_game_id: 'g2', move_target_game_id: 'g2', open_seats: [1, 2, 3], seats: [] };
  const group = { chain: [main, upper, feeder, lower, sibling] };

  it('places the longest seated first, into the table it feeds and then up the chain, never a lower or sibling feeder', () => {
    const plan = planFeederBreak(group, 'g3');
    expect(plan.ok).toBe(true);
    expect(plan.target.id).toBe('g2');
    expect(plan.chain.map(game => game.table_number)).toEqual([2, 1]);
    expect(plan.moves.map(move => `${move.player_name} S${move.from_seat} > T${move.to_table} S${move.to_seat}`))
      .toEqual(['Cal S4 > T2 S1', 'Ben S9 > T1 S2', 'Eli S7 > T1 S6']);
    expect(plan.moves[0]).toMatchObject({ seat_id: 'c', to_game_id: 'g2', from_table: 3, seated_at: '2026-12-22T17:00:00Z' });
  });

  it('lists who cannot be placed: the players who sat down last, a missing time after every known one', () => {
    const plan = planFeederBreak(group, 'g3');
    expect(plan.unplaced.map(row => row.player_name)).toEqual(['Dee', 'Fay']);
    expect(plan.relinked_tables).toEqual([5]);
  });

  it('follows the same order as the feeder list of that table', () => {
    const list = feederList([main, upper, feeder], 'g2').map(row => row.seat.player_name);
    expect(feederBreakOrder(feeder.seats).map(row => row.player_name)).toEqual(list);
  });

  it('produces the body of the atomic table break: review first, then confirm the reviewed hash once', () => {
    const plan = planFeederBreak(group, 'g3');
    expect(plan.request).toEqual({ path: '/api/commander/games/g3/break', preview_body: { dry_run: true, order: 'feeder' } });
    expect(feederBreakPath('g3')).toBe('/api/commander/games/g3/break');
    expect(feederBreakPreviewBody()).toEqual({ dry_run: true, order: 'feeder' });
    expect(feederBreakConfirmBody('a'.repeat(32), 'req-1')).toEqual({ expected: 'a'.repeat(32), request_id: 'req-1', order: 'feeder' });
  });

  it('refuses a table that is not a feeder, is unknown, or whose target has gone', () => {
    expect(planFeederBreak(group, 'g1')).toMatchObject({ ok: false, reason: 'NOT_A_FEEDER', moves: [], request: null });
    expect(planFeederBreak(group, 'nope')).toMatchObject({ ok: false, reason: 'FEEDER_NOT_FOUND' });
    expect(planFeederBreak({ chain: [feeder] }, 'g3')).toMatchObject({ ok: false, reason: 'TARGET_NOT_FOUND' });
    expect(planFeederBreak(null, 'g3').ok).toBe(false);
  });

  it('does not loop on a chain that points at itself, and accepts the chain as a plain list', () => {
    const a = { id: 'a', table_number: 1, is_must_move: true, parent_game_id: 'b', open_seats: [1], seats: [seat('x', 1, 'Xan', EARLIER)] };
    const b = { id: 'b', table_number: 2, is_must_move: true, parent_game_id: 'a', open_seats: [4], seats: [] };
    const plan = planFeederBreak([a, b], 'a');
    expect(plan.chain.map(game => game.id)).toEqual(['b']);
    expect(plan.moves.map(move => move.to_seat)).toEqual([4]);
  });

  it('shows the plan the server reviewed in the same shape as its own', () => {
    const server = { moves: [{ from_seat: 4, player_name: 'Cal', to_table: 2, to_seat: 1, game_id: 'g2', seated_at: EARLIER }],
      waitlist: [{ from_seat: 2, player_name: 'Dee', seated_at: NOW }], preview: 'f'.repeat(32) };
    expect(feederBreakRows(server)).toEqual({
      moves: [{ player_name: 'Cal', from_seat: 4, to_table: 2, to_seat: 1, seated_at: EARLIER }],
      unplaced: [{ player_name: 'Dee', from_seat: 2, seated_at: NOW }],
    });
    const local = planFeederBreak(group, 'g3');
    expect(feederBreakRows(local).moves.map(row => row.player_name)).toEqual(['Cal', 'Ben', 'Eli']);
    expect(feederBreakRows(null)).toEqual({ moves: [], unplaced: [] });
    expect(seatedFor(EARLIER, Date.parse(NOW))).toBe('3h 00m');
    expect(seatedFor('2026-12-22T19:35:00Z', Date.parse(NOW))).toBe('25m');
    expect(seatedFor(null) ?? seatedFor('2027-01-01T00:00:00Z', Date.parse(NOW))).toBeNull();
  });
});

const breakMocks = vi.hoisted(() => ({ rpc: vi.fn(), guard: vi.fn() }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ rpc: breakMocks.rpc }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { write: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/auth', () => ({ guardWriteStaff: breakMocks.guard }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'fixture' }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

describe('POST /games/:id/break with the feeder order', () => {
  const game = '00000000-0000-4000-8000-000000000007';
  const requestId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  async function post(body) {
    const { default: handler } = await import('../../pages/api/games/[id]/break.js');
    const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), headersSent: false };
    await handler({ method: 'POST', query: { id: game }, body }, res);
    return res;
  }
  beforeEach(() => {
    breakMocks.rpc.mockReset();
    breakMocks.guard.mockReset();
    breakMocks.guard.mockResolvedValue({ id: 'floor-1', venue_id: 1996, role: 'floor' });
    breakMocks.rpc.mockImplementation((_name, { p_plan }) => Promise.resolve({ data: { preview: 'f'.repeat(32), ...(p_plan.order ? { order: p_plan.order } : {}) }, error: null }));
  });

  it('reviews and confirms a feeder break with the order inside the plan', async () => {
    expect((await post(feederBreakPreviewBody())).status).toHaveBeenCalledWith(200);
    expect(breakMocks.rpc.mock.calls[0][1].p_plan).toEqual({ game_id: game, dry_run: true, order: 'feeder' });
    await post(feederBreakConfirmBody('f'.repeat(32), requestId));
    expect(breakMocks.rpc.mock.calls[1][1]).toEqual({ p_venue: 1996, p_key: requestId,
      p_plan: { game_id: game, dry_run: false, expected: 'f'.repeat(32), order: 'feeder' } });
  });

  it('refuses the review when the database planned an ordinary break instead of a feeder break', async () => {
    breakMocks.rpc.mockResolvedValue({ data: { preview: 'f'.repeat(32), moves: [] }, error: null });
    const refused = await post(feederBreakPreviewBody());
    expect(refused.status).toHaveBeenCalledWith(409);
    const answer = refused.json.mock.calls[0][0];
    expect(answer.error.code).toBe('FEEDER_BREAK_UNAVAILABLE');
    expect(JSON.stringify(answer)).not.toContain('f'.repeat(32));
  });

  it('leaves a plain break exactly as it was and refuses an unknown order', async () => {
    await post({ dry_run: true });
    expect(breakMocks.rpc.mock.calls[0][1].p_plan).toEqual({ game_id: game, dry_run: true });
    breakMocks.rpc.mockClear();
    expect((await post({ dry_run: true, order: 'newest' })).status).toHaveBeenCalledWith(400);
    expect((await post(feederBreakConfirmBody('', requestId))).status).toHaveBeenCalledWith(409);
    expect(breakMocks.rpc).not.toHaveBeenCalled();
  });

  it('still needs a supervisor role', async () => {
    breakMocks.guard.mockResolvedValue({ id: 'brush-1', venue_id: 1996, role: 'brush' });
    expect((await post(feederBreakPreviewBody())).status).toHaveBeenCalledWith(403);
    expect(breakMocks.rpc).not.toHaveBeenCalled();
  });
});

describe('the feeder dialogs and files', () => {
  it('registers the break dialog and carries no dash characters, emoji or yellow', () => {
    expect(SATIN_DIALOG_IDS['waitlist-break-feeder']).toBe('src/components/commander/waitlist/BreakFeederDialog.jsx');
    expect(read('src/components/commander/waitlist/BreakFeederDialog.jsx')).toContain('id="waitlist-break-feeder"');
    for (const file of ['src/components/commander/waitlist/BreakFeederDialog.jsx', 'src/components/commander/waitlist/FeederOrderSetting.jsx',
      'src/lib/commander/feederBreak.js', 'src/lib/commander/feederOrder.js', 'src/lib/commander/feederOrderServer.js',
      'supabase/migrations/20261223051732_commander_feeder_order_and_feeder_break.sql', 'tests/fixtures/feeder-order-proof.sql']) {
      expect(read(file), file).not.toMatch(/[\u2012-\u2015]|\p{Extended_Pictographic}/u);
      expect(read(file), file).not.toMatch(/yellow|gold|amber|#(?:ff[c-f][0-9a-f][0-7][0-9a-f]|fbbf24|f59e0b|facc15|eab308)\b/i);
    }
  });

  it('the break dialog confirms only a plan the server reviewed', () => {
    const dialog = read('src/components/commander/waitlist/BreakFeederDialog.jsx');
    expect(dialog).toContain('await onSubmit({ expected: reviewed.preview });');
    expect(dialog).toContain('disabled={busy || reviewing || !reviewed || !local.ok}');
    expect(dialog).toContain('setReviewed(null);');
  });
});
