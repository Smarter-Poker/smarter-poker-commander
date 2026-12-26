/**
 * Squad Detail API
 * GET /api/commander/squads/:id
 * DELETE /api/commander/squads/:id
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser, getUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('squads/[id]/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }


    const { id } = req.query;

    if (req.method === 'GET') {
      return handleGet(req, res, id);
    } else if (req.method === 'DELETE') {
      // 2026-07-25 audit fix: pass the verified user - the delete authorization
      // must compare the session identity, not a forgeable body player_id.
      const user = await guardUser(req, res);
      if (!user) return;
      return handleDelete(req, res, id, user);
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

async function handleGet(req, res, id) {
  try {
    // 2026-07-29 wiring fix: commander_waitlist_group_members has no FK to
    // commander_waitlist_groups and the group has no FK to poker_venues, so
    // neither can be PostgREST-embedded off the group (errors PGRST200). Fetch
    // the group, then members and venue separately, and attach.
    const { data: squad, error } = await getSupabase()
      .from('commander_waitlist_groups')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error || !squad) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Squad Not Found' }
      });
    }

    // Members (the nested profiles embed off members is valid: player_id -> profiles FK)
    const { data: members, error: membersErr } = await getSupabase()
      .from('commander_waitlist_group_members')
      .select('id, player_id, joined_at, profiles (id, display_name, avatar_url)')
      .eq('group_id', id);
    if (membersErr) {
      console.error('[squads/[id]] members lookup error:', membersErr.message || membersErr);
      throw membersErr;
    }
    squad.commander_waitlist_group_members = members || [];

    // Venue
    if (squad.venue_id) {
      const { data: venue, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('id, name, city, state')
        .eq('id', squad.venue_id)
        .maybeSingle();
      if (venueErr) {
        console.error('[squads/[id]] venue lookup error:', venueErr.message || venueErr);
      }
      squad.poker_venues = venue || null;
    } else {
      squad.poker_venues = null;
    }

    // 2026-12-10 route audit (CMD-B). This answered anyone holding the squad
    // id with every column, `invite_code` included: the one thing a private
    // squad asks for before letting somebody join. The invite code now goes
    // only to a signed-in leader or member of this squad. Everyone else, a
    // caller with no token included, gets the rest of the page (name, game,
    // room, status, position, the roster).
    // The roster's `player_id` and the squad's `leader_id` are still sent to
    // every caller: the World Hub squad page reads this route with no token
    // and decides from those two fields whether to show Submit, Remove and
    // Leave. They can be withheld from anonymous callers once that page sends
    // its token here.
    const viewer = await getUser(req, res);
    const viewerId = viewer?.id ? String(viewer.id) : null;
    const inSquad = Boolean(viewerId) && (
      String(squad.leader_id) === viewerId
      || (squad.created_by && String(squad.created_by) === viewerId)
      || (members || []).some(
        (m) =>
          String(m.player_id) === viewerId &&
          !['removed', 'declined', 'left'].includes(String(m.member_status || '').toLowerCase())
      )
    );

    // M-24 / H-36: Private squads require verified creator or member auth on GET
    if (squad.is_private === true) {
      if (!viewerId) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Authentication Required To View Private Squad' }
        });
      }
      if (!inSquad) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only Squad Members May View A Private Squad' }
        });
      }
    }

    if (!inSquad) delete squad.invite_code;

    const responseBody = {
      success: true,
      data: { squad }
    };
    return res.status(200).json(responseBody);
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('Get squad error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Squad' }
    });
  }
}

async function handleDelete(req, res, id, user) {
  try {
    // Check if player is the leader
    const { data: squad, error: squadErr } = await getSupabase()
      .from('commander_waitlist_groups')
      .select('leader_id')
      .eq('id', id)
      .maybeSingle();

    if (squadErr) {
      console.error('[squads/[id]] delete lookup error:', squadErr.message || squadErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Load Squad' }
      });
    }

    if (!squad) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Squad Not Found' }
      });
    }

    // 2026-07-25 audit fix: compare against the verified user id, never req.body.
    if (String(squad.leader_id) !== String(user.id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only Leader Can Disband Squad' }
      });
    }

    // Delete members first
    noteWrite(await getSupabase()
      .from('commander_waitlist_group_members')
      .delete()
      .eq('group_id', id), 'squads/[id]/index:commander_waitlist_group_members.delete');

    // Delete squad
    noteWrite(await getSupabase()
      .from('commander_waitlist_groups')
      .delete()
      .eq('id', id), 'squads/[id]/index:commander_waitlist_groups.delete');

    return res.status(200).json({
      success: true,
      data: { message: 'Squad Disbanded' }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Delete squad error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Delete Squad' }
    });
  }
}
