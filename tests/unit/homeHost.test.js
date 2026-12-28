// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest';
import { createElement } from 'react';
import { render,screen,fireEvent,cleanup,waitFor } from '@testing-library/react';
import { discoveryState, eventSummary, homeHostEnabled, isGroupPubliclyDiscoverable } from '../../src/lib/home-games/hostSummary';
import HomeHost from '../../src/components/commander/dashboard/HomeHost';
vi.mock('../../src/lib/supabase',()=>({supabase:{channel:()=>({on:()=>({subscribe:()=>({})})}),removeChannel:vi.fn(),auth:{getSession:async()=>({data:{session:{user:{id:'owner'},access_token:'fixture'}}})}}}));
const staff = {user_id:'owner',role:'owner'};
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('selects only personal home game accounts',()=>{
  expect(homeHostEnabled(staff,true,'home_game')).toBe(true);
  for(const tier of ['charity','club','casino',undefined]) expect(homeHostEnabled(staff,true,tier)).toBe(false);
  expect(homeHostEnabled(staff,false,'home_game')).toBe(false);
  expect(homeHostEnabled({...staff,auth_type:'pin'},true,'home_game')).toBe(false);
});
it('keeps privacy ahead of discovery freshness',()=>{
  const now=Date.now();
  const group={is_active:true,created_at:new Date(now-45*86400000).toISOString()};
  expect(discoveryState(group,null,now)).toBe('Listed');
  expect(discoveryState(group,null,now+1)).toContain('Hidden');
  expect(discoveryState(group,{is_public:false},now)).toBe('Unlisted');
  expect(discoveryState(group,{is_public:true,metadata:{home_listing:{paused:true}}},now)).toBe('Unlisted');
  expect(discoveryState({...group,is_private:true},null,now)).toBe('Private');
  expect(isGroupPubliclyDiscoverable({...group,is_private:false},null,now)).toBe(true);
  expect(isGroupPubliclyDiscoverable({...group,is_private:false},null,now+1)).toBe(false);
  expect(isGroupPubliclyDiscoverable({...group,is_private:false},{is_public:true,metadata:{home_listing:{paused:true}}},now)).toBe(false);
});
it('counts guest seats, separates approvals and withholds raw responses',()=>{
  expect(eventSummary({max_players:5,commander_home_rsvps:[
    {response:'yes',is_confirmed:true,bringing_guests:2},{response:'yes'}, {response:'waitlist'}, {response:'no'}
  ]})).toEqual({max_players:5,late:0,checkedIn:0,reserved:4,confirmed:3,pending:1,waiting:1,open:1,maybe:0,declined:1,awaiting:null});
});
const response = data=>({ok:true,json:async()=>data});
it('connects schedule, invitation, board and messaging to the selected group only',async()=>{
  vi.stubGlobal('fetch',vi.fn(async url=>url.includes('my-commander') ?
    response({home_groups:[{id:'a',name:'First'},{id:'b',name:'Second'}]}) :
    response({owner:true,id:url.slice(-1),slug:'group-'+url.slice(-1),events:[{id:'game',title:'Friday',status:'scheduled'}]})));
  render(createElement(HomeHost,{staff}));
  expect((await screen.findByText('View Lineup')).getAttribute('href')).toMatch(/group-a\?lineupEvent=game#lineup$/);
  fireEvent.change(screen.getByLabelText('Select Home Game'),{target:{value:'b'}});
  expect((await screen.findByText('View Lineup')).getAttribute('href')).toMatch(/group-b\?lineupEvent=game#lineup$/);
  expect(screen.getByText('Send Message').getAttribute('href')).toContain('/b/manage?tab=settings&action=announce');
  expect(screen.getByText('Create Game').getAttribute('href')).toContain('/b/manage?tab=events&action=schedule');
  expect(screen.getByText('Stream The Room').getAttribute('href')).toContain('?group=b');
  fireEvent.click(screen.getByText('Invite Players'));
  expect(screen.getByLabelText('Share Link').value).toBe('https://smarter.poker/hub/home-games/group-b?lineupEvent=game#lineup');
});
it('opens each pending queue for its own event in the selected group',async()=>{
  vi.stubGlobal('scrollTo',vi.fn());
  vi.stubGlobal('fetch',vi.fn(async url=>url.includes('my-commander') ?
    response({home_groups:[{id:'a',name:'First'},{id:'b',name:'Second'}]}) :
    response({owner:true,id:url.slice(-1),events:[
      {id:'friday',title:'Friday',status:'scheduled',pending:1},
      {id:'saturday&other',title:'Saturday',status:'scheduled',pending:2},
      {id:'sunday-mtt',title:'Sunday Tourney',format:'tournament',status:'scheduled',pending:1},
      {id:'sunday',title:'Sunday',status:'scheduled',pending:0}
    ]})));
  render(createElement(HomeHost,{staff}));
  await screen.findByText('Friday');
  fireEvent.change(screen.getByLabelText('Select Home Game'),{target:{value:'b'}});
  await waitFor(()=>expect(screen.getByText('My Listing').getAttribute('href')).toBe('https://smarter.poker/hub/commander/home-games/b/manage?tab=settings'));
  fireEvent.click(screen.getByRole('button',{name:'My Games'}));
  expect(screen.getAllByRole('link',{name:/Pending RSVP Request/}).map(a=>a.getAttribute('href'))).toEqual([
    'https://smarter.poker/hub/commander/home-games/b/manage?tab=events&eventId=friday',
    'https://smarter.poker/hub/commander/home-games/b/manage?tab=events&eventId=saturday%26other',
    'https://smarter.poker/hub/commander/home-games/b/manage?tab=tournaments&eventId=sunday-mtt'
  ]);
  fireEvent.click(screen.getByRole('button',{name:'Players'}));
  expect(screen.getByText('Best Night And Attendance').getAttribute('href')).toBe('https://smarter.poker/hub/commander/home-games/b/manage?tab=night');
  fireEvent.click(screen.getByRole('button',{name:'Messages'}));
  expect(screen.getByText('Message Reach And Delivery').getAttribute('href')).toBe('https://smarter.poker/hub/commander/home-games/b/manage?tab=night');
});
it('shows failure before offering retry and distinguishes an empty account',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce({ok:false}).mockResolvedValueOnce(response({home_groups:[]})));
  render(createElement(HomeHost,{staff}));
  fireEvent.click(await screen.findByText('Retry'));
  expect(await screen.findByText('Create My Home Game')).toBeTruthy();
});
it('previews repeat dates and reports existing games separately',async()=>{
  vi.stubGlobal('scrollTo',vi.fn());
  const send = vi.fn(async url=>url.includes('my-commander') ? response({home_groups:[{id:'a'}]}) :
    url.endsWith('recurring') ? response({success:true,data:{created:[{id:'one'}],skipped_dates:['2099-05-08']}}) :
    response({id:'a',name:'Friday',zone:'America/Chicago',events:[]}));
  vi.stubGlobal('fetch',send);
  render(createElement(HomeHost,{staff}));
  fireEvent.click(await screen.findByText('My Games'));
  fireEvent.click(screen.getByText('Repeat A Game'));
  fireEvent.change(screen.getByLabelText('First Date'),{target:{value:'2099-05-01'}});
  fireEvent.change(screen.getByLabelText('Dates'),{target:{value:'2'}});
  expect(screen.getByLabelText('2099-05-01').checked).toBe(true);
  expect(screen.getByLabelText('2099-05-08').checked).toBe(true);
  fireEvent.click(screen.getByLabelText('2099-05-08'));
  expect(screen.getByText('1 Game Selected')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('2099-05-08'));
  fireEvent.click(screen.getByText('Schedule Games'));
  expect(await screen.findByText('Already Scheduled · 2099-05-08')).toBeTruthy();
  expect(JSON.parse(send.mock.calls.at(-1)[1].body)).toMatchObject({action:'schedule_series',group_id:'a',count:2});
});

