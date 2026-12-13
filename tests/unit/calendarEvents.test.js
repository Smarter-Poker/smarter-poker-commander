import { describe, it, expect, vi, beforeEach } from 'vitest';
import { scheduledRegistrationClose, weekFor, published, eventsForDay, eventCover, clubSchedule, shareLinks, shareCaption } from '../../src/lib/commander/calendarEvents';
import handler from '../../pages/api/calendar-social';

const fixture = vi.hoisted(() => ({ db:null, staff:null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({createClient:() => fixture.db}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({requireServiceRoleKey:() => 'fixture'}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({fetchVenueTimeZone:async () => 'America/Chicago'}));
vi.mock('../../src/lib/commander/auth', () => ({guardStaff:async () => fixture.staff}));
vi.mock('../../src/lib/commander/audit', () => ({logAction:vi.fn()}));
vi.mock('../../src/lib/apiRateLimit', () => ({applyRateLimit:() => true,LIMITS:{read:{},write:{}}}));
vi.mock('../../src/lib/apiErrorHandler', () => ({reportApiError:vi.fn()}));

const page = {id:'11111111-aaaa-aaaa-aaaa-111111111111',slug:'test-club',name:'Test Club',linked_venue_id:'9',is_public:true,owner_id:'owner'};
const day = '2099-12-13';
const event = {id:'22222222-bbbb-bbbb-bbbb-222222222222',name:'Sunday & Friends',status:'scheduled',venue_id:9,scheduled_start:'2099-12-14T02:00:00Z',
  buyin_amount:25,buyin_fee:5,settings:{clock_state:{time:1}},updated_at:'v1',broadcast_to_smarter:true};
const zone = 'America/Chicago';
const body = {action:'share',day,id:event.id,pageId:page.id,caption:shareCaption([event],page.name,zone)};

describe('venue-local calendar', () => {
  it('keeps a complete Sunday week through the year boundary', () => {
    expect(weekFor('2027-01-01')).toEqual(['2026-12-27','2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02']);
    expect(weekFor(null)).toEqual([]);
  });
  it('projects venue cutoffs through breaks only when the scheduled structure is complete', () => {
    const t = { ...event, late_registration_levels: 2, blind_structure: [
      {duration: 30}, {is_break: true, duration: 10}, {duration_minutes: 20}, {duration: 15}
    ] };
    expect(scheduledRegistrationClose(t)).toBe('2099-12-14T03:00:00.000Z');
    expect(scheduledRegistrationClose({...t, late_registration_levels: 0})).toBe(t.scheduled_start);
    expect(scheduledRegistrationClose({...t, late_registration_levels: 4})).toBeNull();
    expect(scheduledRegistrationClose({...t, blind_structure:[{}, {duration: 10}]})).toBeNull();
    expect(scheduledRegistrationClose({...t, status:'running'})).toBeNull();
    expect(scheduledRegistrationClose({...t, late_reg_open:false})).toBeNull();
  });
  it('only publishes eligible events on their local day', () => {
    const rows = [event,{...event,broadcast_to_smarter:false},{...event,settings:{test_batch:'internal'}},{...event,status:'cancelled'}];
    expect(eventsForDay(rows,day,zone)).toEqual([event]);
    expect(eventsForDay(rows,'2099-12-14',zone)).toEqual([]);
    expect(published(event,Date.parse(event.scheduled_start)+1)).toBe(false);
    expect(published({...event,status:'running'},Date.parse(event.scheduled_start)+1)).toBe(true);
  });
  it('encodes the exact club event and caption and rejects an arbitrary image host', () => {
    const link = clubSchedule(page,event.id);
    expect(new URL(link).searchParams.get('event')).toBe(event.id);
    const links = Object.fromEntries(shareLinks(link,body.caption));
    expect(new URL(links.Facebook).searchParams.get('u')).toBe(link);
    expect(new URL(links.WhatsApp).searchParams.get('text')).toContain('Sunday & Friends');
    expect(eventCover({...event,settings:{calendar_cover:'https://untrusted.invalid/photo.jpg'}},true)).toBe('https://commander.smarter.poker/images/calendar/trophy.webp');
    expect(shareLinks('',body.caption)).toHaveLength(0);
  });
});

describe('club publication boundary', () => {
  let tables;
  beforeEach(() => {
    fixture.staff = {id:'staff',venue_id:9,role:'manager'};
    tables = {poker_venues:[{id:9,social_hub_page_id:page.id}],social_pages:[{...page}],commander_tournaments:[{...event}],social_page_posts:[]};
    fixture.db = {from:table => {
      let rows = [...tables[table]];
      const value = (obj,key) => key.split('->>').reduce((o,k)=>o?.[k],obj);
      return {
        select(){return this;},order(){return this;},limit(){return this;},
        eq(k,v){ rows=rows.filter(r => k === 'settings' ? JSON.stringify(r.settings) === v : value(r,k) === v);return this; },
        is(k){ rows=rows.filter(r => value(r,k) == null);return this; },
        gte(k,v){rows=rows.filter(r=>r[k]>=v);return this;}, lt(k,v){rows=rows.filter(r=>r[k]<v);return this;},
        insert(data){rows=[{id:'post',...data}];tables[table].push(...rows);return this;},
        update(data){rows.forEach(r=>Object.assign(r,data));return this;},
        maybeSingle(){return {data:rows[0] || null};},then(ok){ok({data:rows});}
      };
    }};
  });
  async function request(payload,venue_id=9) {
    const res={setHeader(){},status(code){this.code=code;return this;},json(data){this.body=data;}};
    await handler({method:payload ? 'POST':'GET',query:{venue_id},body:payload},res);
    return res;
  }
  it('verifies both ends of a public venue link without disclosing owner IDs', async () => {
    expect((await request()).body.data.page).toEqual({id:page.id,slug:page.slug,name:page.name});
    tables.social_pages[0].linked_venue_id='10';
    expect((await request()).body.data.page).toBeNull();
    expect((await request(body)).code).toBe(409);
  });
  it('prevents venue substitution, private or stale posts and unauthorized writers', async () => {
    expect((await request(body,10)).code).toBe(403);
    expect((await request({...body,caption:'edited'})).code).toBe(409);
    tables.commander_tournaments[0].broadcast_to_smarter=false;
    expect((await request(body)).code).toBe(409);
    fixture.staff.role='dealer';
    expect((await request(body)).code).toBe(403);
    expect(tables.social_page_posts).toHaveLength(0);
  });
  it('posts once on repeat and distinguishes an event post from its day', async () => {
    expect((await request(body)).body.data.postId).toBe('post');
    expect((await request(body)).code).toBe(200);
    expect(tables.social_page_posts).toHaveLength(1);
    expect(tables.social_page_posts[0].content).toContain(clubSchedule(page,event.id));
    expect((await request({...body,id:null})).code).toBe(200);
    expect(tables.social_page_posts).toHaveLength(2);
  });
  it('checks the image version and preserves the clock when changing artwork', async () => {
    const change={action:'cover',id:event.id,version:'v1',cover:'turbo'};
    expect((await request({...change,version:'stale'})).code).toBe(409);
    expect((await request(change)).code).toBe(200);
    expect(tables.commander_tournaments[0].settings).toEqual({clock_state:{time:1},calendar_cover:'turbo'});
  });
});
