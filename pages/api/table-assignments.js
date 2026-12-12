import { randomUUID } from 'node:crypto';
import { floorTransaction, floorRejection, floorStepKey, isFloorRequestId, invalidRequestId } from '../../src/lib/commander/floorOperationServer';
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
import { readAllPages } from '../../src/lib/commander/pagedRead';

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
  if (gamesErr) return res.status(503).json({ success: false, error: 'Could Not Verify Active Games. Refresh Table Assignments.' });

  const { data: tournaments, error: tournErr } = await getSupabase()
    .from('commander_tournaments')
    .select('id, name, status, tournament_type, variant, buyin_amount, max_entries')
    .eq('venue_id', venueId)
    .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table'])
    .order('created_at', { ascending: false });
  if (tournErr) return res.status(503).json({ success: false, error: 'Could Not Verify Tournament Assignments.' });

  // Count all live sessions (active, paused, meal_break) across all pages
  let sessions;
  try {
    ({ rows: sessions } = await readAllPages(
      () => getSupabase()
        .from('commander_table_sessions')
        .select('id, table_number')
        .eq('venue_id', venueId)
        .in('status', ['active', 'paused', 'meal_break']),
      { maxRows: 50000 }
    ));
  } catch {
    return res.status(503).json({ success: false, error: 'Could Not Verify Active Sessions.' });
  }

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
      assignment_snapshot: { status: t.status, mode: t.mode, game: t.current_game_id, tournament: t.tournament_id, game_type: t.game_type, stakes: t.stakes },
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

async function assignSingleTable({ tableId, mode, gameType, stakes, tournamentId, venueId, requestId, expected, actor }) {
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

  if (mode === 'tournament' && tournamentId) {
    const { data: tournament, error } = await getSupabase().from('commander_tournaments').select('id').eq('id', tournamentId)
      .eq('venue_id', venueId).in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table']).maybeSingle();
    if (error) throw error;
    if (!tournament) return { status: 409, body: { success: false, error: { code: 'TOURNAMENT_UNAVAILABLE', message: 'Select An Active Tournament In This Room.' } } };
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

  if (mode !== 'cash') {
    const { data, error } = await getSupabase().rpc('commander_floor_allocate', {
      p_venue: venueId, p_key: requestId || randomUUID(),
      p_allocation: { mode, tournament_id: mode === 'tournament' ? tournamentId || null : null,
        actor, tables: [{ id: tableId, expected }] },
    });
    if (error) return transactionFailure(error);
    return { status: 200, body: { success: true, data: data.updated[0] } };
  }

  const normalizedGame = normalizeGameKey(gameType);
  const trimmedStakes = String(stakes || '').trim();
  const updates = { mode: 'cash', table_purpose: 'cash_game', status: 'in_use', tournament_id: null,
    game_type: normalizedGame, stakes: trimmedStakes };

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
    // A replay after opening can return the committed table without writing to it.
    if (table.current_game_id === matchingGame.id && table.mode === 'cash') {
      return { status: 200, body: { success: true, data: table } };
    }
    updates.current_game_id = matchingGame.id;
  } else {
    if ((existingGames || []).length || table.status === 'in_use' || table.tournament_id) {
      return { status: 409, body: { success: false, error: { code: 'TABLE_OCCUPIED',
        message: 'Release Or Close The Current Assignment Before Starting A Different Game.' } } };
    }
    const { data, error } = await getSupabase().rpc('commander_floor_open', {
      p_venue: venueId, p_key: requestId || randomUUID(),
      p_game: { table_id: tableId, game_type: normalizedGame, stakes: trimmedStakes,
        max_players: Math.min(10, table.max_seats || 9) },
    });
    if (error) return transactionFailure(error);
    return { status: 200, body: { success: true, data: { ...table, ...updates, current_game_id: data.game.id } } };
  }
  let update = getSupabase().from('commander_tables').update(updates).eq('id', tableId).eq('venue_id', venueId);
  if (table.status) update = update.eq('status', table.status);
  update = table.current_game_id ? update.eq('current_game_id', table.current_game_id) : update.is('current_game_id', null);
  const { data: updated, error } = await update.select().maybeSingle();

  if (error) {
    console.warn('Assignment update error:', error);
    return {
      status: 500,
      body: { success: false, error: { code: 'DATABASE_ERROR', message: 'Failed To Update Table Assignment' } },
    };
  }

  if (!updated) return { status: 409, body: { success: false, error: { code: 'TABLE_CHANGED', message: 'The Assignment Changed. Refresh This Table.' } } };
  return { status: 200, body: { success: true, data: updated } };
}

function transactionFailure(error) {
  const rejected = floorRejection(error, 'ASSIGNMENT_FAILED');
  if (rejected) return { status: rejected.status, body: { success: false, error: rejected.error } };
  return { status: 500, body: { success: false, error: { code: error?.details || 'ASSIGNMENT_FAILED', message: 'Could Not Change The Assignment.' } } };
}

