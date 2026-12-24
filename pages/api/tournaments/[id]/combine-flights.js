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

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/combine-flights');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pure Best-Stack-Forward merge engine exported for direct unit testing.
 * Keeps the largest chip bag per unique player (keyed by player_id or normalized player_name)
 * and records surrendered duplicate bags.
 */
export function mergeFlightBags(baggedEntries = [], { bestStackForward = true } = {}) {
  const list = Array.isArray(baggedEntries) ? baggedEntries : [];
  if (!bestStackForward) {
    return {
      advancing: list.map((e) => ({ ...e, chips: Number(e.current_chips) || 0 })),
      surrendered: [],
      totalChips: list.reduce((s, e) => s + (Number(e.current_chips) || 0), 0),
    };
  }

  const byPlayer = new Map();
  const surrendered = [];

  for (const entry of list) {
    const key = entry.player_id
      ? `pid:${entry.player_id}`
      : `name:${String(entry.player_name || entry.id).trim().toLowerCase()}`;
    const chips = Number(entry.current_chips) || 0;
    const existing = byPlayer.get(key);
    if (!existing) {
      byPlayer.set(key, { ...entry, chips });
    } else if (chips > existing.chips) {
      surrendered.push({ ...existing, reason: 'best_stack_forward_surrendered' });
      byPlayer.set(key, { ...entry, chips });
    } else {
      surrendered.push({ ...entry, chips, reason: 'best_stack_forward_surrendered' });
    }
  }

  const advancing = [...byPlayer.values()].sort((a, b) => b.chips - a.chips);
  const totalChips = advancing.reduce((s, e) => s + e.chips, 0);
  return { advancing, surrendered, totalChips };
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
    const { flight_ids, best_stack_forward = true, duplicate_bag_bonus = 0 } = req.body || {};

    if (!day2Id) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Day 2 Tournament ID Required' } });
    }

    const sb = getSupabase();
    const { data: day2, error: d2Err } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status, buyin_amount, bounty_amount, settings')
      .eq('id', day2Id)
      .maybeSingle();

    if (d2Err || !day2) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Day 2 Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, day2, 'Tournament')) return;

    // Locate linked Day 1 flights in this same venue
    let flightQuery = sb
      .from('commander_tournaments')
      .select('id, name, flight_label, current_entries, actual_prizepool, buyin_amount')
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

    const { rows: baggedEntries } = await readAllPages(
      () => sb
        .from('commander_tournament_entries')
        .select('id, tournament_id, player_id, player_name, current_chips, status, metadata')
        .in('tournament_id', flightIdList)
        .eq('status', 'bagged'),
      { maxRows: 50000 }
    );

    if (!baggedEntries || baggedEntries.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_BAGGED_PLAYERS', message: 'No Bagged Players Found Across Linked Flights' }
      });
    }

    const merged = mergeFlightBags(baggedEntries, { bestStackForward: Boolean(best_stack_forward) });

    // Prevent duplicate Day 2 inserts if combine was already run
    const { rows: existingDay2Entries } = await readAllPages(
      () => sb
        .from('commander_tournament_entries')
        .select('id, player_id, player_name')
        .eq('tournament_id', day2Id),
      { maxRows: 50000 }
    );
    const existingKeys = new Set(
      (existingDay2Entries || []).map((e) => (
        e.player_id ? `pid:${e.player_id}` : `name:${String(e.player_name || '').trim().toLowerCase()}`
      ))
    );

    const toInsert = merged.advancing
      .filter((e) => {
        const key = e.player_id ? `pid:${e.player_id}` : `name:${String(e.player_name || '').trim().toLowerCase()}`;
        return !existingKeys.has(key);
      })
      .map((e) => ({
        tournament_id: day2Id,
        player_id: e.player_id || null,
        player_name: e.player_name,
        status: 'registered',
        current_chips: e.chips,
        metadata: {
          ...(e.metadata && typeof e.metadata === 'object' ? e.metadata : {}),
          source_flight_id: e.tournament_id,
          source_flight_label: flightLabelById[e.tournament_id] || null,
          combined_into_day2: true,
        },
      }));

    if (toInsert.length > 0) {
      const { error: insErr } = await sb.from('commander_tournament_entries').insert(toInsert);
      if (insErr) {
        // The insert is one statement: nothing was seeded.
        if (isLiveEntryIdentityConflict(insErr)) {
          return res.status(409).json({ success: false, error: { code: 'DUPLICATE_PLAYER', message: 'A Player Would Hold Two Day 2 Entries. Use Best Stack Forward, Or Review The Player Roster, Then Combine Again.' } });
        }
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Seed Day 2 Entries' } });
      }
    }

    const combinedEntriesCount = flights.reduce((s, f) => s + (Number(f.current_entries) || 0), 0);
    const avgStack = merged.advancing.length > 0 ? Math.round(merged.totalChips / merged.advancing.length) : 0;
    const updatedSettings = {
      ...(day2.settings && typeof day2.settings === 'object' ? day2.settings : {}),
      combined_flights: flights.map((f) => ({ id: f.id, flight_label: f.flight_label, entries: f.current_entries || 0 })),
      surrendered_duplicate_bags: merged.surrendered.map((s) => ({
        player_name: s.player_name,
        player_id: s.player_id || null,
        chips: s.chips,
        flight_label: flightLabelById[s.tournament_id] || null,
        min_cash_bonus: Number(duplicate_bag_bonus) || 0,
      })),
      combined_at: new Date().toISOString(),
    };

    const { error: updErr } = await sb
      .from('commander_tournaments')
      .update({
        current_entries: Math.max(combinedEntriesCount, merged.advancing.length),
        players_remaining: merged.advancing.length,
        total_chips_in_play: merged.totalChips,
        average_stack: avgStack,
        settings: updatedSettings,
      })
      .eq('id', day2Id);

    if (updErr) {
      return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Update Day 2 Summary' } });
    }

    await logAction({ action: 'combine_flights_into_day2', category: 'tournament' }, {
      venueId: day2.venue_id,
      staffId: staff.id,
      targetId: day2Id,
      targetType: 'commander_tournaments',
      targetName: day2.name,
      metadata: {
        flights_combined: flights.length,
        advancing_players: merged.advancing.length,
        surrendered_bags: merged.surrendered.length,
        total_chips: merged.totalChips,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      data: {
        day2_id: day2Id,
        flights_combined: flights.length,
        advancing_count: merged.advancing.length,
        inserted_count: toInsert.length,
        surrendered_bags: merged.surrendered.length,
        total_chips_in_play: merged.totalChips,
        average_stack: avgStack,
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_err) { console.warn('[combine-flights]', _err?.message || _err); }
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
