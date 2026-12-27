/**
 * TOURNAMENT REHEARSAL (2026-12-14, Phase 3)
 *
 * A practice tournament plays itself start to finish through the real route
 * handlers, and the numbers are checked after every step: entries, cash taken
 * at the cage, the prize pool, chips in play, finishing places, payouts and
 * what the cage paid. It runs with the unit suite on every change and nightly
 * (.github/workflows/tournament-rehearsal.yml), where its step log is the
 * report. A failure names the step that broke.
 */
import { describe, it, expect, vi, afterAll } from 'vitest';
import { harness, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { createStepLog, uuidEntries, makeCaller, sum, money, installRebuyAddon, honourOrderBy } from './helpers/rehearsalHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(), isTwilioConfigured: () => false }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/webPushSender', () => ({ sendWebPushToVenue: vi.fn(async () => ({ sent: 0 })), sendWebPushToPlayer: vi.fn(async () => ({ sent: 0 })) }));
vi.mock('../../src/lib/commander/printQueue', () => ({ enqueuePrintJob: vi.fn(async () => null), enqueueSeatChangeReceipts: vi.fn(async () => null), enqueueAddonReceipt: vi.fn(async () => ({ id: 'job' })) }));

const { default: register } = await import('../../pages/api/tournaments/[id]/register');
const { default: seatDraw } = await import('../../pages/api/tournaments/[id]/seat-draw');
const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');
const { default: eliminate } = await import('../../pages/api/tournaments/[id]/eliminate');
const { default: rebuy } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/rebuy');
const { default: addon } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/addon');
const { default: payout } = await import('../../pages/api/tournaments/[id]/payout');
const { default: pay } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/pay');
const { default: reconciliation } = await import('../../pages/api/tournaments/[id]/reconciliation');
const { default: chipsRoute } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/chips');
const { default: bagAndTag } = await import('../../pages/api/tournaments/[id]/bag-and-tag');
const { default: mergeFlights } = await import('../../pages/api/tournaments/[id]/merge-flights');

const VENUE = 4242;
const MANAGER = staffRow('st-rehearsal-mgr', VENUE, 'manager');
const T_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const BUYIN = 100;
const FEE = 20;
const STACK = 20000;
const REBUY = { amount: 100, chips: 20000 };
const ADDON = { amount: 50, chips: 10000 };

const log = createStepLog();
afterAll(() => { console.log(`\n[tournament-rehearsal] single-day event\n${log.summary()}\n`); });

function seedSingleDay() {
  const db = resetWithExtras({
    commander_staff: [MANAGER],
    poker_venues: [{ id: VENUE, timezone: 'America/Chicago', social_hub_page_id: 'practice' }],
    social_pages: [{ id:'practice', owner_id:'club', linked_venue_id:String(VENUE), is_public:true }],
    social_page_posts: [],
    commander_tournament_media_updates: [],
    commander_venue_settings: [{ venue_id: VENUE, room_open: true, desk_customization: {} }],
    commander_tables: [1, 2].map((n) => ({ id: `rt-${n}`, venue_id: VENUE, table_number: n, max_seats: 9, status: 'available', mode: 'cash' })),
    commander_tournaments: [{
      id: T_ID, venue_id: VENUE, name: 'Rehearsal Saturday Deepstack', status: 'registration',
      buyin_amount: BUYIN, buyin_fee: FEE, starting_chips: STACK, max_entries: 40, current_level: 0,
      late_registration_levels: 2, late_reg_open: true,
      allows_rebuys: true, rebuy_amount: REBUY.amount, rebuy_chips: REBUY.chips, max_rebuys: 1, rebuy_end_level: 3,
      allows_addon: true, addon_amount: ADDON.amount, addon_chips: ADDON.chips,
      paying_places: 3, payout_structure: [{ place: 1, percentage: 50 }, { place: 2, percentage: 30 }, { place: 3, percentage: 20 }],
      blind_structure: [
        { level: 1, small_blind: 100, big_blind: 200, duration: 20 },
        { level: 2, small_blind: 200, big_blind: 400, duration: 20 },
        { level: 3, small_blind: 300, big_blind: 600, duration: 20 },
        { level: 4, small_blind: 400, big_blind: 800, duration: 20 },
      ],
      settings: {},
      updated_at: '2026-12-14T00:00:00.000Z',
    }],
  });
  uuidEntries(db);
  honourOrderBy(db);
  installRebuyAddon(db);
  const event = db.tables.commander_tournaments[0];
  db.rpcHandlers.commander_record_clock_correction = ({ p_clock_state, p_updates }) => {
    Object.assign(event, p_updates); event.settings = { ...(event.settings || {}), clock_state: p_clock_state };
    return { data: event, error: null };
  };
  db.rpcHandlers.commander_clock_write = ({ p_clock_state, p_updates }) => {
    if (p_updates) Object.assign(event, p_updates);
    if (p_clock_state) event.settings = { ...(event.settings || {}), clock_state: p_clock_state };
    return { data: event, error: null };
  };
  db.rpcHandlers.commander_claim_finish_position = ({ p_entry_id }) => {
    const playing = db.tables.commander_tournament_entries.filter((e) => ['seated', 'active', 'registered'].includes(e.status));
    const row = playing.find((e) => e.id === p_entry_id);
    if (!row) return { data: null, error: { code: 'P0002', message: 'not playing' } };
    Object.assign(row, { finish_position: playing.length, status: 'eliminated', current_chips: 0 });
    return { data: [{ finish_position: row.finish_position, remaining_after: playing.length - 1 }], error: null };
  };
  return { db, event };
}

