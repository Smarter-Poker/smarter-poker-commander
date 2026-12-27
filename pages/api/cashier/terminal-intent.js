/**
 * Stripe Terminal Physical Tap-to-Pay Connection Token & PaymentIntent API (P2-30)
 * POST /api/commander/cashier/terminal-intent
 *
 * Fail-closed `503 STRIPE_TERMINAL_NOT_CONFIGURED` when `STRIPE_SECRET_KEY` is absent.
 * Actions:
 *   - `connection_token`: mints a short-lived `stripe.terminal.connectionTokens.create()` secret
 *   - `create_payment_intent`: creates a `card_present` PaymentIntent (`capture_method: 'automatic'`)
 *     scoped to the staff member's verified `venue_id`.
 */
import Stripe from 'stripe';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { CASHIER_ROLES, MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAudit } from '../../../src/lib/commander/audit';

const TERMINAL_ROLES = [...new Set([...MANAGER_ROLES, ...CASHIER_ROLES])];
const ALLOWED_PURPOSES = Object.freeze([
  'membership',
  'time_purchase',
  'tournament_fee',
  'fb_tab',
  'merchandise',
  'cage_sale',
]);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/terminal-intent');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

let _stripeOverride = null;
export function __setStripeTerminalClientForTests(mockClient) {
  _stripeOverride = mockClient || null;
}

function getStripeTerminalClient() {
  if (_stripeOverride) return _stripeOverride;
  const secretKey = String(process.env.STRIPE_SECRET_KEY || '').trim();
  if (!secretKey) return null;
  return new Stripe(secretKey);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, TERMINAL_ROLES, 'Card Terminal Payments')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Card Terminal')) return;

    const stripe = getStripeTerminalClient();
    if (!stripe) {
      return res.status(503).json({
        success: false,
        code: 'STRIPE_TERMINAL_NOT_CONFIGURED',
        error: {
          code: 'STRIPE_TERMINAL_NOT_CONFIGURED',
          message: 'Stripe Terminal Is Not Configured On This Server',
        },
      });
    }

    const action = String(body.action || '').trim().toLowerCase();

    if (action === 'connection_token') {
      const tokenParams = {};
      if (typeof body.location_id === 'string' && /^tml_[A-Za-z0-9]+$/.test(body.location_id.trim())) {
        tokenParams.location = body.location_id.trim();
      }
      const connectionToken = await stripe.terminal.connectionTokens.create(tokenParams);
      return res.status(200).json({
        success: true,
        data: {
          secret: connectionToken.secret,
          venue_id: venueId,
        },
      });
    }

    if (action === 'create_payment_intent') {
      const rawCents = body.amount_cents !== undefined
        ? Math.round(Number(body.amount_cents))
        : Math.round((Number(body.amount) || 0) * 100);

      if (!Number.isInteger(rawCents) || rawCents < 50 || rawCents > 5_000_000) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_AMOUNT',
            message: 'Terminal Payment Amount Must Be Between $0.50 And $50,000.00',
          },
        });
      }

      const rawPurpose = String(body.purpose || 'cage_sale').trim().toLowerCase();
      const purpose = ALLOWED_PURPOSES.includes(rawPurpose) ? rawPurpose : 'cage_sale';
      const description = body.description
        ? String(body.description).trim().slice(0, 200)
        : `Club Commander ${purpose.replace(/_/g, ' ')}`;

      const intent = await stripe.paymentIntents.create({
        amount: rawCents,
        currency: 'usd',
        payment_method_types: ['card_present'],
        capture_method: 'automatic',
        description,
        metadata: {
          venue_id: String(venueId),
          staff_id: String(staff.id || ''),
          purpose,
          member_id: body.member_id ? String(body.member_id).trim().slice(0, 64) : '',
        },
      });

      try {
        await logAudit({
          venueId,
          staffId: staff.id || null,
          userId: staff.user_id || staff.linked_user_id || null,
          actorType: 'staff',
          action: 'stripe_terminal_intent_created',
          actionCategory: 'cashier',
          targetType: 'stripe_payment_intent',
          targetId: intent.id,
          changes: {
            amount_cents: rawCents,
            purpose,
            status: intent.status,
          },
          req,
        });
      } catch { /* non-fatal in isolated mocks without DB */ }

      return res.status(201).json({
        success: true,
        data: {
          payment_intent_id: intent.id,
          client_secret: intent.client_secret,
          amount_cents: intent.amount,
          currency: intent.currency,
          status: intent.status,
          purpose,
        },
      });
    }

    return res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_ACTION',
        message: 'Action Must Be connection_token Or create_payment_intent',
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.warn('[cashier/terminal-intent] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Process Stripe Terminal Request' },
      });
    }
  }
}
