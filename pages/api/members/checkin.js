/**
 * Member Check-In API
 * POST /api/commander/members/checkin
 * Records a member check-in with timestamp.
 * Enforces staff auth, venue_id ownership, and refuses banned/suspended members.
 */
import { recordMemberVisit } from '../../../src/lib/commander/recordMemberVisit';
import { checkBirthday } from '../../../src/lib/commander/loyaltyAwards';
import { readMemberPlayRewards, mutualSisterVenues } from '../../../src/lib/commander/sisterClubs';
import { evaluateSisterClubExclusion } from '../../../src/lib/commander/sisterClubFederation';
import { raiseHostAlert, syncTierAndAlert } from '../../../src/lib/commander/hostAlerts';
import { isPendingKioskMembership } from '../../../src/lib/commander/kioskMembership';
import { normalizePlayerLocale } from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';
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
import { emitBlockedScanSecurityAlert } from '../../../src/lib/commander/blockedScanAlert';
import { isManagerRole } from '../../../src/lib/commander/roleGuard';
import { checkSameOwnerChainSecurityWatchlist } from '../../../src/lib/commander/chainSecurityWatchlist';
import { checkCorporateGroupBolo } from '../../../src/lib/commander/corporateBoloGuard';
import {
  isFloorRequestId,
  invalidRequestId,
  floorStepKey,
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

/** Closes a claimed check-in: with what was recorded, or as failed so it may be sent again. */
async function settleCheckin(receipt, data) {
  if (!receipt) return;
  try {
    const { error } = await settleFloorReceipt(getSupabase(), receipt.venueId, receipt.key, data ? { status: 'done', data } : { status: 'failed' });
    if (error) console.warn('[members/checkin] receipt settle warning:', error.message || error);
  } catch (settleErr) {
    console.warn('[members/checkin] receipt settle warning:', settleErr?.message || settleErr);
  }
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

    // A check-in that carries an ID (`operation_id`, or the older
    // `idempotency_key`) is claimed in commander_floor_operation_receipts, so a
    // check-in sent again after a lost answer is one visit on every server
    // instance. `visit` holds what was recorded, for a failure after that.
    let receipt = null;
    let visit = null;
    try {
      const { member_id, operation_id, idempotency_key, station_id } = req.body || {};
      if (!member_id) {
        return res.status(400).json({ success: false, error: 'Member ID Is Required' });
      }
      const cleanIdempotencyKey = typeof idempotency_key === 'string' && idempotency_key.trim()
        ? idempotency_key.trim().slice(0, 128)
        : '';
      if (operation_id != null && !isFloorRequestId(operation_id)) return invalidRequestId(res);

      const nowIso = new Date().toISOString();
      const { data: currentMember, error: readError } = await getSupabase()
        .from('commander_members')
        .select('id, venue_id, user_id, total_visits, total_hours_played, date_of_birth, phone, membership_status, membership_active, notes, first_name, last_name')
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

      // Venue + member scoped receipt ID (MUST be derived AFTER denyCrossVenue)
      const scopedIdempotencyKey = operation_id || (cleanIdempotencyKey
        ? floorStepKey(`${currentMember.venue_id}:${currentMember.id}:${cleanIdempotencyKey}`, 'member_checkin')
        : null);

      if (isPendingKioskMembership(currentMember)) return res.status(403).json({ success: false, code: 'MEMBERSHIP_PAYMENT_REQUIRED', error: 'Please Pay For Your Membership At The Desk Before Checking In' });
      const status = (currentMember.membership_status || '').toLowerCase();
      const displayName = [currentMember.first_name, currentMember.last_name].filter(Boolean).join(' ').trim();
      const doorLabel = station_id ? `Check-In (${String(station_id).slice(0, 40)})` : 'Member Check-In';
      if (status === 'banned') {
        await emitBlockedScanSecurityAlert(getSupabase(), {
          venueId: currentMember.venue_id,
          code: 'MEMBER_BANNED',
          memberName: displayName,
          memberId: currentMember.id,
          doorLabel,
        });
        return res.status(403).json({ success: false, code: 'MEMBER_BANNED', error: 'Member Is Banned From This Venue' });
      }
      if (status === 'suspended') {
        return res.status(403).json({ success: false, code: 'MEMBER_SUSPENDED', error: 'Member Account Is Suspended' });
      }

      // Refuse members marked self_excluded or carrying an active [SELF_EXCLUSION:...] note tag
      const memberLevelVerdict = evaluateMemberExclusionRecord({ member: currentMember });
      if (memberLevelVerdict.excluded) {
        await emitBlockedScanSecurityAlert(getSupabase(), {
          venueId: currentMember.venue_id,
          code: 'SELF_EXCLUDED',
          memberName: displayName,
          memberId: currentMember.id,
          doorLabel,
        });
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
      let sisterVenueIds = [];
      if (combinedExclusions.length > 0 && currentMember.venue_id) {
        try {
          const sisters = await mutualSisterVenues(getSupabase(), currentMember.venue_id);
          sisterVenueIds = Array.isArray(sisters) ? sisters : [];
        } catch {
          sisterVenueIds = [];
        }
      }
      const federatedCheck = evaluateSisterClubExclusion({
        exclusions: combinedExclusions,
        venueId: currentMember.venue_id,
        sisterVenueIds,
        nowMs,
      });
      const hasActiveExclusion = federatedCheck.excluded || combinedExclusions.some(
        (ex) => exclusionAppliesToVenue(ex, currentMember.venue_id)
          && evaluateMemberExclusionRecord({ exclusionRow: ex, nowMs }).excluded
      );

      if (hasActiveExclusion) {
        await emitBlockedScanSecurityAlert(getSupabase(), {
          venueId: currentMember.venue_id,
          code: 'SELF_EXCLUDED',
          memberName: displayName,
          memberId: currentMember.id,
          doorLabel,
        });
        return res.status(403).json({
          success: false,
          code: 'SELF_EXCLUDED',
          error: 'Member Is Self-Excluded - Cannot Check In',
        });
      }

      // Same-Owner Multi-Club Security & Trespass Watchlist Check (#22)
      const chainWatch = await checkSameOwnerChainSecurityWatchlist(getSupabase(), {
        venueId: currentMember.venue_id,
        firstName: currentMember.first_name,
        lastName: currentMember.last_name,
        dob: currentMember.date_of_birth,
        phone: currentMember.phone || null,
        userId: currentMember.user_id || null,
      });
      const chainOverrideApproved = Boolean(req.body?.override_approved === true && isManagerRole(_authResult));
      if (
        chainWatch.requires_hard_override
        && req.body?.require_manager_override !== false
        && !chainOverrideApproved
      ) {
        await emitBlockedScanSecurityAlert(getSupabase(), {
          venueId: currentMember.venue_id,
          code: 'CHAIN_SECURITY_BAN_OVERRIDE_REQUIRED',
          memberName: displayName,
          memberId: currentMember.id,
          doorLabel,
        });
        return res.status(403).json({
          success: false,
          code: 'CHAIN_SECURITY_BAN_OVERRIDE_REQUIRED',
          error: 'Member Is Banned At A Same-Owner Sibling Club. Manager Override Approval Is Required.',
          chain_security_alert: chainWatch,
        });
      }

      // Corporate Group Sister-Property BOLO / Trespass ID-Scan Alert (P4-24)
      const corporateBolo = await checkCorporateGroupBolo(getSupabase(), {
        venueId: currentMember.venue_id,
        memberId: currentMember.id,
        userId: currentMember.user_id || null,
        playerName: displayName,
        staff: _authResult,
      });
      const managerBoloOverride = Boolean(req.body?.manager_bolo_override && isManagerRole(_authResult));
      if (corporateBolo.matched && !managerBoloOverride) {
        await emitBlockedScanSecurityAlert(getSupabase(), {
          venueId: currentMember.venue_id,
          code: 'CORPORATE_BOLO_ALERT',
          memberName: displayName,
          memberId: currentMember.id,
          doorLabel,
        });
        return res.status(403).json({
          success: false,
          code: 'CORPORATE_BOLO_ALERT',
          error: 'Active Security BOLO Or Trespass Notice On File',
          bolo: corporateBolo.primary_bolo,
        });
      }

      // Claimed after every refusal above, so a replay obeys today's rules too.
      if (scopedIdempotencyKey) {
        const claim = await claimFloorReceipt(getSupabase(), currentMember.venue_id, scopedIdempotencyKey, 'member_checkin', { member_id: String(member_id) });
        if (claim.state === 'replay') {
          return res.status(200).json({ success: true, idempotent_replay: true, data: claim.result?.data || {} });
        }
        if (claim.state !== 'claimed') return receiptConflict(res, claim);
        receipt = { venueId: currentMember.venue_id, key: scopedIdempotencyKey };
      }

      const member = await recordMemberVisit(getSupabase(), currentMember, nowIso);
      visit = { member_id, checked_in_at: nowIso, total_visits: member.total_visits };

      if (
        req.body?.preferred_locale !== undefined
        && req.body?.preferred_locale !== null
        && String(req.body.preferred_locale).trim() !== ''
      ) {
        const nextLocale = normalizePlayerLocale(String(req.body.preferred_locale));
        try {
          const { error: localeErr } = await getSupabase()
            .from('commander_members')
            .update({ preferred_locale: nextLocale })
            .eq('id', member_id)
            .eq('venue_id', member.venue_id);
          if (localeErr) console.warn('[members/checkin] preferred_locale update warning:', localeErr.message || localeErr);
        } catch { /* non-fatal on pre-migration mocks */ }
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

      // VIP arrival / tier-up host alert for Floor, Brush and Host staff (never blocks the check-in).
      let hostAlert = null;
      try {
        const { data: earned } = await readMemberPlayRewards(getSupabase(), member.venue_id, member_id, { userId: currentMember.user_id || null });
        if (earned && typeof earned === 'object' && earned.enabled === true) {
          const who = { ...member, id: member_id, first_name: currentMember.first_name, last_name: currentMember.last_name };
          await syncTierAndAlert(getSupabase(), { venueId: member.venue_id, memberId: member_id, earned, member: who });
          hostAlert = await raiseHostAlert(getSupabase(), { venueId: member.venue_id, member: who, earned, kind: 'arrival' });
        }
      } catch (hostErr) {
        console.warn('[members/checkin] host alert warning:', hostErr?.message || hostErr);
      }

      const memberName = [member.first_name, member.last_name].filter(Boolean).join(' ') || 'Member';
      const birthday = member.date_of_birth ? await checkBirthday(getSupabase(), member.venue_id, member_id) : null;
      let anniversary = null;
      try {
        const sb = getSupabase();
        if (typeof sb.rpc === 'function') {
          const { data: annData, error: annErr } = await sb.rpc('commander_reward_award_anniversary', {
            p_venue: Number(member.venue_id),
            p_member: member_id,
          });
          if (annErr) console.warn('[members/checkin] anniversary warning:', annErr.message || annErr);
          else if (annData?.anniversary_week) anniversary = annData;
        }
      } catch { /* non-fatal */ }

      const chainSecurityAlert = chainWatch.flagged
        ? {
            ...chainWatch,
            ...(chainOverrideApproved
              ? { override_approved: true, override_by: _authResult?.id || null }
              : {}),
          }
        : null;

      const responsePayload = {
        member_id,
        checked_in_at: nowIso,
        member_name: memberName,
        total_visits: member.total_visits,
        milestones_awarded: milestonesAwarded,
        winback_redeemed: winbackRedeemed,
        birthday_week: Boolean(birthday?.birthday_week),
        birthday_bonus_awarded: birthday?.awarded ? Number(birthday.points || 0) : 0,
        anniversary_week: Boolean(anniversary?.anniversary_week),
        anniversary_bonus_awarded: anniversary?.awarded ? Number(anniversary.points || 0) : 0,
        host_alerted: Boolean(hostAlert),
        chain_security_alert: chainSecurityAlert,
      };
      await settleCheckin(receipt, responsePayload);

      return res.status(200).json({
        success: true,
        ...(chainSecurityAlert ? { chain_security_alert: chainSecurityAlert } : {}),
        data: responsePayload,
      });
    } catch (err) {
      console.warn('Check-in error:', err);
      // A visit already recorded settles the receipt as done, so the same
      // check-in sent again answers from it instead of counting twice.
      await settleCheckin(receipt, visit);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
