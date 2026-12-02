/**
 * Setup Stripe Products API
 * POST /api/commander/setup-stripe-products
 *
 * Security Hardening (Round 2A):
 *  - Enforces POST-only (no side-effecting Stripe mutations on GET)
 *  - Reads secret from header `x-admin-setup-secret` or POST body (never URL query string)
 *  - Compares secret using `crypto.timingSafeEqual`
 *  - Sets `Cache-Control: private, no-store` and never leaks raw `error.message`/`error.type`
 */
import crypto from 'crypto';
import Stripe from 'stripe';
import { guardManager } from '../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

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

  const expectedSecret = process.env.ADMIN_SETUP_SECRET;
  const suppliedSecret =
    (typeof req.headers['x-admin-setup-secret'] === 'string' && req.headers['x-admin-setup-secret']) ||
    (typeof req.body?.secret === 'string' && req.body.secret) ||
    '';

  if (!secretMatches(suppliedSecret, expectedSecret)) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  if (!stripe) {
    return res.status(503).json({ success: false, error: 'Stripe Is Not Configured On This Server.' });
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

    return res.status(200).json({
      success: true,
      products: results,
      envVars,
      message: 'Add These To Your Environment Configuration',
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Stripe setup error:', error?.message || error);
    return res.status(500).json({
      success: false,
      error: 'Failed To Configure Stripe Products',
    });
  }
}
