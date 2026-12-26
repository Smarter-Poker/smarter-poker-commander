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
import { readAllPages } from '../../src/lib/commander/pagedRead';
import { prizePoolCounts, tournamentEntryTotal } from '../../src/lib/commander/prizePoolCounts';
import { buildPayoutTable, collectedPrizePool, effectivePrizePool } from './tournaments/[id]/payout';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('sync-tournament-to-club');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// 2026-12-10 (CMD-I): standings and summary come from the results screen
// (they may include projected payouts and satellite seats, which the
// database rows do not carry), so they are accepted, bounded.
const MAX_STANDINGS = 100;
const MAX_AMOUNT = 100000000;

export function isEntryPrivacyOptOut(entry) {
    if (!entry || typeof entry !== 'object') return false;
    const meta = entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
    const prof = entry.profiles && typeof entry.profiles === 'object' ? entry.profiles : {};
    return Boolean(
        entry.privacy_opt_out
        || entry.anonymous_results
        || meta.privacy_opt_out
        || meta.anonymous_results
        || prof.privacy_opt_out
        || prof.anonymous_results
    );
}

export function boundStandings(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_STANDINGS).map((r) => {
        const position = Number.parseInt(r?.position, 10);
        const amount = Number(r?.amount);
        const optedOut = isEntryPrivacyOptOut(r);
        const cleanName = optedOut
            ? 'Anonymous Player'
            : (String(r?.player_name || 'Player').replace(/[\r\n]+/g, ' ').trim().slice(0, 60) || 'Player');
        return {
            position: Number.isInteger(position) && position > 0 && position <= 100000 ? position : 0,
            player_name: cleanName,
            amount: Number.isFinite(amount) && amount >= 0 && amount <= MAX_AMOUNT ? amount : 0,
            is_seat: Boolean(r?.is_seat),
        };
    }).filter((r) => r.position > 0);
}
export function boundSummary(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    const entries = Number.parseInt(raw.total_entries, 10);
    if (Number.isInteger(entries) && entries >= 0 && entries <= 1000000) out.total_entries = entries;
    const pool = Number(raw.prize_pool);
    if (Number.isFinite(pool) && pool >= 0 && pool <= MAX_AMOUNT) out.prize_pool = pool;
    return out;
}

