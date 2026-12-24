/**
 * CLUB COMMANDER PIN GATE NO-FLASH LAW (2026-12-12)
 *
 * Previously CommanderLayout initialized `routeBlocked` to `true` and rendered
 * `.cmd-pin-gate-overlay` whenever `routeBlocked` was truthy, causing every
 * Commander page to emit the PIN gate in SSR HTML and flash it during hydration
 * and every client-side navigation even when Security Gate was shut off.
 *
 * This suite pins:
 *  1. CommanderLayout starts in fail-closed `'checking'` (hiding BOTH the PIN
 *     gate overlay and page children until resolved) and evaluates synchronously
 *     before browser paint via `useIsomorphicLayoutEffect`.
 *  2. resolveRouteGate allows exempt, non-sensitive, unlocked, and gate-off
 *     routes synchronously without flashing, holds `'checking'` for uncached
 *     sensitive routes, and keeps role/session/gate-on enforcement fail-closed.
 *  3. POST /api/check-subscription returns the venue's `security_gate_enabled`
 *     preference when configured so fresh logins and club switches prime
 *     `commander_security_gate` immediately.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveRouteGate, SECURITY_GATE_STORAGE_KEY } from '../../src/lib/commander/routeGate';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
// 2026-12-20: src/lib/commander/rateLimit.js counts on this limiter now (it ran the
// vendored one through a re-export shim), so the mock keeps the real counter.
vi.mock('../../src/lib/apiRateLimit', async (orig) => ({ rateLimit: (await orig()).rateLimit, applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));

const { default: checkSubscription } = await import(routePath('pages/api/check-subscription.js'));

const ROOT = join(__dirname, '..', '..');
const layoutSrc = readFileSync(
  join(ROOT, 'vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx'),
  'utf8',
);

const OWNER = { user_id: 'owner-1', venue_id: 12, role: 'owner' };
const DEALER = { id: 'staff-1', venue_id: 12, role: 'dealer' };

describe('CommanderLayout never flashes the PIN gate on SSR or navigation', () => {
  it('initializes in fail-closed checking state and renders overlay only when blocked', () => {
    expect(layoutSrc).not.toMatch(/useState\(true\)\s*;?\s*\/\/\s*Default BLOCKED/);
    expect(layoutSrc).toMatch(/useState\(['"]checking['"]\)/);
    expect(layoutSrc).toMatch(/gateStatus === ['"]blocked['"] && \(/);
    expect(layoutSrc).toMatch(/gateStatus !== ['"]allowed['"] \? null : \(/);
    expect(layoutSrc).toMatch(/useIsomorphicLayoutEffect/);
    expect(layoutSrc).toMatch(/if \(verdict\.status === 'checking'\) blockRoute\(\);/);
    expect(layoutSrc).toMatch(/!cancelled && verdict\.status === 'checking'/);
  });

  it('allows all routes immediately when Security Gate is off for authorized roles', () => {
    for (const path of [
      '/commander/dashboard',
      '/commander/tables',
      '/commander/settings',
      '/commander/settings#security',
      '/commander/reports',
      '/commander/reports/revenue',
      '/commander/staff',
      '/commander/close-day',
      '/commander/exports',
      '/commander/analytics',
    ]) {
      const verdict = resolveRouteGate({
        path,
        staff: OWNER,
        securityGateSetting: 'off',
        unlocked: false,
        liveOverride: null,
      });
      expect(verdict.status, path).toBe('allowed');
      expect(verdict.needsSettingsSync, path).toBe(false);
    }
  });

  it('holds fail-closed checking state when security_gate is uncached on a sensitive route', () => {
    expect(
      resolveRouteGate({
        path: '/commander/settings',
        staff: OWNER,
        securityGateSetting: null,
        unlocked: false,
        liveOverride: null,
      }),
    ).toEqual({ status: 'checking', needsSettingsSync: true, reason: 'settings_uncached' });
  });

  it('keeps role restrictions and Security Gate ON fail-closed', () => {
    expect(
      resolveRouteGate({
        path: '/commander/settings',
        staff: DEALER,
        securityGateSetting: 'off',
        unlocked: false,
        liveOverride: null,
      }),
    ).toEqual({ status: 'blocked', needsSettingsSync: false, reason: 'role_denied' });

    expect(
      resolveRouteGate({
        path: '/commander/settings',
        staff: OWNER,
        securityGateSetting: 'on',
        unlocked: false,
        liveOverride: null,
      }),
    ).toEqual({ status: 'blocked', needsSettingsSync: true, reason: 'sensitive_gate_on' });

    expect(
      resolveRouteGate({
        path: '/commander/tables',
        staff: null,
        securityGateSetting: 'off',
        unlocked: false,
        liveOverride: null,
      }),
    ).toEqual({ status: 'blocked', needsSettingsSync: false, reason: 'no_staff' });
  });

  it('uses the canonical localStorage key', () => {
    expect(SECURITY_GATE_STORAGE_KEY).toBe('commander_security_gate');
  });
});

describe('POST /api/check-subscription primes security_gate_enabled for sign-in and club switch', () => {
  const SUB = {
    id: 'sub-12',
    venue_id: 12,
    owner_id: 'owner-user',
    tier: 'club',
    status: 'active',
    created_at: '2026-11-01T00:00:00Z',
    venue: { id: 12, name: 'Room 12' },
  };
  const auth = (t) => ({
    authorization: `Bearer ${t}`,
    'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
  });

  beforeEach(() => {
    resetCmdh(
      {
        commander_subscriptions: [SUB],
        commander_staff: [
          {
            id: 'staff-mgr',
            venue_id: 12,
            role: 'manager',
            is_active: true,
            user_id: 'mgr-user',
            linked_user_id: null,
            display_name: 'Manager',
            permissions: {},
          },
        ],
        commander_venue_settings: [
          { venue_id: 12, security_gate_enabled: false },
        ],
        poker_venues: [{ id: 12, name: 'Room 12', commander_enabled: true }],
      },
      {
        'tok-owner': { id: 'owner-user', email: 'owner@room12.example', user_metadata: {} },
        'tok-mgr': { id: 'mgr-user', email: 'mgr@room12.example', user_metadata: {} },
      },
    );
  });

  it('returns security_gate_enabled: false for owners when Security Gate is shut off', async () => {
    const res = await call(checkSubscription, { method: 'POST', headers: auth('tok-owner'), body: {} });
    expect(res.statusCode).toBe(200);
    expect(res.body.security_gate_enabled).toBe(false);
  });

  it('returns security_gate_enabled: false for staff members when Security Gate is shut off', async () => {
    const res = await call(checkSubscription, { method: 'POST', headers: auth('tok-mgr'), body: {} });
    expect(res.statusCode).toBe(200);
    expect(res.body.security_gate_enabled).toBe(false);
  });
});
