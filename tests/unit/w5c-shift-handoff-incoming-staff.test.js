/**
 * Security wave 5 (2026-12-09), /api/shift-handoff: the incoming staff member
 * was taken from the request. Creating a handoff stored any incoming_staff_id
 * (another room's staff member, a removed one, anything); acknowledging with
 * no PIN recorded whatever id and name the caller sent. The incoming id must
 * now be active staff of this room (name from that row), and an
 * acknowledgement without a PIN is recorded as the session's own staff member.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: W5C_HANDOFF=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: handoff } = await import(process.env.W5C_HANDOFF || '../../pages/api/shift-handoff.js');

const FLOOR_A = staffRow('floor-a', 12, 'floor', { display_name: 'Alice Floor', pin: '4821' });
const FLOOR_A2 = staffRow('floor-a2', 12, 'floor', { display_name: 'Ana Second', pin: '7314' });
const GONE_A = staffRow('floor-gone', 12, 'floor', { display_name: 'Removed Person', is_active: false });
const FLOOR_B = staffRow('floor-b', 34, 'floor', { display_name: 'Bob Otherroom' });

beforeEach(() => {
  harness.reset({
    commander_staff: [FLOOR_A, FLOOR_A2, GONE_A, FLOOR_B],
    commander_venue_settings: [],
    commander_shift_handoffs: [{ id: 'ho-1', venue_id: 12, status: 'pending', outgoing_staff_id: 'floor-out', outgoing_staff_name: 'Outgoing Ollie' }],
  });
  installPinLimiter(harness.db);
});

const handoffs = () => harness.db.tables.commander_shift_handoffs;
const create = async (extra) => call(handoff, {
  method: 'POST',
  headers: await staffHeader(FLOOR_A),
  body: { venue_id: 12, staff_name: 'Alice Floor', notes: 'Table 4 short a dealer', ...extra },
});
const ack = async (body) => call(handoff, { method: 'PATCH', headers: await staffHeader(FLOOR_A), body: { handoff_id: 'ho-1', ...body } });

describe('POST /api/shift-handoff incoming staff', () => {
  it('restricted: another room\'s staff member cannot be named as incoming', async () => {
    const res = await create({ incoming_staff_id: 'floor-b', incoming_staff_name: 'Bob Otherroom' });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INCOMING_STAFF');
    expect(handoffs()).toHaveLength(1);
  });

  it('restricted: an inactive or unknown staff id cannot be named', async () => {
    expect((await create({ incoming_staff_id: 'floor-gone' })).statusCode).toBe(400);
    expect((await create({ incoming_staff_id: 'no-such-staff' })).statusCode).toBe(400);
    expect(handoffs()).toHaveLength(1);
  });

  it('legitimate: an active colleague of this room is stored with the name from their row', async () => {
    const res = await create({ incoming_staff_id: 'floor-a2', incoming_staff_name: 'Somebody Else' });
    expect(res.statusCode).toBe(201);
    const row = handoffs()[1];
    expect(row.incoming_staff_id).toBe('floor-a2');
    expect(row.incoming_staff_name).toBe('Ana Second');
  });

  it('legitimate: a free-text incoming name with no id still works', async () => {
    const res = await create({ incoming_staff_name: 'Night Floor' });
    expect(res.statusCode).toBe(201);
    expect(handoffs()[1].incoming_staff_name).toBe('Night Floor');
    expect(handoffs()[1].incoming_staff_id).toBeUndefined();
  });
});

it('preserves the entire shift at peak load without counting another room', async () => {
  const rows = (count, fields) => Array.from({ length: count }, (_, id) => ({ id, venue_id: 12, ...fields }));
  Object.assign(harness.db.tables, {
    commander_waitlist: [...rows(1000, { status: 'waiting' }), { id: 1001, venue_id: 34, status: 'waiting' }],
    commander_tables: rows(100, { status: 'in_use' }),
    commander_games: rows(100, { status: 'running', current_players: 8 }),
    commander_floor_calls: rows(51, { status: 'pending' }),
    commander_incidents: rows(501, { incident_status: 'open' }),
  });
  const response = await create({ incoming_staff_id: 'floor-a2' });
  expect(response.statusCode).toBe(201);
  const saved = handoffs()[1];
  expect(saved).toMatchObject({ waitlist_count: 1000, open_tables_count: 100, active_players_count: 800, open_incidents_count: 501 });
  expect(saved.table_snapshot.pending_floor_calls).toHaveLength(51);
  expect(saved.table_snapshot.open_incidents).toHaveLength(501);
});

describe('PATCH /api/shift-handoff acknowledgement', () => {
  it('restricted: without a PIN the caller cannot acknowledge as another staff member', async () => {
    const res = await ack({ incoming_staff_id: 'floor-b', staff_name: 'Bob Otherroom' });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('PIN_REQUIRED');
    expect(handoffs()[0].status).toBe('pending');
  });

  it('restricted: without a PIN a chosen name is not recorded; the session is', async () => {
    const res = await ack({ staff_name: 'The Owner' });
    expect(res.statusCode).toBe(200);
    expect(handoffs()[0].incoming_staff_id).toBe('floor-a');
    expect(handoffs()[0].incoming_staff_name).toBe('Alice Floor');
  });

  it('legitimate: a PIN counter-signature records the PIN holder', async () => {
    const res = await ack({ pin_code: '7314', staff_name: 'Alice Floor' });
    expect(res.statusCode).toBe(200);
    expect(handoffs()[0].incoming_staff_id).toBe('floor-a2');
    expect(handoffs()[0].incoming_staff_name).toBe('Ana Second');
  });
});

it('captures the recorded bank, all pages, paid promotions and only this club’s card minutes', async () => {
  const date = new Date();
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' }).format(date);
  harness.db.tables.commander_venue_settings = [{ venue_id: 12, desk_customization: { tc_config: { last_open_day: { business_date: day, opening_bank: 1000 } } } }];
  harness.db.tables.commander_cash_transactions = Array.from({ length: 505 }, (_, id) => ({
    id, venue_id: 12, type: 'buy_in', amount: 1, created_at: date.toISOString(),
  }));
  harness.db.tables.commander_cash_transactions.push({ id: 505, venue_id: 12, type: 'cash_out', notes: '[PROMO PAYOUT] prize', amount: 5, created_at: date.toISOString() });
  harness.db.tables.commander_members = [{id: 1, venue_id: 12, time_balance_minutes: 60}, {id: 2, venue_id: 34, time_balance_minutes: 30}];
  const res = await create({ cash_drawer_count: 1498, device_pending_count: 2 });
  expect(res.statusCode).toBe(201);
  expect(handoffs()[1].table_snapshot.cage_snapshot).toMatchObject({
    opening_bank: 1000, cash_in: 505, expected_cash_drawer: 1500, promo_payout_cash: 5,
    cash_variance: -2, outstanding_card_minutes: 60, device_pending_count: 2,
  });
});
it('does not save a partial handoff when a source fails', async () => {
  harness.db.failTables.commander_cash_transactions = true;
  expect((await create({})).statusCode).toBe(500);
  expect(handoffs()).toHaveLength(1);
});
