export const SEAT_SLIP_HASH_KEY = '#seat-slip=';
export const SEAT_SLIP_REFERENCE_PATTERN = /^s1\.([A-Za-z0-9_-]{1,280})\.([A-Za-z0-9_-]{43})$/;

export function seatSlipReferenceFromHash(hash) {
  if (typeof hash !== 'string' || !hash.startsWith(SEAT_SLIP_HASH_KEY)) return '';
  const candidate = hash.slice(SEAT_SLIP_HASH_KEY.length);
  return SEAT_SLIP_REFERENCE_PATTERN.test(candidate) ? candidate : '';
}
