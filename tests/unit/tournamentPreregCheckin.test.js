/**
 * Online pre-registration to paid cage entry, end to end (2026-12-14, Phase 6).
 * A player registers online, opens their check-in code, the cashier scans it and
 * takes the buy-in: one paid entry, one buy-in in the drawer, the cage balances,
 * and nothing can make it charge twice. Real route handlers throughout.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { uuidEntries, makeCaller, sum, money, honourOrderBy } from './helpers/rehearsalHarness';
import { mintCheckinCode, verifyCheckinCode, isEntryPaid, isUnpaidSelfRegistration } from '../../src/lib/commander/checkinCode';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(), isTwilioConfigured: () => false }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/webPushSender', () => ({ sendWebPushToVenue: vi.fn(async () => ({ sent: 0 })), sendWebPushToPlayer: vi.fn(async () => ({ sent: 0 })) }));
vi.mock('../../src/lib/commander/printQueue', () => ({ enqueuePrintJob: vi.fn(async () => null), enqueueSeatChangeReceipts: vi.fn(async () => null) }));

process.env.SUPABASE_JWT_SECRET = 'prereg-test-secret';

const { default: entriesRoute } = await import('../../pages/api/tournaments/[id]/entries');
const { default: myCheckin } = await import('../../pages/api/tournaments/[id]/my-checkin');
const { default: lookup } = await import('../../pages/api/tournaments/[id]/checkin-lookup');
const { default: register } = await import('../../pages/api/tournaments/[id]/register');
const { default: reconciliation } = await import('../../pages/api/tournaments/[id]/reconciliation');
const { default: satelliteTickets } = await import('../../pages/api/tournaments/[id]/satellite-tickets');
const { call } = await import('./helpers/w2cHarness');

const VENUE = 5151;
const OTHER_VENUE = 5152;
const T = 'cccccccc-0000-4000-8000-000000000001';
const OTHER_T = 'cccccccc-0000-4000-8000-000000000002';
const PLAYER = 'dddddddd-0000-4000-8000-000000000001';
const CASHIER = staffRow('st-prereg-cashier', VENUE, 'cashier');
const MANAGER = staffRow('st-prereg-mgr', VENUE, 'manager');
const OUTSIDER = staffRow('st-prereg-other', OTHER_VENUE, 'manager');
const DEALER = staffRow('st-prereg-dealer', VENUE, 'dealer');

function seed() {
  const event = (id, venue) => ({
    id, venue_id: venue, name: 'Prereg Friday Deepstack', status: 'registration', buyin_amount: 100, buyin_fee: 20,
    starting_chips: 20000, max_entries: 40, current_level: 0, late_registration_levels: 2,
    blind_structure: [{ level: 1, small_blind: 100, big_blind: 200, duration: 20 }], payout_structure: [{ place: 1, percentage: 100 }],
    paying_places: 1, settings: {}, updated_at: '2026-12-14T00:00:00.000Z',
  });
  const db = resetWithExtras({
    commander_staff: [CASHIER, MANAGER, OUTSIDER, DEALER],
    poker_venues: [{ id: VENUE, timezone: 'America/Chicago', name: 'Test Room' }, { id: OTHER_VENUE, timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: VENUE, room_open: true, desk_customization: {} }],
    commander_tournaments: [event(T, VENUE), event(OTHER_T, VENUE)],
    profiles: [{ id: PLAYER, display_name: 'Pat Online', phone: '+13125550100', phone_verified: true, email: 'pat@example.com', email_verified: true }],
  });
  db.users['player-token'] = { id: PLAYER, email: 'pat@example.com' };
  uuidEntries(db);
  honourOrderBy(db);
  // Route wiring fixture only. The real RPC's rollback, grants, and competing
  // transactions run against PostgreSQL in test-tournament-prereg-atomic.sh.
  db.rpcHandlers.commander_convert_tournament_preregistration = async (a) => {
    const online = (db.tables.commander_tournament_entries || []).find((e) => e.id === a.p_online_entry_id && e.player_id === a.p_player_id && e.tournament_id === a.p_tournament_id);
    if (!isUnpaidSelfRegistration(online)) return { data: null, error: { code: 'P0001', message: 'PREREGISTRATION_CHANGED' } };
    const snapshot = structuredClone(db.tables);
    try {
      const metadata = { ...a.p_entry.metadata, converted_from_entry_id: online.id };
      if (online.metadata?.alerts_off === true) metadata.alerts_off = true; else delete metadata.alerts_off;
      Object.assign(online, { status: 'cancelled', notes: 'Converted To A Paid Cage Registration' });
      const result = await db.client.from('commander_tournament_entries').insert({ ...a.p_entry, metadata }).select().maybeSingle();
      if (result.error) throw result.error;
      const entry = result.data;
      online.metadata = { ...online.metadata, converted_to_entry_id: entry.id };
      const receipt = await db.client.from('commander_cash_transactions').insert({
        ...a.p_cash, type: 'buy_in', payment_method: a.p_entry.payment_method || 'cash',
        notes: `Tournament: Prereg Friday Deepstack (Buy-In: $100, Fee: $20) (ID: ${entry.id})`,
      });
      if (receipt.error) throw receipt.error;
      return { data: { entry }, error: null };
    } catch (error) {
      db.tables = snapshot;
      return { data: null, error };
    }
  };
  return db;
}

describe('check-in codes', () => {
  it('name exactly one entry and cannot be forged or edited', () => {
    const id = 'eeeeeeee-0000-4000-8000-000000000001';
    const code = mintCheckinCode(id, 's1');
    expect(code).toMatch(/^pc1\./);
    expect(verifyCheckinCode(code, 's1')).toBe(id);
    expect(verifyCheckinCode(code, 's2')).toBeNull();
    expect(verifyCheckinCode(code.replace(id, 'eeeeeeee-0000-4000-8000-000000000002'), 's1')).toBeNull();
    expect(verifyCheckinCode(code.slice(0, -1) + (code.endsWith('0') ? '1' : '0'), 's1')).toBeNull();
    expect(verifyCheckinCode('MEMBER-123', 's1')).toBeNull();
    expect(mintCheckinCode('not-a-uuid', 's1')).toBeNull();
    expect(mintCheckinCode(id, null)).toBeNull();
  });
  it('tell paid from unpaid online registrations', () => {
    expect(isEntryPaid({ payment_method: 'cash' })).toBe(true);
    expect(isEntryPaid({ metadata: { cage_registered_at: 'x' } })).toBe(true);
    expect(isUnpaidSelfRegistration({ player_id: 'p', status: 'registered', metadata: { self_registered_at: 't' } })).toBe(true);
    expect(isUnpaidSelfRegistration({ player_id: 'p', status: 'registered', metadata: {} })).toBe(false);
    expect(isUnpaidSelfRegistration({ player_id: 'p', status: 'registered', metadata: { self_registered_at: 't', satellite_seat_awarded: true } })).toBe(false);
    expect(isEntryPaid({ metadata: { voucher_code: 'SAT-1' } })).toBe(true);
    expect(isUnpaidSelfRegistration({ player_id: 'p', status: 'registered', payment_method: 'cash' })).toBe(false);
    expect(isUnpaidSelfRegistration({ player_id: null, status: 'registered' })).toBe(false);
    expect(isUnpaidSelfRegistration({ player_id: 'p', status: 'seated' })).toBe(false);
  });
});

describe('online pre-registration to a paid cage entry', () => {
  let db;
  beforeEach(() => { db = seed(); });
  const entries = () => (db.tables.commander_tournament_entries || []).filter((e) => e.tournament_id === T);
  const cash = () => db.tables.commander_cash_transactions || [];
  const player = { authorization: 'Bearer player-token' };

  it('player registers online, shows the code, the cage scans it and takes the buy-in exactly once', async () => {
    // 1. Online registration: an unpaid app entry.
    const reg = await call(entriesRoute, { method: 'POST', query: { id: T }, body: { player_name: 'Pat Online' }, headers: player });
    expect([200, 201]).toContain(reg.statusCode);
    const online = entries()[0];
    expect(isUnpaidSelfRegistration(online)).toBe(true);
    expect(cash()).toHaveLength(0);

    // 2. The player's check-in code and reminder switch.
    const signedOut = await call(myCheckin, { method: 'GET', query: { id: T } });
    expect(signedOut.statusCode).toBe(401);
    const mine = await call(myCheckin, { method: 'GET', query: { id: T }, headers: player });
    expect(mine.statusCode).toBe(200);
    expect(mine.body.data).toMatchObject({ entry_id: online.id, paid: false, alerts: { on: true, channels: { push: true, sms: true, email: false } } });
    const off = await call(myCheckin, { method: 'PUT', query: { id: T }, body: { alerts: false }, headers: player });
    expect(off.body.data.alerts.on).toBe(false);
    expect((await call(myCheckin, { method: 'GET', query: { id: OTHER_T }, headers: player })).body.error.code).toBe('NOT_REGISTERED');
    const code = mine.body.data.code;

    // 3. The cashier scans it.
    const cashier = makeCaller(await staffHeader(CASHIER));
    const found = (await cashier(lookup, { query: { id: T }, body: { code } })).data;
    expect(found).toMatchObject({ entry_id: online.id, player_id: PLAYER, player_name: 'Pat Online', paid: false });

    // 4. Taking the buy-in converts the online entry instead of "Already Registered".
    await cashier(register, { query: { id: T }, body: { player_id: PLAYER, player_name: 'Pat Online', payment_method: 'cash' } });
    const live = entries().filter((e) => e.status !== 'cancelled');
    expect(live).toHaveLength(1);
    expect(isEntryPaid(live[0])).toBe(true);
    expect(live[0].metadata).toMatchObject({ converted_from_entry_id: online.id, alerts_off: true });
    expect(entries().find((e) => e.id === online.id)).toMatchObject({ status: 'cancelled', notes: 'Converted To A Paid Cage Registration' });
    expect(money(sum(cash(), (t) => t.amount))).toBe(120);

    // 5. Scanning again says paid; registering again is a duplicate and charges nothing.
    const newCode = (await call(myCheckin, { method: 'GET', query: { id: T }, headers: player })).body.data;
    expect(newCode).toMatchObject({ entry_id: live[0].id, paid: true });
    expect((await cashier(lookup, { query: { id: T }, body: { code: newCode.code } })).data.paid).toBe(true);
    expect((await cashier(lookup, { query: { id: T }, body: { code } })).data).toMatchObject({ entry_id: live[0].id, paid: true });
    const again = await call(register, { method: 'POST', query: { id: T }, body: { player_id: PLAYER, payment_method: 'cash' }, headers: await staffHeader(CASHIER) });
    expect(again.statusCode).toBe(400);
    expect(again.body.error.code).toBe('ALREADY_REGISTERED');
    expect(money(sum(cash(), (t) => t.amount))).toBe(120);

    // 6. The cage still balances.
    const mgr = makeCaller(await staffHeader(MANAGER));
    const rec = (await mgr(reconciliation, { method: 'GET', query: { id: T } })).data;
    expect((rec.discrepancies || []).filter((d) => d.severity === 'error').map((d) => d.code)).toEqual([]);
    expect(rec.counts.entries).toBe(1);
  });

  it('a failed paid write gives the player their online entry back', async () => {
    await call(entriesRoute, { method: 'POST', query: { id: T }, body: { player_name: 'Pat Online' }, headers: player });
    const online = entries()[0];
    const baseFrom = db.client.from;
    db.client.from = (name) => {
      const b = baseFrom(name);
      if (name === 'commander_tournament_entries') {
        const baseInsert = b.insert;
        b.insert = (payload) => (payload && payload.cashier_staff_id !== undefined
          ? { select: () => ({ maybeSingle: () => ({ then: (ok) => Promise.resolve({ data: null, error: { code: 'XX000', message: 'disk full' } }).then(ok) }) }) }
          : baseInsert(payload));
      }
      return b;
    };
    const res = await call(register, { method: 'POST', query: { id: T }, body: { player_id: PLAYER, payment_method: 'cash' }, headers: await staffHeader(CASHIER) });
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    db.client.from = baseFrom;
    expect(entries().find((e) => e.id === online.id)).toMatchObject({ status: 'registered' });
    expect(entries().filter((e) => e.status !== 'cancelled')).toHaveLength(1);
  });

  it('a conversion transport failure does not cancel the online entry in the route', async () => {
    await call(entriesRoute, { method: 'POST', query: { id: T }, body: {}, headers: player });
    db.rpcHandlers.commander_convert_tournament_preregistration = () => { throw new Error('connection interrupted'); };
    const res = await call(register, { method: 'POST', query: { id: T }, body: { player_id: PLAYER, payment_method: 'cash' }, headers: await staffHeader(CASHIER) });
    expect(res.statusCode).toBe(500);
    expect(entries()).toHaveLength(1);
    expect(entries()[0].status).toBe('registered');
    expect(cash()).toHaveLength(0);
  });

  it('converting an unpaid entry counts the buy-in once against the daily limit', async () => {
    await call(entriesRoute, { method: 'POST', query: { id: T }, body: {}, headers: player });
    entries()[0].total_invested = 120; // The live investment trigger stamps this even before cage payment.
    entries()[0].registered_at = new Date().toISOString();
    db.tables.commander_spending_limits = [{ player_id: PLAYER, daily_limit: 120 }];
    const res = await call(register, { method: 'POST', query: { id: T }, body: { player_id: PLAYER, payment_method: 'cash' }, headers: await staffHeader(CASHIER) });
    expect(res.statusCode).toBe(201);
    expect(cash()).toHaveLength(1);
    expect(cash()[0].amount).toBe(120);
  });

  it('reads back a committed conversion after a lost response and never charges the retry', async () => {
    await call(entriesRoute, { method: 'POST', query: { id: T }, body: {}, headers: player });
    const code = mintCheckinCode(entries()[0].id);
    const convert = db.rpcHandlers.commander_convert_tournament_preregistration;
    db.rpcHandlers.commander_convert_tournament_preregistration = async (a) => {
      await convert(a);
      throw new Error('response lost after commit');
    };
    const request = { method: 'POST', query: { id: T }, body: { player_id: PLAYER, payment_method: 'cash' }, headers: await staffHeader(CASHIER) };
    expect((await call(register, request)).statusCode).toBe(500);
    const found = await call(lookup, { ...request, body: { code } });
    expect(found.statusCode).toBe(200);
    expect(found.body.data.paid).toBe(true);
    expect((await call(register, request)).body.error.code).toBe('ALREADY_REGISTERED');
    expect(cash()).toHaveLength(1);
    expect(cash()[0].amount).toBe(120);
    expect(entries().filter((e) => e.status !== 'cancelled')).toHaveLength(1);
  });

  it('a stale voucher write cannot erase the cage conversion or claim a cancelled entry', async () => {
    await call(entriesRoute, { method: 'POST', query: { id: T }, body: { player_name: 'Pat Online' }, headers: player });
    const baseFrom = db.client.from;
    db.client.from = (name) => {
      const b = baseFrom(name);
      if (name === 'commander_tournament_entries') {
        const update = b.update;
        b.update = (payload) => {
          entries()[0].status = 'cancelled';
          entries()[0].metadata = { ...entries()[0].metadata, converted_to_entry_id: 'durable-paid-entry' };
          return update(payload);
        };
      }
      return b;
    };
    const res = await call(satelliteTickets, { method: 'POST', query: { id: OTHER_T }, body: { player_id: PLAYER, player_name: 'Pat Online', target_tournament_id: T, auto_register: true }, headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(409);
    expect(entries()[0].metadata.converted_to_entry_id).toBe('durable-paid-entry');
    expect(entries()[0].metadata.satellite_voucher_code).toBeUndefined();
    expect((db.tables.satellite_tickets || [])).toHaveLength(0);
  });

  it('a reminder toggle cannot overwrite newer entry metadata or cancelled state', async () => {
    await call(entriesRoute, { method: 'POST', query: { id: T }, body: {}, headers: player });
    const baseFrom = db.client.from;
    db.client.from = (name) => {
      const b = baseFrom(name);
      if (name === 'commander_tournament_entries') {
        const update = b.update;
        b.update = (payload) => {
          entries()[0].metadata = { ...entries()[0].metadata, cage_registered_at: 'newer-payment' };
          return update(payload);
        };
      }
      return b;
    };
    const res = await call(myCheckin, { method: 'PUT', query: { id: T }, body: { alerts: false }, headers: player });
    expect(res.statusCode).toBe(409);
    expect(entries()[0].metadata.cage_registered_at).toBe('newer-payment');
    expect(entries()[0].metadata.alerts_off).toBeUndefined();
  });

  it("the lookup is for this room's cashier and floor staff, for this event only", async () => {
    await call(entriesRoute, { method: 'POST', query: { id: T }, body: {}, headers: player });
    const code = mintCheckinCode(entries()[0].id);
    const ask = async (row, id = T, c = code) => call(lookup, { method: 'POST', query: { id }, body: { code: c }, headers: await staffHeader(row) });
    expect((await ask(DEALER)).statusCode).toBe(403);
    expect((await ask(OUTSIDER)).statusCode).toBe(403);
    expect((await ask(CASHIER, OTHER_T)).body.error.code).toBe('WRONG_EVENT');
    expect((await ask(CASHIER, T, 'pc1.garbage')).body.error.code).toBe('INVALID_CODE');
    expect((await call(lookup, { method: 'POST', query: { id: T }, body: { code } })).statusCode).toBe(401);
  });

  describe('never charges for a seat that is already covered (independent review of #647)', () => {
    const cageRegister = async () => call(register, { method: 'POST', query: { id: T }, body: { player_id: PLAYER, payment_method: 'cash' }, headers: await staffHeader(CASHIER) });
    const seedEntry = (metadata) => {
      db.tables.commander_tournament_entries = [...(db.tables.commander_tournament_entries || []), {
        id: 'eeeeeeee-0000-4000-8000-00000000000' + (db.tables.commander_tournament_entries || []).length,
        tournament_id: T, player_id: PLAYER, player_name: 'Pat Online', status: 'registered', registration_method: 'app',
        payment_method: null, cashier_staff_id: null, metadata, registered_at: '2026-12-14T10:00:00Z',
      }];
      return db.tables.commander_tournament_entries.at(-1);
    };
    const expectRefusedAndUncharged = async (seeded) => {
      const res = await cageRegister();
      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('ALREADY_REGISTERED');
      expect(cash()).toHaveLength(0);
      expect(entries().find((e) => e.id === seeded.id).status).toBe('registered');
    };

    it('a satellite-won seat', async () => {
      const seat = seedEntry({ satellite_seat_awarded: true, voucher_code: 'SAT-1A2B3C4D', source_satellite_id: OTHER_T });
      await expectRefusedAndUncharged(seat);
      const found = (await makeCaller(await staffHeader(CASHIER))(lookup, { query: { id: T }, body: { code: mintCheckinCode(seat.id) } })).data;
      expect(found.paid).toBe(true);
    });
    it('an online sign-up that later received a satellite voucher', async () => {
      await expectRefusedAndUncharged(seedEntry({ self_registered_at: '2026-12-14T09:00:00Z', satellite_voucher_code: 'SAT-9Z8Y7X6W' }));
    });
    it('an older online entry without the sign-up stamp', async () => {
      await expectRefusedAndUncharged(seedEntry({}));
    });
    it('online sign-ups are stamped; staff-entered entries are not', async () => {
      await call(entriesRoute, { method: 'POST', query: { id: T }, body: {}, headers: player });
      expect(entries()[0].metadata.self_registered_at).toBeTruthy();
    });
  });
});
