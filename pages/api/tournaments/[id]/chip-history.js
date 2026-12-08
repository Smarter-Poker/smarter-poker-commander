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
import { publicAlias } from '../../../../src/lib/commander/publicAlias';
import { buildChipPlayback } from '../../../../src/lib/commander/chipPlayback';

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
      .select('id, venue_id, starting_chips')
      .eq('id', tournamentId)
      .maybeSingle();
    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    const staffResult = await verifyStaffSession(req);
    const isStaff = !staffResult.error && Boolean(staffResult.staff);
    if (isStaff && denyCrossVenue(res, staffResult.staff, tournament)) return;

    const [histRes, entRes] = await Promise.all([
      getSupabase()
        .from('commander_tournament_chip_history')
        .select('entry_id, chips, level_index, recorded_at')
        .eq('tournament_id', tournamentId)
        .order('recorded_at', { ascending: true })
        .limit(20000),
      getSupabase()
        .from('commander_tournament_entries')
        .select('id, player_name, status, current_chips, profiles (display_name)')
        .eq('tournament_id', tournamentId)
        .limit(5000),
    ]);
    if (histRes.error) throw histRes.error;
    if (entRes.error) throw entRes.error;

    const names = new Map((entRes.data || []).map((e) => [
      e.id,
      isStaff ? (e.player_name || 'Player') : ((e.profiles && e.profiles.display_name) || publicAlias(e.player_name)),
    ]));
    const top = isStaff && (req.query.all === '1' || req.query.all === 'true')
      ? Infinity
      : Math.min(50, Math.max(1, Number(req.query.top) || 10));

    const playback = buildChipPlayback(histRes.data || [], entRes.data || [], names, { top });
    return res.status(200).json({ success: true, data: playback });
  } catch (err) {
    console.warn('[chip-history] failed:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
