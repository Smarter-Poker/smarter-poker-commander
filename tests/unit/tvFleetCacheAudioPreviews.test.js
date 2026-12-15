/**
 * Phase 2 Wall TV Fleet Enhancements — Unit, API & Contract Tests (2026-12-13)
 *
 * Covers:
 *  1. /commander/tv proxy-safe alias route & headerless/viewport registrations
 *  2. tvSessionCache (zero-spinner playlist hydration + TTL + useDisplayHeartbeat wiring)
 *  3. tvOfflineSnapshot (PII/secret stripping, 120 KB cap, 24h TTL, 8 core TV boards)
 *  4. PATCH /api/displays/[deviceId]/config primary_audio + sibling primary_audio_only sync
 *     (venue isolation, tablet exclusion, unlock cleanup, fail-closed sibling error)
 *  5. GET /api/displays/status app_version extraction + summarizeTvFleetHealth
 *  6. Display Hub Primary Audio TV toggle + opt-in lazy Live Wall Previews wiring
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import {
  setCachedDeviceConfig,
  getCachedDeviceConfig,
  setCachedVenueMeta,
  getCachedVenueMeta,
  clearTvSessionCache,
} from '../../src/lib/commander/tvSessionCache';
import {
  TV_OFFLINE_SNAPSHOT_MAX_BYTES,
  sanitizeTvSnapshotPayload,
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  clearTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../src/lib/commander/tvOfflineSnapshot';
import { summarizeTvFleetHealth } from '../../src/components/commander/dashboard/TvOfflineAlert';
import { TV_VIEWPORT_ROUTES, isTvViewportRoute, shouldUseDesktopTvViewport } from '../../src/lib/commander/tvViewportFit';

const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: statusHandler } = await import('../../pages/api/displays/status.js');

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    size: () => map.size,
  };
}

describe('/commander/tv Proxy-Safe Alias & Headerless Registrations', () => {
  it('re-exports pages/tv.js and registers /commander/tv across viewport, headerless, and staff registries', () => {
    const aliasSrc = read('pages/commander/tv.js');
    expect(aliasSrc).toContain("export { default } from '../tv'");

    expect(TV_VIEWPORT_ROUTES).toContain('/commander/tv');
    expect(isTvViewportRoute('/commander/tv')).toBe(true);
    expect(shouldUseDesktopTvViewport('/commander/tv')).toBe(true);

    const appSrc = read('pages/_app.js');
    expect(appSrc).toContain("'/commander/tv'");
    const regSrc = read('src/components/commander/shared/staffRouteRegistry.js');
    expect(regSrc).toContain("'/commander/tv'");
  });
});

describe('tvSessionCache — Zero-Spinner Playlist Transition Cache', () => {
  beforeEach(() => clearTvSessionCache());

  it('stores, merges, expires, and clears deviceConfig and venueMeta cleanly', () => {
    const now = 1_700_000_000_000;
    setCachedDeviceConfig('tv-left', { device_id: 'tv-left', display_mode: 'waitlist' }, now);
    expect(getCachedDeviceConfig('tv-left', { nowMs: now + 5000 })).toEqual({
      device_id: 'tv-left',
      display_mode: 'waitlist',
    });
    expect(getCachedDeviceConfig('tv-left', { ttlMs: 1000, nowMs: now + 2000 })).toBeNull();

    setCachedVenueMeta('42', { roomOpen: true }, now);
    setCachedVenueMeta('42', { venueName: 'Club JAQK' }, now + 100);
    expect(getCachedVenueMeta('42', { nowMs: now + 500 })).toEqual({
      roomOpen: true,
      venueName: 'Club JAQK',
    });

    clearTvSessionCache('42');
    expect(getCachedVenueMeta('42', { nowMs: now + 500 })).toBeNull();
  });

  it('is wired into useDisplayHeartbeat for synchronous first-frame deviceConfig hydration', () => {
    const hb = read('src/hooks/useDisplayHeartbeat.js');
    expect(hb).toContain('getCachedDeviceConfig');
    expect(hb).toContain('setCachedDeviceConfig');
  });
});

describe('tvOfflineSnapshot — Sanitized Cold-Boot Outage Recovery', () => {
  it('strips all sensitive PII/auth keys recursively while preserving public board data', () => {
    const cleaned = sanitizeTvSnapshotPayload({
      tables: [{ table_number: 1, game_type: 'NLH' }],
      waitlists: [{
        id: 'w1',
        player_name: 'Ava S.',
        player_phone: '555-0199',
        email: 'ava@example.com',
        pin_hash: 'secret-hash',
        access_token: 'jwt-secret',
        dob: '1990-01-01',
        nested: { ssn: '123-45-6789', safe: 'ok' },
      }],
    });
    expect(cleaned.tables).toEqual([{ table_number: 1, game_type: 'NLH' }]);
    expect(cleaned.waitlists[0]).toEqual({
      id: 'w1',
      player_name: 'Ava S.',
      nested: { safe: 'ok' },
    });
  });

  it('saves, loads, expires after 24h, clears, and rejects oversized (>120 KB) payloads', () => {
    const storage = createMemoryStorage();
    const now = 1_700_000_000_000;

    expect(saveTvBoardSnapshot('42', 'waitlist', { waitlists: [{ id: '1', player_phone: '999' }] }, { storage, savedAtMs: now })).toBe(true);
    const loaded = loadTvBoardSnapshot('42', 'waitlist', { storage, nowMs: now + 120_000 });
    expect(loaded).toEqual({
      savedAt: now,
      data: { waitlists: [{ id: '1' }] },
    });
    expect(formatSnapshotAgeLabel(now, now + 5 * 60_000)).toBe('Updated 5 Min Ago');
    expect(formatSnapshotAgeLabel(now, now + 2 * 60 * 60_000)).toBe('Updated 2 Hours Ago');

    // Oversized payload is refused cleanly
    const huge = { items: Array.from({ length: 120 }, (_, i) => ({ id: i, text: 'x'.repeat(1500) })) };
    expect(JSON.stringify(huge).length).toBeGreaterThan(TV_OFFLINE_SNAPSHOT_MAX_BYTES);
    expect(saveTvBoardSnapshot('42', 'huge', huge, { storage, savedAtMs: now })).toBe(false);

    // Expired snapshot returns null and prunes storage key
    expect(loadTvBoardSnapshot('42', 'waitlist', { storage, nowMs: now + 25 * 60 * 60_000 })).toBeNull();
    expect(storage.size()).toBe(0);

    // Explicit clear removes saved snapshot
    saveTvBoardSnapshot('42', 'announcements', { announcements: [{ id: 'a1' }] }, { storage, savedAtMs: now });
    clearTvBoardSnapshot('42', 'announcements', { storage });
    expect(loadTvBoardSnapshot('42', 'announcements', { storage, nowMs: now + 1000 })).toBeNull();
  });

  it('is wired across all 8 core wall TV boards', () => {
    for (const rel of [
      'pages/commander/displays/waitlist.js',
      'pages/commander/displays/announcements.js',
      'pages/commander/displays/promotions.js',
      'pages/commander/displays/leaderboard.js',
      'pages/commander/displays/dealers.js',
      'pages/commander/displays/combined.js',
      'pages/commander/displays/floor-wallboard.js',
      'pages/commander/displays/tables.js',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must import saveTvBoardSnapshot`).toContain('saveTvBoardSnapshot');
      expect(src, `${rel} must import loadTvBoardSnapshot`).toContain('loadTvBoardSnapshot');
    }
  });
});

describe('Primary Audio TV Synchronization & TV Fleet Health', () => {
  const floorStaff = staffRow('floor-1', 42, 'floor');

  beforeEach(() => {
    resetCmdg({
      commander_staff: [floorStaff],
      commander_table_displays: [
        {
          id: 'd1',
          venue_id: 42,
          device_id: 'tv-main',
          device_name: 'Main Wall TV',
          device_type: 'tv',
          display_mode: 'waitlist',
          is_online: true,
          last_heartbeat: new Date().toISOString(),
          config: { audio_chimes: true, telemetry: { app_version: 'sha-old-111' } },
        },
        {
          id: 'd2',
          venue_id: 42,
          device_id: 'tv-side',
          device_name: 'Side Wall TV',
          device_type: 'tv',
          display_mode: 'promotions',
          is_online: true,
          last_heartbeat: new Date().toISOString(),
          config: { audio_chimes: true, telemetry: { app_version: 'sha-cur-999' } },
        },
        {
          id: 'd3',
          venue_id: 42,
          device_id: 'tablet-1',
          device_name: 'Table 1 Tablet',
          device_type: 'tablet',
          display_mode: 'waitlist',
          is_online: true,
          last_heartbeat: new Date().toISOString(),
          config: { keep: 'yes' },
        },
        {
          id: 'd4',
          venue_id: 99,
          device_id: 'other-venue-tv',
          device_name: 'Other Club TV',
          device_type: 'tv',
          display_mode: 'waitlist',
          is_online: true,
          last_heartbeat: new Date().toISOString(),
          config: { audio_chimes: true },
        },
      ],
    });
  });

  it('designates primary_audio on one TV, mutes sibling venue TVs only, and clears lock when unset', async () => {
    const res1 = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-main' },
      headers: await staffHeader(floorStaff),
      body: { primary_audio: true },
    });
    expect(res1.statusCode).toBe(200);
    expect(res1.body.data.display.config.primary_audio).toBe(true);
    expect(res1.body.data.display.config.primary_audio_only).toBe(false);

    const rows = harness.db.tables.commander_table_displays;
    const sideTv = rows.find((r) => r.device_id === 'tv-side');
    const tablet = rows.find((r) => r.device_id === 'tablet-1');
    const otherClubTv = rows.find((r) => r.device_id === 'other-venue-tv');

    expect(sideTv.config.primary_audio).toBe(false);
    expect(sideTv.config.primary_audio_only).toBe(true);
    expect(sideTv.config.audio_chimes).toBe(true);
    // Tablet and other-venue TV remain untouched
    expect(tablet.config).toEqual({ keep: 'yes' });
    expect(otherClubTv.config.primary_audio_only).toBeUndefined();

    // Clearing primary_audio unlocks all sibling TVs
    const res2 = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-main' },
      headers: await staffHeader(floorStaff),
      body: { primary_audio: false },
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.body.data.display.config.primary_audio).toBe(false);
    expect(rows.find((r) => r.device_id === 'tv-side').config.primary_audio_only).toBe(false);
  });

  it('exposes app_version from GET /api/displays/status without leaking raw config and summarizes offline + outdated TVs', async () => {
    const res = await call(statusHandler, {
      method: 'GET',
      query: { venue_id: '42' },
      headers: await staffHeader(floorStaff),
    });
    expect(res.statusCode).toBe(200);
    const main = res.body.data.find((d) => d.device_id === 'tv-main');
    expect(main.app_version).toBe('sha-old-111');
    expect(main.config).toBeUndefined();

    const summary = summarizeTvFleetHealth(
      [
        ...res.body.data,
        { device_id: 'tv-down', device_type: 'tv', is_online: false, app_version: 'sha-old-111' },
      ],
      'sha-cur-999'
    );
    expect(summary).toEqual({ total: 3, offline: 1, outdated: 1 });
  });

  it('wires Primary Audio TV toggle and opt-in lazy Live Wall Previews in pages/commander/displays/index.js', () => {
    const hub = `${read('pages/commander/displays/index.js')}\n${read('src/components/commander/displays/TvDeviceCard.jsx')}`;
    expect(hub).toContain('data-testid="toggle-live-wall-previews"');
    expect(hub).toContain('data-testid="live-wall-preview-grid"');
    expect(hub).toContain('preview=1&muted=1');
    expect(hub).toContain('loading="lazy"');
    expect(hub).toContain('Primary Audio TV');
    expect(hub).toContain('data-testid="tv-primary-audio-badge"');
    expect(hub).toContain('data-testid="tv-secondary-muted-badge"');
  });
});
