import { parseBlindStructure } from '../parseBlindStructure';

// The wall clock renders this snapshot with its normal layout. Rehearsal never
// touches the live clock or its level-advance endpoint.
export function clockRehearsal(tournament, scene, now) {
  const structure = parseBlindStructure(tournament.blind_structure);
  const index = structure.findIndex(level => Boolean(level.is_break) === (scene === 'break'));
  if (index < 0) return null;
  const level = structure[index];
  const remaining = Number(level.duration ?? level.duration_minutes ?? 0) * 60;
  return {
    server_now_ms: now,
    tournament: { ...tournament, status: 'running', blind_structure: structure },
    clock: {
      current_level: index,
      display_level: structure.slice(0, index + 1).filter(row => !row.is_break).length,
      current_blinds: level,
      next_blinds: structure[index + 1] || null,
      after_break_blinds: structure.slice(index + 2).find(row => !row.is_break) || null,
      clock_state: { status: 'running', remaining_seconds: remaining },
    },
    stats: { total_entries: tournament.current_entries, players_remaining: tournament.players_remaining, prize_pool: tournament.actual_prizepool },
    alerts: { on_break: Boolean(level.is_break) },
    tables: [],
  };
}
