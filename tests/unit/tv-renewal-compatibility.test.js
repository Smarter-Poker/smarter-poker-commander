import { beforeEach, expect, it, vi } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
const dc = await import('../../src/lib/commander/deviceCredential');
const { default: renew } = await import('../../pages/api/displays/renew-credential');
const token = (age = 179) => dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-renew', pairing_id: 'original-pair', version: 0, issued_at: Date.now() - age * 86400000 });
const send = bearer => call(renew, { method: 'POST', headers: { 'x-device-credential': bearer }, body: { device_id: 'tv-renew' } });
beforeEach(() => harness.reset({ commander_venue_settings: [], commander_table_displays: [{ id: 'display', venue_id: 12, device_id: 'tv-renew', config: { pairing_id: 'original-pair', rotation_deg: 90 } }] }));
function afterRegisteredRead(action) {
  const from = harness.db.client.from;
  harness.db.client.from = name => {
    const query = from(name);
    if (name === 'commander_table_displays') {
      const read = query.maybeSingle;
      query.maybeSingle = async () => { const result = await read(); action(); return result; };
    }
    return query;
  };
}
it('preserves the original credential after a lost renewal acknowledgement and leaves saved config untouched', async () => {
  const original = token();
  const first = await send(original);
  expect(first.statusCode).toBe(200);
  expect(dc.parseDeviceCredential(first.body.data.device_credential).credential.pairing_id).toBe('original-pair');
  expect((await dc.checkDeviceCredential(original, harness.client())).error).toBeUndefined();
  const repeated = await send(original);
  expect(repeated.statusCode).toBe(200);
  expect(dc.parseDeviceCredential(repeated.body.data.device_credential).credential.pairing_id).toBe('original-pair');
  expect(harness.db.tables.commander_table_displays[0].config).toEqual({ pairing_id: 'original-pair', rotation_deg: 90 });
  expect(harness.db.writes).toHaveLength(0);
});
it('reports not due outside seven days without rotating or revoking anything', async () => {
  const result = await send(token(155));
  expect(result.statusCode).toBe(200);
  expect(result.body.data).toMatchObject({ renewed: false, reason: 'not_due' });
  expect(result.body.data.device_credential).toBeUndefined();
  expect(harness.db.writes).toHaveLength(0);
});
it.each(['room', 'device'])('rejects %s revocation committed after initial authentication, without advancing issue time past a cutoff', async kind => {
  afterRegisteredRead(() => harness.db.tables.commander_venue_settings.push({ venue_id: 12, desk_customization: { tc_config: kind === 'room' ? { device_credential_version: 1 } : { revoked_device_ids: { 'tv-renew': new Date(Date.now() + 1000).toISOString() } } } }));
  const result = await send(token());
  expect(result.statusCode).toBe(401);
  expect(result.body.data?.device_credential).toBeUndefined();
  expect(harness.db.writes).toHaveLength(0);
});
it('cannot overwrite a newer staff display configuration', async () => {
  afterRegisteredRead(() => { harness.db.tables.commander_table_displays[0].config = { pairing_id: 'original-pair', rotation_deg: 270, staff_update: true }; });
  expect((await send(token())).statusCode).toBe(200);
  expect(harness.db.tables.commander_table_displays[0].config).toEqual({ pairing_id: 'original-pair', rotation_deg: 270, staff_update: true });
  expect(harness.db.writes).toHaveLength(0);
});
it('still refuses expired credentials and removed devices', async () => {
  expect((await send(token(181))).statusCode).toBe(401);
  harness.db.tables.commander_table_displays = [];
  expect((await send(token())).statusCode).toBe(404);
});
it('reports unavailable rather than not-due when the final near-expiry revocation read fails', async () => {
  const from = harness.db.client.from;
  let reads = 0;
  harness.db.client.from = name => {
    const query = from(name);
    if (name === 'commander_venue_settings') {
      const read = query.maybeSingle;
      query.maybeSingle = async () => ++reads === 3 ? { data: null, error: { message: 'final read unavailable' } } : read();
    }
    return query;
  };
  const result = await send(token());
  expect(result.statusCode).toBe(503);
  expect(result.body.error.code).toBe('DEVICE_CHECK_UNAVAILABLE');
  expect(result.body.data?.device_credential).toBeUndefined();
  expect(harness.db.writes).toHaveLength(0);
});
