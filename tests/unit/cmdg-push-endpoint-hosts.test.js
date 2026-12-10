/**
 * Route audit 2026-12-10 (CMD-G). A browser Web Push subscription names the
 * address the server later posts a signed request to. POST
 * /api/notifications/push-subscribe stored any https address (an internal
 * one included) and POST /api/notifications/subscribe any text at all; the
 * sender posted to whatever was stored. Only the browser push services are
 * stored or posted to now (fcm.googleapis.com, updates.push.services.mozilla
 * .com, *.notify.windows.com, web.push.apple.com, *.push.apple.com).
 * Real handlers, real auth.js, in-memory database; the sender with a fake fetch.
 * Pre-fix run: CMDG_PRE=<copy of the tree before this lane>.
 */
import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg, routePath } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: pushSubscribe } = await import(routePath('pages/api/notifications/push-subscribe.js'));
const { default: subscribe } = await import(routePath('pages/api/notifications/subscribe.js'));
const sender = await import(routePath('src/lib/commander/webPushSender.js'));

const b64url = (buf) => Buffer.from(buf).toString('base64url');
function vapidPair() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const scalar = ecdh.getPrivateKey();
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(Buffer.concat([Buffer.alloc(32 - scalar.length), scalar])) };
}
function subscriberKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(crypto.randomBytes(16)) };
}

const FLOOR = staffRow('floor-a', 12, 'floor');
const BAD = [
  'https://169.254.169.254/latest/meta-data/',
  'https://10.0.0.5/hook',
  'https://[::1]/hook',
  'https://internal.example.invalid/hook',
  'https://fcm.googleapis.com.attacker.invalid/x',
  'https://fcm.googleapis.com:8443/fcm/send/x',
  'http://fcm.googleapis.com/fcm/send/x',
];
const GOOD = [
  'https://fcm.googleapis.com/fcm/send/abc',
  'https://updates.push.services.mozilla.com/wpush/v2/abc',
  'https://wns2-by3p.notify.windows.com/w/?token=abc',
  'https://web.push.apple.com/QabcD',
  'https://api.push.apple.com/3/device/abc',
];

beforeEach(() => {
  resetCmdg({
    commander_staff: [FLOOR],
    commander_venue_settings: [{ venue_id: 12, desk_customization: { tc_config: { push_subscriptions: [] } } }],
    commander_push_subscriptions: [],
  });
  harness.db.users['tok-player'] = { id: 'player-1' };
});

const floorSub = async (endpoint) => call(pushSubscribe, { method: 'POST', headers: await staffHeader(FLOOR), body: { scope: 'floor_staff', subscription: { endpoint, keys: { p256dh: 'p', auth: 'a' } } } });
const playerSub = async (body) => call(subscribe, { method: 'POST', headers: { authorization: 'Bearer tok-player' }, body });
const stored = () => harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.push_subscriptions;

describe('POST /api/notifications/push-subscribe', () => {
  for (const endpoint of BAD) {
    it(`restricted: ${endpoint} is not stored`, async () => {
      const res = await floorSub(endpoint);
      expect(res.statusCode).toBe(400);
      expect(stored()).toEqual([]);
    });
  }
  for (const endpoint of GOOD) {
    it(`allowed: ${endpoint} is stored`, async () => {
      const res = await floorSub(endpoint);
      expect(res.statusCode).toBe(200);
      expect(stored()[0].endpoint).toBe(endpoint);
    });
  }
});

describe('POST /api/notifications/subscribe', () => {
  it('restricted: an internal address is not stored', async () => {
    const res = await playerSub({ subscription: { endpoint: 'https://169.254.169.254/latest/meta-data/', keys: {} } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_push_subscriptions).toEqual([]);
  });

  it('restricted: an address sent as a OneSignal player id is not stored', async () => {
    const res = await playerSub({ onesignal_player_id: 'https://10.0.0.5/hook' });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_push_subscriptions).toEqual([]);
  });

  it('allowed: a browser subscription and a OneSignal id are stored', async () => {
    expect((await playerSub({ subscription: { endpoint: GOOD[0], keys: {} } })).statusCode).toBe(201);
    expect((await playerSub({ onesignal_player_id: '1b2c3d4e-0000-4000-8000-000000000001' })).statusCode).toBe(201);
    expect(harness.db.tables.commander_push_subscriptions).toHaveLength(2);
  });
});

describe('the sender posts only to a browser push service', () => {
  const vapid = vapidPair();
  const env = { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey };

  it('restricted: an address stored before this change is never fetched', async () => {
    const fetchImpl = vi.fn(async () => ({ status: 201, ok: true }));
    const res = await sender.sendWebPushNotification({ endpoint: BAD[0], keys: subscriberKeys() }, { title: 'x' }, { env, fetchImpl });
    expect(res.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('allowed: a browser push address is posted to', async () => {
    const fetchImpl = vi.fn(async () => ({ status: 201, ok: true }));
    await sender.sendWebPushNotification({ endpoint: GOOD[0], keys: subscriberKeys() }, { title: 'x' }, { env, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
