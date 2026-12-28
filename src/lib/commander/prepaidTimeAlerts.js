/**
 * Texas Time-Club 15-Minute Prepaid Seat-Time Depletion Alert Engine (P4-23)
 *
 * Identifies seated cash/time-club patrons with `<= warnThresholdMinutes` (default 15m)
 * remaining prepaid seat time across `seat.time_remaining` (seconds), active
 * `timeSessions` prepaid blocks, or `members` `time_balance_minutes`.
 */

const PAUSED_SESSION_STATUSES = new Set(['paused', 'meal_break', 'closed', 'completed', 'ended']);

function resolveRemainingMinutesForSeat(seat, session, member, nowMs) {
  // 1. Live countdown seconds directly on dealer seat payload (most authoritative in-flight timer)
  if (seat?.has_time_clock === true && seat.time_remaining !== null && seat.time_remaining !== undefined) {
    const sec = Number(seat.time_remaining);
    if (Number.isFinite(sec)) {
      return Math.round((sec / 60) * 100) / 100;
    }
  }
  if (seat?.time_remaining !== null && seat?.time_remaining !== undefined && seat?.has_time_clock !== false) {
    const sec = Number(seat.time_remaining);
    if (Number.isFinite(sec)) {
      return Math.round((sec / 60) * 100) / 100;
    }
  }

  // 2. Active time-billing session prepaid block
  if (session && typeof session === 'object') {
    if (session.time_remaining_seconds !== undefined && session.time_remaining_seconds !== null) {
      const sec = Number(session.time_remaining_seconds);
      if (Number.isFinite(sec)) return Math.round((sec / 60) * 100) / 100;
    }
    if (session.remaining_minutes !== undefined && session.remaining_minutes !== null) {
      const mins = Number(session.remaining_minutes);
      if (Number.isFinite(mins)) return Math.round(mins * 100) / 100;
    }
    if (session.prepaid_expires_at) {
      const expMs = Date.parse(String(session.prepaid_expires_at));
      if (Number.isFinite(expMs)) {
        return Math.round(((expMs - nowMs) / 60000) * 100) / 100;
      }
    }
    if (session.prepaid_minutes !== undefined && session.started_at) {
      const startMs = Date.parse(String(session.started_at));
      const prepaidMins = Number(session.prepaid_minutes);
      const pausedSec = Math.max(0, Number(session.total_paused_seconds || 0));
      if (Number.isFinite(startMs) && Number.isFinite(prepaidMins)) {
        const elapsedMins = Math.max(0, (nowMs - startMs - (pausedSec * 1000)) / 60000);
        return Math.round((prepaidMins - elapsedMins) * 100) / 100;
      }
    }
  }

  // 3. Member card prepaid time bank balance (`time_balance_minutes`)
  const rawBalance = member?.time_balance_minutes
    ?? seat?.member_time_balance_minutes
    ?? seat?.time_balance_minutes;
  if (rawBalance !== undefined && rawBalance !== null) {
    const mins = Number(rawBalance);
    if (Number.isFinite(mins)) return Math.round(mins * 100) / 100;
  }

  return null;
}

