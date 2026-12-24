/**
 * Tournament Break Push Alert Subscription API
 * POST /api/commander/tournaments/[id]/break-alert
 *
 * Public rate-limited endpoint allowing players on the public clock page
 * to register a Web Push subscription (or browser notification ack) for
 * 2-minute break-ending alerts (sent by src/lib/commander/breakEndingPush.js),
 * or to take it off again (`enabled: false`).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError, withApiErrorHandler } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { isBrowserPushEndpoint } from '../../../../src/lib/commander/pushEndpoint';
import { pushDeviceToken } from '../../../../src/lib/commander/pushDeviceToken';

const ACTIVE_TOURNAMENT_STATUSES = new Set([
  'scheduled',
  'registration',
  'registering',
  'running',
  'paused',
  'break',
  'final_table',
  'hand_for_hand',
]);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/break-alert');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: PUBLIC - rate-limited player opt-in for break return alerts
async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const { id: tournamentId } = req.query || {};
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const channel = typeof body.channel === 'string' ? body.channel.trim().toLowerCase() : '';
    const sub = body.subscription && typeof body.subscription === 'object' && !Array.isArray(body.subscription)
      ? body.subscription
      : null;

    if (!sub && channel !== 'browser') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Web Push Subscription Or Browser Channel Required' },
      });
    }

    let cleanEndpoint = '';
    let cleanKeys = null;
    if (sub) {
      cleanEndpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
      const p256dh = typeof sub.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
      const auth = typeof sub.keys?.auth === 'string' ? sub.keys.auth.trim() : '';
      if (!isBrowserPushEndpoint(cleanEndpoint) || !p256dh || !auth) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Web Push Subscription Requires HTTPS Endpoint And Encryption Keys' },
        });
      }
      cleanKeys = { p256dh, auth };
    }

    const supabase = getSupabase();
    const { data: tournament, error: tErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, status')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      console.warn('[break-alert] tournament lookup error:', tErr.message || tErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Verify Tournament' },
      });
    }
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (!ACTIVE_TOURNAMENT_STATUSES.has(String(tournament.status || '').toLowerCase())) {
      return res.status(409).json({
        success: false,
        error: { code: 'TOURNAMENT_INACTIVE', message: 'Tournament Is Not Active' },
      });
    }

    if (sub) {
      const nowIso = new Date().toISOString();
      const subscriptionData = {
        endpoint: cleanEndpoint,
        keys: cleanKeys,
        tournament_id: tournament.id,
        lead_minutes: 2,
        locale: body.locale === 'es' ? 'es' : 'en',
      };

      const { data: existingSub, error: lookupErr } = await supabase
        .from('commander_push_subscriptions')
        .select('id, user_id, subscription_data')
        .eq('venue_id', tournament.venue_id)
        .eq('endpoint', cleanEndpoint)
        .maybeSingle();

      if (lookupErr) {
        console.warn('[break-alert] subscription lookup error:', lookupErr.message || lookupErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Save Break Alert Subscription' },
        });
      }

      if (body.enabled === false) {
        // Off for this event only. A phone that also gets the player's own alerts keeps those.
        if (existingSub?.subscription_data?.tournament_id === tournament.id) {
          const { tournament_id: _off, ...kept } = existingSub.subscription_data;
          const { error: offErr } = await supabase
            .from('commander_push_subscriptions')
            .update({ subscription_data: kept, ...(existingSub.user_id ? {} : { is_active: false }), updated_at: nowIso })
            .eq('id', existingSub.id);
          if (offErr) {
            console.warn('[break-alert] turn off error:', offErr.message || offErr);
            return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Turn Off Break Alerts' } });
          }
        }
        return res.status(200).json({ success: true, data: { subscribed: false } });
      }

      if (existingSub?.id) {
        const { error: updErr } = await supabase
          .from('commander_push_subscriptions')
          .update({
            subscription_data: subscriptionData,
            device_type: 'web',
            device_name: 'Tournament Break Alert',
            is_active: true,
            last_used: nowIso,
            updated_at: nowIso,
          })
          .eq('id', existingSub.id);
        if (updErr) {
          console.warn('[break-alert] subscription update error:', updErr.message || updErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DB_ERROR', message: 'Failed To Update Break Alert Subscription' },
          });
        }
      } else {
        const { error: insErr } = await supabase
          .from('commander_push_subscriptions')
          .insert({
            venue_id: tournament.venue_id,
            endpoint: cleanEndpoint,
            device_token: pushDeviceToken(cleanEndpoint),
            subscription_data: subscriptionData,
            device_type: 'web',
            device_name: 'Tournament Break Alert',
            is_active: true,
            last_used: nowIso,
            updated_at: nowIso,
          });
        if (insErr) {
          console.warn('[break-alert] subscription insert error:', insErr.message || insErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DB_ERROR', message: 'Failed To Save Break Alert Subscription' },
          });
        }
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        subscribed: Boolean(sub) && body.enabled !== false,
        leadMinutes: 2,
      },
    });
  } catch (err) {
    reportApiError(err, req);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
    return undefined;
  }
}

export default withApiErrorHandler(handler);
