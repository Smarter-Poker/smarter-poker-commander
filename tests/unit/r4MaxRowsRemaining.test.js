/**
 * r4 sweep (2026-12-12): verifies that the high-volume non-Reports routes and
 * libraries cleared from scripts/ci/max-rows-single-read-ratchet.json read past
 * PostgREST's 1,000-row single-request ceiling (`createMaxRowsSupabase`) without
 * silent truncation:
 *   1. pages/api/promotions/ledger.js
 *   2. pages/api/admin/group-dashboard.js
 *   3. pages/api/admin/venues.js
 *   4. pages/api/dealers/toke-pool.js
 *   5. src/lib/commander/leagueStandings.js
 *   6. src/lib/commander/roomSnapshot.js
 *   7. pages/api/tournaments/series-poy.js
 *   8. src/lib/commander/tournamentRefunds.js
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';

const VENUE_ID = 77;
const state = vi.hoisted(() => ({ sb: null }));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (...args) => state.sb.from(...args),
    rpc: (...args) => state.sb.rpc?.(...args),
  }),
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'r4-test-key' }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => ({ id: 'staff-1', venue_id: VENUE_ID, role: 'manager', display_name: 'Pat Manager' }),
  guardWriteStaff: async () => ({ id: 'staff-1', venue_id: VENUE_ID, role: 'manager', display_name: 'Pat Manager' }),
  guardManager: async () => ({ id: 'staff-1', venue_id: VENUE_ID, role: 'manager', display_name: 'Pat Manager' }),
}));
vi.mock('../../src/lib/commander/adminAuth', () => ({
  resolveAdminScope: async () => ({
    ok: true,
    isSuperAdmin: false,
    allowedVenueIds: [VENUE_ID],
    roleByVenue: { [String(VENUE_ID)]: 'owner' },
    staff: { id: 'staff-1', venue_id: VENUE_ID, role: 'owner' },
  }),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => 'audit-1'), AuditActions: {} }));

const { clearVenueTimeZoneCache } = await import('../../src/lib/commander/venueTimeZone.js');
const { default: promoLedgerHandler } = await import('../../pages/api/promotions/ledger.js');
const { default: groupDashboardHandler } = await import('../../pages/api/admin/group-dashboard.js');
const { default: adminVenuesHandler } = await import('../../pages/api/admin/venues.js');
const { default: tokePoolHandler } = await import('../../pages/api/dealers/toke-pool.js');
const { default: seriesPoyHandler } = await import('../../pages/api/tournaments/series-poy.js');
const { applyTournamentToLeagues, syncLeagueWithFinishedEvents } = await import('../../src/lib/commander/leagueStandings.js');
const { captureRoomSnapshot } = await import('../../src/lib/commander/roomSnapshot.js');
const { findTournamentRefundRows, refundTournamentMoney } = await import('../../src/lib/commander/tournamentRefunds.js');

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    headersSent: false,
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
    send(b) { this.body = b; this.headersSent = true; return this; },
  };
}

function baseVenueTables(rolloverHour = 4) {
  return {
    poker_venues: [{ id: VENUE_ID, name: 'High Volume Room', city: 'Austin', state: 'TX', timezone: 'America/Chicago', commander_enabled: true, commander_tier: 'pro' }],
    commander_venue_settings: [{
      venue_id: VENUE_ID,
      club_logo_url: null,
      desk_customization: { tc_config: { business_day_rollover_hour: rolloverHour } },
    }],
  };
}

describe('r4 max-rows sweep: remaining high-volume routes read >1,000 rows without truncation', () => {
  beforeEach(() => {
    clearVenueTimeZoneCache();
  });

  it('promotions/ledger totals >1,000 awards, payouts, high hands, and progressive drops (including 01:30 AM CST rollover)', async () => {
    const awards = [];
    for (let i = 1; i <= 1250; i += 1) {
      awards.push({
        id: i,
        venue_id: VENUE_ID,
        promotion_id: 'promo-1',
        player_name: `Player ${i}`,
        award_type: 'high_hand',
        prize_value: 10,
        status: 'paid',
        paid_at: i === 1250 ? '2026-12-12T07:30:00.000Z' : '2026-12-11T20:00:00.000Z',
        created_at: i === 1250 ? '2026-12-12T07:30:00.000Z' : '2026-12-11T20:00:00.000Z',
      });
    }
    const payouts = [];
    for (let i = 1; i <= 1150; i += 1) {
      payouts.push({
        id: i,
        venue_id: VENUE_ID,
        amount: 20,
        player_name: `Winner ${i}`,
        idempotency_key: `promo-payout:hh:${i}`,
        notes: `[PROMO PAYOUT] High Hand #${i}`,
        created_at: '2026-12-11T21:00:00.000Z',
        voided_at: null,
      });
    }
    const hands = [];
    for (let i = 1; i <= 1100; i += 1) {
      hands.push({
        id: i,
        venue_id: VENUE_ID,
        player_name: `Hand ${i}`,
        prize_amount: 5,
        status: 'paid',
        updated_at: '2026-12-11T22:00:00.000Z',
        created_at: '2026-12-11T22:00:00.000Z',
      });
    }
    const progressive = [];
    for (let i = 1; i <= 1050; i += 1) {
      progressive.push({
        id: i,
        venue_id: VENUE_ID,
        pool_key: 'progressive:jp-1',
        entry_type: 'drop',
        amount_cents: 100,
        balance_after_cents: i * 100,
        created_at: '2026-12-11T20:30:00.000Z',
      });
    }

    state.sb = createMaxRowsSupabase({
      ...baseVenueTables(4),
      commander_promotion_awards: awards,
      commander_cash_transactions: payouts,
      commander_high_hands: hands,
      commander_progressive_jackpots: [{ id: 'jp-1', venue_id: VENUE_ID, name: 'BBJ', current_amount: 1050, status: 'active' }],
      commander_promotions: [{ id: 'promo-1', venue_id: VENUE_ID, name: 'Hourly High Hand' }],
      commander_jackpot_ledger: progressive,
      commander_staff: [],
    });

    const res = makeRes();
    await promoLedgerHandler({
      method: 'GET',
      headers: {},
      query: { venue_id: String(VENUE_ID), from: '2026-12-11', to: '2026-12-11' },
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.capped).toBe(false);
    expect(res.body.data.report.awards_paid_count).toBe(1250);
    expect(res.body.data.report.awards_paid_amount).toBe(12500);
    expect(res.body.data.report.cage_paid_out).toBe(23000);
    expect(res.body.data.report.jackpot_drops_progressive).toBe(1050);
    expect(res.body.data.rows.filter((r) => r.event === 'High Hand Paid')).toHaveLength(1100);
  });

  it('admin/group-dashboard counts >1,000 waitlist rows and >1,000 cage drop transactions', async () => {
    const nowIso = new Date().toISOString();
    const waitlist = [];
    for (let i = 1; i <= 1250; i += 1) {
      waitlist.push({ id: i, venue_id: VENUE_ID, status: 'waiting' });
    }
    const cash = [];
    for (let i = 1; i <= 1200; i += 1) {
      cash.push({ id: i, venue_id: VENUE_ID, type: 'buy_in', amount: 100, voided_at: null, created_at: nowIso });
    }
    state.sb = createMaxRowsSupabase({
      ...baseVenueTables(0),
      commander_games: [{ id: 1, venue_id: VENUE_ID, status: 'running', current_players: 9, table_id: 1 }],
      commander_waitlist: waitlist,
      commander_tournaments: [],
      commander_cash_transactions: cash,
    });

    const res = makeRes();
    await groupDashboardHandler({ method: 'GET', headers: {}, query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.totals.total_waitlist).toBe(1250);
    expect(res.body.data.totals.total_daily_drop).toBe(120000);
  });

  it('admin/venues aggregates >1,000 sessions and >1,000 cash buy-ins across the 7-day window', async () => {
    const nowIso = new Date().toISOString();
    const sessions = [];
    const cash = [];
    for (let i = 1; i <= 1250; i += 1) {
      sessions.push({
        id: i,
        venue_id: VENUE_ID,
        member_id: `m-${i}`,
        duration_minutes: 60,
        total_charge: 10,
        started_at: nowIso,
        ended_at: nowIso,
      });
      cash.push({ id: i, venue_id: VENUE_ID, type: 'buy_in', amount: 50, voided_at: null, created_at: nowIso });
    }
    state.sb = createMaxRowsSupabase({
      ...baseVenueTables(0),
      commander_games: [],
      commander_waitlist: [],
      commander_table_sessions: sessions,
      commander_cash_transactions: cash,
    });

    const res = makeRes();
    await adminVenuesHandler({ method: 'GET', headers: {}, query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary.week.sessions).toBe(1250);
    expect(res.body.data.summary.week.buyin).toBe(62500);
  });

  it('dealers/toke-pool reads >1,000 dealer rotations and >1,000 time-clock rows with rolloverHour=4', async () => {
    const rotations = [];
    for (let i = 1; i <= 1250; i += 1) {
      rotations.push({
        id: i,
        venue_id: VENUE_ID,
        dealer_id: 'd-1',
        dealer_name: 'Dealer One',
        table_id: 't-1',
        table_number: 1,
        // Last 50 rotations happen at 01:30 AM Saturday CST (still Friday 2026-12-11 with rolloverHour=4)
        started_at: i > 1200 ? '2026-12-12T07:30:00.000Z' : '2026-12-11T20:00:00.000Z',
        ended_at: i > 1200 ? '2026-12-12T08:00:00.000Z' : '2026-12-11T20:30:00.000Z',
      });
    }
    const timeClock = [];
    for (let i = 1; i <= 1150; i += 1) {
      timeClock.push({
        id: i,
        venue_id: VENUE_ID,
        staff_id: 'd-1',
        clock_in: '2026-12-11T19:00:00.000Z',
        clock_out: '2026-12-11T19:30:00.000Z',
        hours_worked: 0.5,
      });
    }
    state.sb = createMaxRowsSupabase({
      ...baseVenueTables(4),
      commander_dealers: [{ id: 'd-1', venue_id: VENUE_ID, name: 'Dealer One', is_active: true, current_status: 'available' }],
      commander_tables: [{ id: 't-1', venue_id: VENUE_ID, table_number: 1, game_type: 'nlhe', stakes: '1/3', status: 'in_use' }],
      commander_dealer_rotations: rotations,
      commander_staff: [],
      commander_time_clock: timeClock,
      commander_audit_logs: [],
    });

    const res = makeRes();
    await tokePoolHandler({
      method: 'GET',
      headers: {},
      query: { venue_id: String(VENUE_ID), business_date: '2026-12-11' },
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary.total_downs).toBe(1250);
    expect(res.body.data.summary.total_hours).toBe(575);
  });

  it('leagueStandings applies and rebuilds standings across >1,000 tournament entries without truncation', async () => {
    const entries = [];
    for (let i = 1; i <= 1250; i += 1) {
      entries.push({
        id: i,
        tournament_id: 't-big',
        player_id: `u-${i}`,
        player_name: `Grinder ${i}`,
        status: 'eliminated',
        finish_position: i,
        payout_amount: i === 1 ? 5000 : 0,
        bounties_collected: 0,
      });
    }
    const sb = createMaxRowsSupabase({
      ...baseVenueTables(4),
      commander_tournaments: [{
        id: 't-big',
        venue_id: VENUE_ID,
        status: 'completed',
        // Sat 01:30 AM CST -> Friday 2026-12-11 inside season 2026-12-01..2026-12-11!
        scheduled_start: '2026-12-12T07:30:00.000Z',
        ended_at: '2026-12-12T08:00:00.000Z',
      }],
      commander_leagues: [{
        id: 'lg-1',
        venue_id: VENUE_ID,
        venues: [],
        status: 'active',
        scoring_system: 'points',
        season_start: '2026-12-01',
        season_end: '2026-12-11',
      }],
      commander_tournament_entries: entries,
      commander_league_event_results: [],
      commander_league_standings: [],
    });

    const applied = await applyTournamentToLeagues(sb, 't-big');
    expect(applied.leagues).toEqual(['lg-1']);
    expect(applied.players).toBe(1250);
    expect(sb.tables.commander_league_event_results).toHaveLength(1250);
    expect(sb.tables.commander_league_standings).toHaveLength(1250);

    // Syncing again reads all 1,250 event result rows and skips re-applying t-big
    const synced = await syncLeagueWithFinishedEvents(sb, sb.tables.commander_leagues[0]);
    expect(synced.events).toBe(0);
  });

  it('roomSnapshot captures >1,000 table_seats (composite key, no id), >1,000 waitlist rows, and >1,000 game seats', async () => {
    const tableSeats = [];
    for (let t = 1; t <= 140; t += 1) {
      for (let s = 1; s <= 9; s += 1) {
        // 140 * 9 = 1,260 rows, deliberately with NO `id` column (mirrors live schema!)
        tableSeats.push({
          venue_id: VENUE_ID,
          table_number: t,
          seat_number: s,
          status: 'occupied',
          player_name: `Seat T${t}S${s}`,
          member_id: null,
          seated_at: '2026-12-11T20:00:00.000Z',
        });
      }
    }
    const waitlist = [];
    for (let i = 1; i <= 1150; i += 1) {
      waitlist.push({ id: i, venue_id: VENUE_ID, status: 'waiting' });
    }
    const seats = [];
    for (let i = 1; i <= 1200; i += 1) {
      seats.push({ id: i, game_id: 'g-1', seat_number: (i % 9) + 1, status: 'occupied', player_name: `P-${i}` });
    }
    const sb = createMaxRowsSupabase({
      commander_games: [{ id: 'g-1', venue_id: VENUE_ID, table_id: 'tbl-1', status: 'running' }],
      commander_tables: [{ id: 'tbl-1', venue_id: VENUE_ID, table_number: 1, status: 'in_use' }],
      commander_table_seats: tableSeats,
      commander_waitlist: waitlist,
      commander_seats: seats,
    });

    const snap = await captureRoomSnapshot(sb, VENUE_ID, '2026-12-11T23:00:00.000Z');
    expect(snap).not.toBeNull();
    expect(snap.table_seats).toHaveLength(1260);
    expect(snap.waitlist).toHaveLength(1150);
    expect(snap.seats).toHaveLength(1200);
  });

  it('tournaments/series-poy aggregates >1,000 tournament entries without truncation', async () => {
    const entries = [];
    for (let i = 1; i <= 1250; i += 1) {
      entries.push({
        id: i,
        tournament_id: 't-poy-1',
        player_id: `p-${i}`,
        player_name: `Player ${i}`,
        status: 'eliminated',
        finish_position: i,
        payout_position: i <= 10 ? i : null,
        payout_amount: i === 1 ? 10000 : (i <= 10 ? 1000 : 0),
      });
    }
    state.sb = createMaxRowsSupabase({
      ...baseVenueTables(0),
      commander_tournaments: [{
        id: 't-poy-1',
        venue_id: VENUE_ID,
        name: 'Annual Championship',
        buyin_amount: 200,
        buyin_fee: 40,
        current_entries: 0, // intentionally 0 so route derives real count from entries!
        scheduled_start: '2026-06-15T18:00:00.000Z',
        status: 'completed',
      }],
      commander_tournament_entries: entries,
      profiles: [],
    });

    const res = makeRes();
    await seriesPoyHandler({
      method: 'GET',
      headers: {},
      query: { venue_id: String(VENUE_ID), year: '2026', formula: 'wsop_weighted' },
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.total_events).toBe(1);
    expect(res.body.data.total_players).toBe(1250);
  });

  it('tournamentRefunds finds and voids ALL >1,000 buy-in rows for a cancelled tournament', async () => {
    const txns = [];
    for (let i = 1; i <= 1250; i += 1) {
      txns.push({
        id: i,
        venue_id: VENUE_ID,
        tournament_id: 't-cancel',
        type: 'buy_in',
        amount: 100,
        player_name: `Player ${i}`,
        created_at: '2026-12-11T19:00:00.000Z',
        voided_at: null,
      });
    }
    const sb = createMaxRowsSupabase({ commander_cash_transactions: txns });

    const found = await findTournamentRefundRows(sb, { tournamentId: 't-cancel', venueId: VENUE_ID });
    expect(found).toHaveLength(1250);

    const refunded = await refundTournamentMoney(sb, {
      tournamentId: 't-cancel',
      venueId: VENUE_ID,
      staffId: 'staff-1',
      reason: 'Weather cancellation',
    });
    expect(refunded.voided_count).toBe(1250);
    expect(refunded.refunded_amount).toBe(125000);
    expect(sb.tables.commander_cash_transactions.every((r) => Boolean(r.voided_at))).toBe(true);
  });
});
