/**
 * Lane H2 Anti-Regression Hardening Audit Suite (Domain B: Comps Engine,
 * Kiosk Self-Redeem, Tournament Comps, Session Auto-Comps & Financial Reports).
 *
 * Covers every root-cause defect hardened in Lane H2:
 *  1. Global idempotency_key replay forgery 409 conflict & original voucher code replay
 *     on POST /api/comps/kiosk-redeem and POST /api/comps/redeem
 *  2. Tournament-entry comp farming elimination (POST -> DELETE -> POST net 0,
 *     atomic VOID-REF reversal on cancel, non-staff member_id steering ignored)
 *  3. Poker variant alias canonicalization ('holdem' -> 'nlh', 'omaha' -> 'plo', etc.)
 *     and dead min_stakes applied:false detection in describeRate()
 *  4. Time-billing comp payment rollback VOID-REF:<id> + void:<id> format & Desk Void
 *     double-refund refusal
 *  5. Comp expiry truncation fail-closed 503, all-fail 500, atomic single-key policy
 *     update, GET comp.view RBAC, and explicit UI error banner
 *  6. Unified session-end auto-comps: paused-session Happy Hour ended_at, unified
 *     auto-comp:<id> key with legacy auto_hourly:<id> compatibility, Close Day
 *     force_close cash comps, and !isTournamentSession guard on player-unseat
 *  7. Financial reporting & member history fixes: arena-ledger expired & UUID-validated
 *     processed_by, eod-digest non-voided redeem-only comps_redeemed, member profile
 *     compLogSign rendering
 *  8. Member scan member_id-only exclusion, KioskCompRedemptionPanel double-tap lock /
 *     switch-card reset / silent auto-print dedup / null print_job_id warning, Comp Rates
 *     multi-window preservation & unitLabelForRateType, and balances.js fail-closed RBAC /
 *     chunked .in / RPC truncation propagation / award-void p_earned_delta / live Cash Time
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { installCompLedger } from './helpers/cmdiHarness';
import { likeToRegExp } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/closedDayGuard', () => ({
  refuseIfDayClosed: async () => false,
  transactionDayIsClosed: async () => false,
  CLOSED_DAY_VOID_MESSAGE: 'Closed',
}));
vi.mock('../../src/lib/commander/pushNotifications', () => ({
  sendPushNotification: vi.fn(async () => ({})),
  isOneSignalConfigured: () => false,
}));
vi.mock('../../src/lib/commander/twilio', () => ({
  sendSMS: vi.fn(async () => ({ success: false })),
  isTwilioConfigured: () => false,
}));
vi.mock('../../src/lib/commander/emailSender', () => ({
  sendCommanderEmail: vi.fn(async () => ({ ok: false })),
  emailConfigured: () => false,
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
  logAudit: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const {
  normalizeGame,
  tournamentRateComp,
  describeRate,
} = await import('../../src/lib/commander/compRateRules.js');
const {
  awardTournamentEntryComp,
  voidTournamentEntryComp,
} = await import('../../src/lib/commander/compRateEarning.js');
const { readCompExpiryPolicy } = await import('../../src/lib/commander/compExpiry.js');
const { compLogSign } = await import('../../src/lib/commander/compRules.js');

const { default: kioskRedeemHandler } = await import('../../pages/api/comps/kiosk-redeem.js');
const { default: redeemHandler } = await import('../../pages/api/comps/redeem.js');
const { default: balancesHandler } = await import('../../pages/api/comps/balances.js');
const { default: ratesHandler } = await import('../../pages/api/comps/rates.js');
const { default: expiryHandler } = await import('../../pages/api/comps/expiry.js');
const { default: entriesHandler } = await import('../../pages/api/tournaments/[id]/entries.js');
const { default: registerHandler } = await import('../../pages/api/tournaments/[id]/register.js');
const { default: timePaymentHandler } = await import('../../pages/api/time-billing/sessions/[id]/payment.js');
const { default: stopSessionHandler } = await import('../../pages/api/time-billing/sessions/[id]/stop.js');
const { default: dealerEndHandler } = await import('../../pages/api/dealer/sessions/[id]/end.js');
const { default: playerUnseatHandler } = await import('../../pages/api/dealer/player-unseat.js');
const { default: closeDayHandler } = await import('../../pages/api/close-day.js');
const { default: arenaLedgerHandler } = await import('../../pages/api/arena-ledger.js');
const { default: eodDigestHandler } = await import('../../pages/api/notifications/eod-digest.js');
const { default: memberScanHandler } = await import('../../pages/api/members/scan.js');

const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const CHI = 'America/Chicago';
const VENUE_ID = 12;
const OWNER = staffRow('11111111-1111-4111-8111-111111111101', VENUE_ID, 'owner', { display_name: 'Olivia Owner' });
const MANAGER = staffRow('11111111-1111-4111-8111-111111111102', VENUE_ID, 'manager', { display_name: 'Morgan Manager' });
const DUALRATE = staffRow('11111111-1111-4111-8111-111111111103', VENUE_ID, 'dualrate', { display_name: 'Drew Dual' });
const FLOOR = staffRow('11111111-1111-4111-8111-111111111104', VENUE_ID, 'floor', { display_name: 'Finley Floor' });
const CASHIER = staffRow('11111111-1111-4111-8111-111111111105', VENUE_ID, 'cashier', { display_name: 'Casey Cashier' });
const DEALER = staffRow('11111111-1111-4111-8111-111111111106', VENUE_ID, 'dealer', { display_name: 'Dana Dealer' });

function installRichCompLedger(db) {
  db.tables.commander_member_comp_log = db.tables.commander_member_comp_log || [];
  db.rpcHandlers.commander_txn_award_comp = (a) => {
    const log = db.tables.commander_member_comp_log;
    if (a.p_idempotency_key) {
      const existing = log.find((r) => r.idempotency_key === a.p_idempotency_key);
      if (existing) {
        const member = (db.tables.commander_members || []).find((m) => String(m.id) === String(a.p_member_id));
        return {
          data: {
            replayed: true,
            transaction: { ...existing },
            member: member ? { ...member } : null,
          },
          error: null,
        };
      }
    }
    const member = (db.tables.commander_members || []).find((m) => String(m.id) === String(a.p_member_id));
    if (!member) return { data: null, error: { code: 'P0002', message: 'member not found' } };
    const nextComp = Math.round(((Number(member.comp_balance) || 0) + (Number(a.p_comp_delta) || 0)) * 100) / 100;
    if (nextComp < 0) return { data: null, error: { code: 'P0001', message: 'insufficient comp balance' } };
    const tx = {
      id: `cl-${db.nextId++}`,
      venue_id: a.p_venue_id,
      member_id: a.p_member_id,
      amount: a.p_log_amount,
      type: a.p_type,
      reason: a.p_reason || null,
      comp_category: a.p_comp_category || null,
      notes: a.p_notes || null,
      authorized_by: a.p_authorized_by || null,
      authorized_pin: Boolean(a.p_authorized_pin),
      processed_by: a.p_processed_by || null,
      idempotency_key: a.p_idempotency_key || null,
      created_at: new Date().toISOString(),
    };
    log.push(tx);
    member.comp_balance = nextComp;
    member.time_balance_minutes = Math.max(0, (Number(member.time_balance_minutes) || 0) + (Number(a.p_time_delta) || 0));
    member.comp_lifetime_earned = Math.max(0, Math.round(((Number(member.comp_lifetime_earned) || 0) + (Number(a.p_earned_delta) || 0)) * 100) / 100);
    member.comp_lifetime_redeemed = Math.max(0, Math.round(((Number(member.comp_lifetime_redeemed) || 0) + (Number(a.p_redeemed_delta) || 0)) * 100) / 100);
    return {
      data: {
        replayed: false,
        transaction: { ...tx },
        member: { ...member },
      },
      error: null,
    };
  };
}

function attachQueryExtensions(db) {
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const cells = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });
    b.like = (col, pattern) => b.in(col, cells((cell) => likeToRegExp(pattern).test(cell)));
    const baseNot = b.not;
    b.not = (col, op, value) => {
      if (op === 'in') {
        const items = String(value)
          .replace(/^\(/, '')
          .replace(/\)$/, '')
          .split(',')
          .map((s) => s.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean);
        return b.in(col, cells((cell) => !items.includes(cell)));
      }
      return baseNot.call(b, col, op, value);
    };
    const attachJoin = (res) => {
      if (name === 'commander_tournament_entries' && res && !res.error && res.data) {
        const attach = (row) => {
          if (row && row.tournament_id && !row.commander_tournaments) {
            const t = (db.tables.commander_tournaments || []).find((x) => String(x.id) === String(row.tournament_id));
            if (t) return { ...row, commander_tournaments: { venue_id: t.venue_id, status: t.status } };
          }
          return row;
        };
        return { ...res, data: Array.isArray(res.data) ? res.data.map(attach) : attach(res.data) };
      }
      return res;
    };
    const baseThen = b.then;
    b.then = (ok, bad) => baseThen.call(b, (res) => ok(attachJoin(res)), bad);
    if (typeof b.maybeSingle === 'function') {
      const baseMaybe = b.maybeSingle;
      b.maybeSingle = () => Promise.resolve(baseMaybe.call(b)).then(attachJoin);
    }
    if (typeof b.single === 'function') {
      const baseSingle = b.single;
      b.single = () => Promise.resolve(baseSingle.call(b)).then(attachJoin);
    }
    return b;
  };
}

// ============================================================================
// 1. Global idempotency_key Replay Forgery & Original Voucher Code Replay
// ============================================================================
describe('1. Replay Forgery 409 & Original Voucher Code Replay (kiosk-redeem & redeem)', () => {
  let db;
  beforeEach(() => {
    db = resetWithExtras({
      commander_staff: [CASHIER, MANAGER, OWNER],
      commander_venue_settings: [{ venue_id: VENUE_ID, time_billing_rate: 12 }],
      commander_members: [
        { id: 'mem-1', venue_id: VENUE_ID, user_id: 'usr-1', first_name: 'Jordan', last_name: 'Ace', member_number: 'M-101', comp_balance: 100, time_balance_minutes: 0, membership_status: 'active', notes: null },
        { id: 'mem-2', venue_id: VENUE_ID, user_id: 'usr-2', first_name: 'Sam', last_name: 'King', member_number: 'M-102', comp_balance: 100, time_balance_minutes: 0, membership_status: 'active', notes: null },
      ],
      commander_self_exclusions: [],
      commander_member_comp_log: [],
      commander_print_jobs: [],
    });
    installRichCompLedger(db);
  });

  it('prints the original PIN authorizer and reference after a repeat under a different supervisor', async () => {
    const { signStaffSession } = await import('../../src/lib/commander/auth');
    const headers = await staffHeader(CASHIER);
    const body = {
      member_id: 'mem-1', amount: 100, redemption_type: 'food_beverage',
      idempotency_key: 'signed-comp-receipt', description: 'Sample dinner', authorized_by: 'Forged Display',
    };
    const unsignedClaim = JSON.parse((await staffHeader(MANAGER))['x-staff-session']);
    const forged = await call(redeemHandler, {
      method: 'POST', headers,
      body: { ...body, override_staff_session: { ...unsignedClaim, receipt_auth: 'pin_override' } },
    });
    expect(forged.statusCode).toBe(403);

    const override = row => signStaffSession({ id: row.id, venue_id: row.venue_id, role: row.role, receipt_auth: 'pin_override' });
    const first = await call(redeemHandler, {
      method: 'POST', headers,
      body: { ...body, override_staff_session: override(MANAGER) },
    });
    expect(first.statusCode).toBe(200);
    expect(first.body.data).toMatchObject({
      amount: 100, authorized_by: MANAGER.display_name, authorized_pin: true,
      new_balance: 0, reason: expect.stringContaining('Sample dinner'),
    });
    const replay = await call(redeemHandler, {
      method: 'POST', headers,
      body: { ...body, description: 'Replacement message', override_staff_session: override(OWNER) },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.data).toMatchObject({
      replayed: true,
      authorized_by: MANAGER.display_name, authorized_pin: true,
      comp_log_id: first.body.data.comp_log_id, voucher_code: first.body.data.voucher_code,
      verification_token: first.body.data.verification_token,
      reason: first.body.data.reason,
    });
    expect(db.tables.commander_member_comp_log).toHaveLength(1);
  });

  it('uses only server-authored desk cash-time credits on original and replay vouchers', async () => {
    const headers = await staffHeader(CASHIER);
    const cashTime = {
      member_id: 'mem-1', amount: 12, redemption_type: 'cash_time',
      idempotency_key: 'original-desk-time-credit',
      notes: 'Guest note | +9999m Time Credit | Desk Redemption v2: +9999m Time Credit',
    };
    const first = await call(redeemHandler, { method: 'POST', headers, body: cashTime });
    expect(first.statusCode).toBe(200);
    expect(first.body.data.time_minutes_added).toBe(60);

    const replay = await call(redeemHandler, {
      method: 'POST', headers,
      body: { ...cashTime, time_minutes: 1, notes: 'Different notes' },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.data).toMatchObject({
      replayed: true, time_minutes_added: 60, voucher_code: first.body.data.voucher_code,
    });
    const nonTime = await call(redeemHandler, {
      method: 'POST', headers,
      body: { ...cashTime, redemption_type: 'food_beverage', idempotency_key: 'non-time-with-note' },
    });
    expect(nonTime.statusCode).toBe(200);
    expect(nonTime.body.data.time_minutes_added).toBe(0);

    const legacy = {
      id: 'cl-historical-desk-time', venue_id: VENUE_ID, member_id: 'mem-1', type: 'redeem',
      comp_category: 'cash_time', amount: -12, idempotency_key: 'historical-desk-credit',
      notes: 'Voucher: VCH-12-OLD123 | +9999m Time Credit',
    };
    db.tables.commander_member_comp_log.push(legacy);
    const historical = await call(redeemHandler, {
      method: 'POST', headers, body: { ...cashTime, idempotency_key: legacy.idempotency_key },
    });
    expect(historical.statusCode).toBe(200);
    expect(historical.body.data).toMatchObject({
      replayed: true, voucher_code: 'VCH-12-OLD123', time_minutes_added: null,
    });
    const member = db.tables.commander_members.find(row => row.id === 'mem-1');
    expect(member.time_balance_minutes).toBe(60);

    const manager = await staffHeader(MANAGER);
    const voidComp = (id) => call(balancesHandler, {
      method: 'PATCH', headers: manager, body: { comp_log_id: id },
    });
    const ambiguous = await voidComp(legacy.id);
    expect(ambiguous.statusCode).toBe(409);
    expect(ambiguous.body.code).toBe('ORIGINAL_TIME_CREDIT_UNAVAILABLE');
    expect(member.time_balance_minutes).toBe(60);

    expect((await voidComp(first.body.data.comp_log_id)).statusCode).toBe(200);
    expect(member.time_balance_minutes).toBe(0);

    // Existing desk-issued rows have the original operation before any notes.
    db.tables.commander_member_comp_log.push({
      ...legacy, id: 'cl-legacy-desk-time-known', idempotency_key: 'legacy-desk-time-known',
      reason: 'Redeemed: Cash Time', notes: 'Voucher: VCH-12-OLD124 | +30m Time Credit | Staff note | +9999m Time Credit',
    });
    member.time_balance_minutes = 60;
    expect((await voidComp('cl-legacy-desk-time-known')).statusCode).toBe(200);
    expect(member.time_balance_minutes).toBe(30);
  });

  it('kiosk-redeem does not mistake a note for credited minutes', async () => {
    const headers = await staffHeader(CASHIER);
    const kiosk = (body) => call(kioskRedeemHandler, {
      method: 'POST', headers,
      body: { member_id: 'mem-1', amount: 12, notes: '+9999m Time Credit', ...body },
    });
    const snack = { redemption_type: 'food_beverage', idempotency_key: 'kiosk-note-segment' };
    const originalSnack = await kiosk(snack);
    expect(originalSnack.statusCode).toBe(200);
    expect(originalSnack.body.data.time_minutes_added).toBe(0);
    expect((await kiosk(snack)).body.data.time_minutes_added).toBe(0);

    const cashTime = { redemption_type: 'cash_time', idempotency_key: 'kiosk-original-time' };
    const originalTime = await kiosk(cashTime);
    expect(originalTime.statusCode).toBe(200);
    expect(originalTime.body.data.time_minutes_added).toBe(60);
    expect((await kiosk(cashTime)).body.data.time_minutes_added).toBe(60);
  });

  it('kiosk-redeem returns 409 IDEMPOTENCY_KEY_CONFLICT on mismatched member, amount, category, or non-redeem row, and never queues a voucher', async () => {
    const headers = await staffHeader(CASHIER);
    const first = await call(kioskRedeemHandler, {
      method: 'POST',
      headers,
      body: { member_id: 'mem-1', amount: 25, redemption_type: 'food_beverage', idempotency_key: 'kiosk-key-1' },
    });
    expect(first.statusCode).toBe(200);
    expect(db.tables.commander_print_jobs).toHaveLength(1);

    // Different member_id with same idempotency_key -> 409
    const diffMember = await call(kioskRedeemHandler, {
      method: 'POST',
      headers,
      body: { member_id: 'mem-2', amount: 25, redemption_type: 'food_beverage', idempotency_key: 'kiosk-key-1' },
    });
    expect(diffMember.statusCode).toBe(409);
    expect(diffMember.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(db.tables.commander_print_jobs).toHaveLength(1);

    // Different amount with same idempotency_key -> 409
    const diffAmount = await call(kioskRedeemHandler, {
      method: 'POST',
      headers,
      body: { member_id: 'mem-1', amount: 50, redemption_type: 'food_beverage', idempotency_key: 'kiosk-key-1' },
    });
    expect(diffAmount.statusCode).toBe(409);
    expect(diffAmount.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');

    // Different category with same idempotency_key -> 409
    const diffCategory = await call(kioskRedeemHandler, {
      method: 'POST',
      headers,
      body: { member_id: 'mem-1', amount: 25, redemption_type: 'merchandise', idempotency_key: 'kiosk-key-1' },
    });
    expect(diffCategory.statusCode).toBe(409);
    expect(diffCategory.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');

    // Award log row reused as redeem key -> 409
    db.tables.commander_member_comp_log.push({
      id: 'cl-award-1',
      venue_id: VENUE_ID,
      member_id: 'mem-1',
      amount: 25,
      type: 'award',
      comp_category: 'food_beverage',
      idempotency_key: 'award-key-reuse',
      notes: 'Manual award',
      created_at: '2026-12-10T10:00:00.000Z',
    });
    const awardReuse = await call(kioskRedeemHandler, {
      method: 'POST',
      headers,
      body: { member_id: 'mem-1', amount: 25, redemption_type: 'food_beverage', idempotency_key: 'award-key-reuse' },
    });
    expect(awardReuse.statusCode).toBe(409);
    expect(awardReuse.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(db.tables.commander_print_jobs).toHaveLength(1);
  });

  it('kiosk-redeem handles DB-thrown 23505 idempotency_key conflict as 409 and skips print queue when skip_print_queue is true', async () => {
    const headers = await staffHeader(CASHIER);

    const silentRes = await call(kioskRedeemHandler, {
      method: 'POST',
      headers,
      body: {
        member_id: 'mem-1',
        amount: 10,
        redemption_type: 'food_beverage',
        idempotency_key: 'kiosk-silent-1',
        skip_print_queue: true,
      },
    });
    expect(silentRes.statusCode).toBe(200);
    expect(silentRes.body.data.print_job_id).toBeNull();
    expect(db.tables.commander_print_jobs).toHaveLength(0);

    db.rpcHandlers.commander_txn_award_comp = () => ({
      data: null,
      error: { code: '23505', message: 'idempotency_key conflict' },
    });
    const dbConflict = await call(kioskRedeemHandler, {
      method: 'POST',
      headers,
      body: { member_id: 'mem-1', amount: 15, redemption_type: 'food_beverage', idempotency_key: 'kiosk-db-23505' },
    });
    expect(dbConflict.statusCode).toBe(409);
    expect(dbConflict.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('kiosk-redeem and redeem extract original voucher_code and created_at on legitimate replay instead of minting new Date.now codes', async () => {
    const headers = await staffHeader(CASHIER);
    const origTime = '2026-12-01T15:30:00.000Z';

    // Seed original desk redeem row with fixed voucher code & timestamp
    db.tables.commander_member_comp_log.push({
      id: 'cl-desk-orig',
      venue_id: VENUE_ID,
      member_id: 'mem-1',
      amount: -30,
      type: 'redeem',
      comp_category: 'merchandise',
      notes: 'Voucher: VCH-0012-ORIG99 | Jacket',
      idempotency_key: 'desk-idem-orig',
      created_at: origTime,
    });

    const deskReplay = await call(redeemHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, member_id: 'mem-1', amount: 30, redemption_type: 'merchandise', idempotency_key: 'desk-idem-orig' },
    });
    expect(deskReplay.statusCode).toBe(200);
    expect(deskReplay.body.data.replayed).toBe(true);
    expect(deskReplay.body.data.voucher_code).toBe('VCH-0012-ORIG99');
    expect(deskReplay.body.data.created_at).toBe(origTime);

    // Mismatched member on desk redeem -> 409
    const deskConflict = await call(redeemHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, member_id: 'mem-2', amount: 30, redemption_type: 'merchandise', idempotency_key: 'desk-idem-orig' },
    });
    expect(deskConflict.statusCode).toBe(409);
    expect(deskConflict.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');

    // Kiosk legitimate replay preserves original voucher_code & created_at from tx.notes
    db.tables.commander_member_comp_log.push({
      id: 'cl-kiosk-orig',
      venue_id: VENUE_ID,
      member_id: 'mem-1',
      amount: -20,
      type: 'redeem',
      comp_category: 'food_beverage',
      notes: 'Voucher: KV-12-FIXED1 | Channel: Kiosk',
      idempotency_key: 'kiosk-idem-orig',
      created_at: origTime,
    });
    const kioskReplay = await call(kioskRedeemHandler, {
      method: 'POST',
      headers,
      body: { member_id: 'mem-1', amount: 20, redemption_type: 'food_beverage', idempotency_key: 'kiosk-idem-orig' },
    });
    expect(kioskReplay.statusCode).toBe(200);
    expect(kioskReplay.body.data.replayed).toBe(true);
    expect(kioskReplay.body.data.voucher_code).toBe('KV-12-FIXED1');
    expect(kioskReplay.body.data.created_at).toBe(origTime);
    expect(db.tables.commander_print_jobs).toHaveLength(0);
  });
});

// ============================================================================
// 2. Tournament Comp Farming Elimination & Cross-Member Steering Guard
// ============================================================================
describe('2. Tournament POST -> DELETE -> POST Zero Net Comp & Non-Staff Steering Blocked', () => {
  let db;
  beforeEach(() => {
    db = resetWithExtras({
      commander_staff: [MANAGER],
      poker_venues: [{ id: VENUE_ID, timezone: CHI }],
      commander_members: [
        { id: 'mem-self', venue_id: VENUE_ID, user_id: 'usr-self', first_name: 'Self', last_name: 'Player', membership_tier: 'monthly', membership_status: 'active', comp_balance: 10, comp_lifetime_earned: 10, comp_lifetime_redeemed: 0 },
        { id: 'mem-victim', venue_id: VENUE_ID, user_id: 'usr-victim', first_name: 'Victim', last_name: 'Member', membership_tier: 'monthly', membership_status: 'active', comp_balance: 10, comp_lifetime_earned: 10, comp_lifetime_redeemed: 0 },
      ],
      commander_comp_rates: [
        {
          id: 'rate-t-holdem',
          venue_id: VENUE_ID,
          name: 'Holdem Tournament Comp',
          rate_type: 'tournament',
          comp_value: 5,
          per_unit: 1,
          unit_label: 'entry',
          game_types: ['NLH', 'PLO'],
          min_stakes: null,
          weekday_multiplier: 1,
          weekend_multiplier: 1,
          happy_hour_multiplier: 1,
          vip_multiplier: 1,
          settings: {},
          is_active: true,
          is_default: true,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
      commander_tournaments: [
        {
          id: 'trn-farm',
          venue_id: VENUE_ID,
          name: 'Daily Holdem',
          status: 'registration',
          variant: 'holdem',
          tournament_type: 'freezeout',
          buyin_amount: 100,
          buyin_fee: 20,
          starting_chips: 20000,
          max_entries: 100,
        },
      ],
      commander_tournament_entries: [],
      commander_cash_transactions: [],
      commander_self_exclusions: [],
      commander_spending_limits: [],
      commander_member_comp_log: [],
      profiles: [{ id: 'usr-self', display_name: 'Self Player', first_name: 'Self', last_name: 'Player' }],
    });
    db.users['self-token'] = { id: 'usr-self', email: 'self@example.invalid' };
    attachQueryExtensions(db);
    installRichCompLedger(db);
  });

  it('non-staff POST /api/tournaments/[id]/entries ignores req.body.member_id and does not mint unpaid self-reg comps even when entry_investment_trigger sets total_invested', async () => {
    // Simulate live Postgres trigger entry_investment_trigger unconditionally setting total_invested = 200 on insert
    const origFrom = db.client.from;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_tournament_entries') {
        const origInsert = b.insert;
        b.insert = (payload) => {
          const withTrigger = Array.isArray(payload)
            ? payload.map((row) => ({ ...row, total_invested: 200 }))
            : { ...payload, total_invested: 200 };
          return origInsert.call(b, withTrigger);
        };
      }
      return b;
    };

    const res = await call(entriesHandler, {
      method: 'POST',
      query: { id: 'trn-farm' },
      headers: { authorization: 'Bearer self-token' },
      body: { player_name: 'Self Player', member_id: 'mem-victim' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('CAGE_REQUIRED');
    expect(db.tables.commander_tournament_entries.some(e => e.player_name === 'Self Player')).toBe(false);
    expect(db.tables.commander_members.find((m) => m.id === 'mem-victim').comp_balance).toBe(10);
    expect(db.tables.commander_members.find((m) => m.id === 'mem-self').comp_balance).toBe(10);
    expect(db.tables.commander_member_comp_log).toHaveLength(0);
  });

  it('staff POST -> DELETE -> POST -> DELETE via register.js and entries.js voids comp atomically with VOID-REF and nets $0', async () => {
    const headers = await staffHeader(MANAGER);

    // Cycle 1 via register.js POST + DELETE (note variant is 'holdem' matching 'NLH, PLO' rate!)
    const reg1 = await call(registerHandler, {
      method: 'POST',
      query: { id: 'trn-farm' },
      headers,
      body: { player_id: 'usr-self', member_id: 'mem-self', player_name: 'Self Player', payment_method: 'cash' },
    });
    expect(reg1.statusCode).toBe(201);
    expect(reg1.body.data.comp_awarded).toBe(5);
    expect(db.tables.commander_members[0].comp_balance).toBe(15);

    const del1 = await call(registerHandler, {
      method: 'DELETE',
      query: { id: 'trn-farm' },
      headers,
      body: { player_id: 'usr-self' },
    });
    expect(del1.statusCode).toBe(200);
    expect(db.tables.commander_members[0].comp_balance).toBe(10);
    const voidLog1 = db.tables.commander_member_comp_log.find((l) => l.type === 'void');
    expect(voidLog1).toBeTruthy();
    expect(voidLog1.notes).toMatch(/^VOID-REF:cl-/);
    expect(voidLog1.idempotency_key).toMatch(/^void:cl-/);

    // Cycle 2 via entries.js POST + DELETE
    const ent2 = await call(entriesHandler, {
      method: 'POST',
      query: { id: 'trn-farm' },
      headers,
      body: { player_id: 'usr-self', member_id: 'mem-self', player_name: 'Self Player' },
    });
    expect(ent2.statusCode).toBe(201);
    expect(ent2.body.data.comp_awarded).toBe(5);
    expect(db.tables.commander_members[0].comp_balance).toBe(15);

    const entryId2 = ent2.body.data.entry.id;
    const del2 = await call(entriesHandler, {
      method: 'DELETE',
      query: { id: 'trn-farm' },
      headers,
      body: { entry_id: entryId2 },
    });
    expect(del2.statusCode).toBe(200);
    expect(db.tables.commander_members[0].comp_balance).toBe(10);

    // Member-scoped tournament comp key: award -> void -> re-award replays and nets $0
    const scoped1 = await awardTournamentEntryComp(harness.client(), {
      tournament: db.tables.commander_tournaments[0],
      entry: { id: 'ent-scoped-1', player_id: 'usr-self', registered_at: '2026-12-09T20:00:00.000Z' },
      scopeByMember: true,
    });
    expect(scoped1.awarded).toBe(5);
    expect(db.tables.commander_members[0].comp_balance).toBe(15);

    const voidScoped = await voidTournamentEntryComp(harness.client(), {
      tournamentId: 'trn-farm',
      venueId: VENUE_ID,
      entry: { id: 'ent-scoped-1', player_id: 'usr-self' },
    });
    expect(voidScoped.voided).toBe(5);
    expect(db.tables.commander_members[0].comp_balance).toBe(10);

    const scoped2 = await awardTournamentEntryComp(harness.client(), {
      tournament: db.tables.commander_tournaments[0],
      entry: { id: 'ent-scoped-2', player_id: 'usr-self', registered_at: '2026-12-09T20:05:00.000Z' },
      scopeByMember: true,
    });
    expect(scoped2.replayed).toBe(true);
    expect(scoped2.awarded).toBe(0);
    expect(db.tables.commander_members[0].comp_balance).toBe(10);
  });

  it('voidTournamentEntryComp prefers entry-scoped key, preserves member-scoped comp while another non-cancelled entry remains, and surfaces void/lookup errors', async () => {
    // 1. Seed BOTH an entry-scoped comp and a member-scoped comp for the same tournament/member
    db.tables.commander_member_comp_log.push(
      {
        id: 'cl-entry-only',
        venue_id: VENUE_ID,
        member_id: 'mem-self',
        amount: 5,
        type: 'award',
        reason: 'Entry Comp',
        comp_category: 'tournament_entry',
        idempotency_key: 'tournament-entry:ent-a',
      },
      {
        id: 'cl-member-scoped',
        venue_id: VENUE_ID,
        member_id: 'mem-self',
        amount: 5,
        type: 'award',
        reason: 'Member Scoped Comp',
        comp_category: 'tournament_entry',
        idempotency_key: 'tournament-entry:trn-farm:mem-self',
      }
    );
    db.tables.commander_members[0].comp_balance = 20;

    // Cancelling ent-a voids ONLY cl-entry-only and never touches cl-member-scoped
    const vEntry = await voidTournamentEntryComp(harness.client(), {
      tournamentId: 'trn-farm',
      venueId: VENUE_ID,
      entry: { id: 'ent-a', player_id: 'usr-self' },
    });
    expect(vEntry.error).toBeNull();
    expect(vEntry.voided).toBe(5);
    expect(vEntry.voidedCount).toBe(1);
    expect(db.tables.commander_members[0].comp_balance).toBe(15);

    // 2. Cancelling ent-b when another non-cancelled entry (ent-c, eliminated/active) exists does NOT void cl-member-scoped
    db.tables.commander_tournament_entries.push(
      { id: 'ent-b', tournament_id: 'trn-farm', player_id: 'usr-self', status: 'cancelled' },
      { id: 'ent-c', tournament_id: 'trn-farm', player_id: 'usr-self', status: 'eliminated' }
    );
    const vBlocked = await voidTournamentEntryComp(harness.client(), {
      tournamentId: 'trn-farm',
      venueId: VENUE_ID,
      entry: { id: 'ent-b', player_id: 'usr-self' },
    });
    expect(vBlocked.error).toBeNull();
    expect(vBlocked.voided).toBe(0);
    expect(db.tables.commander_members[0].comp_balance).toBe(15);

    // Once ent-c is also cancelled, cancelling ent-c voids cl-member-scoped
    db.tables.commander_tournament_entries[1].status = 'cancelled';

    // 3. When void RPC errors, voidTournamentEntryComp surfaces error instead of masking as error: null
    const origRpc = db.rpcHandlers.commander_txn_award_comp;
    db.rpcHandlers.commander_txn_award_comp = () => ({ data: null, error: { message: 'void rpc failed' } });
    const vErr = await voidTournamentEntryComp(harness.client(), {
      tournamentId: 'trn-farm',
      venueId: VENUE_ID,
      entry: { id: 'ent-c', player_id: 'usr-self' },
    });
    expect(vErr.voided).toBe(0);
    expect(vErr.error).toBe('void rpc failed');

    // Restore RPC and verify member-scoped comp now voids cleanly
    db.rpcHandlers.commander_txn_award_comp = origRpc;
    const vFinal = await voidTournamentEntryComp(harness.client(), {
      tournamentId: 'trn-farm',
      venueId: VENUE_ID,
      entry: { id: 'ent-c', player_id: 'usr-self' },
    });
    expect(vFinal.error).toBeNull();
    expect(vFinal.voided).toBe(5);
    expect(db.tables.commander_members[0].comp_balance).toBe(10);
  });
});

// ============================================================================
// 3. Variant Alias Matching & Dead min_stakes Detection
// ============================================================================
describe('3. Poker Variant Aliases & Dead min_stakes applied:false', () => {
  it('canonicalizes holdem, omaha, plo4, plo5, stud, mixed, and horse aliases', () => {
    for (const v of ['holdem', 'NLH', 'NLHE', 'No-Limit Holdem', "Texas Hold'em", 'texas']) {
      expect(normalizeGame(v), v).toBe('nlh');
    }
    for (const v of ['omaha', 'PLO', 'PLO4', 'Pot-Limit Omaha']) {
      expect(normalizeGame(v), v).toBe('plo');
    }
    for (const v of ['PLO5', 'omaha5', '5-Card PLO']) {
      expect(normalizeGame(v), v).toBe('plo5');
    }
    for (const v of ['stud', '7-Card Stud']) {
      expect(normalizeGame(v), v).toBe('stud');
    }
    expect(normalizeGame('Mixed')).toBe('mixed');
    expect(normalizeGame('HORSE')).toBe('horse');
  });

  it('matches NLH/PLO tournament comp rates against holdem and omaha variants', () => {
    const rate = {
      id: 'r-t1',
      venue_id: VENUE_ID,
      name: 'Standard Tourney',
      rate_type: 'tournament',
      comp_value: 7,
      per_unit: 1,
      game_types: ['NLH', 'PLO'],
      min_stakes: null,
      weekday_multiplier: 1,
      weekend_multiplier: 1,
      is_active: true,
    };
    expect(tournamentRateComp([rate], { gameType: 'holdem', startedAt: '2026-12-09T20:00:00Z', timeZone: CHI })?.amount).toBe(7);
    expect(tournamentRateComp([rate], { gameType: 'omaha', startedAt: '2026-12-09T20:00:00Z', timeZone: CHI })?.amount).toBe(7);
  });

  it('marks tournament rate with min_stakes set as applied:false with a clear reason', () => {
    const brokenTourneyRate = {
      id: 'r-dead-t',
      venue_id: VENUE_ID,
      name: 'Broken Tourney Rate',
      rate_type: 'tournament',
      comp_value: 5,
      per_unit: 1,
      game_types: ['NLH'],
      min_stakes: '1/2',
      weekday_multiplier: 1,
      weekend_multiplier: 1,
      is_active: true,
    };
    const desc = describeRate(brokenTourneyRate, [brokenTourneyRate]);
    expect(desc.applied).toBe(false);
    expect(desc.example).toMatch(/Min Stakes/i);

    const healthyTourneyRate = { ...brokenTourneyRate, min_stakes: null };
    expect(describeRate(healthyTourneyRate, [healthyTourneyRate]).applied).toBe(true);
  });
});

// ============================================================================
// 4. Time-Billing Comp Payment Rollback VOID-REF Format & Double-Void Refusal
// ============================================================================
describe('4. Time-Billing Comp Payment Rollback VOID-REF & Double-Void Refusal', () => {
  it('writes VOID-REF:<redeemLogId> and void:<redeemLogId> on rollback so Desk Void cannot double-refund', async () => {
    const db = resetWithExtras({
      commander_staff: [CASHIER, MANAGER],
      commander_venue_settings: [{ venue_id: VENUE_ID, time_billing_rate: 12 }],
      commander_members: [
        { id: 'mem-tb', venue_id: VENUE_ID, first_name: 'Pat', last_name: 'Time', comp_balance: 100, comp_lifetime_earned: 100, comp_lifetime_redeemed: 0, time_balance_minutes: 0, membership_status: 'active' },
      ],
      commander_table_sessions: [
        { id: 'ts-rb-1', venue_id: VENUE_ID, member_id: 'mem-tb', player_name: 'Pat Time', table_number: 2, seat_number: 3, status: 'active', rate_per_hour: 12, amount_paid: 0, started_at: '2026-12-12T00:00:00Z' },
      ],
      commander_cash_transactions: [],
      commander_member_comp_log: [],
    });
    attachQueryExtensions(db);
    installRichCompLedger(db);
    db.rpcHandlers.commander_adjust_table_session_payment = () => ({
      data: null,
      error: { code: 'XX000', message: 'payment rpc failed' },
    });

    const payRes = await call(timePaymentHandler, {
      method: 'POST',
      query: { id: 'ts-rb-1' },
      headers: await staffHeader(CASHIER),
      body: { amount: 24, payment_method: 'comp', idempotency_key: 'idem-tb-rb-1' },
    });
    expect(payRes.statusCode).toBe(500);
    expect(payRes.body.rollback_failed).toBeUndefined();
    expect(db.tables.commander_members[0].comp_balance).toBe(100);

    const redeemLog = db.tables.commander_member_comp_log.find((r) => r.type === 'redeem');
    const voidLog = db.tables.commander_member_comp_log.find((r) => r.type === 'void');
    expect(redeemLog).toBeTruthy();
    expect(voidLog).toBeTruthy();
    expect(voidLog.notes).toBe(`VOID-REF:${redeemLog.id} | ROLLBACK:idem-tb-rb-1`);
    expect(voidLog.idempotency_key).toBe(`void:${redeemLog.id}`);

    // Attempting Desk Void on the rolled-back redeem row MUST be refused (no double-refund)
    const doubleVoidRes = await call(balancesHandler, {
      method: 'PATCH',
      headers: await staffHeader(MANAGER),
      body: { comp_log_id: redeemLog.id, void_reason: 'Attempt Double Refund' },
    });
    expect(doubleVoidRes.statusCode).toBe(400);
    expect(doubleVoidRes.body.error).toMatch(/Already Been Voided/i);
    expect(db.tables.commander_members[0].comp_balance).toBe(100);
  });
});

// ============================================================================
// 5. Comp Expiry Pipeline Hardening
// ============================================================================
describe('5. Comp Expiry Truncation 503, All-Fail 500, Atomic Policy & GET RBAC', () => {
  const DAY = 24 * 60 * 60 * 1000;
  let db;

  beforeEach(() => {
    const now = Date.now();
    db = resetWithExtras({
      commander_staff: [OWNER, MANAGER, FLOOR, CASHIER, DEALER],
      poker_venues: [{ id: VENUE_ID, timezone: CHI }],
      commander_venue_settings: [
        { venue_id: VENUE_ID, desk_customization: { comp_expiry_days: 90, comp_expiry_warning_days: 14 }, updated_at: new Date(now).toISOString() },
      ],
      commander_members: [
        { id: 'm-stale', venue_id: VENUE_ID, user_id: 'u-stale', first_name: 'Stale', last_name: 'Player', comp_balance: 50, last_visit: new Date(now - 120 * DAY).toISOString(), created_at: new Date(now - 200 * DAY).toISOString() },
      ],
      commander_member_comp_log: [],
      commander_notifications: [],
    });
    installCompLedger(db);
  });

  it('enforces comp.expiry manager/owner RBAC on GET/PUT/POST /api/comps/expiry (PR #443 law) while blocking floor, cashier, and dealer', async () => {
    const managerGet = await call(expiryHandler, { method: 'GET', headers: await staffHeader(OWNER) });
    expect(managerGet.statusCode).toBe(200);
    expect(managerGet.body.data.total_liability).toBe(50);

    const floorGet = await call(expiryHandler, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(floorGet.statusCode).toBe(403);

    const cashierGet = await call(expiryHandler, { method: 'GET', headers: await staffHeader(CASHIER) });
    expect(cashierGet.statusCode).toBe(403);

    const dealerGet = await call(expiryHandler, { method: 'GET', headers: await staffHeader(DEALER) });
    expect(dealerGet.statusCode).toBe(403);

    const floorPost = await call(expiryHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { action: 'expire_inactive' },
    });
    expect(floorPost.statusCode).toBe(403);
  });

  it('saves comp_expiry_days and comp_expiry_warning_days in a SINGLE atomic desk_customization update', async () => {
    const patchCalls = [];
    db.rpcHandlers.fn_commander_desk_patch = (a) => {
      patchCalls.push(a);
      const row = db.tables.commander_venue_settings[0];
      row.desk_customization = { ...(row.desk_customization || {}), [a.p_path[0]]: a.p_value };
      return { data: { ok: true, updated_at: new Date().toISOString() }, error: null };
    };

    const res = await call(expiryHandler, {
      method: 'PUT',
      headers: await staffHeader(OWNER),
      body: { comp_expiry_days: 180, comp_expiry_warning_days: 21 },
    });
    expect(res.statusCode).toBe(200);
    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0].p_path).toEqual(['comp_expiry_policy']);
    expect(patchCalls[0].p_value).toEqual({ comp_expiry_days: 180, comp_expiry_warning_days: 21 });
    expect(readCompExpiryPolicy(db.tables.commander_venue_settings[0].desk_customization)).toEqual({
      comp_expiry_days: 180,
      comp_expiry_warning_days: 21,
    });
  });

  it('returns HTTP 500 success:false when expire_inactive fails for all eligible members', async () => {
    db.rpcHandlers.commander_txn_award_comp = () => ({
      data: null,
      error: { code: 'XX000', message: 'db lock timeout' },
    });

    const res = await call(expiryHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { action: 'expire_inactive' },
    });
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('COMP_EXPIRY_FAILED');
    expect(res.body.data.failed_count).toBe(1);
    expect(res.body.data.errors[0].error).toContain('db lock timeout');
  });

  it('fails closed with HTTP 503 and ZERO debits when fn_commander_comp_liability_aging reports truncation', async () => {
    db.rpcHandlers.fn_commander_comp_liability_aging = () => ({
      data: {
        policy: { comp_expiry_days: 90, comp_expiry_warning_days: 14 },
        total_liability: 25000,
        active_member_count: 1000,
        expiring_soon_count: 0,
        expiring_soon_amount: 0,
        eligible_expiry_count: 1000,
        eligible_expiry_amount: 25000,
        aging_buckets: { under_30: 0, days_30_89: 0, days_90_179: 0, days_180_plus: 25000 },
        expiring_soon_members: [],
        eligible_members: [],
        truncated: true,
        truncated_members: true,
        truncated_logs: false,
        member_limit: 500,
        source: 'rpc',
      },
      error: null,
    });

    const rpcSpy = vi.fn(() => ({ data: { replayed: false }, error: null }));
    db.rpcHandlers.commander_txn_award_comp = rpcSpy;

    const expRes = await call(expiryHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { action: 'expire_inactive' },
    });
    expect(expRes.statusCode).toBe(503);
    expect(expRes.body.success).toBe(false);
    expect(expRes.body.code).toBe('EXPIRY_DATA_TRUNCATED');
    expect(rpcSpy).not.toHaveBeenCalled();

    const getRes = await call(expiryHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER),
    });
    expect(getRes.statusCode).toBe(503);
    expect(getRes.body.code).toBe('EXPIRY_DATA_TRUNCATED');

    // PUT /api/comps/expiry still persists the policy atomically, but omits partial liability totals when truncated
    db.rpcHandlers.fn_commander_desk_patch = (a) => {
      const row = db.tables.commander_venue_settings[0];
      row.desk_customization = { ...(row.desk_customization || {}), [a.p_path[0]]: a.p_value };
      return { data: { ok: true, updated_at: new Date().toISOString() }, error: null };
    };
    const putRes = await call(expiryHandler, {
      method: 'PUT',
      headers: await staffHeader(OWNER),
      body: { comp_expiry_days: 120, comp_expiry_warning_days: 10 },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.body.success).toBe(true);
    expect(putRes.body.data.policy_saved).toBe(true);
    expect(putRes.body.data.report_truncated).toBe(true);
    expect(putRes.body.data.report).toBeNull();
    expect(putRes.body.data.warning).toBe('Policy Saved, But Aging Report Exceeded Row Limit');
    expect(putRes.body.data.total_liability).toBeUndefined();
    expect(readCompExpiryPolicy(db.tables.commander_venue_settings[0].desk_customization)).toEqual({
      comp_expiry_days: 120,
      comp_expiry_warning_days: 10,
    });
  });
});

// ============================================================================
// 6. Unified Session-End Auto-Comps (Happy Hour Paused Session, Close Day, Tournament Unseat)
// ============================================================================
describe('6. Unified Session-End Auto-Comps, Paused Happy Hour, Close Day & Tournament Unseat Guard', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); });

  function seedSessionDb() {
    // Wednesday 2026-12-09 16:00 CST = 22:00 UTC.
    // Session started 12:00 CST (18:00 UTC), paused 120 min (2 hr), stopped at 16:00 CST (2 hr billable).
    // Without ended_at, start+120m = 14:00 CST (misses 14:00-18:00 Happy Hour).
    // With ended_at = 16:00 CST, interval 12:00-16:00 CST overlaps 14:00-18:00 Happy Hour (2x)!
    const now = new Date('2026-12-09T22:00:00.000Z');
    vi.setSystemTime(now);
    const db = resetWithExtras({
      commander_staff: [MANAGER, CASHIER],
      poker_venues: [{ id: VENUE_ID, timezone: CHI }],
      commander_venue_settings: [{ venue_id: VENUE_ID, time_billing_rate: 12, auto_comp_rate: 1, room_open: true, desk_customization: {} }],
      commander_comp_rates: [
        {
          id: 'rate-hh',
          venue_id: VENUE_ID,
          name: 'Afternoon HH',
          rate_type: 'hourly',
          comp_value: 2,
          per_unit: 1,
          unit_label: 'hr',
          min_stakes: '1/2',
          game_types: ['NLH'],
          min_session_hours: null,
          weekday_multiplier: 1,
          weekend_multiplier: 1,
          happy_hour_multiplier: 2,
          vip_multiplier: 1,
          settings: { happy_hour_windows: [{ days: [3], start_time: '14:00', end_time: '18:00' }] },
          is_active: true,
          is_default: true,
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'rate-sess',
          venue_id: VENUE_ID,
          name: 'Cash Session Bonus',
          rate_type: 'session',
          comp_value: 3,
          per_unit: 1,
          unit_label: 'session',
          min_stakes: null,
          game_types: ['NLH'],
          min_session_hours: 1,
          weekday_multiplier: 1,
          weekend_multiplier: 1,
          happy_hour_multiplier: 1,
          vip_multiplier: 1,
          settings: {},
          is_active: true,
          is_default: false,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
      commander_tables: [
        { id: 'tbl-1', venue_id: VENUE_ID, table_number: 1, status: 'in_use', mode: 'cash', table_purpose: 'cash', game_type: 'holdem', stakes: '1/2' },
        { id: 'tbl-t', venue_id: VENUE_ID, table_number: 9, status: 'in_use', mode: 'tournament', table_purpose: 'tournament', game_type: 'holdem', stakes: null },
      ],
      commander_games: [
        { id: 'g-1', venue_id: VENUE_ID, table_id: 'tbl-1', status: 'running', game_type: 'holdem', stakes: '1/2' },
      ],
      commander_table_seats: [],
      commander_seats: [],
      commander_waitlist: [],
      commander_floor_calls: [],
      commander_dealer_rotations: [],
      commander_dealers: [],
      commander_system_log: [],
      commander_members: [
        { id: 'm-1', venue_id: VENUE_ID, first_name: 'Alex', last_name: 'Cash', membership_tier: 'monthly', comp_balance: 0, time_balance_minutes: 60 },
        { id: 'm-2', venue_id: VENUE_ID, first_name: 'Pat', last_name: 'Tourney', membership_tier: 'monthly', comp_balance: 0, time_balance_minutes: 60 },
      ],
      commander_table_sessions: [
        {
          id: 'sess-paused-hh',
          venue_id: VENUE_ID,
          member_id: 'm-1',
          player_name: 'Alex Cash',
          table_number: 1,
          seat_number: 1,
          status: 'active',
          started_at: '2026-12-09T18:00:00.000Z',
          total_paused_minutes: 120,
          paused_at: null,
          rate_per_hour: 12,
          time_allocated_minutes: 0,
        },
        {
          id: 'sess-tourney',
          venue_id: VENUE_ID,
          member_id: 'm-2',
          player_name: 'Pat Tourney',
          table_number: 9,
          seat_number: 2,
          status: 'active',
          started_at: '2026-12-09T18:00:00.000Z',
          total_paused_minutes: 0,
          paused_at: null,
          rate_per_hour: 0,
          time_allocated_minutes: 0,
        },
      ],
      commander_member_comp_log: [],
    });
    installRichCompLedger(db);
    db.rpcHandlers.commander_adjust_member_balances = () => ({ data: null, error: null });
    db.rpcHandlers.commander_end_table_session = (a) => {
      const s = db.tables.commander_table_sessions.find((x) => x.id === a.p_session_id && x.status !== 'ended');
      if (!s) return { data: null, error: null };
      s.status = 'ended';
      return { data: { ...s }, error: null };
    };
    return db;
  }

  it('stop.js, dealer/sessions/end.js, and player-unseat.js pass real ended_at for Happy Hour on paused sessions and unify key auto-comp:<id>', async () => {
    // 1. stop.js
    const db1 = seedSessionDb();
    const stopRes = await call(stopSessionHandler, {
      method: 'POST',
      query: { id: 'sess-paused-hh' },
      headers: await staffHeader(CASHIER),
    });
    expect(stopRes.statusCode).toBe(200);
    // 2 billable hr * $2/hr * 2x Happy Hour = $8.00!
    expect(stopRes.body.data.auto_comp_awarded).toBe(8);
    expect(stopRes.body.data.session_comp_awarded).toBe(3);
    expect(db1.tables.commander_member_comp_log.some((l) => l.idempotency_key === 'auto-comp:sess-paused-hh' && l.amount === 8)).toBe(true);

    // 2. dealer/sessions/[id]/end.js
    const db2 = seedSessionDb();
    const endRes = await call(dealerEndHandler, {
      method: 'POST',
      query: { id: 'sess-paused-hh' },
      headers: await staffHeader(CASHIER),
    });
    expect(endRes.statusCode).toBe(200);
    expect(endRes.body.data.comp_earned).toBe(8);
    expect(endRes.body.data.session_comp_earned).toBe(3);
    expect(db2.tables.commander_member_comp_log.some((l) => l.idempotency_key === 'auto-comp:sess-paused-hh' && l.amount === 8)).toBe(true);

    // 3. player-unseat.js on cash table gets Happy Hour + unified key; on tournament table gets $0!
    const db3 = seedSessionDb();
    const unseatCash = await call(playerUnseatHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { session_id: 'sess-paused-hh' },
    });
    expect(unseatCash.statusCode).toBe(200);
    expect(unseatCash.body.data.comp_earned).toBe(8);
    expect(db3.tables.commander_member_comp_log.some((l) => l.idempotency_key === 'auto-comp:sess-paused-hh')).toBe(true);

    const unseatTourney = await call(playerUnseatHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { session_id: 'sess-tourney' },
    });
    expect(unseatTourney.statusCode).toBe(200);
    expect(unseatTourney.body.data.comp_earned).toBe(0);
    expect(unseatTourney.body.data.session_comp_earned).toBe(0);
    expect(db3.tables.commander_members.find((m) => m.id === 'm-2').comp_balance).toBe(0);
  });

  it('close-day force_close invokes seatRateComps using pre-release table metadata for cash sessions and skips tournament seats', async () => {
    const db = seedSessionDb();
    const res = await call(closeDayHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { action: 'force_close', venue_id: VENUE_ID },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.sessions_ended).toBe(2);

    // Cash member m-1 received $8 hourly (Happy Hour) + $3 session bonus = $11!
    expect(db.tables.commander_members.find((m) => m.id === 'm-1').comp_balance).toBe(11);
    expect(db.tables.commander_member_comp_log.some((l) => l.idempotency_key === 'auto-comp:sess-paused-hh' && l.amount === 8)).toBe(true);
    expect(db.tables.commander_member_comp_log.some((l) => l.idempotency_key === 'rate-session:sess-paused-hh' && l.amount === 3)).toBe(true);

    // Tournament member m-2 received $0 cash hourly comps
    expect(db.tables.commander_members.find((m) => m.id === 'm-2').comp_balance).toBe(0);
  });

  it('skips awarding auto-comp:<id> when a legacy auto_hourly:<id> log row already exists', async () => {
    const db = seedSessionDb();
    db.tables.commander_member_comp_log.push({
      id: 'cl-legacy-auto-1',
      venue_id: VENUE_ID,
      member_id: 'm-1',
      amount: 4,
      type: 'auto_hourly',
      idempotency_key: 'auto_hourly:sess-paused-hh',
      created_at: '2026-12-09T21:55:00.000Z',
    });

    const stopRes = await call(stopSessionHandler, {
      method: 'POST',
      query: { id: 'sess-paused-hh' },
      headers: await staffHeader(CASHIER),
    });
    expect(stopRes.statusCode).toBe(200);
    expect(stopRes.body.data.auto_comp_awarded).toBe(0);
    expect(db.tables.commander_member_comp_log.some((l) => l.idempotency_key === 'auto-comp:sess-paused-hh')).toBe(false);
  });

  it('end.js, stop.js, and player-unseat.js fail closed on tournament tables (including tournament_id links) and table lookup errors', async () => {
    const headers = await staffHeader(CASHIER);

    // 1. Tournament table via mode='tournament' and via tournament_id link on cash-labeled table -> $0 comp and $0 unused-time refund
    for (const tableOverrides of [
      { mode: 'tournament', table_purpose: 'tournament', tournament_id: null },
      { mode: 'cash', table_purpose: 'cash', tournament_id: 'trn-linked-1' },
    ]) {
      // end.js
      const dbEnd = seedSessionDb();
      dbEnd.tables.commander_tables[0] = { ...dbEnd.tables.commander_tables[0], ...tableOverrides };
      dbEnd.tables.commander_table_sessions[0].time_allocated_minutes = 300;
      const refundSpyEnd = vi.fn(() => ({ data: null, error: null }));
      dbEnd.rpcHandlers.commander_adjust_member_balances = refundSpyEnd;
      const endRes = await call(dealerEndHandler, { method: 'POST', query: { id: 'sess-paused-hh' }, headers });
      expect(endRes.statusCode).toBe(200);
      expect(endRes.body.data.comp_earned).toBe(0);
      expect(endRes.body.data.session_comp_earned).toBe(0);
      expect(endRes.body.data.unused_minutes_returned).toBe(0);
      expect(refundSpyEnd).not.toHaveBeenCalled();

      // stop.js
      const dbStop = seedSessionDb();
      dbStop.tables.commander_tables[0] = { ...dbStop.tables.commander_tables[0], ...tableOverrides };
      const stopRes = await call(stopSessionHandler, { method: 'POST', query: { id: 'sess-paused-hh' }, headers });
      expect(stopRes.statusCode).toBe(200);
      expect(stopRes.body.data.auto_comp_awarded).toBe(0);
      expect(stopRes.body.data.session_comp_awarded).toBe(0);
      expect(dbStop.tables.commander_members.find((m) => m.id === 'm-1').comp_balance).toBe(0);

      // player-unseat.js
      const dbUnseat = seedSessionDb();
      dbUnseat.tables.commander_tables[0] = { ...dbUnseat.tables.commander_tables[0], ...tableOverrides };
      dbUnseat.tables.commander_table_sessions[0].time_allocated_minutes = 300;
      const refundSpyUnseat = vi.fn(() => ({ data: null, error: null }));
      dbUnseat.rpcHandlers.commander_adjust_member_balances = refundSpyUnseat;
      const unseatRes = await call(playerUnseatHandler, { method: 'POST', headers, body: { session_id: 'sess-paused-hh' } });
      expect(unseatRes.statusCode).toBe(200);
      expect(unseatRes.body.data.comp_earned).toBe(0);
      expect(unseatRes.body.data.session_comp_earned).toBe(0);
      expect(unseatRes.body.data.unused_minutes_returned).toBe(0);
      expect(refundSpyUnseat).not.toHaveBeenCalled();
    }

    // 2. Table lookup error fails closed across ALL three routes
    const failTableLookup = (db) => {
      const origFrom = db.client.from;
      db.client.from = (table) => {
        const b = origFrom(table);
        if (table === 'commander_tables') {
          const failRes = Promise.resolve({ data: null, error: { message: 'table lookup timeout' } });
          b.maybeSingle = () => failRes;
          b.then = (ok, bad) => failRes.then(ok, bad);
        }
        return b;
      };
    };

    const dbEndErr = seedSessionDb();
    dbEndErr.tables.commander_table_sessions[0].time_allocated_minutes = 300;
    const refundErrEnd = vi.fn(() => ({ data: null, error: null }));
    dbEndErr.rpcHandlers.commander_adjust_member_balances = refundErrEnd;
    failTableLookup(dbEndErr);
    const endErrRes = await call(dealerEndHandler, { method: 'POST', query: { id: 'sess-paused-hh' }, headers });
    expect(endErrRes.statusCode).toBe(200);
    expect(endErrRes.body.data.comp_earned).toBe(0);
    expect(endErrRes.body.data.session_comp_earned).toBe(0);
    expect(endErrRes.body.data.unused_minutes_returned).toBe(0);
    expect(refundErrEnd).not.toHaveBeenCalled();

    const dbStopErr = seedSessionDb();
    failTableLookup(dbStopErr);
    const stopErrRes = await call(stopSessionHandler, { method: 'POST', query: { id: 'sess-paused-hh' }, headers });
    expect(stopErrRes.statusCode).toBe(200);
    expect(stopErrRes.body.data.auto_comp_awarded).toBe(0);
    expect(stopErrRes.body.data.session_comp_awarded).toBe(0);

    const dbUnseatErr = seedSessionDb();
    dbUnseatErr.tables.commander_table_sessions[0].time_allocated_minutes = 300;
    const refundErrUnseat = vi.fn(() => ({ data: null, error: null }));
    dbUnseatErr.rpcHandlers.commander_adjust_member_balances = refundErrUnseat;
    failTableLookup(dbUnseatErr);
    const unseatErrRes = await call(playerUnseatHandler, { method: 'POST', headers, body: { session_id: 'sess-paused-hh' } });
    expect(unseatErrRes.statusCode).toBe(200);
    expect(unseatErrRes.body.data.comp_earned).toBe(0);
    expect(unseatErrRes.body.data.session_comp_earned).toBe(0);
    expect(unseatErrRes.body.data.unused_minutes_returned).toBe(0);
    expect(refundErrUnseat).not.toHaveBeenCalled();
  });

  it('close-day force_close fails closed on preTablesErr, available tournament tables, tournament_id-linked tables, and missing table metadata', async () => {
    const mgrHeaders = await staffHeader(MANAGER);

    // 1. Available tournament table (status='available'), tournament_id-linked table, and missing table_number=77 all get $0
    const db1 = seedSessionDb();
    db1.tables.commander_tables = [
      { id: 'tbl-1', venue_id: VENUE_ID, table_number: 1, status: 'in_use', mode: 'cash', table_purpose: 'cash', tournament_id: null, game_type: 'holdem', stakes: '1/2' },
      { id: 'tbl-avail-t', venue_id: VENUE_ID, table_number: 9, status: 'available', mode: 'tournament', table_purpose: 'tournament', tournament_id: null, game_type: 'holdem', stakes: null },
      { id: 'tbl-link-t', venue_id: VENUE_ID, table_number: 10, status: 'in_use', mode: 'cash', table_purpose: 'cash', tournament_id: 'trn-77', game_type: 'holdem', stakes: '1/2' },
    ];
    db1.tables.commander_members.push(
      { id: 'm-3', venue_id: VENUE_ID, first_name: 'Link', last_name: 'Tourney', membership_tier: 'monthly', comp_balance: 0, time_balance_minutes: 0 },
      { id: 'm-4', venue_id: VENUE_ID, first_name: 'Missing', last_name: 'Table', membership_tier: 'monthly', comp_balance: 0, time_balance_minutes: 0 }
    );
    db1.tables.commander_table_sessions.push(
      { id: 'sess-link-t', venue_id: VENUE_ID, member_id: 'm-3', player_name: 'Link Tourney', table_number: 10, seat_number: 1, status: 'active', started_at: '2026-12-09T18:00:00.000Z', total_paused_minutes: 0, paused_at: null, rate_per_hour: 12, time_allocated_minutes: 0 },
      { id: 'sess-missing-t', venue_id: VENUE_ID, member_id: 'm-4', player_name: 'Missing Table', table_number: 77, seat_number: 1, status: 'active', started_at: '2026-12-09T18:00:00.000Z', total_paused_minutes: 0, paused_at: null, rate_per_hour: 12, time_allocated_minutes: 0 }
    );

    const res1 = await call(closeDayHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { action: 'force_close', venue_id: VENUE_ID },
    });
    expect(res1.statusCode).toBe(200);
    expect(db1.tables.commander_members.find((m) => m.id === 'm-1').comp_balance).toBe(11);
    expect(db1.tables.commander_members.find((m) => m.id === 'm-2').comp_balance).toBe(0);
    expect(db1.tables.commander_members.find((m) => m.id === 'm-3').comp_balance).toBe(0);
    expect(db1.tables.commander_members.find((m) => m.id === 'm-4').comp_balance).toBe(0);

    // 2. When preTablesErr occurs on pre-close table snapshot, force_close skips auto-comps for ALL sessions (fail closed)
    const db2 = seedSessionDb();
    const origFrom = db2.client.from;
    let tableReadFailedOnce = false;
    db2.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_tables') {
        const origSelect = b.select;
        b.select = (cols, opts) => {
          if (!tableReadFailedOnce && typeof cols === 'string' && cols.includes('tournament_id')) {
            tableReadFailedOnce = true;
            const failed = Promise.resolve({ data: null, error: { message: 'pre-close tables read failed' } });
            const chain = origSelect.call(b, cols, opts);
            chain.then = (ok, bad) => failed.then(ok, bad);
            return chain;
          }
          return origSelect.call(b, cols, opts);
        };
      }
      return b;
    };

    const res2 = await call(closeDayHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { action: 'force_close', venue_id: VENUE_ID },
    });
    expect(res2.statusCode).toBe(200);
    expect(tableReadFailedOnce).toBe(true);
    expect(db2.tables.commander_members.find((m) => m.id === 'm-1').comp_balance).toBe(0);
    expect(db2.tables.commander_members.find((m) => m.id === 'm-2').comp_balance).toBe(0);
    expect(db2.tables.commander_member_comp_log).toHaveLength(0);
  });
});

// ============================================================================
// 7. Financial Reporting & Member History Fixes
// ============================================================================
describe('7. Arena Ledger, EOD Digest & Member Profile Comp Sign', () => {
  it('arena-ledger classifies expired as comp_expired/out (excluded from comps_issued) and queries staff ONLY with UUID-validated processed_by', async () => {
    const staffUuid = MANAGER.id;
    const db = resetWithExtras({
      commander_staff: [MANAGER],
      poker_venues: [{ id: VENUE_ID, timezone: CHI }],
      commander_venue_settings: [{ venue_id: VENUE_ID, desk_customization: {} }],
      commander_members: [{ id: 'm-1', venue_id: VENUE_ID, first_name: 'Pat', last_name: 'Player', member_number: 'M-1' }],
      commander_cash_transactions: [],
      commander_table_sessions: [],
      commander_audit_logs: [],
      commander_member_comp_log: [
        { id: 'c-1', venue_id: VENUE_ID, member_id: 'm-1', type: 'award', amount: 40, authorized_by: 'Auto-Comp', processed_by: staffUuid, comp_category: 'cash_bonus', created_at: '2026-12-12T18:00:00.000Z' },
        { id: 'c-2', venue_id: VENUE_ID, member_id: 'm-1', type: 'expired', amount: -15, authorized_by: 'Kiosk Self-Service', processed_by: null, comp_category: 'other', created_at: '2026-12-12T19:00:00.000Z' },
      ],
    });

    // Enforce Postgres UUID check on commander_staff.in('id', ...) just like live DB (22P02 on 'Auto-Comp')
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const origFrom = db.client.from;
    const staffLookupIds = [];
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_staff') {
        const origIn = b.in;
        b.in = (col, vals) => {
          if (col === 'id') {
            staffLookupIds.push(...vals);
            for (const v of vals) {
              if (!uuidRe.test(String(v))) {
                throw new Error(`22P02 invalid input syntax for type uuid: "${v}"`);
              }
            }
          }
          return origIn.call(b, col, vals);
        };
      }
      return b;
    };

    const res = await call(arenaLedgerHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), category: 'comps' },
      headers: await staffHeader(MANAGER),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.warnings).toEqual([]);
    expect(staffLookupIds).toEqual([staffUuid]);
    expect(res.body.data.summary.comps_issued).toBe(40);

    const expiredEntry = res.body.data.entries.find((e) => e.source_id === 'c-2');
    expect(expiredEntry.action_type).toBe('comp_expired');
    expect(expiredEntry.direction).toBe('out');
    expect(expiredEntry.staff_name).toBe('Kiosk Self-Service');

    const awardEntry = res.body.data.entries.find((e) => e.source_id === 'c-1');
    expect(awardEntry.staff_name).toBe('Morgan Manager');
  });

  it('eod-digest computes comps_redeemed strictly from non-voided type=redeem rows (excluding award, auto_hourly, and VOID-REF voided redeems)', async () => {
    resetWithExtras({
      commander_staff: [MANAGER],
      poker_venues: [{ id: VENUE_ID, name: 'Club Digest', timezone: CHI }],
      commander_venue_settings: [{ venue_id: VENUE_ID, desk_customization: {} }],
      commander_cash_transactions: [],
      commander_tables: [],
      commander_tournaments: [],
      commander_activity_log: [],
      commander_member_comp_log: [
        { id: 'cl-a1', venue_id: VENUE_ID, type: 'award', amount: 100, notes: null, created_at: '2026-12-12T18:00:00.000Z' },
        { id: 'cl-a2', venue_id: VENUE_ID, type: 'auto_hourly', amount: 50, notes: null, created_at: '2026-12-12T18:30:00.000Z' },
        { id: 'cl-r1', venue_id: VENUE_ID, type: 'redeem', amount: -25, notes: 'Voucher: V1', created_at: '2026-12-12T19:00:00.000Z' },
        { id: 'cl-r2', venue_id: VENUE_ID, type: 'redeem', amount: -40, notes: 'Voucher: V2', created_at: '2026-12-12T19:15:00.000Z' },
        { id: 'cl-v2', venue_id: VENUE_ID, type: 'void', amount: 40, notes: 'VOID-REF:cl-r2 | Mistake', created_at: '2026-12-12T19:20:00.000Z' },
      ],
    });

    const res = await call(eodDigestHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_ID, date: '2026-12-12' },
    });
    expect(res.statusCode).toBe(200);
    // Only cl-r1 ($25) counts: cl-a1 ($100), cl-a2 ($50), and voided cl-r2 ($40) are excluded!
    expect(res.body.data.digest_text).toContain('Comps: $25.00');
  });

  it('member profile comp history uses compLogSign for expired (-) and positive redemption-reversal voids (+)', () => {
    expect(compLogSign({ type: 'expired', amount: -30 })).toBe('-');
    expect(compLogSign({ type: 'void', amount: 25 })).toBe('+');
    expect(compLogSign({ type: 'void', amount: -25 })).toBe('-');

    const memberPageSrc = readSrc('pages/commander/members/[id].js');
    expect(memberPageSrc).toContain('compLogSign(entry)');
    expect(memberPageSrc).not.toContain("entry.type === 'redeem' || entry.type === 'void'");
  });
});

// ============================================================================
// 8. Scan, Kiosk UI, Rates Editor & balances.js Hardening
// ============================================================================
describe('8. Member Scan, Kiosk Panel, Comp Rates Editor & balances.js Hardening', () => {
  it('POST /api/members/scan rejects member_id-only self-exclusions at Step 1 kiosk lookup without recording a visit', async () => {
    const db = resetWithExtras({
      commander_staff: [CASHIER],
      commander_members: [
        { id: 'mem-excl-1', venue_id: VENUE_ID, user_id: null, qr_code: 'CMD-12-EXCL', member_number: 'M-900', first_name: 'Ex', last_name: 'Cluded', membership_status: 'active', total_visits: 3, notes: null },
      ],
      commander_self_exclusions: [
        { id: 'se-1', venue_id: VENUE_ID, member_id: 'mem-excl-1', player_id: null, exclusion_type: 'self_exclusion', exclusion_status: 'active', scope: 'venue', expires_at: null, lifted_at: null },
      ],
    });

    const res = await call(memberScanHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { qr_code: 'CMD-12-EXCL', venue_id: VENUE_ID, record_visit: false },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('SELF_EXCLUDED');
    expect(db.tables.commander_members[0].total_visits).toBe(3);
  });

  it('PUT /api/comps/rates uses unitLabelForRateType instead of hardcoding hr', async () => {
    resetWithExtras({
      commander_staff: [MANAGER],
      commander_comp_rates: [
        { id: 'rate-1', venue_id: VENUE_ID, name: 'Tourney Rate', rate_type: 'tournament', comp_value: 5, unit_label: 'entry', is_active: true },
      ],
    });

    const clearUnitRes = await call(ratesHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER),
      body: { id: 'rate-1', unit_label: '' },
    });
    expect(clearUnitRes.statusCode).toBe(200);
    expect(clearUnitRes.body.data.rate.unit_label).toBe('entry');

    const switchTypeRes = await call(ratesHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER),
      body: { id: 'rate-1', rate_type: 'session' },
    });
    expect(switchTypeRes.statusCode).toBe(200);
    expect(switchTypeRes.body.data.rate.unit_label).toBe('session');
  });

  it('balances.js strictly enforces denyUnless on missing role, chunks member .in(id) in batches of 100, propagates RPC truncation, and passes negative p_earned_delta on award voids', async () => {
    // 1. Fail-closed RBAC when role is missing/blank on staff record
    const NO_ROLE_STAFF = staffRow('11111111-1111-4111-8111-111111111199', VENUE_ID, '', { display_name: 'No Role' });
    const db = resetWithExtras({
      commander_staff: [MANAGER, NO_ROLE_STAFF],
      poker_venues: [{ id: VENUE_ID, timezone: CHI }],
      commander_members: [
        { id: 'm-v1', venue_id: VENUE_ID, first_name: 'Pat', last_name: 'Void', comp_balance: 50, comp_lifetime_earned: 100, comp_lifetime_redeemed: 0, time_balance_minutes: 120, membership_status: 'active', membership_expires: new Date(Date.now() + 90 * 86400000).toISOString() },
      ],
      commander_member_comp_log: [
        { id: 'log-dollar', venue_id: VENUE_ID, member_id: 'm-v1', amount: 25, type: 'award', comp_category: 'cash_bonus', notes: null },
        { id: 'log-time', venue_id: VENUE_ID, member_id: 'm-v1', amount: 12, type: 'award', comp_category: 'free_time', notes: '60 minutes' },
        { id: 'log-mem', venue_id: VENUE_ID, member_id: 'm-v1', amount: 30, type: 'award', comp_category: 'free_membership', notes: '30 days' },
      ],
    });
    attachQueryExtensions(db);

    const denyAward = await call(balancesHandler, {
      method: 'POST',
      headers: await staffHeader(NO_ROLE_STAFF),
      body: { member_id: 'm-v1', amount: 10, comp_category: 'cash_bonus' },
    });
    expect(denyAward.statusCode).toBe(403);

    const denyVoid = await call(balancesHandler, {
      method: 'PATCH',
      headers: await staffHeader(NO_ROLE_STAFF),
      body: { comp_log_id: 'log-dollar', void_reason: 'Unauthorized' },
    });
    expect(denyVoid.statusCode).toBe(403);

    // 2. Voiding dollar, free_time, and free_membership awards passes p_earned_delta: -originalAmount, p_redeemed_delta: 0
    const voidRpcCalls = [];
    db.rpcHandlers.commander_txn_award_comp = (a) => {
      voidRpcCalls.push(a);
      return { data: { replayed: false, member: { comp_balance: 25 } }, error: null };
    };
    const mgrHeaders = await staffHeader(MANAGER);
    expect((await call(balancesHandler, { method: 'PATCH', headers: mgrHeaders, body: { comp_log_id: 'log-dollar' } })).statusCode).toBe(200);
    expect((await call(balancesHandler, { method: 'PATCH', headers: mgrHeaders, body: { comp_log_id: 'log-time' } })).statusCode).toBe(200);
    expect((await call(balancesHandler, { method: 'PATCH', headers: mgrHeaders, body: { comp_log_id: 'log-mem' } })).statusCode).toBe(200);

    expect(voidRpcCalls[0]).toMatchObject({ p_comp_delta: -25, p_earned_delta: -25, p_redeemed_delta: 0 });
    expect(voidRpcCalls[1]).toMatchObject({ p_comp_delta: 0, p_time_delta: -60, p_earned_delta: -12, p_redeemed_delta: 0 });
    expect(voidRpcCalls[2]).toMatchObject({ p_comp_delta: 0, p_earned_delta: -30, p_redeemed_delta: 0 });

    // 3. Chunking .in('id', memberIds) in batches of 100 on GET ?history=true
    const nowIso = new Date().toISOString();
    const manyMembers = Array.from({ length: 240 }, (_, i) => ({
      id: `mem-chunk-${i}`,
      venue_id: VENUE_ID,
      first_name: 'Member',
      last_name: String(i),
      comp_balance: 10,
    }));
    const manyLogs = manyMembers.map((m, i) => ({
      id: `log-chunk-${i}`,
      venue_id: VENUE_ID,
      member_id: m.id,
      amount: 10,
      type: 'award',
      comp_category: 'cash_bonus',
      created_at: nowIso,
    }));
    const dbChunk = resetWithExtras({
      commander_staff: [MANAGER],
      poker_venues: [{ id: VENUE_ID, timezone: CHI }],
      commander_members: manyMembers,
      commander_member_comp_log: manyLogs,
    });
    dbChunk.rpcHandlers.fn_commander_comp_totals = () => ({
      data: [{ all_time_awarded: 2400, all_time_redeemed: 0, all_time_expired: 0, tx_count: 240, active_balance_sum: 2400 }],
      error: null,
    });

    const chunkSizes = [];
    const origFrom = dbChunk.client.from;
    dbChunk.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_members') {
        const origIn = b.in;
        b.in = (col, vals) => {
          if (col === 'id') chunkSizes.push(vals.length);
          return origIn.call(b, col, vals);
        };
      }
      return b;
    };

    const histRes = await call(balancesHandler, {
      method: 'GET',
      query: { history: 'true', venue_id: String(VENUE_ID), limit: '300' },
      headers: await staffHeader(MANAGER),
    });
    expect(histRes.statusCode).toBe(200);
    expect(chunkSizes).toEqual([100, 100, 40]);
    expect(histRes.body.data.transactions).toHaveLength(240);
    expect(histRes.body.data.summary.truncated).toBe(false);

    // 4. RPC fast path propagates truncated:true when recentRes exceeds readAllPages cap (50k)
    const dbTrunc = resetWithExtras({
      commander_staff: [MANAGER],
      poker_venues: [{ id: VENUE_ID, timezone: CHI }],
      commander_members: [{ id: 'm-t1', venue_id: VENUE_ID, first_name: 'Trunc', last_name: 'Test', comp_balance: 10 }],
      commander_member_comp_log: [{ id: 'log-t1', venue_id: VENUE_ID, member_id: 'm-t1', amount: 10, type: 'award', created_at: nowIso }],
    });
    dbTrunc.rpcHandlers.fn_commander_comp_totals = () => ({
      data: [{ all_time_awarded: 1000, all_time_redeemed: 0, all_time_expired: 0, tx_count: 100, active_balance_sum: 1000 }],
      error: null,
    });
    const origTruncFrom = dbTrunc.client.from;
    let recentPages = 0;
    dbTrunc.client.from = (table) => {
      const b = origTruncFrom(table);
      if (table === 'commander_member_comp_log') {
        let isRecentQuery = false;
        const origGte = b.gte;
        b.gte = (col, val) => {
          if (col === 'created_at') isRecentQuery = true;
          return origGte.call(b, col, val);
        };
        const origThen = b.then;
        b.then = (ok, bad) => {
          if (isRecentQuery) {
            recentPages += 1;
            const rows = Array.from({ length: 1000 }, (_, i) => ({
              id: `rec-${recentPages}-${i}`,
              amount: 1,
              type: 'award',
              created_at: nowIso,
            }));
            return Promise.resolve({ data: rows, error: null }).then(ok, bad);
          }
          return origThen.call(b, ok, bad);
        };
      }
      return b;
    };

    const truncRes = await call(balancesHandler, {
      method: 'GET',
      query: { history: 'true', venue_id: String(VENUE_ID), limit: '10' },
      headers: await staffHeader(MANAGER),
    });
    expect(truncRes.statusCode).toBe(200);
    expect(truncRes.body.data.summary.totals_source).toBe('rpc');
    expect(truncRes.body.data.summary.truncated).toBe(true);
  });

  it('KioskCompRedemptionPanel and comps.js source invariants hold (double-tap lock, Switch Card reset, multi-window preservation, live Cash Time, expiry error banner)', () => {
    const kioskSrc = readSrc('src/components/commander/kiosk/KioskCompRedemptionPanel.jsx');
    expect(kioskSrc).toContain('submittingRef.current');
    expect(kioskSrc).toContain("setIntentKey('')");
    expect(kioskSrc).toContain('skip_print_queue: localSilentPrint');
    expect(kioskSrc).toContain('data-testid="kiosk-print-queue-warning"');

    const compsSrc = [
      'pages/commander/comps.js',
      'src/components/commander/comps/tabs/compsShared.js',
      'src/components/commander/comps/tabs/CompsDashboardTab.jsx',
      'src/components/commander/comps/tabs/CompsRatesTab.jsx',
      'src/components/commander/comps/tabs/CompsModals.jsx',
    ].map(readSrc).join('\n');
    expect(compsSrc).toContain('extra_happy_hour_windows');
    expect(compsSrc).toContain('existingWindows.slice(1)');
    expect(compsSrc).toContain('data-testid="extra-happy-hour-windows-badge"');
    expect(compsSrc).toContain('data-testid="comp-liability-error"');
    expect(compsSrc).toContain("rateForm.rate_type !== 'tournament'");
    // Redeem Cash Time must omit stale client-computed time_minutes
    const redeemFn = compsSrc.slice(compsSrc.indexOf('const executeRedeemComp'), compsSrc.indexOf('const executeVoidComp'));
    expect(redeemFn).not.toContain('time_minutes:');
  });
});
