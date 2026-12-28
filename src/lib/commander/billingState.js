// @ts-check
/**
 * How Stripe's word about a room's plan is written into
 * commander_subscriptions. One place, used by the billing page (after
 * Checkout) and by the hub's webhook hand-over (pages/api/internal/billing-event.js).
 *
 * The table only allows trialing / active / past_due / canceled / paused, so
 * Stripe's other states are folded in: a subscription waiting on its first
 * payment, or one Stripe gave up retrying, needs payment (past_due); one that
 * never got started is canceled.
 */
import { invalidateCommanderStaffCache } from './auth';

const STATUS = {
  active: 'active',
  trialing: 'trialing',
  past_due: 'past_due',
  unpaid: 'past_due',
  incomplete: 'past_due',
  incomplete_expired: 'canceled',
  canceled: 'canceled',
  paused: 'paused',
};

const TIERS = new Set(['home_game', 'charity', 'club']);

export function commanderStatusFor(stripeStatus) {
  return STATUS[String(stripeStatus || '')] || null;
}

/** The row changes a Stripe subscription summary means. Pure. */
export function subscriptionPatch(sub) {
  if (!sub || !sub.id) return null;
  const status = commanderStatusFor(sub.status);
  if (!status) return null;
  const patch = {
    status,
    stripe_subscription_id: sub.id,
    updated_at: new Date().toISOString(),
  };
  if (sub.customer_id) patch.stripe_customer_id = sub.customer_id;
  if (TIERS.has(sub.tier)) patch.tier = sub.tier;
  if (Number.isFinite(sub.cents)) patch.monthly_price = sub.cents / 100;
  if (sub.current_period_end) patch.next_billing_date = sub.current_period_end;
  if (status === 'canceled') {
    patch.canceled_at = sub.canceled_at || new Date().toISOString();
  } else if (sub.cancel_at_period_end) {
    patch.cancel_reason = 'Set To End At The Close Of The Paid Month';
  } else {
    patch.canceled_at = null;
    patch.cancel_reason = null;
  }
  // A paid plan is not a trial: the old 14-day / beta trial date no longer applies.
  if (status === 'active') patch.trial_ends_at = null;
  return patch;
}

/** Room owner to put on a new subscription row: the venue's claimant or its owner staff login. */
async function ownerFor(sb, venueId) {
  const { data: v, error: venueErr } = await sb
    .from('poker_venues')
    .select('claimed_by')
    .eq('id', venueId)
    .maybeSingle();
  if (venueErr) {
    console.error('[billingState] Venue owner lookup error:', venueErr.message || venueErr);
    return { owner: null, error: venueErr.message || 'Failed To Look Up Venue Owner' };
  }
  if (v?.claimed_by) return { owner: v.claimed_by, error: null };
  const { data: s, error: staffErr } = await sb
    .from('commander_staff')
    .select('linked_user_id, user_id')
    .eq('venue_id', venueId)
    .eq('role', 'owner')
    .limit(1)
    .maybeSingle();
  if (staffErr) {
    console.error('[billingState] Staff owner lookup error:', staffErr.message || staffErr);
    return { owner: null, error: staffErr.message || 'Failed To Look Up Owner Staff Account' };
  }
  return { owner: s?.linked_user_id || s?.user_id || null, error: null };
}

/**
 * Write a Stripe subscription onto the room's subscription row(s). Rows are
 * matched by venue; a room without one gets one. Returns { ok, status } or
 * { ok: false, error }. Never touches another room: the venue comes from the
 * metadata Commander itself put on the Checkout Session.
 */
export async function applySubscription(sb, venueId, sub, extra = {}) {
  const id = Number(venueId);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: 'No Room On This Subscription' };
  const patch = subscriptionPatch(sub);
  if (!patch) return { ok: false, error: 'Unknown Subscription State' };
  Object.assign(patch, extra);

  const { data: rows, error } = await sb.from('commander_subscriptions').select('id, stripe_subscription_id').eq('venue_id', id).limit(10);
  if (error) return { ok: false, error: error.message };
  // A different, newer Stripe subscription for the same room wins; an event
  // about an older one that was replaced never overwrites it.
  const current = (rows || []).find((r) => r.stripe_subscription_id);
  if (current && current.stripe_subscription_id !== sub.id && patch.status === 'canceled') {
    return { ok: true, status: 'ignored_old_subscription' };
  }
  if (rows && rows.length) {
    const { error: upErr } = await sb.from('commander_subscriptions').update(patch).eq('venue_id', id);
    if (upErr) return { ok: false, error: upErr.message };
    invalidateCommanderStaffCache({ venueId: id });
    return { ok: true, status: patch.status };
  }
  const { owner, error: ownerErr } = await ownerFor(sb, id);
  if (ownerErr) return { ok: false, error: ownerErr };
  if (!owner) return { ok: false, error: 'Room Has No Owner Account' };
  const { error: insErr } = await sb.from('commander_subscriptions').insert({ venue_id: id, owner_id: owner, ...patch });
  if (insErr) return { ok: false, error: insErr.message };
  invalidateCommanderStaffCache({ userId: owner, venueId: id });
  return { ok: true, status: patch.status };
}

/** An invoice was paid or failed. */
export async function applyInvoice(sb, venueId, invoice, type) {
  const id = Number(venueId);
  if (!Number.isInteger(id) || id <= 0 || !invoice) return { ok: false, error: 'No Room On This Invoice' };
  /** @type {Record<string, any>} */
  let patch;
  if (type === 'invoice.payment_succeeded' || type === 'invoice.paid') {
    patch = {
      last_payment_date: invoice.paid_at || new Date().toISOString(),
      last_payment_amount: Number.isFinite(invoice.amount_paid_cents) ? invoice.amount_paid_cents / 100 : null,
      status: 'active',
    };
  } else if (type === 'invoice.payment_failed') {
    patch = { status: 'past_due' };
  } else {
    return { ok: true, status: 'ignored' };
  }
  patch.updated_at = new Date().toISOString();
  let q = sb.from('commander_subscriptions').update(patch).eq('venue_id', id);
  if (invoice.subscription_id) q = q.eq('stripe_subscription_id', invoice.subscription_id);
  const { error } = await q;
  if (error) return { ok: false, error: error.message };
  invalidateCommanderStaffCache({ venueId: id });
  return { ok: true, status: patch.status };
}
