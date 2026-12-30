/**
 * Floor Command Palette Quick-Lookup API
 * GET /api/commander/freerolls/quick-lookup?q=<name_or_member>
 *
 * Returns a 2-second floor answer across active/qualifying freerolls at the
 * staff member's venue, including live open cash session hours.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/quick-lookup');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

export function sanitizeSearchTerm(raw) {
  return String(raw || '')
    .replace(/[%_,()."\\';:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .substring(0, 80);
}

function computeOpenSessionHours(checkInAt, nowMs) {
  if (!checkInAt) return 0;
  const startMs = new Date(checkInAt).getTime();
  if (!Number.isFinite(startMs) || startMs > nowMs) return 0;
  const hrs = (nowMs - startMs) / 3600000;
  return Math.round(Math.max(0, hrs) * 100) / 100;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET allowed');
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;

    const rawQuery = sanitizeSearchTerm(req.query?.q);
    if (rawQuery.length < 2) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Search Query q Must Be At Least 2 Characters');
    }

    const supabase = getSupabase();
    const venueId = parseInt(guard.venue_id, 10);

    const [freerollsRes, membersRes] = await Promise.all([
      supabase
        .from('commander_freerolls')
        .select('id, venue_id, name, qualification_type, qualification_threshold, status, scheduled_date')
        .eq('venue_id', venueId)
        .in('status', ['upcoming', 'qualifying', 'closed', 'running'])
        .order('scheduled_date', { ascending: true, nullsFirst: false })
        .limit(20),
      supabase
        .from('commander_members')
        .select('id, user_id, first_name, last_name, member_number').neq('commander_unlisted', true)
        .eq('venue_id', venueId)
        .or(`member_number.ilike.%${rawQuery}%,first_name.ilike.%${rawQuery}%,last_name.ilike.%${rawQuery}%`)
        .limit(25),
    ]);

    if (freerollsRes.error) throw freerollsRes.error;
    if (membersRes.error) {
      console.warn('[freerolls/quick-lookup] member lookup error:', membersRes.error.message);
    }

    const freerolls = freerollsRes.data || [];
    if (freerolls.length === 0) {
      return res.status(200).json({
        success: true,
        data: { query: rawQuery, results: [] },
      });
    }

    const freerollById = new Map(freerolls.map((f) => [f.id, f]));
    const freerollIds = freerolls.map((f) => f.id);
    const memberPlayerIds = Array.from(
      new Set((membersRes.data || []).map((m) => m.user_id).filter(Boolean))
    );

    const qualQueries = [
      supabase
        .from('commander_freeroll_qualifications')
        .select('id, freeroll_id, player_id, player_name, hours_logged, points_earned, is_qualified, is_alternate, rsvp_status, seat_draw_table, seat_draw_seat, streak_weeks').neq('commander_unlisted', true)
        .in('freeroll_id', freerollIds)
        .ilike('player_name', `%${rawQuery}%`)
        .limit(100),
    ];

    if (memberPlayerIds.length > 0) {
      qualQueries.push(
        supabase
          .from('commander_freeroll_qualifications')
          .select('id, freeroll_id, player_id, player_name, hours_logged, points_earned, is_qualified, is_alternate, rsvp_status, seat_draw_table, seat_draw_seat, streak_weeks').neq('commander_unlisted', true)
          .in('freeroll_id', freerollIds)
          .in('player_id', memberPlayerIds)
          .limit(100)
      );
    }

    const qualResponses = await Promise.all(qualQueries);
    const qualMap = new Map();
    for (const qRes of qualResponses) {
      if (qRes.error) throw qRes.error;
      for (const row of qRes.data || []) {
        qualMap.set(row.id, row);
      }
    }

    const quals = Array.from(qualMap.values());
    if (quals.length === 0) {
      return res.status(200).json({
        success: true,
        data: { query: rawQuery, results: [] },
      });
    }

    const matchedPlayerIds = Array.from(new Set(quals.map((q) => q.player_id).filter(Boolean)));
    const openHoursByPlayerId = new Map();
    const openHoursByName = new Map();
    const nowMs = Date.now();

    const { data: openSessions, error: sessErr } = await supabase
      .from('commander_player_sessions')
      .select('id, player_id, player_name, check_in_at, check_out_at')
      .eq('venue_id', venueId)
      .is('check_out_at', null)
      .limit(200);

    if (sessErr) {
      console.warn('[freerolls/quick-lookup] open sessions lookup error:', sessErr.message);
    } else {
      for (const s of openSessions || []) {
        const openHrs = computeOpenSessionHours(s.check_in_at, nowMs);
        if (openHrs <= 0) continue;
        if (s.player_id && matchedPlayerIds.includes(s.player_id)) {
          const prev = openHoursByPlayerId.get(s.player_id) || 0;
          openHoursByPlayerId.set(s.player_id, Math.round((prev + openHrs) * 100) / 100);
        }
        if (s.player_name) {
          const nameKey = String(s.player_name).trim().toLowerCase();
          const prev = openHoursByName.get(nameKey) || 0;
          openHoursByName.set(nameKey, Math.round((prev + openHrs) * 100) / 100);
        }
      }
    }

    const results = quals.map((q) => {
      const fr = freerollById.get(q.freeroll_id) || {};
      const hoursLogged = Math.round(Math.max(0, Number(q.hours_logged) || 0) * 100) / 100;
      const nameKey = String(q.player_name || '').trim().toLowerCase();
      const liveOpenHours =
        (q.player_id ? openHoursByPlayerId.get(q.player_id) : undefined) ??
        openHoursByName.get(nameKey) ??
        0;
      const threshold = Math.max(0, Number(fr.qualification_threshold) || 0);
      const hoursRemaining = Math.max(
        0,
        Math.round((threshold - (hoursLogged + liveOpenHours)) * 100) / 100
      );

      return {
        freeroll_id: q.freeroll_id,
        freeroll_name: fr.name || 'Promotional Free Roll',
        qualification_type: fr.qualification_type || 'cash_hours',
        player_id: q.player_id || null,
        player_name: q.player_name || 'Player',
        hours_logged: hoursLogged,
        points_earned: Math.round(Math.max(0, Number(q.points_earned) || 0) * 100) / 100,
        live_open_hours: liveOpenHours,
        threshold,
        hours_remaining: hoursRemaining,
        is_qualified: Boolean(q.is_qualified),
        is_alternate: Boolean(q.is_alternate),
        rsvp_status: q.rsvp_status || 'pending',
        seat_draw_table: q.seat_draw_table ?? null,
        seat_draw_seat: q.seat_draw_seat ?? null,
        streak_weeks: Math.max(0, Number(q.streak_weeks) || 0),
      };
    });

    results.sort(
      (a, b) =>
        Number(b.is_qualified) - Number(a.is_qualified) ||
        a.hours_remaining - b.hours_remaining ||
        a.player_name.localeCompare(b.player_name)
    );

    return res.status(200).json({
      success: true,
      data: {
        query: rawQuery,
        results,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/quick-lookup] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