it('reports running and reserved seats separately and omits closed tables',()=>{
  const result = eventSummary({commander_home_rsvps:[], commander_home_game_tables:[
    {status:'running',commander_home_seat_reservations:[{status:'seated'},{status:'released'}]},
    {status:'open_for_rsvp',commander_home_seat_reservations:[{status:'reserved'}]},
    {status:'closed',commander_home_seat_reservations:[{status:'seated'}]},
  ]});
  expect(result).toMatchObject({playing:1,locked:1,runningTables:1});
  expect(result).not.toHaveProperty('commander_home_game_tables');
});

it('counts current players once each, guests only against capacity, and never returns contact IDs',()=>{
 const event={max_players:10,commander_home_rsvps:[
  {user_id:'former',response:'no'},{user_id:'maybe',response:'maybe'},
  {user_id:'attending',response:'yes',bringing_guests:2,is_confirmed:true}
 ],commander_home_game_tables:[{status:'running',max_seats:4,commander_home_seat_reservations:[
  {status:'seated'},{status:'reserved'},{status:'released'}]}]};
 const roster=new Set(['attending','maybe','absent']);
 const result=eventSummary(event,roster);
 expect(result).toMatchObject({maybe:1,declined:1,confirmed:3,awaiting:1,playing:1,locked:1,runningTables:1,open:2});
 expect(roster.size).toBe(3);
 expect(JSON.stringify(result)).not.toContain('user_id');
 expect(eventSummary(event,null).awaiting).toBeNull();
});

