/**
 * Client-side version-skew & stale-chunk recovery tests (2026-12-02)
 */
import { describe, it, expect, vi } from 'vitest';
import {
  VERSION_HEADER,
  RELOAD_STORAGE_KEY,
  isChunkLoadError,
  isVersionSkewed,
  canAttemptSkewReload,
  triggerSafeReload,
  extractResponseVersion,
} from '../../src/lib/commander/versionSkew.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
  };
}

describe('Commander client version-skew & stale-chunk recovery', () => {
  it('detects Next.js/webpack chunk and dynamic-import load failures', () => {
    expect(isChunkLoadError({ name: 'ChunkLoadError', message: 'Chunk failed' })).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 412 failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Loading CSS chunk 9 failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Failed to fetch dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new Error('Normal network error'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });

  it('detects real SHA skew while ignoring local/dev or empty versions', () => {
    expect(isVersionSkewed('10d5a480', '78db5d63')).toBe(true);
    expect(isVersionSkewed('78db5d63', '78db5d63')).toBe(false);
    expect(isVersionSkewed('local', '78db5d63')).toBe(false);
    expect(isVersionSkewed('78db5d63', 'dev')).toBe(false);
    expect(isVersionSkewed('', '78db5d63')).toBe(false);
  });

  it('throttles reloads via sessionStorage cooldown to prevent reload loops', () => {
    const storage = createMemoryStorage();
    const reload = vi.fn();
    expect(canAttemptSkewReload(storage, 100_000, 60_000)).toBe(true);
    expect(triggerSafeReload(storage, reload, 100_000, 60_000)).toEqual({ reloaded: true, reason: 'reloaded' });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem(RELOAD_STORAGE_KEY)).toBe('100000');

    // Within cooldown window -> blocked
    expect(triggerSafeReload(storage, reload, 130_000, 60_000)).toEqual({ reloaded: false, reason: 'cooldown' });
    expect(reload).toHaveBeenCalledTimes(1);

    // After cooldown window -> allowed again
    expect(triggerSafeReload(storage, reload, 160_001, 60_000)).toEqual({ reloaded: true, reason: 'reloaded' });
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('extracts x-commander-version response headers cleanly', () => {
    const fakeRes = { headers: { get: (k) => (k === VERSION_HEADER ? '  ce15c1bf  ' : null) } };
    expect(extractResponseVersion(fakeRes)).toBe('ce15c1bf');
    expect(extractResponseVersion({ headers: { get: () => null } })).toBeNull();
  });
});
