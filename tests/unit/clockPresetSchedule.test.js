/**
 * Scheduled Layouts (2026-12-13): which preset a clock uses by day of week and
 * time window in the venue's time zone, with the tournament's own preset first
 * and the room default last. src/lib/commander/clockPresetSchedule.js,
 * screenClockPreset.js, pages/api/clock-presets.js and the clock feeds.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  activeClockScheduleWindow, describeClockPresetChoice, describeClockScheduleWindow, nextClockScheduleChange,
  normalizeClockSchedule, resolveClockPresetChoice, zonedClockParts, zonedTimeToUtc,
} from '../../src/lib/commander/clockPresetSchedule';
import { clearVenueTimeZoneCache } from '../../src/lib/commander/venueTimeZone';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: presetsRoute } = await import('../../pages/api/clock-presets');
const { default: clockRoute } = await import('../../pages/api/tournaments/[id]/clock');

const CHI = 'America/Chicago';
const iso = s => Date.parse(s);
const friday = { id: 'p-friday', name: 'Friday Main', display_options: { schedule: { windows: [{ days: [5], start: '19:00', end: '02:00' }] } } };
const room = { id: 'p-room', name: 'House', is_default: true, display_options: {} };
const pick = (nowIso, extra = {}, tz = CHI) => resolveClockPresetChoice({ presets: [friday, room], nowMs: iso(nowIso), timeZone: tz, ...extra });

describe('schedule windows', () => {
  it('keeps only valid windows', () => {
    expect(normalizeClockSchedule([{ days: [5, 5, 9, 'x'], start: '19:00', end: '02:00' }, { days: [], start: '1', end: '2' }, { days: [1], start: '25:00', end: '01:00' }]))
      .toEqual({ windows: [{ days: [5], start: '19:00', end: '02:00' }] });
    expect(normalizeClockSchedule(null)).toBeNull();
    expect(normalizeClockSchedule({ windows: 'nope' })).toBeNull();
    expect(normalizeClockSchedule(Array.from({ length: 20 }, (_, i) => ({ days: [i % 7], start: `0${i % 10}:00`, end: '23:00' }))).windows).toHaveLength(14);
  });

  it('describes windows in Title Case', () => {
    expect(describeClockScheduleWindow({ days: [5], start: '19:00', end: '02:00' })).toBe('Fri 7:00 PM To 2:00 AM');
    expect(describeClockScheduleWindow({ days: [1, 2, 3, 4], start: '18:00', end: '00:00' })).toBe('Mon To Thu 6:00 PM To Midnight');
    expect(describeClockScheduleWindow({ days: [0, 6], start: '12:00', end: '12:00' })).toBe('Sun, Sat All Day');
    expect(describeClockScheduleWindow({ days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '00:00' })).toBe('Every Day All Day');
    expect(describeClockPresetChoice(pick('2026-12-12T02:00:00Z'))).toBe('Friday Main · Schedule Fri 7:00 PM To 2:00 AM');
  });
});

describe('precedence: tournament, then schedule, then room default', () => {
  it('a tournament preset wins at any hour, and the schedule cannot change it', () => {
    const own = { id: 'p-own', name: 'Main Event' };
    const choice = resolveClockPresetChoice({ presets: [friday, room, own], overrideId: 'p-own', nowMs: iso('2026-12-12T02:00:00Z'), timeZone: CHI });
    expect(choice).toMatchObject({ source: 'tournament', nextChangeMs: null });
    expect(choice.preset.id).toBe('p-own');
  });

  it('a removed tournament preset falls through to the schedule', () => {
    expect(pick('2026-12-12T02:00:00Z', { overrideId: 'gone' })).toMatchObject({ source: 'schedule', preset: friday });
  });

  it('inside the window the schedule wins, outside it the room default, with neither the built-in board', () => {
    expect(pick('2026-12-12T02:00:00Z')).toMatchObject({ source: 'schedule', preset: friday }); // Fri 8 PM Chicago
    expect(pick('2026-12-11T20:00:00Z')).toMatchObject({ source: 'default', preset: room }); // Fri 2 PM
    expect(resolveClockPresetChoice({ presets: [friday], nowMs: iso('2026-12-11T20:00:00Z'), timeZone: CHI })).toMatchObject({ source: 'none', preset: null });
  });

  it('overlapping windows: the one that began most recently wins, the same on every screen', () => {
    const late = { id: 'p-late', name: 'Late Night', display_options: { schedule: { windows: [{ days: [5], start: '23:00', end: '03:00' }] } } };
    expect(resolveClockPresetChoice({ presets: [friday, late, room], nowMs: iso('2026-12-12T03:00:00Z'), timeZone: CHI }).preset.id).toBe('p-friday'); // 9 PM
    expect(resolveClockPresetChoice({ presets: [late, friday, room], nowMs: iso('2026-12-12T06:00:00Z'), timeZone: CHI }).preset.id).toBe('p-late'); // midnight
    expect(resolveClockPresetChoice({ presets: [friday, late, room], nowMs: iso('2026-12-12T06:00:00Z'), timeZone: CHI }).preset.id).toBe('p-late');
  });
});

describe('time zone boundaries', () => {
  it('starts and ends exactly on the minute, past midnight into Saturday', () => {
    expect(pick('2026-12-12T00:59:59Z').source).toBe('default'); // Fri 6:59:59 PM
    expect(pick('2026-12-12T01:00:00Z').source).toBe('schedule'); // Fri 7:00 PM
    expect(pick('2026-12-12T06:00:00Z').source).toBe('schedule'); // Sat midnight
    expect(pick('2026-12-12T07:59:59Z').source).toBe('schedule'); // Sat 1:59:59 AM
    expect(pick('2026-12-12T08:00:00Z').source).toBe('default'); // Sat 2:00 AM
    // Thursday night into Friday morning is not the Friday window.
    expect(pick('2026-12-11T07:00:00Z').source).toBe('default');
  });

  it('uses the venue time zone, not the server clock', () => {
    // 01:30 UTC Saturday is Friday 7:30 PM in Chicago but Friday 5:30 PM in Los Angeles.
    expect(pick('2026-12-12T01:30:00Z', {}, CHI).source).toBe('schedule');
    expect(pick('2026-12-12T01:30:00Z', {}, 'America/Los_Angeles').source).toBe('default');
    expect(pick('2026-12-12T03:30:00Z', {}, 'America/Los_Angeles').source).toBe('schedule');
  });

  it('reports the next boundary so a screen can switch without a reload', () => {
    expect(pick('2026-12-11T20:00:00Z').nextChangeMs).toBe(iso('2026-12-12T01:00:00Z'));
    expect(pick('2026-12-12T02:00:00Z').nextChangeMs).toBe(iso('2026-12-12T08:00:00Z'));
    expect(pick('2026-12-12T08:00:00Z').nextChangeMs).toBe(iso('2026-12-19T01:00:00Z'));
    expect(nextClockScheduleChange([room], Date.now(), CHI)).toBeNull();
  });

  it('spring forward: a window ending at 2:00 AM ends when the clocks jump to 3:00 AM', () => {
    // Sunday 8 March 2026: 2:00 AM CST does not exist; clocks go from 1:59:59 CST to 3:00 CDT (08:00 UTC).
    const sat = { id: 'p-sat', name: 'Saturday', display_options: { schedule: { windows: [{ days: [6], start: '19:00', end: '02:00' }] } } };
    const choice = at => resolveClockPresetChoice({ presets: [sat, room], nowMs: iso(at), timeZone: CHI });
    expect(zonedTimeToUtc(2026, 3, 8, 120, CHI)).toBe(iso('2026-03-08T08:00:00Z'));
    expect(choice('2026-03-08T07:59:00Z').source).toBe('schedule'); // 1:59 AM CST
    expect(choice('2026-03-08T08:00:00Z').source).toBe('default'); // 3:00 AM CDT
    expect(choice('2026-03-08T07:00:00Z').nextChangeMs).toBe(iso('2026-03-08T08:00:00Z'));
    // The next Saturday's 7:00 PM is in daylight time (00:00 UTC Sunday).
    expect(choice('2026-03-08T08:00:00Z').nextChangeMs).toBe(iso('2026-03-15T00:00:00Z'));
  });

  it('fall back: 1:30 AM happens twice; the window uses the first and holds through the repeated hour', () => {
    // Sunday 1 November 2026: 1:59:59 CDT is followed by 1:00:00 CST.
    const sat = { id: 'p-sat', name: 'Saturday', display_options: { schedule: { windows: [{ days: [6], start: '19:00', end: '02:00' }] } } };
    const choice = at => resolveClockPresetChoice({ presets: [sat, room], nowMs: iso(at), timeZone: CHI });
    expect(zonedTimeToUtc(2026, 11, 1, 90, CHI)).toBe(iso('2026-11-01T06:30:00Z'));
    expect(zonedClockParts(iso('2026-11-01T07:30:00Z'), CHI).minutes).toBe(90); // the second 1:30 AM
    expect(choice('2026-11-01T06:30:00Z').source).toBe('schedule');
    expect(choice('2026-11-01T07:59:00Z').source).toBe('schedule'); // 1:59 AM CST, second pass
    expect(choice('2026-11-01T08:00:00Z').source).toBe('default'); // 2:00 AM CST
  });

  it('a whole-day window covers midnight to midnight', () => {
    const allSun = { id: 'p-sun', display_options: { schedule: [{ days: [0], start: '00:00', end: '00:00' }] } };
    expect(activeClockScheduleWindow([allSun], iso('2026-12-13T06:00:00Z'), CHI)?.preset.id).toBe('p-sun'); // Sun 00:00
    expect(activeClockScheduleWindow([allSun], iso('2026-12-14T05:59:00Z'), CHI)?.preset.id).toBe('p-sun'); // Sun 23:59
    expect(activeClockScheduleWindow([allSun], iso('2026-12-14T06:00:00Z'), CHI)).toBeNull(); // Mon 00:00
  });
});

describe('clock-presets API and the clock feed', () => {
  const T = 'a0000000-0000-4000-8000-000000000001';
  const floor = staffRow('floor', 12, 'floor');
  beforeEach(() => {
    clearVenueTimeZoneCache();
    harness.reset({
      commander_staff: [floor, staffRow('dealer', 12, 'dealer')],
      poker_venues: [{ id: 12, timezone: CHI }],
      commander_clock_presets: [
        { id: 'p-friday', venue_id: 12, name: 'Friday Main', theme: { accent: '#1054AE' }, is_default: false, updated_at: '2026-12-13T10:00:00.000Z',
          display_options: { show_payouts: true, lock: { locked: true, by_role: 'manager', at: '2026-12-13T10:00:00.000Z' } } },
        { id: 'p-room', venue_id: 12, name: 'House', theme: {}, is_default: true, display_options: {}, updated_at: '2026-12-13T09:00:00.000Z' },
      ],
      commander_tournaments: [{ id: T, venue_id: 12, name: 'Nightly', status: 'scheduled', settings: {} }],
    });
  });
  const preset = id => harness.db.tables.commander_clock_presets.find(p => p.id === id);

  it('any supervisor can schedule a locked preset; bad windows are refused; content and usage are untouched', async () => {
    const headers = await staffHeader(floor);
    const put = body => call(presetsRoute, { method: 'PUT', headers, query: { id: 'p-friday' }, body });
    let res = await put({ id: 'p-friday', schedule: [{ days: [5], start: '19:00', end: '02:00' }] });
    expect(res.statusCode).toBe(200);
    expect(preset('p-friday').display_options).toMatchObject({ show_payouts: true, lock: { locked: true }, schedule: { windows: [{ days: [5], start: '19:00', end: '02:00' }] } });
    expect(preset('p-friday').display_options.usage).toBeUndefined();
    res = await put({ schedule: [{ days: [9], start: '19:00', end: '02:00' }] });
    expect(res.statusCode).toBe(400);
    res = await put({ schedule: 'Friday' });
    expect(res.statusCode).toBe(400);
    // A schedule smuggled inside display_options is ignored like lock and usage.
    harness.db.tables.commander_clock_presets[1].display_options = {};
    res = await call(presetsRoute, { method: 'PUT', headers, query: { id: 'p-room' }, body: { display_options: { schedule: { windows: [{ days: [1], start: '00:00', end: '00:00' }] } } } });
    expect(res.statusCode).toBe(200);
    expect(preset('p-room').display_options.schedule).toBeUndefined();
    // A content save of a scheduled preset keeps its schedule.
    const room = body => call(presetsRoute, { method: 'PUT', headers, query: { id: 'p-room' }, body });
    expect((await room({ schedule: { windows: [{ days: [0, 6], start: '12:00', end: '18:00' }] } })).statusCode).toBe(200);
    expect((await room({ name: 'House Renamed', display_options: { show_payouts: false } })).statusCode).toBe(200);
    expect(preset('p-room').display_options).toMatchObject({ show_payouts: false, schedule: { windows: [{ days: [0, 6], start: '12:00', end: '18:00' }] } });
    // Null clears it.
    res = await put({ schedule: null });
    expect(res.statusCode).toBe(200);
    expect(preset('p-friday').display_options.schedule).toBeUndefined();
    const dealer = await staffHeader(harness.db.tables.commander_staff[1]);
    res = await call(presetsRoute, { method: 'PUT', headers: dealer, query: { id: 'p-friday' }, body: { schedule: [] } });
    expect(res.statusCode).toBe(403);
  });

  it('GET reports the venue time zone for the editor', async () => {
    const res = await call(presetsRoute, { method: 'GET', headers: await staffHeader(floor) });
    expect(res.statusCode).toBe(200);
    expect(res.body.time_zone).toBe(CHI);
  });

  it('the public feed sends the scheduled preset, the room default outside it, and the boundary', async () => {
    preset('p-friday').display_options.schedule = { windows: [{ days: [5], start: '19:00', end: '02:00' }] };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-12T02:00:00Z'));
      let res = await call(clockRoute, { query: { id: T, include: 'preset' } });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.preset.id).toBe('p-friday');
      // Public: neither the schedule, the lock nor usage leaves the server.
      expect(res.body.data.preset.display_options).toEqual({ show_payouts: true });
      expect(res.body.data.preset_rule).toEqual({ source: 'schedule', next_change_ms: Date.parse('2026-12-12T08:00:00Z') });
      vi.setSystemTime(new Date('2026-12-12T08:00:00Z'));
      res = await call(clockRoute, { query: { id: T, include: 'preset' } });
      expect(res.body.data.preset.id).toBe('p-room');
      expect(res.body.data.preset_rule.source).toBe('default');
      // The tournament's own preset wins over the schedule.
      harness.db.tables.commander_tournaments[0].settings = { clock_preset_id: 'p-room' };
      vi.setSystemTime(new Date('2026-12-12T02:00:00Z'));
      res = await call(clockRoute, { query: { id: T, include: 'preset' } });
      expect(res.body.data.preset.id).toBe('p-room');
      expect(res.body.data.preset_rule).toEqual({ source: 'tournament', next_change_ms: null });
      // Without include=preset nothing changes.
      res = await call(clockRoute, { query: { id: T } });
      expect(res.body.data.preset).toBeUndefined();
      expect(res.body.data.preset_rule).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clock screens refetch at the boundary, and both feeds resolve through the same helper', () => {
    const read = f => readFileSync(f, 'utf8');
    expect(read('pages/api/tournaments/[id]/clock.js')).toContain('loadScreenClockPreset(getSupabase(), tournament');
    expect(read('pages/api/tournaments/[id]/floor-view.js')).toContain('loadScreenClockPreset(getSupabase(), tournament');
    const display = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(display).toContain('setPresetChangeAt(Number(payload.preset_rule?.next_change_ms) || null);');
    expect(display).toContain('preset_rule: cData.preset_rule,');
    expect(read('src/components/commander/displays/SplitClockDisplay.jsx')).toContain('nextChangeMs');
  });
});
