/**
 * Squads API - Create group waitlist
 * POST /api/commander/squads
 * GET /api/commander/squads
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('squads/index');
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


    // Auth guard: require user auth for writes
    if (req.method === 'POST') {
      // 2026-07-25 audit fix: pass the verified user through so the leader is
      // derived from the session, not the request body.
      const user = await guardUser(req, res);
      if (!user) return;
      return handleCreate(req, res, user);
    } else if (req.method === 'GET') {
      return handleList(req, res);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleCreate(req, res, user) {
  // 2026-07-25 audit fix: leader is the verified session user - body leader_id
  // is ignored (it was forgeable). Also accept optional name and member_ids
  // from the create-squad wizard.
  const { venue_id, game_type, stakes, name, member_ids, join_immediately } = req.body || {};
  const leader_id = user.id;

  if (!venue_id || !game_type) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'venue_id and game_type required' }
    });
  }

  try {
    // Create squad (waitlist group) in 'forming' lifecycle state by default so
    // invited squadmates can accept before POST /squads/[id]/submit transitions
    // the group onto the live venue waitlist.
    const initialGroupStatus = join_immediately === true ? 'waiting' : 'forming';
    const { data: squad, error } = await getSupabase()
      .from('commander_waitlist_groups')
      .insert({
        venue_id,
        game_type,
        stakes,
        leader_id,
        name: name || null,
        group_status: initialGroupStatus,
        // 2026-07-25 audit fix: generate the invite code at creation - the
        // join-by-code flow depends on it and nothing else populates it.
        invite_code: require('crypto').randomBytes(4).toString('hex').toUpperCase().slice(0, 6)
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    // Add leader as first member
    noteWrite(await getSupabase()
      .from('commander_waitlist_group_members')
      .insert({
        group_id: squad.id,
        player_id: leader_id,
        is_leader: true,
        member_status: 'active'
      }), 'squads/index:commander_waitlist_group_members.insert');

    // 2026-07-25 audit fix: insert invited members from the wizard (best-effort).
    if (Array.isArray(member_ids) && member_ids.length > 0) {
      const inviteRows = [...new Set(member_ids.map(String))]
        .filter(pid => pid && pid !== String(leader_id))
        .map(pid => ({
          group_id: squad.id,
          player_id: pid,
          is_leader: false,
          member_status: 'invited'
        }));
      if (inviteRows.length > 0) {
        const { error: inviteError } = await getSupabase()
          .from('commander_waitlist_group_members')
          .insert(inviteRows);
        if (inviteError) {
          console.warn('Create squad: failed to insert invited members:', inviteError);
        }
      }
    }

    return res.status(201).json({
      success: true,
      data: { squad }
    });
  } catch (error) {
    console.warn('Create squad error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Create Squad' }
    });
  }
}

/**
 * 2026-12-10 route audit: this list answered anyone, with every column of
 * every squad. That included `invite_code`, the one thing a private squad
 * asks for before it lets somebody join, plus each member's account id. No
 * page calls the list (the hub reads /squads/my), so it is now:
 *   - a signed staff session: the squads of that room, no invite codes;
 *   - a signed-in player: the squads they lead or belong to, and the invite
 *     code only on the ones they lead;
 *   - anyone else: 401.
 */
async function handleList(req, res) {
  const { venue_id, player_id, status } = req.query;

  try {
    let staff = null;
    let user = null;
    if (req.headers['x-staff-session']) {
      const verified = await verifyStaffSession(req);
      if (verified.error) {
        return res.status(verified.error.status || 401).json({ success: false, error: verified.error });
      }
      staff = verified.staff;
      if (venue_id && String(venue_id) !== String(staff.venue_id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_VENUE', message: 'Squads Belong To A Different Venue' }
        });
      }
    } else {
      user = await guardUser(req, res);
      if (!user) return;
    }

    let query = getSupabase()
      .from('commander_waitlist_groups')
      .select('*')
      .order('created_at', { ascending: false })
          .limit(100);

    if (staff) {
      query = query.eq('venue_id', staff.venue_id);
    } else {
      const { data: mine, error: mineErr } = await getSupabase()
        .from('commander_waitlist_group_members')
        .select('group_id')
        .eq('player_id', user.id)
        .limit(500);
      if (mineErr) throw mineErr;
      const { data: led, error: ledErr } = await getSupabase()
        .from('commander_waitlist_groups')
        .select('id')
        .eq('leader_id', user.id)
        .limit(500);
      if (ledErr) throw ledErr;
      const ownIds = [...new Set([...(mine || []).map(m => m.group_id), ...(led || []).map(g => g.id)].filter(Boolean))];
      if (ownIds.length === 0) {
        return res.status(200).json({ success: true, data: { squads: [] } });
      }
      query = query.in('id', ownIds);
      if (venue_id) query = query.eq('venue_id', venue_id);
    }
    // 2026-07-25 audit fix: real column is group_status.
    if (status) query = query.eq('group_status', status);

    const { data: squads, error } = await query;

    if (error) throw error;

    // 2026-07-29 wiring fix: commander_waitlist_group_members has no FK to
    // commander_waitlist_groups, so members cannot be PostgREST-embedded off the
    // group (errors PGRST200). Fetch them separately and attach. The nested
    // profiles embed off members IS valid (player_id -> profiles FK exists).
    const squadIds = (squads || []).map(s => s.id);
    const membersByGroup = {};
    if (squadIds.length > 0) {
      const { data: members, error: membersErr } = await getSupabase()
        .from('commander_waitlist_group_members')
        .select('id, group_id, player_id, joined_at, profiles:player_id (id, display_name, avatar_url)')
        .in('group_id', squadIds);
      if (membersErr) {
        console.error('[squads] members lookup error:', membersErr.message || membersErr);
        throw membersErr;
      }
      (members || []).forEach(m => {
        (membersByGroup[m.group_id] = membersByGroup[m.group_id] || []).push(m);
      });
    }
    const enriched = (squads || []).map(s => {
      const { invite_code, ...rest } = s;
      const mayShare = Boolean(user) && String(s.leader_id) === String(user.id);
      return {
        ...rest,
        ...(mayShare ? { invite_code } : {}),
        commander_waitlist_group_members: membersByGroup[s.id] || []
      };
    });

    // Filter by player if specified
    let filtered = enriched;
    if (player_id) {
      filtered = enriched.filter(s =>
        s.commander_waitlist_group_members?.some(m => m.player_id === player_id)
      );
    }

    return res.status(200).json({
      success: true,
      data: { squads: filtered }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('List squads error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Squads' }
    });
  }
}
