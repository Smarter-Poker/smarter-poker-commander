import { describe, it, expect } from 'vitest';
import { toFloorCageRadarEntries, isEntryPayoutPaid } from '../../src/lib/commander/floorCageRadarEntries';
import { evaluateFloorCageExceptions } from '../../src/lib/commander/tournamentOperationsWave3';

describe('Floor-vs-Cage radar reads the real payout columns', () => {
  it('treats payout_status paid, paid_at or paid_by as paid and voided as unpaid', () => {
    expect(isEntryPayoutPaid({ payout_status: 'paid' })).toBe(true);
    expect(isEntryPayoutPaid({ paid_at: '2026-12-13T20:00:00Z' })).toBe(true);
    expect(isEntryPayoutPaid({ paid_by: 'staff-1' })).toBe(true);
    expect(isEntryPayoutPaid({ payout_status: 'voided', paid_at: '2026-12-13T20:00:00Z' })).toBe(false);
    expect(isEntryPayoutPaid({ payout_status: 'pending' })).toBe(false);
    expect(isEntryPayoutPaid(null)).toBe(false);
  });

  it('never flags a winner the cage already paid', () => {
    const entries = [
      { id: 'a', status: 'eliminated', payout_amount: 500, payout_status: 'paid', paid_at: '2026-12-13T20:00:00Z' },
      { id: 'b', status: 'eliminated', payout_amount: 300, payout_status: null, paid_at: null },
    ];
    const radar = evaluateFloorCageExceptions({ entries: toFloorCageRadarEntries(entries) });
    expect(radar.unpaidItm.map((x) => x.entry_id)).toEqual(['b']);
  });
});
