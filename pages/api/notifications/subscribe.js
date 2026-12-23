/**
 * Push Notifications Subscribe API
 * POST /api/commander/notifications/subscribe - Subscribe to push notifications
 * DELETE /api/commander/notifications/subscribe - Unsubscribe from push notifications
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getServerUserWithFallback } from '../../../src/lib/serverAuth';
import { getUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { pushDeviceToken } from '../../../src/lib/commander/pushDeviceToken';
import { isBrowserPushEndpoint } from '../../../src/lib/commander/pushEndpoint';

// A OneSignal player id is a UUID, never an address.
const ONESIGNAL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('notifications/subscribe');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

async function resolveAuthenticatedPlayer(req, res) {
  const tokenResult = await getServerUserWithFallback(req, getSupabase());
  if (tokenResult?.user?.id) return tokenResult.user;
  const cookieUser = await getUser(req, res);
  if (cookieUser?.id) return cookieUser;
  return null;
}

// Auth: PLAYER (Bearer token or Supabase cookie session) for both POST (subscribe) and DELETE (unsubscribe own device)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method === 'POST') {
      return subscribe(req, res);
    }

    if (req.method === 'DELETE') {
      return unsubscribe(req, res);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function subscribe(req, res) {
  try {
    const user = await resolveAuthenticatedPlayer(req, res);
    if (!user) {
      const hasAuthHeader = Boolean(req.headers?.authorization);
      return res.status(401).json({
        success: false,
        error: {
          code: hasAuthHeader ? 'INVALID_TOKEN' : 'AUTH_REQUIRED',
          message: hasAuthHeader ? 'Invalid Token' : 'Authorization Required',
        }
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { subscription, platform, device_id, venue_id, onesignal_player_id } = body;

    if (!subscription && !onesignal_player_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Subscription Object Or OneSignal Player ID Required' }
      });
    }

    // Route audit 2026-12-10 (CMD-G): the endpoint was stored as sent and the
    // server's push sender later posted to it. Only a browser push service
    // address (or a OneSignal player id, which is never fetched) is stored.
    if (subscription && (typeof subscription !== 'object' || !isBrowserPushEndpoint(subscription.endpoint))) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Browser Push Endpoint Is Required' }
      });
    }
    if (!subscription && !ONESIGNAL_ID_RE.test(String(onesignal_player_id))) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid OneSignal Player ID Is Required' }
      });
    }

    // Check for existing subscription with this endpoint or OneSignal player ID
    const endpoint = subscription?.endpoint || onesignal_player_id;
    let query = getSupabase()
      .from('commander_push_subscriptions')
      .select('id, user_id');

    if (subscription?.endpoint) {
      query = query.eq('endpoint', subscription.endpoint);
    } else if (onesignal_player_id) {
      query = query.eq('endpoint', onesignal_player_id);
    }

    const { data: existing, error: existingErr } = await query.maybeSingle();
    if (existingErr) throw existingErr;

    // Build subscription data with OneSignal player ID
    const subscriptionData = subscription || {};
    if (onesignal_player_id) {
      subscriptionData.playerId = onesignal_player_id;
    }

    if (existing) {
      // Prevent cross-user push subscription hijacking
      if (existing.user_id && String(existing.user_id) !== String(user.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Subscription Belongs To Another Account' }
        });
      }

      // Update existing subscription owned by this user
      const { data: updated, error } = await getSupabase()
        .from('commander_push_subscriptions')
        .update({
          user_id: user.id,
          subscription_data: subscriptionData,
          platform: platform || 'web',
          device_id,
          venue_id: venue_id ? venue_id : null,
          is_active: true,
          updated_at: new Date().toISOString()
        })
        .eq('id', existing.id)
        .eq('user_id', user.id)
        .select()
        .maybeSingle();

      if (error) throw error;

      return res.status(200).json({
        success: true,
        data: { subscription: updated, updated: true }
      });
    }

    // Create new subscription
    const { data: newSub, error } = await getSupabase()
      .from('commander_push_subscriptions')
      .insert({
        user_id: user.id,
        endpoint,
        device_token: pushDeviceToken(endpoint),
        subscription_data: subscriptionData,
        platform: platform || 'web',
        device_id,
        venue_id: venue_id ? venue_id : null,
        is_active: true
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    return res.status(201).json({
      success: true,
      data: { subscription: newSub, created: true }
    });
  } catch (error) {
    console.warn('Subscribe error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Subscribe' }
    });
  }
}

async function unsubscribe(req, res) {
  try {
    const user = await resolveAuthenticatedPlayer(req, res);
    if (!user) {
      const hasAuthHeader = Boolean(req.headers?.authorization);
      return res.status(401).json({
        success: false,
        error: {
          code: hasAuthHeader ? 'INVALID_TOKEN' : 'AUTH_REQUIRED',
          message: hasAuthHeader ? 'Invalid Token' : 'Authorization Required',
        }
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { endpoint, device_id } = body;

    if (!endpoint && !device_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Endpoint Or Device ID Required' }
      });
    }

    let query = getSupabase()
      .from('commander_push_subscriptions')
      .update({ is_active: false })
      .eq('user_id', user.id);

    if (endpoint) {
      query = query.eq('endpoint', endpoint);
    } else if (device_id) {
      query = query.eq('device_id', device_id);
    }

    const { error } = await query;

    if (error) throw error;

    return res.status(200).json({
      success: true,
      data: { message: 'Unsubscribed Successfully' }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Unsubscribe error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Unsubscribe' }
    });
  }
}
