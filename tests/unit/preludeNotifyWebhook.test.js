import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'stream';
import { constants, generateKeyPairSync, sign } from 'crypto';
import { createMemoryDb, mockRes } from './helpers/memoryDb';
const state = vi.hoisted(() => ({ db: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.db.client }));
import handler from '../../pages/api/webhooks/prelude/notify';
import { recordSeatSms } from '../../src/lib/commander/waitlistCallDelivery';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const notice = { id: '00000000-0000-4000-8000-000000000001', channel: 'sms', status: 'pending', venue_id: 12,
  metadata: { attempt: 'original', sms_outcome: 'pending', private_context: 'preserved' } };
async function post(event, { wrongSignature = false } = {}) {
  const raw = Buffer.from(JSON.stringify(event));
  const signature = sign('sha256', raw, { key: privateKey, padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: constants.RSA_PSS_SALTLEN_MAX_SIGN }).toString('base64url');
  const req = Readable.from([raw]);
  req.method = 'POST';
  req.headers = { 'x-webhook-signature': 'rsassa-pss-sha256=' + (wrongSignature ? 'notvalid' : signature) };
  const res = mockRes();
  await handler(req, res);
  return res;
}
const delivered = { id: 'evt_delivery', type: 'transactional.message.delivered', created_at: '2026-12-13T06:00:00Z',
  payload: { message_id: 'tx_1', correlation_id: 'original', channel: 'sms' } };
beforeEach(() => {
  vi.stubEnv('PRELUDE_WEBHOOK_PUBLIC_KEY', publicKey.export({ type: 'spki', format: 'pem' }));
  vi.stubEnv('PRELUDE_API_KEY', 'test-key'); vi.stubEnv('PRELUDE_NOTIFY_TEMPLATE_ID', 'template_test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key');
  state.db = createMemoryDb({ commander_notifications: [{ ...notice, metadata: { ...notice.metadata } }] });
  state.db.rpcHandlers.commander_record_prelude_receipt = () => ({ data: { success: true, recorded: true } });
  state.db.rpcHandlers.commander_record_prelude_suppression = () => ({ data: { success: true } });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Prelude receipt request wiring', () => {
  it('rejects missing configuration and invalid signatures before any persistence', async () => {
    expect((await post(delivered, { wrongSignature: true })).statusCode).toBe(403);
    vi.stubEnv('PRELUDE_WEBHOOK_PUBLIC_KEY', '');
    expect((await post(delivered)).statusCode).toBe(503);
    expect(state.db.writes).toHaveLength(0);
  });
  it('matches only the original correlation, preserves metadata and ignores duplicate/older failed attempts', async () => {
    expect((await post(delivered)).statusCode).toBe(200);
    expect(state.db.tables.commander_notifications[0]).toMatchObject({ status: 'delivered',
      metadata: { message_sid: 'tx_1', private_context: 'preserved', sms_outcome: 'delivered', retryable: false } });
    const writes = state.db.writes.length;
    expect((await post(delivered)).statusCode).toBe(200);
    expect((await post({ ...delivered, id: 'evt_earlier', type: 'transactional.message.failed', created_at: '2026-12-13T05:59:00Z', payload: { ...delivered.payload, reason: 'network' } })).statusCode).toBe(200);
    expect(state.db.writes).toHaveLength(writes);
  });
  it('does not update unrelated notification records and retries database failure', async () => {
    expect((await post({ ...delivered, payload: { message_id: 'tx_other', correlation_id: 'other' } })).statusCode).toBe(200);
    expect(state.db.writes).toHaveLength(0);
    state.db.failTables.commander_notifications = true;
    expect((await post(delivered)).statusCode).toBe(500);
  });
  it('records carrier facts for messages without a staff notice and fails visibly on receipt persistence errors', async () => {
    state.db.tables.commander_notifications = [];
    expect((await post(delivered)).statusCode).toBe(200);
    expect(state.db.rpcCalls).toContainEqual({ fn: 'commander_record_prelude_receipt', args: { p_event: delivered } });
    state.db.rpcHandlers.commander_record_prelude_receipt = () => ({ data: null, error: { code: 'offline' } });
    expect((await post(delivered)).statusCode).toBe(500);
  });
  it.each([['marketing.subscription.stop', { from: '+12025550108' }, 'opt_out'], ['marketing.subscription.carrier_disconnect', { phone_number: '+12025550108' }, 'carrier_disconnect']])('signed %s persists canonical suppression before acknowledgment', async (type, payload, reason) => {
    expect((await post({ id: 'evt_stop', type, payload, created_at: delivered.created_at })).statusCode).toBe(200);
    expect(state.db.rpcCalls).toContainEqual({ fn: 'commander_record_prelude_suppression', args: { p_phone: '+12025550108', p_reason: reason, p_message: 'evt_stop' } });
  });
  it('an attempt replaced after the callback read cannot receive the old callback update', async () => {
    const originalFrom = state.db.client.from;
    state.db.client.from = name => {
      const builder = originalFrom(name);
      const update = builder.update;
      builder.update = values => {
        state.db.tables.commander_notifications[0].metadata = { attempt: 'new-attempt', sms_outcome: 'pending' };
        return update(values);
      };
      return builder;
    };
    expect((await post(delivered)).statusCode).toBe(503);
    expect(state.db.tables.commander_notifications[0]).toMatchObject({ status: 'pending', metadata: { attempt: 'new-attempt', sms_outcome: 'pending' } });
  });
  it('a callback received before the send response is never overwritten by its acknowledgment', async () => {
    state.db = createMemoryDb();
    state.db.rpcHandlers.commander_record_prelude_receipt = () => ({ data: { success: true, recorded: true } });
    state.db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: false });
    vi.stubGlobal('fetch', vi.fn(async () => {
      const row = state.db.tables.commander_notifications[0];
      expect((await post({ ...delivered, payload: { ...delivered.payload, correlation_id: row.metadata.attempt } })).statusCode).toBe(200);
      return new Response(JSON.stringify({ id: 'tx_1' }));
    }));
    const entry = { id: 'wait1', venue_id: 12, player_phone: '+12025550108', last_called_at: '2026-12-13T05:59:00Z', call_count: 1 };
    expect(await recordSeatSms(state.db.client, entry, { message: 'Seat Ready', enabled: true })).toBe('sent');
    expect(state.db.tables.commander_notifications[0]).toMatchObject({ status: 'delivered', metadata: { sms_outcome: 'delivered', message_sid: 'tx_1' } });
  });
});
