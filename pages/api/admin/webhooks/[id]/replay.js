// @ts-check
/**
 * Dead-Letter Partner Webhook Replay API (Phase 5 - P5-19)
 * POST /api/admin/webhooks/[id]/replay
 *
 * Re-queues dead-letter deliveries for a venue-owned partner webhook after
 * re-validating the target URL against the SSRF guard.
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { validateWebhookUrl } from '../../../../../src/lib/commander/partnerWebhooks';
import { logAudit } from '../../../../../src/lib/commander/audit';

const WEBHOOK_ADMIN_ROLES = ['owner', 'manager'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/webhooks/replay');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, WEBHOOK_ADMIN_ROLES, 'Replay Dead-Letter Webhook')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Replay Dead-Letter Webhook')) return;

    const webhookId = String(req.query?.id || '').trim();
    if (!webhookId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Webhook Id Is Required' },
      });
    }
    if (!UUID_RE.test(webhookId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_WEBHOOK_ID', message: 'Valid Webhook UUID Is Required' },
      });
    }

    const deliveryId = body.delivery_id !== undefined && body.delivery_id !== null && String(body.delivery_id).trim() !== ''
      ? String(body.delivery_id).trim()
      : null;
    if (deliveryId && !UUID_RE.test(deliveryId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DELIVERY_ID', message: 'Valid Delivery UUID Is Required' },
      });
    }

    const sb = getSupabase();

    // Verify webhook belongs to this venue and its endpoint URL still passes SSRF guard
    const { data: webhook, error: hookErr } = await sb
      .from('commander_partner_webhooks')
      .select('id, venue_id, endpoint_url, is_active')
      .eq('venue_id', venueId)
      .eq('id', webhookId)
      .maybeSingle();

    if (hookErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Partner Webhook' },
      });
    }
    if (!webhook) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Partner Webhook Not Found' },
      });
    }

    const urlCheck = validateWebhookUrl(webhook.endpoint_url);
    if (!urlCheck.valid) {
      const errCode = 'code' in urlCheck ? urlCheck.code : 'INVALID_WEBHOOK_URL';
      const errMsg = 'error' in urlCheck ? urlCheck.error : 'Invalid Partner Webhook Endpoint URL';
      return res.status(400).json({
        success: false,
        error: { code: errCode, message: errMsg },
      });
    }

    let query = sb
      .from('commander_webhook_deliveries')
      .select('id, webhook_id, venue_id, event_type, status, attempt_count')
      .eq('venue_id', venueId)
      .eq('webhook_id', webhookId)
      .eq('status', 'dead_letter');

    if (deliveryId) {
      query = query.eq('id', deliveryId);
    } else {
      query = query.limit(50);
    }

    const { data: deadLetters, error: dlErr } = await query;
    if (dlErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Dead-Letter Deliveries' },
      });
    }

    const list = Array.isArray(deadLetters) ? deadLetters : [];
    const nowIso = new Date().toISOString();
    const replayedIds = [];

    for (const item of list) {
      const { error: updErr } = await sb
        .from('commander_webhook_deliveries')
        .update({
          status: 'pending',
          attempt_count: 0,
          next_retry_at: nowIso,
          last_error: null,
        })
        .eq('venue_id', venueId)
        .eq('id', item.id);

      if (!updErr) {
        replayedIds.push(item.id);
      }
    }

    await logAudit({
      venueId,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'replay_partner_webhook_dead_letters',
      actionCategory: 'admin',
      targetType: 'commander_partner_webhooks',
      targetId: webhookId,
      changes: {
        replayed_count: replayedIds.length,
        replayed_delivery_ids: replayedIds,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        webhook_id: webhookId,
        replayed_count: replayedIds.length,
        replayed_delivery_ids: replayedIds,
        replayed_at: nowIso,
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/admin/webhooks/[id]/replay] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
