/** Display-only identity. The current staff session remains the venue authority. */
export function venueKey(value) {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
    ? String(value).trim()
    : '';
}

/** A cached venue or settings profile may name only the venue it belongs to. */
export function scopedVenueName(venueId, venue) {
  const key = venueKey(venueId);
  if (!key || venueKey(venue?.id) !== key || typeof venue?.name !== 'string') return '';
  return venue.name.trim();
}
