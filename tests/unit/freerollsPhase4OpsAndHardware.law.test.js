/**
 * Club Commander Free Rolls Phase 4 — Operations, Hardware CloudPRNT, Auto-Seat,
 * Day 1 Bag Bridge, Final Table ICM Chop, Audit Diffs, Club Presets & Hour Disputes Law Suite
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  computeFreerollChop,
  buildTournamentBlindAndPayoutPayload,
} from '../../src/lib/commander/freerollOperations';
import {
  buildFreerollPodiumSlipPayload,
  enqueueFreerollCloudPrntSlip,
} from '../../src/lib/commander/freerollCloudPrnt';
import { createSignedRsvpToken } from '../../src/lib/commander/freerollDelivery';
import { formatPrintJobForCloudPrntText } from '../../pages/api/print-jobs/cloudprnt';
import { validateBlindStructure } from '../../src/lib/commander/structureValidation';
import { computeFreerollAuditDiff } from '../../pages/api/freerolls/[id]/index';
import { buildRecurrenceRuleFromSettings } from '../../pages/api/freerolls/index';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const FR_ID = '11111111-1111-4111-8111-111111111111';
const T_ID = '22222222-2222-4222-8222-222222222222';
const Q1_ID = '33333333-3333-4333-8333-333333333331';
const Q2_ID = '33333333-3333-4333-8333-333333333332';
const Q3_ID = '33333333-3333-4333-8333-333333333333';
const P1_ID = '44444444-4444-4444-8444-444444444441';
const P2_ID = '44444444-4444-4444-8444-444444444442';
const P3_ID = '44444444-4444-4444-8444-444444444443';
const TPL_ID = '55555555-5555-4555-8555-555555555555';
const DISP_ID = '66666666-6666-4666-8666-666666666666';

const mockDb = vi.hoisted(() => ({
  staff: null,
  user: null,
  tables: {},
  rpcs: {},
  staffActions: [],
  idCounter: 1,
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  LIMITS: { write: {}, read: {} },
  applyRateLimit: () => true,
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: () => {},
}));

vi.mock('../../src/lib/commander/selfExclusionGuard', () => ({
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE: 'Exclusion Check Temporarily Unavailable',
  checkPlayerSelfExclusion: async (_sb, { playerId }) => ({
    excluded: playerId === '99999999-9999-4999-8999-999999999999',
    unavailable: false,
  }),
  getExcludedPlayerIdsForVenue: async () => [],
}));

vi.mock('../../src/lib/commander/staffAudit', () => ({
  STAFF_ACTION_EVENT: 'staff_action',
  buildStaffActivityRow: (row) => row,
  recordStaffAction: vi.fn(async (payload) => {
    mockDb.staffActions.push(payload);
  }),
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async () => null),
  logAction: vi.fn(async () => null),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async (_req, res) => {
    if (!mockDb.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });
      return null;
    }
    return mockDb.staff;
  },
  guardWriteStaff: async (req, res) => {
    if (req.method === 'GET') return true;
    if (!mockDb.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });
      return null;
    }
    return mockDb.staff;
  },
  verifyStaffSession: async () => {
    if (mockDb.staff) return { staff: mockDb.staff };
    return { error: { status: 401, code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } };
  },
  getUser: async () => mockDb.user,
  verifyPin: async () => null,
}));

function createInMemorySupabase() {
  return {
    async rpc(fnName, args) {
      if (typeof mockDb.rpcs[fnName] === 'function') {
        return mockDb.rpcs[fnName](args);
      }
      return { data: null, error: { code: 'PGRST202', message: `RPC ${fnName} not mocked` } };
    },
    from(table) {
      let op = 'select';
      let payload = null;
      const filters = [];

      const applyFilters = (rows) =>
        rows.filter((r) =>
          filters.every((fn) => {
            try {
              return fn(r);
            } catch {
              return false;
            }
          })
        );

      const execute = () => {
        const list = (mockDb.tables[table] ||= []);
        if (op === 'select') {
          return { data: applyFilters(list), error: null };
        }
        if (op === 'insert' || op === 'upsert') {
          const items = Array.isArray(payload) ? payload : [payload];
          const inserted = [];
          for (const item of items) {
            if (table === 'commander_freeroll_rsvp_nonces') {
              if (list.some((existing) => existing.jti === item.jti)) {
                return {
                  data: null,
                  error: { code: '23505', message: 'duplicate key value violates unique constraint' },
                };
              }
            }
            if (op === 'upsert' && table === 'commander_freeroll_qualifications' && item.player_id) {
              const idx = list.findIndex(
                (r) => String(r.freeroll_id) === String(item.freeroll_id) && String(r.player_id) === String(item.player_id)
              );
              if (idx >= 0) {
                list[idx] = { ...list[idx], ...item };
                inserted.push(list[idx]);
                continue;
              }
            }
            const nextId =
              item.id ||
              `77777777-7777-4777-8777-${String(mockDb.idCounter++).padStart(12, '0')}`;
            const row = { ...item, ...(table === 'commander_freeroll_rsvp_nonces' ? {} : { id: nextId }) };
            list.push(row);
            inserted.push(row);
          }
          return { data: Array.isArray(payload) ? inserted : inserted[0], error: null };
        }
        if (op === 'update') {
          const matched = applyFilters(list);
          for (const row of matched) {
            Object.assign(row, payload);
          }
          return { data: matched, error: null };
        }
        if (op === 'delete') {
          const matched = new Set(applyFilters(list));
          mockDb.tables[table] = list.filter((r) => !matched.has(r));
          return { data: Array.from(matched), error: null };
        }
        return { data: null, error: null };
      };

      const chain = {
        select() {
          return chain;
        },
        insert(v) {
          op = 'insert';
          payload = v;
          return chain;
        },
        upsert(v) {
          op = 'upsert';
          payload = v;
          return chain;
        },
        update(v) {
          op = 'update';
          payload = v;
          return chain;
        },
        delete() {
          op = 'delete';
          return chain;
        },
        eq(col, val) {
          filters.push((r) => String(r?.[col]) === String(val));
          return chain;
        },
        neq(col, val) {
          filters.push((r) => String(r?.[col]) !== String(val));
          return chain;
        },
        in(col, vals) {
          const set = new Set((vals || []).map((x) => String(x)));
          filters.push((r) => set.has(String(r?.[col])));
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        range() {
          return chain;
        },
        async maybeSingle() {
          const res = execute();
          if (res.error) return res;
          const row = Array.isArray(res.data) ? res.data[0] || null : res.data || null;
          return { data: row, error: null };
        },
        then(resolve, reject) {
          return Promise.resolve(execute()).then(resolve, reject);
        },
      };

      return chain;
    },
  };
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => createInMemorySupabase(),
}));

import printSlipHandler from '../../pages/api/freerolls/[id]/print-slip';
import qualificationsHandler from '../../pages/api/freerolls/[id]/qualifications';
import launchTournamentHandler from '../../pages/api/freerolls/[id]/launch-tournament';
import operationsHandler from '../../pages/api/freerolls/[id]/operations';
import freerollsIndexHandler from '../../pages/api/freerolls/index';
import singleFreerollHandler from '../../pages/api/freerolls/[id]/index';
import clubTemplatesHandler from '../../pages/api/freerolls/club-templates';
import disputesHandler from '../../pages/api/freerolls/disputes';

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    headersSent: false,
    headers: {},
    redirectUrl: null,
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      this.headersSent = true;
      return this;
    },
    redirect(code, url) {
      this.statusCode = code;
      this.redirectUrl = url;
      this.headersSent = true;
      return this;
    },
  };
}

function mintSignedRsvpTokenWithJti({ freerollId, qualificationId, playerId, venueId, status = 'confirmed', jti }) {
  return createSignedRsvpToken({
    freerollId,
    qualificationId,
    playerId,
    venueId,
    status,
    jti,
  });
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'phase4-test-service-role-key';
  process.env.FREEROLL_RSVP_SIGNING_SECRET = 'phase4-test-rsvp-hmac-secret';
  mockDb.idCounter = 1;
  mockDb.staffActions = [];
  mockDb.staff = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', venue_id: 7, role: 'manager', display_name: 'Maya Manager' };
  mockDb.user = null;
  mockDb.rpcs = {};
  mockDb.tables = {
    poker_venues: [{ id: 7, name: 'The Lodge Card Club' }],
    commander_freerolls: [
      {
        id: FR_ID,
        venue_id: 7,
        name: 'Sunday $10,000 Cash Grinder',
        qualification_type: 'cash_hours',
        qualification_threshold: 20,
        prize_pool: 10000,
        status: 'qualifying',
        settings: {
          linked_tournament_id: T_ID,
          podium: { auto_seat_on_checkin: true, silent_cloudprnt: true, max_seats_per_table: 9 },
          payout_config: { preset: 'top_3_heavy', chop_policy: 'icm_allowed' },
          bonus_chips: { dealer_addon_enabled: true, dealer_addon_fee: 20, dealer_addon_chips: 5000 },
        },
      },
    ],
    commander_tournaments: [
      {
        id: T_ID,
        venue_id: 7,
        name: 'Sunday $10,000 Cash Grinder',
        status: 'scheduled',
        day_end_chip_counts: {},
      },
    ],
    commander_tournament_entries: [],
    commander_freeroll_qualifications: [
      {
        id: Q1_ID,
        freeroll_id: FR_ID,
        player_id: P1_ID,
        player_name: 'Alice Ace',
        hours_logged: 36,
        points_earned: 100,
        starting_chips: 15000,
        bonus_chips: 7000,
        dealer_addon_paid: true,
        dealer_addon_amount: 20,
        tier_label: 'Silver (35+ Hrs)',
        is_qualified: true,
        is_alternate: false,
        rsvp_status: 'confirmed',
        dispute_adjusted_minutes: 0,
      },
      {
        id: Q2_ID,
        freeroll_id: FR_ID,
        player_id: P2_ID,
        player_name: 'Bob Alternate-1',
        hours_logged: 19,
        points_earned: 90,
        starting_chips: 10000,
        bonus_chips: 0,
        is_qualified: false,
        is_alternate: true,
        seat_priority: 1,
        rsvp_status: 'pending',
        dispute_adjusted_minutes: 0,
      },
      {
        id: Q3_ID,
        freeroll_id: FR_ID,
        player_id: P3_ID,
        player_name: 'Charlie Alternate-2',
        hours_logged: 18.5,
        points_earned: 80,
        starting_chips: 10000,
        bonus_chips: 0,
        is_qualified: false,
        is_alternate: true,
        seat_priority: 2,
        rsvp_status: 'pending',
        dispute_adjusted_minutes: 0,
      },
    ],
    commander_freeroll_rsvp_nonces: [],
    commander_notifications: [],
    commander_print_jobs: [],
    commander_jackpot_ledger: [
      { id: 'led-1', venue_id: 7, pool_key: 'freeroll_promo_pool', balance_after_cents: 2500000 },
    ],
    commander_freeroll_club_templates: [],
    commander_freeroll_hour_disputes: [],
    commander_subscriptions: [
      { id: 'sub-7', venue_id: 7, owner_id: '88888888-8888-4888-8888-888888888888', status: 'active' },
      { id: 'sub-8', venue_id: 8, owner_id: '88888888-8888-4888-8888-888888888888', status: 'active' },
    ],
    commander_staff: [],
  };
});

describe('Phase 4.1 — Final Table Chop Calculator (Even, Chip, Exact Malmuth-Harville ICM) & 12-Level Structures', () => {
  it('computes even, chip, and exact Malmuth-Harville ICM chops with deterministic largest-stack remainder and tax flags', () => {
    const even = computeFreerollChop({
      remainingPlayers: [
        { player_id: P1_ID, player_name: 'Small', chips: 20000 },
        { player_id: P2_ID, player_name: 'Big', chips: 80000 },
        { player_id: P3_ID, player_name: 'Mid', chips: 50000 },
      ],
      remainingPayouts: [500, 300, 200],
      method: 'even',
    });
    expect(even.totalPool).toBe(1000);
    expect(even.payouts.map((p) => p.payout_amount)).toEqual([334, 333, 333]);
    expect(even.payouts[0].player_name).toBe('Big'); // +$1 remainder goes to largest stack
    expect(even.payouts.reduce((s, p) => s + p.payout_amount, 0)).toBe(1000);

    // Fractional-cent payouts sum to the exact cent
    const fractionalChip = computeFreerollChop({
      remainingPlayers: [
        { player_name: 'A', chips: 70000 },
        { player_name: 'B', chips: 30000 },
        { player_name: 'C', chips: 10000 },
      ],
      remainingPayouts: [333.5, 166.75, 100.1],
      method: 'chip',
    });
    const fracSum = Math.round(fractionalChip.payouts.reduce((s, p) => s + p.payout_amount, 0) * 100) / 100;
    expect(fracSum).toBe(600.35);

    // 3-player exact Malmuth-Harville verification: stacks [5000, 3000, 2000] on [500, 300, 200]
    // Exact equities: A = 383.92857..., B = 327.50, C = 288.57142...
    const icm3 = computeFreerollChop({
      remainingPlayers: [
        { player_name: 'A', chips: 5000 },
        { player_name: 'B', chips: 3000 },
        { player_name: 'C', chips: 2000 },
      ],
      remainingPayouts: [500, 300, 200],
      method: 'icm',
    });
    expect(icm3.payouts[0].exact_equity).toBe(383.93);
    expect(icm3.payouts[1].exact_equity).toBe(327.5);
    expect(icm3.payouts[2].exact_equity).toBe(288.57);
    expect(icm3.payouts.map((p) => p.payout_amount)).toEqual([384, 328, 288]);
    expect(icm3.payouts.reduce((s, p) => s + p.payout_amount, 0)).toBe(1000);

    // 10-player Final Table ICM chop with IRS $600 (1099-MISC) & $5,000 (W-2G) flagging
    const ft10Players = Array.from({ length: 10 }, (_, idx) => ({
      player_id: `p-${idx + 1}`,
      player_name: `FT Player ${idx + 1}`,
      chips: idx === 0 ? 450000 : (10 - idx) * 20000,
    }));
    const ft10Payouts = [15000, 9000, 5800, 3800, 2600, 1700, 1000, 600, 300, 200]; // sum = 40,000
    const icm10 = computeFreerollChop({
      remainingPlayers: ft10Players,
      remainingPayouts: ft10Payouts,
      method: 'icm',
    });
    expect(icm10.payouts).toHaveLength(10);
    expect(icm10.payouts.reduce((s, p) => s + p.payout_amount, 0)).toBe(40000);
    for (let i = 1; i < icm10.payouts.length; i += 1) {
      expect(icm10.payouts[i - 1].payout_amount).toBeGreaterThanOrEqual(icm10.payouts[i].payout_amount);
    }
    expect(icm10.hasW2g).toBe(true);
    expect(icm10.has1099).toBe(true);
    expect(icm10.payouts[0].requiresW2g).toBe(true);
    expect(icm10.payouts[0].tax_form).toBe('W-2G');
    expect(icm10.payouts.some((p) => p.requires1099 && !p.requiresW2g && p.tax_form === '1099-MISC')).toBe(true);
  });

  it('builds a validated 12-level blind_structure and exact payout_structure for TD clock pre-population', () => {
    const freeroll = {
      prize_pool: 5000,
      progressive_pool_accrued: 1000,
      settings: {
        progressive_pool: { enabled: true, rate_per_hour: 2, cap: 2000 },
        tournament_config: { starting_blinds: '100/200', blind_level_minutes: 20, big_blind_ante: true },
        payout_config: { preset: 'top_3_heavy' },
      },
    };
    const built = buildTournamentBlindAndPayoutPayload(freeroll);
    expect(built.blind_structure).toHaveLength(12);
    expect(built.blind_structure[0]).toEqual({
      level: 1,
      small_blind: 100,
      big_blind: 200,
      ante: 200,
      duration: 20,
    });
    const validation = validateBlindStructure(built.blind_structure);
    expect(validation.valid).toBe(true);
    expect(built.payout_structure).toHaveLength(3);
    expect(built.payout_structure.reduce((s, r) => s + r.amount, 0)).toBe(6000);
  });
});

describe('Phase 4.2 — Star CloudPRNT Podium Slips & /api/freerolls/[id]/print-slip', () => {
  it('formats seated TABLE X · SEAT Y thermal slips cleanly for CloudPRNT and enforces role + venue guards', async () => {
    const { receipt, jobRow } = buildFreerollPodiumSlipPayload({
      freeroll: mockDb.tables.commander_freerolls[0],
      qualification: mockDb.tables.commander_freeroll_qualifications[0],
      venueName: 'The Lodge Card Club',
      tableNumber: 4,
      seatNumber: 8,
      staffId: mockDb.staff.id,
      staffName: 'Maya Manager',
    });

    expect(receipt.seat_banner).toBe('TABLE 4 · SEAT 8');
    expect(receipt.base_chips).toBe(15000);
    expect(receipt.bonus_chips).toBe(2000); // 7000 total bonus minus 5000 paid dealer add-on (no double-count)
    expect(receipt.addon_chips).toBe(5000);
    expect(receipt.total_chips).toBe(22000);
    expect(receipt.verification_code).toMatch(/^FR-[0-9A-F]{8}$/);
    expect(jobRow.job_type).toBe('custom');
    expect(jobRow.source).toBe('freeroll_podium');
    expect(jobRow.receipt_count).toBe(1);

    const cloudText = formatPrintJobForCloudPrntText(jobRow);
    expect(cloudText).toContain('THE LODGE CARD CLUB');
    expect(cloudText).toContain('TABLE 4 · SEAT 8');
    expect(cloudText).toContain('ALICE ACE'); // as the paper receipt prints it
    expect(cloudText).toContain('22,000');

    // Dealer cannot queue print jobs
    mockDb.staff = { id: 'st-dealer', venue_id: 7, role: 'dealer' };
    const rForbidden = mockRes();
    await printSlipHandler(
      { method: 'POST', query: { id: FR_ID }, body: { qualification_id: Q1_ID } },
      rForbidden
    );
    expect(rForbidden.statusCode).toBe(403);

    // Cross-venue manager cannot print another venue's freeroll slip
    mockDb.staff = { id: 'st-other', venue_id: 99, role: 'manager' };
    const rCross = mockRes();
    await printSlipHandler(
      { method: 'POST', query: { id: FR_ID }, body: { qualification_id: Q1_ID } },
      rCross
    );
    expect(rCross.statusCode).toBe(403);

    // Authorized floor supervisor queues slip & records staff action
    mockDb.staff = { id: 'st-floor', venue_id: 7, role: 'floor', display_name: 'Frank Floor' };
    const rOk = mockRes();
    await printSlipHandler(
      {
        method: 'POST',
        query: { id: FR_ID },
        body: { qualification_id: Q1_ID, table_number: 3, seat_number: 7 },
      },
      rOk
    );
    expect(rOk.statusCode).toBe(200);
    expect(rOk.body.success).toBe(true);
    expect(rOk.body.data.print_job.payload.seat_banner).toBe('TABLE 3 · SEAT 7');
    expect(mockDb.tables.commander_print_jobs).toHaveLength(1);
    expect(mockDb.staffActions.some((a) => a.action === 'freeroll_print_podium_slip')).toBe(true);
  });
});

describe('Phase 4.3 — Single-Use Signed RSVP Nonces, Instant Alternate Promotion & 1-Scan Podium Auto-Seat', () => {
  it('consumes single-use signed RSVP jti nonces once (409 on replay) and promotes top alternate on decline', async () => {
    const declineToken = mintSignedRsvpTokenWithJti({
      freerollId: FR_ID,
      qualificationId: Q1_ID,
      playerId: P1_ID,
      venueId: 7,
      status: 'declined',
      jti: 'nonce-decline-q1-001',
    });

    // Unauthenticated GET link from SMS/Push is scanner-safe (L-07) and requires POST confirmation
    mockDb.staff = null;
    const rPreview = mockRes();
    await qualificationsHandler(
      { method: 'GET', query: { id: FR_ID, rsvp_token: declineToken }, headers: {} },
      rPreview
    );
    expect(rPreview.statusCode).toBe(200);
    expect(rPreview.body.data.confirmation_required).toBe(true);
    expect(rPreview.body.data.proposed_rsvp_status).toBe('declined');

    const rFirst = mockRes();
    await qualificationsHandler(
      { method: 'POST', query: { id: FR_ID }, body: { rsvp_token: declineToken }, headers: {} },
      rFirst
    );
    expect(rFirst.statusCode).toBe(200);
    expect(rFirst.body.data.rsvp_status).toBe('declined');
    expect(rFirst.body.data.promoted_alternate?.id).toBe(Q2_ID);

    // Top alternate (seat_priority = 1) was promoted and notified
    const q2 = mockDb.tables.commander_freeroll_qualifications.find((q) => q.id === Q2_ID);
    expect(q2.is_alternate).toBe(false);
    expect(q2.is_qualified).toBe(true);
    expect(mockDb.tables.commander_notifications).toHaveLength(1);
    expect(mockDb.tables.commander_notifications[0].player_id).toBe(P2_ID);

    // Second submission of the same single-use jti token is rejected with 409 TOKEN_ALREADY_USED
    const rReplay = mockRes();
    await qualificationsHandler(
      { method: 'POST', query: { id: FR_ID }, body: { rsvp_token: declineToken }, headers: {} },
      rReplay
    );
    expect(rReplay.statusCode).toBe(409);
    expect(rReplay.body.error.code).toBe('TOKEN_ALREADY_USED');
  });

  it('auto-seats checked-in qualifier via commander_freeroll_podium_autoseat and queues silent CloudPRNT slip', async () => {
    mockDb.rpcs.commander_freeroll_mark_attendance = async () => ({ data: 'ok', error: null });
    mockDb.rpcs.commander_freeroll_podium_autoseat = async (args) => ({
      data: {
        status: 'ok',
        entry_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        table_number: 2,
        seat_number: 5,
        total_chips: 22000,
        args_seen: args,
      },
      error: null,
    });

    const rCheckIn = mockRes();
    await qualificationsHandler(
      {
        method: 'PATCH',
        query: { id: FR_ID },
        body: { action: 'check_in', qualification_id: Q1_ID },
        headers: {},
      },
      rCheckIn
    );

    expect(rCheckIn.statusCode).toBe(200);
    expect(rCheckIn.body.seat_assignment).toEqual({
      table_number: 2,
      seat_number: 5,
      entry_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      total_chips: 22000,
    });
    expect(rCheckIn.body.print_job_id).toBeTruthy();
    expect(mockDb.tables.commander_print_jobs).toHaveLength(1);
    expect(mockDb.tables.commander_print_jobs[0].payload.seat_banner).toBe('TABLE 2 · SEAT 5');
  });
});

describe('Phase 4.4–4.6 — Launch Idempotency, Day 1 Bag Sync, Final Table Chop Gate & Audit Diffs', () => {
  it('enforces idempotency on launch-tournament when linked tournament is active and re-launches if cancelled', async () => {
    const rIdemp = mockRes();
    await launchTournamentHandler({ method: 'POST', query: { id: FR_ID }, body: {} }, rIdemp);
    expect(rIdemp.statusCode).toBe(200);
    expect(rIdemp.body.data.already_launched).toBe(true);
    expect(rIdemp.body.data.tournament_id).toBe(T_ID);
    expect(mockDb.tables.commander_tournaments).toHaveLength(1);

    // Mark existing tournament cancelled -> launches fresh tournament with 12-level blind_structure
    mockDb.tables.commander_tournaments[0].status = 'cancelled';
    const rFresh = mockRes();
    await launchTournamentHandler({ method: 'POST', query: { id: FR_ID }, body: {} }, rFresh);
    expect(rFresh.statusCode).toBe(201);
    expect(mockDb.tables.commander_tournaments).toHaveLength(2);
    const createdT = mockDb.tables.commander_tournaments[1];
    expect(createdT.blind_structure).toHaveLength(12);
    expect(createdT.payout_structure.length).toBeGreaterThanOrEqual(3);
  });

  it('syncs Day 1 bagged stacks and gates record_final_table_chop behind money roles + promo ledger rules', async () => {
    // Seed tournament day_end_chip_counts + entries
    const entryId = '99999999-1111-4111-8111-111111111111';
    mockDb.tables.commander_tournaments[0].day_end_chip_counts = {
      [entryId]: { player_name: 'Alice Ace', chips: 84500, day: 1 },
    };
    mockDb.tables.commander_tournament_entries.push({
      id: entryId,
      tournament_id: T_ID,
      player_id: P1_ID,
      player_name: 'Alice Ace',
      status: 'bagged',
      current_chips: 84500,
      metadata: { qualification_id: Q1_ID, bagged_chips: 84500 },
    });

    const rBags = mockRes();
    await operationsHandler(
      { method: 'POST', query: { id: FR_ID }, body: { action: 'sync_day1_bags' } },
      rBags
    );
    expect(rBags.statusCode).toBe(200);
    expect(rBags.body.data.synced_count).toBe(1);
    expect(rBags.body.data.total_bagged_chips).toBe(84500);
    expect(mockDb.tables.commander_freeroll_qualifications.find((q) => q.id === Q1_ID).bagged_chips).toBe(84500);

    // Verify bag-and-tag.js also contains the automatic Day 1 freeroll bridge
    expect(read('pages/api/tournaments/[id]/bag-and-tag.js')).toContain('syncLinkedFreerollBagsBestEffort');

    // Floor supervisor CANNOT approve a final-table chop (money gate!)
    mockDb.staff = { id: 'st-floor', venue_id: 7, role: 'floor' };
    const rFloorChop = mockRes();
    await operationsHandler(
      {
        method: 'POST',
        query: { id: FR_ID },
        body: {
          action: 'record_final_table_chop',
          method: 'icm',
          remaining_players: [
            { player_id: P1_ID, player_name: 'Alice Ace', chips: 90000 },
            { player_id: P2_ID, player_name: 'Bob King', chips: 60000 },
          ],
          remaining_payouts: [6000, 4000],
        },
      },
      rFloorChop
    );
    expect(rFloorChop.statusCode).toBe(403);

    // Manager records ICM chop, flags W-2G ($5,000+) & 1099-MISC ($600+), and debits promo fund
    mockDb.staff = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', venue_id: 7, role: 'manager', display_name: 'Maya' };
    const rChop = mockRes();
    await operationsHandler(
      {
        method: 'POST',
        query: { id: FR_ID },
        body: {
          action: 'record_final_table_chop',
          method: 'icm',
          debit_promo_fund: true,
          promo_fund_pool_key: 'freeroll_promo_pool',
          remaining_players: [
            { player_id: P1_ID, player_name: 'Alice Ace', chips: 90000 },
            { player_id: P2_ID, player_name: 'Bob King', chips: 60000 },
          ],
          remaining_payouts: [6000, 4000],
        },
      },
      rChop
    );
    expect(rChop.statusCode).toBe(200);
    expect(rChop.body.data.completed_payout_total).toBe(10000);
    // 2-player ICM on [6000, 4000] with 60%/40% chips: Alice = 0.6*6000 + 0.4*4000 = 5200 (W-2G!), Bob = 4800 (1099-MISC!)
    expect(rChop.body.data.completed_winners[0].payout_amount).toBe(5200);
    expect(rChop.body.data.completed_winners[0].requires_w2g).toBe(true);
    expect(rChop.body.data.completed_winners[1].payout_amount).toBe(4800);
    expect(rChop.body.data.completed_winners[1].requires_1099).toBe(true);
    expect(rChop.body.data.promo_ledger_debited).toBe(true);
    expect(mockDb.tables.commander_freerolls[0].chop_agreement.method).toBe('icm');
    expect(mockDb.tables.commander_freerolls[0].status).toBe('completed');
  });

  it('records before/after audit diffs and recurrence_rule on freeroll create, update, and delete', async () => {
    const diff = computeFreerollAuditDiff(
      {
        name: 'Old Name',
        status: 'upcoming',
        prize_pool: 2000,
        qualification_type: 'cash_hours',
        qualification_threshold: 15,
        scheduled_date: '2026-12-20T14:00',
        settings: { double_qualifier_voucher_value: 0, progressive_pool: { promo_fund_pool_key: '' } },
      },
      {
        name: 'New Name',
        status: 'qualifying',
        prize_pool: 5000,
        qualification_type: 'hybrid',
        qualification_threshold: 25,
        scheduled_date: '2026-12-21T14:00',
        settings: { double_qualifier_voucher_value: 50, progressive_pool: { promo_fund_pool_key: 'monthly_pool' } },
      }
    );
    expect(Object.keys(diff)).toEqual([
      'name',
      'status',
      'prize_pool',
      'qualification_type',
      'qualification_threshold',
      'scheduled_date',
      'double_qualifier_voucher_value',
      'promo_fund_pool_key',
    ]);
    expect(diff.prize_pool).toEqual({ before: 2000, after: 5000 });

    const recRule = buildRecurrenceRuleFromSettings(
      undefined,
      { recurring: { auto_rollover: true, cadence: 'monthly', carry_progressive_pool: true, next_spawned_freeroll_id: null } },
      { settings: { recurring: { auto_rollover: true, cadence: 'monthly' } } }
    );
    expect(recRule).toMatchObject({ auto_rollover: true, cadence: 'monthly' });

    const rCreate = mockRes();
    await freerollsIndexHandler(
      {
        method: 'POST',
        body: {
          name: 'Recurring Monthly $5K',
          prize_pool: 5000,
          settings: { recurring: { auto_rollover: true, cadence: 'monthly' } },
        },
      },
      rCreate
    );
    expect(rCreate.statusCode).toBe(201);
    expect(rCreate.body.data.freeroll.recurrence_rule.cadence).toBe('monthly');
    expect(mockDb.staffActions.some((a) => a.action === 'freeroll_created')).toBe(true);

    const rPatch = mockRes();
    await singleFreerollHandler(
      {
        method: 'PATCH',
        query: { id: FR_ID },
        body: { prize_pool: 12000, settings: { recurring: { auto_rollover: true, cadence: 'biweekly' } } },
      },
      rPatch
    );
    expect(rPatch.statusCode).toBe(200);
    expect(rPatch.body.data.freeroll.recurrence_rule.cadence).toBe('biweekly');
    const updAudit = mockDb.staffActions.find((a) => a.action === 'freeroll_updated');
    expect(updAudit.changes.prize_pool).toEqual({ before: 10000, after: 12000 });

    const rDel = mockRes();
    await singleFreerollHandler({ method: 'DELETE', query: { id: FR_ID } }, rDel);
    expect(rDel.statusCode).toBe(200);
    expect(mockDb.staffActions.some((a) => a.action === 'freeroll_cancelled')).toBe(true);
  });
});

describe('Phase 4.7 & 4.8 — Reusable Club Templates & Pre-Event Missing-Hours Dispute Queue', () => {
  it('saves, shares across same-operator sister venues, and deletes custom club presets with supervisor guards', async () => {
    const rSave = mockRes();
    await clubTemplatesHandler(
      {
        method: 'POST',
        body: {
          name: 'Lodge Weekday Morning Grinder',
          subtitle: '15 weekday cash hours + $1,500 GTD',
          category: 'Weekday Traffic',
          qualification_type: 'cash_hours',
          template_payload: { id: TPL_ID, prize_pool: 1500, qualification_threshold: 15 },
        },
      },
      rSave
    );
    expect(rSave.statusCode).toBe(201);
    const savedId = rSave.body.data.template.id;
    expect(rSave.body.data.template.operator_group_key).toBe('operator:88888888-8888-4888-8888-888888888888');

    // Sister venue 8 (owned by same operator) sees the shared preset on GET, but CANNOT delete venue 7's preset
    mockDb.staff = { id: 'st-sister', venue_id: 8, role: 'manager' };
    const rSisterGet = mockRes();
    await clubTemplatesHandler({ method: 'GET', query: {} }, rSisterGet);
    expect(rSisterGet.statusCode).toBe(200);
    expect(rSisterGet.body.data.templates.some((t) => t.id === savedId)).toBe(true);

    const rSisterDel = mockRes();
    await clubTemplatesHandler({ method: 'DELETE', query: { id: savedId } }, rSisterDel);
    expect(rSisterDel.statusCode).toBe(403);

    // Owning venue 7 supervisor deletes cleanly
    mockDb.staff = { id: 'st-mgr-7', venue_id: 7, role: 'manager' };
    const rDel = mockRes();
    await clubTemplatesHandler({ method: 'DELETE', query: { id: savedId } }, rDel);
    expect(rDel.statusCode).toBe(200);
    expect(mockDb.tables.commander_freeroll_club_templates).toHaveLength(0);
  });

  it('lets authenticated players submit pre-event hour disputes and recalculates qualification on supervisor approval', async () => {
    // Player 3 currently has 18.5 hours logged on a 20-hour threshold (not qualified yet)
    mockDb.staff = null;
    mockDb.user = { id: P3_ID };

    // Player cannot spoof another player's ID
    const rSpoof = mockRes();
    await disputesHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          action: 'submit',
          freeroll_id: FR_ID,
          player_id: P1_ID,
          session_date: '2026-12-13',
          claimed_minutes: 120,
        },
      },
      rSpoof
    );
    expect(rSpoof.statusCode).toBe(403);

    // Player submits valid 120-minute missing-hours claim
    const rSubmit = mockRes();
    await disputesHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          action: 'submit',
          freeroll_id: FR_ID,
          session_date: '2026-12-13',
          table_number: 6,
          claimed_minutes: 120,
          player_notes: 'Forgot to swipe out at Table 6 after 2hr session',
        },
      },
      rSubmit
    );
    expect(rSubmit.statusCode).toBe(201);
    const disputeId = rSubmit.body.data.dispute.id || DISP_ID;

    // Player GET sees only their own dispute
    const rMyList = mockRes();
    await disputesHandler({ method: 'GET', headers: {}, query: {} }, rMyList);
    expect(rMyList.statusCode).toBe(200);
    expect(rMyList.body.data.disputes).toHaveLength(1);

    // Floor supervisor approves 120 minutes -> 18.5h + 2.0h = 20.5h >= 20h threshold -> auto-qualifies!
    mockDb.user = null;
    mockDb.staff = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', venue_id: 7, role: 'floor', display_name: 'Floor' };
    const rApprove = mockRes();
    await disputesHandler(
      {
        method: 'POST',
        headers: { 'x-staff-session': 'mock' },
        body: {
          action: 'review',
          dispute_id: disputeId,
          decision: 'approved',
          approved_minutes: 120,
          reviewer_notes: 'Verified on Table 6 tablet log',
        },
      },
      rApprove
    );
    expect(rApprove.statusCode).toBe(200);
    expect(rApprove.body.data.total_approved_minutes).toBe(120);
    expect(rApprove.body.data.qualification.dispute_adjusted_minutes).toBe(120);
    expect(rApprove.body.data.qualification.hours_logged).toBe(20.5);
    expect(rApprove.body.data.qualification.is_qualified).toBe(true);
    expect(mockDb.staffActions.some((a) => a.action === 'freeroll_dispute_approved')).toBe(true);

    // Completed freerolls reject new player disputes
    mockDb.tables.commander_freerolls[0].status = 'completed';
    mockDb.staff = null;
    mockDb.user = { id: P3_ID };
    const rClosed = mockRes();
    await disputesHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          action: 'submit',
          freeroll_id: FR_ID,
          session_date: '2026-12-14',
          claimed_minutes: 60,
        },
      },
      rClosed
    );
    expect(rClosed.statusCode).toBe(409);
  });
});
