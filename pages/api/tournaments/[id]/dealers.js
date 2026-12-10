/**
 * Tournament Dealer Rotation API
 * GET  /api/commander/tournaments/[id]/dealers
 * POST /api/commander/tournaments/[id]/dealers
 *
 * WHY THIS EXISTS
 * commander_dealer_rotations has always been room-wide: a dealer, a table and
 * a start time. Nothing tied a rotation to a TOURNAMENT, so the TD running an
 * event had no way to see who was down at their tables, how long they had been
 * there, or who was coming in next. The rotation screen at
 * /commander/dealer-rotation is a cash-room view and shows the whole floor.
 *
 * The link is commander_tables: a tournament's tables are the rows with
 * tournament_id set, and a rotation points at a table through table_id. No
 * schema change is needed to scope a rotation to an event.
 *
 * GET returns, per assigned table: the dealer down, how long they have been
 * down, and who pushes in next.
 *
 * POST bodies:
 *   { action: 'push_all' }                       every dealer moves up one table
 *   { action: 'push_table', table_number, dealer_id? }  one table only
 *   Add { force: true } to push while the clock is on break.
 *
 * Auth: STAFF at the tournament's venue.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { logAction } from '../../../../src/lib/commander/audit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/dealers');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Default push interval in minutes; venues can override per-tournament via
// settings.dealer_push_interval_minutes (5..120).
const DOWN_TIME_LIMIT_MINUTES = 30;

function resolveDownTimeLimit(tournament) {
  const raw = Number(
    tournament?.settings?.dealer_push_interval_minutes ??
    tournament?.settings?.down_time_limit_minutes
  );
  if (Number.isFinite(raw) && raw >= 5 && raw <= 120) return Math.round(raw);
  return DOWN_TIME_LIMIT_MINUTES;
}

function minutesSince(ts) {
  if (!ts) return null;
  const t = new Date(ts).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 60000));
}

/** The tournament's tables, in push order (ascending table number). */
async function fetchTournamentTables(supabase, tournamentId) {
  const { data, error } = await supabase
    .from('commander_tables')
    .select('id, table_number, table_name, status, mode')
    .eq('tournament_id', tournamentId)
    .order('table_number', { ascending: true });

  if (error) {
    console.error('[tournaments/dealers] table read failed', {
      tournamentId, code: error.code, message: error.message, details: error.details,
    });
    return [];
  }
  return data || [];
}

/**
 * Live rotations (ended_at IS NULL) sitting on this tournament's tables.
 *
 * Matching is on table_number, NOT table_id. Verified against production
 * 2026-08-20: of 42 open rotations, all 42 carry venue_id + table_number and
 * only 12 carry table_id, because the dealer tablet writes the number and the
 * rotation screen writes the id. Filtering on table_id alone would have found
 * roughly a quarter of the dealers actually down. table_id is still matched as
 * a second key so a row with a number that drifted is not lost.
 */
async function fetchActiveRotations(supabase, venueId, tables) {
  if (!tables || tables.length === 0) return [];

  const { data, error } = await supabase
    .from('commander_dealer_rotations')
    .select('id, dealer_id, dealer_name, table_id, table_number, started_at')
    .eq('venue_id', venueId)
    .is('ended_at', null)
    .order('started_at', { ascending: false })
    .limit(200);

  if (error) {
    console.error('[tournaments/dealers] rotation read failed', {
      code: error.code, message: error.message, details: error.details,
    });
    return [];
  }

  const idSet = new Set(tables.map(t => t.id));
  const numberSet = new Set(tables.map(t => t.table_number));
  // Stamp the resolved table id on each row so every consumer below can key on
  // it whether or not the writer set it.
  const byNumber = new Map(tables.map(t => [t.table_number, t.id]));

  return (data || [])
    .filter(r => (r.table_id && idSet.has(r.table_id)) || (r.table_number != null && numberSet.has(r.table_number)))
    .map(r => ({ ...r, table_id: r.table_id || byNumber.get(r.table_number) || null }));
}

/**
 * End every live rotation on these tables, stamping the down time so the
 * duration is recoverable from the row itself instead of a subtraction nobody
 * can see. Returns the rows that were ended.
 */
