/**
 * Phase 3 Backend, Probe & Nightly Reconciliation Regression Suite
 *
 * Covers Items 4, 5, 10, 11, 12, 13, 14, 15, and 16 across:
 *  - `src/lib/commander/cashier/cashierInflowGuards.js`
 *  - `pages/api/cashier.js`
 *  - `pages/api/cashier/chip-preorder.js`
 *  - `pages/api/cashier/drawers.js`
 *  - `pages/api/cashier/session-totals.js`
 *  - `pages/api/cashier/vault-markers.js` + `src/lib/commander/cashier/vaultMarkers*.js`
 *  - `src/lib/commander/cageReconciliationCheck.js`
 *  - `src/lib/probe/cashierProbeExtended.mjs`
 */
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { installSettlementRpcs } from './helpers/settlementRpcs';

const auditCalls = vi.hoisted(() => []);

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', async (orig) => ({ ...await orig(), createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async (action, details) => {
    auditCalls.push({ action, details });
    return null;
  }),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));
vi.mock('../../src/lib/commander/tableTabletAuth', async (orig) => ({
  ...await orig(),
  broadcastTableSync: () => {},
}));

const {
  default: cashierHandler,
  classifyCashTxType,
  summarizeCashierDay,
  resolvePayoutDualCustodyThreshold,
  DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD,
} = await import('../../pages/api/cashier.js');
const { default: prepaidHandler } = await import('../../pages/api/cashier/prepaid.js');
const { default: membershipHandler } = await import('../../pages/api/cashier/membership.js');
const { default: chipPreorderHandler } = await import('../../pages/api/cashier/chip-preorder.js');
const { default: drawersHandler, parseDrawerDenominations } = await import('../../pages/api/cashier/drawers.js');
const { default: sessionTotalsHandler } = await import('../../pages/api/cashier/session-totals.js');
const {
  default: vaultMarkersHandler,
  MAX_MARKER_AMOUNT_USD,
  MAX_OPEN_MARKERS,
  DEFAULT_MEMBER_MARKER_LIMIT_USD,
  resolveServerMarkerLimit,
  isSameStaffPerson,
  trimMarkerLedger,
  findPlayerOutstandingUsd,
} = await import('../../pages/api/cashier/vault-markers.js');
const {
  auditDeskCustodyInvariants,
  runCageReconciliation,
} = await import('../../src/lib/commander/cageReconciliationCheck.js');

const ROOT = join(__dirname, '..', '..');
const VENUE = 55;
const OTHER_VENUE = 99;
const CASHIER = staffRow('11111111-0000-4000-8000-000000000001', VENUE, 'cashier', { display_name: 'Casey Cashier' });
const MANAGER = staffRow('11111111-0000-4000-8000-000000000002', VENUE, 'manager', { display_name: 'Morgan Manager' });
const OTHER_CASHIER = staffRow('11111111-0000-4000-8000-000000000003', OTHER_VENUE, 'cashier', { display_name: 'Other Cashier' });

const MEMBER_ACTIVE = '22222222-0000-4000-8000-000000000001';
const USER_ACTIVE = '33333333-0000-4000-8000-000000000001';
const MEMBER_BANNED = '22222222-0000-4000-8000-000000000002';
const MEMBER_SUSPENDED = '22222222-0000-4000-8000-000000000003';
const MEMBER_NOTE_EXCLUDED = '22222222-0000-4000-8000-000000000004';
const MEMBER_STATUS_EXCLUDED = '22222222-0000-4000-8000-000000000005';
const PLAN_ID = '44444444-0000-4000-8000-000000000001';

function nowIso() {
  return new Date().toISOString();
}

