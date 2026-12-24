import { beforeEach, describe, expect, it } from 'vitest';
import { rotationTimeLeft, clearRotationSlot, nextRotationScreen } from '../../src/hooks/useDisplayHeartbeat';

describe('a rotating TV gives each display its own time', () => {
  const t0 = 1_800_000_000_000;
  beforeEach(clearRotationSlot);
  it('a second page of the same display keeps the time already used', () => {
    expect(rotationTimeLeft('tv|a,live_clock|30|live_clock', 30_000, t0)).toBe(30_000);
    expect(rotationTimeLeft('tv|a,live_clock|30|live_clock', 30_000, t0 + 15_000)).toBe(15_000);
    expect(rotationTimeLeft('tv|a,live_clock|30|live_clock', 30_000, t0 + 31_000)).toBe(1_000);
  });
  it('the next display, and the same display on its next turn, start full', () => {
    rotationTimeLeft('clock', 30_000, t0);
    expect(rotationTimeLeft('waitlist', 30_000, t0 + 30_000)).toBe(30_000);
    expect(rotationTimeLeft('clock', 30_000, t0 + 60_000)).toBe(30_000);
  });
  it('leaving rotation, or a clock set back, starts again', () => {
    rotationTimeLeft('clock', 30_000, t0);
    clearRotationSlot();
    expect(rotationTimeLeft('clock', 30_000, t0 + 20_000)).toBe(30_000);
    expect(rotationTimeLeft('clock', 30_000, t0 - 5_000)).toBe(30_000);
  });
  it('follows the picked order and wraps', () => {
    const picked = 'high_hand,live_clock,promotions';
    expect(['high_hand', 'live_clock', 'promotions'].map((s) => nextRotationScreen(picked, s))).toEqual(['live_clock', 'promotions', 'high_hand']);
  });
});
