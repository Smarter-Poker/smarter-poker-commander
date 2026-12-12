/**
 * Round 5 PR 4 — Owner Intelligence, Closed-Loop Churn Win-Back & Compliance Accuracy Tests
 *
 * Proves every R5-4 backend fix:
 *  1. Closed-Loop Churn Win-Back (/api/analytics/churn-outreach):
 *     - Strictly venue-scoped commander_notifications (ZERO cross-venue global scan)
 *     - FK-safe player_id (null for unlinked club members; real linked user_id when present)
 *     - 7-day duplicate-outreach cooldown per (venue_id, member_key) -> HTTP 409
 *     - Optional atomic welcome-back comp via commander_txn_award_comp RPC
 *     - commander_audit_logs entry on send + accurate 14-day return attribution
 *  2. Multi-Venue Group Perf Bomb & RBAC:
 *     - ?meta_only=1 on /api/reports/group-summary performs ZERO transaction/session scans
 *     - resolveAuthorizedGroupVenues reads staff.user_id || staff.linked_user_id
 *     - ?format=accounting-csv enforces denyExportPermission, audit log, and nosniff
 *  3. Board Packet Accuracy & RBAC (/api/reports/board-packet):
 *     - Includes membership_revenue in comp-to-revenue ratio (fixes Texas club false Over-Comped)
 *     - Populates group_venues Section 6 for multi-venue managers
 *     - Computes ctr_overdue_count across ALL open unfiled CTRs (unclipped to report window)
 *     - Surfaces adjustments_net_delta from commander_day_closes in JSON & HTML
 *     - Enforces denyExportPermission, audit log, and nosniff on ?format=html
 *  4. Player Analytics Accuracy (/api/analytics/players):
 *     - Order-independent award/reversal comp netting (netMemberComps)
 *     - Deduplication across commander_members.user_id + commander_player_stats
 *     - Membership & tournament fee inclusion in comp-to-revenue ratio
 *     - Honest comp_ratio_unavailable: true warning when enrichment fails
 *  5. Multi-Venue Rollup Compliance (/api/analytics/multi-venue-rollup):
 *     - Strictly > $10,000 CTR threshold, separate cash-in vs cash-out, void/non-cash excluded
 *     - W-2G pending flags aligned with w2gRules.js (already-generated W-2G never counted pending)
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';
import { clearVenueTimeZoneCache } from '../../src/lib/commander/venueTimeZone';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, ai: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

import { resolveAuthorizedGroupVenues } from '../../src/lib/commander/groupScope';
import { computeCompToRevenueRatio } from '../../src/lib/commander/churnOutreach';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import churnOutreachHandler from '../../pages/api/analytics/churn-outreach';
import groupSummaryHandler from '../../pages/api/reports/group-summary';
import boardPacketHandler from '../../pages/api/reports/board-packet';
import playersAnalyticsHandler, {
  netMemberComps,
  deduplicateLinkedPlayers,
} from '../../pages/api/analytics/players';
import multiVenueRollupHandler, {
  aggregateMultiVenueRollup,
} from '../../pages/api/analytics/multi-venue-rollup';

const OWNER_UID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const LINKED_PIN_UID = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const PLAYER_AUTH_UID = 'cccccccc-3333-4333-8333-cccccccccccc';

const OWNER_V1 = staffRow('st-owner-1', 201, 'owner', { user_id: OWNER_UID, display_name: 'Maya Owner' });
const OWNER_V2 = staffRow('st-owner-2', 202, 'manager', { user_id: OWNER_UID, display_name: 'Maya Owner' });
const PIN_LINKED_V1 = staffRow('st-pin-1', 201, 'manager', {
  user_id: null,
  linked_user_id: LINKED_PIN_UID,
  display_name: 'Pete Pin',
});
const PIN_LINKED_V2 = staffRow('st-pin-2', 202, 'manager', {
  user_id: null,
  linked_user_id: LINKED_PIN_UID,
  display_name: 'Pete Pin',
});
const FLOOR_V1 = staffRow('st-floor-1', 201, 'floor', { display_name: 'Fred Floor' });

function seedDb(extra = {}) {
  clearVenueTimeZoneCache();
  const db = harness.reset({
    commander_staff: [OWNER_V1, OWNER_V2, PIN_LINKED_V1, PIN_LINKED_V2, FLOOR_V1],
    poker_venues: [
      { id: 201, name: 'Lone Star Card House', city: 'Austin', state: 'TX', timezone: 'America/Chicago', venue_type: 'poker_room', claimed_by: OWNER_UID },
      { id: 202, name: 'Hill Country Club', city: 'San Antonio', state: 'TX', timezone: 'America/Chicago', venue_type: 'poker_room', claimed_by: null },
      { id: 999, name: 'Outside Club', city: 'Miami', state: 'FL', timezone: 'America/New_York', venue_type: 'poker_room', claimed_by: null },
    ],
    commander_venue_settings: [
      { venue_id: 201, updated_at: '2026-12-10T10:00:00.000Z', desk_customization: { tc_config: { business_day_rollover_hour: 4 } } },
      { venue_id: 202, updated_at: '2026-12-10T10:00:00.000Z', desk_customization: { tc_config: { business_day_rollover_hour: 2 } } },
    ],
    commander_tables: [
      { id: 'tbl-201-1', venue_id: 201, table_number: 1, max_seats: 9, status: 'in_use' },
      { id: 'tbl-202-1', venue_id: 202, table_number: 1, max_seats: 9, status: 'in_use' },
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
    commander_audit_logs: [],
    commander_day_closes: [],
    commander_checkins: [],
    commander_members: [],
    commander_player_stats: [],
    profiles: [],
    ...extra,
  });
  installDeskPatch(db);
  db.rpcHandlers.log_audit_event = (args) => {
    const id = `audit-${Date.now()}-${(db.tables.commander_audit_logs?.length || 0) + 1}`;
    const meta = args.p_metadata && typeof args.p_metadata === 'object' ? { ...args.p_metadata } : {};
    const ip = meta.ip_address || null;
    delete meta.ip_address;
    db.tables.commander_audit_logs.push({
      id,
      venue_id: args.p_venue_id,
      user_id: args.p_user_id || null,
      staff_id: args.p_staff_id || null,
      actor_type: args.p_actor_type || 'staff',
      actor_name: meta.actor_name || null,
      action: args.p_action,
      action_category: args.p_action_category,
      target_type: args.p_target_type || null,
      target_id: args.p_target_id || null,
      changes: args.p_changes || {},
      metadata: meta,
      ip_address: ip,
      status: 'success',
      created_at: new Date().toISOString(),
    });
    return { data: id, error: null };
  };
  db.rpcHandlers.commander_txn_award_comp = (args) => {
    const member = (db.tables.commander_members || []).find(
      (m) => String(m.id) === String(args.p_member_id) && String(m.venue_id) === String(args.p_venue_id)
    );
    if (!member) return { data: null, error: { message: 'Member not found' } };
    const amt = Number(args.p_log_amount ?? args.p_comp_delta ?? args.p_amount) || 0;
    const prevBal = Number(member.comp_balance) || 0;
    member.comp_balance = Math.round((prevBal + amt) * 100) / 100;
    member.comp_lifetime_earned = Math.round(((Number(member.comp_lifetime_earned) || 0) + amt) * 100) / 100;
    const logRow = {
      id: `comp-log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      venue_id: args.p_venue_id,
      member_id: member.id,
      type: 'award',
      amount: amt,
      balance_after: member.comp_balance,
      reason: args.p_reason || 'Welcome-Back Offer',
      notes: args.p_notes || '',
      created_at: new Date().toISOString(),
    };
    db.tables.commander_member_comp_log.push(logRow);
    return {
      data: {
        comp_log_id: logRow.id,
        new_balance: member.comp_balance,
        new_lifetime_earned: member.comp_lifetime_earned,
      },
      error: null,
    };
  };
  return db;
}

describe('R5-4.1 — Closed-Loop Internal Churn Win-Back & Attribution', () => {
  beforeEach(() => {
    seedDb({
      commander_members: [
        {
          id: 'mem-unlinked-1',
          venue_id: 201,
          user_id: null,
          first_name: 'Unlinked',
          last_name: 'Regular',
          membership_status: 'active',
          comp_balance: 10,
          comp_lifetime_earned: 10,
        },
        {
          id: 'mem-linked-2',
          venue_id: 201,
          user_id: PLAYER_AUTH_UID,
          first_name: 'Linked',
          last_name: 'VIP',
          membership_status: 'active',
          comp_balance: 20,
          comp_lifetime_earned: 20,
        },
      ],
      profiles: [{ id: PLAYER_AUTH_UID, display_name: 'Linked VIP' }],
    });
  });

  it('delivers venue-scoped commander_notifications with player_id=null for unlinked members (zero FK risk) and credits comp atomically', async () => {
    const res = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER_V1),
      body: {
        venue_id: 201,
        player_id: 'mem-unlinked-1',
        member_id: 'mem-unlinked-1',
        player_name: 'Unlinked Regular',
        offer_title: '$25 Welcome-Back Offer',
        offer_code: 'COMEBACK25',
        comp_amount: 25,
        credit_comp: true,
        channel: 'in_app',
        message: 'Welcome back! Enjoy $25 in club comps.',
      },
    });

    expect(res.statusCode).toBe(201);
    const data = res.body.data;
    expect(data.comp_credited).toBe(true);
    expect(data.comp_amount).toBe(25);
    expect(data.new_comp_balance).toBe(35);

    // Written to commander_notifications with venue_id, promotion type (CHECK-safe), and player_id: null
    expect(harness.db.tables.commander_notifications).toHaveLength(1);
    const notif = harness.db.tables.commander_notifications[0];
    expect(notif.venue_id).toBe(201);
    expect(notif.player_id).toBeNull();
    expect(notif.notification_type).toBe('promotion');
    expect(notif.channel).toBe('in_app');
    expect(notif.metadata.campaign_kind).toBe('churn_winback');
    expect(notif.metadata.member_id).toBe('mem-unlinked-1');
    expect(notif.metadata.comp_credited).toBe(true);

    // Audit log recorded
    expect(harness.db.tables.commander_audit_logs.some((a) => a.action === 'churn_winback_sent' && a.venue_id === 201)).toBe(true);
  });

  it('sets commander_notifications.player_id ONLY when a verified linked auth user_id exists', async () => {
    const res = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER_V1),
      body: {
        venue_id: 201,
        member_id: 'mem-linked-2',
        player_name: 'Linked VIP',
        offer_title: 'VIP Return Bonus',
        offer_code: 'VIP50',
        comp_amount: 50,
        channel: 'in_app',
        message: 'We saved your seat!',
      },
    });

    expect(res.statusCode).toBe(201);
    const notif = harness.db.tables.commander_notifications[0];
    expect(notif.player_id).toBe(PLAYER_AUTH_UID);
    expect(notif.metadata.linked_user_id).toBe(PLAYER_AUTH_UID);
    expect(res.body.data.new_comp_balance).toBe(70);
  });

  it('enforces a strict 7-day duplicate-outreach cooldown per (venue_id, member_key) returning HTTP 409', async () => {
    const payload = {
      venue_id: 201,
      member_id: 'mem-unlinked-1',
      player_name: 'Unlinked Regular',
      offer_title: 'Come-Back Bonus',
      offer_code: 'WB14',
      comp_amount: 15,
      channel: 'in_app',
      message: 'First offer',
    };

    const first = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER_V1),
      body: payload,
    });
    expect(first.statusCode).toBe(201);

    const dup = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER_V1),
      body: { ...payload, message: 'Duplicate within 7 days' },
    });
    expect(dup.statusCode).toBe(409);
    expect(String(dup.body?.error?.message || dup.body?.error || '')).toMatch(/7 days|already sent/i);
    // Comp must NOT have been double-credited
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(1);

    // Backdate the first outreach by 8 days -> allowed again
    harness.db.tables.commander_notifications[0].sent_at = new Date(Date.now() - 8 * 86400 * 1000).toISOString();
    harness.db.tables.commander_notifications[0].created_at = harness.db.tables.commander_notifications[0].sent_at;

    const afterCooldown = await call(churnOutreachHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER_V1),
      body: { ...payload, message: 'Allowed after 7 days' },
    });
    expect(afterCooldown.statusCode).toBe(201);
  });

  it('GET /api/analytics/churn-outreach filters strictly by venue_id and computes 14-day return attribution', async () => {
    const sentAt = new Date(Date.now() - 3 * 86400 * 1000).toISOString();
    harness.db.tables.commander_notifications.push(
      {
        id: 'n-201',
        venue_id: 201,
        player_id: null,
        notification_type: 'promotion',
        channel: 'in_app',
        title: '$25 Offer',
        message: 'Come back',
        status: 'sent',
        sent_at: sentAt,
        created_at: sentAt,
        metadata: {
          campaign_kind: 'churn_winback',
          venue_id: 201,
          member_id: 'mem-unlinked-1',
          player_id: 'mem-unlinked-1',
          player_name: 'Unlinked Regular',
          offer_code: 'COMEBACK25',
          comp_amount: 25,
          comp_credited: true,
        },
      },
      {
        id: 'n-999-rival',
        venue_id: 999,
        player_id: null,
        notification_type: 'promotion',
        channel: 'in_app',
        title: 'Rival Secret',
        message: 'Do not leak',
        status: 'sent',
        sent_at: sentAt,
        created_at: sentAt,
        metadata: {
          campaign_kind: 'churn_winback',
          venue_id: 999,
          member_id: 'mem-rival',
          player_name: 'Rival Member',
        },
      }
    );
    harness.db.tables.commander_checkins.push({
      id: 'ck-201',
      venue_id: 201,
      member_id: 'mem-unlinked-1',
      checked_in_at: new Date(Date.now() - 1 * 86400 * 1000).toISOString(),
    });

    const res = await call(churnOutreachHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '201', window_days: '14' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.sent_count).toBe(1);
    expect(res.body.data.returned_count).toBe(1);
    expect(res.body.data.conversion_rate_pct).toBe(100);
    expect(res.body.data.per_player[0]).toMatchObject({
      player_name: 'Unlinked Regular',
      comp_amount: 25,
      comp_credited: true,
      returned: true,
    });
  });

  it('recognizes ai/churn-winback notifications (metadata.source) and deduplicates multi-channel rows by idempotency_key', async () => {
    const sentAt = new Date(Date.now() - 2 * 86400 * 1000).toISOString();
    const idem = 'winback:201:mem-linked-1:2026-12-10';
    harness.db.tables.commander_notifications.push(
      {
        id: 'n-wb-inapp',
        venue_id: 201,
        player_id: PLAYER_AUTH_UID,
        notification_type: 'promotion',
        channel: 'in_app',
        title: 'Special $25.00 Come-Back Offer',
        message: 'Come back soon',
        status: 'sent',
        sent_at: sentAt,
        created_at: sentAt,
        metadata: {
          source: 'churn_winback',
          member_id: 'mem-linked-1',
          idempotency_key: idem,
          comp_amount: 25,
        },
      },
      {
        id: 'n-wb-push',
        venue_id: 201,
        player_id: PLAYER_AUTH_UID,
        notification_type: 'promotion',
        channel: 'push',
        title: 'Special $25.00 Come-Back Offer',
        message: 'Come back soon',
        status: 'failed',
        sent_at: sentAt,
        created_at: sentAt,
        metadata: {
          source: 'churn_winback',
          member_id: 'mem-linked-1',
          idempotency_key: idem,
          comp_amount: 25,
        },
      }
    );

    const res = await call(churnOutreachHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '201', window_days: '14' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.sent_count).toBe(1);
    expect(res.body.data.per_player[0]).toMatchObject({
      outreach_id: 'n-wb-inapp',
      member_id: 'mem-linked-1',
      comp_amount: 25,
      comp_credited: true,
      channel: 'in_app',
    });
  });
});

describe('R5-4.2 — Multi-Venue Group Perf Bomb Fix, linked_user_id & Export RBAC', () => {
  beforeEach(() => {
    seedDb();
  });

  it('resolveAuthorizedGroupVenues discovers all venues via staff.linked_user_id for PIN-session managers', async () => {
    const venues = await resolveAuthorizedGroupVenues(harness.client(), PIN_LINKED_V1);
    expect(venues.map((v) => v.venue_id)).toEqual([201, 202]);
    expect(venues[0].is_primary).toBe(true);
  });

  it('GET /api/reports/group-summary?meta_only=1 returns authorized venue metadata with ZERO transaction/session table scans', async () => {
    const scannedTables = [];
    const origFrom = harness.db.client.from;
    const fromSpy = vi.spyOn(harness.db.client, 'from').mockImplementation((table) => {
      scannedTables.push(table);
      return origFrom(table);
    });

    const res = await call(groupSummaryHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { meta_only: '1' },
    });

    fromSpy.mockRestore();

    expect(res.statusCode).toBe(200);
    expect(res.body.data.meta_only).toBe(true);
    expect(res.body.data.authorized_venue_count).toBe(2);
    expect(res.body.data.primary_rollover_hour).toBe(4);
    expect(res.body.data.venues).toHaveLength(2);

    const forbiddenScans = [
      'commander_cash_transactions',
      'commander_table_sessions',
      'commander_tournaments',
      'commander_tournament_entries',
      'commander_member_comp_log',
      'commander_waitlist',
      'commander_tax_events',
      'commander_ctr_filings',
    ];
    for (const tbl of forbiddenScans) {
      expect(scannedTables).not.toContain(tbl);
    }
  });

  it('GET /api/reports/group-summary?format=accounting-csv enforces export RBAC, logs audit, and sets nosniff', async () => {
    const denied = await call(groupSummaryHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR_V1),
      query: { days: '7', format: 'accounting-csv' },
    });
    expect(denied.statusCode).toBe(403);

    const ok = await call(groupSummaryHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { days: '7', format: 'accounting-csv' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.headers['content-type']).toMatch(/text\/csv/i);
    expect(harness.db.tables.commander_audit_logs.length).toBeGreaterThan(0);
  });
});

describe('R5-4.3 — Owner Board Packet Financials, Group Rollup, Full CTR Overdue & RBAC', () => {
  it('includes membership_revenue in comp ratio, activates Section 6 group_venues, counts unclipped overdue CTRs, and surfaces day-close adjustments', async () => {
    const nowDate = new Date();
    const todayIso = nowDate.toISOString();
    const todayKey = businessDateKey(nowDate, 'America/Chicago', 4);
    const oldOverdueCtrIso = new Date(Date.now() - 45 * 86400 * 1000).toISOString();

    seedDb({
      commander_cash_transactions: [
        // Texas membership club: $1,000 membership dues + $0 time/buy-in
        {
          id: 'tx-mem-1',
          venue_id: 201,
          type: 'membership',
          amount: 1000,
          payment_method: 'cash',
          created_at: todayIso,
        },
      ],
      commander_member_comp_log: [
        {
          id: 'cmp-1',
          venue_id: 201,
          member_id: 'm1',
          type: 'award',
          amount: 100,
          created_at: todayIso,
        },
      ],
      commander_ctr_filings: [
        // Unfiled CTR from 45 days ago (OUTSIDE range=today window!) -> MUST still count as overdue
        {
          id: 'ctr-old-1',
          venue_id: 201,
          player_name: 'High Roller',
          business_date: oldOverdueCtrIso.slice(0, 10),
          due_date: new Date(Date.now() - 30 * 86400 * 1000).toISOString().slice(0, 10),
          filed_at: null,
          total_cash_in: 12500,
          total_cash_out: 0,
          created_at: oldOverdueCtrIso,
        },
      ],
      commander_day_closes: [
        {
          id: 'dc-1',
          venue_id: 201,
          close_date: todayKey,
          totals: {
            adjustments: [{ id: 'adj-1', delta: -50, reason: 'Cage recount' }],
            adjustments_net_delta: -50,
          },
          created_at: todayIso,
        },
      ],
    });

    // Non-manager denied
    const floorDenied = await call(boardPacketHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR_V1),
      query: { venue_id: '201', range: 'today' },
    });
    expect(floorDenied.statusCode).toBe(403);

    // Owner JSON response
    const res = await call(boardPacketHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '201', range: 'today' },
    });
    expect(res.statusCode).toBe(200);
    const packet = res.body.data;
    const html = res.body.data.html;

    // 1. Membership revenue ($1000) included -> $100 comps / $1000 = 10% healthy (NOT 100% over_comped!)
    expect(packet.revenue.comp_to_revenue_pct).toBe(10);
    expect(packet.revenue.comp_roi_status).toBe('healthy');
    expect(computeCompToRevenueRatio({ compsIssued: 100, membershipRevenue: 1000 }).status).toBe('healthy');

    // 2. Group venues populated for multi-venue owner -> Section 6 rendered in HTML
    expect(packet.group_venues).toHaveLength(2);
    expect(html).toContain('Multi-Venue Group Comparison (2 Venues)');
    expect(html).toContain('Lone Star Card House');
    expect(html).toContain('Hill Country Club');

    // 3. Overdue CTR from 45 days ago counted despite range=today
    expect(packet.tax_compliance.ctr_open_count).toBe(1);
    expect(packet.tax_compliance.ctr_overdue_count).toBe(1);

    // 4. Post-close adjustments surfaced in revenue & HTML
    expect(packet.revenue.adjustments_net_delta).toBe(-50);
    expect(packet.revenue.adjustments_count).toBe(1);
    expect(packet.revenue.adjusted_net_revenue).toBe(850);
    expect(html).toContain('Post-Close Adjustments');
    expect(html).toContain('Adjusted Net Revenue');

    // 5. HTML format sets nosniff + writes export audit
    const htmlRes = await call(boardPacketHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '201', range: 'today', format: 'html' },
    });
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.headers['x-content-type-options']).toBe('nosniff');
    expect(harness.db.tables.commander_audit_logs.length).toBeGreaterThan(0);
  });
});

describe('R5-4.4 — Player Analytics Order-Independent Netting, Dedup, Revenue Inclusion & Honest Errors', () => {
  it('netMemberComps produces identical results regardless of reversal/award row ordering', () => {
    // Award reversals in commander_member_comp_log are stored as type='void' with negative amount (compVoids.js)
    const reversalFirst = [
      { member_id: 'm1', type: 'void', amount: -40, notes: 'Voided award' },
      { member_id: 'm1', type: 'award', amount: 100, notes: '' },
    ];
    const awardFirst = [...reversalFirst].reverse();

    expect(netMemberComps(reversalFirst).get('m1')).toBe(60);
    expect(netMemberComps(awardFirst).get('m1')).toBe(60);

    // Reversal larger than award clamps once at 0 at the end
    expect(netMemberComps([
      { member_id: 'm2', type: 'void', amount: -150, notes: 'Reversal' },
      { member_id: 'm2', type: 'award', amount: 100, notes: '' },
    ]).get('m2')).toBe(0);
  });

  it('deduplicates linked commander_members.user_id and commander_player_stats and includes membership/tournament fees in comp ratio', async () => {
    seedDb({
      commander_members: [
        {
          id: 'mem-1',
          venue_id: 201,
          user_id: PLAYER_AUTH_UID,
          first_name: 'Sam',
          last_name: 'Shark',
          total_visits: 10,
          total_hours_played: 40,
          last_visit: '2026-12-10T10:00:00Z',
          comp_lifetime_earned: 100,
        },
      ],
      commander_player_stats: [
        {
          id: 'ps-1',
          venue_id: 201,
          player_id: PLAYER_AUTH_UID,
          total_visits: 8,
          total_hours: 35,
          total_buyin: 0,
          last_visit: '2026-12-09T10:00:00Z',
          profiles: { id: PLAYER_AUTH_UID, display_name: 'Sam Shark' },
        },
      ],
      commander_member_comp_log: [
        // Reversal BEFORE award to test order independence end-to-end
        { id: 'cl-rev', venue_id: 201, member_id: 'mem-1', type: 'void', amount: -25, notes: 'Void' },
        { id: 'cl-awd', venue_id: 201, member_id: 'mem-1', type: 'award', amount: 125, notes: '' },
      ],
      commander_cash_transactions: [
        { id: 'tx-dues', venue_id: 201, player_name: 'Sam Shark', type: 'membership', amount: 600, payment_method: 'cash', voided_at: null },
      ],
      commander_tournaments: [
        { id: 'tr-1', venue_id: 201, buyin_fee: 400 },
      ],
      commander_tournament_entries: [
        { id: 'te-1', tournament_id: 'tr-1', player_id: PLAYER_AUTH_UID, player_name: 'Sam Shark', status: 'completed', total_invested: 1400 },
      ],
    });

    const dedupCheck = deduplicateLinkedPlayers(
      [{ id: 'ps-1', player_id: PLAYER_AUTH_UID, total_visits: 8, total_hours: 35, source: 'stats' }],
      [{ id: 'member:mem-1', member_id: 'mem-1', linked_user_id: PLAYER_AUTH_UID, total_visits: 10, total_hours: 40, source: 'member' }]
    );
    expect(dedupCheck.rows).toHaveLength(1);
    expect(dedupCheck.duplicateCount).toBe(1);

    const res = await call(playersAnalyticsHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '201', limit: '20' },
    });

    expect(res.statusCode).toBe(200);
    // Deduplicated to 1 player (never rendered twice!)
    expect(res.body.data.players).toHaveLength(1);
    expect(res.body.data.total).toBe(1);
    const p = res.body.data.players[0];
    expect(p.source).toBe('linked');
    // Net comps = 125 - 25 = 100; revenue = $600 membership + $400 tournament fee = $1,000 -> 10% healthy!
    expect(p.comps_issued).toBe(100);
    expect(p.comp_to_revenue_pct).toBe(10);
    expect(p.comp_roi_status).toBe('healthy');
    expect(p.comp_ratio_unavailable).toBe(false);
  });

  it('flags comp_ratio_unavailable: true when revenue enrichment fails instead of fabricating 100% Over-Comped', async () => {
    seedDb({
      commander_members: [
        {
          id: 'mem-err',
          venue_id: 201,
          user_id: null,
          first_name: 'Err',
          last_name: 'Case',
          total_visits: 5,
          total_hours_played: 15,
          last_visit: '2026-12-10T10:00:00Z',
          comp_lifetime_earned: 200,
        },
      ],
    });

    const origFrom = harness.db.client.from;
    const fromSpy = vi.spyOn(harness.db.client, 'from').mockImplementation((table) => {
      if (table === 'commander_cash_transactions') {
        const failQuery = {
          select: () => failQuery,
          eq: () => failQuery,
          is: () => failQuery,
          in: () => failQuery,
          gt: () => failQuery,
          order: () => failQuery,
          limit: () => failQuery,
          range: () => Promise.resolve({ data: null, error: { message: 'simulated db timeout' } }),
          then: (resolve) => resolve({ data: null, error: { message: 'simulated db timeout' } }),
        };
        return failQuery;
      }
      return origFrom(table);
    });

    const res = await call(playersAnalyticsHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER_V1),
      query: { venue_id: '201', limit: '20' },
    });

    fromSpy.mockRestore();

    expect(res.statusCode).toBe(200);
    expect(res.body.data.comp_ratio_unavailable).toBe(true);
    expect(res.body.data.comp_ratio_warning).toBeTruthy();
    const p = res.body.data.players[0];
    expect(p.comp_ratio_unavailable).toBe(true);
    expect(p.comp_to_revenue_pct).toBeNull();
    expect(p.comp_roi_status).toBe('unavailable');
  });
});

describe('R5-4.5 — Multi-Venue Rollup Title 31 CTR (> $10,000 Separate In/Out) & W-2G Rules', () => {
  it('evaluates cash-in and cash-out separately with strictly > $10,000 CTR threshold, excludes voids/non-cash, and aligns W-2G pending with w2gRules', () => {
    const rollup = aggregateMultiVenueRollup({
      venues: [{ id: 201, name: 'Lone Star Card House' }],
      cashTransactions: [
        // Separate buckets: $6,000 cash-in + $5,000 cash-out = neither > $10,000 -> 0 CTR!
        { venue_id: 201, player_name: 'Split Player', type: 'buy_in', amount: 6000, payment_method: 'cash', voided_at: null },
        { venue_id: 201, player_name: 'Split Player', type: 'cash_out', amount: 5000, payment_method: 'cash', voided_at: null },
        // Exactly $10,000 -> NOT strictly > $10,000 -> 0 CTR!
        { venue_id: 201, player_name: 'Exact TenK', type: 'buy_in', amount: 10000, payment_method: 'cash', voided_at: null },
        // $10,001 cash-in -> 1 CTR!
        { venue_id: 201, player_name: 'Over TenK', type: 'buy_in', amount: 10001, payment_method: 'cash', voided_at: null },
        // $15,000 voided -> excluded!
        { venue_id: 201, player_name: 'Voided Whale', type: 'buy_in', amount: 15000, payment_method: 'cash', voided_at: '2026-12-11T05:00:00Z' },
        // $15,000 card buy-in (non-cash) -> excluded!
        { venue_id: 201, player_name: 'Card Whale', type: 'buy_in', amount: 15000, payment_method: 'card', voided_at: null },
        // $20,000 chip fill (internal cage move) -> excluded!
        { venue_id: 201, player_name: 'Cage Fill', type: 'chip_fill', amount: 20000, payment_method: 'cash', voided_at: null },
      ],
      taxEvents: [
        // Already generated W-2G (even with withholding_required) -> NOT pending
        { venue_id: 201, event_type: 'tournament_win', gross_amount: 10000, buy_in: 500, net_amount: 9500, w2g_generated: true, withholding_required: true, event_date: '2026-12-10' },
        // Unreported reportable tournament win ($5,500 net > $5,000) -> PENDING (1)
        { venue_id: 201, event_type: 'tournament_win', gross_amount: 6000, buy_in: 500, net_amount: 5500, w2g_generated: false, withholding_required: false, event_date: '2026-12-10' },
        // Unreported below threshold tournament win ($4,500 net < $5,000) -> NOT pending
        { venue_id: 201, event_type: 'tournament_win', gross_amount: 5000, buy_in: 500, net_amount: 4500, w2g_generated: false, withholding_required: false, event_date: '2026-12-10' },
      ],
    });

    expect(rollup.venues).toHaveLength(1);
    expect(rollup.venues[0].ctr_flags).toBe(1);
    expect(rollup.venues[0].w2g_pending_flags).toBe(1);
    expect(rollup.totals.ctr_flags).toBe(1);
    expect(rollup.totals.w2g_pending_flags).toBe(1);
  });

  it('GET /api/analytics/multi-venue-rollup discovers venues via linked_user_id for PIN managers', async () => {
    seedDb();
    const res = await call(multiVenueRollupHandler, {
      method: 'GET',
      headers: await staffHeader(PIN_LINKED_V1),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.totals.venue_count).toBe(2);
    expect(res.body.data.venues.map((v) => v.venue_id).sort((a, b) => a - b)).toEqual([201, 202]);
  });
});