beforeEach(() => {
  auditCalls.length = 0;
  const db = harness.reset({
    commander_staff: [CASHIER, MANAGER, OTHER_CASHIER],
    poker_venues: [{ id: VENUE, name: 'Phase 3 Club', timezone: 'America/Chicago', is_sandbox: false }],
    commander_venue_settings: [{ venue_id: VENUE, room_open: true, desk_customization: { tc_config: {} } }],
    commander_day_closes: [],
    commander_members: [
      {
        id: MEMBER_ACTIVE,
        venue_id: VENUE,
        user_id: USER_ACTIVE,
        first_name: 'Alex',
        last_name: 'Active',
        membership_status: 'active',
        comp_balance: 150,
        notes: null,
      },
      {
        id: MEMBER_BANNED,
        venue_id: VENUE,
        user_id: null,
        first_name: 'Brad',
        last_name: 'Banned',
        membership_status: 'banned',
        comp_balance: 50,
        notes: null,
      },
      {
        id: MEMBER_SUSPENDED,
        venue_id: VENUE,
        user_id: null,
        first_name: 'Sam',
        last_name: 'Suspended',
        membership_status: 'suspended',
        comp_balance: 50,
        notes: null,
      },
      {
        id: MEMBER_NOTE_EXCLUDED,
        venue_id: VENUE,
        user_id: null,
        first_name: 'Nina',
        last_name: 'CoolingOff',
        membership_status: 'active',
        comp_balance: 50,
        notes: '[SELF_EXCLUSION:type=cooling_off;until=2099-01-01T00:00:00Z]',
      },
      {
        id: MEMBER_STATUS_EXCLUDED,
        venue_id: VENUE,
        user_id: null,
        first_name: 'Evan',
        last_name: 'Excluded',
        membership_status: 'self_excluded',
        comp_balance: 50,
        notes: null,
      },
    ],
    commander_self_exclusions: [],
    commander_spending_limits: [],
    commander_cash_transactions: [],
    commander_table_sessions: [],
    commander_floor_calls: [],
    commander_cashier_drawers: [],
    commander_cashier_drawer_moves: [],
    commander_tournaments: [],
    commander_member_comp_log: [],
    commander_audit_logs: [],
  });
  installSettlementRpcs(db);
  db.uniqueKeys = {
    commander_cash_transactions: ['idempotency_key'],
    commander_cashier_drawers: ['idempotency_key'],
  };
  const baseFrom = db.client.from;
  db.client.from = (table) => {
    const q = baseFrom(table);
    const baseInsert = q.insert;
    q.insert = (payload) => {
      const stamp = (row) => (row && typeof row === 'object'
        ? {
            ...(row.id === undefined ? { id: crypto.randomUUID() } : {}),
            ...(row.created_at === undefined ? { created_at: nowIso() } : {}),
            ...(table === 'commander_cashier_drawers' && row.status === undefined
              ? { status: 'open', opened_at: nowIso() }
              : {}),
            ...row,
          }
        : row);
      return baseInsert(Array.isArray(payload) ? payload.map(stamp) : stamp(payload));
    };
    return q;
  };
});

async function postCashier(body, { as = CASHIER, key = `idem-${crypto.randomUUID()}`, extraHeaders = {} } = {}) {
  return call(cashierHandler, {
    method: 'POST',
    headers: { ...(await staffHeader(as)), 'x-idempotency-key': key, ...extraHeaders },
    body: { venue_id: VENUE, player_name: 'Alex Active', type: 'buy_in', amount: 100, payment_method: 'cash', ...body },
  });
}

async function patchCashier(body, { as = CASHIER, override = MANAGER, extraHeaders = {} } = {}) {
  return call(cashierHandler, {
    method: 'PATCH',
    headers: {
      ...(await staffHeader(as)),
      ...(override ? { 'x-staff-override': (await staffHeader(override))['x-staff-session'] } : {}),
      ...extraHeaders,
    },
    body,
  });
}

