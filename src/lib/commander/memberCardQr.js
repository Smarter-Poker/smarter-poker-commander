/**
 * Resolve the scannable QR code payload for printing a member card.
 * MUST return `qr_code` (preferred, e.g. CMD-...) or `member_number`.
 * NEVER falls back to `member.id` (UUID), which is unscannable by ScanMemberModal
 * and `/api/commander/members/scan`.
 *
 * Its own module since 2026-12-11 so the player's waitlist status page does
 * not load the whole cashier helper set (about 2.9 kB gzip) for this one
 * function. cashierUtils.js re-exports it.
 */
export function getMemberCardQrPayload(member) {
  if (!member || typeof member !== 'object') return null;
  const qr = typeof member.qr_code === 'string' ? member.qr_code.trim() : '';
  if (qr) return qr;
  const num = typeof member.member_number === 'string' ? member.member_number.trim() : '';
  if (num) return num;
  return null;
}
