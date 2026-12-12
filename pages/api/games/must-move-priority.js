/**
 * Must-Move Feeder Chain Priority Reorder API
 * GET  /api/commander/games/must-move-priority?venue_id=X - Read persisted
 *      `must_move_priority` and `must_move_notice` settings for active venue games.
 * POST /api/commander/games/must-move-priority - Reorder feeder tables for a
 *      main game by updating `commander_games.settings.must_move_priority` (1, 2, 3...)
 *      and writing an audit log entry.
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue`; `SUPERVISOR_ROLES` on write)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FEEDERS_PER_CHAIN = 25;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/must-move-priority');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pure helper: checks whether `feederId` feeds into `mainGameId` directly or via
 * intermediate feeders in the same venue chain (cycle-safe).
 */
export function isFeederForMainGame(feederId, mainGameId, gamesById) {
  const targetId = String(mainGameId);
  const visited = new Set([String(feederId)]);
  let current = gamesById.get(String(feederId));
  let hops = 0;

  while (current && current.is_must_move && current.parent_game_id && hops < 25) {
    const parentId = String(current.parent_game_id);
    if (parentId === targetId) return true;
    if (visited.has(parentId)) return false;
    visited.add(parentId);
    current = gamesById.get(parentId);
    hops += 1;
  }
  return false;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'PUT') {
      res.setHeader('Allow', ['GET', 'POST', 'PUT']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? staff.venue_id)
      : (body.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Must-Move Priority')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const { data: activeGames, error: readErr } = await supabase
        .from('commander_games')
        .select('id, settings')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'running'])
        .limit(200);

      if (readErr) {
        console.error('[must-move-priority] Read error:', readErr.message || readErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Must-Move Priorities' },
        });
      }

      const settingsByGame = {};
      for (const g of activeGames || []) {
        const s = g?.settings && typeof g.settings === 'object' && !Array.isArray(g.settings) ? g.settings : {};
        settingsByGame[String(g.id)] = {
          must_move_priority: Number.isInteger(Number(s.must_move_priority)) ? Number(s.must_move_priority) : null,
          must_move_notice: s.must_move_notice && typeof s.must_move_notice === 'object' ? s.must_move_notice : null,
        };
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          settings_by_game: settingsByGame,
        },
      });
    }

    // POST / PUT — supervisor role + venue manage_must_move permission required
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Reordering Must-Move Priority')) return;
    if (!(await enforceVenueFloorPermission(supabase, res, staff, 'manage_must_move', 'Reordering Must-Move Priority'))) return;

    const mainGameId = typeof body.main_game_id === 'string' ? body.main_game_id.trim() : '';
    const rawOrdered = Array.isArray(body.ordered_feeder_ids) ? body.ordered_feeder_ids : null;

    if (!UUID_RE.test(mainGameId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Main Game ID Is Required' },
      });
    }

    if (!rawOrdered || rawOrdered.length === 0 || rawOrdered.length > MAX_FEEDERS_PER_CHAIN) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Provide Between 1 And 25 Feeder Game IDs' },
      });
    }

    const orderedFeederIds = rawOrdered.map((id) => (typeof id === 'string' ? id.trim() : ''));
    if (orderedFeederIds.some((id) => !UUID_RE.test(id))) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Every Feeder Game ID Must Be A Valid UUID' },
      });
    }

    const uniqueFeeders = new Set(orderedFeederIds.map((id) => id.toLowerCase()));
    if (uniqueFeeders.size !== orderedFeederIds.length) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Feeder Game IDs Must Be Distinct' },
      });
    }

    if (uniqueFeeders.has(mainGameId.toLowerCase())) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Main Game Cannot Be Listed As A Feeder' },
      });
    }

    const targetIds = [mainGameId, ...orderedFeederIds];

    // Load targeted games directly (without venue filter first so cross-venue IDs return 403 fail-closed)
    // AND load active venue games so multi-hop parent chains can be verified completely.
    const [targetRes, venueActiveRes] = await Promise.all([
      supabase
        .from('commander_games')
        .select('id, venue_id, table_id, status, is_must_move, parent_game_id, settings')
        .in('id', targetIds)
        .limit(50),
      supabase
        .from('commander_games')
        .select('id, venue_id, table_id, status, is_must_move, parent_game_id, settings')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'running'])
        .limit(200),
    ]);

    if (targetRes.error || venueActiveRes.error) {
      console.error(
        '[must-move-priority] Game lookup failed:',
        targetRes.error?.message,
        venueActiveRes.error?.message
      );
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Must-Move Games' },
      });
    }

    const targetGames = Array.isArray(targetRes.data) ? targetRes.data : [];
    const targetById = new Map(targetGames.map((g) => [String(g.id).toLowerCase(), g]));

    for (const id of targetIds) {
      const found = targetById.get(id.toLowerCase());
      if (!found) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'One Or More Must-Move Games Were Not Found' },
        });
      }
      if (denyCrossVenue(res, staff, found, 'Must-Move Game')) return;
    }

    const mainGame = targetById.get(mainGameId.toLowerCase());
    if (!['waiting', 'running'].includes(mainGame.status)) {
      return res.status(409).json({
        success: false,
        error: { code: 'GAME_CLOSED', message: 'Main Game Is No Longer Active' },
      });
    }

    const venueGamesMap = new Map();
    for (const g of [...(venueActiveRes.data || []), ...targetGames]) {
      if (String(g.venue_id) === String(venueId)) {
        venueGamesMap.set(String(g.id), g);
      }
    }

    for (const fid of orderedFeederIds) {
      const feeder = targetById.get(fid.toLowerCase());
      if (!['waiting', 'running'].includes(feeder.status)) {
        return res.status(409).json({
          success: false,
          error: { code: 'GAME_CLOSED', message: 'Every Feeder Game Must Be Active' },
        });
      }
      if (!isFeederForMainGame(feeder.id, mainGame.id, venueGamesMap)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_FEEDER',
            message: 'Every Specified Game Must Be Linked As A Feeder For This Main Game',
          },
        });
      }
    }

    // Update settings.must_move_priority (1, 2, 3...) preserving all existing settings keys
    const updatedPriorities = [];
    for (let idx = 0; idx < orderedFeederIds.length; idx += 1) {
      const feeder = targetById.get(orderedFeederIds[idx].toLowerCase());
      const existingSettings =
        feeder.settings && typeof feeder.settings === 'object' && !Array.isArray(feeder.settings)
          ? { ...feeder.settings }
          : {};
      const nextPriority = idx + 1;
      const nextSettings = {
        ...existingSettings,
        must_move_priority: nextPriority,
      };

      const { data: savedRow, error: updErr } = await supabase
        .from('commander_games')
        .update({ settings: nextSettings })
        .eq('id', feeder.id)
        .eq('venue_id', venueId)
        .select('id, settings')
        .maybeSingle();

      if (updErr || !savedRow) {
        console.error('[must-move-priority] Update error for game', feeder.id, updErr?.message || updErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Save Feeder Priority Order' },
        });
      }

      updatedPriorities.push({
        game_id: feeder.id,
        must_move_priority: nextPriority,
      });
    }

    // Log audit event
    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staff.id || null,
      user_id: staff.user_id || staff.linked_user_id || null,
      actor_type: 'staff',
      actor_name: staff.display_name || staff.name || 'Floor Staff',
      action: 'must_move_priority_reordered',
      action_category: 'game',
      target_type: 'commander_games',
      target_id: String(mainGame.id),
      target_name: `Must-Move Chain (${orderedFeederIds.length} Feeders)`,
      status: 'success',
      metadata: {
        main_game_id: mainGame.id,
        ordered_feeder_ids: orderedFeederIds,
        priorities: updatedPriorities,
      },
    });
    if (auditErr) {
      console.warn('[must-move-priority] Audit log insert warning:', auditErr.message || auditErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        main_game_id: mainGame.id,
        priorities: updatedPriorities,
        message: 'Must-Move Feeder Priority Updated',
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[must-move-priority] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[must-move-priority] Error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
