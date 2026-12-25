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

/** The room's one choice, carried to every desk by live-today and useRoomReceiptCopies (2026-12-24). It wins over a computer's own. */
export const ROOM_RECEIPT_COPIES_KEY = 'commander_room_receipt_copies';

export const POS_PRINT_SETTINGS_KEY = 'commander_pos_print_settings';

/** A saved count, or null when none was chosen. One copy was allowed until 2026-12-24 and now means two. */
export function normalizeReceiptCopyCount(value) {
  return Number.isInteger(value) && value >= 1 && value <= FINANCIAL_RECEIPT_COPIES.length
    ? Math.max(MIN_RECEIPT_COPIES, value)
    : null;
}

/** Keeps the room's choice on this computer. Anything else than two or three is ignored. */
export function rememberRoomReceiptCopies(copies, storage) {
  if (copies == null || normalizeReceiptCopyCount(copies) !== copies) return;
  try { (storage ?? globalThis.window?.localStorage)?.setItem(ROOM_RECEIPT_COPIES_KEY, String(copies)); } catch { /* the next answer tries again */ }
}

/** The copies this desk prints: the room's choice, else its own, else two. */
export function resolveConfiguredReceiptCopies(kind, storage) {
  let count = null;
  try {
    const store = storage ?? globalThis.window?.localStorage ?? globalThis.localStorage;
    const settings = JSON.parse(store?.getItem(POS_PRINT_SETTINGS_KEY) ?? '{}');
    count = normalizeReceiptCopyCount(Number(store?.getItem(ROOM_RECEIPT_COPIES_KEY))) ?? normalizeReceiptCopyCount(settings?.receiptCopyCount?.[kind]);
  } catch { /* no saved setting */ }
  return FINANCIAL_RECEIPT_COPIES.slice(0, count ?? MIN_RECEIPT_COPIES);
}
