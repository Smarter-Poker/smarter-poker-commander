/**
 * Per-room on/off switches for the Wave 3 tournament tools (2026-12-14).
 *
 * If a tool misbehaves at a room on a busy night, a manager can switch just that
 * tool off from Tournament Settings in seconds, with no code change. Switches
 * live in commander_venue_settings.desk_customization.tournament_tools and only
 * an OFF tool is stored ({ key: false }); a missing key means ON, so every room
 * keeps every tool until someone turns one off.
 */

export const TOURNAMENT_TOOLS = Object.freeze([
  { key: 'finish_eta', label: 'Projected Finish Time', description: 'Estimated End Time On The TD Clock, TV Clock, Event List, Public Page And Stream Overlay.' },
  { key: 'late_reg_stack', label: 'Late-Reg Stack In Big Blinds', description: 'Starting Stack In Big Blinds And The Exact Late-Reg Close Time On Registration And The Public Page.' },
  { key: 'final_table_rollback', label: 'Final Table Rollback And Heads-Up Halving', description: 'Prompts To Roll Blinds Back At The Final Table And To Halve Level Times Heads-Up.' },
  { key: 'restart_gate', label: 'All-Tables-Ready Restart Gate', description: 'Table-By-Table Ready Check From The Tablets Before The Clock Restarts After A Break.' },
  { key: 'shot_clock_fleet', label: 'Room-Wide Shot Clock And Time Banks', description: 'Turn The Shot Clock On At Every Table Tablet And Grant Time-Bank Chips To Every Seat.' },
  { key: 'floor_pa_deck', label: 'Floor Announcement Presets', description: 'One-Tap Preset Announcements Pushed To The TVs And The Public Page.' },
  { key: 'keep_apart', label: 'Keep-Apart Seating', description: 'Seat Draws And Table Balancing Avoid Seating Listed Players At The Same Table.' },
  { key: 'color_up_raceoff', label: 'Color-Up Race-Off Assistant', description: 'TDA Rule 24 Race-Off Helper On Dealer Tablets And The TD Color-Up Screen.' },
  { key: 'exception_radar', label: 'Floor-Vs-Cage Exception Radar', description: 'Live Alerts For Paid-But-Unseated Players And Unpaid Winners On The TD Screens.' },
]);

export const TOURNAMENT_TOOL_KEYS = Object.freeze(TOURNAMENT_TOOLS.map((t) => t.key));

/** Keep only known keys whose value is exactly false (OFF). */
export function normalizeToolSwitches(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of TOURNAMENT_TOOL_KEYS) {
    if (raw[key] === false) out[key] = false;
  }
  return out;
}

/** ON unless the room switched it off. */
export function isToolOn(switches, key) {
  if (!switches || typeof switches !== 'object') return true;
  return switches[key] !== false;
}

/** Server: read a room's switches. A failed read answers "all on" (the tools keep working). */
export async function fetchTournamentToolSwitches(supabase, venueId) {
  if (venueId === undefined || venueId === null || venueId === '') return {};
  try {
    const { data, error } = await supabase
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) throw error;
    return normalizeToolSwitches(data?.desk_customization?.tournament_tools);
  } catch (err) {
    console.warn('[tournamentToolSwitches] read failed, treating every tool as on:', err?.message || err);
    return {};
  }
}

export const TOOL_OFF_BODY = (key) => ({
  success: false,
  error: {
    code: 'TOOL_OFF',
    message: `${(TOURNAMENT_TOOLS.find((t) => t.key === key) || { label: 'This Tool' }).label} Is Switched Off For This Room`,
  },
});