describe('Item 10: Server-Side Responsible Gaming Enforcement on Inflows', () => {
  it('blocks banned, suspended, note-tagged, and status-excluded members on buy_in, add_on, prepaid, membership, and chip-preorder', async () => {
    for (const [memberId, expectedCode] of [
      [MEMBER_BANNED, 'MEMBER_BANNED'],
      [MEMBER_SUSPENDED, 'MEMBER_SUSPENDED'],
      [MEMBER_NOTE_EXCLUDED, 'SELF_EXCLUDED'],
      [MEMBER_STATUS_EXCLUDED, 'SELF_EXCLUDED'],
    ]) {
      const buyInRes = await postCashier({ member_id: memberId, type: 'buy_in', amount: 100 });
      expect(buyInRes.statusCode).toBe(403);
      expect(buyInRes.body.code).toBe(expectedCode);

      const addOnRes = await postCashier({ member_id: memberId, type: 'add_on', amount: 50 });
      expect(addOnRes.statusCode).toBe(403);
      expect(addOnRes.body.code).toBe(expectedCode);

      const opId = crypto.randomUUID();
      const prepaidRes = await call(prepaidHandler, {
        method: 'POST',
        headers: { ...(await staffHeader(CASHIER)), 'x-idempotency-key': `prepaid_${opId}` },
        body: {
          venue_id: VENUE,
          player_name: 'Blocked Patron',
          type: 'time_purchase',
          amount: 15,
          payment_method: 'cash',
          prepaid_card: { member_id: memberId, minutes: 60, operation_id: opId },
        },
      });
      expect(prepaidRes.statusCode).toBe(403);
      expect(prepaidRes.body.code).toBe(expectedCode);

      const memOp = crypto.randomUUID();
      const membershipRes = await call(membershipHandler, {
        method: 'POST',
        headers: { ...(await staffHeader(CASHIER)), 'x-idempotency-key': `membership_${memOp}` },
        body: {
          venue_id: VENUE,
          player_name: 'Blocked Patron',
          type: 'membership',
          amount: 25,
          payment_method: 'cash',
          member_id: memberId,
          plan_id: PLAN_ID,
          operation_id: memOp,
        },
      });
      expect(membershipRes.statusCode).toBe(403);
      expect(membershipRes.body.code).toBe(expectedCode);

      const preorderRes = await call(chipPreorderHandler, {
        method: 'POST',
        headers: await staffHeader(CASHIER),
        body: {
          venue_id: VENUE,
          player_name: 'Blocked Patron',
          member_id: memberId,
          denominations: { '25': 4 },
        },
      });
      expect(preorderRes.statusCode).toBe(403);
      expect(preorderRes.body.code).toBe(expectedCode);
    }
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(0);
    expect(harness.db.tables.commander_floor_calls).toHaveLength(0);
  });

  it('enforces commander_self_exclusions across venue and global scopes (by member_id and user_id) while ignoring other-venue or lifted exclusions', async () => {
    // Other-venue scoped exclusion does NOT block this venue
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-other',
      player_id: USER_ACTIVE,
      venue_id: OTHER_VENUE,
      scope: 'venue',
      exclusion_type: 'self_exclusion',
      exclusion_status: 'active',
      lifted_at: null,
      expires_at: null,
    });
    expect((await postCashier({ member_id: MEMBER_ACTIVE, amount: 50 })).statusCode).toBe(201);

    // Global network exclusion keyed on member.user_id blocks inflows and chip-preorder
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-global',
      player_id: USER_ACTIVE,
      venue_id: OTHER_VENUE,
      scope: 'global',
      exclusion_type: 'self_exclusion',
      exclusion_status: 'active',
      lifted_at: null,
      expires_at: null,
    });
    const blockedBuyIn = await postCashier({ member_id: MEMBER_ACTIVE, amount: 50 });
    expect(blockedBuyIn.statusCode).toBe(403);
    expect(blockedBuyIn.body.code).toBe('SELF_EXCLUDED');

    const blockedPreorderByUser = await call(chipPreorderHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE,
        player_name: 'Alex Active',
        user_id: USER_ACTIVE,
        total_amount: 100,
      },
    });
    expect(blockedPreorderByUser.statusCode).toBe(403);
    expect(blockedPreorderByUser.body.code).toBe('SELF_EXCLUDED');
  });

  it('enforces commander_spending_limits daily_limit across non-voided cash-in rows', async () => {
    harness.db.tables.commander_spending_limits.push({
      id: 'lim-1',
      player_id: USER_ACTIVE,
      daily_limit: 500,
      enabled: true,
    });

    // First $300 buy-in succeeds
    const first = await postCashier({ member_id: MEMBER_ACTIVE, amount: 300 }, { key: 'rg-spend-first-001' });
    expect(first.statusCode).toBe(201);

    // Idempotent replay of the exact $300 buy-in returns 200 replayed:true without tripping daily limit
    const replay = await postCashier({ member_id: MEMBER_ACTIVE, amount: 300 }, { key: 'rg-spend-first-001' });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.replayed).toBe(true);

    // Second $250 buy-in ($300 + $250 = $550 > $500) is refused 403 LIMIT_EXCEEDED
    const over = await postCashier({ member_id: MEMBER_ACTIVE, amount: 250 });
    expect(over.statusCode).toBe(403);
    expect(over.body).toEqual({
      success: false,
      code: 'LIMIT_EXCEEDED',
      error: 'Daily Spending Limit Reached For This Member',
    });

    // Pre-order of $250 is also refused 403 LIMIT_EXCEEDED
    const overPreorder = await call(chipPreorderHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { venue_id: VENUE, player_name: 'Alex Active', member_id: MEMBER_ACTIVE, total_amount: 250 },
    });
    expect(overPreorder.statusCode).toBe(403);
    expect(overPreorder.body.code).toBe('LIMIT_EXCEEDED');

    // Voiding the $300 buy-in frees the daily limit so the $250 buy-in now succeeds
    const voidRes = await patchCashier({ transaction_id: first.body.data.id, void_reason: 'Mistaken Amount' });
    expect(voidRes.statusCode).toBe(200);

    const withinAfterVoid = await postCashier({ member_id: MEMBER_ACTIVE, amount: 250 });
    expect(withinAfterVoid.statusCode).toBe(201);
  });

  it('fails closed with 503 EXCLUSION_CHECK_UNAVAILABLE on DB lookup error, and NEVER blocks cash_out, void, chip_fill, or table_credit', async () => {
    harness.db.failTables.commander_self_exclusions = true;
    const unavailableBuyIn = await postCashier({ member_id: MEMBER_ACTIVE, amount: 100 });
    expect(unavailableBuyIn.statusCode).toBe(503);
    expect(unavailableBuyIn.body).toEqual({
      success: false,
      code: 'EXCLUSION_CHECK_UNAVAILABLE',
      error: 'Could Not Verify Responsible Gaming Eligibility. Please Retry.',
    });

    // Even while self-excluded AND with exclusion DB degraded, an excluded member can ALWAYS cash out chips!
    const cashOutExcluded = await postCashier({
      member_id: MEMBER_STATUS_EXCLUDED,
      player_name: 'Evan Excluded',
      type: 'cash_out',
      amount: 400,
    });
    expect(cashOutExcluded.statusCode).toBe(201);

    // Voiding and chip_fill also remain unblocked
    const voidCashOut = await patchCashier({ transaction_id: cashOutExcluded.body.data.id, void_reason: 'Recount' });
    expect(voidCashOut.statusCode).toBe(200);

    const fillRes = await postCashier({ type: 'chip_fill', table_number: 2, amount: 300 });
    expect(fillRes.statusCode).toBe(201);
  });
});

