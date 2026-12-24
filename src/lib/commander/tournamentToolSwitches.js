/**
 * Per-room on/off switches for the Wave 3 tournament tools (2026-12-14).
 *
 * If a tool misbehaves at a room on a busy night, a manager can switch just that
 * tool off from Tournament Settings in seconds, with no code change. Switches
 * live in commander_venue_settings.desk_customization.tournament_tools and only
 * an OFF tool is stored ({ key: false }); a missing key means ON, so every room
 * keeps every tool until someone turns one off.
 *
 * One kind is the other way round (2026-12-23): an `optIn` tool messages players
 * by itself, so it stays OFF until a manager turns it on. Only its ON is stored.
 */

export const TOURNAMENT_TOOLS = Object.freeze([
  { key: 'finish_eta', label: 'Projected Finish Time', description: 'Estimated End Time On The TD Clock, TV Clock, Event List, Public Page And Stream Overlay.', guide: Object.freeze(['Start The Clock. The Projected Finish Then Shows On The TD Clock, TV Clock, Event List, Public Page And Stream Overlay.', 'It Re-Estimates As Players Bust And Levels Change.', 'Use It To Plan Staffing And Announcements. It Is An Estimate, Not A Promise To Players.']) },
  { key: 'late_reg_stack', label: 'Late-Reg Stack In Big Blinds', description: 'Starting Stack In Big Blinds And The Exact Late-Reg Close Time On Registration And The Public Page.', guide: Object.freeze(['Set How Many Levels Late Registration Stays Open In The Event Setup.', 'Registration Then Shows The Starting Stack In Big Blinds And The Exact Time Late Registration Closes.', 'A Warning Appears When A Late Entry Would Start With A Short Stack.']) },
  { key: 'final_table_rollback', label: 'Final Table Rollback And Heads-Up Halving', description: 'Prompts To Roll Blinds Back At The Final Table And To Halve Level Times Heads-Up.', guide: Object.freeze(['When The Final Table Forms, The TD Clock Offers To Roll The Blinds Back.', 'When Play Is Heads-Up, Tap Halve To Cut The Remaining Level Times In Half.', 'Each Change Is Saved To The Clock And Shown On Every Screen.']) },
  { key: 'restart_gate', label: 'All-Tables-Ready Restart Gate', description: 'Table-By-Table Ready Check From The Tablets Before The Clock Restarts After A Break.', guide: Object.freeze(['Before A Break Ends, The Dealer At Each Table Taps Ready On The Table Tablet.', 'The TD Clock Shows Which Tables Are Not Ready Yet.', 'Restart The Clock Once Every Table Is Ready.']) },
  { key: 'shot_clock_fleet', label: 'Room-Wide Shot Clock And Time Banks', description: 'Turn The Shot Clock On At Every Table Tablet And Grant Time-Bank Chips To Every Seat.', guide: Object.freeze(['On The TD Clock, Turn On The Room-Wide Shot Clock And Choose The Seconds.', 'Grant Time-Bank Chips To Every Seat In One Tap.', 'Every Table Tablet Shows The Shot Clock Right Away.']) },
  { key: 'floor_pa_deck', label: 'Floor Announcement Presets', description: 'One-Tap Preset Announcements Pushed To The TVs And The Public Page.', guide: Object.freeze(['Open Floor Announcements On The TD Clock.', 'Tap A Preset Announcement To Send It.', 'It Shows On The TVs And The Public Page At Once.']) },
  { key: 'keep_apart', label: 'Keep-Apart Seating', description: 'Seat Draws And Table Balancing Avoid Seating Listed Players At The Same Table.', guide: Object.freeze(['On The TD Tables Screen, List The Players Who Must Not Sit Together.', 'Seat Draws And Table Balancing Then Seat Them At Different Tables.', 'If No Other Table Has Room They Can Still End Up Together, So Check The Draw.']) },
  { key: 'color_up_raceoff', label: 'Color-Up Race-Off Assistant', description: 'TDA Rule 24 Race-Off Helper On Dealer Tablets And The TD Color-Up Screen.', guide: Object.freeze(['Open Color-Up On The TD Screen Or On A Dealer Tablet.', 'Choose The Chip Being Retired And The Chip Replacing It.', 'Follow The Race-Off Seat By Seat. No Player Can Be Eliminated In The Race.']) },
  { key: 'exception_radar', label: 'Floor-Vs-Cage Exception Radar', description: 'Live Alerts For Paid-But-Unseated Players And Unpaid Winners On The TD Screens.', guide: Object.freeze(['Open The TD Overview Or TD Reports.', 'The Radar Lists Players Who Paid But Are Not Seated, And Winners Not Yet Paid.', 'Fix Each One At The Cage Or On The Floor Until The List Is Empty.']) },
  { key: 'player_reminders', optIn: true, label: 'Automatic Player Reminders', description: 'App Messages To Registered Players: The Day Before, Before Day 2, And A Thank You After. Off Until You Turn It On.', guide: Object.freeze(['Turn This On And Players Registered With An App Account Are Messaged Automatically.', 'They Hear From You Within 24 Hours Of The Start, 90 Minutes Before Day 2 Resumes And Two Days After The Event.', 'Nothing Is Sent In Quiet Hours, Or To Players Who Turned Notifications Off Or Are Excluded.']) },
]);

export const TOURNAMENT_TOOL_KEYS = Object.freeze(TOURNAMENT_TOOLS.map((t) => t.key));

const OPT_IN = new Set(TOURNAMENT_TOOLS.filter((t) => t.optIn).map((t) => t.key));

/** What a room stores for a tool: only the state that differs from its default. */
export function storedSwitch(key, on) {
  if (OPT_IN.has(key)) return on ? true : null;
  return on ? null : false;
}

/** Keep only known keys that differ from their default: false, or true for an opt-in tool. */
export function normalizeToolSwitches(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of TOURNAMENT_TOOL_KEYS) {
    const stored = OPT_IN.has(key);
    if (raw[key] === stored) out[key] = stored;
  }
  return out;
}

/** ON unless the room switched it off. An opt-in tool is OFF unless switched on. */
export function isToolOn(switches, key) {
  if (OPT_IN.has(key)) return switches?.[key] === true;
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
