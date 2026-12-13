import { constants, verify } from 'crypto';

export function verifyPreludeSignature(rawBody, signature, publicKey) {
  if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string' || !publicKey ||
      !/^rsassa-pss-sha256=[A-Za-z0-9_=-]+$/.test(signature)) return false;
  try {
    return verify('sha256', rawBody, { key: publicKey,
      padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_AUTO },
    Buffer.from(signature.slice('rsassa-pss-sha256='.length), 'base64url'));
  } catch { return false; }
}

/** Verify original bytes before JSON parsing or any business operation. */
export async function readPreludeEvent(req, res) {
  const key = String(process.env.PRELUDE_WEBHOOK_PUBLIC_KEY || '').replace(/\\n/g, '\n').trim();
  if (!key) { res.status(503).json({ error: 'Prelude Webhook Is Not Configured' }); return null; }
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of req) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += data.length;
      if (bytes > 131072) { res.status(413).json({ error: 'Webhook Body Too Large' }); return null; }
      chunks.push(data);
    }
  } catch { res.status(400).json({ error: 'Invalid Webhook Body' }); return null; }
  const raw = Buffer.concat(chunks);
  if (!verifyPreludeSignature(raw, req.headers?.['x-webhook-signature'], key)) {
    res.status(403).json({ error: 'Invalid Webhook Signature' }); return null;
  }
  try {
    const event = JSON.parse(raw.toString('utf8'));
    if (!event || typeof event.id !== 'string' || typeof event.type !== 'string' || !event.payload) throw new Error();
    return event;
  } catch { res.status(400).json({ error: 'Invalid Webhook Event' }); return null; }
}

export function preludeDelivery(event, previous = {}) {
  const payload = event.payload || {};
  const kind = event.type.replace(/^transactional\.message\./, '');
  const stamp = Date.parse(event.created_at);
  if (!['created', 'submitted', 'pending_delivery', 'delivered', 'failed', 'unknown'].includes(kind) ||
      !Number.isFinite(stamp)) return null;
  // A delivered later attempt cannot be undone by an earlier attempt's failure.
  if (previous.sms_outcome === 'delivered' || previous.prelude_event_id === event.id ||
      (kind !== 'delivered' && stamp < Date.parse(previous.prelude_event_at))) return null;
  if (previous.sms_outcome === 'suppressed' && kind !== 'delivered') return null;
  if (previous.sms_outcome === 'failed' && !['failed', 'delivered'].includes(kind)) return null;
  const permanent = ['unknown_recipient', 'unsubscribed'].includes(payload.reason);
  const outcome = kind === 'delivered' ? 'delivered' : kind === 'unknown' || payload.reason === 'unknown' ? 'unknown' :
    kind === 'failed' && !payload.next_retry_at ? (permanent ? 'suppressed' : 'failed') : 'sent';
  return { status: outcome === 'unknown' ? 'pending' : outcome === 'suppressed' ? 'failed' : outcome,
    metadata: { ...previous, sms_provider: 'prelude', sms_outcome: outcome,
      sms_unknown: outcome === 'unknown',
      prelude_event_id: event.id, prelude_event_at: event.created_at,
      prelude_status: payload.status || kind, prelude_reason: payload.reason || null,
      prelude_next_retry_at: payload.next_retry_at || null,
      // Prelude owns scheduled retries. An unknown or in-progress attempt is never retried by staff.
      retryable: outcome === 'failed' && !permanent } };
}