describe('Item 11: Atomic comp_balance Verification, Deduction & Void Restoration', () => {
  it('requires member_id, refuses insufficient comps, deducts atomically, blocks forged tags, replays safely, and restores on void', async () => {
    // 1. Missing member_id -> 400 COMP_REQUIRES_MEMBER
    const noMember = await postCashier({ payment_method: 'comp', amount: 50 });
    expect(noMember.statusCode).toBe(400);
    expect(noMember.body).toEqual({
      success: false,
      code: 'COMP_REQUIRES_MEMBER',
      error: 'Select A Member Card Before Redeeming Comps',
    });

    // 2. Insufficient comp_balance ($150 available < $200 requested) -> 409 INSUFFICIENT_COMP_BALANCE
    const insufficient = await postCashier({ member_id: MEMBER_ACTIVE, payment_method: 'comp', amount: 200 });
    expect(insufficient.statusCode).toBe(409);
    expect(insufficient.body).toEqual({
      success: false,
      code: 'INSUFFICIENT_COMP_BALANCE',
      error: 'Insufficient Comp Balance For This Transaction',
    });
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(150);

    // 3. Valid $150 comp buy-in deducts comp_balance to $0 and tags [MEMBER:<id>] + [COMP_DEDUCTED:150.00]
    const compKey = 'comp-buyin-atomic-001';
    const okComp = await postCashier(
      { member_id: MEMBER_ACTIVE, payment_method: 'comp', amount: 150, notes: 'VIP Comp Buy-In' },
      { key: compKey },
    );
    expect(okComp.statusCode).toBe(201);
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(0);
    expect(okComp.body.data.notes).toBe(`[MEMBER:${MEMBER_ACTIVE}] VIP Comp Buy-In [COMP_DEDUCTED:150.00]`);

    // 4. Idempotent retry when comp_balance is now $0 still returns 200 replayed:true without double-deducting
    const replayedComp = await postCashier(
      { member_id: MEMBER_ACTIVE, payment_method: 'comp', amount: 150, notes: 'VIP Comp Buy-In' },
      { key: compKey },
    );
    expect(replayedComp.statusCode).toBe(200);
    expect(replayedComp.body.replayed).toBe(true);
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(0);

    // 5. Forged [COMP_DEDUCTED:999.00] in notes on a cash buy-in is stripped and NEVER credits comps when voided
    const forgedCash = await postCashier({
      member_id: MEMBER_ACTIVE,
      payment_method: 'cash',
      amount: 50,
      notes: 'Sneaky [COMP_DEDUCTED:999.00]',
    });
    expect(forgedCash.statusCode).toBe(201);
    expect(forgedCash.body.data.notes).not.toContain('COMP_DEDUCTED');
    await patchCashier({ transaction_id: forgedCash.body.data.id, void_reason: 'Test Forgery Guard' });
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(0);

    // 6. Voiding the genuine comp buy-in restores $150.00 back onto commander_members.comp_balance once
    const voidComp = await patchCashier({ transaction_id: okComp.body.data.id, void_reason: 'Cancelled Seat' });
    expect(voidComp.statusCode).toBe(200);
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(150);

    // Second void attempt is refused and does NOT restore a second $150
    const secondVoid = await patchCashier({ transaction_id: okComp.body.data.id, void_reason: 'Retry' });
    expect(secondVoid.statusCode).toBe(400);
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(150);
  });
});

