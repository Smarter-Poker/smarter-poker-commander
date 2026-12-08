/**
 * Wave 2 (2026-12-08): POST /api/sessions/[id]/checkout freed every occupied
 * game seat that carried the player's id, in ANY room. A player seated in two
 * rooms (two clubs on one account) lost the other room's seat when the first
 * room checked them out. Real handler, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/errorMonitoring', () => ({ captureException: vi.fn() }));

const { default: checkout } = await import(process.env.W2C_CHECKOUT || '../../pages/api/sessions/[id]/checkout.js');

const CASHIER_A = staffRow('cashier-a', 12, 'cashier');
const seat = (game) => harness.db.tables.commander_seats.find((s) => s.game_id === game);
const tableSeat = (venue) => harness.db.tables.commander_table_seats.find((s) => s.venue_id === venue);

beforeEach(() => {
  harness.reset({
    commander_staff: [CASHIER_A],
    commander_player_sessions: [
      { id: 'sess-a', venue_id: 12, status: 'active', player_id: 'player-1', check_in_at: new Date(Date.now() - 3600e3).toISOString() },
    ],
    commander_games: [
      { id: 'game-a', venue_id: 12, table_id: 'table-a' },
      { id: 'game-b', venue_id: 34, table_id: 'table-b' },
    ],
    commander_tables: [
      { id: 'table-a', venue_id: 12, table_number: 3 },
      { id: 'table-b', venue_id: 34, table_number: 7 },
    ],
    commander_seats: [
      { id: 's-a', game_id: 'game-a', seat_number: 4, player_id: 'player-1', player_name: 'Pat P', status: 'occupied', seated_at: 'x' },
      { id: 's-b', game_id: 'game-b', seat_number: 2, player_id: 'player-1', player_name: 'Pat P', status: 'occupied', seated_at: 'x' },
    ],
    commander_table_seats: [
      { id: 'ts-a', venue_id: 12, table_number: 3, seat_number: 4, status: 'occupied', player_name: 'Pat P' },
      { id: 'ts-b', venue_id: 34, table_number: 7, seat_number: 2, status: 'occupied', player_name: 'Pat P' },
    ],
  });
});

describe('POST /api/sessions/[id]/checkout seat release', () => {
  it('legitimate: the player\'s seat in the session\'s own room is emptied', async () => {
    const res = await call(checkout, { method: 'POST', query: { id: 'sess-a' }, headers: await staffHeader(CASHIER_A) });
    expect(res.statusCode).toBe(200);
    expect(seat('game-a').status).toBe('empty');
    expect(seat('game-a').player_id).toBeNull();
    expect(tableSeat(12).status).toBe('empty');
  });

  it('restricted: the same player\'s seat in another room is left alone', async () => {
    const res = await call(checkout, { method: 'POST', query: { id: 'sess-a' }, headers: await staffHeader(CASHIER_A) });
    expect(res.statusCode).toBe(200);
    expect(seat('game-b').status).toBe('occupied');
    expect(seat('game-b').player_id).toBe('player-1');
    expect(tableSeat(34).status).toBe('occupied');
  });

  it('restricted: when the room\'s games cannot be read no seat anywhere is emptied', async () => {
    harness.db.failTables.commander_games = true;
    const res = await call(checkout, { method: 'POST', query: { id: 'sess-a' }, headers: await staffHeader(CASHIER_A) });
    expect(res.statusCode).toBe(200);
    expect(seat('game-b').status).toBe('occupied');
  });
});
