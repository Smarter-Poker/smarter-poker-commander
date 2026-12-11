import { beforeEach, expect, it, vi } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { readinessRows } from '../../src/components/commander/tournaments/TournamentReadiness';

const venue = 118;
const staff = { id: 'aaaaaaaa-cccc-4444-8444-ffffffffffff', role: 'owner', venue_id: venue };
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/commander/auth', () => ({ guardManager: async () => staff, guardWriteStaff: async () => staff, guardStaff: async () => staff }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn() }));
const { default: merge } = await import('../../pages/api/tournaments/[id]/merge-flights');
const { default: floorView } = await import('../../pages/api/tournaments/[id]/floor-view');
const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');
const { default: register } = await import('../../pages/api/tournaments/[id]/register');

const blind = [{ small_blind: 10, big_blind: 20, duration: 15 }];
const event = (id, fields = {}) => ({ id, venue_id: venue, name: id, status: 'registration', blind_structure: blind,
  is_multi_day: true, late_registration_levels: 1, payout_structure: [{percentage:100}], ...fields });
const bag = (id, tournament_id, member, current_chips, status = 'bagged') => ({ id, tournament_id, player_name: 'Alex', metadata: { member_id: member }, status, current_chips });
const request = (source_tournament_ids, mode = 'best_stack') => {
  sortFixtureRows();
  return call(merge, {method:'POST', query:{id:'final'}, body:{source_tournament_ids, mode, table_numbers:[1]}});
};
const rows = () => harness.db.tables.commander_tournament_entries;
// The general in-memory harness ignores PostgREST ORDER BY. Mirror the ID
// order only for these keyset-reading fixtures.
const sortFixtureRows = () => rows().sort((left, right) => left.id === right.id ? 0 : left.id < right.id ? -1 : 1);
beforeEach(() => {
  harness.reset({
    commander_staff: [staff],
    commander_tournaments: [event('final'), event('a',{parent_tournament_id:'final'}), event('b',{parent_tournament_id:'final'}),
      event('other',{parent_tournament_id:'other-final'}), event('single',{is_multi_day:false})],
    commander_tournament_entries:[bag('a1','a','sam',17000),bag('b1','b','sam',20000),bag('a2','a','jay',14000),
      bag('b2','b','alt',29000,'alternate'),bag('b3','b','zero',0),bag('a3','a','out',50000,'eliminated'),
      bag('x','other','sam',80000),{...bag('seat','final','other',10000,'seated'),table_number:1,seat_number:1}],
    commander_tables:[{id:'table-1',venue_id:venue,table_number:1,status:'available'}],
  });
  // Handler wiring only. The maintained PostgreSQL fixture exercises the real
  // statement, conflict/rollback and two-session locking behavior.
  harness.db.rpcHandlers.commander_commit_day2_seating = (batch) => {
    const {p_tournament_id, p_entries, p_updates} = batch;
    const changed = [];
    for (const update of p_updates) {
      const row = rows().find(e => e.id === update.id && e.current_chips === update.previous_chips);
      if (!row) return {data:null,error:{code:'40001',message:'Day 2 stack changed'}};
      changed.push([row, update]);
    }
    for (const [row, update] of changed) Object.assign(row, {current_chips:update.chips, metadata:update.metadata});
    const claimed = [];
    for (const table of harness.db.tables.commander_tables) {
      if (!p_entries.some(e => e.table_number === table.table_number) || table.tournament_id === p_tournament_id) continue;
      table.tournament_id = p_tournament_id;
      table.mode = 'tournament';
      table.status = 'in_use';
      claimed.push(table.table_number);
    }
    rows().push(...p_entries.map(e => ({...e, tournament_id:p_tournament_id})));
    sortFixtureRows();
    return {data:{entries:p_entries.slice().reverse(),claimed,updated_stacks:p_updates.length}, error:null};
  };
});

