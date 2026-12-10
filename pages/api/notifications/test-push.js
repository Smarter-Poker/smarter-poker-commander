/**
 * Production WebPush VAPID Diagnostics & Live Test API
 * POST /api/commander/notifications/test-push
 *
 * Sends a live test WebPush notification via `webPushSender.js` to either an
 * explicit `subscription` payload or all active venue push subscriptions, and
 * returns structured `{ ok: true, webpush_configured, sent, skipped, reason }`.
 *
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import {
  isWebPushConfigured,
  sendWebPushNotification,
  sendWebPushToVenue,
} from '../../../src/lib/commander/webPushSender';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('notifications/test-push');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    // 2026-12-10 route audit (CMD-F): any staff session could push its own
    // title and text to every subscribed device of the room, or have the
    // server send to an address of its choosing. The test button is on
    // System Info, an owner and manager page.
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'The Test Push')) { timer.flush(); return; }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const webpushConfigured = isWebPushConfigured(process.env);
    if (!webpushConfigured) {
      timer.flush();
      return res.status(200).json({
        success: true,
        ok: true,
        webpush_configured: false,
        sent: 0,
        skipped: 1,
        reason: 'vapid_unconfigured',
        data: {
          webpush_configured: false,
          sent: 0,
          skipped: 1,
          reason: 'vapid_unconfigured',
        },
        message: 'VAPID Keys Not Configured On Server',
      });
    }

    const title = String(body.title || 'Club Commander Test Push').trim().slice(0, 80);
    const messageBody = String(
      body.body || 'Live WebPush Notification Delivery Is Active For Your Poker Room.'
    )
      .trim()
      .slice(0, 180);

    const payload = {
      title,
      body: messageBody,
      tag: `commander-test-push-${venueId}`,
      data: {
        type: 'test_push',
        venue_id: venueId,
        url: '/commander/system-info',
        sent_at: new Date().toISOString(),
      },
    };

    if (body.subscription && typeof body.subscription === 'object' && body.subscription.endpoint) {
      const singleRes = await sendWebPushNotification(body.subscription, payload);
      const sent = singleRes?.sent || 0;
      const skipped = singleRes?.ok ? 0 : 1;
      const reason = singleRes?.ok
        ? 'delivered'
        : singleRes?.expired
          ? 'subscription_expired'
          : singleRes?.skipped || singleRes?.error || 'delivery_failed';

      timer.flush();
      return res.status(200).json({
        success: true,
        ok: true,
        webpush_configured: true,
        sent,
        skipped,
        reason,
        data: {
          webpush_configured: true,
          sent,
          skipped,
          reason,
        },
        message: sent > 0 ? 'Test Push Delivered Successfully' : 'Test Push Attempted With No Delivery',
      });
    }

    const supabase = getSupabase();
    const venueRes = await sendWebPushToVenue(supabase, {
      venueId,
      payload,
    });

    const sent = Number(venueRes?.sent) || 0;
    const failed = Number(venueRes?.failed) || 0;
    const skipped = venueRes?.skipped ? 1 : failed;
    const reason =
      sent > 0
        ? 'delivered'
        : venueRes?.skipped
          ? String(venueRes.skipped)
          : failed > 0
            ? 'delivery_failed'
            : 'no_active_subscriptions';

    timer.flush();
    return res.status(200).json({
      success: true,
      ok: true,
      webpush_configured: true,
      sent,
      skipped,
      reason,
      data: {
        webpush_configured: true,
        sent,
        skipped,
        failed,
        expired_removed: Number(venueRes?.expired_removed) || 0,
        reason,
      },
      message:
        sent > 0
          ? `Test Push Sent To ${sent} Subscription${sent === 1 ? '' : 's'}`
          : 'No Active Push Subscriptions Registered For Venue',
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[notifications/test-push] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
