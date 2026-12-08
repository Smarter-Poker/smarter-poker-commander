/**
 * Table Assignment API
 * GET  /api/commander/table-assignments - List all tables with current assignments
 * PUT  /api/commander/table-assignments - Assign one or multiple tables to a mode (inactive/cash/tournament)
 * POST /api/commander/table-assignments - Close a table (end all sessions, set inactive)
 *
 * Auth: supervisors and up (guardStaff + role check) - uses x-staff-session header for Commander staff PIN & owner sessions.
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../src/lib/commander/roleGuard';
import { LIVE_SEAT_STATUSES } from '../../src/lib/commander/tournamentSeating';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('table-assignments');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeStakesKey(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

function normalizeGameKey(gameType) {
  return String(gameType || '').trim().toLowerCase().replace(/\s+/g, '_');
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Floor and dual-rate staff are given the Table Assignments screen, so the
    // route must answer them too (it was manager-only and returned 403).
    const _g = await guardStaff(req, res); if (!_g) return;
    if (denyUnlessRole(res, _g, SUPERVISOR_ROLES, 'Table Assignments')) return;

    try {
      const venueId = _g.venue_id;
      if (!venueId) return res.status(403).json({ success: false, error: 'Could Not Determine Venue' });

      const staffUserId = _g.user_id || _g.linked_user_id || _g.id || null;

      if (req.method === 'GET') return handleGet(req, res, venueId);
      if (req.method === 'PUT') return handlePut(req, res, venueId, staffUserId);
      if (req.method === 'POST') return handleClose(req, res, venueId, staffUserId);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    } catch (err) {
      console.warn('Table assignment error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

// GET: List all tables with their current assignments + active game info
async function handleGet(req, res, venueId) {
  const { data: tables, error } = await getSupabase()
    .from('commander_tables')
    .select('*')
    .eq('venue_id', venueId)
    .order('table_number')
    .limit(200);

  if (error) return res.status(500).json({ success: false, error: 'Failed To Fetch Tables' });

  const { data: games, error: gamesErr } = await getSupabase()
    .from('commander_games')
    .select('id, table_id, game_type, stakes, current_players, max_players, status, started_at')
    .eq('venue_id', venueId)
    .in('status', ['waiting', 'running']);
  if (gamesErr) console.warn('[table-assignments] games fetch warning:', gamesErr?.message || gamesErr);

  const { data: tournaments, error: tournErr } = await getSupabase()
    .from('commander_tournaments')
    .select('id, name, status, tournament_type, variant, buyin_amount, max_entries')
    .eq('venue_id', venueId)
    .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table'])
    .order('created_at', { ascending: false });
  if (tournErr) console.warn('[table-assignments] tournaments fetch warning:', tournErr?.message || tournErr);

  // Count all live sessions (active, paused, meal_break) with 5000 limit
  const { data: sessions, error: sessErr } = await getSupabase()
    .from('commander_table_sessions')
    .select('table_number')
    .eq('venue_id', venueId)
    .in('status', ['active', 'paused', 'meal_break'])
    .limit(5000);
  if (sessErr) console.warn('[table-assignments] sessions fetch warning:', sessErr?.message || sessErr);

  const sessionCounts = {};
  (sessions || []).forEach(s => {
    sessionCounts[s.table_number] = (sessionCounts[s.table_number] || 0) + 1;
  });

  const gamesByTableId = {};
  (games || []).forEach(g => {
    if (!gamesByTableId[g.table_id]) gamesByTableId[g.table_id] = [];
    gamesByTableId[g.table_id].push(g);
  });

  const enriched = (tables || []).map(t => {
    const activeGames = gamesByTableId[t.id] || [];
    const activeGame = activeGames.find(g => ['running', 'active', 'waiting'].includes(g.status));

    let mode = t.mode || 'inactive';
    let gameType = t.game_type || null;
    let stakes = t.stakes || null;
    let activePlayers = sessionCounts[t.table_number] || 0;
    let currentGameId = t.current_game_id || null;
    let tournamentId = t.tournament_id || null;

    if (activeGame) {
      if (mode === 'inactive') mode = 'cash';
      gameType = activeGame.game_type || gameType;
      stakes = activeGame.stakes || stakes;
      activePlayers = Math.max(activeGame.current_players || 0, activePlayers);
      currentGameId = activeGame.id;
    }

    if (tournamentId && mode !== 'tournament') {
      mode = 'tournament';
    }

    const maxSeats = t.max_seats || 9;
    return {
      id: t.id,
      table_number: t.table_number,
      table_name: t.table_name || `Table ${t.table_number}`,
      max_seats: maxSeats,
      status: t.status || 'available',
      mode,
      game_type: gameType,
      stakes,
      tournament_id: tournamentId,
      current_game_id: currentGameId,
      active_players: activePlayers,
      open_seats: Math.max(0, maxSeats - activePlayers),
      is_active: t.is_active !== false,
      label: t.label || null,
    };
  });

  return res.status(200).json({
    success: true,
    data: {
      tables: enriched,
      tournaments: tournaments || [],
    },
  });
}

/**
 * Synchronously close active cash games, vacate commander_seats, clear commander_table_seats,
 * and end ALL active/paused/meal_break commander_table_sessions for a physical table.
 */
