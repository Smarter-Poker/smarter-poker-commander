// Review records freeze the actual rendered copy order after an uncertain send.
export const PREPARED_PRINT_COPY = 'prepared_print_copy';

export function makePrintDeliveryReview(copies, sent, uncertain, role) {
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
      state: index < sent ? 'sent' : (index === sent && uncertain ? 'unknown' : 'unsent'),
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
