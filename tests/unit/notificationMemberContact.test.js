/**
 * A notification to one room member reaches the member's own roster email
 * and phone (2026-12-11, Promotions and Displays lane 4).
 *
 * The composer sends a commander_members id as player_id. commander_members
 * has no profile, user or player account column (scripts/ci/commander-schema-
 * manifest.json; supabase/migrations/20261207210000_commander_rg_rows_for_room_members.sql
 * says "A room member (commander_members) has no platform profile"), so the
 * route's profile lookups found no email for a member. The route now takes
 * the member's own roster email for email and the roster phone for SMS when
 * none was typed. Real route on the in-memory database; providers mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';

const sent = { email: [], sms: [], smsResult: null, onSms: null };
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/emailSender', () => ({
  emailConfigured: () => true,
  sendCommanderEmail: vi.fn(async ({ to }) => { sent.email.push(to); return { ok: true, id: 're_1' }; }),
}));
vi.mock('../../src/lib/commander/sms', async (importOriginal) => ({
  smsPurposeBlockReason: (await importOriginal()).smsPurposeBlockReason,
  isSmsConfigured: () => true,
  sendSMS: vi.fn(async (to,body,options) => { sent.sms.push(to); return sent.onSms ? sent.onSms(options) : sent.smsResult || { success: true, messageId: 'notify1' }; }),
}));

const { default: send, memberContactForSend } = await import(routePath('pages/api/notifications/send.js'));
const MANAGER = staffRow('mgr-a', 12, 'manager');
const MEMBER = '11111111-1111-4111-8111-111111111111';
const BARE = '44444444-4444-4444-8444-444444444444';

let limiter;
const suppressed = new Set();
beforeEach(() => {
  sent.email = []; sent.sms = []; sent.smsResult = null; sent.onSms = null;
  suppressed.clear();
  const db = resetCmdi({
    commander_staff: [MANAGER],
    commander_members: [
      { id: MEMBER, venue_id: 12, first_name: 'Pat', last_name: 'Player', email: 'pat@example.com', phone: '(502) 555-0101', membership_status: 'active' },
      { id: BARE, venue_id: 12, first_name: 'Bo', last_name: 'Bare', email: null, phone: null, membership_status: 'active' },
    ],
    commander_notifications: [],
  });
  // The text limit and the suppression list as the database answers them.
  limiter = installPinLimiter(db);
  db.rpcHandlers.fn_sms_number_is_suppressed = (a) => ({ data: suppressed.has(String(a.p_phone).replace(/\D/g, '').slice(-10)), error: null });
});

const direct = async (body) => call(send, {
  method: 'POST',
  headers: await staffHeader(MANAGER),
  body: { type: 'custom', message: 'Your Table Is Ready', ...body },
});
const rows = () => harness.db.tables.commander_notifications;

describe('memberContactForSend', () => {
  it('typed phone first, then roster phone; roster email; member id kept', () => {
    expect(memberContactForSend(null, ' 555 ')).toEqual({ phone: '555', extra: {} });
    expect(memberContactForSend({ id: 'm', phone: '1', email: 'a@b.c' }, '')).toEqual({ phone: '1', extra: { member_id: 'm', email: 'a@b.c' } });
    expect(memberContactForSend({ id: 'm', phone: '1', email: '' }, '2')).toEqual({ phone: '2', extra: { member_id: 'm' } });
  });
});

describe('direct send to a room member', () => {
  it('caller metadata cannot forge an SMS attempt or authoritative provider receipt', async () => {
    const response=await direct({player_id:MEMBER,channels:['sms'],metadata:{attempt:'forged-attempt',sms_outcome:'delivered',retryable:false,
      prelude_event_id:'forged-event',prelude_event_at:'2026-12-13T01:00:00Z',prelude_status:'delivered',prelude_reason:'forged',prelude_next_retry_at:'never',context:'retained'}});
    expect(response.statusCode).toBe(201);expect(sent.sms).toHaveLength(1);
    expect(rows()[0]).toMatchObject({status:'sent',metadata:{context:'retained',sms_outcome:'sent'}});
    expect(rows()[0].metadata.attempt).toMatch(/^[a-f0-9-]{36}$/);
    for (const key of ['retryable','prelude_event_id','prelude_event_at','prelude_status','prelude_reason','prelude_next_retry_at']) expect(rows()[0].metadata).not.toHaveProperty(key);
  });

  it.each(['promotion','churn_winback'])('stored %s remains marketing even when requested_type says custom', async (notification_type) => {
    rows().push({id:'purpose-legacy',venue_id:12,channel:'sms',status:'failed',notification_type,
      metadata:{requested_type:'custom',phone:'+15025550101'},message:'An Offer'});
    await direct({retry_notification_id:'purpose-legacy'});
    expect(sent.sms).toHaveLength(0);
    expect(rows()[0].metadata.error).toMatch(/Marketing/);
  });

  it('a stale no-consent refusal cannot erase a fresh attempt or its early receipt', async () => {
    const from = harness.db.client.from;
    let raced = false;
    harness.db.client.from = table => {
      const query = from(table);
      if (table === 'commander_notifications') {
        const update = query.update;
        query.update = payload => {
          if (!raced && /Marketing/.test(payload.metadata?.error || '')) {
            raced = true;
            const current = rows()[0];
            Object.assign(current,{status:'delivered',metadata:{...current.metadata,attempt:'fresh-attempt',
              message_sid:'fresh-provider',prelude_event_id:'early-event',sms_unknown:false,sms_outcome:'delivered'}});
          }
          return update(payload);
        };
      }
      return query;
    };
    const response = await direct({player_id:MEMBER,type:'promotion',channels:['sms']});
    expect(raced).toBe(true);
    expect(sent.sms).toHaveLength(0);
    expect(rows()[0]).toMatchObject({status:'delivered',metadata:{attempt:'fresh-attempt',prelude_event_id:'early-event',message_sid:'fresh-provider'}});
    expect(rows()[0].metadata.error).toBeUndefined();
    expect(response.body.data.sent_count).toBe(1);
  });

  it('keeps an early delivered callback authoritative while the send acknowledgment is unresolved', async () => {
    let finish;
    let correlation;
    sent.onSms = options => { correlation=options.correlationId;return new Promise(resolve=>{finish=resolve;}); };
    const pending = direct({player_id:MEMBER,channels:['sms']});
    await vi.waitFor(()=>expect(sent.sms).toHaveLength(1));
    const notice=rows()[0];
    Object.assign(notice,{status:'delivered',metadata:{...notice.metadata,prelude_event_id:'event-delivered',sms_outcome:'delivered',sms_unknown:false,message_sid:'notify1'}});
    finish({success:true,messageId:'notify1',status:'sent'});
    await pending;
    expect(rows()[0].status).toBe('delivered');
    expect(rows()[0].metadata.prelude_event_id).toBe('event-delivered');
    expect(correlation).toMatch(/^[a-f0-9-]{36}$/);
    expect(correlation).toBe(rows()[0].metadata.attempt);
    expect(correlation).not.toBe(notice.id);
  });

  it('a late old acknowledgment cannot relabel a newly claimed explicit retry', async () => {
    const finishes=[];const attempts=[];
    sent.onSms = options=>{attempts.push(options.correlationId);return new Promise(resolve=>finishes.push(resolve));};
    const first=direct({player_id:MEMBER,channels:['sms']});
    await vi.waitFor(()=>expect(finishes).toHaveLength(1));
    const firstRow=rows()[0];
    Object.assign(firstRow,{status:'failed',metadata:{...firstRow.metadata,message_sid:'old-message',prelude_event_id:'old-event',prelude_event_at:'2026-12-13T01:00:00Z',prelude_status:'failed',sms_unknown:false,sms_outcome:'failed'}});
    const retry=direct({retry_notification_id:firstRow.id});
    await vi.waitFor(()=>expect(finishes).toHaveLength(2));
    expect(attempts[1]).not.toBe(attempts[0]);
    expect(rows()[0].metadata).not.toHaveProperty('message_sid');
    expect(rows()[0].metadata).not.toHaveProperty('prelude_event_id');
    expect(rows()[0].metadata).not.toHaveProperty('prelude_event_at');
    finishes[0]({success:true,messageId:'old-message',status:'sent'});
    await first;
    expect(rows()[0]).toMatchObject({status:'pending',metadata:{attempt:attempts[1],sms_unknown:true}});
    expect(rows()[0].metadata).not.toHaveProperty('message_sid');
    const duplicate=await direct({retry_notification_id:firstRow.id});
    expect(duplicate.statusCode).toBe(409);
    expect(sent.sms).toHaveLength(2);
    finishes[1]({success:true,messageId:'new-message',status:'sent'});
    await retry;
    expect(rows()[0]).toMatchObject({status:'sent',metadata:{attempt:attempts[1],message_sid:'new-message'}});
  });

  it('persists unknown acknowledgment as pending and blocks blind explicit retry', async () => {
    sent.smsResult = { success: false, status: 'unknown', reason: 'Provider Acknowledgment Unknown', retryable: false };
    await direct({ player_id: MEMBER, channels: ['sms'] });
    expect(sent.sms).toHaveLength(1);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ status: 'pending', metadata: { sms_unknown: true, sms_provider: 'prelude' } });
    const retry = await direct({ retry_notification_id: rows()[0].id });
    expect(retry.statusCode).toBe(409);
    expect(retry.body.error.code).toBe('SMS_OUTCOME_UNKNOWN');
    expect(sent.sms).toHaveLength(1);
  });

  it('email goes to the member roster address', async () => {
    const res = await direct({ player_id: MEMBER, channels: ['email'] });
    expect(res.statusCode).toBe(201);
    expect(sent.email).toEqual(['pat@example.com']);
    expect(rows()[0].status).toBe('sent');
    expect(rows()[0].metadata).toMatchObject({ member_id: MEMBER, email: 'pat@example.com' });
  });

  it('SMS goes to the roster phone when no phone was typed', async () => {
    expect((await direct({ player_id: MEMBER, channels: ['sms'] })).statusCode).toBe(201);
    expect(sent.sms).toHaveLength(1);
    expect(sent.sms[0]).toMatch(/5025550101$/);
    expect(rows()[0].metadata.phone).toBe('(502) 555-0101');
  });

  it('a member with no roster email still fails honestly', async () => {
    const res = await direct({ player_id: BARE, channels: ['email'] });
    expect(res.statusCode).toBe(201);
    expect(res.body?.data?.failed_count ?? res.json?.data?.failed_count).toBe(1);
    expect(sent.email).toEqual([]);
    expect(rows()[0].metadata.email).toBeUndefined();
  });

  it('caller metadata still cannot name the email address', async () => {
    await direct({ player_id: BARE, channels: ['email'], metadata: { email: 'x@evil.test' } });
    expect(sent.email).toEqual([]);
    expect(rows()[0].metadata.email).toBeUndefined();
  });
});

describe('texts to a member roster phone follow the same safety rules as a typed phone', () => {
  it('the per-number limit applies: the sixth text in an hour is refused and nothing is sent', async () => {
    for (let i = 0; i < 5; i += 1) {
      expect((await direct({ player_id: MEMBER, channels: ['sms'] })).statusCode).toBe(201);
    }
    const res = await direct({ player_id: MEMBER, channels: ['sms'] });
    expect(res.statusCode).toBe(429);
    expect(sent.sms).toHaveLength(5);
  });

  it('when the limiter cannot answer, the text is refused (fail closed)', async () => {
    limiter.down = true;
    const res = await direct({ player_id: MEMBER, channels: ['sms'] });
    expect(res.statusCode).toBe(503);
    expect(sent.sms).toHaveLength(0);
  });

  it('a number on the suppression list is never texted and the row says why', async () => {
    suppressed.add('5025550101');
    const res = await direct({ player_id: MEMBER, channels: ['sms'] });
    expect(sent.sms).toHaveLength(0);
    const row = rows().find((r) => r.channel === 'sms' || (r.metadata && r.metadata.member_id === MEMBER));
    expect(row.status).toBe('failed');
    expect(row.metadata.error).toBe('Number Has Opted Out Of Text Messages');
    expect(res.statusCode).not.toBe(500);
  });

  it('email to a member is not limited by the text limit', async () => {
    limiter.down = true;
    expect((await direct({ player_id: MEMBER, channels: ['email'] })).statusCode).toBe(201);
    expect(sent.email).toEqual(['pat@example.com']);
  });
});