describe('tournament rehearsal: a paid one-day event plays to a winner with every number checked', () => {
  it('registers, late-registers, rebuys, adds on, plays to a winner, pays the winners and closes balanced', async () => {
    const { db, event } = seedSingleDay();
    const send = makeCaller(await staffHeader(MANAGER));
    const q = { id: T_ID };
    const entries = () => db.tables.commander_tournament_entries || [];
    const cash = () => db.tables.commander_cash_transactions || [];
    const alive = () => entries().filter((e) => ['seated', 'active', 'registered'].includes(e.status));

    await log.step('Register 9 players paying cash at the cage', async () => {
      for (let i = 1; i <= 9; i++) await send(register, { query: q, body: { player_name: `Rehearsal Player ${i}`, payment_method: 'cash' } });
      expect(entries()).toHaveLength(9);
      expect(money(sum(cash(), (t) => t.amount))).toBe(9 * (BUYIN + FEE));
    });

    await log.step('Draw seats across two tables', async () => {
      await send(seatDraw, { query: q, body: { seats_per_table: 9 } });
      const seats = new Set(entries().map((e) => `${e.table_number}-${e.seat_number}`));
      expect(seats.size).toBe(9);
      expect(entries().every((e) => e.table_number != null)).toBe(true);
    });

    await log.step('Start the clock and move to level 2 (late registration still open)', async () => {
      await send(clock, { query: q, body: { action: 'start' } });
      await send(clock, { query: q, body: { action: 'next_level' } });
      expect(event.status).toBe('running');
      expect(event.current_level).toBe(1);
    });

    const posts = db.tables.social_page_posts;
    expect(posts).toHaveLength(1);
    const originalPost = posts[0].id;
    expect(originalPost).toBeTruthy();
    await log.step('Late-register a tenth player', async () => {
      await send(register, { query: q, body: { player_name: 'Rehearsal Late Player', payment_method: 'cash' } });
      expect(entries()).toHaveLength(10);
      expect(money(sum(cash(), (t) => t.amount))).toBe(10 * (BUYIN + FEE));
    });

    const [p1, p2, p3] = entries();
    const byId = (id) => entries().find((e) => e.id === id);
    await log.step('One rebuy and two add-ons', async () => {
      await send(rebuy, { query: { ...q, entryId: p1.id }, body: { idempotency_key: 'rehearsal-rebuy-1' } });
      await send(addon, { query: { ...q, entryId: p2.id }, body: { idempotency_key: 'rehearsal-addon-2' } });
      await send(addon, { query: { ...q, entryId: p3.id }, body: { idempotency_key: 'rehearsal-addon-3' } });
      // A double-tap or retry of a charge that went through answers success and never charges twice.
      await send(rebuy, { query: { ...q, entryId: p1.id }, body: { idempotency_key: 'rehearsal-rebuy-1' } });
      await send(addon, { query: { ...q, entryId: p2.id }, body: { idempotency_key: 'rehearsal-addon-2' } });
      expect(Number(byId(p1.id).rebuy_count) || 0).toBe(1);
      expect(Boolean(byId(p2.id).addon_taken) && Boolean(byId(p3.id).addon_taken)).toBe(true);
      expect(money(sum(cash(), (t) => t.amount))).toBe(10 * (BUYIN + FEE) + REBUY.amount + FEE + 2 * ADDON.amount);
    });

    const expectedPool = 10 * BUYIN + REBUY.amount + 2 * ADDON.amount;
    // The cage reconciliation is the room's own ledger check: every money step
    // must leave it with no errors and zero over/short.
    const reconcile = async (label) => {
      const rec = (await send(reconciliation, { method: 'GET', query: q })).data;
      const errors = (rec.discrepancies || []).filter((d) => d.severity === 'error');
      expect(errors.map((d) => d.code), `${label}: reconciliation errors`).toEqual([]);
      expect(money(rec.variance.over_short), `${label}: over/short`).toBe(0);
      return rec;
    };
    await log.step('Prize pool matches buy-ins, the rebuy and the add-ons, and the cage balances', async () => {
      const rec = await reconcile('after rebuys and add-ons');
      expect(money(rec.derivation.prize_pool_collected)).toBe(expectedPool);
      expect(money(rec.derivation.house_fees)).toBe(11 * FEE);
      expect(rec.counts).toMatchObject({ entries: 10, rebuys: 1, addons: 2 });
    });

    await log.step('Eliminate players down to the winner, every place once', async () => {
      while (alive().length > 1) {
        const out = alive()[alive().length - 1];
        await send(eliminate, { query: q, body: { entry_id: out.id } });
      }
      const places = entries().map((e) => e.finish_position).filter((p) => p != null).sort((a, b) => a - b);
      expect(places).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
      expect(event.status).toBe('completed');
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({ id: originalPost, metadata: {
        status:'completed', players:10, total_entries:11, places_paid:3,
        first_prize:expectedPool * 0.5, actual_prizepool:expectedPool,
      } });
      expect(posts[0].content).toContain('Official Results');
    });

    await log.step('Payouts: busting into the money recorded 50 / 30 / 20 of the pool, nothing more', async () => {
      // Eliminations stamp each paid place's prize; the payout table read back must agree.
      const table = (await send(payout, { method: 'GET', query: q })).data;
      const shown = (table.payouts || table.calculated_payouts || []).filter((row) => Number(row.payout_amount ?? row.amount) > 0);
      expect(money(sum(shown, (row) => row.payout_amount ?? row.amount))).toBe(expectedPool);
      const paidRows = entries().filter((e) => Number(e.payout_amount) > 0).sort((a, b) => a.finish_position - b.finish_position);
      expect(paidRows.map((e) => e.finish_position)).toEqual([1, 2, 3]);
      expect(money(sum(paidRows, (e) => e.payout_amount))).toBe(expectedPool);
      expect(paidRows.map((e) => money(e.payout_amount))).toEqual([expectedPool * 0.5, expectedPool * 0.3, expectedPool * 0.2]);
    });

    await log.step('The cage pays the three winners once each', async () => {
      const winners = entries().filter((e) => Number(e.payout_amount) > 0);
      for (const w of winners) await send(pay, { query: { ...q, entryId: w.id }, body: { payment_method: 'cash' } });
      for (const w of winners) await send(pay, { query: { ...q, entryId: w.id }, body: { payment_method: 'cash' } }, [200, 201, 409]);
      expect(winners.every((w) => String(w.payout_status || '').toLowerCase() === 'paid' || w.paid_at)).toBe(true);
      const paidOut = cash().filter((t) => /payout|cash_out|prize/i.test(String(t.type || t.transaction_type || '')));
      expect(money(sum(paidOut, (t) => Math.abs(t.amount)))).toBe(expectedPool);
    });

    await log.step('Closeout: the cage reconciles with nothing over or short', async () => {
      const rec = await reconcile('closeout');
      expect(money(rec.variance.cash_out.actual)).toBe(expectedPool);
      expect(rec.balanced).toBe(true);
    });
  });
});

