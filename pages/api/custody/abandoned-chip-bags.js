// @ts-check
/**
 * Abandoned Table-Chip Seal-Bag & Lost-Property Custody Registry API (Phase 3 - Item #25)
 *
 * GET  /api/commander/custody/abandoned-chip-bags?venue_id=X
 * POST /api/commander/custody/abandoned-chip-bags
 *   actions:
 *     - `seal_bag`       (enforces `sealed_by_staff_id !== witness_staff_id` + denomination sum conservation + 90-day `dormant_after`)
 *     - `claim_bag`      (records government ID verification & releases sealed bag to patron)
 *     - `mark_escheated` (owner/manager/admin marks >90-day unclaimed bag `escheated_expired`)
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
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import {
  evaluateAbandonedBagDormancy,
  validateAbandonedChipSealRequest,
} from '../../../src/lib/commander/abandonedChipCustody';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CUSTODY_ROLES = Object.freeze([...new Set([...CASHIER_ROLES, 'floor'])]);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('custody/abandoned-chip-bags');
    _supabase = createClient(url, key);
  }
  return _supabase;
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

    if (denyUnlessRole(res, staff, CUSTODY_ROLES, 'Abandoned Chip Seal-Bag Custody')) return;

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
      const statusFilter = req.query?.status ? String(req.query.status).trim().toLowerCase() : '';
      /** @type {any[]} */
      let rows = [];
      try {
        const paged = await readAllPages(() => {
          let query = supabase
            .from('commander_abandoned_chip_bags')
            .select('id, venue_id, seal_bag_number, item_type, table_number, seat_number, member_id, player_id, patron_name, amount_cents, denomination_breakdown, property_description, photo_proof_url, status, sealed_by_staff_id, sealed_by_name, witness_staff_id, witness_name, dormant_after, claimed_at, claimed_id_verified_by, claim_notes, created_at')
            .eq('venue_id', venueId);
          if (statusFilter) {
            query = query.eq('status', statusFilter);
          }
          return query;
        });
        rows = sortRows(paged.rows, [['created_at', 'desc']]);
      } catch {
        return res.status(500).json({ success: false, error: 'Could Not Load Abandoned Chip Seal-Bag Registry' });
      }

      const now = new Date();
      const bags = (rows || []).map((b) => ({
        ...b,
        ...evaluateAbandonedBagDormancy(b, { now }),
      }));

      const sealedBags = bags.filter((b) => b.status === 'sealed_in_vault');
      const totalHeldCents = sealedBags.reduce((s, b) => s + (Number(b.amount_cents) || 0), 0);

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          summary: {
            total_bags: bags.length,
            sealed_in_vault_count: sealedBags.length,
            sealed_total_cents: totalHeldCents,
            dormant_eligible_count: bags.filter((b) => b.is_dormant_eligible).length,
            claimed_count: bags.filter((b) => b.status === 'claimed_by_patron').length,
            escheated_count: bags.filter((b) => b.status === 'escheated_expired').length,
          },
          bags,
        },
      });
    }

    // POST actions
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    const staffName = staff.display_name || staff.name || 'Floor Staff';

    if (action === 'seal_bag') {
      const witnessId = String(body.witness_staff_id || '').trim();
      if (!UUID_RE.test(witnessId)) {
        return res.status(400).json({
          success: false,
          code: 'DUAL_WITNESS_REQUIRED',
          error: 'Valid witness_staff_id UUID Is Required For Dual-Custody Seal',
        });
      }

      const { data: witnessRow, error: witErr } = await supabase
        .from('commander_staff')
        .select('id, venue_id, display_name, is_active')
        .eq('venue_id', venueId)
        .eq('id', witnessId)
        .maybeSingle();

      if (witErr || !witnessRow || witnessRow.is_active === false) {
        return res.status(403).json({
          success: false,
          code: 'INVALID_WITNESS_STAFF',
          error: 'Witness Staff Member Must Be An Active Employee At This Venue',
        });
      }

      const validation = validateAbandonedChipSealRequest({
        sealBagNumber: body.seal_bag_number,
        itemType: body.item_type || 'abandoned_chips',
        amountCents: body.amount_cents ?? 0,
        denominationBreakdown: body.denomination_breakdown || {},
        propertyDescription: body.property_description || '',
        sealedByStaffId: staff.id,
        sealedByName: staffName,
        witnessStaffId: witnessRow.id,
        witnessName: witnessRow.display_name || body.witness_name || 'Cage Witness',
      });

      if (!validation.ok) {
        return res.status(400).json({
          success: false,
          code: validation.code,
          error: validation.error,
        });
      }

      const tableNumber = body.table_number != null && body.table_number !== ''
        ? Math.max(1, Math.trunc(Number(body.table_number) || 0))
        : null;
      const seatNumber = body.seat_number != null && body.seat_number !== ''
        ? Math.max(1, Math.trunc(Number(body.seat_number) || 0))
        : null;

      const insertRow = {
        id: crypto.randomUUID(),
        venue_id: venueId,
        seal_bag_number: validation.seal_bag_number,
        item_type: validation.item_type,
        table_number: tableNumber,
        seat_number: seatNumber,
        member_id: UUID_RE.test(String(body.member_id || '')) ? String(body.member_id) : null,
        player_id: UUID_RE.test(String(body.player_id || '')) ? String(body.player_id) : null,
        patron_name: body.patron_name ? String(body.patron_name).trim().slice(0, 140) : null,
        amount_cents: validation.amount_cents,
        denomination_breakdown: validation.denomination_breakdown,
        property_description: body.property_description ? String(body.property_description).trim().slice(0, 500) : null,
        photo_proof_url: body.photo_proof_url ? String(body.photo_proof_url).trim().slice(0, 500) : null,
        status: 'sealed_in_vault',
        sealed_by_staff_id: validation.sealed_by_staff_id,
        sealed_by_name: validation.sealed_by_name,
        witness_staff_id: validation.witness_staff_id,
        witness_name: validation.witness_name,
        dormant_after: validation.dormant_after,
      };

      const { data: created, error: insErr } = await supabase
        .from('commander_abandoned_chip_bags')
        .insert(insertRow)
        .select('*')
        .maybeSingle();

      if (insErr) {
        if (String(insErr.code) === '23505') {
          return res.status(409).json({
            success: false,
            code: 'DUPLICATE_SEAL_BAG_NUMBER',
            error: `Seal Bag ${validation.seal_bag_number} Is Already Registered At This Venue`,
          });
        }
        return res.status(500).json({ success: false, error: 'Could Not Seal Abandoned Chip Custody Bag' });
      }

      await recordStaffAction({
        staff,
        req,
        category: 'cashier',
        action: 'seal_abandoned_chip_bag',
        targetType: 'abandoned_chip_bag',
        targetId: String(created?.id || validation.seal_bag_number),
        targetName: validation.seal_bag_number,
        tableNumber,
        message: `Sealed Custody Bag ${validation.seal_bag_number} ($${(validation.amount_cents / 100).toFixed(2)}) With Dual Witness ${validation.witness_name}`,
      });

      return res.status(201).json({ success: true, data: { bag: created || insertRow } });
    }

    // claim_bag or mark_escheated
    const bagId = String(body.bag_id || body.id || '').trim();
    if (!UUID_RE.test(bagId)) {
      return res.status(400).json({ success: false, error: 'Valid Custody bag_id Is Required' });
    }

    const { data: bag, error: bagErr } = await supabase
      .from('commander_abandoned_chip_bags')
      .select('*')
      .eq('venue_id', venueId)
      .eq('id', bagId)
      .maybeSingle();

    if (bagErr || !bag) {
      return res.status(404).json({ success: false, error: 'Custody Seal Bag Not Found At Venue' });
    }

    if (bag.status !== 'sealed_in_vault') {
      return res.status(409).json({
        success: false,
        error: `Bag ${bag.seal_bag_number} Is Already ${bag.status}`,
      });
    }

    if (action === 'claim_bag') {
      if (!body.government_id_verified) {
        return res.status(400).json({
          success: false,
          code: 'GOVERNMENT_ID_REQUIRED',
          error: 'Active Government Photo ID Verification Is Required Before Releasing Sealed Chips',
        });
      }

      const nowIso = new Date().toISOString();
      const claimNotes = String(body.claim_notes || 'Government Photo ID Verified At Cage').trim().slice(0, 500);

      const { data: updated, error: updErr } = await supabase
        .from('commander_abandoned_chip_bags')
        .update({
          status: 'claimed_by_patron',
          claimed_at: nowIso,
          claimed_id_verified_by: staff.id,
          claim_notes: claimNotes,
          ...(body.patron_name ? { patron_name: String(body.patron_name).trim().slice(0, 140) } : {}),
        })
        .eq('venue_id', venueId)
        .eq('id', bag.id)
        .select('*')
        .maybeSingle();

      if (updErr) {
        return res.status(500).json({ success: false, error: 'Could Not Record Patron Claim On Seal Bag' });
      }

      await recordStaffAction({
        staff,
        req,
        category: 'cashier',
        action: 'claim_abandoned_chip_bag',
        targetType: 'abandoned_chip_bag',
        targetId: String(bag.id),
        targetName: bag.seal_bag_number,
        message: `Released Sealed Bag ${bag.seal_bag_number} ($${(Number(bag.amount_cents || 0) / 100).toFixed(2)}) After Government ID Check`,
      });

      return res.status(200).json({ success: true, data: { bag: updated } });
    }

    if (action === 'mark_escheated') {
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Escheat Dormant Chip Custody Bag')) return;

      const dormancy = evaluateAbandonedBagDormancy(bag, { now: new Date() });
      if (!dormancy.is_dormant_eligible && !body.force_statutory_order) {
        return res.status(409).json({
          success: false,
          code: 'BAG_NOT_YET_DORMANT',
          error: `Bag ${bag.seal_bag_number} Has Not Reached Its 90-Day Dormancy Window (${dormancy.days_until_dormant} Day(s) Remaining)`,
        });
      }

      const { data: updated, error: updErr } = await supabase
        .from('commander_abandoned_chip_bags')
        .update({
          status: 'escheated_expired',
          claim_notes: String(body.claim_notes || '90-Day Statutory Dormancy Escheatment Completed').trim().slice(0, 500),
        })
        .eq('venue_id', venueId)
        .eq('id', bag.id)
        .select('*')
        .maybeSingle();

      if (updErr) {
        return res.status(500).json({ success: false, error: 'Could Not Mark Seal Bag Escheated' });
      }

      return res.status(200).json({ success: true, data: { bag: updated } });
    }

    return res.status(400).json({
      success: false,
      error: 'Unsupported Custody Action (Use seal_bag, claim_bag, Or mark_escheated)',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
