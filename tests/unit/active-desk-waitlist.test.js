import { expect, it, vi } from 'vitest';
import { activeDeskWaitlist } from '../../src/lib/commander/activeDeskWaitlist';

it('reads beyond 200 active players in one venue and returns queue order', async () => {
  const rows = Array.from({ length: 205 }, (_, id) => ({ id: id + 1, position: 205 - id }));
  let cursor = 0;
  const db = { from: vi.fn(() => query) };
  const query = { select: () => query, eq: vi.fn(() => query), in: vi.fn(() => query),
    order: () => query, limit: () => query, gt: (_, next) => { cursor = next; return query; },
    then: resolve => resolve({ data: rows.filter(row => row.id > cursor).slice(0, 200) }) };
  const { data } = await activeDeskWaitlist(db, 42);
  expect(data.map(row => row.position)).toEqual(rows.map(row => row.id));
  expect(query.eq).toHaveBeenCalledWith('venue_id', 42);
  expect(query.in).toHaveBeenCalledWith('status', ['waiting', 'called']);
});
