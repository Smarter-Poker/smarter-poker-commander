/**
 * Reports & Systems Hardening Sweep Part 2 (2026-12-11)
 *
 * Regression guards proving every remaining Reports & Systems route:
 *  1. Pages past PostgREST's 1,000-row cap (createMaxRowsSupabase) instead of
 *     silently truncating at 1,000 rows:
 *       - src/lib/commander/periodMetrics.js (Reports Hub, comparisons, weekly owner email)
 *       - pages/api/reports/export.js
 *       - pages/api/exports/hendon-mob.js
 *       - pages/api/analytics/players.js (search across >1,000 members)
 *       - pages/api/analytics/room-intelligence.js
 *       - pages/api/analytics/room-economics.js
 *       - pages/api/analytics/daily.js (POST rollup)
 *       - pages/api/notifications/eod-digest.js
 *       - pages/api/responsible-gaming/check/[playerId].js
 *  2. Honors the venue's business_day_rollover_hour via fetchVenueBusinessContext:
 *       - pages/api/reports/regulatory-audit-pack.js
 *       - pages/api/reports/close-day-toke-summary.js
 *       - pages/api/reports/staff-sla.js
 *       - pages/api/reports/export.js
 *       - pages/api/analytics/room-intelligence.js
 *       - pages/api/notifications/eod-digest.js
 *  3. Fails closed (HTTP 500) on core database errors instead of emailing fake $0
 *     totals (eod-digest) or returning clear limits (responsible-gaming check).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';
import { businessDayRange } from '../../src/lib/commander/businessDate';

const state = vi.hoisted(() => ({
  sb: null,
  ctx: { timeZone: 'America/Chicago', rolloverHour: 0 },
  failTables: new Set(),
  upserts: [],
}));

function wrapSupabase(base) {
  return {
    from(table) {
      if (state.failTables.has(table)) {
        const errRes = { data: null, error: { message: `${table} failed` } };
        const errChain = {
          select: () => errChain, eq: () => errChain, neq: () => errChain, in: () => errChain,
          gt: () => errChain, gte: () => errChain, lt: () => errChain, lte: () => errChain,
          is: () => errChain, or: () => errChain, order: () => errChain, limit: () => errChain,
          range: () => errChain, maybeSingle: () => Promise.resolve(errRes),
          single: () => Promise.resolve(errRes),
          then: (res, rej) => Promise.resolve(errRes).then(res, rej),
        };
        return errChain;
      }
      const q = base.from(table);
      q.insert = (row) => Promise.resolve({ data: [row], error: null });
      q.upsert = (row) => {
        state.upserts.push({ table, row });
        const out = { data: row, error: null };
        const chain = {
          select: () => chain,
          single: () => Promise.resolve(out),
          maybeSingle: () => Promise.resolve(out),
          then: (res, rej) => Promise.resolve(out).then(res, rej),
        };
        return chain;
      };
      return q;
    },
    rpc: async (name) => {
      if (name === 'commander_verify_audit_chain') {
        return { data: [{ valid: true, checked: 1, head_seq: 1, head_hash: 'a'.repeat(64) }], error: null };
      }
      return { data: null, error: null };
    },
  };
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => wrapSupabase(state.sb) }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'test-key' }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => ({ id: 's-1', venue_id: 10, role: 'manager', display_name: 'Mgr' }),
  guardWriteStaff: async () => ({ id: 's-1', venue_id: 10, role: 'manager', display_name: 'Mgr' }),
  guardManager: async () => ({ id: 's-1', venue_id: 10, role: 'manager', display_name: 'Mgr' }),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ withRateLimit: (fn) => fn }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: async () => {}, AuditActions: { EXPORT_DOWNLOAD: 'export_download' } }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ ...state.ctx }),
  fetchVenueTimeZone: async () => state.ctx.timeZone,
}));
vi.mock('../../src/lib/commander/twilio', () => ({
  isTwilioConfigured: () => false,
  sendSMS: async () => ({ success: false }),
}));
vi.mock('../../src/lib/commander/emailSender', () => ({
  emailConfigured: () => false,
  sendCommanderEmail: async () => ({ ok: false }),
}));

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    rawBody: null,
    headers: {},
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
    send(b) { this.rawBody = b; this.headersSent = true; return this; },
  };
  return res;
}

beforeEach(() => {
  state.ctx = { timeZone: 'America/Chicago', rolloverHour: 0 };
  state.failTables = new Set();
  state.upserts = [];
});

describe('Hardening Part 2 — paged reads past PostgREST 1,000-row cap', () => {
  it('computePeriodMetrics counts all 1,250 cash txns, sessions, waitlist rows, and tournament entries', async () => {
    const start = '2026-12-01T06:00:00.000Z';
    const end = '2026-12-08T06:00:00.000Z';
    const at = '2026-12-05T18:00:00.000Z';
    const cash = Array.from({ length: 1250 }, (_, i) => ({
      id: i + 1, venue_id: 10, type: 'time_purchase', amount: 10, payment_method: 'cash', voided_at: null, created_at: at,
    }));
    const entries = Array.from({ length: 1250 }, (_, i) => ({
      id: `e-${String(i + 1).padStart(5, '0')}`, tournament_id: 't-1', player_id: `p-${i + 1}`,
      player_name: `Player ${i + 1}`, status: 'active', rebuy_count: 0, addon_taken: false,
    }));
    const waitlist = Array.from({ length: 1250 }, (_, i) => ({
      id: i + 1, venue_id: 10, player_id: null, player_name: `Cash ${i + 1}`, seated_at: at,
    }));
    const sb = createMaxRowsSupabase({
      commander_tournaments: [{ id: 't-1', venue_id: 10, status: 'completed', buyin_amount: 100, buyin_fee: 10, scheduled_start: at }],
      commander_tournament_entries: entries,
      commander_table_sessions: [],
      commander_cash_transactions: cash,
      commander_games: [],
      commander_tables: [],
      commander_waitlist: waitlist,
    });
    const { computePeriodMetrics } = await import('../../src/lib/commander/periodMetrics.js');
    const m = await computePeriodMetrics(sb, 10, start, end);
    expect(m.cash_players).toBe(1250);
    expect(m.tournament_entries).toBe(1250);
    expect(m.revenue_breakdown.time_revenue).toBe(12500);
    expect(m.revenue_breakdown.tournament_fees).toBe(12500);
    expect(m.revenue).toBe(25000);
  });

  it('GET /api/reports/export pages past 1,000 rows and honors rolloverHour', async () => {
    state.ctx = { timeZone: 'America/Chicago', rolloverHour: 4 };
    // 2026-12-11 01:30 CST = 2026-12-11T07:30:00Z -> belongs to business day 2026-12-10 under 4 AM rollover
    const lateNight = '2026-12-11T07:30:00.000Z';
    const cash = Array.from({ length: 1200 }, (_, i) => ({
      id: i + 1, venue_id: 10, type: 'time_purchase', amount: 5, payment_method: 'cash', voided_at: null, created_at: lateNight,
    }));
    const comps = Array.from({ length: 1100 }, (_, i) => ({
      id: i + 1, venue_id: 10, type: 'award', amount: 2, created_at: lateNight,
    }));
    state.sb = createMaxRowsSupabase({
      poker_venues: [{ id: 10, name: 'Club Rollover', timezone: 'America/Chicago', state: 'TX' }],
      commander_games: [],
      commander_table_sessions: [],
      commander_member_comp_log: comps,
      commander_cash_transactions: cash,
    });
    const { default: handler } = await import('../../pages/api/reports/export.js');
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', date: '2026-12-10', format: 'json' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary.timeRevenue).toBe('6000.00');
    expect(res.body.data.summary.totalComps).toBe('2200.00');
  });

  it('GET /api/exports/hendon-mob outputs all 1,150 tournament entries past the 1,000-row cap', async () => {
    const entries = Array.from({ length: 1150 }, (_, i) => ({
      id: i + 1, tournament_id: 't-big', finish_position: i + 1, player_name: `Runner ${i + 1}`,
      payout_amount: i === 0 ? 5000 : 0, rebuy_count: 0, addon_taken: false, profiles: null,
    }));
    state.sb = createMaxRowsSupabase({
      commander_tournaments: [{
        id: 't-big', venue_id: 10, name: 'Big Field', buyin_amount: 100, buyin_fee: 20,
        actual_prizepool: 115000, scheduled_start: '2026-12-10T18:00:00Z',
        poker_venues: { id: 10, name: 'Club JAQK', city: 'Austin', state: 'TX', country: 'USA', timezone: 'America/Chicago' },
      }],
      commander_tournament_entries: entries,
    });
    const { default: handler } = await import('../../pages/api/exports/hendon-mob.js');
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: { tournament_id: 't-big', format: 'json' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.results.length).toBe(1150);
  });

  it('GET /api/analytics/players search finds member #1,150 past the 1,000-row cap', async () => {
    const members = Array.from({ length: 1200 }, (_, i) => ({
      id: i + 1, venue_id: 10, first_name: i === 1149 ? 'Needle' : 'Regular', last_name: `Player${i + 1}`,
      total_visits: 5, total_hours_played: 10, last_visit: '2026-12-10T18:00:00Z',
    }));
    state.sb = createMaxRowsSupabase({
      commander_player_stats: [],
      commander_members: members,
    });
    const { default: handler } = await import('../../pages/api/analytics/players.js');
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', search: 'needle' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.players[0].display_name).toBe('Needle Player1150');
  });

  it('GET /api/analytics/room-intelligence pages past 1,000 waitlist rows and honors rolloverHour', async () => {
    state.ctx = { timeZone: 'America/Chicago', rolloverHour: 4 };
    const nowIso = new Date().toISOString();
    const waitlist = Array.from({ length: 1200 }, (_, i) => ({
      id: i + 1, venue_id: 10, status: 'seated', signup_method: 'desk', created_at: nowIso, seated_at: nowIso, checked_in_at: nowIso,
    }));
    state.sb = createMaxRowsSupabase({
      commander_waitlist: waitlist,
      commander_waitlist_history: [],
      commander_tables: [{ id: 1, venue_id: 10, table_number: 1, max_seats: 9, status: 'in_use' }],
      commander_games: [],
      commander_table_seats: [],
    });
    const { default: handler } = await import('../../pages/api/analytics/room-intelligence.js');
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', days: '7' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.waitlist.seated_count).toBe(1200);
  });

  it('GET /api/analytics/room-economics pages past 1,000 cash transactions and members', async () => {
    const nowIso = new Date().toISOString();
    const cash = Array.from({ length: 1150 }, (_, i) => ({
      id: i + 1, venue_id: 10, type: 'buy_in', amount: 100, voided_at: null, created_at: nowIso,
    }));
    const oldVisit = new Date(Date.now() - 45 * 86400000).toISOString();
    const members = Array.from({ length: 1150 }, (_, i) => ({
      id: i + 1, venue_id: 10, first_name: 'Vip', last_name: `M${i + 1}`,
      membership_status: 'active', membership_active: true, membership_tier: 'vip',
      total_hours_played: 50, total_visits: 10, last_visit: oldVisit, notes: '',
    }));
    state.sb = createMaxRowsSupabase({
      commander_games: [{ id: 1, venue_id: 10, table_id: 1, game_type: 'nlh', stakes: '1/3', status: 'running', current_players: 8, max_players: 9, started_at: nowIso, settings: {} }],
      commander_cash_transactions: cash,
      commander_dealers: [{ id: 1, venue_id: 10, name: 'Dealer 1', current_status: 'dealing', is_active: true }],
      commander_members: members,
    });
    const { default: handler } = await import('../../pages/api/analytics/room-economics.js');
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.economics.cashier_buyin_volume_usd).toBe(115000);
    expect(res.body.data.win_back_preview.total_eligible).toBe(1150);
  });

  it('POST /api/analytics/daily pages past 1,000 cash and waitlist rows in the rollup', async () => {
    const range = businessDayRange('2026-12-10', 'America/Chicago', 0);
    const at = new Date(Date.parse(range.start) + 3600000).toISOString();
    const cash = Array.from({ length: 1200 }, (_, i) => ({
      id: i + 1, venue_id: 10, type: 'time_purchase', amount: 10, voided_at: null, notes: '', created_at: at,
    }));
    const waitlist = Array.from({ length: 1100 }, (_, i) => ({
      id: i + 1, venue_id: 10, status: 'seated', created_at: at,
    }));
    state.sb = createMaxRowsSupabase({
      commander_player_sessions: [],
      commander_table_sessions: [],
      commander_cash_transactions: cash,
      commander_tournaments: [],
      commander_promotion_awards: [],
      commander_waitlist: waitlist,
      commander_incidents: [],
      commander_games: [],
      commander_tables: [],
    });
    const { default: handler } = await import('../../pages/api/analytics/daily.js');
    const res = mockRes();
    await handler({ method: 'POST', headers: {}, body: { venue_id: 10, date: '2026-12-10' } }, res);
    expect(res.statusCode).toBe(200);
    expect(state.upserts.length).toBe(1);
    expect(state.upserts[0].row.time_revenue).toBe(12000);
    expect(state.upserts[0].row.waitlist_entries).toBe(1100);
  });

  it('POST /api/notifications/eod-digest pages past 1,000 rows, honors rolloverHour, and fails closed on DB error', async () => {
    state.ctx = { timeZone: 'America/Chicago', rolloverHour: 4 };
    const lateNight = '2026-12-11T07:30:00.000Z'; // 1:30 AM CST -> business day 2026-12-10
    const cash = Array.from({ length: 1200 }, (_, i) => ({
      id: i + 1, venue_id: 10, type: 'time_purchase', amount: 10, payment_method: 'cash', voided_at: null, created_at: lateNight,
    }));
    state.sb = createMaxRowsSupabase({
      poker_venues: [{ id: 10, name: 'Club JAQK' }],
      commander_venue_settings: [{ venue_id: 10, desk_customization: {} }],
      commander_cash_transactions: cash,
      commander_tables: [],
      commander_member_comp_log: [],
      commander_tournaments: [],
    });
    const { default: handler } = await import('../../pages/api/notifications/eod-digest.js');
    const okRes = mockRes();
    await handler({ method: 'POST', headers: {}, body: { venue_id: 10, date: '2026-12-10' } }, okRes);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.data.digest_text).toContain('Time Revenue: $12,000.00');

    // Fail closed when cash read fails — never email $0.00
    state.failTables.add('commander_cash_transactions');
    const errRes = mockRes();
    await handler({ method: 'POST', headers: {}, body: { venue_id: 10, date: '2026-12-10' } }, errRes);
    expect(errRes.statusCode).toBe(500);
  });

  it('GET /api/responsible-gaming/check/[playerId] pages past 1,000 member-card cash buy-ins and fails closed on error', async () => {
    const nowIso = new Date().toISOString();
    const cash = Array.from({ length: 1100 }, (_, i) => ({
      id: i + 1, venue_id: 10, player_name: 'Card Regular', type: 'buy_in', amount: 1, notes: '', voided_at: null, created_at: nowIso,
    }));
    state.sb = createMaxRowsSupabase({
      commander_members: [{ id: 'mem-1', venue_id: 10, first_name: 'Card', last_name: 'Regular', membership_status: 'active' }],
      commander_self_exclusions: [],
      commander_spending_limits: [{ id: 'lim-1', player_id: 'mem-1', enabled: true, monthly_limit: 1050 }],
      commander_player_sessions: [],
      commander_cash_transactions: cash,
      commander_table_sessions: [],
    });
    const { default: handler } = await import('../../pages/api/responsible-gaming/check/[playerId].js');
    const okRes = mockRes();
    await handler({ method: 'GET', headers: {}, query: { playerId: 'mem-1', venue_id: '10' } }, okRes);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.data.limit_reached).toBe(true);
    expect(okRes.body.data.limit_type).toBe('monthly');
    expect(okRes.body.data.spending.monthly_total).toBe(1100);

    state.failTables.add('commander_cash_transactions');
    const errRes = mockRes();
    await handler({ method: 'GET', headers: {}, query: { playerId: 'mem-1', venue_id: '10' } }, errRes);
    expect(errRes.statusCode).toBe(500);
  });
});

describe('Hardening Part 2 — venue rolloverHour consistency', () => {
  it('GET /api/reports/regulatory-audit-pack honors rolloverHour for late-night events', async () => {
    state.ctx = { timeZone: 'America/Chicago', rolloverHour: 4 };
    // 2026-12-11 01:30 CST = 07:30Z -> business day 2026-12-10
    const lateNight = '2026-12-11T07:30:00.000Z';
    state.sb = createMaxRowsSupabase({
      poker_venues: [{ id: 10, name: 'Club Rollover', timezone: 'America/Chicago' }],
      commander_audit_logs: [{
        id: '00000000-0000-4000-8000-000000000001', venue_id: 10, chain_seq: 1,
        prev_hash: null, entry_hash: 'a'.repeat(64), action: 'cash_out', action_category: 'cashier',
        actor_name: 'Dana', actor_type: 'staff', status: 'success', changes: {}, metadata: {}, created_at: lateNight,
      }],
      commander_tax_events: [],
      commander_cash_transactions: [],
    });
    const { default: handler } = await import('../../pages/api/reports/regulatory-audit-pack.js');
    const res = mockRes();
    await handler({
      method: 'GET', headers: {},
      query: { venue_id: '10', startDate: '2026-12-10', endDate: '2026-12-10', format: 'json' },
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.audit_chain.length).toBe(1);
  });

  it('GET /api/reports/close-day-toke-summary uses rolloverHour when no date param is passed', async () => {
    vi.useFakeTimers();
    try {
      // 2026-12-11 01:30 CST = 07:30Z -> business day 2026-12-10 under 4 AM rollover
      vi.setSystemTime(new Date('2026-12-11T07:30:00.000Z'));
      state.ctx = { timeZone: 'America/Chicago', rolloverHour: 4 };
      state.sb = createMaxRowsSupabase({
        commander_dealer_rotations: [{
          id: 1, venue_id: 10, dealer_id: 'd-1', dealer_name: 'Alex', table_number: 1,
          duration_minutes: 30, hands_dealt: 15, tips_reported: 45, rotation_date: '2026-12-10',
          started_at: '2026-12-11T07:00:00.000Z',
        }],
      });
      const { default: handler } = await import('../../pages/api/reports/close-day-toke-summary.js');
      const res = mockRes();
      await handler({ method: 'GET', headers: {}, query: { venue_id: '10' } }, res);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.date).toBe('2026-12-10');
      expect(res.body.data.total_tokes).toBe(45);
    } finally {
      vi.useRealTimers();
    }
  });

  it('GET /api/reports/staff-sla aligns window start to venue business day with rolloverHour', async () => {
    vi.useFakeTimers();
    try {
      // 2026-12-11 03:00 CST = 09:00Z -> still business day 2026-12-10 (started 2026-12-10T10:00:00Z)
      vi.setSystemTime(new Date('2026-12-11T09:00:00.000Z'));
      state.ctx = { timeZone: 'America/Chicago', rolloverHour: 4 };
      state.sb = createMaxRowsSupabase({
        commander_staff: [{ id: 'st-1', venue_id: 10, display_name: 'Sam', role: 'cashier', is_active: true }],
        // 2026-12-10 04:30 CST = 10:30Z -> inside 1-day business window for 2026-12-10
        commander_cash_transactions: [{
          id: 1, venue_id: 10, type: 'buy_in', processed_by: 'st-1', voided_by: null, voided_at: null,
          created_at: '2026-12-10T10:30:00.000Z',
        }],
      });
      const { default: handler } = await import('../../pages/api/reports/staff-sla.js');
      const res = mockRes();
      await handler({ method: 'GET', headers: {}, query: { venue_id: '10', days: '1' } }, res);
      expect(res.statusCode).toBe(200);
      const card = res.body.data.scorecards.find((c) => c.staff_id === 'st-1');
      expect(card.cashier_txns_count).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