it.each([['best_stack',20000],['cumulative',37000]])('moves duplicate flight bags under %s rules without combining names or importing alternate, busted, empty or other-event stacks', async (mode, expected) => {
  const result = await request(['a','b'],mode);
  expect(result.statusCode).toBe(200);
  const imported = rows().filter(e => e.tournament_id === 'final' && e.metadata.merged_from_flights);
  expect(imported).toHaveLength(2);
  expect(imported.find(e => e.metadata.member_id === 'sam').current_chips).toBe(expected);
  expect(imported.find(e => e.metadata.member_id === 'jay').current_chips).toBe(14000);
  expect(new Set(rows().filter(e=> e.tournament_id === 'final').map(e=>e.table_number + '/' + e.seat_number)).size).toBe(3);
  expect((await request(['a','b'],mode)).body.data.merged_count).toBe(0);
  const roster = await call(floorView,{query:{id:'final',include:'entries'}});
  expect(roster.body.data.entries.map(e=>e.current_chips).sort((a,b)=>a-b)).toEqual([10000,14000,expected]);
  const board = await call(clock,{query:{id:'final',include:'chips'}});
  expect(board.body.data.tournament.id).toBe('final');
  expect(board.body.data.chips.players.map(p=>p.chips).sort((a,b)=>a-b)).toEqual([10000,14000,expected]);
  const otherBoard = await call(clock,{query:{id:'other',include:'chips'}});
  expect(otherBoard.body.data.chips.players.map(p=>p.chips)).toEqual([80000]);
});

it.each([['best_stack',20000],['cumulative',37000]])('replays an incremental %s merge with one stack adjustment and the same chair',async(mode, chips)=>{
  await request(['a'],mode);
  const original=rows().find(e=>e.tournament_id==='final' && e.metadata.member_id==='sam');
  const before=[original.table_number,original.seat_number];
  expect((await request(['a','b'],mode)).body.data.updated_stacks).toBe(1);
  expect(original.current_chips).toBe(chips);
  expect([original.table_number,original.seat_number]).toEqual(before);
  expect((await request(['b'],mode)).body.data.updated_stacks).toBe(0);
  expect(original.current_chips).toBe(chips);
});

it('requires Director review once a Day 2 stack is in play',async()=>{
  await request(['a']);
  harness.db.tables.commander_tournaments.find(t=>t.id==='final').status='running';
  expect((await request(['b'])).body.error.code).toBe('REVIEW_STACK');
  expect(rows().find(e=>e.tournament_id==='final' && e.metadata.member_id==='sam').current_chips).toBe(17000);
});

it('keeps the Manager and live floor registration cutoff on the playing level after a break',async()=>{
  const e=harness.db.tables.commander_tournaments.find(t=>t.id==='a');
  Object.assign(e,{status:'running',current_level:2,late_registration_levels:2,blind_structure:[...blind,{is_break:true,duration:10},{...blind[0],big_blind:40}, {...blind[0],big_blind:80}]});
  for(const [index,open] of [[2,true],[3,false]]) {
    e.current_level=index;
    expect(readinessRows(e,[],[])[0][1]).toBe('After Level 2 · ' + (open?'Open':'Closed'));
    const floor=await call(floorView,{query:{id:'a',include:'stats'}});
    expect(floor.body.data.stats.late_reg_open).toBe(open);
  }
});

it('routes automatic redraws to available physical chairs and rejects a requested live cash table',async()=>{
  harness.db.tables.commander_tables = [
    {id:'cash',venue_id:venue,table_number:1,status:'in_use',mode:'cash',max_seats:9},
    {id:'tv',venue_id:venue,table_number:9,status:'available',mode:'inactive',max_seats:2},
  ];
  expect((await request(['a'])).body.error.code).toBe('TABLE_CAPACITY');
  expect(rows().filter(e=>e.tournament_id==='final')).toHaveLength(1);
  sortFixtureRows();
  const merged=await call(merge,{method:'POST',query:{id:'final'},body:{source_tournament_ids:['a']}});
  expect(merged.statusCode).toBe(200);
  expect(merged.body.data.tables_used).toEqual([9]);
  expect(merged.body.data.assignments.map(a=>a.seat_number).sort()).toEqual([1,2]);
  expect(harness.db.tables.commander_tables[0]).toMatchObject({mode:'cash',status:'in_use'});
});

