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
      const [tablesRes, sessionsRes, tableSeatsRes, gamesRes] = await Promise.all([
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
        Promise.resolve(
          sb
            .from('commander_table_seats')
            .select('table_number, seat_number, player_name, status')
            .eq('venue_id', venueId)
            .eq('status', 'occupied')
            .limit(1000),
        ).catch((err) => ({ data: [], error: err })),
        Promise.resolve(
          sb
            .from('commander_games')
            .select('id, table_id, game_type, stakes, status')
            .eq('venue_id', venueId)
            .in('status', ['running', 'waiting'])
            .limit(500),
        ).catch((err) => ({ data: [], error: err })),
      ]);

      if (tablesRes.error) throw tablesRes.error;
      if (sessionsRes.error) throw sessionsRes.error;
      if (tableSeatsRes?.error) {
        console.warn('[api/games/bomb-pot-cadence] commander_table_seats warning:', tableSeatsRes.error.message || tableSeatsRes.error);
      }
      if (gamesRes?.error) {
        console.warn('[api/games/bomb-pot-cadence] commander_games warning:', gamesRes.error.message || gamesRes.error);
      }

      const cashTableRows = (Array.isArray(tablesRes.data) ? tablesRes.data : []).filter(
        (t) => t && String(t.mode || 'cash').toLowerCase() !== 'tournament',
      );
      const tableById = new Map(cashTableRows.map((t) => [String(t.id), t]));
      const activeGames = (!gamesRes?.error && Array.isArray(gamesRes?.data)) ? gamesRes.data : [];
      const gameTableMap = new Map();
      const activeGameIds = [];
      for (const g of activeGames) {
        if (!g?.id || !g?.table_id) continue;
        const tbl = tableById.get(String(g.table_id));
        if (tbl && Number.isInteger(Number(tbl.table_number))) {
          gameTableMap.set(String(g.id), Number(tbl.table_number));
          activeGameIds.push(g.id);
        }
      }

      let gameSeatRows = [];
      if (activeGameIds.length > 0) {
        try {
          const { data: gSeats, error: gSeatsErr } = await sb
            .from('commander_seats')
            .select('game_id, seat_number, player_name, status')
            .in('game_id', activeGameIds)
            .eq('status', 'occupied')
            .limit(1000);
          if (gSeatsErr) {
            console.warn('[api/games/bomb-pot-cadence] commander_seats warning:', gSeatsErr.message || gSeatsErr);
          } else if (Array.isArray(gSeats)) {
            gameSeatRows = gSeats;
          }
        } catch (gSeatEx) {
          console.warn('[api/games/bomb-pot-cadence] commander_seats exception:', gSeatEx?.message || gSeatEx);
        }
      }

      // Union occupied cash seats across commander_table_sessions, commander_table_seats, AND commander_seats
      // strictly deduplicated by (table_number, seat_number).
      const seatUnionByTable = new Map();
      const addSeatCandidate = (rawTableNum, rawSeatNum, rawPlayerName) => {
        const tNum = Number(rawTableNum);
        const sNum = Number(rawSeatNum);
        if (!Number.isInteger(tNum) || tNum <= 0 || !Number.isInteger(sNum) || sNum <= 0) return;
        if (!seatUnionByTable.has(tNum)) seatUnionByTable.set(tNum, new Map());
        const tableSeatMap = seatUnionByTable.get(tNum);
        const existing = tableSeatMap.get(sNum);
        const cleanName = rawPlayerName ? String(rawPlayerName).trim() : null;
        if (!existing || (!existing.player_name && cleanName)) {
          tableSeatMap.set(sNum, {
            seat_number: sNum,
            player_name: cleanName || existing?.player_name || null,
            status: 'occupied',
          });
        }
      };

      for (const sess of Array.isArray(sessionsRes.data) ? sessionsRes.data : []) {
        addSeatCandidate(sess?.table_number, sess?.seat_number, sess?.player_name);
      }
      for (const ts of (!tableSeatsRes?.error && Array.isArray(tableSeatsRes?.data)) ? tableSeatsRes.data : []) {
        addSeatCandidate(ts?.table_number, ts?.seat_number, ts?.player_name);
      }
      for (const gs of gameSeatRows) {
        const mappedTableNum = gameTableMap.get(String(gs?.game_id));
        if (mappedTableNum) {
          addSeatCandidate(mappedTableNum, gs?.seat_number, gs?.player_name);
        }
      }

      const activeTables = cashTableRows.map((t) => {
        const tNum = Number(t.table_number);
        const seatMap = seatUnionByTable.get(tNum);
        return {
          id: t.id,
          table_number: tNum,
          game_type: t.game_type,
          stakes: t.stakes,
          seats: seatMap ? Array.from(seatMap.values()) : [],
        };
      });

      const splashAmountDollars = Math.max(1, Number(body.splash_amount_dollars) || 100);
      const roundKey = String(body.round_key || `${venueId}:${Date.now()}`).trim();
      const seedSecret =
        process.env.COMMANDER_STAFF_SESSION_SECRET
        || crypto.randomBytes(32).toString('hex');

      const draw = selectProvablyFairSplashPotSeat({
        activeTables,
        seedSecret,
        roundKey,
      });

      const triggeredAt = new Date().toISOString();
      const persistedDraw = {
        ...draw,
        splash_amount_dollars: splashAmountDollars,
        triggered_at: triggeredAt,
      };
      const existingRawBombCfg =
        settingsRow?.bomb_pot_config && typeof settingsRow.bomb_pot_config === 'object'
          ? settingsRow.bomb_pot_config
          : currentConfig;
      try {
        const { error: persistErr } = await sb
          .from('commander_venue_settings')
          .upsert(
            {
              venue_id: venueId,
              bomb_pot_config: {
                ...existingRawBombCfg,
                last_splash_pot_draw: persistedDraw,
              },
              updated_at: triggeredAt,
              updated_by: staff.id || null,
            },
            { onConflict: 'venue_id' },
          );
        if (persistErr) {
          console.warn('[api/games/bomb-pot-cadence] splash draw persist warning:', persistErr.message || persistErr);
        } else {
          clearVenueSettingsCache(venueId);
        }
      } catch (persistEx) {
        console.warn('[api/games/bomb-pot-cadence] splash draw persist exception:', persistEx?.message || persistEx);
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          splash_amount_dollars: splashAmountDollars,
          draw: persistedDraw,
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
