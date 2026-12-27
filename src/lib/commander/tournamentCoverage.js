import { isPublicTournamentRow, isPublicVenueRow } from './publicVisibility';
import { readAllPages } from './pagedRead';
import { readAutomationPause } from './automationPause';
import { tournamentRecap, recapName } from './tournamentRecap';
import { isEntryPrivacyOptOut } from './entryPrivacy';
import { countsTowardPrizePool } from './prizePoolCounts';
import { filterAndSanitizePublicMediaUpdates, publicTournamentPhotoUrl, redactMediaPiiText } from './tournamentMediaFeed';

function checked({ data, error }) {
  if (error) throw error;
  return data;
}
const money = n => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

export function coveragePost(t, entries, media, key) {
  const done = t.status === 'completed';
  const r = tournamentRecap(t, entries);
  const { updates } = filterAndSanitizePublicMediaUpdates(media, {
    embargoMinutes: Math.max(15, Number(t.settings?.stream_delay_minutes) || 0),
  });
  const photos = updates.map(m => publicTournamentPhotoUrl(m.share_card_meta?.photo_url, t)).filter(Boolean);
  const notes = updates.map(m => ({ at: m.created_at, text: ['Tournament Update', 'Tournament Photo'].includes(m.headline)
    ? m.body_markdown || m.headline
    : [m.headline, m.body_markdown].filter(Boolean).join('\n') }));
  const desk = t.settings?.wave8_state?.media_updates;
  if (Array.isArray(desk)) for (const m of desk) {
    if (m?.public_visible === true) notes.push({ at: m.created_at, text: redactMediaPiiText([m.headline, m.body].filter(Boolean).join(' ')) });
  }
  const lines = [redactMediaPiiText(t.name) + (done ? (r.champion ? ' | Official Results' : ' | Results Pending') : ' | Tournament Updates')];
  const latest = notes.filter(n => n.text).sort((a,b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (!done && latest) lines.push(latest.text.slice(0, 1200));
  lines.push(money(r.buyin) + ' buy-in • ' + r.players + ' players • ' + r.entries + ' entries',
    money(r.pool) + ' prize pool' + (done ? ' • ' + r.places + ' places paid' : ''));
  if (done) {
    lines.push(r.champion ? 'Champion: ' + r.champion + (r.isSeat ? ' - Seat' : r.amount ? ' - ' + money(r.amount) : '') : 'Final Standings Pending');
    for (const entry of entries.filter(countsTowardPrizePool).sort((a,b) => a.finish_position - b.finish_position)) {
      const n = Number(entry.finish_position);
      if (!(n >= 2 && n <= 9 && Number(entry.payout_amount) > 0)) continue;
      lines.push(n + (n === 2 ? 'nd ' : n === 3 ? 'rd ' : 'th ') + recapName(entry) + ' - ' +
        (entry.metadata?.satellite_seat_awarded ? 'Seat' : money(entry.payout_amount)));
    }
  } else {
    const leaders = entries.filter(e => countsTowardPrizePool(e) && ['active','seated','playing'].includes(e.status) && Number(e.current_chips) > 0)
      .sort((a,b) => b.current_chips - a.current_chips).slice(0, 5);
    if (leaders.length) lines.push('Top Stacks', ...leaders.map(e =>
      (isEntryPrivacyOptOut(e) ? 'Anonymous Player' : recapName(e)) + ' • ' + Number(e.current_chips).toLocaleString('en-US')));
  }
  if (done && latest) lines.push('From The Coverage Desk',latest.text.slice(0,1200));
  const publicUrl = 'https://commander.smarter.poker/commander/tournaments/' + t.id + '/public';
  lines.push(publicUrl);
  return {
    link_preview: {
      url: 'https://smarter.poker/commander/tournaments/' + t.id + '/public', title: 'Read Full Tournament Coverage', siteName: 'Club Commander',
      description: redactMediaPiiText(t.name) + (done ? ' | Stories, Photos And Final Standings' : ' | Live Updates, Photos And Chip Counts'),
    },
    content: lines.join('\n'), media_urls: [...new Set(photos)].slice(0, 20),
    metadata: { tournament_id: t.id, publication_key: key, post_kind: 'results', status: t.status,
      auto_synced: true, actual_prizepool: r.pool, total_entries: r.entries, players: r.players,
      ...(done ? { champion: r.champion, places_paid: r.places, first_prize: r.amount } : {}) },
    updated_at: new Date().toISOString(),
  };
}

// One post per official page and event. The database unique publication_key
// arbitrates concurrent creates. Re-read the full snapshot on a lost CAS.
async function save(db, id, venueId, retry) {
  const t = checked(await db.from('commander_tournaments')
    .select('id,venue_id,name,status,broadcast_to_smarter,settings,buyin_amount,buyin_fee,rebuy_amount,addon_amount,guaranteed_pool,actual_prizepool,bounty_amount,tournament_type')
    .eq('id', id).eq('venue_id', venueId).maybeSingle());
  if (!isPublicTournamentRow(t) || t.status === 'cancelled') return { synced:false, reason:'Tournament Is Not Public' };
  const venue = checked(await db.from('poker_venues').select('id,social_hub_page_id,is_active,is_suppressed,canonical_venue_id')
    .eq('id', venueId).maybeSingle());
  const missing = { synced:false, reason:'No Public Club Page Linked To This Venue' };
  if (!isPublicVenueRow(venue) || !venue.social_hub_page_id) return missing;
  const page = checked(await db.from('social_pages').select('id,owner_id')
    .eq('id', venue.social_hub_page_id).eq('linked_venue_id', String(venueId)).eq('is_public', true).maybeSingle());
  if (!page?.owner_id) return missing;
  const pause = await readAutomationPause(db, venueId);
  if (pause.error) throw pause.error;
  if (pause.paused) return { synced:false, reason:'Club Automation Is Paused' };
  const key = 'commander:coverage:' + page.id + ':' + id;
  const old = checked(await db.from('social_page_posts').select('id,updated_at,metadata,visibility,is_approved')
    .eq('page_id', page.id).eq('author_id',page.owner_id).eq('content_type','event')
    .filter('metadata->>tournament_id','eq',String(id)).limit(10))?.find(p => p.metadata?.post_kind === 'results');
  if (old && (old.is_approved === false || old.visibility !== 'public')) return { synced:false, reason:'Club Post Is Not Public' };
  if (old?.metadata?.status === 'completed' && t.status !== 'completed') return { synced:false, reason:'Results Already Posted' };
  const [{ rows, truncated }, media] = await Promise.all([
    readAllPages(() => db.from('commander_tournament_entries')
      .select('id,player_id,player_name,notes,metadata,finish_position,payout_amount,status,rebuy_count,reentry_of,addon_taken,current_chips')
      .eq('tournament_id', id)),
    db.from('commander_tournament_media_updates').select('id,created_at,update_type,headline,body_markdown,is_published,share_card_meta')
      .eq('venue_id',venueId).eq('tournament_id',id).eq('is_published',true).order('created_at',{ascending:false}).limit(500),
  ]);
  if (truncated) throw new Error('Incomplete Tournament Field');
  const payload = coveragePost(t, rows, checked(media) || [], key);
  // Surface the finished recap among new posts even after days of live reporting.
  if (old && old.metadata?.status !== 'completed' && t.status === 'completed') payload.created_at = payload.updated_at;
  const current = checked(await db.from('commander_tournaments').select('id,status,broadcast_to_smarter,settings')
    .eq('id',id).eq('venue_id',venueId).maybeSingle());
  if (!isPublicTournamentRow(current) || current.status !== t.status) {
    if (retry) return save(db,id,venueId,false);
    throw new Error('Tournament Changed During Publication');
  }
  let write;
  if (old) {
    const update = db.from('social_page_posts').update(payload).eq('id',old.id).eq('page_id',page.id)
      .eq('author_id',page.owner_id).eq('visibility','public').eq('is_approved',true);
    write = old.updated_at ? update.eq('updated_at',old.updated_at) : update.is('updated_at',null);
  } else {
    write = db.from('social_page_posts').insert({ ...payload, page_id:page.id, author_id:page.owner_id,
      content_type:'event', visibility:'public', is_approved:true, is_pinned:false });
  }
  const {data,error} = await write.select('id').maybeSingle();
  if (retry && (error?.code === '23505' || (!error && !data))) return save(db,id,venueId,false);
  if (error || !data) throw error || new Error('Post Changed During Publication');
  return { synced:true, post_id:data.id, post_kind:'results', action:old ? 'updated' : 'created' };
}

export async function publishTournamentCoverage(db,id,venueId) {
  try {
    return await save(db,id,venueId,true);
  } catch (err) {
    console.error('[tournament coverage]', id, err?.code || err?.message);
    return { synced:false, reason:'Could Not Publish To The Club Page. Retry From Results.' };
  }
}
