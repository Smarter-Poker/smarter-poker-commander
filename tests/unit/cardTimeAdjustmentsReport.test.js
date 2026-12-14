/**
 * Unit & contract tests for the Manual Card Time Adjustments Report:
 *  1. GET /api/reports/card-time-adjustments:
 *     - Method guard (405), auth (401), role RBAC (403 for dealer/cashier/floor, 200 for owner/manager/admin)
 *     - Strict cross-venue isolation (403 on mismatched venue_id, venue always derived from staff.venue_id)
 *     - DB-level kind pushdown before pagination & deterministic newest-first ordering (created_at desc, id desc)
 *     - Accurate 100% reconciled summary <-> by_staff aggregation across all/manual/reversal/adjustment
 *     - Composite actor_id grouping (duplicate names never merge), exact actor_id filtering, and available_staff preservation
 *     - Query param aliases (from/to, startDate/endDate), case-insensitive TODAY, and venue rollover hour
 *     - Un-truncated export=1 JSON & format=csv payloads, plus distinct truncated vs scan_capped flags
 *     - Batched member name enrichment & is_reversed detection (in-window and cross-window/filtered)
 *  2. reportExport.js & CardTimeAdjustmentsSection.jsx CSV formula-injection escaping (including whitespace/newline prefixes)
 *  3. CardTimeAdjustmentsSection.jsx, daily-summary.js, and reports/index.js UI & live-sync contracts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { REPORT_SHORTCUTS, reportToolHref } from '../../src/components/commander/reports/reportTools';
import { REPORT_TOOLS } from '../../src/lib/commander/cobaltWorkspaceTools';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const {
  default: handler,
  resolveCardTimeDateWindow,
  readNewestReceipts,
  MAX_SCAN_ROWS,
} = await import('../../pages/api/reports/card-time-adjustments.js');
const { clearVenueTimeZoneCache } = await import('../../src/lib/commander/venueTimeZone.js');
const {
  buildCardTimeAdjustmentsCsv,
  escapeCsvCell,
  formatSignedMinutes,
  formatKindLabel,
} = await import('../../src/components/commander/reports/CardTimeAdjustmentsSection.jsx');

const ROOT = join(__dirname, '..', '..');
const VENUE_A = 1996;
const VENUE_B = 2042;

const OWNER_A = staffRow('10000000-0000-4000-8000-000000000001', VENUE_A, 'owner', { display_name: 'Dan Owner' });
const MANAGER_A = staffRow('10000000-0000-4000-8000-000000000002', VENUE_A, 'manager', { display_name: 'Alice Manager' });
const ADMIN_A = staffRow('10000000-0000-4000-8000-000000000003', VENUE_A, 'admin', { display_name: 'Bob Admin' });
const FLOOR_A = staffRow('10000000-0000-4000-8000-000000000004', VENUE_A, 'floor', { display_name: 'Frank Floor' });
const CASHIER_A = staffRow('10000000-0000-4000-8000-000000000005', VENUE_A, 'cashier', { display_name: 'Pat Cashier' });
const DEALER_A = staffRow('10000000-0000-4000-8000-000000000006', VENUE_A, 'dealer', { display_name: 'Dana Dealer' });

const MEMBER_1 = '20000000-0000-4000-8000-000000000001';
const MEMBER_2 = '20000000-0000-4000-8000-000000000002';
const MEMBER_B = '20000000-0000-4000-8000-000000000099';

const R_MANUAL_ADD_1 = '30000000-0000-4000-8000-000000000001';
const R_MANUAL_ADD_2 = '30000000-0000-4000-8000-000000000002';
const R_MANUAL_DEDUCT = '30000000-0000-4000-8000-000000000003';
const R_REVERSAL_1 = '30000000-0000-4000-8000-000000000004';
const R_CASHIER_ADJ = '30000000-0000-4000-8000-000000000005';
const R_SYSTEM_BAL = '30000000-0000-4000-8000-000000000006';
const R_NEXT_DAY_REV = '30000000-0000-4000-8000-000000000007';
const R_VENUE_B = '30000000-0000-4000-8000-000000000099';

// Business day 2026-12-12 in America/Chicago with rollover_hour=4 spans:
// 2026-12-12T10:00:00.000Z .. 2026-12-13T09:59:59.999Z
const REPORT_DATE = '2026-12-12';

function seedVenueData(extraReceipts = []) {
  clearVenueTimeZoneCache();
  return harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Club JAQK', timezone: 'America/Chicago', state: 'TX' },
      { id: VENUE_B, name: 'Other Club', timezone: 'America/Chicago', state: 'TX' },
    ],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        desk_customization: { tc_config: { business_day_rollover_hour: 4 } },
      },
      {
        venue_id: VENUE_B,
        desk_customization: { tc_config: { business_day_rollover_hour: 4 } },
      },
    ],
    commander_staff: [OWNER_A, MANAGER_A, ADMIN_A, FLOOR_A, CASHIER_A, DEALER_A],
    commander_members: [
      { id: MEMBER_1, venue_id: VENUE_A, first_name: 'Phil', last_name: 'Ivey', member_number: 'JAQK-1001' },
      { id: MEMBER_2, venue_id: VENUE_A, first_name: 'Daniel', last_name: 'Negreanu', member_number: 'JAQK-1002' },
      { id: MEMBER_B, venue_id: VENUE_B, first_name: 'Secret', last_name: 'Player', member_number: 'OTH-9999' },
    ],
    commander_card_time_receipts: [
      {
        id: R_MANUAL_ADD_1,
        venue_id: VENUE_A,
        member_id: MEMBER_1,
        member_number: 'JAQK-1001',
        before_minutes: 60,
        after_minutes: 180,
        actor_id: MANAGER_A.id,
        actor_name: 'Alice Manager',
        reason: 'VIP Promo Bonus',
        kind: 'manual',
        operation_id: '40000000-0000-4000-8000-000000000001',
        request_hash: 'secret-hash-1',
        reverses_id: null,
        created_at: '2026-12-12T15:00:00.000Z',
      },
      {
        id: R_MANUAL_DEDUCT,
        venue_id: VENUE_A,
        member_id: MEMBER_1,
        member_number: 'JAQK-1001',
        before_minutes: 180,
        after_minutes: 150,
        actor_id: MANAGER_A.id,
        actor_name: 'Alice Manager',
        reason: 'Correction For Entry Error',
        kind: 'manual',
        operation_id: '40000000-0000-4000-8000-000000000002',
        request_hash: 'secret-hash-2',
        reverses_id: null,
        created_at: '2026-12-12T16:00:00.000Z',
      },
      {
        id: R_REVERSAL_1,
        venue_id: VENUE_A,
        member_id: MEMBER_1,
        member_number: 'JAQK-1001',
        before_minutes: 150,
        after_minutes: 30,
        actor_id: OWNER_A.id,
        actor_name: 'Dan Owner',
        reason: 'Duplicate Promo Reversed',
        kind: 'reversal',
        operation_id: '40000000-0000-4000-8000-000000000003',
        request_hash: 'secret-hash-3',
        reverses_id: R_MANUAL_ADD_1,
        created_at: '2026-12-12T17:00:00.000Z',
      },
      {
        id: R_MANUAL_ADD_2,
        venue_id: VENUE_A,
        member_id: MEMBER_2,
        member_number: null,
        before_minutes: 0,
        after_minutes: 90,
        actor_id: OWNER_A.id,
        actor_name: 'Dan Owner',
        reason: 'Welcome Bonus',
        kind: 'manual',
        operation_id: '40000000-0000-4000-8000-000000000004',
        request_hash: 'secret-hash-4',
        reverses_id: null,
        created_at: '2026-12-12T18:00:00.000Z',
      },
      {
        id: R_CASHIER_ADJ,
        venue_id: VENUE_A,
        member_id: MEMBER_2,
        member_number: 'JAQK-1002',
        before_minutes: 90,
        after_minutes: 210,
        actor_id: CASHIER_A.id,
        actor_name: 'Pat Cashier',
        reason: 'Cashier Time Purchase',
        kind: 'adjustment',
        operation_id: '40000000-0000-4000-8000-000000000005',
        request_hash: 'secret-hash-5',
        reverses_id: null,
        created_at: '2026-12-12T19:00:00.000Z',
      },
      {
        id: R_SYSTEM_BAL,
        venue_id: VENUE_A,
        member_id: MEMBER_2,
        member_number: 'JAQK-1002',
        before_minutes: 210,
        after_minutes: 150,
        actor_id: null,
        actor_name: null,
        reason: 'Card Balance Changed',
        kind: 'balance_change',
        operation_id: null,
        request_hash: null,
        reverses_id: null,
        created_at: '2026-12-12T20:00:00.000Z',
      },
      // Next business day reversal of R_MANUAL_ADD_2 (proves cross-window is_reversed detection)
      {
        id: R_NEXT_DAY_REV,
        venue_id: VENUE_A,
        member_id: MEMBER_2,
        member_number: 'JAQK-1002',
        before_minutes: 150,
        after_minutes: 60,
        actor_id: ADMIN_A.id,
        actor_name: 'Bob Admin',
        reason: 'Next Day Audit Reversal',
        kind: 'reversal',
        operation_id: '40000000-0000-4000-8000-000000000006',
        request_hash: 'secret-hash-6',
        reverses_id: R_MANUAL_ADD_2,
        created_at: '2026-12-13T14:00:00.000Z',
      },
      // Venue B row that must never leak to Venue A
      {
        id: R_VENUE_B,
        venue_id: VENUE_B,
        member_id: MEMBER_B,
        member_number: 'OTH-9999',
        before_minutes: 0,
        after_minutes: 500,
        actor_id: 'other-staff',
        actor_name: 'Other Manager',
        reason: 'Other Venue Bonus',
        kind: 'manual',
        operation_id: '40000000-0000-4000-8000-000000000099',
        request_hash: 'secret-hash-b',
        reverses_id: null,
        created_at: '2026-12-12T15:30:00.000Z',
      },
      ...extraReceipts,
    ],
  });
}

function assertSummaryReconcilesWithByStaff(summary, byStaff, label) {
  const sum = (field) => byStaff.reduce((acc, s) => acc + Number(s[field] || 0), 0);
  expect(sum('count'), `${label}: count`).toBe(summary.total_count);
  expect(sum('added_minutes'), `${label}: total_added_minutes`).toBe(summary.total_added_minutes);
  expect(summary.total_added_minutes, `${label}: manual+system added`).toBe(
    summary.manual_add_minutes + summary.system_added_minutes,
  );
  expect(sum('deducted_minutes'), `${label}: total_deducted_minutes`).toBe(summary.total_deducted_minutes);
  expect(summary.total_deducted_minutes, `${label}: manual+system deducted`).toBe(
    summary.manual_deduct_minutes + summary.system_deducted_minutes,
  );
  expect(sum('reversed_minutes'), `${label}: reversal_minutes`).toBe(summary.reversal_minutes);
  expect(sum('net_minutes'), `${label}: total_net_minutes`).toBe(summary.total_net_minutes);
  expect(summary.total_net_minutes, `${label}: net_manual+system_net`).toBe(
    summary.net_manual_minutes + summary.system_net_minutes,
  );
  expect(summary.net_manual_minutes, `${label}: manual_add-deduct+reversal_net`).toBe(
    summary.manual_add_minutes - summary.manual_deduct_minutes + summary.reversal_net_minutes,
  );
  expect(sum('manual_added_minutes'), `${label}: manual_added_minutes`).toBe(summary.manual_add_minutes);
  expect(sum('manual_deducted_minutes'), `${label}: manual_deducted_minutes`).toBe(summary.manual_deduct_minutes);
  expect(sum('system_net_minutes'), `${label}: system_net_minutes`).toBe(summary.system_net_minutes);
}

describe('GET /api/reports/card-time-adjustments', () => {
  beforeEach(() => {
    seedVenueData();
  });

  it('rejects non-GET methods with 405 and unauthenticated calls with 401', async () => {
    const postRes = await call(handler, {
      method: 'POST',
      headers: await staffHeader(OWNER_A),
      query: { date: REPORT_DATE },
    });
    expect(postRes.statusCode).toBe(405);
    expect(postRes.headers['cache-control']).toBe('private, no-store');

    const anonRes = await call(handler, {
      method: 'GET',
      query: { date: REPORT_DATE },
    });
    expect(anonRes.statusCode).toBe(401);
  });

  it('enforces MANAGER_ROLES: returns 403 for dealer, cashier, floor and 200 for owner, manager, admin', async () => {
    for (const deniedStaff of [DEALER_A, CASHIER_A, FLOOR_A]) {
      const res = await call(handler, {
        method: 'GET',
        headers: await staffHeader(deniedStaff),
        query: { venue_id: String(VENUE_A), date: REPORT_DATE },
      });
      expect(res.statusCode, `role ${deniedStaff.role} must be denied`).toBe(403);
      expect(res.body.success).toBe(false);
    }

    for (const allowedStaff of [OWNER_A, MANAGER_A, ADMIN_A]) {
      const res = await call(handler, {
        method: 'GET',
        headers: await staffHeader(allowedStaff),
        query: { venue_id: String(VENUE_A), date: REPORT_DATE },
      });
      expect(res.statusCode, `role ${allowedStaff.role} must be allowed`).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.headers['cache-control']).toBe('private, no-store');
    }
  });

  it('enforces cross-venue isolation: 403 on mismatched venue_id and never leaks other venues', async () => {
    const crossRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { venue_id: String(VENUE_B), date: REPORT_DATE },
    });
    expect(crossRes.statusCode).toBe(403);
    expect(crossRes.body.success).toBe(false);
    expect(crossRes.body.error.code).toBe('WRONG_VENUE');

    // Even when venue_id query param is omitted, it scopes strictly to staff.venue_id.
    const ownRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { date: REPORT_DATE },
    });
    expect(ownRes.statusCode).toBe(200);
    expect(ownRes.body.data.venue_id).toBe(VENUE_A);
    expect(ownRes.body.data.receipts.some((r) => r.id === R_VENUE_B)).toBe(false);
  });

  it('computes accurate reconciled summary, by_staff breakdown, available_staff, member enrichment, and is_reversed flags', async () => {
    const res = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { venue_id: String(VENUE_A), date: REPORT_DATE },
    });
    expect(res.statusCode).toBe(200);
    const { summary, by_staff: byStaff, available_staff: availableStaff, receipts } = res.body.data;

    // 6 receipts on 2026-12-12 in Venue A (R_NEXT_DAY_REV is on 2026-12-13; R_VENUE_B is Venue B).
    expect(receipts).toHaveLength(6);
    // Ordered newest-first.
    expect(receipts[0].id).toBe(R_SYSTEM_BAL);
    expect(receipts[receipts.length - 1].id).toBe(R_MANUAL_ADD_1);

    // Reconciled summary totals:
    // Manual Adds: R_MANUAL_ADD_1 (+120) + R_MANUAL_ADD_2 (+90) = 2 adds, 210 min
    // Manual Deducts: R_MANUAL_DEDUCT (-30) = 1 deduct, 30 min
    // Reversals in window: R_REVERSAL_1 (-120) = 1 reversal, 120 min (net -120)
    // Net Manual Minutes: +120 - 30 - 120 + 90 = +60
    // System/Cashier Adjustments: R_CASHIER_ADJ (+120) + R_SYSTEM_BAL (-60) = 2 entries, net +60
    // Overall Totals: added 330, deducted 90, net +120
    expect(summary).toEqual({
      total_count: 6,
      manual_add_count: 2,
      manual_add_minutes: 210,
      manual_deduct_count: 1,
      manual_deduct_minutes: 30,
      reversal_count: 1,
      reversal_minutes: 120,
      reversal_net_minutes: -120,
      net_manual_minutes: 60,
      system_adjustment_count: 2,
      system_added_minutes: 120,
      system_deducted_minutes: 60,
      system_net_minutes: 60,
      total_added_minutes: 330,
      total_deducted_minutes: 90,
      total_net_minutes: 120,
      hourly_rate: null,
      manager_threshold_minutes: 240,
      estimated_value_added: null,
      estimated_value_deducted: null,
      estimated_value_net: null,
      high_value_count: 0,
    });

    // Staff breakdown includes actor_id + manual/system/overall columns sorted by activity desc.
    expect(byStaff).toEqual([
      {
        actor_id: OWNER_A.id,
        actor_name: 'Dan Owner',
        count: 2,
        manual_added_minutes: 90,
        manual_deducted_minutes: 0,
        system_net_minutes: 0,
        added_minutes: 90,
        deducted_minutes: 0,
        reversed_minutes: 120,
        net_minutes: -30,
        estimated_value_net: null,
        high_value_count: 0,
      },
      {
        actor_id: MANAGER_A.id,
        actor_name: 'Alice Manager',
        count: 2,
        manual_added_minutes: 120,
        manual_deducted_minutes: 30,
        system_net_minutes: 0,
        added_minutes: 120,
        deducted_minutes: 30,
        reversed_minutes: 0,
        net_minutes: 90,
        estimated_value_net: null,
        high_value_count: 0,
      },
      {
        actor_id: CASHIER_A.id,
        actor_name: 'Pat Cashier',
        count: 1,
        manual_added_minutes: 0,
        manual_deducted_minutes: 0,
        system_net_minutes: 120,
        added_minutes: 120,
        deducted_minutes: 0,
        reversed_minutes: 0,
        net_minutes: 120,
        estimated_value_net: null,
        high_value_count: 0,
      },
      {
        actor_id: null,
        actor_name: 'System',
        count: 1,
        manual_added_minutes: 0,
        manual_deducted_minutes: 0,
        system_net_minutes: -60,
        added_minutes: 0,
        deducted_minutes: 60,
        reversed_minutes: 0,
        net_minutes: -60,
        estimated_value_net: null,
        high_value_count: 0,
      },
    ]);
    expect(availableStaff).toEqual(byStaff);
    assertSummaryReconcilesWithByStaff(summary, byStaff, 'all');

    // Member enrichment and delta calculation.
    const byId = Object.fromEntries(receipts.map((r) => [r.id, r]));
    expect(byId[R_MANUAL_ADD_1].member_name).toBe('Phil Ivey');
    expect(byId[R_MANUAL_ADD_1].delta_minutes).toBe(120);
    expect(byId[R_MANUAL_ADD_1].is_reversed).toBe(true);
    expect(byId[R_MANUAL_ADD_1].request_hash).toBeUndefined();

    // R_MANUAL_ADD_2 had null member_number on receipt -> falls back to member's member_number,
    // AND was reversed on the next day -> is_reversed is STILL true!
    expect(byId[R_MANUAL_ADD_2].member_name).toBe('Daniel Negreanu');
    expect(byId[R_MANUAL_ADD_2].member_number).toBe('JAQK-1002');
    expect(byId[R_MANUAL_ADD_2].delta_minutes).toBe(90);
    expect(byId[R_MANUAL_ADD_2].is_reversed).toBe(true);

    expect(byId[R_MANUAL_DEDUCT].delta_minutes).toBe(-30);
    expect(byId[R_MANUAL_DEDUCT].is_reversed).toBe(false);
    expect(byId[R_SYSTEM_BAL].actor_name).toBe('System');
  });

  it('pushes kind filter into Postgres before pagination and orders deterministically by created_at desc, id desc', async () => {
    const db = harness.db;
    const origFrom = db.client.from;
    const receiptQueries = [];

    db.client.from = (tableName) => {
      const builder = origFrom(tableName);
      if (tableName !== 'commander_card_time_receipts') return builder;
      const trace = { eq: [], in: [], order: [], range: [] };
      receiptQueries.push(trace);
      const wrap = (method) => {
        const orig = builder[method].bind(builder);
        builder[method] = (...args) => {
          trace[method].push(args);
          return orig(...args);
        };
      };
      wrap('eq');
      wrap('in');
      wrap('order');
      wrap('range');
      return builder;
    };

    const headers = await staffHeader(MANAGER_A);

    receiptQueries.length = 0;
    const manualRes = await call(handler, { method: 'GET', headers, query: { date: REPORT_DATE, kind: 'manual' } });
    expect(manualRes.statusCode).toBe(200);
    expect(receiptQueries[0].eq).toContainEqual(['kind', 'manual']);
    expect(receiptQueries[0].order).toEqual([
      ['created_at', { ascending: false }],
      ['id', { ascending: false }],
    ]);
    expect(receiptQueries[0].range).toEqual([[0, 999]]);
    assertSummaryReconcilesWithByStaff(manualRes.body.data.summary, manualRes.body.data.by_staff, 'manual');

    receiptQueries.length = 0;
    const revRes = await call(handler, { method: 'GET', headers, query: { date: REPORT_DATE, kind: 'reversal' } });
    expect(revRes.statusCode).toBe(200);
    expect(receiptQueries[0].eq).toContainEqual(['kind', 'reversal']);
    assertSummaryReconcilesWithByStaff(revRes.body.data.summary, revRes.body.data.by_staff, 'reversal');

    receiptQueries.length = 0;
    const adjRes = await call(handler, { method: 'GET', headers, query: { date: REPORT_DATE, kind: 'adjustment' } });
    expect(adjRes.statusCode).toBe(200);
    expect(receiptQueries[0].in).toContainEqual(['kind', ['adjustment', 'balance_change']]);
    expect(adjRes.body.data.summary.system_adjustment_count).toBe(2);
    expect(adjRes.body.data.summary.system_added_minutes).toBe(120);
    expect(adjRes.body.data.summary.system_deducted_minutes).toBe(60);
    expect(adjRes.body.data.summary.system_net_minutes).toBe(60);
    assertSummaryReconcilesWithByStaff(adjRes.body.data.summary, adjRes.body.data.by_staff, 'adjustment');

    receiptQueries.length = 0;
    const allRes = await call(handler, { method: 'GET', headers, query: { date: REPORT_DATE, kind: 'all' } });
    expect(allRes.statusCode).toBe(200);
    expect(receiptQueries[0].eq.some(([col]) => col === 'kind')).toBe(false);
    expect(receiptQueries[0].in.some(([col]) => col === 'kind')).toBe(false);
    assertSummaryReconcilesWithByStaff(allRes.body.data.summary, allRes.body.data.by_staff, 'all');
  });

  it('readNewestReceipts preserves the newest rows deterministically on scan cap (no random UUID subset)', async () => {
    // Deliberately give OLDER rows lexicographically SMALLER UUIDs and NEWER rows LARGER UUIDs,
    // plus identical created_at ties to verify created_at desc, id desc ordering.
    const syntheticRows = [
      { id: '00000000-0000-4000-8000-000000000001', created_at: '2026-12-12T10:00:00.000Z' },
      { id: '00000000-0000-4000-8000-000000000002', created_at: '2026-12-12T11:00:00.000Z' },
      { id: '00000000-0000-4000-8000-000000000003', created_at: '2026-12-12T12:00:00.000Z' },
      { id: 'ffffffff-0000-4000-8000-000000000001', created_at: '2026-12-12T18:00:00.000Z' },
      { id: 'ffffffff-0000-4000-8000-000000000002', created_at: '2026-12-12T18:00:00.000Z' },
      { id: 'eeeeeeee-0000-4000-8000-000000000001', created_at: '2026-12-12T19:00:00.000Z' },
      { id: 'dddddddd-0000-4000-8000-000000000001', created_at: '2026-12-12T20:00:00.000Z' },
    ];
    harness.reset({ commander_card_time_receipts: syntheticRows });

    const capped = await readNewestReceipts(
      () => harness.db.client.from('commander_card_time_receipts').select('id, created_at'),
      { maxRows: 4, pageSize: 2 },
    );
    expect(capped.scanCapped).toBe(true);
    expect(capped.rows.map((r) => r.id)).toEqual([
      'dddddddd-0000-4000-8000-000000000001',
      'eeeeeeee-0000-4000-8000-000000000001',
      'ffffffff-0000-4000-8000-000000000002',
      'ffffffff-0000-4000-8000-000000000001',
    ]);

    const exact = await readNewestReceipts(
      () => harness.db.client.from('commander_card_time_receipts').select('id, created_at'),
      { maxRows: 7, pageSize: 2 },
    );
    expect(exact.scanCapped).toBe(false);
    expect(exact.rows).toHaveLength(7);
  });

  it('filters accurately by kind, actor substring, and exact actor_id while keeping duplicate names separate and preserving available_staff', async () => {
    const manualRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_A),
      query: { date: REPORT_DATE, kind: 'manual' },
    });
    expect(manualRes.statusCode).toBe(200);
    expect(manualRes.body.data.receipts.map((r) => r.id).sort()).toEqual(
      [R_MANUAL_ADD_1, R_MANUAL_ADD_2, R_MANUAL_DEDUCT].sort(),
    );
    // Even with kind=manual (reversal excluded from DB query), R_MANUAL_ADD_1 is still flagged is_reversed=true!
    const add1 = manualRes.body.data.receipts.find((r) => r.id === R_MANUAL_ADD_1);
    expect(add1.is_reversed).toBe(true);

    const revRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_A),
      query: { date: REPORT_DATE, kind: 'reversal' },
    });
    expect(revRes.statusCode).toBe(200);
    expect(revRes.body.data.receipts.map((r) => r.id)).toEqual([R_REVERSAL_1]);

    const adjRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_A),
      query: { date: REPORT_DATE, kind: 'adjustment' },
    });
    expect(adjRes.statusCode).toBe(200);
    expect(adjRes.body.data.receipts.map((r) => r.id).sort()).toEqual([R_CASHIER_ADJ, R_SYSTEM_BAL].sort());

    const actorRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_A),
      query: { date: REPORT_DATE, actor: 'alice' },
    });
    expect(actorRes.statusCode).toBe(200);
    expect(actorRes.body.data.receipts.map((r) => r.id).sort()).toEqual([R_MANUAL_ADD_1, R_MANUAL_DEDUCT].sort());
    expect(actorRes.body.data.by_staff).toHaveLength(1);
    expect(actorRes.body.data.by_staff[0].actor_name).toBe('Alice Manager');
    // available_staff still preserves all 4 venue staff members so filter chips remain selectable.
    expect(actorRes.body.data.available_staff).toHaveLength(4);

    // Seed two distinct staff with identical display_name "Dan" plus "Dana" to prove zero collision/merging.
    const DAN_2_ID = '10000000-0000-4000-8000-000000000098';
    const DANA_ID = '10000000-0000-4000-8000-000000000097';
    seedVenueData([
      {
        id: '30000000-0000-4000-8000-000000000011',
        venue_id: VENUE_A,
        member_id: MEMBER_1,
        member_number: 'JAQK-1001',
        before_minutes: 0,
        after_minutes: 45,
        actor_id: DAN_2_ID,
        actor_name: 'Dan Owner',
        reason: 'Second Dan Same Name',
        kind: 'manual',
        operation_id: null,
        reverses_id: null,
        created_at: '2026-12-12T20:30:00.000Z',
      },
      {
        id: '30000000-0000-4000-8000-000000000012',
        venue_id: VENUE_A,
        member_id: MEMBER_2,
        member_number: 'JAQK-1002',
        before_minutes: 0,
        after_minutes: 30,
        actor_id: DANA_ID,
        actor_name: 'Dana Owner',
        reason: 'Substring Prefix Collision Test',
        kind: 'manual',
        operation_id: null,
        reverses_id: null,
        created_at: '2026-12-12T20:45:00.000Z',
      },
    ]);

    const allWithDups = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { date: REPORT_DATE },
    });
    expect(allWithDups.statusCode).toBe(200);
    const danBuckets = allWithDups.body.data.by_staff.filter((s) => s.actor_name === 'Dan Owner');
    expect(danBuckets).toHaveLength(2);
    expect(danBuckets.map((s) => s.actor_id).sort()).toEqual([OWNER_A.id, DAN_2_ID].sort());

    // Exact actor_id filters ONLY OWNER_A (not DAN_2_ID and not Dana Owner) while keeping available_staff intact.
    const exactIdRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { date: REPORT_DATE, actor_id: OWNER_A.id },
    });
    expect(exactIdRes.statusCode).toBe(200);
    expect(exactIdRes.body.data.receipts.map((r) => r.id).sort()).toEqual([R_REVERSAL_1, R_MANUAL_ADD_2].sort());
    expect(exactIdRes.body.data.by_staff).toHaveLength(1);
    expect(exactIdRes.body.data.by_staff[0].actor_id).toBe(OWNER_A.id);
    expect(exactIdRes.body.data.available_staff).toHaveLength(6);

    // Null actor_id (__null__ + actor_name=System) isolates System rows cleanly.
    const systemOnlyRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { date: REPORT_DATE, actor_id: '__null__', actor_name: 'System' },
    });
    expect(systemOnlyRes.statusCode).toBe(200);
    expect(systemOnlyRes.body.data.receipts.map((r) => r.id)).toEqual([R_SYSTEM_BAL]);
    expect(systemOnlyRes.body.data.available_staff).toHaveLength(6);

    const badKindRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_A),
      query: { date: REPORT_DATE, kind: 'bogus' },
    });
    expect(badKindRes.statusCode).toBe(400);
  });

  it('supports custom date ranges, from/to & startDate/endDate aliases, case-insensitive TODAY, and limit capping', async () => {
    const customRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { range: 'custom', start_date: '2026-12-12', end_date: '2026-12-13', limit: '2' },
    });
    expect(customRes.statusCode).toBe(200);
    expect(customRes.body.data.total_matching).toBe(7);
    expect(customRes.body.data.receipts).toHaveLength(2);
    expect(customRes.body.data.truncated).toBe(true);
    expect(customRes.body.data.scan_capped).toBe(false);
    expect(customRes.body.data.receipts[0].id).toBe(R_NEXT_DAY_REV);

    // from/to aliases without explicit range=custom
    const fromToRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { from: '2026-12-12', to: '2026-12-13' },
    });
    expect(fromToRes.statusCode).toBe(200);
    expect(fromToRes.body.data.total_matching).toBe(7);
    expect(fromToRes.body.data.date_range.start_date).toBe('2026-12-12');
    expect(fromToRes.body.data.date_range.end_date).toBe('2026-12-13');

    // Case-insensitive TODAY
    const upperTodayRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { date: 'TODAY' },
    });
    expect(upperTodayRes.statusCode).toBe(200);

    const capRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { date: REPORT_DATE, limit: '99999' },
    });
    expect(capRes.statusCode).toBe(200);
    expect(capRes.body.data.filters.limit).toBe(2000);

    const badRange = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { range: 'custom', start_date: '2026-12-14', end_date: '2026-12-12' },
    });
    expect(badRange.statusCode).toBe(400);

    const now = new Date('2026-12-13T18:00:00.000Z');
    const win7d = resolveCardTimeDateWindow({ range: '7d' }, 'America/Chicago', 4, now);
    expect(win7d.startKey).toBe('2026-12-07');
    expect(win7d.endKey).toBe('2026-12-13');
    expect(win7d.startIso).toBe('2026-12-07T10:00:00.000Z');

    const winFromTo = resolveCardTimeDateWindow({ from: '2026-12-01', to: '2026-12-05' }, 'America/Chicago', 4, now);
    expect(winFromTo.startKey).toBe('2026-12-01');
    expect(winFromTo.endKey).toBe('2026-12-05');

    const winStartEnd = resolveCardTimeDateWindow({ startDate: '2026-12-02', endDate: '2026-12-06' }, 'America/Chicago', 4, now);
    expect(winStartEnd.startKey).toBe('2026-12-02');
    expect(winStartEnd.endKey).toBe('2026-12-06');

    const winTodayUpper = resolveCardTimeDateWindow({ date: 'TODAY' }, 'America/Chicago', 4, now);
    expect(winTodayUpper.startKey).toBe('2026-12-13');
    expect(winTodayUpper.endKey).toBe('2026-12-13');
  });

  it('supports un-truncated export=1 (up to MAX_SCAN_ROWS) and direct format=csv downloads', async () => {
    // Seed 510 rows in Venue A on REPORT_DATE so default 500 limit truncates while export=1 returns all.
    const bulkRows = Array.from({ length: 510 }, (_, idx) => {
      const sec = String(idx % 60).padStart(2, '0');
      const min = String(Math.floor(idx / 60) % 60).padStart(2, '0');
      return {
        id: `30000000-0000-4000-8000-${String(idx + 100).padStart(12, '0')}`,
        venue_id: VENUE_A,
        member_id: MEMBER_1,
        member_number: 'JAQK-1001',
        before_minutes: 60,
        after_minutes: 75,
        actor_id: MANAGER_A.id,
        actor_name: 'Alice Manager',
        reason: idx === 0 ? ' =CMD|"/C calc"!A0' : `Bulk Bonus ${idx}`,
        kind: 'manual',
        operation_id: null,
        reverses_id: null,
        created_at: `2026-12-12T14:${min}:${sec}.000Z`,
      };
    });
    seedVenueData(bulkRows);
    const headers = await staffHeader(OWNER_A);

    const pagedRes = await call(handler, {
      method: 'GET',
      headers,
      query: { date: REPORT_DATE },
    });
    expect(pagedRes.statusCode).toBe(200);
    expect(pagedRes.body.data.total_matching).toBe(516);
    expect(pagedRes.body.data.receipts).toHaveLength(500);
    expect(pagedRes.body.data.truncated).toBe(true);
    expect(pagedRes.body.data.scan_capped).toBe(false);

    const exportJsonRes = await call(handler, {
      method: 'GET',
      headers,
      query: { date: REPORT_DATE, export: '1' },
    });
    expect(exportJsonRes.statusCode).toBe(200);
    expect(exportJsonRes.body.data.filters.limit).toBe(MAX_SCAN_ROWS);
    expect(exportJsonRes.body.data.filters.export).toBe(true);
    expect(exportJsonRes.body.data.receipts).toHaveLength(516);
    expect(exportJsonRes.body.data.truncated).toBe(false);

    const csvRes = await call(handler, {
      method: 'GET',
      headers,
      query: { date: REPORT_DATE, format: 'csv' },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csvRes.headers['x-content-type-options']).toBe('nosniff');
    expect(csvRes.headers['content-disposition']).toContain('manual-time-adjustments-2026-12-12-all.csv');
    const csvBody = String(csvRes.body);
    expect(csvBody.startsWith('\uFEFF')).toBe(true);
    const csvLines = csvBody.slice(1).split('\n');
    expect(csvLines[0]).toBe(
      'Timestamp,Member,Card Number,Before Minutes,After Minutes,Delta Minutes,Formatted Change,Kind,Reason,Staff,Status,Estimated Value ($),High Value Flag',
    );
    expect(csvLines).toHaveLength(517); // header + 516 rows
    expect(csvBody).toContain('"\' =CMD|""/C calc""!A0"');
  });
});

describe('CardTimeAdjustmentsSection CSV escaping & UI source contracts', () => {
  it('neutralizes spreadsheet formula prefixes (=, +, -, @, tab, CR) including whitespace/newline prefixes and RFC 4180 quotes CSV cells', () => {
    expect(escapeCsvCell('=CMD|"/C calc"!A0')).toBe('"\'=CMD|""/C calc""!A0"');
    expect(escapeCsvCell('+SUM(A1:A2)')).toBe('"\'+SUM(A1:A2)"');
    expect(escapeCsvCell('-120m')).toBe('"\'-120m"');
    expect(escapeCsvCell('-1')).toBe('"\'-1"');
    expect(escapeCsvCell('@evil')).toBe('"\'@evil"');
    expect(escapeCsvCell(' =CMD|"/C calc"!A0')).toBe('"\' =CMD|""/C calc""!A0"');
    expect(escapeCsvCell('   +1+1')).toBe('"\'   +1+1"');
    expect(escapeCsvCell('\n=1+1')).toBe('"\'\n=1+1"');
    expect(escapeCsvCell('\r\n-1+1')).toBe('"\'\r\n-1+1"');
    expect(escapeCsvCell('\t=1')).toBe('"\'\t=1"');
    expect(escapeCsvCell('Bonus, VIP')).toBe('"Bonus, VIP"');
    expect(escapeCsvCell('Plain Value')).toBe('Plain Value');
    expect(escapeCsvCell(60)).toBe('60');
    expect(escapeCsvCell(0)).toBe('0');
    expect(escapeCsvCell('  Normal Text')).toBe('  Normal Text');

    const csv = buildCardTimeAdjustmentsCsv([
      {
        created_at: '2026-12-12T15:00:00.000Z',
        member_name: '=HYPERLINK("http://bad")',
        member_number: 'JAQK-1001',
        before_minutes: 60,
        after_minutes: 180,
        delta_minutes: 120,
        kind: 'manual',
        reason: '+Promo, "Special"',
        actor_name: '@Alice',
        is_reversed: true,
      },
      {
        created_at: '2026-12-12T16:00:00.000Z',
        member_name: 'Phil Ivey',
        member_number: 'JAQK-1001',
        before_minutes: 180,
        after_minutes: 150,
        delta_minutes: -30,
        kind: 'manual',
        reason: ' =EVIL()',
        actor_name: 'Alice Manager',
        is_reversed: false,
      },
    ], 'America/Chicago');

    const lines = csv.split('\n');
    expect(lines[0]).toBe(
      'Timestamp,Member,Card Number,Before Minutes,After Minutes,Delta Minutes,Formatted Change,Kind,Reason,Staff,Status,Estimated Value ($),High Value',
    );
    expect(lines[1]).toContain('"\'=HYPERLINK(""http://bad"")"');
    expect(lines[1]).toContain(',60,180,120,"\'+120m",Manual,');
    expect(lines[1]).toContain('"\'+Promo, ""Special"""');
    expect(lines[1]).toContain('"\'@Alice"');
    expect(lines[1]).toContain('Reversed,,No');
    expect(lines[2]).toContain(',180,150,"\'-30","\'-30m",Manual,"\' =EVIL()",Alice Manager,Active,,No');

    expect(formatSignedMinutes(45)).toBe('+45m');
    expect(formatSignedMinutes(-15)).toBe('-15m');
    expect(formatSignedMinutes(0)).toBe('0m');
    expect(formatKindLabel('manual')).toBe('Manual');
    expect(formatKindLabel('reversal')).toBe('Reversal');
    expect(formatKindLabel('adjustment')).toBe('Cashier / System');
  });

  it('CardTimeAdjustmentsSection.jsx satisfies silent refresh, CSV reuse, range switcher, scroll settle, Satin, zero em/en dash, and zero emoji laws', () => {
    const sectionSrc = readFileSync(join(ROOT, 'src/components/commander/reports/CardTimeAdjustmentsSection.jsx'), 'utf8');
    expect(sectionSrc).toContain('id="card-time-adjustments"');
    expect(sectionSrc).toContain('/api/commander/reports/card-time-adjustments');
    expect(sectionSrc).toContain('Manual Time Adjustments');
    expect(sectionSrc).toContain('Export CSV');
    expect(sectionSrc).toContain('Manual Added');
    expect(sectionSrc).toContain('Manual Deducted');
    expect(sectionSrc).toContain('Reversed');
    expect(sectionSrc).toContain('Net Manual Change');
    expect(sectionSrc).toContain('Cashier / System Added');
    expect(sectionSrc).toContain('Net Cashier / System Change');
    expect(sectionSrc).toContain('Selected Day');
    expect(sectionSrc).toContain('Last 7 Days');
    expect(sectionSrc).toContain('Last 30 Days');
    expect(sectionSrc).toContain('(Full Business Day)');
    expect(sectionSrc).toContain('/commander/members/${r.member_id}');
    expect(sectionSrc).toContain("!== 'card-time'");
    expect(sectionSrc).toContain('scrollIntoView');
    expect(sectionSrc).toContain('requestAnimationFrame');
    expect(sectionSrc).toContain('if (loading || scrolledRef.current) return;');
    expect(sectionSrc).toContain('hasLoadedRef');
    expect(sectionSrc).toContain('const showInitialSpinner = loading && !hasLoadedRef.current;');
    expect(sectionSrc).toContain('available_staff');
    expect(sectionSrc).toContain("params.set('actor_id'");
    expect(sectionSrc).toContain('scan_capped');
    expect(sectionSrc).toContain('receipts.length < totalMatching');
    // handleExportCsv delegates directly to buildCardTimeAdjustmentsCsv and fetches export=1 when truncated.
    const exportBlock = sectionSrc.slice(
      sectionSrc.indexOf('const handleExportCsv ='),
      sectionSrc.indexOf('const handleStaffChipClick ='),
    );
    expect(exportBlock).toContain('buildCardTimeAdjustmentsCsv(exportReceipts, exportTimeZone)');
    expect(exportBlock).toContain('reportData?.truncated');
    expect(exportBlock).toContain('forExport: true');

    expect(sectionSrc).toContain('SatinButton');
    expect(sectionSrc).toContain('SatinChip');
    expect(sectionSrc).toContain('CommanderMetricCard');
    expect(sectionSrc).not.toMatch(/<button\b/);
    expect(sectionSrc).not.toMatch(/<h1\b/);
    expect(sectionSrc).not.toContain('window.open(');

    // Zero em dashes, zero en dashes, zero emojis across Lane F3 files.
    const apiSrc = readFileSync(join(ROOT, 'pages/api/reports/card-time-adjustments.js'), 'utf8');
    const dailySrc = readFileSync(join(ROOT, 'pages/commander/reports/daily-summary.js'), 'utf8');
    const hubSrc = readFileSync(join(ROOT, 'pages/commander/reports/index.js'), 'utf8');
    for (const [label, src] of [
      ['card-time-adjustments.js', apiSrc],
      ['CardTimeAdjustmentsSection.jsx', sectionSrc],
      ['daily-summary.js', dailySrc],
      ['reports/index.js', hubSrc],
    ]) {
      expect(src, `${label} must contain zero em dashes`).not.toContain('\u2014');
      expect(src, `${label} must contain zero en dashes`).not.toContain('\u2013');
      expect(src, `${label} must contain zero emojis`).not.toMatch(/\p{Extended_Pictographic}/u);
    }

    // daily-summary.js wires members sync, focus/storage staff re-read, and shiftLabel prop.
    expect(dailySrc).toContain('CardTimeAdjustmentsSection');
    expect(dailySrc).toContain('hasRole(staff, MANAGER_ROLES)');
    expect(dailySrc).toContain('date={requestedDate}');
    expect(dailySrc).toContain("shiftLabel={shift !== 'all' ? shiftLabel : ''}");
    expect(dailySrc).toContain("entities: ['tables', 'waitlist', 'cashier', 'tournaments', 'members']");
    expect(dailySrc).toContain("window.addEventListener('focus', syncStaff)");
    expect(dailySrc).toContain("window.addEventListener('storage', syncStaff)");

    // The extracted catalog retains the card-time deep link and carries valid
    // date context through the exact helper used by the hub's navigation handler.
    const manualTime = REPORT_SHORTCUTS.find((tool) => tool.label === 'Manual Time Adjustments');
    expect(manualTime).toMatchObject({
      href: '/commander/reports/daily-summary?section=card-time', supportsRange: true,
    });
    expect(reportToolHref(manualTime, { range: 'month' }))
      .toBe('/commander/reports/daily-summary?section=card-time&range=month');
    expect(reportToolHref(manualTime, { range: 'custom', start: '2026-12-01', end: '2026-12-14' }))
      .toBe('/commander/reports/daily-summary?section=card-time&range=custom&start=2026-12-01&end=2026-12-14');
    expect(reportToolHref(manualTime, { range: 'custom', start: '', end: '2026-12-14' })).toBe(manualTime.href);
    expect(hubSrc).toContain('<ReportToolCatalog onNavigate={navigateToReport} />');
    expect(hubSrc).toContain('router.push(reportToolHref(report, { range: dateRange, start: customStart, end: customEnd }))');
    const catalogSrc = readFileSync(join(ROOT, 'src/components/commander/reports/ReportToolCatalog.jsx'), 'utf8');
    expect(catalogSrc).toContain('REPORT_SHORTCUTS.map');
    expect(catalogSrc).toContain('onClick={() => onNavigate(tool)}');
    expect(hubSrc).toContain('const TOTAL_REPORTS = REPORT_TOOLS.length;');
    expect(REPORT_TOOLS).toHaveLength(20);
    expect(hubSrc).not.toContain('All 14 Club Commander Reports');
  });
});
