/**
 * Live Tournament Media Blog, Public Chip-Count Leaderboard & Winner Share Cards API (Phase 3 - Item #7)
 * GET  /api/commander/tournaments/[id]/media-feed  (public-safe: 15m RFID embargo + PII redacted)
 * POST /api/commander/tournaments/[id]/media-feed  (staff-guarded TD/media blog post creation)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { isPublicTournamentRow, isPublicVenueRow } from '../../../../src/lib/commander/publicVisibility';
import { publicAlias } from '../../../../src/lib/commander/publicAlias';
import { clockSnapshot } from '../../../../src/lib/commander/tournamentStory';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { recapName, tournamentRecap } from '../../../../src/lib/commander/tournamentRecap';
import { countsTowardPrizePool } from '../../../../src/lib/commander/prizePoolCounts';
import { publishTournamentCoverage } from '../../../../src/lib/commander/tournamentCoverage';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyTournamentMediaWrite } from '../../../../src/lib/commander/tournamentRoles';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  publicTournamentPhotoUrl,
  DEFAULT_RFID_EMBARGO_MINUTES,
  validateAndSanitizeMediaPostInput,
  filterAndSanitizePublicMediaUpdates,
  rankPublicChipLeaders,
  resolvePublicEntrantName,
  buildTournamentWinnerShareCard,
} from '../../../../src/lib/commander/tournamentMediaFeed';

// Never expose raw share metadata or invent historical stakes for older coverage.
function publicReport(report) {
  if (report?.is_break === true) return { is_break: true };
  if (!Number.isSafeInteger(report?.level) || report.level < 1) return null;
  const { level, sb, bb, ante } = report;
  if (![sb, bb, ante].every(value => Number.isSafeInteger(value) && value >= 0) || !bb) return { level };
  return { level, sb, bb, ante };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/media-feed');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const tournamentId = String(req.query?.id || '').trim();
    if (!tournamentId) {
      return res.status(400).json({ success: false, error: 'Tournament ID Is Required' });
    }

    const sb = getSupabase();

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;

      const { data: tournament, error: tourneyErr } = await sb
        .from('commander_tournaments')
        .select('id, venue_id, name, status, broadcast_to_smarter, buyin_amount, buyin_fee, current_entries, actual_prizepool, guaranteed_pool, rebuy_amount, addon_amount, bounty_amount, tournament_type, settings')
        .eq('id', tournamentId)
        .maybeSingle();

      if (tourneyErr) throw tourneyErr;
      if (!isPublicTournamentRow(tournament)) {
        return res.status(404).json({ success: false, error: 'Tournament Not Found' });
      }

      const [
        { data: venueRow, error: venueErr },
        { rows: mediaRows, truncated: incompleteHistory },
        { rows: entryRows, truncated },
      ] = await Promise.all([
        sb.from('poker_venues').select('id, name, city, state, is_active, is_suppressed, canonical_venue_id').eq('id', tournament.venue_id).maybeSingle(),
        readAllPages(() => sb
          .from('commander_tournament_media_updates')
          .select('id, venue_id, tournament_id, update_type, headline, body_markdown, table_number, chip_counts, share_card_meta, is_published, author_name, created_at')
          .eq('tournament_id', tournamentId)
          .eq('venue_id', tournament.venue_id)
          .eq('is_published', true)),
        readAllPages(() => sb
          .from('commander_tournament_entries')
          .select('id, player_id, player_name, table_number, seat_number, current_chips, status, finish_position, payout_amount, metadata, notes, rebuy_count, addon_taken, reentry_of').neq('commander_unlisted', true)
          .eq('tournament_id', tournamentId)),
      ]);

      if (venueErr) throw venueErr;
      if (!isPublicVenueRow(venueRow)) {
        return res.status(404).json({ success: false, error: 'Tournament Not Found' });
      }
      if (incompleteHistory) throw new Error('Incomplete tournament coverage');
      if (truncated) throw new Error('Incomplete tournament field');

      const embargoMinutes = Number(tournament?.settings?.stream_delay_minutes) > 0
        ? Math.max(DEFAULT_RFID_EMBARGO_MINUTES, Number(tournament.settings.stream_delay_minutes))
        : DEFAULT_RFID_EMBARGO_MINUTES;

      const { updates, embargoed_rfid_count: embargoedRfidCount } = filterAndSanitizePublicMediaUpdates(
        mediaRows || [],
        { nowMs: Date.now(), embargoMinutes },
      );

      const entries = entryRows.filter(countsTowardPrizePool).map((entry) => ({
        ...entry, player_name: recapName(entry),
      }));
      // Archived chip-count posts have no account key. Match against eligible
      // names in this tournament before reducing a display name to its initials.
      const listedNames = new Set(entryRows.flatMap(e => [e.player_name, resolvePublicEntrantName(e)]));
      const chipLeaders = rankPublicChipLeaders(entries, { limit: 25 });
      const recap = tournament.status === 'completed' ? tournamentRecap(tournament, entries) : null;
      const winnerEntry = recap?.champion && entries.find((e) => Number(e.finish_position) === 1);
      const shareCard = winnerEntry
        ? buildTournamentWinnerShareCard({
            tournament,
            venue: venueRow || {},
            entry: winnerEntry,
            finishPosition: Number(winnerEntry.finish_position) || 1,
            payoutAmount: Number(winnerEntry.payout_amount) || 0,
            totalEntries: recap.entries,
          })
        : null;

      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournament.id,
          tournament_name: tournament.name,
          status: tournament.status,
          rfid_embargo_minutes: embargoMinutes,
          embargoed_rfid_count: embargoedRfidCount,
          recap,
          updates: updates.map((row) => ({
            ...row,
            chip_counts: row.chip_counts.filter(stack => listedNames.has(stack.player_name)).map((stack) => ({ ...stack, player_name: publicAlias(stack.player_name) })),
            share_card_meta: {
              photo_url: publicTournamentPhotoUrl(row.share_card_meta.photo_url, tournament),
              report: publicReport(row.share_card_meta.report),
            },
          })),
          chip_leaders: chipLeaders,
          winner_share_card: shareCard,
        },
      });
    }

    // POST: Staff-guarded TD / Media Reporter blog creation
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyTournamentMediaWrite(req, res, staff)) return;

    const { data: tournament, error: tourneyErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status, current_entries, current_level, blind_structure')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tourneyErr) throw tourneyErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: 'Tournament Not Found' });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const sanitized = validateAndSanitizeMediaPostInput({
      ...body,
      author_name: body.author_name || staff.display_name || staff.name || 'Tournament Media',
    });
    if (!sanitized.ok) {
      return res.status(400).json({ success: false, error: sanitized.error });
    }

    if (sanitized.record.update_type === 'winner' && tournament.status !== 'completed') {
      return res.status(409).json({ success: false, error: 'Final Results Pending' });
    }
    const shareCardMeta = clockSnapshot(tournament);
    if (tournament.status === 'completed' && ['winner', 'final_table'].includes(sanitized.record.update_type)) {
      const card = buildTournamentWinnerShareCard({
        tournament,
        venue: { name: staff.venue_name || 'Club Commander' },
        entry: { player_name: body.winner_name || sanitized.record.chip_counts[0]?.player_name || sanitized.record.headline },
        finishPosition: sanitized.record.update_type === 'winner' ? 1 : Number(body.finish_position) || 9,
        payoutAmount: Number(body.payout_amount) || 0,
        totalEntries: Number(tournament.current_entries) || 1,
      });
      Object.assign(shareCardMeta, {
        badge_title: card.badge_title,
        player_name: card.player_name,
        place_ordinal: card.place_ordinal,
        payout_formatted: card.payout_formatted,
        verification_code: card.verification_code,
        share_caption: card.share_caption,
      });
    }

    const insertPayload = {
      venue_id: tournament.venue_id,
      tournament_id: tournament.id,
      ...sanitized.record,
      share_card_meta: shareCardMeta,
      created_at: new Date().toISOString(),
    };

    const { data: created, error: insertErr } = await sb
      .from('commander_tournament_media_updates')
      .insert(insertPayload)
      .select('id, venue_id, tournament_id, update_type, headline, body_markdown, table_number, chip_counts, share_card_meta, is_published, author_name, created_at')
      .maybeSingle();

    if (insertErr) throw insertErr;

    return res.status(201).json({
      success: true,
      data: {
        update: created || insertPayload,
        coverage: insertPayload.is_published ? await publishTournamentCoverage(sb, tournament.id, tournament.venue_id) : null,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[api/tournaments/[id]/media-feed] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