async function teardownTableCashState({ venueId, tableId, tableNumber, closedGameIds = [], nowIso }) {
  const { error: closeGameErr } = await getSupabase()
    .from('commander_games')
    .update({ status: 'closed', closed_at: nowIso, current_players: 0 })
    .eq('table_id', tableId)
    .eq('venue_id', venueId)
    .in('status', ['waiting', 'running']);
  if (closeGameErr) {
    console.warn('[table-assignments] close games warning:', closeGameErr?.message || closeGameErr);
  }

  if (closedGameIds.length > 0) {
    const { error: seatErr } = await getSupabase()
      .from('commander_seats')
      .update({ status: 'empty', player_id: null, player_name: null, buyin_amount: null, seated_at: null })
      .in('game_id', closedGameIds);
    if (seatErr) {
      console.warn('[table-assignments] vacate seats warning:', seatErr?.message || seatErr);
    }
  }

  if (tableNumber !== null && tableNumber !== undefined) {
    const { error: sessErr } = await getSupabase()
      .from('commander_table_sessions')
      .update({ status: 'ended', ended_at: nowIso })
      .eq('venue_id', venueId)
      .eq('table_number', tableNumber)
      .in('status', ['active', 'paused', 'meal_break']);
    if (sessErr) {
      console.warn('[table-assignments] end sessions warning:', sessErr?.message || sessErr);
    }

    const { error: tsErr } = await getSupabase()
      .from('commander_table_seats')
      .update({ status: 'empty', player_name: null, member_id: null, seated_at: null })
      .eq('venue_id', venueId)
      .eq('table_number', tableNumber);
    if (tsErr) {
      console.warn('[table-assignments] clear table_seats warning:', tsErr?.message || tsErr);
    }
  }
}

