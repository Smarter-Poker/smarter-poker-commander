/**
 * The day close is refused over live room activity, on the server (2026-12-11).
 *
 * The Close Day screen already held sign-off back while a table was open, a
 * time session was running or a name was on the list. The route accepted the
 * close anyway. These pin the server test and its wiring.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { readRoomBlockers, describeRoomBlockers, ROOM_NOT_CLEAR } from '../../src/lib/commander/roomClear';

function fakeSupabase(rows, failing = null) {
  return {
    from(table) {
      const filters = { status: null };
      const q = {
        select: () => q,
        eq: () => q,
        in: (_col, values) => { filters.status = values; return q; },
        limit: async () => (table === failing
          ? { data: null, error: new Error('boom') }
          : { data: (rows[table] || []).filter((r) => filters.status.includes(r.status)), error: null }),
      };
      return q;
    },
  };
}

describe('readRoomBlockers', () => {
  it('reports a clear room when nothing is live', async () => {
    const out = await readRoomBlockers(fakeSupabase({
      commander_tables: [{ id: 1, status: 'available', mode: 'cash' }],
      commander_table_sessions: [{ id: 1, status: 'ended' }],
      commander_waitlist: [{ id: 1, status: 'seated' }, { id: 2, status: 'removed' }],
    }), 7);
    expect(out.clear).toBe(true);
    expect(out.counts).toEqual({ open_tables: 0, active_sessions: 0, waitlist: 0, open_drawers: 0 });
  });

  it('counts open and reserved tables, live sessions and waiting or called names', async () => {
    const out = await readRoomBlockers(fakeSupabase({
      commander_tables: [
        { id: 1, status: 'in_use', mode: 'cash' },
        { id: 2, status: 'reserved', mode: 'cash' },
        { id: 3, status: 'in_use', mode: 'inactive' },
      ],
      commander_table_sessions: [{ id: 1, status: 'active' }, { id: 2, status: 'paused' }, { id: 3, status: 'meal_break' }],
      commander_waitlist: [{ id: 1, status: 'waiting' }, { id: 2, status: 'called' }],
      commander_cashier_drawers: [{ id: 1, status: 'open' }, { id: 2, status: 'counting' }, { id: 3, status: 'closed' }],
    }), 7);
    expect(out.clear).toBe(false);
    expect(out.counts).toEqual({ open_tables: 2, active_sessions: 3, waitlist: 2, open_drawers: 2 });
    expect(describeRoomBlockers(out.counts)).toBe(
      'Room Is Not Clear: 2 Open Table(s), 3 Active Session(s), 2 Waitlist Entry(s), 2 Cashier Drawer(s) Not Closed. Return To The Checklist And Clear The Room First.',
    );
  });

  it.each(['commander_tables', 'commander_table_sessions', 'commander_waitlist', 'commander_cashier_drawers'])(
    'returns an error, never a clear room, when %s cannot be read', async (table) => {
      const out = await readRoomBlockers(fakeSupabase({}, table), 7);
      expect(out.error).toBeTruthy();
      expect(out.clear).toBeUndefined();
    },
  );
});

describe('the route and the screen use it', () => {
  const route = fs.readFileSync('pages/api/close-day.js', 'utf8');
  const page = fs.readFileSync('pages/commander/close-day.js', 'utf8');
  const closeDay = route.slice(route.indexOf('async function closeDay('));

  it('checks the room before the close row is written, and refuses on a failed read', () => {
    const check = closeDay.indexOf('readRoomBlockers(supabase, venueId)');
    const write = closeDay.search(/\.from\('commander_day_closes'\)\s*\.(?:update|upsert)\(/);
    expect(check).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(check);
    expect(closeDay).toContain('if (room.error)');
    expect(closeDay).toContain('code: ROOM_NOT_CLEAR');
    expect(closeDay).toContain('code: ROOM_STATE_UNAVAILABLE');
  });

  it('reloads the checklist when the server finds activity the screen missed', () => {
    expect(ROOM_NOT_CLEAR).toBe('ROOM_NOT_CLEAR');
    expect(page).toContain("if (code === 'ROOM_NOT_CLEAR') { setCloseRefusal(msg); setStep(1); }");
    expect(page).toContain('if (saveRes.status !== 403 && saveRes.status !== 429) fetchStatus();');
  });
});
