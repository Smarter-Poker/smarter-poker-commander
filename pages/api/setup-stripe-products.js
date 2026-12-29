// @ts-check
/**
 * Setup Stripe Products API
 * POST /api/commander/setup-stripe-products
 *
 * Security Hardening (Round 2A + Phase 11 P11-05):
 *  - Enforces POST-only (no side-effecting Stripe mutations on GET)
 *  - Restricted strictly to Owner / Super-Admin staff roles (`['owner', 'admin']`)
 *  - Reads secret from header `x-admin-setup-secret` or POST body
 *  - Compares secret using `crypto.timingSafeEqual`
 *  - Logs immutable `logAudit` record on catalog provisioning
 *  - Sets `Cache-Control: private, no-store` and never leaks raw error internals
 */
import crypto from 'crypto';
import Stripe from 'stripe';
import { guardManager } from '../../src/lib/commander/auth';
import { denyUnlessRole } from '../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { logAudit } from '../../src/lib/commander/audit';

export const STRIPE_PROVISIONER_ROLES = Object.freeze(['owner', 'admin']);

function getStripeClient() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || !String(key).trim()) return null;
  return new Stripe(String(key).trim());
}

const PRODUCTS = [
  {
    tier: 'home_game',
    name: 'Club Commander Home Game',
    description: 'Up to 5 tables, 3 staff accounts, 100 SMS/month',
    price: 9900,
  },
  {
    tier: 'charity',
    name: 'Club Commander Charity',
    description: 'Up to 15 tables, 10 staff accounts, 500 SMS/month, full operations suite',
    price: 19900,
  },
  {
    tier: 'club',
    name: 'Club Commander Club',
    description: 'Unlimited tables, staff, SMS. Paid memberships, time billing, priority support',
    price: 39900,
  },
];

function secretMatches(supplied, expected) {
  if (typeof supplied !== 'string' || typeof expected !== 'string') return false;
  if (!supplied || !expected) return false;
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  if (!applyRateLimit(req, res, LIMITS.auth)) return;

  const staff = await guardManager(req, res);
  if (!staff) return;
  if (denyUnlessRole(res, staff, STRIPE_PROVISIONER_ROLES, 'Stripe Subscription Catalog Provisioner')) {
    return;
  }

  const expectedSecret = process.env.ADMIN_SETUP_SECRET;
  if (!expectedSecret || !String(expectedSecret).trim()) {
    return res.status(503).json({
      success: false,
      code: 'ADMIN_SETUP_SECRET_UNCONFIGURED',
      error: 'Admin Setup Secret Is Not Configured On This Server.',
    });
  }

  const suppliedSecret =
    (typeof req.headers['x-admin-setup-secret'] === 'string' && req.headers['x-admin-setup-secret']) ||
    (typeof req.body?.secret === 'string' && req.body.secret) ||
    '';

  if (!secretMatches(suppliedSecret, expectedSecret)) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  const stripe = getStripeClient();
  if (!stripe) {
    await logAudit({
      venueId: Number(staff.venue_id) || null,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'provision_stripe_catalog_unconfigured',
      actionCategory: 'admin',
      targetType: 'stripe_catalog',
      targetId: 'commander_subscription_tiers',
      status: 'warning',
      req,
    });
    return res.status(503).json({
      success: false,
      code: 'STRIPE_UNCONFIGURED',
      error: 'Stripe Is Not Configured On This Server.',
    });
  }

  try {
    const results = [];

    for (const productData of PRODUCTS) {
      const existingProducts = await stripe.products.search({
        query: `metadata['tier']:'${productData.tier}'`,
      });

      let product;
      if (existingProducts.data.length > 0) {
        product = existingProducts.data[0];
      } else {
        product = await stripe.products.create({
          name: productData.name,
          description: productData.description,
          metadata: {
            tier: productData.tier,
          },
        });
      }

      const existingPrices = await stripe.prices.list({
        product: product.id,
        active: true,
      });

      const matchingPrice = existingPrices.data.find(
        (p) => p.unit_amount === productData.price && p.recurring?.interval === 'month'
      );

      let price;
      if (matchingPrice) {
        price = matchingPrice;
      } else {
        price = await stripe.prices.create({
          product: product.id,
          unit_amount: productData.price,
          currency: 'usd',
          recurring: {
            interval: 'month',
          },
          metadata: {
            tier: productData.tier,
          },
        });
      }

      results.push({
        tier: productData.tier,
        productId: product.id,
        priceId: price.id,
        amount: productData.price / 100,
      });
    }

    const envVars = results.map((r) => `STRIPE_${r.tier.toUpperCase()}_PRICE_ID=${r.priceId}`);

    await logAudit({
      venueId: Number(staff.venue_id) || null,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'provision_stripe_subscription_catalog',
      actionCategory: 'admin',
      targetType: 'stripe_products',
      targetId: results.map((r) => r.tier).join(','),
      changes: {
        tiers_provisioned: results.map((r) => ({
          tier: r.tier,
          product_id: r.productId,
          price_id: r.priceId,
          amount_usd: r.amount,
        })),
      },
      req,
    });

    return res.status(200).json({
      success: true,
      products: results,
      envVars,
      message: 'Add These To Your Environment Configuration',
    });
  } catch (/** @type {any} */ error) {
    try { reportApiError(error, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Stripe setup error:', error?.message || error);
    return res.status(500).json({
      success: false,
      error: 'Failed To Configure Stripe Products',
    });
  }
}
