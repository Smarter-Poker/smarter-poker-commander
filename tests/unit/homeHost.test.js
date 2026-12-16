// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest';
import { createElement } from 'react';
import { render,screen,fireEvent,cleanup } from '@testing-library/react';
import { discoveryState, eventSummary, homeHostEnabled } from '../../src/lib/home-games/hostSummary';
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
  expect(discoveryState({...group,is_private:true},null,now)).toBe('Private');
});
it('counts guest seats, separates approvals and withholds raw responses',()=>{
  expect(eventSummary({max_players:5,commander_home_rsvps:[
    {response:'yes',is_confirmed:true,bringing_guests:2},{response:'yes'}, {response:'waitlist'}, {response:'no'}
  ]})).toEqual({max_players:5,reserved:4,confirmed:3,pending:1,waiting:1,open:1,maybe:0,declined:1,awaiting:null});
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
  expect(screen.getByText('2099-05-01 · 2099-05-08')).toBeTruthy();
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
