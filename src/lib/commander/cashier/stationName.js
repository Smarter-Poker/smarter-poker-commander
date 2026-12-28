// @ts-check
/**
 * The cashier station's name on this device (Station Check names it; the
 * cashier page and the drawers show it). One storage key, one reader.
 */
export const STATION_NAME_KEY = 'commander_station_name';

/** The stored name, or '' when none is stored or storage is unavailable. */
export function readStationName() {
  if (typeof window === 'undefined') return '';
  try {
    return String(window.localStorage.getItem(STATION_NAME_KEY) || '').trim();
  } catch {
    return '';
  }
}

/** The name to show for this station: the stored one, else Station 01. */
export const pairedStationName = () => readStationName() || 'Station 01';
