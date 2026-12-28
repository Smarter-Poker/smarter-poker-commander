/**
 * My Squads API
 * GET /api/commander/squads/my - Get player's squads and invitations
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('squads/my');
        _supabase = createClient(url, key);
    }
    return _supabase;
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

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
      });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_TOKEN', message: 'Invalid Or Expired Token' }
      });
    }

    try {
      const { status } = req.query;

      // Get waitlist groups where user is a member
      // Note: no FK constraint exists from group_members->groups, so we use two queries
      const EXCLUDED_MEMBER_STATUSES = new Set(['removed', 'declined', 'left']);
      const { data: rawMemberships, error } = await getSupabase()
        .from('commander_waitlist_group_members')
        .select('id, player_id, group_id, is_leader, member_status, joined_at')
        .eq('player_id', user.id)
        .order('joined_at', { ascending: false })
        .limit(100);

      if (error) throw error;

      const memberships = (rawMemberships || []).filter(
        (m) => !EXCLUDED_MEMBER_STATUSES.has(String(m?.member_status || 'active').trim().toLowerCase())
      );

      // Fetch group details for each active/invited membership
      const groupIds = [...new Set(memberships.map(m => m.group_id).filter(Boolean))];

      let groupsMap = {};
      const memberCountsByGroup = {};
      if (groupIds.length > 0) {
        const [{ data: groups, error: groupsErr }, { data: allGroupMembers, error: gmErr }] = await Promise.all([
          getSupabase()
            .from('commander_waitlist_groups')
            .select('id, name, game_type, stakes, group_status, status:group_status, invite_code, created_at, venue_id, leader_id')
            .in('id', groupIds)
            .limit(100),
          getSupabase()
            .from('commander_waitlist_group_members')
            .select('group_id, member_status')
            .in('group_id', groupIds),
        ]);
        if (groupsErr) {
          console.error('[squads/my] groups lookup error:', groupsErr.message || groupsErr);
          throw groupsErr;
        }
        if (gmErr) {
          console.warn('[squads/my] group members count warning:', gmErr.message || gmErr);
        }
        for (const gm of allGroupMembers || []) {
          const gmStatus = String(gm?.member_status || 'active').trim().toLowerCase();
          if (gm?.group_id && !EXCLUDED_MEMBER_STATUSES.has(gmStatus) && gmStatus !== 'invited') {
            memberCountsByGroup[gm.group_id] = (memberCountsByGroup[gm.group_id] || 0) + 1;
          }
        }

        // 2026-07-29 wiring fix: commander_waitlist_groups has no FK to
        // poker_venues or profiles, so the venue and leader cannot be
        // PostgREST-embedded off the group (errors PGRST200). Fetch them via
        // separate keyed queries and attach as poker_venues/profiles.
        const venueIds = [...new Set((groups || []).map(g => g.venue_id).filter(Boolean))];
        const leaderIds = [...new Set((groups || []).map(g => g.leader_id).filter(Boolean))];
        const venuesMap = {};
        const leadersMap = {};
        if (venueIds.length > 0) {
          const { data: venues, error: venuesErr } = await getSupabase()
            .from('poker_venues')
            .select('id, name, city, state')
            .in('id', venueIds);
          if (venuesErr) {
            console.error('[squads/my] venues lookup error:', venuesErr.message || venuesErr);
          }
          (venues || []).forEach(v => { venuesMap[v.id] = v; });
        }
        if (leaderIds.length > 0) {
          const { data: leaders, error: leadersErr } = await getSupabase()
            .from('profiles')
            .select('id, display_name, avatar_url')
            .in('id', leaderIds);
          if (leadersErr) {
            console.error('[squads/my] leaders lookup error:', leadersErr.message || leadersErr);
          }
          (leaders || []).forEach(l => { leadersMap[l.id] = l; });
        }
        (groups || []).forEach(g => {
          g.poker_venues = venuesMap[g.venue_id] || null;
          g.profiles = leadersMap[g.leader_id] || null;
          groupsMap[g.id] = g;
        });
      }

      // Active lifecycle states include 'forming', 'waiting', and 'called'
      const ACTIVE_SQUAD_STATUSES = new Set(['forming', 'waiting', 'called']);
      const activeSquads = [];
      const completedSquads = [];
      const invitations = [];

      memberships.forEach(m => {
        const g = groupsMap[m.group_id];
        if (!g) return;
        if (status && String(g.status || '').toLowerCase() !== String(status).toLowerCase()) {
          return;
        }

        const isLeader = String(g.leader_id) === String(user.id) || Boolean(m.is_leader);
        const memberStatus = String(m.member_status || 'active').trim().toLowerCase();
        const isGroupActive = ACTIVE_SQUAD_STATUSES.has(String(g.status || '').toLowerCase());
        const squad = {
          id: g.id,
          name: g.name || null,
          game_type: g.game_type,
          stakes: g.stakes,
          status: g.status,
          group_status: g.group_status || g.status,
          squad_status: g.status,
          leader_id: g.leader_id,
          leader_name: g.profiles?.display_name || null,
          is_leader: isLeader,
          member_status: memberStatus,
          ...(isLeader && g.invite_code ? { invite_code: g.invite_code } : {}),
          member_count: memberCountsByGroup[g.id] || 1,
          venue_id: g.venue_id,
          venue: g.poker_venues,
          poker_venues: g.poker_venues,
          leader: g.profiles,
          joined_at: m.joined_at,
          created_at: g.created_at,
        };

        if (memberStatus === 'invited') {
          if (isGroupActive) {
            invitations.push({
              ...squad,
              member_status: 'invited',
            });
          }
          return;
        }

        if (isGroupActive) {
          activeSquads.push(squad);
        } else {
          completedSquads.push(squad);
        }
      });

      return res.status(200).json({
        success: true,
        data: {
          squads: activeSquads,
          completed: completedSquads,
          invitations,
          total: activeSquads.length + completedSquads.length
        }
      });
    } catch (error) {
      console.warn('Get my squads error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Get Squads' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
