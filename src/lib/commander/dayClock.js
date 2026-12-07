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
  if (!p.levelStartedAt) {
    return { ...p, isRunning: true, levelStartedAt: new Date(nowMs).toISOString(), pausedAt: null, pausedDuration: 0, pre_break_status: null };
  }
  if (p.isRunning && !p.pausedAt) return p;
  const pausedFor = p.pausedAt ? Math.max(0, nowMs - new Date(p.pausedAt).getTime()) : 0;
  return {
    ...p,
    isRunning: true,
    pausedAt: null,
    pausedDuration: (Number(p.pausedDuration) || 0) + pausedFor,
    pre_break_status: null,
    on_break: false,
    break_started_at: null
  };
}
