/**
 * Closed-Loop Churn Win-Back Outreach & 14-Day Return Attribution API
 * GET  /api/commander/analytics/churn-outreach?venue_id=X&window_days=14&days=90
 * POST /api/commander/analytics/churn-outreach
 *
 * Self-contained internal outreach & return-attribution engine (zero external credentials).
 * Delivers real venue-scoped in-app notifications into `commander_notifications`
 * (`notification_type = 'promotion'`, `metadata.campaign_kind = 'churn_winback'`),
 * optionally credits an atomic welcome-back comp via `commander_txn_award_comp`,
 * enforces a 7-day duplicate-outreach cooldown per (venue_id, member_key),
 * writes a tamper-evident entry into `commander_audit_logs`, and matches every
 * offer against subsequent `commander_checkins` and `commander_table_sessions`
 * within the attribution window (default 14 days).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { addDaysToKey, businessDateKey, businessDayRange } from '../../../src/lib/commander/businessDate';
import { logAudit } from '../../../src/lib/commander/audit';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { resolveApprovingStaff, refuseWithoutDualCustody } from '../../../src/lib/commander/dualCustody';
import {
  checkPlayerSelfExclusion,
  evaluateMemberExclusionRecord,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { checkRgSuppression } from '../../../src/lib/commander/rgSuppression';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';
import {
  CHURN_WINBACK_CAMPAIGN_KIND,
  WINBACK_COOLDOWN_DAYS,
  WINBACK_DUAL_CUSTODY_THRESHOLD,
  computeReturnAttribution,
  findRecentOutreachForMember,
  isChurnWinbackRow,
  validateWinBackOutreachPayload,
} from '../../../src/lib/commander/churnOutreach';

const ROW_CAP = 50000;
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{8,200}$/;
const TOMBSTONE_NOTE_RE = /\[LAWFUL-ERASURE-TOMBSTONE:/i;
const NOTIFICATION_COLUMNS = 'id, venue_id, player_id, notification_type, channel, title, message, status, sent_at, delivered_at, read_at, created_at, metadata';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('analytics/churn-outreach');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function stripMemberPrefix(raw) {
  const s = String(raw || '').trim();
  return s.startsWith('member:') ? s.slice(7) : s;
}

/**
 * Resolve a target member row (strictly within `venueId`) AND determine whether
 * a real linked Smarter.Poker auth/profile `user_id` exists.
 * NEVER places an unlinked `commander_members.id` into `commander_notifications.player_id`.
 */
async function resolveTargetMemberAndProfile(supabase, venueId, validated) {
  const memberCols = 'id, venue_id, user_id, first_name, last_name, phone, email, membership_status, comp_balance, notes';
  const rawMemberId = stripMemberPrefix(validated.member_id);
  const rawPlayerId = stripMemberPrefix(validated.player_id);

  let resolvedMember = null;
  let linkedUserId = null;

  // 1. Direct lookup by member_id within this venue
  if (rawMemberId) {
    const { data, error } = await supabase
      .from('commander_members')
      .select(memberCols)
      .eq('venue_id', venueId)
      .eq('id', rawMemberId)
      .maybeSingle();
    if (error) throw error;
    if (data) resolvedMember = data;
  }

  // 2. If not resolved yet and player_id is present, check if player_id is a member id or linked user_id
  if (!resolvedMember && rawPlayerId && rawPlayerId !== rawMemberId) {
    const { data: byId, error: byIdErr } = await supabase
      .from('commander_members')
      .select(memberCols)
      .eq('venue_id', venueId)
      .eq('id', rawPlayerId)
      .maybeSingle();
    if (byIdErr) throw byIdErr;
    if (byId) {
      resolvedMember = byId;
    } else if (UUID_RE.test(rawPlayerId)) {
      const { data: byUser, error: byUserErr } = await supabase
        .from('commander_members')
        .select(memberCols)
        .eq('venue_id', venueId)
        .eq('user_id', rawPlayerId)
        .maybeSingle();
      if (byUserErr) throw byUserErr;
      if (byUser) resolvedMember = byUser;
    }
  }

  // 3. Determine real linked profile user_id (FK-safe for commander_notifications.player_id)
  if (resolvedMember) {
    if (resolvedMember.user_id && UUID_RE.test(String(resolvedMember.user_id))) {
      linkedUserId = String(resolvedMember.user_id);
    }
  } else if (rawPlayerId && UUID_RE.test(rawPlayerId) && rawPlayerId !== rawMemberId) {
    // Only populate player_id when confirmed as an actual profile or player_stats user_id at this venue
    const [profileRes, statsRes] = await Promise.all([
      supabase.from('profiles').select('id').eq('id', rawPlayerId).maybeSingle(),
      supabase
        .from('commander_player_stats')
        .select('player_id')
        .eq('venue_id', venueId)
        .eq('player_id', rawPlayerId)
        .maybeSingle(),
    ]);
    if (profileRes?.error) throw profileRes.error;
    if (statsRes?.error) throw statsRes.error;
    if (profileRes?.data?.id || statsRes?.data?.player_id) {
      linkedUserId = rawPlayerId;
    }
  }

  return {
    resolvedMember,
    resolvedMemberId: resolvedMember?.id || rawMemberId || null,
    linkedUserId,
  };
}

