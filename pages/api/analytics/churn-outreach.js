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
import {
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { checkRgSuppression } from '../../../src/lib/commander/rgSuppression';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';
import {
  CHURN_WINBACK_CAMPAIGN_KIND,
  WINBACK_COOLDOWN_DAYS,
  computeReturnAttribution,
  findRecentOutreachForMember,
  isChurnWinbackRow,
  validateWinBackOutreachPayload,
} from '../../../src/lib/commander/churnOutreach';

const ROW_CAP = 50000;
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
    const check = validateWinBackOutreachPayload(req.body);
    if (!check.ok) {
      return res.status(400).json({ success: false, error: check.error });
    }

    const v = check.value;
    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const issuedBy = String(staff.display_name || staff.name || staff.role || 'Manager').trim();

    const { resolvedMember, resolvedMemberId, linkedUserId } = await resolveTargetMemberAndProfile(
      supabase,
      venueId,
      v
    );

    // 0. Fail-closed Privacy Tombstone & Responsible Gaming Suppression Gate
    if (resolvedMember && isLawfullyErasedMember(resolvedMember)) {
      return res.status(403).json({
        success: false,
        error: 'Cannot Send Win-Back Outreach To A Lawfully Erased Account',
      });
    }
    const exclusion = await checkPlayerSelfExclusion(supabase, {
      venueId,
      memberId: resolvedMemberId || null,
      playerId: linkedUserId || v.player_id || null,
      playerPhone: resolvedMember?.phone || null,
      playerEmail: resolvedMember?.email || null,
    });
    if (!exclusion || exclusion.unavailable) {
      return res.status(503).json({
        success: false,
        error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      });
    }
    if (exclusion.excluded) {
      return res.status(403).json({
        success: false,
        error: 'Win-Back Outreach Blocked By Active Responsible Gaming Self-Exclusion',
      });
    }
    if (resolvedMember && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(resolvedMember.id || ''))) {
      const normalizedMemberForRg = {
        user_id: null,
        notes: null,
        membership_status: 'active',
        ...resolvedMember,
      };
      const rgVerdict = await checkRgSuppression(supabase, {
        venueId,
        memberId: resolvedMember.id,
        member: normalizedMemberForRg,
      });
      if (rgVerdict.suppressed) {
        return res.status(403).json({
          success: false,
          error: 'Win-Back Outreach Suppressed By Player Responsible Gaming Controls',
        });
      }
    }

    // 1. Enforce 7-day duplicate-outreach cooldown per (venue_id, member_key)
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
      const mStatus = String(resolvedMember.membership_status || 'active').toLowerCase();
      if (mStatus === 'banned') {
        return res.status(403).json({ success: false, error: 'Member Is Banned - Cannot Issue Comps' });
      }
      if (mStatus === 'suspended') {
        return res.status(403).json({ success: false, error: 'Membership Is Suspended - Cannot Issue Comps' });
      }

      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
      const todayKey = businessDateKey(now, timeZone, rolloverHour);
      const idempotencyKey = `churn-winback:${venueId}:${resolvedMember.id}:${todayKey}`;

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
        p_authorized_pin: false,
        p_processed_by: staff.id || null,
        p_comp_category: 'cash_bonus',
        p_notes: `Churn Win-Back Offer${v.offer_code ? ` [${v.offer_code}]` : ''}`,
        p_idempotency_key: idempotencyKey,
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
        issued_by_staff_id: staff.id || null,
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
      staff,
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
