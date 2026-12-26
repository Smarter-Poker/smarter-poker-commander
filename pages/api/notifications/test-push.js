/**
 * Production WebPush VAPID Diagnostics & Live Self-Test API
 * GET  /api/commander/notifications/test-push - Read VAPID config & active room subscription count
 * POST /api/commander/notifications/test-push
 *   - action: 'subscribe' -> Save browser PushSubscription into commander_push_subscriptions
 *     for the staff member's linked user_id (or a verified member's user_id in the same venue).
 *   - action: 'send_test' -> Send a live Web Push via sendWebPushToPlayer and return honest
 *     { ok, sent, failed, webpush_configured, active_subscriptions, error } (never faking success).
 *   - (legacy, no action) -> Manager/owner room-wide or explicit subscription VAPID check.
 *
 * Auth: STAFF (`guardStaff` + role guard + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import {
  isWebPushConfigured,
  sendWebPushNotification,
  sendWebPushToPlayer,
  sendWebPushToVenue,
} from '../../../src/lib/commander/webPushSender';
import { isBrowserPushEndpoint } from '../../../src/lib/commander/pushEndpoint';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { pushDeviceToken } from '../../../src/lib/commander/pushDeviceToken';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('notifications/test-push');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function validUuid(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return UUID_RE.test(s) ? s : null;
}

async function countVenueSubscriptions(supabase, venueId) {
  const [tableRes, settingsRes] = await Promise.all([
    supabase
      .from('commander_push_subscriptions')
      .select('id, endpoint')
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .limit(500),
    supabase
      .from('commander_venue_settings')
      .select('venue_id, desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle(),
  ]);

  if (tableRes.error) {
    console.warn('[notifications/test-push] subscription table count warning:', tableRes.error.message || tableRes.error);
  }
  if (settingsRes.error) {
    console.warn('[notifications/test-push] venue settings push count warning:', settingsRes.error.message || settingsRes.error);
  }

  const endpoints = new Set();
  for (const row of tableRes.data || []) {
    if (row?.endpoint) endpoints.add(String(row.endpoint));
  }
  const settingsSubs = settingsRes.data?.desk_customization?.tc_config?.push_subscriptions;
  if (Array.isArray(settingsSubs)) {
    for (const s of settingsSubs) {
      if (s?.endpoint) endpoints.add(String(s.endpoint));
    }
  }
  return endpoints.size;
}

async function resolveTargetUserId(supabase, { staff, memberId = null }) {
  // H-36: Arbitrary req.body.member_id push targeting is forbidden — test pushes
  // may ONLY target the authenticated staff caller's own linked device/account!
  if (memberId !== undefined && memberId !== null && String(memberId).trim() !== '') {
    return {
      error: {
        status: 403,
        code: 'FORBIDDEN_MEMBER_TARGET',
        message: 'Test Push Notifications May Only Target Your Own Authenticated Account',
      },
    };
  }

  let staffUserId = validUuid(staff?.user_id) || validUuid(staff?.linked_user_id);
  if (!staffUserId && validUuid(staff?.id)) {
    const { data: staffRow, error: staffErr } = await supabase
      .from('commander_staff')
      .select('id, user_id, linked_user_id')
      .eq('id', staff.id)
      .maybeSingle();
    if (staffErr) {
      console.warn('[notifications/test-push] staff lookup warning:', staffErr.message || staffErr);
    } else if (staffRow) {
      staffUserId = validUuid(staffRow.user_id) || validUuid(staffRow.linked_user_id);
    }
  }

  return { userId: staffUserId || null, member: null };
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const supabase = getSupabase();

    // ── GET: Push readiness diagnostics for Notifications & System Info ──
    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Web Push Diagnostics')) {
        timer.flush();
        return;
      }
      const venueId = Number(req.query?.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

      const webpushConfigured = isWebPushConfigured(process.env);
      const vapidPublicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || process.env.VAPID_PUBLIC_KEY || '').trim() || null;
      const activeSubscriptions = await countVenueSubscriptions(supabase, venueId);
      const resolvedStaff = await resolveTargetUserId(supabase, { staff, venueId });
      let staffSubscriptionCount = 0;
      if (resolvedStaff.userId) {
        const { data: ownSubs, error: ownErr } = await supabase
          .from('commander_push_subscriptions')
          .select('id')
          .eq('user_id', resolvedStaff.userId)
          .eq('is_active', true)
          .limit(20);
        if (ownErr) {
          console.warn('[notifications/test-push] staff subscription count warning:', ownErr.message || ownErr);
        } else {
          staffSubscriptionCount = (ownSubs || []).length;
        }
      }

      timer.flush();
      return res.status(200).json({
        success: true,
        webpush_configured: webpushConfigured,
        vapid_public_key: vapidPublicKey,
        active_subscriptions: activeSubscriptions,
        staff_user_id_linked: Boolean(resolvedStaff.userId),
        staff_subscription_count: staffSubscriptionCount,
        data: {
          webpush_configured: webpushConfigured,
          vapid_public_key: vapidPublicKey,
          active_subscriptions: activeSubscriptions,
          staff_user_id_linked: Boolean(resolvedStaff.userId),
          staff_subscription_count: staffSubscriptionCount,
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    // ── Self-Test Action 1: Subscribe browser PushSubscription into commander_push_subscriptions ──
    if (action === 'subscribe') {
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Subscribing For Push Self-Test')) {
        timer.flush();
        return;
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

      const subscription = body.subscription && typeof body.subscription === 'object' ? body.subscription : null;
      const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint.trim() : '';
      if (!subscription || !endpoint || !isBrowserPushEndpoint(endpoint)) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Browser Push Subscription Endpoint Is Required' },
        });
      }

      const target = await resolveTargetUserId(supabase, {
        staff,
        venueId,
        memberId: body.member_id ?? null,
      });
      if (target.error) {
        timer.flush();
        return res.status(target.error.status).json({
          success: false,
          error: { code: target.error.code, message: target.error.message },
        });
      }
      if (!target.userId) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: {
            code: 'NO_LINKED_USER',
            message: 'Staff Account Has No Linked Smarter.Poker Account. Link Your Account Or Choose A Linked Member.',
          },
        });
      }

      const { data: existing, error: existingErr } = await supabase
        .from('commander_push_subscriptions')
        .select('id, user_id')
        .eq('endpoint', endpoint)
        .maybeSingle();

      if (existingErr) {
        console.warn('[notifications/test-push] existing subscription check error:', existingErr.message || existingErr);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Check Existing Push Subscription' },
        });
      }

      if (existing && existing.user_id && String(existing.user_id) !== String(target.userId)) {
        timer.flush();
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Subscription Endpoint Belongs To Another Account' },
        });
      }

      const nowIso = new Date().toISOString();
      const subData = {
        endpoint,
        keys: subscription.keys && typeof subscription.keys === 'object'
          ? {
              p256dh: typeof subscription.keys.p256dh === 'string' ? subscription.keys.p256dh.slice(0, 256) : '',
              auth: typeof subscription.keys.auth === 'string' ? subscription.keys.auth.slice(0, 128) : '',
            }
          : {},
      };

      let savedRow = null;
      if (existing) {
        const { data: updated, error: updErr } = await supabase
          .from('commander_push_subscriptions')
          .update({
            user_id: target.userId,
            venue_id: venueId,
            subscription_data: subData,
            platform: typeof body.platform === 'string' && body.platform.trim() ? body.platform.trim().slice(0, 32) : 'web',
            device_name: 'Commander Self-Test Browser',
            is_active: true,
            updated_at: nowIso,
          })
          .eq('id', existing.id)
          .select('id, user_id, venue_id, endpoint, is_active')
          .maybeSingle();
        if (updErr) {
          console.warn('[notifications/test-push] subscription update error:', updErr.message || updErr);
          timer.flush();
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Save Push Subscription' },
          });
        }
        savedRow = updated;
      } else {
        const { data: inserted, error: insErr } = await supabase
          .from('commander_push_subscriptions')
          .insert({
            user_id: target.userId,
            venue_id: venueId,
            endpoint,
            device_token: pushDeviceToken(endpoint),
            subscription_data: subData,
            platform: typeof body.platform === 'string' && body.platform.trim() ? body.platform.trim().slice(0, 32) : 'web',
            device_name: 'Commander Self-Test Browser',
            is_active: true,
            updated_at: nowIso,
          })
          .select('id, user_id, venue_id, endpoint, is_active')
          .maybeSingle();
        if (insErr) {
          console.warn('[notifications/test-push] subscription insert error:', insErr.message || insErr);
          timer.flush();
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Save Push Subscription' },
          });
        }
        savedRow = inserted;
      }

      const activeSubscriptions = await countVenueSubscriptions(supabase, venueId);
      const webpushConfigured = isWebPushConfigured(process.env);

      timer.flush();
      return res.status(200).json({
        success: true,
        ok: true,
        subscribed: true,
        webpush_configured: webpushConfigured,
        active_subscriptions: activeSubscriptions,
        user_id: target.userId,
        data: {
          ok: true,
          subscribed: true,
          webpush_configured: webpushConfigured,
          active_subscriptions: activeSubscriptions,
          user_id: target.userId,
          subscription: savedRow,
        },
        message: 'Browser Subscribed For Web Push Self-Test',
      });
    }

    // ── Self-Test Action 2: Send real Web Push via sendWebPushToPlayer and report honestly ──
    if (action === 'send_test') {
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Sending Push Self-Test')) {
        timer.flush();
        return;
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

      const webpushConfigured = isWebPushConfigured(process.env);
      const activeSubscriptions = await countVenueSubscriptions(supabase, venueId);

      if (!webpushConfigured) {
        const errorMsg = 'VAPID Keys Are Not Configured On The Server';
        timer.flush();
        return res.status(200).json({
          success: true,
          ok: false,
          sent: 0,
          failed: 0,
          webpush_configured: false,
          active_subscriptions: activeSubscriptions,
          error: errorMsg,
          data: {
            ok: false,
            sent: 0,
            failed: 0,
            webpush_configured: false,
            active_subscriptions: activeSubscriptions,
            error: errorMsg,
          },
          message: errorMsg,
        });
      }

      const target = await resolveTargetUserId(supabase, {
        staff,
        venueId,
        memberId: body.member_id ?? null,
      });
      if (target.error) {
        timer.flush();
        return res.status(target.error.status).json({
          success: false,
          ok: false,
          sent: 0,
          failed: 0,
          webpush_configured: true,
          active_subscriptions: activeSubscriptions,
          error: { code: target.error.code, message: target.error.message },
        });
      }

      if (!target.userId) {
        const errorMsg = 'No Linked Smarter.Poker Account Found For This Staff Session';
        timer.flush();
        return res.status(200).json({
          success: true,
          ok: false,
          sent: 0,
          failed: 0,
          webpush_configured: true,
          active_subscriptions: activeSubscriptions,
          error: errorMsg,
          data: {
            ok: false,
            sent: 0,
            failed: 0,
            webpush_configured: true,
            active_subscriptions: activeSubscriptions,
            error: errorMsg,
          },
          message: errorMsg,
        });
      }

      const pushRes = await sendWebPushToPlayer(supabase, {
        venueId,
        playerId: target.userId,
        payload: {
          title: 'Club Commander Push Self-Test',
          body: 'Live Web Push Delivery Verified For Your Poker Room.',
          tag: `commander-self-test-${venueId}`,
          data: {
            type: 'test_push',
            venue_id: venueId,
            url: '/commander/notifications',
            sent_at: new Date().toISOString(),
          },
        },
      });

      const sent = Number(pushRes?.sent) || 0;
      const failed = Number(pushRes?.failed) || 0;
      const delivered = sent > 0;
      const errorMsg = delivered
        ? null
        : pushRes?.skipped === 'vapid_unconfigured'
          ? 'VAPID Keys Are Not Configured On The Server'
          : failed > 0
            ? 'Push Service Rejected The Test Notification'
            : 'No Active Push Subscriptions Registered For Target Account';

      const updatedSubsCount = await countVenueSubscriptions(supabase, venueId);
      timer.flush();
      return res.status(200).json({
        success: true,
        ok: delivered,
        sent,
        failed,
        webpush_configured: true,
        active_subscriptions: updatedSubsCount,
        error: errorMsg,
        data: {
          ok: delivered,
          sent,
          failed,
          expired_removed: Number(pushRes?.expired_removed) || 0,
          webpush_configured: true,
          active_subscriptions: updatedSubsCount,
          error: errorMsg,
        },
        message: delivered
          ? `Test Push Delivered To ${sent} Subscription${sent === 1 ? '' : 's'}`
          : errorMsg,
      });
    }

    if (action) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Test Push Action' },
      });
    }

    // ── Legacy Room-Wide / Explicit-Subscription Test Push (System Info: Owner & Manager Only) ──
    // 2026-12-10 route audit (CMD-F): any staff session could push its own
    // title and text to every subscribed device of the room, or have the
    // server send to an address of its choosing. The test button is on
    // System Info, an owner and manager page.
    if (body.member_id !== undefined && body.member_id !== null && String(body.member_id).trim() !== '') {
      timer.flush();
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_MEMBER_TARGET',
          message: 'Test Push Notifications May Only Target Your Own Authenticated Account',
        },
      });
    }

    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'The Test Push')) {
      timer.flush();
      return;
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const callerTarget = await resolveTargetUserId(supabase, { staff });
    const hasExplicitSub = Boolean(
      body.subscription && typeof body.subscription === 'object' && body.subscription.endpoint
    );
    if (hasExplicitSub && !callerTarget.userId) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: {
          code: 'NO_LINKED_USER',
          message: 'No Linked Smarter.Poker Account Found For This Staff Session',
        },
      });
    }

    const webpushConfigured = isWebPushConfigured(process.env);
    const activeSubscriptions = await countVenueSubscriptions(supabase, venueId);
    if (!webpushConfigured) {
      timer.flush();
      return res.status(200).json({
        success: true,
        ok: false,
        webpush_configured: false,
        sent: 0,
        failed: 0,
        skipped: 1,
        active_subscriptions: activeSubscriptions,
        reason: 'vapid_unconfigured',
        error: 'VAPID Keys Not Configured On Server',
        data: {
          ok: false,
          webpush_configured: false,
          sent: 0,
          failed: 0,
          skipped: 1,
          active_subscriptions: activeSubscriptions,
          reason: 'vapid_unconfigured',
          error: 'VAPID Keys Not Configured On Server',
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
      const subEndpoint = String(body.subscription.endpoint || '').trim();
      if (!isBrowserPushEndpoint(subEndpoint)) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Push Subscription Endpoint' },
        });
      }
      // Verify the explicit subscription belongs to the authenticated caller's own account
      const { data: ownedSub, error: ownedErr } = await supabase
        .from('commander_push_subscriptions')
        .select('id, user_id')
        .eq('endpoint', subEndpoint)
        .eq('user_id', callerTarget.userId)
        .eq('is_active', true)
        .maybeSingle();
      if (ownedErr) {
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Verify Subscription Ownership' },
        });
      }
      if (!ownedSub) {
        timer.flush();
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Test Push May Only Be Sent To Your Own Registered Device Subscription' },
        });
      }
      const singleRes = await sendWebPushNotification(body.subscription, payload);
      const sent = singleRes?.sent || 0;
      const failed = singleRes?.ok ? 0 : 1;
      const skipped = singleRes?.ok ? 0 : 1;
      const reason = singleRes?.ok
        ? 'delivered'
        : singleRes?.expired
          ? 'subscription_expired'
          : singleRes?.skipped || singleRes?.error || 'delivery_failed';

      timer.flush();
      return res.status(200).json({
        success: true,
        ok: sent > 0,
        webpush_configured: true,
        sent,
        failed,
        skipped,
        active_subscriptions: activeSubscriptions,
        reason,
        error: sent > 0 ? null : 'Test Push Attempted With No Delivery',
        data: {
          ok: sent > 0,
          webpush_configured: true,
          sent,
          failed,
          skipped,
          active_subscriptions: activeSubscriptions,
          reason,
        },
        message: sent > 0 ? 'Test Push Delivered Successfully' : 'Test Push Attempted With No Delivery',
      });
    }

    const venueRes = callerTarget.userId
      ? await sendWebPushToPlayer(supabase, {
          venueId,
          playerId: callerTarget.userId,
          payload,
        })
      : await sendWebPushToVenue(supabase, {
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
      ok: sent > 0,
      webpush_configured: true,
      sent,
      failed,
      skipped,
      active_subscriptions: activeSubscriptions,
      reason,
      error: sent > 0 ? null : 'No Active Push Subscriptions Registered For Venue',
      data: {
        ok: sent > 0,
        webpush_configured: true,
        sent,
        skipped,
        failed,
        active_subscriptions: activeSubscriptions,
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
