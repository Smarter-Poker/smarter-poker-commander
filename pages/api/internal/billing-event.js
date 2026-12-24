/**
 * POST /api/internal/billing-event - Stripe's word about a room's plan.
 *
 * Stripe sends its events to the World Hub's store webhook (the hub holds the
 * Stripe account). Events tagged app=club_commander are handed here with a
 * relay ticket signed over the exact body (purpose commander-billing-event).
 * Only the summary the hub builds arrives, never Stripe's whole object.
 *
 * Answers { ok: true } once the row is written. Anything else makes the hub's
 * webhook fail, so Stripe delivers the event again: a lost payment record is
 * worse than a repeated one, and every write here is an idempotent set.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyRelayTicket, RELAY_PURPOSE_BILLING_EVENT } from '../../../src/lib/relay/relayTicket.js';
import { applySubscription, applyInvoice } from '../../../src/lib/commander/billingState';
import { invalidateCommanderStaffCache } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) return res.status(503).json({ ok: false, error: 'Relay Secret Not Configured' });
  const payload = typeof req.body?.payload === 'string' ? req.body.payload : '';
  const ticket = verifyRelayTicket(req.headers['x-relay-ticket'], secret, RELAY_PURPOSE_BILLING_EVENT, payload);
  if (!payload || !ticket.ok) return res.status(401).json({ ok: false, error: 'Unauthorized' });

  let ev;
  try { ev = JSON.parse(payload); } catch { return res.status(400).json({ ok: false, error: 'Bad Payload' }); }
  const sb = admin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Database Not Configured' });

  try {
    let out;
    if (ev.app === 'club_commander_member_plan') {
      if (ev.type === 'checkout.session.completed' && ev.session && ev.member_plan) {
        const mp = ev.member_plan;
        const paid = ev.session.payment_status === 'paid' || ev.session.status === 'complete';
        const paidCents = Number(ev.session.amount_total_cents ?? mp.amount_cents);
        if (!paid || !ev.venue_id || !mp.member_id || !mp.plan_id || !mp.operation_id || !Number.isInteger(paidCents) || paidCents < 50) {
          out = { ok: true, status: 'member_plan_skipped' };
        } else {
          const { data: venueRow, error: venueErr } = await sb
            .from('poker_venues')
            .select('timezone')
            .eq('id', Number(ev.venue_id))
            .maybeSingle();
          if (venueErr) console.warn('[billing-event] venue timezone warning:', venueErr.message || venueErr);
          const tz = (venueRow?.timezone && String(venueRow.timezone).trim()) || 'America/Chicago';
          const { data: fulfilled, error: rpcErr } = await sb.rpc('commander_fulfill_mobile_membership_checkout', {
            p_venue: Number(ev.venue_id),
            p_member: mp.member_id,
            p_plan: mp.plan_id,
            p_paid_cents: paidCents,
            p_session_id: String(ev.session.id || ''),
            p_operation: mp.operation_id,
            p_timezone: tz,
            p_promo_code: mp.promo_code || null,
            p_apply_credit: mp.apply_credit === true,
          });
          if (rpcErr) throw rpcErr;
          out = { ok: true, status: fulfilled?.replayed ? 'member_plan_replayed' : 'member_plan_fulfilled' };
        }
      } else {
        out = { ok: true, status: 'member_plan_ignored' };
      }
    } else if (ev.subscription) {
      out = await applySubscription(sb, ev.venue_id || ev.subscription.venue_id, ev.subscription);
    } else if (ev.invoice) {
      out = await applyInvoice(sb, ev.venue_id, ev.invoice, ev.type);
    } else if (ev.session && ev.type === 'checkout.session.completed') {
      // The subscription events carry the plan; the session only links the customer.
      if (ev.session.customer_id && ev.venue_id) {
        const { error } = await sb.from('commander_subscriptions')
          .update({ stripe_customer_id: ev.session.customer_id, updated_at: new Date().toISOString() })
          .eq('venue_id', Number(ev.venue_id));
        if (error) throw error;
        invalidateCommanderStaffCache({ venueId: Number(ev.venue_id) });
      }
      out = { ok: true, status: 'linked' };
    } else {
      out = { ok: true, status: 'ignored' };
    }
    if (!out.ok) {
      console.warn('[billing-event]', ev.type, ev.event_id, out.error);
      return res.status(500).json({ ok: false, error: 'Not Recorded' });
    }
    // The audit line is best-effort; the subscription row above is what matters.
    const { error: logErr } = await sb.from('commander_system_log').insert({
      venue_id: Number(ev.venue_id) || null,
      action: 'billing_event',
      details: { type: ev.type, event_id: ev.event_id, result: out.status },
      performed_by_name: 'stripe',
    });
    if (logErr) console.warn('[billing-event] audit line not written:', logErr.message);
    return res.status(200).json({ ok: true, status: out.status });
  } catch (err) {
    console.warn('[billing-event] error:', err?.message || err);
    return res.status(500).json({ ok: false, error: 'Not Recorded' });
  }
}