function ordinalLabel(n) {
    const num = Number(n);
    if (!Number.isFinite(num) || num <= 0) return '';
    const rem100 = num % 100;
    if (rem100 >= 11 && rem100 <= 13) return `${num}th`;
    const rem10 = num % 10;
    if (rem10 === 1) return `${num}st`;
    if (rem10 === 2) return `${num}nd`;
    if (rem10 === 3) return `${num}rd`;
    return `${num}th`;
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

function formatResultsPost(tournament, standings = [], summary = {}, timeZone) {
    const { dateStr } = formatDateInZone(tournament.actual_start || tournament.scheduled_start || tournament.ended_at, timeZone);
    const totalEntries = Number(summary.total_entries ?? tournament.current_entries ?? 0);
    const prizePool = Number(summary.prize_pool ?? tournament.actual_prizepool ?? 0);

    const lines = [
        `OFFICIAL RESULTS: ${tournament.name || 'Tournament'}`,
        `Date: ${dateStr}`,
    ];
    if (totalEntries > 0) {
        lines.push(`Entries: ${totalEntries.toLocaleString()}`);
    }
    if (prizePool > 0) {
        lines.push(`Prize Pool: $${Math.round(prizePool).toLocaleString()}`);
    }

    const sorted = (Array.isArray(standings) ? standings : [])
        .filter(r => r && Number(r.position) > 0)
        .sort((a, b) => Number(a.position) - Number(b.position));

    const champion = sorted.find(r => Number(r.position) === 1);
    if (champion) {
        const amt = Number(champion.amount) || 0;
        const prizeText = champion.is_seat
            ? `Seat ($${Math.round(amt).toLocaleString()} Value)`
            : amt > 0 ? `$${Math.round(amt).toLocaleString()}` : '';
        lines.push(`Champion: ${champion.player_name || 'Player'}${prizeText ? ` - ${prizeText}` : ''}`);
    }

    const topRows = sorted.filter(r => Number(r.amount) > 0 || Number(r.position) <= 9).slice(0, 10);
    if (topRows.length > 0) {
        lines.push('');
        lines.push('Final Standings:');
        for (const r of topRows) {
            const amt = Number(r.amount) || 0;
            const prizeText = r.is_seat
                ? ` - Seat ($${Math.round(amt).toLocaleString()})`
                : amt > 0 ? ` - $${Math.round(amt).toLocaleString()}` : '';
            lines.push(`${ordinalLabel(r.position)} ${r.player_name || 'Player'}${prizeText}`);
        }
    }

    return lines.join('\n');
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
          .select('id, venue_id, name, tournament_type, buyin_amount, buyin_fee, rebuy_amount, addon_amount, starting_chips, scheduled_start, actual_start, ended_at, guaranteed_pool, actual_prizepool, bounty_amount, status, current_entries, paying_places, payout_structure, settings')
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
          const isResultsMode = mode === 'results' || tournament.status === 'completed';

          let finalStandings = [];
          let derivedSummary = {};
          if (isResultsMode && tournament.id) {
              const { rows: allEntryRows } = await readAllPages(
                  () => getSupabase()
                      .from('commander_tournament_entries')
                      .select('id, player_id, player_name, status, finish_position, payout_amount, rebuy_count, addon_taken, metadata, profiles(display_name)')
                      .eq('tournament_id', tournament.id)
                      .neq('status', 'cancelled'),
                  { maxRows: 5000 }
              );
              const entries = Array.isArray(allEntryRows) ? allEntryRows : [];
              const counts = prizePoolCounts(entries);
              const collected = collectedPrizePool(tournament, counts);
              const effectivePool = effectivePrizePool(tournament, collected);
              const totalEntries = counts.entries > 0 ? tournamentEntryTotal(counts) : (Number(tournament.current_entries) || 0);
              const payoutTable = buildPayoutTable(tournament, effectivePool, totalEntries);
              const slotByPos = new Map((payoutTable.rows || []).map((r) => [Number(r.position), r]));

              derivedSummary = boundSummary({
                  total_entries: totalEntries,
                  prize_pool: effectivePool,
              });

              const placedRows = entries
                  .filter((e) => Number(e?.finish_position) > 0)
                  .sort((a, b) => Number(a.finish_position) - Number(b.finish_position))
                  .slice(0, MAX_STANDINGS);

              finalStandings = boundStandings(placedRows.map((e) => {
                  const pos = Number(e.finish_position);
                  const slot = slotByPos.get(pos);
                  const recordedAmt = Number(e.payout_amount);
                  const amt = Number.isFinite(recordedAmt) && recordedAmt > 0
                      ? recordedAmt
                      : (Number(slot?.amount) || 0);
                  const isSeat = Boolean(e?.metadata?.satellite_seat_awarded || slot?.is_seat);
                  const optedOut = isEntryPrivacyOptOut(e);
                  return {
                      position: pos,
                      player_name: optedOut
                          ? 'Anonymous Player'
                          : (e.profiles?.display_name || e.player_name || 'Player'),
                      amount: amt,
                      is_seat: isSeat,
                      privacy_opt_out: optedOut,
                  };
              }));
          }

          // 2. Check if a tournament post already exists for this tournament
          //    Uses content_type 'event' (matches DB constraint) + metadata.tournament_id
          let existingPost = null;
          const postKind = isResultsMode ? 'results' : 'schedule';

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
                  existingPost = isResultsMode
                      ? (posts.find(p => p.metadata?.post_kind === 'results') || null)
                      : (posts.find(p => p.metadata?.post_kind !== 'results') || posts[0]);
              }
          }

          const postContent = isResultsMode
              ? formatResultsPost(tournament, finalStandings, derivedSummary, venueTz)
              : formatTournamentPost(tournament, venueTz);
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
              actual_prizepool: derivedSummary?.prize_pool ?? tournament.actual_prizepool ?? null,
              bounty_amount: tournament.bounty_amount || null,
              is_pko: tournament.tournament_type === 'pko',
              status: tournament.status || 'scheduled',
              champion: isResultsMode ? (finalStandings.find(r => Number(r.position) === 1)?.player_name || null) : undefined,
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
