/**
 * Push Subscription API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 4
 * POST /api/commander/home-games/groups/[id]/subscribe - Subscribe to push notifications
 * DELETE /api/commander/home-games/groups/[id]/subscribe - Unsubscribe
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { respondToHomeGamesDbError } from '../../../../../src/lib/home-games/homeGamesDbError';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('home-games/groups/[id]/subscribe');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
  if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'GET') { const _u = await guardUser(req, res); if (!_u) return; }

    const { id: groupId } = req.query;

    if (!groupId) {
      return res.status(400).json({ success: false, error: 'Group ID Required' });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ success: false, error: 'Authorization Required' });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({ success: false, error: 'Invalid Token' });
    }

    if (req.method === 'POST') {
      return subscribe(req, res, groupId, user.id);
    }

    if (req.method === 'DELETE') {
      return unsubscribe(req, res, groupId, user.id);
    }

    if (req.method === 'PUT') {
      return updatePreferences(req, res, groupId, user.id);
    }

    res.setHeader('Allow', ['POST', 'DELETE', 'PUT']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (respondToHomeGamesDbError(res, err)) return;
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function subscribe(req, res, groupId, userId) {
  try {
    const { device_token, device_type, device_name } = req.body || {};

    if (!device_token) {
      return res.status(400).json({ success: false, error: 'Device Token Required' });
    }
    // 2026-12-10 (security leftovers): token, type and name were stored at any
    // size and of any JSON type.
    if (typeof device_token !== 'string' || device_token.length > 4096) {
      return res.status(400).json({ success: false, error: 'Invalid Device Token' });
    }
    if (device_type !== undefined && device_type !== null && (typeof device_type !== 'string' || !/^[a-z_-]{1,20}$/i.test(device_type))) {
      return res.status(400).json({ success: false, error: 'Invalid Device Type' });
    }
    if (device_name !== undefined && device_name !== null && (typeof device_name !== 'string' || device_name.length > 80)) {
      return res.status(400).json({ success: false, error: 'Device Name Must Be At Most 80 Characters' });
    }

    // Check membership
    const { data: membership, error: membershipErr } = await getSupabase()
      .from('commander_home_members')
      .select('id, status')
      .eq('group_id', groupId)
      .eq('user_id', userId)
      .maybeSingle();

    if (membershipErr) {
      console.error('[home-games/subscribe] membership check error:', membershipErr.message || membershipErr);
      if (respondToHomeGamesDbError(res, membershipErr)) return;
      return res.status(500).json({ success: false, error: 'Failed To Verify Group Membership' });
    }

    if (!membership || membership.status !== 'approved') {
      return res.status(403).json({ success: false, error: 'You Are Not A Member Of This Group' });
    }

    // Upsert subscription
    const { data: subscription, error } = await getSupabase()
      .from('commander_push_subscriptions')
      .upsert({
        user_id: userId,
        group_id: groupId,
        device_token,
        device_type: device_type || 'web',
        device_name: device_name || null,
        is_active: true,
        last_used: new Date().toISOString()
      }, {
        onConflict: 'user_id,group_id,device_token'
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    return res.status(200).json({
      subscription,
      message: 'Subscribed To Push Notifications'
    });
  } catch (error) {
    console.warn('Subscribe error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function unsubscribe(req, res, groupId, userId) {
  try {
    const { device_token, all_devices } = req.body || {};

    let query = getSupabase()
      .from('commander_push_subscriptions')
      .delete()
      .eq('group_id', groupId)
      .eq('user_id', userId);

    if (!all_devices && device_token) {
      query = query.eq('device_token', device_token);
    }

    const { error } = await query;

    if (error) throw error;

    return res.status(200).json({
      success: true,
      message: all_devices ? 'Unsubscribed All Devices' : 'Unsubscribed Device'
    });
  } catch (error) {
    console.warn('Unsubscribe error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function updatePreferences(req, res, groupId, userId) {
  try {
    const {
      notifications_enabled,
      notify_announcements,
      notify_new_games,
      notify_game_reminders,
      notify_rsvp_updates
    } = req.body || {};

    const updates = {};
    if (typeof notifications_enabled === 'boolean') updates.notifications_enabled = notifications_enabled;
    if (typeof notify_announcements === 'boolean') updates.notify_announcements = notify_announcements;
    if (typeof notify_new_games === 'boolean') updates.notify_new_games = notify_new_games;
    if (typeof notify_game_reminders === 'boolean') updates.notify_game_reminders = notify_game_reminders;
    if (typeof notify_rsvp_updates === 'boolean') updates.notify_rsvp_updates = notify_rsvp_updates;

    if (Object.keys(updates || {}).length === 0) {
      return res.status(400).json({ success: false, error: 'No Preferences To Update' });
    }

    const { data: membership, error } = await getSupabase()
      .from('commander_home_members')
      .update(updates)
      .eq('group_id', groupId)
      .eq('user_id', userId)
      .select()
      .maybeSingle();

    if (error) throw error;

    return res.status(200).json({
      membership,
      message: 'Notification Preferences Updated'
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Update preferences error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
