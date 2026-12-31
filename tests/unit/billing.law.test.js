/**
 * LAW: Club Commander billing. Prices are the owner's : Home Game free
 * (2026-12-31), Charity $199, Club $299 a month, first month $1. Commander never takes
 * a card or holds a Stripe key: Stripe is reached through the World Hub
 * (billingRelay.js), and Stripe's word comes back through billing-event.js.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { TIERS, COMMANDER_FREE_MODE, COMMANDER_FIRST_MONTH_PRICE, displayTierPrice, displayTierPeriod, displayTierTrialTagline, tierIsFree } from '../../src/lib/commander/tierConfig';
import { commanderStatusFor, subscriptionPatch, applySubscription, applyInvoice } from '../../src/lib/commander/billingState.js';
import { callBilling } from '../../src/lib/commander/billingRelay.js';
import { verifyRelayTicket, RELAY_PURPOSE_BILLING } from '../../src/lib/relay/relayTicket.js';

const read = (p) => fs.readFileSync(p, 'utf8');

function fakeDb(rows = []) {
  const writes = [];
  const q = (table) => {
    const state = { table, filters: [], op: 'select', payload: null };
    const api = {
      select() { return api; },
      eq(col, val) { state.filters.push([col, val]); return api; },
      order() { return api; },
      limit() { return api; },
      maybeSingle() { return Promise.resolve({ data: table === 'poker_venues' ? { claimed_by: 'owner-1' } : null, error: null }); },
      update(p) { state.op = 'update'; state.payload = p; return api; },
      insert(p) { writes.push({ table, op: 'insert', payload: p }); return Promise.resolve({ error: null }); },
      then(res, rej) {
        if (state.op === 'update') { writes.push({ table, op: 'update', payload: state.payload, filters: state.filters }); return Promise.resolve({ error: null }).then(res, rej); }
        return Promise.resolve({ data: rows, error: null }).then(res, rej);
      },
    };
    return api;
  };
  return { from: q, writes };
}

describe('prices', () => {
  it('are the owner prices, with pricing switched on and a $1 first month', () => {
    expect([TIERS.home_game.price, TIERS.charity.price, TIERS.club.price]).toEqual([0, 199, 299]);
    expect(COMMANDER_FREE_MODE).toBe(false);
    expect(COMMANDER_FIRST_MONTH_PRICE).toBe(1);
    expect(displayTierTrialTagline()).toBe('First Month $1');
    expect(displayTierTrialTagline('home_game')).toBe('No Credit Card Required');
    expect(displayTierTrialTagline('club')).toBe('First Month $1');
  });
  it('the landing page and sign-up show them and no 14-day trial is promised', () => {
    const landing = read('pages/commander/index.js');
    // One number each: a typed-in price is how the landing page and the charge drift apart.
    for (const tier of ['home_game', 'charity', 'club']) expect(landing).toContain(`price: displayTierPrice('${tier}')`);
    for (const f of ['pages/commander/index.js', 'pages/commander/register.js']) expect(read(f), f).not.toMatch(/\$(29|49|199|299)\b/);
    expect(landing).not.toMatch(/'\$99'|'\$399'/);
    expect(landing).not.toMatch(/Free Poker Room|(low|high)Price: '/);
    for (const f of ['pages/commander/index.js', 'pages/commander/register.js']) {
      expect(read(f), f).not.toMatch(/14-Day|Start Free Trial/);
    }
    const create = read('pages/api/create-subscription.js');
    for (const tier of ['home_game', 'charity', 'club']) expect(create).toContain(`price: TIERS.${tier}.price`);
  });
});

describe('no card is ever taken by Commander', () => {
  it('sign-up always skips the old card path and opens Stripe Checkout instead', () => {
    const create = read('pages/api/create-subscription.js');
    expect(create).toMatch(/const skipPayment = true;/);
    expect(create).toMatch(/callBilling\(\{ action: 'checkout', venue_id: venueId, tier, email, first_month: true \}\)/);
  });
  it('a home game is free: active at once, no trial to run out, no checkout, shown as Free', () => {
    expect([displayTierPrice('home_game'), displayTierPeriod('home_game'), tierIsFree('home_game'), tierIsFree('charity'), tierIsFree('club')]).toEqual(['Free', '', true, false, false]);
    const create = read('pages/api/create-subscription.js');
    expect(create).toMatch(/const freePlan = tierIsFree\(tier\);/);
    expect(create).toMatch(/const initialTrialEndsAt = !freePlan && /);
    expect(create).toMatch(/const initialStatus = freePlan\s+\? 'active'/);
    expect(create).toMatch(/if \(!freePlan\) try \{\s+const checkout = await callBilling/);
    // A home is never published as a poker room, invited or not.
    expect(create).toMatch(/tier === 'home_game' \? \{ is_suppressed: true \}/);
    expect(create).toMatch(/if \(tier !== 'home_game'\) \{\s+try \{\s+const socialRes/);
    // Nothing can open a payment for it later either.
    expect(read('pages/api/billing/index.js')).toMatch(/const PLANS = \['charity', 'club'\];/);
    expect(read('pages/api/setup-stripe-products.js')).not.toMatch(/tier: 'home_game'/);
    for (const f of ['pages/commander/register.js', 'pages/commander/index.js', 'src/components/commander/settings/PlanBillingPanel.jsx']) expect(read(f), f).not.toMatch(/Months? At|First 3 Months|A Month For \d|On Any Plan|tierIntroMonths|intro_months/);
  });
  it('the relay signs its exact body for the billing purpose', async () => {
    let seen;
    const out = await callBilling({ action: 'checkout', venue_id: 1, tier: 'club' }, {
      env: { SUPABASE_JWT_SECRET: 's' },
      fetchImpl: async (url, init) => { seen = { url, init }; return { ok: true, status: 200, json: async () => ({ ok: true, url: 'https://checkout.stripe.com/x' }) }; },
    });
    expect(out.url).toBe('https://checkout.stripe.com/x');
    expect(seen.url).toBe('https://smarter.poker/api/internal/commander-billing');
    const body = JSON.parse(seen.init.body);
    expect(verifyRelayTicket(seen.init.headers['x-relay-ticket'], 's', RELAY_PURPOSE_BILLING, body.payload).ok).toBe(true);
    expect((await callBilling({}, { env: {} })).error).toBe('Payments Are Not Connected');
    expect((await callBilling({}, { env: { SUPABASE_JWT_SECRET: 's' }, fetchImpl: async () => { throw new Error('down'); } })).ok).toBe(false);
  });
  it('billing is owner/manager only, paying is owner only, and the event route needs a ticket', () => {
    expect(read('pages/api/billing/index.js')).toMatch(/const staff = await guardManager\(req, res\);/);
    expect(read('pages/api/billing/index.js')).toMatch(/\(action === 'checkout' \|\| action === 'portal'\) && staff\.role !== 'owner'/);
    expect(read('pages/commander/settings.js')).toMatch(/\{staff\?\.role === 'owner' && <PlanBillingPanel \/>\}/);
    expect(read('pages/api/billing/index.js')).toMatch(/Number\(s\?\.venue_id\) !== venueId/);
    expect(read('pages/api/internal/billing-event.js')).toMatch(/verifyRelayTicket\(req\.headers\['x-relay-ticket'\], secret, RELAY_PURPOSE_BILLING_EVENT, payload\)/);
  });
});

describe('Stripe states fit the table', () => {
  it('folds Stripe states into the five the table allows', () => {
    expect(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'incomplete_expired', 'canceled', 'paused'].map(commanderStatusFor))
      .toEqual(['active', 'trialing', 'past_due', 'past_due', 'past_due', 'canceled', 'canceled', 'paused']);
    expect(commanderStatusFor('weird')).toBe(null);
  });
  it('a paid subscription writes plan, price, next charge and clears the old trial', () => {
    const p = subscriptionPatch({ id: 'sub_1', status: 'active', tier: 'club', customer_id: 'cus_1', cents: 29900, current_period_end: '2027-01-07T00:00:00.000Z' });
    expect(p).toMatchObject({ status: 'active', tier: 'club', monthly_price: 299, stripe_subscription_id: 'sub_1', stripe_customer_id: 'cus_1', next_billing_date: '2027-01-07T00:00:00.000Z', trial_ends_at: null, canceled_at: null });
    expect(subscriptionPatch({ id: 'sub_1', status: 'active', tier: 'gold' }).tier).toBeUndefined();
    expect(subscriptionPatch({ id: 'sub_1', status: 'active', cancel_at_period_end: true }).cancel_reason).toMatch(/End/);
    expect(subscriptionPatch(null)).toBe(null);
  });
  it('writes the room from the subscription and creates a row for a room without one', async () => {
    const db = fakeDb([]);
    const out = await applySubscription(db, 7, { id: 'sub_1', status: 'active', tier: 'charity', cents: 19900 });
    expect(out).toEqual({ ok: true, status: 'active' });
    expect(db.writes[0]).toMatchObject({ table: 'commander_subscriptions', op: 'insert', payload: { venue_id: 7, owner_id: 'owner-1', monthly_price: 199 } });
    const db2 = fakeDb([{ id: 'r1', stripe_subscription_id: 'sub_new' }]);
    expect((await applySubscription(db2, 7, { id: 'sub_old', status: 'canceled' })).status).toBe('ignored_old_subscription');
    expect(db2.writes).toEqual([]);
    expect((await applySubscription(fakeDb(), 'x', { id: 's', status: 'active' })).ok).toBe(false);
  });
  it('a paid invoice records the payment; a failed one marks payment needed', async () => {
    const db = fakeDb();
    await applyInvoice(db, 7, { subscription_id: 'sub_1', amount_paid_cents: 100, paid_at: '2026-12-07T18:00:00.000Z' }, 'invoice.payment_succeeded');
    expect(db.writes[0].payload).toMatchObject({ last_payment_amount: 1, status: 'active' });
    expect(db.writes[0].filters).toContainEqual(['stripe_subscription_id', 'sub_1']);
    await applyInvoice(db, 7, { subscription_id: 'sub_1' }, 'invoice.payment_failed');
    expect(db.writes[1].payload.status).toBe('past_due');
  });
});
