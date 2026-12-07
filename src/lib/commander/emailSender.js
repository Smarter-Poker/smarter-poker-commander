/**
 * THE ONE PLACE COMMANDER SENDS EMAIL.
 *
 * Commander never had an email key of its own, so every email feature
 * (player notifications, the schedule broadcast, the onboarding welcome)
 * quietly did nothing. The World Hub already holds the platform's email
 * account. Rather than copy that key onto a second project (a copied secret
 * drifts - see src/lib/probe/ticket.js), Commander hands the message to the
 * hub's relay with a signed ticket and the hub sends it.
 *
 * If a RESEND_API_KEY is ever set on this project it is used directly.
 */
import { mintRelayTicket, RELAY_PURPOSE_EMAIL } from '../relay/relayTicket.js';

const DEFAULT_RELAY_URL = 'https://smarter.poker/api/internal/commander-email';
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** 'direct' | 'relay' | null */
export function emailTransport(env = process.env) {
  if (env.RESEND_API_KEY) return 'direct';
  if (env.SUPABASE_JWT_SECRET) return 'relay';
  return null;
}

export function emailConfigured(env = process.env) {
  return emailTransport(env) !== null;
}

function cleanRecipients(to) {
  const list = (Array.isArray(to) ? to : [to]).map((v) => String(v || '').trim()).filter(Boolean);
  return list.filter((v) => EMAIL_RE.test(v));
}

/**
 * Send one email. Never throws; returns { ok, id?, error?, transport }.
 * @param {{to: string|string[], subject: string, html: string, text?: string, fromName?: string}} message
 */
export async function sendCommanderEmail(message, { env = process.env, fetchImpl = fetch } = {}) {
  const transport = emailTransport(env);
  if (!transport) return { ok: false, error: 'Email Provider Not Configured', transport: null };

  const to = cleanRecipients(message?.to);
  const subject = String(message?.subject || '').slice(0, 200);
  const html = String(message?.html || '');
  const text = message?.text ? String(message.text) : undefined;
  const fromName = String(message?.fromName || 'Club Commander').replace(/[<>"\r\n]/g, '').slice(0, 60) || 'Club Commander';
  if (!to.length) return { ok: false, error: 'No Email Address Available', transport };
  if (!subject || !html) return { ok: false, error: 'Email Needs A Subject And A Body', transport };

  try {
    if (transport === 'direct') {
      const fromAddr = env.RESEND_FROM_EMAIL || 'notifications@smarter.poker';
      const from = /</.test(fromAddr) ? fromAddr : `${fromName} <${fromAddr}>`;
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY}` },
        body: JSON.stringify({ from, to, subject, html, ...(text ? { text } : {}) }),
        signal: AbortSignal.timeout(10000),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body?.id) return { ok: true, id: body.id, transport };
      return { ok: false, error: body?.message || `Email Send Failed (${res.status})`, transport };
    }

    const payload = JSON.stringify({ to, subject, html, ...(text ? { text } : {}), fromName });
    const res = await fetchImpl(env.COMMANDER_EMAIL_RELAY_URL || DEFAULT_RELAY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-relay-ticket': mintRelayTicket(env.SUPABASE_JWT_SECRET, RELAY_PURPOSE_EMAIL, payload),
      },
      body: JSON.stringify({ payload }),
      signal: AbortSignal.timeout(20000),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body?.ok) return { ok: true, id: body.id || null, transport };
    return { ok: false, error: body?.error || `Email Send Failed (${res.status})`, transport };
  } catch (err) {
    return { ok: false, error: err?.message || 'Email Send Failed', transport };
  }
}
