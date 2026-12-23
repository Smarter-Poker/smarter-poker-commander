import { callWindowMinutes, nextCallTimestamp, deadlineElapsed, matchWaitlistVersion, waitlistChanged } from '../../../src/lib/commander/waitlistDeadline';
/**
 * Call Waitlist Player
 * POST /api/commander/waitlist/call
 * Marks player as 'called' (supports re-calling already called players),
 * sends an SMS when a phone number is on file, and fires a seat-ready push to app users.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { recordSeatSms } from '../../../src/lib/commander/waitlistCallDelivery';
import { readRoomGameCatalog, roomGameTitle } from '../../../src/lib/commander/roomGameNames';
import { notifySeatReady } from '../../../src/lib/commander/pushNotifications';
import { loadVenueSettings } from '../../../src/lib/commander/venueSettings';
import { planSeatCallNotifications } from '../../../src/lib/commander/seatCallNotify';
import { sendWebPushToPlayer } from '../../../src/lib/commander/webPushSender';
import { guardWriteStaff, signWaitlistSelfToken } from '../../../src/lib/commander/auth';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { denyUnlessAnyPermission, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { signSeatReadyPassToken, resolveReceiptPublicOrigin } from '../../../src/lib/commander/receiptVerification';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/call');
    _supabase = createClient(url, key);
  }
  return _supabase;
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

    // 2026-12-10 route audit (CMD-F): the same rule as /waitlist/[id]/call.
    if (denyUnlessAnyPermission(res, _g, WAITLIST_FLOOR_KEYS, 'Calling A Player')) return;

    try {
      const staff = _g;
      const { waitlist_id, table_number } = req.body || {};
      if (!waitlist_id) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Waitlist ID Is Required' }
        });
      }

      const { data: entry, error: entryErr } = await getSupabase()
        .from('commander_waitlist')
        .select('*')
        .eq('id', waitlist_id)
        .maybeSingle();
      if (entryErr) throw entryErr;

      if (!entry) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' }
        });
      }

      // Fail-closed venue ownership verification
      if (
        staff.venue_id === undefined || staff.venue_id === null ||
        entry.venue_id === undefined || entry.venue_id === null ||
        String(staff.venue_id) !== String(entry.venue_id)
      ) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
        });
      }

      if (!['waiting', 'called'].includes(entry.status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Entry Is Not Eligible To Be Called' }
        });
      }

      if (deadlineElapsed(entry)) return waitlistChanged(res);

      const isRecall = entry.status === 'called';
      const nextCallCount = (entry.call_count || 0) + 1;
      const calledAt = nextCallTimestamp(entry);

      const { data, error } = await matchWaitlistVersion(getSupabase()
        .from('commander_waitlist')
        .update({
          status: 'called',
          last_called_at: calledAt,
          call_count: nextCallCount
        })
        .eq('id', waitlist_id).eq('venue_id', entry.venue_id), entry)
        .select()
        .maybeSingle();
      if (error?.message === 'WAITLIST_DEADLINE_ELAPSED' || (!error && !data)) return waitlistChanged(res);

      if (error) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Internal Server Error' }
        });
      }

      let autoText = false;
      let venueName = 'Your Poker Room';
      let timeoutMinutes = 5;
      try {
        const [{ data: venue, error: venueErr }, { data: venueSettings, error: venueSettingsErr }] = await Promise.all([
          getSupabase().from('poker_venues').select('name,auto_text_enabled').eq('id', entry.venue_id).maybeSingle(),
          getSupabase().from('commander_venue_settings').select('call_timeout_minutes').eq('venue_id', entry.venue_id).maybeSingle()
        ]);
        if (venueErr) console.error('[waitlist/call] venue lookup failed:', venueErr.message || venueErr);
        if (venueSettingsErr) console.error('[waitlist/call] venueSettings lookup failed:', venueSettingsErr.message || venueSettingsErr);
        autoText = Boolean(venue) && venue.auto_text_enabled !== false;
        if (venue?.name) venueName = venue.name;
        if (venueSettings?.call_timeout_minutes && Number(venueSettings.call_timeout_minutes) > 0) {
          timeoutMinutes = Number(venueSettings.call_timeout_minutes);
        }
      } catch (e) { console.warn('[App] Handled exception:', e); }

      // The room's own name for the game ("PLO 2/5/10"), as the desk and the board show it.
      const gameLabel = roomGameTitle(await readRoomGameCatalog(getSupabase(), entry.venue_id), entry.game_type, entry.stakes);
      const tableInfo = table_number ? ` at Table ${table_number}` : '';

      timeoutMinutes = callWindowMinutes(data, timeoutMinutes);

      // Settings: SMS on/off, cooldown and template; push on/off (D-8).
      const plan = planSeatCallNotifications({
        settings: await loadVenueSettings(entry.venue_id, getSupabase()),
        entry,
        venueName,
        timeoutMinutes,
      });

      const selfToken = signWaitlistSelfToken(entry.id);
      let seatReadyPass = null;
      try {
        const srToken = signSeatReadyPassToken({
          waitlistId: waitlist_id,
          venueId: entry.venue_id,
          tableNumber: Number(table_number || 0),
          ttlSeconds: 900,
        });
        const origin = resolveReceiptPublicOrigin();
        seatReadyPass = {
          token: srToken,
          url: `${origin}/commander/waitlist/status/${encodeURIComponent(String(waitlist_id))}?k=${encodeURIComponent(selfToken)}&seat_ready=${encodeURIComponent(srToken)}`,
          expires_at: new Date(Date.now() + 900_000).toISOString(),
        };
      } catch { /* non-fatal when signing secret unset in unit mocks */ }

      const smsPassSuffix = seatReadyPass?.url ? ` Express Pass: ${seatReadyPass.url}` : '';
      const smsStatus = await recordSeatSms(getSupabase(), data, {
        message: `${plan.smsBody} (${gameLabel}${tableInfo})${smsPassSuffix}`, enabled: plan.sendSms && autoText
      });

      let pushResult = null;
      if (entry.player_id && plan.sendPush) {
        try {
          pushResult = await notifySeatReady(
            entry.player_id,
            venueName,
            gameLabel,
            table_number || ''
          );
        } catch (pushErr) {
          console.warn('[waitlist/call] push failed:', pushErr?.message || pushErr);
          pushResult = { success: false, reason: 'push_error' };
        }
      }

      let webPushResult = null;
      if (plan.sendPush) {
        try {
          webPushResult = await sendWebPushToPlayer(getSupabase(), {
            venueId: entry.venue_id,
            playerId: entry.player_id || null,
            waitlistEntryId: entry.id,
            payload: {
              title: isRecall ? 'Seat Reminder — Report Now' : 'Your Seat Is Ready!',
              body: `${venueName}: ${gameLabel}${tableInfo} — Check In Within ${timeoutMinutes} Min.`,
              tag: `waitlist-call-${entry.id}`,
              requireInteraction: true,
              data: {
                url: seatReadyPass?.url
                  ? `/commander/waitlist/status/${entry.id}?k=${encodeURIComponent(selfToken)}&seat_ready=${encodeURIComponent(seatReadyPass.token)}`
                  : `/commander/waitlist/status/${entry.id}?k=${encodeURIComponent(selfToken)}`,
                type: 'seat_ready',
                waitlist_id: entry.id,
                venue_id: entry.venue_id,
              },
            },
          });
        } catch (wpErr) {
          console.warn('[waitlist/call] webpush failed:', wpErr?.message || wpErr);
        }
      }

      try {
        await logAction(AuditActions.WAITLIST_CALL, {
          venueId: staff.venue_id,
          staffId: staff.id,
          targetId: waitlist_id,
          targetType: 'commander_waitlist',
          targetName: entry.player_name || 'Player',
          metadata: { table_number, called_at: calledAt, is_recall: isRecall, call_count: nextCallCount },
          req
        });
      } catch { /* audit non-blocking */ }

      return res.status(200).json({
        success: true,
        data: {
          ...data,
          is_recall: isRecall,
          ...(seatReadyPass ? { seat_ready_pass: seatReadyPass } : {}),
          sms_sent: smsStatus === 'sent',
          sms_status: smsStatus,
          push_sent: Boolean(pushResult?.success || (webPushResult?.sent || 0) > 0),
          push_status: pushResult?.success
            ? 'sent'
            : ((webPushResult?.sent || 0) > 0
              ? 'web_push_sent'
              : (entry.player_id ? (pushResult?.reason || 'no_config') : (webPushResult?.skipped || 'no_player_id'))),
          web_push_sent: webPushResult?.sent || 0,
        }
      });
    } catch (err) {
      console.warn('Waitlist call error:', err);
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
