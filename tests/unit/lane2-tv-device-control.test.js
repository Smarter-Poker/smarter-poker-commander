/**
 * Lane 2 (2026-12-11): TV device control on the Displays hub.
 *  - the time-of-day schedule and closed-hours dimming (pure, venue time zone,
 *    across midnight and both 2026 US DST changes);
 *  - PATCH /config stores the schedule and the standard screen inside the
 *    existing `config` JSON without dropping its other keys, and a screen sent
 *    by hand during a time range holds until the range ends;
 *  - GET /config (what a TV polls) answers the scheduled screen and `dimmed`;
 *  - POST /takeover { action: 'reset_all_tvs' }: owner/manager only, clears the
 *    takeover, returns every TV (not tablets) to its standard, per-device result.
 * Real handlers, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';
import {
  evaluateTvSchedule, cleanTvSchedule, inRange, slotStartInstant, isTvOffline, standardFor, ROOM_STANDARD,
} from '../../src/lib/commander/tvSchedule';
import { clearVenueTimeZoneCache } from '../../src/lib/commander/venueTimeZone';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/dedicatedLedgerAdapter', () => ({
  readDedicatedRows: async () => ({ available: false, rows: [] }),
  insertDedicatedRow: vi.fn(async () => ({ available: false })),
  updateDedicatedRow: vi.fn(async () => ({ available: false })),
  toVenueIdInt: (v) => Number(v),
}));

const { default: config } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: takeover } = await import('../../pages/api/displays/takeover.js');

const CHI = 'America/Chicago';
const at = (iso) => new Date(iso);

const SCHED = {
  enabled: true,
  slots: [
    { label: 'Morning', start: '08:00', end: '17:00', display_mode: 'waitlist', rotation_screens: [] },
    { label: 'Evening', start: '17:00', end: '02:00', display_mode: 'rotation', rotation_screens: ['clock', 'leaderboard'] },
  ],
  dim_when_closed: true,
  closed: { start: '04:00', end: '08:00' },
};
const dev = (extra = {}) => ({ display_mode: 'promotions', rotation_screens: ['waitlist'], config: { tv_schedule: SCHED }, ...extra });

describe('time evaluation (pure)', () => {
  it('ranges are half-open and a range crossing midnight wraps', () => {
    expect(inRange(8 * 60, 480, 1020)).toBe(true);
    expect(inRange(17 * 60, 480, 1020)).toBe(false);
    expect(inRange(23 * 60, 1020, 120)).toBe(true);
    expect(inRange(60, 1020, 120)).toBe(true);
    expect(inRange(120, 1020, 120)).toBe(false);
    expect(inRange(300, 300, 300)).toBe(false);
  });

  it('morning and evening ranges pick their screens in venue-local time (CST, UTC-6)', () => {
    // 2026-12-11 09:30 Chicago = 15:30Z
    expect(evaluateTvSchedule(dev(), at('2026-12-11T15:30:00Z'), CHI)).toMatchObject({ display_mode: 'waitlist', schedule_slot: 'Morning', dimmed: false });
    // 21:00 Chicago = 03:00Z next day
    expect(evaluateTvSchedule(dev(), at('2026-12-12T03:00:00Z'), CHI)).toMatchObject({ display_mode: 'rotation', rotation_screens: ['clock', 'leaderboard'], schedule_slot: 'Evening' });
  });

  it('across midnight: 01:30 local is still the Evening range that began yesterday at 17:00', () => {
    const now = at('2026-12-12T07:30:00Z'); // 01:30 Chicago, Dec 12
    expect(evaluateTvSchedule(dev(), now, CHI).schedule_slot).toBe('Evening');
    expect(slotStartInstant(SCHED.slots[1], now, CHI).toISOString()).toBe('2026-12-11T23:00:00.000Z');
  });

  it('outside every range the stored screen shows; closed hours dim', () => {
    const r = evaluateTvSchedule(dev(), at('2026-12-11T11:00:00Z'), CHI); // 05:00 Chicago
    expect(r).toMatchObject({ display_mode: 'promotions', rotation_screens: ['waitlist'], schedule_slot: null, dimmed: true });
    expect(evaluateTvSchedule(dev(), at('2026-12-11T14:00:00Z'), CHI).dimmed).toBe(false); // 08:00 opens
  });

  it('the same wall-clock range is used in another venue zone', () => {
    // 09:30 in Los Angeles = 17:30Z; in Chicago that is 11:30, both Morning; 06:00 LA = 14:00Z is closed in LA only
    expect(evaluateTvSchedule(dev(), at('2026-12-11T14:00:00Z'), 'America/Los_Angeles').dimmed).toBe(true);
    expect(evaluateTvSchedule(dev(), at('2026-12-11T14:00:00Z'), CHI).dimmed).toBe(false);
  });

  it('DST spring forward (2026-03-08, CDT from 03:00): wall-clock ranges hold either side of the change', () => {
    // 01:30 CST = 07:30Z, Evening (began 17:00 CST Mar 7 = 23:00Z)
    const before = at('2026-03-08T07:30:00Z');
    expect(evaluateTvSchedule(dev(), before, CHI).schedule_slot).toBe('Evening');
    expect(slotStartInstant(SCHED.slots[1], before, CHI).toISOString()).toBe('2026-03-07T23:00:00.000Z');
    // 03:30 CDT = 08:30Z: Evening ended at 02:00 local, not yet closed (04:00)
    expect(evaluateTvSchedule(dev(), at('2026-03-08T08:30:00Z'), CHI)).toMatchObject({ schedule_slot: null, dimmed: false });
    // 04:30 CDT = 09:30Z: closed, dimmed (an hour earlier in UTC than in winter)
    expect(evaluateTvSchedule(dev(), at('2026-03-08T09:30:00Z'), CHI).dimmed).toBe(true);
    // 08:00 CDT = 13:00Z: Morning begins
    expect(evaluateTvSchedule(dev(), at('2026-03-08T13:00:00Z'), CHI).schedule_slot).toBe('Morning');
    expect(evaluateTvSchedule(dev(), at('2026-03-08T12:59:00Z'), CHI).dimmed).toBe(true);
  });

  it('DST fall back (2026-11-01, CST from 02:00 CDT): the repeated hour and the day after are right', () => {
    // 01:30 CDT = 06:30Z and 01:30 CST = 07:30Z: both still Evening
    expect(evaluateTvSchedule(dev(), at('2026-11-01T06:30:00Z'), CHI).schedule_slot).toBe('Evening');
    expect(evaluateTvSchedule(dev(), at('2026-11-01T07:30:00Z'), CHI).schedule_slot).toBe('Evening');
    // 02:00 CST = 08:00Z: Evening over
    expect(evaluateTvSchedule(dev(), at('2026-11-01T08:00:00Z'), CHI).schedule_slot).toBe(null);
    // 08:00 CST = 14:00Z: Morning (an hour later in UTC than the day before)
    expect(evaluateTvSchedule(dev(), at('2026-11-01T13:59:00Z'), CHI)).toMatchObject({ schedule_slot: null, dimmed: true });
    expect(evaluateTvSchedule(dev(), at('2026-11-01T14:00:00Z'), CHI).schedule_slot).toBe('Morning');
  });

  it('a screen sent by hand during a range holds until that range ends, then the schedule resumes', () => {
    const held = dev({ config: { tv_schedule: SCHED, schedule_hold_at: '2026-12-11T16:00:00Z' } }); // 10:00 Chicago
    expect(evaluateTvSchedule(held, at('2026-12-11T18:00:00Z'), CHI)).toMatchObject({ display_mode: 'promotions', schedule_held: true });
    // Evening began 17:00 local = 23:00Z, after the hold: schedule again
    expect(evaluateTvSchedule(held, at('2026-12-11T23:30:00Z'), CHI)).toMatchObject({ display_mode: 'rotation', schedule_held: false });
  });

  it('a disabled or missing schedule changes nothing', () => {
    expect(evaluateTvSchedule({ display_mode: 'tables', rotation_screens: [] }, at('2026-12-11T15:30:00Z'), CHI))
      .toMatchObject({ display_mode: 'tables', dimmed: false, schedule_slot: null });
    expect(evaluateTvSchedule(dev({ config: { tv_schedule: { ...SCHED, enabled: false } } }), at('2026-12-11T11:00:00Z'), CHI).dimmed).toBe(false);
  });

  it('cleanTvSchedule refuses bad input and keeps only known screens', () => {
    expect(cleanTvSchedule({ slots: [{ start: '8:00', end: '17:00', display_mode: 'waitlist' }] }).error).toBeTruthy();
    expect(cleanTvSchedule({ slots: [{ start: '08:00', end: '08:00', display_mode: 'waitlist' }] }).error).toBeTruthy();
    expect(cleanTvSchedule({ slots: [{ start: '08:00', end: '09:00', display_mode: '../admin' }] }).error).toBeTruthy();
    expect(cleanTvSchedule({ slots: [{ start: '08:00', end: '09:00', display_mode: 'rotation', rotation_screens: ['nope'] }] }).error).toBeTruthy();
    expect(cleanTvSchedule({ slots: Array.from({ length: 5 }, () => ({ start: '08:00', end: '09:00', display_mode: 'waitlist' })) }).error).toBeTruthy();
    expect(cleanTvSchedule({ slots: [], dim_when_closed: true }).error).toBeTruthy();
    const ok = cleanTvSchedule({ slots: [{ label: '  Morning  ', start: '08:00', end: '17:00', display_mode: 'rotation', rotation_screens: ['waitlist', 'x', 'clock'] }] });
    expect(ok.schedule.slots[0]).toEqual({ label: 'Morning', start: '08:00', end: '17:00', display_mode: 'rotation', rotation_screens: ['waitlist', 'clock'] });
    expect(cleanTvSchedule(null)).toEqual({ schedule: null });
  });

  it('offline after two minutes without a heartbeat; the standard falls back to the pairing default', () => {
    const now = Date.parse('2026-12-11T15:00:00Z');
    expect(isTvOffline({ last_heartbeat: '2026-12-11T14:59:00Z', is_online: true }, now)).toBe(false);
    expect(isTvOffline({ last_heartbeat: '2026-12-11T14:57:59Z', is_online: true }, now)).toBe(true);
    expect(isTvOffline({ last_heartbeat: null }, now)).toBe(true);
    expect(standardFor({})).toMatchObject({ display_mode: ROOM_STANDARD.display_mode, saved: false });
    expect(standardFor({ config: { standard: { display_mode: 'waitlist', rotation_screens: [], rotation_interval: 45 } } }))
      .toMatchObject({ display_mode: 'waitlist', rotation_interval: 45, saved: true });
  });
});

const S = {
  manager: staffRow('mgr-a', 12, 'manager'),
  floor: staffRow('floor-a', 12, 'floor'),
  dealer: staffRow('dealer-a', 12, 'dealer'),
};
const TV = { id: 'd-1', venue_id: 12, device_id: 'tv-12-a', device_name: 'Rail TV', device_type: 'tv', display_mode: 'promotions', rotation_screens: ['waitlist'], rotation_interval: 30, config: { brand: 'keep-me' }, last_heartbeat: null, is_online: false };
const TV2 = { id: 'd-2', venue_id: 12, device_id: 'tv-12-b', device_name: 'Bar TV', device_type: 'monitor', display_mode: 'leaderboard', rotation_screens: [], rotation_interval: 60, config: { standard: { display_mode: 'waitlist', rotation_screens: [], rotation_interval: 45 }, schedule_hold_at: '2026-12-11T16:00:00Z' } };
const TABLET = { id: 'd-3', venue_id: 12, device_id: 'tablet-12-table-1', device_name: 'Table 1', device_type: 'tablet', display_mode: 'tables', rotation_screens: [], rotation_interval: 30, config: null };
const OTHER = { id: 'd-4', venue_id: 99, device_id: 'tv-99-a', device_name: 'Other Room', device_type: 'tv', display_mode: 'tables', rotation_screens: [], rotation_interval: 30, config: null };

const tv = (id) => harness.db.tables.commander_table_displays.find((d) => d.device_id === id);
const patch = async (who, body, id = 'tv-12-a') => call(config, { method: 'PATCH', query: { deviceId: id }, headers: await staffHeader(S[who]), body });
const get = async (who, id = 'tv-12-a') => call(config, { method: 'GET', query: { deviceId: id }, headers: await staffHeader(S[who]) });

beforeEach(() => {
  clearVenueTimeZoneCache();
  const db = resetCmdg({
    commander_staff: Object.values(S),
    commander_table_displays: [{ ...TV }, JSON.parse(JSON.stringify(TV2)), { ...TABLET }, { ...OTHER }],
    commander_tables: [],
    poker_venues: [{ id: 12, timezone: CHI, state: 'TX' }],
    commander_venue_settings: [{ venue_id: 12, updated_at: '2026-12-10T18:00:00.000Z', desk_customization: { theme: 'cobalt', tc_config: { tv_takeover: { id: 'tk-1', kind: 'announcement', headline: 'Live', expires_at: '2099-01-01T00:00:00Z', reload_nonce: '1' } } } }],
    commander_activity_log: [],
  });
  db.uniqueKeys = { commander_venue_settings: ['venue_id'] };
});
afterEach(() => { vi.useRealTimers(); });

describe('PATCH /config: schedule, standard and hold inside the existing config JSON', () => {
  it('allowed: a floor session saves a schedule; other config keys are kept', async () => {
    const res = await patch('floor', { tv_schedule: SCHED });
    expect(res.statusCode).toBe(200);
    expect(tv('tv-12-a').config.brand).toBe('keep-me');
    expect(tv('tv-12-a').config.tv_schedule.slots).toHaveLength(2);
    expect(tv('tv-12-a').config.tv_schedule.dim_when_closed).toBe(true);
  });

  it('restricted: a dealer cannot save a schedule; a bad schedule is refused and nothing changes', async () => {
    expect((await patch('dealer', { tv_schedule: SCHED })).statusCode).toBe(403);
    const bad = await patch('manager', { tv_schedule: { slots: [{ start: '25:00', end: '02:00', display_mode: 'waitlist' }] } });
    expect(bad.statusCode).toBe(400);
    expect(tv('tv-12-a').config).toEqual({ brand: 'keep-me' });
  });

  it('allowed: clearing the schedule with null removes only the schedule', async () => {
    await patch('manager', { tv_schedule: SCHED });
    expect((await patch('manager', { tv_schedule: null })).statusCode).toBe(200);
    expect(tv('tv-12-a').config).toEqual({ brand: 'keep-me' });
  });

  it('allowed: Save As Standard records the current screen', async () => {
    expect((await patch('floor', { display_mode: 'waitlist', save_as_standard: true })).statusCode).toBe(200);
    expect(tv('tv-12-a').config.standard).toEqual({ display_mode: 'waitlist', rotation_screens: ['waitlist'], rotation_interval: 30 });
    expect(tv('tv-12-a').config.brand).toBe('keep-me');
  });

  it('a screen sent by hand while a schedule is on records the hold; without a schedule nothing is added', async () => {
    expect((await patch('floor', { display_mode: 'tables' })).statusCode).toBe(200);
    expect(tv('tv-12-a').config.schedule_hold_at).toBeUndefined();
    await patch('floor', { tv_schedule: SCHED });
    await patch('floor', { display_mode: 'dealers' });
    expect(typeof tv('tv-12-a').config.schedule_hold_at).toBe('string');
  });
});

describe('GET /config: what the TV polls', () => {
  it('answers the scheduled screen and dimmed in venue time, keeping the stored values', async () => {
    await patch('manager', { tv_schedule: SCHED });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T15:30:00Z')); // 09:30 Chicago
    let d = (await get('dealer')).body.data.display;
    expect(d).toMatchObject({ display_mode: 'waitlist', stored_display_mode: 'promotions', dimmed: false, schedule_slot: 'Morning' });
    vi.setSystemTime(new Date('2026-12-11T11:00:00Z')); // 05:00 Chicago, closed
    d = (await get('dealer')).body.data.display;
    expect(d).toMatchObject({ display_mode: 'promotions', dimmed: true, schedule_slot: null });
  });

  it('a TV with no schedule reads exactly what is stored, with dimmed false', async () => {
    const d = (await get('dealer')).body.data.display;
    expect(d).toMatchObject({ display_mode: 'promotions', rotation_screens: ['waitlist'], dimmed: false, schedule_slot: null });
  });
});

describe('POST /takeover reset_all_tvs', () => {
  const reset = async (who) => call(takeover, { method: 'POST', headers: await staffHeader(S[who]), body: { venue_id: 12, action: 'reset_all_tvs' } });

  it('restricted: a floor session cannot reset every TV; nothing changes', async () => {
    const res = await reset('floor');
    expect(res.statusCode).toBe(403);
    expect(tv('tv-12-a').display_mode).toBe('promotions');
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.tv_takeover.id).toBe('tk-1');
  });

  it('allowed: a manager clears the takeover and returns each TV to its standard, per device', async () => {
    const res = await reset('manager');
    expect(res.statusCode).toBe(200);
    const { devices, failed, reload_nonce: nonce } = res.body.data;
    expect(failed).toBe(0);
    expect(devices.map((d) => d.device_id).sort()).toEqual(['tv-12-a', 'tv-12-b']);
    expect(devices.every((d) => d.ok)).toBe(true);
    // No saved standard: the pairing default playlist. Other config keys kept.
    expect(tv('tv-12-a')).toMatchObject({ display_mode: 'rotation', rotation_screens: ['waitlist', 'high_hand', 'promotions'], rotation_interval: 30 });
    expect(tv('tv-12-a').config.brand).toBe('keep-me');
    // Saved standard used; the hand-sent hold is dropped so its schedule resumes.
    expect(tv('tv-12-b')).toMatchObject({ display_mode: 'waitlist', rotation_interval: 45 });
    expect(tv('tv-12-b').config.schedule_hold_at).toBeUndefined();
    // Tablets and another room's TV untouched.
    expect(tv('tablet-12-table-1').display_mode).toBe('tables');
    expect(tv('tv-99-a').display_mode).toBe('tables');
    const tc = harness.db.tables.commander_venue_settings[0].desk_customization;
    expect(tc.tc_config.tv_takeover.id).toBe(null);
    expect(tc.tc_config.tv_takeover.reload_nonce).toBe(nonce);
    expect(tc.theme).toBe('cobalt');
    expect(harness.db.tables.commander_activity_log.at(-1).event_type).toBe('tv_fleet_reset');
  });
});

describe('waitlist board SmarterDesign preset', async () => {
  const { SMARTERDESIGN_WAITLIST_COLORS, applySmarterDesignWaitlistColors, isSmarterDesignWaitlistColors } = await import('../../src/lib/commander/waitlistBoardPreset');
  const { SD_SWATCHES, DESK_COLOR_KEYS } = await import('../../src/lib/commander/sdPalette');

  it('every preset colour is an approved swatch and covers exactly the six board colour keys', () => {
    const approved = SD_SWATCHES.map((s) => s.hex);
    expect(Object.keys(SMARTERDESIGN_WAITLIST_COLORS).sort()).toEqual([...DESK_COLOR_KEYS].sort());
    for (const hex of Object.values(SMARTERDESIGN_WAITLIST_COLORS)) expect(approved).toContain(hex);
  });

  it('applying it changes only the colours; logo, ticker, game types, font size and unknown keys are kept', () => {
    const saved = { headerColor: '#3A8FC0', accentColor: '#86DAFF', bgColor: '#000000', cardBgColor: '#040D18', textColor: '#FFFFFF', borderColor: '#BDD0E2', logoUrl: 'https://x/logo.png', tickerMessage: 'Hi', gameTypes: ['NLH'], playerFontSize: 34, tc_config: { a: 1 } };
    const next = applySmarterDesignWaitlistColors(saved);
    expect(next).toEqual({ ...saved, ...SMARTERDESIGN_WAITLIST_COLORS });
    expect(saved.headerColor).toBe('#3A8FC0');
    expect(isSmarterDesignWaitlistColors(next)).toBe(true);
    expect(isSmarterDesignWaitlistColors(saved)).toBe(false);
  });
});
