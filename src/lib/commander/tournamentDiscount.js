/**
 * Paid Membership Plan Tournament Fee Discount Helper (Phase 6)
 *
 * Applies an active paid membership plan's `tournament_discount_pct` strictly
 * to the tournament HOUSE FEE (`buyin_fee`) — NEVER reducing the player prize
 * pool (`buyin_amount`).
 */

export function computeTournamentFeeDiscount(buyinFee, discountPct) {
  const fee = Math.max(0, Number(buyinFee) || 0);
  const pct = Math.min(100, Math.max(0, Number(discountPct) || 0));
  if (fee <= 0 || pct <= 0) {
    return {
      applied_tournament_discount_pct: 0,
      applied_tournament_discount_amount: 0,
      discounted_fee: Math.round(fee * 100) / 100,
    };
  }
  const discountAmount = Math.round(((fee * pct) / 100 + Number.EPSILON) * 100) / 100;
  const discountedFee = Math.max(0, Math.round(((fee - discountAmount) + Number.EPSILON) * 100) / 100);
  return {
    applied_tournament_discount_pct: pct,
    applied_tournament_discount_amount: discountAmount,
    discounted_fee: discountedFee,
  };
}

export async function resolveMemberTournamentDiscount(sb, { venueId, playerId, memberId, buyinFee }) {
  if (!sb || !venueId || (!playerId && !memberId) || !(Number(buyinFee) > 0)) {
    return computeTournamentFeeDiscount(buyinFee, 0);
  }
  try {
    let q = sb
      .from('commander_members')
      .select('id, membership_tier, membership_status, membership_expires')
      .eq('venue_id', Number(venueId));
    q = memberId ? q.eq('id', memberId) : q.eq('user_id', playerId);
    const { data: member, error: mErr } = await q.maybeSingle();
    if (mErr || !member || !member.membership_tier) return computeTournamentFeeDiscount(buyinFee, 0);
    if (String(member.membership_status || '').toLowerCase() !== 'active') return computeTournamentFeeDiscount(buyinFee, 0);
    if (member.membership_expires && Date.parse(member.membership_expires) <= Date.now()) {
      return computeTournamentFeeDiscount(buyinFee, 0);
    }
    const { data: plans, error: pErr } = await sb
      .from('commander_membership_plans')
      .select('tier, tournament_discount_pct')
      .eq('venue_id', Number(venueId))
      .eq('is_active', true);
    if (pErr) return computeTournamentFeeDiscount(buyinFee, 0);
    const tierLower = String(member.membership_tier).toLowerCase();
    const matched = (plans || []).find((p) => String(p?.tier || '').toLowerCase() === tierLower);
    return computeTournamentFeeDiscount(buyinFee, matched?.tournament_discount_pct || 0);
  } catch {
    return computeTournamentFeeDiscount(buyinFee, 0);
  }
}
