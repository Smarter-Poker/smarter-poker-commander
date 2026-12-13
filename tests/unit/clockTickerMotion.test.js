import { describe, it, expect, vi } from 'vitest';
import { createClockTickerMotion } from '../../src/lib/commander/clockTickerMotion';
import { DEFAULT_CLOCK_THEME, DEFAULT_CLOCK_DISPLAY_OPTIONS } from '../../src/lib/commander/clockDisplayDefaults';

function fixture(axis = 'x') {
  const animations = [];
  const track = { animate: vi.fn((frames, options) => {
    const animation = { currentTime: 0, cancel: vi.fn(), frames, options };
    animations.push(animation);
    return animation;
  }) };
  return { track, animations, motion: createClockTickerMotion(track, axis, 24) };
}

describe('continuous clock conveyor', () => {
  it('keeps the same linear compositor animation across identical live polls', () => {
    const { motion, animations, track } = fixture();
    motion.update(960, true);
    animations[0].currentTime = 12500;
    for (let poll = 0; poll < 20; poll++) motion.update(960, true);
    expect(track.animate).toHaveBeenCalledTimes(1);
    expect(animations[0].cancel).not.toHaveBeenCalled();
    expect(animations[0].currentTime).toBe(12500);
    expect(animations[0].frames[1].transform).toBe('translate3d(-960px,0,0)');
    expect(animations[0].options).toEqual({ duration: 40000, iterations: Infinity, easing: 'linear' });
  });
  it('preserves travelled pixels when a stack/name/viewport changes track geometry', () => {
    const { motion, animations } = fixture();
    motion.update(960, true);
    animations[0].currentTime = 12500; // 300px travelled.
    motion.update(1200, true);
    expect(animations[0].cancel).toHaveBeenCalledOnce();
    expect(animations[1].currentTime).toBe(12500);
    expect(animations[1].options.duration).toBe(50000);
  });
  it('holds the first and last payout pages, then resets at the next cycle', () => {
    const { motion, animations } = fixture('y');
    motion.update(240, true);
    expect(animations[0].options.duration).toBe(14000);
    expect(animations[0].frames).toEqual([
      { transform: 'translate3d(0,0,0)', offset: 0 },
      { transform: 'translate3d(0,0,0)', offset: 2000 / 14000 },
      { transform: 'translate3d(0,-240px,0)', offset: 1 - 2000 / 14000 },
      { transform: 'translate3d(0,-240px,0)', offset: 1 },
    ]);
    animations[0].currentTime = 16500; // Half a second of travel in the next cycle.
    motion.update(480, true);
    expect(animations[1].currentTime).toBe(2500);
    expect(animations[1].frames[3].transform).toBe('translate3d(0,-480px,0)');
    animations[1].currentTime = 18000;
    motion.update(120, true);
    expect(animations[2].currentTime).toBe(7000); // Bottom hold begins after the list shrinks.
  });
  it('cancels for manual/reduced motion/empty content and releases on unmount', () => {
    const { motion, animations, track } = fixture();
    motion.update(0, false);
    expect(track.animate).not.toHaveBeenCalled();
    motion.update(240, true);
    motion.update(240, false);
    expect(animations[0].cancel).toHaveBeenCalledOnce();
    motion.update(240, true);
    motion.destroy();
    expect(animations[1].cancel).toHaveBeenCalledOnce();
  });
});

it('starts every unconfigured clock with the premium palette and essential panels', () => {
  expect(DEFAULT_CLOCK_THEME).toMatchObject({background:'#0D192E',accent:'#1054AE',text:'#FFFFFF'});
  expect(DEFAULT_CLOCK_DISPLAY_OPTIONS).toMatchObject({show_prize_pool:true,show_payouts:true,show_next_round:true,show_chip_colors:false});
  const saved = { ...DEFAULT_CLOCK_THEME, accent:'#BDD0E2' };
  expect(saved.accent).toBe('#BDD0E2');
  expect(DEFAULT_CLOCK_THEME.accent).toBe('#1054AE');
});
