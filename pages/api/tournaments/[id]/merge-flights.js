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
import { collectedPrizePool } from './payout';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/merge-flights');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const SURVIVOR_STATUSES = ['active', 'seated', 'bagged'];
const VALID_MODES = ['best_stack', 'best_stack_forward', 'cumulative'];

function normalizeOnlineMode(rawMode) {
  const m = String(rawMode || 'best_stack_forward').trim().toLowerCase();
  if (m === 'cumulative') return 'cumulative';
  return 'best_stack_forward';
}

function parsePositiveChips(raw) {
  if (raw === null || raw === undefined || raw === '') return NaN;
  const cleaned = typeof raw === 'string' ? raw.replace(/,/g, '').trim() : raw;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Pure parser, validator, and deduplicator for Club Arena Day 1 online qualifiers.
 *
 * Accepts rows with { player_name, chip_count, club_arena_player_id, flight_label, email? }.
 * Rejects blank player_name or non-positive chip_count with row-level errors.
 * Deduplicates multi-flight bags using 'best_stack_forward' (default) or 'cumulative'.
 */
export const MAX_ONLINE_QUALIFIER_ROWS = 2000;

export function normalizeOnlineFlightQualifiers(rows = [], { mode = 'best_stack_forward' } = {}) {
  const safeMode = normalizeOnlineMode(mode);
  const inputRows = Array.isArray(rows) ? rows : [];
  const errors = [];
  const validRows = [];

  inputRows.forEach((raw, idx) => {
    const rowNum = idx + 1;
    if (!raw || typeof raw !== 'object') {
      errors.push({ row: rowNum, field: 'row', message: `Row ${rowNum}: Invalid Qualifier Record` });
      return;
    }

    const playerName = String(raw.player_name ?? raw.name ?? '').trim();
    if (!playerName) {
      errors.push({ row: rowNum, field: 'player_name', message: `Row ${rowNum}: Player Name Is Required` });
      return;
    }

    const chipCount = parsePositiveChips(raw.chip_count ?? raw.current_chips ?? raw.chips ?? raw.stack);
    if (!Number.isFinite(chipCount) || chipCount <= 0) {
      errors.push({
        row: rowNum,
        field: 'chip_count',
        message: `Row ${rowNum} (${playerName}): Chip Count Must Be A Positive Number`,
      });
      return;
    }

    const clubArenaPlayerId = String(
      raw.club_arena_player_id ?? raw.ca_player_id ?? raw.online_player_id ?? ''
    ).trim();
    const flightLabel = String(raw.flight_label ?? raw.flight ?? 'Online Day 1').trim() || 'Online Day 1';
    const email = String(raw.email ?? '').trim().toLowerCase();

    const matchKey = clubArenaPlayerId
      ? `ca:${clubArenaPlayerId.toLowerCase()}`
      : email
        ? `email:${email}`
        : `name:${playerName.toLowerCase()}`;

    validRows.push({
      row: rowNum,
      match_key: matchKey,
      player_name: playerName,
      chip_count: Math.round(chipCount),
      club_arena_player_id: clubArenaPlayerId || null,
      flight_label: flightLabel,
      email: email || null,
    });
  });

  const grouped = new Map();
  for (const row of validRows) {
    if (!grouped.has(row.match_key)) {
      grouped.set(row.match_key, []);
    }
    grouped.get(row.match_key).push(row);
  }

  const qualifiers = [];
  let forfeitedBags = 0;
  let forfeitedChips = 0;

  for (const [matchKey, bags] of grouped.entries()) {
    const sorted = [...bags].sort((a, b) => b.chip_count - a.chip_count);
    const best = sorted[0];
    const bagsCount = sorted.length;
    const playerForfeitedBags = safeMode === 'best_stack_forward' ? Math.max(0, bagsCount - 1) : 0;
    const playerForfeitedChips = safeMode === 'best_stack_forward'
      ? sorted.slice(1).reduce((sum, b) => sum + b.chip_count, 0)
      : 0;

    forfeitedBags += playerForfeitedBags;
    forfeitedChips += playerForfeitedChips;

    const finalChips = safeMode === 'cumulative'
      ? sorted.reduce((sum, b) => sum + b.chip_count, 0)
      : best.chip_count;

    const flightLabels = [...new Set(sorted.map((b) => b.flight_label).filter(Boolean))];

    qualifiers.push({
      match_key: matchKey,
      player_name: best.player_name,
      chip_count: finalChips,
      club_arena_player_id: best.club_arena_player_id || sorted.find((b) => b.club_arena_player_id)?.club_arena_player_id || null,
      flight_label: best.flight_label,
      flight_labels: flightLabels,
      email: best.email || sorted.find((b) => b.email)?.email || null,
      bags_count: bagsCount,
      forfeited_bags: playerForfeitedBags,
      forfeited_chips: playerForfeitedChips,
    });
  }

  qualifiers.sort((a, b) => b.chip_count - a.chip_count || a.player_name.localeCompare(b.player_name));

  const deduplicatedCount = Math.max(0, validRows.length - qualifiers.length);
  const totalChips = qualifiers.reduce((sum, q) => sum + q.chip_count, 0);

  return {
    mode: safeMode,
    qualifiers,
    errors,
    raw_count: inputRows.length,
    valid_count: validRows.length,
    deduplicated_count: deduplicatedCount,
    forfeited_bags: forfeitedBags,
    forfeited_chips: forfeitedChips,
    total_chips: totalChips,
  };
}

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
    const isOnlineImport =
      body.action === 'import_online_flight' ||
      (Array.isArray(body.online_qualifiers) && (!Array.isArray(body.source_tournament_ids) || body.source_tournament_ids.length === 0));

    const modeRaw = body.mode ? String(body.mode).trim() : (isOnlineImport ? 'best_stack_forward' : 'best_stack');
    if (!VALID_MODES.includes(modeRaw)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Merge Mode Must Be Best Stack Forward Or Cumulative' },
      });
    }
    const mode = modeRaw === 'cumulative' ? 'cumulative' : 'best_stack';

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

    // ── Hybrid Online-To-Live Club Arena Flight Import Path ──
    if (isOnlineImport) {
      return handleOnlineFlightImport({
        res,
        supabase,
        staff,
        tournamentId,
        targetTournament,
        body,
        seatsPerTable,
        customTables,
      });
    }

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

    // 7b. 2026-12-07 QA sweep (money): the Day 2 prize pool was computed from
    // Day 2's own entry rows, i.e. (players who ADVANCED) x buy-in. Two
    // 100-entry flights sending 20 players each paid out 40 buy-ins instead of
    // 200. Every buy-in, rebuy and add-on was collected on the Day 1 flights,
    // so the Day 2 pool is the sum of the merged flights' collected pools plus
    // anything registered directly into Day 2, and it is pinned on
    // actual_prizepool, which every payout path already reads first.
    let day2Pool = null;
    try {
      day2Pool = await pinDay2PrizePool(supabase, targetTournament, sourceIds);
    } catch (poolErr) {
      console.error('[merge-flights] Day 2 prize pool update failed', poolErr?.message || poolErr);
    }

    // 7c. B-24: the tables the field now sits at belong to the Day 2.
    let tableClaim = { claimed: [], blocked: [] };
    try {
      tableClaim = await claimDay2Tables(supabase, targetTournament, tablesUsed, sourceIds, staff);
    } catch (claimErr) {
      console.error('[merge-flights] Day 2 table claim failed', claimErr?.message || claimErr);
    }

    // 8. Best-effort audit entry in commander_activity_log
    try {
      const actorName = staff.display_name || staff.email || 'Manager';
      const { error: activityErr } = await supabase.from('commander_activity_log').insert({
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
      if (activityErr) {
        console.error('[merge-flights] activity log insert error:', activityErr);
      }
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
        prize_pool: day2Pool,
        tables_claimed: tableClaim.claimed,
        tables_not_claimed: tableClaim.blocked,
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

async function handleOnlineFlightImport({
  res,
  supabase,
  staff,
  tournamentId,
  targetTournament,
  body,
  seatsPerTable,
  customTables,
}) {
  const rawQualifiers = Array.isArray(body.online_qualifiers)
    ? body.online_qualifiers
    : Array.isArray(body.qualifiers)
      ? body.qualifiers
      : [];

  if (rawQualifiers.length === 0) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Provide At Least One Online Qualifier To Import' },
    });
  }

  // 2026-12-10 (security leftovers): the import had no row cap; every row is
  // parsed, sorted and written as an entry.
  if (rawQualifiers.length > MAX_ONLINE_QUALIFIER_ROWS) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: `Import At Most ${MAX_ONLINE_QUALIFIER_ROWS} Online Qualifiers At A Time` },
    });
  }

  const onlineMode = normalizeOnlineMode(body.mode);
  const normalized = normalizeOnlineFlightQualifiers(rawQualifiers, { mode: onlineMode });

  if (normalized.errors.length > 0 && normalized.qualifiers.length === 0) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: normalized.errors[0]?.message || 'Online Qualifier Rows Failed Validation',
        details: normalized.errors,
      },
    });
  }

  if (normalized.errors.length > 0) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: `${normalized.errors.length} Qualifier Row(s) Have Validation Errors`,
        details: normalized.errors,
      },
    });
  }

  // Load existing target entries for idempotency and occupied seats
  const { data: existingTargetEntries, error: existingErr } = await supabase
    .from('commander_tournament_entries')
    .select('id, player_id, player_name, status, table_number, seat_number, metadata')
    .eq('tournament_id', tournamentId)
    .neq('status', 'cancelled')
    .limit(5000);

  if (existingErr) {
    console.error('[merge-flights] online import target entries read failed', {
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
  const existingCaIds = new Set();
  const existingNames = new Set();
  const occupiedSeats = new Set();
  const occupiedByTable = new Map();

  for (const row of existingRows) {
    const caId = row.metadata?.club_arena_player_id
      ? String(row.metadata.club_arena_player_id).trim().toLowerCase()
      : '';
    if (caId) existingCaIds.add(caId);
    const pname = String(row.player_name || '').trim().toLowerCase();
    if (pname) existingNames.add(pname);
    if (row.table_number && row.seat_number && row.status !== 'eliminated') {
      occupiedSeats.add(`${row.table_number}:${row.seat_number}`);
      occupiedByTable.set(row.table_number, (occupiedByTable.get(row.table_number) || 0) + 1);
    }
  }

  const qualifiersToSeat = normalized.qualifiers.filter((q) => {
    if (q.club_arena_player_id && existingCaIds.has(q.club_arena_player_id.toLowerCase())) {
      return false;
    }
    if (!q.club_arena_player_id && existingNames.has(q.player_name.toLowerCase())) {
      return false;
    }
    return true;
  });

  const skippedExisting = normalized.qualifiers.length - qualifiersToSeat.length;

  if (qualifiersToSeat.length === 0) {
    return res.status(200).json({
      success: true,
      data: {
        imported_count: 0,
        deduplicated_count: normalized.deduplicated_count,
        forfeited_bags: normalized.forfeited_bags,
        total_chips_imported: 0,
        skipped_existing: skippedExisting,
        tables_used: [],
        assignments: [],
        mode: onlineMode,
      },
    });
  }

  // Balanced Day 2 seat draw using cryptoShuffle
  const shuffled = cryptoShuffle(qualifiersToSeat);
  const tablePool = customTables.length > 0 ? [...customTables] : [];
  const openSeatsCount = (tblNum) => {
    let open = 0;
    for (let s = 1; s <= seatsPerTable; s += 1) {
      if (!occupiedSeats.has(`${tblNum}:${s}`)) open += 1;
    }
    return open;
  };

  let capacity = tablePool.reduce((sum, tn) => sum + openSeatsCount(tn), 0);
  let nextAutoTable = tablePool.length > 0 ? Math.max(...tablePool) + 1 : 1;
  while (capacity < shuffled.length) {
    while (tablePool.includes(nextAutoTable)) nextAutoTable += 1;
    tablePool.push(nextAutoTable);
    capacity += openSeatsCount(nextAutoTable);
    nextAutoTable += 1;
  }

  const minTablesNeeded = Math.max(1, Math.ceil(shuffled.length / seatsPerTable));
  const activeTableNums = [];
  let activeCap = 0;
  for (const tn of tablePool) {
    activeTableNums.push(tn);
    activeCap += openSeatsCount(tn);
    if (activeTableNums.length >= minTablesNeeded && activeCap >= shuffled.length) {
      break;
    }
  }

  const tableStates = activeTableNums.map((tn) => {
    const openSeats = [];
    for (let s = 1; s <= seatsPerTable; s += 1) {
      if (!occupiedSeats.has(`${tn}:${s}`)) openSeats.push(s);
    }
    return {
      table_number: tn,
      count: occupiedByTable.get(tn) || 0,
      openSeats: cryptoShuffle(openSeats),
    };
  });

  const nowIso = new Date().toISOString();
  const planned = [];

  for (const qualifier of shuffled) {
    tableStates.sort((a, b) => a.count - b.count || a.table_number - b.table_number);
    const chosenTable = tableStates.find((t) => t.openSeats.length > 0);
    if (!chosenTable) break;
    const seatNumber = chosenTable.openSeats.shift();
    chosenTable.count += 1;
    planned.push({
      qualifier,
      table_number: chosenTable.table_number,
      seat_number: seatNumber,
    });
  }

  const insertRows = planned.map(({ qualifier, table_number, seat_number }) => ({
    tournament_id: tournamentId,
    player_id: null,
    player_name: qualifier.player_name,
    registration_method: 'app',
    status: 'seated',
    table_number,
    seat_number,
    current_chips: qualifier.chip_count,
    metadata: {
      source: 'club_arena_online_flight',
      club_arena_player_id: qualifier.club_arena_player_id,
      flight_label: qualifier.flight_label,
      flight_labels: qualifier.flight_labels,
      email: qualifier.email,
      merge_mode: onlineMode,
      bags_count: qualifier.bags_count,
      forfeited_bags: qualifier.forfeited_bags,
      forfeited_chips: qualifier.forfeited_chips,
      imported_at: nowIso,
      imported_by: staff.id || null,
    },
  }));

  const { data: insertedRows, error: insertErr } = await supabase
    .from('commander_tournament_entries')
    .insert(insertRows)
    .select('id, player_name, table_number, seat_number, current_chips');

  if (insertErr) {
    console.error('[merge-flights] online qualifiers insert failed', {
      tournamentId,
      count: insertRows.length,
      code: insertErr.code,
      message: insertErr.message,
    });
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Import Online Qualifiers Into Day 2' },
    });
  }

  const insertedList = Array.isArray(insertedRows) ? insertedRows : [];
  const assignments = planned.map((item, idx) => {
    const inserted = insertedList[idx] || {};
    return {
      entry_id: inserted.id || null,
      player_name: item.qualifier.player_name,
      club_arena_player_id: item.qualifier.club_arena_player_id,
      flight_label: item.qualifier.flight_label,
      flight_labels: item.qualifier.flight_labels,
      table_number: item.table_number,
      seat_number: item.seat_number,
      current_chips: item.qualifier.chip_count,
      bags_count: item.qualifier.bags_count,
      forfeited_bags: item.qualifier.forfeited_bags,
    };
  });

  assignments.sort((a, b) => a.table_number - b.table_number || a.seat_number - b.seat_number);
  const tablesUsed = [...new Set(assignments.map((a) => a.table_number))].sort((a, b) => a - b);
  const totalChipsImported = assignments.reduce((sum, a) => sum + (Number(a.current_chips) || 0), 0);

  // B-24: online qualifiers sit at real tables too; claim them for the Day 2.
  let tableClaim = { claimed: [], blocked: [] };
  try {
    tableClaim = await claimDay2Tables(supabase, targetTournament, tablesUsed, [], staff);
  } catch (claimErr) {
    console.error('[merge-flights] online import table claim failed', claimErr?.message || claimErr);
  }

  // Audit log entry in commander_audit_logs (live schema verified)
  try {
    const actorName = staff.display_name || staff.email || 'Manager';
    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: targetTournament.venue_id,
      staff_id: staff.id || null,
      actor_type: 'staff',
      actor_name: actorName,
      action: 'tournament_online_flight_imported',
      action_category: 'tournament',
      target_type: 'tournament',
      target_id: tournamentId,
      target_name: targetTournament.name || 'Tournament',
      status: 'success',
      metadata: {
        mode: onlineMode,
        imported_count: assignments.length,
        deduplicated_count: normalized.deduplicated_count,
        forfeited_bags: normalized.forfeited_bags,
        total_chips_imported: totalChipsImported,
        skipped_existing: skippedExisting,
        tables_used: tablesUsed,
      },
    });
    if (auditErr) {
      console.error('[merge-flights] audit log insert error:', auditErr);
    }
  } catch (logErr) {
    console.warn('[merge-flights] audit log warning:', logErr?.message || logErr);
  }

  return res.status(200).json({
    success: true,
    data: {
      imported_count: assignments.length,
      deduplicated_count: normalized.deduplicated_count,
      forfeited_bags: normalized.forfeited_bags,
      total_chips_imported: totalChipsImported,
      skipped_existing: skippedExisting,
      tables_used: tablesUsed,
      tables_claimed: tableClaim.claimed,
      tables_not_claimed: tableClaim.blocked,
      assignments,
      mode: onlineMode,
    },
  });
}

