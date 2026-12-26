import { expect, it } from 'vitest';
import { countdownDeadline, countdownTick, pairedClockTournament, clockVoiceRequested } from '../../src/lib/commander/clockCountdown';

it('keeps the same second boundaries through jitter and accepts a real correction or level change', () => {
  const start = countdownDeadline(null, 1, 10500, 500, 100);
  expect(countdownDeadline(start, 1, 9050, 2000, 120)).toBe(start);
  expect(countdownTick(start.deadline, 1899)).toEqual({ seconds: 10, delay: 1 });
  expect(countdownTick(start.deadline, 1900)).toEqual({ seconds: 9, delay: 1000 });
  expect(countdownTick(start.deadline, 10901).seconds).toBe(0);
  expect(countdownDeadline(start, 2, 9050, 2000, 120).deadline).toBe(10930);
  expect(countdownDeadline(start, 1, 60000, 2000, 120).deadline).toBe(61880);
});

it('uses the clock schedule on paired screens even when the listing lags a level', () => {
  const event = pairedClockTournament({ current_level: 0, players_remaining: 43 }, {
    tournament: { current_level: 1, players_remaining: 44 },
    blindStructure: [{ duration: 20 }, { duration: 10, isBreak: true }, { smallBlind: 300, bigBlind: 600 }],
  });
  expect(event.current_level).toBe(1);
  expect(event.players_remaining).toBe(44);
  expect(event.blind_structure[1]).toMatchObject({ duration: 10, is_break: true });
  expect(event.blind_structure[2].big_blind).toBe(600);
  expect(clockVoiceRequested(undefined, undefined)).toBe(true);
  expect(clockVoiceRequested('0', true)).toBe(false);
  expect(clockVoiceRequested(undefined, false)).toBe(false);
});
