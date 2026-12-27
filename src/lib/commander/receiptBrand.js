import { JAQK_INK } from './jaqkReceiptInk';

// Some older jobs have the directory logo rather than the room's configured
// print artwork. Prefer the room identity, including on offline reprints.
export function receiptArtwork(url, name, venueId) {
  const jaqk = venueId != null && String(venueId) !== ''
    ? String(venueId) === '1996'
    : /^club jaqk$/i.test(String(name || '').trim());
  if (jaqk || (venueId == null && /^(?:https:\/\/commander\.smarter\.poker)?\/images\/commander\/kiosk\/club-jaqk\.webp$/i.test(url || ''))) return JAQK_INK;
  return url;
}

export const DEFAULT_RECEIPT_LOGO_URL = '/images/club-commander-logo.jpg';

export function configuredReceiptLogo(url) {
  const value = typeof url === 'string' ? url.trim() : '';
  return /^(https?:\/\/|\/(?!\/)|data:image\/)/i.test(value) ? value : DEFAULT_RECEIPT_LOGO_URL;
}
