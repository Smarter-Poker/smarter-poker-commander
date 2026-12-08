/**
 * Escrow Refund API
 * POST /api/commander/escrow/[id]/refund - Refund escrowed funds to player
 *
 * Security & Financial Hardening (Round 2A):
 *  - Uses `guardUser` (player/host home-game escrow, not venue staff session)
 *  - Invokes real `stripe.refunds.create()` with idempotency key for
 *    Stripe-backed held escrows instead of faking a DB-only status flip
 *  - Atomic conditional `.eq('status', escrow.status)` update prevents TOCTOU double-refund
 *  - Applies `LIMITS.financial` and sets `Cache-Control: private, no-store`
 */
import Stripe from 'stripe';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('escrow/[id]/refund');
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

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_ID', message: 'Escrow ID Required' },
      });
    }

    try {
      const { reason } = req.body || {};

      // Get escrow transaction
      const { data: escrow, error: escrowError } = await getSupabase()
        .from('commander_escrow_transactions')
        .select(`
          *,
          commander_home_games:home_game_id (id, host_id, status)
        `)
        .eq('id', id)
        .maybeSingle();

      if (escrowError) throw escrowError;
      if (!escrow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Escrow Transaction Not Found' },
        });
      }

      const isHost = String(escrow.commander_home_games?.host_id) === String(user.id);
      const isPlayer = String(escrow.player_id) === String(user.id);
      const gameStatus = escrow.commander_home_games?.status;

      if (!isHost && !isPlayer) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Not Authorized To Refund This Escrow' },
        });
      }

      // Player can only self-refund if game is cancelled
      if (isPlayer && !isHost && gameStatus !== 'cancelled') {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Players Can Only Request Refunds For Cancelled Games' },
        });
      }

      if (escrow.status !== 'held' && escrow.status !== 'pending') {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_STATUS', message: 'Escrow Cannot Be Refunded In Its Current Status' },
        });
      }

      // Issue real Stripe refund for Stripe-backed held escrows
      let stripeRefund = null;
      const isStripeBacked =
        escrow.status === 'held' &&
        (escrow.payment_method === 'stripe' ||
          (typeof escrow.payment_reference === 'string' && escrow.payment_reference.startsWith('pi_')));

      if (isStripeBacked) {
        if (!escrow.payment_reference) {
          return res.status(400).json({
            success: false,
            error: { code: 'MISSING_PAYMENT_REFERENCE', message: 'Missing Stripe Payment Reference For Refund' },
          });
        }
        const stripe = getStripe();
        if (!stripe) {
          return res.status(503).json({
            success: false,
            error: { code: 'PAYMENTS_NOT_CONFIGURED', message: 'Payment Refund Service Is Not Configured' },
          });
        }
        stripeRefund = await stripe.refunds.create(
          {
            payment_intent: escrow.payment_reference,
            reason: 'requested_by_customer',
            metadata: {
              escrow_id: String(escrow.id),
              requested_by: String(user.id),
            },
          },
          { idempotencyKey: `escrow_refund_${escrow.id}` }
        );
      }

      // Atomic conditional update prevents concurrent double-refunds
      const { data: updated, error } = await getSupabase()
        .from('commander_escrow_transactions')
        .update({
          status: 'refunded',
          refunded_at: new Date().toISOString(),
          notes: typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 500) : 'Refund Requested',
        })
        .eq('id', id)
        .eq('status', escrow.status)
        .select()
        .maybeSingle();

      if (error) throw error;
      if (!updated) {
        return res.status(409).json({
          success: false,
          error: { code: 'CONFLICT', message: 'Escrow Already Refunded Or Status Changed' },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          escrow: updated,
          ...(stripeRefund ? { stripe_refund_id: stripeRefund.id } : {}),
        },
      });
    } catch (error) {
      console.warn('Escrow refund error:', error?.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Refund Escrow' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
