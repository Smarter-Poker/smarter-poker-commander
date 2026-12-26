/** Only public image locations, never script/file URLs or embedded credentials. */
export function venueLogoUrl(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || /[\u0000-\u001f\u007f\\]/.test(raw)) return '';
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(raw)) {
    return raw.length <= 410000 ? raw : '';
  }
  if (raw.length > 2000 || raw.startsWith('//')) return '';
  if (raw.startsWith('/')) return raw;
  try {
    const url = new URL(raw);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? raw : '';
  } catch { return ''; }
}

/** Identity is always scoped to this room, including during asynchronous switches. */
export function venueDisplayBrand(venue, venueId) {
  if (!venueId || venue?.id == null || String(venue.id) !== String(venueId)) return { name:'', logo_url:'', custom_logo_url:'' };
  return { name:typeof venue.name === 'string' ? venue.name.trim() : '', logo_url:venueLogoUrl(venue.club_logo_url) || venueLogoUrl(venue.logo_url),
    custom_logo_url:venueLogoUrl(venue.custom_logo_url) };
}
