/**
 * How many copies of a receipt print, and what each one is called (owner,
 * 2026-12-24): never fewer than two, the player's and the dealer's, and the
 * cashier / casino copy when the desk asks for three.
 */
export const FINANCIAL_RECEIPT_COPIES = Object.freeze([
  'PLAYER COPY',
  'DEALER COPY',
  'CASHIER / CASINO COPY',
]);
export const MIN_RECEIPT_COPIES = 2;

export const POS_PRINT_SETTINGS_KEY = 'commander_pos_print_settings';

/** A saved count, or null when none was chosen. One copy was allowed until 2026-12-24 and now means two. */
export function normalizeReceiptCopyCount(value) {
  return Number.isInteger(value) && value >= 1 && value <= FINANCIAL_RECEIPT_COPIES.length
    ? Math.max(MIN_RECEIPT_COPIES, value)
    : null;
}

/** The copies this desk prints: its own setting, and two until one is chosen. */
export function resolveConfiguredReceiptCopies(kind, storage) {
  let count = null;
  try {
    const settings = JSON.parse((storage ?? globalThis.window?.localStorage ?? globalThis.localStorage)?.getItem(POS_PRINT_SETTINGS_KEY) ?? '{}');
    count = normalizeReceiptCopyCount(settings?.receiptCopyCount?.[kind]);
  } catch { /* no saved setting */ }
  return FINANCIAL_RECEIPT_COPIES.slice(0, count ?? MIN_RECEIPT_COPIES);
}
