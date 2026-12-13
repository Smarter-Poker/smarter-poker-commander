import { describe, expect, it } from 'vitest';
import { tournamentGroups, filterSchedule } from '../../src/lib/commander/tournamentManager';

const zone = 'America/New_York';
const now = Date.parse('2026-03-08T06:30:00Z');
const row = (id, scheduled_start, status = 'scheduled') => ({ id, scheduled_start, status });

describe('Tournament Manager schedule', () => {
  it('uses the venue midnight even on the short DST day, keeping late and live events separate', () => {
    const rows = [
      row('midnight', '2026-03-09T04:00:00Z'),
      row('late', '2026-03-09T03:59:59Z', 'registration'),
      row('before', '2026-03-07T23:00:00Z', 'paused'),
      row('due', '2026-03-08T06:30:00Z', 'registration'),
      row('missing', null),
      row('first', '2026-03-08T07:00:00Z', 'registering'),
      row('cancelled', '2026-03-08T21:00:00Z', 'cancelled'),
    ];
    const { lists, nextChange, initial } = tournamentGroups(rows, now, zone);
    expect(initial).toBe('today');
    expect(lists.today.map(t => t.id)).toEqual(['first', 'late']);
    expect(lists.future).toEqual([rows[0]]);
    expect(lists.upcoming).toEqual([rows[5], rows[1], rows[0]]);
    expect(lists.active).toEqual([rows[2]]);
    expect(lists.cancelled).toEqual([rows[6]]);
    expect(lists.waiting).toEqual([rows[3], rows[4]]);
    expect(nextChange).toBe(Date.parse('2026-03-08T07:00:00Z'));
    const later = tournamentGroups(rows, nextChange, zone);
    expect(later.lists.today).toEqual([rows[1]]);
    expect(later.lists.current_future).toContain(rows[5]);
    expect(tournamentGroups(rows, Date.parse('2026-03-09T03:59:59Z'), zone).nextChange)
      .toBe(Date.parse('2026-03-09T04:00:00Z'));
  });

  it('counts by actual completion instant, excluding old, missing, invalid and future finishes', () => {
    const boundary = now - 30 * 86400000;
    const rows = [boundary, boundary - 1, now, now + 1, null, 'invalid'].map((end, id) => ({
      ...row(id, '2025-01-01T18:00:00Z', 'completed'),
      ended_at: typeof end === 'number' ? new Date(end).toISOString() : end,
    }));
    const snapshot = tournamentGroups(rows, now, zone);
    expect(snapshot.lists.completed).toEqual([rows[2], rows[0]]);
    expect(snapshot.lists.all).toHaveLength(6);
    expect(snapshot.nextChange).toBe(now + 1);
    expect(tournamentGroups(rows, now + 1, zone).lists.completed).toEqual([rows[3], rows[2]]);
  });

  it('preserves all upcoming flights when searching and filtering the list', () => {
    const rows = Array.from({ length: 315 }, (_, id) => ({
      ...row(id, '2027-01-01T14:00:00Z'), name: 'Main Event', tournament_type: 'pko', flight_label: 'Flight ' + id,
    }));
    const { lists, initial } = tournamentGroups(rows, now, zone);
    expect(initial).toBe('future');
    expect(filterSchedule(lists.future, 'pko', ' FLIGHT 312 ')).toEqual([rows[312]]);
    expect(filterSchedule(lists.future, 'rebuy', 'Main')).toEqual([]);
    expect(lists.upcoming).toHaveLength(315);
    expect(lists.today).toEqual([]);
  });
});
