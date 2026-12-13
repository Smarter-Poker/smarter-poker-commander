/**
 * Regression suite (2026-12-13):
 * 1. POST /api/staff/verify-pin works against strict PromiseLike Supabase builders
 *    (no .catch() / .finally()) and degrades gracefully when commander_venue_settings fails.
 * 2. PUT /api/members/[id] treats card_reason as optional for manual Add Time and
 *    manager Reversal while preserving defaults, audit receipts, idempotency, and role guards.
 * 3. pages/commander/members/[id].js allows Add Time and Reversal without entering a reason
 *    and aligns PIN override role gating with server CASHIER_VIEW_ROLES.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
  logAudit: vi.fn(async () => null),
  AuditActions: { AUTH_PIN_VERIFY: 'auth_pin_verify' },
}));

const { default: verifyPinHandler } = await import('../../pages/api/staff/verify-pin.js');
const { default: memberHandler } = await import('../../pages/api/members/[id].js');

const ROOT = join(__dirname, '..', '..');
const OWNER = staffRow('3e4aad30-66a3-485e-a8b0-674e825084df', 1996, 'owner', { display_name: 'DAN BEKAVAC', pin: '4821' });
const CASHIER = staffRow('a8fca6c0-aaa2-478c-a739-5e56af5d013f', 1996, 'cashier', { display_name: 'Pat Cashier', pin: '2222' });
const ADMIN = staffRow('9b3120fa-a8ff-4c77-9976-3ea93d8b24f2', 1996, 'admin', { display_name: 'Admin User', pin: '3333' });
const MEMBER_ID = '91fcef16-fb23-4b12-a771-4f1e9b769e03';
const OP_1 = '11111111-1111-4111-8111-111111111111';
const OP_2 = '22222222-2222-4222-8222-222222222222';
const OP_3 = '33333333-3333-4333-8333-333333333333';
const RECEIPT_ID = '42525916-e87a-4bd1-a437-844c1fcf4b28';

describe('POST /api/staff/verify-pin with strict PromiseLike Supabase builders', () => {
  beforeEach(() => {
    const db = harness.reset({
      commander_staff: [OWNER, CASHIER],
      poker_venues: [{ id: 1996, name: 'Club JAQK', commander_tier: 'club' }],
      commander_subscriptions: [{ venue_id: 1996, tier: 'club', status: 'active', created_at: '2026-12-01T00:00:00Z' }],
      commander_venue_settings: [{ venue_id: 1996, security_gate_enabled: false }],
    });
    installPinLimiter(db);
  });

  it('returns 200 with signed staff session and security_gate_enabled when maybeSingle() has no .catch()', async () => {
    const probe = harness.client()
      .from('commander_venue_settings')
      .select('security_gate_enabled')
      .eq('venue_id', 1996)
      .maybeSingle();
    expect(probe.catch).toBeUndefined();

    const res = await call(verifyPinHandler, {
      method: 'POST',
      body: { venue_id: 1996, pin_code: '4821' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.valid).toBe(true);
    expect(res.body.data.staff.id).toBe(OWNER.id);
    expect(typeof res.body.data.staff.sig).toBe('string');
    expect(res.body.data.security_gate_enabled).toBe(false);
  });

  it('still returns 200 without crashing when commander_venue_settings query rejects', async () => {
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      if (table !== 'commander_venue_settings') return baseFrom(table);
      const b = baseFrom(table);
      b.maybeSingle = () => ({
        then(_ok, bad) {
          return Promise.reject(new Error('network timeout')).then(_ok, bad);
        },
      });
      return b;
    };

    const res = await call(verifyPinHandler, {
      method: 'POST',
      body: { venue_id: 1996, pin_code: '4821' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.valid).toBe(true);
    expect(res.body.data.security_gate_enabled).toBeUndefined();
  });
});

describe('PUT /api/members/[id] optional card_reason for manual Add Time and Reversal', () => {
  let rpcArgs;

  beforeEach(() => {
    rpcArgs = [];
    harness.reset({
      commander_staff: [OWNER, CASHIER, ADMIN],
      commander_members: [{
        id: MEMBER_ID,
        venue_id: 1996,
        member_number: 'STAFF-MM7LKZLF',
        first_name: 'DAN',
        last_name: 'BEKAVAC',
        time_balance_minutes: 17071,
        membership_status: 'active',
        notes: null,
      }],
    });
    harness.db.rpcHandlers.commander_adjust_card_minutes = (args) => {
      rpcArgs.push(args);
      const row = harness.db.tables.commander_members.find((m) => m.id === args.p_member && m.venue_id === args.p_venue);
      const before = row.time_balance_minutes;
      const next = args.p_kind === 'reversal' ? before - 180 : before + args.p_delta;
      row.time_balance_minutes = next;
      return {
        data: {
          member: { ...row },
          receipt: {
            id: RECEIPT_ID,
            before_minutes: before,
            after_minutes: next,
            reason: args.p_reason,
            kind: args.p_kind,
            actor_id: args.p_actor,
            actor_name: args.p_actor_name,
          },
          replayed: false,
        },
        error: null,
      };
    };
  });

  const put = async (staff, body) => call(memberHandler, {
    method: 'PUT',
    query: { id: MEMBER_ID },
    headers: await staffHeader(staff),
    body,
  });

  it('allows manual Add Time with omitted, empty, or whitespace card_reason using a clean default', async () => {
    const resOmitted = await put(OWNER, {
      time_balance_delta: 180,
      card_action: 'manual',
      card_operation_id: OP_1,
    });
    expect(resOmitted.statusCode).toBe(200);
    expect(resOmitted.body.success).toBe(true);
    expect(resOmitted.body.data.member.time_balance_minutes).toBe(17251);
    expect(rpcArgs[0].p_kind).toBe('manual');
    expect(rpcArgs[0].p_reason).toBe('Manual time addition');

    const resEmpty = await put(CASHIER, {
      time_balance_delta: 30,
      card_action: 'manual',
      card_reason: '   ',
      card_operation_id: OP_2,
    });
    expect(resEmpty.statusCode).toBe(200);
    expect(rpcArgs[1].p_reason).toBe('Manual time addition');

    const resCustom = await put(ADMIN, {
      time_balance_delta: 60,
      card_action: 'manual',
      card_reason: '  VIP Promo Bonus  ',
      card_operation_id: OP_3,
    });
    expect(resCustom.statusCode).toBe(200);
    expect(rpcArgs[2].p_reason).toBe('VIP Promo Bonus');
  });

  it('allows manager Reversal with optional card_reason while keeping role and validation guards intact', async () => {
    const denied = await put(CASHIER, {
      reverse_receipt_id: RECEIPT_ID,
      card_operation_id: OP_1,
    });
    expect(denied.statusCode).toBe(403);

    const okDefault = await put(OWNER, {
      reverse_receipt_id: RECEIPT_ID,
      card_operation_id: OP_1,
    });
    expect(okDefault.statusCode).toBe(200);
    expect(rpcArgs[0].p_kind).toBe('reversal');
    expect(rpcArgs[0].p_reason).toBe('Card adjustment reversal');

    const okCustom = await put(OWNER, {
      reverse_receipt_id: RECEIPT_ID,
      card_reason: 'Wrong member selected',
      card_operation_id: OP_2,
    });
    expect(okCustom.statusCode).toBe(200);
    expect(rpcArgs[1].p_reason).toBe('Wrong member selected');
  });

  it('still rejects missing operation_id, non-positive manual delta, non-string reason, oversized reason, and mixed profile updates', async () => {
    expect((await put(OWNER, { time_balance_delta: 60, card_action: 'manual' })).statusCode).toBe(400);
    expect((await put(OWNER, { time_balance_delta: 0, card_action: 'manual', card_operation_id: OP_1 })).statusCode).toBe(400);
    expect((await put(OWNER, { time_balance_delta: -30, card_action: 'manual', card_operation_id: OP_1 })).statusCode).toBe(400);
    expect((await put(OWNER, { time_balance_delta: 60, card_action: 'manual', card_operation_id: OP_1, card_reason: { bad: true } })).statusCode).toBe(400);
    expect((await put(OWNER, { time_balance_delta: 60, card_action: 'manual', card_operation_id: OP_1, card_reason: 'x'.repeat(241) })).statusCode).toBe(400);
    expect((await put(OWNER, { time_balance_delta: 60, card_action: 'manual', card_operation_id: OP_1, notes: 'mixed' })).statusCode).toBe(400);
    expect(rpcArgs).toHaveLength(0);
  });
});

describe('pages/commander/members/[id].js UI contract for optional reason and PIN role parity', () => {
  it('treats Add Time and Reversal reason as optional and gates PIN roles with CASHIER_VIEW_ROLES', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/members/[id].js'), 'utf8');
    expect(src).not.toContain('Enter A Reason For The Card Adjustment');
    expect(src).toContain('Reason (Optional)');
    expect(src).toContain('Reason For Reversal (Optional)');
    expect(src).toContain('<StaffPinModal');
    expect(src).toContain('getCachedVerifiedStaffPin(venueId, roles)');
    expect(src).toContain('requiredRoles={pinModal?.requiredRoles || CASHIER_VIEW_ROLES}');
    expect(src).not.toMatch(/disabled=\{!cardReason\.trim\(\)/);
  });
});
