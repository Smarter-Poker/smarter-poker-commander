import { describe,it,expect,vi,beforeEach } from 'vitest';
const mocks=vi.hoisted(()=>({ deliver:vi.fn(),push:vi.fn(),smsReady:true }));
vi.mock('../../pages/api/waitlist/[id]/call',()=>({deliverClaimedSeatCall:mocks.deliver}));
vi.mock('../../src/lib/commander/waitlistCallDelivery',()=>({withCallDelivery:async(_db,_venue,rows)=>rows.map(row=>({...row,call_delivery:{sms_status:'unknown'}}))}));
vi.mock('../../src/lib/commander/sms',()=>({isSmsConfigured:()=>mocks.smsReady}));
vi.mock('../../src/lib/commander/venuePush',()=>({sendVenuePush:mocks.push}));
import { notifySeatOpened,seatVacancyKey,recoverSeatOpenCall,releaseSeatAndNotify,endSessionWithSeat } from '../../src/lib/commander/seatOpenCall';
import { planSeatCallNotifications } from '../../src/lib/commander/seatCallNotify';
const args={venueId:7,tableNumber:1,seatNumber:2,vacancyKey:'session-a',staff:{id:'staff-7'},req:{}};
const row={id:'w1',venue_id:7,status:'called',last_called_at:'2026-12-13T04:00:00Z',call_count:1,poker_venues:{name:'Fixture'}};
function db(claim,rowResult=row) {
 const query={update:vi.fn().mockReturnThis(),is:vi.fn().mockReturnThis(),select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),maybeSingle:vi.fn(async()=>({data:rowResult,error:null}))};
 return {rpc:vi.fn(async()=>({data:claim,error:null})),from:vi.fn(()=>query),query};
}
beforeEach(()=>{vi.clearAllMocks();mocks.smsReady=true;mocks.deliver.mockResolvedValue({call_delivery:{sms_status:'unknown'}});mocks.push.mockResolvedValue(true);});
describe('request-owned seat-open call delivery',()=>{
 it('delivers only a committed exact call, retaining pre-call cooldown inputs and guarded venue',async()=>{
  const before={...row,status:'waiting',last_called_at:null,call_count:0};
  const client=db({claimed:true,reason:'called',entry:before,updated_entry:row});
  const result=await notifySeatOpened(client,args);
  expect(client.rpc).toHaveBeenCalledWith('commander_claim_seat_open_call',{p_venue:7,p_table:1,p_seat:2,p_vacancy:'session-a'});
  expect(client.query.eq).toHaveBeenCalledWith('last_called_at',row.last_called_at);
  expect(mocks.deliver).toHaveBeenCalledTimes(1);
  expect(mocks.deliver.mock.calls[0][0]).toMatchObject({entry:{status:'waiting',call_count:0,last_called_at:null},updatedEntry:row,staff:{id:'staff-7',venue_id:7},resolvedTableNumber:1});
  expect(result.sms_status).toBe('unknown');
  expect(mocks.push).toHaveBeenCalledWith(7,['waitlist']);
 });
 it.each(['replayed','must_move_priority','capacity_reserved','no_waiting_player'])('never sends or publishes for unchanged %s',async reason=>{
  await notifySeatOpened(db({claimed:false,reason}),args);
  expect(mocks.deliver).not.toHaveBeenCalled();expect(mocks.push).not.toHaveBeenCalled();
 });
 it('does not send a superseded call and waits for cross-device broadcast acknowledgment',async()=>{
  const client=db({released:true,seat_call_claim:{claimed:true,reason:'called',entry:{},updated_entry:row}},null);
  let release; mocks.push.mockImplementation(()=>new Promise(resolve=>{release=resolve;}));
  let finished=false;const pending=releaseSeatAndNotify(client,{...args,expected:{}}).then(()=>{finished=true;});
  await vi.waitFor(()=>expect(mocks.push).toHaveBeenCalled());
  expect(finished).toBe(false);expect(mocks.deliver).not.toHaveBeenCalled();release(true);await pending;expect(finished).toBe(true);
 });
 it('retains a committed removal and surfaces unknown notification status on RPC failure',async()=>{
  const client=db(null);client.rpc.mockResolvedValue({error:{message:'DB unavailable'}});
  const log=vi.spyOn(console,'error').mockImplementation(()=>{});
  expect((await notifySeatOpened(client,args)).reason).toBe('notification_unconfirmed');
  expect(log).toHaveBeenCalled();expect(mocks.push).not.toHaveBeenCalled();log.mockRestore();
 });
 it.each([{data:null,error:{message:'transaction failed'}},{data:{ended_session:null},error:null}])('does not publish a failed or unchanged timed transaction',async result=>{
  const client={rpc:vi.fn(async()=>result)};
  expect(await endSessionWithSeat(client,{id:'s',venue_id:7},null,null)).toEqual(result);
  expect(mocks.push).not.toHaveBeenCalled();
 });
 it('does not publish an unchanged untimed chair or a release transaction failure',async()=>{
  await releaseSeatAndNotify(db({released:false}),{...args,expected:{}});
  expect(mocks.push).not.toHaveBeenCalled();
  const client=db(null);client.rpc.mockResolvedValue({error:{message:'transaction failed'}});
  await expect(releaseSeatAndNotify(client,{...args,expected:{}})).rejects.toMatchObject({message:'transaction failed'});
  expect(mocks.push).not.toHaveBeenCalled();
 });
 it('gives a fresh vacancy identity even for reused legacy chairs without timestamps',()=>{
  expect(seatVacancyKey()).toMatch(/^[a-f0-9-]{36}$/);
  expect(seatVacancyKey()).not.toBe(seatVacancyKey());
 });
 it('explicit retry can only dispatch the committed original call through its atomic notice owner',async()=>{
  const receipt={waitlist_id:row.id,called_at:row.last_called_at,previous_called_at:null,table_number:1,seat_number:2};
  const client={rpc:vi.fn(async()=>({data:{claimed:false,status:'unknown'},error:null})),from:vi.fn(table=>({select(){return this;},eq(){return this;},update(){return this;},async maybeSingle(){return {data:table==='commander_waitlist'?row:receipt,error:null};}}))};
  mocks.deliver.mockImplementation(async options=>{
    const result=await options.seatOpenDispatch.claimNotice({message:'Fixture',metadata:{attempt:'one'}});
    expect(result.claimed).toBe(false);
    return {call_delivery:{sms_status:'unknown'}};
  });
  expect((await recoverSeatOpenCall(client,7,'session-a',args.staff,args.req)).sms_status).toBe('unknown');
  expect(client.rpc).toHaveBeenCalledTimes(1);
  expect(client.rpc.mock.calls[0][0]).toBe('commander_claim_seat_open_sms');
 });
 it('never advances fallback allocation without provider readiness, but preserves an existing unknown call',async()=>{
  mocks.smsReady=false;
  const client=db({claimed:true,reason:'called',entry:{},updated_entry:row});
  expect(await notifySeatOpened(client,args)).toEqual({reason:'sms_provider_unconfigured',sms_status:'not_called'});
  expect(client.rpc).not.toHaveBeenCalled();
  expect(await notifySeatOpened(client,{...args,committedClaim:{claimed:true,updated_entry:row}})).toEqual({reason:'sms_provider_unconfigured',sms_status:'unknown'});
  expect(mocks.deliver).not.toHaveBeenCalled();expect(client.rpc).not.toHaveBeenCalled();
 });
 it('passes service-owned readiness in both untimed and timed occupancy snapshots',async()=>{
  mocks.smsReady=false;
  const client=db({released:false});
  await releaseSeatAndNotify(client,{...args,expected:{player_name:'Original',sms_ready:true}});
  expect(client.rpc.mock.calls[0][1].p_expected).toMatchObject({player_name:'Original',sms_ready:false});
  await endSessionWithSeat(client,{id:'s',venue_id:7},{player_name:'Original'},'staff');
  expect(client.rpc.mock.calls[1][1].p_expected).toMatchObject({player_name:'Original',sms_ready:false});
 });
 it('keeps existing SMS disable/no-phone/cooldown rules',()=>{
  const plan=(settings,entry)=>planSeatCallNotifications({settings,entry,venueName:'Fixture',timeoutMinutes:5,nowMs:Date.parse('2026-12-13T04:00:00Z')});
  expect(plan({sms_notifications_enabled:false},{player_phone:'15555550123'}).sendSms).toBe(false);
  expect(plan({},{}).smsReason).toBe('no_phone');
  expect(plan({sms_cooldown_minutes:10},{player_phone:'15555550123',last_called_at:'2026-12-13T03:58:00Z'}).smsReason).toBe('sms_cooldown');
 });
});
