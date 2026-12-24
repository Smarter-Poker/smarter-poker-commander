/**
 * A table-change request can carry a club member id (2026-12-23). It was sent
 * to the move as the player's account id, so a player seated without a linked
 * account was always "changed" and never moved.
 */
import { it, expect } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import { resolveTableChangeTransferPreview } from '../../pages/api/floor/table-changes';

const seed = (player_id) => createMemoryDb({
  commander_tables: [{ id: 't1', venue_id: 12, table_number: 1, max_seats: 9 }, { id: 't2', venue_id: 12, table_number: 2, max_seats: 9 }],
  commander_games: [{ id: 'g1', venue_id: 12, table_id: 't1', status: 'running', game_type: 'NLH', stakes: '1/3' }, { id: 'g2', venue_id: 12, table_id: 't2', status: 'running', game_type: 'NLH', stakes: '1/3' }],
  commander_seats: [{ id: 's1', game_id: 'g1', seat_number: 4, status: 'occupied', player_id, player_name: 'Ada L' }],
}).client;
const request = { id: 'r1', player_name: 'Ada L', member_id: 'member-1', from_table: 1, to_table: 2, game_type: 'NLH', stakes: '1/3' };

it('names the account on the seat, never the member id on the request', async () => {
  const unlinked = await resolveTableChangeTransferPreview(seed(null), 12, request, 2);
  expect(unlinked.preview).toMatchObject({ can_execute_seat_move: true, source_seat_number: 4, source_player_id: null });
  const linked = await resolveTableChangeTransferPreview(seed('user-1'), 12, request, 2);
  expect(linked.preview.source_player_id).toBe('user-1');
});
