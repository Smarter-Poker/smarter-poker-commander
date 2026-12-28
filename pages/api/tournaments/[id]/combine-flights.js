/**
 * Combine Multi-Flight Day 1 Bags Into Day 2 API
 * POST /api/commander/tournaments/[id]/combine-flights
 *
 * Collects all `bagged` entries across linked Day 1 flights (`parent_tournament_id = id`
 * or explicit `flight_ids`), enforces Best Stack Forward (optional duplicate-bag min-cash),
 * rolls up total entries & prize pool onto Day 2, and seeds active Day 2 entries.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { logAction } from '../../../../src/lib/commander/audit';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { isLiveEntryIdentityConflict } from '../../../../src/lib/commander/liveEntryIdentity';
import { LIVE_ENTRY_STATUSES } from '../../../../src/lib/commander/tournamentEntryStatus';
import { seatMovePatch } from '../../../../src/lib/commander/seatMovePatch';
import { broadcastTableSync } from '../../../../src/lib/commander/tableTabletAuth';
import { fireServerVenuePulse } from '../../../../src/lib/commander/venueRealtimePulse';
import { recordStaffAction } from '../../../../src/lib/commander/staffAudit';
import { prizePoolCounts } from '../../../../src/lib/commander/prizePoolCounts';
import { resolveBestStackForwardBags } from '../../../../src/lib/commander/bestStackForward';
import { collectedPrizePool, bountyPortionPerEntry } from './payout';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../../src/lib/commander/serviceRequestReroute';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/combine-flights');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizePhoneDigits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length >= 10 ? digits : '';
}

/**
 * Authoritative unique player/entry identity key matching merge-flights.js:
 *  1. player_id
 *  2. metadata.member_id
 *  3. normalized 10+ digit player_phone
 *  4. unique entry id when walk-in lacks ID and phone (NEVER merge two distinct walk-ins just because they share player_name!)
 */
export function resolveFlightEntryIdentityKey(entry, { strictWalkInIdentity = false } = {}) {
  if (!entry || typeof entry !== 'object') return `walkin_entry:${Math.random()}`;
  if (entry.player_id) return `pid:${entry.player_id}`;
  const memberId = entry.member_id || entry.metadata?.member_id;
  if (memberId) return `member:${memberId}`;
  const phone = normalizePhoneDigits(entry.player_phone || entry.metadata?.player_phone);
  if (phone) return `phone:${phone}`;
  const normName = String(entry.player_name || '').trim().toLowerCase();
  if (!strictWalkInIdentity && normName) {
    return `walkin_name:${normName}`;
  }
  const uniqueId = entry.id || entry.metadata?.source_entry_id || `${entry.tournament_id || 'flight'}:${entry.seat_number || 0}:${entry.player_name || ''}`;
  return `walkin_entry:${uniqueId}`;
}

/**
 * Identity key for multi-flight bag deduplication:
 *  1) linked platform account (`player_id`)
 *  2) linked club member card (`member_id` or `metadata.member_id`)
 *  3) unique source entry ID (`metadata.source_entry_id` or `entry.id`) so two
 *     unlinked walk-ins who happen to share the same `player_name` are NEVER
 *     merged into one player or stripped of their chip bag.
 */
export function flightBagIdentityKey(entry, fallbackIndex = 0, { dedupeWalkInsByName = false } = {}) {
  if (entry?.player_id && String(entry.player_id).trim()) {
    return `pid:${String(entry.player_id).trim()}`;
  }
  const memberId = entry?.member_id ?? entry?.metadata?.member_id;
  if (memberId && String(memberId).trim()) {
    return `mid:${String(memberId).trim()}`;
  }
  if (dedupeWalkInsByName && entry?.player_name && String(entry.player_name).trim()) {
    return `name:${String(entry.player_name).trim().toLowerCase()}`;
  }
  const entryId = entry?.metadata?.source_entry_id ?? entry?.id;
  if (entryId && String(entryId).trim()) {
    return `eid:${String(entryId).trim()}`;
  }
  return `walkin:${fallbackIndex}`;
}

