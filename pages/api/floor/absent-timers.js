/**
 * Cash-Game "Third-Man-Walking" & Absent-Seat Pick-Up Timer API
 * Phase 3 Wave 2 - Item #24
 *
 * GET  /api/commander/floor/absent-timers
 *      Returns active and overdue absent-seat timers (`commander_table_absent_timers`).
 * POST /api/commander/floor/absent-timers
 *      `mark_away`     - assigns rank 1..2 (`mealMinutes`, default 30m) vs rank 3+
 *                        Third-Man-Walking (`limitMinutes`, default 12m).
 *      `mark_returned` - resolves timer as `'returned'`.
 *      `pickup_chips`  - resolves overdue timer as `'picked_up'`, linking optional `seal_bag_id`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import {
  SUPERVISOR_ROLES,
  TABLE_HOUSE_RULE_ROLES,
  denyUnlessRole,
} from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DEFAULT_MEAL_ABSENCE_MINUTES,
  DEFAULT_THIRD_MAN_LIMIT_MINUTES,
  annotateAbsentTimers,
  clampAbsenceMinutes,
  evaluateThirdManWalkingDeparture,
} from '../../../src/lib/commander/thirdManWalkingEngine';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/absent-timers');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function loadVenueThirdManSettings(sb, venueId) {
  try {
    const { data, error } = await sb
      .from('commander_venue_settings')
      .select('third_man_walking_meal_minutes, third_man_walking_limit_minutes')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) {
      return {
        mealMinutes: DEFAULT_MEAL_ABSENCE_MINUTES,
        limitMinutes: DEFAULT_THIRD_MAN_LIMIT_MINUTES,
      };
    }
    return {
      mealMinutes: clampAbsenceMinutes(data?.third_man_walking_meal_minutes, DEFAULT_MEAL_ABSENCE_MINUTES),
      limitMinutes: clampAbsenceMinutes(data?.third_man_walking_limit_minutes, DEFAULT_THIRD_MAN_LIMIT_MINUTES),
    };
  } catch {
    return {
      mealMinutes: DEFAULT_MEAL_ABSENCE_MINUTES,
      limitMinutes: DEFAULT_THIRD_MAN_LIMIT_MINUTES,
    };
  }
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

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, TABLE_HOUSE_RULE_ROLES, 'Table Absent-Seat Timers')) return;

    const rawVenueId = req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id;
    const venueId = Number(rawVenueId ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Table Absent-Seat Timers')) return;

    const sb = getSupabase();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (req.method === 'GET') {
      const includeResolved = req.query?.include_resolved === 'true';
      const tableNum = req.query?.table_number ? Number(req.query.table_number) : null;

      let query = sb
        .from('commander_table_absent_timers')
        .select('id, venue_id, table_number, seat_number, member_id, player_id, player_name, absence_rank, is_third_man_walking, allowed_minutes, started_at, due_at, status, resolved_at, seal_bag_id, created_by_staff_id, created_at')
        .eq('venue_id', venueId)
        .order('due_at', { ascending: true })
        .limit(500);

      if (!includeResolved) {
        query = query.eq('status', 'away');
      }
      if (Number.isInteger(tableNum) && tableNum > 0) {
        query = query.eq('table_number', tableNum);
      }

      const [timersRes, ruleSettings] = await Promise.all([
        query,
        loadVenueThirdManSettings(sb, venueId),
      ]);

      if (timersRes.error) throw timersRes.error;
      const annotated = annotateAbsentTimers(timersRes.data || [], { nowMs });

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          meal_minutes: ruleSettings.mealMinutes,
          third_man_limit_minutes: ruleSettings.limitMinutes,
          summary: annotated.summary,
          timers: annotated.timers,
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    if (!['mark_away', 'mark_returned', 'pickup_chips'].includes(action)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_ACTION', message: 'Action Must Be mark_away, mark_returned, Or pickup_chips' },
      });
    }

    if (action === 'mark_away') {
      const tableNumber = Number(body.table_number);
      const seatNumber = Number(body.seat_number);

      const [activeRes, ruleSettings] = await Promise.all([
        sb
          .from('commander_table_absent_timers')
          .select('id, table_number, seat_number, status')
          .eq('venue_id', venueId)
          .eq('table_number', tableNumber)
          .eq('status', 'away')
          .limit(50),
        loadVenueThirdManSettings(sb, venueId),
      ]);

      if (activeRes.error) throw activeRes.error;

      const decision = evaluateThirdManWalkingDeparture({
        currentTableTimers: activeRes.data || [],
        tableNumber,
        seatNumber,
        playerName: body.player_name || `Seat ${seatNumber}`,
        memberId: body.member_id || null,
        playerId: body.player_id || null,
        mealMinutes: ruleSettings.mealMinutes,
        limitMinutes: ruleSettings.limitMinutes,
        nowMs,
      });

      if (!decision.ok) {
        const status = decision.code === 'SEAT_ALREADY_AWAY' ? 409 : 400;
        return res.status(status).json({
          success: false,
          error: { code: decision.code, message: decision.message },
        });
      }

      const { data: created, error: insertErr } = await sb
        .from('commander_table_absent_timers')
        .insert({
          venue_id: venueId,
          ...decision.record,
          created_by_staff_id: staff.id || null,
        })
        .select('id, venue_id, table_number, seat_number, member_id, player_id, player_name, absence_rank, is_third_man_walking, allowed_minutes, started_at, due_at, status, created_at')
        .maybeSingle();

      if (insertErr) throw insertErr;

      return res.status(201).json({
        success: true,
        data: {
          timer: annotateAbsentTimers([created], { nowMs }).timers[0],
        },
      });
    }

    if (action === 'mark_returned') {
      const timerId = String(body.timer_id || '').trim();
      if (!timerId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'timer_id Is Required' },
        });
      }

      const { data: updated, error: updErr } = await sb
        .from('commander_table_absent_timers')
        .update({
          status: 'returned',
          resolved_at: nowIso,
        })
        .eq('id', timerId)
        .eq('venue_id', venueId)
        .eq('status', 'away')
        .select('id, venue_id, table_number, seat_number, player_name, status, resolved_at')
        .maybeSingle();

      if (updErr) throw updErr;
      if (!updated) {
        return res.status(404).json({
          success: false,
          error: { code: 'TIMER_NOT_ACTIVE', message: 'Active Away Timer Not Found' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { timer: updated },
      });
    }

    if (action === 'pickup_chips') {
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Floor Chip Pick-Up For Absent Seat')) return;

      const timerId = String(body.timer_id || '').trim();
      if (!timerId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'timer_id Is Required' },
        });
      }

      const sealBagId = body.seal_bag_id ? String(body.seal_bag_id).trim() : null;
      const { data: updated, error: updErr } = await sb
        .from('commander_table_absent_timers')
        .update({
          status: 'picked_up',
          resolved_at: nowIso,
          ...(sealBagId ? { seal_bag_id: sealBagId } : {}),
        })
        .eq('id', timerId)
        .eq('venue_id', venueId)
        .eq('status', 'away')
        .select('id, venue_id, table_number, seat_number, player_name, status, resolved_at, seal_bag_id')
        .maybeSingle();

      if (updErr) throw updErr;
      if (!updated) {
        return res.status(404).json({
          success: false,
          error: { code: 'TIMER_NOT_ACTIVE', message: 'Active Away Timer Not Found' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { timer: updated, message: 'Overdue Absent-Seat Chips Picked Up By Floor' },
      });
    }
    return undefined;
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/floor/absent-timers] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
