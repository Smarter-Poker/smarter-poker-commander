/**
 * Sync Tournament to Club Page API
 * When a tournament is created/updated/cancelled in Commander,
 * auto-post or update the schedule on the venue's Club Page
 *
 * POST /api/commander/sync-tournament-to-club
 * Body: { venue_id, tournament }
 * Auth: x-staff-session header (verified via guardStaff)
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../src/lib/commander/roleGuard';
import { fetchVenueTimeZone } from '../../src/lib/commander/venueTimeZone';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { createHash } from 'node:crypto';
import { publishTournamentCoverage } from '../../src/lib/commander/tournamentCoverage';
import { denyTournamentMediaWrite } from '../../src/lib/commander/tournamentRoles';
import { isPublicTournamentRow, isPublicVenueRow } from '../../src/lib/commander/publicVisibility';
import { clockSnapshot } from '../../src/lib/commander/tournamentStory';
import { validateAndSanitizeMediaPostInput } from '../../src/lib/commander/tournamentMediaFeed';

export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('sync-tournament-to-club');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const fail = (res, code, error) => res.status(code).json({ success: false, error });
const digest = value => createHash('sha256').update(value).digest('hex');

async function addUpdate(db, tournament, staff, body, res) {
    const { id: tournamentId, venue_id: venue } = tournament;
    const { upload, text = '', headline = '', byline = '', request_id: nonce } = body;
    if (typeof nonce !== 'string' || !/^[a-f0-9-]{36}$/i.test(nonce)
        || typeof headline !== 'string' || headline.length > 180
        || typeof byline !== 'string' || byline.length > 80
        || typeof text !== 'string' || text.length > (headline.trim() ? 4000 : 2000)) {
        return fail(res, 400, 'Invalid Tournament Update');
    }
    const parsed = validateAndSanitizeMediaPostInput({
        headline: headline.trim() || (upload ? 'Tournament Photo' : 'Tournament Update'),
        author_name: byline,
        body_markdown: text,
    });
    if (!parsed.ok) return fail(res, 400, parsed.error);
    if (!parsed.record.body_markdown && !upload) {
        return fail(res, 400, 'Write An Update Or Add A Photo');
    }
    // Stable per staff submission. A retry after a lost reply cannot insert a second update.
    const hash = digest(JSON.stringify([venue, tournamentId, staff.id, nonce]));
    const id = [hash.slice(0,8), hash.slice(8,12), '5'+hash.slice(13,16), '8'+hash.slice(17,20), hash.slice(20,32)].join('-');
    const table = 'commander_tournament_media_updates';
    const readUpdate = () => db.from(table).select('headline,author_name,body_markdown,share_card_meta')
        .eq('id', id).eq('venue_id', venue).eq('tournament_id', tournamentId).maybeSingle();
    const prior = await readUpdate();
    if (prior.error) throw prior.error;
    const share_card_meta = clockSnapshot(tournament);
    if (upload) {
        if (typeof upload !== 'string' || upload.length > 4000000 || !/^data:image\/(jpeg|png|webp);base64,/.test(upload)) {
            return fail(res, 400, 'Choose A JPG, PNG Or WebP Image Up To 2.8 MB');
        }
        const sharp = (await import('sharp')).default;
        let bytes;
        try {
            const file = sharp(Buffer.from(upload.split(',')[1], 'base64'), { limitInputPixels: 25000000 });
            const meta = await file.metadata();
            if (!['jpeg', 'png', 'webp'].includes(meta.format)) return fail(res, 400, 'Invalid Image Format');
            bytes = await file.rotate().resize(1500, 1500, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 88 }).toBuffer();
        } catch {
            return fail(res, 400, 'Choose A Valid JPG, PNG Or WebP Image');
        }
        const key = 'tournaments/' + venue + '/' + tournamentId + '/' + digest(bytes) + '.webp';
        const bucket = db.storage.from('social-media');
        if (!prior.data) {
            const { error } = await bucket.upload(key, bytes, { contentType: 'image/webp', upsert: false });
            if (error && error.error !== 'Duplicate' && error.code !== 'Duplicate') throw error;
        }
        share_card_meta.photo_url = bucket.getPublicUrl(key).data.publicUrl;
    }

    const result = prior.data ? { data: null } : await db.from(table).upsert({
        ...parsed.record, id, venue_id: venue, tournament_id: tournamentId, share_card_meta,
    }, { onConflict: 'id', ignoreDuplicates: true }).select('id').maybeSingle();
    if (result.error) throw result.error;
    if (!result.data) {
        const existing = prior.data ? prior : await readUpdate();
        if (existing.error) throw existing.error;
        if (!existing.data || existing.data.headline !== parsed.record.headline ||
            existing.data.author_name !== parsed.record.author_name ||
            existing.data.body_markdown !== parsed.record.body_markdown ||
            existing.data.share_card_meta?.photo_url !== share_card_meta.photo_url) {
            return fail(res, 409, 'This Update Has Already Been Submitted With Different Content');
        }
    }
    return syncCoverage(db, tournament, res, id);
}

async function syncCoverage(db, tournament, res, updateId) {
    try {
        const result = await publishTournamentCoverage(db, tournament.id, tournament.venue_id);
        return res.status(result.synced ? 201 : 200).json({ success: true, ...result, update_id: updateId });
    } catch (error) {
        if (!updateId) throw error;
        console.warn('Club Page publication failed after saving tournament update', error.message);
        return res.status(200).json({
            success: true, synced: false, update_id: updateId,
            reason: 'Update Saved. Retry Publishing To The Club Page.',
        });
    }
}

function formatDateInZone(iso, timeZone) {
    if (!iso) return { dateStr: 'TBD', timeStr: 'TBD' };
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return { dateStr: 'TBD', timeStr: 'TBD' };
    const dateStr = date.toLocaleDateString('en-US', {
        weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
        ...(timeZone ? { timeZone } : {})
    });
    const timeStr = date.toLocaleTimeString('en-US', {
        hour: 'numeric', minute: '2-digit', hour12: true,
        ...(timeZone ? { timeZone } : {})
    });
    return { dateStr, timeStr };
}

function formatTournamentPost(tournament, timeZone) {
    const { dateStr, timeStr } = formatDateInZone(tournament.scheduled_start, timeZone);

    const buyinNum = Number(tournament.buyin_amount) || 0;
    let buyinStr = buyinNum === 0 ? 'Freeroll' : `$${buyinNum}`;
    if (tournament.buyin_fee) buyinStr += `+$${tournament.buyin_fee}`;
    if (tournament.bounty_amount) buyinStr += ` (+$${tournament.bounty_amount} Bounty)`;

    const chipsStr = tournament.starting_chips >= 1000
        ? `${(tournament.starting_chips / 1000).toFixed(0)}K`
        : tournament.starting_chips;

    // Format the tournament type label properly
    const typeLabels = {
        freezeout: 'Freezeout',
        rebuy: 'Rebuy',
        bounty: 'Bounty',
        pko: 'Progressive Knockout',
        satellite: 'Satellite',
        shootout: 'Shootout',
        turbo: 'Turbo',
        hyper: 'Hyper-Turbo',
    };
    const formatLabel = typeLabels[tournament.tournament_type] ||
        (tournament.tournament_type?.charAt(0).toUpperCase() + tournament.tournament_type?.slice(1)) ||
        'Freezeout';

    const lines = [
        `TOURNAMENT: ${tournament.name}`,
        `Date: ${dateStr}`,
        `Time: ${timeStr}`,
        `Buy-In: ${buyinStr}`,
        `Starting Stack: ${chipsStr} Chips`,
        `Format: ${formatLabel}`,
    ];

    if (tournament.guaranteed_pool) {
        lines.push(`Guaranteed: $${Number(tournament.guaranteed_pool).toLocaleString()}`);
    }

    if (tournament.tournament_type === 'pko') {
        lines.push('Progressive KO: Bounties Grow As Players Are Eliminated');
    }

    if (tournament.status === 'cancelled') {
        lines.unshift('[CANCELLED]');
    }

    return lines.join('\n');
}

// Auth: STAFF - requires valid staff session scoped to venue_id
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

      res.setHeader('Cache-Control', 'private, no-store');

      if (req.method !== 'POST') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // Auth guard - require staff authentication
      const staff = await guardStaff(req, res);
      if (!staff) return;

      // 2026-07-25 audit fix: supabaseUrl/supabaseServiceKey were undefined
      // identifiers - check the env vars getSupabase() actually uses.
      // 2026-12-08: the service-role key is required; the anon key is not a substitute.
      if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
          return res.status(500).json({ success: false, error: 'Server Configuration Error' });
      }

      // 2026-12-10 route audit (CMD-I): this publishes a public, approved post
      // on the room's Club Page as its owner, and it answered any staff
      // session and printed whatever `tournament` object the body carried
      // (name, guarantee, buy-in, prize pool), with no check that the event
      // exists or is this room's. The senders are the tournament screens
      // (owner, manager, dual rate, floor). The post now describes the
      // tournament as the database holds it, and only one of this room's.
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Publishing To The Club Page')) return;

      const { venue_id, tournament: bodyTournament, mode } = req.body || {};

      if (!venue_id || !bodyTournament || typeof bodyTournament !== 'object') {
          return res.status(400).json({ success: false, error: 'Venue ID And Tournament Are Required' });
      }

      // Fail-closed cross-venue guard: staff at Venue A must never publish or
      // overwrite posts on Venue B's Club Page.
      if (denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;

      const tournamentId = String(bodyTournament.id || '').trim();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tournamentId)) {
          return res.status(400).json({ success: false, error: 'A Saved Tournament Is Required' });
      }
      const { data: tournament, error: tournamentErr } = await getSupabase()
          .from('commander_tournaments')
          .select('id, venue_id, name, tournament_type, buyin_amount, buyin_fee, rebuy_amount, addon_amount, starting_chips, scheduled_start, actual_start, ended_at, guaranteed_pool, actual_prizepool, bounty_amount, status, current_level, blind_structure, current_entries, broadcast_to_smarter, settings, poker_venues(id,is_active,is_suppressed,canonical_venue_id)')
          .eq('id', tournamentId)
          .maybeSingle();
      if (tournamentErr) {
          console.warn('Tournament Club Page sync lookup error:', tournamentErr.message || tournamentErr);
          return res.status(500).json({ success: false, error: 'Failed To Sync Tournament To Club Page' });
      }
      if (!tournament || String(tournament.venue_id) !== String(venue_id)) {
          return res.status(404).json({ success: false, error: 'Tournament Not Found At This Venue' });
      }

      try {
          if (!isPublicTournamentRow(tournament)) return fail(res, 403, 'This Tournament Is Not Public');
          if (mode === 'update') {
              if (denyTournamentMediaWrite(req, res, staff)) return;
              if (!isPublicVenueRow(tournament.poker_venues) || tournament.status === 'cancelled') {
                  return fail(res, 403, 'This Tournament Is Not Public');
              }
              return await addUpdate(getSupabase(), tournament, staff, req.body, res);
          }
          if (mode === 'results' || tournament.status === 'completed') {
              if (denyTournamentMediaWrite(req, res, staff)) return;
              return await syncCoverage(getSupabase(), tournament, res);
          }

          // 1. Find the Club Page for this venue
          const { data: pages, error: pagesErr } = await getSupabase()
              .from('social_pages')
              .select('id, owner_id')
              .eq('linked_venue_id', String(venue_id))
              .limit(1);

          if (pagesErr) throw pagesErr;

          if (!pages || pages.length === 0) {
              // No Club Page exists for this venue - return synced: false clearly
              return res.status(200).json({
                  success: true,
                  synced: false,
                  reason: 'No Club Page Linked To This Venue'
              });
          }

          const clubPage = pages[0];
          const venueTz = await fetchVenueTimeZone(getSupabase(), venue_id);
          const postKind = 'schedule';
          let existingPost = null;

          if (tournament.id) {
              let existingQuery = getSupabase()
                  .from('social_page_posts')
                  .select('id, metadata')
                  .eq('page_id', clubPage.id)
                  .eq('content_type', 'event')
                  .filter('metadata->>tournament_id', 'eq', String(tournament.id))
                  .limit(10);

              const { data: posts, error: postsErr } = await existingQuery;
              if (postsErr) throw postsErr;

              if (posts && posts.length > 0) {
                  existingPost = posts.find(p => p.metadata?.post_kind === 'schedule') || null;
              }
          }

          const postContent = formatTournamentPost(tournament, venueTz);
          const postMetadata = {
              tournament_id: tournament.id || null,
              post_kind: postKind,
              tournament_name: tournament.name,
              tournament_type: tournament.tournament_type,
              buyin_amount: tournament.buyin_amount,
              buyin_fee: tournament.buyin_fee,
              starting_chips: tournament.starting_chips,
              scheduled_start: tournament.scheduled_start,
              guaranteed_pool: tournament.guaranteed_pool,
              actual_prizepool: tournament.actual_prizepool ?? null,
              bounty_amount: tournament.bounty_amount || null,
              is_pko: tournament.tournament_type === 'pko',
              status: tournament.status || 'scheduled',
              auto_synced: true,
              synced_at: new Date().toISOString(),
          };

          if (existingPost) {
              // Update existing post
              const { error } = await getSupabase()
                  .from('social_page_posts')
                  .update({
                      content: postContent,
                      metadata: postMetadata,
                      updated_at: new Date().toISOString(),
                  })
                  .eq('id', existingPost.id);

              if (error) throw error;

              return res.status(200).json({
                  success: true,
                  synced: true,
                  action: 'updated',
                  post_kind: postKind,
                  post_id: existingPost.id,
              });
          } else {
              // Create new post
              const { data: newPost, error } = await getSupabase()
                  .from('social_page_posts')
                  .insert({
                      page_id: clubPage.id,
                      author_id: clubPage.owner_id,
                      content: postContent,
                      content_type: 'event',
                      visibility: 'public',
                      is_pinned: false,
                      is_approved: true,
                      metadata: postMetadata,
                  })
                  .select()
                  .maybeSingle();

              if (error) throw error;

              return res.status(201).json({
                  success: true,
                  synced: true,
                  action: 'created',
                  post_kind: postKind,
                  post_id: newPost?.id || null,
              });
          }
      } catch (err) {
          console.warn('Tournament Club Page sync error:', err);
          return res.status(500).json({
              success: false,
              error: 'Failed To Sync Tournament To Club Page',
          });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
