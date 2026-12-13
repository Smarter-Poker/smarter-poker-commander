import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { callDelivery, recordSeatSms } from '../../src/lib/commander/waitlistCallDelivery';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
import retry from '../../pages/api/waitlist/[id]/retry-text';
const staff = staffRow('floor', 12, 'floor');
const called = { id: 'e', venue_id: 12, call_count: 2, status: 'called', player_phone: '+12025550108',
  last_called_at: new Date().toISOString(), call_expires_at: new Date(Date.now()+1800000).toISOString() };
const original = { id: 'n', venue_id: 12, channel: 'sms', notification_type: 'called_for_seat', status: 'failed', message: 'Seat Ready',
  metadata: { waitlist_id: called.id, called_at: called.last_called_at, call_count: 2, sms_outcome: 'failed', retryable: true, attempt: 'initial' } };
const send = async () => call(retry, { method: 'POST', headers: await staffHeader(staff), query: { id: 'e' },
  body: { notification_id: 'n', retry_key: 'initial' } });
beforeEach(() => {
  resetWithExtras({ commander_staff: [staff], commander_waitlist: [called], commander_notifications: [original] });
  harness.db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: false });
  for (const name of ['PRELUDE_API_KEY','PRELUDE_NOTIFY_TEMPLATE_ID','PRELUDE_WEBHOOK_PUBLIC_KEY']) vi.stubEnv(name,'unit-test');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe('seat text delivery', () => {
  it.each(['unknown','sent','pending'])('an existing automatic %s intent is read without another provider request', async status => {
    const provider=vi.fn();vi.stubGlobal('fetch',provider);
    const claimNotice=vi.fn(async()=>({claimed:false,notice:{metadata:{sms_outcome:status}}}));
    expect(await recordSeatSms(harness.client(),called,{message:'Fixture',enabled:true,claimNotice})).toBe(status);
    expect(claimNotice).toHaveBeenCalledTimes(1);expect(provider).not.toHaveBeenCalled();
  });
  it.each([[null,true,'no_phone'],['+12025550108',false,'not_sent']])('records automatic %s/%s as %s without provider traffic',async(phone,enabled,outcome)=>{
    const provider=vi.fn();vi.stubGlobal('fetch',provider);
    const claimNotice=vi.fn(async intent=>({claimed:true,notice:{id:'owned-notice',...intent}}));
    expect(await recordSeatSms(harness.client(),{...called,player_phone:phone},{message:'Fixture',enabled,claimNotice})).toBe(outcome);
    expect(claimNotice.mock.calls[0][0].metadata.sms_outcome).toBe(outcome);expect(provider).not.toHaveBeenCalled();
  });

  it('two simultaneous retries send once and preserve the call and deadline', async () => {
    const provider = vi.fn(async () => new Response(JSON.stringify({ id: 'tx-test' })));
    vi.stubGlobal('fetch', provider);
    const responses = await Promise.all([send(),send()]);
    expect(responses.map(r => r.statusCode).sort()).toEqual([200,409]);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(harness.db.tables.commander_waitlist).toEqual([called]);
    expect(harness.db.tables.commander_notifications[0]).toMatchObject({status:'sent',metadata:{message_sid:'tx-test'}});
  });
  it('a lost carrier response stays unknown and cannot be retried', async () => {
    vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('transport')));
    expect((await send()).body.data.sms_status).toBe('unknown');
    expect((await send()).statusCode).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('refuses a previous call, expired call, or disabled room', async () => {
    vi.stubGlobal('fetch',vi.fn());
    const entry = harness.db.tables.commander_waitlist[0];
    entry.call_count = 3;
    expect((await send()).statusCode).toBe(409);
    entry.call_count = 2;
    entry.call_expires_at = new Date(0).toISOString();
    expect((await send()).statusCode).toBe(409);
    entry.call_expires_at = called.call_expires_at;
    harness.db.tables.commander_venue_settings = [{ venue_id:12,sms_notifications_enabled:false }];
    expect((await send()).statusCode).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('uses only a matching carrier receipt to report delivery or permanent refusal', () => {
    const sent = {...original,status:'sent',metadata:{...original.metadata,sms_outcome:'sent',message_sid:'A',retryable:false}};
    expect(callDelivery(called,sent,{sid:'B',status:'delivered'}).sms_status).toBe('sent');
    expect(callDelivery(called,sent,{sid:'A',status:'delivered'}).sms_status).toBe('delivered');
    expect(callDelivery(called,sent,{sid:'A',status:'undelivered',error_code:30005})).toMatchObject({sms_status:'suppressed',retryable:false});
    expect(callDelivery(called,sent,{sid:'A',status:'failed',error_code:null,provider:'prelude',provider_reason:'unknown_recipient'})).toMatchObject({sms_status:'suppressed',retryable:false});
  });
  it('honors suppression and records staff-disabled SMS without contacting the provider', async () => {
    vi.stubGlobal('fetch',vi.fn());
    harness.db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data:true });
    const params = {message:'Seat Ready',enabled:true};
    expect(await recordSeatSms(harness.client(),called,params)).toBe('suppressed');
    expect(await recordSeatSms(harness.client(),called,{...params,enabled:false})).toBe('not_sent');
    expect(fetch).not.toHaveBeenCalled();
  });
});