// ── Scenario 2: two Day 1 flights bag and merge into Day 2 ──────────────────
const DAY2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const FLIGHT_A = 'bbbbbbbb-0000-4000-8000-00000000000a';
const FLIGHT_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const flightLog = createStepLog();
afterAll(() => { console.log(`\n[tournament-rehearsal] two-flight Day 1 into Day 2\n${flightLog.summary()}\n`); });

function seedFlights() {
  const blinds = [
    { level: 1, small_blind: 100, big_blind: 200, duration: 30 },
    { level: 2, small_blind: 200, big_blind: 400, duration: 30 },
    { level: 3, small_blind: 300, big_blind: 600, duration: 30 },
  ];
  const base = (id, extra) => ({
    id, venue_id: VENUE, status: 'registration', buyin_amount: BUYIN, buyin_fee: FEE, starting_chips: STACK,
    max_entries: 40, current_level: 0, late_registration_levels: 1, late_reg_open: true, is_multi_day: true, total_days: 2,
    blind_structure: blinds, settings: {}, updated_at: '2026-12-14T00:00:00.000Z', ...extra,
  });
  const db = resetWithExtras({
    commander_staff: [MANAGER],
    poker_venues: [{ id: VENUE, timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: VENUE, room_open: true, desk_customization: {} }],
    commander_tables: [1, 2, 3, 4].map((n) => ({ id: `ft-${n}`, venue_id: VENUE, table_number: n, max_seats: 9, status: 'available', mode: 'inactive' })),
    commander_tournaments: [
      base(DAY2, { name: 'Rehearsal Main Event Day 2', current_day: 2, paying_places: 2, payout_structure: [{ place: 1, percentage: 60 }, { place: 2, percentage: 40 }] }),
      base(FLIGHT_A, { name: 'Rehearsal Main Event Day 1A', parent_tournament_id: DAY2, flight_label: '1A', current_day: 1, paying_places: 0, payout_structure: [] }),
      base(FLIGHT_B, { name: 'Rehearsal Main Event Day 1B', parent_tournament_id: DAY2, flight_label: '1B', current_day: 1, paying_places: 0, payout_structure: [] }),
    ],
  });
  uuidEntries(db);
  honourOrderBy(db);
  const events = () => db.tables.commander_tournaments;
  const rows = () => db.tables.commander_tournament_entries || [];
  const eventOf = (id) => events().find((t) => t.id === id);
  db.rpcHandlers.commander_record_clock_correction = ({ p_tournament_id, p_clock_state, p_updates }) => {
    const ev = eventOf(p_tournament_id); Object.assign(ev, p_updates);
    ev.settings = { ...(ev.settings || {}), clock_state: p_clock_state };
    return { data: ev, error: null };
  };
  db.rpcHandlers.commander_clock_write = ({ p_tournament_id, p_clock_state, p_updates }) => {
    const ev = eventOf(p_tournament_id);
    if (p_updates) Object.assign(ev, p_updates);
    if (p_clock_state) ev.settings = { ...(ev.settings || {}), clock_state: p_clock_state };
    return { data: ev, error: null };
  };
  db.rpcHandlers.commander_claim_finish_position = ({ p_entry_id, p_tournament_id }) => {
    const playing = rows().filter((e) => e.tournament_id === p_tournament_id && ['seated', 'active', 'registered'].includes(e.status));
    const row = playing.find((e) => e.id === p_entry_id);
    if (!row) return { data: null, error: { code: 'P0002', message: 'not playing' } };
    Object.assign(row, { finish_position: playing.length, status: 'eliminated', current_chips: 0 });
    return { data: [{ finish_position: row.finish_position, remaining_after: playing.length - 1 }], error: null };
  };
  // Same batch contract as the live statement: every stack change is checked
  // against the chips it was read with, then the tables are claimed and the
  // Day 2 rows written together. (The PostgreSQL fixture tests the real locking.)
  db.rpcHandlers.commander_commit_day2_seating = ({ p_tournament_id, p_entries, p_updates }) => {
    const changed = [];
    for (const update of p_updates || []) {
      const row = rows().find((e) => e.id === update.id && e.current_chips === update.previous_chips);
      if (!row) return { data: null, error: { code: '40001', message: 'Day 2 stack changed' } };
      changed.push([row, update]);
    }
    for (const [row, update] of changed) Object.assign(row, { current_chips: update.chips, metadata: update.metadata });
    const claimed = [];
    for (const table of db.tables.commander_tables) {
      if (!(p_entries || []).some((e) => e.table_number === table.table_number) || table.tournament_id === p_tournament_id) continue;
      Object.assign(table, { tournament_id: p_tournament_id, mode: 'tournament', status: 'in_use' });
      claimed.push(table.table_number);
    }
    rows().push(...(p_entries || []).map((e) => ({ ...e, tournament_id: p_tournament_id })));
    return { data: { entries: p_entries || [], claimed, updated_stacks: changed.length }, error: null };
  };
  return { db, rows, eventOf };
}

