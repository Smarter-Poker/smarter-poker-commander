import { describe, expect, it } from 'vitest';
import { floorAttentionRows, floorFeeds } from '../../src/lib/commander/floorAttention';
const [calls, dealers, moves] = floorFeeds;
const now = Date.parse('2026-12-10T15:00:00Z');
const openCall = { id: 'call/a', priority: 'urgent', status: 'pending', reason: 'chip_fill', table_number: 12, created_at: '2026-12-10T14:51:00Z' };
describe('floor attention and handoff', () => {
  it('distinguishes unclaimed urgent calls from handed-off work and links to the call', () => {
    const queue = [openCall, { ...openCall, id: 'b', status: 'acknowledged', responded_by_name: 'Alex' }, { ...openCall, id: 'c', status: 'resolved' }];
    expect(floorAttentionRows(calls, queue, false, now)).toEqual([expect.objectContaining({
      href: '/commander/floor-calls?callId=call%2Fa', detail: 'Unclaimed · 9 min',
    })]);
    expect(floorAttentionRows(calls, queue, true, now).map(row => row.detail)).toEqual(['Unclaimed · 9 min', 'Alex · 9 min']);
  });
  it('links to active uncovered tables and move-ready games only', () => {
    expect(floorAttentionRows(dealers, { string_slots: [{ table_id: 'a', dealer_id: 'b' }, { table_id: 'c', table_number: 3 }] }, false, now))
      .toEqual([expect.objectContaining({ href: '/commander/dealer-rotation?tableId=c' })]);
    expect(floorAttentionRows(moves, { move_alerts: [{ must_move_game_id: 'g', from_table: 1, to_table: 2 }] }, false, now))
      .toEqual([expect.objectContaining({ href: '/commander/must-move?gameId=g' })]);
  });
  it('distinguishes an unavailable feed from an empty one', () => {
    expect(() => floorAttentionRows(moves, {}, false, now)).toThrow();
    expect(floorAttentionRows(moves, { move_alerts: [] }, false, now)).toEqual([]);
  });
});

import { restoreDashboardCategory } from '../../src/lib/commander/dashboardReturn';
it('recovers a same-origin category on expiry without replacing another destination', () => {
  const origin = 'https://commander.smarter.poker';
  const local = origin + '/commander/dashboard?card=floor&irrelevant=1';
  let value = '/commander/dashboard';
  const storage = { getItem: () => value, setItem: (_, item) => { value = item; } };
  restoreDashboardCategory(storage, 'https://example.org/commander/dashboard?card=floor', origin);
  expect(value).toBe('/commander/dashboard');
  restoreDashboardCategory(storage, local, origin);
  expect(value).toBe('/commander/dashboard?card=floor');
  value = '/commander/table-tablets';
  restoreDashboardCategory(storage, local, origin);
  expect(value).toBe('/commander/table-tablets');
});
