/**
 * Phase 4 Lane P4 Unit & Source Contract Tests
 *
 * Covers:
 *  1. src/lib/commander/crossTabAuthSync.js
 *     - BroadcastChannel + localStorage fallback delivery
 *     - Same-tab echo suppression
 *     - Duplicate delivery deduplication (ts + type across both transports)
 *     - Invalid event rejection, idempotent cleanup, SSR & private-mode safety
 *  2. vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx
 *     + src/components/commander/staff/PinLockoutHeaderPill.jsx
 *     - Strict 4-digit PIN ONLY gate (maxLength={4}, pinInput.length !== 4, 'Enter 4-Digit PIN')
 *     - Cross-tab logout & override_ended broadcast + listener wiring
 *     - Live Manager PIN Lockout Alert Indicator pill (owner/manager/admin, non-/commander/staff)
 *  3. /commander/waitlist/desk bundle diet contracts
 *     - Pure client-safe waitEstimateClient split (zero server imports in desk.js)
 *     - Lazy WaitlistDeskBanners, WaitlistMustMoveColumns, and PageHelp dynamic({ ssr: false })
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function createMockBrowserEnv({ withBroadcastChannel = true, throwingStorage = false } = {}) {
  const listeners = new Map();
  const channels = new Set();
  const store = new Map();

  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      this.closed = false;
      channels.add(this);
    }
    postMessage(data) {
      if (this.closed) return;
      for (const ch of channels) {
        if (ch !== this && !ch.closed && ch.name === this.name && typeof ch.onmessage === 'function') {
          ch.onmessage({ data });
        }
      }
    }
    close() {
      this.closed = true;
      channels.delete(this);
    }
  }

  const localStorage = {
    getItem: (k) => {
      if (throwingStorage) throw new Error('SecurityError');
      return store.has(k) ? store.get(k) : null;
    },
    setItem: (k, v) => {
      if (throwingStorage) throw new Error('QuotaExceededError');
      store.set(k, String(v));
    },
    removeItem: (k) => {
      if (throwingStorage) throw new Error('SecurityError');
      store.delete(k);
    },
  };

  const windowObj = {
    addEventListener: (event, fn) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    },
    removeEventListener: (event, fn) => {
      listeners.get(event)?.delete(fn);
    },
    dispatchStorageEvent: (key, newValue) => {
      for (const fn of listeners.get('storage') || []) {
        fn({ key, newValue });
      }
    },
    ...(withBroadcastChannel ? { BroadcastChannel: FakeBroadcastChannel } : {}),
  };

  return {
    windowObj,
    localStorage,
    store,
    channels,
    listeners,
    FakeBroadcastChannel: withBroadcastChannel ? FakeBroadcastChannel : undefined,
    emitRemoteBroadcast: (channelName, data) => {
      for (const ch of channels) {
        if (!ch.closed && ch.name === channelName && typeof ch.onmessage === 'function') {
          ch.onmessage({ data });
        }
      }
    },
  };
}

describe('1. crossTabAuthSync helper', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is SSR-safe when window is undefined (no-ops cleanly without throwing)', async () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('localStorage', undefined);

    const mod = await import('../../src/lib/commander/crossTabAuthSync.js');
    expect(mod.AUTH_SYNC_CHANNEL).toBe('commander_auth_sync');
    expect(mod.AUTH_SYNC_STORAGE_KEY).toBe('commander_auth_sync_event');
    expect(mod.broadcastAuthSyncEvent('logout')).toBeNull();
    expect(mod.broadcastAuthSyncEvent('override_ended')).toBeNull();
    const unsub = mod.subscribeAuthSyncEvents(() => {});
    expect(typeof unsub).toBe('function');
    expect(() => unsub()).not.toThrow();
  });

  it('broadcasts via both BroadcastChannel and localStorage and rejects unknown event types', async () => {
    const env = createMockBrowserEnv({ withBroadcastChannel: true });
    vi.stubGlobal('window', env.windowObj);
    vi.stubGlobal('BroadcastChannel', env.FakeBroadcastChannel);
    vi.stubGlobal('localStorage', env.localStorage);

    const mod = await import('../../src/lib/commander/crossTabAuthSync.js');
    const peerReceived = [];
    const peerChannel = new env.FakeBroadcastChannel(mod.AUTH_SYNC_CHANNEL);
    peerChannel.onmessage = (e) => peerReceived.push(e.data);

    expect(mod.broadcastAuthSyncEvent('invalid_type')).toBeNull();
    expect(peerReceived).toHaveLength(0);

    const payload = mod.broadcastAuthSyncEvent('logout');
    expect(payload).toMatchObject({ type: 'logout', sender: mod.AUTH_SYNC_TAB_ID });
    expect(typeof payload.ts).toBe('number');

    expect(peerReceived).toHaveLength(1);
    expect(peerReceived[0]).toEqual(payload);

    const stored = JSON.parse(env.store.get(mod.AUTH_SYNC_STORAGE_KEY));
    expect(stored).toEqual(payload);
    peerChannel.close();
  });

  it('suppresses same-tab echoes, deduplicates dual-transport delivery, and cleans up on unsubscribe', async () => {
    const env = createMockBrowserEnv({ withBroadcastChannel: true });
    vi.stubGlobal('window', env.windowObj);
    vi.stubGlobal('BroadcastChannel', env.FakeBroadcastChannel);
    vi.stubGlobal('localStorage', env.localStorage);

    const mod = await import('../../src/lib/commander/crossTabAuthSync.js');
    const received = [];
    const unsub = mod.subscribeAuthSyncEvents((evt) => received.push(evt));

    // Same-tab echo over BroadcastChannel AND storage must be ignored
    const selfMsg = { type: 'logout', ts: 1001, sender: mod.AUTH_SYNC_TAB_ID };
    env.emitRemoteBroadcast(mod.AUTH_SYNC_CHANNEL, selfMsg);
    env.windowObj.dispatchStorageEvent(mod.AUTH_SYNC_STORAGE_KEY, JSON.stringify(selfMsg));
    expect(received).toHaveLength(0);

    // Remote event arriving over BOTH BroadcastChannel and storage must be delivered ONCE
    const remoteLogout = { type: 'logout', ts: 2002, sender: 'other-tab-1' };
    env.emitRemoteBroadcast(mod.AUTH_SYNC_CHANNEL, remoteLogout);
    env.windowObj.dispatchStorageEvent(mod.AUTH_SYNC_STORAGE_KEY, JSON.stringify(remoteLogout));
    expect(received).toEqual([remoteLogout]);

    // Distinct event type at same timestamp is NOT suppressed
    const remoteOverride = { type: 'override_ended', ts: 2002, sender: 'other-tab-1' };
    env.windowObj.dispatchStorageEvent(mod.AUTH_SYNC_STORAGE_KEY, JSON.stringify(remoteOverride));
    expect(received).toHaveLength(2);
    expect(received[1]).toEqual(remoteOverride);

    // Unrelated storage key and malformed JSON are ignored safely
    env.windowObj.dispatchStorageEvent('unrelated_key', JSON.stringify({ type: 'logout', ts: 9999, sender: 'x' }));
    env.windowObj.dispatchStorageEvent(mod.AUTH_SYNC_STORAGE_KEY, '{bad json');
    expect(received).toHaveLength(2);

    // Cleanup closes channel and removes storage listener (and is idempotent)
    expect(env.channels.size).toBe(1);
    expect(env.listeners.get('storage')?.size).toBe(1);
    unsub();
    unsub();
    expect(env.channels.size).toBe(0);
    expect(env.listeners.get('storage')?.size).toBe(0);

    // Further events after unsubscribe are ignored
    env.windowObj.dispatchStorageEvent(mod.AUTH_SYNC_STORAGE_KEY, JSON.stringify({ type: 'logout', ts: 3003, sender: 'other-tab-2' }));
    expect(received).toHaveLength(2);
  });

  it('delivers via localStorage storage fallback when BroadcastChannel is unavailable and survives private-mode storage errors', async () => {
    const env = createMockBrowserEnv({ withBroadcastChannel: false });
    vi.stubGlobal('window', env.windowObj);
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('localStorage', env.localStorage);

    const mod = await import('../../src/lib/commander/crossTabAuthSync.js');
    const received = [];
    const unsub = mod.subscribeAuthSyncEvents((evt) => received.push(evt));

    const payload = mod.broadcastAuthSyncEvent('override_ended');
    expect(payload?.type).toBe('override_ended');
    expect(JSON.parse(env.store.get(mod.AUTH_SYNC_STORAGE_KEY))).toEqual(payload);

    env.windowObj.dispatchStorageEvent(
      mod.AUTH_SYNC_STORAGE_KEY,
      JSON.stringify({ type: 'override_ended', ts: 4004, sender: 'safari-tab' }),
    );
    expect(received).toHaveLength(1);
    expect(received[0].type).toBe('override_ended');
    unsub();

    // Private mode where localStorage throws must never throw
    const privateEnv = createMockBrowserEnv({ withBroadcastChannel: false, throwingStorage: true });
    vi.stubGlobal('window', privateEnv.windowObj);
    vi.stubGlobal('localStorage', privateEnv.localStorage);
    expect(() => mod.broadcastAuthSyncEvent('logout')).not.toThrow();
  });
});

describe('2. CommanderLayout strict 4-digit PIN gate, cross-tab sync, and manager lockout indicator', () => {
  const layoutSrc = read('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx');
  const pillSrc = read('src/components/commander/staff/PinLockoutHeaderPill.jsx');

  it('enforces strictly 4-digit PIN ONLY on the PIN gate', () => {
    expect(layoutSrc).toContain('maxLength={4}');
    expect(layoutSrc).not.toContain('maxLength={6}');
    expect(layoutSrc).toContain("replace(/\\D/g, '').slice(0, 4)");
    expect(layoutSrc).toContain('pinInput.length !== 4');
    expect(layoutSrc).toContain("setPinError('Enter 4-Digit PIN')");
    expect(layoutSrc).not.toContain('Enter At Least 4 Digits');
  });

  it('wires cross-tab logout and override_ended broadcasts and subscriber handler', () => {
    expect(layoutSrc).toContain('crossTabAuthSync');
    expect(layoutSrc).toContain("broadcastAuthSyncEvent('logout')");
    const overrideBroadcasts = layoutSrc.match(/broadcastAuthSyncEvent\('override_ended'\)/g) || [];
    expect(overrideBroadcasts.length).toBeGreaterThanOrEqual(2);
    expect(layoutSrc).toContain('subscribeAuthSyncEvents');
    expect(layoutSrc).toContain("evt?.type === 'logout'");
    expect(layoutSrc).toContain("evt?.type === 'override_ended'");
    expect(layoutSrc).toContain('clearStaffOverride()');
    expect(layoutSrc).toContain('clearOverridePinCaches()');
    expect(layoutSrc).toContain("window.location.href = '/commander/login'");
    expect(layoutSrc).toContain('window.location.reload()');
  });

  it('wires Live Manager PIN Lockout Alert Indicator pill for owner/manager/admin off /commander/staff', () => {
    expect(layoutSrc).toContain('PinLockoutHeaderPill');
    expect(layoutSrc).toMatch(/\/\^\(owner\|manager\|admin\)\$\/i\.test/);
    expect(layoutSrc).toContain("router.pathname !== '/commander/staff'");
    expect(pillSrc).toContain('/api/commander/staff/pin-lockouts');
    expect(pillSrc).toContain('useCommanderSync');
    expect(pillSrc).toContain("entities: ['staff']");
    expect(pillSrc).toContain('PIN Lockouts ({activeCount})');
    expect(pillSrc).toContain('/commander/staff');
    expect(pillSrc).not.toContain('window.open(');
  });
});

describe('3. /commander/waitlist/desk bundle budget optimization contracts', () => {
  const deskSrc = read('pages/commander/waitlist/desk.js');
  const clientWaitSrc = read('src/lib/commander/waitEstimateClient.js');
  const mmColsSrc = read('src/components/commander/waitlist/WaitlistMustMoveColumns.jsx');
  const bannersSrc = read('src/components/commander/waitlist/WaitlistDeskBanners.jsx');

  it('uses pure client-safe waitEstimateClient without server imports on desk.js', async () => {
    expect(deskSrc).toContain("from '../../../src/lib/commander/waitEstimateClient'");
    expect(deskSrc).not.toContain("from '../../../src/lib/commander/waitEstimate'");
    const clientCode = clientWaitSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(clientCode).not.toMatch(/\bimport\b/);
    expect(clientCode).not.toContain('supabaseServerClient');
    expect(clientCode).not.toContain('venueSettings');
    expect(clientCode).not.toContain('serviceRoleKey');

    const { averageWaitMinutes } = await import('../../src/lib/commander/waitEstimateClient.js');
    expect(averageWaitMinutes([{ live_wait_minutes: 15 }, { live_wait_minutes: 35 }])).toBe(25);
    expect(averageWaitMinutes([])).toBeNull();
  });

  it('lazy-loads WaitlistMustMoveColumns, WaitlistDeskBanners, and PageHelp with ssr: false', () => {
    expect(deskSrc).toMatch(/const\s+PageHelp\s*=\s*dynamic\(\(\) => import\('\.\.\/\.\.\/\.\.\/src\/components\/commander\/shared\/PageHelp'\),\s*\{\s*ssr:\s*false\s*\}\)/);
    expect(deskSrc).toMatch(/const\s+WaitlistDeskBanners\s*=\s*dynamic\(\(\) => import\('\.\.\/\.\.\/\.\.\/src\/components\/commander\/waitlist\/WaitlistDeskBanners'\),\s*\{\s*ssr:\s*false\s*\}\)/);
    expect(deskSrc).toMatch(/const\s+WaitlistMustMoveColumns\s*=\s*dynamic\(\(\) => import\('\.\.\/\.\.\/\.\.\/src\/components\/commander\/waitlist\/WaitlistMustMoveColumns'\),\s*\{\s*ssr:\s*false\s*\}\)/);
    expect(deskSrc).not.toMatch(/^import\s+\{[^}]*\bSatinButton\b/m);
    expect(mmColsSrc).toContain('Must-Move List');
    expect(mmColsSrc).toContain('SatinButton');
    expect(bannersSrc).toContain('Undo No-Show');
    expect(bannersSrc).toContain('SatinButton');
  });

  it('contains zero em dashes, en dashes, emojis, or window.open across all new Lane P4 files', () => {
    const newFiles = [
      'src/lib/commander/crossTabAuthSync.js',
      'src/lib/commander/waitEstimateClient.js',
      'src/components/commander/staff/PinLockoutHeaderPill.jsx',
      'src/components/commander/waitlist/WaitlistMustMoveColumns.jsx',
      'src/components/commander/waitlist/WaitlistDeskBanners.jsx',
    ];
    for (const rel of newFiles) {
      const src = read(rel);
      expect(src, `${rel} must not contain em dash`).not.toContain('\u2014');
      expect(src, `${rel} must not contain en dash`).not.toContain('\u2013');
      expect(src, `${rel} must not contain window.open(`).not.toContain('window.open(');
      expect(src, `${rel} must not contain emojis`).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
