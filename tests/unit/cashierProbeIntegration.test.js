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
import crypto from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import { installAdoptLiveEntry, installTaggedRebuyAddon } from './helpers/cashierProbeStandIns';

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
      // What the probe's rebuy and add-on need (cashierProbeCharges.mjs).
      allows_rebuys: true, rebuy_amount: 4, rebuy_chips: 1000, max_rebuys: 1, rebuy_end_level: null, current_level: 0,
      allows_addon: true, addon_amount: 3, addon_chips: 1000,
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
    commander_venue_settings: [{ venue_id: VENUE, room_open: true, desk_customization: {} }],
    commander_audit_logs: [],
    commander_day_closes: [],
  });
  state.db.uniqueKeys = { commander_cash_transactions: ['idempotency_key'] };
  const rawFrom = state.db.client.from;
  state.db.client.from = (table) => {
    const builder = rawFrom(table);
    const rawInsert = builder.insert;
    builder.insert = (payload) => {
      const stamp = (row) => (row && typeof row === 'object'
        ? {
            ...(row.id === undefined ? { id: crypto.randomUUID() } : {}),
            ...(row.created_at === undefined ? { created_at: new Date().toISOString() } : {}),
            ...row,
          }
        : row);
      return rawInsert(Array.isArray(payload) ? payload.map(stamp) : stamp(payload));
    };
    return builder;
  };
  installTaggedRebuyAddon(state.db);
  installAdoptLiveEntry(state.db);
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
    expect(report.steps.map((s) => s.name)).toEqual(expect.arrayContaining([
      'cash_buy_in_retry', 'cash_buy_in_lookup', 'cash_buy_in_receipt', 'title31_check', 'cash_buy_in_receipt_voided',
      'cash_out_undo_confirm', 'chip_fill_undo_confirm', 'payout_pay_again', 'payout_undo_confirm', 'fill_ticket_undo_confirm',
      'adoption_check', 'adoption_undo', 'rebuy_retry', 'rebuy_undo_confirm', 'addon_retry', 'addon_undo_confirm',
    ]));
    // The real rebuy and add-on routes: one tagged row each, the retry replayed, both voided by the probe.
    const charges = state.db.tables.commander_cash_transactions.filter((r) => /^cashier-probe:[0-9a-f-]{36}:(rebuy|addon)$/.test(String(r.idempotency_key)));
    expect(charges.map((r) => [r.amount, r.notes.startsWith(`[MEMBER:${MEMBER}] Tournament`), Boolean(r.voided_at), r.void_reason]))
      .toEqual([[4, true, true, 'Cashier Probe Undo'], [3, true, true, 'Cashier Probe Undo']]);
    for (const k of ['probe_adoption_check', 'adopted_by_seeding_at', 'adopted_from_status']) {
      expect(state.db.tables.commander_tournament_entries[0].metadata).not.toHaveProperty(k);
    }
    expect(report.skipped.map((s) => s.name)).toEqual(['cashier_drawer', 'table_credit', 'add_time', 'membership']);
    const payouts = state.db.tables.commander_cash_transactions.filter((r) => String(r.idempotency_key).startsWith('tournament-payout:'));
    expect(payouts).toEqual([expect.objectContaining({ type: 'cash_out', amount: 5, payment_method: 'cash', processed_by: STAFF, void_reason: 'Cashier Probe Undo' })]);
    expect(state.db.tables.commander_tournament_entries[0]).toMatchObject({ payout_amount: 0, payout_position: null, payout_status: 'voided', paid_at: null });
    expect(state.db.tables.commander_tournaments[0].final_payouts).toEqual([]);
    expect(state.db.tables.commander_venue_settings[0].desk_customization.tc_config.chip_fills ?? []).toEqual([]);
    expect(state.db.tables.commander_cash_transactions.filter((r) => !r.voided_at)).toEqual([]);
    const entry = state.db.tables.commander_tournament_entries[0];
    expect(entry.status).toBe('cancelled');
    const buyIns = state.db.tables.commander_cash_transactions.filter((r) => r.type === 'buy_in' && r.tournament_id && String(r.idempotency_key).startsWith('tournament_register:'));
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

  it('cashier GET reports day_closed/room_open and PATCH set_opening_bank enforces manager override, bounds, business_date, closed-day guard, and roomOpening contract', async () => {
    const { default: cashierHandler } = await import('../../pages/api/cashier');
    const { callRoute } = await import('../../pages/api/internal/cashier-probe.js');
    const { signStaffSession } = await import('../../src/lib/commander/auth');
    const { hasRecordedRoomOpening } = await import('../../src/lib/commander/roomOpening');

    const cashierStaffId = '88888888-8888-4888-8888-888888888888';
    state.db.tables.commander_staff.push({ id: cashierStaffId, venue_id: VENUE, role: 'cashier', is_active: true, display_name: 'Window Cashier', permissions: {} });
    const cashierSession = signStaffSession({ id: cashierStaffId, role: 'cashier', venue_id: VENUE, user_id: null, venue_name: 'Cage Sandbox' });
    const managerSession = signStaffSession({ id: STAFF, role: 'manager', venue_id: VENUE, user_id: null, display_name: 'Probe Manager', venue_name: 'Cage Sandbox' });

    // 1. Live day_closed & room_open on GET
    const openRead = await callRoute(cashierHandler, { method: 'GET', url: '/api/commander/cashier', query: { venue_id: String(VENUE), date: 'today' }, session: cashierSession, requestId: 'g1' });
    expect(openRead.status).toBe(200);
    expect(openRead.body).toMatchObject({ day_closed: false, room_open: true, business_date: TODAY });

    // Cashier alone cannot set_opening_bank (403)
    const denied = await callRoute(cashierHandler, {
      method: 'PATCH', url: '/api/commander/cashier',
      body: { action: 'set_opening_bank', venue_id: VENUE, opening_bank: 2500 },
      session: cashierSession, requestId: 'p1',
    });
    expect(denied.status).toBe(403);

    // Cashier terminal WITH manager PIN override (override_staff_session) succeeds and satisfies hasRecordedRoomOpening
    const saved = await callRoute(cashierHandler, {
      method: 'PATCH', url: '/api/commander/cashier',
      body: { action: 'set_opening_bank', venue_id: VENUE, opening_bank: 2500.75, business_date: TODAY, override_staff_session: managerSession },
      session: cashierSession, requestId: 'p2',
    });
    expect(saved).toEqual({ status: 200, body: { success: true, data: { business_date: TODAY, opening_bank: 2500.75 } } });
    expect(hasRecordedRoomOpening(state.db.tables.commander_venue_settings[0])).toBe(true);
    const firstOpen = { ...state.db.tables.commander_venue_settings[0].desk_customization.tc_config.last_open_day };
    expect(firstOpen).toMatchObject({ business_date: TODAY, opening_bank: 2500.75, opened_by: STAFF });

    // Updating again on the same business day preserves original opened_at/operation_id and stamps bank_updated_*
    const updated = await callRoute(cashierHandler, {
      method: 'PATCH', url: '/api/commander/cashier',
      body: { action: 'set_opening_bank', venue_id: VENUE, opening_bank: 3100 },
      session: managerSession, requestId: 'p3',
    });
    expect(updated.status).toBe(200);
    const secondOpen = state.db.tables.commander_venue_settings[0].desk_customization.tc_config.last_open_day;
    expect(secondOpen).toMatchObject({
      operation_id: firstOpen.operation_id,
      opened_at: firstOpen.opened_at,
      business_date: TODAY,
      opening_bank: 3100,
      bank_updated_by: STAFF,
      bank_updated_by_name: 'Probe Manager',
    });
    expect(hasRecordedRoomOpening(state.db.tables.commander_venue_settings[0])).toBe(true);

    // Invalid banks -> 400 INVALID_OPENING_BANK
    for (const bad of [-5, 10000001, true, '', [100], 'abc']) {
      const badRes = await callRoute(cashierHandler, {
        method: 'PATCH', url: '/api/commander/cashier',
        body: { action: 'set_opening_bank', venue_id: VENUE, opening_bank: bad },
        session: managerSession, requestId: 'p-bad',
      });
      expect(badRes).toMatchObject({ status: 400, body: { code: 'INVALID_OPENING_BANK' } });
    }

    // Stale business_date -> 409 BUSINESS_DATE_CHANGED
    const staleRes = await callRoute(cashierHandler, {
      method: 'PATCH', url: '/api/commander/cashier',
      body: { action: 'set_opening_bank', venue_id: VENUE, opening_bank: 1000, business_date: '2020-01-01' },
      session: managerSession, requestId: 'p-stale',
    });
    expect(staleRes).toMatchObject({ status: 409, body: { code: 'BUSINESS_DATE_CHANGED' } });

    // Closed day: GET reports day_closed: true, room_open: false, and PATCH set_opening_bank refuses 409 DAY_CLOSED
    state.db.tables.commander_day_closes.push({ id: 'close-1', venue_id: VENUE, close_date: TODAY });
    state.db.tables.commander_venue_settings[0].room_open = false;
    const closedRead = await callRoute(cashierHandler, { method: 'GET', url: '/api/commander/cashier', query: { venue_id: String(VENUE), date: 'today' }, session: cashierSession, requestId: 'g2' });
    expect(closedRead.body).toMatchObject({ day_closed: true, room_open: false });

    const closedPatch = await callRoute(cashierHandler, {
      method: 'PATCH', url: '/api/commander/cashier',
      body: { action: 'set_opening_bank', venue_id: VENUE, opening_bank: 1500 },
      session: managerSession, requestId: 'p-closed',
    });
    expect(closedPatch).toMatchObject({ status: 409, body: { code: 'DAY_CLOSED' } });

    // Fail-open on commander_day_closes lookup error on GET
    state.db.failTables.commander_day_closes = true;
    const failOpenRead = await callRoute(cashierHandler, { method: 'GET', url: '/api/commander/cashier', query: { venue_id: String(VENUE), date: 'today' }, session: cashierSession, requestId: 'g3' });
    expect(failOpenRead.status).toBe(200);
    expect(failOpenRead.body.day_closed).toBe(false);
  });
});
