/**
 * Day 2 Flight Merge & Seat Redraw API
 * POST /api/commander/tournaments/[id]/merge-flights
 *
 * Merges surviving/bagged players from multiple Day 1 flights into a Day 2 target
 * tournament with Best Stack Forward or Cumulative Stack rules, performs a
 * cryptographically shuffled balanced Day 2 seat redraw, and inserts entries
 * idempotently.
 */
import { notifySeatTables } from '../../../../src/lib/commander/seatTableSync';
import crypto from 'crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardManager, guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { LIVE_ENTRY_STATUSES } from '../../../../src/lib/commander/tournamentEntryStatus';
import { collectedPrizePool } from './payout';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readTournamentRows } from '../../../../src/lib/commander/readTournamentRows';
import { isStaleWrite } from '../../../../src/lib/commander/dbErrors';
import { UUID_RE, isValidRouteUuid } from '../../../../src/lib/commander/uuidGuard';

export { UUID_RE };

// Preview of how duplicate Day 1 bags will merge. Uses the same player matching
// (playerMatchKey) and chip rules as the POST merge so the preview never disagrees.
function summarizeMultiBagMerge(entries, mode, doubleBagBonus) {
  const groups = new Map();
  for (const e of entries) {
    const key = playerMatchKey(e);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const cumulative = mode === 'cumulative';
  const bonus = Math.max(0, Math.round(Number(doubleBagBonus) || 0));
  const players = [];
  let surrendered = 0;
  let chipsAdvancing = 0;
  for (const bags of groups.values()) {
    const sorted = [...bags].sort((x, y) => (Number(y.current_chips) || 0) - (Number(x.current_chips) || 0));
    const chips = cumulative
      ? sorted.reduce((sum, x) => sum + Math.max(0, Number(x.current_chips) || 0), 0)
      : Math.max(0, Number(sorted[0].current_chips) || 0) + (sorted.length > 1 ? bonus : 0);
    chipsAdvancing += chips;
    if (sorted.length > 1) {
      if (!cumulative) surrendered += sorted.length - 1;
      players.push({
        player_name: sorted[0].player_name || 'Player',
        bags_count: sorted.length,
        surrendered_bags: cumulative ? 0 : sorted.length - 1,
        kept_chips: chips,
        source_flight_names: [...new Set(sorted.map((x) => x.flight_label).filter(Boolean))],
      });
    }
  }
  return {
    mode: cumulative ? 'cumulative' : 'best_stack_forward',
    total_input_bags: entries.length,
    advancing_count: groups.size,
    surrendered_count: surrendered,
    total_chips_advancing: chipsAdvancing,
    total_double_bag_bonuses: cumulative ? 0 : players.length * bonus,
    multi_bag_players: players,
  };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/merge-flights');
    _supabase = createClient(url, key);
  }
  return _supabase;
}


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

function mergeEntryId(tournamentId, matchKey) {
  const bytes = crypto.createHash('sha256').update(JSON.stringify(['day-2-entry', tournamentId, matchKey])).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80; // RFC 9562 name-based UUIDv8
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}

function playerMatchKey(entry) {
  const pid = entry?.player_id ? String(entry.player_id).trim() : '';
  if (pid) return `pid:${pid}`;
  if (entry?.metadata?.member_id) return 'member:' + entry.metadata.member_id;
  const name = String(entry?.player_name || '').trim().toLowerCase();
  const phone = String(entry?.player_phone || '').replace(/\D+/g, '');
  return `name:${name}|phone:${phone}`;
}

