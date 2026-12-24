/**
 * Table Tablet Per-Seat Live Freeroll Qualification Meter API
 * GET /api/commander/freerolls/seat-progress?venue_id=&table_number=
 *
 * Authenticates via `guardStaff` OR a paired Commander table-tablet credential
 * (`x-device-credential` with `kind === 'tablet'` bound to `venue_id` and `table_number`).
 * Combines currently seated players (`commander_table_seats` / `commander_table_sessions`
 * / open `commander_player_sessions` where `check_out_at IS NULL`) with their live
 * elapsed open-session hours and current `commander_freeroll_qualifications` progress
 * toward the venue's next active freeroll.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import {
  DEVICE_CREDENTIAL_HEADER,
  resolveFloorCaller,
} from '../../../src/lib/commander/deviceCredential';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { normalizeFreerollSettings } from '../../../src/lib/commander/freerollTemplates';
import { computeProgressivePool } from '../../../src/lib/commander/freerollOperations';
import { computeOffPeakOverlapMinutes } from '../../../src/lib/commander/freerollOffPeak';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/seat-progress');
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

function readHeaderCaseInsensitive(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  if (typeof headers[name] === 'string') return headers[name].trim();
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return typeof v[0] === 'string' ? v[0].trim() : '';
      return typeof v === 'string' ? v.trim() : '';
    }
  }
  return '';
}

function extractFirstName(rawName) {
  const cleaned = String(rawName || '').trim();
  if (!cleaned) return 'Player';
  return cleaned.split(/\s+/)[0] || 'Player';
}

function round2(val) {
  const n = Number(val) || 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

async function safeRows(buildQuery) {
  try {
    const q = buildQuery();
    if (!q || typeof q.then !== 'function') return [];
    const res = await q.then((r) => r, () => ({ data: [], error: null }));
    if (res?.error || !Array.isArray(res?.data)) return [];
    return res.data;
  } catch {
    return [];
  }
}

export function selectNextActiveFreeroll(freerolls = [], nowMs = Date.now()) {
  const list = (Array.isArray(freerolls) ? freerolls : []).filter((fr) => {
    if (!fr || !fr.id) return false;
    const st = String(fr.status || '').toLowerCase();
    return st === 'qualifying' || st === 'upcoming' || st === 'running';
  });
  if (list.length === 0) return null;

  const rankStatus = (fr) => {
    const st = String(fr.status || '').toLowerCase();
    if (st === 'qualifying') return 0;
    if (st === 'upcoming') return 1;
    return 2;
  };

  const sorted = [...list].sort((a, b) => {
    const ra = rankStatus(a);
    const rb = rankStatus(b);
    if (ra !== rb) return ra - rb;
    const ta = a.scheduled_date ? Date.parse(String(a.scheduled_date)) : Number.MAX_SAFE_INTEGER;
    const tb = b.scheduled_date ? Date.parse(String(b.scheduled_date)) : Number.MAX_SAFE_INTEGER;
    const futureA = Number.isFinite(ta) && ta >= nowMs - 4 * 3600 * 1000 ? 0 : 1;
    const futureB = Number.isFinite(tb) && tb >= nowMs - 4 * 3600 * 1000 ? 0 : 1;
    if (futureA !== futureB) return futureA - futureB;
    return (Number.isFinite(ta) ? ta : Number.MAX_SAFE_INTEGER) - (Number.isFinite(tb) ? tb : Number.MAX_SAFE_INTEGER);
  });

  return sorted[0] || null;
}

/**
 * Pure per-seat live freeroll qualification calculator.
 */
