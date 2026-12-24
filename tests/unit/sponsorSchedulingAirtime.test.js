/**
 * Tournament Clock Builder Phase 5 (2026-12-13): sponsor scheduling, screen
 * time recording on paired room TVs, and the Sponsor Report.
 *
 * Rules: src/lib/commander/sponsorSchedule.js, src/lib/commander/sponsorAirtime.js
 * Route:  pages/api/displays/sponsor-airtime.js
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  cleanSponsorWeight, cleanSponsorWindows, inSponsorWindows, sponsorShares, sponsorWindowLabel, weightedSponsorOrder,
} from '../../src/lib/commander/sponsorSchedule';
import { filterEligibleSponsorSlides, sanitizeDisplaySlide, sanitizeDisplaySlides } from '../../src/lib/commander/tvSlides';
import { clockSponsorsFromSlides } from '../../src/lib/commander/useClockTileFeeds';
import {
  SPONSOR_AIRTIME_ACTION, boundTvDeviceId, buildSponsorReportCsv, cleanAirtimeReport, cleanReportRange, createAirtimeMeter,
  dayInZone, formatAirtime, summarizeSponsorAirtime,
} from '../../src/lib/commander/sponsorAirtime';

const floorCaller = vi.hoisted(() => ({ value: { kind: 'none' } }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/deviceCredential', async (original) => ({
  ...(await original()),
  resolveFloorCaller: async () => floorCaller.value,
}));

const { default: airtimeRoute } = await import('../../pages/api/displays/sponsor-airtime');

// Local wall times, so the checks hold in any test time zone. 2026-12-18 is a Friday.
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute);

describe('share of rotation', () => {
  it('cleans weights to 1 through 10', () => {
    expect(cleanSponsorWeight(undefined)).toBe(1);
    expect(cleanSponsorWeight('3')).toBe(3);
    expect(cleanSponsorWeight(0)).toBe(1);
    expect(cleanSponsorWeight(99)).toBe(10);
    expect(cleanSponsorWeight('nope')).toBe(1);
  });

  it('shows each sponsor by its weight, spread evenly, and keeps the saved order for equal shares', () => {
    const a = { id: 'a', weight: 3 }, b = { id: 'b' }, c = { id: 'c', weight: 2 };
    const order = weightedSponsorOrder([a, b, c]).map(s => s.id);
    expect(order).toHaveLength(6);
    expect(order.filter(id => id === 'a')).toHaveLength(3);
    expect(order.filter(id => id === 'b')).toHaveLength(1);
    expect(order.filter(id => id === 'c')).toHaveLength(2);
    // Never one long block for the heaviest sponsor.
    expect(order.join('')).not.toContain('aaa');
    expect(weightedSponsorOrder([{ id: 'x' }, { id: 'y' }, { id: 'z' }]).map(s => s.id)).toEqual(['x', 'y', 'z']);
    expect(weightedSponsorOrder([])).toEqual([]);
    expect(sponsorShares([a, b, c])).toEqual([50, 17, 33]);
  });

  it('caps a long cycle and still gives every sponsor a turn', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, weight: i === 0 ? 10 : 10 }));
    const order = weightedSponsorOrder(many);
    expect(order.length).toBeLessThanOrEqual(60);
    expect(new Set(order.map(s => s.id)).size).toBe(20);
  });
});

describe('time windows', () => {
  it('validates windows', () => {
    expect(cleanSponsorWindows(undefined)).toEqual({ ok: true, windows: [], error: '' });
    expect(cleanSponsorWindows([{ days: [5, 5, 6, 9], start: '18:00', end: '02:00' }]).windows).toEqual([{ days: [5, 6], start: '18:00', end: '02:00' }]);
    expect(cleanSponsorWindows([{ start: '18:00', end: '23:00' }]).windows[0].days).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(cleanSponsorWindows([{ start: '25:00', end: '23:00' }]).ok).toBe(false);
    expect(cleanSponsorWindows([{ start: '18:00', end: '18:00' }]).ok).toBe(false);
    expect(cleanSponsorWindows(new Array(5).fill({ start: '01:00', end: '02:00' })).ok).toBe(false);
    expect(cleanSponsorWindows('all day').ok).toBe(false);
  });

  it('matches daytime and past-midnight windows by day and time', () => {
    const evenings = { time_windows: [{ days: [5], start: '18:00', end: '02:00' }] };
    expect(inSponsorWindows(evenings, at(18, 19))).toBe(true); // Friday 19:00
    expect(inSponsorWindows(evenings, at(18, 17, 59))).toBe(false);
    expect(inSponsorWindows(evenings, at(19, 1, 30))).toBe(true); // Saturday 01:30 is still Friday night
    expect(inSponsorWindows(evenings, at(19, 2))).toBe(false);
    expect(inSponsorWindows(evenings, at(19, 19))).toBe(false); // Saturday evening is not listed
    const lunch = { time_windows: [{ days: [1, 2, 3, 4, 5], start: '11:00', end: '14:00' }] };
    expect(inSponsorWindows(lunch, at(17, 12))).toBe(true); // Thursday
    expect(inSponsorWindows(lunch, at(20, 12))).toBe(false); // Sunday
    expect(inSponsorWindows({}, at(20, 3))).toBe(true);
    expect(sponsorWindowLabel({ days: [5, 6], start: '18:00', end: '02:00' })).toBe('Fri Sat 18:00 To 02:00');
    expect(sponsorWindowLabel({ days: [0, 1, 2, 3, 4, 5, 6], start: '11:00', end: '14:00' })).toBe('Every Day 11:00 To 14:00');
  });

  it('is stored on the slide and honoured with the active dates by every sponsor reader', () => {
    const { slide } = sanitizeDisplaySlide({ id: 'sp-1', title: 'Grill', category: 'sponsor', sponsor_name: 'Grill', weight: 4,
      start_date: '2026-12-15', end_date: '2026-12-31', time_windows: [{ days: [5], start: '18:00', end: '23:00' }] });
    expect(slide).toMatchObject({ weight: 4, time_windows: [{ days: [5], start: '18:00', end: '23:00' }], start_date: '2026-12-15' });
    // A slide without the new fields is stored exactly as before.
    const plain = sanitizeDisplaySlide({ id: 'f-1', title: 'Flyer' }).slide;
    expect(plain).not.toHaveProperty('weight');
    expect(plain).not.toHaveProperty('time_windows');
    expect(sanitizeDisplaySlides([{ id: 'x', title: 'X', time_windows: [{ start: 'bad', end: '01:00' }] }]).ok).toBe(false);

    const slides = [slide, { id: 'sp-2', title: 'Always On', category: 'sponsor', sponsor_name: 'Always' }];
    expect(filterEligibleSponsorSlides(slides, { now: at(18, 19) }).map(s => s.id)).toEqual(['sp-1', 'sp-2']);
    expect(filterEligibleSponsorSlides(slides, { now: at(18, 12) }).map(s => s.id)).toEqual(['sp-2']); // outside the window
    expect(filterEligibleSponsorSlides(slides, { now: at(14, 19) }).map(s => s.id)).toEqual(['sp-2']); // before the start date (a Sunday anyway)
    expect(filterEligibleSponsorSlides([{ ...slide, start_date: '2026-12-01' }], { now: at(11, 19) }).map(s => s.id)).toEqual(['sp-1']); // Friday 11 Dec

    // The Sponsor Logos tile: in its window, by its share.
    const tile = clockSponsorsFromSlides(slides, { now: at(18, 19) });
    expect(tile.map(s => s.id)).toEqual(['sp-1', 'sp-1', 'sp-2', 'sp-1', 'sp-1']);
    expect(clockSponsorsFromSlides(slides, { now: at(18, 12) }).map(s => s.id)).toEqual(['sp-2']);
  });
});

describe('screen time meter', () => {
  it('measures only what was on screen while the page was visible', () => {
    const meter = createAirtimeMeter();
    meter.show('clock', 'sp-1', 0);
    meter.show('clock', 'sp-2', 30_000);
    meter.show('slides', 'sp-1', 30_000);
    meter.setVisible(false, 40_000); // TV input switched away
    meter.setVisible(true, 100_000);
    meter.show('clock', null, 110_000);
    meter.show('preview', 'sp-1', 0); // unknown surface ignored
    meter.show('clock', 'bad id!', 0); // unsafe id ignored
    expect(meter.drain(120_000)).toEqual({
      clock: { 'sp-1': [30, 1], 'sp-2': [20, 2] },
      slides: { 'sp-1': [30, 2] },
    });
    // Drained totals start again; what is on screen keeps running.
    expect(meter.drain(130_000)).toEqual({ slides: { 'sp-1': [10, 0] } });
    expect(meter.current('slides')).toBe('sp-1');
  });

  it('carries part seconds into the next row instead of losing them', () => {
    const meter = createAirtimeMeter();
    meter.show('clock', 'sp-1', 0);
    expect(meter.drain(1500)).toEqual({ clock: { 'sp-1': [1, 1] } });
    expect(meter.drain(2000)).toEqual({ clock: { 'sp-1': [1, 0] } });
  });
});

describe('report checks and totals', () => {
  const slides = [{ id: 'sp-1', sponsor_name: 'Prime Grill', title: 'Steak' }, { id: 'sp-2', title: 'Rail Bar' }];

  it('keeps only the room sponsors, with names from the room, within the time that passed', () => {
    const clean = cleanAirtimeReport({ surface: 'clock', sponsors: { 'sp-1': [400, 3], 'sp-2': [700, 2], 'sp-9': [50, 1] } }, { slides, allowedSeconds: 900 });
    expect(clean).toMatchObject({ ok: true, surface: 'clock' });
    expect(clean.sponsors).toEqual([
      { id: 'sp-1', name: 'Prime Grill', seconds: 400, appearances: 3 },
      { id: 'sp-2', name: 'Rail Bar', seconds: 500, appearances: 2 },
    ]);
    expect(cleanAirtimeReport({ surface: 'clock', sponsors: { 'sp-1': [5000, 1] } }, { slides, allowedSeconds: 60 }).sponsors[0].seconds).toBe(60);
    expect(cleanAirtimeReport({ surface: 'stream', sponsors: { 'sp-1': [5, 1] } }, { slides }).ok).toBe(false);
    expect(cleanAirtimeReport({ surface: 'clock', sponsors: { 'sp-9': [5, 1] } }, { slides }).ok).toBe(false);
    expect(cleanAirtimeReport({ surface: 'clock', sponsors: [] }, { slides }).ok).toBe(false);
  });

  it('only a TV credential bound to a screen counts as a room TV', () => {
    expect(boundTvDeviceId({ kind: 'tv', device_id: 'tv-abc', table_number: null })).toBe('tv-abc');
    expect(boundTvDeviceId({ kind: 'kiosk', pairing_id: 'tv-room-1', table_number: null })).toBe('tv-room-1');
    expect(boundTvDeviceId({ kind: 'kiosk', pairing_id: 'desk-1', table_number: null })).toBe(null);
    expect(boundTvDeviceId({ kind: 'tablet', table_number: 4 })).toBe(null);
    expect(boundTvDeviceId(null)).toBe(null);
  });

  it('validates the date range', () => {
    expect(cleanReportRange('2026-12-01', '2026-12-07')).toMatchObject({ ok: true, days: 7 });
    expect(cleanReportRange('2026-12-07', '2026-12-01').ok).toBe(false);
    expect(cleanReportRange('2026-01-01', '2026-12-31').ok).toBe(false);
    expect(cleanReportRange('', '2026-12-31').ok).toBe(false);
  });

  it('totals screen time, appearances and screens per sponsor by the room date, and exports a safe CSV', () => {
    const row = (created_at, screen, surface, sponsors) => ({ created_at, details: { device_id: screen, screen, surface, sponsors } });
    const rows = [
      row('2026-12-12T04:30:00Z', 'Bar TV', 'clock', [{ name: 'Prime Grill', seconds: 600, appearances: 10 }]), // 11 Dec 22:30 in Chicago
      row('2026-12-12T18:00:00Z', 'Bar TV', 'clock', [{ name: 'Prime Grill', seconds: 300, appearances: 4 }, { name: '=Rail Bar', seconds: 100, appearances: 2 }]),
      row('2026-12-12T19:00:00Z', 'Main TV', 'slides', [{ name: 'prime grill', seconds: 200, appearances: 1 }]),
      row('2026-12-14T07:00:00Z', 'Main TV', 'clock', [{ name: 'Prime Grill', seconds: 999, appearances: 9 }]), // 14 Dec 01:00, after the range
    ];
    const summary = summarizeSponsorAirtime(rows, { from: '2026-12-12', to: '2026-12-13', timeZone: 'America/Chicago' });
    expect(summary.totalSeconds).toBe(600);
    expect(summary.totalAppearances).toBe(7);
    expect(summary.screenCount).toBe(2);
    expect(summary.sponsors.map(s => [s.name, s.seconds, s.appearances, s.share, s.days])).toEqual([
      ['Prime Grill', 500, 5, 83.3, 1],
      ['=Rail Bar', 100, 2, 16.7, 1],
    ]);
    expect(summary.sponsors[0]).toMatchObject({ clockSeconds: 300, slideSeconds: 200 });
    expect(summary.sponsors[0].screens).toEqual([{ name: 'Bar TV', seconds: 300, appearances: 4 }, { name: 'Main TV', seconds: 200, appearances: 1 }]);
    expect(dayInZone('2026-12-12T04:30:00Z', 'America/Chicago')).toBe('2026-12-11');
    // A 4 AM rollover keeps 2 AM with the night before.
    expect(dayInZone('2026-12-12T08:00:00Z', 'America/Chicago', 4)).toBe('2026-12-11');
    expect(dayInZone('2026-12-12T08:00:00Z', 'America/Chicago', 0)).toBe('2026-12-12');

    const csv = buildSponsorReportCsv(summary).split('\n');
    expect(csv[0]).toBe('From,To,Sponsor,Screen,Screen Time (Seconds),Screen Time,Appearances,Share Of Screen Time (%),Days Shown');
    expect(csv).toContain('2026-12-12,2026-12-13,Prime Grill,All Screens,500,8m 20s,5,83.3,1');
    expect(csv).toContain('2026-12-12,2026-12-13,Prime Grill,Bar TV,300,5m 00s,4,,');
    expect(csv.find(line => line.includes('Rail Bar'))).toContain("'=Rail Bar");
    expect(formatAirtime(3725)).toBe('1h 02m 05s');
    expect(JSON.stringify(summary)).not.toMatch(/player/i);
  });
});

describe('sponsor screen time route', () => {
  const ROOM = 12;
  const desk = { display_slides: [{ id: 'sp-1', title: 'Steak', sponsor_name: 'Prime Grill', category: 'sponsor' }] };
  const tv = (deviceId = 'tv-bar', venue = ROOM) => ({ kind: 'device', venue_id: venue, device: { kind: 'tv', device_id: deviceId, table_number: null } });
  const body = { surface: 'clock', sponsors: { 'sp-1': [300, 5], 'sp-x': [60, 1] } };
  const rows = () => (harness.db.tables.commander_system_log || []).filter(r => r.action === SPONSOR_AIRTIME_ACTION);

  beforeEach(() => {
    harness.reset({
      commander_staff: ['owner', 'manager', 'floor'].map(role => staffRow(`s-${role}`, ROOM, role)),
      commander_venue_settings: [{ venue_id: ROOM, desk_customization: desk, updated_at: '2026-12-13T00:00:00Z' }],
      commander_table_displays: [{ device_id: 'tv-bar', venue_id: ROOM, device_name: 'Bar TV' }],
      commander_system_log: [],
    });
    floorCaller.value = { kind: 'none' };
  });

  it('records a paired, registered room TV with names from the room records', async () => {
    floorCaller.value = tv();
    const res = await call(airtimeRoute, { method: 'POST', headers: { 'x-device-credential': 'token' }, body });
    expect(res.statusCode).toBe(201);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      venue_id: ROOM,
      details: { device_id: 'tv-bar', screen: 'Bar TV', surface: 'clock', sponsors: [{ id: 'sp-1', name: 'Prime Grill', seconds: 300, appearances: 5 }] },
    });
  });

  it('never counts staff screens, previews without a TV credential, tablets, unregistered or other-room TVs', async () => {
    const staff = await staffHeader(harness.db.tables.commander_staff[0]);
    expect((await call(airtimeRoute, { method: 'POST', headers: staff, body })).statusCode).toBe(403);
    expect((await call(airtimeRoute, { method: 'POST', headers: {}, body })).statusCode).toBe(401);
    floorCaller.value = { kind: 'device', venue_id: ROOM, device: { kind: 'tablet', table_number: 3 } };
    expect((await call(airtimeRoute, { method: 'POST', headers: { 'x-device-credential': 't' }, body })).statusCode).toBe(403);
    floorCaller.value = tv('tv-unknown');
    expect((await call(airtimeRoute, { method: 'POST', headers: { 'x-device-credential': 't' }, body })).statusCode).toBe(404);
    floorCaller.value = tv('tv-bar', 99);
    expect((await call(airtimeRoute, { method: 'POST', headers: { 'x-device-credential': 't' }, body })).statusCode).toBe(404);
    floorCaller.value = tv();
    expect((await call(airtimeRoute, { method: 'POST', headers: { 'x-device-credential': 't' }, body: { surface: 'clock', sponsors: { 'sp-x': [5, 1] } } })).statusCode).toBe(400);
    expect(rows()).toHaveLength(0);
  });

  it('caps a TV at the time since its last row on that surface', async () => {
    floorCaller.value = tv();
    harness.db.tables.commander_system_log.push({ venue_id: ROOM, action: SPONSOR_AIRTIME_ACTION, created_at: new Date(Date.now() - 60_000).toISOString(),
      details: { device_id: 'tv-bar', surface: 'clock', sponsors: [] } });
    const res = await call(airtimeRoute, { method: 'POST', headers: { 'x-device-credential': 't' }, body });
    expect(res.statusCode).toBe(201);
    const seconds = rows().at(-1).details.sponsors[0].seconds;
    expect(seconds).toBeGreaterThanOrEqual(60);
    expect(seconds).toBeLessThanOrEqual(66);
  });

  it('gives the Sponsor Report to owners and managers of the room only', async () => {
    floorCaller.value = tv();
    await call(airtimeRoute, { method: 'POST', headers: { 'x-device-credential': 't' }, body });
    // A range of a day either side of today covers the row in any room time zone.
    const day = ms => new Date(ms).toISOString().slice(0, 10);
    const q = { from: day(Date.now() - 86400000), to: day(Date.now() + 86400000) };
    const today = q.to;
    for (const role of ['owner', 'manager']) {
      const res = await call(airtimeRoute, { method: 'GET', headers: await staffHeader(harness.db.tables.commander_staff.find(r => r.role === role)), query: q });
      expect(res.statusCode, role).toBe(200);
      expect(res.body.data.sponsors.map(s => s.name)).toEqual(['Prime Grill']);
      expect(res.body.data.sponsors[0].screens[0].name).toBe('Bar TV');
    }
    const floor = await staffHeader(harness.db.tables.commander_staff.find(r => r.role === 'floor'));
    expect((await call(airtimeRoute, { method: 'GET', headers: floor, query: q })).statusCode).toBe(403);
    const owner = await staffHeader(harness.db.tables.commander_staff[0]);
    expect((await call(airtimeRoute, { method: 'GET', headers: owner, query: { ...q, venue_id: '99' } })).statusCode).toBe(403);
    expect((await call(airtimeRoute, { method: 'GET', headers: owner, query: { from: 'x', to: today } })).statusCode).toBe(400);
  });
});
