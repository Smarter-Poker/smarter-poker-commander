import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemoryDb, mockRes } from './helpers/memoryDb';
import access from '../../pages/api/check-access';
import create, { OPERATOR_DPA_VERSION } from '../../pages/api/create-subscription';

let db, invite, body;
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => new Proxy({}, { get: (_target, key) => db.client[key] }),
}));
vi.mock('../../src/lib/commander/billingRelay', () => ({ callBilling: async () => ({ ok: true, url: 'https://example.test/checkout' }) }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/commander/clubAccountLink', () => ({ ensureVenueSocialPage: async () => ({ ok: true }) }));
const id = 'ee941ab2-81f4-4228-9b4b-090cd7efa732';
const headers = { authorization: 'Bearer account' };
const email = 'owner@example.test';
const accepted = { id: 'owner', email, email_confirmed_at: '2026-12-30' };

beforeEach(() => {
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture');
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
  db = createMemoryDb({ poker_venues: [], commander_subscriptions: [], commander_staff: [] });
  db.users.account = { ...accepted };
  invite = {
    id, kind: 'group', name: 'Owner', phone: '5125550100', email,
    tier: 'home_game', venueId: null, started: false, completedVenueId: null,
    listing: { name: 'Game', city: 'Austin', state: 'TX', groupId: id, address: 'private', secret: 'hidden' },
  };
  body = {
    organizer: id, venue_id: null, selectedTier: invite.tier, existingAccount: true,
    dpaAccepted: true, dpaVersion: OPERATOR_DPA_VERSION, termsAccepted: true,
    ownerInfo: { email, name: 'Override', phone: '5555550100' },
    clubInfo: { ...invite.listing, phone: '5555550100', zip: '12345', email, website: 'private' },
  };
  db.rpcHandlers.organizer_invite_setup = args => ({
    data: args.p_user === accepted.id && args.p_id === id ? { ...invite } : null,
  });
  db.rpcHandlers.organizer_invite_begin = args => {
    const prior = db.rpcHandlers.organizer_invite_setup(args);
    if (prior.data?.started !== false) return { data: null };
    invite.started = true;
    return prior;
  };
  db.rpcHandlers.organizer_invite_finish = args => ({
    data: args.p_user === accepted.id && args.p_id === id && args.p_venue === db.tables.poker_venues[0]?.id,
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function read(organizer = id) {
  const res = mockRes();
  await access({ method: 'GET', headers, query: { organizer } }, res);
  return res;
}
async function submit(overrides) {
  const res = mockRes();
  await create({ method: 'POST', headers, socket: {}, body: { ...body, ...overrides } }, res);
  return res;
}

it('projects private prefill only for the confirmed recipient and fails closed on outage', async () => {
  const result = await read();
  expect(result.getHeader('Cache-Control')).toBe('private, no-store');
  expect(result.body.organizer.listing).toMatchObject({ name: 'Game', groupId: id });
  expect(JSON.stringify(result.body)).not.toMatch(/private|hidden/);
  expect((await read([id, id])).statusCode).toBe(403);
  db.users.account.email_confirmed_at = null;
  expect((await read()).statusCode).toBe(403);
  db.users.account = { ...accepted, id: 'other' };
  expect((await read()).statusCode).toBe(403);
  db.users.account = { ...accepted, email: 'other@example.test' };
  expect((await read()).statusCode).toBe(403);
  db.users.account = accepted;
  db.rpcHandlers.organizer_invite_setup = () => ({ error: { message: 'offline' } });
  expect((await read()).statusCode).toBe(503);
});

it.each([
  { existingAccount: false }, { organizer: '' }, { dpaAccepted: false }, { dpaVersion: 'old' },
  { termsAccepted: false }, { venue_id: 12 }, { venueId: 12 }, { selectedTier: 'club' },
  { paymentMethodId: 'payment' },
])('rejects substituted account, listing, tier, billing or consent before mutation %j', async overrides => {
  expect([400, 403]).toContain((await submit(overrides)).statusCode);
  expect(invite.started).toBe(false);
  expect(db.authAdmin.created).toHaveLength(0);
  expect(db.authAdmin.updated).toHaveLength(0);
  expect(db.tables.poker_venues).toHaveLength(0);
});

it('reserves once, never publishes home contacts and attaches the signed-in user without a second auth account', async () => {
  // Mirror the production BEFORE INSERT trigger, which replaces features.
  const from = db.client.from;
  db.client.from = table => {
    const query = from(table);
    if (table === 'commander_subscriptions') {
      const insert = query.insert.bind(query);
      query.insert = row => insert({ ...row, updated_at: '2026-12-30', features: { waitlist: true } });
    }
    return query;
  };
  const pair = await Promise.all([submit(), submit()]);
  expect(pair.map(r => r.statusCode).sort()).toEqual([200, 409]);
  expect(db.tables.poker_venues).toHaveLength(1);
  const venue = db.tables.poker_venues[0];
  expect(venue).toMatchObject({ home_group_id: id, is_suppressed: true, phone: null, email: null, website: null, claimed_by: 'owner' });
  expect(venue.address).toBeUndefined();
  expect(venue.zip).toBeUndefined();
  expect(db.tables.commander_subscriptions).toMatchObject([{
    owner_id: 'owner', venue_id: venue.id, features: { waitlist: true, organizer_invite_id: id, dpa_version: OPERATOR_DPA_VERSION },
  }]);
  expect(db.tables.commander_staff).toMatchObject([{
    venue_id: venue.id, user_id: 'owner', linked_user_id: 'owner', role: 'owner', display_name: 'Owner', phone: invite.phone,
  }]);
  expect(db.authAdmin.created).toHaveLength(0);
  expect(db.authAdmin.updated).toHaveLength(0);
});

it('binds only the previously claimed venue, keeping the public contact intact', async () => {
  invite.kind = 'venue';
  invite.tier = 'club';
  invite.venueId = 7;
  db.tables.poker_venues.push({ id: 7, name: 'Game', is_active: true, claimed_by: 'owner', is_claimed: true,
    email: 'public@example.test', canonical_venue_id: null, retired_at: null });
  const result = await submit({ selectedTier: 'club', venue_id: 7, clubInfo: { name: 'Game' } });
  expect(result.statusCode).toBe(200);
  expect(db.tables.poker_venues).toMatchObject([{ id: 7, email: 'public@example.test', commander_enabled: true }]);
  expect(db.tables.commander_staff[0].venue_id).toBe(7);
});

it('keeps unknown acknowledgement pending and never deletes or recreates the committed venue', async () => {
  db.rpcHandlers.organizer_invite_finish = () => ({ error: { message: 'timeout' } });
  expect((await submit()).statusCode).toBe(409);
  expect((await submit()).statusCode).toBe(409);
  expect(db.tables.poker_venues).toHaveLength(1);
  expect(db.tables.commander_subscriptions).toHaveLength(1);
  expect(global.fetch).not.toHaveBeenCalled();
});
