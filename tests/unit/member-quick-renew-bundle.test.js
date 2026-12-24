/**
 * Roadmap item 3 (2026-12-13): Inline 1-Tap Returning Member Renewal and
 * Combined Membership + Seat Time / Tournament Entry checkout.
 *
 * Route tests run the REAL handlers against the in-memory database; the money
 * itself (atomicity, replay, concurrent double submit, drawer parity) is proven
 * against real PostgreSQL in scripts/ci/test-member-bundle-checkout.sh.
 */
import { liveTournamentRows } from '../../src/lib/commander/liveTournaments';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { waiverVersionFor } from '../../src/lib/commander/clubWaiver';
import { DEFAULT_WAIVER_SUMMARY } from '../../src/lib/commander/prefillWaiver';

const V3 = waiverVersionFor('v3', DEFAULT_WAIVER_SUMMARY);

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async () => null),
  logAction: vi.fn(async () => null),
  AuditActions: {},
}));

const audit = await import('../../src/lib/commander/audit');
const { default: enrollHandler } = await import('../../pages/api/members/enroll.js');
const { default: quickRenewHandler } = await import('../../pages/api/members/quick-renew.js');
const { _resetStaffSecondFactorPolicyCacheForTests } = await import('../../src/lib/commander/auth.js');
const bundle = await import('../../src/lib/commander/memberBundle.js');
const { buildBundleReceiptTx, buildBundleEntryTicket } = await import('../../src/lib/commander/memberBundleReceipts.js');
const { buildThermalReceiptHtml, buildCashierThermalPayload } = await import('../../src/components/commander/cashier/cashierUtils.js');

const VENUE_ID = 2013;
const CASHIER = staffRow('cashier-2013', VENUE_ID, 'cashier', { pin: '4321', display_name: 'Alice Cashier' });
const DEALER = staffRow('dealer-2013', VENUE_ID, 'dealer', { pin: '5555', display_name: 'Bob Dealer' });
const PLAN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MEMBER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const TOURNEY_OPEN = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const TOURNEY_CLOSED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';

function seed(extra = {}) {
  const db = harness.reset({
    commander_staff: [CASHIER, DEALER],
    poker_venues: [{ id: VENUE_ID, name: 'Club Bundle', timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: VENUE_ID, room_open: true, desk_customization: { id_security: { waiver_version: 'v3' } } }],
    commander_membership_plans: [{ id: PLAN_ID, venue_id: VENUE_ID, tier: 'monthly', name: 'Monthly', price_monthly: 25, is_active: true }],
    commander_members: [{
      id: MEMBER_ID, venue_id: VENUE_ID, first_name: 'Rita', last_name: 'Return', member_number: 'CB-00007',
      membership_status: 'expired', membership_tier: 'monthly', membership_expires: '2026-10-01T00:00:00Z',
      id_number: 'R123-4567', id_state: 'IL', id_expiry: '2030-01-01', waiver_version: V3,
    }],
    commander_cash_transactions: [],
    commander_member_invites: [],
    staff_second_factor_policy: [],
    commander_tournaments: [
      { id: TOURNEY_OPEN, venue_id: VENUE_ID, name: 'Nightly Deep Stack', status: 'registration', buyin_amount: 100, buyin_fee: 20, starting_chips: 20000, settings: {} },
      { id: TOURNEY_CLOSED, venue_id: VENUE_ID, name: 'Finished', status: 'completed', buyin_amount: 100, buyin_fee: 20, starting_chips: 20000, settings: {} },
    ],
    commander_tournament_entries: [],
    commander_spending_limits: [],
    profiles: [],
    ...extra,
  });
  installPinLimiter(db);
  const rpc = [];
  const memberRow = (p) => ({
    id: '99999999-9999-4999-8999-999999999999', venue_id: p.p_venue, ...p.p_member,
    membership_tier: 'monthly', membership_status: 'active', membership_expires: '2027-01-12T00:00:00.000Z',
  });
  const membershipTx = (p) => ({
    id: '88888888-8888-4888-8888-888888888888', venue_id: p.p_venue, type: 'membership', amount: p.p_price,
    payment_method: p.p_method, processed_by: p.p_actor, player_name: `${p.p_member.first_name} ${p.p_member.last_name}`,
  });
  db.rpcHandlers.commander_enroll_member_with_payment = (p) => {
    rpc.push({ name: 'commander_enroll_member_with_payment', p });
    const m = memberRow(p);
    return { data: { member: m, transaction: membershipTx(p), member_id: m.id, plan_name: 'Monthly', expires_at: m.membership_expires, replayed: false }, error: null };
  };
  db.rpcHandlers.commander_enroll_member_bundle = (p) => {
    rpc.push({ name: 'commander_enroll_member_bundle', p });
    const m = memberRow(p);
    const addon = p.p_addon.kind === 'seat_time'
      ? { kind: 'seat_time', minutes: p.p_addon.minutes, balance: p.p_addon.minutes, replayed: false,
        transaction: { id: '77777777-7777-4777-8777-777777777777', type: 'time_purchase', amount: p.p_addon.price, payment_method: p.p_method } }
      : { kind: 'tournament', replayed: false, entry: { id: p.p_operation, tournament_id: p.p_addon.tournament_id, status: 'registered' },
        tournament: { id: p.p_addon.tournament_id, name: 'Nightly Deep Stack', buyin_amount: 100, buyin_fee: 20 },
        transaction: { id: '66666666-6666-4666-8666-666666666666', type: 'buy_in', amount: p.p_addon.price, payment_method: p.p_method } };
    if (addon.entry) addon.entry.metadata = { member_id: m.id };
    return { data: { member: m, transaction: membershipTx(p), member_id: m.id, plan_name: 'Monthly', expires_at: m.membership_expires, bundle: true, addon, replayed: false }, error: null };
  };
  db.rpcHandlers.commander_purchase_membership = (p) => {
    rpc.push({ name: 'commander_purchase_membership', p });
    return { data: { transaction: { id: '55555555-5555-4555-8555-555555555555', type: 'membership', amount: p.p_price, payment_method: p.p_method, player_name: 'Rita Return' },
      member_id: p.p_member, plan_name: 'Monthly', expires_at: '2027-01-12T00:00:00Z',
      membership: { membership_tier: 'monthly', membership_status: 'active', membership_expires: '2027-01-12T00:00:00Z' }, replayed: false }, error: null };
  };
  return { db, rpc };
}

