import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  tvStaleLabel, claimTvReload, isTvQuiet, TV_STALE_AFTER_MS, TV_RELOAD_STORAGE_KEY,
} from '../../src/lib/commander/tvScreen';

const memoryStorage = () => {
  const map = new Map();
  return { getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), map };
};

describe('room TV freshness note', () => {
  const t0 = Date.UTC(2026, 11, 11, 22, 0, 0);
  it('stays hidden until the board is older than 90 seconds', () => {
    expect(tvStaleLabel(null, t0)).toBe('');
    expect(tvStaleLabel(t0, t0 + TV_STALE_AFTER_MS)).toBe('');
    expect(tvStaleLabel(t0, t0 + 91_000)).toBe('Updated 1 Min Ago');
  });
  it('counts whole minutes, then hours, in Title Case', () => {
    expect(tvStaleLabel(t0, t0 + 3 * 60_000 + 5_000)).toBe('Updated 3 Min Ago');
    expect(tvStaleLabel(t0, t0 + 59 * 60_000)).toBe('Updated 59 Min Ago');
    expect(tvStaleLabel(t0, t0 + 61 * 60_000)).toBe('Updated 1 Hour Ago');
    expect(tvStaleLabel(t0, t0 + 5 * 3_600_000)).toBe('Updated 5 Hours Ago');
  });
});

describe('quiet reload after a release', () => {
  it('reloads at most once per version per tab', () => {
    const storage = memoryStorage();
    expect(claimTvReload(storage, 'b2c3d4e5')).toBe(true);
    expect(storage.map.get(TV_RELOAD_STORAGE_KEY)).toBe('b2c3d4e5');
    expect(claimTvReload(storage, 'b2c3d4e5')).toBe(false);
    expect(claimTvReload(storage, 'c3d4e5f6')).toBe(true);
  });
  it('never reloads without a usable sessionStorage or a version', () => {
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(claimTvReload(throwing, 'b2c3d4e5')).toBe(false);
    const readOnly = { getItem: () => null, setItem: () => {} };
    expect(claimTvReload(readOnly, 'b2c3d4e5')).toBe(false);
    expect(claimTvReload(memoryStorage(), '')).toBe(false);
  });
  it('waits for takeovers and finite animations, not for endless ambient or burn-in orbiter transitions', () => {
    const doc = (takeover, animations) => ({ querySelector: () => (takeover ? {} : null), getAnimations: () => animations });
    const anim = (endTime, playState = 'running', target = null) => ({ playState, effect: { target, getComputedTiming: () => ({ endTime }) } });
    const orbiterEl = { hasAttribute: (attr) => attr === 'data-tv-orbiter' };
    expect(isTvQuiet(doc(false, []))).toBe(true);
    expect(isTvQuiet(doc(true, []))).toBe(false);
    expect(isTvQuiet(doc(false, [anim(350)]))).toBe(false);
    expect(isTvQuiet(doc(false, [anim(1200, 'running', orbiterEl)]))).toBe(true);
    expect(isTvQuiet(doc(false, [anim(Infinity)]))).toBe(true);
    expect(isTvQuiet(doc(false, [anim(350, 'finished')]))).toBe(true);
  });
});

describe('every room TV uses the shared TV behaviour', () => {
  const pages = ['waitlist', 'promotions', 'leaderboard', 'combined', 'dealers', 'announcements', 'tables'];
  const shellSrc = readFileSync(join(process.cwd(), 'src/components/commander/displays/TvDisplayShell.jsx'), 'utf8');
  for (const page of pages) {
    it(`${page} keeps its board, reloads quietly and dims with its approved freshness UI`, () => {
      const src = readFileSync(join(process.cwd(), `pages/commander/displays/${page}.js`), 'utf8');
      expect(src).toMatch(/useTvScreen\(\)/);
      expect(src).toMatch(/markGood\(\)/);
      const usesShell = /<TvDisplayShell\b/.test(src) && /deviceConfig=\{deviceConfig\}/.test(src);
      if (page === 'waitlist') {
        expect(src).not.toContain('TvStaleNote');
      } else {
        expect(usesShell || /<TvStaleNote label=/.test(src)).toBe(true);
      }
      expect(usesShell || /<TvDimOverlay config=\{deviceConfig\}(?:\s+venueName=[^/]+)?\s*\/>/.test(src)).toBe(true);
      if (usesShell) {
        expect(shellSrc).toMatch(/<TvStaleNote label=\{staleLabel\} \/>/);
        expect(shellSrc).toMatch(/<TvDimOverlay config=\{deviceConfig\}(?:\s+venueName=[^/]+)?\s*\/>/);
      }
    });
  }
  it('the app-wide skew reload stands aside on a TV', () => {
    const raw = readFileSync(join(process.cwd(), 'src/lib/commander/versionSkew.js'), 'utf8');
    const src = raw.includes('@smarter-poker/commander-shared/lib/commander/versionSkew')
      ? readFileSync(join(process.cwd(), 'vendor/commander-shared/src/lib/commander/versionSkew.js'), 'utf8')
      : raw;
    expect(src).toMatch(/__commanderTvReloadOwner > 0\) return;/);
  });
});