/**
 * Pure Best-Stack-Forward merge engine exported for direct unit testing.
 * Pure Best-Stack-Forward merge engine exported for direct unit testing.
 * Keeps the largest chip bag per unique verified player identity; when
 * `strictWalkInIdentity` is true (or `dedupeWalkInsByName === false`),
 * never merges two distinct anonymous walk-ins who happen to share the same name.
 */
export function mergeFlightBags(
  baggedEntries = [],
  { bestStackForward = true, strictWalkInIdentity = false, dedupeWalkInsByName, minCashAmount = 0 } = {}
) {
  const effectiveStrict = dedupeWalkInsByName === false ? true : Boolean(strictWalkInIdentity);
  return resolveBestStackForwardBags(baggedEntries, {
    bestStackForward: Boolean(bestStackForward),
    strictWalkInIdentity: effectiveStrict,
    minCashAmount,
  });
}

function computeCombinedFlightPrizePool(flights = [], allFlightEntries = [], day2 = null) {
  const entriesByFlight = new Map();
  for (const e of Array.isArray(allFlightEntries) ? allFlightEntries : []) {
    if (!e || e.status === 'cancelled') continue;
    const fid = String(e.tournament_id || '');
    if (!entriesByFlight.has(fid)) entriesByFlight.set(fid, []);
    entriesByFlight.get(fid).push(e);
  }
  let sumFlightPools = 0;
  for (const f of Array.isArray(flights) ? flights : []) {
    const explicitActual = Number(f?.actual_prizepool) || 0;
    if (explicitActual > 0) {
      sumFlightPools += explicitActual;
      continue;
    }
    const flightEntries = entriesByFlight.get(String(f.id)) || [];
    const counts = flightEntries.length > 0
      ? prizePoolCounts(flightEntries)
      : { entries: Math.max(0, Number(f?.current_entries) || 0), rebuys: 0, addons: 0 };
    const netBuyin = Math.max(0, (Number(f?.buyin_amount) || 0) - bountyPortionPerEntry(f));
    const rebuyAmt = Math.max(0, Number(f?.rebuy_amount) || 0);
    const addonAmt = Math.max(0, Number(f?.addon_amount) || 0);
    sumFlightPools += (counts.entries * netBuyin) + (counts.rebuys * rebuyAmt) + (counts.addons * addonAmt);
  }
  const seriesGuarantee = Math.max(
    Number(day2?.guaranteed_pool) || 0,
    ...flights.map((f) => Number(f?.settings?.series_guaranteed_pool || f?.guaranteed_pool) || 0),
    0
  );
  return Math.max(sumFlightPools, seriesGuarantee);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyNonDirector(res, staff)) return;

    const { id: day2Id } = req.query;
    const body = req.body || {};
    const {
      flight_ids,
      duplicate_bag_min_cash,
      duplicate_bag_bonus = 0,
      reseed_day2_seats = false,
    } = body;
    const best_stack_forward = body.best_stack_forward !== undefined
      ? Boolean(body.best_stack_forward)
      : body.multi_bag_policy !== 'cumulative';
    const resolvedMinCashBonus = Math.max(
      0,
      Number(duplicate_bag_min_cash !== undefined && duplicate_bag_min_cash !== '' ? duplicate_bag_min_cash : duplicate_bag_bonus) || 0
    );

    if (!day2Id) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Day 2 Tournament ID Required' } });
    }

    const sb = getSupabase();
    const { data: day2, error: d2Err } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status, tournament_type, buyin_amount, bounty_amount, rebuy_amount, addon_amount, current_entries, guaranteed_pool, actual_prizepool, settings')
      .eq('id', day2Id)
      .maybeSingle();

    if (d2Err || !day2) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Day 2 Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, day2, 'Tournament')) return;

    // Locate linked Day 1 flights in this same venue
    let flightQuery = sb
      .from('commander_tournaments')
      .select('id, name, flight_label, tournament_type, current_entries, actual_prizepool, guaranteed_pool, buyin_amount, bounty_amount, rebuy_amount, addon_amount, settings')
      .eq('venue_id', day2.venue_id)
      .limit(32);

    if (Array.isArray(flight_ids) && flight_ids.length > 0) {
      flightQuery = flightQuery.in('id', flight_ids);
    } else {
      flightQuery = flightQuery.eq('parent_tournament_id', day2Id);
    }

    const { data: flights, error: fErr } = await flightQuery;
    if (fErr) {
      return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Load Linked Day 1 Flights' } });
    }
    if (!flights || flights.length === 0) {
      return res.status(400).json({ success: false, error: { code: 'NO_FLIGHTS', message: 'No Linked Day 1 Flights Found To Combine' } });
    }

    const flightIdList = flights.map((f) => f.id);
    const flightLabelById = Object.fromEntries(flights.map((f) => [f.id, f.flight_label || f.name]));

    const { rows: allFlightEntries } = await readAllPages(
      () => sb
        .from('commander_tournament_entries')
        .select('id, tournament_id, player_id, player_name, player_phone, current_chips, rebuy_count, addon_taken, status, metadata')
        .in('tournament_id', flightIdList)
        .neq('status', 'cancelled'),
      { maxRows: 50000 }
    );

    const baggedEntries = (allFlightEntries || []).filter((e) => e && e.status === 'bagged');

    if (baggedEntries.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_BAGGED_PLAYERS', message: 'No Bagged Players Found Across Linked Flights' }
      });
    }

    const strictWalkInIdentity = body.strict_walkin_identity !== undefined
      ? Boolean(body.strict_walkin_identity)
      : body.merge_walkin_names !== true;
    const merged = mergeFlightBags(baggedEntries, {
      bestStackForward: Boolean(best_stack_forward),
      strictWalkInIdentity,
      minCashAmount: resolvedMinCashBonus,
    });

    // Retire smaller duplicate Day-1 bags as surrendered_multi_bag with automatic min-cash settlement staging
    for (const s of merged.surrendered) {
      if (!s?.id) continue;
      const prevMeta = s.metadata && typeof s.metadata === 'object' && !Array.isArray(s.metadata)
        ? s.metadata
        : {};
      const dbRetiredStatus = Number(s.payout_amount) > 0 ? 'cashed' : 'eliminated';
      try {
        const { error: surrUpdateErr } = await sb
          .from('commander_tournament_entries')
          .update({
            status: dbRetiredStatus,
            payout_status: s.payout_status,
            payout_amount: s.payout_amount,
            metadata: {
              ...prevMeta,
              best_stack_forward: true,
              surrendered_multi_bag: true,
              surrendered_to_day2_id: day2Id,
              advancing_entry_id: s.advancing_entry_id || null,
              payout_status: s.payout_status,
              min_cash_bonus: s.payout_amount,
            },
          })
          .eq('id', s.id);
        if (surrUpdateErr) {
          console.warn('[combine-flights] surrendered bag update warning:', surrUpdateErr.message || surrUpdateErr);
        }
      } catch (surrErr) {
        console.warn('[combine-flights] surrendered bag update warning:', surrErr?.message || surrErr);
      }
    }

    // Prevent duplicate Day 2 inserts if combine was already run
    const { rows: existingDay2Entries } = await readAllPages(
      () => sb
        .from('commander_tournament_entries')
        .select('id, player_id, player_name, player_phone, status, metadata')
        .eq('tournament_id', day2Id)
        .neq('status', 'cancelled'),
      { maxRows: 50000 }
    );
    const existingSourceEntryIds = new Set(
      (existingDay2Entries || [])
        .map((e) => e?.metadata?.source_entry_id)
        .filter(Boolean)
        .map(String)
    );
    const existingKeys = new Set(
      (existingDay2Entries || []).map((e) => resolveFlightEntryIdentityKey(e, { strictWalkInIdentity }))
    );

    const toInsert = merged.advancing
      .filter((e) => {
        if (e.id && existingSourceEntryIds.has(String(e.id))) return false;
        return !existingKeys.has(resolveFlightEntryIdentityKey(e, { strictWalkInIdentity }));
      })
      .map((e) => ({
        tournament_id: day2Id,
        player_id: e.player_id || null,
        player_name: e.player_name,
        ...(e.player_phone ? { player_phone: e.player_phone } : {}),
        registration_method: 'transfer',
        status: 'registered',
        current_chips: e.chips,
        metadata: {
          ...(e.metadata && typeof e.metadata === 'object' ? e.metadata : {}),
          flight_bag: true,
          origin: 'bagged',
          from_flight_id: e.tournament_id,
          source_flight_id: e.tournament_id,
          source_flight_label: flightLabelById[e.tournament_id] || null,
          source_entry_id: e.id || null,
          combined_into_day2: true,
          buyin_settlement: {
            source: 'flight_bag',
            due: 0,
            cash_collected: 0,
            dealer_bonus: 0,
            legs: [],
          },
        },
      }));

    if (toInsert.length > 0) {
      const { error: insErr } = await sb.from('commander_tournament_entries').insert(toInsert);
      if (insErr) {
        if (isLiveEntryIdentityConflict(insErr)) {
          return res.status(409).json({ success: false, error: { code: 'DUPLICATE_PLAYER', message: 'A Player Would Hold Two Day 2 Entries. Use Best Stack Forward, Or Review The Player Roster, Then Combine Again.' } });
        }
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Seed Day 2 Entries' } });
      }
    }

    // Roll up cumulative total entries AND cumulative prize pool across all Day 1 flights
    // (never collapsing Day 2 prize pool to NULL or survivors-only count).
    const entriesByFlightId = new Map();
    for (const row of allFlightEntries || []) {
      const fid = String(row.tournament_id);
      if (!entriesByFlightId.has(fid)) entriesByFlightId.set(fid, []);
      entriesByFlightId.get(fid).push(row);
    }

    let combinedEntriesCount = 0;
    let combinedPrizePool = 0;
    const flightSummaries = flights.map((f) => {
      const fRows = entriesByFlightId.get(String(f.id)) || [];
      const fCounts = prizePoolCounts(fRows);
      const flightEntries = Math.max(Number(f.current_entries) || 0, fCounts.entries);
      combinedEntriesCount += flightEntries;

      const explicitPool = Number(f.actual_prizepool);
      let flightPool = Number.isFinite(explicitPool) && explicitPool > 0 ? explicitPool : 0;
      if (!(flightPool > 0)) {
        const effectiveFlight = {
          ...day2,
          ...f,
          buyin_amount: f.buyin_amount ?? day2.buyin_amount ?? 0,
          rebuy_amount: f.rebuy_amount ?? day2.rebuy_amount ?? 0,
          addon_amount: f.addon_amount ?? day2.addon_amount ?? 0,
          bounty_amount: f.bounty_amount ?? day2.bounty_amount ?? 0,
          tournament_type: f.tournament_type || day2.tournament_type || null,
        };
        if (fCounts.entries >= flightEntries) {
          flightPool = collectedPrizePool(effectiveFlight, fCounts);
        } else {
          const perEntryNet = Math.max(
            0,
            (Number(effectiveFlight.buyin_amount) || 0) - bountyPortionPerEntry(effectiveFlight)
          );
          const effectiveFlightCounts = {
            ...fCounts,
            entries: flightEntries,
          };
          flightPool = collectedPrizePool(effectiveFlight, effectiveFlightCounts) || (flightEntries * perEntryNet);
        }
      }
      combinedPrizePool += Math.max(0, Number(flightPool) || 0);
      return {
        id: f.id,
        flight_label: f.flight_label,
        entries: flightEntries,
        prizepool: Math.round((Math.max(0, Number(flightPool) || 0) + Number.EPSILON) * 100) / 100,
      };
    });

    // Include any direct Day-2 entries that were not seeded from Day-1 flights
    const directDay2Entries = (existingDay2Entries || []).filter(
      (e) => !e?.metadata?.combined_into_day2 && e.status !== 'alternate'
    );
    const directDay2Count = directDay2Entries.length;
    const directDay2Pool = directDay2Count > 0
      ? collectedPrizePool(day2, prizePoolCounts(directDay2Entries))
      : 0;

    const totalCumulativeEntries = Math.max(
      combinedEntriesCount + directDay2Count,
      merged.advancing.length
    );
    const resolvedActualPrizePool = Math.round(
      (Math.max(
        combinedPrizePool + directDay2Pool,
        computeCombinedFlightPrizePool(flights, allFlightEntries, day2),
        Number(day2.actual_prizepool) || 0
      ) + Number.EPSILON) * 100
    ) / 100;
    const pinnedDay2PrizePool = resolvedActualPrizePool;

    const avgStack = merged.advancing.length > 0 ? Math.round(merged.totalChips / merged.advancing.length) : 0;
    const minCashAwardsCount = resolvedMinCashBonus > 0 ? merged.surrendered.length : 0;
    const updatedSettings = {
      ...(day2.settings && typeof day2.settings === 'object' ? day2.settings : {}),
      combined_flights: flightSummaries,
      combined_entries_count: totalCumulativeEntries,
      combined_prizepool: pinnedDay2PrizePool,
      surrendered_duplicate_bags: merged.surrendered.map((s) => ({
        player_name: s.player_name,
        player_id: s.player_id || null,
        member_id: s.metadata?.member_id || null,
        chips: s.chips,
        flight_label: flightLabelById[s.tournament_id] || null,
        min_cash_bonus: resolvedMinCashBonus,
      })),
      combined_at: new Date().toISOString(),
    };

    const { error: updErr } = await sb
      .from('commander_tournaments')
      .update({
        current_entries: totalCumulativeEntries,
        players_remaining: merged.advancing.length + directDay2Count,
        total_chips_in_play: merged.totalChips,
        average_stack: avgStack,
        actual_prizepool: pinnedDay2PrizePool,
        settings: updatedSettings,
      })
      .eq('id', day2Id);

    if (updErr) {
      return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Update Day 2 Summary' } });
    }

    let reseededSeats = 0;
    if (reseed_day2_seats === true) {
      const { data: assignedTables, error: assignedTablesErr } = await sb
        .from('commander_tables')
        .select('table_number, max_seats, status')
        .eq('venue_id', day2.venue_id)
        .eq('tournament_id', day2Id);
      if (assignedTablesErr) {
        console.warn('[combine-flights] Could not load Day 2 tables for reseed:', assignedTablesErr.message);
      }
      const liveTables = (assignedTables || [])
        .filter((t) => t && Number(t.table_number) > 0 && t.status !== 'maintenance')
        .sort((a, b) => Number(a.table_number) - Number(b.table_number));
      if (liveTables.length > 0) {
        const { rows: day2LiveRows } = await readAllPages(
          () => sb
            .from('commander_tournament_entries')
            .select('id, status, table_number, seat_number, metadata')
            .eq('tournament_id', day2Id)
            .in('status', LIVE_ENTRY_STATUSES),
          { maxRows: 50000 }
        );
        const occupied = new Set(
          (day2LiveRows || [])
            .filter((r) => r?.table_number != null && r?.seat_number != null && ['seated', 'active'].includes(r.status))
            .map((r) => `${r.table_number}:${r.seat_number}`)
        );
        const openChairs = [];
        const maxSeatsCap = Math.max(...liveTables.map((t) => Math.max(2, Number(t.max_seats) || 9)), 9);
        for (let seatNum = 1; seatNum <= maxSeatsCap; seatNum += 1) {
          for (const tbl of liveTables) {
            const cap = Math.max(2, Number(tbl.max_seats) || 9);
            if (seatNum <= cap && !occupied.has(`${tbl.table_number}:${seatNum}`)) {
              openChairs.push({ table_number: Number(tbl.table_number), seat_number: seatNum });
            }
          }
        }
        const unseatedRows = (day2LiveRows || []).filter(
          (r) => r && (r.table_number == null || r.seat_number == null || r.status === 'registered' || r.status === 'bagged')
        );
        const limit = Math.min(unseatedRows.length, openChairs.length);
        const reseededMoves = [];
        for (let idx = 0; idx < limit; idx += 1) {
          const row = unseatedRows[idx];
          const chair = openChairs[idx];
          const prevTable = row.table_number ?? row.metadata?.bagged_table ?? null;
          const prevSeat = row.seat_number ?? row.metadata?.bagged_seat ?? null;
          const { error: seatErr } = await sb
            .from('commander_tournament_entries')
            .update(seatMovePatch(row, { table: chair.table_number, seat: chair.seat_number }, { actor: staff.id, newChair: true }))
            .eq('id', row.id)
            .eq('tournament_id', day2Id);
          if (!seatErr) {
            reseededSeats += 1;
            if (prevTable != null) {
              reseededMoves.push({
                fromTableNumber: prevTable,
                fromSeatNumber: prevSeat,
                toTableNumber: chair.table_number,
                toSeatNumber: chair.seat_number,
              });
            }
          }
        }
        if (reseededMoves.length > 0) {
          await rerouteOpenServiceRequestsOnSeatMove(sb, {
            venueId: day2.venue_id,
            moves: reseededMoves,
            reason: 'flights_combined_into_day2',
          });
        }
        if (reseededSeats > 0) {
          broadcastTableSync({
            venueId: day2.venue_id,
            tournamentId: day2Id,
            tableNumber: null,
            reason: 'flights_combined_into_day2',
          });
        }
      }
    }

    await logAction({ action: 'combine_flights_into_day2', category: 'tournament' }, {
      venueId: day2.venue_id,
      staffId: staff.id,
      targetId: day2Id,
      targetType: 'commander_tournaments',
      targetName: day2.name,
      metadata: {
        flights_combined: flights.length,
        bags_processed: baggedEntries.length,
        cumulative_entries: totalCumulativeEntries,
        cumulative_prizepool: resolvedActualPrizePool,
        advancing_players: merged.advancing.length,
        surrendered_bags: merged.surrendered.length,
        min_cash_awards: minCashAwardsCount,
        reseeded_seats: reseededSeats,
        total_chips: merged.totalChips,
        actual_prizepool: pinnedDay2PrizePool,
      },
      req,
    });

    await recordStaffAction({
      staff,
      req,
      category: 'tournament',
      action: 'combine_flights_into_day2',
      targetType: 'commander_tournaments',
      targetId: day2Id,
      targetName: day2.name,
      message: 'Combined Day 1 Flights Into Day 2',
      detail: `${merged.advancing.length} Advanced, ${merged.surrendered.length} Duplicate Bag(s) Retired`,
    });

    fireServerVenuePulse(day2.venue_id, ['tournaments', 'cashier', 'tables', 'tv']);

    return res.status(200).json({
      success: true,
      data: {
        day2_id: day2Id,
        flights_combined: flights.length,
        bags_processed: baggedEntries.length,
        players_advanced: merged.advancing.length,
        advancing_count: merged.advancing.length,
        inserted_count: toInsert.length,
        duplicate_bags_forfeited: merged.surrendered.length,
        surrendered_bags: merged.surrendered.length,
        surrendered_entries: merged.surrendered.map((s) => ({
          id: s.id || null,
          player_id: s.player_id || null,
          player_name: s.player_name,
          chips: s.chips,
          status: s.status,
          payout_status: s.payout_status,
          payout_amount: s.payout_amount,
          advancing_entry_id: s.advancing_entry_id || null,
        })),
        min_cash_awards: minCashAwardsCount,
        min_cash_total: Math.round((minCashAwardsCount * resolvedMinCashBonus + Number.EPSILON) * 100) / 100,
        rolled_up_entries: totalCumulativeEntries,
        cumulative_entries: totalCumulativeEntries,
        rolled_up_prize_pool: pinnedDay2PrizePool,
        actual_prizepool: pinnedDay2PrizePool,
        total_chips_in_play: merged.totalChips,
        average_stack: avgStack,
        reseed_day2_seats: Boolean(reseed_day2_seats),
        reseeded_seats: reseededSeats,
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_err) { console.warn('[combine-flights]', _err?.message || _err); }
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
