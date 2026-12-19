import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isSmsNumberSuppressed, smsStatusCallbackUrl } from '../../src/lib/commander/smsSafety';

const ROOT = resolve(__dirname, '../..');

describe('Commander SMS suppression and delivery-receipt callback law', () => {
  it('derives the Twilio status callback URL from env or canonical smarter.poker base', () => {
    expect(smsStatusCallbackUrl({})).toBe('https://smarter.poker/api/webhooks/twilio-status');
    expect(smsStatusCallbackUrl({ DIGEST_PUBLIC_BASE_URL: 'https://staging.smarter.poker/' })).toBe(
      'https://staging.smarter.poker/api/webhooks/twilio-status',
    );
    expect(
      smsStatusCallbackUrl({ TWILIO_STATUS_CALLBACK_URL: 'https://custom.example/cb' }),
    ).toBe('https://custom.example/cb');
  });

  it('calls public.fn_sms_number_is_suppressed and fails open if DB client is unavailable', async () => {
    const calls = [];
    const sb = {
      async rpc(fn, args) {
        calls.push({ fn, args });
        return { data: args.p_phone === '+15550003005', error: null };
      },
    };
    expect(await isSmsNumberSuppressed(sb, '+15550003005')).toBe(true);
    expect(await isSmsNumberSuppressed(sb, '+15550000001')).toBe(false);
    expect(await isSmsNumberSuppressed(null, '+15550003005')).toBe(false);
    expect(calls[0]).toEqual({ fn: 'fn_sms_number_is_suppressed', args: { p_phone: '+15550003005' } });
  });

  it('enforces suppression and StatusCallback across all Commander Twilio SMS routes', () => {
    const broadcast = readFileSync(resolve(ROOT, 'pages/api/schedule/broadcast.js'), 'utf8');
    expect(broadcast).toContain('isSmsNumberSuppressed');
    expect(broadcast).toContain('statusCallback: smsStatusCallbackUrl()');

    const waitlistCall = readFileSync(resolve(ROOT, 'pages/api/waitlist/[id]/call.js'), 'utf8');
    expect(waitlistCall).toContain('recordSeatSms(');
    const sender = readFileSync(resolve(ROOT, 'src/lib/commander/waitlistCallDelivery.js'), 'utf8');
    expect(sender).toContain('await isSmsNumberSuppressed(');
    expect(sender).toContain('StatusCallback: smsStatusCallbackUrl()');

    const verifySms = readFileSync(resolve(ROOT, 'pages/api/commander/verify-sms.js'), 'utf8');
    // 2026-12-19: verification codes go through the vendored sendSMS (the
    // World Hub relay attaches the canonical callback and checks suppression
    // and STOP), after the SMS pumping guard; no direct Twilio client here.
    expect(verifySms).not.toMatch(/from 'twilio'|messages\.create\(/);
    expect(verifySms).toContain("from '../../../src/lib/commander/twilio'");
    expect(verifySms).toContain('checkSmsDestination(formattedPhone)');
  });
});
