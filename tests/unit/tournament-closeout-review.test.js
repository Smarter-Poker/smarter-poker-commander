import { describe, expect, it } from 'vitest';
import { closeoutStandings } from '../../pages/api/tournaments/[id]/reconciliation';
import { latestEntryCorrections, priorCorrectionRequest } from '../../src/lib/commander/tournamentCorrectionReview';

describe('Tournament closeout', () => {
  it('preserves recorded finishes and flags payouts without a rank', () => {
    const standings = closeoutStandings([
      { id: 'unranked', payout_amount: 60, player_name: 'Unranked payout' },
      { id: 'active', player_name: 'Still playing' },
      { id: 'first', finish_position: 1, player_name: 'Winner', payout_amount: '310.50', paid_at: '2026-12-10T22:30Z' },
      { id: 'second', finish_position: '2', profiles: { display_name: 'Runner-up' }, payout_status: 'unpaid', payout_amount: '99.25' },
      { id: 'third', finish_position: 3, player_name: 'Third', payout_amount: 0 },
    ]);
    expect(standings.map(row => [row.entry_id, row.finish_position, row.payout_amount, row.paid])).toEqual([
      ['first', 1, 310.5, true],
      ['second', 2, 99.25, false],
      ['third', 3, 0, false],
      ['unranked', null, 60, false],
    ]);
    expect(standings[1].player_name).toBe('Runner-up');
  });
});

describe('Restoring a tournament correction', () => {
  it('only offers the latest correction of each kind per entry', () => {
    expect([...latestEntryCorrections([
      { id: 4, action: 'ticket_correction', entry_id: 'ticket' },
      { id: 3, action: 'seat_correction', entry_id: 'ticket' },
      { id: 2, action: 'ticket_correction', entry_id: 'ticket' },
      { id: 1, action: 'ticket_correction', entry_id: 'another' },
    ])]).toEqual([4, 3, 1]);
  });

  it('uses the exact correction ID and expected ticket name', () => {
    const ticket = {
      action: 'ticket_correction', entry_id: 'ticket', correction_id: 'version-2',
      changes: { ticket_name: { old: 'Jame', new: 'James' } }
    };
    expect(priorCorrectionRequest(ticket)).toEqual({
      endpoint: 'ticket', fields: { expected_correction_id: 'version-2', expected_name: 'James', ticket_name: 'Jame' }
    });
    expect(priorCorrectionRequest({ ...ticket, correction_id: null })).toBeNull();
  });

  it('sends a compare-and-set seat request only for a reversible move', () => {
    const row = {
      action: 'seat_correction', entry_id: 'entry', move_id: 'version-4', can_restore_seat: true, current_status: 'seated',
      changes: { table_number: { old: 2, new: 3 }, seat_number: { old: 4, new: 6 } }
    };
    expect(priorCorrectionRequest(row)).toEqual({
      endpoint: 'seat',
      fields: { expected_move_id: 'version-4', expected_status: 'seated', expected_seat: { table: 3, seat: 6 }, table_number: 2, seat_number: 4 }
    });
    expect(priorCorrectionRequest({ ...row, can_restore_seat: false })).toBeNull();
    expect(priorCorrectionRequest({ ...row, changes: { table_number: { old: null, new: 3 } } })).toBeNull();
    expect(priorCorrectionRequest({ ...row, action: 'clock_set_time' })).toBeNull();
  });
});