export function computeTableSeatFreerollProgress({
  freeroll,
  tableNumber,
  tableSeats = [],
  tableSessions = [],
  openPlayerSessions = [],
  qualifications = [],
  memberUserIdByMemberId = {},
  nowMs = Date.now(),
  timeZone,
} = {}) {
  if (!freeroll || !freeroll.id) return [];
  const tableNum = parseInt(tableNumber, 10);
  if (!Number.isInteger(tableNum) || tableNum < 1) return [];

  const settings = normalizeFreerollSettings(freeroll.settings);
  const threshold = Math.max(0, Number(freeroll.qualification_threshold) || 0);
  const qType = String(freeroll.qualification_type || 'cash_hours').toLowerCase();
  const offPeakMult = Math.max(1, Number(settings.off_peak_multiplier) || 1);
  const offPeakSchedule = settings.off_peak_schedule || '';

  const qualStartMs = freeroll.qualification_start ? Date.parse(String(freeroll.qualification_start)) : NaN;
  const qualEndMs = freeroll.qualification_end ? Date.parse(String(freeroll.qualification_end)) : NaN;

  const qualRows = Array.isArray(qualifications) ? qualifications : [];
  const totalLoggedAcrossRoom = qualRows.reduce((s, r) => s + Math.max(0, Number(r?.hours_logged) || 0), 0);
  const prog = computeProgressivePool(freeroll, totalLoggedAcrossRoom);
  const prizePool = round2(
    Math.max(
      prog.effectivePrizePool,
      (Number(freeroll.prize_pool) || 0) + (Number(freeroll.progressive_pool_accrued) || 0)
    )
  );
  const freerollName = String(freeroll.name || 'Club Free Roll');

  const seatMap = new Map();
  const resolveMemberUserId = (memberId) => {
    if (!memberId) return null;
    const key = String(memberId);
    if (memberUserIdByMemberId instanceof Map) return memberUserIdByMemberId.get(key) || null;
    if (memberUserIdByMemberId && typeof memberUserIdByMemberId === 'object') {
      return memberUserIdByMemberId[key] || null;
    }
    return null;
  };

  for (const ts of Array.isArray(tableSessions) ? tableSessions : []) {
    if (!ts || Number(ts.table_number) !== tableNum) continue;
    const seatNum = parseInt(ts.seat_number, 10);
    if (!Number.isInteger(seatNum) || seatNum < 1) continue;
    let pausedMins = Math.max(0, Number(ts.total_paused_minutes) || 0);
    if (ts.paused_at) {
      const pMs = Date.parse(String(ts.paused_at));
      if (Number.isFinite(pMs) && nowMs > pMs) pausedMins += (nowMs - pMs) / 60000;
    }
    const resolvedPlayerId =
      ts.player_id || resolveMemberUserId(ts.member_id) || ts.member_id || null;
    seatMap.set(seatNum, {
      seat_number: seatNum,
      player_id: resolvedPlayerId,
      player_name: ts.player_name || 'Player',
      open_start_iso: ts.started_at || null,
      paused_minutes: pausedMins,
    });
  }

  for (const seat of Array.isArray(tableSeats) ? tableSeats : []) {
    if (!seat) continue;
    if (seat.table_number !== undefined && Number(seat.table_number) !== tableNum) continue;
    if (seat.status && !['occupied', 'active', 'seated'].includes(String(seat.status).toLowerCase())) continue;
    const seatNum = parseInt(seat.seat_number, 10);
    if (!Number.isInteger(seatNum) || seatNum < 1 || seatMap.has(seatNum)) continue;
    let pausedMins = 0;
    if (seat.away_since) {
      const aMs = Date.parse(String(seat.away_since));
      if (Number.isFinite(aMs) && nowMs > aMs) pausedMins = (nowMs - aMs) / 60000;
    }
    const resolvedPlayerId =
      seat.player_id || resolveMemberUserId(seat.member_id) || seat.member_id || null;
    seatMap.set(seatNum, {
      seat_number: seatNum,
      player_id: resolvedPlayerId,
      player_name: seat.player_name || 'Player',
      open_start_iso: seat.seated_at || null,
      paused_minutes: pausedMins,
    });
  }

  const openSessionByPlayerId = new Map();
  for (const ps of Array.isArray(openPlayerSessions) ? openPlayerSessions : []) {
    if (!ps || ps.check_out_at !== null && ps.check_out_at !== undefined) continue;
    if (['cancelled', 'void', 'rejected'].includes(String(ps.status || '').toLowerCase())) continue;
    if (ps.player_id && !openSessionByPlayerId.has(String(ps.player_id))) {
      openSessionByPlayerId.set(String(ps.player_id), ps);
    }
    const psTable = parseInt(ps.table_number ?? ps.metadata?.table_number, 10);
    const psSeat = parseInt(ps.seat_number ?? ps.metadata?.seat_number, 10);
    if (psTable === tableNum && Number.isInteger(psSeat) && psSeat >= 1 && !seatMap.has(psSeat)) {
      seatMap.set(psSeat, {
        seat_number: psSeat,
        player_id: ps.player_id || null,
        player_name: ps.player_name || 'Player',
        open_start_iso: ps.check_in_at || null,
        paused_minutes: Math.max(0, Number(ps.metadata?.total_paused_minutes) || 0),
      });
    }
  }

  const qualByPlayerId = new Map();
  const qualByName = new Map();
  for (const q of qualRows) {
    if (!q) continue;
    if (q.player_id) qualByPlayerId.set(String(q.player_id), q);
    if (q.player_name) qualByName.set(String(q.player_name).trim().toLowerCase(), q);
  }

  const seatsOut = [];
  const orderedSeats = Array.from(seatMap.values()).sort((a, b) => a.seat_number - b.seat_number);

  for (const s of orderedSeats) {
    const pid = s.player_id ? String(s.player_id) : '';
    const matchedOpenPs = pid ? openSessionByPlayerId.get(pid) : null;
    const openStartIso = matchedOpenPs?.check_in_at || s.open_start_iso || null;
    const pausedMinutes =
      matchedOpenPs && matchedOpenPs.metadata?.total_paused_minutes !== undefined
        ? Math.max(0, Number(matchedOpenPs.metadata.total_paused_minutes) || 0)
        : s.paused_minutes;

    const qual =
      (pid && qualByPlayerId.get(pid)) ||
      (s.player_name && qualByName.get(String(s.player_name).trim().toLowerCase())) ||
      null;

    let foldedOpenMinutes = 0;
    if (Array.isArray(qual?.session_breakdown)) {
      for (const entry of qual.session_breakdown) {
        if (entry && entry.is_open_session === true) {
          foldedOpenMinutes += Math.max(0, Number(entry.minutes ?? entry.clamped_minutes) || 0);
        }
      }
    } else if (qual?.session_breakdown && typeof qual.session_breakdown === 'object') {
      foldedOpenMinutes = Math.max(0, Number(qual.session_breakdown.open_session_minutes) || 0);
    }
    const alreadyFoldedOpenHours = foldedOpenMinutes / 60;
    const baseStoredHours = Math.max(0, (Number(qual?.hours_logged) || 0) - alreadyFoldedOpenHours);

    let liveOpenHours = 0;
    if (openStartIso) {
      const rawStartMs = Date.parse(String(openStartIso));
      if (Number.isFinite(rawStartMs)) {
        const effStartMs = Number.isFinite(qualStartMs) ? Math.max(rawStartMs, qualStartMs) : rawStartMs;
        const effEndMs = Number.isFinite(qualEndMs) ? Math.min(nowMs, qualEndMs) : nowMs;
        if (effEndMs > effStartMs) {
          const spanMins = (effEndMs - effStartMs) / 60000;
          const netMins = Math.max(0, spanMins - pausedMinutes);
          // Only the minutes inside the off-peak hours earn the bonus.
          const offPeakMins = offPeakMult > 1
            ? Math.min(netMins, computeOffPeakOverlapMinutes(
              new Date(effStartMs).toISOString(), new Date(effEndMs).toISOString(), offPeakSchedule, timeZone
            ))
            : 0;
          liveOpenHours = (netMins + offPeakMins * (offPeakMult - 1)) / 60;
        }
      }
    }

    const hoursLoggedLive = round2(baseStoredHours + liveOpenHours);
    const hoursRemaining = threshold > 0 ? round2(Math.max(0, threshold - hoursLoggedLive)) : 0;
    const isQualified = Boolean(
      qual?.is_qualified ||
        qType === 'open' ||
        (threshold > 0 && (qType === 'cash_hours' || qType === 'hybrid') && hoursLoggedLive >= threshold)
    );
    const pctComplete = isQualified
      ? 100
      : threshold > 0
        ? Math.min(99, Math.max(0, Math.round((hoursLoggedLive / threshold) * 100)))
        : 0;

    seatsOut.push({
      seat_number: s.seat_number,
      player_first_name: extractFirstName(s.player_name || qual?.player_name),
      freeroll_name: freerollName,
      prize_pool: prizePool,
      hours_logged_live: hoursLoggedLive,
      hours_remaining: isQualified ? 0 : hoursRemaining,
      is_qualified: isQualified,
      pct_complete: pctComplete,
    });
  }

  return seatsOut;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const rawTable = req.query.table_number ?? req.query.table;
    const tableNum = parseInt(rawTable, 10);
    if (!Number.isInteger(tableNum) || tableNum < 1) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Valid Table Number Is Required');
    }

    const hasDeviceHeader = Boolean(readHeaderCaseInsensitive(req.headers, DEVICE_CREDENTIAL_HEADER));
    let resolvedVenueId = null;

    if (hasDeviceHeader) {
      const caller = await resolveFloorCaller(req, () => getSupabase());
      if (caller.kind === 'error') {
        return res.status(caller.error.status).json({
          success: false,
          error: caller.error,
        });
      }
      if (caller.kind === 'staff') {
        const candidateVenue = parseInt(req.query.venue_id ?? caller.venue_id, 10);
        if (!Number.isInteger(candidateVenue) || candidateVenue <= 0) {
          return sendError(res, 400, 'MISSING_FIELDS', 'Valid Venue ID Required');
        }
        if (denyCrossVenue(res, caller.staff, { venue_id: candidateVenue }, 'Venue')) return;
        resolvedVenueId = candidateVenue;
      } else if (caller.kind === 'device') {
        if (caller.device.kind !== 'tablet') {
          return sendError(res, 403, 'FORBIDDEN', 'Paired Table Tablet Credential Required');
        }
        if (
          req.query.venue_id !== undefined &&
          req.query.venue_id !== null &&
          req.query.venue_id !== '' &&
          String(req.query.venue_id) !== String(caller.venue_id)
        ) {
          return sendError(res, 403, 'WRONG_VENUE', 'Table Belongs To A Different Venue');
        }
        if (Number(caller.device.table_number) !== tableNum) {
          return sendError(res, 403, 'WRONG_TABLE', 'This Tablet Is Paired With A Different Table');
        }
        resolvedVenueId = parseInt(caller.venue_id, 10);
      }
    }

    if (!resolvedVenueId) {
      const staff = await guardStaff(req, res);
      if (!staff) return;
      const candidateVenue = parseInt(req.query.venue_id ?? staff.venue_id, 10);
      if (!Number.isInteger(candidateVenue) || candidateVenue <= 0) {
        return sendError(res, 400, 'MISSING_FIELDS', 'Valid Venue ID Required');
      }
      if (denyCrossVenue(res, staff, { venue_id: candidateVenue }, 'Venue')) return;
      resolvedVenueId = candidateVenue;
    }

    const supabase = getSupabase();
    const freerollsRes = await supabase
      .from('commander_freerolls')
      .select(
        'id, venue_id, name, status, scheduled_date, qualification_type, qualification_threshold, qualification_start, qualification_end, prize_pool, progressive_pool_accrued, settings'
      )
      .eq('venue_id', resolvedVenueId)
      .in('status', ['qualifying', 'upcoming', 'running'])
      .limit(25);
    if (freerollsRes.error) throw freerollsRes.error;

    const nowMs = Date.now();
    const activeFreeroll = selectNextActiveFreeroll(freerollsRes.data || [], nowMs);
    if (!activeFreeroll) {
      return res.status(200).json({
        success: true,
        data: {
          freeroll: null,
          table_number: tableNum,
          seats: [],
        },
      });
    }

    const [tableSeats, tableSessions, openPlayerSessions, qualifications] = await Promise.all([
      safeRows(() => {
        let q = supabase
          .from('commander_table_seats')
          .select('*')
          .eq('venue_id', resolvedVenueId)
          .eq('table_number', tableNum);
        if (typeof q?.limit === 'function') q = q.limit(20);
        return q;
      }),
      safeRows(() => {
        let q = supabase
          .from('commander_table_sessions')
          .select('id, member_id, player_name, table_number, seat_number, status, started_at, paused_at, total_paused_minutes')
          .eq('venue_id', resolvedVenueId)
          .eq('table_number', tableNum)
          .in('status', ['active', 'paused', 'meal_break']);
        if (typeof q?.limit === 'function') q = q.limit(20);
        return q;
      }),
      safeRows(() => {
        let q = supabase
          .from('commander_player_sessions')
          .select('*')
          .eq('venue_id', resolvedVenueId)
          .is('check_out_at', null);
        if (typeof q?.limit === 'function') q = q.limit(250);
        return q;
      }),
      safeRows(() => {
        let q = supabase
          .from('commander_freeroll_qualifications')
          .select('id, freeroll_id, player_id, player_name, hours_logged, points_earned, is_qualified, is_alternate, session_breakdown')
          .eq('freeroll_id', activeFreeroll.id);
        if (typeof q?.limit === 'function') q = q.limit(1000);
        return q;
      }),
    ]);

    const memberIds = Array.from(
      new Set(
        [
          ...(Array.isArray(tableSessions) ? tableSessions : []).map((ts) => ts?.member_id),
          ...(Array.isArray(tableSeats) ? tableSeats : []).map((seat) =>
            !seat?.player_id ? seat?.member_id : null
          ),
        ].filter(Boolean)
      )
    );
    const memberUserIdByMemberId = {};
    if (memberIds.length > 0) {
      const memberRows = await safeRows(() => {
        let q = supabase
          .from('commander_members')
          .select('id, user_id')
          .eq('venue_id', resolvedVenueId)
          .in('id', memberIds);
        if (typeof q?.limit === 'function') q = q.limit(50);
        return q;
      });
      for (const m of memberRows) {
        if (m?.id && m?.user_id) {
          memberUserIdByMemberId[String(m.id)] = String(m.user_id);
        }
      }
    }

    const seats = computeTableSeatFreerollProgress({
      freeroll: activeFreeroll,
      tableNumber: tableNum,
      tableSeats,
      tableSessions,
      openPlayerSessions,
      qualifications,
      memberUserIdByMemberId,
      nowMs,
      timeZone: await fetchVenueTimeZone(supabase, resolvedVenueId),
    });

    return res.status(200).json({
      success: true,
      data: {
        freeroll: {
          id: activeFreeroll.id,
          name: activeFreeroll.name,
          scheduled_date: activeFreeroll.scheduled_date || null,
          prize_pool:
            seats[0]?.prize_pool ??
            round2((Number(activeFreeroll.prize_pool) || 0) + (Number(activeFreeroll.progressive_pool_accrued) || 0)),
          qualification_threshold: Number(activeFreeroll.qualification_threshold) || 0,
        },
        table_number: tableNum,
        seats,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/seat-progress] error:', err?.message || err);
    if (!res.headersSent) {
      return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
    }
  }
}
