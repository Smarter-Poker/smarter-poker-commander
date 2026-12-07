/**
 * LAW: a tournament level ends on time whether or not a clock screen is open.
 *
 * Found 2026-12-06: only a browser (TV clock or the director's clock screen)
 * ever called next_level. With neither open the clock sat at 0:00.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { serverAdvanceDue } from '../../pages/api/tournaments/[id]/clock';

const START = Date.parse('2026-12-07T00:00:00Z');
const TWENTY_MIN = 20 * 60 * 1000;
const running = { isRunning: true, levelStartedAt: new Date(START).toISOString(), pausedDuration: 0 };

describe('tournament clock server advance law', () => {
  it('is not due while the level is running or inside the grace period', () => {
    expect(serverAdvanceDue({ status: 'running', clockState: running, levelDurationMs: TWENTY_MIN, nowMs: START + TWENTY_MIN - 1000 })).toBe(false);
    expect(serverAdvanceDue({ status: 'running', clockState: running, levelDurationMs: TWENTY_MIN, nowMs: START + TWENTY_MIN + 5000 })).toBe(false);
  });

  it('is due once the level has been over for longer than the grace period', () => {
    expect(serverAdvanceDue({ status: 'running', clockState: running, levelDurationMs: TWENTY_MIN, nowMs: START + TWENTY_MIN + 11000 })).toBe(true);
    expect(serverAdvanceDue({ status: 'final_table', clockState: running, levelDurationMs: TWENTY_MIN, nowMs: START + TWENTY_MIN + 60000 })).toBe(true);
  });

  it('time spent paused does not count toward the level', () => {
    const paused5 = { ...running, pausedDuration: 5 * 60 * 1000 };
    expect(serverAdvanceDue({ status: 'running', clockState: paused5, levelDurationMs: TWENTY_MIN, nowMs: START + TWENTY_MIN + 60000 })).toBe(false);
  });

  it('never advances a paused, on-break, finished or unstarted clock', () => {
    const now = START + TWENTY_MIN + 3600000;
    expect(serverAdvanceDue({ status: 'paused', clockState: { ...running, isRunning: false }, levelDurationMs: TWENTY_MIN, nowMs: now })).toBe(false);
    expect(serverAdvanceDue({ status: 'running', clockState: { ...running, isRunning: false, on_break: true }, levelDurationMs: TWENTY_MIN, nowMs: now })).toBe(false);
    expect(serverAdvanceDue({ status: 'completed', clockState: running, levelDurationMs: TWENTY_MIN, nowMs: now })).toBe(false);
    expect(serverAdvanceDue({ status: 'running', clockState: null, levelDurationMs: TWENTY_MIN, nowMs: now })).toBe(false);
    expect(serverAdvanceDue({ status: 'running', clockState: running, levelDurationMs: 0, nowMs: now })).toBe(false);
  });

  it('both clock readers end an overdue level, through the normal next_level action', () => {
    const clock = fs.readFileSync('pages/api/tournaments/[id]/clock.js', 'utf8');
    const floor = fs.readFileSync('pages/api/tournaments/[id]/floor-view.js', 'utf8');
    expect(clock).toMatch(/serverAdvanceDue\(\{ status: tournament\.status, clockState, levelDurationMs: levelDuration, nowMs: serverNowMs \}\)/);
    expect(clock).toMatch(/body: \{ action: 'next_level', from_level: fromLevel, server_auto: true \}/);
    expect(clock).toMatch(/await handleClockAction\(systemReq, capture, tournament\.id, systemStaff\)/);
    expect(floor).toMatch(/await advanceOverdueLevel\(tournament\)/);
  });
});