/**
 * B-24 (2026-12-07): the merge seated players at table numbers but never
 * claimed those room tables for the Day 2, so the TD screen said "No Tables
 * Assigned" with the whole field sitting at Table 1, and auto-break, balance
 * and the table map all ignored them. Every table a merge seats players at is
 * now claimed for the Day 2 when it is free, or still held by one of the
 * flights being merged (their play is over). A table another live event or a
 * running cash game holds is never taken; it is reported instead.
 * Exported for the law test.
 */
export function tablesToClaim(roomTables, tableNumbers, day2Id, sourceIds = [], endedHolderIds = []) {
  const wanted = new Set((tableNumbers || []).map(Number));
  // A table still held by an event that has ended (completed or cancelled)
  // is free in every way that matters, same as one held by a merged flight.
  const sources = new Set([...(sourceIds || []), ...(endedHolderIds || [])].map(String));
  const claim = [];
  const blocked = [];
  for (const t of roomTables || []) {
    if (!wanted.has(Number(t.table_number))) continue;
    if (t.tournament_id && String(t.tournament_id) === String(day2Id)) continue;
    const heldBySource = t.tournament_id && sources.has(String(t.tournament_id));
    const free = !t.tournament_id && t.mode !== 'cash' && (!t.status || t.status === 'available');
    const idleCash = !t.tournament_id && t.mode === 'cash' && t.status === 'available';
    if (heldBySource || free || idleCash) claim.push(t);
    else blocked.push(Number(t.table_number));
  }
  return { claim, blocked };
}

