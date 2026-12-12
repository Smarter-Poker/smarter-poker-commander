/**
 * Dealer 30-Minute Push Schedule, String Rotation & Shift Down-Log API
 * GET  /api/commander/dealers/rotation - Generate live 30m push schedule + string rotation + shift down summary
 * POST /api/commander/dealers/rotation - Record a dealer push down in `commander_dealer_rotations`
 *
 * Auth: STAFF (GET via `guardStaff`, POST via `guardWriteStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import {
  DEFAULT_PUSH_INTERVAL_MINUTES,
  calculateStringRotation,
  generatePushSchedule,
  summarizeShiftDowns,
} from '../../../src/lib/commander/dealerRotation';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/rotation');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = req.method === 'GET'
      ? await guardStaff(req, res)
      : await guardWriteStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? staff.venue_id)
      : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId)
      .catch(() => ({ timeZone: 'America/Chicago', rolloverHour: 0 }));
    const now = new Date();
    const todayKey = businessDateKey(now, timeZone, rolloverHour);
    const todayStart = businessDayStartISO(now, timeZone, rolloverHour);

    if (req.method === 'GET') {
      const shiftMinutes = Math.max(30, Math.min(720, Number(req.query?.shift_minutes) || 240));
      const pushInterval = Math.max(15, Math.min(60, Number(req.query?.push_interval_minutes) || DEFAULT_PUSH_INTERVAL_MINUTES));

      const [dealersRes, tablesRes, rotationsRes] = await Promise.all([
        supabase
          .from('commander_dealers')
          .select('id, name, certified_games, current_status, is_active')
          .eq('venue_id', venueId)
          .eq('is_active', true)
          .limit(200),
        supabase
          .from('commander_tables')
          .select('id, table_number, game_type, stakes, status')
          .eq('venue_id', venueId)
          .eq('status', 'in_use')
          .order('table_number', { ascending: true })
          .limit(200),
        supabase
          .from('commander_dealer_rotations')
          .select('id, dealer_id, dealer_name, table_number, started_at, ended_at, duration_minutes, hands_dealt, tips_reported, break_after, rotation_date')
          .eq('venue_id', venueId)
          .gte('started_at', todayStart)
          .order('started_at', { ascending: false })
          .limit(500),
      ]);

      if (dealersRes.error || tablesRes.error || rotationsRes.error) {
        console.error(
          '[dealers/rotation] Query failed:',
          dealersRes.error?.message,
          tablesRes.error?.message,
          rotationsRes.error?.message
        );
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Dealer Rotation Data' },
        });
      }

      const dealers = dealersRes.data || [];
      const activeTables = tablesRes.data || [];
      const rotations = rotationsRes.data || [];

      const currentString = calculateStringRotation({
        dealers,
        tables: activeTables,
        stepOffset: 0,
      });
      const schedule = generatePushSchedule({
        dealers,
        tables: activeTables,
        startIso: new Date().toISOString(),
        shiftMinutes,
        pushIntervalMinutes: pushInterval,
      });
      const downSummary = summarizeShiftDowns(rotations);

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          rotation_date: todayKey,
          time_zone: timeZone,
          current_string: currentString,
          schedule,
          down_summary: downSummary,
        },
      });
    }

    // POST — record a dealer push / rotation down
    // 2026-12-10 route audit (CMD-F): this records a rotation row for any
    // dealer, or for a typed name, from any staff session. The toke pool
    // counts rotation rows as downs. No screen sends this POST (the schedule
    // panel only reads); it now answers the roles /dealers/schedule does.
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Recording A Dealer Rotation')) { timer.flush(); return; }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const dealerId = typeof body.dealer_id === 'string' ? body.dealer_id.trim() : null;
    const dealerName = typeof body.dealer_name === 'string' ? body.dealer_name.trim().slice(0, 80) : '';
    const tableNumber = parseInt(body.table_number, 10);
    const durationMinutes = Math.max(1, Math.min(180, Number(body.duration_minutes) || DEFAULT_PUSH_INTERVAL_MINUTES));

    if ((!dealerId && !dealerName) || !Number.isInteger(tableNumber) || tableNumber <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Dealer And Valid Table Number Are Required' },
      });
    }

    let resolvedDealerName = dealerName;
    if (dealerId) {
      // Always verify dealer ownership against the staff member's venue (fail closed),
      // even when dealer_name is also supplied in the request body.
      const { data: dRow, error: dErr } = await supabase
        .from('commander_dealers')
        .select('id, name, venue_id')
        .eq('id', dealerId)
        .maybeSingle();
      if (dErr) {
        console.error('[dealers/rotation] Dealer lookup error:', dErr.message || dErr);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Dealer Record' },
        });
      }
      if (!dRow) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Dealer Not Found' },
        });
      }
      if (denyCrossVenue(res, staff, dRow, 'Dealer')) return;
      if (!resolvedDealerName) {
        resolvedDealerName = dRow.name || 'Dealer';
      }
    }

    const nowIso = new Date().toISOString();
    const { data: created, error: insertErr } = await supabase
      .from('commander_dealer_rotations')
      .insert({
        venue_id: venueId,
        dealer_id: dealerId || null,
        dealer_name: resolvedDealerName || 'Dealer',
        table_number: tableNumber,
        started_at: nowIso,
        duration_minutes: durationMinutes,
        break_after: Boolean(body.break_after),
        rotation_date: todayKey,
      })
      .select('id, venue_id, dealer_id, dealer_name, table_number, started_at, duration_minutes, break_after, rotation_date')
      .maybeSingle();

    if (insertErr || !created) {
      console.error('[dealers/rotation] Insert error:', insertErr?.message || insertErr);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Record Dealer Rotation' },
      });
    }

    timer.flush();
    return res.status(201).json({
      success: true,
      data: { rotation: created },
      message: 'Dealer Push Rotation Recorded',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[dealers/rotation] Error reporting failed:', _loggingErr?.message || _loggingErr); }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
