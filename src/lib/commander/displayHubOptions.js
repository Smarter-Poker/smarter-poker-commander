/**
 * What the Display Management hub offers for a paired TV, 2026-12-11.
 *
 * The hub listed six modes and five playlist screens; the server
 * (displayRegistration.js) and the TVs (useDisplayHeartbeat.js) know nine.
 * A TV set to Live Table Status, Announcements or Dealer Rotation showed
 * "Auto-Rotate Playlist" in its mode list, because a select whose value
 * matches no option shows its first one, and none of the three could be
 * chosen from the hub. Pure.
 */
import { DISPLAY_MODES as KNOWN_MODES, DISPLAY_SCREENS } from './displayRegistration';

export const DISPLAY_MODE_OPTIONS = [
  { value: 'rotation', label: 'Auto-Rotate Playlist' },
  { value: 'waitlist', label: 'Waitlist Board' },
  { value: 'high_hand', label: 'High Hand Board' },
  { value: 'promotions', label: 'Promotions Board' },
  { value: 'freerolls', label: 'Free Rolls Board' },
  { value: 'live_clock', label: 'Live Tournament Clock (Auto-Follow)' },
  { value: 'clock', label: 'Tournament Clock' },
  { value: 'leaderboard', label: 'Leaderboard' },
  { value: 'tables', label: 'Live Table Status' },
  { value: 'announcements', label: 'Announcements' },
  { value: 'dealers', label: 'Dealer Rotation' },
  { value: 'l_bar', label: 'Sports L-Bar Overlay' },
].filter((m) => KNOWN_MODES.includes(m.value));

export const ROTATION_SCREEN_OPTIONS = [
  { value: 'waitlist', label: 'Waitlist' },
  { value: 'high_hand', label: 'High Hand' },
  { value: 'promotions', label: 'Promotions' },
  { value: 'freerolls', label: 'Free Rolls' },
  { value: 'live_clock', label: 'Live Clock' },
  { value: 'clock', label: 'Clock' },
  { value: 'leaderboard', label: 'Leaderboard' },
  { value: 'tables', label: 'Tables' },
  { value: 'announcements', label: 'Announcements' },
  { value: 'dealers', label: 'Dealers' },
  { value: 'l_bar', label: 'L-Bar' },
].filter((m) => DISPLAY_SCREENS.includes(m.value));

/**
 * The options for one device's mode list. A stored mode the list does not
 * name (a combined screen, say) is added, so the control shows what the TV
 * is doing.
 */
export function displayModeOptions(currentMode) {
  const mode = String(currentMode || '').trim().toLowerCase();
  if (!mode || DISPLAY_MODE_OPTIONS.some((m) => m.value === mode)) return DISPLAY_MODE_OPTIONS;
  const label = mode.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return [...DISPLAY_MODE_OPTIONS, { value: mode, label }];
}

const displayHubOptions = { DISPLAY_MODE_OPTIONS, ROTATION_SCREEN_OPTIONS, displayModeOptions };
export default displayHubOptions;
