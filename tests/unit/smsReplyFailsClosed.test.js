vi.mock('../../src/lib/commander/venuePush', () => ({ sendVenuePush: vi.fn(async () => {}) }));
/** Real RSA-signed bytes, tenant binding, preserved commands, and retry ownership. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { createMemoryDb, mockRes } from './helpers/memoryDb';
const state = { db: null };
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.db.client }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
import inbound, { processInbound } from '../../pages/api/webhooks/prelude/inbound';
import { sendVenuePush } from '../../src/lib/commander/venuePush';
import webReply from '../../pages/api/webhooks/prelude/waitlist-reply';
import retired from '../../pages/api/waitlist/sms-reply';
const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const phone = '+15125550100';
let sequence = 0;
async function post(text, { handler = webReply, id = 'im_' + (++sequence), to = '+15125559999', from = phone, signature = true } = {}) {
  const event = { id: 'evt_' + sequence, type: 'inbound.message.received', payload: { message_id: id, channel: 'sms', from, to, content: { text } } };
  const raw = Buffer.from(JSON.stringify(event));
  const sig = crypto.sign('sha256', raw, { key: pair.privateKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_MAX_SIGN }).toString('base64url');
  const req = Readable.from([raw]); Object.assign(req, { method: 'POST', headers: { 'x-webhook-signature': signature ? 'rsassa-pss-sha256=' + sig : 'bad' }, socket: {} });
  const res = mockRes(); await handler(req, res); return res;
}
const row = (venue_id = 42) => ({ id: 'w-' + venue_id, venue_id, status: 'waiting', player_phone: phone, game_type: 'nlh', stakes: '1/2', signup_method: 'web', notes: '', pass_count: 0, created_at: '2026-12-13T00:00:00Z', estimated_wait_minutes: 5, hold_expires_at: '2099-01-01T00:00:00Z', arrival_extension_used: false, checked_in_at: null });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'unit-service');
  vi.stubEnv('PRELUDE_API_KEY', 'unit-api');
  vi.stubEnv('PRELUDE_WEBHOOK_PUBLIC_KEY', pair.publicKey.export({ type: 'spki', format: 'pem' }));
  vi.stubEnv('PRELUDE_INBOUND_VENUE_MAP', JSON.stringify({ '+15125559999': 42 }));
  state.db = createMemoryDb({ commander_waitlist: [row(), row(99)] });
  state.db.uniqueKeys = { commander_sms_inbound_receipts: ['message_id'] };
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'msg_reply' }) })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Prelude command authorization and ownership', () => {
  it('refuses unsigned bytes and missing key before any database write', async () => {
    expect((await post('CANCEL', { signature: false })).statusCode).toBe(403);
    vi.stubEnv('PRELUDE_WEBHOOK_PUBLIC_KEY', '');
    expect((await post('CANCEL')).statusCode).toBe(503);
    expect(state.db.writes).toHaveLength(0);
  });
  it('requires an explicit receiving-number binding and never guesses from sender', async () => {
    expect((await post('CANCEL', { to: '+15125558888' })).statusCode).toBe(503);
    expect(state.db.writes).toHaveLength(0);
  });
  it('matches full E164 identity, keeping identical local digits in another country untouched', async () => {
    state.db.tables.commander_waitlist[0].player_phone = '+445125550100';
    const res = await post('CANCEL');
    expect(res.statusCode).toBe(200);
    expect(state.db.tables.commander_waitlist[0].status).toBe('waiting');
    expect(JSON.parse(fetch.mock.calls[0][1].body).text).toContain('No Active');
  });
  it('retires the old callback permanently with no action', async () => {
    const res = mockRes(); await retired({ method: 'POST', body: { phone, message: 'CANCEL' } }, res);
    expect(res.statusCode).toBe(410); expect(state.db.writes).toHaveLength(0);
  });
  for (const [text, field, value] of [['YES', 'signup_method', 'checked_in'], ['CANCEL', 'status', 'removed'], ['15', 'arrival_extension_used', true]]) {
    it('preserves ' + text + ' within only the bound room', async () => {
      const res = await post(text); expect(res.body.outcome).toBe('replied');
      expect(state.db.tables.commander_waitlist[0][field]).toBe(value);
      expect(state.db.tables.commander_waitlist[1]).toEqual(row(99));
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ to: phone, reply_to: expect.stringMatching(/^im_/), text: expect.any(String) });
    });
  }
  it('does not apply the 15-minute extension twice for a new inbound message', async () => {
    await post('15'); await post('15');
    expect(state.db.tables.commander_waitlist[0].hold_expires_at).toBe('2099-01-01T00:15:00.000Z');
    expect(state.db.tables.commander_waitlist[0].estimated_wait_minutes).toBe(5);
    expect(JSON.parse(fetch.mock.calls[1][1].body).text).toContain('Already Applied');
  });
  for (const status of ['waiting', 'called']) it('extends the authoritative ' + status + ' deadline exactly once', async () => {
    const entry = state.db.tables.commander_waitlist[0];
    Object.assign(entry, { status, last_called_at: '2098-12-31T23:55:00Z', call_count: 2, call_expires_at: '2099-01-01T00:00:00Z' });
    const column = status === 'called' ? 'call_expires_at' : 'hold_expires_at';
    await post('15');
    expect(entry[column]).toBe('2099-01-01T00:15:00.000Z');
    expect(entry.arrival_extension_used).toBe(true);
    expect(entry.estimated_wait_minutes).toBe(5);
    await post('15');
    expect(entry[column]).toBe('2099-01-01T00:15:00.000Z');
  });
  for (const unavailable of ['no deadline', 'checked in']) it('does not fabricate an extension for ' + unavailable, async () => {
    const entry = state.db.tables.commander_waitlist[0];
    if (unavailable === 'no deadline') entry.hold_expires_at = null;
    else entry.checked_in_at = '2026-12-13T00:01:00Z';
    await post('15');
    expect(entry.arrival_extension_used).toBe(false);
    expect(JSON.parse(fetch.mock.calls[0][1].body).text).toContain('No Arrival Hold');
  });
  it('honors the persisted extension flag even when the notes marker is absent', async () => {
    const entry = state.db.tables.commander_waitlist[0];
    entry.arrival_extension_used = true;
    await post('15');
    expect(entry.hold_expires_at).toBe('2099-01-01T00:00:00Z');
    expect(JSON.parse(fetch.mock.calls[0][1].body).text).toContain('Already Applied');
  });
  it('rejects an extension of a waiting hold changed after the message snapshot', async () => {
    const entry = state.db.tables.commander_waitlist[0];
    const originalFrom = state.db.client.from;
    state.db.client.from = table => {
      const query = originalFrom(table);
      if (table === 'commander_waitlist') {
        const update = query.update;
        query.update = values => { entry.hold_expires_at = '2099-01-01T00:30:00Z'; return update(values); };
      }
      return query;
    };
    expect((await post('15')).statusCode).toBe(503);
    expect(entry.hold_expires_at).toBe('2099-01-01T00:30:00Z');
    expect(entry.arrival_extension_used).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  for (const [handler, text] of [[inbound, '1'], [inbound, '2'], [inbound, 'LEAVE'], [webReply, 'YES'], [webReply, '15'], [webReply, 'CANCEL']]) {
    it('rejects a delayed ' + text + ' after the same entry was recalled', async () => {
      const entry = state.db.tables.commander_waitlist[0];
      Object.assign(entry, { status: 'called', last_called_at: '2098-12-31T23:55:00Z', call_count: 2, call_expires_at: '2099-01-01T00:00:00Z' });
      const originalFrom = state.db.client.from;
      state.db.client.from = table => {
        const query = originalFrom(table);
        if (table === 'commander_waitlist') {
          const update = query.update;
          query.update = values => {
            Object.assign(entry, { last_called_at: '2099-01-01T00:01:00Z', call_count: 3, call_expires_at: '2099-01-01T00:06:00Z' });
            return update(values);
          };
        }
        return query;
      };
      const res = await post(text, { handler });
      expect(res.statusCode).toBe(503);
      expect(entry.status).toBe('called');
      expect(entry.notes).toBe('');
      expect(entry.pass_count).toBe(0);
      expect(entry.arrival_extension_used).toBe(false);
      expect(entry.call_expires_at).toBe('2099-01-01T00:06:00Z');
      expect(fetch).not.toHaveBeenCalled();
    });
  }
  it('does not replay a completed command through the other callback protocol', async () => {
    await post('2', { handler: inbound, id: 'im_shared' });
    const duplicate = await post('CANCEL', { id: 'im_shared' });
    expect(duplicate.body.duplicate).toBe(true); expect(fetch).toHaveBeenCalledTimes(1);
    expect(state.db.tables.commander_waitlist[0].pass_count).toBe(1);
    expect(state.db.tables.commander_waitlist[0].status).toBe('waiting');
  });
  it('retains unknown provider acknowledgments and never resends or reapplies on retry', async () => {
    fetch.mockRejectedValue(new Error('network lost'));
    expect((await post('2', { handler: inbound, id: 'im_unknown' })).body.outcome).toBe('reply_unknown');
    await post('2', { handler: inbound, id: 'im_unknown' });
    expect(fetch).toHaveBeenCalledTimes(1); expect(state.db.tables.commander_waitlist[0].pass_count).toBe(1);
    expect(state.db.tables.commander_sms_inbound_receipts[0].state).toBe('reply_unknown');
  });
  it('never performs a command if durable ownership storage fails', async () => {
    state.db.failTables.commander_sms_inbound_receipts = true;
    expect((await post('CANCEL')).statusCode).toBe(503);
    expect(state.db.tables.commander_waitlist[0].status).toBe('waiting'); expect(fetch).not.toHaveBeenCalled();
  });
  it('publishes the committed waitlist before waiting for the provider reply', async () => {
    await post('YES');
    expect(sendVenuePush).toHaveBeenCalledWith(42, ['waitlist']);
    expect(sendVenuePush.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0]);
  });
  it('uses a snapshot compare-and-set for concurrent different-message PASS actions', async () => {
    const context = { supabase: state.db.client, venueId: 42, fromPhone: phone, bodyText: '2' };
    const outcomes = await Promise.allSettled([processInbound(context), processInbound(context)]);
    expect(outcomes.filter(x => x.status === 'fulfilled')).toHaveLength(1);
    expect(state.db.tables.commander_waitlist[0].pass_count).toBe(1);
  });
  for (const status of ['waiting', 'called']) it('does not revive expired ' + status + ' entries', async () => {
    state.db.tables.commander_waitlist[0].status = status;
    state.db.tables.commander_waitlist[0][status === 'called' ? 'call_expires_at' : 'hold_expires_at'] = '2000-01-01T00:00:00Z';
    await post('YES');
    expect(state.db.tables.commander_waitlist[0].signup_method).toBe('web');
    expect(JSON.parse(fetch.mock.calls[0][1].body).text).toContain('No Active');
  });
  it('allows a new STATUS and CANCEL after an original message outcome is unknown', async () => {
    state.db.tables.commander_sms_inbound_receipts = [{ message_id: 'im_old', event_id: 'evt_old', venue_id: 42, state: 'action_unknown' }];
    expect((await post('STATUS', { id: 'im_newstatus' })).body.outcome).toBe('replied');
    expect((await post('CANCEL', { id: 'im_newcancel' })).body.outcome).toBe('replied');
    expect(state.db.tables.commander_waitlist[0].status).toBe('removed');
    expect((await post('2', { handler: inbound, id: 'im_old' })).body.duplicate).toBe(true);
  });
  for (const text of ['1', 'STATUS', 'LEAVE']) it('preserves general inbound ' + text, async () => {
    expect((await post(text, { handler: inbound })).body.outcome).toBe('replied');
    expect(state.db.tables.commander_waitlist[1]).toEqual(row(99));
  });
});
