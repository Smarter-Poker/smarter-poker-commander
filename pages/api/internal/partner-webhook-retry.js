/**
 * Automated Exponential-Backoff Retry Cron for Outbound Partner Webhooks (Phase 7 - P7-13)
 * GET | POST /api/internal/partner-webhook-retry
 *
 * Security:
 *  - Constant-time CRON_SECRET Bearer authentication failing closed with 503 when
 *    CRON_SECRET is unconfigured and 401 when missing or mismatched.
 *  - Re-validates every target URL with `validateWebhookUrl` (SSRF guard) before dispatch.
 *  - Re-signs payloads with HMAC-SHA256 via `signWebhookPayload` / `decryptWebhookSecret`.
 *  - Bounded exponential backoff: `2^attempts * 60` seconds (capped at 3600s); transitions
 *    deliveries reaching `MAX_RETRY_ATTEMPTS` (5) to `dead_letter`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  decryptWebhookSecret,
  signWebhookPayload,
  validateWebhookUrl,
} from '../../../src/lib/commander/partnerWebhooks';

export const MAX_RETRY_ATTEMPTS = 5;
export const MAX_BACKOFF_SECONDS = 3600;
export const DEFAULT_BATCH_LIMIT = 50;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('internal/partner-webhook-retry');
    _supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _supabase;
}

/**
 * Constant-time CRON_SECRET Bearer verification failing closed with 503/401.
 */
export function verifyPartnerWebhookRetryBearer(req, env = process.env) {
  const configured = typeof env?.CRON_SECRET === 'string' ? env.CRON_SECRET.trim() : '';
  if (!configured) {
    return {
      ok: false,
      status: 503,
      code: 'SECRET_NOT_CONFIGURED',
      error: 'CRON_SECRET Is Not Configured',
    };
  }

  const rawAuth = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
  const presented = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
  if (!presented) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Valid CRON_SECRET Bearer Token Required',
    };
  }

  const presentedDigest = crypto.createHash('sha256').update(presented, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(configured, 'utf8').digest();
  if (!crypto.timingSafeEqual(presentedDigest, expectedDigest)) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Invalid CRON_SECRET Bearer Token',
    };
  }

  return { ok: true };
}

/**
 * Compute bounded exponential backoff delay in seconds: `2^attempts * 60s` (capped at 3600s).
 */
