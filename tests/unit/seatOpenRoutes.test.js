import { beforeEach,describe,it,expect,vi } from 'vitest';
import { harness,call } from './helpers/w2cHarness';
const mocks=vi.hoisted(()=>({push:vi.fn(async()=>true),deliver:vi.fn()}));
vi.mock('../../src/lib/supabaseServerClient',()=>({createClient:()=>harness.client()}));
vi.mock('../../src/lib/apiRateLimit',()=>({applyRateLimit:()=>true,LIMITS:{write:{}}}));
vi.mock('../../src/lib/apiErrorHandler',()=>({reportApiError:vi.fn()}));
vi.mock('../../src/lib/commander/sms',()=>({isSmsConfigured:()=>true}));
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
  const matches=['member_id','player_name','seated_at'].every(k=>physical[k]===a.p_expected[k]) && !db.tables.commander_table_sessions.some(s=>['active','paused','meal_break'].includes(s.status));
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
   expect(release.mock.calls[0][0].p_expected).toEqual({member_id:old.member_id,player_name:old.player_name,seated_at:old.seated_at,sms_ready:true});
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
 it('publishes the committed chair and call before refunds and a blocked SMS dispatch',async()=>{
  const {db,claim}=seed();
  db.tables.commander_table_sessions[0].time_allocated_minutes=60;
  const waiting={id:'waiting',venue_id:7,status:'waiting',player_name:'Next',last_called_at:null,call_count:0};
  const called={...waiting,status:'called',last_called_at:'2026-12-13T04:00:00Z',call_count:1};
  db.tables.commander_waitlist=[called];
  claim.mockReturnValue({data:{claimed:true,reason:'called',entry:waiting,updated_entry:called},error:null});
  const events=[];
  mocks.push.mockImplementation(async(_venue,entities)=>{events.push(entities.includes('tables')?'floor-push':'delivery-push');return true;});
  const refund=vi.fn(()=>{events.push('refund');return {data:null,error:null};});
  db.rpcHandlers.commander_adjust_member_balances=refund;
  let resolveSms;
  mocks.deliver.mockImplementation(()=>{events.push('sms');return new Promise(resolve=>{resolveSms=resolve;});});
  let finished=false;
  const pending=call(end,{method:'POST',query:{id:'session'}}).then(res=>{finished=true;return res;});
  await vi.waitFor(()=>expect(resolveSms).toBeTypeOf('function'));
  expect(finished).toBe(false);
  expect(events).toEqual(['floor-push','refund','sms']);
  expect(mocks.push.mock.calls[0]).toEqual([7,['tables','games','waitlist']]);
  expect(refund).toHaveBeenCalledTimes(1);
  resolveSms({call_delivery:{sms_status:'sent'}});
  expect((await pending).statusCode).toBe(200);
  expect(events).toEqual(['floor-push','refund','sms','delivery-push']);
  expect(mocks.push.mock.calls[1]).toEqual([7,['waitlist']]);
 });
 for (const timedReplacement of [false,true]) it(`delayed coordinate removal cannot release or bill a replacement (timed=${timedReplacement})`,async()=>{
  const {db,release,claim}=seed({timed:false});
  const request={method:'POST',body:{venue_id:7,table_number:1,seat_number:2,expected_occupancy:{member_id:old.member_id,player_name:old.player_name,seated_at:old.seated_at}}};
  expect((await call(unseat,request)).statusCode).toBe(200);
  Object.assign(db.tables.commander_table_seats[0],replacement);
  if(timedReplacement) db.tables.commander_table_sessions.push({id:'replacement-session',venue_id:7,table_number:1,seat_number:2,status:'active',member_id:'member-b',player_name:'Replacement'});
  const replay=await call(unseat,request);
  expect(replay.statusCode).toBe(409);
  expect(db.tables.commander_table_seats[0]).toEqual({...replacement,vacancy_key:db.tables.commander_table_seats[0].vacancy_key});
  if(timedReplacement)expect(db.tables.commander_table_sessions[0].status).toBe('active');
  expect(release).toHaveBeenCalledTimes(1);expect(claim).toHaveBeenCalledTimes(1);
 });
 it('same original untimed retry resumes only its own committed vacancy notification',async()=>{
  const {db,release}=seed({timed:false});
  const request={method:'POST',body:{venue_id:7,table_number:1,seat_number:2,expected_occupancy:old}};
  const first=await call(unseat,request);expect(first.statusCode).toBe(200);
  const key=db.tables.commander_table_seats[0].vacancy_key;
  expect(key).toMatch(/^unseat:[0-9a-f]{64}$/);
  db.tables.commander_seat_open_calls=[{venue_id:7,vacancy_key:key,table_number:1,seat_number:2,reason:'no_waiting_player'}];
  const retry=await call(unseat,request);expect(retry.statusCode).toBe(200);expect(retry.body.data.already_ended).toBe(true);expect(release).toHaveBeenCalledTimes(1);
  db.tables.commander_table_seats[0].vacancy_key='other-vacancy';
  expect((await call(unseat,request)).statusCode).toBe(409);
 });
 it('a missing real session cannot fall back to the newly occupied coordinate',async()=>{
  const {release}=seed({timed:false});
  const res=await call(unseat,{method:'POST',body:{session_id:'missing-session',venue_id:7,table_number:1,seat_number:2}});
  expect(res.statusCode).toBe(404);expect(release).not.toHaveBeenCalled();
 });
 it('same player reseated at a later instant cannot be removed by the old request',async()=>{
  const {db,release}=seed({timed:false});db.tables.commander_table_seats[0].seated_at=replacement.seated_at;
  const res=await call(unseat,{method:'POST',body:{venue_id:7,table_number:1,seat_number:2,expected_occupancy:old}});
  expect(res.statusCode).toBe(409);expect(release).not.toHaveBeenCalled();
 });
 it('does not round away a changed occupancy timestamp within the same millisecond',async()=>{
  const {db,release}=seed({timed:false});db.tables.commander_table_seats[0].seated_at='2026-12-13T02:00:00.000002Z';
  const res=await call(unseat,{method:'POST',body:{venue_id:7,table_number:1,seat_number:2,expected_occupancy:{...old,seated_at:'2026-12-13T02:00:00.000001Z'}}});
  expect(res.statusCode).toBe(409);expect(release).not.toHaveBeenCalled();
 });
 it('a supplied untimed snapshot cannot discover and bill a current timed session',async()=>{
  const {db,release,claim}=seed();
  const res=await call(unseat,{method:'POST',body:{venue_id:7,table_number:1,seat_number:2,expected_occupancy:old}});
  expect(res.statusCode).toBe(409);expect(db.tables.commander_table_sessions[0].status).toBe('active');expect(db.tables.commander_table_seats[0]).toEqual(old);expect(release).toHaveBeenCalledTimes(1);expect(claim).not.toHaveBeenCalled();
 });
 it('coordinate-only legacy requests cannot discover and bill a current session',async()=>{
  const {db,release}=seed();
  const res=await call(unseat,{method:'POST',body:{venue_id:7,table_number:1,seat_number:2}});
  expect(res.statusCode).toBe(409);expect(db.tables.commander_table_sessions[0].status).toBe('active');expect(release).not.toHaveBeenCalled();
 });
 it('untimed success exposes the actual release and notification outcome',async()=>{
  seed({timed:false});
  const res=await call(unseat,{method:'POST',body:{venue_id:7,table_number:1,seat_number:2,expected_occupancy:old}});
  expect(res.statusCode).toBe(200);
  expect(res.body.data.seat_release).toMatchObject({released:true,seat_call:{reason:'no_waiting_player',sms_status:'not_called'}});
 });
 it('untimed removal refuses a missing occupancy generation without releasing anyone',async()=>{
  const {db,release,claim}=seed({timed:false,race:true});db.tables.commander_table_seats[0].seated_at=null;
  const res=await call(unseat,{method:'POST',body:{venue_id:7,table_number:1,seat_number:2}});
  expect(res.statusCode).toBe(409);expect(release).not.toHaveBeenCalled();
  expect(db.tables.commander_table_seats[0].player_name).toBe('Original');expect(claim).not.toHaveBeenCalled();
 });
});
