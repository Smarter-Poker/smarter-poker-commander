/**
 * Owner rulings 2026-12-22:
 *  - a table tablet shows a tournament player only once they have paid;
 *  - a dealer verifies a player by receipt or ID and never adds one;
 *  - time is never added from a table tablet.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { isTableSeatPaid } from '../../src/lib/commander/tournamentEntryPaid';
import { denyTableAddTime } from '../../src/lib/commander/tableTabletAuth';

const read = (path) => readFileSync(path, 'utf8');
const EVENT = { buyin_amount: 60, buyin_fee: 10, bounty_amount: 0 };
const SCREENS = [
  'pages/commander/table-tablets.js',
  'pages/commander/tablet/[tableNumber].js',
  'pages/commander/dealer/[tableNumber].js',
  'src/components/commander/tablets/TableTabletModals.jsx',
  'src/components/commander/tablets/TabletSeatScanModal.jsx',
];

describe('a paid tournament seat', () => {
  it.each([
    ['paid at the cage', { payment_method: 'cash', metadata: { cage_registered_at: 'x' } }],
    ['won in a satellite', { metadata: { satellite_seat_awarded: true } }],
    ['carried over from Day 1', { metadata: { source_flight_id: 'flight-1a' } }],
    ['a league finalist', { metadata: { league_rank: 3 } }],
  ])('%s is shown', (_name, entry) => expect(isTableSeatPaid(entry, EVENT)).toBe(true));

  it.each([
    ['signed up online', { metadata: { self_registered_at: 'x' } }],
    ['signed up at the kiosk', { metadata: { payment_pending_at_cage: true } }],
    ['added by an old dealer scan', { cashier_staff_id: 'dealer', metadata: { cage_settlement_pending: true } }],
    ['with nothing recorded', { metadata: null }],
  ])('%s is not', (_name, entry) => expect(isTableSeatPaid(entry, EVENT)).toBe(false));

  it('a free event has nothing to pay; an event whose price was not read is not called free', () => {
    expect(isTableSeatPaid({ metadata: {} }, { buyin_amount: 0, buyin_fee: 0, bounty_amount: 0 })).toBe(true);
    expect(isTableSeatPaid({ metadata: {} }, { buyin_amount: 0, buyin_fee: 0, bounty_amount: 25 })).toBe(false);
    expect(isTableSeatPaid({ metadata: {} }, {})).toBe(false);
  });
});

describe('time', () => {
  const ask = (role, headers = {}) => {
    const res = { status: vi.fn(() => res), json: vi.fn(() => res) };
    return [denyTableAddTime({ headers }, res, { role }), res.status.mock.calls[0]?.[0]];
  };
  it('is refused for a dealer, and for anyone on a paired tablet', () => {
    expect(ask('dealer')).toEqual([true, 403]);
    expect(ask('manager', { 'X-Device-Credential': 'tablet' })).toEqual([true, 403]);
    expect(ask('floor')).toEqual([false, undefined]);
  });
  it('both write routes ask, and no tablet screen offers it', () => {
    for (const route of ['pages/api/dealer/session-action.js', 'pages/api/dealer/sessions/[id]/add-time.js']) {
      expect(read(route), route).toMatch(/denyTableAddTime\(req, res, caller\)\) return;/);
    }
    for (const screen of SCREENS) expect(read(screen), screen).not.toMatch(/add_time'|\/add-time|Add 60m|>\s*Add Time/);
  });
});

describe('the tablet never adds a tournament player', () => {
  it('the scan route writes no entry', () => {
    const route = read('pages/api/dealer/player-scan-in.js');
    expect(route).not.toMatch(/from\('commander_tournament_entries'\)\s*\.insert/);
    expect(route).toContain('notInTournamentError(playerName)');
  });
  it('no screen offers to register, or to seat an alternate', () => {
    for (const screen of SCREENS) expect(read(screen), screen).not.toMatch(/Register (&|&amp;) Seat|Register, Seat|Seat Alternate Here/);
  });
});
