/**
 * Multi-Flight Series Generator API
 * POST /api/commander/tournaments/multi-flight
 *
 * Atomically spawns linked Day 1 flights (e.g. Day 1A, Day 1B, Day 1C, Day 1D)
 * plus a linked Day 2 parent shell sharing `parent_tournament_id` and `schedule_group_id`.
 */
import { randomUUID } from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyNonDirector } from '../../../src/lib/commander/tournamentRoles';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { structureRejection, normalizeStructure } from '../../../src/lib/commander/structureValidation';
import { computePayoutPreset } from '../../../src/lib/commander/tournamentAnalytics';
import { tournamentShotClockSettingsPatch, validateTournamentShotClockSettings } from '../../../src/lib/commander/tournamentShotClock';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/multi-flight');
    _supabase = createClient(url, key);
  }
  return _supabase;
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

    const body = req.body || {};
    const {
      venue_id,
      name,
      description,
      tournament_type = 'reentry',
      variant,
      game_variant,
      buyin_amount,
      buyin_fee = 0,
      starting_chips,
      scheduled_start,
      resume_time,
      late_registration_levels = 8,
      max_entries,
      guaranteed_pool,
      blind_structure,
      payout_structure,
      allows_rebuys = false,
      rebuy_amount,
      rebuy_chips,
      max_rebuys,
      rebuy_end_level,
      allows_addon = false,
      addon_amount,
      addon_chips,
      bounty_amount,
      broadcast_to_smarter = true,
      series_id,
      total_days = 2,
      flights = ['Day 1A', 'Day 1B', 'Day 1C'],
      flight_starts = {},
      include_day2 = true,
      settings = {},
    } = body;

    if (!venue_id || !name || !String(name).trim() || buyin_amount === undefined || !starting_chips || !scheduled_start) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Required Fields: Venue, Name, Buy-In Amount, Starting Chips, And Scheduled Start' }
      });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Tournament')) return;

    const shotClockError = validateTournamentShotClockSettings(settings);
    if (shotClockError) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: shotClockError } });
    }

    const blindRejection = structureRejection(blind_structure);
    if (blindRejection) {
      return res.status(400).json({ success: false, error: blindRejection });
    }

    const cleanFlights = (Array.isArray(flights) ? flights : ['Day 1A', 'Day 1B'])
      .map((f) => String(f || '').trim())
      .filter(Boolean)
      .slice(0, 8);

    if (cleanFlights.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Select At Least One Day 1 Flight' }
      });
    }

    const baseStartMs = Date.parse(scheduled_start);
    if (!Number.isFinite(baseStartMs)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Scheduled Start Timestamp' }
      });
    }

    const normalizedBlinds = normalizeStructure(blind_structure);
    const mergedSettings = {
      ...tournamentShotClockSettingsPatch({}, (settings && typeof settings === 'object' && !Array.isArray(settings)) ? settings : {}),
      game_variant: game_variant || variant || settings?.game_variant || 'nlh',
      multi_flight_series: true,
    };

    let resolvedPayouts = Array.isArray(payout_structure) ? payout_structure : [];
    if (resolvedPayouts.length === 0 && mergedSettings.payout_preset) {
      const seedEntries = Math.max(20, Number(max_entries) || 100);
      resolvedPayouts = computePayoutPreset(mergedSettings.payout_preset, seedEntries, 0).payouts.map((p) => ({
        place: p.place,
        position: p.place,
        percentage: p.percentage,
        pct: p.percentage,
      }));
    }

    const groupId = randomUUID();
    const baseName = String(name).trim();
    const sb = getSupabase();

    const commonRow = {
      venue_id,
      description: description || null,
      tournament_type,
      variant: mergedSettings.game_variant,
      buyin_amount: Number(buyin_amount) || 0,
      buyin_fee: Number(buyin_fee) || 0,
      starting_chips: Number(starting_chips),
      late_registration_levels: Number(late_registration_levels) || 8,
      min_entries: 2,
      max_entries: max_entries ? Number(max_entries) : null,
      guaranteed_pool: guaranteed_pool ? Number(guaranteed_pool) : null,
      blind_structure: normalizedBlinds,
      break_schedule: [],
      payout_structure: resolvedPayouts,
      paying_places: resolvedPayouts.length > 0 ? resolvedPayouts.length : null,
      allows_rebuys: Boolean(allows_rebuys),
      rebuy_amount: allows_rebuys ? rebuy_amount : null,
      rebuy_chips: allows_rebuys ? rebuy_chips : null,
      max_rebuys: allows_rebuys ? max_rebuys : null,
      rebuy_end_level: allows_rebuys ? rebuy_end_level : null,
      allows_addon: Boolean(allows_addon),
      addon_amount: allows_addon ? addon_amount : null,
      addon_chips: allows_addon ? addon_chips : null,
      bounty_amount: bounty_amount || null,
      broadcast_to_smarter: broadcast_to_smarter !== false,
      series_id: series_id || null,
      schedule_group_id: groupId,
      is_multi_day: true,
      total_days: Math.max(2, Number(total_days) || 2),
      created_by: staff.role === 'owner' ? null : staff.id,
    };

    // 1. Create Day 2 parent shell first so all Day 1 flights link to parent_tournament_id
    let day2Tournament = null;
    if (include_day2) {
      const day2StartIso = resume_time && Number.isFinite(Date.parse(resume_time))
        ? new Date(resume_time).toISOString()
        : new Date(baseStartMs + cleanFlights.length * 24 * 60 * 60 * 1000).toISOString();

      const { data: day2Row, error: day2Err } = await sb
        .from('commander_tournaments')
        .insert({
          ...commonRow,
          name: `${baseName} - Day 2`,
          scheduled_start: day2StartIso,
          resume_time: day2StartIso,
          current_day: 2,
          flight_label: 'Day 2',
          parent_tournament_id: null,
          settings: { ...mergedSettings, is_day2_shell: true, expected_flights: cleanFlights },
        })
        .select()
        .maybeSingle();

      if (day2Err) {
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Create Day 2 Shell' } });
      }
      day2Tournament = day2Row;
    }

    // 2. Create each Day 1 flight linked to Day 2
    const flightRows = cleanFlights.map((label, idx) => {
      const customStart = flight_starts && flight_starts[label];
      const startIso = customStart && Number.isFinite(Date.parse(customStart))
        ? new Date(customStart).toISOString()
        : new Date(baseStartMs + idx * 24 * 60 * 60 * 1000).toISOString();
      return {
        ...commonRow,
        name: `${baseName} - ${label}`,
        scheduled_start: startIso,
        resume_time: day2Tournament?.scheduled_start || resume_time || null,
        current_day: 1,
        flight_label: label,
        parent_tournament_id: day2Tournament?.id || null,
        settings: { ...mergedSettings, flight_index: idx + 1 },
      };
    });

    const { data: createdFlights, error: flightsErr } = await sb
      .from('commander_tournaments')
      .insert(flightRows)
      .select();

    if (flightsErr) {
      return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Create Multi-Flight Schedule' } });
    }

    if (broadcast_to_smarter !== false) {
      try {
        const { error: venueFlagErr } = await sb.from('poker_venues').update({ has_tournaments: true }).eq('id', venue_id).neq('has_tournaments', true);
        if (venueFlagErr) {
          console.warn('[tournaments/multi-flight] has_tournaments sync warning:', venueFlagErr.message || venueFlagErr);
        }
      } catch (venueFlagErr) {
        console.warn('[tournaments/multi-flight] has_tournaments sync warning:', venueFlagErr?.message || venueFlagErr);
      }
    }

    await logAction({ action: 'create_multi_flight_series', category: 'tournament' }, {
      venueId: venue_id,
      staffId: staff.id,
      targetId: day2Tournament?.id || createdFlights?.[0]?.id,
      targetType: 'commander_tournaments',
      targetName: baseName,
      metadata: { flights: cleanFlights, schedule_group_id: groupId },
      req,
    });

    return res.status(201).json({
      success: true,
      data: {
        schedule_group_id: groupId,
        day2: day2Tournament,
        flights: createdFlights || [],
        tournament: createdFlights?.[0] || day2Tournament,
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_err) { console.warn('[multi-flight]', _err?.message || _err); }
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
