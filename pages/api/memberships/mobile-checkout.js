/**
 * Player Mobile Self-Serve Membership Renewal & Prorated Upgrade Checkout API
 * POST /api/commander/memberships/mobile-checkout
 *
 * Actions:
 *   - `quote`: returns active paid membership plans for the club and a server-authoritative
 *     quote (`commander_membership_quote`) for a selected `plan_id` (including prorated
 *     upgrade credit, grandfathered rate, household duo discount, or promo code).
 *   - `create_checkout`: computes authoritative quote server-side, creates a Stripe
 *     Checkout Session via World Hub's `/api/internal/commander-billing` relay
 *     (`action: 'member_plan_checkout'`), and returns `{ url, session_id, operation_id, quote }`.
 *   - `confirm`: verifies a returned Stripe `session_id` via World Hub's billing relay
 *     (`action: 'member_plan_session'`) and idempotently fulfills it via
 *     `commander_fulfill_mobile_membership_checkout`.
 *
 * Auth: Player-authenticated via ONE of:
 *   1. Tamper-evident HMAC digital pass token (`pass_token` / `t`),
 *   2. Card QR secret (`CMD-<venue_id>-<code>`), or
 *   3. Verified linked Smarter.Poker user session (`getUser(req)`).
 * Never accepts bare member numbers or phone numbers.
 */
import { randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { getUser } from '../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseScanPayload, escapeIlikeExact } from '../../../src/lib/commander/memberQrLookup';
import { lookupPublicMemberPass } from '../../../src/lib/commander/publicMemberPassLookup';
import { callBilling } from '../../../src/lib/commander/billingRelay';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';
import {
  checkPlayerSelfExclusion,
  evaluateMemberExclusionRecord,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';

function isPurchasablePaidPlan(plan) {
  if (!plan || typeof plan !== 'object') return false;
  const prices = [plan.price_daily, plan.price_weekly, plan.price_monthly, plan.price_yearly].map(
    (v) => Number(v) || 0
  );
  return prices.some((p) => p >= 0.5);
}

const CARD_QR = /^CMD-(\d{1,10})-([A-Za-z0-9]{6,64})$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STRIPE_SESSION_RE = /^cs_(test_|live_)?[A-Za-z0-9_]{8,120}$/;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('memberships/mobile-checkout');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function resolveAuthenticatedMember(db, req, body) {
  const rawPassToken = typeof body.pass_token === 'string' && body.pass_token.trim()
    ? body.pass_token.trim()
    : (typeof body.t === 'string' ? body.t.trim() : '');

  if (rawPassToken) {
    const lookup = await lookupPublicMemberPass(db, rawPassToken, { logTag: 'memberships/mobile-checkout' });
    if (!lookup.ok || !lookup.member) {
      return { error: 'Invalid Or Expired Digital Pass Token', status: 401 };
    }
    if (lookup.isReplaced || lookup.isBlocked) {
      return { error: 'This Member Card Cannot Be Renewed Online. Please See The Desk.', status: 403 };
    }
    return { member: lookup.member, venueId: Number(lookup.member.venue_id), authKind: 'pass_token' };
  }

  const venueId = Number(body.venue_id);
  if (!Number.isInteger(venueId) || venueId <= 0) {
    return { error: 'A Valid Venue ID Is Required', status: 400 };
  }

  const rawCode = typeof body.code === 'string' ? body.code.trim() : '';
  if (rawCode) {
    const parsed = parseScanPayload(rawCode);
    const candidate = parsed?.qr || rawCode;
    const match = CARD_QR.exec(candidate);
    if (!match || Number(match[1]) !== venueId) {
      return { error: 'Invalid Member Card QR Code For This Club', status: 401 };
    }
    const { data: member, error } = await db
      .from('commander_members')
      .select('id, venue_id, first_name, last_name, email, membership_tier, membership_status, membership_expires, user_id, notes')
      .eq('venue_id', venueId)
      .ilike('qr_code', escapeIlikeExact(candidate))
      .maybeSingle();
    if (error) throw error;
    if (!member || isLawfullyErasedMember(member)) return { error: 'Member Card Not Found At This Club', status: 404 };
    if (evaluateMemberExclusionRecord({ member }).excluded) {
      return { error: 'This Member Card Is Restricted', status: 403 };
    }
    return { member, venueId, authKind: 'card_qr' };
  }

  const user = await getUser(req);
  if (!user?.id) {
    return { error: 'Sign In Or Scan Your Member Card To Renew Online', status: 401 };
  }
  const { data: member, error } = await db
    .from('commander_members')
    .select('id, venue_id, first_name, last_name, email, membership_tier, membership_status, membership_expires, user_id, notes')
    .eq('venue_id', venueId)
    .eq('user_id', user.id)
    .maybeSingle();
  if (error) throw error;
  if (!member || isLawfullyErasedMember(member)) return { error: 'No Linked Member Card Found At This Club', status: 404 };
  if (evaluateMemberExclusionRecord({ member }).excluded) {
    return { error: 'This Member Card Is Restricted', status: 403 };
  }
  return { member, venueId, authKind: 'user_session' };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, LIMITS.write)) return;

  try {
    const db = getSupabase();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'quote';
    if (!['quote', 'create_checkout', 'confirm'].includes(action)) {
      return res.status(400).json({ success: false, error: 'Unsupported Mobile Checkout Action' });
    }

    const auth = await resolveAuthenticatedMember(db, req, body);
    if (auth.error) {
      return res.status(auth.status).json({ success: false, error: auth.error });
    }
    const { member, venueId } = auth;

    // Fail-closed Responsible Gaming self-exclusion & privacy tombstone verification
    if (isLawfullyErasedMember(member)) {
      return res.status(403).json({ success: false, error: 'This Member Account Is Closed' });
    }
    const exclusion = await checkPlayerSelfExclusion(db, {
      venueId,
      memberId: member.id,
      playerId: member.user_id || null,
      playerEmail: member.email || null,
    });
    if (!exclusion || exclusion.unavailable) {
      return res.status(503).json({ success: false, error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE });
    }
    if (exclusion.excluded) {
      return res.status(403).json({
        success: false,
        error: 'Online Membership Checkout Is Blocked By An Active Self-Exclusion',
      });
    }

    const { data: venueRow, error: venueErr } = await db
      .from('poker_venues')
      .select('id, name, timezone')
      .eq('id', venueId)
      .maybeSingle();
    if (venueErr) console.warn('[memberships/mobile-checkout] venue lookup warning:', venueErr.message || venueErr);
    const venueName = venueRow?.name || 'Poker Club';
    const timezone = (venueRow?.timezone && String(venueRow.timezone).trim()) || 'America/Chicago';

    if (action === 'quote') {
      const { data: plans, error: plansErr } = await db
        .from('commander_membership_plans')
        .select('id, name, tier, description, price_daily, price_weekly, price_monthly, price_yearly, duo_discount_pct, tournament_discount_pct, is_active, sort_order')
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .order('sort_order', { ascending: true });
      if (plansErr) throw plansErr;

      const purchasablePlans = (plans || []).filter(isPurchasablePaidPlan);
      let quote = null;
      const planId = typeof body.plan_id === 'string' ? body.plan_id.trim() : '';
      if (planId) {
        if (!UUID_RE.test(planId)) {
          return res.status(400).json({ success: false, error: 'Invalid Plan ID' });
        }
        if (!purchasablePlans.some((p) => String(p.id) === planId)) {
          return res.status(400).json({ success: false, error: 'Selected Plan Is Earned-Only Or Unavailable Online' });
        }
        const { data: qData, error: qErr } = await db.rpc('commander_membership_quote', {
          p_venue: venueId,
          p_member: member.id,
          p_plan: planId,
          p_promo_code: typeof body.promo_code === 'string' ? body.promo_code.trim() || null : null,
          p_timezone: timezone,
        });
        if (qErr) {
          return res.status(400).json({ success: false, error: qErr.message || 'Unable To Quote Plan' });
        }
        quote = qData;
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          venue_name: venueName,
          member: {
            id: member.id,
            membership_tier: member.membership_tier || null,
            membership_status: member.membership_status || null,
            membership_expires: member.membership_expires || null,
          },
          plans: purchasablePlans,
          quote,
        },
      });
    }

    if (action === 'create_checkout') {
      const planId = typeof body.plan_id === 'string' ? body.plan_id.trim() : '';
      if (!UUID_RE.test(planId)) {
        return res.status(400).json({ success: false, error: 'A Valid Membership Plan Is Required' });
      }
      const promoCode = typeof body.promo_code === 'string' ? body.promo_code.trim().slice(0, 40) : '';
      const applyCredit = body.apply_credit !== false;

      const { data: quote, error: qErr } = await db.rpc('commander_membership_quote', {
        p_venue: venueId,
        p_member: member.id,
        p_plan: planId,
        p_promo_code: promoCode || null,
        p_timezone: timezone,
      });
      if (qErr || !quote) {
        return res.status(400).json({ success: false, error: qErr?.message || 'Unable To Price Selected Plan' });
      }
      const amountCents = Math.round(Number(quote.final_price || 0) * 100);
      if (!Number.isInteger(amountCents) || amountCents < 50) {
        return res.status(400).json({
          success: false,
          error: 'Zero-Dollar Or Sub-$0.50 Renewals Must Be Completed At The Club Desk',
        });
      }

      const operationId = typeof body.operation_id === 'string' && UUID_RE.test(body.operation_id.trim())
        ? body.operation_id.trim()
        : randomUUID();
      const returnPath = typeof body.return_path === 'string' && body.return_path.startsWith('/commander/')
        ? body.return_path.split('?')[0]
        : `/commander/rewards/${venueId}`;
      const origin = 'https://commander.smarter.poker';
      const successUrl = `${origin}${returnPath}?checkout_session_id={CHECKOUT_SESSION_ID}`;
      const cancelUrl = `${origin}${returnPath}?checkout=canceled`;

      const billed = await callBilling({
        action: 'member_plan_checkout',
        venueId,
        memberId: member.id,
        planId,
        planName: quote.plan_name || 'Club Membership',
        venueName,
        amountCents,
        promoCode,
        applyCredit,
        operationId,
        email: member.email || undefined,
        successUrl,
        cancelUrl,
      });
      if (!billed.ok || !billed.url) {
        return res.status(502).json({ success: false, error: billed.error || 'Checkout Service Unavailable' });
      }
      return res.status(200).json({
        success: true,
        data: {
          url: billed.url,
          session_id: billed.id,
          operation_id: operationId,
          quote,
        },
      });
    }

    // action === 'confirm'
    const sessionId = typeof body.session_id === 'string' ? body.session_id.trim() : '';
    if (!STRIPE_SESSION_RE.test(sessionId)) {
      return res.status(400).json({ success: false, error: 'A Valid Checkout Session ID Is Required' });
    }
    const read = await callBilling({ action: 'member_plan_session', session_id: sessionId });
    if (!read.ok) {
      return res.status(502).json({ success: false, error: read.error || 'Could Not Verify Checkout Session' });
    }
    if (Number(read.venue_id) !== venueId || String(read.member_id) !== String(member.id)) {
      return res.status(403).json({ success: false, error: 'Checkout Session Does Not Match This Member Card' });
    }
    const isPaid = read.payment_status === 'paid' || read.session_status === 'complete';
    if (!isPaid) {
      return res.status(200).json({
        success: true,
        data: { paid: false, session_status: read.session_status, payment_status: read.payment_status },
      });
    }
    const paidCents = Number(read.amount_total_cents ?? read.amount_cents);
    const { data: fulfilled, error: fulErr } = await db.rpc('commander_fulfill_mobile_membership_checkout', {
      p_venue: venueId,
      p_member: member.id,
      p_plan: read.plan_id,
      p_paid_cents: paidCents,
      p_session_id: sessionId,
      p_operation: read.operation_id,
      p_timezone: timezone,
      p_promo_code: read.promo_code || null,
      p_apply_credit: read.apply_credit === true,
    });
    if (fulErr) throw fulErr;

    return res.status(200).json({
      success: true,
      data: {
        paid: true,
        fulfilled,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/memberships/mobile-checkout.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
