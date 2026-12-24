/**
 * Phase 4 Lane P1 Regression Suite:
 *  1. Strictly 4-digit PIN rules + weak-PIN guard (staffPinRules.js)
 *  2. Immediate PIN-reset token revocation for regular & override sessions (auth.js)
 *  3. NAT-safe burst rate limiting, strict 4-digit check & Tier 2/3 lockout alerts (verify-pin.js)
 *  4. Security audit log & bounded expired rate-limit pruner RPC (pin-lockouts.js)
 *  5. Weak-PIN rejection, pin_updated_at stamping & manager-only Badge QR rotation (staff/index.js & staff/[id].js)
 *  6. Self-service 4-digit PIN change with lockout protection & fresh session (staff/change-pin.js)
 *  7. UI strict 4-digit contracts, StaffPinModal consolidation, Manager Lockout Alert & SQL migration invariants
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { readCashierWindow } from './helpers/cashierSource.js';

globalThis.React = React;

const logActionMock = vi.fn(async () => null);
const sendVenuePushMock = vi.fn(async () => true);

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/venuePush', () => ({ sendVenuePush: sendVenuePushMock }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: logActionMock,
  logAudit: vi.fn(async () => null),
  AuditActions: {
    AUTH_PIN_VERIFY: { action: 'pin_verify', category: 'auth' },
    STAFF_ADD: { action: 'add', category: 'staff' },
    STAFF_UPDATE: { action: 'update', category: 'staff' },
    STAFF_REMOVE: { action: 'remove', category: 'staff' },
  },
}));

const {
  STAFF_PIN_SET_RE,
  STAFF_PIN_ENTRY_RE,
  STAFF_PIN_ENTRY_MAX,
  STAFF_PIN_SET_MESSAGE,
  STAFF_PIN_ENTRY_MESSAGE,
  WEAK_STAFF_PINS,
  isSettableStaffPin,
  isEnterableStaffPin,
  isWeakStaffPin,
  validateNewStaffPin,
} = await import('../../src/lib/commander/staffPinRules.js');
const {
  signStaffSession,
  verifyStaffSession,
  signPinDeviceToken,
} = await import('../../src/lib/commander/auth.js');
const {
  default: verifyPinHandler,
  overrideSessionFields,
} = await import('../../pages/api/staff/verify-pin.js');
const { default: pinLockoutsHandler } = await import('../../pages/api/staff/pin-lockouts.js');
const { default: staffIndexHandler } = await import('../../pages/api/staff/index.js');
const { default: staffIdHandler } = await import('../../pages/api/staff/[id].js');
const { default: changePinHandler } = await import('../../pages/api/staff/change-pin.js');
const { default: StaffPinModal } = await import('../../src/components/commander/shared/StaffPinModal.jsx');
const { isEscalatedPinLockout } = await import('../../src/components/commander/staff/PinLockoutBanner.jsx');
const { SATIN_DIALOG_IDS } = await import('../../src/components/commander/shared/staffRouteRegistry.js');

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function sqlLikeToRegex(pattern) {
  let out = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) {
      out += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    } else if (ch === '%') {
      out += '.*';
    } else if (ch === '_') {
      out += '.';
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  out += '$';
  return new RegExp(out);
}

function installRateLimitOrSupport(db) {
  const baseFrom = db.client.from;
  db.client.from = (tableName) => {
    const builder = baseFrom(tableName);
    if (tableName !== 'commander_rate_limits') return builder;
    const origOr = builder.or.bind(builder);
    const origIn = builder.in.bind(builder);
    builder.or = (expr) => {
      if (String(expr).includes('.like.')) {
        const rows = db.tables.commander_rate_limits || [];
        const matchedIds = rows.filter((row) => String(expr).split(',').some((part) => {
          const [col, op, ...rest] = part.split('.');
          const val = rest.join('.');
          if (op === 'eq') return String(row[col]) === val;
          if (op === 'like') return typeof row[col] === 'string' && sqlLikeToRegex(val).test(row[col]);
          return false;
        })).map((r) => r.id);
        return origIn('id', matchedIds.length > 0 ? matchedIds : ['__no_match__']);
      }
      return origOr(expr);
    };
    return builder;
  };
}

const OWNER = staffRow('11111111-1111-4111-8111-111111111111', 1996, 'owner', {
  display_name: 'Owner One',
  pin: '4829',
  qr_code: 'STAFF-1996-origown1',
});
const MANAGER = staffRow('22222222-2222-4222-8222-222222222222', 1996, 'manager', {
  display_name: 'Manager Morgan',
  pin: '7391',
  qr_code: 'STAFF-1996-origmgr1',
});
const CASHIER = staffRow('33333333-3333-4333-8333-333333333333', 1996, 'cashier', {
  display_name: 'Casey Cashier',
  pin: '5084',
  qr_code: 'STAFF-1996-origcsh1',
});
const DEALER = staffRow('44444444-4444-4444-8444-444444444444', 1996, 'dealer', {
  display_name: 'Dana Dealer',
  pin: '6142',
  qr_code: 'STAFF-1996-origdlr1',
});
const OTHER_VENUE_MGR = staffRow('55555555-5555-4555-8555-555555555555', 2002, 'manager', {
  display_name: 'Other Club Manager',
  pin: '8493',
  qr_code: 'STAFF-2002-othermgr',
});

describe('1. staffPinRules.js strictly 4-digit law and weak-PIN guard', () => {
  it('enforces exact 4-digit regex on both set and entry (zero 5- or 6-digit acceptance)', () => {
    expect(STAFF_PIN_SET_RE.source).toBe('^\\d{4}$');
    expect(STAFF_PIN_ENTRY_RE.source).toBe('^\\d{4}$');
    expect(STAFF_PIN_ENTRY_MAX).toBe(4);
    expect(STAFF_PIN_SET_MESSAGE).toBe('PIN Must Be Exactly 4 Digits');
    expect(STAFF_PIN_ENTRY_MESSAGE).toBe('Enter Your 4-Digit Staff PIN');

    for (const bad of ['', '1', '123', '12345', '123456', '12ab', '4829a', null, undefined]) {
      expect(isSettableStaffPin(bad), `settable(${bad})`).toBe(false);
      expect(isEnterableStaffPin(bad), `enterable(${bad})`).toBe(false);
      const check = validateNewStaffPin(bad);
      expect(check.ok).toBe(false);
      expect(check.code).toBe('INVALID_FORMAT');
    }
  });

  it('blocks all weak trivial patterns on set/reset while still allowing entry of legacy weak 4-digit PINs', () => {
    const weakSamples = [
      '0000', '1111', '2222', '5555', '9999',
      '0123', '1234', '2345', '3456', '6789',
      '9876', '8765', '4321', '3210',
      '2580', '0852', '1122', '1212', '0001', '1004', '2020', '2024', '2025', '2026',
    ];
    for (const pin of weakSamples) {
      expect(WEAK_STAFF_PINS.has(pin), `WEAK_STAFF_PINS has ${pin}`).toBe(true);
      expect(isWeakStaffPin(pin), `isWeakStaffPin(${pin})`).toBe(true);
      const res = validateNewStaffPin(pin);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('WEAK_PIN');
      expect(res.error).not.toMatch(/[\u2014\u2013]/);
      // Entry remains 4-digit format check only so existing weak PINs are never locked out
      expect(isEnterableStaffPin(pin)).toBe(true);
    }

    for (const strong of ['4829', '7391', '5084', '6142', '9047']) {
      expect(isWeakStaffPin(strong)).toBe(false);
      expect(validateNewStaffPin(strong)).toEqual({ ok: true });
      expect(isEnterableStaffPin(strong)).toBe(true);
    }
  });
});

describe('2. auth.js immediate PIN-reset token revocation for regular AND override tokens', () => {
  it('rejects pre-reset regular & override tokens, accepts post-reset regular & override tokens, and blocks override tampering', async () => {
    const now = Date.now();
    const resetAtMs = now - 60_000; // PIN was reset 60 seconds ago
    const resetAtIso = new Date(resetAtMs).toISOString();

    harness.reset({
      commander_staff: [
        staffRow(MANAGER.id, 1996, 'manager', {
          display_name: 'Manager Morgan',
          pin_updated_at: resetAtIso,
        }),
      ],
    });

    // 1. Pre-reset regular PIN session -> REJECTED
    const preRegular = signStaffSession({
      id: MANAGER.id,
      venue_id: 1996,
      role: 'manager',
      session_ts: resetAtMs - 5_000,
    });
    const preRegRes = await verifyStaffSession({ headers: { 'x-staff-session': JSON.stringify(preRegular) } });
    expect(preRegRes.error?.status).toBe(401);
    expect(preRegRes.error?.code).toBe('SESSION_EXPIRED');

    // 2. Pre-reset override token -> REJECTED
    const preOverride = signStaffSession({
      id: MANAGER.id,
      venue_id: 1996,
      role: 'manager',
      ...overrideSessionFields(resetAtMs - 5_000),
    });
    const preOvrRes = await verifyStaffSession({ headers: { 'x-staff-session': JSON.stringify(preOverride) } });
    expect(preOvrRes.error?.status).toBe(401);
    expect(preOvrRes.error?.code).toBe('SESSION_EXPIRED');

    // 3. Post-reset regular PIN session -> ACCEPTED
    const postRegular = signStaffSession({
      id: MANAGER.id,
      venue_id: 1996,
      role: 'manager',
      session_ts: resetAtMs + 5_000,
    });
    const postRegRes = await verifyStaffSession({ headers: { 'x-staff-session': JSON.stringify(postRegular) } });
    expect(postRegRes.error).toBeUndefined();
    expect(postRegRes.staff.id).toBe(MANAGER.id);

    // 4. Post-reset override token (backdated session_ts!) -> ACCEPTED
    const postOverride = signStaffSession({
      id: MANAGER.id,
      venue_id: 1996,
      role: 'manager',
      ...overrideSessionFields(resetAtMs + 5_000),
    });
    const postOvrRes = await verifyStaffSession({ headers: { 'x-staff-session': JSON.stringify(postOverride) } });
    expect(postOvrRes.error).toBeUndefined();
    expect(postOvrRes.staff.id).toBe(MANAGER.id);

    // 5. Tamper check: attacker cannot add override: true to a revoked regular token to bypass revocation
    const forgedOverride = { ...preRegular, override: true };
    const forgedRes = await verifyStaffSession({ headers: { 'x-staff-session': JSON.stringify(forgedOverride) } });
    expect(forgedRes.error?.status).toBe(401);
    expect(forgedRes.error?.code).toBe('SESSION_EXPIRED');
  });

  it('gracefully accepts signed PIN sessions when pin_updated_at is null or absent', async () => {
    harness.reset({
      commander_staff: [
        staffRow(CASHIER.id, 1996, 'cashier', { pin_updated_at: null }),
      ],
    });
    const token = signStaffSession({ id: CASHIER.id, venue_id: 1996, role: 'cashier' });
    const out = await verifyStaffSession({ headers: { 'x-staff-session': JSON.stringify(token) } });
    expect(out.error).toBeUndefined();
    expect(out.staff.id).toBe(CASHIER.id);
  });
});

describe('3. verify-pin.js strict 4-digit check, NAT-safe burst limiting, and Tier 2/3 lockout alerts', () => {
  beforeEach(() => {
    logActionMock.mockClear();
    sendVenuePushMock.mockClear();
    const db = harness.reset({
      commander_staff: [OWNER, MANAGER, CASHIER, DEALER],
      poker_venues: [{ id: 1996, name: 'Club JAQK', commander_tier: 'club' }],
      commander_subscriptions: [{ venue_id: 1996, tier: 'club', status: 'active', created_at: '2026-12-01T00:00:00Z' }],
      commander_venue_settings: [{ venue_id: 1996, security_gate_enabled: false }],
    });
    installPinLimiter(db);
  });

  it('rejects 5-digit, 6-digit, and 3-digit PINs with HTTP 400 VALIDATION_ERROR', async () => {
    for (const badPin of ['123', '48291', '482910', 'abcd']) {
      const res = await call(verifyPinHandler, {
        method: 'POST',
        body: { venue_id: 1996, pin_code: badPin },
      });
      expect(res.statusCode, `pin=${badPin}`).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toBe('PIN Must Be Exactly 4 Digits');
    }
  });

  it('allows 8 rapid valid PINs from an enrolled terminal or signed staff session sharing one NAT IP while keeping unknown callers at 5/min', async () => {
    const sharedNatIp = '203.0.113.55';
    const deviceTok = signPinDeviceToken('1996', 'tablet-nat-001');

    // Enrolled terminal: 8 consecutive rapid valid PINs on same NAT IP all succeed
    for (let i = 0; i < 8; i += 1) {
      const res = await call(verifyPinHandler, {
        method: 'POST',
        headers: {
          'x-forwarded-for': sharedNatIp,
          cookie: `cmd_pin_dev_1996=${deviceTok}`,
        },
        body: { venue_id: 1996, pin_code: '4829' },
      });
      expect(res.statusCode, `enrolled attempt ${i + 1}`).toBe(200);
      expect(res.body.data.valid).toBe(true);
    }

    // Verify per-terminal bucket (identifier_type 'ip' per live CHECK constraint, 15/min) and room-wide known IP ceiling (ip, 60/min) were used
    const rateHits = harness.db.rpcCalls.filter((c) => c.fn === 'fn_rate_limit_hit' && c.args.p_endpoint === 'staff/verify-pin');
    expect(rateHits.some((c) => c.args.p_identifier.startsWith('term:device:') && c.args.p_identifier_type === 'ip' && c.args.p_max_requests === 15)).toBe(true);
    expect(rateHits.some((c) => c.args.p_identifier === `${sharedNatIp}:known:1996` && c.args.p_identifier_type === 'ip' && c.args.p_max_requests === 60)).toBe(true);
    expect(rateHits.every((c) => ['user', 'ip', 'api_key', 'venue'].includes(c.args.p_identifier_type))).toBe(true);

    // Signed staff session override: 8 more rapid valid PINs on same NAT IP also succeed
    const staffHdr = await staffHeader(CASHIER);
    for (let i = 0; i < 8; i += 1) {
      const res = await call(verifyPinHandler, {
        method: 'POST',
        headers: {
          ...staffHdr,
          'x-forwarded-for': sharedNatIp,
        },
        body: { venue_id: 1996, pin_code: '7391', purpose: 'override' },
      });
      expect(res.statusCode, `staff attempt ${i + 1}`).toBe(200);
      expect(res.body.data.valid).toBe(true);
    }

    // Unknown unauthenticated caller on a fresh IP is still strictly capped at 5/min
    const unknownIp = '198.51.100.99';
    for (let i = 0; i < 5; i += 1) {
      const ok = await call(verifyPinHandler, {
        method: 'POST',
        headers: { 'x-forwarded-for': unknownIp },
        body: { venue_id: 1996, pin_code: '4829' },
      });
      expect(ok.statusCode).toBe(200);
    }
    const sixth = await call(verifyPinHandler, {
      method: 'POST',
      headers: { 'x-forwarded-for': unknownIp },
      body: { venue_id: 1996, pin_code: '4829' },
    });
    expect(sixth.statusCode).toBe(429);
  });

  it('logs pin_lockout_triggered security audit and triggers staff venue push when failures escalate into lockout', async () => {
    // 7 wrong PINs from distinct IPs cross the 6-failure venue tier (900s lockout >= 300s)
    for (let i = 0; i < 7; i += 1) {
      await call(verifyPinHandler, {
        method: 'POST',
        headers: { 'x-forwarded-for': `198.51.101.${i + 10}` },
        body: { venue_id: 1996, pin_code: '9999' },
      });
    }

    const lockoutAudits = logActionMock.mock.calls.filter(
      ([action]) => action?.action === 'pin_lockout_triggered' && action?.category === 'security',
    );
    expect(lockoutAudits.length).toBeGreaterThanOrEqual(1);
    expect(lockoutAudits[0][1].metadata.blocked_seconds).toBeGreaterThanOrEqual(300);
    expect(sendVenuePushMock).toHaveBeenCalledWith(1996, ['staff']);
  });
});

describe('4. pin-lockouts.js security audit logging and bounded rate-limit pruning RPC', () => {
  const LOCK_A = '11111111-aaaa-4111-8111-111111111101';
  const LOCK_B = '11111111-aaaa-4111-8111-111111111102';
  const FUTURE = new Date(Date.now() + 30 * 60 * 1000).toISOString();

  beforeEach(() => {
    logActionMock.mockClear();
    const db = harness.reset({
      commander_staff: [OWNER, MANAGER],
      commander_rate_limits: [
        {
          id: LOCK_A,
          identifier: '203.0.113.44:1996',
          identifier_type: 'ip',
          endpoint: 'staff/verify-pin',
          request_count: 6,
          max_requests: 5,
          is_blocked: true,
          blocked_until: FUTURE,
          block_reason: 'Rate Limit Exceeded',
        },
        {
          id: LOCK_B,
          identifier: 'venue:1996',
          identifier_type: 'venue',
          endpoint: 'staff/verify-pin:fail:hour',
          request_count: 16,
          max_requests: 15,
          is_blocked: true,
          blocked_until: FUTURE,
          block_reason: 'Rate Limit Exceeded',
        },
      ],
    });
    installRateLimitOrSupport(db);
    db.rpcHandlers.commander_prune_expired_rate_limits = () => ({ data: 12, error: null });
  });

  it('writes security audit with cleared_count, sanitized cleared_identifiers, clear_all and invokes commander_prune_expired_rate_limits', async () => {
    const hdr = await staffHeader(MANAGER);

    // Single clear
    const singleRes = await call(pinLockoutsHandler, {
      method: 'DELETE',
      query: { id: LOCK_A },
      headers: hdr,
    });
    expect(singleRes.statusCode).toBe(200);
    expect(logActionMock).toHaveBeenCalledTimes(1);
    expect(logActionMock.mock.calls[0][0]).toEqual({ action: 'pin_lockout_cleared', category: 'security' });
    expect(logActionMock.mock.calls[0][1].metadata).toMatchObject({
      cleared_count: 1,
      clear_all: false,
      cleared_identifiers: ['ip:[redacted]:1996'],
    });
    expect(JSON.stringify(logActionMock.mock.calls[0][1])).not.toContain('203.0.113.44');

    const pruneCallsAfterSingle = harness.db.rpcCalls.filter((c) => c.fn === 'commander_prune_expired_rate_limits');
    expect(pruneCallsAfterSingle).toHaveLength(1);
    expect(pruneCallsAfterSingle[0].args).toEqual({ p_older_than_hours: 24, p_batch_limit: 500 });

    // Clear-all
    logActionMock.mockClear();
    const allRes = await call(pinLockoutsHandler, {
      method: 'DELETE',
      headers: hdr,
    });
    expect(allRes.statusCode).toBe(200);
    expect(logActionMock).toHaveBeenCalledTimes(1);
    expect(logActionMock.mock.calls[0][0]).toEqual({ action: 'pin_lockout_cleared', category: 'security' });
    expect(logActionMock.mock.calls[0][1].metadata).toMatchObject({
      cleared_count: 1,
      clear_all: true,
      cleared_identifiers: ['venue:1996'],
    });
    expect(harness.db.rpcCalls.filter((c) => c.fn === 'commander_prune_expired_rate_limits')).toHaveLength(2);
  });
});

describe('5. staff/index.js & staff/[id].js weak-PIN guard, pin_updated_at, and rotate_badge_qr', () => {
  beforeEach(() => {
    logActionMock.mockClear();
    const db = harness.reset({
      commander_staff: [OWNER, MANAGER, CASHIER, DEALER, OTHER_VENUE_MGR],
      poker_venues: [{ id: 1996, name: 'Club JAQK' }],
      commander_members: [],
    });
    db.rpcHandlers.fn_staff_pin_taken = () => ({ data: false, error: null });
  });

  it('rejects weak PINs on staff creation and PIN reset, and stamps pin_updated_at on valid strong 4-digit PIN', async () => {
    const hdr = await staffHeader(MANAGER);

    const weakCreate = await call(staffIndexHandler, {
      method: 'POST',
      headers: hdr,
      body: { venue_id: 1996, display_name: 'New Floor', role: 'floor', pin_code: '1234' },
    });
    expect(weakCreate.statusCode).toBe(400);
    expect(weakCreate.body.error.code).toBe('WEAK_PIN');

    const fiveDigitCreate = await call(staffIndexHandler, {
      method: 'POST',
      headers: hdr,
      body: { venue_id: 1996, display_name: 'New Floor', role: 'floor', pin_code: '48291' },
    });
    expect(fiveDigitCreate.statusCode).toBe(400);
    expect(fiveDigitCreate.body.error.code).toBe('VALIDATION_ERROR');

    const okCreate = await call(staffIndexHandler, {
      method: 'POST',
      headers: hdr,
      body: { venue_id: 1996, display_name: 'New Floor', role: 'floor', pin_code: '8492' },
    });
    expect(okCreate.statusCode).toBe(201);
    expect(typeof okCreate.body.data.staff.pin_updated_at).toBe('string');

    // Weak PIN on PATCH reset -> 400 WEAK_PIN
    const weakPatch = await call(staffIdHandler, {
      method: 'PATCH',
      query: { id: DEALER.id },
      headers: hdr,
      body: { pin_code: '0000' },
    });
    expect(weakPatch.statusCode).toBe(400);
    expect(weakPatch.body.error.code).toBe('WEAK_PIN');

    // Strong PIN on PATCH reset -> 200 and stamps pin_updated_at
    const strongPatch = await call(staffIdHandler, {
      method: 'PATCH',
      query: { id: DEALER.id },
      headers: hdr,
      body: { pin_code: '9173' },
    });
    expect(strongPatch.statusCode).toBe(200);
    expect(typeof strongPatch.body.data.staff.pin_updated_at).toBe('string');
  });

  it('rotates Staff Badge QR for managers with audit log and refuses non-managers, cross-venue managers, and non-owners targeting owners', async () => {
    // Dealer -> 403
    const dealerTry = await call(staffIdHandler, {
      method: 'PATCH',
      query: { id: CASHIER.id },
      headers: await staffHeader(DEALER),
      body: { action: 'rotate_badge_qr' },
    });
    expect(dealerTry.statusCode).toBe(403);

    // Cross-venue manager -> 403
    const crossTry = await call(staffIdHandler, {
      method: 'PATCH',
      query: { id: CASHIER.id },
      headers: await staffHeader(OTHER_VENUE_MGR),
      body: { action: 'rotate_badge_qr' },
    });
    expect(crossTry.statusCode).toBe(403);

    // Manager targeting Owner -> 403
    const mgrOnOwner = await call(staffIdHandler, {
      method: 'PATCH',
      query: { id: OWNER.id },
      headers: await staffHeader(MANAGER),
      body: { action: 'rotate_badge_qr' },
    });
    expect(mgrOnOwner.statusCode).toBe(403);

    // Manager targeting Cashier -> 200 with fresh high-entropy STAFF-1996-... QR and security audit
    logActionMock.mockClear();
    const okRotate = await call(staffIdHandler, {
      method: 'PATCH',
      query: { id: CASHIER.id },
      headers: await staffHeader(MANAGER),
      body: { action: 'rotate_badge_qr' },
    });
    expect(okRotate.statusCode).toBe(200);
    expect(okRotate.body.success).toBe(true);
    const nextQr = okRotate.body.data.qr_code;
    expect(nextQr).toMatch(/^STAFF-1996-[0-9a-f]{24}$/);
    expect(nextQr).not.toBe(CASHIER.qr_code);
    expect(okRotate.body.data.staff.qr_code).toBe(nextQr);
    expect(typeof okRotate.body.data.rotated_at).toBe('string');
    expect(logActionMock).toHaveBeenCalledTimes(1);
    expect(logActionMock.mock.calls[0][0]).toEqual({
      action: 'staff_badge_qr_rotated',
      category: 'security',
    });
  });
});

describe('6. POST /api/staff/change-pin self-service PIN rotation', () => {
  beforeEach(() => {
    logActionMock.mockClear();
    const db = harness.reset({
      commander_staff: [OWNER, MANAGER, CASHIER, DEALER],
    });
    installPinLimiter(db);
    db.rpcHandlers.fn_staff_pin_taken = (a) => {
      const hit = (db.tables.commander_staff || []).find(
        (s) => String(s.venue_id) === String(a.p_venue_id) && s.pin === a.p_pin && String(s.id) !== String(a.p_exclude_id),
      );
      return { data: Boolean(hit), error: null };
    };
  });

  it('rejects unauthenticated, wrong current PIN, weak new PIN, same PIN, duplicate PIN, and locks out after brute-force attempts', async () => {
    const unauth = await call(changePinHandler, {
      method: 'POST',
      body: { current_pin: '5084', new_pin: '8294' },
    });
    expect(unauth.statusCode).toBe(401);

    const hdr = await staffHeader(CASHIER);

    // Non-4-digit current or new PIN -> 400
    const badLen = await call(changePinHandler, {
      method: 'POST',
      headers: hdr,
      body: { current_pin: '5084', new_pin: '82941' },
    });
    expect(badLen.statusCode).toBe(400);
    expect(badLen.body.error.code).toBe('VALIDATION_ERROR');

    // Weak new PIN -> 400 WEAK_PIN
    const weak = await call(changePinHandler, {
      method: 'POST',
      headers: hdr,
      body: { current_pin: '5084', new_pin: '1234' },
    });
    expect(weak.statusCode).toBe(400);
    expect(weak.body.error.code).toBe('WEAK_PIN');

    // Same PIN -> 400 SAME_PIN
    const same = await call(changePinHandler, {
      method: 'POST',
      headers: hdr,
      body: { current_pin: '5084', new_pin: '5084' },
    });
    expect(same.statusCode).toBe(400);
    expect(same.body.error.code).toBe('SAME_PIN');

    // Duplicate PIN used by MANAGER ('7391') -> 400 DUPLICATE_PIN
    const dup = await call(changePinHandler, {
      method: 'POST',
      headers: hdr,
      body: { current_pin: '5084', new_pin: '7391' },
    });
    expect(dup.statusCode).toBe(400);
    expect(dup.body.error.code).toBe('DUPLICATE_PIN');

    // Wrong current PIN -> 401 and burns lockout budget until 429
    for (let i = 0; i < 8; i += 1) {
      const wrong = await call(changePinHandler, {
        method: 'POST',
        headers: hdr,
        body: { current_pin: '9041', new_pin: '8294' },
      });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.body.error.code).toBe('INVALID_CURRENT_PIN');
    }
    // 9th wrong attempt triggers the 8-attempt known-caller lockout; 10th is blocked 429 before checking PIN
    const ninth = await call(changePinHandler, {
      method: 'POST',
      headers: hdr,
      body: { current_pin: '9041', new_pin: '8294' },
    });
    expect(ninth.statusCode).toBe(401);
    const blocked = await call(changePinHandler, {
      method: 'POST',
      headers: hdr,
      body: { current_pin: '5084', new_pin: '8294' },
    });
    expect(blocked.statusCode).toBe(429);
  });

  it('rotates PIN, stamps pin_updated_at, logs security audit without PINs, revokes old token, and returns a fresh live signed session', async () => {
    const oldSession = signStaffSession({
      id: CASHIER.id,
      venue_id: 1996,
      role: 'cashier',
      session_ts: Date.now() - 10_000,
    });
    const oldHeaders = { 'x-staff-session': JSON.stringify(oldSession) };

    const res = await call(changePinHandler, {
      method: 'POST',
      headers: oldHeaders,
      body: { current_pin: '5084', new_pin: '8294' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.updated).toBe(true);
    expect(typeof res.body.data.pin_updated_at).toBe('string');

    const freshSession = res.body.data.staff;
    expect(freshSession.id).toBe(CASHIER.id);
    expect(typeof freshSession.sig).toBe('string');
    expect(freshSession.session_ts).toBeGreaterThanOrEqual(new Date(res.body.data.pin_updated_at).getTime());

    // Audit log recorded cleanly with zero plaintext PIN leakage in persisted audit payload
    expect(logActionMock).toHaveBeenCalledTimes(1);
    expect(logActionMock.mock.calls[0][0]).toEqual({ action: 'staff_pin_self_changed', category: 'security' });
    const { req: _auditReq, ...persistedAuditPayload } = logActionMock.mock.calls[0][1];
    expect(JSON.stringify(persistedAuditPayload)).not.toContain('5084');
    expect(JSON.stringify(persistedAuditPayload)).not.toContain('8294');

    // Old pre-change session is immediately rejected by verifyStaffSession
    const oldVerify = await verifyStaffSession({ headers: oldHeaders });
    expect(oldVerify.error?.status).toBe(401);
    expect(oldVerify.error?.code).toBe('SESSION_EXPIRED');

    // Fresh returned session is immediately accepted by verifyStaffSession
    const freshVerify = await verifyStaffSession({
      headers: { 'x-staff-session': JSON.stringify(freshSession) },
    });
    expect(freshVerify.error).toBeUndefined();
    expect(freshVerify.staff.id).toBe(CASHIER.id);
  });

  it('preserves 15-min override TTL (never upgrading to 12h regular session) when an override session changes its own PIN', async () => {
    const preChangeNow = Date.now() - 10_000;
    const oldOverride = signStaffSession({
      id: MANAGER.id,
      venue_id: 1996,
      role: 'manager',
      ...overrideSessionFields(preChangeNow),
      receipt_auth: 'pin_override',
    });
    const oldHeaders = { 'x-staff-session': JSON.stringify(oldOverride) };

    const res = await call(changePinHandler, {
      method: 'POST',
      headers: oldHeaders,
      body: { current_pin: '7391', new_pin: '6428' },
    });
    expect(res.statusCode).toBe(200);
    const freshOverride = res.body.data.staff;
    expect(freshOverride.override).toBe(true);
    expect(freshOverride.receipt_auth).toBe('pin_override');
    // Must stay backdated to 15-min override TTL (not full 12h session_ts === now)
    expect(freshOverride.session_ts).toBeLessThan(Date.now() - 10 * 60 * 60 * 1000);

    // Pre-change override is immediately revoked
    const oldVerify = await verifyStaffSession({ headers: oldHeaders });
    expect(oldVerify.error?.status).toBe(401);
    expect(oldVerify.error?.code).toBe('SESSION_EXPIRED');

    // Fresh override is immediately accepted and preserves receiptAuthorization
    const freshVerify = await verifyStaffSession({
      headers: { 'x-staff-session': JSON.stringify(freshOverride) },
    });
    expect(freshVerify.error).toBeUndefined();
    expect(freshVerify.staff.id).toBe(MANAGER.id);
    expect(freshVerify.receiptAuthorization).toBe('pin_override');
  });
});

describe('7. UI strict 4-digit enforcement, StaffPinModal consolidation, Manager Lockout Alert & SQL migration', () => {
  it('StaffPinModal enforces strictly 4 dots, Enter 4-Digit PIN, Confirm PIN disabled until 4 digits, and preserves digits on 429 & 5xx', () => {
    const html = renderToStaticMarkup(React.createElement(StaffPinModal, {
      open: true,
      venueId: 1996,
    }));
    expect(html).toContain('Enter 4-Digit PIN');
    expect(html).toContain('Confirm PIN');
    expect(html).toContain('0 Of 4 Digits Entered');
    expect(html).not.toContain('4 To 6');

    const src = readRepo('src/components/commander/shared/StaffPinModal.jsx');
    expect(src).toContain('const dots = [0, 1, 2, 3];');
    expect(src).toContain('clean.length !== STAFF_PIN_LENGTH');
    expect(src).toContain('if (res.status === 429)');
    const block429 = src.slice(src.indexOf('if (res.status === 429)'), src.indexOf('if (!res.ok)'));
    expect(block429).toContain('setRetryableError(true)');
    expect(block429).not.toContain("setDigits('')");
  });

  it('PinLockoutBanner highlights Tier 2/3 lockouts with Manager Lockout Alert badge and shift toast', () => {
    expect(isEscalatedPinLockout({ endpoint: 'staff/verify-pin:fail:hour', remaining_seconds: 60 })).toBe(true);
    expect(isEscalatedPinLockout({ endpoint: 'staff/verify-pin:fail:day', remaining_seconds: 60 })).toBe(true);
    expect(isEscalatedPinLockout({ endpoint: 'staff/verify-pin:known-fail:day', remaining_seconds: 60 })).toBe(true);
    expect(isEscalatedPinLockout({ endpoint: 'staff/verify-pin:fail', remaining_seconds: 900 })).toBe(true);
    expect(isEscalatedPinLockout({ endpoint: 'staff/verify-pin', remaining_seconds: 45 })).toBe(false);

    const src = readRepo('src/components/commander/staff/PinLockoutBanner.jsx');
    expect(src).toContain('Manager Lockout Alert');
    expect(src).toContain('pin-lockout-shift-toast');
    expect(src).toContain('animate-ping');
  });

  it('staff.js wires Change My PIN + Rotate Badge QR with registered SatinDialogs and strict 4-digit weak-PIN checks', () => {
    const src = readRepo('pages/commander/staff.js');
    expect(src).toContain('Change My PIN');
    expect(src).toContain('Rotate Badge QR');
    expect(src).toContain('/api/commander/staff/change-pin');
    expect(src).toContain("action: 'rotate_badge_qr'");
    expect(src).toContain('id="staff-change-own-pin"');
    expect(src).toContain('id="staff-rotate-badge-qr"');
    expect(src).toContain('validateNewStaffPin');
    expect(src).toContain('readStaffOverride');
    expect(src).toContain("saveStaffOverride(freshStaff, '/commander/staff')");
    expect(SATIN_DIALOG_IDS['staff-change-own-pin']).toBe('pages/commander/staff.js');
    expect(SATIN_DIALOG_IDS['staff-rotate-badge-qr']).toBe('pages/commander/staff.js');
    expect(SATIN_DIALOG_IDS['time-billing-pin-authorize']).toBeUndefined();
  });

  it('all 7 PIN UI surfaces enforce strictly 4-digit PINs ONLY and time-billing.js consolidates onto StaffPinModal', () => {
    const tb = readRepo('pages/commander/time-billing.js');
    expect(tb).toContain('<StaffPinModal');
    expect(tb).toContain('requiredRoles={CASHIER_ROLES}');
    expect(tb).toContain('purpose="override"');
    expect(tb).toContain('!hasRole(staffObj, MANAGER_ROLES) || hasRole(terminalStaff, MANAGER_ROLES)');
    expect(tb).not.toContain('id="time-billing-pin-authorize"');

    const dealer = readRepo('pages/commander/dealer/[tableNumber].js');
    expect(dealer).toContain('if (cleanPin.length !== 4)');
    expect(dealer).toContain('[0, 1, 2, 3].map');
    expect(dealer).not.toContain('4-6 Digit');
    expect(dealer).not.toContain('unlockPin.length < 6');

    const player = readRepo('pages/commander/player/[tableNumber].js');
    expect(player).toContain('if (cleanPin.length !== STAFF_PIN_ENTRY_MAX)');
    expect(player).toContain('[0, 1, 2, 3].map');
    expect(player).not.toContain('4 To 6');

    const tablet = readRepo('pages/commander/tablet/[tableNumber].js');
    expect(tablet).toContain('if (cleanPin.length !== STAFF_PIN_ENTRY_MAX)');
    expect(tablet).not.toContain('4 To 6');

    const tabletModal = readRepo('src/components/commander/tablets/TabletActionModals.jsx');
    expect(tabletModal).toContain('[0, 1, 2, 3].map');
    expect(tabletModal).toContain('pinValue.length !== STAFF_PIN_ENTRY_MAX');

    const tablesDisplay = readRepo('pages/commander/displays/tables.js');
    expect(tablesDisplay).toContain('if (cleanPin.length !== STAFF_PIN_ENTRY_MAX)');
    expect(tablesDisplay).toContain('pinValue.length !== STAFF_PIN_ENTRY_MAX');
    expect(tablesDisplay).not.toContain('4 To 6');

    const cage = readCashierWindow('compliance');
    expect(cage).toContain('if (cleanPin.length !== STAFF_PIN_ENTRY_MAX)');
    expect(cage).toContain('Manager PIN (4 Digits)');
    expect(cage).not.toContain('4 To 6');
  });

  it('Phase 4 migration defines pin_updated_at, threshold column, 4 indexes, and bounded service_role-only pruner RPC', () => {
    const sql = readRepo('supabase/migrations/20261213200000_commander_phase4_pin_cardtime_hardening.sql');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS pin_updated_at timestamptz');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS manual_time_manager_threshold_minutes integer NOT NULL DEFAULT 240');
    expect(sql).toContain('idx_commander_card_time_receipts_venue_kind_created');
    expect(sql).toContain('idx_commander_card_time_receipts_venue_created');
    expect(sql).toContain('idx_commander_rate_limits_active_blocks');
    expect(sql).toContain('idx_commander_table_sessions_venue_member_live');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.commander_prune_expired_rate_limits');
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain('SET search_path = pg_catalog, public');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.commander_prune_expired_rate_limits(integer, integer) FROM PUBLIC, anon, authenticated');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.commander_prune_expired_rate_limits(integer, integer) TO service_role');
  });
});