async function assignSingleTable({ tableId, mode, gameType, stakes, tournamentId, venueId }) {
  const { data: table, error: tableErr } = await getSupabase()
    .from('commander_tables')
    .select('*')
    .eq('id', tableId)
    .eq('venue_id', venueId)
    .maybeSingle();

  if (tableErr) {
    console.error('[table-assignments] Table lookup error:', tableErr.message || tableErr);
    return { status: 500, body: { success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } } };
  }

  if (!table) {
    return { status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'Table Not Found' } } };
  }

  // Refuse to reassign a table out from under live tournament players
  const leavingTournament = table.tournament_id &&
    (mode !== 'tournament' || String(tournamentId || '') !== String(table.tournament_id));

  if (leavingTournament) {
    const { data: seatedPlayers, error: seatedErr } = await getSupabase()
      .from('commander_tournament_entries')
      .select('player_name, seat_number')
      .eq('tournament_id', table.tournament_id)
      .eq('table_number', table.table_number)
      .in('status', LIVE_SEAT_STATUSES)
      .limit(20);

    if (seatedErr) {
      console.error('[table-assignments] seated-player check failed', {
        table_id: tableId, code: seatedErr.code, message: seatedErr.message,
      });
      return {
        status: 500,
        body: {
          success: false,
          error: { code: 'DB_ERROR', message: 'Could Not Verify Whether Players Are Seated At This Table' },
        },
      };
    }

    if (seatedPlayers && seatedPlayers.length > 0) {
      return {
        status: 409,
        body: {
          success: false,
          error: {
            code: 'TABLE_OCCUPIED',
            message: `Table ${table.table_number} Still Has ${seatedPlayers.length} Tournament Player(s). Break This Table From The Tournament Director Console First.`,
          },
          data: {
            table_id: table.id,
            table_number: table.table_number,
            tournament_id: table.tournament_id,
            players: seatedPlayers.map(p => ({ player_name: p.player_name, seat_number: p.seat_number })),
          },
        },
      };
    }
  }

  const tablePurpose = mode === 'cash' ? 'cash_game' : mode === 'tournament' ? 'tournament' : null;
  const normalizedGame = mode === 'cash' ? normalizeGameKey(gameType) : null;
  const trimmedStakes = mode === 'cash' ? String(stakes || '').trim() : null;

  const updates = {
    mode,
    table_purpose: tablePurpose,
    game_type: normalizedGame,
    stakes: trimmedStakes,
    tournament_id: mode === 'tournament' ? (tournamentId || null) : null,
    status: mode === 'inactive' ? 'available' : 'in_use',
    current_game_id: null,
  };

  if (mode === 'cash') {
    // Check for an already-active game on this table so we never wipe a running matching game
    const { data: existingGames, error: existingGamesErr } = await getSupabase()
      .from('commander_games')
      .select('id, game_type, stakes, status')
      .eq('table_id', tableId)
      .eq('venue_id', venueId)
      .in('status', ['waiting', 'running']);

    if (existingGamesErr) {
      console.error('[table-assignments] Existing games lookup error:', existingGamesErr.message || existingGamesErr);
      return { status: 500, body: { success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } } };
    }

    const matchingGame = (existingGames || []).find(g =>
      normalizeGameKey(g.game_type) === normalizedGame &&
      normalizeStakesKey(g.stakes) === normalizeStakesKey(trimmedStakes)
    );

    if (matchingGame) {
      // Preserve the running game without closing or recreating it
      updates.current_game_id = matchingGame.id;
    } else {
      const nowIso = new Date().toISOString();
      // Close any existing games of a different game/stakes on this table + end sessions & vacate seats
      if ((existingGames || []).length > 0) {
        await teardownTableCashState({
          venueId,
          tableId,
          tableNumber: table.table_number,
          closedGameIds: existingGames.map(g => g.id).filter(Boolean),
          nowIso,
        });
      }

      // Create new game and verify insert succeeded BEFORE mutating commander_tables
      const { data: newGame, error: gameInsertErr } = await getSupabase()
        .from('commander_games')
        .insert({
          venue_id: venueId,
          table_id: tableId,
          game_type: normalizedGame,
          stakes: trimmedStakes,
          max_players: table.max_seats || 9,
          status: 'waiting',
          current_players: 0,
          started_at: nowIso,
        })
        .select()
        .maybeSingle();

      if (gameInsertErr || !newGame) {
        console.warn('[table-assignments] commander_games insert error:', gameInsertErr);
        return {
          status: 500,
          body: {
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Create Cash Game For Table' },
          },
        };
      }

      // Initialize empty seats for the new game
      const maxSeats = table.max_seats || 9;
      const emptySeats = [];
      for (let i = 1; i <= maxSeats; i++) {
        emptySeats.push({ game_id: newGame.id, seat_number: i, status: 'empty' });
      }
      const { error: initSeatsErr } = await getSupabase().from('commander_seats').insert(emptySeats);
      if (initSeatsErr) {
        console.warn('[table-assignments] init seats warning:', initSeatsErr?.message || initSeatsErr);
      }

      updates.current_game_id = newGame.id;
    }
  } else {
    // Switching to inactive or tournament: close active cash games, vacate seats, clear table_seats, end ALL sessions
    const nowIso = new Date().toISOString();
    const { data: openGames, error: openGamesErr } = await getSupabase()
      .from('commander_games')
      .select('id')
      .eq('table_id', tableId)
      .eq('venue_id', venueId)
      .in('status', ['waiting', 'running']);
    if (openGamesErr) {
      console.error('[table-assignments] Open games lookup error:', openGamesErr.message || openGamesErr);
      return { status: 500, body: { success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } } };
    }
    await teardownTableCashState({
      venueId,
      tableId,
      tableNumber: table.table_number,
      closedGameIds: (openGames || []).map(g => g.id).filter(Boolean),
      nowIso,
    });
    updates.current_game_id = null;
  }

  const { data: updated, error } = await getSupabase()
    .from('commander_tables')
    .update(updates)
    .eq('id', tableId)
    .eq('venue_id', venueId)
    .select()
    .maybeSingle();

  if (error) {
    console.warn('Assignment update error:', error);
    return {
      status: 500,
      body: { success: false, error: { code: 'DATABASE_ERROR', message: 'Failed To Update Table Assignment' } },
    };
  }

  return { status: 200, body: { success: true, data: updated } };
}

