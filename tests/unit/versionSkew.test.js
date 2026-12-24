/**
 * Client-side version-skew & stale-chunk recovery tests (2026-12-02)
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  VERSION_HEADER,
  COMMANDER_HEALTH_PATH,
  COMMANDER_SERVICE_NAME,
  RELOAD_STORAGE_KEY,
  isChunkLoadError,
  isVersionSkewed,
  canAttemptSkewReload,
  triggerSafeReload,
  extractResponseVersion,
  extractVerifiedHealthVersion,
  installVersionSkewRecovery,
} from '../../src/lib/commander/versionSkew.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
  };
}

describe('Commander client version-skew & stale-chunk recovery', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('detects Next.js/webpack chunk and dynamic-import load failures', () => {
    expect(isChunkLoadError({ name: 'ChunkLoadError', message: 'Chunk failed' })).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 412 failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Loading CSS chunk 9 failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Failed to fetch dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new Error('Normal network error'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });

  it('detects real SHA skew while ignoring dev, local, or empty versions', () => {
    expect(isVersionSkewed('10d5a480', '78db5d63')).toBe(true);
    expect(isVersionSkewed('78db5d63', '78db5d63')).toBe(false);
    expect(isVersionSkewed('dev', '78db5d63')).toBe(false);
    expect(isVersionSkewed('78db5d63', 'dev')).toBe(false);
    expect(isVersionSkewed('local', '78db5d63')).toBe(false);
    expect(isVersionSkewed('78db5d63', 'local')).toBe(false);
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
    expect(triggerSafeReload(storage, reload, 130_000, 60_000)).toEqual({ reloaded: false, reason: 'cooldown_active' });
    expect(reload).toHaveBeenCalledTimes(1);

    // After cooldown window -> allowed again
    expect(triggerSafeReload(storage, reload, 160_001, 60_000)).toEqual({ reloaded: true, reason: 'reloaded' });
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('extracts x-commander-version response headers cleanly and verifies service identity', () => {
    const fakeRes = { headers: { get: (k) => (k === VERSION_HEADER ? '  ce15c1bf  ' : null) } };
    expect(extractResponseVersion(fakeRes)).toBe('ce15c1bf');
    expect(extractResponseVersion({ headers: { get: () => null } })).toBeNull();
    expect(COMMANDER_HEALTH_PATH).toBe('/api/commander/health');
    expect(COMMANDER_SERVICE_NAME).toBe('smarter-poker-commander');

    // Verified Commander health body returns version
    expect(
      extractVerifiedHealthVersion(fakeRes, { service: 'smarter-poker-commander', version: 'ce15c1bf' }),
    ).toBe('ce15c1bf');

    // Foreign-service (e.g. World Hub /api/health) payload MUST return null
    expect(
      extractVerifiedHealthVersion(fakeRes, { status: 'ok', version: '1475d113d44a035a497a500fba9890ed51b7fe9a' }),
    ).toBeNull();
  });

  it('installVersionSkewRecovery fetches /api/commander/health and refuses to reload on foreign-service health payloads', async () => {
    const winListeners = new Map();
    const docListeners = new Map();
    const reload = vi.fn();
    const storage = createMemoryStorage();

    vi.stubGlobal('window', {
      sessionStorage: storage,
      location: { reload },
      addEventListener: (ev, fn) => winListeners.set(ev, fn),
      removeEventListener: (ev) => winListeners.delete(ev),
      setInterval: () => 42,
      clearInterval: vi.fn(),
    });
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: (ev, fn) => docListeners.set(ev, fn),
      removeEventListener: (ev) => docListeners.delete(ev),
    });

    // 1. Simulate World Hub /api/health payload (no `service: 'smarter-poker-commander'`, different 40-char SHA):
    //    MUST NOT reload!
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: { get: () => null },
      json: async () => ({ status: 'ok', version: '1475d113d44a035a497a500fba9890ed51b7fe9a' }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const cleanup1 = installVersionSkewRecovery({ currentVersion: '7ec06416', pollIntervalMs: 0 });
    await docListeners.get('visibilitychange')();
    await new Promise((r) => setTimeout(r, 10));

    expect(fetchMock).toHaveBeenCalledWith('/api/commander/health', { cache: 'no-store' });
    expect(reload).not.toHaveBeenCalled();
    cleanup1();

    // 2. Simulate authentic Commander /api/commander/health with newer SHA -> MUST reload once!
    const fetchCmdNew = vi.fn(async () => ({
      ok: true,
      headers: { get: (k) => (k === VERSION_HEADER ? '9999aaaa' : null) },
      json: async () => ({ status: 'ok', service: 'smarter-poker-commander', version: '9999aaaa' }),
    }));
    vi.stubGlobal('fetch', fetchCmdNew);

    const cleanup2 = installVersionSkewRecovery({ currentVersion: '7ec06416', pollIntervalMs: 0 });
    await docListeners.get('visibilitychange')();
    await new Promise((r) => setTimeout(r, 10));

    expect(fetchCmdNew).toHaveBeenCalledWith('/api/commander/health', { cache: 'no-store' });
    expect(reload).toHaveBeenCalledTimes(1);
    cleanup2();
  });

  it('a file that will not load reloads the page only when the server answers', async () => {
    const listeners = new Map();
    const reload = vi.fn();
    const navigator = { onLine: false };
    vi.stubGlobal('window', {
      sessionStorage: createMemoryStorage(), location: { reload }, navigator,
      addEventListener: (ev, fn) => listeners.set(ev, fn), removeEventListener: (ev) => listeners.delete(ev),
    });
    vi.stubGlobal('document', { visibilityState: 'visible', querySelector: () => null });
    const missing = { reason: { name: 'ChunkLoadError', message: 'Loading chunk 9 failed.' }, message: 'Loading chunk 9 failed.' };
    const health = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    vi.stubGlobal('fetch', health);
    installVersionSkewRecovery({ currentVersion: 'local', disablePolling: true });

    // The device knows it is offline: the page stays, and nothing is asked.
    await listeners.get('unhandledrejection')(missing);
    await listeners.get('error')(missing);
    expect(health).not.toHaveBeenCalled();
    // It thinks it is online but nothing answers (Wi-Fi with no internet).
    navigator.onLine = true;
    await listeners.get('unhandledrejection')(missing);
    expect(health).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    // A new version is live and the old file is gone: reload, even on a 503.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })));
    await listeners.get('error')(missing);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