function enrollBody(overrides = {}) {
  return {
    venue_id: VENUE_ID, first_name: 'Nina', last_name: 'New', email: 'nina.new@example.com', phone: '(708) 555-0142',
    date_of_birth: '1990-05-14', id_type: 'drivers_license', id_number: 'N555-1234-9', id_state: 'IL', id_expiry: '2030-05-14',
    waiver_accepted: true, plan_id: PLAN_ID, payment_method: 'cash', amount_collected: 60, staff_pin: '4321', operation_id: OP_ID,
    ...overrides,
  };
}

describe('Bundle helpers', () => {
  it('validates the bundle request field strictly', () => {
    expect(bundle.parseBundleAddon(undefined)).toEqual({ ok: true, value: null });
    expect(bundle.parseBundleAddon({ kind: 'seat_time', minutes: 180, price: 30 }).value).toEqual({ kind: 'seat_time', minutes: 180, price: 30 });
    expect(bundle.parseBundleAddon({ kind: 'tournament', tournament_id: TOURNEY_OPEN, price: '120' }).value).toEqual({ kind: 'tournament', tournament_id: TOURNEY_OPEN, price: 120 });
    for (const bad of [{ kind: 'dinner', price: 5 }, { kind: 'seat_time', minutes: 1.5, price: 5 }, { kind: 'seat_time', minutes: 60, price: 0 },
      { kind: 'seat_time', minutes: 60, price: 12.345 }, { kind: 'tournament', tournament_id: 'nope', price: 10 }, [], 'x']) {
      expect(bundle.parseBundleAddon(bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(bundle.bundleAmountDue(25, { price: 30 })).toBe(55);
    expect(bundle.bundleAmountDue(25, null)).toBe(25);
    expect(bundle.toBundleAddonRequest({ kind: 'seat_time', minutes: 60, price: 12, label: '1 Hour' })).toEqual({ kind: 'seat_time', minutes: 60, price: 12 });
  });

  it('offers only the seat-time packages the database price check accepts', () => {
    expect(bundle.bundleSeatTimeOptions({ rate: 12, packages: [{ hours: 3, price: 30 }, { hours: 10, price: 90, name: 'Ten Pack' }] }))
      .toEqual([
        { key: 'hourly-60', label: '1 Hour', minutes: 60, price: 12 },
        { key: 'pkg-0-180', label: '3 Hr Pack', minutes: 180, price: 30 },
        { key: 'pkg-1-600', label: 'Ten Pack', minutes: 600, price: 90 },
      ]);
    expect(bundle.bundleSeatTimeOptions({ rate: 15, packages: [] }).map((o) => [o.minutes, o.price]))
      .toEqual([[60, 15], [120, 30], [180, 45], [240, 60], [300, 75], [1200, 300]]);
    expect(bundle.bundleSeatTimeOptions({ rate: 0, packages: [] })).toEqual([]);
  });

  it('lists only open, paid tournaments', () => {
    const day = { dayStart: Date.now() - 6 * 3600e3, dayEnd: Date.now() + 18 * 3600e3 };
    const today = new Date().toISOString();
    const list = bundle.bundleOpenTournaments(liveTournamentRows([
      { id: 'a', status: 'registration', buyin_amount: 100, buyin_fee: 20 },
      { id: 'b', status: 'completed', buyin_amount: 100 },
      { id: 'c', status: 'running', late_reg_open: false, buyin_amount: 100 },
      { id: 'd', status: 'scheduled', buyin_amount: 0, buyin_fee: 0 },
    ].map((t) => ({ scheduled_start: today, ...t })), new Map(), day));
    expect(list.map((t) => t.id)).toEqual(['a']);
  });

  it('asks for an ID re-scan only when the ID expired or the waiver version changed', () => {
    const sec = { waiver_version: 'v3' };
    const today = '2026-12-13';
    expect(bundle.quickRenewCompliance({ member: { id_expiry: '2030-01-01', waiver_version: 'v3' }, idSecurity: sec, todayKey: today }).needs_rescan).toBe(false);
    expect(bundle.quickRenewCompliance({ member: { id_expiry: '2026-12-12', waiver_version: 'v3' }, idSecurity: sec, todayKey: today }))
      .toMatchObject({ needs_rescan: true, id_expired: true, waiver_outdated: false });
    expect(bundle.quickRenewCompliance({ member: { id_expiry: '2030-01-01', waiver_version: 'v2' }, idSecurity: sec, todayKey: today }))
      .toMatchObject({ needs_rescan: true, id_expired: false, waiver_outdated: true, waiver_version: 'v3' });
    expect(bundle.quickRenewCompliance({ member: { id_expiry: '2030-01-01', waiver_version: null }, idSecurity: { ...sec, require_waiver_on_enroll: false }, todayKey: today }).needs_rescan).toBe(false);
  });
});

describe('Combined receipt', () => {
  it('prints one receipt for the one payment, itemised as the drawer records it', () => {
    const base = { id: 'tx-1', type: 'membership', amount: 25, payment_method: 'cash', player_name: 'Nina New', amount_collected: 60, change_due: 5 };
    const tx = buildBundleReceiptTx(base, { kind: 'seat_time', amount: 30, membership_amount: 25, minutes: 180, balance_minutes: 180 }, { planName: 'Monthly', expires: 'Jan 12, 2027', seatLabel: '3 Hr Pack' });
    expect(tx.amount).toBe(55);
    expect(tx.line_items.map((i) => [i.label, i.amount])).toEqual([['Membership - Monthly', 25], ['Seat Time - 3 Hr Pack', 30]]);
    const html = buildThermalReceiptHtml(tx, { venueName: 'Club Bundle' });
    expect(html).toContain('MEMBERSHIP BUNDLE');
    expect(html).toContain('Membership - Monthly');
    expect(html).toContain('Seat Time - 3 Hr Pack');
    expect(html).toContain('$55');
    const thermal = buildCashierThermalPayload(tx, { venueName: 'Club Bundle' });
    expect(thermal.total).toBe('$55');
    expect(thermal.lines.map((l) => l.label)).toEqual(expect.arrayContaining(['Membership - Monthly', 'Seat Time - 3 Hr Pack']));
    // A plain membership receipt is unchanged.
    expect(buildThermalReceiptHtml(base, {})).not.toContain('MEMBERSHIP BUNDLE');
  });

  it('builds the tournament entry ticket the Cashier prints for a cage buy-in', () => {
    const t = buildBundleEntryTicket({ kind: 'tournament', amount: 120, entry: { id: 'abcde-12345' }, tournament: { name: 'Nightly Deep Stack', buyin_amount: 100, buyin_fee: 20, starting_chips: 20000 } },
      { playerName: 'Nina New', memberNumber: 'CB-1', venueName: 'Club Bundle', paymentMethod: 'card' });
    expect(t).toMatchObject({ tournamentName: 'Nightly Deep Stack', buyinAmount: 100, buyinFee: 20, playerName: 'Nina New', buyinMethod: 'CARD', entryId: 'abcde-12345' });
  });
});

describe('POST /api/members/enroll with a bundle', () => {
  beforeEach(() => { _resetStaffSecondFactorPolicyCacheForTests(); vi.mocked(audit.logAction).mockClear(); });

  it('membership + first seat time: one database call, one PIN, total tender, both drawer audits', async () => {
    const { rpc, db } = seed();
    const res = await call(enrollHandler, { method: 'POST', headers: await staffHeader(CASHIER),
      body: enrollBody({ bundle_addon: { kind: 'seat_time', minutes: 180, price: 30 }, amount_collected: 60 }) });
    expect(res.statusCode).toBe(201);
    expect(rpc.map((r) => r.name)).toEqual(['commander_enroll_member_bundle']);
    expect(rpc[0].p.p_addon).toEqual({ kind: 'seat_time', minutes: 180, price: 30 });
    expect(rpc[0].p.p_price).toBe(25);
    expect(rpc[0].p.p_operation).toBe(OP_ID);
    expect(res.body.data.amount_due).toBe(55);
    expect(res.body.data.change_due).toBe(5);
    expect(res.body.data.bundle).toMatchObject({ kind: 'seat_time', amount: 30, membership_amount: 25, minutes: 180, balance_minutes: 180 });
    const actions = vi.mocked(audit.logAction).mock.calls.map((c) => c[0].action);
    expect(actions).toEqual(expect.arrayContaining(['cashier_membership', 'cashier_time_purchase']));
    const membershipAudit = vi.mocked(audit.logAction).mock.calls.find((c) => c[0].action === 'cashier_membership')[1].metadata;
    expect(membershipAudit).toMatchObject({ amount: 25, amountCollected: 30, changeDue: 5, bundle: 'seat_time' });
    // The route itself never writes ledger rows: the database function does.
    expect(db.writes.filter((w) => w.table === 'commander_cash_transactions')).toEqual([]);
  });

  it('refuses tender below membership + add-on before any database write', async () => {
    const { rpc } = seed();
    const res = await call(enrollHandler, { method: 'POST', headers: await staffHeader(CASHIER),
      body: enrollBody({ bundle_addon: { kind: 'seat_time', minutes: 180, price: 30 }, amount_collected: 40 }) });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/Amount Due \(\$55\.00\)/);
    expect(rpc).toEqual([]);
  });

  it('refuses a malformed bundle', async () => {
    const { rpc } = seed();
    const res = await call(enrollHandler, { method: 'POST', headers: await staffHeader(CASHIER),
      body: enrollBody({ bundle_addon: { kind: 'seat_time', minutes: 180, price: -1 } }) });
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('INVALID_BUNDLE');
    expect(rpc).toEqual([]);
  });

  it('membership + open tournament entry runs the cage registration gates, then one atomic call, and no separate buy-in row', async () => {
    const { rpc, db } = seed();
    const res = await call(enrollHandler, { method: 'POST', headers: await staffHeader(CASHIER),
      body: enrollBody({ bundle_addon: { kind: 'tournament', tournament_id: TOURNEY_OPEN, price: 120 }, amount_collected: 145 }) });
    expect(res.statusCode).toBe(201);
    expect(rpc.map((r) => r.name)).toEqual(['commander_enroll_member_bundle']);
    expect(rpc[0].p.p_addon).toEqual({ kind: 'tournament', tournament_id: TOURNEY_OPEN, price: 120,
      judged: { status: 'registration', current_level: null, late_registration_levels: null, late_reg_open: null } });
    expect(res.body.data.bundle).toMatchObject({ kind: 'tournament', amount: 120, membership_amount: 25 });
    expect(res.body.data.bundle.entry.id).toBe(OP_ID);
    expect(db.writes.filter((w) => w.table === 'commander_cash_transactions')).toEqual([]);
    expect(db.writes.filter((w) => w.table === 'commander_tournament_entries' && w.op === 'insert')).toEqual([]);
  });

  it('a closed tournament is refused by the registration gates and nothing is charged', async () => {
    const { rpc } = seed();
    const res = await call(enrollHandler, { method: 'POST', headers: await staffHeader(CASHIER),
      body: enrollBody({ bundle_addon: { kind: 'tournament', tournament_id: TOURNEY_CLOSED, price: 120 }, amount_collected: 145 }) });
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('REGISTRATION_CLOSED');
    expect(rpc).toEqual([]);
  });

  it('a database refusal of the bundle is reported and nothing else is written', async () => {
    const { rpc, db } = seed();
    db.rpcHandlers.commander_enroll_member_bundle = (p) => { rpc.push({ name: 'bundle', p }); return { data: null, error: { code: '22023', message: 'Tournament Is Full' } }; };
    const res = await call(enrollHandler, { method: 'POST', headers: await staffHeader(CASHIER),
      body: enrollBody({ bundle_addon: { kind: 'tournament', tournament_id: TOURNEY_OPEN, price: 120 }, amount_collected: 145 }) });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toBe('Tournament Is Full');
    expect(db.writes.filter((w) => ['commander_cash_transactions', 'commander_tournament_entries', 'commander_members'].includes(w.table))).toEqual([]);
  });

  const bundled = async (over = {}, addon = { kind: 'tournament', tournament_id: TOURNEY_OPEN, price: 120 }) => call(enrollHandler, {
    method: 'POST', headers: await staffHeader(CASHIER), body: enrollBody({ bundle_addon: addon, amount_collected: 145, ...over }),
  });
  const PLAYER = '12121212-1212-4212-8212-121212121212';
  const linked = [{ id: PLAYER, username: 'nina', email: 'nina.new@example.com', display_name: 'Nina' }];

  it('names the clock late registration was judged on, and takes a paused event', async () => {
    const { rpc, db } = seed();
    Object.assign(db.tables.commander_tournaments[0], { status: 'paused', current_level: 3, late_registration_levels: 6, blind_structure: [] });
    const res = await bundled();
    expect(res.statusCode).toBe(201);
    expect(rpc[0].p.p_addon.judged).toEqual({ status: 'paused', current_level: 3, late_registration_levels: 6, late_reg_open: null });
  });

  it('refuses once the playing level is past late registration', async () => {
    const { rpc, db } = seed();
    Object.assign(db.tables.commander_tournaments[0], { status: 'running', current_level: 8, late_registration_levels: 6, blind_structure: [] });
    const res = await bundled();
    expect(res.body.code).toBe('LATE_REG_CLOSED');
    expect(rpc).toEqual([]);
  });

  it('never passes a waiting alternate and never sells an alternate place', async () => {
    const { rpc, db } = seed();
    db.tables.commander_tournament_entries.push({ id: 'w1', tournament_id: TOURNEY_OPEN, status: 'alternate', player_name: 'First', registered_at: '2026-12-13T00:00:00Z' });
    const waiting = await bundled();
    expect([waiting.statusCode, waiting.body.error]).toEqual([400, 'Alternates Are Waiting For Seats']);
    expect(rpc).toEqual([]);
  });

  it('a player who registered online is sent to the Cashier, where the entry is converted', async () => {
    const { rpc, db } = seed({ profiles: linked });
    db.tables.commander_tournament_entries.push({ id: 'o1', tournament_id: TOURNEY_OPEN, player_id: PLAYER, status: 'registered', metadata: { self_registered_at: '2026-12-13T00:00:00Z' } });
    const res = await bundled({ user_id: PLAYER });
    expect([res.statusCode, res.body.code]).toEqual([409, 'ONLINE_REGISTRATION_ON_FILE']);
    expect(rpc).toEqual([]);
    expect(db.tables.commander_tournament_entries[0].status).toBe('registered');
  });

  it('a linked player over the daily limit is refused for seat time too', async () => {
    const { rpc } = seed({ profiles: linked, commander_spending_limits: [{ id: 'l1', player_id: PLAYER, daily_limit: 40, enabled: true }] });
    const res = await bundled({ user_id: PLAYER, amount_collected: 55 }, { kind: 'seat_time', minutes: 180, price: 30 });
    expect([res.statusCode, res.body.code]).toEqual([403, 'LIMIT_EXCEEDED']);
    expect(rpc).toEqual([]);
  });

  it('cash on an expired ID is not bundled even with the enrollment override; chips are, and a card never is', async () => {
    const OWNER = staffRow('owner-2013', VENUE_ID, 'owner', { pin: '7777', display_name: 'Olive Owner' });
    const { rpc } = seed({ commander_staff: [CASHIER, DEALER, OWNER] });
    const expired = { id_expiry: '2020-01-01', expired_id_override_pin: '7777' };
    const cash = await bundled(expired);
    expect([cash.statusCode, cash.body.code]).toEqual([409, 'BUNDLE_ID_EXPIRED']);
    expect(rpc).toEqual([]);
    const card = await bundled({ ...expired, payment_method: 'card' });
    expect([card.statusCode, card.body.code]).toEqual([400, 'INVALID_PAYMENT_METHOD']);
    expect(rpc).toEqual([]);
    const chips = await bundled({ ...expired, payment_method: 'chips' });
    expect(chips.statusCode).toBe(201);
  });

  it('a second copy of a sale that already committed seats and awards nothing again', async () => {
    const { db } = seed();
    const sell = db.rpcHandlers.commander_enroll_member_bundle;
    const seats = [];
    db.rpcHandlers.commander_claim_open_seat = (p) => { seats.push(p); return { data: null, error: null }; };
    db.tables.commander_tournaments[0].status = 'running';
    db.rpcHandlers.commander_enroll_member_bundle = (p) => { const out = sell(p); out.data.replayed = true; out.data.addon.replayed = true; return out; };
    const res = await bundled();
    expect(res.statusCode).toBe(200);
    expect(res.body.replayed).toBe(true);
    expect(res.body.data.bundle.entry.id).toBe(OP_ID);
    expect(res.body.data.bundle.warning).toBeUndefined();
    expect(seats).toEqual([]);
  });

  it('says so when the full floor put the paid entry on the alternates list', async () => {
    const { db } = seed();
    const sell = db.rpcHandlers.commander_enroll_member_bundle;
    db.rpcHandlers.commander_enroll_member_bundle = (p) => { const out = sell(p); out.data.replayed = true; out.data.addon.entry.status = 'alternate'; return out; };
    const { bundle: sold } = (await bundled()).body.data;
    expect(sold.is_alternate).toBe(true);
    expect(buildBundleEntryTicket(sold, { playerName: 'Nina New' }).isAlternate).toBe(true);
  });

  it('one live entry per player: the database refusal reads as Already Registered', async () => {
    const { db } = seed();
    db.rpcHandlers.commander_enroll_member_bundle = () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_commander_entries_live_player"' } });
    const res = await bundled();
    expect([res.statusCode, res.body.code]).toEqual([409, 'ALREADY_REGISTERED']);
  });

  it('without a bundle the enrollment call is unchanged', async () => {
    const { rpc } = seed();
    const res = await call(enrollHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: enrollBody({ amount_collected: 25 }) });
    expect(res.statusCode).toBe(201);
    expect(rpc.map((r) => r.name)).toEqual(['commander_enroll_member_with_payment']);
    expect(rpc[0].p).not.toHaveProperty('p_addon');
    expect(res.body.data.amount_due).toBe(25);
    expect(res.body.data.bundle).toBeUndefined();
  });
});

describe('POST /api/members/quick-renew', () => {
  beforeEach(() => { _resetStaffSecondFactorPolicyCacheForTests(); vi.mocked(audit.logAction).mockClear(); });

  const renewBody = (o = {}) => ({ venue_id: VENUE_ID, member_id: MEMBER_ID, action: 'renew', plan_id: PLAN_ID, price: 25,
    payment_method: 'cash', amount_collected: 30, staff_pin: '4321', operation_id: OP_ID, ...o });

  it('check: current ID and waiver need no re-scan', async () => {
    seed();
    const res = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: { venue_id: VENUE_ID, member_id: MEMBER_ID, action: 'check' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ needs_rescan: false, id_expired: false, waiver_outdated: false, waiver_version: V3 });
  });

  it('renews through the Cashier money path with the PIN staff as the actor', async () => {
    const { rpc } = seed();
    const res = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody() });
    expect(res.statusCode).toBe(201);
    expect(rpc).toHaveLength(1);
    expect(rpc[0].name).toBe('commander_purchase_membership');
    expect(rpc[0].p).toMatchObject({ p_venue: VENUE_ID, p_member: MEMBER_ID, p_plan: PLAN_ID, p_price: 25, p_method: 'cash', p_actor: CASHIER.id, p_operation: OP_ID });
    expect(Object.keys(rpc[0].p).sort()).toEqual(['p_actor', 'p_actor_name', 'p_apply_credit', 'p_day', 'p_member', 'p_method', 'p_operation', 'p_plan', 'p_price', 'p_timezone', 'p_venue']);
    expect(res.body.data).toMatchObject({ amount_due: 25, amount_collected: 30, change_due: 5, cashier_name: 'Alice Cashier' });
    expect(vi.mocked(audit.logAction).mock.calls[0][0]).toEqual({ action: 'cashier_membership', category: 'cashier' });
  });

  it('a self-excluded or over-limit member is not sold a renewal', async () => {
    const { rpc, db } = seed({ commander_self_exclusions: [{ id: 'x1', venue_id: VENUE_ID, member_id: MEMBER_ID, player_id: null, exclusion_type: 'self_exclusion', exclusion_status: 'active', scope: 'venue', expires_at: null, lifted_at: null }] });
    const post = async () => call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody() });
    expect(await post()).toMatchObject({ statusCode: 403, body: { code: 'SELF_EXCLUDED', not_posted: true } });
    db.tables.commander_self_exclusions = [];
    db.tables.commander_spending_limits.push({ id: 'l1', member_id: MEMBER_ID, player_id: MEMBER_ID, daily_limit: 20, enabled: true });
    expect(await post()).toMatchObject({ statusCode: 403, body: { code: 'LIMIT_EXCEEDED', not_posted: true } });
    expect(rpc).toEqual([]);
  });

  it('a renewal already on the ledger is answered, not judged again, and never called not posted', async () => {
    const { rpc, db } = seed();
    db.tables.commander_cash_transactions.push({ id: 't1', venue_id: VENUE_ID, idempotency_key: `cashier:${VENUE_ID}:membership_${OP_ID}`, type: 'membership', amount: 25 });
    db.tables.commander_members[0].id_expiry = '2020-01-01';
    db.tables.commander_spending_limits.push({ id: 'l1', member_id: MEMBER_ID, player_id: MEMBER_ID, daily_limit: 20, enabled: true });
    const ok = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody() });
    expect(ok.statusCode).toBeLessThan(300);
    expect(rpc).toHaveLength(1);
    const wrongPin = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody({ staff_pin: '9999' }) });
    expect(wrongPin.statusCode).toBe(401);
    expect(wrongPin.body.not_posted).toBeUndefined();
  });

  it('pays the referral and announces the renewal like the Cashier', async () => {
    const { db } = seed();
    const referrals = [];
    db.rpcHandlers.commander_reward_award_referral = (p) => { referrals.push(p); return { data: { awarded: false }, error: null }; };
    await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody() });
    expect(referrals).toEqual([{ p_venue: VENUE_ID, p_member: MEMBER_ID }]);
    expect(readFileSync(new URL('../../pages/api/cashier.js', import.meta.url), 'utf8')).toContain('await afterMembershipSale(getSupabase(), saved, data)');
  });

  it('a re-scan that saved no row stops the sale', () => {
    expect(readFileSync(new URL('../../pages/api/members/quick-renew.js', import.meta.url), 'utf8')).toMatch(/if \(patchErr \|\| !patched\)/);
  });

  it('a wrong PIN or a non-cage PIN posts nothing', async () => {
    const { rpc } = seed();
    const wrong = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody({ staff_pin: '9999' }) });
    expect(wrong.statusCode).toBe(401);
    const dealer = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody({ staff_pin: '5555' }) });
    expect(dealer.statusCode).toBe(403);
    expect(rpc).toEqual([]);
  });

  it('an expired ID on file requires a current re-scan, saved before payment', async () => {
    const { rpc, db } = seed();
    db.tables.commander_members[0].id_expiry = '2025-01-01';
    const check = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: { venue_id: VENUE_ID, member_id: MEMBER_ID, action: 'check' } });
    expect(check.body.data).toMatchObject({ needs_rescan: true, id_expired: true });
    const noScan = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody() });
    expect(noScan.statusCode).toBe(409);
    expect(noScan.body.code).toBe('RESCAN_REQUIRED');
    const expiredScan = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody({ rescan: { id_number: 'R123-4567', id_expiry: '2025-06-01' } }) });
    expect(expiredScan.body.code).toBe('SCANNED_ID_EXPIRED');
    const otherId = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody({ rescan: { id_number: 'Z999-0000', id_expiry: '2031-06-01' } }) });
    expect(otherId.body.code).toBe('SCANNED_ID_MISMATCH');
    expect(rpc).toEqual([]);
    const ok = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody({ rescan: { id_number: 'r1234567', id_state: 'IL', id_expiry: '2031-06-01' } }) });
    expect(ok.statusCode).toBe(201);
    expect(db.tables.commander_members[0].id_expiry).toBe('2031-06-01');
    expect(rpc).toHaveLength(1);
  });

  it('a changed waiver version requires a re-scan and acceptance of the current waiver', async () => {
    const { rpc, db } = seed();
    db.tables.commander_members[0].waiver_version = 'v2';
    const scan = { id_number: 'R123-4567', id_expiry: '2031-06-01' };
    const notAccepted = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody({ rescan: scan }) });
    expect(notAccepted.body.code).toBe('WAIVER_REQUIRED');
    expect(rpc).toEqual([]);
    const ok = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER),
      body: renewBody({ rescan: scan, waiver_accepted: true, waiver_signer_name: 'Rita Return' }) });
    expect(ok.statusCode).toBe(201);
    expect(db.tables.commander_members[0]).toMatchObject({ waiver_version: V3, waiver_signer_name: 'Rita Return' });
  });

  it('refuses a member from another club, comp, and a restricted card', async () => {
    const { rpc, db } = seed();
    const other = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody({ venue_id: 9999 }) });
    expect(other.statusCode).toBe(403);
    const comp = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody({ payment_method: 'comp' }) });
    expect(comp.statusCode).toBe(400);
    db.tables.commander_members[0].membership_status = 'banned';
    const banned = await call(quickRenewHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: renewBody() });
    expect(banned.statusCode).toBe(403);
    expect(rpc).toEqual([]);
  });
});

