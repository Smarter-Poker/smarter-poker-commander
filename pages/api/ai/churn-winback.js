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
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import {
  checkPlayerSelfExclusion,
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { normalizePhoneNumber, isSmsConfigured } from '../../../src/lib/commander/notifications';
import { sendSMS as twilioSendSMS, isTwilioConfigured } from '../../../src/lib/commander/twilio';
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

    // 3. Deterministic same-day idempotency check (`winback:<venueId>:<memberId>:<businessDate>`)
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const businessDate = businessDateKey(new Date(), timeZone, rolloverHour);
    const idempotencyKey = buildWinBackIdempotencyKey(venueId, member.id, businessDate);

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
        .limit(50),
    ]);

    if (priorCompRes.error || priorActRes.error) {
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

    // 5. Read player notification opt-out preferences (when linked)
    const resolvedPlayerId = member.user_id && UUID_RE.test(String(member.user_id))
      ? String(member.user_id)
      : null;
    let notifPrefs = null;
    if (resolvedPlayerId) {
      const { data: prefRow, error: prefErr } = await supabase
        .from('commander_player_preferences')
        .select('notification_preferences')
        .eq('venue_id', venueId)
        .eq('player_id', resolvedPlayerId)
        .maybeSingle();
      if (prefErr) {
        console.warn('[ai/churn-winback] player preferences lookup warning:', prefErr.message || prefErr);
      } else {
        notifPrefs = prefRow?.notification_preferences || null;
      }
    }

    // 6. Write commander_notifications using resolved user_id & dispatch opted-in channels
    const nowIso = new Date().toISOString();
    const memberName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Club Member';
    const title = compAmount > 0 ? `Special $${compAmount.toFixed(2)} Come-Back Offer` : 'Special Come-Back Offer';
    const deliveries = [];
    let sentCount = 0;
    let failedCount = 0;

    for (const channel of channels) {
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
          metadata: {
            source: 'churn_winback',
            member_id: member.id,
            idempotency_key: idempotencyKey,
            comp_amount: compAmount,
            phone: member.phone || null,
            email: member.email || null,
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
        const rawPhone = member.phone || notifPrefs?.phone || null;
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
        if (!isSmsConfigured() && !isTwilioConfigured()) {
          deliveries.push({ channel, ok: false, status: 'pending', error: 'SMS Provider Not Configured' });
          failedCount += 1;
          continue;
        }
        const smsRes = await twilioSendSMS(normalizedPhone, trimmedMessage);
        if (smsRes?.success) {
          noteWrite(await supabase
              .from('commander_notifications')
              .update({
                status: 'sent',
                sent_at: new Date().toISOString(),
                metadata: { ...(notifRow.metadata || {}), message_sid: smsRes.messageId || null },
              })
              .eq('id', notifRow.id),
            'ai/churn-winback:commander_notifications.sms_sent'
          );
          deliveries.push({ channel, ok: true, status: 'sent', notification_id: notifRow.id });
          sentCount += 1;
        } else {
          noteWrite(await supabase
              .from('commander_notifications')
              .update({
                status: 'failed',
                metadata: { ...(notifRow.metadata || {}), error: smsRes?.reason || 'SMS Delivery Failed' },
              })
              .eq('id', notifRow.id),
            'ai/churn-winback:commander_notifications.sms_failed'
          );
          deliveries.push({ channel, ok: false, status: 'failed', error: smsRes?.reason || 'SMS Delivery Failed' });
          failedCount += 1;
        }
        continue;
      }

      if (channel === 'email') {
        const toEmail = member.email || null;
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

    // 7. Record activity & closed-loop 14-day attribution log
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
          offer_code: compAmount > 0 ? `WINBACK${Math.round(compAmount)}` : 'WINBACK',
          offer_title: title,
          comp_amount: compAmount,
          idempotency_key: idempotencyKey,
          issued_by: authorizerName,
          issued_by_staff_id: staff.id || null,
        },
      }),
      'ai/churn-winback:commander_notification_log.insert'
    );

    return res.status(201).json({
      success: true,
      data: {
        member_id: member.id,
        player_id: resolvedPlayerId,
        player_name: memberName,
        comp_amount: compAmount,
        new_comp_balance: newCompBalance,
        idempotency_key: idempotencyKey,
        business_date: businessDate,
        deliveries,
        sent_count: sentCount,
        failed_count: failedCount,
      },
      message: compAmount > 0
        ? `Sent $${compAmount.toFixed(2)} Win-Back Offer To ${memberName}`
        : `Sent Win-Back Offer To ${memberName}`,
    });
  } catch (err) {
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
