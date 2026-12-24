/**
 * What the cage collects for a registration is what the ledger holds, a seat
 * voucher is worth something only when a club issued it, and an unpaid online
 * sign-up never takes a chair (2026-12-23). Real handlers, in-memory database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', async (actual) => ({ ...await actual(), applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => undefined) }));

const { default: register } = await import('../../pages/api/tournaments/[id]/register');
const { default: entriesRoute } = await import('../../pages/api/tournaments/[id]/entries');
const { default: receiptRoute } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/receipt');
const { default: reconciliation } = await import('../../pages/api/tournaments/[id]/reconciliation');
const { default: templates } = await import('../../pages/api/tournaments/templates');
const { default: eliminate } = await import('../../pages/api/tournaments/[id]/eliminate');
const { generateCrossVenueSatelliteVoucher } = await import('../../src/lib/commander/tournamentAnalytics');

const V = 72;
const SOURCE = 73;
const T = '22222222-2222-4222-8222-222222222272';
const T2 = '22222222-2222-4222-8222-222222222273';
const SAT = '22222222-2222-4222-8222-222222222274';
const PLAYER = 'dddddddd-0000-4000-8000-000000000072';
const TD = staffRow('b0000000-0000-4000-8000-000000000072', V, 'manager');
const AWAY = staffRow('b0000000-0000-4000-8000-000000000073', SOURCE, 'manager');
const clock = { isRunning: true, levelStartedAt: '2026-12-23T00:00:00.000Z' };

const event = (id, venue, extra = {}) => ({
  id, venue_id: venue, name: 'Nightly', status: 'registration', buyin_amount: 100, buyin_fee: 20, starting_chips: 20000, current_level: 0,
  late_registration_levels: 6, tournament_type: 'freezeout', updated_at: '2026-12-23T00:00:00.000Z', payout_structure: [{ place: 1, percentage: 100 }],
  blind_structure: [{ level: 1, small_blind: 100, big_blind: 200, duration: 20 }], settings: { clock_state: clock }, ...extra,
});
function seed(extra = {}, over = {}) {
  const db = harness.reset({
    commander_staff: [TD, AWAY],
    commander_tournaments: [event(T, V, extra), event(T2, V), event(SAT, SOURCE)],
    commander_tournament_entries: [], commander_cash_transactions: [], commander_tournament_templates: [], commander_audit_logs: [], commander_members: [],
    commander_tables: [], commander_print_jobs: [],
    commander_venue_settings: [V, SOURCE].map((venue_id) => ({ venue_id, desk_customization: {}, updated_at: '2026-12-23T00:00:00.000Z' })),
    poker_venues: [{ id: V, name: 'Room' }, { id: SOURCE, name: 'Away' }],
    ...over,
  });
  db.uniqueKeys = { commander_tournament_entries: ['id'] };
  db.users['player-token'] = { id: PLAYER, email: 'p@example.com' };
  return db;
}
const cash = () => harness.db.tables.commander_cash_transactions;
const entries = () => harness.db.tables.commander_tournament_entries;
const tournament = (id = T) => harness.db.tables.commander_tournaments.find((t) => t.id === id);
const money = () => cash().filter((r) => !r.voided_at).map((r) => [r.type, r.payment_method, r.amount]);
let n = 0;
const buy = async (body, id = T) => call(register, {
  method: 'POST', query: { id }, headers: await staffHeader(TD), body: { player_name: `Walk Up ${n += 1}`, payment_method: 'cash', idempotency_key: `k${n}`, ...body },
});
const report = async () => (await call(reconciliation, { query: { id: T }, headers: await staffHeader(TD) })).body.data;
const cancel = async (entryId) => {
  // The live read embeds the event; the memory database does not join.
  entries().find((e) => e.id === entryId).commander_tournaments = { venue_id: V, status: 'registration' };
  return call(entriesRoute, { method: 'DELETE', query: { id: T }, headers: await staffHeader(TD), body: { entry_id: entryId } });
};
const issue = async (body = {}) => call(templates, {
  method: 'POST', headers: await staffHeader(AWAY),
  body: { action: 'issue_cross_venue_voucher', venue_id: SOURCE, source_venue_id: SOURCE, target_venue_id: V, seat_value: 90, player_name: 'Sat Winner', ...body },
});

beforeEach(() => { seed(); });

describe('the ledger holds what was collected', () => {
  it('a plain buy-in is the one row it always was', async () => {
    const res = await buy({});
    expect(res.statusCode).toBe(201);
    expect(cash()).toHaveLength(1);
    expect(cash()[0]).toMatchObject({ type: 'buy_in', amount: 120, payment_method: 'cash', idempotency_key: `tournament_register:${res.body.data.entry.id}`, notes: `Tournament: Nightly (Buy-In: $100, Fee: $20) (ID: ${res.body.data.entry.id})` });
    expect(entries()[0].metadata.buyin_settlement).toBeUndefined();
  });

  it('a dealer bonus paid at the window is filed, and the drawer balances', async () => {
    seed({ settings: { clock_state: clock, dealer_bonus: { enabled: true, cost: 10, chips: 5000 } } });
    await buy({ dealer_bonus_paid: true });
    expect(money()).toEqual([['buy_in', 'cash', 120], ['add_on', 'cash', 10]]);
    const data = await report();
    expect(data.variance.cash_in).toMatchObject({ expected: 130, actual: 130, variance: 0 });
    expect(data.discrepancies.map((d) => d.code)).toEqual([]);
  });

  it('a split payment is filed under each method it was paid in, less the change', async () => {
    const res = await buy({ split_tenders: [{ type: 'chips', amount: 70 }, { type: 'cash', amount: 60 }] });
    expect(money()).toEqual([['buy_in', 'chips', 70], ['buy_in', 'cash', 50]]);
    const id = res.body.data.entry.id;
    expect(cash().map((r) => r.idempotency_key)).toEqual([`tournament_register:${id}`, `tournament_register:${id}:2`]);
    const data = await report();
    expect(data.variance.cash_in.variance).toBe(0);
    expect(data.discrepancies.map((d) => d.code)).toEqual([]);
    const receipt = await call(receiptRoute, { query: { id: T, entryId: id }, headers: await staffHeader(TD) });
    // The memory database numbers rows; the live table stamps created_at itself.
    expect(receipt.statusCode).toBe(409);
    cash().forEach((r) => { r.created_at = '2026-12-23T01:00:00.000Z'; });
    expect((await call(receiptRoute, { query: { id: T, entryId: id }, headers: await staffHeader(TD) })).body.data).toMatchObject({ buyin_amount: 100, buyin_fee: 20, buyin_method: 'chips + cash' });
  });

  it('refuses a split that is short, or over with no cash to give change from', async () => {
    for (const split_tenders of [[{ type: 'cash', amount: 100 }], [{ type: 'chips', amount: 200 }]]) {
      const res = await buy({ split_tenders });
      expect([res.statusCode, res.body.error.code]).toEqual([400, 'UNBALANCED_SPLIT_TENDER']);
    }
    expect(entries()).toHaveLength(0);
    expect(cash()).toHaveLength(0);
  });

  it('a freeroll discount is not filed as money that came in', async () => {
    seed({ settings: { clock_state: clock, freeroll_qualification: { min_cash_hours: 10, discount_tier_hours: 5, discount_pct: 50 } } },
      { commander_table_sessions: [{ id: 's1', venue_id: V, member_id: PLAYER, duration_minutes: 360 }] });
    const res = await buy({ player_id: PLAYER });
    expect(res.statusCode).toBe(201);
    expect(money()).toEqual([['buy_in', 'cash', 70]]);
    const data = await report();
    expect(data.expected_in.buyins).toMatchObject({ amount: 70, listed: 120 });
    expect(data.discrepancies.map((d) => d.code)).toEqual([]);
  });

  it('a repeat finishes the same rows, and never writes them twice', async () => {
    const body = { player_name: 'Retry', idempotency_key: 'same', split_tenders: [{ type: 'chips', amount: 70 }, { type: 'cash', amount: 50 }] };
    harness.db.failTables.commander_cash_transactions = true;
    expect((await buy(body)).statusCode).toBe(500);
    delete harness.db.failTables.commander_cash_transactions;
    expect(cash()).toHaveLength(0);
    harness.db.uniqueKeys.commander_cash_transactions = ['idempotency_key'];
    // The price changes in between. The player still owes what was settled.
    tournament().buyin_amount = 500;
    expect((await buy(body)).body.data.replayed).toBe(true);
    expect((await buy(body)).body.data.replayed).toBe(true);
    expect(money()).toEqual([['buy_in', 'chips', 70], ['buy_in', 'cash', 50]]);
  });

  it('cancelling before the start hands back every row of the entry', async () => {
    seed({ settings: { clock_state: clock, dealer_bonus: { enabled: true, cost: 10, chips: 5000 } } });
    await buy({});
    const mine = await buy({ dealer_bonus_paid: true, split_tenders: [{ type: 'chips', amount: 70 }, { type: 'cash', amount: 60 }] });
    const res = await cancel(mine.body.data.entry.id);
    expect(res.body.refund).toMatchObject({ voided_count: 3, refunded_amount: 130 });
    expect(money()).toEqual([['buy_in', 'cash', 120]]);
  });

  it('a pre-registration paid at the cage sends the same legs to the database', async () => {
    seed({ settings: { clock_state: clock, dealer_bonus: { enabled: true, cost: 10, chips: 5000 } } }, {
      commander_tournament_entries: [{ id: 'eeeeeeee-0000-4000-8000-000000000072', tournament_id: T, player_id: PLAYER, status: 'registered', metadata: { self_registered_at: 'x' } }],
    });
    harness.db.rpcHandlers.commander_convert_tournament_preregistration = (a) => ({ data: { entry: { ...a.p_entry } }, error: null });
    await buy({ player_id: PLAYER, dealer_bonus_paid: true });
    const sent = harness.db.rpcCalls.find((c) => c.fn === 'commander_convert_tournament_preregistration').args.p_cash;
    expect(sent).toMatchObject({ price: 120, amount: 130, legs: [{ kind: 'entry', amount: 120, buyin: 100, fee: 20 }, { kind: 'dealer_bonus', amount: 10 }] });
  });
});

describe('a seat voucher', () => {
  it('that nobody issued is refused, however well formed', async () => {
    const forged = generateCrossVenueSatelliteVoucher({ sourceVenueId: SOURCE, targetVenueId: V, seatValue: 120, playerName: 'Forger', issuedAt: '2026-12-23T00:00:00.000Z' });
    for (const body of [{ voucher_code: 'XVSAT-73-72-ABCDEF12' }, { voucher_code: forged.voucher_code, voucher_seat_value: 500 }, { cross_venue_voucher: forged }]) {
      const res = await buy(body);
      expect([res.statusCode, res.body.error.code]).toEqual([400, 'VOUCHER_NOT_ISSUED']);
    }
    expect(entries()).toHaveLength(0);
  });

  it('is worth what the issuing club recorded, once, and leaves the clock alone', async () => {
    for (const where of [{}, { source_tournament_id: SAT }]) {
      seed();
      const issued = await issue(where);
      expect(issued.statusCode).toBe(201);
      expect(tournament(SAT).settings.clock_state).toEqual(clock);
      const { voucher } = issued.body.data;
      const first = await buy({ cross_venue_voucher: { ...voucher, seat_value: 5000 } });
      expect(first.statusCode).toBe(201);
      expect(money()).toEqual([['buy_in', 'cash', 30]]);
      expect(tournament().settings.clock_state).toEqual(clock);
      expect(tournament().settings.redeemed_cross_venue_vouchers).toMatchObject([{ voucher_code: voucher.voucher_code, entry_id: first.body.data.entry.id, seat_value: 90, inter_venue_receivable: 90 }]);
      for (const id of [T, T2]) {
        const again = await buy({ voucher_code: voucher.voucher_code }, id);
        expect([again.statusCode, again.body.error.code], id).toEqual([409, 'VOUCHER_ALREADY_REDEEMED']);
      }
      expect(tournament(T2).settings.redeemed_cross_venue_vouchers).toEqual([]);
      expect(entries()).toHaveLength(1);
      expect((await report()).discrepancies.map((d) => d.code)).toEqual([]);
    }
  });

  it('two windows with one voucher seat one player, and a pause pressed meanwhile survives', async () => {
    const { voucher } = (await issue()).body.data;
    const from = harness.db.client.from;
    let paused = false;
    harness.db.client.from = (name) => {
      const b = from(name);
      const update = b.update;
      b.update = (payload) => {
        if (!paused && name === 'commander_tournaments') {
          paused = true;
          Object.assign(tournament(), { settings: { ...tournament().settings, clock_state: { isRunning: false } }, updated_at: '2026-12-23T00:00:01.000Z' });
        }
        return update(payload);
      };
      return b;
    };
    const both = await Promise.all([buy({ voucher_code: voucher.voucher_code }), buy({ voucher_code: voucher.voucher_code })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(entries()).toHaveLength(1);
    expect(tournament().settings.clock_state).toEqual({ isRunning: false });
  });

  it('goes back to the player when the entry is not made, or is cancelled before the start', async () => {
    const { voucher } = (await issue()).body.data;
    const from = harness.db.client.from;
    harness.db.client.from = (name) => {
      const b = from(name);
      if (name === 'commander_tournament_entries') b.insert = () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'refused' } }) }) });
      return b;
    };
    expect((await buy({ voucher_code: voucher.voucher_code })).statusCode).toBe(500);
    harness.db.client.from = from;
    expect(tournament().settings.redeemed_cross_venue_vouchers).toEqual([]);
    const made = await buy({ voucher_code: voucher.voucher_code });
    expect(made.statusCode).toBe(201);
    expect((await cancel(made.body.data.entry.id)).statusCode).toBe(200);
    expect((await buy({ voucher_code: voucher.voucher_code }, T2)).statusCode).toBe(201);
  });

  it('is not handed out when it could not be recorded', async () => {
    harness.db.rpcHandlers.fn_commander_desk_patch = () => ({ data: { ok: false, reason: 'desk_changed' }, error: null });
    const res = await issue();
    expect([res.statusCode, res.body.error.code]).toEqual([503, 'VOUCHER_NOT_RECORDED']);
  });
});

describe('an online sign-up during a running event', () => {
  const claims = () => harness.db.rpcCalls.filter((c) => c.fn === 'commander_claim_open_seat');
  beforeEach(() => {
    seed({ status: 'running', late_reg_open: true }, { commander_tables: [{ id: 't1', venue_id: V, tournament_id: T, table_number: 1, max_seats: 9, status: 'in_use' }], profiles: [{ id: PLAYER, display_name: 'Pat' }] });
    harness.db.rpcHandlers.commander_claim_open_seat = (a) => {
      const e = entries().find((row) => row.id === a.p_entry_id);
      Object.assign(e, { table_number: 1, seat_number: 4, status: e.status === 'active' ? 'active' : 'seated' });
      return { data: [{ table_number: 1, seat_number: 4 }], error: null };
    };
    // Public listing: what isPublicTournamentRow reads.
    tournament().poker_venues = { id: V, is_active: true, is_suppressed: false, canonical_venue_id: null };
  });

  it('waits unpaid with no chair and no chips; the cage takes the money and that seats them', async () => {
    const res = await call(entriesRoute, { method: 'POST', query: { id: T }, headers: { authorization: 'Bearer player-token' }, body: { player_name: 'Pat' } });
    expect(res.statusCode).toBe(201);
    expect(entries()[0]).toMatchObject({ status: 'registered', current_chips: 0 });
    expect(entries()[0].table_number ?? null).toBeNull();
    expect(claims()).toHaveLength(0);
    harness.db.rpcHandlers.commander_convert_tournament_preregistration = (a) => {
      entries()[0].status = 'cancelled';
      entries().push({ ...a.p_entry });
      return { data: { entry: { ...a.p_entry } }, error: null };
    };
    const paid = await buy({ player_id: PLAYER });
    expect(paid.statusCode).toBe(201);
    expect(paid.body.data.seat_assignment).toEqual({ table_number: 1, seat_number: 4 });
  });

  it('a player the staff enters is seated for the dealer to check, never already checked', async () => {
    const res = await call(entriesRoute, { method: 'POST', query: { id: T }, headers: await staffHeader(TD), body: { player_name: 'Entered By Staff' } });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.entry).toMatchObject({ status: 'seated', table_number: 1, seat_number: 4 });
  });
});

describe('a re-entry', () => {
  it('is drawn away from the table the player just busted from', async () => {
    const tables = [1, 2, 3].map((t) => ({ id: `t${t}`, venue_id: V, tournament_id: T, table_number: t, max_seats: 9, status: 'in_use' }));
    const busted = { id: 'eeeeeeee-0000-4000-8000-000000000001', tournament_id: T, player_name: 'Again', status: 'eliminated', table_number: null, seat_number: null, metadata: { seat_at_bust: { table: 1, seat: 5 } } };
    seed({ status: 'running' }, { commander_tables: tables, commander_tournament_entries: [busted] });
    let avoided = null;
    harness.db.rpcHandlers.commander_claim_open_seat = (a) => {
      avoided = a.p_avoid_table;
      Object.assign(entries().find((e) => e.id === a.p_entry_id), { table_number: 2, seat_number: 1, status: 'seated' });
      return { data: [{ table_number: 2, seat_number: 1 }], error: null };
    };
    const res = await buy({ player_name: 'Again', reentry_of: busted.id });
    expect(avoided).toBe(1); // the seat claim itself keeps away from it
    expect(res.statusCode).toBe(201);
    expect(res.body.data.seat_assignment).toEqual({ table_number: 2, seat_number: 1 });
  });
});

describe('the removed hand-for-hand bust door', () => {
  it('no longer reaches the payout ledger from a request nobody sends', async () => {
    seed({ status: 'running' }, { commander_tournament_entries: [{ id: 'eeeeeeee-0000-4000-8000-000000000009', tournament_id: T, player_name: 'Bubble', status: 'active', table_number: 1, seat_number: 1 }] });
    const res = await call(eliminate, {
      method: 'POST', query: { id: T }, headers: await staffHeader(TD),
      body: { action: 'resolve_h4h_busts', busted_players: [{ entry_id: 'eeeeeeee-0000-4000-8000-000000000009', player_name: 'Bubble', pre_hand_chips: 5 }], payout_slots: [] },
    });
    expect(res.statusCode).toBe(400);
    expect(entries()[0]).toMatchObject({ status: 'active' });
    expect(entries()[0].payout_amount).toBeUndefined();
    expect(harness.db.rpcCalls.map((c) => c.fn)).not.toContain('fn_commander_record_tournament_payouts');
  });
});