describe('Bundle choices', () => {
  it('asks for open events only and lists a paused one, and a running one with no hand decision', () => {
    const src = readFileSync(new URL('../../src/components/commander/members/MemberBundleAddon.jsx', import.meta.url), 'utf8');
    // The Cashier's own list, so both desks sell the same events.
    expect(src).toContain('/api/commander/tournaments/live-today?venue_id=');
    const day = { dayStart: Date.now() - 6 * 3600e3, dayEnd: Date.now() + 18 * 3600e3 };
    const open = bundle.bundleOpenTournaments(liveTournamentRows([
      { id: 'p', status: 'paused', buyin_amount: 100 },
      { id: 'r', status: 'running', late_reg_open: null, late_registration_levels: 6, current_level: 2, blind_structure: [], buyin_amount: 100 },
      { id: 'l', status: 'running', late_reg_open: null, late_registration_levels: 2, current_level: 6, blind_structure: [], buyin_amount: 100 },
    ], new Map(), day));
    expect(open.map((t) => t.id)).toEqual(['p', 'r']);
  });
});

describe('Add Member wiring', () => {
  const src = readFileSync(new URL('../../src/components/commander/members/AddMemberModal.jsx', import.meta.url), 'utf8');
  it('Renew Membership opens the inline Quick Renew panel instead of the Cashier', () => {
    expect(src).toContain('setQuickRenewMember(existing)');
    expect(src).toContain('<QuickRenewPanel');
    // The Cashier stays one press away for a promo code or an ID override.
    expect(src).toContain('onOpenCashier={() => handleHandoffNavigation(`/commander/cashier?action=membership&member_id=${encodeURIComponent(existing.id)}`)}');
  });
  it('the payment step offers the bundle and sends it with the enrollment', () => {
    expect(src).toContain('<MemberBundleAddon');
    expect(src).toContain('bundle_addon: toBundleAddonRequest(bundleAddon)');
    expect(src).toContain('buildBundleReceiptTx(');
  });
});
