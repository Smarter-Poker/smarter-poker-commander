// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let frameMs = 16;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  sessionStorage.clear();
  document.documentElement.dataset.tvLowPower = '1';
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(performance.now()), frameMs));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete document.documentElement.dataset.tvLowPower; delete document.documentElement.dataset.tvLite; });

it('a TV that stays near one frame a second changes page instead of gliding, and remembers it', async () => {
  frameMs = 900;
  const lib = await import('../../src/lib/commander/tvFrameRate');
  const onSlow = vi.fn();
  lib.watchTvMotion(onSlow);
  expect(lib.tvMotionIsPaged()).toBe(false);
  await vi.advanceTimersByTimeAsync(30000);
  expect(onSlow).toHaveBeenCalledWith(true);
  expect(lib.tvMotionIsPaged()).toBe(true);
  expect(document.documentElement.dataset.tvLite).toBe('1');
  vi.resetModules();
  expect((await import('../../src/lib/commander/tvFrameRate')).tvMotionIsPaged()).toBe(true);
});

it('a healthy TV, one busy moment, and a staff computer keep gliding', async () => {
  const lib = await import('../../src/lib/commander/tvFrameRate');
  const onSlow = vi.fn();
  const stop = lib.watchTvMotion(onSlow);
  frameMs = 900;
  await vi.advanceTimersByTimeAsync(11000);
  frameMs = 16;
  await vi.advanceTimersByTimeAsync(180000);
  expect(onSlow).not.toHaveBeenCalled();
  stop();
  vi.resetModules();
  delete document.documentElement.dataset.tvLowPower;
  frameMs = 900;
  const desk = await import('../../src/lib/commander/tvFrameRate');
  desk.watchTvMotion(onSlow);
  await vi.advanceTimersByTimeAsync(60000);
  expect(onSlow).not.toHaveBeenCalled();
});

it('pages start on whole items and cover every one', async () => {
  const { tickerPageStarts } = await import('../../src/lib/commander/tvFrameRate');
  const items = Array.from({ length: 10 }, (_, i) => ({ start: i * 400, end: i * 400 + 400 }));
  expect(tickerPageStarts(items, 1250)).toEqual([0, 1200, 2400, 3600]);
  expect(tickerPageStarts([{ start: 0, end: 5000 }, { start: 5000, end: 5100 }], 1000)).toEqual([0, 5000]);
  expect(tickerPageStarts([], 1000)).toEqual([]);
});

it('the reported reading is a settled window with its longest wait, not the first frame after an update', async () => {
  frameMs = 1200;
  const { sampleFrames } = await import('../../src/lib/commander/tvFrameRate');
  const reading = sampleFrames();
  setTimeout(() => { frameMs = 20; }, 1600);
  await vi.advanceTimersByTimeAsync(9000);
  const { fps, gap } = await reading;
  expect(fps).toBeGreaterThan(40);
  expect(gap).toBeLessThan(100);
});