async function claimDay2Tables(supabase, target, tableNumbers, sourceIds, staff) {
  if (!tableNumbers || tableNumbers.length === 0) return { claimed: [], blocked: [] };
  const { data: room, error } = await supabase
    .from('commander_tables')
    .select('id, table_number, mode, status, tournament_id')
    .eq('venue_id', target.venue_id)
    .in('table_number', tableNumbers)
    .limit(300);
  if (error) throw error;
  const holders = [...new Set((room || []).map((t) => t.tournament_id).filter((id) => id && String(id) !== String(target.id)))];
  let endedHolders = [];
  if (holders.length) {
    const { data: hs, error: hErr } = await supabase
      .from('commander_tournaments')
      .select('id, status')
      .in('id', holders);
    if (hErr) throw hErr;
    endedHolders = (hs || []).filter((h) => ['completed', 'cancelled'].includes(h.status)).map((h) => h.id);
  }
  const { claim, blocked } = tablesToClaim(room, tableNumbers, target.id, sourceIds, endedHolders);
  const claimed = [];
  const assignedAt = new Date().toISOString();
  const assignedBy = /^[0-9a-f-]{36}$/i.test(String(staff?.id || '')) ? staff.id : null;
  const guard = ['tournament_id.is.null', ...[...sourceIds, ...endedHolders].map((id) => `tournament_id.eq.${id}`)].join(',');
  for (const t of claim) {
    const { data, error: upErr } = await supabase
      .from('commander_tables')
      .update({
        mode: 'tournament',
        table_purpose: 'tournament',
        tournament_id: target.id,
        game_type: null,
        stakes: null,
        status: 'in_use',
        assigned_at: assignedAt,
        assigned_by: assignedBy,
      })
      .eq('id', t.id)
      .eq('venue_id', target.venue_id)
      .or(guard)
      .select('table_number')
      .maybeSingle();
    if (upErr) {
      console.error('[merge-flights] claiming table failed', { table: t.table_number, code: upErr.code, message: upErr.message });
      blocked.push(Number(t.table_number));
    } else if (data) {
      claimed.push(Number(data.table_number));
    } else {
      blocked.push(Number(t.table_number));
    }
  }
  // Table numbers with no row in the room at all cannot be claimed either.
  const known = new Set((room || []).map((t) => Number(t.table_number)));
  for (const n of tableNumbers) if (!known.has(Number(n))) blocked.push(Number(n));
  return { claimed: claimed.sort((a, b) => a - b), blocked: [...new Set(blocked)].sort((a, b) => a - b) };
}

