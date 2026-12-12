/**
 * Round 4 PR E — Owner Intelligence & UX Unit + Route Integration Tests
 *
 * Covers:
 *  - Item #15: Multi-Venue / Group Authorization (including cross-venue refusal),
 *              Consolidated Totals, and Balanced Group Accounting Journal CSV.
 *  - Item #16: Comp-to-Revenue Ratio, Player Analytics Comp ROI enrichment,
 *              Tracked Churn Win-Back Outreach POST/GET, and 14-Day Return Attribution.
 *  - Item #17: Saved Report Presets CRUD (cap 25, auth/cross-venue, conflict handling),
 *              Owner Board Packet HTML generation + XSS escaping + Print-plain CSS,
 *              and ReportFreshnessBar / KpiDrillDownDialog primitive rendering.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';
import { clearVenueTimeZoneCache } from '../../src/lib/commander/venueTimeZone';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, ai: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

globalThis.React = React;

import {
  resolveAuthorizedGroupVenues,
  validateRequestedGroupVenues,
  consolidateVenueSummaries,
  buildGroupAccountingJournalCsv,
} from '../../src/lib/commander/groupScope';
import {
  computeCompToRevenueRatio,
  computeReturnAttribution,
  validateWinBackOutreachPayload,
} from '../../src/lib/commander/churnOutreach';
import { buildOwnerBoardPacketHtml } from '../../src/lib/commander/ownerBoardPacket';
import groupSummaryHandler from '../../pages/api/reports/group-summary';
import churnOutreachHandler from '../../pages/api/analytics/churn-outreach';
import playersAnalyticsHandler from '../../pages/api/analytics/players';
import presetsHandler, { MAX_REPORT_PRESETS } from '../../pages/api/reports/presets';
import boardPacketHandler from '../../pages/api/reports/board-packet';
import ReportFreshnessBar from '../../src/components/commander/reports/ReportFreshnessBar.jsx';
import KpiDrillDownDialog from '../../src/components/commander/reports/KpiDrillDownDialog.jsx';

const OWNER_USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';

const OWNER_V1 = staffRow('staff-owner-1', 101, 'owner', { user_id: OWNER_USER_ID, display_name: 'Elena Owner' });
const OWNER_V2 = staffRow('staff-owner-2', 102, 'manager', { user_id: OWNER_USER_ID, display_name: 'Elena Owner' });
const DEALER_V3 = staffRow('staff-dealer-3', 103, 'dealer', { user_id: OWNER_USER_ID, display_name: 'Elena Dealer' });
const INACTIVE_V4 = staffRow('staff-inactive-4', 104, 'owner', { user_id: OWNER_USER_ID, is_active: false, display_name: 'Elena Old' });
const FLOOR_V1 = staffRow('staff-floor-1', 101, 'floor', { display_name: 'Frankie Floor' });
const OTHER_OWNER_V9 = staffRow('staff-other-9', 999, 'owner', { user_id: OTHER_USER_ID, display_name: 'Rival Owner' });

function seedMultiVenueDb(extra = {}) {
  clearVenueTimeZoneCache();
  const db = harness.reset({
    commander_staff: [OWNER_V1, OWNER_V2, DEALER_V3, INACTIVE_V4, FLOOR_V1, OTHER_OWNER_V9],
    poker_venues: [
      { id: 101, name: 'Ace Room North', city: 'Austin', state: 'TX', timezone: 'America/Chicago', venue_type: 'poker_room', claimed_by: OWNER_USER_ID },
      { id: 102, name: 'Ace Room South', city: 'Dallas', state: 'TX', timezone: 'America/Chicago', venue_type: 'poker_room', claimed_by: null },
      { id: 103, name: 'Dealer Only Room', city: 'Houston', state: 'TX', timezone: 'America/Chicago', venue_type: 'poker_room', claimed_by: null },
      { id: 104, name: 'Former Room', city: 'El Paso', state: 'TX', timezone: 'America/Denver', venue_type: 'poker_room', claimed_by: null },
      { id: 999, name: 'Competitor Club', city: 'Las Vegas', state: 'NV', timezone: 'America/Los_Angeles', venue_type: 'poker_room', claimed_by: OTHER_USER_ID },
    ],
    commander_venue_settings: [
      { venue_id: 101, updated_at: '2026-12-10T10:00:00.000Z', desk_customization: { tc_config: { business_day_rollover_hour: 4 } } },
      { venue_id: 102, updated_at: '2026-12-10T10:00:00.000Z', desk_customization: { tc_config: { business_day_rollover_hour: 2 } } },
      { venue_id: 999, updated_at: '2026-12-10T10:00:00.000Z', desk_customization: {} },
    ],
    commander_tables: [
      { id: 't-101-1', venue_id: 101, table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'in_use' },
      { id: 't-102-1', venue_id: 102, table_number: 1, table_name: 'Main Table', max_seats: 9, status: 'in_use' },
    ],
    commander_games: [],
    commander_tournaments: [],
    commander_tournament_entries: [],
    commander_table_sessions: [],
    commander_cash_transactions: [],
    commander_member_comp_log: [],
    commander_comp_transactions: [],
    commander_waitlist: [],
    commander_tax_events: [],
    commander_ctr_filings: [],
    commander_notifications: [],
    commander_notification_log: [],
    commander_audit_logs: [],
    commander_day_closes: [],
    commander_checkins: [],
    commander_members: [],
    commander_player_stats: [],
    profiles: [],
    ...extra,
  });
  installDeskPatch(db);
  return db;
}

describe('Item #15 — Multi-Venue / Group Scope & Consolidated Reporting', () => {
  beforeEach(() => {
    seedMultiVenueDb();
  });

  it('resolves ONLY active owner/manager venues and excludes dealer-only, inactive, and rival venues', async () => {
    const venues = await resolveAuthorizedGroupVenues(harness.client(), OWNER_V1);
    const ids = venues.map((v) => v.venue_id);
    expect(ids).toEqual([101, 102]);
    expect(ids).not.toContain(103); // dealer role only
    expect(ids).not.toContain(104); // inactive membership
    expect(ids).not.toContain(999); // competitor venue
    expect(venues[0].is_primary).toBe(true);
  });

  it('refuses client-supplied venue_ids outside the caller authorized set', () => {
    const authorized = [{ venue_id: 101, name: 'Room A' }, { venue_id: 102, name: 'Room B' }];
    const denied = validateRequestedGroupVenues(authorized, '101,999');
    expect(denied.ok).toBe(false);
    expect(denied.unauthorized).toEqual([999]);

    const allowed = validateRequestedGroupVenues(authorized, '102');
    expect(allowed.ok).toBe(true);
    expect(allowed.venues.map((v) => v.venue_id)).toEqual([102]);
  });

  it('GET /api/reports/group-summary returns 403 on cross-venue request and 403 for non-manager staff', async () => {
    const crossRes = await call(groupSummaryHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { days: '30', venue_ids: '101,999' },
    });
    expect(crossRes.statusCode).toBe(403);
    expect(crossRes.headers['cache-control']).toBe('private, no-store');

    const floorRes = await call(groupSummaryHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR_V1),
      query: { days: '30' },
    });
    expect(floorRes.statusCode).toBe(403);
  });

  it('consolidates per-venue metrics into exact group totals and balanced accounting journal CSV', () => {
    const result = consolidateVenueSummaries([
      {
        venue_id: 101,
        venue_name: 'Ace Room North',
        revenue: { time_revenue: 1200.5, membership_revenue: 300, tournament_fees: 450, comps_issued: 120, comps_voided: 20, cash_in: 5000, cash_out: 4200 },
        daily_summary: { total_players: 45, cash_players: 30, tournament_entries: 20, tournaments_run: 1 },
        table_utilization: { total_tables: 10, active_tables: 6, table_hours: 40, seat_hours: 240, avg_seat_occupancy_percent: 66.7 },
        waitlist: { total_entries: 50, seated: 40, resolved_entries: 45, avg_wait_minutes: 12, wait_samples: 40 },
        tax: { w2g_events: 2, w2g_generated: 1, w2g_pending: 1, w2g_net_total: 14000, ctr_filings_total: 1, ctr_open_count: 1 },
      },
      {
        venue_id: 102,
        venue_name: '=EvilFormula Club',
        revenue: { time_revenue: 800, membership_revenue: 150, tournament_fees: 250, comps_issued: 80, comps_voided: 0, cash_in: 3000, cash_out: 2500 },
        daily_summary: { total_players: 35, cash_players: 25, tournament_entries: 15, tournaments_run: 1 },
        table_utilization: { total_tables: 8, active_tables: 4, table_hours: 20, seat_hours: 90, avg_seat_occupancy_percent: 50 },
        waitlist: { total_entries: 30, seated: 20, resolved_entries: 25, avg_wait_minutes: 18, wait_samples: 20 },
        tax: { w2g_events: 1, w2g_generated: 1, w2g_pending: 0, w2g_net_total: 6500, ctr_filings_total: 0, ctr_open_count: 0 },
      },
    ]);

    expect(result.venue_count).toBe(2);
    expect(result.consolidated.revenue.total_revenue).toBe(3150.5);
    expect(result.consolidated.revenue.comps_net).toBe(180);
    expect(result.consolidated.revenue.net_after_comps).toBe(2970.5);
    expect(result.consolidated.daily_summary.total_players).toBe(80);
    expect(result.consolidated.table_utilization.table_hours).toBe(60);
    expect(result.consolidated.waitlist.conversion_rate).toBe(86); // 60/70
    expect(result.consolidated.waitlist.avg_wait_minutes).toBe(14); // (12*40 + 18*20)/60
    expect(result.consolidated.tax.w2g_pending).toBe(1);
    expect(result.consolidated.tax.ctr_open_count).toBe(1);

    const csv = buildGroupAccountingJournalCsv(result, { startKey: '2026-12-01', endKey: '2026-12-11' });
    expect(csv).toContain('*JournalNo,*JournalDate,AccountCode,AccountName,Debits,Credits,Description,Venue,VenueID');
    // Formula-injection prefix escaped cleanly
    expect(csv).toContain(`"'=EvilFormula Club"`);

    // Verify exact double-entry balance across the entire consolidated journal CSV
    const dataLines = csv.split('\n').slice(1);
    let debitCents = 0;
    let creditCents = 0;
    for (const line of dataLines) {
      const cols = line.split(',');
      debitCents += Math.round((Number(cols[4]) || 0) * 100);
      creditCents += Math.round((Number(cols[5]) || 0) * 100);
    }
    expect(debitCents).toBeGreaterThan(0);
    expect(debitCents).toBe(creditCents);
  });

  it('GET /api/reports/group-summary returns live consolidated data and supports ?format=accounting-csv', async () => {
    const nowIso = new Date().toISOString();
    seedMultiVenueDb({
      commander_cash_transactions: [
        { id: 'c1', venue_id: 101, type: 'time_purchase', amount: 500, payment_method: 'cash', voided_at: null, created_at: nowIso },
        { id: 'c2', venue_id: 102, type: 'membership', amount: 250, payment_method: 'card', voided_at: null, created_at: nowIso },
        { id: 'c3', venue_id: 999, type: 'time_purchase', amount: 99999, payment_method: 'cash', voided_at: null, created_at: nowIso },
      ],
    });

    const jsonRes = await call(groupSummaryHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { days: '7' },
    });
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.body.data.authorized_venue_count).toBe(2);
    expect(jsonRes.body.data.consolidated.revenue.total_revenue).toBe(750);
    // Competitor venue 999 revenue ($99,999) MUST NOT leak into consolidated totals
    expect(jsonRes.body.data.venues.map((v) => v.venue_id).sort()).toEqual([101, 102]);

    const csvRes = await call(groupSummaryHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { days: '7', format: 'accounting-csv' },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(String(csvRes.body)).toContain('Ace Room North');
    expect(String(csvRes.body)).toContain('Ace Room South');
    expect(String(csvRes.body)).not.toContain('Competitor Club');
  });
});

describe('Item #16 — Comp-to-Revenue Ratio, Churn Win-Back Outreach & 14-Day Return Attribution', () => {
  beforeEach(() => {
    seedMultiVenueDb();
  });

  it('computes comp_to_revenue_pct and status thresholds safely (including divide-by-zero)', () => {
    expect(computeCompToRevenueRatio({ compsIssued: 100, timeRevenue: 1000 })).toMatchObject({
      comp_to_revenue_pct: 10,
      status: 'healthy',
    });
    expect(computeCompToRevenueRatio({ compsIssued: 180, timeRevenue: 700, tournamentFees: 300 })).toMatchObject({
      comp_to_revenue_pct: 18,
      status: 'elevated',
    });
    expect(computeCompToRevenueRatio({ compsIssued: 300, cashBuyins: 500, timeRevenue: 500 })).toMatchObject({
      comp_to_revenue_pct: 30,
      status: 'over_comped',
    });
    // Zero comps and zero revenue -> 0% healthy (no NaN)
    expect(computeCompToRevenueRatio({ compsIssued: 0, cashBuyins: 0, timeRevenue: 0, tournamentFees: 0 })).toMatchObject({
      comp_to_revenue_pct: 0,
      status: 'healthy',
    });
    // Comps issued with zero revenue -> 100% over_comped (no Infinity)
    expect(computeCompToRevenueRatio({ compsIssued: 50, cashBuyins: 0, timeRevenue: 0, tournamentFees: 0 })).toMatchObject({
      comp_to_revenue_pct: 100,
      status: 'over_comped',
    });
  });

  it('matches churn_winback offers against checkins and table sessions strictly within the 14-day window', () => {
    const sentBase = '2026-12-01T12:00:00.000Z';
    const logs = [
      // Returned via checkin 3 days later -> MATCH
      { id: 'n1', notification_type: 'churn_winback', channel: 'sms', title: 'Come Back', body: 'Msg 1', status: 'sent', sent_at: sentBase, metadata: { venue_id: 101, player_id: 'm1', member_id: 'm1', player_name: 'Alice Ace', offer_code: 'WB14' } },
      // Returned via table session 10 days later -> MATCH
      { id: 'n2', notification_type: 'churn_winback', channel: 'in_app', title: 'VIP Bonus', body: 'Msg 2', status: 'sent', sent_at: sentBase, metadata: { venue_id: 101, player_id: 'm2', member_id: 'm2', player_name: 'Bob Bluff', offer_code: 'VIP25' } },
      // Checked in BEFORE sent_at and 16 days AFTER sent_at -> NO MATCH
      { id: 'n3', notification_type: 'churn_winback', channel: 'email', title: 'We Miss You', body: 'Msg 3', status: 'sent', sent_at: sentBase, metadata: { venue_id: 101, player_id: 'm3', member_id: 'm3', player_name: 'Cara Call', offer_code: 'MISS' } },
      // Non-winback notification type -> IGNORED
      { id: 'n4', notification_type: 'seat_available', channel: 'sms', title: 'Seat', body: 'Seat ready', status: 'sent', sent_at: sentBase, metadata: { venue_id: 101, player_id: 'm1' } },
    ];
    const checkins = [
      { id: 'ck1', member_id: 'm1', checked_in_at: '2026-12-04T12:00:00.000Z' }, // +3 days
      { id: 'ck2', member_id: 'm3', checked_in_at: '2026-11-28T12:00:00.000Z' }, // before sent_at
      { id: 'ck3', member_id: 'm3', checked_in_at: '2026-12-17T12:00:00.000Z' }, // +16 days (outside 14d window)
    ];
    const sessions = [
      { id: 'ts1', member_id: 'm2', player_name: 'Bob Bluff', started_at: '2026-12-11T12:00:00.000Z' }, // +10 days
    ];

    const attr = computeReturnAttribution(logs, checkins, sessions, 14);
    expect(attr.sent_count).toBe(3);
    expect(attr.returned_count).toBe(2);
    expect(attr.conversion_rate_pct).toBe(66.7);
    expect(attr.per_player).toHaveLength(3);

    const byId = Object.fromEntries(attr.per_player.map((p) => [p.outreach_id, p]));
    expect(byId.n1).toMatchObject({ returned: true, days_to_return: 3, return_source: 'checkin' });
    expect(byId.n2).toMatchObject({ returned: true, days_to_return: 10, return_source: 'table_session' });
    expect(byId.n3).toMatchObject({ returned: false, days_to_return: null, return_source: null });
  });

  it('POST and GET /api/analytics/churn-outreach enforce venue isolation, record log, and compute live return attribution', async () => {
    // Reject cross-venue POST
    const crossPost = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER_V1),
      body: { venue_id: 999, player_id: 'm1', player_name: 'Alice', offer_title: 'Test', channel: 'in_app', message: 'Hi' },
    });
    expect(crossPost.statusCode).toBe(403);

    // Reject invalid payload
    expect(validateWinBackOutreachPayload({ player_id: 'm1', player_name: 'Alice', channel: 'carrier_pigeon', message: 'Hi' }).ok).toBe(false);

    // Seed a rival venue's churn_winback notification to prove GET never leaks cross-venue rows
    harness.db.tables.commander_notifications.push({
      id: 'rival-log-1',
      venue_id: 999,
      player_id: null,
      notification_type: 'promotion',
      channel: 'in_app',
      title: 'Rival Offer',
      message: 'Secret',
      status: 'sent',
      sent_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      metadata: { campaign_kind: 'churn_winback', venue_id: 999, player_id: 'rival-p', player_name: 'Rival Player' },
    });

    // POST tracked win-back offer for Venue 101
    const postRes = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER_V1),
      body: {
        venue_id: 101,
        player_id: 'm1',
        member_id: 'm1',
        player_name: 'Derek Fields',
        offer_title: 'Come-Back Table Bonus',
        offer_code: 'WINBACK14',
        channel: 'in_app',
        message: 'Welcome Back! Show WINBACK14 At The Desk.',
      },
    });
    expect(postRes.statusCode).toBe(201);
    expect(postRes.headers['cache-control']).toBe('private, no-store');
    expect(postRes.body.data.outreach.notification_type).toBe('promotion');
    expect(postRes.body.data.outreach.metadata.campaign_kind).toBe('churn_winback');
    expect(postRes.body.data.outreach.metadata.offer_code).toBe('WINBACK14');

    // Add a subsequent check-in 2 hours later for m1 at Venue 101
    harness.db.tables.commander_checkins.push({
      id: 'chk-return-1',
      venue_id: 101,
      member_id: 'm1',
      checked_in_at: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
    });

    const getRes = await call(churnOutreachHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '101', window_days: '14' },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.sent_count).toBe(1); // Rival venue log excluded!
    expect(getRes.body.data.returned_count).toBe(1);
    expect(getRes.body.data.conversion_rate_pct).toBe(100);
    expect(getRes.body.data.per_player[0].player_name).toBe('Derek Fields');
  });

  it('GET /api/analytics/players includes comp_to_revenue_pct and comp_roi_status per player', async () => {
    seedMultiVenueDb({
      commander_members: [
        { id: 'mem-1', venue_id: 101, first_name: 'Over', last_name: 'Comped', total_visits: 15, total_hours_played: 50, last_visit: '2026-12-10T10:00:00Z', comp_lifetime_earned: 400 },
        { id: 'mem-2', venue_id: 101, first_name: 'Healthy', last_name: 'Reg', total_visits: 20, total_hours_played: 80, last_visit: '2026-12-11T10:00:00Z', comp_lifetime_earned: 50 },
      ],
      commander_member_comp_log: [
        { id: 'cl-1', venue_id: 101, member_id: 'mem-1', type: 'award', amount: 300, notes: '' },
        { id: 'cl-2', venue_id: 101, member_id: 'mem-2', type: 'award', amount: 50, notes: '' },
      ],
      commander_table_sessions: [
        { id: 'ts-1', venue_id: 101, member_id: 'mem-1', total_charge: 1000, amount_paid: 1000 },
        { id: 'ts-2', venue_id: 101, member_id: 'mem-2', total_charge: 1000, amount_paid: 1000 },
      ],
    });

    const res = await call(playersAnalyticsHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '101' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.players).toHaveLength(2);

    const byMember = Object.fromEntries(res.body.players.map((p) => [p.member_id, p]));
    expect(byMember['mem-1']).toMatchObject({ comp_to_revenue_pct: 30, comp_roi_status: 'over_comped' });
    expect(byMember['mem-2']).toMatchObject({ comp_to_revenue_pct: 5, comp_roi_status: 'healthy' });
  });
});

describe('Item #17 — Saved Report Presets CRUD, Owner Board Packet XSS Escaping & UI Primitives', () => {
  beforeEach(() => {
    seedMultiVenueDb();
  });

  it('presets CRUD allows staff GET, requires manager POST/DELETE, enforces cross-venue & 25-preset cap', async () => {
    // Staff (floor) can GET presets
    const floorGet = await call(presetsHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR_V1),
      query: { venue_id: '101', report_key: 'revenue' },
    });
    expect(floorGet.statusCode).toBe(200);
    expect(floorGet.body.data.presets).toEqual([]);
    expect(floorGet.body.data.max_presets).toBe(MAX_REPORT_PRESETS);

    // Staff (floor) CANNOT POST a preset (guardManager)
    const floorPost = await call(presetsHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_V1),
      body: { venue_id: 101, name: 'Weekend View', report_key: 'revenue', filters: { range: 'week' } },
    });
    expect(floorPost.statusCode).toBe(403);

    // Cross-venue POST refused
    const crossPost = await call(presetsHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER_V1),
      body: { venue_id: 999, name: 'Sneaky', report_key: 'revenue', filters: { range: 'week' } },
    });
    expect(crossPost.statusCode).toBe(403);

    // Manager creates a preset -> persisted in desk_customization.report_presets
    const createRes = await call(presetsHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER_V1),
      body: { venue_id: 101, name: 'Friday 30d', report_key: 'revenue', filters: { range: 'month', scope: 'venue' } },
    });
    expect(createRes.statusCode).toBe(201);
    const createdId = createRes.body.data.preset.id;
    expect(createdId).toBeTruthy();
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.report_presets).toHaveLength(1);
    // Existing tc_config was preserved by fn_commander_desk_patch!
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.business_day_rollover_hour).toBe(4);

    // GET reads it back filtered by report_key
    const listRes = await call(presetsHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '101', report_key: 'revenue' },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body.data.presets).toHaveLength(1);
    expect(listRes.body.data.presets[0].name).toBe('Friday 30d');

    // DELETE removes the preset
    const delRes = await call(presetsHandler, {
      method: 'DELETE',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '101', id: createdId },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.body.data.deleted_id).toBe(createdId);
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.report_presets).toEqual([]);

    // Enforces 25-preset cap per venue
    harness.db.tables.commander_venue_settings[0].desk_customization.report_presets = Array.from(
      { length: MAX_REPORT_PRESETS },
      (_, i) => ({ id: `p-${i}`, name: `Preset ${i}`, report_key: 'revenue', filters: {}, created_by: 'Mgr', created_at: '2026-12-10T00:00:00Z' })
    );
    const capRes = await call(presetsHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER_V1),
      body: { venue_id: 101, name: 'Preset 26', report_key: 'revenue', filters: { range: 'week' } },
    });
    expect(capRes.statusCode).toBe(400);
    expect(capRes.body.error).toContain('25');
  });

  it('Owner Board Packet strictly escapes XSS payloads, includes all 5 sections, and uses plain print CSS with zero inline scripts', async () => {
    const html = buildOwnerBoardPacketHtml({
      generated_at: '2026-12-12T04:00:00.000Z',
      venue: {
        name: 'Ace Club <script>alert("xss")</script>',
        city: 'Austin <img src=x onerror=alert(1)>',
        state: 'TX',
        timezone: 'America/Chicago',
      },
      period: { label: 'week', start_key: '2026-12-05', end_key: '2026-12-11', timezone: 'America/Chicago', rollover_hour: 4 },
      daily_summary: { total_players: 120, cash_players: 85, tournament_entries: 40, tournaments_run: 2, table_hours: 92.5, seat_hours: 480, revenue: 6420.5 },
      revenue: { total_revenue: 6420.5, time_revenue: 4200, membership_revenue: 820.5, tournament_fees: 1400, comps_issued: 350, comps_voided: 50, comps_net: 300, net_after_comps: 6120.5, comp_to_revenue_pct: 5.4, comp_roi_status: 'healthy', payment_split: { cash: 3500, card: 1520.5 } },
      table_utilization: { total_tables: 12, active_tables: 8, total_table_hours: 92.5, total_seat_hours: 480, avg_seat_occupancy_percent: 57.6, avg_uptime_percent: 45.2, revenue_per_table_hour: 69.41, top_tables: [{ table_name: '<b>Feature Table</b>', total_hours: 30, seat_hours: 180, seat_occupancy_percent: 66.7, session_count: 42, revenue_per_table_hour: 75 }] },
      waitlist: { total_entries: 90, seated: 72, conversion_rate: 84, abandonment_rate: 16, no_shows: 6, no_show_rate: 7, avg_wait_minutes: 14, median_wait_minutes: 11, max_wait_minutes: 38, avg_call_to_seat_minutes: 3.2, wait_samples: 75, call_to_seat_samples: 70 },
      tax_compliance: { w2g_events_count: 3, w2g_generated_count: 2, w2g_pending_count: 1, w2g_net_total: 21500, w2g_withholding_total: 0, ctr_total_count: 1, ctr_filed_count: 1, ctr_open_count: 0, ctr_overdue_count: 0 },
    });

    // Strict XSS protection
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<b>Feature Table</b>');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;b&gt;Feature Table&lt;/b&gt;');

    // All 5 board sections + @media print styling + rollover stamp
    expect(html).toContain('1. Executive Period Summary');
    expect(html).toContain('2. Revenue &amp; Comp Economics');
    expect(html).toContain('3. Table Utilization');
    expect(html).toContain('4. Waitlist Funnel &amp; Response Metrics');
    expect(html).toContain('5. Tax (W-2G) &amp; Title 31 Compliance Status');
    expect(html).toContain('@media print');
    expect(html).toContain('Rollover: 04:00');
    expect(html).not.toMatch(/box-shadow\s*:(?!\s*none)/i);

    // Route enforces cross-venue 403 and serves HTML when format=html
    const crossRes = await call(boardPacketHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '999', range: 'week' },
    });
    expect(crossRes.statusCode).toBe(403);

    const htmlRes = await call(boardPacketHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '101', range: 'week', format: 'html' },
    });
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.headers['content-type']).toContain('text/html');
    expect(htmlRes.headers['content-security-policy']).toContain("default-src 'none'");
    expect(String(htmlRes.body)).toContain('Owner Board Packet');
    expect(String(htmlRes.body)).toContain('Ace Room North');
  });

  it('ReportFreshnessBar and KpiDrillDownDialog render with SatinDialog registry ID and deterministic SSR output', () => {
    const freshnessSsr = renderToStaticMarkup(
      React.createElement(ReportFreshnessBar, { asOf: null, timeZone: 'America/Chicago', rolloverHour: 4 })
    );
    expect(freshnessSsr).toContain('Data As Of --');
    expect(freshnessSsr).toContain('America/Chicago');
    expect(freshnessSsr).toContain('Rollover 4:00');

    const dialogHtml = renderToStaticMarkup(
      React.createElement(KpiDrillDownDialog, {
        open: true,
        onClose: () => {},
        title: 'House Revenue Breakdown',
        value: '$2,140.50',
        columns: ['Stream', 'Amount'],
        rows: [['Time Billing', '$1,265.50']],
      })
    );
    expect(dialogHtml).toContain('data-satin-dialog="report-kpi-drilldown"');
    expect(dialogHtml).toContain('role="dialog"');
    expect(dialogHtml).toContain('House Revenue Breakdown');
    expect(dialogHtml).toContain('Time Billing');
  });
});
