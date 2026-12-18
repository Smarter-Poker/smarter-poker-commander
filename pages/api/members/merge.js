/**
 * Merge Two Member Records
 * POST /api/commander/members/merge
 * Body: { venue_id, keep, merge, reason }
 *
 * Managers only (owner, manager, admin), this venue only. Moves every
 * reference from member `merge` to member `keep` and removes `merge`, in ONE
 * database transaction: commander_merge_duplicate_members (supabase/migrations
 * 20261215001618 and 20261218043817). That function is the only place a merge
 * happens and it makes every refusal (other venue, erased record, different
 * linked accounts, both seated, both entered in one live event); this route
 * only checks the request and translates the answer. It cannot be undone,
 * which is why the screen asks for a reason and a confirmation first.
 *
 * Answers:
 *   200 { success, data: { target_id, source_id, moved } }
 *   400 bad request or a refusal the function raised as 22023
 *   404 a member is not in this venue (P0002)
 *   409 a refusal the function raised as 23505 (accounts, live event)
 *   503 the database could not be reached; nothing was merged
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { UUID_RE } from '../../../src/lib/commander/memberQrLookup';
import { MERGE_REFUSALS } from '../../../src/lib/commander/memberMergeInventory';

export const MERGE_MEMBERS_RPC = 'commander_merge_duplicate_members';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/merge');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** The HTTP answer for an error the merge function raised. */
export function mergeErrorAnswer(error) {
  const code = String(error?.code || '');
  const message = String(error?.message || '').trim();
  if (code === 'P0002') return { status: 404, code: 'NOT_IN_VENUE', error: MERGE_REFUSALS.NOT_IN_VENUE };
  if (code === '23505') return { status: 409, code: 'MERGE_REFUSED', error: message || 'This Merge Was Refused' };
  if (code === '22023') return { status: 400, code: 'MERGE_REFUSED', error: message || 'This Merge Was Refused' };
  return null;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Merging Member Records')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = body.venue_id ?? staff.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const keepId = typeof body.keep === 'string' ? body.keep.trim() : '';
    const mergeId = typeof body.merge === 'string' ? body.merge.trim() : '';
    if (!UUID_RE.test(keepId) || !UUID_RE.test(mergeId)) {
      return res.status(400).json({ success: false, error: 'Choose The Member To Keep And The Member To Merge' });
    }
    if (keepId.toLowerCase() === mergeId.toLowerCase()) {
      return res.status(400).json({ success: false, code: 'SAME_MEMBER', error: MERGE_REFUSALS.SAME_MEMBER });
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
    if (reason.length < 3) {
      return res.status(400).json({ success: false, code: 'REASON_REQUIRED', error: 'A Merge Reason Of At Least 3 Characters Is Required' });
    }
    const actorId = staff.id && UUID_RE.test(String(staff.id)) ? String(staff.id) : null;
    if (!actorId) return res.status(403).json({ success: false, error: 'A Staff Account Is Required To Merge Members' });

    const { data, error } = await getSupabase().rpc('commander_merge_duplicate_members', {
      p_venue_id: Number(venueId),
      p_source_id: mergeId,
      p_target_id: keepId,
      p_actor_staff_id: actorId,
      p_actor_name: staff.display_name || staff.name || 'Manager',
      p_merge_reason: reason,
      p_target_patch: null,
    });
    if (error) {
      const answer = mergeErrorAnswer(error);
      if (answer) return res.status(answer.status).json({ success: false, code: answer.code, error: answer.error });
      console.warn('[members/merge] merge failed:', error.message || error);
      return res.status(503).json({ success: false, error: 'The Merge Could Not Be Completed. Nothing Was Changed. Please Try Again.' });
    }
    return res.status(200).json({
      success: true,
      data: {
        target_id: data?.target_id || keepId,
        source_id: data?.source_id || mergeId,
        moved: data?.moved && typeof data.moved === 'object' ? data.moved : {},
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[members/merge] error:', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