function isSurvivingEntry(entry) {
  return LIVE_ENTRY_STATUSES.includes(entry?.status) && Number(entry.current_chips) > 0;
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

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      const staff = await guardStaff(req, res);
      if (!staff) return;

      const { id: tournamentId } = req.query;
      if (!tournamentId || typeof tournamentId !== 'string' || !isValidRouteUuid(tournamentId, { allowLegacyTestStub: true })) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Target Tournament UUID Is Required' },
        });
      }

      const supabase = getSupabase();
      const { data: targetTournament, error: targetErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, status, is_multi_day, flight_label, current_day, total_days, parent_tournament_id, schedule_group_id, settings')
        .eq('id', tournamentId)
        .maybeSingle();

      if (targetErr) {
        console.error('[merge-flights] GET target tournament read failed', {
          tournamentId, code: targetErr.code, message: targetErr.message,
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

      const { data: venueTourneys, error: listErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, status, flight_label, is_multi_day, current_day, total_days, parent_tournament_id, schedule_group_id, current_entries, players_remaining, scheduled_start')
        .eq('venue_id', targetTournament.venue_id)
        .limit(200);

      if (listErr) {
        console.error('[merge-flights] GET candidate flights read failed', {
          tournamentId, code: listErr.code, message: listErr.message,
        });
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Load Candidate Flights' },
        });
      }

      const targetGroupId = targetTournament.schedule_group_id ? String(targetTournament.schedule_group_id) : null;
      const candidates = (Array.isArray(venueTourneys) ? venueTourneys : [])
        .filter((t) => t && String(t.id) !== String(tournamentId))
        .map((t) => {
          const parentMatch = String(t.parent_tournament_id || '') === String(tournamentId);
          const groupMatch = Boolean(targetGroupId && t.schedule_group_id && String(t.schedule_group_id) === targetGroupId);
          const unlinkedMultiDay = Boolean(t.is_multi_day && !t.parent_tournament_id);
          if (!parentMatch && !groupMatch && !unlinkedMultiDay) return null;
          return {
            ...t,
            match_reason: parentMatch ? 'parent_tournament_id' : (groupMatch ? 'schedule_group_id' : 'unlinked_multi_day'),
          };
        })
        .filter(Boolean)
        .sort((a, b) => {
          const rank = (m) => (m === 'parent_tournament_id' ? 0 : (m === 'schedule_group_id' ? 1 : 2));
          const rDiff = rank(a.match_reason) - rank(b.match_reason);
          if (rDiff !== 0) return rDiff;
          return String(a.scheduled_start || '').localeCompare(String(b.scheduled_start || ''));
        });

      const previewMode = normalizeOnlineMode(
        req.query?.merge_mode || req.query?.mode || targetTournament.settings?.merge_mode || 'best_stack'
      );
      const previewBonus = Number(req.query?.double_bag_bonus ?? targetTournament.settings?.double_bag_bonus ?? 0) || 0;
      let multiBagSummary = summarizeMultiBagMerge([], previewMode, previewBonus);

      if (candidates.length > 0) {
        const candidateIds = candidates.map((c) => c.id);
        const candidateById = new Map(candidates.map((c) => [String(c.id), c]));
        const { data: previewEntries, error: previewErr } = await readTournamentRows((options) => supabase
          .from('commander_tournament_entries')
          .select('id, tournament_id, player_id, player_name, player_phone, status, current_chips, metadata', options)
          .in('tournament_id', candidateIds)
          .in('status', LIVE_ENTRY_STATUSES)
          .gt('current_chips', 0));
        if (previewErr) {
          console.warn('[merge-flights] GET multi-bag preview entries read warning:', previewErr.message || previewErr);
        } else {
          const enrichedPreview = (Array.isArray(previewEntries) ? previewEntries : [])
            .filter(isSurvivingEntry)
            .map((e) => {
              const flight = candidateById.get(String(e.tournament_id));
              return {
                ...e,
                flight_label: flight?.flight_label || flight?.name || null,
              };
            });
          multiBagSummary = summarizeMultiBagMerge(enrichedPreview, previewMode, previewBonus);
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          target_tournament: {
            id: targetTournament.id,
            name: targetTournament.name,
            schedule_group_id: targetGroupId,
          },
          flights: candidates,
          candidate_flights: candidates,
          multi_bag_summary: multiBagSummary,
        },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const { id: tournamentId } = req.query;
    if (!tournamentId || typeof tournamentId !== 'string' || !isValidRouteUuid(tournamentId, { allowLegacyTestStub: true })) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Target Tournament UUID Is Required' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const isOnlineImport =
      body.action === 'import_online_flight' ||
      (Array.isArray(body.online_qualifiers) && (!Array.isArray(body.source_tournament_ids) || body.source_tournament_ids.length === 0));

    const rawRequestedMode = body.merge_mode ?? body.mode;
    const modeRaw = rawRequestedMode ? String(rawRequestedMode).trim() : (isOnlineImport ? 'best_stack_forward' : 'best_stack');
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
      .select('id, venue_id, name, status, flight_label, is_multi_day, parent_tournament_id')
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
      if (!src.is_multi_day || (src.parent_tournament_id && String(src.parent_tournament_id) !== String(tournamentId))) {
        return res.status(400).json({
          success: false,
          error: { code: 'WRONG_FLIGHT', message: 'Choose A Multi-Day Flight Linked To This Event Or An Unlinked Flight' },
        });
      }
      if (String(src.venue_id) !== String(targetTournament.venue_id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_VENUE', message: 'Source Flight Belongs To A Different Venue' },
        });
      }
    }

    // 3. Query surviving/bagged entries across all source flights
    const { data: rawEntries, error: entriesErr } = await readTournamentRows(options => supabase
      .from('commander_tournament_entries')
      .select('id, tournament_id, player_id, player_name, player_phone, status, current_chips, table_number, seat_number, metadata', options)
      .in('tournament_id', sourceIds)
      .in('status', LIVE_ENTRY_STATUSES)
      .gt('current_chips', 0));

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

    // Optional Double-Bag Bonus (best-stack only, default 0): a player who bagged in more
    // than one flight keeps their best stack plus a flat bonus set by the room.
    const doubleBagBonus = Math.max(
      0,
      Math.round(Number(body.double_bag_bonus ?? body.doubleBagBonus ?? targetTournament.settings?.double_bag_bonus ?? 0) || 0)
    );

    // 4. Merge duplicate players across flights
    const grouped = new Map();
    for (const entry of survivors) {
      const key = playerMatchKey(entry);
      if (!grouped.has(key)) {
        grouped.set(key, []);
      }
      grouped.get(key).push(entry);
    }

    const mergedPlayers = [];

    for (const [key, bags] of grouped.entries()) {
      const sortedBags = [...bags].sort(
        (a, b) => (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0)
      );
      const best = sortedBags[0];
      const bagCount = sortedBags.length;
      const surrenderedForPlayer = mode === 'best_stack' ? Math.max(0, bagCount - 1) : 0;

      const mergedChips =
        mode === 'cumulative'
          ? sortedBags.reduce((sum, b) => sum + Math.max(0, Number(b.current_chips) || 0), 0)
          : Math.max(0, Number(best.current_chips) || 0) + (bagCount > 1 ? doubleBagBonus : 0);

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
        member_id: best.metadata?.member_id || null,
        player_name: best.player_name || sortedBags.find((b) => b.player_name)?.player_name || 'Player',
        player_phone: best.player_phone || sortedBags.find((b) => b.player_phone)?.player_phone || null,
        current_chips: mergedChips,
        bags_count: bagCount,
        surrendered_bags: surrenderedForPlayer,
        source_flight_ids: sourceFlightIds,
        source_flight_names: sourceFlightNames,
      });
    }

    const multiBagSummary = {
      mode: mode === 'cumulative' ? 'cumulative' : 'best_stack_forward',
      total_input_bags: survivors.length,
      advancing_count: mergedPlayers.length,
      surrendered_count: mergedPlayers.reduce((sum, mp) => sum + (Number(mp.surrendered_bags) || 0), 0),
      total_chips_advancing: mergedPlayers.reduce((sum, mp) => sum + (Number(mp.current_chips) || 0), 0),
      total_double_bag_bonuses: mode === 'cumulative' ? 0 : mergedPlayers.filter((mp) => mp.bags_count > 1).length * doubleBagBonus,
      multi_bag_players: mergedPlayers
        .filter((mp) => mp.bags_count > 1)
        .map((mp) => ({
          player_name: mp.player_name,
          bags_count: mp.bags_count,
          surrendered_bags: mp.surrendered_bags,
          kept_chips: mp.current_chips,
          source_flight_names: mp.source_flight_names,
        })),
    };

    // 5. Idempotency: inspect existing entries in target tournament
    const { data: existingTargetEntries, error: existingErr } = await day2TargetEntries(supabase, tournamentId);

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
    const existingByKey = new Map(existingRows.map(entry => [playerMatchKey(entry), entry]));
    // Older redraws omitted the venue membership id. A name match without
    // that identity needs review before we can create another chair.
    const walkIns = new Set(existingRows.filter(row => !row.player_id && !row.metadata?.member_id).map(playerMatchKey));
    if (mergedPlayers.some(player => player.member_id && !existingByKey.has(player.matchKey) &&
      walkIns.has(playerMatchKey({ player_name: player.player_name, player_phone: player.player_phone })))) {
      return res.status(409).json({ success: false, error: { code: 'REVIEW_IDENTITY', message: 'A Day 2 Ticket With The Same Name And Phone Has No Linked Member. Review The Player Roster Before Merging.' } });
    }
    const playersToSeat = mergedPlayers.filter(player => !existingByKey.has(player.matchKey));
    const stackUpdates = [];
    for (const player of mergedPlayers) {
      const entry = existingByKey.get(player.matchKey);
      const meta = entry?.metadata;
      if (!Array.isArray(meta?.merged_from_flights)) continue;
      const extra = grouped.get(player.matchKey).filter(bag => !meta.merged_from_flights.includes(bag.tournament_id));
      if (!extra.length) continue;
      // An in-play stack includes chips won or lost after the redraw. Only
      // combine measured bags automatically before Day 2 starts.
      if (!['registration', 'registering', 'scheduled'].includes(targetTournament.status) || entry.status !== 'seated' || meta.merge_mode !== mode) {
        return res.status(409).json({ success: false, error: { code: 'REVIEW_STACK',
          message: 'Review The Existing Day 2 Stack And Merge Rule In Tournament Director Before Adding Another Bag' } });
      }
      const oldChips = Number(entry.current_chips);
      const chips = extra.map(bag => Number(bag.current_chips));
      const newChips = mode === 'cumulative' ? chips.reduce((sum, n) => sum + n, oldChips) : Math.max(oldChips, ...chips);
      const flights = [...new Set([...meta.merged_from_flights, ...player.source_flight_ids])];
      stackUpdates.push({ entry, chips: newChips, metadata: { ...meta, merged_from_flights: flights,
        source_flight_names: [...new Set([...(meta.source_flight_names || []), ...player.source_flight_names])],
        bags_count: Number(meta.bags_count || 1) + extra.length,
        surrendered_bags: Number(meta.surrendered_bags || 0) + (mode === 'best_stack' ? extra.length : 0) } });
    }
    const totalSurrenderedBags = playersToSeat.reduce((sum, p) => sum + p.surrendered_bags, 0)
      + stackUpdates.reduce((sum, u) => sum + u.metadata.surrendered_bags - Number(u.entry.metadata.surrendered_bags || 0), 0);
    const skippedExisting = mergedPlayers.length - playersToSeat.length - stackUpdates.length;

    // 6. Fisher-Yates shuffle (crypto.randomInt) & balanced Day 2 table/seat assignment
    const plannedAssignments = await drawRoomSeats(supabase, targetTournament, sourceIds, playersToSeat, existingRows, customTables, seatsPerTable, survivors);
    if (!plannedAssignments) return res.status(409).json({ success: false, error: { code: 'TABLE_CAPACITY', message: 'Choose Available Room Tables With Enough Open Seats For This Draw' } });
    const tablesUsed = [...new Set(plannedAssignments.map(row => row.table_number))].sort((a, b) => a - b);
    const nowIso = new Date().toISOString();

    // 7. Insert merged Day 2 entries into commander_tournament_entries
    const insertRows = plannedAssignments.map(({ player, table_number, seat_number }) => ({
      // The same verified identity in this Day 2 must get the same entry
      // even if two managers redraw concurrently and choose different seats.
      id: mergeEntryId(tournamentId, player.matchKey),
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
        ...(player.member_id ? { member_id: player.member_id } : {}),
        merged_from_flights: player.source_flight_ids,
        source_flight_names: player.source_flight_names,
        merge_mode: mode,
        bags_count: player.bags_count,
        surrendered_bags: player.surrendered_bags,
        merged_at: nowIso,
        merged_by: staff.id || null,
      },
    }));

    const seating = await commitDay2Seating(supabase, targetTournament, sourceIds, survivors, insertRows, stackUpdates, staff);
    if (seating.error) return returnSeatingError(res, seating.error);
    notifySeatTables({ venueId: targetTournament.venue_id, tournamentId, tables: [...tablesUsed, ...seating.claimed], reason: 'flights_merged' });

    const assignments = plannedAssignments.map((item, idx) => {
      const inserted = seating.entriesById.get(insertRows[idx].id);
      return {
        entry_id: inserted.id,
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



    // 7b. 2026-12-07 QA sweep (money): the Day 2 prize pool was computed from
    // Day 2's own entry rows, i.e. (players who ADVANCED) x buy-in. Two
    // 100-entry flights sending 20 players each paid out 40 buy-ins instead of
    // 200. Every buy-in, rebuy and add-on was collected on the Day 1 flights,
    // so the Day 2 pool is the sum of the merged flights' collected pools plus
    // anything registered directly into Day 2, and it is pinned on
    // actual_prizepool, which every payout path already reads first.
    let day2Pool = null;
    const pinnedFlights = targetTournament.settings?.merged_flight_ids || [];
    try {
      if (assignments.length || stackUpdates.length || sourceIds.some(id => !pinnedFlights.includes(id))) {
        day2Pool = await pinDay2PrizePool(supabase, targetTournament, sourceIds);
      }
    } catch (poolErr) {
      console.error('[merge-flights] Day 2 prize pool update failed', poolErr?.message || poolErr);
      return res.status(503).json({ success: false, error: { code: 'POOL_PENDING', message: 'Entries Saved. Retry This Merge To Finish Updating The Prize Pool.' } });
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
        updated_stacks: stackUpdates.length,
        surrendered_bags: totalSurrenderedBags,
        tables_used: tablesUsed,
        assignments,
        skipped_existing: skippedExisting,
        prize_pool: day2Pool,
        tables_claimed: seating.claimed,
        tables_not_claimed: [],
        multi_bag_summary: multiBagSummary,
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
  const { data: existingTargetEntries, error: existingErr } = await day2TargetEntries(supabase, tournamentId);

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
  for (const row of existingRows) {
    const caId = row.metadata?.club_arena_player_id
      ? String(row.metadata.club_arena_player_id).trim().toLowerCase()
      : '';
    if (caId) existingCaIds.add(caId);
    const pname = String(row.player_name || '').trim().toLowerCase();
    if (pname) existingNames.add(pname);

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
  const drawn = await drawRoomSeats(supabase, targetTournament, [], qualifiersToSeat, existingRows, customTables, seatsPerTable);
  if (!drawn) return res.status(409).json({ success: false, error: { code: 'TABLE_CAPACITY', message: 'Choose Available Room Tables With Enough Open Seats For This Draw' } });
  const planned = drawn.map(({ player: qualifier, table_number, seat_number }) => ({ qualifier, table_number, seat_number }));
  const tablesUsed = [...new Set(planned.map(row => row.table_number))].sort((a, b) => a - b);
  const nowIso = new Date().toISOString();

  const insertRows = planned.map(({ qualifier, table_number, seat_number }) => ({
    id: mergeEntryId(tournamentId, 'online:' + String(qualifier.club_arena_player_id || qualifier.player_name).trim().toLowerCase()),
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

  const seating = await commitDay2Seating(supabase, targetTournament, [], [], insertRows, [], staff);
  if (seating.error) return returnSeatingError(res, seating.error);
  notifySeatTables({ venueId: targetTournament.venue_id, tournamentId, tables: [...tablesUsed, ...seating.claimed], reason: 'flights_merged' });

  const assignments = planned.map((item, idx) => {
    const inserted = seating.entriesById.get(insertRows[idx].id);
    return {
      entry_id: inserted.id,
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

  const totalChipsImported = assignments.reduce((sum, a) => sum + (Number(a.current_chips) || 0), 0);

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
      tables_claimed: seating.claimed,
      tables_not_claimed: [],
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
    if (['maintenance', 'reserved', 'closed'].includes(t.status) || t.current_game_id) { blocked.push(Number(t.table_number)); continue; }
    if (t.tournament_id && String(t.tournament_id) === String(day2Id)) continue;
    const heldBySource = t.tournament_id && sources.has(String(t.tournament_id));
    const free = !t.tournament_id && t.mode !== 'cash' && (!t.status || t.status === 'available');
    const idleCash = !t.tournament_id && t.mode === 'cash' && t.status === 'available';
    if (heldBySource || free || idleCash) claim.push(t);
    else blocked.push(Number(t.table_number));
  }
  return { claim, blocked };
}

async function endedTableHolders(supabase, room, targetId) {
  const holders = [...new Set((room || []).map((t) => t.tournament_id).filter((id) => id && String(id) !== String(targetId)))];
  let endedHolders = [];
  if (holders.length) {
    const { data: hs, error: hErr } = await supabase
      .from('commander_tournaments')
      .select('id, status')
      .in('id', holders);
    if (hErr) throw hErr;
    endedHolders = (hs || []).filter((h) => ['completed', 'cancelled'].includes(h.status)).map((h) => h.id);
  }
  return endedHolders;
}

// Draw only actual room chairs. Explicit table numbers must all be eligible.
// Without a selection, reuse the Day 2 tables first and take only the extra
// tables needed. Both online imports and physical flight redraws use this.
async function drawRoomSeats(supabase, target, sourceIds, players, entries, requested, seatsPerTable, sourceEntries = []) {
  if (!players.length) return [];
  const { data: room, error } = await supabase.from('commander_tables')
    .select('id, table_number, max_seats, mode, status, tournament_id, current_game_id').eq('venue_id', target.venue_id)
    .order('table_number').limit(500);
  if (error) throw error;
  const ended = await endedTableHolders(supabase, room, target.id);
  const numbers = requested.length ? requested : room.map(t => Number(t.table_number));
  const occupiedSourceChairs = new Set(sourceEntries
    .filter(entry => entry.table_number != null && entry.seat_number != null && entry.status !== 'bagged')
    .map(entry => entry.tournament_id + ':' + entry.table_number));
  const eligibleRoom = room.filter(table => ended.includes(table.tournament_id)
    || !occupiedSourceChairs.has(table.tournament_id + ':' + table.table_number));
  const {claim, blocked} = tablesToClaim(eligibleRoom, numbers, target.id, sourceIds, ended);
  const own = room.filter(t => t.tournament_id === target.id && numbers.includes(Number(t.table_number))
    && !blocked.includes(Number(t.table_number)));
  const tables = [...own, ...claim];
  if (requested.length && (blocked.length || tables.length !== requested.length)) return null;
  const seated = entries.filter(e => ['registered','seated','active'].includes(e.status) && e.table_number && e.seat_number);
  const used = new Set(seated.map(e => e.table_number + ':' + e.seat_number));
  const open = [];
  let capacity = 0;
  for (const table of tables) {
    const number = Number(table.table_number);
    const seats = [];
    for (let seat = 1; seat <= Math.min(seatsPerTable, Number(table.max_seats) || 9); seat++) {
      if (!used.has(number + ':' + seat)) seats.push(seat);
    }
    if (seats.length) open.push({number, seats:cryptoShuffle(seats), count:seated.filter(e => Number(e.table_number) === number).length});
    capacity += seats.length;
    if (capacity >= players.length) break;
  }
  if (capacity < players.length) return null;
  return cryptoShuffle(players).map(player => {
    open.sort((a,b) => a.count - b.count || a.number - b.number);
    const table = open.find(t => t.seats.length);
    table.count++;
    return { player, table_number:table.number, seat_number:table.seats.pop() };
  });
}

function day2TargetEntries(supabase, tournamentId) {
  return readTournamentRows(options => supabase
    .from('commander_tournament_entries')
    .select('id, player_id, player_name, player_phone, status, table_number, seat_number, metadata, current_chips', options)
    .eq('tournament_id', tournamentId)
    .neq('status', 'cancelled'));
}

async function commitDay2Seating(supabase, target, sourceIds, sourceEntries, entries, updates, staff) {
  if (!entries.length && !updates.length) return { entriesById: new Map(), claimed: [] };
  const actorId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(staff?.id ?? '')) ? staff.id : null;
  const { data, error } = await supabase.rpc('commander_commit_day2_seating', {
    p_tournament_id: target.id,
    p_venue_id: target.venue_id,
    p_expected_status: target.status,
    p_source_ids: sourceIds,
    p_source_entries: sourceEntries.map(e => ({
      id: e.id, tournament_id: e.tournament_id, status: e.status, current_chips: e.current_chips,
      player_id: e.player_id ?? null, player_name: e.player_name ?? null, player_phone: e.player_phone ?? null,
      member_id: e.metadata?.member_id == null ? null : String(e.metadata.member_id)
    })),
    p_entries: entries,
    p_updates: updates.map(({ entry, chips, metadata }) => ({
      id: entry.id, previous_chips: entry.current_chips, previous_metadata: entry.metadata, chips, metadata
    })),
    p_actor_id: actorId
  });
  if (error) return { error };
  const entriesById = new Map((Array.isArray(data?.entries) ? data.entries : []).map(row => [row.id, row]));
  if (entriesById.size !== entries.length || !entries.every(row => {
    const saved = entriesById.get(row.id);
    return saved?.table_number === row.table_number && saved?.seat_number === row.seat_number;
  }) || data?.updated_stacks !== updates.length || !Array.isArray(data?.claimed)) {
    return { error: { code: 'RECEIPT_UNAVAILABLE' } };
  }
  return { entriesById, claimed: data.claimed.sort((a, b) => a - b) };
}

function returnSeatingError(res, error) {
  if (error.code === '23505' || error.code === '40P01' || isStaleWrite(error)) {
    if (error.message === 'TABLE_CHANGED') {
      return res.status(409).json({ success: false, error: { code: 'TABLE_CHANGED', message: 'Table Assignment Changed. Refresh The Draw.' } });
    }
    if (error.message === 'FLIGHT_CHANGED') {
      return res.status(409).json({ success: false, error: { code: 'FLIGHT_CHANGED', message: 'Source Flight Changed. Reload Before Merging.' } });
    }
    if (error.message === 'Day 2 stack changed') {
      return res.status(409).json({ success: false, error: { code: 'STACK_CHANGED', message: 'Day 2 Stack Changed. Reload And Retry The Merge.' } });
    }
    return res.status(409).json({ success: false, error: { code: 'MERGE_CHANGED', message: 'Day 2 Event, Players Or Seats Changed. Reload And Retry.' } });
  }
  console.warn('[merge-flights] seating receipt unavailable:', error.code || error.message);
  return res.status(503).json({ success: false, error: { code: 'SEATING_UNCONFIRMED', message: 'Could Not Verify The Seating Result. Review The Day 2 Roster Before Trying Again.' } });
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
  const { data, error } = await readTournamentRows(options => supabase
    .from('commander_tournament_entries')
    .select('id, status, rebuy_count, addon_taken, metadata', options)
    .eq('tournament_id', tournamentId)
    .neq('status', 'cancelled'));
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
  if (!Array.isArray(flights) || mergedIds.some(id => !flights.some(flight => flight.id === id))) {
    throw new Error('Could Not Confirm Every Merged Flight');
  }
  const flightPools = [];
  for (const f of flights || []) {
    flightPools.push(collectedPrizePool(f, await countsFor(supabase, f.id, false)));
  }
  const directPool = collectedPrizePool(day2, await countsFor(supabase, day2.id, true));
  const pool = day2PrizePool(flightPools, directPool);
  let update = supabase
    .from('commander_tournaments')
    .update({ actual_prizepool: pool, settings: { ...settings, merged_flight_ids: mergedIds } })
    .eq('id', day2.id)
    .eq('venue_id', day2.venue_id);
  // The clock and flight mergers share settings. Preserve a concurrent clock
  // start, or another merge's flight list, and let the idempotent retry re-read.
  update = day2.settings == null ? update.is('settings', null) : update.eq('settings', JSON.stringify(day2.settings));
  const { data, error } = await update.select('id').maybeSingle();
  if (error || !data) throw error || new Error('Event Changed During Merge');
  return pool;
}
