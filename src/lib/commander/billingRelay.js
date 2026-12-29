// @ts-check
/**
 * Commander's door to Stripe. Commander holds no Stripe key; the World Hub
 * does. Every billing request goes to the hub's /api/internal/commander-billing
 * with a relay ticket over its exact body (src/lib/relay/relayTicket.js).
 * Callers check the staff member's role first: the hub trusts this server,
 * not the browser. Never throws; returns { ok, ... } or { ok: false, error }.
 */
import { mintRelayTicket, RELAY_PURPOSE_BILLING } from '../relay/relayTicket.js';

const DEFAULT_URL = 'https://smarter.poker/api/internal/commander-billing';

export async function callBilling(message, { env = process.env, fetchImpl = fetch } = {}) {
  if (!env.SUPABASE_JWT_SECRET) return { ok: false, error: 'Payments Are Not Connected' };
  const payload = JSON.stringify(message || {});
  try {
    const res = await fetchImpl(env.COMMANDER_BILLING_RELAY_URL || DEFAULT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-relay-ticket': mintRelayTicket(env.SUPABASE_JWT_SECRET, RELAY_PURPOSE_BILLING, payload),
      },
      body: JSON.stringify({ payload }),
      signal: AbortSignal.timeout(20000),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body?.ok) return body;
    return { ok: false, error: String(body?.error || `Billing Request Failed (${res.status})`) };
  } catch (err) {
    return { ok: false, error: err?.name === 'TimeoutError' ? 'Billing Request Timed Out' : 'Billing Request Failed' };
  }
}