it('keeps the source flight table with seated players out of the automatic draw', async () => {
  Object.assign(harness.db.tables.commander_tournaments.find(event => event.id === 'a'), {status:'running'});
  Object.assign(rows().find(entry => entry.id === 'a1'), {status:'active',table_number:1,seat_number:1});
  harness.db.tables.commander_tables = [
    {id:'source',venue_id:venue,table_number:1,status:'in_use',mode:'tournament',tournament_id:'a'},
    {id:'free',venue_id:venue,table_number:2,status:'available',mode:'inactive'},
  ];
  const explicit = await request(['a']);
  expect(explicit.body.error.code).toBe('TABLE_CAPACITY');
  const automatic = await call(merge,{method:'POST',query:{id:'final'},body:{source_tournament_ids:['a']}});
  expect(automatic.statusCode).toBe(200);
  expect(automatic.body.data.tables_used).toEqual([2]);
  expect(harness.db.tables.commander_tables[0]?.tournament_id).toBe('a');
});

it('does not change a stack if a new player cannot be seated', async () => {
  await request(['a'], 'cumulative');
  const table = harness.db.tables.commander_tables[0];
  table.max_seats = 1;
  const original = rows().find(e => e.tournament_id === 'final' && e.metadata?.member_id === 'sam');
  rows().push(bag('b-extra','b','new',12000));
  const result = await request(['b'], 'cumulative');
  expect(result.body.error.code).toBe('TABLE_CAPACITY');
  expect(original.current_chips).toBe(17000);
  expect(rows().filter(e => e.tournament_id === 'final')).toHaveLength(3);
});

it('passes online seats into the same batch and refuses an incomplete receipt', async () => {
  const body = {action:'import_online_flight',online_qualifiers:[
    {player_name:'Online One',club_arena_player_id:'one',chip_count:15000},
    {player_name:'Online Two',club_arena_player_id:'two',chip_count:20000},
  ]};
  const result = await call(merge,{method:'POST',query:{id:'final'},body});
  expect(result.statusCode).toBe(200);
  for (const assignment of result.body.data.assignments) {
    expect(rows().find(e => e.id === assignment.entry_id)).toMatchObject({
      player_name:assignment.player_name,table_number:assignment.table_number,seat_number:assignment.seat_number
    });
  }
  harness.db.rpcHandlers.commander_commit_day2_seating = () => ({
    data:{claimed:[],updated_stacks:0,entries:[]}, error:null
  });
  body.online_qualifiers = [{player_name:'Online Three',club_arena_player_id:'three',chip_count:10000}];
  const incomplete = await call(merge,{method:'POST',query:{id:'final'},body});
  expect(incomplete.statusCode).toBe(503);
  expect(incomplete.body.error.code).toBe('SEATING_UNCONFIRMED');
});

