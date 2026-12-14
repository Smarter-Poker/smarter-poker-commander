import { expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { mysteryGate } from '../../src/lib/commander/mysteryBounty';
import { tournamentJournalPool } from '../../src/lib/commander/tournamentCageRows';
import { buildAccountingGlJournalCsv } from '../../src/lib/commander/tournamentAnalytics';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: {read:{},write:{}} }));
vi.mock('../../src/lib/apiErrorHandler', () => ({reportApiError:vi.fn()}));
vi.mock('../../src/lib/commander/audit', () => ({logAction:vi.fn(async()=>null),AuditActions:{}}));
vi.mock('../../src/lib/commander/pushNotifications', () => ({sendPushNotification:vi.fn(),isOneSignalConfigured:()=>false}));
vi.mock('../../src/lib/commander/tableTabletAuth', () => ({broadcastTableSync:vi.fn()}));

const {default:payout} = await import('../../pages/api/tournaments/[id]/payout');
const {default:eliminate} = await import('../../pages/api/tournaments/[id]/eliminate');
const {default:vault} = await import('../../pages/api/tournaments/[id]/mystery-bounty');
const floor = staffRow('floor',12,'floor');
const dealer = staffRow('dealer',12,'dealer');
const eventId = '00000000-0000-4000-a000-000000000001';
const post = async (handler,body,user=floor) => call(handler,{method:'POST',body,query:{id:eventId},headers:await staffHeader(user)});
function seed(event,entries=[],extra=[]) {
  return harness.reset({
    commander_staff:[floor,dealer],
    commander_tournaments:[{id:eventId,venue_id:12,status:'running',...event},...extra],
    commander_tournament_entries:entries.map(row=>({tournament_id:eventId,...row})),
    commander_cash_transactions:[],
  });
}

it('uses the same pre-bust level, day or ITM boundary on the floor as in the knockout transaction',()=>{
  const t={current_day:1,current_level:1,blind_structure:[{},{is_break:true},{}],players_remaining:4,paying_places:3,
    settings:{mystery_bounty:{active_from_level:1},mystery_bounty_activation_mode:'level',mystery_bounty_activation_level:2}};
  expect(mysteryGate(t).eligible).toBe(false);
  expect(mysteryGate({...t,current_level:2}).eligible).toBe(true);
  t.settings.mystery_bounty_activation_mode='day2';
  expect(mysteryGate(t).eligible).toBe(false);
  expect(mysteryGate({...t,current_day:2}).eligible).toBe(true);
  t.settings.mystery_bounty_activation_mode='itm';
  expect(mysteryGate(t).eligible).toBe(false);
  expect(mysteryGate({...t,players_remaining:3}).eligible).toBe(true);
  t.settings.mystery_bounty_activation_mode='immediate';
  expect(mysteryGate(t).eligible).toBe(true);
});

it('keeps management of vault locks separate from presenting a verified draw',async()=>{
  const db=seed({tournament_type:'mystery_bounty'});
  for(const action of ['lock_vault','unlock_vault']) expect((await post(vault,{action})).statusCode).toBe(403);
  expect(db.rpcCalls.some(r=>r.name==='commander_chest_action')).toBe(false);
});

it('issues a verified satellite voucher, rejects repeats, and cannot bypass cage payment on the target',async()=>{
  const db=seed({tournament_type:'satellite',settings:{milestone_chip_target:50000,target_event_id:'paid',target_seat_cost:110}},
    [{id:'a',status:'seated',player_name:'A',current_chips:49999}],
    [{id:'paid',name:'Target',tournament_type:'freezeout',venue_id:12,status:'registration',buyin_amount:100,buyin_fee:10}]);
  const body={action:'claim_milestone_seat',entry_id:'a',target_event_id:'forged',seat_value:9999,milestone_chips:10};
  expect((await post(payout,body)).statusCode).toBe(409);
  db.tables.commander_tournament_entries[0].current_chips=50000;
  const response=await post(payout,body);
  expect(response.body.data).toMatchObject({auto_registered:false,voucher:{target_event_id:'paid',seat_value:110}});
  expect(response.body.data.voucher_code).toBe(response.body.data.voucher.voucher_code);
  expect(db.tables.commander_tournament_entries).toHaveLength(1);
  expect((await post(payout,body)).statusCode).toBe(409);
});

