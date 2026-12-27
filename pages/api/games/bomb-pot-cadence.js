/**
 * Synchronized Dealer-Push Bomb-Pot & Provably Fair Splash-Pot Cadence API
 * Phase 3 Wave 2 - Item #12
 *
 * GET  /api/commander/games/bomb-pot-cadence
 *      Returns active `bomb_pot_config` from `commander_venue_settings` and
 *      next dealer-push trigger status.
 * POST /api/commander/games/bomb-pot-cadence
 *      `update_config` - saves room-wide bomb-pot cadence rules.
 *      `trigger_splash_pot` - executes HMAC-SHA256 provably fair table & seat draw.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { SUPERVISOR_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { clearVenueSettingsCache } from '../../../src/lib/commander/venueSettings';
import {
  evaluateBombPotOnDealerPush,
  normalizeBombPotConfig,
  selectProvablyFairSplashPotSeat,
} from '../../../src/lib/commander/bombPotCadence';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/bomb-pot-cadence');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id;
    const venueId = Number(rawVenueId ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Bomb-Pot Cadence')) return;

    const sb = getSupabase();

    const { data: settingsRow, error: readErr } = await sb
      .from('commander_venue_settings')
      .select('venue_id, bomb_pot_config')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (readErr) throw readErr;

    const currentConfig = normalizeBombPotConfig(settingsRow?.bomb_pot_config || {});

    if (req.method === 'GET') {
      const nextPreview = evaluateBombPotOnDealerPush({
        bombPotConfig: currentConfig,
        pushIndex: currentConfig.push_counter + 1,
        nowMs: Date.now(),
      });
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          config: currentConfig,
          next_push_preview: nextPreview,
        },
      });
    }

    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Managing Bomb-Pot & Splash-Pot Cadence')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'update_config').trim().toLowerCase();

    if (action === 'update_config') {
      const merged = normalizeBombPotConfig({
        ...currentConfig,
        ...(body.config && typeof body.config === 'object' ? body.config : body),
      });

      const { data: saved, error: saveErr } = await sb
        .from('commander_venue_settings')
        .upsert(
          {
            venue_id: venueId,
            bomb_pot_config: merged,
            updated_at: new Date().toISOString(),
            updated_by: staff.id || null,
          },
          { onConflict: 'venue_id' },
        )
        .select('venue_id, bomb_pot_config')
        .maybeSingle();

      if (saveErr) throw saveErr;
      clearVenueSettingsCache(venueId);

      const effective = normalizeBombPotConfig(saved?.bomb_pot_config || merged);
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          config: effective,
          next_push_preview: evaluateBombPotOnDealerPush({
            bombPotConfig: effective,
            pushIndex: effective.push_counter + 1,
            nowMs: Date.now(),
          }),
        },
      });
    }

    if (action === 'trigger_splash_pot') {
      const [tablesRes, sessionsRes] = await Promise.all([
        sb
          .from('commander_tables')
          .select('id, table_number, game_type, stakes, mode, status')
          .eq('venue_id', venueId)
          .eq('status', 'in_use')
          .order('table_number', { ascending: true })
          .limit(500),
        sb
          .from('commander_table_sessions')
          .select('table_number, seat_number, player_name, status')
          .eq('venue_id', venueId)
          .in('status', ['active', 'meal_break', 'paused'])
          .limit(1000),
      ]);

      if (tablesRes.error) throw tablesRes.error;
      if (sessionsRes.error) throw sessionsRes.error;

      const sessionsByTable = new Map();
      for (const sess of Array.isArray(sessionsRes.data) ? sessionsRes.data : []) {
        const key = Number(sess.table_number);
        if (!sessionsByTable.has(key)) sessionsByTable.set(key, []);
        sessionsByTable.get(key).push({
          seat_number: Number(sess.seat_number),
          player_name: sess.player_name || null,
          status: 'occupied',
        });
      }

      const activeTables = (Array.isArray(tablesRes.data) ? tablesRes.data : [])
        .filter((t) => String(t.mode || 'cash').toLowerCase() !== 'tournament')
        .map((t) => ({
          id: t.id,
          table_number: Number(t.table_number),
          game_type: t.game_type,
          stakes: t.stakes,
          seats: sessionsByTable.get(Number(t.table_number)) || [],
        }));

      const roundKey = String(body.round_key || `${venueId}:${Date.now()}`).trim();
      const seedSecret =
        process.env.COMMANDER_STAFF_SESSION_SECRET
        || crypto.randomBytes(32).toString('hex');

      const draw = selectProvablyFairSplashPotSeat({
        activeTables,
        seedSecret,
        roundKey,
      });

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          splash_amount_dollars: Math.max(1, Number(body.splash_amount_dollars) || 100),
          draw,
        },
      });
    }

    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_ACTION', message: 'Action Must Be update_config Or trigger_splash_pot' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/games/bomb-pot-cadence] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
