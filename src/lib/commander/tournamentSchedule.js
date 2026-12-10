import { businessDateKey, zonedParts } from './businessDate';

export function venueLocalStart(value, zone) {
  const p = zonedParts(value, zone);
  if (!p) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${businessDateKey(value, zone)}T${pad(p.hour)}:${pad(p.minute)}`;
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
