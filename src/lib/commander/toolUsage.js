/**
 * How often a room actually uses each tournament tool (2026-12-14, Phase 5).
 *
 * Owners see it beside each switch in Tournament Settings > Tournament Tools,
 * so a tool nobody touches can be switched off and a busy one kept. Stored like
 * screen usage: commander_system_log rows with the tool key and the staff role.
 * No player data, no staff identity.
 *
 *  - Tools that DO something (start the room-wide shot clock, halve heads-up,
 *    mark a table ready, push a floor announcement, seat with keep-apart) are
 *    recorded by the server when the action succeeds: action `tool_use`.
 *  - Tools that SHOW something (projected finish, late-reg stack, race-off
 *    helper, exception radar) are recorded when a staff screen shows them, once
 *    per tool per device per day: action `tool_seen`.
 */
import { TOURNAMENT_TOOL_KEYS } from './tournamentToolSwitches';

export const TOOL_USE_ACTION = 'tool_use';
export const TOOL_SEEN_ACTION = 'tool_seen';
export const ACTION_TOOLS = Object.freeze(['shot_clock_fleet', 'final_table_rollback', 'restart_gate', 'floor_pa_deck', 'keep_apart', 'player_reminders']);
export const SEEN_TOOLS = Object.freeze(TOURNAMENT_TOOL_KEYS.filter((k) => !ACTION_TOOLS.includes(k)));

export function isSeenTool(key) {
  return SEEN_TOOLS.includes(key);
}

/** Record one successful use. Never throws and never changes the caller's answer. */
export async function recordToolUse(supabase, venueId, tool, role) {
  if (!supabase || venueId == null || !ACTION_TOOLS.includes(tool)) return;
  try {
    const { error } = await supabase.from('commander_system_log').insert({
      venue_id: venueId,
      action: TOOL_USE_ACTION,
      details: { tool, role: role || null },
      performed_by_name: 'tool',
    });
    if (error) console.warn('[tool-usage] record failed:', error.message);
  } catch (err) {
    console.warn('[tool-usage] record failed:', err?.message || err);
  }
}

/** Every tool, in switch order: { tool, kind: 'used' | 'seen', count, last_at }. */
export function summarizeToolUsage(rows) {
  const by = new Map(TOURNAMENT_TOOL_KEYS.map((tool) => [tool, { tool, kind: ACTION_TOOLS.includes(tool) ? 'used' : 'seen', count: 0, last_at: null }]));
  for (const row of Array.isArray(rows) ? rows : []) {
    const entry = by.get(row?.details?.tool);
    if (!entry) continue;
    const expected = entry.kind === 'used' ? TOOL_USE_ACTION : TOOL_SEEN_ACTION;
    if (row.action !== expected) continue;
    entry.count += 1;
    const at = typeof row.created_at === 'string' ? row.created_at : null;
    if (at && (!entry.last_at || at > entry.last_at)) entry.last_at = at;
  }
  return [...by.values()];
}

/** Plain-English line for the settings panel. */
export function toolUsageLabel(entry, days) {
  if (!entry) return '';
  const n = Number(entry.count) || 0;
  if (n === 0) return entry.kind === 'used' ? `Not Used In The Last ${days} Days` : `Not Shown In The Last ${days} Days`;
  const times = n === 1 ? 'Once' : `${n} Times`;
  return entry.kind === 'used' ? `Used ${times} In The Last ${days} Days` : `Shown ${times} In The Last ${days} Days`;
}