/**
 * Sum of the collected prize pools of every Day 1 flight merged into this
 * Day 2 (so far), plus Day 2's own direct registrations. Stored on
 * actual_prizepool; the merged flight ids are kept in settings so a second
 * merge (Day 1B after Day 1A) adds to the total instead of replacing it.
 */
export function day2PrizePool(flightPools, directPool) {
  const sum = (flightPools || []).reduce((s, n) => s + Math.max(0, Number(n) || 0), 0);
  return Math.round((sum + Math.max(0, Number(directPool) || 0)) * 100) / 100;
}

async function countsFor(supabase, tournamentId, onlyDirect) {
  const { data, error } = await supabase
    .from('commander_tournament_entries')
    .select('status, rebuy_count, addon_taken, metadata')
    .eq('tournament_id', tournamentId)
    .neq('status', 'cancelled')
    .limit(5000);
  if (error) throw error;
  const rows = (data || []).filter((e) => !onlyDirect || !(e.metadata && (e.metadata.merged_from_flights || e.metadata.merge_mode)));
  return {
    entries: rows.filter((e) => e.status !== 'alternate').length,
    rebuys: rows.reduce((s, e) => s + (Number(e.rebuy_count) || 0), 0),
    addons: rows.filter((e) => e.addon_taken).length,
  };
}