it('refuses unverified, paid, cancelled and cashed simultaneous finishes and ignores client-configured prize amounts',async()=>{
  const busted_players=[{entry_id:'a',pre_hand_chips:200},{entry_id:'b',pre_hand_chips:100}];
  const db=seed({tournament_type:'freezeout',buyin_amount:100,settings:{hand_for_hand_state:{active:true,simultaneous_busts:busted_players}},
    payout_structure:[{position:1,percentage:60},{position:2,percentage:40}]},
    [{id:'a',status:'eliminated',finish_position:2},{id:'b',status:'eliminated',finish_position:3},{id:'c',status:'active'}]);
  const body={action:'resolve_h4h_busts',busted_players,payout_slots:[99999,88888]};
  expect((await post(eliminate,body,dealer)).statusCode).toBe(403);
  expect((await post(eliminate,{...body,busted_players:[{entry_id:'c'},busted_players[1]]})).statusCode).toBe(409);
  const a=db.tables.commander_tournament_entries[0];
  for (const status of ['active','cashed','cancelled']) {
    a.status=status;
    expect((await post(eliminate,body)).statusCode).toBe(409);
  }
  a.status='eliminated';
  a.payout_status='paid';
  expect((await post(eliminate,body)).statusCode).toBe(409);
  a.payout_status=null;
  db.tables.commander_cash_transactions.push({venue_id:12,tournament_id:eventId,type:'cash_out',idempotency_key:'tournament-payout:a:2'});
  expect((await post(eliminate,body)).statusCode).toBe(409);
  db.tables.commander_cash_transactions[0].voided_at='2026-12-10';
  const response=await post(eliminate,body);
  expect(response.statusCode).toBe(200);
  expect(response.body.data.placements.map(p=>p.payout_amount)).toEqual([120,0]);
});

it('carries the mystery liability into the journal once and excludes table-paid bounties',()=>{
  const event={tournament_type:'mystery_bounty'};
  const gl=buildAccountingGlJournalCsv(event,{prize_pool_collected:tournamentJournalPool(event,75,25),house_fees_collected:10});
  expect(gl).toMatchObject({balanced:true,totalDebit:110,totalCredit:110});
  expect(tournamentJournalPool({tournament_type:'pko'},75,25)).toBe(75);
});

it('keeps fee-only and buy-in league finals at the cage',async()=>{
  const {default:season}=await import('../../pages/api/leagues/[id]/season');
  const manager=staffRow('manager',12,'manager');
  const tid='00000000-0000-4000-a000-000000000002';
  for (const [buyin_amount,buyin_fee] of [[0,10],[50,0],[null,0]]) {
    const db=harness.reset({commander_staff:[manager],commander_leagues:[{id:eventId,venue_id:12}],
      commander_tournaments:[{id:tid,venue_id:12,buyin_amount,buyin_fee,status:'scheduled',settings:{league_championship_of:eventId}}]});
    for (const action of ['seed_championship','championship_no_show']) {
      const result=await post(season,{action,tournament_id:tid,entry_id:eventId},manager);
      expect(result.body?.error?.code).toBe('CAGE_REQUIRED');
    }
    expect(db.rpcCalls.some(r=>r.name==='commander_league_no_show')).toBe(false);
    expect(db.writes).toEqual([]);
  }
});

