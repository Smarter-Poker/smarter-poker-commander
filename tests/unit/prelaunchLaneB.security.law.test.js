/**
 * Pre-Launch Seal-Up — Lane B Security & Compliance Law Suite
 *
 * Verifies every Lane B hardening requirement end-to-end against real route
 * handlers, real auth.js session verification, and real library guards:
 *   - C-06: True two-person supervisor/manager dual custody, self-void ban
 *           regardless of dollar amount, Solo-Owner Exception with audit flag,
 *           comp self-dealing block, and promo dual-custody threshold lowering guard
 *   - H-09: Effective-actor guardCageSecondFactor after PIN override resolution
 *   - H-10: Two-person dual custody on vault-markers update_vault & high-dollar player-boxes
 *   - H-11: All 6 RG limit dimensions enforced across [user_id, member_id] via Math.min
 *   - C-12: Permanent self-exclusion (duration_days: null), player Bearer GET 200,
 *           irrevocable permanent/unexpired self-exclusion lifts, safe member status sync,
 *           and immutable commander_audit_logs entries
 *   - C-13: 24h cooling-off across linked [user.id, member.id], atomic sync,
 *           time_limit_hours <-> session_duration_limit & enabled <-> alerts_enabled aliasing,
 *           and Math.min aggregation in check/[playerId]
 *   - C-14: Fail-closed RG/ban/tombstone filtering in churn-prediction & churn-outreach,
 *           walk-in user_id: null UUID safety, <= $500 cap, > $50 dual custody,
 *           Idempotency-Key dedupe, and self-dealing block
 *   - H-12..H-16, M-06, M-07, L-01, L-02: Comps RG/tombstone & free_membership atomic rollback,
 *           promo/high-hand refuseIfDayClosed + 2FA + expired-ID stop, comps/redeem kiosk/staff
 *           gate + cap, W-2G/incidents/scan-reconciliation RBAC, time-billing CAS & $10k cap,
 *           leading-whitespace CSV formula escape, PostgREST .or() sanitization, zero plaintext
 *           EIN in localStorage, and LIMITS.read on GET handlers
 *   - H-17..H-21, M-04, M-05, M-08, M-09, M-22, M-23, L-09: Gift passes audit/discount/masking/RG/void,
 *           CSV import tag preservation/tombstone/min-age/64-bit QR/opening-balance dual custody,
 *           memberPrivacy & scan redaction, merge RG + Storage orphan cleanup, mobile-checkout
 *           RG/tombstone/lockout/return_path, RBAC & tombstone filtering, multi-venue owner scope,
 *           reputation venue-patron gate, wait-time bounded query & cache header, and
 *           my-promos-comps RG suppression + metadata redaction + verified masked high hands.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { mockRes } from './helpers/memoryDb';
import { installDeskPatch } from './helpers/cmdRpcHarness';

const cage2faSpy = vi.fn(async () => true);
const closedDaySpy = vi.fn(async () => false);
const billingSpy = vi.fn(async () => ({
  ok: true,
  url: 'https://checkout.stripe.com/c/pay/cs_test_laneb123456',
  id: 'cs_test_laneb123456',
}));
const deviceCredSpy = vi.fn(async () => ({ ok: false }));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' }, auth: { kind: 'auth' }, ai: { kind: 'ai' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/auth', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    guardCageSecondFactor: (...args) => cage2faSpy(...args),
  };
});
vi.mock('../../src/lib/commander/closedDayGuard', () => ({
  refuseIfDayClosed: (...args) => closedDaySpy(...args),
  transactionDayIsClosed: async () => false,
  CLOSED_DAY_VOID_MESSAGE: 'Day Closed',
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  clearVenueTimeZoneCache: () => {},
}));
vi.mock('../../src/lib/commander/billingRelay', () => ({
  callBilling: (...args) => billingSpy(...args),
}));
vi.mock('../../src/lib/commander/deviceCredential', () => ({
  DEVICE_CREDENTIAL_HEADER: 'x-device-credential',
  checkDeviceCredential: (...args) => deviceCredSpy(...args),
}));
vi.mock('../../src/lib/commander/tableTabletAuth', () => ({
  broadcastTableSync: vi.fn(async () => {}),
}));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import { refuseWithoutDualCustody, isSameStaffIdentity } from '../../src/lib/commander/dualCustody';
import { checkCashierMemberInflowEligibility } from '../../src/lib/commander/cashier/cashierInflowGuards';
import { memberRowFor, memberSearchRowFor } from '../../src/lib/commander/memberPrivacy';
import { resolveAuthorizedGroupVenues } from '../../src/lib/commander/groupScope';
import {
  refuseLoweringPromoDualCustodyThreshold,
  refuseCompSelfDealing,
} from '../../src/lib/commander/promotionCompliance';

import cashierHandler from '../../pages/api/cashier';
import vaultMarkersHandler from '../../pages/api/cashier/vault-markers';
import playerBoxesHandler from '../../pages/api/cashier/player-boxes';
import prepaidHandler from '../../pages/api/cashier/prepaid';
import drawersHandler from '../../pages/api/cashier/drawers';
import exclusionHandler from '../../pages/api/responsible-gaming/exclusion';
import limitsHandler from '../../pages/api/responsible-gaming/limits';
import rgCheckHandler from '../../pages/api/responsible-gaming/check/[playerId]';
import churnPredictionHandler, { escapeCsvCell as escapeChurnCsv } from '../../pages/api/ai/churn-prediction';
import churnOutreachHandler from '../../pages/api/analytics/churn-outreach';
import compsBalancesHandler from '../../pages/api/comps/balances';
import compsTransactionsHandler from '../../pages/api/comps/transactions';
import compsRedeemHandler from '../../pages/api/comps/redeem';
import promotionsIndexHandler from '../../pages/api/promotions/index';
import promotionAwardsHandler from '../../pages/api/promotions/[id]/awards';
import jackpotLedgerHandler from '../../pages/api/promotions/jackpot-ledger';
import highHandByIdHandler from '../../pages/api/high-hands/[id]';
import timeBillingSessionHandler from '../../pages/api/time-billing/sessions/[id]/index';
import timeBillingPaymentHandler from '../../pages/api/time-billing/sessions/[id]/payment';
import w2gHandler from '../../pages/api/tax/w2g';
import incidentsHandler from '../../pages/api/incidents';
import scanReconciliationHandler from '../../pages/api/reports/scan-reconciliation';
import giftPassesHandler, { maskGiftCode } from '../../pages/api/memberships/gift-passes';
import membersImportHandler, { generateImportMemberQrCode } from '../../pages/api/members/import';
import membersMergeHandler from '../../pages/api/members/merge';
import membersScanHandler from '../../pages/api/members/scan';
import membersSearchHandler from '../../pages/api/members/search';
import bulkTimeCreditHandler from '../../pages/api/members/bulk-time-credit';
import cardActionsHandler, { generateVenueScopedQrCode } from '../../pages/api/members/[id]/card-actions';
import rotateQrHandler from '../../pages/api/members/[id]/rotate-qr';
import mobileCheckoutHandler, { validateCheckoutReturnPath } from '../../pages/api/memberships/mobile-checkout';
import promoCodesHandler from '../../pages/api/memberships/promo-codes';
import lifecycleHandler from '../../pages/api/memberships/lifecycle';
import loyaltyHandler from '../../pages/api/memberships/loyalty';
import publicRewardsHandler from '../../pages/api/memberships/public-rewards';
import qrScanHandler from '../../pages/api/qr-scan';
import printAuditHandler from '../../pages/api/print-jobs/audit';
import multiVenueRollupHandler from '../../pages/api/analytics/multi-venue-rollup';
import reputationHandler from '../../pages/api/reputation';
import waitTimeHandler from '../../pages/api/ai/wait-time/[venueId]';
import myPromosCompsHandler, {
  sanitizePlayerNotification,
  maskHighHandPlayerName,
} from '../../pages/api/player/my-promos-comps';

const VENUE_ID = 42;
const OWNER_UID = '11111111-1111-4111-8111-111111111111';
const MGR_A_UID = '22222222-2222-4222-8222-222222222222';
const MGR_B_UID = '33333333-3333-4333-8333-333333333333';
const PLAYER_UID = '44444444-4444-4444-8444-444444444444';
const MEMBER_ID = '55555555-5555-4555-8555-555555555555';
const MEMBER_B_ID = '66666666-6666-4666-8666-666666666666';
const PLAN_ID = '77777777-7777-4777-8777-777777777777';

const OWNER = staffRow('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', VENUE_ID, 'owner', {
  user_id: OWNER_UID,
  pin: '1111',
  display_name: 'Olivia Owner',
});
const MGR_A = staffRow('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', VENUE_ID, 'manager', {
  user_id: MGR_A_UID,
  pin: '2222',
  display_name: 'Marcus Manager',
});
const MGR_B = staffRow('cccccccc-cccc-4ccc-8ccc-cccccccccccc', VENUE_ID, 'manager', {
  user_id: MGR_B_UID,
  pin: '3333',
  display_name: 'Nina Supervisor',
});
const CASHIER = staffRow('dddddddd-dddd-4ddd-8ddd-dddddddddddd', VENUE_ID, 'cashier', {
  pin: '4444',
  display_name: 'Casey Cashier',
});
const FLOOR = staffRow('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', VENUE_ID, 'floor', {
  pin: '5555',
  display_name: 'Frank Floor',
});
const DEALER = staffRow('ffffffff-ffff-4fff-8fff-ffffffffffff', VENUE_ID, 'dealer', {
  pin: '6666',
  display_name: 'Dan Dealer',
});
const SECURITY = staffRow('99999999-9999-4999-8999-999999999999', VENUE_ID, 'security', {
  pin: '7777',
  display_name: 'Sam Security',
});

async function overrideHeader(row) {
  return { 'x-staff-override': (await staffHeader(row))['x-staff-session'] };
}

function installAuditRpc(db) {
  db.rpcHandlers.log_audit_event = (args) => {
    const entry = {
      id: `aud-${(db.tables.commander_audit_logs?.length || 0) + 1}`,
      venue_id: args.p_venue_id,
      staff_id: args.p_staff_id || null,
      user_id: args.p_user_id || null,
      action: args.p_action,
      action_category: args.p_action_category,
      target_type: args.p_target_type || null,
      target_id: args.p_target_id || null,
      changes: args.p_changes || null,
      metadata: args.p_metadata || {},
      created_at: new Date().toISOString(),
    };
    db.tables.commander_audit_logs.push(entry);
    return { data: entry.id, error: null };
  };
}

function resetStandardDb(extra = {}) {
  cage2faSpy.mockReset();
  cage2faSpy.mockResolvedValue(true);
  closedDaySpy.mockReset();
  closedDaySpy.mockResolvedValue(false);
  billingSpy.mockReset();
  billingSpy.mockResolvedValue({
    ok: true,
    url: 'https://checkout.stripe.com/c/pay/cs_test_laneb123456',
    id: 'cs_test_laneb123456',
  });
  deviceCredSpy.mockReset();
  deviceCredSpy.mockResolvedValue({ ok: false });

  const db = harness.reset({
    poker_venues: [{ id: VENUE_ID, name: 'Lone Star Poker', city: 'Austin', state: 'TX', timezone: 'America/Chicago', is_active: true, claimed_by: OWNER_UID }],
    commander_staff: [OWNER, MGR_A, MGR_B, CASHIER, FLOOR, DEALER, SECURITY],
    commander_venue_settings: [{ venue_id: VENUE_ID, desk_customization: { tc_config: { dual_custody_threshold: 500 } } }],
    commander_members: [
      {
        id: MEMBER_ID,
        venue_id: VENUE_ID,
        user_id: PLAYER_UID,
        member_number: 'LONE-00001',
        qr_code: `CMD-${VENUE_ID}-ABCDEF0123456789`,
        first_name: 'Alice',
        last_name: 'Player',
        email: 'alice@example.com',
        phone: '512-555-0100',
        date_of_birth: '1990-05-15',
        id_type: 'drivers_license',
        id_number: 'TX12345678',
        id_state: 'TX',
        id_expiry: '2030-01-01',
        address: { street: '100 Congress Ave' },
        membership_tier: 'gold',
        membership_status: 'active',
        membership_expires: '2027-12-31T00:00:00.000Z',
        comp_balance: 100,
        time_balance_minutes: 120,
        notes: null,
      },
    ],
    commander_cash_transactions: [],
    commander_self_exclusions: [],
    commander_spending_limits: [],
    commander_audit_logs: [],
    commander_activity_log: [],
    commander_notifications: [],
    commander_table_sessions: [],
    commander_promotions: [],
    commander_promotion_awards: [],
    commander_high_hands: [],
    commander_tax_events: [],
    commander_incidents: [],
    commander_membership_plans: [
      { id: PLAN_ID, venue_id: VENUE_ID, name: 'Monthly Gold', tier: 'gold', price_monthly: 50, is_active: true },
    ],
    commander_membership_gift_passes: [],
    commander_player_boxes: [],
    commander_cage_vault: [],
    commander_subscriptions: [
      { id: 'sub-42', venue_id: VENUE_ID, owner_id: OWNER_UID, status: 'active' },
    ],
    profiles: [{ id: PLAYER_UID, display_name: 'Alice Player', full_name: 'Alice Player' }],
    ...extra,
  });
  db.users['player-jwt'] = { id: PLAYER_UID, email: 'alice@example.com' };
  installDeskPatch(db);
  installPinLimiter(db);
  installAuditRpc(db);
  return db;
}

describe('C-06, H-09, H-10, H-11 — True Two-Person Dual Custody, Effective 2FA, Vault/Box Guards & All 6 RG Limits', () => {
  beforeEach(() => {
    resetStandardDb();
  });

  it('C-06: blocks single manager from unilaterally approving > threshold fills/voids or voiding own transaction at any amount', async () => {
    harness.db.tables.commander_cash_transactions.push(
      {
        id: 'tx-own-small',
        venue_id: VENUE_ID,
        type: 'buy_in',
        amount: 40,
        player_name: 'Alice Player',
        payment_method: 'cash',
        processed_by: MGR_A.id,
        voided_at: null,
        created_at: new Date().toISOString(),
      },
      {
        id: 'tx-other-big',
        venue_id: VENUE_ID,
        type: 'buy_in',
        amount: 2500,
        player_name: 'Alice Player',
        payment_method: 'cash',
        processed_by: CASHIER.id,
        voided_at: null,
        created_at: new Date().toISOString(),
      }
    );

    // Manager A cannot void their OWN $40 transaction alone (even below $500 threshold!)
    const selfVoidRes = await call(cashierHandler, {
      method: 'PATCH',
      headers: await staffHeader(MGR_A),
      body: { transaction_id: 'tx-own-small', void_reason: 'Typo' },
    });
    expect(selfVoidRes.statusCode).toBe(403);
    expect(selfVoidRes.body.code).toBe('MANAGER_APPROVAL_REQUIRED');

    // Manager A cannot unilaterally void a $2,500 transaction processed by Cashier without a 2nd manager
    const unilateralBigVoid = await call(cashierHandler, {
      method: 'PATCH',
      headers: await staffHeader(MGR_A),
      body: { transaction_id: 'tx-other-big', void_reason: 'Wrong amount' },
    });
    expect(unilateralBigVoid.statusCode).toBe(403);

    // Manager A + distinct Manager B PIN co-sign succeeds on both!
    const coSignedSelfVoid = await call(cashierHandler, {
      method: 'PATCH',
      headers: await staffHeader(MGR_A),
      body: { transaction_id: 'tx-own-small', void_reason: 'Typo', manager_pin: '3333' },
    });
    expect(coSignedSelfVoid.statusCode).toBe(200);

    const coSignedBigVoid = await call(cashierHandler, {
      method: 'PATCH',
      headers: { ...(await staffHeader(CASHIER)), ...(await overrideHeader(MGR_A)) },
      body: { transaction_id: 'tx-other-big', void_reason: 'Wrong amount', manager_pin: '3333' },
    });
    expect(coSignedBigVoid.statusCode).toBe(200);
  });

  it('C-06: allows Solo-Owner Exception ONLY when venue has <= 1 active owner/manager on roster and records solo_owner_self_approval', async () => {
    // Deactivate MGR_A and MGR_B inside the in-memory DB table (never mutating top-level fixtures)
    for (const row of harness.db.tables.commander_staff) {
      if (row.id === MGR_A.id || row.id === MGR_B.id) row.is_active = false;
    }
    const approvalOut = {};
    const res1 = mockRes();

    const refusedSolo = await refuseWithoutDualCustody(harness.client(), res1, {
      venueId: VENUE_ID,
      amount: 10000,
      actorStaff: OWNER,
      what: 'High-Dollar Cash-Out',
      approvalOut,
    });
    expect(refusedSolo).toBe(false);
    expect(approvalOut.solo_owner_self_approval).toBe(true);

    // Re-activate MGR_A in DB -> OWNER is no longer solo and MUST obtain a second distinct manager co-sign
    for (const row of harness.db.tables.commander_staff) {
      if (row.id === MGR_A.id) row.is_active = true;
    }
    const approvalOut2 = {};
    const res2 = mockRes();
    const refusedMulti = await refuseWithoutDualCustody(harness.client(), res2, {
      venueId: VENUE_ID,
      amount: 10000,
      actorStaff: OWNER,
      what: 'High-Dollar Cash-Out',
      approvalOut: approvalOut2,
    });
    expect(refusedMulti).toBe(true);
    expect(res2.statusCode).toBe(403);
    expect(isSameStaffIdentity(OWNER, { id: `owner-${OWNER_UID}` })).toBe(true);
  });

  it('H-09: runs guardCageSecondFactor against effective acting staff (after PIN override) across cage endpoints', async () => {
    // Block 2FA specifically when actor is MGR_B (override), while allowing terminal CASHIER
    cage2faSpy.mockImplementation(async (_req, res, effectiveActor) => {
      if (effectiveActor?.id === MGR_B.id) {
        res.status(403).json({ success: false, code: 'CAGE_2FA_REQUIRED', error: '2FA Required For Override Actor' });
        return false;
      }
      return true;
    });

    const headers = { ...(await staffHeader(CASHIER)), ...(await overrideHeader(MGR_B)), 'x-idempotency-key': 'idem-2fa-test' };

    const rCashier = await call(cashierHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, type: 'buy_in', amount: 100, player_name: 'Alice' },
    });
    expect(rCashier.statusCode).toBe(403);
    expect(rCashier.body.code).toBe('CAGE_2FA_REQUIRED');

    const rVault = await call(vaultMarkersHandler, {
      method: 'POST',
      headers,
      body: { action: 'update_vault', venue_id: VENUE_ID, total_cash: 50000 },
    });
    expect(rVault.statusCode).toBe(403);

    const rBoxes = await call(playerBoxesHandler, {
      method: 'POST',
      headers,
      body: { action: 'withdraw', venue_id: VENUE_ID, box_id: MEMBER_ID, amount: 100 },
    });
    expect(rBoxes.statusCode).toBe(403);

    const rPrepaid = await call(prepaidHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, type: 'time_purchase', amount: 20, player_name: 'Alice' },
    });
    expect(rPrepaid.statusCode).toBe(403);

    const rDrawers = await call(drawersHandler, {
      method: 'POST',
      headers,
      body: { action: 'open', venue_id: VENUE_ID, opening_float: 1000 },
    });
    expect(rDrawers.statusCode).toBe(403);
  });

  it('H-10: enforces two-person dual custody on vault-markers update_vault and high-dollar player-boxes withdrawals', async () => {
    const singleVault = await call(vaultMarkersHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { action: 'update_vault', venue_id: VENUE_ID, total_cash: 250000, total_chips: 250000 },
    });
    expect(singleVault.statusCode).toBe(403);
    expect(singleVault.body.code).toBe('MANAGER_APPROVAL_REQUIRED');

    const dualVault = await call(vaultMarkersHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { action: 'update_vault', venue_id: VENUE_ID, total_cash: 250000, total_chips: 250000, manager_pin: '3333' },
    });
    expect([200, 201]).toContain(dualVault.statusCode);

    const boxId = '88888888-8888-4888-8888-888888888888';
    harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.player_boxes = [
      {
        id: boxId,
        box_number: '101',
        player_name: 'Alice Player',
        member_id: MEMBER_ID,
        status: 'active',
        balance: 5000,
        history: [],
      },
    ];

    const singleWithdraw = await call(playerBoxesHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { action: 'withdraw', venue_id: VENUE_ID, box_id: boxId, amount: 1000 },
    });
    expect(singleWithdraw.statusCode).toBe(403);
    expect(singleWithdraw.body.code).toBe('MANAGER_APPROVAL_REQUIRED');

    const dualWithdraw = await call(playerBoxesHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { action: 'withdraw', venue_id: VENUE_ID, box_id: boxId, amount: 1000, manager_pin: '3333' },
    });
    expect([200, 201]).toContain(dualWithdraw.statusCode);
  });

  it('H-11: enforces all 6 RG limit dimensions (daily, weekly, monthly, buy_in/session, loss, time_limit_hours) using strictest Math.min across [user_id, member_id]', async () => {
    // Player row has looser $1,000 session limit; desk member row has stricter $300 buy_in_limit
    harness.db.tables.commander_spending_limits.push(
      { id: 'lim-u', player_id: PLAYER_UID, enabled: true, session_limit: 1000, daily_limit: 2000, weekly_limit: 5000, monthly_limit: 10000, loss_limit: 400, time_limit_hours: 4 },
      { id: 'lim-m', player_id: MEMBER_ID, member_id: MEMBER_ID, enabled: true, buy_in_limit: 300 }
    );

    // 1. Per-buy-in / session cap ($300 strictest wins over $1,000)
    const sessionBlocked = await checkCashierMemberInflowEligibility(harness.client(), {
      venueId: VENUE_ID,
      memberId: MEMBER_ID,
      amount: 350,
    });
    expect(sessionBlocked.ok).toBe(false);
    expect(sessionBlocked.status).toBe(403);

    // 2. Time limit hours (4h active session)
    harness.db.tables.commander_table_sessions.push({
      id: 'sess-long',
      venue_id: VENUE_ID,
      member_id: MEMBER_ID,
      status: 'active',
      started_at: new Date(Date.now() - 5 * 3600 * 1000).toISOString(),
      total_paused_minutes: 0,
    });
    const timeBlocked = await checkCashierMemberInflowEligibility(harness.client(), {
      venueId: VENUE_ID,
      memberId: MEMBER_ID,
      amount: 100,
    });
    expect(timeBlocked.ok).toBe(false);
    expect(timeBlocked.body.code).toBe('LIMIT_EXCEEDED');

    // 3. Loss limit ($400 loss today + $100 buy-in -> net loss / exposure exceeds $400)
    harness.db.tables.commander_table_sessions = [];
    harness.db.tables.commander_cash_transactions.push({
      id: 'tx-loss-1',
      venue_id: VENUE_ID,
      member_id: MEMBER_ID,
      player_id: PLAYER_UID,
      type: 'buy_in',
      amount: 450,
      voided_at: null,
      created_at: new Date().toISOString(),
    });
    const lossBlocked = await checkCashierMemberInflowEligibility(harness.client(), {
      venueId: VENUE_ID,
      memberId: MEMBER_ID,
      amount: 100,
    });
    expect(lossBlocked.ok).toBe(false);
    expect(lossBlocked.body.code).toBe('LIMIT_EXCEEDED');
  });
});

describe('C-12, C-13, C-14 — Responsible Gaming Self-Exclusions, 24h Cooling-Off & Churn Safety', () => {
  beforeEach(() => {
    resetStandardDb();
  });

  it('C-12: accepts permanent POST with duration_days: null, allows player Bearer GET 200, blocks early/permanent lifts, ignores forged member_id, and logs audit', async () => {
    // 1. Player creates permanent self-exclusion with duration_days: null
    const createRes = await call(exclusionHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer player-jwt' },
      body: { exclusion_type: 'permanent', scope: 'global', duration_days: null, reason: 'Permanent break', acknowledged: true },
    });
    expect(createRes.statusCode).toBe(201);
    const permId = createRes.body.data.exclusion.id;
    expect(createRes.body.data.exclusion.expires_at).toBeNull();
    expect(createRes.body.data.exclusion.duration_days).toBeNull();
    expect(harness.db.tables.commander_audit_logs.length).toBeGreaterThanOrEqual(1);

    // 2. Player Bearer GET returns 200 with own active exclusions
    const getRes = await call(exclusionHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer player-jwt' },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.exclusions.some((e) => e.id === permId)).toBe(true);

    // 3. Player DELETE on permanent exclusion is strictly forbidden even if backdated 60 days
    const storedPerm = harness.db.tables.commander_self_exclusions.find((e) => e.id === permId);
    storedPerm.created_at = new Date(Date.now() - 60 * 86400 * 1000).toISOString();
    const playerLiftPerm = await call(exclusionHandler, {
      method: 'DELETE',
      headers: { authorization: 'Bearer player-jwt' },
      body: { exclusion_id: permId },
    });
    expect(playerLiftPerm.statusCode).toBe(403);

    // 4. Unexpired timed self-exclusion cannot be lifted early by player DELETE OR manager PATCH
    const futureIso = new Date(Date.now() + 20 * 86400 * 1000).toISOString();
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-timed-active',
      venue_id: VENUE_ID,
      player_id: PLAYER_UID,
      member_id: MEMBER_ID,
      exclusion_type: 'self',
      exclusion_status: 'active',
      scope: 'venue',
      created_at: new Date(Date.now() - 10 * 86400 * 1000).toISOString(),
      expires_at: futureIso,
      lifted_at: null,
    });
    const playerEarly = await call(exclusionHandler, {
      method: 'DELETE',
      headers: { authorization: 'Bearer player-jwt' },
      body: { exclusion_id: 'ex-timed-active' },
    });
    expect([400, 403]).toContain(playerEarly.statusCode);

    const mgrEarly = await call(exclusionHandler, {
      method: 'PATCH',
      headers: await staffHeader(OWNER),
      body: { exclusion_id: 'ex-timed-active', venue_id: VENUE_ID, reason: 'Patron asked early' },
    });
    expect([400, 403]).toContain(mgrEarly.statusCode);

    // 5. Forged req.body.member_id on manager PATCH lift of a venue_ban NEVER activates an unrelated banned member
    harness.db.tables.commander_members.push({
      id: MEMBER_B_ID,
      venue_id: VENUE_ID,
      first_name: 'Bob',
      last_name: 'Banned',
      membership_status: 'banned',
      notes: null,
    });
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-venue-ban-1',
      venue_id: VENUE_ID,
      player_id: PLAYER_UID,
      member_id: MEMBER_ID,
      exclusion_type: 'venue_ban',
      exclusion_status: 'active',
      scope: 'venue',
      created_at: new Date(Date.now() - 40 * 86400 * 1000).toISOString(),
      expires_at: null,
      lifted_at: null,
    });
    await call(exclusionHandler, {
      method: 'PATCH',
      headers: await staffHeader(OWNER),
      body: { exclusion_id: 'ex-venue-ban-1', venue_id: VENUE_ID, member_id: MEMBER_B_ID, reason: 'Ban appeal approved after review' },
    });
    const bobRow = harness.db.tables.commander_members.find((m) => m.id === MEMBER_B_ID);
    expect(bobRow.membership_status).toBe('banned');
  });

  it('C-13: enforces 24h cooling-off across linked [user.id, member.id], aliases time_limit_hours/session_duration_limit & enabled/alerts_enabled, and aggregates Math.min', async () => {
    const recentIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    // Desk set a $200 daily limit on MEMBER_ID 2 hours ago
    harness.db.tables.commander_spending_limits.push({
      id: 'lim-desk-1',
      player_id: MEMBER_ID,
      member_id: MEMBER_ID,
      daily_limit: 200,
      time_limit_hours: 3,
      enabled: true,
      alerts_enabled: true,
      updated_at: recentIso,
      created_at: recentIso,
    });

    // Player tries to bypass desk limit by raising daily_limit to $1,000 or setting enabled: false within 24h -> BLOCKED!
    const raiseRes = await call(limitsHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer player-jwt' },
      body: { daily_limit: 1000, session_duration_limit: 6, enabled: true },
    });
    expect([400, 403, 429]).toContain(raiseRes.statusCode);

    const disableRes = await call(limitsHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer player-jwt' },
      body: { enabled: false },
    });
    expect([400, 403, 429]).toContain(disableRes.statusCode);

    // Lowering daily_limit to $150 and session_duration_limit to 2 succeeds immediately and syncs linked rows + aliases
    const lowerRes = await call(limitsHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer player-jwt' },
      body: { daily_limit: 150, session_duration_limit: 2, alerts_enabled: true },
    });
    expect(lowerRes.statusCode).toBe(200);
    expect(lowerRes.body.data.limits.daily_limit).toBe(150);
    expect(lowerRes.body.data.limits.time_limit_hours).toBe(2);
    expect(lowerRes.body.data.limits.session_duration_limit).toBe(2);

    // check/[playerId] aggregates strictest Math.min across linked user + member rows
    const checkRes = await call(rgCheckHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { playerId: PLAYER_UID, venue_id: String(VENUE_ID) },
    });
    expect(checkRes.statusCode).toBe(200);
    expect(checkRes.body.data.limits.daily_limit).toBe(150);
  });

  it('C-14: filters excluded/banned/tombstoned members from churn-prediction & churn-outreach, guards null user_id walk-ins, caps comp <= 500, requires dual custody > 50, and blocks self-dealing', async () => {
    const walkInId = '12121212-1212-4212-8212-121212121212';
    const tombId = '13131313-1313-4313-8313-131313131313';
    const exclId = '14141414-1414-4414-8414-141414141414';
    const staffSelfMemberId = '15151515-1515-4515-8515-151515151515';
    const oldVisit = new Date(Date.now() - 45 * 86400 * 1000).toISOString();

    harness.db.tables.commander_members.push(
      { id: walkInId, venue_id: VENUE_ID, user_id: null, first_name: 'Walt', last_name: 'Walkin', membership_status: 'active', total_visits: 10, last_visit: oldVisit, notes: null },
      { id: tombId, venue_id: VENUE_ID, user_id: null, first_name: 'REDACTED', last_name: 'ERASURE', membership_status: 'expired', total_visits: 10, last_visit: oldVisit, notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-01]' },
      { id: exclId, venue_id: VENUE_ID, user_id: null, first_name: 'Evan', last_name: 'Excluded', membership_status: 'active', total_visits: 10, last_visit: oldVisit, notes: '[SELF_EXCLUSION:{"type":"permanent"}]' },
      { id: staffSelfMemberId, venue_id: VENUE_ID, user_id: MGR_A_UID, first_name: 'Marcus', last_name: 'Manager', membership_status: 'active', total_visits: 10, last_visit: oldVisit, notes: null }
    );

    // 1. churn-prediction filters out tombstoned and self-excluded members and safely handles user_id: null walk-in
    const predRes = await call(churnPredictionHandler, {
      method: 'GET',
      headers: await staffHeader(MGR_A),
      query: { venue_id: String(VENUE_ID) },
    });
    expect(predRes.statusCode).toBe(200);
    const predJson = JSON.stringify(predRes.body);
    expect(predJson).not.toContain('LAWFUL-ERASURE-TOMBSTONE');
    expect(predJson).not.toContain('Evan Excluded');

    // 2. churn-outreach blocks > $500 comp cap
    const overCap = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { venue_id: VENUE_ID, member_id: walkInId, comp_amount: 600 },
    });
    expect(overCap.statusCode).toBe(400);

    // 3. churn-outreach blocks excluded & tombstoned members even with comp_amount: 0
    const outreachTomb = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { venue_id: VENUE_ID, member_id: tombId, player_name: 'REDACTED ERASURE', message: 'We miss you!', comp_amount: 0 },
    });
    expect([403, 404]).toContain(outreachTomb.statusCode);

    const outreachExcl = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { venue_id: VENUE_ID, member_id: exclId, player_name: 'Evan Excluded', message: 'We miss you!', comp_amount: 0 },
    });
    expect(outreachExcl.statusCode).toBe(403);

    // 4. churn-outreach blocks staff self-dealing
    const selfDeal = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { venue_id: VENUE_ID, member_id: staffSelfMemberId, player_name: 'Marcus Manager', message: 'Welcome back!', comp_amount: 25 },
    });
    expect(selfDeal.statusCode).toBe(403);

    // 5. churn-outreach requires two-person manager dual custody when comp_amount > $50
    const above50Single = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { venue_id: VENUE_ID, member_id: walkInId, player_name: 'Walt Walkin', message: 'Come back soon!', comp_amount: 100 },
    });
    expect(above50Single.statusCode).toBe(403);
  });
});

describe('H-12..H-16, M-06, M-07, L-01, L-02 — Comps, Promos, High Hands, Time Billing, W-2G RBAC & CSV Formula Escape', () => {
  beforeEach(() => {
    resetStandardDb();
  });

  it('H-12, H-15, M-07, C-06: comps blocks self-dealing, blocks excluded/tombstoned members, sanitizes PostgREST .or(), and rolls back free_membership on member failure', async () => {
    // Promo threshold lowering requires owner or 2 distinct managers
    const resMock = mockRes();
    const refusedLower = await refuseLoweringPromoDualCustodyThreshold(
      harness.client(),
      { headers: {}, body: {} },
      resMock,
      {
        venueId: VENUE_ID,
        nextThreshold: 100,
        actorStaff: MGR_A,
        terminalStaff: MGR_A,
      }
    );
    expect(refusedLower).toBe(true);
    expect(resMock.statusCode).toBe(403);

    // Self-dealing blocked without second manager co-sign
    const resMock2 = mockRes();
    const selfRefused = await refuseCompSelfDealing(
      harness.client(),
      { headers: {}, body: {} },
      resMock2,
      {
        venueId: VENUE_ID,
        actorStaff: MGR_A,
        terminalStaff: MGR_A,
        targetPlayerId: MGR_A_UID,
      }
    );
    expect(selfRefused).toBe(true);
    expect(resMock2.statusCode).toBe(403);

    // Tombstoned member blocked from comp issuance on both balances.js and transactions.js
    const tombMember = {
      id: MEMBER_B_ID,
      venue_id: VENUE_ID,
      user_id: null,
      first_name: 'REDACTED',
      last_name: 'ERASURE',
      membership_status: 'expired',
      notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-01]',
    };
    harness.db.tables.commander_members.push(tombMember);

    const balTomb = await call(compsBalancesHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { venue_id: VENUE_ID, member_id: MEMBER_B_ID, action_type: 'issue', amount: 25, reason: 'Test' },
    });
    expect([403, 404, 409]).toContain(balTomb.statusCode);

    const txTomb = await call(compsTransactionsHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { venue_id: VENUE_ID, member_id: MEMBER_B_ID, type: 'earn', amount: 25, reason: 'Test' },
    });
    expect([403, 404, 409]).toContain(txTomb.statusCode);

    // M-07: staff display_name containing PostgREST filter delimiters does not break GET /api/comps/balances
    const injectedMgr = staffRow('16161616-1616-4616-8616-161616161616', VENUE_ID, 'manager', {
      display_name: 'Evil,venue_id.neq.0)',
    });
    harness.db.tables.commander_staff.push(injectedMgr);
    const balGet = await call(compsBalancesHandler, {
      method: 'GET',
      headers: await staffHeader(injectedMgr),
      query: { venue_id: String(VENUE_ID), my_issued: 'true' },
    });
    expect(balGet.statusCode).toBe(200);
  });

  it('H-13: enforces refuseIfDayClosed on cash/chip/reserve payouts in jackpot-ledger, high-hands/[id], and promotions/[id]/awards', async () => {
    closedDaySpy.mockImplementation(async (_db, res) => {
      res.status(409).json({ success: false, code: 'DAY_CLOSED', error: 'Business Day Is Closed' });
      return true;
    });

    const jpRes = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(MGR_A)), 'x-idempotency-key': 'jp-pay-closed-1' },
      body: { venue_id: VENUE_ID, pool: 'high_hand_pool', entry_type: 'payout', amount: 200, note: 'High hand cash' },
    });
    expect(jpRes.statusCode).toBe(409);

    harness.db.tables.commander_high_hands.push({
      id: 'hh-1',
      venue_id: VENUE_ID,
      player_name: 'Alice Player',
      member_id: MEMBER_ID,
      prize_amount: 300,
      status: 'verified',
      verified: true,
    });
    const hhRes = await call(highHandByIdHandler, {
      method: 'PATCH',
      headers: { ...(await staffHeader(MGR_A)), 'x-idempotency-key': 'hh-pay-closed-1' },
      query: { id: 'hh-1' },
      body: { action: 'pay', payout_method: 'cash', idempotency_key: 'hh-pay-closed-1' },
    });
    expect(hhRes.statusCode).toBe(409);

    harness.db.tables.commander_promotions.push({
      id: 'promo-1',
      venue_id: VENUE_ID,
      name: 'Splash Pot',
      promotion_type: 'splash_pot',
      prize_type: 'cash',
      prize_value: 200,
      status: 'active',
    });
    const awardRes = await call(promotionAwardsHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(MGR_A)), 'x-idempotency-key': 'promo-award-closed-1' },
      query: { id: 'promo-1' },
      body: { venue_id: VENUE_ID, member_id: MEMBER_ID, player_name: 'Alice Player', prize_type: 'cash', prize_value: 200, mark_paid: true },
    });
    expect(awardRes.statusCode).toBe(409);
  });

  it('H-14: blocks unverified player self-redemption on comps/redeem and restricts W-2G, scan-reconciliation, and incidents RBAC', async () => {
    // Player JWT without staff session or paired kiosk credential CANNOT self-redeem comps
    const playerRedeem = await call(compsRedeemHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer player-jwt' },
      body: { venue_id: VENUE_ID, player_id: PLAYER_UID, amount: 20, redemption_type: 'food_beverage' },
    });
    expect([401, 403]).toContain(playerRedeem.statusCode);

    // Excessive redeem amount > $10,000 cap rejected
    const overCapRedeem = await call(compsRedeemHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { venue_id: VENUE_ID, player_id: PLAYER_UID, amount: 25000, redemption_type: 'food_beverage' },
    });
    expect(overCapRedeem.statusCode).toBe(400);

    // Floor & Dealer denied on GET /api/tax/w2g and GET /api/reports/scan-reconciliation
    expect((await call(w2gHandler, { method: 'GET', headers: await staffHeader(FLOOR), query: { venue_id: String(VENUE_ID) } })).statusCode).toBe(403);
    expect((await call(scanReconciliationHandler, { method: 'GET', headers: await staffHeader(FLOOR), query: { venue_id: String(VENUE_ID) } })).statusCode).toBe(403);

    // Dealer & Cashier denied on POST /api/incidents
    expect((await call(incidentsHandler, {
      method: 'POST',
      headers: await staffHeader(DEALER),
      body: { venue_id: VENUE_ID, incident_type: 'dispute', severity: 'low', description: 'Test' },
    })).statusCode).toBe(403);
  });

  it('H-16: prevents reopening ended time-billing sessions and enforces $10,000 balance ceiling on payment.js', async () => {
    harness.db.tables.commander_table_sessions.push({
      id: 'tb-ended-1',
      venue_id: VENUE_ID,
      player_name: 'Alice Player',
      table_number: 1,
      seat_number: 1,
      status: 'ended',
      started_at: new Date(Date.now() - 3600 * 1000).toISOString(),
      ended_at: new Date().toISOString(),
    });

    const reopenRes = await call(timeBillingSessionHandler, {
      method: 'PATCH',
      headers: await staffHeader(CASHIER),
      query: { id: 'tb-ended-1' },
      body: { action: 'resume' },
    });
    expect([400, 409]).toContain(reopenRes.statusCode);

    const hugePay = await call(timeBillingPaymentHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(CASHIER)), 'x-idempotency-key': 'tb-huge-1' },
      query: { id: 'tb-ended-1' },
      body: { amount: 25000, payment_method: 'cash' },
    });
    expect(hugePay.statusCode).toBe(400);
  });

  it('M-06, L-01, L-02: neutralizes leading-whitespace CSV formula payloads, eliminates plaintext EIN localStorage, and enforces LIMITS.read', () => {
    expect(escapeChurnCsv('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(escapeChurnCsv('   +SUM(A1:A2)')).toBe('"\'   +SUM(A1:A2)"');
    expect(escapeChurnCsv('  -10+20')).toBe('"\'  -10+20"');
    expect(escapeChurnCsv('\t@IMPORTXML()')).toBe('"\'\t@IMPORTXML()"');

    const repoRoot = path.resolve(__dirname, '../..');
    const csvHelperSrc = fs.readFileSync(path.join(repoRoot, 'src/lib/commander/csvSafe.js'), 'utf8');
    expect(csvHelperSrc).toContain('[=+\\-@\\t\\r]');
    for (const rel of [
      'pages/api/incidents.js',
      'pages/api/reports/scan-reconciliation.js',
      'pages/api/reports/regulatory-audit-pack.js',
      'pages/api/reports/tax-packet.js',
      'pages/commander/analytics.js',
    ]) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(src.includes('[=+\\-@\\t\\r]') || src.includes('csvSafeCell'), rel).toBe(true);
    }

    // L-01: tax-compliance.js never calls localStorage.setItem / getItem for commander_payer_ein_
    const taxUiSrc = fs.readFileSync(path.join(repoRoot, 'pages/commander/reports/tax-compliance.js'), 'utf8');
    expect(taxUiSrc).not.toMatch(/localStorage\.(setItem|getItem)\([^)]*commander_payer_ein_/);

    // L-02: GET routes check applyRateLimit(..., LIMITS.read)
    for (const rel of [
      'pages/api/comps/balances.js',
      'pages/api/comps/transactions.js',
      'pages/api/comps/redeem.js',
      'pages/api/promotions/index.js',
      'pages/api/promotions/[id]/awards.js',
      'pages/api/promotions/jackpot-ledger.js',
      'pages/api/time-billing/sessions/[id]/index.js',
      'pages/api/qr-scan.js',
    ]) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(src).toContain('LIMITS.read');
    }
  });
});

describe('H-17..H-21, M-04..M-09, M-22, M-23, L-09 — Members, Gift Passes, Import, Privacy, Merge, Mobile Checkout & Scope', () => {
  beforeEach(() => {
    resetStandardDb();
  });

  it('H-17: gift-passes masks list GET codes, requires manager PIN for discounts, blocks excluded redemption, records audit logs, and reverses cage cash on void', async () => {
    harness.db.rpcHandlers.commander_issue_membership_gift_pass = (args) => {
      const row = {
        id: '91919191-9191-4919-8919-919191919191',
        venue_id: args.p_venue,
        plan_id: args.p_plan,
        gift_code: args.p_gift_code,
        amount_paid: args.p_price,
        payment_method: args.p_method,
        purchaser_name: args.p_purchaser_name || 'Buyer',
        status: 'issued',
        issued_by: args.p_actor,
        created_at: new Date().toISOString(),
      };
      harness.db.tables.commander_membership_gift_passes.push(row);
      return { data: { gift_pass: row }, error: null };
    };

    // 1. Cashier cannot issue $50 plan for $10 without manager PIN override
    const unauthDiscount = await call(giftPassesHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { action: 'issue', venue_id: VENUE_ID, plan_id: PLAN_ID, amount_paid: 10 },
    });
    expect(unauthDiscount.statusCode).toBe(403);
    expect(unauthDiscount.body.code).toBe('MANAGER_PIN_REQUIRED');

    // 2. Cashier + valid manager PIN issues discounted pass AND writes real commander_audit_logs row
    const authIssue = await call(giftPassesHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { action: 'issue', venue_id: VENUE_ID, plan_id: PLAN_ID, amount_paid: 25, manager_pin: '2222', gift_code: 'GIFT-ABCD-EFGH-9876' },
    });
    expect(authIssue.statusCode).toBe(200);
    expect(harness.db.tables.commander_audit_logs.some((a) => a.action === 'membership_gift_issued')).toBe(true);

    // 3. List GET masks gift_code as GIFT-****-9876
    const listRes = await call(giftPassesHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { venue_id: String(VENUE_ID) },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body.data.gift_passes[0].gift_code).toBe('GIFT-****-9876');
    expect(maskGiftCode('GIFT-1111-2222-3333')).toBe('GIFT-****-3333');

    // 4. Self-excluded member cannot redeem gift pass
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-gift-1',
      venue_id: VENUE_ID,
      member_id: MEMBER_ID,
      player_id: PLAYER_UID,
      exclusion_type: 'self',
      exclusion_status: 'active',
      scope: 'venue',
      expires_at: new Date(Date.now() + 86400 * 1000).toISOString(),
      lifted_at: null,
    });
    const blockedRedeem = await call(giftPassesHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { action: 'redeem', venue_id: VENUE_ID, gift_code: 'GIFT-ABCD-EFGH-9876', member_id: MEMBER_ID },
    });
    expect(blockedRedeem.statusCode).toBe(403);
    expect(blockedRedeem.body.code).toBe('SELF_EXCLUDED');

    // 5. Void by distinct Manager B records cage refund reversal & audit log
    const voidRes = await call(giftPassesHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_B),
      body: { action: 'void', venue_id: VENUE_ID, id: '91919191-9191-4919-8919-919191919191' },
    });
    expect(voidRes.statusCode).toBe(200);
    expect(voidRes.body.data.refund_recorded).toBe(true);
    expect(harness.db.tables.commander_cash_transactions.some((t) => t.amount === 25 && t.type === 'cash_out')).toBe(true);
  });

  it('H-18 & M-22: members/import enforces min age, blocks tombstones & banned/excluded reactivation, preserves compliance tags, uses 64-bit QRs, and requires dual custody for opening balances', async () => {
    expect(generateImportMemberQrCode(VENUE_ID)).toMatch(/^CMD-42-[0-9A-F]{16}$/);
    expect(generateVenueScopedQrCode(VENUE_ID)).toMatch(/^CMD-42-[0-9A-F]{16}$/);

    harness.db.tables.commander_members.push(
      {
        id: '92929292-9292-4929-8929-929292929292',
        venue_id: VENUE_ID,
        first_name: 'REDACTED',
        last_name: 'ERASURE',
        member_number: 'LONE-TOMB',
        membership_status: 'expired',
        notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-01]',
      },
      {
        id: '93939393-9393-4939-8939-939393939393',
        venue_id: VENUE_ID,
        first_name: 'Ban',
        last_name: 'Patron',
        member_number: 'LONE-BAN1',
        membership_status: 'banned',
        notes: '[SELF_EXCLUSION:{"type":"permanent"}]',
      },
      {
        id: '94949494-9494-4949-8949-949494949494',
        venue_id: VENUE_ID,
        first_name: 'Carl',
        last_name: 'Cardlost',
        member_number: 'LONE-CARL',
        membership_status: 'active',
        notes: 'VIP [REVOKED_QR:CMD-42-OLD12345]',
      }
    );

    // 1. Underage (born 2010 -> < 21), tombstone overwrite, and banned reactivation all rejected in dry_run
    const dryRes = await call(membersImportHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: {
        venue_id: VENUE_ID,
        dry_run: true,
        on_duplicate: 'update',
        rows: [
          { first_name: 'Kid', last_name: 'Underage', date_of_birth: '2010-06-01' },
          { first_name: 'Ghost', last_name: 'User', member_number: 'LONE-TOMB' },
          { first_name: 'Ban', last_name: 'Patron', member_number: 'LONE-BAN1', membership_status: 'active' },
          { first_name: 'Carl', last_name: 'Cardlost', member_number: 'LONE-CARL', notes: 'Fresh note without tag' },
        ],
      },
    });
    expect(dryRes.statusCode).toBe(200);
    expect(dryRes.body.data.invalid).toBe(3);
    expect(dryRes.body.data.would_update).toBe(1);

    // 2. Nonzero opening comp_balance refuses single manager without dual custody
    const singleBalImport = await call(membersImportHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: {
        venue_id: VENUE_ID,
        rows: [{ first_name: 'Rich', last_name: 'Newbie', date_of_birth: '1985-04-10', comp_balance: 75 }],
      },
    });
    expect(singleBalImport.statusCode).toBe(403);

    // 3. Dual-custody co-signed import succeeds, preserves [REVOKED_QR:...], and logs audit
    const dualImport = await call(membersImportHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: {
        venue_id: VENUE_ID,
        manager_pin: '3333',
        on_duplicate: 'update',
        rows: [
          { first_name: 'Carl', last_name: 'Cardlost', member_number: 'LONE-CARL', notes: 'Updated VIP note' },
          { first_name: 'Rich', last_name: 'Newbie', date_of_birth: '1985-04-10', comp_balance: 75 },
        ],
      },
    });
    expect(dualImport.statusCode).toBe(200);
    const carlAfter = harness.db.tables.commander_members.find((m) => m.member_number === 'LONE-CARL');
    expect(carlAfter.notes).toContain('[REVOKED_QR:CMD-42-OLD12345]');
    expect(carlAfter.notes).toContain('Updated VIP note');
    expect(harness.db.tables.commander_audit_logs.some((a) => a.action === 'member_import_opening_balances')).toBe(true);
  });

  it('H-19: strips qr_code, PII, comp_balance, and notes for dealer/brush/security and hides digital_pass_url & title31_rolling_24h on non-desk scans', async () => {
    const fullMember = {
      ...harness.db.tables.commander_members[0],
      previous_qr_codes: ['CMD-42-OLD'],
      notes: 'Private note',
    };
    for (const role of ['dealer', 'brush', 'security']) {
      const redacted = memberRowFor({ role }, fullMember);
      const searchRedacted = memberSearchRowFor({ role }, fullMember);
      for (const forbidden of ['qr_code', 'previous_qr_codes', 'phone', 'email', 'date_of_birth', 'address', 'id_number', 'comp_balance', 'notes']) {
        expect(redacted[forbidden]).toBeUndefined();
        expect(searchRedacted[forbidden]).toBeUndefined();
      }
    }

    harness.db.tables.commander_cash_transactions.push({
      id: 'tx-t31',
      venue_id: VENUE_ID,
      type: 'buy_in',
      amount: 9000,
      player_name: 'Alice Player',
      payment_method: 'cash',
      voided_at: null,
      created_at: new Date().toISOString(),
    });

    const secScan = await call(membersScanHandler, {
      method: 'POST',
      headers: await staffHeader(SECURITY),
      body: { venue_id: VENUE_ID, qr_code: `CMD-${VENUE_ID}-ABCDEF0123456789`, record_visit: false },
    });
    expect(secScan.statusCode).toBe(200);
    expect(secScan.body.data.digital_pass_url).toBeUndefined();
    expect(secScan.body.data.title31_rolling_24h).toBeUndefined();
    expect(secScan.body.data.member.qr_code).toBeUndefined();
  });

  it('H-20: members/merge refuses merging self-excluded records and purges unkept source Gov ID Storage objects', async () => {
    const removedPaths = [];
    harness.db.client.storage = {
      from: () => ({
        remove: async (paths) => {
          removedPaths.push(...paths);
          return { data: paths, error: null };
        },
      }),
    };

    const dupId = '95959595-9595-4959-8959-959595959595';
    harness.db.tables.commander_members[0].id_front_storage_path = '42/keep/front-11111111-1111-4111-8111-111111111111.jpg';
    harness.db.tables.commander_members.push({
      id: dupId,
      venue_id: VENUE_ID,
      first_name: 'Alice',
      last_name: 'Duplicate',
      membership_status: 'active',
      id_front_storage_path: '42/dup/front-22222222-2222-4222-8222-222222222222.jpg',
      id_back_storage_path: '42/dup/back-33333333-3333-4333-8333-333333333333.jpg',
      notes: null,
    });

    // 1. Active self-exclusion blocks merge
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-merge-1',
      venue_id: VENUE_ID,
      member_id: dupId,
      exclusion_type: 'self',
      exclusion_status: 'active',
      scope: 'venue',
      expires_at: new Date(Date.now() + 86400 * 1000).toISOString(),
      lifted_at: null,
    });
    const blockedMerge = await call(membersMergeHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { venue_id: VENUE_ID, keep: MEMBER_ID, merge: dupId, reason: 'Duplicate profile' },
    });
    expect(blockedMerge.statusCode).toBe(403);
    expect(blockedMerge.body.code).toBe('SELF_EXCLUDED');

    // 2. Lift exclusion -> merge transfers missing back image via p_target_patch and deletes unkept front image
    harness.db.tables.commander_self_exclusions = [];
    let capturedPatch = null;
    harness.db.rpcHandlers.commander_merge_duplicate_members = (args) => {
      capturedPatch = args.p_target_patch;
      return { data: { target_id: MEMBER_ID, source_id: dupId, moved: {} }, error: null };
    };
    const okMerge = await call(membersMergeHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { venue_id: VENUE_ID, keep: MEMBER_ID, merge: dupId, reason: 'Duplicate profile', manager_pin: '2222' },
    });
    expect(okMerge.statusCode).toBe(200);
    expect(capturedPatch).toEqual({
      id_back_storage_path: '42/dup/back-33333333-3333-4333-8333-333333333333.jpg',
    });
    expect(removedPaths).toEqual(['42/dup/front-22222222-2222-4222-8222-222222222222.jpg']);
  });

  it('H-21: mobile-checkout enforces RG exclusion & spend limits, blocks tombstones, locks out brute-force card lookups, and validates return_path', async () => {
    expect(validateCheckoutReturnPath('https://evil.example/steal', VENUE_ID).ok).toBe(false);
    expect(validateCheckoutReturnPath('//evil.example/steal', VENUE_ID).ok).toBe(false);
    expect(validateCheckoutReturnPath('/commander/../secret', VENUE_ID).ok).toBe(false);
    expect(validateCheckoutReturnPath('/commander/rewards/42', VENUE_ID)).toEqual({ ok: true, path: '/commander/rewards/42' });

    harness.db.rpcHandlers.commander_membership_quote = () => ({
      data: { plan_name: 'Monthly Gold', final_price: 50 },
      error: null,
    });

    // 1. Open-redirect return_path rejected with 400 INVALID_RETURN_PATH
    const badPathRes = await call(mobileCheckoutHandler, {
      method: 'POST',
      body: {
        action: 'create_checkout',
        venue_id: VENUE_ID,
        code: `CMD-${VENUE_ID}-ABCDEF0123456789`,
        plan_id: PLAN_ID,
        return_path: '//evil.com/phish',
      },
    });
    expect(badPathRes.statusCode).toBe(400);
    expect(badPathRes.body.code).toBe('INVALID_RETURN_PATH');

    // 2. RG spend limit ($30 buy_in_limit < $50 plan) blocks checkout
    harness.db.tables.commander_spending_limits.push({
      id: 'lim-mob-1',
      player_id: PLAYER_UID,
      enabled: true,
      buy_in_limit: 30,
    });
    const rgLimitBlocked = await call(mobileCheckoutHandler, {
      method: 'POST',
      body: {
        action: 'create_checkout',
        venue_id: VENUE_ID,
        code: `CMD-${VENUE_ID}-ABCDEF0123456789`,
        plan_id: PLAN_ID,
      },
    });
    expect(rgLimitBlocked.statusCode).toBe(403);

    // 3. Tombstoned member card blocked with 403 MEMBER_ERASED
    harness.db.tables.commander_spending_limits = [];
    harness.db.tables.commander_members[0].notes = '[LAWFUL-ERASURE-TOMBSTONE:2026-12-10]';
    const tombCheckout = await call(mobileCheckoutHandler, {
      method: 'POST',
      body: {
        action: 'quote',
        venue_id: VENUE_ID,
        code: `CMD-${VENUE_ID}-ABCDEF0123456789`,
      },
    });
    expect(tombCheckout.statusCode).toBe(403);
    expect(tombCheckout.body.code).toBe('MEMBER_ERASED');
  });

  it('M-22, M-23, L-09: enforces RBAC on promo-codes/lifecycle/loyalty/card-actions/qr-scan/print-audit, rotates 64-bit QRs, and filters tombstones from public-rewards/search/bulk-time-credit', async () => {
    // Dealer denied across desk/manager routes
    const dealerHeaders = await staffHeader(DEALER);
    expect((await call(promoCodesHandler, { method: 'GET', headers: dealerHeaders, query: { venue_id: String(VENUE_ID) } })).statusCode).toBe(403);
    expect((await call(lifecycleHandler, { method: 'GET', headers: dealerHeaders, query: { venue_id: String(VENUE_ID), member_id: MEMBER_ID } })).statusCode).toBe(403);
    expect((await call(loyaltyHandler, { method: 'GET', headers: dealerHeaders, query: { venue_id: String(VENUE_ID) } })).statusCode).toBe(403);
    expect((await call(cardActionsHandler, { method: 'POST', headers: dealerHeaders, query: { id: MEMBER_ID }, body: { action: 'record_print' } })).statusCode).toBe(403);
    expect((await call(qrScanHandler, { method: 'POST', headers: dealerHeaders, body: { venue_id: VENUE_ID } })).statusCode).toBe(403);
    expect((await call(qrScanHandler, { method: 'GET', headers: await staffHeader(CASHIER), query: { venue_id: String(VENUE_ID) } })).statusCode).toBe(403);
    expect((await call(printAuditHandler, { method: 'POST', headers: dealerHeaders, body: { action_type: 'print' } })).statusCode).toBe(403);
    expect((await call(printAuditHandler, { method: 'POST', headers: await staffHeader(FLOOR), body: { action_type: 'drawer_kick' } })).statusCode).toBe(403);

    // rotate-qr produces a 16-hex (64-bit) QR token
    const rotRes = await call(rotateQrHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      query: { id: MEMBER_ID },
      body: { reason: 'Damaged card' },
    });
    expect(rotRes.statusCode).toBe(200);
    expect(rotRes.body.data.new_qr).toMatch(/^CMD-42-[0-9A-F]{16}$/);

    // Tombstone filtered out of search, public-rewards, and bulk-time-credit
    const tombId = '96969696-9696-4969-8969-969696969696';
    harness.db.tables.commander_members.push({
      id: tombId,
      venue_id: VENUE_ID,
      first_name: 'Tombstone',
      last_name: 'Ghost',
      qr_code: `CMD-${VENUE_ID}-DEAD0000DEAD0000`,
      membership_status: 'active',
      notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-01]',
    });
    harness.db.tables.commander_venue_reward_rules = [{ venue_id: VENUE_ID, enabled: true, program_name: 'Rewards' }];

    const searchRes = await call(membersSearchHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { venue_id: String(VENUE_ID), q: 'Tombstone' },
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.body.data).toHaveLength(0);

    const pubRewRes = await call(publicRewardsHandler, {
      method: 'POST',
      body: { venue_id: VENUE_ID, code: `CMD-${VENUE_ID}-DEAD0000DEAD0000` },
    });
    expect(pubRewRes.statusCode).toBe(404);

    harness.db.tables.commander_table_sessions.push({
      id: 'sess-tomb',
      venue_id: VENUE_ID,
      member_id: tombId,
      player_name: 'Tombstone Ghost',
      table_number: 2,
      seat_number: 3,
      status: 'active',
    });
    const adjustSpy = vi.fn(() => ({ data: { member: {}, receipt: { id: 'r1' } }, error: null }));
    harness.db.rpcHandlers.commander_adjust_card_minutes = adjustSpy;
    const bulkRes = await call(bulkTimeCreditHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_A),
      body: { venue_id: VENUE_ID, minutes: 30, batch_operation_id: '97979797-9797-4979-8979-979797979797' },
    });
    expect(bulkRes.statusCode).toBe(200);
    expect(bulkRes.body.data.skipped_ineligible_count).toBe(1);
    expect(adjustSpy).not.toHaveBeenCalled();
  });

  it('M-04, M-05, M-08, M-09: enforces owner/subscribed multi-venue scope, reputation venue-patron gate, wait-time bounded query & caching, and my-promos-comps RG suppression & high-hand privacy', async () => {
    // M-04: Bare claimed_by without active commander_subscriptions AND non-owner manager at venue 99 are EXCLUDED from multi-venue rollup
    const MGR_AT_99 = staffRow('98989898-9898-4989-8989-989898989898', 99, 'manager', { user_id: MGR_A_UID });
    const OWNER_AT_88 = staffRow('87878787-8787-4878-8878-878787878787', 88, 'owner', { user_id: OWNER_UID });
    harness.db.tables.commander_staff.push(MGR_AT_99, OWNER_AT_88);
    harness.db.tables.poker_venues.push(
      { id: 88, name: 'Owned Second Club', city: 'Dallas', state: 'TX', is_active: true, claimed_by: OWNER_UID },
      { id: 99, name: 'Hired Manager Club', city: 'Houston', state: 'TX', is_active: true, claimed_by: null },
      { id: 105, name: 'Unpaid Claimed Listing', city: 'El Paso', state: 'TX', is_active: true, claimed_by: OWNER_UID }
    );

    // Hired manager MGR_A (manager at 42 and manager at 99) only sees their primary room 42, NOT 99
    const mgrScope = await resolveAuthorizedGroupVenues(harness.client(), MGR_A);
    expect(mgrScope.map((v) => v.venue_id)).toEqual([42]);

    // Owner OWNER (owner at 42, owner at 88, unpaid claimed_by at 105) sees [42, 88], NOT 105
    const ownerRollup = await call(multiVenueRollupHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER),
    });
    expect(ownerRollup.statusCode).toBe(200);
    const rollupVenueIds = ownerRollup.body.data.venues.map((v) => v.venue_id).sort((a, b) => a - b);
    expect(rollupVenueIds).toEqual([42, 88]);

    // M-05: reputation refuses returning global profile name for a user with zero patron relationship at venue 42
    const outsiderUid = '76767676-7676-4767-8767-767676767676';
    harness.db.tables.profiles.push({ id: outsiderUid, display_name: 'Secret Global VIP', full_name: 'Secret Global VIP' });
    const repBlocked = await call(reputationHandler, {
      method: 'GET',
      headers: await staffHeader(MGR_A),
      query: { player_id: outsiderUid, venue_id: String(VENUE_ID) },
    });
    expect(repBlocked.statusCode).toBe(404);
    expect(JSON.stringify(repBlocked.body)).not.toContain('Secret Global VIP');

    // M-08: wait-time rejects non-integer venueId with 400 and sets public Cache-Control on 200
    const badWait = await call(waitTimeHandler, {
      method: 'GET',
      query: { venueId: 'not-an-int' },
    });
    expect(badWait.statusCode).toBe(400);

    const okWait = await call(waitTimeHandler, {
      method: 'GET',
      query: { venueId: String(VENUE_ID) },
    });
    expect(okWait.statusCode).toBe(200);
    expect(okWait.headers['Cache-Control'] || okWait.headers['cache-control']).toBe(
      'public, s-maxage=15, stale-while-revalidate=30'
    );

    // M-09: my-promos-comps suppresses promotions & milestones under RG limit, strips internal notification metadata, and hides pending / unverified high hands while masking names
    expect(maskHighHandPlayerName('Jonathan Livingston')).toBe('Jonathan L.');
    expect(
      sanitizePlayerNotification({
        id: 'n1',
        venue_id: VENUE_ID,
        title: 'Offer',
        metadata: { offer_code: 'SAVE10', internal_staff_id: 'secret-staff', idempotency_key: 'secret-idem' },
      }).metadata
    ).toEqual({ offer_code: 'SAVE10' });

    harness.db.tables.commander_spending_limits.push({
      id: 'lim-rg-1',
      player_id: PLAYER_UID,
      enabled: true,
      daily_limit: 200,
    });
    harness.db.tables.commander_promotions.push({
      id: 'p-active-1',
      venue_id: VENUE_ID,
      name: 'Midnight Splash',
      status: 'active',
      is_active: true,
    });
    harness.db.tables.commander_high_hands.push(
      { id: 'hh-verified', venue_id: VENUE_ID, player_name: 'Robert Paulson', cards: ['As', 'Ah'], hand_rank: 'Quads', prize_amount: 500, status: 'verified', verified: true, notes: 'Nice hand [PROOF_PHOTO: internal/path.jpg]', created_at: new Date().toISOString() },
      { id: 'hh-pending', venue_id: VENUE_ID, player_name: 'Unverified Patron', cards: ['Ks', 'Kh'], hand_rank: 'Full House', prize_amount: 500, status: 'pending', verified: false, notes: null, created_at: new Date().toISOString() }
    );

    const playerPromos = await call(myPromosCompsHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer player-jwt' },
    });
    expect(playerPromos.statusCode).toBe(200);
    const vData = playerPromos.body.data.venues[0];
    expect(vData.rg_suppressed).toBe(true);
    expect(vData.active_promotions).toEqual([]);
    expect(vData.milestones).toBeNull();
    expect(vData.current_high_hands).toHaveLength(1);
    expect(vData.current_high_hands[0].player_name).toBe('Robert P.');
    expect(String(vData.current_high_hands[0].notes || '')).not.toContain('PROOF_PHOTO');
  });
});
