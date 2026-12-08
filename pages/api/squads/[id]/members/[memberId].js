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
      // Only squad owner can remove members
      const { data: squad, error: squadErr } = await getSupabase()
        .from('commander_waitlist_groups')
        .select('leader_id')
        .eq('id', id)
        .maybeSingle();

      if (squadErr) {
        console.error('[squads/members/[memberId]] squad lookup error:', squadErr.message || squadErr);
        return res.status(500).json({ success: false, error: 'Failed To Verify Squad Leadership' });
      }

      if (!squad || squad.leader_id !== _u.id) {
        return res.status(403).json({ success: false, error: 'Only Squad Leader Can Remove Members' });
      }

      const { error } = await getSupabase()
        .from('commander_waitlist_group_members')
        .delete()
        .eq('group_id', id)
        .eq('id', memberId);

      if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
      return res.json({ success: true });
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
