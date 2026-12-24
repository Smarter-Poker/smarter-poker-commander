/**
 * CLUB COMMANDER FLASH, GATE & TIER-SYNC REGRESSION LAWS (2026-12-12)
 *
 * Permanently guards all 9 audited flash, premature-gate/lock, and stale-cache
 * fixes across Commander:
 *   1. Dashboard reads cached tier synchronously before setStaff + tierKnown guard
 *   2. Hamburger menu respects tierKnown + PlanBillingPanel syncs subscription cache
 *   3. Settings holds spinner until settingsLoaded || loadError (no default ON flash)
 *   4. Quick-PIN login & my-commander-accounts prime security_gate_enabled
 *   5. Logged-out visitors redirect to /commander/login; public docs/setup open cleanly
 *   6. ApprovedWorldHubHeader reads cached VIP pre-paint via useIsomorphicLayoutEffect
 *   7. Lobby, Kiosk, Table Display & Tournament Calendar suppress premature empty/wrong UI
 *   8. Daily Presets & Shift Handoff hydrate tier pre-paint and watch subscription updates
 *   9. High-Contrast boots pre-paint via CSP-compliant external public/commander-boot.js
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  resolveRouteGate,
  isPublicDocOrSetupRoute,
  SUBSCRIPTION_UPDATED_EVENT,
} from '../../src/lib/commander/routeGate';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
// 2026-12-20: src/lib/commander/rateLimit.js counts on this limiter now (it ran the
// vendored one through a re-export shim), so the mock keeps the real counter.
vi.mock('../../src/lib/apiRateLimit', async (orig) => ({ rateLimit: (await orig()).rateLimit, applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));

const { default: myAccounts } = await import(routePath('pages/api/my-commander-accounts.js'));

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('1 & 2. Dashboard, CommanderLayout sidebar & PlanBillingPanel tier lock guards', () => {
  it('dashboard reads subscription tier synchronously before setStaff and guards locks with tierKnown', () => {
    const src = read('pages/commander/dashboard.js');
    expect(src).toMatch(/const \[tierKnown, setTierKnown\] = useState\(false\)/);
    expect(src).toMatch(/syncSubscriptionTier\(data\.venue_id\);\s*setStaff\(data\);/);
    expect(src).toMatch(/const allowed = !tierKnown \|\| canAccessRoute\(currentTier, baseHref\);/);
    expect(src).toMatch(/const featureIsLocked = feature => tierKnown && !canAccessRoute\(currentTier, stripQuery\(feature\.href\)\);/);
    expect(src).toContain('SUBSCRIPTION_UPDATED_EVENT');
  });

  it('CommanderLayout guards sidebar locks & tier badge with tierKnown and watches subscription updates', () => {
    const src = read('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx');
    expect(src).toMatch(/const allowed = !tierKnown \|\| canAccessRoute\(currentTier, item\.href\);/);
    expect(src).toMatch(/const isLocked = tierKnown && !canAccessRoute\(currentTier, item\.href\);/);
    expect(src).toMatch(/\{tierKnown && \(\s*<div className="cmd-menu-tier-badge">/);
    expect(src).toMatch(/e\.key === 'commander_subscription'/);
    expect(src).toMatch(/addEventListener\(SUBSCRIPTION_UPDATED_EVENT, syncTier\)/);
  });

  it('PlanBillingPanel syncs commander_subscription in localStorage and announces updates', () => {
    const src = read('src/components/commander/settings/PlanBillingPanel.jsx');
    expect(src).toContain('SUBSCRIPTION_UPDATED_EVENT');
    expect(src).toMatch(/localStorage\.setItem\(\s*'commander_subscription'/);
    expect(src).toMatch(/window\.dispatchEvent\(new Event\(SUBSCRIPTION_UPDATED_EVENT\)\)/);
  });
});

describe('3. Settings never flashes fake DEFAULT_SETTINGS before settingsLoaded', () => {
  it('holds the loading spinner until settingsLoaded or loadError and renders LoadError without fake defaults', () => {
    const src = read('pages/commander/settings.js');
    expect(src).toMatch(/if \(!staff \|\| loading \|\| \(!settingsLoaded && !loadError\)\)/);
    expect(src).toMatch(/if \(loadError && !settingsLoaded\)/);
  });
});

describe('4. Quick-PIN login & my-commander-accounts prime security_gate_enabled', () => {
  beforeEach(() => {
    resetCmdh({
      commander_subscriptions: [
        {
          id: 'sub-12',
          owner_id: 'owner-u1',
          venue_id: 12,
          tier: 'club',
          status: 'active',
          venue: { id: 12, name: 'Room Twelve', state: 'TX' },
        },
      ],
      commander_staff: [
        {
          id: 'staff-m1',
          venue_id: 12,
          role: 'manager',
          is_active: true,
          user_id: 'mgr-u2',
          linked_user_id: null,
          display_name: 'Manager Two',
          permissions: {},
        },
      ],
      commander_venue_settings: [{ venue_id: 12, security_gate_enabled: false }],
      poker_venues: [{ id: 12, name: 'Room Twelve', commander_enabled: true }],
    }, {
      'tok-owner': { id: 'owner-u1', email: 'owner@room12.test', user_metadata: {} },
      'tok-mgr': { id: 'mgr-u2', email: 'mgr@room12.test', user_metadata: {} },
    });
  });

  it('POST /api/my-commander-accounts returns security_gate_enabled for owner and staff switches', async () => {
    const ownerRes = await call(myAccounts, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-owner', 'x-forwarded-for': '198.51.100.41' },
      body: { venue_id: 12 },
    });
    expect(ownerRes.statusCode).toBe(200);
    expect(ownerRes.body.security_gate_enabled).toBe(false);

    const mgrRes = await call(myAccounts, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-mgr', 'x-forwarded-for': '198.51.100.42' },
      body: { venue_id: 12 },
    });
    expect(mgrRes.statusCode).toBe(200);
    expect(mgrRes.body.security_gate_enabled).toBe(false);
  });

  it('verify-pin queries commander_venue_settings and LoginAuthModals forwards security_gate_enabled', () => {
    const verifyPin = read('pages/api/staff/verify-pin.js');
    expect(verifyPin).toContain("from('commander_venue_settings')");
    expect(verifyPin).toContain("select('security_gate_enabled')");
    expect(verifyPin).toContain('security_gate_enabled: securityGateEnabled');

    const modals = read('src/components/commander/auth/LoginAuthModals.jsx');
    expect(modals).toContain('security_gate_enabled: payload.security_gate_enabled');
  });
});

describe('5. Logged-out visitors redirect cleanly and public docs/setup routes stay reachable', () => {
  it('allows unauthenticated access to downloads, install, and docs while keeping staff routes blocked', () => {
    for (const p of ['/commander/downloads', '/commander/install', '/commander/docs', '/commander/docs/staff-guide']) {
      expect(isPublicDocOrSetupRoute(p), p).toBe(true);
      expect(resolveRouteGate({ path: p, staff: null, securityGateSetting: null, unlocked: false, liveOverride: null }))
        .toEqual({ status: 'allowed', needsSettingsSync: false, reason: 'public_doc_setup' });
    }
    expect(isPublicDocOrSetupRoute('/commander/tables')).toBe(false);
    expect(isPublicDocOrSetupRoute('/commander/settings')).toBe(false);
    expect(SUBSCRIPTION_UPDATED_EVENT).toBe('commander:subscription-updated');
  });

  it('CommanderLayout redirects logged-out staff routes to /commander/login instead of dead-end PIN overlay', () => {
    const src = read('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx');
    expect(src).toMatch(/if \(isPublicDocOrSetupRoute\(path\)\)/);
    expect(src).toMatch(/sessionStorage\.setItem\('commander_return_url', router\.asPath\)/);
    expect(src).toMatch(/router\.replace\('\/commander\/login'\)/);
  });
});

describe('6, 7, 8 & 9. Pre-paint hydration, display loading guards, tier sync, and High-Contrast boot', () => {
  it('ApprovedWorldHubHeader hydrates cached VIP state via useIsomorphicLayoutEffect', () => {
    const src = read('src/components/commander/shared/ApprovedWorldHubHeader.jsx');
    expect(src).toMatch(/useIsomorphicLayoutEffect\(\(\) => \{\s*if \(publicScreen\) return;[\s\S]{0,160}sp-profile-vip/);
  });

  it('lobby, kiosk, displays/tables, and tournament-maintenance guard initial empty/unpaired renders', () => {
    const lobby = read('pages/commander/lobby.js');
    expect(lobby).toMatch(/\{loading\s*\?\s*t\(lang, 'loadingLiveGames'/);
    expect(lobby).toMatch(/\{loading \? \(\s*<p[^>]*>\{t\(lang, 'loading'/);

    const kiosk = read('pages/commander/kiosk.js');
    expect(kiosk).toMatch(/const \[sessionChecked, setSessionChecked\] = useState\(false\)/);
    expect(kiosk).toMatch(/useIsomorphicLayoutEffect\([\s\S]{0,600}setSessionChecked\(true\)/);
    expect(kiosk).toMatch(/if \(!sessionChecked\) return \(/);

    const tables = read('pages/commander/displays/tables.js');
    expect(tables).toMatch(/useIsomorphicLayoutEffect\([\s\S]{0,900}display_locked_table/);
    expect(tables).toMatch(/\{loading \? '--' : allTables\.length\}/);

    const maint = read('pages/commander/tournament-maintenance.js');
    expect(maint).toMatch(/loading && monthTournaments\.length === 0 \? null/);
    expect(maint).toMatch(/\) : loading \? null : \(/);
  });

  it('room-presets and shift-handoff hydrate tier pre-paint and watch subscription updates', () => {
    const presets = read('pages/commander/room-presets.js');
    expect(presets).toContain('useIsomorphicLayoutEffect');
    expect(presets).toMatch(/const canHardStop = tierKnown && hasFeature\(currentTier, 'hard_stop'\);/);
    expect(presets).toContain('SUBSCRIPTION_UPDATED_EVENT');

    const handoff = read('pages/commander/shift-handoff.js');
    expect(handoff).toContain('useIsomorphicLayoutEffect');
    expect(handoff).toContain('SUBSCRIPTION_UPDATED_EVENT');
  });

  it('High-Contrast boots synchronously before paint via CSP-compliant external public/commander-boot.js', () => {
    const bootPath = join(ROOT, 'public/commander-boot.js');
    expect(existsSync(bootPath)).toBe(true);
    const boot = read('public/commander-boot.js');
    expect(boot).toContain('cmd_high_contrast');
    expect(boot).toContain("dataset.sdContrast = 'high'");

    const doc = read('pages/_document.js');
    expect(doc).toMatch(/<script src=\{`\$\{ASSET_PREFIX\}\/commander-boot\.js`\} \/>/);
  });
});
