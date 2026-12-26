/**
 * The answer to a close, an adjusting entry or a handoff can be lost after the
 * server recorded it (2026-12-18). The same press sent again must find its own
 * record, never make a second one, and never be refused for the lock it made.
 * Real handlers, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

const reports = vi.hoisted(() => ({ sent: [] }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/audit', async (original) => ({ ...(await original()), logAudit: vi.fn(async (row) => { harness.db.audits.push(row); }) }));
vi.mock('../../src/lib/commander/scheduledReports', () => ({ sendDailyReportsAfterClose: vi.fn(async (...a) => { reports.sent.push(a[2]); return { sent: 1 }; }) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: closeDay } = await import('../../pages/api/close-day.js');
const { default: handoff } = await import('../../pages/api/shift-handoff.js');

const MANAGER = staffRow('mgr-a', 12, 'manager', { display_name: 'Mia Manager', pin: '4821' });
const SECOND = staffRow('mgr-b', 12, 'manager', { display_name: 'Sam Second', pin: '7314' });
const OTHER_ROOM = staffRow('mgr-c', 34, 'manager', { display_name: 'Otto Otherroom', pin: '4821' });
const KEY = 'a1111111-1111-4111-8111-111111111111';
const OTHER_KEY = 'b2222222-2222-4222-8222-222222222222';
const HANDOFF = 'c3333333-3333-4333-8333-333333333333';
const DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' }).format(new Date());

const T = (name) => harness.db.tables[name] || [];
const closes = () => T('commander_day_closes');
const room = () => T('commander_venue_settings')[0];
const audits = (action) => harness.db.audits.filter((a) => a.action === action);

beforeEach(() => {
  reports.sent = [];
  harness.reset({
    commander_staff: [MANAGER, SECOND, OTHER_ROOM],
    commander_day_closes: [],
    commander_venue_settings: [{ venue_id: 12, room_open: true, updated_at: '2026-01-01T00:00:00Z', desk_customization: { tc_config: { last_open_day: { business_date: DAY, opening_bank: 500 } } } }],
    commander_shift_handoffs: [{ id: HANDOFF, venue_id: 12, status: 'pending', outgoing_staff_id: 'mgr-out', outgoing_staff_name: 'Outgoing Ollie' }],
  });
  harness.db.audits = [];
  harness.db.uniqueKeys = { commander_shift_handoffs: ['id'] };
  installPinLimiter(harness.db);
  // jsonb containment, for the adjustment lookup.
  const from = harness.db.client.from;
  harness.db.client.from = (name) => {
    const q = from(name);
    q.contains = (col, want) => {
      const ids = T(name).filter((r) => (r[col]?.adjustments || []).some((a) => a.id === want.adjustments[0].id)).map((r) => r.id);
      return q.in('id', ids);
    };
    return q;
  };
});

const press = async (body = {}, { key = KEY, staff = MANAGER } = {}) => call(closeDay, {
  method: 'POST', headers: { ...(await staffHeader(staff)), ...(key ? { 'x-idempotency-key': key } : {}) },
  body: { venue_id: 12, counted_cash: 500, ...body },
});
const asked = async (handler, key, staff = MANAGER) => (await call(handler, { query: { venue_id: String(staff.venue_id), attempt_key: key }, headers: await staffHeader(staff) }));

describe('closing the day', () => {
  it('the same press sent again is the same close: one row, one audit, one owner report', async () => {
    const first = await press();
    expect(first.statusCode).toBe(200);
    expect(first.body.replayed).toBeUndefined();
    const again = await press();
    expect(again.statusCode).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, data: { room_open: false, period_locked: true, close: { close_date: DAY, closed_by_name: 'Mia Manager' } } });
    expect(closes()).toHaveLength(1);
    expect(audits('close_day')).toHaveLength(1);
    expect(audits('amend_close_day')).toHaveLength(0);
    expect(reports.sent).toEqual([DAY]);
  });

  it('two sent at once file one close, and the one that lost is answered, not refused', async () => {
    const [a, b] = await Promise.all([press(), press()]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(closes()).toHaveLength(1);
  });

  it('two devices closing at once: the first stands, the second is told the day is locked', async () => {
    const answers = await Promise.all([press({ counted_cash: 500 }), press({ counted_cash: 510 }, { key: OTHER_KEY, staff: SECOND })]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const refused = answers.find((r) => r.statusCode === 409);
    expect(refused.body.error.code).toBe('PERIOD_LOCKED');
    const stood = answers.find((r) => r.statusCode === 200).body.data.close;
    expect(closes()).toHaveLength(1);
    expect(closes()[0].closed_by_name).toBe(stood.closed_by_name);
    expect(closes()[0].totals.actual_cash_count).toBe(stood.totals.actual_cash_count);
  });

  it('a different entry for a closed day is still refused', async () => {
    await press();
    const res = await press({ counted_cash: 900, variance_reason: 'changed' }, { key: OTHER_KEY });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('PERIOD_LOCKED');
    expect(closes()[0].totals.actual_cash_count).toBe(500);
  });

  it('a close that stopped before the room was closed is not reported finished, and the next press finishes it', async () => {
    await press();
    Object.assign(room(), { room_open: true, updated_at: '2026-01-01T00:00:00Z' });
    expect((await asked(closeDay, KEY)).body.data.recorded).toBe(false);
    const res = await press();
    expect(res.statusCode).toBe(200);
    expect(room().room_open).toBe(false);
    expect(closes()).toHaveLength(1);
  });

  it('a close whose room could not be closed answers a readable 500, and the retry closes the room and ends the visits', async () => {
    harness.db.tables.commander_player_sessions = [{ id: 'v1', venue_id: 12, player_id: 'p1', check_in_at: new Date(Date.now() - 3_600_000).toISOString(), check_out_at: null }];
    const from = harness.db.client.from;
    let broken = true;
    harness.db.client.from = (name) => {
      const q = from(name);
      if (name === 'commander_venue_settings' && broken) q.upsert = async () => ({ data: null, error: { message: 'timeout' } });
      return q;
    };
    const first = await press();
    expect(first.statusCode).toBe(500);
    expect(first.body.error.code).toBe('SERVER_ERROR');
    expect(closes()).toHaveLength(1);
    expect(room().room_open).toBe(true);
    broken = false;
    expect((await asked(closeDay, KEY)).body.data.recorded).toBe(false);
    expect((await press()).statusCode).toBe(200);
    expect(room().room_open).toBe(false);
    expect(T('commander_player_sessions')[0].check_out_at).toBeTruthy();
    expect(closes()).toHaveLength(1);
    expect(audits('close_day')).toHaveLength(1);
  });

  it('two amendments: the retry of one is itself, and never undoes the later one', async () => {
    const owner = staffRow('own-a', 12, 'owner', { display_name: 'Olive Owner', pin: '9053' });
    harness.db.tables.commander_staff.push(owner);
    await press();
    const amend = (counted, key) => press({ counted_cash: counted, variance_reason: 'Recounted', override_owner_pin: '9053' }, { key, staff: owner });
    expect((await amend(490, OTHER_KEY)).statusCode).toBe(200);
    expect((await amend(490, OTHER_KEY)).body.replayed).toBe(true);
    expect(audits('amend_close_day')).toHaveLength(1);
    // The first close, sent again late and without an owner PIN, is refused: the amendment stands.
    expect((await press()).statusCode).toBe(409);
    expect(closes()[0].totals.actual_cash_count).toBe(490);
  });

  it('a room an owner reopened afterwards is left open by a late retry, and the answer says so', async () => {
    await press();
    Object.assign(room(), { room_open: true, updated_at: new Date(Date.now() + 60_000).toISOString() });
    const res = await press();
    expect(res.body).toMatchObject({ replayed: true, data: { room_open: true } });
    expect(room().room_open).toBe(true);
  });

  it('the lookup says yes or no for this room only, and the key cannot be set from the body totals', async () => {
    expect((await asked(closeDay, KEY)).body.data).toMatchObject({ recorded: false, close: null });
    await press({ totals: { close_attempt_key: OTHER_KEY } });
    expect((await asked(closeDay, KEY)).body.data).toMatchObject({ recorded: true, room_open: false, close: { close_date: DAY } });
    expect((await asked(closeDay, OTHER_KEY)).body.data.recorded).toBe(false);
    expect((await asked(closeDay, KEY, OTHER_ROOM)).body.data.recorded).toBe(false);
    expect((await asked(closeDay, 'not a key')).statusCode).toBe(400);
  });
});

describe('an adjusting entry', () => {
  const entry = { action: 'record_adjustment', close_date: DAY, category: 'cash_count_correction', amount_delta: -25, reason: 'Bundle was one bill short' };
  it('sent twice is posted once, and the lookup finds it', async () => {
    await press();
    expect((await press(entry, { key: OTHER_KEY })).statusCode).toBe(201);
    const again = await press(entry, { key: OTHER_KEY });
    expect(again.statusCode).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(closes()[0].totals.adjustments).toHaveLength(1);
    expect(closes()[0].totals.adjustments_net_delta).toBe(-25);
    expect((await asked(closeDay, OTHER_KEY)).body.data.recorded).toBe(true);
    // A new press of the same entry is a new entry.
    expect((await press(entry, { key: 'd4444444-4444-4444-8444-444444444444' })).statusCode).toBe(201);
    expect(closes()[0].totals.adjustments).toHaveLength(2);
  });
});

describe('a shift handoff', () => {
  const file = async (key = KEY) => call(handoff, { method: 'POST', headers: { ...(await staffHeader(MANAGER)), 'x-idempotency-key': key }, body: { venue_id: 12, notes: 'Table 4 short a dealer' } });
  const sign = async (body) => call(handoff, { method: 'PATCH', headers: await staffHeader(MANAGER), body: { handoff_id: HANDOFF, ...body } });
  const rows = () => T('commander_shift_handoffs');

  it('the same press sent again, or twice at once, files one handoff', async () => {
    const both = await Promise.all([file(), file()]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    expect((await file()).body).toMatchObject({ replayed: true, data: { handoff: { id: KEY, notes: 'Table 4 short a dealer' } } });
    expect(rows()).toHaveLength(2);
    expect((await asked(handoff, KEY)).body.data).toMatchObject({ recorded: true, handoff: { id: KEY } });
    expect((await asked(handoff, KEY, OTHER_ROOM)).body.data.recorded).toBe(false);
  });

  it('an id that belongs to another room is refused, not answered with that room\'s handoff', async () => {
    rows().push({ id: OTHER_KEY, venue_id: 34, notes: 'private' });
    const res = await file(OTHER_KEY);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('private');
  });

  it('the person who signed is told it is signed; anybody else is told who signed', async () => {
    expect((await sign({ pin_code: '7314' })).statusCode).toBe(200);
    const signedAt = rows()[0].acknowledged_at;
    const again = await sign({ pin_code: '7314' });
    expect(again.statusCode).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, data: { handoff: { incoming_staff_name: 'Sam Second' } } });
    const other = await sign({ pin_code: '4821' });
    expect(other.statusCode).toBe(409);
    expect(other.body.error).toEqual({ code: 'ALREADY_ACKNOWLEDGED', message: 'Handoff Already Acknowledged By Sam Second' });
    expect((await sign({ pin_code: '0000' })).statusCode).toBe(401);
    expect(rows()[0].acknowledged_at).toBe(signedAt);
  });

  it('an open drawer goes out without its expected cash, live and saved', async () => {
    harness.db.tables.commander_cashier_drawers = [
      { id: 'dr-1', venue_id: 12, business_date: DAY, staff_id: 'x', staff_name: 'Open Olly', status: 'open', opening_cash: 777, opened_at: '2026-12-18T12:00:00Z' },
    ];
    const live = await call(handoff, { query: { venue_id: '12', include_live: '1' }, headers: await staffHeader(MANAGER) });
    const saved = await file();
    for (const drawers of [live.body.data.live_preview.cage_summary.drawers, saved.body.data.handoff.cage_snapshot.drawers]) {
      expect(drawers).toEqual([{ staff_name: 'Open Olly', status: 'open', opening_cash: 777, expected_cash: null, counted_cash: null, variance: null }]);
    }
  });
});
