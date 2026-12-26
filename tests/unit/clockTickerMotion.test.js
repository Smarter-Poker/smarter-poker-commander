import { describe, it, expect, vi } from 'vitest';
import { createClockTickerMotion } from '../../src/lib/commander/clockTickerMotion';
import { DEFAULT_CLOCK_THEME, DEFAULT_CLOCK_DISPLAY_OPTIONS } from '../../src/lib/commander/clockDisplayDefaults';

function fixture(axis = 'x') {
  const animations = [];
  const track = { animate: vi.fn((frames, options) => {
    const animation = { currentTime: 0, pause: vi.fn(), play: vi.fn(), cancel: vi.fn(), frames, options };
    animations.push(animation);
    return animation;
  }) };
  return { track, animations, motion: createClockTickerMotion(track, axis, 24) };
}

describe('continuous clock conveyor', () => {
  it('pauses in place for a named bust, even when the updated stacks resize the track', () => {
    const { motion, animations } = fixture();
    motion.update(960, true);
    animations[0].currentTime = 12500;
    motion.setPaused(true);
    expect(animations[0].pause).toHaveBeenCalledOnce();
    motion.update(830, true);
    expect(animations[1].pause).toHaveBeenCalledOnce();
    motion.setPaused(false);
    expect(animations[1].play).toHaveBeenCalledOnce();
    expect(animations[1].currentTime).toBe(12500);
  });

  it('retimes a resized payout list on the original animation without a jump', () => {
    const { motion, animations } = fixture('y');
    motion.update(240, true);
    const animation = animations[0];
    animation.effect = { setKeyframes: vi.fn(), updateTiming: vi.fn() };
    animation.currentTime = 12345;
    motion.update(288, true);
    expect(animation.effect.updateTiming).toHaveBeenCalledWith({ duration: 12000 });
    expect(animation.effect.setKeyframes.mock.calls[0][0][1].transform).toBe('translate3d(0,-288px,0)');
    expect(animation.currentTime).toBe(2345);
    expect(animation.cancel).not.toHaveBeenCalled();
    expect(animations).toHaveLength(1);
  });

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
  it('travels a full payout list at constant speed through the seam and a resize', () => {
    const { motion, animations } = fixture('y');
    motion.update(240, true);
    expect(animations[0].options).toEqual({ duration: 10000, easing: 'linear', iterations: Infinity });
    expect(animations[0].frames).toEqual([{ transform: 'translate3d(0,0,0)' }, { transform: 'translate3d(0,-240px,0)' }]);
    animations[0].currentTime = 16500;
    motion.update(480, true);
    expect(animations[1].currentTime).toBe(6500);
    animations[1].currentTime = 18000;
    motion.update(120, true);
    expect(animations[2].currentTime).toBe(3000);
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
