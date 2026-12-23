/** An away timer is shown only for the sitting it was started for (2026-12-23). */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { seatOccupantKey, timersForSeated } from '../../src/lib/commander/seatAwayTimer';

const timed = { seat_number: 3, session_id: 'sess-1', player_name: 'Ada' };
const untimed = { seat_number: 4, session_id: 'seat-7-4', occupancy_id: 'occ-1', player_name: 'Bob' };
const event = { seat_number: 5, session_id: 'tournament-entry-9', player_name: 'Cy' };
const masked = { seat_number: 6, session_id: 'seat-7-6', player_name: 'D.', started_at: '2026-12-23T10:00:00Z' };
const everyone = [timed, untimed, event, masked];
const stored = Object.fromEntries(everyone.map((p) => [p.seat_number, { label: 'Away', occupant: seatOccupantKey(p) }]));

describe('timersForSeated', () => {
  it('keeps every timer while the same players sit', () => {
    expect(timersForSeated(stored, everyone)).toEqual(stored);
  });

  it.each([
    ['a new time session', { ...timed, session_id: 'sess-2' }],
    ['a new untimed sitting under the same name', { ...untimed, occupancy_id: 'occ-2' }],
    ['the next tournament entry', { ...event, session_id: 'tournament-entry-10' }],
    ['a later arrival on a masked tablet', { ...masked, started_at: '2026-12-23T12:00:00Z' }],
  ])('drops the timer for %s', (_what, next) => {
    const players = everyone.map((p) => (p.seat_number === next.seat_number ? next : p));
    expect(timersForSeated(stored, players)).not.toHaveProperty(String(next.seat_number));
  });

  it('shows nothing for an empty seat or a timer stored before occupants were recorded', () => {
    expect(timersForSeated(stored, [])).toEqual({});
    expect(timersForSeated({ 3: { label: 'Away' } }, everyone)).toEqual({});
    expect(timersForSeated(null, everyone)).toEqual({});
  });
});

it.each(['dealer', 'tablet'])('the %s page never draws a stored timer without asking whose it is', (page) => {
  const src = readFileSync(`pages/commander/${page}/[tableNumber].js`, 'utf8');
  expect(src.match(/storedSeatTimers/g)).toHaveLength(2); // the state, and timersForSeated
  expect(src).toMatch(/seatTimers = timersForSeated\(storedSeatTimers, /);
  expect(src).toContain('occupant: seatOccupantKey(player)');
});
