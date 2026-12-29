// @ts-check
/**
 * Cage Counterfeit Bill Serial-Prefix Alert & Same-Owner Sister-Club Flash Warning API
 * (Phase 3 - Item #26)
 *
 * GET  /api/commander/cashier/counterfeit-alerts?venue_id=X&serial_number=MB48291044A&denomination_dollars=100
 * POST /api/commander/cashier/counterfeit-alerts
 *   actions:
 *     - `report_bill`   (normalizes US Federal Reserve serial, extracts 3-to-4 char prefix, broadcasts to same-owner sister clubs)
 *     - `resolve_alert` (owner/manager/admin deactivates resolved bulletin)
 *
 * Multi-Club Isolation Invariant:
 *  - Only venues sharing a non-null owner (`commander_subscriptions.owner_id` or `poker_venues.claimed_by` / `owner_id`)
 *    receive sister-club flash alerts. Unrelated club owners NEVER see another operator's cage alerts.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_ROLES, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import {
  evaluateCounterfeitSerialAlerts,
  resolveSameOwnerSisterVenueScope,
  validateCounterfeitSerialReport,
} from '../../../src/lib/commander/counterfeitSerialAlert';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/counterfeit-alerts');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function loadVenueOwnershipContext(supabase, venueId) {
  const [curVenueRes, curSubPages] = await Promise.all([
    supabase
      .from('poker_venues')
      .select('*')
      .eq('id', venueId)
      .maybeSingle(),
    readAllPages(() =>
      supabase
        .from('commander_subscriptions')
        .select('id, venue_id, owner_id, status')
        .eq('venue_id', venueId)
    ).catch(() => ({ rows: [], truncated: false, pages: 0 })),
  ]);

  const curVenue = curVenueRes.data || { id: venueId };
  const ownerCandidates = new Set();
  if (curVenue.owner_id) ownerCandidates.add(String(curVenue.owner_id).trim());
  if (curVenue.claimed_by) ownerCandidates.add(String(curVenue.claimed_by).trim());
  for (const s of curSubPages.rows || []) {
    if (s?.owner_id && !['canceled', 'cancelled', 'expired'].includes(String(s.status || '').toLowerCase())) {
      ownerCandidates.add(String(s.owner_id).trim());
    }
  }

  const ownerIds = [...ownerCandidates].filter(Boolean);
  if (ownerIds.length === 0) {
    return {
      venues: [curVenue],
      subscriptions: curSubPages.rows || [],
    };
  }

  const [siblingSubsPages, allVenuesPages] = await Promise.all([
    readAllPages(() =>
      supabase
        .from('commander_subscriptions')
        .select('id, venue_id, owner_id, status')
        .in('owner_id', ownerIds)
    ).catch(() => ({ rows: [], truncated: false, pages: 0 })),
    readAllPages(() =>
      supabase
        .from('poker_venues')
        .select('*')
    ).catch(() => ({ rows: [], truncated: false, pages: 0 })),
  ]);

  return {
    venues: allVenuesPages.rows && allVenuesPages.rows.length > 0 ? allVenuesPages.rows : [curVenue],
    subscriptions: [...(curSubPages.rows || []), ...(siblingSubsPages.rows || [])],
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Cage Counterfeit Serial Alerts')) return;

    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? staff.venue_id)
      : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const { venues, subscriptions } = await loadVenueOwnershipContext(supabase, venueId);
      const scope = resolveSameOwnerSisterVenueScope({ venueId, venues, subscriptions });

      let alertRows = [];
      try {
        const alertPages = await readAllPages(() =>
          supabase
            .from('commander_counterfeit_alerts')
            .select('id, venue_id, denomination_dollars, serial_number, serial_prefix, series_year, detection_method, cage_window, member_id, suspect_description, nvr_bookmark_id, is_active, reported_by_staff_id, reported_by_name, created_at')
            .in('venue_id', scope.allowedVenueIds)
            .eq('is_active', true)
        );
        alertRows = sortRows([...(alertPages?.rows || [])], [['created_at', 'desc']]);
      } catch {
        return res.status(500).json({ success: false, error: 'Could Not Load Counterfeit Serial Alerts' });
      }

      const evaluated = evaluateCounterfeitSerialAlerts({
        alerts: alertRows || [],
        venueId,
        venues,
        subscriptions,
        checkSerialNumber: req.query?.serial_number || null,
        checkDenominationDollars: req.query?.denomination_dollars || null,
      });

      return res.status(200).json({
        success: true,
        data: evaluated,
      });
    }

    // POST actions
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'report_bill').trim().toLowerCase();
    const staffName = staff.display_name || staff.name || 'Cashier';

    if (action === 'report_bill') {
      const validation = validateCounterfeitSerialReport({
        denominationDollars: body.denomination_dollars,
        serialNumber: body.serial_number,
        detectionMethod: body.detection_method || 'bill_counter_mg_uv',
      });

      if (!validation.ok) {
        return res.status(400).json({
          success: false,
          code: validation.code,
          error: validation.error,
        });
      }

      const insertPayload = {
        id: crypto.randomUUID(),
        venue_id: venueId,
        denomination_dollars: validation.denomination_dollars,
        serial_number: validation.serial_number,
        serial_prefix: validation.serial_prefix,
        series_year: body.series_year ? String(body.series_year).trim().slice(0, 16) : null,
        detection_method: validation.detection_method,
        cage_window: body.cage_window ? String(body.cage_window).trim().slice(0, 64) : null,
        member_id: UUID_RE.test(String(body.member_id || '')) ? String(body.member_id) : null,
        suspect_description: body.suspect_description ? String(body.suspect_description).trim().slice(0, 500) : null,
        nvr_bookmark_id: UUID_RE.test(String(body.nvr_bookmark_id || '')) ? String(body.nvr_bookmark_id) : null,
        is_active: true,
        reported_by_staff_id: staff.id,
        reported_by_name: staffName,
      };

      const { data: created, error: insErr } = await supabase
        .from('commander_counterfeit_alerts')
        .insert(insertPayload)
        .select('*')
        .maybeSingle();

      if (insErr) {
        return res.status(500).json({ success: false, error: 'Could Not Record Counterfeit Bill Alert' });
      }

      await recordStaffAction({
        staff,
        req,
        category: 'cashier',
        action: 'report_counterfeit_bill',
        targetType: 'counterfeit_alert',
        targetId: String(created?.id || validation.serial_number),
        targetName: `$${validation.denomination_dollars} Prefix ${validation.serial_prefix}`,
        message: `Flagged Rejected Counterfeit $${validation.denomination_dollars} Bill (Prefix ${validation.serial_prefix})`,
      });

      return res.status(201).json({
        success: true,
        data: { alert: created || insertPayload },
      });
    }

    if (action === 'resolve_alert') {
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Resolve Counterfeit Bill Alert')) return;

      const alertId = String(body.alert_id || body.id || '').trim();
      if (!UUID_RE.test(alertId)) {
        return res.status(400).json({ success: false, error: 'Valid Counterfeit alert_id Is Required' });
      }

      const { data: updated, error: updErr } = await supabase
        .from('commander_counterfeit_alerts')
        .update({ is_active: false })
        .eq('venue_id', venueId)
        .eq('id', alertId)
        .select('*')
        .maybeSingle();

      if (updErr) {
        return res.status(500).json({ success: false, error: 'Could Not Resolve Counterfeit Alert' });
      }
      if (!updated) {
        return res.status(404).json({ success: false, error: 'Counterfeit Alert Not Found At This Venue' });
      }

      return res.status(200).json({ success: true, data: { alert: updated } });
    }

    return res.status(400).json({
      success: false,
      error: 'Unsupported Counterfeit Alert Action (Use report_bill Or resolve_alert)',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
