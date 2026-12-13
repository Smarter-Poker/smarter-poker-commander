import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { seatMap, reviewedBreak } from '../../src/lib/commander/directorDesk';

const director = {id:'floor',role:'floor',venue_id:12};
const event = {id:'event-1',venue_id:12,status:'running',name:'Afternoon',buyin_amount:95,buyin_fee:8};
const ticket = 'aabbee11-2222-4444-8888-333333333333';
const player = {id:ticket,tournament_id:event.id,status:'active',player_name:'Sam',metadata:{ticket_name:'Samuel'},
  table_number:1,seat_number:4,registered_at:'2026-11-01T16:33:34Z',current_chips:3000};
const tables = [1,2].map(n=>({id:'room-'+n,venue_id:12,table_number:n,tournament_id:event.id,mode:'tournament',max_seats:9}));
const sale = {tournament_id:event.id,venue_id:12,player_name:'Sam',type:'buy_in',amount:25,payment_method:'cash',
  created_at:player.registered_at,notes:'Tournament: Afternoon (Buy-In: $20, Fee: $5)'};
const query = {id:event.id,entryId:ticket};

vi.mock('../../src/lib/supabaseServerClient', () => ({createClient: () => harness.client()}));
vi.mock('../../src/lib/commander/auth', () => ({guardStaff: async req => req.headers.staff || director, guardWriteStaff: async req => req.headers.staff || director}));
vi.mock('../../src/lib/apiRateLimit', () => ({applyRateLimit:()=>true,LIMITS:{read:{},write:{}}}));
vi.mock('../../src/lib/commander/printQueue', () => ({enqueueSeatChangeReceipts: vi.fn(async()=>({id:'queued'}))}));
const {default: check} = await import('../../pages/api/tournaments/[id]/auto-break');
const {default: execute} = await import('../../pages/api/tournaments/[id]/break-table');
const {default: receipt} = await import('../../pages/api/tournaments/[id]/entries/[entryId]/receipt');
const {default: move} = await import('../../pages/api/tournaments/[id]/move-player');
const {default: seat} = await import('../../pages/api/tournaments/[id]/entries/[entryId]/seat');
const {enqueueSeatChangeReceipts} = await import('../../src/lib/commander/printQueue');

beforeEach(()=>{
  vi.clearAllMocks();
  const db = harness.reset({
    commander_tournaments:[{...event}],
    commander_tournament_entries:[{...player}],commander_tables:tables.map(t=>({...t})),
    commander_cash_transactions:[{...sale,notes:sale.notes+' (ID: '+ticket+')'}],
    commander_audit_logs:[{venue_id:12,action_category:'tournament',action:'register_player',
      metadata:{entry_id:ticket,tournament_id:event.id,amount:25,player_name:'Sam'}}],
  });
  const from = db.client.from;
  db.client.from = name => {
    const q = from(name);
    q.like = (col,pattern) => q.in(col,db.tables[name].map(r=>r[col]).filter(s=>s.endsWith(pattern.slice(1))));
    return q;
  };
});

describe('Director receipt lookup',()=>{
  it('prints the original figures with the corrected ticket, even after name and price changes',async()=>{
    const r=await call(receipt,{query});
    expect(r.statusCode).toBe(200);
    expect(r.body.data).toMatchObject({receipt_num:'AABBEE11',player_name:'Samuel',buyin_amount:20,buyin_fee:5,isReprint:true});
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(1);
  });
  it('rejects ambiguous old registrations and permits a single audited payment',async()=>{
    harness.db.tables.commander_cash_transactions=[sale];
    expect((await call(receipt,{query})).statusCode).toBe(200);
    harness.db.tables.commander_cash_transactions.push({...sale,voided_at:sale.created_at});
    expect((await call(receipt,{query})).statusCode).toBe(409);
  });
  it.each([{voided_at:sale.created_at},{amount:91},{notes:sale.notes+' (ID: bbaacc11-2222-4444-8888-333333333333)'}])('blocks invalid receipts %o',async change=>{
    Object.assign(harness.db.tables.commander_cash_transactions[0],change);
    expect((await call(receipt,{query})).statusCode).toBe(409);
  });
  it('rejects other venues, non-directors, a missing ticket and cancelled registrations',async()=>{
    for (const staff of [{...director,venue_id:21},{...director,role:'dealer'}]) {
      expect((await call(receipt,{query,headers:{staff}})).statusCode).toBe(403);
    }
    expect((await call(receipt,{query:{...query,entryId:'missing'}})).statusCode).toBe(404);
    harness.db.tables.commander_tournament_entries[0].status='cancelled';
    expect((await call(receipt,{query})).statusCode).toBe(409);
  });
});

