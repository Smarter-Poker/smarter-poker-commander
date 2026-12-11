/**
 * Security lane X1 (2026-12-11): SMS pumping on the anonymous staff
 * registration code route, POST /api/commander/verify-sms {action:'send'}.
 * Before: any E.164 number (a Jamaican +1, a US premium-rate 900 number) got a
 * paid code, there was no daily or platform-wide ceiling, and without Prelude
 * the route fell back to Twilio. Now: allowed countries and line types, daily
 * caps, the platform-wide ceiling shared with the World Hub, Prelude only,
 * with the caller's address and user agent passed as anti-fraud signals.
 * Real handler; Prelude's endpoint and the database limiters are emulated.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';
import { checkSmsDestination, SMS_ALLOWED_COUNTRIES, SMS_GLOBAL_LIMITS } from '../../src/lib/commander/smsSendGuard';

const sent = [];
const bodies = [];
vi.stubGlobal('fetch', vi.fn(async (url, init) => {
  const body = JSON.parse(init.body);
  bodies.push(body);
  sent.push(body.target.value);
  return { ok: true, status: 200, json: async () => ({ id: 'vf_1', status: 'success' }) };
}));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { auth: {}, read: {}, write: {} } }));

process.env.PRELUDE_API_KEY = 'prelude-test-key';
process.env.COMMANDER_SMS_HMAC_SECRET = 'sms-test-secret';

const { default: handler } = await import('../../pages/api/commander/verify-sms.js');

let limiter;
beforeEach(() => {
  sent.length = 0;
  bodies.length = 0;
  harness.reset({});
  limiter = installPinLimiter(harness.db);
});

const send = (phone, headers = { 'x-real-ip': '198.51.100.7' }) =>
  call(handler, { method: 'POST', body: { action: 'send', phone }, headers });

describe('restricted', () => {
  it('pumping destinations are refused before anything is counted or sent', async () => {
    for (const phone of ['+18765551234', '+12684641234', '+19005551234', '+18005551234', '+2348012345678', '+919812345678']) {
      const res = await send(phone);
      expect(res.statusCode, phone).toBe(400);
    }
    expect(sent).toEqual([]);
    expect(limiter.rows.size).toBe(0);
    expect(limiter.strict.size).toBe(0);
  });

  it('the platform-wide hourly ceiling stops every caller once reached', async () => {
    const hour = SMS_GLOBAL_LIMITS.find((l) => l.windowSeconds === 3600);
    limiter.strict.set(hour.key, hour.limit);
    const res = await send('+15125550100');
    expect(res.statusCode).toBe(429);
    expect(sent).toEqual([]);
  });

  it('one number gets at most eight codes a day, across ten-minute windows', async () => {
    const now = Date.now();
    const spy = vi.spyOn(Date, 'now');
    let accepted = 0;
    for (let i = 0; i < 12; i += 1) {
      spy.mockReturnValue(now + i * 11 * 60_000);
      const res = await send('+15125550100', { 'x-real-ip': `198.51.100.${i}` });
      if (res.statusCode === 200) accepted += 1;
    }
    spy.mockRestore();
    expect(accepted).toBe(8);
  });

  it('the spoofable leftmost x-forwarded-for value is not the counted address', async () => {
    let refused = 0;
    for (let i = 0; i < 15; i += 1) {
      const res = await send(`+1512555${String(3000 + i)}`, { 'x-forwarded-for': `10.0.0.${i}, 203.0.113.50` });
      if (res.statusCode === 429) refused += 1;
    }
    expect(sent).toHaveLength(10);
    expect(refused).toBe(5);
  });

  it('without Prelude nothing is sent (no Twilio fallback)', async () => {
    const saved = process.env.PRELUDE_API_KEY;
    process.env.PRELUDE_API_KEY = '';
    try {
      const res = await send('+15125550100');
      expect(res.statusCode).toBe(503);
      expect(sent).toEqual([]);
    } finally {
      process.env.PRELUDE_API_KEY = saved;
    }
  });
});

describe('legitimate', () => {
  it('a US staff phone gets its code through Prelude with anti-fraud signals', async () => {
    const res = await send('+15125550100', { 'x-real-ip': '198.51.100.7', 'user-agent': 'UA/staff' });
    expect(res.statusCode).toBe(200);
    expect(bodies[0].signals).toEqual({ ip: '198.51.100.7', user_agent: 'UA/staff' });
    expect(bodies[0].options.code_size).toBe(6);
  });

  it('the allowlist keeps US and Canada and reads +1 by region', () => {
    expect(SMS_ALLOWED_COUNTRIES).toContain('US');
    expect(SMS_ALLOWED_COUNTRIES).toContain('CA');
    expect(checkSmsDestination('+16135550123').ok).toBe(true);
    expect(checkSmsDestination('+18765551234')).toMatchObject({ ok: false, reason: 'country' });
  });
});
