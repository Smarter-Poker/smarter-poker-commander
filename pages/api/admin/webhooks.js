// @ts-check
/**
 * Outbound Partner Webhooks Management API (Phase 5 - P5-19)
 * GET    /api/admin/webhooks - List venue partner webhooks (never returns secret)
 * POST   /api/admin/webhooks - Register HTTPS-only webhook (returns plaintext secret ONCE)
 * PATCH  /api/admin/webhooks - Update webhook URL/events/active flag (SSRF re-validated)
 * DELETE /api/admin/webhooks - Delete venue webhook
 */
import { randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAudit } from '../../../src/lib/commander/audit';
import {
  SUPPORTED_WEBHOOK_EVENTS,
  validateWebhookUrl,
  generateWebhookSigningSecret,
  encryptWebhookSecret,
  sanitizeWebhookRow,
  PartnerWebhookError,
} from '../../../src/lib/commander/partnerWebhooks';

const WEBHOOK_ADMIN_ROLES = ['owner', 'manager'];

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/webhooks');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sanitizeEvents(events) {
  if (!Array.isArray(events)) return [...SUPPORTED_WEBHOOK_EVENTS];
  const filtered = events.filter((e) => typeof e === 'string' && SUPPORTED_WEBHOOK_EVENTS.includes(e));
  return filtered.length > 0 ? [...new Set(filtered)] : [...SUPPORTED_WEBHOOK_EVENTS];
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'PATCH', 'DELETE']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, WEBHOOK_ADMIN_ROLES, 'Partner Webhooks')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawVenueId = req.method === 'GET' || req.method === 'DELETE'
      ? (req.query?.venue_id ?? body.venue_id ?? staff.venue_id)
      : (body.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);

    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Partner Webhooks')) return;

    const sb = getSupabase();

    if (req.method === 'GET') {
      const { data, error } = await sb
        .from('commander_partner_webhooks')
        .select('id, venue_id, name, endpoint_url, subscribed_events, is_active, created_at, updated_at, last_success_at, last_failure_at, consecutive_failures')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(100);

      if (error) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Load Partner Webhooks' },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          webhooks: (Array.isArray(data) ? data : []).map(sanitizeWebhookRow),
        },
      });
    }

    if (req.method === 'POST') {
      const urlCheck = validateWebhookUrl(body.endpoint_url ?? body.target_url);
      if (!urlCheck.valid) {
        const errCode = 'code' in urlCheck ? urlCheck.code : 'INVALID_WEBHOOK_URL';
        const errMsg = 'error' in urlCheck ? urlCheck.error : 'Invalid Webhook URL';
        return res.status(400).json({
          success: false,
          error: { code: errCode, message: errMsg },
        });
      }

      const webhookId = randomUUID();
      const plaintextSecret = generateWebhookSigningSecret();
      let signingSecretEncrypted;
      try {
        signingSecretEncrypted = encryptWebhookSecret(plaintextSecret, { venueId, webhookId });
      } catch (cryptoErr) {
        if (cryptoErr instanceof PartnerWebhookError && cryptoErr.code === 'WEBHOOK_KEY_MISSING') {
          return res.status(503).json({
            success: false,
            error: { code: 'WEBHOOK_KEY_MISSING', message: 'Webhook Encryption Key Is Not Configured' },
          });
        }
        throw cryptoErr;
      }

      const insertRow = {
        id: webhookId,
        venue_id: venueId,
        name: String(body.name || 'Partner Webhook').trim().slice(0, 100) || 'Partner Webhook',
        endpoint_url: urlCheck.normalizedUrl,
        subscribed_events: sanitizeEvents(body.subscribed_events ?? body.events),
        signing_secret_encrypted: signingSecretEncrypted,
        is_active: body.is_active !== false,
        consecutive_failures: 0,
        created_by: staff.id || null,
      };

      const { data, error } = await sb
        .from('commander_partner_webhooks')
        .insert(insertRow)
        .select('id, venue_id, name, endpoint_url, subscribed_events, is_active, created_at, updated_at, last_success_at, consecutive_failures')
        .maybeSingle();

      if (error) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Create Partner Webhook' },
        });
      }

      await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'create_partner_webhook',
        actionCategory: 'admin',
        targetType: 'commander_partner_webhooks',
        targetId: String(webhookId),
        targetName: insertRow.name,
        changes: {
          endpoint_url: insertRow.endpoint_url,
          subscribed_events: insertRow.subscribed_events,
          is_active: insertRow.is_active,
        },
        req,
      });

      return res.status(201).json({
        success: true,
        data: {
          webhook: sanitizeWebhookRow(data || insertRow),
          // Returned ONCE at creation time only; never stored in plaintext or returned on GET/PATCH
          signing_secret: plaintextSecret,
        },
      });
    }

    if (req.method === 'PATCH') {
      const id = String(body.id || req.query?.id || '').trim();
      if (!id) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Webhook Id Is Required' },
        });
      }

      /** @type {Record<string, any>} */
      const updates = { updated_at: new Date().toISOString() };
      const rawUrl = body.endpoint_url !== undefined ? body.endpoint_url : body.target_url;
      if (rawUrl !== undefined) {
        const urlCheck = validateWebhookUrl(rawUrl);
        if (!urlCheck.valid) {
          const errCode = 'code' in urlCheck ? urlCheck.code : 'INVALID_WEBHOOK_URL';
          const errMsg = 'error' in urlCheck ? urlCheck.error : 'Invalid Webhook URL';
          return res.status(400).json({
            success: false,
            error: { code: errCode, message: errMsg },
          });
        }
        updates.endpoint_url = urlCheck.normalizedUrl;
      }
      if (body.name !== undefined) {
        updates.name = String(body.name || 'Partner Webhook').trim().slice(0, 100);
      }
      const rawEvents = body.subscribed_events !== undefined ? body.subscribed_events : body.events;
      if (rawEvents !== undefined) {
        updates.subscribed_events = sanitizeEvents(rawEvents);
      }
      if (typeof body.is_active === 'boolean') {
        updates.is_active = body.is_active;
      }

      const { data, error } = await sb
        .from('commander_partner_webhooks')
        .update(updates)
        .eq('venue_id', venueId)
        .eq('id', id)
        .select('id, venue_id, name, endpoint_url, subscribed_events, is_active, created_at, updated_at, last_success_at, consecutive_failures')
        .maybeSingle();

      if (error) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Update Partner Webhook' },
        });
      }
      if (!data) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Partner Webhook Not Found' },
        });
      }

      await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'update_partner_webhook',
        actionCategory: 'admin',
        targetType: 'commander_partner_webhooks',
        targetId: String(id),
        targetName: data.name || null,
        changes: updates,
        req,
      });

      return res.status(200).json({
        success: true,
        data: { webhook: sanitizeWebhookRow(data) },
      });
    }

    // DELETE
    const id = String(req.query?.id || body.id || '').trim();
    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Webhook Id Is Required' },
      });
    }

    const { error } = await sb
      .from('commander_partner_webhooks')
      .delete()
      .eq('venue_id', venueId)
      .eq('id', id);

    if (error) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Delete Partner Webhook' },
      });
    }

    await logAudit({
      venueId,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'delete_partner_webhook',
      actionCategory: 'admin',
      targetType: 'commander_partner_webhooks',
      targetId: String(id),
      req,
    });

    return res.status(200).json({
      success: true,
      data: { deleted: true, id },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/admin/webhooks] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
