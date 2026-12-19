/**
 * Security lane X1 (2026-12-11): SMS pumping on the anonymous staff
 * registration code route, POST /api/commander/verify-sms {action:'send'}.
 * Before: any E.164 number (a Jamaican +1, a US premium-rate 900 number) got a
 * paid code and there was no daily or platform-wide ceiling. Now: allowed
 * countries and line types, daily caps and the platform-wide ceiling shared
 * with the World Hub. Since 2026-12-19 codes are texted through Twilio via the
 * World Hub commander-sms relay, and nothing is sent without that transport.
 * Real handler; the relay endpoint and the database limiters are emulated.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';
import { checkSmsDestination, SMS_ALLOWED_COUNTRIES, SMS_GLOBAL_LIMITS } from '../../src/lib/commander/smsSendGuard';

import { createRelayStub, useRelayEnv } from './helpers/smsRelayStub';

const relay = createRelayStub();
const sent = relay.texts;
vi.stubGlobal('fetch', vi.fn(relay.fetch));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { auth: {}, read: {}, write: {} } }));

useRelayEnv();
process.env.COMMANDER_SMS_HMAC_SECRET = 'sms-test-secret';

const { default: handler } = await import('../../pages/api/commander/verify-sms.js');

let limiter;
beforeEach(() => {
  relay.reset();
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

  it('without an SMS transport nothing is sent', async () => {
    const saved = process.env.SUPABASE_JWT_SECRET;
    process.env.SUPABASE_JWT_SECRET = '';
    try {
      const res = await send('+15125550100');
      expect(res.statusCode).toBe(503);
      expect(sent).toEqual([]);
    } finally {
      process.env.SUPABASE_JWT_SECRET = saved;
    }
  });
});

describe('legitimate', () => {
  it('a US staff phone gets a 6-digit code texted through the relay', async () => {
    const res = await send('+15125550100', { 'x-real-ip': '198.51.100.7', 'user-agent': 'UA/staff' });
    expect(res.statusCode).toBe(200);
    expect(sent.map((t) => t.to)).toEqual(['+15125550100']);
    expect(relay.lastCode('+15125550100')).toMatch(/^\d{6}$/);
    expect(relay.others).toEqual([]);
  });

  it('the allowlist keeps US and Canada and reads +1 by region', () => {
    expect(SMS_ALLOWED_COUNTRIES).toContain('US');
    expect(SMS_ALLOWED_COUNTRIES).toContain('CA');
    expect(checkSmsDestination('+16135550123').ok).toBe(true);
    expect(checkSmsDestination('+18765551234')).toMatchObject({ ok: false, reason: 'country' });
  });
});
