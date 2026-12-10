/**
 * Submit Squad to Waitlist API
 * POST /api/commander/squads/:id/submit
 * Submits the entire squad to the venue waitlist
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../../src/lib/commander/selfExclusionGuard';
import { waitlistCapacity, WAITLIST_FULL_MESSAGE } from '../../../../src/lib/commander/venueSettings';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('squads/[id]/submit');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
  if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }


    if (req.method !== 'GET') { const _u = await guardUser(req, res); if (!_u) return; }

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' }
      });
    }

    const { id } = req.query;

    try {
      // Get authenticated user via Bearer token
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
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

      // Get squad with members
      // 2026-07-29 wiring fix: commander_waitlist_group_members has no FK to
      // commander_waitlist_groups, so members cannot be embedded off the group
      // (errors PGRST200). Fetch the group, then members (the nested profiles
      // embed off members is valid: player_id -> profiles FK), separately.
      const { data: squad, error: squadError } = await getSupabase()
        .from('commander_waitlist_groups')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (squadError || !squad) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Squad Not Found' }
        });
      }

      const { data: squadMembers, error: membersErr } = await getSupabase()
        .from('commander_waitlist_group_members')
        .select('id, player_id, member_status, joined_at, profiles (id, display_name, phone)')
        .eq('group_id', id);
      if (membersErr) {
        console.error('[squads/[id]/submit] members lookup error:', membersErr.message || membersErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Load Squad Members' }
        });
      }
      squad.commander_waitlist_group_members = squadMembers || [];

      // Verify user is the leader
      if (squad.leader_id !== user.id) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only Squad Leader Can Submit To Waitlist' }
        });
      }

      // Verify squad is in forming status (not yet submitted)
      // 2026-07-25 audit fix: real column is group_status - squad.status was
      // always undefined, so every submit 400'd as ALREADY_SUBMITTED.
      if (squad.group_status !== 'forming') {
        return res.status(400).json({
          success: false,
          error: { code: 'ALREADY_SUBMITTED', message: 'Squad Already Submitted To Waitlist' }
        });
      }

      // 2026-07-25 audit fix: members DO have member_status - only submit
      // accepted members, not pending invitations.
      const members = (squad.commander_waitlist_group_members || [])
        .filter(m => !m.member_status || m.member_status === 'active');

      if (members.length < 2) {
        return res.status(400).json({
          success: false,
          error: { code: 'NOT_ENOUGH_MEMBERS', message: 'Need At Least 2 Members' }
        });
      }

      // 2026-12-10 route audit (CMD-B). A squad put every member straight onto
      // the room's waitlist, skipping the two checks a player meets when they
      // join by themselves (waitlist/public-join): a self-excluded or banned
      // player went on the list as a squad member, and the room's Max
      // Waitlist Size did not apply. Both are the same functions public-join
      // calls. The refusal does not say which member is excluded.
      for (const member of members) {
        const excl = await checkPlayerSelfExclusion(getSupabase(), {
          venueId: squad.venue_id,
          playerId: member.player_id,
          playerPhone: member.profiles?.phone || null,
        });
        if (excl && excl.excluded) {
          return res.status(403).json({
            success: false,
            error: { code: 'SQUAD_MEMBER_EXCLUDED', message: 'A Squad Member Cannot Join This Waitlist Right Now' }
          });
        }
        // An exclusion record that cannot be read is a refusal, never a pass.
        if (!excl || excl.unavailable) {
          return res.status(503).json({
            success: false,
            error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE }
          });
        }
      }

      const cap = await waitlistCapacity(getSupabase(), squad.venue_id);
      if (cap.full || (cap.max && cap.count !== null && cap.count + members.length > cap.max)) {
        return res.status(409).json({
          success: false,
          error: { code: 'WAITLIST_FULL', message: WAITLIST_FULL_MESSAGE }
        });
      }

      // Get current waitlist position
      const { count: currentPosition, error: posErr } = await getSupabase()
        .from('commander_waitlist')
        .select('id', { count: 'exact', head: true })
        .eq('venue_id', squad.venue_id)
        .eq('game_type', squad.game_type)
        .eq('stakes', squad.stakes)
        .eq('status', 'waiting')
        .limit(100);
      if (posErr) {
        console.error('[squads/[id]/submit] waitlist position error:', posErr.message || posErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Determine Waitlist Position' }
        });
      }

      const position = (currentPosition || 0) + 1;

      // Build squad notes with preferences
      const squadNotes = [
        `Squad group: ${squad.id}`,
        squad.prefer_same_table ? 'Prefer same table' : null,
        squad.accept_split ? 'Accept split' : null
      ].filter(Boolean).join('. ');

      // Create waitlist entries for each member
      const waitlistEntries = members.map((member, index) => ({
        venue_id: squad.venue_id,
        player_id: member.player_id,
        player_name: member.profiles?.display_name || `Player ${index + 1}`,
        player_phone: member.profiles?.phone || null,
        game_type: squad.game_type,
        stakes: squad.stakes,
        position: position,
        status: 'waiting',
        signup_method: 'app',
        notes: squadNotes
      }));

      const { data: entries, error: entriesError } = await getSupabase()
        .from('commander_waitlist')
        .insert(waitlistEntries)
        .select();

      if (entriesError) throw entriesError;

      // Update squad status to waiting (submitted to waitlist)
      // 2026-07-25 audit fix: real column is group_status; also record
      // submitted_at and position (columns exist on the table).
      const { error: updateError } = await getSupabase()
        .from('commander_waitlist_groups')
        .update({
          group_status: 'waiting',
          submitted_at: new Date().toISOString(),
          position: position
        })
        .eq('id', id);

      if (updateError) throw updateError;

      return res.status(200).json({
        success: true,
        data: {
          message: 'Squad Joined Waitlist',
          position: position,
          entries_created: entries?.length || 0
        }
      });
    } catch (error) {
      console.warn('Submit squad error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Submit Squad To Waitlist' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
