/**
 * LAW (2026-12-19, owner direction: Twilio restored, the interim provider
 * removed): /api/commander/verify-sms mints its own 6-digit code and texts it
 * through the vendored sendSMS, which reaches Twilio through the World Hub's
 * signed commander-sms relay (Commander holds no Twilio credentials).
 *
 *  - the code is texted to the requested number through the relay, with a
 *    relay ticket the World Hub can verify;
 *  - the returned token verifies with that code and refuses any other;
 *  - with no SMS transport the route answers 503 and sends nothing;
 *  - no host other than the relay is ever called.
 * Real handler and real vendored twilio.js; only the network is stubbed.
 */
import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';
import { createRelayStub, useRelayEnv, RELAY_URL } from './helpers/smsRelayStub';

const relay = createRelayStub();
const fetchSpy = vi.fn(relay.fetch);
vi.stubGlobal('fetch', fetchSpy);
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { auth: {}, read: {}, write: {} } }));

useRelayEnv();
process.env.COMMANDER_SMS_HMAC_SECRET = 'sms-relay-law-secret';

const { default: handler } = await import('../../pages/api/commander/verify-sms.js');

beforeEach(() => {
  relay.reset();
  fetchSpy.mockClear();
  harness.reset({});
  installPinLimiter(harness.db);
});

const send = (phone) => call(handler, { method: 'POST', body: { action: 'send', phone }, headers: { 'x-real-ip': '198.51.100.61' } });
const verify = (phone, code, hash) => call(handler, { method: 'POST', body: { action: 'verify', phone, code, hash } });

describe('LAW: verification codes are texted through Twilio via the World Hub relay', () => {
  it('texts a 6-digit code to the number through the signed relay and the token verifies with it', async () => {
    const res = await send('(512) 555-0142');
    expect(res.statusCode).toBe(200);
    expect(relay.texts).toHaveLength(1);
    expect(relay.texts[0].to).toBe('+15125550142');
    const code = relay.lastCode();
    expect(code).toMatch(/^\d{6}$/);
    expect(res.body.hash).toMatch(/^\d{10,16}\.[0-9a-f]{64}\.[0-9a-f]{64}$/);
    expect(JSON.stringify(res.body)).not.toContain(code);

    // The ticket is the World Hub's r1 relay ticket over this exact payload.
    const call0 = fetchSpy.mock.calls[0];
    expect(call0[0]).toBe(RELAY_URL);
    const payload = JSON.parse(call0[1].body).payload;
    const [, ts, mac] = /^r1\.(\d+)\.([0-9a-f]{64})$/.exec(relay.tickets[0]);
    const digest = crypto.createHash('sha256').update(payload).digest('hex');
    const expected = crypto.createHmac('sha256', 'relay-test-secret').update(`commander-sms|${ts}|${digest}`).digest('hex');
    expect(mac).toBe(expected);

    const ok = await verify('+15125550142', code, res.body.hash);
    expect(ok.statusCode).toBe(200);
    expect(ok.body.valid).toBe(true);
    expect(typeof ok.body.phone_proof).toBe('string');

    const wrong = String((Number(code) + 1) % 1000000).padStart(6, '0');
    const bad = await verify('+15125550142', wrong, res.body.hash);
    expect(bad.statusCode).toBe(400);
    expect(bad.body.valid).toBe(false);
    expect(bad.body.phone_proof).toBeUndefined();

    const otherPhone = await verify('+15125550143', code, res.body.hash);
    expect(otherPhone.statusCode).toBe(400);
  });

  it('with no SMS transport the route answers 503 and sends nothing', async () => {
    const saved = process.env.SUPABASE_JWT_SECRET;
    process.env.SUPABASE_JWT_SECRET = '';
    try {
      const res = await send('+15125550142');
      expect(res.statusCode).toBe(503);
      expect(res.body.hash).toBeUndefined();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      process.env.SUPABASE_JWT_SECRET = saved;
    }
  });

  it('no host other than the World Hub relay is ever called', async () => {
    for (let i = 0; i < 3; i += 1) await send(`+1512555016${i}`);
    expect(relay.texts).toHaveLength(3);
    expect(relay.others).toEqual([]);
    for (const [url] of fetchSpy.mock.calls) expect(url).toBe(RELAY_URL);
  });

  it('the route source mints its own code, uses the vendored sendSMS and names no other provider', () => {
    const src = readFileSync(new URL('../../pages/api/commander/verify-sms.js', import.meta.url), 'utf8');
    expect(src).toMatch(/crypto\.randomInt\(100000, 1000000\)/);
    expect(src).toMatch(/from '\.\.\/\.\.\/\.\.\/src\/lib\/commander\/twilio'/);
    expect(src).toMatch(/sendSMS\(formattedPhone/);
    expect(src).not.toMatch(/api\.[a-z]+\.dev|_API_KEY/);
  });
});
