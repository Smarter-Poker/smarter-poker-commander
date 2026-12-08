/**
 * Commander Games API - POST /api/commander/games
 * Create a new cash game, link table atomically, and initialize seats.
 * Rolls back partial table/game state on any step failure (zero orphaned tables).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export const VALID_GAME_TYPES = [
  'nlh', 'nlhe', 'plo', 'plo4', 'plo5', 'plo6', 'plo8',
  'omaha', 'omaha8', 'o8', 'omaha_hi_lo', 'bigo', 'big_o',
  'limit', 'lhe', 'stud', 'stud8', 'razz', 'horse', 'mixed',
  'sd', 'short_deck', 'draw', '2-7', 'badugi', 'pineapple', 'other',
];

export function normalizeGameType(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\s+/g, '_');
}

// Auth: STAFF_WRITE - verified staff session required for POST
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _authResult = await guardWriteStaff(req, res);
    if (!_authResult) return;
    // Opening a game is floor/manager work; a dealer or cashier session used to
    // open one through this route (wave-2 QA A14).
    if (req.method === 'POST' && denyUnlessRole(res, _authResult, SUPERVISOR_ROLES, 'Opening A Game')) return;

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    try {
      const {
        venue_id,
        table_id,
        game_type,
        stakes,
        min_buyin,
        max_buyin,
        max_players = 9,
        is_must_move = false,
        parent_game_id,
        settings = {},
      } = req.body || {};

      const effectiveVenueId = venue_id || (_authResult && typeof _authResult === 'object' ? _authResult.venue_id : null);
      const normalizedGameType = normalizeGameType(game_type);
      const trimmedStakes = String(stakes || '').trim();

      if (!effectiveVenueId || !normalizedGameType || !trimmedStakes) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Venue ID, Game Type, And Stakes Are Required',
          },
        });
      }

      // Fail-closed multi-tenant ownership enforcement
      if (denyCrossVenue(res, _authResult, { venue_id: effectiveVenueId }, 'Game')) return;

      // Validate game type against built-in standard poker list OR venue's configured commander_game_types
      let isValidGameType = VALID_GAME_TYPES.includes(normalizedGameType);
      if (!isValidGameType) {
        const { data: customType, error: customTypeErr } = await getSupabase()
          .from('commander_game_types')
          .select('id, short_code')
          .eq('venue_id', effectiveVenueId)
          .ilike('short_code', normalizedGameType)
          .limit(1)
          .maybeSingle();
        if (customTypeErr) throw customTypeErr;
        if (customType) isValidGameType = true;
      }

      if (!isValidGameType) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `Invalid Game Type. Supported Types Include: ${VALID_GAME_TYPES.slice(0, 14).join(', ').toUpperCase()}`,
          },
        });
      }

      const safeMaxPlayers = Math.min(10, Math.max(2, parseInt(max_players, 10) || 9));

      // Verify venue exists and has Commander enabled
      const { data: venue, error: venueError } = await getSupabase()
        .from('poker_venues')
        .select('id, commander_enabled')
        .eq('id', effectiveVenueId)
        .maybeSingle();

      if (venueError || !venue) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Venue Not Found' },
        });
      }

      if (!venue.commander_enabled) {
        return res.status(400).json({
          success: false,
          error: { code: 'VENUE_NOT_COMMANDER', message: 'Venue Is Not Using Commander' },
        });
      }

      // Verify parent_game_id belongs to this venue when must-move linking is requested
      let resolvedParentGameId = null;
      if (is_must_move && parent_game_id) {
        const { data: parentGame, error: parentGameErr } = await getSupabase()
          .from('commander_games')
          .select('id, venue_id, status')
          .eq('id', parent_game_id)
          .eq('venue_id', effectiveVenueId)
          .maybeSingle();
        if (parentGameErr) throw parentGameErr;

        if (!parentGame) {
          return res.status(404).json({
            success: false,
            error: { code: 'PARENT_GAME_NOT_FOUND', message: 'Parent Main Game Not Found For Must-Move Link' },
          });
        }
        resolvedParentGameId = parentGame.id;
      }

      // If table_id provided, verify table belongs to venue, is not assigned to a tournament, and is available
      let priorTableState = null;
      if (table_id) {
        const { data: table, error: tableError } = await getSupabase()
          .from('commander_tables')
          .select('id, venue_id, status, mode, table_purpose, tournament_id, game_type, stakes, current_game_id')
          .eq('id', table_id)
          .eq('venue_id', effectiveVenueId)
          .maybeSingle();

        if (tableError || !table) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Table Not Found' },
          });
        }

        if (table.mode === 'tournament' || table.table_purpose === 'tournament' || table.tournament_id) {
          return res.status(409).json({
            success: false,
            error: { code: 'TABLE_TOURNAMENT_CONFLICT', message: 'Table Is Currently Assigned To A Tournament' },
          });
        }

        if (table.status && table.status !== 'available') {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Table Is Not Available' },
          });
        }

        priorTableState = {
          status: table.status || 'available',
          current_game_id: table.current_game_id || null,
          mode: table.mode || 'inactive',
          table_purpose: table.table_purpose || null,
          game_type: table.game_type || null,
          stakes: table.stakes || null,
        };
      }

      // 1. Create the game record first (never flip table to in_use before game succeeds)
      const { data: game, error: gameError } = await getSupabase()
        .from('commander_games')
        .insert({
          venue_id: effectiveVenueId,
          table_id: table_id || null,
          game_type: normalizedGameType,
          stakes: trimmedStakes,
          min_buyin: min_buyin || null,
          max_buyin: max_buyin || null,
          max_players: safeMaxPlayers,
          is_must_move: Boolean(is_must_move && resolvedParentGameId),
          parent_game_id: resolvedParentGameId,
          settings,
          status: 'waiting',
          current_players: 0,
        })
        .select()
        .maybeSingle();

      if (gameError || !game) {
        console.warn('Commander game create error:', gameError);
        // Ensure table stays rolled back to available if anything ever pre-marked it
        if (table_id && priorTableState) {
          try {
            noteWrite(await getSupabase()
              .from('commander_tables')
              .update(priorTableState)
              .eq('id', table_id)
              .eq('venue_id', effectiveVenueId), 'games/index:commander_tables.update');
          } catch (rbErr) {
            console.warn('Commander table rollback error:', rbErr?.message || rbErr);
          }
        }
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Create Game' },
        });
      }

      // 2. Claim table atomically with optimistic status='available' predicate to prevent TOCTOU double-booking
      if (table_id) {
        const { data: claimedTable, error: tableUpdateErr } = await getSupabase()
          .from('commander_tables')
          .update({
            status: 'in_use',
            current_game_id: game.id,
            mode: 'cash',
            table_purpose: 'cash_game',
            game_type: normalizedGameType,
            stakes: trimmedStakes,
          })
          .eq('id', table_id)
          .eq('venue_id', effectiveVenueId)
          .eq('status', 'available')
          .select('id')
          .maybeSingle();

        if (tableUpdateErr || !claimedTable) {
          console.warn('Commander table claim failed, rolling back game:', tableUpdateErr || 'table already claimed');
          try {
            const { error: rbGameErr } = await getSupabase()
              .from('commander_games')
              .update({ status: 'closed', closed_at: new Date().toISOString() })
              .eq('id', game.id)
              .eq('venue_id', effectiveVenueId);
            if (rbGameErr) console.warn('Commander game rollback error:', rbGameErr?.message || rbGameErr);
          } catch (rbErr) {
            console.warn('Commander game rollback error:', rbErr?.message || rbErr);
          }
          if (!tableUpdateErr && !claimedTable) {
            return res.status(409).json({
              success: false,
              error: { code: 'TABLE_ALREADY_IN_USE', message: 'Table Was Just Opened By Another Device. Refresh And Pick Another Table.' },
            });
          }
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Assign Table To New Game' },
          });
        }
      }

      // 3. Initialize empty seats; roll back table + game if seat initialization fails
      const seats = [];
      for (let i = 1; i <= safeMaxPlayers; i++) {
        seats.push({
          game_id: game.id,
          seat_number: i,
          status: 'empty',
        });
      }

      const { error: seatsErr } = await getSupabase().from('commander_seats').insert(seats);
      if (seatsErr) {
        console.warn('Commander seat initialization failed, rolling back table and game:', seatsErr);
        try {
          if (table_id && priorTableState) {
            noteWrite(await getSupabase()
              .from('commander_tables')
              .update(priorTableState)
              .eq('id', table_id)
              .eq('venue_id', effectiveVenueId), 'games/index:commander_tables.update');
          }
          noteWrite(await getSupabase()
            .from('commander_games')
            .update({ status: 'closed', closed_at: new Date().toISOString() })
            .eq('id', game.id)
            .eq('venue_id', effectiveVenueId), 'games/index:commander_games.update');
        } catch (rbErr) {
          console.warn('Commander rollback error:', rbErr?.message || rbErr);
        }
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Initialize Seats For Game' },
        });
      }

      return res.status(201).json({
        success: true,
        data: { game },
      });
    } catch (error) {
      console.warn('Commander games API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
