/**
 * LAW: a repeat tap on /api/commander/verify-sms keeps the code already sent (2026-12-18).
 *
 * Root cause fixed:
 *  1. Tapping Resend inside Prelude's 60-second window spent durable database
 *     send quota before hitting Prelude, then Prelude's HTTP 429 was caught by
 *     the generic error handler and turned into HTTP 500 "Failed To Process
 *     Verification." even though the first text code was still live.
 *  2. Now: a resend carrying a fresh (<60s) HMAC-verified token for that phone
 *     returns HTTP 200 { alreadySent: true } without spending quota or calling
 *     Prelude; a concurrent double-tap without a token that receives Prelude
 *     429 also returns HTTP 200 { alreadySent: true, hash } so the delivered
 *     code can still be verified; and Prelude blocked (400) returns HTTP 400
 *     instead of HTTP 500.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';

let nextPreludeResponse = () => ({ ok: true, status: 200, json: async () => ({ id: 'vf_1', status: 'success' }) });
const sent = [];

vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
  const body = JSON.parse(init.body);
  sent.push({ url: _url, body });
  return nextPreludeResponse(body, _url);
}));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { auth: {}, read: {}, write: {} } }));

process.env.PRELUDE_API_KEY = 'prelude-test-key';
process.env.COMMANDER_SMS_HMAC_SECRET = 'sms-test-secret';

const { default: handler, OTP_RESEND_SECONDS } = await import('../../pages/api/commander/verify-sms.js');

let limiter;
beforeEach(() => {
  sent.length = 0;
  harness.reset({});
  limiter = installPinLimiter(harness.db);
  nextPreludeResponse = () => ({ ok: true, status: 200, json: async () => ({ id: 'vf_1', status: 'success' }) });
});

describe('LAW: Commander SMS repeat tap keeps the code already sent', () => {
  it('a resend within 60s carrying the active token answers 200 alreadySent without spending quota or calling Prelude', async () => {
    const first = await call(handler, {
      method: 'POST',
      body: { action: 'send', phone: '+15125550177' },
      headers: { 'x-real-ip': '198.51.100.42' },
    });
    expect(first.statusCode).toBe(200);
    expect(typeof first.body.hash).toBe('string');
    expect(first.body.retryAfter).toBe(OTP_RESEND_SECONDS);
    expect(sent).toHaveLength(1);
    const quotaAfterFirst = new Map(limiter.rows);

    const second = await call(handler, {
      method: 'POST',
      body: { action: 'send', phone: '+15125550177', hash: first.body.hash },
      headers: { 'x-real-ip': '198.51.100.42' },
    });
    expect(second.statusCode).toBe(200);
    expect(second.body.alreadySent).toBe(true);
    expect(second.body.hash).toBe(first.body.hash);
    expect(second.body.retryAfter).toBeGreaterThan(0);
    expect(second.body.retryAfter).toBeLessThanOrEqual(OTP_RESEND_SECONDS);
    expect(sent).toHaveLength(1);
    expect(limiter.rows).toEqual(quotaAfterFirst);
  });

  it('a token for phone A never grants an alreadySent bypass for phone B', async () => {
    const first = await call(handler, {
      method: 'POST',
      body: { action: 'send', phone: '+15125550177' },
      headers: { 'x-real-ip': '198.51.100.42' },
    });
    expect(first.statusCode).toBe(200);

    const otherPhone = await call(handler, {
      method: 'POST',
      body: { action: 'send', phone: '+15125550188', hash: first.body.hash },
      headers: { 'x-real-ip': '198.51.100.42' },
    });
    expect(otherPhone.statusCode).toBe(200);
    expect(otherPhone.body.alreadySent).toBeUndefined();
    expect(sent).toHaveLength(2);
  });

  it('a concurrent tap that hits Prelude 429 returns 200 alreadySent with a usable verification token instead of HTTP 500', async () => {
    nextPreludeResponse = (_body, url) => {
      if (String(url).endsWith('/check')) {
        return { ok: true, status: 200, json: async () => ({ status: 'success' }) };
      }
      return {
        ok: false,
        status: 429,
        headers: { get: () => '48' },
        json: async () => ({ code: 'too_many_requests', message: 'Verification already active' }),
      };
    };

    const tap = await call(handler, {
      method: 'POST',
      body: { action: 'send', phone: '+15125550199' },
      headers: { 'x-real-ip': '198.51.100.55' },
    });
    expect(tap.statusCode).toBe(200);
    expect(tap.body.alreadySent).toBe(true);
    expect(tap.body.retryAfter).toBe(48);
    expect(typeof tap.body.hash).toBe('string');

    // And the returned token can verify the 6-digit code already on the user's phone!
    const verify = await call(handler, {
      method: 'POST',
      body: { action: 'verify', phone: '+15125550199', code: '123456', hash: tap.body.hash },
      headers: { 'x-real-ip': '198.51.100.55' },
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.body.valid).toBe(true);
  });

  it('Prelude policy block answers HTTP 400 rather than HTTP 500', async () => {
    nextPreludeResponse = () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'blocked', reason: 'suspicious' }),
    });
    const res = await call(handler, {
      method: 'POST',
      body: { action: 'send', phone: '+15125550199' },
      headers: { 'x-real-ip': '198.51.100.55' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('register.js enforces the 60s resend cooldown and passes the active verification hash on resend', () => {
    const source = readFileSync(new URL('../../pages/commander/register.js', import.meta.url), 'utf8');
    expect(source).toMatch(/action:\s*'send',\s*phone:\s*ownerPhone,\s*hash:\s*phoneVerificationHash/);
    expect(source).toMatch(/disabled=\{isVerifyingPhone \|\| resendCooldown > 0\}/);
    expect(source).toMatch(/data\.alreadySent/);
  });
});
