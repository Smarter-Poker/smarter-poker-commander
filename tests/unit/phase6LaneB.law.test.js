/**
 * Phase-6 Lane B Regression & Hardening Laws (LAW-RC64 to LAW-RC67)
 *
 * - LAW-RC64: Per-Denomination Chip-Tray Reconciliation Matrix (P6-18)
 * - LAW-RC65: Serialized Toke Drop-Box Seal & Two-Person Dual Custody (P6-19)
 * - LAW-RC66: 1-Click Post-Tournament Close & Publish Results Pack (P6-20)
 * - LAW-RC67: Tournament Dead-Stack / Blind-Out Audited Chip Tracker (P6-21),
 *             Legacy Ratchet Burn-Down (P6-13), & Phase-5/6 Canary Probe (P6-23)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHIP_DENOMS,
  CASH_BILL_DENOMS,
  computeChipDenomMatrix,
} from '../../src/lib/commander/chipDenomMatrix.js';
import { SATIN_DIALOG_IDS } from '../../src/components/commander/shared/staffRouteRegistry.js';
import { runCriticalApiCanaryChecks } from '../../src/lib/probe/loginBridgeProbe.mjs';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function mockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    body: null,
    headers,
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  return res;
}

describe('LAW-RC64: Per-Denomination Chip-Tray Reconciliation Matrix (P6-18)', () => {
  it('totals exact chip and cash bill denominations across all supported tiers', () => {
    expect(CHIP_DENOMS).toEqual([1, 5, 25, 100, 500, 1000, 5000]);
    expect(CASH_BILL_DENOMS).toEqual([1, 5, 10, 20, 50, 100]);

    const matrix = computeChipDenomMatrix({
      chips: { 1: 10, 5: 20, 25: 4, 100: 5, 500: 2, 1000: 1, 5000: 1 },
      bills: { 1: 5, 5: 2, 10: 1, 20: 5, 50: 2, 100: 3 },
    });

    expect(matrix.ok).toBe(true);
    // Chips: 10 + 100 + 100 + 500 + 1000 + 1000 + 5000 = 7710
    expect(matrix.chips_total_dollars).toBe(7710);
    expect(matrix.chips_total_cents).toBe(771000);
    // Bills: 5 + 10 + 10 + 100 + 100 + 300 = 525
    expect(matrix.bills_total_dollars).toBe(525);
    expect(matrix.bills_total_cents).toBe(52500);
    expect(matrix.grand_total_dollars).toBe(8235);
    expect(matrix.grand_total_cents).toBe(823500);
  });

  it('catches hidden offset variance when a missing $500 chip is masked by five extra $100 chips', () => {
    const matrix = computeChipDenomMatrix({
      chips: { 100: 15, 500: 1 },
      expected_chips: { 100: 10, 500: 2 },
    });

    expect(matrix.ok).toBe(true);
    expect(matrix.total_variance_dollars).toBe(0);
    expect(matrix.has_denomination_variance).toBe(true);
    expect(matrix.hidden_offset_variance).toBe(true);
    expect(matrix.variance_by_denomination).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'chip', denom: 100, variance_count: 5, variance_dollars: 500 }),
        expect.objectContaining({ kind: 'chip', denom: 500, variance_count: -1, variance_dollars: -500 }),
      ]),
    );
  });

  it('rejects negative counts, non-integers, and unsupported denominations', () => {
    const badNeg = computeChipDenomMatrix({ chips: { 500: -1 } });
    expect(badNeg.ok).toBe(false);
    expect(badNeg.errors[0]).toMatch(/Non-Negative Integer/);

    const badDenom = computeChipDenomMatrix({ chips: { 75: 2 } });
    expect(badDenom.ok).toBe(false);
    expect(badDenom.errors[0]).toMatch(/Unsupported Chip Denomination/);
  });

  it('wires denomination_breakdown validation into blind-shift-count.js and registers ChipDenomMatrixModal in SATIN_DIALOG_IDS', () => {
    const routeSrc = read('pages/api/cashier/blind-shift-count.js');
    expect(routeSrc).toContain('computeChipDenomMatrix');
    expect(routeSrc).toContain('INVALID_DENOMINATION_BREAKDOWN');
    expect(routeSrc).toContain('DENOMINATION_TOTAL_MISMATCH');

    expect(SATIN_DIALOG_IDS['cashier-chip-denom-matrix']).toBe(
      'src/components/commander/cashier/ChipDenomMatrixModal.jsx',
    );
    const modalSrc = read('src/components/commander/cashier/ChipDenomMatrixModal.jsx');
    expect(modalSrc).toContain('id="cashier-chip-denom-matrix"');
    expect(modalSrc).not.toContain('—');
  });
});

describe('LAW-RC65: Serialized Toke Drop-Box Seal & Two-Person Dual Custody (P6-19)', () => {
  const STAFF_A = '11111111-1111-4111-8111-111111111111';
  const STAFF_B = '22222222-2222-4222-8222-222222222222';

  beforeEach(() => {
    vi.resetModules();
  });

  it('enforces dual custody (counted_by !== verified_by -> 400 DUAL_CUSTODY_REQUIRED) and distinct seal numbers', async () => {
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: vi.fn(async () => ({ id: STAFF_A, venue_id: 42, role: 'manager', display_name: 'Alice' })),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: vi.fn(() => true),
      LIMITS: { read: {}, write: {} },
    }));
    vi.doMock('../../src/lib/commander/serviceRoleKey', () => ({
      requireServiceRoleKey: vi.fn(() => 'test-key'),
    }));
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: vi.fn(() => ({ from: vi.fn() })),
    }));

    const { default: handler } = await import('../../pages/api/dealers/toke-seals.js');

    // Same staff counting and verifying -> 400 DUAL_CUSTODY_REQUIRED
    const resSameStaff = mockRes();
    await handler(
      {
        method: 'POST',
        headers: {},
        body: {
          venue_id: 42,
          removed_seal_number: 'SEAL-1001',
          replacement_seal_number: 'SEAL-1002',
          counted_amount_dollars: 450,
          counted_by: STAFF_A,
          verified_by: STAFF_A,
        },
      },
      resSameStaff,
    );
    expect(resSameStaff.headers['cache-control']).toBe('private, no-store');
    expect(resSameStaff.statusCode).toBe(400);
    expect(resSameStaff.body?.error?.code).toBe('DUAL_CUSTODY_REQUIRED');

    // Identical removed & replacement seal -> 400 DUPLICATE_SEAL_NUMBER
    const resDupSeal = mockRes();
    await handler(
      {
        method: 'POST',
        headers: {},
        body: {
          venue_id: 42,
          removed_seal_number: 'SEAL-1001',
          replacement_seal_number: 'seal-1001',
          counted_amount_dollars: 450,
          counted_by: STAFF_A,
          verified_by: STAFF_B,
        },
      },
      resDupSeal,
    );
    expect(resDupSeal.statusCode).toBe(400);
    expect(resDupSeal.body?.error?.code).toBe('DUPLICATE_SEAL_NUMBER');
  });

  it('registers commander_toke_drop_seals in commander-schema-manifest.json and wires TokeDropSealPanel', () => {
    const manifest = JSON.parse(read('scripts/ci/commander-schema-manifest.json'));
    expect(manifest.tables.commander_toke_drop_seals).toBeDefined();
    expect(Object.keys(manifest.tables.commander_toke_drop_seals)).toEqual(
      expect.arrayContaining([
        'venue_id',
        'business_date',
        'table_number',
        'removed_seal_number',
        'replacement_seal_number',
        'counted_amount_dollars',
        'denomination_breakdown',
        'counted_by',
        'verified_by',
        'status',
        'notes',
      ]),
    );

    const panelSrc = read('src/components/commander/dealers/TokeDropSealPanel.jsx');
    expect(panelSrc).toContain('/api/commander/dealers/toke-seals');
    expect(panelSrc).toContain('apiFailed(res, json)');
    expect(panelSrc).not.toContain('—');
  });
});

describe('LAW-RC66: 1-Click Post-Tournament Close & Publish Results Pack (P6-20)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('rejects non-completed tournament without payouts (409) and builds zero-PII recap + W-2G/Hendon/GPI pack when completed', async () => {
    const STAFF_ID = '11111111-1111-4111-8111-111111111111';
    const TOURN_ID = '33333333-3333-4333-8333-333333333333';
    let mockStatus = 'running';
    let mockEntries = [];

    const mockSupabase = {
      from(table) {
        if (table === 'commander_tournaments') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: TOURN_ID,
                    venue_id: 42,
                    name: 'Saturday Deepstack',
                    status: mockStatus,
                    variant: 'NLH',
                    tournament_type: 'freezeout',
                    buyin_amount: 200,
                    buyin_fee: 40,
                    actual_prizepool: 12000,
                    guaranteed_pool: 10000,
                    final_payouts: [],
                    current_entries: 60,
                    scheduled_start: '2026-12-28T18:00:00Z',
                    ended_at: '2026-12-29T01:00:00Z',
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'commander_tournament_entries') {
          return {
            select: () => ({
              eq: async () => ({ data: mockEntries, error: null }),
            }),
          };
        }
        if (table === 'commander_tax_events') {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
      },
    };

    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: vi.fn(async () => ({ id: STAFF_ID, venue_id: 42, role: 'manager' })),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: vi.fn(() => true),
      LIMITS: { read: {}, write: {} },
    }));
    vi.doMock('../../src/lib/commander/serviceRoleKey', () => ({
      requireServiceRoleKey: vi.fn(() => 'test-key'),
    }));
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: vi.fn(() => mockSupabase),
    }));
    vi.doMock('../../src/lib/commander/audit', () => ({
      logAction: vi.fn(async () => {}),
    }));

    const { default: handler } = await import('../../pages/api/tournaments/[id]/publish-results-pack.js');

    // Running tournament with no payouts -> 409
    const resNotDone = mockRes();
    await handler({ method: 'POST', query: { id: TOURN_ID }, headers: {}, body: {} }, resNotDone);
    expect(resNotDone.statusCode).toBe(409);
    expect(resNotDone.body?.error?.code).toBe('TOURNAMENT_NOT_COMPLETED');

    // Completed tournament with ITM payouts including a >= $5,000 net W-2G winner
    mockStatus = 'completed';
    mockEntries = [
      {
        id: 'e1',
        player_id: 'p1',
        player_name: 'Jordan Rivera',
        finish_position: 1,
        payout_position: 1,
        payout_amount: 6000,
        payout_status: 'paid',
        paid_at: '2026-12-29T01:05:00Z',
        total_invested: 240,
        status: 'eliminated',
        bounty_winnings: 0,
      },
      {
        id: 'e2',
        player_id: 'p2',
        player_name: 'Sam Patel',
        finish_position: 2,
        payout_position: 2,
        payout_amount: 3500,
        payout_status: 'pending',
        paid_at: null,
        total_invested: 240,
        status: 'eliminated',
        bounty_winnings: 0,
      },
    ];

    const resOk = mockRes();
    await handler({ method: 'POST', query: { id: TOURN_ID }, headers: {}, body: {} }, resOk);
    expect(resOk.statusCode).toBe(200);
    expect(resOk.headers['cache-control']).toBe('private, no-store');
    expect(resOk.body.data.hendon_mob_rows).toHaveLength(2);
    expect(resOk.body.data.gpi_rows).toHaveLength(2);
    expect(resOk.body.data.itm_receipt_summary).toMatchObject({
      total_itm_count: 2,
      paid_count: 1,
      unpaid_count: 1,
      total_payouts_usd: 9500,
    });
    expect(resOk.body.data.w2g_summary.required_count).toBe(1);
    expect(resOk.body.data.w2g_summary.entries[0].net_win_usd).toBe(5760);

    // Zero PII in public_club_recap
    const recapJson = JSON.stringify(resOk.body.data.public_club_recap);
    expect(recapJson).not.toContain('player_id');
    expect(recapJson).not.toContain('phone');
    expect(recapJson).not.toContain('email');
    expect(recapJson).not.toContain('tin');
    expect(resOk.body.data.public_club_recap.finishers).toEqual([
      { place: 1, display_name: 'Jordan Rivera', payout_usd: 6000 },
      { place: 2, display_name: 'Sam Patel', payout_usd: 3500 },
    ]);
  });
});

describe('LAW-RC67: Dead-Stack Tracker (P6-21), Ratchet Burn-Down (P6-13) & Canary Probe (P6-23)', () => {
  it('registers commander_tournament_dead_stacks in manifest and enforces dead-stack validation', () => {
    const manifest = JSON.parse(read('scripts/ci/commander-schema-manifest.json'));
    expect(manifest.tables.commander_tournament_dead_stacks).toBeDefined();
    expect(Object.keys(manifest.tables.commander_tournament_dead_stacks)).toEqual(
      expect.arrayContaining([
        'venue_id',
        'tournament_id',
        'entry_id',
        'table_number',
        'seat_number',
        'player_name',
        'blinded_off_chips',
        'remaining_chips_after',
        'reason',
        'recorded_by',
        'notes',
      ]),
    );

    const routeSrc = read('pages/api/tournaments/[id]/dead-stacks.js');
    expect(routeSrc).toContain('guardStaff');
    expect(routeSrc).toContain('denyCrossVenue');
    expect(routeSrc).toContain('applyRateLimit');
    expect(routeSrc).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(routeSrc).toContain('total_dead_chips');
    expect(routeSrc).toContain('adjusted_expected_chips_in_play');
  });

  it('burns UNCHECKED_REQUESTS_CEILING in cashierHardening.law.test.js down to 0', () => {
    const hardeningSrc = read('tests/unit/cashierHardening.law.test.js');
    expect(hardeningSrc).toContain('const UNCHECKED_REQUESTS_CEILING = 0;');
  });

  it('probes all 6 Phase-5/Phase-6 routes for fail-closed 401 and Cache-Control no-store', async () => {
    const phase56Paths = [
      '/api/commander/tournaments/00000000-0000-0000-0000-000000000000/icm-chop',
      '/api/commander/cashier/chip-runner',
      '/api/commander/cashier/front-money',
      '/api/commander/admin/probe-health',
      '/api/commander/system/hardware-fleet',
      '/api/commander/admin/webhooks',
    ];

    const seen = new Set();
    const okFetch = vi.fn(async (url) => {
      const u = new URL(url);
      seen.add(u.pathname);
      if (u.pathname === '/api/commander/staff/verify-pin') {
        return Response.json({ success: true, data: { valid: false } }, { status: 200 });
      }
      return Response.json(
        { success: false, error: { code: 'AUTH_REQUIRED', message: 'Unauthorized' } },
        { status: 401, headers: { 'cache-control': 'private, no-store' } },
      );
    });

    const okReport = await runCriticalApiCanaryChecks({
      commander: 'https://commander.example',
      fetchImpl: okFetch,
      timeoutMs: 5000,
    });
    expect(okReport.ok).toBe(true);
    for (const p of phase56Paths) {
      expect(seen.has(p), `canary must probe ${p}`).toBe(true);
    }

    // Missing Cache-Control: no-store on a Phase-5/6 route MUST fail the canary
    const missingNoStoreFetch = vi.fn(async (url) => {
      const u = new URL(url);
      if (u.pathname === '/api/commander/staff/verify-pin') {
        return Response.json({ success: true, data: { valid: false } }, { status: 200 });
      }
      if (u.pathname === '/api/commander/cashier/front-money') {
        return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 });
      }
      return Response.json(
        { success: false, error: 'Unauthorized' },
        { status: 401, headers: { 'cache-control': 'private, no-store' } },
      );
    });
    const failedReport = await runCriticalApiCanaryChecks({
      commander: 'https://commander.example',
      fetchImpl: missingNoStoreFetch,
      timeoutMs: 5000,
    });
    expect(failedReport.ok).toBe(false);
    expect(failedReport.failures).toContainEqual(
      expect.objectContaining({
        code: 'commander_canary_front_money',
        ok: false,
        detail: expect.stringContaining('no-store'),
      }),
    );
  });
});
