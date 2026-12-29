import { callWindowMinutes, nextCallTimestamp, deadlineElapsed, matchWaitlistVersion, waitlistChanged } from '../../../../src/lib/commander/waitlistDeadline';
/**
 * Commander Call Player API - POST /api/commander/waitlist/:id/call [Staff]
 * Call or re-call a player from the waitlist
 * Reference: API_REFERENCE.md - Waitlist section
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff, signWaitlistSelfToken } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, hasPermission, WAITLIST_FLOOR_KEYS } from '../../../../src/lib/commander/roleGuard';
import { logAction, AuditActions } from '../../../../src/lib/commander/audit';
import { sendWebPushToPlayer } from '../../../../src/lib/commander/webPushSender';
import { deliverSeatCallWebPushFirst } from '../../../../src/lib/commander/actionableSeatCall';
import { recordSeatSms } from '../../../../src/lib/commander/waitlistCallDelivery';
import { loadVenueSettings } from '../../../../src/lib/commander/venueSettings';
import { readRoomGameCatalog, roomGameTitle } from '../../../../src/lib/commander/roomGameNames';
import { planSeatCallNotifications } from '../../../../src/lib/commander/seatCallNotify';
import { signSeatReadyPassToken, resolveReceiptPublicOrigin } from '../../../../src/lib/commander/receiptVerification';
import {
  dispatchWalletPassLiveNotifications,
  loadWalletRegistrationsForPush,
} from '../../../../src/lib/commander/walletLivePush';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/[id]/call');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// OneSignal Push Notification Integration
async function sendOneSignalPush(userId, title, message, data = {}) {
  const appId = process.env.ONESIGNAL_APP_ID;
  const apiKey = process.env.ONESIGNAL_REST_API_KEY;

  if (!appId || !apiKey) {
    return { success: false, error: 'OneSignal not configured' };
  }

  try {
    const response = await fetch('https://onesignal.com/api/v1/notifications', {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        app_id: appId,
        include_external_user_ids: [userId],
        headings: { en: title },
        contents: { en: message },
        data: data,
        ios_badgeType: 'Increase',
        ios_badgeCount: 1
      })
    });

    const result = await response.json().catch(() => ({}));
    if (response.ok && !result.errors) {
      return { success: true, id: result.id };
    }
    console.warn('OneSignal error:', result);
    return { success: false, error: result.errors?.[0] || `Push Failed (${response.status})` };
  } catch (error) {
    console.warn('OneSignal push error:', error);
    return { success: false, error: error.message };
  }
}

// Auth: STAFF_WRITE - requires staff write access
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = await guardWriteStaff(req, res); if (!_g) return;

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }
    // 2026-12-10 route audit (CMD-F): calling a player stopped at a staff
    // session. Senders: the waitlist desk (Manage Waitlist) and Open Game
    // (Manage Games).
    if (denyUnlessAnyPermission(res, _g, WAITLIST_FLOOR_KEYS, 'Calling A Player')) return;
    // Free text to a player's phone is a notification in the room's name, so
    // it needs what /notifications/send needs. No screen sends `message`; the
    // standard seat-ready wording needs nothing more than the call itself.
    const rawMessage = req.body ? req.body.message : undefined;
    if (rawMessage !== undefined && rawMessage !== null && rawMessage !== '') {
      if (typeof rawMessage !== 'string' || rawMessage.length > 320) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Message Must Be Text Of 320 Characters Or Fewer' }
        });
      }
      if (!hasPermission(_g, 'send_notifications')) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'A Custom Message Needs The Send Notifications Permission' }
        });
      }
    }

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Waitlist Entry ID Required' }
      });
    }

    try {
      const staff = _g;
      const { notify_sms = true, notify_push = true, table_number } = req.body || {};
      const message = typeof rawMessage === 'string' && rawMessage.trim() ? rawMessage.trim() : '';
      const parsedTableNum = (table_number !== undefined && table_number !== null && String(table_number).trim() !== '')
        ? parseInt(table_number, 10)
        : null;
      const resolvedTableNumber = Number.isInteger(parsedTableNum) && parsedTableNum > 0
        ? parsedTableNum
        : (typeof table_number === 'string' && table_number.trim() ? table_number.trim() : null);

      // Verify entry exists
      const { data: entry, error: fetchError } = await getSupabase()
        .from('commander_waitlist')
        .select(`
          *,
          poker_venues (
            id,
            name,
            auto_text_enabled
          )
        `)
        .eq('id', id)
        .maybeSingle();

      if (fetchError || !entry) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' }
        });
      }

      // Fail-closed venue ownership verification
      if (denyCrossVenue(res, staff, entry, 'Waitlist Entry')) return;

      // P0-8: Allow calling both 'waiting' AND re-calling already 'called' players
      if (!['waiting', 'called'].includes(entry.status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Entry Is Not Eligible To Be Called' }
        });
      }

      if (deadlineElapsed(entry)) return waitlistChanged(res);

      if (req.body?.expected_status === 'waiting' && entry.status !== 'waiting') return waitlistChanged(res);
      const isRecall = entry.status === 'called';
      const nextCallCount = (entry.call_count || 0) + 1;
      const now = nextCallTimestamp(entry);

      // Update entry status to called, increment call_count, and clear stale push/failover timestamps on re-call
      const { data: updatedEntry, error: updateError } = await matchWaitlistVersion(getSupabase()
        .from('commander_waitlist')
        .update({
          status: 'called',
          call_count: nextCallCount,
          last_called_at: now,
          webpush_ack_at: null,
          webpush_action: null,
          sms_failover_due_at: null,
          sms_failover_sent_at: null,
        })
        .eq('id', id).eq('venue_id', entry.venue_id), entry)
        .select()
        .maybeSingle();
      if (updateError?.message === 'WAITLIST_DEADLINE_ELAPSED' || (!updateError && !updatedEntry)) return waitlistChanged(res);

      if (updateError) {
        console.warn('Commander waitlist call update error:', updateError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Entry' }
        });
      }

      const data = await deliverClaimedSeatCall({
        entry, updatedEntry, staff, req, notify_sms, notify_push, message, resolvedTableNumber, now, nextCallCount, isRecall, id,
      });
      return res.status(200).json({ success: true, data });
    } catch (error) {
      try { reportApiError(error, req); } catch (loggingError) { console.warn('Waitlist Call Reporting Failed:', loggingError?.message); }
      console.warn('Commander waitlist call API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
  }
}

// Both the desk and an interest launch notify only after their seat-call claim commits.
export async function deliverClaimedSeatCall({ entry, updatedEntry, staff, req, notify_sms = true, notify_push = true,
  message = '', resolvedTableNumber, now, nextCallCount, isRecall = false, id }) {
  // Lookup venue call timeout + WebPush-first failover settings (non-blocking)
  let timeoutMinutes = 5;
  let callVenueSettings = null;
  try {
    const { data: venueSettings, error: settingsErr } = await getSupabase()
      .from('commander_venue_settings')
      .select('call_timeout_minutes,webpush_first_failover_seconds,desk_customization')
      .eq('venue_id', entry.venue_id)
      .maybeSingle();
    if (settingsErr) {
      console.warn('Waitlist call timeout lookup warning:', settingsErr?.message || settingsErr);
    } else {
      callVenueSettings = venueSettings || null;
      if (venueSettings?.call_timeout_minutes && Number(venueSettings.call_timeout_minutes) > 0) {
        timeoutMinutes = Number(venueSettings.call_timeout_minutes);
      }
    }
  } catch { /* fallback to default */ }

  timeoutMinutes = callWindowMinutes(updatedEntry, timeoutMinutes);

  const venueName = entry.poker_venues?.name || 'The Venue';
  // Settings: SMS on/off, cooldown and template; push on/off (D-8).
  // entry is the row as it was BEFORE this call, so last_called_at is the
  // previous call and drives the cooldown.
  const plan = planSeatCallNotifications({
    settings: await loadVenueSettings(entry.venue_id, getSupabase()),
    entry,
    venueName,
    timeoutMinutes,
    requestSms: notify_sms !== false,
    requestPush: notify_push !== false,
  });

  // Send notifications (honoring table_number when calling from Open Cash Game or Desk)
  const notifications = [];
  const tablePhrase = resolvedTableNumber !== null ? ` At Table ${resolvedTableNumber}` : '';
  // The room's own name for the game ("PLO 2/5/10"), as the desk and the board show it.
  const gameTitle = roomGameTitle(await readRoomGameCatalog(getSupabase(), entry.venue_id), entry.game_type, entry.stakes);
  const notificationMessage = message ||
    `${isRecall ? 'Reminder: ' : ''}Your Seat Is Ready${tablePhrase} At ${venueName} For ${gameTitle}. Please Check In Within ${timeoutMinutes} Minutes.`;

  let selfToken = '';
  try {
    selfToken = signWaitlistSelfToken(entry.id);
  } catch { /* non-fatal when signing secret unset in unit mocks */ }

  let seatReadyPass = null;
  try {
    const srToken = signSeatReadyPassToken({
      waitlistId: entry.id,
      venueId: entry.venue_id,
      tableNumber: Number(resolvedTableNumber || 0),
      ttlSeconds: 900,
    });
    const origin = resolveReceiptPublicOrigin();
    seatReadyPass = {
      token: srToken,
      url: `${origin}/commander/waitlist/status/${encodeURIComponent(String(entry.id))}?k=${encodeURIComponent(selfToken)}&seat_ready=${encodeURIComponent(srToken)}`,
      expires_at: new Date(Date.now() + 900_000).toISOString(),
    };
  } catch { /* non-fatal when signing secret unset in unit mocks */ }

  const smsPassSuffix = !message && seatReadyPass?.url ? ` Express Pass: ${seatReadyPass.url}` : '';
  const smsMessage = message || `${isRecall ? 'Reminder: ' : ''}${plan.smsBody}${tablePhrase ? ` (${tablePhrase.trim()})` : ''}${smsPassSuffix}`;
  const statusRelativeUrl = seatReadyPass?.token
    ? `/commander/waitlist/status/${entry.id}?k=${encodeURIComponent(selfToken)}&seat_ready=${encodeURIComponent(seatReadyPass.token)}`
    : `/commander/waitlist/status/${entry.id}${selfToken ? `?k=${encodeURIComponent(selfToken)}` : ''}`;

  const deliveryOutcome = await deliverSeatCallWebPushFirst(getSupabase(), {
    entry,
    updatedEntry,
    venueName,
    gameLabel: gameTitle,
    tableNumber: resolvedTableNumber,
    timeoutMinutes,
    isRecall,
    statusUrl: statusRelativeUrl,
    smsMessage,
    smsEnabled: Boolean(plan.sendSms && entry.poker_venues?.auto_text_enabled !== false),
    pushEnabled: Boolean(plan.sendPush),
    forceSms: req?.body?.force_sms === true,
    settingsRow: callVenueSettings,
    sendWebPushFn: sendWebPushToPlayer,
    sendSmsFn: (db, row, opts) => recordSeatSms(db, row, { ...opts, custom: Boolean(message) }),
  });

  const smsStatus = deliveryOutcome.smsStatus;
  const webPushSent = deliveryOutcome.webPushResult?.sent || 0;
  if (smsStatus === 'sent') notifications.push({ channel: 'sms' });

  if (entry.player_id || entry.player_phone) {
    const notificationData = {
      venue_id: entry.venue_id,
      player_id: entry.player_id || null,
      notification_type: 'called_for_seat',
      title: isRecall ? 'Seat Reminder' : 'Seat Available',
      message: notificationMessage,
      status: 'pending',
      metadata: {
        waitlist_id: entry.id,
        game_type: entry.game_type,
        stakes: entry.stakes,
        call_count: nextCallCount,
        is_recall: isRecall,
        ...(resolvedTableNumber !== null ? { table_number: resolvedTableNumber } : {})
      }
    };

    // Push notification via OneSignal
    if (plan.sendPush && entry.player_id) {
      const { data: pushNotification, error: pushError } = await getSupabase()
        .from('commander_notifications')
        .insert({
          ...notificationData,
          channel: 'push'
        })
        .select()
        .maybeSingle();

      if (!pushError && pushNotification) {
        const pushResult = await sendOneSignalPush(
          entry.player_id,
          isRecall ? 'Seat Reminder' : 'Seat Available',
          notificationMessage,
          {
            type: 'seat_ready',
            waitlist_id: entry.id,
            venue_id: entry.venue_id,
            game_type: entry.game_type,
            stakes: entry.stakes,
            call_count: nextCallCount,
            ...(resolvedTableNumber !== null ? { table_number: resolvedTableNumber } : {})
          }
        );

        if (pushResult.success) notifications.push(pushNotification);
        const { error: pushUpdErr } = await getSupabase()
          .from('commander_notifications')
          .update({
            status: pushResult.success ? 'sent' : 'failed',
            sent_at: pushResult.success ? new Date().toISOString() : null,
            metadata: {
              ...pushNotification.metadata,
              onesignal_id: pushResult.id,
              error: pushResult.error
            }
          })
          .eq('id', pushNotification.id);
        if (pushUpdErr) console.warn('Push notification status update warning:', pushUpdErr?.message || pushUpdErr);
      }
    }

    // In-app notification
    if (entry.player_id) {
      const { data: inAppNotification, error: inAppErr } = await getSupabase()
        .from('commander_notifications')
        .insert({
          ...notificationData,
          channel: 'in_app',
          status: 'sent'
        })
        .select()
        .maybeSingle();

      if (inAppErr) {
        console.warn('In-app notification insert warning:', inAppErr?.message || inAppErr);
      } else if (inAppNotification) {
        notifications.push(inAppNotification);
      }
    }
  }

  if (entry.member_id || entry.player_id) {
    try {
      const walletTarget = await loadWalletRegistrationsForPush(getSupabase(), {
        venueId: entry.venue_id,
        memberId: entry.member_id || null,
        playerId: entry.player_id || null,
      });
      if (walletTarget?.member) {
        await dispatchWalletPassLiveNotifications({
          registrations: walletTarget.registrations,
          member: walletTarget.member,
          venueId: entry.venue_id,
          reason: 'waitlist_seat_called',
        });
      }
    } catch { /* non-blocking wallet pass push */ }
  }

  // Audit log
  try {
    await logAction(AuditActions.WAITLIST_CALL, {
      venueId: staff.venue_id,
      staffId: staff.id,
      targetId: id,
      targetType: 'commander_waitlist',
      targetName: entry.player_name || 'Player',
      metadata: {
        called_at: now,
        call_count: nextCallCount,
        is_recall: isRecall,
        delivery_mode: deliveryOutcome.mode,
        ...(resolvedTableNumber !== null ? { table_number: resolvedTableNumber } : {})
      },
      req
    });
  } catch { /* audit non-blocking */ }

  const enrichedEntry = updatedEntry
    ? {
        ...updatedEntry,
        webpush_sent_at: deliveryOutcome.webPushSentAt ?? null,
        webpush_ack_at: null,
        webpush_action: null,
        sms_failover_due_at: deliveryOutcome.smsFailoverDueAt ?? null,
        sms_failover_sent_at: null,
      }
    : updatedEntry;

  return {
      entry: enrichedEntry,
      call_delivery: { sms_status: smsStatus },
      delivery_mode: deliveryOutcome.mode,
      webpush_sent_at: deliveryOutcome.webPushSentAt ?? null,
      sms_failover_due_at: deliveryOutcome.smsFailoverDueAt ?? null,
      ...(seatReadyPass ? { seat_ready_pass: seatReadyPass } : {}),
      ...(deliveryOutcome.actionToken ? { action_token: deliveryOutcome.actionToken } : {}),
      is_recall: isRecall,
      call_count: nextCallCount,
      timeout_minutes: timeoutMinutes,
      ...(resolvedTableNumber !== null ? { table_number: resolvedTableNumber } : {}),
      notifications_sent: notifications.length + webPushSent,
      web_push_sent: webPushSent
  };
}
