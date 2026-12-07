/**
 * Events still marked live long after anything happened on their clock.
 *
 * Nothing ever finishes a tournament on its own: if the director walks away
 * without recording the result, it stays "running" for good and shows on the
 * lobby TV and Close Day as a live event (found 2026-12-06 on the review
 * room). These are the ones worth asking about.
 */
const LIVE = ['running', 'paused', 'final_table'];
export const UNFINISHED_AFTER_MS = 12 * 60 * 60 * 1000;

function lastActivityMs(t) {
  const clock = t?.settings?.clock_state || {};
  const candidates = [clock.levelStartedAt, clock.pausedAt, t?.actual_start, t?.scheduled_start, t?.created_at]
    .map((v) => Date.parse(v || ''))
    .filter(Number.isFinite);
  return candidates.length ? Math.max(...candidates) : 0;
}

export function findUnfinishedTournaments(list, nowMs = Date.now()) {
  return (Array.isArray(list) ? list : [])
    .filter((t) => t && LIVE.includes(t.status))
    .map((t) => ({ tournament: t, idleMs: nowMs - lastActivityMs(t) }))
    .filter((x) => x.idleMs >= UNFINISHED_AFTER_MS)
    .sort((a, b) => b.idleMs - a.idleMs)
    .map((x) => ({ id: x.tournament.id, name: x.tournament.name || 'Tournament', idleHours: Math.floor(x.idleMs / 3600000) }));
}
