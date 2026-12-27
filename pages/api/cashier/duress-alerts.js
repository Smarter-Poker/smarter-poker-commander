/**
 * Silent Cage & Front-Desk Duress Alerts Management API (P2-08)
 * GET   /api/commander/cashier/duress-alerts - List venue duress alerts (open first)
 * PATCH /api/commander/cashier/duress-alerts - Acknowledge / resolve a duress alert
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAudit } from '../../../src/lib/commander/audit';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/duress-alerts');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'PATCH') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'PATCH']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Duress Alerts')) return;

    if (req.method === 'GET') {
      const venueId = Number(req.query?.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Duress Alerts')) return;

      const statusFilter = String(req.query?.status || 'all').trim().toLowerCase();
      const limit = Math.min(Math.max(parseInt(req.query?.limit, 10) || 50, 1), 200);

      let query = getSupabase()
        .from('commander_duress_alerts')
        .select('*')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (statusFilter === 'open') {
        query = query.is('acknowledged_at', null);
      } else if (statusFilter === 'acknowledged') {
        query = query.not('acknowledged_at', 'is', null);
      }

      const { data: rows, error } = await query;
      if (error) throw error;

      // Sort open (unacknowledged) alerts first, then newest created_at
      const alerts = [...(Array.isArray(rows) ? rows : [])].sort((a, b) => {
        const aOpen = a?.acknowledged_at ? 1 : 0;
        const bOpen = b?.acknowledged_at ? 1 : 0;
        if (aOpen !== bOpen) return aOpen - bOpen;
        return String(b?.created_at || '').localeCompare(String(a?.created_at || ''));
      });

      return res.status(200).json({
        success: true,
        data: {
          alerts,
          open_count: alerts.filter((a) => !a?.acknowledged_at).length,
        },
      });
    }

    // PATCH: Acknowledge / resolve a duress alert
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const alertId = String(body.alert_id || body.id || '').trim();
    const venueId = Number(body.venue_id ?? staff.venue_id);
    const resolutionNotes = body.resolution_notes !== undefined && body.resolution_notes !== null
      ? String(body.resolution_notes).trim().slice(0, 1000)
      : null;

    if (!UUID_RE.test(alertId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Duress Alert ID Required' },
      });
    }
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Duress Alert')) return;

    const { data: existing, error: fetchErr } = await getSupabase()
      .from('commander_duress_alerts')
      .select('*')
      .eq('id', alertId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Duress Alert Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, existing, 'Duress Alert')) return;

    const nowIso = new Date().toISOString();
    const ackStaffId = staff.id && UUID_RE.test(String(staff.id)) ? String(staff.id) : null;

    const { data: updated, error: updErr } = await getSupabase()
      .from('commander_duress_alerts')
      .update({
        acknowledged_by: ackStaffId,
        acknowledged_at: existing.acknowledged_at || nowIso,
        resolution_notes: resolutionNotes ?? existing.resolution_notes ?? null,
      })
      .eq('id', alertId)
      .eq('venue_id', existing.venue_id)
      .select('*')
      .maybeSingle();

    if (updErr) throw updErr;

    await logAudit({
      venueId: existing.venue_id,
      staffId: ackStaffId,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'duress_alert_acknowledged',
      actionCategory: 'security',
      targetType: 'commander_duress_alerts',
      targetId: alertId,
      changes: {
        acknowledged_at: updated?.acknowledged_at || nowIso,
        resolution_notes: resolutionNotes,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      data: {
        alert: updated,
        message: 'Duress Alert Acknowledged',
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.warn('[cashier/duress-alerts] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Process Duress Alerts Request' },
      });
    }
  }
}
