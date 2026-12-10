/**
 * Wave 2 (2026-12-08): POST /api/notifications/push-subscribe (scope
 * "waitlist") accepted anyone who knew a waitlist entry id, and every call
 * rewrote the room's settings document. Holding one entry id was enough to
 * register endpoints until the room's floor-staff alerts fell off the list.
 * Real handler, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { signWaitlistSelfToken } = await import('../../src/lib/commander/auth');
const mod = await import(process.env.W2C_PUSH || '../../pages/api/notifications/push-subscribe.js');
const handler = mod.default;

const ENTRY = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const ENTRY_ACCOUNT = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';
const FLOOR = staffRow('floor-1', 12, 'floor');
const endpoint = (n) => `https://fcm.googleapis.com/fcm/send/${n}`;
const body = (n, extra = {}) => ({ venue_id: 12, scope: 'waitlist', waitlist_entry_id: ENTRY, subscription: { endpoint: endpoint(n), keys: { p256dh: 'p', auth: 'a' } }, ...extra });
const subs = () => harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.push_subscriptions || [];

beforeEach(() => {
  harness.reset({
    commander_staff: [FLOOR],
    commander_waitlist: [
      { id: ENTRY, venue_id: 12, status: 'waiting', player_id: null },
      { id: ENTRY_ACCOUNT, venue_id: 12, status: 'waiting', player_id: 'user-1' },
    ],
    commander_venue_settings: [{ venue_id: 12, desk_customization: { tc_config: { push_subscriptions: [
      { endpoint_hash: 'floor-hash', endpoint: 'https://fcm.googleapis.com/fcm/send/floor', scope: 'floor_staff', actor_role: 'floor' },
    ] } } }],
  });
  harness.db.users['t-user-1'] = { id: 'user-1' };
  harness.db.users['t-user-2'] = { id: 'user-2' };
});

describe('restricted', () => {
  it('an entry id alone registers nothing and writes nothing', async () => {
    const res = await call(handler, { method: 'POST', body: body(1) });
    expect(res.statusCode).toBe(403);
    expect(subs()).toHaveLength(1);
    expect(harness.db.writes).toEqual([]);
  });

  it('a wrong capability, or a sign-in as somebody else, is refused', async () => {
    expect((await call(handler, { method: 'POST', body: body(1, { k: 'x'.repeat(32) }) })).statusCode).toBe(403);
    const other = await call(handler, { method: 'POST', body: { ...body(1), waitlist_entry_id: ENTRY_ACCOUNT }, headers: { authorization: 'Bearer t-user-2' } });
    expect(other.statusCode).toBe(403);
    expect(subs()).toHaveLength(1);
  });

  it('one entry cannot fill the list, and players never push floor staff out', async () => {
    const k = signWaitlistSelfToken(ENTRY);
    for (let i = 0; i < 12; i += 1) {
      expect((await call(handler, { method: 'POST', body: body(i, { k }) })).statusCode).toBe(200);
    }
    expect(subs().filter((s) => s.waitlist_entry_id === ENTRY)).toHaveLength(3);
    expect(subs().some((s) => s.scope === 'floor_staff')).toBe(true);
    if (mod.trimSubscriptions) {
      const full = [
        ...Array.from({ length: 600 }, (_, i) => ({ scope: 'waitlist', waitlist_entry_id: `e${i}`, endpoint_hash: `p${i}` })),
        { scope: 'floor_staff', endpoint_hash: 'floor-oldest' },
      ];
      const kept = mod.trimSubscriptions(full);
      expect(kept).toHaveLength(500);
      expect(kept.some((s) => s.endpoint_hash === 'floor-oldest')).toBe(true);
    }
  });
});

describe('legitimate', () => {
  it('the holder\'s status link capability registers the device', async () => {
    const res = await call(handler, { method: 'POST', body: body(1, { k: signWaitlistSelfToken(ENTRY) }) });
    expect(res.statusCode).toBe(200);
    expect(subs().find((s) => s.waitlist_entry_id === ENTRY).endpoint).toBe(endpoint(1));
  });

  it('the entry\'s own signed-in account registers without a capability', async () => {
    const res = await call(handler, { method: 'POST', body: { ...body(2), waitlist_entry_id: ENTRY_ACCOUNT }, headers: { authorization: 'Bearer t-user-1' } });
    expect(res.statusCode).toBe(200);
  });

  it('floor staff still register with their session', async () => {
    const res = await call(handler, { method: 'POST', body: { scope: 'floor_staff', subscription: { endpoint: endpoint(9), keys: {} } }, headers: await staffHeader(FLOOR) });
    expect(res.statusCode).toBe(200);
    expect(subs().filter((s) => s.scope === 'floor_staff')).toHaveLength(2);
  });
});
