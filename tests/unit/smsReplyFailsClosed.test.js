/**
 * F3.7 (2026-12-08): the SMS reply webhook refuses when it cannot verify the
 * sender. With TWILIO_AUTH_TOKEN unset it used to skip the signature check and
 * act on any JSON body.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import { createMemoryDb, mockRes } from './helpers/memoryDb';

const state = { db: null };
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => new Proxy({}, { get: (_t, prop) => state.db.client[prop] }),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));

const URL = 'https://commander.smarter.poker/api/commander/waitlist/sms-reply';
const sign = (token, params) => crypto.createHmac('sha1', token)
  .update(URL + Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], ''))
  .digest('base64');

async function post(body, headers = {}) {
  const { default: handler } = await import('../../pages/api/waitlist/sms-reply.js');
  const res = mockRes();
  await handler({ method: 'POST', url: '/api/commander/waitlist/sms-reply', headers: { host: 'commander.smarter.poker', 'x-forwarded-proto': 'https', ...headers }, socket: {}, body }, res);
  return res;
}

const saved = process.env.TWILIO_AUTH_TOKEN;
beforeEach(() => {
  vi.resetModules();
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  state.db = createMemoryDb({
    commander_waitlist: [{ id: 'w-1', venue_id: 42, status: 'waiting', player_phone: '5125550100', phone: '5125550100', source: 'web', notes: '' }],
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (saved === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = saved;
  vi.restoreAllMocks();
});

describe('restricted', () => {
  it('with no Twilio token, an unsigned JSON caller is refused and no waitlist row changes', async () => {
    delete process.env.TWILIO_AUTH_TOKEN;
    const res = await post({ phone: '5125550100', message: 'CANCEL' });
    expect(res.statusCode).toBe(500);
    expect(res.body.error.code).toBe('WEBHOOK_NOT_CONFIGURED');
    expect(state.db.writes).toHaveLength(0);
    expect(state.db.tables.commander_waitlist[0].status).toBe('waiting');
  });

  it('with a token, a missing or wrong signature is refused', async () => {
    process.env.TWILIO_AUTH_TOKEN = 'twilio-test-token';
    const params = { From: '+15125550100', Body: 'CANCEL' };
    expect((await post(params)).statusCode).toBe(403);
    expect((await post(params, { 'x-twilio-signature': sign('some-other-token', params) })).statusCode).toBe(403);
    expect(state.db.writes).toHaveLength(0);
  });
});

describe('legitimate', () => {
  it('a correctly signed Twilio request gets past the signature gate', async () => {
    process.env.TWILIO_AUTH_TOKEN = 'twilio-test-token';
    const params = { From: '+15125550100', Body: 'STATUS', MessageSid: 'SM1' };
    const res = await post(params, { 'x-twilio-signature': sign('twilio-test-token', params) });
    expect([401, 403, 500]).not.toContain(res.statusCode);
    expect(String(res.headers['content-type'])).toMatch(/text\/xml/);
  });
});
