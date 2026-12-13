export const DEFAULT_RECEIPT_LOGO_URL = '/images/club-commander-logo.jpg';

export function configuredReceiptLogo(url) {
  const value = typeof url === 'string' ? url.trim() : '';
  return /^(https?:\/\/|\/(?!\/)|data:image\/)/i.test(value) ? value : DEFAULT_RECEIPT_LOGO_URL;
}
