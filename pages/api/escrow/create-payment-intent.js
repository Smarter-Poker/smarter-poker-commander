/**
 * Escrow Payment Intent API
 * POST /api/commander/escrow/create-payment-intent
 * Creates a Stripe payment intent for escrow deposit
 *
 * Security & Financial Hardening (Round 2A):
 *  - Uses `guardUser` (player home-game escrow, not venue staff session)
 *  - NEVER trusts client-supplied `req.body.amount`; charges the authoritative
 *    DB `escrow.amount` and rejects any mismatched client amount
 *  - Uses module-level Stripe singleton and checks `{ error }` on every query
 *  - Applies `LIMITS.financial`, sets `Cache-Control: private, no-store`, and
 *    never leaks raw Stripe/DB `error.message` in HTTP 500 responses
 */
import Stripe from 'stripe';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('escrow/create-payment-intent');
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
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.financial)) return;

    const user = await guardUser(req, res);
    if (!user) return;

    const stripe = getStripe();
    if (!stripe) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'PAYMENTS_NOT_CONFIGURED',
          message: 'Payment Processing Is Not Yet Configured. Please Contact Support.',
          fallback: 'cash',
        },
      });
    }

    try {
      const { escrow_id, amount: clientAmount } = req.body || {};

      if (!escrow_id) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_FIELDS', message: 'Escrow ID Required' },
        });
      }

      // Verify escrow transaction exists and belongs to user
      const { data: escrow, error: escrowError } = await getSupabase()
        .from('commander_escrow_transactions')
        .select('*, commander_home_games!inner(id, title, host_id)')
        .eq('id', escrow_id)
        .eq('player_id', user.id)
        .eq('status', 'pending')
        .maybeSingle();

      if (escrowError) throw escrowError;
      if (!escrow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Escrow Transaction Not Found Or Not Pending' },
        });
      }

      // Enforce authoritative DB escrow.amount (never trust client-supplied price)
      const authoritativeAmount = Number(escrow.amount);
      if (!Number.isFinite(authoritativeAmount) || authoritativeAmount <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_AMOUNT', message: 'Escrow Amount Is Invalid' },
        });
      }

      if (clientAmount !== undefined && clientAmount !== null) {
        const parsedClient = Number(clientAmount);
        if (!Number.isFinite(parsedClient) || Math.abs(parsedClient - authoritativeAmount) > 0.005) {
          return res.status(400).json({
            success: false,
            error: { code: 'AMOUNT_MISMATCH', message: 'Payment Amount Does Not Match Escrow Amount' },
          });
        }
      }

      const amountCents = Math.round(authoritativeAmount * 100);
      if (amountCents < 50) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_AMOUNT', message: 'Minimum Card Payment Amount Not Met' },
        });
      }

      // Get or create Stripe customer
      let customerId;
      const { data: profile, error: profileError } = await getSupabase()
        .from('profiles')
        .select('stripe_customer_id, email, username')
        .eq('id', user.id)
        .maybeSingle();

      if (profileError) throw profileError;

      if (profile?.stripe_customer_id) {
        customerId = profile.stripe_customer_id;
      } else {
        const customer = await stripe.customers.create({
          email: profile?.email || user.email,
          metadata: {
            smarter_poker_id: user.id,
            username: profile?.username || '',
          },
        });
        customerId = customer.id;

        const { error: saveCustErr } = await getSupabase()
          .from('profiles')
          .update({ stripe_customer_id: customerId })
          .eq('id', user.id);

        if (saveCustErr) {
          console.warn('[escrow/create-payment-intent] failed to save stripe_customer_id:', saveCustErr.message);
        }
      }

      // Create payment intent strictly using authoritative DB amount
      const paymentIntent = await stripe.paymentIntents.create({
        amount: amountCents,
        currency: 'usd',
        customer: customerId,
        metadata: {
          escrow_id: String(escrow.id),
          home_game_id: String(escrow.home_game_id),
          player_id: String(user.id),
          type: 'commander_escrow',
        },
        description: `Escrow deposit for home game: ${escrow.commander_home_games?.title || 'Poker Game'}`,
        automatic_payment_methods: {
          enabled: true,
        },
      });

      const { error: updateErr } = await getSupabase()
        .from('commander_escrow_transactions')
        .update({
          payment_reference: paymentIntent.id,
          payment_method: 'stripe',
        })
        .eq('id', escrow.id)
        .eq('player_id', user.id)
        .eq('status', 'pending');

      if (updateErr) throw updateErr;

      return res.status(200).json({
        success: true,
        data: {
          client_secret: paymentIntent.client_secret,
          payment_intent_id: paymentIntent.id,
          amount: authoritativeAmount,
        },
      });
    } catch (error) {
      console.warn('Payment intent error:', error?.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'PAYMENT_ERROR', message: 'Failed To Create Payment' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
