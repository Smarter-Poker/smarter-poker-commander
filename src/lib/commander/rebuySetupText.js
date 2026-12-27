/**
 * What a busted player will pay, in words, while the event is being set up
 * (2026-12-24). Most events had Rebuys off, so the Cashier's Rebuy key charged the
 * whole buy-in and nobody had seen that coming. Same rules as liveTournaments.js.
 */
import { rebuyPrice } from './rebuyPrice';
import { hasKnockoutPrize } from './liveTournaments';

const dollars = (n) => `$${(Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const until = (level) => (Number(level) > 0 ? ` Through Level ${Number(level)}` : '');

export function rebuySetupText(t) {
  const full = dollars((Number(t.buyin_amount) || 0) + (Number(t.buyin_fee) || 0));
  const canReenter = t.allows_reentry !== false && (t.late_registration_levels == null || Number(t.late_registration_levels) > 0);
  const reentry = canReenter ? `A Busted Player Comes Back As A New ${full} Entry${until(t.late_registration_levels)}.` : 'A Busted Player Cannot Come Back.';
  if (hasKnockoutPrize(t)) return `${t.allows_rebuys ? 'Bounty Tournaments Do Not Sell Rebuys. ' : ''}${reentry}`;
  if (!t.allows_rebuys) return `Rebuys Are Off. ${reentry}`;
  if ((t.rebuy_end_level != null && !(Number(t.rebuy_end_level) > 0)) || t.max_rebuys === 0) return `Rebuys Are On But Nobody Can Take One: Set A Level And A Limit Above Zero. ${reentry}`;
  const each = t.max_rebuys == null ? 'No Limit Per Player' : `${t.max_rebuys} Per Player`;
  const chips = Number(t.rebuy_chips) || Number(t.starting_chips) || 0;
  const after = canReenter ? ` Once Rebuys Are Used Or Closed, A New Entry Costs ${full}${until(t.late_registration_levels)}.` : '';
  return `Rebuy ${dollars(rebuyPrice(t))} For ${chips.toLocaleString('en-US')} Chips${until(t.rebuy_end_level)}, ${each}.${after}`;
}