async function endRotations(supabase, rotations) {
  const endedAt = new Date().toISOString();
  const results = [];
  for (const r of rotations) {
    const { error } = await supabase
      .from('commander_dealer_rotations')
      .update({
        ended_at: endedAt,
        duration_minutes: minutesSince(r.started_at)
      })
      .eq('id', r.id)
      .is('ended_at', null);
    if (error) {
      console.error('[tournaments/dealers] failed to end rotation', {
        rotation_id: r.id, code: error.code, message: error.message,
      });
    } else {
      results.push(r);
    }
  }
  return results;
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // 2026-12-10 (lane CMD-C): directing an event is for the Tournament Director roles the screens allow
    // (owner, manager, dual rate, floor). This route answered any staff session.
    if (req.method !== 'GET' && denyNonDirector(res, staff)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const { id: tournamentId } = req.query;

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, name, status, settings')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr || !tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }

    // One shared check. This was one of three hand-written spellings, and
    // this one fell OPEN on a null or 0 venue_id.
    if (denyCrossVenue(res, staff, tournament)) return;

    if (req.method === 'GET') return getDealers(req, res, tournament);
    if (req.method === 'POST') return pushDealers(req, res, tournament, staff);

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[tournaments/dealers] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' }
      });
    }
  }
}

async function getDealers(req, res, tournament) {
  const supabase = getSupabase();
  const tables = await fetchTournamentTables(supabase, tournament.id);
  const rotations = await fetchActiveRotations(supabase, tournament.venue_id, tables);

  // Whole roster, so the screen can offer who to bring in.
  const { data: roster, error: rosterErr } = await supabase
    .from('commander_dealers')
    .select('id, name, employee_id, skill_level, current_status, break_started_at')
    .eq('venue_id', tournament.venue_id)
    .eq('is_active', true)
    .order('name', { ascending: true });

  if (rosterErr) {
    console.error('[dealers] Roster lookup error:', rosterErr.message || rosterErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Load Dealer Roster.' }
    });
  }

  // One rotation per table: the newest wins if an old one was never ended.
  const byTable = new Map();
  rotations.forEach(r => { if (!byTable.has(r.table_id)) byTable.set(r.table_id, r); });

  // Push order is ascending table number, wrapping at the end. The dealer who
  // pushes INTO table i is the one currently on table i-1.
  const downTimeLimit = resolveDownTimeLimit(tournament);
  const n = tables.length;
  const shaped = tables.map((t, i) => {
    const current = byTable.get(t.id) || null;
    const prev = n > 0 ? byTable.get(tables[(i - 1 + n) % n].id) : null;
    const down = current ? minutesSince(current.started_at) : null;

    return {
      table_id: t.id,
      table_number: t.table_number,
      table_name: t.table_name || `Table ${t.table_number}`,
      status: t.status || null,
      current_dealer: current
        ? {
          rotation_id: current.id,
          dealer_id: current.dealer_id,
          dealer_name: current.dealer_name || 'Dealer',
          started_at: current.started_at,
          minutes_down: down,
          over_limit: down != null && down > downTimeLimit
        }
        : null,
      // Null when the table behind is empty too, which is the honest answer:
      // there is nobody to push in and the floor has to fill it.
      next_dealer: (prev && n > 1 && prev.id !== current?.id)
        ? {
          dealer_id: prev.dealer_id,
          dealer_name: prev.dealer_name || 'Dealer',
          from_table_number: prev.table_number
        }
        : null
    };
  });

  const assignedDealerIds = new Set(rotations.map(r => r.dealer_id).filter(Boolean));
  const available = (roster || [])
    .filter(d => !assignedDealerIds.has(d.id) && d.current_status !== 'on_break')
    .map(d => ({ id: d.id, name: d.name, employee_id: d.employee_id, current_status: d.current_status || 'available' }));
  const onBreak = (roster || [])
    .filter(d => !assignedDealerIds.has(d.id) && d.current_status === 'on_break')
    .map(d => ({
      id: d.id, name: d.name, employee_id: d.employee_id,
      minutes_on_break: minutesSince(d.break_started_at)
    }));

  const clockState = (tournament.settings || {}).clock_state || {};

  return res.status(200).json({
    success: true,
    data: {
      tournament: {
        id: tournament.id,
        venue_id: tournament.venue_id,
        name: tournament.name,
        status: tournament.status,
        on_break: !!clockState.on_break
      },
      down_time_limit_minutes: downTimeLimit,
      tables: shaped,
      available_dealers: available,
      on_break_dealers: onBreak,
      alerts: {
        on_break: !!clockState.on_break,
        // The whole point of the screen: who has been down too long.
        over_limit: shaped
          .filter(t => t.current_dealer?.over_limit)
          .map(t => ({
            table_number: t.table_number,
            dealer_name: t.current_dealer.dealer_name,
            minutes_down: t.current_dealer.minutes_down
          })),
        unmanned_tables: shaped.filter(t => !t.current_dealer).map(t => t.table_number)
      }
    }
  });
}

