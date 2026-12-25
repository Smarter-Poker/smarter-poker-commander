/** The live board's small print: how long rebuys stay open. Client safe, pure. */
export const LAST_CALL_MINUTES = 10;

/** `closes` is live-today's buy_back_closes. */
export function buyBackClosesText(closes, now = Date.now()) {
  if (!closes?.level) return '';
  const left = Date.parse(closes.closes_at || '') - now;
  if (!Number.isFinite(left)) return `Rebuys Close After Level ${closes.level}`;
  const minutes = Math.max(0, Math.ceil(left / 60000));
  if (minutes === 0) return 'Rebuys Are Closing Now';
  return minutes <= LAST_CALL_MINUTES ? `Last Call: Rebuys Close In ${minutes} Min` : `Rebuys Close In ${minutes} Min`;
}
export const isLastCall = (closes, now = Date.now()) => {
  const left = Date.parse(closes?.closes_at || '') - now;
  return Number.isFinite(left) && left <= LAST_CALL_MINUTES * 60000;
};
