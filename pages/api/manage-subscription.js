/**
 * Subscription Management & Billing Portal API
 * POST /api/commander/manage-subscription
 *
 * Security Hardening (Round 2A):
 *  - Validates `returnUrl` against explicit allowlisted / same-origin hosts
 *    (eliminates Stripe billing portal / checkout open redirect)
 *  - Safely appends `session_id={CHECKOUT_SESSION_ID}` even if returnUrl has `?`
 *  - Enforces `.eq('is_active', true)` on `commander_staff` billing permission lookup
 *  - Checks `{ error }` on all Supabase queries and sets `Cache-Control: private, no-store`
 */
import Stripe from 'stripe';
import { createClient } from '../../src/lib/supabaseServerClient';
import { getUser, verifyStaffSession } from '../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { isClubJaqkDemoEmail, isClubJaqkDemoStaff } from '../../src/lib/commander/clubJaqkDemo24x7';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('manage-subscription');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

const TIER_PRICES = {
  home_game: { priceId: process.env.STRIPE_HOME_GAME_PRICE_ID || 'price_home_game' },
  charity: { priceId: process.env.STRIPE_CHARITY_PRICE_ID || 'price_charity' },
  club: { priceId: process.env.STRIPE_CLUB_PRICE_ID || 'price_club' },
};

const ALLOWED_RETURN_HOSTS = new Set([
  'smarter.poker',
  'www.smarter.poker',
  'commander.smarter.poker',
]);

function getBaseAppUrl(req) {
  const configured = process.env.NEXT_PUBLIC_APP_URL;
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // fall through
    }
  }
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const hostName = hostHeader.split(':')[0].toLowerCase();
  if (ALLOWED_RETURN_HOSTS.has(hostName)) {
    return `https://${hostHeader}`;
  }
  return 'https://commander.smarter.poker';
}

