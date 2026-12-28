// @ts-check
const DESK_RECEIPT_TIME = /^Desk Redemption v2: \+(\d+)m Time Credit \| Voucher: VCH-[A-Z0-9-]+(?: \||$)/;
const LEGACY_DESK_TIME = /^Voucher: VCH-[A-Z0-9-]+ \| \+(\d+)m Time Credit(?: \||$)/;
const KIOSK_TIME = /^Voucher: KV-[A-Z0-9-]+ \| Channel: Kiosk \| \+(\d+)m Time Credit(?: \||$)/;

function minutesInHeader(notes, pattern) {
  const match = pattern.exec(String(notes || ''));
  const minutes = match ? Number(match[1]) : null;
  return Number.isSafeInteger(minutes) ? minutes : null;
}

// This version marker was absent before the application wrote it as the
// first segment. User-provided desk notes always follow the voucher.
export function savedDeskRedemptionTimeMinutes(notes) {
  return minutesInHeader(notes, DESK_RECEIPT_TIME);
}

// Kiosk cash-time redemptions always write the positive credit after their
// two fixed server fields, before any caller-provided notes.
export function savedKioskRedemptionTimeMinutes(notes) {
  return minutesInHeader(notes, KIOSK_TIME);
}

// For reversals, support legacy cash-time rows whose fixed server-owned
// slots and operation reason identify the originating producer. Other rows
// provide no reliable evidence for a balance change.
export function reversibleRedemptionTimeMinutes(logEntry) {
  const issuedMinutes = savedDeskRedemptionTimeMinutes(logEntry.notes);
  if (issuedMinutes !== null) return issuedMinutes;
  if (/^Redeemed: Cash Time(?: - |$)/.test(logEntry.reason || '')) {
    return minutesInHeader(logEntry.notes, LEGACY_DESK_TIME);
  }
  if (logEntry.authorized_by === 'Kiosk Self-Service' &&
      /^Kiosk Self-Service: /.test(logEntry.reason || '')) {
    return savedKioskRedemptionTimeMinutes(logEntry.notes);
  }
  return null;
}
