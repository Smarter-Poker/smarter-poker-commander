import { describe, expect, it } from 'vitest';
import { clockStartsInSeconds } from '../../src/lib/commander/clockCountdown';
import { compactClockFromFeed, compactSecondsAt, compactStatusText } from '../../src/lib/commander/compactClock';

const noon = '2027-01-02T18:00:00.000Z';
const at = Date.parse(noon) - (167 * 60 + 22) * 1000;
const event = { id: 'e1', status: 'registration', scheduled_start: noon };

describe('the tournament clock before the start', () => {
  it('counts down to the scheduled start, holds at 0 and never goes past it', () => {
    expect(clockStartsInSeconds(event, { status: 'not_started' }, at)).toBe(167 * 60 + 22);
    expect(clockStartsInSeconds({ ...event, status: 'scheduled' }, {}, at + 1000)).toBe(167 * 60 + 21);
    expect(clockStartsInSeconds(event, {}, Date.parse(noon))).toBe(0);
    expect(clockStartsInSeconds(event, {}, Date.parse(noon) + 3600_000)).toBe(0);
  });

  it('hands over to the level clock only once staff start it', () => {
    expect(clockStartsInSeconds({ ...event, status: 'running' }, { status: 'running' }, at)).toBeNull();
    expect(clockStartsInSeconds(event, { status: 'running' }, at)).toBeNull();
    expect(clockStartsInSeconds(event, { levelStartedAt: noon }, at)).toBeNull();
    expect(clockStartsInSeconds({ ...event, scheduled_start: null }, {}, at)).toBeNull();
    expect(clockStartsInSeconds(event, {}, null)).toBeNull();
  });

  it('does the same on the Split Clock', () => {
    const clock = compactClockFromFeed({ success: true, data: { tournament: event, clock: { isRunning: false, timeRemaining: 1200 } } }, at);
    expect(compactSecondsAt(clock, at)).toBe(167 * 60 + 22);
    expect(compactSecondsAt(clock, Date.parse(noon) + 5000)).toBe(0);
    expect(compactStatusText(clock)).toBe('Starts In');
  });
});
