// Review records freeze the actual rendered copy order after an uncertain send.
export const PREPARED_PRINT_COPY = 'prepared_print_copy';

export function isManualCashSeatJob(job) {
  if (job?.tournament_id) return false;
  const receipts = job?.payload?.receipts;
  if (!Array.isArray(receipts) || receipts.length === 0) return false;
  return receipts.every((receipt) => ['cash_seat', 'seat_transfer'].includes(receipt?.receipt_kind)) ||
    (job.job_type === 'seat_change' && receipts.every((receipt) => !receipt?.tournament_name && !receipt?.tournamentName));
}

export function getPrintJobRole(job) {
  const kind = job?.payload?.receipts?.[0]?.receipt_kind;
  if (job?.payload?.tournament_bust_payout) return 'tournament';
  if (kind === PREPARED_PRINT_COPY) return job.payload.print_role;
  if (job?.job_type === 'buyin') return 'tournament';
  if (kind === 'cashier_receipt' || kind === 'w2g') return 'cage';
  if (job?.job_type === 'seat_change' || job?.job_type === 'table_break' || job?.job_type === 'addon' || job?.job_type === 'rebuy' || kind === 'cash_seat') return 'floor';
  return '';
}

export const PRINT_CLAIM_TIMEOUT_MS = 5 * 60 * 1000;

export function isExpiredPrintClaim(job, now = Date.now()) {
  return job?.status === 'printing' && Date.parse(job.claimed_at || job.created_at) <= now - PRINT_CLAIM_TIMEOUT_MS;
}

export function makePrintDeliveryReview(copies, sent, uncertain, role, allUnknown = false) {
  if (!Array.isArray(copies) || copies.length === 0 || copies.length > 1500 ||
      !Number.isInteger(sent) || sent < 0 || sent >= copies.length ||
      typeof uncertain !== 'boolean' || (sent === 0 && !uncertain) ||
      copies.some((copy) => !copy || typeof copy !== 'object' ||
        typeof copy.title !== 'string' || !Array.isArray(copy.lines)) ||
      new TextEncoder().encode(JSON.stringify(copies)).length > 1500000) return null;

  return {
    role: ['cage', 'tournament', 'floor'].includes(role) ? role : '',
    copies: copies.map((receipt, index) => ({
      receipt,
      state: allUnknown ? 'unknown' : (index < sent ? 'sent' : (index === sent && uncertain ? 'unknown' : 'unsent')),
    })),
  };
}

export function getRecoverablePrintCopy(review, index, confirmedMissing) {
  if (!Number.isInteger(index) || index < 0) return null;
  const copy = review?.copies?.[index];
  if (!copy?.receipt || (copy.state !== 'unsent' && !(copy.state === 'unknown' && confirmedMissing === true))) return null;
  return {
    ...copy.receipt,
    receipt_kind: PREPARED_PRINT_COPY,
    isReprint: copy.state === 'unknown' || Boolean(copy.receipt.isReprint),
  };
}
