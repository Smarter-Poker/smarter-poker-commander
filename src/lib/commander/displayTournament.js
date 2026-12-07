/**
 * Which tournament a lobby TV shows when it was not told which one.
 *
 * It used to take the first running tournament in list order. With two
 * running (last night's event never marked complete, tonight's just started)
 * the TV showed last night's at 0:00 (found 2026-12-06). Now: the most
 * recently started live event, else the next one open for registration.
 */
const LIVE = ['running', 'paused', 'final_table'];
const OPEN = ['registration'];
const OVER = ['completed', 'cancelled'];

function startedAt(t) {
  const at = Date.parse(t?.actual_start || t?.scheduled_start || t?.created_at || '');
  return Number.isFinite(at) ? at : 0;
}

export function pickDisplayTournament(list) {
  const rows = Array.isArray(list) ? list.filter(Boolean) : [];
  const live = rows.filter((t) => LIVE.includes(t.status)).sort((a, b) => startedAt(b) - startedAt(a));
  if (live[0]) return live[0];
  const open = rows.filter((t) => OPEN.includes(t.status)).sort((a, b) => startedAt(a) - startedAt(b));
  return open[0] || null;
}

export function isTournamentOver(status) {
  return OVER.includes(String(status || ''));
}