describe('tournament rehearsal: two Day 1 flights bag and tag, then merge into Day 2 with every chip accounted for', () => {
  it('plays both flights, bags the survivors and seats them once each on Day 2 with the same chips', async () => {
    const { db, rows, eventOf } = seedFlights();
    const send = makeCaller(await staffHeader(MANAGER));
    const cash = () => db.tables.commander_cash_transactions || [];
    const flightRows = (id) => rows().filter((e) => e.tournament_id === id);
    const alive = (id) => flightRows(id).filter((e) => ['seated', 'active', 'registered'].includes(e.status));
    // Each flight: 6 players, 2 bust, the 4 survivors hold all 120,000 chips.
    const survivorStacks = { [FLIGHT_A]: [45000, 35000, 25000, 15000], [FLIGHT_B]: [50000, 30000, 22000, 18000] };

    for (const [flight, label] of [[FLIGHT_A, '1A'], [FLIGHT_B, '1B']]) {
      const q = { id: flight };
      await flightLog.step(`Day ${label}: register 6, draw seats, start the clock`, async () => {
        for (let i = 1; i <= 6; i++) await send(register, { query: q, body: { player_name: `Flight ${label} Player ${i}`, payment_method: 'cash' } });
        await send(seatDraw, { query: q, body: { seats_per_table: 9 } });
        await send(clock, { query: q, body: { action: 'start' } });
        expect(flightRows(flight)).toHaveLength(6);
        expect(new Set(flightRows(flight).map((e) => `${e.table_number}-${e.seat_number}`)).size).toBe(6);
        expect(eventOf(flight).status).toBe('running');
      });

      await flightLog.step(`Day ${label}: two players bust, chip counts entered, the stacks still add up`, async () => {
        for (let i = 0; i < 2; i++) {
          const out = alive(flight)[alive(flight).length - 1];
          await send(eliminate, { query: q, body: { entry_id: out.id } });
        }
        const survivors = alive(flight);
        expect(survivors).toHaveLength(4);
        for (const [i, entry] of survivors.entries()) {
          await send(chipsRoute, { method: 'PUT', query: { id: flight, entryId: entry.id }, body: { chips: survivorStacks[flight][i] } });
        }
        expect(sum(alive(flight), (e) => e.current_chips)).toBe(6 * STACK);
      });

      await flightLog.step(`Day ${label}: bag and tag the survivors and end the day`, async () => {
        await send(bagAndTag, { method: 'POST', query: q, body: {} });
        const bagged = flightRows(flight).filter((e) => e.status === 'bagged');
        expect(bagged).toHaveLength(4);
        expect(sum(bagged, (e) => e.current_chips)).toBe(6 * STACK);
        expect(Object.keys(eventOf(flight).day_end_chip_counts || {})).toHaveLength(4);
        expect(eventOf(flight).status).toBe('paused');
      });
    }

    await flightLog.step('Both flights took 12 buy-ins at the cage', async () => {
      expect(money(sum(cash(), (t) => t.amount))).toBe(12 * (BUYIN + FEE));
    });

    await flightLog.step('Merge both flights into Day 2: 8 bags, 240,000 chips, every player seated once', async () => {
      await send(mergeFlights, { method: 'POST', query: { id: DAY2 }, body: { source_tournament_ids: [FLIGHT_A, FLIGHT_B], mode: 'best_stack' } });
      const day2 = flightRows(DAY2);
      expect(day2).toHaveLength(8);
      expect(sum(day2, (e) => e.current_chips)).toBe(12 * STACK);
      expect(new Set(day2.map((e) => `${e.table_number}-${e.seat_number}`)).size).toBe(8);
      expect(day2.every((e) => e.table_number != null && e.seat_number != null)).toBe(true);
      const names = new Set(day2.map((e) => e.player_name));
      expect(names.size).toBe(8);
    });

    await flightLog.step('Pressing Merge again adds nobody and changes no stack', async () => {
      const again = await send(mergeFlights, { method: 'POST', query: { id: DAY2 }, body: { source_tournament_ids: [FLIGHT_A, FLIGHT_B], mode: 'best_stack' } });
      expect(again.data.merged_count).toBe(0);
      expect(flightRows(DAY2)).toHaveLength(8);
      expect(sum(flightRows(DAY2), (e) => e.current_chips)).toBe(12 * STACK);
    });
  });
});