async function pinDay2PrizePool(supabase, target, newSourceIds) {
  const { data: day2, error: day2Err } = await supabase
    .from('commander_tournaments')
    .select('*')
    .eq('id', target.id)
    .maybeSingle();
  if (day2Err || !day2) throw day2Err || new Error('Day 2 not found');
  const settings = day2.settings && typeof day2.settings === 'object' ? day2.settings : {};
  const mergedIds = [...new Set([...(Array.isArray(settings.merged_flight_ids) ? settings.merged_flight_ids : []), ...newSourceIds].map(String))];
  const { data: flights, error: fErr } = await supabase
    .from('commander_tournaments')
    .select('*')
    .in('id', mergedIds)
    .eq('venue_id', day2.venue_id);
  if (fErr) throw fErr;
  const flightPools = [];
  for (const f of flights || []) {
    flightPools.push(collectedPrizePool(f, await countsFor(supabase, f.id, false)));
  }
  const directPool = collectedPrizePool(day2, await countsFor(supabase, day2.id, true));
  const pool = day2PrizePool(flightPools, directPool);
  const { error: upErr } = await supabase
    .from('commander_tournaments')
    .update({ actual_prizepool: pool, settings: { ...settings, merged_flight_ids: mergedIds } })
    .eq('id', day2.id)
    .eq('venue_id', day2.venue_id);
  if (upErr) throw upErr;
  return pool;
}
