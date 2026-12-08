/**
 * Dealer Table Sessions API
 * GET /api/commander/dealer/sessions?table=X
 * 
 * Returns active sessions for a table with calculated time_remaining.
 * time_remaining = (time_allocated + time_added) * 60 - elapsed_seconds
 * 
 * Both dealer tablet and player display poll this endpoint.
 * No auth guard - tablet is unauthenticated (same as other tablet endpoints).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { fetchSeatOnlyPlayers } from '../../../../src/lib/commander/tableSeatMirror';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/sessions/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const { table, venue_id } = req.query;
    const resolvedVenueId = venue_id || (staff && staff !== true ? staff.venue_id : null);

    if (!table || !resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Table And Venue ID Parameters Are Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Table Sessions')) return;

    const tableNum = parseInt(table, 10);
    if (!Number.isInteger(tableNum) || tableNum < 1) {
      return res.status(400).json({ success: false, error: 'Table Must Be A Positive Integer' });
    }

    try {
      const { data: sessions, error } = await getSupabase()
        .from('commander_table_sessions')
        .select('*')
        .eq('venue_id', resolvedVenueId)
        .eq('table_number', tableNum)
        .in('status', ['active', 'paused', 'meal_break'])
        .order('seat_number', { ascending: true });

      if (error) throw error;

      const now = new Date();

      // Batch-fetch member balances for sessions with member IDs
      const memberIds = [...new Set((sessions || []).filter(s => s.member_id).map(s => s.member_id))];
      let memberMap = {};
      if (memberIds.length > 0) {
        const { data: members, error: membersErr } = await getSupabase()
          .from('commander_members')
          .select('id, time_balance_minutes, membership_tier, membership_status, membership_expires')
          .eq('venue_id', resolvedVenueId)
          .in('id', memberIds);
        if (membersErr) throw membersErr;
        if (members) {
          memberMap = Object.fromEntries(members.map(m => [m.id, m]));
        }
      }

      // Batch-fetch table modes to identify tournament tables (no timer for tournaments)
      const tableNums = [...new Set((sessions || []).map(s => s.table_number))];
      let tournamentTableNums = new Set();
      if (tableNums.length > 0) {
        const { data: tables, error: tablesErr } = await getSupabase()
          .from('commander_tables')
          .select('table_number, mode, table_purpose')
          .in('table_number', tableNums)
          .eq('venue_id', resolvedVenueId);
        if (tablesErr) throw tablesErr;
        (tables || []).forEach(t => {
          if (t.mode === 'tournament' || t.table_purpose === 'tournament') {
            tournamentTableNums.add(t.table_number);
          }
        });
      }

      const withTimeRemaining = (sessions || []).map(s => {
        const isTournament = tournamentTableNums.has(s.table_number);
        const totalAllocatedSeconds = ((s.time_allocated_minutes || 0) + (s.time_added_minutes || 0)) * 60;
        const pausedSeconds = (s.total_paused_minutes || 0) * 60
          + (s.paused_at ? Math.max(0, Math.floor((now - new Date(s.paused_at)) / 1000)) : 0);
        const elapsedSeconds = Math.max(0, Math.floor((now - new Date(s.started_at)) / 1000) - pausedSeconds);
        const timeRemaining = isTournament ? null : Math.max(0, totalAllocatedSeconds - elapsedSeconds);
        const member = memberMap[s.member_id] || null;

        return {
          session_id: s.id,
          member_id: s.member_id,
          player_name: s.player_name,
          table_number: s.table_number,
          seat_number: s.seat_number,
          status: s.status || 'active',
          session_status: s.status || 'active', // 'active' | 'paused' | 'meal_break'
          paused_at: s.paused_at || null,
          total_paused_minutes: s.total_paused_minutes || 0,
          membership_tier: member?.membership_tier || s.membership_tier,
          membership_status: member?.membership_status || null,
          membership_expires: member?.membership_expires || null,
          member_number: s.member_number,
          time_allocated_minutes: s.time_allocated_minutes,
          time_added_minutes: s.time_added_minutes,
          time_balance_minutes: member?.time_balance_minutes || 0,
          missed_blinds: s.missed_blinds || 0,
          started_at: s.started_at,
          is_tournament: isTournament,
          time_remaining: timeRemaining, // null for tournaments (no clock)
          is_low: isTournament ? false : (timeRemaining <= 900 && timeRemaining > 0),
          is_critical: isTournament ? false : (timeRemaining <= 300 && timeRemaining > 0),
          is_expired: isTournament ? false : (timeRemaining <= 0)
        };
      });

      // Players seated from the waitlist or floor map hold a seat with no
      // time-billing session; list them too or the dealer sees an empty table.
      let untimed = [];
      const { data: tableRow, error: tableRowErr } = await getSupabase()
        .from('commander_tables')
        .select('mode, tournament_id')
        .eq('venue_id', resolvedVenueId)
        .eq('table_number', tableNum)
        .maybeSingle();
      if (tableRowErr) throw tableRowErr;
      if (!(tableRow?.mode === 'tournament' && tableRow?.tournament_id)) {
        const held = await fetchSeatOnlyPlayers(getSupabase(), {
          venueId: resolvedVenueId,
          tableNumber: tableNum,
          sessionPlayers: withTimeRemaining,
        });
        if (held.error) throw held.error;
        untimed = held.players;
      }
      const allPlayers = [...withTimeRemaining, ...untimed].sort((a, b) => (a.seat_number || 0) - (b.seat_number || 0));

      return res.status(200).json({ success: true, data: allPlayers });
    } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
      console.error('[dealer/sessions] Dealer sessions error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