// PUT: Assign one table (table_id) or multiple tables (table_ids) to a mode
async function handlePut(req, res, venueId) {
  const { table_id, table_ids, mode, game_type, stakes, tournament_id } = req.body || {};

  const isBulk = Array.isArray(table_ids) && table_ids.length > 0;
  if ((!table_id && !isBulk) || !mode) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Table ID And Mode Are Required' },
    });
  }
  if (!['inactive', 'cash', 'tournament'].includes(mode)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Mode Must Be Inactive, Cash, Or Tournament' },
    });
  }
  if (mode === 'cash') {
    const cleanType = String(game_type || '').trim();
    const cleanStakes = String(stakes || '').trim();
    if (!cleanType || !cleanStakes) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Game Type And Stakes Are Required For Cash Mode',
        },
      });
    }
  }

  if (isBulk) {
    const updated = [];
    const conflicts = [];
    for (const tid of table_ids) {
      const result = await assignSingleTable({
        tableId: tid,
        mode,
        gameType: game_type,
        stakes,
        tournamentId: tournament_id,
        venueId,
      });
      if (result.status === 200 && result.body.success) {
        updated.push(result.body.data);
      } else {
        conflicts.push({
          table_id: tid,
          status: result.status,
          error: result.body.error,
          data: result.body.data || null,
        });
      }
    }

    if (updated.length === 0 && conflicts.length > 0) {
      const first = conflicts[0];
      return res.status(first.status || 409).json({
        success: false,
        error: first.error || { code: 'BULK_ASSIGN_FAILED', message: 'No Tables Could Be Assigned' },
        data: { updated, conflicts },
      });
    }

    return res.status(200).json({
      success: true,
      data: { updated, conflicts },
    });
  }

  const single = await assignSingleTable({
    tableId: table_id,
    mode,
    gameType: game_type,
    stakes,
    tournamentId: tournament_id,
    venueId,
  });
  return res.status(single.status).json(single.body);
}

// POST: Close a table (end sessions, set inactive)
async function handleClose(req, res, venueId) {
  const { table_id } = req.body || {};
  if (!table_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Table ID Required' },
    });
  }

  const { data: table, error: tableErr } = await getSupabase()
    .from('commander_tables')
    .select('*')
    .eq('id', table_id)
    .eq('venue_id', venueId)
    .maybeSingle();

  if (tableErr) {
    console.error('[table-assignments] Close table lookup error:', tableErr.message || tableErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Database Error' },
    });
  }

  if (!table) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Table Not Found' },
    });
  }

  if (table.tournament_id) {
    const { data: seatedPlayers, error: seatedErr } = await getSupabase()
      .from('commander_tournament_entries')
      .select('player_name, seat_number')
      .eq('tournament_id', table.tournament_id)
      .eq('table_number', table.table_number)
      .in('status', LIVE_SEAT_STATUSES)
      .limit(20);

    if (seatedErr) {
      console.error('[table-assignments] close seated-player check failed', {
        table_id, code: seatedErr.code, message: seatedErr.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Could Not Verify Whether Players Are Seated At This Table' },
      });
    }
    if (seatedPlayers && seatedPlayers.length > 0) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'TABLE_OCCUPIED',
          message: `Table ${table.table_number} Still Has ${seatedPlayers.length} Tournament Player(s). Break This Table From The Tournament Director Console So Their Seat Change Cards Print.`,
        },
        data: {
          table_id: table.id,
          table_number: table.table_number,
          tournament_id: table.tournament_id,
          players: seatedPlayers.map(p => ({ player_name: p.player_name, seat_number: p.seat_number })),
        },
      });
    }
  }

  const nowIso = new Date().toISOString();
  const { data: openGames, error: openGamesErr } = await getSupabase()
    .from('commander_games')
    .select('id')
    .eq('table_id', table_id)
    .eq('venue_id', venueId)
    .in('status', ['waiting', 'running']);

  if (openGamesErr) {
    console.error('[table-assignments] Close open games lookup error:', openGamesErr.message || openGamesErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Database Error' },
    });
  }

  await teardownTableCashState({
    venueId,
    tableId: table_id,
    tableNumber: table.table_number,
    closedGameIds: (openGames || []).map(g => g.id).filter(Boolean),
    nowIso,
  });

  const { data: updated, error: updateErr } = await getSupabase()
    .from('commander_tables')
    .update({
      mode: 'inactive',
      table_purpose: null,
      game_type: null,
      stakes: null,
      tournament_id: null,
      status: 'available',
      current_game_id: null,
    })
    .eq('id', table_id)
    .eq('venue_id', venueId)
    .select()
    .maybeSingle();

  if (updateErr) {
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Close Table' },
    });
  }

  return res.status(200).json({ success: true, data: updated });
}
