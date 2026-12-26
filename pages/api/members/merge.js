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
import { denyUnlessRole, hasRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { UUID_RE } from '../../../src/lib/commander/memberQrLookup';
import { MERGE_REFUSALS } from '../../../src/lib/commander/memberMergeInventory';
import { resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';
import { openPinGate, sendPinRefusal } from '../../../src/lib/commander/pinGuessBudget';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { removeMemberIdImages } from '../../../src/lib/commander/memberIdStorage';

export const MERGE_MEMBERS_RPC = 'commander_merge_duplicate_members';
const PIN_FORMAT_RE = /^\d{4,6}$/;
const ID_STORAGE_COLUMNS = Object.freeze([
  'id_front_storage_path',
  'id_back_storage_path',
  'waiver_signature_storage_path',
]);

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

async function resolvePinVerifiedMergeActor(db, req, res, venueId, actorStaff) {
  const rawPin = String(
    req.headers?.['x-manager-pin']
    || req.headers?.['x-approver-pin']
    || req.body?.manager_pin
    || req.body?.approver_pin
    || req.body?.pin
    || ''
  ).trim();
  if (!rawPin) {
    if (req.body?.require_pin === true) {
      res.status(403).json({
        success: false,
        code: 'MANAGER_PIN_REQUIRED',
        error: 'Manager PIN Verification Is Required To Merge Member Records',
      });
      return null;
    }
    return actorStaff;
  }
  if (!PIN_FORMAT_RE.test(rawPin)) {
    res.status(403).json({
      success: false,
      code: 'INVALID_MANAGER_PIN',
      error: 'Manager PIN Must Be 4 To 6 Digits',
    });
    return null;
  }
  const gate = await openPinGate(db, {
    staff: actorStaff,
    venueId,
    tag: 'members/merge-pin',
  });
  if (gate.refusal) {
    sendPinRefusal(res, gate.refusal);
    return null;
  }
  const { data: pinData, error: pinErr } = await db.rpc('fn_verify_staff_pin', {
    p_venue_id: String(venueId),
    p_pin: rawPin,
  });
  if (pinErr) {
    res.status(503).json({
      success: false,
      code: 'PIN_VERIFY_UNAVAILABLE',
      error: 'Could Not Verify Manager PIN Right Now. Please Try Again.',
    });
    return null;
  }
  const pinRow = Array.isArray(pinData) ? pinData[0] : pinData;
  const verifiedStaffId = typeof pinRow === 'string' ? pinRow : pinRow?.id;
  if (!verifiedStaffId) {
    const down = await gate.fail();
    if (down) {
      sendPinRefusal(res, down);
      return null;
    }
    res.status(403).json({
      success: false,
      code: 'INVALID_MANAGER_PIN',
      error: 'Invalid Manager PIN',
    });
    return null;
  }
  const { data: mgrRow, error: mgrErr } = await db
    .from('commander_staff')
    .select('id, venue_id, user_id, linked_user_id, role, display_name, is_active')
    .eq('id', verifiedStaffId)
    .eq('venue_id', Number(venueId))
    .eq('is_active', true)
    .maybeSingle();
  if (mgrErr) {
    res.status(503).json({
      success: false,
      code: 'PIN_VERIFY_UNAVAILABLE',
      error: 'Could Not Verify Manager Roster Status',
    });
    return null;
  }
  if (!mgrRow || !hasRole(mgrRow, MANAGER_ROLES)) {
    const down = await gate.fail();
    if (down) {
      sendPinRefusal(res, down);
      return null;
    }
    res.status(403).json({
      success: false,
      code: 'MANAGER_PIN_REQUIRED',
      error: 'Merging Member Records Requires An Active Manager Or Owner PIN',
    });
    return null;
  }
  return mgrRow;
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

    const resolved = await resolveApprovingStaff(req, staff);
    if (resolved.error) {
      return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = body.venue_id ?? resolved.staff.venue_id ?? staff.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;
    if (denyCrossVenue(res, resolved.staff, { venue_id: venueId }, 'Venue')) return;

    const db = getSupabase();
    const actorStaff = await resolvePinVerifiedMergeActor(db, req, res, venueId, resolved.staff);
    if (!actorStaff) return;

    if (denyUnlessRole(res, actorStaff, MANAGER_ROLES, 'Merging Member Records')) return;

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
    const actorId = actorStaff.id && UUID_RE.test(String(actorStaff.id)) ? String(actorStaff.id) : null;
    if (!actorId) return res.status(403).json({ success: false, error: 'A Staff Account Is Required To Merge Members' });

    // Pre-read member records to check active self-exclusions and determine any Gov ID / waiver
    // Storage objects on `mergeId` that are NOT transferred to `keepId` (preventing GDPR orphans).
    let memberRows = [];
    let memberReadErr = null;
    {
      const primaryRead = await db
        .from('commander_members')
        .select('id, user_id, membership_status, notes, id_front_storage_path, id_back_storage_path, waiver_signature_storage_path')
        .eq('venue_id', Number(venueId))
        .in('id', [keepId, mergeId]);
      if (primaryRead.error && String(primaryRead.error.code || '') === '42703') {
        const legacyRead = await db
          .from('commander_members')
          .select('id, user_id, membership_status, notes')
          .eq('venue_id', Number(venueId))
          .in('id', [keepId, mergeId]);
        memberRows = Array.isArray(legacyRead.data) ? legacyRead.data : [];
        memberReadErr = legacyRead.error;
      } else {
        memberRows = Array.isArray(primaryRead.data) ? primaryRead.data : [];
        memberReadErr = primaryRead.error;
      }
    }
    if (memberReadErr) {
      console.warn('[members/merge] member pre-read failed:', memberReadErr.message || memberReadErr);
      return res.status(503).json({
        success: false,
        error: 'The Merge Could Not Be Verified Right Now. Nothing Was Changed. Please Try Again.',
      });
    }

    const keepRow = memberRows.find((r) => String(r.id).toLowerCase() === keepId.toLowerCase()) || null;
    const mergeRow = memberRows.find((r) => String(r.id).toLowerCase() === mergeId.toLowerCase()) || null;

    const [keepExclusion, mergeExclusion] = await Promise.all([
      checkPlayerSelfExclusion(db, {
        venueId: Number(venueId),
        memberId: keepId,
        playerId: keepRow?.user_id || null,
      }),
      checkPlayerSelfExclusion(db, {
        venueId: Number(venueId),
        memberId: mergeId,
        playerId: mergeRow?.user_id || null,
      }),
    ]);
    if (keepExclusion?.unavailable || mergeExclusion?.unavailable) {
      return res.status(503).json({
        success: false,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      });
    }
    if (keepExclusion?.excluded || mergeExclusion?.excluded) {
      return res.status(403).json({
        success: false,
        code: 'SELF_EXCLUDED',
        error: 'Cannot Merge Member Records While An Active Self-Exclusion Or Cooling-Off Period Applies',
      });
    }

    const targetPatch = {};
    const unkeptSourcePaths = [];
    if (mergeRow) {
      for (const col of ID_STORAGE_COLUMNS) {
        const srcPath = typeof mergeRow[col] === 'string' && mergeRow[col].trim() ? mergeRow[col].trim() : '';
        if (!srcPath) continue;
        const dstPath = keepRow && typeof keepRow[col] === 'string' && keepRow[col].trim() ? keepRow[col].trim() : '';
        if (!dstPath) {
          targetPatch[col] = srcPath;
        } else if (dstPath !== srcPath) {
          unkeptSourcePaths.push(srcPath);
        }
      }
    }

    const { data, error } = await db.rpc('commander_merge_duplicate_members', {
      p_venue_id: Number(venueId),
      p_source_id: mergeId,
      p_target_id: keepId,
      p_actor_staff_id: actorId,
      p_actor_name: actorStaff.display_name || actorStaff.name || 'Manager',
      p_merge_reason: reason,
      p_target_patch: Object.keys(targetPatch).length > 0 ? targetPatch : null,
    });
    if (error) {
      const answer = mergeErrorAnswer(error);
      if (answer) return res.status(answer.status).json({ success: false, code: answer.code, error: answer.error });
      console.warn('[members/merge] merge failed:', error.message || error);
      return res.status(503).json({ success: false, error: 'The Merge Could Not Be Completed. Nothing Was Changed. Please Try Again.' });
    }

    if (unkeptSourcePaths.length > 0) {
      const cleanupRes = await removeMemberIdImages(db, unkeptSourcePaths);
      if (cleanupRes.error) {
        console.warn('[members/merge] unkept source ID storage cleanup warning:', cleanupRes.error.message || cleanupRes.error);
      }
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
