/**
 * Clock Builder Phase 4: layouts by tournament type, in the preset order both
 * clock feeds use (tournament override, schedule, type, room default, built-in).
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import { describeClockPresetChoice, resolveClockPresetChoice } from '../../src/lib/commander/clockPresetSchedule';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');
const { default: floorView } = await import('../../pages/api/tournaments/[id]/floor-view');
const floor = staffRow('floor', 12, 'floor');
const event = '00000000-0000-4000-8000-000000000041';
const screens = { version: 1, list: [{ id: 'main', kind: 'main', name: 'Main Clock', trigger: 'rotation', seconds: 30 }, { id: 'break-1', kind: 'break', name: 'Break', trigger: 'on_break' }] };
const presets = () => [
  { id: 'room', venue_id: 12, name: 'Room Default', is_default: true, theme: {}, display_options: {} },
  { id: 'turbo', venue_id: 12, name: 'Turbo Nights', is_default: false, theme: { text: '#FFFFFF' }, display_options: { tournament_types: ['turbo'], screens, private: 'omit' } },
  { id: 'bounty', venue_id: 12, name: 'Bounty Board', is_default: false, theme: {}, display_options: { tournament_types: ['bounty'] } },
  { id: 'other-room', venue_id: 34, name: 'Another Room', is_default: false, theme: {}, display_options: { tournament_types: ['turbo'] } },
];

beforeEach(() => {
  harness.reset({
    commander_staff: [floor],
    commander_tournaments: [{ id: event, venue_id: 12, name: 'Midnight Turbo', status: 'scheduled', tournament_type: 'hyper', settings: {} }],
    commander_clock_presets: presets(),
  });
});

it('puts the tournament type after the schedule and before the room default', () => {
  const list = presets().filter(p => p.venue_id === 12);
  const nowMs = Date.parse('2026-12-11T20:00:00Z');
  const typed = resolveClockPresetChoice({ presets: list, nowMs, tournament: { tournament_type: 'turbo' } });
  expect(typed).toMatchObject({ source: 'type', type: 'turbo', preset: { id: 'turbo' } });
  expect(describeClockPresetChoice(typed)).toBe('Turbo Nights · Tournament Type');
  expect(resolveClockPresetChoice({ presets: list, nowMs, tournament: { tournament_type: 'freezeout' } })).toMatchObject({ source: 'default', preset: { id: 'room' } });
  expect(resolveClockPresetChoice({ presets: list, nowMs })).toMatchObject({ source: 'default' });
  expect(resolveClockPresetChoice({ presets: list, nowMs, overrideId: 'bounty', tournament: { tournament_type: 'turbo' } })).toMatchObject({ source: 'tournament', preset: { id: 'bounty' } });
  const scheduled = [...list, { id: 'friday', name: 'Friday', display_options: { schedule: { windows: [{ days: [5], start: '19:00', end: '02:00' }] } } }];
  expect(resolveClockPresetChoice({ presets: scheduled, nowMs: Date.parse('2026-12-12T02:00:00Z'), timeZone: 'America/Chicago', tournament: { tournament_type: 'turbo' } }))
    .toMatchObject({ source: 'schedule', preset: { id: 'friday' } });
});

it('serves the type preset with its screens on the public clock and the staff floor view, from this room only', async () => {
  const pub = await call(clock, { query: { id: event, include: 'preset' } });
  expect(pub.statusCode).toBe(200);
  expect(pub.body.data.preset).toEqual({ id: 'turbo', theme: { text: '#FFFFFF' }, display_options: { screens } });
  expect(pub.body.data.preset_rule).toMatchObject({ source: 'type' });
  const staff = await call(floorView, { headers: await staffHeader(floor), query: { id: event, include: 'clock,preset' } });
  expect(staff.statusCode).toBe(200);
  expect(staff.body.data.preset).toMatchObject({ id: 'turbo', display_options: { tournament_types: ['turbo'], screens } });
  expect(staff.body.data.preset_rule).toMatchObject({ source: 'type' });
  // No preset for its type: the room default, as before.
  harness.db.tables.commander_tournaments[0].tournament_type = 'deepstack';
  expect((await call(clock, { query: { id: event, include: 'preset' } })).body.data.preset.id).toBe('room');
  // The event's own preset still wins.
  harness.db.tables.commander_tournaments[0].tournament_type = 'turbo';
  harness.db.tables.commander_tournaments[0].settings = { clock_preset_id: 'bounty' };
  expect((await call(clock, { query: { id: event, include: 'preset' } })).body.data.preset.id).toBe('bounty');
});
