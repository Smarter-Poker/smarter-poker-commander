/**
 * The cashier probe end to end through the REAL route handlers (2026-12-18):
 * members/scan, tournaments/[id]/register, cashier POST and PATCH and
 * tournaments/[id]/entries DELETE, tournaments/[id]/payout PUT, the entry pay
 * and void, cashier/drawers GET and cashier/fills, each reached by the probe route's own
 * callRoute with the staff session it signs. Only the database (in-memory),
 * the audit writer and side channels are stand-ins. This proves the wiring the
 * fakes in cashierProbe.test.js assume: the session verifies, the response
 * shapes match, the buy-in row is keyed and tagged, and the undo lands.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';

const state = { db: null };
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.db.client }));
vi.mock('@supabase/supabase-js', async (orig) => ({ ...await orig(), createClient: () => state.db.client }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: async () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));
vi.mock('../../src/lib/commander/tableTabletAuth', async (orig) => ({ ...await orig(), broadcastTableSync: () => {} }));

const VENUE = 9001;
const MEMBER = '11111111-1111-4111-8111-111111111111';
const TOURNEY = '22222222-2222-4222-8222-222222222222';
// Working a drawer needs the database's own triggers (tests/postgres); here the day's is already checked.
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
const STAFF = '33333333-3333-4333-8333-333333333333';

// The in-memory database does not resolve PostgREST embeds; the entries
// DELETE reads `commander_tournaments(venue_id, status)` through one. The
// embed is attached to the entry rows (from the real tournament row) right
// before that handler runs, so the handler itself is unchanged.
function withEmbeddedTournament(invoke) {
  return {
    ...invoke,
    cancel: (session, body) => {
      const t = state.db.tables.commander_tournaments.find((r) => r.id === body.tournament_id);
      for (const e of state.db.tables.commander_tournament_entries) {
        if (e.tournament_id === t.id) e.commander_tournaments = { venue_id: t.venue_id, status: t.status };
      }
      return invoke.cancel(session, body);
    },
  };
}

beforeEach(() => {
  vi.resetModules();
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'integration-session-secret';
  state.db = createMemoryDb({
    poker_venues: [{ id: VENUE, is_sandbox: true, name: 'Cage Sandbox' }],
    commander_tournaments: [{
      id: TOURNEY, venue_id: VENUE, name: 'Probe Event', status: 'registration', buyin_amount: 5, buyin_fee: 1,
      starting_chips: 1000, max_entries: 100, settings: {},
    }],
    commander_members: [{ id: MEMBER, venue_id: VENUE, user_id: null, first_name: 'Cage', last_name: 'Probe', membership_status: 'active', notes: '' }],
    commander_staff: [{ id: STAFF, venue_id: VENUE, role: 'manager', is_active: true, display_name: 'Probe Manager', permissions: {} }],
    commander_tournament_entries: [],
    commander_cash_transactions: [],
    commander_tables: [],
    commander_self_exclusions: [],
    commander_cashier_drawer_moves: [],
    commander_cashier_drawers: [{
      id: '77777777-7777-4777-8777-777777777777', venue_id: VENUE, staff_id: STAFF, staff_name: 'Probe', business_date: TODAY, status: 'closed',
      opening_cash: 100, expected_cash: 130, counted_cash: 130, variance: 0, variance_note: 'Cashier Probe Passed', idempotency_key: `drawer:${VENUE}:cashier-probe:1:drawer:open`,
    }],
    commander_venue_settings: [{ venue_id: VENUE, desk_customization: {} }],
  });
  state.db.uniqueKeys = { commander_cash_transactions: ['idempotency_key'] };
  state.db.rpcHandlers.commander_floor_sandbox_audit = ({ p_venue }) => {
    const v = state.db.tables.poker_venues.find((r) => String(r.id) === String(p_venue));
    return { data: { venue_id: p_venue, venue_found: Boolean(v), venue_is_sandbox: Boolean(v?.is_sandbox) }, error: null };
  };
});

describe('cashier probe through the real handlers', () => {
  it('registers, finds the tagged buy-in, voids it, cancels the entry: every step passes', async () => {
    const { runCashierProbe } = await import('../../src/lib/probe/cashierProbe.mjs');
    const route = await import('../../pages/api/internal/cashier-probe.js');
    const { memberTagFor } = await import('../../pages/api/cashier/title31');
    const { classifyCashTxType, summarizeCashierDay } = await import('../../pages/api/cashier');
    const { signStaffSession } = await import('../../src/lib/commander/auth');
    const report = await runCashierProbe({
      db: state.db.client,
      rawConfig: { venueId: String(VENUE), memberId: MEMBER, tournamentId: TOURNEY, staffId: STAFF },
      memberTagFor,
      classify: classifyCashTxType,
      summarize: summarizeCashierDay,
      runId: 'integration-1',
      invoke: withEmbeddedTournament(route.buildInvokers('integration-1')),
      prepareStaff: async (row) => signStaffSession({ id: row.id, role: row.role, venue_id: row.venue_id, user_id: null, venue_name: 'Cage Sandbox' }),
    });
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
    // The cage operations this room has the rows for ran through the real
    // cashier handler too; the settlement functions are proved on PostgreSQL.
    expect(report.steps.map((s) => s.name)).toEqual(expect.arrayContaining(['cash_buy_in_retry', 'cash_buy_in_lookup', 'cash_out_undo_confirm', 'chip_fill_undo_confirm', 'payout_pay_again', 'payout_undo_confirm', 'fill_ticket_undo_confirm']));
    expect(report.skipped.map((s) => s.name)).toEqual(['cashier_drawer', 'table_credit', 'add_time', 'membership']);
    const payouts = state.db.tables.commander_cash_transactions.filter((r) => String(r.idempotency_key).startsWith('tournament-payout:'));
    expect(payouts).toEqual([expect.objectContaining({ type: 'cash_out', amount: 5, payment_method: 'cash', processed_by: STAFF, void_reason: 'Cashier Probe Undo' })]);
    expect(state.db.tables.commander_tournament_entries[0]).toMatchObject({ payout_amount: 0, payout_position: null, payout_status: 'voided', paid_at: null });
    expect(state.db.tables.commander_tournaments[0].final_payouts).toEqual([]);
    expect(state.db.tables.commander_venue_settings[0].desk_customization.tc_config.chip_fills ?? []).toEqual([]);
    expect(state.db.tables.commander_cash_transactions.filter((r) => !r.voided_at)).toEqual([]);
    const entry = state.db.tables.commander_tournament_entries[0];
    expect(entry.status).toBe('cancelled');
    const buyIns = state.db.tables.commander_cash_transactions.filter((r) => r.type === 'buy_in' && r.tournament_id);
    expect(buyIns).toHaveLength(1);
    expect(buyIns[0]).toMatchObject({ venue_id: VENUE, amount: 6, idempotency_key: `tournament_register:${entry.id}`, void_reason: 'Cashier Probe Undo' });
    expect(buyIns[0].voided_at).toBeTruthy();
    expect(buyIns[0].notes.startsWith(`[MEMBER:${MEMBER}]`)).toBe(true);
  });

  it('a non-sandbox venue is refused before any handler writes', async () => {
    state.db.tables.poker_venues[0].is_sandbox = false;
    const { runCashierProbe } = await import('../../src/lib/probe/cashierProbe.mjs');
    const route = await import('../../pages/api/internal/cashier-probe.js');
    const { memberTagFor } = await import('../../pages/api/cashier/title31');
    const report = await runCashierProbe({
      db: state.db.client,
      rawConfig: { venueId: String(VENUE), memberId: MEMBER, tournamentId: TOURNEY, staffId: STAFF },
      memberTagFor, invoke: route.buildInvokers('integration-2'),
    });
    expect(report.refused).toBe(true);
    expect(state.db.writes).toEqual([]);
  });
});