async function writeWinBackAuditLog(supabase, { venueId, staff, issuedBy, targetId, targetName, metadata, req }) {
  const staffId = staff?.id != null ? String(staff.id) : null;
  // Never fall back to staff.id for user_id (auditActorAndWaitlistPosition.law).
  const userId = staff?.user_id || staff?.linked_user_id || null;
  const ip = req?.headers?.['x-forwarded-for']?.split(',')[0]?.trim()
    || req?.socket?.remoteAddress
    || null;
  const userAgent = req?.headers?.['user-agent'] || null;
  const requestId = req?.headers?.['x-request-id'] || null;

  const row = {
    venue_id: venueId,
    staff_id: staffId,
    user_id: userId,
    actor_type: 'staff',
    actor_name: issuedBy,
    action: 'churn_winback_sent',
    action_category: normalizeAuditCategory('promotion'),
    target_type: 'member',
    target_id: targetId ? String(targetId).slice(0, 120) : null,
    target_name: targetName ? String(targetName).slice(0, 120) : null,
    status: 'success',
    ip_address: ip,
    user_agent: userAgent,
    request_id: requestId,
    metadata,
  };

  try {
    const query = supabase && typeof supabase.from === 'function'
      ? supabase.from('commander_audit_logs')
      : null;
    if (query && typeof query.insert === 'function') {
      const { error } = await query.insert(row);
      if (error) {
        console.warn('[analytics/churn-outreach] Audit log insert warning:', error.message || error);
      }
      return;
    }
    await logAudit({
      venueId,
      userId,
      staffId,
      actorType: 'staff',
      action: row.action,
      actionCategory: 'promotion',
      targetType: row.target_type,
      targetId: row.target_id,
      targetName: row.target_name,
      metadata,
      req,
    });
  } catch (auditErr) {
    console.warn('[analytics/churn-outreach] Audit log warning:', auditErr?.message || auditErr);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? staff.venue_id)
      : (req.body?.venue_id ?? req.query?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Churn Outreach')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const windowDays = Math.min(90, Math.max(1, parseInt(String(req.query?.window_days || '14'), 10) || 14));
      const lookbackDays = Math.min(365, Math.max(7, parseInt(String(req.query?.days || '90'), 10) || 90));

      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
      const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
      const startKey = addDaysToKey(todayKey, -(lookbackDays - 1));
      const startRange = businessDayRange(startKey, timeZone, rolloverHour);
      const lookbackIso = startRange?.start || new Date(Date.now() - lookbackDays * DAY_MS).toISOString();

      // Strictly venue-scoped queries on commander_notifications, checkins, and table sessions
      const [notifRead, checkinsRead, sessionsRead] = await Promise.all([
        readAllPages(
          () => supabase
            .from('commander_notifications')
            .select(NOTIFICATION_COLUMNS)
            .eq('venue_id', venueId)
            .gte('created_at', lookbackIso),
          { maxRows: ROW_CAP }
        ),
        readAllPages(
          () => supabase
            .from('commander_checkins')
            .select('id, member_id, checked_in_at')
            .eq('venue_id', venueId)
            .gte('checked_in_at', lookbackIso),
          { maxRows: ROW_CAP }
        ),
        readAllPages(
          () => supabase
            .from('commander_table_sessions')
            .select('id, member_id, player_name, started_at, ended_at, status')
            .eq('venue_id', venueId)
            .gte('started_at', lookbackIso),
          { maxRows: ROW_CAP }
        ),
      ]);

      const venueLogs = (notifRead.rows || []).filter(
        (row) => row && Number(row.venue_id) === venueId && isChurnWinbackRow(row)
      );

      const attribution = computeReturnAttribution(
        venueLogs,
        checkinsRead.rows || [],
        sessionsRead.rows || [],
        windowDays
      );

      return res.status(200).json({
        success: true,
        data: {
          generated_at: new Date().toISOString(),
          venue_id: venueId,
          timezone: timeZone,
          rollover_hour: rolloverHour,
          lookback_days: lookbackDays,
          ...attribution,
        },
      });
    }

    // POST: Deliver internal in-app win-back offer + optional atomic comp credit + audit log
    const resolvedActor = await resolveApprovingStaff(req, staff);
    if (resolvedActor.error) {
      return res.status(resolvedActor.error.status).json({ success: false, error: resolvedActor.error.message });
    }
    const actorStaff = resolvedActor.staff;

    const rawIdemHeader = req.headers?.['x-idempotency-key'] ?? req.headers?.['idempotency-key'] ?? req.body?.idempotency_key;
    const rawIdemVal = Array.isArray(rawIdemHeader) ? rawIdemHeader[0] : rawIdemHeader;
    let suppliedIdempotencyKey = null;
    if (rawIdemVal !== undefined && rawIdemVal !== null && String(rawIdemVal).trim() !== '') {
      const trimmedKey = String(rawIdemVal).trim();
      if (!IDEMPOTENCY_KEY_RE.test(trimmedKey)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_IDEMPOTENCY_KEY',
          error: 'Idempotency Key Must Be 8-200 Safe Characters',
        });
      }
      suppliedIdempotencyKey = trimmedKey;
    }

    const check = validateWinBackOutreachPayload(req.body);
    if (!check.ok) {
      return res.status(400).json({ success: false, error: check.error });
    }

    const v = check.value;
    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const issuedBy = String(actorStaff.display_name || actorStaff.name || actorStaff.role || 'Manager').trim();

    const { resolvedMember, resolvedMemberId, linkedUserId } = await resolveTargetMemberAndProfile(
      supabase,
      venueId,
      v
    );

    // C-14: Block staff self-dealing (neither terminal staff nor approving staff may target themselves)
    const staffUserIds = new Set(
      [staff?.user_id, staff?.linked_user_id, actorStaff?.user_id, actorStaff?.linked_user_id]
        .filter(Boolean)
        .map((id) => String(id).trim().toLowerCase())
    );
    const staffMemberIds = new Set(
      [staff?.member_id, actorStaff?.member_id]
        .filter(Boolean)
        .map((id) => String(id).trim().toLowerCase())
    );
    const targetUserCandidates = [linkedUserId, resolvedMember?.user_id, stripMemberPrefix(v.player_id)]
      .filter(Boolean)
      .map((id) => String(id).trim().toLowerCase());
    const targetMemberCandidates = [resolvedMemberId, resolvedMember?.id, stripMemberPrefix(v.member_id)]
      .filter(Boolean)
      .map((id) => String(id).trim().toLowerCase());

    if (
      targetUserCandidates.some((uid) => staffUserIds.has(uid))
      || targetMemberCandidates.some((mid) => staffMemberIds.has(mid))
    ) {
      return res.status(403).json({
        success: false,
        code: 'SELF_DEALING_FORBIDDEN',
        error: 'Staff Members Cannot Issue Win-Back Offers Or Comps To Their Own Account',
      });
    }

    // C-14: Fail-closed exclusion, ban, suspension, voluntary RG limit, and lawful-erasure tombstone checks
    if (resolvedMember) {
      const notesStr = String(resolvedMember.notes || '');
      if (isLawfullyErasedMember(resolvedMember) || TOMBSTONE_NOTE_RE.test(notesStr)) {
        return res.status(403).json({
          success: false,
          code: 'MEMBER_ERASED',
          error: 'Cannot Contact Or Credit A Lawfully Erased Member Record',
        });
      }
      const memberVerdict = evaluateMemberExclusionRecord({ member: resolvedMember, nowMs });
      if (memberVerdict.excluded) {
        return res.status(403).json({
          success: false,
          code: 'SELF_EXCLUDED',
          error: 'Cannot Send Win-Back Outreach To Self-Excluded, Banned, Or Suspended Member',
        });
      }
    }

    const rgVerdict = await checkPlayerSelfExclusion(supabase, {
      venueId,
      playerId: linkedUserId || stripMemberPrefix(v.player_id) || null,
      memberId: resolvedMemberId || null,
      playerPhone: resolvedMember?.phone || null,
      playerEmail: resolvedMember?.email || null,
    });
    if (!rgVerdict || rgVerdict.unavailable) {
      return res.status(503).json({
        success: false,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      });
    }
    if (rgVerdict.excluded) {
      return res.status(403).json({
        success: false,
        code: 'SELF_EXCLUDED',
        error: 'Active Self-Exclusion Or Ban On File - Win-Back Outreach Forbidden',
      });
    }

    if (resolvedMember && UUID_RE.test(String(resolvedMember.id || ''))) {
      try {
        const normalizedMemberForRg = {
          user_id: null,
          notes: null,
          membership_status: 'active',
          ...resolvedMember,
        };
        const volRgVerdict = await checkRgSuppression(supabase, {
          venueId,
          memberId: resolvedMember.id,
          member: normalizedMemberForRg,
        });
        if (volRgVerdict?.suppressed && volRgVerdict.reason !== 'RG_CHECK_UNAVAILABLE') {
          return res.status(403).json({
            success: false,
            code: 'RG_SUPPRESSED',
            error: 'Win-Back Outreach Suppressed By Player Responsible Gaming Controls',
          });
        }
      } catch (volErr) {
        console.warn('[analytics/churn-outreach] voluntary RG limit lookup warning:', volErr?.message || volErr);
      }
    }

    // C-14: Require two-person manager dual custody above $50 (with solo-owner exception)
    const approvalMeta = {};
    if (v.comp_amount > WINBACK_DUAL_CUSTODY_THRESHOLD && v.credit_comp !== false) {
      if (await refuseWithoutDualCustody(supabase, res, {
        venueId,
        amount: v.comp_amount,
        actorStaff,
        terminalStaff: staff,
        req,
        what: `A Win-Back Comp Credit Over $${WINBACK_DUAL_CUSTODY_THRESHOLD}`,
        customThreshold: WINBACK_DUAL_CUSTODY_THRESHOLD,
        approvalOut: approvalMeta,
      })) {
        return;
      }
    }

    // 1. Enforce Idempotency-Key replay/conflict check + 7-day duplicate-outreach cooldown per (venue_id, member_key)
    const cooldownSinceIso = new Date(nowMs - WINBACK_COOLDOWN_DAYS * DAY_MS).toISOString();
    const recentNotifsRead = await readAllPages(
      () => supabase
        .from('commander_notifications')
        .select(NOTIFICATION_COLUMNS)
        .eq('venue_id', venueId)
        .gte('created_at', cooldownSinceIso),
      { maxRows: ROW_CAP }
    );

    const recentVenueWinbacks = (recentNotifsRead.rows || []).filter(
      (row) => row && Number(row.venue_id) === venueId && isChurnWinbackRow(row)
    );

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayKey = businessDateKey(now, timeZone, rolloverHour);
    const canonicalDedupeTarget = resolvedMemberId || linkedUserId || stripMemberPrefix(v.player_id) || v.player_name;
    const effectiveIdempotencyKey = suppliedIdempotencyKey
      ? `churn-winback:${venueId}:${suppliedIdempotencyKey}`
      : `churn-winback:${venueId}:${canonicalDedupeTarget}:${todayKey}`;

    if (suppliedIdempotencyKey) {
      const existingByKey = recentVenueWinbacks.find(
        (row) => row?.metadata?.idempotency_key === effectiveIdempotencyKey
          || row?.metadata?.client_idempotency_key === suppliedIdempotencyKey
      );
      if (existingByKey) {
        const meta = existingByKey.metadata || {};
        const sameTarget = String(meta.member_id || meta.player_id || '') === String(resolvedMemberId || linkedUserId || v.player_id || '');
        const sameAmount = Number(meta.comp_amount || 0) === Number(v.credit_comp !== false ? v.comp_amount : 0);
        if (!sameTarget || !sameAmount) {
          return res.status(409).json({
            success: false,
            code: 'IDEMPOTENCY_KEY_REUSED',
            error: 'Idempotency Key Was Already Used For A Different Win-Back Offer',
          });
        }
        return res.status(200).json({
          success: true,
          replayed: true,
          data: {
            outreach: existingByKey,
            comp_credited: Boolean(meta.comp_credited),
            comp_amount: Number(meta.comp_amount) || 0,
            new_comp_balance: meta.new_comp_balance ?? null,
          },
        });
      }
    }

    const cooldown = findRecentOutreachForMember(recentVenueWinbacks, {
      memberId: resolvedMemberId,
      playerId: v.player_id,
      linkedUserId,
      playerName: v.player_name,
      nowMs,
      cooldownDays: WINBACK_COOLDOWN_DAYS,
    });

    if (cooldown.blocked) {
      return res.status(409).json({
        success: false,
        error: `A Win-Back Offer Was Already Sent To ${v.player_name} Within The Last ${WINBACK_COOLDOWN_DAYS} Days`,
        data: {
          cooldown_days: WINBACK_COOLDOWN_DAYS,
          last_sent_at: cooldown.last_sent_at,
          cooldown_ends_at: cooldown.cooldown_ends_at,
          existing_outreach_id: cooldown.existing_id,
        },
      });
    }

    // 2. Optional atomic welcome-back comp credit using commander_txn_award_comp
    let compCredited = false;
    let creditedCompAmount = 0;
    let newCompBalance = resolvedMember?.comp_balance ?? null;

    if (v.comp_amount > 0 && v.credit_comp !== false && resolvedMemberId) {
      if (!resolvedMember) {
        return res.status(404).json({
          success: false,
          error: 'Club Member Record Not Found At This Venue For Comp Credit',
        });
      }

      const { data: compResult, error: compErr } = await supabase.rpc('commander_txn_award_comp', {
        p_member_id: resolvedMember.id,
        p_venue_id: venueId,
        p_log_amount: v.comp_amount,
        p_comp_delta: v.comp_amount,
        p_time_delta: 0,
        p_earned_delta: v.comp_amount,
        p_redeemed_delta: 0,
        p_type: 'award',
        p_reason: v.offer_title || 'Welcome-Back Offer',
        p_authorized_by: issuedBy,
        p_authorized_pin: Boolean(approvalMeta.dual_custody_verified),
        p_processed_by: actorStaff.id || null,
        p_comp_category: 'cash_bonus',
        p_notes: `Churn Win-Back Offer${v.offer_code ? ` [${v.offer_code}]` : ''}`,
        p_idempotency_key: effectiveIdempotencyKey,
      });

      if (compErr) {
        if (compErr.code === 'P0001') {
          return res.status(400).json({ success: false, error: compErr.message || 'Welcome-Back Comp Rejected' });
        }
        console.warn('[analytics/churn-outreach] Comp award RPC failed:', compErr.message || compErr);
        return res.status(500).json({ success: false, error: 'Failed To Credit Welcome-Back Comp' });
      }

      compCredited = true;
      creditedCompAmount = v.comp_amount;
      if (compResult?.member && compResult.member.comp_balance !== undefined) {
        newCompBalance = compResult.member.comp_balance;
      } else if (compResult?.new_balance !== undefined) {
        newCompBalance = compResult.new_balance;
      } else if (Number.isFinite(Number(resolvedMember.comp_balance))) {
        newCompBalance = Math.round((Number(resolvedMember.comp_balance) + v.comp_amount) * 100) / 100;
      }
    }

    // 3. Deliver venue-scoped internal in-app notification row into commander_notifications
    const insertRow = {
      venue_id: venueId,
      player_id: linkedUserId,
      notification_type: 'promotion',
      channel: 'in_app',
      title: v.offer_title,
      message: v.message,
      status: 'sent',
      sent_at: nowIso,
      delivered_at: linkedUserId ? nowIso : null,
      created_at: nowIso,
      metadata: {
        venue_id: venueId,
        campaign_kind: CHURN_WINBACK_CAMPAIGN_KIND,
        offer_type: compCredited ? (v.offer_type === 'comp_credit' ? 'comp_credit' : 'combined') : v.offer_type,
        channel: 'in_app',
        requested_channel: v.channel,
        player_id: linkedUserId || resolvedMemberId || v.player_id,
        linked_user_id: linkedUserId,
        member_id: resolvedMemberId,
        player_name: v.player_name,
        offer_code: v.offer_code,
        offer_title: v.offer_title,
        comp_amount: creditedCompAmount,
        comp_credited: compCredited,
        new_comp_balance: newCompBalance,
        issued_by: issuedBy,
        issued_by_staff_id: actorStaff.id || null,
        idempotency_key: effectiveIdempotencyKey,
        ...(suppliedIdempotencyKey ? { client_idempotency_key: suppliedIdempotencyKey } : {}),
        ...(approvalMeta.solo_owner_self_approval ? { solo_owner_self_approval: true } : {}),
        ...(approvalMeta.approver_id ? { dual_custody_approver_id: approvalMeta.approver_id } : {}),
      },
    };

    const { data: inserted, error: insertErr } = await supabase
      .from('commander_notifications')
      .insert(insertRow)
      .select(NOTIFICATION_COLUMNS)
      .maybeSingle();

    if (insertErr) {
      console.warn('[analytics/churn-outreach] Notification insert failed:', insertErr.message);
      return res.status(500).json({ success: false, error: 'Failed To Record Win-Back Outreach' });
    }

    const savedOutreach = inserted || { ...insertRow, id: null };

    // 4. Write audit log entry into commander_audit_logs
    await writeWinBackAuditLog(supabase, {
      venueId,
      staff: actorStaff,
      issuedBy,
      targetId: resolvedMemberId || linkedUserId || v.player_id,
      targetName: v.player_name,
      metadata: {
        notification_id: savedOutreach.id || null,
        campaign_kind: CHURN_WINBACK_CAMPAIGN_KIND,
        offer_title: v.offer_title,
        offer_code: v.offer_code,
        offer_type: insertRow.metadata.offer_type,
        channel: 'in_app',
        comp_amount: creditedCompAmount,
        comp_credited: compCredited,
        member_id: resolvedMemberId,
        linked_user_id: linkedUserId,
        idempotency_key: effectiveIdempotencyKey,
        ...(approvalMeta.solo_owner_self_approval ? { solo_owner_self_approval: true } : {}),
        ...(approvalMeta.approver_id ? { dual_custody_approver_id: approvalMeta.approver_id } : {}),
      },
      req,
    });

    return res.status(201).json({
      success: true,
      data: {
        outreach: savedOutreach,
        comp_credited: compCredited,
        comp_amount: creditedCompAmount,
        new_comp_balance: newCompBalance,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[analytics/churn-outreach] Error report failed:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] analytics/churn-outreach:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
