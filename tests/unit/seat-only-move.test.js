import { describe, it, expect, vi, afterEach } from 'vitest';
import { moveSeatOnlyPlayer } from '../../pages/api/dealer/session-action.js';

const TOKEN = '88888888-8888-4888-8888-888888888888';
const KEY = '99999999-9999-4999-8999-999999999999';
const baseSeat = () => ({ venue_id: 1, table_number: 1, seat_number: 4, status: 'occupied', player_name: 'Bob', occupancy_id: TOKEN, current_chips: 100 });
const move = { venueId: 1, fromTable: 1, fromSeat: 4, targetSeat: 6, targetTable: 2 };
function response(p, seat = baseSeat()) {
  return { action: 'move', player_name: seat.player_name, from_table: p.source_table_number, from_seat: p.source_seat_number,
    to_table: p.target_table_number, to_seat: p.target_seat_number, session_id: null, occupancy_id: seat.occupancy_id, current_chips: seat.current_chips };
}
function fakeDb(seat = baseSeat()) {
  const writes = [];
  const db = { writes, from: vi.fn(() => {
    const q = { select: () => q, eq: () => q, limit: async () => ({ data: seat ? [{ ...seat }] : [], error: null }),
      update: value => { writes.push(value); throw new Error('Move must not write outside its transaction'); },
      upsert: value => { writes.push(value); throw new Error('Move must not write outside its transaction'); } };
    return q;
  }) };
  db.rpc = vi.fn(async (_fn, args) => seat
    ? { data: response(args.p_move, seat), error: null }
    : { data: null, error: { code: 'P0404', message: 'No player is seated at this seat.' } });
  return db;
}
function fakeRes() {
  return { code: 0, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
}
afterEach(() => vi.unstubAllGlobals());

describe('moving a player who was seated from the waitlist desk', () => {
  it('uses one transaction and preserves the existing successful move response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 202 })));
    const db = fakeDb(), res = fakeRes();
    await moveSeatOnlyPlayer(res, db, move);
    expect(res.code).toBe(200);
    expect(res.body.data).toMatchObject({ action: 'move', player_name: 'Bob', from_table: 1, from_seat: 4, to_table: 2, to_seat: 6, session_id: null });
    expect(db.rpc).toHaveBeenCalledWith('commander_tablet_move_untimed_seat', {
      p_venue: 1, p_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
      p_move: { source_table_number: 1, source_seat_number: 4, target_table_number: 2, target_seat_number: 6, source_occupancy_id: TOKEN },
    });
    expect(db.writes).toEqual([]);
  });

  it('refuses an occupied target seat from the locked transaction result', async () => {
    const db = fakeDb(), res = fakeRes();
    db.rpc.mockResolvedValue({ data: null, error: { code: 'P0400', message: 'The target seat is occupied. Choose an open seat.' } });
    await moveSeatOnlyPlayer(res, db, move);
    expect(res.code).toBe(400);
    expect(db.writes).toEqual([]);
  });

  it('answers 404 when no player holds the seat and there is no committed receipt', async () => {
    const res = fakeRes();
    await moveSeatOnlyPlayer(res, fakeDb(null), move);
    expect(res.code).toBe(404);
  });

  it('retains a newer count committed between the API snapshot and the locked move', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 202 })));
    const seat = baseSeat(), db = fakeDb(seat), res = fakeRes();
    db.rpc.mockImplementation(async (_fn, args) => {
      // A concurrent dealer saved this after the API obtained its identity snapshot.
      seat.current_chips = 200;
      expect(args.p_move).not.toHaveProperty('current_chips');
      expect(args.p_move).not.toHaveProperty('expected_chip_count');
      return { data: response(args.p_move, seat), error: null };
    });
    await moveSeatOnlyPlayer(res, db, move);
    expect(res.code).toBe(200);
    expect(res.body.data.current_chips).toBe(200);
    expect(db.writes).toEqual([]);
  });

  it('keeps same-table moves and forwards explicit sitting/count/request preconditions', async () => {
    const db = fakeDb(), res = fakeRes();
    await moveSeatOnlyPlayer(res, db, { ...move, targetTable: undefined, moveOptions: { request_id: KEY, expected_occupancy_id: TOKEN, expected_chip_count: 100 } });
    expect(res.code).toBe(200);
    expect(db.rpc.mock.calls[0][1]).toMatchObject({ p_key: KEY, p_move: { target_table_number: 1, expected_occupancy_id: TOKEN, expected_chip_count: 100 } });
  });

  it('allows a committed receipt to replay even after the source seat has emptied', async () => {
    const db = fakeDb(null), res = fakeRes();
    db.rpc.mockImplementation(async (_fn, args) => ({ data: response(args.p_move), error: null }));
    await moveSeatOnlyPlayer(res, db, { ...move, moveOptions: { request_id: KEY } });
    expect(res.code).toBe(200);
    expect(db.rpc.mock.calls[0][1]).toMatchObject({ p_key: KEY, p_move: { source_occupancy_id: null } });
  });

  it.each([
    { request_id: 'invalid' }, { expected_occupancy_id: 'invalid' }, { expected_chip_count: -1 }, { expected_chip_count: 0.5 },
  ])('rejects malformed move preconditions before the RPC: %j', async (moveOptions) => {
    const db = fakeDb(), res = fakeRes();
    await moveSeatOnlyPlayer(res, db, { ...move, moveOptions });
    expect(res.code).toBe(400);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each([
    { data: null, error: { code: 'P0409', message: 'The selected player changed. Refresh before moving.' }, status: 409 },
    { data: null, error: { message: 'database unavailable' }, status: 503 },
    { data: null, error: null, status: 503 },
    { data: { action: 'move', from_table: 99 }, error: null, status: 503 },
  ])('never fabricates success for a refused or unconfirmed move: %j', async ({ data, error, status }) => {
    const db = fakeDb(), res = fakeRes();
    db.rpc.mockResolvedValue({ data, error });
    await moveSeatOnlyPlayer(res, db, move);
    expect(res.code).toBe(status);
    expect(res.body.success).toBe(false);
    expect(db.writes).toEqual([]);
  });
});
