import { addDaysToKey, businessDateKey, isDateKey, isValidTimeZone, zonedParts, zonedTimeToDate } from './businessDate';

export function venueLocalStart(value, zone) {
  if (!value) return '';
  const p = zonedParts(value, zone);
  if (!p) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${businessDateKey(value, zone)}T${pad(p.hour)}:${pad(p.minute)}`;
}

// A datetime-local value is a wall clock, so resolve it in the venue's zone.
export function parseVenueLocalStart(value, zone, existingValue) {
  const match = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(value || '');
  if (!match || !isDateKey(match[1]) || !isValidTimeZone(zone)) return null;
  // Preserve the original instant if no wall-time edit was made, including
  // the second occurrence of a time repeated when daylight saving ends.
  if (existingValue && venueLocalStart(existingValue, zone) === value) return new Date(existingValue);
  const date = zonedTimeToDate(match[1], zone, Number(match[2]), Number(match[3]));
  return date && venueLocalStart(date, zone) === value ? date : null;
}

export function nextVenueLocalStart(value, zone) {
  if (!isValidTimeZone(zone)) return '';
  const [day, time] = (venueLocalStart(value, zone) || venueLocalStart(new Date(), zone)).split('T');
  const targetDay = addDaysToKey(day, 7);
  return targetDay ? `${targetDay}T${time}` : '';
}

export function tournamentStartLabel(value, venueZone, localZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  if (!value || !Number.isFinite(Date.parse(value)) || !venueZone) return '';
  const d = new Date(value);
  const format = (timeZone, includeDate) => d.toLocaleString('en-US', {
    timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    ...(includeDate ? { month: 'short', day: 'numeric' } : {}),
  });
  const venue = format(venueZone, false);
  if (venueZone === localZone) return venue;
  return `${venue} venue · ${format(localZone, businessDateKey(value, venueZone) !== businessDateKey(value, localZone))} local`;
}
