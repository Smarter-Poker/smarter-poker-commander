// @ts-check
/**
 * Chip-count Playback - GET /api/commander/tournaments/[id]/chip-history
 *
 * Every stack change for an event, as recorded by the database trigger in
 * 20261208183000_commander_tournament_chip_history.sql. Public, like the chip
 * counts on the event page, and with the same redaction: the public sees the
 * first name and last initial (publicAlias), staff of the event's own venue
 * see full names, staff of another venue are refused.
 *
 * Query: ?top=N (default 10, at most 50) keeps the N biggest current stacks
 * so a 300-runner field stays readable; ?all=1 (staff only) returns everyone.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { verifyStaffSession } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { isPublicTournamentRow } from '../../../../src/lib/commander/publicVisibility';
import { publicAlias } from '../../../../src/lib/commander/publicAlias';
import { buildChipPlayback } from '../../../../src/lib/commander/chipPlayback';
import { readAllPages, sortRows } from '../../../../src/lib/commander/pagedRead';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/chip-history');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  }
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    const tournamentId = String(req.query.id || '');
    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, starting_chips, broadcast_to_smarter, settings, poker_venues (id, is_active, is_suppressed, canonical_venue_id)')
      .eq('id', tournamentId)
      .maybeSingle();
    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    const staffResult = await verifyStaffSession(req);
    const isStaff = !staffResult.error && Boolean(staffResult.staff);
    if (isStaff) {
      if (denyCrossVenue(res, staffResult.staff, tournament)) return;
    } else if (!isPublicTournamentRow(tournament)) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    const [histRead, entRead] = await Promise.all([
      readAllPages(
        () => getSupabase()
          .from('commander_tournament_chip_history')
          .select('id, entry_id, chips, level_index, recorded_at')
          .eq('tournament_id', tournamentId),
        { maxRows: 100000 }
      ),
      readAllPages(
        () => getSupabase()
          .from('commander_tournament_entries')
          .select('id, player_name, status, current_chips, profiles (display_name)').neq('commander_unlisted', true)
          .eq('tournament_id', tournamentId),
        { maxRows: 50000 }
      ),
    ]);
    const histRows = sortRows(histRead.rows, [['recorded_at', 'asc'], ['id', 'asc']]);
    const entRows = entRead.rows;

    const names = new Map(entRows.map((e) => [
      e.id,
      isStaff ? (e.player_name || 'Player') : ((e.profiles && e.profiles.display_name) || publicAlias(e.player_name)),
    ]));
    const top = isStaff && (req.query.all === '1' || req.query.all === 'true')
      ? Infinity
      : Math.min(50, Math.max(1, Number(req.query.top) || 10));

    const playback = buildChipPlayback(histRows, entRows, names, { top });
    return res.status(200).json({ success: true, data: playback });
  } catch (/** @type {any} */ err) {
    console.warn('[chip-history] failed:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
