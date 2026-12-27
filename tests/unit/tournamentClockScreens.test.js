import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import { clockRehearsal } from '../../src/lib/commander/clockRehearsal';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: config } = await import('../../pages/api/displays/[deviceId]/config');
const { default: heartbeat } = await import('../../pages/api/displays/heartbeat');
const { default: status } = await import('../../pages/api/displays/status');
const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');
const { default: floorView } = await import('../../pages/api/tournaments/[id]/floor-view');
const floor = staffRow('floor', 12, 'floor');
const local = '00000000-0000-4000-8000-000000000001';
const foreign = '00000000-0000-4000-8000-000000000002';
const tv = { id: 'tv', device_id: 'screen', venue_id: 12, config: { unrelated: true } };
const headers = () => staffHeader(floor);

beforeEach(() => {
  harness.reset({
    commander_staff: [floor],
    commander_table_displays: [tv],
    commander_tournaments: [
      {id:local, venue_id:12, name:'Nightly', status:'scheduled', settings:{clock_preset_id:'saved'}},
      {id:foreign, venue_id:34, status:'scheduled'},
    ],
    commander_clock_presets: [
      {id:'saved', venue_id:12, theme:{text:'#FFFFFF',internal:'private'}, display_options:{show_next_round:true,private:'omit'}},
    ],
  });
});

it('keeps the requested assignment separate from the venue-authenticated report of what the TV rendered', async () => {
  const assign = id => headers().then(h => call(config, {method:'PATCH', headers:h, query:{deviceId:'screen'}, body:{clock_tournament_id:id,display_mode:'clock'}}));
  expect((await assign(foreign)).statusCode).toBe(400);
  expect((await assign(local)).statusCode).toBe(200);
  const report = (screen, tournament_id) => headers().then(h => call(heartbeat, {method:'POST', headers:h, body:{device_id:'screen',venue_id:12,screen,tournament_id}}));
  expect((await report('clock', foreign)).statusCode).toBe(400);
  expect((await report('waitlist', null)).statusCode).toBe(200);
  const [row] = harness.db.tables.commander_table_displays;
  expect(row).toMatchObject({clock_tournament_id:local, reported_screen:'waitlist',reported_tournament_id:null,config:{unrelated:true}});
  expect((await report('clock', local)).statusCode).toBe(200);
  const res = await call(status, {headers:await headers(), query:{venue_id:12}});
  expect(res.body.data[0]).toMatchObject({is_online:true,clock_tournament_id:local,reported_screen:'clock',reported_tournament_id:local});
  expect(Date.parse(res.body.data[0].reported_at)).toBeGreaterThan(0);
  expect((await assign(null)).statusCode).toBe(200);
  expect(row.reported_tournament_id).toBe(local);
});

it('publishes only rendering fields for the assigned room preset on the public clock', async () => {
  const read = () => call(clock, {query:{id:local,include:'preset'}});
  const res = await read();
  expect(res.statusCode).toBe(200);
  expect(res.body.data.preset).toEqual({id:'saved',theme:{text:'#FFFFFF'},display_options:{show_next_round:true}});
  harness.db.tables.commander_clock_presets[0].venue_id = 34;
  expect((await read()).body.data.preset).toBeNull();
});

it('names the venue on both public and staff clocks without exposing the joined venue record', async () => {
  harness.db.tables.commander_tournaments[0].poker_venues = { id:12, name: 'Club JAQK', logo_url:'https://example.com/jaqk.png', private_note: 'omit' };
  const reads = [
    await call(clock, { query: { id: local, include: 'preset' } }),
    await call(floorView, { headers: await headers(), query: { id: local, include: 'clock,preset' } }),
  ];
  for (const res of reads) {
    expect(res.statusCode).toBe(200);
    expect(res.body.data.tournament.venue_name).toBe('Club JAQK');
    expect(res.body.data.tournament.venue_logo_url).toBe('https://example.com/jaqk.png');
    expect(res.body.data.tournament).not.toHaveProperty('poker_venues');
    expect(res.body.data.tournament).not.toHaveProperty('private_note');
  }
});

it('does not inherit a mismatched or unsafe venue logo in either clock feed', async () => {
  for (const venue of [{id:34,name:'Other Room',logo_url:'https://example.com/other.png'}, {id:12,name:'Club JAQK',logo_url:'javascript:alert(1)'}]) {
    harness.db.tables.commander_tournaments[0].poker_venues=venue;
    const reads=[await call(clock,{query:{id:local}}),await call(floorView,{headers:await headers(),query:{id:local,include:'clock'}})];
    for(const res of reads) {
      expect(res.statusCode).toBe(200);
      expect(res.body.data.tournament.venue_logo_url).toBe('');
      expect(JSON.stringify(res.body)).not.toContain('Other Room');
    }
  }
});

it('returns fresh assigned presets from the staff endpoint and preserves opt-in and venue scope', async () => {
  const session = await headers();
  const read = (include, id = local) => call(floorView, { headers: session, query: { id, include } });
  expect((await read('clock')).body.data).not.toHaveProperty('preset');
  expect((await read('clock,preset', foreign)).statusCode).toBe(403);
  expect((await read('clock,preset')).body.data.preset.theme.text).toBe('#FFFFFF');
  harness.db.tables.commander_clock_presets[0].theme = { text: '#86DAFF' };
  expect((await read('clock,preset')).body.data.preset.theme.text).toBe('#86DAFF');
  harness.db.tables.commander_clock_presets[0].venue_id = 34;
  expect((await read('clock,preset')).body.data.preset).toBeNull();
});

