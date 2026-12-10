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
  expect((await read()).body.data.preset).toBeUndefined();
});

it('uses the selected event’s stored levels and reports a missing scheduled break', () => {
  const event = {blind_structure:JSON.stringify([{small_blind:25,big_blind:50,duration_minutes:10}])};
  expect(clockRehearsal(event,'level',42).clock.clock_state.remaining_seconds).toBe(600);
  expect(clockRehearsal(event,'break',42)).toBeNull();
});
