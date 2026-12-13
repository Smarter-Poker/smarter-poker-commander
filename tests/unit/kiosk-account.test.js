import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
import account, { cleanKioskProfile } from '../../pages/api/kiosk/account';
import signup from '../../pages/api/kiosk/member-signup';
import checkin from '../../pages/api/members/checkin';
import { kioskMembershipNeedsPayment } from '../../src/lib/commander/kioskMembership';
import { checkMemberScanEligibility } from '../../src/lib/commander/memberQrLookup';
const STAFF = staffRow('kiosk-brush', 12, 'brush');
const MEMBER = { id: 'm-1', venue_id: 12, first_name: 'Alex', last_name: 'Morgan', phone: '3125550100', email: 'alex@example.com', member_number: 'CLUB-00001', qr_code: 'CMD-12-private-token', membership_active: true, membership_status: 'active', comp_balance: 45, time_balance_minutes: 90, notes: 'Private Staff Note' };
beforeEach(() => {
  const db = resetWithExtras({ commander_staff: [STAFF], commander_members: [{ ...MEMBER }, { ...MEMBER, id: 'm-other', venue_id: 13, qr_code: 'CMD-13-other-token' }], poker_venues: [{ id: 12, name: 'Test Club', venue_type: 'poker_club' }], commander_checkins: [{ id: 'v-1', venue_id: 12, member_id: 'm-1', checked_in_at: '2026-12-12T12:00:00Z' }], commander_table_sessions: [], commander_comp_transactions: [], commander_self_exclusions: [] });
  db.rpcHandlers.commander_member_play_rewards = () => ({ data: { points: 100, hours: 10, tier: 'Gold' }, error: null });
});
const post = async (extra = {}, headers) => call(account, { method: 'POST', headers: headers ?? await staffHeader(STAFF), body: { venue_id: 12, qr_code: MEMBER.qr_code, ...extra } });
const profile = { first_name: 'Alex', last_name: 'Morgan', phone: '(312) 555-0199', email: 'new@example.com', address: { street: '1 Main St', city: 'Chicago' } };

