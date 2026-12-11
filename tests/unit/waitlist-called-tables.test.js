import { describe, expect, it, vi } from 'vitest';
import { withCalledTables } from '../../src/lib/commander/waitlistCalledTables';

const called = { id: 'player', status: 'called', call_count: 2, last_called_at: '2026-12-10T13:00:00+00:00' };
const waiting = { id: 'next', status: 'waiting' };
const calledAt = '2026-12-10T13:00:00.000Z';

function auditDatabase(events) {
  const query = { eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), in: vi.fn(async () => ({ data: events })) };
  return { from: vi.fn(() => query), query };
}

describe('called table on a room display', () => {
  it('shows the table only for the current call, including after a refresh', async () => {
    const db = auditDatabase([
      { target_id: 'player', metadata: { called_at: calledAt, call_count: 2, table_number: 5 } },
      { target_id: 'player', metadata: { called_at: '2026-12-10T12:55:00.000Z', call_count: 2, table_number: 7 } },
      { target_id: 'next', metadata: { called_at: calledAt, call_count: 2, table_number: 8 } },
    ]);
    expect(await withCalledTables(db, 12, [called, waiting])).toEqual([{ ...called, called_table_number: 5 }, waiting]);
    expect(db.query.eq).toHaveBeenCalledWith('venue_id', 12);
    expect(db.query.in).toHaveBeenCalledWith('metadata->>called_at', [calledAt]);
  });

  it('omits a previous table when a recall has no table or lacks audit evidence', async () => {
    const db = auditDatabase([{ target_id: 'player', metadata: { call_count: 1, called_at: calledAt, table_number: 2 } }]);
    expect(await withCalledTables(db, 12, [called])).toEqual([called]);
  });

  it('will not lose current tables when a full board exceeds the audit filter size', async () => {
    const entries = Array.from({ length: 220 }, (_, i) => ({
      ...called, id: `player-${i}`, last_called_at: new Date(Date.parse(calledAt) + i).toISOString(),
    }));
    const db = auditDatabase([]);
    db.query.in.mockImplementation(async (_, times) => times.length > 100
      ? { error: { code: 'URI_TOO_LONG' } }
      : { data: entries.filter(e => times.includes(e.last_called_at)).map(e => ({
        target_id: e.id, metadata: { called_at: e.last_called_at, call_count: 2, table_number: 5 },
      })) });
    const result = await withCalledTables(db, 12, entries);
    expect(result.map(e => e.called_table_number)).toEqual(entries.map(() => 5));
  });

  it('skips the audit lookup for a board without calls', async () => {
    const db = auditDatabase([]);
    expect(await withCalledTables(db, 12, [waiting])).toEqual([waiting]);
    expect(db.from).not.toHaveBeenCalled();
  });
});
