/**
 * Round 7 Slice R7-3 Regression & Hardening Test Suite
 *
 * Covers every defect fixed at root cause in R7-3:
 *  1. P0-1: `/commander/displays/l-bar` dead API endpoint replacement + table/live-game merge + AbortController
 *  2. P0-2: Legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY` replacement via `resolveAnonKey()` on waitlist APIs
 *           + `print-station.js` lazy supabase & `Array.isArray(copies)` crash guard + `pair.js` lazy supabase
 *  3. P1-1: `/commander/pass/[token]` proxy-safe API path, retry button, WCAG viewport (`SEOHead`),
 *           `AbortController` + `readJson`, dark-card `data-dark-surface`, and `theme-boot.js` route classification
 *  4. P1-3: `ThemeSyncBridge.jsx` paired TV hydration (`x-device-credential` via `tvCredentialHeaders`)
 *           and `/tv`, `/commander/tv`, `/commander/pass/` route sync
 *  5. P1-5: `pages/commander/displays/live-clock.js` wrapped in `TvDisplayShell` + `useTvScreen` + `DisplayPreviewBackButton`
 *  6. P1-6: Light Mode dark-surface contrast fixes (`members.js`, `staff-activity.js`, `TableChangeBoardPanel.jsx`,
 *           `table-tablets.js`, `TabletFleetPanels.jsx`)
 *  7. P2-1/P2-3 & Bundle Cuts: `WaitlistQrActionBar.jsx`/`TdQrActionBar.jsx` double-submit lock + scan AbortController,
 *           `KioskAccountPanel.jsx`/`VenueRewards.jsx` `readJson`, `qrSymbol` swap & lazy `escposPrinter`
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { asArray } from '../../src/lib/commander/apiShape.js';
import {
  buildPassiveAuthHeaders,
  classifyAppThemeRoute,
  getActiveCredentialIdentity,
  hasStaffOrTvCredentials,
  resolveThemeHydrationRequest,
  syncAppDocumentTheme,
} from '../../src/components/commander/shared/ThemeSyncBridge.jsx';
import { readTvWaitlistSettings } from '../../src/lib/commander/tvWaitlistRead.js';
import {
  DEVICE_CREDENTIAL_HEADER,
  setTvCredential,
  storeDeviceCredential,
} from '../../src/lib/commander/deviceCredentialClient.js';
import { SUPABASE_PUBLISHABLE_FALLBACK } from '../../src/lib/supabaseKeys.js';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function loadMergeLBarTables() {
  const src = read('pages/commander/displays/l-bar.js');
  const start = src.indexOf('export function mergeLBarTables(');
  if (start < 0) throw new Error('mergeLBarTables export not found in pages/commander/displays/l-bar.js');
  let depth = 0;
  let started = false;
  let end = -1;
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') { depth += 1; started = true; }
    else if (ch === '}') {
      depth -= 1;
      if (started && depth === 0) { end = i + 1; break; }
    }
  }
  if (end < 0) throw new Error('Could not parse mergeLBarTables function body');
  const fnSource = src.slice(start, end).replace(/^export\s+/, '');
  return vm.runInNewContext(`(${fnSource})`, { asArray, Map, Number, String });
}

function createStorageMock() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

describe('1. P0-1: /commander/displays/l-bar live room-board + games/live wiring & abort safety', () => {
  it('mergeLBarTables enriches room-board tables with live game seats/players and handles fallback inputs cleanly', () => {
    const mergeLBarTables = loadMergeLBarTables();
    const merged = mergeLBarTables(
      [
        { id: 't1', table_number: 1, game_type: 'NLH', stakes: '1/3', status: 'in_use', current_game_id: 'g1' },
        { id: 't2', table_number: 2, game_type: '', stakes: '', status: 'in_use', commander_games: [{ game_type: 'PLO', stakes: '2/5', status: 'running' }] },
        { id: 't3', table_number: 3, game_type: 'NLH', stakes: '5/10', status: 'available' },
      ],
      [
        { id: 'g1', table_id: 't1', game_type: 'NLH', stakes: '1/3', max_players: 9, current_players: 7, status: 'running' },
        { id: 'g2', table_id: 't2', game_type: 'PLO', stakes: '2/5', max_players: 8, current_players: 6, status: 'running' },
      ]
    );
    expect(merged).toHaveLength(3);
    expect(merged[0]).toMatchObject({ id: 't1', game_type: 'NLH', stakes: '1/3', max_seats: 9, current_players: 7, status: 'in_use' });
    expect(merged[1]).toMatchObject({ id: 't2', game_type: 'PLO', stakes: '2/5', max_seats: 8, current_players: 6, status: 'in_use' });
    expect(merged[2]).toMatchObject({ id: 't3', max_seats: 9, current_players: 0, status: 'available' });

    // Fallback when boardTables is empty but liveGames returns active games
    const fromGamesOnly = mergeLBarTables([], [
      { id: 'g9', table_id: 't9', game_type: 'NLH', stakes: '2/5', max_players: 9, current_players: 8, status: 'running', commander_tables: { table_number: 9 } },
      { id: 'g10', table_id: 't10', game_type: 'NLH', stakes: '1/3', max_players: 9, current_players: 0, status: 'closed' },
    ]);
    expect(fromGamesOnly).toEqual([
      { id: 't9', table_number: 9, game_type: 'NLH', stakes: '2/5', status: 'in_use', max_seats: 9, current_players: 8 },
    ]);
  });

  it('pages/commander/displays/l-bar.js fetches room-board waitlist/supplement + games/live with AbortController, readJson, and paired TV headers', () => {
    const src = read('pages/commander/displays/l-bar.js');
    expect(src).not.toContain('/api/commander/waitlist/board');
    expect(src).toContain('/api/commander/displays/room-board?venue_id=${encVenue}&section=waitlist');
    expect(src).toContain('/api/commander/displays/room-board?venue_id=${encVenue}&section=supplement');
    expect(src).toContain('/api/commander/games/live?venue_id=${encVenue}');
    expect(src).toContain('tvCredentialHeaders');
    expect(src).toContain('fetchCtrlRef');
    expect(src).toContain('readJson(');
    expect(src).toMatch(/if\s*\(signal\?\.aborted\s*\|\|\s*!mountedRef\.current\)\s*return;/);
  });
});

describe('2. P0-2: Waitlist API routes replace disabled legacy JWT anon keys via resolveAnonKey()', () => {
  const LEGACY_JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIn0.legacySig';
  let savedAnon;
  let savedUrl;

  beforeEach(() => {
    savedAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = LEGACY_JWT;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://kuklfnapbkmacvwxktbh.supabase.co';
    vi.resetModules();
  });

  afterEach(() => {
    if (savedAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = savedAnon;
    if (savedUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl;
    vi.doUnmock('../../src/lib/supabaseServerClient');
    vi.resetModules();
  });

  it('pages/api/waitlist/arrive.js and public-join.js never pass a legacy JWT to createClient()', async () => {
    const capturedKeys = [];
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: (_url, key) => {
        capturedKeys.push(key);
        return {
          auth: { getUser: async () => ({ data: { user: null }, error: null }) },
          from: () => ({}),
        };
      },
    }));

    await import('../../pages/api/waitlist/arrive.js');
    await import('../../pages/api/waitlist/public-join.js');

    expect(capturedKeys).toHaveLength(2);
    for (const key of capturedKeys) {
      expect(key).toBe(SUPABASE_PUBLISHABLE_FALLBACK);
      expect(key).not.toBe(LEGACY_JWT);
    }

    const idRouteSrc = read('pages/api/waitlist/[id].js');
    expect(idRouteSrc).toContain('resolveAnonKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).key');
  });

  it('print-station.js guards Array.isArray(copies) on both reviewComplete and copy rendering', () => {
    const src = read('pages/commander/print-station.js');
    expect(src).toContain('Array.isArray(reviewJob?.payload?.print_delivery_review?.copies)');
    expect(src).not.toContain('reviewJob?.payload?.print_delivery_review?.copies.every');
    expect(src).not.toContain('reviewJob.payload.print_delivery_review.copies.map');
  });
});

describe('3. P1-1: /commander/pass/[token] proxy-safe API, WCAG viewport, retry button, dark card surface, and theme-boot', () => {
  it('pages/commander/pass/[token].js fixes proxy 404, removes maximum-scale=1, adds SEOHead, AbortController, readJson, retry button, and data-dark-surface', () => {
    const src = read('pages/commander/pass/[token].js');
    expect(src).toContain('/api/commander/public/member-pass?t=');
    expect(src).not.toMatch(/['"`]\/api\/public\/member-pass/);
    expect(src).not.toContain('maximum-scale=1');
    expect(src).toContain('<SEOHead');
    expect(src).toContain('AbortController');
    expect(src).toContain('readJson');
    expect(src).toContain('digital-member-pass-retry');
    expect(src).toContain('SatinButton');
    expect(src).toContain("data-dark-surface={isDark ? 'true' : undefined}");
  });

  it('public/scripts/theme-boot.js classifies /commander/pass/ as public and /tv & /commander/tv as tv', () => {
    const staticBoot = read('public/scripts/theme-boot.js').trim();
    const runBoot = ({ pathname, osPrefersLight = false, venue = null }) => {
      const store = new Map();
      if (venue) store.set('commander_venue_theme', JSON.stringify(venue));
      const root = { dataset: {}, style: {} };
      const meta = { content: '#040D18', setAttribute(k, v) { if (k === 'content') this.content = v; } };
      vm.runInNewContext(staticBoot, {
        Date,
        Intl,
        URLSearchParams,
        location: { pathname, search: '' },
        document: { cookie: '', documentElement: root, querySelector: () => meta },
        localStorage: {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => { store.set(k, String(v)); },
        },
        window: { matchMedia: () => ({ matches: osPrefersLight }) },
      });
      return root.dataset.sdTheme;
    };

    expect(runBoot({ pathname: '/commander/pass/tok-abc', osPrefersLight: true })).toBe('light');
    expect(runBoot({ pathname: '/commander/prefill', osPrefersLight: true })).toBe('light');
    expect(runBoot({ pathname: '/tv', venue: { default_theme: 'light', display_theme: 'dark' }, osPrefersLight: true })).toBe('dark');
    expect(runBoot({ pathname: '/commander/tv', venue: { default_theme: 'light', display_theme: 'dark' }, osPrefersLight: true })).toBe('dark');
  });

  it('pages/commander/prefill.js uses SEOHead (noindex, no maximum-scale=1) and 16px inputs for mobile accessibility', () => {
    const src = read('pages/commander/prefill.js');
    expect(src).toContain('<SEOHead');
    expect(src).toContain('noindex={true}');
    expect(src).not.toContain('maximum-scale=1');
    expect(src).toContain('text-base');
  });
});

describe('4. P1-3: ThemeSyncBridge.jsx paired TV hydration (x-device-credential) & route sync', () => {
  let prevWindow;
  let prevLocalStorage;
  let prevDocument;

  beforeEach(() => {
    prevWindow = globalThis.window;
    prevLocalStorage = globalThis.localStorage;
    prevDocument = globalThis.document;
    const ls = createStorageMock();
    const root = { dataset: {}, style: {}, classList: { add() {}, remove() {} } };
    const meta = { content: '#040D18', setAttribute(k, v) { if (k === 'content') this.content = v; } };
    globalThis.localStorage = ls;
    globalThis.document = { cookie: '', documentElement: root, querySelector: () => meta, head: null };
    globalThis.window = {
      localStorage: ls,
      location: { pathname: '/commander/displays/waitlist', search: '', hash: '', hostname: 'commander.smarter.poker', protocol: 'https:' },
      history: { replaceState: () => {} },
      matchMedia: () => ({ matches: true }),
    };
  });

  afterEach(() => {
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocalStorage;
    globalThis.document = prevDocument;
  });

  it('hydrates paired TV credentials via x-device-credential (never dead x-device-token) for both canonical TVs and /tv Fire TVs', () => {
    const src = read('src/components/commander/shared/ThemeSyncBridge.jsx');
    expect(src).not.toContain('x-device-token');
    expect(src).toContain('tvCredentialHeaders');

    // Canonical /commander/displays/pair TV credential
    setTvCredential({
      token: 'signed-tv-cred-abc',
      device_id: 'tv-lobby-1',
      venue_id: '42',
      device_name: 'Lobby Main TV',
      expires_at: new Date(Date.now() + 86400_000).toISOString(),
    });
    expect(hasStaffOrTvCredentials()).toBe('tv');
    expect(getActiveCredentialIdentity()).toBe('tv:42:tv-lobby-1');
    const headers = buildPassiveAuthHeaders();
    expect(headers[DEVICE_CREDENTIAL_HEADER]).toBe('signed-tv-cred-abc');
    expect(headers['x-device-token']).toBeUndefined();

    // Paired TV hydration MUST target scoped room-board waitlist-settings and NEVER /api/commander/settings
    const tvReq = resolveThemeHydrationRequest();
    expect(tvReq).toEqual({
      credKind: 'tv',
      identity: 'tv:42:tv-lobby-1',
      url: '/api/commander/displays/room-board?venue_id=42&section=waitlist-settings',
      headers: { [DEVICE_CREDENTIAL_HEADER]: 'signed-tv-cred-abc' },
    });
    expect(tvReq.url).not.toContain('/api/commander/settings');

    // Legacy /tv Fire TV fallback (commander_paired_tv_v1 identity + commander_device_credentials_v1 token)
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem('commander_paired_tv_v1', JSON.stringify({ venue_id: '77', device_id: 'tv-fire-2' }));
    storeDeviceCredential('77', 'signed-room-kiosk-tok', new Date(Date.now() + 86400_000).toISOString());
    expect(hasStaffOrTvCredentials()).toBe('tv');
    expect(getActiveCredentialIdentity()).toBe('tv:77:tv-fire-2');
    const legacyHeaders = buildPassiveAuthHeaders();
    expect(legacyHeaders[DEVICE_CREDENTIAL_HEADER]).toBe('signed-room-kiosk-tok');
    expect(legacyHeaders['x-device-token']).toBeUndefined();

    const legacyTvReq = resolveThemeHydrationRequest();
    expect(legacyTvReq).toEqual({
      credKind: 'tv',
      identity: 'tv:77:tv-fire-2',
      url: '/api/commander/displays/room-board?venue_id=77&section=waitlist-settings',
      headers: { [DEVICE_CREDENTIAL_HEADER]: 'signed-room-kiosk-tok' },
    });

    // Native TV kiosk with query venue_id/device_id + commander_device_credentials_v1 (no staff session)
    globalThis.localStorage.clear();
    globalThis.window.location.search = '?venue_id=88&device_id=native-wall-tv';
    storeDeviceCredential('88', 'synthetic-local-device', new Date(Date.now() + 86400_000).toISOString());
    const nativeTvReq = resolveThemeHydrationRequest();
    expect(nativeTvReq).toEqual({
      credKind: 'tv',
      identity: 'tv:88:native-wall-tv',
      url: '/api/commander/displays/room-board?venue_id=88&section=waitlist-settings',
      headers: { [DEVICE_CREDENTIAL_HEADER]: 'synthetic-local-device' },
    });

    // Staff session continues to hydrate from /api/commander/settings
    globalThis.localStorage.clear();
    globalThis.window.location.search = '';
    const staffPayload = JSON.stringify({ id: 'staff-9', venue_id: '42', role: 'manager' });
    globalThis.localStorage.setItem('commander_staff', staffPayload);
    const staffReq = resolveThemeHydrationRequest();
    expect(staffReq).toMatchObject({
      credKind: 'staff',
      identity: 'staff:42:staff-9',
      url: '/api/commander/settings',
    });
    expect(staffReq.headers['x-staff-session']).toBe(staffPayload);

    // Unauthenticated public visitor triggers zero hydration requests
    globalThis.localStorage.clear();
    expect(resolveThemeHydrationRequest()).toBeNull();
  });

  it('readTvWaitlistSettings exposes normalized theme_config and venue_profile.timezone without leaking staff settings', async () => {
    const mockDb = {
      from: (table) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              if (table === 'commander_venue_settings') {
                return {
                  data: {
                    show_player_names_on_display: false,
                    auto_refresh_interval: 15,
                    desk_customization: {
                      tickerMessage: 'Welcome',
                      tax_payer: { tin: '99-9999999' },
                      staff_theme_prefs: { 'staff-1': 'light' },
                      tc_config: {
                        device_credential_version: 5,
                        floor_role_permissions: { dealer: { void: true } },
                        theme_config: {
                          default_theme: 'light',
                          display_theme: 'light',
                          kiosk_theme: 'dark',
                          night_dim: true,
                          auto_schedule: { enabled: true, light_start: '08:00', dark_start: '20:00' },
                          secret_junk: 'must-not-leak',
                        },
                      },
                    },
                  },
                  error: null,
                };
              }
              return {
                data: {
                  id: 42,
                  name: 'Test Poker Room',
                  logo_url: 'https://example.com/logo.png',
                  timezone: 'America/New_York',
                  is_active: true,
                  is_suppressed: false,
                  canonical_venue_id: null,
                },
                error: null,
              };
            },
          }),
        }),
      }),
    };

    const result = await readTvWaitlistSettings(mockDb, 42);
    expect(result.settings.venue_profile.timezone).toBe('America/New_York');
    expect(result.settings.theme_config).toEqual({
      default_theme: 'light',
      kiosk_theme: 'dark',
      display_theme: 'light',
      night_dim: true,
      auto_schedule: { enabled: true, light_start: '08:00', dark_start: '20:00' },
    });
    const serialized = JSON.stringify(result.settings);
    for (const secret of ['99-9999999', 'staff_theme_prefs', 'device_credential_version', 'floor_role_permissions', 'must-not-leak']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('classifies and syncs /commander/pass/* and /commander/prefill as public and /tv & /commander/tv as tv', () => {
    expect(classifyAppThemeRoute('/commander/pass/tok-1')).toBe('public');
    expect(classifyAppThemeRoute('/commander/pass/[token]')).toBe('public');
    expect(classifyAppThemeRoute('/commander/prefill')).toBe('public');
    expect(classifyAppThemeRoute('/tv')).toBe('tv');
    expect(classifyAppThemeRoute('/commander/tv')).toBe('tv');

    globalThis.localStorage.setItem('commander_venue_theme', JSON.stringify({ default_theme: 'light', display_theme: 'dark' }));

    expect(syncAppDocumentTheme({ pathname: '/commander/pass/tok-1' })).toBe('light');
    expect(globalThis.document.documentElement.dataset.sdTheme).toBe('light');

    expect(syncAppDocumentTheme({ pathname: '/commander/prefill' })).toBe('light');
    expect(globalThis.document.documentElement.dataset.sdTheme).toBe('light');

    expect(syncAppDocumentTheme({ pathname: '/tv' })).toBe('dark');
    expect(globalThis.document.documentElement.dataset.sdTheme).toBe('dark');

    expect(syncAppDocumentTheme({ pathname: '/commander/tv' })).toBe('dark');
    expect(globalThis.document.documentElement.dataset.sdTheme).toBe('dark');
  });
});

describe('5. P1-5: /commander/displays/live-clock wrapped in TvDisplayShell', () => {
  it('mounts TvDisplayShell, useTvScreen, DisplayPreviewBackButton, and removes standalone duplicate overlay mounts', () => {
    const src = read('pages/commander/displays/live-clock.js');
    expect(src).toContain("import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell'");
    expect(src).toContain('<TvDisplayShell');
    expect(src).toContain('</TvDisplayShell>');
    expect(src).toContain('useTvScreen');
    expect(src).toContain('markGood()');
    expect(src).toContain('DisplayPreviewBackButton');
    expect(src).toContain('readJson(');
    expect(src).not.toContain('<TvOrientationFrame');
    expect(src).not.toContain('<TvDimOverlay');
    expect(src).not.toContain('<TvTakeoverOverlay');
    expect(src).not.toContain('<TvEmergencyOverlay');
  });
});

describe('6. P1-6: Light Mode dark-surface contrast fixes', () => {
  it('removes uncovered dark hex opacity leaks and isolates dark poker felt surfaces cleanly', () => {
    expect(read('pages/commander/members.js')).not.toContain('bg-[#0D2136]/70');
    expect(read('pages/commander/reports/staff-activity.js')).not.toContain('bg-[#132240]/60');

    const tcBoard = read('src/components/commander/waitlist/TableChangeBoardPanel.jsx');
    expect(tcBoard).not.toContain('#071422');
    expect(tcBoard).toContain('var(--sd-surface-base, #040D18)');
    expect(tcBoard).not.toContain('color="#F2F7FF"');

    const tableTablets = read('pages/commander/table-tablets.js');
    expect(tableTablets).toContain('data-dark-surface="true"');

    const fleetPanels = read('src/components/commander/tablets/TabletFleetPanels.jsx');
    expect(fleetPanels).toMatch(/<div data-dark-surface="true"[^>]*background:\s*'#1a1f22'/);
  });
});

describe('7. P2-1, P2-3 & Bundle Cuts: QR double-submit/abort locks, safe readJson, qrSymbol, lazy escposPrinter', () => {
  it('WaitlistQrActionBar and TdQrActionBar enforce inFlightRef double-submit locks and scan AbortController cleanup', () => {
    for (const rel of [
      'src/components/commander/waitlist/WaitlistQrActionBar.jsx',
      'src/components/commander/td/TdQrActionBar.jsx',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must use inFlightRef`).toContain('inFlightRef');
      expect(src, `${rel} must use scanCtrlRef AbortController`).toContain('scanCtrlRef');
      expect(src, `${rel} must abort on cleanup`).toContain('scanCtrlRef.current?.abort()');
      expect(src, `${rel} must ignore AbortError`).toContain("err?.name === 'AbortError'");
    }
  });

  it('KioskAccountPanel and VenueRewards use readJson instead of raw .json()', () => {
    for (const rel of [
      'src/components/commander/kiosk/KioskAccountPanel.jsx',
      'src/components/commander/members/VenueRewards.jsx',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must import readJson`).toContain('readJson');
      expect(src, `${rel} must call readJson(...)`).toMatch(/readJson\((?:res|response)\)/);
      expect(src, `${rel} must not call raw .json()`).not.toMatch(/\b(?:res|response)\.json\(\)/);
    }
  });

  it('FleetPairingQrSheetModal, TabletFleetPanels, and ScannerHardwarePanel swap static qrcode for qrSymbol, and AddMemberModal lazy-loads escposPrinter', () => {
    for (const rel of [
      'src/components/commander/tablets/FleetPairingQrSheetModal.jsx',
      'src/components/commander/tablets/TabletFleetPanels.jsx',
      'src/components/commander/settings/ScannerHardwarePanel.jsx',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must not import qrcode`).not.toMatch(/from\s+['"]qrcode['"]/);
      expect(src, `${rel} must import from qrSymbol`).toContain("from '../../../lib/commander/qrSymbol'");
    }

    const addMember = read('src/components/commander/members/AddMemberModal.jsx');
    expect(addMember).not.toMatch(/^import\s+[\s\S]*?from\s+['"][^'"]*escposPrinter['"]/m);
    expect(addMember).toMatch(/import\(['"]\.\.\/\.\.\/\.\.\/lib\/commander\/escposPrinter['"]\)/);
  });
});
