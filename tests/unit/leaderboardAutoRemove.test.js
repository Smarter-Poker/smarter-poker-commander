/**
 * Leaderboard Auto-Calculate removes the rows it wrote for players who no
 * longer qualify, and nothing else (2026-12-11, Promotions and Displays
 * lane 4). Real entries route on the in-memory database.
 */
import { describe, it, expect, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null }, error: null }) } }),
}));

import { resetWithExtras } from './helpers/cmdbHarness';
import {
  readAutoLedger, droppedAutoKeys, removableAutoRows, nextAutoLedger, sameStamp, AUTO_LEDGER_KEY,
} from '../../src/lib/commander/leaderboardAutoEntries';

const { default: entries } = await import('../../pages/api/leaderboards/[id]/entries.js');

const MANAGER = staffRow('mgr-a', 12, 'manager');
const OLD = '2026-12-10T18:00:00.000Z';
const OLD_PG = '2026-12-10T18:00:00+00:00';

describe('ledger rules', () => {
  it('reads only well-formed ledger entries', () => {
    expect(readAutoLedger(null)).toEqual({});
    expect(readAutoLedger({ [AUTO_LEDGER_KEY]: [] })).toEqual({});
    expect(readAutoLedger({ [AUTO_LEDGER_KEY]: { 'n:a': { last_updated: OLD }, 'n:b': {}, 'n:c': 'x' } })).toEqual({ 'n:a': { last_updated: OLD } });
  });

  it('matches Postgres and JavaScript spellings of one instant', () => {
    expect(sameStamp(OLD, OLD_PG)).toBe(true);
    expect(sameStamp(OLD, '2026-12-10T18:00:00.001Z')).toBe(false);
    expect(sameStamp(null, OLD)).toBe(false);
  });

  it('only ledger rows that are no longer written and untouched since are removable', () => {
    const ledger = { 'n:gone': { last_updated: OLD }, 'n:edited': { last_updated: OLD }, 'n:stay': { last_updated: OLD } };
    const dropped = droppedAutoKeys(ledger, ['n:stay', 'n:new']);
    expect(dropped.sort()).toEqual(['n:edited', 'n:gone']);
    const rows = [
      { id: 1, player_key: 'n:gone', last_updated: OLD_PG },
      { id: 2, player_key: 'n:edited', last_updated: '2026-12-11T09:00:00Z' },
      { id: 3, player_key: 'n:hand', last_updated: OLD },
    ];
    expect(removableAutoRows(rows, ledger, dropped).map((r) => r.id)).toEqual([1]);
    expect(nextAutoLedger([{ player_key: 'n:a' }, {}], 'T')).toEqual({ 'n:a': { last_updated: 'T' } });
  });
});

describe('Auto-Calculate on a High Hand board', () => {
  const seed = (settings) => resetWithExtras({
    commander_staff: [MANAGER],
    commander_leaderboards: [{ id: 'lb-1', venue_id: 12, leaderboard_type: 'high_hand', status: 'active', start_date: null, end_date: null, min_hours: 0, min_sessions: 0, eligible_games: [], settings }],
    commander_high_hands: [{ venue_id: 12, player_id: null, player_name: 'Pat Lane', hand_rank: '7', prize_amount: 100, verified_at: '2026-12-11T01:00:00Z', created_at: '2026-12-11T01:00:00Z' }],
    commander_leaderboard_entries: [
      // Written by an earlier Auto-Calculate, player no longer qualifies.
      { id: 'e-gone', leaderboard_id: 'lb-1', player_key: 'n:gone', player_name: 'Gone', score: 2, last_updated: OLD_PG },
      // Written by Auto-Calculate, then adjusted by hand.
      { id: 'e-edited', leaderboard_id: 'lb-1', player_key: 'n:edited', player_name: 'Edited', score: 9, last_updated: '2026-12-11T09:00:00+00:00' },
      // Added by hand, never in the ledger.
      { id: 'e-hand', leaderboard_id: 'lb-1', player_key: 'n:hand', player_name: 'Hand', score: 1, last_updated: OLD_PG },
    ],
  });
  const calculate = async () => call(entries, {
    method: 'POST', query: { id: 'lb-1' }, headers: await staffHeader(MANAGER), body: { action: 'calculate' },
  });
  const keys = () => harness.db.tables.commander_leaderboard_entries.map((r) => r.player_key);
  const board = () => harness.db.tables.commander_leaderboards[0];

  it('first run after release: no ledger, nothing deleted, ledger started', async () => {
    seed({});
    const res = await calculate();
    expect(res.statusCode).toBe(200);
    expect(keys()).toEqual(expect.arrayContaining(['n:gone', 'n:edited', 'n:hand']));
    const ledger = board().settings[AUTO_LEDGER_KEY];
    const written = Object.keys(ledger);
    expect(written.length).toBe(1);
    expect(written[0]).not.toMatch(/gone|edited|hand/);
    expect(harness.db.writes.filter((w) => w.op === 'delete')).toHaveLength(0);
  });

  it('later run: removes only the untouched auto row of a player who dropped out', async () => {
    seed({ [AUTO_LEDGER_KEY]: { 'n:gone': { last_updated: OLD }, 'n:edited': { last_updated: OLD } }, keep_me: true });
    const res = await calculate();
    expect(res.statusCode).toBe(200);
    expect(keys()).not.toContain('n:gone');
    expect(keys()).toEqual(expect.arrayContaining(['n:edited', 'n:hand']));
    const del = harness.db.writes.filter((w) => w.op === 'delete');
    expect(del).toHaveLength(1);
    expect(del[0].filters).toEqual(expect.arrayContaining([['eq', 'id', 'e-gone'], ['eq', 'last_updated', OLD_PG]]));
    // Other settings survive; the edited row leaves the ledger (it is staff's now).
    expect(board().settings.keep_me).toBe(true);
    expect(Object.keys(board().settings[AUTO_LEDGER_KEY])).not.toContain('n:edited');
  });
});
