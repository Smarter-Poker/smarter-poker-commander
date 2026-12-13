/**
 * Club Commander Light Mode + Dark Mode System — Unit & Wiring Contract Tests (2026-12-13)
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import {
  THEME_STORAGE_KEY,
  THEME_COOKIE_NAME,
  VENUE_THEME_CACHE_KEY,
  TV_THEME_OVERRIDE_KEY,
  NIGHT_DIM_STORAGE_KEY,
  THEME_CHANGE_EVENT,
  THEME_META_COLORS,
  normalizeThemeMode,
  normalizeThemeChoice,
  normalizeTimeZone,
  normalizeVenueThemeConfig,
  isWithinLightSchedule,
  describeAutoScheduleStatus,
  classifyThemeRoute,
  resolveEffectiveTheme,
  buildThemeBootScript,
} from '../../vendor/commander-shared/src/lib/commander/themeMode.js';
import {
  validateThemeConfig,
  validateMyThemePreference,
  themePrefSelfOnlyUpdate,
  settingsForRole,
} from '../../pages/api/settings.js';
import { buildDisplayEmbedUrl, buildDisplayEmbedSnippet } from '../../src/lib/commander/displayPrefs.js';
import { buildInitialVenueThemeConfig, registrationFieldError } from '../../pages/api/create-subscription.js';
import { onboardingFieldError } from '../../pages/api/onboarding/request.js';
import { classifyAppThemeRoute } from '../../src/components/commander/shared/ThemeSyncBridge.jsx';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('Club Commander Light/Dark theme engine', () => {
  it('defaults safely to dark mode and normalizes invalid inputs', () => {
    expect(normalizeThemeMode(undefined)).toBe('dark');
    expect(normalizeThemeMode('LIGHT')).toBe('light');
    expect(normalizeThemeMode('auto')).toBe('auto');
    expect(normalizeThemeMode('sepia')).toBe('dark');
    expect(normalizeThemeChoice('light')).toBe('light');
    expect(normalizeThemeChoice('anything')).toBe('dark');
    expect(THEME_STORAGE_KEY).toBe('smarter-poker-theme');
    expect(THEME_COOKIE_NAME).toBe('sp_theme');
    expect(THEME_META_COLORS).toEqual({ dark: '#040D18', light: '#E6EDF5' });
  });

  it('enforces route precedence: URL override > TV dark default > kiosk venue override > public OS > user mode > venue schedule > venue default', () => {
    const lightVenue = normalizeVenueThemeConfig({ default_theme: 'light', kiosk_theme: 'light', display_theme: 'dark' });

    // TV displays stay dark by default even when room is light and staff device is light
    expect(resolveEffectiveTheme({ mode: 'light', venueConfig: lightVenue, routeKind: 'tv' })).toBe('dark');
    // URL override always wins for per-display previews
    expect(resolveEffectiveTheme({ mode: 'dark', venueConfig: lightVenue, routeKind: 'tv', urlThemeOverride: 'light' })).toBe('light');
    // Kiosk honors explicit venue kiosk_theme
    expect(resolveEffectiveTheme({ mode: 'dark', venueConfig: lightVenue, routeKind: 'kiosk' })).toBe('light');
    // Public player routes respect OS light mode when user hasn't picked
    expect(resolveEffectiveTheme({ mode: null, osPrefersLight: true, routeKind: 'public' })).toBe('light');
    // Staff device explicit pick overrides venue default
    expect(resolveEffectiveTheme({ mode: 'dark', venueConfig: lightVenue, routeKind: 'staff' })).toBe('dark');
    expect(resolveEffectiveTheme({ mode: null, venueConfig: lightVenue, routeKind: 'staff' })).toBe('light');
  });

  it('evaluates venue day/night auto-schedule accurately in venue timezone', () => {
    const sched = { enabled: true, light_start: '07:00', dark_start: '18:00' };
    // 14:00 UTC == 09:00 America/Chicago (CDT) / 08:00 (CST) -> Light
    expect(isWithinLightSchedule(sched, new Date('2026-06-15T14:00:00Z'), 'America/Chicago')).toBe(true);
    // 03:00 UTC == 22:00 America/Chicago -> Dark
    expect(isWithinLightSchedule(sched, new Date('2026-06-15T03:00:00Z'), 'America/Chicago')).toBe(false);
  });

  it('classifies staff, kiosk, public, and tv routes cleanly', () => {
    expect(classifyThemeRoute('/commander/dashboard')).toBe('staff');
    expect(classifyThemeRoute('/commander/kiosk')).toBe('kiosk');
    expect(classifyThemeRoute('/commander/lobby')).toBe('public');
    expect(classifyThemeRoute('/commander/check-in/ABC')).toBe('public');
    expect(classifyThemeRoute('/commander/waitlist/status/123')).toBe('public');
    expect(classifyThemeRoute('/commander/displays/waitlist')).toBe('tv');
    expect(classifyThemeRoute('/commander/tournaments/[id]/clock-display')).toBe('tv');
  });
});

describe('API validation & persistence contracts for Light Mode', () => {
  it('validates settings theme_config payloads strictly', () => {
    expect(validateThemeConfig({
      default_theme: 'light',
      kiosk_theme: 'follow',
      display_theme: 'dark',
      auto_schedule: { enabled: true, light_start: '07:30', dark_start: '19:00' },
    })).toBeNull();
    expect(validateThemeConfig('light')).toBeTruthy();
    expect(validateThemeConfig({ default_theme: 'neon' })).toBeTruthy();
    expect(validateThemeConfig({ kiosk_theme: 'auto' })).toBeTruthy();
    expect(validateThemeConfig({ display_theme: 'blue' })).toBeTruthy();
    expect(validateThemeConfig({ auto_schedule: { enabled: 'yes' } })).toBeTruthy();
    expect(validateThemeConfig({ auto_schedule: { light_start: '25:99' } })).toBeTruthy();
    // Non-string types must reject cleanly instead of coercing
    expect(validateThemeConfig({ default_theme: ['light'] })).toBeTruthy();
    expect(validateThemeConfig({ kiosk_theme: 123 })).toBeTruthy();
    expect(validateThemeConfig({ display_theme: {} })).toBeTruthy();
    expect(validateThemeConfig({ auto_schedule: { light_start: 700 } })).toBeTruthy();
    expect(validateThemeConfig({ auto_schedule: { dark_start: ['18:00'] } })).toBeTruthy();
  });

  it('builds valid initial venue theme_config on registration and enforces atomic CMD-RPC persistence', () => {
    expect(buildInitialVenueThemeConfig('light')).toEqual({
      default_theme: 'light',
      kiosk_theme: 'follow',
      display_theme: 'dark',
      auto_schedule: { enabled: false, light_start: '07:00', dark_start: '18:00' },
    });
    expect(buildInitialVenueThemeConfig(undefined).default_theme).toBe('dark');
    expect(registrationFieldError({ clubInfo: { defaultTheme: 'light' } })).toBeNull();
    expect(registrationFieldError({ clubInfo: { defaultTheme: ['light'] } })).toBeTruthy();
    expect(registrationFieldError({ clubInfo: { defaultTheme: 'x'.repeat(24) } })).toBeTruthy();

    // Regression guard: Step 5.6 must write via atomic setDeskKey (fn_commander_desk_patch),
    // never raw commander_venue_settings upsert, and skip already-owned venues.
    const createSub = read('pages/api/create-subscription.js');
    expect(createSub).toContain("from '../../src/lib/commander/deskCustomizationWrite'");
    expect(createSub).toContain("path: ['tc_config', 'theme_config']");
    expect(createSub).toContain('isExistingOwnedVenue');
    expect(createSub).not.toContain(".from('commander_venue_settings')");
  });

  it('accepts preferredTheme in onboarding lead validation', () => {
    expect(onboardingFieldError({ venueName: 'Club JAQK', preferredTheme: 'light' })).toBeNull();
    expect(onboardingFieldError({ venueName: 'Club JAQK', preferredTheme: 'x'.repeat(30) })).toBeTruthy();
  });
});

describe('Wiring, zero-FOUC boot, print isolation, and dual-drawer parity', () => {
  it('loads the CSP-safe synchronous pre-paint boot script via external <script src> in pages/_document.js', () => {
    const doc = read('pages/_document.js');
    expect(doc).toContain('/scripts/theme-boot.js');
    expect(doc).not.toContain('dangerouslySetInnerHTML');
    const staticBoot = read('public/scripts/theme-boot.js').trim();
    expect(staticBoot).toContain('p==="/commander/verify-receipt"');
    expect(staticBoot.replace('||p==="/commander/verify-receipt"', '')).toBe(buildThemeBootScript());
    expect(staticBoot).toContain('dataset.sdTheme');
    expect(classifyAppThemeRoute('/commander/verify-receipt')).toBe('public');
    expect(classifyAppThemeRoute('/commander/dashboard')).toBe('staff');
    expect(classifyAppThemeRoute('/commander/displays/waitlist')).toBe('tv');
  });

  it('preserves danger aria-pressed crimson styling in dark & light CSS without raising specificity above card variant', () => {
    const satinCss = read('styles/commander-satin-primitives.css');
    expect(satinCss).toContain('.cmd-satin-btn[data-variant][aria-pressed="true"]:where(:not([data-variant="danger"]))');
    expect(satinCss).not.toContain('.cmd-satin-btn[data-variant]:not([data-variant="danger"])[aria-pressed="true"]');

    const lightCss = read('styles/commander-light-mode.css');
    expect(lightCss).toContain('[data-variant="danger"], [data-tone="danger"]');
    expect(lightCss).toContain('.bg-\\[\\#2A0A0A\\]');
    expect(lightCss).toContain('.text-\\[\\#FCA5A5\\]');
    expect(lightCss).toContain('[style*="color:#FCA5A5" i]');
    expect(lightCss).toContain('[style*="color: rgb(252, 165, 165)"]');
    expect(lightCss).toContain('color: var(--sd-danger-ink) !important;');
  });

  it('imports commander-light-mode.css before commander-print.css and keeps all light overrides inside @media screen', () => {
    const app = read('pages/_app.js');
    const lightIdx = app.indexOf("import '../styles/commander-light-mode.css';");
    const printIdx = app.indexOf("import '../styles/commander-print.css';");
    expect(lightIdx).toBeGreaterThan(-1);
    expect(printIdx).toBeGreaterThan(lightIdx);

    const lightCss = read('styles/commander-light-mode.css');
    expect(lightCss).not.toContain('@layer');
    expect(lightCss).toContain('@media screen');
    expect(lightCss).toContain('html[data-sd-theme="light"]');
    expect(existsSync(join(ROOT, 'styles/materials/satin-weave-light.webp'))).toBe(true);
  });

  it('mounts ThemeModeToggle in BOTH hamburger menus, Settings, Sign-Up, Command Palette, and Public Pill', () => {
    expect(read('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx')).toContain('ThemeModeToggle');
    expect(read('src/components/commander/shared/StandaloneGlobalHeader.jsx')).toContain('ThemeModeToggle');
    expect(read('pages/commander/settings.js')).toContain('AppearanceThemePanel');
    expect(read('src/components/commander/settings/AppearanceThemePanel.jsx')).toContain('ThemeModeToggle');
    expect(read('pages/commander/settings.js')).toContain('theme_config');
    expect(read('pages/commander/register.js')).toContain('data-register-theme-card="light"');
    expect(read('src/components/commander/shared/CommanderPowerHost.jsx')).toContain('Switch To Light Mode');
    expect(read('src/components/commander/shared/CommanderPowerHost.jsx')).toContain(THEME_CHANGE_EVENT);
    expect(read('pages/_app.js')).toContain('ThemeSyncBridge');
    expect(read('src/components/commander/shared/ThemeSyncBridge.jsx')).toContain('PublicThemeToggle');
  });

  it('hardens static public/scripts/theme-boot.js parity for cookie precedence and timezone-aware auto_schedule', () => {
    const staticBoot = read('public/scripts/theme-boot.js').trim();
    expect(normalizeTimeZone('America/Chicago')).toBe('America/Chicago');
    expect(normalizeTimeZone('Invalid/Zone')).toBeNull();

    const runStaticBoot = ({ pathname, cookie = '', lsTheme = null, venue = null, osPrefersLight = false, nowIso = '2026-06-15T17:00:00Z' }) => {
      const store = new Map();
      if (lsTheme !== null) store.set(THEME_STORAGE_KEY, lsTheme);
      if (venue !== null) store.set(VENUE_THEME_CACHE_KEY, JSON.stringify(venue));
      const root = { dataset: {}, style: {} };
      const meta = { content: '#040D18', setAttribute(k, v) { if (k === 'content') this.content = v; } };
      const FixedDate = class extends Date {
        constructor(...args) { super(...(args.length ? args : [nowIso])); }
      };
      vm.runInNewContext(staticBoot, {
        Date: FixedDate,
        Intl,
        URLSearchParams,
        location: { pathname, search: '' },
        document: { cookie, documentElement: root, querySelector: () => meta },
        localStorage: {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => { store.set(k, String(v)); },
        },
        window: { matchMedia: () => ({ matches: osPrefersLight }) },
      });
      return { sdTheme: root.dataset.sdTheme, lsAfter: store.get(THEME_STORAGE_KEY) };
    };

    // Regression guard: cross-subdomain sp_theme cookie must beat stale origin-local localStorage
    const cookieWin = runStaticBoot({ pathname: '/commander/dashboard', cookie: `${THEME_COOKIE_NAME}=dark`, lsTheme: 'light' });
    expect(cookieWin.sdTheme).toBe('dark');
    expect(cookieWin.lsAfter).toBe('dark');

    // Regression guard: auto_schedule in explicit venue time_zone applies pre-paint with zero FOUC
    const schedVenue = {
      default_theme: 'dark',
      kiosk_theme: 'follow',
      display_theme: 'dark',
      auto_schedule: { enabled: true, light_start: '07:00', dark_start: '18:00' },
      time_zone: 'America/Chicago',
    };
    expect(runStaticBoot({ pathname: '/commander/dashboard', lsTheme: 'auto', venue: schedVenue, osPrefersLight: false, nowIso: '2026-06-15T17:00:00Z' }).sdTheme).toBe('light');
    expect(runStaticBoot({ pathname: '/commander/dashboard', lsTheme: 'auto', venue: schedVenue, osPrefersLight: true, nowIso: '2026-06-16T02:00:00Z' }).sdTheme).toBe('dark');
  });

  it('hardens venue hydration, kiosk dark-artwork isolation, and InlineStyle/Tailwind Light Mode coverage', () => {
    const bridge = read('src/components/commander/shared/ThemeSyncBridge.jsx');
    expect(bridge).toContain('/api/commander/settings');
    expect(bridge).toContain('writeCachedVenueTheme');
    expect(bridge).toContain("routeKind === 'public'");
    expect(bridge).not.toContain("routeKind === 'kiosk'");

    const branding = read('src/lib/commander/useClubBranding.js');
    expect(branding).toContain('writeCachedVenueTheme');

    const settingsPage = read('pages/commander/settings.js');
    expect(settingsPage).toContain('cacheVenueThemeAsync(nextSettings.theme_config, nextProfile.timezone)');
    expect(settingsPage).toContain('cacheVenueThemeAsync(settings.theme_config, venueProfile.timezone)');

    const lightCss = read('styles/commander-light-mode.css');
    expect(lightCss).toContain('[data-player-kiosk]');
    expect(lightCss).toContain('.dr-page');
    expect(lightCss).toContain('.mp-editor');
    expect(lightCss).toContain('.cmd-upgrade__body');
    expect(lightCss).toContain('.text-\\[\\#DCE8F5\\]');
    expect(lightCss).toContain('.text-\\[\\#FCA5A5\\]');
    expect(lightCss).toContain('.bg-\\[\\#2A0A0A\\]');
    expect(lightCss).toContain('.commander-public-screen .bg-black');
    expect(lightCss).toContain('[style*="--sd-cobalt"]');
  });

  it('validates Wave 2 API contracts: night_dim, per-staff my_theme_preference, role scoping, and light embeds', () => {
    expect(validateThemeConfig({ default_theme: 'dark', night_dim: true })).toBeNull();
    expect(validateThemeConfig({ default_theme: 'dark', night_dim: 'yes' })).toBeTruthy();

    expect(validateMyThemePreference('light')).toBeNull();
    expect(validateMyThemePreference('dark')).toBeNull();
    expect(validateMyThemePreference('auto')).toBeNull();
    expect(validateMyThemePreference(null)).toBeNull();
    expect(validateMyThemePreference('sepia')).toBeTruthy();
    expect(validateMyThemePreference(['light'])).toBeTruthy();

    expect(themePrefSelfOnlyUpdate({ my_theme_preference: 'light' })).toEqual({ preference: 'light' });
    expect(themePrefSelfOnlyUpdate({ my_theme_preference: 'light', room_open: true })).toBeNull();

    const scopedStaff = settingsForRole(
      {
        theme_config: { default_theme: 'dark' },
        staff_theme_prefs: { 'staff-1': 'light', 'staff-2': 'dark' },
        desk_customization: { staff_theme_prefs: { 'staff-1': 'light' }, gameTypes: ['NLH'] },
      },
      { id: 'staff-1', role: 'floor' }
    );
    expect(scopedStaff.my_theme_preference).toBe('light');
    expect(scopedStaff.staff_theme_prefs).toBeUndefined();
    expect(scopedStaff.desk_customization.staff_theme_prefs).toBeUndefined();

    const scopedTv = settingsForRole(
      {
        theme_config: { default_theme: 'dark' },
        staff_theme_prefs: { 'staff-1': 'light' },
      },
      { id: 'staff-1', role: 'display', isTvDevice: true }
    );
    expect(scopedTv.my_theme_preference).toBeUndefined();

    expect(buildDisplayEmbedUrl('https://commander.smarter.poker', 42, { theme: 'light' }))
      .toBe('https://commander.smarter.poker/commander/displays/embed?venue=42&theme=light');
    expect(buildDisplayEmbedSnippet('https://commander.smarter.poker', 42, { theme: 'light' }))
      .toContain('background:#F3F6FB');

    const schedStatus = describeAutoScheduleStatus(
      { auto_schedule: { enabled: true, light_start: '07:00', dark_start: '18:00' } },
      new Date('2026-06-15T17:00:00Z'),
      'America/Chicago'
    );
    expect(schedStatus.effectiveNow).toBe('light');
    expect(schedStatus.nextSwitchTheme).toBe('dark');
  });

  it('enforces Wave 2 wiring, static hex-drift prevention on migrated surfaces, and print/recovery parity', () => {
    const bridge = read('src/components/commander/shared/ThemeSyncBridge.jsx');
    expect(bridge).toContain("new BroadcastChannel(SYNC_CHANNEL)");
    expect(bridge).toContain('commander-tv-config');
    expect(bridge).toContain('visibilitychange');
    expect(bridge).toContain('smarter-poker:set-theme');
    expect(bridge).toContain('__SP_THEME_DIAGNOSTICS__');
    expect(bridge).toContain('my_theme_preference');

    const branding = read('src/lib/commander/useClubBranding.js');
    expect(branding).toContain("new BroadcastChannel('commander-sync')");

    const dispConfigApi = read('pages/api/displays/[deviceId]/config.js');
    expect(dispConfigApi).toContain('body.theme_override');

    const dispUi = read('pages/commander/displays/index.js');
    expect(dispUi).toContain('data-tv-theme-override');
    expect(dispUi).toContain('theme_override');

    const panel = read('src/components/commander/settings/AppearanceThemePanel.jsx');
    expect(panel).toContain('data-theme-schedule-preview');
    expect(panel).toContain('data-settings-high-contrast');
    expect(panel).toContain('data-settings-night-dim');

    const dash = read('pages/commander/dashboard.js');
    expect(dash).toContain('Switch To Light Mode');
    expect(dash).toContain('Use Room Default Theme');

    const docs = read('pages/commander/docs/troubleshooting.js');
    expect(docs).toContain('?theme=reset');
    expect(docs).toContain('Appearance, Light Mode & Wall TVs');

    const sysDiag = read('src/components/commander/system/SystemDiagnosticsPanels.jsx');
    expect(sysDiag).toContain('data-theme-diagnostics');

    const printCss = read('styles/commander-print.css');
    expect(printCss).toContain('[data-public-theme-toggle]');
    expect(printCss).toContain('[data-theme-toggle-wrap]');

    // Branded 404 & 500 recovery pages exist and use theme-safe Satin surfaces
    expect(existsSync(join(ROOT, 'pages/404.js'))).toBe(true);
    expect(existsSync(join(ROOT, 'pages/500.js'))).toBe(true);

    // Static hex-drift guards on migrated files: prevent re-introduction of broken dark-only literals
    const layout = read('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx');
    expect(layout).not.toMatch(/\.cmd-pin-gate-btn\s*\{[^}]*color:\s*#000\b/);
    expect(layout).toContain('data-offline-banner');

    const pill = read('vendor/commander-shared/src/components/commander/shared/ConnectionPill.jsx');
    expect(pill).toContain('cmd-connection-pill');
    expect(pill).toContain('var(--sd-text');

    const chart = read('src/components/commander/tournaments/ChipPlaybackChart.jsx');
    expect(chart).toContain('var(--sd-chart-grid');
    expect(chart).not.toContain('stroke="#2A4560"');

    const floorJump = read('src/components/commander/floor/FloorQuickJumpBar.jsx');
    expect(floorJump).not.toContain("style={{ background: '#0A1829' }}");
    expect(floorJump).toContain("action: 'toggle_theme'");

    const desk = read('pages/commander/waitlist/desk.js');
    expect(desk).not.toContain('outline:2px solid #f2f7ff');
    expect(desk).toContain('var(--sd-focus-ring');

    const dr = read('pages/commander/dealer-rotation.js');
    expect(dr).toContain('background: var(--sd-surface-base');
    expect(dr).not.toContain('.dr-page { min-height: 100vh; background: #040D18;');

    // Static boot script covers per-TV override and night_dim pre-paint
    const staticBoot = read('public/scripts/theme-boot.js').trim();
    expect(staticBoot).toContain(TV_THEME_OVERRIDE_KEY);
    expect(staticBoot).toContain(NIGHT_DIM_STORAGE_KEY);
    expect(staticBoot).toContain('reset');
  });
});
