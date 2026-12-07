import { describe, it, expect } from 'vitest';
import { moveSeatOnlyPlayer } from '../../pages/api/dealer/session-action.js';

// QA sweep 2026-12-07: players seated from the waitlist desk have no
// time-billing session, and Move / Table Change answered 404 for all of them.

function fakeDb(tables) {
  const writes = [];
  const q = (name) => {
    const st = { name, filters: [], op: 'select', payload: null };
    const rows = () => (tables[name] || []).filter((r) => st.filters.every(([k, v, kind]) => (kind === 'in' ? v.includes(r[k]) : r[k] === v)));
    const api = {
      select() { return api; },
      eq(k, v) { st.filters.push([k, v]); return api; },
      in(k, v) { st.filters.push([k, v, 'in']); return api; },
      neq() { return api; },
      order() { return api; },
      limit() { return Promise.resolve({ data: st.op === 'select' ? rows() : [], error: null }); },
      maybeSingle() { return Promise.resolve({ data: rows()[0] || null, error: null }); },
      update(p) { st.op = 'update'; st.payload = p; writes.push(st); return api; },
      upsert(p) { st.op = 'upsert'; st.payload = p; writes.push(st); return Promise.resolve({ error: null }); },
      then(res) {
        if (st.op === 'update') rows().forEach((r) => Object.assign(r, st.payload));
        return Promise.resolve({ data: st.op === 'select' ? rows() : rows().map((r) => ({ id: r.id })), error: null }).then(res);
      },
    };
    return api;
  };
  return { from: q, writes };
}

function fakeRes() {
  const r = { code: 0, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

describe('moving a player who was seated from the waitlist desk', () => {
  const base = () => ({
    commander_table_seats: [{ venue_id: 1, table_number: 1, seat_number: 4, status: 'occupied', player_name: 'Bob', member_id: null }],
    commander_tables: [{ id: 't1', venue_id: 1, table_number: 1, max_seats: 9 }, { id: 't2', venue_id: 1, table_number: 2, max_seats: 9 }],
    commander_table_sessions: [],
    commander_games: [],
    commander_seats: [],
  });

  it('moves the seat instead of answering 404', async () => {
    const db = fakeDb(base());
    const res = fakeRes();
    await moveSeatOnlyPlayer(res, db, { venueId: 1, fromTable: 1, fromSeat: 4, targetSeat: 6, targetTable: 2 });
    expect(res.code).toBe(200);
    expect(res.body.data).toMatchObject({ player_name: 'Bob', from_table: 1, from_seat: 4, to_table: 2, to_seat: 6 });
    const up = db.writes.find((w) => w.op === 'upsert');
    expect(up.payload).toMatchObject({ table_number: 2, seat_number: 6, status: 'occupied', player_name: 'Bob' });
  });

  it('refuses an occupied target seat', async () => {
    const t = base();
    t.commander_table_seats.push({ venue_id: 1, table_number: 2, seat_number: 6, status: 'occupied', player_name: 'Kiki' });
    const res = fakeRes();
    await moveSeatOnlyPlayer(res, fakeDb(t), { venueId: 1, fromTable: 1, fromSeat: 4, targetSeat: 6, targetTable: 2 });
    expect(res.code).toBe(400);
  });

  it('answers 404 only when nobody holds the seat', async () => {
    const res = fakeRes();
    await moveSeatOnlyPlayer(res, fakeDb(base()), { venueId: 1, fromTable: 1, fromSeat: 2, targetSeat: 6 });
    expect(res.code).toBe(404);
  });
});
