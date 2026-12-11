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
const request = (source_tournament_ids, mode = 'best_stack') => call(merge, {method:'POST', query:{id:'final'}, body:{source_tournament_ids, mode, table_numbers:[1]}});
const rows = () => harness.db.tables.commander_tournament_entries;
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
  // The SQL path has a separate PostgreSQL transaction/concurrency test.
  harness.db.rpcHandlers.commander_merge_day2_stacks = ({p_updates}) => {
    for(const change of p_updates) {
      const row=rows().find(e=>e.id===change.id && e.current_chips===change.previous_chips);
      if(!row) return {data:null,error:{code:'40001'}};
      Object.assign(row,{current_chips:change.chips,metadata:change.metadata});
    }
    return {data:p_updates.length,error:null};
  };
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
  const merged=await call(merge,{method:'POST',query:{id:'final'},body:{source_tournament_ids:['a']}});
  expect(merged.statusCode).toBe(200);
  expect(merged.body.data.tables_used).toEqual([9]);
  expect(merged.body.data.assignments.map(a=>a.seat_number).sort()).toEqual([1,2]);
  expect(harness.db.tables.commander_tables[0]).toMatchObject({mode:'cash',status:'in_use'});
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
