import { it, expect, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(), isTwilioConfigured: () => false }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/webPushSender', () => ({ sendWebPushToVenue: vi.fn(async () => ({ sent: 0 })), sendWebPushToPlayer: vi.fn(async () => ({ sent: 0 })) }));
vi.mock('../../src/lib/commander/printQueue', () => ({ enqueuePrintJob: vi.fn(async () => null), enqueueSeatChangeReceipts: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/venueSettings', async (orig) => ({ ...(await orig()), loadVenueSettings: async () => ({ default_starting_chips: 20000, late_reg_levels: 6 }) }));

import { randomUUID } from 'node:crypto';
import register from '../../pages/api/tournaments/[id]/register';
import seatDraw from '../../pages/api/tournaments/[id]/seat-draw';
import clock from '../../pages/api/tournaments/[id]/clock';
import eliminate from '../../pages/api/tournaments/[id]/eliminate';
import reports from '../../pages/api/tournaments/[id]/reports';
import schedule from '../../pages/api/tournaments/[id]/schedule';
import { tournamentStartLabel, venueLocalStart } from '../../src/lib/commander/tournamentSchedule';
import { buildCloneRows, shiftStartToDay } from '../../src/lib/commander/tournamentClone';

it('labels the operator date when an event crosses midnight, with seasonal offsets', () => {
  expect(tournamentStartLabel('2026-12-10T23:00Z','America/New_York','America/Chicago')).toBe('6:00 PM EST venue · 5:00 PM CST local');
  expect(tournamentStartLabel('2027-07-01T04:30Z','America/New_York','America/Chicago')).toMatch(/12:30 AM EDT venue · Jun 30, 11:30 PM CDT local/);
  expect(tournamentStartLabel('2027-07-01T04:30Z','America/New_York','America/New_York')).toBe('12:30 AM EDT');
  expect(venueLocalStart('2027-07-01T04:30Z','America/New_York')).toBe('2027-07-01T00:30');
});

it('keeps an explicit recurring copy with the original root and preserves local time across DST', () => {
  const date = shiftStartToDay('2027-03-13T23:00Z','2027-03-13','2027-03-14','America/New_York');
  expect(date.toISOString()).toBe('2027-03-14T22:00:00.000Z');
  const source = { id: randomUUID(), schedule_group_id: randomUUID() };
  expect(buildCloneRows(source, [date], { recurring: true })[0].schedule_group_id).toBe(source.schedule_group_id);
  expect(buildCloneRows(source, [date])[0].schedule_group_id).toBeUndefined();
});

it('refuses wrong roles, stale venue context and unconfirmed schedule writes before calling the database function', async () => {
  const floor = staffRow('f',12,'floor');
  const dealer = staffRow('d',12,'dealer');
  const db = resetWithExtras({ commander_staff: [floor, dealer] });
  const req = { method: 'POST', query: { id: randomUUID() }, body: { venue_id: 12, action: 'apply', scope: 'one', local_start: '2099-06-01T18:00' } };
  expect((await call(schedule, { ...req, headers: await staffHeader(dealer) })).statusCode).toBe(403);
  expect((await call(schedule, { ...req, body: { ...req.body, venue_id: 13 }, headers: await staffHeader(floor) })).statusCode).toBe(403);
  expect((await call(schedule, { ...req, headers: await staffHeader(floor) })).statusCode).toBe(400);
  expect(db.rpcCalls.some(c => c.fn === 'commander_reschedule_tournaments')).toBe(false);
});

it('runs six registrations through seat draw, clock, five eliminations, winner and reloaded report', async () => {
  const floor = staffRow('floor',12,'manager');
  const tournamentId = randomUUID();
  const query = { id: tournamentId };
  const db = resetWithExtras({
    commander_staff: [floor],
    poker_venues: [{ id: 12, timezone: 'America/New_York' }],
    commander_tournaments: [{ id: tournamentId, venue_id: 12, name: 'Qualification Freeroll', status: 'registration',
      starting_chips: 10000, buyin_amount: 0, buyin_fee: 0, max_entries: 40, current_level: 0,
      blind_structure: [{ small_blind: 50,big_blind: 100,duration: 20 },{ small_blind: 100,big_blind: 200,duration: 20 }], settings: {} }],
  });
  // The memory DB uses integer IDs. The entry table generates UUIDs in PostgreSQL.
  const baseFrom = db.client.from;
  db.client.from = name => {
    const builder = baseFrom(name);
    if (name === 'commander_tournament_entries') {
      const insert = builder.insert;
      builder.insert = value => insert({ id: randomUUID(), ...value });
    }
    return builder;
  };
  const event = db.tables.commander_tournaments[0];
  db.rpcHandlers.commander_record_clock_correction = ({ p_clock_state, p_updates }) => {
    Object.assign(event, p_updates); event.settings.clock_state = p_clock_state;
    return { data: event, error: null };
  };
  db.rpcHandlers.commander_claim_finish_position = ({ p_entry_id }) => {
    const playing = db.tables.commander_tournament_entries.filter(e => e.status === 'seated');
    const row = playing.find(e => e.id === p_entry_id);
    Object.assign(row, { finish_position: playing.length, status: 'eliminated' });
    return { data: [{ finish_position: row.finish_position, remaining_after: playing.length - 1 }], error: null };
  };
  const headers = await staffHeader(floor);
  const post = async (handler, body, status = 200) => {
    const res = await call(handler, { method: 'POST', query, body, headers });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(status);
    expect(res.body.success).toBe(true);
  };
  for (let i = 1; i <= 6; i++) await post(register, { player_name: 'Fixture Player ' + i }, 201);
  await post(seatDraw, { seats_per_table: 6 });
  const field = db.tables.commander_tournament_entries;
  expect(new Set(field.map(e => e.seat_number)).size).toBe(6);
  for (const [action,status] of [['start','running'],['next_level','running'],['pause','paused'],['resume','running']]) {
    await post(clock,{ action }); expect(event.status).toBe(status);
  }
  expect(event.current_level).toBe(1);
  for (const e of field.slice(0,5)) await post(eliminate, { entry_id: e.id });
  expect(event.status).toBe('completed');
  expect(field.map(e => e.finish_position)).toEqual([6,5,4,3,2,1]);
  expect(field[5].status).toBe('winner');
  const result = await call(reports,{ query: { ...query,type: 'registration' }, headers });
  expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
  expect(result.body.data.summary.total_entries).toBe(6);
  expect(db.tables.commander_cash_transactions || []).toHaveLength(0);
});