export function computeExponentialBackoffSeconds(attempts) {
  const n = Math.max(0, Math.min(MAX_RETRY_ATTEMPTS, Math.floor(Number(attempts) || 0)));
  return Math.min(MAX_BACKOFF_SECONDS, (2 ** n) * 60);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const auth = verifyPartnerWebhookRetryBearer(req);
    if (!auth.ok) {
      return res.status(auth.status).json({
        success: false,
        error: { code: auth.code, message: auth.error },
      });
    }

    const sb = getSupabase();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const deliveryTable = 'commander_webhook_deliveries';
    const { data: deliveries, error: loadErr } = await sb
      .from(deliveryTable)
      .select('id, webhook_id, venue_id, event_type, payload, status, attempt_count, next_retry_at')
      .in('status', ['failed', 'retry_scheduled', 'pending'])
      .lt('attempt_count', MAX_RETRY_ATTEMPTS)
      .or(`next_retry_at.is.null,next_retry_at.lte.${nowIso}`)
      .order('next_retry_at', { ascending: true, nullsFirst: true })
      .limit(DEFAULT_BATCH_LIMIT);

    if (loadErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Due Webhook Deliveries' },
      });
    }

    const dueList = Array.isArray(deliveries) ? deliveries : [];
    const webhookIds = Array.from(new Set(dueList.map((d) => d.webhook_id).filter(Boolean)));
    const webhooksById = new Map();

    if (webhookIds.length > 0) {
      const { data: hooks, error: hooksErr } = await sb
        .from('commander_partner_webhooks')
        .select('id, venue_id, endpoint_url, signing_secret_encrypted, is_active')
        .in('id', webhookIds);
      if (hooksErr) {
        console.warn('[partner-webhook-retry] webhook lookup warning:', hooksErr.message || hooksErr);
      }
      for (const h of Array.isArray(hooks) ? hooks : []) {
        webhooksById.set(h.id, h);
      }
    }

    let delivered = 0;
    let rescheduled = 0;
    let deadLettered = 0;
    let skipped = 0;

    for (const item of dueList) {
      const priorAttempts = Number(item.attempts ?? item.attempt_count ?? 0) || 0;
      const nextAttempts = priorAttempts + 1;
      const hook = webhooksById.get(item.webhook_id);

      if (!hook || hook.is_active === false) {
        skipped += 1;
        continue;
      }

      const urlCheck = validateWebhookUrl(hook.endpoint_url);
      if (!urlCheck.valid) {
        const { error: ssrfUpdateErr } = await sb
          .from(deliveryTable)
          .update({
            status: 'dead_letter',
            last_error: `SSRF Guard Blocked: ${urlCheck.code}`,
          })
          .eq('id', item.id);
        if (ssrfUpdateErr) {
          console.warn('[partner-webhook-retry] dead_letter update warning:', ssrfUpdateErr.message || ssrfUpdateErr);
        }
        deadLettered += 1;
        continue;
      }

      const bodyString = typeof item.payload === 'string'
        ? item.payload
        : JSON.stringify(item.payload ?? {});
      const timestampSec = Math.floor(Date.now() / 1000);
      const headers = {
        'Content-Type': 'application/json',
        'X-Commander-Event': String(item.event_type || 'unknown'),
        'X-Commander-Delivery': String(item.id || ''),
      };

      if (hook.signing_secret_encrypted) {
        try {
          const plaintextSecret = decryptWebhookSecret(hook.signing_secret_encrypted, {
            venueId: hook.venue_id,
            webhookId: hook.id,
          });
          headers['X-Commander-Signature'] = signWebhookPayload(plaintextSecret, timestampSec, bodyString);
        } catch (sigErr) {
          const { error: sigUpdateErr } = await sb
            .from(deliveryTable)
            .update({
              status: 'dead_letter',
              last_error: `Signing Secret Unreadable: ${sigErr?.message || 'Error'}`,
            })
            .eq('id', item.id);
          if (sigUpdateErr) {
            console.warn('[partner-webhook-retry] sig dead_letter update warning:', sigUpdateErr.message || sigUpdateErr);
          }
          deadLettered += 1;
          continue;
        }
      }

      let ok = false;
      let lastError = null;
      let httpStatus = null;

      try {
        const response = await fetch(urlCheck.normalizedUrl, {
          method: 'POST',
          headers,
          body: bodyString,
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        });
        httpStatus = response.status;
        ok = response.ok;
        if (!ok) {
          lastError = `HTTP ${response.status}`;
        }
      } catch (err) {
        lastError = String(err?.message || err || 'Network Delivery Failure').slice(0, 300);
      }

      const attemptCol = { attempt_count: nextAttempts };

      if (ok) {
        const { error: delivErr } = await sb
          .from(deliveryTable)
          .update({
            ...attemptCol,
            status: 'delivered',
            http_status: httpStatus,
            last_error: null,
            delivered_at: new Date().toISOString(),
            next_retry_at: null,
          })
          .eq('id', item.id);
        if (delivErr) {
          console.warn('[partner-webhook-retry] delivered update warning:', delivErr.message || delivErr);
        }
        delivered += 1;
      } else if (nextAttempts >= MAX_RETRY_ATTEMPTS) {
        const { error: dlErr } = await sb
          .from(deliveryTable)
          .update({
            ...attemptCol,
            status: 'dead_letter',
            http_status: httpStatus,
            last_error: lastError,
            next_retry_at: null,
          })
          .eq('id', item.id);
        if (dlErr) {
          console.warn('[partner-webhook-retry] dead_letter update warning:', dlErr.message || dlErr);
        }
        deadLettered += 1;
      } else {
        const backoffSec = computeExponentialBackoffSeconds(nextAttempts);
        const nextRetryAt = new Date(Date.now() + backoffSec * 1000).toISOString();
        const { error: schedErr } = await sb
          .from(deliveryTable)
          .update({
            ...attemptCol,
            status: 'retry_scheduled',
            http_status: httpStatus,
            last_error: lastError,
            next_retry_at: nextRetryAt,
          })
          .eq('id', item.id);
        if (schedErr) {
          console.warn('[partner-webhook-retry] retry_scheduled update warning:', schedErr.message || schedErr);
        }
        rescheduled += 1;
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        table: deliveryTable,
        processed: dueList.length,
        delivered,
        rescheduled,
        dead_lettered: deadLettered,
        skipped,
        max_attempts: MAX_RETRY_ATTEMPTS,
        executed_at: nowIso,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/internal/partner-webhook-retry] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