export function evaluatePrepaidSeatTimeAlerts(
  seats = [],
  timeSessions = [],
  members = [],
  {
    warnThresholdMinutes = 15,
    criticalThresholdMinutes = 5,
    nowMs = Date.now(),
  } = {}
) {
  const warnMins = Math.max(1, Number(warnThresholdMinutes) || 15);
  const critMins = Math.max(1, Math.min(warnMins, Number(criticalThresholdMinutes) || 5));

  const sessionBySeat = new Map();
  const sessionById = new Map();
  const sessionByPatron = new Map();
  for (const sess of Array.isArray(timeSessions) ? timeSessions : []) {
    if (!sess || typeof sess !== 'object') continue;
    const st = String(sess.status || 'active').trim().toLowerCase();
    if (st === 'closed' || st === 'completed' || st === 'ended') continue;
    if (sess.id) sessionById.set(String(sess.id), sess);
    if (sess.seat_number != null) sessionBySeat.set(Number(sess.seat_number), sess);
    if (sess.member_id) sessionByPatron.set(`m:${sess.member_id}`, sess);
    if (sess.player_id) sessionByPatron.set(`p:${sess.player_id}`, sess);
  }

  const memberById = new Map();
  const memberByUserId = new Map();
  for (const mem of Array.isArray(members) ? members : []) {
    if (!mem || typeof mem !== 'object') continue;
    if (mem.id) memberById.set(String(mem.id), mem);
    if (mem.user_id) memberByUserId.set(String(mem.user_id), mem);
  }

  const alerts = [];
  const bySeatNumber = {};
  const lowSeatNumbers = [];
  const criticalSeatNumbers = [];
  const expiredSeatNumbers = [];

  for (const seat of Array.isArray(seats) ? seats : []) {
    if (!seat || typeof seat !== 'object') continue;
    if (seat.is_tournament_player === true) continue;
    const seatNumber = Number(seat.seat_number ?? seat.seat);
    if (!Number.isFinite(seatNumber) || seatNumber <= 0) continue;

    const status = String(seat.session_status || seat.status || 'active').trim().toLowerCase();
    if (PAUSED_SESSION_STATUSES.has(status)) continue;

    const matchedSession = (seat.session_id && sessionById.get(String(seat.session_id)))
      || (seat.member_id && sessionByPatron.get(`m:${seat.member_id}`))
      || (seat.player_id && sessionByPatron.get(`p:${seat.player_id}`))
      || sessionBySeat.get(seatNumber)
      || null;

    if (matchedSession) {
      const sessStatus = String(matchedSession.status || 'active').trim().toLowerCase();
      if (PAUSED_SESSION_STATUSES.has(sessStatus)) continue;
    }

    const matchedMember = (seat.member_id && memberById.get(String(seat.member_id)))
      || (matchedSession?.member_id && memberById.get(String(matchedSession.member_id)))
      || (seat.player_id && memberByUserId.get(String(seat.player_id)))
      || null;

    const remainingMinutes = resolveRemainingMinutesForSeat(seat, matchedSession, matchedMember, nowMs);
    if (remainingMinutes === null || remainingMinutes > warnMins) continue;

    const severity = remainingMinutes <= 0
      ? 'expired'
      : remainingMinutes <= critMins
        ? 'critical'
        : 'warning';
    const record = {
      seat_number: seatNumber,
      session_id: seat.session_id || matchedSession?.id || null,
      member_id: seat.member_id || matchedSession?.member_id || matchedMember?.id || null,
      player_id: seat.player_id || matchedSession?.player_id || matchedMember?.user_id || null,
      player_name: String(
        seat.player_name
        || [matchedMember?.first_name, matchedMember?.last_name].filter(Boolean).join(' ')
        || `Seat ${seatNumber}`
      ),
      remaining_minutes: Math.max(0, remainingMinutes),
      raw_remaining_minutes: remainingMinutes,
      remaining_seconds: Math.max(0, Math.round(remainingMinutes * 60)),
      severity,
      badge_label: remainingMinutes <= 0 ? 'Time Expired' : 'Time Low',
    };

    alerts.push(record);
    bySeatNumber[seatNumber] = record;
    lowSeatNumbers.push(seatNumber);
    if (severity === 'critical') criticalSeatNumbers.push(seatNumber);
    if (severity === 'expired') expiredSeatNumbers.push(seatNumber);
  }

  alerts.sort((a, b) => a.raw_remaining_minutes - b.raw_remaining_minutes || a.seat_number - b.seat_number);

  return {
    alerts,
    bySeatNumber,
    lowSeatNumbers,
    criticalSeatNumbers,
    expiredSeatNumbers,
  };
}
