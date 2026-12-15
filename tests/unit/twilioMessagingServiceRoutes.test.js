/** Real Commander sender paths with fixture providers and no external HTTP. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const provider = vi.hoisted(() => ({ create: vi.fn(), email: vi.fn() }));
vi.mock('twilio', () => ({ default: () => ({ messages: { create: provider.create } }) }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/emailSender', () => ({
  emailConfigured: () => false,
  sendCommanderEmail: provider.email,
}));

const MANAGER = staffRow('schedule-manager', 12, 'manager');
const CASHIER = staffRow('schedule-cashier', 12, 'cashier');
const RECIPIENT = staffRow('scheduled-floor', 12, 'floor', { phone: '+12025550108' });
const entry = {
  id: 'seat-call', venue_id: 12, call_count: 1, status: 'called',
  player_phone: '+12025550108', last_called_at: '2026-12-14T18:00:00.000Z',
};
let broadcast;
let recordSeatSms;
let restProvider;
let db;

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:1');
  vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC_FIXTURE');
  vi.stubEnv('TWILIO_AUTH_TOKEN', 'fixture-token');
  vi.stubEnv('TWILIO_PHONE_NUMBER', '');
  vi.stubEnv('TWILIO_MESSAGING_SERVICE_SID', 'MG_SERVICE_FIXTURE');
  provider.create.mockReset().mockResolvedValue({ sid: 'SM_SDK_FIXTURE', status: 'queued' });
  provider.email.mockReset();
  restProvider = vi.fn(async (url) => {
    if (url !== 'https://api.twilio.com/2010-04-01/Accounts/AC_FIXTURE/Messages.json') {
      throw new Error('Unexpected HTTP request in sender regression');
    }
    return new Response(JSON.stringify({ sid: 'SM_REST_FIXTURE' }), { status: 201 });
  });
  vi.stubGlobal('fetch', restProvider);
  db = harness.reset({
    commander_staff: [MANAGER, CASHIER, RECIPIENT],
    commander_staff_shifts: [{
      id: 'shift-fixture', venue_id: 12, staff_id: RECIPIENT.id,
      shift_date: '2026-12-14', start_time: '14:00', end_time: '22:00',
    }],
    poker_venues: [{ id: 12, name: 'Fixture Room' }],
    commander_notifications: [],
  });
  broadcast = (await import('../../pages/api/schedule/broadcast.js')).default;
  ({ recordSeatSms } = await import('../../src/lib/commander/waitlistCallDelivery'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(provider.email).not.toHaveBeenCalled();
});

async function sendSchedule(headers = null, venueId = 12) {
  return call(broadcast, {
    method: 'POST', headers: headers || await staffHeader(MANAGER),
    body: { venue_id: venueId, week_start: '2026-12-14', channel: 'sms' },
  });
}
const sendSeat = () => recordSeatSms(harness.client(), entry, { enabled: true, message: 'Seat Ready' });

const configurations = [
  { label: 'Messaging Service only', service: 'MG_SERVICE_FIXTURE', phone: '', sdk: { messagingServiceSid: 'MG_SERVICE_FIXTURE' }, rest: { MessagingServiceSid: 'MG_SERVICE_FIXTURE' } },
  { label: 'phone fallback', service: '', phone: '+12025550109', sdk: { from: '+12025550109' }, rest: { From: '+12025550109' } },
  { label: 'Messaging Service with phone fallback', service: 'MG_SERVICE_FIXTURE', phone: '+12025550109', sdk: { messagingServiceSid: 'MG_SERVICE_FIXTURE' }, rest: { MessagingServiceSid: 'MG_SERVICE_FIXTURE' } },
];

describe.each(configurations)('$label', ({ service, phone, sdk, rest }) => {
  beforeEach(() => {
    vi.stubEnv('TWILIO_MESSAGING_SERVICE_SID', service);
    vi.stubEnv('TWILIO_PHONE_NUMBER', phone);
  });

  it('sends the seat call with one sender and persists the existing carrier receipt identity', async () => {
    expect(await sendSeat()).toBe('sent');
    expect(restProvider).toHaveBeenCalledTimes(1);
    const request = restProvider.mock.calls[0][1];
    expect(request.method).toBe('POST');
    expect(Object.fromEntries(request.body)).toEqual({
      To: entry.player_phone, Body: 'Seat Ready',
      StatusCallback: 'https://smarter.poker/api/webhooks/twilio-status',
      ...rest,
    });
    expect(db.tables.commander_notifications).toHaveLength(1);
    expect(db.tables.commander_notifications[0]).toMatchObject({
      venue_id: 12, status: 'sent',
      metadata: { waitlist_id: entry.id, sms_outcome: 'sent', message_sid: 'SM_REST_FIXTURE', retryable: false },
    });
    expect(typeof db.tables.commander_notifications[0].metadata.attempt).toBe('string');
    expect(provider.create).not.toHaveBeenCalled();
  });

  it('sends the authorized staff schedule with one sender and accurate notification counts', async () => {
    const result = await sendSchedule();
    expect(result.statusCode).toBe(200);
    expect(result.body.data).toMatchObject({ notified_staff: 1, sent_sms: 1, sent_email: 0, failed: 0 });
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(provider.create.mock.calls[0][0]).toEqual({
      body: expect.stringContaining('Fixture Room Schedule'), to: RECIPIENT.phone,
      statusCallback: 'https://smarter.poker/api/webhooks/twilio-status',
      ...sdk,
    });
    expect(restProvider).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });
});

describe('SMS safeguards with Messaging Service configuration', () => {
  it.each(['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_MESSAGING_SERVICE_SID'])('refuses missing %s without contacting either provider', async (name) => {
    vi.stubEnv(name, '');
    expect((await sendSchedule()).statusCode).toBe(503);
    expect(await sendSeat()).toBe('failed');
    expect(db.tables.commander_notifications[0]).toMatchObject({
      status: 'failed', metadata: { sms_outcome: 'failed', retryable: true, message_sid: null },
    });
    expect(provider.create).not.toHaveBeenCalled();
    expect(restProvider).not.toHaveBeenCalled();
  });

  it('honors carrier suppression on the seat call and schedule paths', async () => {
    db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: true, error: null });
    expect(await sendSeat()).toBe('suppressed');
    const result = await sendSchedule();
    expect(result.statusCode).toBe(200);
    expect(result.body.data).toMatchObject({ notified_staff: 0, sent_sms: 0, failed: 0, skipped: 1 });
    expect(db.tables.commander_notifications[0]).toMatchObject({ status: 'failed', metadata: { sms_outcome: 'suppressed' } });
    expect(provider.create).not.toHaveBeenCalled();
    expect(restProvider).not.toHaveBeenCalled();
  });

  it('retains unknown carrier outcomes without manufacturing a retryable failure', async () => {
    restProvider.mockRejectedValue(new Error('Fixture acknowledgement lost'));
    expect(await sendSeat()).toBe('unknown');
    expect(db.tables.commander_notifications[0]).toMatchObject({
      status: 'pending', metadata: { sms_outcome: 'unknown', retryable: false, message_sid: null },
    });
    expect(restProvider).toHaveBeenCalledTimes(1);
  });

  it('reports a rejected schedule message without counting a notified staff member', async () => {
    provider.create.mockRejectedValue(new Error('Fixture provider rejection'));
    const result = await sendSchedule();
    expect(result.statusCode).toBe(200);
    expect(result.body.data).toMatchObject({ notified_staff: 0, sent_sms: 0, failed: 1, skipped: 0 });
    expect(provider.create).toHaveBeenCalledTimes(1);
  });

  it('requires an authorized same-venue manager before sending a staff schedule', async () => {
    expect((await sendSchedule({})).statusCode).toBe(401);
    expect((await sendSchedule(await staffHeader(CASHIER))).statusCode).toBe(403);
    expect((await sendSchedule(await staffHeader(MANAGER), 99)).statusCode).toBe(403);
    expect(provider.create).not.toHaveBeenCalled();
    expect(restProvider).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });

  it('the actual shared Commander sender and readiness use the same Messaging Service contract', async () => {
    const { isTwilioConfigured, sendSMS } = await import('../../src/lib/commander/twilio');
    expect(isTwilioConfigured()).toBe(true);
    const result = await sendSMS('2025550108', 'Fixture notification', { isSuppressed: async () => false });
    expect(result).toEqual({ success: true, messageId: 'SM_SDK_FIXTURE', status: 'queued' });
    expect(provider.create).toHaveBeenCalledWith({
      to: '+12025550108', body: 'Fixture notification', messagingServiceSid: 'MG_SERVICE_FIXTURE',
      statusCallback: 'https://smarter.poker/api/webhooks/twilio/sms-status',
    });
    expect(restProvider).not.toHaveBeenCalled();
  });
});
