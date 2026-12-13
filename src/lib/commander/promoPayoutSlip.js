import { readActiveReceiptVenueBrand } from './receiptVenueBrand';
/**
 * Client-side helpers for promotion payout idempotency keys, dual-custody 409
 * detection, and local 80mm thermal payout voucher printing with signed QR
 * verification payloads.
 */
import {
  autoPrintReceipt,
  buildActionReceiptsHtml,
  resolveReceiptVerificationUrl,
} from './receiptTemplates';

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

export function buildPromoPayoutSlip({
  title = 'Promotion Payout Slip',
  playerName = 'Player',
  amount = 0,
  tableNumber = null,
  prizeDescription = '',
  promotionName = '',
  description = '',
  referenceId = '',
  paidAt,
  isReprint = false,
  approverName = '',
  approverMethod = '',
  paidBy = '',
  venueName = 'Poker Room',
  venueLogoUrl,
  verificationToken = '',
  verificationUrl = '',
  verificationQrDataUrl = '',
} = {}) {
  const numAmount = Number(amount) || 0;
  const lines = [];
  const promotion = prizeDescription || promotionName;
  if (promotion) lines.push({ label: 'Promotion:', value: String(promotion) });
  if (description) lines.push({ label: 'Details:', value: String(description) });
  if (referenceId) lines.push({ label: 'Reference:', value: String(referenceId) });
  if (tableNumber !== null && tableNumber !== undefined && tableNumber !== '') {
    lines.push({ label: 'Table:', value: `Table ${tableNumber}` });
  }
  if (paidBy) lines.push({ label: 'Paid By:', value: String(paidBy) });
  if (approverName) lines.push({
    label: approverMethod === 'pin' ? 'PIN Authorized By:' : 'Dual-Custody Approver:',
    value: String(approverName),
  });
  lines.push({ label: 'Winner Signature:', value: '____________________' });

  const verifyUrl = resolveReceiptVerificationUrl({
    verification_token: verificationToken,
    verification_url: verificationUrl,
  });

  const timestamp = paidAt || new Date().toISOString();
  const html = buildActionReceiptsHtml(
    [
      {
        actionType: 'payout',
        venueName: venueName,
        venueLogoUrl: venueLogoUrl,
        receipt_label: title,
        playerName: playerName || 'Player',
        amount: numAmount,
        lines,
        timestamp,
        ...(verificationToken ? { verification_token: verificationToken } : {}),
        ...(verifyUrl ? { verification_url: verifyUrl } : {}),
        ...(verificationQrDataUrl ? { verification_qr_data_url: verificationQrDataUrl } : {}),
      },
    ],
    { title }
  );
  const thermalLines = [
    ...(paidAt ? [{ label: 'Paid At', value: paidAt }] : []),
    { label: 'Player', value: String(playerName || 'Player') },
    ...(numAmount > 0 ? [{ label: 'Payout', value: `$${numAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` }] : []),
    ...lines.map((l) => ({
      label: String(l.label || '').replace(/:\s*$/, ''),
      value: String(l.value || ''),
    })),
  ];
  return {
    html,
    title,
    role: 'cage',
    openDrawer: false,
    thermalReceipts: [
      {
        isReprint,
        venueName: venueName,
        venueLogoUrl: venueLogoUrl,
        title: String(title || 'PROMOTION PAYOUT SLIP').toUpperCase(),
        lines: thermalLines,
        ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: 'Scan To Verify Receipt', verification_url: verifyUrl } : {}),
        footer: 'WINNER COPY',
        cut: true,
      },
    ],
  };
}

export async function printPromoPayoutSlip(options = {}) {
  const brand = await readActiveReceiptVenueBrand(options.venueId);
  return autoPrintReceipt({
    ...buildPromoPayoutSlip({
      ...options,
      isReprint: true,
      venueName: brand.venueName || options.venueName,
      venueLogoUrl: brand.venueLogoUrl,
    }),
    isReprint: true,
  });
}
