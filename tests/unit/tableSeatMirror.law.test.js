/**
 * LAW: a route that empties a game seat also empties the table seat.
 *
 * Seating reads commander_seats AND commander_table_seats and refuses the seat
 * if either says "occupied". On 2026-12-06 Close Day emptied only the first,
 * so the next day four seats on reopened tables were refused as taken.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  releaseAllTableSeatsForVenue,
  releaseTableSeatsForGameSeats,
  releaseGameSeatForTableSeat,
  occupyGameSeatForTableSeat,
  seatOnlyPlayers,
} from '../../src/lib/commander/tableSeatMirror';

const API_ROOT = path.join(process.cwd(), 'pages', 'api');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// Finds `.from('commander_seats') ... .update({ ... status: 'empty' ... })`.
function emptiesGameSeats(source) {
  const re = /from\(\s*['"]commander_seats['"]\s*\)\s*\.update\(\s*\{[^}]*status:\s*['"]empty['"]/g;
  return re.test(source);
}

describe('table seat mirror law', () => {
  it('every route that empties commander_seats also releases commander_table_seats', () => {
    const offenders = [];
    for (const file of walk(API_ROOT)) {
      const source = fs.readFileSync(file, 'utf8');
      if (!emptiesGameSeats(source)) continue;
      const releasesMirror = source.includes('commander_table_seats') || source.includes('tableSeatMirror');
      if (!releasesMirror) offenders.push(path.relative(process.cwd(), file));
    }
    expect(offenders).toEqual([]);
  });

  it('every route that empties commander_table_seats also releases the game seat', () => {
    const re = /from\(\s*['"]commander_table_seats['"]\s*\)\s*\.update\(\s*\{[^}]*status:\s*['"]empty['"]/;
    const offenders = [];
    for (const file of walk(API_ROOT)) {
      const source = fs.readFileSync(file, 'utf8');
      if (!re.test(source)) continue;
      const releasesGameSeat = /from\(\s*['"]commander_seats['"]\s*\)/.test(source) || source.includes('tableSeatMirror');
      if (!releasesGameSeat) offenders.push(path.relative(process.cwd(), file));
    }
    expect(offenders).toEqual([]);
  });

  it('every route that fills a table seat also fills the game seat', () => {
    const fills = /from\(\s*['"]commander_table_seats['"]\s*\)\s*\.(?:upsert|update|insert)\(\s*\{[^}]*status:\s*['"]occupied['"]/;
    const offenders = [];
    for (const file of walk(API_ROOT)) {
      const source = fs.readFileSync(file, 'utf8');
      if (!fills.test(source)) continue;
      const fillsGameSeat = /from\(\s*['"]commander_seats['"]\s*\)/.test(source) || source.includes('occupyGameSeatForTableSeat');
      if (!fillsGameSeat) offenders.push(path.relative(process.cwd(), file));
    }
    expect(offenders).toEqual([]);
  });

  it('every route that fills a game seat also fills the table seat', () => {
    const fills = /from\(\s*['"]commander_seats['"]\s*\)\s*\.(?:upsert|update|insert)\(\s*\{[^}]*status:\s*['"]occupied['"]/;
    const offenders = [];
    for (const file of walk(API_ROOT)) {
      const source = fs.readFileSync(file, 'utf8');
      if (!fills.test(source)) continue;
      if (!source.includes('commander_table_seats')) offenders.push(path.relative(process.cwd(), file));
    }
    expect(offenders).toEqual([]);
  });

  it('the dealer and player tablets list seats held without a time session', () => {
    for (const rel of ['dealer/tablet-data.js', 'dealer/sessions/index.js']) {
      const source = fs.readFileSync(path.join(API_ROOT, rel), 'utf8');
      expect(source).toContain('fetchSeatOnlyPlayers');
    }
  });

  it('the detector sees a bare game-seat release', () => {
    expect(emptiesGameSeats(`sb.from('commander_seats').update({ status: 'empty', player_id: null })`)).toBe(true);
    expect(emptiesGameSeats(`sb.from('commander_seats').update({ status: 'away' })`)).toBe(false);
  });
});

function fakeSupabase(rows) {
  const calls = [];
  return {
    calls,
    from(table) {
      const call = { table, op: 'select', filters: {}, payload: null };
      calls.push(call);
      const q = {
        select() { return q; },
        order() { return q; },
        limit() { return q; },
        update(payload) { call.op = 'update'; call.payload = payload; return q; },
        eq(k, v) { call.filters[k] = v; return q; },
        neq(k, v) { call.filters[`not:${k}`] = v; return q; },
        in(k, v) { call.filters[k] = v; return q; },
        then(resolve) { resolve({ data: call.op === 'select' ? (rows[table] || []) : null, error: null }); },
      };
      return q;
    },
  };
}

describe('table seat mirror helpers', () => {
  it('Close Day release targets every non-empty table seat of that venue only', async () => {
    const sb = fakeSupabase({});
    await releaseAllTableSeatsForVenue(sb, 3705);
    expect(sb.calls).toHaveLength(1);
    expect(sb.calls[0].table).toBe('commander_table_seats');
    expect(sb.calls[0].payload).toEqual({ status: 'empty', player_name: null, member_id: null, seated_at: null });
    expect(sb.calls[0].filters).toEqual({ venue_id: 3705, 'not:status': 'empty' });
  });

  it('does nothing without a venue', async () => {
    const sb = fakeSupabase({});
    await releaseAllTableSeatsForVenue(sb, null);
    expect(sb.calls).toHaveLength(0);
  });

  it('maps a game seat to its venue, table number and seat number', async () => {
    const sb = fakeSupabase({
      commander_games: [{ id: 'g1', venue_id: 3705, table_id: 't1' }],
      commander_tables: [{ id: 't1', table_number: 4 }],
    });
    const out = await releaseTableSeatsForGameSeats(sb, [{ game_id: 'g1', seat_number: 6 }]);
    expect(out).toEqual({ released: 1, error: null });
    const update = sb.calls.find((c) => c.op === 'update');
    expect(update.table).toBe('commander_table_seats');
    expect(update.filters).toEqual({ venue_id: 3705, table_number: 4, seat_number: 6 });
  });

  it('skips a seat whose game has no table rather than releasing the wrong one', async () => {
    const sb = fakeSupabase({ commander_games: [{ id: 'g1', venue_id: 3705, table_id: null }] });
    const out = await releaseTableSeatsForGameSeats(sb, [{ game_id: 'g1', seat_number: 2 }]);
    expect(out.released).toBe(0);
    expect(sb.calls.some((c) => c.op === 'update')).toBe(false);
  });

  it('a seat with a time session is left to the session; other held seats appear with no clock', () => {
    const out = seatOnlyPlayers(
      [{ seat_number: 2, session_id: 'real' }],
      [{ seat_number: 2, player_name: 'Has Session' }, { seat_number: 5, player_name: 'Ava Stone', seated_at: 'x' }],
      1
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      session_id: 'seat-1-5', seat_number: 5, player_name: 'Ava Stone',
      time_remaining: null, is_expired: false, is_untimed_seat: true,
    });
  });

  it('emptying a table seat empties the running game seat and recounts the game', async () => {
    const sb = fakeSupabase({
      commander_tables: [{ id: 't1' }],
      commander_games: [{ id: 'g1' }],
      commander_seats: [{ id: 's1', player_id: 'p1', player_name: 'Ava Stone', buyin_amount: 300 }],
    });
    const out = await releaseGameSeatForTableSeat(sb, { venueId: 3705, tableNumber: 1, seatNumber: 5 });
    expect(out.released).toBe(1);
    expect(out.previous[0].player_name).toBe('Ava Stone');
    const seatUpdate = sb.calls.find((c) => c.op === 'update' && c.table === 'commander_seats');
    expect(seatUpdate.payload.status).toBe('empty');
    expect(seatUpdate.filters).toMatchObject({ game_id: 'g1', seat_number: 5 });
    const gameUpdate = sb.calls.find((c) => c.op === 'update' && c.table === 'commander_games');
    expect(gameUpdate.payload).toEqual({ current_players: 1 });
  });

  it('a table with no running game changes nothing', async () => {
    const sb = fakeSupabase({ commander_tables: [{ id: 't1' }], commander_games: [] });
    const out = await releaseGameSeatForTableSeat(sb, { venueId: 3705, tableNumber: 1, seatNumber: 5 });
    expect(out.released).toBe(0);
    expect(sb.calls.some((c) => c.op === 'update')).toBe(false);
    const moved = await occupyGameSeatForTableSeat(sb, { venueId: 3705, tableNumber: 1, seatNumber: 5, player: { player_name: 'A' } });
    expect(moved.occupied).toBe(0);
  });
});
