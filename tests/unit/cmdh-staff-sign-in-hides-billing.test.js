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
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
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
