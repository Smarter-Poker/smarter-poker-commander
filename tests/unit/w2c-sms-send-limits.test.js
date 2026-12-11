/**
 * Wave 2 (2026-12-08): POST /api/commander/verify-sms {action:'send'} sends a
 * paid text to any number for an anonymous caller, limited only by counters in
 * one server instance's memory. The limits are now also counted in the
 * database and a limiter that cannot answer refuses.
 * Real handler; Prelude and the in-memory limiter are stubbed; the database
 * limiter is emulated.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';

const sent = [];
const signals = [];
// Prelude Verify is the only provider (2026-12-11); its endpoint is stubbed.
vi.stubGlobal('fetch', vi.fn(async (url, init) => {
  const body = JSON.parse(init.body);
  sent.push(body.target.value);
  signals.push(body.signals || null);
  return { ok: true, status: 200, json: async () => ({ id: 'vf_1', status: 'success' }) };
}));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
// The per-instance limiter is waved through: this test is about what remains
// when it is not there (a fresh instance, another instance, after a deploy).
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { auth: {}, read: {}, write: {} } }));

process.env.PRELUDE_API_KEY = 'prelude-test-key';
process.env.COMMANDER_SMS_HMAC_SECRET = 'sms-test-secret';

const { default: handler } = await import(process.env.W2C_SMS || '../../pages/api/commander/verify-sms.js');

let limiter;
beforeEach(() => {
  sent.length = 0;
  signals.length = 0;
  harness.reset({});
  limiter = installPinLimiter(harness.db);
});

const send = (phone, ip = '198.51.100.7') => call(handler, { method: 'POST', body: { action: 'send', phone }, headers: { 'x-forwarded-for': ip } });

describe('restricted', () => {
  it('a fourth text to one number inside ten minutes is refused, whichever instance is asked', async () => {
    for (let i = 0; i < 3; i += 1) expect((await send('+15125550100', `198.51.100.${i}`)).statusCode).toBe(200);
    const res = await send('+15125550100', '198.51.100.99');
    expect(res.statusCode).toBe(429);
    expect(sent).toHaveLength(3);
  });

  it('one address cannot walk a range of numbers', async () => {
    let refused = 0;
    for (let i = 0; i < 40; i += 1) {
      const res = await send(`+1512555${String(1000 + i)}`);
      if (res.statusCode === 429) refused += 1;
    }
    expect(sent).toHaveLength(10);
    expect(refused).toBe(30);
  });

  it('when the limiter cannot answer nothing is sent', async () => {
    limiter.down = true;
    const res = await send('+15125550100');
    expect(res.statusCode).toBe(503);
    expect(sent).toEqual([]);
  });
});

describe('legitimate', () => {
  it('a new registration gets its code and a verification token', async () => {
    const res = await send('+15125550100');
    expect(res.statusCode).toBe(200);
    expect(typeof res.body.hash).toBe('string');
    expect(sent).toEqual(['+15125550100']);
  });

  it('several staff phones registered from one room connection all get their codes', async () => {
    for (let i = 0; i < 6; i += 1) expect((await send(`+1512555020${i}`)).statusCode).toBe(200);
    expect(sent).toHaveLength(6);
  });
});
