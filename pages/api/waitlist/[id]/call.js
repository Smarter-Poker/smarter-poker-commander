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
import { isSmsNumberSuppressed, smsStatusCallbackUrl } from '../../../../src/lib/commander/smsSafety';
import { loadVenueSettings } from '../../../../src/lib/commander/venueSettings';
import { planSeatCallNotifications } from '../../../../src/lib/commander/seatCallNotify';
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

// Twilio SMS Integration
async function sendTwilioSMS(to, message) {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = process.env.TWILIO_PHONE_NUMBER;

  if (!accountSid || !authToken || !fromNumber) {
    return { success: false, error: 'Twilio not configured' };
  }

  try {
    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          'Authorization': 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          To: to,
          From: fromNumber,
          Body: message,
          StatusCallback: smsStatusCallbackUrl()
        })
      }
    );

    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      return { success: true, sid: data.sid };
    }
    console.warn('Twilio error:', data);
    return { success: false, error: data.message || `Request Failed (${response.status})` };
  } catch (error) {
    console.warn('Twilio SMS error:', error);
    return { success: false, error: error.message };
  }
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

      const isRecall = entry.status === 'called';
      const nextCallCount = (entry.call_count || 0) + 1;
      const now = new Date().toISOString();

      // Update entry status to called and increment call_count
      const { data: updatedEntry, error: updateError } = await getSupabase()
        .from('commander_waitlist')
        .update({
          status: 'called',
          call_count: nextCallCount,
          last_called_at: now
        })
        .eq('id', id)
        .select()
        .maybeSingle();

      if (updateError) {
        console.warn('Commander waitlist call update error:', updateError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Entry' }
        });
      }

      // Lookup venue call timeout setting (non-blocking)
      let timeoutMinutes = 5;
      try {
        const { data: venueSettings, error: settingsErr } = await getSupabase()
          .from('commander_venue_settings')
          .select('call_timeout_minutes')
          .eq('venue_id', entry.venue_id)
          .maybeSingle();
        if (settingsErr) {
          console.warn('Waitlist call timeout lookup warning:', settingsErr?.message || settingsErr);
        } else if (venueSettings?.call_timeout_minutes && Number(venueSettings.call_timeout_minutes) > 0) {
          timeoutMinutes = Number(venueSettings.call_timeout_minutes);
        }
      } catch { /* fallback to default */ }

      // Settings: SMS on/off, cooldown and template; push on/off (D-8).
      // entry is the row as it was BEFORE this call, so last_called_at is the
      // previous call and drives the cooldown.
      const plan = planSeatCallNotifications({
        settings: await loadVenueSettings(entry.venue_id, getSupabase()),
        entry,
        venueName: entry.poker_venues?.name || 'The Venue',
        timeoutMinutes,
        requestSms: notify_sms !== false,
        requestPush: notify_push !== false,
      });

      // Send notifications (honoring table_number when calling from Open Cash Game or Desk)
      const notifications = [];
      const tablePhrase = resolvedTableNumber !== null ? ` At Table ${resolvedTableNumber}` : '';
      const notificationMessage = message ||
        `${isRecall ? 'Reminder: ' : ''}Your Seat Is Ready${tablePhrase} At ${entry.poker_venues?.name || 'The Venue'} For ${entry.stakes} ${(entry.game_type || '').toUpperCase()}. Please Check In Within ${timeoutMinutes} Minutes.`;
      const smsMessage = message || `${isRecall ? 'Reminder: ' : ''}${plan.smsBody}${tablePhrase ? ` (${tablePhrase.trim()})` : ''}`;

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

        // SMS notification via Twilio
        if (plan.sendSms && entry.player_phone && entry.poker_venues?.auto_text_enabled !== false) {
          const { data: smsNotification, error: smsError } = await getSupabase()
            .from('commander_notifications')
            .insert({
              ...notificationData,
              message: smsMessage,
              channel: 'sms'
            })
            .select()
            .maybeSingle();

          if (!smsError && smsNotification) {
            notifications.push(smsNotification);

            const smsResult = (await isSmsNumberSuppressed(getSupabase(), entry.player_phone))
              ? { success: false, suppressed: true, error: 'number refused by the carrier (suppressed)' }
              : await sendTwilioSMS(entry.player_phone, smsMessage);

            const { error: smsUpdErr } = await getSupabase()
              .from('commander_notifications')
              .update({
                status: smsResult.success ? 'sent' : 'failed',
                sent_at: smsResult.success ? new Date().toISOString() : null,
                metadata: {
                  ...smsNotification.metadata,
                  twilio_sid: smsResult.sid,
                  error: smsResult.error
                }
              })
              .eq('id', smsNotification.id);
            if (smsUpdErr) console.warn('SMS notification status update warning:', smsUpdErr?.message || smsUpdErr);
          }
        }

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
            notifications.push(pushNotification);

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

      // Native WebPush delivery (non-blocking — reaches walk-in SMS waitlist status subscribers too)
      let webPushSent = 0;
      if (plan.sendPush) {
        try {
          const wpRes = await sendWebPushToPlayer(getSupabase(), {
            venueId: entry.venue_id,
            playerId: entry.player_id || null,
            waitlistEntryId: entry.id,
            payload: {
              title: isRecall ? 'Seat Reminder' : 'Seat Available',
              body: notificationMessage,
              tag: `waitlist-call-${entry.id}`,
              requireInteraction: true,
              data: {
                url: `/commander/waitlist/status/${entry.id}?k=${signWaitlistSelfToken(entry.id)}`,
                type: 'seat_ready',
                waitlist_id: entry.id,
                venue_id: entry.venue_id,
              },
            },
          });
          webPushSent = wpRes?.sent || 0;
        } catch (wpErr) {
          console.warn('[waitlist/[id]/call] webpush warning:', wpErr?.message || wpErr);
        }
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
            ...(resolvedTableNumber !== null ? { table_number: resolvedTableNumber } : {})
          },
          req
        });
      } catch { /* audit non-blocking */ }

      return res.status(200).json({
        success: true,
        data: {
          entry: updatedEntry,
          is_recall: isRecall,
          call_count: nextCallCount,
          timeout_minutes: timeoutMinutes,
          ...(resolvedTableNumber !== null ? { table_number: resolvedTableNumber } : {}),
          notifications_sent: notifications.length + webPushSent,
          web_push_sent: webPushSent
        }
      });
    } catch (error) {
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
