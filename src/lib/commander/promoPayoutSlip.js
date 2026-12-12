/**
 * Client-side helpers for promotion payout idempotency keys, dual-custody 409
 * detection, and local 80mm thermal payout voucher printing.
 */
import { buildActionReceiptsHtml, printHtml } from './receiptTemplates';

export function makeIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isDualCustodyRequired(res, json) {
  if (!res || res.status !== 409) return false;
  const code = json?.code || json?.error?.code || '';
  return code === 'DUAL_CUSTODY_REQUIRED';
}

export function extractDualCustodyThreshold(json) {
  const raw = json?.threshold ?? json?.data?.threshold ?? json?.error?.threshold;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : 600;
}

export function printPromoPayoutSlip({
  title = 'Promotion Payout Slip',
  playerName = 'Player',
  amount = 0,
  tableNumber = null,
  prizeDescription = '',
  approverName = '',
  venueName = 'Poker Room',
} = {}) {
  const numAmount = Number(amount) || 0;
  const lines = [];
  if (prizeDescription) {
    lines.push({ label: 'Promotion:', value: String(prizeDescription) });
  }
  if (tableNumber !== null && tableNumber !== undefined && tableNumber !== '') {
    lines.push({ label: 'Table:', value: `Table ${tableNumber}` });
  }
  if (approverName) {
    lines.push({ label: 'Dual-Custody Approver:', value: String(approverName) });
  }
  lines.push({ label: 'Winner Signature:', value: '____________________' });

  const html = buildActionReceiptsHtml(
    [
      {
        actionType: 'payout',
        tournamentName: venueName || 'Poker Room',
        playerName: playerName || 'Player',
        amount: numAmount,
        lines,
        timestamp: new Date().toISOString(),
      },
    ],
    { title }
  );
  return printHtml(html, { title });
}
