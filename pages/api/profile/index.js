/**
 * Player Profile API
 * GET /api/commander/profile - Get current player's commander profile
 * PATCH /api/commander/profile - Update profile
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { getUserScopedClient } from '../../../src/lib/home-games/rpcBridge';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('profile/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: PLAYER - verified Bearer user (own profile only)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const rateTier = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? LIMITS.write : LIMITS.read;
    if (!applyRateLimit(req, res, rateTier)) return;
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
      });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_TOKEN', message: 'Invalid Or Expired Token' }
      });
    }

    // 2026-07-25 audit fix: removed guardOwnerStaff gate on writes - this is the
    // player's own profile endpoint; the verified Bearer user above is sufficient
    // and the handler only writes that user's rows.

    if (req.method === 'GET') {
      return getProfile(req, res, user);
    } else if (req.method === 'PATCH') {
      return updateProfile(req, res, user, token);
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

async function getProfile(req, res, user) {
  try {
    // Get base profile
    const { data: profile, error: profileError } = await getSupabase()
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle();

    if (profileError || !profile) {
      return res.status(404).json({
        success: false,
        error: { code: 'PROFILE_NOT_FOUND', message: 'Profile Not Found' }
      });
    }

    // Get player preferences
    const { data: preferences, error: prefsErr } = await getSupabase()
      .from('commander_player_preferences')
      .select('*')
      .eq('player_id', user.id)
      .is('venue_id', null)
      .maybeSingle();
    if (prefsErr) {
      console.error('[profile] preferences lookup error:', prefsErr.message || prefsErr);
    }

    // Get favorite venues (venues where player has sessions)
    const { data: sessions, error: sessionsErr } = await getSupabase()
      .from('commander_player_sessions')
      .select(`
        venue_id,
        poker_venues (id, name, city, state)
      `)
      .eq('player_id', user.id)
      .order('check_in_at', { ascending: false })
      .limit(10);
    if (sessionsErr) {
      console.error('[profile] recent sessions lookup error:', sessionsErr.message || sessionsErr);
    }

    // Count unique venues
    const venueMap = new Map();
    sessions?.forEach(s => {
      if (s.poker_venues && !venueMap.has(s.venue_id)) {
        venueMap.set(s.venue_id, s.poker_venues);
      }
    });
    const favoriteVenues = Array.from(venueMap.values()).slice(0, 5);

    // Get achievements (simplified - based on session counts)
    const { count: sessionCount, error: countErr } = await getSupabase()
      .from('commander_player_sessions')
      .select('id', { count: 'exact', head: true })
      .eq('player_id', user.id)
      .limit(100);
    if (countErr) {
      console.error('[profile] session count error:', countErr.message || countErr);
    }

    const achievements = [];
    if (sessionCount >= 1) achievements.push({ id: 'first_session', name: 'First Session', icon: 'trophy' });
    if (sessionCount >= 10) achievements.push({ id: 'regular', name: 'Regular', icon: 'star' });
    if (sessionCount >= 50) achievements.push({ id: 'veteran', name: 'Veteran', icon: 'award' });
    if (sessionCount >= 100) achievements.push({ id: 'legend', name: 'Legend', icon: 'crown' });

    return res.status(200).json({
      success: true,
      data: {
        profile: {
          ...profile,
          preferences: preferences ? {
            ...preferences,
            ...(isPlainObject(preferences.notification_preferences) ? {notification_preferences:
              Object.fromEntries(Object.entries(preferences.notification_preferences)
                .filter(([key]) => !['marketing_sms','marketing_sms_consent'].includes(key)))} : {}),
          } : null,
          favorite_venues: favoriteVenues,
          achievements
        }
      }
    });
  } catch (error) {
    console.warn('Get profile error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Profile' }
    });
  }
}

/**
 * 2026-12-10 route audit (Critical). This handler wrote `{ ...req.body }` to
 * the caller's `profiles` row with the service role. `profiles` is the
 * platform account table (role, is_admin, is_vip, diamonds, kyc_status,
 * phone_verified, access_tier ...), and its guard triggers stand aside for the
 * service role, so any signed-in player could set any of those columns on
 * their own account with one request. `preferences` was spread after
 * `player_id`, so a request could also name another player's row.
 *
 * Two changes, both at the cause:
 *   1. Only the fields the profile screens send are accepted
 *      (PROFILE_FIELDS / PREFERENCE_FIELDS); anything else is refused.
 *   2. The write runs as the caller (their own token), not the service role,
 *      so row-level security and the profile guard triggers decide it exactly
 *      as they do for an edit made from the hub itself. A changed phone or
 *      email therefore stops being "verified", as the database intends.
 */
const PROFILE_TEXT_LIMITS = Object.freeze({ display_name: 80, email: 254, phone: 32, bio: 2000, avatar_url: 2000 });
export const PROFILE_FIELDS = Object.freeze([...Object.keys(PROFILE_TEXT_LIMITS), 'settings']);
export const PREFERENCE_FIELDS = Object.freeze([
  'preferred_games', 'preferred_stakes', 'preferred_seats', 'notification_preferences', 'auto_join_waitlist', 'notes',
]);
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function refuse(res, message) {
  return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message } });
}

