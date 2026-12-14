/**
 * Dealer Table Sessions API
 * GET /api/commander/dealer/sessions?table=X
 *
 * Returns active sessions for a table with calculated time_remaining.
 * time_remaining = (time_allocated + time_added) * 60 - elapsed_seconds
 *
 * Auth: signed staff session (`x-staff-session`) OR table-locked paired
 * table tablet credential (`x-device-credential`).
 */
import { tableProfileAvatars } from '../../../../src/lib/commander/tableProfileAvatars';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { fetchSeatOnlyPlayers } from '../../../../src/lib/commander/tableSeatMirror';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  isTournamentTableRow,
} from '../../../../src/lib/commander/tableTabletAuth';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/sessions/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF session OR table-locked paired device credential
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase);
    if (!caller.ok) return;

    const { table, venue_id } = req.query;
    const resolvedVenueId = venue_id || caller.venueId;

    if (!table || !resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Table And Venue ID Parameters Are Required' });
    }

    if (denyCrossVenue(res, { venue_id: caller.venueId }, { venue_id: resolvedVenueId }, 'Table Sessions')) return;

    const tableNum = parseInt(table, 10);
    if (!Number.isInteger(tableNum) || tableNum < 1) {
      return res.status(400).json({ success: false, error: 'Table Must Be A Positive Integer' });
    }
    if (denyWrongDeviceTable(res, caller, tableNum)) return;

    try {
      const [{ data: sessions, error }, { data: tableRow, error: tableRowErr }] = await Promise.all([
        supabase
          .from('commander_table_sessions')
          .select('*')
          .eq('venue_id', resolvedVenueId)
          .eq('table_number', tableNum)
          .in('status', ['active', 'paused', 'meal_break'])
          .order('seat_number', { ascending: true }),
        supabase
          .from('commander_tables')
          .select('table_number, mode, table_purpose, tournament_id')
          .eq('venue_id', resolvedVenueId)
          .eq('table_number', tableNum)
          .maybeSingle(),
      ]);

      if (error) throw error;
      if (tableRowErr) throw tableRowErr;

      // Tournament seats come from tournament entries, never from old cash sessions.
      if (isTournamentTableRow(tableRow)) return res.status(200).json({ success: true, data: [] });
      const now = new Date();

      // Players seated from the waitlist or floor map hold a seat with no
      // time-billing session; list them too or the dealer sees an empty table.
      const held = await fetchSeatOnlyPlayers(supabase, {
        venueId: resolvedVenueId,
        tableNumber: tableNum,
        sessionPlayers: sessions,
      });
      if (held.error) throw held.error;
      const untimed = held.players;

      // Batch-fetch member data for both kinds of seats
      const memberIds = [...new Set([...(sessions || []), ...untimed].map(s => s.member_id).filter(Boolean))];
      let memberMap = {};
      if (memberIds.length > 0) {
        const { data: members, error: membersErr } = await supabase
          .from('commander_members')
          .select('id, user_id, time_balance_minutes, membership_tier, membership_status, membership_expires')
          .eq('venue_id', resolvedVenueId)
          .in('id', memberIds);
        if (membersErr) throw membersErr;
        if (members) {
          memberMap = Object.fromEntries(members.map(m => [m.id, m]));
        }
      }

      const avatars = await tableProfileAvatars(supabase, Object.values(memberMap).map(m => m.user_id));

      const withTimeRemaining = (sessions || []).map(s => {
        const totalAllocatedSeconds = ((s.time_allocated_minutes || 0) + (s.time_added_minutes || 0)) * 60;
        const pausedSeconds = (s.total_paused_minutes || 0) * 60
          + (s.paused_at ? Math.max(0, Math.floor((now - new Date(s.paused_at)) / 1000)) : 0);
        const elapsedSeconds = Math.max(0, Math.floor((now - new Date(s.started_at)) / 1000) - pausedSeconds);
        const timeRemaining = Math.max(0, totalAllocatedSeconds - elapsedSeconds);
        const member = memberMap[s.member_id] || null;

        return {
          session_id: s.id,
          member_id: s.member_id,
          player_name: s.player_name,
          avatar_url: avatars.get(member?.user_id),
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
          is_tournament: false,
          time_remaining: timeRemaining,
          is_low: (timeRemaining <= 900 && timeRemaining > 0),
          is_critical: (timeRemaining <= 300 && timeRemaining > 0),
          is_expired: (timeRemaining <= 0)
        };
      });

      const untimedPlayers = untimed.map((seat) => ({
        ...seat,
        avatar_url: avatars.get(memberMap[seat.member_id]?.user_id),
      }));
      const allPlayers = [...withTimeRemaining, ...untimedPlayers].sort((a, b) => (a.seat_number || 0) - (b.seat_number || 0));
      const responsePlayers = caller.access === 'device'
        ? allPlayers.map((p) => {
            const {
              member_id: _mid,
              member_number: _mnum,
              time_balance_minutes: _tbal,
              ...devicePlayer
            } = p || {};
            return devicePlayer;
          })
        : allPlayers;

      return res.status(200).json({ success: true, data: responsePlayers });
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
