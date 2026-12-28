import { describe, it, expect } from 'vitest';
import { toFloorCageRadarEntries, isEntryPayoutPaid } from '../../src/lib/commander/floorCageRadarEntries';
import { directorOperations, directorPrizeLabel } from '../../src/lib/commander/directorOperations';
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

describe('Director operations', () => {
  const live = {
    tournament: { id: 'event', status: 'break' },
    entries: [{ status: 'active', table_number: 2, seat_number: 1 }, { status: 'bagged' }],
    stats: { issued_chips: 10000, total_chips: 9400, players_remaining: 2 },
  };
  it('separates counted stacks from chips issued and rejects stale and incomplete readings', () => {
    const state = directorOperations(live, {
      devices: { tournament_id: 'other', assigned: [2], online_tablets: [2] },
      dealers: { tournament: { id: 'event' }, tables: [{ table_number: 2, current_dealer: { over_limit: true } }] },
    });
    expect(state).toMatchObject({ delta: -600, occupied: [2], overdue: [2], missingSeats: 0, missingTablets: null, assigned: null, payments: null });
    expect(directorOperations({ ...live, stats: { ...live.stats, issued_chips: null } }).delta).toBeNull();
    expect(directorOperations({ ...live, entries_page: { has_more: true } }).delta).toBeNull();
  });
  it('separates voids and seats from awards, tracks winners, and never asks to repay', () => {
    const entries = [
      { entry_id: 'one', status: 'winner', payout_amount: 2790, payout_paid: false },
      { entry_id: 'two', status: 'eliminated', payout_amount: 1830, payout_paid: true },
      { entry_id: 'three', status: 'eliminated', payout_amount: 100, payout_voided: true, payout_paid: false },
      { entry_id: 'four', status: 'eliminated', payout_amount: 350, seat_award: true },
    ];
    expect(evaluateFloorCageExceptions({ entries: toFloorCageRadarEntries(entries) }).unpaidItm.map(e => e.entry_id)).toEqual(['one']);
    const state = directorOperations({ tournament: { id: 'event', status: 'completed' }, entries, stats: { payment_status_visible: true } });
    expect(state.payments).toEqual({ count: 3, awarded: 4720, paid: 1, pending: 1, pendingAmount: 2790, voided: 1 });
    expect(state.drawer).toBeNull();
    expect(state.delta).toBeNull();
  });
});

describe('director prize summary', () => {
  const floor = { tournament: {status:'completed', paying_places:1}, stats:{payment_status_visible:true}, entries:[] };
  it('never turns the projected minimum into a recorded prize', () => {
    expect(directorPrizeLabel(floor)).toBe('0 Cash Prizes');
    expect(directorPrizeLabel({...floor, stats:{}})).toBe('Cash Prizes Not Verified');
    expect(directorPrizeLabel({...floor, entries_page:{has_more:true}})).toBe('Cash Prizes Not Verified');
    expect(directorPrizeLabel({...floor, tournament:{status:'running', paying_places:1}})).toBe('1 Paying Place');
  });
  it('counts uncollected awards but excludes voids and seats', () => {
    const award = {status:'winner', payout_amount:100, payout_paid:false};
    expect(directorPrizeLabel({...floor, entries:[award, {...award,payout_voided:true}, {...award,seat_award:true}]})).toBe('1 Cash Prize');
  });
});
