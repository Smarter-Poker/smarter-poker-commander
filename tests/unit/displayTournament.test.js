import { describe, it, expect } from 'vitest';
import { pickDisplayTournament, isTournamentOver } from '../../src/lib/commander/displayTournament';

describe('lobby TV tournament pick', () => {
  it('shows the most recently started live event, not the first in the list', () => {
    const picked = pickDisplayTournament([
      { id: 'old', status: 'running', actual_start: '2026-12-06T21:03:47Z' },
      { id: 'tonight', status: 'running', actual_start: '2026-12-07T00:51:27Z' },
      { id: 'done', status: 'completed', actual_start: '2026-12-07T01:00:00Z' },
    ]);
    expect(picked.id).toBe('tonight');
  });

  it('a live event beats one that is only open for registration', () => {
    const picked = pickDisplayTournament([
      { id: 'reg', status: 'registration', scheduled_start: '2026-12-07T03:00:00Z' },
      { id: 'live', status: 'paused', actual_start: '2026-12-06T20:00:00Z' },
    ]);
    expect(picked.id).toBe('live');
  });

  it('with nothing live, shows the next event open for registration', () => {
    const picked = pickDisplayTournament([
      { id: 'later', status: 'registration', scheduled_start: '2026-12-08T03:00:00Z' },
      { id: 'next', status: 'registration', scheduled_start: '2026-12-07T03:00:00Z' },
      { id: 'draft', status: 'scheduled', scheduled_start: '2026-12-07T01:00:00Z' },
    ]);
    expect(picked.id).toBe('next');
  });

  it('returns nothing for an empty or finished list', () => {
    expect(pickDisplayTournament([])).toBeNull();
    expect(pickDisplayTournament(null)).toBeNull();
    expect(pickDisplayTournament([{ id: 'x', status: 'completed' }])).toBeNull();
  });

  it('knows when an event is over', () => {
    expect(isTournamentOver('completed')).toBe(true);
    expect(isTournamentOver('cancelled')).toBe(true);
    expect(isTournamentOver('running')).toBe(false);
  });
});
