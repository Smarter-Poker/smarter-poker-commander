/**
 * /api/billing - a room's plan. Owners and managers can see it; only the
 * owner can start a plan or open Stripe's billing page.
 *
 *   GET                                   -> the room's plan, price and status
 *   POST { action: 'checkout', tier }     -> Stripe Checkout URL ($1 first month
 *                                            if the room never had a paid plan)
 *   POST { action: 'confirm', session_id } -> records a finished Checkout
 *   POST { action: 'portal' }             -> Stripe billing page URL
 *
 * Commander holds no Stripe key: src/lib/commander/billingRelay.js asks the
 * World Hub. The webhook hand-over (pages/api/internal/billing-event.js) keeps
 * the row current afterwards; 'confirm' only makes the page right at once.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { callBilling } from '../../../src/lib/commander/billingRelay';
import { applySubscription } from '../../../src/lib/commander/billingState';
import { TIERS, normalizeTier, COMMANDER_FIRST_MONTH_PRICE, tierIsFree } from '../../../src/lib/commander/tierConfig';

// The plans Stripe charges for. Home Game is free, so it never reaches a checkout.
const PLANS = ['charity', 'club'];

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function loadRoom(sb, venueId) {
  const [{ data: venue, error: vErr }, { data: subs, error: sErr }] = await Promise.all([
    sb.from('poker_venues').select('id, name, email, commander_tier').eq('id', venueId).maybeSingle(),
    sb.from('commander_subscriptions')
      .select('tier, status, stripe_customer_id, stripe_subscription_id, monthly_price, billing_email, next_billing_date, last_payment_date, last_payment_amount, canceled_at, cancel_reason, updated_at')
      .eq('venue_id', venueId)
      .order('updated_at', { ascending: false })
      .limit(5),
  ]);
  if (vErr) throw vErr;
  if (sErr) throw sErr;
  const sub = (subs || []).find((s) => s.stripe_subscription_id) || (subs || [])[0] || null;
  return { venue, sub };
}

function describe(venue, sub) {
  const tier = normalizeTier(sub?.tier || venue?.commander_tier);
  const paid = Boolean(sub?.stripe_subscription_id);
  const free = !paid && Boolean(sub) && tierIsFree(sub.tier) && sub.status !== 'canceled';
  return {
    tier,
    plan_name: TIERS[tier]?.name || tier,
    plan_price: TIERS[tier]?.price ?? null,
    plans: PLANS.map((t) => ({ tier: t, name: TIERS[t].name, price: TIERS[t].price })),
    first_month_price: COMMANDER_FIRST_MONTH_PRICE,
    first_month_available: !paid,
    has_paid_plan: paid,
    is_free: free,
    status: paid ? sub.status : free ? 'active' : 'no_plan',
    monthly_price: paid && sub.monthly_price != null ? Number(sub.monthly_price) : null,
    next_billing_date: paid ? sub.next_billing_date : null,
    last_payment_date: sub?.last_payment_date || null,
    last_payment_amount: sub?.last_payment_amount != null ? Number(sub.last_payment_amount) : null,
    ends_at_period_end: Boolean(paid && sub.cancel_reason && sub.status !== 'canceled'),
    can_manage: Boolean(sub?.stripe_customer_id),
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method === 'POST' && !applyRateLimit(req, res, LIMITS.write)) return;
  // 2026-12-10 (CMD-J): reads had no rate limit.
  if (req.method === 'GET' && !applyRateLimit(req, res, LIMITS.read)) return;
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  }
  const staff = await guardManager(req, res);
  if (!staff) return;
  const sb = admin();
  if (!sb) return res.status(503).json({ success: false, error: { code: 'NOT_CONFIGURED', message: 'Database Not Configured' } });

  try {
    const venueId = Number(staff.venue_id);
    const { venue, sub } = await loadRoom(sb, venueId);
    if (!venue) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Room Not Found' } });

    if (req.method === 'GET') {
      const payload = { success: true, data: describe(venue, sub) };
      return res.status(200).json(payload);
    }

    const action = req.body?.action;
    // Starting or changing what the room pays is the owner's call.
    if ((action === 'checkout' || action === 'portal') && staff.role !== 'owner') {
      return res.status(403).json({ success: false, error: { code: 'OWNER_ONLY', message: 'Only The Room Owner Can Change The Plan Or Payment' } });
    }
    if (action === 'checkout') {
      const tier = String(req.body?.tier || '');
      if (!PLANS.includes(tier)) return res.status(400).json({ success: false, error: { code: 'BAD_PLAN', message: 'Choose A Plan' } });
      if (sub?.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(sub.status)) {
        return res.status(409).json({ success: false, error: { code: 'ALREADY_SUBSCRIBED', message: 'This Room Already Has A Plan. Use Manage Billing To Change It.' } });
      }
      const out = await callBilling({
        action: 'checkout',
        venue_id: venueId,
        tier,
        email: sub?.billing_email || venue.email || undefined,
        customer_id: sub?.stripe_customer_id || undefined,
        first_month: !sub?.stripe_subscription_id,
      });
      if (!out.ok) return res.status(502).json({ success: false, error: { code: 'BILLING_UNAVAILABLE', message: out.error } });
      const payload = { success: true, data: { url: out.url } };
      return res.status(200).json(payload);
    }

    if (action === 'confirm') {
      const out = await callBilling({ action: 'session', session_id: String(req.body?.session_id || '') });
      if (!out.ok) return res.status(502).json({ success: false, error: { code: 'BILLING_UNAVAILABLE', message: out.error } });
      const s = out.session;
      // A session for another room is refused: the room comes from the staff session.
      if (Number(s?.venue_id) !== venueId) return res.status(403).json({ success: false, error: { code: 'WRONG_ROOM', message: 'This Payment Belongs To Another Room' } });
      if (s.subscription) {
        const applied = await applySubscription(sb, venueId, s.subscription, s.email ? { billing_email: s.email } : {});
        if (!applied.ok) throw new Error(applied.error);
      }
      const fresh = await loadRoom(sb, venueId);
      const payload = { success: true, data: { ...describe(fresh.venue, fresh.sub), checkout_status: s.session_status, payment_status: s.payment_status } };
      return res.status(200).json(payload);
    }

    if (action === 'portal') {
      if (!sub?.stripe_customer_id) return res.status(400).json({ success: false, error: { code: 'NO_PLAN', message: 'Start A Plan First' } });
      const out = await callBilling({ action: 'portal', customer_id: sub.stripe_customer_id });
      if (!out.ok) return res.status(502).json({ success: false, error: { code: 'BILLING_UNAVAILABLE', message: out.error } });
      const payload = { success: true, data: { url: out.url } };
      return res.status(200).json(payload);
    }

    return res.status(400).json({ success: false, error: { code: 'BAD_ACTION', message: 'Unknown Action' } });
  } catch (err) {
    console.warn('[billing] error:', err?.message || err);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Billing Could Not Be Loaded' } });
  }
}
