/**
 * The retry key of one rebuy or add-on, the same on every screen (2026-12-24).
 *
 * The key is made from the entry and how many rebuys it already has, so a second
 * press, a reload or a second desk recording the same rebuy sends the same key and
 * the server answers with the first charge. It used to be made fresh on each press
 * (the TD scan bar), kept only in memory (the cashier) or not sent at all (the
 * table and dealer tablets), and each of those could charge a player twice after a
 * lost answer. Every caller must hold the entry's real rebuy_count.
 */
/**
 * @param {'rebuy' | 'addon' | string} kind
 * @param {{ entry_id?: string | number, id?: string | number, rebuy_count?: number } | null | undefined} entry
 * @returns {string}
 */
export function tournamentChargeKey(kind, entry) {
  const entryId = entry?.entry_id || entry?.id;
  if (!entryId) throw new Error('tournamentChargeKey: entry id required');
  if (kind === 'addon') return `addon-${entryId}`;
  if (kind !== 'rebuy') throw new Error(`tournamentChargeKey: unknown kind ${kind}`);
  return `rebuy-${entryId}-${Math.max(0, Number(entry?.rebuy_count) || 0)}`;
}

/**
 * The whole request body of a rebuy or add-on: its key and how it was paid.
 * @param {'rebuy' | 'addon' | string} kind
 * @param {{ entry_id?: string | number, id?: string | number, rebuy_count?: number } | null | undefined} entry
 * @param {string} [paymentMethod]
 * @returns {{ idempotency_key: string, payment_method: string }}
 */
export function tournamentChargeBody(kind, entry, paymentMethod) {
  return { idempotency_key: tournamentChargeKey(kind, entry), payment_method: paymentMethod || 'cash' };
}