it('distinguishes a cleared assignment from a missing preset read on both clock feeds', async () => {
  const session = await headers();
  const reads = () => Promise.all([
    call(clock, { query: { id: local, include: 'preset' } }),
    call(floorView, { headers: session, query: { id: local, include: 'clock,preset' } }),
  ]);
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    harness.db.failTables.commander_clock_presets = true;
    for (const res of await reads()) {
      expect(res.statusCode).toBe(200);
      expect(res.body.data.clock).toBeTruthy();
      expect(res.body.data.preset).toBeUndefined();
    }
  } finally {
    warnings.mockRestore();
  }
  harness.db.tables.commander_tournaments[0].settings = {};
  // Scheduled Layouts (2026-12-13): an event without its own preset follows the
  // room schedule, its type (Clock Builder Phase 4) and the default, so an unreadable store still keeps the last preset.
  for (const res of await reads()) {
    expect(res.statusCode).toBe(200);
    expect(res.body.data.preset).toBeUndefined();
  }
  harness.db.failTables.commander_clock_presets = false;
  for (const res of await reads()) {
    expect(res.statusCode).toBe(200);
    expect(res.body.data.preset).toBeNull();
    expect(res.body.data.preset_rule).toMatchObject({ source: 'none' });
  }
});

it('uses the selected event’s stored levels and reports a missing scheduled break', () => {
  const event = {blind_structure:JSON.stringify([{small_blind:25,big_blind:50,duration_minutes:10}])};
  expect(clockRehearsal(event,'level',42).clock.clock_state.remaining_seconds).toBe(600);
  expect(clockRehearsal(event,'break',42)).toBeNull();
});

it('separates offline TVs, stale or missing reports, and a fresh report for the wrong screen', async () => {
  const { clockScreenStatus } = await import('../../src/lib/commander/clockScreenStatus');
  const now = Date.parse('2026-12-10T21:30:00Z');
  const stamp = new Date(now).toISOString();
  const device = { is_online: true, last_heartbeat: stamp, clock_tournament_id: local, reported_tournament_id: local, reported_screen: 'clock', reported_at: stamp };
  const read = patch => clockScreenStatus({ ...device, ...patch }, now);
  expect(read({})).toBe('Showing Assigned Event');
  expect(read({ last_heartbeat: new Date(now-120000).toISOString() })).toBe('Screen Offline');
  expect(read({ reported_at: new Date(now-120000).toISOString() })).toBe('Screen Report Is Stale');
  expect(read({ reported_at: null })).toBe('Awaiting First Screen Report');
  expect(read({ reported_screen: 'waitlist' })).toBe('TV Is Showing Another Screen');
  expect(read({ reported_tournament_id: foreign })).toBe('TV Is Showing A Different Event');
  expect(read({ reported_tournament_id: null })).toBe('TV Has Not Confirmed Its Event');
});

it('preserves the confirmed time of a manual break and excludes private clock payload fields', async () => {
  const { confirmedClock } = await import('../../src/lib/commander/clockScreenStatus');
  const serverNow = Date.parse('2026-12-10T21:30:00Z');
  const payload = { tournament:{ id:local,name:'Final',settings:{} },clock:{clock_state:{remaining_seconds:28,status:'paused'}},
    server_now_ms:serverNow,alerts:{on_break:true,break_ends_at:new Date(serverNow + 58000).toISOString()},stats:{players:['Private']} };
  expect(confirmedClock(payload, local, serverNow+800)).toEqual({eventId:local,name:'Final',confirmedAt:serverNow,seconds:58,status:'Break'});
  expect(confirmedClock(payload, foreign, serverNow)).toBeNull();
});

it('Clock Setup scopes rehearsal URLs to the active room without mutating a live event', () => {
  const source = readFileSync(new URL('../../pages/commander/clock-setup.js', import.meta.url), 'utf8');
  const body = source.split('const openLiveClockPreview = (presetId) => {')[1].split('\n    };')[0];
  const opened = [];
  const run = new Function('staff', 'previewTournamentId', 'previewScene', 'previewEvents', 'window', 'presetId', body);
  for (const scene of ['level', 'break']) {
    run({ venue_id: 12 }, local, scene, [{ id:local, settings:{ clock_preset_id:'saved' } }], {open:(...args)=>opened.push(args)});
    const url = new URL(opened.at(-1)[0], 'https://commander.example');
    expect(url.searchParams.get('venue_id')).toBe('12');
    expect(url.searchParams.get('scene')).toBe(scene);
    expect(url.searchParams.get('preset')).toBe('saved');
    expect(url.searchParams.get('preview')).toBe('1');
    expect(opened.at(-1).slice(1)).toEqual(['_blank', 'noopener']);
  }
});

it('serves the same rounded prizes to staff and paired clocks', async () => {
  Object.assign(harness.db.tables.commander_tournaments[0], {
    actual_prizepool: 16000, settings: { payout_denomination: 5 },
    payout_structure: [{ place: 1, percentage: 96.65 }, { place: 2, percentage: 3.35 }],
  });
  const staff = await call(floorView, { headers: await headers(), query: { id: local, include: 'stats,clock' } });
  const paired = await call(clock, { query: { id: local, include: 'payouts' } });
  expect(staff.body.data.stats.payouts.map(row => row.amount)).toEqual([15465, 535]);
  expect(staff.body.data.stats.payouts).toMatchObject([{position:1,amount:15465},{position:2,amount:535}]);
  expect(paired.body.data.payouts.places.map(row => row.amount)).toEqual([15465, 535]);
});
