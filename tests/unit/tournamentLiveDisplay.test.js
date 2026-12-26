import { describe, it, expect } from 'vitest';
import { dealerStrings } from '../../src/lib/commander/dealerStrings';
import { prizePoolCounts, tournamentEntryTotal } from '../../src/lib/commander/prizePoolCounts';
import { venueDisplayBrand } from '../../src/lib/commander/venueDisplayBrand';

describe('live tournament display', () => {
  it('keeps separate six-table strings and drops released tables including a break position', () => {
    const rows = [17, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16].map(table_number => ({ table_number }));
    expect(dealerStrings(rows, [11, 17])).toEqual([[5,6,7,9,10,11],[12,13,14,15,16,17]]);
    expect(dealerStrings(rows.filter(t => ![11,13,17].includes(t.table_number)), [11,17]))
      .toEqual([[5,6,7,9,10],[12,14,15,16]]);
    expect(dealerStrings([], [11,17])).toEqual([]);
  });
  it('counts each rebuy once without adding fees or counting cancelled rows, alternates or add-ons', () => {
    const counts = prizePoolCounts([{ status:'active', rebuy_count:2, addon_taken:true },
      { status:'eliminated', rebuy_count:1 }, { status:'cancelled', rebuy_count:2 }, { status:'alternate' }]);
    expect(counts).toEqual({ entries:2, rebuys:3, addons:1 });
    expect(tournamentEntryTotal(counts)).toBe(5);
    expect(counts.entries * 15000 + counts.rebuys * 10000).toBe(60000);
  });
  it('prefers the selected club mark to an old listing only for this venue', () => {
    const v = { id:12, logo_url:'/old.png', club_logo_url:'/club.webp' };
    expect(venueDisplayBrand(v, 12).logo_url).toBe('/club.webp');
    expect(venueDisplayBrand(v, 13).logo_url).toBe('');
    expect(venueDisplayBrand({ ...v, club_logo_url:'javascript:x' },12).logo_url).toBe('/old.png');
  });
});
