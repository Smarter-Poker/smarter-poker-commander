/**
 * Outbound Partner Webhook Live Event Dispatch (Phase 6 - P6-08)
 *
 * Non-throwing dispatcher that loads active subscribed partner webhooks for a
 * venue, signs each payload with HMAC-SHA256 via `signWebhookPayload`, and
 * queues pending delivery rows in `commander_webhook_deliveries`.
 */
import { randomUUID } from 'node:crypto';
import {
  decryptWebhookSecret,
  signWebhookPayload,
} from './partnerWebhooks';

/**
 * Dispatch an operational venue event to all active subscribed partner webhooks.
 * Guaranteed non-throwing so live floor and cage mutations are never blocked.
 *
 * @param {any} supabase - Supabase service-role client
 * @param {{ venueId?: number|string, eventType?: string, payload?: object }} [params]
 * @returns {Promise<{ ok: boolean, queued: number, skipped: number, deliveryIds: string[], errors: string[] }>}
 */
export async function dispatchPartnerWebhook(supabase, { venueId, eventType, payload = {} } = {}) {
  /** @type {{ ok: boolean, queued: number, skipped: number, deliveryIds: string[], errors: string[] }} */
  const result = { ok: true, queued: 0, skipped: 0, deliveryIds: [], errors: [] };
  try {
    const numericVenueId = Number(venueId);
    const cleanEventType = String(eventType || '').trim();
    if (!supabase || typeof supabase.from !== 'function' || !Number.isInteger(numericVenueId) || numericVenueId <= 0 || !cleanEventType) {
      return result;
    }

    const { data: hooks, error: loadErr } = await supabase
      .from('commander_partner_webhooks')
      .select('id, venue_id, endpoint_url, signing_secret_encrypted, subscribed_events, is_active')
      .eq('venue_id', numericVenueId)
      .eq('is_active', true)
      .limit(100);

    if (loadErr) {
      result.ok = false;
      result.errors.push(loadErr.message || 'Failed To Load Partner Webhooks');
      return result;
    }

    const activeHooks = Array.isArray(hooks) ? hooks : [];
    const matchingHooks = activeHooks.filter((hook) => {
      const subs = Array.isArray(hook?.subscribed_events) ? hook.subscribed_events : [];
      return subs.includes(cleanEventType) || subs.includes('*');
    });

    if (matchingHooks.length === 0) {
      return result;
    }

    const timestampSec = Math.floor(Date.now() / 1000);
    const occurredAt = new Date(timestampSec * 1000).toISOString();

    for (const hook of matchingHooks) {
      const eventId = randomUUID();
      const envelope = {
        event_id: eventId,
        event_type: cleanEventType,
        venue_id: numericVenueId,
        occurred_at: occurredAt,
        data: payload && typeof payload === 'object' ? payload : {},
      };

      let signatureHeader = null;
      if (hook.signing_secret_encrypted) {
        try {
          const plaintextSecret = decryptWebhookSecret(hook.signing_secret_encrypted, {
            venueId: numericVenueId,
            webhookId: hook.id,
          });
          signatureHeader = signWebhookPayload(plaintextSecret, timestampSec, JSON.stringify(envelope));
        } catch (sigErr) {
          result.errors.push(`Signature Warning (${hook.id}): ${/** @type {any} */ (sigErr)?.message || 'Unable To Sign'}`);
        }
      }

      const storedPayload = {
        ...envelope,
        ...(signatureHeader ? { _signature_header: signatureHeader } : {}),
      };

      const { data: inserted, error: insertErr } = await supabase
        .from('commander_webhook_deliveries')
        .insert({
          webhook_id: hook.id,
          venue_id: numericVenueId,
          event_type: cleanEventType,
          event_id: eventId,
          payload: storedPayload,
          status: 'pending',
          attempt_count: 0,
        })
        .select('id')
        .maybeSingle();

      if (insertErr) {
        result.ok = false;
        result.errors.push(insertErr.message || `Failed To Queue Delivery (${hook.id})`);
        result.skipped += 1;
      } else {
        result.queued += 1;
        if (inserted?.id) {
          result.deliveryIds.push(inserted.id);
        }
      }
    }

    return result;
  } catch (err) {
    result.ok = false;
    result.errors.push(/** @type {any} */ (err)?.message || 'Partner Webhook Dispatch Error');
    return result;
  }
}

export default dispatchPartnerWebhook;