describe('card-scoped kiosk account', () => {
  it('requires a signed staff terminal', async () => { expect((await post({}, {})).statusCode).toBe(401); });
  it('accepts scanner uppercase without accepting wildcard patterns', async () => {
    expect((await post({ qr_code: MEMBER.qr_code.toUpperCase() })).statusCode).toBe(200);
    expect((await post({ qr_code: 'CMD-12-%' })).statusCode).not.toBe(200);
  });
  it('refuses another venue and another club card', async () => {
    expect((await post({ venue_id: 13 })).statusCode).toBe(403);
    expect((await post({ qr_code: 'CMD-13-other-token' })).statusCode).toBe(404);
  });
  it('never accepts a predictable member number or UUID as proof of possession', async () => {
    expect((await post({ qr_code: MEMBER.member_number })).statusCode).toBe(404);
    expect((await post({ qr_code: MEMBER.id })).statusCode).toBe(404);
  });
  it('reads real scoped history and points without writing visits or exposing staff notes', async () => {
    const response = await post();
    expect(response.statusCode).toBe(200);
    expect(response.body.data.visits).toHaveLength(1);
    expect(response.body.data.rewards.points).toBe(100);
    expect(response.body.data.member).not.toHaveProperty('notes');
    expect(harness.db.tables.commander_checkins).toHaveLength(1);
  });
  it('reads member credits, linked player credits, recorded table time and explicit venue flags through their own scoped keys', async () => {
    const tables = harness.db.tables;
    tables.commander_members[0].user_id = 'profile-a';
    tables.commander_member_comp_log = [
      { id: 'member-credit', venue_id: 12, member_id: 'm-1', type: 'award', amount: 4, notes: 'Staff Only' },
      { id: 'wrong-member', venue_id: 12, member_id: 'm-other', type: 'award', amount: 20 },
    ];
    tables.commander_comp_transactions = [
      { id: 'linked-credit', venue_id: 12, player_id: 'profile-a', transaction_type: 'earn', amount: 3, balance_after: 8 },
      { id: 'other-venue', venue_id: 13, player_id: 'profile-a', transaction_type: 'earn', amount: 30 },
      { id: 'wrong-identity', venue_id: 12, player_id: 'm-1', transaction_type: 'earn', amount: 30 },
    ];
    tables.commander_time_purchases = [
      { id: 'cash', venue_id: 12, member_id: 'm-1', minutes_purchased: 30, payment_method: 'cash_at_table' },
      { id: 'prepaid', venue_id: 12, member_id: 'm-1', minutes_purchased: 15, payment_method: 'from_balance' },
      { id: 'other-member', venue_id: 12, member_id: 'm-other', minutes_purchased: 60, payment_method: 'cash_at_table' },
    ];
    tables.commander_player_preferences = [
      { venue_id: 12, player_id: 'profile-a', notification_preferences: { promotions: false, sms_enabled: true, phone: 'private' } },
      { venue_id: 13, player_id: 'profile-a', notification_preferences: { email: true } },
    ];
    const response = await post();
    expect(response.statusCode).toBe(200);
    const { member, points, linkedCredits, payments, preferences } = response.body.data;
    expect(member).not.toHaveProperty('user_id');
    expect(points).toEqual([{ id: 'member-credit', transaction_type: 'award', amount: 4, created_at: undefined }]);
    expect(linkedCredits.map(row => row.id)).toEqual(['linked-credit']);
    expect(linkedCredits[0].balance_after).toBe(8);
    expect(payments.map(row => row.id)).toEqual(['cash']);
    expect(payments[0]).not.toHaveProperty('amount');
    expect(preferences).toEqual({ promotions: false, sms: true });
    delete tables.commander_members[0].user_id;
    const unlinked = (await post()).body.data;
    expect(unlinked.linkedCredits).toEqual([]);
    expect(unlinked.preferences).toEqual({});
  });
  it('updates and reads back contact details while preserving all paid and compliance fields', async () => {
    const response = await post({ action: 'update', profile });
    expect(response.statusCode).toBe(200);
    expect(response.body.data.member.phone).toBe('3125550199');
    expect(harness.db.tables.commander_members[0]).toMatchObject({ comp_balance: 45, time_balance_minutes: 90, membership_status: 'active', notes: 'Private Staff Note' });
    expect((await post()).body.data.member.email).toBe('new@example.com');
  });
  it('shows paid activation from the cashier-owned status even when the legacy flag stays false', async () => {
    Object.assign(harness.db.tables.commander_members[0], { membership_active: false, membership_status: 'active', membership_expires: '2099-01-01T00:00:00Z' });
    const response = await post();
    expect(response.body.data.member).toMatchObject({ membership_active: true, membership_status: 'active', membership_payment_required: false });
    expect(harness.db.tables.commander_members[0].membership_active).toBe(false);
  });
  it('distinguishes expired and pending-payment displays and blocks banned members with 403', async () => {
    const row = harness.db.tables.commander_members[0];
    Object.assign(row, { membership_active: false, membership_status: 'active', membership_expires: '2000-01-01T00:00:00Z' });
    expect((await post()).body.data.member).toMatchObject({ membership_active: false, membership_status: 'expired', membership_payment_required: false });
    Object.assign(row, { membership_status: 'expired', membership_expires: null });
    expect((await post()).body.data.member.membership_payment_required).toBe(true);
    Object.assign(row, { membership_status: 'banned' });
    const bannedRead = await post();
    expect(bannedRead.statusCode).toBe(403);
    expect(bannedRead.body.code).toBe('MEMBER_BANNED');
    expect(bannedRead.body.data).toBeUndefined();
    const bannedUpdate = await post({ action: 'update', profile });
    expect(bannedUpdate.statusCode).toBe(403);
    expect(bannedUpdate.body.code).toBe('MEMBER_BANNED');
  });
  it('refuses balance, status and privilege injection', async () => {
    for (const key of ['comp_balance','time_balance_minutes','membership_active','membership_status','notes','venue_id','user_id']) expect((await post({ action: 'update', profile: { ...profile, [key]: 10000 } })).statusCode).toBe(400);
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(45);
  });
  it('distinguishes an unavailable history from an empty one', async () => {
    harness.db.failTables.commander_checkins = true;
    const response = await post();
    expect(response.statusCode).toBe(200);
    expect(response.body.data.visits).toBeNull();
    expect(response.body.data.unavailable).toContain('Visit History');
  });
  it('rejects invalid personal data', () => {
    expect(cleanKioskProfile({ ...profile, phone: '12' }).error).toMatch(/10-Digit/);
    expect(cleanKioskProfile({ ...profile, email: 'bad' }).error).toMatch(/Email/);
  });
});

describe('venue-specific kiosk membership activation', () => {
  it('clubs and unknown types require payment, casinos/home games/charities do not', () => {
    for (const type of ['poker_club','texas','club',null]) expect(kioskMembershipNeedsPayment(type)).toBe(true);
    for (const type of ['casino','home_group','home_game','charity']) expect(kioskMembershipNeedsPayment(type)).toBe(false);
  });
  it.each(['poker_club','casino','home_group','home_game','charity'])('persists the server-owned activation rule for %s', async type => {
    harness.db.tables.poker_venues[0].venue_type = type;
    const response = await call(signup, { method: 'POST', headers: await staffHeader(STAFF), body: { venue_id: 12, first_name: 'New', last_name: 'Player', phone: '7735550199', consent: true, membership_active: true, venue_type: 'casino' } });
    expect(response.statusCode).toBe(201);
    const made = harness.db.tables.commander_members.find(m => m.first_name === 'New');
    expect(made.membership_active).toBe(type !== 'poker_club');
    expect(made.time_balance_minutes).toBe(0);
    expect(response.body.data.membership_payment_required).toBe(type === 'poker_club');
    if (type === 'poker_club') {
      expect(made.membership_status).toBe('expired');
      const scanned = await checkMemberScanEligibility(harness.client(), { member: made, venueId: 12 });
      expect(scanned.code).toBe('MEMBERSHIP_PAYMENT_REQUIRED');
      const checked = await call(checkin, { method: 'POST', headers: await staffHeader(STAFF), body: { member_id: made.id } });
      expect(checked.statusCode).toBe(403);
      expect(harness.db.tables.commander_checkins).toHaveLength(1);
    }
  });
});