it('refuses to cancel an ordinary seat, a foreign venue seat or a seat already in play as a qualifier',async()=>{
  const {default:season}=await import('../../pages/api/leagues/[id]/season');
  const tid='00000000-0000-4000-a000-000000000002';
  for(const [venue_id,status,payment_method,league_qualifier_of,code] of [
    [13,'scheduled','comp',eventId,404], [12,'running','comp',eventId,409],
    [12,'scheduled','cash',eventId,404], [12,'scheduled','comp',tid,409]
  ]){
    const db=harness.reset({commander_staff:[floor],commander_leagues:[{id:eventId,venue_id:13,venues:[12],scoring_system:{version:2,championship_enabled:true}}],
      commander_tournaments:[{id:tid,venue_id,buyin_amount:0,buyin_fee:0,status,settings:{league_championship_of:eventId}}],
      commander_tournament_entries:[{id:eventId,tournament_id:tid,status:'seated',payment_method,metadata:{league_qualifier_of}}]});
    const result=await post(season,{action:'championship_no_show',tournament_id:tid,entry_id:eventId});
    expect(result.statusCode).toBe(code);
    if (league_qualifier_of !== eventId) expect(result.body?.error?.code).toBe('NOT_A_QUALIFIER');
    expect(db.writes).toEqual([]);
    expect(db.rpcCalls.some(r=>r.name==='commander_league_no_show')).toBe(false);
  }
});

it('uses the signed-in venue for a participating club and offers only an eligible alternate',async()=>{
  const {default:season}=await import('../../pages/api/leagues/[id]/season');
  const tid='00000000-0000-4000-a000-000000000002';
  const db=harness.reset({
    commander_staff:[floor],
    commander_leagues:[{id:eventId,venue_id:13,venues:[12],scoring_system:{version:2,championship_enabled:true,
      championship_qualify_count:1,min_events_to_qualify:3,dues_required_for_championship:true,season_dues:10}}],
    commander_tournaments:[{id:tid,venue_id:12,buyin_amount:0,buyin_fee:0,status:'scheduled',settings:{league_championship_of:eventId}}],
    commander_tournament_entries:[{id:eventId,tournament_id:tid,player_name:'Original',status:'seated',payment_method:'comp',metadata:{league_qualifier_of:eventId}}],
    commander_league_standings:['Original','Unpaid','Absent','Eligible'].map((player_name,i)=>({league_id:eventId,
      player_name,player_key:'n:'+player_name.toLowerCase(),points:10-i,events_played:i===2?1:5})),
    commander_league_memberships:['original','absent','eligible'].map(key=>({league_id:eventId,player_key:'n:'+key,dues_paid:true,enrolled:true})),
  });
  let called;
  db.rpcHandlers.commander_league_no_show=(args)=>{called=args;return {data:null,error:null};};
  const result=await post(season,{action:'championship_no_show',tournament_id:tid,entry_id:eventId,alternate:'Unpaid',venue_id:13});
  expect(called).toMatchObject({p_venue:12,p_event:tid,p_league:eventId,p_entry:eventId,p_alternate:{player_name:'Eligible'}});
  expect(result.body?.error?.code).toBe('SEAT_CHANGED');
  expect(db.writes).toEqual([]);
});

it('counts separately paid dues or current paid membership inside the league only',async()=>{
  const {loadLeagueBoard}=await import('../../src/lib/commander/leagueBoard');
  const league={id:eventId,venue_id:13,venues:[12],scoring_system:{version:2,championship_enabled:true,championship_qualify_count:10,
    season_dues:20,dues_included_with_membership:true,dues_required_for_championship:true}};
  const rows=['Elsewhere','Expired','Participating','Host','Direct','Suspended','Earned'];
  const db=harness.reset({
    commander_league_standings:rows.map((player_name,i)=>({league_id:eventId,player_name,member_id:i+1,player_id:'user'+i,
      player_key:'p:user'+i,points:30-i,events_played:10})),
    commander_league_memberships:[{league_id:eventId,player_key:'p:user4',dues_paid:true,enrolled:true}],
    commander_members:rows.map((_,i)=>({id:i+1,user_id:'user'+i,venue_id:[99,13,12,13,99,12,13][i],membership_active:true,
      membership_tier:i===6?'Gold':'monthly',membership_status:i===5?'suspended':'active',membership_expires:i===1?'2026-01-01':'2027-01-01'})),
  });
  const board=await loadLeagueBoard(harness.client(),league,{sync:false,now:new Date('2026-12-13T18:00:00Z')});
  expect(board.standings.filter(s=>s.qualified).map(s=>s.player_name)).toEqual(['Participating','Host','Direct']);
  expect(db.writes).toEqual([]);
});
