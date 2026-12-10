import { venueTimeZone } from '../../../src/lib/commander/businessDate';
import { signWaitlistSelfToken } from '../../../src/lib/commander/auth';
import { deadlineElapsed } from '../../../src/lib/commander/waitlistDeadline';
/**
 * Commander My Waitlists API - GET /api/commander/waitlist/my
 * Get current user's waitlist entries
 * Reference: API_REFERENCE.md - Waitlist section
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('waitlist/my');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    try {
      // Get authenticated user via JWT (consistent with all other routes)
      const token = req.headers.authorization?.replace('Bearer ', '');
      if (!token) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
        });
      }
      const { data: authData, error: authErr } = await getSupabase().auth.getUser(token);
      const user = authData?.user;
      if (authErr || !user) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Invalid Token' }
        });
      }

      if (!user) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
        });
      }

      // Get user's waitlist entries
      const { data: entries, error } = await getSupabase()
        .from('commander_waitlist')
        .select(`
          *,
          poker_venues (
            id,
            name,
            city,
            state,
            timezone,
            phone
          ),
          commander_games (
            id,
            status,
            current_players,
            max_players
          )
        `)
        .eq('player_id', user.id)
        .in('status', ['waiting', 'called'])
        .order('created_at', { ascending: false });

      if (error) {
        console.warn('Commander my waitlists query error:', error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Waitlists' }
        });
      }

      // Compute the LIVE 1-based position for each entry using normalized game_type & stakes
      const livePositions = {};
      const activeEntries = (entries || []).filter(entry => !deadlineElapsed(entry));
      await Promise.all(activeEntries.filter(entry => entry.status === 'waiting').map(async (entry) => {
        try {
          const { data: aheadRows, error: posErr } = await getSupabase()
            .from('commander_waitlist')
            .select('id, stakes, status, position, created_at, hold_expires_at')
            .eq('venue_id', entry.venue_id)
            .ilike('game_type', entry.game_type || '')
            .eq('status', 'waiting')
            .order('position', { ascending: true }).order('created_at', { ascending: true });
          if (posErr) {
            console.warn('[App] Waitlist live position warning:', posErr?.message || posErr);
            return;
          }
          const targetStakes = normalizeStakes(entry.stakes);
          const queue = (aheadRows || []).filter(r => !deadlineElapsed(r) && normalizeStakes(r.stakes) === targetStakes);
          const index = queue.findIndex(r => r.id === entry.id);
          if (index >= 0) livePositions[entry.id] = index + 1;
        } catch (posErr) { console.warn('[App] Handled exception:', posErr?.message || posErr); }
      }));

      // Format response
      const formattedEntries = activeEntries.map(entry => ({
        waitlist_entry: {
          id: entry.id,
          status_token: signWaitlistSelfToken(entry.id),
          venue_time_zone: venueTimeZone(entry.poker_venues),
          game_type: entry.game_type,
          stakes: entry.stakes,
          status: entry.status,
          call_count: entry.call_count,
          last_called_at: entry.last_called_at,
          call_expires_at: entry.call_expires_at,
          hold_expires_at: entry.hold_expires_at,
          checked_in_at: entry.checked_in_at,
          venue_id: entry.venue_id,
          created_at: entry.created_at
        },
        venue: entry.poker_venues,
        game: entry.commander_games,
        position: livePositions[entry.id] ?? null,
        estimated_wait: entry.estimated_wait_minutes
      }));

      return res.status(200).json({
        success: true,
        data: { entries: formattedEntries }
      });
    } catch (error) {
      console.warn('Commander my waitlists API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
