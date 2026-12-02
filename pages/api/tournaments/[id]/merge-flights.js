/**
 * Day 2 Flight Merge & Seat Redraw API
 * POST /api/commander/tournaments/[id]/merge-flights
 *
 * Merges surviving/bagged players from multiple Day 1 flights into a Day 2 target
 * tournament with Best Stack Forward or Cumulative Stack rules, performs a
 * cryptographically shuffled balanced Day 2 seat redraw, and inserts entries
 * idempotently.
 */
import crypto from 'crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const SURVIVOR_STATUSES = ['active', 'seated', 'bagged'];
const VALID_MODES = ['best_stack', 'cumulative'];

function cryptoShuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function playerMatchKey(entry) {
  const pid = entry?.player_id ? String(entry.player_id).trim() : '';
  if (pid) return `pid:${pid}`;
  const name = String(entry?.player_name || '').trim().toLowerCase();
  const phone = String(entry?.player_phone || '').replace(/\D+/g, '');
  return `name:${name}|phone:${phone}`;
}

function isSurvivingEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.status === 'cancelled' || entry.status === 'eliminated') return false;
  return SURVIVOR_STATUSES.includes(entry.status) || Number(entry.current_chips) > 0;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const { id: tournamentId } = req.query;
    if (!tournamentId || typeof tournamentId !== 'string') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Target Tournament ID Is Required' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawSourceIds = Array.isArray(body.source_tournament_ids) ? body.source_tournament_ids : [];
    const sourceIds = [
      ...new Set(
        rawSourceIds
          .map((v) => (typeof v === 'string' ? v.trim() : ''))
          .filter((v) => v.length > 0 && v !== tournamentId)
      ),
    ];

    if (sourceIds.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Select At Least One Source Flight To Merge' },
      });
    }

    const mode = body.mode ? String(body.mode).trim() : 'best_stack';
    if (!VALID_MODES.includes(mode)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Merge Mode Must Be Best Stack Or Cumulative' },
      });
    }

    const rawSeats = body.seats_per_table == null ? 9 : Number(body.seats_per_table);
    const seatsPerTable = Number.isInteger(rawSeats) && rawSeats >= 2 && rawSeats <= 10 ? rawSeats : 9;

    const rawTableNumbers = Array.isArray(body.table_numbers) ? body.table_numbers : [];
    const customTables = [
      ...new Set(
        rawTableNumbers
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n > 0)
      ),
    ].sort((a, b) => a - b);

    const supabase = getSupabase();

    // 1. Load target tournament and enforce venue boundary
    const { data: targetTournament, error: targetErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, status, starting_chips, settings')
      .eq('id', tournamentId)
      .maybeSingle();

    if (targetErr) {
      console.error('[merge-flights] target tournament read failed', {
        tournamentId,
        code: targetErr.code,
        message: targetErr.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Target Tournament' },
      });
    }

    if (!targetTournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Target Tournament Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, targetTournament, 'Target Tournament')) return;

    // 2. Load ALL source tournaments and verify EVERY source belongs to the same venue
    const { data: sourceTournaments, error: srcErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, status, flight_label')
      .in('id', sourceIds);

    if (srcErr) {
      console.error('[merge-flights] source tournaments read failed', {
        tournamentId,
        sourceIds,
        code: srcErr.code,
        message: srcErr.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Source Flights' },
      });
    }

    const foundSources = Array.isArray(sourceTournaments) ? sourceTournaments : [];
    const foundById = new Map(foundSources.map((t) => [String(t.id), t]));

    for (const srcId of sourceIds) {
      const src = foundById.get(String(srcId));
      if (!src) {
        return res.status(404).json({
          success: false,
          error: { code: 'SOURCE_NOT_FOUND', message: 'One Or More Source Flights Were Not Found' },
        });
      }
      if (denyCrossVenue(res, staff, src, 'Source Flight')) return;
      if (String(src.venue_id) !== String(targetTournament.venue_id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_VENUE', message: 'Source Flight Belongs To A Different Venue' },
        });
      }
    }

    // 3. Query surviving/bagged entries across all source flights
    const { data: rawEntries, error: entriesErr } = await supabase
      .from('commander_tournament_entries')
      .select('id, tournament_id, player_id, player_name, player_phone, status, current_chips, table_number, seat_number, metadata')
      .in('tournament_id', sourceIds)
      .limit(5000);

    if (entriesErr) {
      console.error('[merge-flights] source entries read failed', {
        tournamentId,
        sourceIds,
        code: entriesErr.code,
        message: entriesErr.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read Source Flight Entries' },
      });
    }

    const survivors = (Array.isArray(rawEntries) ? rawEntries : []).filter(isSurvivingEntry);
    if (survivors.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_SURVIVORS', message: 'No Surviving Or Bagged Players Found In Selected Flights' },
      });
    }

    // 4. Merge duplicate players across flights
    const grouped = new Map();
    for (const entry of survivors) {
      const key = playerMatchKey(entry);
      if (!grouped.has(key)) {
        grouped.set(key, []);
      }
      grouped.get(key).push(entry);
    }

    let totalSurrenderedBags = 0;
    const mergedPlayers = [];

    for (const [key, bags] of grouped.entries()) {
      const sortedBags = [...bags].sort(
        (a, b) => (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0)
      );
      const best = sortedBags[0];
      const bagCount = sortedBags.length;
      const surrenderedForPlayer = mode === 'best_stack' ? Math.max(0, bagCount - 1) : 0;
      totalSurrenderedBags += surrenderedForPlayer;

      const mergedChips =
        mode === 'cumulative'
          ? sortedBags.reduce((sum, b) => sum + Math.max(0, Number(b.current_chips) || 0), 0)
          : Math.max(0, Number(best.current_chips) || 0);

      const sourceFlightIds = [...new Set(sortedBags.map((b) => b.tournament_id).filter(Boolean))];
      const sourceFlightNames = sourceFlightIds
        .map((fid) => {
          const t = foundById.get(String(fid));
          return t ? (t.flight_label ? `${t.name} (${t.flight_label})` : t.name) : String(fid);
        })
        .filter(Boolean);

      mergedPlayers.push({
        matchKey: key,
        player_id: best.player_id || sortedBags.find((b) => b.player_id)?.player_id || null,
        player_name: best.player_name || sortedBags.find((b) => b.player_name)?.player_name || 'Player',
        player_phone: best.player_phone || sortedBags.find((b) => b.player_phone)?.player_phone || null,
        current_chips: mergedChips,
        bags_count: bagCount,
        surrendered_bags: surrenderedForPlayer,
        source_flight_ids: sourceFlightIds,
        source_flight_names: sourceFlightNames,
      });
    }

    // 5. Idempotency: inspect existing entries in target tournament
    const { data: existingTargetEntries, error: existingErr } = await supabase
      .from('commander_tournament_entries')
      .select('id, player_id, player_name, player_phone, status, table_number, seat_number')
      .eq('tournament_id', tournamentId)
      .neq('status', 'cancelled')
      .limit(5000);

    if (existingErr) {
      console.error('[merge-flights] target entries read failed', {
        tournamentId,
        code: existingErr.code,
        message: existingErr.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Check Existing Target Entries' },
      });
    }

    const existingRows = Array.isArray(existingTargetEntries) ? existingTargetEntries : [];
    const existingKeys = new Set(existingRows.map(playerMatchKey));
    const occupiedSeats = new Set();
    const occupiedByTable = new Map();

    for (const row of existingRows) {
      if (row.table_number && row.seat_number && row.status !== 'eliminated') {
        occupiedSeats.add(`${row.table_number}:${row.seat_number}`);
        occupiedByTable.set(row.table_number, (occupiedByTable.get(row.table_number) || 0) + 1);
      }
    }

    const playersToSeat = mergedPlayers.filter((p) => !existingKeys.has(p.matchKey));
    const skippedExisting = mergedPlayers.length - playersToSeat.length;

    if (playersToSeat.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          merged_count: 0,
          surrendered_bags: totalSurrenderedBags,
          tables_used: [],
          assignments: [],
          skipped_existing: skippedExisting,
        },
      });
    }

    // 6. Fisher-Yates shuffle (crypto.randomInt) & balanced Day 2 table/seat assignment
    const shuffledPlayers = cryptoShuffle(playersToSeat);
    const tablePool = customTables.length > 0 ? [...customTables] : [];

    // Ensure enough table capacity for all players being merged
    const openSeatsCount = (tblNum) => {
      let open = 0;
      for (let s = 1; s <= seatsPerTable; s++) {
        if (!occupiedSeats.has(`${tblNum}:${s}`)) open++;
      }
      return open;
    };

    let capacity = tablePool.reduce((sum, tn) => sum + openSeatsCount(tn), 0);
    let nextAutoTable = tablePool.length > 0 ? Math.max(...tablePool) + 1 : 1;
    while (capacity < shuffledPlayers.length) {
      while (tablePool.includes(nextAutoTable)) nextAutoTable++;
      tablePool.push(nextAutoTable);
      capacity += openSeatsCount(nextAutoTable);
      nextAutoTable++;
    }

    // Trim excess unused tables if custom table_numbers was larger than needed for balanced density
    const minTablesNeeded = Math.max(1, Math.ceil(shuffledPlayers.length / seatsPerTable));
    const activeTableNums = [];
    let activeCap = 0;
    for (const tn of tablePool) {
      activeTableNums.push(tn);
      activeCap += openSeatsCount(tn);
      if (activeTableNums.length >= minTablesNeeded && activeCap >= shuffledPlayers.length) {
        break;
      }
    }

    // Build randomized open-seat queues per active table
    const tableStates = activeTableNums.map((tn) => {
      const openSeats = [];
      for (let s = 1; s <= seatsPerTable; s++) {
        if (!occupiedSeats.has(`${tn}:${s}`)) openSeats.push(s);
      }
      return {
        table_number: tn,
        count: occupiedByTable.get(tn) || 0,
        openSeats: cryptoShuffle(openSeats),
      };
    });

    const nowIso = new Date().toISOString();
    const plannedAssignments = [];

    for (const player of shuffledPlayers) {
      // Pick the table with the fewest seated players that still has an open seat
      tableStates.sort((a, b) => a.count - b.count || a.table_number - b.table_number);
      const chosenTable = tableStates.find((t) => t.openSeats.length > 0);
      if (!chosenTable) break;

      const seatNumber = chosenTable.openSeats.shift();
      chosenTable.count += 1;

      plannedAssignments.push({
        player,
        table_number: chosenTable.table_number,
        seat_number: seatNumber,
      });
    }

    // 7. Insert merged Day 2 entries into commander_tournament_entries
    const insertRows = plannedAssignments.map(({ player, table_number, seat_number }) => ({
      tournament_id: tournamentId,
      player_id: player.player_id || null,
      player_name: player.player_name,
      ...(player.player_phone ? { player_phone: player.player_phone } : {}),
      registration_method: 'app',
      status: 'seated',
      table_number,
      seat_number,
      current_chips: player.current_chips,
      metadata: {
        merged_from_flights: player.source_flight_ids,
        source_flight_names: player.source_flight_names,
        merge_mode: mode,
        bags_count: player.bags_count,
        surrendered_bags: player.surrendered_bags,
        merged_at: nowIso,
        merged_by: staff.id || null,
      },
    }));

    const { data: insertedRows, error: insertErr } = await supabase
      .from('commander_tournament_entries')
      .insert(insertRows)
      .select('id, player_id, player_name, table_number, seat_number, current_chips');

    if (insertErr) {
      console.error('[merge-flights] target entries insert failed', {
        tournamentId,
        count: insertRows.length,
        code: insertErr.code,
        message: insertErr.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Insert Merged Day 2 Entries' },
      });
    }

    const insertedList = Array.isArray(insertedRows) ? insertedRows : [];
    const assignments = plannedAssignments.map((item, idx) => {
      const inserted = insertedList[idx] || {};
      return {
        entry_id: inserted.id || null,
        player_id: item.player.player_id || null,
        player_name: item.player.player_name,
        table_number: item.table_number,
        seat_number: item.seat_number,
        current_chips: item.player.current_chips,
        bags_count: item.player.bags_count,
        surrendered_bags: item.player.surrendered_bags,
        source_flight_ids: item.player.source_flight_ids,
        source_flight_names: item.player.source_flight_names,
      };
    });

    assignments.sort((a, b) => a.table_number - b.table_number || a.seat_number - b.seat_number);

    const tablesUsed = [...new Set(assignments.map((a) => a.table_number))].sort((a, b) => a - b);

    // 8. Best-effort audit entry in commander_activity_log
    try {
      const actorName = staff.display_name || staff.email || 'Manager';
      await supabase.from('commander_activity_log').insert({
        venue_id: targetTournament.venue_id,
        event_type: 'tournament_flights_merged',
        message: `Day 2 Flight Merge: ${assignments.length} Players Seated Into ${targetTournament.name || 'Tournament'}`,
        detail: `Mode: ${mode === 'cumulative' ? 'Cumulative Stack' : 'Best Stack Forward'} | Surrendered Bags: ${totalSurrenderedBags} | Tables Used: ${tablesUsed.join(', ')}`,
        actor_id: staff.id || null,
        actor_name: actorName,
        metadata: {
          target_tournament_id: tournamentId,
          source_tournament_ids: sourceIds,
          mode,
          seats_per_table: seatsPerTable,
          merged_count: assignments.length,
          surrendered_bags: totalSurrenderedBags,
          tables_used: tablesUsed,
          skipped_existing: skippedExisting,
        },
      });
    } catch (logErr) {
      console.warn('[merge-flights] activity log warning:', logErr?.message || logErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        merged_count: assignments.length,
        surrendered_bags: totalSurrenderedBags,
        tables_used: tablesUsed,
        assignments,
        skipped_existing: skippedExisting,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[merge-flights] unexpected error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
