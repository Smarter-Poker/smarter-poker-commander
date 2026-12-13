/**
 * Self-Service Player Notification Preferences & Web Push Status API
 * GET /api/commander/player/my-preferences[?venue_id=<id>]
 * PUT /api/commander/player/my-preferences
 *
 * Auth: PLAYER (verified Supabase JWT via getServerUserWithFallback / getUser).
 * NEVER trusts client-supplied player_id or user_id. Derives identity strictly
 * from authUser.id so players can only view or update their own preferences.
 */
import { MARKETING_SMS_CONSENT_VERSION, marketingPhone } from '../../../src/lib/commander/marketingSmsConsent';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getServerUserWithFallback } from '../../../src/lib/serverAuth';
import { getUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isWebPushConfigured } from '../../../src/lib/commander/webPushSender';

export const ALLOWED_PREFERENCE_KEYS = Object.freeze([
  'marketing_sms',
  'promotions',
  'big_wins',
  'high_hands',
  'sms',
  'email',
  'push',
]);

export const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze({
  marketing_sms: false,
  promotions: true,
  big_wins: true,
  high_hands: true,
  sms: true,
  email: true,
  push: true,
});

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('player/my-preferences');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseOptionalVenueId(raw) {
  if (raw === undefined || raw === null || raw === '' || raw === 'all') {
    return { ok: true, value: null };
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    return { ok: false, error: 'Valid Venue ID Is Required' };
  }
  return { ok: true, value: n };
}

export function normalizeNotificationPreferences(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const key of ALLOWED_PREFERENCE_KEYS) {
    if (typeof src[key] === 'boolean') {
      out[key] = src[key];
    } else if (typeof src[`${key}_enabled`] === 'boolean') {
      out[key] = src[`${key}_enabled`];
    } else {
      out[key] = DEFAULT_NOTIFICATION_PREFERENCES[key];
    }
  }
  return out;
}

export function mergeNotificationPreferences(existingRaw, updates) {
  const preserved = existingRaw && typeof existingRaw === 'object' && !Array.isArray(existingRaw)
    ? { ...existingRaw }
    : {};
  const normalizedBase = normalizeNotificationPreferences(preserved);
  const merged = {
    ...preserved,
    ...normalizedBase,
    ...updates,
  };
  for (const key of ALLOWED_PREFERENCE_KEYS) {
    const legacyKey = `${key}_enabled`;
    if (Object.prototype.hasOwnProperty.call(merged, legacyKey)) {
      delete merged[legacyKey];
    }
  }
  return merged;
}

export function validatePreferenceUpdates(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Notification Preferences Object Is Required' };
  }
  const entries = Object.entries(raw);
  if (entries.length === 0) {
    return { ok: false, error: 'At Least One Notification Preference Is Required' };
  }
  const allowedSet = new Set(ALLOWED_PREFERENCE_KEYS);
  const updates = {};
  for (const [key, value] of entries) {
    if (!allowedSet.has(key)) {
      return { ok: false, error: `Unsupported Notification Preference: ${key}` };
    }
    if (typeof value !== 'boolean') {
      return { ok: false, error: `Preference ${key} Must Be True Or False` };
    }
    updates[key] = value;
  }
  return { ok: true, updates };
}

async function resolveAuthenticatedPlayer(req, res, supabase) {
  const tokenResult = await getServerUserWithFallback(req, supabase);
  if (tokenResult?.user?.id) {
    return tokenResult.user;
  }
  const cookieUser = await getUser(req, res);
  if (cookieUser?.id) {
    return cookieUser;
  }
  return null;
}

async function verifiedMarketingPhone(supabase, user) {
  const profile = await supabase.from('profiles').select('phone, phone_verified').eq('id',user.id).maybeSingle();
  if (profile.error) return null;
  return profile.data?.phone_verified === true ? marketingPhone(profile.data.phone)
    : user.phone_confirmed_at ? marketingPhone(user.phone) : null;
}

async function fetchActivePushCount(supabase, userId) {
  const { data, error } = await supabase
    .from('commander_push_subscriptions')
    .select('id, endpoint, is_active')
    .eq('user_id', userId)
    .eq('is_active', true)
    .limit(50);
  if (error) {
    console.warn('[player/my-preferences] push subscription count warning:', error.message || error);
    return 0;
  }
  const endpoints = new Set();
  for (const row of data || []) {
    if (row?.endpoint) endpoints.add(String(row.endpoint));
    else if (row?.id) endpoints.add(String(row.id));
  }
  return endpoints.size;
}

