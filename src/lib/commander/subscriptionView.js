/**
 * What a staff sign-in may carry of the room's subscription row (CMD-H,
 * 2026-12-10 route audit).
 *
 * check-subscription and my-commander-accounts sign a staff member in and send
 * the room's subscription back; the client stores it in localStorage as
 * `commander_subscription` on whatever device signed in (floor tablets, the
 * cage terminal). For a non-owner that row carried the room's billing name,
 * billing address, billing email, Stripe customer, subscription and payment
 * method ids and payment history. The client reads only the tier, the dates,
 * the venue and the venue id from it.
 *
 * The owner path keeps the whole row: it is the owner's own billing record.
 */
export const BILLING_FIELDS = Object.freeze([
  'stripe_customer_id',
  'stripe_subscription_id',
  'stripe_payment_method_id',
  'billing_email',
  'billing_name',
  'billing_address',
  'monthly_price',
  'last_payment_date',
  'last_payment_amount',
  'next_billing_date',
  'cancel_reason',
]);

/** The subscription as a non-owner staff member's device may hold it. Pure. */
export function staffSubscriptionView(subscription) {
  if (!subscription || typeof subscription !== 'object') return subscription;
  const out = { ...subscription };
  for (const field of BILLING_FIELDS) delete out[field];
  return out;
}