const SNAPSHOT_FIELDS = { status: 'status', mode: 'mode', game: 'current_game_id', tournament: 'tournament_id', game_type: 'game_type', stakes: 'stakes' };

/**
 * Compare each table's reviewed snapshot (GET assignment_snapshot) with the
 * table as it is now. Returns one conflict per changed or missing table.
 */
export async function changedTables(venueId, ids, expected) {
  const reviewed = expected && typeof expected === 'object' ? expected : {};
  const checked = ids.filter(id => reviewed[id] && typeof reviewed[id] === 'object');
  if (!checked.length) return [];
  const { data, error } = await getSupabase().from('commander_tables')
    .select('id, table_number, status, mode, current_game_id, tournament_id, game_type, stakes')
    .eq('venue_id', venueId).in('id', checked);
  if (error) throw error;
  const byId = new Map((data || []).map(row => [String(row.id), row]));
  const conflicts = [];
  for (const id of checked) {
    const row = byId.get(String(id));
    if (!row) {
      conflicts.push({ table_id: id, table_number: null, status: 404, error: { code: 'TABLE_NOT_FOUND', message: 'Table Not Found In This Room.' } });
      continue;
    }
    const differs = Object.entries(SNAPSHOT_FIELDS).some(([key, column]) => (reviewed[id][key] ?? null) !== (row[column] ?? null));
    if (differs) {
      conflicts.push({ table_id: id, table_number: row.table_number, status: 409,
        error: { code: 'TABLE_CHANGED', message: `Table ${row.table_number} Changed. Review The Assignment Again.` } });
    }
  }
  return conflicts.sort((a, b) => (Number(a.table_number) || 0) - (Number(b.table_number) || 0));
}

// PUT: Assign one table (table_id) or multiple tables (table_ids) to a mode
async function handlePut(req, res, venueId, staffUserId) {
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

  if (mode === 'tournament' && !tournament_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Tournament Selection Is Required For Tournament Mode' },
    });
  }

  if (isBulk && mode !== 'cash') {
    if (req.body.request_id && !isFloorRequestId(req.body.request_id)) return invalidRequestId(res);
    // The allocation transaction stops at the first table that changed. Name
    // every changed table at once; the transaction stays the final authority.
    const changed = await changedTables(venueId, [...new Set(table_ids)], req.body.expected);
    if (changed.length) {
      return res.status(409).json({
        success: false,
        error: { code: 'TABLES_CHANGED', message: `${changed.length} Table${changed.length === 1 ? '' : 's'} Changed Since This Preview. Review The Assignment Again.` },
        data: { updated: [], conflicts: changed },
      });
    }
    return await floorTransaction(res, req.body.request_id, p_key => getSupabase().rpc('commander_floor_allocate', { p_key,
      p_venue: venueId,
      p_allocation: {
        actor: staffUserId, mode, tournament_id: mode === 'tournament' ? tournament_id || null : null,
        tables: [...new Set(table_ids)].map(id => ({ id, expected: req.body.expected?.[id] })),
      },
    }));
  }
  if (isBulk) {
    if (req.body.request_id && !isFloorRequestId(req.body.request_id)) return invalidRequestId(res);
    const uniqueIds = [...new Set(table_ids)];
    const changed = await changedTables(venueId, uniqueIds, req.body.expected);
    if (changed.length) {
      return res.status(409).json({
        success: false,
        error: { code: 'TABLES_CHANGED', message: `${changed.length} Table${changed.length === 1 ? '' : 's'} Changed Since This Preview. Review The Assignment Again.` },
        data: { updated: [], conflicts: changed },
      });
    }
    const { data: tableRows, error: tableRowsErr } = await getSupabase().from('commander_tables')
      .select('id, table_number').eq('venue_id', venueId).in('id', uniqueIds);
    if (tableRowsErr) console.warn('[table-assignments] table number lookup failed:', tableRowsErr.message || tableRowsErr);
    const numById = new Map((tableRows || []).map(r => [String(r.id), r.table_number]));
    const updated = [];
    const conflicts = [];
    for (const tid of uniqueIds) {
      const result = await assignSingleTable({
        tableId: tid,
        requestId: req.body.request_id ? floorStepKey(req.body.request_id, tid) : undefined,
        expected: req.body.expected?.[tid],
        actor: staffUserId,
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
          table_number: numById.get(String(tid)) ?? null,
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
    requestId: req.body?.request_id, expected: req.body?.expected, actor: staffUserId,
    mode,
    gameType: game_type,
    stakes,
    tournamentId: tournament_id,
    venueId,
  });
  return res.status(single.status).json(single.body);
}

// A table can be released after its players and live sessions have been checked out.
async function handleClose(req, res, venueId, staffUserId) {
  const { table_id, request_id, expected } = req.body || {};
  if (!table_id) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Table ID Required' } });
  const result = await assignSingleTable({ tableId: table_id, venueId, mode: 'inactive', requestId: request_id, expected, actor: staffUserId });
  return res.status(result.status).json(result.body);
}
