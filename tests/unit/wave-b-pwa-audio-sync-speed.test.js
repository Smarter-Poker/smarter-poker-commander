/**
 * Wave B Unit & Structural Regression Suite:
 * PWA Offline Shell, Offline Mutation Queue, Singleton Web Audio Sound Engine,
 * Cross-Tab Sync Coverage, LoadError Resilience, Page Visibility Throttling &
 * Lazy Modal Splitting.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  currentClubOfflineActions,
  STORAGE_KEY,
  QUEUE_TTL_MS,
  MAX_QUEUE_ITEMS,
  enqueueOfflineAction,
  enqueueIdbMutation,
  getPendingOfflineActions,
  flushOfflineQueue,
  clearOfflineQueue,
} from '../../src/lib/commander/offlineQueue.js';
import {
  playTone,
  playSoundPack,
  playSeatCall,
  playSuccess,
  setAudioMuted,
  isAudioMuted,
  closeAudioContext,
} from '../../src/lib/commander/soundEngine.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function walkJsFiles(dir) {
  const out = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    const full = join(ROOT, rel);
    if (statSync(full).isDirectory()) {
      out.push(...walkJsFiles(rel));
    } else if (/\.(js|jsx)$/.test(name)) {
      out.push(rel);
    }
  }
  return out;
}

function createMockWindow(audioCtor) {
  const store = new Map();
  const dispatched = [];
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  return {
    localStorage,
    dispatchEvent: vi.fn((ev) => { dispatched.push(ev); return true; }),
    AudioContext: audioCtor,
    _store: store,
    _dispatched: dispatched,
  };
}

// ─── 1. Offline Mutation Queue Unit Tests ───────────────────────────────────
describe('Wave B — offlineQueue.js (enqueue, TTL, flush 2xx/4xx/5xx, clear)', () => {
  let origWindow;
  let origCustomEvent;

  beforeEach(() => {
    origWindow = globalThis.window;
    origCustomEvent = globalThis.CustomEvent;
    globalThis.window = createMockWindow(undefined);
    globalThis.CustomEvent = class MockCustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    };
    clearOfflineQueue();
  });

  afterEach(() => {
    clearOfflineQueue();
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
    if (origCustomEvent === undefined) delete globalThis.CustomEvent;
    else globalThis.CustomEvent = origCustomEvent;
  });

  it('enqueues actions, caps at MAX_QUEUE_ITEMS, and clears cleanly', () => {
    const a1 = enqueueOfflineAction({
      url: '/api/commander/floor-calls',
      method: 'post',
      body: { table_number: 4, reason: 'chip_fill' },
      label: 'Chip Fill Table 4',
    });
    expect(a1).toBeTruthy();
    expect(a1.method).toBe('POST');
    expect(getPendingOfflineActions()).toHaveLength(1);

    // Rejects blank URL
    expect(enqueueOfflineAction({ url: '   ' })).toBeNull();
    expect(getPendingOfflineActions()).toHaveLength(1);

    // Enforces MAX_QUEUE_ITEMS cap
    for (let i = 0; i < MAX_QUEUE_ITEMS + 5; i++) {
      enqueueOfflineAction({ url: `/api/commander/item/${i}`, method: 'POST', body: { i } });
    }
    const capped = getPendingOfflineActions();
    expect(capped).toHaveLength(MAX_QUEUE_ITEMS);
    expect(capped[capped.length - 1].url).toBe(`/api/commander/item/${MAX_QUEUE_ITEMS + 4}`);

    // Clear removes storage entry
    clearOfflineQueue();
    expect(getPendingOfflineActions()).toEqual([]);
    expect(globalThis.window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('prunes actions older than 24-hour TTL while keeping fresh items', () => {
    const now = Date.now();
    const expired = {
      id: 'old-1',
      url: '/api/commander/old',
      method: 'POST',
      body: { stale: true },
      headers: {},
      label: 'Old Action',
      queuedAt: now - QUEUE_TTL_MS - 10_000,
    };
    const fresh = {
      id: 'new-1',
      url: '/api/commander/fresh',
      method: 'PATCH',
      body: { ok: true },
      headers: {},
      label: 'Fresh Action',
      queuedAt: now - 1000,
    };
    globalThis.window.localStorage.setItem(STORAGE_KEY, JSON.stringify([expired, fresh]));

    const pending = getPendingOfflineActions();
    expect(pending.map((x) => x.id)).toEqual(['new-1']);
  });

  it('holds offline writes for the original club and operator', async () => {
    const select = (venue_id, user_id) => window.localStorage.setItem('commander_staff', JSON.stringify({ venue_id, user_id, role: 'owner' }));
    select(10, 'first');
    enqueueOfflineAction({ url: '/api/commander/floor-calls', method: 'POST' });
    await enqueueIdbMutation({ url: '/api/commander/waitlist', method: 'POST' });
    const send = vi.fn(async () => ({ ok: true, status: 200 }));
    select(20, 'first');
    expect((await flushOfflineQueue(send)).remaining).toBe(2);
    select(10, 'second');
    expect((await flushOfflineQueue(send)).remaining).toBe(2);
    expect(send).not.toHaveBeenCalled();
    select(10, 'first');
    expect((await flushOfflineQueue(send)).flushed).toBe(2);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('retains safe success and rejection receipts only for the original club and operator', async () => {
    const select = (venue_id, id) => window.localStorage.setItem('commander_staff', JSON.stringify({venue_id,id,role:'floor'}));
    select(12, 'a');
    enqueueOfflineAction({ url: '/api/commander/waitlist?private=excluded', body: { private: 'secret' } });
    await enqueueIdbMutation({ url: '/api/commander/tables', headers: { Authorization: 'secret' } });
    expect(await currentClubOfflineActions()).toHaveLength(2);
    await flushOfflineQueue(async url => ({status: url.includes('waitlist') ? 201 : 400}));
    const history = await currentClubOfflineActions();
    expect(history.map(x => x.outcome).sort()).toEqual(['Rejected (400)', 'Synced']);
    expect(history.every(x => x.queuedAt && x.resolvedAt)).toBe(true);
    expect(JSON.stringify(history)).not.toMatch(/secret|private/);
    select(13, 'a');
    expect(await currentClubOfflineActions()).toEqual([]);
    select(12, 'b');
    expect(await currentClubOfflineActions()).toEqual([]);
  });

  it('flushOfflineQueue removes 2xx successes, drops permanent 4xx errors, and retains 5xx / network failures', async () => {
    enqueueOfflineAction({ url: '/api/commander/ok', method: 'POST', body: { a: 1 }, label: 'Ok' });
    enqueueOfflineAction({ url: '/api/commander/bad-400', method: 'POST', body: { a: 2 }, label: 'Bad' });
    enqueueOfflineAction({ url: '/api/commander/server-503', method: 'PATCH', body: { a: 3 }, label: 'Down' });
    enqueueOfflineAction({ url: '/api/commander/net-err', method: 'DELETE', label: 'Offline' });

    const mockFetch = vi.fn(async (url) => {
      if (url === '/api/commander/ok') return { ok: true, status: 200 };
      if (url === '/api/commander/bad-400') return { ok: false, status: 400 };
      if (url === '/api/commander/server-503') return { ok: false, status: 503 };
      throw new Error('Network unreachable');
    });

    const result = await flushOfflineQueue(mockFetch);
    expect(mockFetch).toHaveBeenCalledTimes(4);
    expect(result).toEqual({ flushed: 1, failed: 3, held: 0, signInRequired: false, remaining: 2 });

    const remainingUrls = getPendingOfflineActions().map((x) => x.url);
    expect(remainingUrls).toEqual(['/api/commander/server-503', '/api/commander/net-err']);
  });
});

// ─── 2. Singleton Web Audio Sound Engine Unit Tests ─────────────────────────
describe('Wave B — soundEngine.js (playTone, playSoundPack, singleton AudioContext reuse)', () => {
  let origWindow;
  let origCustomEvent;
  let ctorSpy;
  let oscillators;

  function makeMockAudioContext() {
    const ctx = {
      state: 'running',
      currentTime: 10,
      destination: { kind: 'destination' },
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => { ctx.state = 'closed'; }),
      createOscillator: vi.fn(() => {
        const osc = {
          type: 'sine',
          frequency: {
            setValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
        oscillators.push(osc);
        return osc;
      }),
      createGain: vi.fn(() => ({
        gain: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      })),
    };
    return ctx;
  }

  beforeEach(() => {
    origWindow = globalThis.window;
    origCustomEvent = globalThis.CustomEvent;
    oscillators = [];
    ctorSpy = vi.fn(function MockAudioCtx() {
      return makeMockAudioContext();
    });
    globalThis.window = createMockWindow(ctorSpy);
    globalThis.CustomEvent = class MockCustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    };
    closeAudioContext();
    setAudioMuted(false);
  });

  afterEach(() => {
    closeAudioContext();
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
    if (origCustomEvent === undefined) delete globalThis.CustomEvent;
    else globalThis.CustomEvent = origCustomEvent;
  });

  it('playTone synthesizes a single note and honors mute unless force is true', () => {
    expect(playTone({ freq: 660, duration: 0.25, type: 'triangle', gain: 0.2 })).toBe(true);
    expect(oscillators).toHaveLength(1);
    expect(oscillators[0].type).toBe('triangle');
    expect(oscillators[0].frequency.setValueAtTime).toHaveBeenCalledWith(660, 10);

    setAudioMuted(true);
    expect(isAudioMuted()).toBe(true);
    expect(playTone({ freq: 880 })).toBe(false);
    expect(oscillators).toHaveLength(1);

    expect(playTone({ freq: 880, force: true })).toBe(true);
    expect(oscillators).toHaveLength(2);
  });

  it('playSoundPack supports all named packs and returns true for silent without creating oscillators', () => {
    expect(playSoundPack('silent', 'level_end')).toBe(true);
    expect(oscillators).toHaveLength(0);

    const packs = ['classic', 'modern', 'casino', 'chime', 'bell', 'horn', 'gong', 'arcade', 'voice'];
    for (const pack of packs) {
      const before = oscillators.length;
      expect(playSoundPack(pack, 'level_end'), `pack ${pack}`).toBe(true);
      expect(oscillators.length, `pack ${pack} should schedule >= 1 oscillator`).toBeGreaterThan(before);
    }

    // Event frequency variations
    const beforeBreak = oscillators.length;
    expect(playSoundPack('classic', 'break')).toBe(true);
    expect(playSoundPack('classic', 'final_table')).toBe(true);
    expect(playSoundPack('classic', 'warning')).toBe(true);
    expect(oscillators.length).toBeGreaterThan(beforeBreak + 4);
  });

  it('reuses a single AudioContext across repeated cues (zero browser 6-context cap leaks)', () => {
    playTone({ freq: 440 });
    playSoundPack('casino', 'level_end');
    playSeatCall();
    playSuccess();
    playSoundPack('gong', 'final');

    expect(ctorSpy).toHaveBeenCalledTimes(1);
  });
});

// ─── 3. Permanent AudioContext Ban Law ──────────────────────────────────────
describe('Wave B Law — Zero raw AudioContext or webkitAudioContext under pages/commander/', () => {
  it('every file under pages/commander/ delegates audio exclusively to src/lib/commander/soundEngine.js', () => {
    const offenders = [];
    for (const file of walkJsFiles('pages/commander')) {
      const src = read(file);
      if (/\b(?:webkit)?AudioContext\b/.test(src)) {
        offenders.push(file);
      }
    }
    expect(offenders, 'Migrate all Web Audio cues to src/lib/commander/soundEngine.js').toEqual([]);
  });
});

// ─── 4. PWA Service Worker & Offline Power Host ─────────────────────────────
describe('Wave B — PWA Service Worker & Offline Status Pill', () => {
  it('public/sw.js exists, never caches /api/, and serves a dark #SMARTERDESIGN offline recovery shell', () => {
    expect(existsSync(join(ROOT, 'public/sw.js'))).toBe(true);
    const sw = read('public/sw.js');
    expect(sw).toContain("url.pathname.startsWith('/api/')");
    expect(sw).toContain("url.pathname.startsWith('/_next/static/')");
    expect(sw).toContain('#040D18');
    expect(sw).toContain('#0A1829');
    expect(sw).toContain('Connection Lost');
    // No inline handler attribute (2026-12-10): the smarter.poker policy refuses
    // them (script-src-attr 'none'); the retry button is wired by the script.
    expect(sw).not.toMatch(/\son[a-z]+="/);
    expect(sw).toContain("document.getElementById('retry-connection')");
  });

  it('pages/_app.js registers /sw.js', () => {
    const app = read('pages/_app.js');
    expect(app).toContain("serviceWorker.register('/sw.js')");
  });

  it('CommanderPowerHost.jsx wires the offline status pill and flushOfflineQueue', () => {
    const host = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(host).toContain('flushOfflineQueue');
    expect(host).toContain('currentClubOfflineActions');
    expect(host).toContain('<OfflineDeskBanner');
    expect(read('src/components/commander/shared/OfflineDeskBanner.jsx')).toContain('Offline: Changes Will Sync When Reconnected');
    expect(host).toContain("window.addEventListener('offline'");
  });
});

// ─── 5. useCommanderSync Coverage ───────────────────────────────────────────
describe('Wave B — useCommanderSync Realtime Wiring Across Standalone & Reports Pages', () => {
  const SYNC_PAGES = [
    'pages/commander/print-station.js',
    'pages/commander/tablet/[tableNumber].js',
    'pages/commander/system-info.js',
    'pages/commander/qr-code.js',
    'pages/commander/reports/analytics-daily.js',
    'pages/commander/reports/daily-summary.js',
    'pages/commander/reports/player-activity.js',
    'pages/commander/reports/revenue.js',
    'pages/commander/reports/staff-activity.js',
    'pages/commander/reports/table-utilization.js',
    'pages/commander/reports/tax-compliance.js',
    'pages/commander/reports/tournament-results.js',
    'pages/commander/reports/waitlist-metrics.js',
  ];

  it.each(SYNC_PAGES)('%s wires useCommanderSync', (file) => {
    const src = read(file);
    if (file === 'pages/commander/tablet/[tableNumber].js') {
      expect(src).toContain("import('../../../src/components/commander/tablets/TabletSyncBridge')");
      expect(src).toContain('dynamic(() => loadTabletSyncBridge(), { ssr: false })');
      expect(src).toContain('<TabletSyncBridge venueId={venueId} onRefetch={onTabletSyncRefetch} options={TABLET_SYNC_OPTIONS} />');
      expect(src.match(/\{syncBridge\}/g)).toHaveLength(2); // Starts during loading and stays mounted with the roster.
      expect(src).toMatch(/const onTabletSyncRefetch = useCallback\(\(\) => \{\s*fetchData\(\);\s*reloadLocalSeatTimers\(\);\s*reloadLocalHouseRules\(\);/);
      expect(read('src/components/commander/tablets/TabletSyncBridge.jsx')).toContain('useCommanderSync(venueId, onRefetch, options)');
      return;
    }
    expect(src).toMatch(/useCommanderSync\s*\(/);
  });
});

// ─── 6. LoadError Resilience Coverage ───────────────────────────────────────
describe('Wave B — LoadError Banner Coverage Across Staff & TD Pages', () => {
  const LOAD_ERROR_PAGES = [
    'pages/commander/table-tablets.js',
    'pages/commander/promotions.js',
    'pages/commander/print-station.js',
    'pages/commander/high-hands.js',
    'pages/commander/announcements.js',
    'pages/commander/game-types.js',
    'pages/commander/open-game.js',
    'pages/commander/poker-room.js',
    'pages/commander/table-assignments.js',
    'pages/commander/leaderboard-builder.js',
    'pages/commander/td/[tournamentId]/clock.js',
    'pages/commander/td/[tournamentId]/players.js',
    'pages/commander/td/[tournamentId]/register.js',
  ];

  it.each(LOAD_ERROR_PAGES)('%s mounts <LoadError with retry handling', (file) => {
    const src = read(file);
    expect(src).toMatch(/<LoadError\b/);
  });
});

// ─── 7. Lazy-Loaded Modals & Page Visibility Throttling ─────────────────────
describe('Wave B — Bundle Splitting & Page Visibility Throttling', () => {
  it('table-tablets.js lazy-loads TableTabletModals via next/dynamic({ ssr: false })', () => {
    expect(existsSync(join(ROOT, 'src/components/commander/tablets/TableTabletModals.jsx'))).toBe(true);
    const src = read('pages/commander/table-tablets.js');
    expect(src).toMatch(/import\s+dynamic\s+from\s+['"]next\/dynamic['"]/);
    expect(src).toMatch(/TableTabletModals\s*=\s*dynamic\([\s\S]*?tablets\/TableTabletModals['"][\s\S]*?ssr:\s*false/);
    expect(src).toContain('<TableTabletModals');
  });

  it('promotions.js lazy-loads PromotionEditorModal via next/dynamic({ ssr: false })', () => {
    expect(existsSync(join(ROOT, 'src/components/commander/promotions/PromotionEditorModal.jsx'))).toBe(true);
    const src = read('pages/commander/promotions.js');
    expect(src).toMatch(/import\s+dynamic\s+from\s+['"]next\/dynamic['"]/);
    expect(src).toMatch(/PromotionEditorModal\s*=\s*dynamic\([\s\S]*?promotions\/PromotionEditorModal['"][\s\S]*?ssr:\s*false/);
    expect(src).toContain('<PromotionEditorModal');
  });

  it('background polling intervals guard document.hidden on table-tablets, displays, and lobby', () => {
    const files = [
      'pages/commander/table-tablets.js',
      'pages/commander/displays/combined.js',
      'pages/commander/displays/waitlist.js',
      'pages/commander/displays/tables.js',
      'pages/commander/lobby.js',
    ];
    for (const file of files) {
      const src = read(file);
      expect(src, `${file} missing document.hidden visibility guard`).toContain('document.hidden');
    }
  });
});
