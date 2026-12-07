import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { isRestorable, isEmptySnapshot, summarizeSnapshot, restoreRoomSnapshot, SNAPSHOT_MAX_AGE_MS } from '../../src/lib/commander/roomSnapshot';

const NOW = Date.parse('2026-12-07T05:00:00Z');
const snap = {
  taken_at: new Date(NOW - 60000).toISOString(),
  games: [{ id: 'g1', table_id: 't1', status: 'running' }, { id: 'g2', table_id: 't2', status: 'running' }],
  tables: [
    { id: 't1', table_number: 1, status: 'in_use', current_game_id: 'g1', mode: 'cash', table_purpose: 'cash', game_type: 'nlhe', stakes: '1/3' },
    { id: 't2', table_number: 2, status: 'in_use', current_game_id: 'g2', mode: 'cash', table_purpose: 'cash', game_type: 'nlhe', stakes: '2/5' },
  ],
  seats: [
    { id: 's1', game_id: 'g1', seat_number: 3, status: 'occupied', player_name: 'Ava Stone' },
    { id: 's2', game_id: 'g2', seat_number: 5, status: 'occupied', player_name: 'Sam Oak' },
  ],
  table_seats: [
    { table_number: 1, seat_number: 3, status: 'occupied', player_name: 'Ava Stone' },
    { table_number: 2, seat_number: 5, status: 'occupied', player_name: 'Sam Oak' },
  ],
  waitlist: [{ id: 'w1', status: 'waiting' }, { id: 'w2', status: 'called' }],
  restored_at: null,
};

function fakeSupabase(currentTables) {
  const calls = [];
  return {
    calls,
    from(table) {
      const call = { table, op: 'select', filters: {}, payload: null };
      calls.push(call);
      const q = {
        select() { return q; }, limit() { return q; }, order() { return q; },
        update(p) { call.op = 'update'; call.payload = p; return q; },
        eq(k, v) { call.filters[k] = v; return q; },
        in(k, v) { call.filters[k] = v; return q; },
        then(resolve) {
          if (call.op === 'select' && table === 'commander_tables') return resolve({ data: currentTables, error: null });
          const ids = Array.isArray(call.filters.id) ? call.filters.id : [call.filters.id];
          resolve({ data: call.op === 'update' ? ids.filter(Boolean).map((id) => ({ id })) : [], error: null });
        },
      };
      return q;
    },
  };
}

describe('close day room snapshot', () => {
  it('is restorable only when recent, non-empty and unused', () => {
    expect(isRestorable(snap, NOW)).toBe(true);
    expect(isRestorable({ ...snap, restored_at: 'x' }, NOW)).toBe(false);
    expect(isRestorable({ ...snap, taken_at: new Date(NOW - SNAPSHOT_MAX_AGE_MS - 1000).toISOString() }, NOW)).toBe(false);
    expect(isRestorable({ taken_at: snap.taken_at, games: [], tables: [], seats: [], table_seats: [], waitlist: [] }, NOW)).toBe(false);
    expect(isEmptySnapshot(null)).toBe(true);
  });

  it('summarises what would come back', () => {
    expect(summarizeSnapshot(snap)).toEqual({ taken_at: snap.taken_at, games: 2, players: 2, waitlist: 2 });
  });

  it('puts back a free table, its game, seats and the waitlist', async () => {
    const sb = fakeSupabase([{ id: 't1', status: 'available', current_game_id: null }, { id: 't2', status: 'available', current_game_id: null }]);
    const counts = await restoreRoomSnapshot(sb, 3705, { id: 'log1', details: snap }, 'now');
    expect(counts).toMatchObject({ games_reopened: 2, tables_restored: 2, seats_restored: 2, waitlist_restored: 2, skipped_tables: 0 });
    const mark = sb.calls.find((c) => c.table === 'commander_system_log' && c.op === 'update');
    expect(mark.payload.details.restored_at).toBe('now');
  });

  it('never overwrites a table staff have reused since the close', async () => {
    const sb = fakeSupabase([{ id: 't1', status: 'available', current_game_id: null }, { id: 't2', status: 'in_use', current_game_id: 'new-game' }]);
    const counts = await restoreRoomSnapshot(sb, 3705, { id: 'log1', details: snap }, 'now');
    expect(counts.skipped_tables).toBe(1);
    expect(counts.tables_restored).toBe(1);
    expect(counts.games_reopened).toBe(1);
    const touched = (t) => sb.calls.filter((c) => c.op === 'update' && c.table === t);
    expect(touched('commander_tables').map((c) => c.filters.id)).toEqual(['t1']);
    expect(touched('commander_seats').map((c) => c.filters.id)).toEqual(['s1']);
    expect(touched('commander_table_seats').map((c) => c.filters.table_number)).toEqual([1]);
  });

  it('close day photographs the room before closing it, and closes breaking games too', () => {
    const src = fs.readFileSync('pages/api/close-day.js', 'utf8');
    expect(src.indexOf('captureRoomSnapshot(supabase, venueId, nowIso)')).toBeGreaterThan(0);
    expect(src.indexOf('captureRoomSnapshot(supabase, venueId, nowIso)')).toBeLessThan(src.indexOf(".update({ status: 'closed', closed_at: nowIso })"));
    // QA wave 2 E: 'waiting' games are open too (Force Close reported 0 closed).
    expect(src).toMatch(/\.in\('status', OPEN_GAME_STATUSES\)\s*\.select\('id'\);\s*if \(gamesErr\)/);
    expect(src).toContain("export const OPEN_GAME_STATUSES = ['running', 'breaking', 'waiting'];");
    expect(src).toMatch(/action === 'restore_room'/);
  });
});