import { rehearse,rehearsal,stage,distribute } from '../../src/lib/home-games/practice';
it('runs a 30 player rehearsal without changing initial state or accepting invalid seats',()=>{
 const initial=rehearsal();
 expect(initial.players).toHaveLength(30);
 let game=initial;
 const act=(...args)=>{game=rehearse(game,...args);};
 act('Invite'); expect(game.sent).toBe(16);
 act('Approve',13);act('Join',13);
 expect(game.players[13].state).toBe('Waiting');
 act('Late',0);act('Late',1);
 for (let i=2;i<=4;i++) act('Cancel',i);
 act('Start Game');act('Check In',0);act('Break',0);act('Check In',0);
 act('Move',0,2);expect(game.players[0].seat).toBe(1);
 act('Open Table 2');act('Move',0,10);
 for(let i=0;i<7;i++) act('Call Next');
 act('Join',28);act('Join',29);
 expect(game.players[0].seat).toBe(10);
 const seats=game.players.map(p=>p.seat).filter(Boolean);
 expect(seats).toHaveLength(13);
 expect(new Set(seats).size).toBe(seats.length);
 act('Toggle Camera');act('Toggle TV');act('End Game');
 expect(game).toMatchObject({camera:false,screen:false,phase:'Ended'});
 expect(rehearse(game,'Join',22)).toBe(game);
 act('reset');expect(game).toEqual(initial);
 expect(initial.players[0].state).toBe('Confirmed');
});
it('respects host-local dates and balances a random draw without losing names',()=>{
 const now=new Date('2027-01-02T02:00:00Z');
 const game={scheduled_date:'2027-01-01',confirmed:1,min_players:6,open:8};
 expect(stage(game,'America/Los_Angeles',now)).toBe('Game Day');
 expect(stage(game,'UTC',now)).toBe('Review Missed Start');
 expect(stage({...game,open:0,waiting:2},'America/Chicago',now)).toBe('Waitlist Open');
 const seats=distribute('a\nb\nc\nd\ne',4,()=>0);
 expect(seats.map(p=>p.table)).toEqual([1,2,1,2,1]);
 expect(seats.map(p=>p.name).sort()).toEqual(['a','b','c','d','e']);
});
it('isolates demo actions from network writes and real roster data',async()=>{
 const fetcher=vi.fn(async url=>url.includes('my-commander')?response({home_groups:[]}):response({}));
 vi.stubGlobal('fetch',fetcher);
 render(createElement(HomeHost,{staff}));
 fireEvent.click(await screen.findByText('Practice Mode'));
 const calls=fetcher.mock.calls.length;
 fireEvent.click(screen.getByText('Simulate Invitations'));
 fireEvent.click(screen.getByText('Start Demo Game'));
 expect(screen.getByText('Demo Only · Live')).toBeTruthy();
 expect(fetcher.mock.calls.length).toBe(calls);
});