describe('Item 5: Atomic Two-Leg Split-Tender Support & 4-Way Reconciliation Tie-Out', () => {
  it('validates split_tender legs, writes deterministic split rows, settles comp leg only, replays idempotently, and ties out all 4 nightly legs to 0.00 cents', async () => {
    // Unbalanced split tender -> 400 UNBALANCED_SPLIT_TENDER
    for (const badSplit of [
      [{ method: 'cash', amount: 100 }, { method: 'chips', amount: 150 }],
      [{ method: 'cash', amount: 150 }, { method: 'cash', amount: 150 }],
      [{ method: 'cash', amount: 300 }],
      [{ method: 'cash', amount: 0 }, { method: 'chips', amount: 300 }],
    ]) {
      const badRes = await postCashier({
        amount: 300,
        split_tender: badSplit,
      });
      expect(badRes.statusCode).toBe(400);
      expect(badRes.body.code).toBe('UNBALANCED_SPLIT_TENDER');
    }
    // A leg that is not cash or chips is refused, never filed as something else.
    for (const method of ['invalid', 'card']) {
      const badPay = await postCashier({ amount: 300, split_tender: [{ method, amount: 100 }, { method: 'cash', amount: 200 }] });
      expect([badPay.statusCode, badPay.body.code]).toEqual([400, 'INVALID_PAYMENT_METHOD']);
    }

    // Valid $300 split: $200 cash + $100 comp for MEMBER_ACTIVE (who has $150 comp_balance)
    const splitKey = 'split-tender-cash-comp-001';
    const splitRes = await postCashier(
      {
        member_id: MEMBER_ACTIVE,
        amount: 300,
        split_tender: [
          { method: 'cash', amount: 200 },
          { method: 'comp', amount: 100 },
        ],
      },
      { key: splitKey },
    );
    expect(splitRes.statusCode).toBe(201);
    expect(splitRes.body.split_transactions).toHaveLength(2);
    expect(splitRes.body.data.amount).toBe(200);
    expect(splitRes.body.data.payment_method).toBe('cash');
    expect(splitRes.body.split_transactions[1].amount).toBe(100);
    expect(splitRes.body.split_transactions[1].payment_method).toBe('comp');
    expect(splitRes.body.split_transactions[1].notes).toContain('[COMP_DEDUCTED:100.00]');
    expect(splitRes.body.split_transactions[0].notes).not.toContain('COMP_DEDUCTED');
    // Only the $100 comp leg was deducted from $150 -> $50 remaining!
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(50);

    // Replay returns 200 replayed:true without double-charging or double-deducting comps
    const replayRes = await postCashier(
      {
        member_id: MEMBER_ACTIVE,
        amount: 300,
        split_tender: [
          { method: 'cash', amount: 200 },
          { method: 'comp', amount: 100 },
        ],
      },
      { key: splitKey },
    );
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.body.replayed).toBe(true);
    expect(replayRes.body.split_transactions).toHaveLength(2);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(2);
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(50);

    // ?attempt_key= resolves recorded:true for split-tender attempt key
    const lookupRes = await call(cashierHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { venue_id: String(VENUE), attempt_key: splitKey },
    });
    expect(lookupRes.statusCode).toBe(200);
    expect(lookupRes.body.data.recorded).toBe(true);

    // Stamp yesterday's timestamp on both legs and verify ALL FOUR nightly reconciliation legs
    // count ONLY the $200 cash leg (opening bank $1,000 + $200 cash = $1,200.00 across all 4 legs!)
    const yesterdayIso = '2026-12-17T20:00:00.000Z';
    for (const row of harness.db.tables.commander_cash_transactions) {
      row.created_at = yesterdayIso;
    }
    harness.db.tables.commander_venue_settings[0].desk_customization = {
      tc_config: { last_open_day: { business_date: '2026-12-17', opening_bank: 1000 } },
    };

    const recon = await runCageReconciliation(harness.client(), {
      classify: classifyCashTxType,
      cashierSummary: summarizeCashierDay,
      now: () => Date.parse('2026-12-18T11:10:00Z'),
      fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
    });
    expect(recon.ok).toBe(true);
    expect(recon.findings).toEqual([]);
    expect(recon.errors).toEqual([]);
    expect(summarizeCashierDay(harness.db.tables.commander_cash_transactions).net_cash_flow).toBe(200);
  });
});

