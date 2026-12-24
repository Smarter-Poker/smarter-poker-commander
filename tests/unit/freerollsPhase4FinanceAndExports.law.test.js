/**
 * Club Commander Free Rolls Phase 4 — Finance, Shift Handoff, Table Tablet Meter,
 * CPA/Tax CSV Exports, Wallet Pass, ICS, Social Story, Enterprise ROI & Concurrency Law Suite
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  buildThermalCheckinSlipHtml,
  escapeCsvCell,
  buildQualifiersAuditCsv,
  buildFinancialReconciliationCsv,
  buildTaxComplianceCsv,
  downloadCsvFile,
  buildQualifierPassHtml,
  openPrintableQualifierPass,
  buildFreerollIcsEvent,
  downloadFreerollIcs,
  buildFreerollSocialCaption,
  buildFreerollSocialStorySvg,
  downloadFreerollSocialStory,
} from '../../src/lib/commander/freerollExports';

import { fetchFreerollDayReconciliation } from '../../pages/api/close-day';
import {
  fetchUpcomingFreerollsHandoffSnapshot,
  normalizeHandoff,
} from '../../pages/api/shift-handoff';
import { computeEnterpriseFreerollRoi } from '../../pages/api/freerolls/enterprise-roi';
import {
  computeTableSeatFreerollProgress,
  selectNextActiveFreeroll,
} from '../../pages/api/freerolls/seat-progress';
import {
  formatFreerollSeatCountdown,
  formatRemainingDurationLabel,
} from '../../src/components/commander/freerolls/SeatedPlayerFreerollMeter';
import { signDeviceCredential } from '../../src/lib/commander/deviceCredential';
import { scanApiHygieneFile } from '../../scripts/scan-api-hygiene.mjs';
import { migrate as migrateSmarterDesignPalette } from '../../scripts/smarterdesign-palette.mjs';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const ALLOWED_SD_HEXES = new Set([
  '#1054AE',
  '#0D192E',
  '#132240',
  '#0F1E36',
  '#BDD0E2',
  '#F2F7FF',
  '#EBF3FF',
  '#445E77',
  '#FFFFFF',
  '#C62828',
]);

function extractUpperHexes(text) {
  return (String(text || '').match(/#[0-9A-Fa-f]{6}\b/g) || []).map((h) => h.toUpperCase());
}

const mockCtx = vi.hoisted(() => ({
  db: null,
  staff: null,
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => mockCtx.db,
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({
  requireServiceRoleKey: () => 'test-service-role-key',
}));
vi.mock('../../src/lib/commander/auth', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    guardStaff: async (_req, res) => {
      if (!mockCtx.staff) {
        res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
        return null;
      }
      return mockCtx.staff;
    },
  };
});
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
  logAudit: vi.fn(async () => {}),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 }),
}));

function buildInMemoryDb(tables = {}) {
  const getVal = (obj, key) => key.split('->>').reduce((o, k) => o?.[k], obj);
  return {
    from(table) {
      let rows = Array.isArray(tables[table]) ? [...tables[table]] : [];
      const chain = {
        select() { return chain; },
        order() { return chain; },
        limit(n) { rows = rows.slice(0, n); return chain; },
        range(from, to) { rows = rows.slice(from, to + 1); return chain; },
        eq(k, v) {
          rows = rows.filter((r) => String(getVal(r, k)) === String(v));
          return chain;
        },
        in(k, vals) {
          const set = new Set((vals || []).map((x) => String(x)));
          rows = rows.filter((r) => set.has(String(getVal(r, k))));
          return chain;
        },
        is(k, v) {
          rows = rows.filter((r) => (v === null ? getVal(r, k) == null : getVal(r, k) === v));
          return chain;
        },
        gte(k, v) {
          rows = rows.filter((r) => String(getVal(r, k) ?? '') >= String(v));
          return chain;
        },
        lt(k, v) {
          rows = rows.filter((r) => String(getVal(r, k) ?? '') < String(v));
          return chain;
        },
        insert(payload) {
          const added = Array.isArray(payload)
            ? payload.map((p, i) => ({ id: p.id || `ins-${i + 1}`, ...p }))
            : [{ id: payload.id || `ins-${(tables[table]?.length || 0) + 1}`, ...payload }];
          tables[table] = [...(tables[table] || []), ...added];
          rows = added;
          return chain;
        },
        update(patch) {
          rows.forEach((r) => Object.assign(r, patch));
          return chain;
        },
        maybeSingle: async () => ({ data: rows[0] || null, error: null }),
        then(onFulfilled) {
          return Promise.resolve({ data: rows, error: null }).then(onFulfilled);
        },
      };
      return chain;
    },
  };
}

function createMockRes() {
  return {
    headers: {},
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
}

describe('Phase 4.1 — Thermal Check-In Slip, CPA/Tax CSV Pack, Wallet Pass, ICS & 9:16 Social Story', () => {
  const sampleFreeroll = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Championship $5K Free Roll',
    venue_name: 'Austin Card House',
    scheduled_date: '2026-12-20T20:00:00Z',
    qualification_end: '2026-12-20T18:00:00Z',
    qualification_type: 'cash_hours',
    qualification_threshold: 20,
    prize_pool: 5000,
    progressive_pool_accrued: 500,
    promo_fund_pool_key: 'freeroll_monthly_pool',
    completed_payout_total: 5500,
    chop_agreement: { method: 'icm_chop' },
    settings: {
      sponsor: { enabled: true, name: 'Lone Star Motors', contribution_amount: 1500 },
      bonus_chips: { dealer_addon_enabled: true, dealer_addon_fee: 20, dealer_addon_chips: 5000 },
      tax_reporting: { flag_1099_threshold: 600, flag_w2g_threshold: 5000 },
    },
  };

  it('renders bold TABLE X · SEAT Y box on thermal check-in slips and XSS-escapes untrusted text', () => {
    const htmlFromQual = buildThermalCheckinSlipHtml(
      { ...sampleFreeroll, name: 'VIP <script>bad()</script> Roll' },
      {
        player_name: 'Alex <b>Mercer</b>',
        tier_label: 'Gold',
        starting_chips: 20000,
        bonus_chips: 5000,
        seat_draw_table: 4,
        seat_draw_seat: 7,
      },
      { venueName: 'Austin Card House' }
    );
    expect(htmlFromQual).toContain('TABLE 4 · SEAT 7');
    expect(htmlFromQual).toContain('class="seat-box"');
    expect(htmlFromQual).toContain('25,000');
    expect(htmlFromQual).not.toContain('<script>bad()</script>');

    const htmlFromOptions = buildThermalCheckinSlipHtml(
      sampleFreeroll,
      { player_name: 'Jordan Kim', starting_chips: 15000 },
      { tableNumber: 2, seatNumber: 9 }
    );
    expect(htmlFromOptions).toContain('TABLE 2 · SEAT 9');
  });

  it('builds RFC 4180 Qualifiers, Financial Reconciliation, and Tax Compliance CSVs with formula-injection protection', () => {
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell('=SUM(A1,A2)')).toBe('"\'=SUM(A1,A2)"');
    expect(escapeCsvCell('+15125551234')).toBe("'+15125551234");
    expect(escapeCsvCell('-DROP TABLE')).toBe("'-DROP TABLE");
    expect(escapeCsvCell('@SUM(A1:A9)')).toBe("'@SUM(A1:A9)");
    expect(escapeCsvCell('Mercer, "Ace" Alex')).toBe('"Mercer, ""Ace"" Alex"');

    const qualCsv = buildQualifiersAuditCsv(sampleFreeroll, [
      {
        player_name: '=EvilFormulaName',
        is_qualified: true,
        is_alternate: false,
        tier_label: 'Gold',
        hours_logged: 24.5,
        off_peak_hours: 6.25,
        dispute_adjusted_minutes: 30,
        points_earned: 120,
        integrity_score: 72,
        integrity_flags: ['micro_session_cluster', 'high_away_ratio'],
        starting_chips: 20000,
        bonus_chips: 5000,
        dealer_addon_paid: true,
        dealer_addon_amount: 20,
        seat_draw_table: 3,
        seat_draw_seat: 5,
        attendance: { checked_in_at: '2026-12-20T19:30:00Z' },
      },
    ]);
    const qualLines = qualCsv.split('\r\n');
    expect(qualLines[0]).toBe(
      'Player Name,Qualification Status,Tier,Hours Logged,Off-Peak Hours,Dispute Adjusted Minutes,Points Earned,Integrity Score,Integrity Flags,Starting Chips,Bonus Chips,Dealer Add-On Paid,Add-On Amount,Table,Seat,Checked-In At'
    );
    expect(qualLines[1]).toContain("'=EvilFormulaName");
    expect(qualLines[1]).toContain('micro_session_cluster; high_away_ratio');
    expect(qualLines[1]).toContain(',3,5,2026-12-20T19:30:00Z');

    const finCsv = buildFinancialReconciliationCsv(
      sampleFreeroll,
      [
        { hours_logged: 22, dealer_addon_paid: true, dealer_addon_amount: 20, voucher_claimed_amount: 0 },
        { hours_logged: 25, dealer_addon_paid: true, dealer_addon_amount: 20, voucher_claimed_amount: 150 },
      ],
      [{ entry_type: 'payout', amount_cents: -550000 }]
    );
    const finLines = finCsv.split('\r\n');
    expect(finLines[0]).toBe(
      'Event Name,Scheduled Date,Base Guarantee,Progressive Accrued,Sponsor Contribution,Net House Promo Cost,Promo Pool Key,Dealer Add-On Count,Dealer Add-On Collected,Club Vouchers Claimed,Completed Payout Total,Chop Method'
    );
    // Base 5000 + Progressive 500 - Sponsor 1500 = 4000 Net House Cost; 2 add-ons ($40); $150 vouchers; $5500 payout; icm_chop
    expect(finLines[1]).toContain(',5000,500,1500,4000,freeroll_monthly_pool,2,40,150,5500,icm_chop');

    const taxCsv = buildTaxComplianceCsv(
      sampleFreeroll,
      [
        { finish_position: 1, player_name: 'Champ One', player_id: 'p-1', payout_amount: 5200 },
        { finish_position: 2, player_name: 'Runner Two', player_id: 'p-2', payout_amount: 1200 },
        { finish_position: 3, player_name: 'Third Three', player_id: 'p-3', payout_amount: 450 },
      ],
      [{ player_id: 'p-1', gross_amount: 5200 }]
    );
    const taxLines = taxCsv.split('\r\n');
    expect(taxLines[0]).toBe(
      'Event Name,Scheduled Date,Finish Place,Winner Name,Player ID,Gross Payout,Chop Adjusted,Form Required,Tax Event Recorded'
    );
    expect(taxLines[1]).toContain(',1,Champ One,p-1,5200,Yes,W-2G,Yes');
    expect(taxLines[2]).toContain(',2,Runner Two,p-2,1200,Yes,1099-MISC,No');
    expect(taxLines[3]).toContain(',3,Third Three,p-3,450,Yes,NONE,No');

    expect(downloadCsvFile(qualCsv, 'audit')).toEqual({ ok: false, filename: 'audit.csv' });
  });

  it('generates #SMARTERDESIGN QR Qualifier Wallet Pass, RFC 5545 .ics with 2h VALARM, and 1080x1920 9:16 Story SVG', () => {
    const passHtml = buildQualifierPassHtml(
      sampleFreeroll,
      {
        player_id: '22222222-2222-4222-8222-222222222222',
        player_name: 'Elena Vance',
        tier_label: 'Platinum',
        starting_chips: 25000,
        bonus_chips: 5000,
        seat_draw_table: 3,
        seat_draw_seat: 8,
      },
      { venueName: 'Austin Card House' }
    );
    expect(passHtml).toContain('FREEROLL:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222');
    expect(passHtml).toContain('TABLE 3 · SEAT 8');
    expect(passHtml).toContain('30,000 Chips');
    expect(passHtml).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    for (const hex of extractUpperHexes(passHtml)) {
      expect(ALLOWED_SD_HEXES.has(hex), `Non-palette hex in passHtml: ${hex}`).toBe(true);
    }
    expect(openPrintableQualifierPass(sampleFreeroll, {}).opened).toBe(false);

    const ics = buildFreerollIcsEvent(sampleFreeroll, {
      venueName: 'Austin Card House',
      publicUrl: 'https://commander.smarter.poker/commander/freerolls/public/11111111-1111-4111-8111-111111111111',
      nowMs: Date.parse('2026-12-19T12:00:00Z'),
    });
    expect(ics).toContain('BEGIN:VCALENDAR\r\nVERSION:2.0');
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('DTSTART:20261220T200000Z');
    expect(ics).toContain('BEGIN:VALARM\r\nTRIGGER:-PT2H\r\nACTION:DISPLAY');
    expect(ics).toContain('END:VCALENDAR');
    expect(downloadFreerollIcs(sampleFreeroll).ok).toBe(false);

    const rosterForSocial = [
      { is_qualified: true, hours_logged: 22 },
      ...Array.from({ length: 14 }, (_, i) => ({
        is_qualified: false,
        hours_logged: 18.5 + (i % 3) * 0.25,
      })),
    ];
    const caption = buildFreerollSocialCaption(sampleFreeroll, rosterForSocial, {
      venueName: 'Austin Card House',
      nowMs: Date.parse('2026-12-20T06:00:00Z'),
    });
    expect(caption).toContain('$5,500 Guaranteed Prize Pool');
    expect(caption).toContain('12 Hours Remaining Before Qualification Cutoff');
    expect(caption).toContain('14 Players Within 2 Hours Of Qualifying!');

    const storySvg = buildFreerollSocialStorySvg(sampleFreeroll, rosterForSocial, {
      venueName: 'Austin Card House',
    });
    expect(storySvg).toContain('width="1080" height="1920" viewBox="0 0 1080 1920"');
    expect(storySvg).toContain('14 Players Within 2 Hours Of Qualifying!');
    for (const hex of extractUpperHexes(storySvg)) {
      expect(ALLOWED_SD_HEXES.has(hex), `Non-palette hex in storySvg: ${hex}`).toBe(true);
    }
    expect(downloadFreerollSocialStory(sampleFreeroll, rosterForSocial).ok).toBe(false);
  });
});

describe('Phase 4.2 — Close-Day Reconciliation, Shift Handoff Snapshot & Social Calendar Hook', () => {
  it('fetchFreerollDayReconciliation fails safe to zeroed summary and reconciles completed payouts, add-ons, and vouchers', async () => {
    const brokenDb = { from: () => { throw new Error('unmocked table'); } };
    expect(
      await fetchFreerollDayReconciliation(brokenDb, 12, '2026-12-14T10:00:00Z', '2026-12-15T10:00:00Z')
    ).toEqual({
      events_completed_count: 0,
      promo_fund_payouts_total: 0,
      dealer_addons_count: 0,
      dealer_addons_collected_total: 0,
      vouchers_issued_count: 0,
      vouchers_issued_total: 0,
    });

    const db = buildInMemoryDb({
      commander_freerolls: [
        {
          id: 'fr-1',
          venue_id: 12,
          status: 'completed',
          completed_payout_total: 5000,
          updated_at: '2026-12-14T22:00:00Z',
          settings: { bonus_chips: { dealer_addon_fee: 20 } },
        },
        {
          id: 'fr-2',
          venue_id: 12,
          status: 'qualifying',
          updated_at: '2026-12-14T18:00:00Z',
          settings: { bonus_chips: { dealer_addon_fee: 25 } },
        },
      ],
      commander_jackpot_ledger: [
        {
          id: 'led-1',
          venue_id: 12,
          entry_type: 'payout',
          amount_cents: -500000,
          idempotency_key: 'freeroll-payout-fr-1',
          created_at: '2026-12-14T22:01:00Z',
        },
      ],
      commander_freeroll_qualifications: [
        { id: 'q-1', freeroll_id: 'fr-1', dealer_addon_paid: true, dealer_addon_amount: 20, voucher_claimed_amount: 0, updated_at: '2026-12-14T19:00:00Z' },
        { id: 'q-2', freeroll_id: 'fr-1', dealer_addon_paid: true, dealer_addon_amount: 20, voucher_claimed_amount: 0, updated_at: '2026-12-14T19:05:00Z' },
        { id: 'q-3', freeroll_id: 'fr-2', dealer_addon_paid: false, dealer_addon_amount: 0, voucher_claimed_amount: 150, updated_at: '2026-12-14T20:00:00Z' },
        // Outside business day window -> ignored
        { id: 'q-old', freeroll_id: 'fr-1', dealer_addon_paid: true, dealer_addon_amount: 20, voucher_claimed_amount: 100, updated_at: '2026-12-13T15:00:00Z' },
      ],
    });

    const summary = await fetchFreerollDayReconciliation(
      db,
      12,
      '2026-12-14T10:00:00Z',
      '2026-12-15T10:00:00Z'
    );
    expect(summary).toEqual({
      events_completed_count: 1,
      promo_fund_payouts_total: 5000,
      dealer_addons_count: 2,
      dealer_addons_collected_total: 40,
      vouchers_issued_count: 1,
      vouchers_issued_total: 150,
    });
  });

  it('fetchUpcomingFreerollsHandoffSnapshot returns [-2h, +12h] & running freerolls with RSVP, audit, and dispute counts', async () => {
    const nowMs = Date.parse('2026-12-14T18:00:00Z');
    const db = buildInMemoryDb({
      commander_freerolls: [
        { id: 'fr-soon', venue_id: 12, name: 'Evening $3K Roll', scheduled_date: '2026-12-14T23:00:00Z', status: 'qualifying', prize_pool: 3000, progressive_pool_accrued: 250 },
        { id: 'fr-live', venue_id: 12, name: 'Afternoon Finale', scheduled_date: '2026-12-14T14:00:00Z', status: 'running', prize_pool: 2000, progressive_pool_accrued: 0 },
        { id: 'fr-far', venue_id: 12, name: 'Next Week Roll', scheduled_date: '2026-12-20T20:00:00Z', status: 'qualifying', prize_pool: 5000 },
      ],
      commander_freeroll_qualifications: [
        { freeroll_id: 'fr-soon', is_qualified: true, is_alternate: false, rsvp_status: 'confirmed', integrity_score: 100, integrity_flags: [] },
        { freeroll_id: 'fr-soon', is_qualified: true, is_alternate: false, rsvp_status: 'pending', integrity_score: 65, integrity_flags: ['micro_sessions'] },
        { freeroll_id: 'fr-soon', is_qualified: false, is_alternate: true, rsvp_status: 'pending', integrity_score: 100, integrity_flags: [] },
      ],
      commander_freeroll_hour_disputes: [
        { freeroll_id: 'fr-soon', venue_id: 12, status: 'pending' },
        { freeroll_id: 'fr-soon', venue_id: 12, status: 'approved' },
      ],
    });

    const snap = await fetchUpcomingFreerollsHandoffSnapshot(db, 12, nowMs);
    expect(snap).toHaveLength(2);
    expect(snap[0].id).toBe('fr-live');
    expect(snap[1]).toEqual({
      id: 'fr-soon',
      name: 'Evening $3K Roll',
      scheduled_date: '2026-12-14T23:00:00Z',
      status: 'qualifying',
      prize_pool: 3250,
      qualified_count: 2,
      confirmed_rsvp_count: 1,
      alternate_count: 1,
      flagged_audit_count: 1,
      pending_disputes_count: 1,
    });

    const normalized = normalizeHandoff({
      id: 'ho-99',
      table_snapshot: { tables: [], upcoming_freerolls: snap },
    });
    expect(normalized.upcoming_freerolls).toHaveLength(2);
  });

  it('calendar-social GET & POST support freeroll social caption/story generation and idempotent page sharing', async () => {
    const { default: calendarSocialHandler } = await import('../../pages/api/calendar-social');
    const pageId = '11111111-aaaa-4aaa-8aaa-111111111111';
    const frId = '22222222-bbbb-4bbb-8bbb-222222222222';
    const tables = {
      poker_venues: [{ id: 9, name: 'Austin Card House', social_hub_page_id: pageId }],
      social_pages: [{ id: pageId, slug: 'austin-card', name: 'Austin Card House', linked_venue_id: '9', is_public: true, owner_id: 'owner-1' }],
      commander_freerolls: [
        { id: frId, venue_id: 9, name: 'Sunday $5K Free Roll', status: 'qualifying', prize_pool: 5000, qualification_type: 'cash_hours', qualification_threshold: 20, scheduled_date: '2099-12-20T20:00:00Z' },
      ],
      commander_freeroll_qualifications: [
        { id: 'q-1', freeroll_id: frId, hours_logged: 19, is_qualified: false, is_alternate: false },
      ],
      social_page_posts: [],
    };
    mockCtx.db = buildInMemoryDb(tables);
    mockCtx.staff = { id: 'staff-1', venue_id: 9, role: 'manager' };

    const getRes = createMockRes();
    await calendarSocialHandler(
      { method: 'GET', query: { venue_id: 9, source: 'freeroll', freeroll_id: frId } },
      getRes
    );
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.caption).toContain('1 Player Within 2 Hours Of Qualifying!');
    expect(getRes.body.data.story_svg).toContain('viewBox="0 0 1080 1920"');

    const postRes = createMockRes();
    await calendarSocialHandler(
      {
        method: 'POST',
        query: { venue_id: 9 },
        body: { action: 'share_freeroll', pageId, freeroll_id: frId },
      },
      postRes
    );
    expect(postRes.statusCode).toBe(200);
    expect(tables.social_page_posts).toHaveLength(1);
    expect(tables.social_page_posts[0].content).toContain(`/commander/freerolls/public/${frId}`);
  });
});

describe('Phase 4.3 — Multi-Venue Enterprise ROI Rollup & Table Tablet Per-Seat Qualification Meter', () => {
  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'phase4-unit-test-device-session-secret-key-0123456789';
  });

  it('aggregates same-operator Enterprise ROI across sister venues and blocks unauthorized cross-operator venue IDs', async () => {
    const { default: enterpriseRoiHandler } = await import('../../pages/api/freerolls/enterprise-roi');
    const tables = {
      poker_venues: [
        { id: 10, name: 'Austin Flagship' },
        { id: 20, name: 'Dallas North' },
        { id: 99, name: 'Rival Room' },
      ],
      commander_staff: [
        { id: 'o-1', venue_id: 10, user_id: 'owner-shared', role: 'owner', is_active: true },
        { id: 'o-2', venue_id: 20, user_id: 'owner-shared', role: 'owner', is_active: true },
        { id: 'o-rival', venue_id: 99, user_id: 'other-owner', role: 'owner', is_active: true },
      ],
      commander_subscriptions: [],
      commander_freerolls: [
        {
          id: 'fr-a',
          venue_id: 10,
          name: 'Austin $4K',
          status: 'completed',
          prize_pool: 4000,
          progressive_pool_accrued: 0,
          settings: { sponsor: { enabled: true, contribution_amount: 1000 } },
        },
        {
          id: 'fr-b',
          venue_id: 20,
          name: 'Dallas $2K',
          status: 'qualifying',
          prize_pool: 2000,
          progressive_pool_accrued: 500,
          settings: {},
        },
      ],
      commander_freeroll_qualifications: [
        { id: 'qa-1', freeroll_id: 'fr-a', player_id: 'p-shared', player_name: 'Shared Pro', hours_logged: 30, is_qualified: true, is_alternate: false, dealer_addon_paid: true, dealer_addon_amount: 20, voucher_claimed_amount: 0, attendance: { checked_in_at: '2026-12-14T18:00:00Z' } },
        { id: 'qa-2', freeroll_id: 'fr-a', player_id: 'p-austin', player_name: 'Austin Local', hours_logged: 20, is_qualified: true, is_alternate: false, dealer_addon_paid: false, dealer_addon_amount: 0, voucher_claimed_amount: 100, attendance: null },
        { id: 'qb-1', freeroll_id: 'fr-b', player_id: 'p-shared', player_name: 'Shared Pro', hours_logged: 25, is_qualified: true, is_alternate: false, dealer_addon_paid: true, dealer_addon_amount: 25, voucher_claimed_amount: 0, attendance: { checked_in_at: '2026-12-14T19:00:00Z' } },
      ],
    };

    mockCtx.db = buildInMemoryDb(tables);
    mockCtx.staff = { id: 'mgr-1', venue_id: 10, role: 'manager' };

    // Attempting to include rival venue 99 must fail closed with 403 FORBIDDEN
    const forbiddenRes = createMockRes();
    await enterpriseRoiHandler(
      { method: 'GET', query: { venue_id: '10', venue_ids: '20,99' } },
      forbiddenRes
    );
    expect(forbiddenRes.statusCode).toBe(403);

    // Auto-discovery rolls up venues 10 and 20 ONLY
    const okRes = createMockRes();
    await enterpriseRoiHandler(
      { method: 'GET', query: { venue_id: '10', hourly_revenue_estimate: '15' } },
      okRes
    );
    expect(okRes.statusCode).toBe(200);
    const { venues, totals, venue_ids } = okRes.body.data;
    expect(venue_ids).toEqual([10, 20]);
    expect(venues).toHaveLength(2);
    expect(totals).toEqual({
      events_count: 2,
      total_prize_pools: 6500,
      sponsor_contributions: 1000,
      net_house_promo_spend: 5500,
      dealer_addon_revenue: 45,
      vouchers_claimed_total: 100,
      total_qualifying_cash_hours: 75,
      estimated_incremental_room_revenue: 1125,
      net_roi_ratio: 0.2,
      unique_qualifiers: 2,
      show_up_rate_pct: 67,
      cross_venue_qualifiers_count: 1,
    });

    // Pure function sanity check
    expect(computeEnterpriseFreerollRoi({ venues: [], freerolls: [], qualifications: [] }).totals.events_count).toBe(0);
  });

  it('authenticates table-tablet seat-progress via device token OR staff session and computes live open-session countdowns', async () => {
    const { default: seatProgressHandler } = await import('../../pages/api/freerolls/seat-progress');
    const nowMs = Date.now();
    const fortyFiveMinsAgoIso = new Date(nowMs - 45 * 60 * 1000).toISOString();

    const activeFreeroll = {
      id: 'fr-live-1',
      venue_id: 10,
      name: 'Friday $5,000 Free Roll',
      status: 'qualifying',
      qualification_type: 'cash_hours',
      qualification_threshold: 20,
      qualification_start: new Date(nowMs - 48 * 3600 * 1000).toISOString(),
      prize_pool: 5000,
      progressive_pool_accrued: 0,
      settings: {},
    };

    const pureSeats = computeTableSeatFreerollProgress({
      freeroll: activeFreeroll,
      tableNumber: 4,
      tableSeats: [
        { table_number: 4, seat_number: 1, status: 'occupied', member_id: 'p-1', player_name: 'Sarah Connor', seated_at: fortyFiveMinsAgoIso },
        { table_number: 4, seat_number: 3, status: 'occupied', member_id: 'p-3', player_name: 'Daniel Negreanu', seated_at: fortyFiveMinsAgoIso },
      ],
      openPlayerSessions: [
        { venue_id: 10, player_id: 'p-3', player_name: 'Daniel Negreanu', check_in_at: fortyFiveMinsAgoIso, check_out_at: null, status: 'active', metadata: { table_number: 4 } },
      ],
      qualifications: [
        { freeroll_id: 'fr-live-1', player_id: 'p-1', hours_logged: 21, is_qualified: true },
        { freeroll_id: 'fr-live-1', player_id: 'p-3', hours_logged: 18.5, is_qualified: false },
      ],
      nowMs,
    });

    expect(pureSeats).toHaveLength(2);
    expect(pureSeats[0]).toMatchObject({
      seat_number: 1,
      player_first_name: 'Sarah',
      is_qualified: true,
      hours_remaining: 0,
      pct_complete: 100,
    });
    // 18.5 stored + 0.75 live open session = 19.25h -> 0.75h (45m) remaining!
    expect(pureSeats[1]).toMatchObject({
      seat_number: 3,
      player_first_name: 'Daniel',
      hours_logged_live: 19.25,
      hours_remaining: 0.75,
      is_qualified: false,
      pct_complete: 96,
    });

    expect(formatFreerollSeatCountdown(pureSeats[0])).toBe('Seat 1: Locked In!');
    expect(formatFreerollSeatCountdown(pureSeats[1])).toBe('Seat 3: 45m More To Lock $5,000 Freeroll Seat!');
    expect(formatRemainingDurationLabel(1.5)).toBe('1h 30m');
    expect(selectNextActiveFreeroll([activeFreeroll], nowMs)?.id).toBe('fr-live-1');

    // Handler auth check with real signed table-tablet device credential (no staff session)
    mockCtx.staff = null;
    mockCtx.db = buildInMemoryDb({
      commander_venue_settings: [{ venue_id: 10, desk_customization: { tc_config: { device_credential_version: 0 } } }],
      commander_freerolls: [activeFreeroll],
      commander_table_seats: [
        { venue_id: 10, table_number: 4, seat_number: 3, status: 'occupied', member_id: 'p-3', player_name: 'Daniel Negreanu', seated_at: fortyFiveMinsAgoIso },
      ],
      commander_table_sessions: [],
      commander_player_sessions: [],
      commander_freeroll_qualifications: [
        { freeroll_id: 'fr-live-1', player_id: 'p-3', hours_logged: 18.5, is_qualified: false },
      ],
    });

    const tabletToken = signDeviceCredential({ kind: 'tablet', venue_id: 10, table_number: 4, version: 0 });
    const okTabletRes = createMockRes();
    await seatProgressHandler(
      {
        method: 'GET',
        query: { venue_id: '10', table_number: '4' },
        headers: { 'x-device-credential': tabletToken },
      },
      okTabletRes
    );
    expect(okTabletRes.statusCode).toBe(200);
    expect(okTabletRes.body.data.seats).toHaveLength(1);
    expect(okTabletRes.body.data.seats[0].player_first_name).toBe('Daniel');

    // Wrong table number on paired tablet token must reject 403 WRONG_TABLE
    const wrongTableRes = createMockRes();
    await seatProgressHandler(
      {
        method: 'GET',
        query: { venue_id: '10', table_number: '5' },
        headers: { 'x-device-credential': tabletToken },
      },
      wrongTableRes
    );
    expect(wrongTableRes.statusCode).toBe(403);
    expect(wrongTableRes.body.error.code).toBe('WRONG_TABLE');
  });
});

describe('Phase 4.4 — Bundle Headroom, API Hygiene, #SMARTERDESIGN & Postgres Proof Contracts', () => {
  it('passes API hygiene (0/0/0), Cache-Control, and rate limiting across all Phase 4 API routes', () => {
    const apiRoutes = [
      'pages/api/close-day.js',
      'pages/api/shift-handoff.js',
      'pages/api/calendar-social.js',
      'pages/api/freerolls/enterprise-roi.js',
      'pages/api/freerolls/seat-progress.js',
    ];
    for (const rel of apiRoutes) {
      const src = read(rel);
      expect(scanApiHygieneFile(src), rel).toEqual({
        missing_no_store: 0,
        raw_error_leak: 0,
        soft_200_failure: 0,
      });
      expect(src, `${rel} Cache-Control`).toMatch(/Cache-Control.*no-store/);
      expect(src, `${rel} rate limit`).toMatch(/applyRateLimit\s*\(/);
      expect(src, `${rel} no ISO date slice`).not.toContain('.toISOString().slice(0, 10)');
    }
  });

  it('wires SeatedPlayerFreerollMeter dynamically into tablet/[tableNumber].js and keeps waitlist/status/[id].js lightweight', () => {
    const tabletSrc = read('pages/commander/tablet/[tableNumber].js');
    expect(tabletSrc).toContain("import('../../../src/components/commander/freerolls/SeatedPlayerFreerollMeter')");
    expect(tabletSrc).toContain('<SeatedPlayerFreerollMeter');

    const meterSrc = read('src/components/commander/freerolls/SeatedPlayerFreerollMeter.jsx');
    expect(meterSrc).not.toMatch(/\bcommanderFetch\s*\(|import[^;]*commanderFetch/);
    expect(meterSrc).not.toContain('\u2014');
    for (const hex of extractUpperHexes(meterSrc)) {
      expect(ALLOWED_SD_HEXES.has(hex), `Non-palette hex in SeatedPlayerFreerollMeter: ${hex}`).toBe(true);
    }

    const wlSrc = read('pages/commander/waitlist/status/[id].js');
    expect(wlSrc).toContain("import('../../../../src/components/commander/freerolls/ActiveFreerollTicker')");
    expect(wlSrc).toContain("import('../../../../src/lib/commander/i18n')");
    expect(wlSrc).not.toMatch(/^import\s+[^;\n]*from\s+['"][^'"]*i18n['"]/m);
    expect(wlSrc).not.toMatch(/\bcommanderFetch\s*\(|import[^;]*commanderFetch/);

    const proofSh = read('scripts/ci/test-freerolls-concurrency.sh');
    expect(proofSh).toContain('20261214183836_commander_freerolls_phase4_master_suite.sql');
    expect(proofSh).toContain('commander_freeroll_podium_autoseat');
    const proofSql = read('tests/fixtures/freerolls-concurrency-proof.sql');
    expect(proofSql).toContain('commander_freeroll_aggregate_sessions');

    const ownedJsUiFiles = [
      'src/lib/commander/freerollExports.js',
      'pages/api/close-day.js',
      'pages/api/shift-handoff.js',
      'pages/api/calendar-social.js',
      'pages/api/freerolls/enterprise-roi.js',
      'pages/api/freerolls/seat-progress.js',
      'src/components/commander/freerolls/SeatedPlayerFreerollMeter.jsx',
      'pages/commander/tablet/[tableNumber].js',
      'pages/commander/waitlist/status/[id].js',
    ];
    for (const rel of ownedJsUiFiles) {
      const src = read(rel);
      expect(migrateSmarterDesignPalette(src), `${rel} #SMARTERDESIGN palette check`).toBe(src);
    }
  });
});
