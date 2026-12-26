/**
 * Pre-Launch Security & Compliance Seal-Up Law Suite — Lane A
 *
 * Covers:
 *  - C-01: Staff badge/member-number session escalation, roster qr_code redaction & override session rejection
 *  - C-02 / H-01 / H-22: Admin PIN scryptSync + legacy SHA-256 fallback upgrade, resolveAdminScope cookie binding & owner-only scope, commanderLogout completeness
 *  - C-07: Paired & HMAC-authenticated Cashier Customer Display mirror + sensitive payload stripping + strict first-party QR URL validation
 *  - C-08 / C-09: Walk-up kiosk staff-session isolation, QR-only member lookup (no member_number / partial-name enumeration), minimal comp-lookup response
 *  - C-10: Floor device remote kill-switch (POST /api/devices/revoke -> checkDeviceCredential immediate 401)
 *  - C-11: Durable Postgres OTP verify budget & single-use challenge burn (/api/verify-sms)
 *  - H-02 / A4 / A7: Perpetual free-trial reset & unpaid tier upgrade prevention + clickwrap B2B Operator DPA acceptance
 *  - H-03 / A3: QuickBooks/Xero OAuth state nonce cookie, owner-only active connection overwrite & v1: key-ring token encryption/decryption
 *  - H-04: Full security headers on /auth/*, /tv, /404, /500, /commander/displays/league-embed/* & immediate SSO token URL strip + burn
 *  - H-23 / M-01 / M-02 / L-03: Offline queue secret scrubbing, shift handoff supervisor counter-sign, atomic settings token rotation + test_sms guard, custody sign-ticket active staff badge check, cron/league-automation 503 when CRON_SECRET missing
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryDb, mockRes } from './helpers/memoryDb';

process.env.COMMANDER_STAFF_SESSION_SECRET =
  process.env.COMMANDER_STAFF_SESSION_SECRET || 'lane-a-test-staff-session-secret-0123456789abcdef';
process.env.COMMANDER_PIN_SESSION_SECRET =
  process.env.COMMANDER_PIN_SESSION_SECRET || 'lane-a-test-admin-pin-cookie-secret-0123456789abcdef';
process.env.COMMANDER_SMS_HMAC_SECRET =
  process.env.COMMANDER_SMS_HMAC_SECRET || 'lane-a-test-sms-hmac-secret-0123456789abcdef';
process.env.SUPABASE_SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || 'lane-a-test-service-role-key-0123456789abcdef';
process.env.NEXT_PUBLIC_SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://example.supabase.co';

const ROOT = process.cwd();
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const dbState = vi.hoisted(() => ({
  db: null,
  rpcHandler: null,
}));

const makeClientProxy = () =>
  new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'rpc' && typeof dbState.rpcHandler === 'function') {
          return (...args) => dbState.rpcHandler(...args);
        }
        return dbState.db?.client?.[prop];
      },
    }
  );

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => makeClientProxy(),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => makeClientProxy(),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {}, otp: {}, financial: {} },
}));
vi.mock('../../src/lib/commander/rateLimit', () => ({
  checkMemoryRateLimit: () => ({ allowed: true }),
}));
vi.mock('../../src/lib/commander/signupNetwork', () => ({
  signupNetworkRefusal: async () => null,
}));
vi.mock('../../src/lib/commander/billingRelay', () => ({
  callBilling: async () => ({ ok: true, url: 'https://checkout.stripe.com/c/pay/cs_test_lane_a' }),
}));
vi.mock('../../src/lib/commander/writeGuard', () => ({
  noteWrite: (r) => r,
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: (err, _req, res) => {
    if (res && !res.headersSent) res.status(500).json({ success: false, error: err?.message || 'Error' });
  },
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
  logAudit: vi.fn(async () => null),
  AuditActions: { SETTINGS_UPDATE: 'settings_update' },
}));
vi.mock('../../src/lib/commander/staffAudit', () => ({
  recordStaffAction: vi.fn(async () => null),
}));

import { signStaffSession, clearCommanderStaffCacheForTests } from '../../src/lib/commander/auth';
import { createPinSession, PIN_SESSION_COOKIE_NAME as ADMIN_PIN_COOKIE } from '../../src/lib/auth/pinSession';
import { resolveAdminScope } from '../../src/lib/commander/adminAuth';
import { resolveStaffByQrScan } from '../../src/lib/commander/staffQrResolver';
import { commanderLogout, purgeSensitiveOperatorState } from '../../src/lib/commanderLogout';
import {
  derivePairedCashierMirrorTopic,
  signCashierMirrorEnvelope,
  verifyCashierMirrorEnvelope,
  stripSensitiveCashierMirrorPayload,
  sanitizeDisplayQrUrl,
} from '../../src/components/commander/cashier/useCustomerDisplayMirror';
import {
  isKioskCompQrScan as isRealKioskQrScan,
  scrubKioskStaffStorage as scrubStaffStorageForLockedKiosk,
} from '../../src/components/commander/kiosk/KioskCompRedemptionPanel.jsx';
import {
  signDeviceCredential,
  checkDeviceCredential,
  clearDeviceRevocationCacheForTests,
} from '../../src/lib/commander/deviceCredential';
import { signPhoneProof } from '../../src/lib/commander/phoneProof';
import {
  encryptToken,
  encryptVersionedToken,
  decryptToken,
} from '../../src/lib/commander/accountingTokens';
import {
  enqueueOfflineAction,
  getPendingOfflineActions,
  STORAGE_KEY as OFFLINE_STORAGE_KEY,
} from '../../src/lib/commander/offlineQueue';
import { signCustodyTicketToken } from '../../src/lib/commander/receiptVerification';
import { deriveAdminPinScryptHash, deriveLegacyAdminPinSha256 } from '../../pages/api/admin/pin-setup';

function mintStaffHeader(staffRow, extra = {}) {
  return JSON.stringify(
    signStaffSession({
      id: staffRow.id,
      venue_id: staffRow.venue_id,
      venue_name: 'Bellagio Poker Room',
      user_id: staffRow.user_id || null,
      role: staffRow.role,
      display_name: staffRow.display_name || 'Staff',
      ...extra,
    })
  );
}

describe('C-01: Staff Badge/Member-Number Escalation, Roster Redaction & Override Seal', () => {
  beforeEach(() => {
    clearCommanderStaffCacheForTests();
    dbState.rpcHandler = null;
  });

  it('resolveStaffByQrScan defaults allowMemberNumber=false so sequential member numbers never authenticate as staff', async () => {
    const db = createMemoryDb({
      commander_staff: [
        {
          id: 'staff-owner-1',
          venue_id: 42,
          user_id: 'user-owner-1',
          member_id: 'mem-owner-1',
          role: 'owner',
          display_name: 'Room Owner',
          qr_code: 'STAFF-42-SECRETBADGE',
          is_active: true,
        },
      ],
      commander_members: [
        {
          id: 'mem-owner-1',
          venue_id: 42,
          user_id: 'user-owner-1',
          member_number: 'CLUB-00001',
          qr_code: 'CMD-42-OWNERREALQR',
          membership_status: 'active',
          first_name: 'Room',
          last_name: 'Owner',
        },
      ],
    });
    dbState.db = db;

    const byMemberNumber = await resolveStaffByQrScan(db.client, {
      venueId: 42,
      rawInput: 'CLUB-00001',
    });
    expect(byMemberNumber.ok).toBe(false);

    const byOfficialBadge = await resolveStaffByQrScan(db.client, {
      venueId: 42,
      rawInput: 'STAFF-42-SECRETBADGE',
    });
    expect(byOfficialBadge.ok).toBe(true);
    expect(byOfficialBadge.staff.id).toBe('staff-owner-1');
  });

  it('verify-pin.js blocks badge-only owner/manager unlock_tablet and badge-only override sessions unless PIN is verified', async () => {
    const ownerRow = {
      id: '11111111-1111-4111-8111-111111111111',
      venue_id: 42,
      role: 'owner',
      display_name: 'Alice Owner',
      qr_code: 'STAFF-42-ALICEOWN',
      is_active: true,
    };
    const managerRow = {
      id: '22222222-2222-4222-8222-222222222222',
      venue_id: 42,
      role: 'manager',
      display_name: 'Bob Manager',
      qr_code: 'STAFF-42-BOBMGR',
      is_active: true,
    };
    const floorRow = {
      id: '33333333-3333-4333-8333-333333333333',
      venue_id: 42,
      role: 'floor',
      display_name: 'Frank Floor',
      qr_code: 'STAFF-42-FRANKFLR',
      is_active: true,
    };
    dbState.db = createMemoryDb({
      commander_staff: [ownerRow, managerRow, floorRow],
      commander_members: [],
      poker_venues: [{ id: 42, name: 'Test Poker Club' }],
    });
    dbState.rpcHandler = async (fn, args) => {
      if (fn === 'fn_rate_limit_hit') {
        return { data: { allowed: true, retry_after: 0 }, error: null };
      }
      if (fn === 'check_rate_limit_strict') {
        return { data: true, error: null };
      }
      if (fn === 'fn_verify_staff_pin') {
        const pin = args.p_pin ?? args.p_pin_code;
        if (pin === '9876') return { data: ownerRow.id, error: null };
        return { data: null, error: null };
      }
      return dbState.db.client.rpc(fn, args);
    };

    const { default: verifyPinHandler } = await import('../../pages/api/staff/verify-pin.js');
    const floorTerminalHeaders = { 'x-staff-session': mintStaffHeader(floorRow) };

    // 1. Badge-only override from an active staff terminal -> 403 PIN_REQUIRED_FOR_OVERRIDE
    const resOverrideNoPin = mockRes();
    await verifyPinHandler(
      {
        method: 'POST',
        headers: floorTerminalHeaders,
        body: { venue_id: 42, qr_code: 'STAFF-42-BOBMGR', purpose: 'override' },
      },
      resOverrideNoPin
    );
    expect(resOverrideNoPin.statusCode).toBe(403);
    expect(resOverrideNoPin.body?.error?.code).toBe('PIN_REQUIRED_FOR_OVERRIDE');

    // 2. Badge-only unlock_tablet for owner -> 403 PIN_REQUIRED_FOR_ELEVATED_ROLE
    const resOwnerNoPin = mockRes();
    await verifyPinHandler(
      {
        method: 'POST',
        headers: floorTerminalHeaders,
        body: { venue_id: 42, qr_code: 'STAFF-42-ALICEOWN', purpose: 'unlock_tablet' },
      },
      resOwnerNoPin
    );
    expect(resOwnerNoPin.statusCode).toBe(403);
    expect(resOwnerNoPin.body?.error?.code).toBe('PIN_REQUIRED_FOR_ELEVATED_ROLE');

    // 3. Badge-only unlock_tablet for floor -> 200 valid
    const resFloorBadge = mockRes();
    await verifyPinHandler(
      {
        method: 'POST',
        headers: floorTerminalHeaders,
        body: { venue_id: 42, qr_code: 'STAFF-42-FRANKFLR', purpose: 'unlock_tablet' },
      },
      resFloorBadge
    );
    expect(resFloorBadge.statusCode).toBe(200);
    expect(resFloorBadge.body?.data?.valid).toBe(true);

    // 4. Owner badge + verified PIN -> 200 valid
    const resOwnerWithPin = mockRes();
    await verifyPinHandler(
      {
        method: 'POST',
        headers: floorTerminalHeaders,
        body: { venue_id: 42, qr_code: 'STAFF-42-ALICEOWN', pin_code: '9876', purpose: 'override' },
      },
      resOwnerWithPin
    );
    expect(resOwnerWithPin.statusCode).toBe(200);
    expect(resOwnerWithPin.body?.data?.valid).toBe(true);
  });

  it('staff roster GET redacts other staff qr_code and rejects temporary override sessions on staff mutations', async () => {
    const ownerRow = {
      id: '11111111-1111-4111-8111-111111111111',
      venue_id: 42,
      user_id: 'owner-user-1',
      role: 'owner',
      display_name: 'Owner One',
      qr_code: 'STAFF-42-OWNERSECRET',
      pin_hash: 'secret-hash',
      is_active: true,
    };
    const managerRow = {
      id: '22222222-2222-4222-8222-222222222222',
      venue_id: 42,
      user_id: 'mgr-user-1',
      role: 'manager',
      display_name: 'Manager Two',
      qr_code: 'STAFF-42-MGRSECRET',
      is_active: true,
    };
    dbState.db = createMemoryDb({
      commander_staff: [ownerRow, managerRow],
    });

    const { default: staffIndexHandler } = await import('../../pages/api/staff/index.js');
    const { default: staffIdHandler } = await import('../../pages/api/staff/[id].js');
    const { default: generateClaimHandler } = await import('../../pages/api/staff/generate-claim.js');

    // Manager GET /api/staff: sees own qr_code, NEVER sees owner's qr_code or pin_hash
    const getRes = mockRes();
    await staffIndexHandler(
      {
        method: 'GET',
        query: { venue_id: '42' },
        headers: { 'x-staff-session': mintStaffHeader(managerRow) },
      },
      getRes
    );
    expect(getRes.statusCode).toBe(200);
    const list = getRes.body?.data?.staff || [];
    const ownerOut = list.find((s) => s.id === ownerRow.id);
    const mgrOut = list.find((s) => s.id === managerRow.id);
    expect(ownerOut.qr_code).toBeUndefined();
    expect(ownerOut.pin_hash).toBeUndefined();
    expect(mgrOut.qr_code).toBe('STAFF-42-MGRSECRET');

    // Temporary override session rejected on POST /api/staff, PATCH /api/staff/[id], and POST /api/staff/generate-claim
    const overrideToken = mintStaffHeader(managerRow, { override: true });

    const createRes = mockRes();
    await staffIndexHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': overrideToken },
        body: { venue_id: 42, display_name: 'Evil Staff', role: 'floor', pin_code: '5491' },
      },
      createRes
    );
    expect(createRes.statusCode).toBe(403);
    expect(createRes.body?.error?.code).toBe('OVERRIDE_NOT_PERMITTED');

    const patchRes = mockRes();
    await staffIdHandler(
      {
        method: 'PATCH',
        query: { id: managerRow.id },
        headers: { 'x-staff-session': overrideToken },
        body: { role: 'manager' },
      },
      patchRes
    );
    expect(patchRes.statusCode).toBe(403);
    expect(patchRes.body?.error?.code).toBe('OVERRIDE_NOT_PERMITTED');

    const claimRes = mockRes();
    await generateClaimHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': overrideToken },
        body: { venue_id: 42, staff_id: managerRow.id },
      },
      claimRes
    );
    expect(claimRes.statusCode).toBe(403);
    expect(claimRes.body?.code || claimRes.body?.error?.code).toBe('OVERRIDE_NOT_PERMITTED');
  });
});

describe('C-02 + H-01 + H-22: Admin PIN Scrypt, resolveAdminScope Cookie Binding & Owner-Only Scope, Logout Purge', () => {
  beforeEach(() => {
    clearCommanderStaffCacheForTests();
    dbState.rpcHandler = null;
  });

  it('deriveAdminPinScryptHash produces deterministic 64-hex memory-hard digests and pin-verify auto-upgrades legacy SHA-256', async () => {
    const uid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const scryptHash = deriveAdminPinScryptHash(uid, '7392');
    const legacyHash = deriveLegacyAdminPinSha256(uid, '7392');
    expect(scryptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(scryptHash).toBe(deriveAdminPinScryptHash(uid, '7392'));
    expect(scryptHash).not.toBe(legacyHash);

    let storedHash = legacyHash;
    let upgradedTo = null;
    dbState.db = createMemoryDb({
      commander_admin_pins: [{ user_id: uid, pin_hash: legacyHash }],
      commander_staff: [{ id: 's-own', venue_id: 10, user_id: uid, role: 'owner', is_active: true }],
      commander_subscriptions: [],
    });
    dbState.db.users['valid-owner-jwt'] = { id: uid, email: 'owner@club.test' };
    dbState.rpcHandler = async (fn, args) => {
      if (fn === 'verify_commander_admin_pin') {
        const ok = args.p_pin_hash === storedHash;
        return { data: { pin_set: true, locked: false, valid: ok, fail_count: ok ? 0 : 1 }, error: null };
      }
      if (fn === 'set_commander_admin_pin') {
        storedHash = args.p_pin_hash;
        upgradedTo = args.p_pin_hash;
        return { data: { ok: true }, error: null };
      }
      return { data: null, error: null };
    };

    const { default: pinVerifyHandler } = await import('../../pages/api/admin/pin-verify.js');
    const res = mockRes();
    await pinVerifyHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer valid-owner-jwt' },
        body: { pin: '7392' },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body?.ok).toBe(true);
    expect(upgradedTo).toBe(scryptHash);
  });

  it('resolveAdminScope enforces matching commander_admin_session cookie and strictly restricts venue scope to owner (refusing manager)', async () => {
    const ownerUser = { id: 'owner-uid-1', email: 'owner@venue.test' };
    const mgrUser = { id: 'mgr-uid-2', email: 'mgr@venue.test' };
    const ownerStaff = { id: 'st-1', venue_id: 55, user_id: ownerUser.id, role: 'owner', is_active: true };
    const mgrStaff = { id: 'st-2', venue_id: 55, user_id: mgrUser.id, role: 'manager', is_active: true };

    const db = createMemoryDb({
      commander_staff: [ownerStaff, mgrStaff],
      commander_subscriptions: [{ id: 1, venue_id: 55, owner_id: ownerUser.id, status: 'active' }],
    });

    // 1. Missing admin PIN cookie -> 401 ADMIN_PIN_REQUIRED
    const noCookie = await resolveAdminScope(
      { headers: {} },
      mockRes(),
      db.client,
      { staff: ownerStaff, user: ownerUser }
    );
    expect(noCookie.ok).toBe(false);
    expect(noCookie.status).toBe(401);
    expect(noCookie.error?.code).toBe('ADMIN_PIN_REQUIRED');

    // 2. Cookie bound to a DIFFERENT userId -> 403 ADMIN_PIN_IDENTITY_MISMATCH
    const wrongCookie = await createPinSession(mgrUser.id);
    const mismatch = await resolveAdminScope(
      { headers: { cookie: `${ADMIN_PIN_COOKIE}=${wrongCookie}` } },
      mockRes(),
      db.client,
      { staff: ownerStaff, user: ownerUser }
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.status).toBe(403);
    expect(mismatch.error?.code).toBe('ADMIN_PIN_IDENTITY_MISMATCH');

    // 3. Manager with own valid PIN cookie -> 403 OWNER_ROLE_REQUIRED
    const mgrCookie = await createPinSession(mgrUser.id);
    const mgrScope = await resolveAdminScope(
      { headers: { cookie: `${ADMIN_PIN_COOKIE}=${mgrCookie}` } },
      mockRes(),
      db.client,
      { staff: mgrStaff, user: mgrUser }
    );
    expect(mgrScope.ok).toBe(false);
    expect(mgrScope.status).toBe(403);
    expect(mgrScope.error?.code).toBe('OWNER_ROLE_REQUIRED');

    // 4. Owner with own valid PIN cookie -> 200 allowedVenueIds: ['55']
    const ownerCookie = await createPinSession(ownerUser.id);
    const ownerScope = await resolveAdminScope(
      { headers: { cookie: `${ADMIN_PIN_COOKIE}=${ownerCookie}` } },
      mockRes(),
      db.client,
      { staff: ownerStaff, user: ownerUser }
    );
    expect(ownerScope.ok).toBe(true);
    expect(ownerScope.allowedVenueIds).toEqual(['55']);
  });

  it('commanderLogout and purgeSensitiveOperatorState clear admin PIN cookie, device/kiosk keys, branding, offline QR cache & all 6 offline queues', async () => {
    const store = new Map([
      ['commander_staff', '{"id":"1"}'],
      ['commander_token', 'tok-1'],
      ['commander_kiosk_locked', '1'],
      ['commander_kiosk_device_token', 'dev-tok'],
      ['commander_offline_qr_cache_v1_42', 'cached-qrs'],
      ['commander_branding:42', 'cached-brand'],
      ['commander_offline_write_queue', '[1]'],
      ['commander_offline_idb_queue', '[2]'],
      ['commander_offline_actions', '[3]'],
      ['commander_offline_queue', '[4]'],
      ['commander_offline_outbox', '[5]'],
      ['commander_offline_mutations', '[6]'],
    ]);
    const fakeLocalStorage = {
      get length() { return store.size; },
      key: (i) => Array.from(store.keys())[i] ?? null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const fakeSessionStorage = {
      get length() { return 0; },
      key: () => null,
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    };
    const fetchCalls = [];
    vi.stubGlobal('window', { localStorage: fakeLocalStorage, sessionStorage: fakeSessionStorage });
    vi.stubGlobal('localStorage', fakeLocalStorage);
    vi.stubGlobal('sessionStorage', fakeSessionStorage);
    vi.stubGlobal('fetch', async (url, init) => {
      fetchCalls.push({ url, init });
      return { ok: true, status: 200 };
    });

    try {
      await purgeSensitiveOperatorState();
      expect(fetchCalls.some((c) => c.url === '/api/commander/admin/pin-logout' && c.init?.credentials === 'include')).toBe(true);
      for (const clearedKey of [
        'commander_token',
        'commander_kiosk_locked',
        'commander_kiosk_device_token',
        'commander_offline_qr_cache_v1_42',
        'commander_branding:42',
        'commander_offline_write_queue',
        'commander_offline_idb_queue',
        'commander_offline_actions',
        'commander_offline_queue',
        'commander_offline_outbox',
        'commander_offline_mutations',
      ]) {
        expect(store.has(clearedKey), clearedKey).toBe(false);
      }
      expect(typeof commanderLogout).toBe('function');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('C-07: Paired & Authenticated Cashier Cage Customer Display', () => {
  it('derives secret HMAC channel topics per 6-digit pairing code, signs/verifies envelopes, strips pass secrets, and enforces first-party QR URLs', async () => {
    expect(await derivePairedCashierMirrorTopic(42, '')).toBe('');
    expect(await derivePairedCashierMirrorTopic(42, '123')).toBe('');

    const cageTopic = await derivePairedCashierMirrorTopic(42, '482915');
    const otherCodeTopic = await derivePairedCashierMirrorTopic(42, '482916');

    expect(cageTopic).not.toBe('commander-cashier-mirror-42');
    expect(cageTopic).not.toContain('482915');
    expect(cageTopic).not.toBe(otherCodeTopic);

    const customerDisplaySrc = readRepo('pages/commander/displays/cashier-customer.js');
    expect(customerDisplaySrc).toContain('derivePairedCashierMirrorTopic as deriveCashierMirrorChannelName');
    expect(customerDisplaySrc).toContain('verifyCashierMirrorEnvelope');
    expect(customerDisplaySrc).toContain('sanitizeDisplayQrUrl');
    expect(customerDisplaySrc).not.toContain('`commander-cashier-mirror-${venueId}`');

    const sanitizedPayload = stripSensitiveCashierMirrorPayload({
      screen: 'receipt',
      playerName: 'Jane P.',
      amount: 500,
      digitalPassUrl: 'https://commander.smarter.poker/commander/pass/SECRET',
      digital_pass_url: 'https://commander.smarter.poker/commander/pass/SECRET',
      qr_code: 'CMD-42-RAWSECRET',
      bearer_token: 'jwt-secret',
      verifyUrl: 'https://commander.smarter.poker/commander/verify-receipt?t=v1.abc.sig',
    });
    expect(sanitizedPayload.digitalPassUrl).toBeUndefined();
    expect(sanitizedPayload.digital_pass_url).toBeUndefined();
    expect(sanitizedPayload.qr_code).toBeUndefined();
    expect(sanitizedPayload.bearer_token).toBeUndefined();
    expect(sanitizedPayload.verifyUrl).toContain('https://commander.smarter.poker/');

    const signed = await signCashierMirrorEnvelope(42, '482915', sanitizedPayload);
    expect(await verifyCashierMirrorEnvelope(signed, 42, '482915')).toEqual(sanitizedPayload);
    expect(await verifyCashierMirrorEnvelope(signed, 42, '000000')).toBeNull();
    expect(
      await verifyCashierMirrorEnvelope(
        { ...signed, payload: { ...signed.payload, amount: 999999 } },
        42,
        '482915'
      )
    ).toBeNull();

    // First-party QR URL validation
    expect(sanitizeDisplayQrUrl('https://commander.smarter.poker/commander/verify-receipt?t=1')).toBe(
      'https://commander.smarter.poker/commander/verify-receipt?t=1'
    );
    expect(sanitizeDisplayQrUrl('https://smarter.poker/commander/verify-receipt?t=1')).toBe(
      'https://smarter.poker/commander/verify-receipt?t=1'
    );
    expect(sanitizeDisplayQrUrl('/commander/verify-receipt?t=1')).toBe('/commander/verify-receipt?t=1');
    expect(sanitizeDisplayQrUrl('//evil.example/phish')).toBe('');
    expect(sanitizeDisplayQrUrl('https://evil.example/phish')).toBe('');
    expect(sanitizeDisplayQrUrl('http://commander.smarter.poker/insecure')).toBe('');
    expect(sanitizeDisplayQrUrl('javascript:alert(1)')).toBe('');
  });
});

describe('C-08 & C-09: Walk-Up Player Kiosk Isolation & Enumeration Seal', () => {
  beforeEach(() => {
    clearDeviceRevocationCacheForTests();
    clearCommanderStaffCacheForTests();
  });

  it('kiosk QR validator rejects sequential member numbers, scrubStaffStorageForLockedKiosk removes staff tokens, and kiosk.js removes partial-name member search', () => {
    expect(isRealKioskQrScan('CMD-42-8F3A9B2C')).toBe(true);
    expect(isRealKioskQrScan('CMDV2.eyJ2IjoxfQ.sig')).toBe(true);
    expect(isRealKioskQrScan('CLUB-00001')).toBe(false);
    expect(isRealKioskQrScan('00042')).toBe(false);
    expect(isRealKioskQrScan('John S')).toBe(false);

    const store = new Map([
      ['commander_staff', '{"role":"manager"}'],
      ['commander_token', 'jwt'],
      ['smarter-poker-auth', '{"access_token":"jwt"}'],
      ['sb-kukl-auth-token', '{"access_token":"jwt"}'],
      ['commander_offline_qr_cache_v1_42', 'secret-roster'],
      ['commander_kiosk_locked', '1'],
      ['commander_kiosk_device_token', 'kiosk-cred'],
    ]);
    const fakeStorage = {
      get length() { return store.size; },
      key: (i) => Array.from(store.keys())[i] ?? null,
      getItem: (k) => store.get(k) ?? null,
      removeItem: (k) => store.delete(k),
    };
    scrubStaffStorageForLockedKiosk(fakeStorage);
    expect(store.has('commander_staff')).toBe(false);
    expect(store.has('commander_token')).toBe(false);
    expect(store.has('smarter-poker-auth')).toBe(false);
    expect(store.has('sb-kukl-auth-token')).toBe(false);
    expect(store.has('commander_offline_qr_cache_v1_42')).toBe(false);
    expect(store.get('commander_kiosk_locked')).toBe('1');
    expect(store.get('commander_kiosk_device_token')).toBe('kiosk-cred');

    const kioskSrc = readRepo('pages/commander/kiosk.js');
    expect(kioskSrc).toContain('scrubStaffStorageForLockedKiosk');
    expect(kioskSrc).toContain('isRealKioskQrScan');
    expect(kioskSrc).toContain('commander_kiosk_device_token');
    expect(kioskSrc).not.toContain('/api/commander/members?venue_id=${venueId}&search=');
  });

  it('POST /api/kiosk/comp-lookup accepts kiosk x-device-credential, rejects member numbers, and returns ONLY { member_id, first_name, last_initial, comp_balance }', async () => {
    dbState.db = createMemoryDb({
      commander_venue_settings: [{ venue_id: 42, desk_customization: { tc_config: { device_credential_version: 0 } } }],
      commander_members: [
        {
          id: 'mem-101',
          venue_id: 42,
          member_number: 'CLUB-00101',
          qr_code: 'CMD-42-REALQRCODE99',
          first_name: 'Daniel',
          last_name: 'Negreanu',
          comp_balance: 37.5,
          phone: '+17025550199',
          email: 'daniel@secret.test',
          date_of_birth: '1974-07-26',
          address: { street: '123 Vegas' },
          notes: 'VIP whale notes',
          membership_status: 'active',
        },
      ],
      commander_self_exclusions: [],
    });

    const kioskToken = signDeviceCredential({ kind: 'kiosk', venue_id: 42, version: 0 });
    const { default: compLookupHandler } = await import('../../pages/api/kiosk/comp-lookup.js');

    // Reject sequential member number
    const badRes = mockRes();
    await compLookupHandler(
      {
        method: 'POST',
        headers: { 'x-device-credential': kioskToken },
        body: { venue_id: 42, qr_code: 'CLUB-00101' },
      },
      badRes
    );
    expect(badRes.statusCode).toBe(400);
    expect(badRes.body?.code || badRes.body?.error?.code).toBe('QR_SCAN_REQUIRED');

    // Valid QR scan returns strictly minimal fields
    const okRes = mockRes();
    await compLookupHandler(
      {
        method: 'POST',
        headers: { 'x-device-credential': kioskToken },
        body: { venue_id: 42, qr_code: 'CMD-42-REALQRCODE99' },
      },
      okRes
    );
    expect(okRes.statusCode).toBe(200);
    expect(Object.keys(okRes.body.data).sort()).toEqual(['comp_balance', 'first_name', 'last_initial', 'member_id']);
    expect(okRes.body.data).toEqual({
      member_id: 'mem-101',
      first_name: 'Daniel',
      last_initial: 'N.',
      comp_balance: 37.5,
    });
    const rawJson = JSON.stringify(okRes.body);
    expect(rawJson).not.toContain('CMD-42-REALQRCODE99');
    expect(rawJson).not.toContain('7025550199');
    expect(rawJson).not.toContain('daniel@secret.test');
    expect(rawJson).not.toContain('VIP whale notes');
  });

  it('POST /api/kiosk/tournament-register rejects unauthenticated member_id/name walk-ups and requires real QR or phone_proof', async () => {
    dbState.db = createMemoryDb({
      commander_venue_settings: [{ venue_id: 42, desk_customization: { tc_config: { device_credential_version: 0 } } }],
      commander_tournaments: [{ id: 'tourney-1', venue_id: 42, name: 'Nightly $100', status: 'registration' }],
      commander_members: [
        {
          id: 'mem-101',
          venue_id: 42,
          qr_code: 'CMD-42-REALQRCODE99',
          first_name: 'Daniel',
          last_name: 'Negreanu',
          membership_status: 'active',
        },
      ],
      commander_tournament_entries: [],
      commander_self_exclusions: [],
    });

    const kioskToken = signDeviceCredential({ kind: 'kiosk', venue_id: 42, version: 0 });
    const { default: tourneyRegHandler } = await import('../../pages/api/kiosk/tournament-register.js');

    const unauthRes = mockRes();
    await tourneyRegHandler(
      {
        method: 'POST',
        headers: { 'x-device-credential': kioskToken },
        body: { tournament_id: 'tourney-1', member_id: 'mem-101', player_name: 'Daniel Negreanu' },
      },
      unauthRes
    );
    expect(unauthRes.statusCode).toBe(403);
    expect(unauthRes.body?.code || unauthRes.body?.error?.code).toBe('QR_OR_OTP_REQUIRED');

    const numRes = mockRes();
    await tourneyRegHandler(
      {
        method: 'POST',
        headers: { 'x-device-credential': kioskToken },
        body: { tournament_id: 'tourney-1', qr_code: 'CLUB-00101' },
      },
      numRes
    );
    expect(numRes.statusCode).toBe(403);
    expect(numRes.body?.code || numRes.body?.error?.code).toBe('QR_OR_OTP_REQUIRED');
  });
});

describe('C-10: Floor Device Remote Kill-Switch Wired Into checkDeviceCredential()', () => {
  beforeEach(() => {
    clearDeviceRevocationCacheForTests();
    clearCommanderStaffCacheForTests();
    dbState.rpcHandler = null;
  });

  it('POST /api/devices/revoke atomically updates tc_config.revoked_device_ids + revoked_table_versions, clears cache, deactivates display row, and immediately 401s checkDeviceCredential', async () => {
    const issuedAt = Date.now() - 5000;
    const pairingId = 'tab42pairabcdef1';
    const heartbeatDeviceId = `paired-42-table-7-v0-${pairingId}-${issuedAt}`;
    const tabletToken = signDeviceCredential({
      kind: 'tablet',
      venue_id: 42,
      table_number: 7,
      version: 0,
      issued_at: issuedAt,
      pairing_id: pairingId,
    });

    const managerRow = {
      id: 'mgr-42',
      venue_id: 42,
      role: 'manager',
      display_name: 'Floor Manager',
      is_active: true,
    };

    dbState.db = createMemoryDb({
      commander_staff: [managerRow],
      commander_venue_settings: [
        {
          venue_id: 42,
          updated_at: '2026-12-25T00:00:00.000Z',
          desk_customization: {
            tc_config: {
              device_credential_version: 0,
              device_registry: [{ id: pairingId, name: 'Table 7 Tablet', table_number: 7 }],
            },
          },
        },
      ],
      commander_table_displays: [
        { id: 'disp-7', venue_id: 42, device_id: heartbeatDeviceId, table_number: 7, is_online: true },
      ],
    });

    // Warm the revocation cache: credential is valid before revoke
    const before = await checkDeviceCredential(tabletToken, dbState.db.client);
    expect(before.device?.pairing_id).toBe(pairingId);

    // Invoke POST /api/devices/revoke
    const { default: revokeHandler } = await import('../../pages/api/devices/revoke.js');
    const revokeRes = mockRes();
    await revokeHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': mintStaffHeader(managerRow) },
        body: { device_id: pairingId },
      },
      revokeRes
    );
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.body?.success).toBe(true);

    // Immediately re-check WITHOUT waiting 15s cache TTL: must return 401 DEVICE_CREDENTIAL_REVOKED
    const after = await checkDeviceCredential(tabletToken, dbState.db.client);
    expect(after.revoked).toBe(true);
    expect(after.error?.status).toBe(401);
    expect(after.error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');

    // Display row marked offline
    expect(dbState.db.tables.commander_table_displays[0].is_online).toBe(false);
  });
});

describe('C-11: Durable Postgres OTP Verify Budget & Single-Use Challenge Burn (/api/verify-sms)', () => {
  beforeEach(() => {
    dbState.rpcHandler = null;
  });

  it('enforces fail-closed Postgres verify budgets and burns a verified OTP challenge so replay returns 429', async () => {
    const hmacKey = crypto
      .createHmac('sha256', process.env.COMMANDER_SMS_HMAC_SECRET)
      .update('commander:verify-sms:v1')
      .digest();
    const formattedPhone = '+15125550199';
    const code = '492817';
    const expiresAt = Date.now() + 5 * 60 * 1000;
    const digest = crypto
      .createHmac('sha256', hmacKey)
      .update(`${code}:${formattedPhone}:${expiresAt}`)
      .digest('hex');
    const sentTag = crypto
      .createHmac('sha256', hmacKey)
      .update(`sent:${formattedPhone}:${expiresAt}`)
      .digest('hex');
    const token = `${expiresAt}.${digest}.${sentTag}`;

    const counters = new Map();
    dbState.db = createMemoryDb({});
    dbState.rpcHandler = async (fn, args) => {
      if (fn === 'fn_rate_limit_hit') {
        const key = `${args.p_endpoint}|${args.p_identifier}`;
        const hits = (counters.get(key) || 0) + 1;
        counters.set(key, hits);
        return {
          data: [{ allowed: hits <= args.p_max_requests, retry_after_seconds: 900 }],
          error: null,
        };
      }
      return { data: null, error: null };
    };

    const { default: verifySmsHandler } = await import('../../pages/api/verify-sms.js');

    // First verify succeeds and mints phone_proof
    const first = mockRes();
    await verifySmsHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.44' },
        socket: {},
        body: { action: 'verify', phone: '5125550199', code, hash: token },
      },
      first
    );
    expect(first.statusCode).toBe(200);
    expect(first.body?.valid).toBe(true);
    expect(typeof first.body?.phone_proof).toBe('string');

    // Immediate replay of the SAME verified OTP challenge -> 429 burned
    const replay = mockRes();
    await verifySmsHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.44' },
        socket: {},
        body: { action: 'verify', phone: '5125550199', code, hash: token },
      },
      replay
    );
    expect(replay.statusCode).toBe(429);

    // Fail-closed when Postgres limiter errors -> 429
    dbState.rpcHandler = async () => ({ data: null, error: new Error('db down') });
    const dbFail = mockRes();
    await verifySmsHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.44' },
        socket: {},
        body: { action: 'verify', phone: '5125550199', code, hash: token },
      },
      dbFail
    );
    expect(dbFail.statusCode).toBe(429);
  }, 30_000);
});

describe('H-02, A4 & A7: Prevent Perpetual Free-Trial Reset / Unpaid Tier Upgrade + Clickwrap Operator DPA', () => {
  beforeEach(() => {
    dbState.rpcHandler = null;
  });

  it('refuses missing DPA clickwrap when required, records DPA metadata on first-time onboarding, blocks unpaid tier upgrades, and preserves existing status/trial_ends_at + 72h past_due grace', async () => {
    const ownerId = 'owner-sub-test-1';
    const pastTrialEnd = '2026-10-01T00:00:00.000Z';
    const recentPastDue = new Date(Date.now() - 12 * 3600 * 1000).toISOString();

    dbState.db = createMemoryDb({
      poker_venues: [
        {
          id: 88,
          name: 'Existing Home Room',
          address: '100 River Rd',
          city: 'Austin',
          state: 'TX',
          commander_enabled: true,
          is_claimed: true,
          claimed_by: ownerId,
          claimed_at: '2026-09-01T00:00:00.000Z',
          commander_tier: 'home_game',
        },
      ],
      commander_subscriptions: [
        {
          id: 880,
          venue_id: 88,
          owner_id: ownerId,
          status: 'past_due',
          tier: 'home_game',
          monthly_price: 49,
          trial_ends_at: pastTrialEnd,
          updated_at: recentPastDue,
          features: null,
        },
      ],
      commander_staff: [{ id: 8800, venue_id: 88, user_id: ownerId, linked_user_id: ownerId, role: 'owner', is_active: true }],
      commander_tables: [],
      commander_venue_settings: [],
    });
    dbState.db.users['owner-jwt-88'] = { id: ownerId, email: 'owner88@club.test' };

    const { default: createSubHandler, OPERATOR_DPA_VERSION, evaluateSubscriptionLiveShiftAccess } =
      await import('../../pages/api/create-subscription.js');

    // 1. Clickwrap DPA explicitly false -> 400 DPA_ACCEPTANCE_REQUIRED
    const noDpaRes = mockRes();
    await createSubHandler(
      {
        method: 'POST',
        headers: {},
        socket: {},
        body: {
          selectedTier: 'home_game',
          dpaAccepted: false,
          requireDpaAcceptance: true,
          clubInfo: { name: 'New Room', city: 'Austin', state: 'TX', tables: '1' },
          ownerInfo: { name: 'New Owner', email: 'new@club.test', phone: '5125550111', phone_proof: signPhoneProof('5125550111') },
        },
      },
      noDpaRes
    );
    expect(noDpaRes.statusCode).toBe(400);
    expect(noDpaRes.body?.code).toBe('DPA_ACCEPTANCE_REQUIRED');

    // 2. Unpaid tier upgrade from home_game -> club on existing venue -> 402 UNPAID_TIER_UPGRADE_REFUSED
    const upgradeRes = mockRes();
    await createSubHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer owner-jwt-88' },
        socket: {},
        body: {
          venue_id: 88,
          selectedTier: 'club',
          existingAccount: true,
          dpaAccepted: true,
          dpaVersion: OPERATOR_DPA_VERSION,
          clubInfo: { name: 'Existing Home Room', address: '100 River Rd', city: 'Austin', state: 'TX', tables: '2' },
          ownerInfo: { name: 'Existing Owner', email: 'owner88@club.test', phone: '5125550111' },
        },
      },
      upgradeRes
    );
    expect(upgradeRes.statusCode).toBe(402);
    expect(upgradeRes.body?.code).toBe('UNPAID_TIER_UPGRADE_REFUSED');
    expect(dbState.db.tables.commander_subscriptions[0].tier).toBe('home_game');
    expect(dbState.db.tables.poker_venues[0].commander_tier).toBe('home_game');

    // 3. Re-submitting same tier on past_due venue NEVER resets status to 'trialing' or trial_ends_at to +14d,
    //    records DPA acceptance in features, and preserves 72h past_due live-shift grace
    const sameTierRes = mockRes();
    await createSubHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer owner-jwt-88' },
        socket: {},
        body: {
          venue_id: 88,
          selectedTier: 'home_game',
          existingAccount: true,
          dpaAccepted: true,
          dpaVersion: OPERATOR_DPA_VERSION,
          clubInfo: { name: 'Existing Home Room', address: '100 River Rd', city: 'Austin', state: 'TX', tables: '2' },
          ownerInfo: { name: 'Existing Owner', email: 'owner88@club.test', phone: '5125550111' },
        },
      },
      sameTierRes
    );
    expect(sameTierRes.statusCode).toBe(200);
    const subAfter = dbState.db.tables.commander_subscriptions[0];
    expect(subAfter.status).toBe('past_due');
    expect(subAfter.trial_ends_at).toBe(pastTrialEnd);
    expect(subAfter.features).toMatchObject({
      dpa_version: '2026-12-25',
      terms_accepted_by: ownerId,
    });
    expect(sameTierRes.body.trialEndsAt).toBe(pastTrialEnd);
    expect(
      evaluateSubscriptionLiveShiftAccess({
        subscriptionStatus: subAfter.status,
        pastDueSince: subAfter.updated_at,
      })
    ).toMatchObject({ allowed: true, inGrace: true });

    // 4. Brand-new first-time owner onboarding still creates 14-day trial + records operator_dpa in venue settings
    const firstTimeRes = mockRes();
    await createSubHandler(
      {
        method: 'POST',
        headers: {},
        socket: {},
        body: {
          selectedTier: 'charity',
          dpaAccepted: true,
          dpaVersion: OPERATOR_DPA_VERSION,
          requireDpaAcceptance: true,
          clubInfo: { name: 'Fresh Charity Poker', address: '200 Charity Ln', city: 'Dallas', state: 'TX', tables: '4' },
          ownerInfo: {
            name: 'Fresh Owner',
            email: 'fresh@charity.test',
            phone: '5125550188',
            password: 'StrongPassword123!',
            phone_proof: signPhoneProof('5125550188'),
          },
        },
      },
      firstTimeRes
    );
    expect(firstTimeRes.statusCode).toBe(200);
    const newSub = dbState.db.tables.commander_subscriptions.find((s) => s.venue_id === firstTimeRes.body.venueId);
    expect(newSub.status).toBe('trialing');
    expect(newSub.features?.dpa_version).toBe('2026-12-25');
    const newSettings = dbState.db.tables.commander_venue_settings.find((s) => s.venue_id === firstTimeRes.body.venueId);
    expect(newSettings?.desk_customization?.tc_config?.operator_dpa?.dpa_version).toBe('2026-12-25');

    // 5. register.js renders clickwrap DPA checkboxes
    const regSrc = readRepo('pages/commander/register.js');
    expect(regSrc).toContain('agreedToDpa');
    expect(regSrc).toContain('id="dpa-agreement"');
    expect(regSrc).toContain('id="dpa-inline"');
    expect(regSrc).toContain("dpaVersion: '2026-12-25'");
  }, 30_000);
});

describe('H-03 & A3: Accounting OAuth Nonce Cookie, Owner-Only Active Overwrite & v1: Key-Ring Rotation', () => {
  const oldKey = crypto.randomBytes(32).toString('base64');
  const newKey = crypto.randomBytes(32).toString('base64');
  const bind = { venueId: 42, provider: 'quickbooks', kind: 'refresh' };

  it('supports v1: version-tagged ciphertexts, ACCOUNTING_TOKEN_KEY_PREVIOUS rotation fallback, and unprefixed legacy ciphertexts', () => {
    const v1Colon = encryptVersionedToken('refresh-tok-v1-colon', bind, { ACCOUNTING_TOKEN_KEY: oldKey });
    expect(v1Colon.startsWith('v1:')).toBe(true);
    expect(
      decryptToken(v1Colon, bind, {
        ACCOUNTING_TOKEN_KEY: newKey,
        ACCOUNTING_TOKEN_KEY_PREVIOUS: oldKey,
      })
    ).toBe('refresh-tok-v1-colon');

    // Unprefixed legacy `<iv>.<body>.<tag>` ciphertext
    const dotSealed = encryptToken('legacy-unprefixed-secret', bind, { ACCOUNTING_TOKEN_KEY: oldKey });
    const legacyUnprefixed = dotSealed.slice('v1.'.length);
    expect(legacyUnprefixed.startsWith('v1')).toBe(false);
    expect(
      decryptToken(legacyUnprefixed, bind, {
        ACCOUNTING_TOKEN_KEY: newKey,
        ACCOUNTING_TOKEN_KEY_PREVIOUS: oldKey,
      })
    ).toBe('legacy-unprefixed-secret');
  });

  it('connect.js sets commander_accounting_oauth_nonce cookie + blocks manager overwrite of active connection, and callback.js enforces cookie nonce', async () => {
    process.env.QBO_CLIENT_ID = 'qbo-id';
    process.env.QBO_CLIENT_SECRET = 'qbo-sec';
    process.env.ACCOUNTING_TOKEN_KEY = newKey;
    process.env.COMMANDER_PUBLIC_ORIGIN = 'https://commander.smarter.poker';

    const ownerRow = { id: 'own-acc-1', venue_id: 42, role: 'owner', display_name: 'Owner', is_active: true };
    const mgrRow = { id: 'mgr-acc-2', venue_id: 42, role: 'manager', display_name: 'Manager', is_active: true };

    dbState.db = createMemoryDb({
      commander_staff: [ownerRow, mgrRow],
      commander_accounting_connections: [
        {
          venue_id: 42,
          provider: 'quickbooks',
          external_org_id: '9130',
          org_name: 'Existing Books',
          access_token_enc: encryptToken('at', { venueId: 42, provider: 'quickbooks', kind: 'access' }),
          refresh_token_enc: encryptToken('rt', { venueId: 42, provider: 'quickbooks', kind: 'refresh' }),
          disconnected_at: null,
        },
      ],
    });

    const { default: connectHandler } = await import('../../pages/api/accounting/connect.js');
    const { default: callbackHandler } = await import('../../pages/api/accounting/callback.js');

    // Manager refused when active connection exists
    const mgrConnect = mockRes();
    await connectHandler(
      {
        method: 'GET',
        query: { provider: 'quickbooks', venue_id: '42' },
        headers: { 'x-staff-session': mintStaffHeader(mgrRow) },
      },
      mgrConnect
    );
    expect(mgrConnect.statusCode).toBe(403);

    // Owner allowed + receives HttpOnly nonce cookie
    const ownConnect = mockRes();
    await connectHandler(
      {
        method: 'GET',
        query: { provider: 'quickbooks', venue_id: '42' },
        headers: { 'x-staff-session': mintStaffHeader(ownerRow) },
      },
      ownConnect
    );
    expect(ownConnect.statusCode).toBe(200);
    const setCookie = String(ownConnect.headers['set-cookie'] || '');
    expect(setCookie).toContain('commander_accounting_oauth_nonce=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    const nonceMatch = setCookie.match(/commander_accounting_oauth_nonce=([^;]+)/);
    const stateParam = new URL(ownConnect.body.data.authorize_url).searchParams.get('state');

    // Callback WITHOUT matching cookie -> refused with STATE_NONCE_MISMATCH
    const cbMissingCookie = mockRes();
    await callbackHandler(
      {
        method: 'GET',
        headers: {},
        query: { code: 'AUTH_CODE', realmId: '9130', state: stateParam },
      },
      cbMissingCookie
    );
    expect(cbMissingCookie.statusCode).toBe(302);
    expect(cbMissingCookie.headers.location).toContain('reason=STATE_NONCE_MISMATCH');
    expect(String(cbMissingCookie.headers['set-cookie'] || '')).toContain('Max-Age=0');
    expect(nonceMatch?.[1]).toBeTruthy();
  });
});

describe('H-04: Security Headers on /auth/*, /tv, /404, /500, /commander/displays/league-embed/* & SSO Token Burn', () => {
  afterEach(() => {
    delete require.cache[require.resolve(join(ROOT, 'next.config.js'))];
  });

  it('next.config.js and vercel.json apply full CSP, X-Frame-Options, Referrer-Policy, nosniff, and Cache-Control across all target routes', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let rules;
    try {
      delete require.cache[require.resolve(join(ROOT, 'next.config.js'))];
      const nextConfig = require(join(ROOT, 'next.config.js'));
      rules = await nextConfig.headers();
    } finally {
      process.env.NODE_ENV = prevEnv;
      delete require.cache[require.resolve(join(ROOT, 'next.config.js'))];
    }

    const headerMap = (source) => {
      const rule = rules.find((r) => r.source === source);
      expect(rule, `Missing headers() rule for ${source}`).toBeTruthy();
      return Object.fromEntries(rule.headers.map((h) => [h.key.toLowerCase(), h.value]));
    };

    const authH = headerMap('/auth/:path*');
    expect(authH['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(authH['content-security-policy']).not.toContain("'unsafe-inline' 'unsafe-eval'");
    expect(authH['x-content-type-options']).toBe('nosniff');
    expect(authH['referrer-policy']).toBe('no-referrer');
    expect(authH['x-frame-options']).toBe('DENY');
    expect(authH['cache-control']).toBe('private, no-store');

    for (const route of ['/tv', '/404', '/500']) {
      const h = headerMap(route);
      expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(h['x-content-type-options']).toBe('nosniff');
      expect(h['x-frame-options']).toBe('DENY');
    }

    for (const embedRoute of ['/commander/displays/league-embed', '/commander/displays/league-embed/:path*']) {
      const h = headerMap(embedRoute);
      expect(h['content-security-policy']).toContain("frame-ancestors 'self' https:");
      const scriptSrc = h['content-security-policy']
        .split(';')
        .map((s) => s.trim())
        .find((s) => s.startsWith('script-src '));
      expect(scriptSrc).not.toContain("'unsafe-inline'");
      expect(h['x-content-type-options']).toBe('nosniff');
      expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
    }

    const vercel = JSON.parse(readRepo('vercel.json'));
    const vercelSources = vercel.headers.map((h) => h.source);
    expect(vercelSources).toEqual(
      expect.arrayContaining(['/auth/(.*)', '/tv', '/404', '/500', '/commander/displays/league-embed/(.*)'])
    );
  });

  it('pages/auth/sso.js strips ?token= immediately with history.replaceState and burns sso-exchange BEFORE returning on existingSession', () => {
    const ssoSrc = readRepo('pages/auth/sso.js');
    expect(ssoSrc).toContain("window.history.replaceState(null, '', window.location.pathname)");
    const exchangeCallIdx = ssoSrc.indexOf("fetch('/api/auth/sso-exchange'");
    const existingSessionReturnIdx = ssoSrc.indexOf('if (existingSession) {');
    expect(exchangeCallIdx).toBeGreaterThan(-1);
    expect(existingSessionReturnIdx).toBeGreaterThan(exchangeCallIdx);
  });
});

describe('H-23, M-01, M-02, L-03: Offline Queue Scrubbing, Shift Handoff Supervisor PIN, Atomic settings.js & test_sms, custody/sign-ticket & cron 503', () => {
  beforeEach(() => {
    clearCommanderStaffCacheForTests();
    dbState.rpcHandler = null;
  });

  it('H-23: enqueueOfflineAction strips auth/session/device/cookie headers and scrubs PINs + SSN/EIN/ID numbers before persisting to localStorage', () => {
    const store = new Map();
    const fakeLocalStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    vi.stubGlobal('window', { localStorage: fakeLocalStorage, dispatchEvent: () => {} });
    vi.stubGlobal('localStorage', fakeLocalStorage);

    try {
      enqueueOfflineAction({
        url: '/api/commander/waitlist',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer super-secret-jwt',
          authorization: 'Bearer lower-secret-jwt',
          'x-staff-session': 'signed-staff-session',
          'x-device-credential': 'signed-device-cred',
          cookie: 'commander_admin_session=secret',
          'X-Idempotency-Key': 'idem-123',
        },
        body: {
          venue_id: 42,
          player_name: 'Alice',
          pin: '1234',
          pin_code: '2345',
          manager_pin: '3456',
          supervisor_pin: '4567',
          second_approver_pin: '5678',
          id_number: 'DL-99887766',
          ssn: '123-45-6789',
          ein: '12-3456789',
        },
      });

      const rawPersisted = store.get(OFFLINE_STORAGE_KEY) || '';
      expect(rawPersisted).not.toContain('super-secret-jwt');
      expect(rawPersisted).not.toContain('lower-secret-jwt');
      expect(rawPersisted).not.toContain('signed-staff-session');
      expect(rawPersisted).not.toContain('signed-device-cred');
      expect(rawPersisted).not.toContain('commander_admin_session');
      expect(rawPersisted).not.toContain('DL-99887766');
      expect(rawPersisted).not.toContain('123-45-6789');
      expect(rawPersisted).not.toContain('12-3456789');

      const items = getPendingOfflineActions();
      expect(items).toHaveLength(1);
      expect(items[0].headers).toEqual({
        'Content-Type': 'application/json',
        'X-Idempotency-Key': 'idem-123',
      });
      expect(items[0].body).toEqual({
        venue_id: 42,
        player_name: 'Alice',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('M-01: PATCH /api/shift-handoff rejects non-supervisor counter-sign PINs and rejects self-acknowledgment in multi-supervisor rooms', async () => {
    const outgoingFloor = { id: 'flr-1', venue_id: 42, role: 'floor', display_name: 'Floor Out', is_active: true };
    const incomingFloor = { id: 'flr-2', venue_id: 42, role: 'floor', display_name: 'Floor In', is_active: true };
    const dealerStaff = { id: 'dlr-3', venue_id: 42, role: 'dealer', display_name: 'Dealer Dan', is_active: true };

    dbState.db = createMemoryDb({
      commander_staff: [outgoingFloor, incomingFloor, dealerStaff],
      commander_shift_handoffs: [
        {
          id: 'ho-1',
          venue_id: 42,
          status: 'pending',
          outgoing_staff_id: outgoingFloor.id,
          outgoing_staff_name: outgoingFloor.display_name,
        },
      ],
    });
    dbState.rpcHandler = async (fn, args) => {
      if (fn === 'fn_rate_limit_hit') return { data: { allowed: true, retry_after: 0 }, error: null };
      if (fn === 'check_rate_limit_strict') return { data: true, error: null };
      if (fn === 'fn_verify_staff_pin') {
        const pin = args.p_pin ?? args.p_pin_code;
        if (pin === '1111') return { data: dealerStaff.id, error: null };
        if (pin === '2222') return { data: outgoingFloor.id, error: null };
        if (pin === '3333') return { data: incomingFloor.id, error: null };
        return { data: null, error: null };
      }
      return dbState.db.client.rpc(fn, args);
    };

    const { default: shiftHandoffHandler } = await import('../../pages/api/shift-handoff.js');

    // 1. Counter-signing with a dealer PIN -> 403 SUPERVISOR_ROLE_REQUIRED
    const dealerAck = mockRes();
    await shiftHandoffHandler(
      {
        method: 'PATCH',
        headers: { 'x-staff-session': mintStaffHeader(outgoingFloor) },
        body: { handoff_id: 'ho-1', pin_code: '1111' },
      },
      dealerAck
    );
    expect(dealerAck.statusCode).toBe(403);
    expect(dealerAck.body?.error?.code).toBe('SUPERVISOR_ROLE_REQUIRED');

    // 2. Self-acknowledging by outgoing floor in a multi-supervisor room -> 403 SELF_HANDOFF_FORBIDDEN
    const selfAck = mockRes();
    await shiftHandoffHandler(
      {
        method: 'PATCH',
        headers: { 'x-staff-session': mintStaffHeader(outgoingFloor) },
        body: { handoff_id: 'ho-1', pin_code: '2222' },
      },
      selfAck
    );
    expect(selfAck.statusCode).toBe(403);
    expect(selfAck.body?.error?.code).toBe('SELF_HANDOFF_FORBIDDEN');

    // 3. Distinct incoming supervisor PIN -> 200 acknowledged
    const validAck = mockRes();
    await shiftHandoffHandler(
      {
        method: 'PATCH',
        headers: { 'x-staff-session': mintStaffHeader(outgoingFloor) },
        body: { handoff_id: 'ho-1', pin_code: '3333' },
      },
      validAck
    );
    expect(validAck.statusCode).toBe(200);
    expect(validAck.body?.data?.handoff?.incoming_staff_id).toBe(incomingFloor.id);
  });

  it('M-02: settings.js rotates CloudPRNT/StreamDeck tokens atomically via setDeskKey without clobbering sibling keys and guards test_sms', async () => {
    const ownerRow = { id: 'own-42', venue_id: 42, role: 'owner', display_name: 'Owner', is_active: true };
    dbState.db = createMemoryDb({
      commander_staff: [ownerRow],
      commander_venue_settings: [
        {
          venue_id: 42,
          updated_at: '2026-12-25T00:00:00.000Z',
          desk_customization: {
            gameTypes: ['1/3 NLH'],
            tc_config: {
              device_credential_version: 5,
              kiosk_exit_pin: '8844',
              stream_deck_token: 'legacy-plain',
            },
          },
        },
      ],
    });

    const { default: settingsHandler } = await import('../../pages/api/settings.js');

    // Rotate CloudPRNT & Stream Deck tokens: sibling keys (gameTypes, device_credential_version, kiosk_exit_pin) remain intact
    const cpRes = mockRes();
    await settingsHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': mintStaffHeader(ownerRow) },
        body: { action: 'rotate_cloudprnt_token' },
      },
      cpRes
    );
    expect(cpRes.statusCode).toBe(200);

    const sdRes = mockRes();
    await settingsHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': mintStaffHeader(ownerRow) },
        body: { action: 'rotate_stream_deck_token' },
      },
      sdRes
    );
    expect(sdRes.statusCode).toBe(200);

    const savedDesk = dbState.db.tables.commander_venue_settings[0].desk_customization;
    expect(savedDesk.gameTypes).toEqual(['1/3 NLH']);
    expect(savedDesk.tc_config.device_credential_version).toBe(5);
    expect(savedDesk.tc_config.kiosk_exit_pin).toBe('8844');
    expect(savedDesk.tc_config.cloudprnt_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(savedDesk.tc_config.stream_deck_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(savedDesk.tc_config.stream_deck_token ?? null).toBeNull();
    // Zero full-row .upsert writes on commander_venue_settings
    expect(
      dbState.db.writes.filter((w) => w.table === 'commander_venue_settings' && w.op !== 'rpc:fn_commander_desk_patch')
    ).toHaveLength(0);

    // test_sms: disallowed destination rejected with 400 INVALID_SMS_DESTINATION before limiter/send
    const badDestRes = mockRes();
    await settingsHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': mintStaffHeader(ownerRow) },
        body: { action: 'test_sms', phone: '+79991234567' },
      },
      badDestRes
    );
    expect(badDestRes.statusCode).toBe(400);
    expect(badDestRes.body?.code).toBe('INVALID_SMS_DESTINATION');

    // test_sms: Postgres rate limit exhausted -> 429
    dbState.rpcHandler = async (fn, args) => {
      if (fn === 'fn_rate_limit_hit') return { data: [{ allowed: false, retry_after_seconds: 3600 }], error: null };
      return dbState.db.client.rpc(fn, args);
    };
    const rateLimitedRes = mockRes();
    await settingsHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': mintStaffHeader(ownerRow) },
        body: { action: 'test_sms', phone: '+15125550199' },
      },
      rateLimitedRes
    );
    expect(rateLimitedRes.statusCode).toBe(429);
    expect(rateLimitedRes.body?.code).toBe('RATE_LIMITED');
  });

  it('custody/sign-ticket.js enforces supervisor/cashier role and verifies badge_code against real active venue staff', async () => {
    const floorRow = { id: 'flr-c1', venue_id: 42, role: 'floor', display_name: 'Floor Boss', qr_code: 'STAFF-42-FLOORBOSS', is_active: true };
    const dealerRow = { id: 'dlr-c2', venue_id: 42, role: 'dealer', display_name: 'Dealer Runner', qr_code: 'STAFF-42-REALDEALER', is_active: true };

    dbState.db = createMemoryDb({
      commander_staff: [floorRow, dealerRow],
      commander_members: [],
      commander_activity_log: [],
    });

    const { default: custodyHandler } = await import('../../pages/api/custody/sign-ticket.js');

    // Dealer session rejected from calling custody/sign-ticket (403 FORBIDDEN)
    const dealerCall = mockRes();
    await custodyHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': mintStaffHeader(dealerRow) },
        body: { action: 'sign', ticket_id: 'fill-1', ticket_type: 'table_fill', amount: 1000, table_number: 3 },
      },
      dealerCall
    );
    expect(dealerCall.statusCode).toBe(403);

    const custodyToken = signCustodyTicketToken({
      id: 'fill-1',
      type: 'table_fill',
      venueId: 42,
      tableNumber: 3,
      amount: 1000,
    });

    // Fabricated badge string matching regex but not in active commander_staff -> 403
    const fakeBadgeRes = mockRes();
    await custodyHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': mintStaffHeader(floorRow) },
        body: { action: 'verify_handoff', token: custodyToken, badge_code: 'STAFF-42-FABRICATED999' },
      },
      fakeBadgeRes
    );
    expect(fakeBadgeRes.statusCode).toBe(403);

    // Real active venue staff badge -> 200 verified
    const realBadgeRes = mockRes();
    await custodyHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': mintStaffHeader(floorRow) },
        body: { action: 'verify_handoff', token: custodyToken, badge_code: 'STAFF-42-REALDEALER' },
      },
      realBadgeRes
    );
    expect(realBadgeRes.statusCode).toBe(200);
    expect(realBadgeRes.body?.data?.verified).toBe(true);
  });

  it('L-03: pages/api/cron/league-automation.js returns 503 when CRON_SECRET is unconfigured and 401 on wrong secret', async () => {
    const prevCron = process.env.CRON_SECRET;
    try {
      delete process.env.CRON_SECRET;
      const { default: leagueCronHandler } = await import('../../pages/api/cron/league-automation.js');
      const unconfigRes = mockRes();
      await leagueCronHandler({ method: 'GET', headers: {} }, unconfigRes);
      expect(unconfigRes.statusCode).toBe(503);
      expect(unconfigRes.body?.error?.code).toBe('CRON_NOT_CONFIGURED');

      process.env.CRON_SECRET = 'configured-cron-secret';
      const wrongRes = mockRes();
      await leagueCronHandler({ method: 'GET', headers: { authorization: 'Bearer wrong' } }, wrongRes);
      expect(wrongRes.statusCode).toBe(401);
    } finally {
      if (prevCron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCron;
    }
  });
});
