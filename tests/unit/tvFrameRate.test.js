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

it('a TV that stays near one frame a second draws lighter, and forgets it on reload', async () => {
  frameMs = 900;
  const lib = await import('../../src/lib/commander/tvFrameRate');
  const stop = lib.watchTvMotion();
  expect(lib.tvMotionIsLite()).toBe(false);
  await vi.advanceTimersByTimeAsync(30000);
  expect(lib.tvMotionIsLite()).toBe(true);
  expect(document.documentElement.dataset.tvLite).toBe('1');
  expect(sessionStorage.length + localStorage.length).toBe(0);
  stop();
  vi.resetModules();
  expect((await import('../../src/lib/commander/tvFrameRate')).tvMotionIsLite()).toBe(false);
});

it('a TV judged slow in a window is measured again when it goes full screen', async () => {
  frameMs = 900;
  const lib = await import('../../src/lib/commander/tvFrameRate');
  const stop = lib.watchTvMotion();
  await vi.advanceTimersByTimeAsync(30000);
  expect(lib.tvMotionIsLite()).toBe(true);
  frameMs = 16;
  document.dispatchEvent(new Event('fullscreenchange'));
  expect(document.documentElement.dataset.tvLite).toBeUndefined();
  await vi.advanceTimersByTimeAsync(120000);
  expect(lib.tvMotionIsLite()).toBe(false);
  // Still slow in full screen: it is judged on that reading.
  frameMs = 900;
  document.dispatchEvent(new Event('fullscreenchange'));
  await vi.advanceTimersByTimeAsync(30000);
  expect(lib.tvMotionIsLite()).toBe(true);
  stop();
});

it('a healthy TV, one busy moment, and a staff computer keep the full board', async () => {
  const lib = await import('../../src/lib/commander/tvFrameRate');
  const stop = lib.watchTvMotion();
  frameMs = 900;
  await vi.advanceTimersByTimeAsync(11000);
  frameMs = 16;
  await vi.advanceTimersByTimeAsync(180000);
  expect(lib.tvMotionIsLite()).toBe(false);
  stop();
  vi.resetModules();
  delete document.documentElement.dataset.tvLowPower;
  frameMs = 900;
  const desk = await import('../../src/lib/commander/tvFrameRate');
  desk.watchTvMotion();
  await vi.advanceTimersByTimeAsync(60000);
  expect(desk.tvMotionIsLite()).toBe(false);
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
