// A configured count replaces the legacy dual-copy setting for this station.
export const FINANCIAL_RECEIPT_COPIES = Object.freeze([
  'CUSTOMER COPY',
  'DEALER COPY',
  'CASINO COPY',
]);

export const POS_PRINT_SETTINGS_KEY = 'commander_pos_print_settings';

export function normalizeReceiptCopyCount(value) {
  return Number.isInteger(value) && value >= 1 && value <= FINANCIAL_RECEIPT_COPIES.length
    ? value
    : null;
}

export function resolveConfiguredReceiptCopies(kind, legacyCopies, storage) {
  try {
    const settings = JSON.parse((storage ?? globalThis.window?.localStorage ?? globalThis.localStorage)?.getItem(POS_PRINT_SETTINGS_KEY) ?? '{}');
    const count = normalizeReceiptCopyCount(settings?.receiptCopyCount?.[kind]);
    return count ? FINANCIAL_RECEIPT_COPIES.slice(0, count) : legacyCopies;
  } catch {
    return legacyCopies;
  }
}