async function loadExistingPreferenceRow(supabase, userId, venueId) {
  if (venueId !== null) {
    const { data, error } = await supabase
      .from('commander_player_preferences')
      .select('id, player_id, venue_id, notification_preferences, updated_at')
      .eq('player_id', userId)
      .eq('venue_id', venueId)
      .limit(1);
    if (error) throw error;
    if (Array.isArray(data) && data.length > 0) return data[0];

    const { data: fallbackRows, error: fbErr } = await supabase
      .from('commander_player_preferences')
      .select('id, player_id, venue_id, notification_preferences, updated_at')
      .eq('player_id', userId)
      .is('venue_id', null)
      .limit(1);
    if (fbErr) throw fbErr;
    return Array.isArray(fallbackRows) && fallbackRows.length > 0 ? fallbackRows[0] : null;
  }

  const { data, error } = await supabase
    .from('commander_player_preferences')
    .select('id, player_id, venue_id, notification_preferences, updated_at')
    .eq('player_id', userId)
    .order('updated_at', { ascending: false })
    .limit(1);
  if (error) throw error;
  return Array.isArray(data) && data.length > 0 ? data[0] : null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'PUT') {
      res.setHeader('Allow', ['GET', 'PUT']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const supabase = getSupabase();
    const authUser = await resolveAuthenticatedPlayer(req, res, supabase);
    if (!authUser?.id) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Sign In Required To Manage Your Alert Preferences' },
      });
    }

    const userId = String(authUser.id);
    const webpushConfigured = isWebPushConfigured(process.env);
    const vapidPublicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || process.env.VAPID_PUBLIC_KEY || '').trim() || null;

    if (req.method === 'GET') {
      const venueParsed = parseOptionalVenueId(req.query?.venue_id);
      if (!venueParsed.ok) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: venueParsed.error },
        });
      }

      const [prefRow, activePushCount, marketingSmsPhone] = await Promise.all([
        loadExistingPreferenceRow(supabase, userId, venueParsed.value),
        fetchActivePushCount(supabase, userId),
        verifiedMarketingPhone(supabase, authUser),
      ]);

      return res.status(200).json({
        success: true,
        data: {
          player_id: userId,
          venue_id: venueParsed.value ?? prefRow?.venue_id ?? null,
          notification_preferences: normalizeNotificationPreferences(prefRow?.notification_preferences),
          marketing_sms_phone: marketingSmsPhone,
          webpush_configured: webpushConfigured,
          vapid_public_key: vapidPublicKey,
          active_push_subscriptions: activePushCount,
          updated_at: prefRow?.updated_at || null,
        },
      });
    }

    // PUT: validate and upsert strictly for (player_id = authUser.id, venue_id)
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const venueParsed = parseOptionalVenueId(body.venue_id ?? req.query?.venue_id);
    if (!venueParsed.ok) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: venueParsed.error },
      });
    }
    const venueId = venueParsed.value;

    const validated = validatePreferenceUpdates(body.notification_preferences);
    if (!validated.ok) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: validated.error },
      });
    }

    const nowIso = new Date().toISOString();
    let consentReceipt;
    if (Object.hasOwn(validated.updates, 'marketing_sms')) {
      if (venueId === null) return res.status(400).json({success:false,error:{code:'VALIDATION_ERROR',message:'Choose A Room For Marketing SMS Consent'}});
      let phone = null;
      if (validated.updates.marketing_sms) {
        phone = await verifiedMarketingPhone(supabase, authUser);
        if (!phone) return res.status(400).json({success:false,error:{code:'VALIDATION_ERROR',message:'Verify Your Account Phone Before Enabling Marketing SMS'}});
      }
      consentReceipt = {version:MARKETING_SMS_CONSENT_VERSION,source:'authenticated_player_preferences',
        accepted:validated.updates.marketing_sms,phone_verified:validated.updates.marketing_sms,recorded_at:nowIso,player_id:userId,venue_id:venueId,phone};
    }
    const mergeWithConsent = (existing) => {
      const merged = mergeNotificationPreferences(existing, validated.updates);
      if (consentReceipt) merged.marketing_sms_consent = consentReceipt;
      return merged;
    };
    let exactQuery = supabase
      .from('commander_player_preferences')
      .select('id, player_id, venue_id, notification_preferences, updated_at')
      .eq('player_id', userId);
    if (venueId !== null) {
      exactQuery = exactQuery.eq('venue_id', venueId);
    } else {
      exactQuery = exactQuery.is('venue_id', null);
    }

    const { data: exactRows, error: readErr } = await exactQuery.limit(1);
    if (readErr) {
      console.error('[player/my-preferences] read error:', readErr.message || readErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Existing Preferences' },
      });
    }

    const existingRow = Array.isArray(exactRows) && exactRows.length > 0 ? exactRows[0] : null;
    let finalMergedPrefs = mergeWithConsent(existingRow?.notification_preferences);

    let savedRow = null;
    if (existingRow) {
      let updating = supabase
        .from('commander_player_preferences')
        .update({
          notification_preferences: finalMergedPrefs,
          updated_at: nowIso,
        })
        .eq('id', existingRow.id)
        .eq('player_id', userId);
      updating = existingRow.notification_preferences == null ? updating.is('notification_preferences',null) : updating.eq('notification_preferences',JSON.stringify(existingRow.notification_preferences));
      const { data: updated, error: updErr } = await updating
        .select('id, player_id, venue_id, notification_preferences, updated_at')
        .maybeSingle();
      if (!updErr && !updated) return res.status(409).json({success:false,error:{code:'PREFERENCES_CHANGED',message:'Alert Preferences Changed. Reload Before Saving.'}});
      if (updErr) {
        console.error('[player/my-preferences] update error:', updErr.message || updErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Save Alert Preferences' },
        });
      }
      savedRow = updated;
    } else {
      const { data: inserted, error: insErr } = await supabase
        .from('commander_player_preferences')
        .insert({
          player_id: userId,
          venue_id: venueId,
          notification_preferences: finalMergedPrefs,
          updated_at: nowIso,
        })
        .select('id, player_id, venue_id, notification_preferences, updated_at')
        .maybeSingle();

      if (insErr) {
        // Fallback when unique index is on (player_id) alone or concurrent insert raced:
        // re-read the conflicting row first, merge against its real stored prefs, and update strictly by id.
        if (String(insErr.code) === '23505') {
          let conflictExactQuery = supabase
            .from('commander_player_preferences')
            .select('id, player_id, venue_id, notification_preferences, updated_at')
            .eq('player_id', userId);
          if (venueId !== null) {
            conflictExactQuery = conflictExactQuery.eq('venue_id', venueId);
          } else {
            conflictExactQuery = conflictExactQuery.is('venue_id', null);
          }

          const { data: conflictExactRows, error: conflictReadErr } = await conflictExactQuery.limit(1);
          if (conflictReadErr) {
            console.error('[player/my-preferences] conflict exact read error:', conflictReadErr.message || conflictReadErr);
            return res.status(500).json({
              success: false,
              error: { code: 'DATABASE_ERROR', message: 'Failed To Save Alert Preferences' },
            });
          }

          let conflictRow = Array.isArray(conflictExactRows) && conflictExactRows.length > 0 ? conflictExactRows[0] : null;
          const matchedExact = Boolean(conflictRow);

          if (!conflictRow) {
            const { data: fallbackRows, error: fallbackErr } = await supabase
              .from('commander_player_preferences')
              .select('id, player_id, venue_id, notification_preferences, updated_at')
              .eq('player_id', userId)
              .order('updated_at', { ascending: false })
              .limit(1);
            if (fallbackErr) {
              console.error('[player/my-preferences] conflict fallback read error:', fallbackErr.message || fallbackErr);
              return res.status(500).json({
                success: false,
                error: { code: 'DATABASE_ERROR', message: 'Failed To Save Alert Preferences' },
              });
            }
            conflictRow = Array.isArray(fallbackRows) && fallbackRows.length > 0 ? fallbackRows[0] : null;
          }

          if (!conflictRow?.id) {
            console.error('[player/my-preferences] conflict row missing after 23505');
            return res.status(500).json({
              success: false,
              error: { code: 'DATABASE_ERROR', message: 'Failed To Save Alert Preferences' },
            });
          }

          finalMergedPrefs = mergeWithConsent(conflictRow.notification_preferences);
          const updatePayload = {
            notification_preferences: finalMergedPrefs,
            updated_at: nowIso,
          };
          if (!matchedExact && venueId !== null) {
            updatePayload.venue_id = venueId;
          }

          let updatingConflict = supabase
            .from('commander_player_preferences')
            .update(updatePayload)
            .eq('id', conflictRow.id)
            .eq('player_id', userId);
          updatingConflict = conflictRow.notification_preferences == null ? updatingConflict.is('notification_preferences',null) : updatingConflict.eq('notification_preferences',JSON.stringify(conflictRow.notification_preferences));
          const { data: conflictUpdated, error: conflictErr } = await updatingConflict
            .select('id, player_id, venue_id, notification_preferences, updated_at')
            .maybeSingle();
          if (!conflictErr && !conflictUpdated) return res.status(409).json({success:false,error:{code:'PREFERENCES_CHANGED',message:'Alert Preferences Changed. Reload Before Saving.'}});
          if (conflictErr) {
            console.error('[player/my-preferences] conflict update error:', conflictErr.message || conflictErr);
            return res.status(500).json({
              success: false,
              error: { code: 'DATABASE_ERROR', message: 'Failed To Save Alert Preferences' },
            });
          }
          savedRow = conflictUpdated;
        } else {
          console.error('[player/my-preferences] insert error:', insErr.message || insErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Save Alert Preferences' },
          });
        }
      } else {
        savedRow = inserted;
      }
    }

    const activePushCount = await fetchActivePushCount(supabase, userId);

    return res.status(200).json({
      success: true,
      data: {
        player_id: userId,
        venue_id: savedRow?.venue_id ?? venueId,
        notification_preferences: normalizeNotificationPreferences(savedRow?.notification_preferences || finalMergedPrefs),
        webpush_configured: webpushConfigured,
        vapid_public_key: vapidPublicKey,
        active_push_subscriptions: activePushCount,
        updated_at: savedRow?.updated_at || nowIso,
      },
      message: 'Alert Preferences Saved',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[player/my-preferences] error reporter failed:', _loggingErr?.message || _loggingErr); }
    console.error('[player/my-preferences] unhandled error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
