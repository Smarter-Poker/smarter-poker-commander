import { describe, it, expect } from 'vitest';
import { mergeLiveTablesWithGames } from '../../src/lib/commander/liveFloorSource';

// QA sweep 2026-12-07: two players seated from the waitlist desk on each
// table, yet the public embed feed and venue snapshot reported 9 open seats
// per table, because only time-billing sessions were counted.
describe('liveFloorSource counts players seated from the waitlist desk', () => {
  it('uses the game row player count when there are no sessions', () => {
    const merged = mergeLiveTablesWithGames(
      [{ id: 't1', table_number: 1, status: 'in_use', mode: 'cash', game_type: 'nlh', stakes: '$1/$2', max_seats: 9 }],
      [],
      [{ id: 'g1', table_id: 't1', status: 'running', current_players: 2, max_players: 9 }]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].current_players).toBe(2);
  });

  it('keeps the session count when it is the larger number', () => {
    const merged = mergeLiveTablesWithGames(
      [{ id: 't1', table_number: 1, status: 'in_use', mode: 'cash', max_seats: 9 }],
      [{ table_number: 1, status: 'active' }, { table_number: 1, status: 'active' }, { table_number: 1, status: 'paused' }],
      [{ id: 'g1', table_id: 't1', status: 'running', current_players: 1 }]
    );
    expect(merged[0].current_players).toBe(3);
  });
});
