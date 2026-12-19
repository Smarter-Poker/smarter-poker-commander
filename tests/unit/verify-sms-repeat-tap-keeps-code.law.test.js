/**
 * LAW: a repeat tap on /api/commander/verify-sms keeps the code already sent (2026-12-18).
 *
 * Root cause fixed (2026-12-18): tapping Resend inside the 60-second window
 * spent durable database send quota and asked the provider again, whose
 * refusal became HTTP 500 "Failed To Process Verification." even though the
 * first code was still live. Now a resend carrying a fresh (<60s) token this
 * route issued for that phone returns HTTP 200 { alreadySent: true } without
 * spending quota or sending another text.
 *
 * 2026-12-19 (Twilio restored): codes are texted through the World Hub
 * commander-sms relay (vendored sendSMS). A refused send never returns a
 * token, a suppressed number is HTTP 400 and a relay that cannot send is
 * 502/503, never 500.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';
import { createRelayStub, useRelayEnv } from './helpers/smsRelayStub';

const relay = createRelayStub();
vi.stubGlobal('fetch', vi.fn(relay.fetch));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { auth: {}, read: {}, write: {} } }));

useRelayEnv();
process.env.COMMANDER_SMS_HMAC_SECRET = 'sms-test-secret';

const { default: handler, OTP_RESEND_SECONDS } = await import('../../pages/api/commander/verify-sms.js');

let limiter;
beforeEach(() => {
  relay.reset();
  harness.reset({});
  limiter = installPinLimiter(harness.db);
});

const send = (phone, hash, ip = '198.51.100.42') =>
  call(handler, { method: 'POST', body: { action: 'send', phone, ...(hash ? { hash } : {}) }, headers: { 'x-real-ip': ip } });

describe('LAW: Commander SMS repeat tap keeps the code already sent', () => {
  it('a resend within 60s carrying the active token answers 200 alreadySent without spending quota or texting again', async () => {
    const first = await send('+15125550177');
    expect(first.statusCode).toBe(200);
    expect(typeof first.body.hash).toBe('string');
    expect(first.body.retryAfter).toBe(OTP_RESEND_SECONDS);
    expect(relay.texts).toHaveLength(1);
    const quotaAfterFirst = new Map(limiter.rows);

    const second = await send('+15125550177', first.body.hash);
    expect(second.statusCode).toBe(200);
    expect(second.body.alreadySent).toBe(true);
    expect(second.body.hash).toBe(first.body.hash);
    expect(second.body.retryAfter).toBeGreaterThan(0);
    expect(second.body.retryAfter).toBeLessThanOrEqual(OTP_RESEND_SECONDS);
    expect(relay.texts).toHaveLength(1);
    expect(limiter.rows).toEqual(quotaAfterFirst);

    // The code from the first text still verifies with the kept token.
    const verify = await call(handler, {
      method: 'POST',
      body: { action: 'verify', phone: '+15125550177', code: relay.lastCode('+15125550177'), hash: second.body.hash },
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.body.valid).toBe(true);
  });

  it('after 60 seconds a resend texts a new code', async () => {
    const now = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const first = await send('+15125550177');
      spy.mockReturnValue(now + 61_000);
      const second = await send('+15125550177', first.body.hash);
      expect(second.statusCode).toBe(200);
      expect(second.body.alreadySent).toBeUndefined();
      expect(relay.texts).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('a token for phone A never grants an alreadySent bypass for phone B', async () => {
    const first = await send('+15125550177');
    expect(first.statusCode).toBe(200);

    const otherPhone = await send('+15125550188', first.body.hash);
    expect(otherPhone.statusCode).toBe(200);
    expect(otherPhone.body.alreadySent).toBeUndefined();
    expect(relay.texts.map((t) => t.to)).toEqual(['+15125550177', '+15125550188']);
  });

  it('a suppressed or opted-out number answers HTTP 400 with no token', async () => {
    relay.respond = () => ({ status: 422, body: { ok: false, suppressed: true, reason: 'sms_opted_out', error: 'Recipient Opted Out Of SMS' } });
    const res = await send('+15125550199');
    expect(res.statusCode).toBe(400);
    expect(res.body.hash).toBeUndefined();
  });

  it('a relay that cannot send answers 503 (platform) or 502 (provider), never 500, and returns no token', async () => {
    relay.respond = () => ({ status: 503, body: { ok: false, reason: 'twilio_unconfigured', error: 'SMS Provider Is Not Configured' } });
    const unavailable = await send('+15125550199');
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.body.hash).toBeUndefined();

    relay.respond = () => ({ status: 502, body: { ok: false, reason: 'twilio_error', error: 'SMS Provider Rejected Message', code: 30007 } });
    const rejected = await send('+15125550198');
    expect(rejected.statusCode).toBe(502);
    expect(rejected.body.hash).toBeUndefined();
  });

  it('register.js enforces the 60s resend cooldown and passes the active verification hash on resend', () => {
    const source = readFileSync(new URL('../../pages/commander/register.js', import.meta.url), 'utf8');
    expect(source).toMatch(/action:\s*'send',\s*phone:\s*ownerPhone,\s*hash:\s*phoneVerificationHash/);
    expect(source).toMatch(/disabled=\{isVerifyingPhone \|\| resendCooldown > 0\}/);
    expect(source).toMatch(/data\.alreadySent/);
  });
});
