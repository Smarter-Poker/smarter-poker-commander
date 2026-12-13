/**
 * F3.1 (2026-12-08): registration must never attach a room that already has
 * an owner to a different caller. The handler runs against an in-memory
 * database, so each case asserts the rows, not only the status code.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb, mockRes } from './helpers/memoryDb';
import { signPhoneProof } from '../../src/lib/commander/phoneProof';

// A new account needs the phone proof verify-sms signs (CMD-H, 2026-12-10).
process.env.COMMANDER_SMS_HMAC_SECRET = process.env.COMMANDER_SMS_HMAC_SECRET || 'room-ownership-test-sms-secret';

const state = { db: null };

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => new Proxy({}, { get: (_t, prop) => state.db.client[prop] }),
}));
vi.mock('../../src/lib/commander/signupNetwork', () => ({ signupNetworkRefusal: async () => null }));
vi.mock('../../src/lib/commander/billingRelay', () => ({ callBilling: async () => ({ ok: false, error: 'not in test' }) }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
vi.mock('../../src/lib/commander/writeGuard', () => ({ noteWrite: (r) => r }));

const VICTIM = 'victim-owner-uuid';
const ATTACKER = 'attacker-uuid';
const ROOM = { name: 'Lucky River Card Room', address: '500 Main St' };

function seedClaimedRoom() {
  return {
    poker_venues: [{ id: 7, ...ROOM, city: 'Austin', state: 'TX', commander_enabled: true, is_claimed: true, claimed_by: VICTIM, claimed_at: '2026-01-01T00:00:00Z', phone: '5125550100', email: 'owner@luckyriver.test' }],
    commander_subscriptions: [{ id: 70, venue_id: 7, owner_id: VICTIM, status: 'active', tier: 'club', billing_email: 'owner@luckyriver.test', stripe_customer_id: 'cus_victim', stripe_subscription_id: 'sub_victim' }],
    commander_staff: [{ id: 700, venue_id: 7, user_id: VICTIM, linked_user_id: VICTIM, role: 'owner', is_active: true }],
    commander_tables: [],
  };
}

function request({ club, owner, existingAccount = false, token = null }) {
  return {
    method: 'POST',
    headers: { 'x-forwarded-for': '203.0.113.9', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    socket: {},
    body: { selectedTier: 'club', existingAccount, clubInfo: { tables: '0', ...club }, ownerInfo: { name: 'Test Owner', phone: '5125550199', phone_proof: signPhoneProof('5125550199'), ...owner } },
  };
}

async function run(req) {
  const { default: handler } = await import('../../pages/api/create-subscription.js');
  const res = mockRes();
  await handler(req, res);
  return res;
}

beforeEach(() => {
  vi.resetModules();
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
});

function expectRoomUntouched(db) {
  const v = db.tables.poker_venues.find((r) => r.id === 7);
  expect(v.claimed_by).toBe(VICTIM);
  expect(v.claimed_at).toBe('2026-01-01T00:00:00Z');
  expect(v.email).toBe('owner@luckyriver.test');
  const sub = db.tables.commander_subscriptions.find((r) => r.id === 70);
  expect(sub).toMatchObject({ owner_id: VICTIM, status: 'active', billing_email: 'owner@luckyriver.test', stripe_customer_id: 'cus_victim', stripe_subscription_id: 'sub_victim' });
  expect(db.tables.commander_staff).toHaveLength(1);
  expect(db.tables.commander_staff[0].user_id).toBe(VICTIM);
  expect(db.tables.poker_venues).toHaveLength(1);
}

describe('restricted: a room that has an owner is never attached to another caller', () => {
  it('anonymous registration naming a claimed room with the WRONG city gets 409 and changes nothing', async () => {
    state.db = createMemoryDb(seedClaimedRoom());
    const res = await run(request({ club: { ...ROOM, city: 'Dallas', state: 'TX' }, owner: { email: 'evil@attacker.test', password: 'Xy12345678!' } }));
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('VENUE_ALREADY_CLAIMED');
    expectRoomUntouched(state.db);
    // Refused before any account was created.
    expect(state.db.authAdmin.created).toHaveLength(0);
  });

  it('anonymous registration with a wrong STATE, or no city at all, is refused the same way', async () => {
    for (const club of [{ ...ROOM, city: 'Austin', state: 'NV' }, { ...ROOM }]) {
      state.db = createMemoryDb(seedClaimedRoom());
      state.db.tables.poker_venues[0].commander_enabled = false; // even with the address refusal out of the way
      const res = await run(request({ club, owner: { email: 'evil@attacker.test' } }));
      expect(res.statusCode).toBe(409);
      expectRoomUntouched(state.db);
      expect(state.db.authAdmin.created).toHaveLength(0);
    }
  });

  it('a signed-in account that is NOT the owner is refused and nothing changes', async () => {
    state.db = createMemoryDb(seedClaimedRoom());
    state.db.users['attacker-token'] = { id: ATTACKER, email: 'evil@attacker.test' };
    const res = await run(request({ club: { ...ROOM, city: 'Dallas', state: 'TX' }, owner: { email: 'evil@attacker.test' }, existingAccount: true, token: 'attacker-token' }));
    expect(res.statusCode).toBe(409);
    expectRoomUntouched(state.db);
    expect(state.db.authAdmin.updated).toHaveLength(0);
  });

  it('refuses a room marked only by a subscription, only by staff rows, or only by is_claimed', async () => {
    const shapes = [
      { poker_venues: [{ id: 7, ...ROOM, city: 'Austin', state: 'TX', claimed_by: null }], commander_subscriptions: [{ id: 70, venue_id: 7, owner_id: VICTIM, status: 'cancelled' }], commander_staff: [] },
      { poker_venues: [{ id: 7, ...ROOM, city: 'Austin', state: 'TX', claimed_by: null }], commander_subscriptions: [], commander_staff: [{ id: 700, venue_id: 7, user_id: VICTIM, role: 'manager', is_active: true }] },
      { poker_venues: [{ id: 7, ...ROOM, city: 'Austin', state: 'TX', claimed_by: null, is_claimed: true }], commander_subscriptions: [], commander_staff: [] },
    ];
    for (const seed of shapes) {
      state.db = createMemoryDb(seed);
      const res = await run(request({ club: { ...ROOM, city: 'Dallas', state: 'TX' }, owner: { email: 'evil@attacker.test' } }));
      expect(res.statusCode).toBe(409);
      expect(state.db.tables.poker_venues[0].claimed_by).toBe(null);
      expect(state.db.tables.commander_staff.some((r) => r.role === 'owner' && r.user_id !== VICTIM)).toBe(false);
      expect(state.db.authAdmin.created).toHaveLength(0);
    }
  });

  it('fails closed when ownership cannot be read', async () => {
    state.db = createMemoryDb(seedClaimedRoom());
    state.db.tables.poker_venues[0].commander_enabled = false;
    state.db.failTables.commander_staff = true;
    const res = await run(request({ club: { ...ROOM, city: 'Dallas', state: 'TX' }, owner: { email: 'evil@attacker.test' } }));
    expect(res.statusCode).toBe(500);
    expect(state.db.tables.poker_venues[0].claimed_by).toBe(VICTIM);
    expect(state.db.authAdmin.created).toHaveLength(0);
  });
});

describe('legitimate registration still works', () => {
  it('a new email and a new room creates the venue, the subscription and one owner row', async () => {
    state.db = createMemoryDb(seedClaimedRoom());
    const res = await run(request({ club: { name: 'Brand New Room', address: '9 Elm St', city: 'Reno', state: 'NV' }, owner: { email: 'new@owner.test', password: 'Xy12345678!' } }));
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    const venue = state.db.tables.poker_venues.find((r) => r.name === 'Brand New Room');
    expect(venue.claimed_by).toBe('new-user-1');
    expect(state.db.tables.commander_subscriptions.find((r) => r.venue_id === venue.id)).toMatchObject({ owner_id: 'new-user-1', status: 'trialing' });
    expect(state.db.tables.commander_staff.find((r) => r.venue_id === venue.id)).toMatchObject({ role: 'owner', user_id: 'new-user-1' });
    expectRoomUntouched({ tables: { ...state.db.tables, poker_venues: state.db.tables.poker_venues.filter((r) => r.id === 7), commander_staff: state.db.tables.commander_staff.filter((r) => r.venue_id === 7) } });
  });

  it('a signed-in existing owner adds a second, new venue', async () => {
    state.db = createMemoryDb(seedClaimedRoom());
    state.db.users['victim-token'] = { id: VICTIM, email: 'owner@luckyriver.test' };
    const res = await run(request({ club: { name: 'Lucky River North', address: '77 Oak Ave', city: 'Waco', state: 'TX' }, owner: { email: 'owner@luckyriver.test' }, existingAccount: true, token: 'victim-token' }));
    expect(res.statusCode).toBe(200);
    const venue = state.db.tables.poker_venues.find((r) => r.name === 'Lucky River North');
    expect(venue.claimed_by).toBe(VICTIM);
    expect(state.db.tables.commander_subscriptions.filter((r) => r.owner_id === VICTIM)).toHaveLength(2);
  });

  it('an unclaimed directory listing can be claimed, through a conditional update', async () => {
    state.db = createMemoryDb({ poker_venues: [{ id: 9, name: 'Directory Room', address: '1 Card Way', city: 'Tulsa', state: 'OK', claimed_by: null, is_claimed: false, commander_enabled: false }], commander_subscriptions: [], commander_staff: [], commander_tables: [] });
    const res = await run(request({ club: { name: 'Directory Room', address: '1 Card Way', city: 'Tulsa', state: 'OK' }, owner: { email: 'first@owner.test' } }));
    expect(res.statusCode).toBe(200);
    expect(res.body.venueId).toBe(9);
    expect(state.db.tables.poker_venues[0]).toMatchObject({ claimed_by: 'new-user-1', is_claimed: true, commander_enabled: true });
    const claimWrite = state.db.writes.find((w) => w.table === 'poker_venues' && w.op === 'update');
    expect(claimWrite.filters).toContainEqual(['is', 'claimed_by', null]);
    expect(state.db.tables.commander_staff[0]).toMatchObject({ venue_id: 9, role: 'owner', user_id: 'new-user-1' });
  });

  it('the signed-in owner may re-run registration for their own room; owner, Stripe links, and existing desk_customization are kept', async () => {
    state.db = createMemoryDb({
      ...seedClaimedRoom(),
      commander_venue_settings: [{
        venue_id: 7,
        desk_customization: {
          player_boxes: [{ id: 'box-1', balance: 5000 }],
          tc_config: {
            device_credential_version: 4,
            kiosk_exit_pin: '9911',
            theme_config: { default_theme: 'dark', kiosk_theme: 'dark', display_theme: 'dark', auto_schedule: { enabled: true, light_start: '08:00', dark_start: '19:00' } },
          },
        },
        updated_at: '2026-12-10T00:00:00Z',
      }],
    });
    state.db.tables.poker_venues[0].commander_enabled = false;
    state.db.users['victim-token'] = { id: VICTIM, email: 'owner@luckyriver.test' };
    const res = await run(request({ club: { ...ROOM, city: 'Austin', state: 'TX', defaultTheme: 'light' }, owner: { email: 'owner@luckyriver.test' }, existingAccount: true, token: 'victim-token' }));
    expect(res.statusCode).toBe(200);
    expect(state.db.tables.poker_venues[0]).toMatchObject({ claimed_by: VICTIM, claimed_at: '2026-01-01T00:00:00Z', commander_enabled: true });
    expect(state.db.tables.commander_subscriptions[0]).toMatchObject({ owner_id: VICTIM, stripe_customer_id: 'cus_victim', stripe_subscription_id: 'sub_victim' });
    expect(state.db.tables.commander_staff).toHaveLength(1);
    // Re-registration on an already-owned room must NOT overwrite existing theme/desk_customization.
    expect(state.db.rpcCalls.filter((c) => c.fn === 'fn_commander_desk_patch')).toHaveLength(0);
    expect(state.db.writes.filter((w) => w.table === 'commander_venue_settings')).toHaveLength(0);
    expect(state.db.tables.commander_venue_settings[0].desk_customization.tc_config).toMatchObject({
      device_credential_version: 4,
      kiosk_exit_pin: '9911',
      theme_config: { default_theme: 'dark', kiosk_theme: 'dark', display_theme: 'dark' },
    });
    expect(state.db.tables.commander_venue_settings[0].desk_customization.player_boxes).toEqual([{ id: 'box-1', balance: 5000 }]);
  });

  it('a new room choosing defaultTheme: light writes ONLY tc_config.theme_config via atomic fn_commander_desk_patch', async () => {
    state.db = createMemoryDb({ ...seedClaimedRoom(), commander_venue_settings: [] });
    const res = await run(request({
      club: { name: 'Sunny Day Poker', address: '42 Daylight Blvd', city: 'Phoenix', state: 'AZ', defaultTheme: 'light' },
      owner: { email: 'sunny@owner.test', password: 'Xy12345678!' },
    }));
    expect(res.statusCode).toBe(200);
    const venue = state.db.tables.poker_venues.find((r) => r.name === 'Sunny Day Poker');
    expect(venue).toBeTruthy();
    const patchCalls = state.db.rpcCalls.filter((c) => c.fn === 'fn_commander_desk_patch');
    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0].args).toMatchObject({
      p_venue_id: venue.id,
      p_path: ['tc_config', 'theme_config'],
      p_value: { default_theme: 'light', kiosk_theme: 'follow', display_theme: 'dark' },
    });
    expect(state.db.writes.filter((w) => w.table === 'commander_venue_settings' && w.op !== 'rpc:fn_commander_desk_patch')).toHaveLength(0);
    expect(state.db.writes.filter((w) => w.table === 'commander_venue_settings' && w.op === 'rpc:fn_commander_desk_patch')).toHaveLength(1);
    const settingsRow = state.db.tables.commander_venue_settings.find((r) => r.venue_id === venue.id);
    expect(settingsRow?.desk_customization?.tc_config?.theme_config?.default_theme).toBe('light');
  });
});
