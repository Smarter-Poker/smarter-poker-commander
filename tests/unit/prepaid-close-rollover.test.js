import { describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import { currentDayClosedState, transactionDayIsClosed } from '../../src/lib/commander/closedDayGuard';

describe('cashier close and void use the same rollover as Close Day', () => {
  it('refuses a filed prior day after local midnight and honors a current-day reopening', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T08:30:00Z'));
    try {
      const db = createMemoryDb({
        poker_venues: [{id:61, timezone:'America/Chicago'}],
        commander_venue_settings: [{venue_id:61,room_open:false,desk_customization:{tc_config:{business_day_rollover_hour:4}}}],
        commander_day_closes: [{id:'filed',venue_id:61,close_date:'2026-12-09'}],
      });
      expect(await currentDayClosedState(db.client,61)).toMatchObject({closed:true,dayKey:'2026-12-09'});
      expect(await transactionDayIsClosed(db.client,61,'2026-12-10T07:30:00Z')).toBe(true);
      db.tables.commander_venue_settings[0].room_open=true;
      expect(await transactionDayIsClosed(db.client,61,'2026-12-10T07:30:00Z')).toBe(false);
      vi.setSystemTime(new Date('2026-12-10T11:30:00Z'));
      expect(await transactionDayIsClosed(db.client,61,'2026-12-10T07:30:00Z')).toBe(true);
    } finally { vi.useRealTimers(); }
  });
});
