import { beforeEach,describe,it,expect,vi } from 'vitest';
import { harness,call } from './helpers/w2cHarness';
const mocks=vi.hoisted(()=>({push:vi.fn(async()=>true),deliver:vi.fn()}));
vi.mock('../../src/lib/supabaseServerClient',()=>({createClient:()=>harness.client()}));
vi.mock('../../src/lib/apiRateLimit',()=>({applyRateLimit:()=>true,LIMITS:{write:{}}}));
vi.mock('../../src/lib/apiErrorHandler',()=>({reportApiError:vi.fn()}));
vi.mock('../../src/lib/commander/venuePush',()=>({sendVenuePush:mocks.push}));
vi.mock('../../pages/api/waitlist/[id]/call',()=>({deliverClaimedSeatCall:mocks.deliver}));
vi.mock('../../src/lib/commander/tableTabletAuth',()=>({resolveTableTabletCaller:async()=>({ok:true,venueId:7,staff:{id:'staff',venue_id:7}}),denyWrongDeviceTable:()=>false,isTournamentTableRow:()=>false,broadcastTableSync:vi.fn()}));
vi.mock('../../src/lib/commander/compRateEarning',()=>({seatRateComps:async()=>({}),awardSessionRateComp:async()=>0,chooseSeatAward:()=>({amount:0}),computeSessionBillableDuration:()=>({billableSeconds:0,billableMinutes:0,endedAtIso:new Date().toISOString()}),hasLegacySessionAutoComp:async()=>false}));
import unseat from '../../pages/api/dealer/player-unseat';
import end from '../../pages/api/dealer/sessions/[id]/end';
const old={venue_id:7,table_number:1,seat_number:2,status:'occupied',member_id:'member-a',player_name:'Original',seated_at:'2026-12-13T02:00:00Z'};
const replacement={...old,member_id:'member-b',player_name:'Replacement',seated_at:'2026-12-13T03:00:00Z'};
function seed({timed=true,race=false}={}) {
 const db=harness.reset({commander_tables:[{id:'table',venue_id:7,table_number:1,mode:'cash'}],commander_table_seats:[{...old}],commander_table_sessions:timed?[{id:'session',venue_id:7,table_number:1,seat_number:2,status:'active',player_name:'Original',member_id:'member-a',time_allocated_minutes:0}]:[],commander_venue_settings:[{venue_id:7,auto_comp_rate:0}]});
 const release=vi.fn(a=>{
  if(race) Object.assign(db.tables.commander_table_seats[0],replacement);
  const physical=db.tables.commander_table_seats[0];
  const matches=['member_id','player_name','seated_at'].every(k=>physical[k]===a.p_expected[k]);
  if(matches)Object.assign(physical,{status:'empty',vacancy_key:a.p_vacancy});
  return {data:{released:matches,reason:matches?'released':'occupancy_changed'},error:null};
 });
 const claim=vi.fn(()=>({data:{claimed:false,reason:'no_waiting_player'},error:null}));
 db.rpcHandlers.commander_release_seat_occupancy=release;db.rpcHandlers.commander_claim_seat_open_call=claim;
 db.rpcHandlers.commander_end_table_session=()=>{
  const session=db.tables.commander_table_sessions[0];
  if(session.status==='ended')return {data:null,error:null};session.status='ended';return {data:{...session},error:null};
 };
 db.rpcHandlers.commander_end_session_with_seat=a=>{
   const ended=db.rpcHandlers.commander_end_table_session(a);
   if(!ended.data)return {data:{ended_session:null},error:null};
   const released=a.p_expected ? release({p_venue:a.p_venue,p_table:1,p_seat:2,p_vacancy:a.p_session_id,p_expected:a.p_expected}).data : {released:false};
   if(released.released)released.seat_call_claim=claim().data;
   return {data:{ended_session:ended.data,seat_release:released},error:null};
 };
 return {db,release,claim};
}
beforeEach(()=>vi.clearAllMocks());
describe('real dealer APIs keep the pre-billing occupancy identity',()=>{
 for(const [name,handler] of [['player-unseat',unseat],['session-end',end]]) {
  it(`${name}: a refill while the removal was pending is retained and never called`,async()=>{
   const {db,release,claim}=seed({race:true});
   const res=await call(handler,{method:'POST',query:{id:'session'},body:{session_id:'session',venue_id:7}});
   expect(res.statusCode).toBe(200);expect(release).toHaveBeenCalledTimes(1);
   expect(release.mock.calls[0][0].p_expected).toEqual({member_id:old.member_id,player_name:old.player_name,seated_at:old.seated_at});
   expect(db.tables.commander_table_seats[0]).toEqual(replacement);
   expect(res.body.data.seat_release.released).toBe(false);expect(claim).not.toHaveBeenCalled();expect(mocks.deliver).not.toHaveBeenCalled();
  });
  it(`${name}: only the billing winner releases and initiates a seat-open claim`,async()=>{
   const {release,claim}=seed();
   const request={method:'POST',query:{id:'session'},body:{session_id:'session',venue_id:7}};
   const first=await call(handler,request);expect(first.statusCode).toBe(200);expect(first.body.data.seat_release.released).toBe(true);
   await call(handler,request);expect(release).toHaveBeenCalledTimes(1);expect(claim).toHaveBeenCalledTimes(1);
  });
 }
 it('untimed success exposes the actual release and notification outcome',async()=>{
  seed({timed:false});
  const res=await call(unseat,{method:'POST',body:{venue_id:7,table_number:1,seat_number:2}});
  expect(res.statusCode).toBe(200);
  expect(res.body.data.seat_release).toMatchObject({released:true,seat_call:{reason:'no_waiting_player',sms_status:'not_called'}});
 });
 it('untimed removal also carries member/name identity when its timestamp is null',async()=>{
  const {db,release,claim}=seed({timed:false,race:true});db.tables.commander_table_seats[0].seated_at=null;
  const res=await call(unseat,{method:'POST',body:{venue_id:7,table_number:1,seat_number:2}});
  expect(res.statusCode).toBe(409);expect(release.mock.calls[0][0].p_expected).toEqual({member_id:'member-a',player_name:'Original',seated_at:null});
  expect(db.tables.commander_table_seats[0].player_name).toBe('Replacement');expect(claim).not.toHaveBeenCalled();
 });
});
