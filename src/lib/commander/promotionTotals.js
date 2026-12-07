/**
 * Recomputes a promotion's award counters from its award rows.
 *
 * commander_promotions.total_awarded / total_value_awarded were maintained in
 * two places at once: the award routes added and subtracted in code, and the
 * database trigger promotion_totals_trigger adds on INSERT and again when an
 * award is marked paid. One $250 drawing award recorded and then paid showed
 * "2 Awarded, $500 Total" (QA sweep 2026-12-07). Counting the rows after every
 * award write makes the card match the ledger no matter what ran before it.
 * An award counts until it is voided.
 */
import { noteWrite } from './writeGuard';

export function totalsFromAwards(rows) {
  const live = (Array.isArray(rows) ? rows : []).filter((r) => r && r.status !== 'void');
  const value = live.reduce((s, r) => s + (Number(r.prize_value) || 0), 0);
  return { total_awarded: live.length, total_value_awarded: Math.round(value) };
}

export async function recomputePromotionTotals(supabase, promotionId, label, venueId) {
  const { data: rows, error } = await supabase
    .from('commander_promotion_awards')
    .select('status, prize_value')
    .eq('promotion_id', promotionId);
  if (error) {
    console.error(`[${label}] award totals lookup failed:`, error.message || error);
    return null;
  }
  const totals = totalsFromAwards(rows);
  noteWrite(await supabase
    .from('commander_promotions')
    .update({ ...totals, updated_at: new Date().toISOString() })
    .eq('id', promotionId), `${label}:commander_promotions.update`, { venueId });
  return totals;
}
