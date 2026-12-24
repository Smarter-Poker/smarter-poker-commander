/**
 * Expired-ID hard stop for Title 31 cash (2026-12-22).
 *
 * The rule (src/lib/commander/expiredIdStop.js) and the cashier POST route:
 * expired + Title 31 counting = refused before any write; not expired, not
 * counting and walk-ups pass; a manager override with a reason passes once
 * and is audited; saving an updated ID clears the stop for the next attempt.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';

const state = vi.hoisted(() => ({ sb: null, staff: null, audit: [], auditResult: 'audit-1', override: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => state.staff,
  guardCageSecondFactor: async () => true,
  // The PIN override session the cashier sends (X-Staff-Override).
  verifyStaffSession: async () => (state.override ? { staff: state.override } : null),
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: async (action, params) => { state.audit.push({ action, params }); return state.auditResult; },
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const EXPIRED = '11111111-1111-4111-8111-111111111111';
const CURRENT = '22222222-2222-4222-8222-222222222222';
const NO_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ROOM = '44444444-4444-4444-8444-444444444444';
const CASHIER = { id: 's-cash', venue_id: 10, role: 'cashier', display_name: 'Cage' };
const MANAGER = { id: 's-mgr', venue_id: 10, role: 'manager', display_name: 'Mona Manager', sig: 'x' };

function seed() {
  const sb = createMaxRowsSupabase({
    commander_members: [
      { id: EXPIRED, venue_id: 10, first_name: 'Ed', last_name: 'Expired', id_expiry: '2020-01-31' },
      { id: CURRENT, venue_id: 10, first_name: 'Cara', last_name: 'Current', id_expiry: '2099-12-31' },
      { id: NO_ID, venue_id: 10, first_name: 'Nia', last_name: 'None', id_expiry: null },
      { id: OTHER_ROOM, venue_id: 77, first_name: 'Far', last_name: 'Away', id_expiry: '2020-01-31' },
    ],
    commander_cash_transactions: [],
  });
  sb.rpc = async (name, args) => {
    if (name === 'commander_member_cash_tag') {
      const hit = sb.tables.commander_members.find((m) => String(m.venue_id) === String(args.p_venue_id)
        && String(m.id) === String(args.p_member_id || '').trim().toLowerCase());
      return { data: hit ? `[MEMBER:${hit.id}]` : '', error: null };
    }
    return { data: [], error: null };
  };
  return sb;
}

function makeRes() {
  return {
    statusCode: 200, body: null, headers: {}, headersSent: false,
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
  };
}

beforeEach(() => {
  vi.resetModules();
  state.sb = seed();
  state.staff = CASHIER;
  state.audit = [];
  state.auditResult = 'audit-1';
  state.override = null;
});

describe('the rule, pure', () => {
  it('counts the Title 31 cash types in cash only', async () => {
    const { countsTowardTitle31 } = await import('../../src/lib/commander/expiredIdStop');
    for (const type of ['buy_in', 'add_on', 'time_purchase', 'membership', 'cash_out', 'payout']) {
      expect(countsTowardTitle31({ type, paymentMethods: 'cash' })).toBe(true);
    }
    expect(countsTowardTitle31({ type: 'buy_in', paymentMethods: 'card' })).toBe(false);
    expect(countsTowardTitle31({ type: 'buy_in', paymentMethods: ['card', 'cash'] })).toBe(true);
    expect(countsTowardTitle31({ type: 'chip_fill', paymentMethods: 'cash' })).toBe(false);
    expect(countsTowardTitle31({ type: 'add_on', paymentMethods: 'cash', notes: '[TABLE CREDIT] Table #4' })).toBe(false);
    expect(countsTowardTitle31({ type: 'void', paymentMethods: 'cash' })).toBe(false);
  });

  it('decides refuse / allow / override', async () => {
    const { decideExpiredIdStop } = await import('../../src/lib/commander/expiredIdStop');
    const base = { counts: true, memberId: EXPIRED, idExpired: true, approvingStaff: CASHIER };
    expect(decideExpiredIdStop(base)).toMatchObject({ action: 'refuse', status: 409, code: 'ID_EXPIRED_UPDATE_REQUIRED' });
    expect(decideExpiredIdStop({ ...base, idExpired: false })).toEqual({ action: 'allow' });
    expect(decideExpiredIdStop({ ...base, counts: false })).toEqual({ action: 'allow' });
    expect(decideExpiredIdStop({ ...base, memberId: null })).toEqual({ action: 'allow' });
    expect(decideExpiredIdStop({ ...base, override: { supplied: true, reason: '', valid: false } }))
      .toMatchObject({ action: 'refuse', status: 400, code: 'ID_EXPIRED_OVERRIDE_REASON_REQUIRED' });
    expect(decideExpiredIdStop({ ...base, override: { supplied: true, reason: 'Renewal shown', valid: true } }))
      .toMatchObject({ action: 'refuse', status: 403, code: 'MANAGER_APPROVAL_REQUIRED' });
    expect(decideExpiredIdStop({ ...base, approvingStaff: true, override: { supplied: true, reason: 'abc', valid: true } }))
      .toMatchObject({ action: 'refuse', status: 403 });
    expect(decideExpiredIdStop({ ...base, approvingStaff: MANAGER, override: { supplied: true, reason: 'abc', valid: true } }))
      .toMatchObject({ action: 'override', reason: 'abc', manager: MANAGER });
  });

  it('reads the reason: at least 3 characters after trimming', async () => {
    const { readIdExpiredOverrideReason } = await import('../../src/lib/commander/expiredIdStop');
    expect(readIdExpiredOverrideReason({})).toEqual({ supplied: false, reason: '', valid: false });
    expect(readIdExpiredOverrideReason({ id_expired_override_reason: '  ab ' })).toMatchObject({ supplied: true, valid: false });
    expect(readIdExpiredOverrideReason({ id_expired_override_reason: 42 })).toMatchObject({ supplied: true, valid: false });
    expect(readIdExpiredOverrideReason({ id_expired_override_reason: ' New  licence shown ' }))
      .toEqual({ supplied: true, reason: 'New licence shown', valid: true });
  });

  it('marks the note last, keeps the member tag and a classifying prefix, and respects the cap', async () => {
    const { withIdExpiredOverrideMarker, ID_EXPIRED_OVERRIDE_MARKER } = await import('../../src/lib/commander/expiredIdStop');
    expect(withIdExpiredOverrideMarker(null)).toBe(ID_EXPIRED_OVERRIDE_MARKER);
    expect(withIdExpiredOverrideMarker(`[MEMBER:${EXPIRED}] Table 4`))
      .toBe(`[MEMBER:${EXPIRED}] Table 4 ${ID_EXPIRED_OVERRIDE_MARKER}`);
    expect(withIdExpiredOverrideMarker(`[PROMO PAYOUT] High Hand [MEMBER:${EXPIRED}]`))
      .toBe(`[PROMO PAYOUT] High Hand ${ID_EXPIRED_OVERRIDE_MARKER} [MEMBER:${EXPIRED}]`);
    const long = withIdExpiredOverrideMarker(`[MEMBER:${EXPIRED}] ${'x'.repeat(600)}`, 500);
    expect(long.length).toBeLessThanOrEqual(500);
    expect(long).toContain(ID_EXPIRED_OVERRIDE_MARKER);
    expect(long).toContain(`[MEMBER:${EXPIRED}]`);
    // Idempotent: marking twice leaves one marker.
    expect(withIdExpiredOverrideMarker(withIdExpiredOverrideMarker('Note')).split(ID_EXPIRED_OVERRIDE_MARKER)).toHaveLength(2);
  });
});

describe('checkExpiredIdStop reads the member and the venue day on the server', () => {
  const check = async (over) => {
    const { checkExpiredIdStop } = await import('../../src/lib/commander/expiredIdStop');
    return checkExpiredIdStop(state.sb, { venueId: 10, type: 'buy_in', paymentMethods: ['cash'], approvingStaff: CASHIER, recordedKey: null, ...over });
  };

  it('expired + counting = refuse; current, no expiry on file, walk-up, other room, non-cash = allow', async () => {
    expect(await check({ memberId: EXPIRED })).toMatchObject({ ok: false, status: 409, code: 'ID_EXPIRED_UPDATE_REQUIRED' });
    expect(await check({ memberId: EXPIRED.toUpperCase() })).toMatchObject({ ok: false, status: 409 });
    expect(await check({ memberId: CURRENT })).toEqual({ ok: true, override: null });
    expect(await check({ memberId: NO_ID })).toEqual({ ok: true, override: null });
    expect(await check({ memberId: null })).toEqual({ ok: true, override: null });
    expect(await check({ memberId: OTHER_ROOM })).toEqual({ ok: true, override: null });
    expect(await check({ memberId: EXPIRED, paymentMethods: ['card'] })).toEqual({ ok: true, override: null });
    expect(await check({ memberId: EXPIRED, type: 'chip_fill' })).toEqual({ ok: true, override: null });
  });

  it('a client flag is never consulted: the body cannot say the ID is current', async () => {
    expect(await check({ memberId: EXPIRED, body: { id_expired: false, id_expiry: '2099-01-01' } }))
      .toMatchObject({ ok: false, status: 409 });
  });

  it('expires on the venue calendar day: the day of expiry still passes, the next day refuses', async () => {
    state.sb.tables.commander_members[0].id_expiry = '2026-12-22';
    // 2026-12-22 23:30 in Chicago is 2026-12-23 05:30 UTC.
    expect(await check({ memberId: EXPIRED, now: new Date('2026-12-23T05:30:00Z') })).toEqual({ ok: true, override: null });
    expect(await check({ memberId: EXPIRED, now: new Date('2026-12-23T06:30:00Z') })).toMatchObject({ ok: false, status: 409 });
  });

  it('a member record that cannot be read is a 503, never a pass', async () => {
    const broken = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'timeout' } }) }) }) }) };
    const { checkExpiredIdStop } = await import('../../src/lib/commander/expiredIdStop');
    expect(await checkExpiredIdStop(broken, { venueId: 10, memberId: EXPIRED, type: 'buy_in', paymentMethods: ['cash'], recordedKey: null }))
      .toMatchObject({ ok: false, status: 503, code: 'ID_EXPIRY_CHECK_UNAVAILABLE' });
  });

  it('a manager with a reason is allowed once; the override names member and manager', async () => {
    const res = await check({ memberId: EXPIRED, approvingStaff: MANAGER, body: { id_expired_override_reason: 'Renewal receipt seen' } });
    expect(res).toEqual({ ok: true, override: { reason: 'Renewal receipt seen', manager: MANAGER, memberId: EXPIRED } });
  });

  it('records the override in the audit log and reports a failed audit write', async () => {
    const { recordExpiredIdOverride } = await import('../../src/lib/commander/expiredIdStop');
    const override = { reason: 'Renewal receipt seen', manager: MANAGER, memberId: EXPIRED };
    expect(await recordExpiredIdOverride(override, { venueId: 10, amount: 2500, type: 'buy_in', operationKey: 'k1', route: 'cashier' })).toBe(true);
    expect(state.audit.at(-1)).toMatchObject({
      action: { action: 'id_expired_override', category: 'cashier' },
      params: {
        venueId: 10, staffId: 's-mgr', targetId: EXPIRED, targetType: 'commander_members',
        metadata: { member_id: EXPIRED, amount: 2500, type: 'buy_in', reason: 'Renewal receipt seen', manager_id: 's-mgr', manager_role: 'manager' },
      },
    });
    state.auditResult = null;
    expect(await recordExpiredIdOverride(override, { venueId: 10, amount: 1, type: 'buy_in' })).toBe(false);
  });
});

describe('cashier POST: refused before any write, override once, cleared by an updated ID', () => {
  const post = async (body, headers = {}) => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    const res = makeRes();
    await handler({
      method: 'POST',
      headers: { 'x-idempotency-key': `key-${Math.random().toString(36).slice(2)}-abcdefgh`, ...headers },
      query: {},
      body: { venue_id: 10, player_name: 'Ed Expired', type: 'buy_in', amount: 2500, payment_method: 'cash', ...body },
    }, res);
    return res;
  };
  const rows = () => state.sb.tables.commander_cash_transactions;

  it('an expired member cash buy-in and cash-out are 409 and write no row', async () => {
    const buyIn = await post({ member_id: EXPIRED });
    expect(buyIn.statusCode).toBe(409);
    expect(buyIn.body).toMatchObject({ success: false, code: 'ID_EXPIRED_UPDATE_REQUIRED' });
    expect(buyIn.body.error).toMatch(/Expired/);
    const cashOut = await post({ member_id: EXPIRED, type: 'cash_out', amount: 300 });
    expect(cashOut.statusCode).toBe(409);
    expect(rows()).toHaveLength(0);
  });

  it('everything else stays a warning: chips buy-in, current member, walk-up', async () => {
    expect((await post({ member_id: EXPIRED, payment_method: 'chips' })).statusCode).toBe(201);
    expect((await post({ member_id: CURRENT, player_name: 'Cara Current' })).statusCode).toBe(201);
    expect((await post({ player_name: 'Walk Up Wally' })).statusCode).toBe(201);
    expect(rows()).toHaveLength(3);
  });

  it('a membership sale and a prepaid card sale for the expired member are refused before the settlement function', async () => {
    const rpcCalls = [];
    const baseRpc = state.sb.rpc;
    state.sb.rpc = async (name, args) => { rpcCalls.push(name); return baseRpc(name, args); };
    const op = '55555555-5555-4555-8555-555555555555';
    const { default: membership } = await import('../../pages/api/cashier/membership.js');
    const res = makeRes();
    await membership({
      method: 'POST', headers: { 'x-idempotency-key': `membership_${op}` }, query: {},
      body: { venue_id: 10, player_name: 'Ed Expired', type: 'membership', amount: 50, payment_method: 'cash',
        member_id: EXPIRED, plan_id: '66666666-6666-4666-8666-666666666666', operation_id: op },
    }, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(rpcCalls).not.toContain('commander_purchase_membership');
    expect(rows()).toHaveLength(0);
  });

  it('a cashier cannot override; a reason too short is refused; neither writes', async () => {
    const byCashier = await post({ member_id: EXPIRED, id_expired_override_reason: 'Renewal receipt seen' });
    expect(byCashier.statusCode).toBe(403);
    expect(byCashier.body.code).toBe('MANAGER_APPROVAL_REQUIRED');
    state.override = MANAGER;
    const shortReason = await post({ member_id: EXPIRED, id_expired_override_reason: 'ok' }, { 'x-staff-override': JSON.stringify(MANAGER) });
    expect(shortReason.statusCode).toBe(400);
    expect(shortReason.body.code).toBe('ID_EXPIRED_OVERRIDE_REASON_REQUIRED');
    expect(rows()).toHaveLength(0);
    expect(state.audit.filter((a) => a.action.action === 'id_expired_override')).toHaveLength(0);
  });

  it('a manager PIN override with a reason records once, is audited, and marks the row', async () => {
    state.override = MANAGER;
    const res = await post({ member_id: EXPIRED, id_expired_override_reason: 'Renewal receipt seen' }, { 'x-staff-override': JSON.stringify(MANAGER) });
    expect(res.statusCode).toBe(201);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].notes).toBe(`[MEMBER:${EXPIRED}] [ID EXPIRED OVERRIDE]`);
    const audit = state.audit.find((a) => a.action.action === 'id_expired_override');
    expect(audit.params.metadata).toMatchObject({ member_id: EXPIRED, amount: 2500, type: 'buy_in', reason: 'Renewal receipt seen', manager_id: 's-mgr' });
    // One transaction only: the next one without the override is refused again.
    state.override = null;
    expect((await post({ member_id: EXPIRED })).statusCode).toBe(409);
    expect(rows()).toHaveLength(1);
  });

  it('the override answer is lost and the retry comes without it: the retry is the replay, never a refusal or a second row', async () => {
    // The 2026-12-22 double post: refusing a recorded operation made the
    // cashier override again under a new key.
    state.override = MANAGER;
    const key = 'cashier_lost-override-answer-abcdefgh';
    const first = await post({ member_id: EXPIRED, id_expired_override_reason: 'Renewal receipt seen' }, { 'x-staff-override': JSON.stringify(MANAGER), 'x-idempotency-key': key });
    expect(first.statusCode).toBe(201);
    state.override = null;
    const retry = await post({ member_id: EXPIRED }, { 'x-idempotency-key': key });
    expect(retry.statusCode).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(rows()).toHaveLength(1);
    // A new operation for the same member is still stopped.
    expect((await post({ member_id: EXPIRED })).statusCode).toBe(409);
    expect(rows()).toHaveLength(1);
  });

  it('a recorded-key lookup that fails refuses with 503, never a pass and never a plain stop', async () => {
    const { checkExpiredIdStop } = await import('../../src/lib/commander/expiredIdStop');
    const failing = {
      from(table) {
        if (table === 'commander_members') return state.sb.from(table);
        const q = { select: () => q, eq: () => q, limit: async () => ({ data: null, error: new Error('down') }) };
        return q;
      },
    };
    const r = await checkExpiredIdStop(failing, {
      venueId: 10, memberId: EXPIRED, type: 'buy_in', paymentMethods: ['cash'], body: {}, approvingStaff: CASHIER,
      recordedKey: 'cashier_x', now: new Date('2026-12-22T18:00:00Z'),
    });
    expect(r).toMatchObject({ ok: false, status: 503, code: 'ID_EXPIRY_CHECK_UNAVAILABLE' });
  });

  it('every caller names the ledger key it writes (recordedKey), or the stop throws', async () => {
    const { checkExpiredIdStop } = await import('../../src/lib/commander/expiredIdStop');
    await expect(checkExpiredIdStop(state.sb, { venueId: 10, memberId: EXPIRED, type: 'buy_in', paymentMethods: ['cash'] })).rejects.toThrow(/recordedKey is required/);
  });

  it('an override the audit log cannot record is refused and writes nothing', async () => {
    state.override = MANAGER;
    state.auditResult = null;
    const res = await post({ member_id: EXPIRED, id_expired_override_reason: 'Renewal receipt seen' }, { 'x-staff-override': JSON.stringify(MANAGER) });
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('ID_EXPIRED_OVERRIDE_NOT_RECORDED');
    expect(rows()).toHaveLength(0);
  });

  it('saving an updated ID clears the stop: the very next attempt is recorded', async () => {
    expect((await post({ member_id: EXPIRED })).statusCode).toBe(409);
    // What PUT /api/members/[id] writes when the Scan Or Enter ID window saves.
    state.sb.tables.commander_members.find((m) => m.id === EXPIRED).id_expiry = '2031-06-30';
    const res = await post({ member_id: EXPIRED });
    expect(res.statusCode).toBe(201);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].notes).toBe(`[MEMBER:${EXPIRED}]`);
  });
});
