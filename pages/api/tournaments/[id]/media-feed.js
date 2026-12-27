/**
 * Live Tournament Media Blog, Public Chip-Count Leaderboard & Winner Share Cards API (Phase 3 - Item #7)
 * GET  /api/commander/tournaments/[id]/media-feed  (public-safe: 15m RFID embargo + PII redacted)
 * POST /api/commander/tournaments/[id]/media-feed  (staff-guarded TD/media blog post creation)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  DEFAULT_RFID_EMBARGO_MINUTES,
  validateAndSanitizeMediaPostInput,
  filterAndSanitizePublicMediaUpdates,
  rankPublicChipLeaders,
  buildTournamentWinnerShareCard,
} from '../../../../src/lib/commander/tournamentMediaFeed';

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
        .select('id, venue_id, name, status, buyin_amount, current_entries, current_level, blind_structure, settings')
        .eq('id', tournamentId)
        .maybeSingle();

      if (tourneyErr) throw tourneyErr;
      if (!tournament) {
        return res.status(404).json({ success: false, error: 'Tournament Not Found' });
      }

      const [
        { data: venueRow, error: venueErr },
        { data: mediaRows, error: mediaErr },
        { data: entryRows, error: entryErr },
      ] = await Promise.all([
        sb.from('poker_venues').select('id, name, city, state').eq('id', tournament.venue_id).maybeSingle(),
        sb
          .from('commander_tournament_media_updates')
          .select('id, venue_id, tournament_id, update_type, headline, body_markdown, table_number, chip_counts, share_card_meta, is_published, author_name, created_at')
          .eq('tournament_id', tournamentId)
          .eq('is_published', true)
          .order('created_at', { ascending: false })
          .limit(500),
        sb
          .from('commander_tournament_entries')
          .select('id, tournament_id, player_name, table_number, seat_number, current_chips, status, finish_position, payout_amount')
          .eq('tournament_id', tournamentId)
          .limit(1000),
      ]);

      if (venueErr) console.warn('[media-feed] venue read warning:', venueErr.message || venueErr);
      if (mediaErr) console.warn('[media-feed] media rows warning:', mediaErr.message || mediaErr);
      if (entryErr) console.warn('[media-feed] entries warning:', entryErr.message || entryErr);

      const embargoMinutes = Number(tournament?.settings?.stream_delay_minutes) > 0
        ? Math.max(DEFAULT_RFID_EMBARGO_MINUTES, Number(tournament.settings.stream_delay_minutes))
        : DEFAULT_RFID_EMBARGO_MINUTES;

      const { updates, embargoed_rfid_count: embargoedRfidCount } = filterAndSanitizePublicMediaUpdates(
        mediaRows || [],
        { nowMs: Date.now(), embargoMinutes },
      );

      const entries = Array.isArray(entryRows) ? entryRows : [];
      const chipLeaders = rankPublicChipLeaders(entries, { limit: 25 });

      const podiumEntries = entries
        .filter((e) => e && Number(e.finish_position) >= 1 && Number(e.finish_position) <= 9)
        .sort((a, b) => Number(a.finish_position) - Number(b.finish_position));

      const winnerEntry = podiumEntries.find((e) => Number(e.finish_position) === 1) || podiumEntries[0] || chipLeaders[0] || null;
      const shareCard = winnerEntry
        ? buildTournamentWinnerShareCard({
            tournament,
            venue: venueRow || {},
            entry: winnerEntry,
            finishPosition: Number(winnerEntry.finish_position) || 1,
            payoutAmount: Number(winnerEntry.payout_amount) || 0,
            totalEntries: Number(tournament.current_entries) || entries.length || 1,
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
          updates,
          chip_leaders: chipLeaders,
          winner_share_card: shareCard,
        },
      });
    }

    // POST: Staff-guarded TD / Media Reporter blog creation
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Publish Tournament Media Update')) return;

    const { data: tournament, error: tourneyErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, current_entries')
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

    let shareCardMeta = {};
    if (sanitized.record.update_type === 'winner' || sanitized.record.update_type === 'final_table') {
      const card = buildTournamentWinnerShareCard({
        tournament,
        venue: { name: staff.venue_name || 'Club Commander' },
        entry: { player_name: body.winner_name || sanitized.record.chip_counts[0]?.player_name || sanitized.record.headline },
        finishPosition: sanitized.record.update_type === 'winner' ? 1 : Number(body.finish_position) || 9,
        payoutAmount: Number(body.payout_amount) || 0,
        totalEntries: Number(tournament.current_entries) || 1,
      });
      shareCardMeta = {
        badge_title: card.badge_title,
        player_name: card.player_name,
        place_ordinal: card.place_ordinal,
        payout_formatted: card.payout_formatted,
        verification_code: card.verification_code,
        share_caption: card.share_caption,
      };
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
