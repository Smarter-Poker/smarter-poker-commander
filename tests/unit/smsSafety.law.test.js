import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isSmsNumberSuppressed } from '../../src/lib/commander/smsSafety';

import { preludeStatusCallbackUrl } from '../../src/lib/commander/sms';

const ROOT = resolve(__dirname, '../..');

describe('Commander SMS suppression and delivery-receipt callback law', () => {
  it('uses the Commander Prelude callback, without redirecting provider receipts through room or environment input', () => {
    expect(preludeStatusCallbackUrl({})).toBe('https://commander.smarter.poker/api/webhooks/prelude/notify');
    expect(preludeStatusCallbackUrl({ PRELUDE_NOTIFY_CALLBACK_URL: 'https://preview.example/api/webhooks/prelude/notify' })).toBe('https://commander.smarter.poker/api/webhooks/prelude/notify');
    expect(preludeStatusCallbackUrl({ NEXT_PUBLIC_SITE_URL: 'https://smarter.poker' })).toBe('https://commander.smarter.poker/api/webhooks/prelude/notify');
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

  it('routes schedule and seat calls through the suppression-aware Prelude sender', () => {
    const broadcast = readFileSync(resolve(ROOT, 'pages/api/schedule/broadcast.js'), 'utf8');
    expect(broadcast).toContain('sb: getSupabase()');
    expect(broadcast).toMatch(/sendSMS\(/);
    const waitlistCall = readFileSync(resolve(ROOT, 'pages/api/waitlist/[id]/call.js'), 'utf8');
    expect(waitlistCall).toContain('recordSeatSms(');
    const sender = readFileSync(resolve(ROOT, 'src/lib/commander/waitlistCallDelivery.js'), 'utf8');
    expect(sender).toContain('await sendSMS(');
    const provider = readFileSync(resolve(ROOT, 'src/lib/commander/sms.js'), 'utf8');
    expect(provider).toContain('await suppressedNumber(');
    expect(provider).toContain('callback_url: preludeStatusCallbackUrl()');
    expect(provider).toContain('https://api.prelude.dev/v2/notify');
    const verifySms = readFileSync(resolve(ROOT, 'pages/api/commander/verify-sms.js'), 'utf8');
    expect(verifySms).not.toMatch(/messages\.create\(/);
    expect(verifySms).toContain('checkSmsDestination(formattedPhone)');
  });
});
