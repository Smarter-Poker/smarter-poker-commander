/**
 * Stripe Events Webhook
 * POST /api/commander/webhooks/stripe/events - Handle Stripe webhook events
 *
 * Security & Reliability Hardening (Round 2A):
 *  - Verifies Stripe cryptographic signature BEFORE any rate limiting
 *  - Bounds raw request body size (1 MB) to prevent memory DoS
 *  - Uses module-level Stripe singleton instead of per-request instantiation
 *  - Deduplicates Stripe `event.id` with bounded TTL cache (recorded only after
 *    successful processing so failed events are retried cleanly)
 *  - Throws on ANY Supabase error -> returns HTTP 500 so Stripe retries
 *    automatically instead of silently dropping paid events as HTTP 200
 *  - Fixes subscription reactivation by updating `commander_subscriptions`
 *    without restricting to active-only statuses
 *  - Sets `Cache-Control: private, no-store`
 */
import Stripe from 'stripe';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';

const MAX_RAW_BODY_BYTES = 1024 * 1024; // 1 MB
const PROCESSED_EVENT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_PROCESSED_EVENTS = 5000;
const processedEvents = new Map();

function hasProcessedEvent(eventId) {
  if (!eventId) return false;
  const ts = processedEvents.get(eventId);
  if (!ts) return false;
  if (Date.now() - ts > PROCESSED_EVENT_TTL_MS) {
    processedEvents.delete(eventId);
    return false;
  }
  return true;
}

function markProcessedEvent(eventId) {
  if (!eventId) return;
  const now = Date.now();
  if (processedEvents.size >= MAX_PROCESSED_EVENTS) {
    for (const [id, ts] of processedEvents.entries()) {
      if (now - ts > PROCESSED_EVENT_TTL_MS) processedEvents.delete(id);
    }
    while (processedEvents.size >= MAX_PROCESSED_EVENTS) {
      const oldest = processedEvents.keys().next().value;
      if (oldest === undefined) break;
      processedEvents.delete(oldest);
    }
  }
  processedEvents.set(eventId, now);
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
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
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

    // Event-ID idempotency: skip already-completed deliveries
    if (hasProcessedEvent(event.id)) {
      return res.status(200).json({ received: true, duplicate: true });
    }

    // Dispatch verified event; ANY DB failure throws -> HTTP 500 so Stripe retries
    try {
      switch (event.type) {
        case 'payment_intent.succeeded':
          await handlePaymentSuccess(event.data.object);
          break;

        case 'payment_intent.payment_failed':
          await handlePaymentFailed(event.data.object);
          break;

        case 'charge.refunded':
          await handleRefund(event.data.object);
          break;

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

        default:
          break;
      }

      markProcessedEvent(event.id);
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

async function handlePaymentSuccess(paymentIntent) {
  const { id, metadata } = paymentIntent;
  if (!metadata?.escrow_id) return;

  const { error } = await getSupabase()
    .from('commander_escrow_transactions')
    .update({
      status: 'held',
      held_at: new Date().toISOString(),
      payment_reference: id,
    })
    .eq('id', metadata.escrow_id)
    .in('status', ['pending', 'failed']);

  if (error) {
    throw error;
  }
}

async function handlePaymentFailed(paymentIntent) {
  const { metadata, last_payment_error } = paymentIntent;
  if (!metadata?.escrow_id) return;

  const { error } = await getSupabase()
    .from('commander_escrow_transactions')
    .update({
      status: 'failed',
      notes: last_payment_error?.message || 'Payment Failed',
    })
    .eq('id', metadata.escrow_id)
    .eq('status', 'pending');

  if (error) {
    throw error;
  }
}

async function handleRefund(charge) {
  const { metadata } = charge;
  if (!metadata?.escrow_id) return;

  const { error } = await getSupabase()
    .from('commander_escrow_transactions')
    .update({
      status: 'refunded',
      refunded_at: new Date().toISOString(),
    })
    .eq('id', metadata.escrow_id)
    .neq('status', 'refunded');

  if (error) {
    throw error;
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
}

async function handleSubscriptionUpdate(subscription) {
  const { id, customer, status, metadata } = subscription;
  if (!metadata?.venue_id) return;

  const tierMap = {
    active: metadata.tier || 'home_game',
    trialing: metadata.tier || 'home_game',
    past_due: metadata.tier || 'home_game',
    canceled: 'free',
    unpaid: 'free',
  };

  const resolvedTier = tierMap[status] || 'free';
  const nowIso = new Date().toISOString();

  // Update poker_venues table
  const { error: venueError } = await getSupabase()
    .from('poker_venues')
    .update({
      commander_tier: resolvedTier,
      commander_enabled: status === 'active' || status === 'trialing',
    })
    .eq('id', metadata.venue_id);

  if (venueError) {
    throw venueError;
  }

  // Update commander_subscriptions WITHOUT restricting to active-only statuses
  // so reactivations from unpaid/incomplete/canceled -> active always apply.
  const subPayload = {
    tier: resolvedTier === 'free' ? metadata.tier || 'home_game' : resolvedTier,
    status,
    updated_at: nowIso,
    ...(id ? { stripe_subscription_id: id } : {}),
    ...(customer ? { stripe_customer_id: customer } : {}),
  };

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
      return;
    }
  }

  // Fallback for initial sync before stripe_subscription_id was recorded
  const { error: subError } = await getSupabase()
    .from('commander_subscriptions')
    .update(subPayload)
    .eq('venue_id', metadata.venue_id);

  if (subError) {
    throw subError;
  }
}

async function handleSubscriptionCancelled(subscription) {
  const { id, metadata } = subscription;
  if (!metadata?.venue_id) return;

  const { error: venueError } = await getSupabase()
    .from('poker_venues')
    .update({
      commander_tier: 'free',
      commander_enabled: false,
    })
    .eq('id', metadata.venue_id);

  if (venueError) {
    throw venueError;
  }

  const cancelPayload = {
    status: 'canceled',
    updated_at: new Date().toISOString(),
  };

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
      return;
    }
  }

  const { error: subError } = await getSupabase()
    .from('commander_subscriptions')
    .update(cancelPayload)
    .eq('venue_id', metadata.venue_id);

  if (subError) {
    throw subError;
  }
}

// Disable default body parser - we need raw body for signature verification
export const config = {
  api: {
    bodyParser: false,
  },
};
