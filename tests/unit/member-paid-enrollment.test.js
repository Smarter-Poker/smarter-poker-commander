/**
 * Atomic Paid Club Member Enrollment, Birth Month/Year Player Lookup,
 * Smarter.Poker Club Auto-Link / Invite Email, and Receipt + QR Sticker Print Tests.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async () => null),
  logAction: vi.fn(async () => null),
  AuditActions: {},
}));

const { default: enrollHandler } = await import('../../pages/api/members/enroll.js');
const { default: profilesSearchHandler } = await import('../../pages/api/members/profiles-search.js');
const { formatBirthMonthYear } = await import('../../src/lib/commander/clubAccountLink.js');
const { buildEnrollmentCombinedPrintHtml } = await import('../../src/lib/commander/memberCardPrint.js');
const { _resetStaffSecondFactorPolicyCacheForTests } = await import('../../src/lib/commander/auth.js');

const VENUE_ID = 1996;
const CASHIER = staffRow('cashier-1996', VENUE_ID, 'cashier', { pin: '4321', display_name: 'Alice Cashier' });
const DEALER = staffRow('dealer-1996', VENUE_ID, 'dealer', { pin: '5555', display_name: 'Bob Dealer' });
const FLOOR = staffRow('floor-1996', VENUE_ID, 'floor', { pin: '6666', display_name: 'Cara Floor' });

const PLAN_MONTHLY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PLAN_STANDARD_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const EXISTING_USER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SOCIAL_PAGE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

let originalFetch;
let resendCalls = [];

function setupEnrollDb(extra = {}) {
  const db = harness.reset({
    commander_staff: [CASHIER, DEALER, FLOOR],
    poker_venues: [{ id: VENUE_ID, name: 'Club JAQK', city: 'Louisville', state: 'KY', timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: VENUE_ID, room_open: true, desk_customization: {} }],
    commander_membership_plans: [
      {
        id: PLAN_MONTHLY_ID,
        venue_id: VENUE_ID,
        tier: 'monthly',
        name: 'Monthly Membership',
        price_daily: null,
        price_weekly: null,
        price_monthly: 25,
        price_yearly: null,
        is_active: true,
      },
      {
        id: PLAN_STANDARD_ID,
        venue_id: VENUE_ID,
        tier: 'standard',
        name: 'Standard',
        price_daily: null,
        price_weekly: null,
        price_monthly: 0,
        price_yearly: null,
        is_active: true,
      },
    ],
    commander_members: [],
    commander_cash_transactions: [],
    commander_member_invites: [],
    staff_second_factor_policy: [],
    commander_venue_followers: [],
    page_followers: [],
    social_pages: [
      { id: SOCIAL_PAGE_ID, slug: 'club-jaqk', name: 'Club JAQK', linked_venue_id: String(VENUE_ID), linked_entity_type: 'venue', linked_entity_id: String(VENUE_ID) },
    ],
    social_page_followers: [],
    profiles: [
      {
        id: EXISTING_USER_ID,
        username: 'riverviper65',
        display_name: 'Daniel B',
        full_name: 'Daniel Bekavac',
        first_name: 'Daniel',
        last_name: 'Bekavac',
        email: 'existing@example.com',
        avatar_url: 'https://smarter.poker/avatars/dan.jpg',
        birthday: '1983-02-13',
        birth_year: 1983,
      },
    ],
    ...extra,
  });

  installPinLimiter(db);

  const rpcCalls = [];
  db.rpcHandlers.commander_enroll_member_with_payment = (params) => {
    rpcCalls.push(params);
    const created = {
      id: '99999999-9999-4999-8999-999999999999',
      venue_id: params.p_venue,
      ...params.p_member,
      membership_tier: 'monthly',
      membership_status: 'active',
      membership_expires: '2027-01-12T00:00:00.000Z',
      created_at: '2026-12-13T01:40:00.000Z',
    };
    db.tables.commander_members.push(created);
    const tx = {
      id: '88888888-8888-4888-8888-888888888888',
      venue_id: params.p_venue,
      player_name: `${params.p_member.first_name} ${params.p_member.last_name}`,
      type: 'membership',
      amount: params.p_price,
      chip_count: params.p_price,
      payment_method: params.p_method,
      processed_by: params.p_actor,
      created_at: '2026-12-13T01:40:00.000Z',
    };
    return {
      data: {
        member: created,
        transaction: tx,
        member_id: created.id,
        plan_name: 'Monthly Membership',
        expires_at: created.membership_expires,
        membership: {
          membership_tier: 'monthly',
          membership_status: 'active',
          membership_expires: created.membership_expires,
        },
        replayed: false,
      },
      error: null,
    };
  };

  return { db, rpcCalls };
}

function validEnrollBody(overrides = {}) {
  return {
    venue_id: VENUE_ID,
    first_name: 'Jane',
    last_name: 'Doe',
    email: 'jane.new@example.com',
    phone: '(708) 555-0199',
    date_of_birth: '1990-05-14',
    id_type: 'drivers_license',
    id_number: 'D123-4567-8901',
    id_state: 'IL',
    id_expiry: '2029-05-14',
    waiver_accepted: true,
    photo_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    address: { street: '100 Main St', city: 'Chicago', state: 'IL', zip: '60601' },
    plan_id: PLAN_MONTHLY_ID,
    payment_method: 'cash',
    amount_collected: 30,
    staff_pin: '4321',
    operation_id: OP_ID,
    ...overrides,
  };
}

describe('Member Paid Enrollment, Birth Month/Year Search & Print', () => {
  beforeEach(() => {
    _resetStaffSecondFactorPolicyCacheForTests();
    originalFetch = globalThis.fetch;
    resendCalls = [];
    process.env.RESEND_API_KEY = 're_test_key';
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (String(url).includes('api.resend.com/emails')) {
        resendCalls.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ id: 'email_123' }), text: async () => '{}' };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete process.env.RESEND_API_KEY;
  });

  it('formatBirthMonthYear returns ONLY month and year (never exact day)', () => {
    expect(formatBirthMonthYear('1983-02-13', 1983)).toBe('Feb 1983');
    expect(formatBirthMonthYear(null, 1983)).toBe('1983');
    expect(formatBirthMonthYear(null, null)).toBeNull();
    expect(formatBirthMonthYear('1983-02-13', null)).not.toContain('13');
  });

  it('GET /api/members/profiles-search returns display_full_name and birth_month_year without leaking day, email, or phone', async () => {
    const { db } = setupEnrollDb();
    db.tables.hub_listed_profiles = db.tables.profiles.slice();
    const res = await call(profilesSearchHandler, {
      method: 'GET',
      query: { q: EXISTING_USER_ID, venue_id: String(VENUE_ID) },
      headers: await staffHeader(CASHIER),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.profiles).toHaveLength(1);
    const p = res.body.data.profiles[0];
    expect(p.display_full_name).toBe('Daniel Bekavac');
    expect(p.birth_month_year).toBe('Feb 1983');
    expect(p.birthday).toBeUndefined();
    expect(p.email).toBeUndefined();
    expect(p.phone).toBeUndefined();
  });

  it('POST /api/members/enroll refuses incomplete phone or missing email before touching DB', async () => {
    const { rpcCalls } = setupEnrollDb();
    const badPhone = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody({ phone: '708' }),
    });
    expect(badPhone.statusCode).toBe(400);
    expect(badPhone.body.error).toMatch(/Phone/i);

    const badEmail = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody({ email: 'not-an-email' }),
    });
    expect(badEmail.statusCode).toBe(400);
    expect(badEmail.body.error).toMatch(/Email/i);
    expect(rpcCalls).toHaveLength(0);
  });

  it('POST /api/members/enroll refuses No Plan / standard tier and short payment', async () => {
    const { rpcCalls } = setupEnrollDb();
    const noPlan = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody({ plan_id: PLAN_STANDARD_ID }),
    });
    expect(noPlan.statusCode).toBe(400);

    const shortPay = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody({ amount_collected: 10 }),
    });
    expect(shortPay.statusCode).toBe(400);
    expect(shortPay.body.error).toMatch(/25\.00/);
    expect(rpcCalls).toHaveLength(0);
  });

  it('POST /api/members/enroll refuses wrong Employee PIN or unauthorized role PIN with ZERO member creation', async () => {
    const { rpcCalls } = setupEnrollDb();
    const badPin = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody({ staff_pin: '0000' }),
    });
    expect(badPin.statusCode).toBe(401);
    expect(badPin.body.code).toBe('INVALID_PIN');

    const dealerPin = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: validEnrollBody({ staff_pin: '5555' }),
    });
    expect(dealerPin.statusCode).toBe(403);
    expect(dealerPin.body.code).toBe('FORBIDDEN_PIN_ROLE');
    expect(rpcCalls).toHaveLength(0);
  });

  it('POST /api/members/enroll creates member + payment atomically, calculates change, and sends Smarter.Poker signup invite email for new users', async () => {
    const { db, rpcCalls } = setupEnrollDb();
    const res = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: validEnrollBody({ amount_collected: 40, staff_pin: '4321' }),
    });
    expect(res.statusCode).toBe(201);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].p_price).toBe(25);
    expect(rpcCalls[0].p_member.id_number).toBe('D123-4567-8901');
    expect(res.body.data.amount_due).toBe(25);
    expect(res.body.data.amount_collected).toBe(40);
    expect(res.body.data.change_due).toBe(15);
    expect(res.body.data.account_link.status).toBe('invite_sent');
    expect(res.body.data.account_link.email_sent).toBe(true);

    // Invite stored hashed (never raw token) and emailed with /club-invite/ link
    const invites = db.tables.commander_member_invites;
    expect(invites).toHaveLength(1);
    expect(invites[0].token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(resendCalls).toHaveLength(1);
    expect(resendCalls[0].to).toEqual(['jane.new@example.com']);
    expect(resendCalls[0].html).toContain('https://smarter.poker/club-invite/');
  });

  it('POST /api/members/enroll auto-links existing Smarter.Poker email, adds club to their account, and emails confirmation', async () => {
    const { db, rpcCalls } = setupEnrollDb();
    const res = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody({ email: 'EXISTING@example.com', amount_collected: 25 }),
    });
    expect(res.statusCode).toBe(201);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].p_member.user_id).toBe(EXISTING_USER_ID);
    expect(res.body.data.account_link.status).toBe('linked_existing');
    expect(res.body.data.account_link.email_sent).toBe(true);

    // Connected to club across all World Hub tables
    expect(db.tables.commander_venue_followers).toHaveLength(1);
    expect(db.tables.page_followers).toHaveLength(1);
    expect(db.tables.social_page_followers).toHaveLength(1);
    expect(db.tables.commander_member_invites).toHaveLength(0);
    expect(resendCalls).toHaveLength(1);
    expect(resendCalls[0].subject).toMatch(/Added To Your Smarter\.Poker Account/i);
    expect(resendCalls[0].html).toContain('/hub/profile-edit');
  });

  it('POST /api/members/enroll enforces guardCageSecondFactor (SECOND_FACTOR_REQUIRED) before any DB write', async () => {
    const { rpcCalls } = setupEnrollDb({
      staff_second_factor_policy: [
        { scope: 'commander_cashier', enforce: true },
      ],
    });
    const res = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody(),
    });
    expect(res.statusCode).toBe(403);
    expect(res.body?.error?.code || res.body?.code).toBe('SECOND_FACTOR_REQUIRED');
    expect(rpcCalls).toHaveLength(0);
  });

  it('POST /api/members/enroll rejects unsafe photo_url schemes, invalid id_type, and oversized inputs before touching DB', async () => {
    const { rpcCalls } = setupEnrollDb();
    for (const badPhoto of [
      'javascript:alert(1)',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'http://insecure.example.com/pic.jpg',
      'data:text/html;base64,PGh0bWw+',
    ]) {
      const res = await call(enrollHandler, {
        method: 'POST',
        headers: await staffHeader(CASHIER),
        body: validEnrollBody({ photo_url: badPhoto }),
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('INVALID_PHOTO_URL');
    }

    const badIdType = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody({ id_type: 'fake_type' }),
    });
    expect(badIdType.statusCode).toBe(400);

    const longName = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody({ first_name: 'A'.repeat(101) }),
    });
    expect(longName.statusCode).toBe(400);
    expect(rpcCalls).toHaveLength(0);
  });

  it('POST /api/members/enroll allows legitimate idempotent retry through to SQL RPC replay and sanitizes raw Postgres 23505 errors', async () => {
    const { db, rpcCalls } = setupEnrollDb({
      commander_members: [
        {
          id: '99999999-9999-4999-8999-999999999999',
          venue_id: VENUE_ID,
          first_name: 'Jane',
          last_name: 'Doe',
          email: 'jane.new@example.com',
          phone: '(708) 555-0199',
        },
      ],
      commander_cash_transactions: [
        {
          id: '88888888-8888-4888-8888-888888888888',
          venue_id: VENUE_ID,
          idempotency_key: `cashier:${VENUE_ID}:enroll_${OP_ID}`,
        },
      ],
    });
    // Legitimate retry reaches SQL RPC instead of being blocked by pre-RPC DUPLICATE_MEMBER
    const retryRes = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody(),
    });
    expect(retryRes.statusCode).toBe(201);
    expect(rpcCalls).toHaveLength(1);

    // Raw Postgres constraint text on 23505 is NOT leaked to clients
    db.rpcHandlers.commander_enroll_member_with_payment = () => ({
      data: null,
      error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_internal_secret"' },
    });
    const rawConflict = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody(),
    });
    expect(rawConflict.statusCode).toBe(409);
    expect(rawConflict.body.error).not.toContain('uq_internal_secret');
  });

  it('POST /api/members/enroll rejects inactive staff PINs', async () => {
    const inactiveCashier = staffRow('cashier-inactive', VENUE_ID, 'cashier', {
      pin: '7777',
      display_name: 'Former Cashier',
      is_active: false,
    });
    const { rpcCalls } = setupEnrollDb({
      commander_staff: [CASHIER, DEALER, FLOOR, inactiveCashier],
    });
    const res = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: validEnrollBody({ staff_pin: '7777' }),
    });
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('INVALID_PIN');
    expect(rpcCalls).toHaveLength(0);
  });

  it('buildEnrollmentCombinedPrintHtml builds a plain black-on-white 2-page Receipt + QR Sticker document', () => {
    const combined = buildEnrollmentCombinedPrintHtml(
      '<html><head><style>.r{color:#000}</style></head><body><div class="r">PAYMENT RECEIPT $25.00</div></body></html>',
      '<html><head><style>.c{color:#000}</style></head><body><div class="c">MEMBER QR STICKER CLUB-00116</div></body></html>',
      'Jane Doe',
    );
    expect(combined).toContain('PAYMENT RECEIPT $25.00');
    expect(combined).toContain('MEMBER QR STICKER CLUB-00116');
    expect(combined).toContain('page-break-after: always');
    expect(combined).toContain('background: #fff; color: #000');
  });
});
