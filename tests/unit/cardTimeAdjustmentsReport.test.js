/**
 * Unit & contract tests for the Manual Card Time Adjustments Report:
 *  1. GET /api/reports/card-time-adjustments:
 *     - Method guard (405), auth (401), role RBAC (403 for dealer/cashier/floor, 200 for owner/manager/admin)
 *     - Strict cross-venue isolation (403 on mismatched venue_id, venue always derived from staff.venue_id)
 *     - Accurate summary & by_staff aggregation (added, deducted, reversed, net manual minutes)
 *     - kind & actor substring filtering, date/range/custom windowing with venue timezone & rollover
 *     - Batched member name enrichment & is_reversed detection (in-window and cross-window/filtered)
 *  2. CardTimeAdjustmentsSection.jsx CSV formula-injection escaping and source contracts
 *  3. daily-summary.js mounting + role gate and reports/index.js deep-link card
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: handler, resolveCardTimeDateWindow } = await import('../../pages/api/reports/card-time-adjustments.js');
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

function seedVenueData() {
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
    ],
  });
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

  it('computes accurate summary, by_staff breakdown, member enrichment, and is_reversed flags', async () => {
    const res = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { venue_id: String(VENUE_A), date: REPORT_DATE },
    });
    expect(res.statusCode).toBe(200);
    const { summary, by_staff: byStaff, receipts } = res.body.data;

    // 6 receipts on 2026-12-12 in Venue A (R_NEXT_DAY_REV is on 2026-12-13; R_VENUE_B is Venue B).
    expect(receipts).toHaveLength(6);
    // Ordered newest-first.
    expect(receipts[0].id).toBe(R_SYSTEM_BAL);
    expect(receipts[receipts.length - 1].id).toBe(R_MANUAL_ADD_1);

    // Summary totals:
    // Manual Adds: R_MANUAL_ADD_1 (+120) + R_MANUAL_ADD_2 (+90) = 2 adds, 210 min
    // Manual Deducts: R_MANUAL_DEDUCT (-30) = 1 deduct, 30 min
    // Reversals in window: R_REVERSAL_1 (-120) = 1 reversal, 120 min
    // Net Manual Minutes: +120 - 30 - 120 + 90 = +60 (cashier +120 and system -60 excluded from net_manual_minutes)
    expect(summary).toEqual({
      total_count: 6,
      manual_add_count: 2,
      manual_add_minutes: 210,
      manual_deduct_count: 1,
      manual_deduct_minutes: 30,
      reversal_count: 1,
      reversal_minutes: 120,
      net_manual_minutes: 60,
    });

    // Staff breakdown sorted by total activity desc (count desc, then volume desc):
    // Dan Owner: 2 actions (90 add + 120 reversed = 210 vol, net -30)
    // Alice Manager: 2 actions (120 add + 30 deduct = 150 vol, net +90)
    // Pat Cashier: 1 action (120 add, net +120)
    // System: 1 action (60 deduct, net -60)
    expect(byStaff).toEqual([
      { actor_name: 'Dan Owner', count: 2, added_minutes: 90, deducted_minutes: 0, reversed_minutes: 120, net_minutes: -30 },
      { actor_name: 'Alice Manager', count: 2, added_minutes: 120, deducted_minutes: 30, reversed_minutes: 0, net_minutes: 90 },
      { actor_name: 'Pat Cashier', count: 1, added_minutes: 120, deducted_minutes: 0, reversed_minutes: 0, net_minutes: 120 },
      { actor_name: 'System', count: 1, added_minutes: 0, deducted_minutes: 60, reversed_minutes: 0, net_minutes: -60 },
    ]);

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

  it('filters accurately by kind and actor substring while preserving is_reversed', async () => {
    const manualRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_A),
      query: { date: REPORT_DATE, kind: 'manual' },
    });
    expect(manualRes.statusCode).toBe(200);
    expect(manualRes.body.data.receipts.map((r) => r.id).sort()).toEqual(
      [R_MANUAL_ADD_1, R_MANUAL_ADD_2, R_MANUAL_DEDUCT].sort(),
    );
    // Even with kind=manual (reversal excluded from response), R_MANUAL_ADD_1 is still flagged is_reversed=true!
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

    const badKindRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_A),
      query: { date: REPORT_DATE, kind: 'bogus' },
    });
    expect(badKindRes.statusCode).toBe(400);
  });

  it('supports custom date ranges, preset ranges, and limit capping with venue rollover hour', async () => {
    const customRes = await call(handler, {
      method: 'GET',
      headers: await staffHeader(OWNER_A),
      query: { range: 'custom', start_date: '2026-12-12', end_date: '2026-12-13', limit: '2' },
    });
    expect(customRes.statusCode).toBe(200);
    expect(customRes.body.data.total_matching).toBe(7);
    expect(customRes.body.data.receipts).toHaveLength(2);
    expect(customRes.body.data.truncated).toBe(true);
    expect(customRes.body.data.receipts[0].id).toBe(R_NEXT_DAY_REV);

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

    const win7d = resolveCardTimeDateWindow({ range: '7d' }, 'America/Chicago', 4, new Date('2026-12-13T18:00:00.000Z'));
    expect(win7d.startKey).toBe('2026-12-07');
    expect(win7d.endKey).toBe('2026-12-13');
    expect(win7d.startIso).toBe('2026-12-07T10:00:00.000Z');
  });
});

describe('CardTimeAdjustmentsSection CSV escaping & UI source contracts', () => {
  it('neutralizes spreadsheet formula prefixes (=, +, -, @) and RFC 4180 quotes CSV cells', () => {
    expect(escapeCsvCell('=CMD|"/C calc"!A0')).toBe('"\'=CMD|""/C calc""!A0"');
    expect(escapeCsvCell('+SUM(A1:A2)')).toBe('"\'+SUM(A1:A2)"');
    expect(escapeCsvCell('-120m')).toBe('"\'-120m"');
    expect(escapeCsvCell('@evil')).toBe('"\'@evil"');
    expect(escapeCsvCell('Bonus, VIP')).toBe('"Bonus, VIP"');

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
    ], 'America/Chicago');

    const lines = csv.split('\n');
    expect(lines[0]).toBe('Timestamp,Member,Card Number,Before Minutes,After Minutes,Delta Minutes,Kind,Reason,Staff,Status');
    expect(lines[1]).toContain('"\'=HYPERLINK(""http://bad"")"');
    expect(lines[1]).toContain('"\'+120m"');
    expect(lines[1]).toContain('"\'+Promo, ""Special"""');
    expect(lines[1]).toContain('"\'@Alice"');
    expect(lines[1]).toContain('Reversed');

    expect(formatSignedMinutes(45)).toBe('+45m');
    expect(formatSignedMinutes(-15)).toBe('-15m');
    expect(formatSignedMinutes(0)).toBe('0m');
    expect(formatKindLabel('manual')).toBe('Manual');
    expect(formatKindLabel('reversal')).toBe('Reversal');
    expect(formatKindLabel('adjustment')).toBe('Cashier / System');
  });

  it('CardTimeAdjustmentsSection.jsx satisfies Satin, deep-link, zero em/en dash, and zero emoji laws', () => {
    const sectionSrc = readFileSync(join(ROOT, 'src/components/commander/reports/CardTimeAdjustmentsSection.jsx'), 'utf8');
    expect(sectionSrc).toContain('id="card-time-adjustments"');
    expect(sectionSrc).toContain('/api/commander/reports/card-time-adjustments');
    expect(sectionSrc).toContain('Manual Time Adjustments');
    expect(sectionSrc).toContain('Export CSV');
    expect(sectionSrc).toContain('Manual Added');
    expect(sectionSrc).toContain('Manual Deducted');
    expect(sectionSrc).toContain('Reversed');
    expect(sectionSrc).toContain('Net Manual Change');
    expect(sectionSrc).toContain('/commander/members/${r.member_id}');
    expect(sectionSrc).toContain("!== 'card-time'");
    expect(sectionSrc).toContain('scrollIntoView');
    expect(sectionSrc).toContain('SatinButton');
    expect(sectionSrc).toContain('SatinChip');
    expect(sectionSrc).toContain('CommanderMetricCard');
    expect(sectionSrc).not.toMatch(/<button\b/);
    expect(sectionSrc).not.toMatch(/<h1\b/);

    // Zero em dashes, zero en dashes, zero emojis across all created/edited files.
    const apiSrc = readFileSync(join(ROOT, 'pages/api/reports/card-time-adjustments.js'), 'utf8');
    const dailySrc = readFileSync(join(ROOT, 'pages/commander/reports/daily-summary.js'), 'utf8');
    const hubSrc = readFileSync(join(ROOT, 'pages/commander/reports/index.js'), 'utf8');
    for (const [label, src] of [
      ['card-time-adjustments.js', apiSrc],
      ['CardTimeAdjustmentsSection.jsx', sectionSrc],
    ]) {
      expect(src, `${label} must contain zero em dashes`).not.toContain('\u2014');
      expect(src, `${label} must contain zero en dashes`).not.toContain('\u2013');
      expect(src, `${label} must contain zero emojis`).not.toMatch(/\p{Extended_Pictographic}/u);
    }

    // daily-summary.js mounts CardTimeAdjustmentsSection gated by MANAGER_ROLES.
    expect(dailySrc).toContain('CardTimeAdjustmentsSection');
    expect(dailySrc).toContain('hasRole(staff, MANAGER_ROLES)');
    expect(dailySrc).toContain('date={requestedDate}');

    // reports/index.js has direct navigation card to /commander/reports/daily-summary?section=card-time.
    expect(hubSrc).toContain('Manual Time Adjustments');
    expect(hubSrc).toContain('/commander/reports/daily-summary?section=card-time');
  });
});