async function pushDealers(req, res, tournament, staff) {
  const supabase = getSupabase();
  const action = req.body?.action || 'push_all';
  const force = req.body?.force === true;

  if (!['push_all', 'push_table', 'send_on_break', 'clear_table', 'set_interval'].includes(action)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid Dealer Rotation Action.' }
    });
  }

  // P1-21: Configurable down-time push interval (persisted on tournament.settings)
  if (action === 'set_interval') {
    const minutes = parseInt(req.body?.down_time_limit_minutes, 10);
    if (!Number.isFinite(minutes) || minutes < 5 || minutes > 120) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Push Interval Must Be Between 5 And 120 Minutes.' }
      });
    }
    // Re-read the latest settings immediately before writing so we preserve
    // any concurrent clock_state mutation written by commander_clock_write.
    const { data: freshRow, error: freshErr } = await supabase
      .from('commander_tournaments')
      .select('settings')
      .eq('id', tournament.id)
      .maybeSingle();
    if (freshErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read Tournament Settings.' }
      });
    }
    const latestSettings = (freshRow?.settings && typeof freshRow.settings === 'object')
      ? freshRow.settings
      : ((tournament.settings && typeof tournament.settings === 'object') ? tournament.settings : {});
    const { error: uErr } = await supabase
      .from('commander_tournaments')
      .update({ settings: { ...latestSettings, dealer_push_interval_minutes: minutes } })
      .eq('id', tournament.id);
    if (uErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Save Push Interval.' }
      });
    }
    return res.status(200).json({
      success: true,
      data: {
        down_time_limit_minutes: minutes,
        message: `Push Interval Updated To ${minutes} Minutes.`
      }
    });
  }

  // P1-21: Send Dealer On Break or Dead Spread (Clear Table)
  if (action === 'send_on_break' || action === 'clear_table') {
    const tableNumber = parseInt(req.body?.table_number, 10);
    // Wave 2: a call without a table answered "Table undefined Is Not Assigned".
    if (!Number.isInteger(tableNumber) || tableNumber < 1) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Choose The Table Whose Dealer Goes On Break.' }
      });
    }
    const tables = await fetchTournamentTables(supabase, tournament.id);
    const table = tables.find(t => t.table_number === tableNumber);
    if (!table) {
      return res.status(404).json({
        success: false,
        error: { code: 'TABLE_NOT_FOUND', message: `Table ${req.body?.table_number} Is Not Assigned To This Tournament.` }
      });
    }
    const rotations = await fetchActiveRotations(supabase, tournament.venue_id, [table]);
    const current = rotations.find(r => r.table_id === table.id || r.table_number === table.table_number);
    if (!current) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_DEALER_DOWN', message: `No Dealer Is Currently Down On Table ${table.table_number}.` }
      });
    }
    await endRotations(supabase, [current]);
    if (current.dealer_id) {
      const nextStatus = action === 'send_on_break' ? 'on_break' : 'available';
      const dealerPatch = action === 'send_on_break'
        ? { current_status: nextStatus, break_started_at: new Date().toISOString() }
        : { current_status: nextStatus, break_started_at: null };
      noteWrite(await supabase
        .from('commander_dealers')
        .update(dealerPatch)
        .eq('id', current.dealer_id)
        .eq('venue_id', tournament.venue_id), 'tournaments/[id]/dealers:commander_dealers.update');
    }
    await logAction({ action: `tournament_dealer_${action}`, category: 'tournament' }, {
      venueId: tournament.venue_id,
      staffId: staff.id,
      targetId: tournament.id,
      targetType: 'commander_tournaments',
      targetName: tournament.name || 'Tournament',
      metadata: { table_number: table.table_number, dealer_id: current.dealer_id, dealer_name: current.dealer_name },
      req
    });
    return res.status(200).json({
      success: true,
      data: {
        table_number: table.table_number,
        dealer_name: current.dealer_name || 'Dealer',
        message: action === 'send_on_break'
          ? `${current.dealer_name || 'Dealer'} Sent On Break From Table ${table.table_number}.`
          : `Table ${table.table_number} Marked Dead Spread. ${current.dealer_name || 'Dealer'} Is Now Available.`
      }
    });
  }

  // Break gate. Dealers do push on breaks, so this is refusable rather than
  // absolute: the TD gets told, and can send it again with force.
  const clockState = (tournament.settings || {}).clock_state || {};
  if (clockState.on_break && !force) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'ON_BREAK',
        message: 'The Clock Is On Break. Push Again With Force To Rotate During The Break.'
      }
    });
  }

  const tables = await fetchTournamentTables(supabase, tournament.id);
  if (tables.length === 0) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'NO_TABLES',
        message: 'No Tables Are Assigned To This Tournament Yet.'
      }
    });
  }

  const rotations = await fetchActiveRotations(supabase, tournament.venue_id, tables);
  const byTable = new Map();
  rotations.forEach(r => { if (!byTable.has(r.table_id)) byTable.set(r.table_id, r); });

  const startedAt = new Date().toISOString();
  const inserts = [];
  const moves = [];

  if (action === 'push_table') {
    const tableNumber = parseInt(req.body?.table_number, 10);
    if (!Number.isInteger(tableNumber) || tableNumber < 1) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Choose The Table To Push A Dealer To.' }
      });
    }
    const table = tables.find(t => t.table_number === tableNumber);
    if (!table) {
      return res.status(404).json({
        success: false,
        error: { code: 'TABLE_NOT_FOUND', message: `Table ${req.body?.table_number} Is Not Assigned To This Tournament.` }
      });
    }

    // Explicit dealer, or the one on the table behind this one.
    let dealerId = (typeof req.body?.dealer_id === 'string' && req.body.dealer_id.trim())
      ? req.body.dealer_id.trim()
      : null;
    let dealerName = null;

    if (!dealerId) {
      const i = tables.findIndex(t => t.id === table.id);
      const prev = byTable.get(tables[(i - 1 + tables.length) % tables.length].id);
      if (!prev || prev.table_id === table.id) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'NO_NEXT_DEALER',
            message: 'There Is No Dealer On The Table Behind This One. Choose A Dealer To Bring In.'
          }
        });
      }
      dealerId = prev.dealer_id;
      dealerName = prev.dealer_name;
    }

    const { data: dealer, error: dealerErr } = await supabase
      .from('commander_dealers')
      .select('id, name')
      .eq('id', dealerId)
      .eq('venue_id', tournament.venue_id)
      .eq('is_active', true)
      .maybeSingle();

    if (dealerErr) {
      console.error('[dealers] Dealer lookup error:', dealerErr.message || dealerErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Database Error' }
      });
    }

    if (!dealer) {
      return res.status(404).json({
        success: false,
        error: { code: 'DEALER_NOT_FOUND', message: 'That Dealer Was Not Found At This Venue.' }
      });
    }

    // End the rotation on the target table AND every open rotation this dealer
    // holds anywhere in the room, or they end up recorded at two tables at
    // once. The second read is venue-wide on purpose: a dealer pulled off a
    // cash table into the tournament still has that cash rotation open.
    const onTarget = byTable.get(table.id);
    const toEnd = onTarget ? [onTarget] : [];

    const { data: dealerOpen, error: dealerOpenErr } = await supabase
      .from('commander_dealer_rotations')
      .select('id, started_at, table_number')
      .eq('venue_id', tournament.venue_id)
      .eq('dealer_id', dealer.id)
      .is('ended_at', null)
      .limit(50);

    if (dealerOpenErr) {
      console.error('[dealers] Open rotations lookup error:', dealerOpenErr.message || dealerOpenErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Database Error' }
      });
    }

    (dealerOpen || []).forEach(r => {
      if (!toEnd.some(x => x.id === r.id)) toEnd.push(r);
    });

    await endRotations(supabase, toEnd);

    inserts.push({
      venue_id: tournament.venue_id,
      dealer_id: dealer.id,
      dealer_name: dealer.name || dealerName || 'Dealer',
      table_id: table.id,
      table_number: table.table_number,
      started_at: startedAt
    });
    moves.push({
      table_number: table.table_number,
      dealer_name: dealer.name || dealerName || 'Dealer',
      replaced: onTarget?.dealer_name || null
    });
  } else {
    // push_all: everyone advances one table in ascending table order, and the
    // dealer on the last table wraps to the first. Empty slots stay empty
    // rather than being silently filled, so the floor sees the hole.
    const n = tables.length;
    if (n === 1) {
      // With one table a push has nowhere to go, and re-inserting the same
      // dealer would reset their down time and hide an overdue push.
      return res.status(400).json({
        success: false,
        error: {
          code: 'SINGLE_TABLE',
          message: 'Only One Table Is Assigned. Use Bring A Dealer In To Change Who Is Down.'
        }
      });
    }
    if (rotations.length === 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'NO_DEALERS_DOWN',
          message: 'No Dealers Are Currently On This Tournament\'s Tables. Assign Dealers Before Pushing.'
        }
      });
    }

    await endRotations(supabase, rotations);

    tables.forEach((t, i) => {
      const from = byTable.get(tables[(i - 1 + n) % n].id);
      if (!from) return;
      inserts.push({
        venue_id: tournament.venue_id,
        dealer_id: from.dealer_id,
        dealer_name: from.dealer_name || 'Dealer',
        table_id: t.id,
        table_number: t.table_number,
        started_at: startedAt
      });
      moves.push({
        table_number: t.table_number,
        dealer_name: from.dealer_name || 'Dealer',
        from_table_number: from.table_number
      });
    });
  }

  if (inserts.length === 0) {
    return res.status(400).json({
      success: false,
      error: { code: 'NOTHING_TO_PUSH', message: 'There Was Nothing To Push.' }
    });
  }

  const { error: insertErr } = await supabase
    .from('commander_dealer_rotations')
    .insert(inserts);

  if (insertErr) {
    console.error('[tournaments/dealers] rotation insert failed', {
      tournament_id: tournament.id, rows: inserts.length,
      code: insertErr.code, message: insertErr.message, details: insertErr.details,
    });
    return res.status(500).json({
      success: false,
      error: {
        code: 'DB_ERROR',
        message: 'The Old Rotations Were Closed But The New Ones Could Not Be Written. Re-Assign The Dealers On The Rotation Screen.'
      }
    });
  }

  // Clear on_break status & break_started_at for every dealer just pushed onto a table
  // so dealers pulled back from break are never left permanently flagged on_break.
  const pushedDealerIds = [...new Set(inserts.map(r => r.dealer_id).filter(Boolean))];
  if (pushedDealerIds.length > 0) {
    const { error: dealerStatusErr } = await supabase
      .from('commander_dealers')
      .update({ current_status: 'dealing', break_started_at: null })
      .eq('venue_id', tournament.venue_id)
      .in('id', pushedDealerIds);
    if (dealerStatusErr) {
      console.warn('[tournaments/dealers] failed to clear dealer break status:', dealerStatusErr.message);
    }
  }

  await logAction({ action: 'push_tournament_dealers', category: 'tournament' }, {
    venueId: tournament.venue_id,
    staffId: staff.id,
    targetId: tournament.id,
    targetType: 'commander_tournaments',
    targetName: tournament.name || 'Tournament',
    metadata: { tournament_id: tournament.id, action, forced: force || undefined, moves },
    req
  });

  return res.status(200).json({
    success: true,
    data: {
      moves,
      forced_during_break: (force && clockState.on_break) || undefined,
      message: action === 'push_all'
        ? `${moves.length.toLocaleString()} Dealer${moves.length === 1 ? '' : 's'} Pushed One Table.`
        : `${moves[0].dealer_name} Is Now On Table ${moves[0].table_number}.`
    }
  });
}
