/**
 * What follows a membership sale posted by commander_purchase_membership, for
 * the Cashier and for Quick Renew: the referrer's bonus, and the renewal or
 * upgrade on the member event stream. Both are best effort and keyed by the
 * sale, so a replayed sale pays and announces nothing twice.
 */
import { awardReferral } from './loyaltyAwards';
import { emitMemberEvent } from './memberEvents';

export async function afterMembershipSale(db, saved, data) {
  await awardReferral(db, saved.venue_id, data.member_id);
  const type = data.sale_kind === 'renewal' ? 'membership.renewed' : data.sale_kind === 'upgrade' ? 'member.tier_upgraded' : null;
  if (!type || !saved?.id) return;
  await emitMemberEvent(db, {
    venueId: saved.venue_id, type, memberId: data.member_id, subjectId: saved.id, dedupeKey: `${type}:${saved.id}`,
    payload: {
      source: 'plan', plan_name: data.plan_name || null, tier: data.membership?.membership_tier || null,
      amount: Number(saved.amount) || 0, expires_at: data.expires_at || null,
      upgrade_credit: Number(data.upgrade_credit) || 0, promo_discount: Number(data.promo_discount) || 0,
    },
  });
}