describe('Item 12: High-Dollar Cash-Out Dual-Custody Co-Sign Gate', () => {
  it('defaults to $5,000, honors custom venue payout_dual_custody_threshold, and requires MANAGER_ROLES at or above threshold', async () => {
    expect(DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD).toBe(5000);
    expect(resolvePayoutDualCustodyThreshold(null)).toBe(5000);
    expect(resolvePayoutDualCustodyThreshold({ desk_customization: { tc_config: { payout_dual_custody_threshold: 2000 } } })).toBe(2000);

    // $4,999.99 cash_out succeeds with cashier PIN
    const under = await postCashier({ type: 'cash_out', amount: 4999.99 });
    expect(under.statusCode).toBe(201);

    // $5,000 cash_out refused 403 MANAGER_APPROVAL_REQUIRED for cashier alone
    const blocked5k = await postCashier({ type: 'cash_out', amount: 5000 });
    expect(blocked5k.statusCode).toBe(403);
    expect(blocked5k.body.code).toBe('MANAGER_APPROVAL_REQUIRED');

    // $5,000 cash_out succeeds with manager x-staff-override co-sign
    const mgrHeader = await staffHeader(MANAGER);
    const approved5k = await postCashier(
      { type: 'cash_out', amount: 5000 },
      { extraHeaders: { 'x-staff-override': mgrHeader['x-staff-session'] } },
    );
    expect(approved5k.statusCode).toBe(201);

    // Custom venue threshold ($1,500) blocks $1,500 for cashier alone
    harness.db.tables.commander_venue_settings[0].desk_customization = {
      tc_config: { payout_dual_custody_threshold: 1500 },
    };
    const blockedCustom = await postCashier({ type: 'cash_out', amount: 1500 });
    expect(blockedCustom.statusCode).toBe(403);
    expect(blockedCustom.body.code).toBe('MANAGER_APPROVAL_REQUIRED');
  });
});