it('counts only current arrivals and future late holds without leaking records',()=>{
  const summary=eventSummary({commander_home_rsvps:[{response:'yes',checked_in_at:'today'},{response:'no',checked_in_at:'yesterday'}],
    commander_home_game_tables:[{status:'running',max_seats:9,commander_home_seat_reservations:[
      {status:'reserved',late_until:'2999-05-01'},{status:'reserved',late_until:'2000-01-01'},{status:'reserved',late_until:'2999-05-01',arrival_at:'today'}]}]});
  expect(summary).toMatchObject({checkedIn:1,late:1});
  expect(summary.commander_home_rsvps).toBeUndefined();
  expect(summary.commander_home_game_tables).toBeUndefined();
});
it('supports a monthly weekday across year and daylight changes with scoped skipped dates',async()=>{
  const {previewSeries}=await import('../../src/lib/home-games/series');
  const series={start_date:'2026-12-03',count:5,cadence:'first_weekday',skip_dates:['2027-01-07']};
  const dates=opts=>previewSeries({...series,...opts},'America/Chicago',0);
  expect(dates().map(d=>d.scheduled_date)).toEqual(['2026-12-03','2027-02-04','2027-03-04','2027-04-01']);
  expect(()=>dates({start_date:'2026-12-10'})).toThrow();
  expect(()=>dates({skip_dates:['2027-02-06']})).toThrow();
  expect(()=>dates({count:1,skip_dates:['2026-12-03']})).toThrow();
});
it('optional covers must come from the signed host upload folder',async()=>{
  const {validHomeCover}=await import('../../src/lib/commander/homeGameInput');
  const origin='https://project.example';
  const file=origin+'/storage/v1/object/public/social-media/social-pages/host/123_photo.webp';
  expect(validHomeCover(null,'host',origin)).toBe(true);
  expect(validHomeCover(file,'host',origin)).toBe(true);
  for (const bad of [file.replace('/host/','/member/'),file+'?id=1',file+'.svg',file.replace('project','other'),file.replace('123','%2F')])
    expect(validHomeCover(bad,'host',origin)).toBe(false);
});

it('keeps the desk on a failed refresh, closes it when access is lost, and offers a co-host the stream',async()=>{
  let answer=null;
  const summary={owner:false,id:'a',name:'Friday Desk',slug:'group-a',events:[]};
  vi.stubGlobal('fetch',vi.fn(async url=>answer?.() ?? (url.includes('my-commander') ? response({home_groups:[{id:'a',name:'Friday'}]}) : response(summary))));
  render(createElement(HomeHost,{staff}));
  expect(await screen.findByText('Friday Desk')).toBeTruthy();
  expect(screen.getByText('Stream The Room').getAttribute('href')).toContain('?group=a');
  for (const failure of [()=>({ok:false,status:503,json:async()=>({})}),()=>{throw new Error('Failed to fetch');}]) {
    answer=failure;
    fireEvent(window,new Event('focus'));
    expect(await screen.findByText(/May Have Changed/)).toBeTruthy();
    expect(screen.getByText('Friday Desk')).toBeTruthy();
    answer=null;
    fireEvent.click(screen.getByText('Try Again'));
    await waitFor(()=>expect(screen.queryByText(/May Have Changed/)).toBeNull());
  }
  answer=()=>({ok:false,status:403,json:async()=>({})});
  fireEvent(window,new Event('focus'));
  expect((await screen.findByRole('alert')).textContent).toContain('Host Access Required');
  expect(screen.queryByText('Friday Desk')).toBeNull();
});
