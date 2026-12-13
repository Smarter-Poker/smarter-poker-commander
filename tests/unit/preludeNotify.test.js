import { afterEach, describe, expect, it, vi } from 'vitest';
import { constants, generateKeyPairSync, sign } from 'crypto';
import { sendSMS, isSmsConfigured } from '../../src/lib/commander/sms';
import { MARKETING_SMS_CONSENT_VERSION } from '../../src/lib/commander/marketingSmsConsent';
import { verifyPreludeSignature, preludeDelivery } from '../../src/lib/commander/preludeWebhook';

const allowed = { isSuppressed: async () => false };
const env = { PRELUDE_API_KEY: 'test-key', PRELUDE_NOTIFY_TEMPLATE_ID: 'template_test', PRELUDE_WEBHOOK_PUBLIC_KEY: 'test-key' };
afterEach(() => vi.restoreAllMocks());
describe('Prelude transactional transport', () => {
  it('requires Notify template and receipt verification independently of the OTP key', async () => {
    expect(isSmsConfigured({ PRELUDE_API_KEY: 'otp-only' })).toBe(false);
    expect(isSmsConfigured({ ...env, PRELUDE_WEBHOOK_PUBLIC_KEY: '' })).toBe(false);
    expect(isSmsConfigured(env)).toBe(true);
    const fetchImpl = vi.fn();
    expect(await sendSMS('+12025550108', 'Seat Ready', { env: {}, fetchImpl })).toMatchObject({ success: false, status: 'failed' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('sends the approved template and exact message variables, preserving original operation correlation', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: 'tx_1' })));
    const outcome = await sendSMS('2025550108', 'Seat Ready', { ...allowed, env, fetchImpl, correlationId: 'original-attempt' });
    expect(outcome).toMatchObject({ success: true, messageId: 'tx_1', status: 'sent', provider: 'prelude' });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.prelude.dev/v2/notify');
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ template_id: 'template_test', to: '+12025550108',
      variables: { message: 'Seat Ready' }, preferred_channel: 'sms', correlation_id: 'original-attempt',
      callback_url: 'https://commander.smarter.poker/api/webhooks/prelude/notify' });
  });
  it.each([undefined, 'template_test', 'marketing_approved'])('never routes marketing through a transactional template or default-on preferences (%s)', async (marketingTemplate) => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: 'should-not-send' })));
    const result = await sendSMS('+12025550108', 'Come Back For A Special Offer', {
      ...allowed, env: { ...env, PRELUDE_NOTIFY_MARKETING_TEMPLATE_ID: marketingTemplate }, fetchImpl,
      purpose: 'marketing', marketingConsent: true,
    });
    expect(result).toMatchObject({ success: false, status: 'failed', retryable: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('rejects an unknown purpose rather than silently sending it transactionally', async () => {
    const fetchImpl = vi.fn();
    expect(await sendSMS('+12025550108', 'Offer', { ...allowed, env, fetchImpl, purpose: 'promotional' })).toMatchObject({success:false,retryable:false});
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('uses only the separate marketing template for a destination-bound recorded opt-in', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({id:'marketing-accepted'})));
    const preferences = {marketing_sms:true,sms:true,promotions:true,marketing_sms_consent:{
      version:MARKETING_SMS_CONSENT_VERSION,source:'authenticated_player_preferences',accepted:true,phone_verified:true,
      recorded_at:'2026-12-13T06:00:00Z',player_id:'player',venue_id:12,phone:'+12025550108'}};
    const options = {...allowed,env:{...env,PRELUDE_NOTIFY_MARKETING_TEMPLATE_ID:'marketing-template'},fetchImpl,
      purpose:'marketing',marketingPreferences:preferences,playerId:'player',venueId:12};
    expect(await sendSMS('+12025550108','Special Offer',options)).toMatchObject({success:true,status:'sent'});
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).template_id).toBe('marketing-template');
    for (const change of [{venueId:13},{playerId:'other'},{marketingPreferences:{...preferences,marketing_sms:false}}]) {
      expect(await sendSMS('+12025550108','Special Offer',{...options,...change})).toMatchObject({success:false,retryable:false});
    }
    expect(await sendSMS('+12025550109','Special Offer',options)).toMatchObject({success:false});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('never sends an invalid or suppressed destination', async () => {
    const fetchImpl = vi.fn();
    expect(await sendSMS('123', 'Seat Ready', { ...allowed, env, fetchImpl })).toMatchObject({ success: false, retryable: false });
    expect(await sendSMS('+12025550108', 'Seat Ready', { ...allowed, env, fetchImpl, isSuppressed: async () => true })).toMatchObject({ status: 'suppressed', retryable: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each(['network', 'server', 'malformed', 'missing-id'])('preserves unknown %s acknowledgments without blind retries', async mode => {
    const fetchImpl = vi.fn(async () => {
      if (mode === 'network') throw new Error('lost');
      if (mode === 'server') return new Response('{}', { status: 500 });
      return new Response(mode === 'malformed' ? 'not-json' : '{}');
    });
    expect(await sendSMS('+12025550108', 'Seat Ready', { ...allowed, env, fetchImpl })).toMatchObject({ success: false, status: 'unknown', retryable: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('fails closed when suppression cannot be verified without recording a false opt-out', async () => {
    const fetchImpl = vi.fn();
    const result = await sendSMS('+12025550108', 'Seat Ready', { env, fetchImpl, sb: { rpc: async () => ({ data: null, error: { code: 'offline' } }) } });
    expect(result).toMatchObject({ status: 'failed', reason: 'Suppression Lookup Unavailable', retryable: true });
    expect(result.suppressed).not.toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('distinguishes explicit rejection and opt-out from unknown acceptance', async () => {
    for (const [code, status, retryable] of [['invalid_template_id', 'failed', true], ['unsubscribed', 'suppressed', false]]) {
      const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code }), { status: 400 }));
      expect(await sendSMS('+12025550108', 'Seat Ready', { ...allowed, env, fetchImpl })).toMatchObject({ success: false, status, retryable });
    }
  });
});

describe('Prelude authenticated delivery', () => {
  it.each([2048, 3072])('verifies original bytes with maximum PSS salt for RSA%s', bits => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: bits });
    const raw = Buffer.from('{ "id": "evt_1" }');
    const signature = sign('sha256', raw, { key: privateKey, padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_MAX_SIGN }).toString('base64url');
    const header = 'rsassa-pss-sha256=' + signature;
    expect(verifyPreludeSignature(raw, header, publicKey)).toBe(true);
    expect(verifyPreludeSignature(Buffer.from('{"id":"evt_1"}'), header, publicKey)).toBe(false);
    expect(verifyPreludeSignature(raw, 'hmac=' + signature, publicKey)).toBe(false);
  });
  it('does not treat a provider retry as terminal or regress a delivered later attempt', () => {
    const event = { id: 'evt_1', type: 'transactional.message.failed', created_at: '2026-12-13T05:00:00Z',
      payload: { reason: 'network', next_retry_at: '2026-12-13T05:01:00Z' } };
    const pending = preludeDelivery(event, { attempt: 'original' });
    expect(pending).toMatchObject({ status: 'sent', metadata: { attempt: 'original', retryable: false } });
    const delivered = preludeDelivery({ ...event, id: 'evt_2', type: 'transactional.message.delivered', created_at: '2026-12-13T05:02:00Z' }, pending.metadata);
    expect(delivered).toMatchObject({ status: 'delivered', metadata: { sms_outcome: 'delivered', sms_unknown: false } });
    expect(preludeDelivery(event, delivered.metadata)).toBeNull();
    expect(preludeDelivery(event, { prelude_event_id: 'evt_1' })).toBeNull();
  });
  it('a failed event with the provider unknown reason remains pending and nonretryable', () => {
    expect(preludeDelivery({ id: 'evt_unknown', type: 'transactional.message.failed', created_at: '2026-12-13T05:00:00Z', payload: { reason: 'unknown' } })).toMatchObject({ status: 'pending', metadata: { sms_outcome: 'unknown', retryable: false, sms_unknown: true } });
  });
  it('terminal failure and suppression cannot regress on equal-timestamp or delayed nonterminal events', () => {
    for (const previous of ['failed', 'suppressed']) {
      const state = { sms_outcome: previous, prelude_event_id: 'evt_final', prelude_event_at: '2026-12-13T05:00:00Z' };
      for (const created_at of ['2026-12-13T05:00:00Z', '2026-12-13T05:02:00Z']) {
        expect(preludeDelivery({ id: 'evt_submitted', type: 'transactional.message.submitted', created_at, payload: {} }, state)).toBeNull();
      }
      expect(preludeDelivery({ id: 'evt_delivered', type: 'transactional.message.delivered', created_at: '2026-12-13T05:03:00Z', payload: {} }, state)).toMatchObject({ status: 'delivered' });
    }
  });

});