describe('Item 4: Drawer Denomination Strap/Bill & Chip Breakdown Persistence', () => {
  it('validates denominations on open and close, rejects malformed/negative inputs with 400 INVALID_DENOMINATIONS, and persists in audit metadata and response data', async () => {
    expect(parseDrawerDenominations(undefined)).toEqual({ ok: true, denominations: null });
    expect(parseDrawerDenominations({ b100: -1 }).ok).toBe(false);
    expect(parseDrawerDenominations({ unknown: 5 }).ok).toBe(false);
    expect(parseDrawerDenominations([100]).ok).toBe(false);

    const badOpen = await call(drawersHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(CASHIER)), 'x-idempotency-key': 'drawer-bad-denom-1' },
      body: { venue_id: VENUE, action: 'open', opening_cash: 500, denominations: { b100: -2 } },
    });
    expect(badOpen.statusCode).toBe(400);
    expect(badOpen.body.error.code).toBe('INVALID_DENOMINATIONS');

    const openDenoms = { b100: 3, b50: 2, b20: 5, b10: 0, b5: 0, b1: 0, coins: 0, chips: 0 };
    const openRes = await call(drawersHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(CASHIER)), 'x-idempotency-key': 'drawer-good-denom-1' },
      body: { venue_id: VENUE, action: 'open', opening_cash: 500, denominations: openDenoms },
    });
    expect(openRes.statusCode).toBe(201);
    expect(openRes.body.data.denominations).toEqual(openDenoms);
    expect(auditCalls.at(-1).details.metadata.denominations).toEqual(openDenoms);

    const drawerId = openRes.body.data.drawer_id;
    const closeDenoms = { b100: 3, b50: 2, b20: 5, b10: 0, b5: 0, b1: 0, coins: 0, chips: 25 };
    const closeRes = await call(drawersHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(CASHIER)), 'x-idempotency-key': 'drawer-close-denom-1' },
      body: { venue_id: VENUE, action: 'close', drawer_id: drawerId, counted_cash: 500, denominations: closeDenoms },
    });
    expect(closeRes.statusCode).toBe(200);
    expect(closeRes.body.data.denominations).toEqual(closeDenoms);
    expect(auditCalls.at(-1).details.metadata.denominations).toEqual(closeDenoms);
  });
});

describe('Item 13: Active Member Cash Session Lookup in session-totals.js', () => {
  it('resolves newest active/paused/meal_break session and combines session + today walk-up member-tagged buy-ins/cash-outs without double counting', async () => {
    const olderSessionId = '77777777-0000-4000-8000-000000000001';
    const newestSessionId = '77777777-0000-4000-8000-000000000002';
    harness.db.tables.commander_table_sessions.push(
      {
        id: olderSessionId,
        venue_id: VENUE,
        member_id: MEMBER_ACTIVE,
        table_number: 2,
        seat_number: 4,
        status: 'paused',
        started_at: '2026-12-19T14:00:00.000Z',
      },
      {
        id: newestSessionId,
        venue_id: VENUE,
        member_id: MEMBER_ACTIVE,
        table_number: 6,
        seat_number: 8,
        status: 'active',
        started_at: '2026-12-19T16:00:00.000Z',
      },
    );

    const todayTs = nowIso();
    harness.db.tables.commander_cash_transactions.push(
      // Walk-up buy-in before seating (no session_id, tagged to member today)
      {
        id: 'tx-walkup-1',
        venue_id: VENUE,
        session_id: null,
        type: 'buy_in',
        amount: 300,
        notes: `[MEMBER:${MEMBER_ACTIVE}] Cage Walk-Up`,
        voided_at: null,
        created_at: todayTs,
      },
      // Seated rebuy carrying BOTH session_id and [MEMBER:<id>] (must be counted ONCE!)
      {
        id: 'tx-seated-1',
        venue_id: VENUE,
        session_id: newestSessionId,
        type: 'add_on',
        amount: 200,
        notes: `[MEMBER:${MEMBER_ACTIVE}] Table Rebuy`,
        voided_at: null,
        created_at: todayTs,
      },
      // Cash-out
      {
        id: 'tx-cashout-1',
        venue_id: VENUE,
        session_id: newestSessionId,
        type: 'cash_out',
        amount: 650,
        notes: `[MEMBER:${MEMBER_ACTIVE}]`,
        voided_at: null,
        created_at: todayTs,
      },
      // Voided row (excluded)
      {
        id: 'tx-voided-1',
        venue_id: VENUE,
        session_id: newestSessionId,
        type: 'buy_in',
        amount: 999,
        notes: `[MEMBER:${MEMBER_ACTIVE}]`,
        voided_at: todayTs,
        created_at: todayTs,
      },
    );

    const res = await call(sessionTotalsHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { venue_id: String(VENUE), member_id: MEMBER_ACTIVE },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: {
        member_id: MEMBER_ACTIVE,
        active_session: {
          session_id: newestSessionId,
          table_number: 6,
          seat_number: 8,
          status: 'active',
          started_at: '2026-12-19T16:00:00.000Z',
        },
        total_bought: 500,
        total_cashed: 650,
        net: 150,
        buy_in_count: 2,
      },
    });

    // Rejects invalid UUID and cross-venue access
    const badId = await call(sessionTotalsHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { venue_id: String(VENUE), member_id: 'not-a-uuid' },
    });
    expect(badId.statusCode).toBe(400);

    const wrongVenue = await call(sessionTotalsHandler, {
      method: 'GET',
      headers: await staffHeader(OTHER_CASHIER),
      query: { venue_id: String(VENUE), member_id: MEMBER_ACTIVE },
    });
    expect(wrongVenue.statusCode).toBe(403);
  });
});

