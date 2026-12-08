/**
 * F3.12 (2026-12-08): a Stripe event is handled once, whichever serverless
 * instance receives its repeat delivery. "Another instance" is modelled by
 * re-importing the route (fresh module memory) over the same database.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { createMemoryDb, mockRes } from './helpers/memoryDb';

const state = { db: null, claimDown: false };
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => new Proxy({}, { get: (_t, prop) => state.db.client[prop] }),
}));
vi.mock('stripe', () => ({
  default: class Stripe {
    constructor() {
      this.webhooks = {
        constructEvent: (raw, sig) => {
          if (sig !== 'good-signature') throw new Error('bad signature');
          return JSON.parse(raw.toString('utf8'));
        },
      };
    }
  },
}));

/** claim_stripe_webhook_event / complete_stripe_webhook_event over an in-memory table. */
function installClaims(db) {
  db.tables.stripe_webhook_events = [];
  const rows = db.tables.stripe_webhook_events;
  db.rpcHandlers.claim_stripe_webhook_event = (a) => {
    if (state.claimDown) return { data: null, error: { message: 'database unavailable' } };
    const row = rows.find((r) => r.event_id === a.p_event_id);
    if (!row) {
      rows.push({ event_id: a.p_event_id, event_type: a.p_event_type, processing_status: 'processing', locked_at: Date.now() });
      return { data: { claimed: true, state: 'processing' }, error: null };
    }
    if (row.processing_status === 'done') return { data: { claimed: false, state: 'done' }, error: null };
    if (row.locked_at < Date.now() - Math.max(30, a.p_lease_seconds) * 1000) {
      row.locked_at = Date.now();
      return { data: { claimed: true, state: 'reclaimed' }, error: null };
    }
    return { data: { claimed: false, state: 'processing' }, error: null };
  };
  db.rpcHandlers.complete_stripe_webhook_event = (a) => {
    const row = rows.find((r) => r.event_id === a.p_event_id);
    if (row) { row.processing_status = 'done'; row.locked_at = null; }
    return { data: null, error: null };
  };
}

const EVENT = {
  id: 'evt_1TestCheckout',
  type: 'checkout.session.completed',
  data: { object: { mode: 'subscription', customer: 'cus_1', subscription: 'sub_1', metadata: { venue_id: '42', user_id: 'owner-1' } } },
};

/** One delivery to a brand-new instance (fresh module memory). */
async function deliver(event, signature = 'good-signature') {
  vi.resetModules();
  const { default: handler } = await import('../../pages/api/webhooks/stripe/events.js');
  const req = new EventEmitter();
  req.method = 'POST';
  req.headers = { 'stripe-signature': signature };
  const res = mockRes();
  const done = handler(req, res);
  setImmediate(() => { req.emit('data', Buffer.from(JSON.stringify(event))); req.emit('end'); });
  await done;
  return res;
}
const subscriptionWrites = () => state.db.writes.filter((w) => w.table === 'commander_subscriptions');

const saved = { key: process.env.STRIPE_SECRET_KEY, wh: process.env.STRIPE_WEBHOOK_SECRET };
beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  process.env.STRIPE_SECRET_KEY = 'sk_test_unit';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_unit';
  state.claimDown = false;
  state.db = createMemoryDb({
    commander_subscriptions: [{ id: 1, venue_id: 42, owner_id: 'owner-1', status: 'trialing', stripe_customer_id: null, stripe_subscription_id: null }],
    poker_venues: [{ id: 42, name: 'Lucky River' }],
  });
  installClaims(state.db);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  for (const [k, v] of [['STRIPE_SECRET_KEY', saved.key], ['STRIPE_WEBHOOK_SECRET', saved.wh]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  vi.restoreAllMocks();
});

describe('legitimate', () => {
  it('a first delivery is handled and recorded as done under a Commander-scoped id', async () => {
    const res = await deliver(EVENT);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ received: true });
    expect(state.db.tables.commander_subscriptions[0]).toMatchObject({ status: 'active', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1' });
    expect(state.db.tables.stripe_webhook_events).toEqual([
      expect.objectContaining({ event_id: 'commander:evt_1TestCheckout', event_type: 'checkout.session.completed', processing_status: 'done' }),
    ]);
  });

  it('an event whose handler failed is delivered again and handled once the lease has passed', async () => {
    state.db.failTables.commander_subscriptions = true;
    expect((await deliver(EVENT)).statusCode).toBe(500);
    expect(state.db.tables.stripe_webhook_events[0].processing_status).toBe('processing');
    state.db.failTables.commander_subscriptions = false;
    state.db.tables.stripe_webhook_events[0].locked_at = Date.now() - 61_000;
    const retry = await deliver(EVENT);
    expect(retry.statusCode).toBe(200);
    expect(state.db.tables.commander_subscriptions[0].status).toBe('active');
  });
});

describe('restricted', () => {
  it('the same event delivered to a second instance runs no handler', async () => {
    await deliver(EVENT);
    const handled = subscriptionWrites().length;
    expect(handled).toBe(1);
    const again = await deliver(EVENT);
    expect(again.statusCode).toBe(200);
    expect(again.body).toEqual({ received: true, duplicate: true });
    expect(subscriptionWrites().length).toBe(handled);
  });

  it('a delivery that arrives while another instance is still working gets 409 and runs no handler', async () => {
    state.db.tables.stripe_webhook_events.push({ event_id: 'commander:evt_1TestCheckout', processing_status: 'processing', locked_at: Date.now() });
    const res = await deliver(EVENT);
    expect(res.statusCode).toBe(409);
    expect(subscriptionWrites()).toHaveLength(0);
  });

  it('when the claim cannot be read the event is not handled and Stripe is told to retry', async () => {
    state.claimDown = true;
    const res = await deliver(EVENT);
    expect(res.statusCode).toBe(503);
    expect(subscriptionWrites()).toHaveLength(0);
  });

  it('a bad signature never reaches the claim', async () => {
    const res = await deliver(EVENT, 'forged');
    expect(res.statusCode).toBe(400);
    expect(state.db.rpcCalls).toHaveLength(0);
  });
});
