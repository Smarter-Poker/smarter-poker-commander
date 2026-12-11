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
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';

const sent = { email: [], sms: [] };
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/emailSender', () => ({
  emailConfigured: () => true,
  sendCommanderEmail: vi.fn(async ({ to }) => { sent.email.push(to); return { ok: true, id: 're_1' }; }),
}));
vi.mock('../../src/lib/commander/twilio', () => ({
  isTwilioConfigured: () => true,
  sendSMS: vi.fn(async (to) => { sent.sms.push(to); return { success: true, messageId: 'SM1' }; }),
}));

const { default: send, memberContactForSend } = await import(routePath('pages/api/notifications/send.js'));
const MANAGER = staffRow('mgr-a', 12, 'manager');
const MEMBER = '11111111-1111-4111-8111-111111111111';
const BARE = '44444444-4444-4444-8444-444444444444';

beforeEach(() => {
  sent.email = []; sent.sms = [];
  resetCmdi({
    commander_staff: [MANAGER],
    commander_members: [
      { id: MEMBER, venue_id: 12, first_name: 'Pat', last_name: 'Player', email: 'pat@example.com', phone: '(502) 555-0101', membership_status: 'active' },
      { id: BARE, venue_id: 12, first_name: 'Bo', last_name: 'Bare', email: null, phone: null, membership_status: 'active' },
    ],
    commander_notifications: [],
  });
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
    await direct({ player_id: BARE, channels: ['in_app'], metadata: { email: 'x@evil.test' } });
    expect(rows()[0].metadata.email).toBeUndefined();
  });
});
