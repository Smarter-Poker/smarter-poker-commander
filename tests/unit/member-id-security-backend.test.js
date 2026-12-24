/**
 * Member ID Security, Onboarding Pre-Check, Lobby Pre-Fill, Retention Purge,
 * Digital Pass Delivery, Roster Filters, CSV Export Audit & Settings Suite (2026-12-13).
 *
 * Exercises real handlers, real auth.js, real roleGuard.js, and in-memory DB + Storage fake.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { waiverVersionFor } from '../../src/lib/commander/clubWaiver';

const V2 = waiverVersionFor('v2', 'I agree to follow all Club JAQK house rules.');

process.env.COMMANDER_SMS_HMAC_SECRET = process.env.COMMANDER_SMS_HMAC_SECRET || 'id-security-suite-sms-secret';

const logAuditMock = vi.fn(async () => null);
const logActionMock = vi.fn(async () => null);
const applyRateLimitMock = vi.fn(() => true);

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: applyRateLimitMock,
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: logAuditMock,
  logAction: logActionMock,
  AuditActions: { SETTINGS_UPDATE: { action: 'update', category: 'settings' } },
}));

const { default: preCheckHandler } = await import('../../pages/api/members/pre-check.js');
const { default: publicPrefillHandler } = await import('../../pages/api/public/member-prefill.js');
const { default: staffPrefillHandler } = await import('../../pages/api/members/prefill.js');
const { default: retentionPurgeHandler } = await import('../../pages/api/compliance/id-retention-purge.js');
const { default: enrollHandler } = await import('../../pages/api/members/enroll.js');
const { default: membersIndexHandler } = await import('../../pages/api/members/index.js');
const { default: memberByIdHandler } = await import('../../pages/api/members/[id].js');
const { default: idImagesHandler } = await import('../../pages/api/members/[id]/id-images.js');
const { default: lawfulErasureHandler } = await import('../../pages/api/compliance/lawful-erasure.js');
const { default: exportAuditHandler } = await import('../../pages/api/members/export-audit.js');
const { default: settingsHandler } = await import('../../pages/api/settings.js');
const { default: publicMemberPassHandler } = await import('../../pages/api/public/member-pass.js');
const { default: walletPassHandler } = await import('../../pages/api/members/wallet-pass.js');
const { default: resendInviteHandler } = await import('../../pages/api/members/[id]/resend-invite.js');
const { default: rotateQrHandler } = await import('../../pages/api/members/[id]/rotate-qr.js');
const { createMemberPassToken, verifyMemberPassToken } = await import('../../src/lib/commander/memberPassToken.js');
const { buildMemberInviteSmsBody } = await import('../../src/lib/commander/memberInviteSms.js');
const { computeAgeYears, isIsoDateInPast } = await import('../../src/lib/commander/idSecurityConfig.js');
const { _resetStaffSecondFactorPolicyCacheForTests } = await import('../../src/lib/commander/auth.js');
const { MEMBER_ID_BUCKET } = await import('../../src/lib/commander/memberIdStorage.js');
const { buildStaffActivityRow } = await import('../../src/lib/commander/staffAudit.js');
const { memberRowFor } = await import('../../src/lib/commander/memberPrivacy.js');
const nextConfigModule = await import('../../next.config.js');
const nextConfig = nextConfigModule.default || nextConfigModule;

const VENUE_ID = 1996;
const OTHER_VENUE_ID = 2099;
const OWNER = staffRow('10000000-0000-4000-8000-000000000001', VENUE_ID, 'owner', { pin: '9911', display_name: 'Olivia Owner' });
const MANAGER = staffRow('10000000-0000-4000-8000-000000000002', VENUE_ID, 'manager', { pin: '8822', display_name: 'Marcus Manager' });
const FLOOR = staffRow('10000000-0000-4000-8000-000000000003', VENUE_ID, 'floor', { pin: '5544', display_name: 'Fiona Floor' });
const CASHIER = staffRow('10000000-0000-4000-8000-000000000004', VENUE_ID, 'cashier', { pin: '4321', display_name: 'Carl Cashier' });
const DEALER = staffRow('10000000-0000-4000-8000-000000000005', VENUE_ID, 'dealer', { pin: '2211', display_name: 'Dan Dealer' });
const OTHER_OWNER = staffRow('10000000-0000-4000-8000-000000000099', OTHER_VENUE_ID, 'owner', { pin: '7777', display_name: 'Other Owner' });

const PLAN_MONTHLY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const USER_LINKED = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const MEM_1 = '11111111-1111-4111-8111-111111111111';
const MEM_2 = '22222222-2222-4222-8222-222222222222';
const MEM_3 = '33333333-3333-4333-8333-333333333333';
const MEM_4 = '44444444-4444-4444-8444-444444444444';

function installMemoryStorage(db) {
  const objects = new Map();
  const uploaded = [];
  const removed = [];
  const state = { objects, uploaded, removed, failPaths: new Set() };
  db.client.storage = {
    from: (bucket) => ({
      upload: async (path, body, opts) => {
        const key = `${bucket}/${path}`;
        objects.set(key, { body: Buffer.from(body), contentType: opts?.contentType });
        uploaded.push(key);
        return { data: { path }, error: null };
      },
      remove: async (paths) => {
        for (const p of paths) {
          if (state.failPaths.has(p)) {
            return { data: null, error: { message: 'forced storage removal failure' } };
          }
        }
        for (const p of paths) {
          const key = `${bucket}/${p}`;
          removed.push(key);
          objects.delete(key);
        }
        return { data: paths.map((name) => ({ name })), error: null };
      },
    }),
  };
  return state;
}

function setupDb(extra = {}) {
  const db = harness.reset({
    commander_staff: [OWNER, MANAGER, FLOOR, CASHIER, DEALER, OTHER_OWNER],
    poker_venues: [
      { id: VENUE_ID, name: 'Club JAQK', city: 'Louisville', state: 'KY', commander_enabled: true, timezone: 'America/Chicago', is_active: true },
      { id: OTHER_VENUE_ID, name: 'Disabled Club', city: 'Austin', state: 'TX', commander_enabled: false, is_active: true },
    ],
    commander_venue_settings: [
      {
        venue_id: VENUE_ID,
        room_open: true,
        house_rules: 'No angle shooting. Players must show valid photo ID.',
        sms_notifications_enabled: true,
        desk_customization: {
          tablet_ops: { auto_print_seat_ticket: true },
          id_security: {
            minimum_age: 21,
            require_front_and_back: true,
            require_waiver_on_enroll: true,
            waiver_version: 'v2',
            waiver_text: 'I agree to follow all Club JAQK house rules.',
            id_retention_days: 90,
          },
        },
      },
    ],
    commander_membership_plans: [
      {
        id: PLAN_MONTHLY_ID,
        venue_id: VENUE_ID,
        tier: 'monthly',
        name: 'Monthly Membership',
        price_monthly: 25,
        is_active: true,
      },
    ],
    commander_members: [],
    commander_member_prefills: [],
    commander_self_exclusions: [],
    commander_cash_transactions: [],
    commander_member_invites: [],
    commander_audit_logs: [],
    commander_activity_log: [],
    commander_player_preferences: [],
    notification_preferences: [],
    newsletter_subscribers: [],
    staff_second_factor_policy: [],
    commander_venue_followers: [],
    page_followers: [],
    social_pages: [],
    social_page_followers: [],
    profiles: [],
    ...extra,
  });

  installPinLimiter(db);
  db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: false, error: null });
  const rpcCalls = [];
  db.rpcHandlers.commander_enroll_member_with_payment = (params) => {
    rpcCalls.push(params);
    const created = {
      id: '99999999-9999-4999-8999-999999999999',
      venue_id: params.p_venue,
      ...params.p_member,
      card_version: 1,
      membership_tier: 'monthly',
      membership_status: 'active',
      membership_expires: '2027-01-12T00:00:00.000Z',
      created_at: '2026-12-13T16:00:00.000Z',
    };
    db.tables.commander_members.push(created);
    return {
      data: {
        member: created,
        transaction: {
          id: '88888888-8888-4888-8888-888888888888',
          venue_id: params.p_venue,
          player_name: `${params.p_member.first_name} ${params.p_member.last_name}`,
          type: 'membership',
          amount: params.p_price,
          payment_method: params.p_method,
          processed_by: params.p_actor,
          created_at: '2026-12-13T16:00:00.000Z',
        },
        member_id: created.id,
        plan_name: 'Monthly Membership',
        expires_at: created.membership_expires,
        replayed: false,
      },
      error: null,
    };
  };
  const storage = installMemoryStorage(db);
  return { db, storage, rpcCalls };
}

function validEnrollPayload(overrides = {}) {
  return {
    venue_id: VENUE_ID,
    first_name: 'Jordan',
    last_name: 'Vega',
    email: 'jordan.vega@example.com',
    phone: '(708) 387-0199',
    date_of_birth: '1990-05-14',
    id_type: 'drivers_license',
    id_number: 'D123-4567-8901',
    id_state: 'IL',
    id_expiry: '2029-05-14',
    plan_id: PLAN_MONTHLY_ID,
    payment_method: 'cash',
    amount_collected: 25,
    staff_pin: '4321',
    operation_id: OP_ID,
    waiver_accepted: true,
    waiver_signer_name: 'Jordan Vega',
    ...overrides,
  };
}

let origFetch;
beforeEach(() => {
  _resetStaffSecondFactorPolicyCacheForTests();
  logAuditMock.mockClear();
  logActionMock.mockClear();
  applyRateLimitMock.mockClear();
  origFetch = globalThis.fetch;
  // Enrollment can send a welcome email. No unit fixture should contact
  // the provider. Delivery-specific tests install their own detailed mock.
  globalThis.fetch = vi.fn(async () => {
    throw new Error('External delivery disabled in the member security suite');
  });
  vi.stubEnv('SUPABASE_JWT_SECRET', 'id-security-suite-jwt-secret');
  vi.stubEnv('RESEND_API_KEY', 're_test_id_security');
});

afterEach(() => {
  globalThis.fetch = origFetch;
  vi.unstubAllEnvs();
});

describe('1. POST /api/members/pre-check (Duplicate, RG Fail-Closed & Policy)', () => {
  it('enforces auth/roles/cross-venue, detects id_number & name+dob duplicates without leaking raw id_number, and fails closed 503 on RG error', async () => {
    const { db } = setupDb({
      commander_members: [
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          member_number: 'CLUB-00001',
          first_name: 'Sam',
          last_name: 'Rivera',
          date_of_birth: '1988-03-10',
          id_number: 'DL-998877',
          id_state: 'KY',
          membership_status: 'active',
          membership_tier: 'monthly',
          membership_expires: '2027-01-01T00:00:00.000Z',
          membership_active: true,
          total_visits: 12,
          user_id: USER_LINKED,
          notes: null,
        },
        {
          id: MEM_2,
          venue_id: VENUE_ID,
          member_number: 'CLUB-00002',
          first_name: 'Banned',
          last_name: 'Player',
          date_of_birth: '1985-07-04',
          id_number: 'DL-BANNED1',
          id_state: 'KY',
          membership_status: 'banned',
          membership_active: false,
          total_visits: 2,
          notes: null,
        },
      ],
    });

    // Dealer refused 403
    const denied = await call(preCheckHandler, {
      method: 'POST',
      headers: await staffHeader(DEALER),
      body: { venue_id: VENUE_ID, id_number: 'DL-998877' },
    });
    expect(denied.statusCode).toBe(403);

    // Cross-venue refused 403
    const cross = await call(preCheckHandler, {
      method: 'POST',
      headers: await staffHeader(OTHER_OWNER),
      body: { venue_id: VENUE_ID, id_number: 'DL-998877' },
    });
    expect(cross.statusCode).toBe(403);

    // Duplicate match by id_number (case-insensitive) — NEVER leaks raw id_number!
    // L1: Cashier (non-supervisor) does NOT receive match_reason; Supervisor (FLOOR) does.
    const byId = await call(preCheckHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { venue_id: VENUE_ID, id_number: 'dl-998877', id_state: 'KY' },
    });
    expect(byId.statusCode).toBe(200);
    expect(byId.body.data.duplicate_member).toMatchObject({
      id: MEM_1,
      member_number: 'CLUB-00001',
      first_name: 'Sam',
      last_name: 'Rivera',
      total_visits: 12,
    });
    expect(byId.body.data.duplicate_member.match_reason).toBeUndefined();
    expect(byId.body.data.duplicate_member.id_number).toBeUndefined();
    expect(JSON.stringify(byId.body)).not.toContain('DL-998877');
    expect(byId.body.data.excluded).toBe(false);
    expect(byId.body.data.id_security).toMatchObject({ minimum_age: 21, waiver_version: V2 });
    expect(byId.body.data.house_rules).toContain('valid photo ID');

    const byIdFloor = await call(preCheckHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { venue_id: VENUE_ID, id_number: 'dl-998877', id_state: 'KY' },
    });
    expect(byIdFloor.statusCode).toBe(200);
    expect(byIdFloor.body.data.duplicate_member.match_reason).toBe('id_number');

    // Duplicate match by name + DOB when id_number omitted, plus banned detection
    const byNameDobBanned = await call(preCheckHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { venue_id: VENUE_ID, first_name: 'banned', last_name: 'player', date_of_birth: '1985-07-04' },
    });
    expect(byNameDobBanned.statusCode).toBe(200);
    expect(byNameDobBanned.body.data.duplicate_member.match_reason).toBe('name_dob');
    expect(byNameDobBanned.body.data.excluded).toBe(true);
    expect(byNameDobBanned.body.data.exclusion_reason).toBeTruthy();

    // Fail closed 503 when commander_self_exclusions lookup fails
    db.failTables.commander_self_exclusions = true;
    const rgFail = await call(preCheckHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { venue_id: VENUE_ID, id_number: 'DL-998877' },
    });
    expect(rgFail.statusCode).toBe(503);
    expect(rgFail.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
  });
});

describe('2. Lobby / Counter QR Self-Pre-Fill APIs (/api/public/member-prefill & /api/members/prefill)', () => {
  it('validates club, creates 15-min single-use code, enforces cross-venue QR check, and consumes atomically once', async () => {
    const { db } = setupDb();

    // Public GET validates commander_enabled
    const okClub = await call(publicPrefillHandler, { method: 'GET', query: { venue: String(VENUE_ID) } });
    expect(okClub.statusCode).toBe(200);
    expect(okClub.body.data).toEqual({
      venue_id: VENUE_ID,
      venue_name: 'Club JAQK',
      waiver: { version: V2, text: 'I agree to follow all Club JAQK house rules.' },
    });

    const disabledClub = await call(publicPrefillHandler, { method: 'GET', query: { venue: String(OTHER_VENUE_ID) } });
    expect(disabledClub.statusCode).toBe(404);

    // Public POST rejects bad phone/email
    const badPhone = await call(publicPrefillHandler, {
      method: 'POST',
      body: { venue_id: VENUE_ID, email: 'player@example.com', phone: '12345' },
    });
    expect(badPhone.statusCode).toBe(400);

    // Public POST mints 6-char unambiguous code
    const created = await call(publicPrefillHandler, {
      method: 'POST',
      body: {
        venue_id: VENUE_ID,
        email: 'Lobby.Player@Example.com',
        phone: '(502) 555-0144',
        first_name: 'Taylor',
        last_name: 'Brooks',
      },
    });
    expect(created.statusCode).toBe(201);
    const { code, qr_payload, expires_at, venue_name } = created.body.data;
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(qr_payload).toBe(`PREFILL:${VENUE_ID}:${code}`);
    expect(venue_name).toBe('Club JAQK');
    expect(Date.parse(expires_at)).toBeGreaterThan(Date.now() + 10 * 60 * 1000);

    // Staff prefill rejects dealer (403) and cross-venue QR payload (403)
    expect((await call(staffPrefillHandler, {
      method: 'POST',
      headers: await staffHeader(DEALER),
      body: { code },
    })).statusCode).toBe(403);

    const crossQr = await call(staffPrefillHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { code: `PREFILL:${OTHER_VENUE_ID}:${code}` },
    });
    expect(crossQr.statusCode).toBe(403);
    expect(crossQr.body.code).toBe('CROSS_VENUE_PREFILL');

    // Staff consumes via scanned QR string -> 200 and purges transient PII immediately (M1)
    const consumed = await call(staffPrefillHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { code: qr_payload },
    });
    expect(consumed.statusCode).toBe(200);
    expect(consumed.body.data).toEqual({
      email: 'lobby.player@example.com',
      phone: '+15025550144',
      first_name: 'Taylor',
      last_name: 'Brooks',
    });
    expect(db.tables.commander_member_prefills).toHaveLength(0);

    // Second consume attempt fails 404 (single-use!)
    const replay = await call(staffPrefillHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { code },
    });
    expect(replay.statusCode).toBe(404);
    expect(replay.body.code).toBe('PREFILL_NOT_FOUND');

    // Expired prefill fails 404
    db.tables.commander_member_prefills.push({
      id: 'exp-1',
      venue_id: VENUE_ID,
      code: 'EXPD22',
      email: 'old@example.com',
      phone: '5025550199',
      expires_at: new Date(Date.now() - 60_000).toISOString(),
      consumed_at: null,
    });
    const expiredRes = await call(staffPrefillHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { code: 'EXPD22' },
    });
    expect(expiredRes.statusCode).toBe(404);
  });
});

describe('3. GET/POST /api/compliance/id-retention-purge (Manager-Only Purge & Access Audit)', () => {
  it('enforces MANAGER_ROLES, counts only eligible expired members, returns ID access audit logs, requires manager PIN, and fails closed per member on Storage error', async () => {
    const oldDate = new Date(Date.now() - 120 * 86400000).toISOString();
    const recentDate = new Date(Date.now() - 10 * 86400000).toISOString();
    const front1 = `${VENUE_ID}/${MEM_1}/front-11111111-1111-4111-8111-111111111111.jpg`;
    const back1 = `${VENUE_ID}/${MEM_1}/back-11111111-1111-4111-8111-111111111112.jpg`;
    const front2 = `${VENUE_ID}/${MEM_2}/front-22222222-2222-4222-8222-222222222221.jpg`;
    const frontActive = `${VENUE_ID}/${MEM_3}/front-33333333-3333-4333-8333-333333333331.jpg`;

    const { db, storage } = setupDb({
      commander_members: [
        // Eligible #1: expired 120d ago, old ID images -> PURGE
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          first_name: 'Old',
          last_name: 'Expired',
          membership_status: 'expired',
          membership_active: false,
          membership_expires: oldDate,
          id_front_storage_path: front1,
          id_back_storage_path: back1,
          id_images_captured_at: oldDate,
          comp_balance: 50,
        },
        // Eligible #2: will simulate Storage failure -> MUST FAIL CLOSED
        {
          id: MEM_2,
          venue_id: VENUE_ID,
          first_name: 'Storage',
          last_name: 'FailCase',
          membership_status: 'expired',
          membership_active: false,
          membership_expires: oldDate,
          id_front_storage_path: front2,
          id_back_storage_path: null,
          id_images_captured_at: oldDate,
        },
        // NOT eligible: active member with old photo
        {
          id: MEM_3,
          venue_id: VENUE_ID,
          first_name: 'Active',
          last_name: 'Regular',
          membership_status: 'active',
          membership_active: true,
          membership_expires: new Date(Date.now() + 30 * 86400000).toISOString(),
          id_front_storage_path: frontActive,
          id_back_storage_path: null,
          id_images_captured_at: oldDate,
        },
        // NOT eligible: expired but captured only 10d ago
        {
          id: MEM_4,
          venue_id: VENUE_ID,
          first_name: 'Recent',
          last_name: 'Expired',
          membership_status: 'expired',
          membership_active: false,
          membership_expires: recentDate,
          id_front_storage_path: `${VENUE_ID}/${MEM_4}/front-44444444-4444-4444-8444-444444444441.jpg`,
          id_back_storage_path: null,
          id_images_captured_at: recentDate,
        },
      ],
      commander_audit_logs: [
        {
          id: 'aud-1',
          venue_id: VENUE_ID,
          staff_id: FLOOR.id,
          action: 'id_image_viewed',
          action_category: 'admin',
          target_type: 'member',
          target_id: MEM_1,
          metadata: { target_name: 'Old Expired', side: 'front', verifier_id: OWNER.id, verifier_name: 'Olivia Owner' },
          created_at: new Date().toISOString(),
        },
      ],
    });
    storage.objects.set(`${MEMBER_ID_BUCKET}/${front1}`, { body: Buffer.from('a') });
    storage.objects.set(`${MEMBER_ID_BUCKET}/${back1}`, { body: Buffer.from('b') });
    storage.objects.set(`${MEMBER_ID_BUCKET}/${front2}`, { body: Buffer.from('c') });
    storage.failPaths.add(front2);

    // Lower roles refused 403
    for (const nonMgr of [CASHIER, FLOOR, DEALER]) {
      expect((await call(retentionPurgeHandler, { method: 'GET', headers: await staffHeader(nonMgr) })).statusCode).toBe(403);
      expect((await call(retentionPurgeHandler, { method: 'POST', headers: await staffHeader(nonMgr), body: { pin: '9911' } })).statusCode).toBe(403);
    }

    // Manager GET returns eligible_count = 2 and audit logs ("Who Viewed Whose ID")
    const getRes = await call(retentionPurgeHandler, { method: 'GET', headers: await staffHeader(OWNER) });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.id_retention_days).toBe(90);
    expect(getRes.body.data.eligible_count).toBe(2);
    expect(getRes.body.data.audit_logs).toHaveLength(1);
    expect(getRes.body.data.audit_logs[0]).toMatchObject({
      action: 'id_image_viewed',
      actor_name: 'Fiona Floor',
      verifier_name: 'Olivia Owner',
      target_name: 'Old Expired',
      side: 'front',
    });

    // POST rejects Floor PIN (must be MANAGER_ROLES!)
    const floorPin = await call(retentionPurgeHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { pin: '5544' },
    });
    expect(floorPin.statusCode).toBe(403);
    expect(floorPin.body.code).toBe('FORBIDDEN_PIN_ROLE');

    // POST with Owner PIN claims DB CAS FIRST then deletes Storage:
    // MEM_1 succeeds cleanly; MEM_2 claims DB CAS then logs structured error & increments failed_count when Storage errors; MEM_3 (active) untouched.
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const purgeRes = await call(retentionPurgeHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { pin: '9911' },
    });
    expect(purgeRes.statusCode).toBe(200);
    expect(purgeRes.body.data.purged_count).toBe(1);
    expect(purgeRes.body.data.failed_count).toBe(1);
    expect(purgeRes.body.data.skipped_count).toBe(0);
    expect(purgeRes.body.data.remaining_eligible).toBe(1);
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining('storage delete failed after DB CAS claim'),
      expect.objectContaining({ member_id: MEM_2, venue_id: VENUE_ID }),
    );
    errSpy.mockRestore();

    const m1 = db.tables.commander_members.find((m) => m.id === MEM_1);
    expect(m1.id_front_storage_path).toBeNull();
    expect(m1.id_back_storage_path).toBeNull();
    expect(m1.id_images_captured_at).toBeNull();
    expect(m1.comp_balance).toBe(50); // financial/membership history untouched!
    expect(storage.removed).toEqual(expect.arrayContaining([`${MEMBER_ID_BUCKET}/${front1}`, `${MEMBER_ID_BUCKET}/${back1}`]));

    // MEM_2 was claimed via DB CAS before Storage deletion was attempted (C1: never delete Storage before DB CAS)
    const m2 = db.tables.commander_members.find((m) => m.id === MEM_2);
    expect(m2.id_front_storage_path).toBeNull();

    // MEM_3 active -> untouched!
    const m3 = db.tables.commander_members.find((m) => m.id === MEM_3);
    expect(m3.id_front_storage_path).toBe(frontActive);
    expect(logAuditMock).toHaveBeenCalledWith(expect.objectContaining({ action: 'id_retention_purge' }));
  });
});

describe('4. POST /api/members/enroll (Age Gate, Expired ID Override, ID Exception, Waiver, Digital Pass Delivery)', () => {
  it('enforces minimum_age, expired ID supervisor override, ID exception PIN, waiver persistence, and delivers signed digital_pass_url in response + email + SMS', async () => {
    const sentEmails = [];
    const sentSms = [];
    globalThis.fetch = vi.fn(async (url, opts) => {
      const u = String(url);
      if (u.includes('api.resend.com/emails')) {
        sentEmails.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ id: 'em_1' }), text: async () => '{}' };
      }
      if (u.includes('/api/internal/commander-sms')) {
        sentSms.push(JSON.parse(JSON.parse(opts.body).payload));
        return { ok: true, status: 200, json: async () => ({ ok: true, sid: 'sm_1' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const { rpcCalls } = setupDb();
    const cashierHdr = await staffHeader(CASHIER);

    // 1. Underage player (age 19 when minimum_age is 21) -> 400 UNDER_MINIMUM_AGE, ZERO RPC calls
    const youngDob = `${new Date().getUTCFullYear() - 19}-06-15`;
    const underageRes = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({ date_of_birth: youngDob }),
    });
    expect(underageRes.statusCode).toBe(400);
    expect(underageRes.body.code).toBe('UNDER_MINIMUM_AGE');
    expect(underageRes.body.error).toContain('21');
    expect(rpcCalls).toHaveLength(0);

    // 2. Explicit waiver_accepted: false when venue requires waiver -> 400 WAIVER_REQUIRED
    const noWaiverRes = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({ waiver_accepted: false }),
    });
    expect(noWaiverRes.statusCode).toBe(400);
    expect(noWaiverRes.body.code).toBe('WAIVER_REQUIRED');
    expect(rpcCalls).toHaveLength(0);

    // 3. Expired ID without override PIN -> 400 ID_EXPIRED_OVERRIDE_REQUIRED
    const expiredNoPin = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({ id_expiry: '2020-01-01' }),
    });
    expect(expiredNoPin.statusCode).toBe(400);
    expect(expiredNoPin.body.code).toBe('ID_EXPIRED_OVERRIDE_REQUIRED');

    // 4. Expired ID with CASHIER PIN -> 403 FORBIDDEN_OVERRIDE_PIN
    const expiredCashierPin = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({ id_expiry: '2020-01-01', expired_id_override_pin: '4321' }),
    });
    expect(expiredCashierPin.statusCode).toBe(403);
    expect(expiredCashierPin.body.code).toBe('FORBIDDEN_OVERRIDE_PIN');

    // 5. ID exception without Supervisor PIN -> 403 ID_EXCEPTION_PIN_REQUIRED
    const excCashierPin = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({ id_exception_reason: 'Foreign passport, no back barcode', id_exception_pin: '4321' }),
    });
    expect(excCashierPin.statusCode).toBe(403);
    expect(excCashierPin.body.code).toBe('ID_EXCEPTION_PIN_REQUIRED');
    expect(rpcCalls).toHaveLength(0);

    // 6. Full valid enrollment with Floor override PIN + Owner exception PIN + Waiver accepted
    const okRes = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({
        id_expiry: '2020-01-01',
        expired_id_override_pin: '5544',
        id_exception_reason: 'Temporary paper renewal permit',
        id_exception_pin: '9911',
        waiver_accepted: true,
        waiver_signer_name: 'Jordan Vega',
      }),
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.body.data.member.waiver_signed_at).toBeTruthy();
    expect(okRes.body.data.member.waiver_version).toBe(V2);
    expect(okRes.body.data.member.waiver_signer_name).toBe('Jordan Vega');
    expect(okRes.body.data.member.id_exception_reason).toBe('Temporary paper renewal permit');
    expect(okRes.body.data.member.id_exception_approved_by).toBe(OWNER.id);
    // Cashier response strips raw id_number and provides masked status!
    expect(okRes.body.data.member.id_number).toBeUndefined();
    expect(okRes.body.data.member.id_number_masked).toBe('••••8901');

    // Signed Digital Member Pass URL minted & verifiable + delivered in Email AND SMS!
    const passUrl = okRes.body.data.digital_pass_url;
    expect(passUrl).toMatch(/^https:\/\/commander\.smarter\.poker\/commander\/pass\/mp1\./);
    const token = decodeURIComponent(passUrl.split('/commander/pass/')[1]);
    expect(verifyMemberPassToken(token)).toMatchObject({
      valid: true,
      memberId: '99999999-9999-4999-8999-999999999999',
      venueId: VENUE_ID,
      cardVersion: 1,
    });

    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].html).toContain(passUrl);
    expect(sentEmails[0].text).toContain(passUrl);
    expect(sentSms).toHaveLength(1);
    expect(sentSms[0].body).toContain(passUrl);
    expect(sentSms[0].body.length).toBeLessThanOrEqual(480);
    expect(sentSms[0].body).toMatch(/Reply STOP To Opt Out\.$/);

    // Audit entries logged for both expired_id_override and id_capture_exception
    const auditActions = logAuditMock.mock.calls.map(([arg]) => arg?.action);
    expect(auditActions).toContain('expired_id_override');
    expect(auditActions).toContain('id_capture_exception');

    // SMS helper keeps <= 480 chars and STOP footer even with very long inputs + digitalPassUrl
    const longSms = buildMemberInviteSmsBody({
      venueName: 'Very Long Championship Poker Club Name '.repeat(5),
      mode: 'invite',
      inviteUrl: `https://smarter.poker/club-invite/${'a'.repeat(80)}`,
      digitalPassUrl: passUrl,
    });
    expect(longSms.length).toBeLessThanOrEqual(480);
    expect(longSms).toMatch(/Reply STOP To Opt Out\.$/);
  });
});

describe('5. GET /api/members Filters (missing_id, unlinked), POST /api/members/export-audit & PUT /api/settings id_security', () => {
  it('gates filter=missing_id to ID_DOCUMENT_VIEW_ROLES, supports filter=unlinked, audits CSV export, and validates desk_customization.id_security', async () => {
    const { db } = setupDb({
      commander_members: [
        // Complete valid ID, linked
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          first_name: 'Complete',
          last_name: 'Member',
          id_number: 'DL-1111',
          id_front_storage_path: `${VENUE_ID}/${MEM_1}/front-11111111-1111-4111-8111-111111111111.jpg`,
          id_back_storage_path: `${VENUE_ID}/${MEM_1}/back-11111111-1111-4111-8111-111111111112.jpg`,
          id_expiry: '2030-01-01',
          user_id: USER_LINKED,
          membership_status: 'active',
        },
        // Missing back photo, unlinked
        {
          id: MEM_2,
          venue_id: VENUE_ID,
          first_name: 'NoBack',
          last_name: 'Unlinked',
          id_number: 'DL-2222',
          id_front_storage_path: `${VENUE_ID}/${MEM_2}/front-22222222-2222-4222-8222-222222222221.jpg`,
          id_back_storage_path: null,
          id_expiry: '2030-01-01',
          user_id: null,
          membership_status: 'active',
        },
        // Expired ID, linked
        {
          id: MEM_3,
          venue_id: VENUE_ID,
          first_name: 'Expired',
          last_name: 'Driver',
          id_number: 'DL-3333',
          id_front_storage_path: `${VENUE_ID}/${MEM_3}/front-33333333-3333-4333-8333-333333333331.jpg`,
          id_back_storage_path: `${VENUE_ID}/${MEM_3}/back-33333333-3333-4333-8333-333333333332.jpg`,
          id_expiry: '2021-01-01',
          user_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          membership_status: 'active',
        },
      ],
    });

    // Cashier refused 403 on filter=missing_id
    const cashierMissingId = await call(membersIndexHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { venue_id: String(VENUE_ID), filter: 'missing_id' },
    });
    expect(cashierMissingId.statusCode).toBe(403);

    // Floor allowed on filter=missing_id -> returns MEM_2 (missing back) and MEM_3 (expired)
    const floorMissingId = await call(membersIndexHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR),
      query: { venue_id: String(VENUE_ID), filter: 'missing_id' },
    });
    expect(floorMissingId.statusCode).toBe(200);
    const missingIds = floorMissingId.body.data.members.map((m) => m.id).sort();
    expect(missingIds).toEqual([MEM_2, MEM_3].sort());

    // Cashier allowed on filter=unlinked -> returns MEM_2 only
    const unlinkedRes = await call(membersIndexHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { venue_id: String(VENUE_ID), filter: 'unlinked' },
    });
    expect(unlinkedRes.statusCode).toBe(200);
    expect(unlinkedRes.body.data.members.map((m) => m.id)).toEqual([MEM_2]);

    // CSV Export Audit: refuses Floor/Cashier (403), succeeds & logs for Manager
    expect((await call(exportAuditHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { row_count: 50, format: 'csv' },
    })).statusCode).toBe(403);

    const exportOk = await call(exportAuditHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { row_count: 50, format: 'csv', filters: { status: 'active' } },
    });
    expect(exportOk.statusCode).toBe(200);
    expect(exportOk.body.data.audited).toBe(true);
    expect(logAuditMock).toHaveBeenCalledWith(expect.objectContaining({ action: 'members_csv_exported' }));

    // Settings validation for desk_customization.id_security
    for (const badIdSec of [
      { minimum_age: 19 },
      { minimum_age: true },
      { require_front_and_back: 'yes' },
      { waiver_version: 'v'.repeat(33) },
      { waiver_text: 'x'.repeat(12001) },
      { id_retention_days: 15 },
      { id_retention_days: 4000 },
      { id_retention_days: 90.5 },
    ]) {
      const badRes = await call(settingsHandler, {
        method: 'PUT',
        headers: await staffHeader(OWNER),
        body: { desk_customization: { id_security: badIdSec } },
      });
      expect(badRes.statusCode, JSON.stringify(badIdSec)).toBe(400);
    }

    // Valid PUT merges id_security, drops unknown extra keys, and preserves tablet_ops!
    const saveRes = await call(settingsHandler, {
      method: 'PUT',
      headers: await staffHeader(OWNER),
      body: {
        desk_customization: {
          id_security: {
            minimum_age: 18,
            id_retention_days: 180,
            unknown_injected_key: 'dropped',
          },
        },
      },
    });
    expect(saveRes.statusCode).toBe(200);
    const savedDesk = db.tables.commander_venue_settings[0].desk_customization;
    expect(savedDesk.tablet_ops).toEqual({ auto_print_seat_ticket: true });
    expect(savedDesk.id_security).toEqual({
      minimum_age: 18,
      require_front_and_back: true,
      require_waiver_on_enroll: true,
      waiver_method: 'both',
      waiver_version: 'v2',
      waiver_text: 'I agree to follow all Club JAQK house rules.',
      id_retention_days: 180,
    });
    expect(savedDesk.id_security.unknown_injected_key).toBeUndefined();
  });
});

describe('6. Security Review Hardening Regressions (H1-H7, M1-M8, L1-L3)', () => {
  const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  it('H1 + H6 + H7 + L2: enroll refuses omitted waiver, blocks banned/excluded normalized id_number & email-when-phone-present, accepts TD1 id_card, and never spoofs failed compliance patch', async () => {
    const { db } = setupDb({
      commander_members: [
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          first_name: 'Banned',
          last_name: 'Player',
          email: 'banned.user@example.com',
          phone: '(555) 123-4567',
          id_number: 'D123-4567',
          membership_status: 'banned',
          membership_active: false,
          notes: '',
        },
      ],
    });
    const cashierHdr = await staffHeader(CASHIER);
    const baseBody = (overrides = {}) => ({
      venue_id: VENUE_ID,
      first_name: 'Fresh',
      last_name: 'Applicant',
      email: 'fresh.applicant@example.com',
      phone: '(502) 555-0188',
      date_of_birth: '1990-05-14',
      id_type: 'id_card',
      id_number: 'C01234567',
      id_state: 'USA',
      id_expiry: '2032-05-14',
      plan_id: PLAN_MONTHLY_ID,
      payment_method: 'cash',
      amount_collected: 25,
      staff_pin: '4321',
      operation_id: OP_ID,
      waiver_accepted: true,
      send_sms: false,
      ...overrides,
    });

    // H1: Omitting waiver_accepted (or sending null/"false") MUST fail 400 WAIVER_REQUIRED
    for (const badWaiver of [undefined, null, '', 0, 'false', false]) {
      const res = await call(enrollHandler, {
        method: 'POST',
        headers: cashierHdr,
        body: baseBody({ waiver_accepted: badWaiver }),
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('WAIVER_REQUIRED');
    }

    // H6: Banned member with normalized id_number (D1234567 vs stored D123-4567) blocked 403 MEMBER_RESTRICTED
    const bannedById = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: baseBody({ id_number: 'D1234567' }),
    });
    expect(bannedById.statusCode).toBe(403);
    expect(bannedById.body.code).toBe('MEMBER_RESTRICTED');

    // H6: Normalized phone punctuation mismatch ("5551234567" vs stored "(555) 123-4567") AND excluded email when different phone is supplied
    const excludedByPhoneFormat = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: baseBody({ phone: '5551234567' }),
    });
    expect(excludedByPhoneFormat.statusCode).toBe(403);
    expect(excludedByPhoneFormat.body.code).toBe('MEMBER_RESTRICTED');

    const excludedByEmailWithPhone = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: baseBody({ phone: '5025559999', email: 'BANNED.USER@example.com' }),
    });
    expect(excludedByEmailWithPhone.statusCode).toBe(403);
    expect(excludedByEmailWithPhone.body.code).toBe('MEMBER_RESTRICTED');

    // H7 + H1 atomic compliance: TD1 id_card succeeds 201 and passes waiver fields atomically inside p_member
    // with ZERO non-atomic post-RPC commander_members.update calls!
    let capturedRpcMember = null;
    db.rpcHandlers.commander_enroll_member_with_payment = (params) => {
      capturedRpcMember = params.p_member;
      return {
        data: {
          member: {
            id: '88888888-8888-4888-8888-888888888888',
            venue_id: params.p_venue,
            ...params.p_member,
            membership_tier: 'monthly',
            membership_status: 'active',
            membership_expires: '2027-01-12T00:00:00.000Z',
          },
          transaction: { id: 'tx-td1', amount: 25, payment_method: 'cash' },
          member_id: '88888888-8888-4888-8888-888888888888',
          plan_name: 'Monthly Membership',
          expires_at: '2027-01-12T00:00:00.000Z',
          replayed: false,
        },
        error: null,
      };
    };
    const writesBeforeTd1 = db.writes.length;
    const td1Res = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: baseBody({ id_type: 'id_card', id_number: 'TD1998877' }),
    });
    expect(td1Res.statusCode).toBe(201);
    expect(td1Res.body.data.member.id_type).toBe('id_card');
    expect(capturedRpcMember.waiver_signed_at).toBeTruthy();
    expect(capturedRpcMember.waiver_version).toBe(V2);
    expect(capturedRpcMember.waiver_signer_name).toBe('Fresh Applicant');
    expect(td1Res.body.data.member.waiver_signed_at).toBe(capturedRpcMember.waiver_signed_at);
    expect(td1Res.body.data.compliance_patch_warning).toBeUndefined();
    const postRpcMemberUpdates = db.writes
      .slice(writesBeforeTd1)
      .filter((w) => w.table === 'commander_members' && w.op === 'update');
    expect(postRpcMemberUpdates).toHaveLength(0);

    // 2026-12-24: a club that signs on paper refuses a screen signature before
    // any sale, takes the printed form, and the sale's record says which it was.
    const idSecurityRow = db.tables.commander_venue_settings[0].desk_customization.id_security;
    idSecurityRow.waiver_method = 'paper';
    capturedRpcMember = null;
    const onScreen = await call(enrollHandler, { method: 'POST', headers: cashierHdr, body: baseBody({ id_type: 'id_card', id_number: 'TD1998878' }) });
    expect(onScreen.statusCode).toBe(409);
    expect(onScreen.body).toMatchObject({ code: 'WAIVER_METHOD_CHANGED', waiver: { method: 'paper' } });
    expect(capturedRpcMember).toBeNull();
    logActionMock.mockClear();
    const onPaper = await call(enrollHandler, { method: 'POST', headers: cashierHdr, body: baseBody({ id_type: 'id_card', id_number: 'TD1998878', waiver_method: 'paper' }) });
    expect(onPaper.statusCode).toBe(201);
    expect(capturedRpcMember.waiver_version).toBe(V2);
    expect(logActionMock.mock.calls.map((c) => c[1]?.metadata?.waiverMethod)).toContain('paper');
  });

  it('H2 + M2 + M4: cashier cannot overwrite existing signed waiver, id_number exact-match oracle is closed, and DELETE ?side=front preserves sibling columns', async () => {
    const waiverPath = `${VENUE_ID}/${MEM_1}/waiver-11111111-1111-4111-8111-111111111111.png`;
    const frontPath = `${VENUE_ID}/${MEM_1}/front-22222222-2222-4222-8222-222222222222.png`;
    const backPath = `${VENUE_ID}/${MEM_1}/back-33333333-3333-4333-8333-333333333333.png`;
    const { db, storage } = setupDb({
      commander_members: [
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          first_name: 'Signed',
          last_name: 'Member',
          id_number: 'SECRET-DL-9999',
          id_front_storage_path: frontPath,
          id_back_storage_path: backPath,
          waiver_signature_storage_path: waiverPath,
          id_images_captured_at: '2026-12-01T00:00:00.000Z',
          membership_status: 'active',
        },
      ],
    });
    storage.objects.set(`${MEMBER_ID_BUCKET}/${frontPath}`, true);
    storage.objects.set(`${MEMBER_ID_BUCKET}/${backPath}`, true);
    storage.objects.set(`${MEMBER_ID_BUCKET}/${waiverPath}`, true);

    const cashierHdr = await staffHeader(CASHIER);

    // H2: Cashier blocked 403 from replacing existing signed waiver
    const overwriteWaiver = await call(idImagesHandler, {
      method: 'POST',
      query: { id: MEM_1 },
      headers: cashierHdr,
      body: { waiver: TINY_PNG },
    });
    expect(overwriteWaiver.statusCode).toBe(403);
    expect(storage.removed).not.toContain(waiverPath);

    // M2: Cashier sending exact stored id_number OR wrong id_number BOTH return identical 403 (zero oracle!)
    const exactGuess = await call(memberByIdHandler, {
      method: 'PUT',
      query: { id: MEM_1 },
      headers: cashierHdr,
      body: { id_number: 'SECRET-DL-9999', phone: '5025550111' },
    });
    const wrongGuess = await call(memberByIdHandler, {
      method: 'PUT',
      query: { id: MEM_1 },
      headers: cashierHdr,
      body: { id_number: 'WRONG-DL-0000', phone: '5025550111' },
    });
    expect(exactGuess.statusCode).toBe(403);
    expect(wrongGuess.statusCode).toBe(403);
    expect(exactGuess.body.code).toBe('FORBIDDEN');
    expect(wrongGuess.body.code).toBe('FORBIDDEN');

    // M4: DELETE ?side=front updates ONLY id_front_storage_path (never rewrites back/waiver columns)
    const delFront = await call(idImagesHandler, {
      method: 'DELETE',
      query: { id: MEM_1, side: 'front' },
      headers: await staffHeader(OWNER),
    });
    expect(delFront.statusCode).toBe(200);
    const updateWrite = db.writes.find((w) => w.table === 'commander_members' && w.op === 'update');
    expect(updateWrite.payload).toHaveProperty('id_front_storage_path', null);
    expect(updateWrite.payload).not.toHaveProperty('id_back_storage_path');
    expect(updateWrite.payload).not.toHaveProperty('waiver_signature_storage_path');
    expect(db.tables.commander_members[0].id_back_storage_path).toBe(backPath);
    expect(db.tables.commander_members[0].waiver_signature_storage_path).toBe(waiverPath);
  });

  it('H3: retention purge handles >500 active regulars via pagination, Postgres +00:00 timestamps, and optimistic concurrency on concurrent renewal', async () => {
    const oldCaptured = '2025-01-15T12:00:00+00:00';
    const oldExpired = '2025-06-01T00:00:00+00:00';
    const members = [];
    // Seed 505 active long-term regulars older than the expired target -> must NOT starve!
    for (let i = 0; i < 505; i += 1) {
      members.push({
        id: `active-${String(i).padStart(4, '0')}`,
        venue_id: VENUE_ID,
        first_name: `Active${i}`,
        last_name: 'Regular',
        membership_status: 'active',
        membership_active: true,
        membership_expires: '2028-01-01T00:00:00+00:00',
        id_front_storage_path: `${VENUE_ID}/active-${String(i).padStart(4, '0')}/front-11111111-1111-4111-8111-111111111111.jpg`,
        id_back_storage_path: null,
        id_images_captured_at: '2025-01-01T00:00:00+00:00',
      });
    }
    const targetFront = `${VENUE_ID}/${MEM_2}/front-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
    members.push({
      id: MEM_2,
      venue_id: VENUE_ID,
      first_name: 'Expired',
      last_name: 'Member',
      membership_status: 'expired',
      membership_active: false,
      membership_expires: oldExpired,
      id_front_storage_path: targetFront,
      id_back_storage_path: null,
      id_images_captured_at: oldCaptured,
    });

    const { db, storage } = setupDb({ commander_members: members });
    storage.objects.set(`${MEMBER_ID_BUCKET}/${targetFront}`, true);

    const getRes = await call(retentionPurgeHandler, {
      method: 'GET',
      headers: await staffHeader(MANAGER),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.eligible_count).toBe(1);

    // Simulate concurrent renewal changing DB pointers right BEFORE DB CAS update runs (C1: DB CAS first, Storage second!)
    const newFront = `${VENUE_ID}/${MEM_2}/front-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg`;
    const origFrom = db.client.from.bind(db.client);
    let injectedRenewal = false;
    db.client.from = (table) => {
      const builder = origFrom(table);
      if (table === 'commander_members' && !injectedRenewal) {
        const origUpdate = builder.update.bind(builder);
        builder.update = (payload) => {
          if (!injectedRenewal) {
            injectedRenewal = true;
            const row = db.tables.commander_members.find((m) => m.id === MEM_2);
            row.id_front_storage_path = newFront;
            row.id_images_captured_at = new Date().toISOString();
          }
          return origUpdate(payload);
        };
      }
      return builder;
    };

    const postRes = await call(retentionPurgeHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { pin: '9911' },
    });
    expect(postRes.statusCode).toBe(200);
    // Concurrent renewal protected: DB CAS rejected -> purged_count = 0, skipped_count = 1,
    // remaining_eligible = 0, new front photo preserved, AND Storage.remove was NEVER called!
    expect(postRes.body.data.purged_count).toBe(0);
    expect(postRes.body.data.skipped_count).toBe(1);
    expect(postRes.body.data.remaining_eligible).toBe(0);
    expect(db.tables.commander_members.find((m) => m.id === MEM_2).id_front_storage_path).toBe(newFront);
    expect(storage.removed).toHaveLength(0);
  });

  it('M1 + M7 + L1 + L3: public prefill enforces durable Postgres rate limit & lawful erasure purges prefills; POST /api/members enforces age/RG/expired-ID; missing_id excludes passports; invalid calendar dates rejected', async () => {
    // L3: Calendar date validation rejects impossible dates
    expect(computeAgeYears('2005-02-31', '2026-12-13')).toBeNull();
    expect(isIsoDateInPast('2020-02-30', '2026-12-13')).toBe(false);

    // M1: Public prefill fails closed 503 when durable rate limiter is down and 429 when exceeded
    const { db } = setupDb({
      commander_member_prefills: [
        {
          id: 'pf-erase-1',
          venue_id: VENUE_ID,
          code: 'ERASE1',
          email: 'erase.me@example.com',
          phone: '5025550909',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          consumed_at: null,
        },
      ],
      commander_members: [
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          first_name: 'Passport',
          last_name: 'Holder',
          id_type: 'passport',
          id_number: 'P99887766',
          id_expiry: '2031-05-01',
          id_front_storage_path: `${VENUE_ID}/${MEM_1}/front-11111111-1111-4111-8111-111111111111.jpg`,
          id_back_storage_path: null,
          membership_status: 'active',
        },
        {
          id: MEM_2,
          venue_id: VENUE_ID,
          first_name: 'Erase',
          last_name: 'Target',
          email: 'erase.me@example.com',
          phone: '5025550909',
          id_type: 'drivers_license',
          id_number: 'DL-ERASE',
          membership_status: 'active',
          notes: '',
        },
      ],
    });
    const origLimiter = db.rpcHandlers.fn_rate_limit_hit;
    db.rpcHandlers.fn_rate_limit_hit = () => ({ data: null, error: { message: 'db down' } });
    const rlDown = await call(publicPrefillHandler, {
      method: 'POST',
      body: { venue_id: VENUE_ID, email: 'a@b.com', phone: '5025550123' },
    });
    expect(rlDown.statusCode).toBe(503);
    expect(rlDown.body.code).toBe('RATE_LIMIT_UNAVAILABLE');

    db.rpcHandlers.fn_rate_limit_hit = () => ({ data: { allowed: false, retry_after: 300 }, error: null });
    const rlBlocked = await call(publicPrefillHandler, {
      method: 'POST',
      body: { venue_id: VENUE_ID, email: 'a@b.com', phone: '5025550123' },
    });
    expect(rlBlocked.statusCode).toBe(429);
    expect(rlBlocked.body.code).toBe('RATE_LIMITED');
    db.rpcHandlers.fn_rate_limit_hit = origLimiter;

    // L1: filter=missing_id does NOT flag Passport member with front MRZ photo on file
    const missingIdRes = await call(membersIndexHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), filter: 'missing_id' },
      headers: await staffHeader(FLOOR),
    });
    expect(missingIdRes.statusCode).toBe(200);
    const flaggedIds = missingIdRes.body.data.members.map((m) => m.id);
    expect(flaggedIds).not.toContain(MEM_1);
    expect(flaggedIds).toContain(MEM_2);

    // M7: Legacy POST /api/members enforces minimum age, expired-ID supervisor gate, and self-exclusion
    const cashierHdr = await staffHeader(CASHIER);
    const youngCreate = await call(membersIndexHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: { venue_id: VENUE_ID, first_name: 'Too', last_name: 'Young', date_of_birth: '2010-01-01' },
    });
    expect(youngCreate.statusCode).toBe(400);
    expect(youngCreate.body.code).toBe('UNDER_MINIMUM_AGE');

    const expCreate = await call(membersIndexHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: { venue_id: VENUE_ID, first_name: 'Expired', last_name: 'Card', id_expiry: '2020-01-01' },
    });
    expect(expCreate.statusCode).toBe(403);
    expect(expCreate.body.code).toBe('ID_EXPIRED_OVERRIDE_REQUIRED');

    const exclCreate = await call(membersIndexHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: { venue_id: VENUE_ID, first_name: 'Self', last_name: 'Excl', notes: '[SELF_EXCLUSION:2099-01-01]', waiver_accepted: true },
    });
    expect(exclCreate.statusCode).toBe(403);
    expect(exclCreate.body.code).toBe('MEMBER_RESTRICTED');

    // M1: Lawful erasure deletes matching commander_member_prefills rows before tombstone
    vi.stubEnv('COMMANDER_WITNESS_SECRET', 'witness-test-secret-for-erasure');
    const eraseRes = await call(lawfulErasureHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: {
        venue_id: VENUE_ID,
        member_id: MEM_2,
        legal_basis: 'ccpa',
        reason: 'Member submitted formal CCPA deletion request.',
        owner_pin: '9911',
      },
    });
    expect(eraseRes.statusCode).toBe(200);
    expect(db.tables.commander_member_prefills).toHaveLength(0);
  });
});

describe('7. Forensic Hardening Round 2 (C1, H1-H5, M1-M5, L1-L5, World Hub H1-H2/M1/L1-L2)', () => {
  const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  it('Backend C1 + M2: retention purge pins membership_status/active/expires in DB CAS before Storage delete, enriches Path-2 Owner actor_name, preserves fallback compliance keys, and returns 500 if both audit tables fail', async () => {
    const oldCaptured = '2025-01-15T12:00:00.000Z';
    const oldExpired = '2025-06-01T00:00:00.000Z';
    const frontPath = `${VENUE_ID}/${MEM_1}/front-11111111-1111-4111-8111-111111111111.jpg`;
    const { db, storage } = setupDb({
      profiles: [
        { id: USER_LINKED, full_name: 'Patty PathTwoOwner', display_name: 'Patty Owner' },
      ],
      commander_members: [
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          first_name: 'Renewed',
          last_name: 'MidPurge',
          membership_status: 'expired',
          membership_active: false,
          membership_expires: oldExpired,
          id_front_storage_path: frontPath,
          id_back_storage_path: null,
          id_images_captured_at: oldCaptured,
        },
      ],
      commander_audit_logs: [
        {
          id: 'audit-path2',
          venue_id: VENUE_ID,
          staff_id: null,
          user_id: USER_LINKED,
          actor_name: null,
          action: 'id_image_viewed',
          target_type: 'member',
          target_id: MEM_1,
          target_name: 'Renewed MidPurge',
          metadata: { side: 'front', verifier_id: OWNER.id, verifier_name: 'Olivia Owner' },
          created_at: '2026-12-13T10:00:00.000Z',
        },
        {
          id: 'audit-deleted-staff',
          venue_id: VENUE_ID,
          staff_id: 'deleted-staff-uuid',
          user_id: null,
          actor_name: 'Former Floor',
          action: 'id_image_viewed',
          target_type: 'member',
          target_id: MEM_1,
          target_name: null,
          metadata: { target_name: 'Meta Target Name', side: 'back' },
          created_at: '2026-12-13T09:00:00.000Z',
        },
      ],
    });
    storage.objects.set(`${MEMBER_ID_BUCKET}/${frontPath}`, true);

    // M2: GET enriches Path-2 subscription-only owner from profiles and deleted staff from actor_name,
    // and falls back target_name to metadata.target_name
    const getRes = await call(retentionPurgeHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER),
    });
    expect(getRes.statusCode).toBe(200);
    const logs = getRes.body.data.audit_logs;
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({
      id: 'audit-path2',
      actor_name: 'Patty Owner',
      target_name: 'Renewed MidPurge',
      side: 'front',
      verifier_name: 'Olivia Owner',
    });
    expect(logs[1]).toMatchObject({
      id: 'audit-deleted-staff',
      actor_name: 'Former Floor',
      target_name: 'Meta Target Name',
      side: 'back',
    });

    // M2: buildStaffActivityRow preserves safe compliance keys for commander_activity_log fallback
    const actRow = buildStaffActivityRow({
      venueId: VENUE_ID,
      staffId: FLOOR.id,
      userId: USER_LINKED,
      action: 'id_image_viewed',
      targetType: 'member',
      targetId: MEM_1,
      targetName: 'Renewed MidPurge',
      metadata: { side: 'front', verifier_id: OWNER.id, verifier_name: 'Olivia Owner', secret_blob: 'dropped' },
    });
    expect(actRow.metadata).toMatchObject({
      target_name: 'Renewed MidPurge',
      side: 'front',
      verifier_id: OWNER.id,
      verifier_name: 'Olivia Owner',
    });
    expect(actRow.metadata.secret_blob).toBeUndefined();

    // M2: If BOTH commander_audit_logs and commander_activity_log fail -> GET fails closed with HTTP 500
    db.failTables.commander_audit_logs = true;
    db.failTables.commander_activity_log = true;
    const bothErr = await call(retentionPurgeHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER),
    });
    expect(bothErr.statusCode).toBe(500);
    expect(bothErr.body.error).toMatch(/Audit Logs/i);
    delete db.failTables.commander_audit_logs;
    delete db.failTables.commander_activity_log;

    // C1: Simulate concurrent renewal that ONLY flips membership_status='active' & membership_active=true
    // (leaving id_front_storage_path & id_images_captured_at identical!) right before DB CAS runs.
    // DB CAS MUST reject (pinning membership_status/active/expires), skip row, and NEVER delete Storage!
    const origFrom = db.client.from.bind(db.client);
    let flipped = false;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_members' && !flipped) {
        const origUpdate = b.update.bind(b);
        b.update = (payload) => {
          if (!flipped) {
            flipped = true;
            const row = db.tables.commander_members.find((m) => m.id === MEM_1);
            row.membership_status = 'active';
            row.membership_active = true;
            row.membership_expires = '2028-01-01T00:00:00.000Z';
          }
          return origUpdate(payload);
        };
      }
      return b;
    };

    const purgeRes = await call(retentionPurgeHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { pin: '9911' },
    });
    expect(purgeRes.statusCode).toBe(200);
    expect(purgeRes.body.data.purged_count).toBe(0);
    expect(purgeRes.body.data.skipped_count).toBe(1);
    expect(purgeRes.body.data.remaining_eligible).toBe(0);
    expect(storage.removed).toHaveLength(0);
    expect(db.tables.commander_members[0].id_front_storage_path).toBe(frontPath);
  });

  it('Backend H1 + H2 + H4 + L2: enroll fail-closed settings/DOB/ID gates & atomic exception fields; index fail-closed settings, waiver enforcement, sanitized replayCreate, and tombstone-excluding compliance filters', async () => {
    const { db, rpcCalls } = setupDb({
      commander_members: [
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          first_name: 'REDACTED',
          last_name: 'ERASURE',
          id_number: null,
          id_front_storage_path: null,
          id_back_storage_path: null,
          user_id: null,
          membership_status: 'inactive',
          notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-01T00:00:00.000Z]',
        },
        {
          id: MEM_2,
          venue_id: VENUE_ID,
          first_name: 'Empty',
          last_name: 'IdRow',
          id_number: '',
          id_front_storage_path: `${VENUE_ID}/${MEM_2}/front-11111111-1111-4111-8111-111111111111.jpg`,
          id_back_storage_path: `${VENUE_ID}/${MEM_2}/back-22222222-2222-4222-8222-222222222222.jpg`,
          user_id: null,
          membership_status: 'active',
          notes: null,
        },
      ],
    });
    const cashierHdr = await staffHeader(CASHIER);
    const floorHdr = await staffHeader(FLOOR);

    // H4: Fail-closed 503 when commander_venue_settings query errors (enroll.js, GET index.js missing_id, POST index.js)
    db.failTables.commander_venue_settings = true;
    const enrollSettingsDown = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload(),
    });
    expect(enrollSettingsDown.statusCode).toBe(503);
    expect(enrollSettingsDown.body.code).toBe('VENUE_SETTINGS_UNAVAILABLE');

    const listSettingsDown = await call(membersIndexHandler, {
      method: 'GET',
      headers: floorHdr,
      query: { venue_id: String(VENUE_ID), filter: 'missing_id' },
    });
    expect(listSettingsDown.statusCode).toBe(503);
    expect(listSettingsDown.body.code).toBe('VENUE_SETTINGS_UNAVAILABLE');

    const createSettingsDown = await call(membersIndexHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: { venue_id: VENUE_ID, first_name: 'Test', last_name: 'User', waiver_accepted: true },
    });
    expect(createSettingsDown.statusCode).toBe(503);
    expect(createSettingsDown.body.code).toBe('VENUE_SETTINGS_UNAVAILABLE');
    delete db.failTables.commander_venue_settings;

    // H4: enroll.js requires date_of_birth unconditionally (minimum_age cannot be bypassed)
    const noDob = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({ date_of_birth: '' }),
    });
    expect(noDob.statusCode).toBe(400);
    expect(noDob.body.code).toBe('DATE_OF_BIRTH_REQUIRED');

    // H4: enroll.js requires valid id_number (normalizeIdNumberToken >= 4) when require_front_and_back !== false unless Supervisor PIN exception approved
    const noId = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({ id_number: '' }),
    });
    expect(noId.statusCode).toBe(400);
    expect(noId.body.code).toBe('ID_REQUIRED_OR_EXCEPTION');

    const punctOnlyId = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({ id_number: '----' }),
    });
    expect(punctOnlyId.statusCode).toBe(400);
    expect(punctOnlyId.body.code).toBe('ID_REQUIRED_OR_EXCEPTION');

    // H1: With Supervisor PIN-verified exception, enroll.js passes all 6 compliance columns atomically inside p_member to RPC
    const writesBeforeExc = db.writes.length;
    const excRes = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({
        id_number: '',
        id_exception_reason: 'Temporary paper renewal receipt verified',
        id_exception_pin: '5544', // FLOOR supervisor PIN
        send_sms: false,
      }),
    });
    expect(excRes.statusCode).toBe(201);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].p_member).toMatchObject({
      waiver_version: V2,
      waiver_signer_name: 'Jordan Vega',
      id_exception_reason: 'Temporary paper renewal receipt verified',
      id_exception_approved_by: FLOOR.id,
    });
    expect(rpcCalls[0].p_member.waiver_signed_at).toBeTruthy();
    expect(rpcCalls[0].p_member.id_exception_approved_at).toBeTruthy();
    expect(db.writes.slice(writesBeforeExc).filter((w) => w.table === 'commander_members' && w.op === 'update')).toHaveLength(0);

    // H4: Legacy POST /api/members enforces waiver_accepted when require_waiver_on_enroll !== false
    const noWaiverLegacy = await call(membersIndexHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: { venue_id: VENUE_ID, first_name: 'No', last_name: 'Waiver' },
    });
    expect(noWaiverLegacy.statusCode).toBe(400);
    expect(noWaiverLegacy.body.code).toBe('WAIVER_REQUIRED');

    // H2: POST /api/members persists waiver fields AND Idempotency-Key replay as CASHIER transforms via memberRowFor (never leaks raw id_number!)
    const idemKey = '12345678-1234-4123-8123-1234567890ab';
    const legacyPayload = {
      venue_id: VENUE_ID,
      first_name: 'Idem',
      last_name: 'Cashier',
      id_number: 'SECRET-CASHIER-9999',
      waiver_accepted: true,
      waiver_signer_name: 'Idem Cashier',
    };
    const firstCreate = await call(membersIndexHandler, {
      method: 'POST',
      headers: { ...cashierHdr, 'idempotency-key': idemKey },
      body: legacyPayload,
    });
    expect(firstCreate.statusCode).toBe(201);
    expect(firstCreate.body.data.member.id_number).toBeUndefined();
    expect(firstCreate.body.data.member.waiver_signed_at).toBeTruthy();
    expect(firstCreate.body.data.member.waiver_version).toBe(V2);
    expect(firstCreate.body.data.member.waiver_signer_name).toBe('Idem Cashier');

    // Replay with identical Idempotency-Key as CASHIER -> 200 AND MUST STILL NOT LEAK id_number!
    const replayCreateRes = await call(membersIndexHandler, {
      method: 'POST',
      headers: { ...cashierHdr, 'idempotency-key': idemKey },
      body: legacyPayload,
    });
    expect(replayCreateRes.statusCode).toBe(200);
    expect(replayCreateRes.body.data.member.id).toBe(firstCreate.body.data.member.id);
    expect(replayCreateRes.body.data.member.id_number).toBeUndefined();
    expect(JSON.stringify(replayCreateRes.body)).not.toContain('SECRET-CASHIER-9999');

    // L2: GET ?filter=missing_id and ?filter=unlinked exclude lawfully erased tombstones, keep notes=null rows, and catch empty-string id_number
    const missingList = await call(membersIndexHandler, {
      method: 'GET',
      headers: floorHdr,
      query: { venue_id: String(VENUE_ID), filter: 'missing_id' },
    });
    expect(missingList.statusCode).toBe(200);
    const missingIds = missingList.body.data.members.map((m) => m.id);
    expect(missingIds).not.toContain(MEM_1);
    expect(missingIds).toContain(MEM_2);

    const unlinkedList = await call(membersIndexHandler, {
      method: 'GET',
      headers: cashierHdr,
      query: { venue_id: String(VENUE_ID), filter: 'unlinked' },
    });
    expect(unlinkedList.statusCode).toBe(200);
    const unlinkedIds = unlinkedList.body.data.members.map((m) => m.id);
    expect(unlinkedIds).not.toContain(MEM_1);
    expect(unlinkedIds).toContain(MEM_2);
  });

  it('Backend H5 + L1: RG completeness across pre-check, enroll, and index (normalized id_number token, email profile network exclusion, multi-candidate scan, and non-supervisor id_number rate limit)', async () => {
    const EXCL_PROFILE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const { db } = setupDb({
      profiles: [
        { id: EXCL_PROFILE_ID, email: 'network.excluded@example.com', full_name: 'Net Excluded' },
      ],
      commander_members: [
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          first_name: 'Clean',
          last_name: 'Duplicate',
          date_of_birth: '1980-01-01',
          id_number: 'DL-CLEAN-1111',
          membership_status: 'active',
          membership_active: true,
          user_id: null,
          notes: '',
        },
        {
          id: MEM_2,
          venue_id: VENUE_ID,
          first_name: 'Hidden',
          last_name: 'DbExcluded',
          date_of_birth: '1982-02-02',
          id_number: 'DL-OTHER-2222',
          membership_status: 'active', // DB-only self-exclusion (no note/status tag!)
          membership_active: true,
          user_id: null,
          notes: '',
        },
      ],
      commander_self_exclusions: [
        {
          id: 'se-net-email',
          player_id: EXCL_PROFILE_ID,
          member_id: null,
          venue_id: null,
          scope: 'network',
          exclusion_type: 'self_exclusion',
          exclusion_status: 'active',
          reason: 'Network RG Self-Exclusion',
        },
        {
          id: 'se-db-mem2',
          player_id: null,
          member_id: MEM_2,
          venue_id: VENUE_ID,
          scope: 'venue',
          exclusion_type: 'self_exclusion',
          exclusion_status: 'active',
          reason: 'Venue DB Self-Exclusion',
        },
      ],
    });
    const cashierHdr = await staffHeader(CASHIER);
    const floorHdr = await staffHeader(FLOOR);

    // L1: Non-supervisor (CASHIER) submitting id_number hits stricter LIMITS.write (:id-lookup) bucket;
    // Supervisor (FLOOR) uses LIMITS.read
    applyRateLimitMock.mockClear();
    await call(preCheckHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: { venue_id: VENUE_ID, id_number: 'DL-CLEAN-1111' },
    });
    expect(applyRateLimitMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ kind: 'write', scope: ':id-lookup' }),
    );

    applyRateLimitMock.mockClear();
    await call(preCheckHandler, {
      method: 'POST',
      headers: floorHdr,
      body: { venue_id: VENUE_ID, id_number: 'DL-CLEAN-1111' },
    });
    expect(applyRateLimitMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ kind: 'read' }),
    );

    // H5: Punctuation-only id_number ("----") does NOT falsely trigger id_number match
    const punctCheck = await call(preCheckHandler, {
      method: 'POST',
      headers: floorHdr,
      body: { venue_id: VENUE_ID, id_number: '----' },
    });
    expect(punctCheck.statusCode).toBe(200);
    expect(punctCheck.body.data.duplicate_member).toBeNull();

    // H5: pre-check evaluates BOTH id_number AND name+dob candidates — even when id_number matches
    // clean MEM_1 first, name+dob matches DB-self-excluded MEM_2 -> excluded: true!
    const multiCand = await call(preCheckHandler, {
      method: 'POST',
      headers: floorHdr,
      body: {
        venue_id: VENUE_ID,
        id_number: 'DL-CLEAN-1111',
        first_name: 'Hidden',
        last_name: 'DbExcluded',
        date_of_birth: '1982-02-02',
      },
    });
    expect(multiCand.statusCode).toBe(200);
    expect(multiCand.body.data.excluded).toBe(true);
    expect(multiCand.body.data.exclusion_reason).toContain('Venue DB Self-Exclusion');

    // H5: pre-check & index.js catch first-time visitor with network-excluded Smarter.Poker email
    const preNetExcl = await call(preCheckHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: { venue_id: VENUE_ID, email: 'Network.Excluded@Example.com' },
    });
    expect(preNetExcl.statusCode).toBe(200);
    expect(preNetExcl.body.data.excluded).toBe(true);
    expect(preNetExcl.body.data.exclusion_reason).toContain('Network RG Self-Exclusion');

    const idxNetExcl = await call(membersIndexHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: {
        venue_id: VENUE_ID,
        first_name: 'First',
        last_name: 'Visitor',
        email: 'Network.Excluded@Example.com',
        waiver_accepted: true,
      },
    });
    expect(idxNetExcl.statusCode).toBe(403);
    expect(idxNetExcl.body.code).toBe('MEMBER_RESTRICTED');

    // H5: pre-check & index.js fail closed 503 if profiles lookup errors when email supplied
    db.failTables.profiles = true;
    const preProfileErr = await call(preCheckHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: { venue_id: VENUE_ID, email: 'someone@example.com' },
    });
    expect(preProfileErr.statusCode).toBe(503);
    expect(preProfileErr.body.code).toBe('ACCOUNT_LOOKUP_UNAVAILABLE');

    const idxProfileErr = await call(membersIndexHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: {
        venue_id: VENUE_ID,
        first_name: 'Fail',
        last_name: 'Closed',
        email: 'someone@example.com',
        waiver_accepted: true,
      },
    });
    expect(idxProfileErr.statusCode).toBe(503);
    expect(idxProfileErr.body.code).toBe('ACCOUNT_LOOKUP_UNAVAILABLE');
    delete db.failTables.profiles;

    // H5: enroll.js checks DB self-exclusions on ALL matched duplicates BEFORE returning 409 DUPLICATE_MEMBER
    const enrollDbExcl = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: validEnrollPayload({
        id_number: 'DL-CLEAN-1111', // matches clean MEM_1 first
        first_name: 'Hidden',
        last_name: 'DbExcluded',
        date_of_birth: '1982-02-02', // matches DB-self-excluded MEM_2 second
        email: 'fresh.nonexcluded@example.com',
      }),
    });
    expect(enrollDbExcl.statusCode).toBe(403);
    expect(enrollDbExcl.body.code).toBe('MEMBER_RESTRICTED');
  });

  it('World Hub H1/M1/L2 + Backend H3: public/member-pass blocks erased tombstones (404), DB self-exclusions (qr_code empty), fails closed 503 on RG/signing outage, and both pass endpoints read desk_customization.member_card_theme fallback', async () => {
    const { db } = setupDb({
      commander_venue_settings: [
        {
          venue_id: VENUE_ID,
          desk_customization: {
            member_card_theme: 'dark', // No tc_config.member_card_theme -> must fall back here!
          },
        },
      ],
      commander_members: [
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          user_id: null,
          first_name: 'Active',
          last_name: 'Passholder',
          member_number: 'JAQK-1001',
          qr_code: 'CMD-JAQK-1001',
          card_version: 2,
          membership_tier: 'monthly',
          membership_status: 'active',
          membership_expires: '2028-01-01T00:00:00.000Z',
          notes: '',
        },
        {
          id: MEM_2,
          venue_id: VENUE_ID,
          user_id: null,
          first_name: 'REDACTED',
          last_name: 'ERASURE',
          member_number: 'JAQK-ERASED',
          qr_code: null,
          card_version: 1,
          membership_tier: 'standard',
          membership_status: 'inactive',
          notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-10T00:00:00.000Z]',
        },
        {
          id: MEM_3,
          venue_id: VENUE_ID,
          user_id: USER_LINKED,
          first_name: 'DbExcl',
          last_name: 'Passholder',
          member_number: 'JAQK-3003',
          qr_code: 'CMD-JAQK-3003',
          card_version: 1,
          membership_tier: 'monthly',
          membership_status: 'active',
          membership_expires: '2028-01-01T00:00:00.000Z',
          notes: '',
        },
      ],
      commander_self_exclusions: [
        {
          id: 'se-pass-3',
          player_id: USER_LINKED,
          member_id: MEM_3,
          venue_id: VENUE_ID,
          scope: 'venue',
          exclusion_type: 'self_exclusion',
          exclusion_status: 'active',
          reason: 'Self Excluded At Desk',
        },
      ],
    });

    const tokActive = createMemberPassToken({ memberId: MEM_1, venueId: VENUE_ID, cardVersion: 2 });
    const tokErased = createMemberPassToken({ memberId: MEM_2, venueId: VENUE_ID, cardVersion: 1 });
    const tokExcl = createMemberPassToken({ memberId: MEM_3, venueId: VENUE_ID, cardVersion: 1 });

    // Valid active pass returns desk_customization.member_card_theme fallback ('dark')
    const okPass = await call(publicMemberPassHandler, { method: 'GET', query: { token: tokActive } });
    expect(okPass.statusCode).toBe(200);
    expect(okPass.body.data.valid).toBe(true);
    expect(okPass.body.data.qr_code).toMatch(new RegExp(`^CMDV2\\.${VENUE_ID}\\.${MEM_1}\\.`));
    expect(okPass.body.data.rotating).toBe(true);
    expect(okPass.body.data.card_theme).toBe('dark');

    // Wallet-pass also uses desk_customization.member_card_theme fallback ('dark')
    const walletRes = await call(walletPassHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { memberId: MEM_1 },
    });
    expect(walletRes.statusCode).toBe(200);
    expect(walletRes.body.data.card_theme).toBe('dark');
    expect(walletRes.body.data.card_theme_pref).toBe('dark');

    // Erased tombstone returns 404 PASS_NOT_FOUND with zero member metadata
    const erasedRes = await call(publicMemberPassHandler, { method: 'GET', query: { token: tokErased } });
    expect(erasedRes.statusCode).toBe(404);
    expect(erasedRes.body.code).toBe('PASS_NOT_FOUND');
    expect(erasedRes.body.data).toBeUndefined();
    expect(JSON.stringify(erasedRes.body)).not.toContain('ERASURE');
    expect(JSON.stringify(erasedRes.body)).not.toContain('JAQK-ERASED');

    // DB self-excluded active member is blocked with empty qr_code and status='self_excluded'
    const exclRes = await call(publicMemberPassHandler, { method: 'GET', query: { token: tokExcl } });
    expect(exclRes.statusCode).toBe(200);
    expect(exclRes.body.data.valid).toBe(false);
    expect(exclRes.body.data.status).toBe('self_excluded');
    expect(exclRes.body.data.qr_code).toBe('');

    // Fail-closed 503 when commander_self_exclusions is unreachable
    db.failTables.commander_self_exclusions = true;
    const rgOutage = await call(publicMemberPassHandler, { method: 'GET', query: { token: tokActive } });
    expect(rgOutage.statusCode).toBe(503);
    expect(rgOutage.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
    delete db.failTables.commander_self_exclusions;

    // Missing signing secret returns HTTP 503 (not 400)
    vi.stubEnv('COMMANDER_STAFF_SESSION_SECRET', '');
    vi.stubEnv('SUPABASE_JWT_SECRET', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    const sigDown = await call(publicMemberPassHandler, { method: 'GET', query: { token: tokActive } });
    vi.stubEnv('COMMANDER_STAFF_SESSION_SECRET', 'w2c-test-staff-session-secret');
    vi.stubEnv('SUPABASE_JWT_SECRET', 'id-security-suite-jwt-secret');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'w2c-test-service-key');
    expect(sigDown.statusCode).toBe(503);
    expect(sigDown.body.code).toBe('PASS_VERIFICATION_UNAVAILABLE');
  });

  it('World Hub H2 / Backend L4: resend-invite passes signed digitalPassUrl (with card_version) to BOTH email and SMS in invite AND connected modes', async () => {
    const sentEmails = [];
    const sentSms = [];
    globalThis.fetch = vi.fn(async (url, opts) => {
      const u = String(url);
      if (u.includes('api.resend.com/emails')) {
        sentEmails.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ id: 'em_ri' }), text: async () => '{}' };
      }
      if (u.includes('api.twilio.com')) {
        sentSms.push(Object.fromEntries(new URLSearchParams(opts.body).entries()));
        return { ok: true, status: 201, json: async () => ({ sid: 'SM_ri' }), text: async () => '{}' };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
    });
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'ACtest0000000000000000000000000000');
    vi.stubEnv('TWILIO_AUTH_TOKEN', 'auth-token-test');
    vi.stubEnv('TWILIO_PHONE_NUMBER', '+15025550100');

    setupDb({
      profiles: [
        { id: USER_LINKED, email: 'existing.sp@example.com', full_name: 'Existing User' },
      ],
      commander_members: [
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          user_id: null,
          first_name: 'Invite',
          last_name: 'Member',
          email: 'new.invite@example.com',
          phone: '(502) 555-0191',
          member_number: 'JAQK-5001',
          card_version: 3,
          membership_status: 'active',
        },
        {
          id: MEM_2,
          venue_id: VENUE_ID,
          user_id: null,
          first_name: 'Existing',
          last_name: 'User',
          email: 'existing.sp@example.com',
          phone: '(502) 555-0192',
          member_number: 'JAQK-5002',
          card_version: 4,
          membership_status: 'active',
        },
      ],
    });
    const cashierHdr = await staffHeader(CASHIER);

    // 1. Invite mode -> signed digitalPassUrl (cardVersion=3) in BOTH email and SMS
    const inviteRes = await call(resendInviteHandler, {
      method: 'POST',
      headers: cashierHdr,
      query: { id: MEM_1 },
      body: { send_sms: true },
    });
    expect(inviteRes.statusCode).toBe(200);
    expect(sentEmails).toHaveLength(1);
    expect(sentSms).toHaveLength(1);
    const invEmailPass = sentEmails[0].html.match(/https:\/\/commander\.smarter\.poker\/commander\/pass\/([A-Za-z0-9._-]+)/);
    const invSmsPass = sentSms[0].Body.match(/https:\/\/commander\.smarter\.poker\/commander\/pass\/([A-Za-z0-9._-]+)/);
    expect(invEmailPass).toBeTruthy();
    expect(invSmsPass).toBeTruthy();
    expect(invEmailPass[0]).toBe(invSmsPass[0]);
    const invVerified = verifyMemberPassToken(invEmailPass[1]);
    expect(invVerified).toMatchObject({ valid: true, memberId: MEM_1, venueId: VENUE_ID, cardVersion: 3 });

    // 2. Connected (auto-linked) mode -> signed digitalPassUrl (cardVersion=4) in BOTH email and SMS
    sentEmails.length = 0;
    sentSms.length = 0;
    const connRes = await call(resendInviteHandler, {
      method: 'POST',
      headers: cashierHdr,
      query: { id: MEM_2 },
      body: { send_sms: true },
    });
    expect(connRes.statusCode).toBe(200);
    expect(sentEmails).toHaveLength(1);
    expect(sentSms).toHaveLength(1);
    const connEmailPass = sentEmails[0].html.match(/https:\/\/commander\.smarter\.poker\/commander\/pass\/([A-Za-z0-9._-]+)/);
    const connSmsPass = sentSms[0].Body.match(/https:\/\/commander\.smarter\.poker\/commander\/pass\/([A-Za-z0-9._-]+)/);
    expect(connEmailPass).toBeTruthy();
    expect(connSmsPass).toBeTruthy();
    expect(connEmailPass[0]).toBe(connSmsPass[0]);
    const connVerified = verifyMemberPassToken(connEmailPass[1]);
    expect(connVerified).toMatchObject({ valid: true, memberId: MEM_2, venueId: VENUE_ID, cardVersion: 4 });
  });

  it('Backend M1 + M3 + M4 + M5 + L3 + L5 + Shared C2 + World Hub L1: id-images DB-first DELETE & cashier waiver race, members/[id] override wipe protection & id_type validation, rotate-qr terminalStaff privacy, lawful-erasure phone variants & 42703 retry, public prefill inactive/suppressed/canonical guards & global sweep, has_waiver_signature, settings id_security CAS, and next.config X-Robots-Tag', async () => {
    const frontPath = `${VENUE_ID}/${MEM_1}/front-11111111-1111-4111-8111-111111111111.jpg`;
    const newFrontPath = `${VENUE_ID}/${MEM_1}/front-99999999-9999-4999-8999-999999999999.jpg`;
    const waiverPath = `${VENUE_ID}/${MEM_1}/waiver-33333333-3333-4333-8333-333333333333.png`;
    const { db, storage } = setupDb({
      poker_venues: [
        { id: VENUE_ID, name: 'Club JAQK', city: 'Louisville', state: 'KY', commander_enabled: true, is_active: true, is_suppressed: false, canonical_venue_id: null },
        { id: 3001, name: 'Inactive Club', commander_enabled: true, is_active: false, is_suppressed: false, canonical_venue_id: null },
        { id: 3002, name: 'Suppressed Club', commander_enabled: true, is_active: true, is_suppressed: true, canonical_venue_id: null },
        { id: 3003, name: 'Duplicate Alias Club', commander_enabled: true, is_active: true, is_suppressed: false, canonical_venue_id: VENUE_ID },
      ],
      commander_venue_settings: [
        {
          venue_id: VENUE_ID,
          room_open: true,
          updated_at: '2026-12-13T12:00:00.000Z',
          desk_customization: {
            id_security: {
              minimum_age: 21,
              require_front_and_back: true,
              require_waiver_on_enroll: true,
              waiver_version: 'v2',
              waiver_text: 'House rules.',
              id_retention_days: 90,
            },
          },
        },
      ],
      commander_members: [
        {
          id: MEM_1,
          venue_id: VENUE_ID,
          first_name: 'Guard',
          last_name: 'Target',
          phone: '(502) 555-0909',
          email: 'guard.target@example.com',
          id_type: 'drivers_license',
          id_number: 'DL-KEEP-ME-7777',
          id_front_storage_path: frontPath,
          id_back_storage_path: null,
          waiver_signature_storage_path: null,
          card_version: 1,
          qr_code: 'CMD-GUARD-1',
          membership_status: 'active',
          notes: '',
        },
      ],
      commander_member_prefills: [
        {
          id: 'pf-other-expired',
          venue_id: OTHER_VENUE_ID,
          code: 'OLD999',
          email: 'expired.other@example.com',
          phone: '+15025550000',
          expires_at: '2020-01-01T00:00:00.000Z',
          consumed_at: null,
        },
        {
          id: 'pf-erase-e164',
          venue_id: VENUE_ID,
          code: 'KEEPE1',
          email: 'different.email@example.com',
          phone: '+15025550909',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          consumed_at: null,
        },
      ],
    });
    storage.objects.set(`${MEMBER_ID_BUCKET}/${frontPath}`, true);

    const cashierHdr = await staffHeader(CASHIER);
    const ownerHdr = await staffHeader(OWNER);
    const cashierWithOwnerOverride = { ...cashierHdr, 'x-staff-override': ownerHdr['x-staff-session'] };

    // M1 (DELETE): DB CAS runs FIRST -> concurrent path replacement causes 409 CONCURRENT_UPDATE and NEVER calls Storage.remove!
    const origFrom = db.client.from.bind(db.client);
    let racedDelete = false;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_members' && !racedDelete) {
        const origUpdate = b.update.bind(b);
        b.update = (payload) => {
          if (!racedDelete && payload && payload.id_front_storage_path === null) {
            racedDelete = true;
            db.tables.commander_members[0].id_front_storage_path = newFrontPath;
          }
          return origUpdate(payload);
        };
      }
      return b;
    };
    const racedDelRes = await call(idImagesHandler, {
      method: 'DELETE',
      query: { id: MEM_1, side: 'front' },
      headers: ownerHdr,
    });
    expect(racedDelRes.statusCode).toBe(409);
    expect(racedDelRes.body.code).toBe('CONCURRENT_UPDATE');
    expect(storage.removed).toHaveLength(0);
    expect(db.tables.commander_members[0].id_front_storage_path).toBe(newFrontPath);
    db.client.from = origFrom;

    // M1 (POST cashier waiver race): if waiver_signature_storage_path becomes non-null before DB update,
    // DB .is('waiver_signature_storage_path', null) matches 0 rows -> newly uploaded blob cleaned up & 403 FORBIDDEN!
    let racedWaiver = false;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_members' && !racedWaiver) {
        const origUpdate = b.update.bind(b);
        b.update = (payload) => {
          if (!racedWaiver && payload && payload.waiver_signature_storage_path) {
            racedWaiver = true;
            db.tables.commander_members[0].waiver_signature_storage_path = waiverPath;
          }
          return origUpdate(payload);
        };
      }
      return b;
    };
    const racedWaiverRes = await call(idImagesHandler, {
      method: 'POST',
      query: { id: MEM_1 },
      headers: cashierHdr,
      body: { waiver: { data: TINY_PNG } },
    });
    expect(racedWaiverRes.statusCode).toBe(403);
    expect(racedWaiverRes.body.code).toBe('FORBIDDEN');
    expect(storage.uploaded).toHaveLength(1);
    expect(storage.removed).toEqual([storage.uploaded[0]]);
    expect(db.tables.commander_members[0].waiver_signature_storage_path).toBe(waiverPath);
    db.client.from = origFrom;

    // Shared C2 + L5 (members/[id].js): cashier terminal WITH manager override sending id_number: '' preserves existing id_number;
    // invalid id_type rejected 400 INVALID_ID_TYPE
    const badIdType = await call(memberByIdHandler, {
      method: 'PUT',
      query: { id: MEM_1 },
      headers: ownerHdr,
      body: { id_type: 'library_card' },
    });
    expect(badIdType.statusCode).toBe(400);
    expect(badIdType.body.code).toBe('INVALID_ID_TYPE');

    // 2026-12-18 (memberIdTypes.js): a temporary paper ID is accepted only with
    // an expiry, judged on the values the member will have after the edit.
    const priorExpiry = db.tables.commander_members[0].id_expiry;
    db.tables.commander_members[0].id_expiry = null;
    const paperNoExpiry = await call(memberByIdHandler, {
      method: 'PUT', query: { id: MEM_1 }, headers: ownerHdr,
      body: { id_type: 'Temporary_Paper_ID' },
    });
    expect(paperNoExpiry.statusCode).toBe(400);
    expect(paperNoExpiry.body.code).toBe('ID_EXPIRY_REQUIRED');
    expect(db.tables.commander_members[0].id_type).not.toBe('temporary_paper_id');
    const paperWithExpiry = await call(memberByIdHandler, {
      method: 'PUT', query: { id: MEM_1 }, headers: ownerHdr,
      body: { id_type: 'temporary_paper_id', id_expiry: '2027-01-15' },
    });
    expect(paperWithExpiry.statusCode).toBe(200);
    expect(db.tables.commander_members[0].id_type).toBe('temporary_paper_id');
    const clearPaperExpiry = await call(memberByIdHandler, {
      method: 'PUT', query: { id: MEM_1 }, headers: ownerHdr,
      body: { id_expiry: '' },
    });
    expect(clearPaperExpiry.statusCode).toBe(400);
    expect(clearPaperExpiry.body.code).toBe('ID_EXPIRY_REQUIRED');
    const backToLicense = await call(memberByIdHandler, {
      method: 'PUT', query: { id: MEM_1 }, headers: ownerHdr,
      body: { id_type: 'drivers_license', id_expiry: priorExpiry ?? null },
    });
    expect(backToLicense.statusCode).toBe(200);

    const overridePreserve = await call(memberByIdHandler, {
      method: 'PUT',
      query: { id: MEM_1 },
      headers: cashierWithOwnerOverride,
      body: { id_number: '', first_name: 'GuardUpdated' },
    });
    expect(overridePreserve.statusCode).toBe(200);
    expect(db.tables.commander_members[0].id_number).toBe('DL-KEEP-ME-7777');
    expect(overridePreserve.body.data.member.id_number).toBeUndefined();

    // M3 (rotate-qr.js): cashier terminal WITH manager override returns memberRowFor(terminalStaff, updated) without raw id_number or Storage paths
    const rotRes = await call(rotateQrHandler, {
      method: 'POST',
      query: { id: MEM_1 },
      headers: cashierWithOwnerOverride,
      body: { reason: 'lost_card' },
    });
    expect(rotRes.statusCode).toBe(200);
    expect(rotRes.body.data.member.id_number).toBeUndefined();
    expect(rotRes.body.data.member.id_front_storage_path).toBeUndefined();
    expect(JSON.stringify(rotRes.body)).not.toContain('DL-KEEP-ME-7777');
    expect(JSON.stringify(rotRes.body)).not.toContain('front-99999999');

    // L3 (memberPrivacy.js): has_waiver_signature emitted for both supervisors and capture-only cashiers, omitted for dealers
    const supView = memberRowFor(OWNER, db.tables.commander_members[0]);
    const cashView = memberRowFor(CASHIER, db.tables.commander_members[0]);
    const dealerView = memberRowFor(DEALER, db.tables.commander_members[0]);
    expect(supView.has_waiver_signature).toBe(true);
    expect(cashView.has_waiver_signature).toBe(true);
    expect(dealerView.has_waiver_signature).toBeUndefined();

    // M5 (public/member-prefill.js): inactive, suppressed, and canonical alias venues return 404 on BOTH GET and POST;
    // valid POST normalizes phone to E.164 AND sweeps expired prefill rows from OTHER venues globally
    for (const badVenueId of [3001, 3002, 3003]) {
      expect((await call(publicPrefillHandler, { method: 'GET', query: { venue: String(badVenueId) } })).statusCode).toBe(404);
      expect((await call(publicPrefillHandler, {
        method: 'POST',
        body: { venue_id: badVenueId, email: 'a@b.com', phone: '(502) 555-0199' },
      })).statusCode).toBe(404);
    }
    const pfOk = await call(publicPrefillHandler, {
      method: 'POST',
      body: { venue_id: VENUE_ID, email: 'Norm@Example.com', phone: '(502) 555-0188' },
    });
    expect(pfOk.statusCode).toBe(201);
    expect(db.tables.commander_member_prefills.some((r) => r.id === 'pf-other-expired')).toBe(false);
    const createdPf = db.tables.commander_member_prefills.find((r) => r.email === 'norm@example.com');
    expect(createdPf.phone).toBe('+15025550188');

    // M4 (lawful-erasure.js): deletes commander_member_prefills matching E.164 variant of member phone '(502) 555-0909' -> '+15025550909'
    // AND strips all optional columns on 42703 retry!
    vi.stubEnv('COMMANDER_WITNESS_SECRET', 'witness-test-secret-for-erasure');
    let failed42703Once = false;
    const origFromForErase = db.client.from.bind(db.client);
    db.client.from = (table) => {
      const b = origFromForErase(table);
      if (table === 'commander_members' && !failed42703Once) {
        const origUpdate = b.update.bind(b);
        b.update = (payload) => {
          if (!failed42703Once && payload && 'id_exception_approved_at' in payload) {
            failed42703Once = true;
            const errResult = { data: null, error: { code: '42703', message: 'column id_exception_approved_at does not exist' } };
            const chain = {
              eq: () => chain,
              select: () => chain,
              single: () => ({ then: (ok, bad) => Promise.resolve(errResult).then(ok, bad) }),
              maybeSingle: () => ({ then: (ok, bad) => Promise.resolve(errResult).then(ok, bad) }),
              then: (ok, bad) => Promise.resolve(errResult).then(ok, bad),
            };
            return chain;
          }
          return origUpdate(payload);
        };
      }
      return b;
    };
    const eraseRes = await call(lawfulErasureHandler, {
      method: 'POST',
      headers: ownerHdr,
      body: {
        venue_id: VENUE_ID,
        member_id: MEM_1,
        legal_basis: 'gdpr',
        reason: 'Formal GDPR erasure request verified.',
        owner_pin: '9911',
      },
    });
    db.client.from = origFromForErase;
    expect(eraseRes.statusCode).toBe(200);
    expect(failed42703Once).toBe(true);
    expect(db.tables.commander_member_prefills.some((r) => r.id === 'pf-erase-e164')).toBe(false);

    // L5 (settings.js): desk_customization.id_security uses CAS patchDeskKeyIfUnchanged (passes non-null p_expected_updated_at & returns 409 DESK_CHANGED on conflict)
    const deskPatchCalls = [];
    db.rpcHandlers.fn_commander_desk_patch = (params) => {
      deskPatchCalls.push(params);
      if (params.p_path?.[0] === 'id_security') {
        return { data: { ok: false, reason: 'desk_changed' }, error: null };
      }
      return { data: { ok: true, updated_at: new Date().toISOString() }, error: null };
    };
    const conflictRes = await call(settingsHandler, {
      method: 'PUT',
      headers: ownerHdr,
      body: { desk_customization: { id_security: { minimum_age: 18 } } },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.body.code).toBe('DESK_CHANGED');
    expect(deskPatchCalls).toHaveLength(1);
    expect(deskPatchCalls[0].p_path).toEqual(['id_security']);
    expect(deskPatchCalls[0].p_expected_updated_at).toBe('2026-12-13T12:00:00.000Z');

    // World Hub L1 (next.config.js): X-Robots-Tag: noindex, nofollow on /commander/pass/:path* and /commander/prefill
    const headersList = await nextConfig.headers();
    const passHeaderRule = headersList.find((h) => h.source === '/commander/pass/:path*');
    const prefillHeaderRule = headersList.find((h) => h.source === '/commander/prefill');
    expect(passHeaderRule?.headers).toEqual(
      expect.arrayContaining([{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }]),
    );
    expect(prefillHeaderRule?.headers).toEqual(
      expect.arrayContaining([{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }]),
    );
  });
});
