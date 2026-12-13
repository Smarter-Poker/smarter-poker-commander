/**
 * Clock state across a multi-day break (2026-12-07 QA sweep, tester B).
 *
 * Bag-and-tag set the event to 'paused' but left settings.clock_state
 * running, so every clock display kept counting the level down overnight
 * (isRunning: true AND isPaused: true from GET /clock), and Day 2 resumed on
 * a level whose time had run out hours ago. The day now freezes the clock
 * exactly like the Pause button does, and the next day resumes it exactly
 * like Play, so the level picks up with the time it had when the bags closed.
 *
 * Pure functions; the routes persist the result with commander_clock_write,
 * which replaces the whole clock_state object, so every other field (messages,
 * hand-for-hand, final table) is carried through untouched.
 */
export function frozenDayClockState(prior, nowMs = Date.now()) {
  const p = prior && typeof prior === 'object' ? prior : {};
  if (p.isRunning === false && p.pausedAt) return { ...p, on_break: false, break_started_at: null };
  return {
    ...p,
    isRunning: false,
    levelStartedAt: p.levelStartedAt || new Date(nowMs).toISOString(),
    pausedAt: new Date(nowMs).toISOString(),
    pausedDuration: Number(p.pausedDuration) || 0,
    pre_break_status: 'running',
    on_break: false,
    break_started_at: null
  };
}

export function resumedDayClockState(prior, nowMs = Date.now()) {
  const p = prior && typeof prior === 'object' ? prior : {};
  const resumeIso = new Date(nowMs).toISOString();
  const prevHistory = Array.isArray(p.pause_history) ? p.pause_history.slice() : [];
  let addedMs = 0;
  if (prevHistory.length > 0 && prevHistory[prevHistory.length - 1] && !prevHistory[prevHistory.length - 1].resumedAt) {
    const last = { ...prevHistory[prevHistory.length - 1] };
    const startMs = last.pausedAt ? new Date(last.pausedAt).getTime() : NaN;
    addedMs = Number.isFinite(startMs) ? Math.max(0, nowMs - startMs) : 0;
    last.resumedAt = resumeIso;
    last.durationSeconds = Math.round(addedMs / 1000);
    prevHistory[prevHistory.length - 1] = last;
  } else if (p.pausedAt) {
    const startMs = new Date(p.pausedAt).getTime();
    addedMs = Number.isFinite(startMs) ? Math.max(0, nowMs - startMs) : 0;
  }
  const nextTotalPausedMs = (Number(p.total_paused_ms) || 0) + addedMs;

  if (!p.levelStartedAt) {
    return {
      ...p,
      isRunning: true,
      levelStartedAt: resumeIso,
      pausedAt: null,
      pause_started_at: null,
      pause_reason: null,
      pausedDuration: 0,
      total_paused_ms: nextTotalPausedMs,
      pause_history: prevHistory,
      pre_break_status: null,
      on_break: false,
      break_started_at: null,
      break_ends_at: null,
      break_minutes: null,
    };
  }
  if (p.isRunning && !p.pausedAt) return p;
  const pausedFor = p.pausedAt ? Math.max(0, nowMs - new Date(p.pausedAt).getTime()) : 0;
  return {
    ...p,
    isRunning: true,
    pausedAt: null,
    pause_started_at: null,
    pause_reason: null,
    pausedDuration: (Number(p.pausedDuration) || 0) + pausedFor,
    total_paused_ms: nextTotalPausedMs,
    pause_history: prevHistory,
    pre_break_status: null,
    on_break: false,
    break_started_at: null,
    break_ends_at: null,
    break_minutes: null,
  };
}
