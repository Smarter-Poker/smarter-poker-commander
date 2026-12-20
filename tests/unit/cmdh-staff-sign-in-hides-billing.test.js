/**
 * Route audit 2026-12-10 (CMD-H): a non-owner staff sign-in
 * (POST /api/check-subscription, POST /api/my-commander-accounts) sent back the
 * room's whole subscription row, and the client keeps it in localStorage on
 * the device that signed in: billing name, billing address, billing email,
 * Stripe customer, subscription and payment-method ids. The owner keeps the
 * whole row; staff get it without the billing fields.
 * Pre-fix run: CMDH_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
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
const { default: myAccounts } = await import(routePath('pages/api/my-commander-accounts.js'));

const BILLING = {
  stripe_customer_id: 'cus_ROOM12',
  stripe_subscription_id: 'sub_ROOM12',
  stripe_payment_method_id: 'pm_ROOM12',
  billing_email: 'owner@room12.example',
  billing_name: 'Room Twelve Owner',
  billing_address: { line1: '1 Felt Way', city: 'Reno', state: 'NV' },
  monthly_price: 299,
  last_payment_amount: 299,
};
const SUB = {
  id: 'sub-row-12', venue_id: 12, owner_id: 'owner-user', tier: 'club', status: 'active',
  created_at: '2026-11-01T00:00:00Z', venue: { id: 12, name: 'Room 12' }, ...BILLING,
};

beforeEach(() => {
  resetCmdh({
    commander_subscriptions: [SUB],
    commander_staff: [
      { id: 'staff-dealer', venue_id: 12, role: 'dealer', is_active: true, user_id: 'dealer-user', linked_user_id: null, display_name: 'Dealer', permissions: {} },
    ],
    poker_venues: [{ id: 12, name: 'Room 12', commander_enabled: true }],
  }, {
    'tok-dealer': { id: 'dealer-user', email: 'dealer@example.invalid', user_metadata: {} },
    'tok-owner': { id: 'owner-user', email: 'owner@room12.example', user_metadata: {} },
  });
});

const auth = (t) => ({ authorization: `Bearer ${t}`, 'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 200) + 1}` });

describe('POST /api/check-subscription', () => {
  it('restricted: a dealer signing in gets the subscription without billing fields', async () => {
    const res = await call(checkSubscription, { method: 'POST', headers: auth('tok-dealer'), body: {} });
    expect(res.statusCode).toBe(200);
    expect(res.body.staff_session).toBeTruthy();
    expect(res.body.subscription.tier).toBe('club');
    expect(res.body.subscription.venue_id).toBe(12);
    for (const k of Object.keys(BILLING)) expect(res.body.subscription).not.toHaveProperty(k);
  });
  it('restricted: the preferred-venue staff path hides billing too', async () => {
    const res = await call(checkSubscription, { method: 'POST', headers: auth('tok-dealer'), body: { preferred_venue_id: 12 } });
    expect(res.statusCode).toBe(200);
    for (const k of Object.keys(BILLING)) expect(res.body.subscription).not.toHaveProperty(k);
  });
  it('allowed: the owner still gets the whole row', async () => {
    const res = await call(checkSubscription, { method: 'POST', headers: auth('tok-owner'), body: {} });
    expect(res.statusCode).toBe(200);
    expect(res.body.subscription.billing_name).toBe('Room Twelve Owner');
  });
});

describe('POST /api/my-commander-accounts (club switcher)', () => {
  it('restricted: switching into a room as a dealer hides billing fields', async () => {
    const res = await call(myAccounts, { method: 'POST', headers: auth('tok-dealer'), body: { venue_id: 12 } });
    expect(res.statusCode).toBe(200);
    expect(res.body.role).toBe('dealer');
    expect(res.body.subscription.tier).toBe('club');
    for (const k of Object.keys(BILLING)) expect(res.body.subscription).not.toHaveProperty(k);
  });
  it('allowed: the owner switching in keeps the whole row', async () => {
    const res = await call(myAccounts, { method: 'POST', headers: auth('tok-owner'), body: { venue_id: 12 } });
    expect(res.statusCode).toBe(200);
    expect(res.body.subscription.stripe_customer_id).toBe('cus_ROOM12');
  });
});

describe('account discovery', () => {
  it('reports a staff access lookup failure even when owned clubs loaded', async () => {
    harness.db.failTables.commander_staff = true;
    const res = await call(myAccounts, { headers: auth('tok-owner') });
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toHaveProperty('clubs');
  });
});

describe('one operator with different roles at three clubs', () => {
  it('lists owned and staffed clubs, signs only the selected role, and denies an unrelated club', async () => {
    const { canRoleAccessRoute } = await import('../../src/lib/commander/roleAccess');
    const { verifyManagerSession } = await import('../../src/lib/commander/auth');
    resetCmdh({
      commander_subscriptions: [SUB, ...[24, 36].map(id => ({
        ...SUB, id: 'sub-' + id, venue_id: id, owner_id: 'another-owner', venue: { id, name: 'Club ' + id },
      }))],
      commander_staff: [{ id: 'floor-24', user_id: 'owner-user', venue_id: 24, role: 'floor', is_active: true, permissions: {}, venue: { id: 24, name: 'Club 24' } }],
    }, { 'tok-owner': { id: 'owner-user', email: 'owner@example.invalid', user_metadata: {} } });
    const headers = auth('tok-owner');
    const discovery = await call(myAccounts, { headers });
    expect(discovery.statusCode).toBe(200);
    expect(discovery.body.clubs.map(c => c.venue_id)).toEqual([12]);
    expect(discovery.body.staff_venues.map(c => c.venue_id)).toEqual([24]);
    for (const [venue_id, role] of [[12, 'owner'], [24, 'floor']]) {
      const res = await call(myAccounts, { method: 'POST', headers, body: { venue_id } });
      expect(res.statusCode).toBe(200);
      expect(res.body.staff_session).toMatchObject({ venue_id, role });
      expect(canRoleAccessRoute(res.body.staff_session.role, '/commander/settings')).toBe(role === 'owner');
      const manager = await verifyManagerSession({ headers: { 'x-staff-session': JSON.stringify(res.body.staff_session) } }, venue_id);
      if (role === 'owner') expect(manager.staff).toMatchObject({ venue_id, role });
      else expect(manager.error.status).toBe(403);
    }
    const unavailable = await call(myAccounts, { method: 'POST', headers, body: { venue_id: 36 } });
    expect(unavailable.statusCode).toBe(403);
    expect(unavailable.body).not.toHaveProperty('staff_session');
  });
});