it('keeps the saved pool if a later capped count page fails and pins every buy-in on retry', async () => {
  const target = harness.db.tables.commander_tournaments.find(event => event.id === 'final');
  const flight = harness.db.tables.commander_tournaments.find(event => event.id === 'a');
  Object.assign(target, {actual_prizepool:91,settings:{kept:true}});
  Object.assign(flight, {buyin_amount:10});
  rows().push(...Array.from({length:1001}, (_, index) => bag(
    'paid-' + String(index).padStart(4, '0'), 'a', 'busted-' + index, 0, 'eliminated',
  )));

  let failLater = true;
  let countPages = 0;
  const count = rows().filter(row => row.tournament_id === 'a' && row.status !== 'cancelled').length;
  const from = harness.db.client.from;
  harness.db.client.from = name => {
    const builder = from(name);
    if (name !== 'commander_tournament_entries') return builder;
    let forPool = false;
    let exactCount = false;
    let tournamentId;
    let after;
    const { select, eq, gt, limit, then } = builder;
    builder.select = (fields, options) => {
      forPool = fields.includes('rebuy_count');
      exactCount = options?.count === 'exact';
      return select(fields, options);
    };
    builder.eq = (field, value) => {
      if (field === 'tournament_id') tournamentId = value;
      return eq(field, value);
    };
    builder.gt = (field, value) => {
      if (field === 'id') after = value;
      return gt(field, value);
    };
    builder.limit = requested => limit(forPool && tournamentId === 'a' ? Math.min(requested, 500) : requested);
    builder.then = (resolve, reject) => {
      if (!(forPool && tournamentId === 'a')) return then(resolve, reject);
      countPages++;
      if (after && failLater) return Promise.resolve({data:null,error:{message:'later count page unavailable'}}).then(resolve,reject);
      return then(result => resolve({...result,count:exactCount ? count : null}), reject);
    };
    return builder;
  };

  const incomplete = await request(['a']);
  expect(incomplete.statusCode).toBe(503);
  expect(incomplete.body.error.code).toBe('POOL_PENDING');
  expect(target).toMatchObject({actual_prizepool:91,settings:{kept:true}});
  expect(target.settings.merged_flight_ids).toBeUndefined();
  const seatedBeforeRetry = rows().filter(row => row.tournament_id === 'final').map(row => row.id);

  failLater = false;
  const retried = await request(['a']);
  expect(retried.statusCode).toBe(200);
  expect(retried.body.data.prize_pool).toBe(10040);
  expect(target).toMatchObject({actual_prizepool:10040,settings:{kept:true,merged_flight_ids:['a']}});
  expect(rows().filter(row => row.tournament_id === 'final').map(row => row.id)).toEqual(seatedBeforeRetry);
  expect(countPages).toBe(5); // One good and one failed page, then three complete pages.
});

it('rejects wrong parents and single-day events before any player or prize-pool changes',async () => {
  for(const source of ['other','single']) expect((await request(['a',source])).body.error.code).toBe('WRONG_FLIGHT');
  expect(harness.db.writes).toEqual([]);
});

it('scopes a busted ticket to one flight and grants one replacement for a replayed ticket',async () => {
  const oldId='11111111-1111-4111-8111-111111111111';
  const ticket='11111111-1111-4111-8111-111111111112';
  rows().push({id:oldId,tournament_id:'a',player_name:'Walk In',status:'eliminated',finish_position:24});
  harness.db.uniqueKeys = {commander_tournament_entries:['id']};
  const submit = id => call(register,{method:'POST',query:{id},body:{registration_id:ticket,player_name:'Walk In',reentry_of:oldId}});
  expect((await submit('b')).body.error.code).toBe('ORIGINAL_ENTRY_NOT_FOUND');
  expect((await submit('a')).statusCode).toBe(201);
  expect((await submit('a')).statusCode).toBe(409);
  expect(rows().find(e=>e.id===oldId)).toMatchObject({finish_position:null,metadata:{released_for_reentry:ticket}});
  expect(rows().filter(e=>e.id===ticket)).toHaveLength(1);
});

it('reads event-specific registration, levels, payouts, seat capacity and assigned screens, including unavailable data', () => {
  const e=event('a');
  const displays=[{device_id:'Wall',device_type:'tv',display_mode:'clock',clock_tournament_id:'a',is_online:false},{device_id:'Other',device_type:'tv',display_mode:'clock',clock_tournament_id:'b'}];
  const checks=readinessRows(e,[{max_seats:8}],displays);
  expect(checks.map(r=>r[1])).toEqual(['After Level 1','1 Playing Level','1 Paid Place','8 Seats Across 1 Assigned Table','Wall · Offline']);
  expect(checks[0][2]).toBe('/commander/tournaments/a/settings?tab=config');
  const partial=readinessRows(event('b',{blind_structure:[],late_registration_levels:4,payout_structure:[]}),null,[]);
  expect(partial.map(r=>r[1])).toEqual(['Review Registration Cutoff',expect.any(String),'Standard Field-Size Payouts','Table Assignments Unavailable','Assign A Clock Screen']);
});
