import { expect, it } from 'vitest';
import { countdownDeadline, countdownTick } from '../../src/lib/commander/clockCountdown';

it('keeps the same second boundaries through jitter and accepts a real correction or level change', () => {
  const start = countdownDeadline(null, 1, 10500, 500, 100);
  expect(countdownDeadline(start, 1, 9050, 2000, 120)).toBe(start);
  expect(countdownTick(start.deadline, 1899)).toEqual({ seconds: 10, delay: 1 });
  expect(countdownTick(start.deadline, 1900)).toEqual({ seconds: 9, delay: 1000 });
  expect(countdownTick(start.deadline, 10901).seconds).toBe(0);
  expect(countdownDeadline(start, 2, 9050, 2000, 120).deadline).toBe(10930);
  expect(countdownDeadline(start, 1, 60000, 2000, 120).deadline).toBe(61880);
});