const plan = async()=> (await call(check,{query:{id:event.id,force_table:'1'}})).body.data;
const confirm = assignments=>call(execute,{method:'POST',query,body:{table_number:1,assignments,send_slips:false}});
describe('Director seats and table breaks',()=>{
  it('preserves registered seats, excludes unavailable tables and refuses incomplete room snapshots',()=>{
    const map=seatMap([tables[0],{...tables[1],player_count:1},{table_number:3,status:'maintenance',max_seats:9}],
      [],[{...player,entry_id:ticket,status:'registered'}]);
    expect(map[0].open).toEqual([1,2,3,5,6,7,8,9]);
    expect(map[1].open).toEqual([]);
    expect(map[2].open).toEqual([]);
  });
  it('requires a manual choice to use an empty assigned table and queues the confirmed seat card once', async()=>{
    expect((await call(check,{query})).body.data.should_break).toBe(false);
    const preview=await plan();
    const map=seatMap(tables,[],[{...player,entry_id:ticket}]);
    expect(reviewedBreak(preview,1,map)).toBe(true);
    expect(reviewedBreak(preview,2,map)).toBe(false);
    expect(reviewedBreak({...preview,assignments:[]},1,map)).toBe(false);
    expect(harness.db.tables.commander_tournament_entries[0].table_number).toBe(1);
    const r=await confirm(preview.assignments);
    expect(r.body).toMatchObject({success:true,data:{players_moved:1,print_job_id:'queued'}});
    expect(harness.db.tables.commander_tables[0].tournament_id).toBeNull();
    expect(harness.db.tables.commander_tournament_entries[0].table_number).toBe(2);
    expect((await confirm(preview.assignments)).statusCode).toBe(409);
    expect(enqueueSeatChangeReceipts).toHaveBeenCalledOnce();
  });
  it.each(['changed','occupied','unassigned','capacity','duplicate','missing'])('blocks a %s seat without releasing the source',async reason=>{
    const {assignments}=await plan();
    const db=harness.db.tables;
    if(reason==='changed') db.commander_tournament_entries[0].seat_number=8;
    if(reason==='occupied') db.commander_tournament_entries.push({...player,id:'other',table_number:2,seat_number:1,status:'registered'});
    if(reason==='unassigned') db.commander_tables[1].tournament_id=null;
    if(reason==='capacity') assignments[0].to_seat=10;
    if(reason==='duplicate') assignments.push({...assignments[0],to_seat:2});
    if(reason==='missing') db.commander_tournament_entries.push({...player,id:'late',seat_number:6});
    expect([400,409]).toContain((await confirm(assignments)).statusCode);
    expect(db.commander_tables[0].tournament_id).toBe(event.id);
    expect(db.commander_tournament_entries[0].table_number).toBe(1);
    expect(enqueueSeatChangeReceipts).not.toHaveBeenCalled();
  });
  it('rechecks a physical destination before a move or assignment',async()=>{
    harness.db.tables.commander_tables[1].tournament_id='another';
    const body={expected_table_id:'room-2',entry_id:ticket,to_table:2,to_seat:1,table_number:2,seat_number:1};
    for(const [handler,method] of [[move,'POST'],[seat,'PUT']]){
      const r=await call(handler,{method,query,body});
      expect(r.statusCode).toBe(409);
      expect(r.body.error.code).toBe('TABLE_CHANGED');
    }
  });
});
