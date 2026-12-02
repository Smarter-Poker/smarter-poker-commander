/**
 * Member Check-In API
 * POST /api/commander/members/checkin
 * Records a member check-in with timestamp.
 * Enforces staff auth, venue_id ownership, and refuses banned/suspended members.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    try {
      const { member_id } = req.body || {};
      if (!member_id) {
        return res.status(400).json({ success: false, error: 'Member ID Is Required' });
      }

      const nowIso = new Date().toISOString();
      const { data: currentMember, error: readError } = await getSupabase()
        .from('commander_members')
        .select('id, venue_id, total_visits, membership_status, first_name, last_name')
        .eq('id', member_id)
        .maybeSingle();

      if (readError) {
        console.error('[members/checkin] read commander_members failed', {
          member_id, code: readError.code, message: readError.message, details: readError.details,
        });
        throw readError;
      }

      if (!currentMember) {
        return res.status(404).json({ success: false, error: 'Member Not Found' });
      }

      // Venue ownership check
      if (_authResult.venue_id !== undefined && _authResult.venue_id !== null
          && String(currentMember.venue_id) !== String(_authResult.venue_id)) {
        return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
      }

      const status = (currentMember.membership_status || '').toLowerCase();
      if (status === 'banned') {
        return res.status(403).json({ success: false, code: 'MEMBER_BANNED', error: 'Member Is Banned From This Venue' });
      }
      if (status === 'suspended') {
        return res.status(403).json({ success: false, code: 'MEMBER_SUSPENDED', error: 'Member Account Is Suspended' });
      }

      const { data: member, error: memberError } = await getSupabase()
        .from('commander_members')
        .update({
          last_visit: nowIso,
          total_visits: (currentMember.total_visits || 0) + 1,
          updated_at: nowIso,
        })
        .eq('id', member_id)
        .select()
        .maybeSingle();

      if (memberError || !member) {
        if (memberError) {
          console.error('[members/checkin] update commander_members failed', {
            member_id, code: memberError.code, message: memberError.message, details: memberError.details,
          });
        }
        return res.status(404).json({ success: false, error: 'Member Not Found' });
      }

      // Log check-in event (non-fatal if table doesn't exist; never call .catch() directly on query builder)
      try {
        const { error: logErr } = await getSupabase()
          .from('commander_checkins')
          .insert({
            member_id,
            venue_id: member.venue_id,
            checked_in_at: nowIso,
          });
        if (logErr) console.warn('[members/checkin] check-in log warning:', logErr.message || logErr);
      } catch (e) {
        console.warn('[App] Handled promise rejection:', e?.message || e);
      }

      const memberName = [member.first_name, member.last_name].filter(Boolean).join(' ') || 'Member';

      return res.status(200).json({
        success: true,
        data: {
          member_id,
          checked_in_at: nowIso,
          member_name: memberName,
          total_visits: member.total_visits,
        },
      });
    } catch (err) {
      console.warn('Check-in error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
