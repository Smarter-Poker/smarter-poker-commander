/**
 * Stripe Events Webhook
 * POST /api/commander/webhooks/stripe/events - Handle Stripe webhook events
 *
 * Security & Reliability Hardening (Round 2A):
 *  - Verifies Stripe cryptographic signature BEFORE any rate limiting
 *  - Bounds raw request body size (1 MB) to prevent memory DoS
 *  - Uses module-level Stripe singleton instead of per-request instantiation
 *  - Deduplicates Stripe `event.id` in the database (claimed before handling,
 *    marked done only after successful processing so failed events are retried)
 *  - Throws on ANY Supabase error -> returns HTTP 500 so Stripe retries
 *    automatically instead of silently dropping paid events as HTTP 200
 *  - Fixes subscription reactivation by updating `commander_subscriptions`
 *    without restricting to active-only statuses
 *  - Sets `Cache-Control: private, no-store`
 */
import Stripe from 'stripe';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { ensureVenueSocialPage } from '../../../../src/lib/commander/clubAccountLink';
import { invalidateCommanderStaffCache } from '../../../../src/lib/commander/auth';

const MAX_RAW_BODY_BYTES = 1024 * 1024; // 1 MB

/**
 * Event-id idempotency lives in Postgres (2026-12-08, F3.12).
 *
 * It was a Map in this process: a second delivery of the same event that
 * landed on another serverless instance, or arrived after a deploy, ran every
 * handler again. The shared database already has the claim the World Hub's
 * Stripe webhook uses (stripe_webhook_events, claim_stripe_webhook_event,
 * complete_stripe_webhook_event), so no new table is needed:
 *   - claim: one INSERT ... ON CONFLICT DO NOTHING per event id;
 *   - `done`       -> already handled, answer 200 and do nothing;
 *   - `processing` -> another worker holds a live lease, answer 409 so Stripe
 *                     delivers again; a crashed worker's lease expires;
 *   - claim unavailable -> 503, never "treat as new".
 * The id is prefixed: the same Stripe account also delivers to the World Hub
 * endpoint, and one endpoint finishing an event must not make the other skip it.
 */
const EVENT_CLAIM_PREFIX = 'commander:';
const EVENT_LEASE_SECONDS = 60;

async function claimEvent(event) {
  let data, error;
  try {
    ({ data, error } = await getSupabase().rpc('claim_stripe_webhook_event', {
      p_event_id: `${EVENT_CLAIM_PREFIX}${event.id}`,
      p_event_type: event.type,
      p_lease_seconds: EVENT_LEASE_SECONDS,
    }));
  } catch (e) {
    error = e;
  }
  if (error || !data || typeof data.claimed !== 'boolean') {
    console.error('[stripe-webhook] could not claim event', event.id, error?.message || error || 'no answer');
    return { unavailable: true };
  }
  return { claimed: data.claimed, state: data.state };
}

async function completeEvent(event) {
  try {
    const { error } = await getSupabase().rpc('complete_stripe_webhook_event', {
      p_event_id: `${EVENT_CLAIM_PREFIX}${event.id}`,
    });
    if (error) console.error('[stripe-webhook] could not mark event done', event.id, error.message || error);
  } catch (e) {
    console.error('[stripe-webhook] could not mark event done', event.id, e?.message || e);
  }
}

