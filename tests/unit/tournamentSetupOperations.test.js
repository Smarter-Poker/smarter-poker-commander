import { beforeEach, expect, it, vi } from 'vitest';
import { PostgrestClient } from '@supabase/postgrest-js';
import { harness, call } from './helpers/w2cHarness';

const real = process.env.TOURNAMENT_SETUP_LOCAL_DB === '1';
const client = real ? new PostgrestClient('http://127.0.0.1:56495') : harness.client();
const room = 4129;
const floor = { id: '11234567-1111-4111-8111-000000000001', venue_id: room, role: 'floor' };
const tv = { id: '11234567-1111-4111-8111-000000000002', venue_id: room, device_id: 'room-tv', display_mode: 'rotation' };
const eventId = '11234567-1111-4111-8111-000000000003';
const body = { venue_id: room, setup_request_id: eventId, name: 'Setup rehearsal', tournament_type: 'freezeout',
  scheduled_start: '2026-12-25T01:30:00.000Z', buyin_amount: 0, buyin_fee: 0, late_registration_levels: 1,
  starting_chips: 10000, blind_structure: [{ level: 1, small_blind: 100, big_blind: 200, duration: 20 }], settings: { clock_preset_id: 'blue' } };
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => client }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async req => req.headers.staff || floor, guardWriteStaff: async req => req.headers.staff || floor, verifyStaffSession: vi.fn()
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn() }));
const { default: schedule } = await import('../../pages/api/tournaments/index');
const { default: display } = await import('../../pages/api/displays/[deviceId]/config');

beforeEach(async () => {
  if (real) {
    const deletion = await client.from('commander_tournaments').delete().eq('id', eventId);
    if (deletion.error) throw deletion.error;
  } else {
    harness.reset({ commander_table_displays: [tv] });
    harness.db.uniqueKeys = { commander_tournaments: ['id'] };
  }
});

it('schedules one reviewed event, preserves its settings, and assigns only a screen in the event venue', async () => {
  const submit = (changes = {}) => call(schedule, { method: 'POST', body: { ...body, ...changes } });
  const replies = await Promise.all([submit(), submit()]);
  expect(replies.map(r => r.statusCode).sort()).toEqual([200, 201]);
  expect(replies.map(r => r.body.data.tournament.id)).toEqual([eventId, eventId]);
  expect((await submit({ buyin_fee: 20 })).statusCode).toBe(409);
  const { data: rows, error } = await client.from('commander_tournaments').select('*').eq('id', eventId);
  expect(error).toBeNull();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ name: body.name, settings: body.settings, late_registration_levels: 1, blind_structure: body.blind_structure });
  const assign = staff => call(display, { method: 'PATCH', query: { deviceId: tv.device_id },
    body: { display_mode: 'clock', clock_tournament_id: eventId }, headers: { staff } });
  expect((await assign({ ...floor, venue_id: room + 1 })).statusCode).toBe(403);
  expect((await assign(floor)).statusCode).toBe(200);
  const stored = await client.from('commander_table_displays').select('*').eq('device_id', tv.device_id).maybeSingle();
  expect(stored.data).toMatchObject({ venue_id: room, clock_tournament_id: eventId, display_mode: 'clock' });
});
