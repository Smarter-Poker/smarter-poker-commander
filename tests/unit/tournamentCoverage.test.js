import { it, expect } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import { publishTournamentCoverage } from '../../src/lib/commander/tournamentCoverage';

function room(status = 'completed') {
  const db = createMemoryDb({
    commander_tournaments: [{ id:'event', venue_id:12, name:'Deepstack', status,
      buyin_amount:100, buyin_fee:20, rebuy_amount:100, settings:{} }],
    poker_venues: [{ id:12, social_hub_page_id:'page' }],
    social_pages: [{ id:'page', linked_venue_id:'12', is_public:true, owner_id:'owner' }],
    social_page_posts: [],
    commander_tournament_media_updates: [],
    commander_tournament_entries: [
      {id:'a', player_id:'a', player_name:'Alice Example', rebuy_count:1, status:'active',current_chips:5000},
      {id:'b', player_id:'b', player_name:'Bob Example', status:'seated',current_chips:3500, metadata:{ anonymous_results:true }},
      {id:'c', player_id:'a', status:'eliminated', reentry_of:'a'},
      {id:'d', player_id:'d', status:'alternate',rebuy_count:4},
      {id:'e', player_id:'e', status:'cancelled',rebuy_count:3},
    ],
  });
  // The fixture represents one page and one event, with one unique publication key.
  for (const row of db.tables.commander_tournament_entries) row.tournament_id = 'event';
  db.uniqueKeys = { social_page_posts: ['page_id'] };
  return db;
}
const publish = db => publishTournamentCoverage(db.client, 'event', 12);

it('updates one post through the whole event including photos, corrections and simultaneous finishes', async () => {
  const db = room('scheduled');
  const tables = db.tables;
  const photo = (process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co') +
    '/storage/v1/object/public/social-media/tournaments/12/event/' + 'a'.repeat(64) + '.webp';
  tables.commander_tournament_media_updates.push({id:'note',venue_id:12,tournament_id:'event',
    is_published:true,headline:'Opening Hand',body_markdown:'Doors open', share_card_meta:{photo_url:photo}});
  const results = await Promise.all([publish(db),publish(db)]);
  expect(results.every(r => r.synced)).toBe(true);
  const posts = tables.social_page_posts;
  expect(posts).toHaveLength(1);
  expect(posts[0].media_urls).toEqual([photo]);
  expect(posts[0].content).toContain('Doors open');
  expect(posts[0].content).toContain('Opening Hand\nDoors open');
  expect(posts[0].link_preview).toMatchObject({
    url: 'https://smarter.poker/commander/tournaments/event/public',
    title: 'Read Full Tournament Coverage', siteName: 'Club Commander',
  });
  const id = posts[0].id;
  tables.commander_tournaments[0].status = 'running';
  tables.commander_tournament_entries[0].current_chips = 7000;
  expect((await publish(db)).synced).toBe(true);
  expect(posts[0].content).toContain('Alice E. • 7,000');
  expect(posts[0].content).not.toContain('Bob');
  tables.commander_tournaments[0].status = 'completed';
  Object.assign(tables.commander_tournament_entries[0], {status:'winner',finish_position:1,payout_amount:250});
  Object.assign(tables.commander_tournament_entries[1], {status:'eliminated',finish_position:2,payout_amount:150});
  expect(await publish(db)).toMatchObject({synced:true,post_id:id});
  expect(posts).toHaveLength(1);
  expect(posts[0].metadata).toMatchObject({players:2,total_entries:4,actual_prizepool:400,places_paid:2,first_prize:250});
  for (const line of ['$120 buy-in','Champion: Alice E. - $250','2nd Anonymous Player - $150','/event/public']) {
    expect(posts[0].content).toContain(line);
  }
  expect(posts[0].content).not.toContain('Top Stacks');
  expect(posts[0].link_preview.description).toContain('Final Standings');
  tables.commander_tournament_entries[0].payout_amount = 275;
  tables.commander_tournament_entries[1].payout_amount = 125;
  expect((await publish(db)).synced).toBe(true);
  expect(posts[0].metadata.first_prize).toBe(275);
  expect(posts[0].media_urls).toEqual([photo]);
});

it.each([
  t => { t.social_pages[0].linked_venue_id='99'; },
  t => { t.poker_venues[0].is_suppressed=true; },
  t => { t.social_pages[0].is_public=false; },
  t => { t.commander_tournaments[0].broadcast_to_smarter=false; },
  t => { t.commander_tournaments[0].settings.test_batch='qa'; },
  t => { t.commander_tournaments[0].status='cancelled'; },
  t => { t.commander_venue_settings=[{venue_id:12, desk_customization:{automation_pause:{paused:true}}}]; },
])('keeps private and mismatched events off the feed %#', async mutate => {
  const db = room();
  mutate(db.tables);
  expect((await publish(db)).synced).toBe(false);
  expect(db.tables.social_page_posts).toHaveLength(0);
});
