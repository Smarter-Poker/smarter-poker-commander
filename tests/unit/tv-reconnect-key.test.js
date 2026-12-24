/**
 * Paired TV reconnect key (2026-12-22): a stick that lost its stored credential
 * recovers the same registered display by itself, and never outlives the pairing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness } from './helpers/w2cHarness';
import { mockRes } from './helpers/memoryDb';
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
const dc = await import('../../src/lib/commander/deviceCredential');
const rk = await import('../../src/lib/commander/tvReconnect');
const { default: heartbeat } = await import('../../pages/api/displays/heartbeat');
const { default: deviceHeartbeat } = await import('../../pages/api/displays/[deviceId]/heartbeat');
const { default: reconnect } = await import('../../pages/api/displays/reconnect');

const VENUE = 12;
const DEVICE = 'tv-wall1';
const HOST = { host: 'commander.smarter.poker', 'x-forwarded-proto': 'https' };
const token = () => dc.signDeviceCredential({ kind: 'tv', venue_id: VENUE, device_id: DEVICE, version: 0, issued_at: Date.now() - 1000 });
const row = () => harness.db.tables.commander_table_displays.find((d) => d.device_id === DEVICE);

async function run(handler, { headers = {}, cookies = {}, body = {}, query = {} } = {}) {
  const res = mockRes();
  await handler({ method: 'POST', query, body, headers: { ...HOST, ...headers }, cookies, socket: { remoteAddress: '203.0.113.9' } }, res);
  return res;
}
function cookiesFrom(res) {
  const out = {};
  for (const line of [].concat(res.getHeader('Set-Cookie') || [])) {
    const [pair] = String(line).split(';');
    const at = pair.indexOf('=');
    out[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return out;
}
const beat = (cookies = {}, handler = heartbeat) => run(handler, {
  headers: { 'x-device-credential': token() }, cookies,
  body: { device_id: DEVICE, venue_id: VENUE, screen_ready: false }, query: { deviceId: DEVICE },
});

beforeEach(() => {
  harness.reset({
    commander_venue_settings: [],
    commander_table_displays: [{ id: 'row-1', venue_id: VENUE, device_id: DEVICE, device_name: 'Wall One', device_type: 'tv', display_mode: 'waitlist', rotation_screens: ['waitlist'], config: { rotation_deg: 90 }, last_heartbeat: null }],
  });
  harness.db.rpcHandlers.fn_commander_display_heartbeat_telemetry = (a) => {
    const hit = harness.db.tables.commander_table_displays.find((d) => d.device_id === a.p_device_id && Number(d.venue_id) === Number(a.p_venue_id));
    if (!hit) return { data: { found: false }, error: null };
    hit.config = { ...(hit.config || {}), telemetry: a.p_telemetry };
    hit.last_heartbeat = a.p_now;
    return { data: { found: true, config: hit.config }, error: null };
  };
});

describe('paired TV reconnect key', () => {
  it('the first heartbeat leaves a key on the stick and only its hash in the row', async () => {
    const res = await beat();
    expect(res.statusCode).toBe(200);
    const jar = cookiesFrom(res);
    const [name] = Object.keys(jar);
    expect(name.startsWith(rk.TV_RECONNECT_COOKIE_PREFIX)).toBe(true);
    const line = [].concat(res.getHeader('Set-Cookie'))[0];
    expect(line).toMatch(/HttpOnly/);
    expect(line).toMatch(/Secure/);
    expect(line).toMatch(/Domain=smarter\.poker/);
    const stored = row().config.telemetry.reconnect;
    expect(stored.h).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row())).not.toContain(jar[name].split('.')[1]);
    expect(row().config.rotation_deg).toBe(90);
  });

  it('a heartbeat that already carries the stored key issues nothing new, on either heartbeat route', async () => {
    const jar = cookiesFrom(await beat());
    const before = row().config.telemetry.reconnect.h;
    for (const handler of [heartbeat, deviceHeartbeat]) {
      const again = await beat(jar, handler);
      expect(again.statusCode).toBe(200);
      expect(again.getHeader('Set-Cookie')).toBeUndefined();
      expect(row().config.telemetry.reconnect.h).toBe(before);
    }
  });

  it('a stick with no credential left gets a working one for the same display', async () => {
    const jar = cookiesFrom(await beat());
    const res = await run(reconnect, { cookies: jar, body: { device_id: DEVICE } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ reconnected: true, device_id: DEVICE, venue_id: VENUE, device_name: 'Wall One', display_mode: 'waitlist' });
    const checked = await dc.checkDeviceCredential(res.body.data.device_credential, harness.client());
    expect(checked.error).toBeUndefined();
    expect(checked.device).toMatchObject({ kind: 'tv', device_id: DEVICE });
    const next = await run(heartbeat, { headers: { 'x-device-credential': res.body.data.device_credential }, cookies: jar, body: { device_id: DEVICE, venue_id: VENUE, screen_ready: false } });
    expect(next.statusCode).toBe(200);
  });

  it('refuses a missing key, a wrong key and a key for another device', async () => {
    const jar = cookiesFrom(await beat());
    const [name] = Object.keys(jar);
    expect((await run(reconnect, {})).statusCode).toBe(401);
    const forged = { [name]: `${VENUE}.${'A'.repeat(43)}` };
    expect((await run(reconnect, { cookies: forged })).statusCode).toBe(401);
    expect((await run(reconnect, { cookies: jar, body: { device_id: 'tv-other' } })).statusCode).toBe(401);
  });

  it('refuses after the room unpairs or removes the TV, and after a room-wide revocation', async () => {
    const jar = cookiesFrom(await beat());
    harness.db.tables.commander_venue_settings.push({ venue_id: VENUE, desk_customization: { tc_config: { revoked_device_ids: { [DEVICE]: new Date(Date.now() + 1000).toISOString() } } } });
    const unpaired = await run(reconnect, { cookies: jar });
    expect(unpaired.statusCode).toBe(401);
    expect(unpaired.body.data).toBeUndefined();

    harness.db.tables.commander_venue_settings = [];
    harness.db.tables.commander_table_displays = [];
    const removed = await run(reconnect, { cookies: jar });
    expect(removed.statusCode).toBe(401);
    expect(String([].concat(removed.getHeader('Set-Cookie'))[0])).toMatch(/Max-Age=0/);
  });

  it('a credential minted after a room-wide revocation carries the new version, and an older revocation of the id does not block it', async () => {
    harness.db.tables.commander_venue_settings.push({ venue_id: VENUE, desk_customization: { tc_config: { revoked_device_ids: { [DEVICE]: new Date(Date.now() - 60000).toISOString() } } } });
    const jar = cookiesFrom(await beat());
    const res = await run(reconnect, { cookies: jar });
    expect(res.statusCode).toBe(200);
    expect((await dc.checkDeviceCredential(res.body.data.device_credential, harness.client())).error).toBeUndefined();
  });

  it('answers unavailable, not unpaired, when the room state cannot be read', async () => {
    const jar = cookiesFrom(await beat());
    const from = harness.db.client.from;
    harness.db.client.from = (name) => {
      const query = from(name);
      if (name === 'commander_venue_settings') query.maybeSingle = async () => ({ data: null, error: { message: 'unavailable' } });
      return query;
    };
    const res = await run(reconnect, { cookies: jar });
    expect(res.statusCode).toBe(503);
  });

  it('staff copies of a display row do not carry the stored hash', () => {
    const config = { rotation_deg: 0, telemetry: { fps: 60, reconnect: { h: 'a'.repeat(64), at: new Date().toISOString() } } };
    expect(rk.withoutReconnect(config)).toEqual({ rotation_deg: 0, telemetry: { fps: 60 } });
    expect(config.telemetry.reconnect).toBeDefined();
  });
});
