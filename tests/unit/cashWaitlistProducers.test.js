import { resetCmdj } from './helpers/cmdjHarness';
import {describe,it,expect,vi,beforeEach} from 'vitest';
import {harness,call,staffHeader,staffRow} from './helpers/w2cHarness';
import {resetCmdi} from './helpers/cmdiHarness';
import {cashGameAdmission,readCashWaitlistContext} from '../../src/lib/commander/cashWaitlistAdmission';
import {mobileWaitlistAccess,readPublicWaitlist} from '../../src/lib/commander/publicWaitlistAccess';
vi.mock('../../src/lib/supabaseServerClient',()=>({createClient:()=>harness.client()}));
vi.mock('@supabase/supabase-js',()=>({createClient:()=>harness.client()}));
vi.mock('../../src/lib/apiRateLimit',()=>({applyRateLimit:()=>true,LIMITS:{read:{},write:{}}}));
vi.mock('../../src/lib/apiErrorHandler',()=>({reportApiError:vi.fn()}));
vi.mock('../../src/lib/commander/audit',()=>({logAction:vi.fn(),AuditActions:{}}));
vi.mock('../../src/lib/commander/waitlistTimeout',()=>({expireSeatCalls:async()=>[]}));
vi.mock('../../src/lib/commander/remoteHold',async original=>({...await original(),expireRemoteHolds:async()=>({holdMinutes:60})}));
const handler=(await import(process.env.CASH_PRODUCER_PRE ? process.env.CASH_PRODUCER_PRE+'/pages/api/waitlist/index.js' : '../../pages/api/waitlist/index.js')).default;
const manager=staffRow('cash-manager',7,'manager');
const venue={id:7,commander_enabled:true,is_active:true,is_suppressed:false};
const tTour='00000000-0000-0000-0000-000000000004',tCash='00000000-0000-0000-0000-000000000006';
const gTour='00000000-0000-0000-0000-000000000003',gCash='00000000-0000-0000-0000-000000000007',gInterest='00000000-0000-0000-0000-000000000008';
beforeEach(()=>resetCmdi({
 commander_staff:[manager],poker_venues:[venue],commander_venue_settings:[{venue_id:7,room_open:true,max_waitlist_size:100}],
 commander_tables:[{id:tTour,venue_id:7,table_number:4,mode:'tournament',tournament_id:'event-4',status:'in_use',game_type:'nlh',stakes:'200/400'},
 {id:tCash,venue_id:7,table_number:6,mode:'cash',status:'in_use',game_type:'nlh',stakes:'1/2'}],
 commander_games:[{id:gTour,venue_id:7,table_id:tTour,game_type:'nlh',stakes:'1/2',status:'running',created_at:'2026-12-01'},
 {id:gCash,venue_id:7,table_id:tCash,game_type:'nlh',stakes:'1/2',status:'running',created_at:'2026-12-02'},
 {id:gInterest,venue_id:7,table_id:null,game_type:'plo',stakes:'5/10',status:'waiting'}],commander_waitlist:[],
}));
const post=async(body={})=>call(handler,{method:'POST',headers:await staffHeader(manager),body:{venue_id:7,game_type:'nlh',stakes:'1/2',player_name:'Cash Player',...body}});

describe('cash waiting-list producer provenance',()=>{
 it('chooses real cash when an earlier tournament has the exact same game and stakes',async()=>{
  const res=await post();expect(res.statusCode).toBe(201);
  expect(harness.db.tables.commander_waitlist[0].game_id).toBe(gCash);
 });
 it('rejects an explicit tournament game and a tournament-only heading without queue writes',async()=>{
  expect((await post({game_id:gTour})).statusCode).toBe(409);
  expect((await post({stakes:'200/400'})).statusCode).toBe(409);
  expect(harness.db.tables.commander_waitlist).toHaveLength(0);
 });
 it('rejects converted tables while preserving unlinked cash and free-form cash interest',async()=>{
  harness.db.tables.commander_tables.find(t=>t.id===tCash).mode='tournament';
  expect((await post()).statusCode).toBe(409);
  expect((await post({game_type:'plo',stakes:'5/10'})).statusCode).toBe(201);
  expect(harness.db.tables.commander_waitlist[0].game_id).toBe(gInterest);
  expect((await post({game_type:'stud',stakes:'10/20'})).statusCode).toBe(201);
  expect(harness.db.tables.commander_waitlist[1].game_id).toBeNull();
 });
 it('GET and mobile options exclude tournament provenance while retaining same-stakes cash and no-table interest',async()=>{
  const now=new Date().toISOString();
  harness.db.tables.commander_waitlist.push(...[
   {id:'tour',game_id:gTour,game_type:'nlh',stakes:'1/2'},
   {id:'cash',game_id:gCash,game_type:'nlh',stakes:'1/2'},
   {id:'interest',game_id:gInterest,game_type:'plo',stakes:'5/10'},
  ].map(row=>({...row,venue_id:7,status:'waiting',created_at:now,player_name:row.id,position:1})));
  const result=await call(handler,{method:'GET',headers:await staffHeader(manager),query:{venue_id:7}});
  expect(result.statusCode).toBe(200);expect(result.body.data.map(row=>row.id)).toEqual(['cash','interest']);
  expect(result.body.cash_games.find(game=>game.id===gInterest)).toMatchObject({table_id:null});
  const publicRows=await readPublicWaitlist(harness.client(),7,60,{includePlayers:true});
  expect(publicRows.data.map(row=>row.id)).toEqual(['cash','interest']);
  const access=await mobileWaitlistAccess(harness.client(),venue,60);
  expect(access.mobile_games).toEqual(expect.arrayContaining([{game_type:'NLH',stakes:'1/2',kind:'running'},{game_type:'PLO',stakes:'5/10',kind:'interest'}]));
  expect(access.mobile_games.some(game=>game.stakes==='200/400')).toBe(false);
 });
 it('uses an explicit table tournament ID even when its mode still says cash',async()=>{
  harness.db.tables.commander_tables.find(t=>t.id===tCash).tournament_id='event-converted';
  const context=await readCashWaitlistContext(harness.client(),7);
  expect(cashGameAdmission(context,'nlh','1/2').allowed).toBe(false);
 });
});

it('returns every closed game key only to the requesting venue when opted in',async()=>{
 const keys = Array.from({length:201},(_,index)=>['NLH',String(index)]);
 resetCmdj({...harness.db.tables,commander_waitlist_closed_games:[
  ...keys.map(game_key=>({venue_id:7,game_key})),
  {venue_id:8,game_key:['PLO','5/10']},
 ]});
 const get=async(query)=>call(handler,{method:'GET',headers:await staffHeader(manager),query:{venue_id:7,include_all_active:'1',...query}});
 const ordinary=await get({});
 expect(ordinary.statusCode).toBe(200);
 expect(ordinary.body.closed_game_keys).toBeUndefined();
 const result=await get({include_closed_games:'1'});
 expect(result.statusCode).toBe(200);
 expect(result.body.closed_game_keys).toHaveLength(keys.length);
 expect(result.body.closed_game_keys).toEqual(expect.arrayContaining(keys));
});
