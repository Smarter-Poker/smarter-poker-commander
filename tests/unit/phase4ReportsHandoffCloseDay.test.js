/**
 * Phase 4 Lane P3 Unit & Source Contract Tests:
 *  1. Dollar-value impact & high-value anomaly flagging in GET /api/reports/card-time-adjustments
 *     (with and without time_billing_rate, custom threshold, positive/negative/reversal math, CSV columns, graceful settings fallback)
 *  2. CSV & zero-popup hidden-iframe printable shift packet in src/lib/commander/reportExport.js
 *     (buildCardTimeAdjustmentsCsv, buildCardTimeReportPrintHtml XSS escaping & plain print CSS, printCardTimeReportHtml lifecycle)
 *  3. Shift Handoff & Close Day card-time reconciliation in pages/api/shift-handoff.js & pages/api/close-day.js
 *     (accurate business-day summaries, zero regression to existing response fields, graceful empty/error handling)
 *  4. UI & product law source contracts on CardTimeAdjustmentsSection.jsx, shift-handoff.js, and close-day.js
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => {}) }));

const { default: reportHandler } = await import('../../pages/api/reports/card-time-adjustments.js');
const { default: shiftHandoffHandler, normalizeHandoff } = await import('../../pages/api/shift-handoff.js');
const { default: closeDayHandler } = await import('../../pages/api/close-day.js');
const { clearVenueTimeZoneCache } = await import('../../src/lib/commander/venueTimeZone.js');
const { businessDateKey, businessDayRange } = await import('../../src/lib/commander/businessDate.js');
const {
  CARD_TIME_CSV_HEADERS,
  buildCardTimeAdjustmentsCsv,
  buildCardTimeReportPrintHtml,
  printCardTimeReportHtml,
} = await import('../../src/lib/commander/reportExport.js');

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const VENUE_ID = 1996;
const OWNER = staffRow('10000000-0000-4000-8000-000000000001', VENUE_ID, 'owner', { display_name: 'Dan Owner' });
const MANAGER = staffRow('10000000-0000-4000-8000-000000000002', VENUE_ID, 'manager', { display_name: 'Alice Manager' });
const FLOOR = staffRow('10000000-0000-4000-8000-000000000003', VENUE_ID, 'floor', { display_name: 'Frank Floor' });

const MEMBER_1 = '20000000-0000-4000-8000-000000000001';
const MEMBER_2 = '20000000-0000-4000-8000-000000000002';

const REPORT_DATE = '2026-12-12';

function seedReportFixture({ settings = undefined, extraReceipts = [] } = {}) {
  clearVenueTimeZoneCache();
  const venueSettings = settings === undefined
    ? [{
        venue_id: VENUE_ID,
        time_billing_rate: 15,
        manual_time_manager_threshold_minutes: 180,
        desk_customization: { tc_config: { business_day_rollover_hour: 4 } },
      }]
    : settings;

  return harness.reset({
    poker_venues: [
      { id: VENUE_ID, name: 'Club JAQK', timezone: 'America/Chicago', state: 'TX' },
    ],
    commander_venue_settings: venueSettings,
    commander_staff: [OWNER, MANAGER, FLOOR],
    commander_members: [
      { id: MEMBER_1, venue_id: VENUE_ID, first_name: 'Phil', last_name: 'Ivey', member_number: 'JAQK-1001', time_balance_minutes: 300 },
      { id: MEMBER_2, venue_id: VENUE_ID, first_name: 'Daniel', last_name: 'Negreanu', member_number: 'JAQK-1002', time_balance_minutes: 120 },
    ],
    commander_card_time_receipts: [
      // +240m manual add -> $60.00 @ $15/hr, high value (>= 180 and >= 240)
      {
        id: '30000000-0000-4000-8000-000000000001',
        venue_id: VENUE_ID,
        member_id: MEMBER_1,
        member_number: 'JAQK-1001',
        before_minutes: 60,
        after_minutes: 300,
        actor_id: MANAGER.id,
        actor_name: 'Alice Manager',
        reason: 'VIP High Roller Comp',
        kind: 'manual',
        reverses_id: null,
        created_at: '2026-12-12T15:00:00.000Z',
      },
      // -45m manual deduct -> -$11.25 @ $15/hr, not high value
      {
        id: '30000000-0000-4000-8000-000000000002',
        venue_id: VENUE_ID,
        member_id: MEMBER_1,
        member_number: 'JAQK-1001',
        before_minutes: 300,
        after_minutes: 255,
        actor_id: MANAGER.id,
        actor_name: 'Alice Manager',
        reason: 'Seat Fee Correction',
        kind: 'manual',
        reverses_id: null,
        created_at: '2026-12-12T16:00:00.000Z',
      },
      // -180m reversal -> -$45.00 @ $15/hr, high value at threshold=180 (not at default 240)
      {
        id: '30000000-0000-4000-8000-000000000003',
        venue_id: VENUE_ID,
        member_id: MEMBER_2,
        member_number: 'JAQK-1002',
        before_minutes: 240,
        after_minutes: 60,
        actor_id: OWNER.id,
        actor_name: 'Dan Owner',
        reason: 'Duplicate Promo Reversal',
        kind: 'reversal',
        reverses_id: '30000000-0000-4000-8000-000000000001',
        created_at: '2026-12-12T17:00:00.000Z',
      },
      // +60m cashier/system adjustment -> +$15.00 @ $15/hr, not high value
      {
        id: '30000000-0000-4000-8000-000000000004',
        venue_id: VENUE_ID,
        member_id: MEMBER_2,
        member_number: 'JAQK-1002',
        before_minutes: 60,
        after_minutes: 120,
        actor_id: OWNER.id,
        actor_name: 'Dan Owner',
        reason: 'Cashier Purchase',
        kind: 'adjustment',
        reverses_id: null,
        created_at: '2026-12-12T18:00:00.000Z',
      },
      ...extraReceipts,
    ],
  });
}

describe('1. Dollar-value impact & high-value anomaly tagging in GET /api/reports/card-time-adjustments', () => {
  beforeEach(() => {
    seedReportFixture();
  });

  it('computes rounded-to-cents dollar estimates and high-value flags across receipts, by_staff, summary, and CSV', async () => {
    const headers = await staffHeader(OWNER);
    const res = await call(reportHandler, {
      method: 'GET',
      headers,
      query: { venue_id: String(VENUE_ID), date: REPORT_DATE },
    });
    expect(res.statusCode).toBe(200);
    const { summary, by_staff: byStaff, receipts } = res.body.data;

    // Added: 240 (manual) + 60 (system) = 300m -> $75.00
    // Deducted: 45 (manual) = 45m -> $11.25
    // Total net: +240 - 45 - 180 + 60 = +75m -> $18.75
    // High value (>= 180m): +240m manual add and -180m reversal -> 2
    expect(summary.hourly_rate).toBe(15);
    expect(summary.manager_threshold_minutes).toBe(180);
    expect(summary.estimated_value_added).toBe(75);
    expect(summary.estimated_value_deducted).toBe(11.25);
    expect(summary.estimated_value_net).toBe(18.75);
    expect(summary.high_value_count).toBe(2);

    const byId = Object.fromEntries(receipts.map((r) => [r.id, r]));
    expect(byId['30000000-0000-4000-8000-000000000001'].estimated_value).toBe(60);
    expect(byId['30000000-0000-4000-8000-000000000001'].is_high_value).toBe(true);
    expect(byId['30000000-0000-4000-8000-000000000002'].estimated_value).toBe(-11.25);
    expect(byId['30000000-0000-4000-8000-000000000002'].is_high_value).toBe(false);
    expect(byId['30000000-0000-4000-8000-000000000003'].estimated_value).toBe(-45);
    expect(byId['30000000-0000-4000-8000-000000000003'].is_high_value).toBe(true);
    expect(byId['30000000-0000-4000-8000-000000000004'].estimated_value).toBe(15);
    expect(byId['30000000-0000-4000-8000-000000000004'].is_high_value).toBe(false);

    const byStaffName = Object.fromEntries(byStaff.map((s) => [s.actor_name, s]));
    // Alice Manager: +240 - 45 = +195m -> $48.75, 1 high value
    expect(byStaffName['Alice Manager'].estimated_value_net).toBe(48.75);
    expect(byStaffName['Alice Manager'].high_value_count).toBe(1);
    // Dan Owner: -180 + 60 = -120m -> -$30.00, 1 high value
    expect(byStaffName['Dan Owner'].estimated_value_net).toBe(-30);
    expect(byStaffName['Dan Owner'].high_value_count).toBe(1);

    // format=csv includes Estimated Value ($) and High Value Flag columns
    const csvRes = await call(reportHandler, {
      method: 'GET',
      headers,
      query: { venue_id: String(VENUE_ID), date: REPORT_DATE, format: 'csv' },
    });
    expect(csvRes.statusCode).toBe(200);
    const csvLines = String(csvRes.body).slice(1).split('\n');
    expect(csvLines[0]).toBe(
      'Timestamp,Member,Card Number,Before Minutes,After Minutes,Delta Minutes,Formatted Change,Kind,Reason,Staff,Status,Estimated Value ($),High Value Flag',
    );
    expect(csvLines).toHaveLength(5);
    // Negative estimated values are formula-safe quoted ("'-11.25", "'-45.00")
    expect(String(csvRes.body)).toContain(',60.00,Yes');
    expect(String(csvRes.body)).toContain(',"\'-11.25",No');
    expect(String(csvRes.body)).toContain(',"\'-45.00",Yes');
    expect(String(csvRes.body)).toContain(',15.00,No');
  });

  it('defaults hourly_rate to null and manager_threshold_minutes to 240 when settings row is missing, rate is 0, or settings query fails', async () => {
    seedReportFixture({ settings: [] });
    const headers = await staffHeader(OWNER);

    const noRowRes = await call(reportHandler, {
      method: 'GET',
      headers,
      query: { venue_id: String(VENUE_ID), date: REPORT_DATE },
    });
    expect(noRowRes.statusCode).toBe(200);
    expect(noRowRes.body.data.summary.hourly_rate).toBeNull();
    expect(noRowRes.body.data.summary.manager_threshold_minutes).toBe(240);
    expect(noRowRes.body.data.summary.estimated_value_added).toBeNull();
    expect(noRowRes.body.data.summary.estimated_value_deducted).toBeNull();
    expect(noRowRes.body.data.summary.estimated_value_net).toBeNull();
    // Only the +240m row meets default 240m threshold (-180m does not).
    expect(noRowRes.body.data.summary.high_value_count).toBe(1);
    expect(noRowRes.body.data.receipts.every((r) => r.estimated_value === null)).toBe(true);
    expect(noRowRes.body.data.by_staff.every((s) => s.estimated_value_net === null)).toBe(true);

    // Rate of 0 and tc_config threshold override
    seedReportFixture({
      settings: [{
        venue_id: VENUE_ID,
        time_billing_rate: 0,
        desk_customization: { tc_config: { business_day_rollover_hour: 4, manual_time_manager_threshold_minutes: 120 } },
      }],
    });
    const zeroRateRes = await call(reportHandler, {
      method: 'GET',
      headers,
      query: { venue_id: String(VENUE_ID), date: REPORT_DATE },
    });
    expect(zeroRateRes.statusCode).toBe(200);
    expect(zeroRateRes.body.data.summary.hourly_rate).toBeNull();
    expect(zeroRateRes.body.data.summary.manager_threshold_minutes).toBe(120);
    expect(zeroRateRes.body.data.summary.high_value_count).toBe(2);

    // Graceful failure if commander_venue_settings query errors
    seedReportFixture();
    harness.db.failTables.commander_venue_settings = true;
    const failedSettingsRes = await call(reportHandler, {
      method: 'GET',
      headers,
      query: { venue_id: String(VENUE_ID), date: REPORT_DATE },
    });
    expect(failedSettingsRes.statusCode).toBe(200);
    expect(failedSettingsRes.body.data.summary.hourly_rate).toBeNull();
    expect(failedSettingsRes.body.data.summary.manager_threshold_minutes).toBe(240);
  });
});

describe('2. reportExport.js CSV & zero-popup hidden-iframe print packet', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('buildCardTimeAdjustmentsCsv includes Estimated Value ($) & High Value with whitespace-proof formula protection', () => {
    expect(CARD_TIME_CSV_HEADERS.slice(-2)).toEqual(['Estimated Value ($)', 'High Value']);
    const csv = buildCardTimeAdjustmentsCsv([
      {
        created_at: '2026-12-12T15:00:00.000Z',
        member_name: ' =CMD|"/C calc"!A0',
        member_number: 'JAQK-1001',
        before_minutes: 0,
        after_minutes: 240,
        delta_minutes: 240,
        kind: 'manual',
        reason: 'VIP Comp',
        actor_name: 'Alice Manager',
        is_reversed: false,
        estimated_value: 60,
        is_high_value: true,
      },
      {
        created_at: '2026-12-12T16:00:00.000Z',
        member_name: 'Phil Ivey',
        member_number: 'JAQK-1001',
        before_minutes: 240,
        after_minutes: 195,
        delta_minutes: -45,
        kind: 'manual',
        reason: '-Correction',
        actor_name: 'Alice Manager',
        is_reversed: false,
        estimated_value: -11.25,
        is_high_value: false,
      },
    ], 'America/Chicago');

    const lines = csv.split('\n');
    expect(lines[0]).toContain(',Status,Estimated Value ($),High Value');
    expect(lines[1]).toContain('"\' =CMD|""/C calc""!A0"');
    expect(lines[1]).toContain(',Active,60.00,Yes');
    expect(lines[2]).toContain(',Active," \'-11.25"'.replace(' ', '') + ',No');
  });

  it('buildCardTimeReportPrintHtml strictly escapes XSS, uses plain black-on-white CSS, and includes zero window.open(', () => {
    const html = buildCardTimeReportPrintHtml({
      venueName: 'Club <script>alert(1)</script> & Grill',
      rangeLabel: '2026-12-12 <img src=x onerror=evil()>',
      summary: {
        total_count: 1,
        manual_add_count: 1,
        manual_add_minutes: 240,
        manual_deduct_count: 0,
        manual_deduct_minutes: 0,
        reversal_count: 0,
        reversal_minutes: 0,
        net_manual_minutes: 240,
        hourly_rate: 15,
        manager_threshold_minutes: 180,
        estimated_value_added: 60,
        estimated_value_deducted: 0,
        estimated_value_net: 60,
        high_value_count: 1,
      },
      byStaff: [
        {
          actor_name: '<b>Alice</b>',
          count: 1,
          added_minutes: 240,
          deducted_minutes: 0,
          reversed_minutes: 0,
          net_minutes: 240,
          estimated_value_net: 60,
          high_value_count: 1,
        },
      ],
      adjustments: [
        {
          created_at: '2026-12-12T15:00:00.000Z',
          member_name: '<svg onload=alert(2)>',
          member_number: 'JAQK-1001',
          before_minutes: 0,
          after_minutes: 240,
          delta_minutes: 240,
          estimated_value: 60,
          is_high_value: true,
          kind: 'manual',
          reason: '"Quoted" & <Unsafe>',
          actor_name: '<b>Alice</b>',
          is_reversed: false,
        },
      ],
      timeZone: 'America/Chicago',
      generatedAt: '12/12/2026 10:00 PM',
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<svg onload=');
    expect(html).not.toContain('<b>Alice</b>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;svg onload=alert(2)&gt;');
    expect(html).toContain('&quot;Quoted&quot; &amp; &lt;Unsafe&gt;');
    expect(html).toContain('Manual Time Adjustments Shift Packet');
    expect(html).toContain('Estimated Dollar Impact');
    expect(html).toContain('+$60.00');
    expect(html).toContain('High Value');
    // Plain black-on-white print CSS checks
    expect(html).toContain('background: #FFFFFF; color: #000000;');
    expect(html).not.toMatch(/box-shadow|text-shadow|linear-gradient|radial-gradient/i);

    // printCardTimeReportHtml implementation must NOT use window.open(
    const reportExportSrc = read('src/lib/commander/reportExport.js');
    const fnSlice = reportExportSrc.slice(reportExportSrc.indexOf('export function printCardTimeReportHtml'));
    expect(fnSlice).not.toContain('window.open(');
    expect(fnSlice).toContain("addEventListener('afterprint'");
    expect(fnSlice).toContain("addEventListener('pagehide'");
    expect(fnSlice).toContain('60000');
  });

  it('printCardTimeReportHtml prints via hidden iframe and cleans up on afterprint without window.open(', async () => {
    vi.useFakeTimers();
    const winListeners = {};
    const frameListeners = {};
    let removed = false;
    let writtenHtml = '';
    const focusSpy = vi.fn();
    const printSpy = vi.fn();

    const fakeIframe = {
      isConnected: true,
      style: {},
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      remove() { removed = true; this.isConnected = false; },
      contentWindow: {
        focus: focusSpy,
        print: printSpy,
        addEventListener(ev, fn) { frameListeners[ev] = fn; },
        removeEventListener(ev, fn) { if (frameListeners[ev] === fn) delete frameListeners[ev]; },
        document: {
          open: vi.fn(),
          write: vi.fn((h) => { writtenHtml = h; }),
          close: vi.fn(),
        },
      },
    };
    fakeIframe.contentDocument = fakeIframe.contentWindow.document;

    const openSpy = vi.fn();
    vi.stubGlobal('window', {
      open: openSpy,
      addEventListener(ev, fn) { winListeners[ev] = fn; },
      removeEventListener(ev, fn) { if (winListeners[ev] === fn) delete winListeners[ev]; },
    });
    vi.stubGlobal('document', {
      body: { appendChild: vi.fn() },
      createElement: vi.fn(() => fakeIframe),
    });

    const promise = printCardTimeReportHtml('<!DOCTYPE html><html><body>Packet</body></html>', 50);
    await vi.advanceTimersByTimeAsync(60);
    const result = await promise;

    expect(result).toEqual({ printed: true, method: 'iframe' });
    expect(openSpy).not.toHaveBeenCalled();
    expect(writtenHtml).toContain('Packet');
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(fakeIframe.attrs['aria-hidden']).toBe('true');
    expect(removed).toBe(false);

    // Firing afterprint removes iframe and detaches listeners
    frameListeners.afterprint();
    expect(removed).toBe(true);
    expect(winListeners.pagehide).toBeUndefined();
    expect(frameListeners.afterprint).toBeUndefined();
  });
});

describe('3. Shift Handoff & Close Day card_time_adjustments reconciliation', () => {
  it('GET and POST /api/shift-handoff include accurate card_time_adjustments summary without regressing existing fields', async () => {
    clearVenueTimeZoneCache();
    const businessDate = businessDateKey(new Date(), 'America/Chicago', 4);
    const range = businessDayRange(businessDate, 'America/Chicago', 4);
    const insideTs = new Date(Date.parse(range.start) + 60 * 60 * 1000).toISOString();
    const priorDayTs = new Date(Date.parse(range.start) - 60 * 60 * 1000).toISOString();

    harness.reset({
      poker_venues: [{ id: VENUE_ID, name: 'Club JAQK', timezone: 'America/Chicago', state: 'TX' }],
      commander_venue_settings: [{
        venue_id: VENUE_ID,
        room_open: true,
        time_billing_rate: 12,
        desk_customization: {
          tc_config: {
            business_day_rollover_hour: 4,
            manual_time_manager_threshold_minutes: 180,
          },
        },
      }],
      commander_staff: [OWNER, MANAGER, FLOOR],
      commander_tables: [{ id: 't-1', venue_id: VENUE_ID, table_number: 1, table_name: 'Table 1', status: 'in_use', game_type: 'nlh', stakes: '1/3', max_seats: 9 }],
      commander_games: [{ id: 'g-1', venue_id: VENUE_ID, table_id: 't-1', game_type: 'nlh', stakes: '1/3', current_players: 7, max_players: 9, status: 'running' }],
      commander_waitlist: [],
      commander_incidents: [],
      commander_promotions: [],
      commander_floor_calls: [],
      commander_cash_transactions: [],
      commander_members: [{ id: MEMBER_1, venue_id: VENUE_ID, time_balance_minutes: 300 }],
      commander_shift_handoffs: [],
      commander_card_time_receipts: [
        // Manual +240m (high value)
        { id: 'r-1', venue_id: VENUE_ID, member_id: MEMBER_1, before_minutes: 0, after_minutes: 240, kind: 'manual', created_at: insideTs },
        // Manual -30m
        { id: 'r-2', venue_id: VENUE_ID, member_id: MEMBER_1, before_minutes: 240, after_minutes: 210, kind: 'manual', created_at: insideTs },
        // Reversal -60m
        { id: 'r-3', venue_id: VENUE_ID, member_id: MEMBER_1, before_minutes: 210, after_minutes: 150, kind: 'reversal', created_at: insideTs },
        // System adjustment (excluded from manual+reversal shift reconciliation)
        { id: 'r-4', venue_id: VENUE_ID, member_id: MEMBER_1, before_minutes: 150, after_minutes: 270, kind: 'adjustment', created_at: insideTs },
        // Prior business day (excluded)
        { id: 'r-5', venue_id: VENUE_ID, member_id: MEMBER_1, before_minutes: 0, after_minutes: 300, kind: 'manual', created_at: priorDayTs },
      ],
    });

    const headers = await staffHeader(FLOOR);
    const liveRes = await call(shiftHandoffHandler, {
      method: 'GET',
      headers,
      query: { venue_id: String(VENUE_ID), include_live: '1' },
    });
    expect(liveRes.statusCode).toBe(200);
    // Existing fields intact
    expect(liveRes.body.data.live_preview.tables_count).toBe(1);
    expect(liveRes.body.data.live_preview.total_players).toBe(7);
    expect(liveRes.body.data.staff_roster.length).toBeGreaterThanOrEqual(2);

    // Manual + reversal reconciliation: +240 - 30 - 60 = +150m -> $30.00 @ $12/hr, 1 reversal, 1 high value
    const expectedSummary = {
      count: 3,
      added_minutes: 240,
      deducted_minutes: 30,
      reversed_minutes: 60,
      net_minutes: 150,
      reversal_count: 1,
      high_value_count: 1,
      hourly_rate: 12,
      manager_threshold_minutes: 180,
      estimated_value_net: 30,
    };
    expect(liveRes.body.data.card_time_adjustments).toEqual(expectedSummary);
    expect(liveRes.body.data.live_preview.card_time_adjustments).toEqual(expectedSummary);

    // POST saves card_time_adjustments in snapshot and normalizeHandoff exposes it
    const postRes = await call(shiftHandoffHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, notes: 'Smooth Evening Shift' },
    });
    expect(postRes.statusCode).toBe(201);
    expect(postRes.body.data.handoff.card_time_adjustments_snapshot).toEqual(expectedSummary);
    expect(normalizeHandoff(harness.db.tables.commander_shift_handoffs[0]).card_time_adjustments_snapshot).toEqual(expectedSummary);

    // Graceful when commander_card_time_receipts query fails (never breaks shift handoff)
    harness.db.failTables.commander_card_time_receipts = true;
    const resilientRes = await call(shiftHandoffHandler, {
      method: 'GET',
      headers,
      query: { venue_id: String(VENUE_ID), include_live: '1' },
    });
    expect(resilientRes.statusCode).toBe(200);
    expect(resilientRes.body.data.card_time_adjustments.count).toBe(0);
  });

  it('GET /api/close-day?include_summary=1 includes accurate card_time_adjustments without regressing existing fields', async () => {
    clearVenueTimeZoneCache();
    const targetDate = '2026-12-12';
    const range = businessDayRange(targetDate, 'America/Chicago', 4);
    const insideTs = new Date(Date.parse(range.start) + 2 * 60 * 60 * 1000).toISOString();

    harness.reset({
      poker_venues: [{ id: VENUE_ID, name: 'Club JAQK', timezone: 'America/Chicago', state: 'TX' }],
      commander_venue_settings: [{
        venue_id: VENUE_ID,
        room_open: true,
        time_billing_rate: 15,
        desk_customization: {
          tc_config: {
            business_day_rollover_hour: 4,
            last_open_day: { business_date: targetDate, opening_bank: 1000 },
          },
        },
      }],
      commander_staff: [OWNER, MANAGER],
      commander_day_closes: [],
      commander_cash_transactions: [
        { id: 'c-1', venue_id: VENUE_ID, type: 'time_purchase', amount: 60, payment_method: 'cash', created_at: insideTs },
      ],
      commander_tournaments: [],
      commander_member_comp_log: [],
      commander_promotion_awards: [],
      commander_high_hands: [],
      commander_time_clock: [],
      commander_floor_calls: [],
      commander_shift_handoffs: [],
      commander_card_time_receipts: [
        // +300m manual add -> high value (>= default 240)
        { id: 'cd-1', venue_id: VENUE_ID, member_id: MEMBER_1, before_minutes: 0, after_minutes: 300, kind: 'manual', created_at: insideTs },
        // -120m reversal
        { id: 'cd-2', venue_id: VENUE_ID, member_id: MEMBER_1, before_minutes: 300, after_minutes: 180, kind: 'reversal', created_at: insideTs },
        // -60m manual deduct
        { id: 'cd-3', venue_id: VENUE_ID, member_id: MEMBER_1, before_minutes: 180, after_minutes: 120, kind: 'manual', created_at: insideTs },
      ],
    });

    const headers = await staffHeader(MANAGER);
    const res = await call(closeDayHandler, {
      method: 'GET',
      headers,
      query: { venue_id: String(VENUE_ID), date: targetDate, include_summary: '1' },
    });
    expect(res.statusCode).toBe(200);

    // Existing close-day summary fields preserved
    expect(res.body.data.summary.room_open).toBe(true);
    expect(res.body.data.summary.cage.total_time_sales).toBe(60);
    expect(res.body.data.summary.cage.opening_bank).toBe(1000);
    expect(res.body.data.summary.revenue.time_revenue).toBe(60);

    // Manual + reversal reconciliation: +300 - 120 - 60 = +120m -> $30.00 @ $15/hr
    const expectedCardTime = {
      count: 3,
      added_minutes: 300,
      deducted_minutes: 60,
      reversed_minutes: 120,
      net_minutes: 120,
      reversal_count: 1,
      high_value_count: 1,
      hourly_rate: 15,
      manager_threshold_minutes: 240,
      estimated_value_net: 30,
    };
    expect(res.body.data.summary.card_time_adjustments).toEqual(expectedCardTime);
    expect(res.body.data.card_time_adjustments).toEqual(expectedCardTime);

    // Graceful when commander_card_time_receipts query fails (never breaks close-day)
    harness.db.failTables.commander_card_time_receipts = true;
    const resilientRes = await call(closeDayHandler, {
      method: 'GET',
      headers,
      query: { venue_id: String(VENUE_ID), date: targetDate, include_summary: '1' },
    });
    expect(resilientRes.statusCode).toBe(200);
    expect(resilientRes.body.data.summary.card_time_adjustments.count).toBe(0);
  });
});

describe('4. Source contracts for CardTimeAdjustmentsSection, Shift Handoff, and Close Day', () => {
  const sectionSrc = read('src/components/commander/reports/CardTimeAdjustmentsSection.jsx');
  const shiftPageSrc = read('pages/commander/shift-handoff.js');
  const closePageSrc = read('pages/commander/close-day.js');
  const closeCardSrc = read('src/components/commander/close-day/CloseDayCardTimeCard.jsx');
  const reportApiSrc = read('pages/api/reports/card-time-adjustments.js');
  const reportExportSrc = read('src/lib/commander/reportExport.js');

  it('CardTimeAdjustmentsSection.jsx implements Estimated Dollar Impact KPI, High Value badge/pill, drill-down link, and zero-popup Print Report', () => {
    expect(sectionSrc).toContain('Estimated Dollar Impact');
    expect(sectionSrc).toContain('data-testid="card-time-dollar-impact-kpi"');
    expect(sectionSrc).toContain('data-testid="card-time-high-value-badge"');
    expect(sectionSrc).toContain('data-testid="card-time-high-value-pill"');
    expect(sectionSrc).toContain('Est. Value');
    expect(sectionSrc).toContain('High Value');
    expect(sectionSrc).toContain('/commander/members/${r.member_id}?expand=card-time&receipt=');
    expect(sectionSrc).toContain('Print Report');
    expect(sectionSrc).toContain('buildCardTimeReportPrintHtml');
    expect(sectionSrc).toContain('printCardTimeReportHtml');
    expect(sectionSrc).not.toContain('window.open(');
    expect(sectionSrc).not.toMatch(/<button\b/);
    // Preserves silent refresh, available_staff, and scroll settle
    expect(sectionSrc).toContain('const showInitialSpinner = loading && !hasLoadedRef.current;');
    expect(sectionSrc).toContain('available_staff');
    expect(sectionSrc).toContain('requestAnimationFrame');
  });

  it('shift-handoff.js and close-day.js render Manual Card Time reconciliation cards linking to daily-summary?section=card-time', () => {
    expect(shiftPageSrc).toContain('Manual Card Time Adjustments');
    expect(shiftPageSrc).toContain('data-testid="shift-handoff-card-time-reconciliation"');
    expect(shiftPageSrc).toContain('/commander/reports/daily-summary?section=card-time');
    expect(shiftPageSrc).toContain('High Value');

    expect(closePageSrc).toContain('CloseDayCardTimeCard');
    expect(closeCardSrc).toContain('Manual Card Time Reconciliation');
    expect(closeCardSrc).toContain('data-testid="close-day-card-time-reconciliation"');
    expect(closeCardSrc).toContain('/commander/reports/daily-summary?section=card-time');
    expect(closeCardSrc).toContain('High Value');
    expect(closeCardSrc).toContain('Before Final Close-Day Sign-Off');
  });

  it('enforces zero em dashes, zero en dashes, and zero emojis across Lane P3 authored files', () => {
    for (const [label, src] of [
      ['pages/api/reports/card-time-adjustments.js', reportApiSrc],
      ['src/lib/commander/reportExport.js', reportExportSrc],
      ['src/components/commander/reports/CardTimeAdjustmentsSection.jsx', sectionSrc],
      ['pages/commander/shift-handoff.js', shiftPageSrc],
      ['pages/commander/close-day.js', closePageSrc],
    ]) {
      expect(src, `${label} must contain zero em dashes`).not.toContain('\u2014');
      expect(src, `${label} must contain zero en dashes`).not.toContain('\u2013');
      expect(src, `${label} must contain zero emojis`).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
