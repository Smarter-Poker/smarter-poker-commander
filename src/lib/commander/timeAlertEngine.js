/**
 * Table Tablet Time-Alert & Away-Lock Engine
 *
 * Computes real-time remaining seat time (accounting for pauses & added time)
 * and classifies seats into TableCaptain-grade visual/audio alert tiers:
 *  - ok             (> 15m remaining)
 *  - warn_15m       (<= 15m remaining — amber pulse)
 *  - critical_5m    (<= 5m remaining — red pulse + audio chime eligible)
 *  - expired        (<= 0m remaining — flashing EXPIRED + floor alert)
 *  - away_warn_45m  (paused/meal_break >= 45m)
 *  - away_expired_60m (paused/meal_break >= 60m — seat lock expired)
 */

export const LOW_TIME_WARN_MINUTES = 15;
export const LOW_TIME_CRITICAL_MINUTES = 5;
export const AWAY_WARN_MINUTES = 45;
export const AWAY_EXPIRED_MINUTES = 60;

/**
 * Pure computation of a single `commander_table_sessions` row's live time & alert state.
 */
export function classifySeatTimeState(session, nowMs = Date.now()) {
  if (!session || typeof session !== 'object') {
    return {
      tier: 'none',
      remaining_minutes: null,
      away_minutes: 0,
      needs_attention: false,
      label: '',
    };
  }

  const status = String(session.status || 'active').toLowerCase();
  const startedMs = session.started_at ? new Date(session.started_at).getTime() : NaN;
  const pausedAtMs = session.paused_at ? new Date(session.paused_at).getTime() : NaN;
  const totalPausedMin = Math.max(0, Number(session.total_paused_minutes) || 0);

  const isPaused = status === 'paused' || status === 'meal_break' || Number.isFinite(pausedAtMs);
  const currentPauseMin = isPaused && Number.isFinite(pausedAtMs)
    ? Math.max(0, (nowMs - pausedAtMs) / 60000)
    : 0;

  const allocatedMin =
    (Number(session.time_allocated_minutes) || 0) +
    (Number(session.time_added_minutes) || 0);

  let remainingMinutes = null;
  if (allocatedMin > 0 && Number.isFinite(startedMs)) {
    const elapsedTotalMin = Math.max(0, (nowMs - startedMs) / 60000);
    const activePlayedMin = Math.max(0, elapsedTotalMin - totalPausedMin - currentPauseMin);
    remainingMinutes = Math.round(allocatedMin - activePlayedMin);
  }

  if (isPaused) {
    const awayMinutes = Math.round(currentPauseMin);
    if (awayMinutes >= AWAY_EXPIRED_MINUTES) {
      return {
        tier: 'away_expired_60m',
        remaining_minutes: remainingMinutes,
        away_minutes: awayMinutes,
        needs_attention: true,
        label: `Away ${awayMinutes}m — Lock Expired`,
      };
    }
    if (awayMinutes >= AWAY_WARN_MINUTES) {
      return {
        tier: 'away_warn_45m',
        remaining_minutes: remainingMinutes,
        away_minutes: awayMinutes,
        needs_attention: true,
        label: `Away ${awayMinutes}m`,
      };
    }
    return {
      tier: 'paused',
      remaining_minutes: remainingMinutes,
      away_minutes: awayMinutes,
      needs_attention: false,
      label: status === 'meal_break' ? `Meal Break (${awayMinutes}m)` : `Paused (${awayMinutes}m)`,
    };
  }

  if (remainingMinutes === null) {
    return {
      tier: 'ok',
      remaining_minutes: null,
      away_minutes: 0,
      needs_attention: false,
      label: 'Open Session',
    };
  }

  if (remainingMinutes <= 0) {
    return {
      tier: 'expired',
      remaining_minutes: remainingMinutes,
      away_minutes: 0,
      needs_attention: true,
      label: 'Time Expired',
    };
  }

  if (remainingMinutes <= LOW_TIME_CRITICAL_MINUTES) {
    return {
      tier: 'critical_5m',
      remaining_minutes: remainingMinutes,
      away_minutes: 0,
      needs_attention: true,
      label: `${remainingMinutes}m Left`,
    };
  }

  if (remainingMinutes <= LOW_TIME_WARN_MINUTES) {
    return {
      tier: 'warn_15m',
      remaining_minutes: remainingMinutes,
      away_minutes: 0,
      needs_attention: true,
      label: `${remainingMinutes}m Left`,
    };
  }

  return {
    tier: 'ok',
    remaining_minutes: remainingMinutes,
    away_minutes: 0,
    needs_attention: false,
    label: `${remainingMinutes}m Left`,
  };
}

/**
 * Summarize all active/paused sessions at a table into sorted actionable alerts.
 */
export function summarizeTableTimeAlerts(sessions = [], nowMs = Date.now()) {
  const list = Array.isArray(sessions) ? sessions : [];
  const priority = {
    expired: 0,
    away_expired_60m: 1,
    critical_5m: 2,
    away_warn_45m: 3,
    warn_15m: 4,
    paused: 5,
    ok: 6,
    none: 7,
  };

  const alerts = [];
  let expiredCount = 0;
  let criticalCount = 0;
  let warnCount = 0;
  let awayExpiredCount = 0;

  for (const s of list) {
    const state = classifySeatTimeState(s, nowMs);
    if (state.tier === 'expired') expiredCount += 1;
    else if (state.tier === 'critical_5m') criticalCount += 1;
    else if (state.tier === 'warn_15m') warnCount += 1;
    else if (state.tier === 'away_expired_60m') awayExpiredCount += 1;

    if (state.needs_attention) {
      alerts.push({
        session_id: s.session_id || s.id || null,
        seat_number: s.seat_number ?? null,
        player_name: s.player_name || `Seat ${s.seat_number ?? '?'}`,
        member_id: s.member_id || null,
        ...state,
      });
    }
  }

  alerts.sort((a, b) => (priority[a.tier] ?? 9) - (priority[b.tier] ?? 9));

  return {
    total_attention: alerts.length,
    expired_count: expiredCount,
    critical_count: criticalCount,
    warn_count: warnCount,
    away_expired_count: awayExpiredCount,
    alerts,
  };
}