async function updateProfile(req, res, user, token) {
  try {
    const body = isPlainObject(req.body) ? req.body : {};
    const { preferences, ...rest } = body;

    const unknown = Object.keys(rest).filter((k) => !PROFILE_FIELDS.includes(k));
    if (unknown.length > 0) return refuse(res, 'That Profile Field Cannot Be Changed Here');

    const profileUpdates = {};
    for (const [field, max] of Object.entries(PROFILE_TEXT_LIMITS)) {
      if (rest[field] === undefined) continue;
      if (rest[field] === null) { profileUpdates[field] = null; continue; }
      if (typeof rest[field] !== 'string' || rest[field].length > max) return refuse(res, 'Invalid Profile Value');
      profileUpdates[field] = rest[field].trim();
    }
    if (profileUpdates.display_name !== undefined && !profileUpdates.display_name) {
      return refuse(res, 'Display Name Is Required');
    }
    if (rest.settings !== undefined) {
      if (!isPlainObject(rest.settings) || JSON.stringify(rest.settings).length > 20000) return refuse(res, 'Invalid Settings');
      profileUpdates.settings = rest.settings;
    }

    let preferenceUpdates = null;
    if (preferences !== undefined && preferences !== null) {
      if (!isPlainObject(preferences)) return refuse(res, 'Invalid Preferences');
      const unknownPrefs = Object.keys(preferences).filter((k) => !PREFERENCE_FIELDS.includes(k));
      if (unknownPrefs.length > 0) return refuse(res, 'That Preference Cannot Be Changed Here');
      const notificationPrefs = preferences.notification_preferences;
      if (notificationPrefs != null && !isPlainObject(notificationPrefs)) return refuse(res, 'Invalid Notification Preferences');
      if (isPlainObject(notificationPrefs) && (Object.hasOwn(notificationPrefs,'marketing_sms_consent')
          || (Object.hasOwn(notificationPrefs,'marketing_sms') && notificationPrefs.marketing_sms !== false))) {
        return refuse(res, 'Manage Marketing Text Messages In Alert Preferences');
      }
      if (JSON.stringify(preferences).length > 20000) return refuse(res, 'Invalid Preferences');
      preferenceUpdates = preferences;
    }

    // The caller's own client: the database applies its own rules to the row.
    const asCaller = getUserScopedClient(token);

    // Update profile if there are updates
    if (Object.keys(profileUpdates).length > 0) {
      const { error: profileError } = await asCaller
        .from('profiles')
        .update(profileUpdates)
        .eq('id', user.id);

      if (profileError) {
        if (profileError.code === '42501' || profileError.code === 'P0001' || profileError.code === '23505' || profileError.code === '23514') {
          console.warn('[profile] update refused by the database:', profileError.code, profileError.message);
          return refuse(res, 'That Profile Change Was Not Accepted');
        }
        throw profileError;
      }
    }

    // Update preferences if provided
    if (preferenceUpdates) {
      const payload = {...preferenceUpdates, player_id:user.id, venue_id:null, updated_at:new Date().toISOString()};
      let prefError;
      if (Object.hasOwn(preferenceUpdates, 'notification_preferences')) {
        // Profile preferences are global. Merge only this scope and compare the
        // original JSON so an unrelated save cannot undo a concurrent opt-out.
        const {data:existing,error:readError} = await asCaller.from('commander_player_preferences')
          .select('id,notification_preferences').eq('player_id',user.id).is('venue_id',null).maybeSingle();
        if (readError) throw readError;
        const previous = isPlainObject(existing?.notification_preferences) ? existing.notification_preferences : {};
        const patch = preferenceUpdates.notification_preferences || {};
        const merged = {...previous,...patch};
        for (const key of ['sms','email','push','promotions','big_wins','high_hands']) {
          if (Object.hasOwn(patch,key)) {
            delete merged[`${key}_enabled`];
            if (key === 'promotions') delete merged.promotional;
          }
        }
        // Reserved consent remains owned by the authenticated receipt producer
        // and DB guard; ordinary callers may only explicitly withdraw it.
        delete merged.marketing_sms_consent;
        if (!Object.hasOwn(patch,'marketing_sms')) delete merged.marketing_sms;
        payload.notification_preferences = merged;
        let result;
        if (existing) {
          let query = asCaller.from('commander_player_preferences').update(payload)
            .eq('id',existing.id).eq('player_id',user.id).is('venue_id',null);
          query = existing.notification_preferences == null
            ? query.is('notification_preferences',null)
            : query.eq('notification_preferences',JSON.stringify(existing.notification_preferences));
          result = await query.select('id').maybeSingle();
          if (!result.error && !result.data) return res.status(409).json({success:false,error:{code:'PREFERENCES_CHANGED',message:'Preferences Changed; Reload And Try Again'}});
        } else {
          result = await asCaller.from('commander_player_preferences').insert(payload).select('id').maybeSingle();
        }
        prefError = result.error;
        if (prefError?.code === '23505') return res.status(409).json({success:false,error:{code:'PREFERENCES_CHANGED',message:'Preferences Changed; Reload And Try Again'}});
      } else {
        ({error:prefError} = await asCaller.from('commander_player_preferences')
          .upsert(payload,{onConflict:'player_id,venue_id'}));
      }
      if (prefError) throw prefError;
    }

    return res.status(200).json({
      success: true,
      data: { updated: true }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Update profile error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Update Profile' }
    });
  }
}