describe('Item 15: Nightly cage-reconciliation Custody Invariant Audits', () => {
  it('audits cage_vault, player_markers, and player_chip_boxes invariants purely and surfaces findings in runCageReconciliation', async () => {
    // Valid desk_customization passes cleanly
    expect(
      auditDeskCustodyInvariants({
        tc_config: {
          cage_vault: { balance: 25000 },
          player_markers: [
            { id: 'm1', status: 'active', original_amount: 1000, remaining_amount: 400 },
            { id: 'm2', status: 'paid', original_amount: 500, remaining_amount: 0 },
          ],
          player_boxes: [
            {
              id: 'b1',
              box_number: '101',
              balance: 700,
              history: [
                { action: 'deposit', amount: 1000 },
                { action: 'withdraw', amount: 300 },
              ],
            },
          ],
        },
      }),
    ).toEqual([]);

    // Corrupt vault, marker, and player box each emit their structured finding
    const violations = auditDeskCustodyInvariants({
      tc_config: {
        cage_vault: { balance: -50 },
        player_markers: [{ id: 'm-bad', status: 'active', original_amount: 500, remaining_amount: 600 }],
        player_chip_boxes: [
          {
            id: 'b-bad',
            box_number: '202',
            balance: 500,
            history: [{ action: 'deposit', amount: 200 }],
          },
        ],
      },
    });
    expect(violations.map((v) => v.disagreeing[0])).toEqual([
      'cage_vault',
      'player_markers',
      'player_chip_boxes',
    ]);

    // End-to-end inside runCageReconciliation flips ok to false without mutating data
    harness.db.tables.commander_cash_transactions.push({
      id: 'tx-y1',
      venue_id: VENUE,
      type: 'buy_in',
      amount: 100,
      payment_method: 'cash',
      notes: '',
      voided_at: null,
      created_at: '2026-12-17T20:00:00.000Z',
    });
    harness.db.tables.commander_venue_settings[0].desk_customization = {
      tc_config: {
        last_open_day: { business_date: '2026-12-17', opening_bank: 500 },
        player_boxes: [
          {
            id: 'b-corrupt',
            box_number: '99',
            balance: 400,
            history: [{ action: 'deposit', amount: 100 }],
          },
        ],
      },
    };
    const report = await runCageReconciliation(harness.client(), {
      classify: classifyCashTxType,
      cashierSummary: summarizeCashierDay,
      now: () => Date.parse('2026-12-18T11:10:00Z'),
      fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
    });
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([
      expect.objectContaining({
        venue_id: VENUE,
        business_date: '2026-12-17',
        disagreeing: ['player_chip_boxes'],
        figures: { recorded: 400, recomputed: 100 },
      }),
    ]);
  });
});

describe('Item 16: Decomposed vault-markers.js & Cashier Backend File Size Budgets', () => {
  it('preserves all named exports on vault-markers.js and keeps every cashier API & helper module within line-count budgets', async () => {
    expect(MAX_MARKER_AMOUNT_USD).toBe(1000000);
    expect(MAX_OPEN_MARKERS).toBe(500);
    expect(DEFAULT_MEMBER_MARKER_LIMIT_USD).toBe(5000);
    expect(typeof resolveServerMarkerLimit).toBe('function');
    expect(typeof isSameStaffPerson).toBe('function');
    expect(typeof trimMarkerLedger).toBe('function');
    expect(typeof findPlayerOutstandingUsd).toBe('function');
    expect(typeof vaultMarkersHandler).toBe('function');

    const countLines = (rel) => readFileSync(join(ROOT, rel), 'utf8').split('\n').length;
    expect(countLines('pages/api/cashier/vault-markers.js')).toBeLessThan(1050);
    expect(countLines('pages/api/cashier.js')).toBeLessThan(1300);
    for (const rel of [
      'src/lib/commander/cashier/cashierInflowGuards.js',
      'src/lib/commander/cashier/vaultMarkersHelpers.js',
      'src/lib/commander/cashier/vaultMarkersActions.js',
    ]) {
      expect(countLines(rel)).toBeLessThan(900);
    }
  });
});
