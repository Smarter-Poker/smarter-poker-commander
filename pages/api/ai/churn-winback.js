/**
 * Manager-Approved Churn Win-Back Offer API
 * POST /api/commander/ai/churn-winback
 *
 * Auth: STAFF (`guardStaff` + `MANAGER_ROLES` owner/manager/admin ONLY + strict venue ownership).
 * Body: { venue_id, member_id, comp_amount, message, channels }
 *
 * Safeguards:
 * - Validates comp_amount in [0, 500].
 * - Refuses 403 if member is banned, suspended, or actively self-excluded
 *   (checks commander_members status/notes AND commander_self_exclusions by player_id & member_id).
 * - Deterministic same-day idempotency key (`winback:<venueId>:<memberId>:<businessDate>`)
 *   prevents accidental double-issue on the same business day.
 * - Awards bonus comp via `commander_txn_award_comp` when comp_amount > 0.
 * - Writes `commander_notifications` using resolved `commander_members.user_id` (never member UUID in profiles FK).
 * - Dispatches across opted-in channels respecting SMS suppression & durable rate limits.
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { businessDateKey, businessDayRange } from '../../../src/lib/commander/businessDate';
import {
  beginPromoIdempotency,
  normalizeIdempotencyUuid,
  readIdempotencyKey,
} from '../../../src/lib/commander/promotionCompliance';
import { claimFloorReceipt, settleFloorReceipt } from '../../../src/lib/commander/floorOperationServer';
import { CHURN_WINBACK_CAMPAIGN_KIND } from '../../../src/lib/commander/churnOutreach';
import {
  checkPlayerSelfExclusion,
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { normalizePhoneNumber } from '../../../src/lib/commander/notifications';
import { sendSMS as sendProviderSMS, isSmsConfigured, smsPurposeBlockReason } from '../../../src/lib/commander/sms';
import { isSmsNumberSuppressed } from '../../../src/lib/commander/smsSafety';
import { isWebPushConfigured, sendWebPushToPlayer } from '../../../src/lib/commander/webPushSender';
import { sendCommanderEmail, emailConfigured } from '../../../src/lib/commander/emailSender';
import { escapeHtml } from '../../../src/lib/commander/reportExport';
import { noteWrite } from '../../../src/lib/commander/writeGuard';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_CHANNELS = new Set(['in_app', 'push', 'sms', 'email']);
export const MAX_WINBACK_COMP_AMOUNT = 500;
const MAX_WINBACK_MESSAGE_LENGTH = 500;

const SMS_LIMITS = Object.freeze({
  number: { endpoint: 'notifications/send:sms:number', max: 5, windowMinutes: 60, lockoutMinutes: 60 },
  room: { endpoint: 'notifications/send:sms:room', max: 60, windowMinutes: 60, lockoutMinutes: 60 },
});

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('ai/churn-winback');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function buildWinBackIdempotencyKey(venueId, memberId, businessDate) {
  return `winback:${venueId}:${memberId}:${businessDate}`;
}

async function checkSmsRateLimit(supabase, venueId, normalizedPhone) {
  const numberKey = crypto.createHash('sha256').update(`notif-sms|${normalizedPhone}`).digest('hex').slice(0, 32);
  try {
    let worstRetry = 0;
    for (const [identifier, limit] of [
      [`number:${numberKey}`, SMS_LIMITS.number],
      [`room:${venueId}`, SMS_LIMITS.room],
    ]) {
      const { data, error } = await supabase.rpc('fn_rate_limit_hit', {
        p_identifier: identifier,
        p_endpoint: limit.endpoint,
        p_max_requests: limit.max,
        p_window_minutes: limit.windowMinutes,
        p_lockout_minutes: limit.lockoutMinutes,
      });
      if (error || !data || typeof data.allowed !== 'boolean') {
        console.error('[ai/churn-winback] SMS rate limit unavailable:', error?.message || error || 'no response');
        return { ok: false, error: 'SMS Rate Limiter Unavailable' };
      }
      if (data.allowed === false) {
        worstRetry = Math.max(worstRetry, Number(data.retry_after) || limit.lockoutMinutes * 60);
      }
    }
    if (worstRetry > 0) {
      return { ok: false, error: 'SMS Rate Limit Reached For This Number Or Room' };
    }
    return { ok: true };
  } catch (err) {
    console.error('[ai/churn-winback] SMS rate limit exception:', err?.message || err);
    return { ok: false, error: 'SMS Rate Limiter Unavailable' };
  }
}

async function checkDirectMemberExclusion(supabase, venueId, memberId) {
  const { data: rows, error } = await supabase
    .from('commander_self_exclusions')
    .select('id, member_id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
    .eq('member_id', memberId)
    .is('lifted_at', null)
    .limit(10);
  if (error) {
    console.warn('[ai/churn-winback] member self-exclusion lookup warning:', error.message || error);
    return { excluded: false, unavailable: true };
  }
  const nowMs = Date.now();
  for (const row of rows || []) {
    if (!exclusionAppliesToVenue(row, venueId)) continue;
    const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
    if (verdict.excluded) return verdict;
  }
  return { excluded: false, unavailable: false };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  let idem = { active: false, handled: false, commit: async () => {}, fail: async () => {} };
  let dayLock = { active: false, settled: false, supabase: null, venueId: null, requestId: null };
  const releaseDayLockOnFailure = async () => {
    if (!dayLock.active || dayLock.settled) return;
    dayLock.settled = true;
    try {
      await settleFloorReceipt(dayLock.supabase, dayLock.venueId, dayLock.requestId, { status: 'failed' });
    } catch { /* non-fatal cleanup */ }
  };
  const succeedDayLock = async () => {
    if (!dayLock.active || dayLock.settled) return;
    dayLock.settled = true;
    try {
      await settleFloorReceipt(dayLock.supabase, dayLock.venueId, dayLock.requestId, { status: 'succeeded' });
    } catch { /* non-fatal cleanup */ }
  };

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    // Manager / Owner / Admin ONLY
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Sending Churn Win-Back Offers')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const memberId = typeof body.member_id === 'string' ? body.member_id.trim() : '';
    if (!UUID_RE.test(memberId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Member ID Is Required' },
      });
    }

    const rawComp = body.comp_amount === undefined || body.comp_amount === null || body.comp_amount === ''
      ? 0
      : Number(body.comp_amount);
    if (!Number.isFinite(rawComp) || rawComp < 0 || rawComp > MAX_WINBACK_COMP_AMOUNT) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `Comp Amount Must Be Between $0 And $${MAX_WINBACK_COMP_AMOUNT}`,
        },
      });
    }
    const compAmount = Math.round(rawComp * 100) / 100;

    const trimmedMessage = typeof body.message === 'string' ? body.message.trim() : '';
    if (!trimmedMessage || trimmedMessage.length > MAX_WINBACK_MESSAGE_LENGTH) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `Win-Back Message Is Required And Must Be At Most ${MAX_WINBACK_MESSAGE_LENGTH} Characters`,
        },
      });
    }

    const rawChannels = Array.isArray(body.channels) && body.channels.length > 0
      ? body.channels
      : ['in_app'];
    const channels = [];
    for (const ch of rawChannels) {
      const clean = String(ch || '').trim().toLowerCase();
      if (!VALID_CHANNELS.has(clean)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: `Invalid Delivery Channel: ${clean || 'Unknown'}` },
        });
      }
      if (!channels.includes(clean)) channels.push(clean);
    }

    const supabase = getSupabase();

    // 1. Load member and enforce strict venue ownership
    const { data: member, error: memberErr } = await supabase
      .from('commander_members')
      .select('id, venue_id, user_id, first_name, last_name, phone, email, comp_balance, membership_status, notes')
      .eq('id', memberId)
      .maybeSingle();

    if (memberErr) {
      console.error('[ai/churn-winback] member lookup failed:', memberErr.message || memberErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Member Record' },
      });
    }
    if (!member) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Member Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, member, 'Member')) return;

    // 2. Responsible Gaming & Banned Member Enforcement (fail-closed)
    const memberStatus = String(member.membership_status || 'active').trim().toLowerCase();
    if (memberStatus === 'banned' || memberStatus === 'self_excluded' || memberStatus === 'suspended') {
      return res.status(403).json({
        success: false,
        error: {
          code: 'MEMBER_EXCLUDED_OR_BANNED',
          message: 'Cannot Send A Win-Back Offer To A Banned, Suspended, Or Self-Excluded Member',
        },
      });
    }
    if (evaluateMemberExclusionRecord({ member }).excluded) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'SELF_EXCLUDED',
          message: 'Member Has An Active Self-Exclusion And Cannot Receive Win-Back Offers',
        },
      });
    }

    const [playerExcl, memberExcl] = await Promise.all([
      checkPlayerSelfExclusion(supabase, {
        venueId,
        playerId: member.user_id || null,
        memberId: member.id,
        playerPhone: member.phone || null,
        playerEmail: member.email || null,
      }),
      checkDirectMemberExclusion(supabase, venueId, member.id),
    ]);

    if (playerExcl.unavailable || memberExcl.unavailable) {
      return res.status(503).json({
        success: false,
        error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
      });
    }
    if (playerExcl.excluded || memberExcl.excluded) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'SELF_EXCLUDED',
          message: 'Member Has An Active Self-Exclusion And Cannot Receive Win-Back Offers',
        },
      });
    }

    // 3. Deterministic same-day idempotency + atomic floor receipt claim BEFORE dispatch
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const nowDate = new Date();
    const businessDate = businessDateKey(nowDate, timeZone, rolloverHour);
    const dayRange = businessDayRange(businessDate, timeZone, rolloverHour);
    const dayStartIso = dayRange?.start || new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const idempotencyKey = buildWinBackIdempotencyKey(venueId, member.id, businessDate);

    // If caller sent an explicit Idempotency-Key header/body, claim or replay before history check
    const callerIdemKey = readIdempotencyKey(req);
    if (callerIdemKey) {
      idem = await beginPromoIdempotency(supabase, req, res, {
        venueId,
        operation: 'churn_winback',
        intent: {
          member_id: member.id,
          business_date: businessDate,
          comp_amount: compAmount,
          channels,
        },
      });
      if (idem.handled) return;
    }

    const [priorCompRes, priorActRes] = await Promise.all([
      supabase
        .from('commander_member_comp_log')
        .select('id, amount, created_at')
        .eq('venue_id', venueId)
        .eq('member_id', member.id)
        .eq('idempotency_key', idempotencyKey)
        .limit(1),
      supabase
        .from('commander_activity_log')
        .select('id, created_at, metadata')
        .eq('venue_id', venueId)
        .eq('member_id', member.id)
        .eq('event_type', 'win_back_outreach')
        .gte('created_at', dayStartIso)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);

    if (priorCompRes.error || priorActRes.error) {
      await idem.fail();
      console.error('[ai/churn-winback] idempotency check failed:', (priorCompRes.error || priorActRes.error)?.message);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Verify Same-Day Win-Back History' },
      });
    }

    const alreadyInCompLog = Array.isArray(priorCompRes.data) && priorCompRes.data.length > 0;
    const alreadyInActivity = (priorActRes.data || []).some(
      (row) => row?.metadata && String(row.metadata.idempotency_key || '') === idempotencyKey
    );

    if (alreadyInCompLog || alreadyInActivity) {
      await idem.fail();
      return res.status(409).json({
        success: false,
        code: 'ALREADY_SENT_TODAY',
        idempotency_key: idempotencyKey,
        error: {
          code: 'ALREADY_SENT_TODAY',
          message: 'A Win-Back Offer Was Already Sent To This Member Today',
        },
      });
    }

    // Claim atomic receipt lock BEFORE comp award and BEFORE external SMS/email dispatch
    // so concurrent $0 comp win-back requests can never double-send.
    if (!callerIdemKey) {
      idem = await beginPromoIdempotency(
        supabase,
        { headers: { 'idempotency-key': idempotencyKey }, body: {} },
        res,
        {
          venueId,
          operation: 'churn_winback',
          intent: {
            member_id: member.id,
            business_date: businessDate,
          },
        }
      );
      if (idem.handled) return;
    } else {
      const dayLockRequestId = normalizeIdempotencyUuid(idempotencyKey, 'churn_winback_day');
      if (dayLockRequestId) {
        try {
          const dayClaim = await claimFloorReceipt(
            supabase,
            venueId,
            dayLockRequestId,
            'churn_winback_day',
            { member_id: member.id, business_date: businessDate }
          );
          if (dayClaim.state === 'claimed') {
            dayLock = { active: true, settled: false, supabase, venueId, requestId: dayLockRequestId };
          } else {
            await idem.fail();
            const isPending = dayClaim.state === 'pending';
            return res.status(409).json({
              success: false,
              code: isPending ? 'REQUEST_IN_PROGRESS' : 'ALREADY_SENT_TODAY',
              idempotency_key: idempotencyKey,
              error: {
                code: isPending ? 'REQUEST_IN_PROGRESS' : 'ALREADY_SENT_TODAY',
                message: isPending
                  ? 'A Win-Back Offer For This Member Is Already Being Sent. Refresh In A Moment.'
                  : 'A Win-Back Offer Was Already Sent To This Member Today',
              },
            });
          }
        } catch (lockErr) {
          const lockCode = String(lockErr?.code || '');
          const lockMsg = String(lockErr?.message || '').toLowerCase();
          const missingTable = lockCode === '42P01' || lockCode === 'PGRST205' || lockMsg.includes('does not exist');
          if (!missingTable) {
            await idem.fail();
            throw lockErr;
          }
        }
      }
    }

    // 4. Issue bonus comp via authoritative ledger RPC when comp_amount > 0
    const authorizerName = staff.display_name || staff.role || 'Manager';
    let newCompBalance = Number(member.comp_balance || 0);
    if (compAmount > 0) {
      const { data: compResult, error: compErr } = await supabase.rpc('commander_txn_award_comp', {
        p_member_id: member.id,
        p_venue_id: venueId,
        p_log_amount: compAmount,
        p_comp_delta: compAmount,
        p_time_delta: 0,
        p_earned_delta: compAmount,
        p_redeemed_delta: 0,
        p_type: 'award',
        p_reason: 'Churn Win-Back Offer',
        p_authorized_by: authorizerName,
        p_authorized_pin: false,
        p_processed_by: staff.id,
        p_comp_category: 'cash_bonus',
        p_notes: `Manager-Approved Churn Win-Back (${businessDate})`,
        p_idempotency_key: idempotencyKey,
      });

      if (compErr) {
        await idem.fail();
        await releaseDayLockOnFailure();
        if (compErr.code === 'P0001') {
          return res.status(400).json({
            success: false,
            error: { code: 'COMP_REJECTED', message: compErr.message || 'Comp Award Rejected' },
          });
        }
        console.error('[ai/churn-winback] comp RPC failed:', compErr.message || compErr);
        return res.status(500).json({
          success: false,
          error: { code: 'COMP_ERROR', message: 'Failed To Issue Win-Back Comp Credit' },
        });
      }

      if (compResult?.replayed === true) {
        await idem.fail();
        await releaseDayLockOnFailure();
        return res.status(409).json({
          success: false,
          code: 'ALREADY_SENT_TODAY',
          replayed: true,
          idempotency_key: idempotencyKey,
          error: {
            code: 'ALREADY_SENT_TODAY',
            message: 'A Win-Back Offer Was Already Sent To This Member Today',
          },
        });
      }

      if (compResult?.member?.comp_balance !== undefined && compResult?.member?.comp_balance !== null) {
        newCompBalance = Number(compResult.member.comp_balance);
      } else {
        newCompBalance = Math.round((newCompBalance + compAmount) * 100) / 100;
      }
    }

    // 5. Read player notification opt-out preferences and profile contact fallback (when linked)
    const resolvedPlayerId = member.user_id && UUID_RE.test(String(member.user_id))
      ? String(member.user_id)
      : null;
    let notifPrefs = null;
    let contactPhone = member.phone || null;
    let contactEmail = member.email || null;
    if (resolvedPlayerId) {
      const [prefRes, profileRes] = await Promise.all([
        supabase
          .from('commander_player_preferences')
          .select('notification_preferences')
          .eq('venue_id', venueId)
          .eq('player_id', resolvedPlayerId)
          .maybeSingle(),
        (!contactPhone || !contactEmail)
          ? supabase
              .from('profiles')
              .select('phone, email')
              .eq('id', resolvedPlayerId)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ]);
      if (prefRes.error) {
        console.warn('[ai/churn-winback] player preferences lookup warning:', prefRes.error.message || prefRes.error);
      } else {
        notifPrefs = prefRes.data?.notification_preferences || null;
      }
      if (profileRes.error) {
        console.warn('[ai/churn-winback] profile contact fallback warning:', profileRes.error.message || profileRes.error);
      } else if (profileRes.data) {
        if (!contactPhone && profileRes.data.phone) contactPhone = profileRes.data.phone;
        if (!contactEmail && profileRes.data.email) contactEmail = profileRes.data.email;
      }
    }

    // 6. Write commander_notifications using resolved user_id & dispatch opted-in channels
    const nowIso = new Date().toISOString();
    const memberName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Club Member';
    const title = compAmount > 0 ? `Special $${compAmount.toFixed(2)} Come-Back Offer` : 'Special Come-Back Offer';
    const offerCode = compAmount > 0 ? `WINBACK${Math.round(compAmount)}` : 'WINBACK';
    const compCredited = compAmount > 0;
    const deliveries = [];
    let sentCount = 0;
    let failedCount = 0;

    for (const channel of channels) {
      // Never insert phantom player_id=null in_app rows (inflates staff unread counts)
      if (channel === 'in_app' && !resolvedPlayerId) {
        deliveries.push({
          channel: 'in_app',
          ok: false,
          status: 'failed',
          error: 'No Player Account Linked For In-App Notification',
        });
        failedCount += 1;
        continue;
      }

      const isOptedOut = Boolean(
        notifPrefs &&
        (notifPrefs[channel] === false ||
          notifPrefs[`${channel}_enabled`] === false ||
          notifPrefs.promotions === false)
      );

      const { data: notifRow, error: insErr } = await supabase
        .from('commander_notifications')
        .insert({
          venue_id: venueId,
          player_id: resolvedPlayerId,
          notification_type: 'promotion',
          channel,
          title,
          message: trimmedMessage,
          status: channel === 'in_app' && !isOptedOut ? 'sent' : 'pending',
          ...(channel === 'in_app' && !isOptedOut ? { sent_at: nowIso } : {}),
          ...(!resolvedPlayerId ? { read_at: nowIso } : {}),
          metadata: {
            source: 'churn_winback',
            campaign_kind: CHURN_WINBACK_CAMPAIGN_KIND,
            member_id: member.id,
            player_id: resolvedPlayerId || member.id,
            linked_user_id: resolvedPlayerId,
            player_name: memberName,
            offer_title: title,
            offer_code: offerCode,
            offer_type: compCredited ? 'combined' : 'in_app_offer',
            comp_amount: compAmount,
            comp_credited: compCredited,
            channel,
            issued_by: authorizerName,
            issued_by_staff_id: staff.id || null,
            idempotency_key: idempotencyKey,
            phone: contactPhone,
            email: contactEmail,
          },
        })
        .select('id, venue_id, player_id, channel, status, metadata')
        .maybeSingle();

      if (insErr || !notifRow) {
        console.warn(`[ai/churn-winback] notification insert failed (${channel}):`, insErr?.message || insErr);
        deliveries.push({ channel, ok: false, status: 'failed', error: 'Failed To Record Notification' });
        failedCount += 1;
        continue;
      }

      if (isOptedOut) {
        noteWrite(await supabase
            .from('commander_notifications')
            .update({
              status: 'failed',
              metadata: { ...(notifRow.metadata || {}), error: 'Player Opted Out Of Promotional Alerts' },
            })
            .eq('id', notifRow.id),
          'ai/churn-winback:commander_notifications.optout'
        );
        deliveries.push({ channel, ok: false, status: 'skipped', error: 'Player Opted Out Of Promotional Alerts' });
        failedCount += 1;
        continue;
      }

      if (channel === 'in_app') {
        deliveries.push({ channel, ok: true, status: 'sent', notification_id: notifRow.id });
        sentCount += 1;
        continue;
      }

      if (channel === 'push') {
        if (!resolvedPlayerId) {
          noteWrite(await supabase
              .from('commander_notifications')
              .update({
                status: 'failed',
                metadata: { ...(notifRow.metadata || {}), error: 'Member Has No Linked Player Account For Push' },
              })
              .eq('id', notifRow.id),
            'ai/churn-winback:commander_notifications.push_unlinked'
          );
          deliveries.push({ channel, ok: false, status: 'failed', error: 'Member Has No Linked Player Account For Push' });
          failedCount += 1;
          continue;
        }
        if (!isWebPushConfigured()) {
          noteWrite(await supabase
              .from('commander_notifications')
              .update({
                status: 'pending',
                metadata: { ...(notifRow.metadata || {}), error: 'Web Push Not Configured' },
              })
              .eq('id', notifRow.id),
            'ai/churn-winback:commander_notifications.push_unconfigured'
          );
          deliveries.push({ channel, ok: false, status: 'pending', error: 'Web Push Not Configured' });
          failedCount += 1;
          continue;
        }
        const wp = await sendWebPushToPlayer(supabase, {
          venueId,
          playerId: resolvedPlayerId,
          payload: {
            title,
            body: trimmedMessage,
            tag: `churn-winback-${member.id}-${businessDate}`,
            data: { type: 'promotion', venue_id: venueId, url: '/commander/my-promos' },
          },
        });
        const ok = Number(wp?.sent || 0) > 0;
        noteWrite(await supabase
            .from('commander_notifications')
            .update(
              ok
                ? { status: 'sent', sent_at: new Date().toISOString(), metadata: { ...(notifRow.metadata || {}), web_push_sent: wp.sent } }
                : { status: 'failed', metadata: { ...(notifRow.metadata || {}), error: 'Player Has No Active Push Subscription' } }
            )
            .eq('id', notifRow.id),
          'ai/churn-winback:commander_notifications.push_result'
        );
        if (ok) {
          deliveries.push({ channel, ok: true, status: 'sent', notification_id: notifRow.id });
          sentCount += 1;
        } else {
          deliveries.push({ channel, ok: false, status: 'failed', error: 'Player Has No Active Push Subscription' });
          failedCount += 1;
        }
        continue;
      }

      if (channel === 'sms') {
        const purposeError = smsPurposeBlockReason('marketing', process.env, {preferences:notifPrefs,phone:contactPhone || notifPrefs?.phone,playerId:resolvedPlayerId,venueId});
        if (purposeError) {
          let refusing = supabase.from('commander_notifications').update({status:'failed',
            metadata:{...(notifRow.metadata || {}),error:purposeError}}).eq('id',notifRow.id).eq('status',notifRow.status);
          refusing = notifRow.metadata == null ? refusing.is('metadata',null) : refusing.eq('metadata',JSON.stringify(notifRow.metadata));
          const refused = noteWrite(await refusing.select('*').maybeSingle(),'ai/churn-winback:commander_notifications.sms_purpose');
          let current = refused.data;
          if (!current) {
            const observed = await supabase.from('commander_notifications').select('*').eq('id',notifRow.id).maybeSingle();
            current = observed.data;
          }
          const status = current?.status || 'pending';
          const ok = ['sent','delivered'].includes(status);
          deliveries.push({channel,ok,status,...(!ok ? {error:current?.metadata?.error || 'SMS State Changed Before Refusal'} : {})});
          if (ok) sentCount += 1; else failedCount += 1;
          continue;
        }
        const rawPhone = contactPhone || notifPrefs?.phone || null;
        const normalizedPhone = rawPhone ? normalizePhoneNumber(rawPhone) : null;
        if (!normalizedPhone) {
          noteWrite(await supabase
              .from('commander_notifications')
              .update({
                status: 'failed',
                metadata: { ...(notifRow.metadata || {}), error: 'No Valid Phone Number On File' },
              })
              .eq('id', notifRow.id),
            'ai/churn-winback:commander_notifications.sms_nophone'
          );
          deliveries.push({ channel, ok: false, status: 'failed', error: 'No Valid Phone Number On File' });
          failedCount += 1;
          continue;
        }
        if (await isSmsNumberSuppressed(supabase, normalizedPhone)) {
          noteWrite(await supabase
              .from('commander_notifications')
              .update({
                status: 'failed',
                metadata: { ...(notifRow.metadata || {}), error: 'Number Has Opted Out Of Text Messages' },
              })
              .eq('id', notifRow.id),
            'ai/churn-winback:commander_notifications.sms_optout'
          );
          deliveries.push({ channel, ok: false, status: 'failed', error: 'Number Has Opted Out Of Text Messages' });
          failedCount += 1;
          continue;
        }
        const rl = await checkSmsRateLimit(supabase, venueId, normalizedPhone);
        if (!rl.ok) {
          noteWrite(await supabase
              .from('commander_notifications')
              .update({
                status: 'failed',
                metadata: { ...(notifRow.metadata || {}), error: rl.error },
              })
              .eq('id', notifRow.id),
            'ai/churn-winback:commander_notifications.sms_ratelimit'
          );
          deliveries.push({ channel, ok: false, status: 'failed', error: rl.error });
          failedCount += 1;
          continue;
        }
        if (!isSmsConfigured()) {
          deliveries.push({ channel, ok: false, status: 'pending', error: 'SMS Provider Not Configured' });
          failedCount += 1;
          continue;
        }
        const attempt = crypto.randomUUID();
        const attemptMetadata = {...(notifRow.metadata || {})};
        for (const key of ['message_sid','prelude_event_id','prelude_event_at','prelude_status','prelude_reason','prelude_next_retry_at','sms_outcome','sms_unknown','error']) delete attemptMetadata[key];
        Object.assign(attemptMetadata,{attempt,sms_outcome:'pending',sms_unknown:true,sms_provider:'prelude'});
        let claiming = supabase.from('commander_notifications').update({status:'pending',metadata:attemptMetadata})
          .eq('id',notifRow.id).eq('status',notifRow.status);
        claiming = notifRow.metadata == null ? claiming.is('metadata',null) : claiming.eq('metadata',JSON.stringify(notifRow.metadata));
        const claimed = noteWrite(await claiming.select('id').maybeSingle(),'ai/churn-winback:commander_notifications.claim_sms_attempt');
        if (claimed.error || !claimed.data) {
          deliveries.push({channel,ok:false,status:'pending',error:'SMS Attempt Was Not Claimed'});
          failedCount += 1;
          continue;
        }
        const smsRes = await sendProviderSMS(normalizedPhone, trimmedMessage, { sb: supabase, correlationId: attempt, purpose: 'marketing', marketingPreferences:notifPrefs, playerId:resolvedPlayerId, venueId });
        const sent = smsRes?.success === true;
        const nextStatus = sent ? 'sent' : smsRes?.status === 'unknown' ? 'pending' : 'failed';
        const result = noteWrite(await supabase.from('commander_notifications').update({
          status:nextStatus,...(sent ? {sent_at:new Date().toISOString()} : {}),
          metadata:{...attemptMetadata,...(sent ? {message_sid:smsRes.messageId || null} : {error:smsRes?.reason || 'SMS Delivery Failed'}),
            sms_unknown:smsRes?.status === 'unknown',sms_outcome:sent ? 'sent' : smsRes?.status || 'failed'},
        }).eq('id',notifRow.id).eq('metadata->>attempt',attempt).is('metadata->>prelude_event_id',null)
          .select('id,status,metadata').maybeSingle(),'ai/churn-winback:commander_notifications.sms_result');
        let saved = result.data;
        if (!saved && !result.error) {
          const current = await supabase.from('commander_notifications').select('id,status,metadata').eq('id',notifRow.id).maybeSingle();
          saved = current.data;
        }
        const delivered = ['sent','delivered'].includes(saved?.status);
        deliveries.push({channel,ok:delivered,status:saved?.status || 'pending',notification_id:notifRow.id,
          ...(!delivered ? {error:saved?.metadata?.error || smsRes?.reason || 'SMS Outcome Unconfirmed'} : {})});
        if (delivered) sentCount += 1; else failedCount += 1;
        continue;
      }

      if (channel === 'email') {
        const toEmail = contactEmail || null;
        if (!toEmail) {
          noteWrite(await supabase
              .from('commander_notifications')
              .update({
                status: 'failed',
                metadata: { ...(notifRow.metadata || {}), error: 'No Email Address On File' },
              })
              .eq('id', notifRow.id),
            'ai/churn-winback:commander_notifications.email_none'
          );
          deliveries.push({ channel, ok: false, status: 'failed', error: 'No Email Address On File' });
          failedCount += 1;
          continue;
        }
        if (!emailConfigured()) {
          deliveries.push({ channel, ok: false, status: 'pending', error: 'Email Provider Not Configured' });
          failedCount += 1;
          continue;
        }
        const emailRes = await sendCommanderEmail({
          to: toEmail,
          subject: title,
          html: `<div style="font-family: Inter, -apple-system, sans-serif; max-width: 600px; margin: 0 auto;"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(trimmedMessage)}</p></div>`,
        });
        if (emailRes?.ok) {
          noteWrite(await supabase
              .from('commander_notifications')
              .update({
                status: 'sent',
                sent_at: new Date().toISOString(),
                metadata: { ...(notifRow.metadata || {}), resend_id: emailRes.id || null },
              })
              .eq('id', notifRow.id),
            'ai/churn-winback:commander_notifications.email_sent'
          );
          deliveries.push({ channel, ok: true, status: 'sent', notification_id: notifRow.id });
          sentCount += 1;
        } else {
          noteWrite(await supabase
              .from('commander_notifications')
              .update({
                status: 'failed',
                metadata: { ...(notifRow.metadata || {}), error: emailRes?.error || 'Email Delivery Failed' },
              })
              .eq('id', notifRow.id),
            'ai/churn-winback:commander_notifications.email_failed'
          );
          deliveries.push({ channel, ok: false, status: 'failed', error: emailRes?.error || 'Email Delivery Failed' });
          failedCount += 1;
        }
      }
    }

    // 7. Record activity & closed-loop 14-day attribution log (only when delivered or comp credited)
    if (sentCount > 0 || compAmount > 0) {
      noteWrite(await supabase.from('commander_activity_log').insert({
          venue_id: venueId,
          member_id: member.id,
          event_type: 'win_back_outreach',
          message: compAmount > 0
            ? `Win-Back Offer ($${compAmount.toFixed(2)}) Sent To ${memberName}`
            : `Win-Back Offer Sent To ${memberName}`,
          detail: `Channels: ${channels.join(', ').toUpperCase()}`,
          actor_id: staff.id || null,
          actor_name: authorizerName,
          metadata: {
            player_id: resolvedPlayerId,
            idempotency_key: idempotencyKey,
            comp_amount: compAmount,
            channels,
          },
        }),
        'ai/churn-winback:commander_activity_log.insert'
      );

      noteWrite(await supabase.from('commander_notification_log').insert({
          user_id: resolvedPlayerId,
          notification_type: 'churn_winback',
          channel: channels[0] || 'in_app',
          title,
          body: trimmedMessage,
          status: sentCount > 0 ? 'sent' : 'failed',
          sent_at: nowIso,
          created_at: nowIso,
          metadata: {
            venue_id: venueId,
            player_id: resolvedPlayerId || member.id,
            member_id: member.id,
            player_name: memberName,
            offer_code: offerCode,
            offer_title: title,
            comp_amount: compAmount,
            comp_credited: compCredited,
            idempotency_key: idempotencyKey,
            issued_by: authorizerName,
            issued_by_staff_id: staff.id || null,
          },
        }),
        'ai/churn-winback:commander_notification_log.insert'
      );
    }

    const responseBody = {
      success: true,
      data: {
        member_id: member.id,
        player_id: resolvedPlayerId,
        player_name: memberName,
        offer_code: offerCode,
        comp_amount: compAmount,
        comp_credited: compCredited,
        new_comp_balance: newCompBalance,
        idempotency_key: idempotencyKey,
        business_date: businessDate,
        deliveries,
        sent_count: sentCount,
        failed_count: failedCount,
      },
      message: sentCount === 0 && compAmount === 0
        ? `No Delivery Channel Succeeded For ${memberName}`
        : compAmount > 0
          ? `Sent $${compAmount.toFixed(2)} Win-Back Offer To ${memberName}`
          : `Sent Win-Back Offer To ${memberName}`,
    };

    if (sentCount > 0 || compAmount > 0) {
      await idem.commit(201, responseBody);
      await succeedDayLock();
    } else {
      await idem.fail();
      await releaseDayLockOnFailure();
    }

    return res.status(201).json(responseBody);
  } catch (err) {
    await idem.fail().catch(() => {});
    await releaseDayLockOnFailure();
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[ai/churn-winback] error reporter failed:', _loggingErr?.message || _loggingErr); }
    console.error('[ai/churn-winback] unhandled error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