// Helper to read raw body from request stream with a strict byte ceiling
async function getRawBody(req, maxBytes = MAX_RAW_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        aborted = true;
        const err = new Error('Payload Too Large');
        err.statusCode = 413;
        if (typeof req.destroy === 'function') req.destroy();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('webhooks/stripe/events');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

let _stripe = null;
function getStripe() {
  if (!_stripe && process.env.STRIPE_SECRET_KEY) {
    _stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return _stripe;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const sig = req.headers['stripe-signature'];
    const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;
    const stripe = getStripe();

    // SECURITY: Signature verification runs BEFORE any rate limit or mutation.
    if (!endpointSecret || !stripe) {
      console.warn('[stripe-webhook] STRIPE_WEBHOOK_SECRET or STRIPE_SECRET_KEY not configured');
      return res.status(500).json({ error: 'Webhook Secret Not Configured' });
    }
    if (!sig) {
      return res.status(400).json({ error: 'Missing Stripe-Signature Header' });
    }

    let rawBody;
    try {
      rawBody = await getRawBody(req);
    } catch (bodyErr) {
      if (bodyErr?.statusCode === 413) {
        return res.status(413).json({ error: 'Payload Too Large' });
      }
      return res.status(400).json({ error: 'Invalid Request Body' });
    }

    let event;
    try {
      event = stripe.webhooks.constructEvent(rawBody, sig, endpointSecret);
    } catch (err) {
      console.warn('[stripe-webhook] signature verification failed:', err.message);
      return res.status(400).json({ error: 'Webhook Signature Verification Failed' });
    }

    // Event-ID idempotency: one worker per event, across instances and deploys.
    if (!event.id) {
      return res.status(400).json({ error: 'Event Has No Id' });
    }
    const claim = await claimEvent(event);
    if (claim.unavailable) {
      return res.status(503).json({ error: 'Webhook Claim Unavailable' });
    }
    if (!claim.claimed) {
      if (claim.state === 'done') {
        return res.status(200).json({ received: true, duplicate: true });
      }
      return res.status(409).json({ received: false, processing: true });
    }

    // Dispatch verified event; ANY DB failure throws -> HTTP 500 so Stripe retries
    try {
      switch (event.type) {
        case 'checkout.session.completed':
          await handleCheckoutCompleted(event.data.object);
          break;

        case 'customer.subscription.created':
        case 'customer.subscription.updated':
          await handleSubscriptionUpdate(event.data.object);
          break;

        case 'customer.subscription.deleted':
          await handleSubscriptionCancelled(event.data.object);
          break;

        case 'invoice.payment_failed':
          await handleInvoicePaymentFailed(event.data.object);
          break;

        case 'invoice.paid':
        case 'invoice.payment_succeeded':
          await handleInvoicePaid(event.data.object);
          break;

        case 'charge.dispute.created':
        case 'charge.refunded':
          await handleChargeDisputeOrRefund(event.type, event.data.object);
          break;

        default:
          break;
      }

      await completeEvent(event);
      return res.status(200).json({ received: true });
    } catch (error) {
      console.warn('[stripe-webhook] handler failed (returning 500 for Stripe retry):', error?.message || error);
      return res.status(500).json({ error: 'Webhook Handler Failed' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[stripe-webhook] unhandled error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleCheckoutCompleted(session) {
  const { customer, subscription, metadata, mode } = session;
  if (mode !== 'subscription' || !metadata?.venue_id) return;

  const nowIso = new Date().toISOString();
  const updatePayload = {
    stripe_customer_id: customer || null,
    stripe_subscription_id: subscription || null,
    status: 'active',
    past_due_since: null,
    billing_hold_reason: null,
    last_payment_date: nowIso,
    updated_at: nowIso,
  };

  // Scope to the owning subscription row when user_id is present to avoid
  // overwriting historical subscriptions for the same venue.
  let query = getSupabase()
    .from('commander_subscriptions')
    .update(updatePayload)
    .eq('venue_id', metadata.venue_id);

  if (metadata.user_id) {
    query = query.eq('owner_id', metadata.user_id);
  }

  const { error } = await query;
  if (error) {
    throw error;
  }
  invalidateCommanderStaffCache({ userId: metadata.user_id, venueId: metadata.venue_id });
}

async function resolveSubscriptionVenueContext(subscription) {
  const { id, metadata } = subscription || {};
  let venueId = metadata?.venue_id ?? null;
  let tier = metadata?.tier || null;
  let ownerId = metadata?.user_id || null;

  if (!venueId && id) {
    const { data: existingSub, error: lookupErr } = await getSupabase()
      .from('commander_subscriptions')
      .select('venue_id, tier, owner_id')
      .eq('stripe_subscription_id', id)
      .maybeSingle();

    if (lookupErr) {
      throw lookupErr;
    }
    if (existingSub) {
      venueId = existingSub.venue_id ?? null;
      if (!tier && existingSub.tier) tier = existingSub.tier;
      if (!ownerId && existingSub.owner_id) ownerId = existingSub.owner_id;
    }
  }

  if (!venueId && ownerId) {
    const { data: claimedVenue, error: claimedErr } = await getSupabase()
      .from('poker_venues')
      .select('id, commander_tier')
      .eq('claimed_by', ownerId)
      .limit(1)
      .maybeSingle();

    if (claimedErr) {
      throw claimedErr;
    }
    if (claimedVenue) {
      venueId = claimedVenue.id ?? null;
      if (!tier && claimedVenue.commander_tier && claimedVenue.commander_tier !== 'free') {
        tier = claimedVenue.commander_tier;
      }
    }
  }

  if (venueId && !ownerId && !metadata?.venue_id) {
    const { data: venueOwnerRow, error: venueOwnerErr } = await getSupabase()
      .from('poker_venues')
      .select('claimed_by')
      .eq('id', venueId)
      .maybeSingle();

    if (venueOwnerErr) {
      throw venueOwnerErr;
    }
    if (venueOwnerRow?.claimed_by) {
      ownerId = venueOwnerRow.claimed_by;
    }
  }

  return { venueId, tier, ownerId };
}

async function handleSubscriptionUpdate(subscription) {
  const { id, customer, status } = subscription;
  const { venueId, tier: baseTier, ownerId } = await resolveSubscriptionVenueContext(subscription);
  if (!venueId) return;

  const effectivePaidTier = baseTier || 'home_game';
  const tierMap = {
    active: effectivePaidTier,
    trialing: effectivePaidTier,
    past_due: 'free',
    canceled: 'free',
    unpaid: 'free',
  };

  const resolvedTier = tierMap[status] || 'free';
  const nowIso = new Date().toISOString();

  // Update poker_venues table (commander_enabled reflects active/trialing; 72h live-shift grace is evaluated via check-subscription + past_due_since)
  const { error: venueError } = await getSupabase()
    .from('poker_venues')
    .update({
      commander_tier: resolvedTier,
      commander_enabled: status === 'active' || status === 'trialing',
    })
    .eq('id', venueId);

  if (venueError) {
    throw venueError;
  }

  if (status === 'active' || status === 'trialing') {
    try {
      const socialRes = await ensureVenueSocialPage(getSupabase(), { venueId: Number(venueId) });
      if (socialRes && !socialRes.ok && socialRes.error) {
        console.warn('[stripe-webhook] venue social page ensure warning:', socialRes.error.message || socialRes.error);
      }
    } catch (socialErr) {
      console.warn('[stripe-webhook] venue social page ensure warning:', socialErr?.message || socialErr);
    }
  }

  // Coalesce existing past_due_since when entering past_due; clear when active/trialing
  let nextPastDueSince;
  let nextBillingHoldReason;
  if (status === 'active' || status === 'trialing') {
    nextPastDueSince = null;
    nextBillingHoldReason = null;
  } else if (status === 'past_due' || status === 'unpaid') {
    let existingPastDue = null;
    const lookupQuery = id
      ? getSupabase().from('commander_subscriptions').select('past_due_since').eq('stripe_subscription_id', id).maybeSingle()
      : getSupabase().from('commander_subscriptions').select('past_due_since').eq('venue_id', venueId).maybeSingle();
    const { data: existingRow } = await lookupQuery;
    existingPastDue = existingRow?.past_due_since || null;
    nextPastDueSince = existingPastDue || nowIso;
    nextBillingHoldReason = 'subscription_past_due';
  }

  const dbStatus = status === 'unpaid' ? 'past_due' : status;

  // Update commander_subscriptions WITHOUT restricting to active-only statuses
  // so reactivations from unpaid/incomplete/canceled -> active always apply.
  const subPayload = {
    tier: resolvedTier === 'free' ? effectivePaidTier : resolvedTier,
    status: dbStatus,
    updated_at: nowIso,
    ...(nextPastDueSince !== undefined ? { past_due_since: nextPastDueSince } : {}),
    ...(nextBillingHoldReason !== undefined ? { billing_hold_reason: nextBillingHoldReason } : {}),
    ...(id ? { stripe_subscription_id: id } : {}),
    ...(customer ? { stripe_customer_id: customer } : {}),
  };

  const invalidationSelector = ownerId ? { userId: ownerId, venueId } : { venueId };

  if (id) {
    const { data: updatedBySubId, error: bySubIdErr } = await getSupabase()
      .from('commander_subscriptions')
      .update(subPayload)
      .eq('stripe_subscription_id', id)
      .select('id');

    if (bySubIdErr) {
      throw bySubIdErr;
    }
    if (updatedBySubId && updatedBySubId.length > 0) {
      invalidateCommanderStaffCache(invalidationSelector);
      return;
    }
  }

  // Fallback for initial sync before stripe_subscription_id was recorded
  const { error: subError } = await getSupabase()
    .from('commander_subscriptions')
    .update(subPayload)
    .eq('venue_id', venueId);

  if (subError) {
    throw subError;
  }
  invalidateCommanderStaffCache(invalidationSelector);
}

async function handleSubscriptionCancelled(subscription) {
  const { id } = subscription;
  const { venueId, ownerId } = await resolveSubscriptionVenueContext(subscription);
  if (!venueId) return;

  const { error: venueError } = await getSupabase()
    .from('poker_venues')
    .update({
      commander_tier: 'free',
      commander_enabled: false,
    })
    .eq('id', venueId);

  if (venueError) {
    throw venueError;
  }

  const cancelPayload = {
    status: 'canceled',
    updated_at: new Date().toISOString(),
  };

  const invalidationSelector = ownerId ? { userId: ownerId, venueId } : { venueId };

  if (id) {
    const { data: updatedBySubId, error: bySubIdErr } = await getSupabase()
      .from('commander_subscriptions')
      .update(cancelPayload)
      .eq('stripe_subscription_id', id)
      .select('id');

    if (bySubIdErr) {
      throw bySubIdErr;
    }
    if (updatedBySubId && updatedBySubId.length > 0) {
      invalidateCommanderStaffCache(invalidationSelector);
      return;
    }
  }

  const { error: subError } = await getSupabase()
    .from('commander_subscriptions')
    .update(cancelPayload)
    .eq('venue_id', venueId);

  if (subError) {
    throw subError;
  }
  invalidateCommanderStaffCache(invalidationSelector);
}

async function resolveInvoiceSubscriptionRow(invoice) {
  const sb = getSupabase();
  const subId = typeof invoice?.subscription === 'string'
    ? invoice.subscription
    : (invoice?.subscription?.id || null);
  const custId = typeof invoice?.customer === 'string'
    ? invoice.customer
    : (invoice?.customer?.id || null);
  const metaVenueId = invoice?.metadata?.venue_id || invoice?.subscription_details?.metadata?.venue_id || null;

  if (subId) {
    const { data, error } = await sb
      .from('commander_subscriptions')
      .select('id, venue_id, owner_id, past_due_since, status')
      .eq('stripe_subscription_id', subId)
      .maybeSingle();
    if (error) throw error;
    if (data) return data;
  }
  if (metaVenueId) {
    const { data, error } = await sb
      .from('commander_subscriptions')
      .select('id, venue_id, owner_id, past_due_since, status')
      .eq('venue_id', metaVenueId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (data) return data;
  }
  if (custId) {
    const { data, error } = await sb
      .from('commander_subscriptions')
      .select('id, venue_id, owner_id, past_due_since, status')
      .eq('stripe_customer_id', custId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (data) return data;
  }
  return null;
}

async function handleInvoicePaymentFailed(invoice) {
  const existing = await resolveInvoiceSubscriptionRow(invoice);
  if (!existing) return;

  const nowIso = new Date().toISOString();
  const pastDueSince = existing.past_due_since || nowIso;

  const { error } = await getSupabase()
    .from('commander_subscriptions')
    .update({
      status: 'past_due',
      past_due_since: pastDueSince,
      billing_hold_reason: 'invoice_payment_failed',
      updated_at: nowIso,
    })
    .eq('id', existing.id);

  if (error) throw error;
  invalidateCommanderStaffCache(
    existing.owner_id ? { userId: existing.owner_id, venueId: existing.venue_id } : { venueId: existing.venue_id },
  );
}

async function handleInvoicePaid(invoice) {
  const existing = await resolveInvoiceSubscriptionRow(invoice);
  if (!existing) return;

  const nowIso = new Date().toISOString();
  const { error } = await getSupabase()
    .from('commander_subscriptions')
    .update({
      status: 'active',
      past_due_since: null,
      billing_hold_reason: null,
      last_payment_date: nowIso,
      updated_at: nowIso,
    })
    .eq('id', existing.id);

  if (error) throw error;
  if (existing.venue_id) {
    const { error: venueErr } = await getSupabase()
      .from('poker_venues')
      .update({ commander_enabled: true })
      .eq('id', existing.venue_id);
    if (venueErr) throw venueErr;
  }
  invalidateCommanderStaffCache(
    existing.owner_id ? { userId: existing.owner_id, venueId: existing.venue_id } : { venueId: existing.venue_id },
  );
}

async function extractChargeOrDisputeMetadata(obj) {
  const direct = obj?.metadata && typeof obj.metadata === 'object' ? obj.metadata : {};
  const chargeMeta = obj?.charge && typeof obj.charge === 'object' && obj.charge.metadata
    ? obj.charge.metadata
    : {};
  const piMeta = obj?.payment_intent && typeof obj.payment_intent === 'object' && obj.payment_intent.metadata
    ? obj.payment_intent.metadata
    : {};
  const merged = { ...piMeta, ...chargeMeta, ...direct };
  if (merged.member_id || merged.commander_member_id) return merged;

  const stripe = getStripe();
  if (stripe && typeof obj?.charge === 'string') {
    try {
      const ch = await stripe.charges.retrieve(obj.charge);
      if (ch?.metadata && Object.keys(ch.metadata).length > 0) {
        return { ...ch.metadata, ...merged };
      }
    } catch {
      /* non-fatal upstream Stripe metadata lookup */
    }
  }
  if (stripe && typeof obj?.payment_intent === 'string') {
    try {
      const pi = await stripe.paymentIntents.retrieve(obj.payment_intent);
      if (pi?.metadata && Object.keys(pi.metadata).length > 0) {
        return { ...pi.metadata, ...merged };
      }
    } catch {
      /* non-fatal upstream Stripe metadata lookup */
    }
  }
  return merged;
}

async function handleChargeDisputeOrRefund(eventType, obj) {
  const meta = await extractChargeOrDisputeMetadata(obj);
  const memberId = String(meta?.member_id || meta?.commander_member_id || '').trim();
  const rawVenueId = meta?.venue_id ?? meta?.commander_venue_id ?? null;
  const venueId = rawVenueId !== null && rawVenueId !== undefined && rawVenueId !== ''
    ? Number(rawVenueId)
    : null;

  if (!memberId) return;

  const sb = getSupabase();
  const holdReason = eventType === 'charge.dispute.created' ? 'stripe_dispute' : 'stripe_refund';
  const nowIso = new Date().toISOString();

  let updateQuery = sb
    .from('commander_members')
    .update({
      payment_hold: true,
      payment_hold_reason: holdReason,
      membership_status: 'suspended',
      updated_at: nowIso,
    })
    .eq('id', memberId);

  if (Number.isInteger(venueId) && venueId > 0) {
    updateQuery = updateQuery.eq('venue_id', venueId);
  }

  const { data: updatedMembers, error: memberErr } = await updateQuery.select('id, venue_id');
  if (memberErr) throw memberErr;

  const resolvedVenueId = updatedMembers?.[0]?.venue_id ?? (Number.isInteger(venueId) && venueId > 0 ? venueId : null);
  const { error: logErr } = await sb
    .from('commander_system_log')
    .insert({
      venue_id: resolvedVenueId,
      action: eventType === 'charge.dispute.created' ? 'member_payment_hold_dispute' : 'member_payment_hold_refund',
      performed_by_name: 'Stripe Webhook',
      details: {
        event_type: eventType,
        member_id: memberId,
        venue_id: resolvedVenueId,
        payment_hold: true,
        payment_hold_reason: holdReason,
        stripe_object_id: obj?.id || null,
      },
    });
  if (logErr) throw logErr;
}

// Disable default body parser - we need raw body for signature verification
export const config = {
  api: {
    bodyParser: false,
  },
};
