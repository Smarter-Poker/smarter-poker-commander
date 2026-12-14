/**
 * Member Check-In API
 * POST /api/commander/members/checkin
 * Records a member check-in with timestamp.
 * Enforces staff auth, venue_id ownership, and refuses banned/suspended members.
 */
import { recordMemberVisit } from '../../../src/lib/commander/recordMemberVisit';
import { isPendingKioskMembership } from '../../../src/lib/commander/kioskMembership';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  evaluateAndAwardMemberMilestones,
  attributeFrontDeskWinBackReturn,
} from '../../../src/lib/commander/playerMilestones';
import {
  isFloorRequestId,
  invalidRequestId,
  claimFloorReceipt,
  settleFloorReceipt,
  receiptConflict,
} from '../../../src/lib/commander/floorOperationServer';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/checkin');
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

    // Idempotent check-in (2026-12-13): a desk check-in queued while the
    // internet was down replays with its operation_id. The first request
    // claims it in commander_floor_operation_receipts; a replay answers from
    // the stored receipt, so a visit (and any milestone) is counted once.
    let receipt = null;
    try {
      const { member_id } = req.body || {};
      if (!member_id) {
        return res.status(400).json({ success: false, error: 'Member ID Is Required' });
      }
      const operationId = req.body?.operation_id ?? null;
      if (operationId !== null && operationId !== undefined && !isFloorRequestId(operationId)) {
        return invalidRequestId(res);
      }

      const nowIso = new Date().toISOString();
      const { data: currentMember, error: readError } = await getSupabase()
        .from('commander_members')
        .select('id, venue_id, user_id, total_visits, total_hours_played, date_of_birth, membership_status, membership_active, notes, first_name, last_name')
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
      if (denyCrossVenue(res, _authResult, currentMember, 'Member')) {
        return;
      }

      if (isPendingKioskMembership(currentMember)) return res.status(403).json({ success: false, code: 'MEMBERSHIP_PAYMENT_REQUIRED', error: 'Please Pay For Your Membership At The Desk Before Checking In' });
      const status = (currentMember.membership_status || '').toLowerCase();
      if (status === 'banned') {
        return res.status(403).json({ success: false, code: 'MEMBER_BANNED', error: 'Member Is Banned From This Venue' });
      }
      if (status === 'suspended') {
        return res.status(403).json({ success: false, code: 'MEMBER_SUSPENDED', error: 'Member Account Is Suspended' });
      }

      // Refuse members marked self_excluded or carrying an active [SELF_EXCLUSION:...] note tag
      const memberLevelVerdict = evaluateMemberExclusionRecord({ member: currentMember });
      if (memberLevelVerdict.excluded) {
        return res.status(403).json({
          success: false,
          code: 'SELF_EXCLUDED',
          error: 'Member Is Self-Excluded - Cannot Check In',
        });
      }

      // Fail-closed responsible gaming self-exclusion check (both player_id and member_id)
      const candidateIds = Array.from(new Set([currentMember.id, currentMember.user_id].filter(Boolean).map(String)));
      let combinedExclusions = [];
      try {
        const [byPlayerRes, byMemberRes] = await Promise.all([
          candidateIds.length > 0
            ? getSupabase()
                .from('commander_self_exclusions')
                .select('id, player_id, member_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
                .in('player_id', candidateIds)
                .is('lifted_at', null)
                .limit(20)
            : Promise.resolve({ data: [], error: null }),
          getSupabase()
            .from('commander_self_exclusions')
            .select('id, player_id, member_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
            .eq('member_id', currentMember.id)
            .is('lifted_at', null)
            .limit(20),
        ]);

        if (byPlayerRes.error || byMemberRes.error) {
          const exErr = byPlayerRes.error || byMemberRes.error;
          console.warn('[members/checkin] self-exclusion lookup failed:', exErr);
          return res.status(503).json({
            success: false,
            code: 'EXCLUSION_CHECK_UNAVAILABLE',
            error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
          });
        }
        combinedExclusions = [...(byPlayerRes.data || []), ...(byMemberRes.data || [])];
      } catch (exErr) {
        console.warn('[members/checkin] self-exclusion lookup exception:', exErr?.message || exErr);
        return res.status(503).json({
          success: false,
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        });
      }

      const nowMs = Date.now();
      const hasActiveExclusion = combinedExclusions.some(
        (ex) => exclusionAppliesToVenue(ex, currentMember.venue_id)
          && evaluateMemberExclusionRecord({ exclusionRow: ex, nowMs }).excluded
      );

      if (hasActiveExclusion) {
        return res.status(403).json({
          success: false,
          code: 'SELF_EXCLUDED',
          error: 'Member Is Self-Excluded - Cannot Check In',
        });
      }

      if (operationId) {
        const claim = await claimFloorReceipt(getSupabase(), currentMember.venue_id, operationId, 'member_checkin', {
          member_id: String(member_id),
        });
        if (claim.state === 'replay') {
          return res.status(200).json({ success: true, data: { ...(claim.result?.data || {}), replayed: true } });
        }
        if (claim.state !== 'claimed') return receiptConflict(res, claim);
        receipt = { venueId: currentMember.venue_id, key: operationId };
      }

      const member = await recordMemberVisit(getSupabase(), currentMember, nowIso);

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

      // Non-blocking player milestone evaluation & win-back return attribution (safe-caught, never breaks check-in)
      let milestonesAwarded = [];
      let winbackRedeemed = null;
      try {
        const [milestoneRes, winbackRes] = await Promise.all([
          evaluateAndAwardMemberMilestones(getSupabase(), {
            venueId: member.venue_id,
            member,
            now: new Date(nowIso),
            processedBy: _authResult?.id || null,
          }),
          attributeFrontDeskWinBackReturn(getSupabase(), {
            venueId: member.venue_id,
            member,
            now: new Date(nowIso),
            source: 'front_desk_checkin',
          }),
        ]);
        if (Array.isArray(milestoneRes?.awarded)) milestonesAwarded = milestoneRes.awarded;
        if (winbackRes?.redeemed_offer) winbackRedeemed = winbackRes.redeemed_offer;
      } catch (rewardErr) {
        console.warn('[members/checkin] milestone/winback evaluation warning:', rewardErr?.message || rewardErr);
      }

      const memberName = [member.first_name, member.last_name].filter(Boolean).join(' ') || 'Member';

      const data = {
        member_id,
        checked_in_at: nowIso,
        member_name: memberName,
        total_visits: member.total_visits,
        milestones_awarded: milestonesAwarded,
        winback_redeemed: winbackRedeemed,
      };
      if (receipt) {
        const settled = await settleFloorReceipt(getSupabase(), receipt.venueId, receipt.key, { status: 'done', data });
        if (settled.error) console.warn('[members/checkin] receipt settle warning:', settled.error.message || settled.error);
      }
      return res.status(200).json({ success: true, data });
    } catch (err) {
      if (receipt) {
        try { await settleFloorReceipt(getSupabase(), receipt.venueId, receipt.key, { status: 'failed' }); } catch { /* claim expires */ }
      }
      console.warn('Check-in error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
