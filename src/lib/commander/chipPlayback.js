/**
 * Chip-count Playback (2026-12-08): turn the recorded stack changes of one
 * event into one series per player, for a chart.
 *
 * rows:    commander_tournament_chip_history rows, oldest first
 *          ({ entry_id, chips, level_index, recorded_at })
 * entries: the event's entries ({ id, status, current_chips })
 * names:   Map entry id -> display name (already redacted for the caller)
 * top:     how many players to keep, by current stack (Infinity for all)
 *
 * A player keeps a series after busting (the line ends at 0), so a chart shows
 * where each stack went. Times are ISO strings; levels are the stored
 * 0-based level index plus one.
 */
const ELIMINATED = new Set(['eliminated', 'busted', 'cancelled']);

export function buildChipPlayback(rows, entries, names, { top = 10 } = {}) {
  // History has no foreign key. Only the current eligible roster can admit a series.
  const entryById = new Map((entries || []).map((e) => [e.id, e]));
  const byEntry = new Map();
  for (const r of rows || []) {
    if (!r || !entryById.has(r.entry_id) || !Number.isFinite(Number(r.chips))) continue;
    if (!byEntry.has(r.entry_id)) byEntry.set(r.entry_id, []);
    byEntry.get(r.entry_id).push({
      at: new Date(r.recorded_at).toISOString(),
      chips: Number(r.chips),
      level: Number.isFinite(Number(r.level_index)) ? Number(r.level_index) + 1 : null,
    });
  }
  const ranked = [...byEntry.keys()]
    .map((id) => {
      const e = entryById.get(id);
      const live = !ELIMINATED.has(String(e.status || '').toLowerCase());
      const points = byEntry.get(id);
      const last = points[points.length - 1];
      return { id, live, current: live ? Number(e.current_chips ?? last.chips) || 0 : 0, points };
    })
    .sort((a, b) => (b.live - a.live) || (b.current - a.current));
  const kept = Number.isFinite(top) ? ranked.slice(0, Math.max(0, top)) : ranked;
  const series = kept.map((s) => ({
    entry_id: s.id,
    name: names.get(s.id) || 'Player',
    live: s.live,
    current_chips: s.current,
    points: s.points,
  }));
  const times = series.flatMap((s) => s.points.map((p) => p.at)).sort();
  return {
    series,
    players_tracked: byEntry.size,
    first_at: times[0] || null,
    last_at: times[times.length - 1] || null,
  };
}
