import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('squads/[id]/members/[memberId]');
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


    const _u = await guardUser(req, res); if (!_u) return;
    const { id, memberId } = req.query;

    if (req.method === 'DELETE') {
      const { data: squad, error: squadErr } = await getSupabase()
        .from('commander_waitlist_groups')
        .select('id, leader_id')
        .eq('id', id)
        .maybeSingle();

      if (squadErr) {
        console.error('[squads/members/[memberId]] squad lookup error:', squadErr.message || squadErr);
        return res.status(500).json({ success: false, error: 'Failed To Verify Squad Membership' });
      }
      if (!squad) {
        return res.status(404).json({ success: false, error: 'Squad Not Found' });
      }

      // Resolve target member row by membership UUID `id` OR `player_id` (including `"self"`)
      const targetKey = memberId === 'self' ? String(_u.id) : String(memberId || '').trim();
      const { data: groupMembers, error: gmErr } = await getSupabase()
        .from('commander_waitlist_group_members')
        .select('id, player_id, is_leader')
        .eq('group_id', id);

      if (gmErr) {
        return res.status(500).json({ success: false, error: 'Failed To Load Squad Members' });
      }

      const targetMember = (groupMembers || []).find(
        (m) => String(m.id) === targetKey || String(m.player_id) === targetKey
      );
      if (!targetMember) {
        return res.status(404).json({ success: false, error: 'Squad Member Not Found' });
      }

      const callerIsLeader = String(squad.leader_id) === String(_u.id);
      const callerIsSelf = String(targetMember.player_id) === String(_u.id);

      if (!callerIsLeader && !callerIsSelf) {
        return res.status(403).json({ success: false, error: 'Only Squad Leader Or Member Themselves Can Remove Membership' });
      }

      if (String(targetMember.player_id) === String(squad.leader_id)) {
        return res.status(400).json({
          success: false,
          error: 'Squad Leader Cannot Leave Without Disbanding The Squad',
        });
      }

      const { error } = await getSupabase()
        .from('commander_waitlist_group_members')
        .delete()
        .eq('group_id', id)
        .eq('id', targetMember.id);

      if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
      return res.json({ success: true, data: { removed_member_id: targetMember.id } });
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
