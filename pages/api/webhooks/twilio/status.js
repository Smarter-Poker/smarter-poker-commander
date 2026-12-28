/**
 * Twilio SMS Status Webhook
 * POST /api/commander/webhooks/twilio/status - Receive SMS delivery status updates
 *
 * Security & Reliability Hardening (Round 2A):
 *  - Verifies Twilio HMAC-SHA1 signature with crypto.timingSafeEqual BEFORE
 *    any rate-limiting so bulk broadcast status callbacks are never 429'd
 *  - Reconstructs proxy proto/host cleanly (first comma-separated value) and
 *    checks both exact `req.url` and canonical `/api/commander/webhooks/twilio/status`
 *  - Merges existing `commander_notifications.metadata` JSONB instead of wiping it
 *  - Returns HTTP 500 on DB errors so Twilio retries transient failures
 *  - Sets `Cache-Control: private, no-store`
 */
import crypto from 'crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('webhooks/twilio/status');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function verifyTwilioSignature(authToken, receivedSig, candidateUrls, params) {
  const sortedKeys = Object.keys(params || {}).sort();
  const paramString = sortedKeys.reduce((acc, key) => acc + key + String(params[key] ?? ''), '');
  const receivedBuf = Buffer.from(String(receivedSig), 'utf8');

  for (const url of candidateUrls) {
    const expectedSig = crypto
      .createHmac('sha1', authToken)
      .update(Buffer.from(url + paramString, 'utf8'))
      .digest('base64');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (expectedBuf.length === receivedBuf.length && crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
      return true;
    }
  }
  return false;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, { max: 300, windowMs: 60_000, scope: 'twilio-webhook' })) return;

    // ── Twilio Signature Validation (runs BEFORE any rate limit) ──────────────
    const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN;
    if (!twilioAuthToken) {
      console.warn('[twilio-webhook] TWILIO_AUTH_TOKEN not configured - rejecting webhook');
      return res.status(500).json({ error: 'Webhook Auth Token Not Configured' });
    }

    const twilioSignature = req.headers['x-twilio-signature'];
    if (!twilioSignature || typeof twilioSignature !== 'string') {
      console.warn('[twilio-webhook] Missing X-Twilio-Signature header - rejecting');
      return res.status(403).json({ error: 'Missing Webhook Signature' });
    }

    // Handle comma-separated proxy headers cleanly
    const rawProto = req.headers['x-forwarded-proto'] || 'https';
    const proto = String(rawProto).split(',')[0].trim() || 'https';
    const rawHost = req.headers['x-forwarded-host'] || req.headers.host || '';
    const host = String(rawHost).split(',')[0].trim();

    if (!host) {
      return res.status(400).json({ error: 'Missing Request Host' });
    }

    const reqUrl = typeof req.url === 'string' && req.url.startsWith('/') ? req.url : '/api/commander/webhooks/twilio/status';
    const candidateUrls = Array.from(
      new Set([
        `${proto}://${host}${reqUrl}`,
        `${proto}://${host}/api/commander/webhooks/twilio/status`,
      ])
    );

    const params = req.body && typeof req.body === 'object' ? req.body : {};
    const valid = verifyTwilioSignature(twilioAuthToken, twilioSignature, candidateUrls, params);

    if (!valid) {
      console.warn('[twilio-webhook] Invalid signature - possible spoofed request');
      return res.status(403).json({ error: 'Invalid Webhook Signature' });
    }
    // ─────────────────────────────────────────────────────────────────────────

    const {
      MessageSid,
      MessageStatus,
      ErrorCode,
      ErrorMessage,
    } = params;

    if (!MessageSid || !MessageStatus) {
      return res.status(400).json({ error: 'Missing Required Fields' });
    }

    const statusMap = {
      queued: 'pending',
      sent: 'sent',
      delivered: 'delivered',
      undelivered: 'failed',
      failed: 'failed',
    };

    const mappedStatus = statusMap[MessageStatus] || MessageStatus;

    // Fetch existing `metadata` alongside `id` so we MERGE instead of wiping it.
    const { data: notifications, error: findError } = await getSupabase()
      .from('commander_notifications')
      .select('id, metadata')
      .eq('channel', 'sms')
      .contains('metadata', { message_sid: MessageSid })
      .limit(10);

    if (findError) {
      console.warn('[twilio-webhook] Find notification error:', findError.message);
      return res.status(500).json({ error: 'Webhook Handler Failed' });
    }

    if (notifications && notifications.length > 0) {
      const target = notifications[0];
      const existingMeta =
        target.metadata && typeof target.metadata === 'object' && !Array.isArray(target.metadata)
          ? target.metadata
          : {};

      let failoverDetail = null;
      if (mappedStatus === 'failed' && !existingMeta.push_failover_sent) {
        const { data: detailRow, error: detailErr } = await getSupabase()
          .from('commander_notifications')
          .select('venue_id, player_id, notification_type, title, message')
          .eq('id', target.id)
          .maybeSingle();
        if (detailErr) {
          console.warn('[twilio-webhook] Notification detail lookup warning:', detailErr.message);
        } else {
          failoverDetail = detailRow || null;
        }
      }

      const shouldFailoverToInApp =
        mappedStatus === 'failed' &&
        !existingMeta.push_failover_sent &&
        Boolean(failoverDetail?.player_id);

      const mergedMetadata = {
        ...existingMeta,
        message_sid: MessageSid,
        twilio_status: MessageStatus,
        ...(ErrorCode !== undefined && ErrorCode !== '' ? { error_code: ErrorCode } : {}),
        ...(ErrorMessage !== undefined && ErrorMessage !== '' ? { error_message: ErrorMessage } : {}),
        ...(shouldFailoverToInApp ? { push_failover_sent: true, push_failover_at: new Date().toISOString() } : {}),
      };

      const updates = {
        status: mappedStatus,
        metadata: mergedMetadata,
      };

      if (mappedStatus === 'delivered') {
        updates.delivered_at = new Date().toISOString();
      }

      const { error: updateError } = await getSupabase()
        .from('commander_notifications')
        .update(updates)
        .eq('id', target.id);

      if (updateError) {
        console.warn('[twilio-webhook] Update notification error:', updateError.message);
        return res.status(500).json({ error: 'Webhook Handler Failed' });
      }

      if (shouldFailoverToInApp && failoverDetail) {
        const { error: failoverErr } = await getSupabase()
          .from('commander_notifications')
          .insert({
            venue_id: failoverDetail.venue_id || null,
            player_id: failoverDetail.player_id,
            notification_type: failoverDetail.notification_type || 'called_for_seat',
            channel: 'in_app',
            title: failoverDetail.title || 'Poker Room Seat Alert',
            message: failoverDetail.message || 'Your Waitlist Seat Is Ready - Please Report To The Desk.',
            status: 'sent',
            sent_at: new Date().toISOString(),
            metadata: {
              failover_from_sms_id: target.id,
              twilio_message_sid: MessageSid,
              twilio_error_code: ErrorCode || null,
            },
          });
        if (failoverErr) {
          console.warn('[twilio-webhook] In-app failover insert warning:', failoverErr.message);
        }
      }
    }

    return res.status(200).json({ received: true });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[twilio-webhook] unhandled error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

// Body parsing enabled - Twilio sends form-encoded data
export const config = {
  api: {
    bodyParser: true,
  },
};