function sanitizeReturnUrl(rawReturnUrl, req) {
  const baseOrigin = getBaseAppUrl(req);
  const defaultUrl = `${baseOrigin}/commander/settings?billing=1`;
  if (!rawReturnUrl) return { ok: true, url: defaultUrl };
  if (typeof rawReturnUrl !== 'string') return { ok: false, url: defaultUrl };

  const trimmed = rawReturnUrl.trim();
  if (!trimmed) return { ok: true, url: defaultUrl };

  // Reject protocol-relative URLs or backslashes
  if (trimmed.startsWith('//') || trimmed.includes('\\')) {
    return { ok: false, url: defaultUrl };
  }

  // Relative same-origin path
  if (trimmed.startsWith('/')) {
    return { ok: true, url: `${baseOrigin}${trimmed}` };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, url: defaultUrl };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, url: defaultUrl };
  }

  const allowedOrigins = new Set([baseOrigin]);
  const hostname = parsed.hostname.toLowerCase();
  const isAllowedHost =
    ALLOWED_RETURN_HOSTS.has(hostname) ||
    allowedOrigins.has(parsed.origin) ||
    (process.env.NODE_ENV !== 'production' && (hostname === 'localhost' || hostname === '127.0.0.1'));

  if (!isAllowedHost) {
    return { ok: false, url: defaultUrl };
  }

  return { ok: true, url: parsed.toString() };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const authReq = await verifyStaffSession(req);
    if (!authReq.error && isClubJaqkDemoStaff(authReq.staff)) {
      return res.status(403).json({
        error: 'Billing Portal Is Disabled In Club JAQK Sample Mode',
        demo_protected: true,
      });
    }
    if (req.headers?.authorization) {
      const bearerUser = await getUser(req, res);
      if (bearerUser && isClubJaqkDemoEmail(bearerUser.email)) {
        return res.status(403).json({
          error: 'Billing Portal Is Disabled In Club JAQK Sample Mode',
          demo_protected: true,
        });
      }
    }

    if (!stripe) {
      return res.status(503).json({ error: 'Stripe Is Not Configured On This Server.' });
    }

    if (authReq.error) {
      return res.status(authReq.error.status || 401).json({ error: authReq.error.message });
    }
    if (!['owner', 'manager', 'admin'].includes(authReq.staff.role)) {
      return res.status(403).json({ error: 'Owner Or Manager Role Required To Manage Billing.' });
    }

    const venue_id = authReq.staff.venue_id;
    const user_id = authReq.staff.linked_user_id || authReq.staff.user_id || authReq.staff.id;

    const returnCheck = sanitizeReturnUrl(req.body?.returnUrl, req);
    if (!returnCheck.ok) {
      return res.status(400).json({ error: 'Invalid Return URL' });
    }
    const returnUrl = returnCheck.url;

    // 1. Fetch Commander Subscription for this venue
    const { data: sub, error: subError } = await getSupabase()
      .from('commander_subscriptions')
      .select('stripe_customer_id, tier, status, owner_id')
      .eq('venue_id', venue_id)
      .maybeSingle();

    if (subError) {
      console.warn('[manage-subscription] subscription lookup error:', subError.message);
      return res.status(500).json({ error: 'Failed To Load Subscription Details.' });
    }

    if (!sub) {
      return res.status(404).json({ error: 'Commander Subscription Not Found For This Venue.' });
    }

    // Ensure only the billing owner (or an ACTIVE staff member with billing permission)
    // can manage the subscription.
    // 2026-12-10 (security leftovers): a venue `admin` skipped this check, so
    // an admin staff row opened the owner's Stripe billing portal without
    // manage_billing. billing/index.js allows the owner only; here the billing
    // owner, an owner staff row or an explicit manage_billing grant decide,
    // for every role.
    if (String(sub.owner_id) !== String(user_id)) {
      const uid = String(user_id);
      const [byUser, byLinked] = await Promise.all([
        getSupabase()
          .from('commander_staff')
          .select('permissions, role')
          .eq('venue_id', venue_id)
          .eq('user_id', uid)
          .eq('is_active', true)
          .limit(1)
          .maybeSingle(),
        getSupabase()
          .from('commander_staff')
          .select('permissions, role')
          .eq('venue_id', venue_id)
          .eq('linked_user_id', uid)
          .eq('is_active', true)
          .limit(1)
          .maybeSingle(),
      ]);

      if (byUser.error || byLinked.error) {
        console.warn('[manage-subscription] staff permission lookup error:', (byUser.error || byLinked.error).message);
        return res.status(500).json({ error: 'Failed To Verify Billing Permissions.' });
      }

      const staffRow = byUser.data || byLinked.data;
      const perms = staffRow?.permissions || {};
      if (staffRow?.role !== 'owner' && perms.manage_billing !== true && perms.all !== true) {
        return res.status(403).json({ error: 'Billing Owner Or Authorized Staff Required.' });
      }
    }

    // 2. Scenario A: Customer already exists in Stripe -> Create Customer Portal Session
    if (sub.stripe_customer_id) {
      try {
        const portalSession = await stripe.billingPortal.sessions.create({
          customer: sub.stripe_customer_id,
          return_url: returnUrl,
        });
        return res.status(200).json({ url: portalSession.url });
      } catch (err) {
        console.warn('Failed to create billing portal:', err?.message || err);
        return res.status(500).json({ error: 'Failed To Access Billing Portal.' });
      }
    }

    // 3. Scenario B: Customer does NOT exist in Stripe yet -> Create Checkout Session
    const priceId = TIER_PRICES[sub.tier]?.priceId;
    if (!priceId || ['price_home_game', 'price_charity', 'price_club'].includes(priceId)) {
      return res.status(500).json({ error: 'Invalid Or Missing Stripe Price ID Configuration.' });
    }

    const queryJoiner = returnUrl.includes('?') ? '&' : '?';
    const successUrl = `${returnUrl}${queryJoiner}session_id={CHECKOUT_SESSION_ID}`;

    try {
      const checkoutSession = await stripe.checkout.sessions.create({
        mode: 'subscription',
        payment_method_types: ['card'],
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: successUrl,
        cancel_url: returnUrl,
        metadata: {
          venue_id: String(venue_id),
          tier: sub.tier,
          user_id: String(user_id),
        },
        subscription_data: {
          metadata: {
            venue_id: String(venue_id),
            tier: sub.tier,
          },
        },
      });

      return res.status(200).json({ url: checkoutSession.url });
    } catch (err) {
      console.warn('Failed to create checkout session:', err?.message || err);
      return res.status(500).json({ error: 'Failed To Create Payment Session.' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[Billing API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ error: 'Internal Server Error' });
  }
}
